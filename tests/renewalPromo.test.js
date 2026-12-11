// Pruebas de la elegibilidad del pop-up "Asegura tu 2027".
// Ejecutar: npm test  (node --test, sin base de datos ni red)
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  getRenewalPromoOffer,
  isRenewalPromoMessage,
  promoWhatsappPhone,
  RENEWAL_PROMO,
} from "../src/constants/renewalPromo.js";

test("Reconoce el mensaje que arma el pop-up (el agente IA no lo contesta)", () => {
  assert.ok(isRenewalPromoMessage(
    "Hola, soy de Nails Club. Quiero la promo para asegurar mi 2027 con el Plan Esencial anual ($199 USD). ¿Me pasas los datos para pagar?",
  ));
  assert.equal(isRenewalPromoMessage("¿Cuántas citas tengo mañana?"), false);
  assert.equal(isRenewalPromoMessage(undefined), false);
});

const now = new Date("2026-12-12T15:00:00.000Z");
const base = { planSlug: "plan-esencial", status: "active", currentPeriodEnd: "2026-12-20T00:00:00.000Z", now };

test("Esencial al día ve la promo con sus precios", () => {
  const offer = getRenewalPromoOffer(base);
  assert.equal(offer.planName, "Esencial");
  assert.equal(offer.annual, 199);
  assert.equal(offer.semiannual, 109);
  assert.equal(offer.annualSavings, 41);
  assert.equal(offer.semiannualSavings, 11);
  assert.equal(offer.snoozeDays, 3);
  assert.equal(offer.daysLeft, 20);
});

test("Marca y past_due también la ven", () => {
  const offer = getRenewalPromoOffer({ ...base, planSlug: "plan-marca-propia", status: "past_due" });
  assert.equal(offer.annual, 299);
  assert.equal(offer.planName, "Marca");
});

test("Gratuito, demo, trial o suspendido no la ven", () => {
  assert.equal(getRenewalPromoOffer({ ...base, planSlug: "plan-gratuito" }), null);
  assert.equal(getRenewalPromoOffer({ ...base, planSlug: "plan-demo" }), null);
  assert.equal(getRenewalPromoOffer({ ...base, status: "trial" }), null);
  assert.equal(getRenewalPromoOffer({ ...base, status: "suspended" }), null);
});

test("Quien ya pagó anual o semestral deja de verla", () => {
  assert.equal(getRenewalPromoOffer({ ...base, currentPeriodEnd: "2027-06-13T00:00:00.000Z" }), null);
  assert.equal(getRenewalPromoOffer({ ...base, currentPeriodEnd: "2027-12-20T00:00:00.000Z" }), null);
  // Renovación mensual normal en febrero: todavía la ve.
  assert.ok(getRenewalPromoOffer({ ...base, currentPeriodEnd: "2027-02-09T00:00:00.000Z" }));
});

test("Se apaga al terminar el 31 de diciembre (hora Bogotá)", () => {
  assert.ok(getRenewalPromoOffer({ ...base, now: new Date("2027-01-01T04:59:00.000Z") }));
  assert.equal(getRenewalPromoOffer({ ...base, now: new Date(RENEWAL_PROMO.endsAt) }), null);
});

test("En los últimos 3 días la pausa baja a 1 día", () => {
  const offer = getRenewalPromoOffer({ ...base, now: new Date("2026-12-29T15:00:00.000Z") });
  assert.equal(offer.daysLeft, 3);
  assert.equal(offer.snoozeDays, 1);
});

test("Número de WhatsApp: variable propia, si no el de AgenditApp, solo dígitos", () => {
  assert.equal(promoWhatsappPhone({ PROMO_WHATSAPP_PHONE: "+57 300 123 4567", META_AGENDITAPP_PHONE: "1" }), "573001234567");
  assert.equal(promoWhatsappPhone({ META_AGENDITAPP_PHONE: "573009998877" }), "573009998877");
  assert.equal(promoWhatsappPhone({}), null);
});
