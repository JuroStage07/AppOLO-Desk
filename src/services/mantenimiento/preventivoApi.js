// Mantenimiento preventivo + OTs (Supabase, tablas mant_*).
//
// Usa el cliente autenticado `supabaseDespachoDev` con la sesión PROPIA del
// usuario (asegurarSesionSupabase): RLS decide qué ve cada quien por scope de
// bodega y por permisos/asignación (supabase/migrations/20261125_mant_preventivo.sql).
// Las escrituras de checklist, planes y OTs van por RPCs que validan permisos.

import { supabaseDespachoDev } from "../supabaseDespachoDev";

function db() {
  if (!supabaseDespachoDev) throw new Error("Supabase no está configurado.");
  return supabaseDespachoDev;
}

async function run(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(error.message || "Error de Supabase.");
  return data;
}

export const ESTADO_EJECUCION = {
  pendiente: { label: "Pendiente", tone: "neutral" },
  en_curso: { label: "En curso", tone: "accent" },
  con_ots: { label: "Esperando OTs", tone: "warn" },
  completada: { label: "Completado", tone: "ok" },
  omitida: { label: "Omitido", tone: "neutral" },
};

export const RESULTADO_ITEM = {
  pendiente: { label: "Sin revisar", tone: "neutral" },
  ok: { label: "OK", tone: "ok" },
  no_aplica: { label: "No aplica", tone: "neutral" },
  requiere_trabajo: { label: "Requiere trabajo", tone: "warn" },
  resuelto: { label: "Resuelto con OT", tone: "ok" },
};

export const ESTADO_OT = {
  solicitada: { label: "Solicitada", tone: "neutral" },
  en_proceso: { label: "En proceso", tone: "accent" },
  en_revision: { label: "En revisión", tone: "warn" },
  finalizada: { label: "Finalizada", tone: "ok" },
  anulada: { label: "Anulada", tone: "danger" },
};

export const FRECUENCIAS = [
  { dias: 7, label: "Semanal" },
  { dias: 15, label: "Quincenal" },
  { dias: 30, label: "Mensual" },
  { dias: 60, label: "Bimestral" },
  { dias: 90, label: "Trimestral" },
  { dias: 180, label: "Semestral" },
  { dias: 365, label: "Anual" },
];

export function etiquetaFrecuencia(dias) {
  return FRECUENCIAS.find((f) => f.dias === dias)?.label || `Cada ${dias} días`;
}

/** Fecha de hoy en Costa Rica (YYYY-MM-DD). */
export function hoyCR() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Costa_Rica" }).format(new Date());
}

export function fechaCorta(iso) {
  if (!iso) return "—";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

/** "Vencido hace 3 días" / "Hoy" / "En 2 días". */
export function cuandoToca(fechaIso) {
  const hoy = new Date(`${hoyCR()}T00:00:00`);
  const f = new Date(`${String(fechaIso).slice(0, 10)}T00:00:00`);
  const dias = Math.round((f - hoy) / 86400000);
  if (dias === 0) return { texto: "Hoy", tone: "warn" };
  if (dias < 0) return { texto: `Vencido hace ${-dias} día${dias === -1 ? "" : "s"}`, tone: "danger" };
  return { texto: `En ${dias} día${dias === 1 ? "" : "s"}`, tone: "neutral" };
}

// ─── Lecturas ───────────────────────────────────────────────────────────────

export const listarZonas = () =>
  run(db().from("mant_zonas").select("*").order("activo", { ascending: false }).order("nombre"));

export const listarEquipos = () =>
  run(db().from("mant_equipos").select("id, codigo, nombre, familia, estado, activo").order("codigo"));

export const listarPlanes = () =>
  run(
    db()
      .from("mant_planes")
      .select("*, zona:mant_zonas(id, nombre), equipo:mant_equipos(id, codigo, nombre), items:mant_plan_items(id, orden, descripcion, activo)")
      .order("activo", { ascending: false })
      .order("proxima_fecha")
  );

/** Checklists abiertos (o los últimos cerrados si `cerrados`). */
export function listarEjecuciones({ cerrados = false, limit = 100 } = {}) {
  let q = db()
    .from("mant_ejecuciones")
    .select("*, items:mant_ejecucion_items(id, resultado)")
    .limit(limit);
  q = cerrados
    ? q.in("estado", ["completada", "omitida"]).order("completada_at", { ascending: false })
    : q.in("estado", ["pendiente", "en_curso", "con_ots"]).order("fecha_programada");
  return run(q);
}

export const obtenerEjecucion = (id) =>
  run(
    db()
      .from("mant_ejecuciones")
      .select(
        "*, plan:mant_planes(exige_foto), items:mant_ejecucion_items(*, ot:mant_ots!mant_ejecucion_items_ot_id_fkey(id, numero_formateado, estado))"
      )
      .eq("id", id)
      .maybeSingle()
  );

export function listarOts({ abiertas = true, limit = 200 } = {}) {
  let q = db()
    .from("mant_ots")
    .select(
      "*, zona:mant_zonas(nombre), equipo:mant_equipos(codigo, nombre), item:mant_ejecucion_items!mant_ots_item_fk(ejecucion_id, descripcion, foto_path, foto_expirada)"
    )
    .order("created_at", { ascending: false })
    .limit(limit);
  q = abiertas
    ? q.in("estado", ["solicitada", "en_proceso", "en_revision"])
    : q.in("estado", ["finalizada", "anulada"]);
  return run(q);
}

export const listarAlertas = () =>
  run(db().from("mant_alertas").select("*").is("leida_at", null).order("created_at", { ascending: false }).limit(50));

/** Personal de mantenimiento de la bodega (o todos con `todos`). */
export const usuariosBodega = (todos = false) => run(db().rpc("mant_usuarios_bodega", { p_todos: todos }));

/** Duración por tarea (OTs finalizadas y checklists cerrados) desde una fecha. */
export const analisis = (desde) => run(db().rpc("mant_analisis", desde ? { p_desde: desde } : {}));

// ─── Fotos de evidencia (bucket privado mant-evidencias, se borran a 30 días) ─

const BUCKET = "mant-evidencias";

/** Reduce la foto a 1600 px de lado mayor en JPEG (~200-400 KB). */
export async function comprimirImagen(file, max = 1600, calidad = 0.75) {
  const bmp = await createImageBitmap(file);
  const escala = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * escala);
  canvas.height = Math.round(bmp.height * escala);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return new Promise((ok, mal) =>
    canvas.toBlob((b) => (b ? ok(b) : mal(new Error("No se pudo procesar la foto."))), "image/jpeg", calidad)
  );
}

/**
 * Sube una foto. `carpeta` = "ejecuciones" | "ots"; `id` = id del checklist u OT
 * (la base valida que la foto sea de ese registro). Devuelve la ruta.
 */
export async function subirFoto(scope, carpeta, id, file) {
  if (!scope?.tenantId || !scope?.company || !scope?.bodegaId) {
    throw new Error("La sesión de Supabase no tiene bodega.");
  }
  const blob = await comprimirImagen(file);
  const ruta = `${scope.tenantId}/${scope.company}/${scope.bodegaId}/${carpeta}/${id}/${Date.now()}.jpg`;
  const { error } = await db().storage.from(BUCKET).upload(ruta, blob, { contentType: "image/jpeg" });
  if (error) throw new Error(error.message || "No se pudo subir la foto.");
  return ruta;
}

/** URL temporal (1 h) para ver una foto. */
export async function urlFoto(ruta) {
  if (!ruta) return null;
  const { data, error } = await db().storage.from(BUCKET).createSignedUrl(ruta, 3600);
  if (error) return null;
  return data?.signedUrl || null;
}

// ─── Escrituras ─────────────────────────────────────────────────────────────

export async function guardarZona({ id, nombre, descripcion, encargadoId, activo = true }) {
  const fila = {
    nombre: String(nombre || "").trim(),
    descripcion: String(descripcion || "").trim() || null,
    encargado_id: encargadoId || null,
    activo,
  };
  if (id) return run(db().from("mant_zonas").update(fila).eq("id", id).select().single());
  return run(db().from("mant_zonas").insert(fila).select().single());
}

export const guardarPlan = (plan) => run(db().rpc("mant_guardar_plan", { p: plan }));

export const responderItem = ({ itemId, resultado, nota, prioridad, fotoPath }) =>
  run(
    db().rpc("mant_responder_item", {
      p_item_id: itemId,
      p_resultado: resultado,
      p_nota: nota || null,
      p_foto_path: fotoPath || null,
      p_prioridad: prioridad || "media",
    })
  );

export const omitirEjecucion = ({ ejecucionId, motivo }) =>
  run(db().rpc("mant_omitir_ejecucion", { p_ejecucion_id: ejecucionId, p_motivo: motivo }));

export const crearOt = (ot) => run(db().rpc("mant_ot_crear", { p: ot }));

export const asignarOt = ({ otId, responsables, prioridad }) =>
  run(db().rpc("mant_ot_asignar", { p_ot_id: otId, p_responsables: responsables, p_prioridad: prioridad || null }));

export const cambiarEstadoOt = ({ otId, estado, nota, fotoPath }) =>
  run(
    db().rpc("mant_ot_estado", {
      p_ot_id: otId,
      p_estado: estado,
      p_nota: nota || null,
      p_foto_path: fotoPath || null,
    })
  );

export const marcarAlertasLeidas = (alertaId = null) =>
  run(db().rpc("mant_alerta_leer", { p_alerta_id: alertaId }));

/** Suscripción en tiempo real a cambios del módulo. Devuelve la función para cortar. */
export function suscribirCambios(onCambio) {
  if (!supabaseDespachoDev) return () => {};
  const canal = supabaseDespachoDev
    .channel(`mant-preventivo-${Math.random().toString(36).slice(2)}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "mant_ejecuciones" }, onCambio)
    .on("postgres_changes", { event: "*", schema: "public", table: "mant_ots" }, onCambio)
    .on("postgres_changes", { event: "*", schema: "public", table: "mant_alertas" }, onCambio)
    .subscribe();
  return () => {
    supabaseDespachoDev.removeChannel(canal);
  };
}
