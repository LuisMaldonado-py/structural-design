// Albañilería confinada en el 3D: del diseño (ResultadoAlbanileria) a las piezas de concreto que el modelo no trae y a la
// ubicación de su acero (lib/armado3d.ts: refuerzoAlbanileria). Las mismas reglas que sus planos: columnas extremas al
// ras de los extremos del muro y solera entre columnas (lib/planoAlbanileria.ts), columnas en planta como la planta de
// cimentación (lib/planoCimentacion.ts) y cimiento corrido de lib/cimientoAlb.ts.
//
// En metros. El NPT del entrepiso de un muro es la cota de su nivel menos su altura de piso `hp` (en el primer piso, hp ya
// descuenta `profundidad_base`): el mismo origen de sus elevaciones.
import { diamBarra } from "../engine/aceros";
import type { Edificio } from "../types/beamDTO";
import type { ColumnaAlb, ColumnaPlantaAlb, MuroAlb, ResultadoAlbanileria } from "../types/albanileriaDTO";
import type { ApoyoBase } from "./cimentacion";
import { huellaCimiento } from "./cimientoAlb";
import { deNivel, nudosViga, seccionTxt } from "./geometria";
import { diametroCm } from "./piezasMuro";
import { estriboCerrado, type P2, type PiezaDibujo } from "./piezasTransversales";

/** Refuerzo horizontal dentro de la columna y su gancho (m), como su elevación (E.070 8.6.1c). */
export const ANCLAJE_HORIZONTAL = 0.125, GANCHO_HORIZONTAL = 0.10;
/** Holgura (m) de una columna sin modelar sobre la cara del muro que la atraviesa: se ve sin parpadear. */
const HOLGURA_COLUMNA = 0.003;

export const esMuroAlb = (m: MuroAlb): boolean => m.material === "albanileria";
/** Diámetro (cm) de una barra de albañilería («1/4"» incluido). */
export const diametroAlb = (d: string): number => diamBarra(d) || diametroCm(d);

/** NPT del entrepiso de un muro (null si su nivel no está en el modelo). */
export function nptMuro(ed: Edificio, m: MuroAlb): number | null {
  const nv = ed.niveles.find((n) => n.nombre === m.nivel);
  return nv ? nv.z - m.hp : null;
}

/** Cotas sobre el NPT del primer piso: arranque del ladrillo (sobre el sobrecimiento), cara superior del cimiento y su
 *  fondo, como la elevación del muro. Sin cimiento, el ladrillo arranca en el piso. */
export function cotasCimiento(m: MuroAlb): { ladrillo: number; cimiento: number; fondo: number } | null {
  const c = m.cimiento;
  if (!c) return null;
  const ladrillo = c.sobrecimiento.sobre_npt, cimiento = ladrillo - c.sobrecimiento.h;
  return { ladrillo, cimiento, fondo: cimiento - c.h };
}

export interface ColumnaEnMuro { c: ColumnaAlb; x0: number; x1: number }

/** Columnas del muro a lo largo de su eje (m desde su inicio), en orden: las extremas al ras de los extremos del muro y
 *  las demás centradas en su posición (la elevación del plano). */
export function columnasEnMuro(m: MuroAlb): ColumnaEnMuro[] {
  return m.columnas.map((c) => {
    const fin = Math.max(m.L - c.D / 100, 0);
    const x0 = c.extrema ? (c.s < m.L / 2 ? 0 : fin) : Math.min(Math.max(c.s - c.D / 200, 0), fin);
    return { c, x0, x1: x0 + c.D / 100 };
  }).sort((a, b) => a.x0 - b.x0);
}

/** Paños de ladrillo entre columnas (m a lo largo del eje): ahí van la solera y sus estribos. */
export function panosMuro(m: MuroAlb): [number, number][] {
  const cols = columnasEnMuro(m);
  if (cols.length < 2) return [[0, m.L]];
  return cols.slice(0, -1).map((c, i): [number, number] => [c.x1, cols[i + 1].x0]).filter(([a, b]) => b - a > 0.05);
}

/** Ejes del muro: origen, dirección y normal izquierda. */
export function ejeMuroAlb(m: MuroAlb): { o: P2; u: P2; n: P2 } {
  const [x1, y1, x2, y2] = m.eje, L = Math.hypot(x2 - x1, y2 - y1) || 1, u: P2 = [(x2 - x1) / L, (y2 - y1) / L];
  return { o: [x1, y1], u, n: [-u[1], u[0]] };
}

/** Franja de ancho `ancho` sobre el eje del muro, de la abscisa a a la b (m). */
function franja(m: MuroAlb, a: number, b: number, ancho: number): P2[] {
  const { o, u, n } = ejeMuroAlb(m), w = ancho / 2;
  const p = (s: number, t: number): P2 => [o[0] + u[0] * s + n[0] * t, o[1] + u[1] * s + n[1] * t];
  return [p(a, -w), p(b, -w), p(b, w), p(a, w)];
}

/** Centro en planta de una columna de confinamiento sin modelar: donde se cruzan sus muros o, en el extremo libre de un
 *  muro, media columna hacia adentro (la regla de la planta de cimentación). `muros`: los suyos de un mismo entrepiso. */
export function centroColumnaAlb(c: ColumnaPlantaAlb, muros: MuroAlb[]): P2 {
  let cx = c.x, cy = c.y;
  if (new Set(muros.map((m) => m.direccion)).size === 1) {
    muros.forEach((m) => {
      const q = m.columnas.find((k) => k.clave === c.clave);
      if (!q) return;
      const { u } = ejeMuroAlb(m), mitad = q.D / 200;
      const sentido = q.s < mitad ? 1 : q.s > m.L - mitad ? -1 : 0;                 // extremo inicial, final o intermedia
      cx += sentido * u[0] * (mitad - (sentido > 0 ? q.s : m.L - q.s));
      cy += sentido * u[1] * (mitad - (sentido > 0 ? q.s : m.L - q.s));
    });
  }
  return [cx, cy];
}

/** Muros de cada columna en planta, por entrepiso (nivel → muros). */
export function murosPorNivel(c: ColumnaPlantaAlb, porId: Map<string, MuroAlb>): Map<string, MuroAlb[]> {
  const out = new Map<string, MuroAlb[]>();
  c.muros.forEach((id) => {
    const m = porId.get(id);
    if (m) out.set(m.nivel, [...(out.get(m.nivel) ?? []), m]);
  });
  return out;
}

export interface BarraSeccionAlb { x: number; y: number; d: string }

/** Barras (cm desde el centro) y estribo con sus ganchos de 135° de la sección de una columna de confinamiento o de una
 *  solera (ancho horizontal y alto vertical, cm): las cuatro esquinas con el primer grupo y las demás repartidas en las
 *  dos caras largas, como su sección en el plano (lib/planoAlbanileria.ts). */
export function seccionAlb(ancho: number, alto: number, barras: [number, string][], dEstribo: string, rec: number): { barras: BarraSeccionAlb[]; estribo: PiezaDibujo } {
  const A = ancho, B = alto, de = diametroAlb(dEstribo);
  const [nEsq, dEsq] = barras[0] ?? [4, '3/8"'];
  const dbE = diametroAlb(dEsq), cE = rec + de + dbE / 2;
  const esquinas: P2[] = [[-(A / 2 - cE), -(B / 2 - cE)], [A / 2 - cE, -(B / 2 - cE)], [A / 2 - cE, B / 2 - cE], [-(A / 2 - cE), B / 2 - cE]];
  const out: BarraSeccionAlb[] = esquinas.map(([x, y]) => ({ x, y, d: dEsq }));
  const extras: string[] = [...Array(Math.max(nEsq - 4, 0)).fill(dEsq), ...barras.slice(1).flatMap(([n, d]) => Array(n).fill(d) as string[])];
  const porCara = Math.ceil(extras.length / 2);
  extras.forEach((d, i) => {
    const c = rec + de + diametroAlb(d) / 2, j = Math.floor(i / 2) + 1, lado = i % 2 ? 1 : -1;
    const u = -1 + (2 * j) / (porCara + 1);                                        // posición a lo largo de la cara (−1 a 1)
    out.push(A >= B ? { x: u * (A / 2 - cE), y: lado * (B / 2 - c), d } : { x: lado * (A / 2 - c), y: u * (B / 2 - cE), d });
  });
  return { barras: out, estribo: estriboCerrado("E", esquinas.map((c) => ({ c, db: dbE })), de, true) };
}

/** Posiciones (m desde un extremo) de los estribos de un tramo libre de largo `largo` según su rótulo de plano
 *  («Ø6mm: 1@.05, 4@.10, Rto@.25 c/ext.»): sus grupos desde cada extremo y el resto repartido por igual al centro. */
export function posicionesEstribos(texto: string, largo: number): number[] {
  if (largo <= 0.02) return [];
  const resto = Number(/rto\.?\s*@\s*(\d*\.?\d+)/i.exec(texto)?.[1] ?? 0.25) || 0.25;
  const desdeExtremo: number[] = [];
  let x = 0;
  for (const g of texto.matchAll(/(\d+)\s*@\s*(\d*\.?\d+)/g)) for (let k = 0; k < Number(g[1]); k++) desdeExtremo.push(x += Number(g[2]));
  const ini = desdeExtremo.filter((v) => v < largo / 2 - 1e-6);
  const fin = ini.map((v) => largo - v).reverse();
  const a = ini[ini.length - 1] ?? 0, b = fin[0] ?? largo, n = Math.ceil((b - a) / resto - 1e-6);
  return [...ini, ...Array.from({ length: Math.max(n - 1, 0) }, (_, i) => a + ((b - a) * (i + 1)) / n), ...fin];
}

/** Separación (m) de la zona confinada de un rótulo de estribos: la del último grupo antes del resto («4@.10» → 0.10). */
export function separacionConfinada(texto: string): number {
  const grupos = [...texto.matchAll(/(\d+)\s*@\s*(\d*\.?\d+)/g)].map((g) => Number(g[2])).filter((s) => s > 0);
  return grupos[grupos.length - 1] ?? (Number(/rto\.?\s*@\s*(\d*\.?\d+)/i.exec(texto)?.[1] ?? 0.25) || 0.25);
}

/** ¿Una viga del modelo va sobre el eje del muro? Entonces la solera ya está modelada. */
function soleraModelada(ed: Edificio, m: MuroAlb): boolean {
  const { o, u } = ejeMuroAlb(m), tol = m.t / 2 + 0.05;
  const tramos = [...ed.vigas.filter((v) => v.nivel === m.nivel).map(nudosViga),
    ...(ed.vigas_secundarias ?? []).filter((s) => s.nivel === m.nivel).map((s) => [s.x1, s.y1, s.x2, s.y2])];
  return tramos.some(([a, b, c, d]) => {
    const t = (x: number, y: number) => Math.abs(-(x - o[0]) * u[1] + (y - o[1]) * u[0]);
    const s = (x: number, y: number) => (x - o[0]) * u[0] + (y - o[1]) * u[1];
    if (t(a, b) > tol || t(c, d) > tol) return false;
    const s0 = s(a, b), s1 = s(c, d);
    return Math.min(Math.max(s0, s1), m.L) - Math.max(Math.min(s0, s1), 0) > 0.5 * m.L;
  });
}

export interface PiezaAlb3D {
  tipo: "cimiento" | "sobrecimiento" | "columna" | "solera";
  /** Muros a los que pertenece («nivel|label»): se ve si alguno se ve. */
  muros: string[];
  pz: P2[]; z0: number; z1: number;
  texto: string;
}

export interface Albanileria3D {
  /** Tramo de ladrillo de cada muro diseñado («nivel|label»): del sobrecimiento (o el piso) a la solera. */
  ladrillo: Map<string, [number, number]>;
  /** Concreto que el modelo no trae: cimientos corridos y sobrecimientos del primer piso, columnas sin modelar y
   *  soleras sin viga del modelo encima. */
  piezas: PiezaAlb3D[];
  /** Columnas del modelo (id) del primer piso que confinan muros con cimiento corrido: arrancan en la cara de su
   *  cimiento, como en la elevación del muro, y sus barras se anclan en él. */
  apoyos: Record<string, ApoyoBase>;
}

/** Lo que el diseño de albañilería agrega al modelo extruido. `linderos`: los cimientos excéntricos (useAlbanileriaStore). */
export function albanileria3D(res: ResultadoAlbanileria, ed: Edificio, linderos: Record<string, 1 | -1>): Albanileria3D {
  const ladrillo = new Map<string, [number, number]>(), piezas: PiezaAlb3D[] = [];
  const muros = res.muros.filter(esMuroAlb), porId = new Map(muros.map((m) => [m.id, m]));
  muros.forEach((m) => {
    const npt = nptMuro(ed, m);
    if (npt === null) return;
    const hs = m.solera.h / 100, conSolera = !soleraModelada(ed, m), cotas = cotasCimiento(m);
    ladrillo.set(m.id, [npt + (cotas?.ladrillo ?? 0), npt + m.hp - (conSolera ? hs : 0)]);
    if (conSolera) {
      const texto = `${m.solera.tipo} (${seccionTxt(m.solera.b / 100, m.solera.h / 100)}) · viga solera de ${m.label}`;
      panosMuro(m).forEach(([a, b]) => piezas.push({ tipo: "solera", muros: [m.id], pz: franja(m, a, b, m.solera.b / 100), z0: npt + m.hp - hs, z1: npt + m.hp, texto }));
    }
    const c = m.cimiento;
    if (c && cotas) {
      piezas.push({ tipo: "sobrecimiento", muros: [m.id], pz: franja(m, 0, m.L, c.sobrecimiento.b), z0: npt + cotas.cimiento, z1: npt + cotas.ladrillo,
        texto: `${m.label} · sobrecimiento ${seccionTxt(c.sobrecimiento.b, c.sobrecimiento.h)}` });
      piezas.push({ tipo: "cimiento", muros: [m.id], pz: huellaCimiento(m, c.b, linderos, Math.max((c.b - m.t) / 2, 0)).pz, z0: npt + cotas.fondo, z1: npt + cotas.cimiento,
        texto: `${m.label} · cimiento corrido ${seccionTxt(c.b, c.h)}` });
    }
  });
  // Columnas que el modelo no trae: en cada entrepiso de sus muros (en el primero, desde el cimiento), algo más anchas que
  // el muro que las atraviesa
  res.columnas.filter((c) => !c.modelada).forEach((c) => murosPorNivel(c, porId).forEach((ms) => {
    const npt = nptMuro(ed, ms[0]), nv = ed.niveles.find((n) => n.nombre === ms[0].nivel);
    if (npt === null || !nv) return;
    const [cx, cy] = centroColumnaAlb(c, ms), hx = c.bx / 200 + HOLGURA_COLUMNA, hy = c.by / 200 + HOLGURA_COLUMNA;
    const base = Math.min(...ms.map((m) => cotasCimiento(m)?.cimiento ?? 0));
    piezas.push({ tipo: "columna", muros: ms.map((m) => m.id), pz: [[cx - hx, cy - hy], [cx + hx, cy - hy], [cx + hx, cy + hy], [cx - hx, cy + hy]],
      z0: npt + base, z1: nv.z, texto: `${c.tipo} (${seccionTxt(Math.min(c.bx, c.by) / 100, Math.max(c.bx, c.by) / 100)}) · columna de confinamiento` });
  }));
  return { ladrillo, piezas, apoyos: apoyosAlb(res, ed) };
}

/** Apoyo en su cimiento corrido de cada columna del modelo (id) que confina muros del primer piso: la cara de su cimiento
 *  (como sus columnas sin modelar) y la pata de las barras a 10 cm del fondo (refuerzoAlbanileria). */
export function apoyosAlb(res: ResultadoAlbanileria, ed: Edificio): Record<string, ApoyoBase> {
  const out: Record<string, ApoyoBase> = {}, porId = new Map(res.muros.filter(esMuroAlb).map((m) => [m.id, m]));
  res.columnas.filter((c) => c.modelada).forEach((c) => murosPorNivel(c, porId).forEach((ms, nivel) => {
    const q = ed.columnas.find((k) => k.label === c.nombre && deNivel(k, nivel)), npt = nptMuro(ed, ms[0]);
    const cs = ms.map(cotasCimiento).filter((k): k is NonNullable<typeof k> => !!k);
    if (q && npt !== null && cs.length) out[q.id] = { cara: npt + Math.min(...cs.map((k) => k.cimiento)), anclaje: npt + Math.min(...cs.map((k) => k.fondo)) + 0.10, ciclopeo: true };
  }));
  return out;
}
