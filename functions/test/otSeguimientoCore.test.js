"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("../otSeguimientoCore");

const base = {
  createdBy: "sol1",
  NroSolicitud: 12,
  nombreOT: "Luz del andén",
  OTState: "Solicitada",
  tenantId: "t1",
  company: "c1",
  bodegaId: "b1",
};
const con = (cambios) => ({ ...base, ...cambios });

test("rutaMisOts y etiquetaOt", () => {
  assert.equal(c.rutaMisOts("abc"), "/mis-ots?ot=abc");
  assert.equal(c.rutaMisOts("a b/c"), "/mis-ots?ot=a%20b%2Fc");
  assert.equal(c.rutaMisOts(), "/mis-ots");
  assert.equal(c.etiquetaOt(base), "#12 «Luz del andén»");
  assert.equal(c.etiquetaOt({ nombreOT: "Solo nombre" }), "«Solo nombre»");
  assert.equal(c.etiquetaOt({ NroSolicitud: 0 }), "#0");
  assert.equal(c.etiquetaOt({}), "tu OT");
});

test("crear la OT registra historial pero no avisa al solicitante", () => {
  const r = c.analizarCambio(null, base);
  assert.deepEqual(r.historial, { estado: "Solicitada", desde: null, responsables: null });
  assert.equal(r.avisoSolicitante, null);
  assert.equal(r.finalizadaAt, false);
  assert.equal(r.calificacionBaja, false);
});

test("borrar la OT no hace nada", () => {
  const r = c.analizarCambio(base, null);
  assert.equal(r.historial, null);
  assert.equal(r.avisoSolicitante, null);
});

test("En proceso avisa con el técnico", () => {
  const r = c.analizarCambio(base, con({ OTState: "En proceso", responsablesNombres: ["Ana", "Luis"], responsablesUids: ["a", "l"] }));
  assert.equal(r.historial.estado, "En proceso");
  assert.equal(r.historial.desde, "Solicitada");
  assert.equal(r.historial.responsables, "Ana, Luis");
  assert.equal(r.avisoSolicitante.tipo, "ot_estado");
  assert.match(r.avisoSolicitante.mensaje, /técnico: Ana, Luis/);
});

test("En revisión avisa que el técnico terminó", () => {
  const r = c.analizarCambio(con({ OTState: "En proceso" }), con({ OTState: "En revisión" }));
  assert.equal(r.avisoSolicitante.tipo, "ot_estado");
  assert.match(r.avisoSolicitante.titulo, /terminó/);
  assert.equal(r.finalizadaAt, false);
});

test("Finalizada marca la fecha y pide calificar", () => {
  const r = c.analizarCambio(con({ OTState: "En revisión" }), con({ OTState: "Finalizada" }));
  assert.equal(r.finalizadaAt, true);
  assert.equal(r.avisoSolicitante.tipo, "ot_calificar");
});

test("volver a Solicitada (rechazo) sí avisa", () => {
  const r = c.analizarCambio(con({ OTState: "En proceso" }), base);
  assert.equal(r.avisoSolicitante.tipo, "ot_estado");
  assert.match(r.avisoSolicitante.titulo, /volvió/);
});

test("cambio de técnico sin cambio de estado avisa la asignación", () => {
  const antes = con({ OTState: "En proceso", responsableUid: "a", responsableNombre: "Ana" });
  const despues = con({ OTState: "En proceso", responsableUid: "l", responsableNombre: "Luis" });
  const r = c.analizarCambio(antes, despues);
  assert.equal(r.historial, null);
  assert.equal(r.avisoSolicitante.titulo, "Asignaron tu OT");
  assert.match(r.avisoSolicitante.mensaje, /Luis/);
});

test("mismos técnicos en otro orden no avisa", () => {
  const antes = con({ responsablesUids: ["a", "l"], responsablesNombres: ["Ana", "Luis"] });
  const despues = con({ responsablesUids: ["l", "a"], responsablesNombres: ["Luis", "Ana"] });
  assert.equal(c.analizarCambio(antes, despues).avisoSolicitante, null);
});

test("quitar el técnico (sin nombres) no avisa", () => {
  const antes = con({ responsableUid: "a", responsableNombre: "Ana" });
  const despues = con({ responsableUid: "", responsableNombre: "" });
  assert.equal(c.analizarCambio(antes, despues).avisoSolicitante, null);
});

test("cambios sin estado ni técnico (notas, prioridad) no avisan", () => {
  const r = c.analizarCambio(base, con({ notas: "x", prioridadOT: "Alta" }));
  assert.equal(r.historial, null);
  assert.equal(r.avisoSolicitante, null);
});

test("la escritura propia de la función (historial) no vuelve a disparar avisos", () => {
  const antes = con({ OTState: "En proceso" });
  const despues = con({ OTState: "En proceso", estadoHistorial: [{ estado: "En proceso" }] });
  const r = c.analizarCambio(antes, despues);
  assert.equal(r.historial, null);
  assert.equal(r.avisoSolicitante, null);
});

test("calificación baja solo la primera vez y con 1–2 estrellas", () => {
  const fin = con({ OTState: "Finalizada" });
  for (const n of [1, 2]) assert.equal(c.analizarCambio(fin, con({ OTState: "Finalizada", calificacion: { estrellas: n } })).calificacionBaja, true);
  for (const n of [3, 4, 5]) assert.equal(c.analizarCambio(fin, con({ OTState: "Finalizada", calificacion: { estrellas: n } })).calificacionBaja, false);
  const yaCalificada = con({ OTState: "Finalizada", calificacion: { estrellas: 1 } });
  assert.equal(c.analizarCambio(yaCalificada, { ...yaCalificada, notas: "x" }).calificacionBaja, false);
  assert.equal(c.analizarCambio(fin, con({ OTState: "Finalizada", calificacion: { estrellas: "1" } })).calificacionBaja, false);
});

test("calificar no genera aviso al solicitante", () => {
  const fin = con({ OTState: "Finalizada" });
  assert.equal(c.analizarCambio(fin, con({ OTState: "Finalizada", calificacion: { estrellas: 5 } })).avisoSolicitante, null);
});

test("aviso de calificación baja", () => {
  const a = c.avisoCalificacionBaja(con({ responsableNombre: "Ana", calificacion: { estrellas: 1, comentario: "Quedó mal", nombre: "Pedro" } }));
  assert.equal(a.tipo, "ot_calificacion_baja");
  assert.equal(a.titulo, "OT calificada con 1 estrella");
  assert.match(a.mensaje, /Pedro calificó #12/);
  assert.match(a.mensaje, /técnico: Ana/);
  assert.match(a.mensaje, /«Quedó mal»/);
  const b = c.avisoCalificacionBaja(con({ calificacion: { estrellas: 2 } }));
  assert.equal(b.titulo, "OT calificada con 2 estrellas");
  assert.match(b.mensaje, /Sin comentario/);
  const largo = c.avisoCalificacionBaja(con({ calificacion: { estrellas: 2, comentario: "x".repeat(400) } }));
  assert.ok(largo.mensaje.length < 330);
});

test("recordatorio", () => {
  const a = c.avisoRecordatorio(base);
  assert.equal(a.tipo, "ot_calificar");
  assert.match(a.mensaje, /#12/);
});

test("notificacionOt arma el documento de la campana", () => {
  const aviso = { tipo: "ot_estado", titulo: "T", mensaje: "M" };
  const n = c.notificacionOt({ id: "ot_1", aviso, otId: "OT1", ot: base, targetUserId: "sol1" });
  assert.equal(n.id, "ot_1");
  assert.deepEqual(n.data, {
    type: "ot_estado",
    title: "T",
    message: "M",
    entityType: "solicitudOT",
    entityId: "OT1",
    actionPath: "/mis-ots?ot=OT1",
    metadata: { otId: "OT1", estado: "Solicitada" },
    targetUserId: "sol1",
    tenantId: "t1",
    company: "c1",
    bodegaId: "b1",
  });
  const s = c.notificacionOt({ id: "x", aviso, otId: "OT1", ot: base, targetUserId: "sup", actionPath: "/mantenimiento/ots/calidad?ot=OT1" });
  assert.equal(s.data.actionPath, "/mantenimiento/ots/calidad?ot=OT1");
});

test("push usa tipo mant + actionPath (lo abre la app ya instalada)", () => {
  const msgs = c.mensajesPushOt({ aviso: { titulo: "T", mensaje: "M" }, otId: "OT1", tokens: ["ExponentPushToken[a]", "ExponentPushToken[b]"] });
  assert.equal(msgs.length, 2);
  assert.deepEqual(msgs[0].data, { tipo: "mant", actionPath: "/mis-ots?ot=OT1", otId: "OT1" });
  assert.equal(msgs[1].to, "ExponentPushToken[b]");
  assert.deepEqual(c.mensajesPushOt({ aviso: { titulo: "T", mensaje: "M" }, otId: "OT1", tokens: [] }), []);
});

test("esSupervisorDe", () => {
  const sup = { permisos: { otsFinalizar: true }, tenantId: "t1", company: "c1", bodegaId: "b1" };
  assert.equal(c.esSupervisorDe(sup, base), true);
  assert.equal(c.esSupervisorDe({ ...sup, permisos: { mantenimiento: true } }, base), true);
  assert.equal(c.esSupervisorDe({ ...sup, permisos: { otsVer: true, otsGestionar: true } }, base), false);
  assert.equal(c.esSupervisorDe({ ...sup, tenantId: "t2" }, base), false);
  assert.equal(c.esSupervisorDe({ ...sup, company: "c2" }, base), false);
  assert.equal(c.esSupervisorDe({ ...sup, bodegaId: "b2" }, base), false);
  assert.equal(c.esSupervisorDe({ ...sup, bodegaId: "b2", bodegaIds: ["b1"] }, base), true);
  assert.equal(c.esSupervisorDe({ ...sup, bodegaId: null }, base), true);
  assert.equal(c.esSupervisorDe({ ...sup, disabled: true }, base), false);
  assert.equal(c.esSupervisorDe({ ...sup, activo: false }, base), false);
  assert.equal(c.esSupervisorDe(null, base), false);
});
