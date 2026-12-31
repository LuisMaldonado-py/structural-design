// Losas: parámetros del análisis y del diseño, secciones (aligerada o maciza) y la calculadora de metrado de cargas
// (tabiquería como carga lineal o repartida equivalente, piso terminado y carga viva por uso, E.020).

import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useBeamStore } from "../../store/useBeamStore";
import { mismaPlanta, tipicosEtabs } from "../../lib/pisosEtabs";
import { nivelLosas, nivelPatronLosas, useLosaStore, type GrupoTipicoLosa } from "../../store/useLosaStore";
import { pasoCorte, pesoSeccion, type ConfiguracionLosas, type SeccionLosa } from "../../types/losaDTO";
import { leerNumero } from "../../lib/geometria";
import { CampoNumero } from "../ui/CampoNumero";
import { VentanaModal } from "./VentanaModal";

const num = (v: string, d: number) => leerNumero(v, d, { min: 0 });
const cm = (m: number) => String(Math.round(m * 1000) / 10);
const DIAMETROS = ["8mm", '3/8"', '1/2"'];
const DURACION: [number, string][] = [[1.0, "3 meses"], [1.2, "6 meses"], [1.4, "12 meses"], [2.0, "5 años o más"]];

function Campo({ etiqueta, children, ayuda }: { etiqueta: string; children: ReactNode; ayuda?: string }) {
  return (
    <label className="flex items-center gap-2" title={ayuda}>
      <span className="w-[150px] shrink-0 text-[var(--sb-text-dim)]">{etiqueta}</span>{children}
    </label>
  );
}

export function ModalConfigLosas() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const st = useLosaStore();
  const [c, setC] = useState<ConfiguracionLosas>(st.config);
  const set = (p: Partial<ConfiguracionLosas>) => setC({ ...c, ...p });
  const entrada = (v: number, f: (x: number) => void, w = 60) =>
    <CampoNumero className="sb-input text-right" style={{ width: w }} valor={v} min={0} alCambiar={f} />;
  const casilla = (v: boolean, f: (x: boolean) => void, texto: string, ayuda?: string) => (
    <label className="flex items-center gap-1.5" title={ayuda}><input type="checkbox" className="sb-check" checked={v} onChange={(e) => f(e.target.checked)} />{texto}</label>
  );
  const diametros = (lista: string[], f: (d: string[]) => void) => DIAMETROS.map((d) => (
    <label key={d} className="flex items-center gap-1">
      <input type="checkbox" className="sb-check" checked={lista.includes(d)} onChange={(e) => { const n = DIAMETROS.filter((x) => (x === d ? e.target.checked : lista.includes(x))); if (n.length) f(n); }} />Ø{d}
    </label>
  ));
  return (
    <VentanaModal titulo="Parámetros de diseño" ancho={520} maximizable={false} onCerrar={cerrar}
                  pie={<><div className="flex-1" />
                    <button type="button" className="sb-btn sb-btn-primary w-[80px]" onClick={() => { st.setConfig(c); cerrar(); }}>Aplicar</button>
                    <button type="button" className="sb-btn w-[76px]" onClick={cerrar}>Cancelar</button></>}>
      <div className="space-y-3 px-4 py-3 text-[11px]">
        <fieldset className="space-y-1.5">
          <legend className="mb-1 font-semibold">Concreto y refuerzo</legend>
          <Campo etiqueta="f'c / fy">{entrada(c.fc, (v) => set({ fc: v }))}<span>/</span>{entrada(c.fy, (v) => set({ fy: v }))}<span>kgf/cm²</span></Campo>
          <Campo etiqueta="Recubrimiento al acero" ayuda="Al centro de la barra: d = h − recubrimiento">{entrada(c.recubrimiento, (v) => set({ recubrimiento: v }))}<span>cm</span></Campo>
        </fieldset>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 font-semibold">Análisis por elementos finitos</legend>
          <Campo etiqueta="Tamaño de malla">{entrada(c.tam_malla, (v) => set({ tam_malla: Math.min(1.5, Math.max(0.15, v)) }))}<span>m</span></Campo>
          <Campo etiqueta="Losa: flexión / transversal" ayuda="Aligerada: m11 en sus viguetas y m22 = m12 en la transversal. Maciza: m11 = m22 = m12">
            {entrada(c.mod_losa, (v) => set({ mod_losa: v }))}<span>/</span>{entrada(c.mod_transversal, (v) => set({ mod_transversal: v }))}
          </Campo>
          <Campo etiqueta="Vigas: inercia / torsión">{entrada(c.mod_viga, (v) => set({ mod_viga: v }))}<span>/</span>{entrada(c.mod_torsion_viga, (v) => set({ mod_torsion_viga: v }))}</Campo>
          <Campo etiqueta="Combinación de diseño">{entrada(c.f_cm, (v) => set({ f_cm: v }), 46)}<span>CM +</span>{entrada(c.f_cv, (v) => set({ f_cv: v }), 46)}<span>CV</span></Campo>
          {casilla(c.alternancia ?? false, (v) => set({ alternancia: v }), "Alternancia de carga viva (beta)", "Envolvente de los casos con la carga viva alternada entre paños · E.060 8.9.2")}
          {casilla(c.peso_vigas, (v) => set({ peso_vigas: v }), "Peso propio de las vigas en CM")}
          {casilla(c.extremos_apoyados ?? true, (v) => set({ extremos_apoyados: v }), "Extremos de aligerado sin continuidad simplemente apoyados", "Liberación de borde")}
        </fieldset>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 font-semibold">Armado</legend>
          <Campo etiqueta="Diámetros de la aligerada">{diametros(c.diametros, (d) => set({ diametros: d }))}</Campo>
          <Campo etiqueta="Diámetros de la maciza">{diametros(c.diametros_maciza, (d) => set({ diametros_maciza: d }))}</Campo>
          <Campo etiqueta="Malla de la maciza" ayuda="Inferior con 0.0012·b·h; superior con 0.0006·b·h. Desde la luz indicada, la superior es igual a la inferior">
            <span>@</span>{entrada(c.s_malla, (v) => set({ s_malla: Math.min(0.3, Math.max(0.1, v)) }), 46)}<span>m · superior</span>
            <select className="sb-input" value={c.malla_superior} onChange={(e) => set({ malla_superior: e.target.value as ConfiguracionLosas["malla_superior"] })}>
              <option value="2s">mismo Ø a 2S</option>
              <option value="menor">Ø anterior a S</option>
              <option value="igual">igual a la inferior</option>
            </select>
            <span>igual desde</span>{entrada(c.luz_malla_igual, (v) => set({ luz_malla_igual: Math.max(0, v) }), 40)}<span>m</span>
          </Campo>
          <Campo etiqueta="Corte de barras" ayuda="Coeficientes: superior ln/3 (extremo ln/5); inferior ln/5 (extremo ln/7) menos máx(d, 12db); a múltiplos de 10 cm">
            <select className="sb-input" value={c.criterio_corte === "coeficientes" ? "coeficientes" : "exacto"} onChange={(e) => set({ criterio_corte: e.target.value as ConfiguracionLosas["criterio_corte"] })}>
              <option value="exacto">exacto, del diagrama</option>
              <option value="coeficientes">coeficientes ln/3, ln/5, ln/7</option>
            </select>
            <span>múltiplo de</span>
            <select className="sb-input" disabled={c.criterio_corte === "coeficientes"} value={pasoCorte(c)} onChange={(e) => set({ paso_corte: Number(e.target.value) })}>
              <option value={0.05}>5 cm</option>
              <option value={0.1}>10 cm</option>
            </select>
          </Campo>
          {c.criterio_corte === "coeficientes" &&
            casilla(c.cortes_diagrama ?? false, (v) => set({ cortes_diagrama: v }), "Alargar los cortes donde el diagrama pide más",
              c.alternancia ? "Con la envolvente de la alternancia de carga viva" : "Con el diagrama sin alternancia de carga viva")}
          <Campo etiqueta="Acero de temperatura">
            <select className="sb-input" value={c.temperatura} onChange={(e) => set({ temperatura: e.target.value })}>
              <option>{'Ø1/4"@.25'}</option><option>Ø6mm@.25</option>
            </select>
          </Campo>
          {casilla(c.considerar_4_3, (v) => set({ considerar_4_3: v }), "As mínimo: basta 4/3 del As calculado", "E.060 10.5.3")}
        </fieldset>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 font-semibold">Deflexiones</legend>
          <Campo etiqueta="Carga viva sostenida">{entrada(Math.round(c.cv_sostenida * 100), (v) => set({ cv_sostenida: Math.min(1, Math.max(0, v / 100)) }))}<span>%</span></Campo>
          <Campo etiqueta="Duración de la carga sostenida" ayuda="E.060 9.6.2.5: ξ">
            <select className="sb-input" value={c.xi} onChange={(e) => set({ xi: Number(e.target.value) })}>
              {DURACION.map(([v, t]) => <option key={v} value={v}>{t} (ξ = {v.toFixed(1)})</option>)}
            </select>
          </Campo>
          <Campo etiqueta="Caso de la Tabla 9.2">
            <select className="sb-input" value={c.techo ? "techo" : "piso"} onChange={(e) => set({ techo: e.target.value === "techo" })}>
              <option value="piso">Piso</option><option value="techo">Techo</option>
            </select>
            <select className="sb-input" value={c.elementos} onChange={(e) => set({ elementos: e.target.value as ConfiguracionLosas["elementos"] })}>
              <option value="no_danables">elementos que no se dañan</option>
              <option value="danables">elementos que pueden dañarse</option>
              <option value="ninguno">sin elementos ligados</option>
            </select>
          </Campo>
        </fieldset>
      </div>
    </VentanaModal>
  );
}

const nombreSeccion = (s: Pick<SeccionLosa, "tipo" | "h">) => `${s.tipo === "aligerada" ? "A" : "M"}-${Math.round(s.h * 100)}`;

export function ModalSeccionesLosas() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const st = useLosaStore();
  const [ss, setSs] = useState<SeccionLosa[]>(st.secciones);
  const usada = (n: string) => Object.values(st.niveles).some((m) => m.panos.some((p) => p.seccion === n));
  // El nombre sigue al tipo y al peralte mientras sea el automático
  const editar = (i: number, c: Partial<SeccionLosa>) => setSs(ss.map((s, k) => {
    if (k !== i) return s;
    const n = { ...s, ...c };
    return { ...n, nombre: s.nombre === nombreSeccion(s) ? nombreSeccion(n) : n.nombre };
  }));
  const dim = (i: number, v: number, clave: "h" | "hf" | "bw" | "s", min: number) =>
    <input key={`${i}${clave}${v}`} className="sb-input w-[42px] text-right" defaultValue={cm(v)} onBlur={(e) => editar(i, { [clave]: Math.max(min, num(e.target.value, v * 100) / 100) })} />;
  return (
    <VentanaModal titulo="Secciones de losa" ancho={560} maximizable={false} minimizable={false} onCerrar={cerrar}
                  pie={<><div className="flex-1" />
                    <button type="button" className="sb-btn sb-btn-primary w-[80px]" onClick={() => { st.definirSecciones(ss); cerrar(); }}>Aceptar</button>
                    <button type="button" className="sb-btn w-[80px]" onClick={cerrar}>Cancelar</button></>}>
      <div className="px-3 py-2 text-[11px]">
        <div className="mb-1 flex items-center">
          <span className="text-[var(--sb-text-dim)]">Dimensiones en cm · peso en tonf/m²</span>
          <button type="button" className="sb-btn ml-auto flex h-[19px] items-center gap-1" onClick={() => setSs([...ss, { nombre: "A-22", tipo: "aligerada", h: 0.22, hf: 0.05, bw: 0.10, s: 0.40 }])}><Plus size={11} />Nueva</button>
        </div>
        <div className="rounded-[3px] border border-[var(--sb-border)]">
          {ss.map((s, i) => (
            <div key={i} className={`flex items-center gap-1.5 px-2 py-[4px] ${i % 2 ? "bg-[var(--sb-panel)]" : ""}`}>
              <input className="sb-input w-[86px]" value={s.nombre} onChange={(e) => setSs(ss.map((q, k) => (k === i ? { ...q, nombre: e.target.value } : q)))} />
              <select className="sb-input" value={s.tipo} onChange={(e) => editar(i, { tipo: e.target.value as SeccionLosa["tipo"] })}><option value="aligerada">Aligerada</option><option value="maciza">Maciza</option></select>
              <span className="text-[var(--sb-text-dim)]">h</span>{dim(i, s.h, "h", 0.10)}
              {s.tipo === "aligerada" && <>
                <span className="text-[var(--sb-text-dim)]">ala</span>{dim(i, s.hf, "hf", 0.04)}
                <span className="text-[var(--sb-text-dim)]">nervio</span>{dim(i, s.bw, "bw", 0.08)}
                <span className="text-[var(--sb-text-dim)]">@</span>{dim(i, s.s, "s", 0.30)}
              </>}
              <span className="ml-auto text-[var(--sb-text-dim)]">{pesoSeccion(s).toFixed(2)}</span>
              <button type="button" title={usada(s.nombre) ? "En uso" : "Borrar"} disabled={usada(s.nombre) || ss.length === 1} className="disabled:opacity-30"
                      onClick={() => setSs(ss.filter((_, k) => k !== i))}><Trash2 size={12} /></button>
            </div>
          ))}
        </div>
      </div>
    </VentanaModal>
  );
}

// Carga repartida equivalente a la tabiquería móvil (E.020, Tabla 2.3): peso del tabique (kg/m) → kg/m²
const EQUIVALENTE: [number, number][] = [[74, 30], [149, 60], [249, 90], [399, 150], [549, 210], [699, 270], [849, 330], [1000, 390]];
const MUROS: [string, number][] = [["Ladrillo pandereta", 1.35], ["Ladrillo King Kong", 1.8], ["Bloque de concreto", 2.0], ["Drywall", 0.3]];
const USOS: [string, number][] = [["Vivienda", 0.20], ["Oficinas", 0.25], ["Aulas", 0.25], ["Corredores y escaleras", 0.40], ["Tiendas", 0.50], ["Estacionamiento", 0.25], ["Azotea", 0.10]];

/** Calculadora de metrado: el tabique como carga lineal (e·h·γ) o repartida equivalente, piso terminado y carga viva. */
export function ModalMetradoLosas() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const nivelVista = useBeamStore((s) => s.nivel);
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const st = useLosaStore();
  const nivel = nivelPatronLosas(nivelVista, st), modelo = nivelLosas(st, nivel);
  const [tipo, id] = (st.seleccion ?? ":").split(":");
  const pano = tipo === "pano" ? modelo.panos.find((p) => p.id === id) ?? null : null;
  const tabique = tipo === "carga" ? modelo.cargasLineales.find((c) => c.id === id) ?? null : null;
  const [e, setE] = useState(0.15), [h, setH] = useState(2.4), [g, setG] = useState(1.35);
  const [piso, setPiso] = useState(0.10), [cv, setCv] = useState(pano?.cv ?? 0.20);
  const w = e * h * g;
  const eq = (EQUIVALENTE.find(([hasta]) => w * 1000 <= hasta) ?? EQUIVALENTE[EQUIVALENTE.length - 1])[1] / 1000;
  const entrada = (v: number, f: (x: number) => void) =>
    <input key={v} className="sb-input w-[60px] text-right" defaultValue={v} onBlur={(ev) => f(num(ev.target.value, v))} />;
  const destino = pano ? [pano.id] : modelo.panos.map((p) => p.id);
  const aQuien = pano ? `al paño ${pano.id}` : "a todos los paños";
  const aplicar = (cambios: { cm?: number; cv?: number }, texto: string) => { st.actualizarPano(nivel, destino, cambios); setMensaje(`${texto} ${aQuien} de ${nivel}.`); };
  return (
    <VentanaModal titulo="Metrado de cargas" ancho={520} maximizable={false} onCerrar={cerrar}
                  pie={<><div className="flex-1" /><button type="button" className="sb-btn w-[76px]" onClick={cerrar}>Cerrar</button></>}>
      <div className="space-y-3 px-4 py-3 text-[11px]">
        <fieldset className="space-y-1.5">
          <legend className="mb-1 font-semibold">Tabiquería</legend>
          <Campo etiqueta="Muro">
            <select className="sb-input" value={g} onChange={(ev) => setG(Number(ev.target.value))}>
              {MUROS.map(([n, v]) => <option key={n} value={v}>{n}</option>)}
            </select>
            {entrada(g, setG)}<span>tonf/m³</span>
          </Campo>
          <Campo etiqueta="Espesor × altura">{entrada(e, setE)}<span>×</span>{entrada(h, setH)}<span>m</span></Campo>
          <Campo etiqueta="Carga lineal"><b>{w.toFixed(3)}</b><span>tonf/m</span>
            <button type="button" className="sb-btn ml-auto h-[20px]" title={tabique ? `Poner esta carga al tabique ${tabique.id}` : "Carga de los próximos tabiques que se dibujen"}
                    onClick={() => { if (tabique) st.actualizar(nivel, st.seleccion!, { w: Math.round(w * 1000) / 1000 }); st.setCargaNueva({ w: Math.round(w * 1000) / 1000, caso: "CM" }); setMensaje(tabique ? `Tabique ${tabique.id}: ${w.toFixed(3)} tonf/m.` : `Los próximos tabiques llevan ${w.toFixed(3)} tonf/m.`); }}>
              {tabique ? `Usar en ${tabique.id}` : "Usar al dibujar"}
            </button>
          </Campo>
          <Campo etiqueta="Repartida equivalente" ayuda="E.020 6.3, Tabla 2.3: tabiquería móvil según el peso del tabique por metro"><b>{eq.toFixed(2)}</b><span>tonf/m²</span></Campo>
        </fieldset>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 font-semibold">Carga muerta adicional del paño</legend>
          <Campo etiqueta="Piso terminado">{entrada(piso, setPiso)}<span>tonf/m²</span></Campo>
          <div className="flex items-center gap-2">
            <button type="button" className="sb-btn h-[20px]" onClick={() => aplicar({ cm: Math.round(piso * 1000) / 1000 }, `CM adicional ${piso.toFixed(2)} tonf/m² (piso terminado)`)}>Solo piso terminado</button>
            <button type="button" className="sb-btn h-[20px]" onClick={() => aplicar({ cm: Math.round((piso + eq) * 1000) / 1000 }, `CM adicional ${(piso + eq).toFixed(2)} tonf/m² (piso terminado y tabiquería)`)}>Piso + tabiquería repartida</button>
          </div>
        </fieldset>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 font-semibold">Carga viva</legend>
          <Campo etiqueta="Uso" ayuda="E.020, Tabla 1">
            <select className="sb-input" value={cv} onChange={(ev) => setCv(Number(ev.target.value))}>
              {USOS.map(([n, v]) => <option key={n} value={v}>{n}</option>)}
            </select>
            {entrada(cv, setCv)}<span>tonf/m²</span>
            <button type="button" className="sb-btn ml-auto h-[20px]" onClick={() => aplicar({ cv }, `CV ${cv.toFixed(2)} tonf/m²`)}>Aplicar</button>
          </Campo>
        </fieldset>
        <p className="text-[var(--sb-text-dim)]">Se aplica {aQuien}.</p>
      </div>
    </VentanaModal>
  );
}

// ------------------------------------------------------------------------------------------------ pisos típicos
/** Pisos típicos de losas: a qué grupo va cada nivel y cuál es su piso maestro (el que se diseña y va al plano por todo el
 *  grupo, con el título «TECHO 1° AL 4° PISO»). Un piso con otra planta que la del maestro no entra a su grupo. */
export function ModalPisosTipicosLosas() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const ed = useBeamStore((s) => s.edificioOriginal);
  const st = useLosaStore();
  const niveles = [...(ed?.niveles ?? [])].sort((a, b) => b.z - a.z).map((n) => n.nombre);     // de arriba abajo, como ETABS
  const desde = (t: GrupoTipicoLosa[]) => ({
    grupo: Object.fromEntries(t.flatMap((g, k) => g.niveles.map((n) => [n, k + 1]))) as Record<string, number>,
    patron: Object.fromEntries(t.map((g, k) => [k + 1, g.patron])) as Record<number, string>,
  });
  const misma = (n: string, maestro: string | undefined) => !maestro || !ed || mismaPlanta(ed, maestro, n);
  const etabs = useMemo(() => (ed ? tipicosEtabs(ed).map((g) => ({ ...g, niveles: g.niveles.filter((n) => mismaPlanta(ed, g.patron, n)) })).filter((g) => g.niveles.length > 1) : []), [ed]);
  // Sin pisos típicos definidos, se propone lo de ETABS, en gris (se aplica solo al aceptar)
  const propuesta = useMemo(() => (st.tipicos.length ? null : desde(etabs)), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [a, setA] = useState(() => propuesta ?? desde(st.tipicos));
  const nGrupos = Math.max(4, ...Object.values(a.grupo));
  /** Otro maestro: siguen en su grupo los pisos con su misma planta. */
  const conMaestro = (grupo: Record<string, number>, g: number, n: string) => Object.fromEntries(Object.entries(grupo).filter(([x, k]) => k !== g || misma(x, n)));
  const asignar = (n: string, k: number) => {
    let grupo: Record<string, number> = { ...a.grupo, [n]: k };
    const patron = { ...a.patron };
    if (!k) delete grupo[n];
    // El maestro sigue siendo del grupo; si no tiene, el primero de abajo
    for (let g = 1; g <= nGrupos; g++) {
      const miembros = niveles.filter((x) => grupo[x] === g);
      if (!miembros.includes(patron[g])) { if (miembros.length) { patron[g] = miembros[miembros.length - 1]; grupo = conMaestro(grupo, g, patron[g]); } else delete patron[g]; }
    }
    setA({ grupo, patron });
  };
  const resultado = (): GrupoTipicoLosa[] => Array.from({ length: nGrupos }, (_, i) => i + 1)
    .map((g) => ({ niveles: [...niveles].reverse().filter((n) => a.grupo[n] === g), patron: a.patron[g] }))
    .filter((g) => g.niveles.length > 1 && g.patron);
  return (
    <VentanaModal titulo="Pisos típicos de losas" ancho={420} maximizable={false} minimizable={false} onCerrar={cerrar}
                  pie={<><button type="button" className="sb-btn" disabled={!etabs.length} onClick={() => setA(desde(etabs))}
                                 title={etabs.length ? "Pisos similares definidos en ETABS (Story Data)" : "El modelo no trae pisos similares de ETABS: reimpórtelo"}>Copiar de ETABS</button>
                    <div className="flex-1" />
                    <button type="button" className="sb-btn sb-btn-primary w-[80px]" onClick={() => { st.setTipicos(resultado()); cerrar(); }}>Aplicar</button>
                    <button type="button" className="sb-btn w-[76px]" onClick={cerrar}>Cancelar</button></>}>
      <table className="mx-4 my-3 w-[calc(100%-2rem)] text-[11px]">
        <thead><tr className="border-b border-[var(--sb-border)] text-left text-[var(--sb-text-dim)]"><th className="py-1 font-normal">Nivel</th><th className="font-normal">Piso típico</th><th className="text-center font-normal">Maestro</th></tr></thead>
        <tbody>
          {niveles.map((n) => {
            const g = a.grupo[n] ?? 0;
            return (
              <tr key={n} className="border-b border-[var(--sb-border)]">
                <td className="py-[3px]">{n}</td>
                <td>
                  <select className={`sb-input h-[19px] text-[10.5px]${a === propuesta ? " !text-[var(--sb-text-dim)]" : ""}`} value={g} onChange={(e) => asignar(n, Number(e.target.value))}>
                    <option value={0}>—</option>
                    {Array.from({ length: nGrupos }, (_, i) => {
                      const otra = g !== i + 1 && !misma(n, a.patron[i + 1]);
                      return <option key={i} value={i + 1} disabled={otra} title={otra ? "Planta distinta" : undefined}>Típico {i + 1}</option>;
                    })}
                  </select>
                </td>
                <td className="text-center">
                  {g > 0 && <input type="radio" className="sb-check" name={`patron${g}`} checked={a.patron[g] === n} onChange={() => setA({ grupo: conMaestro(a.grupo, g, n), patron: { ...a.patron, [g]: n } })} />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </VentanaModal>
  );
}
