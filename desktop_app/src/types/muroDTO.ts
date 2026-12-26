// Tipos del diseño de muros (motor/muros_engine.py). Sección en cm (ejes locales 2-3, origen en el centroide),
// fuerzas en tonf y tonf·m, P con compresión positiva.

export interface BarraMuro { id: number; x: number; y: number; d: string; area?: number; zona: string }

/** Acero horizontal del alma: «interior» por dentro de la malla vertical, recto hasta el borde; «exterior» por fuera de
 *  la vertical, con un grifado 1:6 para entrar al núcleo confinado del borde (la vertical va un Ø horizontal más adentro). */
export type ArmadoHorizontalMuro = "interior" | "exterior";

export interface PanelMuro {
  id: string; x1: number; y1: number; x2: number; y2: number; t: number;
  d_malla_v?: string; s_malla_v?: number;
  d_malla_h?: string; s_malla_h?: number;
  cortinas?: number;
  eje_corte?: "auto" | "2" | "3" | "ninguno";
  armado_h?: ArmadoHorizontalMuro;
  /** Grapas que confinan la malla vertical del alma (exigidas si ρv > 1 %, 11.10.9): una barra sí y otra no, o todas. */
  grapas_alma?: GrapasAlma;
}

export type GrapasAlma = "ninguna" | "alternadas" | "continuas";

export interface ZonaBordeMuro {
  id: string; panel: string; poligono: number[][]; largo: number; espesor: number; d: string; tipo: string;
  d_esquina?: string; d_borde_b?: string; d_borde_L?: string;
  s_b?: number; s_L?: number;
  d_estribo?: string; s_estribo?: number;
  rec_libre?: number; con_barras?: boolean;
  n_estribos_cerrados?: number; extremo?: number;
  /** Grapas pedidas por Ash ⊥ L (las que exige hx van siempre); motor: ZonaBorde.n_grapas. */
  n_grapas?: number;
  /** Elemento de borde intermedio: abscisa de su centro sobre el eje del paño, desde (x1, y1) (cm). Sin valor, va en el
   *  extremo `extremo` del paño. */
  centro?: number | null;
  /** Columnas de barras (0 = la de la cara del borde) a las que se les quitó la grapa de la regla automática. */
  grapas_omitidas?: number[];
  /** Estribos y grapas dibujados a mano, anclados a las barras por su posición (cm). */
  extras?: ExtraZonaMuro[];
}

export interface ExtraZonaMuro {
  tipo: "E" | "G"; nombre: string;
  /** Estribo: dos barras en esquinas opuestas. Grapa: las dos barras que une. */
  a: [number, number]; b: [number, number];
  d?: string;
}

export interface SeccionMuro {
  nombre: string; angulo: number; origen: number[];
  poligonos: number[][][]; paneles: PanelMuro[]; zonas: ZonaBordeMuro[]; barras: BarraMuro[];
  propiedades?: { Ag: number; As: number; rho: number; I33: number; I22: number; limites: number[] };
}

/** `direccion`: sismo de la combinación (X o Y); sin dirección, gravedad o una carga escrita que vale para los dos ejes. */
export interface CargaMuro { combo: string; P: number; M2?: number; M3?: number; V2?: number; V3?: number; ubicacion?: string; sismica?: boolean | null; direccion?: "X" | "Y" | null;
  /** Carga muerta del piso (tonf, compresión +) y altura de su base sobre la del muro (m): fricción y altura crítica. */
  P_cm?: number | null; z_base?: number | null }

export interface MaterialesMuro { fc: number; fy: number; Ec?: number | null; Es?: number }

export interface OpcionesMuro {
  hm: number; delta_u: number | null; R: number; amplificacion_min: number;
  /** δu escrito por dirección (m): manda sobre el de ETABS. */
  delta_u_x?: number | null; delta_u_y?: number | null;
  /** Desplazamiento elástico del tope con el sismo reducido (m), leído de ETABS: δu = desp × 0.75R (0.85R si es irregular). */
  desp_x?: number | null; desp_y?: number | null;
  /** Del proyecto (Parámetros de diseño): R de cada dirección y estructura irregular. */
  R_x?: number | null; R_y?: number | null; irregular?: boolean;
  /** Del modelo: altura del piso sobre la base del muro, de sus dos primeros pisos y su nivel más bajo (21.9.5.3). */
  z_base?: number | null; h_dos_pisos?: number | null; nivel_base?: string | null;
  /** Del modelo: el muro nace en la base del edificio (si no, bordes por esfuerzos, 21.9.7.5). */
  continuo_desde_base?: boolean;
  /** Del modelo: vigas que llegan perpendiculares a un paño (21.9.3.5): posición s y ancho b en cm, Mu en tonf·m. */
  vigas_perpendiculares?: VigaPerpendicular[] | null;
  /** f'c de la placa (kgf/cm²): el de su material en ETABS o el escrito; fy es uno para todo el proyecto. */
  fc?: number | null;
  /** Ec de la placa (kgf/cm²): el de su material en ETABS (sin él, 15000·√f'c). */
  Ec?: number | null;
  /** Para un piso alto: χ = Mn/Mua de cada combinación y altura crítica de la base, por eje. */
  chi_base?: Record<string, Record<string, number>> | null; h_critica?: Record<string, number> | null;
  /** m, altura del piso entre apoyos laterales (espesor mínimo del alma, E.060 21.9.3.2). */
  hu?: number | null;
  /** null: cada paño usa su malla horizontal (lo normal); con valor, reemplaza la de todos los paños. */
  d_horizontal: string | null; s_horizontal: number | null; d_estribo: string;
  /** Factor sobre δu/hm en el límite de c de los bordes: 1 = E.060-2009 21.9.7.4; 1.5 = ACI 318-19 18.10.6.2 (propuesta E.060). */
  factor_desplazamiento?: number;
  /** Método de esfuerzos (21.9.7.5) con σu (kgf/cm²) ingresado a mano; sin marcar rige el de desplazamientos. */
  esfuerzo_manual?: boolean; sigma_manual?: number | null;
}

export interface OpcionesArmadoMuro { d_borde: string; d_malla: string; s_malla: number; s_borde: number; largo_borde: number | null; rec_libre: number; armado_h?: ArmadoHorizontalMuro }

export interface CurvaPM { theta: number; c: number[]; Pn: number[]; M2: number[]; M3: number[]; phi: number[]; Pu: number[]; Mu2: number[]; Mu3: number[] }
export interface DiagramaEje { P: number[]; M_pos: number[]; M_neg: number[] }

/** Punto de la curva M-φ, como una fila de «Details» del Section Designer de SAP2000: φ (1/m), M (tonf·m), c (cm), εc de la
 *  fibra extrema (compresión +), εs de la barra más traccionada, eje neutro desde el centroide (m, «Neutral Axis») y las
 *  fuerzas del concreto y del acero (tonf). */
export interface PuntoMC { phi: number; M: number; M2: number; M3: number; c: number; ec: number; es: number; na?: number; Cc?: number; Cs?: number; Ts?: number }
/** `puntos`: la tabla de SAP (n curvaturas); las lecturas (εc = 0.003, fluencia, fallas) son interpolaciones lineales en ella. */
export interface CurvaMC { P: number; theta: number; fin: string; n?: number; puntos: (PuntoMC | null)[]; punto_003: PuntoMC | null; fluencia: PuntoMC | null; maximo: PuntoMC | null;
  falla_concreto?: PuntoMC | null; falla_acero?: PuntoMC | null; /** cm, c con εc = 0.003 resuelto sin la tabla (al que tiende SAP con más puntos). */ c_directo?: number | null; }

/** Fila de flexocompresión. dc: D/C con excentricidad constante (gobierna); dc_p: D/C a carga axial constante;
 *  psi: ángulo del momento resultante desde +M3 hacia +M2; plano: diagramas P-M en ese plano (rama + = ψ, − = ψ + 180°). */
export interface FilaFlexo {
  combo: string; ubicacion: string; P: number; M2: number; M3: number; dc: number; phiPn?: number | null; phiM2?: number | null; phiM3?: number | null;
  psi?: number; MR?: number; dc_p?: number; phiMn_P?: number; plano?: { nominal: DiagramaEje; reducido: DiagramaEje };
}
/** Intersección de la curva nominal con P = Pu: Mn = M1 + α(M2 − M1) entre los niveles P1 ≤ Pu ≤ P2. */
export interface InterseccionPM { P1: number; M1: number; P2: number; M2: number; alfa: number; M: number }
export interface FilaCorte {
  combo: string; ubicacion: string; P?: number; Vua: number; Mua: number; Mn: number | null; factor: number; Vu: number; dc: number;
  /** 11.10.6: factor (1 − Nu/35Ag) del Vc con tracción axial; Vc y ϕVn de la combinación (tonf). */
  fac_traccion?: number; Vc?: number; phiVn?: number;
  chi?: number | null; interseccion?: InterseccionPM | null; Mpr?: number | null;
}
export interface PanelCorteInfo {
  /** lw: largo resistente del paño (Acv); lm: largo total del muro en su recta (αc, 11.10.5). */
  panel: string; lw: number; lm?: number; t: number; d: number; alfa_c: number; rho_h: number;
  Vc?: number; Vs?: number; phiVn?: number;
  /** Tramo que resiste el corte sobre el eje del paño (cm desde x1, y1): todo el concreto continuo en su dirección. */
  s_ini?: number; s_fin?: number;
}
export interface CorteEje { lm: number; direccion?: "X" | "Y"; R?: number; tope?: number; h_critica?: number; chi?: Record<string, number>; Vc: number; Vs: number; Vn_max: number; phiVn: number; filas: FilaCorte[]; dc: number; cumple: boolean; paneles: PanelCorteInfo[]; gobernante?: number | null }

export interface PlanoBorde {
  eje: string; theta: number; lado: string; lm: number; c_lim: number; requiere: boolean; l_conf: number;
  /** Dirección del sismo del eje, su δu (m), de dónde sale («ETABS», «manual» o «mínimo»: 0.005·hm), δu/hm y R. */
  direccion?: "X" | "Y"; delta_u?: number; fuente_delta?: "ETABS" | "manual" | "mínimo"; delta_hm?: number; R?: number;
  /** Límite con la E.060-2009 (sin el factor de desplazamiento) y altura del borde máx(lm, Mu/4Vu), en cm. */
  c_lim_e060?: number; h_conf?: number;
  l_conf_exacto?: number; c_medio?: number; c_menos_01lw?: number; lb_actual?: number;
  /** Espesor del ala comprimida + 30 cm (21.9.7.6 b); null sin ala. */
  ala_mas_30?: number | null;
  /** La zona modelada en ese extremo alcanza la longitud de confinamiento exigida. */
  lb_cumple?: boolean;
  /** Mayor σ = Pu/Ag + Mu·y/I de todas las combinaciones sísmicas (criterio por esfuerzos 21.9.7.5). */
  sigma_max?: number;
  sigma_requiere: boolean; sigma_lim: number;
  /** sin_momento: ninguna combinación sísmica flexiona hacia este lado; c se informa con la de mayor Pu. */
  critico: { combo: string; ubicacion: string; P: number; M: number; V?: number; c: number; es: number; sigma: number; sin_momento?: boolean };
}

export interface FilaBiaxialBorde {
  combo: string; ubicacion: string; P: number; M2: number; M3: number;
  theta: number; lm: number; c: number; c_lim: number; requiere: boolean; l_conf: number;
}

export interface FilaCuantia {
  panel: string; t: number; rho_h: number; rho_v: number; rho_v_min: number; s_v: number; s_h: number;
  d_h?: string; d_v?: string; cortinas?: number; s_max: number;
  cumple_h?: boolean; cumple_v?: boolean; cumple: boolean;
  /** 21.9.4.3: dos capas si t ≥ 20 cm o Vu > 0.53·√f'c·Acv. */
  requiere_dos_capas?: boolean; cumple_capas?: boolean;
  /** 21.9.3.2: espesor mínimo del alma (cm); se informa sin contar en `cumple`. */
  t_min?: number; cumple_espesor?: boolean;
  /** El paño es todo elemento de borde (sin alma): las cuantías del alma no se le aplican. */
  es_borde?: boolean; largo_alma?: number;
  /** 11.10.9: con ρv > 1 % la malla vertical se confina con grapas (s en cm, 7.10.5.2). */
  grapas?: GrapasAlma; s_grapas?: number; exige_grapas?: boolean; cumple_grapas?: boolean;
}

/** Fila de verificación del motor: valor (cond) límite. */
export interface CheckMuro { nombre: string; valor: number; limite: number; cond: "≤" | "≥"; cumple: boolean }

/** Refuerzo transversal COLOCADO en una zona de borde, verificado por el motor (diseno.verificar_transversal). */
export interface TransversalBorde {
  zona: string; b: number; L: number; estribo: string; s_prov: number; s: number; s_max: number;
  s_b3: number; s_o: number; hx: number; hx_max: number;
  ramas_b: number; ramas_L: number; Ash_b: number; Ash_L: number;
  n_estribos_cerrados: number; grapas: number; estribos_extra?: number; grapas_extra?: number; l_pata: number; l_pata_max: number;
  /** Cuantía horizontal que exige el corte del paño (las ramas ∥ L la cubren) y peso del transversal por metro de altura. */
  rho_h?: number; kg_m?: number;
  /** Falso si el muro no requiere bordes: refuerzo concentrado con 21.9.7.7 a. */
  requerido?: boolean;
  checks: CheckMuro[]; cumple: boolean;
}

export interface VigaPerpendicular { viga: string; panel: string; s: number; b: number; Mu: number }

/** Zona del paño bajo una viga perpendicular diseñada como columna (21.9.3.5); cm, cm², tonf·m. */
export interface ZonaBajoViga { viga: string; panel: string; b: number; b_ef: number; As: number; d: number; Mu: number; phiMn: number; dc: number; cumple: boolean }

/** Corte fuera del plano de un eje: cada paño como losa, ϕVc = ϕ·0.53√f'c·b·d (11.12.1.1). */
export interface CorteFueraPlano {
  paneles: { panel: string; b: number; d: number; phiVc: number }[];
  phiVc: number; dc: number; cumple: boolean; gobernante: number | null;
  filas: { combo: string; ubicacion: string; Vu: number; dc: number }[];
}

export interface ResultadoMuro {
  seccion: SeccionMuro;
  materiales: { concreto: Record<string, number | string | null>; acero: Record<string, number | string | null> };
  superficie: {
    resumen: { Po: number; Pn_max: number; phiPn_max: number; Pt: number; Ag: number; As: number; rho: number };
    curvas: CurvaPM[];
    M3: { nominal: DiagramaEje; reducido: DiagramaEje; probable?: DiagramaEje };
    M2: { nominal: DiagramaEje; reducido: DiagramaEje; probable?: DiagramaEje };
  };
  momento_curvatura: CurvaMC;
  cargas: CargaMuro[];
  flexocompresion: { filas: FilaFlexo[]; dc: number; cumple: boolean };
  corte: Record<string, CorteEje>;
  /** Corte perpendicular al plano (11.10.1 → 11.12.1.1) en el eje sin paños paralelos (V3 de una placa rectangular). */
  corte_fuera_plano?: Record<string, CorteFueraPlano>;
  zona_vigas?: ZonaBajoViga[];
  bordes: {
    delta_hm: number; factor?: number; planos: PlanoBorde[]; biaxial?: FilaBiaxialBorde[];
    /** «esfuerzos»: rige σu ingresado (21.9.7.5); sigma_descontinuar = 0.15·f'c. */
    metodo?: "desplazamientos" | "esfuerzos"; sigma_manual?: number | null; sigma_descontinuar?: number;
  };
  cuantias: { filas: FilaCuantia[]; cumple: boolean };
  transversal_bordes: TransversalBorde[];
  resumen: { dc_flexion: number; dc_corte: number; requiere_bordes: boolean; cumple: boolean; cumple_bordes?: boolean; cumple_friccion?: boolean };
  /** Corte por fricción en la junta de la base del piso (E.060 21.9.8), por eje. */
  friccion?: Record<string, { Av: number; mu: number; dc: number; cumple: boolean; filas: { combo: string; ubicacion: string; Nu: number; Vu: number; phiVn: number; dc: number }[] }>;
  /** Gancho de la malla horizontal en el núcleo de cada borde (E.060 21.9.7.6 g), cm. */
  anclaje_horizontal?: { panel: string; zona: string; d: string; ldh: number; disponible: number; largo: number; cumple: boolean }[];
  /** Empalme del refuerzo vertical por diámetro (cm): T del proyecto y 1.25·T en la altura crítica; null: mecánico. */
  empalmes?: { d: string; Ls: number | null; Ls_critica: number | null }[];
  opciones?: Partial<OpcionesMuro> & { phi_corte?: number; amplificacion_min?: number; factor_db?: number; rec_libre?: number };
}

export interface PierLista { id: string; nivel: string; label: string; paneles: number; largo: number }
