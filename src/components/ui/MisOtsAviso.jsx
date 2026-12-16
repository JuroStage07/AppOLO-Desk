import React from "react";
import { useNavigate } from "react-router-dom";
import { ChevronRight, Star } from "lucide-react";
import useMisOtsResumen from "../../hooks/useMisOtsResumen";
import { ACCENT, ACCENT_BORDER, ACCENT_SOFT, RADIUS_LG, SLATE_DEEP, TEXT } from "../../styles/theme";

/**
 * Aviso del inicio cuando el usuario tiene OTs terminadas sin calificar.
 * «Calificar ahora» abre directo el formulario de la primera pendiente.
 */
export default function MisOtsAviso({ style }) {
  const nav = useNavigate();
  const { habilitado, porCalificar, primeraPorCalificar } = useMisOtsResumen();
  if (!habilitado || porCalificar < 1) return null;

  const una = porCalificar === 1;
  return (
    <div role="status" style={{ ...caja, ...style }}>
      <div style={icono}>
        <Star size={20} strokeWidth={2.4} fill="currentColor" />
      </div>
      <div style={{ flex: "1 1 220px", minWidth: 0 }}>
        <div style={{ fontWeight: 800, color: TEXT, fontSize: 15 }}>
          {una
            ? "Tenés 1 orden de trabajo terminada esperando tu calificación"
            : `Tenés ${porCalificar} órdenes de trabajo terminadas esperando tu calificación`}
        </div>
        <div style={{ color: SLATE_DEEP, fontSize: 13, marginTop: 2 }}>
          Contanos cómo quedó el trabajo: son 1 a 5 estrellas y toma unos segundos.
        </div>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          style={primario}
          onClick={() => nav(primeraPorCalificar ? `/mis-ots?f=calificar&ot=${primeraPorCalificar}` : "/mis-ots?f=calificar")}
        >
          <Star size={15} strokeWidth={2.4} /> Calificar ahora
        </button>
        {!una ? (
          <button type="button" style={secundario} onClick={() => nav("/mis-ots?f=calificar")}>
            Ver todas <ChevronRight size={15} strokeWidth={2.4} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

const caja = {
  display: "flex",
  alignItems: "center",
  gap: 14,
  flexWrap: "wrap",
  padding: "14px 16px",
  borderRadius: RADIUS_LG,
  background: ACCENT_SOFT,
  border: `1px solid ${ACCENT_BORDER}`,
};

const icono = {
  width: 40,
  height: 40,
  borderRadius: 12,
  display: "grid",
  placeItems: "center",
  background: ACCENT,
  color: "#fff",
  flexShrink: 0,
};

const botonBase = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "9px 14px",
  borderRadius: 10,
  font: "inherit",
  fontSize: 13,
  fontWeight: 800,
  cursor: "pointer",
};

const primario = { ...botonBase, background: ACCENT, color: "#fff", border: `1px solid ${ACCENT}` };
const secundario = { ...botonBase, background: "transparent", color: ACCENT, border: `1px solid ${ACCENT_BORDER}` };
