// Documentos imprimibles de suministros (abren una ventana lista para
// «Imprimir → Guardar como PDF»): proforma de solicitud, lista de compra con
// casillas Completo / Incompleto, reparto de entregas y etiquetas QR.

import QRCode from "qrcode";
import logo from "../../../assets/AppOLO_logo.png";
import { cant, enlaceQr, numOc, numSol } from "../../../services/suministros/suministrosApi";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const fecha = (d) =>
  d ? new Date(d).toLocaleString("es-CR", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Costa_Rica" }) : "—";

const qr = (texto) => QRCode.toDataURL(texto, { margin: 1, width: 220, errorCorrectionLevel: "M" });

const CSS = `
  *{box-sizing:border-box} body{font:12px/1.45 Arial,Helvetica,sans-serif;color:#111;margin:18mm 14mm}
  header{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:3px solid #089F8A;padding-bottom:10px;margin-bottom:14px}
  header .marca{display:flex;gap:12px;align-items:center} header img.logo{height:44px}
  h1{font-size:19px;margin:0;color:#0F172A} h2{font-size:14px;margin:18px 0 6px;color:#089F8A;border-bottom:1px solid #cfe9e4;padding-bottom:3px}
  .sub{color:#475569;font-size:11px} .num{font-size:22px;font-weight:800;letter-spacing:.5px;color:#0F172A}
  .qr{text-align:center} .qr img{width:104px;height:104px} .qr div{font-size:10px;color:#475569}
  .meta{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 18px;margin:0 0 12px}
  .meta b{display:block;font-size:10px;color:#64748B;text-transform:uppercase;letter-spacing:.4px}
  table{width:100%;border-collapse:collapse} th,td{border-bottom:1px solid #d6dbe3;padding:6px;text-align:left;vertical-align:middle}
  th{background:#E6F6F3;font-size:10.5px;text-transform:uppercase;letter-spacing:.3px} td.n,th.n{text-align:right} td.c,th.c{text-align:center}
  .box{display:inline-block;width:16px;height:16px;border:1.6px solid #111;border-radius:3px;vertical-align:middle}
  .linea{display:inline-block;min-width:70px;border-bottom:1.4px solid #111;height:16px}
  .nuevo{font-size:9.5px;font-weight:700;color:#92600A;background:#FFF4DF;border-radius:4px;padding:1px 4px;margin-left:4px}
  .firmas{display:grid;grid-template-columns:1fr 1fr;gap:40px;margin-top:42px} .firmas div{border-top:1px solid #111;padding-top:4px;text-align:center;font-size:11px}
  .nota{margin-top:10px;padding:8px 10px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px}
  .pie{margin-top:18px;color:#64748B;font-size:10px}
  .salto{page-break-before:always}
  .etiquetas{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  .etq{border:1px dashed #94A3B8;border-radius:8px;padding:8px;text-align:center;break-inside:avoid}
  .etq img{width:120px;height:120px} .etq b{display:block;font-size:12px} .etq span{font-size:10.5px;color:#475569}
  @media print{body{margin:10mm} .noprint{display:none}}
`;

function abrir(titulo, cuerpo) {
  const w = window.open("", "_blank");
  if (!w) throw new Error("El navegador bloqueó la ventana. Permití ventanas emergentes para imprimir.");
  w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(titulo)}</title>
<style>${CSS}</style></head><body>
<div class="noprint" style="margin-bottom:12px"><button onclick="window.print()" style="padding:8px 14px;font-weight:700">Imprimir / Guardar PDF</button></div>
${cuerpo}
<script>window.onload=()=>setTimeout(()=>window.print(),350)</script></body></html>`);
  w.document.close();
}

const encabezado = async ({ titulo, sub, numero, tipo, n }) => {
  const img = await qr(enlaceQr(tipo, n));
  const logoUrl = new URL(logo, window.location.origin).href;
  return `<header>
    <div class="marca"><img class="logo" src="${logoUrl}" alt="OLO"><div><h1>${esc(titulo)}</h1><div class="sub">${esc(sub)}</div></div></div>
    <div class="qr"><img src="${img}" alt="QR"><div class="num">${esc(numero)}</div></div>
  </header>`;
};

/** Proforma de una solicitud (coordinador). */
export async function imprimirSolicitud(s, { almacen } = {}) {
  const numero = numSol(s.numero);
  const filas = (s.lineas || [])
    .map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.codigo)}</td><td>${esc(l.nombre)}${l.aprobado === false ? '<span class="nuevo">NUEVO</span>' : ""}
      ${l.nota ? `<div class="sub">${esc(l.nota)}</div>` : ""}</td><td>${esc(l.unidad)}</td><td class="n">${cant(l.cantidad)}</td>
      <td class="n">${l.cantidad_entregada ? cant(l.cantidad_entregada) : ""}</td></tr>`)
    .join("");
  const cuerpo = `${await encabezado({ titulo: "Solicitud de suministros", sub: `OLO Logistics${almacen ? ` · ${almacen}` : ""}`, numero, tipo: "sol", n: s.numero })}
    <div class="meta">
      <div><b>Solicitante</b>${esc(s.solicitante || "—")}</div>
      <div><b>Ficha</b>${esc(s.numero_ficha || "—")}</div>
      <div><b>Área</b>${esc(s.area || "—")}</div>
      <div><b>Creada</b>${fecha(s.created_at)}</div>
      <div><b>Enviada</b>${fecha(s.enviada_at)}</div>
      <div><b>Estado</b>${esc(s.estado)}${s.orden_numero ? ` · ${esc(s.orden_numero)}` : ""}</div>
    </div>
    <table><thead><tr><th>#</th><th>Código</th><th>Artículo</th><th>Unidad</th><th class="n">Cantidad</th><th class="n">Entregado</th></tr></thead>
    <tbody>${filas}</tbody></table>
    ${s.nota ? `<div class="nota"><b>Nota:</b> ${esc(s.nota)}</div>` : ""}
    <div class="firmas"><div>Solicita</div><div>Recibe conforme</div></div>
    <div class="pie">Generado ${fecha(new Date())} · AppOLO · Inventario de suministros</div>`;
  abrir(numero, cuerpo);
}

/** Lista de compra con casillas para marcar a mano (la lee la IA desde la foto). */
export async function imprimirListaCompra(o, { almacen } = {}) {
  const numero = numOc(o.numero);
  const lineas = (o.lineas || []).filter((l) => Number(l.cantidad_comprar) > 0);
  const filas = lineas
    .map((l) => `<tr><td class="c"><b>${l.renglon}</b></td><td>${esc(l.nombre)}${l.aprobado === false ? '<span class="nuevo">NUEVO · cotizar</span>' : ""}<div class="sub">${esc(l.codigo)}</div></td>
      <td>${esc(l.unidad)}</td><td class="n"><b>${cant(l.cantidad_comprar)}</b></td>
      <td class="c"><span class="box"></span></td><td class="c"><span class="box"></span></td><td class="c"><span class="linea"></span></td></tr>`)
    .join("");
  const cuerpo = `${await encabezado({ titulo: "Lista de compra de suministros", sub: `OLO Logistics${almacen ? ` · ${almacen}` : ""}`, numero, tipo: "oc", n: o.numero })}
    <div class="meta">
      <div><b>Orden</b>${esc(numero)}</div>
      <div><b>Consolidada</b>${fecha(o.created_at)}</div>
      <div><b>Enviada a compra</b>${fecha(o.enviada_compra_at)}</div>
      <div><b>Solicitudes</b>${(o.solicitudes || []).length}</div>
      <div><b>Renglones a comprar</b>${lineas.length}</div>
      <div><b>Preparó</b>${esc(o.creada_por_nombre || "—")}</div>
    </div>
    <table><thead><tr><th class="c">#</th><th>Artículo</th><th>Unidad</th><th class="n">Pedido</th><th class="c">Completo</th><th class="c">Incompleto</th><th class="c">Cant. comprada</th></tr></thead>
    <tbody>${filas}</tbody></table>
    <div class="nota">Marcá <b>Completo</b> si se compró todo lo pedido, o <b>Incompleto</b> y escribí la cantidad que sí se compró (0 si no se consiguió). Después tomale una foto clara a esta hoja desde AppOLO para cargarla.</div>
    <div class="firmas"><div>Compró</div><div>Recibió en bodega</div></div>
    <div class="pie">Generado ${fecha(new Date())} · AppOLO · Inventario de suministros</div>`;
  abrir(`Compra ${numero}`, cuerpo);
}

/** Qué entregar a cada solicitante (una hoja por solicitud). */
export async function imprimirReparto(o, filas, { almacen } = {}) {
  const porSol = new Map();
  for (const f of filas) {
    if (!(Number(f.sugerido) > 0 || Number(f.pendiente) > 0)) continue;
    if (!porSol.has(f.solicitud_id)) porSol.set(f.solicitud_id, { ...f, items: [] });
    porSol.get(f.solicitud_id).items.push(f);
  }
  if (!porSol.size) throw new Error("No hay nada pendiente de entregar en esta orden.");
  const hojas = [];
  let i = 0;
  for (const s of porSol.values()) {
    const filasHtml = s.items
      .map((f) => `<tr><td>${esc(f.codigo)}</td><td>${esc(f.nombre)}</td><td>${esc(f.unidad)}</td><td class="n">${cant(f.cantidad)}</td>
        <td class="n">${cant(f.entregada)}</td><td class="n"><b>${cant(f.sugerido)}</b></td><td class="n">${cant(Math.max(0, f.pendiente - f.sugerido))}</td></tr>`)
      .join("");
    hojas.push(`<div class="${i++ ? "salto" : ""}">${await encabezado({ titulo: "Entrega de suministros", sub: `${numOc(o.numero)}${almacen ? ` · ${almacen}` : ""}`, numero: numSol(s.solicitud_numero), tipo: "sol", n: s.solicitud_numero })}
      <div class="meta"><div><b>Para</b>${esc(s.solicitante || "—")}</div><div><b>Ficha</b>${esc(s.numero_ficha || "—")}</div><div><b>Área</b>${esc(s.area || "—")}</div></div>
      <table><thead><tr><th>Código</th><th>Artículo</th><th>Unidad</th><th class="n">Pedido</th><th class="n">Ya entregado</th><th class="n">Entregar hoy</th><th class="n">Queda pendiente</th></tr></thead>
      <tbody>${filasHtml}</tbody></table>
      <div class="firmas"><div>Entrega (inventario)</div><div>Recibe conforme</div></div></div>`);
  }
  abrir(`Entregas ${numOc(o.numero)}`, hojas.join("") + `<div class="pie">Generado ${fecha(new Date())} · AppOLO</div>`);
}

/** Etiquetas QR de artículos para pegar en el estante (salidas por escaneo). */
export async function imprimirEtiquetas(articulos) {
  const base = window.location.origin;
  const items = await Promise.all(
    articulos.map(async (a) => {
      const img = await qr(`${base}/servicios-generales/suministros?art=${encodeURIComponent(a.codigo)}`);
      return `<div class="etq"><img src="${img}" alt="QR"><b>${esc(a.nombre)}</b><span>${esc(a.codigo)} · ${esc(a.unidad)}</span></div>`;
    })
  );
  abrir("Etiquetas de suministros", `<h1>Etiquetas de suministros</h1><p class="sub">${articulos.length} artículo(s)</p><div class="etiquetas">${items.join("")}</div>`);
}

/**
 * Reporte para requisición: lo ENTREGADO y firmado, consolidado por artículo
 * (para registrar la salida en Softland) + detalle por solicitante con su firma.
 */
export async function imprimirRequisicion(r, firmas = {}, { almacen } = {}) {
  const logoUrl = new URL(logo, window.location.origin).href;
  const img = await qr(r.numero_formateado);
  const consolidado = (r.consolidado || [])
    .map((c, i) => `<tr><td>${i + 1}</td><td>${esc(c.codigo)}</td><td>${esc(c.nombre)}</td><td>${esc(c.categoria)}</td>
      <td>${esc(c.unidad)}</td><td class="n"><b>${cant(c.cantidad)}</b></td><td class="n">${c.solicitudes}</td></tr>`)
    .join("");
  const entregas = (r.entregas || [])
    .map((e) => {
      const ls = (e.lineas || []).map((l) => `<tr><td>${esc(l.codigo)}</td><td>${esc(l.nombre)}</td><td>${esc(l.unidad)}</td><td class="n">${cant(l.cantidad)}</td></tr>`).join("");
      const f = firmas[e.firma_path];
      return `<h3>${esc(e.solicitud)} · ${esc(e.solicitante || "")}${e.numero_ficha ? ` · ficha ${esc(e.numero_ficha)}` : ""}${e.area ? ` · ${esc(e.area)}` : ""}</h3>
        <table><thead><tr><th>Código</th><th>Artículo</th><th>Unidad</th><th class="n">Entregado</th></tr></thead><tbody>${ls}</tbody></table>
        <div style="display:flex;gap:18px;align-items:center;margin:6px 0 4px">
          ${f ? `<img src="${f}" alt="Firma" style="height:56px;border-bottom:1px solid #111">` : '<span class="sub">(firma no disponible)</span>'}
          <span class="sub">Recibió: <b>${esc(e.recibe_nombre || "—")}</b> · ${fecha(e.firmada_at)}</span>
        </div>`;
    })
    .join("");
  const cuerpo = `<header>
      <div class="marca"><img class="logo" src="${logoUrl}" alt="OLO"><div><h1>Reporte para requisición</h1>
        <div class="sub">OLO Logistics${almacen ? ` · ${esc(almacen)}` : ""} · Suministros entregados para rebajar en Softland</div></div></div>
      <div class="qr"><img src="${img}" alt="QR"><div class="num">${esc(r.numero_formateado)}</div></div>
    </header>
    <div class="meta">
      <div><b>Orden</b>${esc(r.orden_numero)}</div>
      <div><b>Generado</b>${fecha(r.created_at)}${r.automatica ? " (automático)" : ""}</div>
      <div><b>Entregas firmadas</b>${(r.entregas || []).length}</div>
      <div><b>Requisición Softland</b>${esc(r.softland_ref || "Pendiente")}</div>
      <div><b>Registrada por</b>${esc(r.softland_por_nombre || "—")}</div>
      <div><b>Fecha registro</b>${fecha(r.softland_at)}</div>
    </div>
    <h2>1. Consolidado entregado (rebajar en Softland)</h2>
    <table><thead><tr><th>#</th><th>Código</th><th>Artículo</th><th>Categoría</th><th>Unidad</th><th class="n">Cantidad</th><th class="n">Solicitudes</th></tr></thead>
    <tbody>${consolidado}</tbody></table>
    <h2>2. Detalle por solicitante (con firma de recibido)</h2>
    ${entregas}
    <div class="firmas"><div>Preparó (inventario)</div><div>Registró en Softland</div></div>
    <div class="pie">Generado ${fecha(new Date())} · AppOLO · Inventario de suministros</div>`;
  abrir(r.numero_formateado, cuerpo);
}
