import React, { useState } from "react";
import { Star } from "lucide-react";

const AMBAR = "#F5A524";
const VACIA = "#CBD5E1";
const ETIQUETAS = ["", "Muy malo", "Malo", "Regular", "Bueno", "Excelente"];

/**
 * Estrellas 1–5. Con `onChange` es editable (teclado y mouse); sin él, solo
 * muestra el valor.
 */
export default function Estrellas({ value = 0, onChange, size = 22, mostrarEtiqueta = false, disabled = false }) {
  const [hover, setHover] = useState(0);
  const editable = typeof onChange === "function" && !disabled;
  const activo = hover || value;

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <span
        role={editable ? "radiogroup" : "img"}
        aria-label={editable ? "Calificación" : `${value} de 5 estrellas`}
        style={{ display: "inline-flex", gap: 2 }}
        onMouseLeave={() => setHover(0)}
      >
        {[1, 2, 3, 4, 5].map((n) => {
          const llena = n <= activo;
          const icono = <Star size={size} color={llena ? AMBAR : VACIA} fill={llena ? AMBAR : "none"} strokeWidth={1.8} />;
          if (!editable) return <span key={n} style={{ display: "inline-flex" }}>{icono}</span>;
          return (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={value === n}
              aria-label={`${n} ${n === 1 ? "estrella" : "estrellas"} · ${ETIQUETAS[n]}`}
              onClick={() => onChange(n)}
              onMouseEnter={() => setHover(n)}
              onFocus={() => setHover(n)}
              onBlur={() => setHover(0)}
              style={{ background: "none", border: "none", padding: 2, cursor: "pointer", display: "inline-flex", borderRadius: 6 }}
            >
              {icono}
            </button>
          );
        })}
      </span>
      {mostrarEtiqueta && activo ? (
        <span style={{ fontSize: 13, fontWeight: 700, color: "#8C5A00" }}>{ETIQUETAS[activo]}</span>
      ) : null}
    </span>
  );
}
