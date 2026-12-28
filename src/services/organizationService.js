import Organization from "../models/organizationModel.js";
import bcrypt from "bcryptjs";
import membershipService from "./membershipService.js";
import Plan from "../models/planModel.js";
import Service from "../models/serviceModel.js";
import Employee from "../models/employeeModel.js";
import { sendTemplateMessage } from "./metaApiService.js";
import { normalizePhone } from "./waAgentService.js";
import { getVerticalCatalog, LARGE_DENOMINATION_CURRENCIES } from "../utils/verticalCatalogs.js";
import { validateTimeRange, validateWeeklyScheduleDays } from "../utils/scheduleValidation.js";
import { notifyPasswordChanged } from "./accountNoticeService.js";
import { isValidPlaceId } from "../utils/googleReviews.js";
import { resolveAdminReminder } from "../utils/adminReminder.js";

// Monedas de denominación grande (sin centavos en la práctica): los precios
// de ejemplo se multiplican ×1000 para que se vean realistas (ej: $40.000 COP vs $40 USD)

const organizationService = {
  // Crear una nueva organización
  createOrganization: async (organizationData) => {
    const {
      name,
      iconUrl,
      email,
      location,
      address,
      password,
      phoneNumber,
      role,
      instagramUrl,
      facebookUrl,
      whatsappUrl,
      tiktokUrl,
      isActive,
      referredCount,
      referredReward,
      serviceCount,
      serviceReward,
      openingHours,
      plan,
      clientIdWhatsapp,
      reservationPolicy,
      default_country,
      timezone,
      currency,
    } = organizationData;

    // Encriptar la contraseña antes de guardarla
    const hashedPassword = await bcrypt.hash(password, 10);

    const newOrganization = new Organization({
      name,
      iconUrl,
      email,
      location,
      address,
      password: hashedPassword,
      phoneNumber,
      role,
      isActive,
      instagramUrl,
      facebookUrl,
      whatsappUrl,
      tiktokUrl,
      referredCount: referredCount || 0,
      referredReward: referredReward || null,
      serviceCount: serviceCount || 0,
      serviceReward: serviceReward || null,
      openingHours: openingHours || { start: null, end: null },
      plan,
      clientIdWhatsapp,
      branding: organizationData.branding || {},
      domains: organizationData.domains || [],
      reservationPolicy:
        reservationPolicy === "auto_if_available"
          ? "auto_if_available"
          : "manual",
      default_country: default_country || 'CO', // 🌍 País por defecto
      timezone: timezone || undefined,
      currency: currency || undefined,
    });

    const savedOrganization = await newOrganization.save();

    // Crear trial automático de 7 días
    try {
      const trialPlan = await Plan.findOne({ slug: "plan-demo", isActive: true });
      if (trialPlan) {
        await membershipService.createMembership({
          organizationId: savedOrganization._id,
          planId: trialPlan._id,
          trialDays: 7,
        });
      }
    } catch (err) {
      console.error("[createOrganization] Error creando trial automático:", err.message);
      // No fallar la creación de org si el trial falla
    }

    // Ocultar el campo password antes de devolver la organización creada
    savedOrganization.password = undefined;
    return savedOrganization;
  },

  // Obtener todas las organizaciones
  getOrganizations: async () => {
    return await Organization.find()
      .select("-password")
      .populate("role")
      .exec();
  },

  // Obtener una organización por ID
  getOrganizationById: async (id) => {
    const organization = await Organization.findById(id)
      .select("-password")
      .populate("role");
    if (!organization) {
      throw new Error("Organización no encontrada");
    }
    return organization;
  },

  // Actualizar una organización
  updateOrganization: async (id, organizationData) => {
    const {
      name,
      iconUrl,
      email,
      location,
      address,
      password,
      phoneNumber,
      role,
      instagramUrl,
      facebookUrl,
      whatsappUrl,
      tiktokUrl,
      isActive,
      referredCount,
      referredReward,
      serviceCount,
      serviceReward,
      serviceTiers,
      referralTiers,
      loyaltyCard,
      openingHours,
      weeklySchedule,
      plan,
      clientIdWhatsapp,
      branding,
      domain,
      domains,
      reservationPolicy,
      classReservationPolicy,
      showLoyaltyProgram,
      enableOnlineBooking,
      enableAiBooking,
      enableManualBooking,
      enableClassBooking,
      showServicesCard,
      showLocationCard,
      setupCompleted,
      welcomeTitle,
      welcomeDescription,
      homeLayout,
      seasonalTheme,
      reminderSettings,
      adminReminderPreferences,
      paymentMethods,
      requireReservationDeposit,
      reservationDepositPercentage,
      reservationDepositType,
      reservationDepositFixedAmount,
      requireClassDeposit,
      classDepositPercentage,
      allowCompanionInClassBooking,
      enablePackageChoiceStep,
      depositPreferredMethod,
      default_country,
      timezone,
      currency,
      timeFormat,
      cancellationPolicy,
      reschedulePolicy,
      blockHolidaysForReservations,
      allowedHolidayDates,
      hasAccessBlocked,
      clientFormConfig,
      storeFormConfig,
      termsAndConditions,
      waPhone,
      waAgentEnabled,
      waBookingAgentEnabled,
      waHumanTakeoverHours,
      aiAssistantInfo,
      waConnectionType,
      metaPhoneNumberId,
      metaPhone,
      autoMarkAttended,
      autoRegisterServiceOnAttendance,
      aiAssistantName,
      storeEnabled,
      storeCodEnabled,
      storePickupEnabled,
      storeDeliveryEnabled,
      storeMpEnabled,
      storeTransferEnabled,
      analyticsConfig,
    } = organizationData;

    const organization = await Organization.findById(id);

    if (!organization) {
      throw new Error("Organización no encontrada");
    }

    // Actualizar los campos que se proporcionen en la solicitud
    organization.name = name !== undefined ? name : organization.name;
    organization.iconUrl =
      iconUrl !== undefined ? iconUrl : organization.iconUrl;
    // Un correo nuevo deja atrás el rebote del anterior.
    if (email !== undefined && String(email ?? "").trim().toLowerCase() !== String(organization.email ?? "").trim().toLowerCase()) {
      organization.ownerEmailBounce = { address: null, bouncedAt: null, status: null, reason: null };
    }
    organization.email = email !== undefined ? email : organization.email;
    organization.location =
      location !== undefined ? location : organization.location;
    organization.address =
      address !== undefined ? address : organization.address;
    organization.phoneNumber =
      phoneNumber !== undefined ? phoneNumber : organization.phoneNumber;
    organization.role = role !== undefined ? role : organization.role;
    organization.instagramUrl =
      instagramUrl !== undefined ? instagramUrl : organization.instagramUrl;
    organization.facebookUrl =
      facebookUrl !== undefined ? facebookUrl : organization.facebookUrl;
    organization.whatsappUrl =
      whatsappUrl !== undefined ? whatsappUrl : organization.whatsappUrl;
    organization.tiktokUrl =
      tiktokUrl !== undefined ? tiktokUrl : organization.tiktokUrl;
    organization.isActive =
      isActive !== undefined ? isActive : organization.isActive;

    organization.referredCount =
      referredCount !== undefined ? referredCount : organization.referredCount;
    organization.referredReward =
      referredReward !== undefined
        ? referredReward
        : organization.referredReward;
    organization.serviceCount =
      serviceCount !== undefined ? serviceCount : organization.serviceCount;
    organization.serviceReward =
      serviceReward !== undefined ? serviceReward : organization.serviceReward;
    organization.serviceTiers =
      serviceTiers !== undefined ? serviceTiers : organization.serviceTiers;
    organization.referralTiers =
      referralTiers !== undefined ? referralTiers : organization.referralTiers;

    // 💳 Diseño de la tarjeta virtual de fidelidad. Solo los campos conocidos,
    // normalizados (el resto del body se ignora, igual que los demás campos).
    if (loyaltyCard && typeof loyaltyCard === "object") {
      const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
      const url = (v) => (typeof v === "string" && /^https?:\/\//i.test(v.trim()) ? v.trim() : null);
      const TEMPLATES = ["classic", "gradient", "dark", "pastel", "minimal", "image"];
      organization.loyaltyCard = {
        template: TEMPLATES.includes(loyaltyCard.template) ? loyaltyCard.template : "classic",
        primaryColor:
          typeof loyaltyCard.primaryColor === "string" && /^#[0-9a-f]{3,8}$/i.test(loyaltyCard.primaryColor.trim())
            ? loyaltyCard.primaryColor.trim()
            : null,
        textColor: loyaltyCard.textColor === "dark" ? "dark" : "light",
        title: str(loyaltyCard.title, 40),
        message: str(loyaltyCard.message, 140),
        showLogo: loyaltyCard.showLogo !== false,
        serviceBackgroundUrl: url(loyaltyCard.serviceBackgroundUrl),
        referralBackgroundUrl: url(loyaltyCard.referralBackgroundUrl),
      };
    }
    // El panel de horarios guarda por aquí (no por /schedule): sin esta validación un
    // cierre "07:00" en vez de 19:00 se guardaba y el día quedaba sin cupos en línea.
    // El horario base es opcional (las orgs con horarios por día no lo llenan) y el
    // formulario lo manda como "" cuando no existe: solo se valida si trae alguna hora.
    const baseHoursSet = Boolean(openingHours?.start || openingHours?.end);
    const scheduleError =
      (weeklySchedule?.schedule && validateWeeklyScheduleDays(weeklySchedule.schedule)) ||
      (baseHoursSet &&
        validateTimeRange(openingHours.start, openingHours.end, "Horario base"));
    if (scheduleError) {
      const error = new Error(scheduleError);
      error.statusCode = 400;
      throw error;
    }

    if (openingHours !== undefined) {
      organization.openingHours = {
        ...(organization.openingHours?.toObject?.() ??
          organization.openingHours),
        ...openingHours,
      };
    }

    if (weeklySchedule !== undefined) {
      organization.weeklySchedule = {
        ...(organization.weeklySchedule?.toObject?.() ??
          organization.weeklySchedule),
        ...weeklySchedule,
      };
    }

    organization.plan = plan !== undefined ? plan : organization.plan;
    organization.clientIdWhatsapp =
      clientIdWhatsapp !== undefined
        ? clientIdWhatsapp
        : organization.clientIdWhatsapp;

    if (branding) {
      organization.branding = {
        ...organization.branding,
        ...branding,
      };
    }

    if (domains !== undefined) {
      organization.domains = Array.isArray(domains) ? domains : [domains];
    } else if (domain !== undefined) {
      organization.domains = Array.isArray(domain) ? domain : [domain];
    }

    if (reservationPolicy !== undefined) {
      if (!["manual", "auto_if_available"].includes(reservationPolicy)) {
        throw new Error("reservationPolicy inválida");
      }
      organization.reservationPolicy = reservationPolicy;
    }

    if (classReservationPolicy !== undefined) {
      if (!["manual", "auto_if_available"].includes(classReservationPolicy)) {
        throw new Error("classReservationPolicy inválida");
      }
      organization.classReservationPolicy = classReservationPolicy;
    }

    if (showLoyaltyProgram !== undefined) {
      organization.showLoyaltyProgram = showLoyaltyProgram;
    }

    if (enableOnlineBooking !== undefined) {
      organization.enableOnlineBooking = enableOnlineBooking;
    }

    if (enableAiBooking !== undefined) {
      organization.enableAiBooking = enableAiBooking;
    }

    if (enableManualBooking !== undefined) {
      organization.enableManualBooking = enableManualBooking;
    }

    // No dejar los dos métodos de reserva desactivados a la vez: la reserva en
    // línea quedaría inaccesible aunque enableOnlineBooking siga activo, y el
    // cliente jamás vería el error (es un estado silencioso en el front público).
    if (organization.enableAiBooking === false && organization.enableManualBooking === false) {
      throw new Error(
        "Debes dejar activo al menos un método de reserva en línea (asistente IA o reserva manual)."
      );
    }

    if (enableClassBooking !== undefined) {
      organization.enableClassBooking = enableClassBooking;
    }

    if (showServicesCard !== undefined) {
      organization.showServicesCard = showServicesCard;
    }

    if (showLocationCard !== undefined) {
      organization.showLocationCard = showLocationCard;
    }

    if (setupCompleted !== undefined) {
      organization.setupCompleted = setupCompleted;
      // 📊 Instrumentación: marcar cuándo completó el setup (una sola vez)
      if (setupCompleted) {
        if (!organization.onboardingMilestones) organization.onboardingMilestones = {};
        organization.onboardingMilestones.setupCompletedAt =
          organization.onboardingMilestones.setupCompletedAt || new Date();
      }
    }

    if (welcomeTitle !== undefined) {
      organization.welcomeTitle = welcomeTitle;
    }

    if (welcomeDescription !== undefined) {
      organization.welcomeDescription = welcomeDescription;
    }

    if (homeLayout !== undefined) {
      organization.homeLayout = homeLayout;
    }

    if (seasonalTheme !== undefined) {
      organization.seasonalTheme = seasonalTheme === "christmas" ? "christmas" : "none";
    }

    if (analyticsConfig !== undefined) {
      organization.analyticsConfig = {
        ...(organization.analyticsConfig?.toObject?.() ?? organization.analyticsConfig),
        ...analyticsConfig,
      };
    }

    if (reminderSettings !== undefined) {
      organization.reminderSettings = {
        ...organization.reminderSettings,
        ...reminderSettings,
      };
    }

    if (adminReminderPreferences && typeof adminReminderPreferences === "object") {
      organization.adminReminderPreferences = resolveAdminReminder({
        ...(organization.adminReminderPreferences?.toObject?.() ?? organization.adminReminderPreferences),
        ...adminReminderPreferences,
      });
    }

    if (paymentMethods !== undefined) {
      organization.paymentMethods = paymentMethods;
    }

    if (requireReservationDeposit !== undefined) {
      organization.requireReservationDeposit = requireReservationDeposit;
    }

    if (reservationDepositPercentage !== undefined) {
      organization.reservationDepositPercentage = reservationDepositPercentage;
    }
    if (reservationDepositType !== undefined) {
      organization.reservationDepositType = reservationDepositType;
    }
    if (reservationDepositFixedAmount !== undefined) {
      organization.reservationDepositFixedAmount = reservationDepositFixedAmount;
    }

    if (requireClassDeposit !== undefined) {
      organization.requireClassDeposit = requireClassDeposit;
    }

    if (depositPreferredMethod !== undefined) {
      organization.depositPreferredMethod = depositPreferredMethod;
    }

    if (classDepositPercentage !== undefined) {
      organization.classDepositPercentage = classDepositPercentage;
    }

    if (allowCompanionInClassBooking !== undefined) {
      organization.allowCompanionInClassBooking = allowCompanionInClassBooking;
    }

    if (enablePackageChoiceStep !== undefined) {
      organization.enablePackageChoiceStep = enablePackageChoiceStep;
    }

    // 🌍 Actualizar país por defecto
    if (default_country !== undefined) {
      organization.default_country = default_country;
    }

    // 🕐 Actualizar zona horaria si se proporciona
    if (timezone !== undefined) {
      organization.timezone = timezone;
    }

    // 💱 Actualizar moneda si se proporciona
    if (currency !== undefined) {
      organization.currency = currency;
    }

    // 🕐 Actualizar formato de hora si se proporciona
    if (timeFormat !== undefined) {
      organization.timeFormat = timeFormat;
    }

    // 🤖 Actualizar nombre del agente IA si se proporciona
    if (aiAssistantName !== undefined) {
      organization.aiAssistantName = aiAssistantName?.trim() || "Roxi";
    }

    // 🔁 Política de reagendamiento por el cliente
    if (reschedulePolicy !== undefined) {
      organization.reschedulePolicy = {
        ...(organization.reschedulePolicy?.toObject?.() ?? organization.reschedulePolicy),
        ...reschedulePolicy,
      };
    }

    // 🚫 Actualizar política de cancelación si se proporciona
    if (cancellationPolicy !== undefined) {
      organization.cancellationPolicy = {
        ...organization.cancellationPolicy,
        ...cancellationPolicy,
      };
    }

    // 📅 Bloqueo de festivos para reservas online
    if (blockHolidaysForReservations !== undefined) {
      organization.blockHolidaysForReservations = blockHolidaysForReservations;
    }

    if (allowedHolidayDates !== undefined) {
      organization.allowedHolidayDates = allowedHolidayDates;
    }

    // 📄 Términos y condiciones
    if (termsAndConditions !== undefined) {
      organization.termsAndConditions = {
        ...organization.termsAndConditions,
        ...termsAndConditions,
      };
    }

    // 📋 Configuración del formulario de cliente
    if (clientFormConfig !== undefined) {
      organization.clientFormConfig = {
        identifierField: clientFormConfig.identifierField ?? organization.clientFormConfig?.identifierField ?? 'phone',
        fields: Array.isArray(clientFormConfig.fields) ? clientFormConfig.fields : organization.clientFormConfig?.fields ?? [],
      };
    }

    // 🛍️ Configuración del formulario de comprador en la tienda pública (independiente de clientFormConfig)
    if (storeFormConfig !== undefined) {
      organization.storeFormConfig = {
        identifierField: storeFormConfig.identifierField ?? organization.storeFormConfig?.identifierField ?? 'phone',
        fields: Array.isArray(storeFormConfig.fields) ? storeFormConfig.fields : organization.storeFormConfig?.fields ?? [],
      };
    }

    // 🔒 Bloqueo de acceso (superadmin)
    if (hasAccessBlocked !== undefined) {
      organization.hasAccessBlocked = hasAccessBlocked;
    }

    // 🤖 Agente WA (Baileys)
    if (waPhone !== undefined) organization.waPhone = waPhone || null;
    if (waAgentEnabled !== undefined) {
      const activandoAgente = waAgentEnabled === true && organization.waAgentEnabled !== true;
      organization.waAgentEnabled = waAgentEnabled;

      if (activandoAgente) {
        console.log("[WaAgent] Activando agente — phoneNumber:", organization.phoneNumber, "| waAgentEnabled anterior:", !activandoAgente);
        if (organization.phoneNumber) {
          const adminPhone = normalizePhone(organization.phoneNumber);
          console.log("[WaAgent] Enviando agente_ia_activo a:", adminPhone);
          sendTemplateMessage(adminPhone, "agente_ia_activo")
            .then(() => console.log("[WaAgent] agente_ia_activo enviado OK a:", adminPhone))
            .catch((err) => console.error("[WaAgent] Error enviando agente_ia_activo:", err?.response?.data || err.message));
        } else {
          console.warn("[WaAgent] No se envió agente_ia_activo — org sin phoneNumber");
        }
      }
    }

    // 🤖 Agente IA de reservas para clientes (número Meta de la org)
    if (waBookingAgentEnabled !== undefined) organization.waBookingAgentEnabled = !!waBookingAgentEnabled;
    if (waHumanTakeoverHours !== undefined) {
      const hours = Number(waHumanTakeoverHours);
      if (!Number.isFinite(hours) || hours < 0.5 || hours > 48) {
        throw new Error("La pausa por respuesta manual debe estar entre 0.5 y 48 horas.");
      }
      organization.waHumanTakeoverHours = hours;
    }

    // 🤖 Información del negocio para el asistente de reservas (web + WhatsApp)
    if (aiAssistantInfo !== undefined) {
      const info = String(aiAssistantInfo ?? "").trim();
      if (info.length > 4000) throw new Error("La información para el asistente admite máximo 4000 caracteres.");
      organization.aiAssistantInfo = info;
    }

    // ⭐ Perfil del negocio en Google (Place ID para el enlace de reseñas)
    if (organizationData.googleBusiness !== undefined) {
      const gb = organizationData.googleBusiness || {};
      const placeId = typeof gb.placeId === "string" ? gb.placeId.trim() : "";
      if (placeId && !isValidPlaceId(placeId)) {
        const err = new Error("El perfil de Google seleccionado no es válido. Búscalo de nuevo.");
        err.statusCode = 400;
        throw err;
      }
      const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "") || null;
      organization.googleBusiness = placeId
        ? { placeId, name: text(gb.name, 200), address: text(gb.address, 300) }
        : { placeId: null, name: null, address: null };
    }

    // ✅ Auto-marcar asistencia
    if (autoMarkAttended !== undefined) organization.autoMarkAttended = autoMarkAttended;
    if (autoRegisterServiceOnAttendance !== undefined) organization.autoRegisterServiceOnAttendance = autoRegisterServiceOnAttendance;

    // 🛍️ Tienda pública de productos (flags del toggle en /inventario)
    if (storeEnabled !== undefined) organization.storeEnabled = !!storeEnabled;
    if (storeCodEnabled !== undefined) organization.storeCodEnabled = !!storeCodEnabled;
    if (storeMpEnabled !== undefined) organization.storeMpEnabled = !!storeMpEnabled;
    if (storeTransferEnabled !== undefined) organization.storeTransferEnabled = !!storeTransferEnabled;
    if (storePickupEnabled !== undefined || storeDeliveryEnabled !== undefined) {
      const pickup = storePickupEnabled !== undefined ? !!storePickupEnabled : organization.storePickupEnabled !== false;
      const delivery = storeDeliveryEnabled !== undefined ? !!storeDeliveryEnabled : organization.storeDeliveryEnabled !== false;
      if (!pickup && !delivery) {
        const err = new Error("La tienda debe ofrecer al menos una modalidad de entrega (retiro en el local o domicilio).");
        err.statusCode = 400;
        throw err;
      }
      organization.storePickupEnabled = pickup;
      organization.storeDeliveryEnabled = delivery;
    }

    // 🔗 Conexión híbrida WA (Meta/Baileys)
    if (waConnectionType !== undefined) organization.waConnectionType = waConnectionType;
    if (metaPhoneNumberId !== undefined) organization.metaPhoneNumberId = metaPhoneNumberId || null;
    if (metaPhone !== undefined) organization.metaPhone = metaPhone || null;

    // Encriptar la contraseña solo si se proporciona una nueva
    if (password) {
      organization.password = await bcrypt.hash(password, 10);
    }

    const updatedOrganization = await organization.save();

    // Aviso al dueño por correo y WhatsApp (aviso_cuenta). No se espera; nunca lanza.
    if (password) notifyPasswordChanged(updatedOrganization).catch(() => {});

    // Popular el campo 'role'
    await updatedOrganization.populate("role");

    // Ocultar la contraseña antes de devolver
    updatedOrganization.password = undefined;
    return updatedOrganization;
  },

  // Eliminar una organización
  deleteOrganization: async (id) => {
    const organization = await Organization.findById(id);
    if (!organization) {
      throw new Error("Organización no encontrada");
    }

    await Organization.deleteOne({ _id: id });
    return { message: "Organización eliminada correctamente" };
  },

  // Datos de ejemplo para "Explorar primero": crea servicios y profesionales demo,
  // activa el horario semanal por defecto y marca el setup como completado, para que
  // el usuario aterrice en una agenda funcional en lugar de un checklist vacío.
  // Solo opera sobre organizaciones sin servicios ni profesionales (no duplica).
  seedDemoData: async (organizationId) => {
    const organization = await Organization.findById(organizationId);
    if (!organization) {
      throw new Error("Organización no encontrada");
    }

    const [serviceCount, employeeCount] = await Promise.all([
      Service.countDocuments({ organizationId }),
      Employee.countDocuments({ organizationId }),
    ]);

    if (serviceCount > 0 || employeeCount > 0) {
      // Ya tiene datos reales: no sembrar nada, solo dejar entrar
      if (!organization.setupCompleted) {
        organization.setupCompleted = true;
        if (!organization.onboardingMilestones) organization.onboardingMilestones = {};
        organization.onboardingMilestones.setupCompletedAt =
          organization.onboardingMilestones.setupCompletedAt || new Date();
        await organization.save();
      }
      return { seeded: false, services: [], employees: [] };
    }

    const multiplier = LARGE_DENOMINATION_CURRENCIES.has(organization.currency) ? 1000 : 1;
    // Catálogo según el rubro elegido en el registro (fallback a "otro")
    const catalog = getVerticalCatalog(organization.businessVertical);
    const demoServices = catalog.services.map((s) => ({
      name: s.name,
      type: s.type,
      duration: s.duration,
      price: s.price * multiplier,
      ...(s.maxConcurrentAppointments && { maxConcurrentAppointments: s.maxConcurrentAppointments }),
      description: "Servicio de ejemplo — edítalo o elimínalo cuando quieras.",
    }));
    const createdServices = await Service.insertMany(
      demoServices.map((s) => ({ ...s, organizationId }))
    );
    const serviceIds = createdServices.map((s) => s._id);

    // Contraseña aleatoria + correo placeholder no-login: los demo no acceden a la plataforma
    const randomPassword = await bcrypt.hash(
      Math.random().toString(36).slice(-10) + "A1!",
      10
    );
    const ts = Date.now().toString(36);
    const position = catalog.position;
    const demoEmployees = [
      { names: "Ana Ejemplo", position, color: "#7B68EE", email: `demo-ana-${ts}@sin-acceso.agenditapp.com` },
      { names: "Carlos Ejemplo", position, color: "#98FB98", email: `demo-carlos-${ts}@sin-acceso.agenditapp.com` },
    ];
    const createdEmployees = await Employee.insertMany(
      demoEmployees.map((e) => ({
        ...e,
        phoneNumber: "+10000000000",
        password: randomPassword,
        services: serviceIds,
        organizationId,
      }))
    );

    // Activar el horario semanal por defecto del modelo (L-V 8-20, Sáb 8-14)
    organization.weeklySchedule = {
      ...(organization.weeklySchedule?.toObject?.() || organization.weeklySchedule || {}),
      enabled: true,
    };
    organization.setupCompleted = true;
    // 📊 Instrumentación del funnel
    if (!organization.onboardingMilestones) organization.onboardingMilestones = {};
    const now = new Date();
    organization.onboardingMilestones.setupCompletedAt =
      organization.onboardingMilestones.setupCompletedAt || now;
    organization.onboardingMilestones.seededDemoAt =
      organization.onboardingMilestones.seededDemoAt || now;
    await organization.save();

    return {
      seeded: true,
      services: createdServices.map((s) => ({ id: s._id, name: s.name })),
      employees: createdEmployees.map((e) => ({ id: e._id, names: e.names })),
    };
  },
};

export default organizationService;
