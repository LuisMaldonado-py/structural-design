// Alineación de columnas al moverlas en planta: líneas de referencia de los demás elementos y ajuste a la más cercana.

import type { Edificio, OffsetApoyo } from "../types/beamDTO";
import { columnaFisica, deNivel, ejeFisico, huellaColumna } from "./geometria";

export interface LineaGuia {
  eje: "x" | "y";
  valor: number;
  etiqueta: string;
}

/** Caja de la columna; `xs`, `ys`: sus caras paralelas a Y y a X (en una T o L, también las de sus alas). */
export interface CajaColumna { x0: number; xc: number; x1: number; y0: number; yc: number; y1: number; xs: number[]; ys: number[] }

export interface ResultadoAlineacion {
  dx: number;
  dy: number;
  guias: LineaGuia[];
}

const TOL_ORTOGONAL = 1e-3;
const CARA_MINIMA = 0.08;         // m: los lados del polígono de una circular no son caras
const YA_ALINEADA = 5e-4;         // m
/** Paso del movimiento sin alinear, m. */
export const PASO_MOVER = 0.005;

/** Caja envolvente en planta de una columna (`xc`, `yc`: su eje). */
export function cajaColumna(c: Edificio["columnas"][number]): CajaColumna {
  const h = huellaColumna(c), xs = h.map((p) => p[0]), ys = h.map((p) => p[1]);
  const caja = { x0: Math.min(...xs), xc: c.x, x1: Math.max(...xs), y0: Math.min(...ys), yc: c.y, y1: Math.max(...ys) };
  const caras = (a: number, b: number, k: 0 | 1) => [...new Set([a, b, ...h.flatMap((p, i) => {
    const q = h[(i + 1) % h.length];
    return Math.abs(p[k] - q[k]) < TOL_ORTOGONAL && Math.hypot(p[0] - q[0], p[1] - q[1]) > CARA_MINIMA ? [p[k]] : [];
  })].map((v) => Math.round(v * 1e6) / 1e6))];
  return { ...caja, xs: caras(caja.x0, caja.x1, 0), ys: caras(caja.y0, caja.y1, 1) };
}

/** Ejes de grilla y, de los elementos del nivel, sus caras y ejes. Las vigas y muros inclinados no aportan líneas. */
export function lineasDeAlineacion(ed: Edificio, nivel: string, idColumna: string, offs: Record<string, OffsetApoyo>): LineaGuia[] {
  const lineas: LineaGuia[] = ed.ejes.map((e) => ({ eje: e.orientacion === "X" ? "x" : "y", valor: e.coordenada, etiqueta: `Eje ${e.nombre}` }));
  /** Elemento recto: su eje y sus dos caras, si es paralelo a X o a Y. */
  const recto = (x1: number, y1: number, x2: number, y2: number, ancho: number, nombre: string) => {
    const eje = Math.abs(x2 - x1) < TOL_ORTOGONAL ? "x" : Math.abs(y2 - y1) < TOL_ORTOGONAL ? "y" : null;
    if (!eje) return;
    const c = eje === "x" ? x1 : y1;
    lineas.push({ eje, valor: c, etiqueta: `Eje ${nombre}` }, { eje, valor: c - ancho / 2, etiqueta: `Cara ${nombre}` }, { eje, valor: c + ancho / 2, etiqueta: `Cara ${nombre}` });
  };
  ed.vigas.filter((v) => v.nivel === nivel).forEach((v) => recto(...ejeFisico(v.x1, v.y1, v.x2, v.y2, v.excentricidad), v.b / 100, `V-${v.eje}`));
  (ed.vigas_secundarias ?? []).filter((s) => s.nivel === nivel).forEach((s) => recto(...ejeFisico(s.x1, s.y1, s.x2, s.y2, s.excentricidad), s.b / 100, s.label));
  ed.placas.filter((p) => deNivel(p, nivel)).forEach((p) => recto(p.x1, p.y1, p.x2, p.y2, p.espesor, p.label));
  ed.columnas.filter((c) => c.id !== idColumna && deNivel(c, nivel)).forEach((c) => {
    const o = offs[c.id] ?? { dx: 0, dy: 0 };
    const k = cajaColumna(columnaFisica(c, o));
    lineas.push({ eje: "x", valor: k.xc, etiqueta: `Eje ${c.label}` }, { eje: "x", valor: k.x0, etiqueta: `Cara ${c.label}` }, { eje: "x", valor: k.x1, etiqueta: `Cara ${c.label}` },
      { eje: "y", valor: k.yc, etiqueta: `Eje ${c.label}` }, { eje: "y", valor: k.y0, etiqueta: `Cara ${c.label}` }, { eje: "y", valor: k.y1, etiqueta: `Cara ${c.label}` });
  });
  return lineas;
}

/**
 * Ajusta el desplazamiento (dx, dy) para que una cara o el eje de la columna coincida con la línea más cercana dentro
 * de `tol` (m). Cada dirección se alinea por separado; a igual distancia gana la que coincida con el eje de la columna.
 * Movida más de `quieto` (m) en una dirección, ya no la retiene la línea en la que estaba: busca la más cercana hacia ese
 * lado, aunque esté a milímetros. Sin línea cerca, se mueve de 0.5 en 0.5 cm.
 */
export function alinear(caja: CajaColumna, dx: number, dy: number, lineas: LineaGuia[], tol: number, quieto: number): ResultadoAlineacion {
  const ajustar = (eje: "x" | "y", d: number, refs: [number, string][]) => {
    let mejor: { d: number; dist: number; guia: LineaGuia } | null = null;
    lineas.filter((l) => l.eje === eje).forEach((l) => refs.forEach(([ref, parte]) => {
      const salto = l.valor - ref, movida = Math.abs(d) > quieto;
      if (movida && (Math.abs(salto) < YA_ALINEADA || salto * d < 0)) return;
      // Una línea tan cerca que no se distingue a este zoom es la primera que toma al empezar a moverla
      const dist = movida && Math.abs(salto) <= quieto ? Math.max(0, Math.abs(d) - 2 * quieto) : Math.abs(d - salto);
      if (dist <= tol && (!mejor || dist < mejor.dist - 1e-9 || (dist < mejor.dist + 1e-9 && Math.abs(salto) < Math.abs(mejor.d) - 1e-9))) {
        mejor = { d: salto, dist, guia: { ...l, etiqueta: `${parte} → ${l.etiqueta}` } };
      }
    }));
    return mejor as { d: number; dist: number; guia: LineaGuia } | null;
  };
  const ax = ajustar("x", dx, [[caja.xc, "Eje"], ...caja.xs.map((v): [number, string] => [v, "Cara"])]);
  const ay = ajustar("y", dy, [[caja.yc, "Eje"], ...caja.ys.map((v): [number, string] => [v, "Cara"])]);
  const libre = (d: number) => (Math.abs(d) > quieto ? Math.round(d / PASO_MOVER) * PASO_MOVER : 0);
  return { dx: ax ? ax.d : libre(dx), dy: ay ? ay.d : libre(dy), guias: [ax?.guia, ay?.guia].filter(Boolean) as LineaGuia[] };
}
