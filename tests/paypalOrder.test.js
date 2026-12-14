// Ejecutar: npm test  (node --test, sin base de datos ni red)
import { test } from "node:test";
import assert from "node:assert/strict";

import { orderAmountProblem } from "../src/utils/paypalOrder.js";

const order = (value, currency_code = "USD") => ({ purchase_units: [{ amount: { value, currency_code } }] });
const expected = { amount: 20, currency: "USD" };

test("Acepta el monto exacto del plan", () => {
  assert.equal(orderAmountProblem(order("20.00"), expected), null);
  assert.equal(orderAmountProblem(order("19.99"), { amount: 19.99, currency: "usd" }), null);
});

test("Rechaza un pago menor, en otra moneda o sin monto", () => {
  assert.ok(orderAmountProblem(order("1.00"), expected));
  assert.ok(orderAmountProblem(order("19.99"), expected));
  assert.ok(orderAmountProblem(order("20.00", "MXN"), expected));
  assert.ok(orderAmountProblem({}, expected));
  assert.ok(orderAmountProblem(order("abc"), expected));
});

test("Un plan gratuito no se activa pagando", () => {
  assert.ok(orderAmountProblem(order("0.00"), { amount: 0, currency: "USD" }));
});

test("Orden ya capturada sin amount: usa el del cobro", () => {
  const captured = { purchase_units: [{ payments: { captures: [{ amount: { value: "20.00", currency_code: "USD" } }] } }] };
  assert.equal(orderAmountProblem(captured, expected), null);
});
