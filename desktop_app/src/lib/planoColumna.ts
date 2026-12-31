// Plano de una columna tal como sale en el cuadro de columnas de AutoCAD (motor: cad/autocad_columna_engine.py, celda):
// la sección a escala real con su concreto, estribos, grapas y barras (cada una del color de su diámetro), las cotas de
// b y h (cotas_seccion) y, debajo, el acero «8Ø5/8" + 4Ø1/2"» y los estribos «2□+1◁Ø3/8":1@.05,7@.10,rto@.20 c/ext.»
// (lib/rotuloArmado.ts). En metros, en el sistema de la sección (cm / 100). La vista AUTOCAD de columnas lo dibuja con
// VistaPlanoMuro, como los planos de placas y cimentación.
import { formatoCota, seccionTxt } from "./geometria";
import { H_ACERO, type PlanoMuro, type TextoPlano, type TrazoPlano, type BarraPlano, type CotaPlano } from "./planoMuro";
import type { ResultadoColumna, ResumenColumna } from "../types/columnaDTO";
import type { Columna } from "../types/beamDTO";
import { esPiezaPrincipal } from "./coloresSeccion";
import { partesEstribos, rotuloEnPlano, textoRotuloEstribos, type ParteRotulo } from "./rotuloArmado";

const H = H_ACERO;                                                   // rótulos de acero y estribos (motor: H_TXT_ACERO)
const COTA_ABAJO_CELDA = 0.24, INTERLINEA = 0.085, SEP_COTA = 0.12;   // INTERLINEA: autocad_columna_engine._INTERLINEA

const ZUNCHO = /^\s*(?:Zuncho|Espiral)\b/;
/** Cada medida en metros con la notación del plano: 0.050 → .05, 0.075 → .075. */
const notacionCotas = (t: string) => t.replace(/\d*\.\d+/g, (n) => formatoCota(Number(n)));

/**
 * Distribución de estribos del motor (columnas/confinamiento.py, Espaciamiento.texto) con la notación del plano; la
 * misma regla que cuadro.py (texto_distribucion), fijada por tests/test_rotulo_estribos_columna.py:
 * «Estribos Ø3/8": 1@0.05, 7@0.075, Rto@0.125» → [«Ø3/8"», «1@.05,7@.075,rto@.125 c/ext.»];
 * «Estribos Ø3/8": @0.10 en toda la altura (el 1.º a 0.05)» → [«Ø3/8"», «1@.05,rto@.10 c/ext.»];
 * «Estribos Ø3/8": @0.10 en toda la altura» (el 1.º también a .10) → [«Ø3/8"», «1@.10,rto@.10 c/ext.»];
 * «… Rto@0.25 (@0.10 en empalme)» → [«Ø3/8"», «1@.05,8@.10,rto@.25 c/ext. (@.10 en empalme)»];
 * «Zuncho Ø3/8": @0.050 continuo, …» → [«Ø3/8"», «@.05»]: paso continuo, sin «c/ext.».
 */
export function textoDistribucion(texto: string): [string, string] {
  const m = /^\s*(?:Estribos|Zuncho|Espiral)?\s*(Ø[^:]+):\s*(.*)$/.exec(texto);
  if (!m) return ["", texto];
  const d = m[1].trim();
  let cuerpo = m[2].trim();
  if (ZUNCHO.test(texto)) {
    const p = /@\s*(\d*\.\d+)/.exec(cuerpo);
    return [d, p ? `@${formatoCota(Number(p[1]))}` : cuerpo];
  }
  const nota = /\s*\((@[^)]*en empalme)\)\s*$/.exec(cuerpo);          // va después de «c/ext.»
  if (nota) cuerpo = cuerpo.slice(0, nota.index);
  const toda = /^@\s*(\d*\.\d+)\s+en toda la altura(?:\s*\(el 1\.º a (\d*\.\d+)\))?/.exec(cuerpo);
  if (toda) cuerpo = `1@${toda[2] ?? toda[1]},rto@${toda[1]}`;   // confinada en toda la altura: el 1.º siempre escrito
  const dist = notacionCotas(cuerpo).replace(/Rto\.?@/gi, "rto@").replace(/\s*,\s*/g, ",");
  return [d, `${dist} c/ext.${nota ? ` (${notacionCotas(nota[1])})` : ""}`];
}

/** Estribos cerrados y grapas de un juego (motor: autocad_columna_engine._juego y resumen_columna). */
const juegoEstribos = (s: Pick<ResultadoColumna["seccion"], "piezas">): [number, number] => {
  const nGrap = s.piezas.filter((p) => p.tipo === "G").length;
  return [s.piezas.length - nGrap, nGrap];
};

/** Lo que sigue a «3□+1◁» y si lleva ese juego (el zuncho no: «Zuncho Ø3/8"@.05»). */
function distribucionColumna(texto: string): { resto: string; juego: boolean } {
  const [d, dist] = textoDistribucion(texto);
  return ZUNCHO.test(texto) ? { resto: `Zuncho ${d}${dist}`, juego: false } : { resto: d ? `${d}:${dist}` : dist, juego: true };
}

/** Rótulo de estribos en partes (□ y ◁ dibujados), como el plano de AutoCAD (cuadro.py, partes_rotulo_estribos). */
export function partesEstribosColumna(texto: string, nEst = 0, nGrap = 0): ParteRotulo[] {
  const { resto, juego } = distribucionColumna(texto);
  return juego && nEst ? partesEstribos(nEst, nGrap, resto) : [resto];
}

/** Rótulo de estribos de la columna como un solo texto, igual que el plano: «3□+1◁Ø3/8":1@.05,8@.075,rto@.125 c/ext.».
 *  Desde el diseño completo o desde el resumen (cuadro); un resumen antiguo sin el juego da solo «Ø3/8":1@.05,…». */
export function rotuloEstribosColumna(q: Pick<ResultadoColumna, "confinamiento" | "seccion"> | Pick<ResumenColumna, "estribos" | "n_estribos" | "n_grapas">): string {
  const [texto, nEst, nGrap]: [string, number, number] = "confinamiento" in q ? [q.confinamiento.texto, ...juegoEstribos(q.seccion)] : [q.estribos, q.n_estribos ?? 0, q.n_grapas ?? 0];
  const { resto, juego } = distribucionColumna(texto);
  return juego && nEst ? textoRotuloEstribos(nEst, nGrap, resto) : resto;
}

/** T o L sin nombre en el modelo, descrita por sus medidas (cm), como texto_seccion de columnas_engine.py:
 *  «T .60x.50 (alma .25, ala .20)», «L .50x.50 (alas .25 y .25)». */
function descripcionTL(forma: string, d: Record<string, unknown>): string {
  const c = (k: string) => formatoCota(Number(d[k]) / 100);
  return forma === "T" && d.bf ? `T ${c("bf")}x${c("h")} (alma ${c("bw")}, ala ${c("tf")})`
    : forma === "L" && d.bx ? `L ${c("bx")}x${c("by")} (alas ${c("tx")} y ${c("ty")})` : "";
}

/** Sección de la columna con la notación del plano: rectangular «.60x.50» (b en X, h en Y) y circular «Ø.60»; en T, en L o
 *  en una no típica, su nombre en el modelo (o sus medidas, si no lo tiene). La misma en el editor de la sección, la memoria, el cuadro
 *  de columnas y los pisos típicos (texto_seccion del motor): desde el diseño o desde la columna del modelo (también sin
 *  diseñar). */
export function nombreSeccion(q: Pick<ResultadoColumna, "seccion" | "seccion_etabs"> | Columna): string {
  if ("bx" in q) {
    const forma = (q.forma ?? "R").toUpperCase(), d = q.dims ?? {};
    if (forma === "C" && d.D) return `Ø${formatoCota(d.D / 100)}`;
    return ((forma === "T" || forma === "L" || forma === "P") && (q.seccion || descripcionTL(forma, d))) || seccionTxt(q.bx, q.by);
  }
  const s = q.seccion, [x0, y0, x1, y1] = s.caja;
  if (s.circular) return `Ø${formatoCota(s.D / 100)}`;
  if (s.tipo === "R") return seccionTxt((x1 - x0) / 100, (y1 - y0) / 100);
  return q.seccion_etabs || descripcionTL(s.tipo, s.armado) || s.designacion;
}

export function planoColumna(r: ResultadoColumna): PlanoMuro {
  const s = r.seccion;
  const trazos: TrazoPlano[] = [], barras: BarraPlano[] = [], textos: TextoPlano[] = [], cotas: CotaPlano[] = [];
  const m = (v: number) => v / 100;
  const [cx0, cy0, cx1, cy1] = s.caja.map(m);
  // Sección: concreto, piezas transversales y barras del color de su diámetro
  const contorno: [number, number][] = s.circular
    ? Array.from({ length: 72 }, (_, k) => [m((s.D / 2) * Math.cos((k * Math.PI) / 36)), m((s.D / 2) * Math.sin((k * Math.PI) / 36))])
    : s.contorno.map(([x, y]) => [m(x), m(y)]);
  trazos.push({ capa: "concreto", rol: "contorno", puntos: contorno, cerrado: true, segmentado: false });
  // Cada pieza con su papel y su diámetro: en la vista app, estribo azul, complementario verde y grapa naranja, con su
  // grosor (como el editor de la sección); en AutoCAD y en la vista fiel, todas en la capa del acero
  s.piezas.forEach((p) => trazos.push({
    capa: "acero", rol: esPiezaPrincipal(p) ? "estribo" : p.tipo === "G" ? "grapa" : "estriboComp", grosor: m(p.db),
    puntos: p.puntos.map(([x, y]) => [m(x), m(y)]), cerrado: false, segmentado: false,
  }));
  s.barras.forEach((b) => barras.push({ c: [m(b.x), m(b.y)], r: Math.max(0.006, m(b.db) / 2) }));
  // Cotas de b (debajo, texto debajo) y h (a la derecha, texto a la derecha)
  if (!s.circular) {
    cotas.push({ vertical: false, a: cx0, b: cx1, pos: cy0 - SEP_COTA, ref: cy0, texto: formatoCota(cx1 - cx0), detalle: true });
    cotas.push({ vertical: true, a: cy0, b: cy1, pos: cx1 + SEP_COTA, ref: cx1, texto: formatoCota(cy1 - cy0), detalle: true });
  }
  // Rótulos debajo, con el compositor común (cuadro.py: rotulo_acero, rotulo_estribos): el acero en un solo texto y los
  // estribos «2□+1◁ Ø3/8": …» con sus símbolos del tamaño de la letra
  const xc = (cx0 + cx1) / 2, y = cy0 - COTA_ABAJO_CELDA - 0.10 - H / 2;
  const pl = { textos, trazos };
  const acero = rotuloEnPlano(pl, [s.texto_acero], xc, y - H / 2, H, "centro");
  const est = rotuloEnPlano(pl, partesEstribosColumna(r.confinamiento.texto, ...juegoEstribos(s)), xc, y - INTERLINEA - H / 2, H, "centro");
  const anchoAcero = acero.ancho, anchoEst = est.ancho;
  // Ancho de la celda del cuadro: la sección con sus cotas (0.55 a cada lado) o el rótulo más largo
  const semi = Math.max((cx1 - cx0) / 2 + 0.55, anchoAcero / 2, anchoEst / 2);
  return { nombre: `Columna ${r.label}`, trazos, barras, textos, cotas, escala: 1, caja: [xc - semi, y - INTERLINEA - 0.15, xc + semi, cy1 + 0.15] };
}

/** «X-X» o «Y-Y»: el sismo que actúa según un eje local; en una columna girada 90° es el otro. */
export const sismoDe = (eje: "X" | "Y", cruzados?: boolean): string => ((eje === "X") !== !!cruzados ? "X-X" : "Y-Y");
/** Dirección de un cortante: «X-X»; en una columna girada, la global con su fuerza local, «Y-Y (V2)». */
export const direccionCorte = (d: "X" | "Y", cruzados?: boolean): string => sismoDe(d, cruzados) + (cruzados ? ` (${d === "X" ? "V2" : "V3"})` : "");
/** «SISMO X-X» de un P-M; con un grupo de columnas en las dos orientaciones, los dos. */
export const sismoDemandas = (eje: "x" | "y", r: { ejes_cruzados?: boolean; patron?: { demandas: Record<"x" | "y", { etiqueta: string }[]> } | null }): string => {
  const s = new Set((r.patron?.demandas[eje] ?? []).flatMap((d) => /S([XY])/.exec(d.etiqueta)?.[1] ?? []));
  return s.size === 2 ? "X-X e Y-Y" : s.size === 1 ? `${[...s][0]}-${[...s][0]}` : sismoDe(eje === "x" ? "Y" : "X", r.ejes_cruzados);
};
