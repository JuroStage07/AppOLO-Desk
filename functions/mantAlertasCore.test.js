import { expect, test } from "vitest";

import { mensajesPush, notificacionDesdeAlerta } from "./mantAlertasCore";

const ALERTA = {
  id: "a1",
  tipo: "preventivo_hoy",
  mensaje: "Hoy toca el mantenimiento preventivo \"Revisión\".",
  ejecucion_id: "e1",
  ot_id: null,
  tenant_id: "CR",
  company: "OLO",
  bodega_id: "CR-OLO-CLIRO",
};

test("notificación con id determinístico y enlace al checklist", () => {
  const n = notificacionDesdeAlerta(ALERTA, "uid1");
  expect(n.id).toBe("mant_a1");
  expect(n.data).toMatchObject({
    type: "mant_preventivo_hoy",
    title: "Mantenimiento preventivo para hoy",
    targetUserId: "uid1",
    actionPath: "/mantenimiento/preventivo?ej=e1",
    bodegaId: "CR-OLO-CLIRO",
  });
});

test("alerta de OT enlaza a la OT", () => {
  const n = notificacionDesdeAlerta({ ...ALERTA, tipo: "ot_asignada", ejecucion_id: null, ot_id: "o9" }, "u");
  expect(n.data.actionPath).toBe("/mantenimiento/preventivo?ot=o9");
  expect(n.data.title).toBe("Te asignaron una OT");
});

test("un push por token", () => {
  const m = mensajesPush(ALERTA, ["ExponentPushToken[a]", "ExponentPushToken[b]"]);
  expect(m).toHaveLength(2);
  expect(m[0]).toMatchObject({ to: "ExponentPushToken[a]", title: "Mantenimiento preventivo para hoy" });
});
