// Editor de una sección de columna dibujada: forma (conocida, por puntos o uniendo rectángulos) y acero (por caras, barra por
// barra o en línea). Un clic en el concreto abre sus medidas; en una cara, sus barras; en una barra, su diámetro.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FlipHorizontal2, Maximize, Minus, Plus, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { modoBackend } from "../../api/backend";
import { COLOR_SECCION } from "../../lib/coloresSeccion";
import { fmt2, formatoCota, seccionTxt } from "../../lib/geometria";
import {
  FORMAS, alEje, areaDe, areaSeccion, armazon, barraMontada, barrasDe, cajaSeccion, caraOpuesta, centroide, contornoForma, dbDe, dentroDe, diametroBarras, distancia,
  errorPieza, esCircular, esquinasPieza, hayForma, lineaBarras, nombrePieza, piezaRepetida, quitarBarras, textoAcero, transversalDe,
} from "../../lib/seccionColumna";
import { separacionesExternas, textoSeparacion } from "../../lib/separacionesSeccion";
import { useBeamStore } from "../../store/useBeamStore";
import { useColumnStore } from "../../store/useColumnStore";
import { useSeccionColumnaStore, type HerramientaColumna } from "../../store/useSeccionColumnaStore";
import type { FormaColumna, P2, PiezaColumna, SeccionColumna } from "../../types/seccionColumnaDTO";
import { teclaParaVista } from "../modals/VentanaModal";
import { EntradaNum } from "../ui/EntradaNum";
import { Flotante } from "../ui/Flotante";
import { BarraMenus, type ItemMenu } from "../ui/MenuDesplegable";
import { menuArchivoColumna } from "./menuArchivoColumna";
import { COTA_FILA, COTA_SEP, Cota, CotaAlineada } from "./cotasSeccion";
import { FondoCuadricula } from "./FondoCuadricula";
import { FS, HALO, useTamano } from "./graficosComunes";
import { DIAMETROS_COLUMNA, DIAMETROS_ESTRIBO, separaciones } from "./SeccionEditor";

const COLOR_EJE2 = "#16a34a", COLOR_EJE3 = "#2563eb", COLOR_DIBUJO = "#2563eb", COLOR_IMAN = "#ea8a1a";
const ZOOM_MIN = 0.5, ZOOM_MAX = 12;
/** Lienzo de una sección que aún no tiene forma (cm). */
const CAJA_VACIA: [number, number, number, number] = [0, 0, 100, 70];
const FORMAS_ICONO = Object.keys(FORMAS) as Exclude<FormaColumna, "libre">[];
type Herramienta = Exclude<HerramientaColumna, "seleccion">;
const NOMBRE_HERR: Record<Herramienta, string> = {
  puntos: "Por puntos", rectangulo: "Agregar rectángulo", vertices: "Mover vértices", barra: "Barra por barra", linea: "Línea de barras", estribo: "Estribo", grapa: "Grapa", rombo: "Rombo",
};
/** Las herramientas que eligen dos barras y la pieza que ponen. */
const PIEZA_DE: Partial<Record<HerramientaColumna, PiezaColumna["tipo"]>> = { estribo: "Estribo", grapa: "Grapa", rombo: "Rombo" };

const unicos = (v: number[]) => [...v].sort((p, q) => p - q).filter((x, i, l) => i === 0 || x - l[i - 1] > 0.5);
const recordar = (clave: string, inicial: boolean) => { try { const v = localStorage.getItem(clave); return v === null ? inicial : v === "1"; } catch { return inicial; } };
const guardar = (clave: string, v: boolean) => { try { localStorage.setItem(clave, v ? "1" : "0"); } catch { /* solo esta sesión */ } };

/** La forma con sus medidas de partida, en un botón. */
function IconoForma({ forma }: { forma: FormaColumna }) {
  if (forma === "circ") return <svg width={16} height={16}><circle cx={8} cy={8} r={6} fill="currentColor" fillOpacity={0.18} stroke="currentColor" strokeWidth={1.2} /></svg>;
  const c: P2[] = forma === "libre" ? [[0, 0], [70, 0], [70, 35], [35, 70], [0, 70]] : contornoForma(forma, FORMAS[forma].base);
  const w = Math.max(...c.map((p) => p[0])), h = Math.max(...c.map((p) => p[1])), k = 12 / Math.max(w, h);
  const pt = ([x, y]: P2) => [8 + (x - w / 2) * k, 8 - (y - h / 2) * k];
  return (
    <svg width={16} height={16}>
      <polygon points={c.map((p) => pt(p).join(",")).join(" ")} fill="currentColor" fillOpacity={0.18} stroke="currentColor" strokeWidth={1.2} strokeLinejoin="round" />
      {forma === "libre" && c.map((p, i) => <circle key={i} cx={pt(p)[0]} cy={pt(p)[1]} r={1.5} fill="currentColor" />)}
    </svg>
  );
}

const Titulo = ({ children, onCerrar }: { children: ReactNode; onCerrar?: () => void }) => (
  <div className="mb-1.5 flex items-center justify-between border-b border-[var(--sb-border)] pb-1">
    <span className="flex items-center gap-1 font-semibold text-[var(--sb-brand)]">{children}</span>
    {onCerrar && <button type="button" aria-label="Cerrar" className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" onClick={onCerrar}>✕</button>}
  </div>
);
const Diametro = ({ valor, opciones = DIAMETROS_COLUMNA, alCambiar, titulo }: { valor: string; opciones?: string[]; alCambiar: (d: string) => void; titulo?: string }) => (
  <select className="sb-input h-[19px] w-[62px] px-0.5" title={titulo} value={valor} onChange={(e) => alCambiar(e.target.value)}>
    {!valor && <option value="" disabled>varios</option>}
    {(opciones.includes(valor) || !valor ? opciones : [valor, ...opciones]).map((d) => <option key={d}>{d}</option>)}
  </select>
);
const Fila = ({ et, children }: { et: string; children: ReactNode }) => <div className="mb-1 flex items-center gap-1"><span className="flex-1 text-[var(--sb-text-dim)]">{et}</span>{children}</div>;
const CAMPO = "sb-input h-[19px] w-[54px] px-1 text-center tabular-nums";

/** Qué sigue con la herramienta activa y sus teclas. */
const Paso = ({ h, paso }: { h: Herramienta; paso: number }) => (
  <div className="text-[var(--sb-text-dim)]">{{
    puntos: paso === 0 ? "Clic en el primer vértice" : paso < 3 ? "Clic en el siguiente vértice" : "Clic en el primer vértice o Enter para cerrar",
    rectangulo: paso === 0 ? "Clic en una esquina" : "Clic en la esquina opuesta", vertices: "Arrastre un vértice; el punto medio de un lado agrega otro",
    barra: "Clic donde va cada barra", linea: paso === 0 ? "Clic en la primera barra" : "Clic en la última barra",
    estribo: paso === 0 ? "Elija dos barras en esquinas opuestas" : "Elija la segunda barra", grapa: paso === 0 ? "Elija dos barras enfrentadas" : "Elija la segunda barra",
    rombo: paso === 0 ? "Elija una barra de cara horizontal y otra de cara vertical" : "Elija la segunda barra",
  }[h]}</div>
);
const Ayuda = ({ h }: { h: Herramienta }) => (
  <div className="mt-1.5 text-[9.5px] leading-tight text-[var(--sb-text-dim)]">{{
    puntos: "Escriba la distancia (cm) y Enter · Shift: ángulo libre · Retroceso: quitar el último", rectangulo: "Se une a la sección · Esc: terminar",
    vertices: "Supr quita el elegido · Esc: terminar", barra: "Imán a las caras y a las otras barras · Esc: terminar", linea: "Imán a las caras y a las otras barras · Esc: terminar",
    estribo: "Suma en ϕVn, no en el diagrama · Esc: terminar", grapa: "Suma en ϕVn, no en el diagrama · Esc: terminar", rombo: "Suma en ϕVn, no en el diagrama · Esc: terminar",
  }[h]}</div>
);

/** Forma, medidas, materiales y acero de la sección. `fija`: la geometría y los materiales son los de ETABS. */
function VentanaSeccion({ s, paso, fija }: { s: SeccionColumna; paso: number; fija: boolean }) {
  const st = useSeccionColumnaStore(useShallow((q) => ({ setForma: q.setForma, setMedida: q.setMedida, setContorno: q.setContorno, girar: q.girar, reflejar: q.reflejar, setPropuesta: q.setPropuesta,
    setCubierta: q.setCubierta, setDatos: q.setDatos, setVentana: q.setVentana, setHerramienta: q.setHerramienta, herramienta: q.herramienta, renombrar: q.renombrar,
    fc: q.activa ? q.datos[q.activa].fc : 210, fy: q.activa ? q.datos[q.activa].fy : 4200 })));
  // Una medida que no se acepta vuelve a la anterior
  const [rechazos, setRechazos] = useState(0);
  const intento = (ok: boolean) => { if (!ok) setRechazos((n) => n + 1); };
  const def = s.forma === "libre" ? null : FORMAS[s.forma];
  const boton = (activo: boolean) => `flex h-[22px] flex-1 items-center justify-center rounded-[3px] border ${activo ? "border-[var(--sb-brand)] bg-[var(--sb-select-ui)] text-[var(--sb-brand)]" : "border-[var(--sb-border)] text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)] hover:text-[var(--sb-text)]"}`;
  return (
    <Flotante ancho={246} className="text-[10.5px]" onClick={(e) => e.stopPropagation()}>
      <Titulo onCerrar={() => st.setVentana(false)}>
        {fija ? s.nombre : <>Sección <input key={s.nombre} className="sb-input h-[18px] w-[130px] px-1 font-semibold" title="Nombre de la sección" defaultValue={s.nombre}
                       onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={(e) => { if (!e.target.value.trim()) e.target.value = s.nombre; else st.renombrar(e.target.value); }} /></>}
      </Titulo>
      {!fija && <div className="mb-1.5 flex gap-[3px]">
        {FORMAS_ICONO.map((f) => <button key={f} type="button" title={FORMAS[f].nombre} className={boton(s.forma === f && hayForma(s))} onClick={() => st.setForma(f)}><IconoForma forma={f} /></button>)}
        <button type="button" title="Por puntos" className={boton(s.forma === "libre" && (s.contorno.length > 0 || st.herramienta === "puntos"))} onClick={() => st.setHerramienta("puntos")}><IconoForma forma="libre" /></button>
      </div>}
      {(st.herramienta === "puntos" || st.herramienta === "vertices") && <div className="mb-1.5"><Paso h={st.herramienta} paso={paso} /><Ayuda h={st.herramienta} /></div>}
      {def && (
        <table className="mb-1 w-full">
          <thead><tr className="text-[var(--sb-text-dim)]"><th className="text-left font-normal">cm</th>{def.cab?.map((c) => <th key={c} className="w-[58px] font-normal">{c}</th>)}</tr></thead>
          <tbody>{def.filas.map((f) => (
            <tr key={f.et}><td className="text-[var(--sb-text-dim)]">{f.et}</td>
              {f.claves.map((k) => (
                <td key={k} className="py-[1.5px] text-center">
                  <EntradaNum key={rechazos} step={5} className={CAMPO} valor={s.medidas[k]} min={/^(bi|bd|hs|hi)$/.test(k) && s.forma !== "C" ? 0 : 10}
                              aria-label={`${f.et} ${k}`} alCambiar={(v) => intento(st.setMedida(k, v))} />
                </td>
              ))}
            </tr>
          ))}</tbody>
        </table>
      )}
      {!def && !fija && s.contorno.length > 0 && (
        <div className="sb-scroll mb-1 max-h-[150px] overflow-y-auto" data-sin-zoom>
          <table className="w-full">
            <thead className="sticky top-0 bg-[var(--sb-bg)]"><tr className="text-[var(--sb-text-dim)]"><th className="text-left font-normal">Vértice (cm)</th><th className="w-[58px] font-normal">x</th><th className="w-[58px] font-normal">y</th><th className="w-[16px]" /></tr></thead>
            <tbody>{s.contorno.map((p, i) => (
              <tr key={i}><td className="text-[var(--sb-text-dim)]">{i + 1}</td>
                {([0, 1] as const).map((e) => (
                  <td key={e} className="py-[1.5px] text-center"><EntradaNum key={rechazos} step={5} className={CAMPO} valor={p[e]} min={-500} aria-label={`Vértice ${i + 1} ${e ? "y" : "x"}`}
                    alCambiar={(v) => intento(st.setContorno(s.contorno.map((q, j) => (j === i ? (e ? [q[0], v] : [v, q[1]]) as P2 : q)), true))} /></td>
                ))}
                <td><button type="button" title="Quitar el vértice" className="px-0.5 text-[var(--sb-text-dim)] hover:text-[var(--sb-fail)] disabled:opacity-30" disabled={s.contorno.length < 4}
                            onClick={() => st.setContorno(s.contorno.filter((_, j) => j !== i), true)}>×</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {!fija && hayForma(s) && !esCircular(s) && (
        <div className="mb-1.5 flex gap-1">
          <button type="button" className="sb-btn flex h-[19px] flex-1 items-center justify-center gap-1" title="Girar 90°" onClick={st.girar}><RotateCcw size={10} />Girar</button>
          <button type="button" className="sb-btn flex h-[19px] flex-1 items-center justify-center gap-1" title="Reflejar izquierda y derecha" onClick={st.reflejar}><FlipHorizontal2 size={10} />Reflejar</button>
        </div>
      )}
      {hayForma(s) && <>
      <div className={`mb-1 ${fija ? "" : "border-t border-[var(--sb-border)] pt-1.5"}`}>
        <Fila et="f'c · fy (kgf/cm²)">
          {fija ? <span className="tabular-nums">{st.fc} · {st.fy}</span> : <>
          <EntradaNum step={10} className={CAMPO} valor={st.fc} min={140} aria-label="f'c" alCambiar={(v) => st.setDatos({ fc: v })} />
          <EntradaNum step={100} className={CAMPO} valor={st.fy} min={2800} aria-label="fy" alCambiar={(v) => st.setDatos({ fy: v })} />
          </>}
        </Fila>
        <Fila et="Recubrimiento (cm)"><EntradaNum step={0.5} className={CAMPO} valor={s.recubrimiento} min={1} aria-label="Recubrimiento" alCambiar={(v) => st.setCubierta({ recubrimiento: v })} /></Fila>
        <Fila et="Estribo"><Diametro valor={s.estribo} opciones={DIAMETROS_ESTRIBO} alCambiar={(d) => st.setCubierta({ estribo: d })} /></Fila>
      </div>
      <div className="border-t border-[var(--sb-border)] pt-1.5" title="Acero propuesto en todo el contorno; al cambiarlo se vuelve a repartir">
        {s.forma !== "circ" && <Fila et="Barras de esquina"><Diametro valor={s.propuesta.esquinas} alCambiar={(d) => st.setPropuesta({ esquinas: d })} /></Fila>}
        <Fila et={s.forma === "circ" ? "Barras" : "Barras de las caras"}><Diametro valor={s.propuesta.caras} alCambiar={(d) => st.setPropuesta({ caras: d })} /></Fila>
        <Fila et="Separación máxima (cm)"><EntradaNum step={1} className={CAMPO} valor={s.propuesta.s} min={6} aria-label="Separación máxima" alCambiar={(v) => st.setPropuesta({ s: v })} /></Fila>
      </div>
      </>}
    </Flotante>
  );
}

/** Cantidad y diámetro de las barras de las caras elegidas. */
function VentanaCara({ s, caras, conOpuesta, setConOpuesta }: { s: SeccionColumna; caras: number[]; conOpuesta: boolean; setConOpuesta: (v: boolean) => void }) {
  const st = useSeccionColumnaStore(useShallow((q) => ({ editar: q.editar, elegirCaras: q.elegirCaras })));
  const circ = esCircular(s), k = caras[0], ds = s.tramos[k] ?? [], d = ds[0] ?? s.propuesta.caras, t = circ ? null : armazon(s).tramos[k];
  const bs = barrasDe(s), cara = bs.filter((b) => b.origen.de === "tramo" && b.origen.k === k);
  const sep = circ ? (ds.length > 1 ? distancia([bs[0].x, bs[0].y], [bs[1].x, bs[1].y]) : 0) : t ? t.L / (cara.length + 1) : 0;
  const cambiar = (f: (v: string[]) => string[]) => st.editar((q) => ({ ...q, manual: true, tramos: q.tramos.map((v, i) => (caras.includes(i) ? f(v) : v)) }));
  const [nuevo, setNuevo] = useState(d);
  const dMostrado = !ds.length ? nuevo : ds.every((v) => v === ds[0]) ? ds[0] : "";
  return (
    <Flotante ancho={214} className="text-[10.5px]" onClick={(e) => e.stopPropagation()}>
      <Titulo onCerrar={() => st.elegirCaras([])}>{circ ? "Barras del contorno" : caras.length > 1 ? `Barras de ${caras.length} caras` : "Barras de la cara"}</Titulo>
      <div className="mb-1.5 flex items-center gap-1">
        <button type="button" title="Una barra menos" className="sb-btn flex h-[19px] w-[20px] items-center justify-center !px-0" onClick={() => cambiar((v) => (v.length > (circ ? 4 : 0) ? v.slice(0, -1) : v))}><Minus size={10} /></button>
        <span className="min-w-[22px] text-center font-semibold tabular-nums">{ds.length}</span>
        <button type="button" title="Una barra más" className="sb-btn flex h-[19px] w-[20px] items-center justify-center !px-0" onClick={() => cambiar((v) => [...v, v[v.length - 1] ?? nuevo])}><Plus size={10} /></button>
        <Diametro valor={dMostrado} alCambiar={(q) => { setNuevo(q); cambiar((v) => v.map(() => q)); }} />
        <span className="ml-auto tabular-nums text-[var(--sb-text-dim)]">@{sep.toFixed(1)} cm</span>
      </div>
      {!circ && (
        <label className="flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" className="sb-check" checked={conOpuesta} onChange={(e) => { setConOpuesta(e.target.checked); const o = caraOpuesta(s, k); st.elegirCaras(e.target.checked && o !== null ? [k, o] : [k]); }} />
          <span className="text-[var(--sb-text-dim)]">También la cara opuesta</span>
        </label>
      )}
    </Flotante>
  );
}

/** Ayuda y opciones de la herramienta activa. */
function VentanaHerramienta({ h, s, paso }: { h: Herramienta; s: SeccionColumna; paso: number }) {
  const st = useSeccionColumnaStore(useShallow((q) => ({ dBarra: q.dBarra, setDBarra: q.setDBarra, nLinea: q.nLinea, setNLinea: q.setNLinea, alinear: q.alinear })));
  return (
    <Flotante ancho={246} className="text-[10.5px]" onClick={(e) => e.stopPropagation()}>
      <div className="mb-1 font-semibold">{NOMBRE_HERR[h]}</div>
      <Paso h={h} paso={paso} />
      {(h === "barra" || h === "linea") && (
        <div className="mt-1.5 flex items-center gap-1.5">
          {h === "linea" && <EntradaNum step={1} className="sb-input h-[19px] w-[42px] px-1 text-center tabular-nums" title="Cantidad de barras" valor={st.nLinea} min={2} alCambiar={st.setNLinea} />}
          <Diametro valor={st.dBarra} titulo="Diámetro" alCambiar={st.setDBarra} />
          <button type="button" className="sb-btn h-[19px] flex-1" disabled={!s.libres.length} title="Lleva las barras a la línea de su cara y las deja a la misma separación" onClick={st.alinear}>Alinear y repartir</button>
        </div>
      )}
      <Ayuda h={h} />
    </Flotante>
  );
}

interface Puntero { p: P2; iman: boolean; guiaX?: number; guiaY?: number }

export function LienzoSeccionColumna({ id }: { id: string }) {
  const st = useSeccionColumnaStore(useShallow((q) => ({ s: q.datos[id].seccion, fija: !!q.datos[id].delModelo, herramienta: q.herramienta, setHerramienta: q.setHerramienta, ventana: q.ventana, setVentana: q.setVentana, barras: q.barras,
    caras: q.caras, elegirBarras: q.elegirBarras, elegirCaras: q.elegirCaras, setContorno: q.setContorno, unirRectangulo: q.unirRectangulo, editar: q.editar, agregarBarras: q.agregarBarras, alinear: q.alinear,
    dBarra: q.dBarra, nLinea: q.nLinea, calcular: q.calcular, ocupado: q.ocupado, pendiente: !!q.pendiente[id], setCubierta: q.setCubierta })));
  const setMensaje = useBeamStore((q) => q.setMensaje);
  const { s, fija, herramienta: herr } = st;
  // Columna del modelo: ocupada mientras se rediseña, y sus barras sin soporte lateral (con el resultado al día)
  const idCol = useSeccionColumnaStore((q) => q.datos[id].delModelo?.id), etabs = useSeccionColumnaStore((q) => q.datos[id].delModelo?.seccion), ocupado = useColumnStore((q) => fija && q.ocupado) || st.ocupado;
  const sinApoyo = useColumnStore((q) => (idCol && !q.pendiente[idCol] ? q.disenos[idCol]?.seccion.sin_apoyo : undefined));
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const [vista, setVista] = useState({ z: 1, ox: 0, oy: 0 });
  const [trazo, setTrazo] = useState<P2[]>([]);
  const [punt, setPunt] = useState<Puntero | null>(null);
  const [dist, setDist] = useState("");
  const [vert, setVert] = useState<{ i: number; pts: P2[]; mueve: boolean; desde?: P2 } | null>(null);
  // Pieza elegida, primera barra de una en construcción y barra bajo el cursor
  const [piezaSel, setPiezaSel] = useState<string | null>(null);
  const [primera, setPrimera] = useState<string | null>(null);
  const [barraHover, setBarraHover] = useState<string | null>(null);
  const [caraHover, setCaraHover] = useState<number | null>(null);
  const [verEjes, setVerEjes] = useState(() => recordar("sb-col-ver-ejes", true));
  const [verSep, setVerSep] = useState(() => recordar("sb-col-ver-sep", false));
  const [conOpuesta, setConOpuesta] = useState(() => recordar("sb-col-cara-opuesta", true));
  const arrastre = useRef<{ x: number; y: number; ox: number; oy: number; movio: boolean } | null>(null);
  const seMovio = useRef(false);

  const circ = esCircular(s), hay = hayForma(s), contorno = vert?.mueve ? vert.pts : s.contorno;
  const bs = useMemo(() => barrasDe(s), [s]);
  const arm = useMemo(() => armazon(s), [s]);
  const piezas = useMemo(() => transversalDe(s, bs), [s, bs]);
  const c = centroide(s);
  const [x0, y0, x1, y1] = hay ? cajaSeccion(s) : CAJA_VACIA;
  const sepExt = useMemo(() => (verSep && hay && !circ ? separacionesExternas(bs.map((b) => ({ x: b.x, y: b.y, db: b.db }))) : null), [verSep, hay, circ, bs]);
  const eSup = sepExt ? 40 : 0, eDer = sepExt?.derecha.length ? 24 : 0, eInf = sepExt?.abajo.length ? 24 : 0;
  const mIzq = 40 + eSup, mDer = 74 + eDer, mSup = 44 + eSup, mInf = 84 + eInf;
  // Encuadre como el de las columnas del modelo: sin pasar de la mitad del panel en uno muy ancho
  const kBase = w > 0 ? Math.max(0.1, Math.min((w - mIzq - mDer) / (x1 - x0), (h - mSup - mInf) / (y1 - y0), (0.62 * w) / (x1 - x0), (0.62 * h) / (y1 - y0))) : 1;
  const k = kBase * vista.z;
  const centroX = mIzq + (w - mIzq - mDer) / 2, centroY = mSup + (h - mSup - mInf) / 2;
  const cx = centroX - ((x0 + x1) / 2) * k + vista.ox, cy = centroY + ((y0 + y1) / 2) * k + vista.oy;
  const X = (x: number) => cx + x * k, Y = (y: number) => cy - y * k;
  const P = (q: P2): P2 => [X(q[0]), Y(q[1])];
  const puntos = (pts: P2[]) => pts.map((p) => P(p).join(",")).join(" ");
  const dibujando = herr !== "seleccion", tipoPieza = PIEZA_DE[herr], enBarras = herr === "barra" || herr === "linea";

  const terminar = () => { setTrazo([]); setDist(""); setPunt(null); setVert(null); setPrimera(null); setBarraHover(null); setPiezaSel(null); };
  useEffect(terminar, [herr, id]);
  useEffect(() => setVista({ z: 1, ox: 0, oy: 0 }), [id]);
  useEffect(() => setVert((v) => (v && v.i >= s.contorno.length ? null : v && !v.mueve ? { ...v, pts: s.contorno } : v)), [s.contorno]);

  /** Punto del dibujo: imán a vértices, caras y barras; ortogonal al punto anterior (salvo con Shift); si no, a la grilla. */
  const ajustar = (px: number, py: number, libre: boolean, omitir = -1): Puntero => {
    const tol = 9 / k, paso = k >= 11 ? 1 : 5;
    let x = (px - cx) / k, y = (cy - py) / k;
    const base: P2[] = enBarras ? [...bs.map((b) => [b.x, b.y] as P2), ...trazo] : [...s.contorno.filter((_, i) => i !== omitir), ...trazo];
    const cerca = base.map((q) => ({ q, d: distancia(q, [x, y]) })).sort((a, b) => a.d - b.d)[0];
    if (cerca && cerca.d < tol && !enBarras) return { p: cerca.q, iman: true };
    const red = (v: number, g: number) => Math.round(v / g) * g;
    if (enBarras) {
      // Sobre la línea de las barras de la cara más cercana
      const cara = circ ? null : arm.tramos.map((t) => {
        const u: P2 = [(t.b[0] - t.a[0]) / (t.L || 1), (t.b[1] - t.a[1]) / (t.L || 1)], v = (x - t.a[0]) * u[0] + (y - t.a[1]) * u[1];
        return { t, u, v, d: Math.abs(-(x - t.a[0]) * u[1] + (y - t.a[1]) * u[0]) };
      }).filter((q) => q.v >= -tol && q.v <= q.t.L + tol && q.d < Math.max(tol, 2.5)).sort((a, b) => a.d - b.d)[0];
      if (cara) { const v = Math.max(0, Math.min(cara.t.L, red(cara.v, 1))); return { p: [cara.t.a[0] + cara.u[0] * v, cara.t.a[1] + cara.u[1] * v], iman: true }; }
      if (circ) {
        const R = s.medidas.D / 2, r = R - alEje(s, st.dBarra), a = Math.atan2(y - R, x - R);
        if (Math.abs(Math.hypot(x - R, y - R) - r) < Math.max(tol, 2.5)) return { p: [R + r * Math.cos(a), R + r * Math.sin(a)], iman: true };
      }
    }
    const ult = trazo[trazo.length - 1];
    let fijoX = false, fijoY = false;
    if (herr === "puntos" && ult && !libre) { if (Math.abs(x - ult[0]) >= Math.abs(y - ult[1])) { y = ult[1]; fijoY = true; } else { x = ult[0]; fijoX = true; } }
    const propio = s.contorno[omitir], linea = (e: 0 | 1, v: number) => (propio ? [...base, propio] : base).map((q) => q[e]).filter((q) => Math.abs(q - v) < tol).sort((a, b) => Math.abs(a - v) - Math.abs(b - v))[0];
    const gx = fijoX ? undefined : linea(0, x), gy = fijoY ? undefined : linea(1, y);
    return { p: [fijoX ? x : gx ?? red(x, enBarras ? 1 : paso), fijoY ? y : gy ?? red(y, enBarras ? 1 : paso)], iman: false, guiaX: gx, guiaY: gy };
  };

  const cerrarTrazo = (pts: P2[]) => { if (st.setContorno(pts)) { terminar(); st.setHerramienta("seleccion"); } };
  const ponerPunto = (p: P2) => {
    if (herr === "puntos") {
      if (trazo.length >= 3 && distancia(p, trazo[0]) < 0.5) { cerrarTrazo(trazo); return; }
      if (trazo.length && distancia(p, trazo[trazo.length - 1]) < 0.5) return;
      setTrazo([...trazo, p]);
      setDist("");
    } else if (herr === "rectangulo") {
      if (!trazo.length) { setTrazo([p]); return; }
      const [a] = trazo;
      if (Math.abs(a[0] - p[0]) < 1 || Math.abs(a[1] - p[1]) < 1) return;
      setTrazo([]);
      void st.unirRectangulo(a, p);
    } else if (herr === "barra") {
      if (hay && !dentroDe(s, p)) { setMensaje("La barra debe quedar dentro del concreto."); return; }
      st.agregarBarras([{ x: p[0], y: p[1], d: st.dBarra }]);
    } else if (herr === "linea") {
      if (!trazo.length) { setTrazo([p]); return; }
      if (distancia(trazo[0], p) < 2) return;
      st.agregarBarras(lineaBarras(trazo[0], p, st.nLinea, st.dBarra));
      setTrazo([]);
    }
  };

  /** Estribo, grapa o rombo con dos clics en barras, como en las columnas del modelo. */
  const barraEn = (px: number, py: number) => bs.map((b) => ({ b, d: Math.hypot(X(b.x) - px, Y(b.y) - py) })).filter((q) => q.d < 12).sort((a, b) => a.d - b.d)[0]?.b;
  const elegirBarraPieza = (idB: string | undefined) => {
    if (!idB || !tipoPieza) return;
    if (!primera || primera === idB) { setPrimera(primera ? null : idB); return; }
    const a = bs.find((b) => b.id === primera), b = bs.find((q) => q.id === idB);
    if (!a || !b) { setPrimera(null); return; }
    const error = errorPieza(s, tipoPieza, [a.x, a.y], [b.x, b.y]) ?? (piezaRepetida(s, tipoPieza, [a.x, a.y], [b.x, b.y], bs) ? "Ya hay una pieza igual entre esas barras." : null);
    if (error) { setMensaje(error); setPrimera(null); return; }
    st.editar((q) => ({ ...q, piezas: [...q.piezas, { nombre: nombrePieza(q, tipoPieza), tipo: tipoPieza, a: a.id, b: b.id, d: q.estribo }] }));
    setPrimera(null);
  };

  const enLienzo = (e: { clientX: number; clientY: number }): P2 => { const r = ref.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const mover = (e: React.MouseEvent) => {
    if (!dibujando) return;
    const [px, py] = enLienzo(e);
    if (vert?.mueve && vert.desde && Math.hypot(e.clientX - vert.desde[0], e.clientY - vert.desde[1]) < 4) return;   // solo se eligió
    if (vert?.mueve) { const q = ajustar(px, py, true, vert.i); setPunt(q); setVert({ ...vert, desde: undefined, pts: vert.pts.map((p, i) => (i === vert.i ? q.p : p)) }); return; }
    if (tipoPieza) { setBarraHover(barraEn(px, py)?.id ?? null); return; }
    if (herr !== "vertices") setPunt(ajustar(px, py, e.shiftKey));
  };
  const clic = (e: React.MouseEvent) => {
    if (seMovio.current) return;
    if (tipoPieza) { elegirBarraPieza(barraEn(...enLienzo(e))?.id); return; }
    if (dibujando) { if (herr !== "vertices") ponerPunto(ajustar(...enLienzo(e), e.shiftKey).p); return; }
    st.elegirBarras([]); st.elegirCaras([]); setPiezaSel(null);
  };
  const soltarVertice = () => {
    if (!vert?.mueve) return;
    const { pts, i, desde } = vert;
    if (desde) { setVert(pts.length === s.contorno.length ? { i, pts, mueve: false } : null); return; }
    setPunt(null);
    setVert(null);
    if (pts.some((p, q) => !s.contorno[q] || distancia(p, s.contorno[q]) > 0.01 || pts.length !== s.contorno.length)) st.setContorno(pts, true);
    else setVert({ i, pts: s.contorno, mueve: false });
  };
  const soltarRef = useRef(soltarVertice);
  soltarRef.current = soltarVertice;

  const acercar = (f: number, mx = centroX, my = centroY) => setVista((v) => {
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.z * f)), q = z / v.z;
    return { z, ox: mx - centroX - (mx - centroX - v.ox) * q, oy: my - centroY - (my - centroY - v.oy) * q };
  });
  const acercarRef = useRef(acercar);
  acercarRef.current = acercar;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rueda = (e: WheelEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "SELECT" || t.closest(".sb-scroll, [data-sin-zoom]")) return;
      e.preventDefault();
      const rc = el.getBoundingClientRect();
      acercarRef.current(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - rc.left, e.clientY - rc.top);
    };
    el.addEventListener("wheel", rueda, { passive: false });
    return () => el.removeEventListener("wheel", rueda);
  }, [ref]);
  useEffect(() => {
    const mv = (e: MouseEvent) => {
      const a = arrastre.current;
      if (!a) return;
      const dx = e.clientX - a.x, dy = e.clientY - a.y;
      if (!a.movio && Math.hypot(dx, dy) < 4) return;
      a.movio = true;
      seMovio.current = true;
      setVista((v) => ({ ...v, ox: a.ox + dx, oy: a.oy + dy }));
    };
    const soltar = () => { arrastre.current = null; soltarRef.current(); };
    window.addEventListener("mousemove", mv);
    window.addEventListener("mouseup", soltar);
    return () => { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", soltar); };
  }, []);

  const quitarElegidas = () => { st.editar((q) => quitarBarras(q, new Set(st.barras))); st.elegirBarras([]); };
  const pieza = s.piezas.find((p) => p.nombre === piezaSel), piezaVista = piezas.find((p) => p.nombre === piezaSel);
  const quitarPieza = () => { if (pieza) st.editar((q) => ({ ...q, piezas: q.piezas.filter((p) => p.nombre !== pieza.nombre) }), true); setPiezaSel(null); };
  const teclas = (e: KeyboardEvent) => {
    if (!teclaParaVista(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") {
      if (dist) setDist("");
      else if (trazo.length) setTrazo([]);
      else if (primera) setPrimera(null);
      else if (dibujando) st.setHerramienta("seleccion");
      else { st.elegirBarras([]); st.elegirCaras([]); st.setVentana(false); setPiezaSel(null); }
      return;
    }
    if (herr === "puntos" && trazo.length) {
      if (/^[0-9]$/.test(e.key) || ((e.key === "." || e.key === ",") && dist && !dist.includes("."))) { setDist(dist + (e.key === "," ? "." : e.key)); e.preventDefault(); return; }
      if (e.key === "Backspace") { if (dist) setDist(dist.slice(0, -1)); else setTrazo(trazo.slice(0, -1)); e.preventDefault(); return; }
      if (e.key === "Enter") {
        const L = Number(dist), u = trazo[trazo.length - 1];
        if (dist && L > 0 && punt) { const D = distancia(punt.p, u); if (D > 1e-6) ponerPunto([u[0] + ((punt.p[0] - u[0]) / D) * L, u[1] + ((punt.p[1] - u[1]) / D) * L]); } else if (!dist && trazo.length >= 3) cerrarTrazo(trazo);
        e.preventDefault();
        return;
      }
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      if (herr === "vertices" && vert && s.contorno.length > 3) { st.setContorno(s.contorno.filter((_, i) => i !== vert.i), true); setVert(null); } else if (st.barras.length) quitarElegidas(); else if (pieza) quitarPieza();
    }
  };
  const teclasRef = useRef(teclas);
  teclasRef.current = teclas;
  useEffect(() => {
    const t = (e: KeyboardEvent) => teclasRef.current(e);
    window.addEventListener("keydown", t);
    return () => window.removeEventListener("keydown", t);
  }, []);

  // --------------------------------------------------------------- menús
  const editable = modoBackend() === "electron";
  const it = (etiqueta: string, accion: () => void, extra: { deshabilitado?: boolean; marcado?: boolean } = {}): ItemMenu => ({ etiqueta, accion, ...extra });
  const activar = (q: HerramientaColumna) => () => st.setHerramienta(herr === q ? "seleccion" : q);
  const sep: ItemMenu = { tipo: "separador" };
  const alternar = (clave: string, v: boolean, set: (v: boolean) => void) => () => { set(!v); guardar(clave, !v); };
  const menus = [
    menuArchivoColumna(),
    ...(fija ? [] : [{ titulo: "Dibujar", items: [
      it("Forma y medidas", () => st.setVentana(!st.ventana), { marcado: st.ventana }), sep,
      it("Por puntos", activar("puntos"), { marcado: herr === "puntos" }),
      it("Agregar rectángulo", activar("rectangulo"), { marcado: herr === "rectangulo", deshabilitado: circ || !editable }),
      it("Mover vértices", activar("vertices"), { marcado: herr === "vertices", deshabilitado: circ || !hay }),
    ] }]),
    { titulo: "Acero", items: [
      ...(fija ? [it("Acero propuesto y recubrimiento", () => st.setVentana(!st.ventana), { marcado: st.ventana }), sep] : []),
      it("Barra por barra", activar("barra"), { marcado: herr === "barra", deshabilitado: !hay }),
      it("Línea de barras", activar("linea"), { marcado: herr === "linea", deshabilitado: !hay }),
      it("Alinear y repartir", st.alinear, { deshabilitado: !s.libres.length }), sep,
      it("Quitar todo el acero", () => { st.editar((q) => ({ ...q, manual: true, libres: [], fijos: q.fijos.map(() => null), tramos: q.tramos.map(() => []) })); }, { deshabilitado: !bs.length }),
    ] },
    { titulo: "Estribos", items: (["estribo", "grapa", "rombo"] as const).map((q) => it(NOMBRE_HERR[q], activar(q), { marcado: herr === q, deshabilitado: circ || bs.length < 3 })) },
    { titulo: "Ver", items: [
      it("Ejes 2-3 y centroide", alternar("sb-col-ver-ejes", verEjes, setVerEjes), { marcado: verEjes }),
      it("Separación entre barras", alternar("sb-col-ver-sep", verSep, setVerSep), { marcado: verSep, deshabilitado: circ }),
    ] },
  ];

  // --------------------------------------------------------------- lecturas
  const Ag = hay ? areaSeccion(s) : 0, As = bs.reduce((a, b) => a + areaDe(b.d), 0), rho = Ag > 0 ? As / Ag : 0;
  const seps = useMemo(() => (hay && bs.length > 1 ? separaciones({
    circular: circ, contorno: s.contorno, rc: s.recubrimiento, barras: bs.map((b) => ({ n: b.n, x: b.x - (circ ? s.medidas.D / 2 : 0), y: b.y - (circ ? s.medidas.D / 2 : 0), d: b.d, db: b.db, grupo: "" })),
  }) : []), [hay, circ, bs, s]);
  const sepMin = seps.length ? seps.reduce((a, q) => (q.libre - q.requerido < a.libre - a.requerido ? q : a)) : null;
  const elegidas = bs.filter((b) => st.barras.includes(b.id)), unica = elegidas.length === 1 && elegidas[0].origen.de === "libre" ? elegidas[0] : null;
  const rot = !hay ? s.nombre : `${s.nombre} · ${etabs ? etabs : circ ? `D${formatoCota(s.medidas.D / 100)}` : `${s.forma === "libre" || s.forma === "rect" ? "" : `${FORMAS[s.forma].nombre} `}${seccionTxt((x1 - x0) / 100, (y1 - y0) / 100)}`}${bs.length ? ` · ${textoAcero(bs)}` : ""}`;

  /** Cara: un clic la elige (con la opuesta) para cambiar sus barras. */
  const cara = ({ a, b, k: kT }: { a: P2; b: P2; k: number }) => {
    const activa = st.caras.includes(kT), hover = caraHover === kT;
    const [xa, ya] = P(a), [xb, yb] = P(b);
    return (
      <g key={`c${kT}`} style={{ cursor: "pointer" }} onMouseEnter={() => setCaraHover(kT)} onMouseLeave={() => setCaraHover(null)}
         onClick={(e) => {
           e.stopPropagation();
           if (seMovio.current) return;
           setPiezaSel(null);
           const o = conOpuesta ? caraOpuesta(s, kT) : null, nuevas = o === null ? [kT] : [kT, o];
           st.elegirCaras(e.shiftKey ? (activa ? st.caras.filter((q) => !nuevas.includes(q)) : [...st.caras, ...nuevas]) : nuevas);
         }}>
        <line x1={xa} y1={ya} x2={xb} y2={yb} stroke="transparent" strokeWidth={14} />
        {(activa || hover) && <line x1={xa} y1={ya} x2={xb} y2={yb} stroke="var(--sb-select)" strokeOpacity={activa ? 0.85 : 0.4} strokeWidth={2} pointerEvents="none" />}
        <title>Clic: barras de esta cara</title>
      </g>
    );
  };

  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex h-[20px] shrink-0 items-center border-b border-[var(--sb-border)] bg-[var(--sb-panel)] pr-1.5">
        <BarraMenus menus={menus} />
        <div className="flex-1" />
        {herr !== "seleccion" && (
          <span className="flex items-center gap-1 whitespace-nowrap text-[10px]">
            <span className="rounded-[3px] bg-[var(--sb-brand)] px-1.5 text-white">{NOMBRE_HERR[herr]}</span>
            <button type="button" className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" title="Terminar (Esc)" onClick={() => st.setHerramienta("seleccion")}>✕</button>
          </span>
        )}
        <button type="button" className="sb-btn sb-btn-primary ml-1.5 !h-[18px] !px-2 !text-[10px] disabled:opacity-40" disabled={ocupado || !hay || !st.pendiente}
                title="Calcula los diagramas y el cortante con la sección actual" onClick={() => void st.calcular()}>
          {ocupado ? "Calculando…" : "Calcular"}
        </button>
      </div>
      <div ref={ref} className="relative min-h-0 w-full flex-1 select-none overflow-hidden">
        {w > 0 && (
          <svg width={w} height={h} style={{ cursor: herr === "vertices" ? "default" : dibujando ? "crosshair" : arrastre.current?.movio ? "grabbing" : "default" }}
               onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); if (e.button === 0 || e.button === 1) { seMovio.current = false; arrastre.current = { x: e.clientX, y: e.clientY, ox: vista.ox, oy: vista.oy, movio: false }; } }}
               onMouseMove={mover} onMouseLeave={() => { if (!vert?.mueve) setPunt(null); }} onClick={clic} onDoubleClick={() => { if (!dibujando) setVista({ z: 1, ox: 0, oy: 0 }); }}>
            <FondoCuadricula w={w} h={h} k={k} ox={X(0)} oy={Y(0)} />
            <text x={w / 2} y={14} fontSize={FS + 0.5} textAnchor="middle" fill="var(--sb-text)" fontWeight={600}>{rot}</text>
            <g opacity={herr === "puntos" ? 0.35 : 1} pointerEvents={dibujando ? "none" : undefined}>
              {/* Concreto: un clic abre su forma y medidas */}
              {hay && (() => {
                const pr = { fill: COLOR_SECCION.concreto, stroke: COLOR_SECCION.borde, strokeWidth: 0.9, style: { cursor: "pointer" } as const,
                  onClick: (e: React.MouseEvent) => { e.stopPropagation(); if (!seMovio.current) { setPiezaSel(null); st.setVentana(true); } } };
                return circ ? <circle cx={X(s.medidas.D / 2)} cy={Y(s.medidas.D / 2)} r={(s.medidas.D / 2) * k} {...pr}><title>Clic: forma y medidas</title></circle>
                  : <polygon points={puntos(contorno)} strokeLinejoin="round" {...pr}><title>{fija ? "Clic: acero propuesto y recubrimiento" : "Clic: forma y medidas"}</title></polygon>;
              })()}
              {/* Línea de las barras de cada cara: la guía al poner acero a mano */}
              {hay && !vert?.mueve && (enBarras || (circ && st.caras.length > 0)) && (circ
                ? <circle cx={X(s.medidas.D / 2)} cy={Y(s.medidas.D / 2)} r={Math.max(0, s.medidas.D / 2 - alEje(s, s.propuesta.caras)) * k} fill="none" stroke={st.caras.length ? "var(--sb-select)" : "var(--sb-text-dim)"}
                          strokeOpacity={st.caras.length ? 0.85 : 0.45} strokeWidth={st.caras.length ? 2 : 0.7} strokeDasharray={st.caras.length ? undefined : "4 3"} pointerEvents="none" />
                : arm.tramos.map((t) => <line key={t.k} x1={X(t.a[0])} y1={Y(t.a[1])} x2={X(t.b[0])} y2={Y(t.b[1])} stroke="var(--sb-text-dim)" strokeOpacity={0.45} strokeWidth={0.7} strokeDasharray="4 3" pointerEvents="none" />))}
              {hay && !vert?.mueve && !dibujando && (circ
                ? <circle cx={X(s.medidas.D / 2)} cy={Y(s.medidas.D / 2)} r={Math.max(0, s.medidas.D / 2 - alEje(s, s.propuesta.caras)) * k} fill="none" stroke="transparent" strokeWidth={14} pointerEvents="stroke" style={{ cursor: "pointer" }}
                          onClick={(e) => { e.stopPropagation(); if (!seMovio.current) { setPiezaSel(null); st.elegirCaras([0]); } }}><title>Clic: barras del contorno</title></circle>
                : arm.tramos.map(cara))}
              {/* Estribos y grapas con los colores y el doblez de las columnas del modelo; un clic los elige */}
              {!vert?.mueve && piezas.map((p) => {
                const pts = puntos(p.puntos), g = Math.max(0.35, p.db * k * 0.55);
                return (
                  <g key={p.nombre} style={{ cursor: "pointer" }} onClick={(e) => { e.stopPropagation(); if (seMovio.current) return; st.elegirBarras([]); st.setVentana(false); setPiezaSel(p.nombre); }}>
                    <polyline points={pts} fill="none" stroke="transparent" strokeWidth={6} />
                    {piezaSel === p.nombre && <polyline points={pts} fill="none" stroke="var(--sb-select)" strokeOpacity={0.5} strokeWidth={g + 4} strokeLinejoin="round" strokeLinecap="round" />}
                    <polyline points={pts} fill="none" stroke={p.principal ? COLOR_SECCION.estribo : p.tipo === "G" ? COLOR_SECCION.grapa : COLOR_SECCION.estriboComplementario} strokeWidth={g} strokeLinejoin="round" strokeLinecap="round" />
                    <title>{p.nombre}</title>
                  </g>
                );
              })}
              {hay && !vert?.mueve && !dibujando && !circ && arm.tramos.filter((t) => st.caras.includes(t.k)).map(cara)}
              {!vert?.mueve && bs.map((b) => {
                const rr = Math.max(0.6, (b.db / 2) * k), sel = st.barras.includes(b.id), [bx, by] = P([b.x, b.y]);
                return (
                  <g key={b.id} style={{ cursor: "pointer" }} onClick={(e) => {
                    e.stopPropagation();
                    if (seMovio.current) return;
                    setPiezaSel(null);
                    st.elegirBarras(e.shiftKey || e.ctrlKey ? (sel ? st.barras.filter((q) => q !== b.id) : [...st.barras, b.id]) : [b.id]);
                  }}>
                    <circle cx={bx} cy={by} r={rr + 3} fill="transparent" />
                    {sel && <circle cx={bx} cy={by} r={rr + 2.2} fill="none" stroke="var(--sb-select)" strokeWidth={1.4} />}
                    {sinApoyo?.includes(b.n) && <circle cx={bx} cy={by} r={rr + 3.6} fill="none" stroke="var(--sb-fail)" strokeWidth={1.4} strokeDasharray="3 2" />}
                    <circle cx={bx} cy={by} r={rr} fill={COLOR_SECCION.barra} />
                    <title>{`${b.d} · (${b.x.toFixed(1)}, ${b.y.toFixed(1)}) cm${sinApoyo?.includes(b.n) ? " · sin soporte lateral: agrega una grapa o un estribo" : " · Shift: elegir varias"}`}</title>
                  </g>
                );
              })}
            </g>

            {hay && verEjes && herr !== "puntos" && (
              <g pointerEvents="none" fontSize={FS} fontWeight={600}>
                <line x1={X(c[0])} y1={Y(c[1])} x2={X(c[0]) + 34} y2={Y(c[1])} stroke={COLOR_EJE2} strokeWidth={1.3} />
                <path d={`M${X(c[0]) + 34},${Y(c[1])} l-6,-3 v6 z`} fill={COLOR_EJE2} /><text x={X(c[0]) + 38} y={Y(c[1]) + 3} fill={COLOR_EJE2} {...HALO}>2</text>
                <line x1={X(c[0])} y1={Y(c[1])} x2={X(c[0])} y2={Y(c[1]) - 34} stroke={COLOR_EJE3} strokeWidth={1.3} />
                <path d={`M${X(c[0])},${Y(c[1]) - 34} l-3,6 h6 z`} fill={COLOR_EJE3} /><text x={X(c[0]) + 4} y={Y(c[1]) - 36} fill={COLOR_EJE3} {...HALO}>3</text>
                <circle cx={X(c[0])} cy={Y(c[1])} r={2.4} fill="#f59e0b" />
              </g>
            )}

            {/* Vértices: se arrastran; el punto medio de un lado agrega otro */}
            {herr === "vertices" && hay && (
              <g>
                {vert?.mueve && punt?.guiaX !== undefined && <line x1={X(punt.guiaX)} x2={X(punt.guiaX)} y1={0} y2={h} stroke={COLOR_IMAN} strokeWidth={0.7} strokeDasharray="3 3" />}
                {vert?.mueve && punt?.guiaY !== undefined && <line y1={Y(punt.guiaY)} y2={Y(punt.guiaY)} x1={0} x2={w} stroke={COLOR_IMAN} strokeWidth={0.7} strokeDasharray="3 3" />}
                {contorno.map((p, i) => {
                  const q = contorno[(i + 1) % contorno.length], m: P2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], [vx, vy] = P(p), [mx, my] = P(m);
                  const tomar = (e: React.MouseEvent, j: number, pts: P2[]) => { e.stopPropagation(); if (e.button === 0) setVert({ i: j, pts, mueve: true, desde: [e.clientX, e.clientY] }); };
                  return (
                    <Fragment key={i}>
                      {!vert?.mueve && <rect x={mx - 3} y={my - 3} width={6} height={6} fill="var(--sb-bg)" stroke={COLOR_DIBUJO} strokeWidth={1} style={{ cursor: "copy" }}
                                            onMouseDown={(e) => tomar(e, i + 1, [...s.contorno.slice(0, i + 1), m, ...s.contorno.slice(i + 1)])} />}
                      <circle cx={vx} cy={vy} r={vert?.i === i ? 5.5 : 4.5} fill={vert?.i === i ? "var(--sb-select)" : COLOR_DIBUJO} stroke="var(--sb-bg)" strokeWidth={1.2} style={{ cursor: "move" }}
                              onMouseDown={(e) => tomar(e, i, s.contorno)} onClick={(e) => e.stopPropagation()}><title>{`${i + 1} · (${+p[0].toFixed(1)}, ${+p[1].toFixed(1)}) cm`}</title></circle>
                      {vert?.mueve && vert.i === i && <text x={vx + 9} y={vy - 8} fontSize={FS} fill={COLOR_DIBUJO} {...HALO}>{`${+p[0].toFixed(1)}, ${+p[1].toFixed(1)}`}</text>}
                    </Fragment>
                  );
                })}
              </g>
            )}

            {/* Pieza que se arma con dos barras */}
            {tipoPieza && (() => {
              const a = bs.find((b) => b.id === primera), b = bs.find((q) => q.id === barraHover);
              const pts = a && b && a !== b ? esquinasPieza(s, tipoPieza, [a.x, a.y], [b.x, b.y]) : null;
              return (
                <g pointerEvents="none">
                  {pts && <polyline points={puntos(tipoPieza === "Grapa" ? pts : [...pts, pts[0]])} fill="none" stroke="var(--sb-select)" strokeWidth={1.4} strokeDasharray="4 3" />}
                  {[a, b].map((q, i) => q && <circle key={i} cx={X(q.x)} cy={Y(q.y)} r={(q.db / 2) * k + 3.5} fill="none" stroke="var(--sb-select)" strokeWidth={1.6} />)}
                </g>
              );
            })()}
            {/* Vista previa de lo que se dibuja */}
            {dibujando && !tipoPieza && herr !== "vertices" && (() => {
              const u = trazo[trazo.length - 1], q = punt?.p;
              const cierra = herr === "puntos" && trazo.length >= 3 && q && distancia(q, trazo[0]) < 0.5;
              const L = u && q ? distancia(u, q) : 0;
              const texto = !u || !q ? "" : herr === "puntos" ? (cierra ? "Cerrar" : `${dist || +L.toFixed(1)} cm`)
                : herr === "rectangulo" ? `${+Math.abs(q[0] - u[0]).toFixed(1)} x ${+Math.abs(q[1] - u[1]).toFixed(1)} cm` : `${st.nLinea}${st.dBarra} @${(L / (st.nLinea - 1)).toFixed(1)} cm`;
              return (
                <g pointerEvents="none">
                  {punt?.guiaX !== undefined && <line x1={X(punt.guiaX)} x2={X(punt.guiaX)} y1={0} y2={h} stroke={COLOR_IMAN} strokeWidth={0.7} strokeDasharray="3 3" />}
                  {punt?.guiaY !== undefined && <line y1={Y(punt.guiaY)} y2={Y(punt.guiaY)} x1={0} x2={w} stroke={COLOR_IMAN} strokeWidth={0.7} strokeDasharray="3 3" />}
                  {herr === "puntos" && trazo.length > 0 && <polygon points={puntos([...trazo, ...(q ? [q] : [])])} fill="rgba(37,99,235,0.12)" stroke="none" />}
                  {herr === "puntos" && trazo.length > 0 && <polyline points={puntos([...trazo, ...(q ? [q] : [])])} fill="none" stroke={COLOR_DIBUJO} strokeWidth={1.4} />}
                  {herr === "puntos" && trazo.map((p, i) => <circle key={i} cx={X(p[0])} cy={Y(p[1])} r={i === 0 ? 4 : 2.6} fill={i === 0 && cierra ? COLOR_IMAN : COLOR_DIBUJO} />)}
                  {herr === "rectangulo" && u && q && <polygon points={puntos([u, [q[0], u[1]], q, [u[0], q[1]]])} fill="rgba(37,99,235,0.14)" stroke={COLOR_DIBUJO} strokeWidth={1.2} strokeDasharray="5 3" />}
                  {herr === "linea" && u && q && L > 1 && lineaBarras(u, q, st.nLinea, st.dBarra).map((b, i) => <circle key={i} cx={X(b.x)} cy={Y(b.y)} r={(dbDe(b.d) / 2) * k} fill={COLOR_DIBUJO} fillOpacity={0.6} />)}
                  {q && (enBarras ? <circle cx={X(q[0])} cy={Y(q[1])} r={Math.max(2.5, (dbDe(st.dBarra) / 2) * k)} fill={COLOR_DIBUJO} fillOpacity={0.45} stroke={punt!.iman ? COLOR_IMAN : COLOR_DIBUJO} strokeWidth={1.4} />
                    : punt!.iman ? <rect x={X(q[0]) - 4} y={Y(q[1]) - 4} width={8} height={8} fill="none" stroke={COLOR_IMAN} strokeWidth={1.4} /> : <circle cx={X(q[0])} cy={Y(q[1])} r={3} fill={COLOR_DIBUJO} />)}
                  {texto && q && <text x={X(q[0]) + 9} y={Y(q[1]) - 9} fontSize={FS + 0.5} fill={COLOR_DIBUJO} {...HALO}>{texto}</text>}
                </g>
              );
            })()}

            {/* Separación entre barras (arriba y a la izquierda; abajo y a la derecha solo si no son iguales) */}
            {sepExt && herr !== "puntos" && (() => {
              type G = (typeof sepExt)["arriba"][number];
              const H = (g: G, pos: number, i: number, kk: string, ad: 1 | -1) => <Cota key={kk} a={X(g.desde)} b={X(g.hasta)} pos={pos} adentro={ad} texto={textoSeparacion(g)} mal={g.mal} indice={i} />;
              const V = (g: G, pos: number, i: number, kk: string, ad: 1 | -1) => <Cota key={kk} vertical a={Y(g.desde)} b={Y(g.hasta)} pos={pos} adentro={ad} texto={textoSeparacion(g)} mal={g.mal} indice={i} />;
              return <g>
                {sepExt.arriba.map((g, i) => H(g, Y(y1) - COTA_SEP * 0.55, i, `a${i}`, 1))}{sepExt.izquierda.map((g, i) => V(g, X(x0) - COTA_SEP * 0.55, i, `i${i}`, 1))}
                {sepExt.abajo.map((g, i) => H(g, Y(y0) + 14, i, `b${i}`, -1))}{sepExt.derecha.map((g, i) => V(g, X(x1) + 14, i, `d${i}`, -1))}
              </g>;
            })()}
            {/* Cotas: parciales y totales, como en las columnas del modelo; los lados inclinados, con su largo */}
            {hay && herr !== "puntos" && !vert?.mueve && (() => {
              const xs = circ ? [x0, x1] : unicos(s.contorno.map((p) => p[0])), ys = circ ? [y0, y1] : unicos(s.contorno.map((p) => p[1]));
              const fH = xs.length > 2 ? 1 : 0, fV = ys.length > 2 ? 1 : 0, yb = Y(y0) + COTA_SEP + eInf, xb = X(x1) + COTA_SEP + eDer;
              return (
                <g pointerEvents="none">
                  {fH > 0 && xs.slice(0, -1).map((x, i) => <Cota key={`h${i}`} a={X(x)} b={X(xs[i + 1])} pos={yb} valor={(xs[i + 1] - x) / 100} indice={i} />)}
                  <Cota a={X(x0)} b={X(x1)} pos={yb + fH * COTA_FILA} valor={(x1 - x0) / 100} />
                  {fV > 0 && ys.slice(0, -1).map((y, i) => <Cota key={`v${i}`} vertical a={Y(y)} b={Y(ys[i + 1])} pos={xb} valor={(ys[i + 1] - y) / 100} indice={i} />)}
                  {!circ && <Cota vertical a={Y(y0)} b={Y(y1)} pos={xb + fV * COTA_FILA} valor={(y1 - y0) / 100} />}
                  {s.contorno.map((p, i) => {
                    const q = s.contorno[(i + 1) % s.contorno.length], L = distancia(p, q);
                    if (Math.abs(p[0] - q[0]) < 0.5 || Math.abs(p[1] - q[1]) < 0.5) return null;
                    return <CotaAlineada key={`l${i}`} a={P(p)} b={P(q)} normal={[(q[1] - p[1]) / L, (q[0] - p[0]) / L]} sep={14} texto={formatoCota(L / 100)} />;
                  })}
                </g>
              );
            })()}
          </svg>
        )}

        <div className="absolute right-1 top-[20px] z-10 flex items-center rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] shadow-sm">
          <button type="button" title="Alejar (rueda del mouse)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => acercar(1 / 1.25)}><ZoomOut size={11} /></button>
          <button type="button" title="Acercar (rueda del mouse)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => acercar(1.25)}><ZoomIn size={11} /></button>
          <button type="button" title="Ajustar al panel (doble clic en la sección)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => setVista({ z: 1, ox: 0, oy: 0 })}><Maximize size={10} /></button>
        </div>

        {elegidas.length > 0 && (
          <div className="absolute left-1.5 top-[20px] z-20 flex items-center gap-1.5 rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-[2px] text-[10.5px] shadow-sm">
            <span className="tabular-nums">{elegidas.length} barra{elegidas.length > 1 ? "s" : ""} · {fmt2(elegidas.reduce((a, b) => a + areaDe(b.d), 0))} cm²</span>
            <Diametro valor={elegidas.every((b) => b.d === elegidas[0].d) ? elegidas[0].d : ""} alCambiar={(d) => st.editar((q) => diametroBarras(q, new Set(st.barras), d))} />
            {unica && (["x", "y"] as const).map((e) => (
              <label key={e} className="flex items-center gap-1 text-[var(--sb-text-dim)]">{e}
                <EntradaNum step={1} className="sb-input h-[18px] w-[46px] px-1 text-center tabular-nums" aria-label={`Posición ${e}`} valor={+unica[e].toFixed(1)} min={0} alCambiar={(v) => {
                  const kL = unica.origen.k, p: P2 = e === "x" ? [v, unica.y] : [unica.x, v];
                  if (!dentroDe(s, p)) { setMensaje("La barra debe quedar dentro del concreto."); return; }
                  if (barraMontada(s, { x: p[0], y: p[1], d: unica.d }, unica.id)) { setMensaje("Ya hay una barra en ese lugar."); return; }
                  st.editar((q) => ({ ...q, libres: q.libres.map((b, i) => (i === kL ? { ...b, x: p[0], y: p[1] } : b)) }));
                }} />
              </label>
            ))}
            {elegidas.filter((b) => b.origen.de === "libre").length > 1 && <button type="button" className="sb-btn h-[18px] px-1.5" title="En línea y a la misma separación" onClick={st.alinear}>Alinear y repartir</button>}
            <button type="button" className="sb-btn h-[18px] px-1.5" title="Quitar (Supr)" onClick={quitarElegidas}>Quitar</button>
          </div>
        )}
        {piezaVista && (
          <div className="absolute left-1.5 top-[20px] z-20 flex items-center gap-1.5 rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-[2px] text-[10.5px] shadow-sm">
            <span>{piezaVista.nombre}</span>
            <Diametro valor={pieza?.d ?? s.estribo} opciones={DIAMETROS_ESTRIBO} alCambiar={(d) => (pieza ? st.editar((q) => ({ ...q, piezas: q.piezas.map((p) => (p.nombre === pieza.nombre ? { ...p, d } : p)) })) : st.setCubierta({ estribo: d }))} />
            <button type="button" className="sb-btn h-[18px] px-1.5" disabled={!pieza} title={pieza ? "Quitar (Supr)" : "El estribo principal es obligatorio"} onClick={quitarPieza}>Quitar</button>
          </div>
        )}
        {st.ventana && <VentanaSeccion s={s} paso={trazo.length} fija={fija} />}
        {st.caras.length > 0 && <VentanaCara s={s} caras={st.caras} conOpuesta={conOpuesta} setConOpuesta={(v) => { setConOpuesta(v); guardar("sb-col-cara-opuesta", v); }} />}
        {herr !== "seleccion" && !st.ventana && <VentanaHerramienta key={herr} h={herr} s={s} paso={tipoPieza ? (primera ? 1 : 0) : trazo.length} />}
      </div>
      {/* Resumen de la sección, como en las columnas del modelo */}
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 py-[2px] text-[10px] text-[var(--sb-text-dim)]">
        {!hay && <span>Sin forma</span>}
        {hay && <span className="whitespace-nowrap">Ag = {Ag.toFixed(0)} cm²</span>}
        {hay && <span className="whitespace-nowrap">As = {fmt2(As)} cm² ({bs.length} barras)</span>}
        {hay && <b className={(rho < 0.01 - 1e-6 || rho > 0.06 + 1e-6) ? "text-[var(--sb-fail)]" : rho > 0.04 ? "text-[var(--sb-label-orange)]" : "text-[var(--sb-text)]"} title="Entre 1 % y 6 % (E.060 10.9.1)">ρ = {(rho * 100).toFixed(2)} %</b>}
        {sepMin && (verSep || sepMin.libre < sepMin.requerido - 1e-6) && (
          <span className={`whitespace-nowrap ${sepMin.libre < sepMin.requerido - 1e-6 ? "font-semibold text-[var(--sb-fail)]" : ""}`} title="Separación libre mínima (E.060 7.6)">s libre = {sepMin.libre.toFixed(1)} cm (mín. {sepMin.requerido.toFixed(1)})</span>
        )}
      </div>
    </div>
  );
}
