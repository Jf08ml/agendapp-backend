import mongoose from "mongoose";
import Employee from "../../models/employeeModel.js";
import Service from "../../models/serviceModel.js";
import { isPriceHidden } from "./services.js";
import { ONLINE_SELECTABLE_EMPLOYEE } from "../../utils/onlineBooking.js";

// Quita acentos, emojis y signos para comparar nombres de servicio de forma flexible
// ("Corte Tradicional" debe encontrar "✂️ Corte Tradicional ✨").
const normalizeForSearch = (str) =>
  String(str || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// Acepta el id exacto o el nombre del servicio. Antes solo aceptaba el id: si el
// modelo pasaba el nombre, la consulta fallaba y el modelo inventaba profesionales
// (casos reales sep-2026: "Jhon, Leider, Daniel" en Bastidas Barber; "Jessica,
// Laura, Valeria" en Cata Cruz Nails).
export async function resolveServiceId(value, organizationId) {
  if (!value) return null;
  if (mongoose.Types.ObjectId.isValid(value)) {
    const byId = await Service.findOne({ _id: value, organizationId }).select("_id").lean();
    if (byId) return byId._id;
  }
  const queryWords = normalizeForSearch(value).split(" ").filter(Boolean);
  if (queryWords.length === 0) return null;
  const services = await Service.find({ organizationId, isActive: true }).select("_id name").lean();
  const matches = services.filter((s) => {
    const normName = normalizeForSearch(s.name);
    return queryWords.every((w) => normName.includes(w));
  });
  if (matches.length === 0) return null;
  matches.sort((a, b) => a.name.length - b.name.length);
  return matches[0]._id;
}

export const getEmployeesForService = {
  name: "get_employees_for_service",
  description:
    "Obtiene los profesionales activos que pueden atender un servicio específico. Devuelve la ÚNICA lista válida de profesionales para ese servicio.",
  parameters: {
    serviceId: {
      type: "string",
      description: "Campo 'id' del servicio devuelto por get_services (si no lo tienes, el nombre exacto del servicio).",
      required: true,
    },
  },
  handler: async ({ serviceId }, { organizationId, organization }) => {
    const resolvedId = await resolveServiceId(serviceId, organizationId);
    if (!resolvedId) {
      // El modelo a veces copia mal los 24 caracteres del id (truncado o con un
      // dígito cambiado) y reintentaba el mismo id roto hasta 6 veces (Estudio Rosa
      // Jardín, MIMOS PARA TI, Diana Vargas — oct/nov-2026). Con el catálogo a la
      // vista puede reintentar con el nombre exacto.
      const catalog = await Service.find({ organizationId, isActive: true }).select("_id name").lean();
      return {
        success: false,
        error: `No se encontró el servicio "${serviceId}".`,
        availableServices: catalog.map((s) => ({ id: s._id, name: s.name })),
        _instruction:
          "Ese id no existe. Busca el servicio en 'availableServices' y vuelve a llamar get_employees_for_service pasando su NOMBRE exacto (no el id). NO inventes nombres de profesionales.",
      };
    }

    const employees = await Employee.find({
      organizationId,
      isActive: true,
      services: resolvedId,
      ...ONLINE_SELECTABLE_EMPLOYEE,
    })
      .select("_id names position")
      .lean();

    // Profesionales de respaldo (onlineBookingBackup): no se listan, pero el
    // sistema los asigna solo cuando los principales no tienen espacio ese día —
    // para eso la reserva tiene que ir sin profesional fijo.
    const hasBackup = !!(await Employee.exists({
      organizationId,
      isActive: true,
      services: resolvedId,
      onlineBookingEnabled: { $ne: false },
      onlineBookingBackup: true,
    }));

    if (employees.length === 0 && !hasBackup) {
      return {
        success: true,
        employees: [],
        _instruction:
          "Ningún profesional activo atiende este servicio, así que no se puede reservar en línea. NO inventes nombres. Díselo al cliente con amabilidad y ofrécele elegir otro servicio o el contacto del negocio (get_organization_info).",
      };
    }

    // Línea del servicio ya armada: el cliente que nombra un servicio debe ver
    // su duración y precio antes de las preguntas de agenda (el modelo tendía a
    // saltar directo a "¿con quién quieres?" sin decir cuánto cuesta).
    const service = await Service.findById(resolvedId).select("name duration price hidePrice").lean();
    const currency = (organization?.currency || "COP").toUpperCase();
    const serviceLine = service
      ? `*${service.name.trim()}* — ${service.duration} min — ${
          isPriceHidden(service, currency) ? "precio a confirmar con el negocio" : `$${Number(service.price).toLocaleString("es-CO")}`
        }`
      : null;

    return {
      success: true,
      serviceLine,
      // true: el negocio tiene profesionales de respaldo para este servicio y
      // asigna según disponibilidad. El prompt de reservas lo usa para no fijar
      // al único principal de la lista (Diana Vargas Studio, dic-2026: con la
      // política de auto-aprobación el bot fijaba a Daniela y nunca ofrecía los
      // horarios que cubre Diana).
      autoAssign: hasBackup,
      employees: employees.map((e) => ({
        id: e._id.toString(),
        name: e.names,
        position: e.position || "",
      })),
      _instruction:
        (hasBackup
          ? "autoAssign: el negocio asigna el profesional automáticamente según disponibilidad (hay profesionales de apoyo que no aparecen en esta lista). No le preguntes al cliente con quién quiere la cita ni le digas quién lo atenderá antes del resumen: llama get_available_dates, get_available_slots y prepare_reservation con employeeId null, aunque la lista tenga un solo nombre. Solo fija a alguien si el cliente lo pide por su nombre. Nunca inventes nombres de profesionales."
          : "Estos son los ÚNICOS profesionales que atienden este servicio. Nunca menciones otros nombres. Si el cliente pide a alguien que no está en esta lista, dile que esa persona no atiende este servicio y ofrécele los de la lista.") +
        (serviceLine
          ? ` Si todavía no le diste al cliente el precio de este servicio, empieza tu respuesta con esta línea tal cual: ${serviceLine}`
          : ""),
    };
  },
};
