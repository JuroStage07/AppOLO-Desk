import React, { useEffect, useMemo, useRef, useState } from "react";
import { Camera, CheckCircle2, ClipboardCheck, Eye, Play, UserPlus, Users, XOctagon } from "lucide-react";
import {
  Sheet,
  Field,
  PrimaryButton,
  SecondaryButton,
  GhostButton,
  StatusPill,
  useToast,
  theme,
} from "../../../components/ui";
import {
  ESTADO_OT,
  asignarOt,
  cambiarEstadoOt,
  etiquetaPersona,
  fechaCorta,
  subirFotoEnRuta,
} from "../../../services/mantenimiento/preventivoApi";
import { CamaraInput, FotoMini } from "./Foto";
import { encolar, esErrorDeRed, prepararFoto } from "../../../services/mantenimiento/colaOffline";

function Dato({ label, value }) {
  return (
    <div style={styles.dato}>
      <span style={styles.datoLabel}>{label}</span>
      <span style={styles.datoValue}>{value || "—"}</span>
    </div>
  );
}

function duracion(desde, hasta) {
  if (!desde || !hasta) return null;
  const min = Math.round((new Date(hasta) - new Date(desde)) / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h ${min % 60} min` : `${Math.round(h / 24)} días`;
}

/**
 * Detalle de una OT: responsables, prioridad, mover de estado y finalizar (con
 * foto de cierre opcional). Si viene de un checklist preventivo, muestra la
 * foto de la revisión y un acceso al checklist; al finalizarla la línea del
 * checklist se cierra sola. `finalizar` abre directo el paso de cierre (lo usa
 * el tablero al soltar la tarjeta en "Finalizada").
 */
export default function OtSheet({ open, ot, usuarios, todos = [], acceso, miId, scope, finalizar = false, onClose, onChanged, onAbrirChecklist }) {
  const toast = useToast();
  const camara = useRef(null);
  const [nota, setNota] = useState("");
  const [responsables, setResponsables] = useState([]);
  const [prioridad, setPrioridad] = useState("media");
  const [busca, setBusca] = useState("");
  const [verTodos, setVerTodos] = useState(false);
  const [modo, setModo] = useState(null); // null | "anular" | "finalizar"
  const [foto, setFoto] = useState(null); // { ruta, blob, subida } — la foto se sube al confirmar
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!open || !ot) return;
    setNota("");
    setBusca("");
    setVerTodos(false);
    setFoto(null);
    setModo(finalizar ? "finalizar" : null);
    setResponsables(ot.responsables || []);
    setPrioridad(ot.prioridad || "media");
  }, [open, ot, finalizar]);

  const usuariosFiltrados = useMemo(() => {
    const q = busca.trim().toLowerCase();
    // Equipo de mantenimiento; con «+ Agregar a otra persona», toda la bodega.
    // Los ya elegidos aparecen siempre aunque no sean del equipo.
    const base = verTodos ? todos : usuarios;
    const extra = todos.filter((u) => responsables.includes(u.id) && !base.some((b) => b.id === u.id));
    const todosLista = [...base, ...extra];
    const lista = q ? todosLista.filter((u) => (u.nombre || "").toLowerCase().includes(q)) : todosLista;
    // Los ya elegidos primero.
    return [...lista].sort((a, b) => Number(responsables.includes(b.id)) - Number(responsables.includes(a.id)));
  }, [usuarios, todos, verTodos, busca, responsables]);

  if (!ot) return null;
  const abierta = ["solicitada", "en_proceso", "en_revision"].includes(ot.estado);
  const esResponsable = Boolean(miId && (ot.responsables || []).includes(miId));
  const puedeMover = acceso.gestionar || esResponsable;
  const nombre = (id) => [...usuarios, ...todos].find((u) => u.id === id)?.nombre || "Usuario";
  const cambiaronResp =
    JSON.stringify([...responsables].sort()) !== JSON.stringify([...(ot.responsables || [])].sort()) ||
    prioridad !== ot.prioridad;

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

  // Sin internet el cambio (y la foto) queda en la cola del dispositivo y se
  // envía solo al volver la conexión (services/mantenimiento/colaOffline.js).
  async function mover(estado, ok, f = null) {
    setGuardando(true);
    const payload = { otId: ot.id, estado, nota };
    try {
      if (!navigator.onLine) throw new Error("Failed to fetch");
      if (f && !f.subida) {
        await subirFotoEnRuta(f.ruta, f.blob);
        f.subida = true;
      }
      await cambiarEstadoOt({ ...payload, fotoPath: f?.ruta });
      toast.success(ok);
      onChanged?.();
    } catch (e) {
      if (!esErrorDeRed(e)) {
        toast.error(e.message);
      } else {
        try {
          await encolar({
            tipo: "ot_estado",
            payload,
            foto: f ? { ruta: f.ruta, blob: f.blob } : null,
            etiqueta: `${ot.numero_formateado || "OT"} → ${estado}`,
          });
          toast.warning("Sin internet: el cambio quedó guardado en este dispositivo y se enviará solo al volver la conexión.");
          onClose?.();
        } catch (e2) {
          toast.error(`No se pudo guardar sin conexión: ${e2.message}`);
        }
      }
    } finally {
      setGuardando(false);
    }
  }

  async function alTomarFoto(file) {
    setGuardando(true);
    try {
      // Comprimir y fijar la ruta no necesita red: la foto se sube al confirmar.
      setFoto({ ...(await prepararFoto(scope, "ots", ot.id, file)), subida: false });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={`${ot.numero_formateado} · ${ot.titulo}`} maxWidth={680}>
      <CamaraInput ref={camara} onFoto={alTomarFoto} />
      <Sheet.Body>
        <div style={styles.header}>
          <StatusPill tone={ESTADO_OT[ot.estado]?.tone} icon={null}>{ESTADO_OT[ot.estado]?.label}</StatusPill>
          <span style={styles.meta}>
            {ot.origen === "preventivo" ? "Desde checklist preventivo" : "Manual"} · creada {fechaCorta(ot.created_at)}
            {duracion(ot.iniciada_at, ot.finalizada_at) ? ` · trabajo: ${duracion(ot.iniciada_at, ot.finalizada_at)}` : ""}
          </span>
        </div>

        <div style={styles.grid}>
          <Dato label="Ámbito" value={{ infraestructura: "Infraestructura", equipo: "Equipo", general: "General" }[ot.ambito]} />
          <Dato label="Dónde" value={ot.zona?.nombre || [ot.equipo?.codigo, ot.equipo?.nombre].filter(Boolean).join(" · ") || ot.lugar} />
          <Dato label="Prioridad" value={{ alta: "Alta", media: "Media", baja: "Baja" }[ot.prioridad]} />
          <Dato label="Solicitó" value={ot.solicitante_nombre} />
        </div>
        {ot.descripcion ? <div style={styles.desc}>{ot.descripcion}</div> : null}

        {ot.item?.foto_path || ot.foto_cierre_path ? (
          <div style={styles.fotos}>
            {ot.item?.foto_path ? (
              <div style={styles.fotoCol}>
                <FotoMini ruta={ot.item.foto_path} expirada={ot.item.foto_expirada} size={96} />
                <span style={styles.fotoTxt}>Revisión</span>
              </div>
            ) : null}
            {ot.foto_cierre_path ? (
              <div style={styles.fotoCol}>
                <FotoMini ruta={ot.foto_cierre_path} expirada={ot.foto_expirada} size={96} />
                <span style={styles.fotoTxt}>Cierre</span>
              </div>
            ) : null}
          </div>
        ) : null}

        {ot.item?.ejecucion_id ? (
          <button type="button" style={styles.link} onClick={() => onAbrirChecklist?.(ot.item.ejecucion_id)}>
            <ClipboardCheck size={14} /> Ver el checklist de origen ({ot.item.descripcion}) ›
          </button>
        ) : null}
        {ot.notas ? <div style={styles.notas}><strong>Notas:</strong> {ot.notas}</div> : null}
        {ot.anulada_motivo ? <div style={styles.notas}><strong>Anulada:</strong> {ot.anulada_motivo}</div> : null}

        {(ot.cubre || []).length ? (
          <Dato label="Cobertura"
            value={(ot.cubre || []).map((c) => `${nombre(c.a)} cubre a ${nombre(c.de)}`).join(" · ")} />
        ) : null}

        {abierta && acceso.gestionar && !modo ? (
          <>
            <Field label={`Responsables (${responsables.length})`}
              hint="Equipo de mantenimiento. Reciben un aviso y el jefe de mantenimiento recibe copia.">
              <Field.Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar persona…" />
            </Field>
            <div style={styles.personas}>
              {usuariosFiltrados.map((u) => {
                const marcado = responsables.includes(u.id);
                // Ausente: no se le puede asignar (si ya estaba, se puede quitar).
                const bloqueado = Boolean(u.ausente_hasta) && !marcado;
                return (
                  <label key={u.id} style={{ ...styles.persona, ...(bloqueado ? styles.personaAusente : null) }}
                    title={bloqueado ? "Está ausente: asigná a su suplente u otra persona." : undefined}>
                    <input
                      type="checkbox"
                      checked={marcado}
                      disabled={bloqueado}
                      onChange={(e) =>
                        setResponsables((r) => (e.target.checked ? [...r, u.id] : r.filter((x) => x !== u.id)))
                      }
                    />
                    {etiquetaPersona(u)}
                  </label>
                );
              })}
              {!usuariosFiltrados.length ? <span style={styles.meta}>Sin coincidencias.</span> : null}
            </div>
            {todos.length > usuarios.length ? (
              <GhostButton size="sm" icon={verTodos ? Users : UserPlus} onClick={() => setVerTodos((v) => !v)}>
                {verTodos ? "Ver solo el equipo de mantenimiento" : "+ Agregar a otra persona"}
              </GhostButton>
            ) : null}
            <Field label="Prioridad">
              <Field.Select value={prioridad} onChange={(e) => setPrioridad(e.target.value)}>
                <option value="alta">Alta</option>
                <option value="media">Media</option>
                <option value="baja">Baja</option>
              </Field.Select>
            </Field>
            {cambiaronResp ? (
              <SecondaryButton icon={Users} loading={guardando}
                onClick={() => hacer(() => asignarOt({ otId: ot.id, responsables, prioridad }), "Responsables actualizados.")}>
                Guardar responsables y prioridad
              </SecondaryButton>
            ) : null}
          </>
        ) : (ot.responsables || []).length ? (
          <Dato label="Responsables" value={(ot.responsables || []).map(nombre).join(", ")} />
        ) : null}

        {abierta && modo === "finalizar" ? (
          <div style={styles.cierre}>
            <strong>Finalizar la OT</strong>
            <div style={styles.fotos}>
              {foto ? <FotoMini blob={foto.blob} size={96} /> : null}
              <SecondaryButton icon={Camera} loading={guardando} onClick={() => camara.current?.click()}>
                {foto ? "Cambiar foto" : "Foto del trabajo terminado"}
              </SecondaryButton>
            </div>
          </div>
        ) : null}

        {abierta && (puedeMover || acceso.finalizar || acceso.eliminar) ? (
          <Field label={modo === "anular" ? "Motivo de anulación" : "Nota (opcional)"} required={modo === "anular"}
            hint={modo === "anular" ? "Mínimo 10 caracteres." : "Queda en las notas de la OT."}>
            <Field.Textarea value={nota} onChange={(e) => setNota(e.target.value)} />
          </Field>
        ) : null}
      </Sheet.Body>

      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        {abierta && modo === "anular" ? (
          <>
            <SecondaryButton onClick={() => setModo(null)}>Volver</SecondaryButton>
            <PrimaryButton icon={XOctagon} loading={guardando} disabled={nota.trim().length < 10}
              style={{ background: theme.DANGER, borderColor: theme.DANGER }}
              onClick={() => mover("anulada", "OT anulada.")}>
              Anular OT
            </PrimaryButton>
          </>
        ) : abierta && modo === "finalizar" ? (
          <>
            <SecondaryButton onClick={() => (finalizar ? onClose?.() : setModo(null))}>Volver</SecondaryButton>
            <PrimaryButton icon={CheckCircle2} loading={guardando}
              onClick={() => mover("finalizada", ot.ejecucion_item_id
                ? "OT finalizada. La línea del checklist quedó resuelta."
                : "OT finalizada.", foto)}>
              Confirmar cierre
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
              <PrimaryButton icon={CheckCircle2} onClick={() => setModo("finalizar")}>Finalizar</PrimaryButton>
            ) : null}
            {abierta && acceso.eliminar && !ot.ejecucion_item_id ? (
              <SecondaryButton icon={XOctagon} style={{ color: theme.DANGER }} onClick={() => setModo("anular")}>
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
  fotos: { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" },
  fotoCol: { display: "grid", gap: 4, justifyItems: "center" },
  fotoTxt: { color: theme.SLATE, fontWeight: 800, fontSize: theme.FS_XS },
  link: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    justifySelf: "start",
    background: "none",
    border: 0,
    padding: 0,
    cursor: "pointer",
    color: theme.ACCENT,
    fontWeight: 900,
    fontSize: theme.FS_SM,
    textAlign: "left",
  },
  personas: {
    display: "grid",
    gap: 2,
    // Alto fijo: dentro del panel (grid) una lista con overflow se encogía a 0.
    height: 220,
    flexShrink: 0,
    alignContent: "start",
    overflowY: "auto",
    border: `1px solid ${theme.BORDER}`,
    borderRadius: theme.RADIUS_MD,
    padding: 6,
  },
  personaAusente: { opacity: 0.55, cursor: "not-allowed" },
  persona: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "8px 6px",
    fontWeight: 700,
    fontSize: theme.FS_BASE,
    color: theme.TEXT,
    cursor: "pointer",
  },
  cierre: {
    display: "grid",
    gap: 8,
    padding: 12,
    borderRadius: theme.RADIUS_MD,
    border: `1px solid ${theme.BORDER}`,
    background: theme.SURFACE_INSET,
  },
};
