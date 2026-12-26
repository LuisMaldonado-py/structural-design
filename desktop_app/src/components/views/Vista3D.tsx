import { Camera, Filter } from "lucide-react";
import { IcoAislar, IcoCajaSeccion, IcoNivelMarca, IcoPlanoTrabajo, IcoRealista } from "../ui/Iconos";
import { CajaSeccion } from "../../lib/cajaSeccion";
import { ViewCube, type MandoCamara } from "./ViewCube";
import { diametrosALaVista, LeyendaDiametros } from "./LeyendaDiametros";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { aplicarRealista, armadoPorPiso, crearVisor, DIRECCION_ETABS, encuadrar, fijarLuz, leerOrtografica, liberar, OPACIDAD_TRANSPARENTE, paletaEfectiva, sueloGrillado, verInterior,
  type Camara3D, type Paleta } from "../../lib/escena3d";
import { refuerzoAlbanileria, refuerzoCimentacion, refuerzoEdificio, refuerzoPlaca, type Refuerzo3D } from "../../lib/armado3d";
import { albanileria3D, type Albanileria3D } from "../../lib/albanileria3d";
import { texturaLadrillo, uvMundo } from "../../lib/texturas3d";
import { idsConfinamiento, resultadoVigente as albanileriaVigente, useAlbanileriaStore } from "../../store/useAlbanileriaStore";
import { disenarColumnas } from "../layout/MenuYToolbar";
import { losasFisicas, refuerzoLosas } from "../../lib/losas3d";
import { datosLosas3D, useLosaStore } from "../../store/useLosaStore";
import { placasVigentes, useMuroStore } from "../../store/useMuroStore";
import { muroComoAlbanileria } from "../../lib/sistemaProyecto";
import { columnaFisica, deNivel, extensionPlanta, fichaColumna, fmt2, lineasFuerzas, nudosViga, perfilColumna, placaEnModo, puntoViga, tramosEnPlanta, seccionTxt } from "../../lib/geometria";
import { modeloFisico } from "../../lib/modeloFisico";
import { clavesPier } from "../../lib/pierMuro";
import { CONFIG_CIMENTACION_DEFECTO, type ConfiguracionCimentacion } from "../../types/cimentacionDTO";
import { backend, type CargasBase } from "../../api/backend";
import { apoyosBase, baseEdificio, columnasBase, cotasCim3D, piezasVigaCimentacion, placasBase, poligonoCaja, type ApoyoBase } from "../../lib/cimentacion";
import { NOMBRE_TIPO_ZAPATA, resultadoVigente, useCimentacionStore, type ModeloCimentacion } from "../../store/useCimentacionStore";
import { estadoEfectivo, useColumnStore } from "../../store/useColumnStore";
import { aceroEnPiso, catalogoFiltro, filtrarEdificio, SIN_OCULTOS, type Aislar, type OcultosVista } from "../../lib/filtroVista3D";
import { filtroDe, useBeamStore, vigaNoVerifica, type FiltroElementos } from "../../store/useBeamStore";
import { useVistaPanel } from "../../store/vistaPanel";
import type { Columna, Edificio, ModoDiseno, OffsetApoyo, Placa, VigaEdificio } from "../../types/beamDTO";
import { BotonHerramienta, Separador } from "../ui/MenuDesplegable";
import { AvisoArmado } from "../ui/AvisoArmado";


type Campo = "M" | "V";
type CampoCol = Campo | "P" | "M2" | "V3";

function sprite(texto: string, color: string, alto = 0.32, circulo = false, siempreVisible = true): THREE.Sprite {
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  const fs = 48;
  ctx.font = `${fs}px Segoe UI, sans-serif`;
  const w = circulo ? fs * 1.5 : Math.ceil(ctx.measureText(texto).width) + 8;
  c.width = w;
  c.height = circulo ? fs * 1.5 : fs * 1.25;
  ctx.font = `${fs}px Segoe UI, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (circulo) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(c.width / 2, c.height / 2, c.width / 2 - 3, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.fillText(texto, c.width / 2, c.height / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: !siempreVisible, depthWrite: false, transparent: true }));
  s.scale.set((alto * c.width) / c.height, alto, 1);
  s.renderOrder = 10;
  return s;
}

/** Etiqueta «NIVEL …» con borde, como las de los modelos de ETABS: solo el nombre del piso. */
function etiquetaNivel(texto: string, pal: Paleta, alto: number): THREE.Sprite {
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d")!;
  const fs = 44, pad = 16;
  ctx.font = `600 ${fs}px Segoe UI, sans-serif`;
  c.width = Math.ceil(ctx.measureText(texto).width) + pad * 2;
  c.height = fs + pad * 1.2;
  ctx.font = `600 ${fs}px Segoe UI, sans-serif`;
  const fondo = `#${pal.fondo.toString(16).padStart(6, "0")}`;
  ctx.fillStyle = fondo;
  ctx.globalAlpha = 0.92;
  ctx.beginPath();
  ctx.roundRect(2, 2, c.width - 4, c.height - 4, 10);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = `#${pal.eje.toString(16).padStart(6, "0")}`;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = pal.texto;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(texto, c.width / 2, c.height / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  // Con prueba de profundidad: la geometría que queda delante la tapa (no flota encima del modelo)
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: true, depthWrite: false, transparent: true }));
  s.scale.set((alto * c.width) / c.height, alto, 1);
  s.renderOrder = 12;
  return s;
}

function caja(
  x: number, y: number, z: number, dx: number, dy: number, dz: number,
  color: number, opacidad: number, borde?: number, polyOffset = 1,
) {
  const solido = opacidad >= 1;
  const g = new THREE.BoxGeometry(dx, dy, dz);
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({
    color,
    transparent: !solido,
    opacity: opacidad,
    depthWrite: solido,
    polygonOffset: true,
    polygonOffsetFactor: polyOffset,
    polygonOffsetUnits: polyOffset,
  }));
  m.position.set(x, y, z);
  if (borde !== undefined) {
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({
      color: borde, transparent: true, opacity: solido ? 0.72 : 0.6,
    }));
    e.userData.esBorde = true;
    m.add(e);
  }
  return m;
}

/**
 * Superficie vertical del diagrama sobre la viga.
 * Momentos (M): negativo hacia arriba (rojo) y positivo hacia abajo (azul), convención del diagrama de diseño.
 * Cortantes (V): positivo hacia arriba.
 */
function diagrama3D(v: VigaEdificio, campo: Campo, z0: number, escala: number, pal: Paleta, etiquetas: boolean, grupo: THREE.Group, textoColor: string) {
  const sentido = campo === "M" ? -1 : 1;
  tramosEnPlanta(v).forEach((tp) => {
    const t = v.viga.tramos[tp.idx];
    const series = campo === "M"
      ? ([[t.Mmax, 1, pal.mpos], [t.Mmin, -1, pal.mneg]] as const)
      : ([[t.Vmax, 1, pal.vpos], [t.Vmin, -1, pal.vneg]] as const);
    series.forEach(([vals, signo, color]) => {
      const pos: number[] = [];
      const linea: THREE.Vector3[] = [];
      t.x.forEach((x, k) => {
        const val = signo > 0 ? Math.max(0, vals[k]) : Math.min(0, vals[k]);
        const [px, py] = puntoViga(v, tp.s0 + x);
        const z = z0 + sentido * val * escala;
        pos.push(px, py, z0, px, py, z);
        linea.push(new THREE.Vector3(px, py, z));
      });
      const idx: number[] = [];
      for (let k = 0; k < t.x.length - 1; k++) { const a = 2 * k; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      grupo.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false })));
      grupo.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(linea), new THREE.LineBasicMaterial({ color })));
      if (etiquetas) {
        let kExt = 0;
        vals.forEach((q, k) => { if (signo * q > signo * vals[kExt]) kExt = k; });
        if (signo * vals[kExt] > 0.3) {
          const [px, py] = puntoViga(v, tp.s0 + t.x[kExt]);
          const s = sprite(fmt2(vals[kExt]), textoColor, 0.32);
          s.position.set(px, py, z0 + sentido * (vals[kExt] * escala + signo * 0.25));
          grupo.add(s);
        }
      }
    });
  });
}

/** Contorno en planta (columna T/L/C en ejes locales, o muro y viga en coordenadas absolutas) extruido entre z0 y z1, con origen en (x, y). */
/** Aristas de un prisma recto de base `pts` y altura `alto`: contornos inferior y superior y los cantos verticales
 * de las esquinas que quiebran más de 25° (lo mismo que EdgesGeometry con 25°, sin recorrer la malla). */
function aristasPrisma(pts: number[][], alto: number): THREE.BufferGeometry {
  const v: number[] = [], n = pts.length;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % n], o = pts[(i - 1 + n) % n];
    v.push(p[0], p[1], 0, q[0], q[1], 0, p[0], p[1], alto, q[0], q[1], alto);
    const a = Math.atan2(p[1] - o[1], p[0] - o[0]), b = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const giro = Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
    if (giro > (25 * Math.PI) / 180) v.push(p[0], p[1], 0, p[0], p[1], alto);
  });
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
}

function prismaPerfil(pts: [number, number][], x: number, y: number, z0: number, z1: number, color: number, opacidad: number, borde: number, polyOffset = 0.5) {
  const solido = opacidad >= 1;
  const geo = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([u, w]) => new THREE.Vector2(u, w))), { depth: z1 - z0, bevelEnabled: false });
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
    color, transparent: !solido, opacity: opacidad, depthWrite: solido, polygonOffset: true, polygonOffsetFactor: polyOffset, polygonOffsetUnits: polyOffset,
  }));
  m.position.set(x, y, z0);
  const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), new THREE.LineBasicMaterial({ color: borde, transparent: true, opacity: solido ? 0.72 : 0.6 }));
  e.userData.esBorde = true;
  m.add(e);
  return m;
}

/** Prisma a lo largo del segmento (x1,y1)→(x2,y2) en planta, entre zBot y zTop. */
function prisma(x1: number, y1: number, x2: number, y2: number, ancho: number, zBot: number, zTop: number,
  color: number, opacidad: number, borde?: number, polyOffset = 1) {
  const m = caja((x1 + x2) / 2, (y1 + y2) / 2, (zBot + zTop) / 2, Math.hypot(x2 - x1, y2 - y1), ancho, zTop - zBot, color, opacidad, borde, polyOffset);
  m.rotation.z = Math.atan2(y2 - y1, x2 - x1);
  return m;
}

const linea = (pts: THREE.Vector3[], color: number, opacidad = 0.9) =>
  new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color, transparent: opacidad < 1, opacity: opacidad }));

/** Barra del modelo analítico: cilindro entre a y b (las líneas de WebGL no admiten grosor). */
function tubo(a: THREE.Vector3, b: THREE.Vector3, radio: number, color: number, opacidad: number) {
  const d = new THREE.Vector3().subVectors(b, a);
  const solido = opacidad >= 1;
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radio, radio, d.length(), 10, 1),
    new THREE.MeshLambertMaterial({ color, transparent: !solido, opacity: opacidad, depthWrite: solido }));
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  return m;
}

/** Radios (m) de las barras del modelo analítico. */

const RADIO = { columna: 0.06, viga: 0.052, vigaSec: 0.036, borde: 0.03 };
/** Espesor gráfico (m) de los elementos área (muros) del modelo analítico. */
const ESPESOR_AREA = 0.08;
/** Retiro (m) del ladrillo en el extruido: columnas, soleras y losa asoman 1 cm sobre el muro. */
const RETIRO_LADRILLO = 0.01;

/** Contorno contraído `d` hacia adentro (esquinas a inglete, limitado en las agudas). */
function contraerPoligono(pts: [number, number][], d: number): [number, number][] {
  const n = pts.length;
  const area = pts.reduce((s, p, i) => s + p[0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * p[1], 0);
  const s = area > 0 ? 1 : -1;   // normal interior: a la izquierda en antihorario
  const normal = (a: [number, number], b: [number, number]): [number, number] => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(-s * (b[1] - a[1])) / L, (s * (b[0] - a[0])) / L];
  };
  return pts.map((p, i) => {
    const n0 = normal(pts[(i - 1 + n) % n], p), n1 = normal(p, pts[(i + 1) % n]);
    const bx = n0[0] + n1[0], by = n0[1] + n1[1], cos = (1 + n0[0] * n1[0] + n0[1] * n1[1]) / 2;
    const k = cos < 1e-6 ? 0 : Math.min(d / cos, 3 * d) / 2;
    return [p[0] + bx * k, p[1] + by * k];
  });
}

/**
 * Diagrama de un elemento vertical a lo largo de su altura, dibujado desde (x, y) en la dirección `dir`:
 * columnas en el plano de su eje local 2 (M3, V2, P); muros perpendiculares a su plano (P).
 */
function diagramaVertical(x: number, y: number, dir: [number, number], f: Columna["fuerzas"], campo: CampoCol, z0: number, z1: number,
  escala: number, pal: Paleta, etiqueta: boolean, grupo: THREE.Group, textoColor: string) {
  const clave = campo === "M" ? "M3" : campo === "V" ? "V2" : campo;
  const st = f?.estaciones;
  if (!f || !st?.length) return;
  const c = { x, y }, e2 = dir;
  const colores = campo === "V" || campo === "V3" ? [pal.vpos, pal.vneg] : [pal.mpos, pal.mneg];
  ([[f[`${clave}_max`], 1, colores[0]], [f[`${clave}_min`], -1, colores[1]]] as const).forEach(([vals, signo, color]) => {
    if (!vals?.length) return;
    const pos: number[] = [], borde: THREE.Vector3[] = [];
    st.forEach((s, k) => {
      const z = Math.min(z1, z0 + s);
      const val = signo > 0 ? Math.max(0, vals[k]) : Math.min(0, vals[k]);
      const px = c.x + e2[0] * val * escala, py = c.y + e2[1] * val * escala;
      pos.push(c.x, c.y, z, px, py, z);
      borde.push(new THREE.Vector3(px, py, z));
    });
    const idx: number[] = [];
    for (let k = 0; k < st.length - 1; k++) { const b = 2 * k; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    grupo.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false })));
    grupo.add(linea(borde, color, 1));
    if (etiqueta) {
      let k = 0;
      vals.forEach((q, i) => { if (signo * q > signo * vals[k]) k = i; });
      if (signo * vals[k] > 0.05) {
        const s = sprite(fmt2(vals[k]), textoColor, 0.3);
        s.position.set(c.x + e2[0] * (vals[k] * escala + signo * 0.3), c.y + e2[1] * (vals[k] * escala + signo * 0.3), Math.min(z1, z0 + st[k]));
        grupo.add(s);
      }
    }
  });
}

/** Texto de la ficha (hover) de un pórtico diseñable. */
function fichaViga(v: VigaEdificio): string {
  const ts = v.viga.tramos;
  const mneg = Math.min(...ts.flatMap((t) => t.Mmin)), mpos = Math.max(...ts.flatMap((t) => t.Mmax));
  const vu = Math.max(...ts.flatMap((t) => [...t.Vmax, ...t.Vmin].map(Math.abs)));
  return `${v.label} (${seccionTxt(v.b / 100, v.h / 100)}) · ${ts.length} tramo${ts.length > 1 ? "s" : ""}\n` +
    `Mu−: ${fmt2(mneg)} · Mu+: ${fmt2(mpos)} tonf-m\nVu máx: ${fmt2(vu)} tonf\nClic: diseñar y detallar`;
}

/** Opacidad de cada tipo de elemento en el modo transparente (en el modo grueso todo es opaco). */
/** Bordes de los elementos área con transparencia en el modelo de barras, como en ETABS. */
const BORDE_AREA = 0xffffff;

/** Elemento área translúcido del modelo de barras (estilo ETABS): color plano sin sombreado, ambas caras y borde claro. */
function panelArea(pts: THREE.Vector3[], color: number, opacidad: number): THREE.Mesh {
  const caras = THREE.ShapeUtils.triangulateShape(pts.map((p) => {
    // Se triangula en planta salvo que el panel sea vertical
    const vertical = new Set(pts.map((q) => `${q.x.toFixed(3)},${q.y.toFixed(3)}`)).size <= 2;
    return vertical ? new THREE.Vector2(Math.hypot(p.x - pts[0].x, p.y - pts[0].y), p.z) : new THREE.Vector2(p.x, p.y);
  }), []);
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  geo.setIndex(caras.flat());
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: opacidad, side: THREE.DoubleSide, depthWrite: false }));
  const borde = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: BORDE_AREA, transparent: true, opacity: 0.9 }));
  borde.userData.esBorde = false;
  m.add(borde);
  return m;
}


/** Albañilería en el extruido: el aparejo de sus muros (textura según el espesor) y lo que agrega su diseño vigente. */
interface OpcionesAlb3D { diseno: Albanileria3D | null; ladrillo: ((t: number) => THREE.Texture) | null }
const SIN_ALB: OpcionesAlb3D = { diseno: null, ladrillo: null };

function construir(edOriginal: Edificio, nivel: string, todos: boolean, ext: boolean, mostrarLosas: boolean,
  esAlb: (p: Placa) => boolean, campo: Campo | null, campoCol: CampoCol | null,
  pal: Paleta, offs: Record<string, OffsetApoyo>, filtro: FiltroElementos, transparente: boolean, modo: ModoDiseno,
  cim: Pick<ModeloCimentacion, "zapatas" | "vigas"> & { config?: ConfiguracionCimentacion; edificioCim?: Edificio | null } = { zapatas: [], vigas: [] }, mostrarPlano = true, nivelesEtiqueta: string[] | null = null,
  albanileria: OpcionesAlb3D = SIN_ALB): THREE.Group {
  const g = new THREE.Group();
  const hv = 0.6;
  const op = (k: keyof typeof OPACIDAD_TRANSPARENTE) => (transparente ? OPACIDAD_TRANSPARENTE[k] : 1);
  // Desplazamientos gráficos de las columnas movidas en la planta; en el extruido (modelo real) también el punto de
  // inserción de ETABS. El modelo de barras sigue en el eje analítico.
  const off = (id: string) => offs[id] ?? { dx: 0, dy: 0 };
  const ed: Edificio = {
    ...edOriginal,
    columnas: edOriginal.columnas.map((c) => (ext ? columnaFisica(c, off(c.id)) : { ...c, x: c.x + off(c.id).dx, y: c.y + off(c.id).dy })),
  };
  const secundarias = ed.vigas_secundarias ?? [];
  const murosAlbVisibles = new Set<string>();   // «nivel|label»: sus piezas de concreto se ven con ellos
  // Extruido: columnas y placas del primer piso desde la cara de su apoyo (zapata, viga de cimentación o cimiento corrido),
  // por debajo de la base del modelo (NPT o zapata más delgada) o por encima (columneta sobre su cimiento corrido)
  const nivelBase = baseEdificio(edOriginal).nivel;
  const apoyos = ext ? apoyosBase({ config: cim.config ?? CONFIG_CIMENTACION_DEFECTO, zapatas: cim.zapatas, vigas: cim.vigas }, edOriginal, offs) : null;
  const caraApoyo = (n: string, apoyo: ApoyoBase | undefined) => (n === nivelBase ? apoyo?.cara : undefined);
  ed.niveles.forEach((n) => {
    const z0 = n.z - n.altura, z1 = n.z;
    ed.columnas.filter((c) => filtro.columnas && deNivel(c, n.nombre)).forEach((c) => {
      const za = caraApoyo(n.nombre, apoyos?.columnas[c.id] ?? albanileria.diseno?.apoyos[c.id]) ?? z0;
      const obj = ext
        ? (c.forma && c.forma !== "R"
          ? prismaPerfil(perfilColumna(c), c.x, c.y, za, z1, pal.columna, op("columna"), pal.borde)
          : caja(c.x, c.y, (za + z1) / 2, c.bx, c.by, z1 - za, pal.columna, op("columna"), pal.borde, 0.5))
        : tubo(new THREE.Vector3(c.x, c.y, z0), new THREE.Vector3(c.x, c.y, z1), RADIO.columna, pal.columna, op("linea"));
      if (ext) obj.rotation.z = ((c.angulo ?? 0) * Math.PI) / 180;
      obj.userData.info = `${fichaColumna(c)}\nClic: diseñar la columna`;
      obj.userData.modo = "columnas";
      obj.userData.idElemento = `columna:${c.id}`;
      obj.userData.colorBase = pal.columna;
      if (ext) obj.userData.mat3d = "concreto";
      g.add(obj);
    });
    const murosNivel = ed.placas.filter((p) => filtro.muros && deNivel(p, n.nombre));
    const pierDe = clavesPier(ed.placas);
    // Extruido: la geometría física (la misma de la planta y del IFC), con muros y vigas cortados en sus encuentros
    const fisico = ext ? modeloFisico(edOriginal, n.nombre, offs) : null;
    const unidos = fisico ? fisico.muros.contornos : null;
    const eLosaNivel = Math.max(0, ...ed.losas.filter((l) => l.nivel === n.nombre).map((l) => l.espesor));
    murosNivel.forEach((p) => {
      const alb = esAlb(p);
      const colPlaca = alb ? pal.placaAlb : pal.placaConc, bordePlaca = alb ? pal.placaAlbBorde : pal.placaConcBorde;
      const contorno = unidos?.get(p.id);
      // Albañilería diseñada: el ladrillo va del sobrecimiento (primer piso) a la solera; sin diseño, todo el entrepiso
      const idAlb = `${n.nombre}|${p.label}`;
      const [za, zb0] = (alb && ext && albanileria.diseno?.ladrillo.get(idAlb)) || [(alb ? undefined : caraApoyo(n.nombre, apoyos?.placas[p.label])) ?? z0, z1];
      // Artificio: el ladrillo, algo más delgado y bajo la losa, para que columnas, soleras y losa asomen sin caras
      // coplanares (parpadeo)
      const zb = alb && ext ? Math.min(zb0, z1 - Math.max(eLosaNivel, RETIRO_LADRILLO)) : zb0;
      const obj = ext
        ? (contorno ? prismaPerfil(alb ? contraerPoligono(contorno, RETIRO_LADRILLO) : contorno, 0, 0, za, zb, colPlaca, op("muro"), bordePlaca)
          : prisma(p.x1, p.y1, p.x2, p.y2, p.espesor - (alb ? 2 * RETIRO_LADRILLO : 0), za, zb, colPlaca, op("muro"), bordePlaca, 0.5))
        : transparente
          ? panelArea([new THREE.Vector3(p.x1, p.y1, z0), new THREE.Vector3(p.x2, p.y2, z0), new THREE.Vector3(p.x2, p.y2, z1), new THREE.Vector3(p.x1, p.y1, z1)], colPlaca, OPACIDAD_TRANSPARENTE.panel)
          : prisma(p.x1, p.y1, p.x2, p.y2, ESPESOR_AREA, z0, z1, colPlaca, 1, bordePlaca, 0.5);
      // Las caras en sombra oscurecían el naranja de la albañilería: se conserva su tono, con su aparejo de ladrillo (UV en
      // metros desde el arranque del muro: las hiladas a escala real)
      if (alb && ext) {
        const mat = obj.material as THREE.MeshLambertMaterial;
        mat.emissive.setHex(colPlaca);
        mat.emissiveIntensity = 0.3;
        const tex = albanileria.ladrillo?.(p.espesor);
        if (tex) {
          obj.updateMatrix();
          uvMundo((obj as THREE.Mesh).geometry, obj.matrix, za);
          mat.map = tex;
          mat.emissiveMap = tex;
        }
        murosAlbVisibles.add(idAlb);
      }
      if (ext) obj.userData.mat3d = alb ? "ladrillo" : "concreto";
      const tipoTxt = alb ? "Muro de albañilería" : "Placa de concreto armado";
      obj.userData.info = [`${p.label}${p.seccion ? ` · ${p.seccion}` : ""}`,
        `${tipoTxt} · e = ${p.espesor.toFixed(2)} m · L = ${Math.hypot(p.x2 - p.x1, p.y2 - p.y1).toFixed(2)} m`,
        ...lineasFuerzas(p.fuerzas)].join("\n");
      obj.userData.modo = p.material === "albanileria" ? "albanileria" : "placas";
      // Todos los paños del pier (L, T, C, H) comparten la clave: se seleccionan y resaltan como un solo muro
      obj.userData.idElemento = pierDe.get(p.id) ?? `placa:${p.id}`;
      obj.userData.colorBase = colPlaca;
      g.add(obj);
    });
    const losas = ed.losas.filter((l) => l.nivel === n.nombre);
    const colorLosaTransparente = new THREE.Color(pal.losa).multiplyScalar(0.72).getHex();
    if (mostrarLosas) {
      // Extruidas: una sola malla por piso (no se eligen con el ratón); con viguetas son cientos de piezas en cada uno
      const solidas: THREE.BufferGeometry[] = [], aristas: THREE.BufferGeometry[] = [];
      losas.forEach((l) => {
        if (l.z?.length === l.poligono.length) {
          const pts3 = l.poligono.map((p, k) => new THREE.Vector3(p[0], p[1], l.z![k]));
          const obj = !ext && transparente ? panelArea(pts3, colorLosaTransparente, OPACIDAD_TRANSPARENTE.losaBarras) : losaEnCotas(pts3, ext ? l.espesor : 0, pal, transparente);
          if (ext) obj.userData.mat3d = "losa";
          g.add(obj);
          return;
        }
        if (!ext && transparente) {
          g.add(panelArea(l.poligono.map((p) => new THREE.Vector3(p[0], p[1], z1)), colorLosaTransparente, OPACIDAD_TRANSPARENTE.losaBarras));
          return;
        }
        const forma = new THREE.Shape(l.poligono.map((p) => new THREE.Vector2(p[0], p[1])));
        if (ext) {
          const esp = Math.max(0.05, l.espesor - 0.003);
          solidas.push(new THREE.ExtrudeGeometry(forma, { depth: esp, bevelEnabled: false }).translate(0, 0, z1 - l.espesor));
          // Aristas desde el contorno ya conocido (sin EdgesGeometry, que recorre toda la malla y frena la carga)
          aristas.push(aristasPrisma(l.poligono, esp).translate(0, 0, z1 - l.espesor));
        } else {
          // Elemento área: superficie en el plano del piso (bajo los ejes de vigas) con su contorno
          // ETABS: sin transparencia la losa es opaca, con bordes blancos entre paneles
          const opaca = pal.etabs && !transparente;
          const m = new THREE.Mesh(new THREE.ShapeGeometry(forma), new THREE.MeshLambertMaterial({
            color: pal.losa, transparent: !opaca, opacity: transparente ? 0.22 : opaca ? 1 : 0.6, depthWrite: opaca, side: THREE.DoubleSide,
            polygonOffset: true, polygonOffsetFactor: 2.5, polygonOffsetUnits: 2.5,
          }));
          m.position.z = z1 - 0.01;
          g.add(m);
          const pts = l.poligono.map((p) => new THREE.Vector3(p[0], p[1], z1));
          [...pts, pts[0]].slice(1).forEach((b, k) => g.add(tubo(pts[k], b, RADIO.borde, pal.bordeLosa, transparente ? 0.4 : 0.85)));
        }
      });
      if (solidas.length) {
        const m = new THREE.Mesh(mergeGeometries(solidas), new THREE.MeshLambertMaterial({
          color: pal.losa, transparent: transparente, opacity: op("losa"), depthWrite: !transparente,
          polygonOffset: true, polygonOffsetFactor: 2.5, polygonOffsetUnits: 2.5,
        }));
        const eLosa = new THREE.LineSegments(mergeGeometries(aristas), new THREE.LineBasicMaterial({ color: pal.borde, transparent: true, opacity: 0.45 }));
        [...solidas, ...aristas].forEach((q) => q.dispose());
        eLosa.userData.esBorde = true;
        m.add(eLosa);
        m.userData.mat3d = "losa";
        g.add(m);
      }
    }
    if (n.nombre === nivel && mostrarPlano) {
      // Plano de corte del nivel activo (envolvente de sus losas o, si no tiene, del modelo)
      const xs = losas.flatMap((l) => l.poligono.map((p) => p[0])), ys = losas.flatMap((l) => l.poligono.map((p) => p[1]));
      const e = xs.length ? { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } : extensionPlanta(ed);
      // Un poco más grande que el piso (≈12 % por lado), para que se vea al extruir el modelo
      const m = Math.max(0.6, 0.06 * Math.max(e.x1 - e.x0, e.y1 - e.y0));
      const plano = new THREE.Mesh(new THREE.PlaneGeometry(e.x1 - e.x0 + 2 * m, e.y1 - e.y0 + 2 * m),
        new THREE.MeshBasicMaterial({ color: pal.corte, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
      plano.position.set((e.x0 + e.x1) / 2, (e.y0 + e.y1) / 2, z1 + 0.03);
      g.add(plano);
      const borde = new THREE.LineSegments(new THREE.EdgesGeometry(plano.geometry), new THREE.LineBasicMaterial({ color: pal.corteBorde }));
      borde.position.copy(plano.position);
      g.add(borde);
    }
    secundarias.filter((s) => filtro.vigas && s.nivel === n.nombre).forEach((s) => {
      const objs = fisico
        ? fisico.vigas.filter((q) => q.tipo === "secundaria" && q.id === s.id)
          .map((q) => prismaPerfil(q.poligono, 0, 0, z1 + q.dz - q.h, z1 + q.dz, pal.vigaSec, op("vigaSec"), pal.borde, 1.5))
        : [tubo(new THREE.Vector3(s.nodos?.[0] ?? s.x1, s.nodos?.[1] ?? s.y1, z1), new THREE.Vector3(s.nodos?.[2] ?? s.x2, s.nodos?.[3] ?? s.y2, z1), RADIO.vigaSec, pal.vigaSec, op("linea"))];
      objs.forEach((obj) => {
        obj.userData.barra = !ext;
        obj.userData.info = `${s.label} · ${s.seccion}\nNo se diseña: ${s.motivo}`;
        obj.userData.modo = "vigas";
        if (fisico) obj.userData.mat3d = "concreto";
        g.add(obj);
      });
    });
    ed.vigas.filter((v) => filtro.vigas && v.nivel === n.nombre).forEach((v) => {
      const datos = (obj: THREE.Object3D) => {
        obj.userData.idViga = v.id_viga;
        obj.userData.modo = "vigas";
        obj.userData.barra = !ext;
        obj.userData.info = fichaViga(v);
        obj.userData.colorBase = pal.viga;
        if (fisico) obj.userData.mat3d = "concreto";
        g.add(obj);
      };
      // Extruido: las piezas físicas (de cara a cara de lo que recibe la viga), igual que en la planta y el IFC.
      // Barras: de nudo a nudo, como el modelo de ETABS.
      if (fisico) {
        fisico.vigas.filter((q) => q.tipo === "portico" && q.id === v.id_viga)
          .forEach((q) => datos(prismaPerfil(q.poligono, 0, 0, z1 + q.dz - (q.h || hv), z1 + q.dz, pal.viga, op("viga"), pal.borde, 1)));
      } else {
        const [nx1, ny1, nx2, ny2] = nudosViga(v);
        datos(tubo(new THREE.Vector3(nx1, ny1, z1), new THREE.Vector3(nx2, ny2, z1), RADIO.viga, pal.viga, op("linea")));
      }
    });
  });

  const niveles = todos ? ed.niveles : ed.niveles.filter((n) => n.nombre === nivel);
  if (campo && filtro.vigas) {
    // Vigas: solo el piso que se está analizando, aunque se vean todos los niveles
    const delPiso = ed.vigas.filter((v) => v.nivel === nivel);
    const zPiso = ed.niveles.find((n) => n.nombre === nivel)?.z ?? 0;
    let maxAbs = 1;
    delPiso.forEach((v) => v.viga.tramos.forEach((t) =>
      (campo === "M" ? [...t.Mmax, ...t.Mmin] : [...t.Vmax, ...t.Vmin]).forEach((q) => { maxAbs = Math.max(maxAbs, Math.abs(q)); })));
    const escala = 1.6 / maxAbs;
    delPiso.forEach((v) => diagrama3D(v, campo, zPiso + 0.05, escala, pal, true, g, pal.texto));
  }
  if (campoCol) {
    const clave = campoCol === "M" ? "M3" : campoCol === "V" ? "V2" : campoCol;
    // Solo los elementos en diseño. Muros: un diagrama por pier y piso, perpendicular al muro
    const cols = modo === "columnas" && filtro.columnas ? ed.columnas : [];
    const piers = new Map<string, Placa[]>();
    if (filtro.muros) {
      ed.placas.filter((p) => placaEnModo(p, modo) && p.fuerzas && p.nivel).forEach((p) => {
        const k = `${p.nivel}|${p.label}`;
        piers.set(k, [...(piers.get(k) ?? []), p]);
      });
    }
    let maxAbs = 1e-6;
    [...cols.map((c) => c.fuerzas), ...[...piers.values()].map((ps) => ps[0].fuerzas)]
      .forEach((f) => [...(f?.[`${clave}_max`] ?? []), ...(f?.[`${clave}_min`] ?? [])].forEach((q) => { maxAbs = Math.max(maxAbs, Math.abs(q)); }));
    const escala = (campoCol === "P" ? 1.4 : 1.0) / maxAbs;
    // Columnas y muros: las fuerzas se leen en todos los pisos visibles, cada uno con su valor; P siempre en todo el edificio
    (campoCol === "P" ? ed.niveles : niveles).forEach((n) => {
      const z0 = n.z - n.altura, etiqueta = true;
      cols.filter((c) => c.nivel === n.nombre).forEach((c) => {
        // M3 y V2 en el plano del eje local 2; M2 y V3 en el del eje local 3
        const a = (((c.angulo ?? 0) + (campoCol === "M2" || campoCol === "V3" ? 90 : 0)) * Math.PI) / 180;
        diagramaVertical(c.x, c.y, [Math.cos(a), Math.sin(a)], c.fuerzas, campoCol, z0, n.z, escala, pal, etiqueta, g, pal.texto);
      });
      piers.forEach((ps) => {
        if (ps[0].nivel !== n.nombre) return;
        const xs = ps.flatMap((p) => [p.x1, p.x2]), ys = ps.flatMap((p) => [p.y1, p.y2]);
        const L = Math.hypot(ps[0].x2 - ps[0].x1, ps[0].y2 - ps[0].y1) || 1;
        const normal: [number, number] = [-(ps[0].y2 - ps[0].y1) / L, (ps[0].x2 - ps[0].x1) / L];
        diagramaVertical((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, normal, ps[0].fuerzas,
          campoCol, z0, n.z, escala, pal, etiqueta, g, pal.texto);
      });
    });
  }

  // Cimentación dibujada en la planta de la base (modelo real): zapatas y vigas de cimentación desde su cara superior,
  // en la base del edificio, hacia abajo
  if (ext && (cim.zapatas.length || cim.vigas.length)) {
    const cotas = cotasCim3D({ config: cim.config ?? CONFIG_CIMENTACION_DEFECTO, zapatas: cim.zapatas }, edOriginal);
    // Las vigas de cimentación van entre los nudos del modelo de la cimentación (el importado para ella, si hay)
    const edC = cim.edificioCim ?? edOriginal;
    const cols = columnasBase(edC, cim.edificioCim ? {} : offs);
    cim.zapatas.forEach((z) => {
      const [z0, z1] = cotas.zapata(z);
      const obj = prismaPerfil(poligonoCaja(z), 0, 0, z0, z1, pal.columna, op("columna"), pal.borde, 1);
      obj.userData.info = `${z.id} · zapata ${NOMBRE_TIPO_ZAPATA[z.tipo].toLowerCase()} ${fmt2(z.x1 - z.x0)} × ${fmt2(z.y1 - z.y0)} × ${fmt2(z.espesor)} m`;
      obj.userData.colorBase = pal.columna;
      obj.userData.mat3d = "cimiento";
      g.add(obj);
    });
    const placasCim = placasBase(edC);
    cim.vigas.forEach((v) => piezasVigaCimentacion(v, cols, cim.zapatas, placasCim).forEach((q) => {
      const [v0, v1] = cotas.viga(v);
      const obj = prismaPerfil(q.poligono, 0, 0, v0, v1, pal.viga, op("viga"), pal.borde, 1);
      obj.userData.info = `${v.id} · viga de cimentación ${seccionTxt(v.b, v.h)}`;
      obj.userData.colorBase = pal.viga;
      obj.userData.mat3d = "cimiento";
      g.add(obj);
    }));
  }
  // Albañilería diseñada: cimiento corrido y sobrecimiento bajo los muros del primer piso, columnas que el modelo no trae
  // y soleras sin viga encima; con sus muros a la vista. Lo enterrado va detrás de lo que asoma (polygonOffset)
  if (ext && albanileria.diseno) {
    albanileria.diseno.piezas.filter((q) => q.muros.some((id) => murosAlbVisibles.has(id))).forEach((q) => {
      const enterrada = q.tipo === "cimiento" || q.tipo === "sobrecimiento", color = q.tipo === "solera" ? pal.viga : pal.columna;
      const obj = prismaPerfil(q.pz, 0, 0, q.z0, q.z1, color, op(q.tipo === "solera" ? "viga" : "columna"), pal.borde, enterrada ? 1.5 : 1);
      Object.assign(obj.userData, { info: q.texto, modo: "albanileria", colorBase: color, mat3d: enterrada ? "cimiento" : "concreto" });
      g.add(obj);
    });
  }

  // Ejes de grilla con burbujas sobre el terreno
  const ext2 = extensionPlanta(ed);
  const zSuelo = ed.niveles.length ? ed.niveles[0].z - ed.niveles[0].altura : 0;
  const m = 3;
  // Tamaño de las burbujas de los ejes y de las etiquetas de nivel: el mismo texto, proporcional al edificio
  const dimPlanta = Math.max(ext2.x1 - ext2.x0, ext2.y1 - ext2.y0, 4);
  const altoBurbuja = Math.min(1.3, Math.max(0.7, dimPlanta * 0.03));
  ed.ejes.forEach((e) => {
    const a = e.orientacion === "X" ? new THREE.Vector3(e.coordenada, ext2.y0 - m, zSuelo) : new THREE.Vector3(ext2.x0 - m, e.coordenada, zSuelo);
    const b = e.orientacion === "X" ? new THREE.Vector3(e.coordenada, ext2.y1 + 1, zSuelo) : new THREE.Vector3(ext2.x1 + 1, e.coordenada, zSuelo);
    g.add(linea([a, b], pal.eje, 1));
    const s = sprite(e.nombre, pal.texto, altoBurbuja, true, false);   // el modelo la tapa si queda detrás
    s.position.copy(a).add(new THREE.Vector3(e.orientacion === "Y" ? -0.75 * altoBurbuja : 0, e.orientacion === "X" ? -0.75 * altoBurbuja : 0, 0));
    g.add(s);
  });
  // Etiquetas de piso: «NIVEL» con el nombre del modelo (ETABS), al costado derecho del edificio con una guía punteada
  // recta, en la dirección de los ejes (como líneas de nivel), y con el texto del tamaño del de las burbujas.
  // La geometría que queda delante las tapa
  if (nivelesEtiqueta?.length) {
    const alto = altoBurbuja * 0.95, sep = Math.max(2.2, dimPlanta * 0.1);
    edOriginal.niveles.filter((n) => nivelesEtiqueta.includes(n.nombre)).forEach((n) => {
      const et = etiquetaNivel(`NIVEL ${n.nombre}`, pal, alto);
      const borde = new THREE.Vector3(ext2.x1, ext2.y0, n.z), fuera = new THREE.Vector3(ext2.x1 + sep, ext2.y0, n.z);
      // La guía llega hasta el extremo de la etiqueta, así el encuadre automático incluye la etiqueta completa
      const lejos = fuera.clone().add(new THREE.Vector3(et.scale.x, 0, 0));
      const guia = new THREE.Line(new THREE.BufferGeometry().setFromPoints([borde, lejos]),
        new THREE.LineDashedMaterial({ color: pal.eje, dashSize: 0.25, gapSize: 0.18, transparent: true, opacity: 0.85 }));
      guia.computeLineDistances();
      guia.renderOrder = 9;
      g.add(guia);
      et.position.copy(fuera).add(new THREE.Vector3(0.5 * et.scale.x, 0, 0));
      g.add(et);
    });
  }
  // Triedro en el origen global real (0, 0, 0) del modelo, visible aunque quede dentro de un elemento
  const o = new THREE.Vector3(0, 0, 0);
  ([[new THREE.Vector3(1, 0, 0), 0xd23b3b, "X"], [new THREE.Vector3(0, 1, 0), 0x2e9d4a, "Y"], [new THREE.Vector3(0, 0, 1), 0x2f5fd0, "Z"]] as const)
    .forEach(([dir, color, txt]) => {
      const flecha = new THREE.ArrowHelper(dir, o, 1.1, color, 0.15, 0.075);
      flecha.traverse((q) => {
        const mat = (q as THREE.Mesh).material as THREE.Material | undefined;
        if (mat) { mat.depthTest = false; mat.transparent = true; }
        q.renderOrder = 11;
      });
      g.add(flecha);
      const s = sprite(txt, pal.texto, 0.18);
      s.position.copy(o).addScaledVector(dir, 1.3);
      g.add(s);
    });
  return g;
}

/** Refuerzo como tubos instanciados (un cilindro unitario escalado y orientado por segmento), cada barra del color de su
 *  diámetro (COLOR_DIAMETRO_3D); con `color`, todo en ese color (lo que no verifica, en naranja); `metalico`: acero gris
 *  metálico de la vista realista. */
// ---------------------------------------------------------------------------------------------------------------------
// Fuerzas en la base: lo que cada columna y placa aplica sobre la cimentación en un caso, como entra al FEM

export type CasoBase = "CM" | "CV" | "SX" | "SY";
/** P en compresión azul y en tracción roja, cortante verde, momento naranja (vector de doble flecha, mano derecha). */
const COLOR_BASE = { compresion: 0x2f5fd0, traccion: 0xd23b3b, cortante: 0x2e9d4a, momento: 0xe08a1e };
const css = (n: number) => `#${n.toString(16).padStart(6, "0")}`;

function flechaBase(desde: THREE.Vector3, hasta: THREE.Vector3, color: number, doble = false): THREE.Object3D {
  const g = new THREE.Group(), d = hasta.clone().sub(desde), L = d.length();
  if (L < 1e-3) return g;
  d.normalize();
  const cab = Math.min(0.22, 0.35 * L);
  g.add(new THREE.ArrowHelper(d, desde, L, color, cab, cab * 0.55));
  if (doble) g.add(new THREE.ArrowHelper(d, desde, Math.max(0.01, L - cab * 0.8), color, cab, cab * 0.55));
  g.traverse((q) => {
    const m = (q as THREE.Mesh).material as THREE.Material | undefined;
    if (m) { m.depthTest = false; m.transparent = true; }
    q.renderOrder = 11;
  });
  return g;
}

/** Flechas en el nudo de cada columna y el centroide de cada placa, a la cota de la base: P (vertical, bajo la base, con su valor), V y M en
 *  planta. Cada una a escala de la mayor del caso. */
function grupoFuerzasBase(datos: CargasBase, caso: CasoBase, z0: number): THREE.Group {
  const g = new THREE.Group();
  const els = datos.elementos.filter((e) => e.casos[caso]);
  const mayor = (f: (v: number[]) => number) => Math.max(1e-6, ...els.map((e) => f(e.casos[caso])));
  const mP = mayor((v) => Math.abs(v[2])), mV = mayor((v) => Math.hypot(v[0], v[1])), mM = mayor((v) => Math.hypot(v[3], v[4]));
  els.forEach((e) => {
    const [fx, fy, fz, mx, my] = e.casos[caso];
    const o = new THREE.Vector3(e.cx, e.cy, z0);
    const lp = (3.5 * Math.abs(fz)) / mP, color = fz < 0 ? COLOR_BASE.compresion : COLOR_BASE.traccion;
    if (lp > 0.03) {
      // Bajo la base, donde actúa sobre la cimentación: la compresión empuja hacia abajo y la tracción tira hacia arriba
      const abajo = o.clone().add(new THREE.Vector3(0, 0, -lp));
      g.add(fz < 0 ? flechaBase(o, abajo, color) : flechaBase(abajo, o, color));
      const t = sprite(`${e.etiqueta} ${fz.toFixed(1)}`, css(color), 0.38);
      t.position.set(e.cx, e.cy, z0 - lp - 0.3);
      g.add(t);
    }
    const v = Math.hypot(fx, fy), lv = (2.2 * v) / mV;
    if (lv > 0.03) g.add(flechaBase(o.clone().add(new THREE.Vector3((-fx / v) * lv, (-fy / v) * lv, 0)), o, COLOR_BASE.cortante));
    const m = Math.hypot(mx, my), lm = (2.2 * m) / mM;
    if (lm > 0.03) g.add(flechaBase(o, o.clone().add(new THREE.Vector3((mx / m) * lm, (my / m) * lm, 0)), COLOR_BASE.momento, true));
  });
  return g;
}


/**
 * Descanso o tramo de escalera en sus cotas reales: polígono 3D, con espesor hacia abajo (normal al plano) en el modelo
 * extruido y como superficie con contorno en el de barras.
 */
function losaEnCotas(pts: THREE.Vector3[], espesor: number, pal: Paleta, transparente: boolean): THREE.Group {
  const g = new THREE.Group();
  const normal = new THREE.Vector3();
  pts.forEach((a, k) => {
    const b = pts[(k + 1) % pts.length];
    normal.x += (a.y - b.y) * (a.z + b.z);
    normal.y += (a.z - b.z) * (a.x + b.x);
    normal.z += (a.x - b.x) * (a.y + b.y);
  });
  normal.normalize();
  if (normal.z < 0) normal.negate();
  // Triangulación en planta: descansos y tramos de escalera siempre tienen proyección horizontal
  const caras = THREE.ShapeUtils.triangulateShape(pts.map((p) => new THREE.Vector2(p.x, p.y)), []);
  const abajo = pts.map((p) => p.clone().addScaledVector(normal, -espesor));
  const n = pts.length, pos: number[] = [...pts, ...abajo].flatMap((p) => [p.x, p.y, p.z]), idx: number[] = [];
  caras.forEach(([a, b, c]) => { idx.push(a, b, c); if (espesor > 0) idx.push(a + n, c + n, b + n); });
  if (espesor > 0) pts.forEach((_, k) => { const j = (k + 1) % n; idx.push(k, k + n, j, j, k + n, j + n); });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  const plano = geo.toNonIndexed();
  plano.computeVertexNormals();
  g.add(new THREE.Mesh(plano, new THREE.MeshLambertMaterial({
    color: pal.losa, side: THREE.DoubleSide, transparent: transparente || espesor === 0, opacity: transparente ? 0.3 : espesor === 0 ? 0.6 : 1,
    depthWrite: !transparente && espesor > 0, polygonOffset: true, polygonOffsetFactor: 2.5, polygonOffsetUnits: 2.5,
  })));
  if (espesor > 0) {
    const aristas = new THREE.LineSegments(new THREE.EdgesGeometry(plano, 25), new THREE.LineBasicMaterial({ color: pal.borde, transparent: true, opacity: 0.6 }));
    aristas.userData.esBorde = true;
    g.add(aristas);
  }
  else pts.forEach((a, k) => g.add(tubo(a, pts[(k + 1) % n], RADIO.borde, pal.borde, transparente ? 0.4 : 0.85)));
  return g;
}


export function Vista3D() {
  const host = useRef<HTMLDivElement>(null);
  const ctx = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: Camara3D; controls: OrbitControls; grupo: THREE.Group | null; armado: THREE.Group | null; ajustado: string; pendiente: string; caja: CajaSeccion; suelo: THREE.Group | null; invalidar: () => void;
    luces: { cielo: THREE.HemisphereLight; sol: THREE.DirectionalLight; relleno: THREE.DirectionalLight } } | null>(null);
  // Cualquier cambio de estado que pase por React (modelo, colores, filtros, armado, selección) se vuelve a dibujar
  useEffect(() => { ctx.current?.invalidar(); });
  const mando = useRef<MandoCamara | null>(null);
  const proyeccion = useRef<(ortografica: boolean) => void>(() => undefined);
  const [ortografica, setOrtografica] = useState(leerOrtografica);
  const elegirProyeccion = (o: boolean) => {
    try { localStorage.setItem("sb-camara-orto", o ? "1" : "0"); } catch { /* sin almacenamiento: solo esta sesión */ }
    setOrtografica(o);
    proyeccion.current(o);
  };
  const ed = useBeamStore((s) => s.edificio);
  const { id: idVista, vis, nivel, caja } = useVistaPanel();
  const setCajaVista = useBeamStore((s) => s.setCajaVista);
  const toggleVisibleVista = useBeamStore((s) => s.toggleVisibleVista);
  // Aislar un piso y filtrar por material o sección: de esta ventana, sin tocar el modelo
  const [aislar, setAislar] = useState<Aislar>("no");
  const [ocultos, setOcultos] = useState<OcultosVista>(SIN_OCULTOS);
  const [menuFiltro, setMenuFiltro] = useState(false);
  const cintaFiltro = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuFiltro) return;
    const fuera = (e: PointerEvent) => { if (!cintaFiltro.current?.contains(e.target as Node)) setMenuFiltro(false); };
    window.addEventListener("pointerdown", fuera, true);
    return () => window.removeEventListener("pointerdown", fuera, true);
  }, [menuFiltro]);
  const filtro = useBeamStore((s) => s.filtroNiveles);
  const colorArea = useBeamStore((s) => s.colorArea);
  const sistemas = useBeamStore((s) => `${s.config.sistema_x}|${s.config.sistema_y}`);
  const tema = useBeamStore((s) => s.tema);
  const hover = useBeamStore((s) => s.vigaHover);
  const activa = useBeamStore((s) => s.vigaActiva);
  const offsets = useBeamStore((s) => s.offsetsApoyos);
  const zapatasCim = useCimentacionStore((s) => s.zapatas);
  const vigasCim = useCimentacionStore((s) => s.vigas);
  const filtro3D = useMemo(() => filtroDe(vis), [vis]);
  // Vista realista: siempre el modelo extruido (físico) y sin transparencia
  const realista = !!vis.realista, ext = vis.ext || realista;
  // Albañilería: su aparejo (hilada de la configuración) y, con diseño vigente, su cimiento, soleras, columnas y acero
  const hilada = useAlbanileriaStore((s) => s.config.hilada);
  const albVigente = useAlbanileriaStore((s) => albanileriaVigente(s));
  const linderos = useAlbanileriaStore((s) => s.linderos);
  const albDiseno = useMemo(() => (ed && albVigente ? albanileria3D(albVigente, ed, linderos) : null), [ed, albVigente, linderos]);
  // Losas trabajadas en el modo «Losas»: en el modelo extruido van con su forma real (viguetas, peralte, vigas chatas)
  const losasNiveles = useLosaStore((s) => s.niveles), losasSecciones = useLosaStore((s) => s.secciones);
  const losasConfig = useLosaStore((s) => s.config), losasResultados = useLosaStore((s) => s.resultados);
  const losasTipicos = useLosaStore((s) => s.tipicos);
  const datosLosas = useMemo(() => datosLosas3D({ niveles: losasNiveles, secciones: losasSecciones, config: losasConfig, resultados: losasResultados, tipicos: losasTipicos }),
    [losasNiveles, losasSecciones, losasConfig, losasResultados, losasTipicos, sistemas]);   // el sistema entra en la firma del resultado
  const edVista = useMemo(() => {
    if (!ed) return ed;
    // Las losas trabajadas, antes de filtrar: así se aíslan y se apagan como las del modelo
    return filtrarEdificio(ext ? { ...ed, losas: losasFisicas(ed, datosLosas) } : ed, nivel, aislar, ocultos);
  }, [ed, nivel, aislar, ocultos, ext, datosLosas]);
  const catalogo = useMemo(() => (ed ? catalogoFiltro(ed) : { materiales: [], secciones: [] }), [ed]);
  const nivelesEtiqueta = useMemo(() => {
    if (!ed || vis.etNiveles === false) return null;
    if (aislar === "no") return ed.niveles.map((n) => n.nombre);
    const i = ed.niveles.findIndex((n) => n.nombre === nivel);
    return i + 1 >= ed.niveles.length ? [nivel] : [nivel, ed.niveles[i + 1].nombre];
  }, [ed, nivel, aislar, vis.etNiveles]);
  const modo = useBeamStore((s) => s.modoDiseno);
  const elementoActivo = useBeamStore((s) => s.elementoActivo);
  const paletaColores = useBeamStore((s) => s.paletaColores);
  const coloresPersonal = useBeamStore((s) => s.coloresPersonal);
  // Filtro de esta ventana (botón «Filtro» de la cinta rápida)
  const transparente = vis.trsp;
  const armado3D = useMemo(() => ({ vigas: vis.armadoVigas, columnas: vis.armadoColumnas }), [vis.armadoVigas, vis.armadoColumnas]);
  const cimVigente = useCimentacionStore((s) => resultadoVigente(s));
  const resultadoCim = useCimentacionStore((s) => s.resultado);
  const configCim = useCimentacionStore((s) => s.config);
  const armadoColumnas = useColumnStore((s) => s.armado3d);
  // Placas: las secciones armadas en el diseño de muros (piers del modelo «nivel|etiqueta»; las dibujadas no tienen ubicación)
  const seccionesMuro = useMuroStore((m) => m.secciones);
  const materialesMuro = useMuroStore((m) => m.materiales);
  const ocupadoMuros = useMuroStore((m) => m.ocupado);
  // Como texto, y las que fallan solo al terminar de diseñar: así «Diseñar todas» no rehace el acero con cada una
  const vigentesMuro = useMuroStore((m) => placasVigentes(m).disenadas.join("\n"));
  const malasMuro = useMuroStore((m) => (vis.armadoPlacas ? placasVigentes(m).malas.join("\n") : ""));
  const malasAlTerminar = useRef(malasMuro);
  if (!ocupadoMuros) malasAlTerminar.current = malasMuro;
  const placasMalas = useMemo(() => new Set(malasAlTerminar.current.split("\n")), [malasAlTerminar.current]); // eslint-disable-line react-hooks/exhaustive-deps
  // Diámetros del armado a la vista, con su color (leyenda)
  const [diametros, setDiametros] = useState<[string, number][]>([]);
  const resumenColumnas = useColumnStore((s) => s.resumen);
  const ignoradasColumnas = useColumnStore((s) => s.ignoradas);
  const ocupadoColumnas = useColumnStore((s) => s.ocupado);
  const resumenVigas = useBeamStore((s) => s.resumen);
  const ignoradasVigas = useBeamStore((s) => s.ignoradas);
  const configVigas = useBeamStore((s) => s.config);
  const ocupadoVigas = useBeamStore((s) => s.ocupado);
  const verFallas = vis.armadoFallas;
  const verArmado = armado3D.vigas || armado3D.columnas;
  const disenosVigas = useBeamStore((s) => s.disenos);
  const edicionesVigas = useBeamStore((s) => s.ediciones);
  const edicionesEstribos = useBeamStore((s) => s.edicionesEstribos);
  // Con el armado visible el concreto se vuelve translúcido para ver el acero (salvo en la vista realista: con la caja de
  // sección)
  const translucido = !realista && (transparente || verArmado);
  const [ficha, setFicha] = useState<{ x: number; y: number; texto: string } | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const v = crearVisor(el, {
      modelo: () => ctx.current?.grupo ?? null,
      // El modelo se cargó con la ventana oculta: se encuadra ahora que se ve
      alRedimensionar: (w, h) => {
        const c = ctx.current;
        if (c?.pendiente && c.grupo) {
          encuadrar(c.camera, c.controls, new THREE.Box3().setFromObject(c.grupo), DIRECCION_ETABS, w / h);
          c.ajustado = c.pendiente;
          c.pendiente = "";
        }
      },
      alCambiarCamara: (cam) => { if (ctx.current) ctx.current.camera = cam; },
      alSoltarCaja: () => guardarCaja.current(),
    });
    const { renderer, controls, caja: cajaSec, ndc } = v;
    ctx.current = { renderer, scene: v.scene, camera: v.camara, controls, grupo: null, armado: null, ajustado: "", pendiente: "", caja: cajaSec, suelo: null, invalidar: v.invalidar, luces: v.luces };
    mando.current = v.mando;
    proyeccion.current = v.proyeccion;
    v.redimensionar();

    // Selección por clic (sin arrastre), resaltado y ficha del elemento al pasar el mouse
    const ray = new THREE.Raycaster();
    ray.params.Line = { threshold: 0.15 };
    const pick = (ev: MouseEvent): THREE.Object3D | null => {
      const r = renderer.domElement.getBoundingClientRect();
      const p = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(p, v.camara);
      const g = ctx.current?.grupo;
      if (!g) return null;
      // Solo responde lo que se está diseñando; el resto del modelo es referencia. Lo recortado no se puede elegir
      const modoActual = useBeamStore.getState().modoDiseno;
      const conCaja = renderer.clippingPlanes.length > 0;
      return ray.intersectObjects(g.children.filter((o) => o.userData.info && o.userData.modo === modoActual), false)
        .find((h) => !conCaja || cajaSec.contiene(h.point))?.object ?? null;
    };
    let down: [number, number] | null = null;
    const onDown = (e: MouseEvent) => { if (e.button === 0) down = [e.clientX, e.clientY]; };
    const onUp = (e: MouseEvent) => {
      if (e.button === 0 && down && controls.enabled && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) {
        const obj = pick(e);
        const idViga = obj?.userData.idViga as string | undefined, idElemento = obj?.userData.idElemento as string | undefined;
        if (idViga) void useBeamStore.getState().seleccionarViga(idViga);
        else if (idElemento) useBeamStore.getState().seleccionarElemento(idElemento);
      }
      down = null;
    };
    let ultimo = 0;
    const onMove = (e: MouseEvent) => {
      if (e.buttons || performance.now() - ultimo < 60) return;
      if (renderer.clippingPlanes.length && cajaSec.sobre(ndc(e), v.camara)) return;
      ultimo = performance.now();
      const obj = pick(e);
      const idViga = (obj?.userData.idViga as string | undefined) ?? null;
      if (idViga !== useBeamStore.getState().vigaHover) useBeamStore.getState().setVigaHover(idViga);
      const r = el.getBoundingClientRect();
      setFicha(obj ? { x: e.clientX - r.left, y: e.clientY - r.top, texto: obj.userData.info as string } : null);
    };
    const onLeave = () => setFicha(null);
    renderer.domElement.addEventListener("mousedown", onDown);
    renderer.domElement.addEventListener("mouseup", onUp);
    renderer.domElement.addEventListener("mousemove", onMove);
    renderer.domElement.addEventListener("mouseleave", onLeave);
    return () => {
      mando.current = null;
      if (ctx.current?.grupo) liberar(ctx.current.grupo);
      v.liberar();
      ctx.current = null;
    };
  }, []);

  // Caja de sección de esta ventana
  const guardarCaja = useRef<() => void>(() => undefined);
  guardarCaja.current = () => {
    const c = ctx.current;
    if (c && idVista) setCajaVista(idVista, [...c.caja.min.toArray(), ...c.caja.max.toArray()]);
  };
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    if (caja) {
      c.caja.fijar(new THREE.Vector3(caja[0], caja[1], caja[2]), new THREE.Vector3(caja[3], caja[4], caja[5]));
      c.renderer.clippingPlanes = c.caja.planos;
    } else {
      c.renderer.clippingPlanes = [];
      c.renderer.domElement.style.cursor = "";
    }
    verInterior(c.grupo, !!caja);
    c.invalidar();
  }, [caja]);
  /** Ajusta la caja a todo el modelo y, si estaba apagada, la enciende. */
  const ajustarCaja = () => {
    const c = ctx.current;
    if (!c?.grupo || !idVista) return;
    const box = new THREE.Box3().setFromObject(c.grupo).expandByScalar(0.3);
    setCajaVista(idVista, [...box.min.toArray(), ...box.max.toArray()]);
  };

  useEffect(() => {
    const c = ctx.current;
    if (!c || !ed || !edVista) return;
    const pal = paletaEfectiva(tema, paletaColores, coloresPersonal);
    c.scene.background = new THREE.Color(pal.fondo);
    if (c.grupo) { c.scene.remove(c.grupo); liberar(c.grupo); }
    // Aparejo de ladrillo según el espesor: soga bajo 20 cm, cabeza desde ahí (unidad de 24 × 13 × 9 con su junta)
    const aniso = Math.min(8, c.renderer.capabilities.getMaxAnisotropy());
    const ladrillo = (t: number) => texturaLadrillo(realista ? "realista" : "app", t < 0.20 - 1e-9 ? 0.25 : 0.14, hilada, aniso);
    // Las fuerzas se muestran solo en los elementos que se están diseñando
    c.grupo = construir(edVista, nivel, filtro === "todos" || aislar !== "no", ext, vis.losas, (p: Placa) => muroComoAlbanileria(p, useBeamStore.getState().config, colorArea), modo === "vigas" ? (vis.m33 ? "M" : vis.v22 ? "V" : null) : null,
      modo === "vigas" ? null : vis.p ? "P" : vis.m33 ? "M" : vis.v22 ? "V" : vis.m22 ? "M2" : vis.v33 ? "V3" : null, pal, offsets, filtro3D, translucido, modo,
      { zapatas: zapatasCim, vigas: vigasCim, config: configCim, edificioCim: useCimentacionStore.getState().edificioCim }, vis.plano !== false, nivelesEtiqueta, { diseno: albDiseno, ladrillo });
    if (realista) aplicarRealista(c.grupo, aniso);
    fijarLuz(c.luces, realista);
    c.scene.add(c.grupo);
    // Suelo grillado en el nivel 0.0, aparte del modelo (no entra en el encuadre ni en la selección)
    if (c.suelo) { c.scene.remove(c.suelo); liberar(c.suelo); }
    const cajaModelo = new THREE.Box3().setFromObject(c.grupo);
    c.suelo = cajaModelo.isEmpty() ? null : sueloGrillado(cajaModelo, tema);
    if (c.suelo) c.scene.add(c.suelo);
    verInterior(c.grupo, !!caja);
    setFicha(null);
    if (c.ajustado !== ed.nombre) {
      const el = host.current;
      // Ventana oculta tras otra pestaña: se encuadra cuando tenga tamaño (redimensionar)
      if (el && el.clientWidth > 2 && el.clientHeight > 2) {
        c.ajustado = ed.nombre;
        encuadrar(c.camera, c.controls, new THREE.Box3().setFromObject(c.grupo), DIRECCION_ETABS, el.clientWidth / el.clientHeight);
      } else c.pendiente = ed.nombre;
    }
    recolorear();
  }, [ed, edVista, nivelesEtiqueta, aislar, nivel, filtro, ext, realista, vis.losas, vis.m33, vis.v22, vis.m22, vis.v33, vis.p, vis.plano, colorArea, sistemas, tema, offsets, filtro3D, translucido, paletaColores, coloresPersonal, modo, zapatasCim, vigasCim, configCim,
      hilada, albDiseno]); // eslint-disable-line react-hooks/exhaustive-deps

  // Qué elementos diseñados no verifican, con el mismo criterio de la planta y del panel de cada elemento
  const fallan = useMemo(() => {
    const vigas = new Set<string>(), columnas = new Set<string>();
    if (!ed) return { vigas, columnas };
    const sb = { edificio: ed, disenos: disenosVigas, ediciones: edicionesVigas, edicionesEstribos, resumen: resumenVigas, config: configVigas, ignoradas: ignoradasVigas };
    ed.vigas.forEach((v) => { if (disenosVigas[v.id_viga] && vigaNoVerifica(sb, v.id_viga)) vigas.add(v.id_viga); });
    Object.values(armadoColumnas).forEach((a) => {
      if (estadoEfectivo(resumenColumnas[a.id] ?? { id: a.id, cumple: a.cumple }) !== "cumple") columnas.add(a.id);
    });
    return { vigas, columnas };
  }, [ed, disenosVigas, edicionesVigas, edicionesEstribos, resumenVigas, configVigas, ignoradasVigas, armadoColumnas, resumenColumnas, ignoradasColumnas]); // eslint-disable-line react-hooks/exhaustive-deps

  // Armado 3D de vigas y columnas diseñadas (independiente del modelo para no reconstruirlo); se pueden ver ambos a la vez.
  // Ver el armado no diseña nada. Lo que no verifica se oculta, salvo que se pida verlo (resaltado en naranja).
  useEffect(() => {
    const c = ctx.current;
    if (!c || !ed) return;
    if (c.armado) { c.scene.remove(c.armado); liberar(c.armado); c.armado = null; }
    const ver = { vigas: armado3D.vigas && filtro3D.vigas, columnas: armado3D.columnas && filtro3D.columnas };
    const verCim = !!vis.armadoCimentacion && cimVigente && !!resultadoCim;
    const verPlacas = !!vis.armadoPlacas && filtro3D.muros;
    const losas = vis.armadoLosas && vis.losas !== false ? refuerzoLosas(ed, datosLosas) : [];
    if (!ver.vigas && !ver.columnas && !verCim && !verPlacas && !losas.length) { setDiametros([]); return; }
    const separar = <T,>(r: Record<string, T>, malos: Set<string>, malo: boolean): Record<string, T> =>
      Object.fromEntries(Object.entries(r).filter(([k]) => malos.has(k) === malo));
    // Las barras de las columnas y placas del primer piso bajan a su zapata (o cimiento corrido) con gancho, y llevan
    // estribos bajo la base del modelo y dentro del apoyo (armado3d: estribosApoyo)
    const apoyos = apoyosBase({ config: configCim, zapatas: zapatasCim, vigas: vigasCim }, ed, offsets);
    const apoyosCol = { ...albDiseno?.apoyos, ...apoyos.columnas }, nivelBase = baseEdificio(ed).nivel;
    const refs = (malo: boolean) => refuerzoEdificio(ed, ver, separar(disenosVigas, fallan.vigas, malo), edicionesVigas, edicionesEstribos,
      separar(armadoColumnas, fallan.columnas, malo), offsets, apoyosCol);
    const g = new THREE.Group();
    const placas = (malo: boolean) => verPlacas ? Object.entries(separar(seccionesMuro, placasMalas, malo)).flatMap(([id, sec]) => {
      const [nivel, label] = id.split("|");
      const nv = ed.niveles.find((n) => n.nombre === nivel);
      return nv && label && !id.startsWith("DIB|")
        ? refuerzoPlaca(id, label, nivel, sec, nv.z - nv.altura, nv.z, materialesMuro.fc, materialesMuro.fy, nivel === nivelBase ? apoyos.placas[label] : undefined) : [];
    }) : [];
    // Albañilería, con el armado de columnas: sus columnas de confinamiento (salvo las del modelo cuyo armado de columna ya
    // se ve), soleras y refuerzo horizontal
    const conArmadoColumna = new Set(Object.keys(armadoColumnas).filter((id) => verFallas || !fallan.columnas.has(id)));
    const albanileria = ver.columnas && albVigente ? refuerzoAlbanileria(albVigente, ed, offsets, conArmadoColumna, apoyos.columnas) : [];
    g.add(armadoPorPiso([...refs(false), ...placas(false), ...albanileria], undefined, realista));
    const edC = useCimentacionStore.getState().edificioCim ?? ed;
    const cim = verCim ? refuerzoCimentacion(zapatasCim, vigasCim, resultadoCim!, configCim, cotasCim3D({ config: configCim, zapatas: zapatasCim }, ed), columnasBase(edC, edC === ed ? offsets : {}), placasBase(edC), baseEdificio(ed).nivel ?? "") : [];
    if (cim.length) g.add(armadoPorPiso(cim, undefined, realista));
    if (losas.length) g.add(armadoPorPiso(losas, undefined, realista));
    if (verFallas) g.add(armadoPorPiso([...refs(true), ...placas(true)], tema === "oscuro" ? 0xfbbf24 : 0xf59e0b));
    c.armado = g;
    aislarAcero();
    c.scene.add(c.armado);
  }, [ed, armado3D, filtro3D.vigas, filtro3D.columnas, disenosVigas, edicionesVigas, edicionesEstribos, armadoColumnas, offsets, tema, fallan, verFallas,
      vis.armadoCimentacion, cimVigente, resultadoCim, configCim, zapatasCim, vigasCim, vis.armadoPlacas, filtro3D.muros, seccionesMuro, materialesMuro, placasMalas,
      vis.armadoLosas, vis.losas, datosLosas, albVigente, albDiseno, realista]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Con un piso aislado, solo el acero de lo que se ve; en la leyenda, sus diámetros (la vista realista no los colorea). */
  function aislarAcero() {
    const partes = ctx.current?.armado?.children.flatMap((q) => q.children);
    if (!ed || !partes) return;
    const seVe = aceroEnPiso(ed, nivel, aislar);
    partes.forEach((p) => { p.visible = seVe(p.userData as Pick<Refuerzo3D, "elemento" | "nivel">); });
    setDiametros(realista ? [] : diametrosALaVista(partes.filter((p) => p.visible).flatMap((p) => p.userData.diametros as Pick<Refuerzo3D, "diametro" | "db">[])));
  }
  useEffect(aislarAcero, [nivel, aislar]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fuerzas en la base de un caso (CM, CV, SX, SY): las del motor, tal como entran al FEM de la cimentación
  const [casoElegido, setCasoBase] = useState<CasoBase | "">("");
  const casoBase = modo === "cimentacion" ? casoElegido : "";
  const [cargasBase, setCargasBase] = useState<{ ed: unknown; datos: CargasBase } | null>(null);
  const grupoBase = useRef<THREE.Group | null>(null);
  useEffect(() => {
    if (!casoBase || !ed || cargasBase?.ed === ed) return;
    const edC = useCimentacionStore.getState().edificioCim;
    const huellas = Object.fromEntries(columnasBase(edC ?? ed, edC ? {} : offsets).map((q) => [q.c.id, q.huella])) as Record<string, [number, number][]>;
    backend.cimentacionCargasBase(huellas).then((datos) => setCargasBase({ ed, datos }))
      .catch((e) => { useBeamStore.getState().setMensaje(`No se pudieron leer las fuerzas de la base: ${e instanceof Error ? e.message : String(e)}`); setCasoBase(""); });
  }, [casoBase, ed]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    if (grupoBase.current) { c.scene.remove(grupoBase.current); liberar(grupoBase.current); grupoBase.current = null; }
    if (casoBase && ed && cargasBase?.ed === ed) {
      grupoBase.current = grupoFuerzasBase(cargasBase.datos, casoBase, baseEdificio(ed).z);
      c.scene.add(grupoBase.current);
    }
    c.invalidar();
  }, [casoBase, cargasBase, ed]);
  const sumaBase = casoBase && cargasBase?.ed === ed
    ? cargasBase.datos.elementos.reduce((t, e) => { const v = e.casos[casoBase] ?? []; return [t[0] + (v[0] ?? 0), t[1] + (v[1] ?? 0), t[2] + (v[2] ?? 0)]; }, [0, 0, 0]) : null;
  const sinFuerzas = !!sumaBase && !!casoBase && !cargasBase!.datos.elementos.some((e) => (e.casos[casoBase] ?? []).some((x) => Math.abs(x) > 1e-6));
  const sinSigno = !sinFuerzas && (casoBase === "SX" || casoBase === "SY") && cargasBase?.ed === ed && !cargasBase.datos.sismo_con_signo[casoBase];

  /** Resalta la viga bajo el cursor y la viga activa manteniendo la geometría sólida 3D. */
  function recolorear() {
    const c = ctx.current;
    if (!c?.grupo) return;
    const pal = paletaEfectiva(tema, paletaColores, coloresPersonal);
    c.grupo.children.forEach((o) => {
      const idEl = o.userData.idElemento as string | undefined;
      if (idEl) ((o as THREE.Mesh).material as THREE.MeshLambertMaterial).color.setHex(idEl === elementoActivo ? pal.activa : o.userData.colorBase as number);
      const id = o.userData.idViga as string | undefined;
      if (!id) return;
      const esHover = modo === "vigas" && id === hover;
      const esActiva = modo === "vigas" && id === activa;
      const resaltada = esHover || esActiva;
      const mat = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | THREE.LineBasicMaterial;
      mat.color.setHex(esHover ? pal.hover : esActiva ? pal.activa : (o.userData.colorBase as number | undefined) ?? pal.viga);
      // Modo transparente: la viga resaltada se ve opaca para destacarla
      // con el armado visible la viga resaltada sigue translúcida para no ocultar su acero
      const opac = (resaltada && !verArmado) || !translucido || o.userData.barra ? 1 : OPACIDAD_TRANSPARENTE.viga;
      mat.transparent = opac < 1;
      mat.opacity = opac;
      if ("emissive" in mat) {
        mat.emissive.setHex(esActiva ? 0x0284c7 : esHover ? 0x0891b2 : 0x000000);
        mat.emissiveIntensity = esActiva ? 0.24 : esHover ? 0.16 : 0;
        mat.depthWrite = opac >= 1;
        mat.polygonOffsetFactor = resaltada ? -1 : 1;
        mat.polygonOffsetUnits = resaltada ? -1 : 1;
      }
      mat.needsUpdate = true;
      o.children.forEach((ch) => {
        if (ch.userData.esBorde) {
          const bMat = (ch as THREE.LineSegments).material as THREE.LineBasicMaterial;
          bMat.color.setHex(resaltada ? pal.activaBorde : pal.borde);
          bMat.opacity = resaltada ? 1 : 0.72;
        }
      });
    });
  }
  useEffect(recolorear, [hover, activa, tema, ext, translucido, verArmado, paletaColores, coloresPersonal, modo, elementoActivo]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="absolute inset-0 flex flex-col">
    <div ref={host} className="relative min-h-0 flex-1 overflow-hidden">
      <ViewCube mando={mando} />
      {sumaBase && (
        <div className="absolute left-1.5 top-1.5 z-10 rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-1 text-[10px] leading-[14px] text-[var(--sb-text)] shadow-sm">
          <div className="font-semibold">Fuerzas sobre la cimentación · {casoBase}</div>
          <div>ΣFx = {sumaBase[0].toFixed(1)} · ΣFy = {sumaBase[1].toFixed(1)} · ΣFz = {sumaBase[2].toFixed(1)} tonf</div>
          <div className="flex gap-2">
            {([["compresión", COLOR_BASE.compresion], ["tracción", COLOR_BASE.traccion], ["V", COLOR_BASE.cortante], ["M ⇉", COLOR_BASE.momento]] as const).map(([t, c]) => (
              <span key={t} className="flex items-center gap-1"><span className="inline-block h-[3px] w-[12px] rounded-full" style={{ background: css(c) }} />{t}</span>
            ))}
          </div>
          {sinFuerzas && <div className="text-[var(--sb-fail)]">{casoBase} sin fuerzas: el caso asignado está vacío en ETABS; reimporte</div>}
          {sinSigno && <div className="text-[var(--sb-fail)]">{casoBase} sin signo (espectral en valor absoluto): reimporte de ETABS</div>}
        </div>
      )}
      <LeyendaDiametros diametros={diametros} />
      {ed && (armado3D.vigas || armado3D.columnas || vis.armadoPlacas) && (
        <AvisoArmado vigas={armado3D.vigas ? {
          total: ed.vigas.length, disenadas: ed.vigas.filter((v) => disenosVigas[v.id_viga]).length, fallan: fallan.vigas.size,
          ocupado: ocupadoVigas, disenar: () => void useBeamStore.getState().disenarFaltantes(), boton: "Diseñar faltantes",
        } : null} columnas={armado3D.columnas ? {
          // Las de confinamiento de albañilería las diseña E.070: no cuentan aquí
          ...(() => { const conf = idsConfinamiento(), cols = ed.columnas.filter((c) => !conf.has(c.id));
            return { total: cols.length, disenadas: cols.filter((c) => armadoColumnas[c.id]).length }; })(),
          fallan: fallan.columnas.size, ocupado: ocupadoColumnas, boton: "Diseñar todas", disenar: () => void disenarColumnas(),
        } : null} placas={vis.armadoPlacas ? (() => {
          // Piers del modelo (nivel|etiqueta) de concreto; diseñadas: las que tienen resultado vigente
          const piers = new Set(ed.placas.filter((p) => p.material !== "albanileria" && p.nivel).map((p) => `${p.nivel}|${p.label}`));
          const vigentes = new Set(vigentesMuro.split("\n"));
          return {
            total: piers.size, disenadas: [...piers].filter((k) => vigentes.has(k)).length, fallan: [...piers].filter((k) => placasMalas.has(k)).length, ocupado: ocupadoMuros, boton: "Diseñar todas",
            disenar: () => void useMuroStore.getState().disenarTodas().then((m) => { if (m) useBeamStore.setState({ mensaje: m }); })
              .catch((e: unknown) => useBeamStore.setState({ mensaje: e instanceof Error ? e.message : String(e) })),
          };
        })() : null} verFallas={verFallas} />
      )}
      {ficha && (
        <div className="pointer-events-none absolute z-10 whitespace-pre rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] px-1.5 py-1 text-[10px] leading-[14px] text-[var(--sb-text)] shadow-md"
             style={{ left: ficha.x + 14, top: ficha.y + 12 }}>
          <span className="font-semibold">{ficha.texto.split("\n")[0]}</span>
          {ficha.texto.includes("\n") && `\n${ficha.texto.split("\n").slice(1).join("\n")}`}
        </div>
      )}
    </div>
    {/* Cinta de opciones de la vista 3D: cámara, plano de trabajo, aislar y filtro; la caja de sección, al final */}
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      <label className="flex items-center gap-1 px-0.5" title="Tipo de cámara">
        <Camera size={12} strokeWidth={1.6} />
        <select className="sb-input h-[18px] text-[10.5px]" value={ortografica ? "orto" : "persp"}
                onChange={(e) => elegirProyeccion(e.target.value === "orto")}>
          <option value="persp">Perspectiva</option>
          <option value="orto">Ortográfica</option>
        </select>
      </label>
      <Separador />
      <BotonHerramienta titulo={`Plano de trabajo (${nivel})`} activo={vis.plano !== false}
                        onClick={() => idVista && toggleVisibleVista(idVista, "plano")}>
        <span className="flex items-center gap-1 px-0.5"><IcoPlanoTrabajo size={13} />Plano</span>
      </BotonHerramienta>
      <BotonHerramienta titulo="Etiquetas «NIVEL» con el nombre de cada piso del modelo" activo={vis.etNiveles !== false}
                        onClick={() => idVista && toggleVisibleVista(idVista, "etNiveles")}>
        <span className="flex items-center gap-1 px-0.5"><IcoNivelMarca size={13} />Niveles</span>
      </BotonHerramienta>
      <BotonHerramienta titulo="Vista realista" activo={realista}
                        onClick={() => idVista && toggleVisibleVista(idVista, "realista")}>
        <span className="flex items-center gap-1 px-0.5"><IcoRealista size={13} />Realista</span>
      </BotonHerramienta>
      {modo === "cimentacion" && <label className="flex items-center gap-1 px-0.5" title="Fuerzas de cada columna y placa sobre la cimentación en un caso, como entran al FEM: P, V y M">
        Base
        <select className="sb-input h-[19px] text-[10.5px]" value={casoBase} onChange={(e) => setCasoBase(e.target.value as CasoBase | "")}>
          <option value="">—</option>
          {(["CM", "CV", "SX", "SY"] as const).map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </label>}
      <Separador />
      <BotonHerramienta titulo={aislar === "no" ? `Aislar el piso ${nivel} y sus columnas (el nivel de la planta)` : "Quitar el aislamiento: ver todo el modelo"}
                        activo={aislar !== "no"} onClick={() => setAislar(aislar === "no" ? "piso_columnas" : "no")}>
        <span className="flex items-center gap-1 px-0.5"><IcoAislar size={13} />Aislar</span>
      </BotonHerramienta>
      <div ref={cintaFiltro} className="relative">
        <BotonHerramienta titulo="Filtro de materiales y de secciones" activo={menuFiltro || ocultos.materiales.length + ocultos.secciones.length > 0}
                          onClick={() => setMenuFiltro((v) => !v)}>
          <span className="flex items-center gap-1 px-0.5"><Filter size={12} strokeWidth={1.6} />Filtro{ocultos.materiales.length + ocultos.secciones.length > 0 ? ` (${ocultos.materiales.length + ocultos.secciones.length})` : ""}</span>
        </BotonHerramienta>
        {menuFiltro && (
          <div className="sb-scroll absolute bottom-full right-0 z-30 mb-1 max-h-[300px] w-[230px] overflow-y-auto rounded-[4px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] p-1.5 text-[10.5px] shadow-xl">
            <div className="mb-1 flex items-center justify-between">
              <span className="font-semibold">Materiales</span>
              <button type="button" className="text-[var(--sb-brand)] hover:underline" onClick={() => setOcultos(SIN_OCULTOS)}>Mostrar todo</button>
            </div>
            {catalogo.materiales.map((m) => (
              <label key={m.id} className="flex cursor-pointer items-center gap-1.5 py-[2px] hover:bg-[var(--sb-hover-ui)]">
                <input type="checkbox" className="sb-check" checked={!ocultos.materiales.includes(m.id)}
                       onChange={() => setOcultos((o) => ({ ...o, materiales: o.materiales.includes(m.id) ? o.materiales.filter((q) => q !== m.id) : [...o.materiales, m.id] }))} />{m.texto}
              </label>
            ))}
            {["Columnas", "Vigas", "Muros"].map((grupo) => {
              const lista = catalogo.secciones.filter((q) => q.grupo === grupo);
              return lista.length === 0 ? null : (
                <div key={grupo}>
                  <div className="mb-0.5 mt-1.5 font-semibold">Secciones · {grupo}</div>
                  {lista.map((q) => (
                    <label key={q.id} className="flex cursor-pointer items-center gap-1.5 py-[2px] hover:bg-[var(--sb-hover-ui)]">
                      <input type="checkbox" className="sb-check" checked={!ocultos.secciones.includes(q.id)}
                             onChange={() => setOcultos((o) => ({ ...o, secciones: o.secciones.includes(q.id) ? o.secciones.filter((x) => x !== q.id) : [...o.secciones, q.id] }))} />{q.texto}
                    </label>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="flex-1" />
      <BotonHerramienta titulo="Caja de sección" activo={!!caja}
                        onClick={() => (caja ? idVista && setCajaVista(idVista, null) : ajustarCaja())}>
        <span className="flex items-center gap-1 px-0.5"><IcoCajaSeccion size={13} />Caja de sección</span>
      </BotonHerramienta>
      <BotonHerramienta titulo="Ajustar la caja a todo el modelo" deshabilitado={!caja} onClick={ajustarCaja}>Ajustar</BotonHerramienta>
    </div>
    </div>
  );
}
