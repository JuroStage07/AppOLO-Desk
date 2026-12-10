import React from "react";
import { AirVent, Cctv, DoorOpen, Droplets, FireExtinguisher, Gauge, Wrench, Zap } from "lucide-react";
import ApiladorPng from "../../../assets/equipos/apilador_icon.png";
import CarretillaPng from "../../../assets/equipos/carretilla_icon.png";
import MontacargasPng from "../../../assets/equipos/montacargas_icon.png";
import { ACCENT } from "../../../styles/theme";
import { familiaNorm } from "./equipoFamilia";

const PNG = [
  ["apilador", ApiladorPng],
  ["montacargas", MontacargasPng],
  ["carretilla", CarretillaPng],
];

const ICONOS = [
  [["aire", "a/c", "clima", "hvac"], AirVent],
  [["extintor"], FireExtinguisher],
  [["planta", "electric", "generador", "ups", "tablero"], Zap],
  [["compresor"], Gauge],
  [["bomba", "agua", "tanque"], Droplets],
  [["porton", "puerta", "cortina"], DoorOpen],
  [["camara", "cctv"], Cctv],
];

/**
 * Ícono de la familia del equipo: imagen para los equipos de operación y un
 * ícono de línea para el resto (aire acondicionado, extintor, planta…).
 */
export default function EquipoIcono({ familia, imgStyle, size = 34 }) {
  const f = familiaNorm(familia);
  const png = PNG.find(([k]) => f.includes(k));
  if (png) return <img src={png[1]} alt="" style={imgStyle} />;
  const Icono = (ICONOS.find(([ks]) => ks.some((k) => f.includes(k))) || [null, Wrench])[1];
  return <Icono size={size} strokeWidth={1.8} color={ACCENT} aria-hidden />;
}
