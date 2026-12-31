// Tipos del diseño de columnas (motor/columnas_engine.py). Unidades: cm en la sección, tonf y tonf·m.
import type { EdicionLibre, ResultadoLibre } from "./seccionColumnaDTO";

export type SistemaColumna = "SPE" | "Dual tipo II" | "Dual tipo I" | "SME";

export type EstadoGlobalColumna = "cumple" | "falta_transversal" | "no_cumple";

export interface ConfiguracionColumnas {
  sistema_x: SistemaColumna;
  sistema_y: SistemaColumna;
  fc: number;
  fy: number;
  recubrimiento: number;
  estribo: string;
  rho_inicial: number;
  criterio_dc: "RADIAL" | "P_CONSTANTE" | "BRESLER";
  /** Ø del diagrama P-M: siempre E.060 (9.3.2.2); ACI318 solo en proyectos antiguos, se ignora. */
  norma_diagrama: "ACI318" | "E060";
  /** Mpr del cortante en pórticos y dual II: true, con fs = 1.25·fy y Ø = 1 (ACI 318); false, 1.25·Mn (E.060 21.6.5.1). */
  mpr_por_fy?: boolean;
  /** Momentos magnificados por esbeltez (E.060 10.11 a 10.13); por defecto, los del análisis. */
  magnificar_momentos?: boolean;
  empalme: boolean;
  confinar_toda: boolean;
  compartir_armado: "no" | "etiqueta" | "tramos";
  tramos_pisos: [string, string][];
  /** Nivel → grupo típico; las columnas de igual etiqueta y sección en un grupo comparten armado. */
  pisos_tipicos: Record<string, string>;
  /** Claves de sección (tipo y dimensión) con un solo armado para todas sus columnas. */
  secciones_uniformes: string[];
  /**
   * Pisos típicos marcados en la elevación de una columna, por agrupador (la etiqueta, o «Sección <clave>» si la sección
   * es uniforme): grupos de niveles que comparten armado. Priman sobre `pisos_tipicos`.
   */
  pisos_tipicos_columna?: Record<string, string[][]>;
  h_viga_defecto: number;
  /** Cuantía máxima recomendada (práctica, 4 %; la norma admite 6 %): solo un aviso ámbar en el ρ de la sección. */
  rho_max_recomendada?: number;
  /** cm, redondeo hacia abajo de So y S. */
  paso_estribos?: number;
}

export interface BarraSeccion { n: number; x: number; y: number; d: string; db: number; grupo: string }
export interface PiezaSeccion {
  nombre: string; tipo: string; db: number; cerrada: boolean; puntos: [number, number][];
  /** Nombre del elemento transversal que la origina: coincide con el de un adicional, si lo es. */
  elemento: string;
}
export interface Poligono { M: number[]; P: number[] }
export interface Demanda { etiqueta: string; P: number; Mx: number; My: number; dc: number; magnificado: boolean }
/** Grupos de armado de la sección (columnas.proyecto.seccion_a_dict): dimensiones, (cantidad, Ø) por grupo, estribo. */
export type ArmadoSeccion = Record<string, string | number | [number, string]>;
/** Barra por su grupo y su posición en la sección sin girar (cm): no depende de la numeración, que cambia al agregar barras. */
export interface AnclaBarra { grupo: string; x: number; y: number }
export interface ElementoAdicional { tipo: string; i: number; j: number; diametro: string; nombre: string; ai?: AnclaBarra; aj?: AnclaBarra }

export interface Verificacion {
  nombre: string; ratio: number | null; cumple: boolean; detalle?: string;
  /** Se informa en ámbar: no es falla de la norma ni cuenta en `cumple`. */
  aviso?: boolean;
}

/** Distribución de estribos elegida por el usuario (cm). */
export interface EstribosColumna { p1: number; n: number; So: number; resto: number }

export interface FilaCortante { combinacion: string; Pu: number; Mn: number; Vn: number; Vu: number; V25: number; Vud: number; phiVn?: number; dc?: number }
export interface AporteCortante { rol: string; bw: number; d: number; Vc: number; Av: number; Vs: number; Vs_max: number; phi: number }
/** Fuerzas de un caso o de una combinación en un extremo: P > 0 compresión; Mx = M22, My = M33, Vx = V2, Vy = V3. */
export interface FuerzasColumna { P: number; Mx: number; My: number; Vx: number; Vy: number }
export type CombinacionColumna = FuerzasColumna & { nombre: string; direccion: string; etiqueta: string; sismica: boolean };
/** Vud: el máximo de las combinaciones, con su Pu y su ϕVn; dc: el mayor D/C de todas. */
export interface CortanteDir {
  Vud: number; phiVn: number; dc: number; s: number; Pu: number; sistema: string; capacidad: boolean;
  filas: FilaCortante[]; aportes: AporteCortante[];
}

export interface ResultadoColumna {
  id: string; label: string; nivel: string; angulo: number; x: number; y: number;
  seccion_etabs: string; extremo: "inf" | "sup"; hn: number; h_viga: number; fc: number; fy: number;
  sistema: { X: string; Y: string; texto: string };
  entrada: Record<string, unknown>;
  seccion: {
    tipo: string; designacion: string; texto_acero: string; circular: boolean; D: number;
    contorno: [number, number][]; caja: [number, number, number, number]; rc: number; estribo: string; giro: number;
    /** Barras que incumplen el soporte lateral (números de barra). */
    sin_apoyo?: number[];
    barras: BarraSeccion[]; piezas: PiezaSeccion[]; Ag: number; As: number; rho: number; armado: ArmadoSeccion;
  };
  estado: { cumple: boolean; dc_flexion: number; dc_corte: number; dc_max: number; estribos: string };
  cumple: boolean;
  /** Columna girada 90° en planta: SX actúa según su eje local 3 y SY, según el 2. */
  ejes_cruzados?: boolean;
  estado_global?: EstadoGlobalColumna;
  /** Verificaciones de refuerzo transversal que faltan. */
  falta_transversal?: string[];
  /** Verificaciones que no cumplen, en cualquiera de los dos extremos. */
  fallan?: string[];
  /** false: sin superficie de interacción; el D/C biaxial está estimado con los diagramas P-M. */
  completo?: boolean;
  estribos?: EstribosColumna | null;
  verificaciones: Verificacion[];
  capacidad_axial: Record<string, number>;
  combinaciones: CombinacionColumna[];
  /** Casos y combinaciones de cada extremo (falta en resultados antiguos). */
  fuerzas?: Record<"inf" | "sup", { casos: (FuerzasColumna & { caso: string })[]; combinaciones: CombinacionColumna[] }>;
  diagramas: { x: Record<"nominal" | "reducido" | "probable", Poligono>; y: Record<"nominal" | "reducido" | "probable", Poligono> };
  demandas: { x: Demanda[]; y: Demanda[]; biaxial: Demanda[]; gobernante: Demanda; criterio: string };
  contorno: { P: number; puntos: [number, number][] };
  /** Contorno de cada combinación a su propia Pu (falta en resultados antiguos). */
  contornos?: { etiqueta: string; P: number; Mx: number; My: number; dc: number; puntos: [number, number][] }[];
  superficie: { Mx: number[][]; My: number[][]; P: number[][] };
  /** false: con los momentos del análisis, sin δ (los resultados antiguos, sin el dato, sí magnifican). */
  magnificado?: boolean;
  pandeo: Record<string, { combinacion: string; Pu: number; Mu: number; phiPcr: number; delta: number; Mc: number; klu_r: number; limite: number; despreciable: boolean; cumple: boolean }>;
  cortante: Record<"X" | "Y", CortanteDir>;
  /** Confinamiento de la columna: Lo, So, S, s_nudo y resto en cm (las vigas usan m). */
  confinamiento: {
    Lo: number; So: number; S: number; s_nudo: number; resto: number; zuncho: boolean; diametro: string; texto: string;
    tramos: [number, number][]; articulo: string; articulo_So: string; articulo_S: string;
    terminos_Lo: Record<string, number>; terminos_So: Record<string, number>; terminos_S: Record<string, number>;
    posiciones: number[]; posiciones_nudo: number[]; empalme: [number, number] | null; editado?: boolean;
    /** Pórticos (21.7.3): el nudo lleva todo el juego; nudo_confinado: vigas en las cuatro caras (21.7.3.2). */
    nudo_completo?: boolean; nudo_confinado?: boolean;
    /** Dos sistemas distintos en X e Y: separaciones de cada dirección con las reglas de su sistema (y su cortante);
     *  rige la menor. Vacío con un solo sistema. */
    por_direccion?: Partial<Record<"X" | "Y", { sistema: SistemaColumna; Lo: number; So: number; S: number; s_nudo: number; articulo_So: string; articulo_S: string }>>;
    /** Sistema del que sale el So y el S finales (solo con dos sistemas). */
    sistema_So?: SistemaColumna | ""; sistema_S?: SistemaColumna | "";
  };
  ash: { direccion: string; rol?: string; s: number; bc: number; Ash1: number; Ash2: number; Ash: number; exigido: boolean; exento_21_3?: boolean; estado: string }[];
  /** Pórticos: Ash requerido y colocado (21.7.3); muros: Av mín y Av de los estribos perimetrales (11.11.2). */
  nudo: { direccion: string; s: number; b: number; Av_min: number; Av: number; articulo?: string; estado: string }[];
  empalme: { diametro: string; ld: number; Ls: number; T?: number | null; zona: [number, number]; tramo: [number, number]; confinado: boolean; cabe: boolean } | null;
  separacion: { s_libre_min: number; requerido: number; cumple: boolean };
  despiece: { marca: string; tipo: string; db: number; diametro: string; por_seccion: number; juegos: number; largo: number }[];
  extremos: Record<"inf" | "sup", { dc_flexion: number; dc_corte: number; cumple: boolean }>;
  grupo_armado: string;
  adicionales: ElementoAdicional[];
  /** Pares demanda-capacidad por combinación y extremo (método radial). */
  pares?: ParRadial[];
  /** La columna en todos los niveles (de abajo hacia arriba), con su elegibilidad para compartir este armado. */
  pisos?: PisoColumna[];
  /** Clave de `pisos_tipicos_columna` de esta columna. */
  agrupador_pisos?: string;
  /** Fuerzas de todo el grupo de armado (pisos típicos y secciones uniformes); null si la columna está sola. */
  patron?: PatronColumna | null;
  /** Solo en una sección no típica («P»). */
  libre?: ResultadoLibre;
}

export interface PisoColumna {
  nivel: string; z: number; altura: number; id: string | null; seccion: string; forma: string; bx: number; by: number;
  fc: number; h_viga: number;
  /** Puede compartir el armado de la columna activa (misma sección y f'c); si no, `motivo`. */
  elegible: boolean; motivo: string;
  activo: boolean;
  /** Ya comparte el armado con la columna activa. */
  mismo_grupo: boolean;
}

/** Piso y columna de donde sale una fuerza. */
export interface OrigenFuerza { id: string; label: string; nivel: string }

export interface MiembroPatron extends OrigenFuerza {
  activa: boolean;
  /** Sección girada respecto del patrón: sus Mx y My se dibujan intercambiados. */
  ejes_cruzados: boolean;
  /** false: no se encontró el giro que lleva su armado al del patrón (se dibuja en sus propios ejes). */
  exacto: boolean;
  dc_flexion: number; dc_corte: number; cumple: boolean;
  /** Altura libre y peralte del nudo (m); Lo, So y resto (cm) de su confinamiento. */
  hn: number; h_viga: number; Lo: number; So: number; resto: number; zuncho: boolean; estribos: string;
  gobernante: { combinacion: string; extremo: "inf" | "sup"; Pu: number; Mux: number; Muy: number } | null;
}

export interface DemandaPatron extends OrigenFuerza { extremo: "inf" | "sup"; etiqueta: string; P: number; M: number; dc: number; magnificado: boolean }
export interface CortantePatron extends OrigenFuerza {
  extremo: "inf" | "sup"; combinacion: string; Vud: number; phiVn: number; dc: number; Pu: number; hn: number;
}

export interface PatronColumna {
  grupo: string; agrupador: string;
  miembros: MiembroPatron[];
  /** Cada terna (P, Mx, My) de cada combinación, extremo, piso y columna, con su signo, en los ejes del patrón. */
  pares: (ParRadial & OrigenFuerza)[];
  demandas: { x: DemandaPatron[]; y: DemandaPatron[] };
  /** Contorno a la Pu del par que gobierna en cada columna del grupo. */
  contornos: { etiqueta: string; P: number; Mx: number; My: number; dc: number; puntos: [number, number][]; id: string; label: string; nivel: string }[];
  /** Por dirección: envolvente (Vud máximo), el de mayor D/C y cada extremo de cada columna. */
  cortante: Record<"X" | "Y", { envolvente: CortantePatron | null; gobernante: CortantePatron | null; filas: CortantePatron[] }>;
  gobernante: {
    dc_flexion: number; dc_corte: number; flexion: OrigenFuerza | null; corte: OrigenFuerza | null;
    par: (ParRadial & OrigenFuerza) | null;
  };
  errores: Record<string, string>;
}

export interface ParRadial {
  combinacion: string; extremo: "inf" | "sup"; Pu: number; Mux: number; Muy: number;
  phiPn: number; phiMnx: number; phiMny: number; dc: number; cumple: boolean;
}

export interface ResumenColumna {
  id: string; label: string; nivel: string; cumple: boolean; dc_max: number; dc_flexion: number; dc_corte: number;
  estado_global?: EstadoGlobalColumna; falta_transversal?: string[]; fallan?: string[]; completo?: boolean;
  texto_acero: string; designacion: string; estribos: string; rho: number; grupo_armado: string; extremo: string;
  /** Estribos cerrados y grapas de un juego, para el rótulo «3□+1◁Ø3/8":…» (faltan en resúmenes antiguos). */
  n_estribos?: number; n_grapas?: number;
}

/** Refuerzo de una columna para la vista 3D y el IFC (cm en ejes locales; cotas desde la losa inferior). */
export interface Armado3DColumna {
  id: string; label: string; nivel: string; x: number; y: number; angulo: number; hn: number; h_viga: number; cumple: boolean;
  barras: [number, number, number][];
  piezas: { db: number; cerrada: boolean; tipo: string; puntos: [number, number][] }[];
  /** Piezas que van en el nudo: todas en pórticos, las perimetrales en muros. */
  piezas_nudo: number[];
  posiciones: number[]; posiciones_nudo: number[]; zuncho: boolean; So: number;
}

export interface DisenoColumnas {
  resumen: ResumenColumna[];
  errores: Record<string, string>;
  armado3d: Record<string, Armado3DColumna>;
}

/** Edición del usuario sobre el armado compartido de un grupo. */
export interface EdicionColumna { armado?: ArmadoSeccion; adicionales?: ElementoAdicional[]; estribos?: EstribosColumna; libre?: EdicionLibre }
