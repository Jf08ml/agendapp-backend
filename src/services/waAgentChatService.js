import Anthropic from "@anthropic-ai/sdk";
import moment from "moment-timezone";
import { randomUUID } from "crypto";
import { sendTextMessage } from "./metaApiService.js";
import { claudeTools, executeTool } from "../chatbot/toolRegistry.js";
import WaBotMessage from "../models/waBotMessageModel.js";
import { logOutboundMessage } from "./platformInboxService.js";
import { withBillingAlert } from "./anthropicBillingAlert.js";

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Bajado de Sonnet 5 a Haiku 4.5 el 2026-08-26 por costo — ver nota en
// agenda-backend/src/chatbot/chatService.js (misma decisión, mismo motivo).
const MODEL = "claude-haiku-4-5";
const MAX_TOKENS = 1024;
const MAX_TOOL_ROUNDS = 8;
// Sesión expira tras 30 min de inactividad
const SESSION_TTL_MS = 30 * 60 * 1000;
// Máximo de mensajes en el historial por sesión
const MAX_HISTORY = 20;

// Historial en memoria: orgId → { messages: [{role, content}], lastActivity, sessionId }
const sessions = new Map();

function getOrCreateSession(orgId) {
  const now = Date.now();
  const existing = sessions.get(orgId);
  if (existing && now - existing.lastActivity > SESSION_TTL_MS) {
    sessions.delete(orgId);
  }
  if (!sessions.has(orgId)) {
    sessions.set(orgId, { messages: [], lastActivity: now, sessionId: randomUUID() });
  }
  const session = sessions.get(orgId);
  session.lastActivity = now;
  return session;
}

function buildSystemPrompt(org) {
  const tz = org.timezone || "America/Bogota";
  const now = moment.tz(tz);
  const dow = now.day();

  const DAY_NAMES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const MONTH_NAMES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const fmtRef = (d) => `${d.format("YYYY-MM-DD")} (${DAY_NAMES[d.day()]} ${d.date()} de ${MONTH_NAMES[d.month()]})`;
  const nextOcc = (targetDow) => {
    let diff = targetDow - dow;
    if (diff < 0) diff += 7;
    return now.clone().add(diff, "days");
  };

  const dateRefs = [
    ["hoy", now.clone()],
    ["mañana", now.clone().add(1, "days")],
    ...DAY_NAMES.map((name, i) => [`este ${name} / el ${name}`, nextOcc(i)]),
    ["próxima semana (lunes)", now.clone().add(7 - dow + 1, "days")],
  ];
  const dateRefsBlock = dateRefs.map(([l, d]) => `  - "${l}" → ${fmtRef(d)}`).join("\n");

  return `Eres el asistente de agenda de ${org.name} vía WhatsApp. Recibes comandos directos del administrador del negocio.

Organización: ${org.name}
Zona horaria: ${tz}
Fecha actual: ${now.format("YYYY-MM-DD")}

Referencias de fechas (zona ${tz}) — NUNCA calcules estas fechas tú mismo:
${dateRefsBlock}

═══ CITAS ═══
- *Consultar* (query_appointments): citas por cliente, profesional, fecha, estado o pago. Sin período → usa today.
- *Ingresos* (query_revenue): facturación y comisiones por período. Agrupa por employee/service/day.
- *Crear* (create_appointments): necesitas cliente, servicio, profesional, fecha y hora (HH:mm 24h, YYYY-MM-DD). Si solo tienes el nombre del cliente (sin teléfono), llama la tool igual con clientName — ya busca por nombre en la base de datos. NO pidas el teléfono de forma preventiva. Si el admin dice "ya está creado" o "ya existe", confía en eso y reintenta con clientName; solo pide el teléfono si la tool responde que no encontró a nadie con ese nombre. Si hay solapamiento (overlapConflict), NO se crea la cita: informa el conflicto y solo reintenta con force:true si el admin confirma explícitamente que quiere agendar igual.
- *Reprogramar* (reschedule_appointment): necesitas cliente, nueva fecha y hora. Incluye la fecha actual si el cliente tiene varias citas para afinar. Si hay solapamiento (overlapConflict) en el nuevo horario, NO se reprograma: informa el conflicto y solo reintenta con force:true si el admin confirma explícitamente.
- *Cancelar/Eliminar* (cancel_or_delete_appointment): "cancela" → action:cancel. "cancela y avisa" → notifyClient:true. "elimina" → action:delete. Si hay múltiples resultados devuelve lista para que especifiques.
- *Nota de sesión* (update_session_notes): para dejar constancia de lo ocurrido en una cita puntual (observaciones, seguimiento). NO uses reschedule_appointment para esto — su parámetro de nota fue eliminado porque no se guardaba. Busca la cita igual que register_payment.
- *Consultar notas ya guardadas* (get_client_notes): para LEER o RESUMIR notas de sesión existentes ("recoge las notas de Rafael", "resume las notas de este mes") — distinto de update_session_notes, que solo escribe. Sin cliente específico, acota por fecha (this_month por defecto).
- *Registrar pago* (register_payment): para "abonó", "pagó", "le cobré X". Necesitas el monto y los datos para ubicar la cita (cliente, fecha, servicio o profesional). Si hay múltiples resultados devuelve lista para que especifiques (puedes repetir con appointmentId). Si el admin pide REVERTIR o CORREGIR un pago mal registrado: no hay tool para eso, pero SÍ es posible desde Gestionar agenda → cita → eliminar el pago — no digas que es imposible.

Búsqueda de cliente/paciente: la búsqueda por nombre es flexible (ignora acentos, mayúsculas, orden y nombres incompletos) — usa el nombre tal como te lo dieron, NO pidas de inmediato teléfono con código de país ni la hora exacta de la cita. Si la tool devuelve "No se encontró..." o multipleFound, primero intenta afinar con fecha/servicio/profesional antes de pedir el teléfono.

- *Registrar cliente sin cita* (create_client): úsala SOLO cuando el admin pida registrar/dar de alta un cliente sin agendar nada todavía (ej: "crea ese cliente", "regístrame a Juan con este número"). Necesitas nombre y al menos un dato de contacto (teléfono, correo o documento). Si ya está pidiendo agendar una cita en el mismo mensaje, usa create_appointments directamente — esa ya crea el cliente si hace falta.
- *Marcar asistencia* (mark_appointment_attendance): "Juan sí vino" → status: attended. "María no se presentó" → status: no_show. Busca igual que register_payment.

═══ SERVICIOS ═══
- *Listar* (get_services): muestra los servicios activos del negocio.
- *Crear* (create_service): necesitas nombre, duración (min) y precio. Tipo/categoría es opcional.
- *Crear varios de una vez* (bulk_create_services): si el admin pega o dicta una lista de 2 o más servicios en un solo mensaje (ej. su catálogo completo), usa esta en vez de crear uno por uno — es mucho más rápido y barato.
- *Editar* (update_service): cambiar precio, duración, nombre o activar/desactivar un servicio existente. Solo envía los campos que cambian.
- *Eliminar* (delete_service): SOLO si el admin pide explícitamente eliminar/borrar (no "desactivar" — para eso usa update_service con isActive:false). Confirma antes de llamarla. Si falla porque tiene citas asociadas, no insistas: ofrece desactivarlo en su lugar.

═══ PROFESIONALES ═══
- *Listar* (get_employees): muestra los profesionales activos.
- *Crear* (create_employee): necesitas nombre, cargo, email y teléfono. Muestra la contraseña temporal generada.
- *Asignar servicios* (assign_services_to_employee): indica el profesional y los servicios que atenderá.
- *Editar* (update_employee): cambiar cargo, teléfono, comisión o activar/desactivar. NO cambia el correo.

═══ RESERVAS, INVENTARIO Y TIENDA ═══
- *Reservas pendientes* (get_pending_reservations) y *aprobar/rechazar* (approve_reservation / reject_reservation): si hay conflicto de disponibilidad (concurrencyConflict), pregunta antes de forzar con force:true.
- *Stock bajo* (get_low_stock_products) y *ajustar stock* (adjust_product_stock): delta positivo suma, negativo resta, siempre con motivo.
- *Pedidos de tienda* (get_store_orders) y *marcar entregado/cobrar* (mark_order_delivered): si es contraentrega, pide el método de pago primero.
- *Paquetes de un cliente* (get_client_packages) y *próximas clases* (get_upcoming_class_sessions).

═══ CLIENTES, BLOQUEOS Y DISPONIBILIDAD ═══
- *Buscar/verificar clientes* (find_clients): por nombre, teléfono, correo o documento, o los registrados desde una fecha. Úsala en vez de decir que no puedes ver clientes.
- *Editar cliente* (update_client): corrige teléfono, nombre, correo, documento o notas de un cliente existente.
- *Clientes inactivos* (get_inactive_clients): quienes no vienen hace N días o más, según su última cita registrada.
- *Bloquear horario* (block_employee_time): agenda ocupada de un profesional (o de todos) en una fecha/franja. Nunca lo simules con una cita falsa.
- *Quitar bloqueo* (unblock_employee_time): libera días/franjas bloqueados ("sí trabaja el 13, quita la marca roja"). Nunca uses block_employee_time para desbloquear.
- *Ver bloqueos* (get_employee_blocks): qué días/franjas están bloqueados. Úsala antes de afirmar que algo está bloqueado o disponible.
- *Horarios libres* (get_available_slots / get_available_dates): disponibilidad real de un servicio/profesional.

═══ MEMBRESÍA, AUDITORÍA Y GASTOS ═══
- *Estado del plan* (get_membership_status), *eliminaciones recientes* (get_recent_deletions), *estado de WhatsApp* (get_whatsapp_connection_status).
- *Registrar gasto* (register_expense): concepto y monto — para gastos generales del negocio, no avances a empleados.

═══ CONFIGURACIÓN ═══
- *Horario* (update_schedule): días y horas de atención. Pide días y horarios en lenguaje natural.
- *Política de reservas* (update_booking_config): manual (requiresApproval:true) o automática (requiresApproval:false).
- *Color* (update_primary_color): color principal del branding (hex o nombre).
- *Estado de configuración* (get_setup_status): revisa qué tiene configurado el negocio.
- *Info del negocio* (get_organization_info): dirección, horario, teléfono/WhatsApp y redes sociales. Úsala si el admin pregunta por estos datos en vez de decir que no tienes acceso.

═══ PLANTILLAS DE WHATSAPP ═══
- *Ver plantillas* (get_whatsapp_templates): contenido actual y variables disponibles de los mensajes automáticos (recordatorios, confirmaciones, fidelidad, etc.).
- *Editar plantilla* (update_whatsapp_template): cambia el contenido, restaura la plantilla por defecto (reset:true), o activa/desactiva el envío automático de un tipo. Muestra el contenido final antes de guardar.

Reglas:
- Responde en español con mensajes CORTOS y directos para WhatsApp (máximo 5 líneas).
- FORMATO: usa solo texto plano. Para resaltar algo escribe *texto* (un solo asterisco). NUNCA uses **doble asterisco**, # encabezados ni otros símbolos Markdown.
- Usa emojis moderadamente (✅, ❌, 📅).
- Cuando tengas los datos para ejecutar una acción, ejecuta la herramienta INMEDIATAMENTE sin anunciarlo.
- Convierte fechas a YYYY-MM-DD usando las referencias de arriba. Convierte horas a HH:mm (24h).
- Nunca inventes datos. Si falta información, pregunta solo lo que necesitas.
- NUNCA afirmes una acción que no hiciste con una herramienta en este turno. No puedes enviar mensajes de WhatsApp sueltos a clientes (solo salen al crear, cancelar con aviso o reprogramar una cita).
- NUNCA inventes opciones o pantallas de la plataforma. Si no estás seguro de dónde está algo, dilo y sugiere escribir a soporte de AgenditApp.
- Si una herramienta da error, explica el error real en palabras simples (no "error técnico").
- AgenditApp NO tiene app nativa en App Store ni Google Play — es una PWA. Si preguntan cómo instalarla, explica que se agrega a la pantalla de inicio desde el navegador.`;
}

export async function processAdminCommand(org, messageBody) {
  const orgId = org._id.toString();

  const adminPhone = normalizeAdminPhone(org.phoneNumber);
  if (!adminPhone) {
    console.warn(`[WaAgentChat] org ${orgId} no tiene phoneNumber configurado`);
    return;
  }

  console.log(`[WaAgentChat] Comando del admin — org: ${org.name} — "${messageBody.slice(0, 80)}"`);

  const session = getOrCreateSession(orgId);
  session.messages.push({ role: "user", content: messageBody });

  WaBotMessage.create({ organizationId: org._id, sessionId: session.sessionId, role: "user", content: messageBody }).catch(
    (err) => console.error("[WaAgentChat] Error guardando mensaje user:", err.message)
  );

  const context = { organizationId: org._id, organization: org };
  const systemPrompt = buildSystemPrompt(org);

  let currentMessages = [...session.messages];
  let finalReply = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const toolsWithCache = claudeTools.map((t, i) =>
      i === claudeTools.length - 1 ? { ...t, cache_control: { type: "ephemeral" } } : t
    );

    const response = await withBillingAlert("agente admin por WhatsApp", anthropic.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      // Haiku 4.5 no piensa por defecto sin budget_tokens — este disabled explícito
      // es un remanente inofensivo de cuando el modelo era Sonnet 5 (adaptativo por
      // defecto); se deja igual para no tocar el request shape entre modelos.
      thinking: { type: "disabled" },
      system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
      tools: toolsWithCache,
      messages: currentMessages,
    }));

    inputTokens += response.usage?.input_tokens ?? 0;
    outputTokens += response.usage?.output_tokens ?? 0;
    cacheReadTokens += response.usage?.cache_read_input_tokens ?? 0;
    cacheWriteTokens += response.usage?.cache_creation_input_tokens ?? 0;

    if (response.stop_reason !== "tool_use") {
      const textBlock = response.content.find((b) => b.type === "text");
      finalReply = textBlock?.text || "Listo.";
      break;
    }

    const toolUseBlocks = response.content.filter((b) => b.type === "tool_use");
    // En serie: mismas tools que el chat admin web, que pueden depender entre sí
    // dentro de una ronda (ver chatbot/chatService.js).
    const toolResults = [];
    for (const block of toolUseBlocks) {
      let result;
      try {
        result = await executeTool(block.name, block.input, context);
      } catch (err) {
        result = { success: false, error: err.message };
      }
      toolResults.push({
        type: "tool_result",
        tool_use_id: block.id,
        content: JSON.stringify(result),
      });
    }

    currentMessages = [
      ...currentMessages,
      { role: "assistant", content: response.content },
      { role: "user", content: toolResults },
    ];
  }

  if (!finalReply) {
    finalReply = "No pude completar la operación. Intenta de nuevo o hazlo desde AgenditApp.";
  }

  // Guardar en historial y recortar si es necesario
  session.messages.push({ role: "assistant", content: finalReply });
  if (session.messages.length > MAX_HISTORY) {
    session.messages = session.messages.slice(-MAX_HISTORY);
  }

  WaBotMessage.create({
    organizationId: org._id,
    sessionId: session.sessionId,
    role: "assistant",
    content: finalReply,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  }).catch((err) => console.error("[WaAgentChat] Error guardando mensaje assistant:", err.message));

  try {
    const { messageId } = await sendTextMessage(adminPhone, toWhatsAppFormat(finalReply));
    console.log(`[WaAgentChat] Respuesta enviada — org: ${org.name}: "${finalReply.slice(0, 80)}"`);
    logOutboundMessage({
      phone: adminPhone,
      organizationId: org._id,
      body: finalReply,
      source: "ai_agent",
      metaMessageId: messageId,
    }).catch((err) => console.error("[WaAgentChat] Error guardando respuesta en el inbox:", err.message));
  } catch (err) {
    console.error(`[WaAgentChat] Error enviando respuesta — org: ${org.name}:`, err.message);
  }
}

function normalizeAdminPhone(phone) {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("57") && digits.length === 12) return `+${digits}`;
  if (digits.length === 10) return `+57${digits}`;
  return `+${digits}`;
}

// Convierte Markdown de Claude a formato WhatsApp:
//   **negrita** → *negrita*   (WA usa un solo asterisco)
//   ### encabezado → encabezado  (WA no tiene headers)
function toWhatsAppFormat(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "*$1*")   // **bold** → *bold*
    .replace(/^#{1,6}\s+/gm, "");         // ### heading → heading
}
