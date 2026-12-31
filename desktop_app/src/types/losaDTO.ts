// Losas (aligeradas y macizas) de un entrepiso: modelo que dibuja la app y resultado del motor (motor/losas_engine.py).
// Unidades: m, tonf/m², tonf/m, tonf, tonf·m; acero en cm².

export interface SeccionLosa {
  nombre: string;
  tipo: "aligerada" | "maciza";
  /** Peralte total (m). */
  h: number;
  /** Aligerada: losa superior, ancho del nervio y separación entre ejes de nervios (m). */
  hf: number;
  bw: number;
  s: number;
}

export type DireccionLosa = "X" | "Y";

/** Paño de losa: su sección, la dirección de sus viguetas y sus cargas repartidas. */
export interface PanoLosa {
  id: string;
  poligono: number[][];
  seccion: string;
  direccion: DireccionLosa;
  /** Carga muerta total, con el peso propio (como el caso muerto del modelo), y carga viva (tonf/m²). */
  cm: number;
  cv: number;
  /** Sección de la losa en ETABS (informativo). */
  etabs?: string;
  /** Ec del material de la losa en ETABS (kgf/cm²; sin él, 15000·√f'c de la configuración). */
  Ec?: number;
  /** Módulo de Poisson del material de la losa en ETABS (sin él, 0.2). */
  nu?: number;
  /** Bordes simplemente apoyados (momento liberado) marcados a mano: borde k va del vértice k al k + 1. */
  liberados: number[];
  /** Bordes que se dejan continuos aunque la regla de extremos los libere. */
  continuos?: number[];
}

export type CasoCarga = "CM" | "CV";

/** Carga a lo largo de un segmento (tabique), en tonf/m. */
export interface CargaLinealLosa { id: string; x1: number; y1: number; x2: number; y2: number; w: number; caso: CasoCarga }
/** Franja de diseño dibujada: eje paralelo a X o a Y y su ancho (m). */
export interface FranjaLosa { id: string; x1: number; y1: number; x2: number; y2: number; ancho: number }
/** Detalle constructivo: viga chata, viga de borde (las dos entran al modelo como barras) o vigueta de distribución (solo plano). */
export const NOMBRE_DETALLE: Record<DetalleLosa["tipo"], string> = { viga_chata: "Viga chata", viga_borde: "Viga de borde", vigueta: "Vigueta de distribución" };
export interface DetalleLosa { id: string; tipo: "viga_chata" | "viga_borde" | "vigueta"; x1: number; y1: number; x2: number; y2: number; b: number; h: number; acero: string }

export interface ConfiguracionLosas {
  /** Sistema estructural del proyecto en cada dirección: lo pone el store al diseñar (no es un parámetro de losas). */
  sistema_x?: string; sistema_y?: string;
  fc: number;
  fy: number;
  recubrimiento: number;
  tam_malla: number;
  mod_losa: number;
  mod_transversal: number;
  mod_viga: number;
  mod_torsion_viga: number;
  mod_columna: number;
  mod_muro: number;
  peso_vigas: boolean;
  f_cm: number;
  f_cv: number;
  /** Carga viva alternada entre paños (E.060 8.9.2): las franjas llevan la envolvente de sus casos. */
  alternancia?: boolean;
  diametros: string[];
  diametros_maciza: string[];
  considerar_4_3: boolean;
  momento_minimo_borde: boolean;
  /** Aligerada: extremo de viguetas sin losa que continúe, simplemente apoyado (lib/bordesLosa.ts). */
  extremos_apoyados: boolean;
  /** Cortes del diagrama o por coeficientes (ln/3, ln/5 y ln/7). */
  criterio_corte?: "exacto" | "coeficientes";
  /** Con coeficientes: alargar el corte donde el diagrama con que se diseña pide más. */
  cortes_diagrama?: boolean;
  /** Múltiplo de los largos de corte (m): 0.05 o 0.10; con coeficientes, siempre 0.10 (pasoCorte). */
  paso_corte?: number;
  temperatura: string;
  ancho_franja_maciza: number;
  /** Maciza: espaciamiento de la malla (m), cuantías de cada cara y criterio de la malla superior. */
  s_malla: number;
  cuantia_inferior: number;
  cuantia_superior: number;
  malla_superior: "2s" | "menor" | "igual";
  luz_malla_igual: number;
  cv_sostenida: number;
  xi: number;
  /** Caso de la Tabla 9.2, como en vigas. */
  techo: boolean;
  elementos: "ninguno" | "danables" | "no_danables";
}

export const CONFIG_LOSAS_DEFECTO: ConfiguracionLosas = {
  fc: 210, fy: 4200, recubrimiento: 3, tam_malla: 0.4, mod_losa: 0.2, mod_transversal: 0.01, mod_viga: 0.5, mod_torsion_viga: 0.001,
  mod_columna: 1, mod_muro: 1, peso_vigas: true, f_cm: 1.4, f_cv: 1.7, alternancia: false, diametros: ['3/8"', '1/2"'], diametros_maciza: ["8mm", '3/8"', '1/2"'],
  considerar_4_3: true, momento_minimo_borde: true, extremos_apoyados: true, criterio_corte: "exacto", cortes_diagrama: false, paso_corte: 0.05, temperatura: 'Ø1/4"@.25', ancho_franja_maciza: 1,
  s_malla: 0.2, cuantia_inferior: 0.0012, cuantia_superior: 0.0006, malla_superior: "2s", luz_malla_igual: 4.5,
  cv_sostenida: 0.3, xi: 2, techo: false, elementos: "no_danables",
};

/** Múltiplo de los largos de corte (m): con coeficientes, siempre 10 cm. */
export const pasoCorte = (c: ConfiguracionLosas): number => (c.criterio_corte === "coeficientes" ? 0.1 : c.paso_corte ?? 0.05);

/** Peso propio del aligerado convencional (tonf/m²) por peralte en cm (E.020). */
export const PESO_ALIGERADO: Record<number, number> = { 17: 0.28, 20: 0.30, 25: 0.35, 30: 0.42 };

export const SECCIONES_LOSA_DEFECTO: SeccionLosa[] = [
  ...[17, 20, 25, 30].map((h): SeccionLosa => ({ nombre: `A-${h}`, tipo: "aligerada", h: h / 100, hf: 0.05, bw: 0.10, s: 0.40 })),
  ...[15, 20].map((h): SeccionLosa => ({ nombre: `M-${h}`, tipo: "maciza", h: h / 100, hf: 0.05, bw: 0.10, s: 0.40 })),
];

/** Peso propio de una sección (tonf/m²): como motor/losas/secciones.py. */
export function pesoSeccion(s: SeccionLosa): number {
  if (s.tipo === "maciza") return 2.4 * s.h;
  const cm = Math.round(s.h * 100);
  if (PESO_ALIGERADO[cm] && Math.abs(s.hf - 0.05) < 1e-6 && Math.abs(s.bw - 0.10) < 1e-6 && Math.abs(s.s - 0.40) < 1e-6) return PESO_ALIGERADO[cm];
  const concreto = 2.4 * (s.hf + (s.bw * (s.h - s.hf)) / s.s);
  return Math.round((concreto + (0.0875 * (s.h - s.hf)) / 0.15 * (s.s - s.bw) / 0.30) * 1000) / 1000;
}

/** Armado fijado a mano en una franja, escrito como en el plano: bastones superiores por apoyo, mallas corridas e
 *  inferior, y bastones inferiores por tramo ("" = sin bastón). El motor propone el resto con eso fijo. */
export interface ArmadoFijo {
  sup?: Record<string, string>; supc?: string; inf?: string; bast?: Record<string, string>;
  /** Cortes fijados (m): «sup:apoyo:orden» → largo a cada lado desde la cara; «bast:tramo» → distancia a cada cara. */
  largos?: Record<string, [number | null, number | null]>;
}

/** Modelo de un nivel en el formato del motor (ModeloLosasDTO). */
export interface ModeloLosasMotor {
  nivel: string;
  panos: PanoLosa[];
  secciones: SeccionLosa[];
  cargas_lineales: CargaLinealLosa[];
  /** Vigas chatas y de borde (m): barras b × h en el modelo, de eje a eje de sus apoyos. */
  vigas_chatas: { id: string; x1: number; y1: number; x2: number; y2: number; b: number; h: number }[];
  franjas: FranjaLosa[];
  franjas_automaticas: boolean;
  armado: Record<string, ArmadoFijo>;
  /** Solo al leer los paños del modelo: lo que conviene revisar (p. ej. carga muerta menor que el peso propio). */
  avisos?: string[];
}

// ---------------------------------------------------------------------------------------------------------- resultado

export interface FlexionSeccion {
  mu: number; x: number;
  as_calc: number | null; as_min: number; as_max: number; as_req: number | null; as_col: number;
  barras: string; phi_mn: number; dc: number;
  /** Apoyo extremo donde rige el momento mínimo wu·ln²/24: su bastón mide ln/5. */
  minimo?: boolean;
}

/** ``largo`` del ensanche en m: ``ladrillos`` enteros de 30 cm. */
export interface CorteExtremo { vu: number; phi_vc: number; ensanche: "sin" | "alternado" | "corrido"; phi_vc_final: number; largo: number; ladrillos: number; dc: number }

/** Estado de carga (CM, CM + CV o sostenida): momentos de servicio e Ie en apoyo izq., apoyo der. y centro. */
export interface EtapaDeflexion {
  m: [number, number, number]; ie: [number, number, number]; ie_prom: number; meq: number;
  /** Deflexión elástica con Ig (mm), factor Ig/Ie y su producto. */
  elastica: number; factor: number; delta: number;
}

/** Como en vigas (E.060 9.6.2): Δi = 5·l²/(48·Ec·Ie)·[Ms − 0.1·(Ma + Mb)]; mm. */
export interface DeflexionTramo {
  continuo: [boolean, boolean];
  icr: [number, number, number];
  etapas: Record<"cm" | "cmcv" | "sostenida", EtapaDeflexion>;
  inmediata_cm: number; inmediata_cmcv: number; inmediata_cv: number; sostenida: number;
  lambda: number; diferida: number; total: number;
  limite_cv: number; denominador_cv: number;
  /** null: sin elementos no estructurales ligados, la diferida no se limita. */
  limite_total: number | null; denominador_total: number | null; dc: number; contraflecha: number;
  ig: number; mcr_pos: number; mcr_neg: number; h_min: number; relacion_h: number;
}

/** Máximos y mínimos últimos de los casos de carga viva alternada, en las estaciones ``s`` del diagrama. */
export interface EnvolventeTramo { Mmax: number[]; Mmin: number[]; Vmax: number[]; Vmin: number[] }

/** Los diagramas con que se diseña: la envolvente o, sin alternancia, Mu y Vu. */
export const diagramasDe = (t: { Mu: number[]; Vu: number[]; env?: EnvolventeTramo }): EnvolventeTramo =>
  t.env ?? { Mmax: t.Mu, Mmin: t.Mu, Vmax: t.Vu, Vmin: t.Vu };

export type TipoTramo = "interior" | "extremo_izq" | "extremo_der" | "simple" | "volado_izq" | "volado_der";

export interface TramoFranja {
  k: number; tipo: TipoTramo;
  /** Caras de los apoyos (m, a lo largo de la franja) y luz libre. */
  a: number; b: number; ln: number;
  izq: number | null; der: number | null;
  seccion: string; h: number; d: number;
  /** Diagramas por vigueta (o por metro de maciza): estaciones y Mu, Vu, Mcm, Mcv. */
  s: number[]; Mu: number[]; Vu: number[]; Mcm: number[]; Mcv: number[];
  /** Con alternancia de carga viva (Mu y Vu son los de todos los paños cargados). */
  env?: EnvolventeTramo;
  flexion: Partial<Record<"izq" | "centro" | "der", FlexionSeccion>>;
  corte: Partial<Record<"izq" | "der", CorteExtremo>>;
  deflexion: DeflexionTramo;
  /** ϕMn del acero presente, por cara: polilínea [x, ϕMn]; cada barra aporta según lo que lleva desarrollado. */
  capacidad: Record<"sup" | "inf", [number, number][]>;
  /** ϕVc a lo largo del tramo: escalones [x0, x1, ϕVc], con el ensanche junto a los apoyos. */
  capacidad_corte: [number, number, number][];
  /** Viguetas de distribución recomendadas (luz ≥ 5.5 m: 1; ≥ 9 m: 2). */
  costuras: number;
}

export interface BarraFranja {
  cara: "sup" | "inf";
  texto: string; d: string;
  /** Aligerada: barras por vigueta; maciza: 0 y su espaciamiento ``s`` (m). */
  n: number; s: number | null;
  /** Área (cm²) por vigueta o por metro. */
  as: number;
  x0: number; x1: number; gancho0: boolean; gancho1: boolean;
  orden: number; apoyo?: number; tramo?: number; corrido?: boolean;
  /** Bastón superior que cruza un tramo corto de un apoyo al siguiente (una sola barra): el apoyo donde termina; su
   *  `largo_der` se mide desde la cara derecha de ese apoyo. */
  apoyo_fin?: number;
  largo_izq?: number; largo_der?: number;
  /** Qué fija al editarla: «sup:apoyo», «supc», «inf» o «bast:tramo»; y si está fijada a mano. */
  clave: string; fijo: boolean;
  /** Su corte se fijó a mano. */
  largo_fijo?: boolean;
  /** El acero de este apoyo lo pone la franja vecina (maciza junto a aligerada): no se dibuja. */
  oculta?: boolean;
}

/** Caras del apoyo a lo largo de la franja (m) y peralte de la viga (0 en muros: siguen hacia abajo). */
/** Estribos de una zona de la chata (m desde el eje del primer apoyo) con su cortante y su resistencia. */
export interface ZonaEstribos { x0: number; x1: number; s: number; phi_vn: number; vu: number; dc: number }

/** Acero de una cara de la chata en un sitio (un apoyo o el centro): las corridas y su bastón («» si no lleva). */
export type SitioChata = FlexionSeccion & { barras: string; baston: string; as_req: number | null; as_col: number; phi_mn: number; dc: number; cumple: boolean };

/** Diseño de consulta de una viga chata o de borde (solo la vista «Armado»: ni memoria ni plano). Diagramas Mu, Vu de
 *  cara a cara (s desde el eje del primer apoyo) con las mismas piezas que un tramo de franja. ``armado``: las corridas
 *  de cada cara y los bastones de cada sitio; ``barras``: todas con sus cortes, como las de una franja. ``cortante``:
 *  Vu a d de la cara, ϕVc y los estribos: ``n`` a ``s_grupo`` desde cada cara y el resto a ``s_resto`` (= ``s``);
 *  ``sismico``: los del cap. 21 de los que salen (sin sismo, null). */
export interface DisenoChata {
  b: number; h: number; d: number; caras: [number, number]; apoyos: { s0: number; s1: number }[];
  s: number[]; Mu: number[]; Vu: number[]; env?: EnvolventeTramo;
  flexion: Partial<Record<"izq" | "centro" | "der", FlexionSeccion>>; corte: Record<"izq" | "der", CorteExtremo>;
  capacidad: Record<"sup" | "inf", [number, number][]>; capacidad_corte: [number, number, number][];
  sup: SitioChata; inf: SitioChata; sitios: Record<"sup_izq" | "sup_der" | "inf", SitioChata>;
  barras: BarraFranja[];
  cortante: {
    vu: number; phi_vc: number; vs: number; estribo: string; s: number; phi_vn: number; texto: string; cumple: boolean;
    n: number; s_grupo: number; s_resto: number; zonas: ZonaEstribos[];
    sismico: { Lo: number; So: number; n: number; resto: number } | null;
  };
  armado: { sup: string; inf: string; estribos: string; bastones: Record<"sup_izq" | "sup_der" | "inf", string> };
  cumple: boolean; fallas: string[];
}

export interface ApoyoFranja { s0: number; s1: number; tipo: "viga" | "muro"; id: string; h: number }

export interface ResultadoFranja {
  id: string; direccion: DireccionLosa;
  /** Coordenada transversal del eje, ancho y extremos a lo largo (m). */
  c: number; ancho: number; s0: number; s1: number;
  tipo: "aligerada" | "maciza"; automatica: boolean;
  /** Ancho al que van los diagramas y el acero: separación de viguetas o 1 m de maciza. */
  unidad: number;
  /** Paño que representa: coordenadas transversales entre sus apoyos paralelos. */
  banda: [number, number];
  apoyos: ApoyoFranja[];
  tramos: TramoFranja[];
  barras: BarraFranja[];
  superior: { apoyo: number; texto: string; as_req: number | null; as_col: number; fijo: boolean }[];
  inferior: { texto: string; as: number; bastones: Record<string, string> };
  /** Maciza: malla superior corrida. */
  malla_superior: string | null;
  /** Maciza: malla en dos direcciones de su zona (la que achura el plano); el plano solo dibuja lo que la complementa. */
  malla?: { sup: string; inf: string } | null;
  /** Paño que sigue tras cada apoyo extremo (null: borde de la losa). */
  vecinos: { ini: string | null; fin: string | null };
  /** La vigueta bajo un tabique (su id; deflexión con ℓ/480); null en la del centro del paño y en las de usuario. */
  carga?: string | null;
  /** 2: doble vigueta, bajo un tabique paralelo a las viguetas (diagramas y acero de las dos). */
  nervios?: number;
  /** Armados que se pueden elegir al editar, de menor a mayor. */
  opciones: Record<"sup" | "inf" | "bast" | "supc", string[]>;
  dc: number; estado: "ok" | "falla"; fallas: string[];
}

export interface CamposLosa {
  /** Malla por paño como la «Rectangular» de ETABS: elementos rectangulares de varios tamaños (refinada en chatas y tabiques). */
  nodos: [number, number][];
  elems: number[][];
  pano_elem: string[];
  /** Por nudo: descenso con CM + CV (mm), momentos últimos (tonf·m/m) y cortantes últimos (tonf/m). */
  w: number[]; m11: number[]; m22: number[]; m12: number[]; v13: number[]; v23: number[];
}

/** Verificación del acero de temperatura con una sección aligerada (hf y s máx en m, As en cm²/m). */
export interface TemperaturaSeccion { seccion: string; hf: number; as_req: number; s_max: number; cumple: boolean }

export interface ResultadoLosas {
  nivel: string;
  franjas: ResultadoFranja[];
  avisos: string[];
  cargas: Record<"CM" | "CV", number>;
  combinacion: string;
  /** Casos de carga viva alternada: los paños que la llevan en cada uno (la muerta va en todos). El primero, todos. */
  alternancia?: { casos: { nombre: string; panos: string[] }[] };
  apoyos: { id: string; tipo: "viga" | "muro"; a: [number, number]; b: [number, number]; ancho: number }[];
  /** Acero de temperatura del aligerado: el mismo en todo el nivel, verificado con el hf de cada sección aligerada. */
  temperatura: { texto: string; as_col: number; s: number; cumple: boolean; secciones: TemperaturaSeccion[] } | null;
  elementos: number; nudos: number; tiempo_s: number;
  /** Vigas chatas y de borde: M (tracción inferior +) y V = −dM/ds por caso a lo largo de su barra (s desde su inicio, en
   *  el eje del apoyo; ``caras``: donde caen sus extremos dibujados). */
  chatas?: { id: string; a: [number, number]; b: [number, number]; caras: [number, number]; s: number[];
    M: Record<"CM" | "CV", number[]>; V: Record<"CM" | "CV", number[]>; diseno?: DisenoChata }[];
  campos?: CamposLosa;
}

// ---------------------------------------------------------------------------------------------------------------------
// Plano de AutoCAD calcado bajo la planta de losas (como «Importar CAD» de Revit)

/** Texto del plano: contenido, punto de inserción, altura (m) y giro (°). */
export interface TextoCad { t: string; x: number; y: number; h: number; giro: number }
/** Capa del plano: su color y estado en el archivo, sus trazos ([x, y, x, y…] en m) y sus textos. */
export interface CapaCadPlano { nombre: string; color: string; aci: number; encendida: boolean; trazos: number[][]; cerrados: boolean[]; textos: TextoCad[] }
/** Plano leído por el motor (no se guarda en el proyecto: se vuelve a leer del archivo). */
export interface PlanoCadDatos {
  archivo: string; ruta: string; unidades: string; caja: [number, number, number, number]; capas: CapaCadPlano[];
  avisos: string[]; puntos: number; textos: number;
}
/** Cómo se muestra el plano en el nivel: lo que se guarda con el proyecto. */
export interface PlanoCadAjustes {
  ruta: string; archivo: string;
  /** Unidades con que se leyó: «auto» (las del archivo o por su tamaño), m, cm o mm. */
  unidades: "auto" | "m" | "cm" | "mm";
  /** Posición: traslación (m), giro (° antihorario) y escala respecto del origen del plano. */
  dx: number; dy: number; giro: number; escala: number;
  /** Bloqueado: no se mueve ni se encaja (fijar de Revit). */
  bloqueado: boolean;
  /** Detrás de vigas, columnas y muros (fondo) o delante de todo. */
  fondo: boolean;
  medioTono: boolean;
  colores: "byn" | "originales";
  /** Capas apagadas en la app. */
  ocultas: string[];
}
