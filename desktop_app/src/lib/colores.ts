// Paletas de los elementos del modelo (Ver > Colores). Opción 1: la de la app, solo en tema oscuro; opción 2: beige y
// azul grisáceo; opción 3: como ETABS (barras azules, muros rojos y losas grises);
// opción 4 (por defecto): planta con la opción 2 y 3D como ETABS. El usuario puede cambiar cada color a mano.

export type ElementoColor = "vigas" | "columnas" | "muroAlb" | "muroConc" | "losas";
export type NumeroPaleta = 1 | 2 | 3 | 4;
export const PALETA_INICIAL: NumeroPaleta = 4;

export const NOMBRES_PALETA: Record<NumeroPaleta, string> = {
  4: "Planta opción 2 · 3D ETABS (por defecto)", 1: "Opción 1", 2: "Opción 2", 3: "ETABS",
};
/** Paletas que se ofrecen: la opción 1 solo con el tema oscuro. */
export const paletasDisponibles = (tema: TemaColor): NumeroPaleta[] => (tema === "oscuro" ? [4, 1, 2, 3] : [4, 2, 3]);
/** La opción 1 ya no existe en tema claro: pasa a la paleta por defecto. */
export const paletaVigente = (p: NumeroPaleta, tema: TemaColor): NumeroPaleta => (p === 1 && tema === "claro" ? PALETA_INICIAL : p);
export type TablaColores = Record<ElementoColor, string>;
type TemaColor = "claro" | "oscuro";

export const NOMBRES_ELEMENTO: [ElementoColor, string][] = [
  ["vigas", "Vigas"], ["columnas", "Columnas"], ["muroAlb", "Muros de albañilería"], ["muroConc", "Muros de concreto"], ["losas", "Losas"],
];

const PLANO: Record<Exclude<NumeroPaleta, 4>, Record<TemaColor, TablaColores>> = {
  1: {
    claro: { vigas: "#e3e6ea", columnas: "#a8b3c3", muroAlb: "#ff932e", muroConc: "#8e99a6", losas: "#e9eaed" },
    oscuro: { vigas: "#3a3f47", columnas: "#56627a", muroAlb: "#e07f25", muroConc: "#647080", losas: "#252b33" },
  },
  2: {
    claro: { vigas: "#e0dcc8", columnas: "#a8b0c0", muroAlb: "#ff932e", muroConc: "#a9c4de", losas: "#ececec" },
    oscuro: { vigas: "#6f6a58", columnas: "#5f6a80", muroAlb: "#e07f25", muroConc: "#4f7ea8", losas: "#2d3138" },
  },
  // ETABS en planta: barras y columnas azules, muros rojos y losas gris claro
  3: {
    claro: { vigas: "#5a6fd0", columnas: "#3f53b8", muroAlb: "#fbe1e0", muroConc: "#fbe1e0", losas: "#dadada" },
    oscuro: { vigas: "#6f82e0", columnas: "#5568cf", muroAlb: "#4a2224", muroConc: "#4a2224", losas: "#3a3d42" },
  },
};

const TRES_D: Record<Exclude<NumeroPaleta, 4>, Record<TemaColor, TablaColores>> = {
  1: {
    claro: { vigas: "#c9cdd3", columnas: "#9aa4b2", muroAlb: "#ff932e", muroConc: "#8e99a6", losas: "#d8dce3" },
    oscuro: { vigas: "#7c8491", columnas: "#647082", muroAlb: "#e07f25", muroConc: "#647080", losas: "#4b5563" },
  },
  2: {
    claro: { vigas: "#b4ac98", columnas: "#98a0b0", muroAlb: "#ff932e", muroConc: "#a9c4de", losas: "#dce0e8" },
    oscuro: { vigas: "#8d8672", columnas: "#6f7a90", muroAlb: "#e07f25", muroConc: "#4f7ea8", losas: "#4b5563" },
  },
  // ETABS en 3D: barras azul ETABS, muros rojo (oscuro sin transparencia, translúcido con ella) y losas grises
  3: {
    claro: { vigas: "#7086ea", columnas: "#6a80e6", muroAlb: "#b3141b", muroConc: "#b3141b", losas: "#a6a6a6" },
    oscuro: { vigas: "#6476d6", columnas: "#5a6ccc", muroAlb: "#c8262c", muroConc: "#c8262c", losas: "#8a8d93" },
  },
};

/** Paleta de planta y de 3D de cada opción: la 4 combina la planta de la opción 2 con el 3D de ETABS. */
const enPlanta = (p: NumeroPaleta, tema: TemaColor) => paletaVigente(p, tema) === 4 ? 2 : (paletaVigente(p, tema) as Exclude<NumeroPaleta, 4>);
const en3D = (p: NumeroPaleta, tema: TemaColor) => paletaVigente(p, tema) === 4 ? 3 : (paletaVigente(p, tema) as Exclude<NumeroPaleta, 4>);
/** Estilo ETABS en el 3D (aristas oscuras, bordes blancos de losa, muros rojos). */
export const estilo3DEtabs = (p: NumeroPaleta, tema: TemaColor): boolean => en3D(p, tema) === 3;

export const coloresPlano = (p: NumeroPaleta, personal: Partial<TablaColores>, tema: TemaColor): TablaColores => ({ ...PLANO[enPlanta(p, tema)][tema], ...personal });
export const colores3D = (p: NumeroPaleta, personal: Partial<TablaColores>, tema: TemaColor): TablaColores => ({ ...TRES_D[en3D(p, tema)][tema], ...personal });
export const hexANumero = (hex: string): number => parseInt(hex.slice(1), 16);
/** Albañilería en 3D: siempre el naranja de la opción 2 (con la paleta ETABS saldría roja como el concreto), salvo que se
 *  haya elegido a mano. */
export const muroAlb3D = (personal: Partial<TablaColores>, tema: TemaColor): string => personal.muroAlb ?? TRES_D[2][tema].muroAlb;

/** Vista «Realista» del 3D (como el estilo de Revit), la misma en los dos temas: concreto gris, zapatas y
 *  cimientos más oscuros, arcilla de varios tonos de cocción con mortero claro, y acero gris metálico. `corte`: la cara
 *  cortada por la caja de sección. */
export const REALISTA_3D = {
  concreto: "#c9c8c4", losa: "#cfcecb", sobrecimiento: "#bab8b3", cimiento: "#aaa7a1", mortero: "#c4bbab", acero: "#9aa0a8", borde: "#26282b",
  arcilla: ["#c97a52", "#bf6d47", "#d18a61", "#b2613f", "#c57b58", "#a65a3c"],
  corte: { concreto: "#8f8c86", ladrillo: "#a8553a" },
} as const;

/** Mezcla un color con otro: t = 0 deja el original, t = 1 el destino. */
function mezclar(hex: string, destino: number, t: number): string {
  const n = hexANumero(hex);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (destino - v) * t));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Borde a juego: más oscuro en tema claro, más claro en tema oscuro. */
export const colorBorde = (hex: string, tema: TemaColor, t = 0.38): string => mezclar(hex, tema === "claro" ? 0 : 255, t);

/** Publica la paleta como variables CSS: planta, elevación y detallado las leen directamente. */
export function aplicarVariablesColor(p: NumeroPaleta, personal: Partial<TablaColores>, tema: TemaColor): void {
  const c = coloresPlano(p, personal, tema);
  const raiz = document.documentElement.style;
  const par = (nombre: string, hex: string, t = 0.38, trazo?: string) => {
    raiz.setProperty(nombre, hex);
    raiz.setProperty(`${nombre}-stroke`, trazo ?? colorBorde(hex, tema, t));
  };
  raiz.setProperty("--sb-beam-fill", c.vigas);
  raiz.setProperty("--sb-beam-stroke", colorBorde(c.vigas, tema));
  raiz.setProperty("--sb-col-fill", c.columnas);
  raiz.setProperty("--sb-col-stroke", colorBorde(c.columnas, tema));
  // ETABS dibuja los muros en planta con el contorno rojo y el interior casi blanco
  const rojoEtabs = tema === "claro" ? "#d2312f" : "#e04a46";
  const plantaEtabs = enPlanta(p, tema) === 3;
  par("--sb-wall-alb", c.muroAlb, 0.38, plantaEtabs && !personal.muroAlb ? rojoEtabs : undefined);
  par("--sb-wall-conc", c.muroConc, 0.38, plantaEtabs && !personal.muroConc ? rojoEtabs : undefined);
  par("--sb-slab", c.losas, 0.13);
}

/** Escala de contornos de ETABS, SAFE y SAP2000 (medida en sus capturas): 15 bandas, de magenta (mínimo) a azul (máximo). */
export const ESCALA_CONTORNO = ["#c800c8", "#e40064", "#ff0000", "#ff4000", "#ff8000", "#ffaa00", "#ffd400", "#ffff00", "#80ff00", "#00ff00",
  "#00ff80", "#00ffff", "#00aaff", "#0055ff", "#0000ff"];

/** Escala de D/C por tramos, como el resumen de diseño de ETABS (0.5–0.7 en azul franco: no se confunde con el gris). */
export const ESCALA_DC: { hasta: number; color: string }[] = [
  { hasta: 0.5, color: "#9aa9bb" }, { hasta: 0.7, color: "#3f7fd6" }, { hasta: 0.9, color: "#e2c22b" },
  { hasta: 1.0, color: "#f08c2a" }, { hasta: Infinity, color: "#dc2626" },
];

export const colorDC = (dc: number): string => (ESCALA_DC.find((t) => dc <= t.hasta) ?? ESCALA_DC[ESCALA_DC.length - 1]).color;
