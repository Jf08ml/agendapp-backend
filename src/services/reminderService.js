// services/reminderService.js (agenda-backend)
import { waBulkSend, waBulkOptIn } from "./waHttpService.js";
import appointmentModel from "../models/appointmentModel.js";
import organizationModel from "../models/organizationModel.js";
import WhatsappTemplate from "../models/whatsappTemplateModel.js";
import whatsappTemplates from "../utils/whatsappTemplates.js";
import { toWhatsappFormat } from "../utils/phoneUtils.js";
import whatsappService from "./sendWhatsappService.js";
import packageService from "./packageService.js";
import waQuotaService from "./waQuotaService.js";
import {
  getBogotaDayWindowUTC,
  getDayWindowUTC,
  sleep,
} from "../utils/timeAndPhones.js";

export const reminderService = {
  /**
   * Envía recordatorios de las citas de un día específico (no solo hoy)
   * agrupando por organización y por teléfono del cliente.
   *
   * @param {Object} params
   * @param {string} [params.orgId]           - Si se pasa, filtra por organización
   * @param {boolean} [params.dryRun=false]   - Si true, prepara pero no envía
   * @param {string|Date} [params.targetDate] - Fecha objetivo (ej: "2025-11-24" o ISO)
   */
  sendDailyRemindersViaCampaign: async ({
    orgId,
    dryRun = false,
    targetDate,
  } = {}) => {
    // 🔧 FIX: Si se pasa orgId, obtener la organización primero para usar su timezone
    let dayStartUTC, dayEndUTC;
    
    if (orgId) {
      const org = await organizationModel.findById(orgId);
      if (!org) {
        console.error(`[RemindersBulk] Organización ${orgId} no encontrada`);
        return { ok: false, created: 0, results: [] };
      }
      const timezone = org.timezone || "America/Bogota";
      ({ dayStartUTC, dayEndUTC } = getDayWindowUTC(targetDate, timezone));
    } else {
      // Si no se pasa orgId, usar ventana de Bogotá (compatibilidad)
      ({ dayStartUTC, dayEndUTC } = getBogotaDayWindowUTC(targetDate));
    }

    // 1) Traer citas de ese día aún no notificadas (solo activas: pending y confirmed)
    const appointments = await appointmentModel
      .find({
        ...(orgId ? { organizationId: orgId } : {}),
        startDate: { $gte: dayStartUTC, $lt: dayEndUTC },
        reminderSent: false,
        status: 'confirmed',
      })
      .populate("client service employee organizationId");


    if (!appointments.length) {
      console.log("[RemindersBulk] No hay citas en la fecha seleccionada sin recordatorio enviado.");
      return { ok: true, created: 0, results: [] };
    }

    console.log(`[RemindersBulk] Encontradas ${appointments.length} citas sin recordatorio enviado para la fecha seleccionada`);
    console.log(`[RemindersBulk] Citas encontradas:`, appointments.map(a => ({
      id: a._id,
      cliente: a.client?.name,
      telefono: a.client?.phoneNumber,
      servicio: a.service?.name,
      inicio: a.startDate,
      status: a.status,
      reminderSent: a.reminderSent
    })));

    // 2) Agrupar por organización
    const byOrg = new Map();
    for (const a of appointments) {
      const _orgId = a?.organizationId?._id?.toString();
      if (!_orgId) continue;
      if (!byOrg.has(_orgId)) byOrg.set(_orgId, []);
      byOrg.get(_orgId).push(a);
    }

    const results = [];

    // 3) Por cada organización, construir campañas con items unificados por teléfono
    for (let [_orgId, appts] of byOrg.entries()) {
      const org = appts[0]?.organizationId;
      const clientId = org?.clientIdWhatsapp;
      const isMeta = org?.waConnectionType === "meta";

      if (!clientId && !isMeta) {
        console.warn(`[${_orgId}] Sin clientIdWhatsapp ni Meta configurado, omito ${appts.length}.`);
        continue;
      }

      // 🔌 Sesión caída: el microservicio acepta el lote igual y los mensajes se
      // pierden, pero las citas quedaban marcadas como recordadas (ver sendDailyReminders).
      if (!dryRun && !isMeta && !(await whatsappService.isClientReady(clientId))) {
        console.warn(`[${_orgId}] WhatsApp desconectado, ${appts.length} recordatorio(s) sin enviar.`);
        if (orgId) {
          throw new Error(
            "WhatsApp está desconectado. Vuelve a vincularlo en Gestionar WhatsApp y envía los recordatorios de nuevo."
          );
        }
        continue;
      }

      // 🔧 FIX: Usar la timezone de la organización para los formatos de fecha
      const timezone = org?.timezone || "America/Bogota";

      // 📊 Tope mensual de citas con WhatsApp del plan (el envío manual también cuenta)
      const allowedIds = await waQuotaService.reserve(_orgId, appts, { timezone });
      if (allowedIds.size < appts.length) {
        console.log(`[${_orgId}] ${appts.length - allowedIds.size} cita(s) sin recordatorio por tope mensual de WhatsApp del plan`);
        appts = appts.filter((a) => allowedIds.has(String(a._id)));
        if (!appts.length) continue;
      }

      // Formatters con la timezone correcta de la organización
      const fmtHour = new Intl.DateTimeFormat("es-ES", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: (org?.timeFormat || '12h') !== '24h',
        timeZone: timezone,
      });
      const fmtDayIntl = new Intl.DateTimeFormat("es-ES", {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: timezone,
      });
      // Intl devuelve "martes, 20 de octubre"; el mensaje usa "martes 20 de octubre"
      const fmtDay = { format: (d) => fmtDayIntl.format(d).replace(",", "") };

      // 🔢 "Sesión N de M" para las citas cubiertas por paquete
      const sessionLabels = await packageService.getPackageSessionLabels(appts);

      // --- Unificar por teléfono ---
      const byPhone = new Map();
      let skippedNoPhone = 0;

      for (const a of appts) {
        // Usar phone_e164 (ya tiene código de país correcto) con fallback al phoneNumber
        const clientPhone = a?.client?.phone_e164 || a?.client?.phoneNumber;
        if (!clientPhone) {
          skippedNoPhone++;
          console.warn(`[${_orgId}] Cita ${a._id} sin teléfono válido. Cliente: ${a?.client?.name}, Tel: ${a?.client?.phoneNumber}`);
          continue;
        }

        // Baileys (WhatsApp Web) requiere el número SIN el símbolo + y con "1" para México
        const phone = toWhatsappFormat(clientPhone);

        const start = new Date(a.startDate);
        const end = a.endDate ? new Date(a.endDate) : null;

        const session = sessionLabels.get(String(a._id));
        const serviceName = (a?.service
          ? `${a.service.type || ""} - ${a.service.name || ""}`.trim()
          : "Servicio") + (session ? ` · Sesión ${session.number} de ${session.total}` : "");

        const timeLabel = end
          ? `${fmtHour.format(start)} – ${fmtHour.format(end)}`
          : `${fmtHour.format(start)}`;

        if (!byPhone.has(phone)) {
          byPhone.set(phone, {
            phone,
            namesSet: new Set(),
            services: [],
            firstStart: start,
            lastEnd: end || start,
            employees: new Set(),
            apptIds: new Set(),
            actionLink: null,
            recommendations: new Set(),
          });
        }

        const bucket = byPhone.get(phone);
        if (a?.client?.name) bucket.namesSet.add(a.client.name);
        bucket.services.push({ name: serviceName, time: timeLabel });
        // Agregar recomendaciones del servicio si existen
        if (a?.service?.recommendations) {
          bucket.recommendations.add(a.service.recommendations);
        }
        if (start < bucket.firstStart) bucket.firstStart = start;
        if ((end || start) > bucket.lastEnd) bucket.lastEnd = end || start;
        if (a?.employee?.names) bucket.employees.add(a.employee.names);
        bucket.apptIds.add(String(a._id));
        if (!bucket.actionLink && a?.cancellationLink) {
          bucket.actionLink = a.cancellationLink;
        }
      }

      console.log(`[${_orgId}] Procesadas ${appts.length} citas: ${byPhone.size} números válidos, ${skippedNoPhone} omitidas por teléfono inválido`);

      // 4) Construir items de campaña finales
      const items = [];
      const includedIds = [];

      for (const bucket of byPhone.values()) {
        if (!bucket.services.length) continue;

        // 🔧 Validar que el teléfono sea válido antes de continuar
        if (!bucket.phone || typeof bucket.phone !== 'string' || bucket.phone.trim() === '') {
          console.warn(`[${_orgId}] Bucket sin teléfono válido, omitiendo:`, [...bucket.namesSet].join(', '));
          continue;
        }

        bucket.names = [...bucket.namesSet].filter(Boolean).join(' y ') || 'Cliente';

        const servicesList = bucket.services
          .map((s, i) => `  ${i + 1}. ${s.name} (${s.time})`)
          .join("\n");

        const dateRange =
          bucket.firstStart.getTime() === bucket.lastEnd.getTime()
            ? `${fmtDay.format(bucket.firstStart)} ${fmtHour.format(
                bucket.firstStart
              )}`
            : `${fmtDay.format(bucket.firstStart)} ${fmtHour.format(
                bucket.firstStart
              )} – ${fmtHour.format(bucket.lastEnd)}`;

        const countNum = bucket.services.length;
        const isSingle = countNum === 1;

        // Construir bloque de recomendaciones si existen
        const recommendationsArr = Array.from(bucket.recommendations).filter(Boolean);
        const recommendationsBlock = recommendationsArr.length > 0
          ? `\n\n📝 *Recomendaciones:*\n${recommendationsArr.map(r => `• ${r}`).join('\n')}`
          : "";

        const vars = {
          names: bucket.names,
          date_range: dateRange,
          organization: org?.name || "",
          address: org?.address || "",
          services_list: servicesList,
          employee: Array.from(bucket.employees).join(", "),
          count: String(countNum),
          cita_pal: isSingle ? "cita" : "citas",
          agendada_pal: isSingle ? "agendada" : "agendadas",
          manage_block: bucket.actionLink
            ? `${bucket.actionLink.replace('source=confirmation', 'source=reminder')}\n\n`
            : "",
          recommendations: recommendationsBlock,
        };

        console.log(`[${_orgId}] 📋 Vars para ${bucket.names}:`, vars);
        
        // 🔧 FIX: Enviar vars igual que el cronjob, no message pre-renderizado
        items.push({ phone: bucket.phone, vars, apptIds: Array.from(bucket.apptIds) });
        includedIds.push(...Array.from(bucket.apptIds));
      }

      if (!items.length) {
        console.log(`[${_orgId}] No hay items válidos (teléfonos/vars). Total citas: ${appts.length}, Buckets procesados: ${byPhone.size}`);
        continue;
      }

      console.log(`[${_orgId}] Preparando ${items.length} mensajes para ${byPhone.size} números únicos`);

      // 5) Verificar si el envío de recordatorio está habilitado
      const templateDoc = await WhatsappTemplate.findOne({ organizationId: _orgId });
      const isReminderEnabled = templateDoc?.enabledTypes?.reminder !== false;
      if (!isReminderEnabled) {
        console.log(`[${_orgId}] Recordatorio deshabilitado para esta organización, omitiendo.`);
        continue;
      }

      // ── Meta: envío individual por template aprobado ─────────────────────────
      if (isMeta) {
        console.log(`[${_orgId}] Enviando recordatorios vía Meta template (${items.length} destinatarios)`);
        let metaSent = 0;
        // Solo se marcan las citas cuyo mensaje realmente salió: sendNotification
        // devuelve null (o lanza) cuando fallan la plantilla Meta y los fallbacks —
        // marcarlas igual dejaba el recordatorio perdido sin reintento posible.
        const sentIds = [];
        for (const item of items) {
          try {
            if (!dryRun) {
              const result = await whatsappService.sendNotification(_orgId, item.phone, 'reminder', item.vars, {
                externalRef: `reminder:${item.apptIds.join(",")}`,
              });
              if (!result || result.blocked) {
                console.warn(`[${_orgId}] Recordatorio Meta a ${item.phone} no enviado (sin plantilla/fallback disponible)`);
                continue;
              }
            }
            metaSent++;
            sentIds.push(...item.apptIds);
          } catch (err) {
            console.error(`[${_orgId}] Error enviando recordatorio Meta a ${item.phone}:`, err.message);
          } finally {
            await sleep(200);
          }
        }
        console.log(`[${_orgId}] Meta recordatorios enviados: ${metaSent}/${items.length}`);

        if (!dryRun && sentIds.length) {
          await appointmentModel.updateMany(
            { _id: { $in: sentIds } },
            { $set: { reminderSent: true } }
          ).catch((e) => console.warn(`[${_orgId}] Error marcando reminderSent:`, e?.message));
        }
        results.push({ orgId: _orgId, prepared: metaSent, title: `Meta recordatorios (${org?.name})` });
        continue;
      }

      // ── Baileys: envío en bulk ────────────────────────────────────────────────

      // 6) Obtener template personalizado (sin renderizar, con placeholders)
      const messageTpl = templateDoc?.reminder || whatsappTemplates.getDefaultTemplate('reminder');
      console.log(`[${_orgId}] 📤 Usando template:`, templateDoc?.reminder ? 'PERSONALIZADO' : 'POR DEFECTO');

      // 7) (opcional) Sincronizar opt-in
      try {
        await waBulkOptIn(items.map((it) => it.phone));
      } catch (e) {
        console.warn(`[${_orgId}] OptIn falló: ${e?.message || e}`);
      }

      // 8) Enviar campaña con vars y template (sin pre-renderizar)
      const targetDateForTitle = targetDate ? new Date(targetDate) : new Date();
      const titleDateStr = targetDateForTitle.toISOString().slice(0, 10);
      const title = `Recordatorios ${titleDateStr} (${org?.name || _orgId})`;

      const r = await waBulkSend({
        clientId,
        title,
        items,
        messageTpl,
        dryRun,
      });

      console.log(`[${_orgId}] Enviados ${r.prepared} mensajes (dryRun=${dryRun})`);
      results.push({ orgId: _orgId, bulkId: r.bulkId, prepared: r.prepared, title });

      // 9) Marcar como recordatorio enviado SOLO las citas incluidas
      try {
        if (includedIds.length) {
          await appointmentModel.updateMany(
            { _id: { $in: includedIds } },
            { $set: { reminderSent: true, reminderBulkId: r.bulkId } }
          );
        }
      } catch (e) {
        console.warn(`[${_orgId}] Error al marcar reminderSent: ${e?.message || e}`);
      }

      // 10) Pequeño respiro para no saturar
      await sleep(200);
    }

    return { ok: true, results };
  },
};
