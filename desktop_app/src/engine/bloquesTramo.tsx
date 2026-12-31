// Datos de flexión, corte y verificaciones de cada tramo, con las ediciones manuales aplicadas: una sola fuente para
// la tabla «Diseño por flexión y corte», la memoria y los avisos de lo que no verifica.

import { torsionCompatibilidad } from "./torsion";
import type { ReactNode } from "react";
import { asMin, asMinExigido, asRequerido, limitesConfinamiento, permite43, rhoMax } from "../lib/norma";
import { esTramoChato, sistemaTramo } from "../lib/sistemaViga";
import type { Cara, EdicionEstribo, PayloadDiseno, SistemaEstructural, TramoRender } from "../types/beamDTO";
import { areaBarra, diamBarra } from "./aceros";
import { textoBastones } from "./bastones";
import { esCartela, seccionEn } from "./perfilViga";
import { analizarSeccionDoble, corteEn, finConfinamiento, peralteEfectivo, separacionEn, phiMnExacto, seccionesDePayload, verificarGanchos, type AnalisisSeccionDoble, type Recalculo, type SeccionTramo } from "./capacidad";
import { disenoTorsion } from "./torsion";

export const f2 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(2) : "-");
export const f1 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(1) : "-");
/** Separación (cm) por debajo de la cual el motor no junta los estribos (DisenoCortante.espaciamientos_normativos). */
const S_MIN_CM = 5;
export const fDim = (v: number) => (Number.isInteger(v) ? String(v) : f1(v));

export const NOMBRES_SISTEMA: Record<string, string> = {
  porticos: "Pórticos (E.060 21.5)",
  muros: "Muros o dual tipo I (E.060 21.4)",
  albanileria: "Albañilería (como muros, E.060 21.4)",
  no_sismica: "Solo gravedad: sin responsabilidad sísmica (E.060 cap. 7, 10, 11 y 12)",
};

/**
 * |V| (tonf) a x (m) de la cara izquierda con el sismo del pórtico × 2.5 (E.060 21.4.3 b): el mayor de
 * 1.25(CM+CV) ± 2.5 CS y 0.9 CM ± 2.5 CS, como TramoContinuo.cortante_sismo_25. null si el modelo no trae fuerzas por caso.
 */
export function cortanteSismo25(tr: TramoRender | undefined, x: number): number | null {
  const casos = tr?.casos, xs = tr?.x_casos;
  if (!casos?.CM || !casos.CV || !xs) return null;
  const elegido = tr?.caso_sismo === "SX" || tr?.caso_sismo === "SY" ? casos[tr.caso_sismo] : undefined;
  const sismos = elegido ? [elegido] : [casos.SX, casos.SY].filter((q) => q !== undefined);
  if (!sismos.length) return null;
  const vs = Math.max(...sismos.map((q) => Math.max(Math.abs(interpEn(xs, q.V_max, x)), Math.abs(interpEn(xs, q.V_min, x)))));
  const vcm = interpEn(xs, casos.CM.V_max, x), vcv = interpEn(xs, casos.CV.V_max, x);
  return Math.max(Math.abs(1.25 * (vcm + vcv)), Math.abs(0.9 * vcm)) + 2.5 * vs + verticalEn(tr, x);
}

/** Cortante con 2.5·sismo con su signo (sismo → y ←) en la abscisa local x: el mayor positivo y el menor negativo de
 *  1.25(CM + CV) + 2.5·CS y 0.9CM + 2.5·CS, con CS en cada sentido (V_max y V_min del caso). null sin casos. */
export function cortanteSismo25ConSigno(tr: TramoRender | undefined, x: number): { pos: number; neg: number } | null {
  const casos = tr?.casos, xs = tr?.x_casos;
  if (!casos?.CM || !casos.CV || !xs) return null;
  const elegido = tr?.caso_sismo === "SX" || tr?.caso_sismo === "SY" ? casos[tr.caso_sismo] : undefined;
  const sismos = elegido ? [elegido] : [casos.SX, casos.SY].filter((q) => q !== undefined);
  if (!sismos.length) return null;
  const vsMax = Math.max(...sismos.map((q) => interpEn(xs, q.V_max, x))), vsMin = Math.min(...sismos.map((q) => interpEn(xs, q.V_min, x)));
  const vcm = interpEn(xs, casos.CM.V_max, x), vcv = interpEn(xs, casos.CV.V_max, x);
  const grav = [1.25 * (vcm + vcv), 0.9 * vcm], vsz = verticalEn(tr, x);
  return { pos: Math.max(...grav.map((g) => g + 2.5 * vsMax + vsz)), neg: Math.min(...grav.map((g) => g + 2.5 * vsMin - vsz)) };
}

/** |V| del sismo vertical (SZ) asignado, sin amplificar: se suma y se resta como en columnas. 0 si no hay. */
function verticalEn(tr: TramoRender | undefined, x: number): number {
  const sz = tr?.casos?.SZ, xs = tr?.x_casos;
  return sz && xs ? Math.max(Math.abs(interpEn(xs, sz.V_max, x)), Math.abs(interpEn(xs, sz.V_min, x))) : 0;
}

function interpEn(xs: number[], ys: number[], xObj: number): number {
  if (!xs.length || !ys.length) return 0;
  const n = Math.min(xs.length, ys.length);
  if (xObj <= xs[0]) return ys[0];
  if (xObj >= xs[n - 1]) return ys[n - 1];
  for (let i = 0; i < n - 1; i++) {
    if (xObj <= xs[i + 1]) {
      const dx = xs[i + 1] - xs[i];
      const t = dx > 1e-9 ? (xObj - xs[i]) / dx : 0;
      return ys[i] + t * (ys[i + 1] - ys[i]);
    }
  }
  return ys[n - 1];
}

export function Estado({ ok, aviso = false }: { ok: boolean; aviso?: boolean }) {
  if (!ok && aviso) return <span className="font-semibold text-[var(--sb-label-orange)]">Aviso</span>;
  return <span className={ok ? "font-semibold text-[var(--sb-text)]" : "font-semibold text-[var(--sb-fail)]"}>{ok ? "OK" : "NO"}</span>;
}

/** Una línea del resumen de verificaciones de la memoria: una por regla; la que se revisa en dos caras o zonas, con la que
 *  manda (`donde`). `tex`: [texto previo, expresión en TeX] para escribirla como fórmula. El estado sale de las mismas filas
 *  de verificación de la tabla de diseño. */
export interface LineaVerif {
  desc: string;
  tex?: [string, string];
  donde?: string;
  norma: string;
  unidad: string;
  lim: string;
  col: string;
  ok: boolean;
  aviso?: boolean;
  estado?: string;
}

interface ColFlexion {
  etiqueta: string;
  Mu: number;
  d: number;
  req?: number;
  As: number;
  As_c: number;
  d_c: number;
  corr: string;
  bas: string;
  doble: AnalisisSeccionDoble;
  phiDiseno: number;
  /** As requerido con el criterio de mínimo de la norma elegida. */
  asReq: number;
}

function datosFlexionTramo(
  p: PayloadDiseno,
  k: number,
  sec: SeccionTramo,
  rec: Recalculo,
  hayEdicionBarras: boolean,
  sistema: SistemaEstructural,
): { cols: ColFlexion[]; filas: ReactNode[][]; tsv: string[][]; /** cm²: As superior − requerido en el centro. */ excSupCentro: number } {
  const det = p.detallado!;
  const cfg = p.viga.config;
  const t = det.tramos[k];
  const tr = p.tramos_render[k];
  const cap = t.capacidades;
  const nSup = det.nudos.superior;
  const nInf = det.nudos.inferior;
  const ai = t.apoyo_izq as number;
  const ad = t.apoyo_der as number;
  const { fc, fy } = sec;
  const h = sec.h;
  // Sección de cada columna de la tabla (sup. izq., sup. der., inf. izq., centro, inf. der.): en una cartela cambia
  const xCol = tr ? [tr.x_inicio, tr.x_fin, tr.x_inicio, tr.x_inicio + Number(t.balancin?.x_Mu_max ?? (tr.x_fin - tr.x_inicio) / 2), tr.x_fin] : [];
  const secDe = (j: number): SeccionTramo => seccionEn(sec, tr, xCol[j] ?? 0);
  const hI = secDe(0).h, hD = secDe(1).h, hC = secDe(3).h;

  const d1Sup = peralteEfectivo(cfg, sec, diamBarra(det.corridas.sup.diametro) || 1.588, 1);
  const dcSupBase = Math.max(3, h - d1Sup);

  const aceroEnX = (x: number, cara: Cara) => {
    const bs = rec.barras.filter((q) => q.cara === cara && q.x_inicio - 1e-4 <= x && x <= q.x_fin + 1e-4);
    const As = bs.reduce((acc, q) => acc + q.area, 0);
    const capas = bs.length ? Math.max(1, ...bs.map((q) => q.capa)) : 1;
    const db = bs.length ? Math.max(...bs.map((q) => diamBarra(q.diametro))) : 1.588;
    const corrBs = bs.filter((q) => q.tipo.startsWith("CORRIDA"));
    const fmt = (arr: typeof bs) => (arr.length ? arr.map((q) => `${q.cantidad}Ø${q.diametro}`).join(" + ") : "-");
    return { As, d: peralteEfectivo(cfg, seccionEn(sec, tr, x), db, capas), corr: fmt(corrBs), bas: textoBastones(bs) };
  };

  // Bastones de cada sección: las mismas barras que suman su As, del motor (un diseño guardado antes no los trae: por su
  // posición en el despiece)
  const enTramo = (f: number) => (tr ? tr.x_inicio + 0.005 + f * (tr.x_fin - tr.x_inicio - 0.01) : 0);
  const baston = (texto: string | undefined, f: number, cara: Cara): string => texto ?? aceroEnX(enTramo(f), cara).bas;

  let rawCols: Omit<ColFlexion, "doble" | "phiDiseno" | "asReq">[];
  if (hayEdicionBarras && tr) {
    // El acero en compresión a su centroide real (una o dos capas), como el motor
    const xI = tr.x_inicio + 0.005;
    const xC = (tr.x_inicio + tr.x_fin) / 2;
    const xD = tr.x_fin - 0.005;
    const sI = aceroEnX(xI, "sup"), iI = aceroEnX(xI, "inf");
    const sC = aceroEnX(xC, "sup"), iC = aceroEnX(xC, "inf");
    const sD = aceroEnX(xD, "sup"), iD = aceroEnX(xD, "inf");
    rawCols = [
      { etiqueta: "Bastón sup. izq.", Mu: cap.izq.Mu_neg, d: sI.d, As: sI.As, As_c: iI.As, d_c: Math.max(3, hI - iI.d), corr: sI.corr, bas: sI.bas },
      { etiqueta: "Bastón sup. der.", Mu: cap.der.Mu_neg, d: sD.d, As: sD.As, As_c: iD.As, d_c: Math.max(3, hD - iD.d), corr: sD.corr, bas: sD.bas },
      { etiqueta: "Bastón inf. izq.", Mu: cap.izq.Mu_pos, d: iI.d, As: iI.As, As_c: sI.As, d_c: Math.max(3, hI - sI.d), corr: iI.corr, bas: iI.bas },
      { etiqueta: "Centro inf.", Mu: cap.centro.Mu_pos, d: iC.d, As: iC.As, As_c: sC.As, d_c: Math.max(3, hC - sC.d), corr: iC.corr, bas: iC.bas },
      { etiqueta: "Bastón inf. der.", Mu: cap.der.Mu_pos, d: iD.d, As: iD.As, As_c: sD.As, d_c: Math.max(3, hD - sD.d), corr: iD.corr, bas: iD.bas },
    ];
  } else {
    rawCols = [
      {
        etiqueta: "Bastón sup. izq.",
        Mu: cap.izq.Mu_neg,
        d: cap.izq.d_sup,
        req: nSup[ai].lados.der?.As_req,
        As: cap.izq.As_sup,
        As_c: cap.izq.As_inf,
        d_c: Math.max(3, hI - cap.izq.d_inf),
        corr: det.corridas.sup.texto,
        bas: baston(cap.izq.bastones_sup, 0, "sup"),
      },
      {
        etiqueta: "Bastón sup. der.",
        Mu: cap.der.Mu_neg,
        d: cap.der.d_sup,
        req: nSup[ad].lados.izq?.As_req,
        As: cap.der.As_sup,
        As_c: cap.der.As_inf,
        d_c: Math.max(3, hD - cap.der.d_inf),
        corr: det.corridas.sup.texto,
        bas: baston(cap.der.bastones_sup, 1, "sup"),
      },
      {
        etiqueta: "Bastón inf. izq.",
        Mu: cap.izq.Mu_pos,
        d: cap.izq.d_inf,
        req: nInf[ai].lados.der?.As_req,
        As: cap.izq.As_inf,
        As_c: cap.izq.As_sup,
        d_c: dcSupBase,
        corr: det.corridas.inf.texto,
        bas: baston(cap.izq.bastones_inf, 0, "inf"),
      },
      {
        etiqueta: "Centro inf.",
        Mu: cap.centro.Mu_pos,
        d: cap.centro.d_inf,
        req: t.balancin.requiere ? t.balancin.As_req : det.corridas.inf.As_req,
        As: cap.centro.As_inf,
        As_c: det.corridas.sup.area,
        d_c: dcSupBase,
        corr: det.corridas.inf.texto,
        bas: baston(cap.centro.bastones_inf, 0.5, "inf"),
      },
      {
        etiqueta: "Bastón inf. der.",
        Mu: cap.der.Mu_pos,
        d: cap.der.d_inf,
        req: nInf[ad].lados.izq?.As_req,
        As: cap.der.As_inf,
        As_c: cap.der.As_sup,
        d_c: dcSupBase,
        corr: det.corridas.inf.texto,
        bas: baston(cap.der.bastones_inf, 1, "inf"),
      },
    ];
  }

  const aciFlex = cfg.criterios_aci !== false;
  const conMinimo = (As: number, d: number, q: SeccionTramo): number =>
    Math.max(As, asMinExigido(As, asMin(fc, fy, q.b, q.h, d, aciFlex), permite43(sistema, cfg.regla_4_3 !== false)));
  const cols: ColFlexion[] = rawCols.map((c, j) => {
    const doble = analizarSeccionDoble(c.Mu, c.As, c.d, c.As_c, c.d_c, secDe(j), cfg.considerar_as_compresion, rhoMax(fc, fy, sistema),
      sistema === "porticos" ? 0.025 : Infinity);
    // ϕMn solo con el acero en tracción, como el motor; con A' solo donde la sección lo exige (As > ρmáx·b·d)
    const phiDiseno = cfg.considerar_as_compresion && c.As > doble.As_max_base + 1e-6 ? doble.phiMn_con_As : doble.phiMn_sin_As;
    // Si el análisis pide menos que el mínimo: 4/3·As donde la norma lo admite (permite43); si no, siempre el mínimo
    return { ...c, doble, phiDiseno, asReq: conMinimo(doble.As_req, c.d, secDe(j)) };
  });
  // Arriba al centro (no va en la tabla): lo que sobra ahí también cubre torsión
  const supC = hayEdicionBarras && tr ? aceroEnX((tr.x_inicio + tr.x_fin) / 2, "sup") : { As: cap.centro.As_sup ?? 0, d: cap.centro.d_sup ?? d1Sup };
  const sMed = seccionEn(sec, tr, tr ? (tr.x_inicio + tr.x_fin) / 2 : 0);
  const excSupCentro = supC.As - conMinimo(asRequerido(cap.centro.Mu_neg ?? 0, sMed.b, supC.d, fc, fy), supC.d, sMed);

  const secCol = (c: ColFlexion) => secDe(cols.indexOf(c));
  const asMinCol = (c: ColFlexion) => asMin(fc, fy, secCol(c).b, secCol(c).h, c.d, aciFlex);
  const asRequeridoCol = (c: ColFlexion) => c.asReq;
  const def: [string, string, (c: ColFlexion) => string | ReactNode, (c: ColFlexion) => string][] = [
    ["Mu", "tonf·m", (c) => f2(c.Mu), (c) => f2(c.Mu)],
    ["b", "cm", (c) => fDim(secCol(c).b), (c) => fDim(secCol(c).b)],
    ["h", "cm", (c) => fDim(secCol(c).h), (c) => fDim(secCol(c).h)],
    ["d", "cm", (c) => f1(c.d), (c) => f1(c.d)],
    ["As del análisis", "cm²", (c) => f2(c.doble.As_req), (c) => f2(c.doble.As_req)],
    ["As mín", "cm²", (c) => f2(asMinCol(c)), (c) => f2(asMinCol(c))],
    ["ρmáx·b·d", "cm²", (c) => f2(c.doble.As_max_base), (c) => f2(c.doble.As_max_base)],
    ["+ A's·f's/fy", "cm²", (c) => f2(c.doble.deltaAs_comp), (c) => f2(c.doble.deltaAs_comp)],
    ["As máx", "cm²", (c) => f2(c.doble.As_max), (c) => f2(c.doble.As_max)],
    ["As requerido", "cm²", (c) => f2(asRequeridoCol(c)), (c) => f2(asRequeridoCol(c))],
    ["As diseño (colocado)", "cm²", (c) => f2(c.As), (c) => f2(c.As)],
    ["Corrida", "-", (c) => c.corr, (c) => c.corr],
    ["Bastón", "-", (c) => c.bas, (c) => c.bas],
    ["A's (compresión)", "cm²", (c) => f2(c.As_c), (c) => f2(c.As_c)],
    ["d'", "cm", (c) => f1(c.d_c), (c) => f1(c.d_c)],
    ["c", "cm", (c) => f2(c.doble.c), (c) => f2(c.doble.c)],
    // ϕMn de diseño: solo con tracción, salvo donde la sección exige A' (As > ρmáx·b·d)
    ["ϕMn", "tonf·m", (c) => f2(c.phiDiseno), (c) => f2(c.phiDiseno)],
    ["f's", "kg/cm²", (c) => String(Math.round(c.doble.fs_prima)), (c) => String(Math.round(c.doble.fs_prima))],
    ["A's fluye", "-", (c) => c.doble.fluye, (c) => c.doble.fluye],
    ["Sección", "-", (c) => c.doble.seccion, (c) => c.doble.seccion],
    ["ϕMn sin A's", "tonf·m", (c) => f2(c.doble.phiMn_sin_As), (c) => f2(c.doble.phiMn_sin_As)],
    ["ϕMn con A's", "tonf·m", (c) => f2(c.doble.phiMn_con_As), (c) => f2(c.doble.phiMn_con_As)],
    ["Requiere A's", "-", (c) => (c.doble.requiere_As ? "Sí" : "No"), (c) => (c.doble.requiere_As ? "Sí" : "No")],
    [
      "ϕMn ≥ Mu",
      "-",
      (c) => <Estado ok={c.phiDiseno >= c.Mu - 1e-3} />,
      (c) => (c.phiDiseno >= c.Mu - 1e-3 ? "OK" : "NO"),
    ],
  ];

  return {
    cols, excSupCentro,
    filas: def.map(([n, u, fn]) => [n, u, ...cols.map(fn)]),
    tsv: def.map(([n, u, , fnT]) => [n, u, ...cols.map(fnT)]),
  };
}

function filasVerifFlexion(
  p: PayloadDiseno,
  k: number,
  sec: SeccionTramo,
  cols: ColFlexion[],
  rec: Recalculo,
  sistema: SistemaEstructural,
): { filas: ReactNode[][]; tsv: string[][]; resumen: LineaVerif[] } {
  const det = p.detallado!;
  const cfg = p.viga.config;
  const tr = p.tramos_render[k];
  const { fc, fy, b } = sec;

  const xm = tr ? (tr.x_inicio + tr.x_fin) / 2 : 0;
  const corrSupBs = rec.barras.filter((q) => q.cara === "sup" && q.tipo.startsWith("CORRIDA") && q.x_inicio <= xm && xm <= q.x_fin);
  const corrInfBs = rec.barras.filter((q) => q.cara === "inf" && q.tipo.startsWith("CORRIDA") && q.x_inicio <= xm && xm <= q.x_fin);
  const nCorrSup = corrSupBs.length ? corrSupBs.reduce((a, q) => a + q.cantidad, 0) : (det.corridas.sup.cantidad as number);
  const nCorrInf = corrInfBs.length ? corrInfBs.reduce((a, q) => a + q.cantidad, 0) : (det.corridas.inf.cantidad as number);
  const areaCorrSup = corrSupBs.length ? corrSupBs.reduce((a, q) => a + q.area, 0) : (det.corridas.sup.area as number);
  const areaCorrInf = corrInfBs.length ? corrInfBs.reduce((a, q) => a + q.area, 0) : (det.corridas.inf.area as number);

  const dSup1 = peralteEfectivo(cfg, sec, diamBarra(det.corridas.sup.diametro) || 1.588, 1);
  const dInf1 = peralteEfectivo(cfg, sec, diamBarra(det.corridas.inf.diametro) || 1.588, 1);
  const aci = cfg.criterios_aci !== false;
  const asMinSup = asMin(fc, fy, b, sec.h, dSup1, aci);
  const asMinInf = asMin(fc, fy, b, sec.h, dInf1, aci);
  const minTxt = aci ? "máx(0.7√f'c, 14)·b·d/fy" : "máx(0.7√f'c/fy·b·d, As de 1.2Mcr de b·h)";

  const limAsMax = (c: ColFlexion) => c.doble.As_max;
  const gob = cols.reduce((best, c) => (c.As / Math.max(1e-3, limAsMax(c)) > best.As / Math.max(1e-3, limAsMax(best)) ? c : best), cols[0]);
  const limGob = limAsMax(gob);

  const phiInfIzq = cols[2].phiDiseno;
  const phiInfDer = cols[4].phiDiseno;
  // Manda el diagrama, como en k1 (decisión del usuario): la corrida ≥ k2 del mayor Mu de diseño en las caras, igual
  // que el motor; no de la resistencia colocada, que sube al redondear las barras
  const muMaxCaras = Math.max(...[cols[0], cols[1], cols[2], cols[4]].map((c) => Math.abs(c.Mu)));
  const k2 = Number(det.tramos?.[k]?.curvas?.k2 ?? 0.25);
  const k2Txt = Math.abs(k2 - 0.25) < 1e-6 ? "1/4" : k2.toFixed(2);

  const rMb = rhoMax(fc, fy, sistema) * b;
  const phiCorrSup = phiMnExacto(areaCorrSup, dSup1, areaCorrInf, Math.max(3, sec.h - dInf1), sec, cfg.considerar_as_compresion, rMb * dSup1);
  const phiCorrInf = phiMnExacto(areaCorrInf, dInf1, areaCorrSup, Math.max(3, sec.h - dSup1), sec, cfg.considerar_as_compresion, rMb * dInf1);

  // Solo gravedad: sin los requisitos de flexión del cap. 21 (k1, k2 y mínimo de la corrida); las 2 corridas por cara
  // quedan como integridad estructural (7.13), igual que en el motor
  const sism = sistema !== "no_sismica";
  const artCorr = !sism ? "7.13" : sistema === "porticos" ? "21.5.2.1" : "21.4.4.1";
  const artCap = sistema === "porticos" ? "21.5.2.2" : "21.4.4.3";
  const k1 = sistema === "porticos" ? 0.5 : 1 / 3;
  const k1Txt = sistema === "porticos" ? "1/2" : "1/3";

  const items: { desc: string; norma: string; unidad: string; lim: string; col: string; ok: boolean; aviso?: boolean }[] = [
    { desc: "Mínimo 2 barras corridas superiores", norma: artCorr, unidad: "barras", lim: "2", col: String(nCorrSup), ok: nCorrSup >= 2 },
    { desc: "Mínimo 2 barras corridas inferiores", norma: artCorr, unidad: "barras", lim: "2", col: String(nCorrInf), ok: nCorrInf >= 2 },
    // Con la regla 4/3 el mínimo se exige por sección; sin ella (pórticos siempre; muros sin ACI) lo lleva la corrida
    ...(permite43(sistema, cfg.regla_4_3 !== false) ? [] : [
      { desc: `Corrida superior ≥ As mín (${minTxt})`, norma: artCorr, unidad: "cm²", lim: f2(asMinSup), col: f2(areaCorrSup), ok: areaCorrSup >= asMinSup - 1e-3 },
      { desc: `Corrida inferior ≥ As mín (${minTxt})`, norma: artCorr, unidad: "cm²", lim: f2(asMinInf), col: f2(areaCorrInf), ok: areaCorrInf >= asMinInf - 1e-3 },
    ]),
    {
      desc: cfg.considerar_as_compresion
        ? `As colocado ≤ As máx (ρmáx·b·d + A's·f's/fy) · ${gob.etiqueta}`
        : `As colocado ≤ As máx · ${gob.etiqueta}`,
      norma: cfg.considerar_as_compresion ? "10.3.4" : (sistema === "porticos" ? "21.5.2.1" : "10.3.4"),
      unidad: "cm²",
      lim: f2(limGob),
      col: f2(gob.As),
      ok: gob.As <= limGob + 1e-2,
    },
    // Con el momento negativo de esa misma cara (diagrama amplificado del cap. 21), no con la resistencia colocada.
    // En un extremo liberado (rótula en ETABS) no hay nudo que transmita momento: la regla no aplica
    ...(!sism ? [] : ([["izquierda", "liberado_izq", cols[0].Mu, phiInfIzq], ["derecha", "liberado_der", cols[1].Mu, phiInfDer]] as const).map(([lado, clave, muNeg, inf]) =>
      det.tramos?.[k]?.[clave]
        ? { desc: `Cara ${lado}: ϕMn⁺ ≥ ${k1Txt} Mu⁻ (no aplica: extremo liberado)`, norma: artCap, unidad: "tonf·m", lim: "—", col: f2(inf), ok: true }
        : { desc: `Cara ${lado}: ϕMn⁺ ≥ ${k1Txt} Mu⁻`, norma: artCap, unidad: "tonf·m", lim: f2(k1 * Math.abs(muNeg)), col: f2(inf), ok: inf >= k1 * Math.abs(muNeg) - 1e-3 })),
    ...(!sism ? [] : [
      { desc: `Cualquier sección: ϕMn⁻ ≥ ${k2Txt} del mayor Mu en las caras`, norma: artCap, unidad: "tonf·m", lim: f2(k2 * muMaxCaras), col: f2(phiCorrSup), ok: phiCorrSup >= k2 * muMaxCaras - 1e-3 },
      { desc: `Cualquier sección: ϕMn⁺ ≥ ${k2Txt} del mayor Mu en las caras`, norma: artCap, unidad: "tonf·m", lim: f2(k2 * muMaxCaras), col: f2(phiCorrInf), ok: phiCorrInf >= k2 * muMaxCaras - 1e-3 },
    ]),
  ];

  // Anclaje con gancho en los apoyos extremos del tramo, con las barras actuales
  const t = det.tramos[k];
  verificarGanchos(p, rec.barras)
    .filter((v) => (v.ambito.startsWith(`Apoyo ${t.apoyo_izq} `) || v.ambito.startsWith(`Apoyo ${t.apoyo_der} `)) && !v.cumple)
    .forEach((v) => {
      items.push({
        desc: `${v.ambito}: ${v.descripcion}`,
        norma: v.norma.replace("E.060 ", ""),
        unidad: "m",
        lim: f2(v.limite),
        col: f2(v.valor),
        ok: v.cumple,
        aviso: true,
      });
    });

  // Resumen de la memoria: una línea por regla con las mismas condiciones de arriba; en las de dos caras, la que manda
  const resumen: LineaVerif[] = [
    { desc: "Mínimo 2 barras corridas arriba y abajo", norma: artCorr, unidad: "barras", lim: "2", col: String(Math.min(nCorrSup, nCorrInf)), ok: nCorrSup >= 2 && nCorrInf >= 2 },
  ];
  if (!permite43(sistema, cfg.regla_4_3 !== false)) {
    const supManda = areaCorrSup / Math.max(1e-6, asMinSup) <= areaCorrInf / Math.max(1e-6, asMinInf);
    resumen.push({
      desc: "Corrida ≥ As mín", tex: ["Corrida: ", "A_s \\ge A_{s,mín}"], donde: supManda ? "superior" : "inferior", norma: artCorr, unidad: "cm²",
      lim: f2(supManda ? asMinSup : asMinInf), col: f2(supManda ? areaCorrSup : areaCorrInf),
      ok: areaCorrSup >= asMinSup - 1e-3 && areaCorrInf >= asMinInf - 1e-3,
    });
  }
  const itMax = items.find((it) => it.desc.startsWith("As colocado ≤ As máx"))!;
  resumen.push({ ...itMax, desc: "As colocado ≤ As máx", tex: ["", "A_s \\le A_{s,máx}"], donde: gob.etiqueta.toLowerCase() });
  if (sism) {
    // k1: la cara con menos holgura entre las que transmiten momento (un extremo liberado no cuenta)
    const caras = ([["izquierda", "liberado_izq", cols[0].Mu, phiInfIzq], ["derecha", "liberado_der", cols[1].Mu, phiInfDer]] as const)
      .filter(([, clave]) => !det.tramos?.[k]?.[clave]);
    const texK1 = `\\phi M_n^{+} \\ge ${k1Txt}\\,M_u^{-}`;
    if (!caras.length) resumen.push({ desc: `Cara: ϕMn⁺ ≥ ${k1Txt} Mu⁻`, tex: ["En la cara: ", texK1], norma: artCap, unidad: "tonf·m", lim: "—", col: "—", ok: true, estado: "No aplica" });
    else {
      const [lado, , muNeg, inf] = caras.reduce((m, c) => (c[3] / Math.max(1e-6, k1 * Math.abs(c[2])) < m[3] / Math.max(1e-6, k1 * Math.abs(m[2])) ? c : m));
      resumen.push({
        desc: `Cara: ϕMn⁺ ≥ ${k1Txt} Mu⁻`, tex: ["En la cara: ", texK1], donde: lado, norma: artCap, unidad: "tonf·m",
        lim: f2(k1 * Math.abs(muNeg)), col: f2(inf), ok: caras.every(([, , mu, phi]) => phi >= k1 * Math.abs(mu) - 1e-3),
      });
    }
    resumen.push({
      desc: `Cualquier sección: ϕMn ≥ ${k2Txt} del mayor Mu en las caras`, tex: ["En toda sección: ", `\\phi M_n^{-},\\ \\phi M_n^{+} \\ge ${k2Txt}\\,M_{u,máx}`],
      norma: artCap, unidad: "tonf·m", lim: f2(k2 * muMaxCaras), col: f2(Math.min(phiCorrSup, phiCorrInf)),
      ok: phiCorrSup >= k2 * muMaxCaras - 1e-3 && phiCorrInf >= k2 * muMaxCaras - 1e-3,
    });
  }
  // Ganchos que no caben: un aviso por apoyo, como en la tabla de diseño
  items.filter((it) => it.aviso).forEach((it) => resumen.push(it));

  return {
    filas: items.map((it) => [it.desc, it.norma, it.unidad, it.lim, it.col, <Estado ok={it.ok} aviso={it.aviso} />]),
    tsv: items.map((it) => [it.desc, it.norma, it.unidad, it.lim, it.col, it.ok ? "OK" : it.aviso ? "Aviso" : "NO"]),
    resumen,
  };
}

/** Datos de flexión y corte por tramo (tabla de diseño y memoria de cálculo), con las ediciones manuales aplicadas. */
export function calcularBloquesTramo(
  p: PayloadDiseno,
  rec: Recalculo,
  edE: Record<number, EdicionEstribo>,
  hayEdicionBarras: boolean,
  sistema: SistemaEstructural,
) {
  const det = p.detallado!;
  const secs = seccionesDePayload(p);

  const cfg = p.viga.config;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (det.tramos as Record<string, any>[]).map((t, k) => {
    const est = t.estribos;
    const ee = edE[k];
    const er = rec.estribos[k];
    const tr = p.tramos_render[k];
    const sis = sistemaTramo(tr, sistema);         // tramo chato: solo gravedad aunque el pórtico sea sísmico
    const curva = rec.curvas[k];
    const secBase = secs[k];
    const nomEst: string = ee?.diametro ?? est.nom_est;
    const nRamas: number = ee?.n_ramas ?? est.n_ramas;
    const dbEst = diamBarra(nomEst) || 0.95;
    const sec = { ...secBase, db_estribo: dbEst };

    const flex = datosFlexionTramo(p, k, sec, rec, hayEdicionBarras, sis);
    const verFlex = filasVerifFlexion(p, k, sec, flex.cols, rec, sis);

    const Ln = t.L_n as number;
    const xIni = tr?.x_inicio ?? 0, xFin = tr?.x_fin ?? Ln;
    type Lado = "izq" | "der";
    /** d, b y h en cm; ϕVc y Vs máx en tonf. */
    interface Corte { d: number; phiVc: number; vsMax: number; b: number; h: number }
    const b = sec.b;
    const h = sec.h;
    const dCorte = est.d_corte as number;

    // Momentos en las caras para el cortante por capacidad, de los ϕMn de la tabla de flexión (solo acero en tracción):
    // Mn = ϕMn/0.9; en pórticos Mpr = 1.25·Mn (E.060 21.5.4.1) o, con la opción del proyecto, con fs = 1.25·fy y ϕ = 1. Cruzados: con el sismo de
    // izquierda a derecha, M+ en la cara izquierda y M− en la derecha; al revés, M− izquierda y M+ derecha
    const aci = cfg.criterios_aci !== false;
    const fMpr = sis === "porticos" ? 1.25 : 1;
    const mpr = (c: ColFlexion) => {
      const T = 1.25 * sec.fy * c.As;
      return (T * (c.d - T / (1.7 * sec.fc * b))) / 1e5;
    };
    const mn = (c: ColFlexion) => (sis === "porticos" && cfg.mpr_por_fy ? mpr(c) : (fMpr * Math.abs(c.phiDiseno)) / 0.9);
    const sismoID = { i: mn(flex.cols[2]), d: mn(flex.cols[1]) }; // izq. → der.: M+ izq., M− der.
    const sismoDI = { i: mn(flex.cols[0]), d: mn(flex.cols[4]) }; // der. → izq.: M− izq., M+ der.
    // Luz del reparto: la del elemento en el modelo (o la libre, según Parámetros de diseño), la misma del motor
    const Lcap = Number(est.L_cortante ?? t.L_modelo ?? Ln) || Ln;
    const vCapID = Lcap > 1e-6 ? (sismoID.i + sismoID.d) / Lcap : 0;
    const vCapDI = Lcap > 1e-6 ? (sismoDI.i + sismoDI.d) / Lcap : 0;

    // Viso = 1.25(CM+CV)·Ln/2 en cada extremo
    const dtoTramo = det.viga?.tramos?.[k];
    const visoDer = dtoTramo?.V_servicio_der != null
      ? Math.abs(dtoTramo.V_servicio_der) * cfg.factor_servicio_vg
      : Math.max(0, (est.Ve_der as number) - vCapID);
    const visoIzq = dtoTramo?.V_servicio_izq != null
      ? Math.abs(dtoTramo.V_servicio_izq) * cfg.factor_servicio_vg
      : Math.max(0, (est.Ve_izq as number) - vCapDI);

    // (a) en cada cara, con su propia gravedad y los dos sentidos del sismo (como el motor, vuA y el diagrama):
    //   sismo izq. → der. (M+ izq., M− der.): V = Vg + vCapID en la cara derecha y |Vg − vCapID| en la izquierda;
    //   sismo der. → izq. (M− izq., M+ der.): V = Vg + vCapDI en la cara izquierda y |Vg − vCapDI| en la derecha.
    const veDer = Math.max(visoDer + vCapID, Math.abs(visoDer - vCapDI));
    const veIzq = Math.max(visoIzq + vCapDI, Math.abs(visoIzq - vCapID));

    // Cortante del análisis en cada cara, como el motor y el diagrama (no a d de la cara), y combinación con sismo × 2.5
    const xIzqD = tr?.x_inicio ?? 0;
    const xDerD = tr?.x_fin ?? Ln;
    const vuD_izq = curva ? Math.abs(interpEn(curva.x_global, curva.Vu, xIzqD)) : (est.Vu_izq_analisis as number);
    const vuD_der = curva ? Math.abs(interpEn(curva.x_global, curva.Vu, xDerD)) : (est.Vu_der_analisis as number);

    const ampSismoDer = curva?.Vu_max?.length && curva?.Vu_min?.length
      ? Math.abs(curva.Vu_max[curva.Vu_max.length - 1] - curva.Vu_min[curva.Vu_min.length - 1]) / 2
      : Math.max(0, (est.Vu_der_analisis as number) - visoDer);
    const ampSismoIzq = curva?.Vu_max?.length && curva?.Vu_min?.length
      ? Math.abs(curva.Vu_max[0] - curva.Vu_min[0]) / 2
      : Math.max(0, (est.Vu_izq_analisis as number) - visoIzq);
    const sismo25Der = cortanteSismo25(tr, Ln) ?? visoDer + 2.5 * ampSismoDer;
    const sismo25Izq = cortanteSismo25(tr, 0) ?? visoIzq + 2.5 * ampSismoIzq;

    // La albañilería sigue el criterio de muros, como sistema_flexion del motor
    const comoMuros = sis === "muros" || sis === "albanileria";
    const vuDisDer = comoMuros
      ? Math.max(vuD_der, Math.min(veDer, sismo25Der))
      : sis === "porticos"
        ? Math.max(vuD_der, veDer)
        : vuD_der;
    const vuDisIzq = comoMuros
      ? Math.max(vuD_izq, Math.min(veIzq, sismo25Izq))
      : sis === "porticos"
        ? Math.max(vuD_izq, veIzq)
        : vuD_izq;
    const vuDisMax = Math.max(vuDisDer, vuDisIzq);

    const phiVc = est.phi_Vc as number;
    const vsMax = est.Vs_max as number;
    const vsReqDer = Math.max(0, (vuDisDer - phiVc) / 0.85);
    const vsReqIzq = Math.max(0, (vuDisIzq - phiVc) / 0.85);

    const Av = nRamas * areaBarra(nomEst);
    // Corte de cada punto: en una cartela, d, ϕVc y Vs máx son los de su sección (en un tramo recto, los del motor)
    const variable = esCartela(tr);
    const corteDe = (lado: Lado, dx: number): Corte => {
      if (!variable) return { d: dCorte, phiVc, vsMax, b, h };
      const x = lado === "izq" ? xIni + dx : xFin - dx, q = seccionEn(sec, tr, x);
      return { ...corteEn(p, k, sec, x, { d: peralteEfectivo(cfg, sec, 1.588, 1), phiVc, vsMax }), b: q.b, h: q.h };
    };

    const barrasTramo = rec.barras.filter((q) => tr && q.x_inicio < tr.x_fin - 1e-3 && q.x_fin > tr.x_inicio + 1e-3);
    const dbsLong = barrasTramo.map((q) => diamBarra(q.diametro)).filter((v) => v > 0);
    const dbLongMin = dbsLong.length
      ? Math.min(...dbsLong)
      : Math.min(diamBarra(det.corridas.sup.diametro) || 99, diamBarra(det.corridas.inf.diametro) || 99);
    const dbLongMax = dbsLong.length
      ? Math.max(...dbsLong)
      : Math.max(diamBarra(det.corridas.sup.diametro) || 0, diamBarra(det.corridas.inf.diametro) || 0);
    const dbCompMin = Math.min(
      diamBarra(det.corridas.sup.diametro) || dbLongMin,
      diamBarra(det.corridas.inf.diametro) || dbLongMin,
    );

    const LADOS: Lado[] = ["izq", "der"];
    /** Separación (m) a dx de una cara: la de su zona y, en lo editado, la que de verdad queda entre los estribos. */
    const sEn = (lado: Lado, dx: number): number => (er ? separacionEn(er, lado === "izq" ? xIni + dx : xFin - dx, xIni, xFin) : est.Snc);
    // Editados: el primer estribo de cada apoyo, tal como quedó colocado (en la punta de un voladizo no se exige)
    const apoyado = (lado: Lado) => p.apoyos_render[lado === "izq" ? k : k + 1]?.tipo !== "libre";
    const primero = (lado: Lado) => (!er?.x_estribos.length ? Ln : lado === "izq" ? er.x_estribos[0] - xIni : xFin - er.x_estribos[er.x_estribos.length - 1]);
    const s1Cm = ee ? Math.max(ee.s1 * 100, ...LADOS.filter(apoyado).map((l) => Math.round(primero(l) * 1000) / 10)) : (er?.s1 ?? 0.05) * 100;
    const tieneConf = ee ? ee.n_confinados > 0 : (est.n_conf ?? er?.n_confinados ?? 0) > 0;
    // Sin estribos cerrados (gravedad), la del resto es la que está colocada
    const sCm = (ee ? (tieneConf ? ee.So : ee.Snc) : est.So > 0 && (tieneConf || sis !== "no_sismica") ? est.So : est.Snc) * 100;
    const sncCm = (ee ? ee.Snc : est.Snc) * 100;
    // Distribuidos solo desde la izquierda, el apoyo derecho no tiene estribos cerrados (salvo que lleguen hasta él)
    const loReal = ee ? (ee.solo_izquierda && apoyado("der") && er.Lo < Ln - 0.05 ? 0 : er.Lo) : (est.Lo > 0 ? est.Lo : (2 * h) / 100);

    // Según la versión de la E.060; en la de 2009, 21.4.4.4 (a) no exige menos de 15 cm por d/4
    const lim = limitesConfinamiento(sis, cfg.norma_e060);
    const d4 = lim.d4Min15 ? Math.max(dCorte / 4, 15) : dCorte / 4;
    const multDbLong = lim.multDb;
    const topeConfCm = lim.topeCm;
    const sMaxConfCm = est.So_limite != null && (!ee || sis === "no_sismica")
      ? (est.So_limite as number) * 100
      : Math.min(d4, multDbLong * dbLongMin, lim.usa24de ? 24 * dbEst : Infinity, topeConfCm);

    // Solo gravedad sin estribos cerrados: junto a la cara están los de la transición o el resto, y se revisa desde el primer
    // estribo (5 cm), como el motor (_zona_transicion)
    const sinConf = sis === "no_sismica" && !tieneConf && !est.viga_chata;
    const vsDe = (s: number, q: Corte = { d: dCorte, phiVc, vsMax, b, h }) => (s > 1e-6 ? Math.min(q.vsMax, (Av * sec.fy * q.d) / (s * 1000)) : 0);
    /** Separación (cm) y ϕVn junto a una cara. */
    const sCaraCm = (lado: Lado) => (sinConf ? sEn(lado, 0.05) * 100 : ee ? Math.max(sCm, sEn(lado, 0.05) * 100) : sCm);
    const phiVnCara = (lado: Lado) => (est.viga_chata && cfg.viga_chata_sin_vc_estribos ? phiVc : corteDe(lado, 0).phiVc + 0.85 * vsDe(sCaraCm(lado), corteDe(lado, 0)));
    const phiVnMax = phiVc + 0.85 * vsMax;

    // Separación por corte paso a paso (E.060 11.5), con el Av del estribo elegido: s por cálculo, s por Av mín
    // (11.5.6.3, si Vu > ϕVc/2) y el límite según Vs (11.5.5). s requerido = el menor
    const raizVs = (Math.sqrt(sec.fc) * b * dCorte) / 1000;
    const raizDe = (q: Corte) => (Math.sqrt(sec.fc) * q.b * q.d) / 1000;
    const sAvMin = (Av * sec.fy) / (Math.max(0.2 * Math.sqrt(sec.fc), 3.5) * b);
    /** Vu ≤ ϕVc/2, criterio ACI 318. */
    const esChico = (Vu: number, phiVcU: number) => aci && Vu <= phiVcU / 2;
    const limS = (Vs: number, chico: boolean, q: Corte = { d: dCorte, phiVc, vsMax, b, h }) =>
      (chico ? Math.min(16 * dbLongMin, 48 * dbEst, q.b) : Vs <= 1.1 * raizDe(q) ? Math.min(q.d / 2, 60) : Math.min(q.d / 4, 30));
    // La chata solo por gravedad no necesita estribos donde el concreto alcanza (11.5.6.1; motor: estribos_gravedad)
    const sinExigir = sis === "no_sismica" && esTramoChato(h, cfg.h_max_viga_chata);
    const detalleS = (Vu: number, phiVcU: number, q: Corte = { d: dCorte, phiVc, vsMax, b, h }) => {
      const libre = (sinExigir || (variable && sis === "no_sismica" && esTramoChato(q.h, cfg.h_max_viga_chata))) && Vu <= phiVcU + 1e-3;
      const Vs = Math.max(0, (Vu - phiVcU) / 0.85);
      const sCalc = Vs > 1e-6 ? (Av * sec.fy * q.d) / (Vs * 1000) : null;
      const usaAvMin = !libre && Vu > phiVcU / 2;
      const chico = esChico(Vu, phiVcU), lim = limS(Vs, chico, q);
      const criterio = libre ? "Vu ≤ ϕVc (viga chata)" : chico ? "Vu ≤ ϕVc/2 (ACI 318): s ≤ mín(16 db, 48 de, b)"
        : Vs <= 1e-6 ? (usaAvMin ? "ϕVc/2 < Vu ≤ ϕVc: estribos mínimos, s ≤ mín(d/2, 60)" : "Vu ≤ ϕVc/2: s ≤ mín(d/2, 60)")
          : Vs <= 1.1 * raizDe(q) ? "Vs ≤ 1.1√f'c·b·d: s ≤ mín(d/2, 60)" : "1.1√f'c·b·d < Vs ≤ 2.1√f'c·b·d: s ≤ mín(d/4, 30)";
      const sReq = Vs > 2.1 * raizDe(q) ? null : libre ? Infinity : Math.min(sCalc ?? Infinity, usaAvMin ? sAvMin : Infinity, lim);
      return { Vs, sCalc, usaAvMin, lim, criterio, sReq, libre };
    };
    const sTxt = (v: number | null) => (v === null || !Number.isFinite(v) ? "—" : f1(v));

    // Cortante de diseño a una distancia de cada cara: Ve lineal y envolvente del análisis, con el criterio de la cara (E.060 11.5)
    const vuEn = (lado: Lado, dx: number): number => {
      if (!curva) return vuDisMax;
      const [viso, va, vb] = lado === "izq" ? [visoIzq, vCapDI, vCapID] : [visoDer, vCapID, vCapDI];
      const x = lado === "izq" ? xIni + dx : xFin - dx;
      const vg = viso * Math.max(0, 1 - (2 * dx) / Ln);
      const ve = Math.max(vg + va, Math.abs(vg - vb));
      const an = Math.max(Math.abs(interpEn(curva.x_global, curva.Vu_max, x)), Math.abs(interpEn(curva.x_global, curva.Vu_min, x)));
      const v25 = cortanteSismo25(tr, lado === "izq" ? dx : Ln - dx) ?? vg + (2.5 * Math.abs(interpEn(curva.x_global, curva.Vu_max, x) - interpEn(curva.x_global, curva.Vu_min, x))) / 2;
      return comoMuros ? Math.max(an, Math.min(ve, v25)) : sis === "porticos" ? Math.max(an, ve) : an;
    };
    const vuA = (dx: number): number => Math.max(...LADOS.map((l) => vuEn(l, dx)));
    // Vu con que se diseñan los estribos de cada extremo
    const vuCara: Record<Lado, number> = sinConf ? { izq: vuEn("izq", 0.05), der: vuEn("der", 0.05) } : { izq: vuDisIzq, der: vuDisDer };
    // Resistencia máxima de la sección: en una cartela, la cara con menos holgura
    const maxCorte = !variable ? { vu: vuDisMax, phi: phiVnMax }
      : LADOS.map((l) => { const q = corteDe(l, 0); return { vu: vuCara[l], phi: q.phiVc + 0.85 * q.vsMax }; }).reduce((m, q) => (q.vu / q.phi > m.vu / m.phi ? q : m));
    const cD = corteDe("der", 0), cI = corteDe("izq", 0);
    const dS = detalleS(vuCara.der, cD.phiVc, cD), iS = detalleS(vuCara.izq, cI.phiVc, cI);

    // Cartela: manda el extremo que pide la menor separación, no el de mayor Vu
    const ladoManda: Lado = Math.min(iS.sReq ?? 0, cI.d / 2) < Math.min(dS.sReq ?? 0, cD.d / 2) ? "izq" : "der";
    // Punto más exigido fuera del confinamiento, con la separación que realmente hay en cada punto (transición o resto)
    let vuEnLo = 0, phiVnResto = phiVc + 0.85 * vsDe(sEn("izq", Ln / 2) * 100);
    // En el confinamiento, So (con su piso de 5 cm) frente al Vu de la cara, como el motor (11.1.1)
    const phiVnConf = phiVc + 0.85 * vsDe(sCm);
    const desde = sinConf ? 0.05 : er ? finConfinamiento(er) : sis === "no_sismica" ? 0 : Math.min((2 * h) / 100, Ln / 2);
    // Lo editado, además, contra el s máx. de cada punto (11.5.5) y donde la zona cerrada no tiene sus estribos a So
    let sinCerrar = false, sFueraCm = sncCm, sCritica = 0, sPideCm = 0;      // sPideCm: la mayor s donde esa chata sí pide estribos
    const peorS = { s: 0, lim: 0, chico: false, veces: 1 + 1e-6 };
    const revisar = (lado: Lado, dx: number, phiVcX: number) => {
      const q = corteDe(lado, dx);
      const vu = vuEn(lado, dx), s = sEn(lado, dx) * 100, phi = (variable ? q.phiVc : phiVcX) + 0.85 * vsDe(s, q);
      if (vu - phi > vuEnLo - phiVnResto) { vuEnLo = vu; phiVnResto = phi; sCritica = s; }
      if (vu > phiVc + 1e-3) sPideCm = Math.max(sPideCm, s);
    };
    const revisarS = (lado: Lado, dx: number) => {
      const vu = vuEn(lado, dx), s = sEn(lado, dx) * 100, q = corteDe(lado, dx), phiVc = q.phiVc;
      sFueraCm = Math.max(sFueraCm, s);
      if (vu > phiVc + 1e-3) sPideCm = Math.max(sPideCm, s);
      if (s <= S_MIN_CM + 1e-6 || (sinExigir && vu <= phiVc)) return;
      const chico = esChico(variable ? vu : vuA(dx), phiVc), lim = limS(Math.max(0, (vu - phiVc) / 0.85), chico, q);
      if (s / lim > peorS.veces) Object.assign(peorS, { s, lim, chico, veces: s / lim });
    };
    LADOS.filter((l) => vuCara[l] > phiVc + 1e-3).forEach((l) => { sPideCm = Math.max(sPideCm, sCaraCm(l)); });
    if (ee && tieneConf) {
      if (sis === "no_sismica") LADOS.forEach((l) => {
        const phi = phiVnCara(l);
        if (vuCara[l] - phi > vuEnLo - phiVnResto) { vuEnLo = vuCara[l]; phiVnResto = phi; sCritica = sCaraCm(l); }
      });
      for (let dx = 0.05; dx < Math.min(desde, Ln / 2) - 1e-9; dx += 0.05) {
        LADOS.forEach((l) => {
          const abierto = sEn(l, dx) > er.So + 1e-3;
          if (abierto) sinCerrar = true;
          if (abierto || sis === "no_sismica") { revisar(l, dx, phiVc); revisarS(l, dx); }
        });
      }
    }
    for (let dx = desde; dx <= Ln / 2 + 1e-9; dx += 0.05) LADOS.forEach((l) => revisar(l, dx, phiVc));
    if (ee) for (let dx = desde; dx <= Ln / 2 + 1e-9; dx += 0.01) LADOS.forEach((l) => revisarS(l, dx));   // un hueco puede caer entre dos puntos

    const etq = sis === "porticos" ? "Mpr" : "Mn";
    const luzEtq = cfg.luz_cortante === "libre" ? "Ln (luz libre)" : "L (luz del modelo)";
    const etqVuDis = comoMuros ? "Vu = máx(análisis, mín((a), (b)))" : sis === "porticos" ? "Vu = máx((a), análisis)" : "Vu";
    // Solo gravedad: sin cortante por capacidad ni sismo × 2.5 (rige el Vu del análisis)
    const filasCapacidad: [string, string, ReactNode, ReactNode][] = sis === "no_sismica" ? [] : [
      // Mpr = 1.25·ϕMn/0.9 o con 1.25·fy (Mn = ϕMn/0.9 en muros) de los ϕMn de la tabla de flexión: el (M+)/(M−) dice cuál cara
      [`${etq},i (cara izquierda)`, "tonf·m", `${f2(sismoID.i)} (M+)`, `${f2(sismoDI.i)} (M−)`],
      [`${etq},d (cara derecha)`, "tonf·m", `${f2(sismoID.d)} (M−)`, `${f2(sismoDI.d)} (M+)`],
      [luzEtq, "m", f2(Lcap), f2(Lcap)],
      [`(${etq},i + ${etq},d) / L`, "tonf", f2(vCapID), f2(vCapDI)],
      ["Vg = 1.25·V(CM + CV) en la cara", "tonf", f2(visoDer), f2(visoIzq)],
      [`(a) Ve = Vg + (${etq},i + ${etq},d) / L`, "tonf", f2(veDer), f2(veIzq)],
    ];
    // Cada fila se arma con el sismo izq. → der. y luego el der. → izq.; la tabla los muestra al revés (Luis): primero el
    // der. → izq., que da el Vu del extremo izquierdo, y a su derecha el del extremo derecho
    const filasCorteIzq = ([
      ...filasCapacidad,
      // El sismo × 2.5 es de muros o dual I (E.060 21.4.3 b); en pórticos o dual II no aplica
      ...(comoMuros ? [[`(b) V con sismo × 2.5: 1.25(CM + CV) ± 2.5CS${tr?.casos?.SZ ? " ± CSV" : ""}, 0.9CM ± 2.5CS${tr?.casos?.SZ ? " ± CSV" : ""}`, "tonf", f2(sismo25Der), f2(sismo25Izq)] as [string, string, ReactNode, ReactNode]] : []),
      ["Vu del análisis (en la cara)", "tonf", f2(vuD_der), f2(vuD_izq)],
      [etqVuDis, "tonf", f2(vuCara.der), f2(vuCara.izq)],
      [
        est.formula_vc === "detallada" ? "ϕVc (fórmula detallada 11.3.2)" : "ϕVc = ϕ·0.53√f'c·b·d",
        "tonf", f2(cD.phiVc), f2(cI.phiVc),
      ],
      ["Vs = (Vu − ϕVc)/ϕ", "tonf", f2(dS.Vs), f2(iS.Vs)],
      ["Estribo", "-", `Ø${nomEst} · ${nRamas} ramas`, `Ø${nomEst} · ${nRamas} ramas`],
      ["Av", "cm²", f2(Av), f2(Av)],
      ["s por cálculo = Av·fy·d/Vs", "cm", sTxt(dS.sCalc), sTxt(iS.sCalc)],
      ["s máx. por Av mín = Av·fy/(máx(0.2√f'c, 3.5)·b)", "cm", dS.usaAvMin ? f1(sAvMin) : "—", iS.usaAvMin ? f1(sAvMin) : "—"],
      ["Criterio de s", "-", dS.criterio, iS.criterio],
      ["s requerido", "cm", dS.sReq === null ? "No se puede diseñar" : sTxt(dS.sReq), iS.sReq === null ? "No se puede diseñar" : sTxt(iS.sReq)],
      ["s máx. en confinamiento", "cm", f1(variable ? Math.min(sMaxConfCm, cD.d / 2) : sMaxConfCm), f1(variable ? Math.min(sMaxConfCm, cI.d / 2) : sMaxConfCm)],
      ["s colocado (zona de confinamiento)", "cm", f1(sCaraCm("der")), f1(sCaraCm("izq"))],
      ["ϕVn = ϕ(Vc + Vs)", "tonf", f2(phiVnCara("der")), f2(phiVnCara("izq"))],
      ["ϕVn ≥ Vu", "-", <Estado ok={phiVnCara("der") >= vuCara.der - 1e-3} />, <Estado ok={phiVnCara("izq") >= vuCara.izq - 1e-3} />],
    ] as [string, string, ReactNode, ReactNode][]).map(([c, u, id, di]): [string, string, ReactNode, ReactNode] => [c, u, di, id]);

    // Verificaciones normativas de corte y confinamiento (incluye E.060 7.11.1 para A's en compresión)
    const artConf = cfg.norma_e060 === "2019" ? "2019" : sis === "porticos" ? "21.5.3.2" : "21.4.4.4";
    const artFuera = cfg.norma_e060 === "2019" ? "2019" : sis === "porticos" ? "21.5.3.4" : "21.4.4.5";
    const s1MaxCm = 5;
    const cM = corteDe("izq", Ln / 2);
    const vuCentro = vuA(Ln / 2), chicoCentro = esChico(vuCentro, cM.phiVc);
    const vsReqResto = Math.max(0, vuCentro / 0.85 - cM.phiVc / 0.85);
    const limFuera = limS(vsReqResto, chicoCentro, cM);
    // La separación del resto frente a su límite al centro; en lo editado, si ahí cumple, el punto que peor lo pasa
    const pasaCentro = sncCm > limFuera + 1e-6, exento = pasaCentro && sinExigir && vuCentro <= phiVc;
    const sResto = (pasaCentro && !exento) || !peorS.s ? { s: sncCm, lim: limFuera, chico: chicoCentro, exento } : { ...peorS, exento: false };
    // Fuera del confinamiento: el cortante donde termina la zona confinada y la separación que pide, para justificar el
    // «resto» de los estribos (s ≤ d/2: E.060 21.4.4.5 / 21.5.3.4)
    const vuFuera = vuA(desde), fS = detalleS(vuFuera, phiVc);
    // Si el confinamiento cubre todo el tramo no hay zona fuera de él
    const hayFuera = desde < Ln / 2 - 1e-6 || sinCerrar;
    const filasFuera: [string, string, string][] = !hayFuera ? [] : [
      ["Vu al terminar el confinamiento", "tonf", f2(vuFuera)],
      ["Vs = (Vu − ϕVc)/ϕ", "tonf", f2(fS.Vs)],
      ["s por cálculo = Av·fy·d/Vs", "cm", sTxt(fS.sCalc)],
      ...(fS.usaAvMin ? [["s máx. por Av mín = Av·fy/(máx(0.2√f'c, 3.5)·b)", "cm", f1(sAvMin)] as [string, string, string]] : []),
      ["s máx. fuera del confinamiento", "cm", fS.libre ? "—" : f1(limFuera)],
      ["s requerido", "cm", fS.sReq === null ? "No se puede diseñar" : fS.libre ? "—" : f1(Math.min(fS.sReq, limFuera))],
      // Lo colocado donde termina el confinamiento: la transición, si la hay, y luego el resto
      ...((er?.n_transicion ?? 0) > 0 && er?.S_transicion
        ? [["s colocado (transición)", "cm", `${er.n_transicion} @ ${f1(er.S_transicion * 100)}`] as [string, string, string]] : []),
      ["s colocado (resto)", "cm", f1(sncCm)],
      // Igual que en la zona de confinamiento: el valor de ϕVn y luego si cumple (el punto más exigido fuera de 2h). Si
      // ese punto no es el borde del confinamiento (la primera sección con la separación de afuera, una transición,
      // cargas), su Vu se dice: es el mismo del resumen de verificaciones
      ...(Math.abs(vuEnLo - vuFuera) > 0.005 ? [["Vu en la sección crítica", "tonf", f2(vuEnLo)] as [string, string, string]] : []),
      ...(ee && sCritica > sncCm + 0.05 ? [["s en la sección crítica", "cm", f1(sCritica)] as [string, string, string]] : []),
      ["ϕVn = ϕ(Vc + Vs)", "tonf", f2(phiVnResto)],
      ["ϕVn ≥ Vu", "-", phiVnResto >= vuEnLo - 1e-3 ? "Cumple" : "No cumple"],
    ];
    filasCorteIzq.push(...filasFuera.map(([c, u, v]): [string, string, ReactNode, ReactNode] => [`Fuera de 2h: ${c}`, u, v, v]));
    const tsvCelda = (v: ReactNode): string => (typeof v === "string" ? v : (v as { props?: { ok?: boolean } })?.props?.ok ? "OK" : "NO");
    const tsvCorteIzq = filasCorteIzq.map(([c, u, v1, v2]) => [c, u, tsvCelda(v1), tsvCelda(v2)]);
    const dbEstMinMm = dbLongMax > 2.54 + 1e-6 ? 12.7 : sis === "porticos" || dbLongMax > 1.6 ? 9.5 : 8.0;
    const lim711 = Math.min(16 * dbCompMin, 48 * dbEst, b);
    const reqAsCentro = flex.cols[3].doble.requiere_As;
    const reqAsCara = flex.cols.some((c, idx) => idx !== 3 && c.doble.requiere_As);
    const algunaReqAs = reqAsCentro || reqAsCara;
    const sCarasCm = ee ? Math.max(sCm, ...LADOS.map(sCaraCm)) : sCm;
    const sConAvMin = sinExigir ? sPideCm : vuDisMax > phiVc / 2 ? Math.max(sCarasCm, sFueraCm) : 0;
    const sEval711 = reqAsCentro ? Math.max(sCarasCm, sFueraCm) : sCarasCm;
    const ok711 = !algunaReqAs || sEval711 <= lim711 + 1e-6;

    // `estado`: fila informativa (no es falla): su texto va en la columna «Estado» en lugar de Cumple / No cumple
    let itemsVerCorte: { desc: string; norma: string; unidad: string; lim: string; col: string; ok: boolean; estado?: string }[] = est.viga_chata
      ? [
          // El estribaje de la chata es un criterio del proyecto: se coloca, no se explica en la memoria
          { desc: "Viga chata: ϕVc ≥ Vu diseño", norma: "11.5.6.1 c", unidad: "tonf", lim: f2(vuDisMax), col: f2(phiVc), ok: phiVc >= vuDisMax - 1e-3 },
        ]
      : [
          { desc: "Zona de confinamiento = 2h", norma: artConf, unidad: "m", lim: f2((2 * h) / 100), col: f2(loReal), ok: loReal >= (2 * h) / 100 - 1e-4 },
          { desc: lim.d4Min15 ? "s ≤ d/4 (no es necesario menor de 15 cm)" : "s ≤ d/4", norma: artConf, unidad: "cm", lim: f1(d4), col: f1(sCm), ok: sCm <= d4 + 1e-6 },
          { desc: `s ≤ ${multDbLong} db (longitudinal)`, norma: artConf, unidad: "cm", lim: f1(multDbLong * dbLongMin), col: f1(sCm), ok: sCm <= multDbLong * dbLongMin + 1e-6 },
          ...(lim.usa24de ? [{ desc: "s ≤ 24 db (estribo)", norma: artConf, unidad: "cm", lim: f1(24 * dbEst), col: f1(sCm), ok: sCm <= 24 * dbEst + 1e-6 }] : []),
          { desc: `s ≤ ${topeConfCm} cm`, norma: artConf, unidad: "cm", lim: f1(topeConfCm), col: f1(sCm), ok: sCm <= topeConfCm + 1e-6 },
          { desc: "Primer estribo a la cara", norma: artConf, unidad: "cm", lim: `≤ ${s1MaxCm}`, col: f1(s1Cm), ok: s1Cm <= s1MaxCm + 1e-6 },
          { desc: "Diámetro de estribo ≥ mínimo según la barra", norma: artConf, unidad: "mm", lim: f1(dbEstMinMm), col: f1(dbEst * 10), ok: dbEst * 10 >= dbEstMinMm - 0.1 },
          { desc: "Con A's requerido: s ≤ 16 db, 48 de, b", norma: "7.11.1", unidad: "cm", lim: f1(lim711), col: f1(sEval711), ok: ok711 },
          { desc: sResto.chico ? "Fuera del confinamiento s ≤ mín(16 db, 48 de, b) (Vu ≤ ϕVc/2, ACI 318)" : sResto.lim < dCorte / 2 ? "Fuera del confinamiento s ≤ d/4 (Vs > 1.1√f'c·b·d)" : "Fuera del confinamiento s ≤ d/2", norma: artFuera, unidad: "cm", lim: f1(sResto.lim), col: f1(sResto.s), ok: sResto.exento || sResto.s <= sResto.lim + 1e-6, ...(sResto.exento ? { estado: "No se exige" } : {}) },
          ...(sis !== "no_sismica" ? [{ desc: "ϕVn ≥ Vu en el confinamiento", norma: "11.5", unidad: "tonf", lim: f2(vuDisMax), col: f2(phiVnConf), ok: phiVnConf >= vuDisMax - 1e-3 }] : []),
          ...(hayFuera ? [{ desc: "ϕVn ≥ Vu fuera del confinamiento", norma: "11.5", unidad: "tonf", lim: f2(vuEnLo), col: f2(phiVnResto), ok: phiVnResto >= vuEnLo - 1e-3 }] : []),
          ...(sConAvMin > 0 ? [{ desc: "Av ≥ Av mín: s ≤ Av·fy / (máx(0.2√f'c, 3.5)·b)", norma: "11.5.6.3", unidad: "cm", lim: f1(sAvMin), col: f1(sConAvMin), ok: sConAvMin <= sAvMin + 1e-6 }] : []),
          { desc: "Vu diseño ≤ ϕVn máx (Vs ≤ 2.1√f'c·b·d)", norma: "11.5.7.9", unidad: "tonf", lim: f2(maxCorte.phi), col: f2(maxCorte.vu), ok: maxCorte.vu <= maxCorte.phi + 1e-3 },
          // Torsión: la fila del umbral solo informa si se desprecia; decide la resistencia máxima de la sección (biela)
          ...(est.torsion
            ? [{
                desc: "Torsión despreciable: Tu ≤ ϕT umbral",
                norma: "11.6.1",
                unidad: "tonf·m",
                lim: f2(est.torsion.phi_Tn_umbral),
                col: f2(est.torsion.Tu_confinada),
                ok: true,
                ...(est.torsion.requiere_diseno ? { estado: "Se diseña" } : {}),
              }, ...(est.torsion.requiere_diseno ? [{
                desc: `Torsión: resistencia máxima de la sección (D/C ≤ 1)${est.torsion.h_biela ? ` · h = ${est.torsion.h_biela} cm` : ""}`,
                norma: "11.6.3.1",
                unidad: "-",
                lim: "1.00",
                col: f2(est.torsion.dc_strut ?? 0),
                ok: (est.torsion.dc_strut ?? 0) <= 1.0,
              }] : [])]
            : []),
        ];
    // Solo gravedad: sin zona de confinamiento (cap. 21); rigen la separación y el ϕVn del cap. 11 en todo el tramo y el
    // diámetro mínimo del estribo de 7.10.5.1, como en el motor
    if (sis === "no_sismica" && !est.viga_chata) {
      const conf = new Set(itemsVerCorte.filter((it) => it.norma === artConf && !/^(Diámetro|Fuera del confinamiento)/.test(it.desc)));
      itemsVerCorte = itemsVerCorte.filter((it) => !conf.has(it)).map((it) =>
        it.desc.startsWith("Diámetro") ? { ...it, norma: "7.10.5.1" }
          : it.norma === artFuera ? { ...it, desc: it.desc.replace("Fuera del confinamiento s", "Estribos: s"), norma: "11.5.5" }
            : it.desc === "ϕVn ≥ Vu fuera del confinamiento" ? { ...it, desc: "ϕVn ≥ Vu en todo el tramo" } : it);
    }

    // Resumen de la memoria: una línea por regla con el estado de las filas de arriba; las cuatro de s en 2h (d/4, db, de y
    // el tope) en una sola, frente a la menor
    const sinCap21 = sis === "no_sismica";
    const fila = (q: string) => itemsVerCorte.find((it) => it.desc.startsWith(q));
    const linea = (it: (typeof itemsVerCorte)[number] | undefined, tex?: [string, string], desc?: string): LineaVerif[] =>
      (it ? [{ ...it, ...(tex ? { tex } : {}), ...(desc ? { desc } : {}) }] : []);
    const s2h = itemsVerCorte.filter((it) => it.norma === artConf && it.desc.startsWith("s ≤"));
    const resumenCorte: LineaVerif[] = est.viga_chata
      ? [...linea(itemsVerCorte[0], ["Viga chata: ", "\\phi V_c \\ge V_u"])]
      : [
          ...linea(fila("Zona de confinamiento"), ["Zona de confinamiento: ", "L_o \\ge 2h"]),
          ...(s2h.length ? [{
            desc: "En 2h: s ≤ s máx", tex: ["En 2h: ", "s \\le s_{máx}"] as [string, string], norma: artConf, unidad: "cm",
            lim: f1(Math.min(...s2h.map((it) => Number(it.lim)))), col: f1(sCm), ok: s2h.every((it) => it.ok),
          }] : []),
          ...linea(fila("Primer estribo")),
          ...linea(fila("Diámetro de estribo"), undefined, "Diámetro del estribo"),
          ...(algunaReqAs ? linea(fila("Con A's requerido"), ["Con acero en compresión: ", "s \\le \\min(16\\,d_b,\\ 48\\,d_e,\\ b)"]) : []),
          ...linea(fila(sinCap21 ? "Estribos: s" : "Fuera del confinamiento s"), [sinCap21 ? "Estribos: " : "Fuera de 2h: ", "s \\le s_{máx}"]),
          ...linea(fila("ϕVn ≥ Vu en el confinamiento"), ["En 2h: ", "\\phi V_n \\ge V_u"]),
          ...linea(fila("ϕVn ≥ Vu fuera") ?? fila("ϕVn ≥ Vu en todo"), [sinCap21 ? "En todo el tramo: " : "Fuera de 2h: ", "\\phi V_n \\ge V_u"]),
          ...linea(fila("Av ≥ Av mín"), ["Estribo mínimo: ", "s \\le s_{A_v\\,mín}"]),
          ...linea(fila("Vu diseño ≤ ϕVn máx"), ["", "V_u \\le \\phi V_{n,máx}"]),
        ];

    // Torsión: en las caras y en el centro del tramo; el excedente de flexión es lo colocado por encima de lo requerido
    const sobra = (j: number) => flex.cols[j].As - flex.cols[j].asReq;
    const tuAbs = curva?.Tu_max && curva.Tu_min ? curva.Tu_max.map((v, i) => Math.max(Math.abs(v), Math.abs(curva.Tu_min![i]))) : null;
    // Fuera del confinamiento, el máximo de ese subtramo: el mayor Tu entre Lo y Ln − Lo y el Vu donde termina Lo
    const lo = Math.min(desde, Ln / 2);
    const tuCaras = tuAbs ? Math.max(tuAbs[0], tuAbs[tuAbs.length - 1]) : 0;
    const tuFuera = tuAbs ? Math.max(...tuAbs.filter((_, i) => {
      const dx = (curva!.x_global[i] ?? 0) - (tr?.x_inicio ?? 0);
      return dx >= lo - 1e-6 && dx <= Ln - lo + 1e-6;
    }), 0) : 0;
    // Cartela: cada cara con su sección, su Tu y su Vu; se informa la más exigida
    const torsionCara = (lado: Lado) => {
      const q = corteDe(lado, 0), i = lado === "izq" ? 0 : tuAbs!.length - 1, Vs = Math.max(0, (vuCara[lado] - q.phiVc) / 0.85);
      return { b: q.b, h: q.h, Tu: tuAbs![i], ...disenoTorsion({
        fc: sec.fc, fy: sec.fy, b: q.b, h: q.h, recLibre: sec.rec_libre, dbEst, areaEst: areaBarra(nomEst), nRamas, d: q.d,
        Tu: tuAbs![i], TuCentro: tuAbs![i], Vu: vuCara[lado], Vs, VsCentro: Vs,
        excedentes: [lado === "izq" ? { sup: sobra(0), inf: sobra(2) } : { sup: sobra(1), inf: sobra(4) }],
        compatibilidad: torsionCompatibilidad(cfg, k), sEstribo: Math.max(sCm, sncCm), dbLong: dbLongMax,
      }) };
    };
    const caraT = tuAbs && variable ? LADOS.map(torsionCara).reduce((m, q) => (q.requiere !== m.requiere ? q.requiere : q.dc > m.dc) ? q : m) : null;
    const torsion = caraT ?? (tuAbs ? disenoTorsion({
      fc: sec.fc, fy: sec.fy, b, h, recLibre: sec.rec_libre, dbEst, areaEst: areaBarra(nomEst), nRamas, d: dCorte,
      Tu: tuCaras, TuCentro: tuFuera,
      Vu: vuDisMax, Vs: Math.max(vsReqDer, vsReqIzq), VsCentro: Math.max(0, (vuA(lo) - phiVc) / 0.85),
      excedentes: [{ sup: sobra(0), inf: sobra(2) }, { sup: flex.excSupCentro, inf: sobra(3) }, { sup: sobra(1), inf: sobra(4) }], compatibilidad: torsionCompatibilidad(cfg, k),
      sEstribo: ee ? Math.max(sCm, sncCm) : Math.max(est.So, est.Snc) * 100, dbLong: dbLongMax,
    }) : null);
    // Estribos editados de un tramo que se diseña por torsión: lo colocado frente a corte + torsión, Ph/8, 30 cm y el
    // estribo mínimo (motor: DisenoTorsion.evaluar_torsion)
    const zonaTorsion = !ee || est.viga_chata || !torsion?.requiere ? null
      : [{ s: sCarasCm, lim: torsion.sTorsion }, { s: hayFuera ? sFueraCm : 0, lim: torsion.sTorsionCentro }]
        .map((z) => ({ s: z.s, lim: Math.min(z.lim, torsion.sLimite, torsion.sMinimo) })).reduce((m, z) => (z.s / z.lim > m.s / m.lim ? z : m));
    if (zonaTorsion) {
      itemsVerCorte.push({ desc: "Torsión: s ≤ s máx", norma: "11.6", unidad: "cm", lim: f1(zonaTorsion.lim), col: f1(zonaTorsion.s),
        ok: zonaTorsion.s <= Math.max(zonaTorsion.lim, S_MIN_CM) + 1e-6 });
    }
    // Con barras o estribos editados, la resistencia máxima se rehace con ellos (otro Aoh, otro Vu): la del motor es del diseño
    if ((ee || hayEdicionBarras) && torsion?.requiere) {
      itemsVerCorte = itemsVerCorte.map((it) => (it.desc.startsWith("Torsión: resistencia máxima") ? { ...it, col: f2(torsion.dc), ok: torsion.dc <= 1 } : it));
    }
    // Torsión en el resumen de la memoria con los mismos valores de su párrafo (Tu de las caras y de fuera de Lo, umbral,
    // D/C y si se diseña, de la app); sin el torsor en el modelo, los del motor. La tabla de diseño y los avisos siguen
    // con las filas del motor (itemsVerCorte)
    const texTorsion: [string, string] = ["Torsión despreciable: ", "T_u \\le \\phi T_{umbral}"];
    const texBiela: [string, string] = ["Torsión, resistencia máxima: ", "D/C \\le 1"];
    const resumenTorsion: LineaVerif[] = !fila("Torsión despreciable") ? []
      : !torsion ? [...linea(fila("Torsión despreciable"), texTorsion), ...linea(fila("Torsión: resistencia máxima"), texBiela)]
        : [
            {
              desc: "Torsión despreciable: Tu ≤ ϕT umbral", tex: texTorsion, norma: "11.6.1", unidad: "tonf·m",
              lim: f2(torsion.umbral), col: f2(caraT?.Tu ?? Math.max(tuCaras, tuFuera)), ok: true, ...(torsion.requiere ? { estado: "Se diseña" } : {}),
            },
            ...(torsion.requiere ? [{
              desc: "Torsión: resistencia máxima de la sección (D/C ≤ 1)", tex: texBiela, norma: "11.6.3.1", unidad: "-",
              lim: "1.00", col: f2(torsion.dc), ok: torsion.dc <= 1,
            }] : []),
            ...linea(fila("Torsión: s ≤"), ["Torsión: ", "s \\le s_{máx}"]),
          ];

    return {
      k,
      b,
      h,
      torsion,
      /** Tu de análisis; en una cartela, el de la cara que se informa, con su sección. */
      tuTorsion: { caras: caraT?.Tu ?? tuCaras, fuera: caraT?.Tu ?? tuFuera, seccion: caraT ? { b: caraT.b, h: caraT.h } : null },
      flex,
      verFlex,
      filasCorteIzq,
      tsvCorteIzq,
      filasFuera,
      /** Columna de filasCorteIzq con el mayor Vu: 2, sismo der. → izq.; 3, sismo izq. → der. */
      gobierna: (variable ? ladoManda === "der" : vuCara.der >= vuCara.izq) ? 3 : 2,
      /** Cortante junto a cada cara. */
      corte: LADOS.map((lado) => ({ lado, vu: vuCara[lado], phiVn: phiVnCara(lado) })),
      conf: {
        /** Cartela: d (cm) del extremo que manda los estribos. */
        ...(variable ? { dCara: corteDe(ladoManda, 0).d } : {}),
        vigaChata: !!est.viga_chata, artConf, artFuera, s1MaxCm, s1Cm, dCorte, dbLongMin, multDbLong, dbEst, topeConfCm,
        sMaxConfCm, loReal, sCm, sncCm, tieneConf, sinConf, d4, usa24de: lim.usa24de, d4Min15: lim.d4Min15,
        /** Rama de s máx. fuera del confinamiento (las mismas condiciones de limFuera), para escribir su fórmula. */
        fueraCriterio: (chicoCentro ? "aci" : vsReqResto <= 1.1 * raizVs ? "d2" : "d4") as "aci" | "d2" | "d4",
      },
      /** Resumen de verificaciones de la memoria (flexión, corte y torsión), una línea por regla; los avisos de gancho al
       *  final, como en la matriz de todos los tramos. */
      resumen: [...verFlex.resumen.filter((l) => !l.aviso), ...resumenCorte, ...resumenTorsion, ...verFlex.resumen.filter((l) => l.aviso)],
      filasVerCorte: itemsVerCorte.map((it) => [it.desc, it.norma, it.unidad, it.lim, it.col, it.estado ?? <Estado ok={it.ok} />]),
      tsvVerCorte: itemsVerCorte.map((it) => [it.desc, it.norma, it.unidad, it.lim, it.col, it.estado ?? (it.ok ? "OK" : "NO")]),
    };
  });
}

type BloqueTramo = ReturnType<typeof calcularBloquesTramo>[number];

/**
 * Filas de la tabla de flexión (memoria y ventana «Diseño por flexión y corte»), en este orden (el As requerido tras el
 * As máx, Luis): sin lo que se repite (b y h van en los datos; d también si es el mismo en todas las secciones, conD =
 * false) ni lo que no decide (ρmáx·b·d es el As máx; ϕMn sin A's es el ϕMn; la sección «doble» y el aporte A's·f's/fy).
 * Lo de A's, solo si alguna sección lo requiere o si su ϕMn cuenta con A's. Devuelve sus índices en bl.flex.tsv / filas.
 */
export function indicesFlexion(bl: BloqueTramo, conD = true): number[] {
  const conA = bl.flex.cols.some((c) => c.doble.requiere_As || Math.abs(c.phiDiseno - c.doble.phiMn_sin_As) > 1e-6);
  const nombres = ["Mu", ...(conD ? ["d"] : []), "As del análisis", "As mín", "As máx", "As requerido", "As diseño (colocado)", "Corrida", "Bastón",
    ...(conA ? ["Requiere A's", "A's (compresión)", "d'", "c", "f's", "A's fluye"] : []), "ϕMn", "ϕMn ≥ Mu"];
  return nombres.flatMap((n) => bl.flex.tsv.flatMap((f, i) => (f[0] === n ? [i] : [])));
}

/** Fila de flexión con el nombre y la unidad de la memoria («As colocado», kgf/cm²). */
export function filaFlexion<T>(bl: BloqueTramo, i: number, fila: T[]): (T | string)[] {
  const [c, u] = bl.flex.tsv[i];
  return [c === "As diseño (colocado)" ? "As colocado" : c, u.replace("kg/cm²", "kgf/cm²"), ...fila.slice(2)];
}
