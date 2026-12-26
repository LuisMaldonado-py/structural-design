// Losas diseñadas en el modelo físico, para la vista 3D y el IFC (las dos toman lo mismo de aquí):
// - Concreto: la maciza como un sólido de su peralte; la aligerada con su forma real, viguetas de todo el peralte y la
//   losa superior entre ellas (sin solaparse: el volumen es el del concreto); vigas chatas y de borde añadidas a mano.
// - Acero: las barras de cada franja repetidas en todas las viguetas de su paño (o a su espaciamiento en la maciza),
//   con sus cortes y ganchos; acero de temperatura sobre las viguetas; barras y estribos de las vigas chatas.
// En metros, coordenadas globales; z hacia arriba, con la cara superior de la losa en la cota del nivel.
import { diamBarra } from "../engine/aceros";
import type { Edificio } from "../types/beamDTO";
import type { ConfiguracionLosas, DetalleLosa, PanoLosa, ResultadoLosas, SeccionLosa } from "../types/losaDTO";
import type { ModeloNivelLosas } from "../store/useLosaStore";
import type { P3, Refuerzo3D } from "./armado3d";

export interface DatosLosas3D {
  niveles: Record<string, ModeloNivelLosas>;
  secciones: SeccionLosa[];
  config: ConfiguracionLosas;
  /** Resultado vigente de cada nivel (sin él solo va el concreto). */
  resultados: Record<string, ResultadoLosas | null | undefined>;
}

type Losa = Edificio["losas"][number];
const caja = (p: number[][]) => ({ x0: Math.min(...p.map((q) => q[0])), x1: Math.max(...p.map((q) => q[0])), y0: Math.min(...p.map((q) => q[1])), y1: Math.max(...p.map((q) => q[1])) });
const rectangular = (p: number[][]) => p.length === 4 && new Set(p.map((q) => q[0].toFixed(3))).size === 2 && new Set(p.map((q) => q[1].toFixed(3))).size === 2;
const dbM = (d: string) => (diamBarra(d.replace("Ø", "")) || diamBarra('3/8"')) / 100;

/** Ejes de las viguetas entre dos bordes: a su separación y centradas en el paño. */
export function ejesViguetas(t0: number, t1: number, sep: number): number[] {
  const n = Math.max(1, Math.round((t1 - t0) / sep));
  const ini = (t0 + t1) / 2 - ((n - 1) * sep) / 2;
  return Array.from({ length: n }, (_, k) => ini + k * sep);
}

/** Rectángulo en planta de (s0, t0) a (s1, t1), con s a lo largo de las viguetas. */
const rect = (enX: boolean, s0: number, s1: number, t0: number, t1: number): number[][] =>
  (enX ? [[s0, t0], [s1, t0], [s1, t1], [s0, t1]] : [[t0, s0], [t1, s0], [t1, s1], [t0, s1]]);

/** Banda de una viga chata o de borde. */
function huellaDetalle(q: DetalleLosa): number[][] {
  const L = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1, nx = (-(q.y2 - q.y1) / L) * (q.b / 2), ny = ((q.x2 - q.x1) / L) * (q.b / 2);
  return [[q.x1 - nx, q.y1 - ny], [q.x2 - nx, q.y2 - ny], [q.x2 + nx, q.y2 + ny], [q.x1 + nx, q.y1 + ny]];
}

/** Piezas de concreto de un paño: una sola si es maciza; viguetas y losa superior si es aligerada. `nervios(e)`: 2 en la
 *  vigueta de eje e que es doble (bajo un tabique paralelo). */
function piezasPano(nivel: string, p: PanoLosa, sec: SeccionLosa, nervios: (enX: boolean, e: number, s0: number, s1: number) => number = () => 1): Losa[] {
  if (sec.tipo !== "aligerada" || !rectangular(p.poligono)) return [{ nivel, poligono: p.poligono, espesor: sec.h, id: p.id }];
  const c = caja(p.poligono), enX = p.direccion === "X";
  const [s0, s1, t0, t1] = enX ? [c.x0, c.x1, c.y0, c.y1] : [c.y0, c.y1, c.x0, c.x1];
  const out: Losa[] = [];
  let previo = t0;
  ejesViguetas(t0, t1, sec.s).forEach((e, k) => {
    const bw = nervios(enX, e, s0, s1) * sec.bw, a = Math.max(t0, e - bw / 2), b = Math.min(t1, e + bw / 2);
    if (a - previo > 1e-3) out.push({ nivel, poligono: rect(enX, s0, s1, previo, a), espesor: sec.hf, id: `${p.id}-a${k}` });
    out.push({ nivel, poligono: rect(enX, s0, s1, a, b), espesor: sec.h, id: `${p.id}-v${k + 1}` });
    previo = b;
  });
  if (t1 - previo > 1e-3) out.push({ nivel, poligono: rect(enX, s0, s1, previo, t1), espesor: sec.hf, id: `${p.id}-a` });
  return out;
}

/** Losas del edificio con las de los niveles trabajados en «Losas» en su forma real (el resto, como vienen del modelo). */
export function losasFisicas(ed: Edificio, d: DatosLosas3D): Losa[] {
  const con = (n: string) => (d.niveles[n]?.panos.length ?? 0) > 0;
  const out = ed.losas.filter((l) => !con(l.nivel) || (l.z?.length ?? 0) > 0);
  Object.entries(d.niveles).forEach(([nivel, m]) => {
    if (!ed.niveles.some((n) => n.nombre === nivel)) return;
    const dobles = (d.resultados[nivel]?.franjas ?? []).filter((f) => (f.nervios ?? 1) > 1);
    const nervios = (enX: boolean, e: number, s0: number, s1: number) =>
      dobles.find((f) => (f.direccion === "X") === enX && Math.abs(f.c - e) < 0.05 && f.s0 < s1 && s0 < f.s1)?.nervios ?? 1;
    m.panos.forEach((p) => out.push(...piezasPano(nivel, p, d.secciones.find((s) => s.nombre === p.seccion) ?? d.secciones[0], nervios)));
    m.detalles.filter((q) => q.tipo !== "vigueta").forEach((q) => out.push({ nivel, poligono: huellaDetalle(q), espesor: q.h, id: q.id }));
  });
  return out;
}

const REC_CHATA = 0.03;      // m, recubrimiento libre de las chatas (el del motor, losas/chata.py)

/** Abscisas (m desde la cara) de los estribos de un tramo de luz libre L: 1@.05, n@sGrupo desde cada cara y el resto a
 *  no más de sResto, repartido igual. */
export function posicionesEstribos(L: number, n: number, sGrupo: number, sResto: number): number[] {
  const izq = [0.05];
  for (let k = 0; k < n && izq[izq.length - 1] + sGrupo < L / 2; k++) izq.push(izq[izq.length - 1] + sGrupo);
  const x0 = izq[izq.length - 1], hueco = L - 2 * x0;
  if (hueco <= 0) return izq.filter((x) => x < L);
  const m = Math.max(1, Math.ceil(hueco / Math.max(sResto, 0.025) - 1e-9));
  const centro = Array.from({ length: m - 1 }, (_, k) => x0 + (hueco * (k + 1)) / m);
  return [...izq, ...centro, ...izq.map((x) => L - x).reverse()];
}

/** «4Ø1/2", □Ø1/4"@.25» → barras y estribos de una viga chata. */
function aceroDetalle(t: string): { n: number; d: string; est?: { d: string; s: number } } | null {
  const m = /(\d+)\s*Ø\s*([^,@\s]+)/.exec(t), e = /□\s*Ø\s*([^@\s]+)\s*@\s*(\d*\.?\d+)/.exec(t);
  return m ? { n: Number(m[1]), d: m[2], ...(e ? { est: { d: e[1], s: Number(e[2]) } } : {}) } : null;
}

/** Acero de las losas diseñadas: franjas, temperatura y vigas chatas. */
export function refuerzoLosas(ed: Edificio, d: DatosLosas3D): Refuerzo3D[] {
  const out: Refuerzo3D[] = [];
  const rc = d.config.recubrimiento / 100;
  Object.entries(d.niveles).forEach(([nivel, m]) => {
    const nv = ed.niveles.find((n) => n.nombre === nivel);
    if (!nv) return;
    const zTop = nv.z, r = d.resultados[nivel];
    const barra = (id: string, diam: string, puntos: P3[], tipo: Refuerzo3D["tipo"] = "longitudinal", cerrada = false) =>
      out.push({ elemento: "losa", idElemento: id, nombreElemento: `Losa ${nivel} ${id}`, nivel, tipo, db: dbM(diam), diametro: `Ø${diam}`, puntos, cerrada });
    const seccion = (nombre: string) => d.secciones.find((s) => s.nombre === nombre) ?? d.secciones[0];

    r?.franjas.forEach((f) => {
      const enX = f.direccion === "X", h = f.tramos[0]?.h ?? 0.2;
      const P = (s: number, t: number, z: number): P3 => (enX ? [s, t, z] : [t, s, z]);
      // Dónde va cada barra a lo ancho del paño: en cada vigueta, o a su espaciamiento en la maciza
      const [b0, b1] = f.banda, sep = f.unidad || 0.4;
      // La vigueta bajo una carga lleva el acero de su propia franja, no el del paño
      const bajoCarga = f.carga ? [] : r.franjas.filter((q) => q.carga && q.direccion === f.direccion && q.s0 < f.s1 && f.s0 < q.s1);
      const ejes = f.tipo === "aligerada" ? ejesViguetas(b0, b1, sep).filter((e) => !bajoCarga.some((q) => Math.abs(q.c - e) < sep / 2)) : [];
      f.barras.filter((b) => !b.oculta).forEach((b) => {
        const db = dbM(b.d), sup = b.cara === "sup";
        // La dirección Y de la maciza va en la capa interior
        const capa = f.tipo === "maciza" && !enX ? db : 0;
        const z = sup ? zTop - rc - capa : zTop - h + rc + capa;
        const pata = Math.min(Math.max(0.10, 12 * db), h - 2 * rc) * (sup ? -1 : 1);
        // En la vigueta, el bastón va junto al corrido (o los dos bastones superiores, uno a cada lado del eje)
        const lado = b.corrido ? 0 : sup ? (b.orden - 0.5) * 0.03 : 0.025;
        // Doble vigueta: una barra por nervio
        const nervios = f.nervios ?? 1, desf = nervios > 1 ? [-0.05, 0.05] : [0];
        const ts = f.tipo === "aligerada"
          ? ejes.flatMap((e) => desf.map((k) => e + k + lado / nervios))
          : (() => { const s = b.s ?? 0.2, n = Math.max(1, Math.floor((b1 - b0 - 0.1) / s)); const ini = (b0 + b1) / 2 - (n * s) / 2 + (b.corrido ? 0 : s / 2);
              return Array.from({ length: n + (b.corrido ? 1 : 0) }, (_, k) => ini + k * s); })();
        ts.forEach((t) => barra(f.id, b.d, [...(b.gancho0 ? [P(b.x0, t, z + pata)] : []), P(b.x0, t, z), P(b.x1, t, z), ...(b.gancho1 ? [P(b.x1, t, z + pata)] : [])]));
      });
    });

    // Acero de temperatura: perpendicular a las viguetas, en la losa superior de cada paño aligerado
    const temp = /Ø\s*([^@\s]+)\s*@\s*(\d*\.?\d+)/.exec(r?.temperatura?.texto ?? "");
    if (r && temp) {
      m.panos.forEach((p) => {
        const sec = seccion(p.seccion);
        if (sec.tipo !== "aligerada" || !rectangular(p.poligono)) return;
        const c = caja(p.poligono), enX = p.direccion === "X", z = zTop - sec.hf / 2;
        const [s0, s1, t0, t1] = enX ? [c.x0, c.x1, c.y0, c.y1] : [c.y0, c.y1, c.x0, c.x1];
        const sep = Number(temp[2]) || 0.25, n = Math.max(1, Math.floor((s1 - s0 - 0.1) / sep));
        for (let k = 0; k <= n; k++) {
          const s = (s0 + s1) / 2 - (n * sep) / 2 + k * sep;
          barra(p.id, temp[1], enX ? [[s, t0 + 0.03, z], [s, t1 - 0.03, z]] : [[t0 + 0.03, s, z], [t1 - 0.03, s, z]]);
        }
      });
    }

    // Vigas chatas y de borde: con el nivel diseñado, el acero de su diseño (corridas en las esquinas, bastones entre
    // ellas con su corte y estribos por zonas); sin diseñar, barras en las esquinas (mitad arriba, mitad abajo) y estribos
    m.detalles.filter((q) => q.tipo !== "vigueta").forEach((q) => {
      const L = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1, ux = (q.x2 - q.x1) / L, uy = (q.y2 - q.y1) / L;
      const P = (s: number, t: number, z: number): P3 => [q.x1 + ux * s - uy * t, q.y1 + uy * s + ux * t, z];
      const dz = r?.chatas?.find((c) => c.id === q.id)?.diseno;
      if (dz?.barras?.length) {
        const [ca, cb] = dz.caras, dbe = dbM(dz.cortante.estribo), r0 = REC_CHATA + dbe;
        dz.barras.forEach((b) => {
          const db = dbM(b.d), tMax = q.b / 2 - r0 - db / 2, n = Math.max(1, b.n);
          const z = b.cara === "sup" ? zTop - r0 - db / 2 : zTop - q.h + r0 + db / 2;
          // Corridas en las esquinas; bastones repartidos entre ellas
          const ts = b.corrido ? (n > 1 ? Array.from({ length: n }, (_, k) => -tMax + (2 * tMax * k) / (n - 1)) : [0])
            : Array.from({ length: n }, (_, k) => -tMax + (2 * tMax * (k + 1)) / (n + 1));
          const pata = Math.min(Math.max(0.10, 12 * db), q.h - 2 * r0) * (b.cara === "sup" ? -1 : 1);      // gancho de anclaje
          ts.forEach((t) => barra(q.id, b.d, [...(b.gancho0 ? [P(b.x0 - ca, t, z + pata)] : []), P(b.x0 - ca, t, z), P(b.x1 - ca, t, z),
            ...(b.gancho1 ? [P(b.x1 - ca, t, z + pata)] : [])]));
        });
        const te = q.b / 2 - REC_CHATA, z1 = zTop - REC_CHATA, z0 = zTop - q.h + REC_CHATA;
        posicionesEstribos(cb - ca, dz.cortante.n, dz.cortante.s_grupo, dz.cortante.s_resto)
          .forEach((s) => barra(q.id, dz.cortante.estribo, [P(s, -te, z0), P(s, te, z0), P(s, te, z1), P(s, -te, z1)], "estribo", true));
        return;
      }
      const a = aceroDetalle(q.acero);
      if (!a) return;
      const db = dbM(a.d), dbe = a.est ? dbM(a.est.d) : 0.006, r0 = 0.02 + dbe;
      const tMax = q.b / 2 - r0 - db / 2, porCara = Math.max(1, Math.round(a.n / 2));
      const ts = porCara > 1 ? Array.from({ length: porCara }, (_, k) => -tMax + (2 * tMax * k) / (porCara - 1)) : [0];
      [zTop - r0 - db / 2, zTop - q.h + r0 + db / 2].forEach((z) => ts.forEach((t) => barra(q.id, a.d, [P(0.03, t, z), P(L - 0.03, t, z)])));
      if (a.est) {
        const te = q.b / 2 - 0.02, z1 = zTop - 0.02, z0 = zTop - q.h + 0.02;
        for (let s = 0.05; s < L - 0.03; s += a.est.s) barra(q.id, a.est.d, [P(s, -te, z0), P(s, te, z0), P(s, te, z1), P(s, -te, z1)], "estribo", true);
      }
    });
  });
  return out;
}
