import test from "node:test";
import assert from "node:assert/strict";
import { buildAdminReminder, reminderCutoff, resolveAdminReminder } from "../src/utils/adminReminder.js";

const organization = { timezone: "America/Bogota", timeFormat: "12h" };
const now = new Date("2026-12-28T14:00:00Z"); // 9:00 a. m. en Bogotá
const appt = (start, name = "Ana") => ({
  startDate: new Date(start),
  client: { name },
  service: { name: "Corte" },
  employee: { names: "Luz" },
});

test("apagado por defecto; una anticipación no ofrecida cae a 1 h", () => {
  assert.deepEqual(resolveAdminReminder(undefined), { enabled: false, hoursBefore: 1 });
  assert.deepEqual(resolveAdminReminder({ enabled: true, hoursBefore: 24 }), { enabled: true, hoursBefore: 24 });
  assert.deepEqual(resolveAdminReminder({ enabled: true, hoursBefore: 6 }), { enabled: true, hoursBefore: 1 });
});

test("pasadas cada 30 min: siempre se avisa con al menos la anticipación elegida", () => {
  const tick = 30 * 60_000;
  for (const hours of [1, 2, 24]) {
    for (let minute = 0; minute < 60; minute += 5) {
      const start = new Date("2026-12-30T15:00:00Z").getTime() + minute * 60_000;
      // Primera pasada (con 200 ms de retraso del cron) que incluye la cita
      let t = new Date("2026-12-29T00:00:00Z").getTime() + 200;
      while (reminderCutoff(t, hours).getTime() < start) t += tick;
      const lead = (start - t) / 60_000;
      assert.ok(lead > hours * 60 - 1 && lead < hours * 60 + 30, `${hours} h, minuto ${minute}: ${lead}`);
    }
  }
});

test("una cita: hora en el título y detalle en el mensaje", () => {
  assert.deepEqual(buildAdminReminder({ appointments: [appt("2026-12-28T15:00:00Z")], organization, now }), {
    title: "Próxima cita: 10:00 AM",
    message: "Ana (Corte) con Luz",
  });
});

test("formato 24 h, cita de mañana y datos borrados", () => {
  const { title, message } = buildAdminReminder({
    appointments: [{ startDate: new Date("2026-12-29T13:30:00Z") }],
    organization: { ...organization, timeFormat: "24h" },
    now,
  });
  assert.equal(title, "Próxima cita: mañana 08:30");
  assert.equal(message, "Cliente (Servicio)");
});

test("varias citas salen en un solo aviso, con el resto contado", () => {
  const appointments = ["A", "B", "C", "D", "E", "F"].map((n) => appt("2026-12-28T15:00:00Z", n));
  const { title, message } = buildAdminReminder({ appointments, organization, now });
  assert.equal(title, "6 próximas citas");
  assert.ok(message.startsWith("10:00 AM, A (Corte) con Luz; 10:00 AM, B"));
  assert.ok(message.endsWith("D (Corte) con Luz y 2 más"));
});
