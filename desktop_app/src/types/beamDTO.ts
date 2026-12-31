// Tipos del contrato con el backend motor (ipc_server / json_exporter).
// Unidades: longitudes en m, secciones en cm, momentos tonf-m, cortantes tonf, áreas cm².

export type Direccion = "X" | "Y";
export type Cara = "sup" | "inf";
/** «no_sismica»: viga solo por gravedad (sin los requisitos del cap. 21); se decide por viga, no por dirección. */
export type SistemaEstructural = "porticos" | "muros" | "albanileria" | "no_sismica";

export interface ConfiguracionArmado {
  sistema_estructural: SistemaEstructural;
  /** Versión de la E.060 con la que se diseña. */
  norma_e060: "2009" | "2019";
  /** Criterios del ACI 318 adoptados: 14/fy y s = mín(16 db, 48 de, b). */
  criterios_aci: boolean;
  /** E.060 10.5.3 (4/3·As requerido) también en vigas sísmicas; por defecto activada. Sin ella, solo en vigas por gravedad. */
  regla_4_3?: boolean;
  /** Mpr de pórticos con fs = 1.25·fy y ϕ = 1; sin ella, 1.25·Mn (E.060 21.5.4.1). */
  mpr_por_fy?: boolean;
  /** E.060 12.5.3(a): ldg × 0.7 en el gancho del nudo si el recubrimiento lateral es ≥ 6.5 cm. */
  factor_07_gancho?: boolean;
  diametros_corridas: string[];
  diametros_bastones: string[];
  diametros_estribos: string[];
  n_ramas_estribo: number;
  metodo_peralte_d: "practico" | "automatico_exacto";
  d_practico_1capa: number;
  d_practico_2capas: number;
  rec_libre: number;
  formula_vc: "simplificada" | "detallada";
  factor_servicio_vg: number;
  criterio_corte: "envolvente_exacta" | "coeficientes" | "critico";
  coef_baston_sup: number;
  coef_baston_inf_continuo: number;
  coef_baston_inf_apoyado: number;
  distancia_minima_extender_gancho: number;
  /** Dos barras iguales (mismo diámetro y cantidad) que quedan a menos de esto van de corrido (m); las que se cruzan, siempre. */
  distancia_unir_barras?: number;
  max_escalones: number;
  ahorro_minimo_escalon: number;
  h_gancho_sup: number;
  /** Pata fija del gancho (m) de las vigas chatas (15 cm); 0 o sin definir: gancho estándar. */
  pata_gancho_fija?: number;
  /** Torsión por defecto («compatibilidad») y tramos de esta viga marcados de equilibrio (los manda la app por pórtico). */
  torsion_por_defecto?: string;
  tramos_torsion_equilibrio?: number[];
  tramos_torsion_compatibilidad?: number[];
  h_gancho_inf: number;
  viga_chata_sin_vc_estribos: boolean;
  h_max_viga_chata: number;
  s_estribo_montaje: number;
  considerar_as_compresion: boolean;
  considerar_4_3: boolean;
  verificar_pandeo_estribos_16db: boolean;
  /** E.060 11.6.2.2: torsión de compatibilidad, Tu ≤ ϕTcr. */
  torsion_compatibilidad?: boolean;
  anclaje_placas: "anclado_ld" | "corrido";
  /** m: una columna interior con este largo o más a lo largo de la viga se ancla como una placa (configuración interna del
   *  motor, ver VIGAS_NOTAS «Configuraciones internas»; no se muestra en Parámetros). */
  ancho_columna_como_placa?: number;
  /** Decisión por apoyo de esta viga (la manda la app por pórtico): {índice: {corrida: pasa, bastones: pasan}}. */
  continuidad_apoyos?: Record<string, ContinuidadApoyo>;
  /** Luz de (Mn,i + Mn,d)/L en el cortante por capacidad: la del elemento en el modelo o la libre (E.060 21.5.4.1). */
  luz_cortante?: "modelo" | "libre";
  /** Los arma la app al enviar (ConfigProyecto): tramos chatos por gravedad, su recubrimiento y el × 1.25 de albañilería. */
  chatas_gravedad?: boolean;
  rec_libre_chata?: number;
  amplificar_albanileria?: boolean;
}

/** Configuración de la UI: sistema por dirección y parámetros solo de presentación. */
export interface ConfigProyecto {
  armado: ConfiguracionArmado;
  sistema_x: SistemaEstructural;
  sistema_y: SistemaEstructural;
  /** R de la E.030 en cada dirección (R₀·Ia·Ip); null: el R₀ del sistema. Tope de Mn/Mua y δu de las placas. */
  R_x?: number | null;
  R_y?: number | null;
  /** Estructura irregular (E.030): desplazamientos laterales × 0.85R; regular × 0.75R. */
  irregular?: boolean;
  recubrimiento_chata: number;
  /** Vigas solo por gravedad: las de este nivel y los de abajo (sótanos bajo la base sísmica); null: ninguno. */
  nivel_gravedad?: string | null;
  /** Tramos chatos (h ≤ h_max_viga_chata, el peralte de la losa) solo por gravedad; por defecto sí. */
  chatas_gravedad?: boolean;
  /** Vigas de la dirección de albañilería con momentos × 1.25; sin definir: solo en el sistema mixto. */
  amplificar_albanileria?: boolean;
  /** Decisión manual por pórtico (id → true: solo gravedad, false: sísmica), sobre la regla automática. */
  gravedad_vigas?: Record<string, boolean>;
  /** Tramos (índices) marcados a mano para diseñarse solo por gravedad, por pórtico, aunque el pórtico sea sísmico. */
  gravedad_tramos?: Record<string, number[]>;
  /** Tramos con torsión de equilibrio (torsor completo, E.060 11.6.2.1), por pórtico; los demás, de compatibilidad. */
  torsion_equil_tramos?: Record<string, number[]>;
  /** Apoyos anchos donde el usuario decidió que el acero pase de corrido (true) o se ancle (false), por pórtico y apoyo;
   *  lo que no está sigue a «Placas interiores». Se marca con clic derecho y vale para todo su piso típico. */
  continuidad_apoyos?: Record<string, Record<string, ContinuidadApoyo>>;
}

/** Acero de un apoyo ancho que pasa de corrido (true) o se ancla en él (false). */
export interface ContinuidadApoyo { corrida?: boolean; bastones?: boolean }

export interface Tramo {
  /** Cartela: [x (m, desde la cara izquierda), h (cm), b (cm)] por punto; vacío: sección constante. */
  perfil?: number[][];
  id_tramo: number;
  L_n: number;
  b: number;
  h: number;
  rec: number;
  fc: number;
  fy: number;
  x: number[];
  Mmax: number[];
  Mmin: number[];
  Vmax: number[];
  Vmin: number[];
  Tmax: number[];
  Tmin: number[];
  /** Extremo con M3 liberado en ETABS: ahí no rige ϕMn⁺ ≥ k1·ϕMn⁻ de la cara. */
  liberado_izq?: boolean;
  liberado_der?: boolean;
}

export interface Apoyo {
  id_apoyo: number;
  tipo: "columna" | "placa" | "viga" | "libre";
  ancho_b: number;
  peralte_h: number;
  dimension_paralela: number;
  es_extremo: boolean;
  label: string;
}

export interface VigaContinuaInput {
  id_viga: string;
  nombre: string;
  piso: string | null;
  eje: string | null;
  apoyos: Apoyo[];
  tramos: Tramo[];
}

export interface VigaEdificio {
  id_viga: string;
  label: string;
  nivel: string;
  eje: string;
  direccion: Direccion;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  b: number;
  h: number;
  viga: VigaContinuaInput;
  /** [x1, y1, x2, y2] de los nudos extremos en el modelo de barras; x1..y2 son las caras exteriores de los apoyos. */
  nodos?: number[] | null;
  /** Nombre de la viga del modelo en cada tramo («B23»). */
  etiquetas?: string[];
  /** Sección del modelo en cada tramo («VS1-05»): la que llevan los planos en planta. */
  secciones?: string[];
  /** Solo planos: eje real corrido en planta, perpendicular al analítico (m, hacia (-uy, ux) del sentido 1→2), por el punto de inserción de ETABS. */
  excentricidad?: number;
  /** Solo planos: cara superior respecto al nivel (m). */
  dz_superior?: number;
}

/** Envolvente por estación de un elemento de ETABS (claves P_max, M3_min, ... y "estaciones"). */
export type FuerzasElemento = Record<string, number[]>;

/** Sin `nivel`, el elemento se repite en todos los entrepisos (modelo demo). */
export interface Columna {
  id: string; label: string; x: number; y: number; bx: number; by: number;
  nivel?: string | null; angulo?: number; seccion?: string; fuerzas?: FuerzasElemento | null;
  forma?: string; dims?: Record<string, number>; fc?: number; fy?: number; h_viga?: number;
  fuerzas_casos?: Record<string, Record<string, number[]>>;
  /** Reacción de su nudo de apoyo por caso (globales), [{xy, CM: [F1, F2, F3, M1, M2, M3], …}]: la carga de la cimentación. */
  reacciones_base?: Record<string, number[]>[];
  /** Solo planos: centro real de la sección respecto a (x, y), en m (punto de inserción y desplazamientos de ETABS). */
  dx_fisico?: number; dy_fisico?: number;
  /** Cota (m) de su extremo superior si termina antes del nivel. */
  z_sup?: number | null;
  /** Forma «P» (sección no típica): vértices en cm, [según el eje 2, según el 3], antihorario, con el centro de su caja en (0, 0). */
  contorno?: [number, number][];
}

export interface Placa {
  id: string; label: string; x1: number; y1: number; x2: number; y2: number; espesor: number;
  nivel?: string | null; seccion?: string; fuerzas?: FuerzasElemento | null; material?: "concreto" | "albanileria";
  /** Borde superior si no llega al nivel (techo inclinado): [[d, z], …], d (m) desde (x1, y1), z la cota. */
  tope?: number[][];
}

export interface VigaSecundaria {
  id: string; label: string; nivel: string; x1: number; y1: number; x2: number; y2: number;
  b: number; h: number; seccion: string; motivo: string; fuerzas?: FuerzasElemento | null; nodos?: number[] | null;
  /** Solo planos, como en VigaEdificio. */
  excentricidad?: number; dz_superior?: number;
}

/** Viga del modelo analítico de ETABS (barra de nudo a nudo): la que entra en los análisis del motor. La app no la dibuja. */
export interface VigaAnalitica {
  id: string; label: string; nivel: string; x1: number; y1: number; x2: number; y2: number; b: number; h: number;
}

export interface InfoModelo {
  archivo?: string;
  /** Modo dominante con que se firmó SX/SY ({} si el sismo no se firmó). */
  sismo_con_signo?: Record<string, number>;
  programa?: string;
  fecha_extraccion?: string;
  analizado?: boolean;
  combo_envolvente?: string | null;
  combo_servicio?: string | null;
  resumen?: Record<string, number>;
  advertencias?: string[];
  /** f'c que no se pudieron leer de ETABS y se reemplazaron por 210 kgf/cm². */
  avisos_materiales?: string[];
  /** Columnas importadas en .40x.40 porque su sección no trae medidas (Section Designer y otras formas), una línea por sección. */
  columnas_sin_medidas?: string[];
  /** Vigas importadas en .25x.50 porque su sección no se pudo leer. */
  vigas_sin_medidas?: string[];
  modelos_auxiliares?: ModelosAuxiliaresInfo | null;
}

export interface ModelosAuxiliaresInfo {
  articulado_vg: boolean;
  corregido_axiales: boolean;
  metodo_gravedad?: "modificadores_ea" | "apoyos_z";
  /** De qué modelo salen CM y CV de las columnas: la copia con gravedad corregida o el modelo base. */
  fuerzas_columnas?: "corregido" | "base";
  factor_axial_columnas?: number;
  factor_axial_muros?: number;
  casos_gravedad_corridos?: string[];
  casos_sismicos_base?: string[];
  vigas_articuladas?: number;
  vigas_totales?: number;
  columnas_modificadas?: number;
  muros_verticales_modificados?: number;
  nudos_apoyo_z_modificados?: number;
  tiempo_total_s?: number;
}

export interface Edificio {
  nombre: string;
  fuente: "demo" | "etabs";
  /** `es_maestro` / `similar_a`: pisos típicos definidos en ETABS (Story Data: Master Story y Similar To). */
  niveles: { nombre: string; z: number; altura: number; es_maestro?: boolean; similar_a?: string | null }[];
  ejes: { nombre: string; orientacion: Direccion; coordenada: number }[];
  columnas: Columna[];
  placas: Placa[];
  /** `z`: cota real de cada vértice en descansos y tramos de escalera; vacía si el área está en la cara superior del nivel. */
  losas: { nivel: string; poligono: number[][]; espesor: number; id?: string; z?: number[]; tipo?: string; h?: number; cm?: number; cv?: number }[];
  vigas: VigaEdificio[];
  vigas_secundarias?: VigaSecundaria[];
  vigas_analiticas?: VigaAnalitica[];
  info?: InfoModelo;
}

/** SZ: sismo vertical, opcional y solo para columnas. */
export type ClaveCaso = "CM" | "CV" | "SX" | "SY" | "SZ";

/** Opciones de importación desde ETABS. */
export interface OpcionesImportar {
  ruta?: string;
  combo_envolvente?: string | null;
  combo_servicio?: string | null;
  /** Qué caso o combinación es cada carga; varios en CM o CV se suman, en sismo se envuelven. */
  casos_asignados?: Partial<Record<ClaveCaso, string[]>>;
  /** Arma la envolvente con las combinaciones E.060 a partir de CM, CV y sismo, en vez de leerla del modelo. */
  envolvente_propia?: boolean;
  usar_articulado_vg?: boolean;
  usar_corregido_axiales?: boolean;
  metodo_gravedad?: "modificadores_ea" | "apoyos_z";
  factor_axial_columnas?: number;
  factor_axial_muros?: number;
  /** Modelos auxiliares hechos por el usuario (copias del modelo modificadas solo en lo suyo); si no, los crea el programa. */
  ruta_articulado_usuario?: string | null;
  ruta_axial_usuario?: string | null;
}

export interface CasosEtabs {
  archivo: string;
  programa: string;
  analizado: boolean;
  casos: { nombre: string; tipo: string; es_combo: boolean }[];
  combo_envolvente: string | null;
  combo_servicio: string | null;
  casos_asignados?: Partial<Record<ClaveCaso, string[]>>;
}

// ---- Payload de diseño (ExportadorJSONVigaContinua) ----

export interface BarraDespiece {
  id_barra: string;
  tipo: string;
  cara: Cara;
  diametro: string;
  cantidad: number;
  capa: number;
  escalon: number;
  nivel_dibujo: number;
  geometria_svg: number[][];
  y_real: number;
  x_inicio: number;
  x_fin: number;
  longitud_total: number;
  rotulo_texto: string;
  cruce_apoyo_idx: number | null;
  apoyos_cruzados: number[];
  apoyo_idx: number | null;
  tramo_idx: number | null;
  L_izq: number | null;
  L_der: number | null;
  /** Barra unida de dos apoyos (va de corrido por un tramo) o editada que pasa otros apoyos: L_der se mide desde la cara
   *  derecha de apoyo_der_idx y L_izq desde la cara izquierda de apoyo_izq_idx (si no, desde apoyo_idx). */
  apoyo_der_idx?: number | null;
  apoyo_izq_idx?: number | null;
  gancho_inicio: number;
  gancho_fin: number;
  anclaje_inicio: string;
  anclaje_fin: string;
  /** El anidado de ganchos del apoyo corrió este extremo (no es su profundidad de diseño): no se acota. */
  anidado_inicio?: boolean;
  anidado_fin?: boolean;
  area: number;
  notas: string[];
  /** Barra que el usuario fijó con el lápiz mágico: el resto del armado se diseñó alrededor de ella. */
  fija?: boolean;
  /** Traslapes de las barras de más de 9 m (lib/traslapes.ts) y la polilínea partida en sus piezas. */
  traslapes?: { x0: number; x1: number; T: number; claseB: boolean; escalonado: boolean }[];
  piezas_svg?: number[][][];
  /** Escalonado: grupos de barras con sus propios empalmes y piezas (cada uno es una fila del despiece). */
  grupos_traslape?: { cantidad: number; traslapes: { x0: number; x1: number; T: number; claseB: boolean; escalonado: boolean }[];
    piezas: { x0: number; x1: number; L: number }[] }[];
  aviso_traslape?: string | null;
}

export interface CurvaTramo {
  tramo_idx: number;
  n_puntos: number;
  x_global: number[];
  Mu_neg: number[];
  Mu_pos: number[];
  /** Envolvente del análisis (tonf·m), sin los mínimos de diseño k1 y k2. */
  Mu_max_envolvente?: number[];
  Mu_min_envolvente?: number[];
  phiMn_sup: number[];
  phiMn_inf: number[];
  Vu: number[];
  Vu_max: number[];
  Vu_min: number[];
  /** Envolvente del torsor (tonf·m); ausente en modelos guardados antiguos. */
  Tu_max?: number[];
  Tu_min?: number[];
  phiVn: number[];
  /** Solo con los estribos del tramo editados: separación (cm) en cada punto, con las abscisas del análisis. */
  s_estribos?: number[];
  Ve_izq: number;
  Ve_der: number;
  Vu_diseno: number;
}

export interface ApoyoRender {
  apoyo_idx: number;
  x_inicio: number;
  x_fin: number;
  y_base: number;
  y_tope: number;
  /** «viga»: viga de otra dirección donde se apoya (se dibuja cortada); «libre»: punta de un voladizo (ancho cero). */
  tipo: "columna" | "placa" | "viga" | "libre";
  label: string;
  ancho: number;
  ancho_b_cm?: number;
  eje_x: number;
  es_extremo: boolean;
  /** Apoyo interior ancho (placa o columna ancha) que ancla el acero de cada tramo: la corrida con Ld recto (de corrido si
   *  las puntas casi se tocan) y los bastones con Ld recto o gancho. Lo resuelve el motor con la configuración y la
   *  decisión del usuario para ese apoyo (`continuidad_apoyos`). */
  ancla_corrida?: boolean;
  ancla_bastones?: boolean;
  /** false si la columna o placa termina en este nivel: no se dibuja muñón arriba de la viga. */
  continua_arriba?: boolean;
}

/** Corte de una viga que cruza: abscisas globales (m) y contorno como [x, profundidad bajo la cara superior] en m. */
export interface VigaCruzada {
  x_inicio: number;
  x_fin: number;
  contorno: number[][];
  /** «V-12 (25×50)»: nombre y sección (cm) de la viga que cruza. */
  etiqueta?: string;
}

export interface TramoRender {
  tramo_idx: number;
  /** Tramo diseñado solo por gravedad (chato o pórtico por gravedad) y su recubrimiento libre (cm). */
  gravedad?: boolean;
  rec_cm?: number;
  nombre: string;
  seccion: string;
  b_cm: number;
  h_cm: number;
  x_inicio: number;
  x_fin: number;
  y_fondo: number;
  y_tope: number;
  /** Cartela: [x, h (cm), b (cm)] por abscisa. `h_cm` e `y_fondo` son los del mayor peralte (engine/perfilViga.ts). */
  perfil?: number[][];
  refuerzo_inferior: string;
  /** Solicitaciones por caso en las estaciones `x_casos` (distancia desde la cara izquierda); ausentes en modelos guardados antiguos. */
  casos?: Partial<Record<CasoMemoria, { M_max: number[]; M_min: number[]; V_max: number[]; V_min: number[] }>>;
  x_casos?: number[];
  /** Sismo en la dirección del pórtico; vacío: el de mayor cortante. */
  caso_sismo?: string;
}

export type CasoMemoria = "CM" | "CV" | "SX" | "SY" | "SZ";

/** Qué se está diseñando: decide qué fuerzas se muestran y qué elementos responden al clic. */
export type ModoDiseno = "vigas" | "columnas" | "placas" | "albanileria" | "cimentacion" | "losas" | "escaleras";

export interface Cota {
  x1: number;
  x2: number;
  valor: number;
  texto: string;
  cara?: Cara;
  id_barra?: string;
  elemento?: string;
  /** Cotas de bastones: fila de la cadena (0 junto a la viga) y extremo de la barra al que llega la línea de referencia. */
  fila?: number;
  x_ref?: number;
  y_ref?: number;
}

/** Estribos de un tramo de viga. Unidades: abscisas, s1, So, Snc, S_transicion y Lo en m (las columnas usan cm). */
export interface EstriboRender {
  tramo_idx: number;
  x_estribos: number[];
  n_estribos: number;
  y_inferior: number;
  y_superior: number;
  diametro: string;
  n_ramas: number;
  s1: number;
  So: number;
  n_confinados: number;
  Snc: number;
  Lo: number;
  /** Estribos entre el confinamiento y el resto, cuando el resto no alcanza para el cortante. */
  n_transicion?: number;
  /** Separación (m) en la longitud de los traslapes del tramo, si es menor que la del resto (lib/traslapes.ts). */
  s_traslape?: number;
  S_transicion?: number;
  zonas_confinamiento: number[][];
  rotulo_texto: string;
  viga_chata: boolean;
  /** Acero de piel del tramo (el del diseño o el editado); null o ausente: sin piel. */
  piel?: PielTramo | null;
  /** Editados: distribución contada solo desde la cara izquierda (voladizos) y cantidad fija del resto (0: «rto»). */
  solo_izquierda?: boolean;
  n_resto?: number;
  editado?: boolean;
}

export interface Varilla {
  x: number;
  y: number;
  r: number;
  diametro: string;
  id_barra: string;
  tipo: string;
  capa: number;
  cara: string;
}

export interface SeccionTransversal {
  id_corte: number;
  label: string;
  tramo_idx: number;
  posicion: "izq" | "centro" | "der";
  x_local: number;
  x_global: number;
  b: number;
  h: number;
  contorno: number[][];
  estribo: number[][];
  varillas: Varilla[];
  texto_superior: string;
  texto_inferior: string;
  texto_estribo: string;
  texto_piel: string;
  /** m, espesor de la losa del modelo a cada lado (0: sin losa, viga de borde); sin ellos, la losa representativa */
  losa_izq?: number;
  losa_der?: number;
}

export interface Verificacion {
  ambito: string;
  descripcion: string;
  valor: number;
  limite: number;
  cumple: boolean;
  norma: string;
  /** Si no cumple se informa en ámbar, pero no cuenta como falla de la viga. */
  aviso?: boolean;
}

// El bloque "detallado" es el resultado completo del DetalladorContinuo (estructura amplia).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Detallado = Record<string, any>;

export interface PayloadDiseno {
  id_viga: string;
  version: string;
  viga: { id_viga: string; nombre: string; config: ConfiguracionArmado };
  geometria_global: {
    largo_total: number;
    cantidad_tramos: number;
    cantidad_apoyos: number;
    altura_maxima: number;
    y_fondo_min: number;
    /** Paso visual (m) entre niveles de bastones en elevación, por cara (json_exporter._pasos_dibujo). */
    paso_nivel?: { sup: number; inf: number };
    ejes: { apoyo_idx: number; label: string; x: number }[];
  };
  apoyos_render: ApoyoRender[];
  tramos_render: TramoRender[];
  cotas: { caras: Cota[]; ejes: Cota[]; bastones: Cota[]; total: Cota[] };
  curvas_analiticas: CurvaTramo[];
  barras_despiece: BarraDespiece[];
  estribos_render: EstriboRender[];
  /** Estribos de la viga dentro de las placas de apoyo largas (lib/estribosApoyo.ts); solo en el payload del plano. */
  estribos_apoyos?: import("../lib/estribosApoyo").EstriboApoyo[];
  /** Acero de piel por tramo para el plano (lib/pielViga.ts). */
  piel_render?: import("../lib/pielViga").PielRender[];
  secciones_transversales: SeccionTransversal[];
  resumen_diseno: {
    corridas: Record<Cara, { texto: string; diametro: string; cantidad: number; area: number; As_req: number }>;
    verificaciones: Verificacion[];
    resumen_verificaciones: { total: number; cumplen: number; fallan: number };
    advertencias: string[];
    aprobado: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [k: string]: any;
  };
  detallado?: Detallado;
  autocad?: { generado: boolean; mensaje: string };
  grupo?: string[];
  estilos_cad?: EstilosCad;
  /** Vigas que cruzan a esta, para el alzado y el plano (solo dibujo). */
  vigas_cruzadas?: VigaCruzada[];
  /** Refuerzo de suspensión donde se apoyan otras vigas en esta (E.060 11.5.8, motor/core/suspension.py). */
  suspensiones?: SuspensionViga[];
}

/** Estribos de suspensión en la zona donde llega una viga secundaria: x en el sistema de las vigas que cruzan. */
export interface SuspensionViga {
  tramo_idx: number;
  /** m: caras de la secundaria a lo largo de esta viga. */
  x_inicio: number; x_fin: number;
  nombres: string[];
  /** tonf: el de la cara que manda y el de cada cara de la principal. */
  Vu: number; Vu_caras: Record<string, number>;
  /** cm */
  hs: number; hp: number;
  /** cm² */
  Ah: number; As_colocado: number;
  diametro: string;
  n_por_lado: number;
  x_estribos: number[];
  y_inferior: number; y_superior: number;
  /** «2 + 2 estribos de suspensión Ø3/8"». */
  texto: string;
}

export interface ResumenDisenoViga {
  id_viga: string;
  aprobado: boolean;
  fallan?: number;
  total?: number;
  advertencias?: number;
  corridas?: Record<Cara, string>;
  error?: string;
}

/** Edición manual de una barra desde el popover. cantidad = 0 quita el bastón. */
export interface EdicionBarra {
  cantidad: number;
  diametro: string;
  cantidad2: number;
  diametro2: string;
  L_izq?: number | null;
  L_der?: number | null;
  gancho_exterior?: boolean;
  /** Extremos movidos a mano (abscisa global del diseño, m): mandan sobre L_izq / L_der y no siguen la regla «Anclar». */
  x_inicio?: number;
  x_fin?: number;
  /** Gancho a 90° en cada extremo, puesto o quitado a mano; sin definir, el que tenía (o ninguno si el extremo salió del apoyo). */
  con_gancho_inicio?: boolean;
  con_gancho_fin?: boolean;
  /** 2 = segunda capa (peralte efectivo de dos capas). */
  capa?: number;
  /** Barra agregada por el usuario (no viene del diseño automático). */
  nueva?: BarraDespiece;
}

/**
 * Lápiz mágico: barras que el usuario fijó (se respetan tal cual) y zonas donde quitó un bastón (apoyo_idx) o un
 * balancín (tramo_idx); el motor diseña el resto del armado alrededor y no vuelve a poner lo quitado.
 */
export interface ArmadoFijo {
  barras: BarraDespiece[];
  prohibidas: { cara: Cara; apoyo_idx?: number; tramo_idx?: number }[];
}

/** Edición manual de los estribos de un tramo desde el popover «Estribos · Tramo N». Separaciones en m, como EstriboRender. */
/** Acero de piel de un tramo (torsión o piel, E.060 11.6.6.2 / 10.6.7): barras por cara lateral y su diámetro. */
export interface PielTramo {
  n: number;
  diametro: string;
}

export interface EdicionEstribo {
  /** Acero de piel elegido a mano; null: sin piel; ausente: el que propone el diseño. */
  piel?: PielTramo | null;
  diametro: string;
  n_ramas: number;
  solo_izquierda: boolean;
  n1: number;
  s1: number;
  n_confinados: number;
  So: number;
  /** Transición entre el confinamiento y el resto; 0 o ausente: sin transición. */
  n_transicion?: number;
  S_transicion?: number;
  n_resto: number;
  Snc: number;
}

/** Desplazamiento gráfico (m) de una columna o placa en planta, para planos y visualización. */
export interface OffsetApoyo {
  dx: number;
  dy: number;
}

/** Capa de AutoCAD configurable en «Exportar a AutoCAD». lineweight en mm. */
export interface CapaCad {
  elemento: string;
  clave: string;
  nombre: string;
  color: number;
  linetype: string;
  lineweight: number;
}

export interface EstilosCad {
  formato: string;
  capas: CapaCad[];
  texto: { estilo: string; fuente: string; factor_ancho: number; altura_titulo: number; altura_textos: number; altura_despiece: number; inclinacion: number };
  cotas: { estilo: string; altura_texto: number; marca_oblicua: number; decimales: number };
}
