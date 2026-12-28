import mongoose from "mongoose";

// Schema para configuración de campos del formulario de cliente/tienda.
// Los 6 campos built-in ('name'|'phone'|'email'|'birthDate'|'documentId'|'notes')
// solo usan key/enabled/required/label (comportamiento sin cambios). Un campo
// personalizado (key fuera de ese set) además usa type/options/scope:
// - scope "client": el valor persiste en Client.customFieldValues, se reutiliza
//   entre reservas del mismo cliente (igual que documentId/notes).
// - scope "booking": el valor queda ligado a esa reserva/pedido puntual
//   (Reservation.customFieldValues / Order.store.customFieldValues).
// storeFormConfig no crea Client (ver orderModel.js), así que sus campos
// personalizados siempre se tratan como "booking" sin importar lo guardado aquí.
const FormFieldDefinitionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    enabled: { type: Boolean, default: true },
    required: { type: Boolean, default: false },
    label: { type: String }, // etiqueta personalizada, opcional
    type: {
      type: String,
      enum: ["text", "number", "date", "select"],
      default: "text",
    },
    options: { type: [String], default: undefined }, // solo si type === "select"
    scope: {
      type: String,
      enum: ["client", "booking"],
      default: "booking",
    },
  },
  { _id: false }
);

// Schema para intervalos de descanso (breaks) dentro de un día
const OpeningBreakSchema = new mongoose.Schema(
  {
    day: { type: Number, min: 0, max: 6 }, // 0=Domingo, 1=Lunes, ..., 6=Sábado (opcional para compatibilidad)
    start: { type: String, required: true }, // "12:00"
    end: { type: String, required: true }, // "13:00"
    note: { type: String },
  },
  { _id: false }
);

// Schema para horario de un día específico
const DayScheduleSchema = new mongoose.Schema(
  {
    day: { 
      type: Number, 
      min: 0, 
      max: 6, 
      required: true 
    }, // 0=Domingo, 1=Lunes, ..., 6=Sábado
    isOpen: { 
      type: Boolean, 
      default: true 
    }, // Si está abierto ese día
    start: { 
      type: String, 
      required: function() { return this.isOpen; }
    }, // "08:00"
    end: { 
      type: String, 
      required: function() { return this.isOpen; }
    }, // "20:00"
    breaks: {
      type: [OpeningBreakSchema],
      default: [],
    },
  },
  { _id: false }
);

const BrandingSchema = new mongoose.Schema(
  {
    logoUrl: String,
    faviconUrl: String,
    primaryColor: String,
    secondaryColor: String,
    themeColor: String,
    pwaName: String,
    pwaIcon: String,
    pwaShortName: String,
    pwaDescription: String,
    footerTextColor: String,
    manifest: Object,
    fontFamily: {
      type: String,
      enum: ["inter", "plus-jakarta-sans", "nunito", "dm-sans", "outfit", "manrope"],
      default: "inter",
    },
  },
  { _id: false }
);

const PaymentMethodSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["nequi", "bancolombia", "daviplata", "mercado_pago", "pix", "yape", "sinpe", "transferencia_bancaria", "efectivo", "otros"],
      required: true,
    },
    accountName: { type: String },
    accountNumber: { type: String },
    phoneNumber: { type: String },
    qrCodeUrl: { type: String },
    notes: { type: String },
  },
  { _id: false }
);

// 💳 Credenciales de cobro cliente→organización (Mercado Pago, modelo marketplace/OAuth).
// El dinero va directo a la cuenta del negocio; la plataforma no toca los fondos.
// Tokens guardados por-org (mismo patrón que la conexión Meta). El access_token de MP
// dura 180 días y se refresca con el refresh_token (cron mpTokenRefreshJob).
const MpCollectSchema = new mongoose.Schema(
  {
    connected: { type: Boolean, default: false },
    userId: { type: String },        // user_id del vendedor en MP
    accessToken: { type: String },   // cifrado en reposo (AES-256-GCM, utils/cryptoTokens.js)
    refreshToken: { type: String },  // cifrado en reposo
    publicKey: { type: String },
    scope: { type: String },
    site: { type: String },          // país/site: MCO, MLA, MLM...
    tokenExpiresAt: { type: Date },
    connectedAt: { type: Date },
    oauthState: { type: String },    // nonce anti-CSRF del flujo OAuth en curso
  },
  { _id: false }
);

const organizationSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
  },
  ownerName: {
    type: String,
    required: false,
  },
  iconUrl: {
    type: String,
    required: false,
  },
  email: {
    type: String,
    required: true,
  },
  location: {
    type: Object,
    required: true,
  },
  address: {
    type: String,
    required: false,
  },
  password: {
    type: String,
    required: true,
  },
  phoneNumber: {
    type: String,
    required: true,
  },
  // 🌍 País por defecto para nuevos registros
  default_country: {
    type: String,
    required: false,
    default: 'CO', // Colombia por defecto
    maxlength: 2,
  },
  // 🕐 Zona horaria de la organización (IANA timezone)
  timezone: {
    type: String,
    required: false,
    default: 'UTC',
    // Ejemplos: 'America/Bogota', 'America/Mexico_City', 'Europe/Madrid'
  },
  // 💱 Moneda de la organización (ISO 4217)
  currency: {
    type: String,
    required: false,
    default: 'COP',
    maxlength: 3,
  },
  // 🕐 Formato de hora (12h con AM/PM o 24h)
  timeFormat: {
    type: String,
    enum: ['12h', '24h'],
    required: false,
    default: '12h',
  },
  // 🤖 Nombre del agente IA administrador (personalizable por organización)
  aiAssistantName: {
    type: String,
    required: false,
    default: 'Roxi',
    trim: true,
  },
  instagramUrl: {
    type: String,
    required: false,
  },
  facebookUrl: {
    type: String,
    required: false,
  },
  whatsappUrl: {
    type: String,
    required: false,
  },
  tiktokUrl: {
    type: String,
    required: false,
  },
  role: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Role",
    required: true,
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  // Agente/referidor externo que trajo esta organización a la plataforma
  referredByAgent: { type: mongoose.Schema.Types.ObjectId, ref: "Agent", default: null, index: true },
  referredByCode: { type: String, default: null },
  referredAt: { type: Date, default: null },
  convertedToPayingAt: { type: Date, default: null },

  // Legacy — mantenidos para compatibilidad con datos anteriores
  referredCount: { type: Number, default: 0 },
  referredReward: { type: String, required: false },
  serviceCount: { type: Number, default: 0 },
  serviceReward: { type: String, required: false },

  // Sistema de niveles de fidelidad (reemplaza los campos legacy)
  serviceTiers: {
    type: [{ threshold: { type: Number, required: true }, reward: { type: String, required: true } }],
    default: [],
  },
  referralTiers: {
    type: [{ threshold: { type: Number, required: true }, reward: { type: String, required: true } }],
    default: [],
  },
  // DEPRECATED: Mantener para compatibilidad
  openingHours: {
    start: { type: String },
    end: { type: String },
    businessDays: {
      type: [Number], // 0..6
      default: [1, 2, 3, 4, 5], // L-V
    },
    breaks: {
      type: [OpeningBreakSchema],
      default: [],
    },
    stepMinutes: { type: Number, default: 5, min: 1, max: 60 },
  },

  // NUEVO: Sistema de horarios por día de la semana
  weeklySchedule: {
    enabled: { type: Boolean, default: false }, // Si está habilitado el horario semanal
    schedule: {
      type: [DayScheduleSchema],
      default: function() {
        // Horario por defecto: Lunes a Viernes 8AM-8PM, Sábado 8AM-2PM, Domingo cerrado
        return [
          { day: 0, isOpen: false }, // Domingo
          { day: 1, isOpen: true, start: "08:00", end: "20:00", breaks: [] }, // Lunes
          { day: 2, isOpen: true, start: "08:00", end: "20:00", breaks: [] }, // Martes
          { day: 3, isOpen: true, start: "08:00", end: "20:00", breaks: [] }, // Miércoles
          { day: 4, isOpen: true, start: "08:00", end: "20:00", breaks: [] }, // Jueves
          { day: 5, isOpen: true, start: "08:00", end: "20:00", breaks: [] }, // Viernes
          { day: 6, isOpen: true, start: "08:00", end: "14:00", breaks: [] }, // Sábado
        ];
      },
    },
    stepMinutes: { type: Number, default: 30, min: 1, max: 1440 }, // Intervalo de tiempo para slots
  },
  // plan: {
  //   type: mongoose.Schema.Types.ObjectId,
  //   ref: "Plan",
  //   required: false,
  // },
  clientIdWhatsapp: {
    type: String,
    required: false,
  },
  // Número WA de la org en formato E.164 (ej: "+573001234567")
  // Usado por el agente de WA para mapear mensajes de Baileys a esta organización
  waPhone: {
    type: String,
    required: false,
    sparse: true,
  },
  // Habilita el agente de WA para esta org — solo procesa si está en true
  waAgentEnabled: {
    type: Boolean,
    default: false,
  },
  // Habilita el agente IA de reservas para CLIENTES en el número Meta de la org
  // (responde mensajes entrantes de clientes y agenda citas por WhatsApp)
  waBookingAgentEnabled: {
    type: Boolean,
    default: false,
  },
  // Horas que el bot de reservas se calla con un cliente cuando el negocio le
  // escribe a mano desde la app de WhatsApp Business (smb_message_echoes).
  // Antes eran 12 h fijas: Diana Vargas tenía ~40 clientes en pausa cada día.
  waHumanTakeoverHours: {
    type: Number,
    default: 2,
    min: 0.5,
    max: 48,
  },
  // Información libre del negocio que el asistente de reservas (web + WhatsApp)
  // usa para responder: retoques, contraindicaciones, cuidados, promociones,
  // zonas... Sin esto el bot pasaba al equipo preguntas que el negocio responde
  // siempre igual (Diana Vargas, nov-2026).
  aiAssistantInfo: {
    type: String,
    default: "",
    maxlength: 4000,
    trim: true,
  },
  // ⭐ Perfil del negocio en Google (Mi negocio → Ubicación). El Place ID arma
  // el enlace para dejar reseña (utils/googleReviews.js) que va en el WhatsApp
  // `googleReviewRequest` tras la cita. name/address: solo para mostrarlo.
  googleBusiness: {
    placeId: { type: String, default: null, trim: true },
    name:    { type: String, default: null, trim: true },
    address: { type: String, default: null, trim: true },
  },
  // Última vez que el admin respondió a AgenditApp vía Meta (ventana de 24h a nivel de org)
  agentAdminLastContactAt: { type: Date, default: null },
  // Tipo de conexión WA activa: 'baileys' | 'meta' | null
  waConnectionType: {
    type: String,
    enum: ['baileys', 'meta', null],
    default: null,
  },
  // Conexión Meta por org
  metaPhoneNumberId: { type: String, required: false, sparse: true }, // Phone Number ID (en WABA propio o de plataforma)
  metaPhone: { type: String, required: false },           // Número en formato E.164
  // Campos del WABA propio (solo para orgs conectadas via Embedded Signup)
  // Null = org usa el WABA único de AgenditApp (conexión via SMS)
  metaWabaId: { type: String, required: false },
  metaAccessToken: { type: String, required: false },
  // true = coexistencia (número activo en app Y en Cloud API)
  // false = solo Cloud API (número migrado, fuera de la app)
  metaCoexistenceEnabled: { type: Boolean, default: false },
  branding: {
    type: BrandingSchema,
    default: {},
  },
  // Copia del branding personalizado que se limpió al bajar a un plan sin
  // customBranding (p. ej. trial → gratuito). Se restaura al volver a un plan
  // que lo incluya — ver buildPlanResetFields en membershipService.
  brandingBackup: {
    type: Object,
    default: null,
  },
  // Slug para subdominio wildcard: {slug}.agenditapp.com
  // Pre-migration: unique + sparse; Post-migration: unique + required (remove sparse)
  slug: {
    type: String,
    unique: true,
    sparse: true,
    lowercase: true,
    trim: true,
  },
  domains: {
    type: [String],
    required: true,
    default: [],
  }, // Solo para dominios custom (NO guardar {slug}.agenditapp.com aquí)

  // Sistema de membresías
  currentMembershipId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Membership",
    default: null,
  },
  membershipStatus: {
    type: String,
    // Espejo de Membership.status (membershipService lo sincroniza con updateOne,
    // sin validar): si falta un estado aquí, cualquier organization.save() de una
    // org en ese estado falla ("Validation failed") y no puede guardar su configuración.
    enum: ["active", "trial", "pending", "past_due", "suspended", "cancelled", "expired", "none"],
    default: "trial",
  },
  hasAccessBlocked: {
    type: Boolean,
    default: true, // Bloqueado por defecto hasta que compre un plan
  },

  // DEPRECATED: Mantener temporalmente para migración
  plan: {
    type: String,
    enum: ["basic", "professional", "premium"],
    default: "basic",
  },

  reservationPolicy: {
    type: String,
    enum: ["manual", "auto_if_available"],
    default: "manual",
  },
  // Si está activo, un cronjob nocturno marca automáticamente las citas pasadas confirmed → attended.
  // Si está desactivado, el admin marca manualmente el estado de asistencia.
  autoMarkAttended: {
    type: Boolean,
    default: true,
  },
  // Si está activo (y autoMarkAttended también), el mismo cronjob registra el servicio
  // de fidelidad de cada cita que marca como attended. Independiente de autoMarkAttended
  // para poder marcar asistencia automáticamente sin tocar el conteo de fidelidad.
  autoRegisterServiceOnAttendance: {
    type: Boolean,
    default: true,
  },
  showLoyaltyProgram: {
    type: Boolean,
    default: true,
  },
  // 💳 Diseño de la tarjeta virtual de fidelidad (/mi-tarjeta/:token). Una
  // plantilla base + personalización; el fondo de cada tarjeta (servicios /
  // referidos) puede ser una imagen propia. Sin doc = plantilla "classic".
  loyaltyCard: {
    template: {
      type: String,
      enum: ["classic", "gradient", "dark", "pastel", "minimal", "image"],
      default: "classic",
    },
    primaryColor: { type: String, default: null }, // null = color de branding
    textColor: { type: String, enum: ["light", "dark"], default: "light" },
    title: { type: String, default: "", maxlength: 40 },
    message: { type: String, default: "", maxlength: 140 },
    showLogo: { type: Boolean, default: true },
    serviceBackgroundUrl: { type: String, default: null },
    referralBackgroundUrl: { type: String, default: null },
  },
  enableOnlineBooking: {
    type: Boolean,
    default: true,
  },
  // Sub-interruptores de enableOnlineBooking: qué método(s) de reserva se ofrecen
  // al cliente en /online-reservation. Con los dos activos (default) se muestra la
  // pantalla de elección IA/manual; con uno solo, el cliente entra directo a ese
  // flujo sin pantalla de elección. El backend impide dejar los dos en false
  // (ver updateOrganization en organizationService.js) para no dejar la reserva
  // en línea inaccesible con enableOnlineBooking todavía activo.
  enableAiBooking: {
    type: Boolean,
    default: true,
  },
  enableManualBooking: {
    type: Boolean,
    default: true,
  },
  enableClassBooking: {
    type: Boolean,
    default: false,
  },
  // Controlan la visibilidad de las tarjetas de acceso rápido "Nuestros Servicios"
  // y "Ubicación" en los layouts modern/minimal/cards (Home.tsx). A diferencia de
  // enableOnlineBooking/enableClassBooking/storeEnabled/showLoyaltyProgram, estas
  // dos tarjetas no tenían ningún control de visibilidad hasta ahora.
  showServicesCard: {
    type: Boolean,
    default: true,
  },
  showLocationCard: {
    type: Boolean,
    default: true,
  },
  setupCompleted: {
    type: Boolean,
    default: false,
  },

  // Rubro del negocio (capturado en el registro). Define el catálogo de servicios
  // de ejemplo que se pre-carga en el onboarding.
  businessVertical: {
    type: String,
    enum: ["barberia", "unas", "salon", "spa", "estetica", "consultorio", "clases", "mascotas", "otro"],
    default: null,
  },

  // ── Instrumentación del funnel de onboarding/activación ──────────────────
  // Timestamps del primer hito de cada tipo. Se setean una sola vez (la primera
  // vez que ocurre el evento) para medir TTV y conversión por hito.
  onboardingMilestones: {
    setupCompletedAt:    { type: Date, default: null }, // completó o saltó el wizard
    seededDemoAt:        { type: Date, default: null }, // usó "Explorar primero" con datos demo
    firstAppointmentAt:  { type: Date, default: null }, // creó su primera cita
    whatsappConnectedAt: { type: Date, default: null }, // conectó WhatsApp por primera vez
    firstAutoMessageAt:  { type: Date, default: null }, // se envió el primer mensaje automático
    firstOnlineBookingAt: { type: Date, default: null }, // primera reserva hecha por un cliente final
    firstLoginAt:        { type: Date, default: null }, // el dueño entró al panel por primera vez (intercambio del registro o login)
  },

  // Último ingreso del dueño al panel (intercambio del registro o login con
  // correo y contraseña). Session se borra a los 7 días; esto queda.
  lastLoginAt: { type: Date, default: null },

  // Resultado de la bienvenida del registro (services/welcomeService.js):
  // correo y WhatsApp `cuenta_creada` con el enlace del panel.
  welcomeDelivery: {
    emailSentAt:    { type: Date, default: null },
    emailError:     { type: String, default: null },
    whatsappSentAt: { type: Date, default: null },
    whatsappError:  { type: String, default: null },
  },

  // Rebote permanente del correo del dueño (cron/emailBounceJob.js lee los
  // avisos de no entrega que llegan a hola@agenditapp.com). Mientras `address`
  // sea igual a `email`, la recuperación de acceso no ofrece el correo. Se
  // limpia cuando el dueño cambia su correo.
  ownerEmailBounce: {
    address:   { type: String, default: null },
    bouncedAt: { type: Date, default: null },
    status:    { type: String, default: null }, // p. ej. "5.1.1"
    reason:    { type: String, default: null },
  },

  // ── Atribución de adquisición (capturada en el registro) ─────────────────
  // UTM y fbclid con los que llegó el dueño desde la landing. Sin datos
  // personales. Lo usa AgenditApp Oficina IA para atribuir registros y pagos
  // a campañas (services/oficinaEventsService.js).
  acquisition: {
    utmSource:   { type: String, default: null },
    utmMedium:   { type: String, default: null },
    utmCampaign: { type: String, default: null },
    utmContent:  { type: String, default: null },
    utmTerm:     { type: String, default: null },
    fbclid:      { type: String, default: null },
  },

  // ── Retargeting de activación (services/retargetingService.js) ──────────
  // Marca el envío (una sola vez) de cada plantilla de WhatsApp de seguimiento
  // a dueños de org estancados en el funnel. El aviso de trial por vencer
  // reusa Membership.notifications.threeDaysSent/oneDaySent, no vive aquí.
  retargeting: {
    setupNudgeSentAt:           { type: Date, default: null }, // nunca completó la configuración inicial
    setupNudgeAttempts:         { type: Number, default: 0 }, // intentos fallidos — tope en MAX_NUDGE_ATTEMPTS (retargetingService.js)
    firstAppointmentNudgeSentAt: { type: Date, default: null }, // completó setup pero nunca creó su primera cita
    firstAppointmentNudgeAttempts: { type: Number, default: 0 },
    whatsappNudgeSentAt:         { type: Date, default: null }, // completó setup pero nunca conectó WhatsApp
    whatsappNudgeAttempts:       { type: Number, default: 0 },
  },

  // ── Mensajes del número de plataforma (Oficina IA y retargeting) ─────────
  // Si el dueño pidió no recibir mensajes (respondió "baja" o lo marcó una
  // persona en la Oficina), no se le envía ninguno: ni los de la Oficina
  // (services/oficinaOutreachService.js) ni los automáticos de retargeting.
  outreach: {
    optedOutAt:     { type: Date, default: null },
    optedOutSource: { type: String, enum: ["whatsapp", "oficina", null], default: null },
  },

  // ── Alerta de caída de WhatsApp Baileys (cron/waHealthCheckJob.js) ───────
  // downSince: primera corrida del cron en que se vio la sesión "no ready"
  // (no se avisa aún, evita falsos positivos por un blip que se autorecupera
  // con el backoff del wa-backend). notifiedAt: se puso al avisar — mientras
  // siga con valor no se vuelve a notificar la misma caída. Ambos se resetean
  // a null en cuanto la sesión vuelve a verse "ready".
  waDisconnectAlert: {
    downSince:  { type: Date, default: null },
    notifiedAt: { type: Date, default: null },
  },
  // ── Alerta de envío bloqueado por Meta (orgs con waConnectionType "meta") ──
  // Meta puede bloquear los mensajes iniciados por el negocio (método de pago
  // con error, cuenta restringida...) sin que el número se desconecte.
  // waHealthCheckService consulta health_status cada 15 min: blockedSince se
  // pone al verlo BLOCKED, notifiedAt al avisar (una vez por bloqueo) y ambos
  // vuelven a null cuando Meta deja de reportarlo bloqueado.
  metaHealthAlert: {
    blockedSince: { type: Date, default: null },
    notifiedAt:   { type: Date, default: null },
    reason:       { type: String, default: null },
  },
  blockHolidaysForReservations: {
    type: Boolean,
    default: false,
  },
  allowedHolidayDates: {
    type: [String],
    default: [],
  },
  paymentMethods: {
    type: [PaymentMethodSchema],
    default: [],
  },
  requireReservationDeposit: {
    type: Boolean,
    default: false,
  },
  reservationDepositPercentage: {
    type: Number,
    default: 50,
    min: 0,
    max: 100,
  },
  // Regla general del abono: porcentaje del precio (histórico) o monto fijo por
  // servicio. Cada servicio puede sobrescribirla con Service.deposit.
  reservationDepositType: {
    type: String,
    enum: ["percentage", "fixed"],
    default: "percentage",
  },
  reservationDepositFixedAmount: {
    type: Number,
    default: 0,
    min: 0,
  },
  // 🎓 Política de aprobación para inscripción a CLASES (config propia, independiente de reservationPolicy)
  classReservationPolicy: {
    type: String,
    enum: ["manual", "auto_if_available"],
    default: "manual",
  },
  // 🎓 Depósito para inscripción a CLASES (config propia, independiente de las reservas)
  requireClassDeposit: {
    type: Boolean,
    default: false,
  },
  classDepositPercentage: {
    type: Number,
    default: 50,
    min: 0,
    max: 100,
  },
  // 🎓 Permite que el cliente agregue un acompañante al reservar una clase
  // (ver StepAttendees.tsx). Default true = comportamiento histórico (siempre visible).
  allowCompanionInClassBooking: {
    type: Boolean,
    default: true,
  },
  // 🎓 Pide al cliente elegir "clase paga" vs "usar mi paquete" ANTES de elegir
  // la clase (ver ClassBookingPage). Default false = comportamiento histórico
  // (detección de paquete silenciosa recién en el paso de Resumen).
  enablePackageChoiceStep: {
    type: Boolean,
    default: false,
  },
  // 💳 Cobros cliente→org vía Mercado Pago (ver MpCollectSchema arriba)
  mpCollect: {
    type: MpCollectSchema,
    default: () => ({}),
  },
  // Cuando hay AMBOS medios de cobro disponibles (MP conectado + métodos de
  // transferencia), define cuál usar para el abono. "mercadopago" = checkout
  // automático; "receipt" = transferencia + comprobante validado con IA.
  depositPreferredMethod: {
    type: String,
    enum: ["mercadopago", "receipt"],
    default: "mercadopago",
  },
  // 🛍️ Tienda pública de productos (/tienda). Flags públicos (se exponen en
  // GET /organization-config). storeCodEnabled = aceptar pago contraentrega.
  storeEnabled: {
    type: Boolean,
    default: false,
  },
  storeCodEnabled: {
    type: Boolean,
    default: true,
  },
  // Modalidades de entrega y vías de pago que ofrece la tienda (el negocio
  // elige una o varias). Default true = comportamiento anterior (todo lo
  // disponible). Mercado Pago y transferencia además requieren estar
  // configurados (mpCollect conectado / paymentMethods con cuentas).
  storePickupEnabled: {
    type: Boolean,
    default: true,
  },
  storeDeliveryEnabled: {
    type: Boolean,
    default: true,
  },
  storeMpEnabled: {
    type: Boolean,
    default: true,
  },
  storeTransferEnabled: {
    type: Boolean,
    default: true,
  },
  welcomeTitle: {
    type: String,
    default: "¡Hola! Bienvenido",
  },
  welcomeDescription: {
    type: String,
    default:
      "Estamos felices de tenerte aquí. Mereces lo mejor, ¡y aquí lo encontrarás! ✨",
  },
  homeLayout: {
    type: String,
    enum: ["modern", "minimal", "cards", "landing", "academy"],
    default: "modern",
  },
  // 🎄 Tema de temporada decorativo en las páginas que ven los clientes (home,
  // reserva, tienda, tarjeta…). Lo enciende el admin en Mi negocio → Branding;
  // el frontend solo lo muestra dentro de la temporada (navidad: 1 dic – 6 ene,
  // utils/seasonalTheme.ts). No cambia los colores de marca. Todos los planes.
  seasonalTheme: {
    type: String,
    enum: ["none", "christmas"],
    default: "none",
  },
  // 📊 Tags de Google que el propio negocio configura para medir SU tráfico/
  // campañas en su página pública de reserva (independiente del gtag propio
  // de AgenditApp en index.html). No son secretos — se exponen tal cual en
  // GET /organization-config para que el frontend los inyecte client-side.
  analyticsConfig: {
    gaMeasurementId: { type: String, trim: true, default: "" }, // Google Analytics 4 (G-XXXXXXX)
    googleAdsId: { type: String, trim: true, default: "" }, // Google Ads (AW-XXXXXXX)
    googleAdsConversionLabel: { type: String, trim: true, default: "" }, // Etiqueta de conversión (junto a googleAdsId arma el "send_to")
    metaPixelId: { type: String, trim: true, default: "" }, // Píxel de Meta (Facebook/Instagram Ads), solo dígitos
    tiktokPixelId: { type: String, trim: true, default: "" }, // Píxel de TikTok Ads (ej: C4ABCD1234EFGH5678)
  },
  // 🔔 Aviso de próximas citas al administrador (push + campana). Se cambia desde la
  // campana; independiente de reminderSettings, que es el WhatsApp al cliente.
  adminReminderPreferences: {
    enabled: { type: Boolean, default: false },
    hoursBefore: { type: Number, enum: [1, 2, 24], default: 1 },
  },
  reminderSettings: {
    enabled: {
      type: Boolean,
      default: true,
    },
    hoursBefore: {
      type: Number,
      default: 24,
      min: 1,
      max: 72, // Máximo 3 días antes
    },
    // Periodo de gracia post-creación: una cita creada dentro de este margen
    // no dispara su recordatorio de inmediato (evita mandar confirmación +
    // recordatorio casi seguidos) — se reintenta en pasadas posteriores del
    // cron hasta que se cumpla. 3 opciones fijas en el front para evitar que
    // el admin ponga un valor mayor que hoursBefore y bloquee recordatorios.
    graceHours: {
      type: Number,
      enum: [0, 2, 4],
      default: 4,
    },
    sendTimeStart: {
      type: String,
      default: "07:00", // Hora inicio para enviar (formato HH:mm)
    },
    sendTimeEnd: {
      type: String,
      default: "20:00", // Hora fin para enviar (formato HH:mm)
    },
    // Modo del PRIMER recordatorio: "relative" = X horas antes de cada cita (histórico);
    // "fixedTime" = una hora fija del día (sendAt), N días antes de la cita
    // (ej. todos los recordatorios de mañana, hoy a las 8:00). El segundo
    // recordatorio siempre es relativo.
    mode: {
      type: String,
      enum: ["relative", "fixedTime"],
      default: "relative",
    },
    daysBefore: {
      type: Number,
      default: 1,
      min: 0,
      max: 7,
    },
    sendAt: {
      type: String,
      default: "08:00", // Hora fija de envío (HH:mm, zona horaria de la organización)
    },
    secondReminder: {
      enabled: {
        type: Boolean,
        default: false,
      },
      hoursBefore: {
        type: Number,
        default: 2,
        min: 1,
        max: 72,
      },
    },
  },
  // 📋 Configuración del formulario de registro de cliente
  clientFormConfig: {
    identifierField: {
      type: String,
      enum: ['phone', 'email', 'documentId'],
      default: 'phone',
    },
    fields: {
      type: [FormFieldDefinitionSchema],
      default: [],
    },
  },

  // 🛍️ Configuración del formulario de comprador en la tienda pública
  // (independiente de clientFormConfig: la tienda es para público general,
  // no necesariamente los mismos clientes/pacientes de las citas)
  storeFormConfig: {
    identifierField: {
      type: String,
      enum: ['phone', 'email', 'documentId'],
      default: 'phone',
    },
    fields: {
      type: [FormFieldDefinitionSchema],
      default: [],
    },
  },

  // 🚫 Política de cancelación de citas
  // 🔁 Reagendamiento por el cliente desde el enlace de WhatsApp (misma página de cancelar/confirmar).
  // Opt-in: apagado por defecto. Solo citas individuales, mismo profesional y mismo servicio.
  reschedulePolicy: {
    enabled: { type: Boolean, default: false },
    // Cuántas veces puede reagendar una misma cita
    maxReschedules: { type: Number, default: 1, min: 1, max: 10 },
    // No se puede reagendar con menos de estas horas de anticipación a la cita ORIGINAL
    minHoursBeforeAppointment: { type: Number, default: 24, min: 0, max: 168 },
  },
  cancellationPolicy: {
    minHoursBeforeAppointment: {
      type: Number,
      default: 0,
      min: 0,
      max: 168,
    },
    preventCancellingConfirmed: {
      type: Boolean,
      default: false,
    },
  },

  // 📄 Términos y condiciones del negocio (configurables por organización)
  termsAndConditions: {
    enabled: { type: Boolean, default: false },
    text: { type: String, default: "" },
  },
}, { timestamps: true });

export default mongoose.model("Organization", organizationSchema);
