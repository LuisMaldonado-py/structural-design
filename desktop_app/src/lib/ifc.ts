// Exportación IFC 4 (STEP, ISO 10303-21) del edificio con su armado, sin dependencias externas.
//
// Estructura: IfcProject → IfcSite → IfcBuilding → IfcBuildingStorey (base y uno por nivel) e IfcGrid, con columnas (IfcColumn),
// vigas (IfcBeam), muros (IfcWall) y losas (IfcSlab) extruidos; cada barra y estribo del diseño es un
// IfcReinforcingBar (IfcSweptDiskSolid) agregado a su columna o a su pórtico. Cada pórtico es un IfcElementAssembly
// con un IfcBeam por pieza física (modeloFisico.ts: de cara a cara de columnas, muros y vigas que la reciben, igual que la
// planta y la vista 3D) y eje (Axis) analítico. Los muros van con su contorno unido en los encuentros. Unidades: m. Propiedades estándar (Pset_*, Qto_*) y de diseño en «STRUCTURAL DESIGN» (armado, estribos, D/C, estado).

import { backend } from "../api/backend";
import { recalcularCapacidad } from "../engine/capacidad";
import { TABLA_ACEROS, varillaDeDb } from "../engine/aceros";
import { useBeamStore } from "../store/useBeamStore";
import { estadoColumna, useColumnStore } from "../store/useColumnStore";
import type { Columna, Edificio, OffsetApoyo } from "../types/beamDTO";
import { refuerzoCimentacion, refuerzoEdificio, type P3, type Refuerzo3D } from "./armado3d";
import { diametro3D } from "./coloresSeccion";
import { losasFisicas, refuerzoLosas } from "./losas3d";
import { datosLosas3D, useLosaStore } from "../store/useLosaStore";
import { columnaFisica, extensionPlanta, franjasMuro, perfilColumna, rectSegmento, topeColumna } from "./geometria";
import { areaPoligono, modeloFisico, type PiezaViga } from "./modeloFisico";
import { apoyosBase, baseEdificio, columnasBase, cotasCim3D, piezasVigaCimentacion, placasBase, poligonoCaja, type ApoyoBase } from "./cimentacion";
import { NOMBRE_TIPO_ZAPATA, resultadoVigente, useCimentacionStore } from "../store/useCimentacionStore";
import { vigaVerifica } from "./verificaciones";
import { sistemaDeViga } from "./sistemaViga";

const ALFABETO = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";

/**
 * GlobalId IFC estable: 128 bits (FNV-1a) de la clave lógica del objeto, en 22 caracteres (base 64 del estándar).
 * El mismo modelo exportado de nuevo conserva sus identificadores, y los programas BIM reconocen los elementos al recargar el vínculo.
 */
function guidDe(clave: string): string {
  const MASCARA = (1n << 128n) - 1n, PRIMO = 0x0000000001000000000000000000013bn;
  let n = 0x6c62272e07bb014262b821756295c58dn;
  for (const ch of clave) { n ^= BigInt(ch.codePointAt(0)!); n = (n * PRIMO) & MASCARA; }
  let s = "";
  for (let i = 0; i < 22; i++) { s = ALFABETO[Number(n & 63n)] + s; n >>= 6n; }
  return s;
}

/** Generador de GlobalId por modelo; si una clave se repite, la numera para que nunca haya dos iguales. */
function guidsEstables(modelo: string): (...partes: (string | number)[]) => string {
  const usados = new Map<string, number>();
  return (...partes) => {
    const clave = [modelo, ...partes].join("|");
    const k = usados.get(clave) ?? 0;
    usados.set(clave, k + 1);
    return guidDe(k ? `${clave}|${k}` : clave);
  };
}

/** Cadena STEP: comillas dobladas y caracteres no ASCII como \X2\hhhh\X0\. */
function txt(s: string | null | undefined): string {
  if (s == null) return "$";
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === "'") out += "''";
    else if (ch === "\\") out += "\\\\";
    else if (c >= 32 && c < 127) out += ch;
    else out += `\\X2\\${c.toString(16).toUpperCase().padStart(4, "0")}\\X0\\`;
  }
  return `'${out}'`;
}

/** Real STEP (siempre con punto decimal). */
function r(v: number): string {
  const s = (Math.abs(v) < 1e-9 ? 0 : v).toFixed(5).replace(/0+$/, "");
  return s.endsWith(".") ? s : s.includes(".") ? s : `${s}.`;
}

class EscritorIFC {
  private lineas: string[] = [];
  private n = 0;

  add(entidad: string): string {
    this.n += 1;
    this.lineas.push(`#${this.n}=${entidad};`);
    return `#${this.n}`;
  }

  punto(p: P3 | [number, number]): string {
    return this.add(`IFCCARTESIANPOINT((${p.map(r).join(",")}))`);
  }

  dir(d: P3 | [number, number]): string {
    return this.add(`IFCDIRECTION((${d.map(r).join(",")}))`);
  }

  ejes(origen: P3, eje?: P3, refX?: P3): string {
    return this.add(`IFCAXIS2PLACEMENT3D(${this.punto(origen)},${eje ? this.dir(eje) : "$"},${refX ? this.dir(refX) : "$"})`);
  }

  texto(nombre: string, cabecera: { fecha: string; archivo: string }): string {
    return [
      "ISO-10303-21;", "HEADER;",
      "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
      `FILE_NAME(${txt(cabecera.archivo)},'${cabecera.fecha}',(${txt("STRUCTURAL DESIGN")}),(''),${txt("STRUCTURAL DESIGN")},${txt("STRUCTURAL DESIGN - " + nombre)},'');`,
      "FILE_SCHEMA(('IFC4'));", "ENDSEC;", "DATA;", ...this.lineas, "ENDSEC;", "END-ISO-10303-21;", "",
    ].join("\n");
  }
}

/** Perfil de la columna (m, ejes locales): círculo o el contorno real de geometria.perfilColumna. */
const perfilIFC = (c: Columna): [number, number][] | { radio: number } =>
  c.forma === "C" && c.dims?.D ? { radio: c.dims.D / 200 } : perfilColumna(c);

/** Plano de un polígono 3D: origen, normal hacia arriba, eje X en el plano y contorno en esos ejes. */
function planoLosa(pts: P3[]): { origen: P3; normal: P3; ejeX: P3; perfil: [number, number][] } {
  const n = [0, 0, 0];
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    n[0] += (p[1] - q[1]) * (p[2] + q[2]);
    n[1] += (p[2] - q[2]) * (p[0] + q[0]);
    n[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  const signo = n[2] < 0 ? -1 : 1, largo = Math.hypot(n[0], n[1], n[2]) || 1;
  const normal = n.map((v) => (signo * v) / largo) as P3;
  const origen = pts[0];
  const lado = pts.map((p) => [p[0] - origen[0], p[1] - origen[1], p[2] - origen[2]] as P3).find((d) => Math.hypot(d[0], d[1], d[2]) > 1e-6) ?? [1, 0, 0];
  const lx = Math.hypot(lado[0], lado[1], lado[2]);
  const ejeX = lado.map((v) => v / lx) as P3;
  const ejeY: P3 = [normal[1] * ejeX[2] - normal[2] * ejeX[1], normal[2] * ejeX[0] - normal[0] * ejeX[2], normal[0] * ejeX[1] - normal[1] * ejeX[0]];
  const punto = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const perfil = pts.map((p) => {
    const d: P3 = [p[0] - origen[0], p[1] - origen[1], p[2] - origen[2]];
    return [punto(d, ejeX), punto(d, ejeY)] as [number, number];
  });
  return { origen, normal, ejeX, perfil };
}

export interface ResumenIFC { contenido: string; elementos: number; barras: number; vigasArmadas: number; columnasArmadas: number }

const kgfCm2APa = (v: number) => v * 98066.5;

interface PisoIFC { id: string; pl: string; elementos: string[]; elev: number }

/** Genera el IFC del edificio con el armado de las vigas y columnas diseñadas. */
export function generarIFC(ed: Edificio, refuerzo: Refuerzo3D[], offsets: Record<string, OffsetApoyo>,
                           props: { vigas: Record<string, Record<string, string | number>>; columnas: Record<string, Record<string, string | number>> }): ResumenIFC {
  const w = new EscritorIFC();
  const guid = guidsEstables(ed.nombre);
  const origen: P3 = [0, 0, 0];
  // Unidades y contexto
  const unidades = w.add(`IFCUNITASSIGNMENT((${[
    w.add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)"), w.add("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)"),
    w.add("IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)"), w.add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)"),
    w.add("IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.)"), w.add("IFCSIUNIT(*,.PRESSUREUNIT.,$,.PASCAL.)"),
  ].join(",")}))`);
  const contexto = w.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${w.ejes(origen)},$)`);
  const cuerpo = w.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${contexto},$,.MODEL_VIEW.,$)`);
  const ctxEje = w.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,${contexto},$,.GRAPH_VIEW.,$)`);
  const ctxPlanta = w.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('FootPrint','Model',*,*,*,*,${contexto},$,.MODEL_VIEW.,$)`);
  const proyecto = w.add(`IFCPROJECT('${guid("Proyecto")}',$,${txt(ed.nombre)},${txt("Diseño E.060 / ACI 318 - STRUCTURAL DESIGN")},$,$,$,(${contexto}),${unidades})`);
  const lugar = (rel?: string, z = 0) => w.add(`IFCLOCALPLACEMENT(${rel ?? "$"},${w.ejes([0, 0, z])})`);
  const plSitio = lugar(), plEdif = lugar(plSitio);
  const sitio = w.add(`IFCSITE('${guid("Sitio")}',$,'Terreno',$,$,${plSitio},$,$,.ELEMENT.,$,$,$,$,$)`);
  const edificio = w.add(`IFCBUILDING('${guid("Edificio")}',$,${txt(ed.nombre)},$,$,${plEdif},$,$,.ELEMENT.,$,$,$)`);
  w.add(`IFCRELAGGREGATES('${guid("Rel", "Proyecto")}',$,$,$,${proyecto},(${sitio}))`);
  w.add(`IFCRELAGGREGATES('${guid("Rel", "Sitio")}',$,$,$,${sitio},(${edificio}))`);

  // Niveles: cada piso está en la cara superior de su losa y se añade la base del edificio.
  // Vigas y losas pertenecen al nivel de su cara superior; columnas y muros, al nivel de su base.
  const crearPiso = (nombre: string, elev: number): PisoIFC => {
    const pl = lugar(plEdif, elev);
    return { id: w.add(`IFCBUILDINGSTOREY('${guid("Nivel", nombre)}',$,${txt(nombre)},$,$,${pl},$,$,.ELEMENT.,${r(elev)})`), pl, elementos: [], elev };
  };
  const orden = [...ed.niveles].sort((a, b) => a.z - b.z);
  const base = crearPiso("Base", Math.min(...orden.map((n) => n.z - n.altura)));
  const pisos = new Map<string, PisoIFC>(orden.map((n) => [n.nombre, crearPiso(n.nombre, n.z)]));
  const todosPisos = [base, ...pisos.values()];
  const pisoBaseDe = (n: { z: number; altura: number }): PisoIFC => {
    const z0 = n.z - n.altura;
    return todosPisos.filter((p) => p.elev <= z0 + 0.01).reduce((a, p) => (p.elev > a.elev ? p : a), base);
  };
  w.add(`IFCRELAGGREGATES('${guid("Rel", "Edificio")}',$,$,$,${edificio},(${todosPisos.map((p) => p.id).join(",")}))`);

  // Materiales: un concreto y un acero por cada resistencia del modelo
  const materiales = new Map<string, { id: string; objetos: string[] }>();
  const material = (clave: string, nombre: string, categoria: string, pset: string, prop: string, pa: number) => {
    let m = materiales.get(clave);
    if (!m) {
      const id = w.add(`IFCMATERIAL(${txt(nombre)},$,'${categoria}')`);
      w.add(`IFCMATERIALPROPERTIES('${pset}',$,(${w.add(`IFCPROPERTYSINGLEVALUE('${prop}',$,IFCPRESSUREMEASURE(${r(pa)}),$)`)}),${id})`);
      m = { id, objetos: [] };
      materiales.set(clave, m);
    }
    return m;
  };
  const concreto = (fc: number, el: string) =>
    material(`c${fc}`, `Concreto f'c = ${fc} kgf/cm²`, "Concrete", "Pset_MaterialConcrete", "CompressiveStrength", kgfCm2APa(fc)).objetos.push(el);
  const acero = (fy: number, el: string) =>
    material(`a${fy}`, `Acero de refuerzo fy = ${fy} kgf/cm²`, "Steel", "Pset_MaterialSteel", "YieldStress", kgfCm2APa(fy)).objetos.push(el);
  // Muros y losas no traen f'c en el modelo: toman el de referencia del edificio
  const fcRef = ed.vigas[0]?.viga.tramos[0]?.fc || ed.columnas.find((c) => c.fc)?.fc || 210;
  const fyPor = new Map<string, number>([
    ...ed.vigas.map((v) => [v.id_viga, v.viga.tramos[0]?.fy || 4200] as [string, number]),
    ...ed.columnas.map((c) => [c.id, c.fy || 4200] as [string, number]),
  ]);

  const forma = (solidos: string[], tipo = "SweptSolid", extras: string[] = []) =>
    w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${[w.add(`IFCSHAPEREPRESENTATION(${cuerpo},'Body','${tipo}',(${solidos.join(",")}))`), ...extras].join(",")}))`);
  const extrusion = (perfil: string, pos: string, prof: number) => w.add(`IFCEXTRUDEDAREASOLID(${perfil},${pos},${w.dir([0, 0, 1])},${r(prof)})`);
  const poligonal = (pts: [number, number][]) =>
    w.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${w.add(`IFCPOLYLINE((${[...pts, pts[0]].map((p) => w.punto(p)).join(",")}))`)})`);
  /** Conjunto de propiedades y su relación; los valores van ya en sintaxis STEP. */
  const psetCrudo = (objeto: string, nombre: string, valores: [string, string][]) => {
    if (!valores.length) return;
    const pr = valores.map(([k, v]) => w.add(`IFCPROPERTYSINGLEVALUE(${txt(k)},$,${v},$)`));
    const ps = w.add(`IFCPROPERTYSET('${guid("Pset", nombre, objeto)}',$,${txt(nombre)},$,(${pr.join(",")}))`);
    w.add(`IFCRELDEFINESBYPROPERTIES('${guid("RelPset", nombre, objeto)}',$,$,$,(${objeto}),${ps})`);
  };
  const pset = (objeto: string, valores: Record<string, string | number>, nombre = "STRUCTURAL DESIGN") =>
    psetCrudo(objeto, nombre, Object.entries(valores).map(([k, v]) => [k, typeof v === "number" ? `IFCREAL(${r(v)})` : `IFCTEXT(${txt(v)})`]));
  /** Propiedades comunes del estándar: lo que reconocen los visores IFC. */
  const comunes = (objeto: string, nombre: string, referencia: string, extra: [string, string][] = []) =>
    psetCrudo(objeto, nombre, [["Reference", `IFCIDENTIFIER(${txt(referencia)})`], ["LoadBearing", "IFCBOOLEAN(.T.)"], ...extra]);
  /** Cantidades base: [tipo L, A o V, nombre, valor]. */
  const cantidades = (objeto: string, nombre: string, q: ["L" | "A" | "V", string, number][]) => {
    const ent = { L: "IFCQUANTITYLENGTH", A: "IFCQUANTITYAREA", V: "IFCQUANTITYVOLUME" };
    const qs = q.map(([t, n, v]) => w.add(`${ent[t]}(${txt(n)},$,$,${r(v)},$)`));
    const eq = w.add(`IFCELEMENTQUANTITY('${guid("Qto", nombre, objeto)}',$,${txt(nombre)},$,'BaseQuantities',(${qs.join(",")}))`);
    w.add(`IFCRELDEFINESBYPROPERTIES('${guid("RelQto", nombre, objeto)}',$,$,$,(${objeto}),${eq})`);
  };

  const anfitriones = new Map<string, string>();      // id del elemento → entidad IFC (para agregar su armado)
  const porAnfitrion = new Map<string, string[]>();   // entidad IFC → partes que agrega (tramos y barras)
  const off = (id: string) => offsets[id] ?? { dx: 0, dy: 0 };
  let nConcreto = 0;

  // Ejes del proyecto
  const ext = extensionPlanta(ed);
  const margen = 1.5;
  const ejeGrid = (e: Edificio["ejes"][number]) => {
    const curva = e.orientacion === "X"
      ? w.add(`IFCPOLYLINE((${w.punto([e.coordenada, ext.y0 - margen])},${w.punto([e.coordenada, ext.y1 + margen])}))`)
      : w.add(`IFCPOLYLINE((${w.punto([ext.x0 - margen, e.coordenada])},${w.punto([ext.x1 + margen, e.coordenada])}))`);
    return { curva, eje: w.add(`IFCGRIDAXIS(${txt(e.nombre)},${curva},.T.)`) };
  };
  const ejesU = ed.ejes.filter((e) => e.orientacion === "X").map(ejeGrid), ejesV = ed.ejes.filter((e) => e.orientacion !== "X").map(ejeGrid);
  if (ejesU.length && ejesV.length) {
    const curvas = w.add(`IFCGEOMETRICCURVESET((${[...ejesU, ...ejesV].map((a) => a.curva).join(",")}))`);
    const rep = w.add(`IFCSHAPEREPRESENTATION(${ctxPlanta},'FootPrint','GeometricCurveSet',(${curvas}))`);
    base.elementos.push(w.add(`IFCGRID('${guid("Ejes")}',$,'Ejes',$,$,${lugar(base.pl)},${w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${rep}))`)},` +
      `(${ejesU.map((a) => a.eje).join(",")}),(${ejesV.map((a) => a.eje).join(",")}),$,$)`));
  }

  // Columnas y placas del primer piso desde la cara de su zapata o viga de cimentación (como la vista 3D)
  const apoyos = apoyosBase(useCimentacionStore.getState(), ed, offsets), nivelBase = baseEdificio(ed).nivel;
  orden.forEach((n) => {
    const piso = pisos.get(n.nombre)!;
    const pisoBase = pisoBaseDe(n);
    const z0Rel = n.z - n.altura - pisoBase.elev;
    /** Arranque (relativo a su piso) y altura de un elemento vertical: con su apoyo en el primer piso. */
    const tramo = (ap: ApoyoBase | undefined, zt = n.z): [number, number] =>
      (n.nombre === nivelBase && ap ? [ap.cara - pisoBase.elev, zt - ap.cara] : [z0Rel, n.altura - (n.z - zt)]);
    // Columnas
    ed.columnas.filter((c) => c.nivel == null || c.nivel === n.nombre).forEach((c) => {
      const cf = columnaFisica(c, off(c.id)), a = ((c.angulo ?? 0) * Math.PI) / 180;   // punto de inserción y movimiento en planta
      const [zc, alto] = tramo(apoyos.columnas[c.id], topeColumna(c, n.z));
      const pos = w.ejes([cf.x, cf.y, zc], [0, 0, 1], [Math.cos(a), Math.sin(a), 0]);
      const pf = perfilIFC(c);
      const perfil = "radio" in pf
        ? w.add(`IFCCIRCLEPROFILEDEF(.AREA.,$,${w.add(`IFCAXIS2PLACEMENT2D(${w.punto([0, 0])},$)`)},${r(pf.radio)})`)
        : poligonal(pf);
      const el = w.add(`IFCCOLUMN('${guid("Columna", c.id, n.nombre)}',$,${txt(`${c.label} ${n.nombre}`)},${txt(c.seccion || "")},$,${lugar(pisoBase.pl)},` +
        `${forma([extrusion(perfil, pos, alto)])},${txt(c.id)},.COLUMN.)`);
      pisoBase.elementos.push(el);
      concreto(c.fc || fcRef, el);
      nConcreto += 1;
      const area = "radio" in pf ? Math.PI * pf.radio ** 2 : areaPoligono(pf);
      comunes(el, "Pset_ColumnCommon", c.seccion || c.label);
      cantidades(el, "Qto_ColumnBaseQuantities", [["L", "Length", alto], ["A", "CrossSectionArea", area], ["V", "GrossVolume", area * alto]]);
      if (c.nivel != null || ed.niveles.length === 1) anfitriones.set(c.id, el);
      const pc = props.columnas[c.id];
      if (pc) pset(el, pc);
    });
    // Geometría física del nivel (la misma de la planta y la vista 3D): vigas cortadas en las caras de lo que las
    // recibe y muros unidos en sus encuentros
    const fisico = modeloFisico(ed, n.nombre, offsets);
    // Vigas (diseñables y secundarias): el volumen es la pieza física, con la cara superior en el nivel; el eje
    // (representación Axis) es el analítico, de apoyo a apoyo o de nudo a nudo
    const viga = (id: string, nombre: string, q: PiezaViga, fc: number) => {
      const area = areaPoligono(q.poligono);
      if (area < 1e-6) return null;
      const extras = [w.add(`IFCSHAPEREPRESENTATION(${ctxEje},'Axis','Curve3D',(${w.add(`IFCPOLYLINE((${w.punto([q.eje[0], q.eje[1], 0])},${w.punto([q.eje[2], q.eje[3], 0])}))`)}))`)];
      // Cartela: cada parte, extruida bajo la cara superior y cortada por el plano de su fondo
      const partes = (q.franjas ?? []).map((f) => {
        const [x, y] = f.pts[0], z = f.cota(x, y), gx = f.cota(x + 1, y) - z, gy = f.cota(x, y + 1) - z, m = Math.hypot(gx, gy, 1);
        const plano = w.add(`IFCPLANE(${w.ejes([x, y, q.dz + z], [-gx / m, -gy / m, 1 / m])})`);
        return w.add(`IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,${extrusion(poligonal(f.pts as [number, number][]), w.ejes([0, 0, q.dz - q.h - 0.1]), q.h + 0.1)},${w.add(`IFCHALFSPACESOLID(${plano},.T.)`)})`);
      });
      const volumen = q.franjas?.length ? q.franjas.reduce((s, f) => s - areaPoligono(f.pts) * (f.pts.reduce((t, [x, y]) => t + f.cota(x, y), 0) / f.pts.length), 0) : area * q.h;
      const el = w.add(`IFCBEAM('${guid("Viga", id)}',$,${txt(nombre)},${txt(q.seccion)},$,${lugar(piso.pl)},` +
        `${partes.length ? forma(partes, "Clipping", extras) : forma([extrusion(poligonal(q.poligono), w.ejes([0, 0, q.dz - q.h]), q.h)], "SweptSolid", extras)},${txt(id)},.BEAM.)`);
      concreto(fc, el);
      nConcreto += 1;
      comunes(el, "Pset_BeamCommon", q.seccion, [["Span", `IFCPOSITIVELENGTHMEASURE(${r(q.largo)})`]]);
      cantidades(el, "Qto_BeamBaseQuantities", [["L", "Length", q.largo], ["A", "CrossSectionArea", q.b * q.h], ["V", "GrossVolume", volumen]]);
      return el;
    };
    ed.vigas.filter((v) => v.nivel === n.nombre).forEach((v) => {
      // Un elemento por pieza (normalmente una por tramo, de cara a cara); el pórtico los agrupa con su acero
      const piezas = fisico.vigas.filter((q) => q.tipo === "portico" && q.id === v.id_viga);
      const tramos = piezas.flatMap((q, k) => {
        const t = v.viga.tramos[q.tramo ?? 0];
        const delTramo = piezas.filter((x) => x.tramo === q.tramo);
        const sufijo = delTramo.length > 1 ? `-${delTramo.indexOf(q) + 1}` : "";
        const el = viga(`${v.id_viga}-T${(q.tramo ?? k) + 1}${sufijo}`, `${v.label} T${(q.tramo ?? k) + 1}${sufijo}`, q, t?.fc || fcRef);
        return el ? [el] : [];
      });
      if (!tramos.length) return;
      const portico = w.add(`IFCELEMENTASSEMBLY('${guid("Portico", v.id_viga)}',$,${txt(v.label)},$,$,${lugar(piso.pl)},$,${txt(v.id_viga)},.NOTDEFINED.,.RIGID_FRAME.)`);
      piso.elementos.push(portico);
      porAnfitrion.set(portico, tramos);
      anfitriones.set(v.id_viga, portico);
      const pv = props.vigas[v.id_viga];
      if (pv) pset(portico, pv);
    });
    fisico.vigas.filter((q) => q.tipo === "secundaria").forEach((q, _k, todas) => {
      const delMismo = todas.filter((x) => x.id === q.id);
      const sufijo = delMismo.length > 1 ? `-${delMismo.indexOf(q) + 1}` : "";
      const el = viga(`${q.id}${sufijo}`, `${q.label}${sufijo}`, q, fcRef);
      if (el) piso.elementos.push(el);
    });
    // Muros: contorno unido en sus encuentros y completado hasta la cara de las vigas que llegan a sus extremos
    ed.placas.filter((p) => p.nivel == null || p.nivel === n.nombre).forEach((p) => {
      // Los muros no se mueven: ETABS numera barras y áreas por separado y su id puede repetir el de una columna
      const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
      if (L < 1e-3) return;
      const contornoMuro = (fisico.muros.contornos.get(p.id) ?? rectSegmento(p.x1, p.y1, p.x2, p.y2, p.espesor)) as [number, number][];
      const franjas = franjasMuro(p, contornoMuro);
      const area = areaPoligono(contornoMuro);
      const [zm, alto] = tramo(p.material !== "albanileria" ? apoyos.placas[p.label] : undefined, franjas.length ? Math.max(...p.tope!.map((t) => t[1])) : n.z);
      // Borde superior inclinado: cada tramo recto, extruido y cortado por su plano
      const solidos = franjas.map((f) => {
        const [x, y] = f.pts[0], z = f.cota(x, y), gx = f.cota(x + 1, y) - z, gy = f.cota(x, y + 1) - z, m = Math.hypot(gx, gy, 1);
        const zMax = Math.max(...f.pts.map((q) => f.cota(q[0], q[1]))) - pisoBase.elev;
        const plano = w.add(`IFCPLANE(${w.ejes([x, y, z - pisoBase.elev], [-gx / m, -gy / m, 1 / m])})`);
        return w.add(`IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,${extrusion(poligonal(f.pts as [number, number][]), w.ejes([0, 0, zm]), zMax - zm + 0.1)},${w.add(`IFCHALFSPACESOLID(${plano},.F.)`)})`);
      });
      const volumen = franjas.length ? franjas.reduce((s, f) => s + areaPoligono(f.pts) * Math.max(0, f.pts.reduce((q, [x, y]) => q + f.cota(x, y), 0) / f.pts.length - pisoBase.elev - zm), 0) : area * alto;
      const el = w.add(`IFCWALL('${guid("Muro", p.id, n.nombre)}',$,${txt(`${p.label} ${n.nombre}`)},$,$,${lugar(pisoBase.pl)},` +
        `${solidos.length ? forma(solidos, "Clipping") : forma([extrusion(poligonal(contornoMuro), w.ejes([0, 0, zm]), alto)])},${txt(p.id)},.SHEAR.)`);
      pisoBase.elementos.push(el);
      concreto(fcRef, el);
      nConcreto += 1;
      comunes(el, "Pset_WallCommon", p.seccion || p.label);
      cantidades(el, "Qto_WallBaseQuantities", [["L", "Length", area / p.espesor], ["L", "Height", alto], ["L", "Width", p.espesor], ["V", "GrossVolume", volumen]]);
    });
    // Losas
    ed.losas.filter((l) => l.nivel === n.nombre && l.poligono.length >= 3).forEach((l, k) => {
      let area = areaPoligono(l.poligono);
      const solido = l.z?.length === l.poligono.length
        ? (() => {   // Descanso o tramo de escalera: el perfil va en su plano real, con la cara superior en sus cotas
            const pl = planoLosa(l.poligono.map((q, i) => [q[0], q[1], l.z![i] - n.z] as P3));
            area = areaPoligono(pl.perfil);
            return extrusion(poligonal(pl.perfil), w.ejes(pl.origen.map((v, i) => v - pl.normal[i] * l.espesor) as P3, pl.normal, pl.ejeX), l.espesor);
          })()
        : extrusion(poligonal(l.poligono.map((q) => [q[0], q[1]] as [number, number])), w.ejes([0, 0, -l.espesor]), l.espesor);
      const el = w.add(`IFCSLAB('${guid("Losa", n.nombre, l.id ?? k)}',$,${txt(`Losa ${n.nombre}-${l.id || k + 1}`)},$,$,${lugar(piso.pl)},${forma([solido])},$,.FLOOR.)`);
      piso.elementos.push(el);
      concreto(fcRef, el);
      nConcreto += 1;
      comunes(el, "Pset_SlabCommon", `Losa e = ${Math.round(l.espesor * 100)} cm`);
      cantidades(el, "Qto_SlabBaseQuantities", [["L", "Width", l.espesor], ["A", "GrossArea", area], ["V", "GrossVolume", area * l.espesor]]);
    });
  });

  // Cimentación dibujada en la planta de la base: zapatas (IfcFooting) y vigas de cimentación (IfcFooting de tipo viga),
  // con la cara superior en la base y el espesor hacia abajo; su armado (si está verificada) se agrega a cada una.
  const cim = useCimentacionStore.getState();
  if (cim.zapatas.length || cim.vigas.length) {
    const cotas = cotasCim3D(cim, ed), zBase = baseEdificio(ed).z;      // fondo común: cada pieza a su cota, desde la base
    cim.zapatas.forEach((z) => {
      const perfil = poligonoCaja(z), area = areaPoligono(perfil);
      const el = w.add(`IFCFOOTING('${guid("Zapata", z.id)}',$,${txt(`${z.id} ${NOMBRE_TIPO_ZAPATA[z.tipo]}`)},$,$,${lugar(base.pl)},` +
        `${forma([extrusion(poligonal(perfil), w.ejes([0, 0, cotas.zapata(z)[0] - zBase]), z.espesor)])},${txt(z.id)},.PAD_FOOTING.)`);
      base.elementos.push(el);
      anfitriones.set(z.id, el);
      concreto(fcRef, el);
      nConcreto += 1;
      comunes(el, "Pset_FootingCommon", `Zapata ${NOMBRE_TIPO_ZAPATA[z.tipo].toLowerCase()}`);
      cantidades(el, "Qto_FootingBaseQuantities", [["L", "Length", z.x1 - z.x0], ["L", "Width", z.y1 - z.y0], ["L", "Height", z.espesor], ["V", "GrossVolume", area * z.espesor]]);
    });
    const edC = cim.edificioCim ?? ed;                  // nudos del modelo de la cimentación (el importado para ella)
    const cols = columnasBase(edC, cim.edificioCim ? {} : offsets);
    const placas = placasBase(edC);
    cim.vigas.forEach((v) => piezasVigaCimentacion(v, cols, cim.zapatas, placas).forEach((q, k, todas) => {
      const area = areaPoligono(q.poligono), suf = todas.length > 1 ? `-${k + 1}` : "";
      const el = w.add(`IFCFOOTING('${guid("VigaCim", v.id, k)}',$,${txt(`${v.id}${suf}`)},${txt(`Viga de cimentación ${Math.round(v.b * 100)}x${Math.round(v.h * 100)}`)},$,${lugar(base.pl)},` +
        `${forma([extrusion(poligonal(q.poligono), w.ejes([0, 0, cotas.viga(v)[0] - zBase]), v.h)])},${txt(v.id)},.FOOTING_BEAM.)`);
      base.elementos.push(el);
      if (k === 0) anfitriones.set(v.id, el);
      concreto(fcRef, el);
      nConcreto += 1;
      comunes(el, "Pset_FootingCommon", `VC ${Math.round(v.b * 100)}x${Math.round(v.h * 100)}`);
      cantidades(el, "Qto_FootingBaseQuantities", [["L", "Length", q.largo], ["L", "Width", v.b], ["L", "Height", v.h], ["V", "GrossVolume", area * v.h]]);
    }));
  }

  // Armado: un IfcReinforcingBar por barra o estribo, agregado a su viga o columna
  const plOrigen = lugar(plEdif);
  // Estribos y barras de igual forma se definen una vez (IfcRepresentationMap) y se colocan con IfcMappedItem:
  // en un edificio se repiten cientos de veces, así el archivo pesa una fracción.
  const mapas = new Map<string, string>();
  const ejesOrigen = w.ejes(origen);
  // Cada diámetro con su color, el mismo del armado 3D de la app (lib/coloresSeccion.ts)
  const estilos = new Map<string, string>();
  const estiloDe = (diametro: string, db: number): string => {
    const { nombre, color } = diametro3D(diametro, db);
    let e = estilos.get(nombre);
    if (!e) {
      const rgb = w.add(`IFCCOLOURRGB($,${r(((color >> 16) & 255) / 255)},${r(((color >> 8) & 255) / 255)},${r((color & 255) / 255)})`);
      e = w.add(`IFCSURFACESTYLE(${txt(`Acero Ø${nombre}`)},.BOTH.,(${w.add(`IFCSURFACESTYLESHADING(${rgb},0.)`)}))`);
      estilos.set(nombre, e);
    }
    return e;
  };
  const representacion = (pts: P3[], db: number, diametro: string): string => {
    const o = pts[0];
    const rel = pts.map((p) => [p[0] - o[0], p[1] - o[1], p[2] - o[2]] as P3);
    const firma = `${db.toFixed(4)}|${rel.map((p) => p.map((v) => v.toFixed(3)).join(",")).join(";")}`;
    let mapa = mapas.get(firma);
    if (!mapa) {
      const solido = w.add(`IFCSWEPTDISKSOLID(${w.add(`IFCPOLYLINE((${rel.map((p) => w.punto(p)).join(",")}))`)},${r(db / 2)},$,$,$)`);
      w.add(`IFCSTYLEDITEM(${solido},(${estiloDe(diametro, db)}),$)`);
      const rep = w.add(`IFCSHAPEREPRESENTATION(${cuerpo},'Body','AdvancedSweptSolid',(${solido}))`);
      mapa = w.add(`IFCREPRESENTATIONMAP(${ejesOrigen},${rep})`);
      mapas.set(firma, mapa);
    }
    const item = w.add(`IFCMAPPEDITEM(${mapa},${w.add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${w.punto(o)},$,$)`)})`);
    return w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${w.add(`IFCSHAPEREPRESENTATION(${cuerpo},'Body','MappedRepresentation',(${item}))`)}))`);
  };
  let nBarras = 0;
  const totalesAcero = new Map<string, { kg: number; m: number }>();
  refuerzo.forEach((b, i) => {
    const host = anfitriones.get(b.idElemento);
    const pts = b.cerrada ? [...b.puntos, b.puntos[0]] : b.puntos;
    if (pts.length < 2) return;
    const largo = pts.slice(1).reduce((s, p, k) => s + Math.hypot(p[0] - pts[k][0], p[1] - pts[k][1], p[2] - pts[k][2]), 0);
    const nombre = `${b.tipo === "estribo" ? "Estribo" : "Barra"} ${b.diametro || `Ø${(b.db * 100).toFixed(2)} cm`} - ${b.nombreElemento}`;
    const fy = fyPor.get(b.idElemento) ?? 4200;
    const nombreD = b.diametro.replace(/^Ø/, "").trim(), varilla = nombreD in TABLA_ACEROS ? nombreD : varillaDeDb(b.db * 100);
    const { area: areaCm2, peso } = TABLA_ACEROS[varilla], area = areaCm2 / 1e4;
    const firma = pts.map((p) => p.map((v) => v.toFixed(3)).join(",")).join(";");
    const bar = w.add(`IFCREINFORCINGBAR('${guid("Barra", b.idElemento, firma)}',$,${txt(nombre)},$,$,${plOrigen},${representacion(pts, b.db, b.diametro)},${txt(`${b.idElemento}-${i}`)},` +
      `${txt(`fy = ${fy} kgf/cm²`)},${r(b.db)},${r(area)},${r(largo)},${b.tipo === "estribo" ? ".LIGATURE." : ".MAIN."},.TEXTURED.)`);
    acero(fy, bar);
    nBarras += 1;
    if (host) {
      porAnfitrion.set(host, [...(porAnfitrion.get(host) ?? []), bar]);
      const t = totalesAcero.get(host) ?? { kg: 0, m: 0 };
      t.kg += largo * peso;
      t.m += largo;
      totalesAcero.set(host, t);
    } else {
      const nv = ed.niveles.find((q) => q.nombre === b.nivel);
      (b.elemento === "columna" && nv ? pisoBaseDe(nv) : pisos.get(b.nivel))?.elementos.push(bar);
    }
  });
  totalesAcero.forEach((t, host) => pset(host, { "Peso de acero (kg)": Math.round(t.kg * 10) / 10, "Longitud de acero (m)": Math.round(t.m * 10) / 10 }, "STRUCTURAL DESIGN - ACERO"));
  porAnfitrion.forEach((barras, host) => w.add(`IFCRELAGGREGATES('${guid("Armado", host)}',$,'Armado',$,${host},(${barras.join(",")}))`));

  todosPisos.forEach((p) => {
    if (p.elementos.length) w.add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid("Contenido", p.id)}',$,$,$,(${p.elementos.join(",")}),${p.id})`);
  });
  materiales.forEach((m, clave) => {
    if (m.objetos.length) w.add(`IFCRELASSOCIATESMATERIAL('${guid("Material", clave)}',$,$,$,(${m.objetos.join(",")}),${m.id})`);
  });

  const fecha = new Date().toISOString().slice(0, 19);
  const archivo = `${ed.nombre.replace(/[^\w\- ]+/g, "").trim() || "modelo"}.ifc`;
  return {
    contenido: w.texto(ed.nombre, { fecha, archivo }), elementos: nConcreto, barras: nBarras,
    vigasArmadas: new Set(refuerzo.filter((b) => b.elemento === "viga").map((b) => b.idElemento)).size,
    columnasArmadas: new Set(refuerzo.filter((b) => b.elemento === "columna").map((b) => b.idElemento)).size,
  };
}

/** Exporta el edificio cargado (con el armado de lo diseñado) y lo guarda (diálogo o descarga). */
export async function exportarIFC(): Promise<void> {
  const s = useBeamStore.getState();
  const cs = useColumnStore.getState();
  const ed = s.edificio;
  if (!ed) { s.setMensaje("No hay un modelo cargado para exportar a IFC."); return; }
  const cim = useCimentacionStore.getState();
  const baseEd = baseEdificio(ed);
  // Losas trabajadas en «Losas»: su concreto con la forma real y su acero
  const datosLosas = datosLosas3D(useLosaStore.getState());
  const edFisico = { ...ed, losas: losasFisicas(ed, datosLosas) };
  const refuerzo = [...refuerzoEdificio(ed, { vigas: true, columnas: true }, s.disenos, s.ediciones, s.edicionesEstribos, cs.armado3d, s.offsetsApoyos, apoyosBase(cim, ed, s.offsetsApoyos).columnas),
    ...refuerzoLosas(ed, datosLosas),
    ...(cim.resultado && resultadoVigente(cim)
      ? refuerzoCimentacion(cim.zapatas, cim.vigas, cim.resultado, cim.config, cotasCim3D(cim, ed), columnasBase(cim.edificioCim ?? ed, cim.edificioCim ? {} : s.offsetsApoyos), placasBase(cim.edificioCim ?? ed), baseEd.nivel ?? "") : [])];
  const vigas: Record<string, Record<string, string | number>> = {};
  Object.entries(s.disenos).forEach(([id, p]) => {
    const edB = s.ediciones[id] ?? {}, edE = s.edicionesEstribos[id] ?? {};
    const sistema = sistemaDeViga(s.config, ed, ed.vigas.find((v) => v.id_viga === id));
    // Con las ediciones del usuario y sus alertas ignoradas, como las barras del IFC y la planta
    const rec = recalcularCapacidad(p, edB, edE);
    const corrida = (cara: "sup" | "inf") => [...new Set(rec.barras.filter((b) => b.cara === cara && b.tipo.startsWith("CORRIDA"))
      .map((b) => b.rotulo_texto.replace(/ L=.*$/, "")))].join(" / ") || p.resumen_diseno.corridas[cara].texto;
    vigas[id] = {
      "Acero superior corrido": corrida("sup"), "Acero inferior corrido": corrida("inf"),
      Estado: vigaVerifica(p, rec, { edB, edE, sistema }, s.ignoradas[id]) ? "Cumple" : "No cumple", Norma: "NTE E.060 / ACI 318",
    };
  });
  const columnas: Record<string, Record<string, string | number>> = {};
  Object.values(cs.resumen).forEach((q) => {
    columnas[q.id] = { Armado: q.texto_acero, Estribos: q.estribos, "Cuantía (%)": Math.round(q.rho * 10000) / 100,
      "D/C máximo": q.dc_max, Estado: estadoColumna(q).texto, Norma: "NTE E.060 / ACI 318" };
  });
  const res = generarIFC(edFisico, refuerzo, s.offsetsApoyos, { vigas, columnas });
  const nombre = `${ed.nombre.replace(/[^\w\- ]+/g, "").trim() || "modelo"}.ifc`;
  const ruta = await backend.guardarArchivo(nombre, res.contenido, { nombre: "IFC 4", extensiones: ["ifc"] });
  if (!ruta) { s.setMensaje("Exportación IFC cancelada."); return; }
  s.setMensaje(`IFC 4 guardado (${ruta}): ${res.elementos} elementos de concreto y ${res.barras} barras/estribos ` +
    `(${res.vigasArmadas} vigas y ${res.columnasArmadas} columnas armadas)` +
    (res.barras ? "." : ". Diseñe vigas y columnas para incluir su armado."));
}
