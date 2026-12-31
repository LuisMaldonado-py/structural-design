// Plano de losas de un nivel: lo que se ve con «Mostrar: Plano» en la planta de losas y lo que se dibuja en AutoCAD,
// primitiva por primitiva (las mismas de lib/planoMuro.ts, textos y cotas a 1:50 como la planta de cimentación).
//
// Como la plantilla de plantas de Luis, cada cosa en su capa (lib/estiloAutocad.ts):
// - Ejes verdes con burbujas, que no cruzan la estructura; cotas abajo y a la derecha, entre ejes y total
//   (lib/lienzoPlano.ts: ejesPlanta, igual que la planta de cimentación).
// - Columnas y placas en amarillo con su nombre, más gruesas que las vigas; vigas en blanco con su nombre del modelo y
//   su sección en magenta, tramo por tramo; muros (albañilería rayada) hasta la cara de las columnas.
// - Aligerado: sus nervaduras, finas y en gris oscuro, junto a cada cara donde llegan (apoyo, columna, viga chata que
//   cruza el paño; así se lee el sentido). Paños macizos achurados en cian según su malla en dos direcciones (cada malla
//   su achurado y la leyenda bajo el título dice cuál es cuál: peralte, malla superior e inferior), y sobre ellos solo el
//   acero que complementa la malla (bastones y corridos distintos de ella); ensanches de viguetas punteados, con su nota. Nervaduras, ensanches y viguetas de distribución son del paño: llegan a la cara de vigas,
//   columnas y placas, nunca pasan sobre ellas.
// - Acero de losa en el gris de su capa, lo más grueso del plano: cada franja representa su paño, junto a su centro.
//   Bastones superiores con su cadena de cotas desde las caras del apoyo (arriba, o a la izquierda si el armado es
//   vertical), cada rótulo pegado por fuera a su barra; acero inferior corrido con su texto hacia el eje y el bastón
//   pegado a él, acotado en su misma línea. Ningún rótulo se encima con otro ni con una cota (EntornoFranjas).
// - Viguetas de distribución con su rótulo a lo largo de ellas, nunca sobre una viga; vigas chatas con su nombre dentro.
// Sin notas ni detalles típicos: van en los bloques de la oficina.
// La vista «Armado» de la app dibuja este mismo acero (armadoLosas), con sus colores: superior rojo, inferior azul; doble
// clic en el acero de una franja abre su panel (franjaEnArmado).
// En metros, coordenadas globales de la planta.
import { formatoCota, huellaColumna, columnaFisica, deNivel, rectSegmento } from "./geometria";
import { apoyosPlanta, bordeCajas, encadenar, cabeTexto, cajaDe as cajaPlano, cajasPoligono, ejesPlanta, lienzo, murosUnidosPlanta, peldanosColumna, rect, restar, tramosLibres, type CajaPlano, type Lienzo } from "./lienzoPlano";
import { areaBarra, diamBarra } from "../engine/aceros";
import { anchoRomans } from "./fuenteRomans";
import { ejesViguetas, tramosPano } from "./losas3d";
import { modeloFisico } from "./modeloFisico";
import type { P2 } from "./piezasTransversales";
import { ALTURA_TEXTO, H_TEXTO, type PlanoMuro, type TextoPlano } from "./planoMuro";
import { achuradoMalla } from "./patronesAchurado";
import type { HojaPlano } from "./planoCimentacion";
import type { Edificio, OffsetApoyo, Placa } from "../types/beamDTO";
import type { BarraFranja, ConfiguracionLosas, DetalleLosa, PanoLosa, ResultadoFranja, ResultadoLosas, SeccionLosa } from "../types/losaDTO";
import type { GrupoTipicoLosa, ModeloNivelLosas } from "../store/useLosaStore";

const ESCALA = 2;                                   // 1:50
const HT = H_TEXTO * ESCALA;
// Superior e inferior juntos, como en los planos de referencia: los textos van por fuera (superior arriba o a la
// izquierda, inferior abajo o a la derecha), nunca entre las barras
const PRIMERA = 0.08, SEP_BARRAS = 0.07;            // m, del eje de dibujo de la franja a su primera barra y entre barras
const SEP_TEXTO = 0.75 * HT;                        // del trazo de una barra al centro de su texto
const FILA_TEXTO = 1.15 * HT;                       // entre rótulos apilados
const NERVADURA = 0.45;                             // m, largo de la marca de cada vigueta junto a su apoyo
const TEXTO_COTA = 0.035 * ESCALA;                  // de la línea de una cota al centro de su texto (VistaPlanoMuro)
const VANO_MINIMO = 0.20, BORDE = 0.005;            // m: ducto más angosto que corta nervaduras (menos es la rendija entre un paño y su viga) y tolerancia de su borde
const LUZ_COSTURA = [5.5, 9.0];                     // m: desde 5.5 una vigueta de distribución, desde 9 dos (motor/losas_engine.py)
// Gancho abatido en planta: llega casi a la otra barra; el inferior, metido DESFASE dentro del superior para que los dos
// ganchos de un mismo apoyo no coincidan (como sus plantas y el plano de vigas)
const PATA = 1.7 * PRIMERA, DESFASE = 0.05;          // m
/** Diámetro (m) de una barra para su grosor en el plano. */
const grosorBarra = (d: string): number => (diamBarra(d) || diamBarra('3/8"')) / 100;

export interface DatosPlanoLosa {
  ed: Edificio; nivel: string; offs: Record<string, OffsetApoyo>;
  modelo: ModeloNivelLosas; secciones: SeccionLosa[]; cfg: ConfiguracionLosas; res: ResultadoLosas;
  /** Muro de albañilería (lib/sistemaProyecto.ts: muroComoAlbanileria); sin él, el de ese material. */
  esAlb?: (p: Placa) => boolean;
  /** Pisos típicos que representa (el nivel es su patrón): el título dice de qué piso a qué piso. */
  tipicos?: string[];
}

/** «TECHO 2° PISO» según el orden de los niveles, como el título de los planos de vigas. */
export function nombrePiso(ed: Edificio, nivel: string): string {
  const orden = [...ed.niveles].sort((a, b) => a.z - b.z).map((n) => n.nombre);
  return orden.includes(nivel) ? `TECHO ${orden.indexOf(nivel) + 1}° PISO` : nivel;
}

/** Título de pisos típicos: «TECHO 1° AL 4° PISO» si son seguidos, «TECHO 1°, 3° Y 5° PISO» si no. */
export function nombrePisos(ed: Edificio, niveles: string[]): string {
  const orden = [...ed.niveles].sort((a, b) => a.z - b.z).map((n) => n.nombre);
  const k = niveles.map((n) => orden.indexOf(n) + 1).filter((i) => i > 0).sort((a, b) => a - b);
  if (k.length < 2) return k.length ? `TECHO ${k[0]}° PISO` : niveles.join(", ");
  if (k[k.length - 1] - k[0] === k.length - 1) return `TECHO ${k[0]}° AL ${k[k.length - 1]}° PISO`;
  return `TECHO ${k.slice(0, -1).map((i) => `${i}°`).join(", ")} Y ${k[k.length - 1]}° PISO`;
}

export { tipicosEtabs } from "./pisosEtabs";

const cajaDe = (p: number[][]) => ({ x0: Math.min(...p.map((q) => q[0])), x1: Math.max(...p.map((q) => q[0])), y0: Math.min(...p.map((q) => q[1])), y1: Math.max(...p.map((q) => q[1])) });

/** El acero de cada franja tal como va en el plano (barras, rótulos, cotas de cortes, nervaduras y ensanches), con los
 *  colores de la app: lo dibuja la vista «Armado» sobre la planta. Cada franja aparte, para saber cuál se toca. */
export interface ArmadoFranja { id: string; plano: PlanoMuro }
/** `huellas`: las de vigas, columnas y placas del modelo físico (como el plano); sin ellas, las de los apoyos del
 *  análisis (vigas y muros a eje, con su ancho). `panos`: los del nivel, para no dibujar sobre sus ductos. */
export function armadoLosas(res: ResultadoLosas, secciones: SeccionLosa[], huellas?: number[][][], panos: PanoLosa[] = []): ArmadoFranja[] {
  const E = entornoFranjas(res.franjas, secciones, (huellas ?? res.apoyos.map((ap) => rectSegmento(ap.a[0], ap.a[1], ap.b[0], ap.b[1], ap.ancho))).flatMap(cajasPoligono), panos, [], true);
  return res.franjas.map((f) => {
    const L = lienzo(`Armado ${f.id}`, ESCALA);
    dibujarFranja(L, f, secciones, true, E);
    return { id: f.id, plano: L.cerrar() };
  });
}

/** Franja cuyo acero (una barra o su rótulo) pasa a menos de `tol` (m) del punto, la más cercana; null si ninguna. */
export function franjaEnArmado(armado: ArmadoFranja[], [x, y]: P2, tol: number): string | null {
  const aTramo = ([ax, ay]: P2, [bx, by]: P2) => {
    const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  };
  const aCaja = ([x0, y0, x1, y1]: number[]) => Math.hypot(Math.max(0, x0 - x, x - x1), Math.max(0, y0 - y, y - y1));
  let mejor: { id: string; d: number } | null = null;
  for (const { id, plano } of armado) {
    const d = Math.min(
      ...plano.trazos.filter((t) => t.capa === "acero_planta").flatMap((t) => t.puntos.slice(1).map((b, i) => aTramo(t.puntos[i], b))),
      // Rótulos del acero (los de color): su caja, con el ancho estimado del plano
      ...plano.textos.filter((t) => t.color).map((t) => aCaja(cajaPlano({ ...plano, trazos: [], barras: [], cotas: [], achurados: [], textos: [t] }))),
    );
    if (d <= tol && (!mejor || d < mejor.d)) mejor = { id, d };
  }
  return mejor?.id ?? null;
}

/** Hoja del nivel, o null si no hay resultado. */
export function hojaLosas(d: DatosPlanoLosa): HojaPlano {
  return { planos: [planoLosa(d)], avisos: d.res.franjas.filter((f) => f.estado !== "ok").map((f) => `${f.id} no cumple`) };
}

/** Grupo de pisos típicos de un nivel, o null. */
export const grupoTipico = (tipicos: GrupoTipicoLosa[], nivel: string): GrupoTipicoLosa | null => tipicos.find((g) => g.niveles.includes(nivel)) ?? null;


export function planoLosa({ ed, nivel, offs, modelo, secciones, res, esAlb = (p) => p.material === "albanileria", tipicos }: DatosPlanoLosa): PlanoMuro {
  const L = lienzo(`Losas ${nivel}`, ESCALA);
  const fisico = modeloFisico(ed, nivel, offs);
  const seccion = (p: PanoLosa) => secciones.find((s) => s.nombre === p.seccion) ?? secciones[0];

  // ------------------------------------------------------------------------------------------- estructura
  const cajas = modelo.panos.map((p) => cajaDe(p.poligono));
  const X0 = Math.min(...cajas.map((c) => c.x0)), X1 = Math.max(...cajas.map((c) => c.x1));
  const Y0 = Math.min(...cajas.map((c) => c.y0)), Y1 = Math.max(...cajas.map((c) => c.y1));
  const { yCotas } = ejesPlanta(L, ed.ejes, [X0, Y0, X1, Y1]);

  // Borde de losa: solo los lados de paño que no van sobre una viga o un muro (volados, aberturas)
  const sobreApoyo = (a: number[], b: number[]) => res.apoyos.some((ap) => {
    const dx = ap.b[0] - ap.a[0], dy = ap.b[1] - ap.a[1], largo = Math.hypot(dx, dy) || 1;
    const dist = (q: number[]) => Math.abs((q[0] - ap.a[0]) * dy - (q[1] - ap.a[1]) * dx) / largo;
    const s = (((a[0] + b[0]) / 2 - ap.a[0]) * dx + ((a[1] + b[1]) / 2 - ap.a[1]) * dy) / largo;
    return dist(a) < ap.ancho / 2 + 0.05 && dist(b) < ap.ancho / 2 + 0.05 && s > -0.3 && s < largo + 0.3;
  });
  const bordesLosa: [P2, P2][] = [];
  modelo.panos.forEach((p) => p.poligono.forEach((a, i) => {
    const b = p.poligono[(i + 1) % p.poligono.length];
    if (!sobreApoyo(a, b)) bordesLosa.push([[a[0], a[1]], [b[0], b[1]]]);
  }));
  encadenar(bordesLosa).forEach((c) => L.linea("vigas_planta", "contorno", c.puntos, { cerrado: c.cerrado }));
  const centro = (pz: number[][]): P2 => [pz.reduce((q, v) => q + v[0], 0) / pz.length, pz.reduce((q, v) => q + v[1], 0) / pz.length];
  // Vigas: su nombre en el modelo y su sección dentro de cada tramo («B23 (.25x.60)»), sin nivel ni eje
  fisico.vigas.forEach((v) => {
    L.linea("vigas_planta", "contorno", v.poligono, { cerrado: true });
    // El nombre de su sección en el modelo; un modelo importado sin él, «V (.30x.60)»
    const nombre = v.nombreSeccion || `V (${formatoCota(v.b)}x${formatoCota(v.h)})`, horizontal = Math.abs(v.eje[2] - v.eje[0]) >= Math.abs(v.eje[3] - v.eje[1]);
    if (v.b >= 1.2 * HT && cabeTexto(L, nombre, v.largo)) L.texto("nombres_vigas", nombre, centro(v.poligono), "centro", "texto", horizontal ? undefined : 90);
  });
  const columnas = ed.columnas.filter((c) => deNivel(c, nivel)).map((c) => ({ nombre: c.seccion || c.label, forma: c.forma, pz: (fisico.columnas.get(c.id) ?? huellaColumna(columnaFisica(c, offs[c.id]))) as P2[] }));
  const placas = ed.placas.filter((m) => fisico.muros.contornos.has(m.id)).map((m) => ({ nombre: m.seccion || m.label, pz: fisico.muros.contornos.get(m.id)!, alb: esAlb(m) }));
  const apoyosPol: number[][][] = [...fisico.vigas.map((v) => v.poligono), ...columnas.map((c) => c.pz), ...placas.map((m) => m.pz)];
  apoyosPlanta(L, columnas);
  // Muros hasta la cara de las columnas: ninguno pasa sobre ellas
  murosUnidosPlanta(L, ed.placas.filter((m) => fisico.muros.contornos.has(m.id)).map((m) => ({ ...m, nombre: m.seccion || m.label, alb: esAlb(m) })), fisico.muros, columnas.map((c) => c.pz));

  // Vanos (ductos, escaleras, ascensor): lo que queda dentro de la planta sin losa ni apoyo, con su X clásica
  vanos(modelo.panos.map((p) => p.poligono), apoyosPol).forEach(([a0, b0, a1, b1]) => {
    L.linea("vigas_planta", "guia", [[a0, b0], [a1, b1]]);
    L.linea("vigas_planta", "guia", [[a0, b1], [a1, b0]]);
  });

  // ------------------------------------------------------------------------------------------- paños
  // Paños macizos: el achurado de su malla en dos direcciones (la de las franjas que lo cruzan), de cara a cara de sus
  // apoyos; la leyenda dice cuál es cuál. El aligerado se reconoce por sus nervaduras
  const macizos = modelo.panos.filter((p) => seccion(p).tipo !== "aligerada").map((p) => ({ p, h: seccion(p).h, malla: mallaPano(res, p) }));
  const mallas = tiposMalla(macizos);
  macizos.forEach((q) => L.p.achurados!.push(achuradoMalla(mallas.findIndex((t) => claveMalla(t) === claveMalla(q)), [claro(apoyosPol, q.p.poligono)], ESCALA)));

  // ------------------------------------------------------------------------------------------- acero por franja
  // Nervaduras, ensanches y viguetas de distribución llegan a la cara de vigas, columnas, placas y vigas chatas; los
  // rótulos no se montan sobre los nombres ya puestos ni entre sí
  const chatas = modelo.detalles.filter((q) => q.tipo !== "vigueta").map((q) => rectSegmento(q.x1, q.y1, q.x2, q.y2, q.b));
  const cajasApoyos = [...fisico.vigas.map((v) => v.poligono), ...columnas.flatMap((c) => peldanosColumna(c.pz, c.forma)), ...placas.map((m) => m.pz), ...chatas].flatMap(cajasPoligono);
  const E = entornoFranjas(res.franjas, secciones, cajasApoyos, modelo.panos, L.p.textos.map((t) => cajaTexto(t, ESCALA)));
  res.franjas.forEach((f) => dibujarFranja(L, f, secciones, false, E));

  // Detalles constructivos dibujados por el usuario
  modelo.detalles.forEach((q) => dibujarDetalle(L, q));

  // ------------------------------------------------------------------------------------------- título
  const cvs = [...new Set(modelo.panos.map((p) => Math.round(p.cv * 1000)))];
  const tipos = new Set(modelo.panos.map((p) => seccion(p).tipo));
  const yTit = yCotas - 0.55;
  const titulo = `${tipos.size === 1 ? (tipos.has("aligerada") ? "ALIGERADO" : "LOSA MACIZA") : "LOSAS"} - ${tipicos && tipicos.length > 1 ? nombrePisos(ed, tipicos) : nombrePiso(ed, nivel)}`;
  L.texto("titulos", titulo, [(X0 + X1) / 2, yTit], "centro", "titulo");
  L.texto("titulos", `S/C = ${cvs.join(" / ")} kg/m²   ESC.=1/50`, [(X0 + X1) / 2, yTit - 0.28]);
  leyendaMallas(L, mallas, X0, yTit - 0.65, X1 - X0);
  return L.cerrar(0.5);
}

type MallaPano = { h: number; malla: { sup: string; inf: string } | null };
const claveMalla = (q: MallaPano) => `${q.h}|${q.malla?.sup ?? ""}|${q.malla?.inf ?? ""}`;
/** cm²/m de una malla «Ø8mm@.20» (para ordenarlas). */
const asMalla = (t?: string): number => {
  const m = /Ø(.+)@(\d*\.?\d+)/.exec(t ?? "");
  return m ? areaBarra(m[1]) / parseFloat(m[2]) : 0;
};

/** Malla en dos direcciones de un paño macizo: la de la franja maciza que pasa por su centro; null si no hay ninguna. */
function mallaPano(res: ResultadoLosas, p: PanoLosa): MallaPano["malla"] {
  const c = cajaDe(p.poligono), x = (c.x0 + c.x1) / 2, y = (c.y0 + c.y1) / 2;
  const f = res.franjas.find((q) => q.tipo === "maciza" && q.malla && (q.direccion === "X"
    ? x >= q.s0 && x <= q.s1 && y >= q.banda[0] && y <= q.banda[1] : y >= q.s0 && y <= q.s1 && x >= q.banda[0] && x <= q.banda[1]));
  return f?.malla ?? null;
}

/** Las mallas distintas de un plano (peralte, superior e inferior), de la más liviana a la más pesada: su orden es el de
 *  su achurado (patronesAchurado: ACHURADOS_MALLA). */
function tiposMalla(macizos: MallaPano[]): MallaPano[] {
  return [...new Map(macizos.map((q) => [claveMalla(q), { h: q.h, malla: q.malla }])).values()]
    .sort((a, b) => a.h - b.h || asMalla(a.malla?.inf) - asMalla(b.malla?.inf) || asMalla(a.malla?.sup) - asMalla(b.malla?.sup));
}

/** Leyenda de las losas macizas bajo el título, de izquierda a derecha: cada achurado en su recuadro, con el peralte
 *  subrayado y la malla superior e inferior, como en los planos de losas. */
function leyendaMallas(L: Lienzo, mallas: MallaPano[], x0: number, y0: number, ancho: number): void {
  const alto = 4.2 * HT, largo = 3 * alto, fila = 1.5 * HT;
  let x = x0, y = y0;
  mallas.forEach((t, k) => {
    const lineas = [`Losa maciza (h=${formatoCota(t.h)})`,
      ...(t.malla ? [`Malla en dos direcciones superior: ${t.malla.sup}`, `Malla en dos direcciones inferior: ${t.malla.inf}`] : [])];
    const w = largo + 0.8 * HT + Math.max(...lineas.map((q) => anchoRomans(q, HT)));
    if (x > x0 && x + w > x0 + ancho) { x = x0; y -= alto + 1.5 * HT; }
    const caja = rect(x, y - alto, x + largo, y);
    L.linea("rotulos", "guia", caja, { cerrado: true });
    L.p.achurados!.push(achuradoMalla(k, [caja], ESCALA));
    lineas.forEach((q, i) => {
      L.texto("rotulos", q, [x + largo + 0.8 * HT, y - 0.5 * HT - i * fila], "izq");
      if (i === 0) L.p.textos[L.p.textos.length - 1].subrayado = true;
    });
    x += w + 2.5 * HT;
  });
}

const CELDA = 0.05, AREA_VANO = 0.25;               // m y m²: retícula de búsqueda y vano más chico que se marca
/** Vanos de la planta: zonas sin losa ni apoyo que no dan al exterior (se busca en una retícula de 5 cm, rellenando
 *  desde el borde lo que es exterior). Devuelve el rectángulo de cada vano casi rectangular, de cara a cara. */
export function vanos(losas: number[][][], apoyos: number[][][]): [number, number, number, number][] {
  const todo = [...losas, ...apoyos].filter((p) => p.length >= 3);
  if (!losas.length) return [];
  const cs = losas.map(cajaDe), X0 = Math.min(...cs.map((c) => c.x0)) - CELDA, Y0 = Math.min(...cs.map((c) => c.y0)) - CELDA;
  const nx = Math.ceil((Math.max(...cs.map((c) => c.x1)) + CELDA - X0) / CELDA), ny = Math.ceil((Math.max(...cs.map((c) => c.y1)) + CELDA - Y0) / CELDA);
  const lleno = new Uint8Array(nx * ny);
  const dentro = (p: number[][], x: number, y: number) => {
    let r = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) r = !r;
    }
    return r;
  };
  todo.forEach((p) => {
    const c = cajaDe(p);
    for (let i = Math.max(0, Math.floor((c.x0 - X0) / CELDA)); i <= Math.min(nx - 1, Math.ceil((c.x1 - X0) / CELDA)); i++) {
      for (let j = Math.max(0, Math.floor((c.y0 - Y0) / CELDA)); j <= Math.min(ny - 1, Math.ceil((c.y1 - Y0) / CELDA)); j++) {
        if (!lleno[i * ny + j] && dentro(p, X0 + (i + 0.5) * CELDA, Y0 + (j + 0.5) * CELDA)) lleno[i * ny + j] = 1;
      }
    }
  });
  // Exterior: lo vacío alcanzable desde el borde de la retícula (2); lo vacío restante, por componentes, son vanos
  const marca = (semilla: number[], v: number): number[] => {
    const pila = semilla.filter((k) => !lleno[k]), celdas: number[] = [];
    pila.forEach((k) => { lleno[k] = v; });
    while (pila.length) {
      const k = pila.pop()!, i = Math.floor(k / ny), j = k % ny;
      celdas.push(k);
      [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]].forEach(([a, b]) => {
        const q = a * ny + b;
        if (a >= 0 && a < nx && b >= 0 && b < ny && !lleno[q]) { lleno[q] = v; pila.push(q); }
      });
    }
    return celdas;
  };
  const borde: number[] = [];
  for (let i = 0; i < nx; i++) borde.push(i * ny, i * ny + ny - 1);
  for (let j = 0; j < ny; j++) borde.push(j, (nx - 1) * ny + j);
  marca(borde, 2);
  const out: [number, number, number, number][] = [];
  for (let k = 0; k < nx * ny; k++) {
    if (lleno[k]) continue;
    const celdas = marca([k], 3), is = celdas.map((q) => Math.floor(q / ny)), js = celdas.map((q) => q % ny);
    const i0 = Math.min(...is), i1 = Math.max(...is) + 1, j0 = Math.min(...js), j1 = Math.max(...js) + 1;
    // Casi rectangular y de un tamaño que importa (no las rendijas entre un paño y la cara de su viga)
    if (celdas.length * CELDA ** 2 < AREA_VANO || celdas.length < 0.85 * (i1 - i0) * (j1 - j0) || Math.min(i1 - i0, j1 - j0) * CELDA < 0.20) continue;
    out.push([X0 + i0 * CELDA, Y0 + j0 * CELDA, X0 + i1 * CELDA, Y0 + j1 * CELDA]);
  }
  return out;
}

/** Rectángulo libre de un paño rectangular, de cara a cara de sus apoyos (el paño va de eje a eje); si no, su polígono. */
function claro(apoyos: number[][][], pol: number[][]): P2[] {
  const c = cajaDe(pol), p: P2 = [(c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2];
  if (pol.length !== 4) return pol.map((q) => [q[0], q[1]] as P2);
  const rayo = (u: P2, tope: number): number => {
    let m = tope;
    for (const z of apoyos) for (let i = 0; i < z.length; i++) {
      const a = z[i], b = z[(i + 1) % z.length], ex = b[0] - a[0], ey = b[1] - a[1], den = u[0] * ey - u[1] * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((a[0] - p[0]) * ey - (a[1] - p[1]) * ex) / den, r = ((a[0] - p[0]) * u[1] - (a[1] - p[1]) * u[0]) / den;
      if (t > 1e-6 && r >= 0 && r <= 1 && t < m) m = t;
    }
    return m;
  };
  return rect(p[0] - rayo([-1, 0], p[0] - c.x0), p[1] - rayo([0, -1], p[1] - c.y0), p[0] + rayo([1, 0], c.x1 - p[0]), p[1] + rayo([0, 1], c.y1 - p[1]));
}
/** Lo que comparten las franjas de un plano: las huellas de los apoyos (vigas, columnas, placas y vigas chatas), hasta
 *  cuya cara llegan nervaduras, ensanches y viguetas de distribución, y lo ya rotulado y dibujado (cajas en planta: los
 *  textos aparte de barras y líneas de cota), para que ningún rótulo se encime. */
interface EntornoFranjas {
  /** Paños aligerados del nivel: nervaduras, ensanches y viguetas de distribución no pasan sobre sus ductos ni al paño
   *  macizo o de otro sentido que llena un quiebre (vacío: no se recorta). */
  aligerados: PanoLosa[];
  apoyos: CajaPlano[]; textos: CajaPlano[]; trazos: CajaPlano[];
  /** Las barras de todas las franjas, anotadas en una pasada previa en blanco: un rótulo no cae sobre la barra de una
   *  franja que se dibuja después. */
  barras: CajaPlano[]; barrasPrevias?: boolean;
  /** Dobles viguetas (bajo tabiques paralelos): sus nervaduras van con el ancho de las dos. */
  dobles: ResultadoFranja[];
}
/** Entorno de las franjas de un plano, con sus barras anotadas de antemano (las de la vista «Armado» si `colorido`). */
function entornoFranjas(franjas: ResultadoFranja[], secciones: SeccionLosa[], apoyos: CajaPlano[], panos: PanoLosa[], textos: CajaPlano[], colorido = false): EntornoFranjas {
  const aligerados = panos.filter((p) => (secciones.find((s) => s.nombre === p.seccion) ?? secciones[0])?.tipo === "aligerada");
  const dobles = franjas.filter((f) => (f.nervios ?? 1) > 1);
  const previo: EntornoFranjas = { aligerados, apoyos, textos: [], trazos: [], barras: [], dobles };
  franjas.forEach((f) => dibujarFranja(lienzo("", ESCALA), f, secciones, colorido, previo));
  return { aligerados, apoyos, textos, trazos: [], barras: previo.barras, barrasPrevias: true, dobles };
}

/** Caja en planta de un texto del plano, con su ancho real en AutoCAD. */
function cajaTexto(t: TextoPlano, escala: number): CajaPlano {
  const h = ALTURA_TEXTO[t.altura] * escala, w = anchoRomans(t.texto, h), d = t.alinear === "centro" ? -w / 2 : t.alinear === "der" ? -w : 0;
  return t.giro ? [t.p[0] - h / 2, t.p[1] + d, t.p[0] + h / 2, t.p[1] + d + w] : [t.p[0] + d, t.p[1] - h / 2, t.p[0] + d + w, t.p[1] + h / 2];
}

/** Barras de una franja en su paño. Se dibujan a un lado del centro del paño (ahí va su rótulo): las superiores hacia
 *  +t y las inferiores hacia −t, con t hacia arriba si el armado es horizontal y hacia la izquierda si es vertical; así
 *  las cotas de los bastones superiores quedan arriba o a la izquierda. */
function dibujarFranja(L: Lienzo, f: ResultadoFranja, secciones: SeccionLosa[], colorido: boolean, E: EntornoFranjas): void {
  const enX = f.direccion === "X", al = f.tipo === "aligerada", HA = L.HA;   // rótulos de acero y cotas: a la altura del acero
  // Eje de dibujo: el de la franja; en la maciza, corrido del centro del paño lo justo para que el acero de las dos
  // direcciones no se cruce sobre sus rótulos
  const [q0b, q1b] = f.banda, ancho = q1b - q0b, medio = (q0b + q1b) / 2;
  const cd = Math.abs(f.c - medio) > 0.6 || al ? f.c : medio + Math.max(0, Math.min(enX ? 0.65 : 0.5, ancho / 2 - 0.8));
  const pt = (s: number, t: number): P2 => (enX ? [s, cd + t] : [cd - t, s]);
  const tinta = (b: BarraFranja) => (colorido ? (b.cara === "sup" ? "rojo" : "azul") : undefined);
  // Aligerado: «1Ø1/2"» por vigueta; maciza: «Ø3/8"@.20(Inf.)»
  const rotulo = (b: BarraFranja) => (al ? b.texto : `${b.texto}(${b.cara === "sup" ? "Sup." : "Inf."})`);
  // Lo ocupado, en planta: cada texto, barra y cota de la franja queda anotado para las que siguen
  const cajaLocal = (s0: number, t0: number, s1: number, t1: number): CajaPlano => {
    const a = pt(s0, t0), b = pt(s1, t1);
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  };
  const cajaRotulo = (t: string, s: number, tr: number) => { const w = anchoRomans(t, HA) / 2 + 0.02; return cajaLocal(s - w, tr - HA / 2, s + w, tr + HA / 2); };
  const choca = (c: CajaPlano, en: CajaPlano[]) => en.some((o) => o[0] < c[2] && o[2] > c[0] && o[1] < c[3] && o[3] > c[1]);
  // El primer candidato que no pisa nada o, si todos pisan algo, el que menos se monta: el área encimada, con un texto
  // mucho peor que una barra o una cota y una barra peor que la huella de un apoyo
  const solape = (c: CajaPlano, en: CajaPlano[]) => en.reduce((a, o) => a + Math.max(0, Math.min(c[2], o[2]) - Math.max(c[0], o[0])) * Math.max(0, Math.min(c[3], o[3]) - Math.max(c[1], o[1])), 0);
  const menosEncimado = <T>(cands: T[], cajas: (c: T) => CajaPlano[], conApoyos = false): T | undefined => {
    const en: [CajaPlano[], number][] = [[E.textos, 1000], [E.trazos, 30], [E.barras, 30], ...(conApoyos ? [[E.apoyos, 1] as [CajaPlano[], number]] : [])];
    let mejor: T | undefined, menor = Infinity;
    for (const c of cands) {
      const v = cajas(c).reduce((a, k) => a + en.reduce((b, [os, peso]) => b + peso * solape(k, os), 0), 0);
      if (v < 1e-9) return c;
      if (v < menor) { menor = v; mejor = c; }
    }
    return mejor;
  };
  const texto = (t: string, s: number, tr: number, b?: BarraFranja) => {
    L.texto("rotulos", t, pt(s, tr), "centro", "acero", enX ? undefined : 90, b && tinta(b));
    E.textos.push(cajaRotulo(t, s, tr));
  };
  const cota = (a: number, b: number, tr: number, ref: number) => {
    if (b - a < 0.06) return;
    if (enX) L.cota(false, a, b, cd + tr, cd + ref); else L.cota(true, a, b, cd - tr, cd - ref);
    E.trazos.push(cajaLocal(a, tr - 0.005, b, tr + 0.005));
    E.textos.push(cajaRotulo(formatoCota(b - a), (a + b) / 2, tr - TEXTO_COTA));
  };
  // Fila de una cadena de cotas: la primera, de `filas`, donde ni su línea ni sus textos pisan un texto ya puesto (o la
  // que menos se monta)
  const filaCotas = (tramos: [number, number][], filas: number[]) => menosEncimado(filas, (tC) => tramos.flatMap(([a, b]) =>
    [cajaLocal(a, tC - 0.01, b, tC + 0.01), cajaRotulo(formatoCota(b - a), (a + b) / 2, tC - TEXTO_COTA)]), true) ?? filas[0];
  const barra = (b: BarraFranja, t: number, pata: number) => {
    const d = b.cara === "inf" ? DESFASE : 0, x0 = b.x0 + (b.gancho0 ? d : 0), x1 = b.x1 - (b.gancho1 ? d : 0);
    const pts: P2[] = [pt(x0, t), pt(x1, t)];
    if (b.gancho0) pts.unshift(pt(x0, t + pata));
    if (b.gancho1) pts.push(pt(x1, t + pata));
    L.linea("acero_planta", "barra", pts, { grosor: grosorBarra(b.d), color: tinta(b) });
    if (!E.barrasPrevias) E.barras.push(cajaLocal(x0, t - 0.005, x1, t + 0.005));
  };
  // Huellas de los apoyos cercanos en coordenadas de la franja: [s0, q0, s1, q1], s a lo largo y q la transversal real
  // (la misma transformación las devuelve a la planta)
  const giro = ([a, b, c, d]: number[]): CajaPlano => (enX ? [a, b, c, d] : [b, a, d, c]);
  const real = (s: number, q: number): P2 => (enX ? [s, q] : [q, s]);
  const obs = E.apoyos.map(giro).filter((o) => o[2] > f.s0 - 0.5 && o[0] < f.s1 + 0.5 && o[3] > q0b - 0.5 && o[1] < q1b + 0.5);
  // Lo libre de [a, b] a lo largo, en la transversal q; y de la transversal [a, b], en la abscisa s
  const libreS = (a: number, b: number, q: number) => tramosLibres(a, b, obs.filter((o) => q > o[1] + 1e-3 && q < o[3] - 1e-3).map((o): [number, number] => [o[0], o[2]]));
  // Ductos y quiebres del paño entre a y b: a lo largo de la franja, en la transversal t, o a lo ancho, en la abscisa t
  // (la línea que va justo por el borde de la losa es de la losa)
  const losas = !al ? [] : E.aligerados.filter((p) => {
    const c = cajaDe(p.poligono), [s0, q0, s1, q1] = giro([c.x0, c.y0, c.x1, c.y1]);
    return p.direccion === f.direccion && s1 > f.s0 + 0.05 && s0 < f.s1 - 0.05 && q1 > q0b + 0.05 && q0 < q1b - 0.05;
  }).map((p) => p.poligono);
  const sinLosa = (a: number, b: number, t: number, aLoLargo: boolean) => (!losas.length ? []
    : tramosLibres(a, b, losas.flatMap((p) => [-BORDE, BORDE].flatMap((d) => tramosPano(p, aLoLargo === enX, t + d)))).filter(([p, r]) => r - p >= VANO_MINIMO));
  const libreQ = (a: number, b: number, s: number) => tramosLibres(a, b, [...obs.filter((o) => s > o[0] + 1e-3 && s < o[2] - 1e-3).map((o): [number, number] => [o[1], o[3]]), ...sinLosa(a, b, s, false)]);
  // Nervaduras del aligerado: las dos caras de cada vigueta, a trazos, junto a cada cara donde llega (la del apoyo, la
  // de una columna que sobresale o la de una viga que cruza el tramo sin ser su apoyo); nunca sobre ellas. La vigueta
  // bajo una carga solo pone su acero: nervaduras y viguetas de distribución son las del paño (la doble vigueta, con el
  // ancho de sus dos nervios). En el borde de un ducto, como en un volado, no llevan marca
  if (al && !f.carga) {
    const sep = f.unidad || 0.40;
    const nervios = (c: number) => E.dobles.find((q) => q.direccion === f.direccion && Math.abs(q.c - c) < sep / 2 && q.s0 < f.s1 && f.s0 < q.s1)?.nervios ?? 1;
    f.tramos.forEach((tr) => {
      const bw = (secciones.find((q) => q.nombre === tr.seccion)?.bw ?? 0.10) / 2;
      ejesViguetas(q0b, q1b, sep).forEach((c) => [c - nervios(c) * bw, c + nervios(c) * bw].forEach((q) => libreS(tr.a, tr.b, q).forEach(([a, b]) => tramosLibres(a, b, sinLosa(a, b, q, true)).forEach(([p, r]) => {
        if (r - p < 0.10) return;
        const largo = Math.min(NERVADURA, tr.ln / 5, (r - p) / 2);
        if (p === a && (p > tr.a + 1e-3 || tr.izq !== null)) L.linea("nervaduras", "guia", [real(p, q), real(p + largo, q)], { segmentado: true });
        if (r === b && (r < tr.b - 1e-3 || tr.der !== null)) L.linea("nervaduras", "guia", [real(r - largo, q), real(r, q)], { segmentado: true });
      }))));
    });
  }
  // Viguetas de distribución, transversales a las viguetas. Si una viga cruza el tramo sin ser su apoyo (chata, baja),
  // cada sub-paño lleva las suyas según su luz (como el motor: LUZ_COSTURA): ninguna cae sobre esa viga
  const costuras = f.tramos.flatMap((tr) => {
    const cruzan = obs.filter((o) => o[0] > tr.a + 0.05 && o[2] < tr.b - 0.05 && Math.min(o[3], q1b) - Math.max(o[1], q0b) >= 0.5 * ancho);
    const subs = cruzan.length ? tramosLibres(tr.a, tr.b, cruzan.map((o): [number, number] => [o[0], o[2]])) : [[tr.a, tr.b] as [number, number]];
    return subs.flatMap(([p, r]) => {
      const n = cruzan.length ? Math.min(tr.costuras, LUZ_COSTURA.filter((l) => r - p >= l).length) : tr.costuras;
      const d = (cruzan.length ? r - p : tr.ln) > 6 ? '1/2"' : '3/8"';
      return Array.from({ length: n }, (_, k) => ({ s: p + ((r - p) * (k + 1)) / (n + 1), texto: `VIGUETA DE DISTRIBUCIÓN 2Ø${d}` }));
    });
  });
  // Dónde va el texto t de una barra, en la fila tr, sin pisar una vigueta de distribución (ni lo que `evita`): el primer
  // candidato que no pisa lo ya dibujado; si ninguno, lo más cerca del primero a lo largo de [x0, x1], dentro de los
  // tramos; y si todo pisa algo, donde menos se monta
  const trs = f.tramos.filter((q) => !q.tipo.startsWith("volado"));
  const enFila = (t: string, tr: number, cands: number[], x0: number, x1: number, evita: (s: number) => boolean = () => false): number => {
    const w = anchoRomans(t, HA) / 2 + 0.05, ref = cands[0] ?? (x0 + x1) / 2;
    const duro = (s: number) => !evita(s) && !costuras.some((c) => Math.abs(c.s - s) < w + 0.1);
    const grilla = trs.flatMap((q) => {
      const a = Math.max(q.a, x0) + w, b = Math.min(q.b, x1) - w;
      return b < a ? [] : Array.from({ length: Math.floor((b - a) / 0.1) + 1 }, (_, i) => a + 0.1 * i);
    }).sort((p, q) => Math.abs(p - ref) - Math.abs(q - ref));
    return menosEncimado([...cands, ...grilla].filter(duro), (s) => [cajaRotulo(t, s, tr)], true) ?? cands.find((s) => !evita(s)) ?? ref;
  };
  // Maciza en el plano: la malla la dice el achurado del paño; se dibuja solo lo que la complementa (en la vista «Armado»,
  // todo: ahí se edita)
  const deMalla = (b: BarraFranja) => !colorido && !!f.malla && !!b.corrido && b.texto === (b.cara === "sup" ? f.malla.sup : f.malla.inf);
  // Acero superior. El de un apoyo común con otra franja lo dibuja la que lo pone (la maciza junto al aligerado)
  const sup = f.barras.filter((b) => b.cara === "sup" && !b.oculta && !deMalla(b)), corrida = sup.find((b) => b.corrido);
  // Texto de un corrido: al centro de un tramo, o a un cuarto, donde no lo tapen los bastones de su misma cara
  const sitioLibre = (b: BarraFranja, bastones: BarraFranja[], tr: number): number => {
    const t = rotulo(b), w = anchoRomans(t, HA) / 2 + 0.05;
    const cands = [...trs.map((q) => q.a + 0.5 * q.ln), ...trs.flatMap((q) => [q.a + 0.25 * q.ln, q.a + 0.75 * q.ln])].filter((s) => s - w >= b.x0 && s + w <= b.x1);
    return enFila(t, tr, cands, b.x0, b.x1, (s) => bastones.some((q) => q.x0 < s + w && q.x1 > s - w));
  };
  // Bastones de cada apoyo: la más larga junto al eje y las demás hacia fuera, pegadas
  const k0 = corrida ? 1 : 0, tDe = (k: number) => PRIMERA + SEP_BARRAS * (k + k0);
  const porApoyo = f.apoyos.map((ap, j) => ({ ap, fila: 0, bs: sup.filter((b) => !b.corrido && (b.apoyo ?? 0) === j).sort((p, q) => (q.x1 - q.x0) - (p.x1 - p.x0)) }))
    .filter((g) => g.bs.length);
  if (corrida) barra(corrida, PRIMERA, -PATA);
  porApoyo.forEach(({ bs }) => bs.forEach((b, k) => barra(b, tDe(k), -PATA)));
  // Acero inferior, como en los planos de losas: el corrido por fuera y, entre él y el eje, el bastón (en Y, a su
  // izquierda); los rótulos en la fila de fuera y la cadena de cotas del bastón más afuera, con sus líneas de
  // referencia hasta la barra (como las de los bastones superiores), sin montarse sobre el acero
  const inf = f.barras.filter((b) => b.cara === "inf" && !deMalla(b));
  const nOrden = Math.max(0, ...inf.filter((b) => !b.corrido).map((b) => Math.max(1, b.orden)));
  const tInf = (b: BarraFranja) => -(PRIMERA + SEP_BARRAS * (b.corrido ? nOrden : nOrden - Math.max(1, b.orden)));
  const tTexto = -(PRIMERA + SEP_BARRAS * nOrden) - SEP_TEXTO, tCotaInf = tTexto - 2.4 * HA;
  inf.forEach((b) => barra(b, tInf(b), PATA));
  if (corrida) texto(rotulo(corrida), sitioLibre(corrida, sup.filter((b) => !b.corrido), PRIMERA + SEP_TEXTO), PRIMERA + SEP_TEXTO, corrida);
  inf.forEach((b) => {
    if (b.corrido) { texto(rotulo(b), sitioLibre(b, inf.filter((q) => !q.corrido), tTexto), tTexto, b); return; }
    const tr = f.tramos[b.tramo ?? 0];
    texto(rotulo(b), enFila(rotulo(b), tTexto, [(b.x0 + b.x1) / 2], b.x0, b.x1), tTexto, b);
    if (!tr) return;
    const tramos = ([[tr.a, b.x0], [b.x1, tr.b]] as [number, number][]).filter(([a, c]) => c - a >= 0.06);
    const tC = filaCotas(tramos, [0, 1, 2, 3].map((m) => tCotaInf - m * FILA_TEXTO));
    tramos.forEach(([a, c]) => cota(a, c, tC, tInf(b)));
  });
  // Rótulo de cada bastón superior pegado por fuera a SU barra (nunca entre barras): en lo que la barra deja
  // descubierto más allá del extremo de las que van por fuera de ella (más cortas), del lado más largo; si no cabe ahí,
  // desde ese extremo hacia afuera; y, si todo choca, por fuera de todas las del apoyo, sobre lo descubierto. Las barras
  // iguales (mismos extremos) llevan un solo rótulo, por fuera de la de afuera: «1Ø1/2" + 1Ø3/8"»
  const textoGrupo = (bs: BarraFranja[]) => {
    const n = new Map<string, number>();
    bs.forEach((b) => n.set(rotulo(b), (n.get(rotulo(b)) ?? 0) + 1));
    return [...n].map(([t, k]) => (k > 1 && al ? t.replace(/^1Ø/, `${k}Ø`) : t)).join(" + ");
  };
  porApoyo.forEach((g) => {
    const { ap, bs } = g, rFuera = tDe(bs.length - 1) + SEP_TEXTO;
    g.fila = rFuera;
    const grupos: { k: number; bs: BarraFranja[] }[] = [];
    bs.forEach((b, k) => {
      const igual = grupos.find((q) => Math.abs(q.bs[0].x0 - b.x0) < 0.01 && Math.abs(q.bs[0].x1 - b.x1) < 0.01);
      if (igual) { igual.bs.push(b); igual.k = k; } else grupos.push({ k, bs: [b] });
    });
    grupos.forEach(({ k, bs: iguales }) => {
      const b = iguales[0], t = textoGrupo(iguales), w = anchoRomans(t, HA) + 0.06, fuera = bs.slice(k + 1), r = tDe(k) + SEP_TEXTO;
      const derecho = (b.largo_der ?? 0) >= (b.largo_izq ?? 0), apD = f.apoyos[b.apoyo_fin ?? b.apoyo ?? 0] ?? ap;
      const lados = [{ p: Math.max(apD.s1, ...fuera.map((q) => q.x1)), q: b.x1, der: true }, { p: b.x0, q: Math.min(ap.s0, ...fuera.map((q) => q.x0)), der: false },
        // La que cruza un tramo corto: también sobre ese tramo, entre los dos apoyos
        ...(apD !== ap ? [{ p: ap.s1, q: apD.s0, der: true }] : [])]
        .sort((x, y) => Number(y.der === derecho) - Number(x.der === derecho)).filter((l) => l.q - l.p > 0.05);
      const sm = derecho ? (apD.s1 + b.x1) / 2 : (b.x0 + ap.s0) / 2;
      const cands: P2[] = [
        ...lados.filter((l) => l.q - l.p >= w).map((l): P2 => [(l.p + l.q) / 2, r]),
        // Desde el extremo de las de fuera, corrido hacia afuera lo que haga falta para no pisar nada (siempre sobre su barra)
        ...lados.flatMap((l) => Array.from({ length: Math.max(1, Math.floor((l.q - l.p - 0.15) / 0.1) + 1) }, (_, i): P2 => [l.der ? l.p + i * 0.1 + w / 2 : l.q - i * 0.1 - w / 2, r])),
        ...[0, 1, 2, 3].flatMap((m) => [...lados.map((l) => (l.p + l.q) / 2), sm].map((s): P2 => [s, rFuera + m * FILA_TEXTO])),
      ];
      const [s, tr] = menosEncimado(cands, ([s, tr]) => [cajaRotulo(t, s, tr)], true) ?? cands[0];
      texto(t, s, tr, b);
      g.fila = Math.max(g.fila, tr);
    });
  });
  // Cadena de cotas de cada apoyo desde sus caras, por fuera de sus rótulos y de los textos ya puestos (el texto de la
  // cota va entre su línea y el de la barra)
  porApoyo.forEach(({ ap, bs, fila }) => {
    const izq = [...new Set(bs.filter((b) => (b.largo_izq ?? 0) > 0).map((b) => Math.round(b.x0 * 1000) / 1000))].sort((p, q) => p - q);
    // (la que cruza un tramo corto se acota desde la cara del apoyo donde termina)
    const der = [...new Set(bs.filter((b) => (b.largo_der ?? 0) > 0 && b.apoyo_fin === undefined).map((b) => Math.round(b.x1 * 1000) / 1000))].sort((p, q) => p - q);
    const cruzan = bs.filter((b) => (b.largo_der ?? 0) > 0 && b.apoyo_fin !== undefined && f.apoyos[b.apoyo_fin])
      .map((b): [number, number] => [f.apoyos[b.apoyo_fin!].s1, b.x1]);
    const tramos: [number, number][] = [...[...izq, ap.s0].slice(0, -1).map((x, i): [number, number] => [x, [...izq, ap.s0][i + 1]]),
      ...[ap.s1, ...der].slice(0, -1).map((x, i): [number, number] => [x, der[i]]), ...cruzan].filter(([a, b]) => b - a >= 0.06);
    if (!tramos.length) return;
    const tC = filaCotas(tramos, [0, 1, 2, 3, 4, 5].map((m) => fila + 2.4 * HA + m * FILA_TEXTO));
    tramos.forEach(([a, b]) => cota(a, b, tC, tDe(0)));
  });
  // Ensanches por corte: del paño, hasta la cara de vigas, columnas y placas y el borde de sus ductos
  const cortesQ = [q0b, ...[...new Set(losas.flatMap((p) => p.map((v) => v[enX ? 1 : 0])))].filter((q) => q > q0b + 1e-3 && q < q1b - 1e-3).sort((a, b) => a - b), q1b];
  const ductos = cortesQ.slice(1).flatMap((q1, i) => sinLosa(f.s0, f.s1, (cortesQ[i] + q1) / 2, true).map(([a, b]) => giro([a, cortesQ[i], b, q1])));
  const tapas = [...obs.map(giro), ...ductos];
  f.tramos.forEach((tr) => {
    (["izq", "der"] as const).forEach((lado) => {
      const c = tr.corte[lado];
      if (!c || c.ensanche === "sin" || c.largo <= 0) return;
      const [s0, s1] = lado === "izq" ? [tr.a, tr.a + c.largo] : [tr.b - c.largo, tr.b];
      const piezas = restar(giro([s0, q0b, s1, q1b]), tapas);
      if (!piezas.length) return;
      // Su borde, sin lo que va contra la cara de un apoyo (ya dibujada)
      bordeCajas(piezas, tapas).forEach((q) => L.linea("nervaduras", "guia", q));
      L.achurar("ensanche", piezas.map((q) => rect(...q)));
      // Nota con su línea guía y la cota del largo, a un costado de las barras (a 0.3 del ancho del centro del paño): la
      // nota hacia el centro y la cota hacia el borde; del lado y en la fila donde la nota no pise otro texto (la del otro
      // extremo de un tramo corto)
      const haciaDentro = lado === "izq" ? 1 : -1, sIn = (s0 + s1) / 2, sOut = (lado === "izq" ? s1 : s0) + haciaDentro * 0.35;
      const nota: TextoPlano = { capa: "rotulos", texto: `Ensanche ${c.ensanche === "alternado" ? "alternado" : "corrido"}`, p: [0, 0], altura: "texto",
        alinear: enX ? (lado === "izq" ? "izq" : "der") : "centro", ...(enX ? {} : { giro: 90 }) };
      const notaEn = (t: number): TextoPlano => ({ ...nota, p: pt(sOut + haciaDentro * (enX ? 0.05 : 0.6 * HA), t) });
      // Con un ducto, solo donde quedó ensanche: si no lo hay a 0.3 del ancho, al centro de su parte más ancha
      const queda = (q: number) => !ductos.length || piezas.map(giro).some((z) => q > z[1] + 0.05 && q < z[3] - 0.05 && (s0 + s1) / 2 > z[0] - 1e-3 && (s0 + s1) / 2 < z[2] + 1e-3);
      const aLosLados = [medio - 0.3 * ancho, medio + 0.3 * ancho].filter(queda);
      const mayor = piezas.map(giro).reduce((m, z) => (z[3] - z[1] > m[3] - m[1] ? z : m));
      const opciones = (aLosLados.length ? aLosLados : [(mayor[1] + mayor[3]) / 2]).map((q) => (enX ? q - cd : cd - q))
        .flatMap((tn) => [0, 1, -1, 2, -2, 3, -3, 4].map((m) => ({ tn, sg: tn >= 0 ? 1 : -1, dt: -(tn >= 0 ? 1 : -1) * (0.25 + m * FILA_TEXTO) })));
      // Con aire alrededor y nunca sobre una barra (la de su franja o la de otra): el primer sitio libre de barras, cotas
      // y textos; si no hay, el que menos se monta sin cruzar una barra
      const holgada = (c: CajaPlano): CajaPlano => [c[0] - 0.04, c[1] - 0.04, c[2] + 0.04, c[3] + 0.04];
      const cajaNota = (o: typeof opciones[number]) => holgada(cajaTexto(notaEn(o.tn + o.dt), ESCALA));
      const sinBarra = opciones.filter((o) => !choca(cajaNota(o), E.barras));
      const { tn, sg, dt } = sinBarra.find((o) => !choca(cajaNota(o), [...E.trazos, ...E.textos]))
        ?? menosEncimado(sinBarra.length ? sinBarra : opciones, (o) => [cajaTexto(notaEn(o.tn + o.dt), ESCALA)]) ?? opciones[0];
      L.linea("rotulos", "guia", [pt(sIn, tn), pt(sOut, tn + dt)]);
      const tx = notaEn(tn + dt);
      L.texto("rotulos", tx.texto, tx.p, tx.alinear, "texto", tx.giro);
      E.textos.push(cajaTexto(tx, ESCALA));
      // La cota, dentro del paño (no sobre la cara de la viga paralela) y donde no pise otra cosa
      const qDe = (t: number) => (enX ? cd + t : cd - t), tc0 = tn + sg * 0.45, paso = sg * 0.15;
      const enBanda = (t: number) => qDe(t) >= q0b + 0.25 && qDe(t) <= q1b - 0.25 && queda(qDe(t));
      const tc = menosEncimado((ductos.length ? [0, 1, 2, 3, -1, -2, -3] : [0, 1, 2, 3]).map((k) => tc0 + k * paso).filter(enBanda), (t) => [cajaLocal(s0, t - TEXTO_COTA - HA / 2, s1, t + 0.01)])
        ?? (enX ? 1 : -1) * (Math.min(Math.max(qDe(tc0), q0b + 0.25), q1b - 0.25) - cd);
      cota(s0, s1, tc, tc);
    });
  });
  // Viguetas de distribución, hasta la cara de las vigas paralelas y de las columnas, con su rótulo a lo largo de ellas,
  // a un lado, dentro del paño (si cabe) y sin tapar otro texto
  if (!f.carga) costuras.forEach(({ s, texto: t }) => {
    [-0.05, 0.05].forEach((ds) => libreQ(q0b, q1b, s + ds).forEach(([a, b]) => L.linea("nervaduras", "guia", [real(s + ds, a), real(s + ds, b)], { segmentado: true })));
    const w = anchoRomans(t, HA) / 2 + 0.02;
    const libres = libreQ(q0b, q1b, s), [lo, hi] = libres.reduce((m, q) => (q[1] - q[0] > m[1] - m[0] ? q : m), [medio, medio]);
    const dentro = (q: number) => (hi - lo >= 2 * w ? Math.min(Math.max(q, lo + w), hi - w) : (lo + hi) / 2);
    // Si esos dos sitios están ocupados, cualquier otro a lo largo de ella donde quepa
    const otros = libres.flatMap(([a, b]) => Array.from({ length: Math.max(0, Math.floor((b - a - 2 * w) / 0.10 + 1e-9) + 1) }, (_, k) => a + w + 0.10 * k));
    const cands = [...[medio - 0.28 * ancho, medio + 0.28 * ancho].map(dentro), ...otros].flatMap((q) => [enX ? -1 : 1, enX ? 1 : -1].map((ld): P2 => [s + ld * (0.05 + SEP_TEXTO), q]));
    const sitio = cands.find(([sr, q]) => !choca(giro([sr - HA / 2, q - w, sr + HA / 2, q + w]), E.textos));
    if (!sitio) return;
    L.texto("rotulos", t, real(...sitio), "centro", "acero", enX ? 90 : undefined);
    E.textos.push(giro([sitio[0] - HA / 2, sitio[1] - w, sitio[0] + HA / 2, sitio[1] + w]));
  });
}

function dibujarDetalle(L: Lienzo, q: DetalleLosa): void {
  const largo = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1, ux = (q.x2 - q.x1) / largo, uy = (q.y2 - q.y1) / largo;
  const lado = (t: number): P2[] => [[q.x1 - uy * t, q.y1 + ux * t], [q.x2 - uy * t, q.y2 + ux * t]];
  [-q.b / 2, q.b / 2].forEach((t) => L.linea("vigas_planta", "guia", lado(t), { segmentado: true }));
  const horizontal = Math.abs(ux) >= Math.abs(uy);
  const nombre = q.tipo === "vigueta" ? "VIGUETA DE DISTRIBUCIÓN" : `${q.tipo === "viga_chata" ? "VCH" : "VB"} (${formatoCota(q.b)}x${formatoCota(q.h)})`;
  // El nombre, dentro de la huella; la vigueta de distribución (más angosta que el texto), junto a ella
  const fuera = q.b < 1.2 * HT ? q.b / 2 + 0.6 * HT : 0;
  const p: P2 = [(q.x1 + q.x2) / 2 - uy * fuera, (q.y1 + q.y2) / 2 + ux * fuera];
  // La chata y la viga de borde solo con su nombre: su armado es de consulta (vista «Armado»), no va al plano
  L.texto(q.tipo === "vigueta" ? "rotulos" : "nombres_vigas", q.tipo === "vigueta" ? `${nombre} ${q.acero}`.trim() : nombre, p, "centro", q.tipo === "vigueta" ? "acero" : "texto", horizontal ? undefined : 90);
}
