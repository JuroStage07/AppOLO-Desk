// Familias de equipos y revisión diaria del operador.
//
// Las familias se escriben libremente (aire acondicionado, extintor, planta
// eléctrica…). Solo los equipos de operación (montacargas, apiladores,
// carretillas) llevan la revisión diaria de la app; el resto se controla con
// planes de Mantenimiento preventivo. Un equipo sin el campo `revisionDiaria`
// (todos los anteriores) cuenta como "sí lleva revisión diaria".
//
// Los procesos automáticos de OLOso (resetChecklistDiaria y los cortes de
// turno) se saltan los equipos con revisionDiaria === false.

export const FAMILIAS_SUGERIDAS = [
  "Montacargas",
  "Apilador",
  "Carretilla",
  "Aire acondicionado",
  "Extintor",
  "Planta eléctrica",
  "Compresor",
  "Bomba de agua",
  "Portón eléctrico",
  "Cámara de seguridad",
];

const FAMILIAS_CON_REVISION = ["montacargas", "apilador", "carretilla"];

const norm = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** Valor por defecto de la casilla al elegir una familia. */
export const revisionPorDefecto = (familia) => FAMILIAS_CON_REVISION.some((f) => norm(familia).includes(f));

/** ¿El equipo lleva revisión diaria del operador? (sin campo = sí). */
export const llevaRevisionDiaria = (e) => e?.revisionDiaria !== false;

/** Normaliza la familia escrita: sin espacios de más y con mayúscula inicial. */
export function limpiarFamilia(t) {
  const s = String(t ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const conocida = FAMILIAS_SUGERIDAS.find((f) => norm(f) === norm(s));
  return conocida || s.charAt(0).toUpperCase() + s.slice(1);
}

/** Lista de familias para sugerir: las conocidas + las ya usadas en los equipos. */
export function familiasParaSugerir(equipos) {
  const m = new Map(FAMILIAS_SUGERIDAS.map((f) => [norm(f), f]));
  for (const e of equipos || []) if (e?.familia && !m.has(norm(e.familia))) m.set(norm(e.familia), e.familia);
  return [...m.values()].sort((a, b) => a.localeCompare(b, "es"));
}

export const familiaNorm = norm;
