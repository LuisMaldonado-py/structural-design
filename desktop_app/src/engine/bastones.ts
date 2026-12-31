// Bastón agregado con clic derecho: zona del alzado, acero que falta allí y barra propuesta (diámetro, longitud y
// anclaje según los parámetros de armado), con los mismos criterios que DetalladorContinuo.

import { asRequerido, rhoMax } from "../lib/norma";
import type { BarraDespiece, Cara, Cota, CurvaTramo, EdicionBarra, PayloadDiseno } from "../types/beamDTO";
import { areaBarra, diamBarra } from "./aceros";
import { largoInclinado, seccionEn, subidaFondo, trazoBarra } from "./perfilViga";
import { anclajePlaca, anclarEnApoyo, ldE060, llegaAlApoyo, maxBarrasCapa, peralteEfectivo, REC_ANCLAJE_APOYO, seccionesDePayload, type Recalculo, type SeccionTramo } from "./capacidad";

const SEP_NIVEL = 0.045;      // json_exporter.SEPARACION_NIVEL_DIBUJO (el payload trae el paso de cada cara)
const SEP_CAPAS = 2.5;
const redondearArriba = (x: number) => Math.ceil(x / 0.05 - 1e-6) * 0.05;
const redondearAbajo = (x: number) => Math.floor(x / 0.05 + 1e-6) * 0.05;
const TOL_FONDO = 0.07;       // ganchos en la cara opuesta (hasta tres anidados): llegan al fondo, no se acotan
const TOL_ANIDADOS = 0.03;    // ganchos anidados a dx_gancho dentro de un apoyo: una sola cota

/** Profundidad (m) del extremo de una barra anclada dentro de un apoyo, medida desde la cara por donde entra, y ese apoyo;
 *  null si no se ancla allí, si llega al fondo (gancho en la cara opuesta: es el ancho del apoyo, no se acota) o si el
 *  anidado de ganchos lo corrió (se acota el gancho vecino). Como json_exporter._anclaje_dentro. */
export function anclajeDentro(p: Pick<PayloadDiseno, "apoyos_render">, b: BarraDespiece, fin: boolean): { i: number; prof: number } | null {
  const modo = fin ? b.anclaje_fin : b.anclaje_inicio, x = fin ? b.x_fin : b.x_inicio;
  if ((modo !== "anclado_ld" && modo !== "anclado_gancho") || (fin ? b.anidado_fin : b.anidado_inicio)) return null;
  const i = p.apoyos_render.findIndex((a) => a.x_inicio - 1e-6 <= x && x <= a.x_fin + 1e-6);
  if (i < 0) return null;
  const a = p.apoyos_render[i], prof = fin ? x - a.x_inicio : a.x_fin - x;
  return prof > 0.005 && prof < a.ancho - REC_ANCLAJE_APOYO - TOL_FONDO ? { i, prof } : null;
}

/** Anclajes dentro de un apoyo (distancias negativas), del más corto al más profundo: los ganchos anidados a dx_gancho
 *  son un solo anclaje, con la medida de diseño (la que es múltiplo de 5 cm: la barra que no se movió). Como
 *  json_exporter._anclajes_distintos. */
function anclajesDistintos<T extends { d: number }>(puntos: T[]): T[] {
  const orden = [...puntos].sort((q, r) => r.d - q.d), grupos: T[][] = [];
  orden.forEach((q, n) => (n && orden[n - 1].d - q.d <= TOL_ANIDADOS ? grupos[grupos.length - 1].push(q) : grupos.push([q])));
  const desvio = (d: number) => Math.abs(d / 0.05 - Math.round(d / 0.05));
  return grupos.map((g) => g.reduce((m, q) => (desvio(q.d) < desvio(m.d) - 1e-6 ? q : m)));
}

/**
 * Cotas de bastones: por cara y por cara de apoyo, una sola cadena que sale del apoyo y mide cada corte como incremento,
 * con su fila para que las cadenas no se pisen. Hacia dentro del apoyo, desde la cara, el anclaje de cada barra que se
 * queda en él (bastón o corrida: Ld recto o con gancho). Debe coincidir con `cadenas_bastones` de json_exporter.py.
 */
export function cadenasBastones(p: Pick<PayloadDiseno, "apoyos_render" | "tramos_render">, barras: BarraDespiece[]): Cota[] {
  const out: Cota[] = [];
  (["sup", "inf"] as const).forEach((cara) => {
    // Clave: apoyo y lado → distancia a la cara del apoyo, con la barra que termina allí
    const cortes = new Map<string, { i: number; lado: 1 | -1; puntos: { d: number; b: BarraDespiece }[] }>();
    const anotar = (i: number, lado: 1 | -1, d: number, b: BarraDespiece) => {
      const k = `${i}|${lado}`;
      if (!cortes.has(k)) cortes.set(k, { i, lado, puntos: [] });
      cortes.get(k)!.puntos.push({ d, b });
    };
    barras.filter((b) => b.cara === cara).forEach((b) => {
      // Anclaje dentro del apoyo: distancia negativa (hacia dentro desde la cara por donde entra la barra)
      ([false, true] as const).forEach((fin) => {
        const q = anclajeDentro(p, b, fin);
        if (q) anotar(q.i, fin ? -1 : 1, -q.prof, b);
      });
      if (b.tipo.startsWith("CORRIDA")) return;
      if (b.apoyo_idx !== null || b.apoyo_izq_idx != null || b.apoyo_der_idx != null) {
        // Cada extremo desde la cara del apoyo de su lado: el del bastón o, en una barra unida o editada que pasa otros
        // apoyos, el último que cruza hacia ese lado
        if (b.L_izq) anotar((b.apoyo_izq_idx ?? b.apoyo_idx)!, -1, b.L_izq, b);
        if (b.L_der) anotar((b.apoyo_der_idx ?? b.apoyo_idx)!, 1, b.L_der, b);
        return;
      }
      const xm = (b.x_inicio + b.x_fin) / 2;
      const k = p.tramos_render.findIndex((t) => t.x_inicio <= xm && xm <= t.x_fin);
      if (k < 0) return;
      const t = p.tramos_render[k], d0 = b.x_inicio - t.x_inicio, d1 = t.x_fin - b.x_fin;
      // Bastón central: se ubica desde la cara más cercana
      if (d0 <= d1) {
        if (d0 > 0.005) anotar(k, 1, d0, b);
        anotar(k, 1, b.x_fin - t.x_inicio, b);
      } else {
        if (d1 > 0.005) anotar(k + 1, -1, d1, b);
        anotar(k + 1, -1, t.x_fin - b.x_inicio, b);
      }
    });
    // Cadena principal: los cortes hacia el tramo, como incrementos desde la cara, y el anclaje más corto dentro del apoyo;
    // cada anclaje más profundo, medido desde la cara, en su propia fila por fuera (como los planos de detalle)
    const cadenas: { cara0: number; lado: 1 | -1; ds: { d: number; b: BarraDespiece }[]; ini: number; fin: number; min: number; clave: string }[] = [];
    cortes.forEach((c, clave) => {
      const a = p.apoyos_render[c.i], cara0 = c.lado > 0 ? a.x_fin : a.x_inicio;
      const fuera = c.puntos.filter((q) => q.d > 0).sort((q, r) => q.d - r.d).filter((q, n, l) => n === 0 || q.d - l[n - 1].d > 0.005);
      const dentro = anclajesDistintos(c.puntos.filter((q) => q.d < 0));
      const cadena = (ds: { d: number; b: BarraDespiece }[], min: number) => {
        const xs = [cara0, ...ds.map((q) => cara0 + c.lado * q.d)];
        cadenas.push({ cara0, lado: c.lado, ds, ini: Math.min(...xs), fin: Math.max(...xs), min, clave });
      };
      cadena([...(dentro.length ? [dentro[0]] : []), ...fuera], 0);
      dentro.slice(1).forEach((q, n) => cadena([q], n + 1));
    });
    const filas: [number, number][][] = [];
    const filaDe = new Map<string, number>();
    [...cadenas].sort((q, r) => q.min - r.min || q.ini - r.ini).forEach((c) => {
      // Primera fila libre (5 cm entre cadenas); un anclaje profundo va por fuera de la cadena de su apoyo
      let fila = c.min ? (filaDe.get(c.clave) ?? 0) + c.min : 0;
      while ((filas[fila] ?? []).some(([x0, x1]) => c.ini < x1 + 0.05 - 1e-6 && x0 < c.fin + 0.05 - 1e-6)) fila++;
      (filas[fila] ??= []).push([c.ini, c.fin]);
      if (!c.min) filaDe.set(c.clave, fila);
      let prev = 0;
      c.ds.forEach(({ d, b }) => {
        // Dentro del apoyo desde la cara; hacia el tramo, desde el corte anterior
        const desde = d < 0 ? 0 : prev, xa = c.cara0 + c.lado * desde, xb = c.cara0 + c.lado * d, valor = Math.round(Math.abs(d - desde) * 100) / 100;
        out.push({ x1: Math.min(xa, xb), x2: Math.max(xa, xb), valor, texto: valor.toFixed(2), cara, id_barra: b.id_barra, fila, x_ref: xb, y_ref: b.geometria_svg[b.gancho_inicio > 0 ? 1 : 0][1] });
        if (d > 0) prev = d;
      });
    });
  });
  return out;
}

export type LadoZona = "izq" | "der" | "centro";

export interface ZonaBaston {
  tramoIdx: number;
  cara: Cara;
  lado: LadoZona;
}

export interface Falta {
  x: number;
  req: number;
  col: number;
  falta: number;
}

/** Zona del clic: tercio izquierdo, central o derecho del tramo y mitad superior o inferior de la viga. */
export function zonaEn(p: PayloadDiseno, x: number, arriba: boolean): ZonaBaston | null {
  const t = p.tramos_render.find((q) => x >= q.x_inicio - 1e-6 && x <= q.x_fin + 1e-6);
  if (!t) return null;
  const u = (x - t.x_inicio) / Math.max(1e-6, t.x_fin - t.x_inicio);
  // Voladizo: todo el tramo es la zona de su apoyo (no tiene centro sin bastones), como en el motor
  const libre = (k: number) => p.apoyos_render[k]?.tipo === "libre";
  const lado = libre(t.tramo_idx) ? "der" : libre(t.tramo_idx + 1) ? "izq" : u < 1 / 3 ? "izq" : u > 2 / 3 ? "der" : "centro";
  return { tramoIdx: t.tramo_idx, cara: arriba ? "sup" : "inf", lado };
}

/** En la zona central solo se colocan bastones inferiores. */
export const zonaAdmiteBaston = (z: ZonaBaston): boolean => z.lado !== "centro" || z.cara === "inf";

export const nombreZona = (z: ZonaBaston): string => {
  const cara = z.cara === "sup" ? "superior" : "inferior";
  return z.lado === "centro" ? `bastón ${cara}, zona central` : `bastón ${cara}, apoyo ${z.lado === "izq" ? "izquierdo" : "derecho"}`;
};

/** Acero colocado en una abscisa, con la pendiente del desarrollo en los extremos rectos (como recalcularCapacidad). */
function aceroEn(barras: BarraDespiece[], x: number, cara: Cara, s: SeccionTramo): { As: number; capas: number; db: number } {
  let As = 0, capas = 1, db = 0;
  barras.forEach((b) => {
    if (b.cara !== cara || x < b.x_inicio - 1e-9 || x > b.x_fin + 1e-9) return;
    const Ld = ldE060(diamBarra(b.diametro), cara === "sup" && s.superior, s.fc, s.fy, s.norma) / 100;
    let f = 1;
    if (b.anclaje_inicio === "recto" || b.anclaje_inicio === "pasante") f = Math.min(f, (x - b.x_inicio) / Ld);
    if (b.anclaje_fin === "recto" || b.anclaje_fin === "pasante") f = Math.min(f, (b.x_fin - x) / Ld);
    f = Math.max(0, Math.min(1, f));
    As += b.area * f;
    if (f > 0) { capas = Math.max(capas, b.capa); db = Math.max(db, diamBarra(b.diametro)); }
  });
  return { As, capas, db };
}

const rangoZona = (c: CurvaTramo, lado: LadoZona): number[] => {
  const n = c.x_global.length - 1;
  return c.x_global.map((_, i) => i).filter((i) => (lado === "izq" ? i <= n / 2 : lado === "der" ? i >= n / 2 : i >= n * 0.2 && i <= n * 0.8));
};

/** Sección de la zona donde más acero falta (`falta` = 0 si el colocado alcanza). */
export function faltaEnZona(p: PayloadDiseno, rec: Recalculo, z: ZonaBaston): Falta {
  const c = rec.curvas[z.tramoIdx];
  const sTramo = seccionesDePayload(p)[z.tramoIdx];
  const cfg = p.viga.config;
  let mejor: Falta = { x: c.x_global[Math.floor(c.x_global.length / 2)], req: 0, col: 0, falta: 0 };
  rangoZona(c, z.lado).forEach((i) => {
    const x = c.x_global[i], s = seccionEn(sTramo, p.tramos_render[z.tramoIdx], x);
    const en = aceroEn(rec.barras, x, z.cara, s);
    const d = peralteEfectivo(cfg, s, en.db || 1.588, en.capas);
    const Mu = Math.abs(z.cara === "sup" ? c.Mu_neg[i] : c.Mu_pos[i]);
    const calc = asRequerido(Mu, s.b, d, s.fc, s.fy);
    const req = Number.isFinite(calc) ? calc : rhoMax(s.fc, s.fy, "porticos") * s.b * d;
    const falta = Math.abs(z.cara === "sup" ? c.phiMn_sup[i] : c.phiMn_inf[i]) < Mu - 1e-3 ? req - en.As : 0;
    if (falta > mejor.falta) mejor = { x, req, col: en.As, falta };
  });
  return mejor;
}

/** Último punto, medido desde la cara, donde el acero existente no alcanza; 0 si alcanza. */
function corteDesdeCara(c: CurvaTramo, cara: Cara, desdeIzq: boolean): number {
  const n = c.x_global.length - 1;
  let xTeo = 0;
  c.x_global.forEach((x, i) => {
    if (desdeIzq ? i > n / 2 : i < n / 2) return;
    const Mu = Math.abs(cara === "sup" ? c.Mu_neg[i] : c.Mu_pos[i]), phi = Math.abs(cara === "sup" ? c.phiMn_sup[i] : c.phiMn_inf[i]);
    if (phi < Mu - 1e-3) xTeo = Math.max(xTeo, desdeIzq ? x - c.x_global[0] : c.x_global[n] - x);
  });
  return xTeo;
}

/** Longitud desde la cara de un bastón (E.060 12.10.3), según el criterio de corte de los parámetros de armado. */
function longitudDesdeCara(p: PayloadDiseno, rec: Recalculo, k: number, cara: Cara, desdeIzq: boolean, db: number, capa: number): number {
  const cfg = p.viga.config;
  const s = seccionesDePayload(p)[k];
  const Ln = p.tramos_render[k].x_fin - p.tramos_render[k].x_inicio;
  const d = peralteEfectivo(cfg, s, db, capa);
  const exacto = Math.max(corteDesdeCara(rec.curvas[k], cara, desdeIzq) + Math.max(d, 12 * db) / 100,
    ldE060(db, cara === "sup" && s.superior, s.fc, s.fy, s.norma) / 100);
  const coef = Ln / (cara === "sup" ? cfg.coef_baston_sup : cfg.coef_baston_inf_continuo);
  const L = cfg.criterio_corte === "envolvente_exacta" ? exacto : cfg.criterio_corte === "coeficientes" ? coef : Math.max(exacto, coef);
  return Math.min(Ln, redondearArriba(L));
}

/** Diámetro y cantidad con la menor área que cubre lo que falta, entre los diámetros permitidos para bastones. */
function elegirBarras(diametros: string[], falta: number): { n: number; diam: string } {
  const lista = [...diametros].sort((a, b) => areaBarra(a) - areaBarra(b));
  if (falta <= 0) return { n: 1, diam: lista[0] };
  return lista.map((diam) => ({ n: Math.max(1, Math.ceil(falta / areaBarra(diam) - 1e-9)), diam }))
    .sort((a, b) => a.n * areaBarra(a.diam) - b.n * areaBarra(b.diam) || a.n - b.n)[0];
}

/** Capa que le corresponde: la primera si cabe con la separación libre de E.060 7.6, si no la segunda. */
function capaDe(rec: Recalculo, s: SeccionTramo, cara: Cara, x: number, n: number, db: number): number {
  const enCapa = rec.barras.filter((b) => b.cara === cara && b.capa === 1 && b.x_inicio <= x && x <= b.x_fin);
  const total = n + enCapa.reduce((a, b) => a + b.cantidad, 0);
  return total <= maxBarrasCapa(s, Math.max(db, ...enCapa.map((b) => diamBarra(b.diametro)))) ? 1 : 2;
}

/** Primer nivel de dibujo libre en la cara para el rango de la barra (como json_exporter._niveles_dibujo). */
function nivelLibre(barras: BarraDespiece[], cara: Cara, x0: number, x1: number): number {
  let nivel = 1;
  while (barras.some((b) => b.cara === cara && b.nivel_dibujo === nivel && !(x1 <= b.x_inicio || x0 >= b.x_fin))) nivel += 1;
  return nivel;
}

export interface Propuesta {
  id: string;
  edicion: EdicionBarra;
  texto: string;
}

/** Bastón propuesto para una zona; `ids` son las claves ya usadas en las ediciones de la viga. */
export function proponerBaston(p: PayloadDiseno, rec: Recalculo, z: ZonaBaston, ids: string[]): Propuesta {
  const cfg = p.viga.config;
  const k = z.tramoIdx, cara = z.cara;
  const secs = seccionesDePayload(p);
  const s = secs[k];
  const t = p.tramos_render[k];
  const Ln = t.x_fin - t.x_inicio;
  const { n, diam } = elegirBarras(cfg.diametros_bastones, faltaEnZona(p, rec, z).falta);
  const db = diamBarra(diam);
  const barras = rec.barras;
  const xRef = z.lado === "izq" ? t.x_inicio : z.lado === "der" ? t.x_fin : (t.x_inicio + t.x_fin) / 2;
  const capa = capaDe(rec, s, cara, xRef, n, db);

  let tipo: string, x0: number, x1: number;
  let apoyoIdx: number | null = null, Lizq: number | null = null, Lder: number | null = null;
  let gIni = 0, gFin = 0, aIni = "recto", aFin = "recto";
  const ld = redondearArriba(ldE060(db, cara === "sup" && s.superior, s.fc, s.fy, s.norma) / 100);

  if (z.lado === "centro") {
    tipo = "BALANCIN_CENTRAL";
    const c = rec.curvas[k];
    const nc = c.x_global.length - 1;
    const falla = c.x_global.map((_, i) => i).filter((i) => c.phiMn_inf[i] < c.Mu_pos[i] - 1e-3);
    const le = Math.max(peralteEfectivo(cfg, s, db, capa), 12 * db) / 100;
    // Máximo positivo del vano: en las caras manda el sismo, como x_Mpos_cen de las curvas de diseño
    const iMax = c.Mu_pos.reduce((a, v, i) => (i >= nc * 0.25 && i <= nc * 0.75 && v > c.Mu_pos[a] ? i : a), Math.floor(nc / 2));
    const xMax = c.x_global[iMax] - t.x_inicio;
    const iniE = falla.length ? Math.max(0, c.x_global[falla[0]] - t.x_inicio - le) : xMax;
    const finE = falla.length ? Math.min(Ln, c.x_global[falla[falla.length - 1]] - t.x_inicio + le) : xMax;
    // Ln/7 en el extremo donde empieza o termina la viga; Ln/5 en los extremos continuos
    const coefIzq = k === 0 ? cfg.coef_baston_inf_apoyado : cfg.coef_baston_inf_continuo;
    const coefDer = k === p.tramos_render.length - 1 ? cfg.coef_baston_inf_apoyado : cfg.coef_baston_inf_continuo;
    const iniC = Ln / coefIzq, finC = Ln - Ln / coefDer;
    const [ini0, fin0] = cfg.criterio_corte === "envolvente_exacta" ? [iniE, finE]
      : cfg.criterio_corte === "coeficientes" ? [iniC, finC] : [Math.min(iniE, iniC), Math.max(finE, finC)];
    const cIzq = redondearAbajo(Math.max(0, Math.min(ini0, xMax - ld)));
    const cDer = redondearAbajo(Ln - Math.min(Ln, Math.max(fin0, xMax + ld)));
    x0 = t.x_inicio + cIzq;
    x1 = t.x_fin - cDer;
    if (cIzq <= 0 || cIzq < cfg.distancia_minima_extender_gancho) {
      const q = anclarEnApoyo(p, k, "izq", db, cara, s);
      x0 = q.x; aIni = q.anclaje; gIni = q.gancho;
    }
    if (cDer <= 0 || cDer < cfg.distancia_minima_extender_gancho) {
      const q = anclarEnApoyo(p, k + 1, "der", db, cara, s);
      x1 = q.x; aFin = q.anclaje; gFin = q.gancho;
    }
  } else {
    apoyoIdx = z.lado === "izq" ? k : k + 1;
    const a = p.apoyos_render[apoyoIdx];
    const sufijo = cara === "sup" ? "SUPERIOR" : "INFERIOR";
    /** Extremo que llega al apoyo vecino, si la regla «Anclar» lo pide. */
    const hacia = (tr: number, L: number, haciaIzq: boolean) => {
      const q = p.tramos_render[tr];
      const LnQ = q.x_fin - q.x_inicio;
      if (!llegaAlApoyo(cfg, L, LnQ)) return { L, x: haciaIzq ? a.x_inicio - L : a.x_fin + L, anclaje: "recto", gancho: 0 };
      return { L: LnQ, ...anclarEnApoyo(p, haciaIzq ? tr : tr + 1, haciaIzq ? "izq" : "der", db, cara, secs[tr]) };
    };
    const derecha = () => {
      const r = hacia(apoyoIdx!, longitudDesdeCara(p, rec, apoyoIdx!, cara, true, db, capa), false);
      Lder = r.L; x1 = r.x; aFin = r.anclaje; gFin = r.gancho;
    };
    const izquierda = () => {
      const r = hacia(apoyoIdx! - 1, longitudDesdeCara(p, rec, apoyoIdx! - 1, cara, false, db, capa), true);
      Lizq = r.L; x0 = r.x; aIni = r.anclaje; gIni = r.gancho;
    };
    x0 = a.x_inicio; x1 = a.x_fin;
    if (a.es_extremo) {
      tipo = cara === "sup" ? "BASTON_EXTREMO_SUPERIOR" : "BASTON_INFERIOR";
      const q = anclarEnApoyo(p, apoyoIdx, apoyoIdx === 0 ? "izq" : "der", db, cara, s);
      if (apoyoIdx === 0) { x0 = q.x; aIni = q.anclaje; gIni = q.gancho; derecha(); }
      else { x1 = q.x; aFin = q.anclaje; gFin = q.gancho; izquierda(); }
    } else if (anclajePlaca(p, apoyoIdx, db, cara, s)) {
      // Placa interior: bastón de un solo lado, anclado en su mitad del muro con Ld recto o con gancho
      const q = anclajePlaca(p, apoyoIdx, db, cara, s)!;
      tipo = `BASTON_ANCLADO_${sufijo}`;
      if (z.lado === "izq") { x0 = a.x_fin - q.largo; aIni = q.anclaje; gIni = q.gancho; derecha(); }
      else { x1 = a.x_inicio + q.largo; aFin = q.anclaje; gFin = q.gancho; izquierda(); }
    } else {
      // Apoyo interior: pasa y se desarrolla al otro lado
      tipo = `BASTON_PASANTE_${sufijo}`;
      izquierda();
      derecha();
    }
  }

  const signo = cara === "sup" ? -1 : 1;
  const yBase0 = cara === "sup"
    ? t.y_tope - (capa <= 1 ? (s.rec_libre + s.db_estribo + db / 2) / 100 : (s.rec_libre + s.db_estribo + diamBarra(p.resumen_diseno.corridas.sup.diametro) + SEP_CAPAS + db / 2) / 100)
    : t.y_fondo + (capa <= 1 ? (s.rec_libre + s.db_estribo + db / 2) / 100 : (s.rec_libre + s.db_estribo + diamBarra(p.resumen_diseno.corridas.inf.diametro) + SEP_CAPAS + db / 2) / 100);
  const nivel = nivelLibre(barras, cara, x0!, x1!);
  // Como json_exporter.geometria_barra: a paso uniforme desde la corrida, por nivel (la capa real va en y_real)
  const yCorr = cara === "sup"
    ? t.y_tope - (s.rec_libre + s.db_estribo + diamBarra(p.resumen_diseno.corridas.sup.diametro) / 2) / 100
    : t.y_fondo + (s.rec_libre + s.db_estribo + diamBarra(p.resumen_diseno.corridas.inf.diametro) / 2) / 100;
  const y = yCorr + signo * (p.geometria_global.paso_nivel?.[cara] ?? SEP_NIVEL) * nivel + (cara === "inf" ? subidaFondo(p, x0!) : 0);
  const recto = trazoBarra(p, cara, x0!, x1!, y);
  const geom: number[][] = [];
  if (gIni > 0) geom.push([x0!, y + signo * gIni]);
  geom.push(...recto);
  if (gFin > 0) geom.push([x1!, recto[recto.length - 1][1] + signo * gFin]);
  const L = redondearArriba(x1! - x0! + gIni + gFin + largoInclinado(p, cara, x0!, x1!));

  let i = 1;
  const base = `AGREGADO_${cara.toUpperCase()}_T${k + 1}_${z.lado.toUpperCase()}`;
  while (ids.includes(`${base}_${i}`)) i += 1;
  const id = `${base}_${i}`;
  const nueva: BarraDespiece = {
    id_barra: id, tipo: tipo!, cara, diametro: diam, cantidad: n, capa, escalon: 1, nivel_dibujo: nivel, geometria_svg: geom, y_real: yBase0,
    x_inicio: x0!, x_fin: x1!, longitud_total: L, rotulo_texto: `${n}Ø${diam} L=${L.toFixed(2)}m`,
    cruce_apoyo_idx: apoyoIdx, apoyos_cruzados: apoyoIdx !== null && z.lado !== "centro" && gIni + gFin === 0 ? [apoyoIdx] : [],
    apoyo_idx: apoyoIdx, tramo_idx: z.lado === "centro" ? k : null, L_izq: Lizq, L_der: Lder, gancho_inicio: gIni, gancho_fin: gFin,
    anclaje_inicio: aIni, anclaje_fin: aFin, area: n * areaBarra(diam), notas: ["Agregado por el usuario."],
  };
  return {
    id,
    texto: `${n}Ø${diam}`,
    edicion: { cantidad: n, diametro: diam, cantidad2: 0, diametro2: diam, L_izq: Lizq, L_der: Lder, gancho_exterior: true, capa, nueva },
  };
}

/** «2Ø1" + 1Ø3/4"»: los bastones de una sección (sin las corridas), sumados por diámetro, del mayor al menor. Como
 *  texto_bastones del motor. */
export function textoBastones(barras: Pick<BarraDespiece, "tipo" | "diametro" | "cantidad">[]): string {
  const n = new Map<string, number>();
  barras.filter((b) => !b.tipo.startsWith("CORRIDA")).forEach((b) => n.set(b.diametro, (n.get(b.diametro) ?? 0) + b.cantidad));
  return [...n].sort((p, q) => diamBarra(q[0]) - diamBarra(p[0])).map(([d, c]) => `${c}Ø${d}`).join(" + ") || "-";
}

/** Bastones que hay en un tramo y su longitud (m): desde la cara del apoyo o, en el central y en el que cruza todo el
 *  tramo (de corrido entre apoyos), total. Por su posición, no por el apoyo donde nacen. */
export function bastonesDelTramo<B extends Pick<BarraDespiece, "tipo" | "cara" | "x_inicio" | "x_fin">>(
  barras: B[], tramo: { x_inicio: number; x_fin: number },
): { b: B; lado: "izquierdo" | "derecho" | "central" | "en todo el tramo"; L: number }[] {
  const { x_inicio: xa, x_fin: xb } = tramo, TOL = 0.01;
  const ORDEN = ["izquierdo", "en todo el tramo", "central", "derecho"];
  return barras.filter((b) => !b.tipo.startsWith("CORRIDA") && b.x_fin > xa + TOL && b.x_inicio < xb - TOL).map((b): { b: B; lado: "izquierdo" | "derecho" | "central" | "en todo el tramo"; L: number } => {
    const izq = b.x_inicio <= xa + 1e-3, der = b.x_fin >= xb - 1e-3;
    return izq && der ? { b, lado: "en todo el tramo", L: b.x_fin - b.x_inicio }
      : izq ? { b, lado: "izquierdo", L: b.x_fin - xa }
        : der ? { b, lado: "derecho", L: xb - b.x_inicio } : { b, lado: "central" as const, L: b.x_fin - b.x_inicio };
  }).sort((p, q) => (p.b.cara === q.b.cara ? ORDEN.indexOf(p.lado) - ORDEN.indexOf(q.lado) : p.b.cara === "sup" ? -1 : 1));
}
