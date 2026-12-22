import { describe, it, expect } from "vitest";
import {
  fmtDuracion,
  fmtReloj,
  segundosTrabajados,
  cronometroCorre,
  cronometroEnPausa,
  tiemposPorEstado,
  segundosChecklist,
} from "./tiempos";

const T = (min) => new Date(Date.UTC(2026, 11, 22, 12, 0) + min * 60000).toISOString();
const ms = (min) => Date.parse(T(min));

describe("formatos", () => {
  it("fmtDuracion", () => {
    expect(fmtDuracion(45)).toBe("45 s");
    expect(fmtDuracion(12 * 60)).toBe("12 min");
    expect(fmtDuracion(3 * 3600 + 5 * 60)).toBe("3 h 05 min");
    expect(fmtDuracion(52 * 3600)).toBe("2 d 4 h");
    expect(fmtDuracion(null)).toBe("—");
  });
  it("fmtReloj", () => {
    expect(fmtReloj(3723)).toBe("1:02:03");
    expect(fmtReloj(0)).toBe("0:00:00");
  });
});

describe("cronómetro de OT", () => {
  it("suma lo acumulado y el tramo que corre", () => {
    const ot = { estado: "en_proceso", trabajo_seg_acum: 600, trabajo_desde: T(0) };
    expect(segundosTrabajados(ot, ms(5))).toBe(900);
    expect(cronometroCorre(ot)).toBe(true);
    expect(cronometroEnPausa(ot)).toBe(false);
  });
  it("en pausa no corre", () => {
    const ot = { estado: "en_proceso", trabajo_seg_acum: 600, trabajo_desde: null };
    expect(segundosTrabajados(ot, ms(50))).toBe(600);
    expect(cronometroEnPausa(ot)).toBe(true);
  });
});

describe("tiemposPorEstado", () => {
  const ot = { created_at: T(0), estado: "finalizada" };
  const eventos = [
    { tipo: "ot_creada", created_at: T(0) },
    { tipo: "ot_en_proceso", created_at: T(30) },
    { tipo: "ot_pausada", created_at: T(50) },
    { tipo: "ot_reanudada", created_at: T(60) },
    { tipo: "ot_en_revision", created_at: T(90) },
    { tipo: "ot_en_proceso", created_at: T(100) },
    { tipo: "ot_en_revision", created_at: T(110) },
    { tipo: "ot_finalizada", created_at: T(130) },
  ];
  it("reparte el tiempo entre estados y pausas", () => {
    const t = tiemposPorEstado(eventos, ot, ms(500));
    expect(t.solicitada).toBe(30 * 60);
    expect(t.en_proceso).toBe(70 * 60);
    expect(t.pausa).toBe(10 * 60);
    expect(t.en_revision).toBe(30 * 60);
  });
  it("el estado actual cuenta hasta ahora; desordenado da igual", () => {
    const abierta = { created_at: T(0), estado: "en_proceso" };
    const t = tiemposPorEstado([eventos[1], eventos[0]], abierta, ms(45));
    expect(t.solicitada).toBe(30 * 60);
    expect(t.en_proceso).toBe(15 * 60);
  });
  it("pausa abierta cuenta hasta ahora", () => {
    const abierta = { created_at: T(0), estado: "en_proceso" };
    const t = tiemposPorEstado(eventos.slice(0, 3), abierta, ms(55));
    expect(t.pausa).toBe(5 * 60);
  });
});

describe("segundosChecklist", () => {
  it("cerrado y en curso", () => {
    expect(segundosChecklist({ estado: "completada", iniciada_at: T(0), completada_at: T(25) })).toBe(1500);
    expect(segundosChecklist({ estado: "en_curso", iniciada_at: T(0) }, ms(10))).toBe(600);
    expect(segundosChecklist({ estado: "pendiente", iniciada_at: null })).toBe(null);
  });
});
