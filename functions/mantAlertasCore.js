/**
 * Alertas de Mantenimiento preventivo (Supabase `mant_alertas`) → campana de
 * Desk (Firestore `notifications`) y push de la app móvil (Expo).
 *
 * Módulo puro (sin red) para poder probarlo.
 */

"use strict";

/** projectId de EAS de la app AppOLO (mismo filtro que usa OLOso para pushTokens). */
const EAS_PROJECT_ID = "d8560fd7-f184-4a0c-937e-5307976a5059";

const TITULOS = {
  preventivo_proximo: "Mantenimiento preventivo próximo",
  preventivo_hoy: "Mantenimiento preventivo para hoy",
  preventivo_vencido: "Mantenimiento preventivo vencido",
  ot_creada: "Nueva OT de mantenimiento",
  ot_asignada: "Te asignaron una OT",
  cobertura: "Cubrís a un compañero",
  // Copias al jefe de mantenimiento (tipo = "jefe_" + tipo original).
  jefe_ot_creada: "Mantenimiento: nueva OT",
  jefe_ot_asignada: "Mantenimiento: OT asignada",
  jefe_cobertura: "Mantenimiento: cobertura",
  jefe_preventivo_vencido: "Mantenimiento: preventivo vencido",
  jefe_ausencia: "Mantenimiento: ausencia registrada",
};

/**
 * Documento de `notifications` para una alerta. El id es determinístico
 * (`mant_<alertaId>`) para que reintentar no duplique.
 */
function notificacionDesdeAlerta(alerta, firebaseUid) {
  const params = alerta.ejecucion_id ? `ej=${alerta.ejecucion_id}` : alerta.ot_id ? `ot=${alerta.ot_id}` : "";
  return {
    id: `mant_${alerta.id}`,
    data: {
      type: `mant_${alerta.tipo}`,
      title: TITULOS[alerta.tipo] || "Mantenimiento",
      message: String(alerta.mensaje || ""),
      entityType: alerta.ejecucion_id ? "mant_ejecucion" : alerta.ot_id ? "mant_ot" : null,
      entityId: alerta.ejecucion_id || alerta.ot_id || null,
      actionPath: `/mantenimiento/preventivo${params ? `?${params}` : ""}`,
      metadata: { tipo: alerta.tipo, alertaId: alerta.id },
      targetUserId: firebaseUid,
      tenantId: alerta.tenant_id,
      company: alerta.company,
      bodegaId: alerta.bodega_id,
    },
  };
}

/** Mensajes de Expo push (uno por token). */
function mensajesPush(alerta, tokens) {
  const n = notificacionDesdeAlerta(alerta, "");
  return tokens.map((to) => ({
    to,
    sound: "default",
    channelId: "default",
    title: n.data.title,
    body: n.data.message,
    data: { tipo: "mant", actionPath: n.data.actionPath, ejecucionId: alerta.ejecucion_id || null, otId: alerta.ot_id || null },
  }));
}

module.exports = { EAS_PROJECT_ID, TITULOS, notificacionDesdeAlerta, mensajesPush };
