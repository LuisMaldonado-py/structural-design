// Curvas de los diagramas de cortante y torsión de un tramo de viga: las mismas para el visor (DetalladoView) y la
// memoria de cálculo (FigurasMemoria).
import type { PayloadDiseno } from "../types/beamDTO";
import { areaBarra, diamBarra } from "./aceros";
import { cortanteSismo25ConSigno } from "./bloquesTramo";
import { seccionesDePayload, separacionEstribo, type Recalculo } from "./capacidad";
import { esCartela, seccionEn } from "./perfilViga";
import { propiedadesTorsion } from "./torsion";

type Curva = Recalculo["curvas"][number];
/** Segmento recto de una curva: x0, |V0|, x1, |V1|. */
export type Segmento = [number, number, number, number];

/** Tramo diseñado solo por gravedad: sin cortante por capacidad ni sismo × 2.5. */
export const tramoPorGravedad = (p: PayloadDiseno, k: number): boolean =>
  p.viga.config.sistema_estructural === "no_sismica" || !!p.tramos_render[k]?.gravedad;
/** Muros y albañilería (E.060 21.4.3): el cortante de diseño es el menor entre el de capacidad y el del sismo × 2.5. */
export const cortanteComoMuros = (p: PayloadDiseno): boolean => ["muros", "albanileria"].includes(p.viga.config.sistema_estructural);

/** Curvas de cortante por capacidad lineal a lo largo del tramo (sismo → y sismo ←). */
export function cortanteCapacidadTramo(p: PayloadDiseno, rec: Recalculo, k: number, u: number) {
  const c = p.curvas_analiticas[k];
  const detT = p.detallado?.tramos?.[k];
  const cap = detT?.capacidades;
  const Ln = Math.max(0.1, (c.x_global[c.x_global.length - 1] ?? 1) - (c.x_global[0] ?? 0));
  const mn = (v: number) => Math.abs(v ?? 0) / 0.9;
  // Con los datos del motor (V1, V2 con Mpr y la gravedad amplificada de cada cara) la recta es la misma con la que se
  // diseñaron los estribos: la gravedad baja de cada cara a cero en el centro. Diseños antiguos: aproximación con Mn
  const est = detT?.estribos as { V1_cap?: number; V2_cap?: number; Vg_izq?: number; Vg_der?: number } | undefined;
  const exacto = est?.V1_cap !== undefined && est.V2_cap !== undefined && est.Vg_izq !== undefined && est.Vg_der !== undefined;
  const vCapID = exacto ? est!.V2_cap! : cap ? (mn(cap.izq.phiMn_inf) + mn(cap.der.phiMn_sup)) / Ln : c.Ve_der * 0.5;
  const vCapDI = exacto ? est!.V1_cap! : cap ? (mn(cap.izq.phiMn_sup) + mn(cap.der.phiMn_inf)) / Ln : c.Ve_izq * 0.5;
  const vgIzq = exacto ? est!.Vg_izq! : Math.max(0, c.Ve_izq - vCapDI);
  const vgDer = exacto ? est!.Vg_der! : Math.max(0, c.Ve_der - vCapID);
  const vgU = exacto ? -vgIzq * Math.max(0, 1 - 2 * u) + vgDer * Math.max(0, 2 * u - 1) : -vgIzq * (1 - u) + vgDer * u;
  // Con barras editadas la capacidad cambia: la gravedad sigue igual y (Mi + Md)/Ln sale de las caras recalculadas
  const r = rec.curvas[k], n = r.x_global.length - 1;
  // En pórticos el cambio pasa de Mn a Mpr con un factor 1.25, que basta para seguir la edición en el diagrama
  const fp = p.viga.config.sistema_estructural === "porticos" ? 1.25 : 1;
  const vCapIDr = rec.editado ? vCapID + (fp * (mn(r.phiMn_inf[0]) + mn(r.phiMn_sup[n])) - fp * (cap ? mn(cap.izq.phiMn_inf) + mn(cap.der.phiMn_sup) : 0)) / Ln : vCapID;
  const vCapDIr = rec.editado ? vCapDI + (fp * (mn(r.phiMn_sup[0]) + mn(r.phiMn_inf[n])) - fp * (cap ? mn(cap.izq.phiMn_sup) + mn(cap.der.phiMn_inf) : 0)) / Ln : vCapDI;
  const vSismoDer = vgU + vCapIDr;   // sismo → (positivo hacia extremo derecho)
  const vSismoIzq = vgU - vCapDIr;   // sismo ← (negativo hacia extremo izquierdo)
  return { vSismoDer, vSismoIzq, vgU, vCapAbs: Math.max(Math.abs(vSismoDer), Math.abs(vSismoIzq)) };
}

/** Parte de la recta (x0,v0)–(x1,v1) con el signo pedido, en valor absoluto. */
function tramoConSigno(x0: number, v0: number, x1: number, v1: number, signo: 1 | -1): Segmento | null {
  const a = signo * v0, b = signo * v1;
  if (a <= 0 && b <= 0) return null;
  if (a >= 0 && b >= 0) return [x0, a, x1, b];
  const xc = x0 + ((x1 - x0) * a) / (a - b);
  return a > 0 ? [x0, a, xc, 0] : [xc, 0, x1, b];
}

/**
 * Cortante sísmico de diseño de cada sentido, por tramos rectos (la gravedad cambia de pendiente en el centro); solo su
 * parte con signo. Pórticos (E.060 21.5.4): Ve por capacidad (Mpr). Muros y albañilería (21.4.3): el menor entre Ve por
 * capacidad (Mn) y el de las combinaciones con 2.5·sismo, punto a punto. `der`: sismo →, positivo; `izq`: sismo ←, negativo.
 */
export function cortanteSismicoTramo(p: PayloadDiseno, rec: Recalculo, c: Curva): { der: Segmento[]; izq: Segmento[] } {
  const k = c.tramo_idx;
  if (tramoPorGravedad(p, k)) return { der: [], izq: [] };
  const x0 = c.x_global[0], x1 = c.x_global[c.x_global.length - 1], tr = p.tramos_render[k], comoMuros = cortanteComoMuros(p);
  const us = [...Array.from({ length: 20 }, (_, i) => i / 20), 0.5, 1].sort((a, b) => a - b);
  const caps = us.map((u) => {
    const q = cortanteCapacidadTramo(p, rec, k, u);
    const s25 = comoMuros && tr ? cortanteSismo25ConSigno(tr, x0 + u * (x1 - x0) - tr.x_inicio) : null;
    if (!s25) return q;
    return {
      ...q,
      vSismoDer: Math.min(Math.max(q.vSismoDer, 0), Math.max(s25.pos, 0)),
      vSismoIzq: -Math.min(Math.max(-q.vSismoIzq, 0), Math.max(-s25.neg, 0)),
    };
  });
  const segs = (clave: "vSismoDer" | "vSismoIzq", signo: 1 | -1) => us.slice(0, -1).flatMap((u, i) => {
    const s = tramoConSigno(x0 + u * (x1 - x0), caps[i][clave], x0 + us[i + 1] * (x1 - x0), caps[i + 1][clave], signo);
    return s ? [s] : [];
  });
  return { der: segs("vSismoDer", 1), izq: segs("vSismoIzq", -1) };
}

/** Separación de estribos (cm) en el punto `i` de una curva (abscisa `x` del dibujo): en lo editado, la que se colocó. */
export const separacionCurva = (c: { s_estribos?: number[] }, i: number, er: Recalculo["estribos"][number], x: number, tr: { x_inicio: number; x_fin: number }): number =>
  c.s_estribos?.[i] ?? separacionEstribo(er, Math.min(x - tr.x_inicio, tr.x_fin - x)) * 100;

/** Torsión de un tramo (E.060 11.6): |Tu|, ϕTn de los estribos cerrados colocados, el umbral y ϕTcr en cada punto. null si el modelo no
 *  trae el torsor. */
export function torsionTramo(p: PayloadDiseno, rec: Recalculo, c: Curva): { xs: number[]; tu: number[]; tn: number[]; umbral: number[]; tcr: number[] } | null {
  if (!c.Tu_max || !c.Tu_min) return null;
  const s = seccionesDePayload(p)[c.tramo_idx], er = rec.estribos[c.tramo_idx], tr = p.tramos_render[c.tramo_idx];
  const props = (x: number) => { const q = seccionEn(s, tr, x); return propiedadesTorsion(q.fc, q.fy, q.b, q.h, q.rec_libre, er ? diamBarra(er.diametro) || q.db_estribo : q.db_estribo); };
  // Cartela: cada punto con su sección
  const fijo = props(tr?.x_inicio ?? 0), prs = c.x_global.map((x) => (esCartela(tr) ? props(x) : fijo));
  return {
    xs: c.x_global, umbral: prs.map((q) => q.umbral), tcr: prs.map((q) => q.phiTcr),
    tu: c.Tu_max.map((v, i) => Math.max(Math.abs(v), Math.abs(c.Tu_min![i] ?? 0))),
    tn: c.x_global.map((x, i) => (er && tr ? prs[i].phiTn(areaBarra(er.diametro), Math.max(2, separacionCurva(c, i, er, x, tr))) : 0)),
  };
}
