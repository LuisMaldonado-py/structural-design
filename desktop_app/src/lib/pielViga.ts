// Acero de piel de las vigas en elevación (torsión, E.060 11.6.6.2, o armadura superficial, 9.9.6): por tramo, barras repartidas en la
// altura entre el estribo superior e inferior, de cara a cara y un poco dentro de los apoyos, con su rótulo
// «1Ø3/8" c/cara». Lo dibujan la vista de la app (DetalladoView), el pórtico (planoVigaElevacion) y el motor en AutoCAD
// (autocad_continuo_engine), con el mismo dato.
import { esCartela, subidaTramo } from "../engine/perfilViga";
import type { ApoyoRender, BarraDespiece, EstriboRender, TramoRender } from "../types/beamDTO";

/** m que la piel entra a cada apoyo (sin pasar de su mitad). */
const ENTRA_APOYO = 0.15;
/** m de aire entre la punta de la piel y la pata de un gancho dentro del apoyo: la piel no la cruza. */
const AIRE_PATA = 0.03;

export interface PielRender {
  tramo_idx: number;
  x_inicio: number;
  x_fin: number;
  /** Alturas de cada línea de piel (m, desde el fondo del dibujo). */
  ys: number[];
  /** Extremos de cada línea: los de arriba o, en una cartela, hasta donde el fondo la alcanza. */
  rangos: [number, number][];
  /** «1Ø3/8" c/cara». */
  texto: string;
}

/** `barras`: las patas de sus ganchos dentro de un apoyo acortan lo que la piel entra en él (no la cruzan). */
export function pielEnTramos(apoyos: ApoyoRender[], tramos: (Pick<TramoRender, "x_inicio" | "x_fin"> & Partial<TramoRender>)[], estribos: EstriboRender[],
                             barras: Pick<BarraDespiece, "x_inicio" | "x_fin" | "gancho_inicio" | "gancho_fin">[] = []): PielRender[] {
  const patas = barras.flatMap((b) => [...(b.gancho_inicio > 0 ? [b.x_inicio] : []), ...(b.gancho_fin > 0 ? [b.x_fin] : [])]);
  return estribos.flatMap((e) => {
    const p = e.piel, t = tramos[e.tramo_idx];
    if (!p || p.n <= 0 || !t) return [];
    const ai = apoyos[e.tramo_idx], ad = apoyos[e.tramo_idx + 1];
    // Entra desde la cara del apoyo que da al tramo: ENTRA_APOYO, sin pasar su mitad ni llegar a una pata de gancho
    const entra = (a: ApoyoRender | undefined, cara: number) => {
      if (!a) return 0;
      const dentro = patas.filter((x) => x >= a.x_inicio - 1e-6 && x <= a.x_fin + 1e-6).map((x) => Math.abs(x - cara) - AIRE_PATA);
      return Math.max(0, Math.min(ENTRA_APOYO, (a.x_fin - a.x_inicio) / 2, ...dentro));
    };
    const ys = Array.from({ length: p.n }, (_, k) => e.y_inferior + ((e.y_superior - e.y_inferior) * (k + 1)) / (p.n + 1));
    const x0 = t.x_inicio - entra(ai, t.x_inicio), x1 = t.x_fin + entra(ad, t.x_fin);
    // Cartela: cada línea termina donde el fondo inclinado la alcanza (con el sitio de la barra inferior)
    const rangos = ys.map((y): [number, number] => {
      if (!esCartela(t)) return [x0, x1];
      const xs = Array.from({ length: 101 }, (_, i) => t.x_inicio + ((t.x_fin - t.x_inicio) * i) / 100)
        .filter((x) => e.y_inferior + subidaTramo(t as TramoRender, x) + 0.05 <= y);
      if (!xs.length) return [x0, x0];
      const [a, b] = [xs[0], xs[xs.length - 1]];
      return [a <= t.x_inicio + 1e-6 ? x0 : a, b >= t.x_fin - 1e-6 ? x1 : b];
    });
    const quedan = ys.map((_, i) => i).filter((i) => rangos[i][1] - rangos[i][0] > 0.05);
    if (!quedan.length) return [];
    return [{ tramo_idx: e.tramo_idx, x_inicio: x0, x_fin: x1, ys: quedan.map((i) => ys[i]), rangos: quedan.map((i) => rangos[i]), texto: `${p.n}Ø${p.diametro} c/cara` }];
  });
}
