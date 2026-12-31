// Dibujo de las secciones transversales: las barras se trazan más gruesas que a escala para que se vean, así que se
// acomodan dentro del estribo, sin cruzar su línea y sin pisarse. Solo cambia el dibujo; los cálculos no usan esto.

export interface BarraDibujo<T> {
  v: T;
  cx: number;
  cy: number;
  r: number;
}

/**
 * Barras dentro del rectángulo del estribo [x0, x1] × [y0, y1] (px) y radio de sus esquinas, concéntricas a las barras.
 * `holgura` es la distancia entre el borde de la barra y la línea del estribo, incluidos sus grosores.
 */
export function acomodarBarras<T>(
  barras: { v: T; cx: number; cy: number; r: number }[], x0: number, x1: number, y0: number, y1: number, holgura: number,
): { circulos: BarraDibujo<T>[]; radioEstribo: number } {
  const circulos = barras.map((c) => ({ ...c }));
  const adentro = (c: BarraDibujo<T>) => {
    c.cx = Math.max(x0 + c.r + holgura, Math.min(c.cx, x1 - c.r - holgura));
    c.cy = Math.max(y0 + c.r + holgura, Math.min(c.cy, y1 - c.r - holgura));
  };
  circulos.forEach(adentro);
  for (let vuelta = 0; vuelta < 6; vuelta++) {
    circulos.forEach((a, i) => circulos.slice(i + 1).forEach((b) => {
      const dx = b.cx - a.cx, dy = b.cy - a.cy, dist = Math.hypot(dx, dy), falta = a.r + b.r + holgura * 0.4 - dist;
      if (falta <= 0) return;
      const ux = dist > 1e-6 ? dx / dist : 1, uy = dist > 1e-6 ? dy / dist : 0;
      a.cx -= (ux * falta) / 2; a.cy -= (uy * falta) / 2;
      b.cx += (ux * falta) / 2; b.cy += (uy * falta) / 2;
      adentro(a); adentro(b);
    }));
  }
  return { circulos, radioEstribo: Math.max(0, ...circulos.map((c) => c.r)) + holgura };
}

/** Gancho a 135° del estribo en la sección (m): largo de cada extremo y separación entre los dos (gancho_estribo del motor). */
export const LARGO_GANCHO = 0.10, SEP_GANCHO = 0.016;

/**
 * Los dos extremos del gancho a 135°: líneas paralelas a 45° que nacen en la esquina redondeada superior izquierda del
 * estribo (x0, ySup; radio r) y entran al núcleo. `haciaAbajo`: 1 en px (y crece hacia abajo), −1 en m. Las mismas en el
 * visor, la memoria y el plano (motor/cad/autocad_continuo_engine.py, gancho_estribo).
 */
export function ganchoEstribo(x0: number, ySup: number, r: number, haciaAbajo: 1 | -1, largo = LARGO_GANCHO, sep = SEP_GANCHO): [[number, number], [number, number]][] {
  const c = Math.SQRT1_2, m = Math.min(sep / 2, r), ini = r - Math.sqrt(r * r - m * m) * c;   // sobre el arco de la esquina
  return ([-1, 1] as const).map((q) => {
    const dx = ini + q * m * c, dy = ini - q * m * c;
    return [[x0 + dx, ySup + haciaAbajo * dy], [x0 + dx + largo * c, ySup + haciaAbajo * (dy + largo * c)]];
  });
}
