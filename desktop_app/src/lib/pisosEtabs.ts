// Pisos típicos. Los definidos en ETABS (Story Data: Master Story y Similar To) solo se proponen en la ventana de cada
// módulo (vigas, columnas y losas): ninguno viene activado y se aplican al aceptar. En vigas y losas, la planta muestra
// solo los pisos maestros. En losas, un piso con otra planta que la de su maestro no se puede agrupar.
import type { Edificio } from "../types/beamDTO";
import { tramosPano } from "./losas3d";

/** Cada piso maestro con los que son similares a él (patrón: el maestro); solo grupos de 2 o más pisos. */
export function tipicosEtabs(ed: Edificio): { niveles: string[]; patron: string }[] {
  const orden = [...ed.niveles].sort((a, b) => a.z - b.z);
  return orden.filter((n) => n.es_maestro).map((m) => ({ patron: m.nombre, niveles: orden.filter((n) => n === m || n.similar_a === m.nombre).map((n) => n.nombre) }))
    .filter((g) => g.niveles.length > 1);
}

/** Pisos típicos de ETABS como nivel → «Típico k»: la propuesta de las ventanas de vigas y columnas. */
export function gruposEtabs(ed: Edificio): Record<string, string> {
  const out: Record<string, string> = {};
  tipicosEtabs(ed).forEach((g, k) => g.niveles.forEach((n) => { out[n] = `Típico ${k + 1}`; }));
  return out;
}

const enGrupo = (g: string | undefined): g is string => !!g && g !== "Independiente";

/** Pisos típicos elegidos, en los niveles que existen en este modelo. */
export function gruposPisosVigentes(ed: Edificio, gp: Record<string, string>): Record<string, string> {
  const niveles = new Set(ed.niveles.map((n) => n.nombre));
  return Object.fromEntries(Object.entries(gp).filter(([k]) => niveles.has(k)));
}

/** Se reimportó el mismo edificio (el mismo archivo de ETABS o la mayoría de sus elementos en su sitio, aunque cambien
 *  cotas o pisos): lo que el usuario agrupó y decidió por elemento sigue valiendo. Los ids «T1-A» se repiten entre edificios. */
export function mismoModelo(a: Edificio | null, b: Edificio): boolean {
  if (!a) return false;
  if (a.info?.archivo && a.info.archivo === b.info?.archivo) return true;
  const sitios = (e: Edificio) => new Map<string, number[]>([
    ...e.vigas.map((v): [string, number[]] => [`v|${v.id_viga}`, [v.x1, v.y1, v.x2, v.y2]]), ...e.columnas.map((c): [string, number[]] => [`c|${c.id}`, [c.x, c.y]]),
    ...e.placas.map((p): [string, number[]] => [`p|${p.id}`, [p.x1, p.y1, p.x2, p.y2]])]);
  const A = sitios(a), B = sitios(b);
  const iguales = [...A].filter(([k, p]) => B.get(k)?.every((q, i) => Math.abs(q - p[i]) < 0.5)).length;
  return iguales > 0 && iguales >= 0.5 * Math.max(A.size, B.size);
}

/** Niveles del piso típico de vigas de `nivel` (de abajo hacia arriba; él solo si es independiente). */
export function nivelesDelGrupo(ed: Edificio, gp: Record<string, string>, nivel: string): Edificio["niveles"] {
  const g = gp[nivel];
  const orden = [...ed.niveles].sort((a, b) => a.z - b.z);
  return enGrupo(g) ? orden.filter((n) => gp[n.nombre] === g) : orden.filter((n) => n.nombre === nivel);
}

/** Piso maestro del piso típico de `nivel`: el que ETABS marca como maestro (Story Data) o, si no hay, el más bajo. Es el
 *  que se muestra en la planta de vigas: su diseño es la envolvente de todo el grupo. */
export function pisoMaestro(ed: Edificio, gp: Record<string, string>, nivel: string): string {
  const grupo = nivelesDelGrupo(ed, gp, nivel);
  return (grupo.find((n) => n.es_maestro) ?? grupo[0])?.nombre ?? nivel;
}

/** Niveles que se recorren en la planta de vigas: los pisos maestros y los independientes, de abajo hacia arriba. */
export function pisosMaestros(ed: Edificio, gp: Record<string, string>): string[] {
  return [...ed.niveles].sort((a, b) => a.z - b.z).map((n) => n.nombre).filter((n) => pisoMaestro(ed, gp, n) === n);
}

/** Pisos de un grupo típico: «Story1–Story9» si son seguidos; si no, uno por uno. */
export function textoPisos(ed: Edificio, pisos: string[]): string {
  const orden = [...ed.niveles].sort((a, b) => a.z - b.z).map((n) => n.nombre), g = orden.filter((n) => pisos.includes(n));
  return g.length > 1 && orden.indexOf(g[g.length - 1]) - orden.indexOf(g[0]) === g.length - 1 ? `${g[0]}–${g[g.length - 1]}` : g.join(", ");
}

/** Los pisos que engloba el maestro de `nivel`; null si es un piso independiente. */
export function rangoPisos(ed: Edificio, gp: Record<string, string>, nivel: string): string | null {
  const grupo = nivelesDelGrupo(ed, gp, nivel);
  return grupo.length > 1 ? textoPisos(ed, grupo.map((n) => n.nombre)) : null;
}

// ------------------------------------------------------------------------------------------------ misma planta (losas)
const PASO = 0.25;                                      // m, cuadrícula con que se comparan las plantas
const JUNTO = 0.3;                                      // m, el mismo apoyo (al eje o a la cara)
const H_CHATA = 25;                                     // cm, la chata no apoya la losa (motor: losas_engine.H_CHATA)
type Segmento = number[];
/** Losa de cada piso en la cuadrícula («» sin losa; si no, lo que define su diseño) y sus apoyos: vigas peraltadas y muros,
 *  vigas chatas y columnas sueltas bajo la losa. */
interface PlantaPiso { losa: string[][]; apoyos: Segmento[]; chatas: Segmento[]; columnas: number[][] }
const PLANTAS = new WeakMap<Edificio, { pisos: Map<string, PlantaPiso>; pares: Map<string, boolean> }>();
const plantasDe = (ed: Edificio) => { const p = PLANTAS.get(ed) ?? { pisos: new Map<string, PlantaPiso>(), pares: new Map<string, boolean>() }; PLANTAS.set(ed, p); return p; };

const cerca = (x: number, y: number, lista: Segmento[]): boolean => lista.some(([p, q, r, s]) => {
  const dx = r - p, dy = s - q, t = Math.max(0, Math.min(1, ((x - p) * dx + (y - q) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - p - t * dx, y - q - t * dy) <= JUNTO;
});

/** Lo que define el diseño de una losa del modelo: espesor, tipo, sentido (si reparte en uno), nervios y, en membranas (el
 *  espesor no es el de la losa), su sección. */
function claveLosa(l: Edificio["losas"][number]): string {
  const q = l as typeof l & { angulo?: number; una_direccion?: boolean; membrana?: boolean; seccion?: string; bw?: number; s?: number; hf?: number };
  const nervada = !!q.tipo && q.tipo !== "maciza", sentido = nervada || q.una_direccion ? (Math.abs(Math.cos(((q.angulo ?? 0) * Math.PI) / 180)) >= 0.7071 ? "X" : "Y") : "";
  return [Math.round(q.espesor * 1000), q.tipo ?? "", sentido, ...(nervada ? [q.h, q.bw, q.s, q.hf] : []), q.membrana ? q.seccion ?? "" : ""].join("|");
}

function plantaPiso(ed: Edificio, nivel: string): PlantaPiso {
  const { pisos } = plantasDe(ed), hecha = pisos.get(nivel);
  if (hecha) return hecha;
  const losas = ed.losas.filter((l) => !l.z?.length), xs = losas.flatMap((l) => l.poligono.map((p) => p[0])), ys = losas.flatMap((l) => l.poligono.map((p) => p[1]));
  const x0 = Math.min(...xs), y0 = Math.min(...ys), nx = xs.length ? Math.ceil((Math.max(...xs) - x0) / PASO) : 0, ny = ys.length ? Math.ceil((Math.max(...ys) - y0) / PASO) : 0;
  const losa = Array.from({ length: ny }, () => new Array<string>(nx).fill(""));
  losas.filter((l) => l.nivel === nivel).forEach((l) => {
    const clave = claveLosa(l);
    losa.forEach((fila, j) => tramosPano(l.poligono, true, y0 + (j + 0.5) * PASO).forEach(([a, b]) => {
      for (let i = Math.max(0, Math.ceil((a - x0) / PASO - 0.5)); i < nx && x0 + (i + 0.5) * PASO <= b; i++) fila[i] = clave;
    }));
  });
  const vigas = [...ed.vigas, ...(ed.vigas_secundarias ?? [])].filter((v) => v.nivel === nivel), eje = (v: { x1: number; y1: number; x2: number; y2: number }): Segmento => [v.x1, v.y1, v.x2, v.y2];
  const apoyos = [...vigas.filter((v) => v.h > H_CHATA).map(eje), ...ed.placas.filter((p) => !p.nivel || p.nivel === nivel).map(eje)];
  const nueva = { losa, apoyos, chatas: vigas.filter((v) => v.h <= H_CHATA).map(eje),
    columnas: ed.columnas.filter((c) => c.nivel === nivel && !cerca(c.x, c.y, apoyos)).map((c) => [c.x, c.y]) };
  pisos.set(nivel, nueva);
  return nueva;
}

/** Algún apoyo de `a` sigue más de 1 m sin otro de `b` al lado. */
const apoyoSuelto = (a: Segmento[], b: Segmento[]): boolean => a.some(([x1, y1, x2, y2]) => {
  const L = Math.hypot(x2 - x1, y2 - y1), n = Math.max(1, Math.ceil(L / PASO));
  let solo = 0;
  for (let k = 0; k <= n; k++) {
    solo = cerca(x1 + ((x2 - x1) * k) / n, y1 + ((y2 - y1) * k) / n, b) ? 0 : solo + L / n;
    if (solo > 1) return true;
  }
  return false;
});

/** Una zona seguida de 1 m² o más con losa distinta, sin contar lo de menos de 50 cm de ancho (la losa dibujada al eje o a la cara). */
function losaDistinta(A: string[][], B: string[][]): boolean {
  const distinta = (j: number, i: number) => A[j]?.[i] !== B[j]?.[i], ancha = A.map((f) => f.map(() => false));
  for (let j = 0; j + 1 < A.length; j++) for (let i = 0; i + 1 < A[j].length; i++) {
    if (distinta(j, i) && distinta(j, i + 1) && distinta(j + 1, i) && distinta(j + 1, i + 1)) ancha[j][i] = ancha[j][i + 1] = ancha[j + 1][i] = ancha[j + 1][i + 1] = true;
  }
  const minimo = Math.round(1 / (PASO * PASO));
  for (let j = 0; j < ancha.length; j++) for (let i = 0; i < ancha[j].length; i++) {
    if (!ancha[j][i]) continue;
    const cola = [[j, i]];
    ancha[j][i] = false;
    for (let k = 0; k < cola.length; k++) {
      if (cola.length >= minimo) return true;
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dj, di]) => { const v = cola[k][0] + dj, w = cola[k][1] + di; if (ancha[v]?.[w]) { ancha[v][w] = false; cola.push([v, w]); } });
    }
  }
  return false;
}

/** Dos pisos con la misma planta de losas: la misma losa (contorno, vanos, espesor, tipo y sentido) y los mismos apoyos
 *  (vigas, muros y columnas). Las cargas no se comparan: el grupo se diseña con las del maestro que elige el usuario. */
export function mismaPlanta(ed: Edificio, a: string, b: string): boolean {
  if (a === b) return true;
  if (![a, b].every((q) => ed.niveles.some((n) => n.nombre === q))) return false;
  const { pares } = plantasDe(ed), par = [a, b].sort().join("|"), previo = pares.get(par);
  if (previo !== undefined) return previo;
  const A = plantaPiso(ed, a), B = plantaPiso(ed, b), sinPar = (p: number[][], q: number[][]) => p.some(([x, y]) => !q.some(([u, v]) => Math.hypot(x - u, y - v) <= JUNTO));
  const misma = !apoyoSuelto(A.apoyos, B.apoyos) && !apoyoSuelto(B.apoyos, A.apoyos) && !apoyoSuelto(A.chatas, B.chatas) && !apoyoSuelto(B.chatas, A.chatas)
    && !sinPar(A.columnas, B.columnas) && !sinPar(B.columnas, A.columnas) && !losaDistinta(A.losa, B.losa);
  pares.set(par, misma);
  return misma;
}
