// Recalculo instantáneo de ϕMn(x) en el frontend tras editar barras en el popover.
// Port fiel de motor/core/flexion.py (calcular_phiMn_exacto, peralte_efectivo) y de
// cortes_teoricos.calcular_ld_e060. El diseño automático sigue a cargo de Python.

import { esCartela, hEn, largoInclinado, seccionEn, subidaFondo, trazoBarra } from "./perfilViga";
import type {
  SistemaEstructural,
  BarraDespiece, Cara, ConfiguracionArmado, CurvaTramo, EdicionBarra, EdicionEstribo, EstriboRender, PayloadDiseno, Verificacion,
} from "../types/beamDTO";
import { formatoCota } from "../lib/geometria";
import { asRequerido, rhoMax } from "../lib/norma";
import { esTramoChato } from "../lib/sistemaViga";
import { areaBarra, diamBarra } from "./aceros";

const PHI_FLEXION = 0.9;
const PHI_CORTANTE = 0.85;
const SEPARACION_CAPAS = 2.5;
export const REC_ANCLAJE_APOYO = 0.05;
/** Separación entre ganchos concéntricos de un apoyo extremo (m), como core/constantes.py. */
export const DX_GANCHO = 0.022;
/** Separación mínima entre las puntas de las patas superior e inferior (m), como json_exporter. */
const HOLGURA_PATAS = 0.02;

export interface SeccionTramo {
  b: number;
  h: number;
  rec_libre: number;
  fc: number;
  fy: number;
  Es: number;
  /** kgf/cm², el del material de ETABS (el motor ya lo resolvió: sin él, 15000·√f'c). */
  Ec: number;
  db_estribo: number;
  /** Versión de la E.060 elegida: fija las constantes de ld y ldg. */
  norma: "2009" | "2019";
  /** E.060 12.5.3(a) activado en la configuración. */
  factor07: boolean;
  /** ψt = 1.3 (barra superior con 30 cm o más de concreto fresco debajo, Tabla 12.2): h ≥ 30 + d práctico de 1 capa, como
   *  DetalladorContinuo._es_barra_superior_ld. */
  superior: boolean;
}

export const beta1 = (fc: number): number => (fc <= 280 ? 0.85 : Math.max(0.65, 0.85 - 0.05 * ((fc - 280) / 70)));


/** ϕMn (tonf·m) solo con el acero en tracción, como el motor (DisenoFlexion.calcular_phiMn_exacto): a = As·fy/(0.85·f'c·b).
 *  El acero en compresión cuenta solo donde la sección lo exige: con A' considerado y As_t por encima de `asMaxSimple`
 *  (ρmáx·b·d), por equilibrio y compatibilidad (E.060 10.3.4). Sin `asMaxSimple`, siempre solo tracción. */
export function phiMnExacto(As_t: number, d_t: number, As_c: number, d_c: number, s: SeccionTramo,
                            considerarCompresion: boolean, asMaxSimple = Infinity): number {
  if (As_t <= 0) return 0;
  const { fc, fy, Es, b } = s;
  const b1 = beta1(fc);
  let Mn: number;
  if (!considerarCompresion || As_c <= 0 || As_t <= asMaxSimple + 1e-6) {
    const a = (As_t * fy) / (0.85 * fc * b);
    Mn = As_t * fy * (d_t - a / 2);
    return (PHI_FLEXION * Mn) / 1e5;
  }
  const aF = (Math.max(0, As_t - As_c) * fy) / (0.85 * fc * b);
  const cF = aF / b1;
  const epsP = cF > 0 ? (0.003 * (cF - d_c)) / cF : 0;
  if (epsP >= fy / (Es || 2e6)) {
    Mn = (As_t - As_c) * fy * (d_t - aF / 2) + As_c * fy * (d_t - d_c);
  } else {
    const A = 0.85 * fc * b1 * b;
    const B = 0.003 * Es * As_c - As_t * fy;
    const C = -0.003 * Es * As_c * d_c;
    const disc = B * B - 4 * A * C;
    const c = disc >= 0 ? (-B + Math.sqrt(disc)) / (2 * A) : 0;
    if (disc < 0 || c <= d_c) {
      const a = (As_t * fy) / (0.85 * fc * b);
      Mn = As_t * fy * (d_t - a / 2);
    } else {
      const a = b1 * c;
      const fsP = Math.min(fy, Math.max(0, (0.003 * Es * (c - d_c)) / c));
      Mn = 0.85 * fc * a * b * (d_t - a / 2) + As_c * fsP * (d_t - d_c);
    }
  }
  return (PHI_FLEXION * Mn) / 1e5;
}

export function peralteEfectivo(cfg: ConfiguracionArmado, s: SeccionTramo, dbLong: number, nCapas: number): number {
  if (cfg.metodo_peralte_d === "practico") {
    if (nCapas >= 3) return s.h - (2 * cfg.d_practico_2capas - cfg.d_practico_1capa);
    return s.h - (nCapas >= 2 ? cfg.d_practico_2capas : cfg.d_practico_1capa);
  }
  if (nCapas >= 3) return s.h - s.rec_libre - s.db_estribo - 1.5 * dbLong - SEPARACION_CAPAS;
  if (nCapas >= 2) return s.h - s.rec_libre - s.db_estribo - dbLong - SEPARACION_CAPAS / 2;
  return s.h - s.rec_libre - s.db_estribo - dbLong / 2;
}

/**
 * Longitud de desarrollo recta en tracción (cm), como CalculadorCortesTeoricos.calcular_ld_e060: E.060-2009 Tabla 12.1 en
 * kgf/cm² (Anexo II), C = 8.2 (db ≤ 3/4") ó 6.6 (db > 3/4"); con la E.060 (2026), las del ACI 318 (6.6 y 5.3). ld ≥ 30 cm.
 */
export function ldE060(db: number, esSuperior: boolean, fc: number, fy: number, norma: "2009" | "2019" = "2009"): number {
  if (db <= 0) return 0;
  const menor34 = db <= 1.905 + 1e-6;
  const C = norma === "2019" ? (menor34 ? 6.6 : 5.3) : menor34 ? 8.2 : 6.6;
  const psi = esSuperior ? 1.3 : 1.0;
  return Math.max(30, (psi * fy * db) / (C * Math.sqrt(fc)));
}

const redondear05 = (x: number): number => Math.ceil(x / 0.05 - 1e-6) * 0.05;

export function seccionesDePayload(p: PayloadDiseno): SeccionTramo[] {
  const det = p.detallado;
  return p.tramos_render.map((tr, k) => {
    const t = det?.tramos?.[k];
    const nomEst: string = t?.estribos?.nom_est ?? '3/8"';
    return {
      b: tr.b_cm, h: tr.h_cm, rec_libre: t?.seccion?.rec_libre ?? 4,
      fc: t?.materiales?.fc ?? 210, fy: t?.materiales?.fy ?? 4200, Es: t?.materiales?.Es ?? 2e6,
      Ec: t?.materiales?.Ec ?? 15000 * Math.sqrt(t?.materiales?.fc ?? 210),
      db_estribo: diamBarra(nomEst) || 0.95,
      norma: det?.config?.norma_e060 === "2019" ? "2019" : "2009",
      factor07: det?.config?.factor_07_gancho !== false,
      superior: tr.h_cm >= 30 + (p.viga.config?.d_practico_1capa ?? 6) - 1e-9,
    };
  });
}

/** Pata del gancho estándar a 90°, medida por fuera (m): 12 db después del doblez (E.060 7.1.2) más el radio del doblez
 *  y la barra; D = 6 db hasta Ø1" y 8 db de Ø1 1/8" a Ø1 3/8" (E.060 7.2.1) → 16 db o 17 db (= pata_gancho_90 del motor). */
/** Pata típica del gancho que termina junto a un tramo chato (m): cabe en su peralte (PATA_GANCHO_CHATA del motor). */
export const PATA_GANCHO_CHATA = 0.15;

export const pataGancho90 = (dbCm: number): number => ((12 + (dbCm <= 2.54 + 1e-6 ? 6 : 8) / 2 + 1) * dbCm) / 100;

/** Longitud de la pata del gancho a 90° (m): la de la configuración, no menos que la del gancho estándar (como
 *  DetalladorContinuo._gancho), redondeada al múltiplo superior de 5 cm. */
export const ganchoDe = (cfg: ConfiguracionArmado, cara: Cara, db: number): number =>
  cfg.pata_gancho_fija ? cfg.pata_gancho_fija : Number((Math.ceil(Math.max(cara === "sup" ? cfg.h_gancho_sup : cfg.h_gancho_inf, pataGancho90(db)) / 0.05 - 1e-6) * 0.05).toFixed(2));

/** ldh (cm) del gancho a 90°: E.060 12.5 (0.075·fy·db/√f'c, ×0.7 de 12.5.3a) o fy·db/(17.2·√f'c) del ACI con la E.060 (2026). */
/** `sismico`: en una viga de apoyo (tramo de gravedad) no rige la expresión sísmica de la E.060 (2026). */
const ldhE060 = (db: number, s: SeccionTramo, f07: number, sismico = true): number =>
  Math.max(15, 8 * db, sismico && s.norma === "2019" ? (s.fy * db) / (17.2 * Math.sqrt(s.fc)) : (f07 * 0.075 * s.fy * db) / Math.sqrt(s.fc));

/** ldh (m, al múltiplo de 5 cm) de un gancho dentro de un apoyo: ×0.7 si el recubrimiento lateral es ≥ 6.5 cm (12.5.3a). */
function ldhEnApoyo(a: PayloadDiseno["apoyos_render"][number], s: SeccionTramo, db: number): number {
  const recLat = ((a.ancho_b_cm ?? s.b) - s.b) / 2 + s.rec_libre + s.db_estribo;
  return redondear05(ldhE060(db, s, s.factor07 && recLat >= 6.5 - 1e-9 ? 0.7 : 1) / 100);
}

/** Apoyo interior ancho —placa, o columna de `ancho_columna_como_placa` o más a lo largo de la viga—: ancla el acero de cada
 *  tramo o lo pasa de corrido, según «Placas interiores» o lo que el usuario decidió para él (VigaContinua._anclajes_apoyo).
 *  En pórticos una columna no ancla en su mitad (21.7.2.3), salvo que sus dos tramos sean solo por gravedad: con los tramos
 *  (`p`) y su índice, la columna ancha de pórticos no cuenta (igual que el motor). */
export const apoyoAncho = (cfg: ConfiguracionArmado, a: PayloadDiseno["apoyos_render"][number], p?: PayloadDiseno, idx?: number): boolean => {
  const desde = cfg.ancho_columna_como_placa ?? 1;
  if (a.es_extremo) return false;
  if (a.tipo === "placa") return true;
  if (a.tipo !== "columna" || desde <= 0 || a.ancho < desde - 1e-9) return false;
  if (cfg.sistema_estructural === "porticos" && p && idx !== undefined) {
    const vecinos = p.tramos_render.filter((t) => t.tramo_idx === idx - 1 || t.tramo_idx === idx);
    if (vecinos.some((t) => !t.gravedad)) return false;
  }
  return true;
};

/**
 * Apoyo interior ancho que ancla sus bastones (placa o columna ancha; como NudoApoyo.modo_anclaje): cada lado en su mitad,
 * (ancho − rec)/2; Ld recto si cabe, si no gancho a 90° con ldh; si tampoco, la barra pasa. null si no es ese caso.
 */
export function anclajePlaca(p: PayloadDiseno, idx: number, db: number, cara: Cara, s: SeccionTramo): { anclaje: string; largo: number; gancho: number } | null {
  const a = p.apoyos_render[idx];
  const cfg = p.viga.config;
  // Diseños guardados antes de `ancla_bastones`: la opción de placas interiores
  const ancla = a.ancla_bastones ?? (a.tipo === "placa" && cfg.anclaje_placas === "anclado_ld");
  if (a.es_extremo || !ancla) return null;
  const disp = (a.ancho - REC_ANCLAJE_APOYO) / 2 + 1e-9;
  // Placa de pórticos o dual II: el ld recto fuera del núcleo del borde × 1.6 (E.060 21.7.5.2); sin la ubicación del
  // núcleo, todo el ld (como DetalladorContinuo._factor_nucleo)
  const vecinos = [p.tramos_render[idx - 1], p.tramos_render[idx]].filter(Boolean);
  const nucleo = a.tipo === "placa" && cfg.sistema_estructural === "porticos" && vecinos.some((q) => !q.gravedad) ? 1.6 : 1;
  const ld = redondear05(nucleo * ldE060(db, cara === "sup" && s.superior, s.fc, s.fy, s.norma) / 100);
  if (ld <= disp) return { anclaje: "anclado_ld", largo: ld, gancho: 0 };
  const ldh = ldhEnApoyo(a, s, db);
  return ldh <= disp ? { anclaje: "anclado_gancho", largo: ldh, gancho: ganchoDe(cfg, cara, db) } : null;
}

/**
 * Extremo de una barra que llega a un apoyo (a la izquierda de su tramo si `lado` es «izq»): gancho en columna
 * extrema, Ld recto o gancho en su mitad de una placa anclada, o pasa el apoyo interior hasta completar Ld
 * (como DetalladorContinuo._anclar_en_apoyo).
 */
export function anclarEnApoyo(p: PayloadDiseno, idx: number, lado: "izq" | "der", db: number, cara: Cara,
                              s: SeccionTramo): { x: number; anclaje: string; gancho: number } {
  const a = p.apoyos_render[idx];
  const cfg = p.viga.config;
  if (a.es_extremo) {
    return { x: lado === "izq" ? a.x_inicio + REC_ANCLAJE_APOYO : a.x_fin - REC_ANCLAJE_APOYO, anclaje: "gancho_90", gancho: ganchoDe(cfg, cara, db) };
  }
  const ld = redondear05(ldE060(db, cara === "sup" && s.superior, s.fc, s.fy, s.norma) / 100);
  const enPlaca = anclajePlaca(p, idx, db, cara, s);
  if (enPlaca) return { x: lado === "izq" ? a.x_fin - enPlaca.largo : a.x_inicio + enPlaca.largo, anclaje: enPlaca.anclaje, gancho: enPlaca.gancho };
  if (lado === "izq") {
    const t = p.tramos_render[idx - 1];
    return { x: Math.max(Math.min(a.x_inicio, a.x_fin - ld), t?.x_inicio ?? -Infinity), anclaje: "pasante", gancho: 0 };
  }
  const t = p.tramos_render[idx];
  return { x: Math.min(Math.max(a.x_fin, a.x_inicio + ld), t?.x_fin ?? Infinity), anclaje: "pasante", gancho: 0 };
}

/**
 * Ganchos de los extremos de la viga tras editar: pata común que cumple 12 db en todas, puntas alineadas y planos
 * concéntricos sin huecos, a la separación que eligió el motor, como json_exporter._anidar_ganchos.
 */
function anidarGanchos(p: PayloadDiseno, barras: BarraDespiece[], ediciones: Record<string, EdicionBarra>): BarraDespiece[] {
  const cfg = p.viga.config;
  const out = barras.map((b) => ({ ...b, geometria_svg: b.geometria_svg.map((q) => [...q]) }));
  ([[true, p.apoyos_render[0].x_inicio + REC_ANCLAJE_APOYO, 1], [false, p.apoyos_render[p.apoyos_render.length - 1].x_fin - REC_ANCLAJE_APOYO, -1]] as const).forEach(([inicio, base, sentido]) => {
    // La separación visible (PASO_GANCHOS del motor) si ningún gancho pierde su ldh; si no, DX_GANCHO
    const paso: number = p.detallado?.paso_ganchos?.[inicio ? "inicio" : "fin"] ?? DX_GANCHO;
    let puntaSup: number | null = null, desfase = 0;
    (["sup", "inf"] as const).forEach((cara) => {
      const delExtremo = (b: BarraDespiece) => (inicio ? b.gancho_inicio : b.gancho_fin) > 0 && (inicio ? b.anclaje_inicio : b.anclaje_fin) === "gancho_90";
      const grupo = out.filter((b) => b.cara === cara && delExtremo(b)).sort((a, b) => a.nivel_dibujo - b.nivel_dibujo);
      if (!grupo.length) return;
      // Junto a un tramo chato, la pata típica de 15 cm, como DetalladorContinuo._igualar_patas
      const tramo = inicio ? p.tramos_render[0] : p.tramos_render[p.tramos_render.length - 1];
      const hCara = tramo ? hEn(tramo, inicio ? tramo.x_inicio : tramo.x_fin) : 0;
      const chato = cfg.chatas_gravedad !== false && !!tramo && esTramoChato(hCara, cfg.h_max_viga_chata);
      // Punta de una cartela: la pata cabe entre los recubrimientos (motor: _igualar_patas)
      const pataChata = esCartela(tramo) ? Math.min(PATA_GANCHO_CHATA, Math.max(0.10, Math.floor((hCara - 2 * (tramo.rec_cm ?? 4)) / 5 + 1e-6) * 0.05)) : PATA_GANCHO_CHATA;
      const estandar = Math.max(...grupo.map((b) => ganchoDe(cfg, cara, dbMaxBarra(b, ediciones[b.id_barra]))));
      const pata = chato ? Math.min(estandar, pataChata) : estandar;
      const g0 = grupo[0].geometria_svg;
      const punta = g0[inicio ? 1 : g0.length - 2][1] + (cara === "sup" ? -pata : pata);
      if (cara === "sup") puntaSup = punta;
      else if (puntaSup !== null && punta >= puntaSup - HOLGURA_PATAS) desfase = out.filter((b) => b.cara === "sup" && (inicio ? b.gancho_inicio : b.gancho_fin) > 0 && (inicio ? b.anclaje_inicio : b.anclaje_fin) === "gancho_90").length;
      grupo.forEach((b, i) => {
        const x = base + sentido * (desfase + i) * paso;
        const g = b.geometria_svg;
        if (inicio) { b.x_inicio = x; b.gancho_inicio = pata; g[0] = [x, punta]; g[1][0] = x; }
        else { b.x_fin = x; b.gancho_fin = pata; g[g.length - 1] = [x, punta]; g[g.length - 2][0] = x; }
        b.longitud_total = redondear05(b.x_fin - b.x_inicio + b.gancho_inicio + b.gancho_fin + largoInclinado(p, b.cara, b.x_inicio, b.x_fin));
        b.rotulo_texto = b.rotulo_texto.replace(/ L=.*$/, ` L=${b.longitud_total.toFixed(2)}m`);
      });
    });
  });
  return out;
}

/** Regla «Anclar» de los parámetros de armado: la barra que termina cerca de la cara opuesta se lleva al apoyo (0 = nunca). */
export const llegaAlApoyo = (cfg: ConfiguracionArmado, L: number, Ln: number): boolean =>
  L >= Ln - 1e-9 || (cfg.distancia_minima_extender_gancho > 0 && L >= Ln - cfg.distancia_minima_extender_gancho);

/** Índice del apoyo en que cae la abscisa x (−1 si cae en un tramo). */
const apoyoEn = (p: PayloadDiseno, x: number): number => p.apoyos_render.findIndex((a) => x >= a.x_inicio - 1e-6 && x <= a.x_fin + 1e-6);

/** Apoyos que la barra toca o cruza, el primero y el último (null si queda dentro de un tramo): desde sus caras se acotan
 *  sus extremos. */
function apoyosQueToca(p: PayloadDiseno, x0: number, x1: number): { jL: number; jR: number } | null {
  const toca = p.apoyos_render.filter((a) => a.x_fin > x0 + 1e-6 && a.x_inicio < x1 - 1e-6);
  return toca.length ? { jL: toca[0].apoyo_idx, jR: toca[toca.length - 1].apoyo_idx } : null;
}

/**
 * Abscisa de un extremo arrastrado a mano, ajustada a 5 cm desde la cara desde la que se acota: dentro de un apoyo, desde
 * la cara por donde entra la barra; en un tramo, desde la cara del último apoyo que la barra cruza hacia ese lado o, si la
 * barra queda dentro del tramo, desde la cara más cercana a la barra. Sin la regla «Anclar»: la barra llega donde se suelta.
 */
export function ajustarExtremo(p: PayloadDiseno, b: BarraDespiece, extremo: "inicio" | "fin", xLibre: number): number {
  const ap = p.apoyos_render, fin = extremo === "fin";
  const r05 = (d: number) => Math.max(0.05, Math.round(d / 0.05) * 0.05);
  const xmin = ap[0].x_inicio + REC_ANCLAJE_APOYO, xmax = ap[ap.length - 1].x_fin - REC_ANCLAJE_APOYO;
  // La barra conserva al menos 10 cm de largo
  let x = fin ? Math.max(Math.min(xLibre, xmax), b.x_inicio + 0.10) : Math.min(Math.max(xLibre, xmin), b.x_fin - 0.10);
  const j = apoyoEn(p, x);
  if (j >= 0) {
    const a = ap[j];
    return fin ? Math.min(a.x_inicio + r05(x - a.x_inicio), a.x_fin - REC_ANCLAJE_APOYO)
      : Math.max(a.x_fin - r05(a.x_fin - x), a.x_inicio + REC_ANCLAJE_APOYO);
  }
  const x0 = fin ? b.x_inicio : x, x1 = fin ? x : b.x_fin;
  const t = p.tramos_render.find((q) => x >= q.x_inicio - 1e-6 && x <= q.x_fin + 1e-6);
  if (!t) return x;
  const refs = apoyosQueToca(p, x0, x1);
  // Barra dentro del tramo: la cara más cercana a la barra (como la acota cadenasBastones)
  const desdeIzq = refs ? fin : x0 - t.x_inicio <= t.x_fin - x1;
  x = desdeIzq ? t.x_inicio + r05(x - t.x_inicio) : t.x_fin - r05(t.x_fin - x);
  return Math.min(Math.max(x, xmin), xmax);
}

/** Cota del extremo de una barra («1.85»): dentro de un apoyo, lo que entra desde su cara; en un tramo, su largo desde la
 *  cara de referencia (L_izq / L_der) o, en una barra dentro del tramo, desde la cara más cercana. */
export function cotaExtremo(p: PayloadDiseno, b: BarraDespiece, extremo: "inicio" | "fin"): string {
  const fin = extremo === "fin", x = fin ? b.x_fin : b.x_inicio, j = apoyoEn(p, x);
  let d: number | null;
  if (j >= 0) d = fin ? x - p.apoyos_render[j].x_inicio : p.apoyos_render[j].x_fin - x;
  else {
    d = fin ? b.L_der : b.L_izq;
    const t = p.tramos_render.find((q) => x >= q.x_inicio - 1e-6 && x <= q.x_fin + 1e-6);
    if (d == null && t) d = Math.min(x - t.x_inicio, t.x_fin - x);
  }
  return d == null ? "" : formatoCota(Math.round(d * 100) / 100);
}

/** Anclaje y pata de un extremo editado: con gancho, «gancho_90» al fondo del apoyo extremo y «anclado_gancho» en otro
 *  sitio; sin gancho, «anclado_ld» dentro de un apoyo (se acota desde su cara) y «recto» en un tramo. */
function extremoEditado(p: PayloadDiseno, x: number, fin: boolean, conGancho: boolean, pata: number): { anclaje: string; gancho: number } {
  const ap = p.apoyos_render, j = apoyoEn(p, x);
  if (!conGancho) return { anclaje: j >= 0 ? "anclado_ld" : "recto", gancho: 0 };
  const fondo = fin ? ap[ap.length - 1].x_fin - REC_ANCLAJE_APOYO : ap[0].x_inicio + REC_ANCLAJE_APOYO;
  return { anclaje: Math.abs(x - fondo) < 0.01 ? "gancho_90" : "anclado_gancho", gancho: pata };
}

/** Aplica una edición a una barra: cantidad/diámetro, segundo diámetro, capa, extremos (arrastrados o por longitud desde
 *  la cara, literales: sin la regla «Anclar») y ganchos. */
export function aplicarEdicion(b: BarraDespiece, e: EdicionBarra | undefined, p: PayloadDiseno): BarraDespiece {
  if (!e) return b;
  const area = e.cantidad * areaBarra(e.diametro) + e.cantidad2 * areaBarra(e.diametro2);
  let x0 = b.x_inicio;
  let x1 = b.x_fin;
  let gIni = b.gancho_inicio;
  let gFin = b.gancho_fin;
  let aIni = b.anclaje_inicio;
  let aFin = b.anclaje_fin;
  let Lizq = b.L_izq;
  let Lder = b.L_der;
  let refIzq = b.apoyo_izq_idx ?? null, refDer = b.apoyo_der_idx ?? null;
  // Longitud desde la cara (popover, y ediciones guardadas antes de los extremos libres): la barra llega donde se pidió
  if (e.L_izq != null && b.L_izq != null && Math.abs(e.L_izq - b.L_izq) > 1e-6) x0 = p.apoyos_render[(b.apoyo_izq_idx ?? b.apoyo_idx)!].x_inicio - e.L_izq;
  if (e.L_der != null && b.L_der != null && Math.abs(e.L_der - b.L_der) > 1e-6) x1 = p.apoyos_render[(b.apoyo_der_idx ?? b.apoyo_idx)!].x_fin + e.L_der;
  if (e.x_inicio != null) x0 = e.x_inicio;
  if (e.x_fin != null) x1 = e.x_fin;
  const movIni = Math.abs(x0 - b.x_inicio) > 1e-6, movFin = Math.abs(x1 - b.x_fin) > 1e-6;
  const pata = ganchoDe(p.viga.config, b.cara, diamBarra(e.diametro));
  // Un extremo movido o con su gancho cambiado se resuelve de nuevo; el gancho se conserva si el extremo sigue en un apoyo
  if (movIni || e.con_gancho_inicio !== undefined) {
    const con = e.con_gancho_inicio ?? (b.gancho_inicio > 0 && apoyoEn(p, x0) >= 0);
    ({ anclaje: aIni, gancho: gIni } = extremoEditado(p, x0, false, con, b.gancho_inicio > 0 ? b.gancho_inicio : pata));
  }
  if (movFin || e.con_gancho_fin !== undefined) {
    const con = e.con_gancho_fin ?? (b.gancho_fin > 0 && apoyoEn(p, x1) >= 0);
    ({ anclaje: aFin, gancho: gFin } = extremoEditado(p, x1, true, con, b.gancho_fin > 0 ? b.gancho_fin : pata));
  }
  // Cotas: cada extremo desde la cara del último apoyo que la barra cruza hacia su lado (dentro de un apoyo, su anclaje)
  if ((movIni || movFin) && !b.tipo.startsWith("CORRIDA")) {
    const refs = apoyosQueToca(p, x0, x1);
    if (refs) {
      const aL = p.apoyos_render[refs.jL], aR = p.apoyos_render[refs.jR];
      refIzq = refs.jL; refDer = refs.jR;
      Lizq = x0 < aL.x_inicio - 1e-6 ? Math.round((aL.x_inicio - x0) * 1000) / 1000 : null;
      Lder = x1 > aR.x_fin + 1e-6 ? Math.round((x1 - aR.x_fin) * 1000) / 1000 : null;
    } else {
      refIzq = refDer = null;
      if (b.apoyo_idx === null) { Lizq = null; Lder = null; }
    }
  }
  if (e.gancho_exterior === false) {
    if (aIni === "gancho_90") { gIni = 0; aIni = "recto"; }
    if (aFin === "gancho_90") { gFin = 0; aFin = "recto"; }
  }
  // El tramo recto es el punto 0 (sin gancho inicial) o el 1 (con gancho inicial).
  const yBase = b.geometria_svg[b.gancho_inicio > 0 ? 1 : 0][1];
  const sentido = b.cara === "sup" ? -1 : 1;
  const geom: number[][] = [];
  // La inferior de una cartela sigue su fondo: la altura en el extremo nuevo sale de la del extremo original
  const recto = trazoBarra(p, b.cara, x0, x1, b.cara === "inf" ? yBase - subidaFondo(p, b.x_inicio) + subidaFondo(p, x0) : yBase);
  if (gIni > 0) geom.push([x0, recto[0][1] + sentido * gIni]);
  geom.push(...recto);
  if (gFin > 0) geom.push([x1, recto[recto.length - 1][1] + sentido * gFin]);
  const longitud = redondear05(x1 - x0 + gIni + gFin + largoInclinado(p, b.cara, x0, x1));
  const txt = `${e.cantidad}Ø${e.diametro}` + (e.cantidad2 > 0 ? ` + ${e.cantidad2}Ø${e.diametro2}` : "");
  return {
    ...b, cantidad: e.cantidad, diametro: e.diametro, area, x_inicio: x0, x_fin: x1, capa: e.capa ?? b.capa,
    L_izq: Lizq,
    L_der: Lder,
    apoyo_izq_idx: refIzq, apoyo_der_idx: refDer,
    gancho_inicio: gIni, gancho_fin: gFin, anclaje_inicio: aIni, anclaje_fin: aFin,
    // Un extremo que se movió ya no está donde lo dejó el anidado de ganchos: se acota
    anidado_inicio: !!b.anidado_inicio && Math.abs(x0 - b.x_inicio) < 1e-6,
    anidado_fin: !!b.anidado_fin && Math.abs(x1 - b.x_fin) < 1e-6,
    geometria_svg: geom,
    longitud_total: longitud, rotulo_texto: `${txt} L=${longitud.toFixed(2)}m`,
  };
}

/** Corte de una sección (d en cm; ϕVc y Vs máx en tonf): la de un punto de la cartela o la del tramo (`base`). */
export function corteEn(p: PayloadDiseno, k: number, s: SeccionTramo, x: number, base: { d: number; phiVc: number; vsMax: number }): { d: number; phiVc: number; vsMax: number } {
  const tr = p.tramos_render[k];
  if (!esCartela(tr)) return base;
  const q = seccionEn(s, tr, x), d = base.d - (s.h - q.h), raiz = (Math.sqrt(s.fc) * q.b * d) / 1000;
  return { d, phiVc: PHI_CORTANTE * 0.53 * raiz, vsMax: 2.1 * raiz };
}

/** Demanda/capacidad de una barra en su sección más exigente. */
export interface DemandaCapacidad {
  dc: number;
  cumple: boolean;
  x: number;          // m, abscisa global de la sección más exigente
  tramo: number;      // índice de tramo de esa sección
  Mu: number;         // tonf-m (valor absoluto)
  phiMn: number;      // tonf-m (valor absoluto)
  As_col: number;     // cm², acero de la cara colocado en esa sección
  As_req: number;     // cm², acero requerido (simplemente reforzada); NaN si la sección no alcanza
  d: number;          // cm
}

export interface AnalisisSeccionDoble {
  As_req: number;
  /** ρmáx·b·d: constante para un mismo d. */
  As_max_base: number;
  /** Aporte de A's·f's/fy, solo si se considera el acero en compresión (E.060 10.3.4). */
  deltaAs_comp: number;
  /** ρmáx·b·d + A's·f's/fy, en pórticos ≤ 0.025·b·d (21.5.2.1), como DisenoFlexion.As_max_doble. */
  As_max: number;
  c: number;
  a: number;
  fs_prima: number;
  fluye: "Sí" | "No" | "No (en tracción)";
  seccion: "Doble" | "Simple";
  phiMn_sin_As: number;
  phiMn_con_As: number;
  requiere_As: boolean;
}

/** Análisis detallado por compatibilidad de deformaciones (E.060 10.2 / 10.3.3 / 10.3.4) para tablas de flexión. */
export function analizarSeccionDoble(
  Mu: number, As_t: number, d_t: number, As_c: number, d_c: number, s: SeccionTramo, considerarCompresion: boolean, rhoMaximo: number,
  rhoTope = Infinity,
): AnalisisSeccionDoble {
  const { fc, fy, Es, b } = s;
  const b1 = beta1(fc);
  const epsY = fy / (Es || 2e6);
  const cb = (0.003 / (0.003 + epsY)) * d_t;
  const As_max_base = rhoMaximo * b * d_t;
  const fsB = cb > 0 ? Math.min(fy, Math.max(-fy, (0.003 * Es * (cb - d_c)) / cb)) : 0;
  const deltaAs_comp = considerarCompresion && As_c > 0 ? Math.max(0, (As_c * fsB) / fy) : 0;
  const As_max = Math.min(As_max_base + deltaAs_comp, rhoTope * b * d_t);

  const phiMn_sin_As = phiMnExacto(As_t, d_t, 0, d_c, s, false);

  // Equilibrio con compatibilidad de deformaciones para As_t y As_c colocados
  let c = 0, a = 0, fs_prima = 0;
  let fluye: AnalisisSeccionDoble["fluye"] = "No";
  let seccion: AnalisisSeccionDoble["seccion"] = "Simple";
  let phiMn_con_As = phiMn_sin_As;

  if (As_t > 0) {
    if (As_c <= 0) {
      a = (As_t * fy) / (0.85 * fc * b);
      c = a / b1;
      fs_prima = 0;
      fluye = "No";
      seccion = "Simple";
    } else {
      const aF = (Math.max(0, As_t - As_c) * fy) / (0.85 * fc * b);
      const cF = aF / b1;
      const epsP = cF > 0 ? (0.003 * (cF - d_c)) / cF : -1;
      if (cF > d_c && epsP >= epsY) {
        c = cF;
        a = aF;
        fs_prima = fy;
        fluye = "Sí";
        seccion = "Doble";
        const Mn = (As_t - As_c) * fy * (d_t - a / 2) + As_c * fy * (d_t - d_c);
        phiMn_con_As = (PHI_FLEXION * Mn) / 1e5;
      } else {
        const A = 0.85 * fc * b1 * b;
        const B = 0.003 * Es * As_c - As_t * fy;
        const C = -0.003 * Es * As_c * d_c;
        const disc = B * B - 4 * A * C;
        if (disc >= 0 && A > 0) {
          c = (-B + Math.sqrt(disc)) / (2 * A);
          a = b1 * c;
          const fsRaw = c > 1e-6 ? (0.003 * Es * (c - d_c)) / c : 0;
          fs_prima = Math.max(-fy, Math.min(fy, fsRaw));
          if (c <= d_c) {
            fluye = "No (en tracción)";
            seccion = "Simple";
          } else {
            fluye = Math.abs(fs_prima - fy) < 1 ? "Sí" : "No";
            seccion = "Doble";
          }
          const Mn = 0.85 * fc * a * b * (d_t - a / 2) + As_c * fs_prima * (d_t - d_c);
          phiMn_con_As = (PHI_FLEXION * Mn) / 1e5;
        } else {
          a = (As_t * fy) / (0.85 * fc * b);
          c = a / b1;
        }
      }
    }
  }

  let As_req = asRequerido(Mu, b, d_t, fc, fy);
  if (considerarCompresion && As_c > 0 && (Number.isNaN(As_req) || Math.abs(Mu) > phiMnExacto(As_max_base, d_t, 0, d_c, s, false))) {
    // Búsqueda monótona de As_t tal que phiMnExacto(As_t, d_t, As_c, d_c, s, true) = |Mu|
    const mObj = Math.abs(Mu);
    let lo = 0, hi = Math.max(As_max * 2, 100);
    if (phiMnExacto(hi, d_t, As_c, d_c, s, true, 0) >= mObj) {
      for (let it = 0; it < 36; it++) {
        const mid = 0.5 * (lo + hi);
        if (phiMnExacto(mid, d_t, As_c, d_c, s, true, 0) >= mObj) hi = mid; else lo = mid;
      }
      As_req = 0.5 * (lo + hi);
    }
  }

  const requiere_As = Math.abs(Mu) > phiMn_sin_As + 1e-3 || Number.isNaN(asRequerido(Mu, b, d_t, fc, fy));
  return { As_req, As_max_base, deltaAs_comp, As_max, c, a, fs_prima, fluye, seccion, phiMn_sin_As, phiMn_con_As, requiere_As };
}

/** Distribución de un estribo editado con la notación del plano (planoVigaElevacion.textoEstribosPlano), con sus n1
 *  primeros estribos a s1 (0: ninguno): «Ø3/8":2@.05,10@.10,rto@.25 c/ext.». */
export function textoDistribucionEstribo(e: EdicionEstribo): string {
  const partes = [
    e.n1 > 0 ? `${e.n1}@${formatoCota(e.s1)}` : "",
    e.n_confinados > 0 ? `${e.n_confinados}@${formatoCota(e.So)}` : "",
    (e.n_transicion ?? 0) > 0 ? `${e.n_transicion}@${formatoCota(e.S_transicion ?? 0)}` : "",
    restoEstribos(e),
  ].filter(Boolean);
  return `Ø${e.diametro.replace(/[Øø"]/g, "").trim()}":${partes.join(",")} ${sufijoEstribos(e)}`;
}

/** Resto de los estribos: «rto@.25», o «6@.25» si su cantidad se fijó al editarlos. Motor: _texto_estribos. */
export const restoEstribos = (er: Pick<EstriboRender, "Snc" | "n_resto">): string =>
  `${(er.n_resto ?? 0) > 0 ? er.n_resto : "rto"}@${formatoCota(er.Snc)}`;

/** Desde dónde se cuenta la distribución: las dos caras o solo la izquierda (voladizos). Motor: _texto_estribos. */
export const sufijoEstribos = (er: Pick<EstriboRender, "solo_izquierda">): string => (er.solo_izquierda ? "desde izq." : "c/ext.");

/** Fin de la zona de estribos cerrados (m desde la cara): Lo y hasta el último estribo a So. */
export const finConfinamiento = (er: EstriboRender): number =>
  (er.n_confinados > 0 ? Math.max(er.Lo || 0, er.s1 + er.n_confinados * er.So) : 0);

/** Separación de los estribos (m) a una distancia de la cara: So, la de transición o el resto. Motor: json_exporter. */
export function separacionEstribo(er: EstriboRender, dCara: number): number {
  if (er.n_confinados > 0 && dCara <= finConfinamiento(er) + 1e-4) return er.So;
  const finTrans = (er.n_confinados > 0 ? er.s1 + er.n_confinados * er.So : er.s1) + (er.n_transicion ?? 0) * (er.S_transicion ?? 0);
  return er.n_transicion && er.S_transicion && dCara <= finTrans + 1e-4 ? er.S_transicion : er.Snc;
}

/** Separación (m) de los estribos en x: la de su zona y, en los editados, no menos que el hueco que de verdad queda entre
 *  los colocados (primer estribo lejos de la cara, resto con cantidad fija, distribución desde un solo lado). Con las
 *  abscisas del análisis: en el dibujo la diferencia de luz va al centro (dibujoFisico). */
export function separacionEn(er: EstriboRender, x: number, xIni: number, xFin: number): number {
  const izq = x - xIni, der = xFin - x, s = separacionEstribo(er, er.solo_izquierda ? izq : Math.min(izq, der));
  if (!er.editado) return s;
  const xs = [xIni, ...er.x_estribos, xFin], k = xs.findIndex((q) => (izq <= der ? q >= x - 1e-3 : q > x + 1e-3));
  const i = k < 0 ? xs.length - 1 : Math.max(1, k);
  return Math.max(s, Math.round((xs[i] - xs[i - 1]) * 1000) / 1000);
}

/** Mitad izquierda de los estribos (distancias a la cara, m) sin un hueco central más chico que el espacio vecino: el par
 *  central se vuelve uno si el espacio no pasa el del resto; si no, los últimos espacios se reparten iguales. Igual que
 *  DisenoCortante.suavizar_centro del motor. */
export function suavizarCentro(izq: number[], L: number, sResto: number): number[] {
  if (izq.length < 2) return izq;
  const hueco = L - 2 * izq[izq.length - 1], sPrev = izq[izq.length - 1] - izq[izq.length - 2];
  if (hueco > sResto + 1e-9 || hueco >= sPrev - 1e-6) return izq;
  if (sPrev + hueco / 2 <= sResto + 1e-9) return [...izq.slice(0, -1), L / 2];
  const m = Math.min(izq.length - 1, Math.max(1, Math.ceil((0.9 * sPrev - hueco) / (0.2 * sPrev) - 1e-9)));
  const x0 = izq[izq.length - m - 1], paso = (L - 2 * x0) / (2 * m + 1);
  return [...izq.slice(0, -m), ...Array.from({ length: m }, (_, k) => x0 + paso * (k + 1))];
}

export function aplicarEdicionEstribo(
  er: EstriboRender, e: EdicionEstribo | undefined, xIni: number, xFin: number,
): EstriboRender {
  if (!e) return er;
  const s1 = Math.max(0.02, e.s1);
  const So = Math.max(0.04, e.So);
  const Snc = Math.max(0.05, e.Snc);
  const nT = e.n_transicion ?? 0, sT = Math.max(0.04, e.S_transicion ?? Snc);
  const xs: number[] = [];

  if (e.solo_izquierda) {
    let x = xIni;
    for (let i = 0; i < e.n1; i++) { x += s1; if (x < xFin - 0.01) xs.push(x); }
    for (let i = 0; i < e.n_confinados; i++) { x += So; if (x < xFin - 0.01) xs.push(x); }
    for (let i = 0; i < nT; i++) { x += sT; if (x < xFin - 0.01) xs.push(x); }
    if (e.n_resto > 0) {
      for (let i = 0; i < e.n_resto; i++) { x += Snc; if (x < xFin - 0.01) xs.push(x); }
    } else {
      while (x + Snc <= xFin - Math.min(0.03, s1 * 0.6)) { x += Snc; xs.push(x); }
    }
  } else if (!(e.n_resto > 0)) {
    // «rto»: el reparto del motor (DisenoCortante.posiciones_estribos): el hueco central en espacios iguales ≤ Snc
    const L = xFin - xIni, pasos = [[e.n1, s1], [e.n_confinados, So], [nT, sT]].flatMap(([n, s]) => Array.from({ length: Math.max(0, Math.ceil(n)) }, () => s));
    let x = 0;
    const izq = suavizarCentro(pasos.map((s) => (x += s)).filter((q) => q <= L / 2 + 1e-9), L, Snc);
    const xa = izq[izq.length - 1] ?? 0, hueco = L - 2 * xa, n = hueco > Snc + 1e-9 ? Math.ceil(hueco / Snc - 1e-9) : 1;
    const centro = Array.from({ length: n - 1 }, (_, k) => xa + (hueco / n) * (k + 1));
    [...izq, ...centro, ...izq.map((q) => L - q)].sort((a, b) => a - b).forEach((q) => {
      const v = Number((xIni + q).toFixed(4));
      if (q > 0.005 && q < L - 0.005 && (!xs.length || v - xs[xs.length - 1] > 1e-3)) xs.push(v);
    });
  } else {
    const izq: number[] = [];
    const der: number[] = [];
    let xL = xIni;
    for (let i = 0; i < e.n1; i++) { xL += s1; if (xL < xFin - 0.01) izq.push(xL); }
    for (let i = 0; i < e.n_confinados; i++) { xL += So; if (xL < xFin - 0.01) izq.push(xL); }
    for (let i = 0; i < nT; i++) { xL += sT; if (xL < xFin - 0.01) izq.push(xL); }
    let xR = xFin;
    for (let i = 0; i < e.n1; i++) { xR -= s1; if (xR > xIni + 0.01) der.push(xR); }
    for (let i = 0; i < e.n_confinados; i++) { xR -= So; if (xR > xIni + 0.01) der.push(xR); }
    for (let i = 0; i < nT; i++) { xR -= sT; if (xR > xIni + 0.01) der.push(xR); }

    // Sin hueco central más chico que el espacio vecino (cortante.DisenoCortante.suavizar_centro del motor)
    if (xL >= xR - Snc * 0.65 && izq.length >= 2 && der.length >= 2) {
      const L = xFin - xIni, rel = suavizarCentro(izq.filter((x) => x - xIni <= L / 2 + 1e-9).map((x) => x - xIni), L, Snc);
      izq.splice(0, izq.length, ...rel.map((x) => xIni + x));
      der.splice(0, der.length, ...rel.map((x) => xFin - x));
    }
    const medio: number[] = [];
    if (xL < xR - Snc * 0.65) {
      let xm = xL;
      for (let i = 0; i < e.n_resto; i++) { xm += Snc; if (xm < xR - 0.02) medio.push(xm); }
    }
    const todos = [...izq, ...medio, ...der.reverse()].sort((a, b) => a - b);
    todos.forEach((v) => {
      if (v > xIni + 0.005 && v < xFin - 0.005 && (!xs.length || v - xs[xs.length - 1] > 0.015)) xs.push(Number(v.toFixed(4)));
    });
  }

  const Lo = Number((e.n1 * s1 + e.n_confinados * So).toFixed(3));
  return {
    ...er,
    diametro: e.diametro,
    n_ramas: e.n_ramas,
    s1,
    So,
    n_confinados: e.n_confinados,
    Snc,
    Lo,
    n_transicion: nT,
    S_transicion: nT ? sT : 0,
    x_estribos: xs,
    n_estribos: xs.length,
    rotulo_texto: textoDistribucionEstribo(e),
    solo_izquierda: e.solo_izquierda,
    n_resto: e.n_resto,
    editado: true,
  };
}

/** Curva de capacidad recalculada: ϕMn real (con la pendiente del desarrollo Ld) y ϕVn. */
export type CurvaRecalculada = CurvaTramo;

export interface Recalculo {
  barras: BarraDespiece[];
  estribos: (EstriboRender & { solo_izquierda?: boolean })[];
  curvas: CurvaRecalculada[];
  dcBarra: Record<string, DemandaCapacidad>;
  dcCara: Record<Cara, number>;
  dcCorte: number;
  dcMax: number;
  /** Hay barras editadas o agregadas: las verificaciones del diseño automático ya no valen. */
  editado: boolean;
}

const dbMaxBarra = (b: BarraDespiece, e?: EdicionBarra): number =>
  Math.max(diamBarra(b.diametro), e && e.cantidad2 > 0 ? diamBarra(e.diametro2) : 0);

/**
 * Recalcula ϕMn(x) y ϕVn(x) con las barras y estribos editados. Las barras con extremo libre dentro del vano
 * desarrollan su capacidad linealmente en Ld; los extremos con gancho o anclados aportan completo.
 */
export function recalcularCapacidad(
  p: PayloadDiseno,
  ediciones: Record<string, EdicionBarra>,
  edicionesEstribos: Record<number, EdicionEstribo> = {},
): Recalculo {
  const cfg = p.viga.config;
  const secciones = seccionesDePayload(p).map((s, k) => {
    const ee = edicionesEstribos[k];
    return ee ? { ...s, db_estribo: diamBarra(ee.diametro) || s.db_estribo } : s;
  });
  const estribos = p.estribos_render.map((er) => {
    const tr = p.tramos_render[er.tramo_idx];
    const ee = edicionesEstribos[er.tramo_idx];
    // Acero de piel: el editado o, si no, el que propone el diseño (barras por cara cuando la torsión lo pide)
    const rp = p.detallado?.tramos?.[er.tramo_idx]?.estribos?.refuerzo_piel;
    const pielDiseno = rp?.requerido && rp.barras_por_cara ? { n: Number(rp.barras_por_cara), diametro: String(rp.diametro) } : null;
    return { ...aplicarEdicionEstribo(er, ee, tr.x_inicio, tr.x_fin), piel: ee && ee.piel !== undefined ? ee.piel : pielDiseno };
  });
  // Las barras quitadas (cantidad 0 desde «Quitar bastón») dejan de existir en el armado
  const agregadas = Object.values(ediciones).flatMap((e) => (e.nueva ? [e.nueva] : []));
  const editado = Object.keys(ediciones).length > 0;
  const editadas = [...p.barras_despiece, ...agregadas].map((b) => aplicarEdicion(b, ediciones[b.id_barra], p)).filter((b) => b.cantidad > 0);
  const barras = editado ? anidarGanchos(p, editadas, ediciones) : editadas;
  const ldBarra = barras.map((b) => {
    const s = secciones[0];
    return ldE060(dbMaxBarra(b, ediciones[b.id_barra]), b.cara === "sup" && s.superior, s.fc, s.fy, s.norma) / 100;
  });
  // La barra que pasa un apoyo interior termina recta: se desarrolla en Ld hasta su punta, igual que un corte
  // Un extremo recto editado a mano dentro de un apoyo también se desarrolla en Ld desde su punta (puede quedar corto)
  const extremoLibre = (anclaje: string, b: BarraDespiece) => anclaje === "recto" || anclaje === "pasante" || (anclaje === "anclado_ld" && !!ediciones[b.id_barra]);

  // Con gancho en el extremo de la viga la barra está anclada: su capacidad llega hasta el borde (la punta de un voladizo
  // o la cara exterior del apoyo extremo), aunque la barra termine el recubrimiento antes
  const x0Viga = p.apoyos_render[0]?.x_inicio ?? 0, x1Viga = p.apoyos_render[p.apoyos_render.length - 1]?.x_fin ?? Infinity;
  const desde = (b: BarraDespiece) => (b.anclaje_inicio === "gancho_90" && b.x_inicio - x0Viga < 0.1 ? Math.min(b.x_inicio, x0Viga) : b.x_inicio);
  const hasta = (b: BarraDespiece) => (b.anclaje_fin === "gancho_90" && x1Viga - b.x_fin < 0.1 ? Math.max(b.x_fin, x1Viga) : b.x_fin);
  const asEnX = (x: number, cara: Cara, capaMax = Infinity): { As: number; capas: number; db: number } => {
    let As = 0, capas = 1, db = 0;
    barras.forEach((b, i) => {
      if (b.cara !== cara || b.capa > capaMax || x < desde(b) - 1e-9 || x > hasta(b) + 1e-9) return;
      let f = 1;
      const Ld = ldBarra[i];
      if (extremoLibre(b.anclaje_inicio, b)) f = Math.min(f, (x - b.x_inicio) / Ld);
      if (extremoLibre(b.anclaje_fin, b)) f = Math.min(f, (b.x_fin - x) / Ld);
      f = Math.max(0, Math.min(1, f));
      As += b.area * f;
      if (f > 0) {
        capas = Math.max(capas, b.capa);
        db = Math.max(db, diamBarra(b.diametro));
      }
    });
    return { As, capas, db };
  };

  let dcCorte = 0;
  const curvas = p.curvas_analiticas.map((c) => {
    const k = c.tramo_idx;
    const s = secciones[k], sTramo = s;
    const er = estribos[k];
    const ee = edicionesEstribos[k];
    const tr = p.tramos_render[k];
    const detEst = p.detallado?.tramos?.[k]?.estribos;

    const phiSup: number[] = [];
    const phiInf: number[] = [];
    const phiVn: number[] = [], sEst: number[] = [];

    const Av = er ? er.n_ramas * areaBarra(er.diametro) : 0;
    const dCorte = detEst?.d_corte ?? peralteEfectivo(cfg, s, 1.588, 1);
    const phiVc = detEst?.phi_Vc ?? (PHI_CORTANTE * 0.53 * Math.sqrt(s.fc) * s.b * dCorte) / 1000;
    // Viga chata: solo el concreto (motor: json_exporter)
    const vsMax = er?.viga_chata && cfg.viga_chata_sin_vc_estribos ? 0 : detEst?.Vs_max ?? (2.1 * Math.sqrt(s.fc) * s.b * dCorte) / 1000;

    // A' solo donde la sección lo exige (As > ρmáx·b·d), como el motor
    /** ϕMn de una cara en x. Una barra de otra capa que recién empieza (con poco desarrollo) baja d de toda la cara; agregar
     *  acero no puede restar resistencia: se toma el mayor ϕMn contando la capa 1, luego hasta la 2 y hasta la 3. */
    const phiCara = (x: number, cara: Cara): number => {
      const s = seccionEn(sTramo, tr, x), rM = rhoMax(s.fc, s.fy, cfg.sistema_estructural as SistemaEstructural) * s.b;
      const otra: Cara = cara === "sup" ? "inf" : "sup";
      const comp = asEnX(x, otra), dC = peralteEfectivo(cfg, s, comp.db, comp.capas);
      let mejor = 0;
      for (let k = 1; k <= 3; k++) {
        const t = asEnX(x, cara, k);
        if (k > 1 && t.capas < k) break;
        const d = peralteEfectivo(cfg, s, t.db, t.capas);
        mejor = Math.max(mejor, phiMnExacto(t.As, d, comp.As, s.h - dC, s, cfg.considerar_as_compresion, rM * d));
      }
      return mejor;
    };
    c.x_global.forEach((x, idx) => {
      phiSup.push(-phiCara(x, "sup"));
      phiInf.push(phiCara(x, "inf"));

      if (ee && er && tr) {
        const pasoCm = Math.max(2, separacionEn(er, x, tr.x_inicio, tr.x_fin) * 100);
        const q = corteEn(p, k, s, x, { d: dCorte, phiVc, vsMax });
        const vs = Math.min(q.vsMax, (Av * s.fy * q.d) / pasoCm / 1000);
        sEst.push(pasoCm);
        phiVn.push(q.phiVc + PHI_CORTANTE * vs);
      } else {
        phiVn.push(c.phiVn[idx]);
      }
    });

    // Por zona, como el motor (DetalladorContinuo._verificar): So frente al Vu de la cara y, fuera de los estribos cerrados,
    // su punto más exigido. En la viga chata, ϕVc en todo el tramo. Los estribos editados los revisa calcularBloquesTramo
    if (!ee) {
      const vuDis = detEst?.Vu_diseno ?? c.Vu_diseno ?? Math.max(...c.Vu.map(Math.abs));
      const porZona = !detEst?.viga_chata && detEst?.Vu_resto !== undefined && detEst?.phiVn_resto !== undefined;
      const zonas: [number, number][] = !porZona ? [[vuDis, Math.min(...phiVn)]]
        : [[detEst.Vu_resto, detEst.phiVn_resto], ...(detEst.n_conf > 0 ? [[vuDis, Math.min(phiVn[0], phiVn[phiVn.length - 1])] as [number, number]] : [])];
      // Cartela: el motor ya da el punto más exigido de todo el tramo, con la sección de ese punto
      (esCartela(tr) ? zonas.slice(0, 1) : zonas).forEach(([vu, phi]) => { if (vu > 1e-3) dcCorte = Math.max(dcCorte, phi > 1e-6 ? vu / phi : 99); });
    }

    return { ...c, phiMn_sup: phiSup, phiMn_inf: phiInf, phiVn, ...(sEst.length ? { s_estribos: sEst } : {}) };
  });

  const ratio = (mu: number, phi: number): number => {
    const m = Math.abs(mu);
    if (m < 1e-3) return 0;
    const f = Math.abs(phi);
    return f < 1e-6 ? 99 : m / f;
  };
  const dcCara: Record<Cara, number> = { sup: 0, inf: 0 };
  const dcBarra: Record<string, DemandaCapacidad> = {};
  barras.forEach((b) => {
    let dc = -1, xc = (b.x_inicio + b.x_fin) / 2, tc = 0, muc = 0, phic = 0;
    curvas.forEach((c) => c.x_global.forEach((x, k) => {
      if (x < b.x_inicio || x > b.x_fin) return;
      const mu = b.cara === "sup" ? c.Mu_neg[k] : c.Mu_pos[k];
      const phi = b.cara === "sup" ? c.phiMn_sup[k] : c.phiMn_inf[k];
      const r = ratio(mu, phi);
      if (r > dc || (r === dc && Math.abs(mu) > muc)) { dc = r; xc = x; tc = c.tramo_idx; muc = Math.abs(mu); phic = Math.abs(phi); }
    }));
    const s = seccionEn(secciones[tc] ?? secciones[0], p.tramos_render[tc], xc);
    const en = asEnX(xc, b.cara);
    const d = peralteEfectivo(cfg, s, en.db, en.capas);
    dcBarra[b.id_barra] = {
      dc: Math.max(0, dc), cumple: dc <= 1.0 + 1e-3, x: xc, tramo: tc, Mu: muc, phiMn: phic, As_col: en.As,
      As_req: asRequerido(muc, s.b, d, s.fc, s.fy), d,
    };
  });
  curvas.forEach((c) => c.x_global.forEach((_, k) => {
    dcCara.sup = Math.max(dcCara.sup, ratio(c.Mu_neg[k], c.phiMn_sup[k]));
    dcCara.inf = Math.max(dcCara.inf, ratio(c.Mu_pos[k], c.phiMn_inf[k]));
  }));
  return { barras, estribos, curvas, dcBarra, dcCara, dcCorte, dcMax: Math.max(dcCara.sup, dcCara.inf, dcCorte), editado };
}

/** Gancho 90° de cada extremo de la viga con las barras actuales: ldh del más desfavorable y lo disponible en su plano. */
export function verificarGanchos(p: PayloadDiseno, barras: BarraDespiece[]): Verificacion[] {
  const s = seccionesDePayload(p)[0];
  const n = p.apoyos_render.length - 1;
  return ([[0, true], [n, false]] as const).flatMap(([i, inicio]) => {
    const a = p.apoyos_render[i];
    if (a.tipo === "libre") return [];   // punta de un voladizo: momento nulo, el gancho es constructivo
    let ldh = 0, disp = a.ancho - REC_ANCLAJE_APOYO;
    const sx = seccionesDePayload(p)[inicio ? 0 : p.tramos_render.length - 1];
    // 12.5.3(a): recubrimiento lateral de la barra de esquina = (ancho de columna − bw)/2 + rec + estribo
    const recLat = ((a.ancho_b_cm ?? sx.b) - sx.b) / 2 + sx.rec_libre + sx.db_estribo;
    const f07 = sx.factor07 && recLat >= 6.5 - 1e-9 ? 0.7 : 1;
    barras.filter((b) => (inicio ? b.gancho_inicio : b.gancho_fin) > 0 && (inicio ? b.anclaje_inicio : b.anclaje_fin) === "gancho_90").forEach((b) => {
      // E.060-2009 21.7.5.1 remite a 12.5: 0.075·fy·db/√f'c; fy·db/(17.2·√f'c) (ACI 318) solo con la E.060 (2026)
      const ldhB = ldhE060(diamBarra(b.diametro), s, f07, a.tipo !== "viga") / 100;
      const dispB = inicio ? a.x_fin - b.x_inicio : b.x_fin - a.x_inicio;
      if (ldhB - dispB > ldh - disp) { ldh = ldhB; disp = dispB; }
    });
    return [{ ambito: `Apoyo ${i} (${a.label})`, descripcion: "Gancho 90°: ldh ≤ ancho de apoyo − rec", valor: ldh, limite: disp, cumple: ldh <= disp + 1e-9, norma: "E.060 21.7.5.1 / 12.5" + (f07 < 1 ? " (×0.7, 12.5.3)" : ""), aviso: true }];
  });
}

/** Avisos de geometría de pórticos y dual II, como DetalladorContinuo._verificar_geometria_porticos:
 *  E.060 21.5.1.2 a 21.5.1.4 en cada tramo y 21.7.2.4 en los apoyos interiores que atraviesan barras. */
export function verificarGeometriaPorticos(p: PayloadDiseno, barras: BarraDespiece[]): Verificacion[] {
  if (p.detallado?.config?.sistema_estructural !== "porticos") return [];
  const out: Verificacion[] = [];
  const ap = p.apoyos_render;
  p.tramos_render.forEach((t, k) => {
    if (t.gravedad) return;                          // tramo chato: sin requisitos de pórtico
    const ln = t.x_fin - t.x_inicio, h = t.h_cm, b = t.b_cm;
    const bmin = Math.max(0.25 * h, 25);
    const anchos = [ap[k], ap[k + 1]].map((a) => a?.ancho_b_cm ?? Infinity);
    const bmax = Math.min(...anchos) + 1.5 * h;
    out.push(
      { ambito: t.nombre, descripcion: "Luz libre ln ≥ 4h", valor: ln, limite: (4 * h) / 100, cumple: ln >= (4 * h) / 100 - 1e-6, norma: "E.060 21.5.1.2", aviso: true },
      { ambito: t.nombre, descripcion: "Ancho bw ≥ 0.25h y 25 cm", valor: b, limite: bmin, cumple: b >= bmin - 1e-9, norma: "E.060 21.5.1.3", aviso: true },
      { ambito: t.nombre, descripcion: "Ancho bw ≤ ancho del apoyo + 3/4·h a cada lado", valor: b, limite: bmax, cumple: b <= bmax + 1e-9, norma: "E.060 21.5.1.4", aviso: true },
    );
  });
  ap.slice(1, -1).forEach((a) => {
    const pasan = barras.filter((q) => q.x_inicio < a.x_inicio - 1e-6 && q.x_fin > a.x_fin + 1e-6);
    if (!pasan.length) return;
    const db = Math.max(...pasan.map((q) => diamBarra(q.diametro)));
    const dim = a.ancho * 100;
    out.push({ ambito: `Apoyo ${a.apoyo_idx} (${a.label})`, descripcion: "Dimensión del apoyo ≥ 20 db de la barra que lo atraviesa", valor: dim, limite: 20 * db, cumple: dim >= 20 * db - 1e-9, norma: "E.060 21.7.2.4", aviso: true });
  });
  return out;
}

/** Barras que caben en una capa, como ArmaduraRefuerzo.max_barras_capa. */
export function maxBarrasCapa(s: SeccionTramo, db: number): number {
  const sep = Math.max(2.5, db, (4 / 3) * 1.905);
  const util = s.b - 2 * s.rec_libre - 2 * s.db_estribo;
  return util < db ? 1 : Math.max(2, Math.floor((util + sep) / (db + sep)));
}

/** Que las barras presentes en las caras y al centro de cada tramo quepan en su capa (E.060 7.6). */
export function verificarCapas(p: PayloadDiseno, barras: BarraDespiece[], ediciones: Record<string, EdicionBarra>): Verificacion[] {
  const secs = seccionesDePayload(p);
  const out: Verificacion[] = [];
  p.tramos_render.forEach((t, k) => {
    (["sup", "inf"] as const).forEach((cara) => [1, 2, 3].forEach((capa) => {
      let peor = 0, limite = 0, donde = "";
      ([[t.x_inicio + 0.005, "cara izq"], [(t.x_inicio + t.x_fin) / 2, "centro"], [t.x_fin - 0.005, "cara der"]] as const).forEach(([x, lugar]) => {
        const bs = barras.filter((b) => b.cara === cara && b.capa === capa && b.x_inicio <= x && x <= b.x_fin);
        const cant = bs.reduce((a, b) => a + b.cantidad + (ediciones[b.id_barra]?.cantidad2 ?? 0), 0);
        const lim = maxBarrasCapa(secs[k], Math.max(0, ...bs.map((b) => dbMaxBarra(b, ediciones[b.id_barra]))));
        if (bs.length && (!peor || cant - lim > peor - limite)) { peor = cant; limite = lim; donde = lugar; }
      });
      if (peor > limite) {
        // Con la sección donde no caben, como DetalladorContinuo._verificar: el aviso se marca allí
        out.push({ ambito: t.nombre, descripcion: `Barras ${cara}. caben en la capa ${capa} (${donde})`, valor: peor, limite, cumple: false, norma: "E.060 7.6" });
      }
    }));
  });
  return out;
}

/**
 * Caso de la tabla 9.2 de E.060 para un tramo. `techo`: techo plano (inmediata por CV ≤ l/180) o piso (≤ l/360);
 * `elementos`: si soporta o está ligado a elementos no estructurales, y si pueden dañarse (Δdif + ΔCV ≤ l/480) o no (≤ l/240).
 * Sin elementos ligados solo se verifica la inmediata por carga viva.
 */
export interface CasoDeflexion { techo: boolean; elementos: "ninguno" | "danables" | "no_danables" }

/** Lo que se verificaba siempre: piso, con elementos que no se dañan (l/360 y l/240). */
export const CASO_DEFLEXION_INICIAL: CasoDeflexion = { techo: false, elementos: "no_danables" };

/** Divisores de l de las dos verificaciones del caso; null si la diferida no aplica. */
export function limitesDeflexion(c: CasoDeflexion): { inm: number; dif: number | null } {
  return { inm: c.techo ? 180 : 360, dif: c.elementos === "danables" ? 480 : c.elementos === "no_danables" ? 240 : null };
}

/** «Piso · elementos que no se dañan». */
export function nombreCasoDeflexion(c: CasoDeflexion): string {
  const el = c.elementos === "danables" ? "elementos que pueden dañarse" : c.elementos === "no_danables" ? "elementos que no se dañan" : "sin elementos ligados";
  return `${c.techo ? "Techo" : "Piso"} · ${el}`;
}

/** Deformada del tramo (mm, hacia abajo) en abscisas globales: inmediata por CV, diferida + CV y total a largo plazo. */
export interface CurvaDeflexion { x: number[]; cv: number[]; dif: number[]; total: number[] }

export interface DeflexionTramo {
  tramo_idx: number;
  Ln_m: number;
  /** Momentos de servicio CM + CV (tonf·m): apoyos y centro. */
  Ma: number;
  Mb: number;
  Ms: number;
  Mcr: number;
  Ig: number;
  /** Inercias fisuradas y efectivas (cm⁴) en apoyo izquierdo, apoyo derecho y centro, con CM + CV. */
  Icr: [number, number, number];
  Ie: [number, number, number];
  Ie_prom: number;
  /** Extremos continuos que entran en el promedio de Ie (E.060 9.6.2.4). */
  continuo: [boolean, boolean];
  lambda: number;
  delta_cm_mm: number;
  delta_cv_mm: number;
  delta_dif_mm: number;
  /** Δ inmediata de CM + CV más la diferida (mm): referencia, la tabla 9.2 no la limita. */
  delta_total_mm: number;
  caso: CasoDeflexion;
  /** Divisores de l y límites (mm) de la inmediata por CV y de la diferida + CV (null si el caso no la verifica). */
  den_inm: number;
  lim_inm_mm: number;
  den_dif: number | null;
  lim_dif_mm: number | null;
  curva: CurvaDeflexion;
  /** true si el modelo no trae fuerzas por caso y los momentos de servicio se estimaron de Mu. */
  estimado: boolean;
  /** Voladizo (un extremo libre): Ie en el empotramiento y Δ en la punta. */
  volado: boolean;
  cumple: boolean;
}

/** Eje neutro e inercia de la sección fisurada transformada: n·As en tracción y (2n − 1)·A's en compresión. */
export function seccionFisurada(b: number, As: number, AsP: number, d: number, dP: number, n: number): { c: number; Icr: number } {
  const nt = n * As, nc = (2 * n - 1) * AsP;
  const c = (-(nc + nt) + Math.sqrt((nc + nt) ** 2 + 2 * b * (nc * dP + nt * d))) / b;
  return { c, Icr: (b * c ** 3) / 3 + nc * (c - dP) ** 2 + nt * (d - c) ** 2 };
}

/** Inercia efectiva (E.060 9.6.2.3). */
export const inerciaEfectiva = (Ma: number, Mcr: number, Ig: number, Icr: number): number => {
  if (Ma <= Mcr) return Ig;
  const r3 = (Mcr / Ma) ** 3;
  return Math.min(Ig, r3 * Ig + (1 - r3) * Icr);
};

/**
 * Momentos de servicio CM y CV (tonf·m) en las caras (a, b) y al centro (s) de un tramo, del análisis por caso; sin casos,
 * estimados de Mu (Ma ≈ Mu/1.5; 65 % CM, 35 % CV). Los usan las deflexiones (9.6.2) y la fisuración (9.9.3).
 */
export function momentosServicio(tr: PayloadDiseno["tramos_render"][number], c: { Mu_neg: number[]; Mu_pos: number[] }) {
  const cm = tr.casos?.CM, cv = tr.casos?.CV, xs = tr.x_casos ?? [];
  const val = (ys: number[], x: number) => {
    if (x <= xs[0]) return ys[0];
    for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1]);
    return ys[ys.length - 1];
  };
  const Ln = tr.x_fin - tr.x_inicio;
  const estimado = !cm || !cv || xs.length < 2;
  const momentos = (q: { M_max: number[]; M_min: number[] }) => ({
    a: Math.max(0, -val(q.M_min, 0)), b: Math.max(0, -val(q.M_min, Ln)), s: Math.max(0, val(q.M_max, Ln / 2)),
  });
  const mEst = { a: Math.abs(c.Mu_neg[0]) / 1.5, b: Math.abs(c.Mu_neg[c.Mu_neg.length - 1]) / 1.5, s: Math.max(0.1, ...c.Mu_pos) / 1.5 };
  const mCM = estimado ? { a: 0.65 * mEst.a, b: 0.65 * mEst.b, s: 0.65 * mEst.s } : momentos(cm!);
  const mCV = estimado ? { a: 0.35 * mEst.a, b: 0.35 * mEst.b, s: 0.35 * mEst.s } : momentos(cv!);
  return { cm, cv, val, Ln, estimado, mEst, mCM, mCV };
}

/** Control de fisuración en una sección crítica (E.060 9.9.3). */
export interface FisuracionSeccion {
  lugar: "izq" | "centro" | "der";
  cara: Cara;
  /** tonf·m, cm², cm */
  Ms: number; As: number; d: number;
  /** MPa (9-19), mm, mm², barras equivalentes, kN/mm (9-18). */
  fs: number; dc: number; Act: number; n: number; Z: number;
  cumple: boolean;
}
export const Z_MAXIMO = 26;

/**
 * Z = fs·∛(dc·Act) ≤ 26 kN/mm (E.060 9.9.3) en las caras (acero superior) y al centro (inferior) de cada tramo, con el
 * acero colocado y el Ms de servicio CM + CV (el de las deflexiones). fs = Ms/(0.9·d·As); dc, del borde en tracción al
 * centro de la barra más cercana; Act = 2·ys·b/n, con n = As/(área de la barra mayor).
 */
export function verificarFisuracionViga(p: PayloadDiseno, rec: Recalculo): { tramos: { tramo_idx: number; estimado: boolean; secciones: FisuracionSeccion[] }[]; cumple: boolean } {
  const secs = seccionesDePayload(p), cfg = p.viga.config;
  const tramos = rec.curvas.map((c) => {
    const k = c.tramo_idx, tr = p.tramos_render[k];
    const { estimado, mCM, mCV } = momentosServicio(tr, c);
    // Sin fuerzas por caso: Ms ≈ Mu/1.5 de la envolvente del análisis en la misma sección (la curva de diseño lleva los
    // mínimos k1 y k2, que no son demanda)
    const ca = p.curvas_analiticas[k], xg = ca?.x_global ?? [];
    const env = (ys: number[] | undefined, x: number) => {
      if (!ys || ys.length !== xg.length || !xg.length) return 0;
      let i = xg.findIndex((v) => v >= x - 1e-9);
      if (i <= 0) return ys[0];
      return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xg[i - 1])) / (xg[i] - xg[i - 1] || 1);
    };
    const xm = (tr.x_inicio + tr.x_fin) / 2;
    const Ms = estimado
      ? { a: Math.max(0, -env(ca?.Mu_min_envolvente, tr.x_inicio)) / 1.5, s: Math.max(0, env(ca?.Mu_max_envolvente, xm)) / 1.5,
          b: Math.max(0, -env(ca?.Mu_min_envolvente, tr.x_fin)) / 1.5 }
      : { a: mCM.a + mCV.a, s: mCM.s + mCV.s, b: mCM.b + mCV.b };
    const seccion = (lugar: FisuracionSeccion["lugar"], x: number, cara: Cara, Ms: number): FisuracionSeccion | null => {
      const en = rec.barras.filter((b) => b.cara === cara && b.x_inicio - 1e-6 <= x && x <= b.x_fin + 1e-6);
      const As = en.reduce((a, b) => a + b.area, 0);
      if (As <= 0 || Ms <= 1e-6) return null;
      const dbMax = Math.max(...en.map((b) => diamBarra(b.diametro)));
      const s = seccionEn(secs[k], tr, x);
      const d = peralteEfectivo(cfg, s, dbMax, Math.max(1, ...en.map((b) => b.capa)));
      const fs = ((Ms * 1e5) / (0.9 * d * As)) * 0.0980665;
      const dc = 10 * (s.rec_libre + s.db_estribo + dbMax / 2);
      const n = As / areaBarra(en.find((b) => diamBarra(b.diametro) === dbMax)!.diametro);
      const Act = (2 * 10 * (s.h - d) * 10 * s.b) / n;
      const Z = (fs * Math.cbrt(dc * Act)) / 1000;
      return { lugar, cara, Ms, As, d, fs, dc, Act, n, Z, cumple: Z <= Z_MAXIMO + 1e-6 };
    };
    const secciones = [
      seccion("izq", tr.x_inicio, "sup", Ms.a),
      seccion("centro", xm, "inf", Ms.s),
      seccion("der", tr.x_fin, "sup", Ms.b),
    ].filter((q): q is FisuracionSeccion => q !== null);
    return { tramo_idx: k, estimado, secciones };
  });
  return { tramos, cumple: tramos.every((t) => t.secciones.every((q) => q.cumple)) };
}

const CV_SOSTENIDA = 0.3;
const XI_5_ANIOS = 2.0;

/**
 * Deflexiones en servicio según NTE E.060 9.6.2: Ie por sección crítica con su acero, promedio de 9.6.2.4,
 * Δi = 5l²/(48 Ec Ie)·[Ms − 0.1(Ma + Mb)] por estado de carga, ξ = 2.0 y CV sostenida = 30 %. Límites de la tabla 9.2.
 */
export function verificarDeflexionViga(p: PayloadDiseno, rec: Recalculo, casos: Record<number, CasoDeflexion> = {}): { tramos: DeflexionTramo[]; cumple: boolean } {
  const secs = seccionesDePayload(p);
  const cfg = p.viga.config;
  const tramos: DeflexionTramo[] = rec.curvas.map((c) => {
    const k = c.tramo_idx;
    const tr = p.tramos_render[k];
    // Sección de referencia: la del empotramiento en un voladizo, la del centro en un vano (en una cartela cambian)
    const izqLibre = p.apoyos_render[k]?.tipo === "libre", derLibre = p.apoyos_render[k + 1]?.tipo === "libre";
    const s = seccionEn(secs[k], tr, izqLibre !== derLibre ? (izqLibre ? tr.x_fin : tr.x_inicio) : (tr.x_inicio + tr.x_fin) / 2);
    const Ln_cm = Math.max(50, (tr.x_fin - tr.x_inicio) * 100);
    const Ec = s.Ec || 15000 * Math.sqrt(s.fc);
    const n = (s.Es || 2e6) / Ec;
    const fr = 2.0 * Math.sqrt(s.fc);
    /** Inercia bruta (cm⁴) y momento de fisuración (tonf·m) en una abscisa. */
    const bruta = (x: number) => { const q = seccionEn(secs[k], tr, x), I = (q.b * q.h ** 3) / 12; return { Ig: I, Mcr: (fr * I) / (q.h / 2) / 1e5 }; };
    const Ig = (s.b * s.h ** 3) / 12;
    const Mcr = (fr * Ig) / (s.h / 2) / 1e5; // tonf-m

    /** Icr en una abscisa con la cara en tracción indicada; d' es el recubrimiento al acero comprimido. */
    const fisurada = (x: number, traccion: Cara) => {
      const s = seccionEn(secs[k], tr, x);
      const en = (cara: Cara) => rec.barras.filter((b) => b.cara === cara && b.x_inicio - 1e-6 <= x && x <= b.x_fin + 1e-6);
      const area = (cara: Cara) => en(cara).reduce((a, b) => a + b.area, 0);
      const dDe = (cara: Cara) => peralteEfectivo(cfg, s, Math.max(1.27, ...en(cara).map((b) => diamBarra(b.diametro))), Math.max(1, ...en(cara).map((b) => b.capa)));
      const comp: Cara = traccion === "sup" ? "inf" : "sup";
      const As = Math.max(0.5, area(traccion)), AsP = area(comp);
      return { ...seccionFisurada(s.b, As, AsP, dDe(traccion), s.h - dDe(comp), n), As, AsP, d: dDe(traccion) };
    };
    const xm = (tr.x_inicio + tr.x_fin) / 2;
    const f1 = fisurada(tr.x_inicio, "sup"), f2 = fisurada(tr.x_fin, "sup"), f3 = fisurada(xm, "inf");
    const g1 = bruta(tr.x_inicio), g2 = bruta(tr.x_fin), g3 = bruta(xm);

    const { cm, cv, val, Ln, estimado, mEst, mCM, mCV } = momentosServicio(tr, c);

    const total = { a: mCM.a + mCV.a, b: mCM.b + mCV.b, s: mCM.s + mCV.s };
    const continuo: [boolean, boolean] = [total.a > 0.1 * total.s, total.b > 0.1 * total.s];
    /** Deflexión inmediata (cm) con CM + f·CV. Ie se evalúa con el momento de ese estado de carga. */
    const estado = (f: number) => {
      const Ma = mCM.a + f * mCV.a, Mb = mCM.b + f * mCV.b, Ms = mCM.s + f * mCV.s;
      const Ie: [number, number, number] = [inerciaEfectiva(Ma, g1.Mcr, g1.Ig, f1.Icr), inerciaEfectiva(Mb, g2.Mcr, g2.Ig, f2.Icr), inerciaEfectiva(Ms, g3.Mcr, g3.Ig, f3.Icr)];
      const prom = continuo[0] && continuo[1] ? (Ie[0] + Ie[1] + 2 * Ie[2]) / 4
        : continuo[0] ? (Ie[0] + 2 * Ie[2]) / 3 : continuo[1] ? (Ie[1] + 2 * Ie[2]) / 3 : Ie[2];
      const Meq = Math.max(0, Ms - 0.1 * ((continuo[0] ? Ma : 0) + (continuo[1] ? Mb : 0))) * 1e5;
      // Deformada (cm) de un tramo simplemente apoyado con carga uniforme y los momentos de apoyo: al centro da
      // 5l²/(48 Ec Ie)·[Ms − 0.1(Ma + Mb)], la misma expresión de 9.6.2.4
      const ma = continuo[0] ? Ma : 0, mb = continuo[1] ? Mb : 0, M0 = Ms + (ma + mb) / 2;
      const forma = (u: number) => ((Ln_cm * Ln_cm * 1e5) / (Ec * prom))
        * ((M0 / 3) * (u - 2 * u ** 3 + u ** 4) - (ma / 6) * u * (1 - u) * (2 - u) - (mb / 6) * u * (1 - u) * (1 + u));
      return { Ie, prom, delta: (5 * Meq * Ln_cm * Ln_cm) / (48 * Ec * prom), forma };
    };
    // Voladizo: Ie en el empotramiento (9.6.2.4) y la deformada por doble integración de M/(Ec·Ie) desde él, con el
    // diagrama de momentos de servicio del análisis (o, sin casos, parabólico desde el momento del empotramiento)
    const libreIzq = p.apoyos_render[k]?.tipo === "libre", libreDer = p.apoyos_render[k + 1]?.tipo === "libre";
    const volado = libreIzq !== libreDer;
    const fEmp = libreIzq ? f2 : f1;
    const estadoVolado = (f: number) => {
      const N = 60, dr = Ln / N;
      const xDe = (r: number) => (libreIzq ? Ln - r : r);    // distancia r (m) desde el empotramiento → abscisa del tramo
      const mEmp = libreIzq ? mEst.b : mEst.a;
      const M = (r: number) => estimado
        ? (0.65 + 0.35 * f) * mEmp * ((Ln - r) / Ln) ** 2
        : Math.max(0, -val(cm!.M_min, xDe(r))) + f * Math.max(0, -val(cv!.M_min, xDe(r)));
      const Ie = inerciaEfectiva(M(0), Mcr, Ig, fEmp.Icr);
      // Cartela: la rigidez de cada punto, con su sección y su momento
      const EIen = (r: number) => {
        if (!esCartela(tr)) return Ec * Ie;
        const x = tr.x_inicio + xDe(r), g = bruta(x);
        return Ec * inerciaEfectiva(M(r), g.Mcr, g.Ig, fisurada(x, "sup").Icr);
      };
      // θ y Δ acumulados (trapecios), en cm: M en kgf·cm, longitudes en cm
      const def = [0];
      let th = 0, d = 0;
      for (let i = 1; i <= N; i++) {
        const m0 = M((i - 1) * dr) * 1e5, m1 = M(i * dr) * 1e5, h = dr * 100;
        const th1 = th + ((m0 + m1) / 2) * h / EIen((i - 0.5) * dr);
        d += ((th + th1) / 2) * h;
        th = th1;
        def.push(d);
      }
      const forma = (u: number) => {
        const r = (libreIzq ? 1 - u : u) * N, i = Math.min(N - 1, Math.floor(r));
        return def[i] + (def[i + 1] - def[i]) * (r - i);
      };
      return { Ie: [Ie, Ie, Ie] as [number, number, number], prom: Ie, delta: def[N], forma };
    };
    const est = volado ? estadoVolado : estado;
    const eCM = est(0), eTot = est(1), eSost = est(CV_SOSTENIDA);
    const dCv = Math.max(0, eTot.delta - eCM.delta);
    // ρ' al centro de la luz; en voladizos, en el apoyo
    const fl = volado ? fEmp : f3;
    const lambda = XI_5_ANIOS / (1 + 50 * (fl.AsP / (s.b * fl.d)));
    const dDif = lambda * eSost.delta + dCv;

    const caso = casos[k] ?? CASO_DEFLEXION_INICIAL, lim = limitesDeflexion(caso);
    const delta_cv_mm = dCv * 10;
    const lim_inm_mm = (Ln_cm * 10) / lim.inm;
    const delta_dif_mm = dDif * 10;
    const lim_dif_mm = lim.dif ? (Ln_cm * 10) / lim.dif : null;
    const us = Array.from({ length: 41 }, (_, i) => i / 40);
    const curva: CurvaDeflexion = { x: us.map((u) => tr.x_inicio + u * Ln), cv: [], dif: [], total: [] };
    us.forEach((u) => {
      const cvU = (eTot.forma(u) - eCM.forma(u)) * 10, difU = lambda * eSost.forma(u) * 10;
      curva.cv.push(cvU);
      curva.dif.push(difU + cvU);
      curva.total.push(eTot.forma(u) * 10 + difU);
    });
    return {
      tramo_idx: k,
      Ln_m: Ln_cm / 100,
      Ma: total.a, Mb: total.b, Ms: total.s, Mcr, Ig,
      Icr: [f1.Icr, f2.Icr, f3.Icr],
      Ie: eTot.Ie, Ie_prom: eTot.prom, continuo, lambda,
      delta_cm_mm: eCM.delta * 10,
      delta_cv_mm,
      delta_dif_mm,
      delta_total_mm: (eTot.delta + lambda * eSost.delta) * 10,
      caso, den_inm: lim.inm, lim_inm_mm, den_dif: lim.dif, lim_dif_mm,
      curva,
      estimado,
      volado,
      cumple: delta_cv_mm <= lim_inm_mm + 1e-3 && (lim_dif_mm === null || delta_dif_mm <= lim_dif_mm + 1e-3),
    };
  });
  return { tramos, cumple: tramos.every((t) => t.cumple) };
}
