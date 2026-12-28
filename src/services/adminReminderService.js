import Appointment from "../models/appointmentModel.js";
import Organization from "../models/organizationModel.js";
import notificationService from "./notificationService.js";
import subscriptionService from "./subscriptionService.js";
import { buildAdminReminder, reminderCutoff, resolveAdminReminder } from "../utils/adminReminder.js";

const AGENDA_ROUTE = "/gestionar-agenda";
const CLOSED_STATUSES = ["cancelled", "cancelled_by_customer", "cancelled_by_admin", "attended", "no_show"];

const remindOrganization = async (org) => {
  const { hoursBefore } = resolveAdminReminder(org.adminReminderPreferences);
  const now = new Date();

  // adminReminderFor guarda la hora de inicio ya avisada: si la cita se mueve deja
  // de coincidir y se vuelve a avisar, sin reiniciar nada al reprogramar.
  const pending = {
    organizationId: org._id,
    startDate: { $gt: now, $lte: reminderCutoff(now, hoursBefore) },
    status: { $nin: CLOSED_STATUSES },
    $expr: { $ne: ["$adminReminderFor", "$startDate"] },
  };

  const appointments = await Appointment.find(pending)
    .select("startDate client service employee")
    .sort({ startDate: 1 })
    .populate("client", "name")
    .populate("service", "name")
    .populate("employee", "names")
    .lean();
  if (!appointments.length) return false;

  // Marcar antes de avisar: un fallo a mitad de camino nunca duplica el aviso.
  const marked = await Appointment.updateMany(
    { ...pending, _id: { $in: appointments.map((a) => a._id) } },
    [{ $set: { adminReminderFor: "$startDate" } }]
  );
  if (!marked.modifiedCount) return false;

  const { title, message } = buildAdminReminder({ appointments, organization: org, now });
  const results = await Promise.allSettled([
    // Sin employeeId = notificación del administrador
    notificationService.createNotification({
      title,
      message,
      organizationId: org._id,
      type: "reminder",
      status: "unread",
      frontendRoute: AGENDA_ROUTE,
    }),
    // El administrador se suscribe con el _id de la organización
    subscriptionService.sendNotificationToUser(
      org._id,
      JSON.stringify({ title, message, icon: org.branding?.pwaIcon, url: AGENDA_ROUTE })
    ),
  ]);
  for (const r of results) {
    if (r.status === "rejected") {
      console.error(`[adminReminderService] Error avisando a ${org._id}:`, r.reason?.message || r.reason);
    }
  }
  return true;
};

const adminReminderService = {
  /** Avisa (push + campana) las próximas citas a los administradores que lo activaron. */
  sendAdminReminders: async () => {
    const organizations = await Organization.find({
      "adminReminderPreferences.enabled": true,
      hasAccessBlocked: { $ne: true },
    })
      .select("timezone timeFormat branding.pwaIcon adminReminderPreferences")
      .lean();

    let sent = 0;
    for (const org of organizations) {
      try {
        if (await remindOrganization(org)) sent += 1;
      } catch (error) {
        console.error(`[adminReminderService] Error en organización ${org._id}:`, error?.message || error);
      }
    }
    if (sent > 0) console.log(`[adminReminderService] ${sent} administrador(es) avisado(s)`);
  },
};

export default adminReminderService;
