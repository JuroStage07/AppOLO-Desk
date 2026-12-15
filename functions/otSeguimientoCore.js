/**
 * Seguimiento de OTs (Firestore `solicitudesOT`) para el solicitante:
 *   - cada cambio de estado queda en `estadoHistorial` y avisa al creador de la
 *     OT (campana de Desk + push de la app);
 *   - al finalizar se le pide calificar (estrellas + comentario);
 *   - una calificación de 1–2 estrellas avisa a los supervisores de OTs.
 *
 * Módulo puro (sin red ni Firestore) para poder probarlo.
 */

"use strict";

const ESTADOS = ["Solicitada", "En proceso", "En revisión", "Finalizada"];

/** Ruta de Desk que abre la OT del solicitante. */
function rutaMisOts(otId) {
  return `/mis-ots${otId ? `?ot=${encodeURIComponent(otId)}` : ""}`;
}

function etiquetaOt(ot) {
  const nro = ot?.NroSolicitud != null && String(ot.NroSolicitud).trim() ? `#${String(ot.NroSolicitud).trim()}` : "";
  const nombre = String(ot?.nombreOT || "").trim();
  return [nro, nombre ? `«${nombre}»` : ""].filter(Boolean).join(" ") || "tu OT";
}

function nombresResponsables(ot) {
  const lista = Array.isArray(ot?.responsablesNombres) ? ot.responsablesNombres.filter(Boolean) : [];
  if (lista.length) return lista.join(", ");
  return String(ot?.responsableNombre || "").trim();
}

function mismosResponsables(a, b) {
  const norm = (ot) =>
    [...new Set([...(Array.isArray(ot?.responsablesUids) ? ot.responsablesUids : []), ot?.responsableUid].filter(Boolean))]
      .sort()
      .join("|");
  return norm(a) === norm(b);
}

/**
 * Qué hacer ante un cambio del documento. Devuelve:
 *   historial: entrada a agregar a `estadoHistorial` (o null),
 *   finalizadaAt: true si hay que marcar la fecha de cierre,
 *   avisoSolicitante: { tipo, titulo, mensaje } (o null),
 *   calificacionBaja: true si se acaba de calificar con 1–2 estrellas.
 */
function analizarCambio(antes, despues) {
  const out = { historial: null, finalizadaAt: false, avisoSolicitante: null, calificacionBaja: false };
  if (!despues) return out;

  const estadoAntes = antes?.OTState || null;
  const estado = despues.OTState || null;
  const etiqueta = etiquetaOt(despues);
  const tecnicos = nombresResponsables(despues);

  if (estado && estado !== estadoAntes) {
    out.historial = { estado, desde: estadoAntes, responsables: tecnicos || null };
    if (estado === "Finalizada") out.finalizadaAt = true;

    if (estado === "En proceso") {
      out.avisoSolicitante = {
        tipo: "ot_estado",
        titulo: "Tu OT está en proceso",
        mensaje: `${etiqueta} está en proceso${tecnicos ? ` (técnico: ${tecnicos})` : ""}.`,
      };
    } else if (estado === "En revisión") {
      out.avisoSolicitante = {
        tipo: "ot_estado",
        titulo: "El técnico terminó tu OT",
        mensaje: `${etiqueta} quedó en revisión: el técnico terminó y falta el cierre del supervisor.`,
      };
    } else if (estado === "Finalizada") {
      out.avisoSolicitante = {
        tipo: "ot_calificar",
        titulo: "Tu OT se finalizó: calificá el trabajo",
        mensaje: `${etiqueta} se finalizó. Contanos cómo quedó el trabajo con estrellas y un comentario.`,
      };
    } else if (estado === "Solicitada" && estadoAntes) {
      out.avisoSolicitante = {
        tipo: "ot_estado",
        titulo: "Tu OT volvió a Solicitada",
        mensaje: `${etiqueta} volvió a «Solicitada».`,
      };
    }
  } else if (estado && estado !== "Finalizada" && antes && !mismosResponsables(antes, despues) && tecnicos) {
    out.avisoSolicitante = {
      tipo: "ot_estado",
      titulo: "Asignaron tu OT",
      mensaje: `${etiqueta} quedó asignada a ${tecnicos}.`,
    };
  }

  const calAntes = antes?.calificacion?.estrellas;
  const cal = despues?.calificacion?.estrellas;
  if (calAntes == null && Number.isInteger(cal) && cal <= 2) out.calificacionBaja = true;

  return out;
}

/** Aviso a supervisores por calificación baja. */
function avisoCalificacionBaja(ot) {
  const c = ot?.calificacion || {};
  const comentario = String(c.comentario || "").trim();
  const quien = String(c.nombre || ot?.createdByName || ot?.solicitanteNombre || "El solicitante").trim();
  const tecnicos = nombresResponsables(ot);
  return {
    tipo: "ot_calificacion_baja",
    titulo: `OT calificada con ${c.estrellas} ${c.estrellas === 1 ? "estrella" : "estrellas"}`,
    mensaje:
      `${quien} calificó ${etiquetaOt(ot)}${tecnicos ? ` (técnico: ${tecnicos})` : ""} con ${c.estrellas}/5.` +
      (comentario ? ` Comentario: «${comentario.slice(0, 200)}»` : " Sin comentario."),
  };
}

function avisoRecordatorio(ot) {
  return {
    tipo: "ot_calificar",
    titulo: "¿Cómo quedó el trabajo?",
    mensaje: `Todavía no calificaste ${etiquetaOt(ot)}. Te toma un minuto: estrellas y un comentario.`,
  };
}

/** Documento de `notifications` (campana de Desk). */
function notificacionOt({ id, aviso, otId, ot, targetUserId, actionPath }) {
  return {
    id,
    data: {
      type: aviso.tipo,
      title: aviso.titulo,
      message: aviso.mensaje,
      entityType: "solicitudOT",
      entityId: otId,
      actionPath: actionPath || rutaMisOts(otId),
      metadata: { otId, estado: ot?.OTState || null },
      targetUserId,
      tenantId: ot?.tenantId || null,
      company: ot?.company || null,
      bodegaId: ot?.bodegaId || null,
    },
  };
}

/**
 * Mensajes de Expo push. `tipo: "mant"` + `actionPath` reutiliza el manejo que
 * ya tiene la app instalada (abre la ruta en AppOLO Desk).
 */
function mensajesPushOt({ aviso, otId, tokens, actionPath }) {
  return tokens.map((to) => ({
    to,
    sound: "default",
    channelId: "default",
    title: aviso.titulo,
    body: aviso.mensaje,
    data: { tipo: "mant", actionPath: actionPath || rutaMisOts(otId), otId },
  }));
}

/** ¿El perfil supervisa OTs (puede finalizarlas) en el ámbito de la OT? */
function esSupervisorDe(perfil, ot) {
  if (!perfil || perfil.disabled === true || perfil.activo === false) return false;
  const p = perfil.permisos || {};
  if (p.otsFinalizar !== true && p.mantenimiento !== true) return false;
  if (ot?.tenantId && perfil.tenantId && perfil.tenantId !== ot.tenantId) return false;
  if (ot?.company && perfil.company && perfil.company !== ot.company) return false;
  if (ot?.bodegaId) {
    const bodegas = new Set([perfil.bodegaId, ...(Array.isArray(perfil.bodegaIds) ? perfil.bodegaIds : [])].filter(Boolean));
    if (bodegas.size && !bodegas.has(ot.bodegaId)) return false;
  }
  return true;
}

module.exports = {
  ESTADOS,
  rutaMisOts,
  etiquetaOt,
  analizarCambio,
  avisoCalificacionBaja,
  avisoRecordatorio,
  notificacionOt,
  mensajesPushOt,
  esSupervisorDe,
};
