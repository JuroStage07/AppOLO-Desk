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

/**
 * Personal para asignar: el equipo de mantenimiento de la bodega (o, si no hay
 * equipo configurado, quienes tienen permisos de mantenimiento). Con `todos`,
 * toda la bodega más el equipo. Trae `equipo_rol` y la ausencia de hoy.
 */
export const usuariosBodega = (todos = false) => run(db().rpc("mant_usuarios_bodega", { p_todos: todos }));

// ─── Equipo de mantenimiento y ausencias ────────────────────────────────────

export const MOTIVO_AUSENCIA = {
  vacaciones: "Vacaciones",
  incapacidad: "Incapacidad",
  permiso: "Permiso",
  otro: "Otro",
};

/** { puedeEditar, personal: [...], ausencias: [...] } de la bodega actual. */
export const equipoEstado = () => run(db().rpc("mant_equipo_estado"));

/** Agrega, cambia de rol o (activo = false) quita a alguien del equipo. */
export const guardarPersonal = ({ usuarioId, rol, todas = true, activo = true }) =>
  run(db().rpc("mant_personal_guardar", { p_usuario: usuarioId, p_rol: rol, p_todas: todas, p_activo: activo }));

/** Registra o edita una ausencia; devuelve cuántos checklists y OTs pasaron al suplente. */
export const guardarAusencia = (a) => run(db().rpc("mant_ausencia_guardar", { p: a }));

export const anularAusencia = (id) => run(db().rpc("mant_ausencia_anular", { p_id: id }));

/** Texto para mostrar a una persona en listas: "Henry · Jefe · Vacaciones hasta 15/12". */
export function etiquetaPersona(u) {
  if (!u) return "";
  const partes = [u.nombre];
  if (u.equipo_rol === "jefe") partes.push("Jefe");
  if (u.ausente_hasta) partes.push(`${MOTIVO_AUSENCIA[u.ausencia_motivo] || "Ausente"} hasta ${fechaCorta(u.ausente_hasta)}`);
  return partes.join(" · ");
}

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
  const ruta = rutaFoto(scope, carpeta, id);
  await subirFotoEnRuta(ruta, await comprimirImagen(file));
  return ruta;
}

/** Ruta en Storage de una foto nueva (se fija al tomarla; no necesita red). */
export function rutaFoto(scope, carpeta, id) {
  if (!scope?.tenantId || !scope?.company || !scope?.bodegaId) {
    throw new Error("La sesión de Supabase no tiene bodega.");
  }
  return `${scope.tenantId}/${scope.company}/${scope.bodegaId}/${carpeta}/${id}/${Date.now()}.jpg`;
}

/** Sube una foto ya comprimida. Si la ruta ya existe (reintento), cuenta como subida. */
export async function subirFotoEnRuta(ruta, blob) {
  const { error } = await db().storage.from(BUCKET).upload(ruta, blob, { contentType: "image/jpeg" });
  if (error && !/already exists|duplicate/i.test(error.message || "") && String(error.statusCode) !== "409") {
    throw new Error(error.message || "No se pudo subir la foto.");
  }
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

/**
 * `at`: hora real (ISO) en que se respondió; la cola offline la manda para que
 * los tiempos no queden con la hora del envío. La base la acota (no futura, no
 * más de 3 días atrás).
 */
export const responderItem = ({ itemId, resultado, nota, prioridad, fotoPath, at }) =>
  run(
    db().rpc("mant_responder_item", {
      p_item_id: itemId,
      p_resultado: resultado,
      p_nota: nota || null,
      p_foto_path: fotoPath || null,
      p_prioridad: prioridad || "media",
      p_at: at || null,
    })
  );

export const omitirEjecucion = ({ ejecucionId, motivo }) =>
  run(db().rpc("mant_omitir_ejecucion", { p_ejecucion_id: ejecucionId, p_motivo: motivo }));

export const crearOt = (ot) => run(db().rpc("mant_ot_crear", { p: ot }));

export const asignarOt = ({ otId, responsables, prioridad }) =>
  run(db().rpc("mant_ot_asignar", { p_ot_id: otId, p_responsables: responsables, p_prioridad: prioridad || null }));

export const cambiarEstadoOt = ({ otId, estado, nota, fotoPath, at }) =>
  run(
    db().rpc("mant_ot_estado", {
      p_ot_id: otId,
      p_estado: estado,
      p_nota: nota || null,
      p_foto_path: fotoPath || null,
      p_at: at || null,
    })
  );

/** Pausar / reanudar el cronómetro de trabajo de una OT «En proceso». */
export const cronometroOt = ({ otId, accion, motivo, at }) =>
  run(
    db().rpc("mant_ot_cronometro", {
      p_ot_id: otId,
      p_accion: accion,
      p_motivo: motivo || null,
      p_at: at || null,
    })
  );

/** Movimientos de una OT (para el tiempo por estado). */
export const historialOt = (otId) =>
  run(
    db()
      .from("mant_historial")
      .select("tipo, created_at, detalle")
      .eq("entidad", "ot")
      .eq("entidad_id", otId)
      .order("created_at", { ascending: true })
      .limit(500)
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
