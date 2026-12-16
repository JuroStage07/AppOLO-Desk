import test from "node:test";
import assert from "node:assert/strict";
import {
  aFecha,
  agrupar,
  fechasPorEstado,
  nombreMes,
  normalizarOt,
  porCalificar,
  puedeCalificar,
  prom,
  rangoMes,
  resumenCalidad,
} from "../src/utils/otSeguimientoCore.js";

const ts = (iso) => ({ toDate: () => new Date(iso) });

test("aFecha acepta Timestamp, Date, ISO, millis y {seconds}", () => {
  const d = new Date("2026-12-01T10:00:00Z");
  assert.equal(aFecha(ts("2026-12-01T10:00:00Z")).getTime(), d.getTime());
  assert.equal(aFecha(d), d);
  assert.equal(aFecha("2026-12-01T10:00:00Z").getTime(), d.getTime());
  assert.equal(aFecha(d.getTime()).getTime(), d.getTime());
  assert.equal(aFecha({ seconds: d.getTime() / 1000 }).getTime(), d.getTime());
  assert.equal(aFecha("no es fecha"), null);
  assert.equal(aFecha(null), null);
  assert.equal(aFecha(undefined), null);
});

test("normalizarOt: campos, técnicos y calificación", () => {
  const ot = normalizarOt("id1", {
    NroSolicitud: 7,
    nombreOT: "Puerta",
    OTState: "Finalizada",
    responsablesNombres: ["Ana", "", "Luis"],
    responsableNombre: "Viejo",
    createdAt: ts("2026-12-01T10:00:00Z"),
    finalizadaAt: ts("2026-12-03T10:00:00Z"),
    calificacion: { estrellas: 4, comentario: "Bien", nombre: "Pedro", at: ts("2026-12-04T10:00:00Z") },
  });
  assert.equal(ot.id, "id1");
  assert.equal(ot.nro, "7");
  assert.deepEqual(ot.tecnicos, ["Ana", "Luis"]);
  assert.equal(ot.calificacion.estrellas, 4);
  assert.equal(ot.calificacion.at.toISOString(), "2026-12-04T10:00:00.000Z");
  assert.equal(ot.finalizadaAt.toISOString(), "2026-12-03T10:00:00.000Z");
});

test("normalizarOt: valores por defecto y técnico único", () => {
  const ot = normalizarOt("x", { responsableNombre: "Ana" });
  assert.equal(ot.estado, "Solicitada");
  assert.deepEqual(ot.tecnicos, ["Ana"]);
  assert.equal(ot.calificacion, null);
  assert.deepEqual(ot.historial, []);
  assert.deepEqual(normalizarOt("y", {}).tecnicos, []);
  assert.equal(normalizarOt("z", { NroSolicitud: 0 }).nro, "0");
});

test("normalizarOt ordena el historial y descarta entradas sin estado", () => {
  const ot = normalizarOt("x", {
    estadoHistorial: [
      { estado: "En revisión", at: ts("2026-12-03T00:00:00Z") },
      { estado: "En proceso", at: ts("2026-12-02T00:00:00Z") },
      { at: ts("2026-12-01T00:00:00Z") },
    ],
  });
  assert.deepEqual(ot.historial.map((h) => h.estado), ["En proceso", "En revisión"]);
});

test("fechasPorEstado usa creación y finalizadaAt como respaldo", () => {
  const ot = normalizarOt("x", {
    OTState: "Finalizada",
    createdAt: ts("2026-12-01T00:00:00Z"),
    finalizadaAt: ts("2026-12-05T00:00:00Z"),
    estadoHistorial: [{ estado: "En proceso", at: ts("2026-12-02T00:00:00Z") }],
  });
  const f = fechasPorEstado(ot);
  assert.equal(f.Solicitada.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(f["En proceso"].toISOString(), "2026-12-02T00:00:00.000Z");
  assert.equal(f.Finalizada.toISOString(), "2026-12-05T00:00:00.000Z");
  assert.equal(f["En revisión"], undefined);
});

test("porCalificar", () => {
  const nueva = new Date("2026-12-15T15:00:00Z");
  assert.equal(porCalificar({ estado: "Finalizada", calificacion: null, finalizadaAt: nueva }), true);
  // Finalizadas antes de que existiera la calificación: no piden calificación…
  assert.equal(porCalificar({ estado: "Finalizada", calificacion: null, finalizadaAt: new Date("2026-05-18T12:00:00Z") }), false);
  assert.equal(porCalificar({ estado: "Finalizada", calificacion: null }), false);
  // …pero se pueden calificar.
  assert.equal(puedeCalificar({ estado: "Finalizada", calificacion: null }), true);
  // Sin finalizadaAt, vale la fecha del historial.
  assert.equal(porCalificar({ estado: "Finalizada", calificacion: null, historial: [{ estado: "Finalizada", at: nueva }] }), true);
  assert.equal(porCalificar({ estado: "Finalizada", calificacion: { estrellas: 3 } }), false);
  assert.equal(porCalificar({ estado: "En revisión", calificacion: null }), false);
});

test("rangoMes cubre el mes completo, incluido diciembre → enero", () => {
  const [d, h] = rangoMes("2026-12");
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 11);
  assert.equal(d.getDate(), 1);
  assert.equal(h.getFullYear(), 2027);
  assert.equal(h.getMonth(), 0);
  assert.equal(h.getDate(), 1);
  assert.equal(nombreMes("2026-12"), "diciembre 2026");
  assert.equal(nombreMes("2027-01"), "enero 2027");
});

test("prom", () => {
  assert.equal(prom([]), null);
  assert.equal(prom([5, 4, 3]), 4);
});

const ot = (id, tecnicos, tipo, estrellas, comentario = "", at = "2026-12-10T00:00:00Z") => ({
  id,
  tecnicos,
  tipo,
  calificacion: estrellas ? { estrellas, comentario, at: new Date(at) } : null,
});

test("agrupar: una OT con dos técnicos cuenta para ambos; sin técnico va a (sin dato)", () => {
  const filas = agrupar([ot("1", ["Ana", "Luis"], "", 5), ot("2", ["Ana"], "", 1), ot("3", [], "", null)], (o) => o.tecnicos);
  const ana = filas.find((f) => f.clave === "Ana");
  const luis = filas.find((f) => f.clave === "Luis");
  const sin = filas.find((f) => f.clave === "(sin dato)");
  assert.deepEqual([ana.finalizadas, ana.calificadas, ana.promedio, ana.bajas], [2, 2, 3, 1]);
  assert.deepEqual([luis.finalizadas, luis.promedio], [1, 5]);
  assert.deepEqual([sin.finalizadas, sin.calificadas, sin.promedio], [1, 0, null]);
  // Orden: mejor promedio primero, sin calificar al final.
  assert.deepEqual(filas.map((f) => f.clave), ["Luis", "Ana", "(sin dato)"]);
});

test("resumenCalidad: KPIs, distribución y comentarios con las bajas primero", () => {
  const l = [
    ot("a", ["Ana"], "Eléctrico", 5, "Excelente", "2026-12-02T00:00:00Z"),
    ot("b", ["Ana"], "Eléctrico", 4, "", "2026-12-03T00:00:00Z"),
    ot("c", ["Luis"], "Plomería", 2, "", "2026-12-04T00:00:00Z"),
    ot("d", ["Luis"], "", 1, "Mal", "2026-12-01T00:00:00Z"),
    ot("e", ["Luis"], "Plomería", null),
  ];
  const r = resumenCalidad(l);
  assert.equal(r.resumen.finalizadas, 5);
  assert.equal(r.resumen.calificadas, 4);
  assert.equal(r.resumen.promedio, 3);
  assert.equal(r.resumen.bajas, 2);
  assert.deepEqual(r.resumen.dist, { 1: 1, 2: 1, 3: 0, 4: 1, 5: 1 });
  // Con comentario o baja; la de 4★ sin comentario queda fuera.
  assert.deepEqual(r.comentarios.map((o) => o.id), ["d", "c", "a"]);
  assert.deepEqual(r.porTipo.map((g) => g.clave), ["Eléctrico", "Plomería", "(sin dato)"]);
  assert.equal(r.porTecnico.find((g) => g.clave === "Luis").finalizadas, 3);
});

test("resumenCalidad con lista vacía o null", () => {
  for (const v of [[], null]) {
    const r = resumenCalidad(v);
    assert.equal(r.resumen.finalizadas, 0);
    assert.equal(r.resumen.promedio, null);
    assert.deepEqual(r.porTecnico, []);
    assert.deepEqual(r.comentarios, []);
  }
});
