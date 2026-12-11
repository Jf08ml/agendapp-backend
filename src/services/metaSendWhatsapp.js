/**
 * metaSendWhatsapp.js
 *
 * Handles sending WhatsApp notifications via Meta templates.
 * Mirrors the variable naming convention from MetaTemplateFormTab.tsx.
 *
 * Named variable mapping (Baileys data key → Meta template variable name):
 *   names           → nombre_cliente
 *   date/dateRange/date_range → fecha_cita
 *   organization    → nombre_negocio
 *   address         → direccion
 *   service         → servicio
 *   servicesList/services_list → lista_servicios
 *   employee        → profesional
 *   cancellationLink → enlace_cancelacion
 *   manage_block    → enlace_gestion
 *   appointments_list/appointmentsList → lista_citas
 *   reward          → premio
 *   currentCount    → cantidad_actual
 *   remaining       → faltantes
 *   nextReward      → proximo_premio
 *   cardUrl         → enlace_tarjeta
 *   bookingsUrl     → enlace_reservas
 *   count           → cantidad_citas
 *   cita_pal        → cita_o_citas
 *   agendada_pal    → agendada_o_agendadas
 *   recommendations → recomendaciones
 *   days            → dias
 *   originalService → servicio_original
 *   service (followUpReminder) → servicio_seguimiento
 *   reviewUrl       → enlace_resena (googleReviewRequest)
 *   previousDate    → fecha_anterior (reprogramación)
 */

import { listTemplates, sendTemplateMessage, getOrgPrefix } from "./metaTemplateService.js";
import WhatsappTemplate from "../models/whatsappTemplateModel.js";

// ── Template name mapping ────────────────────────────────────────────────────

const META_TEMPLATE_NAMES = {
  scheduleAppointment:       "confirmacion_cita",
  scheduleAppointmentBatch:  "confirmacion_cita",
  recurringAppointmentSeries:"citas_recurrentes",
  // 🔄 Aviso de reprogramación
  rescheduleAppointment:     "cita_reprogramada",
  rescheduleAppointmentSeries:"citas_reprogramadas",
  reminder:                  "recordatorio_cita",
  secondReminder:            "segundo_recordatorio",
  clientConfirmationAck:     "confirmacion_asistencia",
  clientCancellationAck:     "aviso_cancelacion",
  clientNoShowAck:           "aviso_no_asistencia",
  loyaltyServiceReward:      "premio_fidelidad",
  loyaltyReferralReward:     "premio_referidos",
  loyaltyServiceProgress:    "progreso_fidelidad",
  loyaltyReferralProgress:   "progreso_referidos",
  loyaltyCardLink:           "tarjeta_fidelidad",
  myBookingsLink:            "mis_reservas",
  statusReservationPending:  "reserva_pendiente",
  statusReservationApproved: "reserva_aprobada",
  statusReservationRejected: "reserva_no_disponible",
  // 📚 Módulo de Clases
  classEnrollmentConfirmed:  "clase_confirmada",
  classEnrollmentPending:    "clase_pendiente",
  classEnrollmentSeries:     "clases_inscritas",
  classEnrollmentCancelled:  "clase_cancelada",
  classReminder:             "recordatorio_clase",
  // 🎂 Cumpleaños
  birthdayGreeting:          "cumpleanos_cliente",
  // 🔁 Recordatorio de seguimiento entre servicios relacionados
  followUpReminder:          "recordatorio_seguimiento",
  // ⭐ Pedido de reseña en Google tras la cita
  googleReviewRequest:       "solicitud_resena",
  // 🛍️ Tienda pública
  paymentReceived:           "pago_recibido",
  // 🔔 Mensajes del sistema (avisos al admin)
  adminPaymentAlert:         "aviso_pago_admin",
  adminNewOrderAlert:        "aviso_pedido_admin",
};

// ── Variable order per template type ─────────────────────────────────────────
// Each array lists the Meta named variables IN THE ORDER they appear in the
// default template body (matching MetaTemplateFormTab.tsx defaults).
// Position n+1 in Meta ({{1}}, {{2}}...) maps to variableOrder[n].

const VARIABLE_ORDER = {
  confirmacion_cita: [
    "nombre_cliente", "fecha_cita", "nombre_negocio", "direccion",
    "lista_servicios", "profesional", "enlace_cancelacion",
  ],
  citas_recurrentes: [
    "nombre_cliente", "nombre_negocio", "direccion",
    "profesional", "lista_citas", "enlace_cancelacion",
  ],
  // 🔄 Aviso de reprogramación
  cita_reprogramada: [
    "nombre_cliente", "nombre_negocio", "fecha_anterior", "fecha_cita",
    "servicio", "profesional", "direccion", "enlace_cancelacion",
  ],
  citas_reprogramadas: [
    "nombre_cliente", "nombre_negocio", "direccion",
    "profesional", "lista_citas", "enlace_cancelacion",
  ],
  recordatorio_cita: [
    "nombre_cliente", "cantidad_citas", "cita_o_citas", "agendada_o_agendadas",
    "fecha_cita", "nombre_negocio", "direccion",
    "lista_servicios", "profesional", "recomendaciones", "enlace_gestion",
  ],
  segundo_recordatorio: [
    "nombre_cliente", "fecha_cita", "nombre_negocio", "direccion",
    "lista_servicios", "profesional", "recomendaciones", "enlace_gestion",
  ],
  confirmacion_asistencia: ["nombre_cliente", "lista_citas"],
  aviso_cancelacion:       ["nombre_cliente", "lista_citas"],
  aviso_no_asistencia:     ["nombre_cliente", "servicio", "fecha_cita", "nombre_negocio"],
  premio_fidelidad:        ["nombre_cliente", "nombre_negocio", "premio"],
  premio_referidos:        ["nombre_cliente", "nombre_negocio", "premio"],
  progreso_fidelidad:      ["nombre_cliente", "nombre_negocio", "cantidad_actual", "faltantes", "proximo_premio"],
  progreso_referidos:      ["nombre_cliente", "nombre_negocio", "cantidad_actual", "faltantes", "proximo_premio"],
  tarjeta_fidelidad:       ["nombre_cliente", "nombre_negocio", "enlace_tarjeta"],
  mis_reservas:            ["nombre_cliente", "nombre_negocio", "enlace_reservas"],
  // Mismo orden que el cuerpo por defecto de MetaTemplateFormTab.tsx
  reserva_pendiente:       ["nombre_cliente", "nombre_negocio", "fecha_cita", "lista_servicios"],
  reserva_aprobada:        ["nombre_cliente","fecha_cita", "nombre_negocio", "direccion", "servicio", "enlace_cancelacion"],
  reserva_no_disponible:   ["nombre_cliente", "fecha_cita", "nombre_negocio"],
  // 📚 Módulo de Clases
  clase_confirmada:        ["nombre_cliente", "nombre_clase", "fecha_clase", "hora_inicio", "hora_fin", "nombre_negocio", "direccion", "precio", "enlace_cancelacion"],
  clase_pendiente:         ["nombre_cliente", "nombre_clase", "fecha_clase", "hora_inicio", "hora_fin", "nombre_negocio", "precio"],
  clases_inscritas:        ["nombre_cliente", "estado_inscripcion", "nombre_clase", "nombre_negocio", "direccion", "lista_sesiones", "precio", "enlace_cancelacion"],
  clase_cancelada:         ["nombre_cliente", "nombre_clase", "fecha_clase", "hora_inicio", "hora_fin", "nombre_negocio"],
  recordatorio_clase:      ["nombre_cliente", "nombre_clase", "fecha_clase", "hora_inicio", "hora_fin", "nombre_negocio", "direccion"],
  // 🎂 Cumpleaños
  cumpleanos_cliente:      ["nombre_cliente", "nombre_negocio", "beneficio"],
  // 🔁 Recordatorio de seguimiento entre servicios relacionados
  recordatorio_seguimiento: ["nombre_cliente", "dias", "servicio_original", "nombre_negocio", "servicio_seguimiento"],
  // ⭐ Pedido de reseña en Google tras la cita
  solicitud_resena:        ["nombre_cliente", "nombre_negocio", "enlace_resena"],
  // 🛍️ Tienda pública
  pago_recibido:           ["nombre_cliente", "nombre_negocio", "monto", "detalle_pedido"],
  // 🔔 Mensajes del sistema (avisos al admin)
  aviso_pago_admin:        ["tipo", "monto", "detalle", "estado"],
  aviso_pedido_admin:      ["cliente", "pedido", "entrega", "pago"],
};

// ── Data key → Meta variable name ────────────────────────────────────────────

function buildMetaVarMap(data) {
  return {
    nombre_cliente:       data.names             ?? "",
    fecha_cita:           data.date ?? data.dateRange ?? data.date_range ?? "",
    fecha_anterior:       data.previousDate       ?? "",
    nombre_negocio:       data.organization       ?? "",
    direccion:            data.address            ?? "",
    servicio:             data.service            ?? "",
    lista_servicios:      data.servicesList ?? data.services_list ?? "",
    profesional:          data.employee           || "Nuestro equipo",
    enlace_cancelacion:   data.cancellationLink   ?? "",
    enlace_gestion:       data.manage_block       ?? "",
    lista_citas:          data.appointments_list ?? data.appointmentsList ?? "",
    premio:               data.reward             ?? "",
    cantidad_actual:      String(data.currentCount ?? ""),
    faltantes:            String(data.remaining    ?? ""),
    proximo_premio:       data.nextReward          ?? "",
    enlace_tarjeta:       data.cardUrl             ?? "",
    enlace_reservas:      data.bookingsUrl         ?? "",
    cantidad_citas:       String(data.count       ?? ""),
    cita_o_citas:         data.cita_pal           ?? "",
    agendada_o_agendadas: data.agendada_pal       ?? "",
    recomendaciones:      data.recommendations    ?? "",
    // 📚 Módulo de Clases
    nombre_clase:         data.className          ?? "",
    fecha_clase:          data.date               ?? "",
    hora_inicio:          data.startTime          ?? "",
    hora_fin:             data.endTime            ?? "",
    precio:               data.price              ?? "",
    estado_inscripcion:   data.statusMessage      ?? "",
    lista_sesiones:       data.sessionsList       ?? "",
    beneficio:            data.beneficio          ?? "",
    // 🔁 Recordatorio de seguimiento entre servicios relacionados
    dias:                 String(data.days        ?? ""),
    servicio_original:    data.originalService    ?? "",
    servicio_seguimiento: data.service            ?? "",
    // ⭐ Pedido de reseña en Google
    enlace_resena:        data.reviewUrl          ?? "",
    // 🛍️ Tienda pública
    monto:                data.monto              ?? "",
    detalle_pedido:       data.detalle            ?? "",
    // 🔔 Mensajes del sistema (avisos al admin)
    tipo:                 data.tipo               ?? "",
    detalle:              data.detalle            ?? "",
    estado:               data.estado             ?? "",
    cliente:              data.cliente            ?? "",
    pedido:               data.pedido             ?? "",
    entrega:              data.entrega            ?? "",
    pago:                 data.pago               ?? "",
    // enlace_cancelacion ya existe arriba; añadimos fallback al cancelLink de clases
    ...(data.cancelLink ? { enlace_cancelacion: data.cancellationLink ?? data.cancelLink } : {}),
  };
}

// ── Template status cache (5-min TTL per org) ────────────────────────────────

const templateCache = new Map(); // orgId → { templates: [], fetchedAt: ms }
const CACHE_TTL_MS = 5 * 60 * 1000;

async function getApprovedTemplateList(org) {
  const key = org._id.toString();
  const cached = templateCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.templates;
  }
  const templates = await listTemplates(org);
  templateCache.set(key, { templates, fetchedAt: Date.now() });
  return templates;
}

export function invalidateTemplateCache(orgId) {
  templateCache.delete(orgId.toString());
}

// ── Component builder ────────────────────────────────────────────────────────

/**
 * Meta rechaza (#132018) parámetros con saltos de línea, tabs o más de 4
 * espacios seguidos — y rechaza el mensaje COMPLETO, no solo el parámetro.
 * Los vars se construyen para Baileys (texto libre multilínea: manage_block
 * termina en "\n\n", services_list es una lista con "\n" si hay 2+ servicios,
 * recommendations es un bloque multilínea), así que se aplanan a una línea.
 * Meta exige además que no quede vacío (#131008) → espacio como mínimo.
 */
function toMetaParamText(value) {
  const text = String(value ?? "")
    .trim()
    .replace(/\s*[\r\n\t]+\s*/g, " · ")
    .replace(/ {2,}/g, " ");
  return text || " ";
}

function buildComponents(metaTemplateName, data, customOrder) {
  // customOrder: orden real de variables que el admin guardó al personalizar
  // su plantilla (ver metaTemplateController.handleCreateTemplate) — tiene
  // prioridad sobre el default de fábrica, que solo aplica si la org nunca
  // personalizó esta plantilla en particular.
  const order = customOrder?.length ? customOrder : VARIABLE_ORDER[metaTemplateName];
  if (!order || order.length === 0) return [];

  const varMap = buildMetaVarMap(data);
  const parameters = order.map((varName) => ({
    type: "text",
    text: toMetaParamText(varMap[varName]),
  }));

  return [{ type: "body", parameters }];
}

// ── Main export ──────────────────────────────────────────────────────────────

/**
 * Sends a WhatsApp notification via an approved Meta template.
 * Returns null only when the template type has no Meta template mapped.
 * Throws (with a readable reason in err.message) when the template is missing,
 * not APPROVED, or Meta rejects the send — the caller decides on fallbacks and
 * records the reason on the appointment instead of marking it as sent.
 * err.recipientIssue = true when the problem is the recipient (no WhatsApp):
 * no other channel will deliver either.
 *
 * Template names are stored in Meta with an org-specific prefix (e.g. "abcd1234_confirmacion_cita").
 * listTemplates() returns them WITHOUT prefix (stripped), so we match by the base name.
 * sendTemplateMessage() receives the base name and adds the prefix internally.
 *
 * @param {Object} org          - Organization document (must have metaPhoneNumberId)
 * @param {string} phone        - Phone in E.164 format
 * @param {string} templateType - Internal template type (e.g. "scheduleAppointmentBatch")
 * @param {Object} data         - Variable data (same keys used for Baileys rendering)
 * @param {string} [language]   - BCP-47 language code, default "es"
 * @param {Object} [opts]
 * @param {string} [opts.externalRef] - correlación para el tracking de entrega (biz_opaque_callback_data)
 * @returns {Promise<Object|null>}
 */
export async function sendMetaTemplateNotification(org, phone, templateType, data, language = "es", opts = {}) {
  const metaName = META_TEMPLATE_NAMES[templateType];
  if (!metaName) {
    console.warn(`[metaSendWA] No Meta template name configured for type: ${templateType}`);
    return null;
  }

  let templates;
  try {
    templates = await getApprovedTemplateList(org);
  } catch (err) {
    console.error(`[metaSendWA] Could not fetch template list for org ${org._id}:`, err.response?.data || err.message);
    throw metaSendError(err, "No se pudieron consultar las plantillas en Meta");
  }

  // listTemplates returns names WITHOUT prefix — match by base name
  const template =
    templates.find((t) => t.name === metaName && t.language === language) ||
    templates.find((t) => t.name === metaName && t.language.startsWith(language.split("_")[0])) ||
    templates.find((t) => t.name === metaName);

  if (!template) {
    console.warn(`[metaSendWA] Template "${metaName}" not found for org ${org._id} (prefix: ${getOrgPrefix(org)})`);
    throw new Error(`La plantilla "${metaName}" no existe en Meta`);
  }

  if (template.status !== "APPROVED") {
    console.warn(`[metaSendWA] Template "${metaName}" is not approved (status: ${template.status}) for org ${org._id}`);
    throw new Error(`La plantilla "${metaName}" no está aprobada en Meta (estado: ${template.status})`);
  }

  // Si la org personalizó esta plantilla, usar el orden de variables que
  // realmente guardó al enviarla a revisión (ver metaTemplateController.js) —
  // el default de fábrica (VARIABLE_ORDER) solo aplica sin personalización.
  // Se busca por metaName (nombre real en Meta), no por templateType: más de
  // un templateType puede compartir el mismo nombre de plantilla (ej.
  // scheduleAppointment y scheduleAppointmentBatch comparten "confirmacion_cita").
  let customOrder;
  try {
    const templateDoc = await WhatsappTemplate.findOne({ organizationId: org._id })
      .select("metaTemplateDrafts")
      .lean();
    customOrder = templateDoc?.metaTemplateDrafts?.[metaName]?.bodyVariableOrder;
  } catch (err) {
    console.warn(`[metaSendWA] No se pudo leer el borrador guardado para org ${org._id}:`, err.message);
  }

  const components = buildComponents(metaName, data, customOrder);
  const lang = template.language || language;

  try {
    // sendTemplateMessage adds the org prefix to metaName internally
    return await sendTemplateMessage(org, phone, metaName, lang, components, opts.externalRef);
  } catch (err) {
    const metaCode = err.response?.data?.error?.code;
    // 133010 = número no tiene WhatsApp — esperado, no es un error crítico
    if (metaCode === 133010) {
      console.warn(`[metaSendWA] ${phone} no tiene WhatsApp (133010) — omitiendo notificación`);
    } else {
      console.error(`[metaSendWA] Error sending template "${metaName}" to ${phone}:`, err.response?.data || err.message);
    }
    throw metaSendError(err);
  }
}

// Errores de envío de Meta con causa accionable → mensaje legible en español
// (se guarda en Appointment.waConfirmationError y se ve al diagnosticar).
const META_SEND_ERROR_MESSAGES = {
  131042: "Meta bloqueó el envío: hay un problema con el método de pago de la cuenta de WhatsApp Business",
  133010: "El número del cliente no tiene WhatsApp",
  131026: "Meta no pudo entregar el mensaje a ese número",
  131047: "Fuera de la ventana de 24 h de Meta (solo se pueden enviar plantillas)",
  132001: "La plantilla no existe en Meta para ese idioma",
};
const RECIPIENT_ERROR_CODES = new Set([133010, 131026]);

function metaSendError(err, fallbackText = "Error enviando por Meta") {
  const metaErr = err.response?.data?.error;
  const code = metaErr?.code;
  const text = META_SEND_ERROR_MESSAGES[code] || metaErr?.error_data?.details || metaErr?.message || err.message || fallbackText;
  const e = new Error(code ? `${text} (Meta ${code})` : text);
  e.metaCode = code;
  e.recipientIssue = RECIPIENT_ERROR_CODES.has(code);
  return e;
}
