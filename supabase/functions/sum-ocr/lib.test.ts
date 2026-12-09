import { describe, expect, it } from "vitest";
import { armarPropuesta, prompt, type Renglon } from "./lib";

const R: Renglon[] = [
  { id: "a", renglon: 1, nombre: "Toalla de papel", unidad: "Rollo", cantidad_comprar: 10 },
  { id: "b", renglon: 2, nombre: "Guantes nitrilo", unidad: "Caja", cantidad_comprar: 4 },
  { id: "c", renglon: 3, nombre: "Pilas AA", unidad: "Paquete", cantidad_comprar: 2 },
  { id: "d", renglon: 4, nombre: "Cinta", unidad: "Rollo", cantidad_comprar: 6 },
];

describe("armarPropuesta", () => {
  it("cruza la lectura con los renglones y marca lo dudoso", () => {
    const p = armarPropuesta("OC-000045", R, {
      orden_leida: "OC-000045",
      observaciones: null,
      lineas: [
        { renglon: 1, estado: "completo", cantidad: null, confianza: 0.95 },
        { renglon: 2, estado: "incompleto", cantidad: 3, confianza: 0.9 },
        { renglon: 3, estado: "incompleto", cantidad: 0, confianza: 0.9 },
        { renglon: 99, estado: "completo", cantidad: 1, confianza: 1 },
      ],
    });
    expect(p.orden_coincide).toBe(true);
    expect(p.lineas[0]).toMatchObject({ estado: "completo", cantidad: 10, revisar: false });
    expect(p.lineas[1]).toMatchObject({ estado: "incompleto", cantidad: 3, revisar: false });
    expect(p.lineas[2]).toMatchObject({ estado: "no_comprado", cantidad: 0 });
    expect(p.lineas[3]).toMatchObject({ estado: "pendiente", revisar: true });
    expect(p.sin_leer).toEqual([4]);
    expect(p.lineas).toHaveLength(4);
  });

  it("detecta contradicciones, baja confianza y orden distinta", () => {
    const p = armarPropuesta("OC-000045", R.slice(0, 3), {
      orden_leida: "OC-000046",
      observaciones: "foto borrosa",
      lineas: [
        { renglon: 1, estado: "completo", cantidad: 7, confianza: 0.9 },
        { renglon: 2, estado: "incompleto", cantidad: null, confianza: 0.9 },
        { renglon: 3, estado: "sin_marca", cantidad: null, confianza: 0.4 },
      ],
    });
    expect(p.orden_coincide).toBe(false);
    expect(p.lineas[0]).toMatchObject({ estado: "incompleto", cantidad: 7, revisar: true });
    expect(p.lineas[1]).toMatchObject({ estado: "incompleto", cantidad: null, revisar: true });
    expect(p.lineas[2]).toMatchObject({ estado: "pendiente", revisar: true });
  });

  it("acepta el número sin ceros y avisa la confianza baja", () => {
    const p = armarPropuesta("OC-000045", R.slice(0, 1), {
      orden_leida: "OC 45",
      observaciones: null,
      lineas: [{ renglon: 1, estado: "completo", cantidad: null, confianza: 0.5 }],
    });
    expect(p.orden_coincide).toBe(true);
    expect(p.lineas[0]).toMatchObject({ revisar: true, motivo: "Lectura poco clara" });
  });
});

describe("prompt", () => {
  it("lista los renglones con su cantidad", () => {
    expect(prompt("OC-000045", R.slice(0, 1))).toContain("1. Toalla de papel — pedido 10 Rollo");
  });
});
