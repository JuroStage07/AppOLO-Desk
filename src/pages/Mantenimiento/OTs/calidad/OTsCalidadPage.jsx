import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  MessageSquare,
  Star,
  ThumbsDown,
  Wrench,
} from "lucide-react";
import {
  Badge,
  Brand,
  Card,
  Container,
  EmptyState,
  ErrorState,
  GhostButton,
  Hero,
  KpiCard,
  KpiGrid,
  Main,
  SecondaryButton,
  SectionTitle,
  Shell,
  Spinner,
  TableScroll,
  Topbar,
  useToast,
} from "../../../../components/ui";
import { ACCENT, BORDER, DANGER, DANGER_BG, MUTED, SLATE, SURFACE_INSET, TEXT } from "../../../../styles/theme";
import useOtAccess from "../../../../hooks/useOtAccess";
import { listarOtsFinalizadasEntre, obtenerOt } from "../../../../services/otSeguimiento";
import Estrellas from "../../../MisOTs/Estrellas";
import { mesActual, nombreMes, rangoMes, resumenCalidad } from "../../../../utils/otSeguimientoCore";

const fmt = (d) => (d ? d.toLocaleString("es-CR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const fmtProm = (v) => (v == null ? "—" : v.toFixed(2).replace(".", ","));

async function exportarExcel({ ym, ots, porTecnico, porTipo, resumen }) {
  const m = await import("exceljs");
  const ExcelJS = m.default || m;
  const wb = new ExcelJS.Workbook();
  const encabezado = (ws, cols) => {
    ws.columns = cols;
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF089F8A" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };

  const r = wb.addWorksheet("Resumen");
  encabezado(r, [{ header: "Indicador", key: "k", width: 34 }, { header: "Valor", key: "v", width: 18 }]);
  [
    ["Mes", nombreMes(ym)],
    ["OTs finalizadas", resumen.finalizadas],
    ["OTs calificadas", resumen.calificadas],
    ["% calificadas", resumen.finalizadas ? resumen.calificadas / resumen.finalizadas : 0],
    ["Promedio (1–5)", resumen.promedio == null ? "" : Number(resumen.promedio.toFixed(2))],
    ["Calificaciones bajas (1–2)", resumen.bajas],
    ...[5, 4, 3, 2, 1].map((n) => [`${n} estrellas`, resumen.dist[n]]),
  ].forEach(([k, v]) => r.addRow({ k, v }));
  r.getCell("B5").numFmt = "0%";

  const grupo = (nombre, titulo, filas) => {
    const ws = wb.addWorksheet(nombre);
    encabezado(ws, [
      { header: titulo, key: "clave", width: 34 },
      { header: "Finalizadas", key: "finalizadas", width: 13 },
      { header: "Calificadas", key: "calificadas", width: 13 },
      { header: "Promedio", key: "promedio", width: 11 },
      { header: "Bajas (1–2)", key: "bajas", width: 12 },
    ]);
    filas.forEach((g) =>
      ws.addRow({ ...g, promedio: g.promedio == null ? "" : Number(g.promedio.toFixed(2)) })
    );
  };
  grupo("Por técnico", "Técnico", porTecnico);
  grupo("Por tipo", "Tipo de problema", porTipo);

  const d = wb.addWorksheet("Detalle");
  encabezado(d, [
    { header: "OT", key: "nro", width: 10 },
    { header: "Nombre", key: "nombre", width: 34 },
    { header: "Lugar", key: "lugar", width: 22 },
    { header: "Tipo", key: "tipo", width: 20 },
    { header: "Técnico(s)", key: "tecnicos", width: 28 },
    { header: "Solicitante", key: "solicitante", width: 24 },
    { header: "Finalizada", key: "finalizada", width: 18 },
    { header: "Estrellas", key: "estrellas", width: 10 },
    { header: "Comentario", key: "comentario", width: 60 },
  ]);
  ots.forEach((o) =>
    d.addRow({
      nro: o.nro,
      nombre: o.nombre,
      lugar: o.lugar,
      tipo: o.tipo,
      tecnicos: o.tecnicos.join(", "),
      solicitante: o.solicitante,
      finalizada: o.finalizadaAt || "",
      estrellas: o.calificacion ? o.calificacion.estrellas : "",
      comentario: o.calificacion?.comentario || (o.calificacion ? "" : "(sin calificar)"),
    })
  );
  d.getColumn("finalizada").numFmt = "dd/mm/yyyy hh:mm";

  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(
    new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `calidad-ots-${ym}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function TablaGrupo({ titulo, filas }) {
  if (!filas.length) return null;
  return (
    <TableScroll>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
        <thead>
          <tr style={{ textAlign: "left", color: SLATE }}>
            <th style={th}>{titulo}</th>
            <th style={thNum}>Finalizadas</th>
            <th style={thNum}>Calificadas</th>
            <th style={th}>Promedio</th>
            <th style={thNum}>Bajas (1–2)</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((g) => (
            <tr key={g.clave} style={{ borderTop: `1px solid ${BORDER}` }}>
              <td style={td}>{g.clave}</td>
              <td style={tdNum}>{g.finalizadas}</td>
              <td style={tdNum}>{g.calificadas}</td>
              <td style={td}>
                {g.promedio == null ? (
                  <span style={{ color: MUTED }}>—</span>
                ) : (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Estrellas value={Math.round(g.promedio)} size={14} /> {fmtProm(g.promedio)}
                  </span>
                )}
              </td>
              <td style={{ ...tdNum, color: g.bajas ? DANGER : TEXT, fontWeight: g.bajas ? 800 : 400 }}>{g.bajas}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

const th = { padding: "8px 10px", fontWeight: 700, fontSize: 12, textTransform: "uppercase", letterSpacing: 0.3 };
const thNum = { ...th, textAlign: "right" };
const td = { padding: "8px 10px", color: TEXT };
const tdNum = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" };

function Comentario({ ot, destacado = false }) {
  const baja = ot.calificacion.estrellas <= 2;
  return (
    <div
      style={{
        border: `1px solid ${destacado ? ACCENT : baja ? "#F6C7C7" : BORDER}`,
        background: baja ? DANGER_BG : SURFACE_INSET,
        borderRadius: 12,
        padding: 12,
        display: "grid",
        gap: 6,
      }}
    >
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <Estrellas value={ot.calificacion.estrellas} size={16} />
        <strong style={{ color: TEXT }}>
          {ot.nro ? `#${ot.nro} · ` : ""}
          {ot.nombre || "OT"}
        </strong>
        <span style={{ color: SLATE, fontSize: 13 }}>
          {ot.tecnicos.length ? `Técnico: ${ot.tecnicos.join(", ")}` : "Sin técnico"} · {ot.calificacion.nombre || ot.solicitante}
        </span>
      </div>
      {ot.calificacion.comentario ? (
        <div style={{ color: TEXT, whiteSpace: "pre-wrap" }}>«{ot.calificacion.comentario}»</div>
      ) : (
        <div style={{ color: MUTED, fontSize: 13 }}>Sin comentario.</div>
      )}
      <div style={{ color: MUTED, fontSize: 12 }}>
        Finalizada {fmt(ot.finalizadaAt)} · calificada {fmt(ot.calificacion.at)}
      </div>
    </div>
  );
}

export default function OTsCalidadPage() {
  const nav = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const acceso = useOtAccess();
  const puede = acceso.full || acceso.finalizar || acceso.gestionar;

  const [ym, setYm] = useState(mesActual());
  const [ots, setOts] = useState(null);
  const [error, setError] = useState("");
  const [exportando, setExportando] = useState(false);
  const [destacada, setDestacada] = useState(null);

  const otParam = params.get("ot");
  useEffect(() => {
    if (!otParam || !puede) return;
    obtenerOt(otParam)
      .then((o) => {
        if (!o) return;
        setDestacada(o);
        const f = o.finalizadaAt || o.calificacion?.at;
        if (f) setYm(`${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, "0")}`);
      })
      .catch(() => {});
  }, [otParam, puede]);

  useEffect(() => {
    if (!puede) return;
    let vivo = true;
    setOts(null);
    setError("");
    const [desde, hasta] = rangoMes(ym);
    listarOtsFinalizadasEntre(desde, hasta)
      .then((l) => vivo && setOts(l.filter((o) => o.estado === "Finalizada")))
      .catch((e) => vivo && setError(e?.message || "No se pudo cargar el reporte."));
    return () => {
      vivo = false;
    };
  }, [ym, puede]);

  const datos = useMemo(() => resumenCalidad(ots), [ots]);

  const exportar = async () => {
    setExportando(true);
    try {
      await exportarExcel({ ym, ots: ots || [], ...datos });
    } catch (e) {
      toast.error(e?.message || "No se pudo exportar.");
    } finally {
      setExportando(false);
    }
  };

  const r = datos.resumen;
  const maxDist = Math.max(1, ...Object.values(r.dist));

  return (
    <Shell>
      <Topbar>
        <Brand icon={Wrench} title="Mantenimiento" subtitle="Calidad de OTs" onClick={() => nav("/mantenimiento/ots")} />
        <Topbar.Right>
          <GhostButton icon={ArrowLeft} onClick={() => nav("/mantenimiento/ots")}>
            Órdenes de trabajo
          </GhostButton>
        </Topbar.Right>
      </Topbar>

      <Main>
        <Container>
          <Hero
            kicker="Reporte mensual"
            title="Calidad del trabajo"
            subtitle="Calificaciones de los solicitantes a las OTs finalizadas: promedio, técnicos, tipos de problema y comentarios."
            badge={<Badge icon={Star}>{nombreMes(ym)}</Badge>}
          />

          {!puede ? (
            <EmptyState
              icon={AlertTriangle}
              title="Sin acceso"
              description="El reporte de calidad es para quienes gestionan o finalizan OTs."
            />
          ) : (
            <>
              <div style={{ display: "flex", gap: 12, alignItems: "end", flexWrap: "wrap", marginBottom: 16 }}>
                <label style={{ display: "grid", gap: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: SLATE }}>Mes</span>
                  <input
                    type="month"
                    value={ym}
                    max={mesActual()}
                    onChange={(e) => e.target.value && setYm(e.target.value)}
                    style={{ padding: "8px 10px", borderRadius: 10, border: `1px solid ${BORDER}`, font: "inherit" }}
                  />
                </label>
                <SecondaryButton icon={Download} onClick={exportar} disabled={exportando || !ots?.length}>
                  {exportando ? "Exportando…" : "Exportar a Excel"}
                </SecondaryButton>
              </div>

              {destacada?.calificacion ? (
                <div style={{ marginBottom: 16 }}>
                  <SectionTitle title="Calificación del aviso" />
                  <Comentario ot={destacada} destacado />
                </div>
              ) : null}

              {error ? (
                <ErrorState title="No se pudo cargar el reporte" description={error} />
              ) : ots == null ? (
                <div style={{ padding: 40, display: "grid", placeItems: "center" }}>
                  <Spinner />
                </div>
              ) : ots.length === 0 ? (
                <EmptyState
                  icon={Star}
                  title={`Sin OTs finalizadas en ${nombreMes(ym)}`}
                  description="El reporte cuenta las OTs finalizadas desde que se activó la calificación (diciembre 2026)."
                />
              ) : (
                <div style={{ display: "grid", gap: 20 }}>
                  <KpiGrid min={140}>
                    <KpiCard label="OTs finalizadas" value={r.finalizadas} icon={CheckCircle2} />
                    <KpiCard
                      label="Calificadas"
                      value={`${r.calificadas} (${Math.round((r.calificadas / r.finalizadas) * 100)}%)`}
                      icon={MessageSquare}
                    />
                    <KpiCard label="Promedio" value={`${fmtProm(r.promedio)} / 5`} icon={Star} accent />
                    <KpiCard label="Bajas (1–2 ★)" value={r.bajas} icon={ThumbsDown} />
                  </KpiGrid>

                  <Card padding={16}>
                    <SectionTitle title="Distribución" />
                    <div style={{ display: "grid", gap: 6 }}>
                      {[5, 4, 3, 2, 1].map((n) => (
                        <div key={n} style={{ display: "grid", gridTemplateColumns: "92px 1fr 40px", gap: 10, alignItems: "center" }}>
                          <Estrellas value={n} size={14} />
                          <div style={{ background: SURFACE_INSET, borderRadius: 999, height: 10 }}>
                            <div
                              style={{
                                width: `${(r.dist[n] / maxDist) * 100}%`,
                                background: n <= 2 ? DANGER : ACCENT,
                                height: 10,
                                borderRadius: 999,
                              }}
                            />
                          </div>
                          <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: TEXT }}>{r.dist[n]}</span>
                        </div>
                      ))}
                    </div>
                  </Card>

                  <Card padding={16}>
                    <SectionTitle title="Por técnico" />
                    <TablaGrupo titulo="Técnico" filas={datos.porTecnico} />
                  </Card>

                  <Card padding={16}>
                    <SectionTitle title="Por tipo de problema" />
                    <TablaGrupo titulo="Tipo" filas={datos.porTipo} />
                  </Card>

                  <Card padding={16}>
                    <SectionTitle title="Comentarios" />
                    {datos.comentarios.length === 0 ? (
                      <div style={{ color: MUTED }}>Sin comentarios este mes.</div>
                    ) : (
                      <div style={{ display: "grid", gap: 10 }}>
                        {datos.comentarios.map((o) => (
                          <Comentario key={o.id} ot={o} destacado={o.id === otParam} />
                        ))}
                      </div>
                    )}
                  </Card>
                </div>
              )}
            </>
          )}
        </Container>
      </Main>
    </Shell>
  );
}
