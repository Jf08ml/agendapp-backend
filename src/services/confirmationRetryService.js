// services/confirmationRetryService.js
//
// Reintenta las confirmaciones de cita que no salieron porque WhatsApp Web estaba
// desconectado. Antes quedaban en "failed" para siempre aunque la sesión volviera a
// los pocos minutos. Corre en reminderJob, DESPUÉS de los recordatorios: si el cliente
// ya recibió el recordatorio (trae fecha y enlace), no se le manda además la confirmación.
//
// Una cita se reintenta si: falló por desconexión (ver DISCONNECTED_ERROR_PATTERN), se
// agendó hace menos de RETRY_MAX_AGE_HOURS, no ha empezado, sigue activa y el cliente
// no ha confirmado. Solo con la sesión lista y en el horario de envío del negocio.
import mongoose from "mongoose";
import moment from "moment-timezone";
import Appointment from "../models/appointmentModel.js";
import organizationModel from "../models/organizationModel.js";
import { recordConfirmationOutcome, sendConfirmationAndRecord } from "./appointmentService.js";
import packageService from "./packageService.js";
import waQuotaService, { WA_QUOTA_BLOCKED_REASON } from "./waQuotaService.js";
import whatsappService from "./sendWhatsappService.js";
import { isWithinSendHours } from "../utils/classReminders.js";
import {
  DISCONNECTED_ERROR_PATTERN,
  RETRY_MAX_AGE_HOURS,
  buildConfirmation,
  groupByMessage,
  isDisconnectedError,
  isReminderImminent,
} from "../utils/confirmationRetry.js";

// Marca puesta ANTES de enviar. No coincide con DISCONNECTED_ERROR_PATTERN, así que si
// el proceso se cae a mitad de un envío la cita no se reintenta (mejor eso que duplicar).
const CLAIMED = "Reintentando el envío";
const MAX_MESSAGES_PER_ORG = 20; // por pasada; el resto sale en la siguiente
const ACTIVE = { $in: ["pending", "confirmed"] };

// Al reconectar puede haber varias pendientes: espaciarlas, como hace el envío masivo.
const pause = () => new Promise((r) => setTimeout(r, 6000 + Math.random() * 9000));

async function retryMessage(org, ids) {
  const claim = await Appointment.updateMany(
    { _id: { $in: ids }, waConfirmationStatus: "failed", waConfirmationError: DISCONNECTED_ERROR_PATTERN },
    { $set: { waConfirmationError: CLAIMED } }
  );
  if (!claim.modifiedCount) return null;

  try {
    // Releer después de reclamar: pudo cancelarse, moverse o recordarse mientras tanto
    const appointments = await Appointment.find({
      _id: { $in: ids },
      waConfirmationError: CLAIMED,
      status: ACTIVE,
      startDate: { $gt: new Date() },
      reminderSent: { $ne: true },
    })
      .populate("client service employee")
      .sort({ startDate: 1 });
    if (!appointments.length) return null;

    const apptIds = appointments.map((a) => a._id);
    const phone = appointments[0].client?.phone_e164 || appointments[0].client?.phoneNumber;
    if (!phone) {
      await recordConfirmationOutcome(apptIds, "skipped", "Cliente sin teléfono utilizable");
      return null;
    }

    const sessions = appointments[0].seriesId ? await packageService.getPackageSessionLabels(appointments) : new Map();
    const { templateType, toggleType, data } = buildConfirmation({
      appointments,
      organization: org,
      serviceLabel: (a) => {
        const s = sessions.get(String(a._id));
        const name = a.service?.name || "Servicio";
        return s ? `${name} · Sesión ${s.number} de ${s.total}` : name;
      },
    });

    const { allowed, reason } = await waQuotaService.confirmationGate(org._id, appointments, {
      templateType: toggleType,
      timezone: org.timezone,
    });
    if (reason) {
      await recordConfirmationOutcome(apptIds, "blocked", reason);
      return null;
    }
    const overQuota = apptIds.filter((id) => !allowed.has(String(id)));
    if (overQuota.length) await recordConfirmationOutcome(overQuota, "blocked", WA_QUOTA_BLOCKED_REASON);

    return await sendConfirmationAndRecord(
      apptIds.filter((id) => allowed.has(String(id))),
      () =>
        whatsappService.sendNotification(org._id, phone, templateType, data, {
          externalRef: `confirmation:${apptIds.join(",")}`,
        })
    );
  } catch (err) {
    await recordConfirmationOutcome(ids, "failed", err?.message || String(err));
    return { status: "failed", reason: err?.message };
  }
}

async function retryOrganization(org, messages) {
  const local = moment.tz(org.timezone || "America/Bogota");
  if (!isWithinSendHours(local.hours() * 60 + local.minutes(), org.reminderSettings)) return 0;

  const due = messages.filter(
    (appts) => !appts.some((a) => isReminderImminent({ startDate: a.startDate, reminderSettings: org.reminderSettings }))
  );
  if (!due.length || !(await whatsappService.isClientReady(org.clientIdWhatsapp))) return 0;

  let sent = 0;
  for (const [i, appts] of due.slice(0, MAX_MESSAGES_PER_ORG).entries()) {
    if (i > 0) await pause();
    const outcome = await retryMessage(org, appts.map((a) => a._id));
    if (outcome?.status === "sent") sent++;
    // Se volvió a caer: las demás esperan a la próxima pasada
    if (outcome?.status === "failed" && isDisconnectedError(outcome.reason)) break;
  }
  return sent;
}

let running = false;

export async function retryFailedConfirmations() {
  if (running) return 0;
  running = true;
  try {
    const since = Math.floor(Date.now() / 1000) - RETRY_MAX_AGE_HOURS * 3600;
    const pending = await Appointment.find({
      // Fecha de creación vía _id: usa el índice en vez de recorrer la colección
      _id: { $gte: mongoose.Types.ObjectId.createFromTime(since) },
      waConfirmationStatus: "failed",
      waConfirmationError: DISCONNECTED_ERROR_PATTERN,
      startDate: { $gt: new Date() },
      status: ACTIVE,
      reminderSent: { $ne: true },
      clientConfirmed: { $ne: true },
    })
      .select("organizationId cancellationLink startDate")
      .sort({ startDate: 1 })
      .lean();
    if (!pending.length) return 0;

    const byOrg = new Map();
    for (const appts of groupByMessage(pending)) {
      const orgId = String(appts[0].organizationId);
      if (!byOrg.has(orgId)) byOrg.set(orgId, []);
      byOrg.get(orgId).push(appts);
    }

    const orgs = await organizationModel
      .find({ _id: { $in: [...byOrg.keys()] }, waConnectionType: { $ne: "meta" }, clientIdWhatsapp: { $nin: [null, ""] } })
      .select("name address phoneNumber timezone timeFormat reminderSettings clientIdWhatsapp")
      .lean();

    let total = 0;
    for (const org of orgs) {
      try {
        const sent = await retryOrganization(org, byOrg.get(String(org._id)));
        if (sent) console.log(`[${org.name}] ${sent} confirmación(es) reenviada(s) tras reconectar WhatsApp`);
        total += sent;
      } catch (err) {
        console.error(`[confirmationRetry] Error en ${org.name}:`, err?.message || err);
      }
    }
    return total;
  } finally {
    running = false;
  }
}
