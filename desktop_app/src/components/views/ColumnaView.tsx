import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { direccionCorte, rotuloEstribosColumna, sismoDe, sismoDemandas } from "../../lib/planoColumna";
import { fmt2, formatoCota } from "../../lib/geometria";
import { useBeamStore } from "../../store/useBeamStore";
import { estadoColumna, useColumnStore, type PestanaColumna } from "../../store/useColumnStore";
import { ChevronDown, ChevronRight, Eye, EyeOff } from "lucide-react";
import { createPortal } from "react-dom";
import type { AporteCortante, PisoColumna, ResultadoColumna, ResumenColumna, SistemaColumna } from "../../types/columnaDTO";
import { nombreSistemaColumna } from "../../lib/sistemaProyecto";
import { AlzadoEstribos, PALETA_PANTALLA, useContextoColumna } from "./AlzadoEstribos";
import { ANCHO_DER_PISOS, ANCHO_IZQ_PISOS, AlzadoPisos, geometriaPisos } from "./AlzadoPisos";
import { SeccionEditor } from "./SeccionEditor";
import { abrirSeccionColumnaArchivo, abrirSeccionColumnaNueva, cargarSeccionesColumnaEjemplo } from "../../lib/archivoSeccionColumna";
import { Divisor, PestanaPlegada, useDivision } from "../ui/DivisionPaneles";
import { Cargando } from "../ui/Cargando";
import { VentanaFlotante } from "../ui/VentanaFlotante";
import { DiagramaPMDiseno, InteraccionBiaxial, useTamano } from "./graficosComunes";

const FS = 9;

/** Lo que leen los P-M, la superficie y la tabla de pares: una columna del modelo o una sección dibujada. */
export type DatosInteraccion = Pick<ResultadoColumna, "id" | "label" | "nivel" | "extremo" | "diagramas" | "demandas" | "pares" | "patron" | "contorno" | "contornos" | "superficie" | "completo" | "ejes_cruzados">
  & { estado: Pick<ResultadoColumna["estado"], "dc_flexion"> };

/** Bloque con título que se pliega con un clic; recuerda si quedó plegado (por `clave`). */
function Plegable({ clave, titulo, children }: { clave: string; titulo: ReactNode; children: ReactNode }) {
  const k = `sb-col-plegado-${clave}`;
  const [abierto, setAbierto] = useState(() => { try { return localStorage.getItem(k) !== "1"; } catch { return true; } });
  const alternar = () => setAbierto((a) => { try { localStorage.setItem(k, a ? "1" : "0"); } catch { /* sin almacenamiento */ } return !a; });
  return (
    <div>
      <button type="button" onClick={alternar} className="mb-1 flex w-full items-center gap-1 text-left font-semibold hover:text-[var(--sb-brand)]">
        {abierto ? <ChevronDown size={11} /> : <ChevronRight size={11} />}{titulo}
      </button>
      {abierto && children}
    </div>
  );
}

/** Diagrama de interacción de diseño (ϕPn - ϕMn) con los pares Pu - Mu de las combinaciones. */
function DiagramaPM({ r, eje }: { r: DatosInteraccion; eje: "x" | "y" }) {
  const red = r.diagramas[eje].reducido;
  const Mk = eje === "x" ? "Mx" : "My";
  const alerta = useColumnStore((s) => s.alerta?.startsWith("Flexocompresión") ?? false);
  const puntos = useMemo(() => r.patron
    // Columna patrón: cada par de cada combinación, extremo, piso y columna del grupo, con su signo
    ? r.patron.demandas[eje].map((d) => ({
      clave: `${d.id}|${d.extremo}|${d.etiqueta}`, M: d.M, P: d.P, dc: d.dc,
      texto: `${d.nivel} · ${d.label} · ${d.extremo === "inf" ? "Bottom" : "Top"} · ${d.etiqueta}: Pu = ${fmt2(d.P)} tonf · ${Mk} = ${fmt2(d.M)} tonf·m · D/C = ${fmt2(d.dc)}`,
    }))
    : r.demandas[eje].map((d) => ({
      clave: d.etiqueta, M: d[Mk], P: d.P, dc: d.dc,
      texto: `${d.etiqueta}: Pu = ${fmt2(d.P)} tonf · ${Mk} = ${fmt2(d[Mk])} tonf·m · D/C = ${fmt2(d.dc)}`,
    })), [r, eje, Mk]);
  return <DiagramaPMDiseno M={red.M} P={red.P} puntos={puntos} alerta={alerta} etM={`${Mk} = ${eje === "x" ? "M2" : "M3"} (tonf·m)`}
                           titulo={`P-${Mk.toUpperCase()}`} subtitulo={`SISMO ${sismoDemandas(eje, r)}`} />;
}

/** Alto / ancho de cada P-M: el de la memoria (330 × 300). */
export const PROPORCION_PM = 300 / 330;

/** P-Mx y P-My lado a lado siempre, como en placas (apilados quedaban achatados); en un panel angosto no se estiran a lo
 *  alto: su alto se limita a su proporción y la tabla toma lo que sobra. */
export function PMColumna({ r }: { r: DatosInteraccion }) {
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const reparto = (3 / 5) * h, propio = (PROPORCION_PM * w) / 2;
  // Con el panel casi plegado (h < 110) el alto no puede quedar negativo: el navegador lo ignoraría
  const alto = w > 0 && h > 0 ? Math.max(0, Math.min(160, h - 110), Math.min(reparto, propio, h - 110)) : undefined;
  return (
    <div ref={ref} className="flex h-full flex-col">
      <div className={`flex min-h-0 ${alto === undefined ? "flex-[3]" : "shrink-0"}`} style={alto === undefined ? undefined : { height: alto }}>
        <div className="min-h-0 min-w-0 flex-1"><DiagramaPM r={r} eje="x" /></div>
        <div className="min-h-0 min-w-0 flex-1 border-l border-[var(--sb-border)]"><DiagramaPM r={r} eje="y" /></div>
      </div>
      <div className="min-h-[110px] flex-[2] border-t border-[var(--sb-border)]"><TablaPares r={r} /></div>
    </div>
  );
}

/** «4 pisos · 2 columnas del grupo»: de dónde salen las fuerzas de la columna patrón. */
function textoGrupo(r: Pick<ResultadoColumna, "patron">): string {
  const m = r.patron?.miembros ?? [];
  const pisos = new Set(m.map((q) => q.nivel)).size, cols = new Set(m.map((q) => q.label)).size;
  return `${pisos} ${pisos === 1 ? "piso" : "pisos"}${cols > 1 ? ` · ${cols} columnas` : ""} del grupo`;
}

/** Filtro de columna de tabla: lista con casillas para marcar una o varias opciones; va en <body> para que la tabla no la recorte. */
export function FiltroCasillas({ titulo, todas, opciones, fuera, onCambio }: {
  titulo: string; todas: string; opciones: { valor: string; texto: string }[]; fuera: string[]; onCambio: (fuera: string[]) => void;
}) {
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number } | null>(null);
  const boton = useRef<HTMLButtonElement>(null);
  const lista = useRef<HTMLDivElement>(null);
  const quitadas = opciones.filter((o) => fuera.includes(o.valor)).length;
  const marcadas = opciones.length - quitadas;
  useEffect(() => {
    if (!pos) return;
    const fueraDe = (e: Event) => { if (!lista.current?.contains(e.target as Node) && !boton.current?.contains(e.target as Node)) setPos(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPos(null); };
    window.addEventListener("pointerdown", fueraDe, true);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointerdown", fueraDe, true); window.removeEventListener("keydown", esc); };
  }, [pos]);
  const abrir = () => {
    if (pos) { setPos(null); return; }
    const c = boton.current!.getBoundingClientRect();
    setPos({ left: c.left, top: c.bottom + 2, minWidth: c.width });
  };
  return (
    <>
      <button ref={boton} type="button" title={titulo} aria-haspopup="listbox" aria-expanded={!!pos} onClick={abrir}
              className={`sb-input flex h-[18px] w-full items-center justify-between gap-1 px-1 text-left text-[10.5px] ${quitadas ? "font-semibold" : "font-normal"}`}>
        <span className="truncate">{!quitadas ? todas : marcadas === 1 ? opciones.find((o) => !fuera.includes(o.valor))?.texto : `${marcadas} de ${opciones.length}`}</span>
        <ChevronDown size={10} className="shrink-0" />
      </button>
      {pos && createPortal(
        <div ref={lista} className="sb-scroll fixed z-[60] max-h-[260px] overflow-y-auto rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] py-1 text-[10.5px] text-[var(--sb-text)] shadow-xl" style={pos}>
          <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap border-b border-[var(--sb-border)] px-2 py-[3px] font-semibold hover:bg-[var(--sb-hover-ui)]">
            <input type="checkbox" className="sb-check" checked={!quitadas} onChange={() => onCambio(quitadas ? [] : opciones.map((o) => o.valor))} />{todas}
          </label>
          {opciones.map((o) => (
            <label key={o.valor} className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap px-2 py-[3px] hover:bg-[var(--sb-hover-ui)]">
              <input type="checkbox" className="sb-check" checked={!fuera.includes(o.valor)}
                     onChange={() => onCambio(fuera.includes(o.valor) ? fuera.filter((q) => q !== o.valor) : [...fuera, o.valor])} />{o.texto}
            </label>
          ))}
        </div>, document.body)}
    </>
  );
}

/** Pares de demanda y capacidad por combinación y extremo (método radial, como ETABS). */
function TablaPares({ r }: { r: DatosInteraccion }) {
  const patron = r.patron;
  const todos = useMemo(() => (patron?.pares ?? (r.pares ?? []).map((p) => ({ ...p, id: r.id, label: r.label, nivel: r.nivel }))), [r, patron]);
  // Se guarda lo que se quita: una combinación nueva de otra columna aparece marcada
  const [sinCombos, setSinCombos] = useState<string[]>([]);
  const [sinExtremos, setSinExtremos] = useState<string[]>([]);
  const [sinPisos, setSinPisos] = useState<string[]>([]);
  const [sinCols, setSinCols] = useState<string[]>([]);
  const combos = [...new Set(todos.map((p) => p.combinacion))];
  const pisos = [...new Set(todos.map((p) => p.nivel))];
  const cols = [...new Set(todos.map((p) => p.label))];
  const pares = todos.filter((p) => !sinCombos.includes(p.combinacion) && !sinExtremos.includes(p.extremo) && !sinPisos.includes(p.nivel) && !sinCols.includes(p.label));
  // Fila que gobierna: la del grupo (columna patrón) o la de esta columna
  const gob = patron?.gobernante.par;
  const esGob = (p: (typeof todos)[number]) => gob
    ? p.id === gob.id && p.extremo === gob.extremo && p.combinacion === gob.combinacion
    : p.extremo === r.extremo && Math.abs(p.dc - r.estado.dc_flexion) < 1e-4;
  return (
    <div className="flex h-full flex-col">
      {patron && (
        <div className="shrink-0 border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[3px] text-[10px] text-[var(--sb-text-dim)]">
          Columna patrón: {textoGrupo(r)}, sin envolvente (cada combinación con su signo)
        </div>
      )}
      <div className="sb-scroll min-h-0 flex-1 overflow-auto">
        <BloqueTablas>
        <table className={`${TABLA} text-[10.5px]`}>
          <thead className="sticky top-0 bg-[var(--sb-bg)]">
            <tr>{patron && <><Th izq>Piso</Th><Th izq>Columna</Th></>}<Th izq>Combinación</Th><Th>Extremo</Th><Th>Pu</Th><Th>Mux</Th><Th>Muy</Th><Th>ϕPn</Th><Th>ϕMnx</Th><Th>ϕMny</Th><Th>D/C</Th><Th>Estado</Th></tr>
            <tr className="border-b border-[var(--sb-border)]">
              {patron && <>
                <th className="px-1 py-[2px] font-normal">
                  <FiltroCasillas titulo="Filtrar por piso" todas="Todos" opciones={pisos.map((c) => ({ valor: c, texto: c }))} fuera={sinPisos} onCambio={setSinPisos} />
                </th>
                <th className="px-1 py-[2px] font-normal">
                  <FiltroCasillas titulo="Filtrar por columna" todas="Todas" opciones={cols.map((c) => ({ valor: c, texto: c }))} fuera={sinCols} onCambio={setSinCols} />
                </th>
              </>}
              <th className="px-1 py-[2px] font-normal">
                <FiltroCasillas titulo="Filtrar por combinación" todas="Todas" opciones={combos.map((c) => ({ valor: c, texto: c }))} fuera={sinCombos} onCambio={setSinCombos} />
              </th>
              <th className="px-1 py-[2px] font-normal">
                <FiltroCasillas titulo="Filtrar por extremo" todas="Todos" opciones={[{ valor: "inf", texto: "Bottom" }, { valor: "sup", texto: "Top" }]} fuera={sinExtremos} onCambio={setSinExtremos} />
              </th>
              <th colSpan={8} className="px-1.5 text-right font-normal text-[var(--sb-text-dim)]">{pares.length} de {todos.length}</th>
            </tr>
          </thead>
          <tbody>
            {pares.map((p) => (
              <tr key={`${p.id}-${p.extremo}-${p.combinacion}`} className={esGob(p) ? "bg-[var(--sb-hover-ui)]" : ""}>
                {patron && <><Td izq fuerte={p.id === r.id}>{p.nivel}</Td><Td izq>{p.label}</Td></>}
                <Td izq>{p.combinacion}</Td><Td>{p.extremo === "inf" ? "Bottom" : "Top"}</Td>
                <Td>{fmt2(p.Pu)}</Td><Td>{fmt2(p.Mux)}</Td><Td>{fmt2(p.Muy)}</Td><Td>{fmt2(p.phiPn)}</Td><Td>{fmt2(p.phiMnx)}</Td><Td>{fmt2(p.phiMny)}</Td>
                <Td mal={!p.cumple} fuerte>{p.dc.toFixed(3)}</Td><Td mal={!p.cumple}>{p.cumple ? "Cumple" : "No cumple"}</Td>
              </tr>
            ))}
            {!todos.length && <tr><Td izq>Sin pares: rediseñe la columna.</Td></tr>}
            {todos.length > 0 && !pares.length && <tr><td colSpan={patron ? 12 : 10} className="px-1.5 py-1 text-[var(--sb-text-dim)]">Ningún par con este filtro.</td></tr>}
          </tbody>
        </table>
        </BloqueTablas>
      </div>
    </div>
  );
}

function CalculandoSuperficie() {
  return <Cargando texto="Generando la superficie de interacción…" />;
}

/** P-MX-MY: superficie 3D a la izquierda y contorno de una combinación a la derecha, elegido debajo del contorno. */
export function InteraccionColumna({ r }: { r: DatosInteraccion }) {
  const d = useMemo(() => {
    const p = r.patron;
    if (p?.contornos.length) {
      // Columna patrón: el contorno a la Pu del par que gobierna en cada piso y columna del grupo
      const gob = p.contornos.reduce((a, b) => (b.dc > a.dc ? b : a));
      return { contornos: p.contornos, gob: gob.etiqueta, puntos: p.pares.map((q) => ({ P: q.Pu, Mx: q.Mux, My: q.Muy, dc: q.dc })) };
    }
    const g = r.demandas.gobernante;
    // Un contorno por combinación, cada uno a su Pu; los resultados antiguos solo traen el de la gobernante
    const contornos = r.contornos?.length ? r.contornos : [{ etiqueta: g.etiqueta, P: r.contorno.P, Mx: g.Mx, My: g.My, dc: g.dc, puntos: r.contorno.puntos }];
    return { contornos, gob: g.etiqueta, puntos: r.demandas.biaxial };
  }, [r]);
  if (r.completo === false) return <CalculandoSuperficie />;
  return <InteraccionBiaxial superficie={r.superficie} puntos={d.puntos} contornos={d.contornos} gobernante={d.gob}
                             etX="Mx = M2 (tonf·m)" etY="My = M3 (tonf·m)" nombreX="Mx" nombreY="My" />;
}

// ---------------------------------------------------------------------------
// Tablas y elevación
// ---------------------------------------------------------------------------
/** Tablas de los diseñadores: a todo el ancho de su bloque, con sus columnas repartidas y centradas. */
export const TABLA = "w-full border-collapse tabular-nums";
/** El bloque de tablas llena el panel con un margen corto a cada lado (en uno muy ancho, no se estira más). */
export const BloqueTablas = ({ children }: { children: ReactNode }) => <div className="mx-auto w-full max-w-[1100px] px-3">{children}</div>;
/** Línea de datos bajo un título. */
export const Nota = ({ children, className = "mb-1" }: { children: ReactNode; className?: string }) => <div className={`text-[var(--sb-text-dim)] ${className}`}>{children}</div>;
/** Primera columna de `primera` % y las demás iguales: dos tablas seguidas comparten sus bordes. */
export const Columnas = ({ n, primera = 20 }: { n: number; primera?: number }) => (
  <colgroup><col style={{ width: `${primera}%` }} />{Array.from({ length: n }, (_, i) => <col key={i} style={{ width: `${(100 - primera) / n}%` }} />)}</colgroup>
);
/** El texto (`izq`) a la izquierda y lo demás centrado bajo su título. */
export const Th = ({ children, izq = false }: { children?: ReactNode; izq?: boolean }) =>
  <th className={`border-b border-[var(--sb-border-strong)] px-1.5 py-[3px] font-normal text-[var(--sb-text-dim)] ${izq ? "text-left" : "text-center"}`}>{children}</th>;
export const Td = ({ children, izq = false, fuerte = false, mal = false }: { children?: ReactNode; izq?: boolean; fuerte?: boolean; mal?: boolean }) =>
  <td className={`border-b border-[var(--sb-border)] px-1.5 py-[3px] ${izq ? "text-left" : "text-center"} ${fuerte ? "font-semibold" : ""} ${mal ? "text-[var(--sb-fail)]" : ""}`}>{children}</td>;

/** Botones de una sola elección, como las vistas de la sección. */
export function Eleccion<T extends string>({ valor, opciones, onCambio }: { valor: T; opciones: [T, string][]; onCambio: (v: T) => void }) {
  return (
    <div className="flex gap-[2px]">
      {opciones.map(([v, t]) => (
        <button key={v} type="button" aria-pressed={valor === v} onClick={() => onCambio(v)}
                className={`h-[19px] rounded-[2px] px-2.5 text-[10.5px] ${valor === v ? "bg-[var(--sb-brand)] font-semibold text-white" : "border border-[var(--sb-border)] text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>{t}</button>
      ))}
    </div>
  );
}

/** Consulta de las fuerzas de la columna: sus combinaciones o los casos de ETABS, de un extremo a la vez. */
function VentanaFuerzas({ r, onCerrar }: { r: ResultadoColumna; onCerrar: () => void }) {
  const [ver, setVer] = useState<"combinaciones" | "casos">("combinaciones");
  const [extremo, setExtremo] = useState<"inf" | "sup">(r.extremo === "sup" ? "sup" : "inf");
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onCerrar(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onCerrar]);
  // Un resultado antiguo solo trae las combinaciones del extremo que controla
  const f = r.fuerzas?.[extremo] ?? (extremo === r.extremo ? { casos: [], combinaciones: r.combinaciones } : { casos: [], combinaciones: [] });
  // El sismo con su dirección («CS» es el de cada una); la de gravedad, igual en las dos, una sola vez
  const combos = f.combinaciones.map((k) => ({ ...k, nombre: k.nombre.replace(/\s*([+-])\s*/g, "$1").replace(/CS\b/, `S${k.direccion}`) }));
  const filas = ver === "casos" ? f.casos.map((k) => ({ ...k, nombre: k.caso })) : combos.filter((k, i) => combos.findIndex((q) => q.nombre === k.nombre) === i);
  return (
    <VentanaFlotante x={0} y={0} ancho={520} centrada>
      <div className="mb-2 flex items-center justify-between border-b border-[var(--sb-border)] pb-1.5">
        <span className="font-semibold text-[var(--sb-brand)]">Fuerzas · {r.label} ({r.nivel})</span>
        <button type="button" aria-label="Cerrar" className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" onClick={onCerrar}>✕</button>
      </div>
      <div className="mb-2 flex items-center justify-between">
        <Eleccion valor={ver} opciones={[["combinaciones", "Combinaciones"], ["casos", "Casos"]]} onCambio={setVer} />
        <Eleccion valor={extremo} opciones={[["inf", "Bottom"], ["sup", "Top"]]} onCambio={setExtremo} />
      </div>
      {/* Alto fijo: al filtrar, la ventana no cambia de tamaño */}
      <div className="min-h-[226px] text-[10.5px]">
        <table className={TABLA}>
          <Columnas n={5} primera={27} />
          <thead><tr><Th izq>{ver === "casos" ? "Caso" : "Combinación"}</Th><Th>{ver === "casos" ? "P" : "Pu"}</Th><Th>M33</Th><Th>M22</Th><Th>V2</Th><Th>V3</Th></tr></thead>
          <tbody>
            {filas.map((k) => (
              <tr key={k.nombre}><Td izq>{k.nombre}</Td><Td>{fmt2(k.P)}</Td><Td>{fmt2(k.My)}</Td><Td>{fmt2(k.Mx)}</Td><Td>{fmt2(k.Vx)}</Td><Td>{fmt2(k.Vy)}</Td></tr>
            ))}
            {!filas.length && <tr><td colSpan={6} className="px-1.5 py-2 text-[var(--sb-text-dim)]">Sin datos en este extremo: rediseñe la columna.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="text-[10px] text-[var(--sb-text-dim)]">tonf, tonf·m · P &gt; 0 en compresión</div>
    </VentanaFlotante>
  );
}

/** Cómo sale el cortante de diseño según el sistema de la dirección. */
export const textoCapacidad = (sistema: string, mprPorFy = false): string => (sistema === "SPE" || sistema === "Dual tipo II"
  ? `pórticos (E.060 21.6.5: Vu = 2·Mpr / hn, Mpr ${mprPorFy ? "con 1.25·fy" : "= 1.25·Mn"})` : "muros / dual I (E.060 21.4.3: Vu = mín(2·Mn / hn, Vu 2.5S))");

/** Vc y Vs de cada rectángulo que resiste el cortante en una dirección. */
export const TablaAportes = ({ aportes }: { aportes: AporteCortante[] }) => (
  <table className={`${TABLA} mt-2`}>
    <Columnas n={7} />
    <thead><tr><Th izq>Rectángulo</Th><Th>bw (cm)</Th><Th>d (cm)</Th><Th>Vc (tonf)</Th><Th>Av (cm²)</Th><Th>Vs (tonf)</Th><Th>Vs máx</Th><Th>ϕ</Th></tr></thead>
    <tbody>{aportes.map((a) => (
      <tr key={a.rol}><Td izq>{a.rol}</Td><Td>{a.bw.toFixed(1)}</Td><Td>{a.d.toFixed(1)}</Td><Td>{fmt2(a.Vc)}</Td><Td>{a.Av.toFixed(2)}</Td><Td>{fmt2(a.Vs)}</Td><Td>{fmt2(a.Vs_max)}</Td><Td>{a.phi}</Td></tr>
    ))}</tbody>
  </table>
);

function TablaCortante({ r }: { r: ResultadoColumna }) {
  return (
    <div className="sb-scroll h-full overflow-auto p-2 text-[10.5px]">
      <BloqueTablas>
      {r.patron && <CortanteEnvolvente r={r} detalle />}
      {r.patron && <div className="mb-1 mt-3 font-semibold">Detalle de esta columna ({r.label} · {r.nivel})</div>}
      {(["X", "Y"] as const).map((d) => {
        const c = r.cortante[d];
        return (
          <div key={d} className="mb-5">
            <div className="mb-1 font-semibold">Dirección {direccionCorte(d, r.ejes_cruzados)} · {textoCapacidad(c.sistema, (r.entrada as { params?: { mpr_por_fy?: boolean } } | undefined)?.params?.mpr_por_fy)}</div>
            <Nota>
              Vud = {fmt2(c.Vud)} tonf · ϕVn = {fmt2(c.phiVn)} tonf · D/C máx = <span className={c.dc > 1 ? "text-[var(--sb-fail)]" : ""}>{fmt2(c.dc)}</span> · s = {c.s.toFixed(1)} cm · Pu asociado = {fmt2(c.Pu)} tonf
            </Nota>
            <table className={TABLA}>
              <Columnas n={8} />
              <thead><tr><Th izq>Combinación</Th><Th>Pu</Th><Th>{c.capacidad ? "Mpr" : "Mn"}</Th><Th>Vn = 2M/hn</Th><Th>Vu</Th><Th>Vu (2.5S)</Th><Th>Vud</Th><Th>ϕVn</Th><Th>D/C</Th></tr></thead>
              <tbody>{c.filas.map((f) => (
                <tr key={f.combinacion}><Td izq>{f.combinacion}</Td><Td>{fmt2(f.Pu)}</Td><Td>{fmt2(f.Mn)}</Td><Td>{fmt2(f.Vn)}</Td><Td>{fmt2(f.Vu)}</Td><Td>{fmt2(f.V25)}</Td><Td fuerte={Math.abs(f.Vud - c.Vud) < 1e-6}>{fmt2(f.Vud)}</Td><Td>{f.phiVn === undefined ? "—" : fmt2(f.phiVn)}</Td><Td mal={(f.dc ?? 0) > 1} fuerte={f.dc !== undefined && Math.abs(f.dc - c.dc) < 1e-6}>{f.dc === undefined ? "—" : f.dc.toFixed(3)}</Td></tr>
              ))}</tbody>
            </table>
            <TablaAportes aportes={c.aportes} />
          </div>
        );
      })}
      </BloqueTablas>
    </div>
  );
}

/** Términos de Lo, So o S con su valor; el límite fijo de la norma va solo con su valor. */
const terminosNorma = (t: Record<string, number>) =>
  Object.entries(t).map(([k, v]) => (/E\.060/.test(k) ? `${+v.toFixed(1)}` : `${k} = ${+v.toFixed(1)}`)).join("; ");

/** Zona de la elevación donde se ve cada alerta. */
const zonaAlerta = (nombre: string | null): "conf" | "centro" | "nudo" | null =>
  !nombre ? null : /^(Ash|So |Longitud|Separación de estribos)/.test(nombre) ? "conf" : /^(Cortante|S colocado|Empalme)/.test(nombre) ? "centro" : nombre.startsWith("Nudo") ? "nudo" : null;

/** Edición de los estribos desde la elevación: primero, confinamiento y resto, como en las vigas. */
function EditorEstribos({ r, onCerrar }: { r: ResultadoColumna; onCerrar: () => void }) {
  const cs = useColumnStore();
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const c = r.confinamiento;
  const [f, setF] = useState({ p1: c.tramos[0]?.[1] ?? 5, n: c.tramos[1]?.[0] ?? 0, So: c.So, resto: c.resto });
  const m = (cm: number) => formatoCota(cm / 100);
  const texto = `1@${m(f.p1)},${f.n}@${m(f.So)},rto@${m(f.resto)} c/ext.`;
  const campo = (k: "p1" | "So" | "resto") => (
    <input type="number" min={2} max={60} step={0.5} className="sb-input w-[44px] px-1 text-center tabular-nums" value={f[k]}
           onChange={(e) => { const v = parseFloat(e.target.value); if (v > 0) setF({ ...f, [k]: v }); }} />
  );
  const aplicar = (e?: typeof f) => {
    cs.editarEstribos(e).then(onCerrar).catch((err: unknown) => setMensaje(err instanceof Error ? err.message : String(err)));
  };
  return (
    <div className="absolute left-2 top-2 z-30 rounded-[4px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] p-2 text-[10.5px] shadow-xl">
      <div className="mb-1.5 font-semibold">Estribos · {r.label} ({r.nivel})</div>
      <div className="mb-1.5 flex items-center gap-1">
        <span className="text-[var(--sb-text-dim)]">1º a</span>{campo("p1")}<span className="mr-1 text-[var(--sb-text-dim)]">cm</span>
        <input type="number" min={0} max={60} step={1} className="sb-input w-[36px] px-1 text-center tabular-nums" value={f.n}
               onChange={(e) => setF({ ...f, n: Math.max(0, parseInt(e.target.value, 10) || 0) })} />
        <span className="text-[var(--sb-text-dim)]">@</span>{campo("So")}<span className="mr-1 text-[var(--sb-text-dim)]">cm</span>
        <span className="text-[var(--sb-text-dim)]">Rto. @</span>{campo("resto")}<span className="text-[var(--sb-text-dim)]">cm</span>
      </div>
      <div className="mb-1.5 tabular-nums text-[var(--sb-estribo-txt)]">{texto}</div>
      <div className="flex items-center gap-1.5">
        {c.editado && <button type="button" className="sb-btn" disabled={cs.ocupado} onClick={() => aplicar()}>Volver a la propuesta</button>}
        <div className="flex-1" />
        <button type="button" className="sb-btn" onClick={onCerrar}>Cancelar</button>
        <button type="button" className="sb-btn sb-btn-primary" disabled={cs.ocupado} onClick={() => aplicar(f)}>Aplicar</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Columna patrón: pisos típicos, origen de las fuerzas y cortante de la envolvente
// ---------------------------------------------------------------------------
type FilaOrigen = { nivel: string; label: string; extremo: "inf" | "sup"; combinacion: string };
const textoOrigen = (e: FilaOrigen) => `${e.nivel} · ${e.label} · ${e.extremo === "inf" ? "Bottom" : "Top"} · ${e.combinacion}`;

/** Cortante V2 y V3 de la columna patrón: la envolvente (Vud máximo) de todo el grupo, con su piso y columna. */
function CortanteEnvolvente({ r, detalle = false }: { r: ResultadoColumna; detalle?: boolean }) {
  const p = r.patron;
  if (!p) return null;
  return (
    <Plegable clave="cortante" titulo={`Cortante de diseño · envolvente de ${textoGrupo(r)}`}>
      <table className={TABLA}>
        <thead><tr><Th izq>Dirección</Th><Th>Vud máx</Th><Th>ϕVn</Th><Th>D/C</Th><Th izq>Sale de</Th></tr></thead>
        <tbody>{(["X", "Y"] as const).map((d) => {
          const e = p.cortante[d].envolvente;
          return e && (
            <tr key={d}><Td izq>{sismoDe(d, r.ejes_cruzados)} ({d === "X" ? "V2" : "V3"})</Td><Td fuerte>{fmt2(e.Vud)}</Td><Td>{fmt2(e.phiVn)}</Td>
              <Td mal={e.dc > 1}>{fmt2(e.dc)}</Td><Td izq>{textoOrigen(e)}</Td></tr>
          );
        })}</tbody>
      </table>
      {(["X", "Y"] as const).map((d) => {
        const { envolvente: e, gobernante: g } = p.cortante[d];
        // Con otra Pu cambia Vc: el mayor D/C puede salir de un Vud menor
        return e && g && g.dc > e.dc + 1e-4 && (
          <Nota key={d} className="mt-0.5 text-[10px]">
            {sismoDe(d, r.ejes_cruzados)}: el mayor D/C ({fmt2(g.dc)}) es de {textoOrigen(g)}, con Vud = {fmt2(g.Vud)} tonf y ϕVn = {fmt2(g.phiVn)} tonf.
          </Nota>
        );
      })}
      {detalle && (["X", "Y"] as const).map((d) => (
        <table key={d} className={`${TABLA} mt-2`}>
          <thead><tr><Th izq>{sismoDe(d, r.ejes_cruzados)} · Piso</Th><Th izq>Columna</Th><Th>Extremo</Th><Th izq>Combinación</Th><Th>hn (m)</Th><Th>Pu</Th><Th>Vud</Th><Th>ϕVn</Th><Th>D/C</Th></tr></thead>
          <tbody>{p.cortante[d].filas.map((f) => {
            const env = p.cortante[d].envolvente;
            const es = env && f.id === env.id && f.extremo === env.extremo;
            return (
              <tr key={`${f.id}-${f.extremo}`} className={es ? "bg-[var(--sb-hover-ui)]" : ""}>
                <Td izq fuerte={f.id === r.id}>{f.nivel}</Td><Td izq>{f.label}</Td><Td>{f.extremo === "inf" ? "Bottom" : "Top"}</Td><Td izq>{f.combinacion}</Td>
                <Td>{f.hn.toFixed(2)}</Td><Td>{fmt2(f.Pu)}</Td><Td fuerte={!!es}>{fmt2(f.Vud)}</Td><Td>{fmt2(f.phiVn)}</Td><Td mal={f.dc > 1}>{fmt2(f.dc)}</Td>
              </tr>
            );
          })}</tbody>
        </table>
      ))}
    </Plegable>
  );
}

/** De qué piso y columna sale cada fuerza de la columna patrón: D/C de cada una con su combinación que gobierna. */
function OrigenFuerzas({ r }: { r: ResultadoColumna }) {
  const p = r.patron;
  const abrir = useBeamStore((s) => s.abrirColumna);
  if (!p) return null;
  const gob = p.gobernante;
  return (
    <Plegable clave="origen" titulo={`Origen de las fuerzas · ${textoGrupo(r)}`}>
      <table className={TABLA}>
        <thead><tr><Th izq>Piso</Th><Th izq>Columna</Th><Th>D/C flexión</Th><Th izq>Gobierna</Th><Th>D/C corte</Th></tr></thead>
        <tbody>{p.miembros.map((m) => (
          <tr key={m.id} className={`cursor-pointer hover:bg-[var(--sb-hover-ui)] ${gob.flexion?.id === m.id ? "bg-[var(--sb-hover-ui)]" : ""}`}
              title={`Abrir ${m.label} (${m.nivel})${m.ejes_cruzados ? " · sección girada: sus Mx y My se dibujan intercambiados" : ""}${m.exacto ? "" : " · no se halló el giro de su armado: se dibuja en sus propios ejes"}`}
              onClick={() => { if (!m.activa) void abrir(m.id); }}>
            <Td izq fuerte={m.activa}>{m.nivel}{m.activa ? " (patrón)" : ""}</Td>
            <Td izq>{m.label}{m.ejes_cruzados ? " ↻" : ""}{m.exacto ? "" : " ≈"}</Td>
            <Td mal={m.dc_flexion > 1} fuerte={gob.flexion?.id === m.id}>{fmt2(m.dc_flexion)}</Td>
            <Td izq>{m.gobernante ? `${m.gobernante.combinacion} · ${m.gobernante.extremo === "inf" ? "Bottom" : "Top"}` : "—"}</Td>
            <Td mal={m.dc_corte > 1} fuerte={gob.corte?.id === m.id}>{fmt2(m.dc_corte)}</Td>
          </tr>
        ))}</tbody>
      </table>
      {Object.keys(p.errores).length > 0 && (
        <div className="mt-1 text-[10px] text-[var(--sb-fail)]">Sin verificar: {Object.entries(p.errores).map(([k, v]) => `${k} (${v})`).join("; ")}</div>
      )}
    </Plegable>
  );
}

/** Mismo armado longitudinal y transversal que la columna activa, según su último diseño. */
const igualArmado = (q: ResumenColumna | undefined, r: ResultadoColumna) =>
  !!q && q.texto_acero === r.seccion.texto_acero && q.estribos === r.estado.estribos;

/**
 * Elevación de la columna en todos los pisos con una casilla por piso: los marcados comparten el armado de la columna
 * activa, que pasa a ser su columna patrón. Solo se pueden marcar pisos con la misma sección y el mismo f'c.
 */
function PisosTipicos({ r }: { r: ResultadoColumna }) {
  const pisos = useMemo(() => r.pisos ?? [], [r]);
  const resumen = useColumnStore((s) => s.resumen);
  const ocupado = useColumnStore((s) => s.ocupado);
  const marcar = useColumnStore((s) => s.marcarPisosTipicos);
  const abrir = useBeamStore((s) => s.abrirColumna);
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const actuales = useMemo(() => pisos.filter((q) => q.mismo_grupo && q.elegible).map((q) => q.nivel), [pisos]);
  // Igual armado sin estar en el grupo: solo una pista (texto de la fila y botón «Igual armado»), nunca marcado
  const iguales = useMemo(() => new Set(pisos.filter((q) => q.elegible && !q.activo && !q.mismo_grupo && q.id && igualArmado(resumen[q.id], r)).map((q) => q.nivel)), [pisos, resumen, r]);
  // Sin «Aplicar», lo marcado es lo que ya comparte el armado: cada clic lo cambia en el diseño
  const [marcados, setMarcados] = useState<Set<string>>(() => new Set(actuales));
  useEffect(() => setMarcados(new Set(actuales)), [actuales]);
  const conf = useMemo(() => {
    const m = new Map<string, { Lo: number; So: number; resto: number; zuncho: boolean }>();
    (r.patron?.miembros ?? []).filter((q) => q.label === r.label).forEach((q) => m.set(q.nivel, q));
    m.set(r.nivel, r.confinamiento);
    return m;
  }, [r]);
  if (pisos.length < 2) return null;
  const geo = geometriaPisos(pisos, 60, 40);
  const ANCHO_SVG = ANCHO_IZQ_PISOS + ANCHO_DER_PISOS;
  const [bx0, , bx1] = r.seccion.caja;
  const barras = [...new Set(r.seccion.barras.map((b) => Math.round(b.x * 10) / 10))].map((x) => (x - bx0) / Math.max(1, bx1 - bx0));
  const arriba = [...pisos].reverse();
  // Cada marca se aplica al hacer clic (sin «Aplicar»): el patrón se verifica con las fuerzas de los pisos marcados
  const fijar = (n: Set<string>) => {
    setMarcados(n);
    marcar([...n]).then((t) => { if (t) setMensaje(t); }).catch((e: unknown) => {
      setMarcados(new Set(actuales));   // no se aplicó: vuelve a lo que comparte el armado
      setMensaje(e instanceof Error ? e.message : String(e));
    });
  };
  const alternar = (q: PisoColumna) => {
    const n = new Set(marcados);
    if (n.has(q.nivel)) n.delete(q.nivel); else n.add(q.nivel);
    fijar(n);
  };
  const elegir = (f: (q: PisoColumna) => boolean) => fijar(new Set(pisos.filter((q) => q.activo || (q.elegible && f(q))).map((q) => q.nivel)));
  const dc = (q: PisoColumna): number | undefined => {
    const m = r.patron?.miembros.find((x) => x.id === q.id);
    if (m) return Math.max(m.dc_flexion, m.dc_corte);
    return q.id ? resumen[q.id]?.dc_max : undefined;
  };
  return (
    <div>
      <div className="mb-1 flex items-center gap-1 whitespace-nowrap [&_.sb-btn]:px-1.5">
        <span className="mr-1 font-semibold">Pisos típicos · {r.label}</span>
        <div className="flex-1" />
        <button type="button" className="sb-btn" disabled={ocupado} title="Marcar los pisos con el mismo armado (según su último diseño)" onClick={() => elegir((q) => q.mismo_grupo || iguales.has(q.nivel))}>Igual armado</button>
        <button type="button" className="sb-btn" disabled={ocupado} title="Marcar todos los pisos con la misma sección y f'c" onClick={() => elegir(() => true)}>Todos</button>
        <button type="button" className="sb-btn" disabled={ocupado} title="Solo este piso: armado propio" onClick={() => elegir(() => false)}>Solo este</button>
      </div>
      <div className="relative" style={{ height: geo.alto }}>
        <svg width={ANCHO_SVG} height={geo.alto} className="absolute left-0 top-0">
          <AlzadoPisos pisos={pisos} geo={geo} p={PALETA_PANTALLA} fs={FS - 1} cx={ANCHO_IZQ_PISOS} marcados={marcados} iguales={iguales}
                       barras={barras} empalme={r.empalme?.Ls}
                       confinamiento={conf} activo={r.nivel} onPiso={(q) => { if (q.id && !q.activo) void abrir(q.id); }} />
        </svg>
        {arriba.map((q) => {
          const marcado = marcados.has(q.nivel);
          const v = dc(q);
          const armado = q.activo ? r.seccion.texto_acero : q.id ? resumen[q.id]?.texto_acero : undefined;
          return (
            <div key={q.nivel} className={`absolute flex h-[30px] flex-col justify-center rounded-[3px] px-1 leading-[13px] ${q.activo ? "bg-[var(--sb-hover-ui)]" : ""}`}
                 style={{ left: ANCHO_SVG + 2, right: 0, top: geo.centro(q) - 15 }} title={q.motivo || undefined}>
              <label className={`flex items-center gap-1.5 ${q.elegible && !q.activo ? "cursor-pointer" : ""}`}>
                <input type="checkbox" className="sb-check" checked={marcado} disabled={!q.elegible || q.activo || ocupado} onChange={() => alternar(q)} />
                <span className={`shrink-0 whitespace-nowrap ${q.activo ? "font-semibold" : ""}`}>{q.nivel}</span>
                <span className="truncate text-[var(--sb-text-dim)]">{q.id ? `${q.seccion} · f'c ${q.fc}` : "sin columna"}</span>
                {v !== undefined && <span className={`ml-auto shrink-0 ${v > 1 ? "text-[var(--sb-fail)]" : "text-[var(--sb-text-dim)]"}`}>D/C {fmt2(v)}</span>}
              </label>
              <span className={`truncate pl-[19px] text-[10px] ${q.elegible ? "text-[var(--sb-text-dim)]" : "text-[var(--sb-label-orange)]"}`}>
                {!q.elegible ? q.motivo : q.activo ? `Patrón · ${armado}` : q.mismo_grupo ? `Mismo armado · ${r.seccion.texto_acero}`
                  : armado ? `${armado}${iguales.has(q.nivel) ? " · igual armado" : ""}` : "sin diseñar"}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** `onEstribos`: dónde se edita la separación si no es aquí (una sección no típica). */
export function ElevacionColumna({ r, onEstribos }: { r: ResultadoColumna; onEstribos?: () => void }) {
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const c = r.confinamiento;
  const alerta = useColumnStore((s) => s.alerta);
  const [editando, setEditando] = useState(false);
  const ctx = useContextoColumna(r);
  return (
    <div className="flex h-full w-full">
      <div ref={ref} className="relative h-full min-w-0 flex-1">
        {w > 0 && (
          <svg width={w} height={h}>
            <AlzadoEstribos r={r} w={w} h={h - 22} p={PALETA_PANTALLA} fs={FS - 1} ctx={ctx} resalte={zonaAlerta(alerta)} onEstribos={onEstribos ?? (() => setEditando(true))} />
            <text x={w / 2} y={h - 7} textAnchor="middle" fontSize={FS + 2} fontWeight={500} fill="var(--sb-text)">{rotuloEstribosColumna(r)}{c.editado ? " (editado)" : ""}</text>
          </svg>
        )}
        {editando && <EditorEstribos key={r.id} r={r} onCerrar={() => setEditando(false)} />}
      </div>
      <div className="sb-scroll w-[46%] overflow-auto border-l border-[var(--sb-border)] p-2 text-[10.5px]">
        <Plegable clave="confinamiento" titulo={`Confinamiento (${c.articulo})`}>
        <table className={`${TABLA} mb-2`}><tbody>
          <tr><Td izq>Lo = máx({terminosNorma(c.terminos_Lo)})</Td><Td fuerte>{c.Lo.toFixed(0)} cm</Td></tr>
          <tr><Td izq>So = mín({terminosNorma(c.terminos_So)}) · {c.articulo_So}</Td><Td fuerte>{c.So.toFixed(1)} cm</Td></tr>
          <tr><Td izq>S = mín({terminosNorma(c.terminos_S)}) · {c.articulo_S}</Td><Td fuerte>{c.S.toFixed(1)} cm</Td></tr>
          <tr><Td izq>Nudo</Td><Td>{c.s_nudo.toFixed(1)} cm</Td></tr>
        </tbody></table>
        {c.por_direccion?.X && c.por_direccion.Y && <SeparacionPorDireccion c={c} cruzados={r.ejes_cruzados} />}
        {r.empalme && <Nota className="mb-2">{r.empalme.T != null
          ? `Empalme ${r.empalme.diametro}: Ls = ${r.empalme.Ls.toFixed(0)} cm en la mitad central${r.empalme.confinado ? ", con estribos a So" : ""}.`
          : `Empalme mecánico ${r.empalme.diametro} en la mitad central.`}</Nota>}
        </Plegable>
        <Plegable clave="despiece" titulo="Despiece del refuerzo transversal">
        <table className={TABLA}>
          <thead><tr><Th izq>Marca</Th><Th izq>Ø</Th><Th>Por sección</Th><Th>Juegos</Th><Th>Largo (cm)</Th></tr></thead>
          <tbody>{r.despiece.map((f) => <tr key={f.marca}><Td izq>{f.marca}</Td><Td izq>{f.diametro}</Td><Td>{f.por_seccion}</Td><Td>{f.juegos}</Td><Td>{f.largo.toFixed(1)}</Td></tr>)}</tbody>
        </table>
        </Plegable>
        {(r.pisos?.length ?? 0) > 1 && <div className="mt-3 border-t border-[var(--sb-border)] pt-2"><PisosTipicos r={r} /></div>}
        {r.patron && <div className="mt-3 border-t border-[var(--sb-border)] pt-2"><OrigenFuerzas r={r} /></div>}
        {r.patron && <div className="mt-3 border-t border-[var(--sb-border)] pt-2"><CortanteEnvolvente r={r} /></div>}
      </div>
    </div>
  );
}

/** Dos sistemas (X e Y distintos): la separación de cada dirección con las reglas de su sistema y la final, la menor. */
function SeparacionPorDireccion({ c, cruzados }: { c: ResultadoColumna["confinamiento"]; cruzados?: boolean }) {
  const X = c.por_direccion!.X!, Y = c.por_direccion!.Y!;
  const fila = (t: string, k: "So" | "S" | "s_nudo", final: number) => (
    <tr><Td izq>{t}</Td><Td>{X[k].toFixed(1)}</Td><Td>{Y[k].toFixed(1)}</Td><Td fuerte>{final.toFixed(1)}</Td></tr>
  );
  return (
    <div className="mb-2">
      <Nota>
        Dos sistemas: cada dirección con el suyo y rige la menor separación (So de {nombreSistemaColumna(c.sistema_So)}, S de {nombreSistemaColumna(c.sistema_S)}).
      </Nota>
      <table className={TABLA}>
        <thead><tr><Th izq>cm</Th><Th>{sismoDe("X", cruzados)} · {nombreSistemaColumna(X.sistema)}</Th><Th>{sismoDe("Y", cruzados)} · {nombreSistemaColumna(Y.sistema)}</Th><Th>Final</Th></tr></thead>
        <tbody>{fila("So", "So", c.So)}{fila("S", "S", c.S)}{fila("Nudo", "s_nudo", c.s_nudo)}</tbody>
      </table>
    </div>
  );
}

/** Solución práctica y artículo de cada verificación de columnas. */
const SOLUCIONES: [RegExp, string, string][] = [
  [/^Flexocompresión/, "Agrega barras, usa un diámetro mayor o aumenta la sección.", "10.2 - 10.3"],
  [/^Cortante/, "Reduce la separación, agrega grapas o usa un estribo de mayor diámetro.", "21.4.3 / 21.6.5"],
  [/^Nudo/, "Agrega estribos o grapas en el nudo o reduce su separación.", "21.4.5.5 / 21.7.3"],
  [/^Ash/, "Agrega grapas o estribos, reduce So o usa un diámetro mayor.", "21.6.4.1"],
  [/^Pandeo/, "Aumenta la sección.", "10.12"],
  [/^Esbeltez/, "Aumenta la sección o reduce la altura libre.", "10.11.5"],
  [/^Cuantía/, "Ajusta el acero para quedar entre 1 % y 6 %.", "10.9.1"],
  [/^Separación libre/, "Usa menos barras o un diámetro menor.", "7.6"],
  [/^Soporte lateral/, "Agrega una grapa o un estribo.", "7.10.5"],
  [/^hx/, "Agrega una grapa o un estribo entre las ramas más alejadas.", "21.6.4.3"],
  [/^Estribo (mínimo|circular)/, "Usa un estribo de mayor diámetro.", "7.10.5.1 / 21.4.5.3"],
  [/^Sin estribos/, "Agrega estribos o grapas.", "7.10.5"],
  [/^Zuncho/, "Reduce el paso o usa un diámetro mayor.", "10.9.3"],
  [/^Empalme/, "Usa un diámetro menor o apaga el empalme.", "21.6.3.2"],
  [/^So colocado/, "Reduce la separación a So.", "21.4.5.3 / 21.6.4.2"],
  [/^S colocado/, "Reduce la separación del resto.", "21.4.5.4 / 21.6.4.5"],
  [/^Longitud confinada/, "Coloca más estribos a So.", "21.4.5 / 21.6.4"],
];

export function TablaVerificaciones({ r }: { r: ResultadoColumna }) {
  const alerta = useColumnStore((s) => s.alerta);
  const setAlerta = useColumnStore((s) => s.setAlerta);
  const alternar = useColumnStore((s) => s.alternarIgnorada);
  const ignoradas = useColumnStore((s) => s.ignoradas[r.id]);
  const hayFalla = r.verificaciones.some((v) => !v.cumple);
  return (
    <div className="sb-scroll h-full overflow-auto p-2 text-[10.5px]">
      <BloqueTablas>
      <Nota>
        Extremo que controla: <b className="text-[var(--sb-text)]">{r.extremo === "inf" ? "Bottom" : "Top"}</b> ·
        D/C Bottom {fmt2(Math.max(r.extremos.inf.dc_flexion, r.extremos.inf.dc_corte))} · Top {fmt2(Math.max(r.extremos.sup.dc_flexion, r.extremos.sup.dc_corte))} ·
        sistema {r.sistema.X === r.sistema.Y ? nombreSistemaColumna(r.sistema.X as SistemaColumna) : (r.ejes_cruzados ? ["Y", "X"] as const : ["X", "Y"] as const).map((d) => `${sismoDe(d, r.ejes_cruzados)} ${nombreSistemaColumna(r.sistema[d] as SistemaColumna)}`).join(", ")} · f'c = {r.fc} · fy = {r.fy} kgf/cm²
      </Nota>
      <table className={TABLA}>
        <colgroup>{(hayFalla ? [32, 21, 20, 20, 7] : [34, 22, 22, 22]).map((v, i) => <col key={i} style={{ width: `${v}%` }} />)}</colgroup>
        <thead><tr><Th izq>Verificación</Th><Th>E.060</Th><Th>Ratio</Th><Th>Estado</Th>{hayFalla && <Th />}</tr></thead>
        <tbody>{r.verificaciones.map((v) => {
          const ign = Boolean(ignoradas?.includes(v.nombre));
          const sol = SOLUCIONES.find(([p]) => p.test(v.nombre));
          const rojo = !v.cumple && !v.aviso && !ign;
          const color = ign ? "text-[var(--sb-text-dim)]" : v.aviso ? "text-[var(--sb-label-orange)]" : "text-[var(--sb-fail)]";
          return (
            <Fragment key={v.nombre}>
              <tr className={`${!v.cumple ? "cursor-pointer hover:bg-[var(--sb-hover-ui)]" : ""} ${ign ? "opacity-45" : ""} ${alerta === v.nombre ? "bg-[var(--sb-hover-ui)]" : ""}`}
                  title={!v.cumple ? "Señalar dónde ocurre" : undefined} onClick={() => { if (!v.cumple) setAlerta(v.nombre); }}>
                <Td izq>{v.nombre}</Td><Td>{sol?.[2] ?? "—"}</Td><Td mal={rojo}>{v.ratio === null ? "—" : v.ratio > 99 ? "> 99" : fmt2(v.ratio)}</Td>
                <Td mal={rojo} fuerte={rojo}>{v.cumple ? "Cumple" : ign ? "Ignorada" : v.aviso ? <span className={color}>Aviso</span> : "No cumple"}</Td>
                {hayFalla && <Td>{!v.cumple && (
                  <button type="button" aria-label={ign ? "Volver a considerar" : "Ignorar alerta"} title={ign ? "Volver a considerar esta alerta" : "Ignorar esta alerta: ya no cuenta como error"}
                          className="inline-flex align-middle text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" onClick={(e) => { e.stopPropagation(); alternar(r.id, v.nombre); }}>
                    {ign ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                )}</Td>}
              </tr>
              {!v.cumple && (v.detalle || sol) && (
                <tr className={ign ? "opacity-45" : ""}><td colSpan={5} className={`px-1.5 pb-1 text-[10px] ${color}`}>
                  {v.detalle ?? sol?.[1]}
                </td></tr>
              )}
            </Fragment>
          );
        })}</tbody>
      </table>
      <div className="mb-1 mt-3 font-semibold">Esbeltez (E.060 10.11 - 10.13)</div>
      <table className={TABLA}>
        <thead><tr><Th izq>Eje</Th><Th>k·lu/r</Th><Th>Límite</Th><Th>δ</Th><Th>Pu</Th><Th>ϕPc</Th><Th>Estado</Th></tr></thead>
        <tbody>{Object.entries(r.pandeo).map(([k, p]) => (
          <tr key={k}><Td izq>{k}</Td><Td>{p.klu_r.toFixed(1)}</Td><Td>{p.limite.toFixed(1)}</Td><Td>{p.delta.toFixed(3)}</Td><Td>{fmt2(p.Pu)}</Td><Td>{fmt2(p.phiPcr)}</Td>
            <Td mal={!p.cumple}>{p.despreciable ? "Despreciable" : p.cumple ? (r.magnificado === false ? "Sin magnificar" : "Magnificado") : "No cumple"}</Td></tr>
        ))}</tbody>
      </table>
      </BloqueTablas>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------
const PESTANAS: { id: PestanaColumna; titulo: string }[] = [
  { id: "pm", titulo: "P-M" }, { id: "mxmy", titulo: "P-M-M" },
  { id: "cortante", titulo: "Cortante" }, { id: "elevacion", titulo: "Elevación" }, { id: "verificaciones", titulo: "Verificaciones" },
];

export function ColumnaView() {
  const cs = useColumnStore();
  const [raiz, { w, h }] = useTamano<HTMLDivElement>();
  const r = cs.columnaActiva ? cs.disenos[cs.columnaActiva] : undefined;
  const err = cs.columnaActiva ? cs.errores[cs.columnaActiva] : undefined;
  // La superficie se genera solo al pedirla
  const pideSuperficie = cs.pestana === "mxmy" && r?.completo === false && !cs.pendiente[r.id];
  useEffect(() => { if (pideSuperficie) void cs.completar(); }, [pideSuperficie, r?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ventana angosta: sección arriba y pestañas abajo; ancha: sección a la izquierda
  const vertical = w > 0 && w < 760;
  // Divisor entre la sección y los resultados (común con placas): se arrastra, se pliega y se vuelve a abrir
  const div = useDivision("sb-columna-division", 0.38, raiz);
  const pm = useMemo(() => r && <PMColumna r={r} />, [r]);
  const [fuerzas, setFuerzas] = useState(false);
  const cerrarFuerzas = useCallback(() => setFuerzas(false), []);
  if (!r) {
    if (!err && (cs.ocupado || cs.columnaActiva)) return <div ref={raiz} className="h-full w-full"><Cargando texto="Diseñando la columna…" /></div>;
    return (
      <div ref={raiz} className="flex h-full flex-col items-center justify-center gap-2 text-[11px] text-[var(--sb-text-dim)]">
        <span>{err ? `No se pudo diseñar la columna: ${err}` : "Clic en una columna de la planta o la 3D, o dibuje una sección."}</span>
        <div className="flex gap-1.5">
          <button type="button" className="sb-btn sb-btn-primary" onClick={abrirSeccionColumnaNueva}>Dibujar una sección nueva</button>
          <button type="button" className="sb-btn" onClick={() => void abrirSeccionColumnaArchivo()}>Abrir sección…</button>
          <button type="button" className="sb-btn" onClick={() => void cargarSeccionesColumnaEjemplo()}>Secciones de ejemplo</button>
        </div>
      </div>
    );
  }
  return (
    <div ref={raiz} className={`flex h-full w-full ${vertical ? "flex-col" : ""}`}>
      {fuerzas && <VentanaFuerzas r={r} onCerrar={cerrarFuerzas} />}
      {!vertical && div.plegado === "izq" ? (
        <PestanaPlegada texto="Sección" lado="izq" onAbrir={div.abrir} />
      ) : (
        <div className={`flex shrink-0 border-[var(--sb-border)] ${vertical ? "w-full flex-row border-b" : "h-full flex-col"} ${!vertical && div.plegado === "der" ? "min-w-0 flex-1" : ""}`}
             style={vertical ? { height: Math.max(260, Math.min(440, h * 0.5)) } : div.plegado === "der" ? undefined : { width: `${div.division * 100}%` }}>
          <div className="min-h-0 min-w-0 flex-1"><SeccionEditor r={r} /></div>
        </div>
      )}
      {!vertical && <Divisor d={div} />}
      {!vertical && div.plegado === "der" ? (
        <PestanaPlegada texto="Resultados" lado="der" onAbrir={div.abrir} />
      ) : (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="sb-sin-barra flex h-[22px] shrink-0 items-end gap-[2px] overflow-x-auto whitespace-nowrap border-b border-[var(--sb-border)] bg-[var(--sb-panel)] pl-2 text-[10px]">
          {PESTANAS.map((p) => (
            <button key={p.id} type="button" onClick={() => cs.setPestana(p.id)}
                    className={`h-[19px] shrink-0 rounded-t-[3px] border border-b-0 px-2 ${cs.pestana === p.id ? "border-[var(--sb-border)] bg-[var(--sb-bg)]" : "border-transparent text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>
              {p.titulo}
            </button>
          ))}
          <button type="button" className="mb-[2px] ml-2 h-[16px] shrink-0 rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] px-2 leading-none hover:bg-[var(--sb-hover-ui)]" title="Casos y combinaciones de la columna" onClick={() => setFuerzas(true)}>Fuerzas</button>
          <div className="flex-1" />
          <button type="button" className={`mb-[3px] mr-2 font-semibold hover:underline ${estadoColumna(r).clase}`} title={r.falta_transversal?.length ? `Falta: ${r.falta_transversal.join(", ")}` : "Ver las verificaciones"} onClick={() => cs.setPestana("verificaciones")}>
            D/C {fmt2(r.estado.dc_max)}{r.completo === false ? " (2D)" : ""} · {estadoColumna(r).texto}
          </button>
          {r.patron && (() => {
            const g = r.patron.gobernante, max = Math.max(g.dc_flexion, g.dc_corte);
            const o = g.dc_flexion >= g.dc_corte ? g.flexion : g.corte;
            return (
              <button type="button" className={`mb-[3px] mr-2 hover:underline ${max > 1 ? "font-semibold text-[var(--sb-fail)]" : "text-[var(--sb-text-dim)]"}`}
                      title="Columna patrón: D/C máximo de todos los pisos y columnas de su grupo" onClick={() => cs.setPestana("elevacion")}>
                Grupo: D/C {fmt2(max)}{o ? ` en ${o.nivel} · ${o.label}` : ""}
              </button>
            );
          })()}
        </div>
        {cs.pendiente[r.id] && (
          <div className="shrink-0 border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[2px] text-[10px] text-[var(--sb-label-orange)]">
            Armado modificado: pulse «Calcular».
          </div>
        )}
        {r.completo === false && !cs.pendiente[r.id] && (
          <div className="shrink-0 border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[2px] text-[10px] text-[var(--sb-text-dim)]">
            D/C biaxial estimado: pulse «Calcular».
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {cs.ocupado && <Cargando texto="Calculando…" retraso={250} sobre />}
          {cs.pestana === "pm" && pm}
          {cs.pestana === "mxmy" && <InteraccionColumna r={r} />}
          {cs.pestana === "cortante" && <TablaCortante r={r} />}
          {cs.pestana === "elevacion" && <ElevacionColumna r={r} />}
          {cs.pestana === "verificaciones" && <TablaVerificaciones r={r} />}
        </div>
      </div>
      )}
    </div>
  );
}
