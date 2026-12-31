import { Copy } from "lucide-react";
import { IcoDisenar } from "../ui/Iconos";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { modoBackend } from "../../api/backend";
import { CampoNumero } from "../ui/CampoNumero";
import { useBeamStore } from "../../store/useBeamStore";
import type { Columna, Edificio } from "../../types/beamDTO";
import { estadoColumna, useColumnStore } from "../../store/useColumnStore";
import type { ConfiguracionColumnas, ResultadoColumna, SistemaColumna } from "../../types/columnaDTO";
import { disenarColumnas } from "../layout/MenuYToolbar";
import { AlzadoEstribos, PALETA_PANTALLA, useContextoColumna } from "../views/AlzadoEstribos";
import { COTA_SEP, Cota } from "../views/cotasSeccion";
import { Ejes2D, Leyenda, Marca, camino, escalas, rangoLibre } from "../views/graficosComunes";
import { PALETA_MEMORIA_COLOR as PM } from "../views/graficosMuro";
import { DIAMETROS_ESTRIBO } from "../views/SeccionEditor";
import { Ec, Encabezado, Estado, Fig, H2, H3, P, Pie, Sub, TablaMem, TablaParametros, TexT, TINTA_HOJA } from "./piezasMemoria";
import { InfoTip, VentanaModal } from "./VentanaModal";
import { gruposEtabs } from "../../lib/pisosEtabs";
import { formatoCota } from "../../lib/geometria";
import { claveContorno } from "../../lib/seccionColumna";
import { direccionCorte, nombreSeccion, rotuloEstribosColumna, sismoDe, sismoDemandas } from "../../lib/planoColumna";
import { BarraMemoria, useZoomMemoria } from "./VisorMemoria";
import { COLOR_SECCION, colorPieza } from "../../lib/coloresSeccion";

const n2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "—");
const n1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : "—");

export const NOMBRES_SISTEMA_COL: Record<SistemaColumna, string> = {
  SPE: "Pórticos (E.060 21.6)", "Dual tipo II": "Dual tipo II (21.6)", "Dual tipo I": "Dual tipo I (21.4)", SME: "Muros estructurales (21.4)",
};

// ---------------------------------------------------------------------------
// Parámetros de columnas
// ---------------------------------------------------------------------------
function Campo({ etiqueta, children, ayuda }: { etiqueta: string; children: ReactNode; ayuda?: string }) {
  return (
    <label className="flex items-center gap-2" title={ayuda}>
      <span className="w-[178px] shrink-0 text-[var(--sb-text-dim)]">{etiqueta}</span>{children}
    </label>
  );
}

export function ModalConfigColumnas() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const cs = useColumnStore();
  const [c, setC] = useState<ConfiguracionColumnas>(cs.config);
  const set = (p: Partial<ConfiguracionColumnas>) => setC({ ...c, ...p });
  const aplicar = async () => {
    cerrar();
    await cs.aplicarConfig(c);
    setMensaje("Parámetros de diseño aplicados: los diseños anteriores se recalculan al seleccionar o con «Diseñar todo».");
  };
  return (
    <VentanaModal titulo="Parámetros de diseño" ancho={440} onCerrar={cerrar} maximizable={false}
                  pie={<><div className="flex-1" />
                    <button type="button" className="sb-btn sb-btn-primary w-[80px]" onClick={() => void aplicar()}>Aplicar</button>
                    <button type="button" className="sb-btn w-[76px]" onClick={cerrar}>Cancelar</button></>}>
      <div className="space-y-3 px-4 py-3 text-[11px]">
        {/* El sistema de cada dirección es el del proyecto (Diseño › Parámetros de diseño): no se elige aquí */}
        <fieldset className="space-y-1.5">
          <legend className="mb-1 font-semibold">Recubrimiento y armado</legend>
          <Campo etiqueta="Recubrimiento al estribo"><CampoNumero className="sb-input w-[90px] text-right" valor={c.recubrimiento} min={0} alCambiar={(v) => set({ recubrimiento: v })} /><span>cm</span></Campo>
          <Campo etiqueta="Estribo"><select className="sb-input w-[90px]" value={c.estribo} onChange={(e) => set({ estribo: e.target.value })}>{DIAMETROS_ESTRIBO.map((d) => <option key={d}>{d}</option>)}</select></Campo>
          <Campo etiqueta="Cuantía máxima recomendada" ayuda="La norma admite hasta 6 % (E.060 10.9.1); sobre 4 %, los planos deben detallar la armadura en el nudo viga-columna (21.6.3.1). Por encima de este valor, el ρ de la sección se muestra en ámbar; no es una falla.">
            <CampoNumero className="sb-input w-[90px] text-right" valor={Number(((c.rho_max_recomendada ?? 0.04) * 100).toFixed(2))} min={1} max={6}
                         alCambiar={(v) => set({ rho_max_recomendada: v / 100 })} /><span>%</span>
          </Campo>
          <Campo etiqueta="Mpr del cortante">
            <select className="sb-input w-[150px]" value={c.mpr_por_fy ? "fy" : "Mn"} onChange={(e) => set({ mpr_por_fy: e.target.value === "fy" })}>
              <option value="Mn">1.25·Mn (E.060)</option>
              <option value="fy">Con 1.25·fy (ACI 318)</option>
            </select>
            <InfoTip texto="Solo en pórticos y dual II. E.060 21.6.5.1: Mpr = 1.25·Mn. ACI 318: diagrama recalculado con fs = 1.25·fy y ϕ = 1. En muros y dual I se usa Mn." />
          </Campo>
          <label className="flex items-center gap-2"><input type="checkbox" className="sb-check" checked={c.empalme} onChange={(e) => set({ empalme: e.target.checked })} />Empalme en la mitad central</label>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="sb-check" checked={!!c.magnificar_momentos} onChange={(e) => set({ magnificar_momentos: e.target.checked })} />Magnificar momentos por esbeltez
            <InfoTip texto="E.060 10.11 a 10.13: si k·lu/r > 22, Mc = δ·máx(Mu, Pu·(1.5 + 0.03h)), en cada eje y combinación. Desactivado: se diseña con los momentos del análisis." />
          </label>
        </fieldset>
      </div>
    </VentanaModal>
  );
}

// ---------------------------------------------------------------------------
// Pisos típicos y secciones de columnas
// ---------------------------------------------------------------------------
const INDEPENDIENTE = "Independiente";

/** Pisos consecutivos con las mismas columnas (etiqueta, forma y dimensiones) forman un grupo típico. */
function detectarPisosColumnas(ed: Edificio): Record<string, string> {
  const firma = (nivel: string) => ed.columnas.filter((q) => q.nivel === nivel)
    .map((q) => `${q.label}:${q.forma ?? "R"}:${q.bx}x${q.by}${q.forma === "P" ? claveSeccion(q) : ""}`).sort().join("|");
  const out: Record<string, string> = {};
  const orden = [...ed.niveles].sort((a, b) => a.z - b.z).map((n) => n.nombre);
  let k = 0, i = 0;
  while (i < orden.length) {
    let j = i;
    while (j + 1 < orden.length && firma(orden[j + 1]) === firma(orden[i])) j++;
    if (j > i) {
      k += 1;
      orden.slice(i, j + 1).forEach((n) => { out[n] = `Típico ${k}`; });
    }
    i = j + 1;
  }
  return out;
}

export function ModalPisosColumnas() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const ed = useBeamStore((s) => s.edificio);
  const cs = useColumnStore();
  // Sin pisos típicos definidos, se proponen los de ETABS, en gris (se aplican solo al aceptar)
  const etabs = useMemo(() => (ed ? gruposEtabs(ed) : {}), [ed]), propuesta = Object.keys(cs.config.pisos_tipicos ?? {}).length ? null : etabs;
  const [gp, setGp] = useState<Record<string, string>>(propuesta ?? cs.config.pisos_tipicos);
  const niveles = useMemo(() => [...(ed?.niveles ?? [])].sort((a, b) => b.z - a.z), [ed]);
  const opciones = [INDEPENDIENTE, ...niveles.map((_, i) => `Típico ${i + 1}`)];
  const aceptar = async () => {
    // Sin cambios: solo se cierra la ventana. Un piso que cambia de grupo lleva otro armado: lo editado en él ya no vale
    const cambia = new Set(niveles.map((n) => n.nombre).filter((n) => (cs.config.pisos_tipicos?.[n] ?? "") !== (gp[n] ?? "")));
    if (!cambia.size) { cerrar(); return; }
    // Pisos de una edición, por su clave (grupo_armado del motor): una columna sola, o «etiqueta|Típico k|…»
    const pisosDe = (g: string) => { const sola = ed?.columnas.find((c) => c.id === g)?.nivel, tipico = g.split("|")[1] ?? "";
      return sola ? [sola] : niveles.map((n) => n.nombre).filter((n) => (cs.config.pisos_tipicos?.[n] ?? "") === tipico); };
    const perdidas = Object.keys(cs.ediciones).filter((g) => Object.keys(cs.ediciones[g] ?? {}).length > 0 && !g.includes("|Marcado ") && pisosDe(g).some((n) => cambia.has(n)));
    if (perdidas.length && !window.confirm(`Cambian los pisos típicos: se pierden las ediciones de ${perdidas.length} columna(s). ¿Continuar?`)) return;
    cerrar();
    if (perdidas.length) useColumnStore.setState((s) => {
      const quedan = <T,>(r: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(r).filter(([g]) => !perdidas.includes(g)));
      return { ediciones: quedan(s.ediciones), historial: quedan(s.historial) };
    });
    await cs.aplicarConfig({ ...cs.config, pisos_tipicos: gp });
    const n = new Set(Object.values(gp)).size;
    setMensaje(n ? `${n} grupos de pisos típicos: las columnas de igual etiqueta y sección comparten armado, con la envolvente de sus pisos.` : "Sin pisos típicos: cada columna se diseña en su piso.");
  };
  return (
    <VentanaModal titulo="Pisos típicos de columnas" ancho={510} maximizable={false} minimizable={false} onCerrar={cerrar}
                  pie={<>
                    <button type="button" className="sb-btn" disabled={!Object.keys(etabs).length} onClick={() => setGp(etabs)}
                            title={Object.keys(etabs).length ? "Pisos similares definidos en ETABS (Story Data)" : "El modelo no trae pisos similares de ETABS: reimpórtelo"}>Copiar de ETABS</button>
                    <button type="button" className="sb-btn" onClick={() => ed && setGp(detectarPisosColumnas(ed))}>Detectar</button>
                    <button type="button" className="sb-btn" onClick={() => setGp({})}>Todo aparte</button>
                    <div className="flex-1" />
                    <button type="button" className="sb-btn sb-btn-primary w-[76px]" onClick={() => void aceptar()}>Aceptar</button>
                    <button type="button" className="sb-btn w-[76px]" onClick={cerrar}>Cancelar</button>
                  </>}>
      <div className="px-3 py-2 text-[11px]">
        <p className="mb-2 text-[var(--sb-text-dim)]">En un grupo, las columnas de igual etiqueta y sección comparten armado; lo marcado en «Elevación» prima.</p>
        <div className="sb-scroll max-h-[300px] overflow-y-auto rounded-[3px] border border-[var(--sb-border)]">
          {niveles.map((n, i) => (
            <label key={n.nombre} className={`flex items-center gap-2 px-2 py-[4px] ${i % 2 ? "bg-[var(--sb-panel)]" : ""}`}>
              <span className="flex-1 font-semibold">{n.nombre}</span>
              <select className={`sb-input w-[120px]${gp === propuesta ? " !text-[var(--sb-text-dim)]" : ""}`} value={gp[n.nombre] ?? INDEPENDIENTE} onChange={(e) => {
                const r = { ...gp };
                if (e.target.value === INDEPENDIENTE) delete r[n.nombre]; else r[n.nombre] = e.target.value;
                setGp(r);
              }}>{opciones.map((o) => <option key={o}>{o}</option>)}</select>
            </label>
          ))}
        </div>
      </div>
    </VentanaModal>
  );
}

/** Tipo y dimensión, sin importar orientación ni nombre. Debe coincidir con `clave_seccion` de columnas_engine.py. */
export function claveSeccion(c: Columna): string {
  const d = c.dims ?? {}, n = (v: number) => String(Math.round(v * 10) / 10);
  if (c.forma === "C" && d.D) return `C:${n(d.D)}`;
  if (c.forma === "T" && d.bf) return `T:${n(d.bf)}:${n(d.h)}:${n(d.tf)}:${n(d.bw)}`;
  if (c.forma === "L" && d.bx) {
    const alas = [[d.bx, d.tx], [d.by, d.ty]].sort((p, q) => q[0] - p[0] || q[1] - p[1]);
    return `L:${n(alas[0][0])}:${n(alas[0][1])}:${n(alas[1][0])}:${n(alas[1][1])}`;
  }
  if (c.forma === "P" && c.contorno?.length) return claveContorno(c.contorno);
  const [a, b] = [c.bx * 100, c.by * 100].sort((p, q) => q - p);
  return `R:${n(a)}:${n(b)}`;
}

const TIPO_SECCION: Record<string, string> = { R: "Rectangular", C: "Circular", T: "En T", L: "En L", P: "Irregular" };

/** Secciones de columnas: un mismo armado para las de igual tipo y dimensión, cada una verificada con sus fuerzas. */
export function ModalSeccionesColumnas() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const ed = useBeamStore((s) => s.edificio);
  const cs = useColumnStore();
  const [uniformes, setUniformes] = useState<Set<string>>(() => new Set(cs.config.secciones_uniformes ?? []));
  const filas = useMemo(() => {
    const m = new Map<string, { nombres: Set<string>; n: number; niveles: Set<string>; giros: Set<string> }>();
    (ed?.columnas ?? []).forEach((q) => {
      const k = claveSeccion(q);
      const f = m.get(k) ?? { nombres: new Set<string>(), n: 0, niveles: new Set<string>(), giros: new Set<string>() };
      f.n += 1;
      f.niveles.add(q.nivel ?? "");
      if (q.seccion) f.nombres.add(q.seccion);
      f.giros.add(`${q.bx}x${q.by}|${q.dims?.giro ?? 0}|${q.angulo ?? 0}`);
      m.set(k, f);
    });
    return [...m.entries()].map(([clave, f]) => ({ clave, ...f })).sort((a, b) => a.clave.localeCompare(b.clave));
  }, [ed]);
  const alternar = (k: string) => setUniformes((prev) => {
    const r = new Set(prev);
    if (r.has(k)) r.delete(k); else r.add(k);
    return r;
  });
  // Medidas de la clave (cm) con la notación del plano, como texto_seccion del motor; el tipo ya va en su columna
  const dims = (k: string) => {
    const v = k.split(":").slice(1).map((x) => formatoCota(Number(x) / 100));
    return k[0] === "T" ? `${v[0]}x${v[1]} (alma ${v[3]}, ala ${v[2]})` : k[0] === "L" ? `${v[0]}x${v[2]} (alas ${v[1]} y ${v[3]})`
      : k[0] === "C" ? `Ø${v[0]}` : `${v[0]}x${v[1]}`;
  };
  const aceptar = async () => {
    // Lo editado en una columna irregular (acero, estribos, cargas) es de su grupo de armado, que cambia con la sección uniforme
    const antes = new Set(cs.config.secciones_uniformes ?? []);
    const perdidas = Object.entries(cs.ediciones).filter(([g, e]) => e.libre && (ed?.columnas ?? []).some((c) => (c.id === g || cs.resumen[c.id]?.grupo_armado === g)
      && uniformes.has(claveSeccion(c)) !== antes.has(claveSeccion(c))));
    if (perdidas.length && !window.confirm(`Cambia el armado compartido: se pierden las ediciones de ${perdidas.length} columna(s). ¿Continuar?`)) return;
    cerrar();
    await cs.aplicarConfig({ ...cs.config, secciones_uniformes: [...uniformes] });
    setMensaje(uniformes.size ? `${uniformes.size} secciones con armado uniforme: pulse «Diseñar todo» para verificarlas con las fuerzas de cada una.` : "Sin secciones uniformes: cada columna lleva su propio armado.");
  };
  return (
    <VentanaModal titulo="Secciones de columnas" ancho={560} maximizable={false} minimizable={false} onCerrar={cerrar}
                  pie={<>
                    <button type="button" className="sb-btn" onClick={() => setUniformes(new Set(filas.map((f) => f.clave)))}>Todas</button>
                    <button type="button" className="sb-btn" onClick={() => setUniformes(new Set())}>Ninguna</button>
                    <div className="flex-1" />
                    <button type="button" className="sb-btn sb-btn-primary w-[80px]" onClick={() => void aceptar()}>Aceptar</button>
                    <button type="button" className="sb-btn w-[80px]" onClick={cerrar}>Cancelar</button>
                  </>}>
      <div className="px-3 py-2 text-[11px]">
        <p className="mb-2 text-[var(--sb-text-dim)]">Sección marcada: todas sus columnas con el mismo armado, cada una verificada con sus fuerzas.</p>
        <div className="sb-scroll max-h-[300px] overflow-y-auto rounded-[3px] border border-[var(--sb-border)]">
          {filas.map((f, i) => (
            <label key={f.clave} className={`flex cursor-pointer items-center gap-2 px-2 py-[5px] ${i % 2 ? "bg-[var(--sb-panel)]" : ""}`} title={[...f.nombres].join(", ")}>
              <input type="checkbox" className="sb-check" checked={uniformes.has(f.clave)} onChange={() => alternar(f.clave)} />
              <span className="w-[70px] font-semibold">{TIPO_SECCION[f.clave[0]]}</span>
              <span className="flex-1 truncate tabular-nums">{f.clave[0] === "P" ? [...f.nombres].join(", ") : dims(f.clave)}</span>
              <span className="w-[86px] text-right text-[var(--sb-text-dim)]">{f.giros.size} {f.giros.size === 1 ? "orientación" : "orientaciones"}</span>
              <span className="w-[120px] text-right text-[var(--sb-text-dim)]">{f.n} columnas · {f.niveles.size} {f.niveles.size === 1 ? "nivel" : "niveles"}</span>
            </label>
          ))}
          {!filas.length && <p className="px-2 py-3 text-[var(--sb-text-dim)]">No hay un modelo cargado.</p>}
        </div>
      </div>
    </VentanaModal>
  );
}

// ---------------------------------------------------------------------------
// Cuadro de columnas
// ---------------------------------------------------------------------------
export function ModalCuadroColumnas() {
  const s = useBeamStore();
  const cs = useColumnStore();
  const [copiado, setCopiado] = useState(false);
  const ed = s.edificio;
  const niveles = [...(ed?.niveles ?? [])].reverse().map((n) => n.nombre);
  const etiquetas = [...new Set((ed?.columnas ?? []).map((c) => c.label))].sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
  const celda = (nivel: string, label: string) => {
    const c = ed?.columnas.find((q) => q.label === label && (q.nivel ?? nivel) === nivel);
    return c ? { col: c, r: cs.resumen[c.id] } : null;
  };
  const tsv = () => [["Nivel", ...etiquetas].join("\t"), ...niveles.map((n) => [n, ...etiquetas.map((l) => {
    const x = celda(n, l);
    return x?.r ? `${nombreSeccion(x.col)} ${x.r.texto_acero} | ${rotuloEstribosColumna(x.r)} | D/C ${x.r.dc_max.toFixed(2)}` : "";
  })].join("\t"))].join("\n");
  const total = Object.keys(cs.resumen).length;
  const faltan = Object.values(cs.resumen).filter((r) => r.estado_global === "falta_transversal").length;
  const fallan = Object.values(cs.resumen).filter((r) => !r.cumple && r.estado_global !== "falta_transversal").length;
  return (
    <VentanaModal titulo="Cuadro de columnas" ancho={900} alto={560} onCerrar={s.cerrarModal} redimensionable
                  barra={
                    <div className="flex h-[28px] shrink-0 items-center gap-2 border-y border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 text-[10.5px] text-[var(--sb-text-dim)]">
                      <button type="button" className="flex items-center gap-1" title="Diseñar todo" onClick={() => void disenarColumnas()} disabled={cs.ocupado}>
                        <IcoDisenar size={13} /> Diseñar todas
                      </button>
                      <button type="button" title={copiado ? "¡Copiado!" : "Copiar (Excel)"} className={copiado ? "text-[var(--sb-brand)]" : ""}
                              onClick={() => { void navigator.clipboard.writeText(tsv()); setCopiado(true); setTimeout(() => setCopiado(false), 1500); }}>
                        <Copy size={12} />
                      </button>
                      <span>{total ? `${total} columnas diseñadas · ${total - fallan - faltan} cumplen · ${faltan} con falta de refuerzo transversal · ${fallan} no cumplen` : "Sin columnas diseñadas: pulse «Diseñar todas»."}</span>
                    </div>
                  }>
      <div className="sb-scroll h-full overflow-auto p-2">
        {/* Centrada y con cada celda centrada, como el cuadro de columnas del plano */}
        <table className="mx-auto border-collapse text-[10.5px]">
          <thead className="sticky top-0 bg-[var(--sb-bg)]">
            <tr><th className="border border-[var(--sb-border)] px-2 py-1 text-left font-semibold">Nivel</th>
              {etiquetas.map((l) => <th key={l} className="min-w-[132px] border border-[var(--sb-border)] px-2 py-1 font-semibold">{l}</th>)}</tr>
          </thead>
          <tbody>
            {niveles.map((n) => (
              <tr key={n}>
                <td className="border border-[var(--sb-border)] px-2 py-1 font-semibold">{n}</td>
                {etiquetas.map((l) => {
                  const x = celda(n, l);
                  if (!x) return <td key={l} className="border border-[var(--sb-border)]" />;
                  return (
                    <td key={l} className="cursor-pointer border border-[var(--sb-border)] px-2 py-1 text-center align-top hover:bg-[var(--sb-hover-ui)]"
                        onClick={() => { s.cerrarModal(); void s.abrirColumna(x.col.id); }}>
                      {x.r ? (
                        <>
                          <div className="font-semibold">{nombreSeccion(x.col)}</div>
                          <div>{x.r.texto_acero} <span className="text-[var(--sb-text-dim)]">(ρ {(x.r.rho * 100).toFixed(2)} %)</span></div>
                          <div className="whitespace-nowrap text-[var(--sb-estribo-txt)]">{rotuloEstribosColumna(x.r)}</div>
                          <div className={`${x.r.cumple ? "" : "font-semibold"} ${estadoColumna(x.r).clase}`}>D/C {x.r.dc_max.toFixed(2)} · {estadoColumna(x.r).texto}</div>
                        </>
                      ) : <span className="text-[var(--sb-text-dim)]">{nombreSeccion(x.col)} · sin diseñar</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </VentanaModal>
  );
}

// ---------------------------------------------------------------------------
// Memoria de cálculo de la columna (estilo libro, con las piezas comunes de piezasMemoria.tsx)
// ---------------------------------------------------------------------------

/** Sección con sus colores de estribos y grapas, y sus medidas con las cotas de las secciones de la app. */
function FigSeccion({ r, n }: { r: ResultadoColumna; n: number }) {
  const s = r.seccion;
  const [x0, y0, x1, y1] = s.caja;
  const k = Math.min(280 / (x1 - x0), 260 / (y1 - y0));
  // Debajo de la cota de b, el acero y los estribos como en la celda del plano (planoColumna) y el título del visor
  const FS_ROT = 11, INTER = 16, rotulos = [s.texto_acero, rotuloEstribosColumna(r)];
  const anchoRot = Math.max(...rotulos.map((t) => t.length * FS_ROT * 0.52));
  const lado = COTA_SEP + 16, W = Math.max((x1 - x0) * k + 2 * lado, anchoRot + 24);
  const yRot = 10 + (y1 - y0) * k + COTA_SEP + 34, H = yRot + INTER + 8;
  const pt = (x: number, y: number) => [W / 2 + (x - (x0 + x1) / 2) * k, 10 + (y1 - y) * k];
  return (
    <figure className="my-3" style={TINTA_HOJA}>
      <Fig w={W} h={H}>
        {/* Con los trazos del editor de la sección y de la sección de placas (DibujoSeccion): acero a su diámetro real */}
        {s.circular ? <circle cx={pt(0, 0)[0]} cy={pt(0, 0)[1]} r={(s.D / 2) * k} fill={COLOR_SECCION.concreto} stroke={COLOR_SECCION.borde} strokeWidth={0.9} />
          : <polygon points={s.contorno.map(([x, y]) => pt(x, y).join(",")).join(" ")} fill={COLOR_SECCION.concreto} stroke={COLOR_SECCION.borde} strokeWidth={0.9} strokeLinejoin="round" />}
        {s.piezas.map((q) => <polyline key={q.nombre} points={q.puntos.map(([x, y]) => pt(x, y).join(",")).join(" ")} fill="none" stroke={colorPieza(q)}
                                        strokeWidth={Math.max(0.35, q.db * k * 0.55)} strokeLinejoin="round" strokeLinecap="round" />)}
        {s.barras.map((b) => { const [bx, by] = pt(b.x, b.y); return <circle key={b.n} cx={bx} cy={by} r={Math.max(0.6, (b.db / 2) * k)} fill={COLOR_SECCION.barra} />; })}
        <Cota a={pt(x0, 0)[0]} b={pt(x1, 0)[0]} pos={pt(0, y0)[1] + COTA_SEP} valor={(x1 - x0) / 100} fs={10} />
        {!s.circular && <Cota vertical a={pt(0, y1)[1]} b={pt(0, y0)[1]} pos={pt(x1, 0)[0] + COTA_SEP} valor={(y1 - y0) / 100} fs={10} />}
        {rotulos.map((t, i) => <text key={i} x={W / 2} y={yRot + i * INTER} fontSize={FS_ROT} textAnchor="middle" fill="var(--sb-text)">{t}</text>)}
      </Fig>
      {/* Como el pie del plano de placas («Armado de P1 - T1»): la figura ya rotula sección y acero */}
      <Pie n={n}>Armado de {r.label} - {r.nivel}.</Pie>
    </figure>
  );
}

/** Diagramas ϕPn-ϕMn de los dos ejes con sus demandas (las de todo el grupo si es columna patrón): solo la curva de
 *  diseño, con los ejes y las marcas de la memoria de placas. */
export function FigPM({ r, n }: { r: Pick<ResultadoColumna, "diagramas" | "demandas" | "patron" | "ejes_cruzados">; n: number }) {
  const W = 330, H = 300;   // el tamaño del P-M de la memoria de placas
  return (
    <figure className="my-3">
      <div className="grid grid-cols-2 gap-2">
        {(["x", "y"] as const).map((eje) => {
          const dg = r.diagramas[eje].reducido, Mk = eje === "x" ? "Mx" : "My";
          const dem = r.patron ? r.patron.demandas[eje].map((d) => ({ clave: `${d.id}|${d.extremo}|${d.etiqueta}`, M: d.M, P: d.P, dc: d.dc }))
            : r.demandas[eje].map((d) => ({ clave: d.etiqueta, M: d[Mk], P: d.P, dc: d.dc }));
          const limM = rangoLibre([...dg.M, ...dem.map((d) => d.M)].flatMap((v) => [v, -v]))[1];
          const xs = [-limM, limM], ys = rangoLibre([...dg.P, ...dem.map((d) => d.P)]);
          // Como el P-M de la memoria de placas (GraficoPMEje): mismos márgenes, relleno, marcas y leyenda
          const e = escalas(W, H, xs, ys, { l: 46, r: 14, t: 22, b: 30 });
          return (
            <Fig key={eje} w={W} h={H}>
              {/* Título como el del visor (P-MX · sismo Y-Y) y con la letra del de placas (GraficoPMEje) */}
              <text x={W / 2} y={13} fontSize={PM.fs} textAnchor="middle" fill={PM.texto} fontWeight={600}>P-{Mk} · sismo {sismoDemandas(eje, r)}</text>
              <Ejes2D e={e} xs={xs} ys={ys} etX={`${Mk} = ${eje === "x" ? "M2" : "M3"} (tonf·m)`} etY="P (tonf)" t={PM} />
              <path d={camino(e, dg.M, dg.P)} fill={PM.relleno} stroke={PM.reducido} strokeWidth={1.6} />
              {dem.map((q) => <Marca key={q.clave} x={e.X(q.M)} y={e.Y(q.P)} r={2.4} color={q.dc > 1 ? PM.ce : PM.cp} borde={PM.bordeMarca} />)}
              <Leyenda t={PM} x={e.X(-limM) + 8} y={H - 52} items={[
                { color: PM.reducido, texto: "ϕPn - ϕMn" }, { color: PM.cp, texto: "Demanda", punto: true, borde: PM.bordeMarca },
              ]} />
            </Fig>
          );
        })}
      </div>
      <Pie n={n}>Diagramas de interacción de diseño y demandas.</Pie>
    </figure>
  );
}

/** Términos de las separaciones del motor (confinamiento.py y diseno.py) escritos como fórmula. */
const TERMINO_TEX: Record<string, string> = {
  "min (b, h) / 3": "\\min(b,\\ h)/3", "min (b, h) / 2": "\\min(b,\\ h)/2", "min (b, h)": "\\min(b,\\ h)", "d / 2": "d/2",
  "d / 2 (Vs > 0)": "d/2\\ \\ (V_s > 0)", "d / 4 (Vs > 1.1√f'c·bw·d)": "d/4\\ \\ (V_s > 1.1\\sqrt{f'_c}\\,b_w d)",
};
/** Un término de So o S: «6 db» → 6 d_b; el valor fijo de la norma, «Límite»; el que fija el cortante, «Por cortante». */
function terminoSeparacion(k: string): ReactNode {
  if (/E\.060/.test(k)) return "Límite";
  if (k.startsWith("Vud")) return "Por cortante";
  const m = /^(\d+) (db|de)$/.exec(k);
  const f = m ? `${m[1]}\\,${m[2][0]}_${m[2][1]}` : TERMINO_TEX[k];
  return f ? <TexT f={f} /> : k;
}

function FigElevacion({ r, n }: { r: ResultadoColumna; n: number }) {
  const ctx = useContextoColumna(r);
  // El mismo alzado del visor, con letra de libro un poco mayor que en pantalla. El rótulo de estribos ya va en la
  // Tabla 1 y bajo la sección (Fig. 2): no se repite aquí.
  const W = 440, H = 480;
  return (
    <figure className="my-3">
      <Fig w={W} h={H}>
        <AlzadoEstribos r={r} w={W} h={H} p={{ ...PALETA_PANTALLA, columna: "#fff" }} fs={10} ctx={ctx} />
      </Fig>
      <Pie n={n}>Estribos en la altura libre y el nudo.</Pie>
    </figure>
  );
}

const ext = (e: string) => (e === "inf" ? "Inferior" : "Superior");
/** Sistema sin su cláusula, para títulos y notas («Pórticos (E.060 21.6)» → «Pórticos»). */
const sinClausula = (t: string) => t.replace(/\s*\([^)]*\)\s*$/, "");
/** Solo la primera letra en minúscula, dentro de una oración: «Dual tipo II» → «dual tipo II» (no «dual tipo ii»). */
const minInicial = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);

/** De qué modelo salen las fuerzas de las columnas, según cómo se importó el edificio. */
function origenFuerzas(ed: Edificio | null): string | null {
  if (!ed || ed.fuente === "demo") return null;
  const aux = ed.info?.modelos_auxiliares;
  if (aux?.fuerzas_columnas === "corregido") return "CM y CV de la copia con gravedad corregida (rigidez axial aumentada); SX y SY del modelo original de ETABS.";
  if (aux?.corregido_axiales && aux.metodo_gravedad === "apoyos_z") return "Fuerzas del modelo original de ETABS: con apoyos fijos en Z las columnas casi no reciben axial por gravedad.";
  return "Fuerzas del modelo original de ETABS.";
}

/** Cortante de diseño: por capacidad con Mpr (pórticos y dual II) o el menor de 2Mn/hn y el del análisis con 2.5·S. */
export function ReglaCapacidad({ capacidad, mprPorFy }: { capacidad: boolean; mprPorFy?: boolean }) {
  return capacidad
    ? <Ec f={"V_u = \\frac{M_{pr,sup} + M_{pr,inf}}{h_n} = \\frac{2\\,M_{pr}}{h_n} \\ge V_u^{análisis} \\qquad " + (mprPorFy ? "(M_{pr}:\\ 1.25 f_y,\\ \\phi = 1)" : "(M_{pr} = 1.25\\,M_n)")} ref_={mprPorFy ? "E.060 21.6.5 · Mpr del ACI 318" : "E.060 21.6.5"} />
    : <Ec f={"V_u = \\min\\left(\\frac{2\\,M_n}{h_n},\\; V_u (2.5\\,S)\\right)"} ref_="E.060 21.4.3" />;
}

/** Título de la tabla de ResistenciaCorte, numerado por la memoria en su orden; vacío con un solo rectángulo, que no lleva tabla. */
export const tituloAportes = (k: { aportes: unknown[]; s: number }, T: (t: string) => string): string =>
  (k.aportes.length > 1 ? T(`Aporte de cada rectángulo${k.s ? ` con s = ${n1(k.s)} cm` : ""} (cm, cm², tonf)`) : "");
/** ϕVn de una dirección y su comparación con Vud: los datos del rectángulo que resiste o, si son varios (T, L), su tabla. */
export function ResistenciaCorte({ k, titulo }: { k: Pick<ResultadoColumna["cortante"]["X"], "aportes" | "Vud" | "phiVn" | "dc" | "s">; titulo: string }) {
  const a = k.aportes[0];
  return (
    <>
      {k.aportes.length === 1 ? <>
        <Ec f={`b_w = ${n1(a.bw)}\\ \\text{cm} \\qquad d = ${n1(a.d)}\\ \\text{cm} \\qquad A_v = ${n2(a.Av)}\\ \\text{cm}^2${k.s ? ` \\qquad s = ${n1(k.s)}\\ \\text{cm}` : ""}`} />
        <Ec f={`V_c = ${n2(a.Vc)}\\ \\text{tonf} \\qquad V_s = ${n2(a.Vs)}\\ \\text{tonf} \\qquad V_{s,máx} = ${n2(a.Vs_max)}\\ \\text{tonf}`} />
      </> : a && (
        <TablaMem titulo={titulo} cab={["Rectángulo", <Sub b="b" s="w" />, "d", <Sub b="A" s="v" />, <Sub b="V" s="c" />, <Sub b="V" s="s" />, <>{<Sub b="V" s="s" />} máx</>]}
                  filas={k.aportes.map((q) => [q.rol, n1(q.bw), n1(q.d), n2(q.Av), n2(q.Vc), n2(q.Vs), n2(q.Vs_max)])} />
      )}
      <Ec f={`V_{ud} = ${n2(k.Vud)}\\ \\text{tonf} \\;${k.Vud <= k.phiVn ? "\\le" : ">"}\\; \\phi V_n = ${n2(k.phiVn)}\\ \\text{tonf} \\qquad (D/C)_{máx} = ${n2(k.dc)}`} />
    </>
  );
}
/** Resistencia del concreto y de los estribos. */
export const FormulaCorte = () => <Ec f={"V_c = 0.53\\sqrt{f'_c}\\left(1 + \\frac{N_u}{140 A_g}\\right) b_w d \\qquad V_s = \\frac{A_v f_y d}{s}"} ref_="E.060 11.3" />;

/** Dos sistemas: donde la norma pide una sola condición rige el más crítico (pórticos, 21.6); vacío con una sola regla. */
const sistemaCritico = (r: ResultadoColumna): string =>
  (r.cortante.X.capacidad === r.cortante.Y.capacidad ? "" : nombreSistema(r.cortante.X.capacidad ? r.sistema.X : r.sistema.Y));
const nombreSistema = (k: string): string => NOMBRES_SISTEMA_COL[k as SistemaColumna] ?? k;

// Apartados comunes de la memoria de columnas y la de una columna de sección no típica: funciones, para que las tablas se
// numeren en su orden
export const esbeltezMemoria = (r: ResultadoColumna): ReactNode => (
    <>
      <Ec f={"\\frac{k\\,l_u}{r} \\le 34 - 12\\,\\frac{M_1}{M_2} \\le 40" + (r.magnificado === false ? "" : " \\qquad \\delta_{ns} = \\frac{C_m}{1 - P_u / (0.75\\,P_c)} \\ge 1")} ref_="E.060 10.11 a 10.13" />
      <TablaMem cab={["Eje", <>k·<Sub b="l" s="u" />/r</>, "Límite", <Sub b="δ" s="ns" />, "Pu", <>0.75·<Sub b="P" s="c" /></>, "Resultado"]}
                filas={Object.entries(r.pandeo).map(([k, q]) => [k, n1(q.klu_r), n1(q.limite), q.delta.toFixed(3), n2(q.Pu), n2(q.phiPcr),
                  q.despreciable ? "Esbeltez despreciable" : q.cumple ? (r.magnificado === false ? "Sin magnificar" : "Momentos magnificados") : <b>No cumple</b>])} />
      {r.magnificado === false ? <P>Se diseña con los momentos del análisis, sin magnificación por esbeltez.</P> : <P>Solo magnificación local, con <TexT f="k = 1" /> y <TexT f="C_m = 1" />: se supone que el análisis incluye P-Δ o que el entrepiso no es desplazable (E.060 10.10).</P>}
    </>
);

export function confinamientoMemoria(r: ResultadoColumna, T: (t: string) => string): ReactNode {
  const c = r.confinamiento, critico = sistemaCritico(r), sistema = nombreSistema;
  const ashNudo = r.nudo.map((q) => q.articulo?.startsWith("21.7") ?? false);   // pórticos: Ash (21.7.3); muros: Av (11.11.2)
  const aNudo = ashNudo.every(Boolean) ? "Ash" : ashNudo.some(Boolean) ? "A" : "Av";
  const subA = (a: string): ReactNode => (a.length > 1 ? <Sub b="A" s={a.slice(1)} /> : a);     // Ash → A con subíndice sh
  return (
    <>
      <Ec f={`L_o = \\max\\left(\\frac{h_n}{6},\\ \\max(b, h),\\ 50\\ \\text{cm}\\right) = ${c.Lo.toFixed(0)}\\ \\text{cm} \\qquad S_o = ${c.So.toFixed(1)}\\ \\text{cm} \\qquad S = ${c.S.toFixed(1)}\\ \\text{cm}`} ref_={`E.060 ${c.articulo}`} />
      {/* Cada término de So y S con su cláusula; en negrita el que rige */}
      <TablaMem titulo={T("Separación de los estribos (cm)")} cab={["Separación", "E.060", "Criterio", "Valor"]} centro={[0, 1]}
                filas={([["S_o", c.articulo_So, c.terminos_So], ["S", c.articulo_S, c.terminos_S]] as const).flatMap(([sim, art, t]) => {
                  const menor = Math.min(...Object.values(t));
                  return Object.entries(t).map(([k, v], i) => [i ? "" : <TexT f={sim} />, i ? "" : art, terminoSeparacion(k), Math.abs(v - menor) < 1e-6 ? <b>{n1(v)}</b> : n1(v)]);
                })} />
      {critico && c.sistema_So && <P>Se calcularon en cada dirección con su sistema y rige la menor: <TexT f="S_o" /> del sistema {minInicial(sinClausula(sistema(c.sistema_So)))} y <TexT f="S" /> del sistema {minInicial(sinClausula(sistema(c.sistema_S ?? "")))}.</P>}
      {/* Ash de 21.6.4.1(b): solo pórticos y dual II (21.6); en muros y dual I (21.4.5) no se exige */}
      {r.ash.some((a) => a.exigido) && <>
        <Ec f={"A_{sh} \\ge 0.3\\,\\frac{s\\,b_c\\,f'_c}{f_{yt}}\\left(\\frac{A_g}{A_{ch}} - 1\\right) \\qquad A_{sh} \\ge 0.09\\,\\frac{s\\,b_c\\,f'_c}{f_{yt}}"} ref_="E.060 21.6.4.1" />
        {r.ash.some((a) => a.exigido && a.exento_21_3) && <P>El núcleo confinado resiste por sí solo todas las combinaciones, incluido el sismo: no rige la ecuación (21-3), solo la (21-4) (21.6.4.1 d).</P>}
        <TablaMem titulo={T("Refuerzo de confinamiento (cm, cm²)")} cab={["Dirección", "s", <Sub b="b" s="c" />, <Sub b="A" s="sh1" />, <Sub b="A" s="sh2" />, <Sub b="A" s="sh" />, "Estado"]}
                  filas={r.ash.filter((a) => a.exigido).map((a) => [a.rol && a.rol !== "Sección" ? `${a.direccion} · ${a.rol.toLowerCase()}` : a.direccion, n1(a.s), n1(a.bc), a.exento_21_3 ? "—" : n2(a.Ash1), n2(a.Ash2), n2(a.Ash), <Estado key="e" ok={a.estado === "Cumple"} />])} />
      </>}
      {r.nudo.length > 0 && <TablaMem titulo={T("Refuerzo transversal en el nudo (cm, cm²)")}
                cab={["Dirección", "E.060", "s", "b", <>{subA(aNudo)} mín</>, subA(aNudo), "Estado"]}
                filas={r.nudo.map((q) => [q.direccion, q.articulo ?? "11.11.2", n1(q.s), n1(q.b), n2(q.Av_min), n2(q.Av), <Estado key="e" ok={q.estado === "Cumple"} />])} />}
      {r.empalme && (r.empalme.T != null
        ? <P>Empalme por traslape {r.empalme.diametro} en la mitad central{r.empalme.confinado && <>, con estribos a <TexT f="S_o" /></>}: <TexT f={`L_s = ${n1(r.empalme.Ls)}\\ \\text{cm}`} /> ({r.empalme.cabe ? "cabe" : "no cabe"}).</P>
        : <P>Empalme mecánico {r.empalme.diametro} en la mitad central.</P>)}
    </>
  );
}

export const resumenMemoria = (r: ResultadoColumna): ReactNode => (
    <>
      <TablaMem cab={["Verificación", "D/C", "Estado"]} filas={r.verificaciones.map((v) => [v.nombre, v.ratio === null ? "—" : v.ratio > 99 ? "> 99" : n2(v.ratio), <Estado ok={v.cumple} />])} />
      <P>Resultado: la columna <b>{r.cumple ? "cumple" : r.estado_global === "falta_transversal" ? `no cumple: falta refuerzo transversal (${r.falta_transversal?.join(", ")})` : "no cumple"}</b>.</P>
    </>
);

function MemoriaColumna({ r, origen }: { r: ResultadoColumna; origen: string | null }) {
  const s = r.seccion, ent = r.entrada as { cargas?: Record<string, number[]>; opciones?: { norma_diagrama?: string }; params?: { mpr_por_fy?: boolean } };
  const cargas = ent.cargas ?? {};
  const ca = r.capacidad_axial, pt = r.patron;
  const sistema = nombreSistema;
  const mismaRegla = r.cortante.X.capacidad === r.cortante.Y.capacidad;
  // Dos sistemas: se diseña por dirección y, donde la norma pide una sola condición, rige el más crítico (pórticos, 21.6)
  const critico = sistemaCritico(r);
  const reglaVu = (capacidad: boolean) => <ReglaCapacidad capacidad={capacidad} mprPorFy={ent.params?.mpr_por_fy} />;
  const de = (o: { nivel: string; label: string }) => `${o.nivel} · ${o.label}`;
  let fig = 0, tab = 0;
  const T = (t: string) => `Tabla ${++tab}. ${t}`;
  return (
    <>
      <Encabezado elemento="Columnas de concreto armado" detalle={`Columna ${r.label} · ${r.nivel} · ${nombreSeccion(r)}`} />

      <H2>1. Datos de la columna</H2>
      <TablaParametros titulo={T("Materiales y geometría")} filas={[
        ["f'_c", `${r.fc} kgf/cm²`, "Resistencia del concreto"],
        ["f_y", `${r.fy} kgf/cm²`, "Fluencia del acero"],
        ...(s.circular ? [["D", `${+s.D.toFixed(1)} cm`, "Diámetro de la sección"] as [string, string, string]]
          : [["b", `${+(s.caja[2] - s.caja[0]).toFixed(1)} cm`, "Ancho de la sección (X)"], ["h", `${+(s.caja[3] - s.caja[1]).toFixed(1)} cm`, "Peralte de la sección (Y)"]] as [string, string, string][]),
        ...(r.angulo ? [["\\theta", `${r.angulo}°`, "Giro de la sección"] as [string, string, string]] : []),
        ["r", `${s.rc} cm`, "Recubrimiento"],
        ["h_n", `${r.hn.toFixed(2)} m`, "Altura libre"],
        ["h_v", `${r.h_viga.toFixed(2)} m`, "Peralte de la viga"],
        ["A_s", s.texto_acero, "Refuerzo longitudinal"],
        ["A_v", rotuloEstribosColumna(r), "Refuerzo transversal"],
      ]} />
      <P>Sistema estructural: {r.sistema.X === r.sistema.Y ? sistema(r.sistema.X) : (r.ejes_cruzados ? ["Y", "X"] as const : ["X", "Y"] as const).map((d) => `${sismoDe(d, r.ejes_cruzados)}: ${sistema(r.sistema[d])}`).join(" · ")}. Controla el extremo {ext(r.extremo).toLowerCase()}.</P>
      {critico && <P>Con dos sistemas, el diseño se hizo por dirección con las disposiciones de cada uno; donde la norma pide una sola condición para la columna se aplican las del sistema más crítico: {minInicial(sinClausula(critico))}.</P>}
      <Ec f={`\\rho = \\frac{A_s}{A_g} = ${(s.rho * 100).toFixed(2)}\\% \\qquad 1\\% \\le \\rho \\le 6\\%`} ref_={critico ? "E.060 10.9.1 y 21.6.3.1" : "E.060 10.9.1"} />

      <H2>2. Cargas y combinaciones</H2>
      {origen && <P>{origen}</P>}
      <TablaMem titulo={T("Cargas de servicio en el extremo que controla (tonf, tonf·m; P > 0 en compresión)")} cab={["Caso", "P", "Mx", "My", "Vx", "Vy"]}
                filas={["CM", "CV", "SX", "SY", ...(cargas.SZ ? ["SZ"] : [])].map((k) => [k, ...(cargas[k] ?? [0, 0, 0, 0, 0]).map(n2)])} />
      {/* La cláusula de las combinaciones, al pie de su fórmula (como en zapatas), no en el título de la tabla */}
      <Ec f={`\\text{Últimas: } 1.4\\,CM + 1.7\\,CV,\\quad 1.25\\,(CM + CV) \\pm S${cargas.SZ ? " \\pm SZ" : ""},\\quad 0.9\\,CM \\pm S${cargas.SZ ? " \\pm SZ" : ""}`} ref_="E.060 9.2.1 y 9.2.3" />
      {/* Las de gravedad vienen en X-X y en Y-Y con la misma etiqueta: una sola fila */}
      <TablaMem titulo={T("Combinaciones de diseño")} cab={["Combinación", "Pu", "Mux", "Muy", "Vux", "Vuy"]}
                filas={r.combinaciones.filter((k, i, l) => l.findIndex((q) => q.etiqueta === k.etiqueta) === i)
                  .map((k) => [k.etiqueta, n2(k.P), n2(k.Mx), n2(k.My), n2(k.Vx), n2(k.Vy)])} />
      {pt && <>
        <P>
          Columna patrón de {pt.miembros.length} columnas en {new Set(pt.miembros.map((m) => m.nivel)).size} pisos: en flexocompresión se verifica cada terna (Pu, Mux, Muy)
          de cada combinación, extremo, piso y columna, sin envolvente; en cortante, la envolvente del grupo.
          {pt.miembros.some((m) => m.ejes_cruzados) && " En las columnas con la sección girada (↻), Mx y My van en los ejes del patrón."}
        </P>
        <TablaMem titulo={T("Columnas del grupo")} cab={["Columna", "D/C flexión", "Gobierna", "D/C cortante", "Estado"]}
                  filas={pt.miembros.map((m) => [de(m) + (m.ejes_cruzados ? " ↻" : "") + (m.activa ? " (patrón)" : ""), n2(m.dc_flexion),
                    m.gobernante ? `${m.gobernante.combinacion}, ${ext(m.gobernante.extremo).toLowerCase()}` : "—", n2(m.dc_corte), <Estado ok={m.cumple} />])} />
      </>}

      <H2>3. Esbeltez</H2>
      {esbeltezMemoria(r)}

      <H2>4. Flexocompresión</H2>
      <P>Diagrama de interacción por compatibilidad de deformaciones (<TexT f={"\\varepsilon_{cu} = 0.003"} />, bloque de Whitney){r.demandas.criterio === "Radial (P, Mx, My)" ? " en 72 orientaciones del eje neutro" : ""}{ent.opciones?.norma_diagrama ? `; ϕ según ${ent.opciones.norma_diagrama}` : ""}.</P>
      <Ec f={`P_o = 0.85 f'_c (A_g - A_{st}) + f_y A_{st} = ${n2(ca.Po)}\\ \\text{tonf} \\qquad \\phi P_{n,máx} = 0.80\\,\\phi\\,P_o = ${n2(ca.phiPn_max)}\\ \\text{tonf}`} />
      <TablaMem titulo={T("Demanda y capacidad uniaxial")} cab={["Combinación", "Pu", "Mux", "D/C P-Mx", "Muy", "D/C P-My"]}
                filas={filasUniaxial(r.demandas.x, r.demandas.y).map((q) => [q.etiqueta, n2(q.P), n2(q.Mx), q.dcx === undefined ? "—" : n2(q.dcx), n2(q.My), q.dcy === undefined ? "—" : n2(q.dcy)])} />
      {pt
        ? <TablaMem titulo={T(`Flexocompresión biaxial de las columnas del grupo: ${r.demandas.criterio}`)} cab={["Columna", "Extremo", "Combinación", "Pu", "Mux", "Muy", "D/C"]}
                    filas={pt.pares.map((q) => [de(q), ext(q.extremo), q.combinacion, n2(q.Pu), n2(q.Mux), n2(q.Muy), q.dc > 1 ? <b>{n2(q.dc)}</b> : n2(q.dc)])} />
        : <TablaMem titulo={T(`Flexocompresión biaxial: ${r.demandas.criterio}`)} cab={["Combinación", "Pu", "Mux", "Muy", "D/C", "Estado"]}
                    filas={r.demandas.biaxial.map((d) => [d.etiqueta, n2(d.P), n2(d.Mx), n2(d.My), n2(d.dc), <Estado ok={d.dc <= 1} />])} />}
      <FigPM r={r} n={++fig} />

      <H2>5. Cortante por capacidad</H2>
      {pt && (
        <TablaMem titulo={T("Envolvente del cortante de diseño del grupo (tonf)")} cab={["Dir.", "Vud", "ϕVn", "D/C", "Columna", "Extremo", "Combinación"]}
                  filas={(["X", "Y"] as const).flatMap((d) => {
                    const e = pt.cortante[d].envolvente;
                    return e ? [[direccionCorte(d, r.ejes_cruzados), n2(e.Vud), n2(e.phiVn), n2(e.dc), de(e), ext(e.extremo), e.combinacion]] : [];
                  })} />
      )}
      {mismaRegla && reglaVu(r.cortante.X.capacidad)}
      <FormulaCorte />
      {(["X", "Y"] as const).map((d) => {
        const k = r.cortante[d];
        return (
          <div key={d}>
            <H3>Dirección {direccionCorte(d, r.ejes_cruzados)}{mismaRegla ? "" : ` · ${sinClausula(sistema(k.sistema))}`}</H3>
            {!mismaRegla && reglaVu(k.capacidad)}
            <TablaMem titulo={T(`Cortante de diseño en ${direccionCorte(d, r.ejes_cruzados)} (tonf, tonf·m)`)} cab={["Combinación", "Pu", k.capacidad ? "Mpr" : "Mn", <>2M/<Sub b="h" s="n" /></>, "Vu", <><Sub b="V" s="u" /> (2.5S)</>, <Sub b="V" s="ud" />, "ϕVn", "D/C"]}
                      filas={k.filas.map((f) => [f.combinacion, n2(f.Pu), n2(f.Mn), n2(f.Vn), n2(f.Vu), n2(f.V25), Math.abs(f.Vud - k.Vud) < 1e-6 ? <b>{n2(f.Vud)}</b> : n2(f.Vud),
                        f.phiVn === undefined ? "—" : n2(f.phiVn), f.dc === undefined ? "—" : f.dc.toFixed(3)])} />
            <ResistenciaCorte k={k} titulo={tituloAportes(k, T)} />
          </div>
        );
      })}

      <H2>6. Confinamiento y refuerzo transversal</H2>
      {confinamientoMemoria(r, T)}
      <FigSeccion r={r} n={++fig} />
      <FigElevacion r={r} n={++fig} />

      <H2>7. Resumen de verificaciones</H2>
      {resumenMemoria(r)}
    </>
  );
}

const ANCHO_HOJA = 700;

export function ModalMemoriaColumna() {
  const s = useBeamStore();
  const cs = useColumnStore();
  const zm = useZoomMemoria(ANCHO_HOJA), { zoom, visor } = zm;
  const hoja = useRef<HTMLDivElement>(null);
  const r = cs.columnaActiva ? cs.disenos[cs.columnaActiva] : undefined;
  // La memoria siempre con el diseño completo (superficie P-Mx-My): si se abrió con el rápido, se completa
  const completar = cs.completar, incompleto = r?.completo === false && !cs.ocupado;
  useEffect(() => { if (incompleto) void completar(); }, [incompleto, completar]);
  if (!r) {
    return (
      <VentanaModal titulo="Memoria de cálculo" ancho={420} onCerrar={s.cerrarModal}>
        <p className="px-4 py-6 text-center text-[11px] text-[var(--sb-text-dim)]">Seleccione una columna en la planta o en la vista 3D para generar su memoria de cálculo.</p>
      </VentanaModal>
    );
  }
  const barra = (
    <BarraMemoria hoja={hoja} nombre={`Columna ${r.label}`} zoom={zm}>
      <span className="text-[var(--sb-text)]">Columna {r.label} · {r.nivel}</span>
      {modoBackend() !== "electron" && <span>(diseño precalculado del ejemplo)</span>}
    </BarraMemoria>
  );
  return (
    <VentanaModal titulo="Memoria de cálculo" ancho={900} alto={660} onCerrar={s.cerrarModal} barra={barra} redimensionable>
      <div ref={visor} className="min-h-full w-fit min-w-full bg-[#e5e7eb] p-4 dark:bg-[#2a2f36]">
        <div ref={hoja} className="sb-imprimible mx-auto select-text bg-white px-14 py-12 font-serif text-[13px] leading-[1.45] text-black shadow-md" style={{ zoom, width: ANCHO_HOJA }}>
          <MemoriaColumna r={r} origen={origenFuerzas(s.edificio)} />
        </div>
      </div>
    </VentanaModal>
  );
}

/** Una fila por combinación, con su propio Pu: P-Mx se verifica con las del sismo en Y y P-My con las del X (las de
 *  gravedad, en las dos). */
function filasUniaxial(dx: { etiqueta: string; P: number; Mx: number; My: number; dc: number }[], dy: typeof dx) {
  // La de gravedad (sin sismo) es la misma en X-X y en Y-Y: una sola fila, sin la dirección
  const clave = (e: string) => (/CS|S[XY]/.test(e) ? e : e.replace(/\s*\((X-X|Y-Y)\)$/, ""));
  const filas = new Map<string, { etiqueta: string; P: number; Mx: number; My: number; dcx?: number; dcy?: number }>();
  dx.forEach((d) => filas.set(clave(d.etiqueta), { etiqueta: clave(d.etiqueta), P: d.P, Mx: d.Mx, My: d.My, dcx: d.dc }));
  dy.forEach((d) => {
    const q = filas.get(clave(d.etiqueta));
    if (q) q.dcy = d.dc; else filas.set(clave(d.etiqueta), { etiqueta: clave(d.etiqueta), P: d.P, Mx: d.Mx, My: d.My, dcy: d.dc });
  });
  const todas = [...filas.values()];
  return [...todas.filter((q) => q.dcx !== undefined && q.dcy !== undefined), ...todas.filter((q) => q.dcx === undefined || q.dcy === undefined)];
}
