import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Ban, Camera, CheckCheck, ClipboardList, FileText, PackageCheck, PenLine, Printer, Send, ShoppingCart, Sparkles, Timer, Truck, XCircle,
} from "lucide-react";
import {
  GhostButton, PrimaryButton, SecondaryButton, Sheet, Spinner, StatusPill, useConfirm, useToast, theme,
} from "../../../components/ui";
import {
  ESTADO_COMPRA, ESTADO_ORDEN, ajustarRenglon, anularEntrega, anularOrden, cancelarPendiente, cant, cerrarOrden, entregar,
  enviarACompra, generarRequisicion, leerFotoCompra, numOc, prepararFoto, registrarRecepcion, reparto, reportarCompra,
  requisicionDetalle, requisicionSoftland, subirFotoCompra, urlsFirmas,
} from "../../../services/suministros/suministrosApi";
import { imprimirListaCompra, imprimirReparto, imprimirRequisicion } from "./imprimir";
import FirmaEntregaSheet from "./FirmaEntregaSheet";

const n = (v) => Number(v || 0);
const pendienteRecibir = (l) => Math.max(0, n(l.cantidad_comprar) - n(l.cantidad_recibida) - n(l.cantidad_cancelada));
const enBodega = (l) => Math.max(0, n(l.cantidad_stock) + n(l.cantidad_recibida) - n(l.cantidad_entregada) - n(l.por_firmar));
const fecha = (d) => (d ? new Date(d).toLocaleString("es-CR", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");

/**
 * Orden consolidada: renglones sumados de varias solicitudes. Según el estado
 * y el permiso: enviar a compra, reportar lo comprado (a mano o con foto + IA),
 * validar la recepción (parcial o total), entregar a cada solicitante y cerrar.
 */
export default function OrdenSheet({ open, orden, puedeAdmin, puedeCompras, scope, almacen, onClose, onChanged }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [modo, setModo] = useState(null); // compra | recepcion | entrega
  const [form, setForm] = useState({});
  const [rep, setRep] = useState([]);
  const [ocupado, setOcupado] = useState(false);
  const [leyendo, setLeyendo] = useState(false);
  const [lectura, setLectura] = useState(null);
  const [foto, setFoto] = useState(null);
  const [firmar, setFirmar] = useState(null);
  const fileRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setModo(null);
    setForm({});
    setRep([]);
    setLectura(null);
    setFoto(null);
  }, [open, orden?.id]);

  const lineas = orden?.lineas || [];
  const aComprar = lineas.filter((l) => n(l.cantidad_comprar) > 0);
  const est = orden ? ESTADO_ORDEN[orden.estado] : null;
  const abierta = orden && !["cerrada", "cancelada"].includes(orden.estado);
  const enCompra = orden && ["en_compra", "comprada", "recibida_parcial"].includes(orden.estado);
  const hayPendiente = lineas.some((l) => pendienteRecibir(l) > 0);
  const hayParaEntregar = lineas.some((l) => enBodega(l) > 0);
  const entregas = orden?.entregas || [];
  const porFirmar = entregas.filter((e) => e.estado === "por_firmar");
  const sinReportar = entregas.filter((e) => e.estado === "firmada" && !e.requisicion_id);
  const vencida = orden?.plazo_entrega && abierta && new Date(orden.plazo_entrega) < new Date();

  async function hacer(fn, ok) {
    setOcupado(true);
    try {
      await fn();
      if (ok) toast.success(ok);
      onChanged?.();
      return true;
    } catch (e) {
      toast.error(e.message);
      return false;
    } finally {
      setOcupado(false);
    }
  }

  // ─── Compra ──────────────────────────────────────────────────────────────
  function abrirCompra() {
    const f = {};
    for (const l of aComprar) {
      f[l.id] = {
        estado: l.compra_estado === "pendiente" ? "completo" : l.compra_estado,
        cantidad: l.cantidad_comprada ?? l.cantidad_comprar,
      };
    }
    setForm(f);
    setLectura(null);
    setFoto(null);
    setModo("compra");
  }

  async function leerFoto(file) {
    if (!file) return;
    setLeyendo(true);
    try {
      const { dataUrl, blob } = await prepararFoto(file);
      const path = await subirFotoCompra({ scope, ordenId: orden.id, blob }).catch(() => null);
      setFoto({ dataUrl, path });
      const r = await leerFotoCompra({ ordenId: orden.id, dataUrl });
      const p = r.propuesta;
      setLectura(p);
      const f = { ...form };
      for (const l of p.lineas) {
        if (l.estado === "pendiente") continue;
        f[l.id] = { estado: l.estado, cantidad: l.cantidad ?? "" };
      }
      setForm(f);
      const dudas = p.lineas.filter((l) => l.revisar).length;
      if (p.orden_coincide === false) toast.warning(`La hoja dice ${p.orden_leida}, no ${numOc(orden.numero)}. Revisá la foto.`);
      else toast.success(dudas ? `Leída. Revisá ${dudas} renglón(es) marcados.` : "Leída. Revisá y confirmá.");
    } catch (e) {
      toast.error(e.message);
    } finally {
      setLeyendo(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function guardarCompra() {
    const ls = aComprar.map((l) => ({ id: l.id, estado: form[l.id]?.estado || "pendiente", cantidad: form[l.id]?.cantidad === "" ? null : n(form[l.id]?.cantidad) }));
    const sinCant = ls.find((l) => l.estado === "incompleto" && (l.cantidad === null || Number.isNaN(l.cantidad)));
    if (sinCant) return toast.info("En los incompletos indicá cuánto se compró.");
    const p = { lineas: ls };
    if (lectura) p.ocr = { orden_leida: lectura.orden_leida, orden_coincide: lectura.orden_coincide, lineas: lectura.lineas, observaciones: lectura.observaciones };
    if (foto?.path) p.foto_path = foto.path;
    const ok = await hacer(() => reportarCompra(orden.id, p), "Compra reportada. Inventario debe validar lo que llegó.");
    if (ok) setModo(null);
  }

  // ─── Recepción ───────────────────────────────────────────────────────────
  function abrirRecepcion() {
    const f = {};
    for (const l of aComprar) {
      const pend = pendienteRecibir(l);
      const comprado = l.cantidad_comprada == null ? pend : Math.max(0, n(l.cantidad_comprada) - n(l.cantidad_recibida));
      f[l.id] = { cantidad: Math.min(pend, comprado) };
    }
    setForm(f);
    setModo("recepcion");
  }

  async function guardarRecepcion() {
    const ls = aComprar.map((l) => ({ id: l.id, cantidad: n(form[l.id]?.cantidad) })).filter((l) => l.cantidad > 0);
    const excede = aComprar.find((l) => n(form[l.id]?.cantidad) > pendienteRecibir(l));
    if (excede) return toast.info(`Renglón ${excede.renglon}: se está recibiendo más de lo pendiente (${cant(pendienteRecibir(excede))}).`);
    if (!ls.length) return toast.info("Indicá al menos una cantidad recibida.");
    const ok = await hacer(() => registrarRecepcion(orden.id, { lineas: ls }), "Recepción registrada: entró al inventario.");
    if (ok) setModo(null);
  }

  // ─── Entrega ─────────────────────────────────────────────────────────────
  async function abrirEntrega() {
    setOcupado(true);
    try {
      const r = await reparto(orden.id);
      setRep(r || []);
      const f = {};
      for (const x of r || []) f[x.linea_id] = { cantidad: n(x.sugerido) };
      setForm(f);
      setModo("entrega");
    } catch (e) {
      toast.error(e.message);
    } finally {
      setOcupado(false);
    }
  }

  async function guardarEntrega() {
    const ls = rep.map((x) => ({ linea_id: x.linea_id, cantidad: n(form[x.linea_id]?.cantidad) })).filter((x) => x.cantidad > 0);
    if (!ls.length) return toast.info("No hay cantidades para entregar.");
    const ok = await hacer(() => entregar(orden.id, ls), "Entrega preparada: falta la firma de quien recibe.");
    if (ok) setModo(null);
  }

  const repPorSol = useMemo(() => {
    const m = new Map();
    for (const x of rep) {
      if (!m.has(x.solicitud_id)) m.set(x.solicitud_id, { ...x, items: [] });
      m.get(x.solicitud_id).items.push(x);
    }
    return [...m.values()];
  }, [rep]);

  // ─── Otras acciones ──────────────────────────────────────────────────────
  async function enviar() {
    const ok = await confirm({
      title: "Enviar a compra",
      message: aComprar.length
        ? `Se envían ${aComprar.length} renglón(es) a compras. Después ya no se pueden ajustar las cantidades.`
        : "Todo se cubre con inventario: la orden pasa directo a entrega.",
      confirmText: "Enviar",
    });
    if (ok) hacer(() => enviarACompra(orden.id), aComprar.length ? "Enviada a compras." : "Lista para entregar.");
  }
  async function cancelarFalta() {
    const ok = await confirm({
      title: "Cancelar lo pendiente",
      message: "Se deja de esperar lo que falta por recibir. Lo que no llegue no se va a entregar.",
      confirmText: "Cancelar pendiente",
      tone: "warning",
    });
    if (ok) hacer(() => cancelarPendiente(orden.id, null, "Cancelado desde Desk"), "Pendiente cancelado.");
  }
  async function anular() {
    const motivo = window.prompt("Motivo para anular la orden (las solicitudes vuelven a la bandeja):");
    if (!motivo || motivo.trim().length < 3) return;
    hacer(() => anularOrden(orden.id, motivo.trim()), "Orden anulada; las solicitudes volvieron a la bandeja.");
  }
  async function cerrar() {
    const faltan = lineas.some((l) => enBodega(l) > 0);
    const ok = await confirm({
      title: "Cerrar orden",
      message: faltan
        ? "Todavía hay artículos en bodega sin entregar para esta orden. Si cerrás, lo no entregado queda como «no entregado»."
        : "Lo que no se haya entregado queda como «no entregado» en cada solicitud.",
      confirmText: "Cerrar orden",
      tone: faltan ? "warning" : "default",
    });
    if (ok) hacer(() => cerrarOrden(orden.id), "Orden cerrada.");
  }
  async function ajustar(l) {
    const v = window.prompt(`Cantidad a comprar de «${l.nombre}» (pedido ${cant(l.cantidad_solicitada)}, de inventario ${cant(l.cantidad_stock)}):`, l.cantidad_comprar);
    if (v === null) return;
    const q = Number(String(v).replace(",", "."));
    if (!Number.isFinite(q) || q < 0) return toast.info("Cantidad inválida.");
    hacer(() => ajustarRenglon(l.id, q), "Renglón ajustado.");
  }

  async function imprimirReq(id) {
    try {
      const det = await requisicionDetalle(id);
      const firmas = await urlsFirmas((det.entregas || []).map((e) => e.firma_path)).catch(() => ({}));
      await imprimirRequisicion(det, firmas, { almacen });
    } catch (e) {
      toast.error(e.message);
    }
  }
  async function softland(r) {
    const ref = window.prompt(`Número de requisición en Softland para ${r.numero_formateado}:`, r.softland_ref || "");
    if (ref === null) return;
    hacer(() => requisicionSoftland(r.id, ref), "Requisición de Softland registrada.");
  }
  async function anularEnt(e) {
    const ok = await confirm({
      title: "Anular entrega",
      message: `La entrega a ${e.solicitante} no se firmó; se anula y lo apartado vuelve a estar disponible.`,
      confirmText: "Anular",
      tone: "warning",
    });
    if (ok) hacer(() => anularEntrega(e.id, "Anulada antes de firmar"), "Entrega anulada.");
  }

  if (!orden) return null;
  const leidaDe = (id) => lectura?.lineas?.find((x) => x.id === id);

  return (
    <Sheet open={open} onClose={onClose} title={`${numOc(orden.numero)} · ${est?.label || ""}`} maxWidth={980}>
      <Sheet.Body>
        <div style={s.cab}>
          <StatusPill tone={est?.tone} icon={null}>{est?.label}</StatusPill>
          {orden.plazo_entrega ? (
            <StatusPill tone={vencida ? "danger" : "neutral"} icon={Timer}>
              {vencida ? "Vencida · " : "Entregar a más tardar "}{fecha(orden.plazo_entrega)}
            </StatusPill>
          ) : null}
          {orden.origen === "automatico" ? <span style={s.meta}>Corte automático</span> : null}
          <span style={s.meta}>{(orden.solicitudes || []).length} solicitud(es): {(orden.solicitudes || []).map((x) => `${x.numero_formateado} ${x.solicitante || ""}`).join(" · ")}</span>
        </div>
        <div style={s.botones}>
          {aComprar.length ? (
            <GhostButton size="sm" icon={Printer} onClick={() => imprimirListaCompra(orden, { almacen }).catch((e) => toast.error(e.message))}>
              Lista de compra
            </GhostButton>
          ) : null}
          {puedeAdmin && hayParaEntregar ? (
            <GhostButton size="sm" icon={ClipboardList}
              onClick={() => reparto(orden.id).then((r) => imprimirReparto(orden, r || [], { almacen })).catch((e) => toast.error(e.message))}>
              Reporte de entregas
            </GhostButton>
          ) : null}
        </div>

        {/* Renglones */}
        {modo !== "entrega" ? (
          <div style={s.tablaWrap}>
            <table style={s.tabla}>
              <thead>
                <tr>
                  <th style={s.th}>#</th><th style={s.th}>Artículo</th>
                  <th style={s.thN}>Pedido</th><th style={s.thN}>De stock</th><th style={s.thN}>Comprar</th>
                  <th style={s.th}>Compra</th><th style={s.thN}>Recibido</th><th style={s.thN}>Entregado</th>
                  {modo ? <th style={s.thN}>{modo === "compra" ? "Reportar" : "Recibir ahora"}</th> : null}
                </tr>
              </thead>
              <tbody>
                {lineas.map((l) => {
                  const ec = ESTADO_COMPRA[l.compra_estado];
                  const leida = leidaDe(l.id);
                  const enForm = modo && n(l.cantidad_comprar) > 0;
                  return (
                    <tr key={l.id} style={leida?.revisar ? s.revisar : undefined}>
                      <td style={s.td}><b>{l.renglon}</b></td>
                      <td style={s.td}>
                        <b>{l.nombre}</b>{l.aprobado === false ? <span style={s.tagNuevo}>NUEVO</span> : null}
                        <div style={s.meta}>{l.codigo} · {l.unidad}</div>
                        {leida?.motivo ? <div style={s.aviso}><Sparkles size={12} /> {leida.motivo}</div> : null}
                      </td>
                      <td style={s.tdN}>{cant(l.cantidad_solicitada)}</td>
                      <td style={s.tdN}>{cant(l.cantidad_stock)}</td>
                      <td style={s.tdN}>
                        {orden.estado === "consolidada" && puedeAdmin ? (
                          <button type="button" style={s.link} onClick={() => ajustar(l)}>{cant(l.cantidad_comprar)}</button>
                        ) : cant(l.cantidad_comprar)}
                      </td>
                      <td style={s.td}>
                        {n(l.cantidad_comprar) > 0 ? (
                          <>
                            <StatusPill tone={ec?.tone} icon={null}>{ec?.label}</StatusPill>
                            {l.cantidad_comprada != null ? <div style={s.meta}>Compró {cant(l.cantidad_comprada)}</div> : null}
                          </>
                        ) : <span style={s.meta}>—</span>}
                      </td>
                      <td style={s.tdN}>
                        {cant(l.cantidad_recibida)}
                        {n(l.cantidad_cancelada) > 0 ? <div style={s.falta}>Cancelado {cant(l.cantidad_cancelada)}</div> : null}
                        {pendienteRecibir(l) > 0 && enCompra ? <div style={s.meta}>Falta {cant(pendienteRecibir(l))}</div> : null}
                      </td>
                      <td style={s.tdN}>{cant(l.cantidad_entregada)}</td>
                      {modo === "compra" ? (
                        <td style={s.tdN}>
                          {enForm ? (
                            <div style={s.compra}>
                              <select style={s.sel} value={form[l.id]?.estado || "pendiente"}
                                onChange={(e) => setForm({ ...form, [l.id]: { ...form[l.id], estado: e.target.value, cantidad: e.target.value === "completo" ? l.cantidad_comprar : e.target.value === "no_comprado" ? 0 : form[l.id]?.cantidad } })}>
                                <option value="completo">Completo</option>
                                <option value="incompleto">Incompleto</option>
                                <option value="no_comprado">No comprado</option>
                                <option value="pendiente">Sin reportar</option>
                              </select>
                              {form[l.id]?.estado === "incompleto" ? (
                                <input type="number" min="0" style={s.num} value={form[l.id]?.cantidad ?? ""}
                                  onChange={(e) => setForm({ ...form, [l.id]: { ...form[l.id], cantidad: e.target.value } })} />
                              ) : null}
                            </div>
                          ) : null}
                        </td>
                      ) : null}
                      {modo === "recepcion" ? (
                        <td style={s.tdN}>
                          {enForm && pendienteRecibir(l) > 0 ? (
                            <input type="number" min="0" style={s.num} value={form[l.id]?.cantidad ?? 0}
                              onChange={(e) => setForm({ ...form, [l.id]: { cantidad: e.target.value } })} />
                          ) : <span style={s.meta}>—</span>}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}

        {modo === "compra" ? (
          <div style={s.panel}>
            <div style={s.panelTit}><Camera size={16} /> Cargar con foto de la hoja marcada</div>
            <div style={s.meta}>
              La IA lee las casillas Completo / Incompleto y las cantidades escritas a mano, y llena el reporte. Revisá lo marcado en amarillo antes de guardar.
            </div>
            <div style={s.botones}>
              <input ref={fileRef} type="file" accept="image/*" capture="environment" style={{ display: "none" }}
                onChange={(e) => leerFoto(e.target.files?.[0])} />
              <SecondaryButton icon={Camera} loading={leyendo} onClick={() => fileRef.current?.click()}>
                {foto ? "Otra foto" : "Tomar o subir foto"}
              </SecondaryButton>
              {leyendo ? <span style={s.meta}><Spinner size={14} /> Leyendo la hoja…</span> : null}
              {lectura ? (
                <span style={lectura.orden_coincide === false ? s.falta : s.hay}>
                  {lectura.orden_coincide === false ? `Ojo: la hoja dice ${lectura.orden_leida}` : `Hoja ${lectura.orden_leida || "sin número visible"}`}
                  {lectura.sin_leer?.length ? ` · sin leer: ${lectura.sin_leer.join(", ")}` : ""}
                </span>
              ) : null}
            </div>
            {foto ? <img src={foto.dataUrl} alt="Hoja de compra" style={s.foto} /> : null}
            {lectura?.observaciones ? <div style={s.meta}>IA: {lectura.observaciones}</div> : null}
          </div>
        ) : null}

        {modo === "entrega" ? (
          <div style={s.stack}>
            {repPorSol.length === 0 ? <div style={s.meta}>Nada pendiente de entregar.</div> : null}
            {repPorSol.map((g) => (
              <div key={g.solicitud_id} style={s.panel}>
                <div style={s.panelTit}>
                  <Truck size={16} /> SOL-{String(g.solicitud_numero).padStart(6, "0")} · {g.solicitante}
                  {g.numero_ficha ? <span style={s.meta}> · ficha {g.numero_ficha}</span> : null}
                  {g.area ? <span style={s.meta}> · {g.area}</span> : null}
                </div>
                {g.items.map((x) => (
                  <div key={x.linea_id} style={s.filaEnt}>
                    <span><b>{x.nombre}</b> <span style={s.meta}>{x.codigo} · {x.unidad}</span></span>
                    <span style={s.meta}>Pidió {cant(x.cantidad)} · entregado {cant(x.entregada)} · pendiente {cant(x.pendiente)}</span>
                    <input type="number" min="0" max={x.pendiente} style={s.num} value={form[x.linea_id]?.cantidad ?? 0}
                      disabled={n(x.pendiente) === 0}
                      onChange={(e) => setForm({ ...form, [x.linea_id]: { cantidad: e.target.value } })} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : null}
        {!modo && entregas.length ? (
          <div style={s.panel}>
            <div style={s.panelTit}><Truck size={16} /> Entregas</div>
            {entregas.map((e) => (
              <div key={e.id} style={s.filaEnt}>
                <span>
                  <b>{e.solicitud} · {e.solicitante}</b>
                  <div style={s.meta}>{(e.lineas || []).map((l) => `${cant(l.cantidad)} ${l.unidad} ${l.nombre}`).join(" · ")}</div>
                </span>
                <span style={e.estado === "firmada" ? s.hay : s.aviso}>
                  {e.estado === "firmada" ? `Firmó ${e.recibe_nombre || ""} · ${fecha(e.firmada_at)}` : "Esperando firma"}
                </span>
                {e.estado === "por_firmar" && puedeAdmin ? (
                  <span style={s.botones}>
                    <PrimaryButton size="sm" icon={PenLine} onClick={() => setFirmar(e)}>Firmar</PrimaryButton>
                    <GhostButton size="sm" icon={XCircle} onClick={() => anularEnt(e)} aria-label="Anular" />
                  </span>
                ) : <span />}
              </div>
            ))}
          </div>
        ) : null}

        {!modo && ((orden.requisiciones || []).length || (puedeAdmin && sinReportar.length)) ? (
          <div style={s.panel}>
            <div style={s.panelTit}><FileText size={16} /> Reporte para requisición (Softland)</div>
            {(orden.requisiciones || []).map((r) => (
              <div key={r.id} style={s.filaEnt}>
                <span><b>{r.numero_formateado}</b> <span style={s.meta}>{fecha(r.created_at)}{r.automatica ? " · automático" : ""}</span></span>
                <span style={r.softland_ref ? s.hay : s.aviso}>{r.softland_ref ? `Softland ${r.softland_ref}` : "Falta registrar en Softland"}</span>
                <span style={s.botones}>
                  <GhostButton size="sm" icon={Printer} onClick={() => imprimirReq(r.id)}>Imprimir</GhostButton>
                  {puedeAdmin ? <GhostButton size="sm" onClick={() => softland(r)}>Softland</GhostButton> : null}
                </span>
              </div>
            ))}
            {puedeAdmin && sinReportar.length ? (
              <div style={s.botones}>
                <SecondaryButton size="sm" icon={FileText} loading={ocupado}
                  onClick={() => hacer(() => generarRequisicion(orden.id), "Reporte para requisición generado.")}>
                  Generar reporte de {sinReportar.length} entrega(s) firmada(s)
                </SecondaryButton>
                <span style={s.meta}>Se genera solo cuando la orden se completa; usalo para entregas parciales.</span>
              </div>
            ) : null}
          </div>
        ) : null}
      </Sheet.Body>

      <Sheet.Actions style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
        {modo ? (
          <>
            <SecondaryButton onClick={() => setModo(null)} disabled={ocupado || leyendo}>Volver</SecondaryButton>
            {modo === "compra" ? <PrimaryButton icon={ShoppingCart} loading={ocupado} disabled={leyendo} onClick={guardarCompra}>Guardar reporte de compra</PrimaryButton> : null}
            {modo === "recepcion" ? <PrimaryButton icon={PackageCheck} loading={ocupado} onClick={guardarRecepcion}>Validar recepción</PrimaryButton> : null}
            {modo === "entrega" ? <PrimaryButton icon={Truck} loading={ocupado} onClick={guardarEntrega}>Preparar entrega (para firma)</PrimaryButton> : null}
          </>
        ) : (
          <>
            {puedeAdmin && orden.estado === "consolidada" ? <SecondaryButton icon={Ban} onClick={anular} disabled={ocupado}>Anular</SecondaryButton> : null}
            {puedeAdmin && orden.estado === "consolidada" ? <PrimaryButton icon={Send} loading={ocupado} onClick={enviar}>Enviar a compra</PrimaryButton> : null}
            {puedeCompras && enCompra && aComprar.length ? <SecondaryButton icon={ShoppingCart} onClick={abrirCompra} disabled={ocupado}>Reportar compra</SecondaryButton> : null}
            {puedeAdmin && enCompra && hayPendiente ? <SecondaryButton icon={XCircle} onClick={cancelarFalta} disabled={ocupado}>Cancelar pendiente</SecondaryButton> : null}
            {puedeAdmin && enCompra && hayPendiente ? <PrimaryButton icon={PackageCheck} onClick={abrirRecepcion} disabled={ocupado}>Registrar recepción</PrimaryButton> : null}
            {puedeAdmin && abierta && hayParaEntregar ? <PrimaryButton icon={Truck} loading={ocupado} onClick={abrirEntrega}>Entregar</PrimaryButton> : null}
            {puedeAdmin && abierta && orden.estado !== "consolidada" && !hayPendiente && !porFirmar.length ? <SecondaryButton icon={CheckCheck} onClick={cerrar} disabled={ocupado}>Cerrar orden</SecondaryButton> : null}
            <SecondaryButton onClick={onClose}>Cerrar</SecondaryButton>
          </>
        )}
      </Sheet.Actions>
      <FirmaEntregaSheet open={Boolean(firmar)} entrega={firmar} propia={false} scope={scope}
        onClose={() => setFirmar(null)} onSigned={() => { setFirmar(null); onChanged?.(); }} />
    </Sheet>
  );
}

const s = {
  stack: { display: "grid", gap: 12 },
  cab: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
  botones: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" },
  meta: { color: theme.SLATE, fontSize: theme.FS_SM, fontWeight: 600 },
  hay: { color: theme.ACCENT, fontSize: theme.FS_SM, fontWeight: 800 },
  falta: { color: theme.DANGER, fontSize: theme.FS_XS, fontWeight: 800 },
  aviso: { color: "#92600A", fontSize: theme.FS_XS, fontWeight: 800, display: "flex", gap: 4, alignItems: "center" },
  tablaWrap: { overflowX: "auto", border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD },
  tabla: { width: "100%", borderCollapse: "collapse", fontSize: theme.FS_BASE, color: theme.TEXT },
  th: { textAlign: "left", padding: "8px 10px", background: theme.SURFACE_INSET, fontSize: theme.FS_SM, color: theme.SLATE, fontWeight: 900, whiteSpace: "nowrap" },
  thN: { textAlign: "right", padding: "8px 10px", background: theme.SURFACE_INSET, fontSize: theme.FS_SM, color: theme.SLATE, fontWeight: 900, whiteSpace: "nowrap" },
  td: { padding: "8px 10px", borderTop: `1px solid ${theme.BORDER}`, verticalAlign: "top" },
  tdN: { padding: "8px 10px", borderTop: `1px solid ${theme.BORDER}`, verticalAlign: "top", textAlign: "right" },
  revisar: { background: theme.WARN_BG },
  link: { background: "none", border: 0, color: theme.ACCENT, fontWeight: 900, cursor: "pointer", textDecoration: "underline", font: "inherit" },
  compra: { display: "flex", gap: 6, justifyContent: "flex-end" },
  sel: { padding: "5px 6px", borderRadius: theme.RADIUS_SM, border: `1px solid ${theme.BORDER}`, font: "inherit", fontSize: theme.FS_SM },
  num: { width: 80, padding: "5px 8px", borderRadius: theme.RADIUS_SM, border: `1px solid ${theme.BORDER}`, textAlign: "right", font: "inherit" },
  panel: { display: "grid", gap: 8, padding: 12, border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD, background: theme.SURFACE_SOFT },
  panelTit: { display: "flex", alignItems: "center", gap: 6, fontWeight: 900, color: theme.TEXT, flexWrap: "wrap" },
  foto: { maxWidth: "100%", maxHeight: 360, objectFit: "contain", borderRadius: theme.RADIUS_SM, border: `1px solid ${theme.BORDER}` },
  filaEnt: { display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto auto", gap: 10, alignItems: "center", paddingTop: 6, borderTop: `1px solid ${theme.BORDER}` },
  tagNuevo: { marginLeft: 6, fontSize: theme.FS_XS, fontWeight: 900, color: "#92600A", background: theme.WARN_BG, borderRadius: 6, padding: "1px 6px" },
};
