import React, { useEffect, useState } from "react";
import { PenLine } from "lucide-react";
import { Field, PrimaryButton, SecondaryButton, Sheet, useToast, theme } from "../../../components/ui";
import { cant, firmarEntrega } from "../../../services/suministros/suministrosApi";
import SignaturePad from "../Boletas/SignaturePad";

/**
 * Firma de recibido de una entrega. Si firma el mismo solicitante (desde su
 * sesión) no hace falta el nombre; si se firma en el dispositivo de
 * inventario, se escribe el nombre de quien recibe. Al firmar se rebaja.
 */
export default function FirmaEntregaSheet({ open, entrega, propia, scope, onClose, onSigned }) {
  const toast = useToast();
  const [firma, setFirma] = useState(null);
  const [nombre, setNombre] = useState("");
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFirma(null);
    setNombre(propia ? "" : entrega?.solicitante || "");
  }, [open, entrega, propia]);

  async function firmar() {
    if (!firma) return toast.info("Falta la firma.");
    if (!propia && nombre.trim().length < 3) return toast.info("Escribí el nombre de quien recibe.");
    setGuardando(true);
    try {
      const r = await firmarEntrega({ scope, entregaId: entrega.id, blob: firma, recibeNombre: propia ? null : nombre.trim() });
      toast.success(r?.orden_cerrada ? "Entrega firmada. La orden quedó completa y se generó el reporte para requisición." : "Entrega firmada.");
      onSigned?.();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(false);
    }
  }

  if (!entrega) return null;
  return (
    <Sheet open={open} onClose={onClose} title={`Firma de recibido · ${entrega.solicitud || ""}`} maxWidth={560}>
      <Sheet.Body>
        <div style={s.lista}>
          {(entrega.lineas || []).map((l, i) => (
            <div key={i} style={s.fila}><span>{l.nombre}</span><b>{cant(l.cantidad)} {l.unidad}</b></div>
          ))}
        </div>
        {!propia ? (
          <Field label="Nombre de quien recibe" required>
            <Field.Input value={nombre} onChange={(e) => setNombre(e.target.value)} />
          </Field>
        ) : null}
        <div style={s.meta}>Al firmar confirmás que recibiste lo de arriba. Se rebaja del inventario y entra al reporte para requisición.</div>
        <SignaturePad onChange={setFirma} disabled={guardando} />
      </Sheet.Body>
      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        <SecondaryButton onClick={onClose} disabled={guardando}>Cancelar</SecondaryButton>
        <PrimaryButton icon={PenLine} loading={guardando} disabled={!firma} onClick={firmar}>Firmar recibido</PrimaryButton>
      </Sheet.Actions>
    </Sheet>
  );
}

const s = {
  lista: { display: "grid", border: `1px solid ${theme.BORDER}`, borderRadius: theme.RADIUS_MD, overflow: "hidden" },
  fila: { display: "flex", justifyContent: "space-between", gap: 10, padding: "8px 12px", borderBottom: `1px solid ${theme.BORDER}`, color: theme.TEXT },
  meta: { color: theme.SLATE, fontSize: theme.FS_SM, fontWeight: 600 },
};
