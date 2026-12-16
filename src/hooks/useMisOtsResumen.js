import { useContext, useEffect, useSyncExternalStore } from "react";
import { AuthCtx } from "../auth/AuthProvider";
import { auth } from "../firebase";
import { isEpaRestrictedUser } from "../config/epaOnlyUids";
import { escucharMisOts } from "../services/otSeguimiento";
import { porCalificar } from "../utils/otSeguimientoCore";

/**
 * Resumen en vivo de las OTs que creó el usuario: cuántas están abiertas y
 * cuántas esperan su calificación. Lo usan el botón «Mis OTs», el menú lateral
 * y el aviso del inicio; comparten un único listener de Firestore por usuario.
 */
const VACIO = { listo: false, abiertas: 0, porCalificar: 0, total: 0, primeraPorCalificar: null };

let estado = VACIO;
let uidActual = null;
let cortar = null;
let usuarios = 0;
const oyentes = new Set();

function publicar(next) {
  estado = next;
  oyentes.forEach((fn) => fn());
}

function conectar(uid) {
  if (uid === uidActual) return;
  cortar?.();
  cortar = null;
  uidActual = uid;
  publicar(VACIO);
  if (!uid) return;
  cortar = escucharMisOts(
    uid,
    (ots) => {
      const pendientes = ots.filter(porCalificar);
      publicar({
        listo: true,
        abiertas: ots.filter((o) => o.estado !== "Finalizada").length,
        porCalificar: pendientes.length,
        total: ots.length,
        primeraPorCalificar: pendientes[0]?.id || null,
      });
    },
    () => publicar({ ...VACIO, listo: true })
  );
}

function suscribir(fn) {
  oyentes.add(fn);
  usuarios += 1;
  return () => {
    oyentes.delete(fn);
    usuarios -= 1;
    if (usuarios === 0) {
      cortar?.();
      cortar = null;
      uidActual = null;
      estado = VACIO;
    }
  };
}

export default function useMisOtsResumen() {
  const { user: ctxUser, profile, epaAdmin } = useContext(AuthCtx) || {};
  const user = ctxUser ?? auth.currentUser;
  const habilitado = !!user?.uid && !isEpaRestrictedUser({ epaAdmin, profile, user });
  const uid = habilitado ? user.uid : null;

  const resumen = useSyncExternalStore(suscribir, () => estado);
  useEffect(() => {
    conectar(uid);
  }, [uid]);

  return { ...resumen, habilitado };
}
