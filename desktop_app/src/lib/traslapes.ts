// Traslapes del acero longitudinal de vigas (una sola regla para el despiece del detallado y el plano de AutoCAD).
//
// Longitud T: la tabla de longitudes de traslape por diámetro y f'c (175, 210, 280 kgf/cm²), 1.3·ld de una barra con
// ψt = 1 redondeado a 5 cm. Clase A (T) solo si se escalona en mitades separadas una longitud de empalme y el As colocado
// es al menos el doble del requerido (E.060 Tabla 12.3); si no, clase B: T en barras inferiores y 1.3·T en superiores.
// Ø1" y mayores: empalme mecánico (también en columnas).
//
// Zonas donde no se traslapa (detalles «Traslapes en vigas…»):
// - viga sísmica y viga de cimentación: los nudos y 2H desde cada cara (E.060 21.5.2.3); en la viga sísmica el acero
//   superior solo en el tercio central;
// - viga no sísmica o losa: el acero superior a L/4 de cada apoyo, el inferior en el tercio central del vano.
// Solo las barras de más de 9 m (longitud comercial) llevan traslape; cada empalme va lo más lejos posible del inicio
// de la pieza sin pasar los 9 m y fuera de esas zonas, que no se dibujan: solo se dibuja dónde se empalma. Con dos o más
// barras se escalonan en dos grupos (gruposTraslape).

import { asRequerido } from "./norma";
import { peralteEfectivo, seccionesDePayload } from "../engine/capacidad";
import type { BarraDespiece, EstriboRender, PayloadDiseno } from "../types/beamDTO";

export const LONGITUD_COMERCIAL = 9.0;          // m
const FC_TABLA = [175, 210, 280];
/** cm por f'c 175 / 210 / 280; null: no se traslapa (empalme mecánico). */
const TABLA_T: Record<string, [number, number, number] | null> = {
  "6mm": [35, 30, 30], "8mm": [45, 40, 35], '3/8"': [50, 45, 40], "12mm": [65, 60, 50], '1/2"': [65, 60, 55],
  '5/8"': [85, 75, 65], '3/4"': [100, 90, 80], '1"': null, '1 3/8"': null,
};

/** T (m) de clase A para un diámetro y un f'c; 245 se interpola, 350 toma la de 280; null: empalme mecánico. */
export function longitudTraslape(diametro: string, fc: number): number | null {
  const fila = TABLA_T[diametro.replace(/^Ø/, "").trim()];
  if (!fila) return null;
  const f = Math.min(Math.max(fc, FC_TABLA[0]), FC_TABLA[2]);
  const i = f <= FC_TABLA[1] ? 0 : 1;
  const t = fila[i] + ((fila[i + 1] - fila[i]) * (f - FC_TABLA[i])) / (FC_TABLA[i + 1] - FC_TABLA[i]);
  return Math.ceil(t / 5 - 1e-9) * 5 / 100;
}

export type TipoViga = "sismica" | "no_sismica" | "cimentacion";
export interface Apoyo { x_inicio: number; x_fin: number }
export interface Traslape { x0: number; x1: number; T: number; claseB: boolean; escalonado: boolean }
export interface ResultadoTraslapes { traslapes: Traslape[]; aviso: string | null }

/** Intervalos [a, b] donde la cara `cara` no admite traslape. */
export function zonasProhibidas(apoyos: Apoyo[], H: number, cara: "sup" | "inf", tipo: TipoViga): [number, number][] {
  const out: [number, number][] = [];
  if (tipo !== "no_sismica") {
    // Nudos y 2H desde cada cara (E.060 21.5.2.3); en vigas sísmicas el acero superior, además, en el tercio central
    apoyos.forEach((a, i) => {
      const Li = i > 0 ? a.x_inicio - apoyos[i - 1].x_fin : 0, Ld = i < apoyos.length - 1 ? apoyos[i + 1].x_inicio - a.x_fin : 0;
      const sup = tipo === "sismica" && cara === "sup";
      out.push([a.x_inicio - Math.max(2 * H, sup ? Li / 3 : 0), a.x_fin + Math.max(2 * H, sup ? Ld / 3 : 0)]);
    });
    return out;
  }
  apoyos.forEach((a, i) => {
    const Li = i > 0 ? a.x_inicio - apoyos[i - 1].x_fin : 0, Ld = i < apoyos.length - 1 ? apoyos[i + 1].x_inicio - a.x_fin : 0;
    out.push(cara === "sup" ? [a.x_inicio - Li / 4, a.x_fin + Ld / 4] : [a.x_inicio, a.x_fin]);
    if (cara === "inf" && i < apoyos.length - 1) out.push([a.x_fin + Ld / 3, a.x_fin + (2 * Ld) / 3]);
  });
  return out;
}

/**
 * Separación de estribos en la longitud de un traslape (m), como los detalles «Estribos @ .15 en traslape»: en vigas
 * sísmicas, estribos cerrados a no más de d/4 ni 15 cm (E.060 21.5.2.3), redondeado hacia abajo a 2.5 cm; en vigas no
 * sísmicas y de cimentación, .15. `d`: peralte efectivo (m).
 */
export function sEstribosTraslape(tipo: TipoViga, d: number): number {
  return tipo === "sismica" ? Math.floor(Math.min(d / 4, 0.15) / 0.025 + 1e-9) * 0.025 : 0.15;
}

const choca = (a: number, b: number, zonas: [number, number][]) => zonas.some(([z0, z1]) => a < z1 - 1e-6 && b > z0 + 1e-6);

type BarraTraslape = Pick<BarraDespiece, "x_inicio" | "x_fin" | "longitud_total" | "gancho_inicio" | "gancho_fin" | "diametro" | "cantidad">;

/** Empalmes de x0 a x1 avanzando desde x0: cada pieza llega lo más lejos posible sin pasar los 9 m (con sus ganchos) y su
 *  empalme [fin − T, fin] queda fuera de `zonas`. null: no hay dónde. */
function colocar(x0: number, x1: number, g0: number, g1: number, T: number, zonas: [number, number][]): [number, number][] | null {
  const out: [number, number][] = [];
  let inicio = x0, gancho0 = g0;
  for (let guarda = 0; guarda < 20; guarda++) {
    if (x1 - inicio + gancho0 + g1 <= LONGITUD_COMERCIAL + 1e-6) return out;
    let fin = Math.min(inicio + LONGITUD_COMERCIAL - gancho0, x1 - 0.05);
    while (fin - T > inicio + 0.05 && choca(fin - T, fin, zonas)) fin -= 0.05;
    if (fin - T <= inicio + 0.05) return null;
    out.push([Math.round((fin - T) * 1000) / 1000, Math.round(fin * 1000) / 1000]);
    inicio = fin - T;
    gancho0 = 0;
  }
  return out;
}

/** Lo mismo avanzando desde x1 hacia x0 (el segundo grupo de un escalonado). */
function colocarDesdeFin(x0: number, x1: number, g0: number, g1: number, T: number, zonas: [number, number][]): [number, number][] | null {
  const r = colocar(-x1, -x0, g1, g0, T, zonas.map(([a, b]) => [-b, -a] as [number, number]));
  return r && r.map(([a, b]) => [-b, -a] as [number, number]).reverse();
}

/** Una pieza de una barra empalmada: de x0 a x1, con su longitud de corte (con los ganchos de sus extremos). */
export interface PiezaTraslape { x0: number; x1: number; L: number }
/** Grupo de barras de una misma barra del despiece que se empalman en los mismos puntos. */
export interface GrupoTraslape { cantidad: number; traslapes: Traslape[]; piezas: PiezaTraslape[] }

function grupo(b: BarraTraslape, cantidad: number, puntos: [number, number][], T: number, claseB: boolean, escalonado = !claseB): GrupoTraslape {
  const traslapes = puntos.map(([x0, x1]) => ({ x0, x1, T, claseB, escalonado }));
  const bordes = [b.x_inicio, ...puntos.flatMap(([a, c]) => [c, a]), b.x_fin];          // fin de cada pieza, inicio de la siguiente
  const piezas: PiezaTraslape[] = [];
  for (let k = 0; k + 1 < bordes.length; k += 2) {
    const x0 = bordes[k], x1 = bordes[k + 1];
    const L = x1 - x0 + (k === 0 ? b.gancho_inicio : 0) + (k + 2 === bordes.length ? b.gancho_fin : 0);
    piezas.push({ x0, x1, L: Math.ceil(L / 0.05 - 1e-6) * 0.05 });                // longitud de corte: múltiplo superior de 5 cm
  }
  return { cantidad, traslapes, piezas };
}

/**
 * Empalmes de una barra de más de 9 m (E.060 12.15, Tabla 12.3). Con dos o más barras se escalonan: un grupo se empalma
 * avanzando desde el inicio y el otro desde el final, separados al menos una longitud de empalme (así no más del 50 %
 * queda en la longitud de un empalme). Es clase A (T) si además el As colocado es al menos el doble del requerido en la
 * zona (`relacion`) y cada grupo es la mitad de las barras; si no, clase B. Una sola barra, o si no hay cómo escalonar,
 * se empalma toda en el mismo punto: clase B. La T de la tabla ya es 1.3·ld de una barra inferior (ψt = 1, clase B); en
 * las superiores es 1.0·ld (ψt = 1.3) y la clase B es 1.3·T. `aviso`: Ø1" y mayores (empalme mecánico) o sin dónde
 * traslapar; no se dibuja.
 */
export function gruposTraslape(b: BarraTraslape, zonas: [number, number][], fc: number,
                               relacion?: (x0: number, x1: number) => number, superior = true): { grupos: GrupoTraslape[]; aviso: string | null } {
  if (b.longitud_total <= LONGITUD_COMERCIAL + 1e-6) return { grupos: [], aviso: null };
  const T0 = longitudTraslape(b.diametro, fc);
  if (T0 === null) return { grupos: [], aviso: `Ø${b.diametro.replace(/^Ø/, "")} de ${b.longitud_total.toFixed(2)} m: empalme mecánico` };
  const TB = superior ? Math.ceil((1.3 * T0) / 0.05 - 1e-9) * 0.05 : T0;
  // Los empalmes del otro grupo no entran a menos de una longitud de empalme de los del primero
  const separados = (ps: [number, number][], T: number) => ps.map(([a, c]) => [a - T, c + T] as [number, number]);
  const escalonar = (T: number) => {
    const p1 = colocar(b.x_inicio, b.x_fin, b.gancho_inicio, b.gancho_fin, T, zonas);
    const p2 = p1 && colocarDesdeFin(b.x_inicio, b.x_fin, b.gancho_inicio, b.gancho_fin, T, [...zonas, ...separados(p1, T)]);
    return p1 && p2 ? [p1, p2] as const : null;
  };
  if (b.cantidad >= 2) {
    const n1 = Math.ceil(b.cantidad / 2);
    const a = escalonar(T0);
    const mitades = b.cantidad % 2 === 0;
    if (a && mitades && (!relacion || [...a[0], ...a[1]].every(([x0, x1]) => relacion(x0, x1) >= 2 - 1e-6))) {
      return { grupos: [grupo(b, n1, a[0], T0, false), grupo(b, b.cantidad - n1, a[1], T0, false)], aviso: null };
    }
    const q = TB === T0 ? a : escalonar(TB);
    if (q) return { grupos: [grupo(b, n1, q[0], TB, true, true), grupo(b, b.cantidad - n1, q[1], TB, true, true)], aviso: null };
  }
  const p = colocar(b.x_inicio, b.x_fin, b.gancho_inicio, b.gancho_fin, TB, zonas);
  if (!p) return { grupos: [], aviso: `Barra de ${b.longitud_total.toFixed(2)} m: no hay dónde traslapar` };
  return { grupos: [grupo(b, b.cantidad, p, TB, true)], aviso: null };
}

/** Todos los empalmes de la barra (de todos sus grupos). */
export function traslapesBarra(b: BarraTraslape, zonas: [number, number][], fc: number,
                               relacion?: (x0: number, x1: number) => number): ResultadoTraslapes {
  const r = gruposTraslape(b, zonas, fc, relacion);
  return { traslapes: r.grupos.flatMap((g) => g.traslapes), aviso: r.aviso };
}

/**
 * Piezas de la polilínea de una barra partida en sus traslapes: cada pieza llega al final de su traslape y la siguiente
 * empieza al inicio, corrida `desfase` hacia el interior de la viga para que se vean las dos barras superpuestas.
 */
export function piezasConTraslapes(geo: number[][], traslapes: Traslape[], cara: "sup" | "inf", desfase = 0.02): number[][][] {
  if (!traslapes.length) return [geo];
  const recortar = (a: number, b: number, dy: number): number[][] => {
    const pts: number[][] = [];
    for (let i = 0; i < geo.length; i++) {
      const [x, y] = geo[i];
      if (x >= a - 1e-9 && x <= b + 1e-9) pts.push([x, y + dy]);
      const sig = geo[i + 1];
      if (!sig || Math.abs(sig[0] - x) < 1e-9) continue;
      for (const c of [a, b]) {
        if ((x - c) * (sig[0] - c) < 0) pts.push([c, y + ((sig[1] - y) * (c - x)) / (sig[0] - x) + dy]);
      }
    }
    return pts;                                    // en el orden del recorrido (los ganchos son verticales)
  };
  const xs = geo.map((q) => q[0]), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const dy = cara === "sup" ? -desfase : desfase;
  return traslapes.map((t, k) => recortar(k === 0 ? x0 : traslapes[k - 1].x0, t.x1, k % 2 ? dy : 0))
    .concat([recortar(traslapes[traslapes.length - 1].x0, x1, traslapes.length % 2 ? dy : 0)]);
}

/** Lo que una barra mide de más (m) entre dos abscisas por sus partes inclinadas (los ganchos, verticales, no cuentan). */
export function largoDeMas(geo: number[][], x0: number, x1: number): number {
  return geo.slice(1).reduce((s, b, i) => {
    const a = geo[i], dx = b[0] - a[0], dentro = Math.min(b[0], x1) - Math.max(a[0], x0);
    return dx > 1e-6 && dentro > 0 ? s + dentro * (Math.hypot(dx, b[1] - a[1]) / dx - 1) : s;
  }, 0);
}

/** Despiece con sus traslapes: cada barra lleva sus grupos (escalonado), todos sus empalmes y sus piezas a dibujar. */
export function aplicarTraslapes(barras: BarraDespiece[], apoyos: Apoyo[], H: number, fc: number, tipo: TipoViga,
                                 relacion?: (cara: "sup" | "inf", x0: number, x1: number) => number): BarraDespiece[] {
  const zonas = { sup: zonasProhibidas(apoyos, H, "sup", tipo), inf: zonasProhibidas(apoyos, H, "inf", tipo) };
  return barras.map((b) => {
    const cara = b.cara === "sup" ? "sup" : "inf";
    const r = gruposTraslape(b, zonas[cara], fc, relacion && ((x0, x1) => relacion(cara, x0, x1)), cara === "sup");
    if (!r.grupos.length && !r.aviso) return b;
    // La inferior de una cartela mide por su pendiente
    r.grupos.forEach((g) => g.piezas.forEach((q, k) => {
      const extra = largoDeMas(b.geometria_svg, q.x0, q.x1);
      if (extra > 1e-4) q.L = Math.ceil((q.x1 - q.x0 + extra + (k === 0 ? b.gancho_inicio : 0) + (k === g.piezas.length - 1 ? b.gancho_fin : 0)) / 0.05 - 1e-6) * 0.05;
    }));
    return { ...b, grupos_traslape: r.grupos, traslapes: r.grupos.flatMap((g) => g.traslapes),
      piezas_svg: r.grupos.flatMap((g) => piezasConTraslapes(b.geometria_svg, g.traslapes, cara)), aviso_traslape: r.aviso };
  });
}

/** Datos de traslape de un pórtico: apoyos (caras), peralte, f'c y si la viga es sísmica (según su sistema). */
export function datosTraslape(p: PayloadDiseno, fc = 210): { apoyos: Apoyo[]; H: number; fc: number; tipo: TipoViga } {
  const gg = p.geometria_global;
  return {
    apoyos: p.apoyos_render.map((a) => ({ x_inicio: a.x_inicio, x_fin: a.x_fin })),
    H: gg.altura_maxima - gg.y_fondo_min, fc,
    tipo: p.viga.config.sistema_estructural === "no_sismica" ? "no_sismica" : "sismica",
  };
}

/** Despiece de un pórtico con sus traslapes (para el detallado y el plano). */
export function despieceConTraslapes(barras: BarraDespiece[], p: PayloadDiseno, fc = 210): BarraDespiece[] {
  const d = datosTraslape(p, fc);
  return aplicarTraslapes(barras, d.apoyos, d.H, d.fc, d.tipo, relacionAsEmpalme(p, barras));
}

/** As colocado / As requerido por la envolvente de diseño en la zona de un empalme [x0, x1] (lo menor, cada 5 cm),
 *  para la Tabla 12.3 de la E.060. Sin curvas de diseño, 0 (clase B). */
export function relacionAsEmpalme(p: PayloadDiseno, barras: BarraDespiece[]): (cara: "sup" | "inf", x0: number, x1: number) => number {
  const secs = seccionesDePayload(p), cfg = p.viga.config;
  return (cara, x0, x1) => {
    let peor = Infinity;
    for (let x = x0; x <= x1 + 1e-9; x += 0.05) {
      const c = p.curvas_analiticas?.find((q) => q.x_global[0] - 1e-6 <= x && x <= q.x_global[q.x_global.length - 1] + 1e-6);
      if (!c) continue;
      const xs = c.x_global, Mu = cara === "sup" ? c.Mu_neg : c.Mu_pos;
      let i = xs.findIndex((v) => v >= x);
      i = i <= 0 ? 0 : i;
      const j = Math.max(0, i - 1), f = xs[i] - xs[j] > 1e-9 ? (x - xs[j]) / (xs[i] - xs[j]) : 0;
      const M = Math.abs(Mu[j] + (Mu[i] - Mu[j]) * f);
      const s = secs[c.tramo_idx];
      const en = barras.filter((b) => (b.cara === "sup" ? "sup" : "inf") === cara && b.x_inicio - 1e-6 <= x && x <= b.x_fin + 1e-6);
      const As = en.reduce((a, b) => a + b.area, 0);
      const req = s ? asRequerido(M, s.b, peralteEfectivo(cfg, s, 1.91, 1), s.fc, s.fy) : NaN;
      if (!Number.isFinite(req)) return 0;
      if (req > 1e-6) peor = Math.min(peor, As / req);
    }
    return peor;
  };
}

/** Estribos de cada tramo con la separación en sus traslapes (`s_traslape`), cuando un empalme cae en el tramo y esa
 *  separación es menor que la del resto: el rótulo de estribos dice «(@.10 en traslape)». */
export function estribosConTraslape<E extends EstriboRender>(estribos: E[], barras: BarraDespiece[], p: PayloadDiseno, fc = 210): E[] {
  const tipo = datosTraslape(p, fc).tipo, H = p.geometria_global.altura_maxima;
  const empalmes = barras.flatMap((b) => b.traslapes ?? []);
  return estribos.map((e) => {
    const t = p.tramos_render[e.tramo_idx];
    if (!t || !empalmes.some((q) => q.x0 < t.x_fin - 1e-6 && q.x1 > t.x_inicio + 1e-6)) return e;
    const s = sEstribosTraslape(tipo, H - t.y_fondo - 0.06);
    return s < e.Snc - 1e-6 ? { ...e, s_traslape: s } : e;
  });
}
