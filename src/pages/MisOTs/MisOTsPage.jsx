import React, { useContext, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Clock,
  MapPin,
  MessageSquare,
  Star,
  UserCog,
  Wrench,
} from "lucide-react";
import { AuthCtx } from "../../auth/AuthProvider";
import {
  Badge,
  Brand,
  Card,
  Chip,
  ChipsRow,
  Container,
  EmptyState,
  ErrorState,
  GhostButton,
  Hero,
  KpiCard,
  KpiGrid,
  Main,
  PrimaryButton,
  Sheet,
  Shell,
  Spinner,
  StatusPill,
  Topbar,
  useToast,
} from "../../components/ui";
import { ACCENT, BORDER, MUTED, SLATE, SURFACE_INSET, TEXT } from "../../styles/theme";
import {
  COMENTARIO_MAX,
  OT_ESTADOS,
  calificarOt,
  escucharMisOts,
  listarSubtareas,
} from "../../services/otSeguimiento";
import { fechasPorEstado, porCalificar, puedeCalificar } from "../../utils/otSeguimientoCore";
import Estrellas from "./Estrellas";
import MisOtsAviso from "../../components/ui/MisOtsAviso";

const TONO_ESTADO = {
  Solicitada: "neutral",
  "En proceso": "warn",
  "En revisión": "accent",
  Finalizada: "ok",
};

const fmt = (d) =>
  d
    ? d.toLocaleString("es-CR", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "";


function Pasos({ ot, compacto = false }) {
  const idx = Math.max(0, OT_ESTADOS.indexOf(ot.estado));
  const fechas = fechasPorEstado(ot);
  return (
    <ol
      aria-label={`Estado: ${ot.estado}`}
      style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6, listStyle: "none", padding: 0, margin: 0 }}
    >
      {OT_ESTADOS.map((e, i) => {
        const hecho = i <= idx;
        const actual = i === idx;
        return (
          <li key={e} aria-current={actual ? "step" : undefined} style={{ minWidth: 0 }}>
            <div
              style={{
                height: 6,
                borderRadius: 999,
                background: hecho ? ACCENT : BORDER,
                opacity: hecho && !actual ? 0.55 : 1,
              }}
            />
            <div
              style={{
                marginTop: 6,
                fontSize: 12,
                fontWeight: actual ? 800 : 600,
                color: hecho ? TEXT : MUTED,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {e}
            </div>
            {!compacto && hecho && fechas[e] ? (
              <div style={{ fontSize: 11, color: SLATE }}>{fmt(fechas[e])}</div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function FormCalificar({ ot, nombre, onListo }) {
  const toast = useToast();
  const [estrellas, setEstrellas] = useState(0);
  const [comentario, setComentario] = useState("");
  const [enviando, setEnviando] = useState(false);

  const enviar = async () => {
    if (!estrellas) {
      toast.error("Elegí de 1 a 5 estrellas.");
      return;
    }
    setEnviando(true);
    try {
      await calificarOt(ot.id, { estrellas, comentario, nombre });
      toast.success("¡Gracias! Tu calificación quedó registrada.");
      onListo?.();
    } catch (e) {
      const msg = /permission|insufficient/i.test(String(e?.message || e))
        ? "No se pudo guardar: la OT ya fue calificada o todavía no está finalizada."
        : e?.message || "No se pudo guardar la calificación.";
      toast.error(msg);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ fontWeight: 800, color: TEXT }}>¿Cómo quedó el trabajo?</div>
      <Estrellas value={estrellas} onChange={setEstrellas} size={30} mostrarEtiqueta disabled={enviando} />
      <label style={{ display: "grid", gap: 6 }}>
        <span style={{ fontSize: 13, color: SLATE, fontWeight: 600 }}>Comentario (opcional)</span>
        <textarea
          value={comentario}
          onChange={(e) => setComentario(e.target.value.slice(0, COMENTARIO_MAX))}
          rows={3}
          placeholder="¿Quedó bien? ¿Algo que mejorar?"
          disabled={enviando}
          style={{
            width: "100%",
            boxSizing: "border-box",
            borderRadius: 10,
            border: `1px solid ${BORDER}`,
            padding: 10,
            font: "inherit",
            resize: "vertical",
          }}
        />
        <span style={{ fontSize: 11, color: MUTED, textAlign: "right" }}>
          {comentario.length}/{COMENTARIO_MAX}
        </span>
      </label>
      <div>
        <PrimaryButton icon={Star} onClick={enviar} disabled={enviando || !estrellas}>
          {enviando ? "Enviando…" : "Enviar calificación"}
        </PrimaryButton>
      </div>
      <div style={{ fontSize: 12, color: MUTED }}>Solo se puede calificar una vez.</div>
    </div>
  );
}

function DetalleOt({ ot, nombre }) {
  const [subtareas, setSubtareas] = useState(null);

  useEffect(() => {
    let vivo = true;
    listarSubtareas(ot.id)
      .then((s) => vivo && setSubtareas(s))
      .catch(() => vivo && setSubtareas([]));
    return () => {
      vivo = false;
    };
  }, [ot.id]);

  const hechas = (subtareas || []).filter((s) => /complet|hech|final|done/i.test(String(s.status || ""))).length;

  // Si la OT espera calificación, el formulario va arriba (antes del detalle).
  const pendiente = puedeCalificar(ot);
  const bloqueCalificacion = (
    <section
      style={{
        background: SURFACE_INSET,
        borderRadius: 12,
        padding: 14,
        ...(pendiente ? { border: `2px solid ${ACCENT}` } : null),
      }}
    >
      {ot.calificacion ? (
        <div style={{ display: "grid", gap: 6 }}>
          <div style={{ fontWeight: 800, color: TEXT }}>Tu calificación</div>
          <Estrellas value={ot.calificacion.estrellas} mostrarEtiqueta />
          {ot.calificacion.comentario ? (
            <p style={{ margin: 0, color: TEXT, whiteSpace: "pre-wrap" }}>«{ot.calificacion.comentario}»</p>
          ) : null}
          <div style={{ fontSize: 12, color: MUTED }}>{fmt(ot.calificacion.at)}</div>
        </div>
      ) : ot.estado === "Finalizada" ? (
        <FormCalificar ot={ot} nombre={nombre} />
      ) : (
        <div style={{ color: SLATE, fontSize: 13 }}>
          Cuando la OT se finalice vas a poder calificar el trabajo. Te avisamos en la campana y en la app.
        </div>
      )}
    </section>
  );

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <StatusPill tone={TONO_ESTADO[ot.estado] || "neutral"}>{ot.estado}</StatusPill>
        {ot.prioridad ? <Badge>Prioridad: {ot.prioridad}</Badge> : null}
        {ot.nro ? <Badge>OT #{ot.nro}</Badge> : null}
      </div>

      {pendiente ? bloqueCalificacion : null}

      <Pasos ot={ot} />

      <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "6px 12px", margin: 0, fontSize: 14 }}>
        {ot.lugar ? (<><dt style={dt}>Lugar</dt><dd style={dd}>{ot.lugar}</dd></>) : null}
        {ot.tipo ? (<><dt style={dt}>Tipo</dt><dd style={dd}>{ot.tipo}</dd></>) : null}
        <dt style={dt}>Técnico</dt>
        <dd style={dd}>{ot.tecnicos.length ? ot.tecnicos.join(", ") : "Sin asignar todavía"}</dd>
        <dt style={dt}>Solicitada</dt>
        <dd style={dd}>{fmt(ot.creadaAt) || "—"}</dd>
        {ot.tiempoRespuesta ? (<><dt style={dt}>Tiempo</dt><dd style={dd}>{ot.tiempoRespuesta}</dd></>) : null}
      </dl>

      {ot.descripcion ? (
        <section>
          <div style={secTitle}>Lo que pediste</div>
          <p style={{ margin: 0, whiteSpace: "pre-wrap", color: TEXT }}>{ot.descripcion}</p>
        </section>
      ) : null}

      <section>
        <div style={secTitle}>
          Tareas del técnico{subtareas?.length ? ` · ${hechas}/${subtareas.length}` : ""}
        </div>
        {subtareas == null ? (
          <Spinner />
        ) : subtareas.length === 0 ? (
          <div style={{ color: MUTED, fontSize: 13 }}>Todavía no hay tareas registradas.</div>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
            {subtareas.map((s) => (
              <li key={s.id} style={{ color: TEXT, fontSize: 14 }}>
                {s.title} <span style={{ color: SLATE, fontSize: 12 }}>· {s.status || "pendiente"}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {ot.notas ? (
        <section>
          <div style={secTitle}>Notas</div>
          <p style={{ margin: 0, whiteSpace: "pre-wrap", color: TEXT }}>{ot.notas}</p>
        </section>
      ) : null}

      {!pendiente ? bloqueCalificacion : null}
    </div>
  );
}

const dt = { color: SLATE, fontWeight: 600 };
const dd = { margin: 0, color: TEXT };
const secTitle = { fontSize: 12, fontWeight: 800, color: SLATE, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 6 };

const FILTROS = [
  { key: "abiertas", label: "Abiertas", fn: (o) => o.estado !== "Finalizada" },
  { key: "calificar", label: "Por calificar", fn: porCalificar },
  { key: "finalizadas", label: "Finalizadas", fn: (o) => o.estado === "Finalizada" },
  { key: "todas", label: "Todas", fn: () => true },
];

export default function MisOTsPage() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user, profile } = useContext(AuthCtx) || {};
  const uid = user?.uid || null;
  const nombre = profile?.displayName || user?.displayName || "";

  const [ots, setOts] = useState(null);
  const [error, setError] = useState("");
  const [filtroElegido, setFiltro] = useState(null);

  useEffect(
    () =>
      escucharMisOts(
        uid,
        (l) => {
          setError("");
          setOts(l);
        },
        (e) => setError(e?.message || "No se pudieron cargar tus OTs.")
      ),
    [uid]
  );

  const abiertaId = params.get("ot");
  const abierta = useMemo(() => (ots || []).find((o) => o.id === abiertaId) || null, [ots, abiertaId]);

  const conteos = useMemo(() => {
    const l = ots || [];
    return {
      abiertas: l.filter((o) => o.estado !== "Finalizada").length,
      revision: l.filter((o) => o.estado === "En revisión").length,
      finalizadas: l.filter((o) => o.estado === "Finalizada").length,
      calificar: l.filter(porCalificar).length,
    };
  }, [ots]);

  // Filtro inicial: el de la URL (?f=), si no lo que más importa: primero lo
  // que espera calificación, luego lo abierto y si no hay nada abierto, todo.
  const filtroUrl = FILTROS.some((x) => x.key === params.get("f")) ? params.get("f") : null;
  const filtro =
    filtroElegido ||
    filtroUrl ||
    ((abierta && puedeCalificar(abierta)) || conteos.calificar > 0
      ? "calificar"
      : conteos.abiertas > 0 || !ots?.length
        ? "abiertas"
        : "todas");

  const visibles = useMemo(() => {
    const f = FILTROS.find((x) => x.key === filtro) || FILTROS[0];
    return (ots || []).filter(f.fn);
  }, [ots, filtro]);

  const abrir = (id) => {
    const p = new URLSearchParams(params);
    p.set("ot", id);
    setParams(p, { replace: false });
  };
  const cerrar = () => {
    const p = new URLSearchParams(params);
    p.delete("ot");
    setParams(p, { replace: true });
  };

  return (
    <Shell>
      <Topbar>
        <Brand icon={ClipboardList} title="Mis OTs" subtitle="Seguimiento de tus solicitudes" onClick={() => nav("/")} />
        <Topbar.Right>
          <GhostButton icon={ArrowLeft} onClick={() => nav("/")}>
            Inicio
          </GhostButton>
        </Topbar.Right>
      </Topbar>

      <Main>
        <Container>
          <Hero
            kicker="Órdenes de trabajo"
            title="Mis OTs"
            subtitle="Las órdenes de trabajo que solicitaste: en qué estado van, quién las atiende y, al finalizar, cómo quedó el trabajo."
            badge={<Badge icon={Wrench}>Solicitante</Badge>}
          />

          {error ? (
            <ErrorState title="No se pudieron cargar tus OTs" description={error} />
          ) : ots == null ? (
            <div style={{ padding: 40, display: "grid", placeItems: "center" }}>
              <Spinner />
            </div>
          ) : (
            <>
              <MisOtsAviso style={{ marginBottom: 16 }} />

              <KpiGrid min={140}>
                <KpiCard label="Abiertas" value={conteos.abiertas} icon={Clock} />
                <KpiCard label="En revisión" value={conteos.revision} icon={UserCog} />
                <KpiCard label="Finalizadas" value={conteos.finalizadas} icon={CheckCircle2} />
                <KpiCard label="Por calificar" value={conteos.calificar} icon={Star} accent={conteos.calificar > 0} />
              </KpiGrid>

              <ChipsRow style={{ margin: "18px 0 12px" }}>
                {FILTROS.map((f) => (
                  <Chip key={f.key} active={filtro === f.key} onClick={() => setFiltro(f.key)}>
                    {f.label}
                    {f.key === "calificar" && conteos.calificar ? ` (${conteos.calificar})` : ""}
                  </Chip>
                ))}
              </ChipsRow>

              {visibles.length === 0 ? (
                <EmptyState
                  icon={ClipboardList}
                  title={
                    !ots.length
                      ? "Todavía no solicitaste OTs"
                      : filtro === "calificar"
                        ? "No tenés OTs por calificar"
                        : "Nada en este filtro"
                  }
                  description={
                    ots.length
                      ? filtro === "calificar"
                        ? "Cuando terminen una de tus OTs te avisamos y aparece aquí. Las finalizadas antes del 14 de diciembre las podés calificar desde «Finalizadas»."
                        : "Probá con otro filtro."
                      : "Cuando crees una orden de trabajo (desde Desk o la app), vas a ver aquí cómo avanza."
                  }
                />
              ) : (
                <div style={{ display: "grid", gap: 12 }}>
                  {visibles.map((ot) => (
                    <Card key={ot.id} hoverable padding={16} onClick={() => abrir(ot.id)} style={{ cursor: "pointer" }}>
                      <div style={{ display: "grid", gap: 12 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
                          <div style={{ minWidth: 0, flex: "1 1 220px" }}>
                            <div style={{ fontWeight: 800, color: TEXT, fontSize: 16 }}>
                              {ot.nro ? `#${ot.nro} · ` : ""}
                              {ot.nombre || "Orden de trabajo"}
                            </div>
                            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", color: SLATE, fontSize: 13, marginTop: 4 }}>
                              {ot.lugar ? (
                                <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                                  <MapPin size={14} /> {ot.lugar}
                                </span>
                              ) : null}
                              <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                                <UserCog size={14} /> {ot.tecnicos.length ? ot.tecnicos.join(", ") : "Sin asignar"}
                              </span>
                              <span>{fmt(ot.creadaAt)}</span>
                            </div>
                          </div>
                          <StatusPill tone={TONO_ESTADO[ot.estado] || "neutral"}>{ot.estado}</StatusPill>
                        </div>

                        <Pasos ot={ot} compacto />

                        {ot.calificacion ? (
                          <div style={{ display: "flex", gap: 8, alignItems: "center", color: SLATE, fontSize: 13 }}>
                            <Estrellas value={ot.calificacion.estrellas} size={16} />
                            {ot.calificacion.comentario ? (
                              <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                                <MessageSquare size={14} /> {ot.calificacion.comentario.slice(0, 80)}
                              </span>
                            ) : null}
                          </div>
                        ) : puedeCalificar(ot) ? (
                          <div>
                            <PrimaryButton
                              icon={Star}
                              onClick={(e) => {
                                e.stopPropagation();
                                abrir(ot.id);
                              }}
                            >
                              Calificar el trabajo
                            </PrimaryButton>
                          </div>
                        ) : null}
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </>
          )}
        </Container>
      </Main>

      <Sheet
        open={!!abierta}
        onClose={cerrar}
        title={abierta ? `${abierta.nro ? `#${abierta.nro} · ` : ""}${abierta.nombre || "Orden de trabajo"}` : ""}
      >
        {abierta ? (
          <Sheet.Body>
            <DetalleOt key={abierta.id} ot={abierta} nombre={nombre} />
          </Sheet.Body>
        ) : null}
      </Sheet>
    </Shell>
  );
}
