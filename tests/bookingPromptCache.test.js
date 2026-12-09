// El prompt del asistente de reservas se cachea y se comparte entre todos los
// clientes del negocio: no puede llevar datos de una conversación en particular.
// Ejecutar: npm test  (node --test, sin base de datos ni red)
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildBookingSystemPrompt,
  buildBookingConversationContext,
} from "../src/booking-chatbot/bookingSystemPrompt.js";
import { isCreditExhaustedError } from "../src/utils/anthropicErrors.js";

const org = {
  _id: "org1",
  name: "Estudio Prueba",
  timezone: "America/Bogota",
  default_country: "CO",
  currency: "COP",
  reservationPolicy: "manual",
};

const PHONE_A = "+573001112233";
const PHONE_B = "+573004445566";

const clientA = {
  channel: "whatsapp",
  clientPhone: PHONE_A,
  pendingReservation: { services: [{ serviceId: "s1" }], startDate: "2026-12-10T15:00:00.000Z" },
  hasConfirmedBooking: true,
  pendingDeposit: {
    amountLabel: "$20.000",
    status: "pending",
    paymentUrl: "https://x.agenditapp.com/pago/comprobante?ref=abc",
    expiresAt: "2026-12-10T16:00:00.000Z",
    transferDetails: "Nequi 3001112233",
  },
};
const clientB = { channel: "whatsapp", clientPhone: PHONE_B };

test("el prompt de WhatsApp es idéntico para clientes distintos (caché compartida)", () => {
  const a = buildBookingSystemPrompt(org, clientA);
  const b = buildBookingSystemPrompt(org, clientB);
  assert.equal(a, b);
  assert.ok(!a.includes(PHONE_A));
  assert.ok(!a.includes("ESTADO ACTUAL"));
  assert.ok(a.includes("DATOS DE ESTA CONVERSACIÓN"), "el prompt remite al bloque de la conversación");
});

test("los datos de la conversación van en su propio bloque", () => {
  const ctx = buildBookingConversationContext(org, clientA);
  assert.ok(ctx.startsWith("═══ DATOS DE ESTA CONVERSACIÓN ═══"));
  assert.ok(ctx.includes(PHONE_A));
  assert.ok(ctx.includes("YA HAY UNA RESERVA CONFIRMADA"));
  assert.ok(ctx.includes("RESERVA PREPARADA SIN CONFIRMAR"));
  assert.ok(ctx.includes("ESTADO ACTUAL DEL ABONO ($20.000)"));
  assert.ok(ctx.includes("Nequi 3001112233"));

  const onlyPhone = buildBookingConversationContext(org, clientB);
  assert.ok(onlyPhone.includes(PHONE_B));
  assert.ok(!onlyPhone.includes("ESTADO ACTUAL"));
});

test("web no tiene bloque de conversación", () => {
  assert.equal(buildBookingConversationContext(org, { channel: "web", clientPhone: PHONE_A }), null);
  assert.equal(buildBookingConversationContext(org, {}), null);
});

test("detecta el error de saldo agotado de Anthropic", () => {
  const body = {
    type: "error",
    error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." },
  };
  assert.equal(isCreditExhaustedError({ status: 400, error: body, message: `400 ${JSON.stringify(body)}` }), true);
  assert.equal(isCreditExhaustedError({ status: 400, message: "400 max_tokens: field required" }), false);
  assert.equal(isCreditExhaustedError({ status: 429, message: "credit balance is too low" }), false);
  assert.equal(isCreditExhaustedError(null), false);
});
