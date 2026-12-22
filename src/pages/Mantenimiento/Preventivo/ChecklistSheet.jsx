import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, MinusCircle, Wrench, Ban, CloudOff } from "lucide-react";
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
  subirFotoEnRuta,
} from "../../../services/mantenimiento/preventivoApi";
import {
  alCambiarCola,
  encolar,
  esErrorDeRed,
  pendientesDeEjecucion,
  prepararFoto,
} from "../../../services/mantenimiento/colaOffline";
import { CamaraInput, FotoMini } from "./Foto";
import { fmtDuracion, segundosChecklist } from "./tiempos";

/**
 * Checklist de un mantenimiento preventivo. Cada línea se marca OK, No aplica
 * o Requiere trabajo. Si el plan exige foto, "OK" abre la cámara y la línea se
 * guarda con la foto. "Requiere trabajo" pide qué hay que hacer (y la foto) y
 * crea una OT; esa línea se cierra sola cuando la OT se finaliza.
 *
 * Sin internet la foto y la respuesta quedan en la cola del navegador
 * (services/mantenimiento/colaOffline.js): la línea se ve «Pendiente de envío»
 * y se puede seguir con las demás; se envían solas al volver la conexión.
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
  const [locales, setLocales] = useState({}); // itemId -> entrada de la cola sin enviar
  const [ahora, setAhora] = useState(() => Date.now());

  // Reloj para la duración en vivo mientras el checklist está en curso.
  const enCurso = Boolean(open && ej?.iniciada_at && ej?.estado !== "completada" && ej?.estado !== "omitida");
  useEffect(() => {
    if (!enCurso) return undefined;
    const ya = setTimeout(() => setAhora(Date.now()), 0);
    const t = setInterval(() => setAhora(Date.now()), 15000);
    return () => {
      clearTimeout(ya);
      clearInterval(t);
    };
  }, [enCurso]);

  // Respuestas en cola de este checklist; al vaciarse (se enviaron) recarga.
  useEffect(() => {
    if (!open || !ejecucionId) return undefined;
    let vivo = true;
    let antes = -1;
    const leer = async () => {
      const m = await pendientesDeEjecucion(ejecucionId).catch(() => ({}));
      if (!vivo) return;
      const n = Object.keys(m).length;
      setLocales(m);
      if (antes > n && navigator.onLine) {
        cargarRef.current?.();
        onChanged?.();
      }
      antes = n;
    };
    leer();
    const quitar = alCambiarCola(leer);
    return () => {
      vivo = false;
      quitar();
    };
  }, [open, ejecucionId, onChanged]);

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
  const cargarRef = useRef(cargar);
  cargarRef.current = cargar;

  useEffect(() => {
    setTrabajo(null);
    setOmitir(null);
    if (open) cargar();
    else setEj(null);
  }, [open, cargar]);

  const exigeFoto = ej?.plan?.exige_foto !== false;

  /** Guarda la respuesta (y la foto) en la cola para enviarla con internet. */
  async function guardarSinRed(item, resultado, extra, foto, at) {
    await encolar({
      tipo: "responder",
      payload: { itemId: item.id, resultado, ...extra, at },
      foto,
      etiqueta: `${ej?.titulo || "Checklist"} · ${item.descripcion}`,
      ejecucionId,
    });
    setTrabajo(null);
    toast.warning("Sin internet: la respuesta quedó guardada en este dispositivo y se enviará sola al volver la conexión.");
  }

  async function responder(item, resultado, extra = {}, foto = null) {
    setGuardando(item.id);
    // Hora real de la respuesta (la de la foto si la hay): con internet lento o
    // sin él, la base la usa en vez de la hora en que llegó.
    const at = foto?.at || new Date().toISOString();
    try {
      if (!navigator.onLine) {
        await guardarSinRed(item, resultado, extra, foto, at);
        return;
      }
      if (foto) await subirFotoEnRuta(foto.ruta, foto.blob);
      const r = await responderItem({ itemId: item.id, resultado, ...extra, at, ...(foto ? { fotoPath: foto.ruta } : {}) });
      if (r?.ot) toast.success(`Se creó la ${r.ot} para "${item.descripcion}".`);
      if (r?.estado === "completada") toast.success("Checklist completado. ¡Listo!");
      setTrabajo(null);
      await cargar();
      onChanged?.();
    } catch (e) {
      if (esErrorDeRed(e)) {
        try {
          await guardarSinRed(item, resultado, extra, foto, at);
        } catch (e2) {
          toast.error(`No se pudo guardar sin conexión: ${e2.message}`);
        }
      } else {
        toast.error(e.message);
      }
    } finally {
      setGuardando(null);
    }
  }

  /** Abre la cámara; al volver con la foto la prepara (sin red) y ejecuta `luego(foto)`. */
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
      const foto = await prepararFoto(scope, "ejecuciones", ejecucionId, file);
      await p.luego(foto);
    } catch (e) {
      toast.error(e.message);
      setGuardando(null);
    }
  }

  function marcar(item, resultado) {
    if (resultado === "ok" && exigeFoto && !item.foto_path) {
      pedirFoto(item, (foto) => responder(item, "ok", {}, foto));
      return;
    }
    responder(item, resultado);
  }

  function crearOt(item) {
    const extra = { nota: trabajo.nota, prioridad: trabajo.prioridad, fotoPath: trabajo.foto };
    if (exigeFoto && !trabajo.foto && !item.foto_path) {
      pedirFoto(item, (foto) => responder(item, "requiere_trabajo", extra, foto));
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
  const hechas =
    ej?.items?.filter((i) => (locales[i.id]?.payload.resultado || i.resultado) !== "pendiente").length || 0;
  const enCola = Object.keys(locales).length;
  const segChecklist = segundosChecklist(ej, ahora);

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
              {segChecklist != null ? (
                <span style={styles.duracion} title="Desde la primera línea respondida">
                  {ej.estado === "completada" ? "Duración" : "En curso"}: {fmtDuracion(segChecklist)}
                </span>
              ) : null}
            </div>
            <div style={styles.progreso} aria-label={`${hechas} de ${total} revisadas`}>
              <div style={{ ...styles.barra, width: `${total ? (hechas / total) * 100 : 0}%` }} />
            </div>
            <div style={styles.meta}>{hechas} de {total} revisadas</div>

            {enCola ? (
              <div style={styles.avisoCola}>
                <CloudOff size={16} />
                {enCola === 1 ? "1 respuesta guardada" : `${enCola} respuestas guardadas`} en este dispositivo,
                esperando internet. Se envían solas; no borrés los datos del navegador.
              </div>
            ) : null}

            {!puedeLlenar && !cerrado ? (
              <div style={styles.aviso}>
                Solo el asignado, el encargado del área o quien tenga el permiso «Llenar cualquier checklist» puede llenarlo.
              </div>
            ) : null}

            <div style={styles.lista}>
              {ej.items.map((it) => {
                const local = locales[it.id];
                const resultado = local?.payload.resultado || it.resultado;
                const r = RESULTADO_ITEM[resultado] || RESULTADO_ITEM.pendiente;
                // Una línea en cola no se vuelve a marcar hasta que se envíe.
                const bloqueada = Boolean(local) || ["requiere_trabajo", "resuelto"].includes(it.resultado);
                const enTrabajo = trabajo?.itemId === it.id;
                const ocupado = guardando === it.id;
                return (
                  <div key={it.id} style={{ ...styles.item, ...(resultado === "pendiente" ? {} : styles.itemHecho) }}>
                    <div style={styles.itemTop}>
                      <span style={styles.itemTexto}>{it.descripcion}</span>
                      <StatusPill tone={r.tone} icon={null}>{r.label}</StatusPill>
                      {local ? (
                        <StatusPill tone="warn" icon={null}>Pendiente de envío</StatusPill>
                      ) : null}
                    </div>

                    {local ? (
                      <div style={styles.detalle}>
                        {local.foto ? <FotoMini blob={local.foto.blob} /> : null}
                        {local.payload.nota ? <div style={styles.nota}>{local.payload.nota}</div> : null}
                      </div>
                    ) : it.foto_path || it.nota ? (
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
  duracion: { color: theme.TEXT, fontWeight: 900, fontSize: theme.FS_SM, marginLeft: "auto" },
  avisoCola: {
    display: "flex",
    alignItems: "center",
    gap: 8,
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
