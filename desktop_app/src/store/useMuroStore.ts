import { create } from "zustand";
import { areaBarra, diamBarra } from "../engine/aceros";
import { textoNoCumple } from "./useColumnStore";
import { backend, modoBackend } from "../api/backend";
import { rectangulosSubseccion, seccionDeSubseccion, subseccionesDe, type SubseccionDiseno } from "../lib/subseccionMuro";
import type {
  ArmadoHorizontalMuro, BarraMuro, CargaMuro, CurvaMC, ExtraZonaMuro, MaterialesMuro, OpcionesArmadoMuro, OpcionesMuro, PanelMuro, ResultadoMuro, SeccionMuro,
  ZonaBordeMuro,
} from "../types/muroDTO";

/** Pestaña interna del panel «Muro» (las de P-M, como en columnas). */
export type PestanaMuro = "pm" | "mxmy" | "mc" | "bordes" | "cortante" | "elevacion" | "diseno" | "cargas";
/** Herramienta del editor de sección del muro. */
export type HerramientaMuro = "seleccion" | "barra" | "zona" | "malla" | "estribo" | "grapa" | "linea" | "rect";
/** Modo visual inferior del lienzo de sección. */
export type ModoLienzoMuro = "conf" | "armado" | "corte" | "franja" | "subsec" | "despiece" | "barras" | "cad";
/** Subsección de diseño a cortante resaltada en el modo CORTE. */
export type SubseccionMuro = "todas" | "2" | "3";
/** Clave del resultado de una subsección en `resultadosSub`. */
export const claveSub = (patron: string, idSub: string) => `${patron}#${idSub}`;
/** Filtro de direcciones en el modo FRANJA. */
export type FiltroFranjaMuro = "todos" | "M3" | "M2" | "0" | "180" | "90" | "270" | "biaxial";

export const DIAMETROS_MURO = ['6mm', '8mm', '3/8"', '12mm', '1/2"', '5/8"', '3/4"', '1"', '1 3/8"'];
export const AREA_BARRA: Record<string, number> = Object.fromEntries(DIAMETROS_MURO.map((d) => [d, areaBarra(d)]));
export const DIAM_CM: Record<string, number> = Object.fromEntries(DIAMETROS_MURO.map((d) => [d, diamBarra(d)]));

const OPCIONES_INICIALES: OpcionesMuro = {
  hm: 15, delta_u: null, R: 6, amplificacion_min: 1.5, d_horizontal: null, s_horizontal: null,
  d_estribo: '3/8"', amplificar_deriva_bordes: true, esfuerzo_manual: false, sigma_manual: null,
};
const ARMADO_INICIAL: OpcionesArmadoMuro = { d_borde: '3/4"', d_malla: '3/8"', s_malla: 20, s_borde: 15, largo_borde: null, rec_libre: 2.5, armado_h: "exterior" };

const distSegPunto = (x1: number, y1: number, x2: number, y2: number, px: number, py: number): number => {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-9) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
};

/** Recubrimiento libre de la malla del alma (cm): a la barra más cercana a la cara. */
export const REC_MALLA = 2.5;

/** Distancia (cm) de la cara del paño al centro de sus barras verticales de malla: con el acero horizontal por fuera
 *  («exterior»), la vertical va un diámetro horizontal más adentro. */
export const recMallaVertical = (p: PanelMuro, armado: ArmadoHorizontalMuro = p.armado_h ?? "exterior", dH = p.d_malla_h ?? '3/8"'): number =>
  REC_MALLA + (armado === "exterior" ? (DIAM_CM[dH] ?? DIAM_CM['3/8"']) : 0) + (DIAM_CM[p.d_malla_v ?? '3/8"'] ?? DIAM_CM['3/8"']) / 2;

/** Prolongación (cm) del extremo (x, y) del paño p: medio espesor del mayor paño no alineado que llega ahí. */
export const extensionPanel = (paneles: PanelMuro[], p: PanelMuro, x: number, y: number): number => {
  const lp = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1;
  const ux = (p.x2 - p.x1) / lp, uy = (p.y2 - p.y1) / lp;
  let ext = 0;
  for (const q of paneles) {
    if (q.id === p.id) continue;
    if (distSegPunto(q.x1, q.y1, q.x2, q.y2, x, y) < 1.0) {
      const lq = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1;
      const vx = (q.x2 - q.x1) / lq, vy = (q.y2 - q.y1) / lq;
      if (Math.abs(ux * vx + uy * vy) < 0.98) ext = Math.max(ext, q.t / 2);
    }
  }
  return ext;
};

/** Tramo (s0, s1) en cm sobre el eje del paño p, medido desde (x1, y1), del concreto continuo en su franja: el paño y los
 *  paños no alineados que lo tocan (motor: SeccionMuro.tramo_corte). En un encuentro cara a cara, donde los ejes no se
 *  cruzan, el cuadrado de la esquina también cuenta, aunque la prolongación del eje (extensionPanel) sea cero. */
export function tramoContinuo(paneles: PanelMuro[], p: PanelMuro): [number, number] {
  return franjaPanel(paneles, p).tramo;
}

/** Profundidad (cm) del encuentro en el extremo del paño: cuánto se meten en su franja los paños que llegan, medido desde
 *  la cara extrema del concreto continuo (en una esquina, el ancho del cuadrado común, se crucen o no los ejes). */
export function profundidadEncuentro(paneles: PanelMuro[], p: PanelMuro, extremo: 0 | 1): number {
  const [lo, hi] = franjaPanel(paneles, p).tramo, { otros } = franjaPanel(paneles, p, 1);
  const toca = otros.filter(([a, b]) => (extremo === 0 ? a <= lo + 1.5 : b >= hi - 1.5));
  if (!toca.length) return 0;
  return Math.max(0, extremo === 0 ? Math.max(...toca.map(([, b]) => b)) - 1 - lo : hi - Math.min(...toca.map(([a]) => a)) - 1);
}

/** Tramos de los paños no alineados dentro de la franja de p (sobre su eje) y el tramo continuo que forman con p. */
function franjaPanel(paneles: PanelMuro[], p: PanelMuro, holgura = 0): { tramo: [number, number]; otros: [number, number][] } {
  const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L, nx = -uy, ny = ux;
  // Con holgura, también cuentan los paños que solo tocan la franja por un costado (encuentro cara a cara)
  const h = holgura ? p.t / 2 + holgura : Math.max(p.t / 2 - 0.05, 0.1);
  const tramos: [number, number][] = [];
  for (const q of paneles) {
    if (q.id === p.id) continue;
    const lq = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1, vx = (q.x2 - q.x1) / lq, vy = (q.y2 - q.y1) / lq;
    if (Math.abs(ux * vx + uy * vy) >= 0.98) continue;                  // alineado: es otro tramo
    const e1 = extensionPanel(paneles, q, q.x1, q.y1) + holgura, e2 = extensionPanel(paneles, q, q.x2, q.y2) + holgura;
    const mx = -vy * (q.t / 2 + holgura), my = vx * (q.t / 2 + holgura);
    const a = [q.x1 - vx * e1, q.y1 - vy * e1], b = [q.x2 + vx * e2, q.y2 + vy * e2];
    // Rectángulo de q en coordenadas (s, o) de p, recortado a la franja |o| ≤ h (Sutherland-Hodgman)
    let poli = [[a[0] + mx, a[1] + my], [b[0] + mx, b[1] + my], [b[0] - mx, b[1] - my], [a[0] - mx, a[1] - my]]
      .map(([x, y]) => [(x - p.x1) * ux + (y - p.y1) * uy, (x - p.x1) * nx + (y - p.y1) * ny]);
    for (const [sg, lim] of [[1, h], [-1, h]] as const) {
      const dentro = (q2: number[]) => sg * q2[1] <= lim;
      const out: number[][] = [];
      poli.forEach((c, i) => {
        const d = poli[(i + 1) % poli.length], ic = dentro(c), id = dentro(d);
        if (ic) out.push(c);
        if (ic !== id) { const t = (sg * lim - c[1]) / (d[1] - c[1]); out.push([c[0] + t * (d[0] - c[0]), sg * lim]); }
      });
      poli = out;
      if (!poli.length) break;
    }
    if (poli.length) tramos.push([Math.min(...poli.map((c) => c[0])), Math.max(...poli.map((c) => c[0]))]);
  }
  let lo = -extensionPanel(paneles, p, p.x1, p.y1), hi = L + extensionPanel(paneles, p, p.x2, p.y2);
  for (let cambio = true; cambio;) {
    cambio = false;
    for (const [a, b] of tramos) {
      if (a > hi + 0.5 || b < lo - 0.5) continue;
      if (a < lo - 1e-6) { lo = a; cambio = true; }
      if (b > hi + 1e-6) { hi = b; cambio = true; }
    }
  }
  return { tramo: [lo, hi], otros: tramos.filter(([a, b]) => !(a > hi + 0.5 || b < lo - 0.5)) };
}

/** Columnas de barras de un elemento de borde entre ia e ib (cm sobre el eje del paño p): fijas en las filas de cada paño
 *  no alineado que cruza ese tramo (así las barras de la esquina quedan alineadas con las de la otra pierna de la L o T) y
 *  las demás repartidas por igual a ≤ sL. Motor: SeccionMuro.columnas_borde. */
export function columnasBorde(paneles: PanelMuro[], p: PanelMuro, ia: number, ib: number, rB: number, sL: number): number[] {
  const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L;
  const fijas = [ia, ib];
  for (const q of paneles) {
    if (q.id === p.id) continue;
    const lq = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1, vx = (q.x2 - q.x1) / lq, vy = (q.y2 - q.y1) / lq;
    const den = ux * vy - uy * vx;
    if (Math.abs(den) < 0.17) continue;                                   // casi alineado
    for (const o of [q.t / 2 - rB, -(q.t / 2 - rB)]) {
      // Fila de q (paralela a su eje, a o del eje) cortada con el eje de p
      const qx = q.x1 - vy * o, qy = q.y1 + vx * o;
      const s = ((qx - p.x1) * vy - (qy - p.y1) * vx) / den;
      const tq = ((qx - p.x1) * uy - (qy - p.y1) * ux) / den;            // dónde corta sobre q
      const e1 = extensionPanel(paneles, q, q.x1, q.y1), e2 = extensionPanel(paneles, q, q.x2, q.y2);
      if (s > ia + 3 && s < ib - 3 && tq >= -e1 - p.t / 2 - 1 && tq <= lq + e2 + p.t / 2 + 1) fijas.push(s);
    }
  }
  const f = [...fijas].sort((x, y) => x - y).filter((x, i, l) => i === 0 || x - l[i - 1] > 3);
  if (f[f.length - 1] < ib - 1e-6) f[f.length - 1] = ib;
  const out: number[] = [f[0]];
  for (let i = 0; i + 1 < f.length; i++) {
    const n = Math.max(1, Math.ceil((f[i + 1] - f[i]) / sL - 1e-9));
    for (let k = 1; k <= n; k++) out.push(f[i] + ((f[i + 1] - f[i]) * k) / n);
  }
  return out;
}

/** Separador del piso en la ubicación de una carga cuando el patrón se verifica con las fuerzas de varios pisos:
 *  «T2 · Bottom». El motor la trata como texto, así cada par y terna conserva de qué piso viene. */
export const SEP_PISO = " · ";
/** Piso y extremo de la ubicación de una carga («T2 · Bottom» → ["T2", "Bottom"]; «Bottom» → [null, "Bottom"]). */
export function partirUbicacion(u: string): [string | null, string] {
  const i = u.indexOf(SEP_PISO);
  return i < 0 ? [null, u] : [u.slice(0, i), u.slice(i + SEP_PISO.length)];
}
/** D/C de la placa como el de columnas: el mayor de flexocompresión y cortante. */
export const dcPlaca = (r: ResultadoMuro) => Math.max(r.resumen.dc_flexion, r.resumen.dc_corte);

/** Qué falla en la placa, en el orden de la pestaña Verificaciones. */
export function fallasPlaca(r: ResultadoMuro): string[] {
  const f: string[] = [];
  if (r.resumen.dc_flexion > 1 || !r.flexocompresion.cumple) f.push("flexocompresión");
  if (r.resumen.dc_corte > 1) f.push("cortante");
  // Como el motor (diseno.disenar): el largo de la zona y el gancho de la malla solo cuentan con bordes requeridos
  const req = r.resumen.requiere_bordes;
  if (req && r.bordes.planos.some((p) => p.lb_cumple === false)) f.push("elementos de borde");
  if (r.cuantias && !r.cuantias.cumple) f.push("cuantías");
  if (r.transversal_bordes?.some((z) => !z.cumple)) f.push("estribos de borde");
  if (r.resumen.cumple_friccion === false) f.push("fricción");
  if (req && r.anclaje_horizontal?.some((a) => !a.cumple)) f.push("anclaje horizontal");
  if (r.zona_vigas?.some((z) => !z.cumple)) f.push("zona bajo vigas");
  return f;
}

/** «Cumple» o «No cumple: cortante…», como el estado de columnas. */
export const estadoPlaca = (r: ResultadoMuro): string => (r.resumen.cumple ? "Cumple" : textoNoCumple(fallasPlaca(r)));

/** Placas con resultado vigente (calculado y sin cambios después) y las que no cumplen según su último resultado: una
 *  editada conserva su estado hasta recalcular, como las columnas. */
export function placasVigentes(s: Pick<EstadoMuro, "resultados" | "pendiente">): { disenadas: string[]; malas: string[] } {
  const ids = Object.keys(s.resultados);
  return { disenadas: ids.filter((id) => !s.pendiente[id]), malas: ids.filter((id) => !s.resultados[id].resumen.cumple) };
}

/** «T2 · Bottom» / «Top»: el extremo como en ETABS y columnas, con su piso si lo trae. */
export function textoUbicacion(u: string): string {
  const [piso, ext] = partirUbicacion(u);
  const t = /top|sup/i.test(ext) ? "Top" : /bot|inf/i.test(ext) ? "Bottom" : ext;   // como columnas y ETABS
  return piso ? `${piso}${SEP_PISO}${t}` : t;
}
const nivelDeId = (id: string) => id.slice(0, id.indexOf("|"));
/** «Nivel» de las secciones dibujadas en la app (sin ETABS): sus ids son «DIB|nombre». */
export const NIVEL_DIBUJO = "DIB";
export const esDibujada = (id: string | null | undefined): boolean => !!id && id.startsWith(`${NIVEL_DIBUJO}|`);
/** Paño nuevo dibujado (cm): eje y espesor. */
export interface PanoNuevo { x1: number; y1: number; x2: number; y2: number; t: number }

/** Identificador de zona que no usa ninguna otra (al borrar una zona y crear otra no debe repetirse el de una existente). */
export function idZonaLibre(zonas: { id: string }[]): string {
  const usados = new Set(zonas.map((z) => z.id));
  const mayor = Math.max(0, ...zonas.map((z) => Number(/^B(\d+)$/.exec(z.id)?.[1] ?? 0)));
  for (let n = mayor + 1; ; n++) if (!usados.has(`B${n}`)) return `B${n}`;
}

/** Renombra las zonas que repiten el identificador de otra (proyectos guardados con el defecto anterior). */
function desduplicarZonas(sec: SeccionMuro): void {
  const vistos = new Set<string>();
  sec.zonas.forEach((z) => {
    if (vistos.has(z.id)) {
      const viejo = z.id;
      z.id = idZonaLibre([...sec.zonas.filter((q) => q !== z), ...[...vistos].map((id) => ({ id }))]);
      // Sus barras llevan el identificador viejo: las que caen dentro de esta zona pasan al nuevo
      sec.barras.forEach((b) => { if (b.zona === viejo && z.poligono.length && dentro(z.poligono, b.x, b.y)) b.zona = z.id; });
    }
    vistos.add(z.id);
  });
}
const dentro = (poli: number[][], x: number, y: number): boolean => {
  let r = false;
  for (let i = 0, j = poli.length - 1; i < poli.length; j = i++) {
    const [xi, yi] = poli[i], [xj, yj] = poli[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) r = !r;
  }
  return r;
};

/** Posiciones (cm) de la malla vertical en un tramo libre [u, v] del alma: la primera y la última a una separación `s`
 *  del borde (elemento de borde o cara del paño vecino) y las demás repartidas por igual, sin pasar de `s`. */
export function posicionesMalla(u: number, v: number, s: number): number[] {
  const L = v - u;
  if (L <= s + 1e-6) return [];
  if (L < 2 * s - 1e-6) return [u + L / 2];
  const n = Math.ceil((L - 2 * s) / s - 1e-9);
  return n <= 0 ? [u + s] : Array.from({ length: n + 1 }, (_, k) => u + s + ((L - 2 * s) * k) / n);
}

/** Tramos del alma de un paño entre sus elementos de borde (cm sobre su eje): en un encuentro sin borde, el alma empieza
 *  en la cara del paño que llega. Cada tramo con sus posiciones de malla vertical. */
export function tramosMalla(sec: SeccionMuro, p: PanelMuro, ocupados?: [number, number][]): { u: number; v: number; pos: number[] }[] {
  const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1;
  const ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L;
  const e1 = extensionPanel(sec.paneles, p, p.x1, p.y1), e2 = extensionPanel(sec.paneles, p, p.x2, p.y2);
  const occ = (ocupados ?? sec.zonas.filter((z) => z.panel === p.id && z.poligono.length >= 3).map((z) => {
    const ss = z.poligono.map((q) => (q[0] - p.x1) * ux + (q[1] - p.y1) * uy);
    return [Math.min(...ss), Math.max(...ss)] as [number, number];
  })).concat(sec.zonas.filter((z) => z.panel !== p.id && z.poligono.length >= 3).flatMap((z) => {
    // El cuadrado de una esquina que quedó para la zona de otro paño tampoco es alma: sin malla
    const oo = z.poligono.map((q) => -(q[0] - p.x1) * uy + (q[1] - p.y1) * ux);
    if (Math.max(...oo) <= -p.t / 2 + 0.5 || Math.min(...oo) >= p.t / 2 - 0.5) return [];
    const ss = z.poligono.map((q) => (q[0] - p.x1) * ux + (q[1] - p.y1) * uy);
    return [[Math.min(...ss), Math.max(...ss)] as [number, number]];
  })).sort((a, b) => a[0] - b[0]);
  const s = Math.max(5, p.s_malla_v ?? 20);
  const out: { u: number; v: number; pos: number[] }[] = [];
  let cur = e1;
  const fin = L - e2;
  for (const [a, b] of occ) {
    if (a > cur + 1e-6) out.push({ u: cur, v: Math.min(a, fin), pos: [] });
    cur = Math.max(cur, b);
  }
  if (fin > cur + 1e-6) out.push({ u: cur, v: fin, pos: [] });
  return out.filter((t) => t.v - t.u > 1e-6).map((t) => ({ ...t, pos: posicionesMalla(t.u, t.v, s) }));
}

/** Zonas de borde sin solaparse (la misma regla del motor, SeccionMuro.recortar_zonas): en un encuentro el cuadrado
 *  común queda para la zona del paño más grueso (a igual espesor, la más larga) y la otra empieza en su cara. */
export function recortarZonas(rangos: { z: ZonaBordeMuro; p: PanelMuro; a: number; b: number }[]): Map<string, { a: number; b: number }> {
  const orden = rangos.map((_, k) => k).sort((i, j) => (rangos[j].p.t - rangos[i].p.t) || ((rangos[j].b - rangos[j].a) - (rangos[i].b - rangos[i].a)) || i - j);
  const hechos: number[][][] = [];
  const out = new Map<string, { a: number; b: number }>();
  for (const k of orden) {
    const { z, p } = rangos[k];
    let { a, b } = rangos[k];
    const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L, nx = -uy, ny = ux;
    for (const poly of hechos) {
      const ss = poly.map(([x, y]) => (x - p.x1) * ux + (y - p.y1) * uy), oo = poly.map(([x, y]) => (x - p.x1) * nx + (y - p.y1) * ny);
      if (Math.max(...oo) <= -p.t / 2 + 0.5 || Math.min(...oo) >= p.t / 2 - 0.5) continue;
      const qa = Math.min(...ss), qb = Math.max(...ss);
      if (qb <= a + 0.5 || qa >= b - 0.5) continue;
      if (qa <= a + 0.5) a = Math.max(a, qb);
      else if (qb >= b - 0.5) b = Math.min(b, qa);
      else if (qa - a >= b - qb) b = qa;
      else a = qb;
    }
    out.set(z.id, { a, b });
    if (b - a >= 5) hechos.push(([[a, -p.t / 2], [b, -p.t / 2], [b, p.t / 2], [a, p.t / 2]] as [number, number][]).map(([u, o]) => [p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o]));
  }
  return out;
}

/** Regenera geométricamente los polígonos de zonas y las barras de borde y malla a partir de los parámetros de cada ZonaBorde y Panel. */
/** Ajusta un paño dibujado a los que ya existen para que la sección sea una sola pieza sin paños repetidos:
 *  - colineal, del mismo espesor y montado (o a tope) sobre otro → se funde con él;
 *  - entero dentro de otro → no aporta nada;
 *  - con un extremo dentro de otro paño no paralelo (dibujado desde su cara) → ese extremo llega al eje del otro, que
 *    es como se unen los muros (el contorno, que es la unión, no cambia). */
export function normalizarPano(q: PanoNuevo, paneles: PanelMuro[]):
  { tipo: "nuevo"; pano: PanoNuevo } | { tipo: "fundir"; id: string; eje: Pick<PanelMuro, "x1" | "y1" | "x2" | "y2"> } | { tipo: "dentro"; id: string } {
  const Lq = Math.hypot(q.x2 - q.x1, q.y2 - q.y1), ux = (q.x2 - q.x1) / Lq, uy = (q.y2 - q.y1) / Lq;
  const pano = { ...q };
  for (const p of paneles) {
    const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, vx = (p.x2 - p.x1) / L, vy = (p.y2 - p.y1) / L;
    const s = (x: number, y: number) => (x - p.x1) * vx + (y - p.y1) * vy;        // abscisa sobre el eje de p
    const d = (x: number, y: number) => Math.abs(-(x - p.x1) * vy + (y - p.y1) * vx);   // distancia al eje de p
    const paralelo = Math.abs(ux * vy - uy * vx) < 1e-3;
    if (paralelo) {
      const a = s(q.x1, q.y1), b = s(q.x2, q.y2), [lo, hi] = [Math.min(a, b), Math.max(a, b)];
      // Dentro: el rectángulo nuevo cabe en el de p
      if (d(q.x1, q.y1) + q.t / 2 <= p.t / 2 + 0.5 && lo >= -0.5 && hi <= L + 0.5) return { tipo: "dentro", id: p.id };
      // Mismo eje y espesor, montado o a tope: un solo paño
      if (d(q.x1, q.y1) < 1 && Math.abs(p.t - q.t) < 0.5 && lo <= L + 1 && hi >= -1) {
        const i = Math.min(0, lo), f = Math.max(L, hi);
        return { tipo: "fundir", id: p.id, eje: { x1: p.x1 + vx * i, y1: p.y1 + vy * i, x2: p.x1 + vx * f, y2: p.y1 + vy * f } };
      }
      continue;
    }
    // Extremo dentro del concreto de p: se prolonga (o recorta) hasta el eje de p sobre su propia línea
    for (const k of [1, 2] as const) {
      const ex = k === 1 ? pano.x1 : pano.x2, ey = k === 1 ? pano.y1 : pano.y2;
      const se = s(ex, ey);
      if (d(ex, ey) > p.t / 2 + 0.5 || se < -0.5 || se > L + 0.5 || d(ex, ey) < 0.5) continue;
      // Intersección de la línea del paño nuevo con el eje de p
      const den = ux * vy - uy * vx, t = ((p.x1 - ex) * vy - (p.y1 - ey) * vx) / den;
      if (k === 1) { pano.x1 = ex + ux * t; pano.y1 = ey + uy * t; } else { pano.x2 = ex + ux * t; pano.y2 = ey + uy * t; }
    }
  }
  return { tipo: "nuevo", pano };
}

export function regenerarArmadoSeccion(sec: SeccionMuro): void {
  desduplicarZonas(sec);
  const libres = sec.barras.filter((b) => b.zona === "libre");
  const candidatos: { x: number; y: number; d: string; zona: string }[] = [];

  // 1) Tramo de cada zona sobre el eje de su paño, con su largo pedido (en un encuentro, medido desde el extremo del eje
  //    prolongado: incluye el cuadrado común)
  const crudos: { z: ZonaBordeMuro; p: PanelMuro; a: number; b: number }[] = [];
  for (const p of sec.paneles) {
    const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1;
    const ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L;
    const [s0, s1] = tramoContinuo(sec.paneles, p);
    sec.zonas.filter((z) => z.panel === p.id).forEach((z, idx) => {
      let extremo = z.extremo;
      if (extremo === undefined) {
        if (z.poligono?.length) {
          const cx = z.poligono.reduce((a, q) => a + q[0], 0) / z.poligono.length;
          const cy = z.poligono.reduce((a, q) => a + q[1], 0) / z.poligono.length;
          extremo = (cx - p.x1) * ux + (cy - p.y1) * uy < L / 2 ? 0 : 1;
        } else {
          extremo = idx === 0 ? 0 : 1;
        }
        z.extremo = extremo;
      }
      const lb = Math.max(15, Math.min(s1 - s0, z.largo));
      let a = extremo === 0 ? s0 : Math.max(s0, s1 - lb);
      let b = extremo === 0 ? Math.min(s1, s0 + lb) : s1;
      // Elemento de borde intermedio: centrado en su abscisa, dentro del paño
      if (z.centro !== undefined && z.centro !== null) {
        const c = Math.max(s0 + lb / 2, Math.min(s1 - lb / 2, z.centro));
        z.centro = Math.round(c * 10) / 10;
        a = c - lb / 2; b = c + lb / 2;
      }
      z.largo = Math.round((b - a) * 10) / 10;
      crudos.push({ z, p, a, b });
    });
  }
  // 2) Sin solapes: en un encuentro el cuadrado común es de una sola zona (motor: SeccionMuro.recortar_zonas); una zona
  //    que queda dentro de otra se retira
  const tramos = recortarZonas(crudos);
  sec.zonas = sec.zonas.filter((z) => { const t = tramos.get(z.id); return !!t && t.b - t.a >= 5; });
  // Polígonos de todas las zonas antes de las barras: la malla de cada paño descuenta también las zonas de los otros
  crudos.forEach(({ z, p }) => {
    const t = tramos.get(z.id);
    if (!t || !sec.zonas.includes(z)) return;
    const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L, e = (z.espesor || p.t) / 2;
    z.poligono = ([[t.a, -e], [t.b, -e], [t.b, e], [t.a, e]] as [number, number][]).map(([u, o]) => [
      Math.round((p.x1 + ux * u - uy * o) * 1000) / 1000, Math.round((p.y1 + uy * u + ux * o) * 1000) / 1000]);
  });

  for (const p of sec.paneles) {
    const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1;
    const ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L;
    const nx = -uy, ny = ux;

    const zonasP = sec.zonas.filter((z) => z.panel === p.id);
    const ocupados: [number, number][] = [];

    zonasP.forEach((z) => {
      // Tramo ya recortado en los encuentros (paso 2): la zona no se monta sobre otra
      const tr = tramos.get(z.id);
      if (!tr) return;
      const { a, b } = tr;
      const t = z.espesor || p.t;
      z.espesor = t;
      ocupados.push([a, b]);

      const esq: [number, number][] = [[a, -t / 2], [b, -t / 2], [b, t / 2], [a, t / 2]];
      z.poligono = esq.map(([s, o]) => [
        Math.round((p.x1 + ux * s + nx * o) * 1000) / 1000,
        Math.round((p.y1 + uy * s + ny * o) * 1000) / 1000,
      ]);

      if (z.con_barras === false) return;

      const rec = z.rec_libre ?? 2.5;
      const dEst = DIAM_CM[z.d_estribo ?? '3/8"'] ?? DIAM_CM['3/8"'];
      const dEsq = z.d_esquina || z.d || '3/4"';
      const dCaraB = z.d_borde_b || z.d || '3/4"';
      const dCaraL = z.d_borde_L || z.d || '3/4"';
      const sB = Math.max(5, z.s_b ?? 15);
      const sL = Math.max(5, z.s_L ?? 15);
      const rB = rec + dEst + (DIAM_CM[dEsq] ?? 1.905) / 2;

      const oMax = Math.max(0, t / 2 - rB);
      const nB = oMax > 0 ? Math.max(1, Math.ceil((2 * oMax) / sB - 1e-9)) : 1;
      const filas: number[] = [];
      for (let j = 0; j <= nB; j++) {
        filas.push(-oMax + (2 * oMax * j) / nB);
      }

      const ia = a + rB, ib = Math.max(a + rB, b - rB);
      const columnas = columnasBorde(sec.paneles, p, ia, ib, rB, sL);
      const nL = columnas.length - 1;
      // Filas intermedias solo en las columnas extremas, salvo que las caras queden a más de hx máx = mín(35, 2t/3):
      // entonces en todas, para que cada estribo lleve su grapa a lo largo (motor: SeccionMuro.armar)
      const mediasTodas = 2 * oMax > 35 + 1e-6;   // caras a más de 35 cm (E.060 21.6.4.3)
      for (let k = 0; k <= nL; k++) {
        const s = columnas[k];
        for (let j = 0; j < filas.length; j++) {
          const esExtL = k === 0 || k === nL;
          const esExtB = j === 0 || j === filas.length - 1;
          if (!esExtL && !esExtB && !mediasTodas) continue;
          const diam = esExtL && esExtB ? dEsq : esExtL ? dCaraB : dCaraL;
          const o = filas[j];
          candidatos.push({
            x: p.x1 + ux * s + nx * o,
            y: p.y1 + uy * s + ny * o,
            d: diam,
            zona: z.id,
          });
        }
      }
    });

    // Barras de malla vertical en cada tramo del alma entre elementos de borde
    const dMalla = p.d_malla_v ?? '3/8"';
    const cortinas = p.cortinas ?? 2;
    const rM = recMallaVertical(p);
    const filasM = cortinas >= 2 ? [-(p.t / 2 - rM), p.t / 2 - rM] : [0];
    for (const tramo of tramosMalla(sec, p, ocupados)) {
      for (const s of tramo.pos) {
        for (const o of filasM) {
          candidatos.push({
            x: p.x1 + ux * s + nx * o,
            y: p.y1 + uy * s + ny * o,
            d: dMalla,
            zona: "malla",
          });
        }
      }
    }
  }

  // Deduplicar encuentros conservando la barra de mayor área
  candidatos.sort((a, b) => (AREA_BARRA[b.d] ?? 0) - (AREA_BARRA[a.d] ?? 0));
  const unicos: typeof candidatos = [];
  for (const pt of candidatos) {
    if (unicos.every((q) => Math.hypot(pt.x - q.x, pt.y - q.y) > 3.5)) {
      unicos.push(pt);
    }
  }
  unicos.sort((a, b) => (Math.round(a.x * 10) - Math.round(b.x * 10)) || (Math.round(a.y * 10) - Math.round(b.y * 10)));
  const todas: BarraMuro[] = [
    ...unicos.map((u, i) => ({ id: i + 1, x: Math.round(u.x * 1000) / 1000, y: Math.round(u.y * 1000) / 1000, d: u.d, area: AREA_BARRA[u.d], zona: u.zona })),
    ...libres.map((b, i) => ({ ...b, id: unicos.length + i + 1, area: AREA_BARRA[b.d] })),
  ];
  sec.barras = todas;
  if (sec.propiedades) {
    const As = todas.reduce((acc, b) => acc + (AREA_BARRA[b.d] ?? 0), 0);
    sec.propiedades.As = Math.round(As * 100) / 100;
    sec.propiedades.rho = sec.propiedades.Ag > 0 ? Math.round((As / sec.propiedades.Ag) * 1e5) / 1e5 : 0;
  }
}

/** Lleva las barras verticales de malla del paño p de la fila a rAntes de la cara a la fila a rDespues (cm), sin
 *  regenerar el resto: así no se pierden los diámetros cambiados a mano. Solo mueve las que están en su fila. */
function desplazarMallaVertical(sec: SeccionMuro, p: PanelMuro, rAntes: number, rDespues: number): void {
  if ((p.cortinas ?? 2) < 2 || Math.abs(rAntes - rDespues) < 1e-6) return;
  const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1;
  const ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L, nx = -uy, ny = ux;
  const s0 = -extensionPanel(sec.paneles, p, p.x1, p.y1), s1 = L + extensionPanel(sec.paneles, p, p.x2, p.y2);
  const fila = p.t / 2 - rAntes;
  sec.barras.forEach((b) => {
    if (b.zona !== "malla") return;
    const s = (b.x - p.x1) * ux + (b.y - p.y1) * uy, o = (b.x - p.x1) * nx + (b.y - p.y1) * ny;
    if (s < s0 - 0.5 || s > s1 + 0.5 || Math.abs(Math.abs(o) - fila) > 0.6) return;
    const d = Math.sign(o) * (rAntes - rDespues);
    b.x = Math.round((b.x + nx * d) * 1000) / 1000;
    b.y = Math.round((b.y + ny * d) * 1000) / 1000;
  });
}

const avisoRetiradas = (n: number): string => `Se retiraron ${n} estribo(s) o grapa(s) porque ya no existe una barra donde se apoyaban.`;

/** Retira los estribos y grapas dibujados a mano cuyas barras ya no existen; devuelve cuántos retiró. */
export function podarExtras(sec: SeccionMuro): number {
  let retiradas = 0;
  for (const z of sec.zonas) {
    if (!z.extras?.length) continue;
    const hay = (q: [number, number]) => sec.barras.some((b) => b.zona === z.id && Math.hypot(b.x - q[0], b.y - q[1]) < 2);
    const antes = z.extras.length;
    z.extras = z.extras.filter((e) => hay(e.a) && hay(e.b));
    retiradas += antes - z.extras.length;
  }
  return retiradas;
}

interface EstadoMuro {
  muroActivo: string | null;
  secciones: Record<string, SeccionMuro>;
  cargas: Record<string, CargaMuro[]>;
  fuenteCargas: Record<string, "demo" | "modelo" | "etabs" | "manual">;
  opciones: Record<string, OpcionesMuro>;
  resultados: Record<string, ResultadoMuro>;
  pendiente: Record<string, boolean>;
  errores: Record<string, string>;
  historial: Record<string, SeccionMuro[]>;
  /** Rehacer: secciones deshechas y la sección que dejó el último deshacer (si se editó después, ya no se rehace). */
  futuro: Record<string, { pila: SeccionMuro[]; tras: SeccionMuro }>;
  materiales: MaterialesMuro;
  armado: OpcionesArmadoMuro;
  mc: { P: number; theta: number; n?: number } | null;
  /** Pisos de una placa que comparten armado: id de cada piso → id del piso patrón (el patrón se incluye). Como los pisos
   *  típicos de columnas: el patrón se verifica con las fuerzas de todos y su sección es la de todos. */
  grupoDe: Record<string, string>;
  /** Subsecciones de cada placa compuesta (un alma y sus alas efectivas cada una), con sus cargas; las del patrón valen
   *  para su grupo. Son análisis aparte: la sección completa se diseña siempre entera. Leer con `subseccionesDe`. */
  subsecciones: Record<string, SubseccionDiseno[]>;
  /** Subsección cuyo análisis se muestra en las pestañas de resultados y cargas (null: la sección completa). */
  subActiva: string | null;
  /** Resultado de cada subsección calculada: clave `claveSub(patrón, id)`. Se borra al cambiarla. */
  resultadosSub: Record<string, ResultadoMuro>;
  pestana: PestanaMuro;
  herramienta: HerramientaMuro;
  modoLienzo: ModoLienzoMuro;
  filtroFranja: FiltroFranjaMuro;
  /** Subsección de diseño a cortante que se resalta en el modo CORTE: todas, la del eje 2 (V2) o la del eje 3 (V3). */
  subseccion: SubseccionMuro;
  tipoFranja: "c" | "lconf";
  dBarraNueva: string;
  barraSel: number[];
  zonaSel: string | null;
  panelSel: string | null;
  verificarZona: boolean;
  ocupado: boolean;
  mensaje: string | null;

  seleccionar: (id: string) => Promise<void>;
  /** Vacía todo lo del modelo (secciones, cargas, opciones, resultados, grupos, subsecciones, deshacer). */
  reiniciar: () => void;
  /** Espesor (cm) de los paños que se dibujan. */
  espesorNuevo: number;
  setEspesorNuevo: (t: number) => void;
  /** Sección nueva dibujada en la app (un paño de partida de 2.00 m) y la deja activa; devuelve su id. */
  nuevaSeccion: () => Promise<string>;
  /** Agrega una sección dibujada completa (de un archivo o de los ejemplos): arma su contorno y la deja en la lista;
   *  `activar`: la abre. Devuelve su id. */
  agregarSeccionDibujada: (sec: SeccionMuro, cargas?: CargaMuro[], opciones?: Partial<OpcionesMuro>, activar?: boolean) => Promise<string>;
  /** Agrega un paño a la sección activa: rearma el contorno (unión) y el armado de bordes y malla. */
  agregarPanel: (p: PanoNuevo) => Promise<[number, number]>;
  /** Quita un paño y sus zonas de borde de la sección activa. */
  quitarPanel: (idPanel: string) => Promise<void>;
  /** Cambia el espesor de un paño (rearma el contorno). */
  espesorPanel: (idPanel: string, t: number) => Promise<void>;
  calcular: () => Promise<void>;
  /** Diseña los pisos de una placa que aún no tienen resultado (sección con armado automático y las cargas de la fuente de
   *  la placa activa), sin cambiar la placa activa. Para la elevación de la altura total. Devuelve un resumen. */
  disenarPisos: (ids: string[]) => Promise<string>;
  /** Arma y diseña todas las placas del modelo con sus cargas (las que aún no tienen sección): para el plano y el 3D. */
  disenarTodas: () => Promise<string>;
  /** Pisos (ids) que comparten el armado de la placa activa, que pasa a ser su patrón; solo ella: armado propio. Copia la
   *  sección del patrón a los demás y la verifica con las fuerzas de todos. Devuelve un resumen. */
  agruparPisos: (ids: string[]) => Promise<string>;
  /** Pisos que comparten el armado de `id` (él incluido); [id] si tiene armado propio. */
  pisosDelGrupo: (id: string) => string[];
  /** Subsecciones de la placa activa (y de su grupo); borra los resultados de las que cambian. */
  setSubsecciones: (lista: SubseccionDiseno[]) => void;
  setSubActiva: (id: string | null) => void;
  setPestana: (p: PestanaMuro) => void;
  setHerramienta: (h: HerramientaMuro) => void;
  setModoLienzo: (m: ModoLienzoMuro) => void;
  setFiltroFranja: (f: FiltroFranjaMuro) => void;
  setSubseccion: (s: SubseccionMuro) => void;
  setTipoFranja: (t: "c" | "lconf") => void;
  setDBarraNueva: (d: string) => void;
  seleccionarBarras: (ids: number[]) => void;
  seleccionarZona: (id: string | null, verificar?: boolean) => void;
  seleccionarPanel: (id: string | null) => void;
  setVerificarZona: (v: boolean) => void;
  editarZona: (idZona: string, cambios: Partial<ZonaBordeMuro>, regenerar?: boolean) => void;
  eliminarZona: (idZona: string) => void;
  agregarZonaEnPanel: (idPanel: string, extremo: 0 | 1) => void;
  /** Elemento de borde intermedio centrado en la abscisa `s` (cm sobre el eje del paño, desde su inicio). */
  /** `anchoNudo`: en una T, el espesor del paño que llega; el borde lo abarca y sigue un largo normal a cada lado. */
  agregarZonaIntermedia: (idPanel: string, s: number, anchoNudo?: number) => void;
  agregarPieza: (idZona: string, extra: Omit<ExtraZonaMuro, "nombre">) => void;
  quitarPieza: (idZona: string, nombre: string) => void;
  restaurarGrapas: (idZona: string) => void;
  editarPanelMalla: (idPanel: string, cambios: Partial<PanelMuro>, regenerar?: boolean) => void;
  /** Acero horizontal del alma por dentro o por fuera de la vertical: en un paño o (sin idPanel) en todos y en el armado
   *  automático. Solo corre la malla vertical lo que cambia su recubrimiento. */
  setArmadoHorizontal: (armado: ArmadoHorizontalMuro, idPanel?: string) => void;
  rotarEjesAnalisis: (angulo: number) => Promise<void>;
  cambiarDiametro: (ids: number[], d: string) => void;
  quitarBarras: (ids: number[]) => void;
  agregarBarra: (x: number, y: number) => void;
  moverBarra: (id: number, x: number, y: number) => void;
  deshacer: () => void;
  rehacer: () => void;
  /** Vuelve a la sección con que se abrió el muro (deshace todas las ediciones; se puede deshacer). */
  restablecer: () => void;
  armadoAutomatico: (op?: Partial<OpcionesArmadoMuro>) => Promise<void>;
  setMateriales: (m: Partial<MaterialesMuro>) => void;
  setOpciones: (o: Partial<OpcionesMuro>) => void;
  setCargas: (c: CargaMuro[]) => void;
  leerEtabs: () => Promise<void>;
  curvaMC: (P: number, theta: number, n?: number) => Promise<CurvaMC | null>;
  enviarSap: () => Promise<string>;
}

const clonar = (s: SeccionMuro): SeccionMuro => JSON.parse(JSON.stringify(s)) as SeccionMuro;

export const useMuroStore = create<EstadoMuro>((set, get) => {
  /** Pisos que comparten el armado de `id` (él incluido); [id] si tiene armado propio. */
  const grupo = (id: string): string[] => {
    const g = get().grupoDe, p = g[id];
    return p ? Object.keys(g).filter((x) => g[x] === p) : [id];
  };
  const patronDe = (id: string) => get().grupoDe[id] ?? id;
  /** La sección `sec` para `id` y una copia para cada piso que comparte su armado. */
  const enGrupo = (id: string, sec: SeccionMuro): Record<string, SeccionMuro> =>
    Object.fromEntries(grupo(id).map((x) => [x, x === id ? sec : clonar(sec)]));
  const marcar = (ids: string[], v: boolean) => Object.fromEntries(ids.map((x) => [x, v]));

  /** Sección con armado automático y cargas de un piso que aún no está en la sesión (ETABS si su patrón las usa). */
  /** Opciones con que se diseña: las del muro más el sismo del proyecto (R de cada dirección e irregularidad, de
   *  Parámetros de diseño). La malla horizontal es la de cada paño: no se manda la anulación global. */
  /** Materiales de la placa: su f'c (del material de ETABS o escrito) y el fy del proyecto. */
  const materialesDe = (id: string | null | undefined): MaterialesMuro => {
    const s = get(), op = id ? s.opciones[patronDe(id)] ?? s.opciones[id] : undefined;
    const fc = op?.fc ?? (id ? s.opciones[id]?.fc : null), Ec = op?.Ec ?? (id ? s.opciones[id]?.Ec : null);
    return { ...s.materiales, ...(fc ? { fc } : {}), ...(Ec ? { Ec } : {}) };
  };

  const opcionesDiseno = async (id: string): Promise<OpcionesMuro> => {
    const { useBeamStore } = await import("./useBeamStore");
    const { rDireccion } = await import("../lib/sistemaProyecto");
    const c = useBeamStore.getState().config;
    return { ...(get().opciones[id] ?? OPCIONES_INICIALES), d_horizontal: null, s_horizontal: null,
             R_x: rDireccion(c, "X"), R_y: rDireccion(c, "Y"), irregular: c.irregular === true };
  };

  /** Armado de partida que cumple flexocompresión con las cargas (motor: proponer_muro); lo demás lo diseña el usuario.
   *  Sin cargas o si el motor no puede, queda la sección como vino. */
  const propuesta = async (id: string, sec: SeccionMuro, cargas: CargaMuro[]): Promise<SeccionMuro> => {
    if (!cargas.length) return sec;
    try {
      return (await backend.muroProponer(sec, materialesDe(id), cargas, get().armado)).seccion;
    } catch {
      return sec;
    }
  };

  /** Modelo abierto: lo que termine de calcularse para el anterior no se guarda en este. */
  let modelo = 0;
  const OTRO_MODELO = "Se abrió otro modelo: el diseño anterior se interrumpió.";
  const siSigue = (m: number): void => { if (m !== modelo) throw new Error(OTRO_MODELO); };

  /** Secciones nuevas como vinieron del modelo: al diseñarlas se propone su armado de partida (si nadie las cambió antes). */
  const sinProponer = new Map<string, SeccionMuro>();

  const cargarPiso = async (id: string, etabs: boolean): Promise<void> => {
    const m = modelo;
    const r = await backend.muroSeccion(id, get().armado, null, materialesDe(id));
    // Las del modelo importado (fuerzas por caso del pier, combinadas con la E.060); sin ellas, las de ejemplo
    const delModelo = r.cargas_modelo ?? [];
    let sec = r.seccion, cargas = delModelo.length ? delModelo : r.cargas_demo, fuente: "demo" | "modelo" | "etabs" = delModelo.length ? "modelo" : "demo";
    if (etabs) {
      const c = await backend.muroCargasEtabs(id);
      if (c.cargas.length) {
        cargas = c.cargas; fuente = "etabs";
        if (c.angulo != null && Math.abs(c.angulo - sec.angulo) > 0.5) sec = (await backend.muroSeccion(id, get().armado, c.angulo, materialesDe(id))).seccion;
      }
    }
    siSigue(m);
    set((s) => ({
      cargas: { ...s.cargas, [id]: cargas }, fuenteCargas: { ...s.fuenteCargas, [id]: fuente },
      // El desplazamiento del tope (δu) sale del modelo: se actualiza aunque el muro ya tenga opciones guardadas
      opciones: { ...s.opciones, [id]: { ...(s.opciones[id] ?? { ...OPCIONES_INICIALES, hm: r.hm, hu: r.hu ?? null }),
                                         desp_x: r.desplazamiento?.x ?? null, desp_y: r.desplazamiento?.y ?? null,
                                         z_base: r.z_base ?? 0, h_dos_pisos: r.h_dos_pisos ?? null, nivel_base: r.nivel_base ?? null,
                                         continuo_desde_base: r.continuo_desde_base ?? true,
                                         vigas_perpendiculares: r.vigas_perpendiculares ?? [],
                                         fc: r.fc ?? s.opciones[id]?.fc ?? null, Ec: r.Ec ?? s.opciones[id]?.Ec ?? null } },   // el material es el del modelo de ETABS
    }));
    if (!get().secciones[id]) {
      sinProponer.set(id, sec);
      set((s) => ({ secciones: { ...s.secciones, [id]: sec } }));
    }
  };

  /**
   * Diseña el piso `id`. Si comparte armado, diseña su patrón con las fuerzas de todos los pisos del grupo (cada carga con
   * su piso en la ubicación) y el resultado vale para todos: así el P-M del patrón engloba los pares y ternas de todas
   * sus alturas. Lanza el error del motor.
   */
  /** Cargas con que se diseña `id`: las suyas o, si comparte armado, las de todos los pisos del grupo («T2 · Bottom»). */
  const cargasDiseno = (id: string): CargaMuro[] => {
    const ids = grupo(id), s = get();
    // Cada carga con la altura de su piso sobre la base del muro (altura crítica de la amplificación, 21.9.5.3)
    const z = (x: string) => s.opciones[x]?.z_base ?? 0;
    return ids.length > 1
      ? ids.flatMap((x) => (s.cargas[x] ?? []).map((c) => ({ ...c, z_base: z(x), ubicacion: `${nivelDeId(x)}${SEP_PISO}${c.ubicacion ?? "Bottom"}` })))
      : (s.cargas[id] ?? []).map((c) => ({ ...c, z_base: z(id) }));
  };

  /** Subsección que se está mirando en `id` (la de las pestañas de resultados), si hay. */
  const subDe = (id: string): SubseccionDiseno | undefined => {
    const s = get();
    return s.subActiva ? subseccionesDe(s.subsecciones[patronDe(id)]).find((q) => q.id === s.subActiva) : undefined;
  };
  /** Sección de una subsección de `id`, en sus ejes locales (el 2 a lo largo de su alma). */
  const seccionSub = (id: string, sub: SubseccionDiseno): SeccionMuro | undefined => {
    const s = get(), patron = patronDe(id), sec = s.secciones[patron] ?? s.secciones[id];
    return sec && seccionDeSubseccion(sec, sub, (s.opciones[patron]?.hm ?? OPCIONES_INICIALES.hm) * 100, true);
  };
  /** Sección que se analiza en `id`: la completa o la subsección que se está mirando. Es la del M-φ y la que se envía a
   *  SAP2000, para que coincidan. */
  const seccionAnalisis = (id: string): SeccionMuro | undefined => {
    const sub = subDe(id);
    return sub ? seccionSub(id, sub) : get().secciones[patronDe(id)] ?? get().secciones[id];
  };
  /** Diseña las subsecciones de `id` que tienen cargas (análisis aparte: no toca la sección completa). */
  const disenarSubs = async (id: string, mc?: { P: number; theta: number; n?: number }): Promise<void> => {
    const s = get(), patron = patronDe(id), m = modelo;
    for (const sub of subseccionesDe(s.subsecciones[patron])) {
      const sec = seccionSub(id, sub);
      if (!sec || !sub.cargas.length) continue;
      const r = await backend.disenarMuro(sec, materialesDe(patron), sub.cargas, await opcionesDiseno(patron),
        sub.id === s.subActiva ? mc : undefined);
      siSigue(m);
      set((st) => ({ resultadosSub: { ...st.resultadosSub, [claveSub(patron, sub.id)]: r } }));
    }
  };

  const disenarId = async (id: string, mc?: { P: number; theta: number; n?: number }): Promise<ResultadoMuro> => {
    const ids = grupo(id), patron = patronDe(id), m = modelo;
    const etabs = get().fuenteCargas[patron] === "etabs";
    // Las cargas de ejemplo de proyectos anteriores se reemplazan por las del modelo, si el pier las trae
    for (const x of ids) if (!get().secciones[x] || !get().cargas[x] || get().fuenteCargas[x] === "demo") await cargarPiso(x, etabs);
    // Proyectos guardados antes de 21.9.3.5: solo las vigas perpendiculares del modelo, sin tocar cargas ni armado
    for (const x of ids) {
      if (esDibujada(x) || !get().opciones[x] || get().opciones[x].vigas_perpendiculares !== undefined) continue;
      const vp = await backend.muroSeccion(x, get().armado, null, materialesDe(x)).then((r) => r.vigas_perpendiculares ?? []).catch(() => []);
      siSigue(m);
      set((st) => ({ opciones: { ...st.opciones, [x]: { ...st.opciones[x], vigas_perpendiculares: vp } } }));
    }
    // Sección nueva: un solo armado de partida, con las cargas de todos los pisos que lo comparten
    const nueva = sinProponer.get(patron);
    if (nueva && get().secciones[patron] === nueva) {
      const prop = await propuesta(patron, nueva, cargasDiseno(id));
      siSigue(m);
      set((st) => ({ secciones: { ...st.secciones, [patron]: prop } }));
    }
    ids.forEach((x) => sinProponer.delete(x));
    const s = get();
    const sec = s.secciones[patron];
    const secDiseno = sec;      // siempre la sección completa: las subsecciones son análisis aparte
    // Los pisos del grupo llevan la sección del patrón
    if (ids.length > 1) set((st) => ({ secciones: { ...st.secciones, ...Object.fromEntries(ids.filter((x) => x !== patron).map((x) => [x, clonar(sec)])) } }));
    const cargas = cargasDiseno(id);
    // Piso alto: el χ de cada combinación y la altura crítica son los de la base del muro (diseñada primero si falta)
    const op = await opcionesDiseno(patron);
    const base = op.nivel_base ? `${op.nivel_base}|${id.split("|").slice(1).join("|")}` : null;
    const alto = ids.some((x) => (get().opciones[x]?.z_base ?? 0) > 0);
    if (base && alto && !ids.includes(base)) {
      const rb = get().resultados[base] && !get().pendiente[base] ? get().resultados[base] : await disenarId(base).catch(() => undefined);
      if (rb) {
        op.chi_base = Object.fromEntries(Object.entries(rb.corte).map(([e, c]) => [e, c.chi ?? {}]));
        op.h_critica = Object.fromEntries(Object.entries(rb.corte).map(([e, c]) => [e, c.h_critica ?? 0]));
      }
    }
    const r = await backend.disenarMuro(secDiseno, materialesDe(patron), cargas, op, mc);
    siSigue(m);
    set((st) => ({
      resultados: { ...st.resultados, ...Object.fromEntries(ids.map((x) => [x, r])) }, pendiente: { ...st.pendiente, ...marcar(ids, false) },
      errores: { ...st.errores, ...Object.fromEntries(ids.map((x) => [x, ""])) },
    }));
    return r;
  };

  /** Contorno de la sección (unión de sus paños) recentrado en su centroide: con el motor; sin él, los rectángulos. */
  const rehacerGeometria = async (sec: SeccionMuro): Promise<SeccionMuro> => {
    if (modoBackend() === "electron") {
      const r = await backend.muroGeometria(sec);
      regenerarArmadoSeccion(r.seccion);
      return r.seccion;
    }
    sec.poligonos = rectangulosSubseccion(sec.paneles);
    regenerarArmadoSeccion(sec);
    return sec;
  };
  /** Cambia la geometría (paños) de la sección activa y rearma contorno, zonas y malla; con historial y pendiente. */
  /** Devuelve cuánto se corrió la sección al recentrarla (cm), para seguir dibujando desde el mismo punto. */
  const editarGeometria = async (f: (s: SeccionMuro) => void): Promise<[number, number]> => {
    const id = get().muroActivo;
    const sec = id ? get().secciones[id] : undefined;
    if (!id || !sec) return [0, 0];
    const nueva = clonar(sec);
    f(nueva);
    if (!nueva.paneles.length) { set({ mensaje: "La sección necesita al menos un paño." }); return [0, 0]; }
    const ref = nueva.paneles[0], antes = [ref.x1, ref.y1], m = modelo;
    set({ ocupado: true });
    try {
      const lista = await rehacerGeometria(nueva);
      siSigue(m);
      const retiradas = podarExtras(lista);
      lista.barras.forEach((b, i) => { b.id = i + 1; b.area = AREA_BARRA[b.d]; });
      set((s) => ({
        ...(retiradas ? { mensaje: avisoRetiradas(retiradas) } : {}),
        secciones: { ...s.secciones, ...enGrupo(id, lista) }, pendiente: { ...s.pendiente, ...marcar(grupo(id), true) },
        historial: { ...s.historial, [id]: [...(s.historial[id] ?? []), sec].slice(-50) }, ocupado: false,
      }));
      const despues = lista.paneles.find((q) => q.id === ref.id);
      return despues ? [despues.x1 - antes[0], despues.y1 - antes[1]] : [0, 0];
    } catch (e) {
      if (m !== modelo) return [0, 0];
      set({ ocupado: false, mensaje: e instanceof Error ? e.message : String(e) });
      return [0, 0];
    }
  };

  /** Cambia la sección activa guardando la anterior en el historial; deja el diseño como pendiente. */
  const editar = (f: (s: SeccionMuro) => void) => {
    const id = get().muroActivo;
    const sec = id ? get().secciones[id] : undefined;
    if (!id || !sec) return;
    const nueva = clonar(sec);
    f(nueva);
    // Una pieza dibujada a mano se retira sola si desaparece la barra donde se apoyaba
    const retiradas = podarExtras(nueva);
    if (retiradas) set({ mensaje: avisoRetiradas(retiradas) });
    nueva.barras.forEach((b, i) => { b.id = i + 1; b.area = AREA_BARRA[b.d]; });
    if (nueva.propiedades) {
      const As = nueva.barras.reduce((acc, b) => acc + (AREA_BARRA[b.d] ?? 0), 0);
      nueva.propiedades.As = Math.round(As * 100) / 100;
      nueva.propiedades.rho = nueva.propiedades.Ag > 0 ? Math.round((As / nueva.propiedades.Ag) * 1e5) / 1e5 : 0;
    }
    // Los pisos que comparten el armado reciben la misma sección
    set((s) => ({
      secciones: { ...s.secciones, ...enGrupo(id, nueva) }, pendiente: { ...s.pendiente, ...marcar(grupo(id), true) },
      historial: { ...s.historial, [id]: [...(s.historial[id] ?? []), sec].slice(-50) },
    }));
  };

  // Lo propio de un modelo: al importar otro o abrir un proyecto se vacía (los ids «nivel|pier» se repiten entre modelos)
  const DEL_MODELO = {
    muroActivo: null, secciones: {}, cargas: {}, fuenteCargas: {}, opciones: {}, resultados: {}, pendiente: {}, errores: {},
    historial: {}, futuro: {}, materiales: { fc: 210, fy: 4200 }, armado: ARMADO_INICIAL, mc: null, grupoDe: {}, subsecciones: {},
    subActiva: null, resultadosSub: {}, barraSel: [], zonaSel: null, panelSel: null, verificarZona: false, mensaje: null,
  } satisfies Partial<EstadoMuro>;

  return {
    ...DEL_MODELO, pestana: "pm",
    reiniciar: () => { modelo++; sinProponer.clear(); set({ ...DEL_MODELO, ocupado: false }); },
    herramienta: "seleccion", modoLienzo: "conf",
    filtroFranja: "todos", subseccion: "todas", tipoFranja: "c", dBarraNueva: '5/8"', barraSel: [], zonaSel: null, panelSel: null,
    verificarZona: false, ocupado: false, mensaje: null,

    espesorNuevo: 25,
    setEspesorNuevo: (espesorNuevo) => set({ espesorNuevo: Math.max(5, espesorNuevo) }),

    nuevaSeccion: async () => {
      const usados = new Set(Object.keys(get().secciones));
      let n = 1;
      while (usados.has(`${NIVEL_DIBUJO}|S${n}`)) n++;
      const id = `${NIVEL_DIBUJO}|S${n}`;
      // Una sección nueva empieza vacía: el usuario dibuja sus paños desde cero
      const sec: SeccionMuro = { nombre: `S${n}`, angulo: 0, origen: [0, 0], poligonos: [], zonas: [], barras: [], paneles: [] };
      set((s) => ({
        muroActivo: id, secciones: { ...s.secciones, [id]: sec }, cargas: { ...s.cargas, [id]: [] }, fuenteCargas: { ...s.fuenteCargas, [id]: "manual" },
        opciones: { ...s.opciones, [id]: { ...OPCIONES_INICIALES } }, pendiente: { ...s.pendiente, [id]: true }, errores: { ...s.errores, [id]: "" },
        ocupado: false, herramienta: "linea", modoLienzo: "conf", barraSel: [], zonaSel: null, panelSel: null, mc: null,
        mensaje: `Sección ${sec.nombre}: dibuje sus paños con líneas o rectángulos.`,
      }));
      return id;
    },

    agregarSeccionDibujada: async (secIn, cargas = [], opciones = {}, activar = true) => {
      const base = (secIn.nombre || "S").replace(/[|]/g, "-");
      const usados = new Set(Object.keys(get().secciones));
      let id = `${NIVEL_DIBUJO}|${base}`;
      for (let k = 2; usados.has(id); k++) id = `${NIVEL_DIBUJO}|${base}-${k}`;
      const sec = await rehacerGeometria({ ...clonar(secIn), nombre: id.slice(NIVEL_DIBUJO.length + 1) });
      sec.barras.forEach((b, i) => { b.id = i + 1; b.area = AREA_BARRA[b.d]; });
      set((s) => ({
        secciones: { ...s.secciones, [id]: sec }, cargas: { ...s.cargas, [id]: cargas }, fuenteCargas: { ...s.fuenteCargas, [id]: "manual" },
        opciones: { ...s.opciones, [id]: { ...OPCIONES_INICIALES, ...opciones } }, pendiente: { ...s.pendiente, [id]: true },
        errores: { ...s.errores, [id]: "" },
        ...(activar ? { muroActivo: id, barraSel: [], zonaSel: null, panelSel: null, mc: null, herramienta: "seleccion" as HerramientaMuro } : {}),
      }));
      return id;
    },

    agregarPanel: async (q0) => {
      if (Math.hypot(q0.x2 - q0.x1, q0.y2 - q0.y1) < 5) return [0, 0];
      const id = get().muroActivo;
      const sec = id ? get().secciones[id] : undefined;
      const norm = normalizarPano(q0, sec?.paneles ?? []);
      if (norm.tipo === "dentro") { set({ mensaje: `El paño cae dentro de ${norm.id}: no cambia la sección.` }); return [0, 0]; }
      if (norm.tipo === "fundir") {
        // Colineal con otro del mismo espesor que lo toca o se monta: un solo paño más largo
        return editarGeometria((s) => {
          const p = s.paneles.find((x) => x.id === norm.id);
          if (p) Object.assign(p, norm.eje);
        });
      }
      const q = norm.pano;
      return editarGeometria((s) => {
        const usados = new Set(s.paneles.map((p) => p.id));
        let n = s.paneles.length + 1;
        while (usados.has(`P${n}`)) n++;
        const base = s.paneles[s.paneles.length - 1];
        s.paneles.push({
          id: `P${n}`, x1: q.x1, y1: q.y1, x2: q.x2, y2: q.y2, t: q.t,
          d_malla_v: base?.d_malla_v ?? '3/8"', s_malla_v: base?.s_malla_v ?? 20, d_malla_h: base?.d_malla_h ?? '3/8"', s_malla_h: base?.s_malla_h ?? 20,
          cortinas: base?.cortinas ?? 2, eje_corte: "auto", armado_h: base?.armado_h ?? "exterior",
        });
      });
    },
    quitarPanel: async (idPanel) => {
      await editarGeometria((s) => {
        s.paneles = s.paneles.filter((p) => p.id !== idPanel);
        const zonas = new Set(s.zonas.filter((z) => z.panel === idPanel).map((z) => z.id));
        s.zonas = s.zonas.filter((z) => !zonas.has(z.id));
        s.barras = s.barras.filter((b) => !zonas.has(b.zona));
      });
      set({ panelSel: null });
    },
    espesorPanel: async (idPanel, t) => {
      await editarGeometria((s) => {
        const p = s.paneles.find((q) => q.id === idPanel);
        if (p) p.t = Math.max(5, t);
        s.zonas.filter((z) => z.panel === idPanel).forEach((z) => { z.espesor = Math.max(5, t); });
      });
    },

    seleccionar: async (id) => {
      set({ muroActivo: id, barraSel: [], zonaSel: null, panelSel: null, verificarZona: false, mc: null, subActiva: null });
      if (modoBackend() !== "electron") {
        set((s) => ({ errores: { ...s.errores, [id]: "El diseño de placas requiere la app de escritorio (motor Python)." } }));
        return;
      }
      if (get().secciones[id]) {
        if (!get().resultados[id]) await get().calcular();
        return;
      }
      const m = modelo;
      set({ ocupado: true });
      try {
        // Como «Diseñar todas»: las cargas del modelo (las del pier que el usuario definió en ETABS) y, solo si no las
        // trae, las de ejemplo; el armado inicial se propone con esas cargas
        await cargarPiso(id, false);
        set((s) => ({ errores: { ...s.errores, [id]: "" } }));
      } catch (e) {
        if (m !== modelo) return;
        set((s) => ({ ocupado: false, errores: { ...s.errores, [id]: e instanceof Error ? e.message : String(e) } }));
        return;
      }
      set({ ocupado: false });
      await get().calcular();
    },

    disenarPisos: async (ids) => {
      if (modoBackend() !== "electron") return "El diseño de placas requiere la app de escritorio (motor Python).";
      let hechos = 0;
      const fallas: string[] = [], m = modelo;
      set({ ocupado: true });
      for (const id of ids) {
        if (get().resultados[id] && !get().pendiente[id]) continue;      // también los que ya diseñó su patrón
        try {
          await disenarId(id);
          hechos++;
        } catch (e) {
          if (m !== modelo) return "";
          const msg = e instanceof Error ? e.message : String(e);
          fallas.push(`${id.replace("|", " ")}: ${msg}`);
          set((s) => ({ errores: { ...s.errores, [id]: msg } }));
        }
      }
      set({ ocupado: false });
      return fallas.length ? `${hechos} diseño(s) hechos; sin diseñar: ${fallas.join("; ")}` : hechos ? `${hechos} diseño(s) hechos.` : "Todos los pisos ya estaban diseñados.";
    },

    disenarTodas: async () => {
      if (modoBackend() !== "electron") return "El diseño de placas requiere la app de escritorio (motor Python).";
      const m = modelo, lista = await backend.murosLista();
      if (m !== modelo) return "";
      set({ ocupado: true });
      try {
        for (const p of lista) if (!get().secciones[p.id]) await cargarPiso(p.id, get().fuenteCargas[p.id] === "etabs");
      } catch (e) {
        if (m !== modelo) return "";
        throw e;
      } finally {
        if (m === modelo) set({ ocupado: false });
      }
      return get().disenarPisos(lista.map((p) => p.id));
    },

    pisosDelGrupo: (id) => grupo(id),

    setSubsecciones: (lista) => set((s) => {
      const id = s.muroActivo;
      if (!id) return {};
      const patron = patronDe(id), antes = subseccionesDe(s.subsecciones[patron]);
      // Solo pierden su resultado las que cambiaron (o ya no están)
      const resultadosSub = { ...s.resultadosSub };
      antes.forEach((a) => { if (JSON.stringify(lista.find((q) => q.id === a.id)) !== JSON.stringify(a)) delete resultadosSub[claveSub(patron, a.id)]; });
      return {
        subsecciones: { ...s.subsecciones, ...Object.fromEntries(grupo(id).map((x) => [x, lista])) }, resultadosSub,
        subActiva: lista.some((q) => q.id === s.subActiva) ? s.subActiva : null,
      };
    }),
    setSubActiva: (subActiva) => set({ subActiva, mc: null }),

    agruparPisos: async (marcados) => {
      const A = get().muroActivo;
      if (!A || !get().secciones[A]) return "";
      const lista = [...new Set([A, ...marcados])];
      // Se deshacen los grupos de la placa activa y de los pisos marcados; los que quedan fuera llevan armado propio
      const g = { ...get().grupoDe };
      const afectados = new Set([patronDe(A), ...lista.map(patronDe), ...lista]);
      const antes = Object.keys(g).filter((x) => afectados.has(g[x]) || lista.includes(x));
      antes.forEach((x) => { delete g[x]; });
      if (lista.length > 1) lista.forEach((x) => { g[x] = A; });
      const sueltos = antes.filter((x) => !lista.includes(x));
      set((s) => {
        const resultados = { ...s.resultados };
        sueltos.forEach((x) => { delete resultados[x]; });
        return { grupoDe: g, resultados, pendiente: { ...s.pendiente, ...marcar([...sueltos, ...lista], true) } };
      });
      if (modoBackend() !== "electron") return "Pisos agrupados: el diseño requiere la app de escritorio (motor Python).";
      const m = modelo;
      set({ ocupado: true });
      try {
        const r = await disenarId(A, get().mc ?? undefined);
        set((s) => ({ ocupado: false, mc: { P: r.momento_curvatura.P, theta: r.momento_curvatura.theta, n: s.mc?.n } }));
        const nv = (ids: string[]) => ids.map(nivelDeId).join(", ");
        return lista.length > 1
          ? `${nv(lista)}: mismo armado que ${nivelDeId(A)} (patrón), verificado con las fuerzas de los ${lista.length} pisos · D/C ${r.resumen.dc_flexion.toFixed(2)}.`
          : `${nivelDeId(A)}: armado propio.${sueltos.length ? ` ${nv(sueltos)} también quedan con armado propio (sin recalcular).` : ""}`;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (m !== modelo) return "";
        set((s) => ({ ocupado: false, errores: { ...s.errores, [A]: msg } }));
        return msg;
      }
    },

    calcular: async () => {
      const { muroActivo: id, secciones, mc } = get(), m = modelo;
      if (!id || !secciones[id]) return;
      set({ ocupado: true });
      try {
        const enSub = !!get().subActiva;                   // el M-φ pedido es del análisis que se está mirando
        const r = await disenarId(id, enSub ? undefined : mc ?? undefined);
        await disenarSubs(id, enSub ? mc ?? undefined : undefined);
        const rv = enSub ? get().resultadosSub[claveSub(patronDe(id), get().subActiva ?? "")] ?? r : r;
        set((s) => ({ ocupado: false, mc: { P: rv.momento_curvatura.P, theta: rv.momento_curvatura.theta, n: s.mc?.n } }));
      } catch (e) {
        if (m !== modelo) return;
        set((s) => ({ ocupado: false, errores: { ...s.errores, [id]: e instanceof Error ? e.message : String(e) } }));
      }
    },

    setPestana: (pestana) => set({ pestana }),
    setHerramienta: (herramienta) => set({ herramienta, ...(herramienta !== "seleccion" ? { zonaSel: null, panelSel: null } : {}) }),
    setModoLienzo: (modoLienzo) => set({ modoLienzo, verificarZona: modoLienzo === "armado" }),
    setFiltroFranja: (filtroFranja) => set({ filtroFranja }),
    setSubseccion: (subseccion) => set({ subseccion }),
    setTipoFranja: (tipoFranja) => set({ tipoFranja }),
    setDBarraNueva: (dBarraNueva) => set({ dBarraNueva }),
    seleccionarBarras: (barraSel) => set({ barraSel, ...(barraSel.length ? { zonaSel: null, panelSel: null } : {}) }),
    seleccionarZona: (zonaSel, verificar) => set((s) => ({
      zonaSel, panelSel: null, barraSel: [],
      verificarZona: verificar !== undefined ? verificar : s.modoLienzo === "armado" ? true : s.verificarZona,
    })),
    seleccionarPanel: (panelSel) => set({ panelSel, zonaSel: null, barraSel: [] }),
    setVerificarZona: (verificarZona) => set({ verificarZona }),

    editarZona: (idZona, cambios, regenerar = true) => editar((s) => {
      const z = s.zonas.find((q) => q.id === idZona);
      if (!z) return;
      Object.assign(z, cambios);
      if (cambios.d && !cambios.d_esquina && !cambios.d_borde_b && !cambios.d_borde_L) {
        z.d_esquina = cambios.d;
        z.d_borde_b = cambios.d;
        z.d_borde_L = cambios.d;
      }
      if (regenerar) regenerarArmadoSeccion(s);
    }),

    eliminarZona: (idZona) => {
      editar((s) => {
        s.zonas = s.zonas.filter((z) => z.id !== idZona);
        regenerarArmadoSeccion(s);
      });
      set({ zonaSel: null, verificarZona: false });
    },

    agregarZonaEnPanel: (idPanel, extremo) => {
      let nuevoId = "";
      editar((s) => {
        const p = s.paneles.find((q) => q.id === idPanel);
        if (!p) return;
        const existente = s.zonas.find((z) => z.panel === idPanel && z.extremo === extremo && (z.centro === undefined || z.centro === null));
        if (existente) {
          nuevoId = existente.id;
          return;
        }
        nuevoId = idZonaLibre(s.zonas);
        // En un encuentro el largo se mide desde la cara del paño que llega (como el armado automático del motor)
        const lb = Math.max(25, Math.ceil((p.t + 10) / 5) * 5) + profundidadEncuentro(s.paneles, p, extremo);
        s.zonas.push({
          id: nuevoId, panel: p.id, poligono: [], largo: lb, espesor: p.t,
          d: '3/4"', tipo: "extremo", d_esquina: '3/4"', d_borde_b: '3/4"', d_borde_L: '3/4"',
          s_b: 15, s_L: 15, d_estribo: '3/8"', s_estribo: 12.5, rec_libre: 2.5,
          con_barras: true, n_estribos_cerrados: lb <= 60 ? 1 : 2, extremo,
        });
        regenerarArmadoSeccion(s);
      });
      if (nuevoId) set({ zonaSel: nuevoId, panelSel: null, herramienta: "seleccion" });
    },

    agregarZonaIntermedia: (idPanel, sCen, anchoNudo = 0) => {
      let nuevoId = "";
      editar((s) => {
        const p = s.paneles.find((q) => q.id === idPanel);
        if (!p) return;
        const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
        const base = Math.max(25, Math.ceil((p.t + 10) / 5) * 5);
        const lb = anchoNudo ? anchoNudo + 2 * base : base;
        nuevoId = idZonaLibre(s.zonas);
        s.zonas.push({
          id: nuevoId, panel: p.id, poligono: [], largo: lb, espesor: p.t,
          d: '3/4"', tipo: "intermedio", d_esquina: '3/4"', d_borde_b: '3/4"', d_borde_L: '3/4"',
          s_b: 15, s_L: 15, d_estribo: '3/8"', s_estribo: 12.5, rec_libre: 2.5,
          con_barras: true, n_estribos_cerrados: 1, extremo: sCen < L / 2 ? 0 : 1, centro: Math.round(sCen / 5) * 5,
        });
        regenerarArmadoSeccion(s);
      });
      if (nuevoId) set({ zonaSel: nuevoId, panelSel: null, herramienta: "seleccion" });
    },

    agregarPieza: (idZona, extra) => editar((s) => {
      const z = s.zonas.find((q) => q.id === idZona);
      if (!z) return;
      const usados = new Set((z.extras ?? []).map((e) => e.nombre));
      let n = 1;
      while (usados.has(`${z.id}-X${n}`)) n++;
      z.extras = [...(z.extras ?? []), { ...extra, nombre: `${z.id}-X${n}` }];
    }),

    /** Quita un estribo o grapa dibujado a mano, o una grapa de la regla automática (se recuerda su columna de barras). */
    quitarPieza: (idZona, nombre) => editar((s) => {
      const z = s.zonas.find((q) => q.id === idZona);
      if (!z) return;
      if (z.extras?.some((e) => e.nombre === nombre)) { z.extras = z.extras.filter((e) => e.nombre !== nombre); return; }
      const m = new RegExp(`^${z.id}-G(\\d+)$`).exec(nombre);
      if (m) z.grapas_omitidas = [...new Set([...(z.grapas_omitidas ?? []), Number(m[1]) - 1])].sort((a, b) => a - b);
    }),

    restaurarGrapas: (idZona) => editar((s) => {
      const z = s.zonas.find((q) => q.id === idZona);
      if (z) z.grapas_omitidas = [];
    }),

    editarPanelMalla: (idPanel, cambios, regenerar = true) => {
      editar((s) => {
        const p = s.paneles.find((q) => q.id === idPanel);
        if (!p) return;
        const rAntes = recMallaVertical(p);
        Object.assign(p, cambios);
        if (regenerar) regenerarArmadoSeccion(s);
        // Con la horizontal por fuera, su diámetro decide dónde va la vertical
        else desplazarMallaVertical(s, p, rAntes, recMallaVertical(p));
      });
    },

    setArmadoHorizontal: (armado, idPanel) => {
      const id = get().muroActivo;
      const sec = id ? get().secciones[id] : undefined;
      if (!idPanel) set((s) => ({ armado: { ...s.armado, armado_h: armado } }));
      if (!sec || sec.paneles.every((p) => (idPanel && p.id !== idPanel) || (p.armado_h ?? "exterior") === armado)) return;
      editar((s) => s.paneles.forEach((p) => {
        if (idPanel && p.id !== idPanel) return;
        desplazarMallaVertical(s, p, recMallaVertical(p), recMallaVertical(p, armado));
        p.armado_h = armado;
      }));
    },

    rotarEjesAnalisis: async (angulo) => {
      const id = get().muroActivo, m = modelo;
      if (!id) return;
      set({ ocupado: true });
      try {
        const r = await backend.muroSeccion(id, get().armado, angulo, materialesDe(id));
        siSigue(m);
        const previa = get().secciones[id];
        set((s) => ({
          secciones: { ...s.secciones, ...enGrupo(id, r.seccion) }, ocupado: false, barraSel: [], zonaSel: null, panelSel: null,
          historial: previa ? { ...s.historial, [id]: [...(s.historial[id] ?? []), previa] } : s.historial,
        }));
        await get().calcular();
      } catch (e) {
        if (m === modelo) set({ ocupado: false, mensaje: e instanceof Error ? e.message : String(e) });
      }
    },

    cambiarDiametro: (ids, d) => editar((s) => s.barras.forEach((b: BarraMuro) => { if (ids.includes(b.id)) b.d = d; })),
    quitarBarras: (ids) => { editar((s) => { s.barras = s.barras.filter((b) => !ids.includes(b.id)); }); set({ barraSel: [] }); },
    agregarBarra: (x, y) => editar((s) => { s.barras.push({ id: 0, x, y, d: get().dBarraNueva, zona: "libre" }); }),
    moverBarra: (id, x, y) => editar((s) => { const b = s.barras.find((q) => q.id === id); if (b) { b.x = x; b.y = y; } }),
    deshacer: () => {
      const id = get().muroActivo;
      const h = id ? get().historial[id] : undefined;
      if (!id || !h?.length) return;
      set((s) => {
        const actual = s.secciones[id], previa = h[h.length - 1], f = s.futuro[id];
        const pila = f && f.tras === actual ? [...f.pila, actual] : [actual];
        return {
          secciones: { ...s.secciones, ...enGrupo(id, previa) }, historial: { ...s.historial, [id]: h.slice(0, -1) },
          futuro: { ...s.futuro, [id]: { pila, tras: previa } },
          pendiente: { ...s.pendiente, ...marcar(grupo(id), true) }, barraSel: [], zonaSel: null, panelSel: null,
        };
      });
    },
    rehacer: () => {
      const id = get().muroActivo;
      const f = id ? get().futuro[id] : undefined;
      if (!id || !f?.pila.length || get().secciones[id] !== f.tras) return;
      set((s) => {
        const actual = s.secciones[id], sig = f.pila[f.pila.length - 1];
        return {
          secciones: { ...s.secciones, ...enGrupo(id, sig) }, historial: { ...s.historial, [id]: [...(s.historial[id] ?? []), actual].slice(-50) },
          futuro: { ...s.futuro, [id]: { pila: f.pila.slice(0, -1), tras: sig } },
          pendiente: { ...s.pendiente, ...marcar(grupo(id), true) }, barraSel: [], zonaSel: null, panelSel: null,
        };
      });
    },
    restablecer: () => {
      const id = get().muroActivo;
      const h = id ? get().historial[id] : undefined;
      if (!id || !h?.length) return;
      set((s) => ({
        secciones: { ...s.secciones, ...enGrupo(id, h[0]) }, historial: { ...s.historial, [id]: [...h, s.secciones[id]].slice(-50) },
        pendiente: { ...s.pendiente, ...marcar(grupo(id), true) }, barraSel: [], zonaSel: null, panelSel: null,
      }));
    },

    armadoAutomatico: async (op) => {
      const id = get().muroActivo, m = modelo;
      if (!id) return;
      const armado = { ...get().armado, ...(op ?? {}) };
      set({ armado, ocupado: true });
      try {
        // Con cargas: el armado que cumple flexocompresión sobre sus paños. Sin cargas: armado automático
        // de los paños de la sección dibujada o del pier de ETABS
        const previa = get().secciones[id];
        const cargas = cargasDiseno(id);
        const r = previa && cargas.length
          ? await backend.muroProponer(previa, materialesDe(id), cargas, armado)
          : esDibujada(id) && previa
          ? await backend.muroSeccionLibre(previa.paneles.map((p) => ({ id: p.id, x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, t: p.t })), armado, materialesDe(id), previa.nombre)
          : await backend.muroSeccion(id, armado, null, materialesDe(id));
        siSigue(m);
        set((s) => ({
          secciones: { ...s.secciones, ...enGrupo(id, r.seccion) }, ocupado: false, barraSel: [], zonaSel: null, panelSel: null,
          historial: previa ? { ...s.historial, [id]: [...(s.historial[id] ?? []), previa] } : s.historial,
        }));
        await get().calcular();
      } catch (e) {
        if (m === modelo) set({ ocupado: false, mensaje: e instanceof Error ? e.message : String(e) });
      }
    },

    // f'c es de cada placa (su grupo de pisos queda pendiente); fy es del proyecto: todas quedan pendientes
    setMateriales: (m) => set((s) => {
      const id = s.muroActivo, g = id ? grupo(id) : [];
      const opciones = m.fc != null && id ? { ...s.opciones, ...Object.fromEntries(g.map((x) => [x, { ...(s.opciones[x] ?? OPCIONES_INICIALES), fc: m.fc }])) } : s.opciones;
      const materiales = m.fy != null ? { ...s.materiales, fy: m.fy } : s.materiales;
      const pend = m.fy != null ? Object.keys(s.resultados) : g;
      return { opciones, materiales, pendiente: { ...s.pendiente, ...marcar(pend, true) } };
    }),
    // Las opciones del diseño son las del patrón: se cambian en todos los pisos del grupo
    setOpciones: (o) => set((s) => {
      const id = s.muroActivo;
      if (!id) return {};
      const ids = grupo(id);
      return {
        opciones: { ...s.opciones, ...Object.fromEntries(ids.map((x) => [x, { ...(s.opciones[x] ?? OPCIONES_INICIALES), ...o }])) },
        pendiente: { ...s.pendiente, ...marcar(ids, true) },
      };
    }),
    // Las cargas son las de cada piso; si comparte armado, el grupo queda pendiente
    setCargas: (c) => set((s) => {
      const id = s.muroActivo;
      if (!id) return {};
      if (s.subActiva) {                                   // cargas propias de la subsección que se está mirando
        const patron = patronDe(id), lista = subseccionesDe(s.subsecciones[patron]).map((q) => (q.id === s.subActiva ? { ...q, cargas: c } : q));
        const resultadosSub = { ...s.resultadosSub };
        delete resultadosSub[claveSub(patron, s.subActiva)];
        return { subsecciones: { ...s.subsecciones, ...Object.fromEntries(grupo(id).map((x) => [x, lista])) }, resultadosSub };
      }
      return { cargas: { ...s.cargas, [id]: c }, fuenteCargas: { ...s.fuenteCargas, [id]: "manual" }, pendiente: { ...s.pendiente, ...marcar(grupo(id), true) } };
    }),

    leerEtabs: async () => {
      const id = get().muroActivo, m = modelo;
      if (!id) return;
      set({ ocupado: true });
      try {
        const r = await backend.muroCargasEtabs(id);
        siSigue(m);
        if (!r.cargas.length) throw new Error("ETABS no devolvió fuerzas por caso para este pier (¿modelo analizado y pier asignado?).");
        const sec = get().secciones[id];
        const giro = r.angulo != null && sec ? (((r.angulo - sec.angulo) % 360) + 360) % 360 : 0;
        if (sec && r.angulo != null && Math.min(giro, 360 - giro) > 0.5) {
          const nueva = await backend.muroSeccion(id, get().armado, r.angulo, materialesDe(id));
          siSigue(m);
          set((s) => ({ secciones: { ...s.secciones, ...enGrupo(id, nueva.seccion) }, historial: { ...s.historial, [id]: [...(s.historial[id] ?? []), sec] } }));
        }
        // Los demás pisos del grupo también se verifican con sus fuerzas de ETABS
        const otros: Record<string, CargaMuro[]> = {};
        for (const x of grupo(id).filter((q) => q !== id)) {
          const c = await backend.muroCargasEtabs(x);
          siSigue(m);
          if (c.cargas.length) otros[x] = c.cargas;
        }
        const leidos = [id, ...Object.keys(otros)];
        set((s) => ({
          cargas: { ...s.cargas, ...otros, [id]: r.cargas }, fuenteCargas: { ...s.fuenteCargas, ...Object.fromEntries(leidos.map((x) => [x, "etabs" as const])) },
          ocupado: false,
          mensaje: `${r.cargas.length} fuerzas leídas de ETABS${leidos.length > 1 ? ` (y las de ${leidos.length - 1} piso(s) del grupo)` : ""}${r.angulo != null ? ` · eje 2 del pier a ${r.angulo}°` : ""}.`,
        }));
        await get().calcular();
      } catch (e) {
        if (m === modelo) set({ ocupado: false, mensaje: e instanceof Error ? e.message : String(e) });
      }
    },

    curvaMC: async (P, theta, n) => {
      const id = get().muroActivo, materiales = materialesDe(id), m = modelo;
      const sec = id ? seccionAnalisis(id) : undefined;
      if (!id || !sec) return null;
      set({ ocupado: true, mc: { P, theta, n } });
      try {
        const c = await backend.muroCurvaMC(sec, materiales, P, theta, n);
        siSigue(m);
        const sub = subDe(id);
        if (sub) {                                         // la curva de la subsección que se está mirando
          const k = claveSub(patronDe(id), sub.id);
          set((s) => ({ ocupado: false, resultadosSub: s.resultadosSub[k] ? { ...s.resultadosSub, [k]: { ...s.resultadosSub[k], momento_curvatura: c } } : s.resultadosSub }));
          return c;
        }
        set((s) => {
          const r = s.resultados[id];
          return { ocupado: false, resultados: r ? { ...s.resultados, ...Object.fromEntries(grupo(id).map((x) => [x, { ...r, momento_curvatura: c }])) } : s.resultados };
        });
        return c;
      } catch (e) {
        if (m === modelo) set({ ocupado: false, mensaje: e instanceof Error ? e.message : String(e) });
        return null;
      }
    },

    enviarSap: async () => {
      const { muroActivo: id, secciones } = get(), materiales = materialesDe(id);
      const sec = id ? seccionAnalisis(id) : undefined;    // la que se está mirando (la completa o una subsección)
      if (!id || !secciones[id] || !sec) return "Sin sección.";
      set({ ocupado: true });
      try {
        const nombre = (esDibujada(id) ? secciones[id].nombre : id.replace("|", "_")) + (get().subActiva ? `_${get().subActiva}` : "");
        const r = await backend.muroEnviarSap(sec, materiales, nombre);
        set({ ocupado: false });
        return `Sección «${r.seccion}» en SAP2000 (${r.modelo}): ${r.barras} barras${r.fallas ? `, ${r.fallas} no se pudieron crear` : ""}.`;
      } catch (e) {
        set({ ocupado: false });
        return `SAP2000: ${e instanceof Error ? e.message : String(e)}`;
      }
    },
  };
});
