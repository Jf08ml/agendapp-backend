import test from "node:test";
import assert from "node:assert/strict";
import {
  buildConfirmation,
  groupByMessage,
  isDisconnectedError,
  isReminderImminent,
} from "../src/utils/confirmationRetry.js";

const organization = { name: "Salón", timezone: "America/Bogota", timeFormat: "24h" };
const appt = (start, extra = {}) => ({
  startDate: new Date(start),
  endDate: new Date(new Date(start).getTime() + 36e5),
  client: { name: "Ana" },
  service: { name: "Corte" },
  employee: { names: "Luz" },
  groupId: "g1",
  cancellationLink: "https://x/cancel?token=1",
  organizationId: "o1",
  ...extra,
});

test("solo se reintentan errores en los que el mensaje seguro no salió", () => {
  for (const e of ["not_ready", "Sesión no encontrada", "connect ECONNREFUSED 10.0.0.1:443"]) assert.ok(isDisconnectedError(e), e);
  for (const e of [
    "timeout of 20000ms exceeded",
    "La organización no tiene sesión de WhatsApp configurada",
    "Invalid parameter (Meta 100)",
    "Reintentando el envío",
    undefined,
  ]) assert.ok(!isDisconnectedError(e), String(e));
});

test("un mensaje por enlace; sin enlace no se reintenta", () => {
  const groups = groupByMessage([
    appt("2026-12-20T15:00:00Z"),
    appt("2026-12-20T16:00:00Z"),
    appt("2026-12-21T16:00:00Z", { cancellationLink: "otro" }),
    appt("2026-12-21T16:00:00Z", { cancellationLink: undefined }),
  ]);
  assert.deepEqual(groups.map((g) => g.length), [2, 1]);
});

test("espera si el recordatorio está por salir", () => {
  const now = new Date("2026-12-19T15:00:00Z");
  const check = (startDate, settings = {}) =>
    isReminderImminent({ startDate, now, reminderSettings: { enabled: true, hoursBefore: 24, ...settings } });
  assert.equal(check("2026-12-20T16:00:00Z"), true);
  assert.equal(check("2026-12-20T18:00:00Z"), false);
  assert.equal(check("2026-12-20T14:00:00Z"), false); // ya pasó y no salió: confirmar
  assert.equal(check("2026-12-20T16:00:00Z", { enabled: false }), false);
});

test("elige la plantilla del envío original", () => {
  const type = (appointments) => {
    const { templateType, toggleType } = buildConfirmation({ appointments, organization });
    return [templateType, toggleType];
  };
  const a = "2026-12-20T15:00:00Z";
  assert.deepEqual(type([appt(a, { groupId: undefined })]), ["scheduleAppointment", "scheduleAppointment"]);
  assert.deepEqual(type([appt(a)]), ["scheduleAppointmentBatch", "scheduleAppointmentBatch"]);
  assert.deepEqual(type([appt(a, { seriesId: "s" })]), ["scheduleAppointment", "recurringAppointmentSeries"]);
  assert.deepEqual(type([appt(a, { seriesId: "s" }), appt("2026-12-27T15:00:00Z", { seriesId: "s" })]), [
    "recurringAppointmentSeries",
    "recurringAppointmentSeries",
  ]);
});

test("arma el mensaje en la zona horaria del negocio", () => {
  const { data } = buildConfirmation({
    appointments: [appt("2026-12-20T15:00:00Z"), appt("2026-12-20T16:00:00Z", { employee: { names: "Sol" } })],
    organization,
  });
  assert.match(data.dateRange, /domingo.*20 de diciembre.*10:00 – 12:00/i);
  assert.equal(data.servicesList, "  1. Corte (10:00 – 11:00)\n  2. Corte (11:00 – 12:00)");
  assert.equal(data.employee, "Luz y Sol");
  assert.equal(data.cancellationLink, "https://x/cancel?token=1");
});
