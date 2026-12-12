import mongoose from "mongoose";

const planSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      unique: true,
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    displayName: {
      type: String,
      required: true,
    },
    
    // Precio y moneda unificados
    price: {
      type: Number,
      required: true,
      min: [0, "El precio no puede ser negativo"],
    },
    currency: {
      type: String,
      enum: ["USD", "COP", "MXN", "EUR", "CLP", "CRC", "ARS", "BRL", "PEN", "VES", "PAB", "CAD"],
      default: "USD",
      required: true,
    },
    
    billingCycle: {
      type: String,
      enum: ["monthly", "quarterly", "semiannual", "yearly", "lifetime"],
      default: "monthly",
    },
    
    characteristics: {
      type: [String],
      required: true,
      default: [],
    },
    
    description: {
      type: String,
      default: "",
    },
    
    // Configuración de dominio
    domainType: {
      type: String,
      enum: ["subdomain", "custom_domain"],
      required: true,
    },
    
    // Límites y características
    limits: {
      maxEmployees: { type: Number, default: null }, // null = ilimitado
      maxServices: { type: Number, default: null },
      maxAppointmentsPerMonth: { type: Number, default: null },
      maxStorageGB: { type: Number, default: 5 },
      customBranding: { type: Boolean, default: false },
      whatsappIntegration: { type: Boolean, default: true },
      analyticsAdvanced: { type: Boolean, default: false },
      prioritySupport: { type: Boolean, default: false },
      autoReminders: { type: Boolean, default: false },
      autoConfirmations: { type: Boolean, default: false },
      servicePackages: { type: Boolean, default: false },
      campaignsWhatsapp: { type: Boolean, default: false },
      classesModule: { type: Boolean, default: false },
      loyaltyProgram: { type: Boolean, default: false },
      professionalLanding: { type: Boolean, default: false },
      brandingVisible: { type: Boolean, default: false },
      maxRemindersPerAppointment: { type: Number, default: 0 },
      // Tope mensual de citas (visitas) con confirmación/recordatorio automático
      // por WhatsApp — ver services/waQuotaService.js. null = sin tope.
      maxWhatsappAppointmentsPerMonth: { type: Number, default: null },
    },
    
    // PayPal Subscription Plan ID (one per plan, created in PayPal dashboard)
    paypalPlanId: {
      type: String,
      default: null,
    },

    // Paddle Billing: precio recurrente (renovación automática, mismo ciclo que
    // billingCycle) y precio de pago único (un período, no se renueva).
    // Se crean en Paddle › Catálogo › el producto del plan; formato pri_...
    paddlePriceId: {
      type: String,
      default: null,
      trim: true,
    },
    paddleOncePriceId: {
      type: String,
      default: null,
      trim: true,
    },

    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

export default mongoose.model("Plan", planSchema);
