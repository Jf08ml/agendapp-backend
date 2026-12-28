import cron from "node-cron";
import appointmentService from "../services/appointmentService.js";
import enrollmentService from "../services/enrollmentService.js";
import employeeReminderService from "../services/employeeReminderService.js";
import adminReminderService from "../services/adminReminderService.js";
import { retryFailedConfirmations } from "../services/confirmationRetryService.js";

/**
 * Sistema de Recordatorios Inteligente
 * 
 * Funcionamiento:
 * - Se ejecuta cada hora para verificar citas que requieren recordatorio
 * - Cada organización configura:
 *   * hoursBefore: Cuántas horas antes de la cita enviar (ej: 24h)
 *   * sendTimeStart/End: Rango horario permitido (ej: 7:00-20:00)
 * 
 * - Los recordatorios se envían EXACTAMENTE "hoursBefore" antes de cada cita
 * - Si la hora calculada está fuera del rango, se envía al inicio del rango
 * - Los envíos son distribuidos con delays aleatorios para evitar spam
 * - Si un cliente tiene varias citas el mismo día, recibe UN solo mensaje consolidado
 * 
 * Ejemplo:
 * - Cita: 8 de dic a las 3:00 PM
 * - Config: 24h antes, rango 7:00-20:00
 * - Envío: 7 de dic a las 3:00 PM (dentro del rango)
 */
const reminderJob = () => {
  cron.schedule(
    "*/30 * * * *", // Cada 30 minutos
    () => {
      const now = new Date();
      console.log(
        `[${now.toISOString()}] 🔔 Ejecutando verificación de recordatorios (Hora Colombia)`
      );
      // Después de los recordatorios: reintentar las confirmaciones que fallaron con
      // WhatsApp desconectado (quien ya recibió el recordatorio no la necesita)
      appointmentService
        .sendDailyReminders()
        .then(() => retryFailedConfirmations())
        .catch((e) => console.error("[reminderJob] Error reintentando confirmaciones:", e?.message || e));
      // Recordatorios de clases grupales (mismo intervalo)
      enrollmentService.sendClassReminders().catch((e) =>
        console.error("[reminderJob] Error en recordatorios de clases:", e?.message || e)
      );
      // Recordatorios al profesional asignado (in-app + push, mismo intervalo)
      employeeReminderService.sendEmployeeReminders().catch((e) =>
        console.error("[reminderJob] Error en recordatorios de empleados:", e?.message || e)
      );
      // Próximas citas al administrador que lo activó (in-app + push, mismo intervalo)
      adminReminderService.sendAdminReminders().catch((e) =>
        console.error("[reminderJob] Error en recordatorios del administrador:", e?.message || e)
      );
    },
    {
      timezone: "America/Bogota",
    }
  );

  console.log("✅ Cron job de recordatorios iniciado - Se ejecutará cada 30 minutos");
};

export default reminderJob;
