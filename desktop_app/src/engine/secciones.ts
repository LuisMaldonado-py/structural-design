// Disposición de varillas en las secciones transversales con las barras editadas
// (port de ExportadorJSONVigaContinua._barras_en_seccion).

import { esCartela } from "./perfilViga";
import type { BarraDespiece, EstriboRender, PayloadDiseno, SeccionTransversal, Varilla } from "../types/beamDTO";
import { diamBarra } from "./aceros";
import { seccionesDePayload } from "./capacidad";

const SEPARACION_CAPAS = 2.5;

export function seccionesEditadas(
  p: PayloadDiseno,
  barras: BarraDespiece[],
  estribos?: EstriboRender[],
): SeccionTransversal[] {
  const secs = seccionesDePayload(p);
  const dbCorr = { sup: diamBarra(p.resumen_diseno.corridas.sup.diametro), inf: diamBarra(p.resumen_diseno.corridas.inf.diametro) };
  return p.secciones_transversales.map((s) => {
    const est = estribos?.[s.tramo_idx];
    const dbEst = est ? (diamBarra(est.diametro) || secs[s.tramo_idx].db_estribo) : secs[s.tramo_idx].db_estribo;
    const sec = { ...secs[s.tramo_idx], db_estribo: dbEst };
    const recLat = (sec.rec_libre + sec.db_estribo) / 100;
    // Piel: la del tramo (editada o del diseño) repartida en la altura, contra las ramas del estribo; sin estribos, la del motor
    const piel = est ? est.piel ?? null : undefined;
    const varillas: Varilla[] = piel === undefined ? s.varillas.filter((v) => v.cara === "lateral") : [];
    if (piel && piel.n > 0) {
      const db = diamBarra(piel.diametro) / 100, x0 = recLat + db / 2, x1 = s.b - recLat - db / 2;
      // Cartela: las líneas de piel van a una altura fija bajo la cara superior; quedan las que caben en este corte
      const tr = p.tramos_render[s.tramo_idx], H = esCartela(tr) ? tr.h_cm / 100 : s.h;
      Array.from({ length: piel.n }, (_, k) => (H * (k + 1)) / (piel.n + 1) - (H - s.h)).filter((y) => H === s.h || y > 0.08).forEach((y) => [x0, x1].forEach((x) =>
        varillas.push({ x, y, r: db / 2, diametro: piel.diametro, id_barra: `PIEL_TRAMO_${s.tramo_idx + 1}`, tipo: "PIEL", capa: 0, cara: "lateral" })));
    }
    (["sup", "inf"] as const).forEach((cara) => {
      const presentes = barras.filter((b) => b.cara === cara && b.x_inicio - 1e-9 <= s.x_global && s.x_global <= b.x_fin + 1e-9);
      [1, 2, 3].forEach((capa) => {
        const paquetes = presentes.filter((b) => b.capa === capa)
          .sort((a, b) => Number(!a.tipo.startsWith("CORRIDA")) - Number(!b.tipo.startsWith("CORRIDA")));
        const lista = paquetes.flatMap((b) => Array.from({ length: b.cantidad }, () => b));
        const n = lista.length;
        if (!n) return;
        const dbMax = Math.max(...lista.map((b) => diamBarra(b.diametro))) / 100;
        const xa = recLat + dbMax / 2, xb = s.b - recLat - dbMax / 2;
        const xs = n === 1 ? [(xa + xb) / 2] : lista.map((_, k) => xa + ((xb - xa) * k) / (n - 1));
        const nCorr = lista.filter((b) => b.tipo.startsWith("CORRIDA")).length;
        const idxCorr = nCorr ? Array.from(new Set(Array.from({ length: nCorr }, (_, k) => Math.round(nCorr === 1 ? 0 : (k * (n - 1)) / (nCorr - 1))))) : [];
        const asignacion = [...idxCorr, ...xs.map((_, i) => i).filter((i) => !idxCorr.includes(i))];
        lista.forEach((b, k) => {
          const db = diamBarra(b.diametro);
          const rec = capa <= 1 ? (sec.rec_libre + sec.db_estribo + db / 2) / 100
            : (sec.rec_libre + sec.db_estribo + dbCorr[cara] + (capa - 1) * SEPARACION_CAPAS + (capa - 2) * db + db / 2) / 100;
          varillas.push({ x: xs[asignacion[k]], y: cara === "sup" ? s.h - rec : rec, r: db / 200, diametro: b.diametro,
            id_barra: b.id_barra, tipo: b.tipo, capa, cara });
        });
      });
    });
    const texto = (cara: string) => {
      const m = new Map<string, number>();
      varillas.filter((v) => v.cara === cara).forEach((v) => m.set(v.diametro, (m.get(v.diametro) ?? 0) + 1));
      return [...m.entries()].sort((a, b) => diamBarra(b[0]) - diamBarra(a[0])).map(([d, k]) => `${k}Ø${d}`).join(" + ");
    };
    return {
      ...s,
      varillas,
      texto_superior: texto("sup"),
      texto_inferior: texto("inf"),
      texto_estribo: est ? `${est.n_ramas > 2 ? `${est.n_ramas} ramas ` : ""}Ø${est.diametro}` : s.texto_estribo,
      // «1Ø3/8" c/cara», como el rótulo de piel del alzado (lib/pielViga.ts)
      texto_piel: piel === undefined ? s.texto_piel : piel && piel.n > 0 ? `${piel.n}Ø${piel.diametro} c/cara` : "No requerido",
    };
  });
}
