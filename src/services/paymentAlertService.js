// services/paymentAlertService.js
// Avisos a AgenditApp (no al negocio) sobre pagos que necesitan una persona.
import { sendMail } from "./mailService.js";

/** Correo a PLATFORM_ALERT_EMAIL (o al buzón de la plataforma). Nunca lanza. */
export async function alertPaymentIssue(subject, text) {
  console.error(`[Payment] ALERTA: ${subject} — ${text}`);
  try {
    const result = await sendMail({
      to: process.env.PLATFORM_ALERT_EMAIL || process.env.SMTP_USER,
      subject: `⚠️ AgenditApp pagos: ${subject}`,
      text,
      html: `<p>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}</p>`,
    });
    if (!result.ok) console.error("[Payment] No se pudo enviar la alerta:", result.error || result.skipped);
  } catch (err) {
    console.error("[Payment] No se pudo enviar la alerta:", err.message);
  }
}
