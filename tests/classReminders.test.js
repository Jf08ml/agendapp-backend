import test from "node:test";
import assert from "node:assert/strict";
import {
  isClassReminderDue,
  isRetryableSendError,
  isWithinSendHours,
} from "../src/utils/classReminders.js";

const now = new Date("2026-12-14T15:20:00Z");
const base = {
  now,
  hoursBefore: 24,
  targetStart: new Date("2026-12-15T15:00:00Z"),
  createdAt: new Date("2026-12-10T10:00:00Z"),
  updatedAt: new Date("2026-12-10T10:00:00Z"),
  withinSendHours: true,
};

test("clase en la hora objetivo: se recuerda aunque sea fuera de horario o recién inscrita", () => {
  assert.equal(
    isClassReminderDue({ ...base, sessionStart: new Date("2026-12-15T15:30:00Z"), withinSendHours: false, createdAt: now, updatedAt: now }),
    true
  );
});

test("recordatorio vencido: se recupera si la clase no ha empezado", () => {
  assert.equal(isClassReminderDue({ ...base, sessionStart: new Date("2026-12-14T20:00:00Z") }), true);
  assert.equal(isClassReminderDue({ ...base, sessionStart: new Date("2026-12-14T15:00:00Z") }), false);
});

test("recordatorio vencido: no sale fuera del horario de envío", () => {
  assert.equal(
    isClassReminderDue({ ...base, sessionStart: new Date("2026-12-14T20:00:00Z"), withinSendHours: false }),
    false
  );
});

test("quien se inscribió después de la hora del recordatorio no lo recibe", () => {
  const createdAt = new Date("2026-12-14T08:00:00Z");
  assert.equal(
    isClassReminderDue({ ...base, sessionStart: new Date("2026-12-14T20:00:00Z"), createdAt, updatedAt: createdAt }),
    false
  );
});

test("inscripción recién aprobada: espera el periodo de gracia", () => {
  const p = { ...base, sessionStart: new Date("2026-12-14T20:00:00Z"), updatedAt: new Date("2026-12-14T14:50:00Z") };
  assert.equal(isClassReminderDue(p), false);
  assert.equal(isClassReminderDue({ ...p, graceHours: 0 }), true);
});

test("horario de envío: por defecto 7:00 a 20:00", () => {
  assert.equal(isWithinSendHours(6 * 60 + 59, undefined), false);
  assert.equal(isWithinSendHours(7 * 60, undefined), true);
  assert.equal(isWithinSendHours(21 * 60, { sendTimeEnd: "22:00" }), true);
});

test("no se reintenta si pudo haber salido o el número no tiene WhatsApp", () => {
  assert.equal(isRetryableSendError(new Error("not_ready")), true);
  assert.equal(isRetryableSendError(new Error("timeout of 20000ms exceeded")), false);
  assert.equal(isRetryableSendError(Object.assign(new Error("x"), { recipientIssue: true })), false);
});
