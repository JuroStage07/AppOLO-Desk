// Inventario de suministros (Supabase, tablas sum_*).
//
// Usa el cliente `supabaseDespachoDev` con la sesión PROPIA del usuario
// (asegurarSesionSupabase): la base decide por país/compañía/almacén y por los
// permisos suministrosSolicitar / suministrosAdmin / suministrosCompras
// (supabase/migrations/20261209_suministros.sql). Toda escritura va por RPC.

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

const rpc = (fn, args) => run(db().rpc(fn, args));

export const ESTADO_SOLICITUD = {
  borrador: { label: "Borrador", tone: "neutral" },
  enviada: { label: "Enviada", tone: "accent" },
  consolidada: { label: "En orden", tone: "accent" },
  parcial: { label: "Entrega parcial", tone: "warn" },
  entregada: { label: "Entregada", tone: "ok" },
  incompleta: { label: "Cerrada incompleta", tone: "warn" },
  cancelada: { label: "Cancelada", tone: "danger" },
};

export const ESTADO_ORDEN = {
  consolidada: { label: "Consolidada", tone: "neutral" },
  en_compra: { label: "En compra", tone: "accent" },
  comprada: { label: "Compra reportada", tone: "accent" },
  recibida_parcial: { label: "Recibida parcial", tone: "warn" },
  recibida: { label: "Recibida", tone: "ok" },
  cerrada: { label: "Cerrada", tone: "ok" },
  cancelada: { label: "Cancelada", tone: "danger" },
};

export const ESTADO_COMPRA = {
  pendiente: { label: "Sin reportar", tone: "neutral" },
  completo: { label: "Completo", tone: "ok" },
  incompleto: { label: "Incompleto", tone: "warn" },
  no_comprado: { label: "No comprado", tone: "danger" },
};

export const numSol = (n) => `SOL-${String(n).padStart(6, "0")}`;
export const numOc = (n) => `OC-${String(n).padStart(6, "0")}`;
export const cant = (n) => Number(n || 0).toLocaleString("es-CR", { maximumFractionDigits: 2 });

/** Enlace que va dentro del QR: abre la solicitud u orden en Desk. */
export function enlaceQr(tipo, numero) {
  const base = typeof window !== "undefined" ? window.location.origin : "https://oloos-bd.web.app";
  return `${base}/servicios-generales/suministros?${tipo}=${numero}`;
}

/** Lee "SOL-000123" / "OC-000045" / un enlace de QR → { tipo, numero }. */
export function leerCodigo(texto) {
  const t = String(texto || "").trim();
  const url = t.match(/[?&](sol|oc)=(\d+)/i);
  if (url) return { tipo: url[1].toLowerCase(), numero: Number(url[2]) };
  const m = t.match(/^(SOL|OC)[\s-]*0*(\d+)$/i);
  if (m) return { tipo: m[1].toLowerCase(), numero: Number(m[2]) };
  return null;
}

// ─── Maestro e inventario ─────────────────────────────────────────────────

export const inventario = () => rpc("sum_inventario");
export const guardarArticulo = (p) => rpc("sum_articulo_guardar", { p });
/** Carga del maestro desde Excel: crea o actualiza por código; ajusta existencia si viene. */
export const importarArticulos = (filas, motivo) => rpc("sum_articulos_importar", { p: { filas, motivo: motivo || null } });
export const proponerArticulo = ({ nombre, unidad, categoria }) =>
  rpc("sum_articulo_proponer", { p_nombre: nombre, p_unidad: unidad || null, p_categoria: categoria || null });
export const movimientoManual = (p) => rpc("sum_movimiento_manual", { p });

export async function movimientos({ articuloId, limit = 100 } = {}) {
  let q = db()
    .from("sum_movimientos")
    .select("id, articulo_id, tipo, cantidad, saldo, ref_tipo, ref_id, motivo, created_by, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (articuloId) q = q.eq("articulo_id", articuloId);
  return run(q);
}

// ─── Solicitudes ──────────────────────────────────────────────────────────

export const listarSolicitudes = ({ estados = null, limit = 200, numero = null } = {}) =>
  rpc("sum_solicitudes_listar", { p_estados: estados, p_limit: limit, p_numero: numero });
export const guardarSolicitud = (p) => rpc("sum_solicitud_guardar", { p });
export const enviarSolicitud = (id) => rpc("sum_solicitud_enviar", { p_id: id });
export const cancelarSolicitud = (id, motivo) => rpc("sum_solicitud_cancelar", { p_id: id, p_motivo: motivo || null });

// ─── Órdenes ──────────────────────────────────────────────────────────────

export const listarOrdenes = ({ abiertas = true, limit = 100, numero = null } = {}) =>
  rpc("sum_ordenes_listar", { p_abiertas: abiertas, p_limit: limit, p_numero: numero });
export const crearOrden = (solicitudes, nota) =>
  rpc("sum_orden_crear", { p_solicitudes: solicitudes?.length ? solicitudes : null, p_nota: nota || null });
export const ajustarRenglon = (lineaId, comprar) => rpc("sum_orden_linea_ajustar", { p_linea: lineaId, p_comprar: comprar });
export const enviarACompra = (id) => rpc("sum_orden_enviar_compra", { p_id: id, p_comprador: null });
export const reportarCompra = (id, p) => rpc("sum_compra_reportar", { p_id: id, p });
export const registrarRecepcion = (id, p) => rpc("sum_recepcion_registrar", { p_id: id, p });
export const cancelarPendiente = (id, lineas, motivo) =>
  rpc("sum_orden_cancelar_pendiente", { p_id: id, p_lineas: lineas?.length ? lineas : null, p_motivo: motivo || null });
export const anularOrden = (id, motivo, cancelarSolicitudes = false) =>
  rpc("sum_orden_anular", { p_id: id, p_motivo: motivo, p_cancelar_solicitudes: cancelarSolicitudes });
export const reparto = (id) => rpc("sum_orden_reparto", { p_id: id });
export const entregar = (id, lineas, nota) => rpc("sum_entregar", { p_id: id, p: { lineas, nota: nota || null } });
export const cerrarOrden = (id, nota) => rpc("sum_orden_cerrar", { p_id: id, p_nota: nota || null });
export const reporte = (desde, hasta) => rpc("sum_reporte", { p_desde: desde, p_hasta: hasta });

// ─── Foto de la lista de compra + lectura con IA ──────────────────────────

/** Achica la foto (lado mayor ≤ 2000 px, JPEG) para subirla y mandarla a la IA. */
export function prepararFoto(file, max = 2000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL("image/jpeg", 0.85);
      c.toBlob((blob) => (blob ? resolve({ dataUrl, blob }) : reject(new Error("No se pudo procesar la foto."))), "image/jpeg", 0.85);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("No se pudo abrir la foto."));
    };
    img.src = url;
  });
}

export async function subirFotoCompra({ scope, ordenId, blob }) {
  const path = `${scope.tenantId}/${scope.company}/${scope.bodegaId}/ordenes/${ordenId}/${Date.now()}.jpg`;
  await run(db().storage.from("suministros").upload(path, blob, { contentType: "image/jpeg", upsert: false }));
  return path;
}

export async function leerFotoCompra({ ordenId, dataUrl }) {
  const { data, error } = await db().functions.invoke("sum-ocr", { body: { orden_id: ordenId, imagen: dataUrl } });
  if (error) {
    let msg = error.message;
    try {
      msg = (await error.context?.json())?.error || msg;
    } catch {
      /* sin cuerpo */
    }
    throw new Error(msg || "No se pudo leer la foto.");
  }
  return data;
}

// ─── Tiempo real ──────────────────────────────────────────────────────────

export function suscribirCambios(cb) {
  const ch = db().channel(`sum-${Math.random().toString(36).slice(2)}`);
  for (const t of ["sum_solicitudes", "sum_ordenes", "sum_existencias", "sum_entregas"]) {
    ch.on("postgres_changes", { event: "*", schema: "public", table: t }, cb);
  }
  ch.subscribe();
  return () => {
    db().removeChannel(ch);
  };
}

// ─── Corte automático (config por almacén) ────────────────────────────────

export const DIAS_SEMANA = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
export const configObtener = () => rpc("sum_config_obtener");
export const configGuardar = (p) => rpc("sum_config_guardar", { p });

// ─── Entregas con firma y reporte para requisición ────────────────────────

/** Sube la firma (PNG) y firma la entrega: recién ahí se rebaja del inventario. */
export async function firmarEntrega({ scope, entregaId, blob, recibeNombre }) {
  const path = `${scope.tenantId}/${scope.company}/${scope.bodegaId}/entregas/${entregaId}/firma_${Date.now()}.png`;
  await run(db().storage.from("suministros").upload(path, blob, { contentType: "image/png", upsert: false }));
  return rpc("sum_entrega_firmar", { p_id: entregaId, p_firma_path: path, p_recibe_nombre: recibeNombre || null });
}
export const anularEntrega = (id, motivo) => rpc("sum_entrega_anular", { p_id: id, p_motivo: motivo || null });
export const generarRequisicion = (ordenId) => rpc("sum_requisicion_generar", { p_orden: ordenId });
export const requisicionDetalle = (id) => rpc("sum_requisicion_detalle", { p_id: id });
export const requisicionSoftland = (id, ref) => rpc("sum_requisicion_softland", { p_id: id, p_ref: ref });
export const reportePlazos = () => rpc("sum_reporte_plazos");

/** URLs firmadas (1 h) de las firmas para imprimir el reporte. */
export async function urlsFirmas(paths) {
  const lista = [...new Set(paths.filter(Boolean))];
  if (!lista.length) return {};
  const data = await run(db().storage.from("suministros").createSignedUrls(lista, 3600));
  return Object.fromEntries((data || []).filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]));
}
