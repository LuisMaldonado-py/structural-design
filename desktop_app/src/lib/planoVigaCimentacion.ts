// Detalle de una viga de cimentación continua (las vigas seguidas de un mismo eje: motor grupos_vigas) a 1:25, como
// los planos de detalle: lo que muestra la vista AUTOCAD de la cimentación y lo que se dibuja en AutoCAD.
//
// - Niveles: NPT = ±0.00; cada zapata con su fondo a −(hr + h) (NFZ); el fondo de la viga al nivel del fondo de la zapata
//   más alta, las dos sobre solado de .10 (achurado). Falso piso entre columnas (AR-CONC sobre afirmado).
// - Columnas cortadas arriba con su nombre y achuradas donde la viga las atraviesa (en un nudo de placa, el tramo del
//   muro de su espesor junto al nudo); zapatas (ocultas detrás de la viga).
// - Acero con el dibujo del plano de vigas (lib/planoVigaElevacion.ts): corridos con ganchos en las caras exteriores,
//   bastones desfasados .035 hacia adentro (como los escalones del detallador), acero lateral (h > .90), rótulos pegados
//   a su barra, cotas de bastones desde la cara de la columna y estribos «1 □ Ø3/8":1@.05,RTO.@.15 C/EXT.».
// - Cotas: columnas y luces libres arriba (y el total), alturas a la derecha (solado, zapata, viga, hasta el NPT), NFZ.
// - Cortes de cada tramo (los iguales comparten letra) con la marca del alto de la sección, y sus secciones a la derecha
//   como las de vigas, con el relleno a los lados (ANSI37), el solado y «r = 7.5 cm».
import { areaBarra, diamBarra } from "../engine/aceros";
import { formatoCota } from "./geometria";
import type { PlanoMuro } from "./planoMuro";
import { diametroCm } from "./piezasMuro";
import type { P2 } from "./piezasTransversales";
import { gancho } from "./planoZapata";
import { gruposTraslape, sEstribosTraslape, zonasProhibidas } from "./traslapes";
import { apoyosVigaCim, nivelesCimentacion, poligonoCaja, type ApoyoVigaCim, type ColumnaBase } from "./cimentacion";
import { columnaCortada, lienzo, llamada, marcaCorte, nivel, rect } from "./lienzoPlano";
import { ALA_SECCION, armadoVigaPlano, seccionVigaPlano, yCotasSuperiores, type ArmadoPlano } from "./planoVigaElevacion";
import { cadenasBastones } from "../engine/bastones";
import type { ApoyoRender, BarraDespiece, EstriboRender, Edificio, Placa, SeccionTransversal, TramoRender } from "../types/beamDTO";
import type { ConfiguracionCimentacion, ResultadoCimentacion, ResultadoVigaCim } from "../types/cimentacionDTO";
import type { VigaCimentacion, Zapata } from "../store/useCimentacionStore";

export const SOLADO = 0.10;                          // m, espesor del solado
export const FALSO_PISO = 0.10;                      // m, falso piso (contrapiso .03 sobre afirmado .07)
export const SOBRE_NPT = 0.60;                               // m, columna sobre el NPT hasta su rotura
export const TECNOPOR = 0.10;                        // m, tecnopor bajo la viga que no se apoya en el suelo (e = 4")
/** Viga a más de esto bajo el NPT: el falso piso queda fuera del detalle y las columnas se cortan poco sobre la viga, como
 *  en los planos de referencia (solo el NFZ). */
const PROF_SOMERA = 0.60;
const SOBRE_VIGA = 0.40;                             // m, columna sobre la viga honda hasta su rotura
const COTA_SOBRE_NPT = 0.25;                         // m: cotas de bastones superiores sobre el NPT (viga cercana al NPT)
const AV_ESTRIBO = 2 * areaBarra('3/8"');                          // cm², estribo Ø3/8" de dos ramas
const S_MIN_ESTRIBO = 0.10, S_MAX_ESTRIBO = 0.30;     // m

/** Estribos Ø3/8" de una viga de cimentación: 1@.05 y el resto a s (motor estribos_viga; resultados antiguos: Av/s,
 *  d/2 y 30 cm). */
export function estribosVigaCim(rv: ResultadoVigaCim, h: number): { s: number; texto: string } {
  const d = h - 0.095;
  const sReq = rv.av_s > 1e-6 ? AV_ESTRIBO / rv.av_s : Infinity;           // m (av_s en cm²/m)
  const s = rv.s_estribo ?? Math.max(S_MIN_ESTRIBO, Math.floor(Math.min(sReq, d / 2, S_MAX_ESTRIBO) / 0.025 + 1e-9) * 0.025);
  return { s, texto: `Ø3/8":1@.05,rto@${formatoCota(s)} c/ext.` };
}

/** Barras de un rótulo «3Ø3/4"» → (n, diámetro). */
export function barrasDe(texto: string | null | undefined): { n: number; d: string } | null {
  const m = texto ? /^(\d+)Ø(.+)$/.exec(texto) : null;
  return m ? { n: Number(m[1]), d: m[2] } : null;
}

/** Zapata bajo una columna o un nudo de placa (la que contiene su centro). */
export const zapataDe = (q: { cx: number; cy: number }, zapatas: Zapata[]): Zapata | undefined =>
  zapatas.find((z) => q.cx >= z.x0 - 1e-3 && q.cx <= z.x1 + 1e-3 && q.cy >= z.y0 - 1e-3 && q.cy <= z.y1 + 1e-3);

/** Nombre del eje de una línea entre dos puntos (el eje que pasa por ambos), o "". */
export function ejeDe(ed: Edificio, a: P2, b: P2): string {
  const enX = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
  const e = ed.ejes.find((q) => (enX ? q.orientacion === "Y" && Math.abs(q.coordenada - a[1]) < 0.05 && Math.abs(q.coordenada - b[1]) < 0.05
    : q.orientacion === "X" && Math.abs(q.coordenada - a[0]) < 0.05 && Math.abs(q.coordenada - b[0]) < 0.05));
  return e?.nombre ?? "";
}

export interface DatosVigaCim {
  ed: Edificio; ids: string[]; vigas: VigaCimentacion[]; res: ResultadoCimentacion; columnas: ColumnaBase[]; zapatas: Zapata[];
  /** Placas de concreto de la base: apoyos en sus nudos (placasBase). */
  placas: Placa[];
  cfg: ConfiguracionCimentacion;
  /** Letras de corte ya usadas en la hoja (se continúan). */
  letras: { n: number };
}


// ------------------------------------------------------------------------------------------------------------------
// Armado de la viga como payload del plano de vigas (x desde la cara exterior de la primera columna, y desde el fondo)
const SEP_NIVEL = 0.035;          // bastón bajo el corrido, como los escalones del detallador (json_exporter)
const PASO_GANCHO = 0.025;        // m entre ganchos de un mismo extremo: nunca coinciden (cada uno por dentro del anterior)
const DB_ESTRIBO = diamBarra('3/8"') / 100;

/** Tramo de una viga de cimentación: su resultado y dónde está el eje de su columna A (x local) y hacia dónde va B. */
export interface TramoVigaCim { rv: ResultadoVigaCim; xA: number; sentido: 1 | -1 }

/** Corridos, bastones, acero lateral y estribos de la viga continua sobre sus apoyos [x0, x1] (de izquierda a derecha). */
export function armadoVigaCim(apoyos: { x0: number; x1: number }[], tramos: TramoVigaCim[], hb: number, rc: number, fc: number): { a: ArmadoPlano; conTraslape: boolean } {
  const xA = apoyos[0].x0, xB = apoyos[apoyos.length - 1].x1, xi = xA + rc, xf = xB - rc;
  const rv0 = tramos[0].rv;
  const sup = barrasDe(rv0.armado_sup), inf = barrasDe(rv0.armado_inf);
  const dS = sup ? diametroCm(sup.d) / 100 : 0.0159, dI = inf ? diametroCm(inf.d) / 100 : 0.0159;
  const yS = hb - rc - DB_ESTRIBO - dS / 2, yI = rc + DB_ESTRIBO + dI / 2;
  const apoyos_render = apoyos.map((p, i) => ({ apoyo_idx: i, x_inicio: p.x0, x_fin: p.x1, y_base: -0.6, y_tope: hb + 0.6, tipo: "columna", label: "",
    ancho: p.x1 - p.x0, eje_x: (p.x0 + p.x1) / 2, es_extremo: i === 0 || i === apoyos.length - 1 }) as ApoyoRender);
  const tramos_render = apoyos.slice(0, -1).map((p, i) => ({ tramo_idx: i, nombre: `T${i + 1}`, seccion: "", b_cm: 0, h_cm: hb * 100,
    x_inicio: p.x1, x_fin: apoyos[i + 1].x0, y_fondo: 0, y_tope: hb, refuerzo_inferior: "" }) as TramoRender);
  const barras: BarraDespiece[] = [];
  const barra = (id: string, tipo: string, cara: "sup" | "inf", n: number, d: string, pts: number[][], gi: boolean, extra: Partial<BarraDespiece> = {}) =>
    barras.push({ id_barra: id, tipo, cara, diametro: d, cantidad: n, capa: 1, escalon: 0, nivel_dibujo: 0, geometria_svg: pts, y_real: pts[gi ? 1 : 0][1],
      x_inicio: pts[gi ? 1 : 0][0], x_fin: pts[pts.length - (pts.length > 2 && pts[pts.length - 1][1] !== pts[pts.length - 2][1] ? 2 : 1)][0],
      longitud_total: 0, rotulo_texto: `${n}Ø${d}`, cruce_apoyo_idx: null, apoyos_cruzados: [], apoyo_idx: null, tramo_idx: null, L_izq: null, L_der: null,
      gancho_inicio: gi ? 1 : 0, gancho_fin: 0, ...extra } as BarraDespiece);
  // Ganchos de un mismo extremo anidados: el corrido superior por fuera, luego el inferior, los bastones y el lateral
  let kIni = 0, kFin = 0;
  // Corridos con gancho en las caras exteriores
  let conTraslape = false;
  ([["sup", sup, yS, dS], ["inf", inf, yI, dI]] as const).forEach(([cara, br, y, db]) => {
    if (!br) return;
    const g = cara === "sup" ? -gancho(db) : gancho(db), a = xi + PASO_GANCHO * kIni++, b = xf - PASO_GANCHO * kFin++;
    barra(`CORRIDA_${cara}`, cara === "sup" ? "CORRIDA_SUPERIOR" : "CORRIDA_INFERIOR", cara, br.n, br.d, [[a, y + g], [a, y], [b, y], [b, y + g]], true);
    const zonas = zonasProhibidas(apoyos.map((p) => ({ x_inicio: p.x0, x_fin: p.x1 })), hb, cara, "cimentacion");
    if (gruposTraslape({ x_inicio: xi, x_fin: xf, longitud_total: xf - xi + 2 * gancho(db), gancho_inicio: gancho(db), gancho_fin: gancho(db), diametro: br.d, cantidad: br.n },
      zonas, fc).grupos.length) conTraslape = true;
  });
  // Bastones: los de un mismo apoyo que llegan de los dos tramos son una sola barra
  const bs: { cara: "sup" | "inf"; x0: number; x1: number; n: number; d: string; capa: 1 | 2 }[] = [];
  tramos.forEach((t) => ([["sup", t.rv.bastones_sup], ["inf", t.rv.bastones_inf]] as const).forEach(([cara, lista]) => (lista ?? []).forEach((q) => {
    const u0 = t.xA + t.sentido * q.x0, u1 = t.xA + t.sentido * q.x1;
    bs.push({ cara, x0: Math.max(xi, Math.min(u0, u1)), x1: Math.min(xf, Math.max(u0, u1)), n: q.n, d: q.d, capa: q.capa });
  })));
  bs.sort((m, n) => m.x0 - n.x0);
  for (let i = bs.length - 1; i > 0; i--) {
    const q = bs[i], u = bs.slice(0, i).reverse().find((m) => m.cara === q.cara && m.capa === q.capa && m.n === q.n && m.d === q.d && m.x1 >= q.x0 - 1e-6);
    if (u) { u.x1 = Math.max(u.x1, q.x1); bs.splice(i, 1); }
  }
  const bastones: BarraDespiece[] = [];
  bs.forEach((q, k) => {
    const db = diametroCm(q.d) / 100, dentro = q.cara === "sup" ? -1 : 1, y = (q.cara === "sup" ? yS : yI) + dentro * SEP_NIVEL * q.capa;
    const g = -dentro * gancho(db), ini = q.x0 <= xi + 1e-3, fin = q.x1 >= xf - 1e-3;
    const a = ini ? xi + PASO_GANCHO * kIni++ : q.x0, b = fin ? xf - PASO_GANCHO * kFin++ : q.x1;
    const pts = [...(ini ? [[a, y + g]] : []), [a, y], [b, y], ...(fin ? [[b, y + g]] : [])];
    // Apoyo que cruza: su largo a cada lado se acota desde sus caras
    const ap = apoyos.findIndex((p) => (p.x0 + p.x1) / 2 >= q.x0 - 1e-6 && (p.x0 + p.x1) / 2 <= q.x1 + 1e-6);
    const lIzq = ap >= 0 && apoyos[ap].x0 - q.x0 > 0.005 ? apoyos[ap].x0 - q.x0 : null, lDer = ap >= 0 && q.x1 - apoyos[ap].x1 > 0.005 ? q.x1 - apoyos[ap].x1 : null;
    barra(`BASTON_${q.cara}_${k}`, q.cara === "sup" ? "BASTON_SUPERIOR" : "BASTON_INFERIOR", q.cara, q.n, q.d, pts, ini,
      { capa: q.capa, apoyo_idx: ap >= 0 ? ap : null, L_izq: lIzq, L_der: lDer, x_inicio: q.x0, x_fin: q.x1 });
    bastones.push(barras[barras.length - 1]);
  });
  // Acero lateral (h > .90): capas uniformes entre el corrido superior y el inferior, con ganchos hacia abajo
  // El de la viga continua: el del tramo que pide más capas (E.060 112.5 con el fs de cada tramo)
  const lat = tramos.map((t) => t.rv.acero_lateral).filter((q): q is NonNullable<typeof q> => !!q).sort((p, q) => q.capas - p.capas)[0] ?? null;
  const bl = lat ? barrasDe(lat.texto) : null;
  const aL = xi + PASO_GANCHO * kIni, bL = xf - PASO_GANCHO * kFin;
  if (lat) Array.from({ length: lat.capas }, (_, k) => yI + ((yS - yI) * (k + 1)) / (lat.capas + 1)).forEach((y, k) => {
    const g = gancho(DB_ESTRIBO);
    barra(`LATERAL_${k}`, "LATERAL", "inf", bl?.n ?? 2, bl?.d ?? lat.diametro, [[aL, y - g], [aL, y], [bL, y], [bL, y - g]], true);
  });
  // Estribos: 1@.05 desde cada cara y el resto a s (dentro de las columnas, a s)
  const estribos_render: EstriboRender[] = tramos_render.map((t, i) => {
    const est = estribosVigaCim(tramos[Math.min(i, tramos.length - 1)].rv, hb), ia = t.x_inicio + 0.05, ib = t.x_fin - 0.05;
    const n = Math.max(1, Math.ceil((ib - ia) / est.s - 1e-6));
    const xs = ib > ia ? Array.from({ length: n + 1 }, (_, k) => ia + ((ib - ia) * k) / n) : [];
    return { tramo_idx: i, x_estribos: xs, n_estribos: xs.length, y_inferior: rc, y_superior: hb - rc, diametro: '3/8"', n_ramas: 2, s1: 0.05,
      So: est.s, n_confinados: 0, Snc: est.s, Lo: 0, zonas_confinamiento: [], rotulo_texto: "", viga_chata: false };
  });
  const sCol = estribosVigaCim(rv0, hb).s;
  apoyos.forEach((p) => {
    const xs: number[] = [];
    for (let x = p.x0 + sCol / 2; x < p.x1 - 0.02; x += sCol) if (x > xi + 0.02 && x < xf - 0.02) xs.push(x);
    if (xs.length) estribos_render.push({ ...estribos_render[0], tramo_idx: -1, x_estribos: xs, n_estribos: xs.length });
  });
  const base = { apoyos_render, tramos_render };
  return {
    a: { ...base, barras_despiece: barras, estribos_render, geometria_global: { altura_maxima: hb, y_fondo_min: 0 }, cotas: { bastones: cadenasBastones(base, bastones) } },
    conTraslape,
  };
}

/** Sección de la viga en x (payload) como las de vigas: estribo a rc y las barras que pasan por x en sus capas. */
export function seccionVigaCim(a: ArmadoPlano, x: number, b: number, hb: number, rc: number): SeccionTransversal {
  const dE = DB_ESTRIBO, ex0 = rc + dE / 2, ex1 = b - rc - dE / 2, ey0 = rc + dE / 2, ey1 = hb - rc - dE / 2;
  const pasan = a.barras_despiece.filter((q) => q.tipo !== "LATERAL" && q.x_inicio <= x + 1e-6 && x <= q.x_fin + 1e-6);
  const varillas: SeccionTransversal["varillas"] = [];
  const textos = { sup: [] as string[], inf: [] as string[] };
  (["sup", "inf"] as const).forEach((cara) => [1, 2].forEach((capa) => {
    const fila = pasan.filter((q) => q.cara === cara && (q.tipo.startsWith("CORRIDA") ? 1 : q.capa) === capa);
    const ds = fila.flatMap((q) => Array.from({ length: q.cantidad }, () => q.diametro)).sort((m, n) => diametroCm(n) - diametroCm(m));
    if (!ds.length) return;
    fila.forEach((q) => textos[cara].push(`${q.cantidad}Ø${q.diametro}`));
    const dMax = diametroCm(ds[0]) / 100, xa = ex0 + dE / 2 + dMax / 2, xb = ex1 - dE / 2 - dMax / 2;
    const y0 = cara === "sup" ? ey1 - dE / 2 - dMax / 2 : ey0 + dE / 2 + dMax / 2, y = y0 + (cara === "sup" ? -1 : 1) * (capa - 1) * (dMax + 0.025);
    const n = ds.length, orden = Array.from({ length: n }, (_, i) => (i % 2 ? n - 1 - (i >> 1) : i >> 1));   // esquinas primero
    ds.forEach((d, i) => varillas.push({ x: n > 1 ? xa + ((xb - xa) * orden[i]) / (n - 1) : b / 2, y, r: diametroCm(d) / 200, diametro: d, id_barra: "", tipo: "", capa, cara } as SeccionTransversal["varillas"][number]));
  }));
  a.barras_despiece.filter((q) => q.tipo === "LATERAL").forEach((q) => [ex0 + dE / 2 + 0.0048, ex1 - dE / 2 - 0.0048].forEach((xv) =>
    varillas.push({ x: xv, y: q.y_real, r: diametroCm(q.diametro) / 200, diametro: q.diametro, id_barra: "", tipo: "", capa: 1, cara: "lateral" } as SeccionTransversal["varillas"][number])));
  const g = 0.0425;
  return { id_corte: 0, label: "", tramo_idx: 0, posicion: "centro", x_local: 0, x_global: x, b, h: hb, contorno: [[0, 0], [b, 0], [b, hb], [0, hb]],
    estribo: [[ex0, ey0], [ex1, ey0], [ex1, ey1], [ex0, ey1], [ex0, ey0]], gancho_estribo: [[[ex0, ey1], [ex0 + g, ey1 - g]]], varillas,
    texto_superior: textos.sup.join(" + "), texto_inferior: textos.inf.join(" + "), texto_estribo: 'Ø3/8"', texto_piel: "" };
}

/** Apoyo de la viga continua: columna o nudo de placa con su proyección [s0, s1] sobre el eje y su zapata. */
interface Apoyo { q: ApoyoVigaCim; s0: number; s1: number; z?: Zapata; zs0: number; zs1: number; zb: number; hz: number }

export function elevacionVigaCimentacion(d: DatosVigaCim): { plano: PlanoMuro; avisos: string[] } | null {
  const { cfg, res } = d;
  const vs = d.ids.map((id) => d.vigas.find((v) => v.id === id)).filter((v): v is VigaCimentacion => !!v);
  const rvs = vs.map((v) => res.vigas[v.id]);
  if (!vs.length || rvs.some((r) => !r)) return null;
  const apo = vs.map((v) => apoyosVigaCim(v, d.columnas, d.placas));
  if (apo.some((p) => !p)) return null;
  const [a0, b0] = apo[0]!;
  const L0 = Math.hypot(b0.cx - a0.cx, b0.cy - a0.cy) || 1, ux = (b0.cx - a0.cx) / L0, uy = (b0.cy - a0.cy) / L0;
  const proy = (x: number, y: number) => x * ux + y * uy;
  const rango = (pz: P2[]) => { const s = pz.map((q) => proy(q[0], q[1])); return [Math.min(...s), Math.max(...s)] as const; };
  // Apoyos ordenados sobre el eje
  const unicos = new Map(apo.flatMap((p) => p!).map((q) => [q.clave, q] as const));
  const niv = nivelesCimentacion(cfg, d.zapatas.map((z) => res.zapatas[z.id]?.h ?? z.espesor));
  const apoyos: Apoyo[] = [...unicos.values()].map((q) => {
    const [s0, s1] = rango(q.huella), z = zapataDe(q, d.zapatas);
    const hz = z ? res.zapatas[z.id]?.h ?? z.espesor : 0;
    const [zs0, zs1] = z ? rango(poligonoCaja(z)) : [s0, s1];
    return { q, s0, s1, z, zs0, zs1, hz, zb: z ? niv.nfz(hz) : -Infinity };
  }).sort((p, q) => p.s0 - q.s0);
  if (apoyos.length < 2) return null;
  const S0 = apoyos[0].s0, X = (s: number) => s - S0;
  const hb = vs[0].h, bb = vs[0].b, rc = cfg.recubrimiento / 100;
  const conZap = apoyos.filter((p) => p.z);
  const yb = conZap.length ? Math.max(...conZap.map((p) => p.zb)) : -niv.df, yt = yb + hb;
  const avisos: string[] = [];
  if (yt > -FALSO_PISO + 1e-6) avisos.push(`${vs[0].id}: la viga de ${formatoCota(hb)} sale sobre el falso piso (fondo en ${formatoCota(yb)})`);
  const nombre = vs.length > 1 ? `${vs[0].id}-${vs[vs.length - 1].id}` : vs[0].id;
  const eje = ejeDe(d.ed, [a0.cx, a0.cy], [b0.cx, b0.cy]);
  const L = lienzo(`${nombre} (${formatoCota(bb)}x${formatoCota(hb)})`, 1);
  const xA = X(apoyos[0].s0), xB = X(apoyos[apoyos.length - 1].s1), yFp = -FALSO_PISO;

  // ---------------------------------------------------------------- armado (payload del plano de vigas)
  const sDe = (q: ApoyoVigaCim) => proy(q.cx, q.cy);
  const { a, conTraslape } = armadoVigaCim(apoyos.map((p) => ({ x0: X(p.s0), x1: X(p.s1) })), apo.map((ab, i) => {
    const [ca, cb] = ab!;
    return { rv: rvs[i], xA: X(sDe(ca)), sentido: sDe(cb) >= sDe(ca) ? 1 : -1 };
  }), hb, rc, cfg.fc);
  const M = { x: (x: number) => x, y: (y: number) => yb + y };
  const somera = yt >= -PROF_SOMERA - 1e-6;
  // Viga cerca del NPT: las cotas de bastones superiores van sobre el piso (no sobre el achurado del falso piso)
  const ySupMin = somera ? COTA_SOBRE_NPT - yb : -Infinity;
  const ySupMax = M.y(yCotasSuperiores(a, ySupMin)) + 0.12;
  const yRot = Math.max(somera ? Math.max(0, yt) + SOBRE_NPT : yt + SOBRE_VIGA, ySupMax + 0.15);
  // Sin resorte (no se apoya en el suelo entre zapatas): tecnopor bajo la viga, como en los planos de referencia
  const sinApoyo = vs.every((v) => !v.resorte);

  // ---------------------------------------------------------------- concreto: zapatas, solado, viga, columnas, falso piso
  // Zapatas: sus bordes detrás de la viga van ocultos
  const dentroViga = (x: number, y: number) => x > xA + 1e-6 && x < xB - 1e-6 && y > yb + 1e-6 && y < yt - 1e-6;
  const solados: [number, number, number][] = [];               // [x0, x1, y del fondo]
  apoyos.forEach((p) => {
    if (!p.z) return;
    const x0 = X(p.zs0), x1 = X(p.zs1), y0 = p.zb, y1 = p.zb + p.hz;
    const lados: [P2, P2][] = [[[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]], [[x0, y1], [x0, y0]]];
    lados.forEach(([pa, pb]) => {
      // Cada lado se parte en las caras de la viga: dentro, oculto
      const cortes = [0, 1, ...[xA, xB].map((x) => (pa[0] !== pb[0] ? (x - pa[0]) / (pb[0] - pa[0]) : -1)), ...[yb, yt].map((y) => (pa[1] !== pb[1] ? (y - pa[1]) / (pb[1] - pa[1]) : -1))]
        .filter((t) => t >= 0 && t <= 1).sort((m, n) => m - n);
      for (let k = 0; k + 1 < cortes.length; k++) {
        const t0 = cortes[k], t1 = cortes[k + 1];
        if (t1 - t0 < 1e-6) continue;
        const q0: P2 = [pa[0] + (pb[0] - pa[0]) * t0, pa[1] + (pb[1] - pa[1]) * t0], q1: P2 = [pa[0] + (pb[0] - pa[0]) * t1, pa[1] + (pb[1] - pa[1]) * t1];
        const tm = (t0 + t1) / 2;
        L.linea("concreto", "limite", [q0, q1], { segmentado: dentroViga(pa[0] + (pb[0] - pa[0]) * tm, pa[1] + (pb[1] - pa[1]) * tm) });
      }
    });
    solados.push([x0, x1, y0]);
  });
  // Bajo la viga donde no hay zapata a su mismo nivel: solado o, si la viga no se apoya en el suelo, tecnopor
  const bajoViga = apoyos.filter((p) => p.z && Math.abs(p.zb - yb) < 1e-6).map((p) => [X(p.zs0), X(p.zs1)] as const).sort((m, n) => m[0] - n[0]);
  const libres: [number, number][] = [];
  let xs = xA;
  bajoViga.forEach(([x0, x1]) => { if (x0 > xs + 1e-6) libres.push([xs, Math.min(x0, xB)]); xs = Math.max(xs, x1); });
  if (xB > xs + 1e-6) libres.push([xs, xB]);
  if (sinApoyo) {
    libres.forEach(([x0, x1]) => {
      L.linea("concreto", "limite", rect(x0, yb - TECNOPOR, x1, yb), { cerrado: true });
      L.achurar("tecnopor", [rect(x0, yb - TECNOPOR, x1, yb)]);
    });
  } else libres.forEach(([x0, x1]) => solados.push([x0, x1, yb]));
  unirSolados(solados).forEach(([x0, x1, y]) => {
    L.linea("concreto", "limite", rect(x0, y - SOLADO, x1, y), { cerrado: true });
    L.achurar("solado", [rect(x0, y - SOLADO, x1, y)]);
  });
  // Viga
  L.linea("concreto", "contorno", rect(xA, yb, xB, yt), { cerrado: true });
  // Columnas: de la cara superior de la viga (o de su zapata, si queda más arriba) a su rotura; dentro de la viga no se
  // dibujan, como en los planos de referencia
  apoyos.forEach((p) => columnaCortada(L, X(p.s0), X(p.s1), Math.max(yt, p.z ? p.zb + p.hz : yb), yRot, p.q.etiqueta));
  // Falso piso entre columnas (contrapiso sobre afirmado), solo si la viga queda cerca del NPT
  if (somera && yt < yFp - 1e-6) {
    apoyos.slice(0, -1).forEach((p, i) => falsoPiso(L, X(p.s1), X(apoyos[i + 1].s0)));
    const p = apoyos[0], q = apoyos[1];
    nivel(L, X(p.s1) + (X(q.s0) - X(p.s1)) * 0.45, 0, "NPT");
  }

  // ---------------------------------------------------------------- acero, rótulos, estribos y cotas de bastones
  const yEst = armadoVigaPlano(L, a, M, false, true, ySupMin);   // línea base de la fila más baja de rótulos de estribos
  if (sinApoyo && libres.length) {
    // Llamada del tecnopor desde el primer tramo libre, a la izquierda del rótulo de estribos
    const [x0, x1] = libres.reduce((m, q) => (q[1] - q[0] > m[1] - m[0] ? q : m));
    const xp = x0 + Math.min(0.6, (x1 - x0) * 0.2);
    llamada(L, [xp, yb - TECNOPOR / 2], xp + 0.15, yb - TECNOPOR - 0.16, ['TECNOPOR e=4"']);
  }
  if (conTraslape) {
    // En la longitud de los traslapes los estribos se cierran: nota junto a cada rótulo de estribos
    const sT = sEstribosTraslape("cimentacion", hb - 0.095);
    if (sT < (a.estribos_render[0]?.Snc ?? 0) - 1e-6) L.texto("rotulos", `(@${formatoCota(sT)} en traslape)`, [(X(apoyos[0].s1) + X(apoyos[1].s0)) / 2, yEst - 0.09], "centro", "acero");
  }

  // ---------------------------------------------------------------- cotas y niveles
  const yC = yRot + L.SEP;
  apoyos.forEach((p, i) => {
    L.cota(false, X(p.s0), X(p.s1), yC, yRot);
    if (i + 1 < apoyos.length) L.cota(false, X(p.s1), X(apoyos[i + 1].s0), yC, yRot);
  });
  L.cota(false, xA, xB, yC + L.FILA, yRot);
  const ultimo = apoyos[apoyos.length - 1];
  const xDer = Math.max(xB, ...apoyos.filter((p) => p.z).map((p) => X(p.zs1)));
  const xR = xDer + L.SEP;
  const zTop = ultimo.z && Math.abs(ultimo.zb - yb) < 1e-6 ? yb + ultimo.hz : yb;
  [[yb - SOLADO, yb], [yb, zTop], [zTop, yt], [yt, somera && yt < yFp ? 0 : yt]].filter(([p, q]) => q > p + 1e-6).forEach(([p, q]) => L.cota(true, p, q, xR, xDer));
  L.cota(true, yb, yt, xR + L.FILA, xDer);
  nivel(L, xR + 2 * L.FILA, yb, "NFZ");

  // ---------------------------------------------------------------- cortes y secciones (como las de vigas)
  const secciones = new Map<string, string>();
  let xSec = xR + 2 * L.FILA + 1.0;
  apoyos.slice(0, -1).forEach((p, i) => {
    const xk = X(p.s1) + (X(apoyos[i + 1].s0) - X(p.s1)) * 0.62;
    const s = seccionVigaCim(a, xk, bb, hb, rc);
    const clave = `${s.texto_superior}|${s.texto_inferior}`;
    let letra = secciones.get(clave);
    if (!letra) {
      letra = String.fromCharCode(65 + (d.letras.n++ % 26));
      secciones.set(clave, letra);
      // Bajo la sección, lo mismo que bajo la viga en ese punto: solado o tecnopor
      const x0 = xSec + ALA_SECCION + 0.10, e = sinApoyo ? TECNOPOR : SOLADO;
      L.linea("concreto", "limite", rect(x0, yb - e, x0 + bb, yb), { cerrado: true });
      L.achurar(sinApoyo ? "tecnopor" : "solado", [rect(x0, yb - e, x0 + bb, yb)]);
      seccionVigaPlano(L, xSec, yt, s, letra, false, e, resumenArmado(s));
      xSec += bb + 2 * ALA_SECCION + 0.9;
    }
    // Por fuera de lo que va bajo la viga y, si la viga está cerca del NPT, sobre el piso (su letra no cae en el achurado)
    marcaCorte(L, xk, yb - (sinApoyo ? TECNOPOR : SOLADO), somera ? Math.max(yt, 0.02) : yt, letra);
  });

  // ---------------------------------------------------------------- título (como el de las vigas: abajo a la izquierda)
  // Cadena de cotas bajo la viga: el ancho de cada zapata a lo largo del eje y lo libre entre ellas (como sus planos)
  const zs = apoyos.filter((p) => p.z).map((p) => [X(p.zs0), X(p.zs1)] as const).sort((m, n) => m[0] - n[0])
    .filter((q, i, v) => !i || q[0] > v[i - 1][0] + 1e-6);
  let yPie = Math.min(yEst - (conTraslape ? 0.09 : 0), ...apoyos.filter((p) => p.z).map((p) => p.zb - SOLADO));
  if (zs.length) {
    const yZ = yPie - 0.22, yRef = Math.min(...apoyos.filter((p) => p.z).map((p) => p.zb - SOLADO));
    zs.forEach(([x0, x1], i) => {
      L.cota(false, x0, x1, yZ, yRef);
      if (i + 1 < zs.length && zs[i + 1][0] > x1 + 1e-6) L.cota(false, x1, zs[i + 1][0], yZ, yRef);
    });
    yPie = yZ - 0.08;
  }
  const yTit = yPie - 0.30;
  L.p.textos.push({ capa: "titulos", texto: `${nombre} (${formatoCota(bb)}x${formatoCota(hb)})${eje ? ` - (EJE ${eje})` : ""}`, p: [xA, yTit], altura: "titulo", alinear: "izq", subrayado: true });
  L.texto("rotulos", "ESC.=1/25", [xA, yTit - 0.14], "izq");
  return { plano: L.cerrar(0.3), avisos };
}

/** Solados a cada nivel: se unen los tramos que se tocan. */
export function unirSolados(solados: [number, number, number][]): [number, number, number][] {
  const o = [...solados].sort((m, n) => m[2] - n[2] || m[0] - n[0]);
  const unidos: [number, number, number][] = [];
  o.forEach((q) => { const u = unidos[unidos.length - 1]; if (u && Math.abs(u[2] - q[2]) < 1e-6 && q[0] <= u[1] + 1e-6) u[1] = Math.max(u[1], q[1]); else unidos.push([...q]); });
  return unidos;
}

export const CONTRAPISO = 0.04;      // m: capa superior del falso piso (concreto), sobre el afirmado
/** Falso piso de x0 a x1 bajo el NPT: contrapiso (AR-CONC) sobre afirmado (GRAVEL), separados por su línea. */
export function falsoPiso(L: ReturnType<typeof lienzo>, x0: number, x1: number): void {
  if (x1 <= x0 + 1e-6) return;
  L.linea("concreto", "limite", [[x0, 0], [x1, 0]]);
  L.linea("concreto", "limite", [[x0, -CONTRAPISO], [x1, -CONTRAPISO]]);
  L.linea("concreto", "limite", [[x0, -FALSO_PISO], [x1, -FALSO_PISO]]);
  L.achurar("falsoPiso", [rect(x0, -CONTRAPISO, x1, 0)]);
  L.achurar("afirmado", [rect(x0, -FALSO_PISO, x1, -CONTRAPISO)]);
}

/** Todo el acero de una sección, de mayor a menor diámetro: «2Ø1" + 4Ø3/4" + 4Ø3/8"», como bajo los cortes de Luis. */
export function resumenArmado(s: SeccionTransversal): string {
  const n = new Map<string, number>();
  s.varillas.forEach((v) => n.set(v.diametro, (n.get(v.diametro) ?? 0) + 1));
  return [...n].sort((p, q) => diametroCm(q[0]) - diametroCm(p[0])).map(([d, k]) => `${k}Ø${d}`).join(" + ");
}
