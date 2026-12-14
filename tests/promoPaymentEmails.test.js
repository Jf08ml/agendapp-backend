// Ejecutar: npm test  (node --test, sin base de datos ni red)
import { test } from "node:test";
import assert from "node:assert/strict";

import { buildPromoPaidEmail, buildPromoPaidInternalEmail } from "../src/utils/emailTemplates/promoPaymentEmails.js";

const data = {
  organizationId: "abc123", businessName: "Nails & Co", ownerName: "Ana", email: "ana@example.com", slug: "nails",
  planName: "Plan Marca", months: 12, amount: 299, currency: "USD", reference: "9AB",
  // 11 de enero en Bogotá, ya 12 en UTC
  paidUntil: new Date("2028-01-12T03:03:11.000Z"), subscriptionStatus: "cancelled",
};

test("Al dueño: plan, monto, fecha de Bogotá y suscripción cancelada", () => {
  const mail = buildPromoPaidEmail(data);
  assert.match(mail.subject, /11 de enero de 2028/);
  assert.match(mail.text, /Plan Marca anual/);
  assert.match(mail.text, /\$299 USD/);
  assert.match(mail.text, /no te volverá a cobrar/);
  assert.match(mail.html, /Nails &amp; Co/);
  assert.match(mail.html, /https:\/\/nails\.agenditapp\.com\/login-admin/);
});

test("Sin suscripción anterior no la menciona; semestral", () => {
  const mail = buildPromoPaidEmail({ ...data, months: 6, subscriptionStatus: null });
  assert.doesNotMatch(mail.text, /renovación automática anterior/);
  assert.match(mail.text, /Plan Marca semestral/);
});

test("Aviso interno: quién pagó, cuánto y cómo quedó la suscripción", () => {
  const mail = buildPromoPaidInternalEmail({ ...data, subscriptionStatus: "pending" });
  assert.match(mail.subject, /Nails & Co pagó la promo/);
  assert.match(mail.text, /ana@example\.com/);
  assert.match(mail.text, /Sin cancelar aún/);
});
