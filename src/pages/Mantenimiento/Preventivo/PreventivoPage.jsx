import React, { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft, Bell, RefreshCw, CalendarClock, ClipboardCheck, Cog, Building2, Lock, MapPin, Plus, Wrench, History, UserCheck,
  BarChart3, Columns3, List, Users,
} from "lucide-react";
import {
  Brand, Card, Chip, ChipsRow, Container, EmptyState, ErrorState, GhostButton, Hero, KpiCard, KpiGrid, Main,
  PrimaryButton, RowCard, SecondaryButton, Shell, Skeleton, Spinner, StatusPill, Topbar, useToast, theme,
} from "../../../components/ui";
import useCan from "../../../hooks/useCan";
import { AuthCtx } from "../../../auth/AuthProvider";
import { functions } from "../../../firebase";
import useOtAccess from "../../../hooks/useOtAccess";
import { useSupabaseAuth } from "../../../contexts/SupabaseAuthContext";
import {
  ESTADO_EJECUCION, ESTADO_OT, cuandoToca, etiquetaFrecuencia, fechaCorta,
  listarAlertas, listarEjecuciones, listarEquipos, listarOts, listarPlanes, listarZonas,
  marcarAlertasLeidas, suscribirCambios, usuariosBodega, cambiarEstadoOt,
} from "../../../services/mantenimiento/preventivoApi";
import ChecklistSheet from "./ChecklistSheet";
import PlanSheet from "./PlanSheet";
import ZonaSheet from "./ZonaSheet";
import OtSheet from "./OtSheet";
import OtTablero from "./OtTablero";
import AnalisisPanel from "./AnalisisPanel";
import EquipoPanel from "./EquipoPanel";

const TABS = [
  { key: "hacer", label: "Por hacer", icon: ClipboardCheck },
  { key: "planes", label: "Planes", icon: CalendarClock },
  { key: "zonas", label: "Zonas", icon: MapPin },
  { key: "ots", label: "OTs", icon: Wrench },
  { key: "equipo", label: "Equipo", icon: Users },
  { key: "analisis", label: "Análisis", icon: BarChart3 },
  { key: "historial", label: "Historial", icon: History },
];

const esEscritorio = () => typeof window !== "undefined" && window.matchMedia?.("(min-width: 900px)").matches;

/**
 * Mantenimiento preventivo (Supabase). Infraestructura por zonas y equipos con
 * la misma mecánica: plan → checklist cuando toca → OT por cada línea que
 * requiere trabajo → al finalizar la OT la línea (y el checklist) se cierran.
 */
export default function PreventivoPage() {
  const nav = useNavigate();
  const toast = useToast();
  const can = useCan();
  const ot = useOtAccess();
  const { configurado, sessionReady, hasSession, scopeComplete, sesionPropia, usarMiUsuario, supabaseUser, scope, loading: cargandoSesion, lastError } =
    useSupabaseAuth();
  const [params, setParams] = useSearchParams();

  const { role, permisos } = useContext(AuthCtx) || {};
  // "Borrar" (anular OTs, desactivar zonas/planes, quitar líneas): solo dev o
  // el permiso explícito otsEliminar. Mismo criterio que mant_puede_borrar().
  const puedeBorrar = role === "dev" || permisos?.otsEliminar === true;
  const accesoOt = useMemo(() => ({ ...ot, eliminar: puedeBorrar }), [ot, puedeBorrar]);
  const [sincronizando, setSincronizando] = useState(false);
  const puedeGestionar = can("mantPlanesGestionar");
  const puedeEjecutar = can("mantChecklistEjecutar");
  const miId = supabaseUser?.id || null;
  const listo = configurado && hasSession && scopeComplete && sesionPropia;

  const [tab, setTab] = useState("hacer");
  const [data, setData] = useState({ ejecuciones: [], cerradas: [], planes: [], zonas: [], equipos: [], ots: [], otsCerradas: [], alertas: [], usuarios: [], todos: [] });
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  // Quien no gestiona ve primero lo suyo.
  const [verMias, setVerMias] = useState(!puedeGestionar);
  const [vistaOts, setVistaOts] = useState(esEscritorio() ? "tablero" : "lista");
  const [otFinalizar, setOtFinalizar] = useState(false);
  const [checklist, setChecklist] = useState(null);
  const [plan, setPlan] = useState(undefined); // undefined = cerrado, null = nuevo
  const [tipoNuevo, setTipoNuevo] = useState("infraestructura");
  const [zona, setZona] = useState(undefined);
  const [otSel, setOtSel] = useState(null);

  const cargar = useCallback(async () => {
    if (!listo) {
      setCargando(false);
      return;
    }
    setError(null);
    try {
      const [ejecuciones, cerradas, planes, zonas, equipos, ots, otsCerradas, alertas, usuarios, todos] = await Promise.all([
        listarEjecuciones(),
        listarEjecuciones({ cerrados: true, limit: 50 }),
        listarPlanes(),
        listarZonas(),
        listarEquipos(),
        listarOts(),
        listarOts({ abiertas: false, limit: 50 }),
        listarAlertas(),
        usuariosBodega(),
        usuariosBodega(true),
      ]);
      setData({ ejecuciones, cerradas, planes, zonas, equipos, ots, otsCerradas, alertas, usuarios, todos });
    } catch (e) {
      setError(e);
    } finally {
      setCargando(false);
    }
  }, [listo]);

  useEffect(() => {
    if (sessionReady) cargar();
  }, [sessionReady, cargar]);

  useEffect(() => {
    if (!listo) return undefined;
    let t = null;
    const corte = suscribirCambios(() => {
      clearTimeout(t);
      t = setTimeout(cargar, 400);
    });
    return () => {
      clearTimeout(t);
      corte();
    };
  }, [listo, cargar]);

  // Nombres de todos (alguien asignado antes puede no ser de mantenimiento);
  // para asignar se ofrece el equipo de mantenimiento (data.usuarios) y, con
  // «+ Otra persona», toda la bodega (data.todos).
  const nombre = useCallback((id) => data.todos.find((u) => u.id === id)?.nombre || "", [data.todos]);

  const abrirOt = useCallback(
    (id, finalizar = false) => {
      const o = [...data.ots, ...data.otsCerradas].find((x) => x.id === id);
      if (o) {
        setChecklist(null);
        setOtFinalizar(finalizar);
        setOtSel(o);
      } else if (id) {
        toast.info("Esa OT ya no está en la lista.");
      }
    },
    [data.ots, data.otsCerradas, toast]
  );
  const abrirChecklist = useCallback((id) => {
    setOtSel(null);
    setChecklist({ id });
  }, []);

  // Enlaces desde notificaciones: ?ej=<checklist> o ?ot=<ot>.
  useEffect(() => {
    if (cargando || !listo) return;
    const ej = params.get("ej");
    const o = params.get("ot");
    if (!ej && !o) return;
    if (ej) abrirChecklist(ej);
    if (o) abrirOt(o);
    setParams({}, { replace: true });
  }, [cargando, listo, params, setParams, abrirChecklist, abrirOt]);

  const ejecucionesVista = useMemo(
    () => (verMias ? data.ejecuciones.filter((e) => e.asignado_id === miId || e.encargado_id === miId) : data.ejecuciones),
    [data.ejecuciones, verMias, miId]
  );
  const kpis = useMemo(() => {
    const k = { vencidos: 0, hoy: 0, proximos: 0 };
    for (const e of data.ejecuciones) {
      const c = cuandoToca(e.fecha_programada);
      if (c.tone === "danger") k.vencidos += 1;
      else if (c.texto === "Hoy") k.hoy += 1;
      else k.proximos += 1;
    }
    return k;
  }, [data.ejecuciones]);

  const puedeLlenar = (e) => Boolean(e && (puedeEjecutar || e.asignado_id === miId || e.encargado_id === miId));

  // Solo dev: copia perfiles (permisos/scope) y equipos de Firestore a Supabase.
  async function sincronizar() {
    setSincronizando(true);
    try {
      const p = await httpsCallable(functions, "perfilesSupabaseBackfill")({});
      const e = await httpsCallable(functions, "equiposSupabaseBackfill")({});
      const rp = p.data || {};
      const re = e.data || {};
      toast.success(
        `Perfiles: ${rp.actualizados} actualizados (${rp.sinFila} aún sin entrar a Supabase). Equipos: ${re.copiados} de ${re.equipos}.`
      );
      if (rp.errores?.length) toast.warning(`Errores en perfiles: ${rp.errores.length}`);
      cargar();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSincronizando(false);
    }
  }

  async function leerAlertas() {
    try {
      await marcarAlertasLeidas();
      cargar();
    } catch (e) {
      toast.error(e.message);
    }
  }

  // ─── Sin sesión propia ───────────────────────────────────────────────────
  function Acceso() {
    let titulo = "Conectando con Supabase…";
    let texto = "Abriendo tu sesión.";
    let accion = null;
    if (!configurado) {
      titulo = "Supabase no está configurado";
      texto = "Faltan las variables de entorno de Supabase.";
    } else if (hasSession && !sesionPropia) {
      titulo = "Estás con la sesión compartida del área de Desarrollo";
      texto = "Mantenimiento decide por persona (asignado, encargado, permisos). Cambiá a tu propio usuario.";
      accion = (
        <PrimaryButton icon={UserCheck} loading={cargandoSesion} onClick={() => usarMiUsuario().then(cargar)}>
          Usar mi usuario
        </PrimaryButton>
      );
    } else if (hasSession && !scopeComplete) {
      titulo = "Tu perfil no tiene bodega";
      texto = "Pedile al administrador que te asigne país, compañía y bodega.";
    } else if (!hasSession) {
      titulo = lastError ? "No se pudo abrir tu sesión de Supabase" : "Conectando con Supabase…";
      texto = lastError || "Abriendo tu sesión.";
      accion = lastError ? (
        <PrimaryButton icon={UserCheck} loading={cargandoSesion} onClick={() => usarMiUsuario().then(cargar)}>
          Reintentar
        </PrimaryButton>
      ) : <Spinner />;
    }
    return <EmptyState center icon={Lock} title={titulo} description={texto} action={accion} />;
  }

  // ─── Pestañas ────────────────────────────────────────────────────────────
  function PorHacer() {
    return (
      <div style={styles.stack}>
        <KpiGrid min={140} gap={10}>
          <KpiCard label="Vencidos" value={kpis.vencidos} icon={Bell} accent={kpis.vencidos > 0} />
          <KpiCard label="Para hoy" value={kpis.hoy} icon={CalendarClock} />
          <KpiCard label="Próximos" value={kpis.proximos} icon={ClipboardCheck} />
          <KpiCard label="OTs abiertas" value={data.ots.length} icon={Wrench} />
        </KpiGrid>
        <ChipsRow>
          <Chip active={!verMias} onClick={() => setVerMias(false)}>Todos</Chip>
          <Chip active={verMias} onClick={() => setVerMias(true)}>Solo los míos</Chip>
        </ChipsRow>
        {ejecucionesVista.length === 0 ? (
          <EmptyState center icon={ClipboardCheck} title="Nada pendiente"
            description="Cuando un plan llegue a sus días de aviso, su checklist aparece acá." />
        ) : (
          <div style={styles.list}>
            {ejecucionesVista.map((e) => {
              const c = cuandoToca(e.fecha_programada);
              const total = e.items?.length || 0;
              const hechas = e.items?.filter((i) => i.resultado !== "pendiente").length || 0;
              const quien = [
                e.asignado_id && `Le toca: ${nombre(e.asignado_id)}${e.cubre_a ? ` (cubre a ${nombre(e.cubre_a)})` : ""}`,
                e.encargado_id && `Encargado: ${nombre(e.encargado_id)}`,
              ]
                .filter(Boolean).join(" · ");
              return (
                <RowCard key={e.id}
                  title={e.titulo}
                  desc={`${e.tipo === "equipo" ? "Equipo" : "Infraestructura"} · ${fechaCorta(e.fecha_programada)} · ${hechas}/${total} revisadas${quien ? ` · ${quien}` : ""}`}
                  extra={
                    <div style={styles.pills}>
                      <StatusPill tone={c.tone} icon={null}>{c.texto}</StatusPill>
                      <StatusPill tone={ESTADO_EJECUCION[e.estado]?.tone} icon={null}>{ESTADO_EJECUCION[e.estado]?.label}</StatusPill>
                    </div>
                  }
                  onClick={() => setChecklist(e)}
                />
              );
            })}
          </div>
        )}
      </div>
    );
  }

  function Planes() {
    const grupos = [
      { tipo: "infraestructura", titulo: "Infraestructura", icon: Building2 },
      { tipo: "equipo", titulo: "Equipos", icon: Cog },
    ];
    return (
      <div style={styles.stack}>
        {puedeGestionar ? (
          <div style={styles.acciones}>
            <PrimaryButton icon={Plus} onClick={() => { setTipoNuevo("infraestructura"); setPlan(null); }}>Plan de infraestructura</PrimaryButton>
            <SecondaryButton icon={Plus} onClick={() => { setTipoNuevo("equipo"); setPlan(null); }}>Plan de equipo</SecondaryButton>
          </div>
        ) : null}
        {grupos.map((g) => {
          const lista = data.planes.filter((p) => p.tipo === g.tipo);
          return (
            <div key={g.tipo} style={styles.stack}>
              <div style={styles.grupo}><g.icon size={16} /> {g.titulo} ({lista.length})</div>
              {lista.length === 0 ? (
                <div style={styles.vacio}>Sin planes todavía.</div>
              ) : (
                <div style={styles.list}>
                  {lista.map((p) => (
                    <RowCard key={p.id}
                      title={`${p.nombre} · ${p.zona?.nombre || [p.equipo?.codigo, p.equipo?.nombre].filter(Boolean).join(" ")}`}
                      desc={`${etiquetaFrecuencia(p.frecuencia_dias)} · próxima ${fechaCorta(p.proxima_fecha)} · aviso ${p.dias_aviso} día(s) antes · ${(p.items || []).filter((i) => i.activo).length} líneas${p.asignado_id ? ` · Le toca: ${nombre(p.asignado_id)}` : ""}`}
                      extra={<StatusPill tone={p.activo ? "ok" : "neutral"} icon={null}>{p.activo ? "Activo" : "Inactivo"}</StatusPill>}
                      onClick={puedeGestionar ? () => setPlan(p) : undefined}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  function Zonas() {
    return (
      <div style={styles.stack}>
        {puedeGestionar ? (
          <div style={styles.acciones}>
            <PrimaryButton icon={Plus} onClick={() => setZona(null)}>Nueva zona</PrimaryButton>
          </div>
        ) : null}
        {data.zonas.length === 0 ? (
          <EmptyState center icon={MapPin} title="Sin zonas"
            description="Creá zonas como «Zona 1 · Mezzanine» y después sus planes de revisión." />
        ) : (
          <div style={styles.list}>
            {data.zonas.map((z) => {
              const n = data.planes.filter((p) => p.zona_id === z.id && p.activo).length;
              return (
                <RowCard key={z.id} title={z.nombre}
                  desc={`${z.encargado_id ? `Encargado: ${nombre(z.encargado_id)}` : "Sin encargado"} · ${n} plan(es) activo(s)${z.descripcion ? ` · ${z.descripcion}` : ""}`}
                  extra={<StatusPill tone={z.activo ? "ok" : "neutral"} icon={null}>{z.activo ? "Activa" : "Inactiva"}</StatusPill>}
                  onClick={puedeGestionar ? () => setZona(z) : undefined}
                />
              );
            })}
          </div>
        )}
      </div>
    );
  }

  function ListaOts({ ots, vacio }) {
    return ots.length === 0 ? (
      <div style={styles.vacio}>{vacio}</div>
    ) : (
      <div style={styles.list}>
        {ots.map((o) => (
          <RowCard key={o.id}
            title={`${o.numero_formateado} · ${o.titulo}`}
            desc={`${o.origen === "preventivo" ? "Preventivo" : "Manual"} · ${o.zona?.nombre || [o.equipo?.codigo, o.equipo?.nombre].filter(Boolean).join(" ") || o.lugar || "—"} · prioridad ${o.prioridad}${(o.responsables || []).length ? ` · ${(o.responsables || []).map(nombre).join(", ")}` : " · sin responsable"}`}
            meta={fechaCorta(o.created_at)}
            extra={<StatusPill tone={ESTADO_OT[o.estado]?.tone} icon={null}>{ESTADO_OT[o.estado]?.label}</StatusPill>}
            onClick={() => abrirOt(o.id)}
          />
        ))}
      </div>
    );
  }

  function Historial() {
    return (
      <div style={styles.stack}>
        <div style={styles.grupo}><ClipboardCheck size={16} /> Checklists cerrados</div>
        {data.cerradas.length === 0 ? <div style={styles.vacio}>Todavía no hay checklists cerrados.</div> : (
          <div style={styles.list}>
            {data.cerradas.map((e) => (
              <RowCard key={e.id} title={e.titulo}
                desc={`Programado ${fechaCorta(e.fecha_programada)} · cerrado ${fechaCorta(e.completada_at)}`}
                extra={<StatusPill tone={ESTADO_EJECUCION[e.estado]?.tone} icon={null}>{ESTADO_EJECUCION[e.estado]?.label}</StatusPill>}
                onClick={() => setChecklist(e)} />
            ))}
          </div>
        )}
        <div style={styles.grupo}><Wrench size={16} /> OTs cerradas</div>
        <ListaOts ots={data.otsCerradas} vacio="Todavía no hay OTs cerradas." />
      </div>
    );
  }

  let body;
  if (!sessionReady) body = <div style={styles.center}><Spinner /></div>;
  else if (!listo) body = <Acceso />;
  else if (cargando) body = <div style={styles.stack}><Skeleton height={44} /><Skeleton.Cards count={4} height={84} /></div>;
  else if (error) body = <ErrorState title="No se pudo cargar Mantenimiento preventivo" description={error.message} onRetry={cargar} />;
  else {
    body = (
      <div style={styles.stack}>
        {data.alertas.length ? (
          <Card padding={theme.SPACE_4} style={styles.alertas}>
            <div style={styles.alertasTop}>
              <strong><Bell size={16} style={{ verticalAlign: -3 }} /> Tenés {data.alertas.length} aviso(s)</strong>
              <GhostButton size="sm" onClick={leerAlertas}>Marcar como leídos</GhostButton>
            </div>
            <div style={styles.alertasLista}>
              {data.alertas.slice(0, 6).map((a) => (
                <button key={a.id} type="button" style={styles.alerta}
                  onClick={() => {
                    marcarAlertasLeidas(a.id).catch(() => {});
                    if (a.ejecucion_id) abrirChecklist(a.ejecucion_id);
                    else if (a.ot_id) abrirOt(a.ot_id);
                  }}>
                  {a.mensaje} <span style={styles.alertaIr}>Abrir ›</span>
                </button>
              ))}
            </div>
          </Card>
        ) : null}
        <ChipsRow>
          {TABS.map((t) => (
            <Chip key={t.key} active={tab === t.key} onClick={() => setTab(t.key)}>{t.label}</Chip>
          ))}
        </ChipsRow>
        {tab === "hacer" ? <PorHacer /> : null}
        {tab === "planes" ? <Planes /> : null}
        {tab === "zonas" ? <Zonas /> : null}
        {tab === "ots" ? (
          <div style={styles.stack}>
            <ChipsRow>
              <Chip active={vistaOts === "tablero"} onClick={() => setVistaOts("tablero")}>
                <Columns3 size={14} style={{ verticalAlign: -2, marginRight: 4 }} />Tablero
              </Chip>
              <Chip active={vistaOts === "lista"} onClick={() => setVistaOts("lista")}>
                <List size={14} style={{ verticalAlign: -2, marginRight: 4 }} />Lista
              </Chip>
            </ChipsRow>
            {vistaOts === "tablero" ? (
              <OtTablero
                ots={data.ots}
                finalizadas={data.otsCerradas.filter((o) => o.estado === "finalizada")}
                nombre={nombre}
                puedeMover={(o) => ot.gestionar || (o.responsables || []).includes(miId)}
                puedeFinalizar={ot.finalizar}
                onAbrir={(o) => abrirOt(o.id)}
                onFinalizar={(o) => abrirOt(o.id, true)}
                onMover={async (o, estado) => {
                  try {
                    await cambiarEstadoOt({ otId: o.id, estado });
                    toast.success(`${o.numero_formateado}: ${ESTADO_OT[estado].label}.`);
                    cargar();
                  } catch (e) {
                    toast.error(e.message);
                  }
                }}
              />
            ) : (
              <ListaOts ots={data.ots} vacio="No hay OTs abiertas." />
            )}
          </div>
        ) : null}
        {tab === "equipo" ? <EquipoPanel usuarios={data.usuarios} todos={data.todos} onChanged={cargar} /> : null}
        {tab === "analisis" ? <AnalisisPanel /> : null}
        {tab === "historial" ? <Historial /> : null}
      </div>
    );
  }

  return (
    <Shell>
      <Topbar>
        <Brand icon={CalendarClock} title="Mantenimiento preventivo" subtitle="Infraestructura y equipos"
          onClick={() => nav("/mantenimiento")} />
        <Topbar.Right>
          {role === "dev" ? (
            <GhostButton icon={RefreshCw} loading={sincronizando} onClick={sincronizar}>
              Sincronizar
            </GhostButton>
          ) : null}
          <GhostButton icon={ArrowLeft} onClick={() => nav("/mantenimiento")}>Volver</GhostButton>
        </Topbar.Right>
      </Topbar>
      <Main>
        <Container>
          <Hero kicker="Mantenimiento" title="Preventivo"
            subtitle="Planes por zona o equipo, avisos cuando toca y OTs automáticas por cada punto que requiere trabajo." />
          {body}
        </Container>
      </Main>

      <ChecklistSheet open={Boolean(checklist)} ejecucionId={checklist?.id} scope={scope}
        puedeLlenar={puedeLlenar([...data.ejecuciones, ...data.cerradas].find((e) => e.id === checklist?.id) || checklist)}
        puedeOmitir={puedeGestionar}
        onClose={() => setChecklist(null)} onChanged={cargar} onAbrirOt={(id) => abrirOt(id)} />
      <PlanSheet open={plan !== undefined} plan={plan} tipoNuevo={tipoNuevo}
        zonas={data.zonas} equipos={data.equipos} usuarios={data.usuarios} todos={data.todos} puedeBorrar={puedeBorrar}
        onClose={() => setPlan(undefined)} onSaved={() => { setPlan(undefined); cargar(); }} />
      <ZonaSheet open={zona !== undefined} zona={zona} usuarios={data.usuarios} todos={data.todos} puedeBorrar={puedeBorrar}
        onClose={() => setZona(undefined)} onSaved={() => { setZona(undefined); cargar(); }} />
      <OtSheet open={Boolean(otSel)} ot={otSel} usuarios={data.usuarios} todos={data.todos} acceso={accesoOt} miId={miId} scope={scope}
        finalizar={otFinalizar}
        onClose={() => setOtSel(null)} onChanged={() => { setOtSel(null); cargar(); }}
        onRefrescar={cargar}
        onAbrirChecklist={abrirChecklist} />
    </Shell>
  );
}

const styles = {
  stack: { display: "grid", gap: 14 },
  list: { display: "grid", gap: 10 },
  center: { display: "grid", placeItems: "center", padding: 40 },
  pills: { display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" },
  acciones: { display: "flex", gap: 8, flexWrap: "wrap" },
  grupo: { display: "flex", alignItems: "center", gap: 8, color: theme.TEXT, fontWeight: 950, fontSize: theme.FS_BASE },
  vacio: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_SM },
  alertas: { background: theme.WARN_BG, border: `1px solid ${theme.WARN_BORDER}` },
  alertasTop: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, color: theme.TEXT },
  alertasLista: { marginTop: 8, display: "grid", gap: 4 },
  alerta: {
    display: "flex",
    justifyContent: "space-between",
    gap: 10,
    textAlign: "left",
    background: "none",
    border: 0,
    borderTop: `1px solid ${theme.WARN_BORDER}`,
    padding: "8px 0",
    cursor: "pointer",
    color: theme.TEXT,
    fontWeight: 700,
    fontSize: theme.FS_SM,
  },
  alertaIr: { color: theme.ACCENT, fontWeight: 900, whiteSpace: "nowrap" },
};
