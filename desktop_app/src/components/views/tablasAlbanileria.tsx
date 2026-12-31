// Tablas de albañilería confinada (NTE E.070): una sola implementación para la app (tokens de la app) y para la memoria
// (blanco y negro de libro, con `TablaMem` de piezasMemoria.tsx), elegida con `memoria`. La tabla de muros sigue la hoja
// «Verificacion» de Luis (sus grupos y columnas); la de confinamientos es vertical, como el Cuadro 58 de Abanto: cada muro
// es un bloque de columnas (una por columna de confinamiento) y las magnitudes van en filas.
//
// Unidades: m, tonf, tonf·m y tonf/m² (esfuerzos del muro); cm y cm² (columnas y soleras).
import { createContext, Fragment, useContext, useMemo, type ReactNode } from "react";
import { fmt2, seccionTxt } from "../../lib/geometria";
import { rotuloEstribosAlb, textoArmado, type JuegoEstribos } from "../../lib/planoAlbanileria";
import { useColumnStore } from "../../store/useColumnStore";
import { esAlbanileria, type ClaseColumna, type ColumnaAlb, type MuroAlb, type ResultadoAlbanileria, type TablaDensidad } from "../../types/albanileriaDTO";
import { Estado, TablaMem, Tex, Unida } from "../modals/piezasMemoria";

interface Comun { res: ResultadoAlbanileria; memoria?: boolean }
/** Título de la tabla; en la memoria, «Tabla n. …». */
interface ConTitulo { titulo?: string }
/** Componente con varias tablas: en la memoria, número de la primera («Tabla n.»). */
interface ConNumero { tabla?: number }
interface Eleccion { activo?: string | null; alElegir?: (id: string) => void }

const ORDINAL = ["1er", "2do", "3er", "4to", "5to", "6to", "7mo", "8vo", "9no", "10mo"];
/** «1er piso», «2do piso»… (1 = el más bajo). */
export const nombrePiso = (piso: number): string => `${ORDINAL[piso - 1] ?? `${piso}°`} piso`;
/** Piso de un nivel del resultado (1 = el más bajo). */
export const pisoDe = (res: ResultadoAlbanileria, nivel: string): number => res.niveles.indexOf(nivel) + 1;
/** Muros en el orden de sus etiquetas: MX-2 antes que MX-10. */
export const porEtiqueta = (a: { label: string }, b: { label: string }): number => a.label.localeCompare(b.label, "es", { numeric: true });
const porc = (v: number): string => `${(100 * v).toFixed(2)} %`;
/** Espaciamiento que no gobierna (el motor lo manda como 99 o nulo). */
const esp = (v: number | null): string => (v === null || v >= 99 ? "—" : fmt2(v));
/** Texto partido en líneas donde calza `corte`: una celda angosta no ensancha su columna. */
const enLineas = (t: string, corte: RegExp): ReactNode => t.split(corte).map((p, i) => <Fragment key={i}>{i > 0 && <br />}{p}</Fragment>);
/** Juego de estribos de una columna de concreto armado con diseño P-M (el del módulo de columnas); `null` en las demás. */
export const juegoEstribosAlb = (q: ColumnaAlb): JuegoEstribos | null =>
  (q.concreto && q.pm ? useColumnStore.getState().resumen[q.id_modelo] ?? {} : null);
/** Rótulo de estribos del plano («1□Ø6mm:9@.05,rto@.25 c/ext.») en dos líneas: el resto, abajo. */
const estribosEnLineas = (t: string, juego?: JuegoEstribos | null): ReactNode => enLineas(rotuloEstribosAlb(t, juego), /(?<=,)(?=rto@)/);
/** Armado del plano («4Ø3/8" + 2Ø8mm»), un grupo de barras por línea. */
const armadoEnLineas = (t: string): ReactNode => enLineas(textoArmado(t), /(?= \+ )/);
/** Sección con la notación del plano, de sus lados en cm: «.15x.30». */
const seccionCm = (b: number, h: number): string => seccionTxt(b / 100, h / 100);

// ---------------------------------------------------------------- símbolos: TeX en la memoria, letra de la app en el panel
/** Dentro de la memoria (Tabla con `memoria`): los símbolos van en TeX. */
const EnMemoria = createContext(false);
const GRIEGAS: Record<string, string> = { sigma: "σ", alpha: "α", delta: "δ", phi: "ϕ", le: "≤", ge: "≥", times: "×", cdot: "·" };
/** Un grupo «{…}» con un nivel de llaves dentro (V_{m1}). */
const GRUPO = "\\{((?:[^{}]|\\{[^{}]*\\})*)\\}";
/** Fórmula TeX de las tablas como texto de la app, con el subíndice en línea como en las tablas de columnas y placas
 *  («Pu», «ϕMnx»): «\sigma_m \le F_a» → «σm ≤ Fa». Cubre lo que usan estas tablas: fracciones, \text, griegas, \sum,
 *  \le, \ge, \times, espacios y subíndices. */
export function texPlano(f: string): string {
  let s = f.replace(/\\(textstyle|displaystyle)/g, "");
  const frac = new RegExp(`\\\\[dt]?frac${GRUPO}${GRUPO}`);
  while (frac.test(s)) s = s.replace(frac, "$1/$2");
  s = s.replace(/\\text\{([^{}]*)\}/g, "$1").replace(/\\sum\s*/g, "Σ").replace(/\\%/g, "%")
    .replace(/\\([a-zA-Z]+)(?![a-zA-Z])/g, (t, k: string) => GRIEGAS[k] ?? t)
    .replace(/\\,/g, "\u2009").replace(/\\[;:]|\\ |\\quad/g, " ")
    .replace(/_\{([^{}]*)\}|_(\w)/g, (_t, a?: string, b?: string) => a ?? b ?? "")
    .replace(/[{}]/g, "").replace(/ {2,}/g, " ").trim();
  return s;
}
/** Símbolo o fórmula: TeX en la memoria; en el panel, texto con la letra de la app (como las tablas de columnas). */
function Sim({ f }: { f: string }) {
  return useContext(EnMemoria) ? <Tex f={f} /> : <>{texPlano(f)}</>;
}
/** Rótulo de una fila o columna: símbolo, texto y unidad. */
const rot = (tex: string, unidad?: string, texto?: string): ReactNode => <><Sim f={tex} />{texto ? ` ${texto}` : ""}{unidad ? ` (${unidad})` : ""}</>;
/** Título de columna en dos líneas: símbolo y unidad. */
const cab2 = (tex: string, unidad?: string): ReactNode => <><Sim f={tex} />{unidad && <><br />({unidad})</>}</>;

// ---------------------------------------------------------------- tabla genérica: un modelo, dos tintas
/** `izq`: lo que abarca varias columnas, a la izquierda. */
interface Celda { c: ReactNode; span?: number; izq?: boolean; muro?: string }
interface Fila { id?: string; seccion?: boolean; celdas: Celda[] }
/** `grupos`: columnas donde empieza un grupo; `compacta`: letra menor en la memoria (tabla muy ancha). */
interface Modelo { cab: Celda[][]; filas: Fila[]; grupos: number[]; compacta?: boolean }
const c = (x: ReactNode, extra?: Partial<Celda>): Celda => ({ c: x, ...extra });

const SEL = "bg-[var(--sb-select-ui)]";
const FIJA = "sticky left-0 z-[1] bg-inherit";
/** Alineación en el panel: la primera columna a la izquierda y las demás centradas bajo su título, como en columnas. */
const alineacion = (q: Celda, j: number): string =>
  (q.span ?? 1) > 1 ? (q.izq ? "text-left" : "text-center") : j === 0 ? "text-left" : "text-center";

/** «Cumple» en tinta normal y «No cumple» en rojo, como las verificaciones de columnas; en la memoria, en negrita. */
function estado(ok: boolean, memoria: boolean | undefined, si = "Cumple", no = "No cumple"): ReactNode {
  if (memoria) return si === "Cumple" && no === "No cumple" ? <Estado ok={ok} /> : <b className="whitespace-nowrap">{ok ? si : no}</b>;
  return ok ? si : <span className="font-semibold text-[var(--sb-fail)]">{no}</span>;
}

function Tabla({ m, memoria, titulo, activo, alElegir }: { m: Modelo; memoria?: boolean; titulo?: string } & Eleccion) {
  const total = m.cab[0].reduce((s, q) => s + (q.span ?? 1), 0);
  if (memoria) return <EnMemoria.Provider value><TablaHoja m={m} titulo={titulo} total={total} /></EnMemoria.Provider>;
  return <TablaPanel m={m} titulo={titulo} activo={activo} alElegir={alElegir} />;
}

/** La tabla en la memoria: TablaMem, en blanco y negro de libro. */
function TablaHoja({ m, titulo, total }: { m: Modelo; titulo?: string; total: number }) {
  const cab = m.cab.map((fila, i) => {
    let j = 0;
    return (
      <tr key={i} className={i < m.cab.length - 1 ? "border-b border-black" : ""}>
        {fila.map((q, k) => {
          const j0 = j;
          j += q.span ?? 1;
          return (
            <th key={k} colSpan={q.span} className={`px-1 py-[3px] align-middle font-semibold ${j0 || m.compacta ? "text-center" : "text-left"} ${i === m.cab.length - 1 ? "whitespace-nowrap" : ""} ${m.compacta ? "[&_.katex]:text-[1.05em]" : ""}${j0 && m.grupos.includes(j0) ? " border-l border-black" : ""}`}>
              {q.c}
            </th>
          );
        })}
      </tr>
    );
  });
  return (
    <TablaMem titulo={titulo} cab={<>{cab}</>} grupos={m.grupos} compacta={m.compacta} centro={Array.from({ length: total }, (_, j) => j).slice(m.compacta ? 0 : 1)}
              filas={m.filas.map((f) => f.celdas.map((q) => ((q.span ?? 1) > 1 ? <Unida n={q.span!} izq={q.izq}>{q.c}</Unida> : q.c)))} />
  );
}

/** La tabla en el panel, con el formato de las de columnas (Th/Td de ColumnaView): letra de la app con cifras tabulares,
 *  encabezado tenue, la primera columna a la izquierda y las demás centradas. La primera columna queda fija al desplazar a lo ancho y
 *  los pies de una fila entera también (siguen a la vista). */
function TablaPanel({ m, titulo, activo, alElegir }: { m: Modelo; titulo?: string } & Eleccion) {
  const borde = (j: number) => (j > 0 && m.grupos.includes(j) ? "border-l-2 border-l-[var(--sb-border-strong)]" : "");
  return (
    <div className="sb-tabla-alb sb-scroll max-w-full overflow-x-auto">
      {titulo && <div className="pb-1 text-[10.5px] font-semibold">{titulo}</div>}
      <table className="min-w-full border-collapse whitespace-nowrap text-[10.5px] tabular-nums">
        <thead className="text-[var(--sb-text-dim)]">
          {m.cab.map((fila, i) => {
            let j = 0;
            return (
              <tr key={i} className="border-b border-[var(--sb-border-strong)] bg-[var(--sb-bg)]">
                {fila.map((q, k) => {
                  const j0 = j, elegible = !!q.muro && !!alElegir;
                  j += q.span ?? 1;
                  return (
                    <th key={k} colSpan={q.span} onClick={elegible ? () => alElegir!(q.muro!) : undefined}
                        className={`px-1.5 py-[2px] align-middle font-normal ${alineacion(q, j0)} ${j0 === 0 && (q.span ?? 1) === 1 ? FIJA : ""} ${borde(j0)} ${q.muro && q.muro === activo ? SEL : ""} ${elegible ? "cursor-pointer hover:bg-[var(--sb-hover-ui)]" : ""}`}>
                      {q.c}
                    </th>
                  );
                })}
              </tr>
            );
          })}
        </thead>
        <tbody>
          {m.filas.map((f, i) => {
            let j = 0;
            const elegible = !!f.id && !!alElegir;
            return (
              <tr key={f.id ?? i} onClick={elegible ? () => alElegir!(f.id!) : undefined}
                  className={`border-b border-[var(--sb-border)] ${f.seccion ? "bg-[var(--sb-panel)]" : f.id && f.id === activo ? SEL : "bg-[var(--sb-bg)]"} ${elegible ? "cursor-pointer hover:bg-[var(--sb-hover-ui)]" : ""}`}>
                {f.celdas.map((q, k) => {
                  const j0 = j, fila = (q.span ?? 1) > 1 && q.izq;
                  j += q.span ?? 1;
                  return (
                    <td key={k} colSpan={q.span} className={`px-1.5 py-[2px] ${alineacion(q, j0)} ${j0 === 0 && (q.span ?? 1) === 1 ? FIJA : ""} ${borde(j0)} ${q.muro && q.muro === activo ? SEL : ""}`}>
                      {fila ? <span className="sticky left-1.5 inline-block">{q.c}</span> : q.c}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const Vacia = ({ memoria, children }: { memoria?: boolean; children: ReactNode }) =>
  (memoria ? null : <div className="px-2 py-3 text-[10.5px] text-[var(--sb-text-dim)]">{children}</div>);

// ---------------------------------------------------------------- muros (hoja «Verificacion»)
/** `texto`: columna de texto (a la izquierda en el panel); las demás son números. */
interface Columna { cab: ReactNode; v: (m: MuroAlb) => ReactNode; concreto?: boolean; texto?: boolean }

function modeloMuros(res: ResultadoAlbanileria, nivel: string, direccion: "X" | "Y", memoria: boolean): Modelo {
  const F = "tonf", M = "tonf·m", S = "tonf/m²";
  const muros = res.muros.filter((m) => m.nivel === nivel && m.direccion === direccion).sort(porEtiqueta);
  const delgado = (m: MuroAlb): ReactNode => (m.cumple_espesor ? fmt2(m.t)
    : memoria ? `${fmt2(m.t)} †` : <span className="text-[var(--sb-fail)]" title={`t < h/${res.config.zona_1 ? 25 : 20} = ${fmt2(m.t_min)} m (E.070 7.1.1a)`}>{fmt2(m.t)}</span>);
  const grupos: { nombre: string; cols: Columna[] }[] = [
    { nombre: "Datos iniciales", cols: [
      { cab: "Muro", v: (m) => <b>{m.label}</b>, concreto: true },
      { cab: cab2("L", "m"), v: (m) => fmt2(m.L), concreto: true },
      { cab: cab2("h", "m"), v: (m) => fmt2(m.h), concreto: true },
      { cab: cab2("t", "m"), v: (m) => (esAlbanileria(m) ? delgado(m) : fmt2(m.t)), concreto: true },
      { cab: "Material", v: (m) => (esAlbanileria(m) ? "Albañilería" : `Concreto f'c = ${m.fc ?? 210}`), concreto: true, texto: true },
      { cab: cab2("f'_m", S), v: (m) => String(Math.round(m.fm * 1000) / 100) },
      { cab: cab2("v'_m", S), v: (m) => fmt2(m.vm * 10) },
    ] },
    { nombre: "Cargas verticales", cols: [
      { cab: cab2("P_m = D + L", F), v: (m) => fmt2(m.Pm) },
      { cab: cab2(`P_g = D + ${res.config.fraccion_cv}L`, F), v: (m) => fmt2(m.Pg) },
    ] },
    { nombre: "Sismo moderado", cols: [
      { cab: cab2("V_e", F), v: (m) => fmt2(m.Ve), concreto: true },
      { cab: cab2("M_e", M), v: (m) => fmt2(m.Me), concreto: true },
    ] },
    { nombre: "Sismo severo (R = 3)", cols: [
      { cab: cab2("V_E", F), v: (m) => fmt2(m.VE), concreto: true },
      { cab: cab2("M_E", M), v: (m) => fmt2(m.ME), concreto: true },
    ] },
    { nombre: "Verificación por cargas verticales", cols: [
      { cab: cab2(`t_{min} = h/${res.config.zona_1 ? 25 : 20}`, "m"), v: (m) => fmt2(m.t_min) },
      { cab: cab2("t \\ge t_{min}"), v: (m) => estado(m.cumple_espesor, memoria), texto: true },
      { cab: cab2("\\sigma_m", S), v: (m) => fmt2(m.sigma_m) },
      { cab: cab2("F_a", S), v: (m) => fmt2(m.Fa) },
      { cab: cab2("0.15f'_m", S), v: (m) => fmt2(m.sigma_limite) },
      { cab: cab2("\\sigma_m \\le F_a,\\ 0.15f'_m"), v: (m) => estado(m.cumple_axial, memoria), texto: true },
    ] },
    { nombre: "Fisuración", cols: [
      { cab: cab2("\\alpha = \\dfrac{V_e L}{M_e}"), v: (m) => fmt2(m.alfa_bruto) },
      { cab: cab2("\\tfrac{1}{3} \\le \\alpha \\le 1"), v: (m) => fmt2(m.alfa) },
      { cab: cab2("V_m", F), v: (m) => fmt2(m.Vm), concreto: true },
      { cab: cab2("0.55V_m", F), v: (m) => fmt2(m.Vm_055) },
      { cab: cab2("V_e \\le 0.55V_m"), v: (m) => <>{estado(m.cumple_fisuracion, memoria)}{!m.cumple_fisuracion && ` (+${(100 * m.exceso_fisuracion).toFixed(0)} %)`}</>, texto: true },
    ] },
    { nombre: "Vu y Mu por sismo severo", cols: [
      { cab: cab2("\\dfrac{V_{m1}}{V_{e1}}"), v: (m) => fmt2(m.factor_bruto) },
      { cab: cab2("2 \\le \\dfrac{V_{m1}}{V_{e1}} \\le 3"), v: (m) => fmt2(m.factor) },
      { cab: cab2("V_u", F), v: (m) => fmt2(m.Vu) },
      { cab: cab2("M_u", M), v: (m) => fmt2(m.Mu) },
    ] },
    { nombre: "Refuerzo horizontal", cols: [
      { cab: cab2("0.05f'_m", S), v: (m) => fmt2(m.sigma_005) },
      { cab: cab2("V_u \\ge V_m"), v: (m) => (memoria ? <b>{m.agrietado ? "Agrietado" : "No agrietado"}</b> : m.agrietado ? "Agrietado" : "No agrietado"), texto: true },
      { cab: cab2("\\sigma_m \\ge 0.05f'_m"), v: (m) => (m.por_axial ? "Sí" : "No"), texto: true },
      { cab: "Refuerzo", v: (m) => (m.refuerzo_horizontal.requerido ? m.refuerzo_horizontal.texto : "–"), texto: true },
    ] },
  ];
  const cols = grupos.flatMap((g) => g.cols);
  const inicios: number[] = [];
  grupos.reduce((j, g) => { inicios.push(j); return j + g.cols.length; }, 0);
  const filas: Fila[] = muros.map((m) => ({
    id: esAlbanileria(m) ? m.id : undefined,
    celdas: cols.map((q) => c(esAlbanileria(m) || q.concreto ? q.v(m) : "")),
  }));
  const rs = res.resistencia.find((q) => q.nivel === nivel && q.direccion === direccion);
  if (rs) {
    filas.push({ seccion: true, celdas: [c(<>
      <Sim f={`\\textstyle\\sum V_m = ${fmt2(rs.suma_Vm)}\\ \\text{tonf} \\;${rs.cumple ? "\\ge" : "<"}\\; V_E = ${fmt2(rs.VE)}\\ \\text{tonf}`} />
      <span className="ml-3">{estado(rs.cumple, memoria)}</span>
      {rs.elastico && " · ΣVm ≥ 3·VE: refuerzo mínimo"}{rs.fuente === "muros" && " · VE: suma de los cortantes de los muros"}
    </>, { span: cols.length, izq: true })] });
  }
  if (memoria && muros.some((m) => esAlbanileria(m) && !m.cumple_espesor)) {
    filas.push({ seccion: true, celdas: [c(`† t < h/${res.config.zona_1 ? 25 : 20} (E.070 7.1.1a)`, { span: cols.length, izq: true })] });
  }
  return { cab: [grupos.map((g) => c(<b>{g.nombre}</b>, { span: g.cols.length })), cols.map((q) => c(q.cab, { izq: q.texto }))], filas, grupos: inicios, compacta: true };
}

/** Tabla grande de muros de un entrepiso y una dirección, con el formato de la hoja «Verificacion» de Luis. `activo`:
 *  fila resaltada; `alElegir`: clic en una fila. */
export function TablaMurosAlb({ res, memoria, titulo, nivel, direccion, activo, alElegir }: Comun & ConTitulo & Eleccion & { nivel: string; direccion: "X" | "Y" }) {
  const m = useMemo(() => modeloMuros(res, nivel, direccion, !!memoria), [res, nivel, direccion, memoria]);
  if (!m.filas.length) return <Vacia memoria={memoria}>Sin muros en {direccion} en este piso.</Vacia>;
  return <Tabla m={m} memoria={memoria} titulo={titulo} activo={activo} alElegir={alElegir} />;
}

// ---------------------------------------------------------------- columnas de confinamiento y soleras (vertical)
/** Cambio de clase de una columna del modelo (confinamiento o concreto armado). */
type AlClasificar = (q: ColumnaAlb, clase: ClaseColumna) => void;
const NOMBRE_CLASE: Record<ClaseColumna, string> = { confinamiento: "Confinamiento", concreto: "Concreto armado" };

/** Clase de la columna: un selector en la app si está en el modelo; texto en la memoria. */
function clase(q: ColumnaAlb, alClasificar?: AlClasificar): ReactNode {
  const k: ClaseColumna = q.concreto ? "concreto" : "confinamiento";
  if (!alClasificar || !q.modelada || !q.id_modelo) return NOMBRE_CLASE[k];
  return (
    // La letra y el relleno en línea: .sb-input (después de las utilidades) los pisa, y el selector ensancharía la columna
    <select className="sb-input" style={{ height: 17, fontSize: 10, padding: "0 0 0 2px" }} value={k} onClick={(e) => e.stopPropagation()}
            onChange={(e) => alClasificar(q, e.target.value as ClaseColumna)}>
      {(Object.keys(NOMBRE_CLASE) as ClaseColumna[]).map((c) => <option key={c} value={c}>{NOMBRE_CLASE[c]}</option>)}
    </select>
  );
}

function modeloConfinamiento(muros: MuroAlb[], alClasificar?: AlClasificar): Modelo {
  const total = 1 + muros.reduce((s, m) => s + m.columnas.length, 0);
  const delMuro = (r: ReactNode, v: (m: MuroAlb) => ReactNode): Fila => ({ celdas: [c(r), ...muros.map((m) => c(v(m), { span: m.columnas.length, muro: m.id }))] });
  // Tabla vertical: cada columna es una columna de confinamiento; sus números a la derecha y sus textos (encabezado,
  // armado, estribos) centrados, como los de la solera que abarcan el muro
  const deColumna = (r: ReactNode, v: (q: ColumnaAlb, m: MuroAlb) => ReactNode): Fila =>
    ({ celdas: [c(r), ...muros.flatMap((m) => m.columnas.map((q) => c(v(q, m), { muro: m.id })))] });
  const seccion = (t: string): Fila => ({ seccion: true, celdas: [c(<b>{t}</b>, { span: total, izq: true })] });
  const conTransversal = muros.some((m) => m.columnas.some((q) => q.Pt > 0)), modeladas = muros.some((m) => m.columnas.some((q) => q.modelada && q.nombre));
  const inicios: number[] = [];
  muros.reduce((j, m) => { inicios.push(j); return j + m.columnas.length; }, 1);
  return {
    grupos: inicios,
    cab: [
      [c("Muro"), ...muros.map((m) => c(<b>{m.label}</b>, { span: m.columnas.length, muro: m.id }))],
      [c("Columna"), ...muros.flatMap((m) => m.columnas.map((_q, i) => c(`C${i + 1}`, { muro: m.id })))],
      [c("Tipo"), ...muros.flatMap((m) => m.columnas.map((q) => c(<b>{q.tipo}</b>, { muro: m.id })))],
      [c("Ubicación"), ...muros.flatMap((m) => m.columnas.map((q) => c(q.extrema ? "Extrema" : "Interna", { muro: m.id })))],
      [c("Clase"), ...muros.flatMap((m) => m.columnas.map((q) => c(clase(q, alClasificar), { muro: m.id })))],
    ],
    filas: [
      seccion("Fuerzas internas"),
      delMuro(rot("P_g", "tonf"), (m) => fmt2(m.Pg)),
      delMuro(rot("V_m", "tonf"), (m) => fmt2(m.Vm)),
      delMuro(rot("M_u", "tonf·m"), (m) => fmt2(m.Mu)),
      delMuro(rot("L", "m"), (m) => fmt2(m.L)),
      delMuro(rot("L_m", "m"), (m) => fmt2(m.Lm)),
      delMuro(rot("N_c"), (m) => m.Nc),
      delMuro(rot("h", "m"), (m) => fmt2(m.hp)),
      delMuro(rot("M", "tonf·m"), (m) => fmt2(m.M)),
      delMuro(rot("F = M/L", "tonf"), (m) => fmt2(m.F)),
      deColumna(rot("P_c", "tonf"), (q) => fmt2(q.Pc)),
      ...(conTransversal ? [deColumna(rot("P_t", "tonf"), (q) => (q.Pt > 0 ? fmt2(q.Pt) : "–"))] : []),
      deColumna(rot("V_c", "tonf"), (q) => fmt2(q.Vc)),
      deColumna(rot("T", "tonf"), (q) => fmt2(q.T)),
      deColumna(rot("C", "tonf"), (q) => fmt2(q.C)),
      seccion("Refuerzo vertical"),
      deColumna(rot("A_{sf}", "cm²"), (q) => fmt2(q.Asf)),
      deColumna(rot("A_{st}", "cm²"), (q) => fmt2(q.Ast)),
      deColumna(rot("A_{s\\,mín}", "cm²"), (q) => fmt2(q.As_min)),
      deColumna(rot("A_s", "cm²", "requerido"), (q) => fmt2(q.As_req)),
      deColumna("Armado", (q) => armadoEnLineas(q.armado.texto)),
      deColumna(rot("A_s", "cm²", "colocado"), (q) => fmt2(q.As)),
      seccion("Sección"),
      deColumna(rot("\\delta"), (q) => q.delta.toFixed(1)),
      deColumna(rot("A_n", "cm²"), (q) => fmt2(q.An)),
      deColumna(rot("A_{cf}", "cm²"), (q) => fmt2(q.Acf)),
      deColumna(rot("15\\,t", "cm²"), (q) => fmt2(q.A15)),
      deColumna(rot("b \\times D"), (q) => seccionCm(q.b, q.D)),
      deColumna(rot("A_c", "cm²"), (q) => fmt2(q.Ac)),
      deColumna("Núcleo (cm²)", (q) => fmt2(q.nucleo)),
      ...(modeladas ? [deColumna("Columna del modelo", (q) => (q.modelada && q.nombre ? q.nombre : "–"))] : []),
      seccion("Estribos"),
      deColumna(rot("s_1", "cm"), (q) => esp(q.estribos.s1)),
      deColumna(rot("s_2", "cm"), (q) => esp(q.estribos.s2)),
      deColumna(rot("s_3", "cm"), (q) => fmt2(q.estribos.s3)),
      deColumna(rot("s_4", "cm"), (q) => fmt2(q.estribos.s4)),
      deColumna("Zona confinada (cm)", (q) => q.estribos.zona),
      deColumna("Estribos", (q) => estribosEnLineas(q.estribos.texto, juegoEstribosAlb(q))),
      seccion("Viga solera"),
      delMuro(rot("T_s", "tonf"), (m) => fmt2(m.solera.Ts)),
      delMuro(rot("A_s", "cm²"), (m) => fmt2(m.solera.As_calculo)),
      delMuro(rot("A_{s\\,mín}", "cm²"), (m) => fmt2(m.solera.As_min)),
      delMuro("Armado", (m) => textoArmado(m.solera.armado.texto)),
      delMuro(rot("A_s", "cm²", "colocado"), (m) => fmt2(m.solera.As)),
      delMuro(rot("b \\times h"), (m) => seccionCm(m.solera.b, m.solera.h)),
      delMuro("Estribos", (m) => estribosEnLineas(m.solera.estribos.texto)),
      delMuro("Tipo", (m) => <b>{m.solera.tipo}</b>),
    ],
  };
}

/** Muros en bloques de hasta `maximo` columnas de confinamiento, sin partir un muro. */
function enBloques(muros: MuroAlb[], maximo: number): MuroAlb[][] {
  const bloques: MuroAlb[][] = [];
  let n = 0;
  muros.forEach((m) => {
    if (!bloques.length || n + m.columnas.length > maximo) { bloques.push([]); n = 0; }
    bloques[bloques.length - 1].push(m);
    n += m.columnas.length;
  });
  return bloques;
}

/** Tabla vertical de columnas de confinamiento y vigas soleras (formato del Cuadro 58 de Abanto). `muros`: ids a mostrar,
 *  en orden (por defecto, todos los de ese nivel y dirección). En la memoria se parte en bloques de `porBloque` columnas
 *  de confinamiento, que repiten los rótulos. */
export function TablaConfinamientoAlb({ res, memoria, titulo, nivel, direccion, muros, activo, alElegir, alClasificar, porBloque = 8 }:
  Comun & ConTitulo & Eleccion & { nivel: string; direccion?: "X" | "Y"; muros?: string[]; porBloque?: number; alClasificar?: AlClasificar }) {
  const modelos = useMemo(() => {
    const todos = res.muros.filter(esAlbanileria);
    const lista = muros ? muros.map((id) => todos.find((m) => m.id === id)).filter((m): m is MuroAlb => !!m)
      : todos.filter((m) => m.nivel === nivel && (!direccion || m.direccion === direccion)).sort((a, b) => a.direccion.localeCompare(b.direccion) || porEtiqueta(a, b));
    return (memoria ? enBloques(lista, porBloque) : lista.length ? [lista] : []).map((b) => modeloConfinamiento(b, memoria ? undefined : alClasificar));
  }, [res, nivel, direccion, muros, memoria, porBloque, alClasificar]);
  if (!modelos.length) return <Vacia memoria={memoria}>Sin muros de albañilería{direccion ? ` en ${direccion}` : ""} en este piso.</Vacia>;
  return <>{modelos.map((m, i) => <Tabla key={i} m={m} memoria={memoria} titulo={i ? undefined : titulo} activo={activo} alElegir={alElegir} />)}</>;
}

// ---------------------------------------------------------------- densidad de muros (19.2b)
/** Pisos seguidos con la misma tabla (planta típica) en una sola. */
function plantasTipicas(res: ResultadoAlbanileria, nivel?: string, direccion?: "X" | "Y"): { pisos: number[]; t: TablaDensidad }[] {
  const firma = (t: TablaDensidad) => JSON.stringify([t.direccion, t.Ap, t.filas]);
  const grupos: { pisos: number[]; t: TablaDensidad }[] = [];
  (["X", "Y"] as const).filter((d) => !direccion || d === direccion).forEach((d) => {
    res.densidad.tablas.filter((t) => t.direccion === d && (!nivel || t.nivel === nivel))
      .sort((a, b) => pisoDe(res, a.nivel) - pisoDe(res, b.nivel))
      .forEach((t) => {
        const g = grupos[grupos.length - 1], piso = pisoDe(res, t.nivel);
        if (g && firma(g.t) === firma(t) && g.pisos[g.pisos.length - 1] === piso - 1) g.pisos.push(piso);
        else grupos.push({ pisos: [piso], t });
      });
  });
  return grupos;
}

const rangoPisos = (p: number[]): string => (p.length === 1 ? nombrePiso(p[0]) : `${ORDINAL[p[0] - 1] ?? `${p[0]}°`} a ${nombrePiso(p[p.length - 1])}`);

/** Densidad mínima de muros reforzados (19.2b): Z, U, S, N y ZUSN/56, y por piso y dirección la tabla Muro | L | t | L·t
 *  con Σ(L·t)/Ap, como la hoja «Densidad Muros» de Luis. Los pisos iguales (planta típica) comparten tabla. */
export function TablaDensidadAlb({ res, memoria, tabla, nivel, direccion }: Comun & ConNumero & { nivel?: string; direccion?: "X" | "Y" }) {
  const d = res.densidad;
  const tablas = useMemo(() => plantasTipicas(res, nivel, direccion).map(({ pisos, t }) => {
    const filas: Fila[] = [...t.filas].sort(porEtiqueta).map((f) => ({ celdas: [c(f.material === "concreto" ? `${f.label} *` : f.label), c(fmt2(f.L)), c(fmt2(f.t)), c(f.Lt.toFixed(3))] }));
    filas.push({ seccion: true, celdas: [c(<>
      <Sim f={`\\textstyle\\sum L\\,t / A_p = ${(100 * t.densidad).toFixed(2)}\\,\\% \\;${t.cumple ? "\\ge" : "<"}\\; ${(100 * d.limite).toFixed(2)}\\,\\%`} /><span className="ml-3">{estado(t.cumple, memoria)}</span>
    </>, { span: 4, izq: true })] });
    if (t.filas.some((f) => f.material === "concreto")) filas.push({ seccion: true, celdas: [c(<>* Concreto: <Sim f="t\,E_c/E_m" /></>, { span: 4, izq: true })] });
    const modelo: Modelo = { grupos: [], cab: [[c("Muro"), c(cab2("L", "m")), c(cab2("t", "m")), c(cab2("L\\,t", "m²"))]], filas };
    return { modelo, titulo: `Muros en ${t.direccion} – ${rangoPisos(pisos)} · Ap = ${fmt2(t.Ap)} m²` };
  }), [res, nivel, direccion, memoria, d.limite]);
  const parametros: Modelo = useMemo(() => ({
    grupos: [], cab: [[c(<Sim f="N" />), c(<Sim f="Z" />), c(<Sim f="U" />), c(<Sim f="S" />), c(<Sim f="Z\,U\,S\,N/56" />)]],
    filas: [{ celdas: [c(d.N), c(fmt2(d.Z)), c(fmt2(d.U)), c(fmt2(d.S)), c(<b>{porc(d.limite)}</b>)] }],
  }), [d]);
  if (!tablas.length) return <Vacia memoria={memoria}>Sin muros portantes para la densidad.</Vacia>;
  const rotulo = (i: number, t: string): string => (memoria && tabla ? `Tabla ${tabla + i}. ${t}` : t);
  return (
    <div className={memoria ? "" : "flex flex-col gap-2"}>
      <Tabla m={parametros} memoria={memoria} titulo={rotulo(0, "Densidad mínima de muros reforzados")} />
      <div className={memoria ? "flex flex-wrap items-start justify-center gap-x-10" : "flex flex-wrap items-start gap-x-4 gap-y-2 [&>*]:flex-1"}>
        {tablas.map((q, i) => <Tabla key={i} m={q.modelo} memoria={memoria} titulo={rotulo(i + 1, q.titulo)} />)}
      </div>
    </div>
  );
}

/** Tablas que dibuja `TablaDensidadAlb` (para llevar la numeración «Tabla n.» de la memoria). */
export const cuantasTablasDensidad = (res: ResultadoAlbanileria, nivel?: string): number => 1 + plantasTipicas(res, nivel).length;

// ---------------------------------------------------------------- resistencia al corte del edificio (26.4)
/** ΣVm ≥ VE por entrepiso y dirección (26.4); con `nivel`, solo ese entrepiso. Con `direccion` (el panel ya la filtra), sin
 *  su columna. */
export function TablaResistenciaAlb({ res, memoria, titulo, nivel, direccion }: Comun & ConTitulo & { nivel?: string; direccion?: "X" | "Y" }) {
  const m: Modelo = useMemo(() => ({
    grupos: [],
    cab: [[c("Piso"), ...(direccion ? [] : [c("Dirección", { izq: true })]), c(cab2("\\textstyle\\sum V_m", "tonf")), c(cab2("V_E", "tonf")), c(cab2("\\textstyle\\sum V_m / V_E")), c("", { izq: true })]],
    filas: res.resistencia.filter((f) => (!nivel || f.nivel === nivel) && (!direccion || f.direccion === direccion)).sort((a, b) => pisoDe(res, a.nivel) - pisoDe(res, b.nivel) || a.direccion.localeCompare(b.direccion)).map((f) => ({
      celdas: [c(nombrePiso(pisoDe(res, f.nivel))), ...(direccion ? [] : [c(f.direccion)]), c(fmt2(f.suma_Vm)), c(fmt2(f.VE)), c(f.VE > 0 ? fmt2(f.suma_Vm / f.VE) : "—"),
        c(<>{estado(f.cumple, memoria)}{f.elastico && " · elástico"}</>)],
    })),
  }), [res, memoria, nivel, direccion]);
  if (!m.filas.length) return <Vacia memoria={memoria}>Sin muros para la resistencia al corte.</Vacia>;
  return <Tabla m={m} memoria={memoria} titulo={titulo} />;
}

// ---------------------------------------------------------------- tipos de columnas y de soleras
/** Sección (cm) en notación de plano, entre paréntesis tras un nombre: «VS-1 (.13x.20)», «(.25x1.00)». */
export const seccionPlano = (b: number, h: number): string => `(${seccionCm(b, h)})`;
/** Tipos de columna y de solera que usan los muros de un entrepiso (todos sin `nivel`). */
function tiposUsados(res: ResultadoAlbanileria, nivel?: string, direccion?: "X" | "Y"): Pick<ResultadoAlbanileria, "tipos_columna" | "tipos_solera"> {
  if (!nivel && !direccion) return res;
  const muros = res.muros.filter((m) => (!nivel || m.nivel === nivel) && (!direccion || m.direccion === direccion) && esAlbanileria(m));
  const cols = new Set(muros.flatMap((m) => m.columnas.map((q) => q.tipo))), sols = new Set(muros.map((m) => m.solera.tipo));
  return { tipos_columna: res.tipos_columna.filter((t) => cols.has(t.tipo)), tipos_solera: res.tipos_solera.filter((t) => sols.has(t.tipo)) };
}
/** Tablas que dibuja `TablaTiposAlb`. */
export const cuantasTablasTipos = (res: ResultadoAlbanileria, nivel?: string): number => {
  const t = tiposUsados(res, nivel);
  return (t.tipos_columna.length ? 1 : 0) + (t.tipos_solera.length ? 1 : 0);
};

/** Tipos de columnas de confinamiento y de vigas soleras con su armado: C-1 (.13x.20) 4Ø3/8"…; VS-1… Con `nivel`, los
 *  que usa ese entrepiso. */
export function TablaTiposAlb({ res, memoria, tabla, apiladas, nivel, direccion }: Comun & ConNumero & { apiladas?: boolean; nivel?: string; direccion?: "X" | "Y" }) {
  const [columnas, soleras] = useMemo(() => {
    const usados = tiposUsados(res, nivel, direccion);
    const cab = (acero: string): Celda[][] => [[c("Tipo"), c("Sección", { izq: true }), c(acero, { izq: true }), c("Estribos", { izq: true })]];
    // Sección, armado y estribos con la notación de los cuadros del plano: «.13x.20», «4Ø3/8" + 2Ø8mm», «1□Ø6mm:1@.05,…»
    const fila = (tipo: string, b: number, h: number, armado: string, estribos: string): Fila =>
      ({ celdas: [c(<b>{tipo}</b>), c(seccionCm(b, h)), c(textoArmado(armado)), c(rotuloEstribosAlb(estribos))] });
    const col: Modelo = { grupos: [], cab: cab("Refuerzo vertical"), filas: usados.tipos_columna.map((t) => fila(t.tipo, t.b, t.D, t.armado, t.estribos)) };
    const sol: Modelo = { grupos: [], cab: cab("Refuerzo"), filas: usados.tipos_solera.map((t) => fila(t.tipo, t.b, t.h, t.armado, t.estribos)) };
    return [col, sol];
  }, [res, nivel, direccion]);
  if (!columnas.filas.length && !soleras.filas.length) return <Vacia memoria={memoria}>Sin columnas de confinamiento ni soleras.</Vacia>;
  const rotulo = (i: number, t: string): string => (memoria && tabla ? `Tabla ${tabla + i}. ${t}` : t);
  return (
    <div className={memoria ? "flex flex-wrap items-start justify-center gap-x-10" : apiladas ? "flex flex-col gap-2" : "flex flex-wrap items-start gap-x-4 gap-y-2 [&>*]:flex-1"}>
      {columnas.filas.length > 0 && <Tabla m={columnas} memoria={memoria} titulo={rotulo(0, "Columnas de confinamiento")} />}
      {soleras.filas.length > 0 && <Tabla m={soleras} memoria={memoria} titulo={rotulo(columnas.filas.length ? 1 : 0, "Vigas soleras")} />}
    </div>
  );
}
