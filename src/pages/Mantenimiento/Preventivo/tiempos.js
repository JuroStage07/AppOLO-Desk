// Tiempos de Mantenimiento preventivo (lógica pura, sin React).
//
// - Cronómetro de la OT: trabajo_seg_acum (segundos ya cerrados) + el tramo que
//   corre desde trabajo_desde (null = detenido). Ver migración 20261222.
// - Tiempo por estado: desde mant_historial (ot_creada, ot_<estado>,
//   ot_pausada / ot_reanudada), cada evento con su hora real.

const ms = (v) => (v ? new Date(v).getTime() : NaN);

/** "45 s", "12 min", "3 h 05 min", "2 d 4 h". */
export function fmtDuracion(seg) {
  if (seg == null || Number.isNaN(seg)) return "—";
  const s = Math.max(0, Math.round(seg));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ${String(min % 60).padStart(2, "0")} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** Cronómetro en vivo "1:02:03" (h:mm:ss). */
export function fmtReloj(seg) {
  const s = Math.max(0, Math.floor(seg || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Segundos trabajados de una OT a la hora `ahora` (ms). */
export function segundosTrabajados(ot, ahora = Date.now()) {
  if (!ot) return 0;
  const acum = Number(ot.trabajo_seg_acum) || 0;
  const desde = ms(ot.trabajo_desde);
  return acum + (Number.isNaN(desde) ? 0 : Math.max(0, (ahora - desde) / 1000));
}

/** ¿El cronómetro de la OT está corriendo? */
export const cronometroCorre = (ot) => Boolean(ot?.estado === "en_proceso" && ot?.trabajo_desde);

/** ¿La OT está en proceso pero con el cronómetro en pausa? */
export const cronometroEnPausa = (ot) => Boolean(ot?.estado === "en_proceso" && !ot?.trabajo_desde);

const ESTADOS = ["solicitada", "en_proceso", "en_revision"];

/**
 * Segundos que la OT pasó en cada estado, y en pausa dentro de «En proceso».
 * `eventos`: filas de mant_historial de la OT (tipo, created_at, detalle).
 * Devuelve { solicitada, en_proceso, en_revision, pausa } en segundos; el
 * estado actual cuenta hasta `ahora` si la OT sigue abierta.
 */
export function tiemposPorEstado(eventos, ot, ahora = Date.now()) {
  const out = { solicitada: 0, en_proceso: 0, en_revision: 0, pausa: 0 };
  if (!ot) return out;
  const evs = [...(eventos || [])]
    .filter((e) => e?.created_at)
    .sort((a, b) => ms(a.created_at) - ms(b.created_at));

  let estado = "solicitada";
  let desde = ms(ot.created_at);
  let pausaDesde = null;
  const cerrar = (t) => {
    if (ESTADOS.includes(estado) && !Number.isNaN(desde)) out[estado] += Math.max(0, (t - desde) / 1000);
    if (pausaDesde != null) {
      out.pausa += Math.max(0, (t - pausaDesde) / 1000);
      pausaDesde = null;
    }
  };

  for (const e of evs) {
    const t = ms(e.created_at);
    if (e.tipo === "ot_pausada") {
      if (estado === "en_proceso" && pausaDesde == null) pausaDesde = t;
      continue;
    }
    if (e.tipo === "ot_reanudada") {
      if (pausaDesde != null) {
        out.pausa += Math.max(0, (t - pausaDesde) / 1000);
        pausaDesde = null;
      }
      continue;
    }
    const m = /^ot_(solicitada|en_proceso|en_revision|finalizada|anulada)$/.exec(e.tipo || "");
    if (!m) continue;
    cerrar(t);
    estado = m[1];
    desde = t;
  }
  if (ESTADOS.includes(estado)) cerrar(ahora);
  return out;
}

/** Segundos de un checklist: de la primera línea respondida al cierre (o a `ahora`). */
export function segundosChecklist(ej, ahora = Date.now()) {
  const ini = ms(ej?.iniciada_at);
  if (Number.isNaN(ini)) return null;
  const fin = ej?.estado === "completada" ? ms(ej?.completada_at) : ahora;
  return Number.isNaN(fin) ? null : Math.max(0, (fin - ini) / 1000);
}
