// Abrir, guardar y crear secciones de columna dibujadas en la app (sin ETABS), como lib/seccionDibujada.ts en placas: pasa a
// «Diseño: Columnas» y abre la sección en el diseñador. Aparte de los stores para no crear un ciclo entre ellos.
import { backend } from "../api/backend";
import { useBeamStore } from "../store/useBeamStore";
import { useColumnStore } from "../store/useColumnStore";
import { useSeccionColumnaStore } from "../store/useSeccionColumnaStore";
import type { DatosSeccionColumna } from "../types/seccionColumnaDTO";
import { datosDeColumna, esDelModelo, fijosAlDia, hayForma, paraMotor, seccionVacia, seccionesDeEjemplo, sinCargas } from "./seccionColumna";

/** Archivo de una sección (.columna.json): la sección con su acero, sus materiales y sus cargas. */
interface ArchivoSeccion extends DatosSeccionColumna { formato: "seccion-columna"; version: 1 }
const FILTRO = { nombre: "Sección de columna", extensiones: ["json"] };

const abrirVentana = () => {
  const b = useBeamStore.getState();
  if (b.modoDiseno !== "columnas") b.setModoDiseno("columnas");
  useBeamStore.setState((s) => ({ columnaAbierta: true, pestanaIzq: "columna", elementoActivo: null, maximizarColumna: s.maximizarColumna + 1 }));
};

/** Sección nueva y vacía: se elige una forma o se dibuja por puntos. */
export function abrirSeccionColumnaNueva(): void {
  abrirVentana();
  useSeccionColumnaStore.getState().nueva();
}

/** Abre una sección dibujada ya existente (desde la lista de la barra). */
export async function abrirSeccionColumna(id: string): Promise<void> {
  abrirVentana();
  await useSeccionColumnaStore.getState().abrir(id);
}

/** Agrega las secciones de ejemplo que falten y abre la primera. */
export async function cargarSeccionesColumnaEjemplo(): Promise<void> {
  const st = useSeccionColumnaStore.getState(), ejemplos = seccionesDeEjemplo();
  const de = (nombre: string) => Object.entries(useSeccionColumnaStore.getState().datos).find(([k, d]) => !esDelModelo(k) && d.seccion.nombre === nombre)?.[0];
  const ids = ejemplos.map((e) => de(e.seccion.nombre) ?? st.agregar(e, false));
  await abrirSeccionColumna(ids[0]);
  useBeamStore.getState().setMensaje(`${ids.length} secciones de ejemplo en la lista de abajo; sus cargas se cambian en la pestaña Cargas.`);
}

/** La sección abierta o, si se ve una columna del modelo, esa columna con sus barras y sus fuerzas. */
function datosALaVista(): DatosSeccionColumna | undefined {
  const st = useSeccionColumnaStore.getState(), cs = useColumnStore.getState();
  const r = cs.columnaActiva ? cs.disenos[cs.columnaActiva] : undefined;
  if (!st.activa) return r ? datosDeColumna(r) : undefined;
  // Una columna del modelo («P») sale con lo que se ve: ya es una sección suelta
  const { delModelo: _, ...d } = st.datos[st.activa] ?? {};
  return "seccion" in d ? (d as DatosSeccionColumna) : undefined;
}

export async function guardarSeccionColumna(): Promise<void> {
  const d = datosALaVista();
  if (!d) return;
  const archivo: ArchivoSeccion = { formato: "seccion-columna", version: 1, ...d };
  const ruta = await backend.guardarArchivo(`${d.seccion.nombre}.columna.json`.replace(/[\\/:*?"<>|]/g, "_"), JSON.stringify(archivo, null, 1), FILTRO);
  useBeamStore.getState().setMensaje(ruta ? `Sección guardada: ${ruta}` : "Guardado cancelado.");
}

/** Abre una sección guardada: entra a la lista como sección dibujada y queda activa. */
export async function abrirSeccionColumnaArchivo(): Promise<void> {
  const a = await backend.abrirArchivo(FILTRO);
  if (!a) return;
  try {
    const d = JSON.parse(a.contenido) as Partial<ArchivoSeccion>;
    if (d.formato !== "seccion-columna" || !d.seccion || !hayForma({ ...seccionVacia(""), ...d.seccion })) throw new Error("no es una sección de columna guardada por la app");
    const datos: DatosSeccionColumna = {
      seccion: fijosAlDia({ ...seccionVacia("S"), ...d.seccion }), fc: d.fc ?? 210, fy: d.fy ?? 4200, hn: d.hn ?? 2.5,
      cargas: { inf: { ...sinCargas(), ...d.cargas?.inf }, sup: { ...sinCargas(), ...d.cargas?.sup } }, cargasEjemplo: d.cargasEjemplo ?? false,
      s: d.s, escritas: d.escritas, ejesCruzados: d.ejesCruzados,
    };
    abrirVentana();
    useSeccionColumnaStore.getState().agregar(datos);
    useBeamStore.getState().setMensaje(`Sección abierta: ${a.ruta}`);
  } catch (e) {
    useBeamStore.getState().setMensaje(`No se pudo abrir la sección: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Crea la sección en el Section Designer del SAP2000 abierto, para comparar sus diagramas. */
export async function enviarColumnaSap(): Promise<void> {
  const d = datosALaVista(), { setMensaje } = useBeamStore.getState();
  if (!d || !hayForma(d.seccion)) return;
  setMensaje("Creando la sección en SAP2000…");
  try {
    const r = await backend.columnaLibreEnviarSap(paraMotor(d.seccion), { fc: d.fc, fy: d.fy });
    setMensaje(`Sección «${r.seccion}» en SAP2000 (${r.modelo}): ${r.barras} barras${r.fallas ? `, ${r.fallas} no se pudieron crear` : ""}.`);
  } catch (e) {
    setMensaje(`SAP2000: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Quita de la lista la sección abierta. */
export function quitarSeccionColumna(): void {
  const st = useSeccionColumnaStore.getState(), d = st.activa ? st.datos[st.activa] : undefined;
  if (!st.activa || !d || d.delModelo || !window.confirm(`¿Quitar la sección «${d.seccion.nombre}»?`)) return;
  st.eliminar(st.activa);
}
