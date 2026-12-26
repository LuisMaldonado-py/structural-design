// Módulos y opciones del programa. La interfaz y el instalador (scripts/empaquetar.py) leen este archivo;
// después de cambiarlo hay que volver a compilar (npm run build en desktop_app, o Preparar-entorno.bat).
import type { ModoDiseno } from "../types/beamDTO";

/** Qué módulos y opciones están disponibles. */
export const FUNCIONES = {
  placas: true,
  albanileria: true,
  cimentacion: true,
  losas: true,
  escaleras: true,
  /** «Proyecto E.060 (2026)» en Parámetros de diseño (apagado: visible pero sin poder elegirse) */
  proyectoE060: true,
  modelosAuxiliares: true,
} as const;

/** Vigas y columnas siempre; los demás modos según FUNCIONES. */
export const modoDisponible = (m: ModoDiseno): boolean => m === "vigas" || m === "columnas" || FUNCIONES[m];
