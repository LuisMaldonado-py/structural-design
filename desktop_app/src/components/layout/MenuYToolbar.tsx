import { usaAlbanileria } from "../../lib/sistemaProyecto";
import { abrirSeccionArchivo, abrirSeccionNueva, cargarSeccionesEjemplo } from "../../lib/seccionDibujada";
import { ChevronDown, ChevronUp, Filter, Redo2, Undo2 } from "lucide-react";
import { IcoAbrir, IcoCuadro, IcoDisenar, IcoGuardar, IcoImportarEtabs, IcoParametros, IcoTablaDiseno } from "../ui/Iconos";
import { useEffect, useRef, useState } from "react";
import { FUNCIONES } from "../../lib/funciones";
import { exportarIFC } from "../../lib/ifc";
import { buscarActualizacion } from "../../api/backend";
import { abrirProyecto, confirmarDescartar, guardarProyecto } from "../../lib/proyecto";
import { lapizRehacible, useBeamStore, VISIBLE_INICIAL } from "../../store/useBeamStore";
import { cuantosFiltros, esPestanaDiseno, PanelFiltro, useTipoVistaActiva } from "../ui/PanelFiltro";
import { abrirMemoriaColumna, useColumnStore } from "../../store/useColumnStore";
import { useSeccionColumnaStore } from "../../store/useSeccionColumnaStore";
import { esDelModelo } from "../../lib/seccionColumna";
import { abrirSeccionColumnaArchivo, abrirSeccionColumnaNueva, cargarSeccionesColumnaEjemplo } from "../../lib/archivoSeccionColumna";
import { useMuroStore } from "../../store/useMuroStore";
import { useCimentacionStore, resultadoVigente } from "../../store/useCimentacionStore";
import { columnasBase } from "../../lib/cimentacion";
import { franjaCritica, nivelPatronLosas, resultadoVigente as losasVigentes, useLosaStore } from "../../store/useLosaStore";
import { resultadoVigente as albanileriaVigente, useAlbanileriaStore } from "../../store/useAlbanileriaStore";
import { resultadoVigente as escalerasVigentes, useEscaleraStore } from "../../store/useEscaleraStore";
import type { ModoDiseno } from "../../types/beamDTO";
import { BarraMenus, BotonHerramienta, Separador, type ItemMenu } from "../ui/MenuDesplegable";

/** Diseña las columnas de un nivel (o de todo el edificio) y lo informa en la barra de estado. */
export async function disenarColumnas(nivel?: string): Promise<void> {
  const b = useBeamStore.getState();
  b.setMensaje(`Diseñando columnas${nivel ? ` de ${nivel}` : " del edificio"}…`);
  try {
    const m = await useColumnStore.getState().disenarTodas(nivel);
    if (m) b.setMensaje(m);                                  // vacío: se abrió otro modelo
  } catch (e) {
    b.setMensaje(`Error: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    useBeamStore.setState({ progreso: null });
  }
}

/** Memoria de cimentación: la de la zapata abierta en su panel o, si no hay, la más crítica (mayor D/C); en la ventana
 *  se elige otra. */
function abrirMemoriaZapata(): void {
  const c = useCimentacionStore.getState(), b = useBeamStore.getState();
  const abierta = b.zapataAbierta && c.zapataActiva && c.resultado?.zapatas[c.zapataActiva] ? c.zapataActiva : null;
  if (!abierta) {
    const calc = c.zapatas.filter((q) => c.resultado?.zapatas[q.id]);
    const critica = calc.reduce<(typeof calc)[number] | null>((m, q) => (!m || c.resultado!.zapatas[q.id].dc > c.resultado!.zapatas[m.id].dc ? q : m), null);
    if (critica) c.setZapataActiva(critica.id);
  }
  b.abrirModal("memoria_zapata");
}

/** Memoria de losas: abre la de la franja activa o, si no hay, la más exigida del nivel; en la ventana se elige otra. */
function abrirMemoriaLosa(): void {
  const b = useBeamStore.getState(), st = useLosaStore.getState();
  const nivel = st.franjaActiva && losasVigentes(st.franjaActiva.nivel, st) ? st.franjaActiva.nivel : nivelPatronLosas(b.nivel, st);
  const r = losasVigentes(nivel, st);
  if (r && !(st.franjaActiva?.nivel === nivel && r.franjas.some((f) => f.id === st.franjaActiva?.id))) {
    const f = franjaCritica(r);
    if (f) st.setFranjaActiva({ nivel, id: f.id });
  }
  b.abrirModal("memoria_losa");
}

/** Analiza el nivel por elementos finitos y diseña sus franjas; en un piso típico, el patrón de su grupo (vale para todos). */
async function disenarLosas(): Promise<void> {
  const b = useBeamStore.getState(), st = useLosaStore.getState();
  try { b.setMensaje(await st.disenar(nivelPatronLosas(b.nivel, st))); } catch (e) { b.setMensaje(`No se pudo diseñar las losas: ${e instanceof Error ? e.message : String(e)}`); }
}

/** Diseña todos los muros de albañilería del edificio y abre su panel. */
async function disenarAlbanileria(): Promise<void> {
  const b = useBeamStore.getState();
  try {
    b.setMensaje(await useAlbanileriaStore.getState().disenar());
    await b.abrirAlbanileria();
  } catch (e) { b.setMensaje(`No se pudo diseñar la albañilería: ${e instanceof Error ? e.message : String(e)}`); }
}


/** Cimentación al SAFE abierto, con las huellas físicas de las columnas de la base (como Verificar). */
async function exportarSafe(modo: "completo" | "cargas"): Promise<void> {
  const b = useBeamStore.getState();
  if (!b.edificio) return;
  const edCim = useCimentacionStore.getState().edificioCim;
  const huellas = Object.fromEntries(columnasBase(edCim ?? b.edificio, edCim ? {} : b.offsetsApoyos).map((q) => [q.c.id, q.huella])) as Record<string, [number, number][]>;
  b.setMensaje(modo === "completo" ? "Exportando la cimentación a SAFE…" : "Exportando las cargas de la base a SAFE…");
  try {
    b.setMensaje(await useCimentacionStore.getState().exportarSafe(modo, { huellas }));
  } catch (e) {
    b.setMensaje(`No se pudo exportar a SAFE: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Modelo de ETABS solo para la cimentación: el abierto en ETABS (copia del principal con los muros discretizados). */
async function importarModeloCimentacion(): Promise<void> {
  const b = useBeamStore.getState(), cim = useCimentacionStore.getState();
  if ((cim.zapatas.length || cim.vigas.length) && !window.confirm("Se importará del ETABS abierto el modelo para la cimentación (copia del principal con los muros discretizados). La cimentación dibujada se vaciará. ¿Continuar?")) return;
  b.setMensaje("Importando de ETABS el modelo para la cimentación (base, nudos y reacciones)…");
  try {
    b.setMensaje(await cim.importarEtabs());
  } catch (e) {
    b.setMensaje(`No se pudo importar el modelo para la cimentación: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function usarModeloPrincipalCim(): Promise<void> {
  const cim = useCimentacionStore.getState();
  if ((cim.zapatas.length || cim.vigas.length) && !window.confirm("La cimentación volverá a usar el modelo principal y la cimentación dibujada se vaciará. ¿Continuar?")) return;
  useBeamStore.getState().setMensaje(await cim.usarModeloPrincipal());
}

/** Acción de un botón del bloque común de la barra; sin `accion`, no aplica en el modo y queda en gris. */
interface AccionBarra { titulo: string; accion?: () => void; deshabilitado?: boolean }

/** ¿El motor está calculando? Atiende una petición a la vez: con un cálculo en curso, ningún «Diseñar» encola otro.
 *  Es la misma condición en la barra y en el menú Diseño. */
function useCalculando(): boolean {
  const b = useBeamStore((q) => q.ocupado), c = useColumnStore((q) => q.ocupado);
  const l = useLosaStore((q) => q.calculando !== null), a = useAlbanileriaStore((q) => q.calculando), d = useSeccionColumnaStore((q) => q.ocupado);
  return b || c || l || a || d;
}

/** Diagramas de pórticos (M33, V22, M22, V33, P): no aplican en una pestaña de diseño, en losas ni en cimentación. Es la
 *  misma condición en la barra y en el menú Ver. */
const sinDiagramas = (s: Pick<ReturnType<typeof useBeamStore.getState>, "pestanaIzq" | "modoDiseno">): boolean =>
  esPestanaDiseno(s.pestanaIzq) || s.modoDiseno === "losas" || s.modoDiseno === "cimentacion";

/** Parámetros, Diseñar y Cuadro de cada modo: las mismas acciones que su menú Diseño. */
function bloqueDiseno(s: ReturnType<typeof useBeamStore.getState>, col: boolean, vigas: boolean, cim: boolean,
                      losas: boolean, alb: boolean, esc: boolean, calculando: boolean): { parametros: AccionBarra; disenar: AccionBarra; cuadro: AccionBarra } {
  const id = s.vigaActiva;
  const sin = !s.edificio || calculando;
  // Un título por acción, igual en todos los modos; lo que no aplica queda en gris con el mismo título
  const parametros: AccionBarra = { titulo: "Parámetros de diseño", accion: vigas ? () => s.abrirModal("armado") : col ? () => s.abrirModal("config_columnas")
    : cim ? () => s.abrirModal("suelo_cimentacion") : losas ? () => s.abrirModal("config_losas") : alb ? () => s.abrirModal("config_albanileria")
      : esc ? () => s.abrirModal("config_escaleras") : undefined };
  const disenar: AccionBarra = { titulo: losas ? "Diseñar el nivel" : "Diseñar todo", deshabilitado: sin,
    accion: vigas ? () => void s.disenarTodo() : col ? () => void disenarColumnas() : losas ? () => void disenarLosas() : alb ? () => void disenarAlbanileria() : undefined };
  const cuadro: AccionBarra = vigas ? { titulo: "Diseño por flexión y corte", accion: () => s.abrirModal("tabla"), deshabilitado: !id || !s.disenos[id] }
    : { titulo: "Cuadro de columnas", accion: col ? () => s.abrirModal("cuadro_columnas") : undefined, deshabilitado: !s.edificio };
  return { parametros, disenar, cuadro };
}

/** Deshacer y Rehacer, con la misma condición en el menú y en la barra (vigas, con el lápiz mágico; columnas, por grupo de armado). */
function estadoHistorial(s: ReturnType<typeof useBeamStore.getState>, cs: ReturnType<typeof useColumnStore.getState>): { puedeDeshacer: boolean; puedeRehacer: boolean } {
  if (s.modoDiseno === "placas") {
    const m = useMuroStore.getState(), id = m.muroActivo, f = id ? m.futuro[id] : undefined;
    return { puedeDeshacer: !!id && !!m.historial[id]?.length, puedeRehacer: !!id && !!f?.pila.length && m.secciones[id] === f.tras };
  }
  if (s.modoDiseno === "columnas") {
    const d = useSeccionColumnaStore.getState(), hd = d.activa ? d.historial[d.activa] : undefined;
    if (d.activa && !esDelModelo(d.activa) && s.columnaAbierta) return { puedeDeshacer: !!hd?.pasado.length, puedeRehacer: !!hd?.futuro.length };
    const g = cs.columnaActiva ? cs.disenos[cs.columnaActiva]?.grupo_armado : undefined;
    const h = g ? cs.historial[g] : undefined;
    return { puedeDeshacer: !!h?.pasado.length, puedeRehacer: !!h?.futuro.length };
  }
  const id = s.vigaActiva;
  if (s.modoDiseno !== "vigas" || !id) return { puedeDeshacer: false, puedeRehacer: false };
  const h = s.historial[id];
  return { puedeDeshacer: !!h?.pasado.length || !!s.lapizPrevio[id], puedeRehacer: !!h?.futuro.length || lapizRehacible(s, id) };
}

/** Deshacer / rehacer del diseño activo (vigas, columnas o placas): lo usan el menú, la barra y Ctrl+Z / Ctrl+Y. */
export function deshacerActivo(): void {
  const s = useBeamStore.getState();
  if (s.modoDiseno === "columnas") { const d = useSeccionColumnaStore.getState(); if (d.activa && s.columnaAbierta) d.deshacer(); else void useColumnStore.getState().deshacer(); }
  else if (s.modoDiseno === "placas") useMuroStore.getState().deshacer();
  else if (s.modoDiseno === "vigas") s.deshacer();
}
export function rehacerActivo(): void {
  const s = useBeamStore.getState();
  if (s.modoDiseno === "columnas") { const d = useSeccionColumnaStore.getState(); if (d.activa && s.columnaAbierta) d.rehacer(); else void useColumnStore.getState().rehacer(); }
  else if (s.modoDiseno === "placas") useMuroStore.getState().rehacer();
  else if (s.modoDiseno === "vigas") s.rehacer();
}

export function MenuBar() {
  const s = useBeamStore();
  const cs = useColumnStore();
  const calculando = useCalculando();
  const v = s.visible;
  const hayViga = !!s.vigaActiva && !!s.disenos[s.vigaActiva];
  const col = s.modoDiseno === "columnas", vigas = s.modoDiseno === "vigas", placas = s.modoDiseno === "placas";
  // dxf (dwg), pdf e ifc viven solo en la barra: no se repiten en Archivo ni en Diseño
  const losas = s.modoDiseno === "losas", alb = s.modoDiseno === "albanileria", esc = s.modoDiseno === "escaleras";
  useMuroStore((m) => m.historial); useMuroStore((m) => m.futuro); useMuroStore((m) => m.secciones);   // para Deshacer / Rehacer de placas
  useSeccionColumnaStore((d) => d.historial); useSeccionColumnaStore((d) => d.activa);   // y de las secciones de columna dibujadas
  const historial = estadoHistorial(s, cs);
  const tipoActiva = useTipoVistaActiva(), diagramasNo = sinDiagramas(s);   // como en la barra
  const archivo: ItemMenu[] = [
    { etiqueta: "Abrir proyecto…", atajo: "Ctrl+O", accion: () => void abrirProyecto() },
    { etiqueta: "Guardar proyecto", atajo: "Ctrl+S", accion: () => void guardarProyecto(), deshabilitado: !s.edificio },
    { etiqueta: "Guardar proyecto como…", accion: () => void guardarProyecto(true), deshabilitado: !s.edificio },
    { tipo: "separador" },
    { etiqueta: "Importar de ETABS…", accion: () => { if (confirmarDescartar("Importar otro modelo")) s.abrirModal("etabs"); } },
    { etiqueta: "Cargar el ejemplo", accion: () => { if (confirmarDescartar("Cargar el ejemplo")) void s.cargarModelo("demo"); } },
    { tipo: "separador" },
    { etiqueta: "Salir", accion: () => window.structuralBeam?.window.close() },
  ];
  const editar: ItemMenu[] = [
    { etiqueta: "Deshacer", atajo: "Ctrl+Z", accion: deshacerActivo, deshabilitado: !historial.puedeDeshacer },
    { etiqueta: "Rehacer", atajo: "Ctrl+Y", accion: rehacerActivo, deshabilitado: !historial.puedeRehacer },
    { tipo: "separador" },
    { etiqueta: "Restablecer armado de la viga", accion: s.restablecerEdiciones, deshabilitado: !vigas || !hayViga },
    { etiqueta: "Restablecer columnas movidas", accion: s.restablecerApoyos, deshabilitado: !Object.keys(s.offsetsApoyos).length },
  ];
  const ver: ItemMenu[] = [
    { etiqueta: "Planta", atajo: "pln", accion: () => s.setTipoVista("planta") },
    { etiqueta: "Nueva ventana de vista", atajo: "+", accion: () => s.nuevaVista() },
    { etiqueta: "Elevación del eje", atajo: "elv", accion: () => (s.pestanaIzq === "detallado" ? s.abrirElevacion() : s.abrirModal("elevaciones")), deshabilitado: !s.edificio },
    { etiqueta: "Vista 3D", atajo: "3-d", accion: s.abrirVista3D },
    { tipo: "separador" },
    { etiqueta: "Ejes", accion: () => s.toggleVisible("ejes"), marcado: v.ejes },
    { etiqueta: "Cotas", accion: () => s.toggleVisible("cotas"), marcado: v.cotas },
    // El menú conserva sus opciones: en gris (y sin marca) donde la barra también las desactiva
    ...(s.modoDiseno !== "vigas" ? [
      { etiqueta: "Momentos M22 (columnas y muros)", accion: () => s.toggleVisible("m22"), marcado: !diagramasNo && !!v.m22, deshabilitado: diagramasNo },
      { etiqueta: "Cortantes V33 (columnas y muros)", accion: () => s.toggleVisible("v33"), marcado: !diagramasNo && !!v.v33, deshabilitado: diagramasNo },
    ] : []),
    { etiqueta: "Elementos extruidos", accion: () => s.toggleVisible("ext"), marcado: tipoActiva === "3d" && v.ext, deshabilitado: tipoActiva !== "3d" },
    { tipo: "separador" },
    // Como el embudo de la barra: sin uso en las plantas de losas y cimentación (tienen sus propias capas)
    { etiqueta: "Filtros…", accion: () => s.abrirModal("filtros"), deshabilitado: !tipoActiva || (tipoActiva === "planta" && (losas || s.modoDiseno === "cimentacion")) },
    { etiqueta: "Colores…", accion: () => s.abrirModal("colores") },
  ];
  // Solo las opciones del diseño activo; la acción que también está en la barra lleva su mismo título
  const diseno: ItemMenu[] = vigas ? [
    { etiqueta: "Parámetros de diseño…", accion: () => s.abrirModal("armado") },
    { etiqueta: "Pisos y ejes típicos…", accion: () => s.abrirModal("pisos") },
    { etiqueta: "Secciones de vigas…", accion: () => s.abrirModal("secciones"), deshabilitado: !s.edificioOriginal },
    { tipo: "separador" },
    { etiqueta: "Diseñar vigas del nivel", accion: () => void s.disenarTodo(s.nivel), deshabilitado: !s.edificio || calculando },
    { etiqueta: "Diseñar todo", accion: () => void s.disenarTodo(), deshabilitado: !s.edificio || calculando },
    { etiqueta: "Rediseñar viga activa", accion: () => void s.redisenarActiva(), deshabilitado: !s.vigaActiva },
    { etiqueta: "Diseño por flexión y corte…", accion: () => s.abrirModal("tabla"), deshabilitado: !hayViga },
  ] : col ? [
    { etiqueta: "Parámetros de diseño…", accion: () => s.abrirModal("config_columnas") },
    { etiqueta: "Pisos típicos de columnas…", accion: () => s.abrirModal("pisos_columnas"), deshabilitado: !s.edificio },
    { etiqueta: "Secciones de columnas…", accion: () => s.abrirModal("secciones_columnas"), deshabilitado: !s.edificio },
    { tipo: "separador" },
    { etiqueta: "Diseñar columnas del nivel", accion: () => void disenarColumnas(s.nivel), deshabilitado: !s.edificio || calculando },
    { etiqueta: "Diseñar todo", accion: () => void disenarColumnas(), deshabilitado: !s.edificio || calculando },
    { etiqueta: "Cuadro de columnas…", accion: () => s.abrirModal("cuadro_columnas"), deshabilitado: !s.edificio },
    { tipo: "separador" },
    { etiqueta: "Dibujar sección de columna…", accion: abrirSeccionColumnaNueva },
    { etiqueta: "Abrir sección de columna…", accion: () => void abrirSeccionColumnaArchivo() },
    { etiqueta: "Secciones de columna de ejemplo", accion: () => void cargarSeccionesColumnaEjemplo() },
  ] : s.modoDiseno === "cimentacion" ? [
    { etiqueta: "Parámetros de diseño…", accion: () => s.abrirModal("suelo_cimentacion") },
    { etiqueta: "Secciones de cimentación…", accion: () => s.abrirModal("secciones_cimentacion") },
    { tipo: "separador" },
    { etiqueta: "Importar de ETABS el modelo para la cimentación…", accion: () => void importarModeloCimentacion() },
    { etiqueta: "Discretizar muros de ETABS…", accion: () => s.abrirModal("discretizar_muros"), deshabilitado: !s.edificio },
    ...(useCimentacionStore.getState().edificioCim ? [{ etiqueta: "Usar el modelo principal para la cimentación", accion: () => void usarModeloPrincipalCim() }] : []),
    { tipo: "separador" as const },
    { etiqueta: "Exportar a SAFE: modelo completo", accion: () => void exportarSafe("completo"), deshabilitado: !useCimentacionStore.getState().zapatas.length },
    { etiqueta: "Exportar a SAFE: solo cargas", accion: () => void exportarSafe("cargas"), deshabilitado: !s.edificio },
  ] : losas ? [
    { etiqueta: "Parámetros de diseño…", accion: () => s.abrirModal("config_losas") },
    { etiqueta: "Secciones de losa…", accion: () => s.abrirModal("secciones_losas") },
    { etiqueta: "Metrado de cargas…", accion: () => s.abrirModal("metrado_losas") },
    { etiqueta: "Pisos típicos…", accion: () => s.abrirModal("tipicos_losas"), deshabilitado: !s.edificio },
    { tipo: "separador" },
    { etiqueta: "Diseñar el nivel", accion: () => void disenarLosas(), deshabilitado: !s.edificio || calculando },
  ] : alb ? [
    { etiqueta: "Parámetros de diseño…", accion: () => s.abrirModal("config_albanileria") },
    { tipo: "separador" },
    { etiqueta: "Diseñar todo", accion: () => void disenarAlbanileria(), deshabilitado: !s.edificio || calculando },
  ] : esc ? [
    { etiqueta: "Parámetros de diseño…", accion: () => s.abrirModal("config_escaleras") },
  ] : [
    ...(placas ? [{ etiqueta: "Dibujar sección de placa…", accion: () => void abrirSeccionNueva() },
      { etiqueta: "Abrir sección de placa…", accion: () => void abrirSeccionArchivo() },
      { etiqueta: "Secciones de placa de ejemplo (PL-01 a PL-04)", accion: () => void cargarSeccionesEjemplo() }]
      : []),
  ];
  // Información técnica de cada módulo: su diagrama de flujo (pendiente). Los temas de vigas (flexión y corte, anclaje,
  // empalmes y deflexiones: s.abrirAyuda, AyudaModal) se guardan para el documento técnico
  const ayuda: ItemMenu[] = [
    ...["vigas", "columnas", "placas", ...(FUNCIONES.cimentacion ? ["cimentación"] : [])].map((m): ItemMenu => ({ etiqueta: `Información técnica de ${m}`, accion: () => undefined, deshabilitado: true })),
    { tipo: "separador" },
    { etiqueta: "Buscar actualizaciones…", accion: () => void buscarActualizacion().then((m) => m && s.setMensaje(m)) },
    { etiqueta: "Acerca de STRUCTURAL DESIGN", accion: () => s.abrirModal("acerca") },
  ];
  return (
    <div className="flex h-[var(--sb-alto-menus)] shrink-0 items-center bg-[var(--sb-app)] pl-0.5">
      <BarraMenus menus={[
        { titulo: "Archivo", items: archivo }, { titulo: "Editar", items: editar }, { titulo: "Ver", items: ver },
        { titulo: "Diseño", items: diseno }, { titulo: "Ayuda", items: ayuda },
      ]} />
    </div>
  );
}

/** Filtro de la ventana activa: el panel cambia según sea planta, elevación o 3D. */
function BotonFiltro() {
  const [abierto, setAbierto] = useState(false);
  const caja = useRef<HTMLDivElement>(null);
  const tipo = useTipoVistaActiva();
  const modo = useBeamStore((s) => s.modoDiseno);
  // Las plantas de losas y de cimentación no leen este filtro: tienen sus propias capas
  const sinUso = !tipo || (tipo === "planta" && (modo === "losas" || modo === "cimentacion"));
  const v = useBeamStore((s) => s.visible);
  const n = sinUso ? 0 : cuantosFiltros({ ...VISIBLE_INICIAL, ...v }, tipo);
  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: Event) => { if (!caja.current?.contains(e.target as Node)) setAbierto(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setAbierto(false); };
    window.addEventListener("pointerdown", fuera, true);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointerdown", fuera, true); window.removeEventListener("keydown", esc); };
  }, [abierto]);
  useEffect(() => { if (sinUso) setAbierto(false); }, [sinUso]);
  return (
    <div ref={caja} className="relative">
      <BotonHerramienta titulo="Qué elementos se ven" activo={!sinUso && (abierto || n > 0)}
                        deshabilitado={sinUso} onClick={() => setAbierto(!abierto)}>
        <span className="flex items-center gap-[3px]"><Filter size={11} strokeWidth={1.6} />{n > 0 && <span className="text-[9px] font-semibold">{n}</span>}</span>
      </BotonHerramienta>
      {abierto && !sinUso && (
        <div className="absolute left-0 top-[21px] z-[70] w-[160px] rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] p-1 text-[11px] text-[var(--sb-text)] shadow-lg">
          <PanelFiltro />
        </div>
      )}
    </div>
  );
}

export function Toolbar() {
  const s = useBeamStore();
  const cs = useColumnStore();
  const v = s.visible;
  const id = s.vigaActiva;
  const col = s.modoDiseno === "columnas", vigas = s.modoDiseno === "vigas";
  // Deshacer/rehacer, dxf y pdf actúan sobre lo que se está diseñando
  useMuroStore((m) => m.historial); useMuroStore((m) => m.futuro); useMuroStore((m) => m.secciones);   // para Deshacer / Rehacer de placas
  useSeccionColumnaStore((d) => d.historial); useSeccionColumnaStore((d) => d.activa);   // y de las secciones de columna dibujadas
  const historial = estadoHistorial(s, cs);
  // Con la pestaña de un diseñador al frente, los controles de las vistas del modelo quedan en gris
  const enDiseno = esPestanaDiseno(s.pestanaIzq);
  const tipoActiva = useTipoVistaActiva();
  const placas = s.modoDiseno === "placas";
  const hayMuro = useMuroStore((m) => !!m.muroActivo && !!m.resultados[m.muroActivo]);
  // Placas: el plano sale de la sección abierta (su vista AUTOCAD), no hace falta haber calculado
  const hayPlaca = useMuroStore((m) => !!m.muroActivo && !!m.secciones[m.muroActivo]);
  const cim = s.modoDiseno === "cimentacion";
  const hayCimentacion = useCimentacionStore((c) => c.zapatas.length > 0 && resultadoVigente(c));   // Verificar / Proponer al día
  const losas = s.modoDiseno === "losas";
  const hayLosas = useLosaStore((c) => !!losasVigentes(nivelPatronLosas(s.nivel, c), c));                              // Diseñar al día
  const maestroLosas = losas ? (n: string) => nivelPatronLosas(n, useLosaStore.getState()) : undefined;   // solo se recorren los pisos maestros
  const alb = s.modoDiseno === "albanileria";
  const hayAlbanileria = useAlbanileriaStore((c) => !!albanileriaVigente(c));
  const esc = s.modoDiseno === "escaleras";
  const hayEscaleras = useEscaleraStore((c) => !!escalerasVigentes(c));
  // Una sección dibujada tiene memoria, pero no plano (la de una columna del modelo, los dos)
  const dib = useSeccionColumnaStore((d) => (col && s.columnaAbierta ? d.activa : null)), hayDib = useSeccionColumnaStore((d) => !!d.activa && !!d.resultados[d.activa] && !d.pendiente[d.activa]);
  const hayDiseno = dib ? hayDib : col ? !!cs.columnaActiva && !!cs.disenos[cs.columnaActiva] : placas ? hayPlaca : cim ? hayCimentacion : losas ? hayLosas : alb ? hayAlbanileria : esc ? hayEscaleras : vigas && !!id && !!s.disenos[id];
  const listo = hayDiseno && !(col && !dib && cs.columnaActiva && cs.pendiente[cs.columnaActiva]);   // sin resultados viejos en planos ni memoria
  const calculando = useCalculando();
  const diagramasNo = sinDiagramas(s);
  const bloque = bloqueDiseno(s, col, vigas, cim, losas, alb, esc, calculando);
  return (
    <div className="flex h-[22px] shrink-0 items-center gap-[2px] border-b border-[var(--sb-border)] bg-[var(--sb-app)] px-1.5">
      <BotonHerramienta titulo="Abrir proyecto (Ctrl+O)" onClick={() => void abrirProyecto()}><IcoAbrir size={13} /></BotonHerramienta>
      <BotonHerramienta titulo="Guardar proyecto (Ctrl+S)" deshabilitado={!s.edificio} onClick={() => void guardarProyecto()}><IcoGuardar size={13} /></BotonHerramienta>
      <BotonHerramienta titulo="Importar de ETABS" onClick={() => s.abrirModal("etabs")}><IcoImportarEtabs size={13} /></BotonHerramienta>
      <Separador />
      <BotonHerramienta titulo="Deshacer (Ctrl+Z)" onClick={deshacerActivo} deshabilitado={!historial.puedeDeshacer}><Undo2 size={13} strokeWidth={1.5} /></BotonHerramienta>
      <BotonHerramienta titulo="Rehacer (Ctrl+Y)" onClick={rehacerActivo} deshabilitado={!historial.puedeRehacer}><Redo2 size={13} strokeWidth={1.5} /></BotonHerramienta>
      <Separador />
      <label className="flex shrink-0 items-center gap-1 text-[10.5px]" title="Qué se diseña">
        Diseño:
        <select aria-label="Elementos en diseño" className="sb-input h-[18px] w-[104px] px-0.5 text-[10.5px]" value={s.modoDiseno} onChange={(e) => s.setModoDiseno(e.target.value as ModoDiseno)}>
          <option value="vigas">Vigas</option>
          <option value="columnas">Columnas</option>
          {/* En desarrollo: solo con las funciones en desarrollo encendidas (src/lib/funciones.ts) */}
          {FUNCIONES.placas && <option value="placas">Placas</option>}
          {/* Albañilería solo si alguna dirección es de albañilería (lib/sistemaProyecto.ts) */}
          {FUNCIONES.albanileria && usaAlbanileria(s.config) && <option value="albanileria">Albañilería</option>}
          {FUNCIONES.cimentacion && <option value="cimentacion">Cimentación</option>}
          {FUNCIONES.losas && <option value="losas">Losas</option>}
          {FUNCIONES.escaleras && <option value="escaleras">Escaleras</option>}
        </select>
      </label>
      <Separador />
      <BotonHerramienta titulo="Nivel superior" deshabilitado={enDiseno || cim} onClick={() => s.moverNivel(1, maestroLosas)}><ChevronUp size={13} strokeWidth={1.6} /></BotonHerramienta>
      <BotonHerramienta titulo="Nivel inferior" deshabilitado={enDiseno || cim} onClick={() => s.moverNivel(-1, maestroLosas)}><ChevronDown size={13} strokeWidth={1.6} /></BotonHerramienta>
      <Separador />
      <BotonHerramienta titulo="Nueva ventana de vista" onClick={() => s.nuevaVista()}>+</BotonHerramienta>
      <BotonHerramienta titulo="Planta" activo={tipoActiva === "planta"} onClick={() => s.setTipoVista("planta")}>pln</BotonHerramienta>
      <BotonHerramienta titulo="Elevación" activo={tipoActiva === "elevacion"}
                        onClick={() => (s.pestanaIzq === "detallado" ? s.abrirElevacion() : s.abrirModal("elevaciones"))} deshabilitado={!s.edificio}>elv</BotonHerramienta>
      <BotonHerramienta titulo="Vista 3D" activo={tipoActiva === "3d"} onClick={s.abrirVista3D}>3-d</BotonHerramienta>
      <Separador />
      {/* Vistas del modelo (planta, elevación, 3D): los botones quedan siempre en su lugar y se desactivan donde no aplican
          (pestaña de diseño, otra vista que no es 3D, filtro y diagramas de pórticos en losas y cimentación, P en vigas) */}
      <BotonHerramienta titulo="Elementos extruidos" activo={tipoActiva === "3d" && v.ext} deshabilitado={tipoActiva !== "3d"} onClick={() => s.toggleVisible("ext")}>ext</BotonHerramienta>
      <BotonHerramienta titulo="Concreto transparente" activo={tipoActiva === "3d" && !!v.trsp} deshabilitado={tipoActiva !== "3d"} onClick={() => s.toggleVisible("trsp")}>trsp</BotonHerramienta>
      <BotonFiltro />
      <Separador />
      <BotonHerramienta titulo="Momentos M33" activo={!diagramasNo && v.m33} deshabilitado={diagramasNo} onClick={() => s.toggleVisible("m33")}>M33</BotonHerramienta>
      <BotonHerramienta titulo="Cortantes V22" activo={!diagramasNo && v.v22} deshabilitado={diagramasNo} onClick={() => s.toggleVisible("v22")}>V22</BotonHerramienta>
      <BotonHerramienta titulo="Momentos M22" activo={!diagramasNo && !vigas && !!v.m22} deshabilitado={diagramasNo || vigas} onClick={() => s.toggleVisible("m22")}>M22</BotonHerramienta>
      <BotonHerramienta titulo="Cortantes V33" activo={!diagramasNo && !vigas && !!v.v33} deshabilitado={diagramasNo || vigas} onClick={() => s.toggleVisible("v33")}>V33</BotonHerramienta>
      <BotonHerramienta titulo="Fuerza axial P" activo={!diagramasNo && !vigas && v.p} deshabilitado={diagramasNo || vigas} onClick={() => s.toggleVisible("p")}>P</BotonHerramienta>
      <Separador />
      {/* Mismo bloque en todos los modos, en el mismo orden: Parámetros · Diseñar · Cuadro | dwg · pdf · ifc; lo que no
          aplica en el modo queda en gris. Cada botón hace lo mismo que su opción del menú Diseño */}
      <BotonHerramienta titulo={bloque.parametros.titulo} onClick={bloque.parametros.accion} deshabilitado={!bloque.parametros.accion}><IcoParametros size={13} /></BotonHerramienta>
      <BotonHerramienta titulo={bloque.disenar.titulo} onClick={bloque.disenar.accion} deshabilitado={!bloque.disenar.accion || bloque.disenar.deshabilitado}><IcoDisenar size={13} /></BotonHerramienta>
      <BotonHerramienta titulo={bloque.cuadro.titulo} onClick={bloque.cuadro.accion} deshabilitado={!bloque.cuadro.accion || bloque.cuadro.deshabilitado}>{vigas ? <IcoTablaDiseno size={13} /> : <IcoCuadro size={13} />}</BotonHerramienta>
      <Separador />
      {/* Siempre disponible: sin un plano del elemento, la ventana abre en los detalles típicos */}
      <BotonHerramienta titulo="Plano en AutoCAD" onClick={() => s.abrirModal(listo && (!dib || esDelModelo(dib)) ? "dxf" : "dxf_detalles")}>dwg</BotonHerramienta>
      <BotonHerramienta titulo="Memoria de cálculo"
                        onClick={() => (placas ? s.abrirModal("memoria_muro") : dib ? s.abrirModal("memoria_seccion_columna") : col ? void abrirMemoriaColumna() : cim ? abrirMemoriaZapata() : losas ? abrirMemoriaLosa() : alb ? void import("../modals/ModalMemoriaAlbanileria").then((m) => { m.abrirMemoriaMuroAlb(useAlbanileriaStore.getState().muroActivo); s.abrirModal("memoria_albanileria"); }) : esc ? s.abrirModal("memoria_escalera") : s.abrirModal("memoria"))} deshabilitado={placas ? !hayMuro : !listo}>pdf</BotonHerramienta>
      <BotonHerramienta titulo="Exportar a IFC" onClick={() => void exportarIFC()}>ifc</BotonHerramienta>
    </div>
  );
}
