import React, { useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { Field, PrimaryButton, SecondaryButton, Sheet, StatusPill, useToast, theme } from "../../../components/ui";
import { cant, importarArticulos } from "../../../services/suministros/suministrosApi";

const LOTE = 500;

// Encabezados aceptados (sin tildes, minúsculas) → campo.
const COLUMNAS = {
  codigo: ["codigo", "cod", "code", "articulo codigo", "codigo articulo", "sku"],
  nombre: ["descripcion", "nombre", "articulo", "detalle", "description"],
  categoria: ["categoria", "familia", "grupo", "clase"],
  unidad: ["unidad", "unidad de medida", "um", "u/m", "medida"],
  stock_minimo: ["stock minimo", "minimo", "stock min", "min"],
  existencia: ["existencia", "existencias", "cantidad", "stock", "saldo", "inventario", "conteo"],
};

const norm = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const texto = (c) => {
  const v = c?.value;
  if (v == null) return "";
  if (typeof v === "object") return String(v.result ?? v.text ?? (v.richText ? v.richText.map((x) => x.text).join("") : ""));
  return String(v);
};
const numero = (t) => {
  const s = String(t ?? "").trim().replace(/\s/g, "");
  if (!s) return null;
  const n = Number(s.includes(",") && !s.includes(".") ? s.replace(",", ".") : s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : NaN;
};
const prefijo = (c) => (String(c).match(/^[A-Za-z]+/) || ["(sin letras)"])[0].toUpperCase();

async function cargarExcelJS() {
  const m = await import("exceljs");
  return m.default || m;
}

/** Lee la primera hoja con encabezados reconocibles → { filas, columnas, errores }. */
async function leerArchivo(file) {
  const ExcelJS = await cargarExcelJS();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  for (const ws of wb.worksheets) {
    // Busca la fila de encabezados en las primeras 10.
    for (let h = 1; h <= Math.min(10, ws.rowCount); h++) {
      const mapa = {};
      ws.getRow(h).eachCell((c, col) => {
        const k = norm(texto(c));
        for (const [campo, alias] of Object.entries(COLUMNAS)) if (!mapa[campo] && alias.includes(k)) mapa[campo] = col;
      });
      if (!mapa.codigo || !mapa.nombre) continue;
      const filas = [];
      for (let i = h + 1; i <= ws.rowCount; i++) {
        const r = ws.getRow(i);
        const get = (campo) => (mapa[campo] ? texto(r.getCell(mapa[campo])).trim() : "");
        const fila = { fila: i, codigo: get("codigo"), nombre: get("nombre").replace(/\s+/g, " ") };
        if (!fila.codigo && !fila.nombre) continue;
        if (mapa.categoria) fila.categoria = get("categoria") || null;
        if (mapa.unidad) fila.unidad = get("unidad") || null;
        if (mapa.stock_minimo) fila.stock_minimo = numero(get("stock_minimo"));
        if (mapa.existencia) fila.existencia = numero(get("existencia"));
        filas.push(fila);
      }
      return { hoja: ws.name, filas, columnas: Object.keys(mapa) };
    }
  }
  throw new Error("No encontré una hoja con columnas «Código» y «Descripción».");
}

async function descargarPlantilla() {
  const ExcelJS = await cargarExcelJS();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Artículos");
  ws.columns = [
    { header: "Código", key: "c", width: 14 },
    { header: "Descripción", key: "n", width: 48 },
    { header: "Categoría", key: "g", width: 18 },
    { header: "Unidad", key: "u", width: 12 },
    { header: "Stock mínimo", key: "m", width: 14 },
    { header: "Existencia", key: "e", width: 12 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.addRow({ c: "AN000029", n: "ALCOHOL EN SPRAY", g: "Limpieza", u: "Unidad", m: 5, e: 12 });
  ws.addRow({ c: "AN000038", n: "AMPO TAMAÑO CARTA", g: "Oficina", u: "Unidad", m: 10, e: "" });
  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "plantilla_suministros.xlsx" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * Carga del maestro de suministros desde Excel. Solo Código y Descripción son
 * obligatorios; Categoría, Unidad, Stock mínimo y Existencia son opcionales.
 * La existencia se ajusta en el almacén actual (deja movimiento «ajuste»).
 */
export default function ImportarArticulosSheet({ open, articulos, almacen, onClose, onDone }) {
  const toast = useToast();
  const input = useRef(null);
  const [archivo, setArchivo] = useState(null); // { nombre, hoja, filas, columnas }
  const [prefOff, setPrefOff] = useState(new Set());
  const [motivo, setMotivo] = useState("");
  const [leyendo, setLeyendo] = useState(false);
  const [subiendo, setSubiendo] = useState(null); // { hechos, total }
  const [resultado, setResultado] = useState(null);

  const existentes = useMemo(() => new Set((articulos || []).map((a) => String(a.codigo).toLowerCase())), [articulos]);

  const analisis = useMemo(() => {
    if (!archivo) return null;
    const vistos = new Map();
    const prefijos = new Map();
    const filas = [];
    const errores = [];
    for (const f of archivo.filas) {
      const p = prefijo(f.codigo);
      prefijos.set(p, (prefijos.get(p) || 0) + 1);
      if (prefOff.has(p)) continue;
      let err = null;
      if (!f.codigo) err = "Falta el código";
      else if (!f.nombre || f.nombre.length < 2) err = "Falta la descripción";
      else if (f.nombre.length > 250) err = "Descripción de más de 250 caracteres";
      else if (Number.isNaN(f.stock_minimo) || Number.isNaN(f.existencia)) err = "Número inválido";
      else if (f.existencia < 0 || f.stock_minimo < 0) err = "Cantidad negativa";
      else if (vistos.has(f.codigo.toLowerCase())) err = `Código repetido (fila ${vistos.get(f.codigo.toLowerCase())})`;
      if (err) errores.push({ ...f, error: err });
      else {
        vistos.set(f.codigo.toLowerCase(), f.fila);
        filas.push({ ...f, nuevo: !existentes.has(f.codigo.toLowerCase()) });
      }
    }
    return {
      filas,
      errores,
      prefijos: [...prefijos.entries()].sort(),
      nuevos: filas.filter((f) => f.nuevo).length,
      conExistencia: filas.filter((f) => f.existencia != null).length,
    };
  }, [archivo, prefOff, existentes]);

  function cerrar() {
    if (subiendo) return;
    setArchivo(null);
    setPrefOff(new Set());
    setMotivo("");
    setResultado(null);
    onClose?.();
  }

  async function elegir(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setLeyendo(true);
    setResultado(null);
    try {
      const r = await leerArchivo(file);
      setArchivo({ nombre: file.name, ...r });
      setPrefOff(new Set());
    } catch (err) {
      toast.error(err.message || "No se pudo leer el archivo.");
    } finally {
      setLeyendo(false);
    }
  }

  async function importar() {
    const filas = analisis.filas.map((f) => {
      const out = { fila: f.fila, codigo: f.codigo, nombre: f.nombre };
      if (f.categoria) out.categoria = f.categoria;
      if (f.unidad) out.unidad = f.unidad;
      if (f.stock_minimo != null) out.stock_minimo = f.stock_minimo;
      if (f.existencia != null) out.existencia = f.existencia;
      return out;
    });
    const total = { creados: 0, actualizados: 0, sin_cambio: 0, ajustes: 0, errores: [] };
    setSubiendo({ hechos: 0, total: filas.length });
    try {
      for (let i = 0; i < filas.length; i += LOTE) {
        const r = await importarArticulos(filas.slice(i, i + LOTE), motivo.trim() || `Carga desde Excel (${archivo.nombre})`);
        for (const k of ["creados", "actualizados", "sin_cambio", "ajustes"]) total[k] += r?.[k] || 0;
        total.errores.push(...(r?.errores || []));
        setSubiendo({ hechos: Math.min(i + LOTE, filas.length), total: filas.length });
      }
      setResultado(total);
      toast.success(`Carga lista: ${total.creados} nuevos, ${total.actualizados} actualizados.`);
      onDone?.();
    } catch (err) {
      setResultado(total);
      toast.error(err.message);
    } finally {
      setSubiendo(null);
    }
  }

  const a = analisis;
  return (
    <Sheet open={open} onClose={cerrar} title="Cargar artículos desde Excel" maxWidth={820}>
      <Sheet.Body>
        <div style={s.ayuda}>
          Columnas obligatorias: <b>Código</b> y <b>Descripción</b>. Opcionales: Categoría, Unidad, Stock mínimo y Existencia.
          El código manda: si ya existe se actualiza, si no se crea. Si viene <b>Existencia</b>, se ajusta el inventario
          de {almacen || "este almacén"} a ese valor y queda el movimiento en el historial.
        </div>
        <div style={s.fila}>
          <input ref={input} type="file" accept=".xlsx" style={{ display: "none" }} onChange={elegir} />
          <PrimaryButton icon={FileSpreadsheet} loading={leyendo} onClick={() => input.current?.click()} disabled={Boolean(subiendo)}>
            {archivo ? "Elegir otro archivo" : "Elegir archivo .xlsx"}
          </PrimaryButton>
          <SecondaryButton icon={Download} onClick={() => descargarPlantilla().catch((e) => toast.error(e.message))}>Plantilla</SecondaryButton>
        </div>

        {a ? (
          <>
            <div style={s.meta}>
              {archivo.nombre} · hoja «{archivo.hoja}» · columnas: {archivo.columnas.join(", ")}
            </div>
            {a.prefijos.length > 1 ? (
              <div style={s.panel}>
                <div style={s.tit}>Familias de código a cargar</div>
                <div style={s.checks}>
                  {a.prefijos.map(([p, n]) => (
                    <label key={p} style={s.check}>
                      <input type="checkbox" checked={!prefOff.has(p)} disabled={Boolean(subiendo)}
                        onChange={(e) => setPrefOff((x) => { const y = new Set(x); if (e.target.checked) y.delete(p); else y.add(p); return y; })} />
                      {p} ({n})
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            <div style={s.kpis}>
              <StatusPill tone="ok">{a.nuevos} nuevos</StatusPill>
              <StatusPill tone="neutral">{a.filas.length - a.nuevos} ya existen (se actualizan)</StatusPill>
              {a.conExistencia ? <StatusPill tone="warn">{a.conExistencia} con existencia (ajusta inventario)</StatusPill> : null}
              {a.errores.length ? <StatusPill tone="danger">{a.errores.length} con error (no se cargan)</StatusPill> : null}
            </div>
            {a.errores.length ? (
              <div style={s.errores}>
                {a.errores.slice(0, 30).map((e) => (
                  <div key={e.fila}>Fila {e.fila} · {e.codigo || "—"}: {e.error}</div>
                ))}
                {a.errores.length > 30 ? <div>… y {a.errores.length - 30} más</div> : null}
              </div>
            ) : null}
            <div style={s.tablaWrap}>
              <table style={s.tabla}>
                <thead>
                  <tr>
                    <th style={s.th}>Fila</th><th style={s.th}>Código</th><th style={s.th}>Descripción</th>
                    <th style={s.th}>Unidad</th><th style={s.th}>Mín.</th><th style={s.th}>Exist.</th><th style={s.th} />
                  </tr>
                </thead>
                <tbody>
                  {a.filas.slice(0, 200).map((f) => (
                    <tr key={f.fila}>
                      <td style={s.td}>{f.fila}</td>
                      <td style={{ ...s.td, fontWeight: 800 }}>{f.codigo}</td>
                      <td style={s.td}>{f.nombre}</td>
                      <td style={s.td}>{f.unidad || "—"}</td>
                      <td style={s.td}>{f.stock_minimo != null ? cant(f.stock_minimo) : "—"}</td>
                      <td style={s.td}>{f.existencia != null ? cant(f.existencia) : "—"}</td>
                      <td style={s.td}>{f.nuevo ? <span style={s.nuevo}>NUEVO</span> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {a.filas.length > 200 ? <div style={{ ...s.meta, padding: 8 }}>Mostrando 200 de {a.filas.length}.</div> : null}
            </div>
            {a.conExistencia ? (
              <Field label="Motivo del ajuste de inventario">
                <Field.Input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: Conteo físico diciembre 2026" />
              </Field>
            ) : null}
          </>
        ) : null}

        {subiendo ? <div style={s.meta}>Cargando… {subiendo.hechos} de {subiendo.total}</div> : null}
        {resultado ? (
          <div style={s.ok}>
            <b>Resultado:</b> {resultado.creados} nuevos · {resultado.actualizados} actualizados · {resultado.sin_cambio} sin cambios ·{" "}
            {resultado.ajustes} ajustes de existencia
            {resultado.errores.length ? (
              <div style={{ marginTop: 6, color: theme.DANGER }}>
                {resultado.errores.slice(0, 20).map((e, i) => <div key={i}>Fila {e.fila} · {e.codigo}: {e.error}</div>)}
              </div>
            ) : null}
          </div>
        ) : null}
      </Sheet.Body>
      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        <SecondaryButton onClick={cerrar} disabled={Boolean(subiendo)}>{resultado ? "Cerrar" : "Cancelar"}</SecondaryButton>
        <PrimaryButton icon={Upload} loading={Boolean(subiendo)} disabled={!a || !a.filas.length || Boolean(resultado)} onClick={importar}>
          {a ? `Cargar ${a.filas.length} artículo(s)` : "Cargar"}
        </PrimaryButton>
      </Sheet.Actions>
    </Sheet>
  );
}

const s = {
  ayuda: { color: theme.TEXT, fontSize: theme.FS_SM, lineHeight: 1.5, padding: 12, background: theme.SURFACE_SOFT, borderRadius: theme.RADIUS_MD },
  fila: { display: "flex", gap: 8, flexWrap: "wrap" },
  meta: { color: theme.SLATE, fontSize: theme.FS_SM, fontWeight: 600 },
  panel: { display: "grid", gap: 8, padding: 12, border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD },
  tit: { fontWeight: 900, color: theme.TEXT },
  checks: { display: "flex", gap: 18, flexWrap: "wrap" },
  check: { display: "flex", gap: 6, alignItems: "center", fontWeight: 800, color: theme.TEXT, fontSize: theme.FS_SM },
  kpis: { display: "flex", gap: 8, flexWrap: "wrap" },
  errores: { maxHeight: 140, overflow: "auto", fontSize: theme.FS_SM, color: theme.DANGER, padding: 10, border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD },
  tablaWrap: { maxHeight: 360, overflow: "auto", border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD },
  tabla: { width: "100%", borderCollapse: "collapse", fontSize: theme.FS_SM },
  th: { position: "sticky", top: 0, background: theme.SURFACE_SOFT, textAlign: "left", padding: "6px 8px", color: theme.SLATE, fontWeight: 800 },
  td: { padding: "5px 8px", borderTop: `1px solid ${theme.BORDER}`, color: theme.TEXT },
  nuevo: { fontSize: 10, fontWeight: 900, color: theme.ACCENT },
  ok: { padding: 12, borderRadius: theme.RADIUS_MD, background: theme.OK_BG, border: `1px solid ${theme.OK_BORDER}`, color: theme.TEXT, fontSize: theme.FS_SM },
};
