import React, { useEffect, useState } from "react";
import { Play, Eye, CheckCircle2, XOctagon, Users } from "lucide-react";
import {
  Sheet,
  Field,
  PrimaryButton,
  SecondaryButton,
  StatusPill,
  useToast,
  theme,
} from "../../../components/ui";
import { ESTADO_OT, asignarOt, cambiarEstadoOt, fechaCorta } from "../../../services/mantenimiento/preventivoApi";

function Dato({ label, value }) {
  return (
    <div style={styles.dato}>
      <span style={styles.datoLabel}>{label}</span>
      <span style={styles.datoValue}>{value || "—"}</span>
    </div>
  );
}

/**
 * Detalle de una OT de Supabase: asignar responsables, moverla de estado y
 * finalizarla. Si viene de un checklist preventivo, al finalizarla la línea
 * del checklist se cierra sola.
 */
export default function OtSheet({ open, ot, usuarios, acceso, miId, onClose, onChanged }) {
  const toast = useToast();
  const [nota, setNota] = useState("");
  const [responsables, setResponsables] = useState([]);
  const [prioridad, setPrioridad] = useState("media");
  const [anular, setAnular] = useState(false);
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!open || !ot) return;
    setNota("");
    setAnular(false);
    setResponsables(ot.responsables || []);
    setPrioridad(ot.prioridad || "media");
  }, [open, ot]);

  if (!ot) return null;
  const abierta = ["solicitada", "en_proceso", "en_revision"].includes(ot.estado);
  const esResponsable = Boolean(miId && (ot.responsables || []).includes(miId));
  const puedeMover = acceso.gestionar || esResponsable;
  const nombre = (id) => usuarios.find((u) => u.id === id)?.nombre || "Usuario";

  async function hacer(fn, ok) {
    setGuardando(true);
    try {
      await fn();
      toast.success(ok);
      onChanged?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(false);
    }
  }

  const mover = (estado, ok) => hacer(() => cambiarEstadoOt({ otId: ot.id, estado, nota }), ok);

  return (
    <Sheet open={open} onClose={onClose} title={`${ot.numero_formateado} · ${ot.titulo}`} maxWidth={680}>
      <Sheet.Body>
        <div style={styles.header}>
          <StatusPill tone={ESTADO_OT[ot.estado]?.tone} icon={null}>{ESTADO_OT[ot.estado]?.label}</StatusPill>
          <span style={styles.meta}>
            {ot.origen === "preventivo" ? "Desde checklist preventivo" : "Manual"} · creada {fechaCorta(ot.created_at)}
          </span>
        </div>

        <div style={styles.grid}>
          <Dato label="Ámbito" value={{ infraestructura: "Infraestructura", equipo: "Equipo", general: "General" }[ot.ambito]} />
          <Dato label="Dónde" value={ot.zona?.nombre || [ot.equipo?.codigo, ot.equipo?.nombre].filter(Boolean).join(" · ") || ot.lugar} />
          <Dato label="Prioridad" value={{ alta: "Alta", media: "Media", baja: "Baja" }[ot.prioridad]} />
          <Dato label="Solicitó" value={ot.solicitante_nombre} />
        </div>
        {ot.descripcion ? <div style={styles.desc}>{ot.descripcion}</div> : null}
        {ot.notas ? <div style={styles.notas}><strong>Notas:</strong> {ot.notas}</div> : null}
        {ot.anulada_motivo ? <div style={styles.notas}><strong>Anulada:</strong> {ot.anulada_motivo}</div> : null}

        {abierta && acceso.gestionar ? (
          <>
            <Field label="Responsables" hint="Podés elegir varios (en computadora: Ctrl + clic). Reciben un aviso.">
              <Field.Select multiple value={responsables} style={{ minHeight: 120 }}
                onChange={(e) => setResponsables([...e.target.selectedOptions].map((o) => o.value))}>
                {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
              </Field.Select>
            </Field>
            <Field label="Prioridad">
              <Field.Select value={prioridad} onChange={(e) => setPrioridad(e.target.value)}>
                <option value="alta">Alta</option>
                <option value="media">Media</option>
                <option value="baja">Baja</option>
              </Field.Select>
            </Field>
            <SecondaryButton icon={Users} loading={guardando}
              onClick={() => hacer(() => asignarOt({ otId: ot.id, responsables, prioridad }), "Responsables actualizados.")}>
              Guardar responsables
            </SecondaryButton>
          </>
        ) : (ot.responsables || []).length ? (
          <Dato label="Responsables" value={(ot.responsables || []).map(nombre).join(", ")} />
        ) : null}

        {abierta && (puedeMover || acceso.finalizar || acceso.eliminar) ? (
          <Field label={anular ? "Motivo de anulación" : "Nota (opcional)"} required={anular}
            hint={anular ? "Mínimo 10 caracteres." : "Queda en las notas de la OT."}>
            <Field.Textarea value={nota} onChange={(e) => setNota(e.target.value)} />
          </Field>
        ) : null}
      </Sheet.Body>

      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        {abierta && anular ? (
          <>
            <SecondaryButton onClick={() => setAnular(false)}>Volver</SecondaryButton>
            <PrimaryButton icon={XOctagon} loading={guardando} disabled={nota.trim().length < 10}
              style={{ background: theme.DANGER, borderColor: theme.DANGER }}
              onClick={() => mover("anulada", "OT anulada.")}>
              Anular OT
            </PrimaryButton>
          </>
        ) : (
          <>
            {abierta && puedeMover && ot.estado === "solicitada" ? (
              <PrimaryButton icon={Play} loading={guardando} onClick={() => mover("en_proceso", "OT en proceso.")}>
                Iniciar
              </PrimaryButton>
            ) : null}
            {abierta && puedeMover && ot.estado === "en_proceso" ? (
              <SecondaryButton icon={Eye} loading={guardando} onClick={() => mover("en_revision", "OT enviada a revisión.")}>
                Enviar a revisión
              </SecondaryButton>
            ) : null}
            {abierta && acceso.finalizar ? (
              <PrimaryButton icon={CheckCircle2} loading={guardando}
                onClick={() => mover("finalizada", ot.ejecucion_item_id
                  ? "OT finalizada. La línea del checklist quedó resuelta."
                  : "OT finalizada.")}>
                Finalizar
              </PrimaryButton>
            ) : null}
            {abierta && acceso.eliminar && !ot.ejecucion_item_id ? (
              <SecondaryButton icon={XOctagon} style={{ color: theme.DANGER }} onClick={() => setAnular(true)}>
                Anular
              </SecondaryButton>
            ) : null}
            <SecondaryButton onClick={onClose}>Cerrar</SecondaryButton>
          </>
        )}
      </Sheet.Actions>
    </Sheet>
  );
}

const styles = {
  header: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
  meta: { color: theme.SLATE, fontWeight: 800, fontSize: theme.FS_SM },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 },
  dato: { display: "grid", gap: 2, padding: "8px 10px", borderRadius: theme.RADIUS_SM, background: theme.SURFACE_INSET },
  datoLabel: { color: theme.SLATE, fontWeight: 800, fontSize: theme.FS_XS },
  datoValue: { color: theme.TEXT, fontWeight: 900, fontSize: theme.FS_SM },
  desc: { color: theme.TEXT, fontWeight: 700, fontSize: theme.FS_BASE, whiteSpace: "pre-wrap" },
  notas: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_SM, whiteSpace: "pre-wrap" },
};
