// Gráficos de la zapata que comparten el panel «Zapata» y su memoria de cálculo (como graficosMuro.tsx):
// - presiones de contacto (servicio y última) por cada eje del elemento: elevación con el terreno, el N.P.T. y Df, las
//   cargas de la combinación, el diagrama con sus valores y la presión admisible;
// - flexión: planta con el volado rayado y la sección en la cara; elevación con la parrilla, d y los momentos de diseño;
// - corte en una dirección: planta con la sección a d de la cara y su área tributaria; elevación con la presión última;
// - punzonamiento: planta con el perímetro crítico a d/2 y su área tributaria; elevación con las secciones.
// Cada gráfico es un <g> de w × h dibujado con los colores de la app (en la memoria, con su letra serif). Todo a escala
// real (la misma en las dos direcciones del dibujo) y centrado; el concreto manda y las cotas, ejes y guías van finos.
import type { ReactNode } from "react";
import { COLOR_SECCION } from "../../lib/coloresSeccion";
import { HALO } from "./graficosComunes";
import { fmt2, formatoCota, nombreCombo } from "../../lib/geometria";
import type { P2 } from "../../lib/piezasTransversales";
import type { ResultadoZapata } from "../../types/cimentacionDTO";
import { etiquetaElemento } from "../../store/useCimentacionStore";

export interface PaletaZapata {
  texto: string; tenue: string; fs: number; fuente?: string;
  concreto: string; borde: string; presion: string; rellenoPresion: string; critico: string; rellenoCritico: string;
  momento: string; rellenoMomento: string; resistente: string;
  /** Relleno de las columnas y placas que apoyan (como en las plantas). */
  elemento: string;
}

export const PALETA_ZAPATA_APP: PaletaZapata = {
  texto: "var(--sb-text)", tenue: "var(--sb-text-dim)", fs: 10,
  concreto: COLOR_SECCION.concreto, borde: COLOR_SECCION.borde, presion: "#c2410c", rellenoPresion: "rgba(234,138,26,0.18)",
  // Momentos con los tokens de vigas, losas y escaleras: positivo (tracción abajo) azul; el negativo, en rojo (NEGATIVO)
  critico: "var(--sb-fail)", rellenoCritico: "rgba(220,38,38,0.16)", momento: "var(--sb-mpos-stroke)", rellenoMomento: "var(--sb-mpos-fill)", resistente: "var(--sb-phi)",
  elemento: "var(--sb-col-fill)",
};
const NEGATIVO = { linea: "var(--sb-mneg-stroke)", relleno: "var(--sb-mneg-fill)" };

/** La memoria usa los colores del visor (la hoja tiene siempre los del tema claro), con la letra del libro. */
export const PALETA_ZAPATA_MEMORIA: PaletaZapata = { ...PALETA_ZAPATA_APP, texto: "#111", tenue: "#444", fs: 11, fuente: "serif" };

/** Zapata en coordenadas locales (origen en su esquina inferior izquierda) con las huellas de sus elementos.
 *  `hr`: relleno sobre la zapata hasta el N.P.T. (m); con él, la elevación de presiones dibuja el terreno y Df. */
export interface GeoZapata {
  Lx: number; Ly: number; h: number; x0: number; y0: number; piezas: P2[][]; hr?: number;
  /** Dibujo en planta de los elementos (locales): una placa en L, T o C es un solo contorno; sin él, cada pieza. */
  dibujo?: { rellenos: P2[][]; bordes: [P2, P2][] };
}

type Dir = "x" | "y";
type Rect = [number, number, number, number];      // caja en m locales (x0, y0, x1, y1) o rectángulo en px (x, y, ancho, alto)

// Jerarquía de líneas: el concreto manda; secciones y diagramas, intermedias; cotas, ejes, guías y rayado, finos
const G_CONCRETO = 1.3, G_LINEA = 1, G_FINO = 0.6, G_RAYADO = 0.45;
const G_CURVA = 1.2, G_ACERO = 1.6;  // curva de un diagrama (como vigas, losas y escaleras) y barra de la parrilla
const TRAZO_SECCION = "5 3", TRAZO_EJE = "9 3 1.5 3";
const ALTO_ZAPATA = 64;            // px que toma, como mucho, el peralte de la zapata a escala real
const ALTO_COLUMNA = 38;           // px de columna sobre la zapata cuando no se dibuja el terreno
const ALTO_DIAGRAMA = 54;          // px del diagrama de presiones o de momentos (como mínimo)
/** Alto del diagrama para un lienzo de alto h: crece con el espacio (el visor) sin pasar de 96 px; en la memoria queda en 54. */
const altoDiagrama = (h: number) => Math.round(Math.min(96, Math.max(ALTO_DIAGRAMA, h * 0.15)));
/** El concreto manda: en un panel angosto la escala la fija el ancho y el peralte sale bajo; el diagrama no pasa de
 *  1.6 veces el peralte dibujado (ni baja de ALTO_DIAGRAMA, o de 36 px en un lienzo de menos de 300 px de ancho: el visor partido).
 *  `calc(ad)` reparte el lienzo para un alto de diagrama y `peralte` lee el alto de la zapata en px; se reparte otra
 *  vez si el tope recorta el diagrama. */
function conDiagrama<T>(w: number, h: number, calc: (ad: number) => T, peralte: (t: T) => number): [number, T] {
  const ad = altoDiagrama(h), t = calc(ad);
  const tope = Math.round(Math.max(w < 300 ? 36 : ALTO_DIAGRAMA, 1.6 * peralte(t)));
  return tope < ad ? [tope, calc(tope)] : [ad, t];
}
const FILA_COTA = 18, SEP_COTA = 26;

const caja = (pz: P2[]): Rect => [Math.min(...pz.map((q) => q[0])), Math.min(...pz.map((q) => q[1])), Math.max(...pz.map((q) => q[0])), Math.max(...pz.map((q) => q[1]))];
const largo = (g: GeoZapata, dir: Dir) => (dir === "x" ? g.Lx : g.Ly);
const unicos = (vs: number[]) => [...vs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.005);

/** Tramos que ocupan los elementos en la dirección (locales, dentro de la zapata), unidos si se tocan: las columnas de la elevación. */
function tramos(g: GeoZapata, dir: Dir): [number, number][] {
  const i = dir === "x" ? 0 : 1, L = largo(g, dir);
  const ts = g.piezas.map(caja).map((c) => [Math.max(0, c[i]), Math.min(L, c[i + 2])] as [number, number]).filter((t) => t[1] > t[0]).sort((a, b) => a[0] - b[0]);
  return ts.reduce<[number, number][]>((u, t) => {
    const f = u[u.length - 1];
    if (f && t[0] <= f[1] + 1e-6) f[1] = Math.max(f[1], t[1]); else u.push([t[0], t[1]]);
    return u;
  }, []);
}

/** Lado libre de una sección: +1 si todos los elementos quedan a su izquierda, −1 si a su derecha, 0 si está entre dos. */
function ladoLibre(cols: [number, number][], s: number): 1 | -1 | 0 {
  if (cols.every(([, b]) => b <= s + 0.005)) return 1;
  return cols.every(([a]) => a >= s - 0.005) ? -1 : 0;
}

/** Cargas de la combinación sobre el único elemento de la zapata: [P, Mx, My]; null si apoya varios. */
function cargaUnica(r: ResultadoZapata, combo?: string): [number, number, number] | null {
  const vs = Object.values(r.cargas?.combos.find((q) => q.nombre === combo)?.valores ?? {});
  return vs.length === 1 ? vs[0] : null;
}

function Titulo({ w, p, children, sub }: { w: number; p: PaletaZapata; children: ReactNode; sub?: ReactNode }) {
  return (
    <g fontFamily={p.fuente}>
      <text x={w / 2} y={14} fontSize={p.fs + 1} textAnchor="middle" fill={p.texto} fontWeight={600}>{children}</text>
      {sub && <text x={w / 2} y={27} fontSize={p.fs - 1} textAnchor="middle" fill={p.tenue}>{sub}</text>}
    </g>
  );
}

/** Renglón de resultados bajo el dibujo, centrado; resaltado si no cumple. */
function Resultado({ x, y, p, mal = false, children }: { x: number; y: number; p: PaletaZapata; mal?: boolean; children: ReactNode }) {
  return <text x={x} y={y} fontSize={p.fs} textAnchor="middle" fill={mal ? p.critico : p.texto} fontWeight={mal ? 600 : undefined} fontFamily={p.fuente}>{children}</text>;
}

/** Medida de una cota, al centímetro y sin el cero inicial (como en los planos). */
const cm = (v: number) => formatoCota(Math.round(v * 100) / 100);
const anchoTexto = (t: string, fs: number) => t.length * 0.48 * fs;

/** Cota con el estilo del proyecto (cotasSeccion.tsx): línea fina, auxiliares cortas, marcas oblicuas y texto centrado
 *  sobre la línea. `adentro`: hacia dónde está lo que se mide (+1: abajo o a la derecha de la línea). `fuera`: el texto
 *  no cabe en el tramo y va más allá de su extremo (−1: el de menor coordenada en pantalla; +1: el otro). */
function Cota({ a, b, pos, texto, p, vertical = false, adentro = -1, fuera = 0 }: {
  a: number; b: number; pos: number; texto: string; p: PaletaZapata; vertical?: boolean; adentro?: 1 | -1; fuera?: 1 | -1 | 0;
}) {
  const fs = p.fs - 1, m = 3, ini = pos + adentro * 7, fin = pos - adentro * 3;
  const u = Math.min(a, b), v = Math.max(a, b);
  const c = fuera ? (fuera < 0 ? u - 5 : v + 5) : (u + v) / 2;
  // En vertical el texto se lee de abajo arriba: «fuera» hacia arriba termina en el extremo; hacia abajo, empieza
  const ancla = !fuera ? "middle" : (fuera < 0) !== vertical ? "end" : "start";
  return (
    <g stroke={p.tenue} strokeWidth={G_FINO} fontFamily={p.fuente} pointerEvents="none">
      {vertical ? <>
        <line x1={ini} y1={a} x2={fin} y2={a} /><line x1={ini} y1={b} x2={fin} y2={b} /><line x1={pos} y1={a} x2={pos} y2={b} />
        {[a, b].map((y, i) => <line key={i} x1={pos - m} y1={y + m} x2={pos + m} y2={y - m} strokeWidth={1} />)}
        <text transform={`translate(${pos - m},${c}) rotate(-90)`} fontSize={fs} textAnchor={ancla} fill={p.tenue} stroke="none">{texto}</text>
      </> : <>
        <line x1={a} y1={ini} x2={a} y2={fin} /><line x1={b} y1={ini} x2={b} y2={fin} /><line x1={a} y1={pos} x2={b} y2={pos} />
        {[a, b].map((x, i) => <line key={i} x1={x - m} y1={pos + m} x2={x + m} y2={pos - m} strokeWidth={1} />)}
        <text x={c} y={pos - m} fontSize={fs} textAnchor={ancla} fill={p.tenue} stroke="none">{texto}</text>
      </>}
    </g>
  );
}

/** Cadena de cotas entre cortes consecutivos (m) y, si hay parciales, el total en la fila siguiente (más lejos de lo
 *  que se mide). Un tramo extremo más corto que su texto lo lleva fuera de la cadena. */
function Cadena({ cortes, T, pos, p, vertical = false, total = true, adentro = -1 }: {
  cortes: number[]; T: (s: number) => number; pos: number; p: PaletaZapata; vertical?: boolean; total?: boolean; adentro?: 1 | -1;
}) {
  const n = cortes.length - 1;
  const fuera = (i: number, texto: string): 1 | -1 | 0 => {
    if (Math.abs(T(cortes[i + 1]) - T(cortes[i])) >= anchoTexto(texto, p.fs - 1) + 3 || (i > 0 && i < n - 1)) return 0;
    return (i === 0) === (T(cortes[1]) > T(cortes[0])) ? -1 : 1;
  };
  return (
    <g>
      {cortes.slice(0, -1).map((s, i) => { const t = cm(cortes[i + 1] - s); return <Cota key={i} a={T(s)} b={T(cortes[i + 1])} pos={pos} texto={t} p={p} vertical={vertical} adentro={adentro} fuera={fuera(i, t)} />; })}
      {total && n > 1 && <Cota a={T(cortes[0])} b={T(cortes[n])} pos={pos - adentro * FILA_COTA} texto={cm(cortes[n] - cortes[0])} p={p} vertical={vertical} adentro={adentro} />}
    </g>
  );
}

/** Rayado fino a 45° dentro de rectángulos (px: x, y, ancho, alto); las líneas siguen de un rectángulo al vecino. */
function Rayado({ rects, p, paso = 5 }: { rects: Rect[]; p: PaletaZapata; paso?: number }) {
  const f = (v: number) => v.toFixed(1);
  const d = rects.filter(([, , w, h]) => w > 0.5 && h > 0.5).map(([x, y, w, h]) => {
    const tr: string[] = [];
    for (let c = Math.floor((x + y) / paso + 1) * paso; c < x + y + w + h; c += paso) {
      const q = c - x - y;
      tr.push(`M${f(x + Math.max(0, q - h))},${f(y + Math.min(q, h))}L${f(x + Math.min(q, w))},${f(y + Math.max(0, q - w))}`);
    }
    return tr.join("");
  }).join("");
  return <path d={d} fill="none" stroke={p.critico} strokeWidth={G_RAYADO} />;
}

/** Leyenda centrada en x: sección crítica (a trazos) y su área tributaria (rayada). */
function Leyenda({ x, y, p, seccion, area }: { x: number; y: number; p: PaletaZapata; seccion: string; area?: string }) {
  const fs = p.fs - 1.5, filas = area ? [seccion, area] : [seccion];
  const x0 = x - (24 + Math.max(...filas.map((t) => t.length)) * 0.47 * fs) / 2;
  return (
    <g fontFamily={p.fuente} fontSize={fs} fill={p.tenue}>
      <line x1={x0} y1={y - 3} x2={x0 + 18} y2={y - 3} stroke={p.critico} strokeWidth={G_LINEA} strokeDasharray={TRAZO_SECCION} />
      <text x={x0 + 24} y={y}>{seccion}</text>
      {area && <>
        <rect x={x0 + 2} y={y + 5} width={14} height={9} fill="none" stroke={p.critico} strokeWidth={G_FINO} />
        <Rayado rects={[[x0 + 2, y + 5, 14, 9]]} p={p} paso={3.5} />
        <text x={x0 + 24} y={y + 13}>{area}</text>
      </>}
    </g>
  );
}

// ------------------------------------------------------------------------------------------------------ elevación

interface Alzado { L: number; k: number; X: (s: number) => number; yTop: number; yBot: number }

/** Elevación de la zapata en una dirección, a escala real k (px/m) y centrada en cx; nunca tan fina que no se lea. */
function alzado(g: GeoZapata, dir: Dir, cx: number, yTop: number, k: number): Alzado {
  const L = largo(g, dir);
  return { L, k, X: (s) => cx + (s - L / 2) * k, yTop, yBot: yTop + Math.max(16, g.h * k) };
}

/** Escala de la elevación: la misma en X y en Y (cabe el lado mayor en el ancho libre), sin pasar del peralte máximo
 *  ni del alto libre (`sobre`: lo que se dibuja a escala encima de la zapata, m). */
const escalaAlzado = (g: GeoZapata, ancho: number, alto: number, sobre = 0) =>
  Math.max(4, Math.min(ancho / Math.max(g.Lx, g.Ly), ALTO_ZAPATA / Math.max(g.h, 0.1), alto / (Math.max(g.h, 0.1) + sobre)));

/** Zapata y sus columnas o placas (hasta `alto` px sobre ella, con línea de rotura) y el eje de cada una. */
function Cuerpo({ g, dir, e, p, alto = ALTO_COLUMNA }: { g: GeoZapata; dir: Dir; e: Alzado; p: PaletaZapata; alto?: number }) {
  const y = e.yTop - alto;
  return (
    <g>
      <rect x={e.X(0)} y={e.yTop} width={e.X(e.L) - e.X(0)} height={e.yBot - e.yTop} fill={p.concreto} stroke={p.borde} strokeWidth={G_CONCRETO} />
      {tramos(g, dir).map(([a, b], i) => {
        const x0 = e.X(a), x1 = e.X(b), m = (x0 + x1) / 2;
        return (
          <g key={i}>
            <rect x={x0} y={y} width={x1 - x0} height={alto} fill={p.concreto} />
            <path d={`M${x0},${e.yTop}V${y}M${x1},${e.yTop}V${y}`} fill="none" stroke={p.borde} strokeWidth={G_CONCRETO} />
            <path d={`M${x0 - 4},${y}L${m - 3},${y}L${m - 1.5},${y - 4}L${m + 1.5},${y + 4}L${m + 3},${y}L${x1 + 4},${y}`} fill="none" stroke={p.borde} strokeWidth={0.8} />
            <line x1={m} y1={y + 5} x2={m} y2={e.yBot + 5} stroke={p.tenue} strokeWidth={G_FINO} strokeDasharray={TRAZO_EJE} />
          </g>
        );
      })}
    </g>
  );
}

/** Diagrama de presión bajo la zapata con las flechas del suelo y el valor en cada borde (y en el máximo, si es interior).
 *  `sombras`: tramos resaltados (los que cargan la sección); `adm`: presión admisible, a trazos. */
function DiagramaPresion({ perfil, e, p, sombras = [], adm, alto = ALTO_DIAGRAMA }: { perfil: [number, number][]; e: Alzado; p: PaletaZapata; sombras?: [number, number][]; adm?: number; alto?: number }) {
  const y0 = e.yBot + 8;
  const qmax = Math.max(1e-9, ...perfil.map((q) => q[1]));
  const kq = alto / Math.max(qmax, adm ?? 0);
  const Y = (q: number) => y0 + q * kq;
  const s0 = perfil[0][0], s1 = perfil[perfil.length - 1][0];
  const qEn = (s: number) => {
    const j = perfil.findIndex((q) => q[0] >= s);
    if (j <= 0) return perfil[j < 0 ? perfil.length - 1 : 0][1];
    const [sa, qa] = perfil[j - 1], [sb, qb] = perfil[j];
    return qa + ((qb - qa) * (s - sa)) / Math.max(1e-9, sb - sa);
  };
  const tramo = (a: number, b: number) => [[a, qEn(a)], ...perfil.filter(([s]) => s > a + 1e-6 && s < b - 1e-6), [b, qEn(b)]].map(([s, q]) => `${e.X(s)},${Y(q)}`).join(" ");
  const nFl = Math.max(6, Math.round((e.X(e.L) - e.X(0)) / 14));
  const imax = perfil.reduce((m, q, i) => (q[1] > perfil[m][1] ? i : m), 0);
  return (
    <g fontFamily={p.fuente}>
      <polygon points={`${e.X(s0)},${y0} ${tramo(s0, s1)} ${e.X(s1)},${y0}`} fill={p.rellenoPresion} stroke="none" />
      {sombras.map(([a, b], i) => { const u = Math.max(a, s0), v = Math.min(b, s1); return v > u ? <polygon key={i} points={`${e.X(u)},${y0} ${tramo(u, v)} ${e.X(v)},${y0}`} fill={p.rellenoCritico} stroke="none" /> : null; })}
      {Array.from({ length: nFl + 1 }, (_, i) => s0 + ((s1 - s0) * i) / nFl).map((s) => { const q = qEn(s); return q > qmax * 0.02 ? (
        <g key={s} stroke={p.presion} strokeWidth={G_FINO}>
          <line x1={e.X(s)} y1={Y(q)} x2={e.X(s)} y2={e.yBot + 1.5} />
          <path d={`M${e.X(s) - 2.2},${e.yBot + 5.5} L${e.X(s)},${e.yBot + 1.5} L${e.X(s) + 2.2},${e.yBot + 5.5}`} fill="none" />
        </g>) : null; })}
      <polygon points={`${e.X(s0)},${y0} ${tramo(s0, s1)} ${e.X(s1)},${y0}`} fill="none" stroke={p.presion} strokeWidth={G_CURVA} strokeLinejoin="round" />
      {adm !== undefined && <>
        <line x1={e.X(0)} y1={Y(adm)} x2={e.X(e.L)} y2={Y(adm)} stroke={p.resistente} strokeWidth={G_LINEA} strokeDasharray={TRAZO_SECCION} />
        <text x={(e.X(0) + e.X(e.L)) / 2} y={Y(Math.max(adm, qmax)) + 11} fontSize={p.fs - 1} textAnchor="middle" fill={p.resistente} {...HALO}>σadm = {fmt2(adm)}</text>
      </>}
      {[perfil[0], perfil[perfil.length - 1]].map(([s, q], i) => (
        <text key={i} x={e.X(s) + (i ? 5 : -5)} y={Math.max(Y(q) + 3, y0 + p.fs)} fontSize={p.fs - 1} textAnchor={i ? "start" : "end"} fill={p.texto} {...HALO}>{fmt2(q)}</text>
      ))}
      {adm === undefined && imax > 0 && imax < perfil.length - 1 && <text x={e.X(perfil[imax][0])} y={Y(perfil[imax][1]) + 11} fontSize={p.fs - 1} textAnchor="middle" fill={p.texto} {...HALO}>{fmt2(perfil[imax][1])}</text>}
    </g>
  );
}

/** Cargas de la combinación sobre la columna: P por su eje y el momento del plano, girando hacia el lado más cargado.
 *  Los rótulos van a los lados del eje; con la columna junto a un borde del lienzo (ancho w), los dos del lado libre. */
function Cargas({ x, y, w, P, M, nombre, giro, p }: { x: number; y: number; w: number; P: number; M: number; nombre: string; giro: 1 | -1; p: PaletaZapata }) {
  const conM = Math.abs(M) >= 0.005, yc = y - 15, rr = 9, a = (32 * Math.PI) / 180;
  const ex = x + giro * rr * Math.cos(a), ey = yc + rr * Math.sin(a);                    // extremo del arco donde va la punta
  const tx = -giro * Math.sin(a), ty = Math.cos(a), nx = giro * Math.cos(a), ny = Math.sin(a);
  const un = x < 110 ? 1 : x > w - 110 ? -1 : 0;
  return (
    <g fontFamily={p.fuente} fontSize={p.fs - 1} fill={p.texto}>
      <line x1={x} y1={y - 28} x2={x} y2={y - 3} stroke={p.texto} strokeWidth={G_LINEA} />
      <path d={`M${x - 3},${y - 9}L${x},${y - 2.5}L${x + 3},${y - 9}Z`} />
      {conM ? <>
        <path d={`M${x - rr * Math.cos(a)},${ey}A${rr},${rr} 0 1 1 ${x + rr * Math.cos(a)},${ey}`} fill="none" stroke={p.texto} strokeWidth={G_FINO + 0.2} />
        <path d={`M${ex + tx * 4.5},${ey + ty * 4.5}L${ex - tx * 2 + nx * 2.3},${ey - ty * 2 + ny * 2.3}L${ex - tx * 2 - nx * 2.3},${ey - ty * 2 - ny * 2.3}Z`} />
        <text x={x + (un ? un * 16 : -16)} y={yc + (un ? -3 : 3)} textAnchor={un > 0 ? "start" : "end"}>P = {fmt2(P)} tonf</text>
        <text x={x + (un ? un * 16 : 16)} y={yc + (un ? 9 : 3)} textAnchor={un < 0 ? "end" : "start"}>{nombre} = {fmt2(Math.abs(M))} tonf·m</text>
      </> : <text x={x + (un < 0 ? -8 : 8)} y={yc + 3} textAnchor={un < 0 ? "end" : "start"}>P = {fmt2(P)} tonf</text>}
    </g>
  );
}

/** Presión de contacto (servicio o última) por el eje del elemento en una dirección: elevación con el terreno, las
 *  cargas de la combinación (si la zapata apoya un solo elemento), el diagrama y sus cotas. */
export function GraficoPresion({ r, g, dir, clave, w, h, p = PALETA_ZAPATA_APP }: {
  r: ResultadoZapata; g: GeoZapata; dir: Dir; clave: "servicio" | "ultima"; w: number; h: number; p?: PaletaZapata;
}) {
  const pf = r.perfiles?.[clave];
  const perfil = (pf?.[dir] ?? []) as [number, number][];
  const serv = clave === "servicio", hr = g.hr ?? 0, cols = tramos(g, dir);
  const carga = h >= 280 && cols.length === 1 ? cargaUnica(r, pf?.combo) : null;      // en un lienzo bajo, solo el diagrama
  const cortes = unicos([0, ...cols.flat(), largo(g, dir)]);
  const hCarga = carga ? 42 : 10, ancho = w - 2 * 66;
  const [ad, { terreno, sobre, e }] = conDiagrama(w, h, (ad) => {
    const libre = h - 32 - hCarga - (8 + ad + (serv ? 14 : 4) + SEP_COTA + (cortes.length > 2 ? FILA_COTA : 0) + 6);
    // Con el terreno si a esa escala la zapata aún se lee; si no, columna cortada sobre la zapata
    const kT = escalaAlzado(g, ancho, libre - 14, hr);
    const terreno = hr > 0.005 && g.h * kT >= 26;
    const k = terreno ? kT : escalaAlzado(g, ancho, Math.max(16, libre - ALTO_COLUMNA));
    const sobre = terreno ? hr * k + 14 : ALTO_COLUMNA;
    return { terreno, sobre, e: alzado(g, dir, w / 2, 32 + hCarga + sobre + Math.max(0, (libre - sobre - Math.max(16, g.h * k)) / 2), k) };
  }, (q) => q.e.yBot - q.e.yTop);
  const k = e.k;
  const yNPT = e.yTop - hr * k, yCol = e.yTop - sobre, xD = e.X(e.L) + SEP_COTA;
  const yDiag = e.yBot + 8 + ad + (serv ? 14 : 4);
  const giro = perfil.length > 1 && perfil[perfil.length - 1][1] < perfil[0][1] ? -1 : 1;
  return (
    <g fontFamily={p.fuente}>
      <Titulo w={w} p={p} sub={pf ? `${nombreCombo(pf.combo)} · ${serv ? "kgf/cm²" : "tonf/m²"}` : undefined}>{serv ? "Presión de servicio" : "Presión última"} en {dir.toUpperCase()}</Titulo>
      {/* Terreno: línea del N.P.T. con su marca de nivel y el rayado del suelo; la columna, dibujada después, lo corta */}
      {terreno && <g stroke={p.borde} strokeWidth={G_FINO} fill="none">
        <line x1={e.X(0) - 14} y1={yNPT} x2={e.X(e.L) + 14} y2={yNPT} />
        <path d={Array.from({ length: Math.ceil((e.X(e.L) - e.X(0) + 20) / 26) }, (_, i) => [0, 3.5, 7].map((q) => `M${e.X(0) - 4 + i * 26 + q},${yNPT}l-4,5`).join("")).join("")} strokeWidth={G_RAYADO} />
        <path d={`M${e.X(0) - 12},${yNPT - 7}h8l-4,7Z`} />
        <text x={e.X(0) - 18} y={yNPT + 3} fontSize={p.fs - 1} textAnchor="end" fill={p.tenue} stroke="none">N.P.T.</text>
      </g>}
      <Cuerpo g={g} dir={dir} e={e} p={p} alto={sobre} />
      {carga && <Cargas x={e.X((cols[0][0] + cols[0][1]) / 2)} y={yCol - 4} w={w} P={carga[0]} M={dir === "x" ? carga[2] : carga[1]} nombre={dir === "x" ? "My" : "Mx"} giro={giro} p={p} />}
      {perfil.length > 1 && <DiagramaPresion perfil={perfil} e={e} p={p} adm={serv ? r.presion.admisible : undefined} alto={ad} />}
      <Cota vertical a={e.yTop} b={e.yBot} pos={xD} texto={cm(g.h)} p={p} />
      {terreno && <>
        <Cota vertical a={yNPT} b={e.yTop} pos={xD} texto={cm(hr)} p={p} />
        <Cota vertical a={yNPT} b={e.yBot} pos={xD + FILA_COTA} texto={`Df = ${cm(hr + g.h)}`} p={p} />
      </>}
      <Cadena cortes={cortes} T={e.X} pos={yDiag + SEP_COTA} p={p} />
    </g>
  );
}

// ------------------------------------------------------------------------------------------------------ planta

interface EscalaPlanta { k: number; X: (x: number) => number; Y: (y: number) => number }

/** Planta a escala real, centrada en (cx, cy), que cabe en ancho × alto. */
function escalaPlanta(g: GeoZapata, cx: number, cy: number, ancho: number, alto: number): EscalaPlanta {
  const k = Math.max(4, Math.min(ancho / g.Lx, alto / g.Ly));
  return { k, X: (x) => cx + (x - g.Lx / 2) * k, Y: (y) => cy - (y - g.Ly / 2) * k };
}

/** Planta de la zapata: área que carga la sección (rayada), secciones críticas a trazos (rectas o perímetros), huellas
 *  de los elementos en su posición y los ejes X e Y del primero. */
function Planta({ g, e, p, rayado = [], rectas = [], perimetros = [], poligonos = [] }: {
  g: GeoZapata; e: EscalaPlanta; p: PaletaZapata; rayado?: Rect[]; rectas?: [P2, P2][]; perimetros?: Rect[];
  /** Perímetros críticos no rectangulares (placas en L o T), en coordenadas de la zapata. */
  poligonos?: P2[][];
}) {
  const px = ([x0, y0, x1, y1]: Rect): Rect => [e.X(x0), e.Y(y1), (x1 - x0) * e.k, (y1 - y0) * e.k];
  const c = g.piezas.length ? caja(g.piezas[0]) : [0, 0, g.Lx, g.Ly];
  const ex = (c[0] + c[2]) / 2, ey = (c[1] + c[3]) / 2, V = 9;
  return (
    <g fontFamily={p.fuente}>
      <rect x={e.X(0)} y={e.Y(g.Ly)} width={g.Lx * e.k} height={g.Ly * e.k} fill={p.concreto} />
      {/* El paso del rayado crece con la planta: una planta grande no se vuelve una mancha */}
      <Rayado rects={rayado.map(px)} p={p} paso={Math.min(8, Math.max(5, (Math.min(g.Lx, g.Ly) * e.k) / 45))} />
      <rect x={e.X(0)} y={e.Y(g.Ly)} width={g.Lx * e.k} height={g.Ly * e.k} fill="none" stroke={p.borde} strokeWidth={G_CONCRETO} />
      {g.dibujo ? <g>
        {g.dibujo.rellenos.map((q, i) => <polygon key={i} points={q.map((v) => `${e.X(v[0])},${e.Y(v[1])}`).join(" ")} fill={p.elemento} stroke={p.elemento} strokeWidth={0.4} />)}
        {g.dibujo.bordes.map(([a, b], i) => <line key={`b${i}`} x1={e.X(a[0])} y1={e.Y(a[1])} x2={e.X(b[0])} y2={e.Y(b[1])} stroke={p.borde} strokeWidth={G_LINEA} strokeLinecap="round" />)}
      </g> : g.piezas.map((q, i) => <polygon key={i} points={q.map((v) => `${e.X(v[0])},${e.Y(v[1])}`).join(" ")} fill={p.elemento} stroke={p.borde} strokeWidth={G_LINEA} />)}
      <g stroke={p.critico} strokeWidth={G_LINEA} strokeDasharray={TRAZO_SECCION} fill="none">
        {rectas.map(([a, b], i) => <line key={i} x1={e.X(a[0])} y1={e.Y(a[1])} x2={e.X(b[0])} y2={e.Y(b[1])} />)}
        {perimetros.map((q, i) => { const [x, y, w, h] = px(q); return <rect key={i} x={x} y={y} width={w} height={h} />; })}
        {poligonos.map((q, i) => <polygon key={`p${i}`} points={q.map((v) => `${e.X(v[0])},${e.Y(v[1])}`).join(" ")} />)}
      </g>
      <g stroke={p.tenue} strokeWidth={G_FINO} strokeDasharray={TRAZO_EJE}>
        <line x1={e.X(0) - V} y1={e.Y(ey)} x2={e.X(g.Lx) + V} y2={e.Y(ey)} />
        <line x1={e.X(ex)} y1={e.Y(g.Ly) - V} x2={e.X(ex)} y2={e.Y(0) + V} />
      </g>
      <text x={e.X(g.Lx) + V + 3} y={e.Y(ey) + 3} fontSize={p.fs - 1} fill={p.tenue}>X</text>
      <text x={e.X(ex)} y={e.Y(g.Ly) - V - 3} fontSize={p.fs - 1} textAnchor="middle" fill={p.tenue}>Y</text>
    </g>
  );
}

/** Reparto de un gráfico con planta a la izquierda y elevación a la derecha (sin planta si el lienzo es angosto). */
function reparto(g: GeoZapata, dir: Dir, w: number, h: number, bajo: number, parte = 0.32, sinPlanta = false) {
  const conPlanta = !sinPlanta && w >= 420 && h >= 200;
  const wP = conPlanta ? Math.min(Math.max(w * parte, 130), parte > 0.4 ? 440 : 280) : 0;
  const ancho = w - wP - 2 * 52, libre = h - 32 - 14 - ALTO_COLUMNA - bajo;
  const k = escalaAlzado(g, ancho, Math.max(16, libre));
  const hz = Math.max(16, g.h * k), y0 = 32 + Math.max(0, (libre - hz) / 2);
  const e = alzado(g, dir, wP + (w - wP) / 2, y0 + 14 + ALTO_COLUMNA, k);
  // Lienzo ancho: la elevación (limitada por el alto) no llena su mitad; la planta se corre hacia ella (`ox`) y el
  // conjunto queda centrado, sin un hueco grande entre ambas
  const ox = conPlanta ? Math.max(0, (w - wP - (e.L * k + 2 * 52)) / 2) : 0;
  return { conPlanta, wP, ox, e, yFin: e.yBot + bajo, yMedio: (y0 + e.yBot + bajo - 22) / 2 };
}

/** Planta de una verificación por dirección: sección recta a trazos, área que la carga rayada, el ancho b y su leyenda. */
function PlantaSeccion({ g, dir, wP, yMedio, alto, s, lado, p, seccion, area }: {
  g: GeoZapata; dir: Dir; wP: number; yMedio: number; alto: number; s: number | null; lado: 1 | -1 | 0; p: PaletaZapata; seccion: string; area: string;
}) {
  const hLey = 30, e = escalaPlanta(g, wP / 2 + 8, yMedio - hLey / 2, wP - 2 * 34, alto - 2 * 30 - hLey);
  const L = largo(g, dir), x = dir === "x";
  const rayado: Rect[] = s === null || !lado ? [] : [x ? [lado > 0 ? s : 0, 0, lado > 0 ? L : s, g.Ly] : [0, lado > 0 ? s : 0, g.Lx, lado > 0 ? L : s]];
  const V = 6 / e.k;
  const rectas: [P2, P2][] = s === null ? [] : [x ? [[s, -V], [s, g.Ly + V]] : [[-V, s], [g.Lx + V, s]]];
  return (
    <g>
      <Planta g={g} e={e} p={p} rayado={rayado} rectas={rectas} />
      {x ? <Cota vertical a={e.Y(g.Ly)} b={e.Y(0)} pos={e.X(0) - SEP_COTA + 4} texto={`b = ${cm(g.Ly)}`} p={p} adentro={1} />
        : <Cota a={e.X(0)} b={e.X(g.Lx)} pos={e.Y(0) + SEP_COTA - 4} texto={`b = ${cm(g.Lx)}`} p={p} />}
      {s !== null && <Leyenda x={e.X(g.Lx / 2)} y={e.Y(0) + (x ? 26 : 44)} p={p} seccion={seccion} area={rayado.length ? area : undefined} />}
    </g>
  );
}

/** Corte en una dirección: sección a d de la cara, área que la carga (rayada en planta) y la presión última bajo ella. */
export function GraficoCorte({ r, g, dir, w, h, p = PALETA_ZAPATA_APP }: {
  r: ResultadoZapata; g: GeoZapata; dir: Dir; w: number; h: number; p?: PaletaZapata;
}) {
  const c = r.corte[dir], d = c.d ?? r.d, cols = tramos(g, dir);
  const perfil = (r.perfiles?.ultima?.[dir] ?? []) as [number, number][];
  const sec = c.seccion !== null && c.seccion !== undefined ? c.seccion - (dir === "x" ? g.x0 : g.y0) : null;
  // La sección está a d de una cara: carga hacia el borde de ese lado
  const lado: 1 | -1 = sec === null || cols.some(([, b]) => Math.abs(sec - b - d) < 0.02) ? 1 : cols.some(([a]) => Math.abs(a - d - sec) < 0.02) ? -1 : ladoLibre(cols, sec) || 1;
  const [ad, { conPlanta, wP, ox, e, yFin, yMedio }] = conDiagrama(w, h, (ad) => reparto(g, dir, w, h, 8 + ad + 4 + SEP_COTA + 26), (q) => q.e.yBot - q.e.yTop);
  const yCota = e.yBot + 8 + ad + 4 + SEP_COTA, tD = `d = ${cm(d)}`;
  return (
    <g fontFamily={p.fuente}>
      <Titulo w={w} p={p} sub={`${nombreCombo(c.combo)} · presión en tonf/m²`}>Corte en una dirección · {dir.toUpperCase()}</Titulo>
      {conPlanta && <g transform={ox ? `translate(${ox} 0)` : undefined}><PlantaSeccion g={g} dir={dir} wP={wP} yMedio={yMedio} alto={yFin - 22 - 32} s={sec} lado={lado} p={p} seccion="Sección a d de la cara" area="Área tributaria" /></g>}
      <Cuerpo g={g} dir={dir} e={e} p={p} />
      {perfil.length > 1 && <DiagramaPresion perfil={perfil} e={e} p={p} sombras={sec === null ? [] : [lado > 0 ? [sec, e.L] : [0, sec]]} alto={ad} />}
      {sec !== null && <>
        <line x1={e.X(sec)} y1={e.yTop - ALTO_COLUMNA - 8} x2={e.X(sec)} y2={e.yBot + 8 + ad + 6} stroke={p.critico} strokeWidth={G_LINEA} strokeDasharray={TRAZO_SECCION} />
        <Cota a={e.X(Math.min(sec, sec - lado * d))} b={e.X(Math.max(sec, sec - lado * d))} pos={e.yTop - 13} texto={tD} p={p} adentro={1}
              fuera={d * e.k < anchoTexto(tD, p.fs - 1) + 8 ? lado : 0} />{/* si no cabe entre las marcas, sale por el lado libre (el de la sección) */}
        <Cadena cortes={unicos([0, sec, e.L])} T={e.X} pos={yCota} p={p} total={false} />
      </>}
      <Resultado x={w / 2} y={yFin - 4} p={p} mal={c.dc > 1}>Vu = {c.vu.toFixed(1)} tonf · ϕVc = {c.phi_vn.toFixed(1)} tonf · D/C = {c.dc.toFixed(2)}</Resultado>
    </g>
  );
}

/** Punzonamiento apilado (memoria): planta a todo el ancho arriba y elevación debajo. Escala de la planta y alto total. */
const ALTO_ELEV_APILADO = 250, PLANTA_APILADO = { ancho: 120, maxAlto: 320, arriba: 58, abajo: SEP_COTA + 40 };
function plantaApilada(g: GeoZapata, w: number) {
  const k = Math.min((w - PLANTA_APILADO.ancho) / g.Lx, PLANTA_APILADO.maxAlto / g.Ly);
  return { k, alto: PLANTA_APILADO.arriba + k * g.Ly + PLANTA_APILADO.abajo };
}
/** Alto del punzonamiento apilado de la memoria para un ancho w. */
export const altoPunzonamientoApilado = (g: GeoZapata, w: number): number => plantaApilada(g, w).alto + ALTO_ELEV_APILADO;

/** Punzonamiento del elemento que gobierna: planta con el perímetro crítico a d/2 y el área que lo carga (rayada);
 *  elevación en X con las secciones a d/2 de las caras y la presión última fuera de ellas. `apilado`: planta arriba, a
 *  todo el ancho, y elevación debajo (la memoria; su alto, altoPunzonamientoApilado). */
export function GraficoPunzonamiento({ r, g, w, h, p = PALETA_ZAPATA_APP, apilado = false }: {
  r: ResultadoZapata; g: GeoZapata; w: number; h: number; p?: PaletaZapata; apilado?: boolean;
}) {
  const todas = Object.entries(r.punzonamiento);
  const entrada = todas.length ? todas.reduce((m, q) => (q[1].dc > m[1].dc ? q : m)) : undefined;
  if (!entrada) return <g fontFamily={p.fuente}><Titulo w={w} p={p}>Punzonamiento</Titulo><text x={w / 2} y={h / 2} fontSize={p.fs} textAnchor="middle" fill={p.tenue}>Sin perímetro crítico dentro de la zapata</text></g>;
  const pz = entrada[1], d = pz.d ?? r.d;
  const local = (q: number[]): Rect => [q[0] - g.x0, q[1] - g.y0, q[2] - g.x0, q[3] - g.y0];
  const cc = local(pz.caja);
  const perfil = (r.perfiles?.ultima?.x ?? []) as [number, number][];
  // Apilado: la elevación va bajo la planta (su franja de título queda dentro de la de la planta)
  const pa = plantaApilada(g, w), dy = apilado ? pa.alto - 32 : 0;
  const repartir = (ad: number) => reparto(g, "x", w, h - dy, 8 + ad + 44, 0.48, apilado);
  const [ad, { conPlanta: alLado, wP, ox, e, yFin, yMedio }] = apilado ? [ALTO_DIAGRAMA, repartir(ALTO_DIAGRAMA)] as const
    : conDiagrama(w, h, repartir, (q) => q.e.yBot - q.e.yTop);
  const conPlanta = alLado || apilado;
  // Planta: cadenas de cotas con el perímetro, abajo y a la izquierda
  const hLey = 30, alto = yFin - 6 - 32;
  const ep = apilado
    ? { k: pa.k, X: (x: number) => w / 2 + (x - g.Lx / 2) * pa.k, Y: (y: number) => PLANTA_APILADO.arriba + (g.Ly - y) * pa.k }
    : escalaPlanta(g, ox + wP / 2 + 10, yMedio + 6 - (SEP_COTA + hLey) / 2, wP - 2 * 40, alto - 24 - SEP_COTA - hLey - 12);
  // Placa en L o T: el perímetro es un polígono y el área tributaria no se raya (el rectángulo la mostraría mal)
  const rayado: Rect[] = pz.poligono ? [] : [[0, 0, cc[0], g.Ly], [cc[2], 0, g.Lx, g.Ly], [cc[0], 0, cc[2], cc[1]], [cc[0], cc[3], cc[2], g.Ly]];
  const poligonos = todas.flatMap(([, v]) => (v.poligono ? [v.poligono.map((q) => [q[0] - g.x0, q[1] - g.y0] as P2)] : []));
  // Elevación: secciones a d/2 de las caras del elemento, donde el perímetro no sale de la zapata
  const dentro = [cc[0] > 0.005 ? cc[0] : null, cc[2] < g.Lx - 0.005 ? cc[2] : null];
  return (
    <g fontFamily={p.fuente}>
      <Titulo w={w} p={p} sub={`${nombreCombo(pz.combo)}${perfil.length > 1 ? " · presión en tonf/m²" : ""}`}>Punzonamiento · {etiquetaElemento(entrada[0])}</Titulo>
      {conPlanta && <g>
        <Planta g={g} e={ep} p={p} rayado={rayado} perimetros={todas.filter(([, v]) => !v.poligono).map(([, v]) => local(v.caja))} poligonos={poligonos} />
        <Cadena cortes={unicos([0, cc[0], cc[2], g.Lx])} T={ep.X} pos={ep.Y(0) + SEP_COTA - 4} p={p} total={false} />
        <Cadena vertical cortes={unicos([0, cc[1], cc[3], g.Ly])} T={ep.Y} pos={ep.X(0) - SEP_COTA + 4} p={p} total={false} adentro={1} />
        <Leyenda x={ep.X(g.Lx / 2)} y={ep.Y(0) + SEP_COTA + 18} p={p} seccion="Perímetro a d/2 de la cara" area="Área tributaria" />
      </g>}
      <g transform={dy ? `translate(0 ${dy})` : undefined}>
      <Cuerpo g={g} dir="x" e={e} p={p} />
      {perfil.length > 1 && <DiagramaPresion perfil={perfil} e={e} p={p} sombras={[[0, cc[0]], [cc[2], g.Lx]]} alto={ad} />}
      {dentro.map((s, i) => s === null ? null : (
        <g key={i}>
          <line x1={e.X(s)} y1={e.yTop - ALTO_COLUMNA - 8} x2={e.X(s)} y2={e.yBot + 8 + (perfil.length > 1 ? ad + 6 : 0)} stroke={p.critico} strokeWidth={G_LINEA} strokeDasharray={TRAZO_SECCION} />
          <Cota a={e.X(i ? s - d / 2 : s)} b={e.X(i ? s : s + d / 2)} pos={e.yTop - 13} texto="d/2" p={p} adentro={1} fuera={(d / 2) * e.k < 20 ? (i ? 1 : -1) : 0} />
        </g>
      ))}
      <Cota vertical a={e.yTop} b={e.yTop + d * e.k} pos={e.X(0) - SEP_COTA + 6} texto={`d = ${cm(d)}`} p={p} adentro={1} />
      <Resultado x={(wP + w) / 2} y={yFin - 22} p={p}>bo = {fmt2(pz.bo)} m · Vu = {pz.Vu.toFixed(1)} tonf</Resultado>
      <Resultado x={(wP + w) / 2} y={yFin - 6} p={p} mal={pz.dc > 1}>vu = {fmt2(pz.vu)} · ϕvc = {fmt2(pz.phi_vc)} kgf/cm² · D/C = {pz.dc.toFixed(2)}</Resultado>
      </g>
    </g>
  );
}

/** Flexión: planta con el volado (rayado) y la sección en la cara; elevación con la parrilla de la dirección, su peralte
 *  d y los momentos de diseño a lo ancho de la zapata (envolvente de últimas, positivo hacia abajo) con Mu en la cara. */
export function GraficoFlexion({ r, g, dir, w, h, p = PALETA_ZAPATA_APP }: {
  r: ResultadoZapata; g: GeoZapata; dir: Dir; w: number; h: number; p?: PaletaZapata;
}) {
  const f = r.flexion[dir], otra = r.flexion[dir === "x" ? "y" : "x"], cols = tramos(g, dir);
  const origen = dir === "x" ? g.x0 : g.y0;
  const [ad, { conPlanta, wP, ox, e, yFin, yMedio }] = conDiagrama(w, h, (ad) => reparto(g, dir, w, h, 12 + ad + 16 + SEP_COTA + 26), (q) => q.e.yBot - q.e.yTop);
  const pts = f.diagrama.map(([s, mx, mn]) => [s - origen, mx, mn] as const);
  const pos = Math.max(1e-9, ...pts.map((q) => q[1])), neg = Math.max(0, ...pts.map((q) => -q[2]));
  const km = ad / (pos + neg), yM = e.yBot + 12 + neg * km;
  const sPos = f.seccion_pos !== null && f.seccion_pos !== undefined ? f.seccion_pos - origen : null;
  const lado = sPos === null ? 0 : ladoLibre(cols, sPos);
  // Parrilla: la malla de esta dirección a su peralte d y, cortadas, las barras de la otra
  const d = f.d ?? r.d, dOtra = otra.d ?? r.d, rc = Math.min(0.1, Math.max(0.04, g.h - Math.max(d, dOtra) - 0.01));
  const yBarra = e.yTop + (d / g.h) * (e.yBot - e.yTop), yOtra = e.yTop + (dOtra / g.h) * (e.yBot - e.yTop);
  const nOtra = otra.s_inf ? Math.max(1, Math.ceil((e.L - 2 * rc) / otra.s_inf - 1e-6)) : 0;
  const pata = Math.min(yBarra - e.yTop - 5, 0.2 * e.k);
  return (
    <g fontFamily={p.fuente}>
      <Titulo w={w} p={p} sub={`${nombreCombo(f.combo_pos)} · acero paralelo a ${dir.toUpperCase()}`}>Flexión en {dir.toUpperCase()}</Titulo>
      {conPlanta && <g transform={ox ? `translate(${ox} 0)` : undefined}><PlantaSeccion g={g} dir={dir} wP={wP} yMedio={yMedio} alto={yFin - 22 - 32} s={sPos} lado={lado} p={p} seccion="Sección en la cara" area="Volado" /></g>}
      <Cuerpo g={g} dir={dir} e={e} p={p} />
      {f.armado_inf && <g>
        <path d={`M${f.gancho ? `${e.X(rc)},${yBarra - pata}L` : ""}${e.X(rc)},${yBarra}L${e.X(e.L - rc)},${yBarra}${f.gancho ? `L${e.X(e.L - rc)},${yBarra - pata}` : ""}`} fill="none" stroke={COLOR_SECCION.barra} strokeWidth={G_ACERO} strokeLinejoin="round" strokeLinecap="round" />
        {nOtra > 0 && nOtra <= 80 && Array.from({ length: nOtra + 1 }, (_, i) => <circle key={i} cx={e.X(rc + ((e.L - 2 * rc) * i) / nOtra)} cy={yOtra + (yOtra < yBarra ? -0.6 : 0.6)} r={1.4} fill={COLOR_SECCION.barra} />)}
      </g>}
      <Cota vertical a={e.yTop} b={yBarra} pos={e.X(0) - SEP_COTA + 6} texto={`d = ${cm(d)}`} p={p} adentro={1} />
      <Cota vertical a={e.yTop} b={e.yBot} pos={e.X(e.L) + SEP_COTA - 6} texto={cm(g.h)} p={p} />
      {/* Envolvente como en vigas: positivo (tracción abajo) azul bajo la base y negativo rojo encima; relleno suave y
          la curva encima, sin trazo sobre la base */}
      {pts.length > 1 && <>
        <polygon points={`${e.X(pts[0][0])},${yM} ${pts.map((q) => `${e.X(q[0])},${yM + Math.max(0, q[1]) * km}`).join(" ")} ${e.X(pts[pts.length - 1][0])},${yM}`} fill={p.rellenoMomento} stroke="none" />
        <polyline points={pts.map((q) => `${e.X(q[0])},${yM + Math.max(0, q[1]) * km}`).join(" ")} fill="none" stroke={p.momento} strokeWidth={G_CURVA} strokeLinejoin="round" />
        {neg > 1e-6 && <>
          <polygon points={`${e.X(pts[0][0])},${yM} ${pts.map((q) => `${e.X(q[0])},${yM + Math.min(0, q[2]) * km}`).join(" ")} ${e.X(pts[pts.length - 1][0])},${yM}`} fill={NEGATIVO.relleno} stroke="none" />
          <polyline points={pts.map((q) => `${e.X(q[0])},${yM + Math.min(0, q[2]) * km}`).join(" ")} fill="none" stroke={NEGATIVO.linea} strokeWidth={G_CURVA} strokeLinejoin="round" />
        </>}
      </>}
      <line x1={e.X(0)} y1={yM} x2={e.X(e.L)} y2={yM} stroke={p.borde} strokeWidth={G_LINEA} />
      {sPos !== null && <>
        <line x1={e.X(sPos)} y1={e.yTop} x2={e.X(sPos)} y2={yM + f.mu_pos * km + 4} stroke={p.critico} strokeWidth={G_LINEA} strokeDasharray={TRAZO_SECCION} />
        {/* Mu en la cara: su punto sobre la curva y el valor en el color del diagrama, por fuera del volado */}
        <circle cx={e.X(sPos)} cy={yM + f.mu_pos * km} r={2.2} fill={p.momento} />
        <text x={e.X(sPos) + (lado < 0 ? -6 : 6)} y={yM + f.mu_pos * km + 13} fontSize={p.fs - 1} textAnchor={lado < 0 ? "end" : "start"} fill={p.momento} {...HALO}>Mu = {f.mu_pos.toFixed(1)} tonf·m</text>
      </>}
      <Cadena cortes={unicos([0, ...cols.flat(), e.L])} T={e.X} pos={e.yBot + 12 + ad + 16 + SEP_COTA} p={p} total={false} />
      <Resultado x={w / 2} y={yFin - 4} p={p} mal={f.dc > 1}>
        As = {fmt2(Math.max(f.as_inf ?? 0, f.as_min))} cm² (mín. {fmt2(f.as_min)}) · {f.armado_inf ?? "—"}{f.armado_sup ? ` · sup. ${f.armado_sup}` : ""}
      </Resultado>
    </g>
  );
}
