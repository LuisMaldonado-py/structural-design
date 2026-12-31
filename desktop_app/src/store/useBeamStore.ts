import { create } from "zustand";
import { gruposPisosVigentes, mismoModelo, nivelesDelGrupo, pisoMaestro } from "../lib/pisosEtabs";
import { clavePierDe } from "../lib/pierMuro";
import { backend, modoBackend, type FuenteModelo, type ModoBackend } from "../api/backend";
import { recalcularCapacidad, type CasoDeflexion } from "../engine/capacidad";
import { analisisViga, fallasFlexion, vigaVerifica } from "../lib/verificaciones";
import { motivoAutomatico, sistemaDeViga, sistemasEspeciales } from "../lib/sistemaViga";
import { PALETA_INICIAL, type ElementoColor, type NumeroPaleta, type TablaColores } from "../lib/colores";
import { VISUALIZACION_INICIAL, type Visualizacion } from "../lib/anotaciones";
import { lineasFuerzas } from "../lib/geometria";
import { FUNCIONES, modoDisponible } from "../lib/funciones";
import { diametrosVigaPorSistema, modoDelSistema, rDireccion, sistemasColumna, usaAlbanileria } from "../lib/sistemaProyecto";
import { payloadPlanoViga } from "../lib/payloadPlano";
import { estadoColumna, textoNoCumple, useColumnStore } from "./useColumnStore";
import { useSeccionColumnaStore } from "./useSeccionColumnaStore";
import type {
  ArmadoFijo, BarraDespiece, ConfigProyecto, ConfiguracionArmado, ContinuidadApoyo, Direccion, EdicionBarra, EdicionEstribo, Edificio, EstilosCad, OffsetApoyo, OpcionesImportar,
  ModoDiseno, PayloadDiseno, ResumenDisenoViga, SistemaEstructural, VigaEdificio, VigaSecundaria,
} from "../types/beamDTO";

export const NOMBRE_MODO: Record<ModoDiseno, string> = { vigas: "vigas", columnas: "columnas", placas: "placas", albanileria: "albañilería", cimentacion: "cimentación", losas: "losas", escaleras: "escaleras" };

export type Tema = "claro" | "oscuro";
export type ColorArea = "albanileria" | "concreto";
export type Modal = null | "etabs" | "columnas_sin_medidas" | "armado" | "memoria" | "pisos" | "tabla" | "acerca" | "dxf" | "dxf_detalles" | "corte" | "secciones" | "ayuda"
  | "filtros" | "colores" | "elevaciones" | "config_columnas" | "memoria_columna" | "memoria_seccion_columna" | "cuadro_columnas" | "pisos_columnas" | "secciones_columnas"
  | "memoria_muro" | "secciones_cimentacion" | "suelo_cimentacion" | "memoria_zapata" | "discretizar_muros"
  | "config_losas" | "secciones_losas" | "metrado_losas" | "memoria_losa" | "tipicos_losas"
  | "config_albanileria" | "memoria_albanileria" | "config_escaleras" | "memoria_escalera";
export type FiltroNiveles = "solo" | "todos";
/** Qué vigas van al plano: la activa, uno de sus tramos (índice desde 0) o todas las diseñadas. */
export type AlcanceVigas = { tipo: "viga" } | { tipo: "tramo"; tramo: number } | { tipo: "todas" };
export type PestanaIzq = "planta" | "elevacion" | "detallado" | "columna" | "muro" | "zapata" | "franja" | "albanileria" | "escalera";
export type TipoVista = "planta" | "3d" | "elevacion";

/** Ventana de vista: independiente de las demás en lo que muestra, su nivel y su eje. */
export interface Vista {
  id: string;
  tipo: TipoVista;
  visible: Visibilidad;
  /** null: sigue el nivel general hasta que se cambie en esta ventana. */
  nivel: string | null;
  eje: EjeElevacion | null;
  /** Caja de sección de la vista 3D: [xmin, ymin, zmin, xmax, ymax, zmax]; null si está apagada. */
  caja?: number[] | null;
}
/** Pórtico vertical (todos los niveles) de un eje. */
export interface EjeElevacion { eje: string; direccion: Direccion }
export type Ediciones = Record<string, EdicionBarra>;
export type EdicionesEstribos = Record<number, EdicionEstribo>;
export interface InstantaneaEdicion { barras: Ediciones; estribos: EdicionesEstribos; montaje?: number[] }
/** Lo que el lápiz mágico reemplazó en cada pórtico del grupo: diseño, ediciones, armado fijo e historial. */
/** El lápiz mágico deshecho de la viga se puede rehacer: nada cambió en ella desde el deshacer. */
export function lapizRehacible(s: Pick<EstadoBeam, "lapizFuturo" | "historial" | "disenos">, id: string): boolean {
  const f = s.lapizFuturo[id];
  return !!f && f.historial === s.historial[id] && f.diseno === s.disenos[id];
}

export interface InstantaneaLapiz {
  disenos: Record<string, PayloadDiseno>;
  ediciones: Record<string, Ediciones>;
  armadoFijo: Record<string, ArmadoFijo | undefined>;
  historial: Record<string, { pasado: InstantaneaEdicion[]; futuro: InstantaneaEdicion[] } | undefined>;
}

/** Estribos del diseño automático, guardados la primera vez que se rediseñan por una edición de barras. */
interface EstribosBase { render: PayloadDiseno["estribos_render"]; tramos: unknown[] }
type PayloadConBase = PayloadDiseno & { _estribosBase?: EstribosBase };

/**
 * Barras que se mandan fijas al motor: las del armado recalculado con las ediciones; un segundo diámetro va aparte
 * (en la corrida, como barra adicional que no cambia la corrida).
 */
function barrasParaMotor(barras: BarraDespiece[], ed: Ediciones, filtro: (b: BarraDespiece) => boolean): BarraDespiece[] {
  const out: BarraDespiece[] = [];
  barras.forEach((b) => {
    if (!filtro(b)) return;
    out.push(b);
    const e = ed[b.id_barra];
    if (e && e.cantidad2 > 0) {
      out.push({
        ...b, id_barra: `${b.id_barra}_D2`, cantidad: e.cantidad2, diametro: e.diametro2,
        tipo: b.tipo.startsWith("CORRIDA") ? `ADICIONAL_${b.cara === "sup" ? "SUPERIOR" : "INFERIOR"}` : b.tipo,
      });
    }
  });
  return out;
}
/** Alcance de la memoria de cálculo: un tramo, el pórtico o todo el edificio. */
export type DestinoMemoria =
  | { tipo: "tramo"; tramoIdx: number }
  | { tipo: "viga" }
  | { tipo: "todas" };
export type TemaAyuda = "flexion_corte" | "anclaje" | "empalmes" | "deflexiones";

/** Sección de una viga para el filtro «Secciones de vigas» (nombre de ETABS o b×h). */
export const seccionDeViga = (v: VigaEdificio): string => `V${Math.round(v.b)}x${Math.round(v.h)}`;
export const seccionDeSecundaria = (s: VigaSecundaria): string => s.seccion || `VS${Math.round(s.b)}x${Math.round(s.h)}`;

/** Quita del modelo las vigas cuyas secciones se excluyeron (artificios del modelo de ETABS). */
export function filtrarEdificioPorSecciones(edOrig: Edificio, excluidas: Set<string>): Edificio {
  if (!excluidas.size) return edOrig;
  return {
    ...edOrig,
    vigas: edOrig.vigas.filter((v) => !excluidas.has(seccionDeViga(v))),
    vigas_secundarias: (edOrig.vigas_secundarias ?? []).filter((s) => !excluidas.has(seccionDeSecundaria(s))),
  };
}

export interface VistaDetalle {
  cotas: boolean;
  secciones: boolean;
  despiece: boolean;
  diagramas: boolean;
  escala12: boolean;
  soloNoVerifica: boolean;
  verificarDeflexion: boolean;
  /** Zona de confinamiento sombreada en el alzado (referencial). */
  confinamiento: boolean;
}

/** Elementos visibles en planta, elevación y 3D (las losas usan `visible.losas`). */
export interface FiltroElementos {
  vigas: boolean;
  columnas: boolean;
  muros: boolean;
}

/** Armado 3D (barras y estribos) en la vista 3D: solo vigas, solo columnas o ambos. */
export interface Armado3D {
  vigas: boolean;
  columnas: boolean;
}

export interface Visibilidad {
  ejes: boolean;
  cotas: boolean;
  nombres: boolean;
  m33: boolean;
  v22: boolean;
  /** M2-2 y V3-3 de columnas y muros (fuera del plano del eje local 2). */
  m22?: boolean;
  v33?: boolean;
  /** Fuerza axial P en columnas (modelos de ETABS). */
  p: boolean;
  ext: boolean;
  losas: boolean;
  /** Filtro de la ventana: elementos que se ven (planta, elevación y 3D). */
  vigas: boolean;
  columnas: boolean;
  muros: boolean;
  /** Solo 3D: concreto transparente y armado de vigas y columnas. */
  trsp: boolean;
  armadoVigas: boolean;
  armadoColumnas: boolean;
  /** Solo 3D: armado de las placas abiertas en el diseño de muros (sus secciones armadas). */
  armadoPlacas?: boolean;
  /** Solo 3D: parrilla de zapatas y acero de vigas de cimentación (con resultado vigente). */
  armadoCimentacion: boolean;
  /** Acero de las losas diseñadas (franjas, temperatura y vigas chatas). */
  armadoLosas?: boolean;
  /** Solo 3D: también el armado de los elementos que no verifican (resaltado); por defecto se ocultan. */
  armadoFallas: boolean;
  /** Solo 3D: plano de referencia del nivel que muestra la planta. */
  plano: boolean;
  /** Solo 3D: etiquetas «NIVEL» con el nombre de cada piso del modelo. */
  etNiveles: boolean;
  /** Solo 3D: vista realista (modelo extruido con materiales y luz natural, sin transparencia). */
  realista?: boolean;
}

/** Elementos visibles de una ventana. */
export const filtroDe = (v: Visibilidad): FiltroElementos => ({ vigas: v.vigas, columnas: v.columnas, muros: v.muros });

const CONFIG_INICIAL: ConfiguracionArmado = {
  sistema_estructural: "porticos", diametros_corridas: ['1/2"', '5/8"', '3/4"'], diametros_bastones: ['1/2"', '5/8"', '3/4"'],
  diametros_estribos: ['3/8"'], n_ramas_estribo: 2,
  norma_e060: "2009", criterios_aci: true, regla_4_3: true, mpr_por_fy: false, factor_07_gancho: true,metodo_peralte_d: "practico", d_practico_1capa: 6, d_practico_2capas: 8,
  rec_libre: 4, formula_vc: "simplificada", factor_servicio_vg: 1.25, criterio_corte: "envolvente_exacta", coef_baston_sup: 3,
  coef_baston_inf_continuo: 5, coef_baston_inf_apoyado: 7, distancia_minima_extender_gancho: 0.3, distancia_unir_barras: 0.5, max_escalones: 2,
  ahorro_minimo_escalon: 0.15, h_gancho_sup: 0.2, h_gancho_inf: 0.15, viga_chata_sin_vc_estribos: true, h_max_viga_chata: 25,
  s_estribo_montaje: 0.25, considerar_as_compresion: false, considerar_4_3: true, verificar_pandeo_estribos_16db: true, torsion_compatibilidad: false,
  anclaje_placas: "anclado_ld",
  luz_cortante: "libre",
};

const leerTema = (): Tema => {
  try {
    return (localStorage.getItem("sb-tema") as Tema) || "claro";
  } catch {
    return "claro";
  }
};

const leerColorArea = (): ColorArea => {
  try {
    const v = localStorage.getItem("sb-color-area");
    return v === "albanileria" && FUNCIONES.albanileria ? v : "concreto";
  } catch {
    return "concreto";
  }
};

const leerColores = (): { paletaColores: NumeroPaleta; coloresPersonal: Partial<TablaColores> } => {
  try {
    const v = JSON.parse(localStorage.getItem("sb-colores") ?? "{}");
    // Lo guardado antes de la paleta combinada (sin versión 2) pasa a la nueva paleta por defecto
    if (v.version !== 2) return { paletaColores: PALETA_INICIAL, coloresPersonal: {} };
    return { paletaColores: [1, 2, 3, 4].includes(v.paleta) ? v.paleta : PALETA_INICIAL, coloresPersonal: v.personal ?? {} };
  } catch {
    return { paletaColores: PALETA_INICIAL, coloresPersonal: {} };
  }
};
const guardarColores = (paleta: NumeroPaleta, personal: Partial<TablaColores>) => {
  try { localStorage.setItem("sb-colores", JSON.stringify({ version: 2, paleta, personal })); } catch { /* sin almacenamiento */ }
};

interface EstadoBeam {
  tema: Tema;
  /** Tamaño de las anotaciones de planta y elevación y su tamaño mínimo en pantalla (los de siempre). */
  visualizacion: Visualizacion;
  colorArea: ColorArea;
  /** Ver > Colores: paleta elegida y colores cambiados a mano sobre ella. */
  paletaColores: NumeroPaleta;
  coloresPersonal: Partial<TablaColores>;
  modo: ModoBackend;
  mensaje: string;
  ocupado: boolean;
  error: string | null;
  /** Último error del motor al diseñar cada viga (se muestra en su panel). */
  erroresVigas: Record<string, string>;

  edificio: Edificio | null;
  /** Modelo tal como se importó (antes del filtro de secciones). */
  edificioOriginal: Edificio | null;
  seccionesExcluidas: string[];
  nivel: string;
  filtroNiveles: FiltroNiveles;
  visible: Visibilidad;
  /** Qué se diseña: filtra los diagramas y qué elementos responden al clic. */
  modoDiseno: ModoDiseno;
  /** Columna o muro seleccionado, como «columna:id» o «placa:id» (en la app de vigas + columnas abre su diseño). */
  elementoActivo: string | null;
  /** Panel «Columna» abierto (columna activa en useColumnStore). */
  columnaAbierta: boolean;
  /** Sube con cada clic en una columna de la planta o la 3D: la ventana «Columna» se maximiza y las demás se ocultan. */
  maximizarColumna: number;
  /** Panel «Muro» abierto (pier activo en useMuroStore); solo en «Diseño: Placas». */
  muroAbierto: boolean;
  /** Panel «Zapata» abierto (zapata activa en useCimentacionStore); solo en «Diseño: Cimentación». */
  zapataAbierta: boolean;
  /** Panel «Franja» abierto (franja activa en useLosaStore); solo en «Diseño: Losas». */
  franjaAbierta: boolean;
  /** Panel «Albañilería» abierto (muro activo en useAlbanileriaStore); solo en «Diseño: Albañilería». */
  albanileriaAbierta: boolean;
  /** Panel «Escalera» abierto (tramo activo en useEscaleraStore); solo en «Diseño: Escaleras». */
  escaleraAbierta: boolean;
  /** Ventanas de vista que había al entrar a «Escaleras» (allí solo se abre el detallador); vuelven al salir. */
  vistasGuardadas: Vista[];
  vistaDetalle: VistaDetalle;
  pestanaIzq: PestanaIzq;
  detalladoAbierto: boolean;
  vistas: Vista[];
  /** Última ventana de vista usada: a ella van M33, V22, P, el nivel y pln, elv y 3-d. */
  vistaActiva: string;
  activarVista: (id: string) => void;
  /** Convierte la ventana activa en planta, 3D o elevación. */
  setTipoVista: (tipo: TipoVista, eje?: EjeElevacion) => void;
  /** Abre otra ventana con la misma vista, sin diagramas. */
  nuevaVista: (tipo?: TipoVista, eje?: EjeElevacion | null) => void;
  cerrarVista: (id: string) => void;
  setCajaVista: (id: string, caja: number[] | null) => void;
  /** Enciende o apaga `clave` (plano de referencia, etiquetas de nivel…) en la ventana 3D `id`. */
  toggleVisibleVista: (id: string, clave: "plano" | "etNiveles" | "realista") => void;
  ejeElevacion: EjeElevacion | null;
  /** Desplazamientos gráficos de columnas por id; los muros no se mueven y sus ids pueden repetir los de las columnas. */
  offsetsApoyos: Record<string, OffsetApoyo>;
  /** Barra cuyo «Cálculo del corte» se muestra. */
  corteBarra: string | null;

  vigaActiva: string | null;
  vigaHover: string | null;
  disenos: Record<string, PayloadDiseno>;
  resumen: Record<string, ResumenDisenoViga>;
  ediciones: Record<string, Ediciones>;
  edicionesEstribos: Record<string, EdicionesEstribos>;
  /** Placas de apoyo (índice del apoyo) donde el usuario quitó los estribos de montaje, por pórtico. */
  montajeApagado: Record<string, number[]>;
  /** Pone o quita los estribos de montaje dentro de una placa de apoyo de la viga activa. */
  alternarMontaje: (apoyoIdx: number) => void;
  /** Lápiz mágico: armado que el usuario fijó por pórtico; el motor diseña el resto alrededor. */
  armadoFijo: Record<string, ArmadoFijo>;
  /** Estado de antes del último lápiz mágico, por pórtico: «Deshacer» vuelve a él. */
  lapizPrevio: Record<string, InstantaneaLapiz>;
  /** Rehacer del lápiz mágico: el armado con lápiz que se deshizo. Vale solo si la viga no cambió desde ese deshacer
   * (mismo historial y mismo diseño, por identidad). */
  lapizFuturo: Record<string, { lapiz: InstantaneaLapiz; historial: unknown; diseno: unknown }>;
  /** Archivo del proyecto y si tiene cambios sin guardar. */
  proyecto: { ruta: string | null; nombre: string | null; cambios: boolean };
  /** Avance del diseño masivo; null si no hay ninguno en curso. */
  progreso: { hecho: number; total: number; texto: string } | null;
  /** Alertas que el usuario ignoró, por pórtico: siguen a la vista apagadas y ya no cuentan como error. */
  ignoradas: Record<string, string[]>;
  alternarIgnorada: (idViga: string, id: string) => void;
  /** Caso de la tabla 9.2 de E.060 que se verifica en cada tramo, por pórtico (sin entrada: piso con elementos que no se dañan). */
  casosDeflexion: Record<string, Record<number, CasoDeflexion>>;
  setCasoDeflexion: (idViga: string, tramoIdx: number, caso: CasoDeflexion) => void;
  historial: Record<string, { pasado: InstantaneaEdicion[]; futuro: InstantaneaEdicion[] }>;
  config: ConfigProyecto;
  gruposPisos: Record<string, string>;
  gruposEjes: Record<string, string>;

  modal: Modal;
  memoria: DestinoMemoria;
  temaAyuda: TemaAyuda | null;

  setTema: (t: Tema) => void;
  setColorArea: (c: ColorArea) => void;
  setPaletaColores: (p: NumeroPaleta) => void;
  setColorElemento: (k: ElementoColor, color: string) => void;
  setMensaje: (m: string) => void;
  inicializar: () => Promise<void>;
  cargarModelo: (fuente: FuenteModelo, op?: OpcionesImportar) => Promise<boolean>;
  setNivel: (n: string) => void;
  /** `maestro`: el piso que se muestra por cada uno (losas); sin él, el piso maestro de vigas o cada piso. */
  moverNivel: (delta: 1 | -1, maestro?: (nivel: string) => string) => void;
  setFiltroNiveles: (f: FiltroNiveles) => void;
  toggleVisible: (k: keyof Visibilidad) => void;
  setModoDiseno: (m: ModoDiseno) => void;
  seleccionarElemento: (clave: string) => void;
  toggleVistaDetalle: (k: keyof VistaDetalle) => void;
  /** Abre el panel «Columna»; el modo lo decide el selector «Diseño:». */
  abrirColumna: (id: string) => Promise<void>;
  /** Abre el panel «Muro» del pier del paño (placa) indicado. */
  abrirMuro: (idPlaca: string) => Promise<void>;
  abrirZapata: () => void;
  abrirFranja: () => void;
  /** Cambio de modo sin efectos: lo usa `setModoDiseno`. */
  aplicarModoDiseno: (m: ModoDiseno) => void;
  /** Abre el panel de albañilería; con un paño de la planta, deja activo su muro. Diseña si no hay diseño vigente. */
  abrirAlbanileria: (idPlaca?: string) => Promise<void>;
  setPestanaIzq: (p: PestanaIzq) => void;
  cerrarPestana: (p: PestanaIzq) => void;
  abrirVista3D: () => void;
  setVigaHover: (id: string | null) => void;
  seleccionarViga: (id: string, abrirDetalle?: boolean) => Promise<void>;
  moverViga: (delta: 1 | -1) => void;
  redisenarActiva: () => Promise<void>;
  /** Pórtico solo por gravedad (true) o con el sistema sísmico de su dirección (false), sobre la regla automática. */
  setGravedadViga: (id: string, soloGravedad: boolean) => Promise<void>;
  /** Pone o quita un tramo del pórtico activo en «solo gravedad» (sin requisitos del cap. 21) y lo rediseña. */
  setGravedadTramo: (id: string, tramoIdx: number, soloGravedad: boolean) => Promise<void>;
  /** Torsión de compatibilidad (true) o de equilibrio (false) en un tramo del pórtico. */
  /** Torsión de equilibrio (true) o de compatibilidad, la de defecto (false), en un tramo del pórtico y su piso típico. */
  setTorsionTramo: (id: string, tramoIdx: number, equilibrio: boolean) => Promise<void>;
  /** Pone o quita la marca de un tramo (gravedad o torsión de compatibilidad) y rediseña el pórtico. */
  marcarTramo: (clave: "gravedad_tramos" | "torsion_equil_tramos", id: string, tramoIdx: number, marcado: boolean, texto: string) => Promise<void>;
  /** Corrida o bastones de corrido por un apoyo ancho (true) o anclados en él (false), en el pórtico y su piso típico. */
  setContinuidadApoyo: (id: string, apoyoIdx: number, acero: keyof ContinuidadApoyo, pasa: boolean) => Promise<void>;
  /** Lápiz mágico: fija las barras editadas, prohíbe las quitadas y rediseña el resto de la viga activa. */
  completarArmado: () => Promise<void>;
  /** Diseña todos los pórticos o, con `nivel`, solo los de ese nivel (y sus grupos típicos). */
  disenarTodo: (nivel?: string) => Promise<void>;
  editarBarra: (idBarra: string, e: EdicionBarra, opciones?: { historial?: boolean }) => void;
  quitarEdicion: (idBarra: string) => void;
  editarEstribo: (tramoIdx: number, e: EdicionEstribo) => void;
  quitarEdicionEstribo: (tramoIdx: number) => void;
  restablecerEdiciones: () => void;
  deshacer: () => void;
  rehacer: () => void;
  aplicarConfig: (c: ConfigProyecto) => Promise<void>;
  aplicarGrupos: (pisos: Record<string, string>, ejes: Record<string, string>) => Promise<void>;
  enviarAutocad: (estilos?: EstilosCad, alcance?: AlcanceVigas) => Promise<void>;
  /** Guarda el plano de la viga activa como archivo .dxf (sin AutoCAD). */
  guardarDxf: (estilos?: EstilosCad, alcance?: AlcanceVigas) => Promise<void>;
  abrirElevacion: (idViga?: string | null) => void;
  /** Elevación de un eje elegido en la lista de ejes del modelo (botón elv fuera del detallado). */
  abrirElevacionEje: (eje: string, direccion: Direccion) => void;
  /** Columna seleccionada en planta para moverla (diseño de vigas). */
  columnaMovil: string | null;
  alternarColumnaMovil: (id: string | null) => void;
  /** Mueve la columna, y con «Todos los niveles» también las de su misma ubicación en los demás niveles. */
  moverColumna: (id: string, dx: number, dy: number, detalle?: string) => void;
  restablecerApoyos: () => void;
  abrirCorte: (idBarra: string) => void;
  aplicarSeccionesExcluidas: (excluidas: string[]) => void;
  /** Diseña los pórticos que aún no tienen diseño (memoria de todas las vigas). */
  disenarFaltantes: () => Promise<void>;
  abrirAyuda: (tema: TemaAyuda) => void;
  /** «memoria» acepta una abscisa (modo punto, compatibilidad) o un DestinoMemoria. */
  abrirModal: (m: Modal, destino?: null | DestinoMemoria) => void;
  cerrarModal: () => void;
}

export const vigaDe = (ed: Edificio | null, id: string | null): VigaEdificio | undefined =>
  ed?.vigas.find((v) => v.id_viga === id);

/** Nombre de un pórtico en pantalla, «Eje C (T1)»: el mismo en el título de su ventana y en la barra de estado (el de
 *  lib/geometria, nombreViga, es el rótulo del plano con su sección). */
export const nombrePortico = (v: Pick<VigaEdificio, "eje" | "nivel">): string => `${/^eje/i.test(v.eje) ? v.eje : `Eje ${v.eje}`} (${v.nivel})`;

/** Qué falla en un pórtico, en una palabra por tipo de falla (clave de lib/mensajesFalla y lib/verificaciones), para su
 *  estado «No cumple: cortante», como el de columnas y placas. */
const FALLA_VIGA: Record<string, string> = {
  flexion: "flexión", phi_pos: "flexión", corrida_cuarto: "flexión", corrida_n: "flexión", corrida_min: "flexión", as_max: "flexión", seccion: "flexión",
  cortante: "cortante", chata: "cortante", v_conf: "cortante", v_resto: "cortante", v_tramo: "cortante", av_min: "cortante", v_max: "cortante", vs_max: "cortante",
  montaje: "estribos", lo: "estribos", so: "estribos", primero: "estribos", de: "estribos", s_compresion: "estribos", resto: "estribos",
  torsion: "torsión", s_torsion: "torsión", capas: "barras que no caben",
};
/** Sin clave propia (p. ej. «ρ ≤ ρmax (As inf) centro de vano») la falla se nombra por su familia, nunca con el texto del
 *  motor; si no se reconoce, queda solo «No cumple». */
const palabraFalla = (clave: string): string | null =>
  FALLA_VIGA[clave] ?? (/^capa\d/.test(clave) ? FALLA_VIGA.capas : /ρ|ϕMn|As\b/.test(clave) ? "flexión" : /ϕV|Vu|Vs|estribo/i.test(clave) ? "cortante" : null);

/**
 * Estado de un pórtico en la barra de estado, el patrón de columnas y placas: «Eje C (T1) · Cumple · 12/12 verificaciones»
 * o «… · No cumple: flexión, cortante». Con el criterio de la planta y el detallado (vigaVerifica: ediciones, alertas
 * ignoradas y D/C recalculado). El conteo del motor (sin los avisos, que no son falla) solo cuando dice lo mismo que el
 * estado: con ediciones o con alertas ignoradas ya no vale.
 */
function estadoViga(s: Pick<EstadoBeam, "edificio" | "disenos" | "ediciones" | "edicionesEstribos" | "config" | "ignoradas">, id: string): string {
  const v = vigaDe(s.edificio, id), pl = s.disenos[id];
  if (!v || !pl) return "";
  const edB = s.ediciones[id] ?? {}, edE = s.edicionesEstribos[id] ?? {}, ign = s.ignoradas[id];
  const ctx = { edB, edE, sistema: sistemaDeViga(s.config, s.edificio, v) };
  const { rec, fallas } = analisisViga(pl, s.ediciones[id], s.edicionesEstribos[id], ctx.sistema);
  const verifica = vigaVerifica(pl, rec, ctx, ign, fallas);
  const palabras = [...fallas, ...fallasFlexion(rec)].filter((f) => !f.id || !ign?.includes(f.id)).map((f) => palabraFalla(f.lugar?.clave ?? ""));
  // Sin alertas ignoradas también manda el D/C recalculado (dcMax), cuyo cortante no siempre trae verificación del motor
  if (!ign?.length && rec.dcCorte > 1.001) palabras.push("cortante");
  const sinIgnorar = ign?.length ? vigaVerifica(pl, rec, ctx, undefined, fallas) : verifica;
  const estado = !verifica ? textoNoCumple([...new Set(palabras.filter((p): p is string => !!p))])
    : sinIgnorar ? "Cumple" : "Cumple (alertas ignoradas)";
  const rv = pl.resumen_diseno.resumen_verificaciones;
  const conteo = !rec.editado && !Object.keys(edE).length && sinIgnorar === verifica && verifica === pl.resumen_diseno.aprobado
    ? ` · ${rv.cumplen}/${rv.cumplen + rv.fallan} verificaciones` : "";
  return `${nombrePortico(v)} · ${estado}${conteo}` + (pl.grupo && pl.grupo.length > 1 ? ` · envolvente de ${pl.grupo.length} pórticos` : "");
}

/**
 * El pórtico no verifica: con su diseño (y las ediciones y alertas ignoradas del usuario) o, sin el detalle, según el
 * resumen de «Diseñar todo». Es el mismo criterio de la planta, el detallado y la navegación «solo los que no verifican».
 */
export function vigaNoVerifica(s: Pick<EstadoBeam, "edificio" | "disenos" | "ediciones" | "edicionesEstribos" | "resumen" | "config" | "ignoradas">, id: string): boolean {
  const pl = s.disenos[id];
  if (pl) {
    const edB = s.ediciones[id] ?? {}, edE = s.edicionesEstribos[id] ?? {};
    const rec = recalcularCapacidad(pl, edB, edE);
    const sistema = sistemaDeViga(s.config, s.edificio, vigaDe(s.edificio, id));
    return !vigaVerifica(pl, rec, { edB, edE, sistema }, s.ignoradas[id]);
  }
  return s.resumen[id] ? !s.resumen[id].aprobado : false;
}

export { desplazarApoyosRender, dibujoFisico, payloadDibujo } from "../lib/dibujoFisico";

/** Misma geometría (±1 cm), sección y materiales: condición para compartir un diseño. Debe coincidir con `misma_geometria` de ipc_server.py. */
export function mismaGeometria(a: VigaEdificio, b: VigaEdificio): boolean {
  const ta = a.viga.tramos, tb = b.viga.tramos, pa = a.viga.apoyos, pb = b.viga.apoyos;
  return ta.length === tb.length && pa.length === pb.length
    && ta.every((t, i) => Math.abs(t.L_n - tb[i].L_n) <= 0.01 && t.b === tb[i].b && t.h === tb[i].h && JSON.stringify(t.perfil ?? []) === JSON.stringify(tb[i].perfil ?? []) && t.fc === tb[i].fc && t.fy === tb[i].fy && t.x.length === tb[i].x.length)
    && pa.every((q, i) => Math.abs(q.dimension_paralela - pb[i].dimension_paralela) <= 0.01);
}

export const claveGrupo = (x: VigaEdificio, gp: Record<string, string>, ge: Record<string, string>) =>
  `${gp[x.nivel] && gp[x.nivel] !== "Independiente" ? gp[x.nivel] : x.nivel}|` +
  `${ge[x.eje] && ge[x.eje] !== "Independiente" ? ge[x.eje] : x.eje}|${x.direccion}`;

/** Lo que el usuario decidió en un pórtico, sus tramos y sus apoyos (gravedad, torsión de equilibrio, acero de corrido). */
const decisiones = (cfg: ConfigProyecto, id: string): string => JSON.stringify([
  cfg.gravedad_vigas?.[id] ?? null, [...(cfg.gravedad_tramos?.[id] ?? [])].sort((a, b) => a - b), [...(cfg.torsion_equil_tramos?.[id] ?? [])].sort((a, b) => a - b),
  Object.entries(cfg.continuidad_apoyos?.[id] ?? {}).map(([k, d]) => [k, d.corrida ?? null, d.bastones ?? null]).filter((q) => q[1] !== null || q[2] !== null).sort((a, b) => Number(a[0]) - Number(b[0])),
]);

/**
 * Pórticos que se diseñan juntos con la envolvente (pisos y ejes típicos). Los de un mismo grupo con otra geometría no
 * pueden compartir armado: forman su propio subgrupo en vez de impedir el diseño.
 */
export function idsGrupo(ed: Edificio, v: VigaEdificio, gp: Record<string, string>, ge: Record<string, string>,
                         cfg: ConfigProyecto = useBeamStore.getState().config): string[] {
  const k = claveGrupo(v, gp, ge);
  // Un pórtico solo por gravedad no comparte diseño con uno sísmico: otras reglas (cap. 21 frente a caps. 10 y 11)
  const sis = sistemaDeViga(cfg, ed, v);
  return ed.vigas.filter((x) => claveGrupo(x, gp, ge) === k && mismaGeometria(v, x) && sistemaDeViga(cfg, ed, x) === sis)
    .map((x) => x.id_viga);
}

/**
 * Pórtico que representa a su grupo típico en la planta de vigas: el primero del grupo en su piso maestro. Los demás (otros
 * pisos o ejes típicos) comparten su diseño: en la planta se ven en gris y no se eligen.
 */
export function representanteViga(ed: Edificio, v: VigaEdificio, gp: Record<string, string>, ge: Record<string, string>,
                                  cfg: ConfigProyecto = useBeamStore.getState().config): string {
  const ids = new Set(idsGrupo(ed, v, gp, ge, cfg));
  if (ids.size < 2) return v.id_viga;
  const miembros = ed.vigas.filter((x) => ids.has(x.id_viga));
  const maestro = pisoMaestro(ed, gp, v.nivel);
  return (miembros.find((x) => x.nivel === maestro) ?? miembros[0]).id_viga;
}

/** Al agrupar mandan las decisiones del piso maestro: pasan a los pórticos iguales de su grupo, como las que se toman después. */
function decisionesDelMaestro(ed: Edificio, gp: Record<string, string>, ge: Record<string, string>, cfg: ConfigProyecto): ConfigProyecto {
  const gravedad_vigas = { ...cfg.gravedad_vigas }, gravedad_tramos = { ...cfg.gravedad_tramos }, torsion_equil_tramos = { ...cfg.torsion_equil_tramos }, continuidad_apoyos = { ...cfg.continuidad_apoyos };
  /** Cada grupo con su representante: el pórtico del piso maestro o, si no está en él, el primero. */
  const porGrupo = (clave: (v: VigaEdificio) => string, f: (m: string, x: VigaEdificio) => void) => {
    const vistas = new Set<string>();
    ed.vigas.forEach((v) => {
      if (vistas.has(v.id_viga)) return;
      const k = clave(v), grupo = ed.vigas.filter((x) => clave(x) === k && mismaGeometria(v, x)), maestro = pisoMaestro(ed, gp, v.nivel);
      grupo.forEach((x) => vistas.add(x.id_viga));
      const m = (grupo.find((x) => x.nivel === maestro) ?? grupo[0]).id_viga;
      grupo.filter((x) => x.id_viga !== m).forEach((x) => f(m, x));
    });
  };
  porGrupo((v) => claveGrupo(v, gp, ge), (m, x) => {
    const manual = cfg.gravedad_vigas?.[m];
    if (manual === undefined || manual === (motivoAutomatico(cfg, ed, x) !== null)) delete gravedad_vigas[x.id_viga]; else gravedad_vigas[x.id_viga] = manual;
  });
  // Lo decidido por tramo y por apoyo, entre los que comparten diseño: un sótano por gravedad no manda sobre los pisos sísmicos
  const conGravedad = { ...cfg, gravedad_vigas }, sistema = new Map(ed.vigas.map((v) => [v.id_viga, sistemaDeViga(conGravedad, ed, v)]));
  porGrupo((v) => `${claveGrupo(v, gp, ge)}|${sistema.get(v.id_viga)}`, (m, x) => {
    [gravedad_tramos, torsion_equil_tramos, continuidad_apoyos].forEach((r: Record<string, unknown>) => { if (r[m]) r[x.id_viga] = r[m]; else delete r[x.id_viga]; });
  });
  return { ...conGravedad, gravedad_tramos, torsion_equil_tramos, continuidad_apoyos };
}

/** Grupos de dos o más pórticos, para diseñar todo el edificio de una vez. */
export function gruposDiseno(ed: Edificio, gp: Record<string, string>, ge: Record<string, string>,
                             cfg: ConfigProyecto = useBeamStore.getState().config): string[][] {
  const vistos = new Set<string>();
  return ed.vigas.flatMap((v) => {
    if (vistos.has(v.id_viga)) return [];
    const ids = idsGrupo(ed, v, gp, ge, cfg);
    ids.forEach((i) => vistos.add(i));
    return ids.length > 1 ? [ids] : [];
  });
}

export const VISIBLE_INICIAL: Visibilidad = {
  ejes: true, cotas: true, nombres: true, m33: false, v22: false, p: false, ext: true, losas: true,
  vigas: true, columnas: true, muros: true, trsp: false, armadoVigas: false, armadoColumnas: false, armadoCimentacion: false, armadoFallas: false, plano: true, etNiveles: false,
};
/** La 3D se abre sin extruir y con transparencia, como el modelo analítico de ETABS. */
export const VISIBLE_3D_INICIAL: Visibilidad = { ...VISIBLE_INICIAL, ext: false, trsp: true, etNiveles: false };
/** Pórticos por pedido al diseñar los faltantes: uno por proceso del motor (más, y la planta se traba al recibirlos). */
const TANDA_VIGAS = 8;
const SIN_DIAGRAMAS = { m33: false, v22: false, m22: false, v33: false, p: false };

/** Sistema estructural de columnas (E.060 21.4 / 21.6) según el de vigas en cada dirección. */

/** El sistema que se definió para vigas (X e Y) vale también para columnas: una sola configuración del edificio. Las
 *  columnas ya diseñadas quedan pendientes de recalcular. */
function sistemaAColumnas(c: { sistema_x: SistemaEstructural; sistema_y: SistemaEstructural }): void {
  const cs = useColumnStore.getState();
  const { sistema_x: sx, sistema_y: sy } = sistemasColumna(c);
  if (cs.config.sistema_x === sx && cs.config.sistema_y === sy) return;
  useColumnStore.setState({
    config: { ...cs.config, sistema_x: sx, sistema_y: sy },
    pendiente: { ...cs.pendiente, ...Object.fromEntries(Object.keys(cs.disenos).map((k) => [k, true])) },
  });
}

export const useBeamStore = create<EstadoBeam>((set, get) => {
  /** Datos para dejar `id` como ventana activa. */
  const activar = (v: Vista, s: EstadoBeam) => ({
    vistaActiva: v.id, visible: { ...VISIBLE_INICIAL, ...v.visible }, pestanaIzq: (v.tipo === "elevacion" ? "elevacion" : "planta") as PestanaIzq,
    ...(v.tipo !== "elevacion" ? { nivel: v.nivel ?? s.nivel } : {}), ...(v.eje ? { ejeElevacion: v.eje } : {}),
  });
  const crearVista = (tipo: TipoVista, visible: Visibilidad, nivel: string | null, eje: EjeElevacion | null): Vista => {
    const n = Math.max(0, ...get().vistas.map((q) => Number(q.id.replace("vista-", "")) || 0)) + 1;
    return { id: `vista-${n}`, tipo, visible: { ...visible, ...SIN_DIAGRAMAS }, nivel, eje };
  };
  /** Si se cerraron todas las vistas, vuelve a abrir una planta. */
  const conVista = (): void => {
    if (!get().vistas.length) get().nuevaVista("planta");
  };
  // Tareas del motor en curso: el indicador se apaga cuando termina la última, no la primera
  let enCurso = 0;
  const ocupado = async <T,>(mensaje: string, fn: () => Promise<T>): Promise<T | undefined> => {
    const { edificioOriginal } = get();
    enCurso += 1;
    set({ ocupado: true, mensaje, error: null });
    try {
      return await fn();
    } catch (e) {
      if (get().edificioOriginal !== edificioOriginal) return undefined;   // se abrió otro modelo: ese error es del anterior
      const msg = e instanceof Error ? e.message : String(e);
      set({ error: msg, mensaje: `Error: ${msg}` });
      return undefined;
    } finally {
      enCurso = Math.max(0, enCurso - 1);
      set({ ocupado: enCurso > 0 });
    }
  };

  const instantanea = (idViga: string): InstantaneaEdicion => ({
    barras: get().ediciones[idViga] ?? {},
    estribos: get().edicionesEstribos[idViga] ?? {},
    montaje: get().montajeApagado[idViga] ?? [],
  });

  /**
   * Pórticos a los que se copia una decisión tomada en uno (marca de un tramo, acero de corrido por un apoyo): el mismo
   * pórtico (mismo eje y dirección, mismos tramos) en todo su piso típico, y su grupo de diseño típico. No se
   * cambia piso por piso.
   */
  const destinosTipicos = (id: string): Set<string> => {
    const { edificio, disenos, gruposPisos, gruposEjes } = get();
    const v = vigaDe(edificio, id);
    const destinos = new Set<string>(disenos[id]?.grupo ?? [id]);
    if (!edificio || !v) return destinos;
    idsGrupo(edificio, v, gruposPisos, gruposEjes).forEach((k) => destinos.add(k));
    const niveles = nivelesDelGrupo(edificio, gruposPisos, v.nivel).map((n) => n.nombre);
    edificio.vigas.forEach((o) => {
      if (niveles.includes(o.nivel) && o.eje === v.eje && o.direccion === v.direccion && o.viga.tramos.length === v.viga.tramos.length) destinos.add(o.id_viga);
    });
    return destinos;
  };

  /** Cambian las reglas de diseño de esos pórticos: sus diseños (y los de sus grupos típicos) ya no valen y la viga activa
   *  se rediseña. */
  const rediseñarConReglas = async (id: string, destinos: Set<string>, cambio: Partial<ConfigProyecto>, texto: string) => {
    const { config, disenos, resumen, edificioOriginal, lapizPrevio, lapizFuturo } = get();
    const sinDestinos = <T,>(q: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(q).filter(([k]) => !destinos.has(k)));
    const previos = new Set([...destinos].map((k) => disenos[k]).filter(Boolean));
    const d = { ...disenos }, r = { ...resumen };
    Object.keys(d).forEach((k) => { if (destinos.has(k) || previos.has(d[k])) { delete d[k]; delete r[k]; } });
    // «Deshacer» el lápiz repondría un diseño con las reglas de antes
    set({ config: { ...config, ...cambio }, disenos: d, resumen: r, lapizPrevio: sinDestinos(lapizPrevio), lapizFuturo: sinDestinos(lapizFuturo), proyecto: { ...get().proyecto, cambios: true } });
    if (get().vigaActiva === id) await get().seleccionarViga(id);
    if (get().edificioOriginal !== edificioOriginal) return;   // se abrió otro modelo
    const otros = destinos.size - 1;
    set({ mensaje: `${texto}${otros > 0 ? `; también en ${otros} pórtico(s) de su piso típico` : ""}.` });
  };

  /** Un diseño típico es un solo armado: lo editado en un pórtico vale para todo su grupo. */
  const sincronizarGrupo = (id: string) => {
    const grupo = get().disenos[id]?.grupo;
    if (!grupo || grupo.length < 2) return;
    set((s) => {
      const ediciones = { ...s.ediciones }, edicionesEstribos = { ...s.edicionesEstribos }, historial = { ...s.historial };
      const montajeApagado = { ...s.montajeApagado };
      grupo.forEach((k) => {
        ediciones[k] = s.ediciones[id] ?? {};
        edicionesEstribos[k] = s.edicionesEstribos[id] ?? {};
        montajeApagado[k] = s.montajeApagado[id] ?? [];
        historial[k] = s.historial[id];
      });
      return { ediciones, edicionesEstribos, montajeApagado, historial };
    });
  };

  /**
   * Estribos para las barras editadas a mano: el motor diseña los estribos con ese armado exacto (todas las barras
   * fijas, sin agregar ni quitar ninguna) y del resultado se toman solo los estribos. Sin ediciones vuelven los del
   * diseño automático. Espera un momento tras el último cambio para no recalcular a cada clic.
   */
  // Un temporizador por viga: editar otra viga antes de que venza no cancela el rediseño de la anterior
  const esperaEstribos = new Map<string, number>();
  const estribosConBarras = (id: string) => {
    window.clearTimeout(esperaEstribos.get(id));
    esperaEstribos.set(id, window.setTimeout(() => {
      esperaEstribos.delete(id);
      void rediseñarEstribos(id);
    }, 450));
  };
  const rediseñarEstribos = async (id: string) => {
    const s = get();
    const pl = s.disenos[id] as PayloadConBase | undefined;
    if (!pl?.detallado || modoBackend() !== "electron") return;
    const ed = s.ediciones[id] ?? {};
    const grupo = pl.grupo ?? [id];
    const reemplazar = (render: PayloadDiseno["estribos_render"], tramos: unknown[], base: EstribosBase | undefined) => {
      const det = pl.detallado as { tramos: Record<string, unknown>[] } & Record<string, unknown>;
      const nuevo: PayloadConBase = {
        ...pl, estribos_render: render, _estribosBase: base,
        detallado: { ...det, tramos: det.tramos.map((t, k) => ({ ...t, estribos: tramos[k] ?? t.estribos })) } as PayloadDiseno["detallado"],
      };
      set((q) => ({ disenos: { ...q.disenos, ...Object.fromEntries(grupo.map((k) => [k, nuevo])) } }));
    };
    if (!Object.keys(ed).length) {
      if (pl._estribosBase) reemplazar(pl._estribosBase.render, pl._estribosBase.tramos, undefined);
      return;
    }
    const rec = recalcularCapacidad(pl, ed, s.edicionesEstribos[id] ?? {});
    const prohibidas: ArmadoFijo["prohibidas"] = [
      ...pl.apoyos_render.flatMap((a) => (["sup", "inf"] as const).map((cara) => ({ cara, apoyo_idx: a.apoyo_idx }))),
      ...pl.tramos_render.map((_, k) => ({ cara: "inf" as const, tramo_idx: k })),
    ];
    const fijo: ArmadoFijo = { barras: barrasParaMotor(rec.barras, ed, () => true), prohibidas };
    const v = vigaDe(s.edificio, id);
    if (!v || !s.edificio) return;
    const ids = idsGrupo(s.edificio, v, s.gruposPisos, s.gruposEjes);
    try {
      const sis = sistemasEspeciales(s.config, s.edificio);
      const pl2 = await (ids.length > 1 ? backend.disenarGrupo(ids, s.config, fijo, sis) : backend.disenarViga(id, s.config, fijo, sis));
      // Si mientras tanto cambiaron las ediciones o el diseño, este resultado ya no vale
      if (get().ediciones[id] !== ed || get().disenos[id] !== pl) return;
      const tramos2 = ((pl2.detallado as { tramos: Record<string, unknown>[] } | undefined)?.tramos ?? []).map((t) => t.estribos);
      const det = pl.detallado as { tramos: Record<string, unknown>[] };
      reemplazar(pl2.estribos_render, tramos2, pl._estribosBase ?? { render: pl.estribos_render, tramos: det.tramos.map((t) => t.estribos) });
      set({ mensaje: `${nombrePortico(v)}: estribos rediseñados con las barras editadas.` });
    } catch (e) {
      if (get().disenos[id] !== pl) return;
      set({ mensaje: `No se pudieron rediseñar los estribos: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  /**
   * Datos del plano de la viga activa para AutoCAD o .dxf: el motor CAD dibuja desde el payload, en el modelo físico como el
   * detallado en pantalla: apoyos y concreto con las caras reales (punto de inserción de ETABS, columnas movidas en planta,
   * muros unidos) y las barras y estribos (con las ediciones manuales) medidos desde esas caras, con las mismas medidas del diseño.
   */
  const payloadCad = (estilos?: EstilosCad, idViga?: string, tramo?: number): PayloadDiseno | null => {
    const { disenos, edificio, offsetsApoyos } = get();
    const id = idViga ?? get().vigaActiva;
    const pl = id ? disenos[id] : undefined;
    const v = vigaDe(edificio, id);
    if (!pl || !v) {
      set({ mensaje: "Seleccione y diseñe una viga antes de exportar el plano." });
      return null;
    }
    return {
      ...payloadPlanoViga(pl, v, edificio!, offsetsApoyos, get().ediciones[id!] ?? {}, get().edicionesEstribos[id!] ?? {}, get().montajeApagado[id!] ?? []),
      ...(estilos ? { estilos_cad: estilos } : {}),
      ...(tramo !== undefined ? { tramo_plano: tramo } : {}),
    } as PayloadDiseno;
  };
  /** Payloads del alcance pedido: la viga activa, uno de sus tramos o todas las vigas diseñadas. */
  const payloadsAlcance = (estilos: EstilosCad | undefined, alcance: AlcanceVigas): PayloadDiseno[] => {
    if (alcance.tipo === "todas") {
      const ids = Object.keys(get().disenos);
      if (!ids.length) { set({ mensaje: "No hay vigas diseñadas: use «Diseñar todo»." }); return []; }
      return ids.map((id) => payloadCad(estilos, id)).filter((q): q is PayloadDiseno => !!q);
    }
    const q = payloadCad(estilos, undefined, alcance.tipo === "tramo" ? alcance.tramo : undefined);
    return q ? [q] : [];
  };

  const guardarHistorial = (idViga: string) => {
    const { historial } = get();
    const h = historial[idViga] ?? { pasado: [], futuro: [] };
    return { ...historial, [idViga]: { pasado: [...h.pasado, instantanea(idViga)].slice(-50), futuro: [] } };
  };

  return {
    tema: leerTema(),
    colorArea: leerColorArea(),
    ...leerColores(),
    modo: modoBackend(),
    mensaje: "Listo. Conecte con ETABS o cargue el ejemplo.",
    ocupado: false,
    error: null,
    erroresVigas: {},
    edificio: null,
    edificioOriginal: null,
    seccionesExcluidas: [],
    nivel: "T1",
    filtroNiveles: "todos",
    visible: VISIBLE_INICIAL,
    vistas: [
      { id: "vista-1", tipo: "planta", visible: VISIBLE_INICIAL, nivel: null, eje: null },
      { id: "vista-2", tipo: "3d", visible: VISIBLE_3D_INICIAL, nivel: null, eje: null },
    ],
    vistaActiva: "vista-1",
    activarVista: (id) => set((s) => {
      const v = s.vistas.find((q) => q.id === id);
      return v ? activar(v, s) : {};
    }),
    setTipoVista: (tipo, eje) => {
      conVista();
      const s = get();
      // Con el detallado o la columna al frente se va a la vista que ya existe, sin perder ninguna
      if (s.pestanaIzq === "detallado" || s.pestanaIzq === "columna") {
        const ya = s.vistas.find((q) => q.tipo === tipo && (!eje || (q.eje?.eje === eje.eje && q.eje.direccion === eje.direccion)));
        if (ya) { set(activar(ya, s)); return; }
      }
      const id = s.vistas.some((q) => q.id === s.vistaActiva) ? s.vistaActiva : s.vistas[0].id;
      const vistas = s.vistas.map((q) => (q.id === id ? {
        ...q, tipo, eje: eje ?? q.eje, nivel: tipo === "elevacion" ? q.nivel : q.nivel ?? s.nivel,
        // Al pasar a 3D: sin extruir y con transparencia, como al abrirla
        ...(tipo === "3d" && q.tipo !== "3d" ? { visible: { ...q.visible, ext: false, trsp: true } } : {}),
      } : q));
      set({ vistas, ...activar(vistas.find((q) => q.id === id)!, s) });
    },
    nuevaVista: (tipo, eje) => set((s) => {
      const base = s.vistas.find((q) => q.id === s.vistaActiva);
      const t = tipo ?? base?.tipo ?? "planta";
      const visBase = base?.visible ?? VISIBLE_INICIAL;
      const v = crearVista(t, t === "3d" && base?.tipo !== "3d" ? { ...visBase, ext: false, trsp: true, etNiveles: false } : visBase, base?.nivel ?? s.nivel, eje ?? base?.eje ?? null);
      return { vistas: [...s.vistas, v], ...activar(v, s) };
    }),
    setCajaVista: (id, caja) => set((s) => ({ vistas: s.vistas.map((q) => (q.id === id ? { ...q, caja } : q)) })),
    toggleVisibleVista: (id, clave) => set((s) => {
      const v = s.vistas.find((q) => q.id === id);
      if (!v) return {};
      const visible = { ...VISIBLE_INICIAL, ...v.visible };
      visible[clave] = !visible[clave];
      return { vistas: s.vistas.map((q) => (q.id === id ? { ...q, visible } : q)), ...(s.vistaActiva === id ? { visible } : {}) };
    }),
    cerrarVista: (id) => set((s) => {
      const quedan = s.vistas.filter((q) => q.id !== id);
      // La última ventana del área de trabajo no se cierra
      if (!quedan.length && !s.detalladoAbierto && !s.columnaAbierta && !s.muroAbierto && !s.zapataAbierta && !s.franjaAbierta && !s.albanileriaAbierta && !s.escaleraAbierta) return {};
      if (s.vistaActiva !== id) return { vistas: quedan };
      return quedan.length ? { vistas: quedan, ...activar(quedan[quedan.length - 1], s) } : { vistas: quedan };
    }),
    modoDiseno: "vigas",
    elementoActivo: null,
    columnaAbierta: false,
    maximizarColumna: 0,
    muroAbierto: false,
    zapataAbierta: false,
    franjaAbierta: false,
    albanileriaAbierta: false,
    escaleraAbierta: false,
    vistasGuardadas: [],
    vistaDetalle: {
      cotas: true, secciones: false, despiece: false, diagramas: true,
      escala12: false, soloNoVerifica: false, verificarDeflexion: false, confinamiento: false,
    },
    pestanaIzq: "planta",
    detalladoAbierto: false,
    ejeElevacion: null,
    offsetsApoyos: {},
    columnaMovil: null,
    corteBarra: null,
    vigaActiva: null,
    vigaHover: null,
    disenos: {},
    resumen: {},
    ediciones: {},
    edicionesEstribos: {},
    montajeApagado: {},
    alternarMontaje: (apoyoIdx) => {
      const id = get().vigaActiva;
      if (!id) return;
      set((s) => {
        const lista = s.montajeApagado[id] ?? [];
        const nueva = lista.includes(apoyoIdx) ? lista.filter((q) => q !== apoyoIdx) : [...lista, apoyoIdx].sort((a, b) => a - b);
        return { historial: guardarHistorial(id), montajeApagado: { ...s.montajeApagado, [id]: nueva } };
      });
      sincronizarGrupo(id);
    },
    armadoFijo: {},
    lapizPrevio: {},
    lapizFuturo: {},
    proyecto: { ruta: null, nombre: null, cambios: false },
    progreso: null,
    ignoradas: {},
    alternarIgnorada: (idViga, id) => set((s) => {
      const lista = s.ignoradas[idViga] ?? [];
      return { ignoradas: { ...s.ignoradas, [idViga]: lista.includes(id) ? lista.filter((q) => q !== id) : [...lista, id] } };
    }),
    casosDeflexion: {},
    setCasoDeflexion: (idViga, tramoIdx, caso) => set((s) => ({
      casosDeflexion: { ...s.casosDeflexion, [idViga]: { ...s.casosDeflexion[idViga], [tramoIdx]: caso } },
    })),
    historial: {},
    config: { armado: CONFIG_INICIAL, sistema_x: "porticos", sistema_y: "porticos", recubrimiento_chata: 3 },
    gruposPisos: {},
    gruposEjes: {},
    modal: null,
    memoria: { tipo: "viga" },
    temaAyuda: null,

    setTema: (tema) => {
      try { localStorage.setItem("sb-tema", tema); } catch { /* sin almacenamiento */ }
      set({ tema });
    },
    visualizacion: VISUALIZACION_INICIAL,
    setColorArea: (colorArea) => {
      try { localStorage.setItem("sb-color-area", colorArea); } catch { /* sin almacenamiento */ }
      set({ colorArea });
    },
    // Elegir una paleta descarta los colores cambiados a mano
    setPaletaColores: (paletaColores) => { guardarColores(paletaColores, {}); set({ paletaColores, coloresPersonal: {} }); },
    setColorElemento: (k, color) => {
      const coloresPersonal = { ...get().coloresPersonal, [k]: color };
      guardarColores(get().paletaColores, coloresPersonal);
      set({ coloresPersonal });
    },
    setMensaje: (mensaje) => set({ mensaje }),

    inicializar: async () => {
      backend.alProgreso((m) => set({ progreso: m.hecho >= m.total ? null : m }));
      await ocupado("Conectando con el motor de diseño…", async () => {
        const armado = await backend.configDefault();
        // Los criterios del motor, con los diámetros sugeridos para el sistema del proyecto
        set((s) => ({ config: { ...s.config, armado: { ...s.config.armado, ...armado, ...diametrosVigaPorSistema(s.config) } } }));
        await useColumnStore.getState().inicializar();
        sistemaAColumnas(get().config);
      });
      await get().cargarModelo("demo");
    },

    cargarModelo: async (fuente, op = {}) => {
      const conAux = !!(op.usar_articulado_vg || op.usar_corregido_axiales);
      const ed = await ocupado(fuente === "demo" ? "Cargando modelo de ejemplo…"
        : conAux ? "Corriendo modelos auxiliares en ETABS (copias del .EDB); puede tardar varios minutos…"
        : "Importando modelo de ETABS (geometría y fuerzas)…",
        () => backend.cargarModelo(fuente, op));
      if (!ed) return false;
      useColumnStore.getState().reiniciar();
      // Lo agrupado y lo decidido por elemento solo siguen si se reimportó el mismo edificio; los típicos de ETABS solo se proponen
      const reimportado = mismoModelo(get().edificioOriginal, ed);
      useColumnStore.setState((s) => ({ config: { ...s.config, ...(reimportado ? { pisos_tipicos: gruposPisosVigentes(ed, s.config.pisos_tipicos ?? {}) }
        : { pisos_tipicos: {}, pisos_tipicos_columna: {}, tramos_pisos: [], secciones_uniformes: [] }) } }));
      const inf = ed.info ?? {};
      const avisos = inf.advertencias?.length ?? 0;
      const avisosMat = inf.avisos_materiales ?? [];
      // Modelo recién cargado: la 3D sin extruir y con transparencia (la planta no cambia)
      const vistaEtabs = (q: Vista): Partial<Visibilidad> => (q.tipo === "3d" ? { ext: false, trsp: true } : {});
      set({
        edificio: ed, edificioOriginal: ed, seccionesExcluidas: [], proyecto: { ruta: null, nombre: null, cambios: false },
        gruposPisos: reimportado ? gruposPisosVigentes(ed, get().gruposPisos) : {},
        gruposEjes: reimportado ? Object.fromEntries(Object.entries(get().gruposEjes).filter(([e]) => ed.vigas.some((v) => v.eje === e))) : {},
        ...(reimportado ? {} : { config: { ...get().config, nivel_gravedad: null, gravedad_vigas: {}, gravedad_tramos: {}, torsion_equil_tramos: {}, continuidad_apoyos: {} } }),
        nivel: ed.niveles[0].nombre, disenos: {}, resumen: {}, ediciones: {},
        edicionesEstribos: {}, montajeApagado: {}, armadoFijo: {}, lapizPrevio: {}, lapizFuturo: {}, erroresVigas: {}, ignoradas: {}, casosDeflexion: {}, historial: {}, vigaActiva: null, vigaHover: null, detalladoAbierto: false, pestanaIzq: "planta",
        ejeElevacion: null, offsetsApoyos: {}, columnaMovil: null, elementoActivo: null, columnaAbierta: false, muroAbierto: false, zapataAbierta: false, franjaAbierta: false, albanileriaAbierta: false, escaleraAbierta: false, modoDiseno: "vigas",
        visible: { ...get().visible, p: false },
        // De ETABS: dos ventanas, la planta a la izquierda y la 3D a la derecha (el escritorio se rearma al importar)
        ...(ed.fuente === "etabs" ? {
          vistas: [
            { id: "vista-1", tipo: "planta" as TipoVista, visible: { ...(get().vistas.find((q) => q.tipo === "planta")?.visible ?? VISIBLE_INICIAL), p: false }, nivel: ed.niveles[0].nombre, eje: null, caja: null },
            { id: "vista-2", tipo: "3d" as TipoVista, visible: VISIBLE_3D_INICIAL, nivel: ed.niveles[0].nombre, eje: null, caja: null },
          ],
          vistaActiva: "vista-1",
        } : {
          vistas: get().vistas.map((q) => ({ ...q, tipo: q.tipo === "elevacion" ? "planta" as TipoVista : q.tipo, nivel: ed.niveles[0].nombre, eje: null, caja: null, visible: { ...q.visible, p: false, ...vistaEtabs(q) } })),
        }),
        // Estado corto: qué se importó y si hay algo que revisar (f'c, advertencias)
        mensaje: ed.fuente === "demo"
          ? `Modelo de ejemplo · ${ed.vigas.length} pórticos`
          : (avisosMat.length ? `⚠ f'c: ${avisosMat.map((a) => a.charAt(0).toUpperCase() + a.slice(1)).join(" ")} ` : "") +
            `Importado de ETABS: ${ed.nombre} · ${ed.niveles.length} pisos · ${ed.vigas.length} pórticos · ${ed.columnas.length} columnas` +
            (avisos ? ` · ${avisos} advertencias` : ""),
      });
      conVista();
      return true;
    },

    // En vigas solo se recorren los pisos maestros: cada uno es la envolvente de su piso típico
    setNivel: (nivel) => {
      const { edificio, gruposPisos, modoDiseno } = get();
      set({ nivel: edificio && modoDiseno === "vigas" ? pisoMaestro(edificio, gruposPisos, nivel) : nivel });
    },
    moverNivel: (delta, maestro) => {
      const { edificio, nivel, gruposPisos, modoDiseno } = get();
      if (!edificio) return;
      const de = maestro ?? ((n: string) => (modoDiseno === "vigas" ? pisoMaestro(edificio, gruposPisos, n) : n));
      const lista = edificio.niveles.map((n) => n.nombre).filter((n) => de(n) === n);
      const j = Math.min(lista.length - 1, Math.max(0, lista.indexOf(de(nivel)) + delta));
      set({ nivel: lista[j] });
    },
    setFiltroNiveles: (filtroNiveles) => set({ filtroNiveles }),
    toggleVisible: (k) => {
      set((s) => {
        if (k === "p" && s.modoDiseno === "vigas") return {};   // la axial solo se muestra en columnas y muros
        const actual = { ...VISIBLE_INICIAL, ...s.visible };
        const visible = { ...actual, [k]: !actual[k] };
        // M33, V22 y P son excluyentes: se muestra un solo diagrama a la vez
        if (visible[k] && (k === "m33" || k === "v22" || k === "m22" || k === "v33" || k === "p")) {
          for (const otro of ["m33", "v22", "m22", "v33", "p"] as const) if (otro !== k) visible[otro] = false;
        }
        return { visible, vistas: s.vistas.map((q) => (q.id === s.vistaActiva ? { ...q, visible } : q)) };
      });
      // Ver el armado 3D no diseña nada: muestra lo ya diseñado; la vista 3D ofrece «Diseñar faltantes»
    },
    setModoDiseno: (pedido) => {
      get().aplicarModoDiseno(pedido);
      // Con albañilería, su diseño (inmediato) alimenta también la cimentación: cimientos corridos y sobrecimientos
      const s = get();
      if ((s.modoDiseno === "albanileria" || s.modoDiseno === "cimentacion") && usaAlbanileria(s.config) && s.edificio) {
        void import("./useAlbanileriaStore").then(({ useAlbanileriaStore, resultadoVigente }) => {
          const st = useAlbanileriaStore.getState();
          if (!resultadoVigente(st) && !st.calculando) {
            st.disenar().catch((e: unknown) => get().setMensaje(`No se pudo diseñar la albañilería: ${e instanceof Error ? e.message : String(e)}`));
          }
        });
      }
    },
    aplicarModoDiseno: (pedido) => set((actual) => {
      // Al salir de escaleras, con las ventanas que había antes de entrar (más las que se hubieran abierto)
      const vuelve = actual.modoDiseno === "escaleras" && pedido !== "escaleras";
      const previas = vuelve ? [...actual.vistasGuardadas, ...actual.vistas.filter((v) => !actual.vistasGuardadas.some((q) => q.id === v.id))] : actual.vistas;
      const s = vuelve ? { ...actual, vistas: previas.length ? previas : [crearVista("planta", VISIBLE_INICIAL, actual.nivel, null)] } : actual;
      // Un modo en desarrollo apagado (src/lib/funciones.ts) o que no es del sistema (albañilería) vuelve a vigas
      const modoDiseno: ModoDiseno = modoDisponible(pedido) && modoDelSistema(pedido, s.config) ? pedido : "vigas";
      // Un solo diseño a la vez: la pestaña del otro se cierra, sin borrar diseños ni ediciones
      const detalladoAbierto = s.detalladoAbierto && modoDiseno === "vigas";
      const columnaAbierta = s.columnaAbierta && modoDiseno === "columnas";
      const muroAbierto = s.muroAbierto && modoDiseno === "placas";
      const zapataAbierta = s.zapataAbierta && modoDiseno === "cimentacion";
      const franjaAbierta = s.franjaAbierta && modoDiseno === "losas";
      const albanileriaAbierta = s.albanileriaAbierta && modoDiseno === "albanileria";
      const escaleraAbierta = modoDiseno === "escaleras";      // los tramos no salen del modelo: su panel es todo el modo
      const cerrada = (s.pestanaIzq === "detallado" && !detalladoAbierto) || (s.pestanaIzq === "columna" && !columnaAbierta)
        || (s.pestanaIzq === "muro" && !muroAbierto) || (s.pestanaIzq === "zapata" && !zapataAbierta) || (s.pestanaIzq === "franja" && !franjaAbierta)
        || (s.pestanaIzq === "albanileria" && !albanileriaAbierta) || (s.pestanaIzq === "escalera" && !escaleraAbierta);
      // Losas y cimentación se diseñan en planta: al entrar queda una sola ventana, la planta (la del piso o la de la base),
      // en todo el escritorio; las demás se cierran y se pueden volver a abrir, ya en el contexto del modo. Columnas y
      // placas: con una planta al frente (si no hay ninguna, se abre una al lado)
      const cambia = modoDiseno !== s.modoDiseno;
      const soloPlanta = (modoDiseno === "losas" || modoDiseno === "cimentacion") && cambia;
      const activa = s.vistas.find((q) => q.id === s.vistaActiva) ?? s.vistas[0];
      const planta = activa?.tipo === "planta" ? activa : s.vistas.find((q) => q.tipo === "planta");
      const vistasPlanta = soloPlanta ? [planta ?? { ...activa, tipo: "planta" as TipoVista, eje: null, visible: VISIBLE_INICIAL }]
        : (modoDiseno === "columnas" || modoDiseno === "placas") && cambia && !planta ? [...s.vistas, crearVista("planta", VISIBLE_INICIAL, s.nivel, null)]
        : null;
      const alFrente = vistasPlanta ? (soloPlanta ? vistasPlanta[0] : vistasPlanta[vistasPlanta.length - 1])
        : (modoDiseno === "columnas" || modoDiseno === "placas") && cambia ? planta : undefined;
      return {
        modoDiseno, elementoActivo: null, vigaHover: null, columnaMovil: null, detalladoAbierto, columnaAbierta, muroAbierto, zapataAbierta, franjaAbierta, albanileriaAbierta, escaleraAbierta,
        // Cimentación: al frente la planta, que pasa a mostrar la base del edificio
        ...(cerrada || modoDiseno === "cimentacion" ? { pestanaIzq: "planta" as PestanaIzq } : {}),
        visible: modoDiseno === "vigas" ? { ...s.visible, p: false } : s.visible,
        vistas: modoDiseno === "vigas" ? s.vistas.map((q) => ({ ...q, visible: { ...q.visible, p: false } })) : s.vistas,
        ...(vistasPlanta ? { vistas: vistasPlanta } : {}),
        ...(alFrente ? activar(alFrente, s) : {}),
        // Escaleras: se abre solo su detallador (no necesita el modelo); las vistas que había vuelven al salir del modo
        ...(escaleraAbierta ? { pestanaIzq: "escalera" as PestanaIzq, ...(cambia ? { vistas: [], vistasGuardadas: s.vistas } : {}) } : {}),
        // Estado corto y del mismo largo en todos los modos: el modo y qué abre su panel (escaleras ya entra en el suyo)
        mensaje: modoDiseno === "vigas" ? "Vigas · clic en un tramo"
          : modoDiseno === "columnas" ? "Columnas · clic en una columna"
          : modoDiseno === "placas" ? "Placas · clic en una placa"
          : modoDiseno === "cimentacion" ? "Cimentación · doble clic en una zapata"
          : modoDiseno === "losas" ? "Losas · clic en un paño"
          : modoDiseno === "escaleras" ? "Escaleras"
          : "Albañilería · clic en un muro",
      };
    }),
    seleccionarElemento: (clave) => {
      const { edificio, modoDiseno } = get();
      // ETABS numera barras y áreas por separado: la columna 16 y el muro 16 son elementos distintos
      const id = clave.slice(clave.indexOf(":") + 1);
      if (clave.startsWith("columna:")) {
        set((s) => ({ maximizarColumna: s.maximizarColumna + 1 }));
        void get().abrirColumna(id);
        return;
      }
      if (clave.startsWith("placa:") && modoDiseno === "placas") {
        const pl = edificio?.placas.find((p) => p.id === id);
        if (pl && (pl.material ?? "concreto") === "concreto") {
          set((s) => ({ maximizarColumna: s.maximizarColumna + 1 }));
          void get().abrirMuro(id);
          return;
        }
      }
      if (clave.startsWith("placa:") && modoDiseno === "albanileria" && edificio?.placas.find((p) => p.id === id)?.material === "albanileria") {
        void get().abrirAlbanileria(id);
        return;
      }
      const el = clave.startsWith("columna:") ? edificio?.columnas.find((c) => c.id === id) : edificio?.placas.find((p) => p.id === id);
      if (!el) return;
      const fuerzas = lineasFuerzas(el.fuerzas).join(" · ");
      set({ elementoActivo: clave, mensaje: `${el.label}${el.seccion ? ` · ${el.seccion}` : ""}${fuerzas ? ` · ${fuerzas}` : ""} · el diseño de ${NOMBRE_MODO[modoDiseno]} no está disponible en esta app.` });
    },
    toggleVistaDetalle: (k) => set((s) => ({ vistaDetalle: { ...s.vistaDetalle, [k]: !s.vistaDetalle[k] } })),
    abrirColumna: async (id) => {
      const { edificioOriginal } = get(), col = get().edificio?.columnas.find((c) => c.id === id);
      const { idsConfinamiento } = await import("./useAlbanileriaStore");
      if (idsConfinamiento().has(id)) {                      // la diseña Albañilería (E.070), no flexocompresión
        set({ mensaje: `${col?.label ?? id} (${col?.nivel ?? ""}): columna de confinamiento; su diseño está en Albañilería (E.070 27.3).` });
        return;
      }
      // Al abrir el panel, la sección se ve en ARMADO (la vista de trabajo); AUTOCAD se elige después
      if (!get().columnaAbierta) useColumnStore.getState().setCapaSeccion("armado");
      void useSeccionColumnaStore.getState().abrir(null);      // se ve la columna del modelo, no una sección dibujada
      set({ columnaAbierta: true, pestanaIzq: "columna", elementoActivo: `columna:${id}`, ...(col?.nivel ? { nivel: col.nivel } : {}) });
      try {
        const r = await useColumnStore.getState().seleccionar(id);
        if (r && get().edificioOriginal === edificioOriginal) {
          // «C7 (T1) · C30X60 · D/C 0.62 · Cumple · Bottom»: el patrón de placas y vigas, con la sección del modelo y el
          // extremo que manda como en ETABS
          set({ mensaje: `${r.label} (${r.nivel}) · ${r.seccion_etabs || r.seccion.designacion} · ` +
            `D/C ${r.estado.dc_max.toFixed(2)} · ${estadoColumna(r).texto} · ${r.extremo === "inf" ? "Bottom" : "Top"}` });
        }
      } catch (e) {
        set({ mensaje: `Columna ${col?.label ?? id}: ${e instanceof Error ? e.message : String(e)}` });
      }
    },
    abrirMuro: async (idPlaca) => {
      const pl = get().edificio?.placas.find((p) => p.id === idPlaca);
      if (!pl) return;
      const nivel = pl.nivel ?? get().nivel, { edificioOriginal } = get();
      const idMuro = `${nivel}|${pl.label}`;
      // El pier entero (todos sus paños) queda activo en la planta y la 3D
      const abierto = get().muroAbierto;
      set({ muroAbierto: true, pestanaIzq: "muro", elementoActivo: clavePierDe(get().edificio?.placas ?? [], idPlaca), nivel });
      const { useMuroStore, dcPlaca, estadoPlaca } = await import("./useMuroStore");
      if (get().edificioOriginal !== edificioOriginal) return;   // se abrió otro modelo
      if (!abierto) useMuroStore.getState().setModoLienzo("armado");   // al abrir: BORDES · Estribos (el armado)
      await useMuroStore.getState().seleccionar(idMuro);
      if (get().edificioOriginal !== edificioOriginal) return;   // se abrió otro modelo
      const ms = useMuroStore.getState();
      const r = ms.resultados[idMuro];
      // Estado como el de columnas: «P1 (T1) · D/C 0.65 · Cumple» o «… · No cumple: cortante»
      set({ mensaje: r ? `${pl.label} (${nivel}) · D/C ${dcPlaca(r).toFixed(2)} · ${estadoPlaca(r)}` : `${pl.label} (${nivel}): ${ms.errores[idMuro] || "sin diseño"}` });
    },
    abrirZapata: () => set({ zapataAbierta: true, pestanaIzq: "zapata" }),
    abrirFranja: () => set({ franjaAbierta: true, pestanaIzq: "franja" }),
    abrirAlbanileria: async (idPlaca) => {
      const pl = idPlaca ? get().edificio?.placas.find((p) => p.id === idPlaca) : undefined;
      const nivel = pl?.nivel ?? get().nivel;
      // Un muro elegido en la planta o la 3D: su diseñador ocupa todo el escritorio, como columnas y placas
      set((s) => ({ albanileriaAbierta: true, pestanaIzq: "albanileria", ...(pl ? { elementoActivo: clavePierDe(s.edificio?.placas ?? [], pl.id), nivel, maximizarColumna: s.maximizarColumna + 1 } : {}) }));
      const { useAlbanileriaStore, resultadoVigente } = await import("./useAlbanileriaStore");
      const st = useAlbanileriaStore.getState();
      if (pl) st.setMuroActivo(`${nivel}|${pl.label}`);
      if (resultadoVigente(st)) return;
      try { set({ mensaje: await st.disenar() }); } catch (e) { set({ mensaje: `No se pudo diseñar la albañilería: ${e instanceof Error ? e.message : String(e)}` }); }
    },
    setPestanaIzq: (pestanaIzq) => set({ pestanaIzq }),
    cerrarPestana: (p) => {
      if (p === "zapata") set({ zapataAbierta: false, pestanaIzq: "planta" });
      else if (p === "franja") set({ franjaAbierta: false, pestanaIzq: "planta" });
      else if (p === "albanileria") set({ albanileriaAbierta: false, pestanaIzq: "planta" });
      else if (p === "escalera") set({ escaleraAbierta: false, pestanaIzq: "planta" });
      else if (p === "muro") set({ muroAbierto: false, pestanaIzq: get().detalladoAbierto ? "detallado" : get().columnaAbierta ? "columna" : "planta" });
      else if (p === "columna") set({ columnaAbierta: false, pestanaIzq: get().detalladoAbierto ? "detallado" : "planta" });
      else if (p === "detallado") set({ detalladoAbierto: false, pestanaIzq: get().columnaAbierta ? "columna" : "planta" });
      conVista();
    },
    abrirVista3D: () => get().setTipoVista("3d"),
    setVigaHover: (vigaHover) => set({ vigaHover }),

    seleccionarViga: async (idPedido, abrirDetalle = true) => {
      const { edificio, edificioOriginal, disenos, config, gruposPisos, gruposEjes } = get();
      const vp = vigaDe(edificio, idPedido);
      if (!edificio || !vp) return;
      // Un pórtico de un grupo típico se abre como su representante (piso maestro): es el mismo diseño
      const id = representanteViga(edificio, vp, gruposPisos, gruposEjes, config);
      const v = vigaDe(edificio, id)!;
      if (get().modo === "navegador" && edificio.fuente === "etabs") {
        set({ vigaActiva: id, nivel: v.nivel, mensaje: `${nombrePortico(v)}: el diseño de pórticos de ETABS requiere la app de escritorio (motor Python).` });
        return;
      }
      set({ vigaActiva: id, nivel: v.nivel, ...(abrirDetalle ? { detalladoAbierto: true, pestanaIzq: "detallado" } : {}) });
      // Con su diseño guardado (otro clic, después de «Diseñar todo»), la barra de estado pasa igual a esta viga
      if (disenos[id]) { set({ mensaje: estadoViga(get(), id) }); return; }
      const ids = idsGrupo(edificio, v, gruposPisos, gruposEjes);
      const fijo = get().armadoFijo[id];
      const pl = await ocupado(`Diseñando ${nombrePortico(v)}…`, () =>
        ids.length > 1 ? backend.disenarGrupo(ids, config, fijo, sistemasEspeciales(config, edificio)) : backend.disenarViga(id, config, fijo, sistemasEspeciales(config, edificio)));
      if (get().edificioOriginal !== edificioOriginal) return;   // se abrió otro modelo: este diseño es del anterior
      if (!pl) { set((s) => ({ erroresVigas: { ...s.erroresVigas, [id]: s.error ?? "error del motor" } })); return; }
      if (get().erroresVigas[id]) set((s) => { const e = { ...s.erroresVigas }; delete e[id]; return { erroresVigas: e }; });
      const nuevos: Record<string, PayloadDiseno> = {};
      const nuevosRes: Record<string, ResumenDisenoViga> = {};
      (pl.grupo ?? [id]).forEach((k) => {
        nuevos[k] = pl;
        nuevosRes[k] = {
          id_viga: k,
          aprobado: pl.resumen_diseno.aprobado,
          fallan: pl.resumen_diseno.resumen_verificaciones.fallan,
          total: pl.resumen_diseno.resumen_verificaciones.total,
          advertencias: pl.resumen_diseno.advertencias.length,
        };
      });
      set((s) => {
        const disenos = { ...s.disenos, ...nuevos };
        return { disenos, resumen: { ...s.resumen, ...nuevosRes }, mensaje: estadoViga({ ...s, disenos }, id) };
      });
    },

    moverViga: (delta) => {
      const { edificio, vigaActiva, vistaDetalle, gruposPisos, gruposEjes, config } = get();
      if (!edificio || !vigaActiva) return;
      // Solo los pórticos que se diseñan: los representantes de cada grupo típico
      const lista = edificio.vigas.filter((v) => representanteViga(edificio, v, gruposPisos, gruposEjes, config) === v.id_viga);
      const n = lista.length;
      const i = lista.findIndex((v) => v.id_viga === vigaActiva);
      if (!vistaDetalle.soloNoVerifica) {
        const j = (i + delta + n) % n;
        void get().seleccionarViga(lista[j].id_viga);
        return;
      }
      const fallaViga = (id: string): boolean => vigaNoVerifica(get(), id);
      for (let paso = 1; paso <= n; paso++) {
        const idx = (i + delta * paso + n * 2) % n;
        const cand = lista[idx].id_viga;
        if (fallaViga(cand)) {
          void get().seleccionarViga(cand);
          return;
        }
      }
      set({ mensaje: "Filtro «No verifica»: no hay otros pórticos diseñados que fallen. Use «Diseñar todo» (▶) para evaluar el edificio." });
    },

    setGravedadViga: async (id, soloGravedad) => {
      const { config, edificio } = get();
      const v = vigaDe(edificio, id);
      if (!v || !edificio) return;
      // A todo su piso típico y su grupo de diseño, como las marcas de tramo (destinos antes de cambiar la configuración:
      // después el grupo ya está partido). Solo se guarda lo que se aparta de la regla automática (nivel o viga chata)
      const destinos = destinosTipicos(id);
      const gravedad = { ...(config.gravedad_vigas ?? {}) };
      destinos.forEach((k) => {
        const o = vigaDe(edificio, k);
        if (!o) return;
        if (soloGravedad === (motivoAutomatico(config, edificio, o) !== null)) delete gravedad[k];
        else gravedad[k] = soloGravedad;
      });
      await rediseñarConReglas(id, destinos, { gravedad_vigas: gravedad },
        `${nombrePortico(v)}: ${soloGravedad ? "solo por gravedad (sin requisitos sísmicos del cap. 21)" : "diseño sísmico de su dirección"}`);
    },

    setGravedadTramo: async (id, tramoIdx, soloGravedad) => {
      await get().marcarTramo("gravedad_tramos", id, tramoIdx, soloGravedad,
        soloGravedad ? "solo por gravedad (sin requisitos sísmicos del cap. 21)" : "diseño sísmico de su dirección");
    },

    setTorsionTramo: async (id, tramoIdx, equilibrio) => {
      await get().marcarTramo("torsion_equil_tramos", id, tramoIdx, equilibrio,
        equilibrio ? "torsión de equilibrio, torsor completo (E.060 11.6.2.1)" : "torsión de compatibilidad, Tu ≤ ϕTcr (E.060 11.6.2.2)");
    },

    marcarTramo: async (clave, id, tramoIdx, marcado, texto) => {
      const v = vigaDe(get().edificio, id);
      if (!v) return;
      const destinos = destinosTipicos(id);
      const todos = { ...(get().config[clave] ?? {}) };
      destinos.forEach((k) => {
        const lista = new Set(todos[k] ?? []);
        if (marcado) lista.add(tramoIdx); else lista.delete(tramoIdx);
        if (lista.size) todos[k] = [...lista].sort((a, b) => a - b); else delete todos[k];
      });
      await rediseñarConReglas(id, destinos, { [clave]: todos }, `${nombrePortico(v)}, tramo ${tramoIdx + 1}: ${texto}`);
    },

    setContinuidadApoyo: async (id, apoyoIdx, acero, pasa) => {
      const v = vigaDe(get().edificio, id);
      if (!v) return;
      const destinos = destinosTipicos(id);
      // Lo que coincide con «Placas interiores» no se guarda: sigue a la opción general
      const porDefecto = get().config.armado.anclaje_placas === "corrido";
      const todos = { ...(get().config.continuidad_apoyos ?? {}) };
      destinos.forEach((k) => {
        const apoyos = { ...(todos[k] ?? {}) };
        const propio: ContinuidadApoyo = { ...(apoyos[apoyoIdx] ?? {}) };
        if (pasa === porDefecto) delete propio[acero]; else propio[acero] = pasa;
        if (Object.keys(propio).length) apoyos[apoyoIdx] = propio; else delete apoyos[apoyoIdx];
        if (Object.keys(apoyos).length) todos[k] = apoyos; else delete todos[k];
      });
      const ap = v.viga.apoyos[apoyoIdx];
      await rediseñarConReglas(id, destinos, { continuidad_apoyos: todos },
        `${nombrePortico(v)}, ${ap?.label ?? "apoyo"}: ${acero === "corrida" ? `acero corrido ${pasa ? "continuo" : "anclado"}` : `bastones ${pasa ? "continuos" : "anclados"}`}`);
    },

    redisenarActiva: async () => {
      const id = get().vigaActiva;
      if (!id) return;
      set((s) => {
        const d = { ...s.disenos };
        delete d[id];
        return { disenos: d };
      });
      await get().seleccionarViga(id);
    },

    completarArmado: async () => {
      const id = get().vigaActiva;
      const pl = id ? get().disenos[id] : undefined;
      if (!id || !pl) {
        set({ mensaje: "Lápiz mágico: seleccione y diseñe una viga primero." });
        return;
      }
      if (modoBackend() !== "electron") {
        set({ mensaje: "Lápiz mágico: completar el diseño usa el motor Python y requiere la app de escritorio." });
        return;
      }
      const ed = get().ediciones[id] ?? {};
      const previo = get().armadoFijo[id];
      if (!Object.keys(ed).length && !previo) {
        set({ mensaje: "Lápiz mágico: cambie primero alguna barra (corrida, bastón o balancín); el resto se diseña alrededor de sus cambios." });
        return;
      }
      // Lo quitado (cantidad 0) no vuelve: su zona queda sin bastón o balancín y la cubren las otras barras
      const prohibidas = [...(previo?.prohibidas ?? [])];
      pl.barras_despiece.forEach((b) => {
        if (ed[b.id_barra]?.cantidad !== 0 || b.tipo.startsWith("CORRIDA")) return;
        const z = b.apoyo_idx !== null ? { cara: b.cara, apoyo_idx: b.apoyo_idx } : b.tramo_idx !== null ? { cara: b.cara, tramo_idx: b.tramo_idx } : null;
        if (z && !prohibidas.some((q) => q.cara === z.cara && q.apoyo_idx === z.apoyo_idx && q.tramo_idx === z.tramo_idx)) prohibidas.push(z);
      });
      const enZonaProhibida = (b: BarraDespiece): boolean => !b.tipo.startsWith("CORRIDA") && prohibidas.some((z) => z.cara === b.cara &&
        ((z.apoyo_idx != null && z.apoyo_idx === b.apoyo_idx) || (z.tramo_idx != null && b.apoyo_idx === null && z.tramo_idx === b.tramo_idx)));
      // Fijas: lo editado o agregado, lo fijado en una pasada anterior y lo que el usuario dejó junto a una barra que quitó
      const rec = recalcularCapacidad(pl, ed, get().edicionesEstribos[id] ?? {});
      const barras = barrasParaMotor(rec.barras, ed, (b) => !!ed[b.id_barra] || !!b.fija || enZonaProhibida(b));
      const fijo: ArmadoFijo = { barras, prohibidas };
      const grupo = pl.grupo ?? [id], { edificioOriginal } = get();
      const antes = { disenos: get().disenos, ediciones: get().ediciones, armadoFijo: get().armadoFijo, historial: get().historial };
      // Para «Deshacer»: lo de cada pórtico del grupo tal como estaba antes del lápiz
      const antesLapiz: InstantaneaLapiz = { disenos: {}, ediciones: {}, armadoFijo: {}, historial: {} };
      grupo.forEach((k) => {
        if (antes.disenos[k]) antesLapiz.disenos[k] = antes.disenos[k];
        antesLapiz.ediciones[k] = antes.ediciones[k] ?? {};
        antesLapiz.armadoFijo[k] = antes.armadoFijo[k];
        antesLapiz.historial[k] = antes.historial[k];
      });
      // Las ediciones de barras pasan al armado fijo; las de estribos se conservan. El deshacer no cruza un rediseño.
      set((s) => {
        const disenos = { ...s.disenos }, ediciones = { ...s.ediciones }, armadoFijo = { ...s.armadoFijo }, historial = { ...s.historial };
        grupo.forEach((k) => { delete disenos[k]; ediciones[k] = {}; armadoFijo[k] = fijo; delete historial[k]; });
        return { disenos, ediciones, armadoFijo, historial };
      });
      await get().seleccionarViga(id);
      if (get().edificioOriginal !== edificioOriginal) return;
      const nuevo = get().disenos[id];
      if (!nuevo) {
        set({ ...antes, mensaje: `Lápiz mágico: no se pudo completar el diseño; se restauró el armado anterior. ${get().error ?? ""}` });
        return;
      }
      const rv = nuevo.resumen_diseno.resumen_verificaciones;
      set((s) => ({
        lapizPrevio: { ...s.lapizPrevio, ...Object.fromEntries(grupo.map((k) => [k, antesLapiz])) },
        mensaje: `Lápiz mágico: ${barras.length} barra(s) fijada(s)` + (prohibidas.length ? `, ${prohibidas.length} zona(s) sin bastón/balancín` : "") +
          ` · resto rediseñado · ${rv.cumplen}/${rv.cumplen + rv.fallan} verificaciones · Ctrl+Z para volver`,   // sin avisos, como estadoViga
      }));
    },

    disenarTodo: async (nivel) => {
      const { edificio, edificioOriginal, config, gruposPisos, gruposEjes } = get();
      if (!edificio) { set({ mensaje: "Importe un modelo de ETABS o abra un proyecto para diseñar." }); return; }
      if (get().ocupado) return;
      const vigas = nivel ? edificio.vigas.filter((v) => v.nivel === nivel) : edificio.vigas;
      if (!vigas.length) {
        set({ mensaje: `El nivel ${nivel} no tiene vigas.` });
        return;
      }
      if (get().modo === "navegador" && edificio.fuente === "etabs") {
        set({ mensaje: "Diseñar el modelo de ETABS requiere la app de escritorio (motor Python)." });
        return;
      }
      const t0 = performance.now();
      const res = await ocupado(`Diseñando ${vigas.length} pórticos${nivel ? ` del nivel ${nivel}` : ""}…`, () =>
        backend.disenarTodo(vigas.map((v) => v.id_viga), config, gruposDiseno(edificio, gruposPisos, gruposEjes), sistemasEspeciales(config, edificio)));
      if (!res || get().edificioOriginal !== edificioOriginal) return;
      // Un nivel actualiza solo sus pórticos (y los de sus grupos típicos); el resto conserva su resumen
      const resumen = { ...(nivel ? get().resumen : {}), ...Object.fromEntries(res.map((r) => [r.id_viga, r])) };
      const fallan = res.filter((r) => !r.aprobado).length;
      const corr = res[0]?.corridas;
      set({
        resumen,
        mensaje: `${res.length} pórticos${nivel ? ` (nivel ${nivel})` : ""} · ${((performance.now() - t0) / 1000).toFixed(1)} s · ` +
          (corr ? `corridas ${corr.sup}, ${corr.inf} · ` : "") +
          (fallan ? `${fallan} pórticos no verifican` : "todos verifican"),
      });
    },

    editarBarra: (idBarra, e, opciones) => {
      const id = get().vigaActiva;
      if (!id) return;
      set((s) => ({
        // Un arrastre guarda un solo paso de «Deshacer» (el primero), no uno por cuadro
        ...(opciones?.historial === false ? {} : { historial: guardarHistorial(id) }),
        ediciones: { ...s.ediciones, [id]: { ...(s.ediciones[id] ?? {}), [idBarra]: e } },
      }));
      sincronizarGrupo(id);
      estribosConBarras(id);
    },
    quitarEdicion: (idBarra) => {
      const id = get().vigaActiva;
      if (!id || !get().ediciones[id]?.[idBarra]) return;
      set((s) => {
        const resto = { ...(s.ediciones[id] ?? {}) };
        delete resto[idBarra];
        return { historial: guardarHistorial(id), ediciones: { ...s.ediciones, [id]: resto } };
      });
      sincronizarGrupo(id);
      estribosConBarras(id);
    },
    editarEstribo: (tramoIdx, e) => {
      const id = get().vigaActiva;
      if (!id) return;
      set((s) => ({
        historial: guardarHistorial(id),
        edicionesEstribos: { ...s.edicionesEstribos, [id]: { ...(s.edicionesEstribos[id] ?? {}), [tramoIdx]: e } },
      }));
      sincronizarGrupo(id);
    },
    quitarEdicionEstribo: (tramoIdx) => {
      const id = get().vigaActiva;
      if (!id || !get().edicionesEstribos[id]?.[tramoIdx]) return;
      set((s) => {
        const resto = { ...(s.edicionesEstribos[id] ?? {}) };
        delete resto[tramoIdx];
        return { historial: guardarHistorial(id), edicionesEstribos: { ...s.edicionesEstribos, [id]: resto } };
      });
      sincronizarGrupo(id);
    },
    restablecerEdiciones: () => {
      const id = get().vigaActiva;
      if (!id) return;
      set((s) => {
        // También descarta el armado fijado con el lápiz mágico: el rediseño vuelve a la propuesta del programa
        const armadoFijo = { ...s.armadoFijo };
        (s.disenos[id]?.grupo ?? [id]).forEach((k) => delete armadoFijo[k]);
        return {
          historial: guardarHistorial(id),
          ediciones: { ...s.ediciones, [id]: {} },
          edicionesEstribos: { ...s.edicionesEstribos, [id]: {} },
          montajeApagado: { ...s.montajeApagado, [id]: [] },
          armadoFijo,
        };
      });
      sincronizarGrupo(id);
      estribosConBarras(id);
    },
    deshacer: () => {
      const id = get().vigaActiva;
      const h = id ? get().historial[id] : undefined;
      // Sin ediciones que deshacer después del lápiz mágico: se vuelve al armado de antes del lápiz
      const lapiz = id ? get().lapizPrevio[id] : undefined;
      if (id && lapiz && (!h || h.pasado.length === 0)) {
        set((s) => {
          const disenos = { ...s.disenos }, ediciones = { ...s.ediciones }, armadoFijo = { ...s.armadoFijo }, historial = { ...s.historial };
          const lapizPrevio = { ...s.lapizPrevio };
          const actual: InstantaneaLapiz = { disenos: {}, ediciones: {}, armadoFijo: {}, historial: {} };
          Object.keys(lapiz.ediciones).forEach((k) => {
            if (s.disenos[k]) actual.disenos[k] = s.disenos[k];
            actual.ediciones[k] = s.ediciones[k] ?? {};
            actual.armadoFijo[k] = s.armadoFijo[k];
            actual.historial[k] = s.historial[k];
          });
          Object.keys(lapiz.ediciones).forEach((k) => {
            if (lapiz.disenos[k]) disenos[k] = lapiz.disenos[k]; else delete disenos[k];
            ediciones[k] = lapiz.ediciones[k];
            const af = lapiz.armadoFijo[k];
            if (af) armadoFijo[k] = af; else delete armadoFijo[k];
            const hk = lapiz.historial[k];
            if (hk) historial[k] = hk; else delete historial[k];
            delete lapizPrevio[k];
          });
          const lapizFuturo = { ...s.lapizFuturo };
          Object.keys(lapiz.ediciones).forEach((k) => { lapizFuturo[k] = { lapiz: actual, historial: historial[k], diseno: disenos[k] }; });
          return { disenos, ediciones, armadoFijo, historial, lapizPrevio, lapizFuturo, mensaje: "Lápiz mágico deshecho: se volvió al armado anterior (Ctrl+Y lo rehace)." };
        });
        return;
      }
      if (!id || !h || h.pasado.length === 0) return;
      const previo = h.pasado[h.pasado.length - 1];
      const act = instantanea(id);
      set((s) => ({
        ediciones: { ...s.ediciones, [id]: previo.barras },
        edicionesEstribos: { ...s.edicionesEstribos, [id]: previo.estribos },
        montajeApagado: { ...s.montajeApagado, [id]: previo.montaje ?? [] },
        historial: { ...s.historial, [id]: { pasado: h.pasado.slice(0, -1), futuro: [act, ...h.futuro] } },
      }));
      sincronizarGrupo(id);
      estribosConBarras(id);
    },
    rehacer: () => {
      const id = get().vigaActiva;
      const h = id ? get().historial[id] : undefined;
      // Sin ediciones que rehacer: se rehace el lápiz mágico deshecho, si la viga no cambió desde entonces
      if (id && (!h || h.futuro.length === 0) && lapizRehacible(get(), id)) {
        const { lapiz } = get().lapizFuturo[id];
        set((s) => {
          const disenos = { ...s.disenos }, ediciones = { ...s.ediciones }, armadoFijo = { ...s.armadoFijo }, historial = { ...s.historial };
          const lapizPrevio = { ...s.lapizPrevio }, lapizFuturo = { ...s.lapizFuturo };
          const antes: InstantaneaLapiz = { disenos: {}, ediciones: {}, armadoFijo: {}, historial: {} };
          Object.keys(lapiz.ediciones).forEach((k) => {
            if (s.disenos[k]) antes.disenos[k] = s.disenos[k];
            antes.ediciones[k] = s.ediciones[k] ?? {};
            antes.armadoFijo[k] = s.armadoFijo[k];
            antes.historial[k] = s.historial[k];
          });
          Object.keys(lapiz.ediciones).forEach((k) => {
            if (lapiz.disenos[k]) disenos[k] = lapiz.disenos[k]; else delete disenos[k];
            ediciones[k] = lapiz.ediciones[k];
            const af = lapiz.armadoFijo[k];
            if (af) armadoFijo[k] = af; else delete armadoFijo[k];
            const hk = lapiz.historial[k];
            if (hk) historial[k] = hk; else delete historial[k];
            lapizPrevio[k] = antes;
            delete lapizFuturo[k];
          });
          return { disenos, ediciones, armadoFijo, historial, lapizPrevio, lapizFuturo, mensaje: "Lápiz mágico rehecho." };
        });
        return;
      }
      if (!id || !h || h.futuro.length === 0) return;
      const sig = h.futuro[0];
      const act = instantanea(id);
      set((s) => ({
        ediciones: { ...s.ediciones, [id]: sig.barras },
        edicionesEstribos: { ...s.edicionesEstribos, [id]: sig.estribos },
        montajeApagado: { ...s.montajeApagado, [id]: sig.montaje ?? [] },
        historial: { ...s.historial, [id]: { pasado: [...h.pasado, act], futuro: h.futuro.slice(1) } },
      }));
      sincronizarGrupo(id);
      estribosConBarras(id);
    },

    aplicarConfig: async (nueva) => {
      const antes = get().config;
      // Los diámetros sugeridos por sistema ya los propuso la ventana al cambiarlo (Parámetros de diseño)
      const config = nueva;
      set({ config, disenos: {}, resumen: {}, modal: null });
      if (antes.sistema_x !== config.sistema_x || antes.sistema_y !== config.sistema_y) sistemaAColumnas(config);
      // R e irregularidad: tope de Mn/Mua y δu de las placas; sus diseños quedan pendientes
      const sismo = (c: ConfigProyecto) => [rDireccion(c, "X"), rDireccion(c, "Y"), c.irregular === true].join("|");
      if (sismo(antes) !== sismo(config)) {
        const { useMuroStore } = await import("./useMuroStore");
        useMuroStore.setState((s) => ({ pendiente: { ...s.pendiente, ...Object.fromEntries(Object.keys(s.resultados).map((k) => [k, true])) } }));
      }
      if (!modoDelSistema(get().modoDiseno, config)) get().setModoDiseno("vigas");   // ya no hay albañilería
      const id = get().vigaActiva;
      if (get().modo === "navegador") {
        set({ mensaje: "Modo navegador: los diseños son precalculados con la configuración por defecto. Use la app de escritorio para rediseñar." });
      }
      if (id) await get().seleccionarViga(id, false);
    },

    aplicarGrupos: async (gruposPisos, gruposEjes) => {
      const s = get(), ed = s.edificio;
      // Sin cambios: solo se cierra la ventana
      const igual = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
      if (igual(gruposPisos, s.gruposPisos) && igual(gruposEjes, s.gruposEjes)) { set({ modal: null }); return; }
      // Otra envolvente, otro armado: los diseños y ediciones de los pórticos cuyo grupo cambia ya no valen; los demás se conservan
      const config = ed ? decisionesDelMaestro(ed, gruposPisos, gruposEjes, s.config) : s.config;
      const tocadas = new Set((ed?.vigas ?? []).map((v) => v.id_viga).filter((k) => decisiones(config, k) !== decisiones(s.config, k)));
      const grupos = ed ? gruposDiseno(ed, gruposPisos, gruposEjes, config) : [];
      const claves = (gs: string[][]) => Object.fromEntries(gs.flatMap((g) => g.map((x) => [x, [...g].sort().join("|")])));
      const antes = claves(ed ? gruposDiseno(ed, s.gruposPisos, s.gruposEjes) : []), despues = claves(grupos);
      const cambia = (k: string) => tocadas.has(k) || (antes[k] ?? k) !== (despues[k] ?? k), sinDecidir = decisiones({ ...s.config, gravedad_vigas: {} }, "");
      const quedan = <T,>(r: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(r).filter(([k]) => !cambia(k)));
      const editados = new Set([...Object.keys(s.ediciones), ...Object.keys(s.edicionesEstribos), ...Object.keys(s.armadoFijo), ...Object.keys(s.montajeApagado)].filter(cambia)
        .concat([...tocadas].filter((k) => decisiones(s.config, k) !== sinDecidir)));
      if (editados.size && !window.confirm(`Cambian los grupos típicos: se pierden las ediciones de ${editados.size} pórtico(s). ¿Continuar?`)) return;
      set({
        config, gruposPisos, gruposEjes, disenos: quedan(s.disenos), resumen: quedan(s.resumen), ediciones: quedan(s.ediciones), edicionesEstribos: quedan(s.edicionesEstribos),
        montajeApagado: quedan(s.montajeApagado), armadoFijo: quedan(s.armadoFijo), lapizPrevio: quedan(s.lapizPrevio), lapizFuturo: quedan(s.lapizFuturo), historial: quedan(s.historial), modal: null,
        mensaje: grupos.length ? `${grupos.length} grupos típicos: ${grupos.reduce((a, g) => a + g.length, 0)} pórticos se diseñan con la envolvente de su grupo.` : "Sin pisos ni ejes típicos: cada pórtico se diseña aparte.",
      });
      const id = get().vigaActiva;
      if (id) await get().seleccionarViga(id, false);
    },

    enviarAutocad: async (estilos, alcance = { tipo: "viga" }) => {
      const datos = payloadsAlcance(estilos, alcance);
      if (!datos.length) return;
      const r = await ocupado("Enviando a AutoCAD: haga clic en el punto de inserción…",
        () => (datos.length > 1 ? backend.enviarAutocadVigas(datos) : backend.enviarAutocad(datos[0])));
      if (r) set({ mensaje: r.mensaje });
    },

    guardarDxf: async (estilos, alcance = { tipo: "viga" }) => {
      const datos = payloadsAlcance(estilos, alcance);
      if (!datos.length) return;
      const r = await ocupado("Generando el plano .dxf…", () => (datos.length > 1 ? backend.exportarDxfVigas(datos) : backend.exportarDxf(datos[0])));
      if (!r) return;
      if (!r.generado || !r.contenido) { set({ mensaje: r.mensaje }); return; }
      const nombre = `${(datos.length > 1 ? "Vigas" : vigaDe(get().edificio, get().vigaActiva)?.label ?? "viga").replace(/[\/:*?"<>|]/g, "_")}${alcance.tipo === "tramo" ? ` tramo ${alcance.tramo + 1}` : ""}.dxf`;
      const ruta = await backend.guardarArchivo(nombre, r.contenido, { nombre: "Dibujo DXF", extensiones: ["dxf"] });
      set({ mensaje: ruta ? `Plano guardado: ${ruta}` : "Guardado cancelado." });
    },

    abrirElevacion: (idViga) => {
      const { edificio, vigaActiva, vigaHover } = get();
      const v = vigaDe(edificio, idViga ?? vigaActiva ?? vigaHover);
      if (!v) {
        set({ mensaje: "Seleccione una viga en la planta para ver la elevación de su eje (doble clic sobre la viga)." });
        return;
      }
      // Doble clic en la planta: esa ventana se conserva y la elevación va en otra (o en la que ya hay)
      const eje = { eje: v.eje, direccion: v.direccion };
      set({ vigaActiva: v.id_viga, ejeElevacion: eje });
      const ya = get().vistas.find((q) => q.tipo === "elevacion");
      if (!ya) { get().nuevaVista("elevacion", eje); return; }
      const vistas = get().vistas.map((q) => (q.id === ya.id ? { ...q, eje } : q));
      set({ vistas, ...activar(vistas.find((q) => q.id === ya.id)!, get()) });
    },
    abrirElevacionEje: (eje, direccion) => get().setTipoVista("elevacion", { eje, direccion }),
    alternarColumnaMovil: (id) => set((s) => ({ columnaMovil: id !== null && s.columnaMovil !== id ? id : null })),
    moverColumna: (id, dx, dy, detalle) => set((s) => {
      const col = s.edificio?.columnas.find((c) => c.id === id);
      if (!col || !s.edificio) return {};
      const todos = s.filtroNiveles === "todos";
      const ids = todos ? s.edificio.columnas.filter((c) => Math.hypot(c.x - col.x, c.y - col.y) < 0.02).map((c) => c.id) : [id];
      const offsetsApoyos = { ...s.offsetsApoyos };
      ids.forEach((k) => {
        const o = offsetsApoyos[k] ?? { dx: 0, dy: 0 };
        offsetsApoyos[k] = { dx: Math.round((o.dx + dx) * 1e6) / 1e6, dy: Math.round((o.dy + dy) * 1e6) / 1e6 };   // sin residuos: 0 es su sitio
      });
      const n = offsetsApoyos[id];
      return {
        offsetsApoyos,
        mensaje: `${col.label} desplazada (Δx = ${n.dx.toFixed(3)} m, Δy = ${n.dy.toFixed(3)} m) ${todos ? `en todos los niveles (${ids.length})` : "solo en este nivel"}` +
          `${detalle ? `, alineada: ${detalle}` : ""}. Es para planos y vistas, no cambia el diseño. Para restablecerla: Editar > Restablecer columnas movidas.`,
      };
    }),
    restablecerApoyos: () => set({ offsetsApoyos: {}, mensaje: "Columnas restablecidas a su posición del modelo." }),
    abrirCorte: (corteBarra) => set({ corteBarra, modal: "corte" }),

    aplicarSeccionesExcluidas: (excluidas) => {
      const { edificioOriginal, vigaActiva } = get();
      if (!edificioOriginal) return;
      const ed = filtrarEdificioPorSecciones(edificioOriginal, new Set(excluidas));
      const sigue = ed.vigas.some((v) => v.id_viga === vigaActiva);
      set({
        seccionesExcluidas: excluidas, edificio: ed, modal: null,
        ...(sigue ? {} : { vigaActiva: null, detalladoAbierto: false, pestanaIzq: "planta" as PestanaIzq }),
        mensaje: excluidas.length
          ? `Secciones quitadas del modelo: ${excluidas.join(", ")} · ${ed.vigas.length} pórticos diseñables.`
          : `Todas las secciones activas · ${ed.vigas.length} pórticos diseñables.`,
      });
    },

    disenarFaltantes: async () => {
      const { edificio, edificioOriginal, config, gruposPisos, gruposEjes } = get();
      if (!edificio) return;
      if (get().modo === "navegador" && edificio.fuente === "etabs") {
        set({ mensaje: "Diseñar todas las vigas de ETABS requiere la app de escritorio (motor Python)." });
        return;
      }
      const faltan = edificio.vigas.filter((v) => !get().disenos[v.id_viga]);
      if (!faltan.length) return;
      enCurso += 1;
      set({ ocupado: true, error: null });
      const total = edificio.vigas.length, sis = sistemasEspeciales(config, edificio);
      // Una tarea por pórtico o grupo típico
      const vistas = new Set<string>(), tareas: { id: string; ids: string[]; fijo?: ArmadoFijo }[] = [];
      for (const v of faltan) {
        if (vistas.has(v.id_viga)) continue;   // va en el grupo típico de otra
        const ids = idsGrupo(edificio, v, gruposPisos, gruposEjes);
        [v.id_viga, ...ids].forEach((k) => vistas.add(k));
        // El armado fijado con el lápiz manda, igual que al abrir la viga (el del pórtico o el de su grupo típico)
        tareas.push({ id: v.id_viga, ids, fijo: get().armadoFijo[v.id_viga] ?? ids.map((k) => get().armadoFijo[k]).find(Boolean) });
      }
      try {
        // Por tandas: el motor las reparte entre procesos y entre una y otra atiende lo demás que se le pida
        for (let i = 0; i < tareas.length; i += TANDA_VIGAS) {
          set({ mensaje: `Diseñando todas las vigas (${edificio.vigas.filter((v) => get().disenos[v.id_viga]).length}/${total})…` });
          const tanda = tareas.slice(i, i + TANDA_VIGAS);
          const pls = await backend.disenarVarias(tanda, config, sis);
          if (get().edificioOriginal !== edificioOriginal) return;   // se abrió otro modelo: lo del anterior no se guarda en este
          const nuevos: Record<string, PayloadDiseno> = {};
          pls.forEach((pl, k) => { if (!("error" in pl)) (pl.grupo ?? [tanda[k].id]).forEach((q) => { nuevos[q] = pl; }); });
          set((s) => ({ disenos: { ...s.disenos, ...nuevos } }));
          const falla = pls.find((pl): pl is { error: string } => "error" in pl);
          if (falla) throw new Error(falla.error);
        }
        set({ mensaje: `Todas las vigas diseñadas: ${total} pórticos.` });
      } catch (e) {
        if (get().edificioOriginal !== edificioOriginal) return;
        const msg = e instanceof Error ? e.message : String(e);
        set({ error: msg, mensaje: `Error: ${msg}` });
      } finally {
        enCurso = Math.max(0, enCurso - 1);
        set({ ocupado: enCurso > 0 });
      }
    },

    abrirAyuda: (temaAyuda) => set({ temaAyuda, modal: "ayuda" }),
    abrirModal: (modal, destino = null) => set(modal === "memoria"
      // Sin destino (botones y menús): la memoria de todo el pórtico; el tramo se pide desde el detallado
      ? { modal, memoria: destino ?? { tipo: "viga" } }
      : { modal }),
    cerrarModal: () => set({ modal: null }),
  };
});

// El nivel actual es uno solo para las ventanas de planta y 3D: al cambiarlo desde la planta, la 3D o la barra de
// herramientas, el plano de referencia de la 3D y la planta quedan en el mismo nivel (la elevación no usa nivel).
useBeamStore.subscribe((s, prev) => {
  if (s.nivel === prev.nivel && s.vistas === prev.vistas) return;
  if (s.vistas.some((q) => q.tipo !== "elevacion" && q.nivel !== s.nivel)) {
    useBeamStore.setState({ vistas: s.vistas.map((q) => (q.tipo !== "elevacion" && q.nivel !== s.nivel ? { ...q, nivel: s.nivel } : q)) });
  }
});
