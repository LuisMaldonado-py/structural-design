// Resultados de las losas en la planta del nivel, como «Mostrar» de ETABS: contornos sobre la malla del motor (deformada
// y momentos), diagramas de momentos y cortantes de cada franja de cara a cara de sus apoyos y D/C. El armado lo dibuja
// lib/planoLosa.ts (armadoLosas), igual que el plano.
// El texto no escala con el zoom.

import { useId, useMemo, type ReactNode } from "react";
import { ESCALA_DC, colorDC } from "../../lib/colores";
import { fmt2, nombreCombo } from "../../lib/geometria";
import type { MostrarLosa } from "../../store/useLosaStore";
import { diagramasDe, type CamposLosa, type ResultadoFranja, type ResultadoLosas } from "../../types/losaDTO";
import { CapaContornos, LeyendaContornos, nivelesContorno, rangoCampo } from "./contornos";

interface Props {
  r: ResultadoLosas;
  mostrar: MostrarLosa;
  X: (x: number) => number;
  Y: (y: number) => number;
  px: (v: number) => number;
  /** D/C: distancia desde un punto, en una dirección, a la primera cara de un apoyo tal como se dibuja (m); null si no hay. */
  caraEn?: (p: [number, number], u: [number, number]) => number | null;
  /** D/C: polígonos de los paños; el color no sale de la losa. */
  panos?: number[][][];
}

const CONTINUOS: MostrarLosa[] = ["deformada", "m11", "m22", "m12", "v13", "v23"];
/** Título de cada contorno, como el de la ventana de ETABS: «Resultant M11 Diagram (Comb) [tonf-m/m]». */
const TITULO: Partial<Record<MostrarLosa, [string, string, boolean]>> = {
  deformada: ["Deformada Uz", "mm", false], m11: ["Momento M11", "tonf·m/m", true], m22: ["Momento M22", "tonf·m/m", true],
  m12: ["Momento M12", "tonf·m/m", true], v13: ["Cortante V13", "tonf/m", true], v23: ["Cortante V23", "tonf/m", true],
};
const ALTO_DIAGRAMA = 0.9;          // m en planta para el mayor valor

/** Deformada hacia abajo negativa, como Uz en ETABS. */
const campo = (c: CamposLosa, mostrar: MostrarLosa): number[] => (mostrar === "deformada" ? c.w.map((q) => -q) : c[mostrar as "m11" | "m22" | "m12" | "v13" | "v23"]);

/** Punto de una franja: s a lo largo y t hacia su normal (−uy, ux), como los diagramas de las vigas. */
export const puntoFranja = (f: Pick<ResultadoFranja, "direccion" | "c">, s: number, t = 0): [number, number] =>
  (f.direccion === "X" ? [s, f.c + t] : [f.c - t, s]);

/** Punto de una franja con su coordenada transversal absoluta (y en una franja en X, x en una en Y), como `banda`. */
const enPlanta = (f: Pick<ResultadoFranja, "direccion">, s: number, q: number): [number, number] => (f.direccion === "X" ? [s, q] : [q, s]);

/** Una cara dibujada más lejos que esto del borde que da el motor no es la de su apoyo (m). */
const TOL_CARA = 0.6;

/** Paño de cada tramo de una franja, de cara a cara de sus apoyos: a lo largo, las caras del tramo; a lo ancho, la banda
 *  entre sus apoyos paralelos (de eje a eje o hasta el borde de la losa). Con `caraEn`, cada borde se lleva a la cara del
 *  apoyo tal como se dibuja (vigas con su ancho y sus excentricidades), buscada desde el centro del tramo. */
function panosFranja(f: ResultadoFranja, caraEn?: Props["caraEn"]): [number, number, number, number][] {
  const ux: [number, number] = f.direccion === "X" ? [1, 0] : [0, 1], ut: [number, number] = f.direccion === "X" ? [0, 1] : [1, 0];
  return f.tramos.map((t) => {
    const sm = (t.a + t.b) / 2, qm = (f.banda[0] + f.banda[1]) / 2, p0 = enPlanta(f, sm, qm);
    const cara = (u: [number, number], signo: 1 | -1, base: number, ref: number) => {
      const d = caraEn?.(p0, [signo * u[0], signo * u[1]] as [number, number]);
      return d !== null && d !== undefined && Math.abs(base + signo * d - ref) <= TOL_CARA ? base + signo * d : ref;
    };
    return [cara(ux, -1, sm, t.a), cara(ux, 1, sm, t.b), cara(ut, -1, qm, f.banda[0]), cara(ut, 1, qm, f.banda[1])];
  });
}

/** Paños de cada franja (D/C y rótulos), calculados una vez por resultado: no en cada cuadro del zoom. */
const usePanos = (r: ResultadoLosas, activo: boolean, caraEn?: Props["caraEn"]) =>
  useMemo(() => (activo ? new Map(r.franjas.map((f) => [f.id, panosFranja(f, caraEn)])) : null), [r, activo, caraEn]);

/** Vistas con rótulo de franja al centro de su paño (en las demás lo pone la planta junto al primer apoyo). */
export const ROTULO_AL_CENTRO: MostrarLosa[] = ["dc", "momentos", "cortantes"];

/** Contornos y diagramas: debajo de vigas, columnas y muros. */
export function CapaResultadosLosa({ r, mostrar, X, Y, px, caraEn, panos }: Props) {
  const recorte = useId().replace(/:/g, "");
  const panosDC = usePanos(r, mostrar === "dc", caraEn);
  const out: ReactNode[] = [];
  const c = r.campos;
  if (c && CONTINUOS.includes(mostrar)) {
    const v = campo(c, mostrar);
    out.push(<CapaContornos key="contornos" nodos={c.nodos} elems={c.elems} v={v} niveles={nivelesContorno(...rangoCampo(v))} X={X} Y={Y} />);
  }
  if (mostrar === "momentos" || mostrar === "cortantes") {
    // Con alternancia de carga viva, la envolvente: los positivos del máximo y los negativos del mínimo
    const serie = (t: ResultadoFranja["tramos"][number]) => { const d = diagramasDe(t); return mostrar === "momentos" ? [d.Mmax, d.Mmin] : [d.Vmax, d.Vmin]; };
    // Colores de los diagramas en planta de vigas (PlantaView): momentos y cortantes con los suyos; los valores, del color
    // de su trazo
    const trazo = (pos: boolean) => (mostrar === "momentos" ? (pos ? "var(--sb-mom-pos)" : "var(--sb-mom-neg)") : (pos ? "var(--sb-mpos-stroke)" : "var(--sb-mneg-stroke)"));
    const vmax = Math.max(1e-6, ...r.franjas.flatMap((f) => f.tramos.flatMap((t) => serie(t).flat().map(Math.abs))));
    const esc = ALTO_DIAGRAMA / vmax;
    r.franjas.forEach((f) => f.tramos.forEach((t) => {
      const [max, min] = serie(t);
      // Lo que se rotula en una estación: M⁻ (o M⁺ si no lo hay) y el mayor |V|
      const v = max.map((q, i) => (mostrar === "momentos" ? min[i] < 0 : Math.abs(min[i]) > Math.abs(q)) ? min[i] : q);
      ([1, -1] as const).forEach((signo) => {
        const pts = [puntoFranja(f, t.s[0]), ...t.s.map((s, i) => puntoFranja(f, s, (signo > 0 ? Math.max(0, max[i]) : Math.min(0, min[i])) * esc)), puntoFranja(f, t.s[t.s.length - 1])];
        const pos = signo > 0;
        out.push(<polygon key={`${f.id}-${t.k}-${signo}`} points={pts.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ")} pointerEvents="none"
                          fill={mostrar === "momentos" ? (pos ? "var(--sb-mom-pos-fill)" : "var(--sb-mom-neg-fill)") : (pos ? "var(--sb-mpos-fill)" : "var(--sb-mneg-fill)")}
                          stroke={trazo(pos)} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />);
      });
      // Valores: en las caras y en el máximo del tramo
      const kmax = v.reduce((m, q, i) => (Math.abs(q) > Math.abs(v[m]) ? i : m), 0);
      const kpos = max.reduce((m, q, i) => (q > max[m] ? i : m), 0);
      if (mostrar === "momentos" && kpos > 0 && kpos < v.length - 1) v[kpos] = max[kpos];
      const idx = mostrar === "momentos" ? [0, kpos, v.length - 1] : [0, v.length - 1, kmax];
      // Los de las caras, un poco hacia dentro del tramo: no se montan con los del tramo vecino ni con la viga
      const adentro = Math.min(px(16) / 40, t.ln / 4);
      [...new Set(idx)].forEach((i) => {
        if (Math.abs(v[i]) < 0.02) return;
        const s = t.s[i] + (i === 0 ? adentro : i === v.length - 1 ? -adentro : 0);
        const [x, y] = puntoFranja(f, s, v[i] * esc + Math.sign(v[i]) * px(9) / 40);
        out.push(<text key={`${f.id}-${t.k}-v${i}`} x={X(x)} y={Y(y)} dy="0.35em" fontSize={px(10)} textAnchor="middle" pointerEvents="none"
                       fill={trazo(v[i] >= 0)} stroke="var(--sb-bg)" strokeWidth={px(2.5)} paintOrder="stroke">{fmt2(v[i])}</text>);
      });
    }));
  }
  if (panosDC) {
    // Cada paño con el D/C de su franja, de cara a cara de sus apoyos y recortado a la losa (la banda es una coordenada
    // absoluta: no se refleja respecto del eje de la franja)
    const rects = r.franjas.flatMap((f) => (panosDC.get(f.id) ?? []).map(([s0, s1, q0, q1], i) => {
      const [a, b] = [enPlanta(f, s0, q0), enPlanta(f, s1, q1)];
      return <rect key={`${f.id}-${i}`} x={Math.min(X(a[0]), X(b[0]))} y={Math.min(Y(a[1]), Y(b[1]))} width={Math.abs(X(b[0]) - X(a[0]))} height={Math.abs(Y(b[1]) - Y(a[1]))}
                   fill={colorDC(f.dc)} fillOpacity={0.45} />;
    }));
    out.push(panos?.length ? (
      <g key="dc" pointerEvents="none">
        <clipPath id={recorte}>{panos.map((pg, i) => <polygon key={i} points={pg.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ")} />)}</clipPath>
        <g clipPath={`url(#${recorte})`}>{rects}</g>
      </g>
    ) : <g key="dc" pointerEvents="none">{rects}</g>);
  }
  return <g>{out}</g>;
}

/** Rótulos sobre las franjas: su nombre (y su D/C en «D/C máximo») al centro de su paño mayor, sobre la franja; no sobre
 *  la viga del apoyo, que es donde caía el centro de una franja de dos tramos iguales, ni junto a la cara, donde van los
 *  valores de los diagramas. `nombres`: la capa «Franjas» está encendida. */
export function RotulosResultadosLosa({ r, mostrar, X, Y, px, caraEn, nombres = true }: Props & { nombres?: boolean }) {
  const panosC = usePanos(r, ROTULO_AL_CENTRO.includes(mostrar), caraEn);
  const out: ReactNode[] = [];
  const halo = { stroke: "var(--sb-bg)", strokeWidth: px(2.5), paintOrder: "stroke" as const };   // el de la planta
  r.franjas.forEach((f) => {
    const giro = (x: number, y: number) => (f.direccion === "Y" ? `rotate(-90 ${x} ${y})` : undefined);
    const texto = (clave: string, s: number, t: number, valor: string, color = "var(--sb-text)", peso = 400, tam = 10) => {
      const [x, y] = puntoFranja(f, s, t);
      out.push(<text key={clave} x={X(x)} y={Y(y)} dy="0.35em" fontSize={px(tam)} fontWeight={peso} textAnchor="middle" pointerEvents="none"
                     fill={color} transform={giro(X(x), Y(y))} {...halo}>{valor}</text>);
    };
    if (!panosC || (mostrar !== "dc" && !nombres)) return;
    const mayor = (panosC.get(f.id) ?? []).reduce<[number, number] | null>((m, [s0, s1]) => (!m || s1 - s0 > m[1] - m[0] + 1e-6 ? [s0, s1] : m), null);
    const s = mayor ? (mayor[0] + mayor[1]) / 2 : (f.s0 + f.s1) / 2;
    // El D/C manda en su vista (negrita); el nombre solo, igual que en la planta (PlantaLosa): mismo tamaño, peso y giro
    if (mostrar === "dc") texto(`${f.id}-dc`, s, 0, `${f.id} · ${f.dc.toFixed(2)}`, f.dc > 1 ? "var(--sb-fail)" : "var(--sb-text)", 600, 10.5);
    else texto(`${f.id}-n`, s, 0, f.id, f.estado === "ok" ? "var(--sb-label-orange)" : "var(--sb-fail)");
  });
  return <g>{out}</g>;
}

/** Leyenda compacta (opaca) de lo que se muestra. */
export function LeyendaResultadosLosa({ r, mostrar }: { r: ResultadoLosas; mostrar: MostrarLosa }) {
  const caja = "pointer-events-none absolute bottom-1.5 right-1.5 rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] px-1.5 py-1 text-[10px] shadow";
  if (r.campos && CONTINUOS.includes(mostrar)) {
    const [nombre, unidad, ultimo] = TITULO[mostrar]!;
    return <LeyendaContornos titulo={`${nombre} (${nombreCombo(ultimo ? r.combinacion : "CM+CV")}) [${unidad}]`} niveles={nivelesContorno(...rangoCampo(campo(r.campos, mostrar)))} />;
  }
  if (mostrar === "casos") {
    return (
      <div className={`${caja} flex items-center gap-2`}>
        {([["CM + CV", "var(--sb-viva)"], ["CM", "var(--sb-slab)"]] as const).map(([t, color]) => (
          <span key={t} className="flex items-center gap-1"><span className="inline-block h-[8px] w-[12px] border border-[var(--sb-border-strong)]" style={{ background: color }} />{t}</span>
        ))}
      </div>
    );
  }
  if (mostrar !== "dc") return null;
  const tramos = ESCALA_DC.map((t, i) => [i ? ESCALA_DC[i - 1].hasta : 0, t.hasta, t.color] as const);
  return (
    <div className={`${caja} flex items-center gap-1.5`}>
      {tramos.map(([a, b, c]) => (
        <span key={c} className="flex items-center gap-0.5"><span className="inline-block h-[8px] w-[12px]" style={{ background: c }} />{Number.isFinite(b) ? `${a.toFixed(1)}–${b.toFixed(1)}` : `> ${a.toFixed(1)}`}</span>
      ))}
    </div>
  );
}
