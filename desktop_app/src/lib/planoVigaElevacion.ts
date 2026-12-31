// El armado de una viga en elevación y sus secciones, exactamente como el plano de vigas del DETALLADOR
// (motor/cad/autocad_continuo_engine.py), sobre un lienzo de primitivas: lo usan el pórtico (lib/planoPortico.ts) y la
// viga de cimentación (lib/planoVigaCimentacion.ts), así los tres planos se ven iguales.
//
// - Barras: la polilínea de cada barra con sus ganchos (payload.barras_despiece), sin guías ni flechas. Las corridas
//   llevan su rótulo «2Ø5/8"» en cada tramo, fuera de la viga; cada bastón, pegado a su barra sobre el tramo libre
//   (motor/cad/rotulos.py).
// - Estribos en elevación (capa de estribos) y su rótulo por tramo «1□Ø3/8":1@.05,10@.10,RTO.@.20 C/EXT.» (compositor
//   común, lib/rotuloArmado.ts), bajo las cotas de bastones inferiores; si se montaría sobre el del tramo vecino, una fila
//   más abajo.
// - Cotas de bastones: cadenas desde la cara del apoyo (filas cada .12), texto arriba en las superiores y abajo en las
//   inferiores, con la línea de referencia segmentada hasta el extremo de la barra.
// - Eje de la viga a media altura de cada tramo, interrumpido por las vigas que cruzan (achuradas).
// - Secciones: concreto (con alas y losa si h > .20), estribo redondeado con su gancho, barras del color de su
//   diámetro, cotas como las de columnas y «SECCIÓN-A» subrayado.
import { subidaTramo } from "../engine/perfilViga";
import { formatoCota } from "./geometria";
import type { Lienzo } from "./lienzoPlano";
import type { P2 } from "./piezasTransversales";
import { H_ACERO } from "./planoMuro";
import { diametroCm } from "./piezasMuro";
import { ganchoEstribo } from "./seccionDibujo";
import type { Cota, EstriboRender, PayloadDiseno, SeccionTransversal } from "../types/beamDTO";
import { anchoRomans } from "./fuenteRomans";
import { ESTRIBO, anchoRotulo, rotuloEnPlano, type ParteRotulo } from "./rotuloArmado";
import { restoEstribos, sufijoEstribos } from "../engine/capacidad";

/** Lo que el plano necesita de un payload de viga (el de una viga de cimentación se arma con lo mismo). */
export type ArmadoPlano = Pick<PayloadDiseno, "apoyos_render" | "tramos_render" | "barras_despiece" | "estribos_render" | "estribos_apoyos" | "piel_render" | "suspensiones"> & {
  geometria_global: Pick<PayloadDiseno["geometria_global"], "altura_maxima" | "y_fondo_min">;
  cotas: { bastones: Cota[] };
  vigas_cruzadas?: PayloadDiseno["vigas_cruzadas"];
};

/** Del payload (x desde la cara exterior del primer apoyo, y desde el fondo) al plano. `x` puede invertir el sentido. */
export interface Ubicacion { x: (x: number) => number; y: (y: number) => number }

export const ALA_SECCION = 0.25, LOSA_SECCION = 0.20;   // m: alas y losa representativa en los cortes

/** Espesor de la losa a cada lado de una sección (m; 0 sin ala): el del modelo (agregar_losas) o, si no se conoce, la
 *  representativa en vigas de piso (h > .20). Donde la losa no es más delgada que la viga (chata) no hay ala. */
export function losasSeccion(s: SeccionTransversal): [number, number] {
  const rep = s.h > LOSA_SECCION ? LOSA_SECCION : 0;
  return [s.losa_izq ?? rep, s.losa_der ?? rep].map((t) => (t > 0 && t < s.h - 0.005 ? t : 0)) as [number, number];
}

/** Contorno de la sección con su losa a cada lado (en T, en L o rectangular), con el origen en la esquina inferior
 *  izquierda del alma. Como _contorno_con_losa del motor. */
export function contornoConLosa(b: number, h: number, [ti, td]: [number, number], ala = ALA_SECCION): number[][] {
  return [[0, 0], [b, 0], ...(td ? [[b, h - td], [b + ala, h - td], [b + ala, h]] : [[b, h]]), ...(ti ? [[-ala, h], [-ala, h - ti], [0, h - ti]] : [[0, h]])];
}
const SEP_SECCIONES = 0.45;                              // m entre secciones

// ------------------------------------------------------------------------------------------- rótulos de bastones
const GAP = 0.012, PASO_NIVEL = 0.052, FRACCIONES = [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9];
type Caja = [number, number, number, number];
interface Rotulo { id: string; rangos: [number, number][]; yBarra: number; abajo: boolean; ancho: number; alto: number }
interface LineaBarra { id: string; x0: number; x1: number; y: number }

/** motor/cad/rotulos.ubicar_rotulos_barras (m, y hacia arriba): centro del texto de cada bastón. */
function ubicarRotulos(rotulos: Rotulo[], lineas: LineaBarra[], ocupadas: Caja[]): Map<string, P2> {
  const res = new Map<string, P2>();
  const libre = (r: Rotulo) => r.rangos.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);
  [...rotulos].sort((p, q) => libre(p) - libre(q)).forEach((r) => {
    let mejor: { costo: number; p: P2; caja: Caja } | null = null;
    const rangos = r.rangos.length ? r.rangos : [[0, 0] as [number, number]];
    buscar: for (const [lado, castigo] of [[r.abajo ? -1 : 1, 0], [r.abajo ? 1 : -1, 40]] as const) {
      for (let nivel = 0; nivel < 3; nivel++) {
        const yIni = lado < 0 ? r.yBarra - GAP - r.alto - nivel * PASO_NIVEL : r.yBarra + GAP + nivel * PASO_NIVEL;
        for (const [a, b] of rangos) {
          for (const f of FRACCIONES) {
            const x = b - a > r.ancho ? Math.min(b - r.ancho / 2, Math.max(a + r.ancho / 2, a + (b - a) * f)) : (a + b) / 2;
            const caja: Caja = [x - r.ancho / 2 - 0.004, yIni - 0.004, x + r.ancho / 2 + 0.004, yIni + r.alto + 0.004];
            const choques = ocupadas.filter(([x0, y0, x1, y1]) => x0 < caja[2] && caja[0] < x1 && y0 < caja[3] && caja[1] < y1).length;
            const cruces = lineas.filter((l) => l.id !== r.id && caja[1] < l.y && l.y < caja[3] && l.x0 < caja[2] && caja[0] < l.x1).length;
            const costo = choques * 1000 + cruces * 300 + castigo + nivel * 60 + Math.abs(f - 0.5) * 10;
            if (!mejor || costo < mejor.costo) mejor = { costo, p: [x, yIni + r.alto / 2], caja };
            if (costo < 1) break buscar;
          }
        }
      }
    }
    if (mejor) { ocupadas.push(mejor.caja); res.set(r.id, mejor.p); }
  });
  return res;
}

// ------------------------------------------------------------------------------------------- textos del plano
/** «Ø3/8":1@.05,10@.10,rto@.20 c/ext.» del plano (el mismo formato en vigas, columnas, placas y cimentación): autocad_engine.dibujar_rotulo_estribos.
 *  Editados: «…,6@.20 desde izq.» con el resto de cantidad fija y la distribución contada solo desde la izquierda. */
export function textoEstribosPlano(e: Pick<EstriboRender, "diametro" | "s1" | "So" | "n_confinados" | "Snc" | "n_transicion" | "S_transicion" | "solo_izquierda" | "n_resto">): string {
  const d = e.diametro.replace(/[Øø"]/g, "").trim();
  const trans = (e.n_transicion ?? 0) > 0 ? `${e.n_transicion}@${formatoCota(e.S_transicion ?? 0)},` : "";
  const conf = e.n_confinados > 0 ? `${e.n_confinados}@${formatoCota(e.So)},` : "";
  return `Ø${d}":1@${formatoCota(e.s1)},${conf}${trans}${restoEstribos(e)} ${sufijoEstribos(e)}`;
}

/** Partes del rótulo de estribos: «1», el □ con su gancho y la distribución (lib/rotuloArmado.ts). */
const partesEstribosViga = (texto: string, n = 1): ParteRotulo[] => [`${n}`, ESTRIBO, texto];

/** Rótulo de estribos centrado en xc con la línea base en y: «1□Ø3/8":1@.05,…» con el compositor común. */
export function rotuloEstribosPlano(L: Lienzo, xc: number, y: number, texto: string, n = 1): void {
  rotuloEnPlano(L.p, partesEstribosViga(texto, n), xc, y, L.HA, "centro");
}

/** «VIGA Eje B (0.30x0.60) (T1)» → «VIGA-B (.30x.60) - TECHO 1° PISO (EJE B)», como el título del plano de vigas. */
export function tituloViga(nombre: string, niveles: string[] = []): string {
  const m = /^\s*VIGA\s+(?:Eje\s+)?(\S+)\s*\((\d*\.?\d+)x(\d*\.?\d+)\)\s*\((.+)\)\s*$/i.exec(nombre ?? "");
  if (!m) return nombre;
  const [, eje, b, h, nivel] = m;
  const piso = niveles.includes(nivel) ? `TECHO ${niveles.indexOf(nivel) + 1}° PISO` : nivel;
  return `VIGA-${eje} (${formatoCota(Number(b))}x${formatoCota(Number(h))}) - ${piso} (EJE ${eje})`;
}

/** Letra de cada corte: los iguales (sección y armado) comparten letra; `claves` sigue la cuenta entre vigas. */
export function letraSeccion(s: SeccionTransversal, claves: Map<string, string>): string {
  const k = JSON.stringify([Math.round(s.b * 1000), Math.round(s.h * 1000), s.texto_superior, s.texto_inferior, s.texto_piel]);
  let l = claves.get(k);
  if (!l) { const n = claves.size; l = n < 26 ? String.fromCharCode(65 + n) : `A${n - 25}`; claves.set(k, l); }
  return l;
}

/** Filas de cotas de bastones inferiores (la mayor fila usada): el rótulo de estribos y el título van debajo. */
export const filasInferiores = (a: ArmadoPlano) => Math.max(0, ...a.cotas.bastones.filter((c) => c.cara === "inf").map((c) => c.fila ?? 0));
/** Línea base de la primera fila de rótulos de estribos (payload): bajo el texto de la última fila de cotas de bastones
 *  inferiores (fila f: línea en yF − .30 − .12·f, texto debajo), con aire; sin esas cotas, a .32 del fondo. Motor:
 *  autocad_continuo_engine.y_rotulo_estribos. */
export const yRotuloEstribos = (a: ArmadoPlano) =>
  a.geometria_global.y_fondo_min - 0.32 - (a.cotas.bastones.some((c) => c.cara === "inf") ? 0.13 + 0.12 * filasInferiores(a) : 0);
/** Entre filas de rótulos de estribos (m) y aire entre los de dos tramos. */
export const FILA_ESTRIBOS = 0.09, AIRE_ESTRIBOS = 0.10;
/** Fila de cada rótulo de estribos (en el orden de estribos_render; −1 sin rótulo): centrado en su tramo, baja una fila
 *  si se montaría sobre el de otro tramo (tramos cortos). `x`: del payload al plano; `h`: altura de letra. */
export function filasRotulosEstribos(a: ArmadoPlano, x: (x: number) => number, h: number): number[] {
  const usadas: [number, number, number][] = [];
  return a.estribos_render.map((e) => {
    const t = a.tramos_render[e.tramo_idx];
    if (!t || !e.x_estribos.length) return -1;
    const xc = x(0.5 * (t.x_inicio + t.x_fin)), w = anchoRotulo(partesEstribosViga(textoEstribosPlano(e)), h) / 2 + AIRE_ESTRIBOS / 2;
    let f = 0;
    while (usadas.some(([g, x0, x1]) => g === f && x0 < xc + w && xc - w < x1)) f++;
    usadas.push([f, xc - w, xc + w]);
    return f;
  });
}

/** Estribos de suspensión (E.060 11.5.8): rectángulo que los envuelve (5 cm a los lados; arriba y abajo sobresale
 *  .06 de la viga, o .01 si cruzaría el rótulo de una corrida) y el centro de su rótulo, pegado debajo o, si chocaría,
 *  a un lado (payload, m). Motor: autocad_continuo_engine.geometria_suspension. */
export function geometriaSuspension(s: NonNullable<ArmadoPlano["suspensiones"]>[number], H: number, yF: number, ancho: number, h: number,
                                    ocupadas: [number, number, number, number][], refs: number[] = []) {
  const x0 = Math.min(...s.x_estribos) - 0.05, x1 = Math.max(...s.x_estribos) + 0.05;
  const cruza = (y: number) => ocupadas.some(([a, b, c, d]) => a < x1 && x0 < c && b <= y && y <= d);
  const y1 = cruza(H + 0.06) ? H + 0.01 : H + 0.06, y0 = cruza(yF - 0.06) ? yF - 0.01 : yF - 0.06;
  const caja = (xc: number, yt: number): [number, number, number, number] => [xc - ancho / 2, yt - h / 2, xc + ancho / 2, yt + h / 2];
  // Sin encimarse a otro rótulo ni cruzar las líneas de referencia de las cotas de bastones inferiores (`refs`)
  const libre = (q: [number, number, number, number]) => !ocupadas.some(([a, b, c, d]) => a < q[2] && q[0] < c && b < q[3] && q[1] < d)
    && !refs.some((x) => q[0] - 0.02 < x && x < q[2] + 0.02);
  const xm = (x0 + x1) / 2;
  const xs = [xm, x1 + 0.03 + ancho / 2, x0 - 0.03 - ancho / 2, ...refs.flatMap((x) => [x + 0.03 + ancho / 2, x - 0.03 - ancho / 2])];
  const opciones = [0, FILA_ESTRIBOS].flatMap((dy) => xs.map((xc) => [xc, dy]))
    .sort((p, q) => Math.abs(p[0] - xm) - Math.abs(q[0] - xm) || p[1] - q[1]).map(([xc, dy]) => caja(xc, y0 - 0.03 - h / 2 - dy));
  const q = opciones.find(libre) ?? opciones[0];
  return { rect: [x0, y0, x1, y1] as [number, number, number, number], caja: q, texto: [(q[0] + q[2]) / 2, (q[1] + q[3]) / 2] as P2 };
}
/** Más alto que llegan las cotas de bastones superiores (payload). */
export const yCotasSuperiores = (a: ArmadoPlano, ySupMin = -Infinity) =>
  Math.max(a.geometria_global.altura_maxima + 0.30, ySupMin) + 0.12 * Math.max(-1, ...a.cotas.bastones.filter((c) => c.cara === "sup").map((c) => c.fila ?? 0));

// ------------------------------------------------------------------------------------------- elevación
/** Barras, rótulos, estribos, cotas de bastones, eje y vigas que cruzan de una viga, ubicados con `M`. `soloAcero`: solo
 *  barras y estribos (la viga de cimentación en el pórtico: su detalle va aparte). `cimentacion`: el detalle de una viga
 *  de cimentación, como los planos de referencia: sin eje y con el rótulo de cada corrida dentro de la viga, pegado a su
 *  barra (abajo y a los lados va el solado o el tecnopor). `ySupMin` (payload): las cotas de bastones superiores no bajan de
 *  ahí (sobre el falso piso de la viga de cimentación cercana al NPT). Devuelve la línea base (en el plano) de la fila más baja de
 *  rótulos de estribos: el título va debajo. */
export function armadoVigaPlano(L: Lienzo, a: ArmadoPlano, M: Ubicacion, soloAcero = false, cimentacion = false, ySupMin = -Infinity): number {
  const H = a.geometria_global.altura_maxima, yF = a.geometria_global.y_fondo_min, h = H_ACERO * (L.p.escala ?? 1);   // rótulos de acero
  const P = ([x, y]: number[]): P2 => [M.x(x), M.y(y)];
  if (soloAcero) {
    a.barras_despiece.forEach((b) => L.linea("acero", "barra", b.geometria_svg.map(P), { grosor: diametroM(b.diametro) }));
    a.estribos_render.forEach((e) => e.x_estribos.forEach((x) => L.linea("estribos", "estribo", [P([x, e.y_inferior]), P([x, e.y_superior])], { grosor: diametroM(e.diametro) })));
    return M.y(yRotuloEstribos(a));
  }
  // Vigas que cruzan: contorno con achurado
  (a.vigas_cruzadas ?? []).forEach((c) => {
    const pts = c.contorno.map(([x, prof]) => P([x, H - prof]));
    L.linea("concreto", "contorno", pts, { cerrado: true });
    L.achurar("vigaCortada", [pts]);
  });
  // Eje a media altura de cada tramo, interrumpido por las vigas que cruzan
  const cruces = (a.vigas_cruzadas ?? []).map((c) => [Math.min(...c.contorno.map((q) => q[0])), Math.max(...c.contorno.map((q) => q[0]))]).sort((p, q) => p[0] - q[0]);
  if (!cimentacion) a.tramos_render.forEach((t) => {
    const y = (x: number) => 0.5 * (H + t.y_fondo + subidaTramo(t, x));
    let x = t.x_inicio;
    cruces.forEach(([x0, x1]) => {
      if (x1 <= t.x_inicio || x0 >= t.x_fin) return;
      if (x0 > x) L.linea("eje", "guia", [P([x, y(x)]), P([x0, y(x0)])]);
      x = Math.max(x, x1);
    });
    if (x < t.x_fin) L.linea("eje", "guia", [P([x, y(x)]), P([t.x_fin, y(t.x_fin)])]);
  });
  // Barras y sus rótulos (en coordenadas del payload; el texto se lleva al plano)
  const ocupadas: Caja[] = [], lineas: LineaBarra[] = [], bastones: { r: Rotulo; t: string }[] = [];
  a.barras_despiece.forEach((b) => {
    L.linea("acero", "barra", b.geometria_svg.map(P), { grosor: diametroM(b.diametro) });
    const sup = b.cara === "sup", yB = b.geometria_svg[b.gancho_inicio > 0 ? 1 : 0][1];
    lineas.push({ id: b.id_barra, x0: b.x_inicio, x1: b.x_fin, y: yB });
    const t = `${b.cantidad}Ø${b.diametro}`, ancho = anchoRomans(t, h) + 0.02;
    if (b.tipo.startsWith("CORRIDA") && cimentacion) {
      // Un rótulo por tramo, dentro de la viga junto a su barra (la superior por debajo, la inferior por encima), sin
      // cruzar otra barra: se ubica con los de bastones
      a.tramos_render.forEach((tr, i) => {
        if (b.x_inicio > tr.x_inicio + 1e-6 || b.x_fin < tr.x_fin - 1e-6) return;
        bastones.push({ r: { id: `${b.id_barra}#${i}`, rangos: [[tr.x_inicio, tr.x_fin]], yBarra: yB, abajo: sup, ancho, alto: h }, t });
      });
      return;
    }
    if (b.tipo.startsWith("CORRIDA")) {
      a.tramos_render.forEach((tr) => {
        if (b.x_inicio > tr.x_inicio + 1e-6 || b.x_fin < tr.x_fin - 1e-6) return;
        const xc = 0.5 * (tr.x_inicio + tr.x_fin), yt = sup ? H + 0.08 : yF - 0.08 - h;
        L.texto("rotulos", t, P([xc, yt]), "centro", "acero");
        ocupadas.push([xc - ancho / 2, yt - h / 2, xc + ancho / 2, yt + h / 2]);
      });
      return;
    }
    const ap = b.apoyo_idx !== null ? a.apoyos_render[b.apoyo_idx] : null;
    const rangos: [number, number][] = ap ? ([[ap.x_fin, b.x_fin], [b.x_inicio, ap.x_inicio]] as [number, number][]).filter(([p, q]) => q - p > 0.05) : [[b.x_inicio, b.x_fin]];
    bastones.push({ r: { id: b.id_barra, rangos: rangos.length ? rangos : [[b.x_inicio, b.x_fin]], yBarra: yB, abajo: sup, ancho, alto: h }, t });
  });
  // Acero de piel: sus líneas son obstáculos y su rótulo se acomoda con los de bastones (ninguno se encima)
  (a.piel_render ?? []).forEach((q, k) => {
    const t = a.tramos_render[q.tramo_idx];
    if (!t) return;
    q.ys.forEach((y, i) => lineas.push({ id: `PIEL_${k}_${y}`, x0: q.rangos[i][0], x1: q.rangos[i][1], y }));
    const texto = q.texto.replace(/ø/g, "Ø");
    bastones.push({ r: { id: `PIEL_${k}`, rangos: [[Math.max(t.x_inicio, q.rangos[q.ys.length - 1][0]), Math.min(t.x_fin, q.rangos[q.ys.length - 1][1])]], yBarra: q.ys[q.ys.length - 1], abajo: false, ancho: anchoRomans(texto, h) + 0.02, alto: h }, t: texto });
  });
  // Estribos de suspensión: rectángulo entrecortado y fino (capa de ejes, cian) y su rótulo pegado, antes que los de bastones
  (a.suspensiones ?? []).forEach((s) => {
    const refs = a.cotas.bastones.filter((c) => c.cara === "inf" && c.x_ref !== undefined).map((c) => c.x_ref!);
    const g = geometriaSuspension(s, H, yF, anchoRomans(s.texto, h) + 0.02, h, ocupadas, refs);
    const [x0, y0, x1, y1] = g.rect;
    L.linea("eje", "guia", [P([x0, y0]), P([x1, y0]), P([x1, y1]), P([x0, y1])], { cerrado: true, segmentado: true });
    L.texto("rotulos", s.texto, P(g.texto), "centro", "acero");
    ocupadas.push(g.caja);
  });
  const ubicados = ubicarRotulos(bastones.map((q) => q.r), lineas, ocupadas);
  bastones.forEach(({ r, t }) => { const u = ubicados.get(r.id); if (u) L.texto("rotulos", t, P(u), "centro", "acero"); });
  // Estribos y su rótulo bajo las cotas inferiores (una fila más abajo si se montaría sobre el del tramo vecino)
  const yEst = M.y(yRotuloEstribos(a)), filas = filasRotulosEstribos(a, M.x, h);
  a.estribos_render.forEach((e, i) => {
    const t = a.tramos_render[e.tramo_idx];
    e.x_estribos.forEach((x) => L.linea("estribos", "estribo", [P([x, e.y_inferior + (t ? subidaTramo(t, x) : 0)]), P([x, e.y_superior])], { grosor: diametroM(e.diametro) }));
    if (t && filas[i] >= 0) rotuloEstribosPlano(L, M.x(0.5 * (t.x_inicio + t.x_fin)), yEst - FILA_ESTRIBOS * filas[i], textoEstribosPlano(e));
  });
  // Estribos de suspensión donde llega una viga secundaria (E.060 11.5.8), en la capa de estribos
  (a.suspensiones ?? []).forEach((s) => s.x_estribos.forEach((x) => L.linea("estribos", "estribo", [P([x, s.y_inferior + (a.tramos_render[s.tramo_idx] ? subidaTramo(a.tramos_render[s.tramo_idx], x) : 0)]), P([x, s.y_superior])], { grosor: diametroM(s.diametro) })));
  // Acero de piel de cada tramo (lib/pielViga.ts): sus líneas (el rótulo va con los de bastones)
  (a.piel_render ?? []).forEach((q) => {
    q.ys.forEach((y, i) => L.linea("acero", "barra", [P([q.rangos[i][0], y]), P([q.rangos[i][1], y])]));
  });
  // Dentro de las placas de apoyo largas: sus estribos y el rótulo en dos líneas bajo la viga (lib/estribosApoyo.ts)
  (a.estribos_apoyos ?? []).forEach((ea) => {
    ea.x_estribos.forEach((x) => L.linea("estribos", "estribo", [P([x, ea.y_inferior]), P([x, ea.y_superior])], { grosor: diametroM(ea.diametro) }));
    const ap = a.apoyos_render[ea.apoyo_idx], xc = M.x(0.5 * (ap.x_inicio + ap.x_fin)), y1 = M.y(yF - 0.10 - h);
    rotuloEstribosPlano(L, xc, y1, ea.lineas[0]);
    rotuloEnPlano(L.p, [ea.lineas[1]], xc, y1 - FILA_ESTRIBOS, L.HA, "centro");
  });
  // Cotas de bastones desde la cara del apoyo, con su línea de referencia hasta el extremo de la barra
  a.cotas.bastones.forEach((c) => {
    const sup = c.cara === "sup", yC = sup ? Math.max(H + 0.30, ySupMin) + 0.12 * (c.fila ?? 0) : yF - 0.30 - 0.12 * (c.fila ?? 0);
    const xa = M.x(c.x1), xb = M.x(c.x2);
    L.p.cotas.push({ vertical: false, a: Math.min(xa, xb), b: Math.max(xa, xb), pos: M.y(yC), ref: M.y(sup ? H : yF), texto: formatoCota(c.valor), ...(sup ? { arriba: true } : {}) });
    if (c.x_ref !== undefined && c.y_ref !== undefined) L.linea("cotas", "guia", [P([c.x_ref, c.y_ref]), P([c.x_ref, yC])], { segmentado: true });
  });
  return yEst - FILA_ESTRIBOS * Math.max(0, ...filas);
}

// ------------------------------------------------------------------------------------------- secciones
/** Una sección con el ala izquierda desde `xIzq` y su cara superior en `yTop` (como dibujar_secciones); `losa`: con alas y
 *  losa si h > .20 (vigas de piso); `debajo`: lo que va bajo la sección (solado); `resumen`: todo su acero («6Ø3/4"»)
 *  entre la cota del ancho y el título, como en los cortes de cimentación. Devuelve el borde derecho que ocupa. */
export function seccionVigaPlano(L: Lienzo, xIzq: number, yTop: number, s: SeccionTransversal, letra: string, losa = true, debajo = 0, resumen = ""): number {
  const b = s.b, h = s.h, [ti, td] = losa ? losasSeccion(s) : [0, 0];
  // Espesor de la losa del modelo acotado por fuera de su ala (la izquierda; en una viga en L hacia la derecha, la derecha)
  const cotaLosa = ti && s.losa_izq !== undefined ? -1 : td && s.losa_der !== undefined ? 1 : 0;
  const x0 = xIzq + ALA_SECCION + (cotaLosa < 0 ? 0.22 : 0.10), y0 = yTop - h;
  const P = (px: number, py: number): P2 => [x0 + px, y0 + py];
  const contorno: number[][] = ti || td ? contornoConLosa(b, h, [ti, td]) : s.contorno;
  L.linea("concreto", "contorno", contorno.map(([x, y]) => P(x, y)), { cerrado: true });
  ([[0, ti], [b, td]] as const).forEach(([x, t]) => t && L.linea("concreto", "limite", [P(x, h), P(x, h - t)], { segmentado: true }));
  // Estribo redondeado: sus esquinas concéntricas a las barras de esquina
  const xs = s.estribo.map((q) => q[0]), ys = s.estribo.map((q) => q[1]);
  const ex0 = Math.min(...xs), ex1 = Math.max(...xs), ey0 = Math.min(...ys), ey1 = Math.max(...ys);
  const barras = s.varillas.filter((v) => v.cara !== "lateral");
  const r = Math.max(0.005, (barras.length ? Math.min(...barras.map((v) => v.x)) : ex0 + 0.01) - ex0);
  const arco = (cx: number, cy: number, a0: number): P2[] => [1, 2, 3].map((k) => P(cx + r * Math.cos(a0 + (k * Math.PI) / 8), cy + r * Math.sin(a0 + (k * Math.PI) / 8)));
  const estribo: P2[] = [
    P(ex0 + r, ey0), P(ex1 - r, ey0), ...arco(ex1 - r, ey0 + r, -Math.PI / 2), P(ex1, ey0 + r), P(ex1, ey1 - r), ...arco(ex1 - r, ey1 - r, 0),
    P(ex1 - r, ey1), P(ex0 + r, ey1), ...arco(ex0 + r, ey1 - r, Math.PI / 2), P(ex0, ey1 - r), P(ex0, ey0 + r), ...arco(ex0 + r, ey0 + r, Math.PI),
  ];
  const dE = diametroM(/Ø\s*([\d/ ]+")/.exec(s.texto_estribo)?.[1] ?? '3/8"');
  L.linea("acero", "estribo", estribo, { cerrado: true, grosor: dE });
  ganchoEstribo(ex0, ey1, r, -1).forEach(([p, q]) => L.linea("acero", "estribo", [P(...p), P(...q)], { grosor: dE }));
  s.varillas.forEach((v) => L.barra(P(v.x, v.y), Math.max(0.006, v.r)));
  // Cotas como las de columnas: ancho abajo (texto abajo) y alto a la derecha (texto a la derecha)
  const xa = x0, xb = x0 + b, xCota = x0 + b + (td ? ALA_SECCION : 0) + 0.12;     // sin ala, la cota junto a la cara
  L.cota(false, xa, xb, y0 - 0.12 - debajo, y0);
  L.cota(true, y0, y0 + h, xCota, xb);
  if (cotaLosa < 0) L.cota(true, y0 + h - ti, y0 + h, x0 - ALA_SECCION - 0.12, x0 - ALA_SECCION);
  else if (cotaLosa > 0) L.cota(true, y0 + h - td, y0 + h, xCota + 0.12, x0 + b + ALA_SECCION);
  if (resumen) L.texto("rotulos", resumen, [(xa + xb) / 2, y0 - 0.25 - debajo], "centro", "acero");
  L.p.textos.push({ capa: "titulos", texto: `SECCIÓN-${letra}`, p: [(xa + xb) / 2, y0 - 0.25 - debajo - (resumen ? 0.14 : 0)], altura: "subtitulo", alinear: "centro", subrayado: true });
  return x0 + b + ALA_SECCION + (cotaLosa > 0 ? 0.42 : 0.30);
}
export const SEPARACION_SECCIONES = SEP_SECCIONES;

/** Diámetro (m) de un rótulo «5/8"». */
const diametroM = (d: string) => diametroCm(d.replace(/^Ø/, "").trim()) / 100;
