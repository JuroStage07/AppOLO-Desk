import React, { useEffect, useState } from "react";
import { CalendarClock, Save, Settings } from "lucide-react";
import { Card, Field, GhostButton, PrimaryButton, SecondaryButton, useToast, theme } from "../../../components/ui";
import { DIAS_SEMANA, configGuardar } from "../../../services/suministros/suministrosApi";

const fechaLarga = (d) =>
  d ? new Date(d).toLocaleString("es-CR", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }) : "—";

/**
 * Corte automático del almacén: cuándo se consolidan solas las solicitudes y
 * cuántos días hábiles hay para entregar. Lo edita solo el rol administrativo
 * o dev (sum_config_guardar lo valida en la base).
 */
export default function CorteConfig({ config, onSaved }) {
  const toast = useToast();
  const [editando, setEditando] = useState(false);
  const [f, setF] = useState(null);
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!config) return;
    setF({
      auto_consolidar: config.auto_consolidar,
      dia_corte: config.dia_corte,
      hora_corte: String(config.hora_corte || "17:00").slice(0, 5),
      dias_gracia: config.dias_gracia,
      contar_sabado: config.contar_sabado,
      contar_domingo: config.contar_domingo,
    });
  }, [config]);

  if (!config || !f) return null;

  async function guardar() {
    const dias = Number(f.dias_gracia);
    if (!Number.isInteger(dias) || dias < 0 || dias > 30) return toast.info("Los días de gracia van de 0 a 30.");
    setGuardando(true);
    try {
      await configGuardar({ ...f, dias_gracia: dias, dia_corte: Number(f.dia_corte) });
      toast.success("Corte automático actualizado.");
      setEditando(false);
      onSaved?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(false);
    }
  }

  const habiles = [config.contar_sabado && "sábado", config.contar_domingo && "domingo"].filter(Boolean);
  return (
    <Card padding={theme.SPACE_4} style={s.card}>
      <div style={s.top}>
        <div>
          <div style={s.tit}><CalendarClock size={16} /> Corte automático</div>
          {config.auto_consolidar ? (
            <div style={s.txt}>
              Las solicitudes se consolidan solas cada <b>{DIAS_SEMANA[config.dia_corte].toLowerCase()}</b> a las{" "}
              <b>{String(config.hora_corte).slice(0, 5)}</b> y la orden pasa a compras. Próximo corte: <b>{fechaLarga(config.proximo_corte)}</b>.
              {" "}Plazo para entregar: <b>{config.dias_gracia} día(s) hábil(es)</b>
              {habiles.length ? ` (cuentan ${habiles.join(" y ")})` : " (sábado y domingo no cuentan)"}.
            </div>
          ) : (
            <div style={s.txt}>El corte automático está apagado: nadie va a consolidar las solicitudes.</div>
          )}
        </div>
        {config.puede_editar && !editando ? <GhostButton size="sm" icon={Settings} onClick={() => setEditando(true)}>Configurar</GhostButton> : null}
      </div>
      {editando ? (
        <div style={s.form}>
          <label style={s.check}>
            <input type="checkbox" checked={f.auto_consolidar} onChange={(e) => setF({ ...f, auto_consolidar: e.target.checked })} />
            Consolidar automáticamente
          </label>
          <div style={s.grid}>
            <Field label="Día del corte">
              <Field.Select value={f.dia_corte} onChange={(e) => setF({ ...f, dia_corte: e.target.value })}>
                {DIAS_SEMANA.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </Field.Select>
            </Field>
            <Field label="Hora del corte">
              <Field.Input type="time" value={f.hora_corte} onChange={(e) => setF({ ...f, hora_corte: e.target.value })} />
            </Field>
            <Field label="Días hábiles para entregar">
              <Field.Input type="number" min="0" max="30" value={f.dias_gracia} onChange={(e) => setF({ ...f, dias_gracia: e.target.value })} />
            </Field>
          </div>
          <div style={s.checks}>
            <label style={s.check}><input type="checkbox" checked={f.contar_sabado} onChange={(e) => setF({ ...f, contar_sabado: e.target.checked })} /> El sábado cuenta como hábil</label>
            <label style={s.check}><input type="checkbox" checked={f.contar_domingo} onChange={(e) => setF({ ...f, contar_domingo: e.target.checked })} /> El domingo cuenta como hábil</label>
          </div>
          <div style={s.botones}>
            <SecondaryButton onClick={() => setEditando(false)} disabled={guardando}>Cancelar</SecondaryButton>
            <PrimaryButton icon={Save} loading={guardando} onClick={guardar}>Guardar</PrimaryButton>
          </div>
        </div>
      ) : null}
    </Card>
  );
}

const s = {
  card: { background: theme.SURFACE_SOFT },
  top: { display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" },
  tit: { display: "flex", alignItems: "center", gap: 6, fontWeight: 950, color: theme.TEXT },
  txt: { marginTop: 4, color: theme.TEXT, fontSize: theme.FS_SM, lineHeight: 1.5 },
  form: { display: "grid", gap: 10, marginTop: 12, paddingTop: 12, borderTop: `1px solid ${theme.BORDER}` },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 },
  checks: { display: "flex", gap: 18, flexWrap: "wrap" },
  check: { display: "flex", gap: 6, alignItems: "center", fontWeight: 700, fontSize: theme.FS_SM, color: theme.TEXT },
  botones: { display: "flex", gap: 8, justifyContent: "flex-end" },
};
