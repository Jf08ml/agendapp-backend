// utils/paddle.js
//
// Lógica pura de Paddle Billing (sin red ni base de datos) para que se pueda
// probar con node --test: firma del webhook, montos, parseo de eventos y la
// URL a la que vuelve el cliente después de pagar.
//
// SessionId convention (PaymentSession / PaymentEvent):
//   pdl_{transactionId}       → checkout creado por nosotros (primer pago o pago único)
//   pdl_sub_{subscriptionId}  → eventos de una suscripción sin sesión propia
//                               (renovaciones, cancelación); se resuelven por
//                               Membership.paddleSubscriptionId

import crypto from "crypto";

// Paddle manda una firma por cada secreto activo (rotación) y el timestamp en
// segundos. 5 min de tolerancia contra reenvíos de un evento capturado.
export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/**
 * Verifica el header Paddle-Signature: "ts=1671552777;h1=eb4d...[;h1=...]".
 * Firma = HMAC-SHA256(secret, `${ts}:${rawBody}`) en hex.
 * Lanza Error si falta algo, si está vencida o si ninguna firma coincide.
 */
export function verifyPaddleSignature({ header, rawBody, secret, now = Date.now() }) {
  if (!secret) throw new Error("PADDLE_WEBHOOK_SECRET no está configurado");
  if (!header) throw new Error("Falta el header Paddle-Signature");
  if (typeof rawBody !== "string" || !rawBody) throw new Error("Falta el body crudo del webhook");

  let ts = null;
  const signatures = [];
  for (const part of String(header).split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === "ts") ts = value;
    else if (key === "h1" && value) signatures.push(value);
  }
  if (!ts || !/^\d+$/.test(ts) || signatures.length === 0) {
    throw new Error("Header Paddle-Signature malformado");
  }

  const ageSeconds = Math.abs(now / 1000 - Number(ts));
  if (ageSeconds > SIGNATURE_TOLERANCE_SECONDS) {
    throw new Error("Firma de Paddle vencida");
  }

  const expected = crypto.createHmac("sha256", secret).update(`${ts}:${rawBody}`).digest("hex");
  const expectedBuf = Buffer.from(expected, "hex");
  const ok = signatures.some((sig) => {
    if (!/^[0-9a-f]+$/i.test(sig)) return false;
    const sigBuf = Buffer.from(sig, "hex");
    return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
  });
  if (!ok) throw new Error("Firma de Paddle inválida");
  return true;
}

// Paddle expresa los montos como string en la unidad mínima de la moneda.
const ZERO_DECIMAL_CURRENCIES = new Set(["JPY", "KRW"]);

export function toMajorUnits(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return ZERO_DECIMAL_CURRENCIES.has(String(currency || "").toUpperCase()) ? n : n / 100;
}

function ignored(body) {
  return {
    eventId: `ignored_${body?.event_id || body?.notification_id || Date.now()}`,
    type: body?.event_type || "unknown",
    sessionId: null,
    amount: 0,
    currency: "USD",
    status: "ignored",
    raw: body,
  };
}

/**
 * Traduce un evento de Paddle al formato de paymentService.processPaymentEvent.
 *
 *   transaction.completed  → succeeded (primer pago, pago único o renovación)
 *   subscription.created   → linked (guarda el id de suscripción en la membresía)
 *   subscription.canceled  → cancelled (la membresía vence sola al final del período)
 *   resto                  → ignored
 *
 * subscription.past_due NO suspende: Paddle reintenta el cobro durante días y,
 * si nunca cobra, la membresía cae sola en past_due → suspended por fechas.
 */
export function parsePaddleEvent(body) {
  const type = body?.event_type;
  const data = body?.data || {};

  switch (type) {
    case "transaction.completed": {
      if (!data.id) throw new Error("transaction.completed sin data.id");
      const currency = String(data.currency_code || "USD").toUpperCase();
      const subscriptionId = data.subscription_id || null;
      const custom = data.custom_data || {};
      // Las renovaciones son transacciones nuevas (origin subscription_recurring):
      // no tienen PaymentSession propia y se resuelven por la suscripción.
      const isRenewal = !!subscriptionId && data.origin === "subscription_recurring";
      return {
        eventId: `txn_completed_${data.id}`,
        type,
        sessionId: isRenewal ? `pdl_sub_${subscriptionId}` : `pdl_${data.id}`,
        amount: toMajorUnits(data.details?.totals?.grand_total, currency),
        currency,
        status: "succeeded",
        subscriptionId,
        paddleCustomerId: data.customer_id || null,
        paymentMode: subscriptionId || custom.paymentMode === "subscription" ? "subscription" : "once",
        periodEnd: data.billing_period?.ends_at || null,
        customOrganizationId: custom.organizationId || null,
        customPlanId: custom.planId || null,
        priceIds: (data.items || []).map((it) => it?.price?.id || it?.price_id).filter(Boolean),
        raw: body,
      };
    }

    // Enlaza la suscripción con la membresía por la transacción que la creó, por
    // si transaction.completed llegara sin subscription_id (las renovaciones se
    // resuelven por Membership.paddleSubscriptionId).
    case "subscription.created": {
      if (!data.id) throw new Error("subscription.created sin data.id");
      if (!data.transaction_id) return ignored(body);
      return {
        eventId: `sub_created_${data.id}`,
        type,
        sessionId: `pdl_${data.transaction_id}`,
        amount: 0,
        currency: String(data.currency_code || "USD").toUpperCase(),
        status: "linked",
        subscriptionId: data.id,
        paddleCustomerId: data.customer_id || null,
        raw: body,
      };
    }

    case "subscription.canceled": {
      if (!data.id) throw new Error("subscription.canceled sin data.id");
      return {
        eventId: `sub_canceled_${data.id}`,
        type,
        sessionId: `pdl_sub_${data.id}`,
        amount: 0,
        currency: String(data.currency_code || "USD").toUpperCase(),
        status: "cancelled",
        subscriptionId: data.id,
        raw: body,
      };
    }

    default:
      return ignored(body);
  }
}

/**
 * La URL de retorno la manda el frontend (window.location.origin); solo se
 * acepta si es el subdominio del negocio, uno de sus dominios propios o, fuera
 * de producción, localhost o un origen de `devOrigins` (el frontend servido por
 * un túnel, p. ej. trycloudflare). Evita usar el checkout como redirector abierto.
 */
export function isAllowedReturnOrigin(origin, { slug, domains = [], allowLocalhost = false, devOrigins = [] }) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (allowLocalhost && devOrigins.some((d) => {
    try { return new URL(d).origin === url.origin; } catch { return false; }
  })) {
    return true;
  }
  const host = url.hostname.toLowerCase();
  if (allowLocalhost && (host === "localhost" || host === "127.0.0.1")) {
    return url.protocol === "http:" || url.protocol === "https:";
  }
  if (url.protocol !== "https:") return false;
  if (slug && host === `${String(slug).toLowerCase()}.agenditapp.com`) return true;
  return domains
    .map((d) => String(d || "").replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase())
    .filter(Boolean)
    .includes(host);
}
