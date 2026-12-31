// Refuerzo de vigas y columnas en coordenadas globales (m): una sola fuente para la vista 3D y el IFC.
//
// Vigas: barras del despiece (con las ediciones del usuario) y estribos en sus abscisas, dentro de la
// sección b×h bajo la cara superior del nivel. Columnas: barras en toda la altura del entrepiso y estribos /
// grapas en las cotas del confinamiento, más los del nudo (pórticos: todo el juego; muros: los perimetrales) bajo la losa superior.

import { subidaTramo, trazoFondo } from "../engine/perfilViga";
import { diamBarra } from "../engine/aceros";
import { recalcularCapacidad } from "../engine/capacidad";
import type { EdicionBarra, EdicionEstribo, Edificio, OffsetApoyo, PayloadDiseno, Placa, VigaEdificio } from "../types/beamDTO";
import type { Armado3DColumna } from "../types/columnaDTO";
import type { ResultadoAlbanileria } from "../types/albanileriaDTO";
import {
  ANCLAJE_HORIZONTAL, GANCHO_HORIZONTAL, centroColumnaAlb, columnasEnMuro, cotasCimiento, diametroAlb, ejeMuroAlb, murosFisicos,
  murosPorNivel, nptMuro, panosMuro, posicionesEstribos, seccionAlb, seccionAlbTL, separacionConfinada,
} from "./albanileria3d";
import { dibujoFisico, recalculoFisico } from "./dibujoFisico";
import { columnaFisica, deNivel, puntoViga as puntoEje, topeColumna } from "./geometria";
import type { P2 } from "./piezasTransversales";
import { apoyosVigaCim, type ApoyoBase, type ColumnaBase, type CotasCim3D } from "./cimentacion";
import { barrasDe, estribosVigaCim } from "./planoCimentacion";
import { gancho, posiciones } from "./planoZapata";
import type { VigaCimentacion, Zapata } from "../store/useCimentacionStore";
import type { ConfiguracionCimentacion, ResultadoCimentacion } from "../types/cimentacionDTO";
import type { SeccionMuro } from "../types/muroDTO";
import { D_GRAPA_ALMA, diametroCm, piezasAlma, piezasDeZona, sGrapasAlma } from "./piezasMuro";
import { mallaHorizontal } from "./mallaHorizontalMuro";

export type P3 = [number, number, number];

export interface Refuerzo3D {
  elemento: "viga" | "columna" | "placa" | "zapata" | "vigaCim" | "losa" | "albanileria" | "escalera";
  idElemento: string;
  nombreElemento: string;
  nivel: string;
  tipo: "longitudinal" | "estribo";
  /** Diámetro nominal (m). */
  db: number;
  diametro: string;
  puntos: P3[];
  cerrada: boolean;
}

const cm = (v: number) => v / 100;
const dbM = (d: string) => cm(diamBarra(d.replace("Ø", "")) || 1.588);

/**
 * Refuerzo de un pórtico diseñado (barras y estribos editados incluidos), en el modelo físico cuando se da el edificio:
 * barras y estribos medidos desde las caras reales de los apoyos (`dibujoFisico`), sobre el eje real de la viga
 * (excentricidad del punto de inserción) y bajo su cara superior real.
 */
export function refuerzoViga(v: VigaEdificio, p: PayloadDiseno, zTop: number,
                             ediciones: Record<string, EdicionBarra> = {}, edEst: Record<number, EdicionEstribo> = {},
                             ed?: Edificio, offs: Record<string, OffsetApoyo> = {}): Refuerzo3D[] {
  const recDis = recalcularCapacidad(p, ediciones, edEst);
  const dib = ed ? dibujoFisico(p, v, ed, offs) : null, pd = dib?.pVis ?? p;       // en las abscisas que se dibujan
  const rec = dib ? recalculoFisico(recDis, dib.mapa) : recDis;
  const exc = ed ? v.excentricidad ?? 0 : 0;
  if (ed) zTop += v.dz_superior ?? 0;
  const puntoViga = (vv: VigaEdificio, s: number, n = 0) => puntoEje(vv, s, n + exc);
  const out: Refuerzo3D[] = [];
  const tramo0 = p.tramos_render[0];
  const recLibre = cm(p.viga.config?.rec_libre ?? 4);
  const dbE = dbM(rec.estribos[0]?.diametro ?? '3/8"');
  const datosTramo = (x: number) => p.tramos_render.find((t) => x >= t.x_inicio - 1e-6 && x <= t.x_fin + 1e-6) ?? tramo0;
  const base = { elemento: "viga" as const, idElemento: v.id_viga, nombreElemento: v.label, nivel: v.nivel };

  rec.barras.forEach((b) => {
    const db = dbM(b.diametro);
    const t = datosTramo((b.x_inicio + b.x_fin) / 2);
    const B = cm(t.b_cm), H = cm(t.h_cm);
    const inset = recLibre + dbE + db / 2 + (b.capa > 1 ? (b.capa - 1) * (0.025 + db) : 0);
    const z = b.cara === "sup" ? zTop - inset : zTop - H + inset;
    const n = Math.max(1, b.cantidad);
    const ancho = B - 2 * (recLibre + dbE) - db;
    for (let k = 0; k < n; k++) {
      const off = n === 1 ? 0 : -ancho / 2 + (ancho * k) / (n - 1);
      const [xa, ya] = puntoViga(v, b.x_inicio, off), [xb, yb] = puntoViga(v, b.x_fin, off);
      // La inferior de una cartela sigue su fondo
      const sube = b.cara === "inf" ? trazoFondo(pd, b.x_inicio, b.x_fin) : [];
      const pts: P3[] = sube.length ? sube.map(([x, dz]): P3 => [...puntoViga(v, x, off), z + dz] as P3) : [[xa, ya, z], [xb, yb, z]];
      const s0 = sube[0]?.[1] ?? 0, s1 = sube[sube.length - 1]?.[1] ?? 0;
      // ganchos de anclaje: pata vertical hacia el interior de la sección, con las puntas alineadas entre capas
      const inset1 = recLibre + dbE + dbM(p.resumen_diseno.corridas[b.cara].diametro) / 2;
      const punta = (g: number) => (b.cara === "sup" ? zTop - inset1 - Math.min(g, H - 2 * inset1) : zTop - H + inset1 + Math.min(g, H - 2 * inset1));
      if (b.gancho_inicio > 0) pts.unshift([xa, ya, punta(b.gancho_inicio) + s0]);
      if (b.gancho_fin > 0) pts.push([xb, yb, punta(b.gancho_fin) + s1]);
      out.push({ ...base, tipo: "longitudinal", db, diametro: b.diametro, puntos: pts, cerrada: false });
    }
  });

  rec.estribos.forEach((e) => {
    const t = p.tramos_render[e.tramo_idx] ?? tramo0;
    const B = cm(t.b_cm), H = cm(t.h_cm);
    const db = dbM(e.diametro);
    const hb = B / 2 - recLibre - db / 2, z1 = zTop - recLibre - db / 2, zF = zTop - H + recLibre + db / 2;
    e.x_estribos.forEach((x) => {
      const z0 = zF + subidaTramo(pd.tramos_render[e.tramo_idx] ?? t, x);
      const pt = (n: number, z: number): P3 => { const [px, py] = puntoViga(v, x, n); return [px, py, z]; };
      out.push({ ...base, tipo: "estribo", db, diametro: e.diametro, cerrada: true,
        puntos: [pt(-hb, z0), pt(hb, z0), pt(hb, z1), pt(-hb, z1)] });
      // ramas interiores (3 o 4 ramas): grapas verticales repartidas en el ancho
      for (let k = 1; k < e.n_ramas - 1; k++) {
        const n = -hb + (2 * hb * k) / (e.n_ramas - 1);
        out.push({ ...base, tipo: "estribo", db, diametro: e.diametro, cerrada: false, puntos: [pt(n, z0), pt(n, z1)] });
      }
    });
  });
  // Estribos de suspensión donde llega una viga secundaria (E.060 11.5.8): cerrados, de altura total
  (p.suspensiones ?? []).forEach((s) => {
    const t = p.tramos_render[s.tramo_idx] ?? tramo0;
    const B = cm(t.b_cm), H = cm(t.h_cm), db = dbM(s.diametro);
    const hb = B / 2 - recLibre - db / 2, z1 = zTop - recLibre - db / 2, zF = zTop - H + recLibre + db / 2;
    s.x_estribos.forEach((x) => {
      const z0 = zF + subidaTramo(pd.tramos_render[s.tramo_idx] ?? t, x);
      const pt = (n: number, z: number): P3 => { const [px, py] = puntoViga(v, x, n); return [px, py, z]; };
      out.push({ ...base, tipo: "estribo", db, diametro: s.diametro, cerrada: true, puntos: [pt(-hb, z0), pt(hb, z0), pt(hb, z1), pt(-hb, z1)] });
    });
  });
  return out;
}

/**
 * Estribos de un elemento vertical del primer piso por debajo de su base en el modelo (`zBase`), donde su diseño no los
 * pone (cotas z, m). `s`: separación de su zona de confinamiento; `zPrimero`: su primer estribo del diseño.
 * - `apoyo`, dentro de la zapata: estribos de montaje que sujetan las barras, el primero a 5 cm sobre la parrilla y el
 *   último bajo la cara, al menos dos y a ≤ s: el confinamiento sigue dentro de la zapata (ACI 318-14 18.13.2.3 lo exige
 *   al elemento con un borde a menos de h/2 del borde de la zapata; aquí, a todos). En un cimiento corrido de concreto
 *   ciclópeo, solo dos.
 * - `enterrados`, de la cara del apoyo a la base del modelo (base en el NPT, o zapata más delgada con fondo común): a ≤ s
 *   y repartidos por igual hasta `zPrimero`.
 * El último del apoyo y el primero sobre su cara, a mín(5 cm, s/2) de ella (E.060 7.10.5.4): a través de la cara, ≤ s.
 * La misma regla en el 3D, el IFC y la elevación del pórtico (lib/planoPortico.ts).
 */
export function estribosApoyo(ap: ApoyoBase, zBase: number, zPrimero: number, s: number): { apoyo: number[]; enterrados: number[] } {
  const out = { apoyo: [] as number[], enterrados: [] as number[] };
  s = Math.max(s, 0.05);
  const o = Math.min(0.05, s / 2);                                  // a cada lado de la cara: a través de ella, s
  const a = ap.anclaje + 0.05, b = Math.min(ap.cara, zBase) - o;
  const n = ap.ciclopeo ? 2 : Math.max(2, Math.ceil((b - a) / s - 1e-6) + 1);
  if (b - a >= 0.05) for (let k = 0; k < n; k++) out.apoyo.push(a + ((b - a) * k) / (n - 1));
  else if (b >= a - 1e-6) out.apoyo.push(a);
  const c = ap.cara + o, m = Math.ceil((zPrimero - c) / s - 1e-6);
  if (zBase > ap.cara + 0.01 && zPrimero - c >= 0.03) for (let k = 0; k < m; k++) out.enterrados.push(c + ((zPrimero - c) * k) / m);
  return out;
}

/** Refuerzo de una columna diseñada (secciones en cm locales → coordenadas globales). `apoyo`: en el primer piso, su
 *  zapata, viga de cimentación o cimiento corrido: las barras bajan a su anclaje y terminan en gancho a 90° hacia afuera
 *  de la sección, como en el detalle del pórtico (lib/planoPortico.ts; `conPata` = false: el pórtico dibuja la suya), y
 *  lleva los estribos de estribosApoyo. */
export function refuerzoColumna(a: Armado3DColumna, zBase: number, zTop: number, off: OffsetApoyo = { dx: 0, dy: 0 }, apoyo?: ApoyoBase,
                                conPata = true): Refuerzo3D[] {
  const ang = ((a.angulo ?? 0) * Math.PI) / 180, ca = Math.cos(ang), sa = Math.sin(ang);
  const g = (x: number, y: number, z: number): P3 => [a.x + off.dx + cm(x * ca - y * sa), a.y + off.dy + cm(x * sa + y * ca), z];
  const base = { elemento: "columna" as const, idElemento: a.id, nombreElemento: a.label, nivel: a.nivel };
  const zAnclaje = conPata ? apoyo?.anclaje : undefined;
  const out: Refuerzo3D[] = a.barras.map(([x, y, db]) => {
    if (zAnclaje === undefined) return { ...base, tipo: "longitudinal" as const, db: cm(db), diametro: "", cerrada: false, puntos: [g(x, y, zBase), g(x, y, zTop)] };
    const pata = gancho(cm(db)) * 100, enX = Math.abs(x) >= Math.abs(y);
    const punta = enX ? g(x + Math.sign(x || 1) * pata, y, zAnclaje) : g(x, y + Math.sign(y || 1) * pata, zAnclaje);
    return { ...base, tipo: "longitudinal" as const, db: cm(db), diametro: "", cerrada: false, puntos: [punta, g(x, y, zAnclaje), g(x, y, zTop)] };
  });
  const zLibre = zBase, zNudo = zBase + a.hn;
  const seccion = (z: number, solo?: number[]) => a.piezas.forEach((p, i) => {
    if (solo && !solo.includes(i)) return;
    out.push({ ...base, tipo: "estribo", db: cm(p.db), diametro: "", cerrada: p.cerrada, puntos: p.puntos.map(([x, y]) => g(x, y, z)) });
  });
  a.posiciones.forEach((zc) => seccion(zLibre + cm(zc)));
  a.posiciones_nudo.forEach((zc) => seccion(zNudo + cm(zc), a.piezas_nudo ?? (a as { perimetrales?: number[] }).perimetrales));
  if (apoyo) {
    const e = estribosApoyo(apoyo, zBase, zBase + cm(a.posiciones[0] ?? a.So), cm(a.So || 10));
    [...e.apoyo, ...e.enterrados].forEach((z) => seccion(z));
  }
  return out;
}

/** Todo el refuerzo diseñado del edificio, filtrado por tipo de elemento. `apoyos`: el de cada columna del primer piso
 *  (lib/cimentacion.ts: apoyosBase). */
export function refuerzoEdificio(
  ed: Edificio, opciones: { vigas: boolean; columnas: boolean },
  disenos: Record<string, PayloadDiseno>, ediciones: Record<string, Record<string, EdicionBarra>>,
  edicionesEstribos: Record<string, Record<number, EdicionEstribo>>,
  columnas: Record<string, Armado3DColumna>, offsets: Record<string, OffsetApoyo> = {},
  apoyos: Record<string, ApoyoBase> = {},
): Refuerzo3D[] {
  const out: Refuerzo3D[] = [];
  const nivel = (n: string) => ed.niveles.find((q) => q.nombre === n);
  if (opciones.vigas) {
    ed.vigas.forEach((v) => {
      const p = disenos[v.id_viga];
      const nv = nivel(v.nivel);
      if (p && nv) out.push(...refuerzoViga(v, p, nv.z, ediciones[v.id_viga], edicionesEstribos[v.id_viga], ed, offsets));
    });
  }
  if (opciones.columnas) {
    Object.values(columnas).forEach((a) => {
      const nv = nivel(a.nivel);
      if (!nv) return;
      // Columna en su posición física: punto de inserción de ETABS más el movimiento en planta
      const c = ed.columnas.find((q) => q.id === a.id);
      const mov = offsets[a.id] ?? { dx: 0, dy: 0 };
      out.push(...refuerzoColumna(a, nv.z - nv.altura, topeColumna(c, nv.z), { dx: mov.dx + (c?.dx_fisico ?? 0), dy: mov.dy + (c?.dy_fisico ?? 0) }, apoyos[a.id]));
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Placas: las mismas piezas que su plano (lib/planoMuro.ts), repetidas en la altura del entrepiso

/**
 * Refuerzo de una placa en su entrepiso (de zBase a zTop, m): barras verticales en toda la altura, estribos y grapas de
 * cada elemento de borde (piezasDeZona) a su separación, y el acero horizontal de cada paño con sus ganchos y grifado
 * (mallaHorizontal) a la suya. La sección está en cm locales, centrada en `origen` (m) y girada `angulo` (eje 2).
 * `apoyo`: en el primer piso, su zapata: las barras bajan a la parrilla con gancho a 90° hacia la cara del muro en que
 * están (dentro del volado de la zapata), cada elemento de borde lleva los estribos de estribosApoyo y el alma, su acero
 * horizontal en la zona enterrada. `tope`: cota del borde superior en cada punto si el muro no llega al nivel (geometria:
 * topePier); el acero termina en él.
 */
export function refuerzoPlaca(id: string, label: string, nivel: string, sec: SeccionMuro, zBase: number, zTop: number,
                              fc = 210, fy = 4200, apoyo?: ApoyoBase, tope?: (x: number, y: number) => number): Refuerzo3D[] {
  const a = (sec.angulo * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  const [ox, oy] = sec.origen;
  const g = (x: number, y: number, z: number): P3 => [ox + cm(x * ca - y * sa), oy + cm(x * sa + y * ca), z];
  const base = { elemento: "placa" as const, idElemento: id, nombreElemento: label, nivel };
  // Normal (cm locales) hacia la cara del paño más cercano en que está la barra
  const haciaCara = (x: number, y: number): P2 => {
    let mejor: [number, P2] = [Infinity, [0, 1]];
    sec.paneles.forEach((p) => {
      const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, u: P2 = [(p.x2 - p.x1) / L, (p.y2 - p.y1) / L];
      const s = Math.min(Math.max((x - p.x1) * u[0] + (y - p.y1) * u[1], 0), L), t = -(x - p.x1) * u[1] + (y - p.y1) * u[0];
      const d = Math.hypot(x - p.x1 - u[0] * s, y - p.y1 - u[1] * s), lado = t < 0 ? -1 : 1;
      if (d < mejor[0]) mejor = [d, [-u[1] * lado, u[0] * lado]];
    });
    return mejor[1];
  };
  const out: Refuerzo3D[] = sec.barras.map((b) => {
    const db = cm(diametroCm(b.d)), arriba = g(b.x, b.y, zTop);
    if (!apoyo) return { ...base, tipo: "longitudinal" as const, db, diametro: b.d, cerrada: false, puntos: [g(b.x, b.y, zBase), arriba] };
    const n = haciaCara(b.x, b.y), pata = gancho(db) * 100;
    return { ...base, tipo: "longitudinal" as const, db, diametro: b.d, cerrada: false,
      puntos: [g(b.x + n[0] * pata, b.y + n[1] * pata, apoyo.anclaje), g(b.x, b.y, apoyo.anclaje), arriba] };
  });
  // Alturas a una separación s (m), de 5 cm sobre la base a 5 cm bajo el techo; en el primer piso, también bajo la base
  const alturas = (s: number, borde: boolean) => {
    const zs: number[] = [];
    for (let z = zBase + 0.05; z <= zTop - 0.05 + 1e-6; z += Math.max(0.05, s)) zs.push(z);
    const e = apoyo ? estribosApoyo(apoyo, zBase, zBase + 0.05, s) : null;
    return e ? [...(borde ? e.apoyo : []), ...e.enterrados, ...zs] : zs;
  };
  sec.zonas.forEach((zona) => {
    const piezas = piezasDeZona(zona, sec);
    const d = zona.d_estribo ?? '3/8"';
    alturas(cm(zona.s_estribo ?? 10), true).forEach((z) => piezas.forEach((p) => out.push({
      ...base, tipo: "estribo", db: cm(diametroCm(d)), diametro: d, cerrada: false, puntos: p.puntos.map(([x, y]) => g(x, y, z)),
    })));
  });
  // Grapas del alma (11.10.9) a su separación de 7.10.5.2
  piezasAlma(sec).forEach((q) => {
    const p = sec.paneles.find((r) => q.nombre.startsWith(`${r.id}-GA`));
    if (!p) return;
    alturas(cm(sGrapasAlma(p)), false).forEach((z) => out.push({
      ...base, tipo: "estribo", db: cm(q.db), diametro: D_GRAPA_ALMA, cerrada: false, puntos: q.puntos.map(([x, y]) => g(x, y, z)),
    }));
  });
  const nVertical = out.length;
  mallaHorizontal(sec, fc, fy).forEach((b) => {
    const p = sec.paneles.find((q) => q.id === b.panel);
    alturas(cm(p?.s_malla_h ?? 20), false).forEach((z) => out.push({
      ...base, tipo: "estribo", db: cm(b.db), diametro: b.d, cerrada: false, puntos: b.puntos.map(([x, y]) => g(x, y, z)),
    }));
  });
  return tope ? out.flatMap((r, i) => bajoTope(r, tope, zBase, i >= nVertical)) : out;
}

/** Una pieza de un muro que termina en su borde superior `tope`: las verticales llegan a él, los estribos y grapas que lo
 *  pasan se quitan y las barras horizontales (`partir`) se cortan donde lo cruzan. */
function bajoTope(r: Refuerzo3D, tope: (x: number, y: number) => number, zBase: number, partir: boolean): Refuerzo3D[] {
  const cabe = ([x, y, z]: P3) => z <= tope(x, y) - 0.05 + 1e-6;
  if (r.tipo === "longitudinal") {
    const [x, y, z] = r.puntos[r.puntos.length - 1], zt = Math.min(z, tope(x, y));
    return zt > zBase + 0.05 ? [{ ...r, puntos: [...r.puntos.slice(0, -1), [x, y, zt] as P3] }] : [];
  }
  if (r.puntos.every(cabe)) return [r];
  if (!partir) return [];
  const pts = r.puntos.flatMap((a, i): P3[] => {
    const b = r.puntos[i + 1];
    if (!b) return [a];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.05));
    return Array.from({ length: n }, (_, k): P3 => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, a[2]]);
  });
  const tramos: P3[][] = [[]];
  pts.forEach((q) => { if (cabe(q)) tramos[tramos.length - 1].push(q); else if (tramos[tramos.length - 1].length) tramos.push([]); });
  return tramos.filter((t) => t.length > 1).map((puntos) => ({ ...r, puntos }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Cimentación: la misma parrilla y las mismas barras que el plano (lib/planoZapata.ts, lib/planoCimentacion.ts)

/** Parrilla de cada zapata y acero de cada viga de cimentación, a sus cotas (lib/cimentacion.ts: cotasCim3D). */
export function refuerzoCimentacion(
  zapatas: Zapata[], vigas: VigaCimentacion[], res: ResultadoCimentacion, cfg: ConfiguracionCimentacion, cotas: CotasCim3D,
  columnas: ColumnaBase[], placas: Placa[], nivel: string,
): Refuerzo3D[] {
  const out: Refuerzo3D[] = [];
  const rc = cfg.recubrimiento / 100;
  const barra = (elemento: Refuerzo3D["elemento"], id: string, d: string, puntos: P3[], tipo: Refuerzo3D["tipo"] = "longitudinal", cerrada = false) =>
    out.push({ elemento, idElemento: id, nombreElemento: id, nivel, tipo, db: dbM(d), diametro: `Ø${d}`, puntos, cerrada });
  zapatas.forEach((z) => {
    const r = res.zapatas[z.id];
    if (!r) return;
    const fx = r.flexion.x, fy = r.flexion.y;
    const [zB, zTop] = cotas.zapata(z);
    const capa = (f: typeof fx, eje: "x" | "y", zc: number, sup: boolean) => {
      const d = sup ? f.diametro_sup : f.diametro_inf, s = sup ? f.s_sup : f.s_inf;
      if (!d || !s) return;
      const g = !sup && f.gancho ? gancho(dbM(d)) * (sup ? -1 : 1) : 0;
      const [a0, a1, b0, b1] = eje === "x" ? [z.x0 + rc, z.x1 - rc, z.y0 + rc, z.y1 - rc] : [z.y0 + rc, z.y1 - rc, z.x0 + rc, z.x1 - rc];
      posiciones(b0, b1, s).forEach((t) => {
        const p = (u: number, w: number): P3 => (eje === "x" ? [u, t, w] : [t, u, w]);
        barra("zapata", z.id, d, g ? [p(a0, zc + g), p(a0, zc), p(a1, zc), p(a1, zc + g)] : [p(a0, zc), p(a1, zc)]);
      });
    };
    const dbx = fx.diametro_inf ? dbM(fx.diametro_inf) : 0.016, dby = fy.diametro_inf ? dbM(fy.diametro_inf) : 0.016;
    capa(fx, "x", zB + rc + dbx / 2, false);
    capa(fy, "y", zB + rc + dbx + dby / 2, false);
    if (fx.diametro_sup) capa(fx, "x", zTop - rc - dbM(fx.diametro_sup) / 2, true);
    if (fy.diametro_sup) capa(fy, "y", zTop - rc - dbM(fy.diametro_sup) / 2 - (fx.diametro_sup ? dbM(fx.diametro_sup) : 0), true);
  });
  vigas.forEach((v) => {
    const rv = res.vigas[v.id];
    const ab = apoyosVigaCim(v, columnas, placas);
    if (!rv || !ab) return;
    const [a, b] = ab;
    const L = Math.hypot(b.cx - a.cx, b.cy - a.cy) || 1, ux = (b.cx - a.cx) / L, uy = (b.cy - a.cy) / L, nx = -uy, ny = ux;
    const proy = (pz: [number, number][]) => { const s = pz.map((q) => (q[0] - a.cx) * ux + (q[1] - a.cy) * uy); return [Math.min(...s), Math.max(...s)]; };
    const s0 = proy(a.huella)[0] + rc, s1 = proy(b.huella)[1] - rc;
    const P = (s: number, t: number, zz: number): P3 => [a.cx + ux * s + nx * t, a.cy + uy * s + ny * t, zz];
    const zTop = cotas.viga(v)[1];
    const fila = (txt: string | null, superior: boolean) => {
      const q = barrasDe(txt);
      if (!q) return;
      const db = dbM(q.d), zc = superior ? zTop - rc - dbM('3/8"') - db / 2 : zTop - v.h + rc + dbM('3/8"') + db / 2, g = gancho(db) * (superior ? -1 : 1);
      const t0 = v.b / 2 - rc - dbM('3/8"') - db / 2;
      const ts = q.n > 1 ? Array.from({ length: q.n }, (_, i) => -t0 + (2 * t0 * i) / (q.n - 1)) : [0];
      ts.forEach((t) => barra("vigaCim", v.id, q.d, [P(s0, t, zc + g), P(s0, t, zc), P(s1, t, zc), P(s1, t, zc + g)]));
    };
    fila(rv.armado_sup, true);
    fila(rv.armado_inf, false);
    const est = estribosVigaCim(rv, v.h), w = v.b / 2 - rc, zi = zTop - v.h + rc, zs = zTop - rc;
    const [la, lb] = [proy(a.huella)[1], proy(b.huella)[0]];
    for (let s = la + 0.05; s <= lb - 0.05 + 1e-6; s += est.s) barra("vigaCim", v.id, '3/8"', [P(s, -w, zi), P(s, w, zi), P(s, w, zs), P(s, -w, zs)], "estribo", true);
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Albañilería confinada: las mismas columnas, soleras y refuerzo horizontal que sus planos (lib/albanileria3d.ts)

/** Polilínea simplificada (Douglas-Peucker; tolerancia en sus unidades): los dobleces del estribo con pocos tramos, que
 *  en el 3D se ven igual y son decenas de miles de piezas en un edificio. */
function simplificar(pts: P2[], tol: number): P2[] {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let k = 0, dMax = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = L < 1e-9 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / L;
    if (d > dMax) { dMax = d; k = i; }
  }
  return dMax <= tol ? [a, b] : [...simplificar(pts.slice(0, k + 1), tol).slice(0, -1), ...simplificar(pts.slice(k), tol)];
}

/**
 * Refuerzo de la albañilería diseñada. Columnas de confinamiento (una vez por columna y entrepiso): sus barras, que en el
 * primer piso bajan al cimiento corrido y en el último rematan en la solera con pata hacia el interior del muro, y sus
 * estribos con ganchos de 135° en la altura libre (zona confinada en cada extremo, el resto al centro) y, en el primer
 * piso, en el sobrecimiento y el cimiento (estribosApoyo). Cada muro: las
 * barras de su solera con pata hacia abajo en las columnas extremas, sus estribos entre columnas y el refuerzo
 * horizontal en las juntas, anclado en las columnas extremas con su gancho. `omitir`: columnas del modelo (id) cuyo
 * armado ya se dibuja desde su diseño de columna; `apoyos`: las del modelo con zapata propia (apoyosBase), que se
 * anclan en ella y no en el cimiento corrido.
 */
export function refuerzoAlbanileria(res: ResultadoAlbanileria, ed: Edificio, offs: Record<string, OffsetApoyo> = {},
                                    omitir: Set<string> = new Set(), apoyos: Record<string, ApoyoBase> = {}): Refuerzo3D[] {
  const out: Refuerzo3D[] = [];
  const rec = res.config.recubrimiento, rc = cm(rec), hilada = Math.max(res.config.hilada, 0.05);
  const muros = murosFisicos(res, ed, offs), porId = new Map(muros.map((m) => [m.id, m]));
  const nivelDe = (n: string) => ed.niveles.find((q) => q.nombre === n);
  const barra = (base: Pick<Refuerzo3D, "idElemento" | "nombreElemento" | "nivel">, tipo: Refuerzo3D["tipo"], d: string, puntos: P3[]) =>
    out.push({ ...base, elemento: "albanileria", tipo, db: cm(diametroAlb(d)), diametro: d, puntos, cerrada: false });

  res.columnas.forEach((c) => {
    const porNivel = murosPorNivel(c, porId);
    const ultimo = [...porNivel.keys()].sort((a, b) => (nivelDe(b)?.z ?? 0) - (nivelDe(a)?.z ?? 0))[0];
    porNivel.forEach((ms, nivel) => {
      const nv = nivelDe(nivel), m = ms[0], npt = nptMuro(ed, m);
      const modelo = c.modelada ? ed.columnas.find((q) => q.label === c.nombre && deNivel(q, nivel)) : undefined;
      if (!nv || npt === null || (modelo && omitir.has(modelo.id))) return;
      const f = modelo ? columnaFisica(modelo, offs[modelo.id]) : null;
      const [cx, cy] = f ? [f.x, f.y] : centroColumnaAlb(c, ms);
      const g = (x: number, y: number, z: number): P3 => [cx + cm(x), cy + cm(y), z];
      const base = { idElemento: c.clave, nombreElemento: c.tipo, nivel };
      const tl = f && seccionAlbTL(f, c.armado.barras, c.estribos.d, rec), rs = seccionAlb(c.bx, c.by, c.armado.barras, c.estribos.d, rec);
      const sec = tl ?? { barras: rs.barras, estribos: [rs.estribo.puntos] };
      // Patas a lo largo del muro y hacia su interior: quedan dentro del cimiento corrido (o de su zapata) y de la solera
      const { u } = ejeMuroAlb(m), q = m.columnas.find((k) => k.clave === c.clave), sentido = q && q.s > m.L / 2 ? -1 : 1;
      const cotas = cotasCimiento(m), arriba = nivel === ultimo;
      const ap: ApoyoBase | null = cotas ? (modelo && apoyos[modelo.id]) || { cara: npt + cotas.cimiento, anclaje: npt + cotas.fondo + 0.10, ciclopeo: true } : null;
      const zIni = ap ? ap.anclaje : npt, zFin = arriba ? nv.z - rc - 0.01 : nv.z;
      sec.barras.forEach((b) => {
        const pata = gancho(cm(diametroAlb(b.d))) * sentido, pts: P3[] = [g(b.x, b.y, zIni), g(b.x, b.y, zFin)];
        const conPata = (p: P3): P3 => [p[0] + u[0] * pata, p[1] + u[1] * pata, p[2]];
        if (ap) pts.unshift(conPata(pts[0]));
        if (arriba) pts.push(conPata(pts[pts.length - 1]));
        barra(base, "longitudinal", b.d, pts);
      });
      const za = npt + (cotas?.ladrillo ?? 0), hs = Math.max(...ms.map((k) => k.solera.h / 100));
      const estribos = sec.estribos.map((q) => simplificar(q, 0.25));
      const zs = posicionesEstribos(c.estribos.texto, npt + m.hp - hs - za).map((s) => za + s);
      // Primer piso: bajo el ladrillo, a la separación de su zona confinada; en el cimiento, dos de montaje (en su zapata, a ≤ s)
      // E.070 8.6.3-a.3: en el sobrecimiento @ 10 cm como máximo y 2 más en la unión con la solera
      const e = ap ? estribosApoyo(ap, za, zs[0] ?? za, Math.min(separacionConfinada(c.estribos.texto), 0.10)) : null;
      const zSol = npt + m.hp - hs, nudo = hs > 0 ? [zSol + hs / 3, zSol + (2 * hs) / 3] : [];
      [...(e ? [...e.apoyo, ...e.enterrados] : []), ...zs, ...nudo].forEach((z) => estribos.forEach((q) => barra(base, "estribo", c.estribos.d, q.map(([x, y]) => g(x, y, z)))));
    });
  });

  muros.forEach((m) => {
    const npt = nptMuro(ed, m);
    if (npt === null) return;
    const base = { idElemento: m.id, nombreElemento: m.label, nivel: m.nivel };
    const { o, u, n } = ejeMuroAlb(m), hs = m.solera.h / 100, zc = npt + m.hp - hs / 2;
    const P = (s: number, t: number, z: number): P3 => [o[0] + u[0] * s + n[0] * t, o[1] + u[1] * s + n[1] * t, z];
    // Solera: sección con el ancho a través del muro; las patas de las barras de arriba, algo más adentro que las de abajo
    const sol = seccionAlb(m.solera.b, m.solera.h, m.solera.armado.barras, m.solera.estribos.d, rec);
    const s0 = rc + cm(diametroAlb(m.solera.estribos.d));
    sol.barras.forEach((b) => {
      const db = cm(diametroAlb(b.d)), z = zc + cm(b.y), pata = gancho(db), sA = s0 + db / 2 + (b.y > 0 ? 0.03 : 0), sB = m.L - sA;
      barra(base, "longitudinal", b.d, [P(sA, cm(b.x), z - pata), P(sA, cm(b.x), z), P(sB, cm(b.x), z), P(sB, cm(b.x), z - pata)]);
    });
    const estribo = simplificar(sol.estribo.puntos, 0.25);
    panosMuro(m).forEach(([a, b]) => posicionesEstribos(m.solera.estribos.texto, b - a).forEach((s) =>
      barra(base, "estribo", m.solera.estribos.d, estribo.map(([x, y]) => P(a + s, cm(x), zc + cm(y))))));
    // Refuerzo horizontal: en las juntas cada `hiladas`, de columna extrema a columna extrema, con gancho hacia abajo
    const rh = m.refuerzo_horizontal, cols = columnasEnMuro(m);
    if (!rh.requerido || cols.length < 2) return;
    const a = cols[0], b = cols[cols.length - 1];
    const xa = a.x1 - Math.min(ANCLAJE_HORIZONTAL, a.x1 - a.x0 - 0.03), xb = b.x0 + Math.min(ANCLAJE_HORIZONTAL, b.x1 - b.x0 - 0.03);
    const y0 = cotasCimiento(m)?.ladrillo ?? 0, yS = m.hp - hs, paso = Math.max(1, rh.hiladas);
    const w = Math.max(m.t / 2 - 0.035, 0), ts = rh.n > 1 ? Array.from({ length: rh.n }, (_, i) => -w + (2 * w * i) / (rh.n - 1)) : [0];
    for (let k = paso; y0 + k * hilada < yS - hilada / 2; k += paso) {
      const z = npt + y0 + k * hilada;
      ts.forEach((t) => barra(base, "longitudinal", rh.d, [P(xa, t, z - GANCHO_HORIZONTAL), P(xa, t, z), P(xb, t, z), P(xb, t, z - GANCHO_HORIZONTAL)]));
    }
  });
  return out;
}
