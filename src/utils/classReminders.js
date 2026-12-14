// Reglas puras de los recordatorios de clases (enrollmentService.sendClassReminders).

const HOUR_MS = 60 * 60 * 1000;

const toMinutes = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** ¿La hora local de la organización está dentro de su horario de envío? */
export function isWithinSendHours(minutesNow, reminderSettings) {
  const start = toMinutes(reminderSettings?.sendTimeStart || "07:00");
  const end = toMinutes(reminderSettings?.sendTimeEnd || "20:00");
  return minutesNow >= start && minutesNow <= end;
}

/**
 * ¿Toca enviar ahora el recordatorio de esta inscripción?
 * - Clase en la hora objetivo (ahora + hoursBefore) o posterior: sí, como siempre.
 * - Clase más cercana: es un recordatorio que ya debió salir (WhatsApp caído, error de
 *   envío). Se recupera solo en horario de envío, si la persona ya estaba inscrita
 *   cuando tocaba (a quien se inscribe tarde le basta la confirmación) y si no hubo
 *   cambios recientes en la inscripción (p. ej. recién aprobada: acaba de recibir aviso).
 */
export function isClassReminderDue({
  now,
  sessionStart,
  targetStart,
  hoursBefore,
  createdAt,
  updatedAt,
  graceHours = 4,
  withinSendHours,
}) {
  const start = new Date(sessionStart).getTime();
  const nowMs = new Date(now).getTime();
  if (start <= nowMs) return false;
  if (start >= new Date(targetStart).getTime()) return true;

  if (!withinSendHours) return false;
  if (!createdAt || new Date(createdAt).getTime() > start - hoursBefore * HOUR_MS) return false;
  return nowMs - new Date(updatedAt || createdAt).getTime() >= graceHours * HOUR_MS;
}

/**
 * ¿Se puede reintentar tras este error? No si el número no puede recibir WhatsApp, ni
 * si se agotó la espera: el mensaje pudo haber salido y reintentar lo duplicaría.
 */
export function isRetryableSendError(err) {
  if (err?.recipientIssue) return false;
  return !/timeout|timed out/i.test(err?.message || "");
}
