import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, MinusCircle, Wrench, Ban } from "lucide-react";
import {
  Sheet,
  Field,
  PrimaryButton,
  SecondaryButton,
  StatusPill,
  Spinner,
  useToast,
  theme,
} from "../../../components/ui";
import {
  ESTADO_EJECUCION,
  RESULTADO_ITEM,
  ESTADO_OT,
  cuandoToca,
  fechaCorta,
  obtenerEjecucion,
  responderItem,
  omitirEjecucion,
} from "../../../services/mantenimiento/preventivoApi";

/**
 * Checklist de un mantenimiento preventivo. Cada línea se marca OK, No aplica
 * o Requiere trabajo. "Requiere trabajo" pide qué hay que hacer y crea una OT;
 * esa línea se cierra sola cuando la OT se finaliza.
 */
export default function ChecklistSheet({ open, ejecucionId, puedeLlenar, puedeOmitir, onClose, onChanged }) {
  const toast = useToast();
  const [ej, setEj] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState(null); // id de la línea en curso
  const [trabajo, setTrabajo] = useState(null); // { itemId, nota, prioridad }
  const [omitir, setOmitir] = useState(null); // motivo

  const cargar = useCallback(async () => {
    if (!ejecucionId) return;
    setCargando(true);
    try {
      const data = await obtenerEjecucion(ejecucionId);
      if (data?.items) data.items.sort((a, b) => a.orden - b.orden);
      setEj(data);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setCargando(false);
    }
  }, [ejecucionId, toast]);

  useEffect(() => {
    setTrabajo(null);
    setOmitir(null);
    if (open) cargar();
    else setEj(null);
  }, [open, cargar]);

  async function responder(item, resultado, extra = {}) {
    setGuardando(item.id);
    try {
      const r = await responderItem({ itemId: item.id, resultado, ...extra });
      if (r?.ot) toast.success(`Se creó la ${r.ot} para "${item.descripcion}".`);
      if (r?.estado === "completada") toast.success("Checklist completado. ¡Listo!");
      setTrabajo(null);
      await cargar();
      onChanged?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(null);
    }
  }

  async function confirmarOmitir() {
    try {
      await omitirEjecucion({ ejecucionId, motivo: omitir });
      toast.success("Checklist omitido. El plan pasó a la próxima fecha.");
      onChanged?.();
      onClose?.();
    } catch (e) {
      toast.error(e.message);
    }
  }

  const cerrado = ej && ["completada", "omitida"].includes(ej.estado);
  const editable = Boolean(ej && !cerrado && puedeLlenar);
  const cuando = ej ? cuandoToca(ej.fecha_programada) : null;
  const total = ej?.items?.length || 0;
  const hechas = ej?.items?.filter((i) => i.resultado !== "pendiente").length || 0;

  return (
    <Sheet open={open} onClose={onClose} title={ej?.titulo || "Checklist"} maxWidth={720}>
      <Sheet.Body>
        {cargando && !ej ? (
          <div style={styles.center}><Spinner /></div>
        ) : ej ? (
          <>
            <div style={styles.header}>
              <StatusPill tone={ESTADO_EJECUCION[ej.estado]?.tone} icon={null}>
                {ESTADO_EJECUCION[ej.estado]?.label || ej.estado}
              </StatusPill>
              <span style={styles.meta}>
                {ej.tipo === "equipo" ? "Equipo" : "Infraestructura"} · Programado {fechaCorta(ej.fecha_programada)}
                {!cerrado && cuando ? ` · ${cuando.texto}` : ""} · {hechas}/{total} revisadas
              </span>
            </div>

            {!puedeLlenar && !cerrado ? (
              <div style={styles.aviso}>
                Solo el asignado, el encargado del área o quien tenga el permiso «Llenar cualquier checklist» puede llenarlo.
              </div>
            ) : null}

            <div style={styles.lista}>
              {ej.items.map((it) => {
                const r = RESULTADO_ITEM[it.resultado] || RESULTADO_ITEM.pendiente;
                const bloqueada = ["requiere_trabajo", "resuelto"].includes(it.resultado);
                const enTrabajo = trabajo?.itemId === it.id;
                return (
                  <div key={it.id} style={styles.item}>
                    <div style={styles.itemTop}>
                      <span style={styles.itemTexto}>{it.descripcion}</span>
                      <StatusPill tone={r.tone} icon={null}>{r.label}</StatusPill>
                    </div>

                    {it.nota ? <div style={styles.nota}>{it.nota}</div> : null}
                    {it.ot ? (
                      <div style={styles.ot}>
                        {it.ot.numero_formateado} · {ESTADO_OT[it.ot.estado]?.label || it.ot.estado}
                        {it.resultado === "requiere_trabajo" ? " — la línea se cierra sola al finalizar la OT" : ""}
                      </div>
                    ) : null}

                    {editable && !bloqueada && !enTrabajo ? (
                      <div style={styles.botones}>
                        <SecondaryButton size="sm" icon={CheckCircle2} loading={guardando === it.id}
                          onClick={() => responder(it, "ok")}
                          style={it.resultado === "ok" ? styles.activo : undefined}>
                          OK
                        </SecondaryButton>
                        <SecondaryButton size="sm" icon={Wrench} disabled={guardando === it.id}
                          onClick={() => setTrabajo({ itemId: it.id, nota: "", prioridad: "media" })}>
                          Requiere trabajo
                        </SecondaryButton>
                        <SecondaryButton size="sm" icon={MinusCircle} disabled={guardando === it.id}
                          onClick={() => responder(it, "no_aplica")}
                          style={it.resultado === "no_aplica" ? styles.activo : undefined}>
                          No aplica
                        </SecondaryButton>
                      </div>
                    ) : null}

                    {enTrabajo ? (
                      <div style={styles.trabajo}>
                        <Field label="¿Qué hay que trabajar?" required hint="Se crea una OT con esta descripción.">
                          <Field.Textarea
                            value={trabajo.nota}
                            onChange={(e) => setTrabajo({ ...trabajo, nota: e.target.value })}
                            placeholder="Ej.: corrosión en la base del rack 4, lijar y pintar."
                          />
                        </Field>
                        <Field label="Prioridad">
                          <Field.Select
                            value={trabajo.prioridad}
                            onChange={(e) => setTrabajo({ ...trabajo, prioridad: e.target.value })}
                          >
                            <option value="alta">Alta</option>
                            <option value="media">Media</option>
                            <option value="baja">Baja</option>
                          </Field.Select>
                        </Field>
                        <div style={styles.botones}>
                          <SecondaryButton size="sm" onClick={() => setTrabajo(null)}>Cancelar</SecondaryButton>
                          <PrimaryButton size="sm" icon={Wrench} loading={guardando === it.id}
                            disabled={trabajo.nota.trim().length < 5}
                            onClick={() => responder(it, "requiere_trabajo", { nota: trabajo.nota, prioridad: trabajo.prioridad })}>
                            Crear OT
                          </PrimaryButton>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {omitir !== null ? (
              <Field label="Motivo para omitir este checklist" required hint="Mínimo 10 caracteres. El plan pasa a la próxima fecha.">
                <Field.Textarea value={omitir} onChange={(e) => setOmitir(e.target.value)} />
              </Field>
            ) : null}
          </>
        ) : null}
      </Sheet.Body>

      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        {omitir !== null ? (
          <>
            <SecondaryButton onClick={() => setOmitir(null)}>Volver</SecondaryButton>
            <PrimaryButton icon={Ban} disabled={omitir.trim().length < 10} onClick={confirmarOmitir}
              style={{ background: theme.DANGER, borderColor: theme.DANGER }}>
              Omitir checklist
            </PrimaryButton>
          </>
        ) : (
          <>
            {puedeOmitir && ej && ["pendiente", "en_curso"].includes(ej.estado) ? (
              <SecondaryButton icon={Ban} onClick={() => setOmitir("")}>Omitir</SecondaryButton>
            ) : null}
            <SecondaryButton onClick={onClose}>Cerrar</SecondaryButton>
          </>
        )}
      </Sheet.Actions>
    </Sheet>
  );
}

const styles = {
  center: { display: "grid", placeItems: "center", padding: 24 },
  header: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
  meta: { color: theme.SLATE, fontWeight: 800, fontSize: theme.FS_SM },
  aviso: {
    background: theme.WARN_BG,
    border: `1px solid ${theme.WARN_BORDER}`,
    borderRadius: theme.RADIUS_MD,
    padding: "8px 12px",
    fontWeight: 700,
    fontSize: theme.FS_SM,
  },
  lista: { display: "grid", gap: 10 },
  item: {
    display: "grid",
    gap: 8,
    padding: 12,
    borderRadius: theme.RADIUS_MD,
    border: `1px solid ${theme.BORDER}`,
    background: theme.SURFACE,
  },
  itemTop: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 },
  itemTexto: { color: theme.TEXT, fontWeight: 900, fontSize: theme.FS_MD || 15 },
  nota: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_SM },
  ot: { color: theme.ACCENT, fontWeight: 900, fontSize: theme.FS_SM },
  botones: { display: "flex", gap: 8, flexWrap: "wrap" },
  activo: { borderColor: theme.ACCENT, color: theme.ACCENT },
  trabajo: { display: "grid", gap: 8, paddingTop: 4 },
};
