// Diseñador de columnas con una sección dibujada: el editor a la izquierda y, a la derecha, sus cargas a mano y los mismos
// diagramas de las columnas del modelo. Solo interacción y cortante por capacidad con su resistencia. Una columna del modelo de
// sección no típica («P») se ve aquí mismo, con las cargas de ETABS, su elevación y sus verificaciones.
import { useEffect, useMemo, useRef, useState } from "react";
import { fmt2, leerNumero } from "../../lib/geometria";
import { CASOS_CARGA, hayForma } from "../../lib/seccionColumna";
import { useBeamStore } from "../../store/useBeamStore";
import { estadoColumna, useColumnStore, type PestanaColumna } from "../../store/useColumnStore";
import { estadoSeccion, useSeccionColumnaStore, type PestanaSeccionColumna } from "../../store/useSeccionColumnaStore";
import type { CampoCarga, DatosSeccionColumna, ResultadoSeccionColumna } from "../../types/seccionColumnaDTO";
import { Cargando } from "../ui/Cargando";
import { Divisor, PestanaPlegada, useDivision } from "../ui/DivisionPaneles";
import { HostFlotantes, type Anfitrion } from "../ui/Flotante";
import {
  BloqueTablas, Columnas, ColumnaView, ElevacionColumna, Eleccion, InteraccionColumna, Nota, PMColumna, PROPORCION_PM, TABLA, TablaAportes, TablaVerificaciones, Td, Th, textoCapacidad, type DatosInteraccion,
} from "./ColumnaView";
import { direccionCorte, sismoDe } from "../../lib/planoColumna";
import { DiagramaPMDiseno, useTamano } from "./graficosComunes";
import { LienzoSeccionColumna } from "./LienzoSeccionColumna";

const extremo = (e: "inf" | "sup") => (e === "inf" ? "Bottom" : "Top");
const CAMPOS: [CampoCarga, string][] = [["P", "P"], ["M33", "M33"], ["M22", "M22"], ["V2", "V2"], ["V3", "V3"]];

/** Valor del modelo en gris; lo escrito manda, en negrita, y al borrarlo vuelve el del modelo. */
function CampoModelo({ modelo, escrito, texto = fmt2, min, className, etiqueta, alCambiar }: {
  modelo: number; escrito?: number; texto?: (v: number) => string; min?: number; className: string; etiqueta: string; alCambiar: (v?: number) => void;
}) {
  const v0 = escrito === undefined ? "" : texto(escrito);
  return (
    <input className={`sb-input px-1 text-center font-semibold tabular-nums placeholder:font-normal ${className}`} aria-label={etiqueta} placeholder={texto(modelo)} defaultValue={v0} key={`${v0}|${modelo}`}
           title={escrito === undefined ? "Del modelo" : `Del modelo: ${texto(modelo)}`} onFocus={(e) => e.target.select()} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
           onBlur={(e) => {
             const t = e.target.value.trim(), n = t ? leerNumero(t, escrito ?? modelo, min === undefined ? undefined : { min }) : undefined;
             // El mismo valor del modelo, sin nada escrito, no es un cambio
             const igual = n === undefined ? escrito === undefined : Math.abs(n - (escrito ?? modelo)) < 0.005;
             if (igual) e.target.value = v0; else alCambiar(n);
           }} />
  );
}

/** Fuerzas de servicio a mano y las combinaciones que arma el motor con ellas. */
function CargasSeccion({ d, r }: { d: DatosSeccionColumna; r?: ResultadoSeccionColumna }) {
  const quitarEjemplo = useSeccionColumnaStore((s) => s.quitarEjemplo), setCarga = useSeccionColumnaStore((s) => s.setCarga), setDatos = useSeccionColumnaStore((s) => s.setDatos);
  const [ext, setExt] = useState<"inf" | "sup">("inf"), m = d.delModelo;
  const combos = r?.combinaciones[ext] ?? [], filas = combos.filter((k, i) => combos.findIndex((q) => q.etiqueta === k.etiqueta) === i);
  return (
    <div className="sb-scroll h-full overflow-auto p-2 text-[10.5px]">
      <BloqueTablas>
        <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="flex items-center gap-1" title="Altura libre, para el cortante por capacidad"><span className="text-[var(--sb-text-dim)]">hn (m)</span>
            {m ? <CampoModelo className="w-[50px]" etiqueta="hn (m)" modelo={m.hn} escrito={d.hn === m.hn ? undefined : d.hn} min={0.3} alCambiar={(hn) => setDatos({ hn })} />
              : <input className="sb-input w-[50px] px-1 text-center tabular-nums" defaultValue={d.hn} key={`hn${d.hn}`} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                       onBlur={(e) => { const v = leerNumero(e.target.value, d.hn, { min: 0.3 }); e.target.value = String(v); if (v !== d.hn) setDatos({ hn: v }); }} />}
          </label>
          <div className="flex-1" />
          <Eleccion valor={ext} opciones={[["inf", "Bottom"], ["sup", "Top"]]} onCambio={setExt} />
        </div>
        <div className="mb-1 flex items-center gap-2">
          <span className="font-semibold">Cargas de servicio (tonf, tonf·m; P compresión +)</span>
          {d.cargasEjemplo && hayForma(d.seccion) && <><span className="text-[var(--sb-label-orange)]">en gris, de ejemplo</span><button type="button" className="sb-btn h-[18px] px-1.5" title="Pone en cero las cargas de ejemplo" onClick={quitarEjemplo}>Quitar</button></>}
        </div>
        <table className={TABLA}>
          <Columnas n={5} primera={25} />
          <thead><tr><Th izq>Caso</Th>{CAMPOS.map(([k, t]) => <Th key={k}>{t}</Th>)}</tr></thead>
          <tbody>{[...CASOS_CARGA, ...(d.cargas.inf.SZ || d.cargas.sup.SZ ? ["SZ" as const] : [])].map((c) => (
            <tr key={c}><Td izq fuerte>{c}</Td>
              {CAMPOS.map(([k, t]) => {
                const v = d.cargas[ext][c]?.[k] ?? 0;
                if (m) return <Td key={k}><CampoModelo key={ext} className="w-full max-w-[84px]" etiqueta={`${c} ${t}`} modelo={m.cargas[ext][c]?.[k] ?? 0} escrito={d.escritas?.includes(`${ext}.${c}.${k}`) ? v : undefined} alCambiar={(n) => setCarga(ext, c, k, n)} /></Td>;
                const ejemplo = d.cargasEjemplo && !d.escritas?.includes(`${ext}.${c}.${k}`);
                return (
                  <Td key={k}><input className={`sb-input w-full max-w-[84px] px-1 text-center tabular-nums ${ejemplo ? "text-[var(--sb-text-dim)] opacity-70" : ""}`} aria-label={`${c} ${t}`} defaultValue={fmt2(v)} key={`${ext}${v}`}
                                     onFocus={(e) => e.target.select()} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                                     onBlur={(e) => { const n = leerNumero(e.target.value, v); if (Math.abs(n - v) < 0.005) e.target.value = fmt2(v); else setCarga(ext, c, k, n); }} /></Td>
                );
              })}
            </tr>
          ))}</tbody>
        </table>
        {filas.length > 0 && (
          <div className="mt-4">
            <div className="mb-1 font-semibold">Combinaciones (E.060 9.2)</div>
            <table className={TABLA}>
              <Columnas n={5} primera={25} />
              <thead><tr><Th izq>Combinación</Th><Th>Pu</Th><Th>Mu33</Th><Th>Mu22</Th><Th>Vu2</Th><Th>Vu3</Th></tr></thead>
              <tbody>{filas.map((k) => <tr key={k.etiqueta}><Td izq>{k.etiqueta}</Td><Td>{fmt2(k.P)}</Td><Td>{fmt2(k.My)}</Td><Td>{fmt2(k.Mx)}</Td><Td>{fmt2(k.Vx)}</Td><Td>{fmt2(k.Vy)}</Td></tr>)}</tbody>
            </table>
          </div>
        )}
        {r && !filas.length && <div className="mt-3 text-[var(--sb-text-dim)]">Sin fuerzas en {extremo(ext)}: este extremo no se verifica.</div>}
      </BloqueTablas>
    </div>
  );
}

/** Separación de estribos fuera de Lo: vacía, la que propone el programa. */
function SeparacionEstribos({ d, r }: { d: DatosSeccionColumna; r: ResultadoSeccionColumna }) {
  const setDatos = useSeccionColumnaStore((s) => s.setDatos), e = r.estribos;
  if (!e.s) return <div className="mb-3 text-[var(--sb-fail)]">Sin estribos: solo resiste el concreto.</div>;
  const pasa = e.s > e.s_max + 1e-6;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-1.5">
      <label className="flex items-center gap-1.5" title="Separación fuera de Lo; vacía, la automática">Estribos {d.seccion.estribo} @
        <input className="sb-input w-[50px] px-1 text-center font-semibold tabular-nums placeholder:font-normal" aria-label="Separación de estribos (cm)" placeholder={String(+(e.auto ? e.s : e.s_max).toFixed(1))} defaultValue={d.s ?? ""} key={`s${d.s ?? ""}`}
               onKeyDown={(k) => { if (k.key === "Enter") k.currentTarget.blur(); }}
               onBlur={(k) => { const v = k.target.value.trim() ? leerNumero(k.target.value, d.s ?? 0, { min: 2.5, max: 100 }) || undefined : undefined; k.target.value = v ? String(v) : ""; if (v !== d.s) setDatos({ s: v }); }} />
        cm</label>
      <span className={pasa ? "text-[var(--sb-fail)]" : "text-[var(--sb-text-dim)]"}>{e.auto ? `automática${e.rige === "Vud" ? ", por cortante" : ""} · ` : ""}máx. {+e.s_max.toFixed(1)} cm (E.060 {e.articulo})</span>
    </div>
  );
}

/** Momentos nominales y probables al Pu de cada combinación, sobre el diagrama nominal, y el cortante por capacidad con ϕVn. */
function CortanteSeccion({ d: datos, r }: { d: DatosSeccionColumna; r: ResultadoSeccionColumna }) {
  const [ref, { w }] = useTamano<HTMLDivElement>();
  const dos = Object.keys(r.combinaciones).length > 1;
  const curva = (dir: "X" | "Y") => {
    const eje = dir === "X" ? "y" as const : "x" as const, dg = r.diagramas[eje].nominal, m = dir === "X" ? "My = M33" : "Mx = M22";
    return <DiagramaPMDiseno M={dg.M} P={dg.P} titulo={`Pn-M${eje.toUpperCase()}`} subtitulo={`NOMINAL · SISMO ${sismoDe(dir, r.ejes_cruzados)}`} etM={`${m} (tonf·m)`} leyenda={["Pn - Mn", "Mn a Pu"]}
                             puntos={r.cortante[dir].filas.map((f) => ({ clave: `${f.extremo}${f.combinacion}`, M: f.Mn * f.lado, P: f.Pu, dc: 0,
                               texto: `${f.combinacion}${dos ? ` (${extremo(f.extremo)})` : ""}: Pu = ${fmt2(f.Pu)} tonf · Mn = ${fmt2(f.Mn)} · Mpr = ${fmt2(f.Mpr)} tonf·m` }))} />;
  };
  return (
    <div ref={ref} className="sb-scroll h-full overflow-auto text-[10.5px]">
      <div className="flex border-b border-[var(--sb-border)]" style={{ height: Math.max(170, Math.min(330, (PROPORCION_PM * w) / 2)) }}>
        <div className="min-w-0 flex-1">{curva("X")}</div>
        <div className="min-w-0 flex-1 border-l border-[var(--sb-border)]">{curva("Y")}</div>
      </div>
      <div className="p-2">
        <BloqueTablas>
          <SeparacionEstribos d={datos} r={r} />
          {(["X", "Y"] as const).map((d) => {
            const c = r.cortante[d];
            return (
              <div key={d} className="mb-4">
                <div className="mb-1 font-semibold">Dirección {direccionCorte(d, r.ejes_cruzados)} · {textoCapacidad(c.sistema, r.mpr_por_fy)}</div>
                <Nota>
                  Vud = {fmt2(c.Vud)} tonf · ϕVn = {fmt2(c.phiVn)} tonf · D/C máx = <span className={c.dc > 1 ? "text-[var(--sb-fail)]" : ""}>{fmt2(c.dc)}</span> · Pu asociado = {fmt2(c.Pu)} tonf · hn = {fmt2(r.hn)} m
                </Nota>
                <table className={TABLA}>
                  <thead><tr><Th izq>Combinación</Th>{dos && <Th>Extremo</Th>}<Th>Pu</Th><Th>Mn</Th><Th>Mpr</Th><Th>{c.capacidad ? "2Mpr/hn" : "2Mn/hn"}</Th><Th>Vu</Th>{!c.capacidad && <Th>Vu (2.5S)</Th>}<Th>Vud</Th><Th>ϕVn</Th><Th>D/C</Th></tr></thead>
                  <tbody>{c.filas.map((f) => (
                    <tr key={`${f.extremo}${f.combinacion}`}><Td izq>{f.combinacion}</Td>{dos && <Td>{extremo(f.extremo)}</Td>}<Td>{fmt2(f.Pu)}</Td><Td>{fmt2(f.Mn)}</Td><Td>{fmt2(f.Mpr)}</Td><Td>{fmt2(f.Vn)}</Td><Td>{fmt2(f.Vu)}</Td>
                      {!c.capacidad && <Td>{fmt2(f.V25)}</Td>}<Td fuerte={Math.abs(f.Vud - c.Vud) < 1e-6}>{fmt2(f.Vud)}</Td><Td>{fmt2(f.phiVn)}</Td><Td mal={f.dc > 1} fuerte={Math.abs(f.dc - c.dc) < 1e-6}>{f.dc.toFixed(3)}</Td></tr>
                  ))}</tbody>
                </table>
                <TablaAportes aportes={c.aportes} />
              </div>
            );
          })}
        </BloqueTablas>
      </div>
    </div>
  );
}

type Pestana = PestanaSeccionColumna | PestanaColumna;
const PESTANAS: { id: Pestana; titulo: string; modelo?: boolean }[] = [
  { id: "cargas", titulo: "Cargas" }, { id: "pm", titulo: "P-M" }, { id: "mxmy", titulo: "P-M-M" }, { id: "cortante", titulo: "Cortante" },
  { id: "elevacion", titulo: "Elevación", modelo: true }, { id: "verificaciones", titulo: "Verificaciones", modelo: true },
];

function SeccionColumna({ id, d }: { id: string; d: DatosSeccionColumna }) {
  const st = useSeccionColumnaStore();
  const setMensaje = useBeamStore((q) => q.setMensaje);
  const [raiz, { w, h }] = useTamano<HTMLDivElement>();
  const div = useDivision("sb-columna-division", 0.38, raiz);
  const vertical = w > 0 && w < 760;
  // Las ventanas del editor se abren sobre el panel de la derecha, como en placas
  const [capa, setCapa] = useState<HTMLDivElement | null>(null);
  const zona = useRef<HTMLDivElement>(null);
  const host = useMemo<Anfitrion | null>(() => capa && {
    el: capa,
    zona: () => { const a = capa.getBoundingClientRect(), b = zona.current?.getBoundingClientRect(); return b ? { x: b.left - a.left, y: b.top - a.top, w: b.width } : null; },
  }, [capa]);
  // El aviso de la sección va en la barra de estado y se borra cuando la edición siguiente se acepta
  const aviso = useRef(false);
  useEffect(() => { if (st.mensaje) setMensaje(st.mensaje); else if (aviso.current) setMensaje(""); aviso.current = !!st.mensaje; }, [st.mensaje, setMensaje]);
  const pendiente = !!st.pendiente[id], r = pendiente ? undefined : st.resultados[id], err = st.errores[id];
  const datos = useMemo<DatosInteraccion | undefined>(() => r && { ...r, id, label: d.seccion.nombre, nivel: "", patron: null, completo: true }, [r, id, d.seccion.nombre]);
  const pm = useMemo(() => datos && <PMColumna r={datos} />, [datos]);
  // Una columna del modelo: su diseño completo, con la pestaña y el estado de las demás columnas
  const idCol = d.delModelo?.id, rc = useColumnStore((q) => (idCol ? q.disenos[idCol] : undefined)), pestCol = useColumnStore((q) => q.pestana), calculaCol = useColumnStore((q) => q.ocupado);
  useColumnStore((q) => (idCol ? q.ignoradas[idCol] : undefined));
  const pest: Pestana = idCol && st.pestana !== "cargas" ? pestCol : st.pestana;
  const setPest = (p: Pestana) => {
    if (idCol && p !== "cargas") { if (st.pestana === "cargas") st.setPestana("pm"); useColumnStore.getState().setPestana(p); } else st.setPestana(p as PestanaSeccionColumna);
  };
  const e = r && (rc ? estadoColumna(rc) : estadoSeccion(r));
  // El estado lleva a la pestaña de lo que rige o, si solo fallan los estribos, a donde se corrigen
  const estribos = !!r && r.fallan.length > 0 && r.fallan.every((f) => /estribos/.test(f)), alCorte = !!r && (estribos || r.estado.dc_corte > r.estado.dc_flexion);
  return (
    <HostFlotantes.Provider value={host}>
      <div ref={raiz} className={`relative flex h-full w-full ${vertical ? "flex-col" : ""}`}>
        <div ref={setCapa} className="pointer-events-none absolute inset-0 z-30 overflow-hidden" />
        {!vertical && div.plegado === "izq" ? <PestanaPlegada texto="Sección" lado="izq" onAbrir={div.abrir} /> : (
          <div className={`flex shrink-0 border-[var(--sb-border)] ${vertical ? "w-full border-b" : "h-full"} ${!vertical && div.plegado === "der" ? "min-w-0 flex-1" : ""}`}
               style={vertical ? { height: Math.max(260, Math.min(440, h * 0.5)) } : div.plegado === "der" ? undefined : { width: `${div.division * 100}%` }}>
            <div className="min-h-0 min-w-0 flex-1"><LienzoSeccionColumna key={id} id={id} /></div>
          </div>
        )}
        {!vertical && <Divisor d={div} />}
        {!vertical && div.plegado === "der" ? <PestanaPlegada texto="Resultados" lado="der" onAbrir={div.abrir} /> : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="sb-sin-barra flex h-[22px] shrink-0 items-end gap-[2px] overflow-x-auto whitespace-nowrap border-b border-[var(--sb-border)] bg-[var(--sb-panel)] pl-2 text-[10px]">
              {PESTANAS.filter((p) => idCol || !p.modelo).map((p) => (
                <button key={p.id} type="button" onClick={() => setPest(p.id)}
                        className={`h-[19px] shrink-0 rounded-t-[3px] border border-b-0 px-2 ${pest === p.id ? "border-[var(--sb-border)] bg-[var(--sb-bg)]" : "border-transparent text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>{p.titulo}</button>
              ))}
              <div className="flex-1" />
              {r && e && <button type="button" className={`mb-[3px] mr-2 font-semibold hover:underline ${e.clase}`} title={rc ? (rc.falta_transversal?.length ? `Falta: ${rc.falta_transversal.join(", ")}` : "Ver las verificaciones") : `${estribos ? r.fallan[0] : alCorte ? "Rige el cortante" : "Rige la flexocompresión"}${d.cargasEjemplo ? ", con las cargas de ejemplo" : ""}`}
                                    onClick={() => setPest(rc ? "verificaciones" : alCorte ? "cortante" : "pm")}>D/C {fmt2(r.estado.dc_max)} · {e.texto}</button>}
            </div>
            {pendiente && hayForma(d.seccion) && (
              <div className="shrink-0 border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[2px] text-[10px] text-[var(--sb-label-orange)]">Datos modificados: pulse «Calcular».</div>
            )}
            {err && <div className="shrink-0 border-b border-[var(--sb-border)] px-2 py-1 text-[11px] text-[var(--sb-fail)]">{err}</div>}
            <div ref={zona} className="relative min-h-0 flex-1">
              {(st.ocupado || (!!idCol && calculaCol)) && <Cargando texto="Calculando…" retraso={250} sobre />}
              {pest === "cargas" && <CargasSeccion d={d} r={r} />}
              {datos && pest === "pm" && pm}
              {datos && pest === "mxmy" && <InteraccionColumna r={datos} />}
              {r && pest === "cortante" && <CortanteSeccion d={d} r={r} />}
              {r && rc && pest === "elevacion" && <ElevacionColumna r={rc} onEstribos={() => setPest("cortante")} />}
              {r && rc && pest === "verificaciones" && <TablaVerificaciones r={rc} />}
            </div>
          </div>
        )}
      </div>
    </HostFlotantes.Provider>
  );
}

/** Panel «Columna»: la sección dibujada que esté abierta o la columna del modelo. */
export function PanelColumna() {
  const id = useSeccionColumnaStore((s) => s.activa), d = useSeccionColumnaStore((s) => (s.activa ? s.datos[s.activa] : undefined));
  return id && d ? <SeccionColumna id={id} d={d} /> : <ColumnaView />;
}
