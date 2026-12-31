// Albañilería confinada en el 3D: del diseño (ResultadoAlbanileria) a las piezas de concreto que el modelo no trae y a la
// ubicación de su acero (lib/armado3d.ts: refuerzoAlbanileria). Las mismas reglas que sus planos: columnas extremas al
// ras de los extremos del muro y solera entre columnas (lib/planoAlbanileria.ts), columnas en planta como la planta de
// cimentación (lib/planoCimentacion.ts) y cimiento corrido de lib/cimientoAlb.ts.
//
// En metros. El NPT del entrepiso de un muro es la cota de su nivel menos su altura de piso `hp` (en el primer piso, hp ya
// descuenta `profundidad_base`): el mismo origen de sus elevaciones.
import { diamBarra } from "../engine/aceros";
import type { Columna, Edificio, OffsetApoyo } from "../types/beamDTO";
import type { ColumnaAlb, ColumnaPlantaAlb, MuroAlb, ResultadoAlbanileria } from "../types/albanileriaDTO";
import type { ApoyoBase } from "./cimentacion";
import { huellasCimientos, muroFisico } from "./cimientoAlb";
import { columnaFisica, deNivel, huellaColumna, nudosViga, seccionTxt, tramoEnFranja } from "./geometria";
import { diametroCm } from "./piezasMuro";
import { estriboCerrado, type P2, type PiezaDibujo } from "./piezasTransversales";

/** Refuerzo horizontal dentro de la columna y su gancho (m), como su elevación (E.070 8.6.1c). */
export const ANCLAJE_HORIZONTAL = 0.125, GANCHO_HORIZONTAL = 0.10;
/** Dentado (m) del ladrillo contra las columnas: la unidad saliente no pasa de 5 cm (E.070 11.2). */
export const DENTADO = 0.05;
/** Largo (m) de la unidad con su junta por espesor de muro: ladrillo King Kong (24 × 13 × 9) en soga hasta 20 cm y en
 *  cabeza desde ahí. */
export const LARGO_SOGA = 0.25, LARGO_CABEZA = 0.14;
export const moduloLadrillo = (t: number): number => (t < 0.20 - 1e-9 ? LARGO_SOGA : LARGO_CABEZA);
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
 *  las demás centradas en su posición (la elevación del plano). Una sin modelar en el encuentro con otro muro va centrada
 *  en el nudo, como en planta (centroColumnaAlb). */
export function columnasEnMuro(m: MuroAlb): ColumnaEnMuro[] {
  return m.columnas.map((c) => {
    const fin = Math.max(m.L - c.D / 100, 0);
    const x0 = c.extrema && c.transversal && !c.id_modelo ? c.s - c.D / 200 : c.extrema ? (c.s < m.L / 2 ? 0 : fin) : Math.min(Math.max(c.s - c.D / 200, 0), fin);
    return { c, x0, x1: x0 + c.D / 100 };
  }).sort((a, b) => a.x0 - b.x0);
}

/** Paños de ladrillo entre columnas (m a lo largo del eje): ahí van el sobrecimiento, la solera y sus estribos. */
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
export function franjaMuro(m: MuroAlb, a: number, b: number, ancho: number): P2[] {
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

/** Barras y estribos (cm, en los ejes de la planta desde el centro de la columna) de una columna del modelo en T o L: sus
 *  barras en las esquinas del perfil, luego en el encuentro de sus alas y las demás al medio de ellas, con un estribo por
 *  ala. Null si no es T ni L (seccionAlb). */
export function seccionAlbTL(c: Columna, barras: [number, string][], dEstribo: string, rec: number): { barras: BarraSeccionAlb[]; estribos: P2[][] } | null {
  const d = c.dims ?? {}, esT = c.forma === "T" && !!d.bf, esL = c.forma === "L" && !!d.bx;
  if (!esT && !esL) return null;
  const alas: [number, number, number, number][] = esT
    ? [[-d.bf / 2, d.h / 2 - d.tf, d.bf / 2, d.h / 2], [-d.bw / 2, -d.h / 2, d.bw / 2, d.h / 2]]
    : [[-d.bx / 2, -d.by / 2, d.bx / 2, -d.by / 2 + d.ty], [-d.bx / 2, -d.by / 2, -d.bx / 2 + d.tx, d.by / 2]];
  const e = rec + diametroAlb(dEstribo) + diametroAlb(barras[0]?.[1] ?? '3/8"') / 2;
  const [[ax0, ay0, ax1, ay1], [bx0, by0, bx1, by1]] = alas.map(([x0, y0, x1, y1]) => [x0 + e, y0 + e, x1 - e, y1 - e]);
  const xm = (ax0 + ax1) / 2, ym = (by0 + by1) / 2;
  const sitios: P2[] = esT
    ? [[ax0, ay0], [ax1, ay0], [ax1, ay1], [ax0, ay1], [bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1], [bx0, ym], [bx1, ym]]
    : [[ax0, ay0], [ax1, ay0], [ax1, ay1], [bx1, by1], [bx0, by1], [bx1, ay1], [bx0, ay1], [bx1, ay0], [xm, ay0], [bx0, ym]];
  const g = (((c.angulo ?? 0) - (Number(d.giro) || 0)) * Math.PI) / 180, cg = Math.cos(g), sg = Math.sin(g);   // como huellaColumna
  const rot = ([x, y]: P2): P2 => [x * cg - y * sg, x * sg + y * cg];
  const ds = barras.flatMap(([n, k]) => Array(n).fill(k) as string[]).slice(0, sitios.length);
  return {
    barras: ds.map((k, i) => { const [x, y] = rot(sitios[i]); return { x, y, d: k }; }),
    estribos: alas.map(([x0, y0, x1, y1]) => seccionAlb(x1 - x0, y1 - y0, barras, dEstribo, rec).estribo.puntos.map(([x, y]) => rot([x + (x0 + x1) / 2, y + (y0 + y1) / 2]))),
  };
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

/** Peralte (m) de la viga del modelo que va sobre el eje de un muro [x1, y1, x2, y2] de espesor t: su solera ya está
 *  modelada. Null si no hay. */
export function vigaSobreMuro(ed: Edificio, nivel: string, [x1, y1, x2, y2]: [number, number, number, number], t: number): number | null {
  const L = Math.hypot(x2 - x1, y2 - y1) || 1, u: P2 = [(x2 - x1) / L, (y2 - y1) / L], tol = t / 2 + 0.05;
  const tramos = [...ed.vigas.filter((v) => v.nivel === nivel).map((v) => ({ e: nudosViga(v) as number[], h: v.h })),
    ...(ed.vigas_secundarias ?? []).filter((s) => s.nivel === nivel).map((s) => ({ e: [s.x1, s.y1, s.x2, s.y2], h: s.h }))];
  const q = tramos.find(({ e: [a, b, c, d] }) => {
    const w = (x: number, y: number) => Math.abs(-(x - x1) * u[1] + (y - y1) * u[0]), s = (x: number, y: number) => (x - x1) * u[0] + (y - y1) * u[1];
    if (w(a, b) > tol || w(c, d) > tol) return false;
    const s0 = s(a, b), s1 = s(c, d);
    return Math.min(Math.max(s0, s1), L) - Math.max(Math.min(s0, s1), 0) > 0.5 * L;
  });
  return q ? q.h / 100 : null;
}
const soleraModelada = (ed: Edificio, m: MuroAlb): boolean => vigaSobreMuro(ed, m.nivel, m.eje as [number, number, number, number], m.t) !== null;

/** Paño de ladrillo entre elementos de concreto, en planta: de la abscisa `a` a la `b` del eje, con su contorno (12 mm
 *  dentro del concreto que lo confina) y si cada extremo va dentado. */
export interface PanoLadrillo { a: number; b: number; dentadoA: number | null; dentadoB: number | null; pz: P2[] }

/** Parte de un polígono con abscisa s entre a y b. */
function recortarFranja(pz: P2[], s: (p: P2) => number, a: number, b: number): P2[] {
  return ([[a, 1], [b, -1]] as const).reduce<P2[]>((q, [c, k]) => q.flatMap((p, i) => {
    const r = q[(i + 1) % q.length], dp = k * (s(p) - c), dr = k * (s(r) - c), f = dp / (dp - dr);
    return [...(dp >= 0 ? [p] : []), ...(dp * dr < 0 ? [[p[0] + (r[0] - p[0]) * f, p[1] + (r[1] - p[1]) * f] as P2] : [])];
  }), pz);
}

/** Paños de ladrillo de un muro de contorno `contorno`: lo que dejan las columnas y placas (`concretos`: su huella y lo que
 *  asoman de más) que lo cortan en todo su espesor. El dentado de un extremo es lo que asoma ese concreto (m). */
export function panosLadrillo([x1, y1, x2, y2]: [number, number, number, number], t: number, contorno: P2[], concretos: { pz: P2[]; asoma: number }[]): PanoLadrillo[] {
  const L = Math.hypot(x2 - x1, y2 - y1) || 1, o: P2 = [x1, y1], u: P2 = [(x2 - x1) / L, (y2 - y1) / L];
  const s = (p: P2) => (p[0] - x1) * u[0] + (p[1] - y1) * u[1], ss = contorno.map(s), s0 = Math.min(...ss), s1 = Math.max(...ss);
  const cara = t / 2 - 0.03, MIN = 0.05, DENTRO = 0.012;
  const cortes = concretos.flatMap(({ pz, asoma }) => {
    const q = tramoEnFranja(pz, o, u, t / 2);
    if (!q || q[1] < s0 - 0.02 || q[0] > s1 + 0.02) return [];
    // De cara a cara del muro: una columna que solo lo toca o más delgada que él no lo corta
    return [cara, -cara].every((w) => tramoEnFranja(pz, [o[0] - u[1] * w, o[1] + u[0] * w], u, 0.01)) ? [{ a: q[0], b: q[1], asoma }] : [];
  }).sort((p, q) => p.a - q.a);
  const out: PanoLadrillo[] = [];
  let desde = s0, dentado: number | null = null;
  const pano = (a: number, b: number, dentadoA: number | null, dentadoB: number | null) => {
    if (b - a <= MIN) return;
    const pz = recortarFranja(contorno, s, dentadoA === null ? s0 - 1 : a - DENTRO, dentadoB === null ? s1 + 1 : b + DENTRO);
    if (pz.length >= 3) out.push({ a, b, dentadoA, dentadoB, pz });
  };
  cortes.forEach((c) => {
    pano(desde, c.a, dentado, c.asoma);
    if (c.b > desde) { desde = c.b; dentado = c.asoma; }
  });
  pano(desde, s1, dentado, null);
  return out;
}

/** Diente de concreto de una columna en una hilada de su muro: caja desde la cara de la columna (`o`) hacia el paño (`u`). */
export interface Diente { o: P2; u: P2; largo: number; ancho: number; z0: number; z1: number }

/** Dientes de concreto de los extremos de un paño entre z0 y z1: en las hiladas pares el ladrillo se mete 5 cm y ahí llena
 *  la columna, como en la elevación del muro. Asoman 1.5 mm de su columna, que así no se marca donde siguen. */
export function dientesPano([x1, y1, x2, y2]: [number, number, number, number], t: number, q: PanoLadrillo, z0: number, z1: number, hilada: number): Diente[] {
  const L = Math.hypot(x2 - x1, y2 - y1) || 1, u: P2 = [(x2 - x1) / L, (y2 - y1) / L], out: Diente[] = [];
  if (q.b - q.a < 4 * DENTADO || !(hilada > 0.02)) return out;
  ([[q.a, q.dentadoA, 1], [q.b, q.dentadoB, -1]] as const).forEach(([s, asoma, k]) => {
    if (asoma === null) return;
    const e: P2 = [u[0] * k, u[1] * k], o: P2 = [x1 + u[0] * s, y1 + u[1] * s];
    for (let z = z0 + hilada; z < z1 - 0.02; z += 2 * hilada) out.push({ o, u: e, largo: DENTADO, ancho: t + 2 * asoma + 0.003, z0: z, z1: Math.min(z + hilada, z1) });
  });
  return out;
}

export interface PiezaAlb3D {
  tipo: "cimiento" | "sobrecimiento" | "columna" | "solera";
  /** Muros a los que pertenece («nivel|label»): se ve si alguno se ve. */
  muros: string[];
  pz: P2[]; z0: number; z1: number;
  /** Lo que asoma del muro que la atraviesa (m). */
  asoma?: number;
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

/** Los muros de albañilería del diseño de cara a cara de sus columnas en su posición física (cimientoAlb.ts: muroFisico). */
export function murosFisicos(res: ResultadoAlbanileria, ed: Edificio, offs: Record<string, OffsetApoyo>): MuroAlb[] {
  const porId = new Map(ed.columnas.map((c) => [c.id, c]));
  return res.muros.filter(esMuroAlb).map((m) => muroFisico(m, (id) => { const c = porId.get(id); return c && huellaColumna(columnaFisica(c, offs[id])); }));
}

/** Lo que el diseño de albañilería agrega al modelo extruido. `linderos`: los cimientos excéntricos (useAlbanileriaStore);
 *  `offs`: las columnas movidas; `zapatas`: donde termina el cimiento corrido de una columna con zapata. */
export function albanileria3D(res: ResultadoAlbanileria, ed: Edificio, linderos: Record<string, 1 | -1>, offs: Record<string, OffsetApoyo> = {},
                              zapatas: { x0: number; y0: number; x1: number; y1: number }[] = []): Albanileria3D {
  const ladrillo = new Map<string, [number, number]>(), piezas: PiezaAlb3D[] = [];
  const muros = murosFisicos(res, ed, offs), porId = new Map(muros.map((m) => [m.id, m])), cimientos = huellasCimientos(muros, linderos, zapatas);
  muros.forEach((m) => {
    const npt = nptMuro(ed, m);
    if (npt === null) return;
    const hs = m.solera.h / 100, conSolera = !soleraModelada(ed, m), cotas = cotasCimiento(m);
    ladrillo.set(m.id, [npt + (cotas?.ladrillo ?? 0), npt + m.hp - (conSolera ? hs : 0)]);
    if (conSolera) {
      const texto = `${m.solera.tipo} (${seccionTxt(m.solera.b / 100, m.solera.h / 100)}) · viga solera de ${m.label}`;
      panosMuro(m).forEach(([a, b]) => piezas.push({ tipo: "solera", muros: [m.id], pz: franjaMuro(m, a, b, m.solera.b / 100), z0: npt + m.hp - hs, z1: npt + m.hp, texto }));
    }
    const c = m.cimiento;
    if (c && cotas) {
      // Entre columnas, como el muro: ellas bajan hasta el cimiento
      panosMuro(m).forEach(([a, b]) => piezas.push({ tipo: "sobrecimiento", muros: [m.id], pz: franjaMuro(m, a, b, c.sobrecimiento.b), z0: npt + cotas.cimiento, z1: npt + cotas.ladrillo,
        texto: `${m.label} · sobrecimiento ${seccionTxt(c.sobrecimiento.b, c.sobrecimiento.h)}` }));
      piezas.push({ tipo: "cimiento", muros: [m.id], pz: cimientos.get(m.id)!.pz, z0: npt + cotas.fondo, z1: npt + cotas.cimiento,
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
      z0: npt + base, z1: nv.z, asoma: HOLGURA_COLUMNA, texto: `${c.tipo} (${seccionTxt(Math.min(c.bx, c.by) / 100, Math.max(c.bx, c.by) / 100)}) · columna de confinamiento` });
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
