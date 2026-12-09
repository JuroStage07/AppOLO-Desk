import React, { useEffect, useState } from "react";
import { ArrowDownToLine, ArrowUpFromLine, Save, Scale } from "lucide-react";
import { Field, PrimaryButton, SecondaryButton, Sheet, StatusPill, useToast, theme } from "../../../components/ui";
import { cant, guardarArticulo, movimientoManual, movimientos } from "../../../services/suministros/suministrosApi";

const TIPOS = [
  { key: "entrada", label: "Entrada", icon: ArrowDownToLine, hint: "Ingreso sin orden (donación, devolución, compra directa)." },
  { key: "salida", label: "Salida", icon: ArrowUpFromLine, hint: "Retiro directo (escaneo del QR del estante)." },
  { key: "ajuste", label: "Ajuste", icon: Scale, hint: "Corrección por conteo: positivo suma, negativo resta." },
];

/** Maestro de un artículo (admin) + movimiento manual de inventario e historial. */
export default function ArticuloSheet({ open, articulo, puedeAdmin, tipoInicial = null, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({});
  const [mov, setMov] = useState(null);
  const [hist, setHist] = useState([]);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    if (!open) return;
    setF({
      codigo: articulo?.codigo || "",
      nombre: articulo?.nombre || "",
      categoria: articulo?.categoria || "",
      unidad: articulo?.unidad || "Unidad",
      stock_minimo: articulo?.stock_minimo ?? 0,
      activo: articulo ? articulo.activo : true,
      aprobado: articulo ? articulo.aprobado : true,
    });
    setMov(tipoInicial ? { tipo: tipoInicial, cantidad: "", motivo: "" } : null);
    setHist([]);
    if (articulo?.articulo_id && puedeAdmin) movimientos({ articuloId: articulo.articulo_id, limit: 30 }).then(setHist).catch(() => {});
  }, [open, articulo, puedeAdmin, tipoInicial]);

  async function guardar() {
    if ((f.nombre || "").trim().length < 2) return toast.info("Escribí el nombre.");
    setOcupado(true);
    try {
      await guardarArticulo({
        id: articulo?.articulo_id,
        codigo: articulo?.aprobado === false && f.codigo.startsWith("NUEVO-") && f.aprobado ? "" : f.codigo,
        nombre: f.nombre,
        categoria: f.categoria,
        unidad: f.unidad,
        stock_minimo: Number(f.stock_minimo) || 0,
        activo: f.activo,
        aprobado: f.aprobado,
      });
      toast.success("Artículo guardado.");
      onSaved?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setOcupado(false);
    }
  }

  async function mover() {
    const q = Number(String(mov.cantidad).replace(",", "."));
    if (!Number.isFinite(q) || q === 0) return toast.info("Indicá la cantidad.");
    if (!mov.motivo.trim()) return toast.info("Indicá el motivo.");
    setOcupado(true);
    try {
      const r = await movimientoManual({ tipo: mov.tipo, articulo_id: articulo.articulo_id, cantidad: q, motivo: mov.motivo });
      toast.success(`Movimiento registrado. Existencia: ${cant(r.saldo)}.`);
      onSaved?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setOcupado(false);
    }
  }

  const lectura = !puedeAdmin;
  return (
    <Sheet open={open} onClose={onClose} title={articulo ? articulo.nombre : "Nuevo artículo"} maxWidth={640}>
      <Sheet.Body>
        {articulo ? (
          <div style={s.kpis}>
            <span>Existencia <b>{cant(articulo.existencia)}</b></span>
            <span>Apartado <b>{cant(articulo.comprometido)}</b></span>
            <span>Disponible <b>{cant(articulo.disponible)}</b></span>
            <span>En camino <b>{cant(articulo.en_camino)}</b></span>
            <span>Consumo 30 d <b>{cant(articulo.consumo_30)}</b></span>
            {articulo.cobertura_dias != null ? <span>Alcanza ~<b>{cant(articulo.cobertura_dias)}</b> días</span> : null}
          </div>
        ) : null}
        {articulo?.aprobado === false ? (
          <StatusPill tone="warn" icon={null}>Artículo nuevo propuesto por un coordinador: revisalo y aprobalo</StatusPill>
        ) : null}

        <div style={s.dos}>
          <Field label="Nombre" required>
            <Field.Input value={f.nombre || ""} disabled={lectura} onChange={(e) => setF({ ...f, nombre: e.target.value })} />
          </Field>
          <Field label="Código" hint={articulo ? undefined : "Vacío = se genera (SUM-0001)"}>
            <Field.Input value={f.codigo || ""} disabled={lectura} onChange={(e) => setF({ ...f, codigo: e.target.value })} />
          </Field>
          <Field label="Categoría">
            <Field.Input value={f.categoria || ""} disabled={lectura} placeholder="Limpieza, Oficina, Empaque, EPP…"
              onChange={(e) => setF({ ...f, categoria: e.target.value })} />
          </Field>
          <Field label="Unidad">
            <Field.Input value={f.unidad || ""} disabled={lectura} onChange={(e) => setF({ ...f, unidad: e.target.value })} />
          </Field>
          <Field label="Stock mínimo" hint="Debajo de esto se avisa para pedir.">
            <Field.Input type="number" min="0" value={f.stock_minimo} disabled={lectura}
              onChange={(e) => setF({ ...f, stock_minimo: e.target.value })} />
          </Field>
        </div>
        {puedeAdmin && articulo ? (
          <div style={s.checks}>
            <label><input type="checkbox" checked={Boolean(f.aprobado)} onChange={(e) => setF({ ...f, aprobado: e.target.checked })} /> Aprobado en el maestro</label>
            <label><input type="checkbox" checked={Boolean(f.activo)} onChange={(e) => setF({ ...f, activo: e.target.checked })} /> Activo</label>
          </div>
        ) : null}

        {puedeAdmin && articulo ? (
          <div style={s.panel}>
            <div style={s.tit}>Movimiento de inventario</div>
            <div style={s.tipos}>
              {TIPOS.map((t) => (
                <button key={t.key} type="button" style={mov?.tipo === t.key ? { ...s.tipo, ...s.tipoOn } : s.tipo}
                  onClick={() => setMov({ tipo: t.key, cantidad: "", motivo: mov?.motivo || "" })}>
                  <t.icon size={15} /> {t.label}
                </button>
              ))}
            </div>
            {mov ? (
              <>
                <div style={s.meta}>{TIPOS.find((t) => t.key === mov.tipo)?.hint}</div>
                <div style={s.dos}>
                  <Field label="Cantidad">
                    <Field.Input type="number" value={mov.cantidad} onChange={(e) => setMov({ ...mov, cantidad: e.target.value })} />
                  </Field>
                  <Field label="Motivo" required>
                    <Field.Input value={mov.motivo} placeholder="Ej.: conteo físico, retiro para limpieza"
                      onChange={(e) => setMov({ ...mov, motivo: e.target.value })} />
                  </Field>
                </div>
                <PrimaryButton loading={ocupado} onClick={mover}>Registrar movimiento</PrimaryButton>
              </>
            ) : null}
          </div>
        ) : null}

        {hist.length ? (
          <div style={s.panel}>
            <div style={s.tit}>Últimos movimientos</div>
            {hist.map((m) => (
              <div key={m.id} style={s.mov}>
                <span style={m.cantidad > 0 ? s.mas : s.menos}>{m.cantidad > 0 ? "+" : ""}{cant(m.cantidad)}</span>
                <span>{m.motivo || m.tipo}</span>
                <span style={s.meta}>saldo {cant(m.saldo)} · {new Date(m.created_at).toLocaleString("es-CR", { dateStyle: "short", timeStyle: "short" })}</span>
              </div>
            ))}
          </div>
        ) : null}
      </Sheet.Body>
      <Sheet.Actions style={{ gridTemplateColumns: puedeAdmin ? "repeat(2, 1fr)" : "1fr" }}>
        <SecondaryButton onClick={onClose} disabled={ocupado}>Cerrar</SecondaryButton>
        {puedeAdmin ? <PrimaryButton icon={Save} loading={ocupado} onClick={guardar}>Guardar artículo</PrimaryButton> : null}
      </Sheet.Actions>
    </Sheet>
  );
}

const s = {
  kpis: { display: "flex", flexWrap: "wrap", gap: "6px 16px", color: theme.SLATE, fontSize: theme.FS_SM, fontWeight: 700 },
  dos: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 },
  checks: { display: "flex", gap: 18, flexWrap: "wrap", color: theme.TEXT, fontWeight: 700, fontSize: theme.FS_SM },
  panel: { display: "grid", gap: 8, padding: 12, border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD, background: theme.SURFACE_SOFT },
  tit: { fontWeight: 900, color: theme.TEXT },
  tipos: { display: "flex", gap: 8, flexWrap: "wrap" },
  tipo: {
    display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 12px", borderRadius: theme.RADIUS_PILL,
    border: `1px solid ${theme.BORDER}`, background: theme.SURFACE, color: theme.TEXT, fontWeight: 800, cursor: "pointer",
  },
  tipoOn: { borderColor: theme.ACCENT, color: theme.ACCENT, background: theme.ACCENT_SOFT },
  meta: { color: theme.SLATE, fontSize: theme.FS_SM, fontWeight: 600 },
  mov: { display: "grid", gridTemplateColumns: "70px 1fr auto", gap: 10, fontSize: theme.FS_SM, color: theme.TEXT, borderTop: `1px solid ${theme.BORDER}`, paddingTop: 6 },
  mas: { color: theme.ACCENT, fontWeight: 900 },
  menos: { color: theme.DANGER, fontWeight: 900 },
};
