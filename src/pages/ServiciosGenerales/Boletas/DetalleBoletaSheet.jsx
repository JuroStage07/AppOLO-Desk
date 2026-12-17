import React, { useContext, useEffect, useState } from "react";
import useCan from "../../../hooks/useCan";
import { AuthCtx } from "../../../auth/AuthProvider";
import { QrCode, ShieldCheck, XOctagon, UserCog, Truck, Search, Image as ImageIcon } from "lucide-react";
import {
  Sheet,
  Field,
  PrimaryButton,
  SecondaryButton,
  StatusPill,
  useToast,
  theme,
} from "../../../components/ui";
import {
  ESTADOS_BOLETA,
  ESTADO_BOLETA_LABELS,
  ESTADO_BOLETA_TONE,
  TIPO_VEHICULO_LABELS,
  MOTIVO_RECHAZO_MIN,
} from "../../../services/despachoDev/constants";
import {
  rechazarBoleta,
  cambiarChoferBoleta,
  corregirTransporteDespacho,
  getSignedUrl,
} from "../../../services/despachoDev/boletasDev";
import { buscarChoferPorCedula } from "../../../services/despachoDev/choferesDev";

function Dato({ label, value }) {
  return (
    <div style={styles.dato}>
      <span style={styles.datoLabel}>{label}</span>
      <span style={styles.datoValue}>{value || "—"}</span>
    </div>
  );
}

/**
 * Detalle de una boleta. Muestra el snapshot y, según el estado, permite
 * validar (checklist+firma), rechazar (motivo), cambiar el chofer (permiso
 * `boletasCambiarChofer`: anula la boleta y devuelve el despacho a «chofer
 * pendiente»), corregir chofer y placas en un paso (permiso
 * `despachoCorregirTransporte`: anula y emite la boleta nueva) o ver el QR. La firma y la foto
 * de cédula se leen con signed URLs del bucket privado.
 */
export default function DetalleBoletaSheet({
  open,
  onClose,
  boleta,
  puedeValidar = false,
  onValidar,
  onQR,
  onChanged,
}) {
  const toast = useToast();
  const can = useCan();
  const { user, profile } = useContext(AuthCtx) || {};
  // Acción en curso que pide motivo: null | "rechazar" | "cambiarChofer" | "corregir".
  const [accion, setAccion] = useState(null);
  const motivoOpen = accion !== null;
  const [motivo, setMotivo] = useState("");
  const [saving, setSaving] = useState(false);
  const [firmaUrl, setFirmaUrl] = useState("");
  const [cedulaUrl, setCedulaUrl] = useState("");

  const snapshot = boleta?.snapshot || {};
  const chofer = snapshot.chofer || {};
  const despacho = snapshot.despacho || {};
  const manual = snapshot.manual || {};
  const esPendiente = boleta?.estado === ESTADOS_BOLETA.PENDIENTE;
  const puedeCambiarChofer =
    esPendiente && Boolean(boleta?.despacho_id) && can("boletasCambiarChofer");
  const puedeCorregir =
    esPendiente && Boolean(boleta?.despacho_id) && can("despachoCorregirTransporte");

  // «Corregir chofer y placa»: se busca el chofer correcto por cédula en el
  // catálogo y se ajustan las placas.
  const [cedulaBusqueda, setCedulaBusqueda] = useState("");
  const [choferNuevo, setChoferNuevo] = useState(null);
  const [buscando, setBuscando] = useState(false);
  const [placaNueva, setPlacaNueva] = useState("");
  const [placaContNueva, setPlacaContNueva] = useState("");

  useEffect(() => {
    let alive = true;
    setFirmaUrl("");
    setCedulaUrl("");
    setAccion(null);
    setMotivo("");
    setCedulaBusqueda("");
    setChoferNuevo(null);
    if (!open || !boleta) return undefined;

    (async () => {
      try {
        if (boleta.firma_path) {
          const u = await getSignedUrl(boleta.firma_path);
          if (alive) setFirmaUrl(u || "");
        }
        const cedulaPath = chofer.cedulaFotoPath;
        if (cedulaPath) {
          const u = await getSignedUrl(cedulaPath);
          if (alive) setCedulaUrl(u || "");
        }
      } catch {
        /* signed url no crítica */
      }
    })();

    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, boleta?.id]);

  async function handleRechazar() {
    if (!can("boletasRechazar")) {
      toast.warning("No tenés permiso: Boletas · Rechazar boleta.");
      return;
    }
    if (motivo.trim().length < MOTIVO_RECHAZO_MIN) {
      toast.info(`El motivo debe tener al menos ${MOTIVO_RECHAZO_MIN} caracteres.`);
      return;
    }
    setSaving(true);
    try {
      await rechazarBoleta({ boletaId: boleta.id, motivo });
      toast.success(`Boleta ${boleta.numero_formateado} rechazada.`);
      setMotivo("");
      setAccion(null);
      onChanged?.();
    } catch (e) {
      toast.error(e?.message || "No se pudo rechazar la boleta.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCambiarChofer() {
    if (!can("boletasCambiarChofer")) {
      toast.warning("No tenés permiso: Boletas · Cambiar chofer.");
      return;
    }
    if (motivo.trim().length < MOTIVO_RECHAZO_MIN) {
      toast.info(`El motivo debe tener al menos ${MOTIVO_RECHAZO_MIN} caracteres.`);
      return;
    }
    setSaving(true);
    try {
      const r = await cambiarChoferBoleta({
        boletaId: boleta.id,
        motivo,
        actor: {
          uid: user?.uid || null,
          email: user?.email || profile?.email || null,
          nombre: profile?.displayName || profile?.nombre || null,
        },
      });
      toast.success(
        `Boleta ${boleta.numero_formateado} anulada. El despacho ${r?.referencia || ""} quedó en «chofer pendiente»: asignale el chofer correcto.`
      );
      setMotivo("");
      setAccion(null);
      onChanged?.();
    } catch (e) {
      toast.error(e?.message || "No se pudo cambiar el chofer.");
    } finally {
      setSaving(false);
    }
  }

  function abrirCorregir() {
    setCedulaBusqueda("");
    setChoferNuevo(null);
    setPlacaNueva(boleta?.placa_camion || "");
    setPlacaContNueva(boleta?.placa_contenedor || "");
    setMotivo("");
    setAccion("corregir");
  }

  async function handleBuscarChofer(e) {
    e?.preventDefault?.();
    const ced = cedulaBusqueda.trim();
    if (!ced) {
      toast.info("Escribí la cédula del chofer que se lleva el camión.");
      return;
    }
    setBuscando(true);
    try {
      const c = await buscarChoferPorCedula(ced);
      if (!c) {
        setChoferNuevo(null);
        toast.warning("No hay un chofer con esa cédula en esta bodega. Registralo primero en Choferes.");
        return;
      }
      setChoferNuevo(c);
      if (c.placa_camion) setPlacaNueva(c.placa_camion);
    } catch (err) {
      toast.error(err?.message || "No se pudo buscar el chofer.");
    } finally {
      setBuscando(false);
    }
  }

  async function handleCorregir() {
    if (!can("despachoCorregirTransporte")) {
      toast.warning("No tenés permiso: Despacho · Corregir chofer y placa.");
      return;
    }
    if (!choferNuevo?.id) {
      toast.info("Buscá y elegí el chofer por su cédula.");
      return;
    }
    if (!choferNuevo.cedula_foto_path) {
      toast.warning("Ese chofer no tiene la foto de cédula: completala en Choferes antes de asignarlo.");
      return;
    }
    if (!placaNueva.trim()) {
      toast.info("La placa del camión es obligatoria.");
      return;
    }
    if (motivo.trim().length < MOTIVO_RECHAZO_MIN) {
      toast.info(`El motivo debe tener al menos ${MOTIVO_RECHAZO_MIN} caracteres.`);
      return;
    }
    setSaving(true);
    try {
      const r = await corregirTransporteDespacho({
        despachoId: boleta.despacho_id,
        choferId: choferNuevo.id,
        placa: placaNueva,
        placaContenedor: placaContNueva,
        motivo,
        actor: {
          uid: user?.uid || null,
          email: user?.email || profile?.email || null,
          nombre: profile?.displayName || profile?.nombre || null,
        },
      });
      toast.success(
        `Listo: se anuló la boleta ${boleta.numero_formateado} y se emitió la ${r?.boleta || "nueva"} con ${choferNuevo.nombre}.`
      );
      setMotivo("");
      setAccion(null);
      onChanged?.();
      onClose?.();
    } catch (err) {
      toast.error(err?.message || "No se pudo corregir el chofer y la placa.");
    } finally {
      setSaving(false);
    }
  }

  if (!boleta) return null;

  const tipoLabel = TIPO_VEHICULO_LABELS[boleta.tipo_vehiculo] || boleta.tipo_vehiculo || "—";
  const fecha = boleta.created_at
    ? new Date(boleta.created_at).toLocaleString("es-CR")
    : "—";

  return (
    <Sheet open={open} onClose={onClose} title={`Boleta ${boleta.numero_formateado}`} maxWidth={640}>
      <Sheet.Body>
        <div style={styles.headerRow}>
          <StatusPill tone={ESTADO_BOLETA_TONE[boleta.estado] || "neutral"} icon={null}>
            {ESTADO_BOLETA_LABELS[boleta.estado] || boleta.estado}
          </StatusPill>
          <span style={styles.origen}>
            {boleta.origen === "manual" ? "Manual" : "Desde despacho"} · {fecha}
          </span>
        </div>

        <div style={styles.sectionTitle}>Chofer</div>
        <div style={styles.grid}>
          <Dato label="Nombre" value={boleta.chofer_nombre || chofer.nombre} />
          <Dato label="Cédula" value={boleta.chofer_cedula || chofer.cedula} />
          <Dato label="Compañía" value={chofer.compania || despacho.transportista} />
        </div>

        <div style={styles.sectionTitle}>Vehículo</div>
        <div style={styles.grid}>
          <Dato label="Tipo" value={tipoLabel} />
          <Dato label="Placa camión" value={boleta.placa_camion} />
          {boleta.placa_contenedor ? (
            <Dato label="Placa contenedor" value={boleta.placa_contenedor} />
          ) : null}
        </div>

        <div style={styles.sectionTitle}>Carga</div>
        <div style={styles.grid}>
          <Dato label="Estado carga" value={boleta.cargado ? "Cargado" : "Sin carga"} />
          {boleta.cargado ? <Dato label="Destino" value={boleta.destino || manual.destino} /> : null}
          {boleta.cargado ? <Dato label="Marchamo" value={boleta.marchamo} /> : null}
        </div>

        {(cedulaUrl || firmaUrl) && (
          <>
            <div style={styles.sectionTitle}>Adjuntos</div>
            <div style={styles.adjuntos}>
              {cedulaUrl ? (
                <a href={cedulaUrl} target="_blank" rel="noreferrer" style={styles.adjunto}>
                  <ImageIcon size={14} strokeWidth={2.4} /> Foto de cédula
                </a>
              ) : null}
              {firmaUrl ? (
                <a href={firmaUrl} target="_blank" rel="noreferrer" style={styles.adjunto}>
                  <ImageIcon size={14} strokeWidth={2.4} /> Firma
                </a>
              ) : null}
            </div>
          </>
        )}

        {boleta.estado === ESTADOS_BOLETA.RECHAZADO && boleta.rechazo_motivo ? (
          <div style={styles.motivoBox}>
            <strong>Motivo de rechazo:</strong> {boleta.rechazo_motivo}
          </div>
        ) : null}

        {accion === "cambiarChofer" ? (
          <div style={styles.avisoBox}>
            Se <strong>anulará la boleta {boleta.numero_formateado}</strong> y el despacho
            volverá a <strong>«chofer pendiente»</strong> sin chofer. Al asignar el chofer
            correcto se genera una boleta nueva, con otro número.
          </div>
        ) : null}

        {accion === "corregir" ? (
          <>
            <div style={styles.avisoBox}>
              Se <strong>anulará la boleta {boleta.numero_formateado}</strong> y se emitirá una
              nueva, con otro número, con el chofer y las placas correctas. La carga, el DUA y
              el MRP no cambian. El chofer debe presentar la boleta nueva en caseta.
            </div>
            <form onSubmit={handleBuscarChofer} style={styles.buscarRow}>
              <Field label="Cédula del chofer que se lleva el camión" required>
                <Field.Input
                  value={cedulaBusqueda}
                  onChange={(e) => setCedulaBusqueda(e.target.value)}
                  placeholder="Ej.: 112340567"
                  autoFocus
                />
              </Field>
              <SecondaryButton type="submit" icon={Search} loading={buscando}>
                Buscar
              </SecondaryButton>
            </form>
            {choferNuevo ? (
              <div style={styles.grid}>
                <Dato label="Chofer" value={choferNuevo.nombre} />
                <Dato label="Cédula" value={choferNuevo.cedula} />
                <Dato label="Compañía" value={choferNuevo.compania} />
              </div>
            ) : null}
            <div style={styles.grid}>
              <Field label="Placa camión" required>
                <Field.Input
                  value={placaNueva}
                  onChange={(e) => setPlacaNueva(e.target.value.toUpperCase())}
                />
              </Field>
              <Field label="Placa contenedor" hint="Vacío si no lleva contenedor.">
                <Field.Input
                  value={placaContNueva}
                  onChange={(e) => setPlacaContNueva(e.target.value.toUpperCase())}
                />
              </Field>
            </div>
          </>
        ) : null}

        {motivoOpen ? (
          <Field
            label={
              accion === "cambiarChofer"
                ? "Motivo del cambio de chofer"
                : accion === "corregir"
                  ? "Motivo de la corrección"
                  : "Motivo de rechazo"
            }
            required
            hint={`Mínimo ${MOTIVO_RECHAZO_MIN} caracteres.`}
          >
            <Field.Textarea
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder={
                accion === "cambiarChofer" || accion === "corregir"
                  ? "Ej.: el chofer cambió, sale con otro chofer…"
                  : "Detallá el motivo del rechazo…"
              }
            />
          </Field>
        ) : null}
      </Sheet.Body>

      <Sheet.Actions style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
        <SecondaryButton icon={QrCode} onClick={() => onQR?.(boleta)}>
          Ver QR
        </SecondaryButton>

        {esPendiente && !motivoOpen && puedeValidar ? (
          <PrimaryButton icon={ShieldCheck} onClick={() => onValidar?.(boleta)}>
            Validar
          </PrimaryButton>
        ) : null}

        {esPendiente && !motivoOpen && can("boletasRechazar") ? (
          <SecondaryButton
            icon={XOctagon}
            onClick={() => setAccion("rechazar")}
            style={{ color: theme.DANGER }}
          >
            Rechazar
          </SecondaryButton>
        ) : null}

        {!motivoOpen && puedeCorregir ? (
          <SecondaryButton icon={Truck} onClick={abrirCorregir}>
            Corregir chofer y placa
          </SecondaryButton>
        ) : null}

        {!motivoOpen && puedeCambiarChofer ? (
          <SecondaryButton icon={UserCog} onClick={() => setAccion("cambiarChofer")}>
            Cambiar chofer
          </SecondaryButton>
        ) : null}

        {esPendiente && motivoOpen ? (
          <>
            <SecondaryButton
              onClick={() => {
                setAccion(null);
                setMotivo("");
              }}
              disabled={saving}
            >
              Volver
            </SecondaryButton>
            {accion === "corregir" ? (
              <PrimaryButton icon={Truck} onClick={handleCorregir} loading={saving}>
                Guardar y emitir boleta nueva
              </PrimaryButton>
            ) : (
              <PrimaryButton
                icon={accion === "cambiarChofer" ? UserCog : XOctagon}
                onClick={accion === "cambiarChofer" ? handleCambiarChofer : handleRechazar}
                loading={saving}
                style={{ background: theme.DANGER, borderColor: theme.DANGER }}
              >
                {accion === "cambiarChofer" ? "Anular y cambiar chofer" : "Confirmar rechazo"}
              </PrimaryButton>
            )}
          </>
        ) : null}

        {!esPendiente ? (
          <SecondaryButton onClick={onClose}>Cerrar</SecondaryButton>
        ) : null}
      </Sheet.Actions>
    </Sheet>
  );
}

const styles = {
  headerRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  origen: { color: theme.SLATE, fontWeight: 800, fontSize: theme.FS_SM },
  sectionTitle: {
    color: theme.TEXT,
    fontWeight: 950,
    fontSize: theme.FS_SM,
    textTransform: "uppercase",
    letterSpacing: 0.4,
    marginTop: 4,
    paddingTop: 8,
    borderTop: `1px solid ${theme.BORDER_SOFT}`,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
    gap: 10,
  },
  dato: {
    display: "grid",
    gap: 2,
    padding: "8px 10px",
    borderRadius: theme.RADIUS_SM,
    background: theme.SURFACE_INSET,
  },
  datoLabel: { color: theme.SLATE, fontWeight: 800, fontSize: theme.FS_XS },
  datoValue: { color: theme.TEXT, fontWeight: 900, fontSize: theme.FS_SM },
  adjuntos: { display: "flex", gap: 10, flexWrap: "wrap" },
  buscarRow: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    gap: 10,
    alignItems: "end",
  },
  adjunto: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    padding: "8px 12px",
    borderRadius: 999,
    border: `1px solid ${theme.BORDER}`,
    background: theme.SURFACE,
    color: theme.ACCENT,
    fontWeight: 900,
    fontSize: theme.FS_SM,
    textDecoration: "none",
  },
  avisoBox: {
    color: theme.TEXT,
    background: theme.WARN_BG,
    border: `1px solid ${theme.WARN_BORDER}`,
    borderRadius: theme.RADIUS_MD,
    padding: "8px 12px",
    fontWeight: 700,
    fontSize: theme.FS_SM,
  },
  motivoBox: {
    color: theme.DANGER,
    background: theme.DANGER_BG,
    border: `1px solid ${theme.DANGER_BORDER}`,
    borderRadius: theme.RADIUS_MD,
    padding: "8px 12px",
    fontWeight: 700,
    fontSize: theme.FS_SM,
  },
};
