import React, { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarOff, Plus, Save, ShieldCheck, UserMinus, Users } from "lucide-react";
import {
  Card, EmptyState, ErrorState, Field, GhostButton, PrimaryButton, RowCard, SecondaryButton, Sheet, Skeleton,
  StatusPill, useToast, theme,
} from "../../../components/ui";
import {
  MOTIVO_AUSENCIA, anularAusencia, equipoEstado, fechaCorta, guardarAusencia, guardarPersonal, hoyCR,
} from "../../../services/mantenimiento/preventivoApi";
import PersonaSelect from "./PersonaSelect";

/**
 * Equipo de mantenimiento (jefe y técnicos) y sus ausencias. Lo administran el
 * jefe de mantenimiento, Desarrollo o quien tenga «Gestionar planes» explícito.
 * Mientras alguien está ausente, sus checklists y OTs pasan al suplente (o al
 * jefe) y el jefe recibe copia de todo.
 */
export default function EquipoPanel({ usuarios, todos, onChanged }) {
  const toast = useToast();
  const [estado, setEstado] = useState(null);
  const [error, setError] = useState(null);
  const [nuevo, setNuevo] = useState({ usuarioId: "", rol: "tecnico", todas: true });
  const [guardando, setGuardando] = useState(false);
  const [ausencia, setAusencia] = useState(undefined); // undefined = cerrado, null = nueva

  const cargar = useCallback(async () => {
    setError(null);
    try {
      setEstado(await equipoEstado());
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  const refrescar = useCallback(() => {
    cargar();
    onChanged?.();
  }, [cargar, onChanged]);

  async function hacer(fn, ok) {
    setGuardando(true);
    try {
      await fn();
      if (ok) toast.success(ok);
      refrescar();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(false);
    }
  }

  const fueraDelEquipo = useMemo(
    () => todos.filter((u) => !(estado?.personal || []).some((p) => p.usuarioId === u.id)),
    [todos, estado]
  );

  if (error) return <ErrorState title="No se pudo cargar el equipo" description={error.message} onRetry={cargar} />;
  if (!estado) return <Skeleton.Cards count={3} height={64} />;

  const editar = estado.puedeEditar;
  const hoy = hoyCR();

  return (
    <div style={styles.stack}>
      <div style={styles.grupo}><Users size={16} /> Equipo de mantenimiento ({estado.personal.length})</div>
      <div style={styles.ayuda}>
        Solo ellos aparecen al asignar planes, zonas y OTs. Con «+ Otra persona» se puede sumar a alguien más
        en una tarea puntual. El jefe recibe copia de cada asignación, OT nueva, cobertura, ausencia y vencido.
      </div>
      {estado.personal.length === 0 ? (
        <EmptyState center icon={Users} title="Sin equipo configurado"
          description="Mientras no haya equipo, al asignar aparece todo el que tenga permisos de mantenimiento." />
      ) : (
        <div style={styles.list}>
          {estado.personal.map((p) => (
            <RowCard key={p.id} title={p.nombre}
              desc={p.todas ? "Todas las bodegas" : "Solo esta bodega"}
            >
                <div style={{ ...styles.pills, justifyContent: "flex-start", marginTop: 8 }}>
                  <StatusPill tone={p.rol === "jefe" ? "accent" : "neutral"} icon={null}>
                    {p.rol === "jefe" ? "Jefe de mantenimiento" : "Técnico"}
                  </StatusPill>
                  {editar ? (
                    <>
                      <GhostButton size="sm" icon={ShieldCheck} disabled={guardando}
                        onClick={() => hacer(() => guardarPersonal({ usuarioId: p.usuarioId, rol: p.rol === "jefe" ? "tecnico" : "jefe", todas: p.todas }),
                          "Rol actualizado.")}>
                        {p.rol === "jefe" ? "Pasar a técnico" : "Hacer jefe"}
                      </GhostButton>
                      <GhostButton size="sm" icon={UserMinus} disabled={guardando}
                        onClick={() => {
                          if (window.confirm(`¿Quitar a ${p.nombre} del equipo de mantenimiento?`)) {
                            hacer(() => guardarPersonal({ usuarioId: p.usuarioId, rol: p.rol, todas: p.todas, activo: false }),
                              "Quitado del equipo.");
                          }
                        }}>
                        Quitar
                      </GhostButton>
                    </>
                  ) : null}
                </div>
            </RowCard>
          ))}
        </div>
      )}

      {editar ? (
        <Card padding={theme.SPACE_4}>
          <div style={styles.agregar}>
            <Field label="Agregar al equipo">
              <PersonaSelect value={nuevo.usuarioId} onChange={(v) => setNuevo({ ...nuevo, usuarioId: v })}
                usuarios={fueraDelEquipo} todos={fueraDelEquipo} vacio="Elegí una persona…" />
            </Field>
            <Field label="Rol">
              <Field.Select value={nuevo.rol} onChange={(e) => setNuevo({ ...nuevo, rol: e.target.value })}>
                <option value="tecnico">Técnico</option>
                <option value="jefe">Jefe de mantenimiento</option>
              </Field.Select>
            </Field>
            <label style={styles.check}>
              <input type="checkbox" checked={nuevo.todas} onChange={(e) => setNuevo({ ...nuevo, todas: e.target.checked })} />
              Todas las bodegas
            </label>
            <PrimaryButton icon={Plus} loading={guardando} disabled={!nuevo.usuarioId}
              onClick={() => hacer(async () => {
                await guardarPersonal(nuevo);
                setNuevo({ usuarioId: "", rol: "tecnico", todas: true });
              }, "Agregado al equipo.")}>
              Agregar
            </PrimaryButton>
          </div>
        </Card>
      ) : null}

      <div style={styles.grupo}><CalendarOff size={16} /> Ausencias (vigentes y próximas)</div>
      {editar ? (
        <div>
          <SecondaryButton icon={Plus} onClick={() => setAusencia(null)}>Registrar ausencia</SecondaryButton>
        </div>
      ) : null}
      {estado.ausencias.length === 0 ? (
        <div style={styles.vacio}>Nadie está ausente ni tiene ausencias programadas.</div>
      ) : (
        <div style={styles.list}>
          {estado.ausencias.map((a) => {
            const vigente = a.desde <= hoy && a.hasta >= hoy;
            return (
              <RowCard key={a.id} title={a.nombre}
                desc={`${MOTIVO_AUSENCIA[a.motivo] || a.motivo} · del ${fechaCorta(a.desde)} al ${fechaCorta(a.hasta)} · cubre ${a.suplente || "el jefe de mantenimiento"}${a.nota ? ` · ${a.nota}` : ""}`}
                onClick={editar ? () => setAusencia(a) : undefined}
              >
                  <div style={{ ...styles.pills, justifyContent: "flex-start", marginTop: 8 }}>
                    <StatusPill tone={vigente ? "warn" : "neutral"} icon={null}>{vigente ? "Ausente hoy" : "Programada"}</StatusPill>
                    {editar ? (
                      <GhostButton size="sm" disabled={guardando}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (window.confirm(`¿Anular la ausencia de ${a.nombre}? Lo que ya pasó al suplente se queda con él.`)) {
                            hacer(() => anularAusencia(a.id), "Ausencia anulada.");
                          }
                        }}>
                        Anular
                      </GhostButton>
                    ) : null}
                  </div>
              </RowCard>
            );
          })}
        </div>
      )}

      <AusenciaSheet open={ausencia !== undefined} ausencia={ausencia} usuarios={usuarios} todos={todos}
        onClose={() => setAusencia(undefined)}
        onSaved={() => { setAusencia(undefined); refrescar(); }} />
    </div>
  );
}

function AusenciaSheet({ open, ausencia, usuarios, todos, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({});
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!open) return;
    setF({
      id: ausencia?.id || null,
      usuarioId: ausencia?.usuarioId || "",
      desde: ausencia?.desde || hoyCR(),
      hasta: ausencia?.hasta || hoyCR(),
      motivo: ausencia?.motivo || "vacaciones",
      suplenteId: ausencia?.suplenteId || "",
      nota: ausencia?.nota || "",
    });
  }, [open, ausencia]);

  async function guardar() {
    if (!f.usuarioId) return toast.info("Elegí quién se ausenta.");
    if (!f.desde || !f.hasta || f.hasta < f.desde) return toast.info("Revisá las fechas.");
    if (f.suplenteId && f.suplenteId === f.usuarioId) return toast.info("El suplente tiene que ser otra persona.");
    setGuardando(true);
    try {
      const r = await guardarAusencia({ ...f, suplenteId: f.suplenteId || null });
      toast.success(`Ausencia guardada. Pasaron ${r?.checklists ?? 0} checklist(s) y ${r?.ots ?? 0} OT(s) al suplente.`);
      onSaved?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={ausencia ? "Editar ausencia" : "Registrar ausencia"} maxWidth={560}>
      <Sheet.Body>
        <Field label="Quién se ausenta" required>
          <PersonaSelect value={f.usuarioId} onChange={(v) => setF({ ...f, usuarioId: v })}
            usuarios={usuarios} todos={todos} vacio="Elegí una persona…" />
        </Field>
        <div style={styles.grid2}>
          <Field label="Desde" required>
            <Field.Input type="date" value={f.desde || ""} onChange={(e) => setF({ ...f, desde: e.target.value })} />
          </Field>
          <Field label="Hasta (inclusive)" required>
            <Field.Input type="date" value={f.hasta || ""} onChange={(e) => setF({ ...f, hasta: e.target.value })} />
          </Field>
        </div>
        <Field label="Motivo">
          <Field.Select value={f.motivo || "vacaciones"} onChange={(e) => setF({ ...f, motivo: e.target.value })}>
            {Object.entries(MOTIVO_AUSENCIA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Field.Select>
        </Field>
        <Field label="Suplente" hint="Recibe sus checklists y OTs mientras dure. Si lo dejás vacío, le llegan al jefe de mantenimiento.">
          <PersonaSelect value={f.suplenteId} onChange={(v) => setF({ ...f, suplenteId: v })}
            usuarios={usuarios.filter((u) => u.id !== f.usuarioId)} todos={todos.filter((u) => u.id !== f.usuarioId)}
            vacio="El jefe de mantenimiento" />
        </Field>
        <Field label="Nota">
          <Field.Textarea value={f.nota || ""} placeholder="Opcional (ej.: incapacidad CCSS)"
            onChange={(e) => setF({ ...f, nota: e.target.value })} />
        </Field>
      </Sheet.Body>
      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        <SecondaryButton onClick={onClose} disabled={guardando}>Cancelar</SecondaryButton>
        <PrimaryButton icon={Save} loading={guardando} onClick={guardar}>Guardar ausencia</PrimaryButton>
      </Sheet.Actions>
    </Sheet>
  );
}

const styles = {
  stack: { display: "grid", gap: 14 },
  list: { display: "grid", gap: 10 },
  pills: { display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center" },
  grupo: { display: "flex", alignItems: "center", gap: 8, color: theme.TEXT, fontWeight: 950, fontSize: theme.FS_BASE },
  ayuda: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_SM },
  vacio: { color: theme.SLATE, fontWeight: 700, fontSize: theme.FS_SM },
  agregar: { display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", alignItems: "end" },
  grid2: { display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" },
  check: { display: "flex", gap: 8, alignItems: "center", fontWeight: 700, fontSize: theme.FS_SM, color: theme.TEXT, paddingBottom: 10 },
};
