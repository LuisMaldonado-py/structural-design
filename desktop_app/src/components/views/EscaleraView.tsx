// Panel «Escalera» (NTE E.060): el detalle del tramo activo, que es el dibujo que va a AutoCAD (lib/planoEscalera.ts), o su
// análisis (graficosEscalera.tsx); a la derecha sus datos: rampa, descansos, cimentación y apoyos, cargas, armado y
// verificaciones; a la izquierda, si se pide, un plano de AutoCAD para leerlo. Los tramos los define el usuario (no salen
// del modelo); el diseño es inmediato y se rehace con cada cambio.
import { ChevronLeft, ChevronRight, Copy, Minus, Plus, Trash2 } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { backend, modoBackend } from "../../api/backend";
import { ANCHO_ESCALERA, APOYO_DEFECTO, cambioPorCota, FORMAS, anchoMunon, apoyosValidos, formaDe, superiorDe, tramosBase, type FormaEscalera } from "../../lib/escalera";
import { fmt2 } from "../../lib/geometria";
import { planoEscalera } from "../../lib/planoEscalera";
import { useBeamStore } from "../../store/useBeamStore";
import { escaleraActiva, firmaEscaleras, resultadoVigente, useEscaleraStore, type ModoEscalera } from "../../store/useEscaleraStore";
import { NOMBRE_APOYO, type ApoyoEscalera, type Escalera, type MallaEscalera, type ResultadoEscalera, type TipoApoyo } from "../../types/escaleraDTO";
import { Cargando } from "../ui/Cargando";
import { BotonHerramienta, ListaMenu, Separador } from "../ui/MenuDesplegable";
import { GraficoAnalisisEscalera } from "./graficosEscalera";
import { Lienzo } from "./graficosMuro";
import { LectorPlanoCad } from "./PlanoCad";
import { PlanoConZoom } from "./PlanoConZoom";

const GRUPOS: { id: ModoEscalera; et: string; desc: string }[] = [
  { id: "analisis", et: "ANÁLISIS", desc: "Cargas, momentos y cortantes" },
  { id: "plano", et: "PLANO", desc: "Plano del tramo" },
  { id: "3d", et: "3D", desc: "Vista 3D del tramo" },
];
// El 3D (three.js) se carga al abrirlo
const Escalera3D = lazy(() => import("./Escalera3D").then((m) => ({ default: m.Escalera3D })));
const SEPARACIONES = [0.25, 0.20, 0.175, 0.15, 0.125, 0.10];

/** Tramo activo y su diseño vigente; el diseño se rehace solo cuando cambia algo (una vez por huella y configuración cargada, aunque falle). */
export function useEscalera(): { e: Escalera | null; r: ResultadoEscalera | null; calculando: boolean } {
  const st = useEscaleraStore(useShallow((q) => ({ escaleras: q.escaleras, config: q.config, resultado: q.resultado, firma: q.firma, activa: q.activa, calculando: q.calculando, disenar: q.disenar })));
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const abierta = useBeamStore((s) => s.escaleraAbierta);   // al abrir un proyecto de otro modo, el panel se quita después: ya no diseña
  const firma = firmaEscaleras(st), vigente = !!resultadoVigente(st);
  const intentada = useRef<{ firma: string; config: unknown } | null>(null);   // abrir un proyecto trae otra `config`: se vuelve a intentar
  useEffect(() => {
    if (!abierta || vigente || st.calculando || (intentada.current?.firma === firma && intentada.current.config === st.config) || !st.escaleras.length) return;
    intentada.current = { firma, config: st.config };
    st.disenar().then(setMensaje).catch((err) => setMensaje(`No se pudo diseñar la escalera: ${err instanceof Error ? err.message : String(err)}`));
  }, [abierta, vigente, firma, st.calculando, st.config]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...escaleraActiva(st), calculando: st.calculando };
}

export function EscaleraView() {
  const { e, r, calculando } = useEscalera();
  const config = useEscaleraStore((s) => s.config);
  const modo = useEscaleraStore((s) => s.modo);
  const setModo = useEscaleraStore((s) => s.setModo);
  const ctx = useEscaleraStore(useShallow((q) => ({ escaleras: q.escaleras, resultados: resultadoVigente(q)?.escaleras ?? null })));
  const plano = useMemo(() => (e ? planoEscalera(e, r, config, ctx) : null), [e, r, config, ctx]);
  // Cota de detalle cambiada en el dibujo: «tramo|dato» (en el detalle de dos tramos, cualquiera de los dos)
  const editar = useEscaleraStore((s) => s.editar);
  const editarCota = (clave: string, nuevo: number, valor: number) => {
    const [id, campo] = clave.split("|"), q = ctx.escaleras.find((x) => x.id === id), c = q && cambioPorCota(q, campo, nuevo - valor);
    if (c) editar(id, c);
  };
  if (!e) return <div className="flex h-full items-center justify-center text-[11px] text-[var(--sb-text-dim)]">Sin escaleras: use + en la barra inferior.</div>;
  return (
    <div className="flex h-full w-full">
      <PlanoAlLado />
      <FormasTramo e={e} />
      <div className="relative min-w-0 flex-1">
        {modo === "plano" && plano && <PlanoConZoom plano={plano} alEditar={editarCota} />}
        {modo === "3d" && <Suspense fallback={<Cargando texto="Cargando el 3D…" sobre />}><Escalera3D e={e} r={r} /></Suspense>}
        {/* Al pie queda libre la franja de la botonera de vistas: el rótulo del cortante no se esconde tras ella */}
        {modo === "analisis" && (r && !r.error ? <Lienzo>{(w, h) => <GraficoAnalisisEscalera e={e} r={r} w={w} h={h - 26} />}</Lienzo>
          : <div className="flex h-full items-center justify-center px-6 text-center text-[11px] text-[var(--sb-text-dim)]">{r?.error ?? "Sin diseñar."}</div>)}
        {calculando && <Cargando texto="Diseñando…" retraso={250} sobre />}
        {/* Botonera de vistas, como en zapatas y muros */}
        <div className={`absolute ${modo === "3d" ? "bottom-[30px]" : "bottom-1"} right-1.5 z-10 flex items-center gap-[2px] rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] p-[2px] text-[9px] shadow-sm`}>
          {GRUPOS.map((g) => (
            <button key={g.id} type="button" title={g.desc} onClick={() => setModo(g.id)}
                    className={`rounded-[2px] px-1.5 py-[2px] font-semibold tracking-tight transition-colors ${modo === g.id ? "bg-[var(--sb-brand)] text-white" : "text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)] hover:text-[var(--sb-text)]"}`}>
              {g.et}
            </button>
          ))}
        </div>
      </div>
      <PanelEscalera e={e} r={r} />
    </div>
  );
}

/** Plano de AutoCAD al lado del detalle (opcional): solo para leerlo. El borde se arrastra para repartir el ancho. */
function PlanoAlLado() {
  const st = useEscaleraStore(useShallow((q) => ({ ver: q.verCad, aj: q.plano, d: q.planoCad, setVer: q.setVerCad, importar: q.importarCad, ajustar: q.ajustarCad, quitar: q.quitarCad })));
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const [leyendo, setLeyendo] = useState(false);
  const [ancho, setAncho] = useState(45);            // % de la ventana
  const ref = useRef<HTMLDivElement>(null);
  const escritorio = modoBackend() === "electron";
  const leer = (ruta?: string) => {
    setLeyendo(true);
    st.importar(ruta).then(setMensaje).catch((e) => setMensaje(`No se pudo leer el plano: ${e instanceof Error ? e.message : String(e)}`)).finally(() => setLeyendo(false));
  };
  // Un proyecto abierto trae el plano, no sus líneas: se releen al mostrarlo
  useEffect(() => { if (st.ver && st.aj && !st.d && escritorio) leer(); }, [st.ver, st.aj?.ruta]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!st.ver) return null;
  const arrastrar = (ev: React.PointerEvent) => {
    const caja = ref.current?.parentElement?.getBoundingClientRect();
    if (!caja) return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    const mover = (m: PointerEvent) => setAncho(Math.min(75, Math.max(20, ((m.clientX - caja.left) / caja.width) * 100)));
    const fin = () => { window.removeEventListener("pointermove", mover); window.removeEventListener("pointerup", fin); };
    window.addEventListener("pointermove", mover); window.addEventListener("pointerup", fin);
  };
  return <>
    <div ref={ref} className="min-w-0 shrink-0" style={{ width: `${ancho}%` }}>
      <LectorPlanoCad d={st.d} aj={st.aj} leyendo={leyendo} ajustar={st.ajustar} quitar={st.quitar} onCerrar={() => st.setVer(false)}
                      importar={escritorio ? () => void backend.elegirArchivo({ nombre: "Plano de AutoCAD", extensiones: ["dxf", "dwg"] }).then((r) => r && leer(r)) : undefined} />
    </div>
    <div className="w-[5px] shrink-0 cursor-ew-resize border-x border-[var(--sb-border)] bg-[var(--sb-panel)] hover:bg-[var(--sb-select-ui)]" onPointerDown={arrastrar} />
  </>;
}

/** Silueta de cada caso (rejilla de 24, como los demás iconos): descansos, pasos y lo que lo distingue. */
const SILUETA: Record<FormaEscalera, string> = {
  arranque: "M4 21v-6h4v-4h4V7h9M2 21h8",
  arranque_losa: "M2 18h6v-4h4v-4h4V7h5",
  llegada: "M3 17h8v-4h4V9h4V5h2",
  descansos: "M2 17h7v-4h3V9h3V7h7",
  partido: "M2 18h10M7 18v-3h5v-4h4V7h5M11 18v4",
  dado: "M2 19h11v-9M8 19v-4h1v-4h4V7h8",
  rampa: "M3 20v-4h4v-4h4V8h4V4h5",
};
function IconoForma({ forma }: { forma: FormaEscalera }) {
  return <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"><path d={SILUETA[forma]} /></svg>;
}

/** Tira izquierda: el caso del tramo activo; al cambiarlo conserva pasos, cargas y armado. */
function FormasTramo({ e }: { e: Escalera }) {
  const setForma = useEscaleraStore((s) => s.setForma);
  const actual = formaDe(e);
  return (
    <div className="flex w-[30px] shrink-0 flex-col items-center gap-[3px] border-r border-[var(--sb-border)] bg-[var(--sb-panel)] pt-1.5">
      {FORMAS.map((f) => (
        <button key={f.id} type="button" title={f.nombre} onClick={() => setForma(e.id, f.id)}
                className={`flex h-[24px] w-[24px] items-center justify-center rounded-[3px] ${actual === f.id ? "bg-[var(--sb-brand)] text-white" : "text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)] hover:text-[var(--sb-text)]"}`}>
          <IconoForma forma={f.id} />
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- panel de datos
// Encabezado de cada parte, como los de columnas y albañilería: en negrita, sin mayúsculas
const Titulo = ({ children }: { children: ReactNode }) => <div className="mb-1 mt-3 font-semibold first:mt-0">{children}</div>;
function Fila({ et, ayuda, children }: { et: ReactNode; ayuda?: string; children: ReactNode }) {
  return <label className="flex min-h-[20px] items-center gap-1" title={ayuda}><span className="min-w-0 flex-1 truncate">{et}</span>{children}</label>;
}
/** Medida con dos decimales, todas iguales; el tercero solo si la medida lo tiene (un contrapaso de 0.175), para no esconderlo. */
const m2 = (v: number): string => (Math.abs(v * 100 - Math.round(v * 100)) > 1e-6 ? v.toFixed(3) : v.toFixed(2));
/** Número editable: se aplica al salir o con Enter; fuera de rango vuelve al valor anterior. Si no se tocó, no cambia nada
 *  (el valor mostrado puede estar redondeado). */
function Num({ v, alCambiar, min = 0, max = 99, ancho = 50, vacio }: { v: number; alCambiar: (x: number) => void; min?: number; max?: number; ancho?: number; vacio?: string }) {
  const txt = vacio !== undefined && !v ? "" : m2(v);
  return (
    <input key={v} className="sb-input h-[18px] px-1 text-right text-[10.5px]" style={{ width: ancho }} defaultValue={txt} placeholder={vacio}
           onBlur={(ev) => { if (ev.target.value.trim() === txt) return; const x = parseFloat(ev.target.value.replace(",", ".")); const q = Number.isFinite(x) ? x : vacio !== undefined ? 0 : v; if (q >= min && q <= max && Math.abs(q - v) > 1e-9) alCambiar(q); else ev.target.value = txt; }}
           onKeyDown={(ev) => ev.key === "Enter" && (ev.target as HTMLInputElement).blur()} />
  );
}
const U = ({ children }: { children: ReactNode }) => <span className="w-[34px] shrink-0 text-[var(--sb-text-dim)]">{children}</span>;
function Opciones<T extends string>({ valor, opciones, alElegir }: { valor: T; opciones: [T, string][]; alElegir: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-[3px]">
      {opciones.map(([id, et]) => (
        <button key={id} type="button" onClick={() => alElegir(id)}
                className={`rounded-[3px] border px-1.5 py-[1px] text-[10px] ${valor === id ? "border-[var(--sb-brand)] bg-[var(--sb-brand)] text-white" : "border-[var(--sb-border)] hover:bg-[var(--sb-hover-ui)]"}`}>
          {et}
        </button>
      ))}
    </div>
  );
}

function Casilla({ et, v, alCambiar, ayuda }: { et: string; v: boolean; alCambiar: (v: boolean) => void; ayuda?: string }) {
  return <label className="flex min-h-[20px] items-center gap-1.5" title={ayuda}><input type="checkbox" className="sb-check" checked={v} onChange={(ev) => alCambiar(ev.target.checked)} />{et}</label>;
}

/** Medidas de la cimentación del arranque. */
function PanelCimentacion({ e }: { e: Escalera }) {
  const setApoyo = useEscaleraStore((s) => s.setApoyo);
  const editar = useEscaleraStore((s) => s.editar);
  const a = e.apoyo_inf, set = (c: Partial<ApoyoEscalera>) => setApoyo(e.id, "inf", c);
  return <>
    <Fila et="Ancho del cimiento"><Num v={a.b} min={0.2} max={3} alCambiar={(b) => set({ b, m: a.m ? Math.min(a.m, b) : 0 })} /><U>m</U></Fila>
    <Fila et="Profundidad (NFC)" ayuda="Del piso de arranque al fondo del cimiento"><Num v={a.h} min={0.2} max={4} alCambiar={(h) => set({ h, e: Math.min(a.e, h) })} /><U>m</U></Fila>
    <Fila et="Altura del ciclópeo" ayuda="Vacío: todo de concreto hasta el fondo"><Num v={a.e} max={a.h} vacio="no" alCambiar={(x) => set({ e: x, fijo: true })} /><U>m</U></Fila>
    <Fila et="Ancho del muñón" ayuda="Lo que sube del cimiento al piso, centrado en él; vacío: el del cimiento"><Num v={a.m ?? 0} max={a.b} vacio={fmt2(anchoMunon(a))} alCambiar={(m) => set({ m: m >= a.b ? 0 : m })} /><U>m</U></Fila>
    <Fila et="NPT de arranque"><Num v={e.npt} min={-99} alCambiar={(npt) => editar(e.id, { npt })} /><U>m</U></Fila>
  </>;
}

/** Un extremo del tramo: su descanso (con o sin él, largo, espesor y cómo se parte) y su apoyo con sus medidas. */
const largoDe = (e: Escalera, extremo: "inf" | "sup") => (extremo === "inf" ? e.L1 : e.L2);

function PanelExtremo({ e, extremo }: { e: Escalera; extremo: "inf" | "sup" }) {
  const setApoyo = useEscaleraStore((s) => s.setApoyo);
  const editar = useEscaleraStore((s) => s.editar);
  const inf = extremo === "inf", a = inf ? e.apoyo_inf : e.apoyo_sup, largo = inf ? e.L1 : e.L2, esp = (inf ? e.t1 : e.t2) ?? 0, lp = (inf ? e.Lp1 : e.Lp2) ?? 0;
  const set = (c: Partial<ApoyoEscalera>) => setApoyo(e.id, extremo, c), cambia = (c: Partial<Escalera>) => editar(e.id, c);
  const validos = apoyosValidos(e, extremo), quiebre = e.quiebre ?? "losa", partido = inf ? quiebre !== "losa" : !!e.partido_sup;
  // Escalera de dos tramos: el inferior de este puede ser el descanso superior de otro; el superior, el de uno que sale de él
  const todos = useEscaleraStore((s) => s.escaleras);
  const bases = inf ? tramosBase(e, todos) : [], base = inf && e.sobre ? todos.find((q) => q.id === e.sobre) : undefined;
  const sigue = !inf ? todos.find((q) => q.sobre === e.id) : undefined;
  const nombre = (q: Escalera) => q.nombre || q.id;
  const comun = (bases.length > 0 || base) && (
    <Fila et="Descanso común" ayuda="Sale del descanso superior de otro tramo: lo comparte con su espesor y su apoyo, sube en sentido contrario y se dibujan juntos">
      <select className="sb-input h-[18px] w-[118px] px-0.5 text-[10.5px]" value={e.sobre ?? ""} onChange={(ev) => cambia({ sobre: ev.target.value || undefined, ...(ev.target.value ? {} : { L1: 0 }) })}>
        <option value="">No</option>
        {[...(base ? [base] : []), ...bases.filter((q) => q.id !== base?.id)].map((q) => <option key={q.id} value={q.id}>{nombre(q)}</option>)}
      </select>
    </Fila>
  );
  if (base) return (
    <>
      <Titulo>Extremo inferior<span className="font-normal text-[var(--sb-text-dim)]"> · descanso de {nombre(base)}</span></Titulo>
      {comun}
    </>
  );
  return (
    <>
      <Titulo>{inf ? "Extremo inferior" : "Extremo superior"}{sigue ? <span className="font-normal text-[var(--sb-text-dim)]"> · común con {nombre(sigue)}</span> : null}</Titulo>
      {comun}
      <Fila et="Descanso" ayuda={inf ? "De la cara de su apoyo al primer contrapaso" : "Del último contrapaso a la cara de su apoyo"}>
        <input type="checkbox" className="sb-check" checked={largo > 0} title={largo > 0 ? "Quitar el descanso" : "Poner un descanso"}
               onChange={(ev) => cambia(inf ? { L1: ev.target.checked ? 1.20 : 0, quiebre: "losa" } : { L2: ev.target.checked ? 1.20 : 0 })} />
        {/* Sin descanso no se muestra nada: queda el hueco del campo y su unidad, para que la casilla no salte */}
        {largo > 0 ? <><Num key={`${e.id}${extremo}`} v={largo} min={0.3} max={6} alCambiar={(x) => cambia(inf ? { L1: x } : { L2: x })} /><U>m</U></> : <span className="w-[88px] shrink-0" />}
      </Fila>
      {largo > 0 && <>
        <Fila et="Espesor" ayuda="Vacío: el de la garganta"><Num v={esp} max={0.6} vacio={fmt2(e.t)} alCambiar={(x) => cambia(inf ? { t1: x } : { t2: x })} /><U>m</U></Fila>
        {inf ? (
          <Fila et="Arranque" ayuda="En la misma losa; descanso partido: el primer contrapaso es su sobreespesor; con dado: además baja hasta el fondo del descanso">
            <select className="sb-input h-[18px] w-[118px] px-0.5 text-[10.5px]" value={quiebre} onChange={(ev) => cambia({ quiebre: ev.target.value as Escalera["quiebre"] })}>
              <option value="losa">En la losa</option><option value="partido">Partido</option><option value="dado">Partido con dado</option>
            </select>
          </Fila>
        ) : <Casilla et="Descanso partido" v={partido} ayuda="Sobreespesor de un contrapaso del lado del apoyo" alCambiar={(v) => cambia({ partido_sup: v })} />}
        {partido && <Fila et="Largo del sobreespesor"><Num v={lp} max={largo} vacio={fmt2(largo / 2)} alCambiar={(x) => cambia(inf ? { Lp1: x } : { Lp2: x })} /><U>m</U></Fila>}
        {inf && quiebre === "dado" && <Fila et="Ancho del dado"><Num v={e.b_dado ?? 0.25} min={0.15} max={1} alCambiar={(b_dado) => cambia({ b_dado })} /><U>m</U></Fila>}
      </>}
      <div className="mb-[3px] mt-1.5 text-[var(--sb-text-dim)]">Apoyo</div>
      <Opciones<TipoApoyo> valor={a.tipo} opciones={validos.map((t) => [t, NOMBRE_APOYO[t]])} alElegir={(t) => set({ m: 0, muro: false, invertida: false, ...APOYO_DEFECTO[t] })} />
      <div className="mt-1">
        {a.tipo === "cimiento" && <PanelCimentacion e={e} />}
        {(a.tipo === "muro" || a.tipo === "placa" || a.tipo === "junta") && <Fila et={a.tipo === "muro" ? "Espesor del muro" : "Espesor de la placa"}><Num v={a.b} min={0.08} max={1} alCambiar={(b) => set({ b })} /><U>m</U></Fila>}
        {a.tipo === "junta" && <>
          <Fila et="Espesor del tabique" ayuda="Tabique bajo el descanso: lo apoya, porque está aislado de la placa"><Num v={a.h} min={0.08} max={0.5} alCambiar={(h) => set({ h })} /><U>m</U></Fila>
          <Fila et="Distancia a la rampa" ayuda="Del borde del descanso, junto a la rampa, a la cara del tabique"><Num v={a.e} max={3} alCambiar={(x) => set({ e: x })} /><U>m</U></Fila>
        </>}
        {a.tipo === "viga" && <>
          <Fila et="Ancho de la viga"><Num v={a.b} min={0.1} max={1.5} alCambiar={(b) => set({ b })} /><U>m</U></Fila>
          <Fila et="Peralte de la viga"><Num v={a.h} min={0.15} max={1.5} alCambiar={(h) => set({ h })} /><U>m</U></Fila>
          <Fila et="Losa que sigue" ayuda="Espesor de la losa al otro lado de la viga, donde se ancla el acero; vacío: no hay"><Num v={a.e} max={0.6} vacio="no" alCambiar={(x) => set({ e: x, ...(x > 0 ? { muro: false } : {}) })} /><U>m</U></Fila>
          {a.e <= 0 && <Casilla et="Dentro de un muro" v={!!a.muro} ayuda="Ladrillo arriba y abajo de la viga" alCambiar={(muro) => set({ muro, ...(muro ? { invertida: false } : {}) })} />}
          {a.e <= 0 && largoDe(e, extremo) > 0 && <Casilla et="Viga invertida" v={!!a.invertida} ayuda="La viga sube sobre el descanso: su fondo al nivel del fondo del descanso" alCambiar={(invertida) => set({ invertida, ...(invertida ? { muro: false } : {}) })} />}
        </>}
        {a.tipo === "losa" && <Fila et="Espesor de la losa"><Num v={a.h} min={0.1} max={0.6} alCambiar={(h) => set({ h })} /><U>m</U></Fila>}
      </div>
    </>
  );
}

/** Una capa del armado: el diámetro y la separación del diseño, o los fijados a mano (en negrita). */
function FilaArmado({ e, clave, et, malla, diametros }: { e: Escalera; clave: "inf" | "sup" | "desc" | "dsup" | "temp"; et: string; malla: MallaEscalera | null | undefined; diametros: string[] }) {
  const fijar = useEscaleraStore((s) => s.fijarArmado);
  const fijo = e.armado[clave];
  const d = fijo?.d ?? malla?.d ?? "", s = fijo?.s ?? malla?.s ?? 0.25;
  return (
    <Fila et={et} ayuda="Automático: el del diseño. Al elegir un diámetro o una separación queda fijado a mano">
      {/* El diámetro entra completo (Ø1/2"); lo fijado se distingue por la negrita y, en la lista, por su grupo */}
      <select className={`sb-input h-[18px] w-[72px] px-0.5 text-[10.5px] ${fijo ? "font-semibold" : ""}`} value={fijo ? d : ""}
              onChange={(ev) => fijar(e.id, clave, ev.target.value ? { d: ev.target.value, s } : null)}>
        <optgroup label="Automático"><option value="">{malla ? `Ø${malla.d}` : "auto"}</option></optgroup>
        <optgroup label="Fijo">{diametros.map((q) => <option key={q} value={q}>Ø{q}</option>)}</optgroup>
      </select>
      <span>@</span>
      <select className={`sb-input h-[18px] w-[56px] px-0.5 text-[10.5px] ${fijo ? "font-semibold" : ""}`} value={s} disabled={!d}
              onChange={(ev) => fijar(e.id, clave, { d, s: Number(ev.target.value) })}>
        {SEPARACIONES.map((q) => <option key={q} value={q}>{q.toFixed(3).replace(/0$/, "").replace(/^0/, "")}</option>)}
      </select>
    </Fila>
  );
}

/** Pestañas del panel: los datos del tramo (geometría, apoyos y cargas) y su armado con las verificaciones. */
type PestanaEscalera = "datos" | "armado";
const PESTANAS_PANEL: { id: PestanaEscalera; titulo: string }[] = [{ id: "datos", titulo: "Datos" }, { id: "armado", titulo: "Armado" }];

function PanelEscalera({ e, r }: { e: Escalera; r: ResultadoEscalera | null }) {
  const [pestana, setPestana] = useState<PestanaEscalera>("datos");
  const editar = useEscaleraStore((s) => s.editar);
  const fijar = useEscaleraStore((s) => s.fijarArmado);
  const config = useEscaleraStore((s) => s.config);
  const set = (c: Partial<Escalera>) => editar(e.id, c);
  const cp = e.H / e.n;
  const ok = r && !r.error ? r : null;
  // Con el armado uniforme, el tramo que gobierna el acero inferior (si es otro)
  const gobierna = useEscaleraStore((s) => { const id = ok?.uniforme?.inf; return id && id !== e.id && !ok?.inferior.malla?.fijo ? s.escaleras.find((q) => q.id === id)?.nombre ?? id : null; });
  // Signo según el resultado: ≤ si cumple, > si no
  const cmp = (v: number, lim: number, d = 2) => `${d === 2 ? fmt2(v) : v.toFixed(d)} ${v <= lim + 1e-9 ? "≤" : ">"}`;
  const verificaciones: [string, string, number][] = ok ? [
    ["Flexión M⁺", `${cmp(ok.analisis.Mpos, ok.inferior.phi_mn)} ${fmt2(ok.inferior.phi_mn)} tonf·m`, ok.inferior.dc],
    ...(() => { const m = Math.max(ok.analisis.Mneg_i, ok.analisis.Mneg_s); return [["Flexión M⁻", `${cmp(m, ok.superior.phi_mn)} ${fmt2(ok.superior.phi_mn)} tonf·m`, ok.superior.dc] as [string, string, number]]; })(),
    ...(ok.descanso_sup ? [["Descanso M⁻", `${cmp(ok.descanso_sup.mu, ok.descanso_sup.phi_mn)} ${fmt2(ok.descanso_sup.phi_mn)} tonf·m`, ok.descanso_sup.dc] as [string, string, number]] : []),
    ...(ok.descanso ? [["Descanso", `${cmp(ok.descanso.mu, ok.descanso.phi_mn)} ${fmt2(ok.descanso.phi_mn)} tonf·m`, ok.descanso.dc] as [string, string, number]] : []),
    ...(() => { const c = ok.corte.inf.dc >= ok.corte.sup.dc ? ok.corte.inf : ok.corte.sup, vc = c.phi_vc ?? ok.corte.phi_vc;
      return [["Corte", `${cmp(c.vu, vc)} ${fmt2(vc)} tonf`, ok.corte.dc] as [string, string, number]]; })(),
    ...(ok.deflexion ? [["Deflexión", `${cmp(ok.deflexion.total, ok.deflexion.limite_total, 1)} L/${ok.deflexion.denominador_total} = ${ok.deflexion.limite_total.toFixed(1)} mm`, ok.deflexion.dc] as [string, string, number]] : []),
    ...(ok.cimiento ? [["Cimiento", `σ = ${cmp(ok.cimiento.sigma, ok.cimiento.qadm)} ${fmt2(ok.cimiento.qadm)} kgf/cm²`, ok.cimiento.dc] as [string, string, number]] : []),
  ] : [];
  const arranqueCimiento = e.apoyo_inf.tipo === "cimiento" && e.L1 <= 0;
  return (
    <div className="flex w-[262px] shrink-0 flex-col border-l border-[var(--sb-border)] bg-[var(--sb-bg)] text-[10.5px]">
      {/* Pestañas como las de columnas y placas: los datos del tramo y su armado */}
      <div className="flex h-[22px] shrink-0 items-end gap-[2px] border-b border-[var(--sb-border)] bg-[var(--sb-panel)] pl-2 text-[10px]">
        {PESTANAS_PANEL.map((q) => (
          <button key={q.id} type="button" onClick={() => setPestana(q.id)}
                  className={`h-[19px] shrink-0 rounded-t-[3px] border border-b-0 px-2 ${pestana === q.id ? "border-[var(--sb-border)] bg-[var(--sb-bg)]" : "border-transparent text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>
            {q.titulo}
          </button>
        ))}
      </div>
      <div className="sb-scroll min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
      {pestana === "datos" ? <>
      <Titulo>Tramo</Titulo>
      <Fila et="Nombre"><input key={e.id + e.nombre} className="sb-input h-[18px] w-[120px] px-1 text-[10.5px]" defaultValue={e.nombre} onBlur={(ev) => ev.target.value.trim() !== e.nombre && set({ nombre: ev.target.value.trim() })} /></Fila>
      <Fila et="Piso"><input key={e.id + e.nivel} className="sb-input h-[18px] w-[120px] px-1 text-[10.5px]" defaultValue={e.nivel} placeholder="1ER PISO" onBlur={(ev) => ev.target.value.trim() !== e.nivel && set({ nivel: ev.target.value.trim() })} /></Fila>
      <Fila et="Sube hacia" ayuda={e.sobre ? "Al contrario del tramo de cuyo descanso sale" : undefined}>
        {e.sobre ? <span className="text-[var(--sb-text-dim)]">{e.sentido === 1 ? "Derecha" : "Izquierda"}</span>
          : <Opciones<"1" | "-1"> valor={String(e.sentido) as "1" | "-1"} opciones={[["-1", "Izquierda"], ["1", "Derecha"]]} alElegir={(v) => set({ sentido: v === "1" ? 1 : -1 })} />}
      </Fila>

      <Titulo>Rampa</Titulo>
      <Fila et="Contrapasos" ayuda="Al cambiar el número se mantiene el contrapaso: cambia la altura">
        <BotonHerramienta titulo="Un contrapaso menos" marco deshabilitado={e.n <= (e.L1 > 0 && (e.quiebre ?? "losa") !== "losa" ? 3 : 2)} onClick={() => set({ n: e.n - 1, H: Math.round(cp * (e.n - 1) * 1000) / 1000 })}><Minus size={10} /></BotonHerramienta>
        <span className="w-[22px] text-center font-semibold">{e.n}</span>
        <BotonHerramienta titulo="Un contrapaso más" marco deshabilitado={e.n >= 30} onClick={() => set({ n: e.n + 1, H: Math.round(cp * (e.n + 1) * 1000) / 1000 })}><Plus size={10} /></BotonHerramienta>
        <U> </U>
      </Fila>
      <Fila et={<>Altura <span className="text-[var(--sb-text-dim)]">· cp = {m2(cp)}</span></>} ayuda="Altura que sube el tramo: n contrapasos"><Num v={e.H} min={0.2} max={8} alCambiar={(H) => set({ H })} /><U>m</U></Fila>
      <Fila et="Paso"><Num v={e.p} min={0.15} max={0.5} alCambiar={(p) => set({ p })} /><U>m</U></Fila>
      <Fila et="Garganta" ayuda="Espesor de la losa de la rampa"><Num v={e.t} min={0.08} max={0.5} alCambiar={(t) => set({ t })} /><U>m</U></Fila>
      <Fila et="Ancho" ayuda="Ancho de la escalera, para el 3D; el diseño es por metro"><Num v={e.ancho ?? ANCHO_ESCALERA} min={0.6} max={6} alCambiar={(ancho) => set({ ancho })} /><U>m</U></Fila>
      <PanelExtremo e={e} extremo="inf" />
      <PanelExtremo e={e} extremo="sup" />

      <Titulo>Cargas</Titulo>
      <Fila et="Piso terminado (CM)" ayuda="Carga muerta además del peso propio, que metra el programa"><Num v={e.cm} max={2} alCambiar={(cm) => set({ cm })} /><U>tonf/m²</U></Fila>
      <Fila et="Sobrecarga (CV)"><Num v={e.cv} max={2} alCambiar={(cv) => set({ cv })} /><U>tonf/m²</U></Fila>
      <Fila et="Espesor del acabado" ayuda="Piso terminado sobre la losa de llegada o de arranque, en el dibujo; vacío: no se dibuja"><Num v={e.acabado ?? 0} max={0.2} vacio="no" alCambiar={(acabado) => set({ acabado })} /><U>m</U></Fila>
      </> : <>

      <Titulo>Armado{gobierna ? <span className="font-normal text-[var(--sb-text-dim)]"> · gobierna {gobierna}</span> : null}</Titulo>
      <FilaArmado e={e} clave="inf" et="Inferior" malla={ok?.inferior.malla} diametros={config.diametros} />
      <FilaArmado e={e} clave="sup" et="Superior" malla={ok?.superior.malla} diametros={config.diametros} />
      {ok?.descanso_sup && <FilaArmado e={e} clave="dsup" et="Superior descanso" malla={ok.descanso_sup.malla} diametros={config.diametros} />}
      {ok?.descanso && <FilaArmado e={e} clave="desc" et="Inferior descanso" malla={ok.descanso.malla} diametros={config.diametros} />}
      <FilaArmado e={e} clave="temp" et="Transversal" malla={ok?.transversal.malla} diametros={config.diametros} />
      <Fila et="Superior en la rampa" ayuda="Corrido, o bastones de hipotenusa / 3.5 desde cada extremo">
        <Opciones<"corrido" | "bastones"> valor={superiorDe(e, config)} opciones={[["corrido", "Corrido"], ["bastones", "Bastones"]]} alElegir={(superior) => set({ superior })} />
      </Fila>
      <Fila et="Anclaje" ayuda="Lo que sigue cada barra después de cruzarse en un quiebre o al entrar en una losa; vacío: su longitud de desarrollo">
        <Num v={e.armado.anclaje ?? 0} max={1.5} vacio={ok ? `${fmt2(ok.anclaje.inf)} / ${fmt2(ok.anclaje.sup)}` : "auto"} ancho={78} alCambiar={(x) => fijar(e.id, "anclaje", x > 0 ? x : null)} /><U>m</U>
      </Fila>
      {arranqueCimiento && <Fila et="Patas en el cimiento" ayuda="Hasta dónde bajan las barras desde el piso; vacío: lo que completa su anclaje"><Num v={e.armado.pata ?? 0} max={e.apoyo_inf.h} vacio={ok?.anclaje?.pata ? fmt2(ok.anclaje.pata) : "auto"} alCambiar={(x) => fijar(e.id, "pata", x > 0 ? x : null)} /><U>m</U></Fila>}

      <Titulo>Verificaciones</Titulo>
      {!r && <div className="text-[var(--sb-text-dim)]">Sin diseñar.</div>}
      {r?.error && <div className="text-[var(--sb-fail)]">{r.error}</div>}
      {verificaciones.map(([nombre, texto, dc]) => (
        <div key={nombre} className="flex min-h-[18px] items-baseline gap-1" title={texto}>
          <span className="w-[62px] shrink-0">{nombre}</span>
          <span className="min-w-0 flex-1 truncate text-[var(--sb-text-dim)]">{texto}</span>
          <span className={`shrink-0 font-semibold ${dc <= 1 + 1e-9 ? "text-[var(--sb-ok)]" : "text-[var(--sb-fail)]"}`}>{fmt2(Math.min(dc, 9.99))}</span>
        </div>
      ))}
      {ok?.fallas.map((f) => <div key={f} className="mt-1 text-[var(--sb-fail)]">{f}</div>)}
      </>}
      </div>
    </div>
  );
}

/** Barra inferior: tramo activo (con su D/C), anterior / siguiente, nuevo, duplicar, eliminar, memoria y parámetros. */
export function BarraEscalera() {
  const st = useEscaleraStore(useShallow((q) => ({ escaleras: q.escaleras, config: q.config, resultado: q.resultado, firma: q.firma, activa: q.activa, setActiva: q.setActiva, agregar: q.agregar, agregarPar: q.agregarPar, duplicar: q.duplicar, eliminar: q.eliminar })));
  const { e, r } = escaleraActiva(st);
  const res = resultadoVigente(st)?.escaleras;
  const [menu, setMenu] = useState(false);
  const verCad = useEscaleraStore((s) => s.verCad), setVerCad = useEscaleraStore((s) => s.setVerCad);
  const ids = st.escaleras.map((q) => q.id);
  const mover = (d: 1 | -1) => { const sig = ids[(ids.indexOf(e?.id ?? "") + d + ids.length) % ids.length]; if (sig) st.setActiva(sig); };
  const estado = (id: string) => { const q = res?.[id]; return q ? `   ${q.cumple ? "OK" : "✕"} ${fmt2(Math.min(q.dc, 9.99))}` : ""; };
  return (
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      {/* Ancho según el tramo más largo: su D/C entra completo, con dos decimales como en la barra */}
      <select className="sb-input h-[18px] min-w-[170px] max-w-[300px] shrink-0 text-[10.5px]" value={e?.id ?? ""} onChange={(ev) => st.setActiva(ev.target.value)}>
        {st.escaleras.map((q) => <option key={q.id} value={q.id}>{q.nombre || q.id}{q.nivel ? ` · ${q.nivel}` : ""}{estado(q.id)}</option>)}
      </select>
      <BotonHerramienta titulo="Tramo anterior" onClick={() => mover(-1)}><ChevronLeft size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Tramo siguiente" onClick={() => mover(1)}><ChevronRight size={12} /></BotonHerramienta>
      <Separador />
      <div className="relative">
        <BotonHerramienta titulo="Nuevo tramo" onClick={() => setMenu(!menu)}><Plus size={12} /></BotonHerramienta>
        {menu && <ListaMenu className="bottom-full left-0" onElegir={() => setMenu(false)} items={[...FORMAS.map((f) => ({ etiqueta: f.nombre, accion: () => st.agregar(f.id) })), { etiqueta: "Dos tramos con descanso común", accion: () => st.agregarPar() }]} />}
      </div>
      <BotonHerramienta titulo="Duplicar el tramo" deshabilitado={!e} onClick={() => e && st.duplicar(e.id)}><Copy size={11} /></BotonHerramienta>
      <BotonHerramienta titulo="Eliminar el tramo" deshabilitado={!e || st.escaleras.length < 2} onClick={() => e && st.eliminar(e.id)}><Trash2 size={11} /></BotonHerramienta>
      <Separador />
      <button type="button" className={`sb-btn h-[18px] px-1.5 ${verCad ? "bg-[var(--sb-select-ui)]" : ""}`} title="Plano de AutoCAD de referencia, al lado del detalle" onClick={() => setVerCad(!verCad)}>Plano de referencia</button>
      {e && r && !r.error && (
        <span className="ml-1 text-[10px] text-[var(--sb-text-dim)]">
          L = {fmt2(r.analisis.L)} m · Mu = {fmt2(r.analisis.Mpos)} tonf·m · inf. {r.inferior.malla?.texto ?? "—"} · sup. {r.superior.malla?.texto ?? "—"} · transv. {r.transversal.malla?.texto ?? "—"} · D/C {fmt2(Math.min(r.dc, 9.99))} · {r.cumple ? "Cumple" : "No cumple"}
        </span>
      )}
    </div>
  );
}
