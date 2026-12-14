// services/promoPaymentNotifier.js
// Correos cuando un negocio paga la promo en línea: confirmación al dueño y aviso
// a AgenditApp. Nunca lanza: el pago ya quedó aplicado.
import Membership from "../models/membershipModel.js";
import Organization from "../models/organizationModel.js";
import Plan from "../models/planModel.js";
import { sendMail } from "./mailService.js";
import { buildPromoPaidEmail, buildPromoPaidInternalEmail } from "../utils/emailTemplates/promoPaymentEmails.js";

/**
 * @param {{ membershipId: any, months: number, amount: number, currency: string, reference: string }} payment
 */
export async function notifyPromoPaid({ membershipId, months, amount, currency, reference }) {
  try {
    // Se relee: la cancelación de la suscripción acaba de cambiar su estado
    const membership = await Membership.findById(membershipId).lean();
    const [org, plan] = await Promise.all([
      Organization.findById(membership.organizationId).select("name ownerName email slug").lean(),
      Plan.findById(membership.planId).select("displayName").lean(),
    ]);
    const data = {
      organizationId: org._id,
      businessName: org.name,
      ownerName: org.ownerName,
      email: org.email,
      slug: org.slug,
      planName: plan.displayName,
      months,
      amount,
      currency,
      reference,
      paidUntil: membership.currentPeriodEnd,
      subscriptionStatus: membership.replacedSubscription?.status || null,
    };

    const [owner, internal] = await Promise.all([
      // Copia oculta al buzón de la plataforma: lo enviado por SMTP no queda en «Enviados»
      sendMail({ to: org.email, bcc: process.env.SMTP_USER, ...buildPromoPaidEmail(data) }),
      sendMail({ to: process.env.PLATFORM_ALERT_EMAIL || process.env.SMTP_USER, ...buildPromoPaidInternalEmail(data) }),
    ]);
    if (!owner.ok) console.error(`[Payment] Confirmación al dueño no enviada (org ${org._id}):`, owner.error || owner.skipped);
    if (!internal.ok) console.error(`[Payment] Aviso interno no enviado (org ${org._id}):`, internal.error || internal.skipped);
  } catch (err) {
    console.error("[Payment] Error en los correos de la promo:", err.message);
  }
}
