// utils/prepaidPeriod.js
// Fechas de los pagos anticipados (promo anual/semestral).
// Puro (sin DB): se prueba en tests/prepaidPeriod.test.js.
import moment from "moment-timezone";

const BILLING_TZ = "America/Bogota";

/**
 * Suma los meses pagados al final del periodo actual (no se pierde ningún día);
 * si ya venció o no tiene fin, desde hoy.
 */
export function extendPeriodEnd(currentPeriodEnd, months, now = new Date()) {
  const end = currentPeriodEnd ? new Date(currentPeriodEnd) : null;
  const base = end && end > now ? end : now;
  return moment.tz(base, BILLING_TZ).add(months, "months").toDate();
}

/**
 * Un cobro del MISMO plan nunca acorta lo ya pagado: con un año registrado, el
 * cobro mensual de una suscripción que siguió viva dejaba el vencimiento a un mes.
 */
export function keepLongerPeriodEnd({ currentPeriodEnd, newPeriodEnd, samePlan }) {
  if (!samePlan || !currentPeriodEnd) return newPeriodEnd;
  const current = new Date(currentPeriodEnd);
  return current > newPeriodEnd ? current : newPeriodEnd;
}
