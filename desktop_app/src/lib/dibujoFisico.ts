// Del armado diseñado (modelo analítico) al armado dibujado en el modelo físico (planos, AutoCAD, IFC y vista 3D).
//
// El diseño se hace con el modelo matemático de ETABS; los planos se dibujan con las caras reales de columnas y muros
// (punto de inserción de ETABS, columnas movidas en planta, muros unidos). Las medidas del detalle se toman desde la
// cara del elemento vertical, así que se conservan tal cual, medidas desde la cara real:
//
// - En un tramo, cada punto se mide desde la cara más cercana: un bastón de 1.20 m desde la cara sigue midiendo 1.20 m
//   desde la cara real, y la distribución de estribos («1@5, 10@10, resto@20») arranca de la cara real. La diferencia
//   de luz libre, si la hay, la absorbe la zona central (corrida y resto de estribos).
// - Dentro de un apoyo interior, el extremo de una barra se mide desde la cara por la que entra (anclaje Ld o barra que
//   pasa); en un apoyo extremo, desde su cara exterior: el gancho queda al fondo real del apoyo menos el recubrimiento,
//   igual que en el diseño, aunque el apoyo real sea más ancho o más angosto.
//
// Unidades: m, abscisas desde el extremo (x1, y1) de la viga, como el detallado.

import type { Recalculo } from "../engine/capacidad";
import { perfilEn } from "../engine/perfilViga";
import type { BarraDespiece, Cota, Edificio, OffsetApoyo, PayloadDiseno, SeccionTransversal, VigaEdificio } from "../types/beamDTO";
import { apoyosContinuanArriba, vigasCruzadas } from "./geometria";
import { carasApoyos } from "./modeloFisico";

type Intervalo = { x_inicio: number; x_fin: number };

/** Columna o placa (no una viga de apoyo ni la punta de un voladizo). */
export const esApoyoVertical = (a: { tipo?: string }): boolean => a.tipo !== "viga" && a.tipo !== "libre";

export interface MapaAbscisas {
  /** Abscisa física de una analítica; `desdeDerecha`: dentro de un apoyo interior, se mide desde su cara derecha;
   *  `anclada`: el extremo de una barra anclada dentro de un apoyo extremo se mide desde su cara interior. */
  x: (xa: number, desdeDerecha?: boolean, anclada?: boolean) => number;
  /** Abscisa analítica de una física (clics sobre el dibujo). */
  inv: (xf: number) => number;
  /** Las caras reales coinciden con las analíticas: no hay nada que mover. */
  identidad: boolean;
}

const EPS = 1e-6;

/** Mapa entre las caras analíticas (`a`) y las físicas (`f`) de los apoyos de un pórtico (mismo orden y cantidad). */
export function mapaAbscisas(a: Intervalo[], f: Intervalo[]): MapaAbscisas {
  const n = a.length;
  const identidad = n !== f.length || a.every((q, i) => Math.abs(q.x_inicio - f[i].x_inicio) < 5e-4 && Math.abs(q.x_fin - f[i].x_fin) < 5e-4);
  if (identidad || n === 0) return { x: (xa) => xa, inv: (xf) => xf, identidad: true };
  const x = (xa: number, desdeDerecha = false, anclada = false): number => {
    // Una cara analítica va a su cara física
    for (let i = 0; i < n; i++) {
      if (Math.abs(xa - a[i].x_inicio) < 1e-4) return f[i].x_inicio;
      if (Math.abs(xa - a[i].x_fin) < 1e-4) return f[i].x_fin;
    }
    if (xa <= a[0].x_inicio) return f[0].x_inicio + (xa - a[0].x_inicio);
    if (xa >= a[n - 1].x_fin) return f[n - 1].x_fin + (xa - a[n - 1].x_fin);
    for (let i = 0; i < n; i++) {
      if (xa >= a[i].x_inicio - EPS && xa <= a[i].x_fin + EPS) {
        // Apoyo extremo: desde la cara exterior (gancho al fondo); la barra anclada dentro, desde la cara por donde entra
        if (i === 0) return anclada ? f[0].x_fin - (a[0].x_fin - xa) : f[0].x_inicio + (xa - a[0].x_inicio);
        if (i === n - 1) return anclada ? f[i].x_inicio + (xa - a[i].x_inicio) : f[i].x_fin - (a[i].x_fin - xa);
        return desdeDerecha ? f[i].x_fin - (a[i].x_fin - xa) : f[i].x_inicio + (xa - a[i].x_inicio);
      }
      if (i < n - 1 && xa > a[i].x_fin && xa < a[i + 1].x_inicio) {
        const dIzq = xa - a[i].x_fin, dDer = a[i + 1].x_inicio - xa;      // desde la cara más cercana
        return dIzq <= dDer ? f[i].x_fin + dIzq : f[i + 1].x_inicio - dDer;
      }
    }
    return xa;
  };
  const inv = (xf: number): number => {
    if (xf <= f[0].x_inicio) return a[0].x_inicio + (xf - f[0].x_inicio);
    if (xf >= f[n - 1].x_fin) return a[n - 1].x_fin + (xf - f[n - 1].x_fin);
    for (let i = 0; i < n; i++) {
      if (xf >= f[i].x_inicio && xf <= f[i].x_fin) {
        const w = f[i].x_fin - f[i].x_inicio;
        return a[i].x_inicio + (w > EPS ? ((xf - f[i].x_inicio) / w) * (a[i].x_fin - a[i].x_inicio) : 0);
      }
      if (i < n - 1 && xf > f[i].x_fin && xf < f[i + 1].x_inicio) {
        const dIzq = xf - f[i].x_fin, dDer = f[i + 1].x_inicio - xf;
        return dIzq <= dDer ? a[i].x_fin + dIzq : a[i + 1].x_inicio - dDer;
      }
    }
    return xf;
  };
  return { x, inv, identidad: false };
}

const arriba05 = (v: number) => Math.ceil(v / 0.05 - 1e-6) * 0.05;

/** Barra en el modelo físico: extremos desde sus caras reales, trazo y largo de corte (redondeado a 0.05 m) al día. */
export function barraFisica(b: BarraDespiece, m: MapaAbscisas): BarraDespiece {
  if (m.identidad) return b;
  const anclada = (modo: string) => modo === "anclado_ld" || modo === "anclado_gancho";
  const x0 = m.x(b.x_inicio, true, anclada(b.anclaje_inicio)), x1 = m.x(b.x_fin, false, anclada(b.anclaje_fin));
  const d0 = x0 - b.x_inicio, d1 = x1 - b.x_fin;
  const medio = (b.x_inicio + b.x_fin) / 2;
  const geometria_svg = b.geometria_svg.map(([x, y]) => [x + (x <= medio ? d0 : d1), y]);
  let { longitud_total, rotulo_texto } = b;
  if (Math.abs(d1 - d0) > 5e-4) {
    longitud_total = Math.round(arriba05(b.longitud_total + d1 - d0) * 100) / 100;
    rotulo_texto = rotulo_texto.replace(/L=\s*\d+(\.\d+)?\s*m/, `L=${longitud_total.toFixed(2)}m`);
  }
  return { ...b, x_inicio: x0, x_fin: x1, geometria_svg, longitud_total, rotulo_texto };
}

/** Recálculo con las abscisas del modelo físico (solo para dibujar: las capacidades y D/C son las del diseño). */
export function recalculoFisico(rec: Recalculo, m: MapaAbscisas): Recalculo {
  if (m.identidad) return rec;
  return {
    ...rec,
    barras: rec.barras.map((b) => barraFisica(b, m)),
    estribos: rec.estribos.map((e) => ({
      ...e, x_estribos: e.x_estribos.map((x) => m.x(x)), zonas_confinamiento: e.zonas_confinamiento.map((z) => z.map((x) => m.x(x))),
    })),
    curvas: rec.curvas.map((c) => ({ ...c, x_global: c.x_global.map((x) => m.x(x)) })),
  };
}

const cotaFisica = (c: Cota, m: MapaAbscisas): Cota => {
  const x1 = m.x(c.x1, true), x2 = m.x(c.x2, false), valor = Math.round((x2 - x1) * 100) / 100;
  return { ...c, x1, x2, valor, texto: valor.toFixed(2) };
};

/** Secciones transversales (cortes) en su abscisa física. */
export const seccionesFisicas = (secs: SeccionTransversal[], m: MapaAbscisas): SeccionTransversal[] =>
  m.identidad ? secs : secs.map((s) => ({ ...s, x_global: m.x(s.x_global) }));

/**
 * Completa un payload de dibujo (apoyos y tramos ya en sus caras físicas) con el resto de la geometría física: cadena
 * de cotas de caras y ejes, cortes, barras y estribos del diseño automático y largo total.
 */
export function completarPayloadFisico(p: PayloadDiseno, pVis: PayloadDiseno): { pVis: PayloadDiseno; mapa: MapaAbscisas } {
  const mapa = mapaAbscisas(p.apoyos_render, pVis.apoyos_render);
  if (mapa.identidad) return { pVis, mapa };
  const cotas = {
    ...p.cotas,
    caras: p.cotas.caras.map((c) => cotaFisica(c, mapa)),
    total: p.cotas.total.map((c) => cotaFisica(c, mapa)),
    bastones: p.cotas.bastones,        // se rehacen con las barras físicas (cadenasBastones)
  };
  const fin = pVis.apoyos_render[pVis.apoyos_render.length - 1]?.x_fin ?? p.geometria_global.largo_total;
  return {
    mapa,
    pVis: {
      ...pVis, cotas,
      barras_despiece: p.barras_despiece.map((b) => barraFisica(b, mapa)),
      estribos_render: p.estribos_render.map((e) => ({ ...e, x_estribos: e.x_estribos.map((x) => mapa.x(x)), zonas_confinamiento: e.zonas_confinamiento.map((z) => z.map((x) => mapa.x(x))) })),
      secciones_transversales: seccionesFisicas(p.secciones_transversales, mapa),
      // Suspensión de las vigas que llegan: con el mismo mapa que los estribos del tramo
      ...(p.suspensiones ? { suspensiones: p.suspensiones.map((s) => ({ ...s, x_inicio: mapa.x(s.x_inicio), x_fin: mapa.x(s.x_fin),
        ...(s.x_estribos ? { x_estribos: s.x_estribos.map((x) => mapa.x(x)) } : {}) })) } : {}),
      geometria_global: { ...p.geometria_global, largo_total: Math.max(p.geometria_global.largo_total, fin) },
    },
  };
}

/**
 * Apoyos del alzado con las caras del modelo físico (punto de inserción de ETABS, columnas movidas en planta y muros
 * unidos), el mismo de la planta, la vista 3D y el IFC. Solo cambia el dibujo, no el diseño.
 */
export function desplazarApoyosRender(p: PayloadDiseno, v: VigaEdificio, ed: Edificio, offs: Record<string, OffsetApoyo>) {
  const continua = apoyosContinuanArriba(ed, v, p.apoyos_render);
  const caras = carasApoyos(ed, v, p.apoyos_render, offs);
  return p.apoyos_render.map((a, i) => {
    // Viga de apoyo o punta de voladizo: no es un elemento vertical, queda donde la ubicó el diseño
    if (!esApoyoVertical(a)) return { ...a, continua_arriba: false };
    const [x0, x1] = caras[i];
    const d = (x0 + x1 - a.x_inicio - a.x_fin) / 2;
    return { ...a, x_inicio: x0, x_fin: x1, eje_x: a.eje_x + d, ancho: x1 - x0, continua_arriba: continua[i] };
  });
}

/**
 * Payload para dibujar en el modelo físico: apoyos en sus caras reales, tramos de cara a cara y el acero y los
 * estribos medidos desde esas caras. `mapa` lleva cualquier abscisa del diseño al dibujo (y de vuelta).
 */
export function dibujoFisico(p: PayloadDiseno, v: VigaEdificio, ed: Edificio, offs: Record<string, OffsetApoyo>): { pVis: PayloadDiseno; mapa: MapaAbscisas } {
  const apoyos_render = desplazarApoyosRender(p, v, ed, offs);
  const tramos_render = p.tramos_render.map((t, k) => {
    const x_inicio = apoyos_render[k]?.x_fin ?? t.x_inicio, x_fin = apoyos_render[k + 1]?.x_inicio ?? t.x_fin;
    return { ...t, x_inicio, x_fin, ...(t.perfil?.length ? { perfil: perfilEn(t, x_inicio, x_fin) } : {}) };
  });
  // Las vigas que cruzan los tramos y, del motor, las vigas de apoyo (cortadas en el extremo de la viga)
  const vigas_cruzadas = [...vigasCruzadas(ed, v, p.tramos_render), ...(p.vigas_cruzadas ?? [])].sort((a, b) => a.x_inicio - b.x_inicio);
  return completarPayloadFisico(p, { ...p, apoyos_render, tramos_render, vigas_cruzadas });
}

/** Payload para dibujar (ver `dibujoFisico`). */
export function payloadDibujo(p: PayloadDiseno, v: VigaEdificio, ed: Edificio, offs: Record<string, OffsetApoyo>): PayloadDiseno {
  return dibujoFisico(p, v, ed, offs).pVis;
}
