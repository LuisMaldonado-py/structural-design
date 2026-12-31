// Geometría de las secciones de columna dibujadas: formas conocidas, puntos fijos del acero, barras repartidas en las caras y
// barras a mano. Sin interfaz ni motor; en cm, con y hacia arriba.
import { diamBarra, areaBarra } from "../engine/aceros";
import { estriboCerrado, grapa, type PiezaDibujo } from "./piezasTransversales";
import type { ConfiguracionColumnas, ResultadoColumna } from "../types/columnaDTO";
import type {
  BarraLibre, CampoCarga, CargasExtremo, CasoCarga, DatosSeccionColumna, EdicionLibre, FormaColumna, FuerzasCaso, LibreMotor, P2, PiezaColumna, PropuestaAcero, ResultadoLibre, SeccionColumna, SeccionColumnaMotor,
} from "../types/seccionColumnaDTO";

const limpio = (d: string) => d.replace(/^Ø/, "");
export const dbDe = (d: string): number => diamBarra(limpio(d));
export const areaDe = (d: string): number => areaBarra(limpio(d));

const resta = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const punto = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const cruz = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
export const distancia = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

// ---------------------------------------------------------------------------
// Formas conocidas
// ---------------------------------------------------------------------------
/** Una fila de medidas: el panel con su largo y su espesor (dos filas pueden compartir un espesor). */
export interface FilaMedidas { et: string; claves: string[] }
interface DefForma { nombre: string; cab?: string[]; filas: FilaMedidas[]; base: Record<string, number>; contorno: (m: Record<string, number>) => P2[] }

export const FORMAS: Record<Exclude<FormaColumna, "libre">, DefForma> = {
  rect: {
    nombre: "Rectangular", cab: ["b", "h"], filas: [{ et: "Sección", claves: ["b", "h"] }], base: { b: 40, h: 60 },
    contorno: ({ b, h }) => [[0, 0], [b, 0], [b, h], [0, h]],
  },
  circ: { nombre: "Circular", cab: ["D"], filas: [{ et: "Diámetro", claves: ["D"] }], base: { D: 60 }, contorno: () => [] },
  // Ala arriba; cada ala, desde la cara del alma, con su largo y su espesor
  T: {
    nombre: "T", cab: ["Largo", "Espesor"],
    filas: [{ et: "Alma", claves: ["h", "bw"] }, { et: "Ala izquierda", claves: ["bi", "ti"] }, { et: "Ala derecha", claves: ["bd", "td"] }],
    base: { h: 80, bw: 30, bi: 30, ti: 30, bd: 30, td: 30 },
    contorno: ({ h, bw, bi, ti, bd, td }) => [[bi, 0], [bi + bw, 0], [bi + bw, h - td], [bi + bw + bd, h - td], [bi + bw + bd, h], [0, h], [0, h - ti], [bi, h - ti]],
  },
  // Esquina abajo a la izquierda
  L: {
    nombre: "L", cab: ["Largo", "Espesor"], filas: [{ et: "Panel horizontal", claves: ["bx", "ty"] }, { et: "Panel vertical", claves: ["by", "tx"] }],
    base: { bx: 70, ty: 30, by: 70, tx: 30 },
    contorno: ({ bx, by, tx, ty }) => [[0, 0], [bx, 0], [bx, ty], [tx, ty], [tx, by], [0, by]],
  },
  // Abierta a la derecha
  C: {
    nombre: "C", cab: ["Largo", "Espesor"],
    filas: [{ et: "Alma", claves: ["h", "tw"] }, { et: "Ala superior", claves: ["bs", "ts"] }, { et: "Ala inferior", claves: ["bi", "ti"] }],
    base: { h: 90, tw: 25, bs: 60, ts: 25, bi: 60, ti: 25 },
    contorno: ({ h, tw, bs, ts, bi, ti }) => [[0, 0], [bi, 0], [bi, ti], [tw, ti], [tw, h - ts], [bs, h - ts], [bs, h], [0, h]],
  },
  cruz: {
    nombre: "Cruz", cab: ["Largo", "Espesor"],
    filas: [{ et: "Brazo superior", claves: ["hs", "bw"] }, { et: "Brazo inferior", claves: ["hi", "bw"] }, { et: "Brazo izquierdo", claves: ["bi", "tf"] }, { et: "Brazo derecho", claves: ["bd", "tf"] }],
    base: { hs: 25, hi: 25, bi: 25, bd: 25, bw: 30, tf: 30 },
    contorno: ({ hs, hi, bi, bd, bw, tf }) => {
      const x1 = bi, x2 = bi + bw, x3 = bi + bw + bd, y1 = hi, y2 = hi + tf, y3 = hi + tf + hs;
      return [[x1, 0], [x2, 0], [x2, y1], [x3, y1], [x3, y2], [x2, y2], [x2, y3], [x1, y3], [x1, y2], [0, y2], [0, y1], [x1, y1]];
    },
  },
};

/** Por qué no se puede armar la forma con esas medidas, o null. */
export function errorMedidas(forma: FormaColumna, m: Record<string, number>): string | null {
  if (forma === "T" && Math.max(m.ti, m.td) >= m.h) return "El espesor de las alas debe ser menor que el largo del alma.";
  if (forma === "L" && (m.tx >= m.bx || m.ty >= m.by)) return "El espesor de cada panel debe ser menor que el largo del otro.";
  if (forma === "C" && (m.ts + m.ti >= m.h || m.tw >= Math.min(m.bs, m.bi))) return "Las alas no caben en el alma: revise los espesores.";
  return null;
}

/** Sin vértices repetidos ni alineados (un ala de largo 0 desaparece); conserva el primero si sigue siendo un vértice. */
export function limpiarContorno(pts: P2[]): P2[] {
  let out = pts.filter((p, i) => distancia(p, pts[(i + pts.length - 1) % pts.length]) > 1e-3 || pts.length === 1);
  for (let hubo = true; hubo && out.length > 3;) {
    const n = out.length;
    const queda = out.filter((p, i) => {
      const a = out[(i + n - 1) % n], b = out[(i + 1) % n], L = distancia(a, b);
      return Math.abs(cruz(resta(p, a), resta(b, a))) > 1e-3 * Math.max(L, 1);
    });
    hubo = queda.length < out.length && queda.length >= 3;
    if (queda.length >= 3) out = queda; else break;
  }
  return out;
}

export const areaContorno = (pts: P2[]): number => pts.reduce((s, p, i) => s + cruz(p, pts[(i + 1) % pts.length]), 0) / 2;

/** Lados que se cruzan (sin contar los vecinos en su vértice). */
export function seCruza(pts: P2[]): boolean {
  const n = pts.length, lado = (i: number): [P2, P2] => [pts[i], pts[(i + 1) % n]];
  const s = (a: P2, b: P2, c: P2) => cruz(resta(b, a), resta(c, a));
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const [a, b] = lado(i), [c, d] = lado(j), u = resta(b, a), L2 = punto(u, u) || 1;
    // Sobre la misma recta (las dos alas de una T): solo se cruzan si se montan
    if (Math.abs(s(a, b, c)) < 1e-6 * L2 && Math.abs(s(a, b, d)) < 1e-6 * L2) {
      const p = punto(resta(c, a), u) / L2, q = punto(resta(d, a), u) / L2;
      if (Math.max(p, q) > 1e-6 && Math.min(p, q) < 1 - 1e-6) return true;
      continue;
    }
    if (s(a, b, c) * s(a, b, d) <= 0 && s(c, d, a) * s(c, d, b) <= 0) return true;
  }
  return false;
}

const minimo = (pts: P2[]): P2 => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1]))];

/** Refleja (izquierda ↔ derecha) y luego gira un cuarto de vuelta antihorario `giro` veces, con el mismo primer vértice. */
function orientar(base: P2[], giro: number, espejo: boolean): P2[] {
  let p: P2[] = espejo ? [base[0], ...base.slice(1).reverse()].map(([x, y]) => [-x, y] as P2) : base;
  for (let k = 0; k < ((giro % 4) + 4) % 4; k++) p = p.map(([x, y]) => [-y, x] as P2);
  const [mx, my] = minimo(p);
  return p.map(([x, y]) => [r4(x - mx), r4(y - my)]);
}

export const contornoForma = (forma: FormaColumna, m: Record<string, number>, giro = 0, espejo = false): P2[] =>
  forma === "libre" || forma === "circ" ? [] : orientar(limpiarContorno(FORMAS[forma].contorno(m)), giro, espejo);

export const esCircular = (s: Pick<SeccionColumna, "forma">): boolean => s.forma === "circ";
/** Hay una sección que calcular (la circular no tiene vértices). */
export const hayForma = (s: SeccionColumna): boolean => esCircular(s) || s.contorno.length >= 3;

/** Caja de la sección: [x0, y0, x1, y1]. */
export function cajaSeccion(s: SeccionColumna): [number, number, number, number] {
  if (esCircular(s)) return [0, 0, s.medidas.D, s.medidas.D];
  if (!s.contorno.length) return [0, 0, 0, 0];
  const xs = s.contorno.map((p) => p[0]), ys = s.contorno.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
export const areaSeccion = (s: SeccionColumna): number => (esCircular(s) ? (Math.PI * s.medidas.D ** 2) / 4 : areaContorno(s.contorno));

export function centroide(s: SeccionColumna): P2 {
  if (esCircular(s)) return [s.medidas.D / 2, s.medidas.D / 2];
  const c = s.contorno, A = areaContorno(c);
  if (c.length < 3 || Math.abs(A) < 1e-9) return [0, 0];
  let x = 0, y = 0;
  c.forEach((p, i) => { const q = c[(i + 1) % c.length], k = cruz(p, q); x += (p[0] + q[0]) * k; y += (p[1] + q[1]) * k; });
  return [x / (6 * A), y / (6 * A)];
}

export function dentroDe(s: SeccionColumna, [x, y]: P2): boolean {
  if (esCircular(s)) return Math.hypot(x - s.medidas.D / 2, y - s.medidas.D / 2) <= s.medidas.D / 2;
  let d = false;
  s.contorno.forEach(([xi, yi], i) => {
    const [xj, yj] = s.contorno[(i + s.contorno.length - 1) % s.contorno.length];
    if ((yi > y) !== (yj > y) && x < xi + ((y - yi) * (xj - xi)) / (yj - yi)) d = !d;
  });
  return d;
}

/** Distancia (cm) de un punto al borde del concreto. */
export function distanciaBorde(s: SeccionColumna, p: P2): number {
  if (esCircular(s)) return Math.abs(s.medidas.D / 2 - Math.hypot(p[0] - s.medidas.D / 2, p[1] - s.medidas.D / 2));
  return Math.min(Infinity, ...s.contorno.map((a, i) => {
    const b = s.contorno[(i + 1) % s.contorno.length], v = resta(b, a), u = Math.max(0, Math.min(1, punto(resta(p, a), v) / (punto(v, v) || 1)));
    return distancia(p, [a[0] + v[0] * u, a[1] + v[1] * u]);
  }));
}

// ---------------------------------------------------------------------------
// Puntos fijos y tramos de cara
// ---------------------------------------------------------------------------
/** Eje de una barra a su cara: recubrimiento + estribo + media barra. */
export const alEje = (s: Pick<SeccionColumna, "recubrimiento" | "estribo">, d: string): number => s.recubrimiento + dbDe(s.estribo) + dbDe(d) / 2;

/** Barra que no se reparte: una esquina (lados i − 1 e i) o, sobre el lado i, el encuentro con el panel cuya cara es el lado j. */
export interface Fijo { tipo: "esquina" | "encuentro"; i: number; j: number }

interface Lado { a: P2; b: P2; t: P2; n: P2; L: number }
const lados = (c: P2[]): Lado[] => c.map((a, i) => {
  const b = c[(i + 1) % c.length], L = distancia(a, b) || 1, t: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  return { a, b, t, n: [-t[1], t[0]], L };
});

/** Dos lados seguidos de un arco dibujado con tramos rectos: giran menos de 30°. */
const casiRecto = (a: Lado, b: Lado): boolean => punto(a.t, b.t) > Math.cos(Math.PI / 6);

/** Cruce de las líneas paralelas a dos lados, a `e` cm de cada uno hacia adentro. */
function cruceInterior(p: Lado, q: Lado, e: number): P2 | null {
  const det = cruz(p.n, q.n);
  if (Math.abs(det) < 1e-6) return null;
  const cp = punto(p.n, p.a) + e, cq = punto(q.n, q.a) + e;
  return [(cp * q.n[1] - cq * p.n[1]) / det, (p.n[0] * cq - q.n[0] * cp) / det];
}

/** Lados que siguen al correr el contorno `e` cm hacia adentro: un chaflán pequeño desaparece y sus vecinos se cruzan en una esquina. */
function ladosVivos(ls: Lado[], e: number): number[] {
  const vivos = ls.map((_, i) => i);
  for (let hubo = true; hubo && vivos.length > 3;) {
    hubo = false;
    for (let k = 0; k < vivos.length && !hubo; k++) {
      const n = vivos.length, a = ls[vivos[(k + n - 1) % n]], l = ls[vivos[k]], b = ls[vivos[(k + 1) % n]];
      if (cruz(a.t, l.t) < 1e-6 || cruz(l.t, b.t) < 1e-6 || cruz(a.t, b.t) < 1e-6) continue;
      const p = cruceInterior(a, l, e), q = cruceInterior(l, b, e);
      if (p && q && punto(resta(q, p), l.t) <= 0.5) { vivos.splice(k, 1); hubo = true; }
    }
  }
  return vivos;
}

const SEPARACION_FIJOS = 6;        // cm: un encuentro más cerca que esto de otra barra fija es la misma barra

/**
 * Puntos fijos del acero en el orden del contorno. Además de las esquinas (las entrantes quedan dentro del encuentro de los
 * paneles), la barra donde cierra el estribo de un panel que llega a otro: la cara del alma de una T prolongada hasta la cara
 * superior, o la de cada panel de una L hasta la cara exterior del otro, como en las columnas T y L del modelo.
 */
export function fijosDe(contorno: P2[], e = 6): Fijo[] {
  if (contorno.length < 3) return [];
  const ls = lados(contorno), n = ls.length;
  const esquina = contorno.map((_, i) => cruceInterior(ls[(i + n - 1) % n], ls[i], e));
  const entrantes = contorno.map((_, i) => i).filter((i) => cruz(ls[(i + n - 1) % n].t, ls[i].t) < -1e-6);
  // Prolongación de las dos caras de cada esquina entrante hasta la primera cara que encuentra
  const rayos: { v: number; i: number; j: number; a: P2; b: P2; L: number }[] = [];
  for (const v of entrantes) {
    const a = esquina[v];
    if (!a) continue;
    for (const [j, d] of [[(v + n - 1) % n, ls[(v + n - 1) % n].t], [v, [-ls[v].t[0], -ls[v].t[1]] as P2]] as [number, P2][]) {
      let mejor: { i: number; L: number } | null = null;
      ls.forEach((l, i) => {
        const den = punto(d, l.n);
        if (i === (v + n - 1) % n || i === v || Math.abs(den) < 0.5) return;
        const L = punto(resta(l.a, a), l.n) / den;
        const s = punto(resta([a[0] + d[0] * L, a[1] + d[1] * L], l.a), l.t);
        if (L > 1e-6 && s >= -1e-6 && s <= l.L + 1e-6 && (!mejor || L < mejor.L)) mejor = { i, L };
      });
      const m = mejor as { i: number; L: number } | null;
      if (!m) continue;
      const b = cruceInterior(ls[m.i], ls[j], e);
      if (b) rayos.push({ v, i: m.i, j, a, b, L: m.L });
    }
  }
  const cerca = (p: P2, a: P2, b: P2) => {
    const w = resta(b, a), u = Math.max(0, Math.min(1, punto(resta(p, a), w) / (punto(w, w) || 1)));
    return distancia(p, [a[0] + w[0] * u, a[1] + w[1] * u]);
  };
  const corta = (p: typeof rayos[number], q: typeof rayos[number]) => {
    const s = (a: P2, b: P2, c: P2) => cruz(resta(b, a), resta(c, a));
    return s(p.a, p.b, q.a) * s(p.a, p.b, q.b) < 0 && s(q.a, q.b, p.a) * s(q.a, q.b, p.b) < 0;
  };
  const sirven: typeof rayos = [];
  rayos.filter((r) => !entrantes.some((v) => v !== r.v && esquina[v] && cerca(esquina[v]!, r.a, r.b) < 1))
    // A igual largo primero la prolongación del lado mayor, y si también son iguales, las dos: no depende de por dónde empieza
    .sort((p, q) => (Math.abs(p.L - q.L) > 0.01 ? p.L - q.L : ls[q.j].L - ls[p.j].L))
    .forEach((r) => {
      const libre = [...esquina, ...sirven.map((q) => q.b)].every((p) => !p || distancia(p, r.b) >= SEPARACION_FIJOS);
      if (libre && !sirven.some((q) => corta(q, r) && (Math.abs(q.L - r.L) > 0.01 || Math.abs(ls[q.j].L - ls[r.j].L) > 0.01))) sirven.push(r);
    });
  const vivos = ladosVivos(ls, e);
  return contorno.flatMap((_, i) => [
    ...(vivos.includes(i) ? [{ tipo: "esquina" as const, i, j: vivos[(vivos.indexOf(i) + vivos.length - 1) % vivos.length] }] : []),
    ...sirven.filter((r) => r.i === i).sort((p, q) => punto(resta(p.b, ls[i].a), ls[i].t) - punto(resta(q.b, ls[i].a), ls[i].t))
      .map((r) => ({ tipo: "encuentro" as const, i, j: r.j })),
  ]);
}

/** Sección guardada cuando cada vértice llevaba su barra: en un chaflán pequeño o un arco ahora hay menos puntos fijos. Pasa su acero
 *  y sus grapas a la numeración vigente; el del vértice que ya no cuenta, a la esquina que sigue. */
export function fijosAlDia(s: SeccionColumna): SeccionColumna {
  if (esCircular(s) || s.contorno.length < 3) return s;
  const f = fijosDe(s.contorno), n = s.contorno.length, vivos = f.filter((q) => q.tipo === "esquina").map((q) => q.i);
  if (s.fijos.length === f.length || s.fijos.length !== f.length + n - vivos.length) return s;
  const ids = new Map<string, string>(), fijos: (string | null)[] = f.map(() => null), tramos: string[][] = f.map(() => []);
  let v = 0;
  for (let i = 0; i < n; i++) {
    const k = f.findIndex((q) => q.tipo === "esquina" && q.i === i), enc = f.filter((q) => q.tipo === "encuentro" && q.i === i).length;
    // La esquina que desaparece pasa a la siguiente que sigue
    const kk = k >= 0 ? k : f.findIndex((q) => q.tipo === "esquina" && q.i === (vivos.find((w) => w > i) ?? vivos[0]));
    for (let m = 0; m <= enc; m++, v++) {
      const d = s.fijos[v];
      if (d) { ids.set(`f${v}`, `f${kk + m}`); if (!fijos[kk + m] || k >= 0) fijos[kk + m] = d; }
      const t = s.tramos[v] ?? [];
      if (k >= 0) { tramos[k + m] = t; t.forEach((_, q) => ids.set(`t${v}.${q}`, `t${k + m}.${q}`)); }
    }
  }
  const id = (a: string) => ids.get(a) ?? a;
  return { ...s, fijos, tramos, piezas: s.piezas.map((p) => ({ ...p, a: id(p.a), b: id(p.b) })) };
}

/** De qué sale una barra: punto fijo k, barra q del tramo k o barra a mano k. */
export type OrigenBarra = { de: "fijo"; k: number } | { de: "tramo"; k: number; q: number } | { de: "libre"; k: number };
export interface BarraColumna { n: number; x: number; y: number; d: string; db: number; origen: OrigenBarra; id: string }
export const idBarra = (o: OrigenBarra): string => (o.de === "tramo" ? `t${o.k}.${o.q}` : `${o.de === "fijo" ? "f" : "l"}${o.k}`);

export interface TramoCara { k: number; i: number; a: P2; b: P2; L: number }

/** Geometría del acero de una sección: puntos fijos y tramos entre ellos, sobre la línea de las barras de las caras. */
export function armazon(s: SeccionColumna): { fijos: Fijo[]; tramos: TramoCara[]; pos: (k: number, d?: string | null) => P2 } {
  if (esCircular(s) || s.contorno.length < 3) return { fijos: [], tramos: [], pos: () => [0, 0] };
  const fijos = fijosDe(s.contorno), ls = lados(s.contorno);
  const pos = (k: number, d?: string | null): P2 => {
    const f = fijos[k];
    return cruceInterior(ls[f.j], ls[f.i], alEje(s, d ?? s.propuesta.esquinas)) ?? ls[f.i].a;
  };
  const e = alEje(s, s.propuesta.caras);
  const tramos = fijos.map((f, k) => {
    const l = ls[f.i], s0 = punto(resta(pos(k, s.fijos[k]), l.a), l.t), sig = (k + 1) % fijos.length, s1 = punto(resta(pos(sig, s.fijos[sig]), l.a), l.t);
    const en = (v: number): P2 => [l.a[0] + l.t[0] * v + l.n[0] * e, l.a[1] + l.t[1] * v + l.n[1] * e];
    return { k, i: f.i, a: en(s0), b: en(s1), L: Math.max(0, s1 - s0) };
  });
  return { fijos, tramos, pos };
}

const radioAnillo = (s: SeccionColumna, d: string) => s.medidas.D / 2 - alEje(s, d);

/** Todas las barras: esquinas y encuentros, las repartidas en las caras (o el anillo de la circular) y las puestas a mano. */
export function barrasDe(s: SeccionColumna): BarraColumna[] {
  const out: BarraColumna[] = [];
  const poner = (x: number, y: number, d: string, origen: OrigenBarra) => out.push({ n: out.length + 1, x, y, d, db: dbDe(d), origen, id: idBarra(origen) });
  if (esCircular(s)) {
    const ds = s.tramos[0] ?? [], R = s.medidas.D / 2;
    // Todas en el radio de la más gruesa, como las columnas circulares del modelo, desde +X
    const r = ds.length ? Math.min(...ds.map((d) => radioAnillo(s, d))) : 0;
    ds.forEach((d, q) => poner(R + r * Math.cos((2 * Math.PI * q) / ds.length), R + r * Math.sin((2 * Math.PI * q) / ds.length), d, { de: "tramo", k: 0, q }));
  } else if (s.contorno.length >= 3) {
    const { fijos, tramos, pos } = armazon(s), ls = lados(s.contorno), n = fijos.length;
    fijos.forEach((_, k) => { const d = s.fijos[k]; if (d) { const [x, y] = pos(k, d); poner(x, y, d, { de: "fijo", k }); } });
    // Un encuentro sin barra no parte la cara: las barras de sus dos lados se reparten juntas
    for (let k = 0; k < n; k++) {
      if (fijos[k].tipo === "encuentro" && !s.fijos[k]) continue;
      const grupo = [k];
      while (fijos[(grupo[grupo.length - 1] + 1) % n].tipo === "encuentro" && !s.fijos[(grupo[grupo.length - 1] + 1) % n]) grupo.push((grupo[grupo.length - 1] + 1) % n);
      const l = ls[fijos[k].i], a = punto(resta(tramos[grupo[0]].a, l.a), l.t), b = punto(resta(tramos[grupo[grupo.length - 1]].b, l.a), l.t);
      const todas = grupo.flatMap((g) => (s.tramos[g] ?? []).map((d, q) => ({ d, g, q })));
      todas.forEach(({ d, g, q }, m) => {
        const v = a + ((b - a) * (m + 1)) / (todas.length + 1), e = alEje(s, d);
        poner(l.a[0] + l.t[0] * v + l.n[0] * e, l.a[1] + l.t[1] * v + l.n[1] * e, d, { de: "tramo", k: g, q });
      });
    }
  }
  s.libres.forEach((b, k) => poner(b.x, b.y, b.d, { de: "libre", k }));
  return out;
}

/** «8Ø3/4" + 6Ø5/8"», de mayor a menor diámetro (como columnas/secciones.py). */
export function textoAcero(barras: { d: string }[]): string {
  const c = new Map<string, number>();
  barras.forEach((b) => c.set(b.d, (c.get(b.d) ?? 0) + 1));
  return [...c].sort((p, q) => dbDe(q[0]) - dbDe(p[0])).map(([d, n]) => `${n}${d}`).join(" + ");
}

// ---------------------------------------------------------------------------
// Acero propuesto y cambios de forma
// ---------------------------------------------------------------------------
const cantidad = (L: number, s: number) => Math.max(0, Math.ceil(L / Math.max(s, 1) - 1e-6) - 1);
const repetir = (n: number, d: string): string[] => Array.from({ length: Math.max(0, n) }, () => d);

/** Acero en todo el contorno: esquinas y encuentros con su Ø, y las caras con barras a no más de `s` entre ejes. */
export function proponerAcero(s0: SeccionColumna): SeccionColumna {
  const s = { ...s0, manual: false, libres: [] as BarraLibre[] }, p = s.propuesta;
  if (esCircular(s)) {
    const n = Math.max(6, Math.ceil((2 * Math.PI * radioAnillo(s, p.caras)) / Math.max(p.s, 1) - 1e-6));
    return { ...s, fijos: [], tramos: [repetir(n, p.caras)] };
  }
  const fijos = fijosDe(s.contorno).map(() => p.esquinas as string | null);
  const con = aligerar({ ...s, fijos, tramos: fijos.map(() => [] as string[]) });
  return { ...con, tramos: armazon(con).tramos.map((t) => repetir(cantidad(t.L, p.s), p.caras)) };
}

/** Un arco llega como muchos lados cortos: sus vértices casi rectos (menos de 30°) solo llevan barra cada `propuesta.s`; y donde
 *  dos esquinas no caben (un chaflán pequeño), va una. En las formas conocidas no quita nada. */
function aligerar(s: SeccionColumna): SeccionColumna {
  const c = s.contorno, n = c.length, { fijos, pos } = armazon(s), ls = lados(c), out = [...s.fijos], db = dbDe(s.propuesta.esquinas);
  const suave = (i: number) => casiRecto(ls[(i + n - 1) % n], ls[i]);
  const k0 = Math.max(0, fijos.findIndex((f) => f.tipo === "esquina" && !suave(f.i))), orden = fijos.map((_, m) => (k0 + m) % fijos.length);
  let ultimo = pos(k0);
  orden.slice(1).forEach((k, m) => {
    const p = pos(k), f = fijos[k];
    if (f.tipo === "esquina" && suave(f.i) && distancia(ultimo, p) + distancia(p, pos(orden[(m + 2) % orden.length])) <= s.propuesta.s) out[k] = null; else ultimo = p;
  });
  const puestas: P2[] = [];
  orden.forEach((k) => { const p = pos(k); if (out[k] && puestas.some((q) => distancia(p, q) < db)) out[k] = null; else if (out[k]) puestas.push(p); });
  return out.every((d, k) => d === s.fijos[k]) ? s : { ...s, fijos: out };
}

const moda = (ds: string[]): string | undefined => [...new Set(ds)].sort((a, b) => ds.filter((d) => d === b).length - ds.filter((d) => d === a).length)[0];

/** Pasa el acero de una sección a su forma nueva: el propuesto se vuelve a proponer; el cambiado a mano se conserva cara por
 *  cara (la misma cantidad si la cara es la misma; en otra, la de la cara que ocupaba su lugar, en proporción al largo). */
export const conForma = (antes: SeccionColumna, nueva: SeccionColumna): SeccionColumna => pasarPiezas(antes, aceroEnForma(antes, nueva));
function aceroEnForma(antes: SeccionColumna, nueva: SeccionColumna): SeccionColumna {
  const libres = antes.libres.filter((b) => dentroDe(nueva, [b.x, b.y]) && distanciaBorde(nueva, [b.x, b.y]) >= dbDe(b.d) / 2);
  if (!antes.manual) return { ...proponerAcero(nueva), libres, manual: libres.length > 0 };
  if (esCircular(nueva) || esCircular(antes) || antes.contorno.length < 3) {
    return esCircular(nueva) && esCircular(antes) ? { ...nueva, libres } : { ...proponerAcero(nueva), libres, manual: libres.length > 0 };
  }
  const A = armazon(antes), f = fijosDe(nueva.contorno);
  if (f.length === A.fijos.length && f.every((q, k) => q.tipo === A.fijos[k].tipo && q.i === A.fijos[k].i)) return { ...nueva, libres, manual: true };
  const base = { ...nueva, fijos: f.map(() => nueva.propuesta.esquinas as string | null), tramos: f.map(() => [] as string[]) };
  const N = armazon(base), viejas = A.fijos.map((_, k) => A.pos(k));
  const fijos = f.map((_, k) => {
    const p = N.pos(k), q = viejas.reduce((m, v, i) => (distancia(v, p) < distancia(viejas[m], p) ? i : m), 0);
    return distancia(viejas[q], p) < 8 ? antes.fijos[q] : nueva.propuesta.esquinas;
  });
  const con = { ...base, fijos }, nAct = lados(nueva.contorno), nAnt = lados(antes.contorno);
  const tramos = armazon(con).tramos.map((t) => {
    const l = nAct[t.i];
    const cand = A.tramos.map((v) => {
      const w = nAnt[v.i], paralela = punto(w.n, l.n) > 0.99 && Math.abs(punto(resta(w.a, l.a), l.n)) < 3;
      const s0 = punto(resta(v.a, t.a), l.t), s1 = punto(resta(v.b, t.a), l.t);
      return { v, solape: paralela ? Math.min(s1, t.L) - Math.max(s0, 0) : -1 };
    }).reduce((m, q) => (q.solape > m.solape ? q : m));
    const ds = cand.solape > 1 ? antes.tramos[cand.v.k] ?? [] : null;
    if (!ds) return repetir(cantidad(t.L, nueva.propuesta.s), nueva.propuesta.caras);
    return repetir(Math.round(((ds.length + 1) * t.L) / Math.max(cand.v.L, 1)) - 1, moda(ds) ?? nueva.propuesta.caras);
  });
  return { ...con, tramos, libres, manual: true };
}

/** Giro de un cuarto de vuelta antihorario, con el acero. */
export function girar(s: SeccionColumna): SeccionColumna {
  if (esCircular(s)) return s;
  const [, , , h] = cajaSeccion(s);
  return { ...s, giro: s.forma === "libre" ? 0 : (s.giro + 1) % 4, contorno: s.contorno.map(([x, y]) => [r4(h - y), x]), libres: s.libres.map((b) => ({ ...b, x: r4(h - b.y), y: b.x })) };
}

/** Reflejo izquierda ↔ derecha, con el acero (el contorno se recorre al revés para seguir antihorario). */
export function reflejar(s: SeccionColumna): SeccionColumna {
  if (esCircular(s) || !s.contorno.length) return s;
  const [, , w] = cajaSeccion(s), esp = ([x, y]: P2): P2 => [r4(w - x), y];
  const nueva: SeccionColumna = { ...s, espejo: s.forma === "libre" ? false : !s.espejo, giro: s.forma === "libre" ? 0 : (4 - s.giro) % 4,
    contorno: [s.contorno[0], ...s.contorno.slice(1).reverse()].map(esp), libres: s.libres.map((b) => ({ ...b, x: r4(w - b.x) })) };
  // Cada punto fijo y cada tramo, en su lugar reflejado
  const A = armazon(s), N = armazon(nueva), n = A.fijos.length;
  const de = N.fijos.map((_, k) => { const p = N.pos(k, s.propuesta.esquinas); return A.fijos.findIndex((__, q) => distancia(esp(A.pos(q, s.propuesta.esquinas)), p) < 0.05); });
  if (de.some((q) => q < 0)) {
    // Los encuentros no salieron en su lugar reflejado: el acero pasa por la posición de cada barra
    const bs = barrasDe(s).map((b) => { const [x, y] = esp([b.x, b.y]); return { x, y, d: b.d }; });
    return s.manual ? pasarPiezas(s, alinearYRepartir({ ...nueva, piezas: [], fijos: N.fijos.map(() => null), tramos: N.fijos.map(() => []), libres: bs }), esp) : pasarPiezas(s, proponerAcero(nueva), esp);
  }
  return pasarPiezas(s, { ...nueva, fijos: de.map((q) => s.fijos[q]), tramos: de.map((q) => [...(s.tramos[(q + n - 1) % n] ?? [])].reverse()) }, esp);
}

/** Lleva el mínimo del contorno a (0, 0), con las barras a mano. */
export function alOrigen(contorno: P2[], libres: BarraLibre[]): { contorno: P2[]; libres: BarraLibre[] } {
  const [mx, my] = contorno.length ? minimo(contorno) : [0, 0];
  return { contorno: contorno.map(([x, y]) => [r4(x - mx), r4(y - my)]), libres: libres.map((b) => ({ ...b, x: r4(b.x - mx), y: r4(b.y - my) })) };
}

/** Tramo de la cara de enfrente (la otra cara del mismo panel), o null. */
export function caraOpuesta(s: SeccionColumna, k: number): number | null {
  const { tramos } = armazon(s), t = tramos[k];
  if (!t) return null;
  const ls = lados(s.contorno), l = ls[t.i];
  let mejor: { k: number; d: number } | null = null;
  tramos.forEach((q) => {
    if (q.k === k || punto(ls[q.i].n, l.n) > -0.99) return;
    const a = punto(resta(q.b, t.a), l.t), b = punto(resta(q.a, t.a), l.t), solape = Math.min(b, t.L) - Math.max(a, 0);
    const d = punto(resta(q.a, t.a), l.n);
    if (d > 0 && solape > 0.6 * Math.min(t.L, q.L) && (!mejor || d < mejor.d)) mejor = { k: q.k, d };
  });
  return (mejor as { k: number; d: number } | null)?.k ?? null;
}

// ---------------------------------------------------------------------------
// Barras a mano: alinear y repartir
// ---------------------------------------------------------------------------
/** Distancia (cm) hasta la que una barra a mano se considera de una cara. */
const CERCA_CARA = 6;
/** Diferencia (cm) entre barras interiores que se toman como una misma fila. */
const MISMA_FILA = 5;

/** Barras sobre una recta y a igual separación entre la primera y la última; casi horizontal o casi vertical, queda recta. */
function enFila<T extends BarraLibre>(bs: T[]): T[] {
  if (bs.length < 2) return bs;
  const xs = bs.map((b) => b.x), ys = bs.map((b) => b.y), rx = Math.max(...xs) - Math.min(...xs), ry = Math.max(...ys) - Math.min(...ys);
  const media = (v: number[]) => Math.round((v.reduce((a, q) => a + q, 0) / v.length) * 2) / 2;
  const eje = rx >= ry ? "x" : "y", o = [...bs].sort((p, q) => p[eje] - q[eje]), n = o.length - 1;
  let a: P2 = [o[0].x, o[0].y], b: P2 = [o[n].x, o[n].y];
  if (ry <= 0.4 * rx) { const y = media(ys); a = [a[0], y]; b = [b[0], y]; } else if (rx <= 0.4 * ry) { const x = media(xs); a = [x, a[1]]; b = [x, b[1]]; }
  return o.map((q, i) => ({ ...q, x: r4(a[0] + ((b[0] - a[0]) * i) / n), y: r4(a[1] + ((b[1] - a[1]) * i) / n) }));
}

/**
 * Alinea y reparte barras a mano (`cuales`: sus índices; sin él, todas). Las que están cerca de una esquina o de una cara pasan
 * a ella y quedan sobre su línea, repartidas con las que ya tenía; las interiores se ordenan por filas (elegidas, una sola).
 */
export function alinearYRepartir(s: SeccionColumna, cuales?: number[]): SeccionColumna {
  const elegidas = new Set(cuales ?? s.libres.map((_, i) => i));
  type Barra = BarraLibre & { i: number };
  const todas: Barra[] = s.libres.map((b, i) => ({ ...b, i }));
  let pend = todas.filter((b) => elegidas.has(b.i));
  const resto = todas.filter((b) => !elegidas.has(b.i));
  /** A qué barra pasa cada una, para que sus estribos y grapas la sigan. */
  const destino = new Map<string, string>();
  if (!pend.length) return s;
  const out: SeccionColumna = { ...s, manual: true, fijos: [...s.fijos], tramos: s.tramos.map((t) => [...t]) };
  if (esCircular(s)) {
    const R = s.medidas.D / 2, ds = out.tramos[0] ?? [];
    const enAnillo = pend.filter((b) => Math.abs(Math.hypot(b.x - R, b.y - R) - radioAnillo(s, b.d)) <= CERCA_CARA);
    const ang = (x: number, y: number) => { const a = Math.atan2(y - R, x - R); return a < -1e-6 ? a + 2 * Math.PI : a; };
    const orden = [...ds.map((d, q) => ({ d, a: (2 * Math.PI * q) / ds.length })), ...enAnillo.map((b) => ({ d: b.d, a: ang(b.x, b.y) }))].sort((p, q) => p.a - q.a);
    out.tramos = [orden.map((q) => q.d)];
    pend = pend.filter((b) => !enAnillo.includes(b));
  } else if (s.contorno.length >= 3) {
    const { fijos, tramos, pos } = armazon(s), ls = lados(s.contorno);
    // Primero las esquinas y encuentros sin barra
    fijos.forEach((_, k) => {
      if (out.fijos[k]) return;
      const cand = pend.filter((b) => distancia([b.x, b.y], pos(k, b.d)) <= CERCA_CARA).sort((p, q) => distancia([p.x, p.y], pos(k, p.d)) - distancia([q.x, q.y], pos(k, q.d)))[0];
      if (cand) { out.fijos[k] = cand.d; destino.set(`l${cand.i}`, `f${k}`); pend = pend.filter((b) => b !== cand); }
    });
    // Después las caras: cada barra, a la más cercana
    const nuevas: Record<number, { d: string; v: number; de: string }[]> = {};
    pend = pend.filter((b) => {
      const m = tramos.map((t) => {
        const l = ls[t.i], w = resta([b.x, b.y], l.a);
        return { t, fuera: Math.abs(punto(w, l.n) - alEje(s, b.d)), v: punto(resta([b.x, b.y], t.a), l.t) };
      }).filter((q) => q.fuera <= CERCA_CARA && q.v >= -1 && q.v <= q.t.L + 1).sort((p, q) => p.fuera - q.fuera)[0];
      if (m) (nuevas[m.t.k] ??= []).push({ d: b.d, v: m.v, de: `l${b.i}` });
      return !m;
    });
    const actuales = barrasDe(s);
    Object.entries(nuevas).forEach(([k0, ns]) => {
      const t = tramos[Number(k0)], l = ls[t.i];
      const viejas = actuales.filter((b) => b.origen.de === "tramo" && b.origen.k === t.k).map((b) => ({ d: b.d, v: punto(resta([b.x, b.y], t.a), l.t), de: b.id }));
      const orden = [...viejas, ...ns].sort((p, q) => p.v - q.v);
      orden.forEach((q, i) => destino.set(q.de, `t${t.k}.${i}`));
      out.tramos[t.k] = orden.map((q) => q.d);
    });
  }
  // Interiores: elegidas a mano, una sola fila; si no, por filas (misma y) y luego por columnas (misma x)
  const inter: Barra[][] = [];
  if (cuales) inter.push(enFila(pend));
  else {
    for (const eje of ["y", "x"] as const) {
      const grupos: Barra[][] = [];
      [...pend].sort((p, q) => p[eje] - q[eje]).forEach((b) => {
        const g = grupos[grupos.length - 1];
        if (g && b[eje] - g[0][eje] <= MISMA_FILA) g.push(b); else grupos.push([b]);
      });
      const filas = grupos.filter((g) => g.length > 1);
      filas.forEach((g) => inter.push(enFila(g)));
      pend = pend.filter((b) => !filas.some((g) => g.includes(b)));
    }
    pend.forEach((b) => inter.push([b]));
  }
  // Una fila interior a pocos cm de otra barra queda en línea con ella (para que una grapa las una)
  const guias = barrasDe({ ...out, libres: [], piezas: [] });
  const iman = (g: Barra[]): Barra[] => (["x", "y"] as const).reduce((bs, e) => {
    if (bs.some((b) => Math.abs(b[e] - bs[0][e]) > 1e-6)) return bs;
    const v = guias.map((q) => q[e]).filter((q) => Math.abs(q - bs[0][e]) <= 2).sort((p, q) => Math.abs(p - bs[0][e]) - Math.abs(q - bs[0][e]))[0];
    return v === undefined ? bs : bs.map((b) => ({ ...b, [e]: r4(v) }));
  }, g);
  // En el orden en que estaban: las que siguen sueltas conservan su lugar
  const sueltas = [...resto, ...inter.flatMap(iman)].sort((p, q) => p.i - q.i);
  sueltas.forEach((b, i) => destino.set(`l${b.i}`, `l${i}`));
  out.libres = sueltas.map(({ x, y, d }) => ({ x, y, d }));
  return pasarPiezas(s, out, undefined, esCircular(s) ? undefined : destino);
}

/** Barra que ya ocupa el lugar de otra (se montarían), sin contar `salvo`. */
export const barraMontada = (s: SeccionColumna, b: BarraLibre, salvo?: string): boolean =>
  barrasDe(s).some((q) => q.id !== salvo && distancia([q.x, q.y], [b.x, b.y]) < (q.db + dbDe(b.d)) / 2);

/** n barras repartidas de a a b. */
export const lineaBarras = (a: P2, b: P2, n: number, d: string): BarraLibre[] =>
  Array.from({ length: Math.max(1, n) }, (_, i) => { const u = n > 1 ? i / (n - 1) : 0.5; return { x: r4(a[0] + (b[0] - a[0]) * u), y: r4(a[1] + (b[1] - a[1]) * u), d }; });

/** Quita barras por su id: una de cara deja repartidas a las demás; una fija deja su lugar vacío. */
export function quitarBarras(s: SeccionColumna, ids: Set<string>): SeccionColumna {
  const renumerar = (id: string): string => {
    const m = /^(t\d+\.|l)(\d+)$/.exec(id);
    return m ? `${m[1]}${Number(m[2]) - Array.from({ length: Number(m[2]) }, (_, q) => `${m[1]}${q}`).filter((q) => ids.has(q)).length}` : id;
  };
  return {
    ...s, manual: true, fijos: s.fijos.map((d, k) => (ids.has(`f${k}`) ? null : d)),
    tramos: s.tramos.map((t, k) => t.filter((_, q) => !ids.has(`t${k}.${q}`))), libres: s.libres.filter((_, k) => !ids.has(`l${k}`)),
    // Las de las demás barras siguen a la suya, con su número nuevo
    piezas: s.piezas.filter((p) => !ids.has(p.a) && !ids.has(p.b)).map((p) => ({ ...p, a: renumerar(p.a), b: renumerar(p.b) })),
  };
}
export function diametroBarras(s: SeccionColumna, ids: Set<string>, d: string): SeccionColumna {
  return {
    ...s, manual: true, fijos: s.fijos.map((v, k) => (ids.has(`f${k}`) ? d : v)),
    tramos: s.tramos.map((t, k) => t.map((v, q) => (ids.has(`t${k}.${q}`) ? d : v))), libres: s.libres.map((b, k) => (ids.has(`l${k}`) ? { ...b, d } : b)),
  };
}

// ---------------------------------------------------------------------------
// Estribos, grapas y rombos
// ---------------------------------------------------------------------------
/** Paneles rectangulares de un contorno de lados ortogonales: los mayores que caben (alma y alas de una T, los dos de una L…).
 *  Un panel cuyo extremo no tiene barras en sus dos esquinas termina en la cara del panel que cruza. Vacío si hay lados
 *  inclinados. */
function panelesDe(s: SeccionColumna, hayBarra: (p: P2) => boolean): [number, number, number, number][] {
  const c = s.contorno;
  if (c.some((p, i) => { const q = c[(i + 1) % c.length]; return Math.abs(p[0] - q[0]) > 0.01 && Math.abs(p[1] - q[1]) > 0.01; })) return [];
  const uni = (v: number[]) => [...new Set(v.map(r4))].sort((a, b) => a - b), xs = uni(c.map((p) => p[0])), ys = uni(c.map((p) => p[1]));
  const lleno = xs.slice(1).map((x, i) => ys.slice(1).map((y, j) => dentroDe(s, [(x + xs[i]) / 2, (y + ys[j]) / 2])));
  const cabe = (a: number, b: number, d: number, e: number) => { for (let i = a; i < d; i++) for (let j = b; j < e; j++) if (!lleno[i]?.[j]) return false; return true; };
  const todos: [number, number, number, number][] = [];
  for (let a = 0; a < xs.length; a++) for (let b = 0; b < ys.length; b++) for (let d = a + 1; d < xs.length; d++) for (let e = b + 1; e < ys.length; e++) if (cabe(a, b, d, e)) todos.push([a, b, d, e]);
  const max = todos.filter((p) => !todos.some((q) => q !== p && q[0] <= p[0] && q[1] <= p[1] && q[2] >= p[2] && q[3] >= p[3]));
  const eje = alEje(s, s.propuesta.esquinas), cabeEstribo = (l: number) => l > 2 * eje + 2;
  const out = max.map((p) => [...p] as [number, number, number, number]);
  // Uno por uno, del menor al mayor, y contra los ya recortados: lo que se quita queda siempre dentro de otro
  const area = (p: number[]) => (xs[p[2]] - xs[p[0]]) * (ys[p[3]] - ys[p[1]]);
  out.map((p, k) => ({ p, k })).sort((q, r) => area(q.p) - area(r.p)).forEach(({ p, k }) => {
    let [a, b, d, e] = p;
    const otros = out.filter((q) => q !== p), cubre = (i: number, j: number, m: number, n: number) => otros.some((q) => q[0] <= i && q[1] <= j && q[2] >= m && q[3] >= n);
    // Barras en las dos esquinas de un lado; el lado se corre solo si adentro no pierde ninguna
    const lado = (es: [number, number, number, number][]) => es.filter(([x, y, dx, dy]) => hayBarra([xs[x] + dx * eje, ys[y] + dy * eje])).length;
    const corre = (antes: [number, number, number, number][], luego: [number, number, number, number][]) => { const n = lado(antes); return n < 2 && lado(luego) >= n; };
    if (d - a > 1 && corre([[a, b, 1, 1], [a, e, 1, -1]], [[a + 1, b, 1, 1], [a + 1, e, 1, -1]]) && cubre(a, b, a + 1, e)) a++;
    else if (d - a > 1 && corre([[d, b, -1, 1], [d, e, -1, -1]], [[d - 1, b, -1, 1], [d - 1, e, -1, -1]]) && cubre(d - 1, b, d, e)) d--;
    else if (e - b > 1 && corre([[a, b, 1, 1], [d, b, -1, 1]], [[a, b + 1, 1, 1], [d, b + 1, -1, 1]]) && cubre(a, b, d, b + 1)) b++;
    else if (e - b > 1 && corre([[a, e, 1, -1], [d, e, -1, -1]], [[a, e - 1, 1, -1], [d, e - 1, -1, -1]]) && cubre(a, e - 1, d, e)) e--;
    if (cabeEstribo(xs[d] - xs[a]) && cabeEstribo(ys[e] - ys[b])) out[k] = [a, b, d, e];
  });
  // En un ala muy corta no entra un estribo
  return out.map(([a, b, d, e]) => [xs[a], ys[b], xs[d], ys[e]] as [number, number, number, number]).filter(([a, b, d, e]) => cabeEstribo(d - a) && cabeEstribo(e - b));
}

/** Paneles convexos de un contorno con lados inclinados: cada esquina entrante lo parte por la prolongación de sus dos lados. */
function panelesInclinados(contorno: P2[]): P2[][] {
  const recorte = (c: P2[], a: P2, n: P2): P2[] => limpiarContorno(c.flatMap((p, i) => {
    const q = c[(i + 1) % c.length], dp = punto(resta(p, a), n), dq = punto(resta(q, a), n), out: P2[] = dp >= -1e-6 ? [p] : [];
    if ((dp >= -1e-6) !== (dq >= -1e-6)) { const u = dp / (dp - dq); out.push([p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u]); }
    return out;
  }));
  const partir = (c: P2[], nivel: number): P2[][] => {
    if (c.length < 3 || areaContorno(c) < 50) return [];
    const ls = lados(c), n = ls.length, v = ls.findIndex((l, i) => cruz(ls[(i + n - 1) % n].t, l.t) < -1e-4);
    if (v < 0) return [c];
    // A cada lado de las dos prolongaciones: lo que quede dentro de un panel mayor se descarta al final
    return nivel > 6 ? [] : [ls[(v + n - 1) % n], ls[v]].flatMap((l) => [l.n, [-l.n[0], -l.n[1]] as P2].flatMap((m) => partir(recorte(c, l.a, m), nivel + 1)));
  };
  const todos = partir(contorno, 0);
  const cabeEn = (a: P2[], b: P2[]) => { const lb = lados(b); return a.every((p) => lb.every((l) => punto(resta(p, l.a), l.n) >= -0.5)); };
  return todos.filter((a, i) => !todos.some((b, j) => i !== j && cabeEn(a, b) && (!cabeEn(b, a) || j < i)));
}

/** Esquinas de un estribo, grapa o rombo complementario (misma regla que columnas/estribos.py). */
export function esquinasPieza(s: SeccionColumna, tipo: PiezaColumna["tipo"], a: P2, b: P2): P2[] {
  if (tipo === "Estribo") return [a, [b[0], a[1]], b, [a[0], b[1]]];
  if (tipo === "Rombo") {
    const [x0, y0, x1, y1] = cajaSeccion(s), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const horizontal = (p: P2) => Math.abs(p[1] - cy) / ((y1 - y0) / 2) >= Math.abs(p[0] - cx) / ((x1 - x0) / 2);
    const [A, B] = horizontal(b) && !horizontal(a) ? [b, a] : [a, b];
    return [A, B, [A[0], 2 * cy - A[1]], [2 * cx - B[0], B[1]]];
  }
  return [a, b];
}

/** Ya hay una pieza igual (o el estribo principal) sobre las mismas barras. */
export const piezaRepetida = (s: SeccionColumna, tipo: PiezaColumna["tipo"], a: P2, b: P2, barras = barrasDe(s)): boolean => {
  const es = esquinasPieza(s, tipo, a, b);
  return elementosDe(s, barras).some((e) => e.tipo === tipo && e.puntos.length === es.length && es.every((p) => e.puntos.some((q) => distancia(p, q) < 0.5)));
};

/** Por qué esas dos barras no sirven para la pieza, o null. */
export function errorPieza(s: SeccionColumna, tipo: PiezaColumna["tipo"], a: P2, b: P2): string | null {
  if (tipo === "Estribo" && (Math.abs(a[0] - b[0]) < 1 || Math.abs(a[1] - b[1]) < 1)) return "Un estribo necesita dos barras en esquinas opuestas: para dos barras en una misma línea, use una grapa.";
  if (tipo === "Rombo" && (Math.abs(a[0] - b[0]) < 1 || Math.abs(a[1] - b[1]) < 1)) return "Un rombo necesita una barra de cara horizontal y otra de cara vertical.";
  const es = esquinasPieza(s, tipo, a, b);
  if (tipo === "Rombo") {
    // Una de cara horizontal y otra de cara vertical: con dos esquinas el rombo se cierra sobre sí mismo
    const [x0, y0, x1, y1] = cajaSeccion(s), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, [A, B] = es;
    if (Math.abs(A[1] - cy) - Math.abs(B[1] - cy) < 1 || Math.abs(B[0] - cx) - Math.abs(A[0] - cx) < 1) return "Un rombo necesita una barra de cara horizontal y otra de cara vertical.";
  }
  const fuera = es.some((p, i) => { const q = es[(i + 1) % es.length]; return Array.from({ length: 21 }, (_, k) => k / 20).some((u) => !dentroDe(s, [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u])); });
  return fuera ? "Entre esas dos barras la pieza saldría del concreto." : null;
}

/** Un estribo, grapa, rombo o zuncho: cómo se dibuja y, para el cortante, sus esquinas en el centro de las barras. */
export interface ElementoTransversal { dibujo: PiezaDibujo; tipo: PiezaColumna["tipo"] | "Zuncho"; puntos: P2[]; d: string }

/** Refuerzo transversal: los estribos principales (uno por panel; en la circular, el anillo) y los complementarios. */
export function elementosDe(s: SeccionColumna, barras = barrasDe(s)): ElementoTransversal[] {
  if (!hayForma(s)) return [];
  const de = dbDe(s.estribo), out: ElementoTransversal[] = [];
  const barraEn = (p: P2, tol = 2) => barras.filter((b) => distancia([b.x, b.y], p) < tol).sort((q, r) => distancia([q.x, q.y], p) - distancia([r.x, r.y], p))[0];
  const esquina = (p: P2) => { const b = barraEn(p); return { c: (b ? [b.x, b.y] : p) as P2, db: b ? b.db : s.forma === "libre" ? dbDe(s.propuesta.esquinas) : null }; };
  // En un ala muy corta el estribo no cabe con su recubrimiento: no se dibuja
  const cabe = (p: ElementoTransversal) => p.dibujo.puntos.every((q) => Number.isFinite(q[0] + q[1]) && dentroDe(s, q) && distanciaBorde(s, q) >= s.recubrimiento - 0.1);
  const principal = (nombre: string, ps: P2[], giro: number) => {
    const es = ps.map(esquina);
    out.push({ dibujo: estriboCerrado(nombre, es, de, true, giro), tipo: "Estribo", puntos: es.map((e) => e.c), d: s.estribo });
  };
  if (esCircular(s)) {
    const R = s.medidas.D / 2, r = R - s.recubrimiento - de / 2;
    if (r > 0) out.push({ tipo: "Zuncho", puntos: [], d: s.estribo, dibujo: { nombre: "Estribo principal", tipo: "E", principal: true, db: de, puntos: Array.from({ length: 73 }, (_, i) => [R + r * Math.cos((i * Math.PI) / 36), R + r * Math.sin((i * Math.PI) / 36)] as P2) } });
  } else {
    const e = alEje(s, s.propuesta.esquinas), paneles = panelesDe(s, (p) => !!barraEn(p));
    paneles.forEach(([x0, y0, x1, y1], i) => principal(paneles.length > 1 ? `Estribo principal ${i + 1}` : "Estribo principal", [[x0 + e, y0 + e], [x1 - e, y0 + e], [x1 - e, y1 - e], [x0 + e, y1 - e]], i));
    const inclinados = paneles.length || s.contorno.every((p, i) => { const q = s.contorno[(i + 1) % s.contorno.length]; return Math.abs(p[0] - q[0]) < 0.01 || Math.abs(p[1] - q[1]) < 0.01; }) ? [] : panelesInclinados(s.contorno);
    inclinados.forEach((c, i) => {
      const ls0 = lados(c), ls = ladosVivos(ls0, e).map((q) => ls0[q]), n = ls.length, cruces = ls.map((l, q) => cruceInterior(ls[(q + n - 1) % n], l, e)).filter((q): q is P2 => q !== null);
      if (cruces.length !== n) return;
      // El estribo dobla donde hay barra: si dos quiebres (chaflán pequeño, arco) caen en la misma, queda el más cercano
      const es = cruces.filter((p, q) => {
        const b = barraEn(p);
        return b ? cruces.every((k, m) => m === q || distancia(k, [b.x, b.y]) > distancia(p, [b.x, b.y]) + (m < q ? 0 : -1e-9)) : !casiRecto(ls[(q + n - 1) % n], ls[q]);
      });
      if (es.length < 3 || areaContorno(es) <= 4 || !es.every((q) => dentroDe(s, q))) return;
      // Los ganchos, en la primera esquina donde caben: en una muy aguda se salen
      for (let q = 0; q < es.length; q++) {
        principal(inclinados.length > 1 ? `Estribo principal ${i + 1}` : "Estribo principal", [...es.slice(q), ...es.slice(0, q)], i);
        if (cabe(out[out.length - 1]) || q === es.length - 1) break;
        out.pop();
      }
    });
  }
  out.splice(0, out.length, ...out.filter(cabe));
  s.piezas.forEach((p, i) => {
    const a = barras.find((b) => b.id === p.a), b = barras.find((q) => q.id === p.b);
    if (!a || !b) return;
    const A: P2 = [a.x, a.y], B: P2 = [b.x, b.y];
    if (p.tipo === "Grapa") { out.push({ dibujo: grapa(p.nombre, A, a.db, B, b.db, dbDe(p.d)), tipo: "Grapa", puntos: [A, B], d: p.d }); return; }
    const es = esquinasPieza(s, p.tipo, A, B);
    out.push({ dibujo: estriboCerrado(p.nombre, es.map(esquina), dbDe(p.d), false, i + 1), tipo: p.tipo, puntos: es, d: p.d });
  });
  return out;
}

export const transversalDe = (s: SeccionColumna, barras = barrasDe(s)): PiezaDibujo[] => elementosDe(s, barras).map((e) => e.dibujo);

/** Los complementarios siguen a sus barras cuando cambia el acero o la forma; se retiran los que se quedan sin una de ellas o saldrían del concreto. */
export function pasarPiezas(antes: SeccionColumna, nueva: SeccionColumna, esp?: (p: P2) => P2, destino?: Map<string, string>): SeccionColumna {
  if (!antes.piezas.length) return { ...nueva, piezas: [] };
  const B0 = barrasDe(antes), B1 = barrasDe(nueva), igual = !esp && antes.fijos.length === nueva.fijos.length;
  const cerca = (p: P2, tol: number) => B1.filter((b) => distancia([b.x, b.y], p) <= tol).sort((q, r) => distancia([q.x, q.y], p) - distancia([r.x, r.y], p))[0]?.id;
  const pasar = (id: string): string | undefined => {
    const b = B0.find((q) => q.id === id);
    if (!b) return undefined;
    if (destino) return destino.get(id) ?? (B1.some((q) => q.id === id) ? id : undefined);
    const p: P2 = esp ? esp([b.x, b.y]) : [b.x, b.y], o = b.origen;
    if (igual && o.de === "fijo") return nueva.fijos[o.k] ? id : undefined;
    if (igual && o.de === "tramo") {
      const n0 = antes.tramos[o.k].length, n1 = nueva.tramos[o.k]?.length ?? 0;
      if (n1 === 0) return undefined;
      // La de la misma posición relativa; a medio camino entre dos, la de más abajo (o a la izquierda), para que la cara de
      // enfrente, que se recorre al revés, elija la misma altura
      const v = ((o.q + 1) / (n0 + 1)) * (n1 + 1) - 1, en = (q: number) => `t${o.k}.${Math.max(0, Math.min(n1 - 1, q))}`;
      const [p1, p2] = [en(Math.floor(v + 1e-9)), en(Math.ceil(v - 1e-9))];
      if (p1 === p2 || Math.abs(v - Math.floor(v) - 0.5) > 1e-6) return en(Math.round(v));
      const [q1, q2] = [p1, p2].map((q) => B1.find((k) => k.id === q)!);
      return Math.abs(q1.y - q2.y) > 0.01 ? (q1.y < q2.y ? p1 : p2) : q1.x < q2.x ? p1 : p2;
    }
    if (o.de === "libre" && !esp && antes.libres.length === nueva.libres.length) return id;
    return cerca(p, esp ? 0.2 : 10);
  };
  const vistas = new Set<string>();
  const piezas = antes.piezas.flatMap((p) => {
    const a = pasar(p.a), b = pasar(p.b), clave = [p.tipo, ...[a ?? "", b ?? ""].sort()].join("|");
    if (!a || !b || a === b || vistas.has(clave)) return [];
    const [A, B] = [a, b].map((id) => { const q = B1.find((k) => k.id === id)!; return [q.x, q.y] as P2; });
    if (errorPieza(nueva, p.tipo, A, B)) return [];
    vistas.add(clave);
    return [{ ...p, a, b }];
  });
  return { ...nueva, piezas };
}

/** «Grapa 2»: el primer nombre libre. */
export function nombrePieza(s: SeccionColumna, tipo: PiezaColumna["tipo"]): string {
  let i = 1;
  while (s.piezas.some((p) => p.nombre === `${tipo} ${i}`)) i++;
  return `${tipo} ${i}`;
}

// ---------------------------------------------------------------------------
// Secciones nuevas, cargas y datos para el motor
// ---------------------------------------------------------------------------
export const PROPUESTA_INICIAL: PropuestaAcero = { esquinas: 'Ø3/4"', caras: 'Ø5/8"', s: 15 };

export const seccionVacia = (nombre: string): SeccionColumna => ({
  nombre, forma: "libre", medidas: {}, giro: 0, espejo: false, contorno: [], recubrimiento: 4, estribo: 'Ø3/8"',
  propuesta: { ...PROPUESTA_INICIAL }, manual: false, fijos: [], tramos: [], libres: [], piezas: [],
});

/** Una forma conocida con su acero propuesto (sin medidas, las de partida). */
export function seccionForma(base: SeccionColumna, forma: Exclude<FormaColumna, "libre">, medidas: Partial<Record<string, number>> = {}, giro = 0, espejo = false): SeccionColumna {
  const m = { ...FORMAS[forma].base, ...medidas } as Record<string, number>;
  return proponerAcero({ ...base, piezas: [], forma, medidas: m, giro, espejo, contorno: contornoForma(forma, m, giro, espejo) });
}

/** Contorno por puntos (en cualquier sentido), con su acero propuesto. */
export function seccionPuntos(base: SeccionColumna, puntos: P2[]): SeccionColumna {
  const c = limpiarContorno(puntos), anti = areaContorno(c) < 0 ? [...c].reverse() : c, { contorno } = alOrigen(anti, []);
  return proponerAcero({ ...base, piezas: [], forma: "libre", medidas: {}, giro: 0, espejo: false, contorno });
}

const CERO: FuerzasCaso = { P: 0, M33: 0, M22: 0, V2: 0, V3: 0 };
export const CASOS_CARGA: CasoCarga[] = ["CM", "CV", "SX", "SY"];
export const sinCargas = (): CargasExtremo => ({ CM: { ...CERO }, CV: { ...CERO }, SX: { ...CERO }, SY: { ...CERO } });

/** Cargas de ejemplo en Bottom, según el área y el tamaño de la sección: valores de una columna usual, para ver los
 *  diagramas con demandas antes de escribir las propias. */
export function cargasDeEjemplo(s: SeccionColumna, fc: number, hn: number): DatosSeccionColumna["cargas"] {
  const N = (fc * areaSeccion(s)) / 1000, [x0, y0, x1, y1] = cajaSeccion(s), bx = (x1 - x0) / 100, by = (y1 - y0) / 100;
  const P = (v: number) => Math.round(v), M = (v: number) => Math.round(v * 10) / 10;
  const caso = (p: number, m33: number, m22: number): FuerzasCaso =>
    ({ P: P(p * N), M33: M(m33 * N * bx), M22: M(m22 * N * by), V2: M((1.6 * m33 * N * bx) / hn), V3: M((1.6 * m22 * N * by) / hn) });
  return {
    inf: { CM: caso(0.12, 0.003, 0.003), CV: caso(0.04, 0.001, 0.001), SX: caso(0.015, 0.045, 0.006), SY: caso(0.015, 0.006, 0.045) },
    sup: sinCargas(),
  };
}

/** Contorno, barras y refuerzo transversal para el motor (la circular, con el origen en su centro). */
export function paraMotor(s: SeccionColumna): SeccionColumnaMotor {
  const c = esCircular(s) ? s.medidas.D / 2 : 0, barras = barrasDe(s);
  return {
    nombre: s.nombre, contorno: s.contorno, D: esCircular(s) ? s.medidas.D : 0, barras: barras.map((b) => ({ x: b.x - c, y: b.y - c, d: b.d })),
    recubrimiento: s.recubrimiento, estribo: s.estribo, transversal: elementosDe(s, barras).map((e) => ({ nombre: e.dibujo.nombre, tipo: e.tipo, puntos: e.puntos.map(([x, y]) => [x - c, y - c] as P2), d: e.d })),
  };
}

/** Una columna diseñada del modelo como sección dibujada: su forma, sus barras y sus fuerzas de ETABS. */
export function datosDeColumna(r: ResultadoColumna): DatosSeccionColumna {
  const q = r.seccion, a = q.armado as Record<string, number>, giro = (4 - Math.round(q.giro / 90)) % 4;
  const base: SeccionColumna = { ...seccionVacia(`${r.label} ${r.nivel}`), recubrimiento: q.rc, estribo: q.estribo };
  const forma = q.circular ? seccionForma(base, "circ", { D: q.D })
    : q.tipo === "T" ? seccionForma(base, "T", { h: a.h, bw: a.bw, bi: (a.bf - a.bw) / 2, bd: (a.bf - a.bw) / 2, ti: a.tf, td: a.tf }, giro)
    : q.tipo === "L" ? seccionForma(base, "L", { bx: a.bx, by: a.by, tx: a.tx, ty: a.ty }, giro)
    : seccionForma(base, "rect", { b: q.caja[2] - q.caja[0], h: q.caja[3] - q.caja[1] });
  const libres = q.barras.map((b) => ({ x: r4(b.x - q.caja[0]), y: r4(b.y - q.caja[1]), d: b.d }));
  const suelta: SeccionColumna = { ...forma, manual: true, fijos: forma.fijos.map(() => null), tramos: forma.tramos.map(() => []), libres };
  // Con las barras en sus caras si quedan donde estaban; si no, puestas a mano
  const enCaras = alinearYRepartir(suelta), bs = barrasDe(enCaras);
  const igual = bs.length === libres.length && libres.every((b) => bs.some((k) => k.d === b.d && distancia([k.x, k.y], [b.x, b.y]) < 0.3));
  const casos = (e: "inf" | "sup"): CargasExtremo => {
    const out = sinCargas();
    r.fuerzas?.[e].casos.forEach((c) => { if (c.caso in out || c.caso === "SZ") out[c.caso as CasoCarga] = { P: c.P, M33: c.My, M22: c.Mx, V2: c.Vx, V3: c.Vy }; });
    return out;
  };
  const seccion = igual ? enCaras : suelta, finales = barrasDe(seccion);
  const id = (n: number) => { const b = q.barras.find((k) => k.n === n); return b && finales.find((k) => distancia([k.x, k.y], [b.x - q.caja[0], b.y - q.caja[1]]) < 0.3)?.id; };
  seccion.piezas = (r.adicionales ?? []).flatMap((p) => {
    const i = id(p.i), j = id(p.j);
    return i && j && (p.tipo === "Estribo" || p.tipo === "Grapa" || p.tipo === "Rombo") ? [{ nombre: p.nombre, tipo: p.tipo, a: i, b: j, d: p.diametro }] : [];
  });
  // La separación escrita a mano en la columna; si no, la automática (la misma regla)
  return { seccion, fc: r.fc, fy: r.fy, hn: r.hn, ...(r.confinamiento?.editado ? { s: r.cortante.X.s } : {}), cargas: { inf: casos("inf"), sup: casos("sup") }, cargasEjemplo: false, ejesCruzados: !!r.ejes_cruzados };
}

// ---------------------------------------------------------------------------
// Columnas del modelo con sección no típica («P»): su contorno es el de ETABS y se arman con este editor
// ---------------------------------------------------------------------------
const PRE_MODELO = "COL|";
export const idDelModelo = (id: string): string => PRE_MODELO + id;
export const esDelModelo = (id?: string | null): boolean => !!id?.startsWith(PRE_MODELO);

/** Clave de un contorno, igual que `clave_seccion` del motor: vértices en décimas de mm desde la esquina de su caja. */
export function claveContorno(contorno: P2[]): string {
  const [x0, y0] = minimo(contorno), e = (v: number) => Math.floor(v * 100 + 0.5);
  return `P:${contorno.map(([x, y]) => `${e(x - x0)},${e(y - y0)}`).join(";")}`;
}

/** Barras que se salen del recubrimiento o se montan sobre otra. */
function barrasMalas(s: SeccionColumna, bs = barrasDe(s)): string[] {
  return bs.filter((b, i) => !dentroDe(s, [b.x, b.y]) || distanciaBorde(s, [b.x, b.y]) < alEje(s, b.d) - 0.06
    || bs.some((q, j) => j < i && distancia([q.x, q.y], [b.x, b.y]) < (q.db + b.db) / 2)).map((b) => b.id);
}

/** Paso entre propuestas: cada una lleva al menos este acero respecto de la anterior. */
const PASO_ACERO = 1.12;
const guardadas = new Map<string, SeccionColumna[]>();

/** Acero propuesto en todo el contorno, de menor a mayor cuantía (1 % a 6 %, E.060 10.9.1), con la separación libre de 7.6.3 si
 *  alguna la cumple. */
export function propuestasDe(contorno: P2[], { recubrimiento, estribo }: Pick<SeccionColumna, "recubrimiento" | "estribo">): SeccionColumna[] {
  const clave = `${claveContorno(contorno)}|${recubrimiento}|${estribo}`, ya = guardadas.get(clave);
  if (ya) return ya;
  const ds = ['Ø5/8"', 'Ø3/4"', 'Ø1"'], base = seccionPuntos({ ...seccionVacia(""), recubrimiento, estribo }, contorno), Ag = areaSeccion(base);
  const todas = ds.flatMap((esquinas, i) => [esquinas, ds[i - 1]].filter(Boolean).flatMap((caras) => [15, 20, 12, 10].map((s) => {
    let q = proponerAcero({ ...base, propuesta: { esquinas, caras, s } }), malas = barrasMalas(q);
    for (let n = 0; malas.length && n < 8; n++) { q = { ...quitarBarras(q, new Set(malas)), manual: false }; malas = barrasMalas(q); }
    const bs = barrasDe(q), As = bs.reduce((a, b) => a + areaDe(b.d), 0);
    const holgada = bs.every((b, j) => bs.every((p, k) => k <= j || distancia([p.x, p.y], [b.x, b.y]) - (p.db + b.db) / 2 >= Math.max(4, 1.5 * Math.max(p.db, b.db)) - 0.01));
    return { q, As, holgada, vale: !malas.length && bs.length >= 3 };
  }))).filter((p) => p.vale);
  const sueltas = todas.filter((p) => p.holgada), orden = (sueltas.length ? sueltas : todas).sort((a, b) => a.As - b.As);   // a igual acero, primero a 15 cm
  const en = orden.filter((p) => p.As >= 0.01 * Ag && p.As <= 0.06 * Ag), out: typeof orden = [];
  en.forEach((p) => { if (!out.length || p.As >= PASO_ACERO * out[out.length - 1].As) out.push(p); });
  // Una sección muy pequeña o muy grande: la que más se acerca
  const pocas = orden.filter((p) => p.As < 0.01 * Ag), lista = out.length ? out : pocas.length ? pocas.slice(-1) : orden.slice(0, 1);
  const r = lista.length ? lista.map((p) => p.q) : [base];
  if (guardadas.size > 300) guardadas.clear();
  guardadas.set(clave, r);
  return r;
}

/** Secciones con que se pide el diseño de una «P»: la editada de su grupo o las propuestas. */
export const seccionesLibres = (contorno: P2[], cfg: Pick<ConfiguracionColumnas, "recubrimiento" | "estribo">, ed?: EdicionLibre): SeccionColumna[] =>
  (ed && !ed.auto ? [ed.seccion] : propuestasDe(contorno, cfg));

const enMotor = new WeakMap<SeccionColumna, SeccionColumnaMotor>();
export const libreMotor = (secciones: SeccionColumna[], ed?: EdicionLibre): LibreMotor => ({
  secciones: secciones.map((s) => { let m = enMotor.get(s); if (!m) enMotor.set(s, (m = paraMotor(s))); return m; }), s: ed?.s ?? 0, ajustes: ed?.ajustes ?? {},
});

/** La sección que se ve: la editada o la propuesta. */
export const seccionVigente = (q: ResultadoLibre, ed?: EdicionLibre): SeccionColumna => (ed && !ed.auto ? ed.seccion : q.propuesta ?? q.seccion);
export const mismasBarras = (a: SeccionColumna, b: SeccionColumna): boolean => a === b || (() => {
  const p = barrasDe(a), q = barrasDe(b);
  return p.length === q.length && p.every((k, i) => k.d === q[i].d && distancia([k.x, k.y], [q[i].x, q[i].y]) < 1e-3);
})();

/** Datos del editor para una columna «P» diseñada: su sección, y hn y cargas del modelo con lo escrito a mano encima. */
export function datosDelModelo(r: ResultadoColumna, ed?: EdicionLibre): DatosSeccionColumna {
  const q = r.libre!, aj = ed?.ajustes?.[r.id] ?? {};
  const extremo = (e: "inf" | "sup"): CargasExtremo => ({ ...sinCargas(), ...structuredClone(q.cargas_modelo[e] ?? {}) });
  const delModelo = { id: r.id, seccion: r.seccion_etabs, hn: q.hn_modelo, cargas: { inf: extremo("inf"), sup: extremo("sup") } }, cargas = { inf: extremo("inf"), sup: extremo("sup") };
  const escritas = Object.keys(aj).filter((k) => k !== "hn");
  escritas.forEach((k) => { const [e, c, f] = k.split(".") as ["inf" | "sup", CasoCarga, CampoCarga]; cargas[e][c] = { ...(cargas[e][c] ?? CERO), [f]: aj[k] }; });
  return { seccion: { ...seccionVigente(q, ed), nombre: `${r.label} (${r.nivel})` }, fc: r.fc, fy: r.fy, hn: aj.hn ?? q.hn_modelo, s: ed?.s, cargas, cargasEjemplo: false, escritas, ejesCruzados: q.ejes_cruzados, delModelo };
}

/** Secciones de ejemplo: lo que se puede armar, desde una T conocida hasta un contorno por puntos. */
export function seccionesDeEjemplo(): DatosSeccionColumna[] {
  const acero = (esquinas: string, caras: string, s: number): PropuestaAcero => ({ esquinas, caras, s });
  const de = (nombre: string, propuesta: PropuestaAcero, f: (b: SeccionColumna) => SeccionColumna): DatosSeccionColumna => {
    const seccion = f({ ...seccionVacia(nombre), propuesta }), hn = 3, fc = 280;
    return { seccion, fc, fy: 4200, hn, cargas: cargasDeEjemplo(seccion, fc, hn), cargasEjemplo: true };
  };
  return [
    de("T simétrica", acero('Ø3/4"', 'Ø5/8"', 20), (b) => seccionForma(b, "T", { h: 80, bw: 30, bi: 30, ti: 30, bd: 30, td: 30 })),
    de("T asimétrica", acero('Ø3/4"', 'Ø5/8"', 18), (b) => seccionForma(b, "T", { h: 90, bw: 30, bi: 50, ti: 25, bd: 20, td: 40 })),
    de("L de dos espesores", acero('Ø3/4"', 'Ø3/4"', 20), (b) => seccionForma(b, "L", { bx: 80, ty: 25, by: 70, tx: 40 })),
    de("Cruz", acero('Ø3/4"', 'Ø5/8"', 20), (b) => seccionForma(b, "cruz")),
    de("C", acero('Ø3/4"', 'Ø5/8"', 20), (b) => seccionForma(b, "C", { h: 100, tw: 30, bs: 60, ts: 25, bi: 45, ti: 25 })),
    de("Ochavada por puntos", acero('Ø3/4"', 'Ø3/4"', 14), (b) => ({
      ...seccionPuntos(b, [[0, 0], [70, 0], [70, 35], [35, 70], [0, 70]]),
      piezas: [["t4.3", "t1.0"], ["t0.0", "t3.0"]].map(([a, c], i) => ({ nombre: `Grapa ${i + 1}`, tipo: "Grapa" as const, a, b: c, d: b.estribo })),
    })),
    de("Circular", acero('Ø3/4"', 'Ø3/4"', 16), (b) => seccionForma(b, "circ", { D: 60 })),
  ];
}
