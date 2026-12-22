import React, { forwardRef, useEffect, useRef, useState } from "react";
import { ImageOff } from "lucide-react";
import { theme } from "../../../components/ui";
import { urlFoto } from "../../../services/mantenimiento/preventivoApi";

/** Miniatura de una foto guardada en el dispositivo (aún sin subir). */
function FotoLocal({ blob, size }) {
  const img = useRef(null);
  useEffect(() => {
    const u = URL.createObjectURL(blob);
    if (img.current) img.current.src = u;
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return (
    <span style={{ ...styles.mini, width: size, height: size }} title="Foto guardada en este dispositivo, sin enviar">
      <img ref={img} alt="Foto sin enviar" style={styles.img} />
    </span>
  );
}

/**
 * Miniatura de una foto de evidencia (URL firmada). Toca para abrir en grande.
 * Con `blob` muestra una foto local que todavía no se subió (cola sin conexión).
 */
export function FotoMini({ ruta, expirada, size = 72, blob }) {
  if (blob) return <FotoLocal blob={blob} size={size} />;
  return <FotoRemota ruta={ruta} expirada={expirada} size={size} />;
}

function FotoRemota({ ruta, expirada, size }) {
  // URL firmada guardada junto a su ruta: si cambia la ruta, la vieja no se usa.
  const [firmada, setFirmada] = useState({ ruta: null, url: null });
  useEffect(() => {
    let vivo = true;
    if (ruta && !expirada) urlFoto(ruta).then((u) => vivo && setFirmada({ ruta, url: u }));
    return () => {
      vivo = false;
    };
  }, [ruta, expirada]);
  const url = firmada.ruta === ruta ? firmada.url : null;

  if (!ruta) return null;
  if (expirada) {
    return (
      <span style={{ ...styles.vacia, width: size, height: size }} title="Las fotos se guardan 30 días">
        <ImageOff size={18} />
        <span style={styles.vaciaTxt}>Foto vencida</span>
      </span>
    );
  }
  return (
    <a href={url || undefined} target="_blank" rel="noreferrer" style={{ ...styles.mini, width: size, height: size }}>
      {url ? <img src={url} alt="Foto de evidencia" style={styles.img} /> : null}
    </a>
  );
}

/**
 * Input oculto que abre la cámara trasera del celular (o el selector de
 * archivos en la computadora). Se dispara con ref.current.click().
 */
export const CamaraInput = forwardRef(function CamaraInput({ onFoto }, ref) {
  return (
    <input
      ref={ref}
      type="file"
      accept="image/*"
      capture="environment"
      style={{ display: "none" }}
      onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (f) onFoto(f);
      }}
    />
  );
});

const styles = {
  mini: {
    display: "inline-block",
    borderRadius: theme.RADIUS_SM,
    overflow: "hidden",
    border: `1px solid ${theme.BORDER}`,
    background: theme.SURFACE_INSET,
    flexShrink: 0,
  },
  img: { width: "100%", height: "100%", objectFit: "cover", display: "block" },
  vacia: {
    display: "inline-grid",
    placeItems: "center",
    alignContent: "center",
    gap: 2,
    borderRadius: theme.RADIUS_SM,
    border: `1px dashed ${theme.BORDER}`,
    color: theme.SLATE,
    flexShrink: 0,
  },
  vaciaTxt: { fontSize: 10, fontWeight: 800 },
};
