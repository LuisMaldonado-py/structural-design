// Detalle de acero de un pórtico (todo el eje, de la cimentación al techo) a 1:25: lo que muestra «Mostrar: Pórtico» en
// la planta de la base y lo que se dibuja en AutoCAD.
//
// - Vigas: exactamente como el plano de vigas del detallador (lib/planoVigaElevacion.ts con el payload del plano,
//   lib/payloadPlano.ts): barras con sus ganchos y escalones, rótulos pegados a su barra, cotas de bastones desde la cara
//   de la columna, estribos «1 □ Ø3/8":1@.05,…», eje, título «VIGA-1 (.25x.50) - TECHO 1° PISO (EJE 1)» y un corte por
//   viga con su sección a la derecha, a la altura de la viga.
// - Columnas: concreto en toda la altura, su nombre en cada piso y el refuerzo 3D proyectado (lib/armado3d.ts), con las
//   barras ancladas en la zapata con gancho («VER CUADRO DE COLUMNAS»). Una columna de confinamiento de un muro de
//   albañilería (motor: albanileria_engine.clasificar_columnas) va con su tipo C-n y su armado E.070 (barras y estribos
//   de lib/albanileria3d.ts, como el 3D); una de concreto armado, con su diseño a flexocompresión o, si aún no lo tiene,
//   con el de E.070.
// - Cimentación como el detalle de vigas de cimentación (lib/planoVigaCimentacion.ts): NPT = ±0.00, zapatas con su
//   parrilla, separadores y solado (con sus rótulos), vigas de cimentación con su acero («VER DETALLE»), falso piso en dos
//   capas y el suelo natural alrededor de las excavaciones (AR-PARQ1) con el césped afuera.
// - Muros de albañilería del eje (si el proyecto los tiene): paños de ladrillo con su dentado entre las columnas, su solera
//   (VS-n) con su acero y, en el primer piso, sobrecimiento y cimiento corrido (lib/planoAlbanileria.ts). La viga del
//   modelo que va sobre un paño es esa solera: la viga se dibuja con su diseño solo donde no hay muro (dinteles).
// - Niveles NPT de cada piso y NFZ a la izquierda, alturas a la derecha, ejes con burbuja arriba (sin cruzar el pórtico)
//   y sus cotas abajo.
import { fondoTramo, subidaTramo } from "../engine/perfilViga";
import { estribosApoyo, refuerzoColumna, type Refuerzo3D } from "./armado3d";
import { diametroAlb, posicionesEstribos, seccionAlb, separacionConfinada } from "./albanileria3d";
import { apoyosVigaCim, columnasBase, baseEdificio, huellaMuro, nivelesCimentacion, placasBase, poligonoCaja, type ApoyoVigaCim } from "./cimentacion";
import { columnaFisica, ejeFisico, formatoCota, huellaColumna, puntoViga, topeColumna } from "./geometria";
import { cabeTexto, columnaCortada, lienzo, marcaCorte, nivel, rect, restar, rotuloBarra, roturaVertical, type CajaPlano, type Lienzo } from "./lienzoPlano";
import { dibujarPano } from "./planoAlbanileria";
import { payloadPlanoViga } from "./payloadPlano";
import { tiposZapata } from "./planoCimentacion";
import { diametroCm } from "./piezasMuro";
import type { P2 } from "./piezasTransversales";
import type { PlanoMuro } from "./planoMuro";
import { FALSO_PISO, SOBRE_NPT, SOLADO, armadoVigaCim, falsoPiso, unirSolados, zapataDe } from "./planoVigaCimentacion";
import { SEPARACION_SECCIONES, armadoVigaPlano, letraSeccion, seccionVigaPlano, tituloViga } from "./planoVigaElevacion";
import { gancho, posiciones } from "./planoZapata";
import type { EdicionBarra, EdicionEstribo, Edificio, OffsetApoyo, PayloadDiseno, SeccionTransversal } from "../types/beamDTO";
import type { Armado3DColumna } from "../types/columnaDTO";
import type { ConfiguracionCimentacion, ResultadoCimentacion } from "../types/cimentacionDTO";
import type { ColumnaPlantaAlb, MuroAlb, ResultadoAlbanileria } from "../types/albanileriaDTO";
import type { VigaCimentacion, Zapata } from "../store/useCimentacionStore";
import { anchoRomans } from "./fuenteRomans";

export interface DatosPortico {
  ed: Edificio;
  eje: string;
  disenos: Record<string, PayloadDiseno>;
  ediciones: Record<string, Record<string, EdicionBarra>>;
  edicionesEstribos: Record<string, Record<number, EdicionEstribo>>;
  /** Placas donde se quitaron los estribos de montaje, por pórtico. */
  montajeApagado?: Record<string, number[]>;
  offsets: Record<string, OffsetApoyo>;
  columnas: Record<string, Armado3DColumna>;
  cim?: { zapatas: Zapata[]; vigas: VigaCimentacion[]; resultado: ResultadoCimentacion; config: ConfiguracionCimentacion; edificioCim?: Edificio | null } | null;
  /** Diseño de albañilería vigente: sus muros del eje se dibujan entre las columnas. */
  alb?: ResultadoAlbanileria | null;
}

const TOL_EJE = 0.05;                 // m: la huella de la columna o el eje de la viga a esta distancia del eje del pórtico
const TERRENO = 0.6;                  // m, terreno natural afuera de la primera y la última columna
const BANDA = 0.30, BANDA_FONDO = 0.15;   // m, suelo achurado alrededor de cada excavación y bajo el solado
const BAJO_PISO = 0.25;               // m, suelo achurado bajo el falso piso y en el terreno de afuera
const R_BURBUJA = 0.25;

/** Ejes con vigas o columnas, para elegir el pórtico. */
export function ejesConPortico(ed: Edificio): string[] {
  return ed.ejes.filter((e) => ed.vigas.some((v) => enEje(e, ...ejeFisico(v.x1, v.y1, v.x2, v.y2, v.excentricidad)))).map((e) => e.nombre);
}

type Eje = Edificio["ejes"][number];
/** El tramo (x1, y1)–(x2, y2) va por el eje e (orientación «X»: x constante; «Y»: y constante). */
const enEje = (e: Eje, x1: number, y1: number, x2: number, y2: number, tol = 0.3) =>
  e.orientacion === "X" ? Math.abs(x1 - e.coordenada) < tol && Math.abs(x2 - e.coordenada) < tol
    : Math.abs(y1 - e.coordenada) < tol && Math.abs(y2 - e.coordenada) < tol;

type Caja = CajaPlano;

const sinO = (d: string) => d.replace(/^Ø/, "");

/** La elevación del eje, lo que no se pudo armar y los elementos que la forman (para contar los diseñados). */
export function planoPortico(d: DatosPortico): { plano: PlanoMuro; avisos: string[]; vigas: string[]; columnas: string[] } | null {
  const { ed } = d;
  const e = ed.ejes.find((q) => q.nombre === d.eje);
  if (!e) return null;
  const S = (x: number, y: number) => (e.orientacion === "X" ? y : x);          // abscisa sobre el eje
  const T = (x: number, y: number) => (e.orientacion === "X" ? x : y);          // distancia al plano del eje
  const zB = baseEdificio(ed).z;
  // NPT = ±0.00; la base del modelo puede estar bajo el piso (empotrado en la cara superior de la zapata)
  const nivC = d.cim ? nivelesCimentacion(d.cim.config, d.cim.zapatas.map((z) => d.cim!.resultado.zapatas[z.id]?.h ?? z.espesor)) : null;
  const pb = nivC?.pb ?? 0, zBase = -pb;
  const Z = (z: number) => z - zB - pb;
  const niveles = [...ed.niveles].sort((a, b) => a.z - b.z);
  const nivelDe = (n: string | null | undefined) => niveles.find((q) => q.nombre === n);
  const avisos: string[] = [];

  // ------------------------------------------------------------------------------------- elementos del pórtico
  // Columnas del modelo en un muro de albañilería: la de confinamiento lleva el armado E.070 de su tipo; la de concreto
  // armado, su diseño a flexocompresión (sin él, también el de E.070)
  const albDe = new Map<string, ColumnaPlantaAlb>(), fisicaAlb = new Map<string, ColumnaPlantaAlb>();
  (d.alb?.columnas ?? []).forEach((q) => { fisicaAlb.set(q.clave, q); (q.ids ?? []).forEach((id) => albDe.set(id, q)); });
  const murosAlb = new Map((d.alb?.muros ?? []).filter((m) => m.material === "albanileria").map((m) => [m.id, m] as const));
  const conE070 = (id: string) => { const q = albDe.get(id); return q && (!q.concreto || !d.columnas[id]) ? q : undefined; };
  const deConfinamiento = (id: string) => { const q = albDe.get(id); return !!q && !q.concreto; };
  const centroMuro = (m: MuroAlb) => (S(m.eje[0], m.eje[1]) + S(m.eje[2], m.eje[3])) / 2;
  const cols = ed.columnas.map((c) => ({ c, f: columnaFisica(c, d.offsets[c.id]) })).filter(({ f }) => {
    const ts = huellaColumna(f).map(([x, y]) => T(x, y));
    return Math.min(...ts) - TOL_EJE <= e.coordenada && Math.max(...ts) + TOL_EJE >= e.coordenada;
  }).map(({ c, f }) => {
    const ss = huellaColumna(f).map(([x, y]) => S(x, y)), nv = nivelDe(c.nivel) ?? niveles[0];
    let s0 = Math.min(...ss), s1 = Math.max(...ss);
    // La de confinamiento que E.070 agrandó crece hacia su muro (su cara exterior es el extremo del muro), como su elevación
    const q = conE070(c.id), w = q ? (e.orientacion === "X" ? q.by : q.bx) / 100 : 0;
    if (q && w > s1 - s0 + 0.01) {
      const lados = q.muros.map((id) => murosAlb.get(id)).filter((m): m is MuroAlb => !!m && m.nivel === nv.nombre && enEje(e, ...m.eje))
        .map((m) => Math.sign(centroMuro(m) - (s0 + s1) / 2));
      if (lados.length && lados.every((k) => k > 0)) s1 = s0 + w;
      else if (lados.length && lados.every((k) => k < 0)) s0 = s1 - w;
      else [s0, s1] = [(s0 + s1 - w) / 2, (s0 + s1 + w) / 2];
    }
    return { c, s0, s1, z0: Z(nv.z - nv.altura), z1: Z(topeColumna(c, nv.z)), nivel: nv.nombre };
  });
  const vigas = ed.vigas.filter((v) => enEje(e, ...ejeFisico(v.x1, v.y1, v.x2, v.y2, v.excentricidad)));
  if (!cols.length && !vigas.length) return null;


  const L = lienzo(`Pórtico eje ${e.nombre}`, 1);
  const HT = L.HT;
  const concreto: Caja[] = [];          // el suelo no se achura sobre esto

  // Proyección del refuerzo 3D de las columnas sobre el plano del eje; lo que cae en la misma línea se dibuja una vez
  const vistos = new Set<string>();
  const clave = (pts: P2[]) => pts.map(([x, y]) => `${Math.round(x * 200)},${Math.round(y * 200)}`).join(";");
  const trazar = (pts: P2[], rol: "barra" | "estribo", db: number) => {
    const k = clave(pts);
    if (vistos.has(k)) return;
    vistos.add(k);
    L.linea(rol === "barra" ? "acero" : "estribos", rol, pts, { grosor: db });
  };
  const proyectar = (r: Refuerzo3D): P2[] => {
    const p = r.puntos.map(([x, y, z]): P2 => [S(x, y), Z(z)]);
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    const ancho = Math.max(...xs) - Math.min(...xs), alto = Math.max(...ys) - Math.min(...ys);
    if (ancho < 2e-3) return [[xs[0], Math.min(...ys)], [xs[0], Math.max(...ys)]];
    if (alto < 2e-3) return [[Math.min(...xs), ys[0]], [Math.max(...xs), ys[0]]];          // estribo de columna: horizontal
    return r.cerrada ? [...p, p[0]] : p;
  };

  // ------------------------------------------------------------------------------------- cimentación
  const cim = d.cim;
  const hr = cim?.config.hr ?? 0, rc = (cim?.config.recubrimiento ?? 7.5) / 100;
  // Los apoyos de las vigas de cimentación: nudos del modelo de la cimentación (el importado para ella, si hay)
  const edC = cim?.edificioCim ?? ed;
  const base = cim ? columnasBase(edC, cim.edificioCim ? {} : d.offsets).filter((q) => cim.edificioCim || cols.some((c) => c.c.id === q.c.id)) : [];
  // Vigas de cimentación del eje: sus dos apoyos (columnas del pórtico o nudos de placa) sobre el eje
  const placas = cim ? placasBase(edC) : [];
  const enEsteEje = (q: ApoyoVigaCim) => { const ts = q.huella.map(([x, y]) => T(x, y)); return Math.min(...ts) - TOL_EJE <= e.coordenada && Math.max(...ts) + TOL_EJE >= e.coordenada; };
  const apoyosVC = new Map<string, [ApoyoVigaCim, ApoyoVigaCim]>();
  cim?.vigas.forEach((v) => { const ab = apoyosVigaCim(v, base, placas); if (ab && ab.every(enEsteEje)) apoyosVC.set(v.id, ab); });
  const nudosPlaca = [...new Map([...apoyosVC.values()].flat().filter((q) => q.placa).map((q) => [q.clave, q] as const)).values()];
  const zapatas = new Map<string, { z: Zapata; s0: number; s1: number; zb: number; h: number }>();
  [...base, ...nudosPlaca].forEach((q) => {
    const z = cim ? zapataDe(q, cim.zapatas) : undefined;
    if (!z || !cim || zapatas.has(z.id)) return;
    const h = cim.resultado.zapatas[z.id]?.h ?? z.espesor, ss = poligonoCaja(z).map(([x, y]) => S(x, y));
    zapatas.set(z.id, { z, s0: Math.min(...ss), s1: Math.max(...ss), zb: nivC ? nivC.nfz(h) : -(hr + h), h });
  });
  const zapVals = [...zapatas.values()].sort((m, n) => m.s0 - n.s0);
  const zapEn = (q: { cx: number; cy: number } | undefined) => { const z = q && cim ? zapataDe(q, cim.zapatas) : undefined; return z ? zapatas.get(z.id) : undefined; };
  const zapDe = (id: string) => zapEn(base.find((b) => b.c.id === id));
  const solados: [number, number, number][] = [];
  const tipos = cim ? tiposZapata(cim.zapatas, cim.resultado) : new Map();
  zapVals.forEach(({ z, s0, s1, zb, h }) => {
    L.linea("concreto", "contorno", rect(s0, zb, s1, zb + h), { cerrado: true });
    concreto.push([s0, zb, s1, zb + h]);
    solados.push([s0, s1, zb]);
    const r = cim!.resultado.zapatas[z.id];
    if (!r) return;
    // Parrilla: las barras del eje con sus ganchos y las de la otra dirección como puntos
    const [fl, ft] = e.orientacion === "X" ? [r.flexion.y, r.flexion.x] : [r.flexion.x, r.flexion.y];
    const capa = (f: typeof fl, sup: boolean, zc: number, pasante: boolean) => {
      const dd = sup ? f.diametro_sup : f.diametro_inf, s = sup ? f.s_sup : f.s_inf;
      if (!dd || !s) return null;
      const db = diametroCm(dd) / 100;
      if (pasante) {
        const g = f.gancho || sup ? gancho(db) * (sup ? -1 : 1) : 0, a = s0 + rc, b = s1 - rc;
        L.linea("acero", "barra", g ? [[a, zc + g], [a, zc], [b, zc], [b, zc + g]] : [[a, zc], [b, zc]], { grosor: db });
      } else posiciones(s0 + rc + db, s1 - rc - db, s).forEach((x) => L.barra([x, zc], Math.max(0.006, db / 2)));
      return { db, texto: `Ø${sinO(dd)}@${formatoCota(s)}` };
    };
    const zi = zb + rc;
    const dbl = fl.diametro_inf ? diametroCm(fl.diametro_inf) / 100 : 0.016, dbt = ft.diametro_inf ? diametroCm(ft.diametro_inf) / 100 : 0.016;
    const inf1 = capa(fl, false, zi + dbl / 2, true), inf2 = capa(ft, false, zi + dbl + dbt / 2, false);
    const zs = zb + h - rc;
    const sup1 = fl.diametro_sup ? capa(fl, true, zs - diametroCm(fl.diametro_sup) / 100 / 2, true) : null;
    const sup2 = ft.diametro_sup ? capa(ft, true, zs - (fl.diametro_sup ? diametroCm(fl.diametro_sup) / 100 : 0) - diametroCm(ft.diametro_sup) / 100 / 2, false) : null;
    // Separadores bajo la parrilla (dados de concreto de 7 cm)
    posiciones(s0 + 0.20, s1 - 0.20, 0.50).forEach((x) => L.linea("concreto", "limite", rect(x - 0.025, zb, x + 0.025, zi), { cerrado: true }));
    const xm = s0 + (s1 - s0) * 0.2, yAba = zb - SOLADO - BANDA_FONDO - 1.8 * HT;
    if (inf1) rotuloBarra(L, xm, zi + dbl / 2, yAba, inf1.texto);
    if (inf2) rotuloBarra(L, xm + 0.10, zi + dbl + dbt / 2, yAba - 1.6 * HT, inf2.texto);
    if (sup1) rotuloBarra(L, s1 - (s1 - s0) * 0.2, zs, zb + h + 1.4 * HT, sup1.texto);
    if (sup2) rotuloBarra(L, s1 - (s1 - s0) * 0.2 + 0.10, zs, zb + h + 3.0 * HT, sup2.texto);
    L.texto("rotulos", tipos.get(z.id)?.nombre ?? z.id, [s0 + 0.05, zb + h - 1.6 * HT], "izq", "acero");
  });
  // Llamadas del solado (primera zapata) y de los separadores (última), como los detalles de referencia
  const llamada = (p: P2, q: P2, lineas: string[]) => {
    const dir = q[0] >= p[0] ? 1 : -1;
    L.linea("rotulos", "guia", [p, q, [q[0] + dir * 0.10, q[1]]]);
    lineas.forEach((t, i) => L.texto("rotulos", t, [q[0] + dir * 0.14, q[1] - 0.35 * HT - i * 1.6 * HT], dir > 0 ? "izq" : "der"));
  };
  if (zapVals.length) {
    const z0 = zapVals[0], zn = zapVals[zapVals.length - 1];
    llamada([z0.s0 + 0.12, z0.zb - SOLADO / 2], [z0.s0 - 0.25, z0.zb - SOLADO - BANDA_FONDO - 0.05], ["SOLADO (e=.10)", "C:H: 1:12"]);
    llamada([zn.s1 - 0.20, zn.zb + rc / 2], [zn.s1 + 0.25, zn.zb - SOLADO - BANDA_FONDO - 0.05], ["Separadores", "e = 7 cm", `f'c = ${cim!.config.fc} kgf/cm²`]);
  }
  // Vigas de cimentación del eje (cada viga continua con su armado, como su detalle; el fondo al nivel de la zapata más alta)
  const vcs = cim ? cim.vigas.filter((v) => apoyosVC.has(v.id)) : [];
  const gruposVC: VigaCimentacion[][] = [];
  vcs.forEach((v) => {
    if (gruposVC.some((g) => g.includes(v))) return;
    const ids = cim!.resultado.grupos_vigas?.find((g) => g.includes(v.id)) ?? [v.id];
    gruposVC.push(vcs.filter((w) => ids.includes(w.id)));
  });
  const vigasCim: Caja[] = [];
  gruposVC.forEach((g) => {
    const v0 = g[0];
    const aps = [...new Map(g.flatMap((v) => apoyosVC.get(v.id)!).map((q) => [q.clave, q] as const)).values()]
      .map((q) => { const ss = q.huella.map(([x, y]) => S(x, y)); return { q, s0: Math.min(...ss), s1: Math.max(...ss) }; }).sort((m, n) => m.s0 - n.s0);
    if (aps.length < 2) return;
    const zbs = aps.map((p) => zapEn(p.q)).filter((q): q is NonNullable<typeof q> => !!q).map((q) => q.zb);
    const yb = zbs.length ? Math.max(...zbs) : nivC ? -nivC.df : -(hr + v0.h), yt = yb + v0.h;
    const x0 = aps[0].s0, x1 = aps[aps.length - 1].s1;
    L.linea("concreto", "contorno", rect(x0, yb, x1, yt), { cerrado: true });
    concreto.push([x0, yb, x1, yt]);
    vigasCim.push([x0, yb, x1, yt]);
    let xs = x0;
    zapVals.filter((q) => Math.abs(q.zb - yb) < 1e-6 && q.s1 > x0 && q.s0 < x1).forEach((q) => { if (q.s0 > xs + 1e-6) solados.push([xs, q.s0, yb]); xs = Math.max(xs, q.s1); });
    if (x1 > xs + 1e-6) solados.push([xs, x1, yb]);
    const rvs = g.map((v) => cim!.resultado.vigas[v.id]);
    if (rvs.some((r) => !r)) return;
    const { a } = armadoVigaCim(aps.map((c) => ({ x0: c.s0, x1: c.s1 })), g.map((v, i) => {
      const [pa, pb] = apoyosVC.get(v.id)!, sa = S(pa.cx, pa.cy);
      return { rv: rvs[i], xA: sa, sentido: S(pb.cx, pb.cy) >= sa ? 1 : -1 };
    }), v0.h, rc, cim!.config.fc);
    armadoVigaPlano(L, a, { x: (x) => x, y: (y) => yb + y }, true);
    const nombre = g.length > 1 ? `${g[0].id}-${g[g.length - 1].id}` : v0.id;
    L.texto("rotulos", `${nombre} (${formatoCota(v0.b)}x${formatoCota(v0.h)}) - VER DETALLE`, [(aps[0].s1 + aps[1].s0) / 2, yb - SOLADO - BANDA_FONDO - 1.8 * HT]);
  });
  // Placas que reciben vigas de cimentación: sus paneles que corta el eje, cortados sobre el NPT como en su detalle
  [...new Map(nudosPlaca.map((q) => [q.id, q] as const)).values()].forEach((q) => {
    const tramos = placas.filter((p) => p.label === q.id).map((p) => huellaMuro(p)).filter((h) => {
      const ts = h.map(([x, y]) => T(x, y));
      return Math.min(...ts) - TOL_EJE <= e.coordenada && Math.max(...ts) + TOL_EJE >= e.coordenada;
    }).map((h) => { const ss = h.map(([x, y]) => S(x, y)); return [Math.min(...ss), Math.max(...ss)] as [number, number]; }).sort((m, n) => m[0] - n[0]);
    const unidos: [number, number][] = [];
    tramos.forEach(([a, b]) => { const k = unidos[unidos.length - 1]; if (k && a <= k[1] + 1e-3) k[1] = Math.max(k[1], b); else unidos.push([a, b]); });
    const zap = zapEn(q), y0 = zap ? zap.zb + zap.h : vigasCim.length ? Math.min(...vigasCim.map((c) => c[1])) : nivC ? -nivC.df : -hr;
    unidos.forEach(([s0, s1]) => { columnaCortada(L, s0, s1, y0, SOBRE_NPT, q.etiqueta); concreto.push([s0, y0, s1, SOBRE_NPT]); });
  });
  // Solado continuo a cada nivel
  unirSolados(solados).forEach(([x0, x1, y]) => {
    L.linea("concreto", "limite", rect(x0, y - SOLADO, x1, y), { cerrado: true });
    L.achurar("solado", [rect(x0, y - SOLADO, x1, y)]);
    concreto.push([x0, y - SOLADO, x1, y]);
  });

  // ------------------------------------------------------------------------------------- columnas
  /**
   * Armado E.070 de una columna de confinamiento de su tipo (o de una de concreto armado sin diseño P-M), centrada en sc y
   * de z0 a z1: las barras de su sección proyectadas sobre el eje y sus estribos en la altura libre del muro, con su
   * distribución (lib/albanileria3d.ts: seccionAlb y posicionesEstribos, las del 3D). En el primer piso las barras bajan a
   * la zapata con gancho o al cimiento corrido con su pata hacia el muro, con los estribos bajo el ladrillo y dentro del
   * apoyo de armado3d.estribosApoyo (los del 3D); en el último rematan en la solera.
   */
  const armadoAlb = (q: ColumnaPlantaAlb, sc: number, nivelCol: string, z0: number, z1: number, zap?: { zb: number; h: number }) => {
    const cfgAlb = d.alb!.config, recA = cfgAlb.recubrimiento / 100, sec = seccionAlb(q.bx, q.by, q.armado.barras, q.estribos.d, cfgAlb.recubrimiento);
    const sDe = (x: number, y: number) => sc + (e.orientacion === "X" ? y : x) / 100;
    const ms = q.muros.map((id) => murosAlb.get(id)).filter((m): m is MuroAlb => !!m && m.nivel === nivelCol);
    const enEste = ms.filter((m) => enEje(e, ...m.eje)), piso = Math.max(0, ...ms.map((m) => m.piso));
    const lado = Math.sign(enEste.reduce((s, m) => s + centroMuro(m) - sc, 0));          // hacia su muro (0: el muro cruza el eje)
    const tope = !q.muros.some((id) => (murosAlb.get(id)?.piso ?? 0) > piso);
    const ci = cim && Math.abs(z0 - zBase) < 1e-3 ? enEste.find((m) => m.cimiento)?.cimiento : null;   // el cimiento que se dibuja
    const posiciones = new Map<number, number>();                          // abscisa (mm) → diámetro mayor (m)
    sec.barras.forEach((b) => { const k = Math.round(sDe(b.x, b.y) * 1000); posiciones.set(k, Math.max(posiciones.get(k) ?? 0, diametroAlb(b.d) / 100)); });
    posiciones.forEach((db, k) => {
      const x = k / 1000, pata = gancho(db), arriba: P2 = [x, tope ? z1 - recA - 0.01 : z1];
      let pts: P2[] = [[x, z0], arriba];
      if (zap) { const yA = zap.zb + rc + 0.04; pts = [[x + pata * (x < sc ? -1 : 1), yA], [x, yA], arriba]; }
      else if (ci) { const yA = ci.sobrecimiento.sobre_npt - ci.sobrecimiento.h - ci.h + 0.10; pts = [...(lado ? [[x + lado * pata, yA] as P2] : []), [x, yA], arriba]; }
      if (tope && lado) pts.push([x + lado * pata, arriba[1]]);
      trazar(pts, "barra", db);
    });
    const hs = Math.max(0, ...ms.map((m) => m.solera.h / 100));
    const za = (Math.abs(z0 - zBase) < 1e-3 ? 0 : z0) + (ci ? ci.sobrecimiento.sobre_npt : 0), zb = z1 - hs;
    const ext = sec.estribo.puntos.map(([x, y]) => sDe(x, y)), a = Math.min(...ext), b = Math.max(...ext), dbE = diametroAlb(q.estribos.d) / 100;
    const zs = posicionesEstribos(q.estribos.texto, zb - za).map((s) => za + s);
    const ap = zap ? { cara: zap.zb + zap.h, anclaje: zap.zb + rc + 0.04 }
      : ci ? { cara: ci.sobrecimiento.sobre_npt - ci.sobrecimiento.h, anclaje: ci.sobrecimiento.sobre_npt - ci.sobrecimiento.h - ci.h + 0.10, ciclopeo: true } : null;
    // E.070 8.6.3-a.3: en el sobrecimiento @ 10 cm como máximo y 2 más en la unión con la solera (como el 3D)
    const ea = ap ? estribosApoyo(ap, za, zs[0] ?? za, Math.min(separacionConfinada(q.estribos.texto), 0.10)) : null;
    const nudo = hs > 0 ? [zb + hs / 3, zb + (2 * hs) / 3] : [];
    [...(ea ? [...ea.apoyo, ...ea.enterrados] : []), ...zs, ...nudo].forEach((z) => trazar([[a, z], [b, z]], "estribo", dbE));
  };
  const pilas = new Map<string, typeof cols>();                           // una pila por columna en planta
  cols.forEach((c) => { const k = `${Math.round(c.s0 * 100)}|${Math.round(c.s1 * 100)}`; pilas.set(k, [...(pilas.get(k) ?? []), c]); });
  const yFp = -FALSO_PISO;
  const primeros = cols.filter((c) => Math.abs(c.z0 - zBase) < 1e-3).sort((m, n) => m.s0 - n.s0);
  pilas.forEach((pila) => {
    pila.sort((m, n) => m.z0 - n.z0);
    const c0 = pila[0], tope = pila[pila.length - 1];
    const zap = Math.abs(c0.z0 - zBase) < 1e-3 ? zapDe(c0.c.id) : undefined;
    const zIni = zap ? zap.zb + zap.h : c0.z0;
    [c0.s0, c0.s1].forEach((x) => L.linea("concreto", "limite", [[x, zIni], [x, tope.z1]]));
    L.linea("concreto", "limite", [[c0.s0, tope.z1], [c0.s1, tope.z1]]);
    concreto.push([c0.s0, zIni, c0.s1, tope.z1]);
    pila.forEach((c) => {
      const vigaArriba = vigas.find((v) => v.nivel === c.nivel);
      const hv = vigaArriba ? (d.disenos[vigaArriba.id_viga]?.tramos_render[0]?.h_cm ?? vigaArriba.h) / 100 : 0;
      const nombre = deConfinamiento(c.c.id) ? albDe.get(c.c.id)!.tipo : c.c.label;
      L.texto("rotulos", nombre, [c.s1 + HT, (c.z0 + c.z1 - hv) / 2], "centro", "texto", 90);     // junto a su cara: los estribos no lo tapan
      const qa = conE070(c.c.id);
      if (qa) {
        const aviso = `${c.c.label}: sin diseño a flexocompresión, se dibuja el armado de E.070`;
        if (qa.concreto && !avisos.includes(aviso)) avisos.push(aviso);
        armadoAlb(qa, (c.s0 + c.s1) / 2, c.nivel, c.z0, c.z1, c === c0 ? zap : undefined);
        return;
      }
      const a = d.columnas[c.c.id];
      if (!a) { avisos.push(`${c.c.label} (${c.nivel}): sin diseño`); return; }
      const f = columnaFisica(c.c, d.offsets[c.c.id]), abs = (y: number) => y + zB + pb;          // inversa de Z
      // Primer piso: los estribos bajo el NPT y dentro de la zapata, los mismos del 3D (armado3d: estribosApoyo)
      const apoyo = zap && c === c0 ? { cara: abs(zap.zb + zap.h), anclaje: abs(zap.zb + rc + 0.04) } : undefined;
      refuerzoColumna(a, abs(c.z0), abs(c.z1), { dx: f.x - c.c.x, dy: f.y - c.c.y }, apoyo, false).forEach((r) => {
        const p = proyectar(r);
        if (r.tipo === "estribo") { trazar(p, "estribo", r.db); return; }
        // Primer piso: la barra baja a la zapata y termina en gancho hacia afuera, sobre la parrilla
        if (zap && c === c0) {
          const x = p[0][0], db = r.db, yA = zap.zb + rc + 0.04, g = gancho(db) * (x < (c.s0 + c.s1) / 2 ? -1 : 1);
          trazar([[x + g, yA], [x, yA], [x, p[1][1]]], "barra", db);
        } else trazar(p, "barra", r.db);
      });
    });
  });

  // ------------------------------------------------------------------------------------- muros de albañilería del eje
  const tapados: [number, number][] = [];       // vanos del primer piso con muro: ahí no va el falso piso
  const cimientos: Caja[] = [];
  const soleras: { viga: string; a: number; b: number }[] = [];   // paños con una viga del modelo encima: ahí es la solera
  const colEn = (nivelMuro: string, a: number, b: number) => cols.find((k) => k.nivel === nivelMuro && k.s0 < b - 0.02 && k.s1 > a + 0.02);
  (d.alb?.muros ?? []).filter((m) => m.material === "albanileria" && enEje(e, ...m.eje)).forEach((m) => {
    const nv = nivelDe(m.nivel), cfgAlb = d.alb?.config;
    if (!nv || !cfgAlb) return;
    const sa = S(m.eje[0], m.eje[1]), sb = S(m.eje[2], m.eje[3]), s0 = Math.min(sa, sb), z0 = Z(nv.z - nv.altura), z1 = Z(nv.z);
    // Caras de sus columnas de confinamiento sobre el eje (el motor las da desde el origen del muro)
    const caras = m.columnas.map((c) => {
      const x = Math.min(Math.max(c.s - c.D / 200, 0), Math.max(m.L - c.D / 100, 0)), a = sb >= sa ? s0 + x : s0 + m.L - x - c.D / 100;
      return { c, a, b: a + c.D / 100 };
    }).sort((p, q) => p.a - q.a);
    caras.forEach(({ c, a, b }) => {                                       // las que no están en el modelo se dibujan aquí
      if (colEn(m.nivel, a, b)) return;
      [a, b].forEach((x) => L.linea("concreto", "limite", [[x, z0], [x, z1]]));
      concreto.push([a, z0, b, z1]);
      if (b - a >= 1.3 * HT) L.texto("rotulos", c.tipo, [(a + b) / 2, (z0 + z1) / 2], "centro", "texto", 90);
      const q = fisicaAlb.get(c.clave);
      if (q) armadoAlb(q, (a + b) / 2, m.nivel, z0, z1);
    });
    const primero = Math.abs(z0 - zBase) < 1e-3, ci = cim && primero ? m.cimiento : null, y0 = (primero ? 0 : z0) + (ci ? ci.sobrecimiento.sobre_npt : 0), hs = m.solera.h / 100;
    const lineas = cfgAlb.ladrillo.split("|").map((t) => t.trim()).filter(Boolean), IL = 1.6 * HT;
    // Solera: sección y acero de su tipo (lib/albanileria3d.ts: seccionAlb, como el 3D)
    const sol = seccionAlb(m.solera.b, m.solera.h, m.solera.armado.barras, m.solera.estribos.d, cfgAlb.recubrimiento), zc = z1 - hs / 2;
    const ySol = sol.estribo.puntos.map(([, y]) => zc + y / 100), dbE = diametroAlb(m.solera.estribos.d) / 100;
    caras.slice(0, -1).forEach((q, i) => {
      // De cara a cara de las columnas que lo confinan: las del modelo mandan
      const izq = colEn(m.nivel, q.a, q.b), der = colEn(m.nivel, caras[i + 1].a, caras[i + 1].b);
      const a = izq ? izq.s1 : q.b, b = der ? der.s0 : caras[i + 1].a, xc = (a + b) / 2;
      if (b - a < 0.05) return;
      // La viga del modelo que va sobre el paño es su solera: ahí no se dibuja con el diseño de vigas
      const viga = vigas.find((v) => v.nivel === m.nivel && Math.min(S(v.x1, v.y1), S(v.x2, v.y2)) < xc && Math.max(S(v.x1, v.y1), S(v.x2, v.y2)) > xc);
      if (viga) soleras.push({ viga: viga.id_viga, a, b });
      const yS = z1 - hs;
      [z1, yS].forEach((y) => L.linea("concreto", "limite", [[a, y], [b, y]]));
      posicionesEstribos(m.solera.estribos.texto, b - a).forEach((s) => trazar([[a + s, Math.min(...ySol)], [a + s, Math.max(...ySol)]], "estribo", dbE));
      // Su nombre bajo ella, en el ladrillo (dentro lo cruzan sus estribos y barras), sin juntas detrás
      const nombre = `${m.solera.tipo} (${formatoCota(m.solera.b / 100)}x${formatoCota(m.solera.h / 100)})`, ventanas: CajaPlano[] = [];
      if (cabeTexto(L, nombre, b - a - 0.2)) {
        const yN = yS - 0.06 - HT / 2, wN = anchoRomans(nombre, HT) / 2 + 0.04;
        L.texto("rotulos", nombre, [xc, yN]);
        ventanas.push([xc - wN, yN - HT / 2 - 0.02, xc + wN, yS]);
      }
      const yc = (y0 + yS) / 2, cabe = lineas.length > 0 && cabeTexto(L, lineas.reduce((p, t) => (t.length > p.length ? t : p)), b - a - 0.2);
      const w = cabe ? Math.max(...lineas.map((t) => anchoRomans(t, HT))) / 2 + 0.04 : 0, alto = (lineas.length * IL) / 2 + 0.01;
      if (cabe) ventanas.push([xc - w, yc - alto, xc + w, yc + alto]);
      dibujarPano(L, a, b, y0, yS, m.t, cfgAlb, { ventanas });
      if (cabe) lineas.forEach((t, k) => L.texto("rotulos", t, [xc, yc + ((lineas.length - 1) / 2 - k) * IL]));
      if (!ci) return;
      const yCim = y0 - ci.sobrecimiento.h, nfc = yCim - ci.h;
      L.linea("concreto", "limite", rect(a, yCim, b, y0), { cerrado: true });
      L.achurar("sobrecimiento", [rect(a, yCim, b, y0)]);
      L.linea("concreto", "limite", rect(a, nfc, b, yCim), { cerrado: true });
      L.achurar("piedra", [rect(a, nfc, b, yCim)]);
      if (cabeTexto(L, "SOBRECIMIENTO", b - a)) L.texto("rotulos", "SOBRECIMIENTO", [xc, (yCim + y0) / 2]);
      if (cabeTexto(L, "CIMIENTO CORRIDO", b - a)) L.texto("rotulos", "CIMIENTO CORRIDO", [xc, (nfc + yCim) / 2]);
      concreto.push([a, nfc, b, y0]);
      cimientos.push([a, nfc, b, yCim]);
      tapados.push([a, b]);
    });
    // Barras de la solera: de extremo a extremo del muro, con su pata hacia abajo dentro de las columnas extremas
    const recA = cfgAlb.recubrimiento / 100, sA0 = Math.min(sa, sb), barras = new Map<number, { db: number; sup: boolean }>();
    sol.barras.forEach((q) => { const k = Math.round((zc + q.y / 100) * 1000); barras.set(k, { db: Math.max(barras.get(k)?.db ?? 0, diametroAlb(q.d) / 100), sup: q.y > 0 }); });
    barras.forEach(({ db, sup }, k) => {
      const z = k / 1000, pata = gancho(db), x0 = sA0 + recA + dbE + db / 2 + (sup ? 0.03 : 0), x1 = sA0 + m.L - (x0 - sA0);
      trazar([[x0, z - pata], [x0, z], [x1, z], [x1, z - pata]], "barra", db);
    });
  });

  // ------------------------------------------------------------------------------------- falso piso y suelo natural
  const sMinC = Math.min(...cols.map((c) => c.s0)), sMaxC = Math.max(...cols.map((c) => c.s1));
  if (cim && primeros.length) {
    primeros.slice(0, -1).forEach((p, i) => {
      const x0 = p.s1, x1 = primeros[i + 1].s0;
      if (x1 <= x0 + 1e-6 || tapados.some(([a, b]) => Math.min(b, x1) - Math.max(a, x0) > 0.5 * (x1 - x0))) return;
      falsoPiso(L, x0, x1);
      concreto.push([x0, yFp, x1, 0]);
    });
    nivel(L, primeros.length > 1 ? primeros[0].s1 + (primeros[1].s0 - primeros[0].s1) * 0.45 : primeros[0].s1 + 0.4, 0, "NPT");
    // Suelo achurado en bandas: alrededor de cada excavación, sobre las vigas de cimentación, bajo el falso piso y afuera
    const suelo: Caja[] = [];
    const agregar = (r: Caja) => restar(r, [...concreto, ...suelo]).forEach((q) => { suelo.push(q); L.achurar("terreno", [rect(...q)]); });
    zapVals.forEach((q) => agregar([q.s0 - BANDA, q.zb - SOLADO - BANDA_FONDO, q.s1 + BANDA, 0]));
    cimientos.forEach(([a, yb, b]) => agregar([a, yb - BANDA_FONDO, b, yb]));
    vigasCim.forEach(([x0, yb, x1, yt]) => { agregar([x0, yb - SOLADO - BANDA_FONDO, x1, yb]); if (yt < yFp) agregar([x0, yt, x1, yFp]); });
    primeros.slice(0, -1).forEach((p, i) => { if (primeros[i + 1].s0 > p.s1) agregar([p.s1, yFp - BAJO_PISO, primeros[i + 1].s0, yFp]); });
    const izq = Math.min(primeros[0].s0, ...zapVals.map((q) => q.s0 - BANDA)), der = Math.max(primeros[primeros.length - 1].s1, ...zapVals.map((q) => q.s1 + BANDA));
    ([[izq - TERRENO, izq, primeros[0].s0, izq - TERRENO], [der, der + TERRENO, primeros[primeros.length - 1].s1, der + TERRENO]] as const).forEach(([a, b, cara, borde]) => {
      agregar([a, -BAJO_PISO, b, 0]);
      const [g0, g1] = [Math.min(borde, cara), Math.max(borde, cara)];
      L.linea("concreto", "limite", [[g0, 0], [g1, 0]]);
      roturaVertical(L, borde, -BAJO_PISO, 0);
      cesped(L, g0, g1);
    });
  }

  // ------------------------------------------------------------------------------------- vigas (el plano de vigas)
  const nombresNiveles = niveles.map((n) => n.nombre);
  const letras = new Map<string, string>();
  const cortes: { s: SeccionTransversal; letra: string; yTop: number }[] = [];
  const soloSolera = new Set<string>();             // vigas que en todo su largo son soleras de muros: no piden diseño
  vigas.forEach((v) => {
    const nv = nivelDe(v.nivel);
    if (!nv) return;
    const zTop = Z(nv.z + (v.dz_superior ?? 0));
    const p = d.disenos[v.id_viga];
    const bajo = soleras.filter((q) => q.viga === v.id_viga).map((q): [number, number] => [q.a, q.b]);   // paños donde es solera
    if (!p) {
      const [x1, y1, x2, y2] = ejeFisico(v.x1, v.y1, v.x2, v.y2, v.excentricidad);
      // sin diseño: la viga cortada en las caras de las columnas de su nivel y fuera de los muros (ahí es su solera)
      let partes: [number, number][] = [[Math.min(S(x1, y1), S(x2, y2)), Math.max(S(x1, y1), S(x2, y2))]];
      [...cols.filter((c) => c.nivel === v.nivel).map((c): [number, number] => [c.s0, c.s1]), ...bajo].forEach(([c0, c1]) => {
        partes = partes.flatMap(([a, b]): [number, number][] => [[a, Math.min(b, c0)], [Math.max(a, c1), b]]).filter(([a, b]) => b > a + 1e-3);
      });
      if (bajo.length && !partes.some(([a, b]) => b - a > 0.05)) { soloSolera.add(v.id_viga); return; }
      avisos.push(`${v.label}: sin diseño`);
      partes.forEach(([a, b]) => [zTop, zTop - v.h / 100].forEach((y) => L.linea("concreto", "contorno", [[a, y], [b, y]])));
      return;
    }
    const s0 = S(...puntoViga(v, 0)), k = S(...puntoViga(v, 1)) - s0;
    let pl = payloadPlanoViga(p, v, ed, d.offsets, d.ediciones[v.id_viga] ?? {}, d.edicionesEstribos[v.id_viga] ?? {}, d.montajeApagado?.[v.id_viga] ?? []);
    if (bajo.length) {
      pl = recortarViga(pl, bajo.map(([a, b]): [number, number] => [(a - s0) / k, (b - s0) / k]));
      if (!pl.tramos_render.length) { soloSolera.add(v.id_viga); return; }
    }
    const H = pl.geometria_global.altura_maxima;
    const M = { x: (x: number) => s0 + k * x, y: (y: number) => zTop - H + y };
    // Concreto: cara superior e inferior de cada tramo (las columnas ponen sus caras); un volado lleva su cara
    pl.tramos_render.forEach((t) => {
      const a = M.x(t.x_inicio), b = M.x(t.x_fin);
      L.linea("concreto", "contorno", [[a, M.y(H)], [b, M.y(H)]]);
      L.linea("concreto", "contorno", fondoTramo(t).map(([x, y]): P2 => [M.x(x), M.y(y)]));
      [a, b].forEach((x, i) => { if (!cols.some((c) => c.nivel === v.nivel && x >= c.s0 - 0.02 && x <= c.s1 + 0.02)) L.linea("concreto", "contorno", [[x, M.y(t.y_fondo + subidaTramo(t, i ? t.x_fin : t.x_inicio))], [x, M.y(H)]]); });
    });
    const yEst = armadoVigaPlano(L, pl, M);
    // Un corte por viga: al centro de su tramo más largo, al lado del rótulo de la corrida
    const t = pl.tramos_render.reduce((m, q) => (q.x_fin - q.x_inicio > m.x_fin - m.x_inicio ? q : m), pl.tramos_render[0]);
    const sc = t ? (pl.secciones_transversales ?? []).filter((q) => q.tramo_idx === t.tramo_idx) : [];
    const s = sc.find((q) => q.posicion === "centro") ?? sc[Math.floor(sc.length / 2)];
    if (t && s) {
      const xc = (t.x_inicio + t.x_fin) / 2;
      const xk = Math.abs(s.x_global - xc) < 0.35 ? Math.min(t.x_fin - 0.20, xc + 0.35) : s.x_global;
      const letra = letraSeccion(s, letras);
      marcaCorte(L, M.x(xk), M.y(t.y_fondo), M.y(H), letra);
      if (!cortes.some((q) => q.letra === letra)) cortes.push({ s, letra, yTop: zTop });
    }
    // Título como el del plano de vigas: subrayado, desde la cara del primer apoyo, bajo el rótulo de estribos
    const xT = Math.min(...pl.tramos_render.map((q) => Math.min(M.x(q.x_inicio), M.x(q.x_fin)))) + 0.10;
    L.p.textos.push({ capa: "titulos", texto: tituloViga(p.viga?.nombre ?? v.viga?.nombre ?? v.label, nombresNiveles), p: [xT, yEst - 0.30], altura: "titulo", alinear: "izq", subrayado: true });
  });

  // ------------------------------------------------------------------------------------- niveles, ejes y cotas
  const sMin = Math.min(sMinC, ...zapVals.map((q) => q.s0), ...vigas.map((v) => Math.min(S(v.x1, v.y1), S(v.x2, v.y2)))) - (cim ? TERRENO + BANDA : 0);
  const sMax = Math.max(sMaxC, ...zapVals.map((q) => q.s1), ...vigas.map((v) => Math.max(S(v.x1, v.y1), S(v.x2, v.y2)))) + (cim ? TERRENO + BANDA : 0);
  const zTope = Math.max(...cols.map((c) => c.z1), ...vigas.map((v) => Z(nivelDe(v.nivel)?.z ?? zB)));
  const zFondo = Math.min(0, ...zapVals.map((q) => q.zb)) - (cim ? SOLADO + BANDA_FONDO : 0);
  // Niveles a la izquierda: NPT de cada piso y NFZ de cada fondo de zapata
  const xN = sMin - 0.6;
  const cotasZ = new Set<number>([0]);
  niveles.forEach((n) => { const z = Z(n.z); if (z > 1e-3 && z <= zTope + 1e-3) { nivel(L, xN, z, "NPT"); cotasZ.add(z); } });
  nivel(L, xN, 0, "NPT");
  [...new Set(zapVals.map((q) => Math.round(q.zb * 1000) / 1000))].forEach((zb) => nivel(L, xN, zb, "NFZ"));
  // Alturas a la derecha: la cimentación (NPT al fondo de la zapata más profunda), los entrepisos y el total
  const xR = sMax + L.SEP;
  const zs = [...cotasZ].sort((a, b) => a - b);
  // Niveles y ejes del pórtico: cotas de la planta, a la altura de siempre
  if (zapVals.length) L.cota(true, Math.min(...zapVals.map((q) => q.zb)), 0, xR, sMax, undefined, true);
  zs.slice(0, -1).forEach((z, i) => L.cota(true, z, zs[i + 1], xR, sMax, undefined, true));
  if (zs.length > 2) L.cota(true, 0, zs[zs.length - 1], xR + L.FILA, sMax, undefined, true);
  // Ejes que cruzan: burbuja y su línea sobre el pórtico, y una línea corta abajo con las cotas entre ejes (sin cruzar las columnas)
  const cruzan = ed.ejes.filter((q) => q.orientacion !== e.orientacion && q.coordenada >= sMin - 1e-6 && q.coordenada <= sMax + 1e-6)
    .map((q) => ({ s: q.coordenada, nombre: q.nombre })).sort((a, b) => a.s - b.s);
  const yEjeArr = zTope + 1.2, yEjeAba = zFondo - 0.75;
  cruzan.forEach((q) => {
    L.linea("eje", "guia", [[q.s, zTope + 0.75], [q.s, yEjeArr]]);
    L.linea("eje", "guia", [[q.s, yEjeAba], [q.s, yEjeAba + 0.25]]);
    const c: P2 = [q.s, yEjeArr + R_BURBUJA];
    L.linea("rotulos", "guia", Array.from({ length: 24 }, (_, k): P2 => [c[0] + R_BURBUJA * Math.cos((k * Math.PI) / 12), c[1] + R_BURBUJA * Math.sin((k * Math.PI) / 12)]), { cerrado: true });
    L.texto("rotulos", q.nombre, c, "centro", "titulo");
  });
  const yC = yEjeAba - L.SEP;
  cruzan.slice(0, -1).forEach((q, i) => L.cota(false, q.s, cruzan[i + 1].s, yC, yEjeAba, undefined, true));
  if (cruzan.length > 2) L.cota(false, cruzan[0].s, cruzan[cruzan.length - 1].s, yC - L.FILA, yEjeAba, undefined, true);

  // ------------------------------------------------------------------------------------- secciones de las vigas
  // A la derecha, cada una a la altura de su viga (como en el plano de vigas)
  const xS0 = xR + 2 * L.FILA + 0.5, xSig = new Map<number, number>();
  cortes.forEach((q) => {
    const k = Math.round(q.yTop * 100), x = xSig.get(k) ?? xS0;
    xSig.set(k, seccionVigaPlano(L, x, q.yTop, q.s, q.letra) + SEPARACION_SECCIONES);
  });

  // ------------------------------------------------------------------------------------- título y notas
  const yTit = yC - (cruzan.length > 2 ? 2 : 1) * L.FILA - 0.30;
  L.p.textos.push({ capa: "titulos", texto: `DETALLE DE ACERO DE PÓRTICO - EJE ${e.nombre}`, p: [sMin, yTit], altura: "titulo", alinear: "izq", subrayado: true });
  L.texto("rotulos", "ESC.=1/25", [sMin, yTit - 0.14], "izq");
  const notas = ["ARMADO DE COLUMNAS: VER CUADRO DE COLUMNAS", ...(vcs.length ? ["VIGAS DE CIMENTACIÓN: VER DETALLE"] : [])];
  notas.forEach((n, i) => L.texto("rotulos", n, [sMin, yTit - 0.36 - i * 1.6 * HT], "izq"));
  // Para contar lo diseñado: sin las vigas que son soleras ni las columnas de confinamiento (las diseña E.070)
  return { plano: L.cerrar(0.3), avisos, vigas: vigas.filter((v) => !soloSolera.has(v.id_viga)).map((v) => v.id_viga),
    columnas: cols.filter((c) => !deConfinamiento(c.c.id)).map((c) => c.c.id) };
}

/** Tramos de la polilínea `pts` ([x, y]) con a ≤ x ≤ b. */
function recortarPolilinea(pts: number[][], a: number, b: number): number[][][] {
  const out: number[][][] = [];
  let cur: number[][] = [];
  const cerrar = () => { if (cur.length >= 2) out.push(cur); cur = []; };
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], dx = x1 - x0;
    const [t0, t1] = Math.abs(dx) < 1e-9 ? (x0 >= a - 1e-6 && x0 <= b + 1e-6 ? [0, 1] : [1, 0])
      : [Math.max(0, Math.min((a - x0) / dx, (b - x0) / dx)), Math.min(1, Math.max((a - x0) / dx, (b - x0) / dx))];
    if (t0 > t1 + 1e-9) { cerrar(); continue; }
    const P = (t: number) => [x0 + t * dx, y0 + t * (y1 - y0)], p = P(t0), q = P(t1), u = cur[cur.length - 1];
    if (!u || Math.hypot(u[0] - p[0], u[1] - p[1]) > 1e-6) { cerrar(); cur = [p]; }
    cur.push(q);
    if (t1 < 1 - 1e-9) cerrar();
  }
  cerrar();
  return out;
}

/**
 * El plano de una viga sin lo que va sobre los muros de albañilería (`ocupados`, x del payload): ahí la viga es la solera
 * del muro. Quedan sus tramos (dinteles) con lo que está a su lado hasta el paño de muro siguiente: las barras recortadas
 * en la cara de ese paño, sus estribos, cotas, cortes y rótulos. Sin tramos libres, sin nada.
 */
export function recortarViga(pl: PayloadDiseno, ocupados: [number, number][]): PayloadDiseno {
  const oc = ocupados.map(([a, b]): [number, number] => [Math.min(a, b), Math.max(a, b)]).sort((p, q) => p[0] - q[0]);
  const libres: [number, number][] = [];
  let x = -1e3;
  oc.forEach(([a, b]) => { if (a > x + 1e-6) libres.push([x, a]); x = Math.max(x, b); });
  libres.push([x, 1e3]);
  const libre = (a: number, b: number) => libres.reduce((s, [p, q]) => s + Math.max(0, Math.min(b, q) - Math.max(a, p)), 0);
  const tramos = pl.tramos_render.filter((t) => libre(t.x_inicio, t.x_fin) >= 0.5 * (t.x_fin - t.x_inicio));
  const idx = new Set(tramos.map((t) => t.tramo_idx));
  const rangos = libres.filter(([a, b]) => tramos.some((t) => t.x_fin > a && t.x_inicio < b));
  const dentro = (v: number) => rangos.some(([a, b]) => v >= a - 1e-6 && v <= b + 1e-6);
  const barras = pl.barras_despiece.flatMap((br) => {
    const piezas = rangos.flatMap(([a, b]) => recortarPolilinea(br.geometria_svg, a, b))
      .filter((g) => Math.max(...g.map((q) => q[0])) - Math.min(...g.map((q) => q[0])) > 0.02);
    return piezas.map((g, i) => {
      const x0 = Math.min(...g.map((q) => q[0])), x1 = Math.max(...g.map((q) => q[0]));
      return { ...br, id_barra: piezas.length > 1 ? `${br.id_barra}-${i}` : br.id_barra, geometria_svg: g,
        x_inicio: Math.max(br.x_inicio, x0), x_fin: Math.min(br.x_fin, x1),
        gancho_inicio: x0 > br.x_inicio + 1e-3 ? 0 : br.gancho_inicio, gancho_fin: x1 < br.x_fin - 1e-3 ? 0 : br.gancho_fin };
    });
  });
  // Estribos de los apoyos largos (el muro con sus columnas): son de la solera, no de la viga
  const apoyoEnMuro = (i: number) => { const ap = pl.apoyos_render[i]; return !ap || libre(ap.x_inicio, ap.x_fin) < ap.x_fin - ap.x_inicio - 1e-6; };
  return {
    ...pl,
    tramos_render: tramos,
    barras_despiece: barras,
    estribos_render: pl.estribos_render.filter((q) => idx.has(q.tramo_idx)).map((q) => ({ ...q, x_estribos: q.x_estribos.filter(dentro) })),
    estribos_apoyos: (pl.estribos_apoyos ?? []).filter((q) => !apoyoEnMuro(q.apoyo_idx)),
    secciones_transversales: (pl.secciones_transversales ?? []).filter((q) => idx.has(q.tramo_idx) && dentro(q.x_global)),
    cotas: { ...pl.cotas, bastones: pl.cotas.bastones.filter((c) => dentro(c.x1) && dentro(c.x2)) },
    vigas_cruzadas: (pl.vigas_cruzadas ?? []).filter((c) => dentro(c.contorno.reduce((s, q) => s + q[0], 0) / Math.max(c.contorno.length, 1))),
  };
}

/** Césped sobre el terreno natural de x0 a x1: «|X|X|» verde. */
function cesped(L: Lienzo, x0: number, x1: number): void {
  const a = 0.05, h = 0.035, n = Math.max(1, Math.floor((x1 - x0) / a));
  for (let i = 0; i <= n; i++) {
    const x = x0 + i * a;
    L.linea("terreno", "simbolo", [[x, 0], [x, h]], { color: "verde" });
    if (i < n) [[[x, 0], [x + a, h]], [[x, h], [x + a, 0]]].forEach((pts) => L.linea("terreno", "simbolo", pts as P2[], { color: "verde" }));
  }
}

