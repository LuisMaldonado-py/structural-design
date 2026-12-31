// Modelo físico del edificio: la geometría real que va a los planos, a la vista 3D extruida y al IFC.
//
// El modelo de ETABS es analítico: vigas, muros y columnas van a eje y las vigas de nudo a nudo. El diseño sigue
// usando ese modelo, pero lo que se dibuja y se exporta sale de aquí, con los encuentros resueltos como en obra:
//
// - Muros unidos en sus encuentros y prolongados hasta la cara de la viga que llega a su extremo (`unirMuros`).
// - Vigas que llegan a una columna o a un muro terminan en su cara (se descuenta su huella real, con las columnas
//   movidas en planta).
// - Encuentro en T entre vigas: la viga que llega termina en la cara de la que sigue de largo.
// - Esquina en L entre vigas, sin columna: la viga dominante (más peralte; a igualdad, la de pórtico y luego la más
//   ancha) se prolonga hasta la cara exterior de la otra, y la otra termina en la cara de la dominante.
// - Cruce de dos vigas que siguen de largo: la dominante es continua y la otra se interrumpe entre sus caras.
//
// Unidades: m. Todo es por nivel; los elementos sin nivel (modelo demo) se repiten en cada piso.

import type { Edificio, OffsetApoyo, VigaEdificio } from "../types/beamDTO";
import { columnaFisica, columnasEnPlanta, deNivel, franjasBorde, huellaColumna, tramosEnPlanta, unirMuros, vigasEnPlanta, type FranjaMuro, type MurosUnidos } from "./geometria";

type P2 = [number, number];

/** Trozo de viga tal como se construye: polígono en planta, sección y a qué elemento del modelo pertenece. */
export interface PiezaViga {
  /** Pórtico diseñable o viga secundaria (no se diseña). */
  tipo: "portico" | "secundaria";
  /** id_viga del pórtico o id de la viga secundaria. */
  id: string;
  /** Tramo del pórtico (índice) al que pertenece la pieza; null en las secundarias. */
  tramo: number | null;
  label: string;
  /** Nombre de la viga en el modelo («B23»; vacío si el modelo no lo trae). */
  nombre: string;
  /** Sección del modelo («VS1-05»; vacía si el modelo no la trae): la que llevan los planos en planta. */
  nombreSeccion: string;
  seccion: string;
  /** Sección (m). */
  b: number;
  h: number;
  /** Contorno en planta (m), con los extremos cortados en las caras de lo que lo recibe. */
  poligono: P2[];
  /** Largo de la pieza a lo largo de su eje (m). */
  largo: number;
  /** Eje analítico del elemento de origen [x1, y1, x2, y2]: de apoyo a apoyo (tramo) o de nudo a nudo (secundaria). */
  eje: [number, number, number, number];
  /** Cara superior respecto al nivel (m), por el punto de inserción de ETABS (0: al ras del nivel). */
  dz: number;
  /** Cartela: partes de la pieza con su profundidad (cota ≤ 0 desde la cara superior, m) en cada punto de planta. */
  franjas?: FranjaMuro[];
}

export interface ModeloFisicoNivel {
  vigas: PiezaViga[];
  muros: MurosUnidos;
  /** Huella real de cada columna del nivel (con su desplazamiento gráfico), por id. */
  columnas: Map<string, P2[]>;
}

const TOL = 0.02;             // m: holgura de encuentros
const MIN_PIEZA = 0.02;       // m: piezas más cortas se descartan
const SENO_MIN = 0.2;         // vigas casi paralelas no se cortan entre sí
const TOL_LINEA = 0.10;       // m: desplazamiento máximo entre ejes de una misma línea (igual que el importador)

/** Eje en bruto de una viga antes de resolver encuentros: de a hacia a + u·L. */
interface Eje {
  tipo: PiezaViga["tipo"]; id: string; tramo: number | null; label: string; nombre: string; nombreSeccion: string; seccion: string;
  a: P2; u: P2; n: P2; L: number; b: number; h: number;
  /** Eje analítico (antes de correrlo por la excentricidad) y cara superior respecto al nivel. */
  ejeAnalitico: [number, number, number, number]; dz: number;
  /** Cartela: [s, h] (m) a lo largo del eje; `h` es el mayor peralte. */
  perfil?: number[][];
  /** Extremos tras prolongar las esquinas: abscisas y dirección del corte (null = perpendicular). */
  s0: number; s1: number; d0: P2 | null; d1: P2 | null;
  linea: number;
}

/** Tramo de eje que queda tras los descuentos, con la dirección del corte en cada extremo. */
interface Intervalo { s0: number; s1: number; d0: P2 | null; d1: P2 | null }

const punto = (e: { a: P2; u: P2 }, s: number): P2 => [e.a[0] + e.u[0] * s, e.a[1] + e.u[1] * s];
const dot = (p: P2, q: P2) => p[0] * q[0] + p[1] * q[1];
const cruz = (p: P2, q: P2) => p[0] * q[1] - p[1] * q[0];

/** Abscisas donde el eje (a, u) entra y sale del polígono, con la dirección del borde cruzado (regla par-impar). */
function cortesPoligono(a: P2, u: P2, poli: P2[]): Intervalo[] {
  const n: P2 = [-u[1], u[0]];
  const hits: { s: number; d: P2 }[] = [];
  poli.forEach((p, i) => {
    const q = poli[(i + 1) % poli.length];
    const dp = dot(n, [p[0] - a[0], p[1] - a[1]]), dq = dot(n, [q[0] - a[0], q[1] - a[1]]);
    if ((dp > 0) === (dq > 0)) return;
    const t = dp / (dp - dq);
    const x: P2 = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    const Le = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    hits.push({ s: dot(u, [x[0] - a[0], x[1] - a[1]]), d: [(q[0] - p[0]) / Le, (q[1] - p[1]) / Le] });
  });
  hits.sort((x, y) => x.s - y.s);
  const res: Intervalo[] = [];
  for (let i = 0; i + 1 < hits.length; i += 2) res.push({ s0: hits[i].s, s1: hits[i + 1].s, d0: hits[i].d, d1: hits[i + 1].d });
  return res;
}

/**
 * Como `cortesPoligono`, pero tolerante a un eje que corre justo por un borde (columnas en T o L con el eje de la
 * viga en la cara del ala): une los cortes del eje y de dos paralelas a ±2 mm.
 */
function cortesRobustos(a: P2, u: P2, poli: P2[]): Intervalo[] {
  const d = 0.002, n: P2 = [-u[1], u[0]];
  const todos = [-d, 0, d].flatMap((o) => cortesPoligono([a[0] + n[0] * o, a[1] + n[1] * o], u, poli)).sort((x, y) => x.s0 - y.s0);
  const res: Intervalo[] = [];
  todos.forEach((t) => {
    const u0 = res[res.length - 1];
    if (u0 && t.s0 <= u0.s1 + 1e-6) { if (t.s1 > u0.s1) { u0.s1 = t.s1; u0.d1 = t.d1; } } else res.push({ ...t });
  });
  return res;
}

/** Descuenta `quita` de cada intervalo; los nuevos extremos toman la dirección del borde que los corta. */
function restar(partes: Intervalo[], quita: Intervalo[]): Intervalo[] {
  let res = partes;
  quita.forEach((r) => {
    res = res.flatMap((p) => {
      if (r.s1 <= p.s0 + 1e-6 || r.s0 >= p.s1 - 1e-6) return [p];
      const out: Intervalo[] = [];
      if (r.s0 > p.s0 + 1e-6) out.push({ s0: p.s0, s1: r.s0, d0: p.d0, d1: r.d0 });
      if (r.s1 < p.s1 - 1e-6) out.push({ s0: r.s1, s1: p.s1, d0: r.d1, d1: p.d1 });
      return out;
    });
  });
  return res;
}

/** Contorno de un tramo de eje con ancho b: lados paralelos al eje y extremos según la dirección de su corte. */
function contorno(e: Eje, s0: number, s1: number, d0: P2 | null, d1: P2 | null): P2[] {
  const esquina = (s: number, d: P2 | null, o: number): P2 => {
    const c = punto(e, s);
    const nd = d ? dot(e.n, d) : 0;
    if (!d || Math.abs(nd) < 0.3) return [c[0] + e.n[0] * o, c[1] + e.n[1] * o];   // perpendicular
    const l = o / nd;
    return [c[0] + d[0] * l, c[1] + d[1] * l];
  };
  const o = e.b / 2;
  return [esquina(s0, d0, -o), esquina(s1, d1, -o), esquina(s1, d1, o), esquina(s0, d0, o)];
}

/** Corrimiento físico total de una columna: punto de inserción de ETABS más el movimiento hecho a mano en planta. */
const despColumna = (c: Edificio["columnas"][number], offs: Record<string, OffsetApoyo>): P2 =>
  [(c.dx_fisico ?? 0) + (offs[c.id]?.dx ?? 0), (c.dy_fisico ?? 0) + (offs[c.id]?.dy ?? 0)];

/** Centro de cada apoyo del pórtico (abscisa desde x1), corrido por la columna desplazada (ETABS o a mano) que lo forma. */
function centrosApoyos(v: VigaEdificio, ed: Edificio, offs: Record<string, OffsetApoyo>): number[] {
  const L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1) || 1;
  const u: P2 = [(v.x2 - v.x1) / L, (v.y2 - v.y1) / L], n: P2 = [-u[1], u[0]];
  const tps = tramosEnPlanta(v), ap = v.viga.apoyos;
  return ap.map((a, k) => {
    const fin = k === 0 ? a.dimension_paralela : tps[k - 1].s0 + tps[k - 1].L + a.dimension_paralela;
    const ini = fin - a.dimension_paralela;
    const col = ed.columnas.find((c) => {
      const o = despColumna(c, offs);
      if ((!o[0] && !o[1]) || !deNivel(c, v.nivel)) return false;
      const d: P2 = [c.x - v.x1, c.y - v.y1], s = dot(u, d);
      return s >= ini - TOL && s <= fin + TOL && Math.abs(dot(n, d)) <= Math.max(c.bx, c.by) / 2 + TOL;
    });
    const o = col ? despColumna(col, offs) : null;
    return (ini + fin) / 2 + (o ? o[0] * u[0] + o[1] * u[1] : 0);
  });
}

/** Ejes en bruto del nivel: cada tramo de pórtico de centro a centro de apoyo y cada viga secundaria tal como viene. */
function ejesDelNivel(ed: Edificio, nivel: string, offs: Record<string, OffsetApoyo>): Eje[] {
  const ejes: Eje[] = [];
  /** Eje de a hacia b, corrido `exc` m hacia su normal (punto de inserción de ETABS); guarda también el analítico. */
  const nuevo = (base: Omit<Eje, "u" | "n" | "L" | "s0" | "s1" | "d0" | "d1" | "linea" | "ejeAnalitico">, b: P2, exc = 0) => {
    const L = Math.hypot(b[0] - base.a[0], b[1] - base.a[1]);
    if (L < MIN_PIEZA) return;
    const u: P2 = [(b[0] - base.a[0]) / L, (b[1] - base.a[1]) / L], n: P2 = [-u[1], u[0]];
    const a: P2 = [base.a[0] + n[0] * exc, base.a[1] + n[1] * exc];
    ejes.push({ ...base, a, u, n, L, s0: 0, s1: L, d0: null, d1: null, linea: -1, ejeAnalitico: [base.a[0], base.a[1], b[0], b[1]] });
  };
  ed.vigas.filter((v) => v.nivel === nivel).forEach((v) => {
    const L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1) || 1;
    const u: P2 = [(v.x2 - v.x1) / L, (v.y2 - v.y1) / L];
    const centros = centrosApoyos(v, ed, offs);
    let cara = 0;                                     // cara izquierda del tramo, desde (x1, y1)
    v.viga.tramos.forEach((t, k) => {
      cara += v.viga.apoyos[k]?.dimension_paralela ?? 0;
      const ini = cara - centros[k], pf = t.perfil?.map(([x, h]) => [ini + x, h / 100]);
      cara += t.L_n;
      // Dentro de los apoyos sigue la sección de cada cara
      const perfil = pf?.length ? [[pf[0][0] - 10, pf[0][1]], ...pf, [pf[pf.length - 1][0] + 10, pf[pf.length - 1][1]]] : undefined;
      const a: P2 = [v.x1 + u[0] * centros[k], v.y1 + u[1] * centros[k]];
      const b: P2 = [v.x1 + u[0] * centros[k + 1], v.y1 + u[1] * centros[k + 1]];
      nuevo({ tipo: "portico", id: v.id_viga, tramo: k, label: `${v.label} T${k + 1}`, nombre: v.etiquetas?.[k] ?? "", nombreSeccion: v.secciones?.[k] ?? "", seccion: `V${Math.round(t.b)}x${Math.round(t.h)}`,
              a, b: (t.b || v.b) / 100, h: (t.h || v.h) / 100, dz: v.dz_superior ?? 0, perfil }, b, v.excentricidad ?? 0);
    });
  });
  (ed.vigas_secundarias ?? []).filter((s) => s.nivel === nivel).forEach((s) => {
    nuevo({ tipo: "secundaria", id: s.id, tramo: null, label: s.label, nombre: s.label, nombreSeccion: s.seccion, seccion: s.seccion, a: [s.x1, s.y1], b: s.b / 100, h: s.h / 100,
            dz: s.dz_superior ?? 0 }, [s.x2, s.y2], s.excentricidad ?? 0);
  });
  return ejes;
}

/** Agrupa los ejes colineales en líneas y devuelve, por línea, los tramos que cubre (unidos si se tocan). */
function lineas(ejes: Eje[]): { u: P2; a: P2; cubre: [number, number][] }[] {
  const res: { u: P2; a: P2; cubre: [number, number][] }[] = [];
  ejes.forEach((e) => {
    let k = res.findIndex((l) => Math.abs(cruz(l.u, e.u)) < 0.02 && Math.abs(cruz(l.u, [e.a[0] - l.a[0], e.a[1] - l.a[1]])) < TOL_LINEA);
    if (k < 0) { res.push({ u: e.u, a: e.a, cubre: [] }); k = res.length - 1; }
    const l = res[k];
    const s = [dot(l.u, [e.a[0] - l.a[0], e.a[1] - l.a[1]]), dot(l.u, [e.a[0] + e.u[0] * e.L - l.a[0], e.a[1] + e.u[1] * e.L - l.a[1]])].sort((x, y) => x - y);
    l.cubre.push([s[0], s[1]]);
    e.linea = k;
  });
  res.forEach((l) => {
    const orden = [...l.cubre].sort((x, y) => x[0] - y[0]);
    const unidos: [number, number][] = [];
    orden.forEach((c) => {
      const u = unidos[unidos.length - 1];
      if (u && c[0] <= u[1] + 0.05) u[1] = Math.max(u[1], c[1]); else unidos.push([c[0], c[1]]);
    });
    l.cubre = unidos;
  });
  return res;
}

/** Geometría física de un nivel. */
function construirNivel(ed: Edificio, nivel: string, offs: Record<string, OffsetApoyo>): ModeloFisicoNivel {
  const columnas = new Map<string, P2[]>();
  ed.columnas.filter((c) => deNivel(c, nivel)).forEach((c) => columnas.set(c.id, huellaColumna(columnaFisica(c, offs[c.id]))));
  const muros = unirMuros(ed.placas.filter((p) => deNivel(p, nivel)), vigasEnPlanta(ed, nivel), columnasEnPlanta(ed, nivel, offs));
  const apoyos: P2[][] = [...columnas.values(), ...muros.contornos.values()];

  const ejes = ejesDelNivel(ed, nivel, offs);
  const ls = lineas(ejes);
  /** ¿La línea del eje sigue de largo en q, al menos `m` a cada lado? */
  const sigue = (e: Eje, q: P2, m: number): boolean => {
    const l = ls[e.linea], s = dot(l.u, [q[0] - l.a[0], q[1] - l.a[1]]);
    return l.cubre.some(([x0, x1]) => x0 <= s - m && x1 >= s + m);
  };
  /** ¿q está dentro de una columna o un muro (o a menos de TOL de su borde, medido en X)? */
  const dentroDeApoyo = (q: P2): boolean => apoyos.some((poli) => cortesPoligono(q, [1, 0], poli).some((i) => i.s0 <= TOL && i.s1 >= -TOL));
  /** Dominante en una esquina o un cruce: más peralte, luego la de pórtico, luego la más ancha y por último un orden fijo. */
  const domina = (x: Eje, y: Eje): boolean => {
    if (Math.abs(x.h - y.h) > 1e-3) return x.h > y.h;
    if (x.tipo !== y.tipo) return x.tipo === "portico";
    if (Math.abs(x.b - y.b) > 1e-3) return x.b > y.b;
    return `${x.id}|${x.tramo}` < `${y.id}|${y.tramo}`;
  };
  /** Cruce de los ejes x e y (no paralelos) dentro de su extensión, con holgura del medio ancho del otro. */
  const cruce = (x: Eje, y: Eje): P2 | null => {
    const den = cruz(x.u, y.u);
    if (Math.abs(den) < SENO_MIN) return null;
    const w: P2 = [y.a[0] - x.a[0], y.a[1] - x.a[1]];
    const sx = cruz(w, y.u) / den, sy = cruz(w, x.u) / den;
    const hx = y.b / 2 / Math.abs(den) + TOL, hy = x.b / 2 / Math.abs(den) + TOL;
    if (sx < -hx || sx > x.L + hx || sy < -hy || sy > y.L + hy) return null;
    return punto(x, sx);
  };

  // 1) Esquinas en L: la dominante se prolonga hasta la cara exterior de la otra
  ejes.forEach((e) => ([0, 1] as const).forEach((k) => {
    const q = punto(e, k ? e.L : 0);
    if (sigue(e, q, e.b / 2 + TOL) || dentroDeApoyo(q)) return;
    let ext = 0, dir: P2 | null = null;
    ejes.forEach((o) => {
      if (o === e || o.linea === e.linea) return;
      const c = cruce(e, o);
      if (!c || Math.hypot(c[0] - q[0], c[1] - q[1]) > o.b / 2 + TOL || sigue(o, c, e.b / 2 + TOL) || !domina(e, o)) return;
      const seno = Math.abs(cruz(e.u, o.u));
      // Del extremo hasta el eje de la otra (puede ser negativo si se pasa) y de ahí a su cara exterior
      const largo = dot(e.u, [c[0] - q[0], c[1] - q[1]]) * (k ? 1 : -1) + o.b / 2 / seno;
      if (largo > ext) { ext = largo; dir = o.u; }
    });
    if (ext <= 0) return;
    if (k) { e.s1 = e.L + ext; e.d1 = dir; } else { e.s0 = -ext; e.d0 = dir; }
  }));

  // 2) Descuentos: huella de columnas y muros, y de las vigas que ganan en cada encuentro
  const vigas: PiezaViga[] = [];
  ejes.forEach((e) => {
    let partes: Intervalo[] = [{ s0: e.s0, s1: e.s1, d0: e.d0, d1: e.d1 }];
    apoyos.forEach((poli) => { partes = restar(partes, cortesRobustos(e.a, e.u, poli)); });
    ejes.forEach((o) => {
      if (o === e || o.linea === e.linea) return;
      const c = cruce(e, o);
      if (!c) return;
      const sigueE = sigue(e, c, o.b / 2 + TOL), sigueO = sigue(o, c, e.b / 2 + TOL);
      const ganaO = sigueO !== sigueE ? sigueO : domina(o, e);
      if (!ganaO) return;
      // Contorno de la ganadora, apenas alargado para cubrir la junta con la viga que la continúa en su línea
      partes = restar(partes, cortesPoligono(e.a, e.u, contorno(o, o.s0 - 0.005, o.s1 + 0.005, o.d0, o.d1)));
    });
    partes.filter((p) => p.s1 - p.s0 >= MIN_PIEZA).forEach((p) => {
      const poligono = contorno(e, p.s0, p.s1, p.d0, p.d1);
      vigas.push({
        tipo: e.tipo, id: e.id, tramo: e.tramo, label: e.label, nombre: e.nombre, nombreSeccion: e.nombreSeccion, seccion: e.seccion, b: e.b, h: e.h,
        poligono, ...(e.perfil ? { franjas: franjasBorde({ x1: e.a[0], y1: e.a[1], x2: e.a[0] + e.u[0], y2: e.a[1] + e.u[1], tope: e.perfil.map(([s, h]) => [s, -h]) }, poligono) } : {}), largo: p.s1 - p.s0, eje: e.ejeAnalitico, dz: e.dz,
      });
    });
  });
  return { vigas, muros, columnas };
}

/**
 * Caras reales de cada apoyo de un pórtico, en abscisas desde su extremo (x1, y1) como el detallado: el tramo del eje
 * que cubren las columnas (movidas en planta) y los muros (unidos) del modelo físico que se solapan con el apoyo
 * analítico. Sin nada físico ahí, se conserva el analítico.
 */
export function carasApoyos(ed: Edificio, v: VigaEdificio, apoyos: { x_inicio: number; x_fin: number; tipo?: string }[],
                            offs: Record<string, OffsetApoyo> = {}): [number, number][] {
  const m = modeloFisico(ed, v.nivel, offs);
  const L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1) || 1;
  const u: P2 = [(v.x2 - v.x1) / L, (v.y2 - v.y1) / L], exc = v.excentricidad ?? 0;
  const a: P2 = [v.x1 - u[1] * exc, v.y1 + u[0] * exc];    // eje físico: las abscisas no cambian
  const tramos = [...m.columnas.values(), ...m.muros.contornos.values()].flatMap((poli) => cortesRobustos(a, u, poli));
  return apoyos.map((ap) => {
    if (ap.tipo === "viga" || ap.tipo === "libre") return [ap.x_inicio, ap.x_fin];   // no es columna ni placa
    const tocan = tramos.filter((t) => t.s1 >= ap.x_inicio - 0.03 && t.s0 <= ap.x_fin + 0.03);
    return tocan.length ? [Math.min(...tocan.map((t) => t.s0)), Math.max(...tocan.map((t) => t.s1))] : [ap.x_inicio, ap.x_fin];
  });
}

/**
 * Piezas de una viga recta de ancho `ancho` de `a` a `b`, cortadas en las caras de los polígonos que la reciben
 * (columnas, zapatas…): lo mismo que se hace con las vigas del edificio, para las vigas de cimentación.
 */
export function piezasEntre(a: P2, b: P2, ancho: number, obstaculos: P2[][]): { poligono: P2[]; largo: number }[] {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (L < MIN_PIEZA) return [];
  const u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  const e = { a, u, n: [-u[1], u[0]] as P2, L, b: ancho } as Eje;
  let partes: Intervalo[] = [{ s0: 0, s1: L, d0: null, d1: null }];
  obstaculos.forEach((poli) => { partes = restar(partes, cortesRobustos(a, u, poli)); });
  return partes.filter((p) => p.s1 - p.s0 >= MIN_PIEZA).map((p) => ({ poligono: contorno(e, p.s0, p.s1, p.d0, p.d1), largo: p.s1 - p.s0 }));
}

const cache = new WeakMap<Edificio, Map<string, ModeloFisicoNivel>>();

/** Modelo físico de un nivel (memorizado por edificio, nivel y columnas movidas). */
export function modeloFisico(ed: Edificio, nivel: string, offs: Record<string, OffsetApoyo> = {}): ModeloFisicoNivel {
  let porClave = cache.get(ed);
  if (!porClave) { porClave = new Map(); cache.set(ed, porClave); }
  const clave = `${nivel}|${JSON.stringify(offs)}`;
  let m = porClave.get(clave);
  if (!m) {
    if (porClave.size > 64) porClave.clear();
    m = construirNivel(ed, nivel, offs);
    porClave.set(clave, m);
  }
  return m;
}

/** Área de un polígono en planta (m²). */
export const areaPoligono = (pts: number[][]): number =>
  Math.abs(pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
