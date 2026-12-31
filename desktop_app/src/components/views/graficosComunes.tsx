// Gráficos comunes de columnas y muros: ejes, diagrama P-M de diseño, contornos por combinación y superficie 3D.
// Un solo componente por tipo de gráfico, para que columnas y muros se vean y se usen igual.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { fmt2 } from "../../lib/geometria";
import { useBeamStore } from "../../store/useBeamStore";

export const FS = 9;
/** Halo del color del fondo para los textos que cruzan líneas: el mismo en todos los gráficos. */
export const HALO = { stroke: "var(--sb-bg)", strokeWidth: 2.6, strokeLinejoin: "round" as const, paintOrder: "stroke" };

/** Tamaño del contenedor (los SVG se dibujan en píxeles para que el texto no escale con la sección). */
export function useTamano<T extends HTMLElement>(): [React.RefObject<T>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [t, setT] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setT({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, t];
}

export interface Ejes { X: (v: number) => number; Y: (v: number) => number; w: number; h: number }

export function escalas(w: number, h: number, xs: number[], ys: number[], m = { l: 46, r: 14, t: 22, b: 30 }): Ejes {
  const xmin = Math.min(0, ...xs), xmax = Math.max(0, ...xs), ymin = Math.min(0, ...ys), ymax = Math.max(0, ...ys);
  const dx = (xmax - xmin) || 1, dy = (ymax - ymin) || 1;
  return { X: (v) => m.l + ((v - xmin) / dx) * (w - m.l - m.r), Y: (v) => h - m.b - ((v - ymin) / dy) * (h - m.t - m.b), w, h };
}

export function marcas(min: number, max: number, n = 5): number[] {
  const paso = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, (max - min) / n))));
  const p = [1, 2, 5, 10].map((f) => f * paso).find((q) => (max - min) / q <= n + 1) ?? paso * 10;
  const out: number[] = [];
  for (let v = Math.ceil(min / p) * p; v <= max + 1e-9; v += p) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/** Límites de un eje con aire: 12 % más allá de los datos y hasta un valor redondo, sin pegarse al máximo. */
export function rangoLibre(vals: number[]): [number, number] {
  const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals), aire = 0.12 * ((hi - lo) || 1);
  const q = [lo < 0 ? lo - aire : 0, hi > 0 ? hi + aire : 0] as const;
  const m = marcas(q[0], q[1]), paso = (m.length > 1 ? m[1] - m[0] : (q[1] - q[0]) || 1) / 2;   // media marca: sin holgura excesiva
  return [Math.floor(q[0] / paso - 1e-9) * paso, Math.ceil(q[1] / paso + 1e-9) * paso];
}

/** Colores de ejes y leyendas: los de la app (por defecto) o los de la memoria de cálculo (blanco y negro). */
export interface TintaEjes { texto: string; tenue: string; rejilla: string; ejes: string; fs: number }
export const TINTA_APP: TintaEjes = { texto: "var(--sb-text)", tenue: "var(--sb-text-dim)", rejilla: "var(--sb-border)", ejes: "var(--sb-concrete-line)", fs: FS };

/** Número de un eje: signo menos tipográfico (−) y sin ceros de más. */
export const numEje = (v: number): string => (v < 0 ? `\u2212${Math.abs(v)}` : String(v));
/** Ancho aproximado de un texto (px) para separar rótulos: la letra del gráfico ocupa ~0.56 de su altura por carácter. */
export const anchoTexto = (s: string, fs: number): number => s.length * fs * 0.56;

/** Ejes de un gráfico: marco fino del área de datos, rejilla tenue en las marcas redondas, rayitas hacia afuera, los ejes
 *  M = 0 y P = 0 marcados y sus rótulos junto a su eje (P a la izquierda arriba, M abajo a la derecha). Los números que no
 *  caben se alternan (el cero siempre se rotula) y nunca se enciman con los del otro eje ni con los títulos. */
export function Ejes2D({ e, xs, ys, etX, etY, t = TINTA_APP }: { e: Ejes; xs: number[]; ys: number[]; etX: string; etY: string; t?: TintaEjes }) {
  const x0 = Math.min(0, ...xs), x1 = Math.max(0, ...xs), y0 = Math.min(0, ...ys), y1 = Math.max(0, ...ys);
  const mx = marcas(x0, x1), my = marcas(y0, y1);
  const fsN = t.fs - 2, fsT = t.fs - 1, rayita = 3;
  const L = e.X(x0), R = e.X(x1), B = e.Y(y0), T = e.Y(y1);
  // Rótulos que no caben entre dos marcas: uno sí y otro no, siempre con el cero
  const pasoX = mx.length > 1 ? Math.abs(e.X(mx[1]) - e.X(mx[0])) : Infinity, pasoY = my.length > 1 ? Math.abs(e.Y(my[0]) - e.Y(my[1])) : Infinity;
  const anchoX = Math.max(...mx.map((v) => anchoTexto(numEje(v), fsN)));
  const saltoX = pasoX < anchoX + 6 ? 2 : 1, saltoY = pasoY < fsN * 1.7 ? 2 : 1;
  const ver = (lista: number[], salto: number, v: number) => salto === 1 || Math.round(v / ((lista[1] - lista[0]) || 1)) % salto === 0;
  // El número de P en la esquina inferior se apoya sobre el marco: no choca con el primero de M
  const yNum = (v: number) => (Math.abs(e.Y(v) - B) < 0.5 ? B - 1 : e.Y(v) + fsN * 0.35);
  const xNumY = L - rayita - 3;
  // Títulos de los ejes: P encima del marco, desde su esquina (a la izquierda del marco solo si encima llegaría al título
  // centrado del gráfico); M bajo sus números, al final del eje
  const cabeIzqTxt = xNumY - anchoTexto(etY, fsT) >= 2;
  // Si encima del marco el título del eje queda junto a otro texto (el título del gráfico, medido en pantalla), se aparta:
  // a la izquierda de los números o, si no cabe, al borde izquierdo del gráfico
  const titY = useRef<SVGTextElement>(null);
  const [apartar, setApartar] = useState(false);
  const cabeIzq = cabeIzqTxt && (apartar || L + anchoTexto(etY, fsT) > e.w / 2 - 40);
  // Con un número rotulado en el marco superior, el título del eje sube un poco para no rozarlo
  const numEnT = my.some((v) => ver(my, saltoY, v) && Math.abs(e.Y(v) - T) < 0.5);
  const yTitY = Math.max(fsT, T - (numEnT ? 10 : 6));
  const xTitY = cabeIzq || !apartar ? L : Math.max(2, xNumY - anchoTexto(etY, fsT));
  useLayoutEffect(() => {
    const el = titY.current, svg = el?.ownerSVGElement;
    if (!el || !svg) return;
    try {
      const bb = el.getBBox(), r = el.getBoundingClientRect(), s = bb.width > 0 ? r.width / bb.width : 1;
      // Caja que tendría en su sitio normal (desde la esquina del marco), con 20 px de aire a los lados: más cerca se leería
      // como parte del otro texto
      const aire = 20 * s, izq = r.left + (L - bb.x) * s - aire, der = izq + r.width + 2 * aire;
      const choca = [...svg.querySelectorAll("text")].some((q) => {
        if (q === el || q.closest("[data-ejes2d]") === el.closest("[data-ejes2d]")) return false;
        const a = q.getBoundingClientRect();
        return a.width > 0 && a.left < der && a.right > izq && a.top < r.bottom && a.bottom > r.top;
      });
      if (choca !== apartar) setApartar(choca);
    } catch { /* oculto */ }
  });
  const yTitX = Math.min(e.h - 4, B + rayita + fsN + 4 + fsT + 2);
  const lin = (x1_: number, y1_: number, x2: number, y2: number, c: string, w: number, k: string) =>
    <line key={k} x1={x1_} y1={y1_} x2={x2} y2={y2} stroke={c} strokeWidth={w} shapeRendering="crispEdges" />;
  return (
    <g fontSize={fsN} fill={t.tenue} data-ejes2d="">
      {/* Rejilla tenue en las marcas (las de los ejes y el marco van aparte) */}
      {mx.filter((v) => v !== 0 && Math.abs(e.X(v) - L) > 0.5 && Math.abs(e.X(v) - R) > 0.5).map((v) => lin(e.X(v), B, e.X(v), T, t.rejilla, 0.5, `gx${v}`))}
      {my.filter((v) => v !== 0 && Math.abs(e.Y(v) - B) > 0.5 && Math.abs(e.Y(v) - T) > 0.5).map((v) => lin(L, e.Y(v), R, e.Y(v), t.rejilla, 0.5, `gy${v}`))}
      <rect data-area-ejes="" x={L} y={T} width={Math.max(0, R - L)} height={Math.max(0, B - T)} fill="none" stroke={t.rejilla} strokeWidth={0.9} shapeRendering="crispEdges" />
      {/* Ejes M = 0 y P = 0: más marcados que la rejilla */}
      {x0 < 0 && x1 > 0 && lin(e.X(0), B, e.X(0), T, t.ejes, 0.8, "ex")}
      {y0 < 0 && y1 > 0 && lin(L, e.Y(0), R, e.Y(0), t.ejes, 0.8, "ey")}
      {mx.map((v) => lin(e.X(v), B, e.X(v), B + rayita, t.ejes, 0.6, `tx${v}`))}
      {my.map((v) => lin(L - rayita, e.Y(v), L, e.Y(v), t.ejes, 0.6, `ty${v}`))}
      {mx.filter((v) => ver(mx, saltoX, v)).map((v) => <text key={`nx${v}`} x={e.X(v)} y={B + rayita + fsN + 1} textAnchor="middle">{numEje(v)}</text>)}
      {my.filter((v) => ver(my, saltoY, v)).map((v) => <text key={`ny${v}`} x={xNumY} y={yNum(v)} textAnchor="end">{numEje(v)}</text>)}
      {etX && <text x={R} y={yTitX} textAnchor="end" fontSize={fsT} fill={t.texto}>{etX}</text>}
      {etY && (cabeIzq
        ? <text ref={titY} x={xNumY} y={Math.max(fsT, T - fsN * 0.35 - 6)} textAnchor="end" fontSize={fsT} fill={t.texto}>{etY}</text>
        : <text ref={titY} x={xTitY} y={yTitY} textAnchor="start" fontSize={fsT} fill={t.texto}>{etY}</text>)}
    </g>
  );
}

export const camino = (e: Ejes, M: number[], P: number[]) => M.map((m, i) => `${i ? "L" : "M"}${e.X(m)},${e.Y(P[i])}`).join(" ") + "Z";

export interface ItemLeyenda { color: string; texto: string; dash?: string; punto?: boolean; forma?: "o" | "s" | "d" | "x"; borde?: string }

/** Marca de un punto: círculo, cuadrado, rombo o aspa (las formas distinguen los puntos cuando se imprime en blanco y negro). */
export function Marca({ x, y, r = 3, forma = "o", color, borde, children }: { x: number; y: number; r?: number; forma?: ItemLeyenda["forma"]; color: string; borde?: string; children?: React.ReactNode }) {
  const st = { fill: color, stroke: borde ?? "none", strokeWidth: borde ? 0.9 : 0 };
  if (forma === "s") return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} {...st}>{children}</rect>;
  if (forma === "d") return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} transform={`rotate(45 ${x} ${y})`} {...st}>{children}</rect>;
  if (forma === "x") return <path d={`M${x - r},${y - r}L${x + r},${y + r}M${x - r},${y + r}L${x + r},${y - r}`} stroke={color} strokeWidth={1.4}>{children}</path>;
  return <circle cx={x} cy={y} r={r} {...st}>{children}</circle>;
}

/** Leyenda de un gráfico: (x, y) es la línea base del primer renglón. Dentro del área de datos (el marco de Ejes2D) va en un
 *  recuadro opaco con borde fino, ajustado a sus textos medidos en pantalla, y baja 3 px para no tocar el marco de los ejes;
 *  fuera de él (una fila de leyendas bajo el gráfico) va suelta. `marco={false}` la deja siempre suelta. */
export function Leyenda({ items, x, y, t = TINTA_APP, marco = true }: { items: ItemLeyenda[]; x: number; y: number; t?: TintaEjes; marco?: boolean }) {
  const fs = t.fs - 2, paso = Math.max(11, Math.round(fs * 1.3)), pad = 4;
  const textos = useRef<SVGGElement>(null);
  // `fondo`: borde inferior del marco de los ejes que la contiene (en unidades del svg), para que el recuadro no lo pase
  const [caja, setCaja] = useState<{ ancho: number; dentro: boolean; fondo: number | null } | null>(null);
  const clave = items.map((it) => it.texto).join("|");
  useLayoutEffect(() => {
    const g = textos.current;
    if (!g || !marco) return;
    try {
      const bb = g.getBBox(), ancho = bb.width, r = g.getBoundingClientRect();
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      const area = [...(g.ownerSVGElement?.querySelectorAll("rect[data-area-ejes]") ?? [])].map((q) => q.getBoundingClientRect())
        .find((a) => cx > a.left && cx < a.right && cy > a.top && cy < a.bottom);
      const dentro = !!area;
      // Pantalla → svg con la escala del propio grupo de textos (la hoja de la memoria va escalada)
      const s = bb.height > 0 ? r.height / bb.height : 1;
      const fondo = area && s > 0 ? Math.round((bb.y + (area.bottom - r.top) / s) * 10) / 10 : null;
      if (ancho > 0 && (!caja || Math.abs(ancho - caja.ancho) > 0.5 || dentro !== caja.dentro || Math.abs((fondo ?? 0) - (caja.fondo ?? 0)) > 0.5))
        setCaja({ ancho, dentro, fondo });
    } catch { /* sin caja (oculto) */ }
  }, [clave, fs, marco, x, y, caja]);
  const conMarco = marco && !!caja?.dentro && items.length > 0;
  const alto = (items.length - 1) * paso + fs + 5.5;
  // Baja 3 px para despegarse del marco superior, salvo que el recuadro pase el marco inferior: entonces sube lo que sobre
  const sobra = conMarco && caja?.fondo != null ? Math.max(0, y + 3 - fs - 2 + alto - (caja.fondo - 2)) : 0;
  const dy = conMarco ? 3 - sobra : 0;
  const ancho = 15 + (caja?.ancho ?? 0);
  return (
    <g fontSize={fs} fill={t.texto}>
      {conMarco && (
        <rect x={x - pad} y={y + dy - fs - 2} width={ancho + 2 * pad} height={alto}
              fill="var(--sb-bg)" stroke={t.rejilla} strokeWidth={0.8} rx={1.5} />
      )}
      {items.map((it, i) => (
        <g key={it.texto} transform={`translate(${x},${y + dy + i * paso})`}>
          {it.punto ? <Marca x={5.5} y={-fs * 0.35} r={2.6} forma={it.forma} color={it.color} borde={it.borde} />
            : <line x1={0} y1={-fs * 0.35} x2={11} y2={-fs * 0.35} stroke={it.color} strokeWidth={1.6} strokeDasharray={it.dash} />}
        </g>
      ))}
      <g ref={textos}>{items.map((it, i) => <text key={it.texto} x={x + 15} y={y + dy + i * paso}>{it.texto}</text>)}</g>
    </g>
  );
}

// ---------------------------------------------------------------------------
// Diagrama P-M de diseño
// ---------------------------------------------------------------------------
export interface PuntoPM { clave: string; M: number; P: number; dc: number; texto: string }

/** Colores del P-M: los de PALETA_APP de graficosMuro (reducido, relleno, cp y ce), que usa la memoria; aquí repetidos
 *  porque graficosMuro importa este archivo. Así el visor y la memoria dibujan las demandas igual. */
const PM_VISOR = { curva: "var(--sb-phi)", relleno: "rgba(51,65,85,0.05)", demanda: "#ea8a1a", falla: "#dc2626" };

/** Diagrama de interacción de diseño (ϕPn - ϕMn, curva cerrada) con los pares Pu - Mu de las combinaciones. `leyenda`: otra
 *  curva y otros puntos (la nominal, con el Mn de cada combinación). */
export function DiagramaPMDiseno({ M, P, puntos, titulo, subtitulo, etM, alerta = false, leyenda = ["ϕPn - ϕMn", "Demanda"] }: {
  M: number[]; P: number[]; puntos: PuntoPM[]; titulo: string; subtitulo?: string; etM: string; alerta?: boolean; leyenda?: [string, string];
}) {
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const [tip, setTip] = useState<string | null>(null);
  const xs = [...M, ...puntos.map((d) => d.M)], ys = [...P, ...puntos.map((d) => d.P)];
  // Ejes libres: M centrado en cero y con aire a los lados, y P con aire arriba y abajo
  const limM = rangoLibre(xs.flatMap((v) => [v, -v]))[1];
  const ejeX = [-limM, limM], ejeY = rangoLibre(ys);
  const e = escalas(w, h, ejeX, ejeY, { l: 46, r: 14, t: subtitulo ? 34 : 22, b: 30 });
  return (
    <div ref={ref} className="relative h-full w-full">
      {w > 0 && (
        <svg width={w} height={h}>
          <text x={w / 2} y={13} fontSize={FS + 1} textAnchor="middle" fill="var(--sb-text)" fontWeight={600}>{titulo}</text>
          {subtitulo && <text x={w / 2} y={25} fontSize={FS} textAnchor="middle" fill="var(--sb-text-dim)">{subtitulo}</text>}
          <Ejes2D e={e} xs={ejeX} ys={ejeY} etX="" etY="P (tonf)" />
          {/* Mismo cuerpo que el P-M de la memoria (FigPM y GraficoPMEje): curva, marcas de demanda y leyenda */}
          <path d={camino(e, M, P)} fill={PM_VISOR.relleno} stroke={PM_VISOR.curva} strokeWidth={1.6} />
          {puntos.map((d) => (
            <g key={d.clave} onMouseEnter={() => setTip(d.texto)} onMouseLeave={() => setTip(null)}>
              <Marca x={e.X(d.M)} y={e.Y(d.P)} r={2.4} color={d.dc > 1 ? PM_VISOR.falla : PM_VISOR.demanda} />
            </g>
          ))}
          {w >= 260 && h >= 180 && <Leyenda x={e.X(ejeX[0]) + 8} y={h - 52} items={[
            { color: PM_VISOR.curva, texto: leyenda[0] }, { color: PM_VISOR.demanda, texto: leyenda[1], punto: true },
          ]} />}
          {alerta && puntos.filter((d) => d.dc > 1).map((d) => (
            <circle key={d.clave} cx={e.X(d.M)} cy={e.Y(d.P)} r={9} fill="rgba(220, 38, 38, 0.1)" stroke="#dc2626" strokeWidth={1.6} strokeDasharray="4 2" pointerEvents="none">
              <animate attributeName="stroke-opacity" values="1;0.25;1" dur="1.2s" repeatCount="indefinite" />
            </circle>
          ))}
          <text x={w / 2} y={h - 6} fontSize={FS - 1} textAnchor="middle" fill="var(--sb-text)">{etM}</text>
        </svg>
      )}
      {tip && <div className="pointer-events-none absolute left-12 top-5 rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-0.5 text-[10px] shadow-sm">{tip}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Contornos de momentos a la Pu de cada combinación
// ---------------------------------------------------------------------------
/** Un color por combinación (se repiten pasado el décimo). */
export const COLORES_COMBO = ["#374151", "#2563eb", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#a16207", "#b45309", "#4f46e5", "#be185d"];

/** Contorno ϕMn1 - ϕMn2 de una combinación a su Pu (puntos [M1, M2]) y su demanda (Mx = M1, My = M2). */
export interface ContornoCombinacion { etiqueta: string; P: number; Mx: number; My: number; dc: number; puntos: number[][] }

/** Texto más grande en los ejes del contorno (marcas y rótulos legibles a cualquier tamaño). */
const TINTA_CONTORNO: TintaEjes = { ...TINTA_APP, fs: FS + 3 };

/** Contorno ϕMn1 - ϕMn2 de una combinación a su Pu, con su demanda. La escala es la de todos los contornos, para que
 *  no salte al pasar de uno a otro. */
export function ContornoCombinacionSvg({ contornos, c, titulo, etX, etY, nombreX, nombreY }: {
  contornos: ContornoCombinacion[]; c: ContornoCombinacion; titulo: string; etX: string; etY: string; nombreX: string; nombreY: string;
}) {
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const lim = useMemo(() => rangoLibre([1, ...contornos.flatMap((q) => q.puntos.flatMap(([a, b]) => [a, -a, b, -b])),
    ...contornos.flatMap((d) => [d.Mx, -d.Mx, d.My, -d.My])])[1], [contornos]);
  const arriba = 26, abajo = 34;
  const lado = Math.min(w - 76, h - arriba - abajo);
  const cy = (arriba + h - abajo) / 2;
  const e: Ejes = { X: (v) => w / 2 + 6 + (v / lim) * (lado / 2), Y: (v) => cy - (v / lim) * (lado / 2), w, h };
  const mal = c.dc > 1;
  return (
    <div ref={ref} className="h-full w-full">
      {w > 0 && lado > 40 && (
        <svg width={w} height={h}>
          {/* Título junto al cuadro que nombra (el cuadro se centra en el alto del panel) */}
          <text x={w / 2} y={Math.max(15, cy - lado / 2 - 28)} fontSize={FS + 2} textAnchor="middle" fill="var(--sb-text)" fontWeight={600}>{titulo}</text>
          <Ejes2D e={e} xs={[-lim, lim]} ys={[-lim, lim]} etX={etX} etY={etY} t={TINTA_CONTORNO} />
          {c.puntos.length > 2 && (
            <path d={`${camino(e, c.puntos.map((q) => q[0]), c.puntos.map((q) => q[1]))} Z`} fill="rgba(51,65,85,0.06)" stroke="var(--sb-phi)" strokeWidth={1.8}>
              <title>ϕMn a Pu = {fmt2(c.P)} tonf</title>
            </path>
          )}
          {/* La demanda con el color de las demandas del P-M; un poco mayor y con borde porque es una sola */}
          <circle cx={e.X(c.Mx)} cy={e.Y(c.My)} r={4.2} fill={mal ? PM_VISOR.falla : PM_VISOR.demanda} stroke="var(--sb-text)" strokeWidth={0.9}>
            <title>{c.etiqueta}: Pu = {fmt2(c.P)} · {nombreX} = {fmt2(c.Mx)} · {nombreY} = {fmt2(c.My)} · D/C = {fmt2(c.dc)}</title>
          </circle>
        </svg>
      )}
    </div>
  );
}

/** Superficie 3D a la izquierda y, a la derecha, el contorno de una combinación con su punto; debajo del contorno se
 *  elige cuál ver (por defecto el que gobierna). La superficie dibuja el mismo contorno a su Pu. */
export function InteraccionBiaxial({ superficie, puntos, contornos, gobernante, etX, etY, nombreX, nombreY }: {
  superficie: { Mx: number[][]; My: number[][]; P: number[][] }; puntos: PuntoSuperficie[];
  contornos: ContornoCombinacion[]; gobernante: string; etX: string; etY: string; nombreX: string; nombreY: string;
}) {
  const [ref, { w }] = useTamano<HTMLDivElement>();
  const [elegida, setElegida] = useState<string | null>(null);
  const i = Math.max(0, contornos.findIndex((c) => c.etiqueta === (elegida ?? gobernante)));
  const c = contornos[i];
  const apilado = w > 0 && w < 560;
  const titulo = `P-${nombreX.toUpperCase()}-${nombreY.toUpperCase()}`;
  const mover = (d: number) => setElegida(contornos[(i + d + contornos.length) % contornos.length].etiqueta);
  return (
    <div ref={ref} className={`flex h-full w-full ${apilado ? "flex-col" : ""}`}>
      <div className="min-h-0 min-w-0 flex-1">
        <SuperficieInteraccion Mx={superficie.Mx} My={superficie.My} P={superficie.P} puntos={puntos} ejeX={nombreX} ejeY={nombreY} contorno={c} />
      </div>
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col border-[var(--sb-border)] ${apilado ? "border-t" : "border-l"}`}>
        <div className="min-h-0 flex-1">
          {c ? <ContornoCombinacionSvg contornos={contornos} c={c} titulo={titulo} etX={etX} etY={etY} nombreX={nombreX} nombreY={nombreY} />
             : <div className="flex h-full items-center justify-center text-[11px] text-[var(--sb-text-dim)]">Sin combinaciones.</div>}
        </div>
        {c && (
          <div className="flex shrink-0 items-center gap-1 border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-1 text-[10.5px]">
            <button type="button" className="sb-btn px-1.5" title="Anterior" onClick={() => mover(-1)}>‹</button>
            <select className="sb-input min-w-0 flex-1" value={c.etiqueta} onChange={(ev) => setElegida(ev.target.value)}>
              {contornos.map((q) => (
                <option key={q.etiqueta} value={q.etiqueta}>
                  {q.etiqueta} · Pu = {fmt2(q.P)} · D/C {fmt2(q.dc)}
                </option>
              ))}
            </select>
            <button type="button" className="sb-btn px-1.5" title="Siguiente" onClick={() => mover(1)}>›</button>
            <span className={`ml-1 shrink-0 font-semibold ${c.dc > 1 ? "text-[var(--sb-fail)]" : "text-[var(--sb-ok)]"}`}>D/C {fmt2(c.dc)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Superficie de interacción 3D
// ---------------------------------------------------------------------------
export interface PuntoSuperficie { Mx: number; My: number; P: number; dc: number }

/** Libera geometrías, materiales y texturas de un grupo (memoria de la GPU) antes de reemplazarlo. */
function liberar(g: THREE.Object3D) {
  g.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    if (o instanceof THREE.Sprite) { o.material.map?.dispose(); o.material.dispose(); }
  });
}

/**
 * Superficie de interacción ϕPn-ϕMn1-ϕMn2 (Three.js) con los puntos de demanda. Malla por filas: cada fila es una
 * curva (un ángulo) y cada columna un mismo índice de punto en todas las curvas.
 */
export function SuperficieInteraccion({ Mx, My, P, puntos, ejeX, ejeY, contorno }: {
  Mx: number[][]; My: number[][]; P: number[][]; puntos: PuntoSuperficie[]; ejeX: string; ejeY: string;
  /** Contorno a resaltar (el de InteraccionBiaxial): se dibuja a su Pu con su punto de demanda. */
  contorno?: ContornoCombinacion;
}) {
  const host = useRef<HTMLDivElement>(null);
  const tema = useBeamStore((s) => s.tema);
  // Motor gráfico único mientras la vista está abierta: al cambiar de columna o muro solo se reemplaza el contenido
  const motor = useRef<{ escena: THREE.Scene; contenido: THREE.Group; resaltado: THREE.Group; renderer: THREE.WebGLRenderer; pedir: () => void } | null>(null);
  // Escala común de la superficie, sus puntos y el contorno: M en [-1, 1] (plano XY), P en altura hasta 1.4
  const escala = useMemo(() => ({
    m: Math.max(1e-6, ...Mx.flat().map(Math.abs), ...My.flat().map(Math.abs)), p: Math.max(1e-6, ...P.flat().map(Math.abs)),
  }), [Mx, My, P]);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    el.appendChild(renderer.domElement);
    const escena = new THREE.Scene();
    const camara = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
    camara.up.set(0, 0, 1);   // antes de crear los controles: de eso depende que el giro sea alrededor del eje P
    const ctrl = new OrbitControls(camara, renderer.domElement);
    // Igual que la Vista 3D: izquierdo o derecho gira, central desplaza, rueda acerca hacia el cursor
    ctrl.enableDamping = true;
    ctrl.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    ctrl.zoomToCursor = true;
    ctrl.minDistance = 0.5;
    ctrl.maxDistance = 12;
    escena.add(new THREE.AmbientLight(0xffffff, 0.75));
    const luz = new THREE.DirectionalLight(0xffffff, 0.6);
    luz.position.set(2, -3, 4);
    escena.add(luz);
    const contenido = new THREE.Group(), resaltado = new THREE.Group();
    escena.add(contenido, resaltado);
    // Dibujo bajo demanda: un fotograma al mover la cámara o cambiar los datos, y los que pida la inercia del giro
    let pendiente = false, vivo = true;
    const dibujar = () => {
      pendiente = false;
      if (!vivo) return;
      const moviendo = ctrl.update();
      renderer.render(escena, camara);
      if (moviendo) pedir();
    };
    const pedir = () => { if (!pendiente) { pendiente = true; requestAnimationFrame(dibujar); } };
    ctrl.addEventListener("change", pedir);
    const vistaInicial = () => {
      // Encuadre con los tres ejes completos y sus rótulos (P llega a ~1.75 sobre el origen)
      camara.position.set(2.9, -2.9, 2.5);
      ctrl.target.set(0, 0, 0.5);
      ctrl.update();
      pedir();
    };
    vistaInicial();
    renderer.domElement.addEventListener("dblclick", vistaInicial);
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h);
      camara.aspect = w / Math.max(1, h);
      // En un panel angosto el campo horizontal se mantiene en 40° (los rótulos de los ejes no quedan cortados)
      camara.fov = camara.aspect >= 1 ? 40 : Math.min(75, (2 * Math.atan(Math.tan((20 * Math.PI) / 180) / camara.aspect) * 180) / Math.PI);
      camara.updateProjectionMatrix();
      pedir();
    });
    ro.observe(el);
    motor.current = { escena, contenido, resaltado, renderer, pedir };
    return () => {
      vivo = false;
      motor.current = null;
      ro.disconnect();
      renderer.domElement.removeEventListener("dblclick", vistaInicial);
      ctrl.removeEventListener("change", pedir);
      ctrl.dispose();
      liberar(contenido);
      liberar(resaltado);
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
  }, []);

  // Contenido: superficie, puntos de demanda, ejes y rótulos; se rehace al cambiar los datos o el tema
  useEffect(() => {
    const m = motor.current;
    if (!m) return;
    const oscuro = tema === "oscuro";
    m.renderer.setClearColor(oscuro ? 0x15191e : 0xffffff);
    liberar(m.contenido);
    m.contenido.clear();
    const v = (mx: number, my: number, p: number) => new THREE.Vector3(mx / escala.m, my / escala.m, (p / escala.p) * 1.4);
    const filas = P.length, cols = P[0]?.length ?? 0;
    const pos: number[] = [], idx: number[] = [];
    for (let i = 0; i < filas; i++) for (let j = 0; j < cols; j++) { const q = v(Mx[i][j], My[i][j], P[i][j]); pos.push(q.x, q.y, q.z); }
    for (let i = 0; i < filas - 1; i++) for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j, b = a + cols;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    // Color por carga axial, sea cual sea el tamaño de la superficie: de rojo (mayor P, arriba) a azul (menor P, abajo)
    // pasando por naranja, amarillo, verde y celeste; la escala se ajusta al rango de P de cada superficie
    const zs = pos.filter((_, k) => k % 3 === 2);
    const zMin = Math.min(...zs), zMax = Math.max(...zs), color = new THREE.Color(), colores: number[] = [];
    zs.forEach((z) => {
      const t = zMax > zMin ? (z - zMin) / (zMax - zMin) : 0.5;
      color.setHSL(((1 - t) * 240) / 360, 1, 0.5);
      colores.push(color.r, color.g, color.b);
    });
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colores, 3));
    m.contenido.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.82, side: THREE.DoubleSide, depthWrite: false })));
    m.contenido.add(new THREE.LineSegments(new THREE.WireframeGeometry(geo), new THREE.LineBasicMaterial({ color: oscuro ? 0xffffff : 0x1f2937, transparent: true, opacity: 0.16 })));
    // Puntos de demanda con borde negro (una esfera mayor vista por dentro), como en el contorno
    const geoPunto = new THREE.SphereGeometry(0.022, 12, 8), geoBorde = new THREE.SphereGeometry(0.03, 12, 8);
    puntos.forEach((d) => {
      const q = v(d.Mx, d.My, d.P);
      const esf = new THREE.Mesh(geoPunto.clone(), new THREE.MeshBasicMaterial({ color: d.dc > 1 ? 0xdc2626 : 0x2e9d4a }));
      const borde = new THREE.Mesh(geoBorde.clone(), new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide }));
      esf.position.copy(q);
      borde.position.copy(q);
      m.contenido.add(esf, borde);
    });
    geoPunto.dispose();
    geoBorde.dispose();
    // Ejes con flecha: M del eje X rojo, M del eje Y verde y P azul (los mismos colores de sus rótulos); todos salen de la
    // superficie: M pasa de |M| máx = 1 y P de la compresión máxima
    const largoP = Math.max(zMax, 0) + 0.22;
    ([[new THREE.Vector3(1, 0, 0), 0xdc2626, 1.18], [new THREE.Vector3(0, 1, 0), 0x16a34a, 1.18], [new THREE.Vector3(0, 0, 1), 0x2563eb, largoP]] as const)
      .forEach(([dir, c, largo]) => {
        const flecha = new THREE.ArrowHelper(dir, new THREE.Vector3(0, 0, 0), largo, c, 0.1, 0.05);
        // Se ven a través de la superficie translúcida, como los ejes de los programas de análisis
        flecha.traverse((q) => { const mat = (q as THREE.Mesh).material as THREE.Material | undefined; if (mat) { mat.depthTest = false; mat.transparent = true; } q.renderOrder = 5; });
        m.contenido.add(flecha);
      });
    // Rótulos de los ejes, siempre de frente a la cámara
    const rotuloEje = (texto: string, x: number, y: number, z: number, color: string) => {
      const lienzo = document.createElement("canvas");
      lienzo.width = 128;
      lienzo.height = 64;
      const c2d = lienzo.getContext("2d")!;
      c2d.font = "bold 40px sans-serif";
      c2d.fillStyle = color;
      c2d.textAlign = "center";
      c2d.textBaseline = "middle";
      c2d.fillText(texto, 64, 32);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(lienzo), depthTest: false }));
      sp.position.set(x, y, z);
      sp.scale.set(0.24, 0.12, 1);
      m.contenido.add(sp);
    };
    rotuloEje(ejeX, 1.28, 0, 0, "#dc2626");
    rotuloEje(ejeY, 0, 1.28, 0, "#16a34a");
    rotuloEje("P", 0, 0, largoP + 0.12, "#2563eb");
    m.pedir();
  }, [Mx, My, P, puntos, ejeX, ejeY, tema, escala]);

  // Contorno elegido: una línea gruesa a su Pu (visible a través de la superficie) y su punto de demanda más grande
  useEffect(() => {
    const m = motor.current;
    if (!m) return;
    liberar(m.resaltado);
    m.resaltado.clear();
    if (contorno && contorno.puntos.length > 2) {
      const z = (contorno.P / escala.p) * 1.4;
      const curva = new THREE.CatmullRomCurve3(contorno.puntos.map(([a, b]) => new THREE.Vector3(a / escala.m, b / escala.m, z)), true, "centripetal");
      const tubo = new THREE.Mesh(new THREE.TubeGeometry(curva, Math.max(48, contorno.puntos.length * 3), 0.009, 6, true),
        new THREE.MeshBasicMaterial({ color: 0x111111, depthTest: false, transparent: true }));
      tubo.renderOrder = 6;
      m.resaltado.add(tubo);
    }
    if (contorno) {
      const q = new THREE.Vector3(contorno.Mx / escala.m, contorno.My / escala.m, (contorno.P / escala.p) * 1.4);
      const esf = new THREE.Mesh(new THREE.SphereGeometry(0.04, 16, 12), new THREE.MeshBasicMaterial({ color: contorno.dc > 1 ? 0xdc2626 : 0x2e9d4a, depthTest: false, transparent: true }));
      const borde = new THREE.Mesh(new THREE.SphereGeometry(0.052, 16, 12), new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide, depthTest: false, transparent: true }));
      esf.position.copy(q);
      borde.position.copy(q);
      borde.renderOrder = 7;
      esf.renderOrder = 8;
      m.resaltado.add(borde, esf);
    }
    m.pedir();
  }, [contorno, escala]);
  return (
    <div className="relative h-full w-full">
      <div ref={host} className="absolute inset-0" />
    </div>
  );
}
