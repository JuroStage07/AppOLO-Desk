import { useEffect } from "react";
import { useToast } from "./ui";
import { useSupabaseAuth } from "../contexts/SupabaseAuthContext";
import { alCambiarCola, listarCola, procesarCola } from "../services/mantenimiento/colaOffline";

/**
 * Envía la cola sin conexión de Mantenimiento preventivo (fotos y respuestas
 * de checklist, cambios de OT) cuando hay internet y sesión propia de
 * Supabase: al volver la red, al abrir Desk y cada 30 s mientras haya cola.
 * No dibuja nada; los avisos van por toast.
 */
export default function ColaMantenimientoSync() {
  const toast = useToast();
  const { hasSession, sesionPropia } = useSupabaseAuth();
  const lista = Boolean(hasSession && sesionPropia);

  useEffect(() => {
    if (!lista || typeof indexedDB === "undefined") return undefined;
    let vivo = true;

    const correr = async () => {
      if (!navigator.onLine) return;
      const hay = (await listarCola().catch(() => [])).length;
      if (!hay || !vivo) return;
      // procesarCola solo envía lo del usuario de la sesión actual.
      const enviados = await procesarCola({
        onRechazo: (e, err) =>
          toast.error(`No se pudo enviar «${e.etiqueta || "respuesta guardada"}»: ${err?.message || err}`),
      }).catch(() => 0);
      if (vivo && enviados > 0) {
        toast.success(
          enviados === 1
            ? "Se envió 1 respuesta de mantenimiento guardada sin internet."
            : `Se enviaron ${enviados} respuestas de mantenimiento guardadas sin internet.`
        );
      }
    };

    correr();
    const t = setInterval(correr, 30000);
    window.addEventListener("online", correr);
    // Algo nuevo en la cola: probar enseguida por si la red ya volvió.
    const quitar = alCambiarCola(() => setTimeout(correr, 1500));
    return () => {
      vivo = false;
      clearInterval(t);
      window.removeEventListener("online", correr);
      quitar();
    };
  }, [lista, toast]);

  return null;
}
