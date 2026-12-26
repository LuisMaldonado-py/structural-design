// Colores de la sección transversal de columnas (tokens --sb-col-* de index.css), como en la lámina de referencia:
// concreto plomo, estribo principal azul, estribos y rombos complementarios verdes, grapas naranjas y barras negras.
import { diamBarra } from "../engine/aceros";
import type { PiezaSeccion } from "../types/columnaDTO";

export const COLOR_SECCION = {
  concreto: "var(--sb-col-concreto)",
  borde: "var(--sb-col-borde)",
  barra: "var(--sb-col-barra)",
  estribo: "var(--sb-col-estribo)",
  estriboComplementario: "var(--sb-col-estribo-comp)",
  grapa: "var(--sb-col-grapa)",
} as const;

/** Estribo principal (o zuncho / estribo circular): el perimetral que el motor coloca siempre. */
export function esPiezaPrincipal(p: Pick<PiezaSeccion, "tipo" | "elemento">): boolean {
  return p.tipo === "C" || p.tipo === "Z" || p.elemento.startsWith("Estribo principal");
}

/** Color de una pieza transversal: azul el estribo principal, naranja las grapas, verde estribos y rombos adicionales. */
export function colorPieza(p: Pick<PiezaSeccion, "tipo" | "elemento">): string {
  if (esPiezaPrincipal(p)) return COLOR_SECCION.estribo;
  return p.tipo === "G" ? COLOR_SECCION.grapa : COLOR_SECCION.estriboComplementario;
}

/**
 * Color de cada diámetro de acero en el armado 3D, con un filtro por diámetro:
 * colores plenos y distintos entre sí que se leen bien sombreados (1/2" verde, 5/8" rojo, 3/4" azul, 1" magenta y el
 * resto de la paleta clásica). Solo el 3D y el IFC distinguen el diámetro por color: en los planos de AutoCAD todo el
 * acero va en el gris de su capa.
 */
export const COLOR_DIAMETRO_3D: [string, number, number][] = [
  // [diámetro, db (cm), color]
  ["6mm", diamBarra("6mm"), 0x9aa5b1],      // gris
  ["8mm", diamBarra("8mm"), 0x00a8c6],      // cian
  ['3/8"', diamBarra('3/8"'), 0xf2c200],   // amarillo
  ["12mm", diamBarra("12mm"), 0xf28c28],     // naranja
  ['1/2"', diamBarra('1/2"'), 0x2e9e44],    // verde
  ['5/8"', diamBarra('5/8"'), 0xd7262e],   // rojo
  ['3/4"', diamBarra('3/4"'), 0x1f5fd1],   // azul
  ['1"', diamBarra('1"'), 0xb02fc0],      // magenta
  ['1 3/8"', diamBarra('1 3/8"'), 0x8a5a2b],  // marrón
];

/** Diámetro y color 3D de una barra: por su nombre («Ø5/8"», «5/8"») o, sin él, por su db (m) más cercano. */
export function diametro3D(diametro: string, dbM: number): { nombre: string; color: number } {
  const limpio = diametro.replace(/^Ø/, "").trim();
  const porNombre = COLOR_DIAMETRO_3D.find(([d]) => d === limpio);
  const fila = porNombre ?? COLOR_DIAMETRO_3D.reduce((m, q) => (Math.abs(q[1] - dbM * 100) < Math.abs(m[1] - dbM * 100) ? q : m));
  return { nombre: fila[0], color: fila[2] };
}
