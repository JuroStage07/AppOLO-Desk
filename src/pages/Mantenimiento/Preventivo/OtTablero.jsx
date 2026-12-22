import React, { useState } from "react";
import { ClipboardCheck, GripVertical, Pause, Timer } from "lucide-react";
import { StatusPill, theme } from "../../../components/ui";
import { ESTADO_OT, fechaCorta } from "../../../services/mantenimiento/preventivoApi";
import { cronometroEnPausa, fmtDuracion, segundosTrabajados } from "./tiempos";

const COLUMNAS = ["solicitada", "en_proceso", "en_revision", "finalizada"];
const PRIORIDAD_TONE = { alta: "danger", media: "warn", baja: "neutral" };

/**
 * Tablero de OTs (computadora): arrastrá una tarjeta a otra columna para
 * cambiarla de estado. Soltar en "Finalizada" abre el cierre (nota y foto).
 * La columna Finalizada muestra solo las cerradas recientes.
 */
export default function OtTablero({ ots, finalizadas, nombre, puedeMover, puedeFinalizar, onMover, onFinalizar, onAbrir }) {
  const [arrastrando, setArrastrando] = useState(null);
  const [sobre, setSobre] = useState(null);

  const porEstado = (estado) => (estado === "finalizada" ? finalizadas.slice(0, 15) : ots.filter((o) => o.estado === estado));

  function permitido(ot, destino) {
    if (!ot || ot.estado === destino || destino === "solicitada" && ot.estado === "finalizada") return false;
    if (destino === "finalizada") return puedeFinalizar;
    return puedeMover(ot);
  }

  function soltar(destino) {
    const ot = arrastrando;
    setArrastrando(null);
    setSobre(null);
    if (!permitido(ot, destino)) return;
    if (destino === "finalizada") onFinalizar(ot);
    else onMover(ot, destino);
  }

  return (
    <div style={styles.tablero}>
      {COLUMNAS.map((estado) => {
        const lista = porEstado(estado);
        const valido = arrastrando && permitido(arrastrando, estado);
        return (
          <div
            key={estado}
            style={{
              ...styles.columna,
              ...(sobre === estado && valido ? styles.columnaSobre : {}),
              ...(arrastrando && !valido && arrastrando.estado !== estado ? styles.columnaNo : {}),
            }}
            onDragOver={(e) => {
              if (valido) {
                e.preventDefault();
                setSobre(estado);
              }
            }}
            onDragLeave={() => setSobre((s) => (s === estado ? null : s))}
            onDrop={(e) => {
              e.preventDefault();
              soltar(estado);
            }}
          >
            <div style={styles.colTitulo}>
              {ESTADO_OT[estado].label} <span style={styles.contador}>{lista.length}</span>
            </div>
            {lista.map((o) => {
              const movible = o.estado !== "finalizada";
              return (
                <div
                  key={o.id}
                  draggable={movible}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    setArrastrando(o);
                  }}
                  onDragEnd={() => {
                    setArrastrando(null);
                    setSobre(null);
                  }}
                  onClick={() => onAbrir(o)}
                  style={{ ...styles.tarjeta, ...(arrastrando?.id === o.id ? styles.tarjetaArrastrada : {}), cursor: movible ? "grab" : "pointer" }}
                  title={movible ? "Arrastrá para cambiar de estado · clic para ver" : "Clic para ver"}
                >
                  <div style={styles.tarjetaTop}>
                    <span style={styles.num}>{o.numero_formateado}</span>
                    {movible ? <GripVertical size={14} color={theme.SLATE} /> : null}
                  </div>
                  <div style={styles.tituloOt}>{o.titulo}</div>
                  <div style={styles.meta}>
                    {o.zona?.nombre || [o.equipo?.codigo, o.equipo?.nombre].filter(Boolean).join(" ") || o.lugar || "—"}
                  </div>
                  <div style={styles.pie}>
                    <StatusPill tone={PRIORIDAD_TONE[o.prioridad]} icon={null}>{o.prioridad}</StatusPill>
                    {o.origen === "preventivo" ? (
                      <span style={styles.prev}><ClipboardCheck size={12} /> Preventivo</span>
                    ) : null}
                    {o.estado !== "solicitada" && (o.trabajo_desde || o.trabajo_seg_acum > 0) ? (
                      <span style={styles.prev} title="Tiempo trabajado (sin pausas)">
                        {cronometroEnPausa(o) ? <Pause size={12} /> : <Timer size={12} />}
                        {fmtDuracion(segundosTrabajados(o))}
                        {cronometroEnPausa(o) ? " · pausa" : ""}
                      </span>
                    ) : null}
                  </div>
                  <div style={styles.meta}>
                    {(o.responsables || []).length ? (o.responsables || []).map(nombre).join(", ") : "Sin responsable"} ·{" "}
                    {fechaCorta(o.estado === "finalizada" ? o.finalizada_at : o.created_at)}
                  </div>
                </div>
              );
            })}
            {!lista.length ? <div style={styles.vacia}>Soltá una OT acá</div> : null}
          </div>
        );
      })}
    </div>
  );
}

const styles = {
  tablero: { display: "grid", gridTemplateColumns: "repeat(4, minmax(220px, 1fr))", gap: 12, overflowX: "auto", paddingBottom: 4 },
  columna: {
    display: "grid",
    alignContent: "start",
    gap: 8,
    padding: 10,
    minHeight: 280,
    borderRadius: theme.RADIUS_MD,
    background: theme.SURFACE_INSET,
    border: `2px dashed transparent`,
    transition: "border-color .15s, background .15s",
  },
  columnaSobre: { borderColor: theme.ACCENT, background: theme.SURFACE },
  columnaNo: { opacity: 0.55 },
  colTitulo: { display: "flex", justifyContent: "space-between", color: theme.TEXT, fontWeight: 950, fontSize: theme.FS_SM, textTransform: "uppercase", letterSpacing: 0.4 },
  contador: { color: theme.SLATE },
  tarjeta: {
    display: "grid",
    gap: 6,
    padding: 10,
    borderRadius: theme.RADIUS_SM,
    background: theme.SURFACE,
    border: `1px solid ${theme.BORDER}`,
    boxShadow: "0 1px 2px rgba(0,0,0,.05)",
    userSelect: "none",
  },
  tarjetaArrastrada: { opacity: 0.4 },
  tarjetaTop: { display: "flex", justifyContent: "space-between", alignItems: "center" },
  num: { color: theme.ACCENT, fontWeight: 950, fontSize: theme.FS_SM },
  tituloOt: { color: theme.TEXT, fontWeight: 900, fontSize: theme.FS_SM, lineHeight: 1.3 },
  meta: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_XS },
  pie: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" },
  prev: { display: "inline-flex", alignItems: "center", gap: 4, color: theme.SLATE, fontWeight: 800, fontSize: theme.FS_XS },
  vacia: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_XS, textAlign: "center", padding: 16 },
};
