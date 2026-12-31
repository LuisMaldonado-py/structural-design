// Secciones de columna dibujadas en la app (motor/columnas/seccion_libre.py): forma, acero, cargas a mano y el diagrama de
// interacción con el cortante por capacidad. Unidades: cm en la sección, tonf y tonf·m; P > 0 en compresión.
import type { AporteCortante, CombinacionColumna, ConfiguracionColumnas, ResultadoColumna } from "./columnaDTO";

export type P2 = [number, number];
export type FormaColumna = "rect" | "circ" | "T" | "L" | "C" | "cruz" | "libre";

/** Acero que propone el programa: Ø de las esquinas y de las caras, y separación máxima en las caras (cm). */
export interface PropuestaAcero { esquinas: string; caras: string; s: number }
export interface BarraLibre { x: number; y: number; d: string }

/** Estribo, grapa o rombo complementario entre dos barras (lib/seccionColumna.idBarra), como en las columnas del modelo. */
export interface PiezaColumna { nombre: string; tipo: "Estribo" | "Grapa" | "Rombo"; a: string; b: string; d: string }

export interface SeccionColumna {
  nombre: string;
  forma: FormaColumna;
  /** Medidas de la forma (cm); vacío en una sección por puntos. */
  medidas: Record<string, number>;
  /** Giro de la forma, en cuartos de vuelta antihorarios, después de reflejarla. */
  giro: number;
  espejo: boolean;
  /** Vértices en sentido antihorario, con el mínimo en (0, 0); vacío en la circular (centro en (D/2, D/2)) y al empezar. */
  contorno: P2[];
  recubrimiento: number;
  estribo: string;
  propuesta: PropuestaAcero;
  /** El acero se cambió a mano: al cambiar la forma se conserva en vez de proponerse otra vez. */
  manual: boolean;
  /** Ø de la barra de cada punto fijo (esquinas y encuentros de paneles, lib/seccionColumna.fijosDe) o null si no lleva. */
  fijos: (string | null)[];
  /** Ø de las barras repartidas entre cada punto fijo y el siguiente. */
  tramos: string[][];
  /** Barras puestas a mano, donde se pusieron. */
  libres: BarraLibre[];
  /** Estribos, grapas y rombos complementarios; los principales salen solos de la forma. No entran en el diagrama; sí en ϕVn. */
  piezas: PiezaColumna[];
}

/** SZ: solo en una columna del modelo guardada como sección que traía sismo vertical. */
export type CasoCarga = "CM" | "CV" | "SX" | "SY" | "SZ";
export type CampoCarga = "P" | "M33" | "M22" | "V2" | "V3";
export type FuerzasCaso = Record<CampoCarga, number>;
export type CargasExtremo = Record<Exclude<CasoCarga, "SZ">, FuerzasCaso> & { SZ?: FuerzasCaso };

export interface DatosSeccionColumna {
  seccion: SeccionColumna;
  fc: number;
  fy: number;
  /** Altura libre (m), para el cortante por capacidad. */
  hn: number;
  /** Separación de estribos fuera de Lo (cm); sin ella, la que propone el programa. */
  s?: number;
  /** Sin fuerzas en un extremo, ese extremo no se verifica. */
  cargas: Record<"inf" | "sup", CargasExtremo>;
  /** Quedan cargas de ejemplo: las que no se han escrito, que siguen a la sección. */
  cargasEjemplo: boolean;
  /** Cargas escritas a mano: «inf.CM.P». */
  escritas?: string[];
  /** Viene de una columna del modelo girada 90°: su eje local 2 va en Y, y toma el sistema estructural de esa dirección. */
  ejesCruzados?: boolean;
  /** Columna del modelo de sección no típica («P»): geometría y materiales son los de ETABS; hn y cargas, los suyos salvo lo escrito. */
  delModelo?: { id: string; seccion: string; hn: number; cargas: Record<"inf" | "sup", CargasExtremo> };
}

/** Contorno, barras y refuerzo transversal de una sección como los toma el motor (lib/seccionColumna.paraMotor). */
export interface SeccionColumnaMotor {
  nombre: string; contorno: P2[]; D: number; barras: { x: number; y: number; d: string }[]; recubrimiento: number; estribo: string;
  transversal: { nombre: string; tipo: string; puntos: P2[]; d: string }[]; s?: number;
}

/** Valores escritos a mano por columna («hn», «inf.CM.P»); los demás son los del modelo. */
export type AjustesLibres = Record<string, Record<string, number>>;

/** Edición de un grupo de columnas «P»: su sección armada y la separación de estribos (cm). `auto`: el acero sigue siendo el
 *  que propone el programa (solo se escribieron cargas o hn). */
export interface EdicionLibre { seccion: SeccionColumna; auto?: boolean; s?: number; ajustes?: AjustesLibres }

/** Lo que el motor recibe de una «P»: la sección editada o las propuestas, de menor a mayor acero (toma la primera que resiste). */
export interface LibreMotor { secciones: SeccionColumnaMotor[]; s: number; ajustes: AjustesLibres }

export interface FilaCortanteSeccion {
  combinacion: string; extremo: "inf" | "sup"; Pu: number; Mn: number; Mpr: number;
  /** Lado del diagrama en que Mn es mayor. */
  lado: 1 | -1;
  /** 2M/hn con el momento que rige (Mpr en pórticos y dual II, Mn en muros y dual I). */
  Vn: number; Vu: number; V25: number; Vud: number; phiVn: number; dc: number;
}

/** Los campos comunes son los de ResultadoColumna: los mismos gráficos y tablas. */
export type ResultadoSeccionColumna = Pick<ResultadoColumna, "fc" | "fy" | "hn" | "extremo" | "capacidad_axial" | "diagramas" | "contorno" | "superficie" | "ejes_cruzados"> & {
  nombre: string;
  sistema: { X: string; Y: string };
  mpr_por_fy: boolean;
  propiedades: { Ag: number; As: number; rho: number; Ix: number; Iy: number; centroide: P2; caja: [number, number, number, number]; texto_acero: string };
  estado: { cumple: boolean; dc_flexion: number; dc_corte: number; dc_max: number };
  fallan: string[];
  extremos: Partial<Record<"inf" | "sup", number>>;
  combinaciones: Partial<Record<"inf" | "sup", CombinacionColumna[]>>;
  demandas: ResultadoColumna["demandas"];
  pares: NonNullable<ResultadoColumna["pares"]>;
  contornos: NonNullable<ResultadoColumna["contornos"]>;
  /** Vud: el máximo de las combinaciones, con su Pu y su ϕVn; dc: el mayor D/C de todas (como en las columnas del modelo). */
  cortante: Record<"X" | "Y", { sistema: string; capacidad: boolean; filas: FilaCortanteSeccion[]; Vud: number; phiVn: number; Pu: number; dc: number; s: number; aportes: AporteCortante[] }>;
  /** Separación fuera de Lo (cm; 0 sin estribos), la máxima de la norma y qué la fija («Vud»: el cortante). */
  estribos: { s: number; auto: boolean; s_max: number; rige: string; articulo: string };
};

/** Bloque `libre` de una columna «P»: lo que el editor de la sección lee distinto que en las demás columnas. */
export type ResultadoLibre = Pick<ResultadoSeccionColumna, "nombre" | "mpr_por_fy" | "propiedades" | "extremos" | "combinaciones" | "estribos"> & {
  /** Índice de la sección que se usó, entre las enviadas. */
  elegida: number;
  cargas_modelo: Record<"inf" | "sup", Partial<CargasExtremo>>; hn_modelo: number; ejes_cruzados: boolean;
  // Lo agrega la app al recibirlo: la sección que se calculó, la propuesta, y la edición y los parámetros con que se pidió
  seccion: SeccionColumna; propuesta?: SeccionColumna; edicion?: EdicionLibre; config: ConfiguracionColumnas;
};
