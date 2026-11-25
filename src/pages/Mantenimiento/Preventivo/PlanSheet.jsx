import React, { useEffect, useState } from "react";
import { Plus, Trash2, ArrowUp, Save } from "lucide-react";
import {
  Sheet,
  Field,
  PrimaryButton,
  SecondaryButton,
  GhostButton,
  useToast,
  theme,
} from "../../../components/ui";
import { FRECUENCIAS, guardarPlan, hoyCR } from "../../../services/mantenimiento/preventivoApi";

const SUGERENCIAS_INFRA = [
  "Revisar los racks",
  "Revisar el piso",
  "Revisar el techo",
  "Buscar corrosión",
  "Eliminar telarañas",
  "Retocar pintura",
];
const SUGERENCIAS_EQUIPO = [
  "Revisar niveles de aceite",
  "Revisar llantas",
  "Revisar frenos",
  "Revisar luces y alarma de retroceso",
  "Limpieza general",
];

function vacio(tipo) {
  return {
    id: null,
    tipo,
    zonaId: "",
    equipoId: "",
    nombre: "",
    descripcion: "",
    frecuenciaDias: 30,
    diasAviso: 3,
    proximaFecha: hoyCR(),
    asignadoId: "",
    encargadoId: "",
    activo: true,
    exigeFoto: true,
    items: (tipo === "equipo" ? SUGERENCIAS_EQUIPO : SUGERENCIAS_INFRA).map((d) => ({ id: null, descripcion: d })),
  };
}

function desdePlan(p) {
  return {
    id: p.id,
    tipo: p.tipo,
    zonaId: p.zona_id || "",
    equipoId: p.equipo_id || "",
    nombre: p.nombre,
    descripcion: p.descripcion || "",
    frecuenciaDias: p.frecuencia_dias,
    diasAviso: p.dias_aviso,
    proximaFecha: p.proxima_fecha,
    asignadoId: p.asignado_id || "",
    encargadoId: p.encargado_id || "",
    activo: p.activo,
    exigeFoto: p.exige_foto !== false,
    items: (p.items || [])
      .filter((i) => i.activo)
      .sort((a, b) => a.orden - b.orden)
      .map((i) => ({ id: i.id, descripcion: i.descripcion })),
  };
}

/**
 * Crear / editar un plan preventivo: qué se revisa, dónde, cada cuánto, con
 * cuántos días de aviso y a quién le toca. Los cambios de líneas aplican desde
 * el próximo checklist.
 */
export default function PlanSheet({ open, plan, tipoNuevo = "infraestructura", zonas, equipos, usuarios, puedeBorrar = false, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => vacio(tipoNuevo));
  const [nuevaLinea, setNuevaLinea] = useState("");
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!open) return;
    setF(plan ? desdePlan(plan) : vacio(tipoNuevo));
    setNuevaLinea("");
  }, [open, plan, tipoNuevo]);

  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const esOtraFrecuencia = !FRECUENCIAS.some((x) => x.dias === Number(f.frecuenciaDias));

  function agregarLinea() {
    const d = nuevaLinea.trim();
    if (d.length < 2) return;
    set("items", [...f.items, { id: null, descripcion: d }]);
    setNuevaLinea("");
  }
  function moverArriba(i) {
    if (i === 0) return;
    const items = [...f.items];
    [items[i - 1], items[i]] = [items[i], items[i - 1]];
    set("items", items);
  }

  async function guardar() {
    const items = f.items.map((i) => ({ ...i, descripcion: i.descripcion.trim() })).filter((i) => i.descripcion);
    if (f.tipo === "infraestructura" && !f.zonaId) return toast.info("Elegí la zona.");
    if (f.tipo === "equipo" && !f.equipoId) return toast.info("Elegí el equipo.");
    if (f.nombre.trim().length < 2) return toast.info("Ponele un nombre al plan.");
    if (!items.length) return toast.info("Agregá al menos una línea de revisión.");
    if (!(Number(f.frecuenciaDias) >= 1)) return toast.info("La frecuencia debe ser de al menos 1 día.");
    setGuardando(true);
    try {
      const r = await guardarPlan({
        ...f,
        nombre: f.nombre.trim(),
        frecuenciaDias: Number(f.frecuenciaDias),
        diasAviso: Number(f.diasAviso),
        zonaId: f.tipo === "infraestructura" ? f.zonaId : null,
        equipoId: f.tipo === "equipo" ? f.equipoId : null,
        items,
      });
      const n = r?.generado?.ejecuciones || 0;
      toast.success(n ? "Plan guardado. Ya generó su checklist porque está dentro de los días de aviso." : "Plan guardado.");
      onSaved?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={f.id ? "Editar plan preventivo" : "Nuevo plan preventivo"} maxWidth={720}>
      <Sheet.Body>
        <div style={styles.grid2}>
          <Field label="Tipo" required>
            <Field.Select value={f.tipo} disabled={Boolean(f.id)} onChange={(e) => setF(vacio(e.target.value))}>
              <option value="infraestructura">Infraestructura (zona)</option>
              <option value="equipo">Equipo</option>
            </Field.Select>
          </Field>
          {f.tipo === "infraestructura" ? (
            <Field label="Zona" required hint={zonas.length ? undefined : "Primero creá una zona en la pestaña Zonas."}>
              <Field.Select value={f.zonaId} onChange={(e) => set("zonaId", e.target.value)}>
                <option value="">Elegí…</option>
                {zonas.filter((z) => z.activo || z.id === f.zonaId).map((z) => (
                  <option key={z.id} value={z.id}>{z.nombre}</option>
                ))}
              </Field.Select>
            </Field>
          ) : (
            <Field label="Equipo" required>
              <Field.Select value={f.equipoId} onChange={(e) => set("equipoId", e.target.value)}>
                <option value="">Elegí…</option>
                {equipos.filter((x) => x.activo || x.id === f.equipoId).map((x) => (
                  <option key={x.id} value={x.id}>{[x.codigo, x.nombre].filter(Boolean).join(" · ")}</option>
                ))}
              </Field.Select>
            </Field>
          )}
        </div>

        <Field label="Nombre del plan" required>
          <Field.Input value={f.nombre} onChange={(e) => set("nombre", e.target.value)}
            placeholder={f.tipo === "equipo" ? "Ej.: Preventivo mensual montacargas" : "Ej.: Revisión mensual de mezzanine"} />
        </Field>

        <div style={styles.grid3}>
          <Field label="Cada cuánto" required>
            <Field.Select value={esOtraFrecuencia ? "otra" : String(f.frecuenciaDias)}
              onChange={(e) => set("frecuenciaDias", e.target.value === "otra" ? 10 : Number(e.target.value))}>
              {FRECUENCIAS.map((x) => <option key={x.dias} value={x.dias}>{x.label}</option>)}
              <option value="otra">Otra (días)</option>
            </Field.Select>
          </Field>
          {esOtraFrecuencia ? (
            <Field label="Cada (días)" required>
              <Field.Input type="number" min={1} max={730} value={f.frecuenciaDias}
                onChange={(e) => set("frecuenciaDias", e.target.value)} />
            </Field>
          ) : null}
          <Field label="Próxima fecha" required>
            <Field.Input type="date" value={f.proximaFecha} onChange={(e) => set("proximaFecha", e.target.value)} />
          </Field>
          <Field label="Avisar desde" hint="Días antes de la fecha.">
            <Field.Input type="number" min={0} max={60} value={f.diasAviso} onChange={(e) => set("diasAviso", e.target.value)} />
          </Field>
        </div>

        <div style={styles.grid2}>
          <Field label="Le toca a" hint="Personal de mantenimiento. Recibe el aviso y llena el checklist.">
            <Field.Select value={f.asignadoId} onChange={(e) => set("asignadoId", e.target.value)}>
              <option value="">Sin asignar</option>
              {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </Field.Select>
          </Field>
          <Field label="Encargado del área" hint="Si lo dejás vacío, usa el de la zona/equipo.">
            <Field.Select value={f.encargadoId} onChange={(e) => set("encargadoId", e.target.value)}>
              <option value="">El de la zona / equipo</option>
              {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </Field.Select>
          </Field>
        </div>

        <div style={styles.sectionTitle}>Qué se revisa ({f.items.length})</div>
        <div style={styles.lineas}>
          {f.items.map((it, i) => (
            <div key={it.id || `n${i}`} style={styles.linea}>
              <span style={styles.num}>{i + 1}</span>
              <Field.Input value={it.descripcion}
                onChange={(e) => set("items", f.items.map((x, j) => (j === i ? { ...x, descripcion: e.target.value } : x)))} />
              <GhostButton size="sm" icon={ArrowUp} aria-label="Subir" onClick={() => moverArriba(i)} />
              {/* Quitar una línea ya guardada es "borrar": solo dev / otsEliminar. Las nuevas sí se quitan. */}
              {puedeBorrar || !it.id ? (
                <GhostButton size="sm" icon={Trash2} aria-label="Quitar"
                  onClick={() => set("items", f.items.filter((_, j) => j !== i))} />
              ) : <span />}
            </div>
          ))}
          <div style={styles.linea}>
            <span style={styles.num}>+</span>
            <Field.Input value={nuevaLinea} placeholder="Nueva línea, ej.: Revisar extintores"
              onChange={(e) => setNuevaLinea(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); agregarLinea(); } }} />
            <SecondaryButton size="sm" icon={Plus} onClick={agregarLinea}>Agregar</SecondaryButton>
          </div>
        </div>

        <label style={styles.check}>
          <input type="checkbox" checked={f.exigeFoto} onChange={(e) => set("exigeFoto", e.target.checked)} /> Exigir foto
          en cada línea revisada (se guarda 30 días)
        </label>
        {f.id && (puedeBorrar || !f.activo) ? (
          <label style={styles.check}>
            <input type="checkbox" checked={f.activo} onChange={(e) => set("activo", e.target.checked)} /> Plan activo
            (si lo desactivás deja de generar checklists)
          </label>
        ) : null}
      </Sheet.Body>
      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        <SecondaryButton onClick={onClose} disabled={guardando}>Cancelar</SecondaryButton>
        <PrimaryButton icon={Save} loading={guardando} onClick={guardar}>Guardar plan</PrimaryButton>
      </Sheet.Actions>
    </Sheet>
  );
}

const styles = {
  grid2: { display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" },
  grid3: { display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" },
  sectionTitle: {
    color: theme.TEXT, fontWeight: 950, fontSize: theme.FS_SM, textTransform: "uppercase",
    letterSpacing: 0.4, paddingTop: 8, borderTop: `1px solid ${theme.BORDER_SOFT}`,
  },
  lineas: { display: "grid", gap: 6 },
  linea: { display: "grid", gridTemplateColumns: "24px 1fr auto auto", gap: 6, alignItems: "center" },
  num: { color: theme.SLATE, fontWeight: 900, fontSize: theme.FS_SM, textAlign: "center" },
  check: { display: "flex", gap: 8, alignItems: "center", fontWeight: 700, fontSize: theme.FS_SM, color: theme.TEXT },
};
