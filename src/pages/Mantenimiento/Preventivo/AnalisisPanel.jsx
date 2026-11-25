import React, { useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { AlertTriangle, BarChart3 } from "lucide-react";
import { Chip, ChipsRow, EmptyState, ErrorState, Skeleton, TableScroll, theme } from "../../../components/ui";
import { analisis } from "../../../services/mantenimiento/preventivoApi";

// Paleta categórica de referencia (orden fijo, validada para daltonismo).
// La 7.ª tarea en adelante se agrupa en "Otras" (gris), nunca un color nuevo.
const SERIES = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#6250d6"];
const OTRAS = "#9a9a94";
const MAX_SERIES = SERIES.length;

const PERIODOS = [
  { meses: 3, label: "3 meses" },
  { meses: 6, label: "6 meses" },
  { meses: 12, label: "12 meses" },
];
const TIPOS = [
  { key: "ot", label: "OTs (inicio → cierre)" },
  { key: "checklist", label: "Checklists (primera respuesta → cierre)" },
];

function fmtDur(min) {
  if (min == null) return "—";
  if (min < 10) return `${Number(min.toFixed(1))} min`;
  if (min < 60) return `${Math.round(min)} min`;
  const h = min / 60;
  return h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} días`;
}
const mesClave = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const mesNombre = (k) => {
  const [y, m] = k.split("-");
  return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("es-CR", { month: "short", year: "2-digit" });
};
const mediana = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function TooltipPunto({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div style={styles.tooltip}>
      <strong>{p.tarea}</strong>
      <span>{p.referencia}{p.donde ? ` · ${p.donde}` : ""}</span>
      <span>Duración: <strong>{fmtDur(p.minutos)}</strong></span>
      <span>{new Date(p.t).toLocaleDateString("es-CR")}</span>
    </div>
  );
}

/**
 * Análisis de tiempos: dispersión (fecha × duración) por tarea, comparación
 * del promedio por tarea entre el mes actual y el anterior, y casos atípicos
 * (más del doble de la mediana de su tarea) como posibles problemas.
 */
export default function AnalisisPanel() {
  const [meses, setMeses] = useState(6);
  const [tipo, setTipo] = useState("ot");
  // Resultado guardado con el período que lo produjo: al cambiar de período se
  // muestra "cargando" hasta que llegue el nuevo.
  const [res, setRes] = useState({ meses: null, filas: null, error: null });

  useEffect(() => {
    let vivo = true;
    const d = new Date();
    d.setMonth(d.getMonth() - meses);
    analisis(d.toISOString().slice(0, 10))
      .then((r) => vivo && setRes({ meses, filas: r || [], error: null }))
      .catch((e) => vivo && setRes({ meses, filas: null, error: e }));
    return () => {
      vivo = false;
    };
  }, [meses]);
  const filas = res.meses === meses ? res.filas : null;
  const error = res.meses === meses ? res.error : null;

  const datos = useMemo(() => {
    const puntos = (filas || [])
      .filter((f) => f.tipo === tipo && f.minutos != null && f.fecha)
      .map((f) => ({ ...f, minutos: Number(f.minutos), t: new Date(f.fecha).getTime() }));

    // Series: las tareas con más registros, en orden fijo; el resto "Otras".
    const conteo = new Map();
    puntos.forEach((p) => conteo.set(p.tarea, (conteo.get(p.tarea) || 0) + 1));
    const top = [...conteo.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_SERIES).map(([k]) => k);
    const series = top.map((tarea, i) => ({ tarea, color: SERIES[i], puntos: puntos.filter((p) => p.tarea === tarea) }));
    const resto = puntos.filter((p) => !top.includes(p.tarea));
    if (resto.length) series.push({ tarea: "Otras", color: OTRAS, puntos: resto });

    // Comparación mensual por tarea.
    const hoy = new Date();
    const actual = mesClave(hoy);
    const anterior = mesClave(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1));
    const porTarea = new Map();
    puntos.forEach((p) => {
      const k = mesClave(new Date(p.t));
      if (!porTarea.has(p.tarea)) porTarea.set(p.tarea, new Map());
      const m = porTarea.get(p.tarea);
      m.set(k, [...(m.get(k) || []), p.minutos]);
    });
    const prom = (xs) => (xs?.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const comparacion = [...porTarea.entries()]
      .map(([tarea, m]) => {
        const a = prom(m.get(actual));
        const b = prom(m.get(anterior));
        return {
          tarea,
          actual: a,
          anterior: b,
          nActual: m.get(actual)?.length || 0,
          delta: a != null && b ? ((a - b) / b) * 100 : null,
          total: [...m.values()].reduce((n, xs) => n + xs.length, 0),
        };
      })
      .sort((x, y) => (y.delta ?? -Infinity) - (x.delta ?? -Infinity));

    // Atípicos: más del doble de la mediana de su tarea (con ≥3 registros).
    const atipicos = [];
    porTarea.forEach((_, tarea) => {
      const xs = puntos.filter((p) => p.tarea === tarea);
      if (xs.length < 3) return;
      const med = mediana(xs.map((p) => p.minutos));
      xs.filter((p) => p.minutos > med * 2).forEach((p) => atipicos.push({ ...p, mediana: med }));
    });
    atipicos.sort((a, b) => b.minutos / b.mediana - a.minutos / a.mediana);

    return { puntos, series, comparacion, atipicos, actual, anterior };
  }, [filas, tipo]);

  if (error) return <ErrorState title="No se pudo cargar el análisis" description={error.message} />;

  return (
    <div style={styles.stack}>
      <div style={styles.filtros}>
        <ChipsRow>
          {PERIODOS.map((p) => (
            <Chip key={p.meses} active={meses === p.meses} onClick={() => setMeses(p.meses)}>{p.label}</Chip>
          ))}
        </ChipsRow>
        <ChipsRow>
          {TIPOS.map((t) => (
            <Chip key={t.key} active={tipo === t.key} onClick={() => setTipo(t.key)}>{t.label}</Chip>
          ))}
        </ChipsRow>
      </div>

      {filas === null ? (
        <Skeleton height={320} />
      ) : datos.puntos.length === 0 ? (
        <EmptyState center icon={BarChart3} title="Todavía no hay datos"
          description="Cuando se finalicen OTs o se cierren checklists, acá vas a ver cuánto tarda cada tarea y cómo cambia mes a mes." />
      ) : (
        <>
          <section style={styles.card}>
            <div style={styles.titulo}>Duración de cada tarea en el tiempo</div>
            <div style={styles.sub}>Cada punto es un trabajo cerrado. Más arriba = tardó más. Tocá un punto (o pasá el cursor) para ver el detalle.</div>
            <div style={{ width: "100%", height: 320 }}>
              <ResponsiveContainer>
                <ScatterChart margin={{ top: 10, right: 16, bottom: 10, left: 4 }}>
                  <CartesianGrid stroke={theme.BORDER_SOFT} vertical={false} />
                  <XAxis type="number" dataKey="t" scale="time"
                    domain={[(min) => min - 2 * 86400000, (max) => max + 2 * 86400000]}
                    tickFormatter={(t) => new Date(t).toLocaleDateString("es-CR", { day: "2-digit", month: "short" })}
                    tick={{ fill: theme.SLATE, fontSize: 11 }} stroke={theme.BORDER} />
                  <YAxis type="number" dataKey="minutos" tickFormatter={fmtDur} width={64}
                    domain={[0, (max) => Math.max(1, Math.ceil(max * 1.15))]} tickCount={5}
                    tick={{ fill: theme.SLATE, fontSize: 11 }} stroke={theme.BORDER} />
                  <ZAxis range={[70, 70]} />
                  <Tooltip content={<TooltipPunto />} cursor={{ strokeDasharray: "3 3" }} />
                  {datos.series.map((s) => (
                    <Scatter key={s.tarea} name={s.tarea} data={s.puntos} fill={s.color}
                      stroke="var(--c-surface, #fff)" strokeWidth={2} />
                  ))}
                </ScatterChart>
              </ResponsiveContainer>
            </div>
            <div style={styles.leyenda}>
              {datos.series.map((s) => (
                <span key={s.tarea} style={styles.leyItem}>
                  <span style={{ ...styles.punto, background: s.color }} /> {s.tarea} ({s.puntos.length})
                </span>
              ))}
            </div>
          </section>

          <section style={styles.card}>
            <div style={styles.titulo}>
              Promedio por tarea: {mesNombre(datos.actual)} vs {mesNombre(datos.anterior)}
            </div>
            <div style={styles.sub}>Arriba las que más empeoraron. Una subida de más de 25% se marca para revisar.</div>
            <TableScroll>
              <table style={styles.tabla}>
                <thead>
                  <tr>
                    <th style={styles.th}>Tarea</th>
                    <th style={styles.thNum}>{mesNombre(datos.anterior)}</th>
                    <th style={styles.thNum}>{mesNombre(datos.actual)}</th>
                    <th style={styles.thNum}>Cambio</th>
                    <th style={styles.thNum}>Registros</th>
                  </tr>
                </thead>
                <tbody>
                  {datos.comparacion.map((c) => {
                    const alerta = c.delta != null && c.delta > 25;
                    return (
                      <tr key={c.tarea}>
                        <td style={styles.td}>{c.tarea}</td>
                        <td style={styles.tdNum}>{fmtDur(c.anterior)}</td>
                        <td style={styles.tdNum}>{fmtDur(c.actual)}</td>
                        <td style={{ ...styles.tdNum, fontWeight: 900 }}>
                          {c.delta == null ? "—" : (
                            <>
                              {alerta ? <AlertTriangle size={13} style={{ verticalAlign: -2, marginRight: 4 }} aria-label="Revisar" /> : null}
                              {c.delta > 0 ? "+" : ""}{Math.round(c.delta)}%
                            </>
                          )}
                        </td>
                        <td style={styles.tdNum}>{c.total}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
          </section>

          <section style={styles.card}>
            <div style={styles.titulo}>Posibles problemas</div>
            <div style={styles.sub}>Trabajos que tardaron más del doble de lo normal para su tarea (mediana, con 3 o más registros).</div>
            {datos.atipicos.length === 0 ? (
              <div style={styles.sub}>Nada fuera de lo normal en este período.</div>
            ) : (
              <ul style={styles.lista}>
                {datos.atipicos.slice(0, 10).map((a) => (
                  <li key={`${a.referencia}-${a.t}`}>
                    <strong>{a.referencia}</strong> · {a.tarea}{a.donde ? ` (${a.donde})` : ""}: {fmtDur(a.minutos)} — lo normal es{" "}
                    {fmtDur(a.mediana)} ({(a.minutos / a.mediana).toFixed(1)}×)
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

const styles = {
  stack: { display: "grid", gap: 14 },
  filtros: { display: "grid", gap: 8 },
  card: {
    display: "grid",
    gap: 8,
    padding: 16,
    borderRadius: theme.RADIUS_MD,
    border: `1px solid ${theme.BORDER}`,
    background: theme.SURFACE,
    minWidth: 0,
  },
  titulo: { color: theme.TEXT, fontWeight: 950, fontSize: theme.FS_BASE },
  sub: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_SM },
  tooltip: {
    display: "grid",
    gap: 2,
    padding: "8px 10px",
    borderRadius: theme.RADIUS_SM,
    background: theme.SURFACE,
    border: `1px solid ${theme.BORDER}`,
    color: theme.TEXT,
    fontSize: theme.FS_SM,
    boxShadow: "0 6px 18px rgba(0,0,0,.12)",
  },
  leyenda: { display: "flex", gap: 12, flexWrap: "wrap" },
  leyItem: { display: "inline-flex", alignItems: "center", gap: 6, color: theme.TEXT, fontWeight: 700, fontSize: theme.FS_SM },
  punto: { width: 10, height: 10, borderRadius: 999, display: "inline-block" },
  tabla: { width: "100%", borderCollapse: "collapse", fontSize: theme.FS_SM },
  th: { textAlign: "left", padding: "8px 6px", color: theme.SLATE, fontWeight: 900, borderBottom: `1px solid ${theme.BORDER}` },
  thNum: { textAlign: "right", padding: "8px 6px", color: theme.SLATE, fontWeight: 900, borderBottom: `1px solid ${theme.BORDER}`, whiteSpace: "nowrap" },
  td: { padding: "8px 6px", color: theme.TEXT, fontWeight: 700, borderBottom: `1px solid ${theme.BORDER_SOFT}` },
  tdNum: { padding: "8px 6px", color: theme.TEXT, textAlign: "right", fontVariantNumeric: "tabular-nums", borderBottom: `1px solid ${theme.BORDER_SOFT}`, whiteSpace: "nowrap" },
  lista: { margin: 0, paddingLeft: 18, display: "grid", gap: 6, color: theme.TEXT, fontWeight: 700, fontSize: theme.FS_SM },
};
