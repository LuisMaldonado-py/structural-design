// Lienzo de un plano de primitivas (PlanoMuro) y los símbolos comunes de los detalles en elevación: niveles (NPT, NFZ),
// marcas de corte, columnas cortadas con su rotura, rótulos de barras con línea guía y de estribos con su □. Mismo estilo
// en vigas de cimentación y pórticos; lo dibuja igual la vista AUTOCAD y el motor (autocad_muro_engine).
import { formatoCota, repartirBordes, ubicarRotulo, type CajaTexto, type LugarTexto, type MurosUnidos, type Trazo } from "./geometria";
import { achurado, type TipoAchurado } from "./patronesAchurado";
import type { P2 } from "./piezasTransversales";
import { ALTURA_TEXTO, FILA_COTA_PLANO, H_ACERO, H_TEXTO, SEP_COTA_PLANO, alturaCota, lineaCotaAlineada, type BarraPlano, type CapaPlano, type ColorPlano, type CotaPlano, type MaterialRelleno, type PlanoMuro, type RolTrazo, type TextoPlano } from "./planoMuro";
import { anchoRomans } from "./fuenteRomans";
import { ESTRIBO, rotuloEnPlano } from "./rotuloArmado";

export interface Lienzo {
  p: PlanoMuro;
  /** Altura de texto y de los rótulos de acero, separación a la primera fila de cotas y entre filas (m, a la escala del plano). */
  HT: number; HA: number; SEP: number; FILA: number;
  linea(capa: CapaPlano, rol: RolTrazo, puntos: P2[], o?: { segmentado?: boolean; grosor?: number; cerrado?: boolean; color?: ColorPlano }): void;
  texto(capa: TextoPlano["capa"], t: string, p: P2, alinear?: TextoPlano["alinear"], altura?: TextoPlano["altura"], giro?: number, color?: ColorPlano): void;
  /** Cota de un elemento o su acero (texto a H_ACERO); `general`: la de la planta (entre ejes), a la altura de siempre. */
  cota(vertical: boolean, a: number, b: number, pos: number, ref: number, texto?: string, general?: boolean): void;
  /** Cota alineada de p1 a p2, con su línea a `sep` m a la izquierda de p1→p2 (negativo: a la derecha; 0: sobre el segmento). */
  cotaAlineada(p1: P2, p2: P2, sep: number, texto?: string, tp?: P2): void;
  barra(c: P2, r: number, color?: ColorPlano): void;
  achurar(tipo: TipoAchurado, contornos: P2[][]): void;
  /** Relleno de la vista app (un muro unido): una sola figura, sin borde. */
  rellenar(capa: CapaPlano, contornos: P2[][], material?: MaterialRelleno): void;
  /** Cierra el plano: su caja es la de todo lo dibujado más `margen`. */
  cerrar(margen?: number): PlanoMuro;
}

export function lienzo(nombre: string, escala = 1): Lienzo {
  const p: PlanoMuro = { nombre, trazos: [], barras: [], textos: [], cotas: [], achurados: [], caja: [0, 0, 0, 0], escala };
  const HT = H_TEXTO * escala;
  return {
    p, HT, HA: H_ACERO * escala, SEP: SEP_COTA_PLANO * escala, FILA: FILA_COTA_PLANO * escala,
    linea: (capa, rol, puntos, o = {}) => { p.trazos.push({ capa, rol, puntos, cerrado: !!o.cerrado, segmentado: !!o.segmentado, grosor: o.grosor, ...(o.color ? { color: o.color } : {}) }); },
    texto: (capa, t, q, alinear = "centro", altura = "texto", giro, color) => { p.textos.push({ capa, texto: t, p: q, altura, alinear, ...(giro ? { giro } : {}), ...(color ? { color } : {}) }); },
    cota: (vertical, a, b, pos, ref, texto, general) => { if (Math.abs(b - a) > 1e-4) p.cotas.push({ vertical, a: Math.min(a, b), b: Math.max(a, b), pos, ref, texto: texto ?? formatoCota(Math.abs(b - a)), ...(general ? {} : { detalle: true }) }); },
    cotaAlineada: (p1, p2, sep, texto, tp) => { const d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]); if (d > 1e-4) p.cotas.push({ vertical: false, a: 0, b: 0, pos: 0, ref: 0, texto: texto ?? formatoCota(d), p1, p2, sep, ...(tp ? { tp } : {}), detalle: true }); },
    barra: (c, r, color) => { p.barras.push({ c, r, ...(color ? { color } : {}) } as BarraPlano); },
    achurar: (tipo, contornos) => { p.achurados!.push(achurado(tipo, contornos, escala)); },
    rellenar: (capa, contornos, material) => { (p.rellenos ??= []).push({ capa, contornos, ...(material ? { material } : {}) }); },
    cerrar: (margen = 0.3) => { p.caja = cajaDe(p, margen); return p; },
  };
}

/** Caja de todo lo dibujado (m), con los textos por su ancho real en AutoCAD (lib/fuenteRomans.ts). */
export function cajaDe(p: PlanoMuro, margen = 0): [number, number, number, number] {
  const xs: number[] = [], ys: number[] = [];
  const pt = (q: P2) => { xs.push(q[0]); ys.push(q[1]); };
  p.trazos.forEach((t) => t.puntos.forEach(pt));
  p.barras.forEach((b) => pt(b.c));
  p.achurados?.forEach((a) => a.contornos.flat().forEach(pt));
  p.rellenos?.forEach((a) => a.contornos.flat().forEach(pt));
  const e = p.escala ?? 1;
  p.textos.forEach((t) => {
    const h = ALTURA_TEXTO[t.altura] * e, w = anchoRomans(t.texto, h);
    if (t.giro) { pt([t.p[0] - h, t.p[1] - w / 2]); pt([t.p[0] + h, t.p[1] + w / 2]); return; }
    const x0 = t.alinear === "centro" ? t.p[0] - w / 2 : t.alinear === "der" ? t.p[0] - w : t.p[0];
    pt([x0, t.p[1] - h]); pt([x0 + w, t.p[1] + h]);
  });
  p.cotas.forEach((c) => {
    if (c.p1 && c.p2) { const q = lineaCotaAlineada(c), k = 0.08 * e; pt(q.a); pt(q.b); if (c.tp) { pt([c.tp[0] - k, c.tp[1] - k]); pt([c.tp[0] + k, c.tp[1] + k]); } pt([q.a[0] + q.n[0] * k, q.a[1] + q.n[1] * k]); pt([q.b[0] + q.n[0] * k, q.b[1] + q.n[1] * k]); return; }
    if (c.vertical) { pt([c.pos + 0.08 * e, c.a]); pt([c.pos, c.b]); } else { pt([c.a, c.pos - 0.08 * e]); pt([c.b, c.pos]); }
  });
  if (!xs.length) return [0, 0, 0, 0];
  return [Math.min(...xs) - margen, Math.min(...ys) - margen, Math.max(...xs) + margen, Math.max(...ys) + margen];
}

/** El plano desplazado (dx, dy): así se arman hojas con varios planos (planta 1:50 y elevaciones 1:25). */
export function trasladar(p: PlanoMuro, dx: number, dy: number): PlanoMuro {
  const m = (q: P2): P2 => [q[0] + dx, q[1] + dy];
  return {
    ...p,
    trazos: p.trazos.map((t) => ({ ...t, puntos: t.puntos.map(m) })),
    barras: p.barras.map((b) => ({ ...b, c: m(b.c) })),
    textos: p.textos.map((t) => ({ ...t, p: m(t.p) })),
    cotas: p.cotas.map((c): CotaPlano => (c.p1 && c.p2 ? { ...c, p1: m(c.p1), p2: m(c.p2), ...(c.tp ? { tp: m(c.tp) } : {}) } : c.vertical ? { ...c, a: c.a + dy, b: c.b + dy, pos: c.pos + dx, ref: c.ref + dx } : { ...c, a: c.a + dx, b: c.b + dx, pos: c.pos + dy, ref: c.ref + dy })),
    achurados: p.achurados?.map((a) => ({ ...a, contornos: a.contornos.map((c) => c.map(m)) })),
    rellenos: p.rellenos?.map((a) => ({ ...a, contornos: a.contornos.map((c) => c.map(m)) })),
    caja: [p.caja[0] + dx, p.caja[1] + dy, p.caja[2] + dx, p.caja[3] + dy],
  };
}

/** Hoja: el primer plano queda donde está y los demás debajo, alineados a su izquierda, separados `sep` (m). */
export function apilar(planos: PlanoMuro[], sep = 0.8): PlanoMuro[] {
  if (!planos.length) return [];
  const x0 = planos[0].caja[0];
  let y = planos[0].caja[1] - sep;
  return planos.map((p, i) => {
    if (!i) return p;
    const q = trasladar(p, x0 - p.caja[0], y - p.caja[3]);
    y = q.caja[1] - sep;
    return q;
  });
}

/** Caja común de varios planos ya ubicados. */
const cajaComun = (ps: PlanoMuro[]): CajaPlano =>
  [Math.min(...ps.map((p) => p.caja[0])), Math.min(...ps.map((p) => p.caja[1])), Math.max(...ps.map((p) => p.caja[2])), Math.max(...ps.map((p) => p.caja[3]))];

/** Planos uno al lado del otro, alineados arriba, en filas de hasta `ancho` m (elevaciones de muros, cortes). */
export function enFilas(planos: PlanoMuro[], ancho: number, sep = 0.8): PlanoMuro[] {
  let x = 0, y = 0, alto = 0;
  return planos.map((p) => {
    const w = p.caja[2] - p.caja[0];
    if (x > 0 && x + w > ancho) { x = 0; y -= alto + sep; alto = 0; }
    const q = trasladar(p, x - p.caja[0], y - p.caja[3]);
    x += w + sep;
    alto = Math.max(alto, p.caja[3] - p.caja[1]);
    return q;
  });
}

/** Hoja por grupos de planos ya ubicados entre sí: el primero queda donde está y cada grupo siguiente va debajo,
 *  alineado a la izquierda, separado `sep` (m). */
export function apilarGrupos(grupos: PlanoMuro[][], sep = 0.8): PlanoMuro[] {
  const con = grupos.filter((g) => g.length);
  if (!con.length) return [];
  const x0 = cajaComun(con[0])[0];
  let y = cajaComun(con[0])[1] - sep;
  return con.flatMap((g, i) => {
    if (!i) return g;
    const c = cajaComun(g), dx = x0 - c[0], dy = y - c[3];
    y -= c[3] - c[1] + sep;
    return g.map((p) => trasladar(p, dx, dy));
  });
}

/** Caja x0, y0, x1, y1 (m). */
export type CajaPlano = [number, number, number, number];
/** La caja r sin las cajas `obs` (en rectángulos): el suelo no se achura sobre el concreto, ni el cimiento corrido
 *  dentro de una zapata. */
export function restar(r: CajaPlano, obs: CajaPlano[]): CajaPlano[] {
  let partes: CajaPlano[] = [r];
  obs.forEach(([a0, b0, a1, b1]) => {
    partes = partes.flatMap((q): CajaPlano[] => {
      const [x0, y0, x1, y1] = q;
      if (a0 >= x1 || a1 <= x0 || b0 >= y1 || b1 <= y0) return [q];
      return ([[x0, y0, a0, y1], [a1, y0, x1, y1], [Math.max(x0, a0), y0, Math.min(x1, a1), b0], [Math.max(x0, a0), b1, Math.min(x1, a1), y1]] as CajaPlano[])
        .filter(([p0, q0, p1, q1]) => p1 - p0 > 0.01 && q1 - q0 > 0.01);
    });
  });
  return partes;
}

/** Lo que queda del intervalo [lo, hi] sin los intervalos `quita`. */
export function tramosLibres(lo: number, hi: number, quita: [number, number][]): [number, number][] {
  let partes: [number, number][] = [[lo, hi]];
  quita.forEach(([a, b]) => {
    partes = partes.flatMap(([p, q]): [number, number][] => (b <= p || a >= q ? [[p, q]] : [...(a > p ? [[p, a]] : []), ...(b < q ? [[b, q]] : [])] as [number, number][]));
  });
  return partes.filter(([p, q]) => q - p > 1e-3);
}

const areaPol = (pz: number[][]) => pz.reduce((s, a, k) => { const b = pz[(k + 1) % pz.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
/** Cajas que cubren la huella de un apoyo en planta: la suya si es un rectángulo con los ejes (o casi: vigas con el
 *  extremo en inglete, columnas circulares), sus franjas verticales si es ortogonal (columnas en T o L); ninguna si va
 *  inclinada (no se recorta contra ella). */
export function cajasPoligono(pz: number[][]): CajaPlano[] {
  const c = cajaPol(pz);
  const ortogonal = pz.every((p, i) => { const q = pz[(i + 1) % pz.length]; return Math.abs(p[0] - q[0]) < 1e-4 || Math.abs(p[1] - q[1]) < 1e-4; });
  if (ortogonal && pz.length > 4) {
    const xs = [...new Set(pz.map((p) => Math.round(p[0] * 1e4) / 1e4))].sort((a, b) => a - b);
    return xs.slice(0, -1).flatMap((x0, i) => {
      const xm = (x0 + xs[i + 1]) / 2;
      // Lados horizontales que cruzan la vertical xm: entran y salen del polígono, de abajo arriba
      const ys = pz.flatMap((p, k) => ((p[0] - xm) * (pz[(k + 1) % pz.length][0] - xm) < 0 ? [p[1]] : [])).sort((a, b) => a - b);
      return ys.filter((_, j) => j % 2 === 0 && j + 1 < ys.length).map((y, j): CajaPlano => [x0, y, xs[i + 1], ys[2 * j + 1]]);
    });
  }
  return Math.abs(areaPol(pz)) >= 0.75 * (c.x1 - c.x0) * (c.y1 - c.y0) ? [[c.x0, c.y0, c.x1, c.y1]] : [];
}

/** Producto escalar relativo de los lados que llegan a cada vértice: ≈ 0 en un ángulo recto. */
const cosenos = (pz: P2[]): number[] => pz.map((p, i) => {
  const a = pz[(i + pz.length - 1) % pz.length], b = pz[(i + 1) % pz.length], u = [p[0] - a[0], p[1] - a[1]], v = [b[0] - p[0], b[1] - p[1]];
  return (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]) || 1);
});
const deAngulosRectos = (pz: P2[]): boolean => cosenos(pz).every((c) => Math.abs(c) <= 0.02);

/** Franjas verticales de una huella entre sus vértices: cada una con sus lados de abajo y de arriba, inclinados si lo son los
 *  de la huella: [[x0, y], [x1, y], [x1, y], [x0, y]]. */
function franjas(pz: P2[]): P2[][] {
  const xs = pz.map((p) => p[0]).sort((a, b) => a - b).filter((x, i, v) => i === 0 || x - v[i - 1] > 1e-3);
  const en = ([a, b]: [P2, P2], x: number) => a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, (x - a[0]) / (b[0] - a[0])));
  return xs.slice(1).flatMap((x1, i) => {
    const x0 = xs[i], xm = (x0 + x1) / 2;
    const ls = pz.map((a, k): [P2, P2] => [a, pz[(k + 1) % pz.length]]).filter(([a, b]) => (a[0] - xm) * (b[0] - xm) < 0).sort((p, q) => en(p, xm) - en(q, xm));
    return ls.filter((_, j) => j % 2 === 0 && j + 1 < ls.length).map((l, j): P2[] => [[x0, en(l, x0)], [x1, en(l, x1)], [x1, en(ls[2 * j + 1], x1)], [x0, en(ls[2 * j + 1], x0)]]);
  });
}

/** Huella de una columna en piezas convexas para recortar losas y muros a su cara. Solo se parte la no típica con entrantes
 *  (forma «P»: con lados inclinados o más vértices que una T); R, C, T y L quedan enteras y se recortan como siempre. */
export function piezasColumna(h: P2[]): P2[][] {
  if (esConvexa(h) || (h.length <= 8 && deAngulosRectos(h))) return [h];
  return franjas(h).map((q) => q.filter((p, i) => { const a = q[(i + 3) % 4]; return Math.hypot(p[0] - a[0], p[1] - a[1]) > 1e-6; }));
}

/** Huella de una columna para `cajasPoligono`: la no típica («P») con lados inclinados, en peldaños de 10 cm de alto como
 *  máximo (y no menos de 2 de ancho); las demás, ella. */
export function peldanosColumna(h: P2[], forma?: string): P2[][] {
  if (forma !== "P" || h.every((p, i) => { const q = h[(i + 1) % h.length]; return Math.abs(p[0] - q[0]) < 1e-4 || Math.abs(p[1] - q[1]) < 1e-4; })) return [h];
  return franjas(h).flatMap(([a, b, c, d]) => {
    const dx = b[0] - a[0], di = b[1] - a[1], ds = c[1] - d[1], n = Math.max(1, Math.min(Math.ceil(Math.max(Math.abs(di), Math.abs(ds)) / 0.1), Math.floor(dx / 0.02)));
    return Array.from({ length: n }, (_, k) => { const m = (k + 0.5) / n; return rect(a[0] + (dx * k) / n, a[1] + di * m, a[0] + (dx * (k + 1)) / n, d[1] + ds * m); });
  });
}

/** Borde de la unión de cajas que no se solapan, sin las líneas entre ellas ni lo que va contra las cajas `tapadas`
 *  (su cara ya está dibujada): el contorno de un achurado recortado. */
export function bordeCajas(cajas: CajaPlano[], tapadas: CajaPlano[] = []): [P2, P2][] {
  const e = 1e-4, todas = [...cajas, ...tapadas];
  const dentro = (x: number, y: number) => todas.some(([a0, b0, a1, b1]) => x > a0 + e / 2 && x < a1 - e / 2 && y > b0 + e / 2 && y < b1 - e / 2);
  const out: [P2, P2][] = [];
  cajas.forEach(([x0, y0, x1, y1]) => {
    // Cada lado partido en las coordenadas de las demás; queda lo que no tiene otra caja del lado de afuera
    ([[x0, x1, y0, -1, true], [x0, x1, y1, 1, true], [y0, y1, x0, -1, false], [y0, y1, x1, 1, false]] as [number, number, number, number, boolean][]).forEach(([lo, hi, fijo, n, hor]) => {
      const cortes = [...new Set([lo, hi, ...todas.flatMap((c) => (hor ? [c[0], c[2]] : [c[1], c[3]])).filter((v) => v > lo && v < hi)])].sort((a, b) => a - b);
      let ini: number | null = null;
      cortes.forEach((v, i) => {
        const sig = cortes[i + 1], m = sig === undefined ? 0 : (v + sig) / 2;
        const libre = sig !== undefined && !(hor ? dentro(m, fijo + n * e) : dentro(fijo + n * e, m));
        if (libre && ini === null) ini = v;
        if (!libre && ini !== null) { out.push(hor ? [[ini, fijo], [v, fijo]] : [[fijo, ini], [fijo, v]]); ini = null; }
      });
    });
  });
  return out;
}

function esConvexa(pz: P2[]): boolean {
  const signo = pz.map((a, i) => { const b = pz[(i + 1) % pz.length], c = pz[(i + 2) % pz.length]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]); });
  return signo.every((s) => s >= -1e-9) || signo.every((s) => s <= 1e-9);
}

/** Piezas convexas de una huella: ella si es convexa, sus cajas si es ortogonal (T, L) y si no su envolvente. */
function convexas(pz: P2[]): P2[][] {
  if (esConvexa(pz)) return [pz];
  const cajas = cajasPoligono(pz);
  if (cajas.length > 1) return cajas.map((q) => rect(...q));
  // Envolvente (cadena monótona)
  const ps = [...pz].sort((a, b) => a[0] - b[0] || a[1] - b[1]), giro = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const cadena = (qs: P2[]) => qs.reduce<P2[]>((h, p) => { while (h.length >= 2 && giro(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop(); h.push(p); return h; }, []);
  return [[...cadena(ps).slice(0, -1), ...cadena([...ps].reverse()).slice(0, -1)]];
}

/** El polígono del lado izquierdo de a→b (Sutherland–Hodgman). */
function semiplano(pz: P2[], a: P2, b: P2): P2[] {
  const lado = (p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const out: P2[] = [];
  pz.forEach((p, i) => {
    const q = pz[(i + 1) % pz.length], dp = lado(p), dq = lado(q);
    if (dp >= 0) out.push(p);
    if ((dp >= 0) !== (dq >= 0)) { const t = dp / (dp - dq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  });
  return out;
}

/** El polígono sin las huellas `quita` (columnas, placas): piezas que no se solapan. Lo que apenas toca una huella (un
 *  muro unido en inglete a una placa) queda entero. */
export function restarHuellas(pz: P2[], quita: P2[][]): P2[][] {
  let piezas: P2[][] = [pz];
  // Solo las huellas cuya caja toca la de la pieza: las demás no le quitan nada
  const k = cajaPol(pz), cerca = quita.filter((q) => { const c = cajaPol(q); return !(k.x0 >= c.x1 || k.x1 <= c.x0 || k.y0 >= c.y1 || k.y1 <= c.y0); });
  cerca.flatMap(convexas).forEach((c0) => {
    const c = areaPol(c0) < 0 ? [...c0].reverse() : c0, cc = cajaPol(c);
    piezas = piezas.flatMap((p) => {
      const cp = cajaPol(p);
      if (cp.x0 >= cc.x1 || cp.x1 <= cc.x0 || cp.y0 >= cc.y1 || cp.y1 <= cc.y0) return [p];
      // ¿Se solapan de verdad? (lo común, recortado por todos los lados de la huella)
      if (Math.abs(areaPol(c.reduce((q, a, i) => (q.length ? semiplano(q, a, c[(i + 1) % c.length]) : q), p))) < 1e-6) return [p];
      // Lo de afuera de cada lado de la huella, dentro de los lados anteriores
      return c.map((a, i) => {
        const b = c[(i + 1) % c.length];
        return c.slice(0, i).reduce((q, a2, k) => (q.length ? semiplano(q, a2, c[k + 1]) : q), semiplano(p, b, a));
      }).filter((q) => q.length >= 3 && Math.abs(areaPol(q)) > 1e-6);
    });
  });
  return piezas;
}

/** Segmentos sueltos unidos por sus extremos comunes (a menos de `tol`) en polilíneas: cerradas si vuelven a su inicio.
 *  Los vértices intermedios alineados se quitan. Así un contorno sale a AutoCAD como una sola entidad. */
export function encadenar(segs: [P2, P2][], tol = 1e-3): { puntos: P2[]; cerrado: boolean }[] {
  const clave = (q: P2) => `${Math.round(q[0] / tol)},${Math.round(q[1] / tol)}`;
  const usados = new Set<number>(), porPunto = new Map<string, number[]>();
  segs.forEach(([a, b], i) => [a, b].forEach((q) => { const k = clave(q); porPunto.set(k, [...(porPunto.get(k) ?? []), i]); }));
  const siguiente = (q: P2): [number, P2] | null => {
    const i = (porPunto.get(clave(q)) ?? []).find((j) => !usados.has(j));
    if (i === undefined) return null;
    usados.add(i);
    const [a, b] = segs[i];
    return [i, clave(a) === clave(q) ? b : a];
  };
  const out: { puntos: P2[]; cerrado: boolean }[] = [];
  segs.forEach(([a, b], i) => {
    if (usados.has(i)) return;
    usados.add(i);
    const cadena: P2[] = [a, b];
    for (let s = siguiente(b); s; s = siguiente(cadena[cadena.length - 1])) cadena.push(s[1]);
    for (let s = siguiente(a); s; s = siguiente(cadena[0])) cadena.unshift(s[1]);
    const cerrado = cadena.length > 3 && clave(cadena[0]) === clave(cadena[cadena.length - 1]);
    if (cerrado) cadena.pop();
    // Sin vértices alineados (los tramos de un mismo lado cortados por el reparto de bordes)
    const n = cadena.length, limpia = cadena.filter((q, k) => {
      if (!cerrado && (k === 0 || k === n - 1)) return true;
      const p0 = cadena[(k - 1 + n) % n], p1 = cadena[(k + 1) % n];
      return Math.abs((q[0] - p0[0]) * (p1[1] - q[1]) - (q[1] - p0[1]) * (p1[0] - q[0])) > 1e-9;
    });
    out.push({ puntos: limpia, cerrado });
  });
  return out;
}

/** El segmento a→b sin lo que cae dentro de las huellas `quita`: los bordes de un muro llegan a la cara de la columna. */
export function segmentoFuera(a: P2, b: P2, quita: P2[][]): [P2, P2][] {
  const d: P2 = [b[0] - a[0], b[1] - a[1]], dentro: [number, number][] = [];
  quita.flatMap(convexas).forEach((c0) => {
    const c = areaPol(c0) < 0 ? [...c0].reverse() : c0;
    // Cyrus–Beck: el tramo de t ∈ [0, 1] a la izquierda de todos los lados
    const f = (i: number, x: number, y: number) => { const p = c[i], q = c[(i + 1) % c.length], le = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return ((q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0])) / le; };
    let t0 = 0, t1 = 1;
    for (let i = 0; i < c.length && t0 < t1; i++) {
      const f0 = f(i, a[0], a[1]), df = f(i, b[0], b[1]) - f0;
      if (Math.abs(df) < 1e-12) { if (f0 < 0) t1 = -1; continue; }
      if (df > 0) t0 = Math.max(t0, -f0 / df); else t1 = Math.min(t1, -f0 / df);
    }
    // Lo que corre por una cara (a menos de 1 mm adentro) no se quita
    const tm = (t0 + t1) / 2;
    if (t1 - t0 > 1e-6 && Math.min(...c.map((_, i) => f(i, a[0] + d[0] * tm, a[1] + d[1] * tm))) > 1e-3) dentro.push([t0, t1]);
  });
  const largo = Math.hypot(d[0], d[1]) || 1;
  return tramosLibres(0, 1, dentro.sort((p, q) => p[0] - q[0])).filter(([p, q]) => (q - p) * largo > 2e-3)
    .map(([p, q]) => [[a[0] + d[0] * p, a[1] + d[1] * p], [a[0] + d[0] * q, a[1] + d[1] * q]]);
}

/** Texto de un nivel: «NPT=+0.00», «NFZ=-1.50». */
export const textoNivel = (marca: string, y: number) => `${marca}=${y >= -1e-6 ? "+" : "-"}${Math.abs(y).toFixed(2)}`;

/** Nivel en elevación (como el NFZ de los planos de vigas): línea a la altura y, su marca y el texto a la derecha. */
export function nivel(L: Lienzo, x: number, y: number, marca: string, valor = y): void {
  const e = L.p.escala ?? 1;
  L.linea("rotulos", "guia", [[x - 0.05 * e, y], [x + 0.70 * e, y]]);
  L.linea("rotulos", "guia", [[x + 0.15 * e, y], [x + 0.10 * e, y + 0.06 * e], [x + 0.20 * e, y + 0.06 * e]], { cerrado: true });
  L.texto("rotulos", textoNivel(marca, valor), [x + 0.25 * e, y + 0.08 * e], "izq");
}

/** Marca de corte de una sección que va de y0 a y1, compacta como en los planos de Luis: un trazo corto por fuera de cada
 *  cara (no cruza el acero), con las flechas hacia la derecha y su letra («-B») arriba. */
export function marcaCorte(L: Lienzo, x: number, y0: number, y1: number, letra: string): void {
  const e = L.p.escala ?? 1, s = 0.10 * e;
  L.linea("rotulos", "guia", [[x, y1], [x, y1 + s]]);
  L.linea("rotulos", "guia", [[x, y0 - s], [x, y0]]);
  [y1 + s, y0 - s].forEach((yk) => {
    L.linea("rotulos", "guia", [[x, yk], [x + 0.12 * e, yk]]);
    L.linea("rotulos", "simbolo", [[x + 0.12 * e, yk + 0.03 * e], [x + 0.18 * e, yk], [x + 0.12 * e, yk - 0.03 * e]], { cerrado: true });
  });
  L.texto("rotulos", `-${letra}`, [x + 0.05 * e, y1 + s + 0.08 * e], "izq");
}

/** Columna cortada arriba con su rotura (zigzag) y su nombre vertical: caras x0, x1 de y0 a y1. */
export function columnaCortada(L: Lienzo, x0: number, x1: number, y0: number, y1: number, nombre: string, segmentadaHasta?: number): void {
  const m = (x0 + x1) / 2, d = 0.04;
  [x0, x1].forEach((x) => {
    if (segmentadaHasta !== undefined && segmentadaHasta > y0) {
      L.linea("concreto", "limite", [[x, y0], [x, segmentadaHasta]], { segmentado: true });
      L.linea("concreto", "limite", [[x, segmentadaHasta], [x, y1]]);
    } else L.linea("concreto", "limite", [[x, y0], [x, y1]]);
  });
  L.linea("concreto", "simbolo", [[x0 - 0.05, y1], [m - d, y1], [m - d / 2, y1 + d], [m + d / 2, y1 - d], [m + d, y1], [x1 + 0.05, y1]]);
  if (nombre) L.texto("rotulos", nombre, [m, y1 - 0.35], "centro", "texto", 90);
}

/** Llamada como las de los cortes de Luis: el bloque de texto centrado bajo su primera línea, subrayada, y la guía desde
 *  `punto` hasta el extremo del subrayado más cercano. (x, y): extremo izquierdo de la primera línea si `lado` es «der»
 *  (el bloque a la derecha del dibujo), el derecho si es «izq». */
export function llamada(L: Lienzo, punto: P2, x: number, y: number, lineas: string[], lado: "izq" | "der" = "der"): void {
  const w = Math.max(...lineas.map((t) => anchoRomans(t, L.HT))), w0 = anchoRomans(lineas[0], L.HT);
  const cx = lado === "der" ? x + w / 2 : x - w / 2, yl = y - 0.75 * L.HT;
  // El subrayado del título sigue hasta el borde del bloque del lado del dibujo: la guía no cruza los renglones
  const a = lado === "der" ? cx - w / 2 - 0.03 : cx - w0 / 2, b = lado === "der" ? cx + w0 / 2 : cx + w / 2 + 0.03;
  L.linea("rotulos", "guia", [punto, lado === "der" ? [a, yl] : [b, yl], lado === "der" ? [b, yl] : [a, yl]]);
  lineas.forEach((t, i) => L.texto("rotulos", t, [cx, y - (i ? 0.35 * L.HT : 0) - i * 1.6 * L.HT]));
}

/** Rótulo de barras con su línea guía desde la barra (x, yBarra) hasta el texto, arriba o abajo. */
export function rotuloBarra(L: Lienzo, x: number, yBarra: number, yTexto: number, texto: string, color?: ColorPlano): void {
  const arriba = yTexto > yBarra, HA = L.HA;
  L.linea("rotulos", "guia", [[x, yBarra], [x, arriba ? yTexto - 0.2 * HA : yTexto + 0.9 * HA]]);
  L.texto("rotulos", texto, [x + 0.05 * (L.p.escala ?? 1), yTexto], "izq", "acero", undefined, color);
}

/** Rótulo de estribos con su símbolo □ delante, centrado en xm con la línea base en y (lib/rotuloArmado.ts). */
export function rotuloEstribos(L: Lienzo, xm: number, y: number, texto: string): void {
  rotuloEnPlano(L.p, [ESTRIBO, texto], xm, y, L.HA, "centro");
}

/** Contorno de un rectángulo. */
export const rect = (x0: number, y0: number, x1: number, y1: number): P2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Línea de rotura (zigzag) vertical de y0 a y1 en x: borde de un relleno o terreno cortado. */
export function roturaVertical(L: Lienzo, x: number, y0: number, y1: number, capa: CapaPlano = "concreto"): void {
  const m = (y0 + y1) / 2, d = 0.04;
  L.linea(capa, "simbolo", [[x, y0], [x, m - d], [x - d, m - d / 2], [x + d, m + d / 2], [x, m + d], [x, y1]]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Plantas (losas y cimentación): ejes, columnas y placas con el mismo estilo de la plantilla

const cajaPol = (pz: number[][]) => ({ x0: Math.min(...pz.map((q) => q[0])), x1: Math.max(...pz.map((q) => q[0])), y0: Math.min(...pz.map((q) => q[1])), y1: Math.max(...pz.map((q) => q[1])) });
/** ¿Cabe el texto, a la altura del plano, en un largo dado (m)? */
export const cabeTexto = (L: Lienzo, t: string, largo: number): boolean => anchoRomans(t, L.HT) <= largo - 0.06;

/** Ejes de una planta, en su capa (verde): línea que asoma por fuera de la estructura (no la cruza), burbuja arriba y a la
 *  izquierda, y cotas abajo y a la derecha, entre ejes y total. `caja`: x0, y0, x1, y1 de la estructura. Devuelve la y de
 *  la última fila de abajo y la x de la última de la derecha. */
export function ejesPlanta(L: Lienzo, ejes: { nombre: string; orientacion: string; coordenada: number }[], caja: [number, number, number, number]): { yCotas: number; xCotas: number; ext: number } {
  const [X0, Y0, X1, Y1] = caja, e = L.p.escala ?? 1, ext = 0.5 * e, asomo = 0.125 * e, r = 0.11 * e;
  const burbuja = (c: P2, nombre: string) => {
    L.linea("cotas", "guia", Array.from({ length: 24 }, (_, k) => [c[0] + r * Math.cos((k * Math.PI) / 12), c[1] + r * Math.sin((k * Math.PI) / 12)] as P2), { cerrado: true });
    L.texto("texto_cotas", nombre, c);
  };
  ejes.forEach((q) => {
    if (q.orientacion === "X") {
      L.linea("ejes_planta", "guia", [[q.coordenada, Y1 + asomo], [q.coordenada, Y1 + ext]]);
      L.linea("ejes_planta", "guia", [[q.coordenada, Y0 - ext], [q.coordenada, Y0 - asomo]]);
      burbuja([q.coordenada, Y1 + ext + r], q.nombre);
    } else {
      L.linea("ejes_planta", "guia", [[X0 - ext, q.coordenada], [X0 - asomo, q.coordenada]]);
      L.linea("ejes_planta", "guia", [[X1 + asomo, q.coordenada], [X1 + ext, q.coordenada]]);
      burbuja([X0 - ext - r, q.coordenada], q.nombre);
    }
  });
  const filas = (vertical: boolean, coords: number[]) => {
    const v = [...coords].sort((a, b) => a - b).filter((x, i, a) => !i || x - a[i - 1] > 0.02);
    const ref = vertical ? X1 + ext : Y0 - ext, fila = (k: number) => (vertical ? ref + L.SEP + k * L.FILA : ref - L.SEP - k * L.FILA);
    if (v.length < 2) return ref;
    v.slice(0, -1).forEach((a, i) => L.cota(vertical, a, v[i + 1], fila(0), ref, undefined, true));
    if (v.length < 3) return fila(0);
    L.cota(vertical, v[0], v[v.length - 1], fila(1), ref, undefined, true);
    return fila(1);
  };
  const de = (o: string) => ejes.filter((q) => q.orientacion === o).map((q) => q.coordenada);
  return { yCotas: filas(false, de("X")), xCotas: filas(true, de("Y")), ext };
}

/** Caja en planta de un texto del plano con su ancho real de ROMANS: centrado en p («centro») o con su línea base en p
 *  («izq», «der»), como el TEXT de AutoCAD, y girado con él. */
export function cajaTextoPlano(t: Pick<TextoPlano, "texto" | "p" | "altura" | "alinear" | "giro">, escala = 1): CajaPlano {
  const h = ALTURA_TEXTO[t.altura] * escala, w = anchoRomans(t.texto, h);
  const x0 = t.alinear === "centro" ? -w / 2 : t.alinear === "der" ? -w : 0, y0 = t.alinear === "centro" ? -h / 2 : 0;
  const g = ((t.giro ?? 0) * Math.PI) / 180, c = Math.cos(g), s = Math.sin(g);
  const q = ([[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]] as P2[]).map(([x, y]): P2 => [t.p[0] + x * c - y * s, t.p[1] + x * s + y * c]);
  const b = cajaPol(q);
  return [b.x0, b.y0, b.x1, b.y1];
}

/** Lo que el nombre de un apoyo, si va fuera de él, no debe tocar: segmentos (contornos, barras, ejes, cotas) y cajas
 *  (textos y achurados), con la y hacia abajo como los usa geometria.ubicarRotulo. Cada nombre ubicado se suma a las cajas. */
export interface Obstaculos { lineas: Trazo[]; cajas: CajaTexto[] }

const lados = (q: P2[], cerrado: boolean): [P2, P2][] => q.slice(0, cerrado ? q.length : -1).map((a, i) => [a, q[(i + 1) % q.length]]);

/** Obstáculos de lo ya dibujado en el plano y de los `contornos` que aún no se dibujan (columnas, muros). */
export function obstaculosDe(p: PlanoMuro, contornos: P2[][] = []): Obstaculos {
  const e = p.escala ?? 1;
  const lineas = [...p.trazos.flatMap((t) => lados(t.puntos, t.cerrado)), ...contornos.flatMap((c) => lados(c, true))];
  const cajas: CajaPlano[] = [...p.textos.map((t) => cajaTextoPlano(t, e)),
    ...(p.achurados ?? []).flatMap((a) => a.contornos.map((c): CajaPlano => { const b = cajaPol(c); return [b.x0, b.y0, b.x1, b.y1]; }))];
  p.cotas.forEach((c) => {
    if (c.p1 && c.p2) { const q = lineaCotaAlineada(c); lineas.push([q.a, q.b]); return; }
    // Su línea, las auxiliares desde lo acotado y su texto (a uno u otro lado de la línea)
    const h = alturaCota(c) * e, m = (c.a + c.b) / 2, w = anchoRomans(c.texto, h) / 2, P = (s: number, t: number): P2 => (c.vertical ? [t, s] : [s, t]);
    lineas.push([P(c.a, c.pos), P(c.b, c.pos)], [P(c.a, c.ref), P(c.a, c.pos)], [P(c.b, c.ref), P(c.b, c.pos)]);
    const [p0, p1] = [P(m - w, c.pos - 1.6 * h), P(m + w, c.pos + 1.6 * h)];
    cajas.push([Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])]);
  });
  // Con la y hacia abajo, una sola vez para todos los nombres
  return { lineas: lineas.map(([a, b]): Trazo => [[a[0], -a[1]], [b[0], -b[1]]]), cajas: cajas.map(([x0, y0, x1, y1]): CajaTexto => [x0, -y1, x1, -y0]) };
}

/** Lugar del nombre junto a su apoyo (caja `c`) que no toca ninguna línea ni otro texto (geometria.ubicarRotulo): la
 *  esquina de siempre, centrado encima o debajo, las otras esquinas y por fuera de lo que lo contiene (`fuera`: su
 *  zapata), al lado libre. Si ninguno queda libre, el que menos toca. */
function lugarNombre(L: Lienzo, nombre: string, c: ReturnType<typeof cajaPol>, ev: Obstaculos, fuera?: CajaPlano): Pick<TextoPlano, "p" | "alinear"> {
  const g = 0.03 * (L.p.escala ?? 1), h = L.HT, cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
  // Por su línea base (yb), con la y hacia abajo de ubicarRotulo
  const en = (x: number, yb: number, anchor: LugarTexto["anchor"]): LugarTexto => ({ x, y: -yb, anchor });
  const lugares = [
    en(c.x1 + g, c.y1 + g, "start"), en(cx, c.y1 + g, "middle"), en(cx, c.y0 - g - h, "middle"),
    en(c.x0 - g, c.y1 + g, "end"), en(c.x1 + g, c.y0 - g - h, "start"), en(c.x0 - g, c.y0 - g - h, "end"),
    ...(fuera ? [en(cx, fuera[3] + g, "middle"), en(cx, fuera[1] - g - h, "middle"), en(fuera[2] + g, cy - h / 2, "start"), en(fuera[0] - g, cy - h / 2, "end")] : []),
  ];
  // Su caja va de 0.2 del alto bajo la línea base a 0.8 sobre ella: con 1.25 h, toda la letra de ROMANS (h sobre la línea
  // base) y algo bajo ella; con aire alrededor, ni roza una línea
  const { x, y, anchor } = ubicarRotulo(lugares, anchoRomans(nombre, h), 1.25 * h, ev.lineas, ev.cajas, 0.25 * h);
  return anchor === "middle" ? { p: [x, -y + h / 2], alinear: "centro" } : { p: [x, -y], alinear: anchor === "start" ? "izq" : "der" };
}

/** Nombre de una columna o placa (`pz`: la pieza donde va, centrado en `m`): a lo largo si cabe, girado si cabe así, o
 *  junto a su esquina; con `evitar`, junto a ella donde no toque nada (lugarNombre). Devuelve lo que ocupa dentro de la
 *  pieza, con aire, o null si va afuera: el achurado lo deja libre y el nombre se lee sobre él (como el HATCH de AutoCAD
 *  con el texto de isla). */
function nombrePlanta(L: Lienzo, nombre: string, pz: P2[], m: P2, recta = true, evitar?: Obstaculos, fuera?: CajaPlano): P2[] | null {
  const c = cajaPol(pz), bx = c.x1 - c.x0, by = c.y1 - c.y0;
  const libre = (giro: boolean): P2[] => {
    const w = anchoRomans(nombre, L.HT) / 2 + 0.4 * L.HT, h = 0.9 * L.HT, [dx, dy] = giro ? [h, w] : [w, h];
    return rect(Math.max(m[0] - dx, c.x0), Math.max(m[1] - dy, c.y0), Math.min(m[0] + dx, c.x1), Math.min(m[1] + dy, c.y1));
  };
  if (recta && by >= 1.3 * L.HT && cabeTexto(L, nombre, bx)) { L.texto("columnas_planta", nombre, m); return libre(false); }
  if (recta && bx >= 1.3 * L.HT && cabeTexto(L, nombre, by)) { L.texto("columnas_planta", nombre, m, "centro", "texto", 90); return libre(true); }
  if (evitar) {
    const l = lugarNombre(L, nombre, c, evitar, fuera);
    L.texto("columnas_planta", nombre, l.p, l.alinear);
  } else L.texto("columnas_planta", nombre, [c.x1 + 0.03 * (L.p.escala ?? 1), c.y1 + 0.03 * (L.p.escala ?? 1)], "izq");
  return null;
}

/** Concreto cortado de columnas y placas en planta: en su capa (amarillo y fino), sin pasar por su nombre. */
const achurarApoyo = (L: Lienzo, contornos: P2[][], nombre: P2[] | null) =>
  L.achurar("columnaPlanta", nombre ? contornos.flatMap((c) => restarHuellas(c, [nombre])) : contornos);

/** Columnas y placas en planta, en su capa (amarillo, más gruesas que las vigas) y achuradas, con su nombre dentro si
 *  cabe o junto a su esquina. Con `evitar` (obstaculosDe), el de afuera no cruza ninguna línea ni texto: junto a la
 *  columna o, si no hay sitio, por fuera de `fuera` (la zapata que la recibe). */
export function apoyosPlanta(L: Lienzo, piezas: { nombre: string; pz: P2[]; fuera?: CajaPlano }[], evitar?: Obstaculos): void {
  piezas.forEach(({ nombre, pz, fuera }) => {
    L.linea("columnas_planta", "limite", pz, { cerrado: true });
    const c = cajaPol(pz);
    achurarApoyo(L, [pz], nombre ? nombrePlanta(L, nombre, pz, [(c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2], pz.length === 4 && deAngulosRectos(pz), evitar, fuera) : null);
  });
}

/** Muros unidos en planta (geometria.unirMuros), igual que la planta del modelo: los paños de un mismo muro (L, T, C) son
 *  una sola figura, con solo su borde exterior (sin las líneas de los encuentros) y su relleno de la vista app. Los de
 *  concreto, en la capa de las columnas con su nombre; los de albañilería, en la suya con su rayado y sin nombre.
 *  Ningún muro pasa sobre una columna (`columnas`: sus huellas) ni la albañilería sobre una placa de concreto: su borde,
 *  su relleno y su rayado llegan a la cara. */
export function murosUnidosPlanta(L: Lienzo, placas: { id: string; nombre: string; alb: boolean; x1: number; y1: number; x2: number; y2: number }[], unidos: MurosUnidos, columnas: P2[][] = []): void {
  const concreto = placas.filter((q) => !q.alb && unidos.contornos.has(q.id)).map((q) => unidos.contornos.get(q.id)!);
  const huellas = columnas.flatMap(piezasColumna), grupos = new Map<string, (typeof placas)[number][]>();
  placas.filter((q) => unidos.contornos.has(q.id)).forEach((q) => grupos.set(`${q.nombre}|${q.alb}`, [...(grupos.get(`${q.nombre}|${q.alb}`) ?? []), q]));
  // Cada borde exterior, al muro del paño más cercano
  const deGrupo = new Map<string, [P2, P2][]>();
  repartirBordes(unidos.bordes, [...grupos.values()].flat()).forEach((bs, q) => {
    const k = `${q.nombre}|${q.alb}`;
    deGrupo.set(k, [...(deGrupo.get(k) ?? []), ...bs]);
  });
  grupos.forEach((qs, k) => {
    const alb = qs[0].alb, capa: CapaPlano = alb ? "albanileria" : "columnas_planta";
    // Lo que lo tapa: solo las huellas que tocan su caja
    const cg = cajaPol(qs.flatMap((q) => unidos.contornos.get(q.id)!));
    const quita = (alb ? [...huellas, ...concreto] : huellas).filter((pz) => { const o = cajaPol(pz); return o.x0 < cg.x1 && o.x1 > cg.x0 && o.y0 < cg.y1 && o.y1 > cg.y0; });
    const contornos = qs.flatMap((q) => restarHuellas(unidos.contornos.get(q.id)!, quita));
    if (contornos.length) L.rellenar(capa, contornos);
    // Sus bordes, unidos en polilíneas: una placa en L o en T sola es un contorno cerrado; si llega a una columna, va de
    // cara a cara de ella
    encadenar((deGrupo.get(k) ?? []).flatMap(([a, b]) => segmentoFuera(a, b, quita)))
      .forEach((c) => L.linea(capa, "limite", c.puntos, { cerrado: c.cerrado }));
    if (alb) {
      if (contornos.length) L.achurar("ladrilloCortado", contornos);
      return;
    }
    // El nombre, en el paño más largo (dentro si cabe; si no, junto a su esquina), y el achurado sin pasar por él
    const largo = qs.reduce((r, s) => (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) > Math.hypot(r.x2 - r.x1, r.y2 - r.y1) ? s : r));
    const nombre = nombrePlanta(L, qs[0].nombre, unidos.contornos.get(largo.id)!, [(largo.x1 + largo.x2) / 2, (largo.y1 + largo.y2) / 2], true);
    if (contornos.length) achurarApoyo(L, contornos, nombre);
  });
}
