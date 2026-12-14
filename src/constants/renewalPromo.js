// constants/renewalPromo.js
//
// Promo "Asegura tu 2027" (dic 2026): pop-up en la agenda del DUEÑO de los negocios
// que pagan, ofreciendo el plan anual (2 meses gratis) o semestral. Se paga con
// PayPal en el mismo pop-up (paymentService.createRenewalPromoOrder) o por
// WhatsApp con AgenditApp (transferencia, registro manual). Para la "última llamada" de
// enero basta con cambiar `endsAt` (y los textos del modal); para apagarla, una
// fecha pasada.
//
// Puro (sin DB): se prueba en tests/renewalPromo.test.js.

export const RENEWAL_PROMO = {
  id: "asegura-2027",
  // Fin del 31 de diciembre de 2026 en Bogotá (UTC-5).
  endsAt: "2027-01-01T05:00:00.000Z",
  // Quien ya tomó el anual o el semestral queda con el periodo pagado más allá de
  // esta fecha (el semestral más corto, desde el 11 dic, llega a junio): no se le
  // muestra. Así el pop-up desaparece solo al registrar el pago.
  alreadyPaidIfPeriodEndsAfter: "2027-04-01T00:00:00.000Z",
  snoozeDays: 3,
  // En los últimos días la pausa se acorta.
  finalStretchDays: 3,
  finalStretchSnoozeDays: 1,
  // Precios en USD, iguales a la hoja de seguimiento.
  plans: {
    "plan-esencial": { planName: "Esencial", monthly: 20, semiannual: 109, annual: 199 },
    "plan-esencial-subdominio-legacy": { planName: "Esencial", monthly: 15, semiannual: 82, annual: 150 },
    "plan-marca-propia": { planName: "Marca", monthly: 30, semiannual: 165, annual: 299 },
    "plan-starter": { planName: "Starter", monthly: 12, semiannual: 65, annual: 120 },
  },
};

const ELIGIBLE_STATUSES = new Set(["active", "past_due"]);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Decide si el negocio ve la promo y con qué precios.
 * @returns {null | object} null = no se muestra.
 */
export function getRenewalPromoOffer({
  planSlug,
  status,
  currentPeriodEnd,
  now = new Date(),
  promo = RENEWAL_PROMO,
}) {
  const endsAt = new Date(promo.endsAt);
  if (!(now < endsAt)) return null;

  const prices = promo.plans[planSlug];
  if (!prices) return null;
  if (!ELIGIBLE_STATUSES.has(status)) return null;

  if (currentPeriodEnd && new Date(currentPeriodEnd) >= new Date(promo.alreadyPaidIfPeriodEndsAfter)) {
    return null;
  }

  const daysLeft = Math.max(1, Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS));
  const snoozeDays = daysLeft <= promo.finalStretchDays ? promo.finalStretchSnoozeDays : promo.snoozeDays;

  return {
    id: promo.id,
    planName: prices.planName,
    currency: "USD",
    monthly: prices.monthly,
    semiannual: prices.semiannual,
    annual: prices.annual,
    annualSavings: prices.monthly * 12 - prices.annual,
    semiannualSavings: prices.monthly * 6 - prices.semiannual,
    endsAt: promo.endsAt,
    daysLeft,
    snoozeDays,
  };
}

/** Lo que se cobra y los meses que suma cada opción; null si la opción no existe. */
export function renewalPromoCharge(offer, option) {
  if (option === "annual") return { amount: offer.annual, months: 12, label: "anual" };
  if (option === "semiannual") return { amount: offer.semiannual, months: 6, label: "semestral" };
  return null;
}

/**
 * El mensaje que arma el pop-up (RenewalPromoModal.tsx) incluye esta frase. Si
 * llega al número de AgenditApp, el agente IA admin no lo contesta: queda en el
 * inbox de superadmin para que responda una persona.
 */
export function isRenewalPromoMessage(body) {
  return /asegurar mi 2027/i.test(body || "");
}

/** Número de WhatsApp (solo dígitos) al que escriben los interesados. */
export function promoWhatsappPhone(env = process.env) {
  const raw = env.PROMO_WHATSAPP_PHONE || env.META_AGENDITAPP_PHONE || "";
  return raw.replace(/\D/g, "") || null;
}
