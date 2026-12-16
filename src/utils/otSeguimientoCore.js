/**
 * Lógica pura del seguimiento y la calidad de OTs (sin Firebase), compartida
 * por «Mis OTs», el reporte de calidad y las pruebas unitarias.
 */

export const OT_ESTADOS = ["Solicitada", "En proceso", "En revisión", "Finalizada"];
export const COMENTARIO_MAX = 500;

/** Date | null desde Timestamp / Date / ISO / millis. */
export function aFecha(v) {
  if (!v) return null;
  if (typeof v?.toDate === "function") return v.toDate();
  if (v instanceof Date) return v;
  if (typeof v === "number") return new Date(v);
  if (typeof v === "string") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof v?.seconds === "number") return new Date(v.seconds * 1000);
  return null;
}

export function normalizarOt(id, data = {}) {
  const historial = (Array.isArray(data.estadoHistorial) ? data.estadoHistorial : [])
    .map((h) => ({ ...h, at: aFecha(h?.at) }))
    .filter((h) => h.estado)
    .sort((a, b) => (a.at?.getTime() || 0) - (b.at?.getTime() || 0));
  const tecnicos = Array.isArray(data.responsablesNombres) && data.responsablesNombres.filter(Boolean).length
    ? data.responsablesNombres.filter(Boolean)
    : data.responsableNombre
      ? [data.responsableNombre]
      : [];
  return {
    id,
    nro: data.NroSolicitud != null ? String(data.NroSolicitud) : "",
    nombre: data.nombreOT || "",
    descripcion: data.descripcionOT || "",
    lugar: data.lugarProblema || data.lugarProblemaBase || "",
    tipo: data.tipoProblema || data.tipoProblemaBase || "",
    departamento: data.departamento || data.departamentoBase || "",
    estado: data.OTState || "Solicitada",
    prioridad: data.prioridadOT || "",
    notas: data.notas || "",
    tiempoRespuesta: data.tiempoRespuesta || "",
    tecnicos,
    solicitante: data.solicitanteNombre || data.createdByName || "",
    createdBy: data.createdBy || null,
    creadaAt: aFecha(data.createdAt) || aFecha(data.fecha),
    actualizadaAt: aFecha(data.updatedAt),
    finalizadaAt: aFecha(data.finalizadaAt),
    historial,
    calificacion: data.calificacion
      ? {
          estrellas: Number(data.calificacion.estrellas) || 0,
          comentario: data.calificacion.comentario || "",
          nombre: data.calificacion.nombre || "",
          at: aFecha(data.calificacion.at),
        }
      : null,
    scheduledMaintenance: data.scheduledMaintenance === true,
  };
}

/**
 * La calificación existe desde el 14-dic-2026 (00:00 hora de Costa Rica). Solo
 * las OTs finalizadas desde entonces piden calificación (aviso, contador y
 * filtro «Por calificar»); las anteriores se pueden calificar igual desde
 * «Finalizadas», sin insistir.
 */
export const CALIFICACION_DESDE = new Date("2026-12-14T06:00:00Z");

/** Fecha de finalización: `finalizadaAt` o, si falta, la del historial. */
export function fechaFinalizada(ot) {
  if (ot.finalizadaAt) return ot.finalizadaAt;
  const h = (ot.historial || []).filter((x) => x.estado === "Finalizada" && x.at);
  return h.length ? h[h.length - 1].at : null;
}

/** Se puede calificar: finalizada y sin calificación (las reglas no piden más). */
export const puedeCalificar = (ot) => ot.estado === "Finalizada" && !ot.calificacion;

/** Pide calificación: se puede calificar y terminó desde que existe la calificación. */
export const porCalificar = (ot) => {
  if (!puedeCalificar(ot)) return false;
  const fin = fechaFinalizada(ot);
  return !!fin && fin.getTime() >= CALIFICACION_DESDE.getTime();
};

/** Fecha en que la OT llegó a cada estado (historial; Solicitada = creación). */
export function fechasPorEstado(ot) {
  const out = { Solicitada: ot.creadaAt };
  for (const h of ot.historial) out[h.estado] = h.at;
  if (!out.Finalizada && ot.finalizadaAt) out.Finalizada = ot.finalizadaAt;
  return out;
}

export const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function mesActual() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
export function rangoMes(ym) {
  const [y, m] = ym.split("-").map(Number);
  return [new Date(y, m - 1, 1), new Date(y, m, 1)];
}
export function nombreMes(ym) {
  const [y, m] = ym.split("-").map(Number);
  return `${MESES[m - 1]} ${y}`;
}
export const prom = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

/** Agrupa OTs por una o varias claves (una OT con 2 técnicos cuenta para ambos). */
export function agrupar(ots, claves) {
  const m = new Map();
  for (const ot of ots) {
    const ks = claves(ot);
    for (const k of ks.length ? ks : ["(sin dato)"]) {
      if (!m.has(k)) m.set(k, { clave: k, finalizadas: 0, estrellas: [], bajas: 0 });
      const g = m.get(k);
      g.finalizadas += 1;
      if (ot.calificacion) {
        g.estrellas.push(ot.calificacion.estrellas);
        if (ot.calificacion.estrellas <= 2) g.bajas += 1;
      }
    }
  }
  return [...m.values()]
    .map((g) => ({ ...g, calificadas: g.estrellas.length, promedio: prom(g.estrellas) }))
    .sort((a, b) => (b.promedio ?? -1) - (a.promedio ?? -1) || b.finalizadas - a.finalizadas);
}

/** Resumen del mes: KPIs, agrupaciones y comentarios (bajas primero). */
export function resumenCalidad(ots) {
  const l = ots || [];
  const calif = l.filter((o) => o.calificacion);
  const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  calif.forEach((o) => (dist[o.calificacion.estrellas] = (dist[o.calificacion.estrellas] || 0) + 1));
  return {
    resumen: {
      finalizadas: l.length,
      calificadas: calif.length,
      promedio: prom(calif.map((o) => o.calificacion.estrellas)),
      bajas: calif.filter((o) => o.calificacion.estrellas <= 2).length,
      dist,
    },
    porTecnico: agrupar(l, (o) => o.tecnicos),
    porTipo: agrupar(l, (o) => (o.tipo ? [o.tipo] : [])),
    comentarios: calif
      .filter((o) => o.calificacion.comentario || o.calificacion.estrellas <= 2)
      .sort(
        (x, y) =>
          x.calificacion.estrellas - y.calificacion.estrellas ||
          (y.calificacion.at?.getTime() || 0) - (x.calificacion.at?.getTime() || 0)
      ),
  };
}
