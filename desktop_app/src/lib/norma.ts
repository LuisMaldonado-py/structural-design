// Límites de cuantía E.060 usados en tablas y memoria (iguales a motor/core/flexion.py).
import { beta1 } from "../engine/capacidad";
import type { SistemaEstructural } from "../types/beamDTO";

export const rhoBalanceada = (fc: number, fy: number): number => 0.85 * beta1(fc) * (fc / fy) * (6000 / (6000 + fy));

export function rhoMax(fc: number, fy: number, sistema: SistemaEstructural): number {
  // E.060 10.3.4 en todo elemento en flexión; en pórticos, además ≤ 0.025 (21.5.2.1)
  const r = 0.75 * rhoBalanceada(fc, fy);
  return sistema === "porticos" ? Math.min(0.025, r) : r;
}

/** Momento de agrietamiento (tonf-m) con fr = 2√f'c (E.060 9.6.2.3). */
export const mcr = (fc: number, b: number, h: number): number => (2 * Math.sqrt(fc) * b * h * h) / 6 / 1e5;

/**
 * As mínimo (cm²), como DisenoFlexion.As_min. ACI 318: máx(0.7√f'c/fy, 14/fy)·b·d.
 * E.060 sísmica (21.4.4.1 y 21.5.2.1): máx(0.7√f'c/fy·b·d, As que da ϕMn = 1.2·Mcr).
 */
export function asMin(fc: number, fy: number, b: number, h: number, d: number, aci: boolean): number {
  const base = ((0.7 * Math.sqrt(fc)) / fy) * b * d;
  if (aci) return Math.max(base, (14 / fy) * b * d);
  const porMcr = asRequerido(1.2 * mcr(fc, b, h), b, d, fc, fy);
  return Math.max(base, Number.isFinite(porMcr) ? porMcr : 0);
}

/**
 * Regla 4/3 del acero mínimo (E.060 10.5.3), igual que DetalladorContinuo._permite_4_3: siempre en vigas sin
 * responsabilidad sísmica; en las sísmicas (la E.060-2009 la excluye en 21.4.4.1 y 21.5.2.1) según la opción del
 * proyecto «Regla 4/3 en vigas sísmicas», activada por defecto.
 */
export const permite43 = (sistema: SistemaEstructural, regla43 = true): boolean => sistema === "no_sismica" || regla43;

/** Mínimo que se exige a la sección: con la regla 4/3, el menor entre As mín y 4/3·As del análisis; sin ella, siempre As mín. */
export const asMinExigido = (asCalc: number, min: number, con43: boolean): number => (con43 ? Math.min(min, (4 / 3) * asCalc) : min);

export interface SeparacionCorte {
  /** cm; null si Vs > 2.1√f'c·b·d y la sección no se puede diseñar. */
  s: number | null;
  /** Vs (tonf) que aporta esa separación. */
  Vs: number;
  /** Límite que gobierna, para la memoria. */
  criterio: string;
}

/** Separación de estribos por resistencia al corte, según Vu y Vs (E.060 11.5 y, para Vu ≤ ϕVc/2, ACI 318). */
export function separacionPorCorte(o: { Vu: number; phiVc: number; Av: number; fy: number; fc: number; b: number; d: number; de: number; dbLong: number; aci: boolean }): SeparacionCorte {
  const { Vu, phiVc, Av, fy, fc, b, d, de, dbLong, aci } = o;
  const conS = (s: number, criterio: string): SeparacionCorte => ({ s, Vs: (Av * fy * d) / (s * 1000), criterio });
  if (Vu <= phiVc / 2 && aci) return conS(Math.min(16 * dbLong, 48 * de, b), "Vu ≤ ϕVc/2: mín(16db, 48de, b)");
  if (Vu <= phiVc) {
    const sMin = Math.min((Av * fy) / (3.5 * b), (Av * fy) / (0.2 * Math.sqrt(fc) * b));
    return Vu > phiVc / 2 ? conS(Math.min(sMin, d / 2, 60), "ϕVc/2 < Vu ≤ ϕVc: mín(Av·fy/3.5b, Av·fy/(0.2√f'c·b), d/2, 60)") : conS(Math.min(d / 2, 60), "Vu ≤ ϕVc/2: mín(d/2, 60)");
  }
  const Vs = (Vu - phiVc) / 0.85;
  const raiz = (Math.sqrt(fc) * b * d) / 1000;
  if (Vs > 2.1 * raiz) return { s: null, Vs, criterio: "Vs > 2.1√f'c·b·d: no se puede diseñar" };
  const sVs = (Av * fy * d) / (Vs * 1000);
  return Vs <= 1.1 * raiz ? conS(Math.min(sVs, d / 2, 60), "Vs ≤ 1.1√f'c·b·d: mín(Av·fy·d/Vs, d/2, 60)") : conS(Math.min(sVs, d / 4, 30), "1.1√f'c·b·d < Vs ≤ 2.1√f'c·b·d: mín(Av·fy·d/Vs, d/4, 30)");
}

/** Límites de la separación de estribos en la zona de confinamiento de vigas, según la versión de la E.060. */
export function limitesConfinamiento(sistema: SistemaEstructural, norma: "2009" | "2019" = "2009"): { multDb: number; topeCm: number; usa24de: boolean; d4Min15: boolean } {
  if (sistema === "porticos") return norma === "2019" ? { multDb: 6, topeCm: 15, usa24de: false, d4Min15: false } : { multDb: 8, topeCm: 30, usa24de: true, d4Min15: false };
  return norma === "2019" ? { multDb: 8, topeCm: 30, usa24de: true, d4Min15: false } : { multDb: 10, topeCm: 30, usa24de: true, d4Min15: true };
}

/** As requerido para Mu (tonf-m), sección simplemente reforzada (cm²). NaN si la sección no alcanza. */
export function asRequerido(Mu: number, b: number, d: number, fc: number, fy: number): number {
  const M = Math.abs(Mu) * 1e5;
  if (M < 1) return 0;
  const t = d * d - (2 * M) / (0.9 * 0.85 * fc * b);
  if (t < 0) return NaN;
  return (2 * M) / (0.9 * fy * (d + Math.sqrt(t)));
}
