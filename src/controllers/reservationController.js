import mongoose from "mongoose";
import moment from 'moment-timezone';
import serviceModel from "../models/serviceModel.js";
import reservationModel from "../models/reservationModel.js";
import notificationService from "../services/notificationService.js";
import organizationService from "../services/organizationService.js";
import reservationService from "../services/reservationService.js";
import appointmentService, { recordConfirmationOutcome, sendConfirmationAndRecord } from "../services/appointmentService.js";
import waQuotaService, { WA_QUOTA_BLOCKED_REASON } from "../services/waQuotaService.js";
import subscriptionService from "../services/subscriptionService.js";
import sendResponse from "../utils/sendResponse.js";
import employeeService from "../services/employeeService.js";
import scheduleService from "../services/scheduleService.js";
import employeeModel from "../models/employeeModel.js";
import cancellationService from "../services/cancellationService.js";
import whatsappTemplates from "../utils/whatsappTemplates.js";
import whatsappService from "../services/sendWhatsappService.js";
import { generateCancellationLink } from "../utils/cancellationUtils.js";
import { weekdayEs } from "../utils/timeAndPhones.js";
import appointmentSeriesService from "../services/appointmentSeriesService.js";
import { markOnboardingMilestone } from "../utils/onboardingMilestones.js";
import appointmentModel from "../models/appointmentModel.js";
import packageService from "../services/packageService.js";
import ChatLog from "../models/chatLogModel.js";
import { auditLogService } from "../services/auditLogService.js";
import { getCustomFieldDefinitions, validateAndSplitCustomFieldValues } from "../utils/customFieldUtils.js";
import { onlineBookingEmployeeError } from "../utils/onlineBooking.js";
import { hasSlotConflict } from "../services/paymentHoldService.js";

// Marca como convertido el ChatLog del chatbot de reserva, del lado del servidor
// y en la misma request que crea la reserva. Reemplaza al frágil POST
// /booking-chat/converted fire-and-forget del frontend, que se perdía si el
// cliente cerraba la pestaña justo tras confirmar (dejando la sesión como
// "Preparada" pese a existir la reserva). Idempotente y no-bloqueante: un fallo
// aquí nunca debe afectar la creación de la reserva.
function markChatConversion(chatSessionId, organizationId, source) {
  if (source !== "ai_chatbot" || !chatSessionId) return;
  ChatLog.updateOne(
    { sessionId: chatSessionId, organizationId, type: "booking", reservationCreated: { $ne: true } },
    { $set: { reservationCreated: true, reservationCreatedAt: new Date() } }
  ).catch((err) =>
    console.error("[markChatConversion] No se pudo marcar la conversión:", err.message)
  );
}

// ---------------------- helpers de notificación ----------------------

// Notifica al CLIENTE que su reserva fue recibida y está pendiente de aprobación
async function notifyClientPendingReservation(org, customerDetails, { startDate, serviceNames, timezone }) {
  if (!customerDetails?.phone) return;
  try {
    const whatsappTemplate = await (await import("../models/whatsappTemplateModel.js")).default
      .findOne({ organizationId: org._id });
    if (whatsappTemplate?.enabledTypes?.statusReservationPending === false) return;

    const date = startDate
      ? new Intl.DateTimeFormat("es-ES", {
          weekday: "long", day: "numeric", month: "long",
          hour: "2-digit", minute: "2-digit", hour12: true,
          timeZone: timezone || "America/Bogota",
        }).format(new Date(startDate))
      : "";
    const servicesList = Array.isArray(serviceNames) ? serviceNames.join(", ") : (serviceNames || "");
    const templateData = {
      names: customerDetails.name || "Cliente",
      date,
      organization: org.name,
      servicesList,
    };
    const renderedMsg = await whatsappTemplates.getRenderedTemplate(
      org._id,
      "statusReservationPending",
      templateData
    );
    await whatsappService.sendNotification(
      org._id,
      customerDetails.phone,
      "statusReservationPending",
      templateData,
      { fallbackMessage: renderedMsg }
    );
  } catch (e) {
    console.warn("[notifyClientPendingReservation] Error enviando WA pendiente:", e?.message || e);
  }
}

async function notifyNewBooking(org, customerDetails, { isAuto, multi }) {
  const title = isAuto
    ? "Nueva cita automática"
    : multi
    ? "Nueva reserva múltiple"
    : "Nueva reserva";

  const message = isAuto
    ? `Se crearon citas automáticas para ${customerDetails.name}`
    : multi
    ? `Tienes nuevas reservas de ${customerDetails.name}`
    : `Tienes una nueva reserva pendiente por confirmar de ${customerDetails.name}`;

  try {
    await notificationService.createNotification({
      title,
      message,
      organizationId: org._id,
      type: "reservation",
      frontendRoute: isAuto ? `/agenda` : `/gestionar-reservas-online`,
      status: "unread",
    });

    await subscriptionService.sendNotificationToUser(
      org._id,
      JSON.stringify({
        title,
        message,
        icon: org?.branding?.pwaIcon,
      })
    );
  } catch (e) {
    console.warn(
      "[notifyNewBooking] Error enviando notificaciones:",
      e?.message || e
    );
  }
}

// Respuesta 409 de /reservations/multi cuando el horario se ocupó al confirmar.
// El frontend lo usa para devolver a la clienta al paso de horarios.
export const SLOT_TAKEN_CODE = "SLOT_TAKEN";

// Deshace citas ya guardadas de una reserva auto-aprobada que no se pudo completar
// (devuelve la sesión del paquete si la consumieron). Best-effort: se registra y sigue.
async function rollbackAppointments(appointments) {
  for (const appt of appointments) {
    try {
      if (appt.clientPackageId) {
        await packageService.refundSession(appt.clientPackageId, appt.service, appt._id);
      }
      await appointmentModel.deleteOne({ _id: appt._id });
    } catch (e) {
      console.error(`[rollbackAppointments] No se pudo deshacer la cita ${appt._id}:`, e?.message || e);
    }
  }
}

// ========== 🔁 Helper: Manejar reservas recurrentes ==========
async function _handleRecurringReservation(req, res, ctx) {
  const {
    services, startDate, customerDetails, organizationId, clientPackageId,
    recurrencePattern, org, policy, timezone, customer, normalizeId,
    customFieldValues: bookingCustomFieldValues,
  } = ctx;

  try {
    // 1) Generar ocurrencias
    const occurrenceDates = appointmentSeriesService.generateWeeklyOccurrences(
      startDate,
      recurrencePattern,
      timezone
    );

    if (occurrenceDates.length === 0) {
      return sendResponse(res, 400, null, "No se generaron ocurrencias con los parámetros seleccionados.");
    }

    // 2) Calcular duración total de servicios
    let totalDuration = 0;
    const serviceDetails = [];
    for (const item of services) {
      const svc = await serviceModel.findById(item.serviceId);
      if (!svc) return sendResponse(res, 404, null, `Servicio ${item.serviceId} no encontrado`);
      totalDuration += Number(svc.duration || 0);
      serviceDetails.push({ ...item, duration: Number(svc.duration || 0), serviceDoc: svc });
    }

    // 3) Validar disponibilidad y filtrar ocurrencias
    const primaryEmployeeId = services.find(s => s.employeeId)?.employeeId;
    if (!primaryEmployeeId) {
      return sendResponse(res, 400, null, "Se requiere al menos un empleado para reservas recurrentes.");
    }

    // Calcular mínimo de citas simultáneas de los servicios asignados al empleado principal
    const primaryServices = serviceDetails.filter(s => s.employeeId === primaryEmployeeId);
    const minMaxConcurrent = primaryServices.length > 0
      ? Math.min(...primaryServices.map(s => s.serviceDoc.maxConcurrentAppointments ?? 1))
      : 1;

    const validatedOccurrences = await Promise.all(
      occurrenceDates.map(async ({ date, dayOfWeek }) => {
        const validation = await appointmentSeriesService.validateOccurrenceAvailability(
          date, totalDuration, primaryEmployeeId, organizationId, timezone, minMaxConcurrent
        );
        return { date, dayOfWeek, ...validation };
      })
    );

    const availableOccurrences = validatedOccurrences.filter(o => o.status === 'available');

    if (availableOccurrences.length === 0) {
      return sendResponse(res, 409, null, "No hay horarios disponibles para las fechas seleccionadas.");
    }

    // 4) IDs compartidos para toda la serie
    const seriesId = new mongoose.Types.ObjectId();
    const sharedGroupId = new mongoose.Types.ObjectId();
    const { token: sharedToken, hash: sharedTokenHash } = cancellationService.generateCancelToken();
    const cancellationLink = generateCancellationLink(sharedToken, org);

    // === AUTO PATH ===
    if (policy === "auto_if_available") {
      // Verificar que cada servicio tenga empleado
      if (services.some(s => !s.employeeId)) {
        return sendResponse(res, 400, null, "Para auto-reserva recurrente, cada servicio debe tener un empleado asignado.");
      }

      const allAppointments = [];
      const session = await mongoose.startSession();

      try {
        session.startTransaction();

        let occurrenceNumber = 0;
        for (const occ of availableOccurrences) {
          occurrenceNumber++;
          let cursorMoment = moment.tz(occ.date, timezone);

          // Agrupar servicios por empleado para este occurrence
          const employeeGroups = new Map();
          serviceDetails.forEach((sd, idx) => {
            const empId = normalizeId(sd.employeeId);
            if (!employeeGroups.has(empId)) employeeGroups.set(empId, []);
            const itemStart = cursorMoment.format('YYYY-MM-DDTHH:mm:ss');
            cursorMoment = cursorMoment.clone().add(sd.duration, 'minutes');
            employeeGroups.get(empId).push({
              serviceId: sd.serviceId,
              startDate: itemStart,
              duration: sd.duration,
              originalIndex: idx,
            });
          });

          // Crear citas por grupo de empleado
          const occAppointments = new Array(serviceDetails.length);
          for (const [employeeId, group] of employeeGroups.entries()) {
            const batch = await appointmentService.createAppointmentsBatch({
              services: group.map(g => g.serviceId),
              employee: employeeId,
              employeeRequestedByClient: true,
              client: normalizeId(customer),
              startDate: group[0].startDate,
              organizationId: normalizeId(organizationId),
              skipNotification: true,
              sharedGroupId,
              sharedTokenHash,
              sharedCancellationLink: cancellationLink, // 🔗 Persistir el enlace en las citas (para recordatorios)
              customFieldValues: bookingCustomFieldValues,
              ...(clientPackageId ? { clientPackageId } : {}),
            });

            group.forEach((item, idx) => {
              occAppointments[item.originalIndex] = batch[idx];
            });
          }

          // Asignar campos de serie a cada cita creada
          for (let i = 0; i < occAppointments.length; i++) {
            const apt = occAppointments[i];
            if (apt) {
              await apt.updateOne({
                seriesId,
                occurrenceNumber,
                ...(occurrenceNumber === 1 ? { recurrencePattern } : {}),
                cancellationLink,
              });
              apt.seriesId = seriesId;
              apt.occurrenceNumber = occurrenceNumber;
            }
          }

          allAppointments.push(...occAppointments.filter(Boolean));
        }

        await session.commitTransaction();
        session.endSession();
      } catch (err) {
        await session.abortTransaction();
        session.endSession();
        throw err;
      }

      // Crear reservations auto-aprobadas
      const reservationGroupId = new mongoose.Types.ObjectId();
      const createdReservations = [];
      for (const apt of allAppointments) {
        const reservationData = {
          serviceId: apt.service,
          employeeId: apt.employee,
          startDate: apt.startDate,
          customer: normalizeId(customer),
          customerDetails,
          organizationId: normalizeId(organizationId),
          status: "auto_approved",
          auto: true,
          appointmentId: apt._id,
          groupId: reservationGroupId,
          customFieldValues: bookingCustomFieldValues,
        };
        const newRes = await reservationService.createReservation(reservationData);
        createdReservations.push(newRes);
      }

      // Enviar WhatsApp con TODAS las citas
      try {
        await _sendRecurringWhatsApp({
          allAppointments, customerDetails, org, organizationId, timezone,
          cancellationLink, serviceDetails,
        });
      } catch (err) {
        console.error('[recurring auto] Error enviando WhatsApp:', err);
      }

      await notifyNewBooking(org, customerDetails, { isAuto: true, multi: true });

      return sendResponse(res, 201, {
        policy,
        outcome: "approved_and_appointed",
        seriesId,
        appointments: allAppointments,
        reservations: createdReservations,
        totalOccurrences: occurrenceDates.length,
        createdOccurrences: availableOccurrences.length,
      }, "Citas recurrentes auto-aprobadas creadas correctamente");
    }

    // === MANUAL PATH ===
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const reservationGroupId = new mongoose.Types.ObjectId();
      const createdReservations = [];

      let occurrenceNumber = 0;
      for (const occ of availableOccurrences) {
        occurrenceNumber++;
        let currentStart = moment.tz(occ.date, timezone).toDate();

        for (const sd of serviceDetails) {
          const reservationData = {
            serviceId: sd.serviceId,
            employeeId: sd.employeeId || null,
            startDate: new Date(currentStart),
            customer: customer._id,
            customerDetails,
            organizationId,
            status: "pending",
            groupId: reservationGroupId,
            customFieldValues: bookingCustomFieldValues,
            // Guardar info de serie para vincular al aprobar
            ...(occurrenceNumber === 1 && sd === serviceDetails[0]
              ? { recurrenceInfo: { seriesId, recurrencePattern, totalOccurrences: availableOccurrences.length } }
              : {}),
          };

          const newRes = await reservationService.createReservation(reservationData, session);
          createdReservations.push(newRes);

          currentStart = new Date(currentStart.getTime() + sd.duration * 60000);
        }
      }

      await session.commitTransaction();
      session.endSession();

      // 📊 Primera reserva de un cliente final: tras el commit, nunca dentro de la transacción.
      await markOnboardingMilestone(organizationId, "firstOnlineBookingAt");

      // Aviso al cliente: la serie quedó pendiente (antes este camino no lo enviaba)
      await notifyClientPendingReservation(org, customerDetails, {
        startDate: moment.tz(availableOccurrences[0].date, timezone).toDate(),
        serviceNames: serviceDetails.map((sd) => sd.serviceDoc?.name).filter(Boolean),
        timezone,
      });

      await notifyNewBooking(org, customerDetails, { isAuto: false, multi: true });

      return sendResponse(res, 201, {
        policy,
        outcome: "pending",
        seriesId,
        reservations: createdReservations,
        totalOccurrences: occurrenceDates.length,
        createdOccurrences: availableOccurrences.length,
      }, "Reservas recurrentes pendientes creadas exitosamente");
    } catch (err) {
      await session.abortTransaction();
      session.endSession();
      throw err;
    }
  } catch (error) {
    return sendResponse(res, 500, null, `Error al crear reservas recurrentes: ${error.message}`);
  }
}

// Helper: enviar WhatsApp con TODAS las citas de la serie recurrente
async function _sendRecurringWhatsApp({ allAppointments, customerDetails, org, organizationId, timezone, cancellationLink, serviceDetails }) {
  if (!customerDetails.phone) return;

  const fmtTime = (d, tz) =>
    new Intl.DateTimeFormat("es-ES", {
      hour: "2-digit", minute: "2-digit", hour12: true, timeZone: tz,
    }).format(new Date(d));

  // Agrupar citas por occurrenceNumber
  const citasPorOcurrencia = {};
  for (const cita of allAppointments) {
    const occNum = cita.occurrenceNumber;
    if (!citasPorOcurrencia[occNum]) citasPorOcurrencia[occNum] = [];
    citasPorOcurrencia[occNum].push(cita);
  }

  // Formatear lista de citas por fecha
  const appointmentsList = [];
  for (const [occNum, citas] of Object.entries(citasPorOcurrencia).sort((a, b) => a[0] - b[0])) {
    const firstCita = citas[0];
    const fecha = new Intl.DateTimeFormat('es-ES', {
      weekday: 'long', day: 'numeric', month: 'long', timeZone: timezone,
    }).format(new Date(firstCita.startDate));

    const serviciosTexto = [];
    for (const cita of citas) {
      const svcDetail = serviceDetails.find(sd => sd.serviceId === (cita.service?.toString() || cita.service));
      const svcName = svcDetail?.serviceDoc?.name || 'Servicio';
      serviciosTexto.push(`     • ${svcName} (${fmtTime(cita.startDate, timezone)} - ${fmtTime(cita.endDate, timezone)})`);
    }

    appointmentsList.push(`\n${occNum}. ${fecha}\n${serviciosTexto.join('\n')}`);
  }

  // Obtener empleado principal
  const firstEmpId = allAppointments[0]?.employee?.toString();
  const empDoc = firstEmpId ? await employeeModel.findById(firstEmpId) : null;

  const templateData = {
    names: customerDetails.name || 'Estimado cliente',
    organization: org.name,
    address: org.address || '',
    employee: empDoc?.names || 'Nuestro equipo',
    appointmentsList: appointmentsList.join('\n'),
    cancellationLink,
  };

  // Plan + plantilla + tope mensual de citas con WhatsApp
  const { allowed, reason } = await waQuotaService.confirmationGate(organizationId, allAppointments, { templateType: 'recurringAppointmentSeries', timezone });
  const ids = allAppointments.map(a => a._id);
  if (reason) {
    console.log(`⏭️  WhatsApp recurrente NO enviado: ${reason}`);
    await recordConfirmationOutcome(ids, "blocked", reason);
    return;
  }

  const msg = await whatsappTemplates.getRenderedTemplate(
    organizationId,
    'recurringAppointmentSeries',
    templateData
  );

  // sendNotification enruta Meta (plantilla citas_recurrentes) o Baileys
  const outcome = await sendConfirmationAndRecord(ids.filter(id => allowed.has(String(id))), () =>
    whatsappService.sendNotification(
      organizationId,
      customerDetails.phone,
      'recurringAppointmentSeries',
      templateData,
      { fallbackMessage: msg, externalRef: `confirmation:${ids.join(",")}` }
    )
  );
  const overQuota = ids.filter(id => !allowed.has(String(id)));
  if (overQuota.length) await recordConfirmationOutcome(overQuota, "blocked", WA_QUOTA_BLOCKED_REASON);

  console.log(`📨 WhatsApp recurrente (${Object.keys(citasPorOcurrencia).length} ocurrencias): ${outcome.status}${outcome.reason ? ` — ${outcome.reason}` : ""}`);
}

const reservationController = {
  // Crear una nueva reserva (single)
  createReservation: async (req, res) => {
    const {
      serviceId,
      employeeId,
      startDate,
      customerDetails,
      organizationId,
      customFieldValues: rawCustomFieldValues,
    } = req.body;

    try {
      // Org y política
      const org = await organizationService.getOrganizationById(organizationId);
      if (!org)
        return sendResponse(res, 404, null, "Organización no encontrada");
      const policy = org.reservationPolicy || "manual";

      // 🧩 Campos personalizados (Organization.clientFormConfig.fields)
      const customFieldDefs = getCustomFieldDefinitions(org.clientFormConfig?.fields);
      const { clientValues, bookingValues } = validateAndSplitCustomFieldValues(
        customFieldDefs,
        rawCustomFieldValues
      );

      // 🕒 VALIDAR HORARIO DE DISPONIBILIDAD
      const timezone = org.timezone || 'America/Bogota';
      // 🔧 FIX: Parsear con formato explícito para que moment interprete como tiempo LOCAL
      // startDate viene en formato "YYYY-MM-DDTHH:mm:ss" y representa tiempo local en la timezone
      const requestedDateTime = moment.tz(startDate, 'YYYY-MM-DDTHH:mm:ss', timezone).toDate();
      
      // 🔧 Convertir el startDate string a Date object en UTC para guardar correctamente
      const startDateAsDate = requestedDateTime;
      
      // Validar empleado si fue especificado
      let employee = null;
      if (employeeId) {
        employee = await employeeModel.findById(employeeId);
        if (!employee) {
          return sendResponse(res, 404, null, "Empleado no encontrado");
        }
      }

      // Validar que la fecha/hora esté dentro de los horarios permitidos
      const scheduleValidation = scheduleService.validateDateTime(
        requestedDateTime,
        org,
        employee
      );

      if (!scheduleValidation.valid) {
        return sendResponse(res, 400, null, scheduleValidation.reason);
      }

      // ✅ VALIDAR DISPONIBILIDAD DEL SLOT (evitar race conditions)
      if (employee) {
        const service = await serviceModel.findById(serviceId);
        if (!service) {
          return sendResponse(res, 404, null, "Servicio no encontrado");
        }

        // Obtener citas del día
        const dateStr = moment.tz(startDate, 'YYYY-MM-DDTHH:mm:ss', timezone).format('YYYY-MM-DD');
        const startOfDay = moment.tz(dateStr, timezone).startOf('day').toDate();
        const endOfDay = moment.tz(dateStr, timezone).endOf('day').toDate();

        // Las canceladas no ocupan el horario (el endpoint de agenda sí las trae)
        const dayAppointments = (await appointmentService.getAppointmentsByOrganizationWithDates(
          organizationId,
          startOfDay.toISOString(),
          endOfDay.toISOString(),
          [employeeId]
        )).filter((a) => !String(a.status).startsWith("cancelled"));

        // Generar slots disponibles respetando citas simultáneas configuradas en el servicio
        const availableSlots = scheduleService.generateAvailableSlots(
          requestedDateTime,
          org,
          employee,
          service.duration,
          dayAppointments,
          service.maxConcurrentAppointments ?? 1,
          service._id
        );

        const requestedTimeInTz = moment.tz(requestedDateTime, timezone);
        const requestedTime = requestedTimeInTz.format('HH:mm');
        const slotAvailable = availableSlots.find(s => s.time === requestedTime && s.available);

        if (!slotAvailable) {
          return sendResponse(res, 409, null, "El horario seleccionado ya no está disponible");
        }
      }

      // Cliente (asegurar)
      const customer = await reservationService.ensureClientExists({
        name: customerDetails.name,
        phoneNumber: customerDetails.phone,
        email: customerDetails.email,
        organizationId,
        birthDate: customerDetails.birthDate,
        documentId: customerDetails.documentId,
        notes: customerDetails.notes,
        customFieldValues: clientValues,
      });

      // === AUTO: intentar crear cita batch con un solo servicio
      if (policy === "auto_if_available") {
        if (employeeId) {
          let autoAppointments = null;
          try {
            autoAppointments =
              await appointmentService.createAppointmentsBatch({
                services: [serviceId],
                employee: employeeId,
                employeeRequestedByClient: true,
                client: customer._id,
                startDate: startDateAsDate,
                organizationId,
                customFieldValues: bookingValues,
              });

            // 🔗 Crear Reservation auto_approved vinculada (doble canal)
            // createReservation se encarga de setear reservationId en el Appointment
            const apt = autoAppointments[0];
            const newReservation = await reservationService.createReservation({
              serviceId,
              employeeId,
              startDate: startDateAsDate,
              customer: customer._id,
              customerDetails,
              organizationId,
              status: "auto_approved",
              auto: true,
              appointmentId: apt?._id || null,
              customFieldValues: bookingValues,
            });

            await notifyNewBooking(org, customerDetails, {
              isAuto: true,
              multi: false,
            });
            return sendResponse(
              res,
              201,
              { policy, outcome: "approved_and_appointed", appointments: autoAppointments, reservation: newReservation },
              "Cita creada automáticamente"
            );
          } catch (e) {
            // Si las citas ya se crearon pero createReservation falló, cancelarlas para evitar huérfanas
            if (autoAppointments?.length > 0) {
              const ids = autoAppointments.map(a => a._id).filter(Boolean);
              await appointmentModel.updateMany({ _id: { $in: ids } }, { status: 'cancelled' }).catch(() => {});
            }
            // cae a reserva pending si no hay disponibilidad o falla
          }
        }
        // Sin empleado o fallo al auto-agendar → reserva pending
      }

      // === MANUAL (o AUTO que cayó) → crear reserva pendiente
      const newReservation = await reservationService.createReservation({
        serviceId,
        employeeId: employeeId || null,
        startDate: startDateAsDate,
        customer: customer._id,
        customerDetails,
        organizationId,
        status: "pending",
        customFieldValues: bookingValues,
      });

      // 🔗 Generar link de cancelación si hay token
      let cancellationLink = null;
      if (newReservation._cancelToken) {
        cancellationLink = generateCancellationLink(newReservation._cancelToken, org);
      }

      // Notificar al cliente que su reserva fue recibida
      const singleServiceDoc = await serviceModel.findById(serviceId).lean();
      await notifyClientPendingReservation(org, customerDetails, {
        startDate: startDateAsDate,
        serviceNames: singleServiceDoc?.name ? [singleServiceDoc.name] : [],
        timezone,
      });

      await notifyNewBooking(org, customerDetails, {
        isAuto: false,
        multi: false,
      });

      return sendResponse(
        res,
        201,
        {
          policy,
          outcome: "pending",
          reservation: newReservation,
          cancellationLink,
        },
        "Reserva creada exitosamente"
      );
    } catch (error) {
      return sendResponse(
        res,
        500,
        null,
        `Error al crear la reserva: ${error.message}`
      );
    }
  },

  // POST /api/reservations/multi
  createMultipleReservations: async (req, res) => {
    const { services, startDate, customerDetails, organizationId, clientPackageId, recurrencePattern, source, chatSessionId, customFieldValues: rawCustomFieldValues } = req.body;
    const bookingSource = ["ai_chatbot", "manual_booking", "admin"].includes(source) ? source : "manual_booking";

    if (!services || !Array.isArray(services) || services.length === 0) {
      return sendResponse(res, 400, null, "Debe enviar al menos un servicio.");
    }
    if (
      !startDate ||
      !customerDetails?.name ||
      !customerDetails?.phone ||
      !organizationId
    ) {
      return sendResponse(
        res,
        400,
        null,
        "Datos incompletos para crear reservas."
      );
    }

    try {
      // Org y política
      const org = await organizationService.getOrganizationById(organizationId);
      if (!org)
        return sendResponse(res, 404, null, "Organización no encontrada");
      const policy = org.reservationPolicy || "manual";

      // Obtener la zona horaria de la organización
      const timezone = org.timezone || 'America/Bogota';

      if (bookingSource !== "admin" && reservationService.isStartInPast(startDate, timezone)) {
        return sendResponse(res, 400, null, "Ese horario ya pasó. Elige un horario disponible.");
      }
      if (bookingSource !== "admin") {
        const hiddenEmployeeError = await onlineBookingEmployeeError(services, organizationId);
        if (hiddenEmployeeError) return sendResponse(res, 400, null, hiddenEmployeeError);
      }

      // 🧩 Campos personalizados (Organization.clientFormConfig.fields)
      const customFieldDefs = getCustomFieldDefinitions(org.clientFormConfig?.fields);
      const { clientValues, bookingValues } = validateAndSplitCustomFieldValues(
        customFieldDefs,
        rawCustomFieldValues
      );

      // Cliente (asegurar)
      const customer = await reservationService.ensureClientExists({
        name: customerDetails.name,
        phoneNumber: customerDetails.phone,
        email: customerDetails.email,
        organizationId,
        birthDate: customerDetails.birthDate,
        documentId: customerDetails.documentId,
        notes: customerDetails.notes,
        customFieldValues: clientValues,
      });

      // === AUTO: crear citas batch (una sola transacción/mensaje)
      const normalizeId = (v) =>
        typeof v === "object" && v !== null ? v._id?.toString() : v?.toString();

      // ========== 🔁 RECURRENCIA: crear serie de citas/reservas ==========
      if (recurrencePattern && recurrencePattern.type === 'weekly') {
        return await _handleRecurringReservation(req, res, {
          services, startDate, customerDetails, organizationId, clientPackageId,
          recurrencePattern, org, policy, timezone, customer, normalizeId,
          customFieldValues: bookingValues,
        });
      }

      // === AUTO: crear citas batch por empleado (grupos contiguos) y reservas auto-aprobadas
      if (policy === "auto_if_available") {
        try {
          // 1) Validaciones mínimas
          if (!Array.isArray(services) || services.length === 0) {
            return sendResponse(
              res,
              400,
              null,
              "Debe enviar al menos un servicio."
            );
          }
          // Cada item debe traer employeeId para poder agendar de una vez
          if (services.some((s) => !s.employeeId)) {
            // Puedes elegir: (a) caer a pending, (b) error 400. Aquí aviso claro:
            return sendResponse(
              res,
              400,
              null,
              "Para auto-reserva, cada servicio debe tener un empleado asignado."
            );
          }

          // 1b) Cupo apartado por otro cliente que está pagando el abono
          if (
            await hasSlotConflict({
              organizationId,
              start: moment.tz(startDate, "YYYY-MM-DDTHH:mm:ss", timezone).toDate(),
              items: services.map((s) => ({ serviceId: normalizeId(s.serviceId), employeeId: normalizeId(s.employeeId), duration: s.duration })),
              excludeCustomerId: customer._id,
            })
          ) {
            return sendResponse(res, 409, { code: SLOT_TAKEN_CODE }, "Ese horario se acaba de ocupar: otra persona lo está reservando. Por favor elige otro horario.");
          }

          // 2) Normalizar duraciones y calcular startDate encadenado por servicio
          // 🔧 FIX: Mantener como STRING ISO sin timezone para evitar conversiones
          let cursorMoment = moment.tz(startDate, 'YYYY-MM-DDTHH:mm:ss', timezone);
          
          const normalized = [];
          for (const item of services) {
            let duration = item.duration;
            if (!duration) {
              const svcObj = await serviceModel.findById(item.serviceId);
              if (!svcObj) throw new Error("Servicio no encontrado");
              duration = Number(svcObj.duration || 0);
            }
            // Generar string ISO sin timezone
            const itemStart = cursorMoment.format('YYYY-MM-DDTHH:mm:ss');
            cursorMoment = cursorMoment.clone().add(duration, 'minutes');

            normalized.push({
              serviceId: item.serviceId,
              employeeId: normalizeId(item.employeeId),
              startDate: itemStart,
              duration,
            });
          }

          // 3) Generar UN groupId y token compartido para TODAS las citas
          const sharedGroupId = new mongoose.Types.ObjectId();
          const { token: sharedToken, hash: sharedTokenHash } = cancellationService.generateCancelToken();
          const cancellationLink = generateCancellationLink(sharedToken, org);
          console.log('🔑 Token compartido generado para reserva múltiple:', sharedGroupId);
          
          const allServiceIds = normalized.map(n => n.serviceId);
          const allAppointments = [];
          // Citas ya confirmadas en BD (cada batch por empleado es su propia transacción):
          // si un batch posterior choca, se deshacen para no dejar la reserva a medias.
          const committedAppointments = [];
          
          // Agrupar por empleado para crear en batches (pero sin enviar mensaje aún)
          const employeeGroups = new Map();
          normalized.forEach((n, idx) => {
            if (!employeeGroups.has(n.employeeId)) {
              employeeGroups.set(n.employeeId, []);
            }
            employeeGroups.get(n.employeeId).push({ ...n, originalIndex: idx });
          });

          // Crear citas por grupo de empleado, pasando el groupId y token compartido
          try {
            for (const [employeeId, group] of employeeGroups.entries()) {
              const batch = await appointmentService.createAppointmentsBatch({
                services: group.map(g => g.serviceId),
                employee: employeeId,
                employeeRequestedByClient: true,
                client: normalizeId(customer),
                startDate: group[0].startDate,
                organizationId: normalizeId(organizationId),
                skipNotification: true, // 🔇 No enviar mensaje aún
                sharedGroupId, // 🔗 Mismo groupId para todas las citas
                sharedTokenHash, // 🔗 Mismo token hash para todas las citas
                sharedCancellationLink: cancellationLink, // 🔗 Persistir el enlace en las citas (para recordatorios)
                customFieldValues: bookingValues,
                ...(clientPackageId ? { clientPackageId } : {}), // 📦 Paquete de sesiones
              });
              committedAppointments.push(...batch);

              // Mapear las citas creadas a sus índices originales
              group.forEach((item, idx) => {
                allAppointments[item.originalIndex] = batch[idx];
              });
            }
          } catch (batchErr) {
            if (batchErr.code === 'CONCURRENCY_LIMIT_REACHED') {
              await rollbackAppointments(committedAppointments);
              batchErr.slotTaken = true;
            }
            throw batchErr;
          }

          // 5) Crear Reservations auto-aprobadas y (opcional) enlazar appointmentId
          // 👥 Generar UN groupId para todas las reservas de esta solicitud múltiple
          const reservationGroupId = new mongoose.Types.ObjectId();
          console.log(`👥 GroupId para reservas múltiples: ${reservationGroupId}`);
          
          const createdReservations = [];
          for (let i = 0; i < normalized.length; i++) {
            const n = normalized[i];
            const appt = allAppointments[i];

            console.log(`📋 Creando reserva ${i + 1}/${normalized.length}, appointmentId: ${appt?._id}`);

            // 🔧 Convertir startDate string a Date object en UTC
            const startDateAsDate = moment.tz(n.startDate, 'YYYY-MM-DDTHH:mm:ss', timezone).toDate();

            const reservationData = {
              serviceId: n.serviceId,
              employeeId: n.employeeId,
              startDate: startDateAsDate,
              customer: normalizeId(customer),
              customerDetails,
              organizationId: normalizeId(organizationId),
              status: "auto_approved",
              auto: true,
              appointmentId: appt?._id || null,
              groupId: reservationGroupId,
              source: bookingSource,
              customFieldValues: bookingValues,
            };

            const newReservation = await reservationService.createReservation(
              reservationData
            );
            console.log(`✅ Reserva creada: ${newReservation._id}, appointmentId: ${newReservation.appointmentId}, groupId: ${newReservation.groupId}`);
            createdReservations.push(newReservation);
          }

          // 6) Enviar UN SOLO mensaje de WhatsApp con todas las citas
          try {
            // Obtener detalles de servicios y empleados
            const servicesDetails = await Promise.all(
              allAppointments.map(apt => serviceModel.findById(apt.service))
            );
            
            const employeesMap = new Map();
            for (const apt of allAppointments) {
              if (!employeesMap.has(apt.employee.toString())) {
                const emp = await employeeModel.findById(apt.employee);
                employeesMap.set(apt.employee.toString(), emp);
              }
            }

            // Formatear servicios para el mensaje
            const fmtTime = (d, tz = timezone) =>
              new Intl.DateTimeFormat("es-ES", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: true,
                timeZone: tz,
              }).format(new Date(d));

            const servicesForMsg = allAppointments.map((apt, idx) => ({
              name: servicesDetails[idx]?.name || 'Servicio',
              start: fmtTime(apt.startDate, timezone),
              end: fmtTime(apt.endDate, timezone),
              employee: employeesMap.get(apt.employee.toString())?.names || 'Empleado',
            }));

            const firstStart = allAppointments[0].startDate;
            const lastEnd = allAppointments[allAppointments.length - 1].endDate;
            
            const fmt = (d, tz = timezone) =>
              `${weekdayEs(d, tz)} ` + new Intl.DateTimeFormat("es-ES", {
                day: "numeric",
                month: "long",
                hour: "2-digit",
                minute: "2-digit",
                hour12: true,
                timeZone: tz,
              }).format(new Date(d));

            const dateRange = allAppointments.length === 1
              ? fmt(firstStart, timezone)
              : `${fmt(firstStart, timezone)} – ${fmtTime(lastEnd, timezone)}`;

            // cancellationLink ya generado junto con el token compartido (arriba)
            const templateData = {
              names: customerDetails.name || "Estimado cliente",
              dateRange,
              organization: org.name,
              address: org.address || "",
              servicesList: servicesForMsg.map((s, i) => `  ${i + 1}. ${s.name} (${s.start} – ${s.end})`).join('\n'),
              employee: servicesForMsg.length === 1 
                ? servicesForMsg[0].employee 
                : "Nuestro equipo",
              cancellationLink,
            };

            if (customerDetails.phone) {
              // Plan + plantilla + tope mensual de citas con WhatsApp
              const apptIds = allAppointments.map(a => a._id);
              const { reason } = await waQuotaService.confirmationGate(organizationId, allAppointments, { templateType: 'scheduleAppointmentBatch', timezone });
              if (reason) {
                console.log(`⏭️  Confirmación de reserva NO enviada: ${reason}`);
                await recordConfirmationOutcome(apptIds, "blocked", reason);
              } else {
                const renderedMsg = await whatsappTemplates.getRenderedTemplate(
                  organizationId,
                  'scheduleAppointmentBatch',
                  templateData
                );
                await sendConfirmationAndRecord(apptIds, () =>
                  whatsappService.sendNotification(
                    organizationId,
                    customerDetails.phone,
                    'scheduleAppointmentBatch',
                    templateData,
                    { fallbackMessage: renderedMsg, externalRef: `confirmation:${apptIds.join(",")}` }
                  )
                );
              }
            }
          } catch (error) {
            console.error('[createMultipleReservations] Error enviando WhatsApp:', error);
          }

          await notifyNewBooking(org, customerDetails, {
            isAuto: true,
            multi: true,
          });

          // Reserva creada con éxito → marcar conversión del chatbot (si vino de él)
          markChatConversion(chatSessionId, organizationId, bookingSource);

          return sendResponse(
            res,
            201,
            {
              policy,
              outcome: "approved_and_appointed",
              appointments: allAppointments, // útil si quieres verlas en la respuesta
              reservations: createdReservations, // para listar en tu UI
            },
            "Citas y reservas auto-aprobadas creadas correctamente"
          );
        } catch (err) {
          // El horario se ocupó entre que la clienta lo vio libre y confirmó (otra
          // persona reservó segundos antes). Antes caía a "pendiente" y quedaba una
          // reserva imposible de aprobar; ahora se le pide elegir otro horario.
          if (err.slotTaken) {
            console.warn('[auto_if_available] Horario ocupado al confirmar:', err.message);
            return sendResponse(
              res,
              409,
              { code: SLOT_TAKEN_CODE },
              "Ese horario se acaba de ocupar: otra persona lo reservó hace un momento. Por favor elige otro horario."
            );
          }
          // Cualquier otro fallo: guardar el error y caer al flujo MANUAL (pending)
          console.error('[auto_if_available] Error al crear citas automáticamente:', err.message);

          // Guardar el error para mostrarlo en el frontend
          var autoErrorMessage = err.message || 'Error al crear cita automáticamente';
        }
      }

      // === MANUAL (o AUTO que cayó) → crear reservas pendientes en transacción
      const session = await mongoose.startSession();
      session.startTransaction();

      try {
        // � Generar UN groupId para todas las reservas de esta solicitud múltiple
        const reservationGroupId = new mongoose.Types.ObjectId();
        console.log(`👥 GroupId para reservas múltiples (manual): ${reservationGroupId}`);
                // Si venimos del catch de auto_if_available, autoErrorMessage estará definido
        const errorToSave = typeof autoErrorMessage !== 'undefined' ? autoErrorMessage : null;
                // 🔧 FIX: Parsear con formato explícito para interpretar como tiempo LOCAL
        let currentStart = moment.tz(startDate, 'YYYY-MM-DDTHH:mm:ss', timezone).toDate();
        const createdReservations = [];

        for (const serviceItem of services) {
          // Duración si no viene
          let duration = serviceItem.duration;
          if (!duration) {
            const serviceObj = await serviceModel
              .findById(serviceItem.serviceId)
              .session(session);
            if (!serviceObj) throw new Error("Servicio no encontrado");
            duration = serviceObj.duration;
          }

          const reservationData = {
            serviceId: serviceItem.serviceId,
            employeeId: serviceItem.employeeId || null,
            startDate: new Date(currentStart),
            customer: customer._id,
            customerDetails,
            organizationId,
            status: "pending",
            groupId: reservationGroupId,
            errorMessage: errorToSave,
            source: bookingSource,
            customFieldValues: bookingValues,
            ...(clientPackageId ? { clientPackageId } : {}),
          };

          const newReservation = await reservationService.createReservation(
            reservationData,
            session
          );
          createdReservations.push(newReservation);

          currentStart.setMinutes(
            currentStart.getMinutes() + Number(duration || 0)
          );
        }

        await session.commitTransaction();
        session.endSession();

        // Resolver nombres de servicios para el mensaje al cliente
        const pendingServiceNames = await Promise.all(
          services.map(async (s) => {
            try {
              const svc = await serviceModel.findById(s.serviceId).lean();
              return svc?.name || "Servicio";
            } catch { return "Servicio"; }
          })
        );

        await notifyClientPendingReservation(org, customerDetails, {
          startDate: moment.tz(startDate, "YYYY-MM-DDTHH:mm:ss", timezone).toDate(),
          serviceNames: pendingServiceNames,
          timezone,
        });

        await notifyNewBooking(org, customerDetails, {
          isAuto: false,
          multi: true,
        });

        // Reserva (pendiente) creada con éxito → marcar conversión del chatbot
        markChatConversion(chatSessionId, organizationId, bookingSource);

        return sendResponse(
          res,
          201,
          { policy, outcome: "pending", reservations: createdReservations },
          "Reservas múltiples creadas exitosamente"
        );
      } catch (error) {
        await session.abortTransaction();
        session.endSession();
        throw error;
      }
    } catch (error) {
      return sendResponse(
        res,
        500,
        null,
        `Error al crear reservas múltiples: ${error.message}`
      );
    }
  },

  // Obtener las reservas de una organización, paginadas y filtradas
  getReservationsByOrganization: async (req, res) => {
    const { organizationId } = req.params;
    const { page, limit, status, employeeId, serviceId, search, onlyFuture } = req.query;
    try {
      const result = await reservationService.getReservationsByOrganization(organizationId, {
        page,
        limit,
        status,
        employeeId,
        serviceId,
        search,
        onlyFuture: onlyFuture !== "false", // default true salvo que se pida explícitamente "false"
      });
      sendResponse(res, 200, result, "Reservas obtenidas exitosamente");
    } catch (error) {
      sendResponse(
        res,
        500,
        null,
        `Error al obtener las reservas: ${error.message}`
      );
    }
  },

  // Estadísticas globales de reservas de la organización (tarjetas de origen + alerta de huérfanas)
  getReservationStats: async (req, res) => {
    const { organizationId } = req.params;
    try {
      const stats = await reservationService.getReservationStats(organizationId);
      sendResponse(res, 200, stats, "Estadísticas obtenidas exitosamente");
    } catch (error) {
      sendResponse(
        res,
        500,
        null,
        `Error al obtener las estadísticas de reservas: ${error.message}`
      );
    }
  },

  // Actualizar una reserva
  updateReservation: async (req, res) => {
    const { id } = req.params;
    try {
      const updatedReservation = await reservationService.updateReservation(
        id,
        req.body
      );
      sendResponse(
        res,
        200,
        updatedReservation,
        "Reserva actualizada exitosamente"
      );
    } catch (error) {
      if (error.code === 'CONCURRENCY_LIMIT_REACHED') {
        return sendResponse(res, 409, {
          code: 'CONCURRENCY_LIMIT_REACHED',
          conflictingAppointments: error.conflictingAppointments || [],
        }, error.message);
      }
      sendResponse(
        res,
        500,
        null,
        `Error al actualizar la reserva: ${error.message}`
      );
    }
  },

  // POST /api/reservations/multi/preview — Preview de reservas recurrentes (público)
  previewRecurringReservations: async (req, res) => {
    const { services, startDate, recurrencePattern, organizationId } = req.body;

    if (!services || !Array.isArray(services) || services.length === 0) {
      return sendResponse(res, 400, null, "Debe enviar al menos un servicio.");
    }
    if (!startDate || !recurrencePattern || !organizationId) {
      return sendResponse(res, 400, null, "Datos incompletos para preview.");
    }
    if (recurrencePattern.type !== 'weekly') {
      return sendResponse(res, 400, null, "Solo se soporta recurrencia semanal.");
    }

    try {
      const org = await organizationService.getOrganizationById(organizationId);
      if (!org) return sendResponse(res, 404, null, "Organización no encontrada");

      const timezone = org.timezone || 'America/Bogota';

      // Calcular duración total de todos los servicios encadenados
      let totalDuration = 0;
      for (const item of services) {
        if (item.duration) {
          totalDuration += Number(item.duration);
        } else {
          const svc = await serviceModel.findById(item.serviceId);
          if (!svc) return sendResponse(res, 404, null, `Servicio ${item.serviceId} no encontrado`);
          totalDuration += Number(svc.duration || 0);
        }
      }

      // Determinar empleado principal para validación (el primero con empleado asignado)
      const primaryEmployeeId = services.find(s => s.employeeId)?.employeeId;
      if (!primaryEmployeeId) {
        return sendResponse(res, 400, null, "Se requiere al menos un empleado para el preview.");
      }

      // Generar ocurrencias
      const occurrenceDates = appointmentSeriesService.generateWeeklyOccurrences(
        startDate,
        recurrencePattern,
        timezone
      );

      // Validar cada ocurrencia
      const validations = await Promise.all(
        occurrenceDates.map(async ({ date, dayOfWeek }) => {
          const validation = await appointmentSeriesService.validateOccurrenceAvailability(
            date,
            totalDuration,
            primaryEmployeeId,
            organizationId,
            timezone
          );

          return {
            startDate: date.toISOString(),
            dayOfWeek,
            status: validation.status,
            reason: validation.reason,
          };
        })
      );

      const availableCount = validations.filter(v => v.status === 'available').length;

      return sendResponse(res, 200, {
        totalOccurrences: validations.length,
        availableCount,
        occurrences: validations,
      }, "Preview generado exitosamente");
    } catch (error) {
      return sendResponse(res, 500, null, `Error al generar preview: ${error.message}`);
    }
  },

  // Cancelar una reserva (soft: cambia status + cancela citas vinculadas)
  cancelReservation: async (req, res) => {
    const { id } = req.params;
    const notifyClient = req.body?.notifyClient === true;
    try {
      const result = await reservationService.cancelReservation(id, { notifyClient });
      sendResponse(res, 200, result, "Reserva cancelada exitosamente");
    } catch (error) {
      sendResponse(res, 500, null, `Error al cancelar la reserva: ${error.message}`);
    }
  },

  // Eliminar una reserva (hard delete: borra de la DB + opcionalmente elimina citas)
  deleteReservation: async (req, res) => {
    const { id } = req.params;
    const deleteAppointments = req.query.deleteAppointments === "true";
    try {
      const reservationData = await reservationService.getReservationById(id);
      const result = await reservationService.deleteReservation(id, { deleteAppointments });

      // 📋 Audit log
      if (reservationData) {
        const orgId = reservationData.organizationId?._id || reservationData.organizationId;
        await auditLogService.log({
          organizationId: orgId,
          action: deleteAppointments ? "delete_reservation_with_appointment" : "delete_reservation",
          entityType: "reservation",
          entityId: id,
          entitySnapshot: auditLogService.snapshotReservation(reservationData),
          performedById: req.user?._id || req.user?.id || null,
          performedByName: req.user?.name || req.user?.email || "Admin",
          performedByRole: req.user?.role || null,
          metadata: {
            deleteAppointments,
            deletedCount: result?.deletedCount,
            wasGroup: result?.wasGroup,
            groupId: result?.groupId,
            deletedAppointments: result?.deletedAppointments,
          },
        });
      }

      sendResponse(res, 200, result, "Reserva eliminada exitosamente");
    } catch (error) {
      sendResponse(res, 500, null, `Error al eliminar la reserva: ${error.message}`);
    }
  },
};

export default reservationController;