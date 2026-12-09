// services/anthropicBillingAlert.js
//
// Aviso a AgenditApp cuando la cuenta de Anthropic se queda sin saldo: en ese
// momento fallan TODOS los asistentes (reservas web/WhatsApp, panel, agente admin
// por WhatsApp, validador de comprobantes) y los clientes reciben "tuve un
// problema". Correo a PLATFORM_ALERT_EMAIL (o al buzón SMTP de la plataforma),
// como máximo uno por hora — un solo contenedor, así que basta en memoria.
// El WhatsApp del número de la plataforma no sirve aquí: sin plantilla solo llega
// si el dueño escribió en las últimas 24 h.

import { sendMail } from "./mailService.js";
import { isCreditExhaustedError } from "../utils/anthropicErrors.js";

const ALERT_COOLDOWN_MS = 60 * 60 * 1000;
let lastAlertAt = 0;

async function alertCreditExhausted(source) {
  console.error(`[anthropic] SIN SALDO en la cuenta de Anthropic — falló: ${source}`);
  const now = Date.now();
  if (now - lastAlertAt < ALERT_COOLDOWN_MS) return;
  lastAlertAt = now;

  const to = process.env.PLATFORM_ALERT_EMAIL || process.env.SMTP_USER;
  const text =
    `La cuenta de Anthropic se quedó sin saldo (falló: ${source}).\n\n` +
    "Mientras no se recargue, los asistentes de IA no responden: reservas por web y WhatsApp, " +
    "asistente del panel, agente admin por WhatsApp y validador de comprobantes.\n\n" +
    "Recarga en https://console.anthropic.com/settings/billing y activa la recarga automática.\n" +
    "Este aviso se repite como máximo una vez por hora mientras siga fallando.";
  const result = await sendMail({
    to,
    subject: "⚠️ AgenditApp: la IA está caída — sin saldo en Anthropic",
    text,
    html: `<p>${text.replace(/\n/g, "<br>")}</p>`,
  });
  if (!result.ok) console.error("[anthropic] No se pudo enviar el aviso de saldo:", result.error || result.skipped);
}

/**
 * Envuelve una llamada a la API de Anthropic: si falla por saldo agotado, avisa
 * (sin bloquear) y relanza el error tal cual para que el caller siga como antes.
 * @param {string} source - qué asistente hizo la llamada (para el aviso)
 * @param {Promise} request - p. ej. anthropic.messages.create({...})
 */
export async function withBillingAlert(source, request) {
  try {
    return await request;
  } catch (err) {
    if (isCreditExhaustedError(err)) {
      alertCreditExhausted(source).catch((e) => console.error("[anthropic] Error en aviso de saldo:", e.message));
    }
    throw err;
  }
}
