import moment from "moment-timezone";
import { BRAND } from "./welcomeEmail.js";
import { button, escapeHtml, frame } from "./accessEmails.js";
import { panelLoginUrl } from "../panelLinks.js";

// Correos del pago de la promo «Asegura tu 2027»: la confirmación al dueño y el
// aviso interno a AgenditApp. Puros (sin red ni DB).

const longDate = (date) => moment.tz(date, "America/Bogota").locale("es").format("D [de] MMMM [de] YYYY");
const optionLabel = (months) => (months === 12 ? "anual" : months === 6 ? "semestral" : `${months} meses`);

const rowsHtml = (rows) => `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.soft};border-radius:12px;">${rows
                .map(([label, value]) => `
                <tr>
                  <td style="padding:10px 16px;font-size:14px;color:${BRAND.muted};">${escapeHtml(label)}</td>
                  <td align="right" style="padding:10px 16px;font-size:15px;font-weight:600;color:${BRAND.heading};">${escapeHtml(value)}</td>
                </tr>`)
                .join("")}
              </table>`;

/**
 * Confirmación al dueño.
 * @param {{ ownerName?: string, businessName: string, slug: string, planName: string, months: number,
 *   amount: number, currency: string, paidUntil: Date, subscriptionStatus?: "pending"|"cancelled"|null, reference: string }} data
 */
export function buildPromoPaidEmail({
  ownerName, businessName, slug, planName, months, amount, currency, paidUntil, subscriptionStatus, reference,
}) {
  const name = String(ownerName || "").trim();
  const greeting = name ? `¡Gracias, ${name}!` : "¡Gracias por tu pago!";
  const until = longDate(paidUntil);
  const subject = `Recibimos tu pago: ${businessName} queda pagado hasta el ${until}`;
  const rows = [
    ["Plan", `${planName} ${optionLabel(months)}`],
    ["Monto", `$${amount} ${currency}`],
    ["Pagado hasta", until],
    ["Referencia de PayPal", reference],
  ];
  const renewalNote =
    subscriptionStatus === "cancelled"
      ? "Cancelamos tu renovación automática anterior en PayPal: no te volverá a cobrar."
      : subscriptionStatus === "pending"
        ? "Estamos cancelando tu renovación automática anterior en PayPal. No tienes que hacer nada."
        : "";
  const onceNote = "Es un pago único: no se renueva solo. Te avisaremos antes de que venza.";
  const url = panelLoginUrl(slug);

  const text = [
    greeting,
    "",
    `Recibimos el pago del plan de ${businessName} en AgenditApp.`,
    "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "",
    ...(renewalNote ? [renewalNote] : []),
    onceNote,
    "",
    `Entra a tu panel: ${url}`,
    `¿Dudas? Responde a este correo o escríbenos por WhatsApp: ${BRAND.supportWaUrl}`,
    "",
    "El equipo de AgenditApp",
  ].join("\n");

  const inner = `
              <h1 style="margin:0 0 10px;font-size:22px;line-height:1.3;color:${BRAND.heading};">${escapeHtml(greeting)}</h1>
              <p style="margin:0 0 22px;font-size:16px;line-height:1.6;color:${BRAND.body};">Recibimos el pago del plan de <strong style="color:${BRAND.heading};">${escapeHtml(businessName)}</strong> en AgenditApp.</p>
              ${rowsHtml(rows)}
              <p style="margin:20px 0 0;font-size:15px;line-height:1.6;color:${BRAND.body};">${renewalNote ? `${renewalNote}<br>` : ""}${onceNote}</p>
              ${button(url, "Entrar a mi panel")}
              <p style="margin:16px 0 0;text-align:center;font-size:13px;line-height:1.6;color:${BRAND.muted};">¿Dudas? Responde este correo o <a href="${BRAND.supportWaUrl}" style="color:${BRAND.blue};text-decoration:none;font-weight:600;">escríbenos por WhatsApp</a>.</p>`;

  return {
    subject,
    text,
    html: frame({
      subject,
      preheader: `Plan ${planName} ${optionLabel(months)} por $${amount} ${currency}.`,
      inner,
      footerNote: "Recibes este correo porque pagaste tu plan de AgenditApp.",
    }),
  };
}

/** Aviso interno a AgenditApp. Mismos datos, más el correo y el id del negocio. */
export function buildPromoPaidInternalEmail({
  businessName, email, organizationId, planName, months, amount, currency, paidUntil, subscriptionStatus, reference,
}) {
  const subject = `💰 ${businessName} pagó la promo: ${planName} ${optionLabel(months)} ($${amount} ${currency})`;
  const rows = [
    ["Negocio", businessName],
    ["Correo del dueño", email || "—"],
    ["Plan", `${planName} ${optionLabel(months)}`],
    ["Monto", `$${amount} ${currency}`],
    ["Pagado hasta", longDate(paidUntil)],
    [
      "Suscripción anterior",
      subscriptionStatus === "cancelled"
        ? "Cancelada en PayPal"
        : subscriptionStatus === "pending" ? "Sin cancelar aún (se reintenta)" : "No tenía",
    ],
    ["Referencia de PayPal", reference],
    ["ID del negocio", String(organizationId)],
  ];
  const inner = `
              <h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;color:${BRAND.heading};">Nuevo pago de la promo</h1>
              ${rowsHtml(rows)}`;
  return {
    subject,
    text: rows.map(([label, value]) => `${label}: ${value}`).join("\n"),
    html: frame({ subject, preheader: `Pagado hasta el ${longDate(paidUntil)}.`, inner, footerNote: "Aviso interno de pagos." }),
  };
}
