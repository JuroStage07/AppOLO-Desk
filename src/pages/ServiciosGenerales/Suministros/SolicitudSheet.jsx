import React, { useEffect, useMemo, useState } from "react";
import { PenLine, Plus, Printer, Save, Send, Timer, Trash2, X, PackagePlus } from "lucide-react";
import {
  Field, GhostButton, PrimaryButton, SearchInput, SecondaryButton, Sheet, StatusPill, useConfirm, useToast, theme,
} from "../../../components/ui";
import {
  ESTADO_SOLICITUD, cancelarSolicitud, cant, enviarSolicitud, guardarSolicitud, numSol, proponerArticulo,
} from "../../../services/suministros/suministrosApi";
import { imprimirSolicitud } from "./imprimir";
import FirmaEntregaSheet from "./FirmaEntregaSheet";

const UNIDADES = ["Unidad", "Caja", "Paquete", "Rollo", "Galón", "Litro", "Par", "Bolsa", "Resma", "Kit"];

/**
 * Solicitud de suministros. Nueva o borrador propio = editable (buscar en el
 * maestro, agregar artículos nuevos, guardar o enviar). Si no, solo lectura.
 */
export default function SolicitudSheet({ open, solicitud, articulos, miId, puedeAdmin, almacen, scope, onClose, onChanged }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [area, setArea] = useState("");
  const [nota, setNota] = useState("");
  const [lineas, setLineas] = useState([]);
  const [busca, setBusca] = useState("");
  const [nuevo, setNuevo] = useState(null); // {nombre, unidad}
  const [ocupado, setOcupado] = useState(false);
  const [extra, setExtra] = useState([]); // artículos propuestos en esta sesión
  const [firmar, setFirmar] = useState(null);

  const propia = !solicitud || solicitud.solicitante_id === miId;
  const editable = !solicitud || (solicitud.estado === "borrador" && propia);

  useEffect(() => {
    if (!open) return;
    setArea(solicitud?.area || localStorage.getItem("sum_area") || "");
    setNota(solicitud?.nota || "");
    setLineas((solicitud?.lineas || []).map((l) => ({ articulo_id: l.articulo_id, cantidad: Number(l.cantidad), nota: l.nota || "" })));
    setBusca("");
    setNuevo(null);
    setExtra([]);
  }, [open, solicitud]);

  const catalogo = useMemo(() => {
    const m = new Map();
    for (const a of [...(articulos || []), ...extra]) m.set(a.articulo_id || a.id, { ...a, articulo_id: a.articulo_id || a.id });
    return m;
  }, [articulos, extra]);

  const resultados = useMemo(() => {
    const q = busca.trim().toLowerCase();
    if (!q) return [];
    const ya = new Set(lineas.map((l) => l.articulo_id));
    return [...catalogo.values()]
      .filter((a) => a.activo !== false && !ya.has(a.articulo_id))
      .filter((a) => `${a.nombre} ${a.codigo} ${a.categoria}`.toLowerCase().includes(q))
      .slice(0, 8);
  }, [busca, catalogo, lineas]);

  const agregar = (a) => {
    setLineas((ls) => [...ls, { articulo_id: a.articulo_id, cantidad: 1, nota: "" }]);
    setBusca("");
  };
  const cambiar = (i, k, v) => setLineas((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const quitar = (i) => setLineas((ls) => ls.filter((_, j) => j !== i));

  async function crearNuevo() {
    if (!nuevo?.nombre?.trim()) return toast.info("Escribí el nombre del artículo.");
    setOcupado(true);
    try {
      const a = await proponerArticulo(nuevo);
      const art = { ...a, articulo_id: a.id, disponible: 0 };
      setExtra((e) => [...e, art]);
      if (!lineas.some((l) => l.articulo_id === a.id)) agregar(art);
      setNuevo(null);
      toast.success(a.aprobado ? "Ese artículo ya estaba en el maestro; lo agregamos." : "Artículo nuevo agregado; inventario lo va a revisar.");
    } catch (e) {
      toast.error(e.message);
    } finally {
      setOcupado(false);
    }
  }

  function validar() {
    if (!lineas.length) return "Agregá al menos un artículo.";
    if (lineas.some((l) => !(Number(l.cantidad) > 0))) return "Todas las cantidades deben ser mayores a 0.";
    return null;
  }

  async function guardar(enviar) {
    const err = validar();
    if (err) return toast.info(err);
    if (enviar) {
      const ok = await confirm({
        title: "Enviar solicitud",
        message: "Una vez enviada ya no se puede editar. Inventario la va a sumar a la próxima orden.",
        confirmText: "Enviar",
      });
      if (!ok) return;
    }
    setOcupado(true);
    try {
      if (area.trim()) localStorage.setItem("sum_area", area.trim());
      const s = await guardarSolicitud({
        id: solicitud?.id,
        area,
        nota,
        lineas: lineas.map((l) => ({ articulo_id: l.articulo_id, cantidad: Number(l.cantidad), nota: l.nota })),
      });
      if (enviar) await enviarSolicitud(s.id);
      toast.success(enviar ? `${numSol(s.numero)} enviada.` : `${numSol(s.numero)} guardada como borrador.`);
      onChanged?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setOcupado(false);
    }
  }

  async function cancelar() {
    const ok = await confirm({ title: "Cancelar solicitud", message: "La solicitud queda cancelada y no se va a atender.", confirmText: "Cancelar solicitud", tone: "danger" });
    if (!ok) return;
    setOcupado(true);
    try {
      await cancelarSolicitud(solicitud.id, propia ? "Cancelada por el solicitante" : "Cancelada por inventario");
      toast.success("Solicitud cancelada.");
      onChanged?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setOcupado(false);
    }
  }

  const titulo = solicitud ? `${numSol(solicitud.numero)}${solicitud.solicitante ? ` · ${solicitud.solicitante}` : ""}` : "Nueva solicitud";
  const est = solicitud ? ESTADO_SOLICITUD[solicitud.estado] : null;
  const puedeCancelar = solicitud && ["borrador", "enviada"].includes(solicitud.estado) && (propia || puedeAdmin);

  return (
    <Sheet open={open} onClose={onClose} title={titulo} maxWidth={760}>
      <Sheet.Body>
        {solicitud ? (
          <div style={s.cab}>
            <StatusPill tone={est?.tone} icon={null}>{est?.label}</StatusPill>
            {solicitud.orden_numero ? <span style={s.meta}>Orden {solicitud.orden_numero}</span> : null}
            {solicitud.plazo_entrega && ["consolidada", "parcial"].includes(solicitud.estado) ? (
              <StatusPill tone={new Date(solicitud.plazo_entrega) < new Date() ? "danger" : "neutral"} icon={Timer}>
                Entrega a más tardar {new Date(solicitud.plazo_entrega).toLocaleString("es-CR", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
              </StatusPill>
            ) : null}
            {solicitud.numero_ficha ? <span style={s.meta}>Ficha {solicitud.numero_ficha}</span> : null}
            <GhostButton size="sm" icon={Printer} onClick={() => imprimirSolicitud(solicitud, { almacen }).catch((e) => toast.error(e.message))}>
              Proforma / PDF
            </GhostButton>
          </div>
        ) : null}

        {(solicitud?.entregas || []).map((e) => (
          <div key={e.id} style={e.estado === "por_firmar" ? s.porFirmar : s.firmada}>
            <div>
              <b>{e.estado === "por_firmar" ? "Entrega lista: falta tu firma de recibido" : `Recibido · firmó ${e.recibe_nombre || ""}`}</b>
              <div style={s.meta}>{(e.lineas || []).map((l) => `${cant(l.cantidad)} ${l.unidad} ${l.nombre}`).join(" · ")}</div>
            </div>
            {e.estado === "por_firmar" && propia ? (
              <PrimaryButton size="sm" icon={PenLine} onClick={() => setFirmar({ ...e, solicitud: numSol(solicitud.numero) })}>Firmar</PrimaryButton>
            ) : null}
          </div>
        ))}

        <div style={s.dos}>
          <Field label="Área">
            <Field.Input value={area} disabled={!editable} placeholder="Ej.: Despacho, Recepción, Oficina"
              onChange={(e) => setArea(e.target.value)} />
          </Field>
          <Field label="Nota">
            <Field.Input value={nota} disabled={!editable} placeholder="Opcional" onChange={(e) => setNota(e.target.value)} />
          </Field>
        </div>

        {editable ? (
          <div style={s.buscar}>
            <SearchInput value={busca} onChange={setBusca} placeholder="Buscar en el maestro de artículos…" />
            {resultados.length ? (
              <div style={s.resultados}>
                {resultados.map((a) => (
                  <button key={a.articulo_id} type="button" style={s.resultado} onClick={() => agregar(a)}>
                    <span><b>{a.nombre}</b> <span style={s.meta}>{a.codigo} · {a.unidad}</span></span>
                    <span style={Number(a.disponible) > 0 ? s.hay : s.meta}>
                      {Number(a.disponible) > 0 ? `Hay ${cant(a.disponible)} en bodega` : "Sin stock"} <Plus size={14} />
                    </span>
                  </button>
                ))}
              </div>
            ) : busca.trim() ? (
              <div style={s.meta}>No está en el maestro. Agregalo como artículo nuevo.</div>
            ) : null}
            {nuevo ? (
              <div style={s.nuevo}>
                <Field.Input autoFocus value={nuevo.nombre} placeholder="Nombre del artículo"
                  onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} />
                <Field.Select value={nuevo.unidad} onChange={(e) => setNuevo({ ...nuevo, unidad: e.target.value })}>
                  {UNIDADES.map((u) => <option key={u}>{u}</option>)}
                </Field.Select>
                <PrimaryButton size="sm" loading={ocupado} onClick={crearNuevo}>Agregar</PrimaryButton>
                <GhostButton size="sm" icon={X} onClick={() => setNuevo(null)} />
              </div>
            ) : (
              <GhostButton size="sm" icon={PackagePlus} onClick={() => setNuevo({ nombre: busca.trim(), unidad: "Unidad" })}>
                Agregar artículo que no está en la lista
              </GhostButton>
            )}
          </div>
        ) : null}

        <div style={s.tabla}>
          <div style={{ ...s.fila, ...s.head }}>
            <span>Artículo</span><span style={s.r}>Cantidad</span><span style={s.r}>{editable ? "" : "Entregado"}</span>
          </div>
          {(editable ? lineas : solicitud?.lineas || []).length === 0 ? (
            <div style={{ ...s.meta, padding: 12 }}>Sin artículos todavía.</div>
          ) : editable ? (
            lineas.map((l, i) => {
              const a = catalogo.get(l.articulo_id) || {};
              const disp = Number(a.disponible || 0);
              return (
                <div key={l.articulo_id} style={s.fila}>
                  <span>
                    <b>{a.nombre || "Artículo"}</b>
                    {a.aprobado === false ? <span style={s.tagNuevo}>NUEVO</span> : null}
                    <div style={s.meta}>
                      {a.codigo} · {a.unidad}
                      {disp > 0 ? <span style={s.hay}> · Hay {cant(disp)} en bodega{disp >= Number(l.cantidad) ? ": se entrega sin comprar" : ""}</span> : null}
                    </div>
                  </span>
                  <span style={s.r}>
                    <input type="number" min="0" step="1" value={l.cantidad} style={s.num}
                      onChange={(e) => cambiar(i, "cantidad", e.target.value)} />
                  </span>
                  <span style={s.r}><GhostButton size="sm" icon={Trash2} onClick={() => quitar(i)} aria-label="Quitar" /></span>
                </div>
              );
            })
          ) : (
            solicitud.lineas.map((l) => (
              <div key={l.id} style={s.fila}>
                <span><b>{l.nombre}</b>{l.aprobado === false ? <span style={s.tagNuevo}>NUEVO</span> : null}
                  <div style={s.meta}>{l.codigo} · {l.unidad}{l.nota ? ` · ${l.nota}` : ""}</div></span>
                <span style={s.r}>{cant(l.cantidad)}</span>
                <span style={s.r}>
                  {cant(l.cantidad_entregada)}
                  {Number(l.cantidad_no_entregada) > 0 ? <div style={s.falta}>No entregado: {cant(l.cantidad_no_entregada)}</div> : null}
                </span>
              </div>
            ))
          )}
        </div>
      </Sheet.Body>
      <Sheet.Actions style={{ gridTemplateColumns: `repeat(${editable ? 3 : puedeCancelar ? 2 : 1}, 1fr)` }}>
        {puedeCancelar ? (
          <SecondaryButton icon={Trash2} onClick={cancelar} disabled={ocupado}>Cancelar solicitud</SecondaryButton>
        ) : (
          <SecondaryButton onClick={onClose} disabled={ocupado}>Cerrar</SecondaryButton>
        )}
        {editable ? (
          <>
            <SecondaryButton icon={Save} loading={ocupado} onClick={() => guardar(false)}>Guardar borrador</SecondaryButton>
            <PrimaryButton icon={Send} loading={ocupado} onClick={() => guardar(true)}>Enviar</PrimaryButton>
          </>
        ) : puedeCancelar ? (
          <SecondaryButton onClick={onClose} disabled={ocupado}>Cerrar</SecondaryButton>
        ) : null}
      </Sheet.Actions>
      <FirmaEntregaSheet open={Boolean(firmar)} entrega={firmar} propia scope={scope}
        onClose={() => setFirmar(null)} onSigned={() => { setFirmar(null); onChanged?.(); }} />
    </Sheet>
  );
}

const s = {
  cab: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
  dos: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 },
  buscar: { display: "grid", gap: 8 },
  resultados: { display: "grid", border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD, overflow: "hidden" },
  resultado: {
    display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", textAlign: "left",
    padding: "9px 12px", background: theme.SURFACE, border: 0, borderBottom: `1px solid ${theme.BORDER}`, cursor: "pointer", color: theme.TEXT,
  },
  nuevo: { display: "grid", gridTemplateColumns: "1fr 130px auto auto", gap: 8, alignItems: "center" },
  tabla: { display: "grid", border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD, overflow: "hidden" },
  fila: {
    display: "grid", gridTemplateColumns: "1fr 110px 120px", gap: 10, alignItems: "center",
    padding: "9px 12px", borderBottom: `1px solid ${theme.BORDER}`, color: theme.TEXT, fontSize: theme.FS_BASE,
  },
  head: { background: theme.SURFACE_INSET, fontWeight: 900, fontSize: theme.FS_SM, color: theme.SLATE },
  r: { textAlign: "right" },
  num: { width: 90, padding: "6px 8px", borderRadius: theme.RADIUS_SM, border: `1px solid ${theme.BORDER}`, textAlign: "right", font: "inherit" },
  meta: { color: theme.SLATE, fontSize: theme.FS_SM, fontWeight: 600 },
  hay: { color: theme.ACCENT, fontSize: theme.FS_SM, fontWeight: 800 },
  falta: { color: theme.DANGER, fontSize: theme.FS_XS, fontWeight: 800 },
  porFirmar: {
    display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: 12,
    background: theme.WARN_BG, border: `1px solid ${theme.WARN_BORDER}`, borderRadius: theme.RADIUS_MD, color: theme.TEXT,
  },
  firmada: {
    display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: 12,
    background: theme.OK_BG, border: `1px solid ${theme.OK_BORDER}`, borderRadius: theme.RADIUS_MD, color: theme.TEXT,
  },
  tagNuevo: { marginLeft: 6, fontSize: theme.FS_XS, fontWeight: 900, color: "#92600A", background: theme.WARN_BG, borderRadius: 6, padding: "1px 6px" },
};
