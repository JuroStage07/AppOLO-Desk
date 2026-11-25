import React, { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { Sheet, Field, PrimaryButton, SecondaryButton, useToast, theme } from "../../../components/ui";
import { guardarZona } from "../../../services/mantenimiento/preventivoApi";

/** Crear / editar una zona de infraestructura (ej.: "Zona 1 · Mezzanine"). */
export default function ZonaSheet({ open, zona, usuarios, puedeBorrar = false, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ nombre: "", descripcion: "", encargadoId: "", activo: true });
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!open) return;
    setF({
      nombre: zona?.nombre || "",
      descripcion: zona?.descripcion || "",
      encargadoId: zona?.encargado_id || "",
      activo: zona ? zona.activo : true,
    });
  }, [open, zona]);

  async function guardar() {
    if (f.nombre.trim().length < 2) return toast.info("Ponele un nombre a la zona.");
    setGuardando(true);
    try {
      await guardarZona({ id: zona?.id, ...f });
      toast.success("Zona guardada.");
      onSaved?.();
    } catch (e) {
      toast.error(/duplicate|unique/i.test(e.message) ? "Ya existe una zona con ese nombre." : e.message);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={zona ? "Editar zona" : "Nueva zona"} maxWidth={560}>
      <Sheet.Body>
        <Field label="Nombre" required>
          <Field.Input value={f.nombre} placeholder="Ej.: Zona 1 · Mezzanine"
            onChange={(e) => setF({ ...f, nombre: e.target.value })} />
        </Field>
        <Field label="Descripción">
          <Field.Textarea value={f.descripcion} placeholder="Qué incluye esta zona (opcional)"
            onChange={(e) => setF({ ...f, descripcion: e.target.value })} />
        </Field>
        <Field label="Encargado del área" hint="Recibe los avisos de todos los planes de esta zona.">
          <Field.Select value={f.encargadoId} onChange={(e) => setF({ ...f, encargadoId: e.target.value })}>
            <option value="">Sin encargado</option>
            {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
          </Field.Select>
        </Field>
        {zona && (puedeBorrar || !zona.activo) ? (
          <label style={styles.check}>
            <input type="checkbox" checked={f.activo} onChange={(e) => setF({ ...f, activo: e.target.checked })} /> Zona activa
          </label>
        ) : null}
      </Sheet.Body>
      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        <SecondaryButton onClick={onClose} disabled={guardando}>Cancelar</SecondaryButton>
        <PrimaryButton icon={Save} loading={guardando} onClick={guardar}>Guardar zona</PrimaryButton>
      </Sheet.Actions>
    </Sheet>
  );
}

const styles = {
  check: { display: "flex", gap: 8, alignItems: "center", fontWeight: 700, fontSize: theme.FS_SM, color: theme.TEXT },
};
