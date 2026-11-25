import { expect, test } from "vitest";

import { camposDesdePerfil, cambioRelevante } from "./perfilSupabaseCore";

test("copia scope, rol y permisos booleanos", () => {
  const { campos, avisos } = camposDesdePerfil({
    role: "administrativo",
    tenantId: "CR",
    company: "OLO",
    bodegaId: "CR-OLO-CLIRO",
    displayName: " Ana ",
    permisos: { otsVer: true, despacho: false, raro: "x" },
  });
  expect(avisos).toEqual([]);
  expect(campos).toMatchObject({
    role: "administrativo",
    tenant_id: "CR",
    company: "OLO",
    bodega_id: "CR-OLO-CLIRO",
    display_name: "Ana",
    active: true,
    permisos: { otsVer: true, despacho: false },
  });
});

test("degrada valores fuera de catálogo en vez de romper", () => {
  const { campos, avisos } = camposDesdePerfil({ role: "jefe", tenantId: "MX" });
  expect(campos.role).toBe("operativo");
  expect(campos.tenant_id).toBe(null);
  expect(avisos).toHaveLength(2);
  expect(camposDesdePerfil({ role: "operador" }).campos.role).toBe("operativo");
});

test("perfil borrado = inactivo sin permisos", () => {
  expect(camposDesdePerfil(null).campos).toEqual({ active: false, permisos: {} });
});

test("solo es relevante lo que se copia", () => {
  const base = { role: "operativo", permisos: { a: true, b: false }, fotoUrl: "1" };
  expect(cambioRelevante(base, { ...base, fotoUrl: "2" })).toBe(false);
  expect(cambioRelevante(base, { ...base, permisos: { b: false, a: true } })).toBe(false);
  expect(cambioRelevante(base, { ...base, permisos: { a: true, b: true } })).toBe(true);
  expect(cambioRelevante(base, { ...base, active: false })).toBe(true);
  expect(cambioRelevante(null, base)).toBe(true);
});

import { filaEquipo } from "./perfilSupabaseCore";

test("equipo: scope completo obligatorio; Inactivo = no activo", () => {
  expect(filaEquipo("x", { equipo: "Montacargas" })).toBe(null);
  const f = filaEquipo("abc", {
    tenantId: "CR", company: "OLO", bodegaId: "CR-OLO-CLIRO",
    codigo: "MC-01", equipo: "Montacargas", estado: "Inactivo", fallaActiva: true,
  });
  expect(f).toMatchObject({ id: "abc", codigo: "MC-01", nombre: "Montacargas", activo: false, falla_activa: true });
});
