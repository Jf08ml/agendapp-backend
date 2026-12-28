// Recordatorio de próximas citas para el administrador (services/adminReminderService.js).
// Puro (sin BD) para probarlo con node --test.

/** Anticipaciones que ofrece la campana. Sin 6 h: avisaría de madrugada las citas de la mañana. */
export const ADMIN_REMINDER_HOURS = [1, 2, 24];

const MINUTE_MS = 60 * 1000;
const MAX_LISTED = 4;

/** Preferencia efectiva. Apagado mientras el negocio no lo active. */
export function resolveAdminReminder(prefs) {
  return {
    enabled: prefs?.enabled === true,
    hoursBefore: ADMIN_REMINDER_HOURS.includes(prefs?.hoursBefore) ? prefs.hoursBefore : 1,
  };
}

/**
 * Hasta qué hora de inicio se avisa en esta pasada. El cron corre cada 30 min: se
 * suman 29 para que ninguna cita se avise con MENOS anticipación de la elegida
 * (una de las 10:00 con 1 h sale a las 9:00; una de las 10:15, también a las 9:00).
 */
export function reminderCutoff(now, hoursBefore) {
  return new Date(new Date(now).getTime() + (hoursBefore * 60 + 29) * MINUTE_MS);
}

function whenLabel(startDate, { now, timeZone, hour12 }) {
  const dayKey = (d) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(d);
  const start = new Date(startDate);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: hour12 ? "numeric" : "2-digit",
    minute: "2-digit",
    hourCycle: hour12 ? "h12" : "h23",
  })
    .format(start)
    .replace(/\s/g, " ");
  // La anticipación máxima es de 24 h y media: si no es hoy, es mañana.
  return dayKey(start) === dayKey(new Date(now)) ? time : `mañana ${time}`;
}

/**
 * Un solo aviso por pasada, aunque empiecen varias citas a la vez.
 * @param {Array} appointments - ordenadas por fecha, con client/service/employee populados
 */
export function buildAdminReminder({ appointments, organization, now = new Date() }) {
  const options = {
    now,
    timeZone: organization?.timezone || "America/Bogota",
    hour12: organization?.timeFormat !== "24h",
  };
  const detail = (a) => {
    const who = `${a.client?.name || "Cliente"} (${a.service?.name || "Servicio"})`;
    return a.employee?.names ? `${who} con ${a.employee.names}` : who;
  };

  if (appointments.length === 1) {
    const [appt] = appointments;
    return { title: `Próxima cita: ${whenLabel(appt.startDate, options)}`, message: detail(appt) };
  }

  const lines = appointments
    .slice(0, MAX_LISTED)
    .map((a) => `${whenLabel(a.startDate, options)}, ${detail(a)}`);
  const rest = appointments.length - lines.length;
  return {
    title: `${appointments.length} próximas citas`,
    message: lines.join("; ") + (rest > 0 ? ` y ${rest} más` : ""),
  };
}
