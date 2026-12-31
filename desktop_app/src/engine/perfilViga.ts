// Vigas acarteladas: peralte y fondo en cada abscisa de un tramo. La cara superior es recta y el fondo sube donde el peralte
// baja. Una sola fuente para el detallado, la memoria, el plano, el 3D y las capacidades (motor: VigaContinua.subida_fondo y
// trazo_fondo; plano: autocad_continuo_engine.fondo_tramo). En un tramo de sección constante todo queda como siempre.
import { formatoCota } from "../lib/geometria";
import type { ApoyoRender, TramoRender } from "../types/beamDTO";

type Tramo = Pick<TramoRender, "x_inicio" | "x_fin" | "h_cm" | "b_cm"> & { perfil?: number[][] };
type Viga = { apoyos_render: Pick<ApoyoRender, "x_inicio" | "x_fin">[]; tramos_render: Tramo[] };

const interpolar = (p: number[][], x: number, j: 1 | 2): number => {
  if (x <= p[0][0]) return p[0][j];
  for (let i = 1; i < p.length; i++) {
    if (x <= p[i][0]) { const d = p[i][0] - p[i - 1][0]; return d < 1e-9 ? p[i][j] : p[i - 1][j] + ((p[i][j] - p[i - 1][j]) * (x - p[i - 1][0])) / d; }
  }
  return p[p.length - 1][j];
};

export const esCartela = (t: { perfil?: number[][] } | undefined): boolean => !!t?.perfil?.length;
/** Peralte (cm) en una abscisa del tramo. */
export const hEn = (t: Tramo, x: number): number => (esCartela(t) ? interpolar(t.perfil!, x, 1) : t.h_cm);
/** Ancho (cm) en una abscisa del tramo. */
export const bEn = (t: Tramo, x: number): number => (esCartela(t) ? interpolar(t.perfil!, x, 2) : t.b_cm);
/** Cuánto sube el fondo (m) en x respecto al del mayor peralte del tramo. */
export const subidaTramo = (t: Tramo, x: number): number => (esCartela(t) ? (t.h_cm - hEn(t, x)) / 100 : 0);

/** Sección de cálculo de un tramo en una abscisa: la misma si es constante. */
export const seccionEn = <S extends { b: number; h: number }>(s: S, t: Tramo | undefined, x: number): S =>
  (t && esCartela(t) ? { ...s, b: bEn(t, x), h: hEn(t, x) } : s);

/** Subida del fondo (m) en una abscisa de la viga; dentro de un apoyo, la de la cara de la cartela que llega a él. */
export function subidaFondo(p: Viga, x: number): number {
  const t = p.tramos_render.find((q) => esCartela(q) && x >= q.x_inicio - 1e-9 && x <= q.x_fin + 1e-9);
  if (t) return subidaTramo(t, x);
  const i = p.apoyos_render.findIndex((a) => x >= a.x_inicio - 1e-9 && x <= a.x_fin + 1e-9);
  if (i < 0) return 0;
  const izq = p.tramos_render[i - 1], der = p.tramos_render[i];
  return Math.max(0, izq ? subidaTramo(izq, izq.x_fin) : 0, der ? subidaTramo(der, der.x_inicio) : 0);
}

/** Puntos [x, subida] de una barra inferior entre x0 y x1: sus extremos y los quiebres del fondo. */
export function trazoFondo(p: Viga, x0: number, x1: number): [number, number][] {
  const xs = [x0, ...p.tramos_render.flatMap((t) => (esCartela(t) ? t.perfil!.map((q) => q[0]).filter((x) => x > x0 + 1e-6 && x < x1 - 1e-6) : [])), x1];
  return [...new Set(xs)].sort((a, b) => a - b).map((x) => [x, subidaFondo(p, x)]);
}

/** Tramo recto de una barra entre x0 y x1 que en `x0` está a la altura `y0`: la inferior sigue el fondo. */
export function trazoBarra(p: Viga, cara: "sup" | "inf", x0: number, x1: number, y0: number): number[][] {
  if (cara === "sup" || !p.tramos_render.some(esCartela)) return [[x0, y0], [x1, y0]];
  const t = trazoFondo(p, x0, x1);
  return t.map(([x, s]) => [x, y0 + s - t[0][1]]);
}

/** Lo que mide de más (m) una barra inferior entre x0 y x1 por la pendiente del fondo. */
export function largoInclinado(p: Viga, cara: "sup" | "inf", x0: number, x1: number): number {
  if (cara === "sup" || !p.tramos_render.some(esCartela)) return 0;
  const t = trazoFondo(p, x0, x1);
  return t.slice(1).reduce((s, b, i) => s + Math.hypot(b[0] - t[i][0], b[1] - t[i][1]) - (b[0] - t[i][0]), 0);
}

/** Contorno inferior del tramo [x, y] (m), de izquierda a derecha. */
export const fondoTramo = (t: Tramo & { y_fondo: number }): number[][] =>
  (esCartela(t) ? t.perfil!.map((q) => [q[0], t.y_fondo + (t.h_cm - q[1]) / 100]) : [[t.x_inicio, t.y_fondo], [t.x_fin, t.y_fondo]]);

/** El perfil llevado a otras caras (modelo físico): la cartela va de cara a cara. */
export function perfilEn(t: Tramo, x0: number, x1: number): number[][] | undefined {
  if (!esCartela(t)) return t.perfil;
  const L = t.x_fin - t.x_inicio || 1;
  return t.perfil!.map(([x, h, b]) => [x0 + ((x - t.x_inicio) / L) * (x1 - x0), h, b]);
}

/** Peralte para rótulos (m): «.70» o, en una cartela, «.20/.70» de izquierda a derecha. */
export const textoPeralte = (t: Tramo): string => {
  const m = (h: number) => formatoCota(h / 100);
  return esCartela(t) ? [...new Set([m(hEn(t, t.x_inicio)), m(hEn(t, t.x_fin))])].join("/") : m(t.h_cm);
};
