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

    // 3. Activar o gestionar membresía según status
    if (status === "succeeded") {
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
      const membership = await Membership.findOne({ organizationId: orgId });
      if (membership) {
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
