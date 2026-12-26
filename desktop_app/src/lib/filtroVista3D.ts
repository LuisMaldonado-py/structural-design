// Aislar un piso y filtrar por material o sección en la vista 3D. Todo opera sobre una copia del edificio (el modelo
// original no cambia), así el dibujo, los diagramas y la selección usan lo mismo que se ve.
import type { Columna, Edificio, Placa, VigaEdificio } from "../types/beamDTO";
import type { Refuerzo3D } from "./armado3d";
import { deNivel, seccionTxt } from "./geometria";

/** «piso»: solo la losa y las vigas del piso. «piso_columnas»: además, las columnas y muros que llegan al piso desde abajo y los que parten de él hacia arriba. */
/** «piso_columnas»: el piso del nivel activo y sus columnas (las que llegan desde abajo). */
export type Aislar = "no" | "piso_columnas";

/** Lo que el usuario apagó en el filtro: materiales («concreto», «albanileria») y secciones («col:…», «vig:…», «mur:…»). */
export interface OcultosVista { materiales: string[]; secciones: string[] }
export const SIN_OCULTOS: OcultosVista = { materiales: [], secciones: [] };

export const MATERIALES: { id: string; texto: string }[] = [
  { id: "concreto", texto: "Concreto armado" }, { id: "albanileria", texto: "Albañilería" },
];

const cm = (m: number) => String(Math.round(m * 1000) / 10);
export const seccionColumna = (c: Columna): string => `col:${c.seccion || `${cm(c.bx)}x${cm(c.by)}`}`;
export const seccionViga = (v: VigaEdificio): string => `vig:${v.b}x${v.h}`;
export const seccionMuro = (p: Placa): string => `mur:${p.seccion || `e=${cm(p.espesor)}`}`;
const materialPlaca = (p: Placa): string => p.material ?? "concreto";

/** Materiales y secciones que tiene el modelo, para armar el menú del filtro. */
export function catalogoFiltro(ed: Edificio): { materiales: { id: string; texto: string }[]; secciones: { grupo: string; id: string; texto: string }[] } {
  const hay = new Set<string>(["concreto"]);
  ed.placas.forEach((p) => hay.add(materialPlaca(p)));
  const secciones: { grupo: string; id: string; texto: string }[] = [];
  const vistos = new Set<string>();
  // El id (guardado en lo que el usuario apagó) no cambia; el texto va en notación de plano: «.25x.50»
  const poner = (grupo: string, id: string, texto = id.slice(4)) => { if (!vistos.has(id)) { vistos.add(id); secciones.push({ grupo, id, texto }); } };
  [...ed.columnas].sort((a, b) => seccionColumna(a).localeCompare(seccionColumna(b)))
    .forEach((c) => poner("Columnas", seccionColumna(c), c.seccion || seccionTxt(c.bx, c.by)));
  [...ed.vigas].sort((a, b) => a.b * 1000 + a.h - (b.b * 1000 + b.h)).forEach((v) => poner("Vigas", seccionViga(v), seccionTxt(v.b / 100, v.h / 100)));
  [...ed.placas].sort((a, b) => seccionMuro(a).localeCompare(seccionMuro(b))).forEach((p) => poner("Muros", seccionMuro(p)));
  return { materiales: MATERIALES.filter((m) => hay.has(m.id)), secciones };
}

/** Qué se ve al aislar un piso: vigas y losas, solo las suyas; columnas y muros, los que llegan a él y los que parten de él. */
function enPiso(ed: Edificio, nivel: string, aislar: Aislar): { vertical: (e: { nivel?: string | null }) => boolean; delPiso: (n: string) => boolean } {
  const i = ed.niveles.findIndex((n) => n.nombre === nivel);
  const siguiente = i >= 0 && i + 1 < ed.niveles.length ? ed.niveles[i + 1].nombre : null;
  return {
    vertical: (e) => aislar === "no" || deNivel(e, nivel) || (siguiente !== null && deNivel(e, siguiente)),
    delPiso: (n) => aislar === "no" || n === nivel,
  };
}

/** El acero que se ve al aislar un piso: el de los elementos que deja filtrarEdificio. La cimentación no se aísla. */
export function aceroEnPiso(ed: Edificio, nivel: string, aislar: Aislar): (r: Pick<Refuerzo3D, "elemento" | "nivel">) => boolean {
  const { vertical, delPiso } = enPiso(ed, nivel, aislar);
  return (r) => (r.elemento === "zapata" || r.elemento === "vigaCim" ? true : r.elemento === "viga" || r.elemento === "losa" ? delPiso(r.nivel) : vertical(r));
}

/**
 * Copia del edificio con solo lo que se quiere ver. Sin aislar ni ocultar nada devuelve el mismo objeto.
 * Las columnas y muros de un nivel llegan hasta su piso desde abajo (nivel N: de N-1 a N), así que los que «van hacia
 * arriba» desde el piso aislado son los del nivel siguiente.
 */
export function filtrarEdificio(ed: Edificio, nivel: string, aislar: Aislar, ocultos: OcultosVista): Edificio {
  if (aislar === "no" && !ocultos.materiales.length && !ocultos.secciones.length) return ed;
  const { vertical: verticalEnPiso, delPiso } = enPiso(ed, nivel, aislar);
  const sinMat = new Set(ocultos.materiales), sinSec = new Set(ocultos.secciones);
  const concretoVisible = !sinMat.has("concreto");
  const colOk = (c: Columna) => verticalEnPiso(c) && concretoVisible && !sinSec.has(seccionColumna(c));
  const murOk = (p: Placa) => verticalEnPiso(p) && !sinMat.has(materialPlaca(p)) && !sinSec.has(seccionMuro(p));
  const vigaOk = (v: VigaEdificio) => delPiso(v.nivel) && concretoVisible && !sinSec.has(seccionViga(v));
  return {
    ...ed,
    columnas: ed.columnas.filter(colOk),
    placas: ed.placas.filter(murOk),
    vigas: ed.vigas.filter(vigaOk),
    vigas_secundarias: (ed.vigas_secundarias ?? []).filter((s) => delPiso(s.nivel) && concretoVisible),
    losas: ed.losas.filter((l) => delPiso(l.nivel) && concretoVisible),
  };
}
