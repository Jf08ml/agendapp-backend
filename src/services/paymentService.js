// services/paymentService.js
import PaymentSession from "../models/paymentSessionModel.js";
import { emitSubscriptionPaid } from "./oficinaEventsService.js";
import { isRepeatedFirstPaypalCharge } from "../utils/paypalFirstCharge.js";
import PaymentEvent from "../models/paymentEventModel.js";
import Membership from "../models/membershipModel.js";
import Organization from "../models/organizationModel.js";
import Plan from "../models/planModel.js";
import mongoose from "mongoose";
import membershipService from "./membershipService.js";
import ManualPaymentProvider from "./paymentProviders/ManualPaymentProvider.js";
import PayPalPaymentProvider from "./paymentProviders/PayPalPaymentProvider.js";
import PaddlePaymentProvider from "./paymentProviders/PaddlePaymentProvider.js";
import { getRenewalPromoOffer, renewalPromoCharge } from "../constants/renewalPromo.js";
import { alertPaymentIssue } from "./paymentAlertService.js";
import { notifyPromoPaid } from "./promoPaymentNotifier.js";
import { isAllowedReturnOrigin, toMajorUnits } from "../utils/paddle.js";

// Registry de providers
const providers = {
  manual: new ManualPaymentProvider(),
  paypal: new PayPalPaymentProvider(),
  paddle: new PaddlePaymentProvider(),
};

// Campo de Membership con el id de suscripción de cada proveedor
const SUBSCRIPTION_FIELD = { paypal: "paypalSubscriptionId", paddle: "paddleSubscriptionId" };

// Error con status HTTP para que el controller responda 4xx en vez de 500
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const paymentService = {
  getProvider(name) {
    const provider = providers[name];
    if (!provider) throw new Error(`Payment provider "${name}" not registered`);
    return provider;
  },

  /**
   * Crea la transacción de Paddle para un plan y devuelve la URL del checkout.
   * El precio sale del plan (nunca del cliente) y la org viaja en custom_data,
   * así el webhook puede activar el plan aunque se pierda la sesión.
   *
   * @param {object} organization  req.organization (necesita _id, slug, domains)
   * @param {"subscription"|"once"} paymentMode
   * @param {string} returnOrigin  window.location.origin del panel del negocio
   */
  async createPaddleCheckout({ organization, planId, paymentMode, returnOrigin }) {
    const provider = providers.paddle;
    if (!provider.configured) throw httpError(503, "El pago con tarjeta no está disponible en este momento");
    if (!["subscription", "once"].includes(paymentMode)) throw httpError(400, "paymentMode inválido");

    const plan = mongoose.isValidObjectId(planId) ? await Plan.findById(planId) : null;
    if (!plan || !plan.isActive || plan.slug === "plan-demo") throw httpError(404, "Plan no disponible");

    const mode = plan.billingCycle === "lifetime" ? "once" : paymentMode;
    const priceId = mode === "subscription" ? plan.paddlePriceId : plan.paddleOncePriceId;
    if (!priceId) throw httpError(400, "Este plan aún no tiene pago con tarjeta");

    const membership = await Membership.findOne({ organizationId: organization._id }).sort({ createdAt: -1 });
    // Una segunda suscripción de Paddle cobraría doble: se gestiona desde el portal.
    if (mode === "subscription" && membership?.autoRenew && membership.paddleSubscriptionId
        && ["active", "past_due"].includes(membership.status)) {
      throw httpError(409, "Ya tienes una renovación automática activa. Gestiónala desde «Mi membresía».");
    }

    // Fuera de producción también vale el sitio de la propia página /pagar
    // (PADDLE_CHECKOUT_URL): en desarrollo el frontend suele ir por un túnel.
    const allowLocalhost = process.env.NODE_ENV !== "production";
    const devOrigins = allowLocalhost && process.env.PADDLE_CHECKOUT_URL ? [process.env.PADDLE_CHECKOUT_URL] : [];
    if (!isAllowedReturnOrigin(returnOrigin, { slug: organization.slug, domains: organization.domains, allowLocalhost, devOrigins })) {
      throw httpError(400, "Origen de retorno no permitido");
    }
    const returnUrl = `${new URL(returnOrigin).origin}/payment-success`;

    const checkout = await provider.createCheckout({
      organizationId: organization._id,
      planId: plan._id,
      priceId,
      paymentMode: mode,
      returnUrl,
      customerId: membership?.paddleCustomerId || undefined,
    });

    await PaymentSession.create({
      provider: "paddle",
      sessionId: checkout.sessionId,
      checkoutUrl: checkout.checkoutUrl,
      organizationId: organization._id,
      planId: plan._id,
      membershipId: membership?._id,
      amount: toMajorUnits(checkout.amount, checkout.currency),
      currency: String(checkout.currency || plan.currency || "USD").toUpperCase(),
      paymentMode: mode,
      status: "created",
      rawCreateResponse: checkout.rawResponse,
    });

    return { checkoutUrl: checkout.checkoutUrl, sessionId: checkout.sessionId, paymentMode: mode };
  },

  /**
   * Enlace al portal de cliente de Paddle (tarjeta, cancelar, facturas).
   */
  async getPaddlePortalLink(organizationId) {
    const membership = await Membership.findOne({ organizationId }).sort({ createdAt: -1 });
    if (!membership?.paddleCustomerId) throw httpError(404, "No hay pagos con tarjeta registrados");
    return providers.paddle.createPortalSession({
      customerId: membership.paddleCustomerId,
      subscriptionId: membership.paddleSubscriptionId || undefined,
    });
  },

  /**
   * Registra la sesión de un pago de Paddle cuyo checkout no tiene PaymentSession
   * (no debería pasar: se crea al abrir el checkout). La org y el plan vienen en
   * custom_data, que solo escribe nuestro servidor; igual se exige que el precio
   * cobrado sea uno de los del plan.
   */
  async recordPaddleSessionFromCustomData({ sessionId, customOrganizationId, customPlanId, priceIds, amount, currency, paymentMode }) {
    if (!mongoose.isValidObjectId(customOrganizationId) || !mongoose.isValidObjectId(customPlanId)) return null;
    if (!(await Organization.exists({ _id: customOrganizationId }))) return null;
    const plan = await Plan.findById(customPlanId);
    if (!plan) return null;
    const planPrices = [plan.paddlePriceId, plan.paddleOncePriceId].filter(Boolean);
    if (!priceIds?.some((id) => planPrices.includes(id))) {
      console.error(`[Payment] ${sessionId}: el precio cobrado (${priceIds}) no es del plan ${customPlanId}`);
      return null;
    }
    console.log(`[Payment] Sesión ${sessionId} no encontrada, registrándola desde custom_data (org ${customOrganizationId})`);
    try {
      return await PaymentSession.create({
        provider: "paddle",
        sessionId,
        organizationId: customOrganizationId,
        planId: plan._id,
        amount: amount || 0,
        currency: currency || "USD",
        paymentMode: paymentMode || "once",
        status: "created",
      });
    } catch (err) {
      if (err.code === 11000) return PaymentSession.findOne({ sessionId });
      throw err;
    }
  },

  /**
   * Registra una suscripción PayPal recién aprobada por el usuario.
   * Crea la PaymentSession con sessionId = sub_{subscriptionId}.
   * La activación real de la membresía ocurre cuando llega el webhook
   * BILLING.SUBSCRIPTION.ACTIVATED de PayPal.
   */
  /**
   * Registra la sesión de una suscripción PayPal resolviendo el plan por el
   * plan_id de PayPal (nunca por un planId que mande el cliente: evitaría que
   * alguien se suscriba al plan barato y active el caro).
   */
  async recordPaypalSubscription({ subscriptionId, organizationId, paypalPlanId, amount, currency }) {
    const plan = await Plan.findOne({ paypalPlanId });
    if (!plan) throw new Error(`Ningún plan tiene paypalPlanId=${paypalPlanId}`);
    return this.recordSubscription({ subscriptionId, organizationId, planId: plan._id, amount, currency });
  },

  async recordSubscription({ subscriptionId, organizationId, planId, amount, currency }) {
    const sessionId = `sub_${subscriptionId}`;

    // Evitar duplicados si el frontend llama dos veces
    const existing = await PaymentSession.findOne({ sessionId });
    if (existing) return existing;

    return PaymentSession.create({
      provider: "paypal",
      sessionId,
      organizationId,
      planId,
      amount: amount || 0,
      currency: currency || "USD",
      paymentMode: "subscription",
      status: "created",
    });
  },

  /**
   * Registra y activa un pago único de PayPal.
   * Crea la PaymentSession con sessionId = pp_{orderId} y procesa
   * el evento inmediatamente (la verificación la hizo el controller).
   */
  async recordOrderCapture({ orderId, organizationId, planId, amount, currency, eventId, raw }) {
    const sessionId = `pp_${orderId}`;

    // Crear session si no existe (puede que no exista si el usuario vino directo)
    let session = await PaymentSession.findOne({ sessionId });
    if (!session) {
      session = await PaymentSession.create({
        provider: "paypal",
        sessionId,
        organizationId,
        planId,
        amount: amount || 0,
        currency: currency || "USD",
        paymentMode: "once",
        status: "created",
      });
    }

    return this.processPaymentEvent({
      provider: "paypal",
      eventId,
      type: "PAYMENT.CAPTURE.COMPLETED",
      sessionId,
      amount,
      currency,
      status: "succeeded",
      paymentMode: "once",
      raw,
    });
  },

  /** Lanza 409 si el negocio ya pagó esta promo o tiene un pago en revisión. */
  async assertPromoNotPaid({ organizationId, promoId, exceptSessionId }) {
    const other = await PaymentSession.findOne({
      organizationId, promoId, status: { $in: ["succeeded", "pending"] }, _id: { $ne: exceptSessionId },
    }).lean();
    if (!other) return;
    throw httpError(409, other.status === "pending"
      ? "Ya tienes un pago de esta promo en revisión. Tu plan se extenderá cuando PayPal lo confirme; no vuelvas a pagar."
      : "Ya pagaste esta promo. No te cobramos de nuevo.");
  },

  /**
   * Promo anual/semestral: crea la orden de PayPal con el precio del servidor y
   * deja la PaymentSession, así el webhook puede sumar los meses aunque el panel
   * se cierre después de pagar.
   */
  async createRenewalPromoOrder({ organization, option }) {
    const membership = await membershipService.getCurrentMembership(organization._id);
    const offer = getRenewalPromoOffer({
      planSlug: membership?.planId?.slug,
      status: membership?.status,
      currentPeriodEnd: membership?.currentPeriodEnd,
    });
    if (!offer) throw httpError(409, "La promo ya no está disponible para tu negocio");
    const charge = renewalPromoCharge(offer, option);
    if (!charge) throw httpError(400, "Opción inválida");
    await this.assertPromoNotPaid({ organizationId: organization._id, promoId: offer.id, exceptSessionId: null });

    const orderId = await providers.paypal.createOrder({
      amount: charge.amount,
      currency: offer.currency,
      description: `AgenditApp - Plan ${offer.planName} ${charge.label}`,
      customId: String(organization._id),
    });
    await PaymentSession.create({
      provider: "paypal",
      sessionId: `pp_${orderId}`,
      organizationId: organization._id,
      planId: membership.planId._id,
      membershipId: membership._id,
      amount: charge.amount,
      currency: offer.currency,
      paymentMode: "once",
      status: "created",
      promoId: offer.id,
      periodMonths: charge.months,
    });
    return { orderId };
  },

  /**
   * Captura la orden de la promo y suma los meses. Las comprobaciones van ANTES
   * de capturar: después el dinero ya se cobró.
   * @returns {{ pending: boolean, currentPeriodEnd?: Date, subscriptionStatus?: string|null }}
   */
  async captureRenewalPromoOrder({ organization, orderId }) {
    const organizationId = organization._id;
    const session = await PaymentSession.findOne({
      sessionId: `pp_${orderId}`, organizationId, promoId: { $type: "string" },
    });
    if (!session) throw httpError(404, "No encontramos este pago");

    if (!session.processed) {
      await this.assertPromoNotPaid({ organizationId, promoId: session.promoId, exceptSessionId: session._id });
      const current = await Membership.findOne({ organizationId }).sort({ createdAt: -1 });
      if (String(current?.planId) !== String(session.planId)) {
        throw httpError(409, "Tu plan cambió. Recarga la página para ver la promo actual; no te cobramos.");
      }

      const parsed = await providers.paypal.verifyOrderCapture(orderId, { amount: session.amount, currency: session.currency });
      // "pending" impide pagar dos veces mientras tanto; no pisa un "succeeded" del webhook
      const markPending = () =>
        PaymentSession.updateOne({ _id: session._id, processed: false }, { $set: { status: "pending" } })
          .catch((e) => console.error("[Payment] No se pudo marcar el pago en revisión:", e.message));
      if (parsed.captureStatus !== "COMPLETED") {
        await markPending();
        return { pending: true };
      }
      try {
        await this.processPaymentEvent({ provider: "paypal", paymentMode: "once", ...parsed });
      } catch (err) {
        // Ya se cobró: el webhook PAYMENT.CAPTURE.COMPLETED lo reintenta.
        await markPending();
        await alertPaymentIssue(
          "promo cobrada sin aplicar",
          `Se cobró la orden ${orderId} (negocio ${organization.name}, ${organizationId}) pero no se pudieron sumar los meses: ${err.message}\nEl webhook de PayPal lo reintenta; verifica que la membresía quede extendida.`,
        );
        return { pending: true };
      }
    }

    const membership = await Membership.findOne({ organizationId }).sort({ createdAt: -1 }).lean();
    return {
      pending: false,
      currentPeriodEnd: membership.currentPeriodEnd,
      subscriptionStatus: membership.replacedSubscription?.status || null,
    };
  },

  /**
   * Cancela en PayPal la suscripción que reemplazó un pago anticipado. Nunca lanza:
   * si falla queda "pending", avisa a AgenditApp (al primer fallo y luego ~1 vez al
   * día) y el job de PayPal reintenta.
   */
  async cancelReplacedSubscription(membership) {
    const replaced = membership?.replacedSubscription;
    if (!replaced?.id || replaced.status !== "pending") return;
    const filter = { _id: membership._id, "replacedSubscription.id": replaced.id };
    try {
      await providers.paypal.cancelSubscription(replaced.id, "Reemplazada por un pago anticipado en AgenditApp");
      await Membership.updateOne(filter, {
        $set: { "replacedSubscription.status": "cancelled", "replacedSubscription.cancelledAt": new Date(), "replacedSubscription.lastError": null },
      });
      console.log(`[Payment] Suscripción ${replaced.id} cancelada (pago anticipado)`);
    } catch (err) {
      await Membership.updateOne(filter, {
        $set: { "replacedSubscription.lastError": err.message },
        $inc: { "replacedSubscription.attempts": 1 },
      }).catch((e) => console.error("[Payment] No se pudo guardar el fallo de cancelación:", e.message));
      if ((replaced.attempts || 0) % 48 === 0) {
        await alertPaymentIssue(
          "suscripción sin cancelar",
          `El negocio ${membership.organizationId} pagó la promo, pero no se pudo cancelar su suscripción ${replaced.id}: ${err.message}\nSe reintenta cada 30 minutos. Si sigue fallando, cancélala en PayPal.`,
        );
      }
    }
  },

  /** Job: reintenta las cancelaciones que fallaron. */
  async retryReplacedSubscriptions() {
    const pending = await Membership.find({ "replacedSubscription.status": "pending" });
    for (const membership of pending) await this.cancelReplacedSubscription(membership);
    return pending.length;
  },

  /**
   * Procesar webhook/confirmación (IDEMPOTENTE).
   * Orden crítico: activar membresía ANTES de crear el PaymentEvent.
   * Si la activación falla, el PaymentEvent no se crea → el provider puede reintentar.
   */
  async processPaymentEvent({
    provider: providerName, eventId, type, sessionId, amount, currency, status, subscriptionId, paymentMode,
    customId, paypalPlanId, // PayPal: registrar la sesión desde la suscripción
    periodEnd, paddleCustomerId, customOrganizationId, customPlanId, priceIds, // Paddle
    raw,
  }) {
    // 1. Idempotencia: si el PaymentEvent ya existe, fue procesado correctamente
    const existingEvent = await PaymentEvent.findOne({ provider: providerName, eventId });
    if (existingEvent) {
      console.log(`[Payment] Evento ${providerName}:${eventId} ya procesado, ignorando`);
      return { alreadyProcessed: true, event: existingEvent };
    }

    // 2. Buscar la sesión de pago
    let session = await PaymentSession.findOne({ sessionId });

    // Fallback para renovaciones de suscripción: si no hay sesión, buscar membresía por subscriptionId.
    // Esto cubre PAYMENT.SALE.COMPLETED de meses posteriores donde la sesión inicial ya no importa,
    // y también el caso sandbox donde múltiples webhooks llegan antes de que la sesión sea creada.
    let fallbackOrganizationId, fallbackPlanId, fallbackMembershipId;
    const subscriptionField = SUBSCRIPTION_FIELD[providerName];
    if (!session && subscriptionId && subscriptionField) {
      const membership = await Membership.findOne({ [subscriptionField]: subscriptionId });
      if (membership) {
        console.log(`[Payment] Sesión ${sessionId} no encontrada, usando membresía por subscriptionId`);
        fallbackOrganizationId = membership.organizationId;
        fallbackPlanId = membership.planId;
        fallbackMembershipId = membership._id;
      }
    }

    // Suscripción nueva sin sesión (el aviso del frontend nunca llegó): la org viaja
    // en el custom_id de la suscripción y el plan se resuelve por el plan_id de PayPal.
    if (!session && !fallbackOrganizationId && subscriptionId && customId && paypalPlanId
        && mongoose.isValidObjectId(customId) && await Organization.exists({ _id: customId })) {
      console.log(`[Payment] Sesión ${sessionId} no encontrada, registrándola desde custom_id (org ${customId})`);
      session = await this.recordPaypalSubscription({ subscriptionId, organizationId: customId, paypalPlanId, amount, currency });
    }

    // Paddle sin sesión ni membresía por suscripción: primer cobro cuyo checkout no
    // dejó PaymentSession. Las renovaciones (pdl_sub_) no se registran así.
    if (!session && !fallbackOrganizationId && providerName === "paddle" && customOrganizationId
        && sessionId?.startsWith("pdl_") && !sessionId.startsWith("pdl_sub_")) {
      session = await this.recordPaddleSessionFromCustomData({
        sessionId, customOrganizationId, customPlanId, priceIds, amount, currency, paymentMode,
      });
    }

    // Paddle reintenta durante días lo que no responda 200: un aviso que no cobra
    // (cancelación/enlace) de una suscripción que no conocemos no tiene nada que hacer.
    if (!session && !fallbackOrganizationId && providerName === "paddle" && status !== "succeeded") {
      console.warn(`[Payment] paddle:${eventId} (${type}) sin sesión ni membresía; se ignora`);
      return { alreadyProcessed: false, ignored: true };
    }

    if (!session && !fallbackOrganizationId) {
      console.error(`[Payment] Sesión ${sessionId} no encontrada y no hay membresía con ese subscriptionId`);
      throw new Error(`Payment session ${sessionId} not found`);
    }

    const orgId = session?.organizationId ?? fallbackOrganizationId;
    const planId = session?.planId ?? fallbackPlanId;
    const resolvedPaymentMode = paymentMode || session?.paymentMode || "subscription";

    // Suscripción que un pago anticipado ya reemplazó: sus avisos no tocan la
    // membresía (un cobro tardío no debe acortarla, ni una suspensión bloquearla).
    const fromReplacedSubscription = providerName === "paypal" && subscriptionId
      ? Boolean(await Membership.exists({ organizationId: orgId, "replacedSubscription.id": subscriptionId }))
      : false;
    let extendedMembership = null;

    // 3. Activar o gestionar membresía según status
    if (fromReplacedSubscription) {
      console.warn(`[Payment] ${type} de la suscripción reemplazada ${subscriptionId}: no cambia la membresía`);
    } else if (status === "succeeded" && session?.periodMonths) {
      if (Number(amount) < session.amount) {
        throw new Error(`${sessionId}: se cobró ${amount}, menos que ${session.amount}`);
      }
      extendedMembership = await membershipService.extendPrepaidPeriod({
        organizationId: orgId,
        months: session.periodMonths,
        paymentRef: sessionId,
        paymentAmount: amount,
        provider: providerName,
      });
      console.log(`[Payment] Org ${orgId}: +${session.periodMonths} meses, vence ${extendedMembership.currentPeriodEnd.toISOString()}`);
    } else if (status === "succeeded") {
      console.log(`[Payment] Activando membresía para org ${orgId}, plan ${planId} (mode: ${resolvedPaymentMode})`);
      await membershipService.activatePaidPlan({
        organizationId: orgId,
        planId,
        paymentAmount: amount || session?.amount || 0,
        // Paddle: una suscripción cuyo aviso llega sin id no debe borrar el que
        // ya guardó subscription.created (undefined = no tocar el campo).
        subscriptionId: subscriptionId
          || (providerName === "paddle" && resolvedPaymentMode === "subscription" ? undefined : null),
        paymentMode: resolvedPaymentMode,
        provider: providerName,
        periodEnd,
        paddleCustomerId,
      });
      console.log(`[Payment] Membresía activada para org ${orgId}`);
    } else if (status === "suspended") {
      const membership = await Membership.findOne({ organizationId: orgId }).sort({ createdAt: -1 });
      // Con días pagados por delante no se bloquea: la membresía vence sola por fecha.
      const stillPaid = membership?.currentPeriodEnd && membership.currentPeriodEnd > new Date();
      if (membership && !stillPaid) {
        await membershipService.suspendMembership(membership._id, "Suscripción PayPal suspendida por falta de pago");
      }
    } else if (status === "linked" && subscriptionId && subscriptionField) {
      const membership = await Membership.findOne({ organizationId: orgId }).sort({ createdAt: -1 });
      if (membership) {
        membership[subscriptionField] = subscriptionId;
        if (paddleCustomerId) membership.paddleCustomerId = paddleCustomerId;
        await membership.save();
      }
    } else if (status === "cancelled" && subscriptionId && subscriptionField) {
      // Sin acción sobre el acceso: la membresía vence sola al final del período.
      // Solo deja de figurar como renovación automática (si es la suscripción vigente).
      await Membership.updateOne(
        { organizationId: orgId, [subscriptionField]: subscriptionId },
        { $set: { autoRenew: false } },
      );
    }

    // 4. Registrar el evento como idempotency marker
    let event;
    try {
      event = await PaymentEvent.create({
        provider: providerName,
        eventId,
        type,
        sessionId,
        organizationId: orgId,
        planId,
        membershipId: session?.membershipId ?? fallbackMembershipId,
        amount: amount || session?.amount || 0,
        currency: currency || session?.currency || "USD",
        status,
        raw,
      });
    } catch (err) {
      if (err.code === 11000) {
        const ev = await PaymentEvent.findOne({ provider: providerName, eventId });
        return { alreadyProcessed: true, event: ev };
      }
      throw err;
    }

    // 4b. Conversión para AgenditApp Oficina IA: solo pagos confirmados y nuevos
    // (el PaymentEvent recién creado es la marca de idempotencia). Nunca lanza.
    // El primer cobro de una suscripción de PayPal llega en dos avisos: se envía una vez.
    const otherEventTypes = status === "succeeded" && providerName === "paypal" && sessionId
      ? (await PaymentEvent.find(
        { provider: providerName, sessionId, status: "succeeded", _id: { $ne: event._id } },
        { type: 1 },
      ).lean()).map((e) => e.type)
      : [];
    const repeatedCharge = isRepeatedFirstPaypalCharge({ provider: providerName, type, otherEventTypes });
    if (repeatedCharge) {
      console.log(`[Payment] ${providerName}:${eventId} repite el primer cobro de ${sessionId}; no se envía a la Oficina`);
    }
    if (status === "succeeded" && orgId && !repeatedCharge) {
      const previousPaid = await PaymentEvent.countDocuments({
        organizationId: orgId,
        status: "succeeded",
        _id: { $ne: event._id },
      });
      await emitSubscriptionPaid({
        organizationId: orgId,
        provider: providerName,
        providerEventId: eventId,
        amount: event.amount,
        currency: event.currency,
        firstPayment: previousPaid === 0,
        occurredAt: event.createdAt,
      });
    }

    if (extendedMembership) {
      await this.cancelReplacedSubscription(extendedMembership);
      // Sin esperar: el SMTP no debe retrasar la confirmación en pantalla. Solo llega
      // aquí quien creó el PaymentEvent, así que los correos salen una vez por pago.
      notifyPromoPaid({
        membershipId: extendedMembership._id,
        months: session.periodMonths,
        amount: event.amount,
        currency: event.currency,
        reference: eventId.replace(/^capture_/, ""),
      });
    }
    if (fromReplacedSubscription && status === "succeeded") {
      await alertPaymentIssue(
        "cobro de una suscripción reemplazada",
        `El negocio ${orgId} ya había pagado la promo y PayPal registró un cobro de ${amount} ${currency} de su suscripción anterior ${subscriptionId}.\nNo se sumó tiempo: devuelve el cobro en PayPal o suma ese mes a mano.`,
      );
    }

    // 5. Actualizar estado de la sesión (solo si existe)
    if (session) {
      if (status === "succeeded") {
        session.status = "succeeded";
        session.processed = true;
        session.processedAt = new Date();
        session.processedEventIds.push(eventId);
        await session.save();
      } else if (status === "failed") {
        session.status = "failed";
        session.processed = true;
        session.processedAt = new Date();
        await session.save();
      }
    }

    return { alreadyProcessed: false, event, session };
  },

  /**
   * Obtener sesiones de pago de una organización
   */
  async getPaymentHistory(organizationId) {
    return PaymentSession.find({ organizationId })
      .populate("planId")
      .sort({ createdAt: -1 });
  },
};

export default paymentService;
