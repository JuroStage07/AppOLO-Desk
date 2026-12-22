// Cola sin conexión de Mantenimiento preventivo.
//
// En planta muchas veces no hay internet. Sin esto, tomar la foto de una línea
// del checklist (o de cierre de OT) fallaba al subirla y el técnico no podía
// seguir. Ahora la foto (ya comprimida) y la respuesta se guardan en IndexedDB
// del navegador y se envían en orden cuando vuelve la conexión: al recuperar
// red, cada 30 s y al abrir Desk (ColaMantenimientoSync, montado en App.jsx).
//
// Reintentar es seguro: la ruta de la foto se fija al tomarla (si ya se subió,
// el "ya existe" cuenta como hecho) y mant_responder_item rechaza crear una
// segunda OT para la misma línea ("ya tiene una OT" = ya aplicado).

import { comprimirImagen, responderItem, cambiarEstadoOt, cronometroOt, subirFotoEnRuta, rutaFoto } from "./preventivoApi";
import { supabaseDespachoDev } from "../supabaseDespachoDev";

const DB_NAME = "appolo_mant_offline";
const STORE = "cola";
const EVENTO = "mant-cola-cambio";

function abrir() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(modo, fn) {
  const db = await abrir();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, modo);
      const store = t.objectStore(STORE);
      let out;
      Promise.resolve(fn(store)).then((v) => (out = v));
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

const pedir = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

function avisar() {
  window.dispatchEvent(new Event(EVENTO));
}

/** Todas las entradas en orden de creación. */
export async function listarCola() {
  const rows = await tx("readonly", (s) => pedir(s.getAll()));
  return (rows || []).sort((a, b) => a.creado - b.creado);
}

async function guardar(entrada) {
  await tx("readwrite", (s) => pedir(s.put(entrada)));
  avisar();
}

async function quitar(id) {
  await tx("readwrite", (s) => pedir(s.delete(id)));
  avisar();
}

/** Escucha cambios de la cola (devuelve la función para dejar de escuchar). */
export function alCambiarCola(fn) {
  window.addEventListener(EVENTO, fn);
  return () => window.removeEventListener(EVENTO, fn);
}

/** ¿El error es de red (sin internet), no del servidor? */
export function esErrorDeRed(e) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const m = String(e?.message || e || "");
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|err_internet|err_network|timeout|tiempo de espera/i.test(m);
}

/** Comprime la foto y le fija su ruta definitiva en Storage (no necesita red). */
export async function prepararFoto(scope, carpeta, id, file) {
  const at = new Date().toISOString(); // hora en que se tomó
  const blob = await comprimirImagen(file);
  return { ruta: rutaFoto(scope, carpeta, id), blob, at };
}

/**
 * Encola una acción. `tipo`: "responder" (línea de checklist), "ot_estado" u
 * "ot_crono" (pausar / reanudar). `foto`: { ruta, blob } opcional; la ruta va
 * en payload.fotoPath. `payload.at` (hora real de la acción) se fija aquí si no
 * viene, para que la base registre cuándo se hizo y no cuándo se envió.
 */
export async function encolar({ tipo, payload, foto = null, etiqueta = "", ejecucionId = null }) {
  const usuarioId = await usuarioActual();
  if (!usuarioId) throw new Error("No hay sesión de Supabase en este dispositivo.");
  const entrada = {
    usuarioId,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    creado: Date.now(),
    tipo,
    payload: { at: new Date().toISOString(), ...payload, ...(foto ? { fotoPath: foto.ruta } : {}) },
    foto: foto ? { ruta: foto.ruta, blob: foto.blob, subida: false } : null,
    etiqueta,
    ejecucionId,
    intentos: 0,
    error: "",
  };
  await guardar(entrada);
  return entrada;
}

/** Respuestas encoladas de un checklist, por línea (la última gana). */
export async function pendientesDeEjecucion(ejecucionId) {
  const out = {};
  const yo = await usuarioActual();
  for (const e of await listarCola()) {
    if (e.tipo === "responder" && e.ejecucionId === ejecucionId && e.usuarioId === yo) out[e.payload.itemId] = e;
  }
  return out;
}

/** Usuario de la sesión de Supabase guardada (se lee del dispositivo, sin red). */
async function usuarioActual() {
  try {
    const { data } = await supabaseDespachoDev.auth.getSession();
    return data?.session?.user?.id || null;
  } catch {
    return null;
  }
}

const YA_APLICADO = /ya tiene una OT/i;

let corriendo = null;

/**
 * Envía la cola en orden. Se detiene al primer error de red (sigue sin
 * internet). Un error del servidor (ej. el checklist ya se cerró) saca la
 * entrada y se informa con `onRechazo`, para no trabar las demás.
 */
export function procesarCola({ onEnviado, onRechazo } = {}) {
  if (corriendo) return corriendo;
  corriendo = (async () => {
    let enviados = 0;
    try {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return 0;
      // Cada quien envía solo lo suyo (otra persona puede usar el mismo equipo).
      const yo = await usuarioActual();
      if (!yo) return 0;
      for (const e of (await listarCola()).filter((x) => x.usuarioId === yo)) {
        try {
          if (e.foto && !e.foto.subida) {
            await subirFotoEnRuta(e.foto.ruta, e.foto.blob);
            e.foto.subida = true;
            await guardar(e);
          }
          if (e.tipo === "responder") await responderItem(e.payload);
          else if (e.tipo === "ot_estado") await cambiarEstadoOt(e.payload);
          else if (e.tipo === "ot_crono") await cronometroOt(e.payload);
          await quitar(e.id);
          enviados += 1;
          onEnviado?.(e);
        } catch (err) {
          if (esErrorDeRed(err)) break;
          if (YA_APLICADO.test(String(err?.message || ""))) {
            await quitar(e.id);
            enviados += 1;
            continue;
          }
          await quitar(e.id);
          onRechazo?.(e, err);
        }
      }
    } finally {
      corriendo = null;
    }
    return enviados;
  })();
  return corriendo;
}
