import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, MinusCircle, Wrench, Ban } from "lucide-react";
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
  subirFoto,
} from "../../../services/mantenimiento/preventivoApi";
import { CamaraInput, FotoMini } from "./Foto";

/**
 * Checklist de un mantenimiento preventivo. Cada línea se marca OK, No aplica
 * o Requiere trabajo. Si el plan exige foto, "OK" abre la cámara y la línea se
 * guarda con la foto. "Requiere trabajo" pide qué hay que hacer (y la foto) y
 * crea una OT; esa línea se cierra sola cuando la OT se finaliza.
 */
export default function ChecklistSheet({ open, ejecucionId, scope, puedeLlenar, puedeOmitir, onClose, onChanged, onAbrirOt }) {
  const toast = useToast();
  const camara = useRef(null);
  const pendiente = useRef(null); // { item, resultado, extra } esperando la foto
  const [ej, setEj] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState(null); // id de la línea en curso
  const [trabajo, setTrabajo] = useState(null); // { itemId, nota, prioridad, foto }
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

  const exigeFoto = ej?.plan?.exige_foto !== false;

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

  /** Abre la cámara; al volver con la foto la sube y ejecuta `luego(ruta)`. */
  function pedirFoto(item, luego) {
    pendiente.current = { item, luego };
    camara.current?.click();
  }

  async function alTomarFoto(file) {
    const p = pendiente.current;
    pendiente.current = null;
    if (!p) return;
    setGuardando(p.item.id);
    try {
      const ruta = await subirFoto(scope, "ejecuciones", ejecucionId, file);
      await p.luego(ruta);
    } catch (e) {
      toast.error(e.message);
      setGuardando(null);
    }
  }

  function marcar(item, resultado) {
    if (resultado === "ok" && exigeFoto && !item.foto_path) {
      pedirFoto(item, (ruta) => responder(item, "ok", { fotoPath: ruta }));
      return;
    }
    responder(item, resultado);
  }

  function crearOt(item) {
    const extra = { nota: trabajo.nota, prioridad: trabajo.prioridad, fotoPath: trabajo.foto };
    if (exigeFoto && !trabajo.foto && !item.foto_path) {
      pedirFoto(item, (ruta) => responder(item, "requiere_trabajo", { ...extra, fotoPath: ruta }));
      return;
    }
    responder(item, "requiere_trabajo", extra);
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
      <CamaraInput ref={camara} onFoto={alTomarFoto} />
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
                {ej.tipo === "equipo" ? "Equipo" : "Infraestructura"} · {fechaCorta(ej.fecha_programada)}
                {!cerrado && cuando ? ` · ${cuando.texto}` : ""}
                {exigeFoto ? " · foto en cada línea" : ""}
              </span>
            </div>
            <div style={styles.progreso} aria-label={`${hechas} de ${total} revisadas`}>
              <div style={{ ...styles.barra, width: `${total ? (hechas / total) * 100 : 0}%` }} />
            </div>
            <div style={styles.meta}>{hechas} de {total} revisadas</div>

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
                const ocupado = guardando === it.id;
                return (
                  <div key={it.id} style={{ ...styles.item, ...(it.resultado === "pendiente" ? {} : styles.itemHecho) }}>
                    <div style={styles.itemTop}>
                      <span style={styles.itemTexto}>{it.descripcion}</span>
                      <StatusPill tone={r.tone} icon={null}>{r.label}</StatusPill>
                    </div>

                    {it.foto_path || it.nota ? (
                      <div style={styles.detalle}>
                        <FotoMini ruta={it.foto_path} expirada={it.foto_expirada} />
                        {it.nota ? <div style={styles.nota}>{it.nota}</div> : null}
                      </div>
                    ) : null}
                    {it.ot ? (
                      <button type="button" style={styles.ot} onClick={() => onAbrirOt?.(it.ot.id)}>
                        {it.ot.numero_formateado} · {ESTADO_OT[it.ot.estado]?.label || it.ot.estado}
                        {it.resultado === "requiere_trabajo" ? " — se cierra sola al finalizar la OT ›" : " ›"}
                      </button>
                    ) : null}

                    {editable && !bloqueada && !enTrabajo ? (
                      <div style={styles.botones}>
                        <SecondaryButton size="sm" icon={exigeFoto && !it.foto_path ? Camera : CheckCircle2} loading={ocupado}
                          onClick={() => marcar(it, "ok")}
                          style={it.resultado === "ok" ? styles.activo : undefined}>
                          OK
                        </SecondaryButton>
                        <SecondaryButton size="sm" icon={Wrench} disabled={ocupado}
                          onClick={() => setTrabajo({ itemId: it.id, nota: "", prioridad: "media", foto: null })}>
                          Requiere trabajo
                        </SecondaryButton>
                        <SecondaryButton size="sm" icon={MinusCircle} disabled={ocupado}
                          onClick={() => marcar(it, "no_aplica")}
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
                          <PrimaryButton size="sm" icon={exigeFoto && !it.foto_path ? Camera : Wrench} loading={ocupado}
                            disabled={trabajo.nota.trim().length < 5}
                            onClick={() => crearOt(it)}>
                            {exigeFoto && !it.foto_path ? "Foto y crear OT" : "Crear OT"}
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
  progreso: { height: 8, borderRadius: 999, background: theme.SURFACE_INSET, overflow: "hidden" },
  barra: { height: "100%", background: theme.ACCENT, borderRadius: 999, transition: "width .3s" },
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
  itemHecho: { background: theme.SURFACE_INSET },
  itemTop: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 },
  itemTexto: { color: theme.TEXT, fontWeight: 900, fontSize: theme.FS_MD },
  detalle: { display: "flex", gap: 10, alignItems: "flex-start" },
  nota: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_SM },
  ot: {
    justifySelf: "start",
    background: "none",
    border: 0,
    padding: 0,
    cursor: "pointer",
    textAlign: "left",
    color: theme.ACCENT,
    fontWeight: 900,
    fontSize: theme.FS_SM,
  },
  botones: { display: "flex", gap: 8, flexWrap: "wrap" },
  activo: { borderColor: theme.ACCENT, color: theme.ACCENT },
  trabajo: { display: "grid", gap: 8, paddingTop: 4 },
};
