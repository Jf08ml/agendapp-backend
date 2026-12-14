// Reglas puras del reintento de confirmaciones de cita (services/confirmationRetryService.js).
import { weekdayEs } from "./timeAndPhones.js";

const HOUR_MS = 60 * 60 * 1000;

/** Pasado este tiempo desde que se agendó, la confirmación ya no aporta: queda el recordatorio. */
export const RETRY_MAX_AGE_HOURS = 72;

/**
 * Errores en los que el mensaje con seguridad NO salió porque WhatsApp Web (o su
 * microservicio) estaba caído. Un timeout no entra: pudo haber salido y reintentar
 * lo duplicaría. "La organización no tiene sesión configurada" tampoco: nunca vinculó.
 */
export const DISCONNECTED_ERROR_PATTERN = /^not_ready$|sesi[oó]n no encontrada|ECONNREFUSED|ENOTFOUND/i;

export const isDisconnectedError = (message) => DISCONNECTED_ERROR_PATTERN.test(message || "");

/** Citas que iban en el mismo mensaje: comparten enlace de confirmar/cancelar. */
export function groupByMessage(appointments) {
  const groups = new Map();
  for (const appt of appointments) {
    if (!appt.cancellationLink) continue;
    const key = `${appt.organizationId}:${appt.cancellationLink}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(appt);
  }
  return [...groups.values()];
}

/**
 * ¿El recordatorio de esta cita sale en las próximas `marginHours`? Entonces conviene
 * esperar: si sale, reemplaza la confirmación; si no sale, se reintenta después.
 */
export function isReminderImminent({ startDate, reminderSettings, now = new Date(), marginHours = 2 }) {
  const hoursBefore = reminderSettings?.hoursBefore;
  if (!reminderSettings?.enabled || !hoursBefore) return false;
  const untilReminder = new Date(startDate).getTime() - hoursBefore * HOUR_MS - new Date(now).getTime();
  return untilReminder > 0 && untilReminder <= marginHours * HOUR_MS;
}

/**
 * Rearma el mensaje con los datos ACTUALES de las citas (si cambió la hora, sale la nueva).
 * @param {Object} params
 * @param {Array} params.appointments - ordenadas por fecha, con client/service/employee populados
 * @param {(appt) => string} [params.serviceLabel]
 * @returns {{ templateType: string, toggleType: string, data: Object }}
 *   toggleType = interruptor de Mensajes de WhatsApp que gobierna este envío
 */
export function buildConfirmation({ appointments, organization, serviceLabel }) {
  const timeZone = organization.timezone || "America/Bogota";
  const hour12 = (organization.timeFormat || "12h") !== "24h";
  const format = (d, options) => new Intl.DateTimeFormat("es-ES", { ...options, timeZone }).format(new Date(d));
  const time = (d) => format(d, { hour: "2-digit", minute: "2-digit", hour12 });
  const day = (d) => format(d, { weekday: "long", day: "numeric", month: "long" });
  const dateTime = (d) =>
    `${weekdayEs(d, timeZone)} ${format(d, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hour12 })}`;
  const label = serviceLabel || ((a) => a.service?.name || "Servicio");

  const first = appointments[0];
  const last = appointments[appointments.length - 1];
  const employees = [...new Set(appointments.map((a) => a.employee?.names).filter(Boolean))];

  const byDay = new Map();
  for (const appt of appointments) {
    const key = day(appt.startDate);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(`     • ${label(appt)} (${time(appt.startDate)} - ${time(appt.endDate)})`);
  }

  let templateType = "scheduleAppointmentBatch";
  if (byDay.size > 1) templateType = "recurringAppointmentSeries";
  else if (appointments.length === 1 && (first.seriesId || !first.groupId)) templateType = "scheduleAppointment";

  return {
    templateType,
    toggleType: first.seriesId ? "recurringAppointmentSeries" : templateType,
    data: {
      names: first.client?.name || "Estimado cliente",
      organization: organization.name,
      address: organization.address || "",
      phoneNumber: organization.phoneNumber,
      employee: employees.join(" y ") || "Nuestro equipo",
      cancellationLink: first.cancellationLink,
      date: dateTime(first.startDate),
      service: label(first),
      dateRange:
        appointments.length === 1
          ? dateTime(first.startDate)
          : `${dateTime(first.startDate)} – ${time(last.endDate)}`,
      servicesList: appointments
        .map((a, i) => `  ${i + 1}. ${label(a)} (${time(a.startDate)} – ${time(a.endDate)})`)
        .join("\n"),
      appointmentsList: [...byDay].map(([d, lines], i) => `\n${i + 1}. ${d}\n${lines.join("\n")}`).join("\n"),
    },
  };
}
