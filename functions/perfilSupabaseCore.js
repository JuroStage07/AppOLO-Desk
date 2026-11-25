/**
 * Espejo de `profiles/{uid}` (Firestore) en `public.app_perfiles` (Supabase).
 *
 * Firestore sigue siendo la fuente: ahí escriben Desk, la app móvil y la matriz
 * de permisos (permRolesProfileSync materializa `permisos`). Supabase necesita
 * una copia al día porque de `app_perfiles` salen el scope del JWT
 * (dd_custom_access_token_hook) y los permisos que revisan las políticas RLS
 * (`app_puede`).
 *
 * Solo se ACTUALIZAN filas existentes (por firebase_uid). La fila nueva la crea
 * `asegurarSesionSupabase` en el primer inicio de sesión, porque su `id` es el
 * usuario de Supabase Auth. El email tampoco se toca: identifica a ese usuario
 * de Supabase Auth.
 *
 * Módulo puro (sin red) para poder probarlo.
 */

"use strict";

/** Mismo CHECK que app_perfiles_role_chk. */
const ROLES_VALIDOS = ["operativo", "administrativo", "dev"];
/** Mismo CHECK que app_perfiles_tenant_chk. */
const TENANTS_VALIDOS = ["CR", "VNZ"];
/** Rol heredado equivalente a "operativo" (~80 perfiles). */
const ROLES_ALIAS = { operador: "operativo" };

function texto(v) {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Solo claves con valor booleano (así lo guarda normalizePermissionMap). */
function permisosLimpios(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return {};
  const out = {};
  for (const [k, v] of Object.entries(p)) if (typeof v === "boolean") out[k] = v;
  return out;
}

/**
 * Campos de app_perfiles que se copian desde el perfil de Firestore.
 * Un perfil borrado (null) queda inactivo y sin permisos.
 *
 * @param {object|null} profile
 * @returns {{campos: object, avisos: string[]}}
 */
function camposDesdePerfil(profile) {
  const avisos = [];
  if (!profile) return { campos: { active: false, permisos: {} }, avisos };

  const p = profile;
  let role = "operativo";
  if (ROLES_VALIDOS.includes(p.role)) role = p.role;
  else if (ROLES_ALIAS[p.role]) role = ROLES_ALIAS[p.role];
  else if (p.role) avisos.push(`rol desconocido "${p.role}" -> operativo`);

  let tenantId = null;
  if (TENANTS_VALIDOS.includes(p.tenantId)) tenantId = p.tenantId;
  else if (p.tenantId) avisos.push(`tenant desconocido "${p.tenantId}" -> null`);

  return {
    campos: {
      username: texto(p.username),
      display_name: texto(p.displayName),
      numero_ficha: texto(p.numeroFicha),
      role,
      active: p.active !== false,
      permisos: permisosLimpios(p.permisos),
      tenant_id: tenantId,
      company: texto(p.company),
      bodega_id: texto(p.bodegaId),
      bodega_nombre: texto(p.bodegaNombre),
      bodega_ids: Array.isArray(p.bodegaIds) ? p.bodegaIds.filter(Boolean) : [],
    },
    avisos,
  };
}

function iguales(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function ordenado(obj) {
  return Object.fromEntries(Object.entries(obj || {}).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * ¿Cambió algo que importe a Supabase entre dos versiones del perfil?
 * Evita escribir en Supabase por cambios que no se copian (fotos, tokens…).
 */
function cambioRelevante(before, after) {
  const a = camposDesdePerfil(before).campos;
  const b = camposDesdePerfil(after).campos;
  return !iguales({ ...a, permisos: ordenado(a.permisos) }, { ...b, permisos: ordenado(b.permisos) });
}

module.exports = { camposDesdePerfil, cambioRelevante, ROLES_VALIDOS, TENANTS_VALIDOS };

/**
 * Fila de `mant_equipos` desde `equipos/{id}` (Firestore). null si el equipo
 * no tiene scope completo (no se puede ubicar en una bodega).
 */
function filaEquipo(id, e) {
  if (!e) return null;
  const tenant = texto(e.tenantId);
  const company = texto(e.company);
  const bodega = texto(e.bodegaId);
  if (!tenant || !company || !bodega) return null;
  const estado = texto(e.estado) || "Activo";
  return {
    id,
    tenant_id: tenant,
    company,
    bodega_id: bodega,
    codigo: texto(e.codigo),
    nombre: texto(e.equipo),
    familia: texto(e.familia),
    marca: texto(e.marca),
    propiedad: texto(e.propiedad),
    responsable: texto(e.responsable),
    estado,
    falla_activa: e.fallaActiva === true,
    activo: estado !== "Inactivo",
    sincronizado_at: new Date().toISOString(),
  };
}

module.exports.filaEquipo = filaEquipo;
