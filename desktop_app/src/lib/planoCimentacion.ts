// Plano de cimentación: lo que se ve con «Mostrar: Plano» en la planta de la base y lo que se dibuja en AutoCAD,
// primitiva por primitiva (las mismas de lib/planoMuro.ts, textos y cotas a 1:50 como el detalle de zapata).
//
// - Planta, con la plantilla de plantas (la misma del plano de losas) y cada cosa en su capa: ejes verdes que no cruzan
//   la estructura, columnas y placas en amarillo con su nombre, zapatas en magenta, vigas de cimentación en azul rayadas
//   en cian con su nombre en magenta. Cada zapata con una barra típica por dirección en el gris del acero y su rótulo
//   «Ø1/2" @.20 (Inf.)» o «(Sup.)», el bloque «Z-1 / H = 0.50 / NFZ = −1.50» (las zapatas iguales comparten tipo), los
//   dos en la capa de textos de cimentación, y las cotas de sus lados. Sin notas: van en los bloques de la oficina.
// - Con muros de albañilería diseñados: bajo cada muro del primer piso su cimiento corrido (piedra) y la huella del muro
//   con su sobrecimiento (rayado, en la capa del ladrillo), sus columnas de confinamiento con su tipo y la marca del
//   corte de cada cimiento; los cortes van debajo de la planta (lib/planoAlbanileria.ts).
// - Debajo, a 1:25, el detalle de cada viga de cimentación continua (lib/planoVigaCimentacion.ts).
// En metros, coordenadas globales de la planta; la hoja apila la planta y los detalles (lib/lienzoPlano.ts: apilar).
import { formatoCota, unirMuros } from "./geometria";
import { diametroCm } from "./piezasMuro";
import type { P2 } from "./piezasTransversales";
import { H_ACERO, H_TEXTO, SEP_COTA_PLANO, type PlanoMuro, type TextoPlano, type TrazoPlano } from "./planoMuro";
import { apilarGrupos, apoyosPlanta, encadenar, ejesPlanta, murosUnidosPlanta, enFilas, lienzo, obstaculosDe, rect, restar, type CajaPlano, type Lienzo } from "./lienzoPlano";
import { corteDeMuro, cortesCimiento } from "./planoAlbanileria";
import { huellaCimiento, huellasCimientos, muroFisico } from "./cimientoAlb";
import { centroColumnaAlb, franjaMuro, panosMuro } from "./albanileria3d";
import { elevacionVigaCimentacion } from "./planoVigaCimentacion";
export { barrasDe, estribosVigaCim } from "./planoVigaCimentacion";
import { columnasBase, huellaMuro, murosBase, nivelesCimentacion, piezasVigaCimentacion, poligonoCaja, type ColumnaBase } from "./cimentacion";
import type { Edificio, OffsetApoyo, Placa } from "../types/beamDTO";
import type { ConfiguracionCimentacion, ResultadoCimentacion, ResultadoZapata } from "../types/cimentacionDTO";
import type { VigaCimentacion, Zapata } from "../store/useCimentacionStore";
import type { ColumnaPlantaAlb, MuroAlb, ResultadoAlbanileria } from "../types/albanileriaDTO";
import { anchoRomans } from "./fuenteRomans";

const ESCALA = 2;                                   // 1:50
const HT = H_TEXTO * ESCALA;                        // altura de texto (m)
const HA = H_ACERO * ESCALA;                        // rótulos de acero, datos y cotas de las zapatas (m)
const SEP = SEP_COTA_PLANO * ESCALA;
const ADENTRO_BARRA = 0.22;                         // m, de la cara de la zapata a su barra típica (deja sitio al rótulo)
const PATA_GANCHO = 0.15;                           // m, gancho de la barra típica abatido en planta

export interface TipoZapata { nombre: string; ids: string[]; r: ResultadoZapata }

/** Zapatas iguales (dimensiones y armado) comparten tipo: Z-1 la mayor. */
export function tiposZapata(zapatas: Zapata[], res: ResultadoCimentacion): Map<string, TipoZapata> {
  const grupos = new Map<string, { ids: string[]; r: ResultadoZapata }>();
  zapatas.forEach((z) => {
    const r = res.zapatas[z.id];
    if (!r) return;
    const k = [r.lx, r.ly, r.h, r.flexion.x.armado_inf, r.flexion.y.armado_inf, r.flexion.x.armado_sup, r.flexion.y.armado_sup].join("|");
    const g = grupos.get(k) ?? { ids: [], r };
    g.ids.push(z.id);
    grupos.set(k, g);
  });
  const orden = [...grupos.values()].sort((a, b) => b.r.lx * b.r.ly - a.r.lx * a.r.ly || b.r.h - a.r.h);
  const porId = new Map<string, TipoZapata>();
  orden.forEach((g, i) => { const t = { nombre: `Z-${i + 1}`, ids: g.ids, r: g.r }; g.ids.forEach((id) => porId.set(id, t)); });
  return porId;
}

interface Datos {
  ed: Edificio; zapatas: Zapata[]; vigas: VigaCimentacion[]; columnas: ColumnaBase[];
  muros: Placa[]; huellasMuro: P2[][]; cfg: ConfiguracionCimentacion;
  /** Sin verificar la cimentación (solo cimientos corridos): las zapatas van sin armado. */
  res: ResultadoCimentacion | null;
  /** Diseño vigente de albañilería: cimientos corridos y sobrecimientos de sus muros del primer piso. */
  alb?: ResultadoAlbanileria | null;
  /** Muro de albañilería (lib/sistemaProyecto.ts: muroComoAlbanileria); sin él, el de ese material. */
  esAlb?: (p: Placa) => boolean;
  /** Ejes con cimiento corrido excéntrico (useAlbanileriaStore.linderos); sin ellos, todos centrados. */
  linderos?: Record<string, 1 | -1>;
}

/** Placas de concreto de la base (apoyos de vigas de cimentación en sus nudos). */
const placasDe = (d: Pick<Datos, "muros">): Placa[] => d.muros.filter((p) => p.material !== "albanileria");

/** Hoja de cimentación: la planta (1:50) y debajo el detalle de cada viga de cimentación continua (1:25). */
export interface HojaPlano { planos: PlanoMuro[]; avisos: string[] }

/** Hoja de la cimentación actual, o null si no hay un resultado vigente (Verificar) ni muros de albañilería diseñados
 *  (`alb`: su diseño vigente; con él la planta lleva los cimientos corridos aunque no haya zapatas). */
export function planoCimentacionDe(ed: Edificio, offs: Record<string, OffsetApoyo>, cim: {
  zapatas: Zapata[]; vigas: VigaCimentacion[]; resultado: ResultadoCimentacion | null; config: ConfiguracionCimentacion; vigente: boolean;
}, alb: ResultadoAlbanileria | null = null, esAlb?: (p: Placa) => boolean, linderos: Record<string, 1 | -1> = {}): HojaPlano | null {
  const res = cim.vigente ? cim.resultado : null, conAlb = !!alb?.muros.some((m) => m.cimiento);
  if (!conAlb && (!res || !cim.zapatas.length)) return null;
  const muros = murosBase(ed);
  return hojaCimentacion({ ed, zapatas: cim.zapatas, vigas: cim.vigas, res, columnas: columnasBase(ed, offs), muros,
    huellasMuro: muros.map(huellaMuro), cfg: cim.config, alb: conAlb ? alb : null, esAlb, linderos });
}

/** Planta, cortes de los cimientos corridos y vigas de cimentación: una viga continua por grupo del motor (grupos_vigas)
 *  y las sueltas solas. */
export function hojaCimentacion(d: Datos): HojaPlano {
  const planta = planoCimentacion(d), res = d.res;
  const letras = { n: 0 }, avisos: string[] = [], detalles: PlanoMuro[] = [];
  if (res) {
    const enGrupo = new Set((res.grupos_vigas ?? []).flat());
    [...(res.grupos_vigas ?? []), ...d.vigas.filter((v) => !enGrupo.has(v.id)).map((v) => [v.id])].forEach((ids) => {
      const r = elevacionVigaCimentacion({ ed: d.ed, ids, vigas: d.vigas, res, columnas: d.columnas, placas: placasDe(d), zapatas: d.zapatas, cfg: d.cfg, letras });
      if (r) { detalles.push(r.plano); avisos.push(...r.avisos); }
    });
  }
  const cortes = d.alb ? enFilas(cortesCimiento(d.alb, d.linderos), planta.caja[2] - planta.caja[0], 0.5) : [];
  return { planos: apilarGrupos([[planta], cortes, ...detalles.map((p) => [p])], 1.0), avisos };
}

// ------------------------------------------------------------------------------------------------ albañilería en planta
const TOL_EJE = 1e-3;
const cajaDeZapata = (z: Zapata): CajaPlano => [z.x0, z.y0, z.x1, z.y1];
/** Franja `pz` sobre el eje del muro, con su caja si el muro va con X o Y. */
function franja(m: MuroAlb, pz: P2[]): { caja: CajaPlano | null; pz: P2[] } {
  const [x1, y1, x2, y2] = m.eje, Lm = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / Lm, uy = (y2 - y1) / Lm;
  const recta = Math.abs(ux) < TOL_EJE || Math.abs(uy) < TOL_EJE;
  return { pz, caja: recta ? [Math.min(...pz.map((q) => q[0])), Math.min(...pz.map((q) => q[1])), Math.max(...pz.map((q) => q[0])), Math.max(...pz.map((q) => q[1]))] : null };
}

/** Lados de una caja que no quedan dentro de otras: el cimiento corrido no se cierra dentro de una zapata ni de otro cimiento. */
function bordesLibres([x0, y0, x1, y1]: CajaPlano, otras: CajaPlano[]): P2[][] {
  const dentro = (x: number, y: number) => otras.some(([a0, b0, a1, b1]) => x > a0 + TOL_EJE && x < a1 - TOL_EJE && y > b0 + TOL_EJE && y < b1 - TOL_EJE);
  const lados: [P2, P2][] = [[[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]], [[x0, y1], [x0, y0]]];
  return lados.flatMap(([a, b]) => {
    const enX = Math.abs(b[1] - a[1]) < 1e-9, p0 = enX ? a[0] : a[1], p1 = enX ? b[0] : b[1], lo = Math.min(p0, p1), hi = Math.max(p0, p1);
    const cortes = [lo, hi, ...otras.flatMap((o) => (enX ? [o[0], o[2]] : [o[1], o[3]])).filter((v) => v > lo && v < hi)].sort((p, q) => p - q);
    const tramos: P2[][] = [];
    let inicio: number | null = null;
    cortes.forEach((v, i) => {
      const sig = cortes[i + 1], medio = sig === undefined ? null : (v + sig) / 2;
      const libre = medio !== null && !(enX ? dentro(medio, a[1]) : dentro(a[0], medio));
      if (libre && inicio === null) inicio = v;
      if (!libre && inicio !== null) { tramos.push(enX ? [[inicio, a[1]], [v, a[1]]] : [[a[0], inicio], [a[0], v]]); inicio = null; }
    });
    return tramos;
  });
}

/** Huella de una columna de confinamiento en planta: la del modelo, con su forma real (T, L: los muros llegan a su cara aunque el
 *  diseño de albañilería la calcule con otra sección); una sin modelar, donde la pone el 3D (lib/albanileria3d.ts:
 *  centroColumnaAlb, en el nudo de sus muros o media columna adentro del extremo libre). */
function huellaColumnaAlb(c: ColumnaPlantaAlb, muros: MuroAlb[], columnas: ColumnaBase[]): P2[] {
  const modelo = c.modelada ? columnas.find((q) => q.c.label === c.nombre) : undefined;
  if (modelo) return modelo.huella;
  const [cx, cy] = centroColumnaAlb(c, muros.filter((m) => c.muros.includes(m.id)));
  return rect(cx - c.bx / 200, cy - c.by / 200, cx + c.bx / 200, cy + c.by / 200);
}

/** Cimientos corridos, huella de los muros con su sobrecimiento, columnas de confinamiento y marcas de corte de los
 *  muros de albañilería del primer piso. Devuelve las cajas de los cimientos y las columnas del modelo ya dibujadas. */
function albanileriaEnPlanta(L: Lienzo, alb: ResultadoAlbanileria, zapatas: Zapata[], columnas: ColumnaBase[], linderos: Record<string, 1 | -1> = {}): { cajas: CajaPlano[]; modeladas: Set<string> } {
  const e = L.p.escala ?? 1;
  // De cara a cara de sus columnas, donde están de verdad
  const porId = new Map(columnas.map((q) => [q.c.id, q.huella]));
  const muros = alb.muros.filter((m) => m.material === "albanileria" && m.cimiento).map((m) => muroFisico(m, (id) => porId.get(id)));
  const ids = new Set(muros.map((m) => m.id));
  const huellasCim = huellasCimientos(muros, linderos, zapatas), cimientos = muros.map((m) => franja(m, huellasCim.get(m.id)!.pz));
  const cajasCim = cimientos.map((f) => f.caja).filter((c): c is CajaPlano => !!c), cajasZap = zapatas.map(cajaDeZapata);
  // Cimiento corrido: piedra donde no hay zapata ni otro cimiento ya achurado, y su contorno abierto donde se unen
  const hechas: CajaPlano[] = [];
  cimientos.forEach(({ caja, pz }) => {
    if (!caja) { L.linea("zapatas", "limite", pz, { cerrado: true }); L.achurar("piedraPlanta", [pz]); return; }
    const piezas = restar(caja, [...cajasZap, ...hechas]);
    if (piezas.length) L.achurar("piedraPlanta", piezas.map((q) => rect(...q)));
    encadenar(bordesLibres(caja, [...cajasZap, ...cajasCim.filter((q) => q !== caja)]).filter((t) => t.length === 2) as [P2, P2][])
      .forEach((c) => L.linea("zapatas", "limite", c.puntos, { cerrado: c.cerrado }));
    hechas.push(caja);
  });
  // Columnas de confinamiento de esos muros, con su tipo
  const cols = alb.columnas.filter((c) => c.muros.some((id) => ids.has(id))).map((c) => ({ c, pz: huellaColumnaAlb(c, muros, columnas) }));
  // Muro y sobrecimiento: su huella rayada de cara a cara de sus columnas, en la capa del ladrillo
  muros.forEach((m) => {
    const piezas = panosMuro(m).map(([a, b]) => franjaMuro(m, a, b, m.t));
    piezas.forEach((q) => L.linea("albanileria", "limite", q, { cerrado: true }));
    if (piezas.length) L.achurar("ladrilloCortado", piezas);
  });
  apoyosPlanta(L, cols.map(({ c, pz }) => ({ nombre: c.tipo, pz })));
  // Marca del corte de cada cimiento, a un tercio del muro: los dos trazos a sus lados, hacia dónde se mira y su número
  const cortes = corteDeMuro(alb, linderos);
  muros.forEach((m) => {
    const n = cortes.get(m.id);
    if (!n) return;
    const [x1, y1, x2, y2] = m.eje, ux = (x2 - x1) / m.L, uy = (y2 - y1) / m.L, s = m.L * (m.L > 2.4 ? 0.3 : 0.5), b2 = m.cimiento!.b / 2;
    const { e: ex, n: nm } = huellaCimiento(m, m.cimiento!.b, linderos); // la marca, a los lados del cimiento (corrido si es excéntrico)
    [1, -1].forEach((lado) => {
      const p = (d: number, a = 0): P2 => [x1 + ux * (s + a) + nm[0] * (ex + lado * d), y1 + uy * (s + a) + nm[1] * (ex + lado * d)];
      L.linea("rotulos", "simbolo", [p(b2 + 0.06 * e), p(b2 + 0.20 * e), p(b2 + 0.20 * e, 0.09 * e)]);
      L.texto("rotulos", n, p(b2 + 0.20 * e, 0.17 * e));
    });
  });
  return { cajas: cimientos.map((f) => f.caja ?? [Math.min(...f.pz.map((q) => q[0])), Math.min(...f.pz.map((q) => q[1])), Math.max(...f.pz.map((q) => q[0])), Math.max(...f.pz.map((q) => q[1]))]),
    modeladas: new Set(cols.filter((q) => q.c.modelada).map((q) => q.c.nombre)) };
}

export function planoCimentacion({ ed, zapatas, vigas, res, columnas, muros, huellasMuro, cfg, alb, esAlb = (p) => p.material === "albanileria", linderos = {} }: Datos): PlanoMuro {
  const L = lienzo("Cimentación", ESCALA);
  const { trazos, barras, textos, cotas } = L.p;
  const linea = (capa: TrazoPlano["capa"], rol: TrazoPlano["rol"], puntos: P2[], segmentado = false, grosor?: number, cerrado = false) =>
    trazos.push({ capa, rol, puntos, cerrado, segmentado, grosor });
  const texto = (capa: TextoPlano["capa"], t: string, p: P2, alinear: TextoPlano["alinear"] = "centro", altura: TextoPlano["altura"] = "texto", giro?: number) =>
    textos.push({ capa, texto: t, p, altura, alinear, ...(giro ? { giro } : {}) });
  const rc = cfg.recubrimiento / 100;
  const niveles = nivelesCimentacion(cfg, zapatas.map((z) => res?.zapatas[z.id]?.h ?? z.espesor));
  const tipos = res ? tiposZapata(zapatas, res) : new Map<string, TipoZapata>();

  // ------------------------------------------------------------------------------------------- planta
  // Albañilería primero: sus cimientos corridos también definen hasta dónde llega la planta
  const mamposteria = alb ? albanileriaEnPlanta(L, alb, zapatas, columnas, linderos) : null;
  const huellas = [...columnas.map((q) => q.huella), ...huellasMuro];
  const xsTodo = [...zapatas.flatMap((z) => [z.x0, z.x1]), ...huellas.flat().map((q) => q[0]), ...ed.ejes.filter((e) => e.orientacion === "X").map((e) => e.coordenada),
    ...(mamposteria?.cajas.flatMap((c) => [c[0], c[2]]) ?? [])];
  const ysTodo = [...zapatas.flatMap((z) => [z.y0, z.y1]), ...huellas.flat().map((q) => q[1]), ...ed.ejes.filter((e) => e.orientacion === "Y").map((e) => e.coordenada),
    ...(mamposteria?.cajas.flatMap((c) => [c[1], c[3]]) ?? [])];
  const X0 = Math.min(...xsTodo), X1 = Math.max(...xsTodo), Y0 = Math.min(...ysTodo), Y1 = Math.max(...ysTodo);
  const { yCotas, xCotas, ext } = ejesPlanta(L, ed.ejes, [X0, Y0, X1, Y1]);
  // Zapatas en magenta: una barra típica por dirección con sus ganchos (gris del acero) y su rótulo, el bloque
  // «Z-1 / H = 0.50 / NFZ = −1.50» (los dos en azul acero) y las cotas de sus lados, como los planos de cimentación
  // Con zapatas juntas (albañilería) el bloque y las cotas van al primer lado libre: nada se monta sobre otra zapata ni
  // sobre lo ya rotulado. Primero los rótulos del acero de todas, luego las cotas y al final los bloques
  const ocupado: CajaPlano[] = zapatas.map(cajaDeZapata);
  const encima = (a: CajaPlano, b: CajaPlano) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  // El primer candidato libre; si ninguno lo está, el que menos se monta (sobre un texto pesa más que sobre una zapata)
  const elegir = (cands: CajaPlano[], propia: CajaPlano): number => {
    // Montarse sobre un texto pesa mucho más que sobre una zapata: los textos nunca se enciman si hay otro sitio
    const area = cands.map((c) => ocupado.reduce((s, o, k) => s + (o === propia ? 0 : encima(c, o) * (k < zapatas.length ? 6 : 25)), 0));
    const i = area.indexOf(Math.min(...area));
    ocupado.push(cands[i]);
    return i;
  };
  const anchoTxt = (t: string) => anchoRomans(t, HA);
  // Lo ya rotulado de la albañilería (marcas de corte y tipos de columna), con aire para sus trazos
  // (el número de una marca de corte lleva al lado sus trazos: se reserva su espacio)
  textos.forEach((t) => { const m = t.texto.length <= 2 ? 0.30 : 0.12, w = anchoRomans(t.texto, HT) / 2; ocupado.push([t.p[0] - w - m, t.p[1] - HT - (m - 0.12), t.p[0] + w + m, t.p[1] + HT + (m - 0.12)]); });
  const conArmado = zapatas.map((z, i) => ({ z, propia: ocupado[i], r: res?.zapatas[z.id] }));
  conArmado.forEach(({ z, r, propia }) => {
    linea("zapatas", "contorno", poligonoCaja(z), false, undefined, true);
    if (!r) return;
    const fx = r.flexion.x, fy = r.flexion.y;
    const malla = (d: string | null | undefined, s: number | null | undefined, enX: boolean, sup: boolean) => {
      if (!d || !s) return;
      const db = diametroCm(d) / 100, rot = `Ø${d.replace(/^Ø/, "")} @${formatoCota(s)} (${sup ? "Sup." : "Inf."})`;
      // Dentro de la zapata, entre la barra y el borde, en un renglón si cabe; si no (o choca), afuera junto a ese borde o
      // al opuesto, y como último recurso en dos renglones dentro. Se queda con el primero libre (elegir)
      const lado = enX ? z.x1 - z.x0 : z.y1 - z.y0, corte = rot.lastIndexOf(" (");
      const opciones: string[][] = [...(anchoTxt(rot) <= lado - 0.04 ? [[rot]] : []), [rot.slice(0, corte), rot.slice(corte + 1)]];
      const dentro = opciones.filter((o) => Math.max(...o.map(anchoTxt)) <= lado - 0.04);
      type Cand = { partes: string[]; pos: number[]; caja: CajaPlano };
      const cands: Cand[] = [];
      if (enX) {                                             // barra paralela a X, cerca del borde superior (inf.) o inferior (sup.)
        const y = sup ? z.y0 + ADENTRO_BARRA : z.y1 - ADENTRO_BARRA, g = sup ? PATA_GANCHO : -PATA_GANCHO, xm = (z.x0 + z.x1) / 2;
        trazos.push({ capa: "acero_planta", rol: "barra", puntos: [[z.x0 + rc, y + g], [z.x0 + rc, y], [z.x1 - rc, y], [z.x1 - rc, y + g]], cerrado: false, segmentado: false, grosor: db });
        const caja = (partes: string[], ys: number[]): Cand => { const w = Math.max(...partes.map(anchoTxt)) / 2; return { partes, pos: ys, caja: [xm - w, Math.min(...ys) - 0.6 * HA, xm + w, Math.max(...ys) + 0.6 * HA] }; };
        const enZapata = (o: string[]) => caja(o, o.length === 1 ? [sup ? y - 1.45 * HA : y + 0.95 * HA] : sup ? [y - 0.95 * HA, y - 2.1 * HA] : [y + 2.1 * HA, y + 0.95 * HA]);
        dentro.filter((o) => o.length === 1).forEach((o) => cands.push(enZapata(o)));
        cands.push(caja([rot], [sup ? z.y0 - 0.9 * HA : z.y1 + 0.9 * HA]), caja([rot], [sup ? z.y1 + 0.9 * HA : z.y0 - 0.9 * HA]));
        dentro.filter((o) => o.length > 1).forEach((o) => cands.push(enZapata(o)));
        const c = cands[elegir(cands.map((q) => q.caja), propia)];
        c.partes.forEach((t, k) => textos.push({ capa: "texto_cimentacion", texto: t, p: [xm, c.pos[k]], altura: "acero", alinear: "centro" }));
      } else {                                               // barra paralela a Y, cerca del borde derecho (inf.) o izquierdo (sup.)
        const x = sup ? z.x0 + ADENTRO_BARRA : z.x1 - ADENTRO_BARRA, g = sup ? PATA_GANCHO : -PATA_GANCHO, ym = (z.y0 + z.y1) / 2;
        trazos.push({ capa: "acero_planta", rol: "barra", puntos: [[x + g, z.y0 + rc], [x, z.y0 + rc], [x, z.y1 - rc], [x + g, z.y1 - rc]], cerrado: false, segmentado: false, grosor: db });
        const caja = (partes: string[], xs: number[]): Cand => { const w = Math.max(...partes.map(anchoTxt)) / 2; return { partes, pos: xs, caja: [Math.min(...xs) - 0.6 * HA, ym - w, Math.max(...xs) + 0.6 * HA, ym + w] }; };
        // Girado 90°: el primer renglón a la izquierda
        const enZapata = (o: string[]) => caja(o, o.length === 1 ? [sup ? x + 0.95 * HA : x - 0.95 * HA] : sup ? [x + 0.95 * HA, x + 2.1 * HA] : [x - 2.1 * HA, x - 0.95 * HA]);
        dentro.filter((o) => o.length === 1).forEach((o) => cands.push(enZapata(o)));
        cands.push(caja([rot], [sup ? z.x0 - 0.9 * HA : z.x1 + 0.9 * HA]), caja([rot], [sup ? z.x1 + 0.9 * HA : z.x0 - 0.9 * HA]));
        dentro.filter((o) => o.length > 1).forEach((o) => cands.push(enZapata(o)));
        const c = cands[elegir(cands.map((q) => q.caja), propia)];
        c.partes.forEach((t, k) => textos.push({ capa: "texto_cimentacion", texto: t, p: [c.pos[k], ym], altura: "acero", alinear: "centro", giro: 90 }));
      }
    };
    malla(fx.diametro_inf, fx.s_inf, true, false);
    malla(fy.diametro_inf, fy.s_inf, false, false);
    malla(fx.diametro_sup, fx.s_sup, true, true);
    malla(fy.diametro_sup, fy.s_sup, false, true);
  });
  // Cotas de sus lados: abajo y a la izquierda, o al lado opuesto si ahí no caben
  conArmado.forEach(({ z, propia, r }) => {
    if (!r) return;
    const hc = 1.6 * HA;
    const abajo = elegir([[z.x0, z.y0 - SEP - hc, z.x1, z.y0], [z.x0, z.y1, z.x1, z.y1 + SEP + hc]], propia) === 0;
    cotas.push({ vertical: false, a: z.x0, b: z.x1, pos: abajo ? z.y0 - SEP : z.y1 + SEP, ref: abajo ? z.y0 : z.y1, texto: formatoCota(z.x1 - z.x0), detalle: true, ...(abajo ? {} : { arriba: true }) });
    const izq = elegir([[z.x0 - SEP - 0.05, z.y0, z.x0, z.y1], [z.x1, z.y0, z.x1 + SEP + hc, z.y1]], propia) === 0;
    cotas.push({ vertical: true, a: z.y0, b: z.y1, pos: izq ? z.x0 - SEP : z.x1 + SEP, ref: izq ? z.x0 : z.x1, texto: formatoCota(z.y1 - z.y0), detalle: true });
  });
  // Bloque del tipo, de arriba abajo: sobre la esquina superior izquierda o, si no cabe, debajo, a un lado o en la otra esquina
  conArmado.forEach(({ z, propia, r }) => {
    if (!r) return;
    const lineas = [tipos.get(z.id)?.nombre ?? z.id, `H = ${r.h.toFixed(2)}`, `NFZ = ${niveles.nfz(r.h).toFixed(2)}`];
    // g: aire entre el bloque y el borde de la zapata (el último renglón no toca la línea)
    const w = Math.max(...lineas.map(anchoTxt)), alto = 3.5 * HA, g = 1.1 * HA;
    const cands: CajaPlano[] = [[z.x0, z.y1 + g - HA / 2, z.x0 + w, z.y1 + g + alto - HA / 2], [z.x0, z.y0 - g - alto + HA / 2, z.x0 + w, z.y0 - g + HA / 2],
      [z.x1 + g, z.y1 - alto, z.x1 + g + w, z.y1], [z.x0 - g - w, z.y1 - alto, z.x0 - g, z.y1],
      [z.x1 - w, z.y1 + g - HA / 2, z.x1, z.y1 + g + alto - HA / 2], [z.x1 - w, z.y0 - g - alto + HA / 2, z.x1, z.y0 - g + HA / 2]];
    // Más afuera, por si un rótulo de acero ya ocupa el lado (zapatas juntas)
    [2.4 * HA, 4.8 * HA].forEach((d) => cands.push([z.x1 + g + d, z.y1 - alto, z.x1 + g + d + w, z.y1], [z.x0 - g - d - w, z.y1 - alto, z.x0 - g - d, z.y1],
      [z.x1 + g + d, z.y0, z.x1 + g + d + w, z.y0 + alto], [z.x0 - g - d - w, z.y0, z.x0 - g - d, z.y0 + alto],
      [z.x0, z.y1 + g + d - HA / 2, z.x0 + w, z.y1 + g + d + alto - HA / 2], [z.x0, z.y0 - g - d - alto + HA / 2, z.x0 + w, z.y0 - g - d + HA / 2]));
    const c = cands[elegir(cands, propia)];
    lineas.forEach((s, k) => texto("texto_cimentacion", s, [c[0], c[3] - HA / 2 - k * 1.5 * HA], "izq", "acero"));
  });
  // Vigas de cimentación cortadas en las caras de columnas y zapatas: azules, rayadas, con su nombre y sección
  vigas.forEach((v) => {
    const piezas = piezasVigaCimentacion(v, columnas, zapatas, placasDe({ muros }));
    piezas.forEach((q) => { linea("vigas_cimentacion", "contorno", q.poligono, false, undefined, true); L.achurar("vigaCortada", [q.poligono]); });
    const larga = piezas.reduce((m, q) => (q.largo > (m?.largo ?? 0) ? q : m), piezas[0]);
    if (!larga) return;
    const xs = larga.poligono.map((q) => q[0]), ys = larga.poligono.map((q) => q[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const horizontal = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
    const t = `${v.id} (${formatoCota(v.b)}x${formatoCota(v.h)})`;
    if (horizontal) texto("nombres_vigas", t, [cx, Math.max(...ys) + 0.6 * HT]);
    else texto("nombres_vigas", t, [Math.min(...xs) - 0.6 * HT, cy], "centro", "texto", 90);
  });
  // Columnas y placas: amarillas, con su nombre; los muros de albañilería naranjas y rayados (con su cimiento corrido
  // diseñado ya van con lo suyo, y las columnas de confinamiento con su tipo). El nombre que no cabe en su columna va
  // después de todo lo demás y sin tocarlo: junto a ella sin cruzar el borde de su zapata, su acero ni otro texto, o por
  // fuera de la zapata, al lado libre
  const evitar = obstaculosDe(L.p, [...columnas.map((q) => q.huella), ...huellasMuro]);
  apoyosPlanta(L, columnas.filter((q) => !mamposteria?.modeladas.has(q.c.label)).map((q) => {
    const z = zapatas.find((o) => q.cx > o.x0 && q.cx < o.x1 && q.cy > o.y0 && q.cy < o.y1);
    return { nombre: q.c.seccion || q.c.label, pz: q.huella, ...(z ? { fuera: cajaDeZapata(z) } : {}) };
  }), evitar);
  // Muros unidos en sus encuentros (L, T, C), igual que en las demás plantas, hasta la cara de las columnas
  const visibles = muros.filter((m) => !(mamposteria && m.material === "albanileria"));
  murosUnidosPlanta(L, visibles.map((m) => ({ ...m, nombre: m.seccion || m.label, alb: esAlb(m) })), unirMuros(visibles, [], columnas.map((q) => ({ nudo: [q.nx, q.ny], huella: q.huella }))), columnas.map((q) => q.huella));
  const yTitPlanta = yCotas - 0.55;
  texto("titulos", "PLANTA DE CIMENTACIÓN", [(X0 + X1) / 2, yTitPlanta], "centro", "titulo");
  texto("titulos", "ESC.=1/50", [(X0 + X1) / 2, yTitPlanta - 0.28]);

  return { nombre: "Cimentación", trazos, barras, textos, cotas, achurados: L.p.achurados, rellenos: L.p.rellenos, escala: ESCALA, caja: [X0 - ext - 1.04, yTitPlanta - 0.6, xCotas + 0.5, Y1 + ext + 1.04] };
}
