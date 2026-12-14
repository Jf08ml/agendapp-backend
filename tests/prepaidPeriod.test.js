// Ejecutar: npm test  (node --test, sin base de datos ni red)
import { test } from "node:test";
import assert from "node:assert/strict";

import { extendPeriodEnd, keepLongerPeriodEnd } from "../src/utils/prepaidPeriod.js";
import { getRenewalPromoOffer, renewalPromoCharge } from "../src/constants/renewalPromo.js";

const now = new Date("2026-12-14T15:00:00.000Z");

test("Suma los meses al vencimiento actual, no a hoy", () => {
  assert.equal(extendPeriodEnd("2026-12-28T04:59:59.000Z", 12, now).toISOString(), "2027-12-28T04:59:59.000Z");
  assert.equal(extendPeriodEnd("2026-12-28T04:59:59.000Z", 6, now).toISOString(), "2027-06-28T04:59:59.000Z");
});

test("Vencido o sin fin: cuenta desde hoy", () => {
  assert.equal(extendPeriodEnd("2026-12-12T00:00:00.000Z", 12, now).toISOString(), "2027-12-14T15:00:00.000Z");
  assert.equal(extendPeriodEnd(null, 6, now).toISOString(), "2027-06-14T15:00:00.000Z");
});

test("Fin de mes: 31 de diciembre + 6 meses = 30 de junio (hora Bogotá)", () => {
  assert.equal(extendPeriodEnd("2027-01-01T04:59:59.000Z", 6, now).toISOString(), "2027-07-01T04:59:59.000Z");
});

test("Un cobro mensual del mismo plan no acorta el año pagado", () => {
  const year = new Date("2027-12-28T00:00:00.000Z");
  const month = new Date("2027-01-14T00:00:00.000Z");
  assert.deepEqual(keepLongerPeriodEnd({ currentPeriodEnd: year, newPeriodEnd: month, samePlan: true }), year);
  assert.deepEqual(keepLongerPeriodEnd({ currentPeriodEnd: now, newPeriodEnd: month, samePlan: true }), month);
  // Cambio de plan: rige el periodo del plan nuevo, como antes
  assert.deepEqual(keepLongerPeriodEnd({ currentPeriodEnd: year, newPeriodEnd: month, samePlan: false }), month);
  assert.deepEqual(keepLongerPeriodEnd({ currentPeriodEnd: null, newPeriodEnd: month, samePlan: true }), month);
});

test("Cada opción cobra su precio y suma sus meses", () => {
  const offer = getRenewalPromoOffer({ planSlug: "plan-marca-propia", status: "active", currentPeriodEnd: "2026-12-28T00:00:00.000Z", now });
  assert.deepEqual(renewalPromoCharge(offer, "annual"), { amount: 299, months: 12, label: "anual" });
  assert.deepEqual(renewalPromoCharge(offer, "semiannual"), { amount: 165, months: 6, label: "semestral" });
  assert.equal(renewalPromoCharge(offer, "gratis"), null);
});
