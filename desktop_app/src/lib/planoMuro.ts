// Plano de una placa (sección en planta) para AutoCAD: lo que dibuja motor/cad/autocad_muro_engine.py y lo que muestra
// la vista AUTOCAD del muro, primitiva por primitiva. Así la vista es exactamente el plano: lo que se quite, agregue o
// mejore aquí cambia en los dos. En metros, en el sistema de la sección (origen en el centroide, y hacia arriba).
//
// Mismo estilo que el cuadro de columnas: título, acero y concreto arriba, centrados; la sección con su concreto,
// límites de los elementos de borde, estribos, grapas, acero horizontal del alma y barras; cotas de las longitudes
// (parciales y total) abajo y a la derecha; el armado de cada elemento de borde y la malla de cada paño con la notación
// de los planos de detalle: el borde con sus barras y sus estribos (□) y grapas (◁) con su distribución (compositor
// común, lib/rotuloArmado.ts), la malla vertical señalada con círculos en sus barras y la horizontal con una flecha, el
// texto al lado del final de su guía. Ningún rótulo se monta sobre otro texto, una cota o una guía (anchos reales de
// ROMANS). Sin cotas de separación ni ayudas de la vista.
import { formatoCota } from "./geometria";
import { mallaHorizontal } from "./mallaHorizontalMuro";
import { D_GRAPA_ALMA, diametroCm, piezasAlma, piezasDeZona, sGrapasAlma } from "./piezasMuro";
import type { P2 } from "./piezasTransversales";
import type { AchuradoPlano } from "./patronesAchurado";
import type { PanelMuro, SeccionMuro, ZonaBordeMuro } from "../types/muroDTO";
import { NIVEL_DIBUJO, recMallaVertical, tramosMalla } from "../store/useMuroStore";
import { anchoRomans } from "./fuenteRomans";
import { anchoRotulo, componerRotulo, partesEstribos, rotuloEnPlano, type CajaRotulo, type ParteRotulo } from "./rotuloArmado";

/** Capas lógicas del plano: las mismas claves del diálogo «Exportar a AutoCAD» (lib/estiloAutocad.ts; motor: CLAVES_CAPA).
 *  Cada cosa va en su capa y toma de ella su color, tipo de línea y grosor. */
/** Material de un relleno de la vista app (sin él, el de su capa). */
export type MaterialRelleno = "concreto" | "ladrillo" | "sobrecimiento" | "cimiento";
export type CapaPlano = "concreto" | "acero" | "cotas" | "texto_cotas" | "rotulos" | "titulos" | "estribos" | "eje" | "terreno" | "cuadro"
  | "ejes_planta" | "columnas_planta" | "vigas_planta" | "nombres_vigas" | "nervaduras" | "zapatas" | "vigas_cimentacion" | "texto_cimentacion"
  | "albanileria" | "acero_planta" | "borde_hoja";
/** Qué es cada trazo: solo la vista lo usa para dar el color de las secciones de la app; el plano va por capas. */
export type RolTrazo = "contorno" | "limite" | "estribo" | "estriboComp" | "grapa" | "horizontal" | "guia" | "simbolo" | "barra";

/** Color propio de un trazo, barra o texto (si no, el de su capa): el césped del pórtico, y en la vista «Armado» de
 *  losas el acero superior (rojo) e inferior (azul). */
export type ColorPlano = "rojo" | "azul" | "verde" | "magenta";
/** Índice ACI de AutoCAD y token de la vista de cada color. */
export const COLORES_PLANO: Record<ColorPlano, { aci: number; css: string }> = {
  rojo: { aci: 1, css: "var(--sb-acero-rojo)" }, azul: { aci: 5, css: "var(--sb-acero-azul)" },
  verde: { aci: 3, css: "var(--sb-acero-verde)" }, magenta: { aci: 6, css: "var(--sb-acero-magenta)" },
};

/** `grosor`: diámetro de la barra (m) en los trazos de acero; solo lo usa la vista (en el plano, el grosor es el de la capa). */
export interface TrazoPlano { capa: CapaPlano; rol: RolTrazo; puntos: P2[]; cerrado: boolean; segmentado: boolean; grosor?: number; color?: ColorPlano }
export interface BarraPlano { c: P2; r: number; color?: ColorPlano }
/** «centro»: x al centro e y al medio del texto; «izq» / «der»: x al borde izquierdo / derecho e y en la línea base. */
export interface TextoPlano {
  capa: CapaPlano; texto: string; p: P2; altura: "titulo" | "subtitulo" | "texto" | "acero" | "exponente"; alinear: "centro" | "izq" | "der"; giro?: number; color?: ColorPlano;
  /** Membrete de la lámina: en Arial, con mayúsculas de altura `h` (m). */
  fuente?: "arial"; h?: number;
  /** Subrayado (%%U en AutoCAD): títulos de vigas y «SECCIÓN-A». */
  subrayado?: boolean;
  /** Título, acero total o f'c de la pieza: en el cuadro de placas no se dibuja (lo dan la fila NIVEL, la columna f'c y
   *  los rótulos de cada borde). */
  encabezado?: boolean;
  /** Dato que se cambia en el dibujo (vista app): su valor va en azul y al pulsarlo se edita. */
  edita?: EditaPlano;
}
/** Un dato del elemento que se edita sobre su cota o su texto: `clave` lo identifica (la vista sabe qué cambiar) y
 *  `valor` es lo que mide o marca hoy (m). AutoCAD no lo usa. */
export interface EditaPlano { clave: string; valor: number }
/** Cota nativa: horizontal (mide a→b en x, línea en y = pos) o vertical (mide a→b en y, línea en x = pos); `ref`: la
 *  coordenada del objeto acotado (de ese lado salen las líneas auxiliares). El texto va por fuera: abajo o a la derecha;
 *  `arriba`: el texto de una horizontal sobre su línea (cotas de bastones superiores, como el plano de vigas).
 *  Alineada (escaleras: garganta y anclajes en la rampa): mide de `p1` a `p2`, con su línea a `sep` m del segmento, a la
 *  izquierda de p1→p2 (negativo: a la derecha; 0: sobre él); el texto, sobre la línea o, con `tp`, centrado en ese punto de
 *  su prolongación (una medida corta dentro del concreto, como la garganta). Lo demás no se usa. */
export interface CotaPlano {
  vertical: boolean; a: number; b: number; pos: number; ref: number; texto: string; arriba?: boolean; p1?: P2; p2?: P2; sep?: number; tp?: P2;
  /** Cota de un elemento o de su acero (sección, zapata, bastones): texto a H_ACERO. Sin ella, la de la planta (ejes). */
  detalle?: boolean;
  /** Dato que se cambia en el dibujo (vista app): el texto de la cota va en azul y al pulsarlo se edita. */
  edita?: EditaPlano;
}

/** Línea de una cota alineada: sus extremos, el vector a lo largo (u), su normal (n, hacia donde va el texto) y el ángulo
 *  del texto (°). Siempre se lee de izquierda a derecha (de abajo arriba si es vertical). Motor: cota_alineada_cad. */
export function lineaCotaAlineada(c: CotaPlano): { a: P2; b: P2; u: P2; n: P2; giro: number; lado: number } {
  const [p1, p2] = [c.p1!, c.p2!], L = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
  const u0: P2 = [(p2[0] - p1[0]) / L, (p2[1] - p1[1]) / L], n0: P2 = [-u0[1], u0[0]], s = c.sep ?? 0;
  const a: P2 = [p1[0] + n0[0] * s, p1[1] + n0[1] * s], b: P2 = [p2[0] + n0[0] * s, p2[1] + n0[1] * s];
  const invertir = u0[0] < -1e-9 || (Math.abs(u0[0]) <= 1e-9 && u0[1] < 0);
  const u: P2 = invertir ? [-u0[0], -u0[1]] : u0, n: P2 = [-u[1], u[0]];
  // `lado`: de qué lado de la línea (según n) queda lo acotado: hacia allí van las líneas auxiliares
  const lado = s === 0 ? -1 : Math.sign(-(n0[0] * s) * n[0] - (n0[1] * s) * n[1]) || -1;
  return { a: invertir ? b : a, b: invertir ? a : b, u, n, giro: (Math.atan2(u[1], u[0]) * 180) / Math.PI, lado };
}

export interface PlanoMuro {
  nombre: string;
  trazos: TrazoPlano[];
  barras: BarraPlano[];
  textos: TextoPlano[];
  cotas: CotaPlano[];
  /** Zonas achuradas con patrones de AutoCAD (terreno, solado, rellenos, concreto cortado): lib/patronesAchurado.ts. */
  achurados?: AchuradoPlano[];
  /** Solo la vista app: el relleno de un muro unido (sus paños juntos, una sola figura, sin borde); AutoCAD no lo dibuja. */
  rellenos?: { capa: CapaPlano; contornos: P2[][]; material?: MaterialRelleno }[];
  /** Caja que ocupa todo el plano (m): x0, y0, x1, y1. */
  caja: [number, number, number, number];
  /** Factor de textos y cotas respecto de los de una sección de muro (1:25); una zapata (1:50) usa 2. */
  escala?: number;
  /** Para el cuadro de placas: nombre, nivel, f'c y la caja sin los textos de encabezado. */
  ficha?: { label: string; nivel: string; fc: number; cuerpo: [number, number, number, number] };
}

/** Detalle típico o especificación (motor/detalles): su plano es el que se inserta en AutoCAD como un bloque. */
export interface DetalleTipico { clave: string; nombre: string; categoria: string; plano: PlanoMuro }

/** Alturas de texto por defecto del plano (m), las del motor (H_TXT_TITULO, H_TXT_GEN, H_TXT_DIM). */
export const H_TITULO = 0.095, H_TEXTO = 0.045, H_COTA = 0.045;
/** «SECCIÓN-A» de los cortes de vigas: 1.4 veces el texto (motor: H_TXT_GEN * 1.4). */
export const H_SUBTITULO = 0.063;
/** Rótulos de acero y estribos, datos de diseño (zapatas) y cotas de los elementos: 3/4 del texto (motor: H_TXT_ACERO). */
export const H_ACERO = 0.034;
/** Altura de cada tipo de texto (m, a escala 1). */
export const ALTURA_TEXTO: Record<TextoPlano["altura"], number> = { titulo: H_TITULO, subtitulo: H_SUBTITULO, texto: H_TEXTO, acero: H_ACERO, exponente: H_TEXTO * 0.55 };
/** Altura del texto de una cota (m, a escala 1). */
export const alturaCota = (c: Pick<CotaPlano, "detalle">): number => (c.detalle ? H_ACERO : H_COTA);
/** Marca oblicua de las cotas (m): ArrowheadSize del motor. */
export const MARCA_COTA = 0.025;
/** Líneas auxiliares de las cotas (m): hacia el objeto desde la línea de cota y hacia afuera (motor: 0.040 y 0.025). */
export const AUX_ADENTRO = 0.04, AUX_AFUERA = 0.025;
/** Trazo segmentado (HIDDEN a escala 0.15 en el motor): trazo y espacio (m). */
export const TRAZO_SEGMENTADO: [number, number] = [0.0953, 0.0476];
/** Eje de la viga (DASHED a escala 0.40 en el motor, como dibujar_eje_viga): trazo y espacio (m). */
export const TRAZO_EJE: [number, number] = [0.508, 0.1016];

const SEP_COTA = 0.12;          // de la sección a la primera fila de cotas (como cotas_seccion del motor)
const FILA_COTA = 0.15;         // entre filas de cotas
/** Las mismas separaciones de cotas para los demás planos (zapatas). */
export const SEP_COTA_PLANO = SEP_COTA, FILA_COTA_PLANO = FILA_COTA;
const INTERLINEA = 0.15;        // entre las líneas del título (como el cuadro de columnas)
const INTERLINEA_ROTULO = 0.075;
// Rótulos de las mallas (m): la guía sale CERCA de la cara de un hueco, el texto empieza a SEP_GUIA del final de su guía
// y, si choca, se aleja de a PASO_FILA. Aire alrededor de cada texto (entre textos) y de una guía ajena (no se confunde)
const CERCA = 0.07, SEP_GUIA = 0.02, PASO_FILA = 0.09, AIRE_TEXTO = 0.015, AIRE_GUIA = 0.04;
/** Texto de una cota: a esta distancia de su línea (TextPosition del motor; la vista: TEXTO_COTA). */
const TEXTO_COTA = 0.035;
export const R_BARRA_MIN = 0.006;      // radio mínimo de una barra dibujada (motor: circulo_cad)

const ancho = (t: string, h = H_TEXTO) => anchoRomans(t, h);
/** Texto con los caracteres que tienen las fuentes SHX de AutoCAD (romans.shx no trae «·» ni «²»). */
const textoCad = (t: string) => t.replace(/ · /g, " - ").replace(/²/g, "2");
const m = (v: number) => v / 100;
const sep = (s: number) => `@${formatoCota(s / 100)}`;

/** Elementos de borde: las zonas que se tocan (p. ej. las dos de una esquina en L) forman uno solo, con un rótulo. */
export function gruposBorde(sec: SeccionMuro): ZonaBordeMuro[][] {
  const zs = sec.zonas.filter((z) => z.poligono.length >= 3);
  const caja = (z: ZonaBordeMuro) => { const xs = z.poligono.map((q) => q[0]), ys = z.poligono.map((q) => q[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
  // Se tocan por un lado (las piernas de una L o T recortadas en la esquina) o se solapan
  const tocan = (a: ZonaBordeMuro, b: ZonaBordeMuro) => {
    const p = caja(a), q = caja(b);
    const dx = Math.min(p[2], q[2]) - Math.max(p[0], q[0]), dy = Math.min(p[3], q[3]) - Math.max(p[1], q[1]);
    return dx > -0.5 && dy > -0.5 && Math.max(dx, dy) > 2;
  };
  const grupo = zs.map((_, i) => i);
  const raizDe = (i: number): number => (grupo[i] === i ? i : (grupo[i] = raizDe(grupo[i])));
  zs.forEach((a, i) => zs.forEach((b, j) => { if (j > i && tocan(a, b)) grupo[raizDe(j)] = raizDe(i); }));
  const out = new Map<number, ZonaBordeMuro[]>();
  zs.forEach((z, i) => { const r = raizDe(i); out.set(r, [...(out.get(r) ?? []), z]); });
  return [...out.values()];
}

export type { ParteRotulo } from "./rotuloArmado";

/** Armado de un elemento de borde (una o varias zonas) en dos líneas, como los planos de detalle:
 *  «10Ø3/4" + 6Ø5/8"» (un solo texto) · «4□+1◁Ø3/8":1@.05,rto@.15 c/ext.» (compositor común, lib/rotuloArmado.ts). */
export function rotuloBorde(zs: ZonaBordeMuro[], sec: SeccionMuro): ParteRotulo[][] {
  const ids = new Set(zs.map((z) => z.id));
  const porD = new Map<string, number>();
  sec.barras.filter((b) => ids.has(b.zona)).forEach((b) => porD.set(b.d, (porD.get(b.d) ?? 0) + 1));
  const pz = zs.flatMap((z) => piezasDeZona(z, sec));
  const nE = pz.filter((q) => q.tipo === "E").length, nG = pz.filter((q) => q.tipo === "G").length;
  const z0 = zs[0], d = z0.d_estribo ?? '3/8"';
  const l1 = [...porD.entries()].sort((a, b) => diametroCm(b[0]) - diametroCm(a[0])).map(([dd, n]) => `${n}Ø${dd}`).join(" + ");
  const l2 = partesEstribos(nE, nG, `Ø${d}:1@.05,rto${sep(Math.min(...zs.map((z) => z.s_estribo ?? 12.5)))} c/ext.`);
  return [[l1 || `Ø${z0.d}`], l2];
}

type Lado = "arriba" | "abajo" | "izq" | "der";
/** Lo que señala un rótulo: un punto dentro del elemento de borde, las barras verticales de la malla (con círculos) o el
 *  acero horizontal (con una flecha). */
export type ObjetivoRotulo = { tipo: "punto"; p: P2 } | { tipo: "circulos"; ps: P2[]; r: number } | { tipo: "flecha"; p: P2 };
/** Dónde puede señalar el rótulo de una malla: el punto de la cara del paño de donde sale su guía y lo que señala;
 *  `lado`: sale por la otra cara (si en la suya no hay lugar). */
export interface OpcionRotulo { ancla: P2; objetivo: ObjetivoRotulo; lado?: Lado }
/** `cerca`: el rótulo va junto a su paño, en el hueco de la sección (malla de un alma con un lado libre hacia adentro).
 *  `opciones` (mallas): otras barras del mismo tramo, de la preferida a la menos, para que su texto y su guía no choquen;
 *  `tramo`: las dos mallas de un tramo se acomodan juntas. */
export interface RotuloArmado { lado: Lado; ancla: P2; lineas: ParteRotulo[][]; objetivo: ObjetivoRotulo; cerca?: boolean; opciones?: OpcionRotulo[]; tramo?: string }

// Fracción del tramo donde se prefiere señalar la malla vertical y la horizontal, y las demás en orden
const FRAC_V = [0.38, 0.28, 0.48, 0.18, 0.58, 0.68, 0.12, 0.78, 0.88], FRAC_H = [0.66, 0.76, 0.56, 0.86, 0.46, 0.36, 0.9, 0.26, 0.14];

/** Rótulos del armado de la sección (cm): cada elemento de borde y, en cada tramo del alma, la malla vertical y la
 *  horizontal, con el lado de la sección por donde salen. */
export function rotulosArmado(sec: SeccionMuro, fc: number, fy: number): RotuloArmado[] {
  const pts = sec.poligonos.flat();
  const cxS = (Math.min(...pts.map((q) => q[0])) + Math.max(...pts.map((q) => q[0]))) / 2;
  const cyS = (Math.min(...pts.map((q) => q[1])) + Math.max(...pts.map((q) => q[1]))) / 2;
  const horiz = (p: PanelMuro) => Math.abs(p.x2 - p.x1) >= Math.abs(p.y2 - p.y1);
  const ladoDe = (h: boolean, cx: number, cy: number): Lado => (h ? (cy >= cyS - 1e-6 ? "arriba" : "abajo") : (cx <= cxS + 1e-6 ? "izq" : "der"));
  const VEC: Record<Lado, P2> = { arriba: [0, 1], abajo: [0, -1], izq: [-1, 0], der: [1, 0] };
  const [x0S, x1S, y0S, y1S] = [Math.min(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[1]))];
  // Hueco de la sección: dentro de su caja y fuera del concreto (el interior de una L, T, C o U)
  const enHueco = ([x, y]: P2) => x > x0S && x < x1S && y > y0S && y < y1S && !sec.poligonos.some((pg) => dentroPoligono(pg, x, y));
  const ladoVec = (vx: number, vy: number): Lado => (Math.abs(vx) >= Math.abs(vy) ? (vx > 0 ? "der" : "izq") : (vy > 0 ? "arriba" : "abajo"));
  const out: RotuloArmado[] = [];
  gruposBorde(sec).forEach((zs) => {
    const pan = sec.paneles.find((p) => p.id === zs[0].panel);
    if (!pan) return;
    // El punto señalado: el centro de la zona más larga del grupo, un poco hacia el lado del rótulo
    const z = zs.reduce((m, q) => (q.largo > m.largo ? q : m), zs[0]);
    const cx = z.poligono.reduce((a, q) => a + q[0], 0) / z.poligono.length, cy = z.poligono.reduce((a, q) => a + q[1], 0) / z.poligono.length;
    const xs = zs.flatMap((q) => q.poligono.map((r) => r[0])), ys = zs.flatMap((q) => q.poligono.map((r) => r[1]));
    const gx = (Math.min(...xs) + Math.max(...xs)) / 2, gy = (Math.min(...ys) + Math.max(...ys)) / 2;
    // El lado más cercano por donde el borde sale de la sección (desde su zona) sin atravesar otro muro: el extremo libre
    // de un alma sale por su punta, no por el costado de toda la sección; a igual distancia, el de su paño
    const lejos = 1e4, libre = (b: P2) => sec.poligonos.reduce((n, pg) => n + pg.filter((q, i) => segmentosSeCruzan([cx, cy], b, q as P2, pg[(i + 1) % pg.length] as P2)).length, 0) <= 1;
    const salidas: [Lado, number, P2][] = [["arriba", y1S - Math.max(...ys), [cx, lejos]], ["abajo", Math.min(...ys) - y0S, [cx, -lejos]],
      ["izq", Math.min(...xs) - x0S, [-lejos, cy]], ["der", x1S - Math.max(...xs), [lejos, cy]]];
    const propio = ladoDe(horiz(pan), gx, gy);
    const lado = salidas.filter(([, , b]) => libre(b)).sort((p, q) => Math.round(p[1]) - Math.round(q[1]) || Number(q[0] === propio) - Number(p[0] === propio))[0]?.[0] ?? propio;
    out.push({ lado, ancla: [gx, gy], lineas: rotuloBorde(zs, sec), objetivo: { tipo: "punto", p: [cx, cy] } });
  });
  const mh = mallaHorizontal(sec, fc, fy);
  sec.paneles.forEach((p) => {
    const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L, nx = -uy, ny = ux;
    const xy = (u: number, o: number): P2 => [p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o];
    const cort = p.cortinas ?? 2;
    const oV = p.t / 2 - recMallaVertical(p);
    tramosMalla(sec, p).filter((t) => t.pos.length > 0).forEach((t) => {
      const mid = (t.u + t.v) / 2;
      const [mx, my] = xy(mid, 0);
      // Si el paño da a un hueco de la sección, los dos rótulos de su malla van ahí, junto a sus barras; si no, afuera
      const hueco = ([1, -1] as const).find((g) => enHueco(xy(mid, g * (p.t / 2 + 20))) && enHueco(xy(mid, g * (p.t / 2 + 45))));
      const cerca = hueco !== undefined;
      const lado = cerca ? ladoVec(nx * hueco, ny * hueco) : ladoDe(horiz(p), mx, my);
      const sgn = cerca ? hueco : Math.sign(VEC[lado][0] * nx + VEC[lado][1] * ny) || 1;
      // Malla vertical: una barra en cada cara, con su separación real; su rótulo sale por el lado opuesto al de la
      // horizontal, como los planos de detalle
      const opuesto: Record<Lado, Lado> = { arriba: "abajo", abajo: "arriba", izq: "der", der: "izq" };
      const real = t.pos.length > 1 ? (t.pos[t.pos.length - 1] - t.pos[0]) / (t.pos.length - 1) : p.s_malla_v ?? 20;
      const rV = diametroCm(p.d_malla_v ?? '3/8"') / 2 + 2;
      const barraV = (f: number) => t.pos.reduce((m, q) => (Math.abs(q - (t.u + f * (t.v - t.u))) < Math.abs(m - (t.u + f * (t.v - t.u))) ? q : m), t.pos[0]);
      // Opciones: las barras del tramo por su cara y, si no está en un hueco, por la otra (el plano decide)
      const caras = cerca ? [1] : [1, -1];
      const opV: OpcionRotulo[] = caras.flatMap((c) => [...new Set(FRAC_V.map(barraV))].map((sV): OpcionRotulo => ({
        ancla: xy(sV, c * (cerca ? sgn : -sgn) * p.t / 2), objetivo: { tipo: "circulos", ps: (cort >= 2 ? [oV, -oV] : [0]).map((o) => xy(sV, o)), r: rV },
        ...(c < 0 ? { lado } : {}),
      })));
      const tramo = `${p.id}:${Math.round(t.u)}`;
      out.push({ lado: cerca ? lado : opuesto[lado], ...opV[0], cerca, lineas: [[`Ø${p.d_malla_v ?? '3/8"'}${sep(Math.round(real * 2) / 2)}`]], opciones: opV, tramo });
      // Malla horizontal: la barra de la cara del rótulo, señalada con una flecha
      const barras = mh.filter((b) => b.panel === p.id).map((b) => b.puntos.map(([x, y]) => [(x - p.x1) * ux + (y - p.y1) * uy, (x - p.x1) * nx + (y - p.y1) * ny] as P2));
      const barraH = (sH: number, sgn: number): number | null => {
        let oH: number | null = null;
        for (const b of barras) {
          for (let k = 0; k + 1 < b.length; k++) {
            const [s1, o1] = b[k], [s2, o2] = b[k + 1];
            if ((s1 - sH) * (s2 - sH) > 0 || Math.abs(s2 - s1) < 1e-6) continue;
            const o = o1 + ((o2 - o1) * (sH - s1)) / (s2 - s1);
            if (oH === null || o * sgn > oH * sgn) oH = o;
          }
        }
        return oH;
      };
      const opH: OpcionRotulo[] = caras.flatMap((c) => FRAC_H.map((f): OpcionRotulo => {
        const sH = t.u + f * (t.v - t.u);
        return { ancla: xy(sH, c * sgn * p.t / 2), objetivo: { tipo: "flecha", p: xy(sH, barraH(sH, c * sgn) ?? 0) }, ...(c < 0 ? { lado: opuesto[lado] } : {}) };
      }));
      out.push({ lado, ...opH[0], cerca, lineas: [[`Ø${p.d_malla_h ?? '3/8"'}${sep(p.s_malla_h ?? 20)}`]], opciones: opH, tramo });
      // Grapas del alma (11.10.9): su propio rótulo, con flecha a una grapa del tramo, del mismo lado que la horizontal
      const gA = p.grapas_alma ?? "ninguna", conGrapa = (i: number) => gA === "continuas" || i % 2 === 0;
      const sGs = gA !== "ninguna" && cort >= 2 ? t.pos.filter((_, i) => conGrapa(i)) : [];
      if (sGs.length) {
        const cerca1 = (s: number) => sGs.reduce((m, q) => (Math.abs(q - s) < Math.abs(m - s) ? q : m), sGs[0]);
        const opG: OpcionRotulo[] = caras.flatMap((c) => [...new Set(FRAC_H.map((f) => cerca1(t.u + f * (t.v - t.u))))].map((sG): OpcionRotulo => ({
          ancla: xy(sG, c * sgn * p.t / 2), objetivo: { tipo: "flecha", p: xy(sG, 0) }, ...(c < 0 ? { lado: opuesto[lado] } : {}),
        })));
        out.push({ lado, ...opG[0], cerca, lineas: [[`grapas Ø${D_GRAPA_ALMA}${sep(sGrapasAlma(p))}${gA === "alternadas" ? " alternadas" : ""}`]], opciones: opG, tramo });
      }
    });
  });
  return out;
}

/** Acero longitudinal total por diámetro, del mayor al menor: «12Ø3/4" + 26Ø3/8"». */
export function textoAceroMuro(sec: SeccionMuro): string {
  const porD = new Map<string, number>();
  sec.barras.forEach((b) => porD.set(b.d, (porD.get(b.d) ?? 0) + 1));
  return [...porD.entries()].sort((a, b) => diametroCm(b[0]) - diametroCm(a[0])).map(([d, n]) => `${n}Ø${d}`).join(" + ");
}

/** Reparte rótulos sobre una línea (centros deseados y anchos) sin solaparlos, dentro de [lo, hi]. */
function repartir(centros: number[], anchos: number[], lo: number, hi: number, aire: number): number[] {
  const orden = centros.map((_, i) => i).sort((a, b) => centros[a] - centros[b]);
  const x = centros.slice();
  let fin = lo;
  for (const i of orden) { x[i] = Math.max(x[i], fin + anchos[i] / 2); fin = x[i] + anchos[i] / 2 + aire; }
  let ini = hi;
  for (const i of [...orden].reverse()) { x[i] = Math.min(x[i], ini - anchos[i] / 2); ini = x[i] - anchos[i] / 2 - aire; }
  return x;
}

/** Coordenadas distintas (cm), ordenadas. */
const unicos = (v: number[]) => [...v].sort((p, q) => p - q).filter((x, i, l) => i === 0 || x - l[i - 1] > 0.5);

/** Punto dentro de un polígono (regla del rayo). */
function dentroPoligono(pg: number[][], x: number, y: number): boolean {
  let d = false;
  for (let i = 0, j = pg.length - 1; i < pg.length; j = i++) {
    const [xi, yi] = pg[i], [xj, yj] = pg[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) d = !d;
  }
  return d;
}

// Geometría de los rótulos (m): cajas x0, y0, x1, y1 y segmentos
const inflar = (c: CajaRotulo, a: number): CajaRotulo => [c[0] - a, c[1] - a, c[2] + a, c[3] + a];
const solapan = (a: CajaRotulo, b: CajaRotulo) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const orient = (a: P2, b: P2, c: P2) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
/** ¿Se cruzan los segmentos ab y cd (sin contar los que solo se tocan en un extremo)? */
function segmentosSeCruzan(a: P2, b: P2, c: P2, d: P2): boolean {
  return orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0;
}
/** Distancia entre los segmentos ab y cd (0 si se cruzan). */
function distanciaSegmentos(a: P2, b: P2, c: P2, d: P2): number {
  if (segmentosSeCruzan(a, b, c, d)) return 0;
  const aSeg = (p: P2, q: P2, r: P2) => {
    const dx = r[0] - q[0], dy = r[1] - q[1], l2 = dx * dx + dy * dy;
    const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / l2));
    return Math.hypot(p[0] - q[0] - t * dx, p[1] - q[1] - t * dy);
  };
  return Math.min(aSeg(a, c, d), aSeg(b, c, d), aSeg(c, a, b), aSeg(d, a, b));
}
/** ¿El segmento ab pasa por la caja? */
function segmentoCortaCaja(a: P2, b: P2, c: CajaRotulo): boolean {
  const dentro = (p: P2) => p[0] > c[0] && p[0] < c[2] && p[1] > c[1] && p[1] < c[3];
  if (dentro(a) || dentro(b)) return true;
  const q: P2[] = [[c[0], c[1]], [c[2], c[1]], [c[2], c[3]], [c[0], c[3]]];
  return q.some((p, i) => segmentosSeCruzan(a, b, p, q[(i + 1) % 4]));
}
/** ¿La caja toca el polígono (un lado la cruza o un punto de ella cae dentro)? */
function cajaCortaPoligono(c: CajaRotulo, pg: P2[]): boolean {
  if (pg.some((p, i) => segmentoCortaCaja(p, pg[(i + 1) % pg.length], c))) return true;
  return ([[c[0], c[1]], [c[2], c[3]], [(c[0] + c[2]) / 2, (c[1] + c[3]) / 2]] as P2[]).some(([x, y]) => dentroPoligono(pg, x, y));
}

/** Distancia (cm) de un punto al contorno del concreto. */
function aContorno(sec: SeccionMuro, x: number, y: number): number {
  let d = Infinity;
  for (const pg of sec.poligonos) {
    for (let i = 0; i < pg.length; i++) {
      const [x1, y1] = pg[i], [x2, y2] = pg[(i + 1) % pg.length];
      const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
      const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / l2));
      d = Math.min(d, Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)));
    }
  }
  return d;
}


/** Plano de la sección de una placa. `fc`, `fy`: para el anclaje del acero horizontal y el rótulo del concreto (kgf/cm²). */
export function planoMuro(sec: SeccionMuro, nombre: { label: string; nivel: string }, fc: number, fy: number): PlanoMuro {
  const trazos: TrazoPlano[] = [], barras: BarraPlano[] = [], textos: TextoPlano[] = [], cotas: CotaPlano[] = [];
  const pts = sec.poligonos.flat();
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  const [xmin, xmax, ymin, ymax] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const aM = (q: number[]): P2 => [m(q[0]), m(q[1])];

  // Concreto y límites de los elementos de borde (los lados de cada zona que no están en el contorno)
  sec.poligonos.forEach((pg) => trazos.push({ capa: "concreto", rol: "contorno", puntos: pg.map(aM), cerrado: true, segmentado: false }));
  const vistos: string[] = [];
  sec.zonas.forEach((z) => {
    if (z.poligono.length < 3) return;
    z.poligono.forEach((q, i) => {
      const r = z.poligono[(i + 1) % z.poligono.length];
      if (Math.hypot(r[0] - q[0], r[1] - q[1]) < 0.5 || aContorno(sec, (q[0] + r[0]) / 2, (q[1] + r[1]) / 2) < 0.5) return;
      const clave = [q, r].map((p) => `${Math.round(p[0])},${Math.round(p[1])}`).sort().join("|");
      if (vistos.includes(clave)) return;
      vistos.push(clave);
      trazos.push({ capa: "concreto", rol: "limite", puntos: [aM(q), aM(r)], cerrado: false, segmentado: true });
    });
  });

  // Acero: estribos y grapas de los bordes, acero horizontal del alma y barras longitudinales
  sec.zonas.forEach((z) => piezasDeZona(z, sec).forEach((p) => trazos.push({
    capa: "acero", rol: p.tipo === "G" ? "grapa" : p.principal ? "estribo" : "estriboComp", puntos: p.puntos.map(aM), cerrado: false, segmentado: false,
    grosor: m(p.db),
  })));
  piezasAlma(sec).forEach((p) => trazos.push({ capa: "acero", rol: "grapa", puntos: p.puntos.map(aM), cerrado: false, segmentado: false, grosor: m(p.db) }));
  mallaHorizontal(sec, fc, fy).forEach((b) => trazos.push({ capa: "acero", rol: "horizontal", puntos: b.puntos.map(aM), cerrado: false, segmentado: false, grosor: m(b.db) }));
  sec.barras.forEach((b) => barras.push({ c: aM([b.x, b.y]), r: Math.max(R_BARRA_MIN, diametroCm(b.d) / 200) }));

  // Cotas: longitudes parciales (elementos de borde y alma) y totales, abajo y a la derecha
  const horiz = (p: PanelMuro) => Math.abs(p.x2 - p.x1) >= Math.abs(p.y2 - p.y1);
  const cortesX = [...xs], cortesY = [...ys];
  sec.zonas.forEach((z) => {
    const pan = sec.paneles.find((p) => p.id === z.panel);
    if (!pan || z.poligono.length < 3) return;
    (horiz(pan) ? cortesX : cortesY).push(...z.poligono.map((q) => (horiz(pan) ? q[0] : q[1])));
  });
  const ux = unicos(cortesX.filter((v) => v >= xmin - 0.5 && v <= xmax + 0.5));
  const uy = unicos(cortesY.filter((v) => v >= ymin - 0.5 && v <= ymax + 0.5));
  const filaH = ux.length > 2 ? 1 : 0, filaV = uy.length > 2 ? 1 : 0;
  const yC = m(ymin) - SEP_COTA, xC = m(xmax) + SEP_COTA;
  if (filaH) ux.slice(0, -1).forEach((x, i) => cotas.push({ vertical: false, a: m(x), b: m(ux[i + 1]), pos: yC, ref: m(ymin), texto: formatoCota(m(ux[i + 1] - x)), detalle: true }));
  cotas.push({ vertical: false, a: m(xmin), b: m(xmax), pos: yC - filaH * FILA_COTA, ref: m(ymin), texto: formatoCota(m(xmax - xmin)), detalle: true });
  if (filaV) uy.slice(0, -1).forEach((y, i) => cotas.push({ vertical: true, a: m(y), b: m(uy[i + 1]), pos: xC, ref: m(xmax), texto: formatoCota(m(uy[i + 1] - y)), detalle: true }));
  cotas.push({ vertical: true, a: m(ymin), b: m(ymax), pos: xC + filaV * FILA_COTA, ref: m(xmax), texto: formatoCota(m(ymax - ymin)), detalle: true });
  const yCT = m(ymax) + SEP_COTA;                                           // arriba: total y, bajo él, las zonas
  if (filaH) {
    ux.slice(0, -1).forEach((x, i) => cotas.push({ vertical: false, a: m(x), b: m(ux[i + 1]), pos: yCT, ref: m(ymax), texto: formatoCota(m(ux[i + 1] - x)), detalle: true }));
    cotas.push({ vertical: false, a: m(xmin), b: m(xmax), pos: yCT + FILA_COTA, ref: m(ymax), texto: formatoCota(m(xmax - xmin)), detalle: true });
  }
  const ySobreCotas = filaH ? yCT + FILA_COTA : m(ymax);
  const yBajoCotas = yC - filaH * FILA_COTA - 0.035 - H_ACERO / 2;          // borde inferior del texto de la última fila
  const xDerCotas = xC + filaV * FILA_COTA + 0.035 + H_ACERO / 2;

  // Rótulos: cada elemento de borde y la malla de cada tramo, del lado de la sección más cercano a lo que señalan. Nada se
  // encima: cada rótulo se ubica donde su texto no toca otro texto (rótulos y cotas) ni el concreto, y donde su guía no
  // cruza ningún texto; el texto va al lado del final de su guía, sin cruzarla
  const cxS = m((xmin + xmax) / 2);
  const aMetros = (o: ObjetivoRotulo): ObjetivoRotulo => (o.tipo === "circulos" ? { ...o, ps: o.ps.map((q) => [m(q[0]), m(q[1])] as P2), r: m(o.r) }
    : { ...o, p: [m(o.p[0]), m(o.p[1])] as P2 });
  const rotulos = rotulosArmado(sec, fc, fy).map((r): RotuloArmado => ({
    ...r, ancla: [m(r.ancla[0]), m(r.ancla[1])], objetivo: aMetros(r.objetivo),
    opciones: r.opciones?.map((o) => ({ ...o, ancla: [m(o.ancla[0]), m(o.ancla[1])] as P2, objetivo: aMetros(o.objetivo) })),
  }));
  const H = H_ACERO, pl = { textos, trazos };
  const cad = (l: ParteRotulo[]) => l.map((q) => (typeof q === "string" ? textoCad(q) : q));
  const anchoR = (r: RotuloArmado) => Math.max(...r.lineas.map((l) => anchoRotulo(cad(l), H)));
  // Lo ocupado: textos (con su aire) y guías ya dibujadas; el texto de cada cota, desde el comienzo
  const ocupadas: CajaRotulo[] = [], guias: [P2, P2][] = [], cajasRotulos: CajaRotulo[] = [];
  cotas.forEach((c) => {
    const w = ancho(c.texto, H_ACERO) / 2, med = (c.a + c.b) / 2, d = c.pos + (c.vertical || c.arriba ? TEXTO_COTA : -TEXTO_COTA);
    ocupadas.push(inflar(c.vertical ? [d - H_ACERO / 2, med - w, d + H_ACERO / 2, med + w] : [med - w, d - H_ACERO / 2, med + w, d + H_ACERO / 2], AIRE_TEXTO));
  });
  const guia = (puntos: P2[], cerrado = false) => trazos.push({ capa: "rotulos", rol: "guia", puntos, cerrado, segmentado: false });
  const escribir = (l: ParteRotulo[], x: number, y: number, alinear: "centro" | "izq" | "der") => {
    const c = rotuloEnPlano(pl, cad(l), x, y, H, alinear).caja;
    ocupadas.push(inflar(c, AIRE_TEXTO)); cajasRotulos.push(c);
  };
  /** Bloque de líneas: `y` es la línea base de la primera (la de arriba). */
  const bloque = (r: RotuloArmado, x: number, yPrimera: number, alinear: "centro" | "izq" | "der") =>
    r.lineas.forEach((l, k) => escribir(l, x, yPrimera - k * INTERLINEA_ROTULO, alinear));
  /** Barras señaladas por círculos, de la más cercana a `desde` a la más lejana. */
  const porCercania = (ps: P2[], desde: P2) => [...ps].sort((a, b) => Math.hypot(a[0] - desde[0], a[1] - desde[1]) - Math.hypot(b[0] - desde[0], b[1] - desde[1]));
  /** Tramo de la guía que llega desde `desde` (junto al texto) hasta lo que señala, sin entrar en los círculos. */
  const tramoGuia = (o: ObjetivoRotulo, desde: P2): [P2, P2] => {
    if (o.tipo !== "circulos") return [desde, o.p];
    const c = porCercania(o.ps, desde)[0], dx = c[0] - desde[0], dy = c[1] - desde[1], L = Math.hypot(dx, dy) || 1;
    return [desde, [c[0] - (dx / L) * o.r, c[1] - (dy / L) * o.r]];
  };
  /** Guía del rótulo hasta lo que señala, desde el punto `desde` (junto al texto). La de los círculos llega al más cercano
   *  y sigue de círculo en círculo, sin entrar en ellos. */
  const senalar = (r: RotuloArmado, desde: P2) => {
    const o = r.objetivo;
    if (o.tipo === "punto") {                                // borde: el rótulo va sobre él; guía solo si tuvo que correrse
      if (Math.abs(desde[0] - r.ancla[0]) > 0.25 || r.lado === "izq" || r.lado === "der") { guia([desde, o.p]); guias.push([desde, o.p]); }
      return;
    }
    const t = tramoGuia(o, desde);
    guia(t); guias.push(t);
    if (o.tipo === "flecha") {
      const dx = o.p[0] - desde[0], dy = o.p[1] - desde[1], L = Math.hypot(dx, dy) || 1, ex = dx / L, ey = dy / L;
      const lf = 0.028, af = 0.009;
      guia([o.p, [o.p[0] - ex * lf - ey * af, o.p[1] - ey * lf + ex * af], [o.p[0] - ex * lf + ey * af, o.p[1] - ey * lf - ex * af]], true);
      return;
    }
    const cs = porCercania(o.ps, desde);
    cs.slice(1).forEach((c, i) => {
      const a = cs[i], dx = c[0] - a[0], dy = c[1] - a[1], L = Math.hypot(dx, dy);
      if (L > 2 * o.r) guia([[a[0] + (dx / L) * o.r, a[1] + (dy / L) * o.r], [c[0] - (dx / L) * o.r, c[1] - (dy / L) * o.r]]);
    });
    cs.forEach((c) => guia(Array.from({ length: 16 }, (_, k) => [c[0] + o.r * Math.cos((k * Math.PI) / 8), c[1] + o.r * Math.sin((k * Math.PI) / 8)] as P2), true));
  };

  // Elementos de borde: arriba, sobre las cotas de arriba; abajo, bajo las de abajo; a los lados, el texto alineado
  // hacia la sección y su guía desde el borde del texto
  const grupo = (l: Lado) => rotulos.filter((r) => r.lado === l && r.objetivo.tipo === "punto");
  const yArriba = ySobreCotas + 0.12, yAbajo = yBajoCotas - 0.10, xIzq = m(xmin) - 0.12, xDer = xDerCotas + 0.10;
  const arriba = grupo("arriba"), xsA = repartir(arriba.map((r) => r.ancla[0]), arriba.map(anchoR), -1e9, 1e9, 0.10);
  arriba.forEach((r, i) => {
    bloque(r, xsA[i], yArriba + (r.lineas.length - 1) * INTERLINEA_ROTULO, "centro");
    senalar(r, [xsA[i], yArriba - 0.015]);
  });
  const abajo = grupo("abajo"), xsB = repartir(abajo.map((r) => r.ancla[0]), abajo.map(anchoR), -1e9, 1e9, 0.10);
  abajo.forEach((r, i) => {
    bloque(r, xsB[i], yAbajo, "centro");
    senalar(r, [xsB[i], yAbajo + H + 0.015]);
  });
  // A los lados, a la altura de su borde o lo más cerca de ella donde ni el bloque ni su guía tocan otro texto (la guía
  // cruza las cotas del costado: no su texto)
  (["izq", "der"] as const).forEach((lado) => grupo(lado).sort((p, q) => q.ancla[1] - p.ancla[1]).forEach((r) => {
    const x = lado === "izq" ? xIzq : xDer, xg = lado === "izq" ? xIzq + 0.02 : xDer - 0.02, alinear = lado === "izq" ? "der" : "izq";
    const n = r.lineas.length, sube = ((n - 1) / 2) * INTERLINEA_ROTULO - H / 2;
    let mejor: { costo: number; y: number } | null = null;
    for (const d of [0, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.2, 0.3, -0.3, 0.4, -0.4]) {
      const y = r.ancla[1] + d;
      const cajas = r.lineas.map((l, k) => inflar(componerRotulo(cad(l), x, y + sube - k * INTERLINEA_ROTULO, H, alinear).caja, AIRE_TEXTO));
      const costo = 1000 * cajas.reduce((c, b) => c + ocupadas.filter((q) => solapan(b, q)).length + guias.filter(([u, v]) => segmentoCortaCaja(u, v, b)).length, 0)
        + 1000 * ocupadas.filter((q) => segmentoCortaCaja([xg, y], r.objetivo.tipo === "punto" ? r.objetivo.p : r.ancla, inflar(q, AIRE_GUIA - AIRE_TEXTO))).length
        + 100 * Math.abs(d);
      if (!mejor || costo < mejor.costo) mejor = { costo, y };
      if (costo < 1e-9) break;
    }
    const y = mejor ? mejor.y : r.ancla[1];
    bloque(r, x, y + sube, alinear);
    senalar(r, [xg, y]);
  }));

  // Mallas del alma (primero las del hueco, que tienen menos lugar): de sus barras posibles y de las filas alejándose de
  // la cara, la primera donde nada choca. La guía sale perpendicular a la cara y el texto va a su lado. Las dos mallas
  // de un tramo se prueban en los dos órdenes y queda el que menos choca
  const conc = sec.poligonos.map((pg) => pg.map(aM));
  const enConcreto = (c: CajaRotulo) => conc.some((pg) => cajaCortaPoligono(c, pg));
  const cortesConcreto = (a: P2, b: P2) => conc.reduce((n, pg) => n + pg.filter((q, i) => segmentosSeCruzan(a, b, q, pg[(i + 1) % pg.length])).length, 0);
  type Eleccion = { costo: number; x: number; y: number; alinear: "izq" | "der"; E: P2; o: OpcionRotulo; caja: CajaRotulo; g: [P2, P2] };
  const elegir = (r: RotuloArmado): Eleccion | null => {
    const linea = cad(r.lineas[0]);
    let mejor: Eleccion | null = null;
    for (const [io, o] of (r.opciones ?? [{ ancla: r.ancla, objetivo: r.objetivo }]).entries()) {
      const lado = o.lado ?? r.lado, vertical = lado === "arriba" || lado === "abajo", dir = lado === "arriba" || lado === "der" ? 1 : -1;
      for (let k = 0; k < 4; k++) {
        for (const s of [1, -1]) {
          if (!vertical && k === 0 && s < 0) continue;
          // Final de la guía (a media altura del texto) y el texto a su lado
          let E: P2, x: number, alinear: "izq" | "der";
          if (vertical) {
            const yM = r.cerca ? o.ancla[1] + dir * (CERCA + H / 2 + k * PASO_FILA) : lado === "arriba" ? yArriba + H / 2 + k * PASO_FILA : yAbajo + H / 2 - k * PASO_FILA;
            E = [o.ancla[0], yM]; x = E[0] + s * SEP_GUIA; alinear = s > 0 ? "izq" : "der";
          } else {
            const xE = r.cerca ? o.ancla[0] + dir * CERCA : lado === "der" ? xDer - SEP_GUIA : xIzq + SEP_GUIA;
            E = [xE, o.ancla[1] + s * k * PASO_FILA]; x = xE + dir * SEP_GUIA; alinear = dir > 0 ? "izq" : "der";
          }
          const caja = componerRotulo(linea, x, E[1] - H / 2, H, alinear).caja, conAire = inflar(caja, AIRE_TEXTO);
          const g = tramoGuia(o.objetivo, E), lejos = inflar(caja, AIRE_GUIA);
          let costo = (o.lado ? 150 + (io % (r.opciones!.length / 2)) * 15 : io * 15) + k * 60 + (s < 0 ? 8 : 0);
          costo += 1000 * ocupadas.filter((q) => solapan(conAire, q)).length;
          costo += 1000 * guias.filter(([a, b]) => segmentoCortaCaja(a, b, lejos)).length;
          costo += 1000 * ocupadas.filter((q) => segmentoCortaCaja(g[0], g[1], inflar(q, AIRE_GUIA - AIRE_TEXTO))).length;
          costo += 100 * guias.filter(([a, b]) => segmentosSeCruzan(a, b, g[0], g[1])).length;
          costo += 300 * guias.filter(([a, b]) => distanciaSegmentos(a, b, g[0], g[1]) < AIRE_GUIA).length;   // dos guías juntas se confunden
          if (r.cerca && enConcreto(conAire)) costo += 1000;
          costo += 500 * Math.max(0, cortesConcreto(g[0], g[1]) - 1);       // la guía no atraviesa otro muro
          if (!mejor || costo < mejor.costo) mejor = { costo, x, y: E[1] - H / 2, alinear, E, o, caja, g };
        }
      }
    }
    return mejor;
  };
  const fijar = (r: RotuloArmado, e: Eleccion) => { escribir(r.lineas[0], e.x, e.y, e.alinear); senalar({ ...r, ...e.o, lado: e.o.lado ?? r.lado }, e.E); };
  /** Costo de colocar los rótulos en ese orden (cada uno con lo que dejaron los anteriores), sin dibujarlos. */
  const probar = (rs: RotuloArmado[]): number => {
    const n0 = ocupadas.length, g0 = guias.length;
    let total = 0;
    rs.forEach((r) => { const e = elegir(r); if (!e) return; total += e.costo; ocupadas.push(inflar(e.caja, AIRE_TEXTO)); guias.push(e.g); });
    ocupadas.length = n0; guias.length = g0;
    return total;
  };
  const mallas = rotulos.filter((r) => r.objetivo.tipo !== "punto").sort((a, b) => Number(!!b.cerca) - Number(!!a.cerca));
  const tramos = new Map<string, RotuloArmado[]>();
  mallas.forEach((r) => tramos.set(r.tramo ?? "", [...(tramos.get(r.tramo ?? "") ?? []), r]));
  tramos.forEach((rs) => {
    const orden = rs.length > 1 && probar([...rs].reverse()) < probar(rs) ? [...rs].reverse() : rs;
    orden.forEach((r) => { const e = elegir(r); if (e) fijar(r, e); });
  });

  // Título, acero y concreto, centrados sobre la sección y por encima de sus rótulos (como el cuadro de columnas)
  const yBase = Math.max(ySobreCotas + 0.30, ...cajasRotulos.map((c) => c[3] + 0.175));
  const titulo = nombre.nivel && nombre.nivel !== NIVEL_DIBUJO ? `PLACA ${nombre.label} (${nombre.nivel})` : `PLACA ${nombre.label}`, acero = textoAceroMuro(sec), concreto = `f'c = ${Math.round(fc)} kgf/cm²`;
  textos.push({ capa: "rotulos", texto: concreto, p: [cxS, yBase], altura: "texto", alinear: "centro", encabezado: true });
  textos.push({ capa: "rotulos", texto: acero, p: [cxS, yBase + INTERLINEA], altura: "acero", alinear: "centro", encabezado: true });
  textos.push({ capa: "titulos", texto: titulo, p: [cxS, yBase + 2 * INTERLINEA], altura: "titulo", alinear: "centro", encabezado: true });

  // Caja de todo el plano (los textos, con su ancho estimado)
  // Caja de todo el plano (los textos, con su ancho estimado) y la del cuerpo, sin el encabezado (cuadro de placas)
  const cajaDe = (conEncabezado: boolean): [number, number, number, number] => {
    const cajaX: number[] = [m(xmin), m(xmax), xDerCotas], cajaY: number[] = [m(ymin), m(ymax), yBajoCotas];
    trazos.forEach((t) => t.puntos.forEach(([x, y]) => { cajaX.push(x); cajaY.push(y); }));
    textos.filter((t) => conEncabezado || !t.encabezado).forEach((t) => {
      const h = ALTURA_TEXTO[t.altura], w = ancho(t.texto, h);
      const x0 = t.alinear === "centro" ? t.p[0] - w / 2 : t.alinear === "izq" ? t.p[0] : t.p[0] - w;
      const y0 = t.alinear === "centro" ? t.p[1] - h / 2 : t.p[1];
      cajaX.push(x0, x0 + w); cajaY.push(y0, y0 + h);
    });
    return [Math.min(...cajaX), Math.min(...cajaY), Math.max(...cajaX), Math.max(...cajaY)];
  };
  const nivel = nombre.nivel && nombre.nivel !== NIVEL_DIBUJO ? nombre.nivel : "";
  return { nombre: titulo, trazos, barras, textos, cotas, caja: cajaDe(true),
    ficha: { label: nombre.label, nivel, fc: Math.round(fc), cuerpo: cajaDe(false) } };
}
