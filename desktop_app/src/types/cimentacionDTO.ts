// Espejo de los DTOs de cimentación del motor (motor/etabs/schemas.py y motor/cimentacion_engine.py).
// Unidades: m; presiones en kgf/cm²; fuerzas en tonf; momentos en tonf·m; asentamientos en cm.

export interface SeccionZapata { nombre: string; h: number }
export interface SeccionVigaCim { nombre: string; b: number; h: number }

export interface ConfiguracionCimentacion {
  qadm: number;                  // kgf/cm²
  hr: number;                    // m, relleno sobre la zapata de mayor peralte
  /** Zapatas y cimientos corridos al mismo nivel de fondo (NFZ); por defecto sí. */
  fondo_comun?: boolean;
  /** Base del modelo de ETABS: en la cara superior de la zapata (por defecto, empotrado ahí) o en el NPT. */
  base_modelo?: "zapata" | "npt";
  gamma_relleno: number;         // tonf/m³
  sc_piso: number;               // tonf/m²
  h_piso?: number;               // m, piso de concreto dentro de hr (γ del concreto)
  ks: number | null;             // kgf/cm³ (null: Morrison)
  fc: number;
  fy: number;
  recubrimiento: number;         // cm
  h_min: number;                 // m
  diametros: string[];
  paso_dim: number;
  /** m, separación libre mínima entre zapatas de Proponer: más cerca, una combinada. */
  sep_min_zapatas?: number;
  paso_s: number;
  contacto_min_sismo: number;
  tam_malla: number;
  /** ACI 318: 14/fy en el As mínimo de vigas de cimentación, como «Criterios ACI» en vigas. */
  criterios_aci?: boolean;
  /** 1.3·qadm con sismo (E.060 15.2.4). */
  incremento_sismo?: boolean;
}

export const CONFIG_CIMENTACION_DEFECTO: ConfiguracionCimentacion = {
  qadm: 2.0, hr: 1.0, gamma_relleno: 1.8, sc_piso: 0.25, h_piso: 0.10, ks: null, fc: 210, fy: 4200, recubrimiento: 7.5, h_min: 0.5,
  diametros: ['1/2"', '5/8"', '3/4"'], paso_dim: 0.05, sep_min_zapatas: 0.30, paso_s: 0.025, contacto_min_sismo: 0.8, tam_malla: 0.25, criterios_aci: true, incremento_sismo: true,
};

/** Modelo de ETABS con los muros divididos físicamente (copia junto al original) para la cimentación. */
export interface ResumenMurosDiscretizados {
  ruta: string; tam: number; muros: number; panos: number; nudos_apoyados: number;
  casos: string[]; tiempos: Record<string, number>; avisos: string[];
}

export interface ComboCimentacion { nombre: string; tipo: "servicio" | "ultima"; sismica: boolean; factores: Record<string, number> }

export interface PunzonamientoZapata {
  vu: number; phi_vc: number; dc: number; Vu: number; bo: number; alfa_s: number; caja: number[]; combo: string;
  /** β de la columna, d promedio (m), vc1..vc3 (kgf/cm²) y vu por Vu y por γv·Mu. */
  beta?: number; d?: number; vc?: [number, number, number]; vu_v?: number; vu_m?: number;
  /** Placa en L o T: perímetro crítico (m, globales) a d/2 de su envolvente convexa, recortado a la zapata. */
  poligono?: number[][];
}
export interface CorteZapata { vu: number; phi_vn: number; dc: number; combo: string; seccion: number | null; d?: number }
/** Aplastamiento de la columna sobre la zapata aislada (E.060 10.17): A1, A2 en m², fuerzas en tonf. */
export interface AplastamientoZapata { Pu: number; phi_bn: number; dc: number; combo: string; A1: number; A2: number }
/** Barras de la columna dentro de la zapata: ldc (compresión), ldg (gancho), h requerido = máx + 0.10 (m). */
export interface AnclajeColumna { diametro: string; ldc: number; ldg: number; h_req: number; h: number; dc: number }
/** Presiones de una combinación de servicio (kgf/cm²); contacto = fracción del área en compresión. */
export interface PresionCombo { combo: string; max: number | null; min: number | null; admisible: number; contacto: number; dc: number | null }
export interface FlexionZapata {
  mu_pos: number; mu_neg: number; combo_pos: string; combo_neg: string; seccion_pos: number | null; seccion_neg: number | null;
  as_min: number; ancho: number; franja: number; dc: number;
  /** d de esta dirección (m) y capa de su malla (1: abajo). */
  d?: number; capa?: 1 | 2;
  as_inf: number | null; as_req_inf?: number; armado_inf: string | null; as_col_inf?: number | null; diametro_inf?: string | null; s_inf?: number | null;
  as_sup: number | null; armado_sup: string | null; diametro_sup?: string | null; s_sup?: number | null; phi_mn_simple?: number;
  ld?: number; ldg?: number; /** ldg × 0.7 (E.060 12.5.3a). */ ldg_07?: boolean; ld_disponible?: number; gancho?: boolean; anclaje_ok?: boolean;
  diagrama: [number, number, number][];
}

export interface ResultadoZapata {
  id: string; tipo: string; lx: number; ly: number; h: number; d: number;
  /** d de cada dirección (m) y la malla que va abajo (la de mayor momento). */
  d_x?: number; d_y?: number; malla_inferior?: "x" | "y";
  aplastamiento?: AplastamientoZapata;
  anclaje_columna?: Record<string, AnclajeColumna>;
  presiones?: PresionCombo[];
  presion: { max: number; combo: string; admisible: number; dc: number };
  contacto: { min: number; combo: string; requerido: number; dc: number };
  asentamiento: { max: number; distorsion: number; dc: number; con?: string };
  punzonamiento: Record<string, PunzonamientoZapata>;
  corte: { x: CorteZapata; y: CorteZapata };
  flexion: { x: FlexionZapata; y: FlexionZapata };
  dc: number; estado: "ok" | "falla"; fallas: string[]; elementos: string[];
  /** Cargas últimas: combinaciones sin equilibrio (pérdida total de contacto, no entran al diseño) y contacto mínimo. */
  ultimas?: { descartadas: string[]; contacto_min: number; combo: string };
  /** Presión por los ejes del elemento (posición desde el borde de la zapata, m): servicio en kgf/cm², última en tonf/m². */
  perfiles?: Record<"servicio" | "ultima", { combo: string; x: [number, number][]; y: [number, number][] }>;
  /** Cargas de sus elementos por combinación: [P (compresión +), Mx, My]. */
  cargas?: { elementos: string[]; casos?: Record<string, Record<string, [number, number, number]>>; combos: { nombre: string; tipo: "servicio" | "ultima"; valores: Record<string, [number, number, number]> }[] };
}

export interface ResultadoVigaCim {
  id: string; estaciones: number[]; M_max: number[]; M_min: number[]; V: number[]; q_servicio: number[];
  mu_pos: number; mu_neg: number; vu: number; phi_vc: number; armado_inf: string | null; armado_sup: string | null;
  /** Bastones de cada cara (motor: armado_cara): desde x0 hasta x1 (m, desde el eje de la columna A). */
  bastones_inf?: BastonVigaCim[]; bastones_sup?: BastonVigaCim[];
  av_s: number; s_estribo?: number; estado: "ok" | "falla"; fallas: string[]; dc: number;
  /** Acero lateral (h > .90, E.060 9.9.6): capas uniformes entre el superior y el inferior; «2Ø3/8"» por capa. */
  /** Armadura superficial (E.060 112.5): capas de `texto` por cara a `s` ≤ `s_max`, con el fs de servicio (MPa, 9-19). */
  acero_lateral?: { capas: number; diametro: string; s: number; texto: string; s_max?: number; fs?: number | null } | null;
  /** Vigas de la viga continua del eje a la que pertenece (mismo corrido). */
  grupo?: string[];
}

/** Bastón de una viga de cimentación; capa 2: bajo el corrido, porque no cabe junto a él. */
export interface BastonVigaCim { x0: number; x1: number; n: number; d: string; texto: string; capa: 1 | 2 }

export interface CamposComponente {
  zapatas: string[];
  nodos: [number, number][];
  placa: boolean[];
  elems: [number, number, number, number][];
  zapata_elem: string[];
  presion: Record<string, number[]>;     // combinación de servicio → kgf/cm² por nodo
  asentamiento: number[];                // cm, CM + CV
  m11_max: number[]; m11_min: number[]; m22_max: number[]; m22_min: number[];   // tonf·m/m por elemento
}

export interface ResultadoCimentacion {
  combinaciones: ComboCimentacion[];
  componentes: CamposComponente[];
  zapatas: Record<string, ResultadoZapata>;
  vigas: Record<string, ResultadoVigaCim>;
  /** Vigas consecutivas de un mismo eje: cada grupo es una viga continua (motor: grupos_vigas). */
  grupos_vigas?: string[][];
  avisos: string[];
  ks: number;                            // kgf/cm³ usado por defecto
  tiempo_s: number;
}

/** Modelo que viaja al motor (zapatas y vigas con su sección). */
export interface ModeloCimentacionMotor {
  zapatas: { id: string; tipo: string; x0: number; y0: number; x1: number; y1: number; seccion: string; columnas: string[]; placas: string[]; tipo_manual: boolean }[];
  vigas: { id: string; colA: string; colB: string; seccion: string; resorte: boolean; nudoA?: [number, number] | null; nudoB?: [number, number] | null }[];
  secciones_zapata: SeccionZapata[];
  secciones_viga: SeccionVigaCim[];
}

export type TipoZapata = "aislada" | "esquinera" | "perimetral" | "combinada";

export const NOMBRE_TIPO_ZAPATA: Record<TipoZapata, string> = {
  aislada: "Aislada", esquinera: "Esquinera", perimetral: "Perimetral", combinada: "Combinada",
};

/** Espesor de la cimentación en los alzados cuando no hay zapata dibujada (m). */
export const ESPESOR_ZAPATA = 0.75;
/** Lado de una zapata creada con un clic (m). */
export const LADO_ZAPATA = 1.0;
