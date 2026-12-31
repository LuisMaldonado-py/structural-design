// Menú «Archivo» del diseñador de columnas: el mismo de placas, en las columnas del modelo y en las secciones dibujadas.
import { modoBackend } from "../../api/backend";
import {
  abrirSeccionColumnaArchivo, abrirSeccionColumnaNueva, cargarSeccionesColumnaEjemplo, enviarColumnaSap, guardarSeccionColumna, quitarSeccionColumna,
} from "../../lib/archivoSeccionColumna";
import { esDelModelo } from "../../lib/seccionColumna";
import { useSeccionColumnaStore } from "../../store/useSeccionColumnaStore";
import type { ItemMenu } from "../ui/MenuDesplegable";

export function menuArchivoColumna(): { titulo: string; items: ItemMenu[] } {
  const st = useSeccionColumnaStore.getState();
  return {
    titulo: "Archivo", items: [
      { etiqueta: "Nueva sección", accion: abrirSeccionColumnaNueva }, { etiqueta: "Abrir…", accion: () => void abrirSeccionColumnaArchivo() },
      { etiqueta: "Guardar", accion: () => void guardarSeccionColumna() }, { etiqueta: "Secciones de ejemplo", accion: () => void cargarSeccionesColumnaEjemplo() },
      ...(st.activa && !esDelModelo(st.activa) ? [{ etiqueta: "Quitar sección", accion: quitarSeccionColumna } as ItemMenu] : []),
      { tipo: "separador" },
      { etiqueta: "Enviar a SAP2000", accion: () => void enviarColumnaSap(), deshabilitado: modoBackend() !== "electron" || st.ocupado },
    ],
  };
}
