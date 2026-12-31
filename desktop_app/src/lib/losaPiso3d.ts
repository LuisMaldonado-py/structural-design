// Piso de losas en 3D para la vista «3D» del diseñador de losas: el entrepiso (losas con su forma real, vigas y vigas
// chatas) y un tramo corto de las columnas y muros que lo sostienen, con el acero de las franjas. Las losas y su acero
// salen de lib/losas3d.ts (los mismos del 3D del edificio y del IFC); vigas, columnas y muros, del modelo físico.
// Las losas se recortan en las caras de vigas, columnas y muros: ningún sólido se solapa con otro.
// En metros, coordenadas globales y z hacia arriba (cara superior de la losa en la cota del nivel).
import type { Edificio, OffsetApoyo, Placa } from "../types/beamDTO";
import type { Refuerzo3D } from "./armado3d";
import { columnaFisica, deNivel, huellaColumna } from "./geometria";
import { piezasColumna, restarHuellas } from "./lienzoPlano";
import { ladrillosTecho, losasFisicas, refuerzoLosas, type DatosLosas3D } from "./losas3d";
import { modeloFisico } from "./modeloFisico";
import type { P2 } from "./piezasTransversales";

export type TipoSolidoPiso = "losa" | "viga" | "columna" | "placa" | "ladrillo";
export interface SolidoPiso { tipo: TipoSolidoPiso; contorno: P2[]; z0: number; z1: number }
/** `techo`: ladrillo entre las viguetas de los aligerados, para la vista realista. */
export interface Piso3D { solidos: SolidoPiso[]; barras: Refuerzo3D[]; techo: { contorno: P2[]; z0: number; z1: number; enX: boolean }[] }

/** Columnas y muros bajan este tanto por debajo del fondo de la viga más peraltada: solo para ver que el piso apoya. */
export const TRAMO_APOYOS = 0.6;

export function piso3D(ed: Edificio, nivel: string, offs: Record<string, OffsetApoyo>, d: DatosLosas3D, esAlb: (p: Placa) => boolean): Piso3D {
  const z = ed.niveles.find((n) => n.nombre === nivel)?.z ?? 0;
  const fis = modeloFisico(ed, nivel, offs);
  const solidos: SolidoPiso[] = [];
  const hMax = Math.max(0.2, ...fis.vigas.map((v) => v.h - v.dz));
  const zPie = z - hMax - TRAMO_APOYOS;
  fis.vigas.forEach((v) => solidos.push({ tipo: "viga", contorno: v.poligono, z0: z + v.dz - v.h, z1: z + v.dz }));
  const columnas = ed.columnas.filter((c) => deNivel(c, nivel)).map((c) => fis.columnas.get(c.id) ?? huellaColumna(columnaFisica(c, offs[c.id])));
  columnas.forEach((h) => solidos.push({ tipo: "columna", contorno: h, z0: zPie, z1: z }));
  const muros = ed.placas.filter((p) => deNivel(p, nivel) && fis.muros.contornos.has(p.id));
  // Un muro con una viga encima (solera, viga sobre placa) llega hasta su fondo
  const area = (q: P2[]) => Math.abs(q.reduce((s, a, i) => s + a[0] * q[(i + 1) % q.length][1] - q[(i + 1) % q.length][0] * a[1], 0)) / 2;
  muros.forEach((p) => {
    const c = fis.muros.contornos.get(p.id)!, a0 = area(c);
    const tope = Math.min(z, ...fis.vigas.filter((v) => a0 - restarHuellas(c, [v.poligono]).reduce((s, q) => s + area(q), 0) > 0.05 * a0).map((v) => z + v.dz - v.h));
    solidos.push({ tipo: esAlb(p) ? "ladrillo" : "placa", contorno: c, z0: zPie, z1: tope });
  });
  // Losas: sin lo que ocupan los apoyos (vigas, columnas y muros llegan hasta su cara superior)
  const quita = [...fis.vigas.map((v) => v.poligono), ...columnas.flatMap(piezasColumna), ...muros.map((p) => fis.muros.contornos.get(p.id)!)];
  const chatas = new Set((d.niveles[nivel]?.detalles ?? []).map((q) => q.id));
  losasFisicas(ed, d).filter((l) => l.nivel === nivel && !(l.z?.length)).forEach((l) => {
    restarHuellas(l.poligono as P2[], quita).forEach((c) => solidos.push({ tipo: chatas.has(l.id ?? "") ? "viga" : "losa", contorno: c, z0: z - l.espesor, z1: z }));
  });
  const techo = ladrillosTecho(ed, d).filter((q) => q.nivel === nivel)
    .flatMap((q) => restarHuellas(q.contorno, quita).map((c) => ({ contorno: c, z0: z + q.z0, z1: z + q.z1, enX: q.enX })));
  return { solidos, techo, barras: refuerzoLosas(ed, d).filter((b) => b.nivel === nivel) };
}
