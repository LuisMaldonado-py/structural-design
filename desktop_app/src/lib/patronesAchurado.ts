// Achurados del plano con los patrones de AutoCAD (definiciones de acadiso.pat, las mismas que ezdxf escribe en el .dxf
// y que AutoCAD dibuja como HATCH nativo). La vista genera aquí las mismas líneas de cada patrón, recortadas a su
// contorno (regla par-impar, como el HATCH «Normal»), para que lo que se ve sea lo que sale.
// Cada familia: [ángulo°, origen, desplazamiento entre líneas (global), trazos (+ trazo, − espacio, 0 punto)].
import type { P2 } from "./piezasTransversales";

type Familia = [number, [number, number], [number, number], number[]];

/** Patrones que usa el plano (motor: los toma de ezdxf.tools.pattern; tests/test_achurados.py verifica que coincidan). */
export const PATRONES = {
  "ANSI31": [[45.0, [0.0, 0.0], [-2.2450640303, 2.2450640303], []]],
  "ANSI32": [[45.0, [0.0, 0.0], [-6.7351920908, 6.7351920908], []], [45.0, [4.490128053, 0.0], [-6.7351920908, 6.7351920908], []]],
  "ANSI33": [[45.0, [0.0, 0.0], [-4.4901280605, 4.4901280605], []], [45.0, [4.490128053, 0.0], [-4.4901280605, 4.4901280605], [3.175, -1.5875]]],
  "ANSI37": [[45.0, [0.0, 0.0], [-2.2450640303, 2.2450640303], []], [135.0, [0.0, 0.0], [-2.2450640303, -2.2450640303], []]],
  "EARTH": [[0.0, [0.0, 0.0], [6.35, 6.35], [6.35, -6.35]], [0.0, [0.0, 2.38125], [6.35, 6.35], [6.35, -6.35]], [0.0, [0.0, 4.7625], [6.35, 6.35], [6.35, -6.35]], [90.0, [0.79375, 5.55625], [-6.35, 6.35], [6.35, -6.35]], [90.0, [3.175, 5.55625], [-6.35, 6.35], [6.35, -6.35]], [90.0, [5.55625, 5.55625], [-6.35, 6.35], [6.35, -6.35]]],
  "AR-CONC": [[50.0, [0.0, 0.0], [182.184668996, -15.9390855389], [19.05, -209.55]], [355.0, [0.0, 0.0], [-35.243421425, 191.056845239], [15.24, -167.64058417]], [100.4514447, [15.182007, -1.3282535], [146.9412470904, 175.1177519122], [16.1900088, -178.0902446]], [46.1842, [0.0, 50.8], [271.0790408921, -42.0423279327], [28.575, -314.325]], [96.63555761, [22.5899, 47.2965], [237.4041340515, 247.4261245977], [24.28502314, -267.13560816]], [351.18415117, [0.0, 50.8], [237.404134065, 247.4261245855], [22.85996707, -251.45973192]], [21.0, [25.4, 38.1], [151.6143912691, -102.2651981871], [19.05, -209.55]], [326.0, [25.4, 38.1], [61.8020283476, 184.1879661223], [15.24, -167.64]], [71.451445, [38.0345326, 29.5779001], [213.4164192787, 81.9227688859], [16.1900088, -178.0899376]], [37.5, [0.0, 0.0], [3.0886032506, 84.5550388732], [0.0, -165.608, 0.0, -170.18, 0.0, -168.275]], [7.5, [0.0, 0.0], [66.8196625103, 100.1805748181], [0.0, -97.028, 0.0, -161.798, 0.0, -64.135]], [-32.5, [-56.642, 0.0], [135.5905951669, -5.7287439927], [0.0, -63.5, 0.0, -198.12, 0.0, -262.89]], [-42.5, [-82.042, 0.0], [148.129181386, 25.4264910333], [0.0, -82.55, 0.0, -131.572, 0.0, -186.69]]],
  "GRAVEL": [[228.0127875, [18.288, 25.4], [-203.200000016, -228.5999999858], [3.4172144, -338.3048363956]], [184.969741, [16.002, 22.86], [304.7999998794, 25.400001447], [5.8640472, -580.5404889352]], [132.5104471, [10.16, 22.352], [254.0000001073, -279.3999999025], [4.1348152, -409.347227941]], [267.273689, [0.254, 16.002], [25.4000000532, 507.9999999973], [5.3400452, -528.6643742574]], [292.83365418, [0.0, 10.668], [-127.0000000106, 304.7999999956], [5.236337, -518.3980774534]], [357.273689, [2.032, 5.842], [-507.9999999973, 25.4000000532], [5.3400452, -528.6643742574]], [37.69424047, [7.366, 5.588], [-330.1999999854, -254.000000019], [7.0619366, -699.1311531425]], [72.25532837, [12.954, 9.906], [177.8000000478, 558.7999999848], [6.6671952, -660.0525660191]], [121.42956562, [14.986, 16.256], [-203.2000000288, 330.1999999823], [5.35813, -530.4554569871]], [175.2363583, [12.192, 20.828], [279.399999996, -25.4000000439], [6.1171328, -299.7393695]], [222.3974378, [6.096, 21.336], [-304.7999999902, -279.4000000106], [7.9107792, -783.1677251218]], [138.81407483, [25.4, 15.748], [-177.7999999893, 152.4000000124], [2.7000454, -267.3056582434]], [171.4692344, [23.368, 17.526], [330.2000000089, -50.7999999424], [5.1368198, -508.5463899704]], [225.0, [18.288, 18.288], [-0.0, -25.4], [3.5920934, -32.3289310843]], [203.19859051, [16.51, 21.336], [127.0000000035, 50.7999999911], [1.9344132, -191.5062236889]], [291.80140949, [14.732, 20.574], [-25.4000000053, 76.1999999982], [2.7356562, -134.0475299]], [30.96375653, [15.748, 18.034], [76.2000000019, 50.7999999972], [4.4431966, -143.6629815291]], [161.56505118, [19.558, 20.32], [50.8000000013, -25.3999999973], [3.2128714, -77.1089811683]], [16.389540334, [0.0, 20.574], [254.0, 76.2], [4.50088, -445.5882667254]], [70.34617594, [4.318, 21.844], [-101.6000000093, -279.3999999967], [3.7759894, -373.822156782]], [293.19859051, [19.558, 25.4], [-50.7999999911, 127.0000000036], [3.868801, -189.5718358889]], [343.61045967, [21.082, 21.844], [-254.0000000053, 76.1999999822], [4.50088, -445.5882667254]], [339.44395478, [0.0, 4.826], [-127.0, 50.8], [4.340352, -212.6773431311]], [294.7751406, [4.064, 3.302], [-127.0000001512, 279.3999999313], [3.6367212, -360.0359338072]], [66.80140949, [19.812, 0.0], [50.799999992, 127.0000000032], [3.868801, -189.5718358889]], [17.35402464, [21.336, 3.556], [-330.1999999934, -101.6000000213], [4.2578274, -421.523759802]], [69.44395478, [7.366, 0.0], [-50.8000000009, -126.9999999996], [2.170176, -214.8475191311]], [101.309932474, [18.288, 0.0], [-25.4, 101.6], [1.295146, -128.2199496453]], [165.963756532, [18.034, 1.27], [76.2, -25.4], [5.236337, -99.4905458907]], [186.00900596, [12.954, 2.54], [253.9999999987, 25.4000000133], [4.85267, -480.4136486334]], [303.69006753, [15.748, 15.748], [-25.4000000035, 50.7999999982], [3.6632388, -87.9177635968]], [353.15722659, [17.78, 12.7], [431.8000000027, -50.7999999774], [6.3955676, -633.1600906503]], [60.9453959, [24.13, 11.938], [-101.6000000028, -177.7999999984], [2.6150824, -258.8939231811]], [90.0, [25.4, 14.224], [-25.4, 25.4], [1.524, -23.876]], [120.25643716, [12.446, 3.302], [101.5999999876, -177.8000000071], [3.5286696, -349.339407732]], [48.0127875, [10.668, 6.35], [203.2000000168, 228.5999999851], [6.8344288, -334.8876219957]], [0.0, [15.24, 11.43], [25.4, 25.4], [6.604, -18.796]], [325.3048465, [21.844, 11.43], [254.0000000962, -177.7999998625], [4.0160956, -397.5931672414]], [254.0546041, [25.146, 9.144], [-25.3999999982, -101.6000000004], [3.6982908, -181.2165003877]], [207.64597536, [24.13, 5.588], [-482.6000000177, -253.9999999663], [6.021451, -596.1246442294]], [175.42607874, [18.796, 2.794], [-330.2, 25.4], [6.3702946, -630.6584645624]]],
  "AR-SAND": [[37.5, [0.0, 0.0], [-1.600031296, 48.9413237329], [0.0, -38.608, 0.0, -43.18, 0.0, -41.275]], [7.5, [0.0, 0.0], [44.9523283138, 71.6825100568], [0.0, -20.828, 0.0, -34.798, 0.0, -13.335]], [-32.5, [-31.242, 0.0], [79.0992370241, 0.1437184679], [0.0, -12.7, 0.0, -45.72, 0.0, -59.69]], [-42.5, [-31.242, 0.0], [76.3556452472, 22.2929323257], [0.0, -6.35, 0.0, -29.972, 0.0, -34.29]]],
  "AR-PARQ1": [[90.0, [0.0, 0.0], [-304.8, 304.8], [304.8, -304.8]], [90.0, [50.8, 0.0], [-304.8, 304.8], [304.8, -304.8]], [90.0, [101.6, 0.0], [-304.8, 304.8], [304.8, -304.8]], [90.0, [152.4, 0.0], [-304.8, 304.8], [304.8, -304.8]], [90.0, [203.2, 0.0], [-304.8, 304.8], [304.8, -304.8]], [90.0, [254.0, 0.0], [-304.8, 304.8], [304.8, -304.8]], [90.0, [304.8, 0.0], [-304.8, 304.8], [304.8, -304.8]], [0.0, [0.0, 304.8], [304.8, -304.8], [304.8, -304.8]], [0.0, [0.0, 355.6], [304.8, -304.8], [304.8, -304.8]], [0.0, [0.0, 406.4], [304.8, -304.8], [304.8, -304.8]], [0.0, [0.0, 457.2], [304.8, -304.8], [304.8, -304.8]], [0.0, [0.0, 508.0], [304.8, -304.8], [304.8, -304.8]], [0.0, [0.0, 558.8], [304.8, -304.8], [304.8, -304.8]], [0.0, [0.0, 609.6], [304.8, -304.8], [304.8, -304.8]]],
  "AR-B816": [[0.0, [0.0, 0.0], [0.0, 203.2], []], [90.0, [0.0, 0.0], [-203.2, 203.2], [203.2, -203.2]]],
} satisfies Record<string, Familia[]>;
export type NombrePatron = keyof typeof PATRONES;

/** Qué se achura: terreno natural, solado, relleno compactado, falso piso, afirmado; concreto cortado; y, en albañilería,
 *  ladrillo en elevación, ladrillo cortado (cortes y huella del muro en planta), sobrecimiento y piedra del cimiento corrido. */
export type TipoAchurado = "terreno" | "solado" | "relleno" | "falsoPiso" | "afirmado" | "concreto" | "ladrillo" | "ladrilloCortado" | "sobrecimiento" | "piedra" | "piedraPlanta"
  | "vigaCortada" | "losaMaciza" | "ensanche" | "losaCortada" | "tecnopor" | "columnaPlanta";
/** Capa del achurado: la del concreto cortado («achurado»), la de terreno y rellenos («terreno»), la del ladrillo
 *  («albanileria») o la de columnas y placas en planta («achurado_planta», en su amarillo). */
export type CapaAchurado = "achurado" | "terreno" | "albanileria" | "achurado_planta";

/** Patrón, escala a 1:25 (m por unidad del patrón) y capa de cada tipo. */
export const ACHURADOS: Record<TipoAchurado, { patron: NombrePatron; escala: number; angulo: number; capa: CapaAchurado }> = {
  terreno: { patron: "AR-PARQ1", escala: 0.00035, angulo: 0, capa: "terreno" },     // suelo natural: parquet, como los planos de detalle
  solado: { patron: "ANSI31", escala: 0.012, angulo: 0, capa: "achurado" },
  relleno: { patron: "ANSI37", escala: 0.012, angulo: 0, capa: "terreno" },
  falsoPiso: { patron: "AR-CONC", escala: 0.0012, angulo: 0, capa: "terreno" },
  afirmado: { patron: "GRAVEL", escala: 0.005, angulo: 0, capa: "terreno" },
  concreto: { patron: "ANSI31", escala: 0.016, angulo: 0, capa: "achurado" },
  ladrillo: { patron: "AR-B816", escala: 0.0006, angulo: 0, capa: "terreno" },
  ladrilloCortado: { patron: "ANSI31", escala: 0.010, angulo: 0, capa: "albanileria" },   // rayado naranja, como los cortes de cimentación
  sobrecimiento: { patron: "AR-CONC", escala: 0.0012, angulo: 0, capa: "terreno" },    // concreto simple
  piedra: { patron: "GRAVEL", escala: 0.02, angulo: 0, capa: "terreno" },
  piedraPlanta: { patron: "GRAVEL", escala: 0.0065, angulo: 0, capa: "terreno" },  // cimiento corrido en planta: piedra menuda
  vigaCortada: { patron: "ANSI31", escala: 0.025, angulo: 0, capa: "achurado" },   // vigas que cruzan (achurado_cerrado)
  losaMaciza: { patron: "ANSI31", escala: 0.036, angulo: 0, capa: "achurado" },    // paños macizos en planta: rayado abierto
  ensanche: { patron: "AR-SAND", escala: 0.0009, angulo: 0, capa: "achurado" },    // ensanche de viguetas: punteado
  losaCortada: { patron: "ANSI37", escala: 0.020, angulo: 0, capa: "achurado" },   // losa que recibe una escalera, en corte: cuadriculado
  tecnopor: { patron: "AR-SAND", escala: 0.0022, angulo: 0, capa: "achurado" },     // poliestireno expandido bajo la viga de cimentación: punteado
  columnaPlanta: { patron: "ANSI31", escala: 0.016, angulo: 0, capa: "achurado_planta" },  // columnas y placas en planta: concreto cortado
};

/** Achurados de la losa maciza en planta: cada malla (peralte, superior e inferior) lleva el suyo, de la más liviana a la
 *  más pesada, y la leyenda del plano dice cuál es cuál; así el plano solo dibuja el acero que complementa la malla. A 1:25. */
export const ACHURADOS_MALLA: { patron: NombrePatron; escala: number; angulo: number }[] = [
  { patron: "ANSI31", escala: 0.036, angulo: 90 },    // \\\\ abierto
  { patron: "ANSI31", escala: 0.036, angulo: 0 },     // //// abierto
  { patron: "ANSI31", escala: 0.022, angulo: 90 },    // \\\\ cerrado
  { patron: "ANSI31", escala: 0.022, angulo: 0 },     // //// cerrado
  { patron: "ANSI37", escala: 0.050, angulo: 0 },     // cuadriculado
  { patron: "ANSI32", escala: 0.020, angulo: 90 },    // \\\\ de a dos
  { patron: "ANSI32", escala: 0.020, angulo: 0 },     // //// de a dos
  { patron: "ANSI33", escala: 0.024, angulo: 90 },    // \\\\ llena y a trazos
  { patron: "ANSI33", escala: 0.024, angulo: 0 },     // //// llena y a trazos
  { patron: "ANSI37", escala: 0.030, angulo: 0 },     // cuadriculado cerrado
];

/** Achurado de la malla `k` (orden de ACHURADOS_MALLA; pasada la última, de nuevo la primera) a `escalaPlano`. */
export function achuradoMalla(k: number, contornos: P2[][], escalaPlano = 1): AchuradoPlano {
  const m = ACHURADOS_MALLA[k % ACHURADOS_MALLA.length];
  return { tipo: "losaMaciza", contornos, patron: m.patron, escala: m.escala * escalaPlano, angulo: m.angulo, capa: "achurado" };
}

/** Achurado de una zona del plano: uno o más contornos cerrados (los interiores son huecos, par-impar). */
export interface AchuradoPlano { tipo: TipoAchurado; contornos: P2[][]; patron: NombrePatron; escala: number; angulo: number; capa: CapaAchurado }

/** El achurado de un tipo en un plano a `escalaPlano` (1 = 1:25, 2 = 1:50). */
export function achurado(tipo: TipoAchurado, contornos: P2[][], escalaPlano = 1): AchuradoPlano {
  const a = ACHURADOS[tipo];
  return { tipo, contornos, patron: a.patron, escala: a.escala * escalaPlano, angulo: a.angulo, capa: a.capa };
}

/** Parámetros t (a lo largo de la recta p + t·u) donde la recta cruza los contornos, ordenados. */
function cruces(p: P2, u: P2, contornos: P2[][]): number[] {
  const ts: number[] = [];
  for (const c of contornos) {
    for (let i = 0; i < c.length; i++) {
      const a = c[i], b = c[(i + 1) % c.length];
      const ex = b[0] - a[0], ey = b[1] - a[1], den = u[0] * ey - u[1] * ex;
      if (Math.abs(den) < 1e-12) continue;
      const wx = a[0] - p[0], wy = a[1] - p[1];
      const t = (wx * ey - wy * ex) / den, s = (wx * u[1] - wy * u[0]) / den;
      if (s >= 0 && s < 1) ts.push(t);                   // [a, b): un vértice cuenta una sola vez
    }
  }
  return ts.sort((x, y) => x - y);
}

/** Segmentos del achurado (m): [x1, y1, x2, y2] por trazo; un punto del patrón es un segmento de largo 0. */
export function segmentosAchurado(a: AchuradoPlano): number[] {
  const pts = a.contornos.flat();
  if (pts.length < 3) return [];
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  const esquinas: P2[] = [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.min(...ys)], [Math.min(...xs), Math.max(...ys)], [Math.max(...xs), Math.max(...ys)]];
  const out: number[] = [];
  const rot = (a.angulo * Math.PI) / 180, cr = Math.cos(rot), sr = Math.sin(rot), k = a.escala;
  const giro = (v: [number, number]): P2 => [k * (v[0] * cr - v[1] * sr), k * (v[0] * sr + v[1] * cr)];
  for (const [ang, base, desp, trazos] of PATRONES[a.patron] as Familia[]) {
    const th = ((ang + a.angulo) * Math.PI) / 180, u: P2 = [Math.cos(th), Math.sin(th)], n: P2 = [-u[1], u[0]];
    const B = giro(base), O = giro(desp), paso = O[0] * n[0] + O[1] * n[1];
    if (Math.abs(paso) < 1e-9) continue;
    const ds = trazos.map((d) => Math.abs(d) * k), periodo = ds.reduce((s, d) => s + d, 0);
    const proy = esquinas.map((c) => ((c[0] - B[0]) * n[0] + (c[1] - B[1]) * n[1]) / paso);
    const i0 = Math.floor(Math.min(...proy)), i1 = Math.ceil(Math.max(...proy));
    if (i1 - i0 > 4000) continue;                        // escala absurda: no se dibuja
    for (let i = i0; i <= i1; i++) {
      const p: P2 = [B[0] + i * O[0], B[1] + i * O[1]];
      const ts = cruces(p, u, a.contornos);
      for (let j = 0; j + 1 < ts.length; j += 2) {
        const ta = ts[j], tb = ts[j + 1];
        const pt = (t: number) => [p[0] + t * u[0], p[1] + t * u[1]];
        if (!trazos.length || periodo <= 0) { out.push(...pt(ta), ...pt(tb)); continue; }
        // Trazos del patrón: empiezan en el origen de la línea (p) y se repiten cada «periodo»
        for (let t0 = Math.floor(ta / periodo) * periodo; t0 < tb; t0 += periodo) {
          let t = t0;
          trazos.forEach((d, q) => {
            const L = ds[q];
            if (d > 0) { const s0 = Math.max(t, ta), s1 = Math.min(t + L, tb); if (s1 > s0) out.push(...pt(s0), ...pt(s1)); }
            else if (d === 0 && t >= ta && t <= tb) out.push(...pt(t), ...pt(t));
            t += L;
          });
        }
      }
    }
  }
  return out;
}

/** Relleno lleno (SOLID: puntas de flecha, puntos y marcas de los detalles típicos): su trayecto es el contorno. */
export const esLleno = (a: AchuradoPlano): boolean => (a.patron as string) === "SOLID";

const cache = new WeakMap<AchuradoPlano, string>();
/** Trayecto SVG del achurado en metros (una sola vez por achurado). */
export function trayectoAchurado(a: AchuradoPlano): string {
  let d = cache.get(a);
  if (d === undefined && esLleno(a)) {
    d = a.contornos.map((c) => `M${c.map((q) => q.join(" ")).join("L")}Z`).join("");
    cache.set(a, d);
  }
  if (d === undefined) {
    const s = segmentosAchurado(a), partes: string[] = [];
    const f = (v: number) => v.toFixed(4);
    for (let i = 0; i < s.length; i += 4) partes.push(`M${f(s[i])} ${f(s[i + 1])}L${f(s[i + 2])} ${f(s[i + 3])}`);
    d = partes.join("");
    cache.set(a, d);
  }
  return d;
}
