// Apertura de la sesión de Supabase del usuario que ya entró con Firebase.
//
// Es el mismo puente que usa la app móvil (src/services/sesionSupabase.js del
// repo OLOso): la callable `asegurarSesionSupabase` valida el token de Firebase,
// asegura el usuario en Supabase Auth y su fila en `app_perfiles`, y devuelve
// un token de un solo uso que acá se canjea por una sesión con `verifyOtp`.
//
// Así cada usuario lee Supabase con SU scope (tenant/company/bodega en los
// claims del JWT) sin una segunda contraseña.

import { httpsCallable } from "firebase/functions";

import { functions } from "../firebase";
import { supabaseDespachoDev } from "./supabaseDespachoDev";

/**
 * @returns {Promise<{ok: boolean, error?: string, scopeCompleto?: boolean}>}
 */
export async function abrirSesionSupabaseDelUsuario() {
  if (!supabaseDespachoDev) {
    return { ok: false, error: "Supabase no está configurado." };
  }

  try {
    const fn = httpsCallable(functions, "asegurarSesionSupabase");
    const res = await fn({});
    const { tokenHash, scopeCompleto } = res?.data || {};

    if (!tokenHash) {
      return { ok: false, error: "El servidor no devolvió una sesión válida." };
    }

    // `verifyOtp` con `token_hash` solo: mandar también el email lo rechaza.
    const { error } = await supabaseDespachoDev.auth.verifyOtp({
      token_hash: tokenHash,
      type: "magiclink",
    });
    if (error) {
      return { ok: false, error: error.message || "No se pudo abrir la sesión de Supabase." };
    }

    return { ok: true, scopeCompleto: scopeCompleto !== false };
  } catch (e) {
    return { ok: false, error: e?.message || "No se pudo abrir la sesión de Supabase." };
  }
}
