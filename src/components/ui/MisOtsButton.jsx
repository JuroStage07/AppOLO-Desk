import React from "react";
import { useNavigate } from "react-router-dom";
import { ClipboardList, Star } from "lucide-react";
import useMisOtsResumen from "../../hooks/useMisOtsResumen";
import { ACCENT, ACCENT_BORDER, ACCENT_SOFT, DANGER, RADIUS_PILL, SURFACE_ALT, BORDER_SOFT, TEXT } from "../../styles/theme";


/**
 * Acceso fijo a «Mis OTs» (seguimiento y calificación de las OTs que creó el
 * usuario). El texto se ve siempre, también en el teléfono, y si hay OTs
 * terminadas sin calificar muestra el contador y abre directo ese filtro.
 */
export default function MisOtsButton({ compact = false, style }) {
  const nav = useNavigate();
  const { habilitado, porCalificar } = useMisOtsResumen();
  if (!habilitado) return null;

  const pendiente = porCalificar > 0;
  const titulo = pendiente
    ? `Mis OTs: ${porCalificar} por calificar`
    : "Mis OTs: seguimiento de tus solicitudes";

  return (
    <button
      type="button"
      onClick={() => nav(pendiente ? "/mis-ots?f=calificar" : "/mis-ots")}
      title={titulo}
      aria-label={titulo}
      style={{
        ...base,
        ...(pendiente ? activo : null),
        ...(compact ? { padding: "6px 10px", fontSize: 12 } : null),
        ...style,
      }}
    >
      {pendiente ? <Star size={15} strokeWidth={2.4} fill="currentColor" /> : <ClipboardList size={15} strokeWidth={2.2} />}
      <span style={{ whiteSpace: "nowrap" }}>Mis OTs</span>
      {pendiente ? <span style={badge}>{porCalificar > 99 ? "99+" : porCalificar}</span> : null}
    </button>
  );
}

const base = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "7px 12px",
  borderRadius: RADIUS_PILL,
  background: SURFACE_ALT,
  border: `1px solid ${BORDER_SOFT}`,
  color: TEXT,
  font: "inherit",
  fontSize: 13,
  fontWeight: 700,
  cursor: "pointer",
  flexShrink: 0,
};

const activo = {
  background: ACCENT_SOFT,
  border: `1px solid ${ACCENT_BORDER}`,
  color: ACCENT,
};

const badge = {
  minWidth: 20,
  height: 20,
  padding: "0 6px",
  borderRadius: RADIUS_PILL,
  background: DANGER,
  color: "#fff",
  fontSize: 11,
  fontWeight: 800,
  display: "inline-grid",
  placeItems: "center",
  lineHeight: 1,
};
