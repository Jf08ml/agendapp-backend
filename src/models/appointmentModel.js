import mongoose from "mongoose";

const additionalItemSchema = new mongoose.Schema({
  name: { type: String, required: true },
  price: { type: Number, required: true },
});

const paymentRecordSchema = new mongoose.Schema({
  amount: { type: Number, required: true, min: 0 },
  method: { type: String, enum: ['cash', 'card', 'transfer', 'other'], default: 'cash' },
  date: { type: Date, default: Date.now },
  note: { type: String, default: '' },
  registeredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: false },
}, { _id: true });

const appointmentModelSchema = new mongoose.Schema(
  {
    service: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Service",
      required: true,
    },
    employee: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Employee",
      required: true,
    },
    employeeRequestedByClient: {
      type: Boolean,
      required: true,
    },
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Client",
      required: true,
    },
    startDate: {
      type: Date,
      required: true,
    },
    endDate: {
      type: Date,
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "confirmed", "cancelled", "cancelled_by_customer", "cancelled_by_admin", "attended", "no_show"],
      default: "pending",
    },
    // ✅ Confirmación del cliente (independiente del status administrativo)
    clientConfirmed: {
      type: Boolean,
      default: false,
    },
    clientConfirmedAt: {
      type: Date,
      required: false,
    },
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
    },
    // 🔗 Enlace público para confirmar o cancelar (mismo token)
    cancellationLink: {
      type: String,
      required: false,
    },
    // 🔐 Campos de cancelación
    cancelTokenHash: {
      type: String,
      required: false,
      select: false, // No incluir en queries por defecto (seguridad)
    },
    cancelledAt: {
      type: Date,
      required: false,
    },
    cancelledBy: {
      type: String,
      enum: ["customer", "admin"],
      required: false,
    },
    // 📝 Registro de lo hecho en la sesión (concepto genérico: sirve como nota
    // de servicio, seguimiento de progreso, historia clínica básica, etc.
    // según el rubro del negocio). Visible en el historial de citas del cliente.
    sessionNotes: {
      type: String,
      default: "",
    },
    // 🔁 Reagendamiento por el cliente (ver cancellationService.rescheduleByToken)
    rescheduleCount: { type: Number, default: 0 },
    originalStartDate: { type: Date },
    reminderSent: { type: Boolean, default: false },
    reminderBulkId: { type: String },
    secondReminderSent: { type: Boolean, default: false },
    secondReminderBulkId: { type: String },
    // 📶 Entrega real reportada por Baileys vía ack (SERVER_ACK/DELIVERY_ACK) —
    // distinto de reminderSent/secondReminderSent, que solo marcan "se intentó
    // enviar". Independiente por etapa porque cada una es un mensaje distinto.
    reminderDeliveryStatus: { type: String, enum: ["sent", "delivered", "failed"] },
    reminderDeliveryUpdatedAt: { type: Date },
    secondReminderDeliveryStatus: { type: String, enum: ["sent", "delivered", "failed"] },
    secondReminderDeliveryUpdatedAt: { type: Date },
    // 🔔 Recordatorio al profesional asignado (independiente del recordatorio al cliente arriba)
    employeeReminderSent: { type: Boolean, default: false },
    employeeReminderSentAt: { type: Date, required: false },
    // 🔔 Hora de inicio ya avisada al administrador (si la cita se mueve, se vuelve a avisar)
    adminReminderFor: { type: Date, required: false },
    followUpReminderSent: { type: Boolean, default: false },
    // 🔁 Detalle del resultado del recordatorio de seguimiento (ver
    // followUpReminderService.js) — followUpReminderSent sigue siendo el
    // filtro de candidatos del cron ($ne: true), esto es solo para poder
    // mostrarle al admin qué pasó y por qué en la pestaña "Seguimientos".
    followUpReminderOutcome: {
      type: String,
      enum: [
        "sent",
        "skipped_already_returned",
        "skipped_no_phone",
        "skipped_superseded",
        "skipped_no_whatsapp",
        "failed_max_retries",
      ],
      required: false,
    },
    followUpReminderProcessedAt: { type: Date, required: false },
    // Intentos de envío reales (no confirmados como entregados) acumulados —
    // NO se resetea entre corridas, solo al llegar a MAX_FOLLOWUP_RETRY_ATTEMPTS
    // en followUpReminderJob.js, que entonces marca "failed_max_retries" y deja
    // de reintentar. Reintentar un contacto indefinidamente en WhatsApp puede
    // empeorar restricciones reales de la cuenta (ver error 463 de Baileys:
    // "no retry — retrying counts as another reach out and worsens the restriction").
    followUpReminderFailCount: { type: Number, default: 0 },
    // Snapshot de la regla vigente al momento de procesar — si el admin edita
    // o borra la regla después, el historial no debe mentir sobre qué
    // servicio se recomendó en su momento.
    followUpReminderTargetServiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Service",
      required: false,
    },
    followUpReminderTargetDays: { type: Number, required: false },
    // Entrega real del seguimiento, por el ack de WhatsApp (Baileys) o el status
    // de Meta, correlacionado con externalRef "followup:<id>" (ver
    // waAgentController.applyDeliveryStatus). Solo "failed" hace que el job lo
    // reintente; sin ack se da por enviado (reenviar sin saber molestaba al cliente).
    followUpReminderDeliveryStatus: { type: String, enum: ["sent", "delivered", "failed"] },
    followUpReminderDeliveryUpdatedAt: { type: Date },
    followUpReminderDeliveryError: { type: String },
    // ⭐ Pedido de reseña en Google tras la cita (cron/googleReviewRequestJob.js).
    // outcome != null = ya resuelta (enviada o descartada con su motivo); nunca
    // se vuelve a evaluar. Entrega por externalRef "review:<id>".
    googleReviewRequestOutcome: {
      type: String,
      enum: ["sent", "skipped_no_phone", "skipped_same_visit", "skipped_recent", "skipped_no_whatsapp", "failed"],
    },
    googleReviewRequestProcessedAt: { type: Date },
    googleReviewRequestDeliveryStatus: { type: String, enum: ["sent", "delivered", "failed"] },
    googleReviewRequestDeliveryUpdatedAt: { type: Date },
    googleReviewRequestDeliveryError: { type: String },
    // 📨 Resultado del intento de envío de la confirmación de agendamiento por
    // WhatsApp (scheduleAppointment/scheduleAppointmentBatch). Permite diagnosticar
    // reclamos de "no llegó la confirmación" sin depender de logs de servidor.
    // sent = enviado OK · failed = se intentó y falló (ver waConfirmationError)
    // blocked = deshabilitado por plan o por plantilla · skipped = sin teléfono/enlace utilizable
    waConfirmationStatus: {
      type: String,
      enum: ["sent", "failed", "blocked", "skipped"],
      required: false,
    },
    waConfirmationSentAt: { type: Date, required: false },
    waConfirmationError: { type: String, required: false },
    // 📶 Entrega real reportada por Baileys vía ack (SERVER_ACK/DELIVERY_ACK),
    // independiente de waConfirmationStatus ("sent" ahí solo significa que la
    // llamada de envío no lanzó excepción, no que WhatsApp la haya entregado).
    waConfirmationMessageId: { type: String, required: false },
    waConfirmationDeliveryStatus: {
      type: String,
      enum: ["sent", "delivered", "failed"],
      required: false,
    },
    waConfirmationDeliveryUpdatedAt: { type: Date, required: false },
    advancePayment: {
      type: Number,
      default: 0,
    },
    customPrice: {
      type: Number,
      default: null,
    },
    additionalItems: [additionalItemSchema],
    // Copia denormalizada de Reservation.customFieldValues (scope "booking") al
    // crear/aprobar la cita — Appointment.reservationId no se popula en ningún
    // lado hoy, así que depender de él solo para esto sería plomería nueva.
    customFieldValues: {
      type: mongoose.Schema.Types.Mixed,
      required: false,
    },
    totalPrice: {
      type: Number,
      required: true,
    },
    clientPackageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ClientPackage",
      default: null,
    },
    // 💰 Control de pagos
    payments: { type: [paymentRecordSchema], default: [] },
    paymentStatus: {
      type: String,
      enum: ['unpaid', 'partial', 'paid', 'free'],
      default: 'unpaid',
    },
    // 🔗 Reserva de origen (doble canal: Reservation.appointmentId ↔ Appointment.reservationId)
    reservationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Reservation",
      default: null,
    },
    groupId: { type: mongoose.Schema.Types.ObjectId, index: true },
    // 🔁 Campos para citas recurrentes
    seriesId: { 
      type: mongoose.Schema.Types.ObjectId, 
      index: true
    },
    occurrenceNumber: { 
      type: Number
    },
    recurrencePattern: {
      type: {
        type: String,
        enum: ['weekly', 'custom', 'none'],
        default: 'none'
      },
      // 'custom': fechas sueltas elegidas a mano (ej. sesiones de un paquete el 23/10, 26/10 y 4/11)
      dates: {
        type: [Date],
        default: undefined
      },
      intervalWeeks: { 
        type: Number,
        min: 1,
        max: 52
      },
      weekdays: { 
        type: [Number],
        validate: {
          validator: function(arr) {
            return arr.every(day => day >= 0 && day <= 6);
          },
          message: 'Weekdays debe contener números entre 0 (Domingo) y 6 (Sábado)'
        }
      },
      endType: {
        type: String,
        enum: ['date', 'count']
      },
      endDate: { 
        type: Date
      },
      count: { 
        type: Number,
        min: 1,
        max: 100
      }
    }
  },
  {
    timestamps: true,
  }
);

// 💰 Calcula paymentStatus a partir de los campos de pago
function computePaymentStatus(appt) {
  const total = appt.totalPrice || 0;
  if (total === 0) return 'free';
  const totalPaid =
    (appt.advancePayment || 0) +
    (appt.payments || []).reduce((sum, p) => sum + (p.amount || 0), 0);
  if (totalPaid >= total) return 'paid';
  if (totalPaid > 0) return 'partial';
  return 'unpaid';
}

appointmentModelSchema.statics.computePaymentStatus = computePaymentStatus;

// Carga de agenda/caja/analíticas: citas de la org en un rango de fechas.
// Sin este índice cada carga recorría la colección entera (COLLSCAN).
appointmentModelSchema.index({ organizationId: 1, startDate: 1 });
// "Sesión N de M" (packageService.getPackageSessionLabels) busca por paquete.
appointmentModelSchema.index({ clientPackageId: 1 });

// Recalcular paymentStatus automáticamente al guardar
appointmentModelSchema.pre('save', function (next) {
  this.paymentStatus = computePaymentStatus(this);
  next();
});

export default mongoose.model("Appointment", appointmentModelSchema);
