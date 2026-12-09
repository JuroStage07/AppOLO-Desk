// Lógica pura de sum-ocr (sin red): prompt, esquema y validación de la
// respuesta del modelo contra los renglones reales de la orden.

export type Renglon = {
  id: string;
  renglon: number;
  nombre: string;
  unidad: string;
  cantidad_comprar: number;
};

export type EstadoLeido = "completo" | "incompleto" | "no_comprado" | "sin_marca";

export type LineaLeida = {
  renglon: number;
  estado: EstadoLeido;
  cantidad: number | null;
  confianza: number;
  nota?: string | null;
};

export type Lectura = {
  orden_leida: string | null;
  lineas: LineaLeida[];
  observaciones: string | null;
};

export type Propuesta = {
  orden_coincide: boolean | null;
  orden_leida: string | null;
  lineas: Array<{
    id: string;
    renglon: number;
    nombre: string;
    cantidad_comprar: number;
    estado: "completo" | "incompleto" | "no_comprado" | "pendiente";
    cantidad: number | null;
    confianza: number;
    revisar: boolean;
    motivo: string | null;
  }>;
  sin_leer: number[];
  observaciones: string | null;
};

export const ESQUEMA = {
  name: "lista_compra",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["orden_leida", "lineas", "observaciones"],
    properties: {
      orden_leida: { type: ["string", "null"], description: "Número de orden impreso, ej. OC-000045" },
      observaciones: { type: ["string", "null"] },
      lineas: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["renglon", "estado", "cantidad", "confianza", "nota"],
          properties: {
            renglon: { type: "integer" },
            estado: { type: "string", enum: ["completo", "incompleto", "no_comprado", "sin_marca"] },
            cantidad: { type: ["number", "null"] },
            confianza: { type: "number", minimum: 0, maximum: 1 },
            nota: { type: ["string", "null"] },
          },
        },
      },
    },
  },
} as const;

export function prompt(numeroOrden: string, renglones: Renglon[]): string {
  const tabla = renglones
    .map((r) => `${r.renglon}. ${r.nombre} — pedido ${r.cantidad_comprar} ${r.unidad}`)
    .join("\n");
  return [
    `Esta es la foto de una LISTA DE COMPRA impresa de suministros, orden ${numeroOrden}.`,
    "Cada renglón tiene un número, el artículo, la cantidad pedida y al final dos casillas: «Completo» e «Incompleto», más un espacio «Cant. comprada» donde se escribe a mano.",
    "Leé cada renglón y devolvé:",
    "- estado = completo si está marcada la casilla Completo;",
    "- estado = incompleto si está marcada Incompleto (cantidad = lo escrito a mano; si no hay número escrito, cantidad = null);",
    "- estado = no_comprado si Incompleto está marcado y la cantidad escrita es 0, o si el renglón está tachado;",
    "- estado = sin_marca si no hay ninguna casilla marcada.",
    "Si está marcado Completo y hay un número escrito, devolvelo en cantidad; si no, cantidad = null.",
    "confianza: 0 a 1 según qué tan clara es la marca o la escritura. No inventes renglones: usá solo los números de esta lista.",
    "orden_leida: el número de orden impreso en el encabezado (ej. OC-000045) o null si no se ve.",
    "",
    "Renglones de la orden:",
    tabla,
  ].join("\n");
}

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(",", ".")) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** Cruza la lectura con los renglones reales y marca lo que hay que revisar. */
export function armarPropuesta(numeroOrden: string, renglones: Renglon[], lectura: Lectura, umbral = 0.7): Propuesta {
  const porRenglon = new Map<number, LineaLeida>();
  for (const l of lectura.lineas || []) {
    if (Number.isInteger(l.renglon) && !porRenglon.has(l.renglon)) porRenglon.set(l.renglon, l);
  }
  const normal = (s: string | null) => (s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const leida = lectura.orden_leida ? normal(lectura.orden_leida) : "";
  const coincide = leida ? leida === normal(numeroOrden) || leida.replace(/^OC0*/, "") === normal(numeroOrden).replace(/^OC0*/, "") : null;

  const sinLeer: number[] = [];
  const lineas = renglones.map((r) => {
    const l = porRenglon.get(r.renglon);
    if (!l) {
      sinLeer.push(r.renglon);
      return { id: r.id, renglon: r.renglon, nombre: r.nombre, cantidad_comprar: r.cantidad_comprar,
        estado: "pendiente" as const, cantidad: null, confianza: 0, revisar: true, motivo: "No se leyó este renglón" };
    }
    const confianza = Math.max(0, Math.min(1, Number(l.confianza) || 0));
    let cantidad = num(l.cantidad);
    let estado: Propuesta["lineas"][number]["estado"];
    let motivo: string | null = null;
    switch (l.estado) {
      case "completo":
        estado = "completo";
        if (cantidad === null) cantidad = r.cantidad_comprar;
        else if (cantidad < r.cantidad_comprar) {
          estado = "incompleto";
          motivo = `Marcado completo pero dice ${cantidad} de ${r.cantidad_comprar}`;
        }
        break;
      case "incompleto":
        estado = cantidad === 0 ? "no_comprado" : "incompleto";
        if (cantidad === null) motivo = "Incompleto sin cantidad escrita";
        else if (cantidad >= r.cantidad_comprar) motivo = `Marcado incompleto pero dice ${cantidad} de ${r.cantidad_comprar}`;
        break;
      case "no_comprado":
        estado = "no_comprado";
        cantidad = 0;
        break;
      default:
        estado = "pendiente";
        cantidad = null;
        motivo = "Sin casilla marcada";
    }
    if (!motivo && confianza < umbral) motivo = "Lectura poco clara";
    return { id: r.id, renglon: r.renglon, nombre: r.nombre, cantidad_comprar: r.cantidad_comprar,
      estado, cantidad, confianza, revisar: Boolean(motivo), motivo };
  });
  return { orden_coincide: coincide, orden_leida: lectura.orden_leida || null, lineas, sin_leer: sinLeer,
    observaciones: lectura.observaciones || null };
}
