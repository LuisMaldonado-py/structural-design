// Cimiento corrido de un muro de albañilería del primer piso en planta: centrado bajo el muro o excéntrico (perimetral,
// en el lindero). Una sola regla para la planta del modelo, el plano de cimentación, sus cortes y el 3D.
//
// Excéntrico, como el corte «LATERAL» de Luis: el borde del cimiento en el lindero, la junta sísmica entre el lindero y
// la cara del muro, y el resto del ancho hacia adentro. El ancho es el del diseño (presión uniforme: el momento de la
// excentricidad lo toman el sobrecimiento y el piso; ver docs/albanileria/ALBANILERIA_NOTAS.md).
// En metros, coordenadas de la planta. `lado`: de qué lado del muro está el lindero, +1 hacia +Y en un muro en X y
// hacia +X en un muro en Y (−1 al revés): no depende del sentido en que se dibujó el muro.
import type { P2 } from "./piezasTransversales";
import type { MuroAlb } from "../types/albanileriaDTO";
import { tramoEnFranja } from "./geometria";

/** Junta sísmica entre el lindero y la cara del muro (m), como sus cortes. */
export const JUNTA_LINDERO = 0.05;

/** Clave del eje de un muro: su dirección y su coordenada transversal al centímetro («X|12.35»). Los muros alineados
 *  de un mismo eje comparten cimiento corrido y se editan juntos. */
export function ejeMuro(m: Pick<MuroAlb, "direccion" | "eje">): string {
  const [x1, y1, x2, y2] = m.eje;
  return `${m.direccion}|${(m.direccion === "X" ? (y1 + y2) / 2 : (x1 + x2) / 2).toFixed(2)}`;
}

/** Normal del muro hacia +Y (muro en X) o hacia +X (muro en Y): el sentido de `lado` = +1. */
export const normalMuro = (m: Pick<MuroAlb, "direccion">): P2 => (m.direccion === "X" ? [0, 1] : [1, 0]);

/** Desplazamiento del centro del cimiento respecto del eje del muro, sobre `normalMuro` (m): 0 si va centrado. */
export function excentricidad(b: number, t: number, lado: 1 | -1 | 0 | undefined): number {
  return lado ? -lado * Math.max(b / 2 - t / 2 - JUNTA_LINDERO, 0) : 0;
}

/** Lado del lindero del cimiento de un muro (0: centrado). */
export const ladoLindero = (m: Pick<MuroAlb, "direccion" | "eje">, linderos: Record<string, 1 | -1>): 1 | -1 | 0 =>
  linderos[ejeMuro(m)] ?? 0;

/** El muro de cara exterior a cara exterior de sus columnas extremas, donde están de verdad (punto de inserción de ETABS o
 *  movidas a mano): el diseño lo mide desde los nudos. `huella`: la de una columna del modelo por su id. Con él se dibujan el
 *  muro, el sobrecimiento, la solera y el cimiento corrido, en planta y en 3D; el diseño no cambia. */
export function muroFisico(m: MuroAlb, huella: (id: string) => P2[] | undefined): MuroAlb {
  const [x1, y1, x2, y2] = m.eje, Le = Math.hypot(x2 - x1, y2 - y1) || 1, u: P2 = [(x2 - x1) / Le, (y2 - y1) / Le];
  const tramos = m.columnas.map((c) => { const h = c.id_modelo ? huella(c.id_modelo) : undefined; return h ? tramoEnFranja(h, [x1, y1], u, m.t / 2) : null; });
  let a = 0, b = m.L;
  m.columnas.forEach((c, i) => {
    const q = tramos[i];
    if (!c.extrema || !q) return;
    if (c.s < m.L / 2) a = q[0]; else b = q[1];
  });
  if (b - a < 0.1) return m;
  // `eje` mide Le (el L de un muro ajustado a mano puede ser otro): cada extremo se corre lo suyo
  const fin = Le + b - m.L;
  return { ...m, L: b - a, eje: [x1 + u[0] * a, y1 + u[1] * a, x1 + u[0] * fin, y1 + u[1] * fin],
    columnas: m.columnas.map((c, i) => { const q = tramos[i]; return q ? { ...c, s: (q[0] + q[1]) / 2 - a, D: (q[1] - q[0]) * 100 } : { ...c, s: c.s - a }; }) };
}

/** Lo que puede sobresalir la columna del extremo más allá del cimiento o la zapata que la recibe (m). */
const SOBRESALE = 0.30;

/** Huella del cimiento corrido de cada muro (id), con sus muros físicos (muroFisico) y las zapatas. En un extremo libre
 *  sobresale de la columna lo que a los lados del muro, (b − t)/2; donde llega a otro cimiento termina en el borde
 *  exterior de ese, y donde la columna tiene zapata, en el de la zapata: nada asoma por el otro lado. */
export function huellasCimientos(muros: MuroAlb[], linderos: Record<string, 1 | -1>, zapatas: { x0: number; y0: number; x1: number; y1: number }[] = []): Map<string, HuellaCimiento> {
  const TOL = 0.02, ms = muros.filter((m) => m.cimiento);
  const recto = (m: MuroAlb) => Math.min(Math.abs(m.eje[2] - m.eje[0]), Math.abs(m.eje[3] - m.eje[1])) < TOL;   // con X o Y
  const caja = (pz: P2[]) => ({ x0: Math.min(...pz.map((q) => q[0])), y0: Math.min(...pz.map((q) => q[1])), x1: Math.max(...pz.map((q) => q[0])), y1: Math.max(...pz.map((q) => q[1])) });
  const cajas = ms.map((m) => ({ m, k: caja(huellaCimiento(m, m.cimiento!.b, linderos, (m.cimiento!.b - m.t) / 2).pz) }));
  return new Map(ms.map((m) => {
    const b = m.cimiento!.b, libre = Math.max((b - m.t) / 2, 0), i = m.direccion === "X" ? 0 : 1;
    const extremo = (q: P2, otro: P2): number => {
      const s = Math.sign(q[i] - otro[i]) || 1;
      // De la cara de la columna al borde de la caja que recibe el extremo (0 si la columna lo sobrepasa; null: no llega a ella)
      const borde = (k: { x0: number; y0: number; x1: number; y1: number }): number | null => {
        const [c0, c1, t0, t1] = i ? [k.y0, k.y1, k.x0, k.x1] : [k.x0, k.x1, k.y0, k.y1], t = q[1 - i];
        const mas = (s > 0 ? c1 : -c0) - s * q[i], menos = s * q[i] - (s > 0 ? c0 : -c1);
        return t >= t0 - TOL && t <= t1 + TOL && menos >= -TOL && mas >= -SOBRESALE ? Math.max(mas, 0) : null;
      };
      if (!recto(m)) return libre;
      const cruces = cajas.filter((c) => c.m.direccion !== m.direccion && recto(c.m)).map((c) => borde(c.k)).filter((v): v is number => v !== null);
      const zaps = zapatas.map(borde).filter((v): v is number => v !== null);
      return Math.min(cruces.length ? Math.max(...cruces) : libre, ...zaps);
    };
    const [x1, y1, x2, y2] = m.eje;
    return [m.id, huellaCimiento(m, b, linderos, [extremo([x1, y1], [x2, y2]), extremo([x2, y2], [x1, y1])])];
  }));
}

export interface HuellaCimiento { pz: P2[]; e: number; n: P2; lado: 1 | -1 | 0 }

/** Huella del cimiento corrido de un muro: rectángulo de ancho b, alargado `extra` en cada extremo (o [inicial, final]) y
 *  corrido según su lindero; `e`: su excentricidad sobre `n` (normalMuro). */
export function huellaCimiento(m: Pick<MuroAlb, "direccion" | "eje" | "t">, b: number, linderos: Record<string, 1 | -1>, extra: number | [number, number] = 0): HuellaCimiento {
  const [i0, i1] = typeof extra === "number" ? [extra, extra] : extra;
  const [x1, y1, x2, y2] = m.eje, L = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / L, uy = (y2 - y1) / L;
  const lado = ladoLindero(m, linderos), e = excentricidad(b, m.t, lado), [nx, ny] = normalMuro(m);
  const a: P2 = [x1 - ux * i0 + nx * e, y1 - uy * i0 + ny * e], c: P2 = [x2 + ux * i1 + nx * e, y2 + uy * i1 + ny * e];
  const hx = (nx * b) / 2, hy = (ny * b) / 2;
  return { pz: [[a[0] + hx, a[1] + hy], [c[0] + hx, c[1] + hy], [c[0] - hx, c[1] - hy], [a[0] - hx, a[1] - hy]], e, n: [nx, ny], lado };
}
