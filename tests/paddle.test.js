// Pruebas de la lógica pura de Paddle (firma del webhook, montos, eventos, retorno).
// Ejecutar: npm test  (node --test, sin base de datos ni red)
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

import {
  verifyPaddleSignature,
  toMajorUnits,
  parsePaddleEvent,
  isAllowedReturnOrigin,
} from "../src/utils/paddle.js";

const SECRET = "pdl_ntfset_test_secret";
const NOW = 1_765_000_000_000; // ms
const TS = String(Math.floor(NOW / 1000));

function sign(rawBody, ts = TS, secret = SECRET) {
  return crypto.createHmac("sha256", secret).update(`${ts}:${rawBody}`).digest("hex");
}

test("Acepta una firma válida de Paddle", () => {
  const raw = JSON.stringify({ event_type: "transaction.completed" });
  const header = `ts=${TS};h1=${sign(raw)}`;
  assert.equal(verifyPaddleSignature({ header, rawBody: raw, secret: SECRET, now: NOW }), true);
});

test("Acepta si alguna de varias firmas coincide (rotación del secreto)", () => {
  const raw = "{}";
  const header = `ts=${TS};h1=${sign(raw, TS, "otro")};h1=${sign(raw)}`;
  assert.equal(verifyPaddleSignature({ header, rawBody: raw, secret: SECRET, now: NOW }), true);
});

test("Rechaza el body alterado, el secreto errado, la firma vencida y el header malformado", () => {
  const raw = '{"a":1}';
  const header = `ts=${TS};h1=${sign(raw)}`;
  assert.throws(() => verifyPaddleSignature({ header, rawBody: '{"a":2}', secret: SECRET, now: NOW }), /inválida/);
  assert.throws(() => verifyPaddleSignature({ header, rawBody: raw, secret: "x", now: NOW }), /inválida/);
  assert.throws(() => verifyPaddleSignature({ header, rawBody: raw, secret: SECRET, now: NOW + 10 * 60 * 1000 }), /vencida/);
  assert.throws(() => verifyPaddleSignature({ header: "h1=abc", rawBody: raw, secret: SECRET, now: NOW }), /malformado/);
  assert.throws(() => verifyPaddleSignature({ header: undefined, rawBody: raw, secret: SECRET, now: NOW }), /Falta/);
  assert.throws(() => verifyPaddleSignature({ header, rawBody: raw, secret: "", now: NOW }), /no está configurado/);
  assert.throws(() => verifyPaddleSignature({ header: `ts=${TS};h1=zz`, rawBody: raw, secret: SECRET, now: NOW }), /inválida/);
});

test("Convierte montos de unidad mínima a unidad principal", () => {
  assert.equal(toMajorUnits("2900", "USD"), 29);
  assert.equal(toMajorUnits("9990000", "cop"), 99900);
  assert.equal(toMajorUnits("3000", "JPY"), 3000);
  assert.equal(toMajorUnits(undefined, "USD"), 0);
});

const baseTxn = {
  id: "txn_01",
  status: "completed",
  customer_id: "ctm_01",
  currency_code: "USD",
  origin: "web",
  custom_data: { organizationId: "64a0000000000000000000aa", planId: "64a0000000000000000000bb", paymentMode: "subscription" },
  details: { totals: { grand_total: "2900" } },
  items: [{ price: { id: "pri_month" }, quantity: 1 }],
};

test("Primer pago de una suscripción: sesión del checkout y fin del período de Paddle", () => {
  const parsed = parsePaddleEvent({
    event_id: "evt_1",
    event_type: "transaction.completed",
    data: { ...baseTxn, subscription_id: "sub_01", billing_period: { starts_at: "2026-12-11T00:00:00Z", ends_at: "2027-01-11T00:00:00Z" } },
  });
  assert.equal(parsed.eventId, "txn_completed_txn_01");
  assert.equal(parsed.sessionId, "pdl_txn_01");
  assert.equal(parsed.status, "succeeded");
  assert.equal(parsed.amount, 29);
  assert.equal(parsed.subscriptionId, "sub_01");
  assert.equal(parsed.paymentMode, "subscription");
  assert.equal(parsed.periodEnd, "2027-01-11T00:00:00Z");
  assert.equal(parsed.paddleCustomerId, "ctm_01");
  assert.deepEqual(parsed.priceIds, ["pri_month"]);
});

test("Renovación: se resuelve por la suscripción, no por una sesión", () => {
  const parsed = parsePaddleEvent({
    event_type: "transaction.completed",
    data: { ...baseTxn, id: "txn_02", origin: "subscription_recurring", subscription_id: "sub_01" },
  });
  assert.equal(parsed.sessionId, "pdl_sub_sub_01");
  assert.equal(parsed.eventId, "txn_completed_txn_02");
});

test("Pago único: sin suscripción, modo once", () => {
  const parsed = parsePaddleEvent({
    event_type: "transaction.completed",
    data: { ...baseTxn, subscription_id: null, custom_data: { ...baseTxn.custom_data, paymentMode: "once" } },
  });
  assert.equal(parsed.paymentMode, "once");
  assert.equal(parsed.subscriptionId, null);
  assert.equal(parsed.periodEnd, null);
});

test("Suscripción creada y cancelada; el resto se ignora", () => {
  const created = parsePaddleEvent({ event_type: "subscription.created", data: { id: "sub_01", transaction_id: "txn_01", customer_id: "ctm_01" } });
  assert.equal(created.status, "linked");
  assert.equal(created.sessionId, "pdl_txn_01");

  const canceled = parsePaddleEvent({ event_type: "subscription.canceled", data: { id: "sub_01" } });
  assert.equal(canceled.status, "cancelled");
  assert.equal(canceled.sessionId, "pdl_sub_sub_01");

  const other = parsePaddleEvent({ event_id: "evt_9", event_type: "subscription.past_due", data: { id: "sub_01" } });
  assert.equal(other.status, "ignored");
  assert.equal(other.sessionId, null);
});

test("La URL de retorno solo puede ser del negocio", () => {
  const org = { slug: "mibarberia", domains: ["www.mibarberia.com", "https://reservas.mibarberia.co/"] };
  assert.equal(isAllowedReturnOrigin("https://mibarberia.agenditapp.com", org), true);
  assert.equal(isAllowedReturnOrigin("https://www.mibarberia.com", org), true);
  assert.equal(isAllowedReturnOrigin("https://reservas.mibarberia.co", org), true);
  assert.equal(isAllowedReturnOrigin("https://otra.agenditapp.com", org), false);
  assert.equal(isAllowedReturnOrigin("http://mibarberia.agenditapp.com", org), false);
  assert.equal(isAllowedReturnOrigin("https://evil.com", org), false);
  assert.equal(isAllowedReturnOrigin("no es url", org), false);
  assert.equal(isAllowedReturnOrigin("http://localhost:5173", org), false);
  assert.equal(isAllowedReturnOrigin("http://localhost:5173", { ...org, allowLocalhost: true }), true);
});

test("Fuera de producción vale el sitio de /pagar (frontend por túnel); en producción no", () => {
  const org = { slug: "mibarberia", domains: [] };
  const devOrigins = ["https://abc-def.trycloudflare.com/pagar"];
  assert.equal(isAllowedReturnOrigin("https://abc-def.trycloudflare.com", { ...org, allowLocalhost: true, devOrigins }), true);
  assert.equal(isAllowedReturnOrigin("https://otro.trycloudflare.com", { ...org, allowLocalhost: true, devOrigins }), false);
  assert.equal(isAllowedReturnOrigin("https://abc-def.trycloudflare.com", { ...org, allowLocalhost: false, devOrigins }), false);
  assert.equal(isAllowedReturnOrigin("https://abc-def.trycloudflare.com", { ...org, allowLocalhost: true, devOrigins: ["no es url"] }), false);
});
