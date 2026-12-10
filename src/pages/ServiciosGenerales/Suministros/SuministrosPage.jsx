import React, { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle, ArrowLeft, BarChart3, Boxes, CalendarClock, ClipboardList, FileSpreadsheet, Inbox, Layers, Lock, PackagePlus, PenLine,
  Plus, QrCode, ShoppingCart, Timer, UserCheck,
} from "lucide-react";
import {
  Brand, Card, Chip, ChipsRow, Container, EmptyState, ErrorState, GhostButton, Hero, KpiCard, KpiGrid, Main,
  PrimaryButton, RowCard, SearchInput, SecondaryButton, Shell, Skeleton, Spinner, StatusPill, Topbar, useToast, theme,
} from "../../../components/ui";
import useCan from "../../../hooks/useCan";
import { AuthCtx } from "../../../auth/AuthProvider";
import { useSupabaseAuth } from "../../../contexts/SupabaseAuthContext";
import {
  ESTADO_ORDEN, ESTADO_SOLICITUD, cant, configObtener, crearOrden, inventario, leerCodigo, listarOrdenes, listarSolicitudes,
  numOc, numSol, reporte, reportePlazos, suscribirCambios,
} from "../../../services/suministros/suministrosApi";
import CorteConfig from "./CorteConfig";
import SolicitudSheet from "./SolicitudSheet";
import OrdenSheet from "./OrdenSheet";
import ArticuloSheet from "./ArticuloSheet";
import ImportarArticulosSheet from "./ImportarArticulosSheet";
import { imprimirEtiquetas } from "./imprimir";

// Horas para considerar atrasado un paso de compra (el plazo de entrega lo da la OC).
const LIMITE_HORAS = { en_compra: 72, comprada: 24, recibida_parcial: 72 };

const fecha = (d) => (d ? new Date(d).toLocaleString("es-CR", { dateStyle: "medium", timeStyle: "short" }) : "—");
const horasDesde = (d) => (d ? (Date.now() - new Date(d).getTime()) / 36e5 : 0);
const duracion = (h) => (h == null ? "—" : h < 48 ? `${Math.round(h)} h` : `${(h / 24).toFixed(1)} días`);

/**
 * Inventario de suministros: los coordinadores piden desde el maestro, el
 * admin consolida en una orden (suma por artículo, aparta lo que hay en stock),
 * compras reporta lo comprado (a mano o con foto + IA), el admin valida lo que
 * llegó (parcial o total) y entrega a cada quien.
 */
export default function SuministrosPage() {
  const nav = useNavigate();
  const toast = useToast();
  const can = useCan();
  const { configurado, sessionReady, hasSession, scopeComplete, sesionPropia, usarMiUsuario, supabaseUser, scope, loading: cargandoSesion, lastError } =
    useSupabaseAuth();
  const [params, setParams] = useSearchParams();

  const puedeAdmin = can("suministrosAdmin");
  const puedeCompras = can("suministrosCompras");
  const puedeSolicitar = can("suministrosSolicitar");
  const { role } = useContext(AuthCtx) || {};
  const accesoTotal = role === "administrativo" || role === "dev";
  const miId = supabaseUser?.id || null;
  const listo = configurado && hasSession && scopeComplete && sesionPropia;
  const almacen = scope?.bodegaId || "";

  const tabs = useMemo(
    () =>
      [
        puedeSolicitar && { key: "mias", label: "Mis solicitudes", icon: ClipboardList },
        puedeAdmin && { key: "bandeja", label: "Bandeja", icon: Inbox },
        puedeCompras && { key: "ordenes", label: "Órdenes y compras", icon: ShoppingCart },
        (puedeSolicitar || puedeCompras) && { key: "inventario", label: "Inventario", icon: Boxes },
        puedeCompras && { key: "reportes", label: "Reportes", icon: BarChart3 },
      ].filter(Boolean),
    [puedeAdmin, puedeCompras, puedeSolicitar]
  );
  const [tab, setTab] = useState(null);
  useEffect(() => {
    if (!tab && tabs.length) setTab(puedeAdmin ? "bandeja" : tabs[0].key);
  }, [tab, tabs, puedeAdmin]);

  const [data, setData] = useState({ mias: [], bandeja: [], ordenes: [], cerradas: [], inventario: [], reporte: null, plazos: null, config: null });
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  const [verCerradas, setVerCerradas] = useState(false);
  const [sel, setSel] = useState(new Set());
  const [consolidando, setConsolidando] = useState(false);
  const [busca, setBusca] = useState("");
  const [filtroInv, setFiltroInv] = useState("todos");
  const [codigo, setCodigo] = useState("");

  const [solicitud, setSolicitud] = useState(undefined); // undefined cerrado, null nueva
  const [ordenId, setOrdenId] = useState(null);
  const [articulo, setArticulo] = useState(undefined);
  const [importar, setImportar] = useState(false);

  const cargar = useCallback(async () => {
    if (!listo) {
      setCargando(false);
      return;
    }
    setError(null);
    try {
      const [mias, bandeja, ordenes, cerradas, inv, rep, plazos, config] = await Promise.all([
        puedeSolicitar ? listarSolicitudes({ limit: 100 }) : [],
        puedeAdmin ? listarSolicitudes({ estados: ["enviada", "consolidada", "parcial"], limit: 300 }) : [],
        puedeCompras ? listarOrdenes({ abiertas: true }) : [],
        puedeCompras ? listarOrdenes({ abiertas: false, limit: 60 }) : [],
        puedeSolicitar || puedeCompras ? inventario() : [],
        puedeCompras ? reporte().catch(() => null) : null,
        puedeCompras ? reportePlazos().catch(() => null) : null,
        configObtener().catch(() => null),
      ]);
      setData({
        mias: (mias || []).filter((s) => s.solicitante_id === miId),
        bandeja: bandeja || [],
        ordenes: ordenes || [],
        cerradas: (cerradas || []).filter((o) => ["cerrada", "cancelada"].includes(o.estado)),
        inventario: inv || [],
        reporte: rep,
        plazos,
        config,
      });
    } catch (e) {
      setError(e);
    } finally {
      setCargando(false);
    }
  }, [listo, puedeAdmin, puedeCompras, puedeSolicitar, miId]);

  useEffect(() => {
    if (sessionReady) cargar();
  }, [sessionReady, cargar]);

  useEffect(() => {
    if (!listo) return undefined;
    let t = null;
    const corte = suscribirCambios(() => {
      clearTimeout(t);
      t = setTimeout(cargar, 500);
    });
    return () => {
      clearTimeout(t);
      corte();
    };
  }, [listo, cargar]);

  // Abrir por código o por QR (?sol=123 / ?oc=45 / ?art=SUM-0001).
  const abrirCodigo = useCallback(
    async (texto) => {
      const art = String(texto || "").match(/[?&]art=([^&]+)/i)?.[1] || (/^(SUM|NUEVO)-\d+$/i.test(String(texto).trim()) ? String(texto).trim() : null);
      if (art) {
        const a = data.inventario.find((x) => x.codigo.toLowerCase() === decodeURIComponent(art).toLowerCase());
        if (a) setArticulo(a);
        else toast.info("Ese artículo no está en el maestro de este almacén.");
        return;
      }
      const c = leerCodigo(texto);
      if (!c) return toast.info("Escribí un código como SOL-000123 u OC-000045.");
      try {
        if (c.tipo === "sol") {
          const [s] = await listarSolicitudes({ numero: c.numero, limit: 1 });
          if (s) setSolicitud(s);
          else toast.info(`${numSol(c.numero)} no existe o no tenés acceso.`);
        } else {
          const [o] = await listarOrdenes({ numero: c.numero, limit: 1 });
          if (o) setOrdenId(o.id);
          else toast.info(`${numOc(c.numero)} no existe o no tenés acceso.`);
        }
      } catch (e) {
        toast.error(e.message);
      }
    },
    [data.inventario, toast]
  );

  useEffect(() => {
    if (cargando || !listo) return;
    const sol = params.get("sol");
    const oc = params.get("oc");
    const art = params.get("art");
    if (!sol && !oc && !art) return;
    if (sol) abrirCodigo(`SOL-${sol}`);
    else if (oc) abrirCodigo(`OC-${oc}`);
    else abrirCodigo(`?art=${art}`);
    setParams({}, { replace: true });
  }, [cargando, listo, params, setParams, abrirCodigo]);

  const ordenSel = useMemo(
    () => [...data.ordenes, ...data.cerradas].find((o) => o.id === ordenId) || null,
    [data.ordenes, data.cerradas, ordenId]
  );
  const enviadas = useMemo(() => data.bandeja.filter((s) => s.estado === "enviada"), [data.bandeja]);
  const propuestos = useMemo(() => data.inventario.filter((a) => a.aprobado === false && a.activo), [data.inventario]);
  const bajoMinimo = useMemo(
    () => data.inventario.filter((a) => a.activo && a.aprobado && Number(a.stock_minimo) > 0 && Number(a.disponible) + Number(a.en_camino) < Number(a.stock_minimo)),
    [data.inventario]
  );
  const atrasadas = useMemo(() => {
    const r = [];
    for (const o of data.ordenes) {
      if (o.plazo_entrega && new Date(o.plazo_entrega) < new Date()) {
        r.push({ tipo: "oc", id: o.id, texto: `${o.numero_formateado} venció su plazo de entrega hace ${duracion(horasDesde(o.plazo_entrega))}` });
        continue;
      }
      const desde = { en_compra: o.enviada_compra_at, comprada: o.comprada_at, recibida_parcial: o.primera_recepcion_at }[o.estado];
      const lim = LIMITE_HORAS[o.estado];
      if (lim && horasDesde(desde) > lim) r.push({ tipo: "oc", id: o.id, texto: `${o.numero_formateado} lleva ${duracion(horasDesde(desde))} en «${ESTADO_ORDEN[o.estado]?.label}»` });
      const pf = (o.entregas || []).filter((e) => e.estado === "por_firmar" && horasDesde(e.created_at) > 24);
      if (pf.length) r.push({ tipo: "oc", id: o.id, texto: `${o.numero_formateado}: ${pf.length} entrega(s) esperando firma hace más de 24 h` });
    }
    return r;
  }, [data.ordenes]);

  async function consolidar(todas) {
    const ids = todas ? null : [...sel];
    if (!todas && !ids.length) return toast.info("Marcá las solicitudes a consolidar.");
    setConsolidando(true);
    try {
      const o = await crearOrden(ids);
      toast.success(`${numOc(o.numero)} creada. Revisá lo que sale de inventario y lo que hay que comprar.`);
      setSel(new Set());
      await cargar();
      setOrdenId(o.id);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setConsolidando(false);
    }
  }

  // ─── Sin sesión ──────────────────────────────────────────────────────────
  function Acceso() {
    let titulo = "Conectando con Supabase…";
    let texto = "Abriendo tu sesión.";
    let accion = <Spinner />;
    if (!configurado) {
      titulo = "Supabase no está configurado";
      texto = "Faltan las variables de entorno de Supabase.";
      accion = null;
    } else if (hasSession && !sesionPropia) {
      titulo = "Estás con la sesión compartida";
      texto = "Suministros registra quién pide, recibe y entrega. Cambiá a tu propio usuario.";
      accion = <PrimaryButton icon={UserCheck} loading={cargandoSesion} onClick={() => usarMiUsuario().then(cargar)}>Usar mi usuario</PrimaryButton>;
    } else if (hasSession && !scopeComplete) {
      titulo = "Tu perfil no tiene almacén";
      texto = "Pedile al administrador que te asigne país, compañía y almacén.";
      accion = null;
    } else if (!hasSession && lastError) {
      titulo = "No se pudo abrir tu sesión de Supabase";
      texto = lastError;
      accion = <PrimaryButton icon={UserCheck} loading={cargandoSesion} onClick={() => usarMiUsuario().then(cargar)}>Reintentar</PrimaryButton>;
    }
    return <EmptyState center icon={Lock} title={titulo} description={texto} action={accion} />;
  }

  // ─── Pestañas ────────────────────────────────────────────────────────────
  function FilaSolicitud({ s, check }) {
    const e = ESTADO_SOLICITUD[s.estado];
    const unidades = (s.lineas || []).reduce((a, l) => a + Number(l.cantidad), 0);
    const tarde = s.plazo_entrega && ["consolidada", "parcial"].includes(s.estado) && new Date(s.plazo_entrega) < new Date();
    const porFirmar = (s.entregas || []).some((e) => e.estado === "por_firmar");
    return (
      <div style={check ? st.conCheck : undefined}>
        {check ? (
          <input type="checkbox" checked={sel.has(s.id)} style={st.check}
            onChange={(ev) => setSel((p) => { const n = new Set(p); if (ev.target.checked) n.add(s.id); else n.delete(s.id); return n; })} />
        ) : null}
        <RowCard
          title={`${s.numero_formateado}${s.solicitante && s.solicitante_id !== miId ? ` · ${s.solicitante}` : ""}${s.area ? ` · ${s.area}` : ""}`}
          desc={`${(s.lineas || []).length} artículo(s) · ${cant(unidades)} unidades${s.orden_numero ? ` · ${s.orden_numero}` : ""}${s.enviada_at ? ` · enviada ${fecha(s.enviada_at)}` : ` · creada ${fecha(s.created_at)}`}`}
          extra={
            <div style={st.pills}>
              {porFirmar ? <StatusPill tone="warn" icon={PenLine}>Por firmar</StatusPill> : null}
              {tarde ? <StatusPill tone="danger" icon={Timer}>Plazo vencido</StatusPill> : null}
              {(s.lineas || []).some((l) => l.aprobado === false) ? <StatusPill tone="warn" icon={null}>Artículo nuevo</StatusPill> : null}
              <StatusPill tone={e?.tone} icon={null}>{e?.label}</StatusPill>
            </div>
          }
          onClick={() => setSolicitud(s)}
        />
      </div>
    );
  }

  function Mias() {
    const abiertas = data.mias.filter((s) => !["entregada", "incompleta", "cancelada"].includes(s.estado));
    const hechas = data.mias.filter((s) => ["entregada", "incompleta", "cancelada"].includes(s.estado));
    return (
      <div style={st.stack}>
        <div style={st.acciones}>
          <PrimaryButton icon={Plus} onClick={() => setSolicitud(null)}>Nueva solicitud</PrimaryButton>
        </div>
        {data.mias.length === 0 ? (
          <EmptyState center icon={ClipboardList} title="Sin solicitudes"
            description="Armá tu lista desde el maestro de artículos y enviala a inventario." />
        ) : (
          <>
            <div style={st.grupo}>En curso ({abiertas.length})</div>
            <div style={st.list}>{abiertas.length ? abiertas.map((s) => <FilaSolicitud key={s.id} s={s} />) : <div style={st.vacio}>Nada en curso.</div>}</div>
            {hechas.length ? (
              <>
                <div style={st.grupo}>Historial</div>
                <div style={st.list}>{hechas.map((s) => <FilaSolicitud key={s.id} s={s} />)}</div>
              </>
            ) : null}
          </>
        )}
      </div>
    );
  }

  function Bandeja() {
    const enOrden = data.bandeja.filter((s) => s.estado !== "enviada");
    // Vista previa de lo que sumaría la orden.
    const previa = new Map();
    for (const s of enviadas.filter((x) => !sel.size || sel.has(x.id))) {
      for (const l of s.lineas || []) {
        const p = previa.get(l.articulo_id) || { nombre: l.nombre, unidad: l.unidad, total: 0, n: 0 };
        p.total += Number(l.cantidad);
        p.n += 1;
        previa.set(l.articulo_id, p);
      }
    }
    const disp = new Map(data.inventario.map((a) => [a.articulo_id, Number(a.disponible)]));
    return (
      <div style={st.stack}>
        <KpiGrid min={150} gap={10}>
          <KpiCard label="Por consolidar" value={enviadas.length} icon={Inbox} accent={enviadas.length > 0} />
          <KpiCard label="En órdenes abiertas" value={enOrden.length} icon={Layers} />
          <KpiCard label="Artículos nuevos" value={propuestos.length} icon={PackagePlus} accent={propuestos.length > 0} />
          <KpiCard label="Bajo mínimo" value={bajoMinimo.length} icon={AlertTriangle} accent={bajoMinimo.length > 0} />
        </KpiGrid>
        <CorteConfig config={data.config} onSaved={cargar} />
        {enviadas.length ? (
          <>
            {accesoTotal ? (
              <div style={st.acciones}>
                <SecondaryButton icon={Layers} loading={consolidando} onClick={() => consolidar(sel.size === 0)}>
                  {sel.size ? `Consolidar ahora ${sel.size} seleccionada(s)` : `Consolidar ahora (${enviadas.length})`}
                </SecondaryButton>
                {sel.size ? <SecondaryButton onClick={() => setSel(new Set())}>Quitar selección</SecondaryButton> : null}
                <span style={st.meta}>Adelanta el corte. Normalmente se consolidan solas.</span>
              </div>
            ) : null}
            <div style={st.list}>{enviadas.map((s) => <FilaSolicitud key={s.id} s={s} check={accesoTotal} />)}</div>
            <Card padding={theme.SPACE_4}>
              <div style={st.grupo}>Así quedaría la orden del próximo corte ({previa.size} artículos)</div>
              <div style={st.previa}>
                {[...previa.entries()].map(([id, p]) => {
                  const d = disp.get(id) || 0;
                  const deStock = Math.min(d, p.total);
                  return (
                    <div key={id} style={st.previaFila}>
                      <span><b>{p.nombre}</b> <span style={st.meta}>{p.n} solicitud(es)</span></span>
                      <span>{cant(p.total)} {p.unidad}</span>
                      <span style={deStock >= p.total ? st.ok : deStock > 0 ? st.warn : st.meta}>
                        {deStock >= p.total ? "Todo de inventario" : deStock > 0 ? `${cant(deStock)} de inventario · comprar ${cant(p.total - deStock)}` : `Comprar ${cant(p.total)}`}
                      </span>
                    </div>
                  );
                })}
              </div>
            </Card>
          </>
        ) : (
          <EmptyState center icon={Inbox} title="Sin solicitudes para el próximo corte" description="Lo que envíen los coordinadores aparece acá y se consolida solo en el corte." />
        )}
        {enOrden.length ? (
          <>
            <div style={st.grupo}>En órdenes abiertas</div>
            <div style={st.list}>{enOrden.map((s) => <FilaSolicitud key={s.id} s={s} />)}</div>
          </>
        ) : null}
      </div>
    );
  }

  function Ordenes() {
    const lista = verCerradas ? data.cerradas : data.ordenes;
    return (
      <div style={st.stack}>
        <ChipsRow>
          <Chip active={!verCerradas} onClick={() => setVerCerradas(false)}>Abiertas ({data.ordenes.length})</Chip>
          <Chip active={verCerradas} onClick={() => setVerCerradas(true)}>Cerradas</Chip>
        </ChipsRow>
        {lista.length === 0 ? (
          <EmptyState center icon={ShoppingCart} title={verCerradas ? "Sin órdenes cerradas" : "Sin órdenes abiertas"}
            description="Las órdenes se crean al consolidar solicitudes en la bandeja." />
        ) : (
          <div style={st.list}>
            {lista.map((o) => {
              const e = ESTADO_ORDEN[o.estado];
              const comprar = (o.lineas || []).filter((l) => Number(l.cantidad_comprar) > 0).length;
              const faltan = (o.lineas || []).filter((l) => Number(l.cantidad_comprar) - Number(l.cantidad_recibida) - Number(l.cantidad_cancelada) > 0).length;
              return (
                <RowCard key={o.id}
                  title={`${o.numero_formateado} · ${(o.solicitudes || []).length} solicitud(es)`}
                  desc={`${(o.lineas || []).length} artículos · ${comprar} a comprar${faltan && !["consolidada"].includes(o.estado) ? ` · ${faltan} por recibir` : ""} · ${fecha(o.created_at)}`}
                  extra={<StatusPill tone={e?.tone} icon={null}>{e?.label}</StatusPill>}
                  onClick={() => setOrdenId(o.id)}
                />
              );
            })}
          </div>
        )}
      </div>
    );
  }

  function Inventario() {
    const q = busca.trim().toLowerCase();
    let lista = data.inventario.filter((a) => (puedeAdmin ? true : a.activo));
    if (filtroInv === "bajo") lista = bajoMinimo;
    if (filtroInv === "nuevos") lista = propuestos;
    if (filtroInv === "stock") lista = lista.filter((a) => Number(a.existencia) > 0);
    if (q) lista = lista.filter((a) => `${a.nombre} ${a.codigo} ${a.categoria}`.toLowerCase().includes(q));
    return (
      <div style={st.stack}>
        <div style={st.acciones}>
          {puedeAdmin ? <PrimaryButton icon={Plus} onClick={() => setArticulo(null)}>Nuevo artículo</PrimaryButton> : null}
          {puedeAdmin ? <SecondaryButton icon={FileSpreadsheet} onClick={() => setImportar(true)}>Cargar desde Excel</SecondaryButton> : null}
          {puedeAdmin && lista.length ? (
            <SecondaryButton icon={QrCode} onClick={() => imprimirEtiquetas(lista.filter((a) => a.aprobado)).catch((e) => toast.error(e.message))}>
              Etiquetas QR ({lista.filter((a) => a.aprobado).length})
            </SecondaryButton>
          ) : null}
        </div>
        <SearchInput value={busca} onChange={setBusca} placeholder="Buscar artículo, código o categoría…" />
        <ChipsRow>
          <Chip active={filtroInv === "todos"} onClick={() => setFiltroInv("todos")}>Todos</Chip>
          <Chip active={filtroInv === "stock"} onClick={() => setFiltroInv("stock")}>Con existencia</Chip>
          <Chip active={filtroInv === "bajo"} onClick={() => setFiltroInv("bajo")}>Bajo mínimo ({bajoMinimo.length})</Chip>
          {puedeAdmin ? <Chip active={filtroInv === "nuevos"} onClick={() => setFiltroInv("nuevos")}>Nuevos por revisar ({propuestos.length})</Chip> : null}
        </ChipsRow>
        {lista.length === 0 ? (
          <EmptyState center icon={Boxes} title="Sin artículos" description={puedeAdmin ? "Creá el maestro con «Nuevo artículo» o cargalo con «Cargar desde Excel»." : "Todavía no hay artículos en el maestro."} />
        ) : (
          <div style={st.tablaWrap}>
            <table style={st.tabla}>
              <thead>
                <tr>
                  <th style={st.th}>Artículo</th><th style={st.th}>Categoría</th>
                  <th style={st.thN}>Existencia</th><th style={st.thN}>Disponible</th><th style={st.thN}>En camino</th>
                  <th style={st.thN}>Mínimo</th><th style={st.thN}>Consumo 30 d</th><th style={st.thN}>Alcanza</th>
                </tr>
              </thead>
              <tbody>
                {lista.map((a) => {
                  const bajo = Number(a.stock_minimo) > 0 && Number(a.disponible) + Number(a.en_camino) < Number(a.stock_minimo);
                  const corto = a.cobertura_dias != null && Number(a.cobertura_dias) < 7;
                  return (
                    <tr key={a.articulo_id} style={{ cursor: "pointer", opacity: a.activo ? 1 : 0.5 }} onClick={() => setArticulo(a)}>
                      <td style={st.td}>
                        <b>{a.nombre}</b>{a.aprobado === false ? <span style={st.tagNuevo}>NUEVO</span> : null}
                        <div style={st.meta}>{a.codigo} · {a.unidad}</div>
                      </td>
                      <td style={st.td}>{a.categoria}</td>
                      <td style={st.tdN}>{cant(a.existencia)}</td>
                      <td style={{ ...st.tdN, ...(bajo ? st.rojo : null) }}>{cant(a.disponible)}</td>
                      <td style={st.tdN}>{Number(a.en_camino) ? cant(a.en_camino) : "—"}</td>
                      <td style={st.tdN}>{Number(a.stock_minimo) ? cant(a.stock_minimo) : "—"}</td>
                      <td style={st.tdN}>{Number(a.consumo_30) ? cant(a.consumo_30) : "—"}</td>
                      <td style={{ ...st.tdN, ...(corto ? st.rojo : null) }}>{a.cobertura_dias != null ? `${cant(a.cobertura_dias)} d` : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  function Reportes() {
    const r = data.reporte;
    if (!r) return <EmptyState center icon={BarChart3} title="Sin datos todavía" description="Los reportes se llenan a medida que se procesan solicitudes." />;
    const t = r.tiempos || {};
    return (
      <div style={st.stack}>
        <div style={st.meta}>Últimos 90 días · almacén {almacen}</div>
        <KpiGrid min={160} gap={10}>
          <KpiCard label="Envío → consolidación" value={duracion(t.envio_a_consolidacion)} icon={Timer} />
          <KpiCard label="Consolidación → compra" value={duracion(t.consolidacion_a_compra)} icon={Timer} />
          <KpiCard label="Compra → recepción" value={duracion(t.compra_a_recepcion)} icon={Timer} />
          <KpiCard label="Envío → entrega total" value={duracion(t.envio_a_entrega)} icon={Timer} />
          <KpiCard label="Cumplimiento de compra" value={r.cumplimiento?.porcentaje != null ? `${r.cumplimiento.porcentaje}%` : "—"}
            hint={r.cumplimiento?.lineas ? `${r.cumplimiento.completas} de ${r.cumplimiento.lineas} renglones completos` : undefined} icon={ShoppingCart} />
          <KpiCard label="Solicitudes" value={t.solicitudes || 0} hint={`${t.ordenes || 0} órdenes`} icon={ClipboardList} />
          {data.plazos ? (
            <KpiCard label="Entregadas a tiempo" icon={CalendarClock}
              value={data.plazos.ordenes ? `${Math.round((100 * data.plazos.a_tiempo) / data.plazos.ordenes)}%` : "—"}
              hint={`${data.plazos.a_tiempo || 0} de ${data.plazos.ordenes || 0} órdenes · ${data.plazos.abiertas_vencidas || 0} abiertas vencidas`}
              accent={Number(data.plazos.abiertas_vencidas) > 0} />
          ) : null}
        </KpiGrid>

        <Card padding={theme.SPACE_4}>
          <div style={st.grupo}><AlertTriangle size={16} /> Artículos que más fallan</div>
          {(r.faltantes || []).length === 0 ? <div style={st.vacio}>Sin faltantes en el período.</div> : (
            <div style={st.previa}>
              {r.faltantes.map((f) => (
                <div key={f.codigo} style={st.previaFila}>
                  <span><b>{f.nombre}</b> <span style={st.meta}>{f.codigo}</span></span>
                  <span>Faltó {cant(f.faltante)} {f.unidad}</span>
                  <span style={st.warn}>{f.veces_en_falla} de {f.veces_pedido} pedidos con falla</span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card padding={theme.SPACE_4}>
          <div style={st.grupo}>Por área</div>
          {(r.por_area || []).length === 0 ? <div style={st.vacio}>Sin solicitudes en el período.</div> : (
            <div style={st.previa}>
              {r.por_area.map((a) => (
                <div key={a.area} style={st.previaFila}>
                  <span><b>{a.area}</b></span>
                  <span>{a.solicitudes} solicitud(es)</span>
                  <span style={st.meta}>Pidió {cant(a.unidades_pedidas)} · recibió {cant(a.unidades_entregadas)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card padding={theme.SPACE_4}>
          <div style={st.grupo}><Timer size={16} /> Abiertas, de la más vieja a la más nueva</div>
          {(r.abiertas || []).length === 0 ? <div style={st.vacio}>Nada abierto.</div> : (
            <div style={st.previa}>
              {r.abiertas.map((a) => (
                <div key={a.numero} style={st.previaFila}>
                  <span><b>{a.numero}</b></span>
                  <span>{(a.tipo === "orden" ? ESTADO_ORDEN : ESTADO_SOLICITUD)[a.estado]?.label || a.estado}</span>
                  <span style={a.horas > (LIMITE_HORAS[a.estado] || 72) ? st.rojo : st.meta}>{duracion(a.horas)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    );
  }

  let body;
  if (!tabs.length) {
    body = <EmptyState center icon={Lock} title="Sin acceso a suministros" description="Pedí el permiso de solicitar, administrar o compras de suministros." />;
  } else if (!listo) body = <Acceso />;
  else if (cargando) body = <Skeleton lines={6} />;
  else if (error) body = <ErrorState title="No se pudo cargar suministros" description={error.message} onRetry={cargar} />;
  else {
    body = (
      <div style={st.stack}>
        {atrasadas.length && (puedeAdmin || puedeCompras) ? (
          <Card padding={theme.SPACE_4} style={st.alertas}>
            <strong><Timer size={16} style={{ verticalAlign: -3 }} /> {atrasadas.length} atrasada(s)</strong>
            <div style={st.alertasLista}>
              {atrasadas.slice(0, 6).map((a) => (
                <button key={a.id} type="button" style={st.alerta}
                  onClick={() => (a.tipo === "oc" ? setOrdenId(a.id) : setSolicitud(data.bandeja.find((s) => s.id === a.id)))}>
                  {a.texto} <span style={st.ir}>Abrir ›</span>
                </button>
              ))}
            </div>
          </Card>
        ) : null}
        <div style={st.barra}>
          <ChipsRow>
            {tabs.map((t) => (
              <Chip key={t.key} active={tab === t.key} onClick={() => setTab(t.key)}>{t.label}</Chip>
            ))}
          </ChipsRow>
          <form style={st.codigo} onSubmit={(e) => { e.preventDefault(); abrirCodigo(codigo); setCodigo(""); }}>
            <QrCode size={16} color={theme.SLATE} />
            <input value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder="SOL-… / OC-… / escanear" style={st.codigoInput} />
          </form>
        </div>
        {tab === "mias" ? Mias() : null}
        {tab === "bandeja" ? Bandeja() : null}
        {tab === "ordenes" ? Ordenes() : null}
        {tab === "inventario" ? Inventario() : null}
        {tab === "reportes" ? Reportes() : null}
      </div>
    );
  }

  return (
    <Shell>
      <Topbar>
        <Brand icon={Boxes} title="Suministros" subtitle="Inventario y solicitudes" onClick={() => nav("/servicios-generales")} />
        <Topbar.Right>
          <GhostButton icon={ArrowLeft} onClick={() => nav("/servicios-generales")}>Volver</GhostButton>
        </Topbar.Right>
      </Topbar>
      <Main>
        <Container>
          <Hero kicker="Servicios Generales" title="Inventario de suministros"
            subtitle="Solicitudes de los coordinadores, orden consolidada, lista de compra con lectura por foto, recepción y entrega." />
          {body}
        </Container>
      </Main>
      <SolicitudSheet open={solicitud !== undefined} solicitud={solicitud} articulos={data.inventario} miId={miId}
        puedeAdmin={puedeAdmin} almacen={almacen} scope={scope}
        onClose={() => setSolicitud(undefined)} onChanged={() => { setSolicitud(undefined); cargar(); }} />
      <OrdenSheet open={Boolean(ordenSel)} orden={ordenSel} puedeAdmin={puedeAdmin} puedeCompras={puedeCompras}
        scope={scope} almacen={almacen} onClose={() => setOrdenId(null)} onChanged={cargar} />
      <ImportarArticulosSheet open={importar} articulos={data.inventario} almacen={almacen}
        onClose={() => setImportar(false)} onDone={cargar} />
      <ArticuloSheet open={articulo !== undefined} articulo={articulo} puedeAdmin={puedeAdmin}
        onClose={() => setArticulo(undefined)} onSaved={() => { setArticulo(undefined); cargar(); }} />
    </Shell>
  );
}

const st = {
  stack: { display: "grid", gap: 14 },
  list: { display: "grid", gap: 10 },
  acciones: { display: "flex", gap: 8, flexWrap: "wrap" },
  grupo: { display: "flex", alignItems: "center", gap: 8, color: theme.TEXT, fontWeight: 950, fontSize: theme.FS_BASE, marginBottom: 6 },
  vacio: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_SM },
  meta: { color: theme.SLATE, fontSize: theme.FS_SM, fontWeight: 600 },
  ok: { color: theme.ACCENT, fontSize: theme.FS_SM, fontWeight: 800 },
  warn: { color: "#92600A", fontSize: theme.FS_SM, fontWeight: 800 },
  rojo: { color: theme.DANGER, fontWeight: 900 },
  pills: { display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" },
  conCheck: { display: "grid", gridTemplateColumns: "28px 1fr", alignItems: "center", gap: 6 },
  check: { width: 18, height: 18, accentColor: theme.ACCENT },
  previa: { display: "grid" },
  previaFila: {
    display: "grid", gridTemplateColumns: "minmax(0, 1.6fr) minmax(0, .8fr) minmax(0, 1.4fr)", gap: 10,
    padding: "7px 0", borderTop: `1px solid ${theme.BORDER}`, fontSize: theme.FS_SM, color: theme.TEXT, alignItems: "center",
  },
  tablaWrap: { overflowX: "auto", border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD, background: theme.SURFACE },
  tabla: { width: "100%", borderCollapse: "collapse", fontSize: theme.FS_BASE, color: theme.TEXT },
  th: { textAlign: "left", padding: "8px 10px", background: theme.SURFACE_INSET, fontSize: theme.FS_SM, color: theme.SLATE, fontWeight: 900, whiteSpace: "nowrap" },
  thN: { textAlign: "right", padding: "8px 10px", background: theme.SURFACE_INSET, fontSize: theme.FS_SM, color: theme.SLATE, fontWeight: 900, whiteSpace: "nowrap" },
  td: { padding: "8px 10px", borderTop: `1px solid ${theme.BORDER}`, verticalAlign: "top" },
  tdN: { padding: "8px 10px", borderTop: `1px solid ${theme.BORDER}`, verticalAlign: "top", textAlign: "right", whiteSpace: "nowrap" },
  tagNuevo: { marginLeft: 6, fontSize: theme.FS_XS, fontWeight: 900, color: "#92600A", background: theme.WARN_BG, borderRadius: 6, padding: "1px 6px" },
  barra: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" },
  codigo: { display: "flex", alignItems: "center", gap: 6, border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_PILL, padding: "4px 12px", background: theme.SURFACE },
  codigoInput: { border: 0, outline: "none", background: "transparent", font: "inherit", fontSize: theme.FS_SM, width: 170, color: theme.TEXT },
  alertas: { background: theme.WARN_BG, border: `1px solid ${theme.WARN_BORDER}` },
  alertasLista: { marginTop: 8, display: "grid", gap: 4 },
  alerta: {
    display: "flex", justifyContent: "space-between", gap: 10, textAlign: "left", background: "none", border: 0,
    borderTop: `1px solid ${theme.WARN_BORDER}`, padding: "8px 0", cursor: "pointer", color: theme.TEXT, fontWeight: 700, fontSize: theme.FS_SM,
  },
  ir: { color: theme.ACCENT, fontWeight: 900, whiteSpace: "nowrap" },
};
