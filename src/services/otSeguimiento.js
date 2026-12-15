/**
 * Seguimiento de OTs para el solicitante y calificación del trabajo.
 *
 * - `escucharMisOts`: OTs creadas por el usuario (Firestore `solicitudesOT`,
 *   createdBy == uid). Las reglas dejan leerlas sin permisos de OTs.
 * - `calificarOt`: 1–5 estrellas + comentario, una sola vez y con la OT
 *   finalizada (lo exigen las reglas).
 * - `listarOtsFinalizadasEntre`: base del reporte mensual de calidad.
 *
 * El historial de estados (`estadoHistorial`) y `finalizadaAt` los escribe la
 * función `otSeguimientoSolicitante`.
 */
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { auth, db } from "../firebase";
import { COMENTARIO_MAX, aFecha, normalizarOt } from "../utils/otSeguimientoCore";

export { OT_ESTADOS, COMENTARIO_MAX, aFecha, normalizarOt } from "../utils/otSeguimientoCore";

/** Suscripción a las OTs creadas por `uid`, más recientes primero. */
export function escucharMisOts(uid, onData, onError) {
  if (!uid) {
    onData([]);
    return () => {};
  }
  const q = query(collection(db, "solicitudesOT"), where("createdBy", "==", uid));
  return onSnapshot(
    q,
    (snap) => {
      const filas = snap.docs
        .map((d) => normalizarOt(d.id, d.data()))
        .sort((a, b) => (b.creadaAt?.getTime() || 0) - (a.creadaAt?.getTime() || 0));
      onData(filas);
    },
    (err) => onError?.(err)
  );
}

/** Subtareas de una OT (lectura; el solicitante también puede verlas). */
export async function listarSubtareas(otId) {
  const snap = await getDocs(collection(db, "solicitudesOT", otId, "subtareas"));
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (aFecha(a.createdAt)?.getTime() || 0) - (aFecha(b.createdAt)?.getTime() || 0));
}

export async function calificarOt(otId, { estrellas, comentario, nombre }) {
  const n = Math.round(Number(estrellas));
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new Error("Elegí de 1 a 5 estrellas.");
  const texto = String(comentario || "").trim().slice(0, COMENTARIO_MAX);
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("Tu sesión expiró. Volvé a entrar.");
  await updateDoc(doc(db, "solicitudesOT", otId), {
    calificacion: {
      estrellas: n,
      comentario: texto,
      at: serverTimestamp(),
      uid,
      nombre: String(nombre || "").trim().slice(0, 120),
    },
    updatedAt: serverTimestamp(),
  });
}

/** OTs finalizadas en [desde, hasta) según `finalizadaAt` (base del reporte). */
export async function listarOtsFinalizadasEntre(desde, hasta) {
  const q = query(
    collection(db, "solicitudesOT"),
    where("finalizadaAt", ">=", Timestamp.fromDate(desde)),
    where("finalizadaAt", "<", Timestamp.fromDate(hasta))
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ ...normalizarOt(d.id, d.data()), raw: d.data() }));
}

/** Una OT por id (para abrir la calificación desde un aviso). */
export async function obtenerOt(otId) {
  const snap = await getDoc(doc(db, "solicitudesOT", otId));
  return snap.exists() ? normalizarOt(snap.id, snap.data()) : null;
}
