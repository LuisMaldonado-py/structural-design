// Planos de albañilería confinada (NTE E.070), primitiva por primitiva (las de lib/planoMuro.ts) y a 1:25: lo que muestra la
// vista del muro y lo que se dibuja en AutoCAD (motor: cad/autocad_cimentacion_engine.py, tipo «albanileria»).
//
// - Elevación de un muro en su entrepiso: paños de ladrillo con su aparejo y su dentado contra las columnas, columnas de
//   confinamiento y viga solera con su nombre y sección, refuerzo horizontal con sus ganchos dentro de las columnas y, en
//   el primer piso, sobrecimiento, cimiento corrido, falso piso y terreno con el NPT y el NFC. A la derecha, las secciones
//   de sus columnas y de su solera.
// - Corte del cimiento corrido y su sobrecimiento, uno por tipo distinto (ancho, alto, espesor del muro).
// - Cuadros de columnas de confinamiento y de vigas soleras: una celda por tipo, como los cuadros de columnetas y de vigas
//   de Luis (la sección con el muro que confina, cortado, y su acero y estribos debajo; el nombre en la fila de abajo).
// En metros; x a lo largo del muro desde la cara exterior de su primera columna, y desde el piso del entrepiso (NPT).
// Todo acomodo de textos usa su ancho real en AutoCAD (lib/fuenteRomans.ts): lo que no choca aquí no choca allá.
import { formatoCota, seccionTxt } from "./geometria";
import { apilarGrupos, cabeTexto, cajaDe, enFilas, lienzo, llamada, nivel, rect, roturaVertical, trasladar, type CajaPlano, type Lienzo } from "./lienzoPlano";
import { diametroCm } from "./piezasMuro";
import { JUNTA_LINDERO, ladoLindero } from "./cimientoAlb";
import { DENTADO, moduloLadrillo, seccionAlb } from "./albanileria3d";
import type { P2 } from "./piezasTransversales";
import { H_ACERO, H_TITULO, R_BARRA_MIN, type PlanoMuro } from "./planoMuro";
import { rotuloEstribosPlano } from "./planoVigaElevacion";
import type { ColumnaAlb, ConfiguracionAlbanileria, MuroAlb, ResultadoAlbanileria } from "../types/albanileriaDTO";
import { anchoRomans } from "./fuenteRomans";
import { textoRotuloEstribos } from "./rotuloArmado";
import { rotuloEstribosColumna, textoDistribucion } from "./planoColumna";
import type { ResumenColumna } from "../types/columnaDTO";

export const JUNTA = 0.012;                      // m, junta de mortero en el corte
const ANCLAJE_HORIZONTAL = 0.125, GANCHO_HORIZONTAL = 0.10;   // m, el refuerzo horizontal dentro de la columna (8.6.1c)
const BANDA = 0.30, BANDA_FONDO = 0.15;          // m, terreno a los lados y debajo del cimiento (como el pórtico)
const VUELO_PISO = 0.60;                         // m, falso piso a cada lado del muro
// Piso sobre el terreno, como los cortes de cimiento de Luis: contrapiso (e=.05) sobre falso piso (e=.10)
export const CONTRAPISO = 0.05, FALSO_PISO = 0.15;
const ANCHO_HOJA = 20;                           // m, ancho de una fila de dibujos en la hoja (a 1:25, unos 80 cm de papel)
// Cuadros: las medidas de motor/cad/cuadro.py. La columna del f'c, del ancho de «RESISTENCIA» con su margen: va a la
// altura del texto (los planos no tienen otra)
const ALTO_NIVEL = 0.35, PAD = 0.25, MARGEN_FC = 0.08;
const INTERLINEA = 0.085;                        // entre el acero y los estribos (lib/planoColumna.ts)
const ROTULOS_BAJO_SECCION = 0.20;               // de lo más bajo de la sección (su cota) a la línea del acero
const MURO_SECCION = 0.12;                       // m de muro cortado bajo la sección
const GAP_LLAMADAS = 0.08;                       // m entre dos llamadas apiladas

const diametro = (d: string): number => (d === '1/4"' ? 0.635 : diametroCm(d));   // cm
const SUFIJO = ["", "ER", "DO", "ER", "TO", "TO", "TO", "MO", "VO", "NO", "MO"];
/** «1ER. PISO», como las filas de los cuadros (motor: cuadro.ordinal). */
export const pisoOrdinal = (n: number): string => (n >= 1 && n <= 10 ? `${n}${SUFIJO[n]}. PISO` : `PISO ${n}`);
const seccionTexto = (a: number, b: number): string => `(${seccionTxt(Math.min(a, b) / 100, Math.max(a, b) / 100)})`;
const esMuro = (m: MuroAlb): boolean => m.material === "albanileria";

/** Distribución de estribos de E.070 con la notación del plano, por la misma regla que columnas (textoDistribucion):
 *  «Ø6mm: 1@.05, 4@.10, rto@.25 c/ext.» (motor) → «Ø6mm:1@.05,4@.10,rto@.25 c/ext.». */
export function distribucionEstribos(t: string): string {
  const [d, dist] = textoDistribucion(t.replace(/\s*c\/ext\.\s*$/i, ""));   // textoDistribucion le pone su «c/ext.»
  return d ? `${d}:${dist}` : t.trim();
}
/** Juego de estribos de una columna de concreto armado, de su diseño P-M (resumen del módulo de columnas). */
export type JuegoEstribos = Pick<ResumenColumna, "n_estribos" | "n_grapas">;
/** Rótulo de estribos de una columna de confinamiento o solera, como en el plano: «1□Ø6mm:1@.05,4@.10,rto@.25 c/ext.».
 *  Con `juego` (columna de concreto armado con diseño P-M), los de ese diseño como en columnas: «3□+1◁Ø3/8":1@.05,
 *  7@.075,rto@.125 c/ext.»; sin el número de estribos, solo la distribución. */
export const rotuloEstribosAlb = (t: string, juego?: JuegoEstribos | null): string =>
  (juego ? rotuloEstribosColumna({ estribos: t, ...juego }) : textoRotuloEstribos(1, 0, distribucionEstribos(t)));
/** Armado con la notación del plano: «4Ø3/8" + 2Ø8mm». */
export const textoArmado = (t: string): string => t.replace(/\s*\+\s*/g, " + ");

// Cada dibujo se arma una sola vez por resultado: la vista y la memoria lo piden en cada render
const hechos = new WeakMap<ResultadoAlbanileria, Map<string, unknown>>();
function unaVez<T>(res: ResultadoAlbanileria, clave: string, f: () => T): T {
  let m = hechos.get(res);
  if (!m) hechos.set(res, (m = new Map()));
  if (!m.has(clave)) m.set(clave, f());
  return m.get(clave) as T;
}

// ------------------------------------------------------------------------------------------------------- paño de ladrillo
/** Tramos de [a, b], sobre la recta de coordenada `fijo`, que quedan fuera de las ventanas (cajas de los rótulos). */
function tramosLibres(a: number, b: number, fijo: number, horizontal: boolean, ventanas: CajaPlano[]): [number, number][] {
  let libres: [number, number][] = [[a, b]];
  ventanas.forEach(([wx0, wy0, wx1, wy1]) => {
    const [f0, f1, v0, v1] = horizontal ? [wy0, wy1, wx0, wx1] : [wx0, wx1, wy0, wy1];
    if (fijo <= f0 + 1e-9 || fijo >= f1 - 1e-9) return;
    libres = libres.flatMap(([p, q]): [number, number][] => (v1 <= p || v0 >= q ? [[p, q]] : [[p, Math.min(q, v0)], [Math.max(p, v1), q]]))
      .filter(([p, q]) => q - p > 1e-6);
  });
  return libres;
}

export interface OpcionesPano {
  /** Dentado contra la columna de cada lado (por defecto, en los dos). */
  izq?: boolean; der?: boolean;
  /** Cajas donde no se dibujan juntas: detrás de los rótulos. */
  ventanas?: CajaPlano[];
  /** Hiladas (1 = sobre la primera) cuya junta horizontal no se dibuja: la ocupa una barra del refuerzo horizontal. */
  sinJunta?: Set<number>;
}

/** Paño de ladrillo en elevación de x0 a x1 y de y0 a y1 (m), con su aparejo (soga si t < 0.20 m; cabeza si no) y el
 *  dentado de 5 cm contra las columnas. Sirve a la elevación del muro y a cualquier otra que lo muestre (pórticos). */
export function dibujarPano(L: Lienzo, x0: number, x1: number, y0: number, y1: number, t: number,
                            cfg: Pick<ConfiguracionAlbanileria, "hilada">, o: OpcionesPano = {}): void {
  const { izq = true, der = true, ventanas = [], sinJunta } = o;
  const h = cfg.hilada, n = Math.max(1, Math.ceil((y1 - y0) / h - 1e-6)), modulo = moduloLadrillo(t);
  const yk = (k: number) => Math.min(y0 + k * h, y1);
  const xi = (k: number) => x0 + (izq && k % 2 ? DENTADO : 0), xd = (k: number) => x1 - (der && k % 2 ? DENTADO : 0);
  // Bordes: una polilínea escalonada por lado (recta si no hay dentado)
  const lado = (x: (k: number) => number): P2[] => {
    const pts: P2[] = [[x(0), y0]];
    for (let k = 0; k < n; k++) {
      if (k && Math.abs(x(k) - x(k - 1)) > 1e-9) pts.push([x(k), yk(k)]);
      pts.push([x(k), yk(k + 1)]);
    }
    return pts.filter((p, i) => !i || i === pts.length - 1 || Math.abs(p[0] - pts[i - 1][0]) > 1e-9 || Math.abs(p[0] - pts[i + 1][0]) > 1e-9);
  };
  const bi = lado(xi), bd = lado(xd);
  L.rellenar("albanileria", [[...bi, ...[...bd].reverse()]], "ladrillo");   // vista app: el paño en naranja suave
  L.linea("albanileria", "limite", bi);
  L.linea("albanileria", "limite", bd);
  for (let k = 0; k < n; k++) {
    const ya = yk(k), yb = yk(k + 1);
    // Junta horizontal bajo la hilada (la primera asienta en el sobrecimiento o la losa: no se repite)
    if (k && !sinJunta?.has(k)) tramosLibres(Math.max(xi(k - 1), xi(k)), Math.min(xd(k - 1), xd(k)), ya, true, ventanas)
      .forEach(([a, b]) => L.linea("albanileria", "guia", [[a, ya], [b, ya]]));
    if (yb - ya < 0.02) continue;
    // Juntas verticales, a media unidad de las de la hilada de abajo
    for (let x = x0 + (k % 2 ? modulo / 2 : modulo); x < xd(k) - 0.04; x += modulo) {
      if (x > xi(k) + 0.04) tramosLibres(ya, yb, x, false, ventanas).forEach(([a, b]) => L.linea("albanileria", "guia", [[x, a], [x, b]]));
    }
  }
}

/** Caja de un bloque de líneas de texto centrado en (xc, yc), con su holgura: ahí no se dibujan juntas. */
function ventanaTexto(L: Lienzo, lineas: string[], xc: number, yc: number, interlinea: number): CajaPlano {
  const e = L.p.escala ?? 1;
  const w = Math.max(...lineas.map((t) => anchoRomans(t, L.HT))) / 2 + 0.04 * e, h = (lineas.length * interlinea) / 2 + 0.01 * e;
  return [xc - w, yc - h, xc + w, yc + h];
}

/** Bloque de líneas de texto centrado en (xc, yc). */
function bloqueTexto(L: Lienzo, lineas: string[], xc: number, yc: number, interlinea: number): void {
  lineas.forEach((t, i) => L.texto("rotulos", t, [xc, yc + ((lineas.length - 1) / 2 - i) * interlinea]));
}

// ------------------------------------------------------------------------------------------------------- secciones
interface SeccionCuadro {
  nombre: string;
  /** Lados de la sección como se dibuja (cm): horizontal (a través del muro) y vertical (a lo largo, o el alto de la solera). */
  ancho: number; alto: number;
  barras: [number, string][]; armado: string;
  /** Diámetro del estribo y su distribución como la da el motor («Ø6mm: 1@.05, 4@.10, rto@.25 c/ext.»). */
  estribo: string; estribos: string;
  /** Espesor del muro que confina (m): va debajo, cortado. */
  muro: number;
}

const barrasDe = (texto: string): [number, string][] =>
  texto.split("+").map((g) => /^\s*(\d+)Ø(.+?)\s*$/.exec(g)).filter((m): m is RegExpExecArray => !!m).map((m) => [Number(m[1]), m[2]]);
const estriboDe = (texto: string): string => /^Ø([^:]+):/.exec(texto)?.[1].trim() ?? "6mm";

/** Rotura (zigzag) horizontal de un muro cortado, de x0 a x1 en y: asoma 5 cm a cada lado. */
export function roturaMuro(L: Lienzo, x0: number, x1: number, y: number): void {
  const m = (x0 + x1) / 2, d = Math.min(0.04, (x1 - x0) / 2);
  L.linea("albanileria", "simbolo", [[x0 - 0.05, y], [m - d, y], [m - d / 2, y + d], [m + d / 2, y - d], [m + d, y], [x1 + 0.05, y]]);
}

/** Copia en L un plano armado aparte, desplazado (dx, dy). */
function pegar(L: Lienzo, p: PlanoMuro, dx: number, dy: number): void {
  const q = trasladar(p, dx, dy);
  L.p.trazos.push(...q.trazos);
  L.p.barras.push(...q.barras);
  L.p.textos.push(...q.textos);
  L.p.cotas.push(...q.cotas);
  L.p.achurados!.push(...(q.achurados ?? []));
  (L.p.rellenos ??= []).push(...(q.rellenos ?? []));
}

/** Sección de una columna de confinamiento (en planta, a lo largo del muro hacia abajo) o de una solera, con el borde
 *  superior del concreto en y = 0 y centrada en x = 0: concreto, estribo con sus ganchos, barras y, debajo, el muro que
 *  confina, cortado con su rayado y su rotura (como los cuadros de Luis); el ancho acotado bajo el muro y el alto a la
 *  derecha. Sin rótulos: en el cuadro van en línea (rotulosSeccion). */
function seccionPlano(s: SeccionCuadro, rec: number, escala = 1): PlanoMuro {
  const L = lienzo(s.nombre, escala), a = s.ancho / 200, B = s.alto / 100;
  const P = (x: number, y: number): P2 => [x / 100, -B / 2 + y / 100];           // de cm de la sección (al centro) al plano
  L.linea("concreto", "contorno", rect(-a, -B, a, 0), { cerrado: true });
  // Barras y estribo: la misma disposición que el armado 3D (lib/albanileria3d.ts: seccionAlb)
  const sec = seccionAlb(s.ancho, s.alto, s.barras, s.estribo, rec);
  L.linea("acero", "estribo", sec.estribo.puntos.map(([x, y]) => P(x, y)), { grosor: diametro(s.estribo) / 100 });
  sec.barras.forEach((b) => L.barra(P(b.x, b.y), Math.max(R_BARRA_MIN, diametro(b.d) / 200)));
  const t = Math.min(s.muro, 2 * a) / 2, yR = -B - MURO_SECCION;
  if (t > 0.01) {
    [-t, t].forEach((x) => L.linea("albanileria", "limite", [[x, -B], [x, yR]]));
    L.achurar("ladrilloCortado", [rect(-t, yR, t, -B)]);
    roturaMuro(L, -t, t, yR);
  }
  L.cota(false, -a, a, (t > 0.01 ? yR - 0.04 : -B) - L.SEP, -B);
  L.cota(true, -B, 0, a + L.SEP, a);
  return L.cerrar(0);
}

/** Extremos (x) del rótulo de estribos dibujado en x = 0: se mide lo que dibuja rotuloEstribosPlano, sea cual sea su forma. */
function extremosEstribos(texto: string, escala = 1): [number, number] {
  const T = lienzo("", escala);
  rotuloEstribosPlano(T, 0, 0, texto);
  const c = cajaDe(T.p);
  return [c[0], c[2]];
}
const anchoRotulos = (s: SeccionCuadro, escala = 1): number => {
  const [a, b] = extremosEstribos(distribucionEstribos(s.estribos), escala);
  return Math.max(anchoRomans(textoArmado(s.armado), H_ACERO * escala), b - a);
};

/** Acero y estribos de una sección, centrados en xc: el acero con su línea media en y y los estribos debajo. */
function rotulosSeccion(L: Lienzo, s: SeccionCuadro, xc: number, y: number): void {
  const e = L.p.escala ?? 1;
  L.texto("rotulos", textoArmado(s.armado), [xc, y], "centro", "acero");
  const estribos = distribucionEstribos(s.estribos), [a, b] = extremosEstribos(estribos, e);
  rotuloEstribosPlano(L, xc - (a + b) / 2, y - INTERLINEA * e - L.HA / 2, estribos);
}

/** Cuadro de una fila, como los de columnetas y vigas de Luis y motor/cad/cuadro.py: una celda por tipo con su sección
 *  arriba (todas con el borde superior en línea) y su acero y estribos en línea debajo; el nombre en la fila de abajo, el
 *  f'c vertical a la izquierda y «RESISTENCIA» bajo él. Las celdas, del ancho de la más ancha: nada cruza un borde. */
function cuadro(nombre: string, titulo: string, fc: number, secciones: SeccionCuadro[], rec: number): PlanoMuro | null {
  if (!secciones.length) return null;
  const L = lienzo(nombre, 1), HT = L.HT;
  const dibujos = secciones.map((s) => seccionPlano(s, rec)), cajas = dibujos.map((p) => cajaDe(p));
  const semi = Math.max(...secciones.map((s, i) => Math.max(-cajas[i][0], cajas[i][2], anchoRotulos(s) / 2, anchoRomans(s.nombre, H_TITULO) / 2)));
  const ancho = 2 * (semi + PAD);
  // Fila de datos: de lo más alto de las secciones al pie de los estribos, centrado; el f'c vertical también cabe
  const sobre = Math.max(...cajas.map((c) => c[3])), bajo = Math.min(...cajas.map((c) => c[1]));
  const contenido = sobre - bajo + ROTULOS_BAJO_SECCION + HT + INTERLINEA, fcTexto = `f'c = ${fc} kgf/cm²`;
  const alto = Math.max(contenido + 2 * PAD, anchoRomans(fcTexto, HT) + 2 * PAD);
  const ySec = -(alto - contenido) / 2 - sobre, yAcero = ySec + bajo - ROTULOS_BAJO_SECCION - HT / 2;
  const anchoFc = anchoRomans("RESISTENCIA", HT) + 2 * MARGEN_FC;
  const xd = anchoFc, x1 = xd + ancho * secciones.length, yNiv = -alto, y1 = yNiv - ALTO_NIVEL;
  const marco = (pts: P2[], cerrado = false) => L.linea("cuadro", "guia", pts, { cerrado });
  marco(rect(0, y1, x1, 0), true);
  marco([[0, yNiv], [x1, yNiv]]);
  secciones.forEach((_, j) => marco([[xd + j * ancho, 0], [xd + j * ancho, y1]]));
  L.texto("cuadro", "RESISTENCIA", [anchoFc / 2, yNiv - ALTO_NIVEL / 2]);
  L.texto("cuadro", fcTexto, [anchoFc / 2, yNiv / 2], "centro", "texto", 90);
  secciones.forEach((s, j) => {
    const xc = xd + (j + 0.5) * ancho;
    pegar(L, dibujos[j], xc, ySec);
    rotulosSeccion(L, s, xc, yAcero);
    L.texto("titulos", s.nombre, [xc, yNiv - ALTO_NIVEL / 2], "centro", "titulo");
  });
  L.p.textos.push({ capa: "titulos", texto: titulo, p: [0, y1 - 0.30], altura: "titulo", alinear: "izq", subrayado: true });
  L.texto("rotulos", "ESC.=1/25", [0, y1 - 0.44], "izq");
  return L.cerrar(0.3);
}

/** Espesor del muro más delgado (m) donde va un tipo de columna o de solera; si no hay, el de la pieza. */
function muroDeTipo(res: ResultadoAlbanileria, tipos: (m: MuroAlb) => string[], tipo: string, pieza: number): number {
  const ts = res.muros.filter((m) => esMuro(m) && tipos(m).includes(tipo)).map((m) => m.t);
  return ts.length ? Math.min(...ts) : pieza;
}

/** «CUADRO DE COLUMNAS DE CONFINAMIENTO»: una celda por tipo. */
export function cuadroColumnas(res: ResultadoAlbanileria): PlanoMuro | null {
  return unaVez(res, "cuadroColumnas", () => cuadro("Columnas de confinamiento", "CUADRO DE COLUMNAS DE CONFINAMIENTO", res.config.fc,
    res.tipos_columna.map((t) => ({ nombre: t.tipo, ancho: t.b, alto: t.D, barras: barrasDe(t.armado), armado: t.armado, estribo: estriboDe(t.estribos),
      estribos: t.estribos, muro: muroDeTipo(res, (m) => m.columnas.map((c) => c.tipo), t.tipo, t.b / 100) })),
    res.config.recubrimiento));
}

/** «CUADRO DE VIGAS SOLERAS»: una celda por tipo. */
export function cuadroSoleras(res: ResultadoAlbanileria): PlanoMuro | null {
  return unaVez(res, "cuadroSoleras", () => cuadro("Vigas soleras", "CUADRO DE VIGAS SOLERAS", res.config.fc,
    res.tipos_solera.map((t) => ({ nombre: t.tipo, ancho: t.b, alto: t.h, barras: barrasDe(t.armado), armado: t.armado, estribo: estriboDe(t.estribos),
      estribos: t.estribos, muro: muroDeTipo(res, (m) => [m.solera.tipo], t.tipo, t.b / 100) })),
    res.config.recubrimiento));
}

// ------------------------------------------------------------------------------------------------------- elevación
interface ColumnaElevacion { c: ColumnaAlb; x0: number; x1: number; nombre: string; seccion: SeccionCuadro }

/** Columnas del muro en su elevación, de izquierda a derecha, con la sección final de su tipo (el motor ya la da
 *  respecto de este muro: `D` a lo largo y `b` a través). Las extremas van con su cara exterior en el extremo del muro. */
function columnasElevacion(m: MuroAlb): ColumnaElevacion[] {
  return m.columnas.map((c) => {
    const fin = Math.max(m.L - c.D / 100, 0);
    const x0 = c.extrema ? (c.s < m.L / 2 ? 0 : fin) : Math.min(Math.max(c.s - c.D / 200, 0), fin);
    const nombre = `${c.tipo} ${seccionTexto(c.D, c.b)}`;
    return { c, x0, x1: x0 + c.D / 100, nombre,
      seccion: { nombre, ancho: c.b, alto: c.D, barras: c.armado.barras, armado: c.armado.texto, estribo: c.estribos.d, estribos: c.estribos.texto, muro: m.t } };
  }).sort((a, b) => a.x0 - b.x0);
}

/** Pie (y) de una llamada cuya primera línea tiene su línea media en y. */
const pieLlamada = (L: Lienzo, n: number, y: number): number => y - L.HT / 2 - (n > 1 ? 0.35 * L.HT + (n - 1) * 1.6 * L.HT : 0.25 * L.HT);

/** Caja de una llamada (lib: llamada) con su subrayado: ahí no se dibujan juntas. */
function cajaLlamada(L: Lienzo, x: number, y: number, lineas: string[], lado: "izq" | "der"): CajaPlano {
  const w = Math.max(...lineas.map((t) => anchoRomans(t, L.HT))), e = L.p.escala ?? 1;
  const [a, b] = lado === "der" ? [x - 0.03, x + w] : [x - w, x + 0.03];
  return [a - 0.03 * e, pieLlamada(L, lineas.length, y) - 0.02 * e, b + 0.03 * e, y + L.HT / 2 + 0.02 * e];
}

const seCruzan = (p: CajaPlano, q: CajaPlano): boolean => p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3];

/** `escala`: tamaño de textos, cotas y llamadas respecto del plano (1 en AutoCAD). La memoria lo agranda para que la
 *  letra se lea con el muro entero en la hoja: todo el acomodo se hace con ese tamaño y nada se encima; el armado y la
 *  geometría no cambian. */
function dibujarElevacion(res: ResultadoAlbanileria, m: MuroAlb, conSecciones: boolean, e = 1, memoria = false): PlanoMuro {
  const cfg = res.config, titulo = `${m.label} - ${pisoOrdinal(m.piso)}`;
  const L = lienzo(titulo, e), HT = L.HT, IL = 1.6 * HT;
  const cols = columnasElevacion(m), cim = m.cimiento, rh = m.refuerzo_horizontal;
  const hs = m.solera.h / 100, yT = m.hp, yS = yT - hs;                       // caras de la solera
  const y0 = cim ? cim.sobrecimiento.sobre_npt : 0;                            // arranque del ladrillo
  const yCim = cim ? y0 - cim.sobrecimiento.h : 0, nfc = cim ? yCim - cim.h : 0;
  const vuelo = cim ? Math.max((cim.b - m.t) / 2, 0) : 0;                      // el cimiento sobresale del muro
  const xI = cim ? -Math.max(VUELO_PISO, vuelo + BANDA) : 0, xD = m.L - xI;
  const yBase = cim ? yCim : -hs;
  const panos = cols.slice(0, -1).map((c, i) => [c.x1, cols[i + 1].x0] as const).filter(([a, b]) => b - a > 0.05);
  const mayor = panos.reduce<readonly [number, number] | null>((p, q) => (!p || q[1] - q[0] > p[1] - p[0] ? q : p), null);

  // ---------------------------------------------------------------- concreto: columnas y solera
  L.rellenar("concreto", [rect(0, yBase, m.L, yT)], "concreto");   // vista app: columnas y solera; el ladrillo va encima
  L.linea("concreto", "limite", [[0, yBase], [0, yT], [m.L, yT], [m.L, yBase]]);
  panos.forEach(([a, b]) => L.linea("concreto", "limite", [[a, yS], [b, yS]]));
  if (!cim) [0, -hs].forEach((y) => L.linea("concreto", "limite", [[0, y], [m.L, y]]));   // losa del piso de abajo
  // Nombre de cada columna, vertical; en las extremas, en la mitad exterior: la interior la ocupa el anclaje del refuerzo horizontal
  // En la memoria (letra grande, columnas angostas) van todos sobre la solera, encima de su columna: dentro no caben y el
  // refuerzo horizontal los cruzaría. Las extremas, alineadas a su cara exterior; si dos se tocan, el segundo sube un renglón
  if (memoria) {
    let fin = -Infinity, fila = 0;
    cols.forEach((q, i) => {
      const w = anchoRomans(q.nombre, HT), al = i === 0 ? "izq" : i === cols.length - 1 ? "der" : "centro";
      const xa = al === "izq" ? q.x0 : al === "der" ? q.x1 - w : (q.x0 + q.x1) / 2 - w / 2;
      fila = xa < fin + 0.10 * e && fila === 0 ? 1 : 0;
      fin = Math.max(fin, xa + w);
      const yb = yT + 0.08 * e + fila * IL;   // «izq» y «der» van por su línea base; «centro», por su medio
      L.texto("rotulos", q.nombre, [al === "izq" ? q.x0 : al === "der" ? q.x1 : (q.x0 + q.x1) / 2, al === "centro" ? yb + HT / 2 : yb], al);
    });
  } else cols.forEach((q, i) => {
    const D = q.x1 - q.x0, libre = rh.requerido && D - ANCLAJE_HORIZONTAL >= 1.6 * HT ? (D - ANCLAJE_HORIZONTAL) / 2 : D / 2;
    const x = i === 0 ? q.x0 + libre : i === cols.length - 1 ? q.x1 - libre : (q.x0 + q.x1) / 2;
    if (D >= 1.3 * HT) L.texto("rotulos", q.nombre, [x, (y0 + yS) / 2], "centro", "texto", 90);
  });
  const nombreSolera = `${m.solera.tipo} (${seccionTxt(m.solera.b / 100, m.solera.h / 100)})`;
  let conSolera = false;
  panos.forEach(([a, b]) => { if (cabeTexto(L, nombreSolera, b - a) && hs >= 1.3 * HT) { L.texto("rotulos", nombreSolera, [(a + b) / 2, yS + hs / 2]); conSolera = true; } });
  // En la memoria, si la solera no tiene dónde nombrarse (muro largo, letra grande), su llamada sale a la derecha del muro:
  // a su altura y bajo los nombres de las columnas. El plano no cambia
  const xFuera = m.L + 0.25 * e, ultimo = panos[panos.length - 1];
  let cajaSolera: CajaPlano | null = null;
  if (memoria && !conSolera && ultimo) {
    const ys = yT - HT / 2 - 0.04 * e, punta: P2 = [Math.max(ultimo[0] + 0.05, ultimo[1] - 0.20), yS + hs / 2];
    cajaSolera = cajaLlamada(L, xFuera, ys, [nombreSolera], "der");
    llamada(L, punta, xFuera, ys, [nombreSolera], "der");
  }

  // ---------------------------------------------------------------- refuerzo horizontal: barras en las juntas, ancladas en las columnas
  const pasoBarra = rh.hiladas, niveles: number[] = [];
  if (rh.requerido && cols.length >= 2) {
    for (let k = pasoBarra; y0 + k * cfg.hilada < yS - cfg.hilada / 2; k += pasoBarra) niveles.push(k);
    const a = cols[0], b = cols[cols.length - 1];
    const xa = a.x1 - Math.min(ANCLAJE_HORIZONTAL, a.x1 - a.x0 - 0.03), xb = b.x0 + Math.min(ANCLAJE_HORIZONTAL, b.x1 - b.x0 - 0.03);
    niveles.forEach((k) => {
      const y = y0 + k * cfg.hilada;
      L.linea("acero", "barra", [[xa, y - GANCHO_HORIZONTAL], [xa, y], [xb, y], [xb, y - GANCHO_HORIZONTAL]], { grosor: diametro(rh.d) / 100 });
    });
  }
  /** Altura libre de barras más cercana a `y`: entre dos barras seguidas, o a media hilada. */
  const entreBarras = (y: number): number => {
    const s = (niveles.length ? pasoBarra : 1) * cfg.hilada, k = Math.max(niveles.length ? 1 : 0, Math.round((y - y0) / s - 0.5));
    return y0 + (k + 0.5) * s;
  };

  // ---------------------------------------------------------------- ladrillo: rótulos y paños
  // En el paño más largo, como las elevaciones de Luis: el ladrillo al centro, «DENTADO (5 cm)» con su llamada hacia un
  // diente del borde derecho y el refuerzo horizontal con la suya hacia una barra, a la izquierda; ninguno sobre otro
  const ventanas: CajaPlano[] = [];
  const rotulos: (() => void)[] = [];
  if (mayor) {
    const [a, b] = mayor, xc = (a + b) / 2, alto = yS - y0;
    const partes = cfg.ladrillo.split("|").map((t) => t.trim()).filter(Boolean), yc = entreBarras((y0 + yS) / 2);
    // Con la letra grande de la memoria, si el bloque no cabe entre dos barras va en un renglón (no cruza el acero)
    const entre = niveles.length ? pasoBarra * cfg.hilada : alto;
    const enUno = (ls: string[]) => (ls.length > 1 && (ls.length - 1) * IL + 1.3 * HT > entre ? [ls.join(" ")] : ls);
    const lineas = enUno(partes);
    // (el bloque, centrado entre dos barras)
    const dent = enUno(["DENTADO", "(5 cm)"]), xt = b - 0.30 * e, yt = entreBarras(y0 + alto * 0.28) - (HT / 2 + pieLlamada(L, dent.length, 0)) / 2;
    const cajaDent = cajaLlamada(L, xt, yt, dent, "izq");
    if (lineas.length && cabeTexto(L, lineas.reduce((p, q) => (anchoRomans(q, HT) > anchoRomans(p, HT) ? q : p)), b - a - 2 * DENTADO)) {
      // Al centro del paño; si en un renglón tocaría la llamada del dentado, al centro de lo que esta deja libre
      let xl = xc, caja = ventanaTexto(L, lineas, xl, yc, IL);
      const libre = cajaDent[0] - (a + DENTADO);
      if (seCruzan(caja, cajaDent) && caja[2] - caja[0] < libre) { xl = (a + DENTADO + cajaDent[0]) / 2; caja = ventanaTexto(L, lineas, xl, yc, IL); }
      ventanas.push(caja);
      rotulos.push(() => bloqueTexto(L, lineas, xl, yc, IL));
    }
    if (cajaDent[0] > a + 0.10 * e && !ventanas.some((v) => seCruzan(v, cajaDent))) {
      const kd = Math.round((pieLlamada(L, dent.length, yt) - y0) / cfg.hilada) - 2;
      const yd = y0 + (kd + (kd % 2 ? 0.5 : -0.5)) * cfg.hilada;                   // media altura de una hilada entrante
      ventanas.push(cajaDent);
      rotulos.push(() => llamada(L, [b - DENTADO, yd], xt, yt, dent, "izq"));
    }
    if (niveles.length) {
      // Sobre la barra más cercana a los 2/3 del alto, su llamada hacia ella
      const t = `${rh.n}Ø${rh.d} @ ${rh.hiladas} HILADA${rh.hiladas > 1 ? "S" : ""}`, s = pasoBarra * cfg.hilada;
      const k = niveles.reduce((p, q) => (Math.abs(q * cfg.hilada - 0.68 * alto) < Math.abs(p * cfg.hilada - 0.68 * alto) ? q : p));
      const yb = y0 + k * cfg.hilada, yt2 = yb + Math.min(s / 2, 0.12 * e), x = a + 0.20 * e + anchoRomans(t, HT);
      const caja = cajaLlamada(L, x, yt2, [t], "izq");
      if (x + 0.35 * e < b && !ventanas.some((v) => seCruzan(v, caja))) {
        ventanas.push(caja);
        rotulos.push(() => llamada(L, [x + 0.28 * e, yb], x, yt2, [t], "izq"));
      } else if (memoria) {
        // En la memoria no se omite: si no cabe en el paño, sale a la derecha del muro (las cotas ocupan la izquierda),
        // y baja si tocaría la llamada de la solera
        let yf = yt2;
        if (cajaSolera && seCruzan(cajaSolera, cajaLlamada(L, xFuera, yf, [t], "der"))) yf = cajaSolera[1] - 0.10 * e - HT / 2;
        rotulos.push(() => llamada(L, [Math.max(a + 0.05, b - 0.15), yb], xFuera, yf, [t], "der"));
      }
    }
  }
  const sinJunta = new Set(niveles);
  panos.forEach(([a, b]) => dibujarPano(L, a, b, y0, yS, m.t, cfg, { ventanas, sinJunta }));
  rotulos.forEach((f) => f());

  // ---------------------------------------------------------------- primer piso: sobrecimiento, cimiento, falso piso y terreno
  if (cim) {
    panos.forEach(([a, b]) => {
      L.linea("concreto", "limite", rect(a, yCim, b, y0), { cerrado: true });
      L.achurar("sobrecimiento", [rect(a, yCim, b, y0)]);
      // bajo la línea del NPT, como las elevaciones de Luis
      if (cabeTexto(L, "SOBRECIMIENTO", b - a)) L.texto("rotulos", "SOBRECIMIENTO", [(a + b) / 2, (yCim + Math.min(y0, 0)) / 2]);
    });
    L.linea("concreto", "limite", rect(-vuelo, nfc, m.L + vuelo, yCim), { cerrado: true });
    L.achurar("piedra", [rect(-vuelo, nfc, m.L + vuelo, yCim)]);
    L.texto("rotulos", "CIMIENTO CORRIDO", [m.L / 2, (nfc + yCim) / 2]);
    // Piso a los lados, cortado en su extremo; terreno sin borde, como los cortes; el NPT segmentado a lo largo del muro
    pisoTerreno(L, xI, 0, "izq");
    pisoTerreno(L, m.L, xD, "der");
    L.linea("rotulos", "guia", [[0, 0], [m.L, 0]], { segmentado: true });
    const yF = -FALSO_PISO, yB = nfc - BANDA_FONDO;
    L.achurar("terreno", [[[xI, yF], [0, yF], [0, yCim], [-vuelo, yCim], [-vuelo, nfc], [m.L + vuelo, nfc], [m.L + vuelo, yCim], [m.L, yCim], [m.L, yF], [xD, yF], [xD, yB], [xI, yB]]]);
    nivel(L, xD + 0.05, 0, "NPT");
    L.linea("rotulos", "guia", [[m.L + vuelo, nfc], [xD, nfc]], { segmentado: true });
    nivel(L, xD + 0.05, nfc, "NFC");
  }

  // ---------------------------------------------------------------- cotas: columnas y paños abajo, alturas a la izquierda
  const yRef = cim ? nfc - BANDA_FONDO : -hs, yC = yRef - L.SEP;
  cols.forEach((q, i) => {
    L.cota(false, q.x0, q.x1, yC, yRef);
    if (i + 1 < cols.length) L.cota(false, q.x1, cols[i + 1].x0, yC, yRef);
  });
  L.cota(false, 0, m.L, yC - L.FILA, yRef);
  const xC = xI - L.SEP;
  (cim ? [nfc, yCim, y0, yS, yT] : [0, yS, yT]).forEach((y, i, ys) => { if (i) L.cota(true, ys[i - 1], y, xC, xI); });

  // ---------------------------------------------------------------- secciones de sus columnas y de su solera, a la derecha
  if (conSecciones) {
    const secciones: SeccionCuadro[] = [{ nombre: nombreSolera, ancho: m.solera.b, alto: m.solera.h, barras: m.solera.armado.barras,
      armado: m.solera.armado.texto, estribo: m.solera.estribos.d, estribos: m.solera.estribos.texto, muro: m.t }];
    // Las de concreto armado van en el cuadro de columnas (su diseño a flexocompresión), no aquí
    cols.forEach((q) => { if (!q.c.concreto && !secciones.some((s) => s.nombre === q.nombre)) secciones.push(q.seccion); });
    const dibujos = secciones.map((s) => seccionPlano(s, cfg.recubrimiento, e)), cajas = dibujos.map((p) => cajaDe(p));
    const xS = (cim ? xD + 1.05 + 0.70 * (e - 1) : m.L + 0.35 * e)
      + Math.max(...secciones.map((s, i) => Math.max(-cajas[i][0], cajas[i][2], anchoRotulos(s, e) / 2, anchoRomans(s.nombre, HT) / 2)));
    let y = yT;
    secciones.forEach((s, i) => {
      L.texto("rotulos", s.nombre, [xS, y - HT / 2]);
      const ySec = y - 0.14 * e - cajas[i][3], yA = ySec + cajas[i][1] - ROTULOS_BAJO_SECCION * e - HT / 2;
      pegar(L, dibujos[i], xS, ySec);
      rotulosSeccion(L, s, xS, yA);
      y = yA - INTERLINEA * e - HT / 2 - 0.30 * e;
    });
  }

  // ---------------------------------------------------------------- título, abajo a la izquierda
  // (en la memoria no: lo dice el pie de la figura, y la escala no es la de la hoja)
  if (!memoria) {
    const yTit = yC - L.FILA - 0.30 * e;
    L.p.textos.push({ capa: "titulos", texto: titulo, p: [xI, yTit], altura: "titulo", alinear: "izq", subrayado: true });
    L.texto("rotulos", "ESC.=1/25", [xI, yTit - 0.14 * e], "izq");
  }
  return L.cerrar(0.3);
}

/** Elevación de un muro en su entrepiso (id «nivel|label»), a 1:25: paños de ladrillo con dentado, columnas de
 *  confinamiento y solera con su nombre y sección, refuerzo horizontal y, en el primer piso, sobrecimiento, cimiento
 *  corrido, falso piso y terreno, con NPT y NFC; a la derecha, las secciones de sus confinamientos. null si no existe. */
export function elevacionMuro(res: ResultadoAlbanileria, id: string): PlanoMuro | null {
  const m = res.muros.find((q) => q.id === id && esMuro(q));
  return m ? unaVez(res, `elevacion|${id}`, () => dibujarElevacion(res, m, true)) : null;
}

/** Elevación del muro para la memoria: sin sus secciones (van en su propia figura, más grandes) y con la letra a
 *  `escala` del plano (textos, cotas y llamadas acomodados con ese tamaño). Solo presentación: el armado es el del plano. */
export function elevacionMuroMemoria(res: ResultadoAlbanileria, id: string, escala: number): PlanoMuro | null {
  const m = res.muros.find((q) => q.id === id && esMuro(q)), e = Math.round(escala * 100) / 100;
  return m ? unaVez(res, `elevacionMemoria|${id}|${e}`, () => dibujarElevacion(res, m, false, e, true)) : null;
}

/** Secciones de la solera y de las columnas de confinamiento de un muro, en filas de hasta tres y con la letra a `escala`: cada una con
 *  su nombre arriba, la sección con el muro que confina y sus cotas, y su acero y estribos debajo (como los cuadros).
 *  Las de concreto armado no van: su diseño es el del módulo de columnas. */
export function seccionesMuro(res: ResultadoAlbanileria, id: string, escala: number): PlanoMuro | null {
  const m = res.muros.find((q) => q.id === id && esMuro(q)), e = Math.round(escala * 100) / 100;
  if (!m) return null;
  return unaVez(res, `secciones|${id}|${e}`, () => {
    const cfg = res.config, L = lienzo(`Secciones ${m.label}`, e), HT = L.HT;
    const nombreSolera = `${m.solera.tipo} (${seccionTxt(m.solera.b / 100, m.solera.h / 100)})`;
    const secciones: SeccionCuadro[] = [{ nombre: nombreSolera, ancho: m.solera.b, alto: m.solera.h, barras: m.solera.armado.barras,
      armado: m.solera.armado.texto, estribo: m.solera.estribos.d, estribos: m.solera.estribos.texto, muro: m.t }];
    columnasElevacion(m).forEach((q) => { if (!q.c.concreto && !secciones.some((s) => s.nombre === q.nombre)) secciones.push(q.seccion); });
    const dibujos = secciones.map((s) => seccionPlano(s, cfg.recubrimiento, e)), cajas = dibujos.map((p) => cajaDe(p));
    // Celdas del mismo ancho (la más ancha con su aire) y las secciones con el borde superior en línea, como los cuadros
    const semi = Math.max(...secciones.map((s, i) => Math.max(-cajas[i][0], cajas[i][2], anchoRotulos(s, e) / 2, anchoRomans(s.nombre, HT) / 2)));
    // Hasta tres por fila, centradas: con más, en una sola fila cada sección quedaría diminuta
    const porFila = secciones.length === 4 ? 2 : 3, filas = Math.ceil(secciones.length / porFila), paso = 2 * semi + 0.30 * e;
    let y = 0;
    for (let f = 0; f < filas; f++) {
      const ids = secciones.map((_, i) => i).slice(f * porFila, (f + 1) * porFila);
      const sobre = Math.max(...ids.map((i) => cajas[i][3])), bajo = Math.min(...ids.map((i) => cajas[i][1]));
      // (el acero, a un renglón fijo de la cota más baja de la fila: el aire del cuadro, que crece con la letra, lo
      // despegaba de la sección que nombra)
      const ySec = y - HT - 0.14 * e - sobre, yA = ySec + bajo - 0.6 * HT - HT / 2;
      ids.forEach((i, j) => {
        const xc = (j + (Math.min(porFila, secciones.length) - ids.length) / 2) * paso;
        L.texto("rotulos", secciones[i].nombre, [xc, y - HT / 2]);
        pegar(L, dibujos[i], xc, ySec);
        rotulosSeccion(L, secciones[i], xc, yA);
      });
      y = yA - INTERLINEA * e - HT - 0.30 * e;
    }
    return L.cerrar(0.05 * e);
  });
}

// ------------------------------------------------------------------------------------------------------- cortes del cimiento
interface TipoCimiento { n: string; b: number; h: number; t: number; hs: number; sobre: number; armado: boolean; nfc: number; lateral: boolean; ids: string[] }

/** Cimientos distintos (ancho, alto, espesor del muro, sobrecimiento y si es excéntrico, en el lindero) de los muros del
 *  primer piso: «1», «2»… los centrados del más delgado y angosto al más ancho, y luego los laterales. */
function tiposCimiento(res: ResultadoAlbanileria, linderos: Record<string, 1 | -1>): TipoCimiento[] {
  return unaVez(res, `tiposCimiento|${JSON.stringify(linderos)}`, () => {
    const tipos = new Map<string, TipoCimiento>();
    res.muros.forEach((m) => {
      const c = esMuro(m) ? m.cimiento : null;
      if (!c) return;
      const lateral = ladoLindero(m, linderos) !== 0;
      const k = [c.b, c.h, m.t, c.sobrecimiento.h, c.sobrecimiento.sobre_npt].map((v) => v.toFixed(3)).join("|") + (c.sobrecimiento.armado ? "|a" : "") + (lateral ? "|l" : "");
      const q = tipos.get(k) ?? { n: "", b: c.b, h: c.h, t: m.t, hs: c.sobrecimiento.h, sobre: c.sobrecimiento.sobre_npt, armado: c.sobrecimiento.armado, nfc: c.nfc, lateral, ids: [] };
      q.ids.push(m.id);
      tipos.set(k, q);
    });
    return [...tipos.values()].sort((p, q) => Number(p.lateral) - Number(q.lateral) || p.t - q.t || p.b - q.b || p.h - q.h).map((q, i) => ({ ...q, n: String(i + 1) }));
  });
}

/** Tipo de corte («1», «2»…) de cada muro del primer piso: id → número, el mismo orden que `cortesCimiento`. */
export function corteDeMuro(res: ResultadoAlbanileria, linderos: Record<string, 1 | -1> = {}): Map<string, string> {
  return unaVez(res, `corteDeMuro|${JSON.stringify(linderos)}`, () => new Map(tiposCimiento(res, linderos).flatMap((q) => q.ids.map((id) => [id, q.n] as [string, string]))));
}

/** Contrapiso (concreto) sobre el falso piso (piedra chancada) entre x0 y x1, con el NPT en y = 0, y la rotura de su
 *  extremo libre (`corte`), como los cortes de Luis: el terreno de debajo no lleva borde. */
export function pisoTerreno(L: Lienzo, x0: number, x1: number, corte?: "izq" | "der"): void {
  if (x1 <= x0 + 1e-6) return;
  [0, -CONTRAPISO, -FALSO_PISO].forEach((y) => L.linea("concreto", "limite", [[x0, y], [x1, y]]));
  L.achurar("falsoPiso", [rect(x0, -CONTRAPISO, x1, 0)]);
  L.achurar("afirmado", [rect(x0, -FALSO_PISO, x1, -CONTRAPISO)]);
  if (corte) roturaVertical(L, corte === "izq" ? x0 : x1, -FALSO_PISO, 0);
}

/** Una llamada de una columna: lo que señala, su altura deseada y, si no es la de la columna, su propio borde x. */
interface Llamada { punto: P2; y: number; lineas: string[]; x?: number }

/** Llamadas a un lado del corte, de arriba abajo como las de Luis: cada una a su altura o justo bajo la anterior y, si la
 *  última baja de `yMin` (el texto de un nivel debajo), todas suben lo que falte. `x`: borde de los bloques del lado del
 *  dibujo. */
function columnaLlamadas(L: Lienzo, x: number, lado: "izq" | "der", ls: Llamada[], yMin = -Infinity): void {
  const ys: number[] = [];
  ls.forEach((q, i) => ys.push(i ? Math.min(q.y, pieLlamada(L, ls[i - 1].lineas.length, ys[i - 1]) - GAP_LLAMADAS - L.HT / 2) : q.y));
  const sube = Math.max(0, yMin - pieLlamada(L, ls[ls.length - 1].lineas.length, ys[ys.length - 1]));
  ls.forEach((q, i) => llamada(L, q.punto, q.x ?? x, ys[i] + sube, q.lineas, lado));
}

/** «LADRILLO KK 18H - TIPO IV» a partir de «LADRILLO TIPO IV|KK 18H». */
const nombreLadrillo = (s: string): string => {
  const [tipo, unidad] = s.split("|").map((q) => q.trim());
  return unidad ? `LADRILLO ${unidad} - ${tipo.replace(/^LADRILLO\s*/i, "")}` : tipo;
};

/** Textos de las llamadas, los mismos en los dos cortes. */
const LLAMADAS = {
  contrapiso: ["CONTRAPISO", "(e=.05)", "Mortero C:A: 1:4"],
  falsoPiso: ["FALSO PISO", "Concreto Simple (e=.10)", "f'c = 100 kgf/cm²", "C:H: 1:10"],
  terreno: ["TERRENO NATURAL", "Regado y compactado"],
  cimiento: ["CIMIENTO CORRIDO", "Concreto ciclópeo", "f'c = 120 kgf/cm²", "C:H: 1:8 + 30% PG"],
  junta: ["JUNTA SÍSMICA", `(e=${formatoCota(JUNTA_LINDERO)})`],
};

/** Corte del cimiento corrido como los de Luis. Centrado («CENTRADOS - SOGA»): ladrillo, sobrecimiento y cimiento
 *  ciclópeo al medio, contrapiso y falso piso a los dos lados; llamadas del piso a la izquierda, sobre el NPT, y de los
 *  materiales a la derecha, sobre el NFC. Lateral (en el lindero, «LATERAL»): el cimiento al ras del lindero, la junta
 *  sísmica entre el lindero y el muro, piso y terreno solo hacia adentro (afuera, el vecino); llamadas de los materiales
 *  a la izquierda, sobre el NFC, y del piso a la derecha, sobre el NPT. Cotas del muro (arriba), del cimiento (abajo), del
 *  piso y el cimiento (del lado del piso) y del sobrecimiento (a su lado). Terreno sin borde y el piso cortado en su
 *  extremo; en la vista app, el concreto relleno. */
function dibujarCorte(res: ResultadoAlbanileria, c: TipoCimiento): PlanoMuro {
  const cfg = res.config, L = lienzo(`Corte ${c.n}-${c.n}`, 1), HT = L.HT;
  const t2 = c.t / 2, yS = c.sobre, yC = yS - c.hs, nfc = yC - c.h, yF = Math.max(-FALSO_PISO, yC), yB = nfc - BANDA_FONDO;
  // Cimiento de c0 a c1: centrado bajo el muro, o desde el lindero (a la izquierda, junta de por medio) hacia adentro.
  // Piso y terreno hasta xD y, a la izquierda, hasta xI (en el lindero, el borde del cimiento)
  const c0 = c.lateral ? -t2 - JUNTA_LINDERO : -c.b / 2, c1 = c0 + c.b;
  const xD = Math.max(t2 + VUELO_PISO, c1 + BANDA), xI = c.lateral ? c0 : -xD;
  L.linea("concreto", "contorno", rect(c0, nfc, c1, yC), { cerrado: true });
  L.achurar("piedra", [rect(c0, nfc, c1, yC)]);
  L.linea("concreto", "contorno", rect(-t2, yC, t2, yS), { cerrado: true });
  L.achurar("sobrecimiento", [rect(-t2, yC, t2, yS)]);
  if (c.armado) {
    // Sobrecimiento armado: la barra vertical anclada en el cimiento, con su gancho, y la corrida de arriba
    const ya = Math.max(yC - 0.50, nfc + 0.10), db = diametro("8mm") / 100;
    L.linea("acero", "barra", [[0.10, ya], [0, ya], [0, yS - 0.04]], { grosor: db });
    L.barra([0.02, yS - 0.07], 0.006);
  }
  // Muro cortado: tres hiladas con su junta y la rotura arriba
  const yM = yS + 3 * cfg.hilada + 0.05;
  for (let k = 0; k < 3; k++) {
    const r = rect(-t2, yS + k * cfg.hilada + JUNTA, t2, yS + (k + 1) * cfg.hilada);
    L.linea("albanileria", "limite", r, { cerrado: true });
    L.achurar("ladrilloCortado", [r]);
  }
  [-t2, t2].forEach((x) => L.linea("albanileria", "limite", [[x, yS + 3 * cfg.hilada], [x, yM]]));
  roturaMuro(L, -t2, t2, yM);
  // Piso cortado en su extremo libre y terreno natural debajo y alrededor del cimiento
  if (!c.lateral) pisoTerreno(L, xI, -t2, "izq");
  pisoTerreno(L, t2, xD, "der");
  const borde: P2[] = c.lateral ? [[c0, yB]] : [[xI, yB], [xI, yF], [-t2, yF], [-t2, yC], [c0, yC]];
  L.achurar("terreno", [[...borde, [c0, nfc], [c1, nfc], [c1, yC], [t2, yC], [t2, yF], [xD, yF], [xD, yB]]]);
  if (c.lateral) L.linea("concreto", "limite", [[c0, yC], [c0, yM]], { segmentado: true });     // el lindero, junta de por medio
  // Cotas: el muro arriba (su texto encima, como las cotas superiores de vigas), el cimiento abajo, piso y cimiento del
  // lado del piso, el sobrecimiento a su lado
  L.p.cotas.push({ vertical: false, a: -t2, b: t2, pos: yM + L.SEP, ref: yM, texto: formatoCota(c.t), arriba: true, detalle: true });
  L.cota(false, c0, c1, yB - L.SEP, yB);
  const xC = c.lateral ? xD + L.SEP : xI - L.SEP, refC = c.lateral ? xD : xI;
  [nfc, yC, yF, 0].forEach((y, i, ys) => { if (i && y - ys[i - 1] > 1e-3) L.cota(true, ys[i - 1], y, xC, refC); });
  if (c.lateral) L.cota(true, yC, yS, c0 - L.SEP, c0); else L.cota(true, yC, yS, t2 + L.SEP, t2);
  // Niveles: el NPT con su línea hasta el borde del piso; el NFC con la suya hasta la esquina del cimiento (al otro lado
  // del terreno, segmentada). Las llamadas de su lado quedan encima de su texto
  const sobreNivel = (y: number) => y + 0.08 + HT + 0.06;
  const ladrillo = [nombreLadrillo(cfg.ladrillo), "Mortero C:A: 1:4", "Juntas 1-1.5 cm"];
  const sobrecimiento = [`SOBRECIMIENTO ${c.armado ? "ARMADO" : "SIMPLE"}`, `f'c = ${cfg.fc} kgf/cm²`, c.armado ? "Ø8mm @ .30" : "C:A:P: 1:2.5:2.5"];
  if (c.lateral) {
    nivel(L, xD + 0.05, 0, "NPT");
    nivel(L, c0 - 0.70, nfc, "NFC");
    // A la izquierda, del ladrillo al cimiento; a la derecha, el piso y el terreno
    columnaLlamadas(L, c0 - L.SEP - 0.20, "izq", [
      { punto: [-t2 * 0.4, yS + 1.5 * cfg.hilada], y: yM + 0.02, lineas: ladrillo },
      { punto: [c0 + JUNTA_LINDERO / 2, yS + 0.08], y: yS - 0.12, lineas: LLAMADAS.junta },
      { punto: [-t2 * 0.4, (Math.max(yC, yF) + yS) / 2 - 0.08], y: yS - 0.36, lineas: sobrecimiento },
      { punto: [c0 + c.b * 0.3, (nfc + yC) / 2], y: yC - 0.20, lineas: LLAMADAS.cimiento },
    ], sobreNivel(nfc));
    columnaLlamadas(L, t2 + 0.40, "der", [
      { punto: [t2 + 0.12, -CONTRAPISO / 2], y: yM + 0.30, lineas: LLAMADAS.contrapiso },
      { punto: [t2 + 0.36, -(CONTRAPISO + FALSO_PISO) / 2], y: yS + 0.32, lineas: LLAMADAS.falsoPiso, x: t2 + 0.62 },
    ], sobreNivel(0));
    llamada(L, [c1 + 0.05, yB + 0.04], c1 + 0.10, yB - 0.10, LLAMADAS.terreno);
  } else {
    nivel(L, xI - 0.70, 0, "NPT");
    L.linea("rotulos", "guia", [[c1, nfc], [xD + 0.05, nfc]], { segmentado: true });
    nivel(L, xD + 0.10, nfc, "NFC");
    // A la izquierda, sobre el piso, sus dos capas; a la derecha, del ladrillo al cimiento
    const xL = -t2 - 0.22;
    columnaLlamadas(L, xL, "izq", [
      { punto: [-t2 - 0.10, -CONTRAPISO / 2], y: yM + 0.30, lineas: LLAMADAS.contrapiso },
      { punto: [-t2 - 0.32, -(CONTRAPISO + FALSO_PISO) / 2], y: yS + 0.32, lineas: LLAMADAS.falsoPiso, x: xL - 0.25 },
    ], sobreNivel(0));
    columnaLlamadas(L, xD + 0.25, "der", [
      { punto: [t2 * 0.4, yS + 1.5 * cfg.hilada], y: yM + 0.02, lineas: ladrillo },
      { punto: [t2 * 0.4, (Math.max(yC, yF) + yS) / 2 + 0.02], y: yS - 0.14, lineas: sobrecimiento },
      { punto: [c1 * 0.5, (nfc + yC) / 2], y: yC - 0.20, lineas: LLAMADAS.cimiento },
    ], sobreNivel(nfc));
    llamada(L, [c0 - 0.05, yB + 0.04], c0 - 0.10, yB - 0.10, LLAMADAS.terreno, "izq");
  }
  // Título centrado bajo el corte, sus dos renglones del mismo alto (como los de Luis)
  const xTit = (xI + xD) / 2, yTit = yB - L.SEP - 0.42;
  L.p.textos.push({ capa: "titulos", texto: `CORTE ${c.n}-${c.n}`, p: [xTit, yTit], altura: "titulo", alinear: "centro", subrayado: true });
  L.texto("titulos", c.lateral ? "LATERAL" : `CENTRADOS - ${c.t < 0.20 - 1e-9 ? "SOGA" : "CABEZA"}`, [xTit, yTit - 0.17], "centro", "titulo");
  L.texto("rotulos", "ESC.=1/25", [xTit, yTit - 0.17 - 0.14]);
  return L.cerrar(0.3);
}

/** Cortes de cimiento corrido y sobrecimiento, uno por tipo distinto (centrado o lateral), a 1:25. `linderos`: los ejes
 *  con cimiento excéntrico (useAlbanileriaStore). */
export function cortesCimiento(res: ResultadoAlbanileria, linderos: Record<string, 1 | -1> = {}): PlanoMuro[] {
  return unaVez(res, `cortesCimiento|${JSON.stringify(linderos)}`, () => tiposCimiento(res, linderos).map((c) => dibujarCorte(res, c)));
}

// ------------------------------------------------------------------------------------------------------- hoja
/** Hoja completa para AutoCAD: elevaciones de los muros pedidos (todos los del primer piso si no se pasan), cortes del
 *  cimiento y cuadros, ya ubicados: las elevaciones y los cortes en filas, y cada cuadro debajo. */
export function hojaAlbanileria(res: ResultadoAlbanileria, muros?: string[], linderos: Record<string, 1 | -1> = {}): { planos: PlanoMuro[]; avisos: string[] } {
  const ids = muros ?? res.muros.filter((m) => esMuro(m) && m.piso === 1).map((m) => m.id);
  const elevaciones: PlanoMuro[] = [], avisos: string[] = [];
  ids.forEach((id) => {
    const m = res.muros.find((q) => q.id === id && esMuro(q));
    if (m) elevaciones.push(unaVez(res, `elevacionHoja|${id}`, () => dibujarElevacion(res, m, false)));   // sus secciones van en los cuadros
    else avisos.push(`${id.split("|").reverse().join(" de ")}: no es un muro de albañilería diseñado`);
  });
  const cuadros = [cuadroColumnas(res), cuadroSoleras(res)].filter((p): p is PlanoMuro => !!p);
  return { planos: apilarGrupos([enFilas(elevaciones, ANCHO_HOJA), enFilas(cortesCimiento(res, linderos), ANCHO_HOJA), ...cuadros.map((p) => [p])], 1.0), avisos };
}
