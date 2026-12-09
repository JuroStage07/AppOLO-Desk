import React, { useMemo, useState } from "react";
import { Field } from "../../../components/ui";
import { etiquetaPersona } from "../../../services/mantenimiento/preventivoApi";

const OTRA = "__otra__";
const EQUIPO = "__equipo__";

/**
 * Select de persona: muestra el equipo de mantenimiento (`usuarios`) y, con
 * «+ Otra persona…», toda la bodega (`todos`). Si el valor actual no es del
 * equipo, igual aparece para no perderlo. Las personas ausentes se ven con su
 * fecha de regreso.
 */
export default function PersonaSelect({ value, onChange, usuarios = [], todos = [], vacio = "Sin asignar", disabled = false }) {
  const [otra, setOtra] = useState(false);

  const opciones = useMemo(() => {
    const base = otra ? todos : usuarios;
    if (value && !base.some((u) => u.id === value)) {
      const actual = [...todos, ...usuarios].find((u) => u.id === value);
      if (actual) return [actual, ...base];
    }
    return base;
  }, [otra, usuarios, todos, value]);

  return (
    <Field.Select
      value={value || ""}
      disabled={disabled}
      onChange={(e) => {
        const v = e.target.value;
        if (v === OTRA) return setOtra(true);
        if (v === EQUIPO) return setOtra(false);
        onChange(v);
      }}
    >
      <option value="">{vacio}</option>
      {opciones.map((u) => <option key={u.id} value={u.id}>{etiquetaPersona(u)}</option>)}
      {otra
        ? <option value={EQUIPO}>← Solo el equipo de mantenimiento</option>
        : todos.length > usuarios.length ? <option value={OTRA}>+ Otra persona de la bodega…</option> : null}
    </Field.Select>
  );
}
