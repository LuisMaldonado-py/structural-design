import { Copy } from "lucide-react";
import { reglaMuroAlb } from "../../lib/sistemaProyecto";
import { useState } from "react";
import { backend } from "../../api/backend";
import { useBeamStore, type AlcanceVigas } from "../../store/useBeamStore";
import { disenarColumnas } from "../layout/MenuYToolbar";
import { useColumnStore } from "../../store/useColumnStore";
import { useMuroStore } from "../../store/useMuroStore";
import { planoMuro } from "../../lib/planoMuro";
import { planoCimentacionDe, type HojaPlano } from "../../lib/planoCimentacion";
import { resultadoVigente, useCimentacionStore } from "../../store/useCimentacionStore";
import { grupoTipico } from "../../lib/planoLosa";
import { hojaLosasPiso, hojasLosasEdificio, useLosaStore } from "../../store/useLosaStore";
import { elevacionMuro, hojaAlbanileria } from "../../lib/planoAlbanileria";
import { murosDe, resultadoVigente as albanileriaVigente, useAlbanileriaStore } from "../../store/useAlbanileriaStore";
import { hojaEscaleras, planoEscalera } from "../../lib/planoEscalera";
import { escaleraActiva, resultadoVigente as escalerasVigentes, useEscaleraStore } from "../../store/useEscaleraStore";
import type { CapaCad, EstilosCad } from "../../types/beamDTO";
import { CAPAS_DE_MODO, CLAVE_FORMATOS, ESTILOS_DEFECTO, FORMATO_BASE, PREFIJO_FORMATO, aciHex, leerFormatos } from "../../lib/estiloAutocad";

export { ESTILOS_DEFECTO, aciHex };
import { PanelDetalles } from "./PanelDetalles";
import { VentanaModal } from "./VentanaModal";

const PREFIJO = PREFIJO_FORMATO;
const TIPOS_LINEA = ["Continuous", "HIDDEN", "HIDDEN2", "DASHED", "DASHED2", "CENTER", "CENTER2", "DASHDOT", "DOT"];
const GROSORES = [0.0, 0.05, 0.09, 0.13, 0.15, 0.18, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.53, 0.6, 0.7, 0.8, 1.0];
const NOMBRES_ACI: Record<number, string> = { 1: "Rojo", 2: "Amarillo", 3: "Verde", 4: "Cian", 5: "Azul", 6: "Magenta", 7: "Blanco / negro", 8: "Gris", 9: "Gris claro", 11: "Salmón", 12: "Rojo oscuro", 14: "Granate", 140: "Celeste", 153: "Azul acero", 251: "Gris oscuro" };

const CLAVE_LS = CLAVE_FORMATOS;
const guardarFormatos = (f: Record<string, EstilosCad>) => {
  try { localStorage.setItem(CLAVE_LS, JSON.stringify(f)); } catch { /* sin almacenamiento: solo esta sesión */ }
};
const copia = (e: EstilosCad): EstilosCad => JSON.parse(JSON.stringify(e)) as EstilosCad;

/**
 * Placas: el cuadro de las placas abiertas del nivel de la placa activa, cada una con el plano de su vista AUTOCAD (el
 * motor solo lo ubica y lo pasa a AutoCAD con las capas y estilos del formato).
 */
async function exportarPlacas(destino: "autocad" | "archivo", estilos: EstilosCad, alcance: "actual" | "nivel" | "todas"): Promise<void> {
  const b = useBeamStore.getState(), ms = useMuroStore.getState();
  const nivel = ms.muroActivo ? ms.muroActivo.slice(0, ms.muroActivo.indexOf("|")) : b.nivel;
  const ids = (alcance === "actual" ? [ms.muroActivo ?? ""] : Object.keys(ms.secciones).filter((id) => alcance === "todas" || id.startsWith(`${nivel}|`)))
    .filter((id) => ms.secciones[id]).sort();
  if (!ids.length) { b.setMensaje("Abra el diseño de una placa para dibujarla en AutoCAD."); return; }
  const planos = ids.map((id) => planoMuro(ms.secciones[id], { nivel: id.slice(0, id.indexOf("|")), label: id.slice(id.indexOf("|") + 1) }, ms.materiales.fc, ms.materiales.fy));
  if (destino === "autocad") {
    b.setMensaje(`Dibujando ${planos.length} placa(s) de ${nivel} en AutoCAD: haga clic en el punto de inserción…`);
    const r = await backend.enviarAutocadMuros(planos, estilos);
    b.setMensaje(r.mensaje);
    return;
  }
  b.setMensaje(`Generando el cuadro de ${planos.length} placa(s) de ${nivel} en .dxf…`);
  const r = await backend.exportarDxfMuros(planos, estilos);
  if (!r.generado || !r.contenido) { b.setMensaje(r.mensaje); return; }
  const ruta = await backend.guardarArchivo(`Placas ${nivel}.dxf`.replace(/[\/:*?"<>|]/g, "_"), r.contenido, { nombre: "Dibujo DXF", extensiones: ["dxf"] });
  b.setMensaje(ruta ? `Cuadro de placas guardado: ${ruta}` : "Guardado cancelado.");
}

/** Cimentación: la hoja que muestra «Mostrar: Plano» en la planta de la base (planta y detalle de vigas de cimentación). */
async function exportarCimentacion(destino: "autocad" | "archivo", estilos: EstilosCad): Promise<void> {
  const b = useBeamStore.getState(), cim = useCimentacionStore.getState();
  // Con albañilería, la planta lleva sus cimientos corridos y sobrecimientos, y la hoja sus cortes
  const edCim = cim.edificioCim, edBase = edCim ?? b.edificio;
  const hoja = edBase ? planoCimentacionDe(edBase, edCim ? {} : b.offsetsApoyos, { ...cim, vigente: resultadoVigente(cim) }, albanileriaVigente(useAlbanileriaStore.getState()), reglaMuroAlb(b.config, b.colorArea), useAlbanileriaStore.getState().linderos) : null;
  if (!hoja) { b.setMensaje("Verifique la cimentación (planta de la base) antes de dibujar su plano."); return; }
  const plano = hoja.planos, aviso = hoja.avisos.length ? ` Revise: ${hoja.avisos.join("; ")}.` : "";
  if (destino === "autocad") {
    b.setMensaje("Dibujando el plano de cimentación en AutoCAD: haga clic en el punto de inserción…");
    const r = await backend.enviarAutocadCimentacion(plano, estilos);
    b.setMensaje(r.mensaje + aviso);
    return;
  }
  b.setMensaje("Generando el plano de cimentación en .dxf…");
  const r = await backend.exportarDxfCimentacion(plano, estilos);
  if (!r.generado || !r.contenido) { b.setMensaje(r.mensaje); return; }
  const ruta = await backend.guardarArchivo("Cimentacion.dxf", r.contenido, { nombre: "Dibujo DXF", extensiones: ["dxf"] });
  b.setMensaje(ruta ? `Plano de cimentación guardado: ${ruta}` : "Guardado cancelado.");
}

/** Losas: la planta del nivel activo (la de su piso patrón si es típico) o todas: una por piso típico y una por nivel suelto. */
async function exportarLosas(destino: "autocad" | "archivo", estilos: EstilosCad, alcance: "nivel" | "tipicos"): Promise<void> {
  const b = useBeamStore.getState(), st = useLosaStore.getState();
  if (!b.edificio) return;
  const ctx = { ed: b.edificio, offs: b.offsetsApoyos, esAlb: reglaMuroAlb(b.config, b.colorArea) };
  const grupo = grupoTipico(st.tipicos, b.nivel);
  const hoja: (HojaPlano & { faltan?: string[] }) | null = alcance === "tipicos" ? hojasLosasEdificio(st, ctx) : hojaLosasPiso(b.nivel, st, ctx);
  if (!hoja || !hoja.planos.length) { b.setMensaje(`Diseñe las losas de ${grupo?.patron ?? b.nivel} antes de dibujar su plano.`); return; }
  const faltan = hoja.faltan?.length ? ` Sin diseñar: ${hoja.faltan.join(", ")}.` : "";
  const aviso = (hoja.avisos.length ? ` Revise: ${hoja.avisos.join("; ")}.` : "") + faltan;
  if (destino === "autocad") {
    b.setMensaje("Dibujando el plano de losas en AutoCAD: haga clic en el punto de inserción…");
    const r = await backend.enviarAutocadLosas(hoja.planos, estilos);
    b.setMensaje(r.mensaje + aviso);
    return;
  }
  b.setMensaje("Generando el plano de losas en .dxf…");
  const r = await backend.exportarDxfLosas(hoja.planos, estilos);
  if (!r.generado || !r.contenido) { b.setMensaje(r.mensaje); return; }
  const ruta = await backend.guardarArchivo(`${alcance === "tipicos" ? "Losas" : `Losas ${b.nivel}`}.dxf`.replace(/[\/:*?"<>|]/g, "_"), r.contenido, { nombre: "Dibujo DXF", extensiones: ["dxf"] });
  b.setMensaje(ruta ? `Plano de losas guardado: ${ruta}` : "Guardado cancelado.");
}

/** Albañilería: la elevación del muro activo, o la hoja con las elevaciones (del nivel o de todos), los cortes de cimiento y los cuadros. */
async function exportarAlbanileria(destino: "autocad" | "archivo", estilos: EstilosCad, alcance: "muro" | "nivel" | "todo"): Promise<void> {
  const b = useBeamStore.getState(), st = useAlbanileriaStore.getState();
  const res = albanileriaVigente(st);
  const muros = murosDe(res);
  const activo = muros.find((m) => m.id === st.muroActivo) ?? muros[0];
  if (!res || !activo) { b.setMensaje("Diseñe los muros de albañilería antes de dibujar sus planos."); return; }
  const elevacion = alcance === "muro" ? elevacionMuro(res, activo.id) : null;
  const hoja = elevacion ? { planos: [elevacion], avisos: [] as string[] }
    : hojaAlbanileria(res, muros.filter((m) => alcance === "todo" || m.nivel === activo.nivel).map((m) => m.id), useAlbanileriaStore.getState().linderos);
  const aviso = hoja.avisos.length ? ` Revise: ${hoja.avisos.join("; ")}.` : "";
  if (destino === "autocad") {
    b.setMensaje("Dibujando los planos de albañilería en AutoCAD: haga clic en el punto de inserción…");
    const r = await backend.enviarAutocadAlbanileria(hoja.planos, estilos);
    b.setMensaje(r.mensaje + aviso);
    return;
  }
  b.setMensaje("Generando los planos de albañilería en .dxf…");
  const r = await backend.exportarDxfAlbanileria(hoja.planos, estilos);
  if (!r.generado || !r.contenido) { b.setMensaje(r.mensaje); return; }
  const nombre = alcance === "muro" ? `Muro ${activo.label} ${activo.nivel}` : alcance === "nivel" ? `Albanileria ${activo.nivel}` : "Albanileria";
  const ruta = await backend.guardarArchivo(`${nombre}.dxf`.replace(/[\/:*?"<>|]/g, "_"), r.contenido, { nombre: "Dibujo DXF", extensiones: ["dxf"] });
  b.setMensaje(ruta ? `Planos de albañilería guardados: ${ruta}` : "Guardado cancelado.");
}

/** Escaleras: el detalle del tramo activo o la hoja con todos los tramos. */
async function exportarEscaleras(destino: "autocad" | "archivo", estilos: EstilosCad, alcance: "tramo" | "todos"): Promise<void> {
  const b = useBeamStore.getState(), st = useEscaleraStore.getState();
  const res = escalerasVigentes(st), { e, r } = escaleraActiva(st);
  if (!res || !e) { b.setMensaje("Defina un tramo de escalera antes de dibujar su detalle."); return; }
  const planos = alcance === "tramo" ? [planoEscalera(e, r, st.config, { escaleras: st.escaleras, resultados: res.escaleras })] : hojaEscaleras(st.escaleras, res.escaleras, st.config);
  if (destino === "autocad") {
    b.setMensaje("Dibujando el detalle de escaleras en AutoCAD: haga clic en el punto de inserción…");
    b.setMensaje((await backend.enviarAutocadEscaleras(planos, estilos)).mensaje);
    return;
  }
  b.setMensaje("Generando el detalle de escaleras en .dxf…");
  const d = await backend.exportarDxfEscaleras(planos, estilos);
  if (!d.generado || !d.contenido) { b.setMensaje(d.mensaje); return; }
  const ruta = await backend.guardarArchivo(`${alcance === "tramo" ? `Escalera ${e.nombre || e.id}` : "Escaleras"}.dxf`.replace(/[\/:*?"<>|]/g, "_"), d.contenido, { nombre: "Dibujo DXF", extensiones: ["dxf"] });
  b.setMensaje(ruta ? `Detalle de escaleras guardado: ${ruta}` : "Guardado cancelado.");
}

/** Lo que la ventana lleva a AutoCAD: el plano de los elementos diseñados o un detalle típico. */
const PESTANAS = [{ id: "elementos", titulo: "Elementos" }, { id: "detalles", titulo: "Detalles típicos" }] as const;

/** `sinElementos`: el modo activo no tiene un plano que dibujar; solo quedan los detalles típicos. */
export function ModalExportarDxf({ sinElementos }: { sinElementos?: boolean }) {
  const [pestana, setPestana] = useState<(typeof PESTANAS)[number]["id"]>(sinElementos ? "detalles" : "elementos");
  const [pieDetalles, setPieDetalles] = useState<HTMLDivElement | null>(null);
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const enviarAutocad = useBeamStore((s) => s.enviarAutocad);
  const [formatos, setFormatos] = useState(leerFormatos);
  const [nombre, setNombre] = useState<string>(() => {
    try { return localStorage.getItem(`${CLAVE_LS}-activo`) ?? FORMATO_BASE; } catch { return FORMATO_BASE; }
  });
  const [e, setE] = useState<EstilosCad>(() => copia(formatos[nombre] ?? ESTILOS_DEFECTO));
  const [aviso, setAviso] = useState<string | null>(null);
  // Alcance del plano según el modo: vigas (activa, un tramo o todas), columnas y placas (actual, nivel o todas)
  const modo = useBeamStore((s) => s.modoDiseno);
  const nTramos = useBeamStore((s) => (s.vigaActiva ? s.disenos[s.vigaActiva]?.tramos_render.length ?? 0 : 0));
  const [alcance, setAlcance] = useState<string>(modo === "vigas" ? "viga" : modo === "albanileria" ? "muro" : modo === "escaleras" ? "tramo" : "nivel");
  const opcionesAlcance: [string, string][] = modo === "columnas"
    ? [["seccion", "Sección de la columna activa"], ["nivel", "Cuadro del nivel"], ["todas", "Cuadro de todas las columnas"]]
    : modo === "placas" ? [["actual", "Placa activa"], ["nivel", "Placas del nivel"], ["todas", "Todas las placas abiertas"]]
    : modo === "cimentacion" ? [["plano", "Planta de cimentación y vigas de cimentación"]]
    : modo === "losas" ? [["nivel", "Planta de losas del nivel"], ["tipicos", "Todas las plantas (una por piso típico)"]]
    : modo === "albanileria" ? [["muro", "Elevación del muro activo"], ["nivel", "Muros del nivel, cortes y cuadros"], ["todo", "Todos los muros, cortes y cuadros"]]
    : modo === "escaleras" ? [["tramo", "Tramo activo"], ["todos", "Todos los tramos"]]
    : [["viga", "Viga activa"], ...Array.from({ length: nTramos }, (_, k) => [`tramo:${k}`, `Tramo ${k + 1} de la viga activa`] as [string, string]), ["todas", "Todas las vigas diseñadas"]];

  const elegir = (n: string) => { setNombre(n); setE(copia(formatos[n] ?? ESTILOS_DEFECTO)); };
  const setCapa = (i: number, parcial: Partial<CapaCad>) => setE({ ...e, capas: e.capas.map((c, k) => (k === i ? { ...c, ...parcial } : c)) });
  // Solo las capas que usa el plano de este modo; el estilo de texto y de cotas es el de la plantilla (no se edita aquí)
  const delModo = CAPAS_DE_MODO[modo] ?? CAPAS_DE_MODO.vigas;

  const nuevo = () => {
    let k = Object.keys(formatos).length + 1;
    while (formatos[`${PREFIJO} ${k}`]) k++;
    const n = `${PREFIJO} ${k}`;
    const f = { ...formatos, [n]: { ...copia(e), formato: n } };
    setFormatos(f);
    guardarFormatos(f);
    setNombre(n);
  };
  const eliminar = () => {
    const f = { ...formatos };
    delete f[nombre];
    setFormatos(f);
    guardarFormatos(f);
    elegir(FORMATO_BASE);
  };
  const copiarDeAutocad = async () => {
    setAviso(null);
    const r = await backend.autocadEstilos(e.capas.map((c) => c.nombre), e.texto.estilo);
    if (!r.leido) { setAviso(r.mensaje); return; }
    const porNombre = new Map(r.capas.map((c) => [c.nombre, c]));
    setE({
      ...e, capas: e.capas.map((c) => {
        const a = porNombre.get(c.nombre);
        return a ? { ...c, color: a.color, linetype: a.linetype, lineweight: a.lineweight ?? c.lineweight } : c;
      }),
      texto: { ...e.texto, ...(r.texto?.fuente ? { fuente: r.texto.fuente } : {}), ...(r.texto?.factor_ancho ? { factor_ancho: r.texto.factor_ancho } : {}) },
    });
    setAviso(`${r.mensaje} Las capas que no existen en el dibujo conservan sus valores.`);
  };
  /**
   * Destino del plano: «autocad» lo inserta en el AutoCAD abierto con un clic; «archivo» lo guarda como .dxf sin AutoCAD.
   * Columnas: el cuadro del nivel de la columna activa (las diseñadas en la sesión).
   */
  const exportarInterno = async (destino: "autocad" | "archivo") => {
    const f = { ...formatos, [nombre]: { ...e, formato: nombre } };
    guardarFormatos(f);
    try { localStorage.setItem(`${CLAVE_LS}-activo`, nombre); } catch { /* sin almacenamiento */ }
    cerrar();
    const estilos = { ...e, formato: nombre };
    const b = useBeamStore.getState();
    if (b.modoDiseno === "placas") {
      await exportarPlacas(destino, estilos, alcance as "actual" | "nivel" | "todas");
      return;
    }
    if (b.modoDiseno === "cimentacion") {
      await exportarCimentacion(destino, estilos);
      return;
    }
    if (b.modoDiseno === "losas") {
      await exportarLosas(destino, estilos, alcance === "tipicos" ? "tipicos" : "nivel");
      return;
    }
    if (b.modoDiseno === "albanileria") {
      await exportarAlbanileria(destino, estilos, alcance as "muro" | "nivel" | "todo");
      return;
    }
    if (b.modoDiseno === "escaleras") {
      await exportarEscaleras(destino, estilos, alcance === "todos" ? "todos" : "tramo");
      return;
    }
    if (b.modoDiseno !== "columnas") {
      const av: AlcanceVigas = alcance === "todas" ? { tipo: "todas" } : alcance.startsWith("tramo:") ? { tipo: "tramo", tramo: Number(alcance.slice(6)) } : { tipo: "viga" };
      await (destino === "autocad" ? enviarAutocad(estilos, av) : b.guardarDxf(estilos, av));
      return;
    }
    const sigue = () => useBeamStore.getState().edificioOriginal === b.edificioOriginal;      // false: se abrió otro modelo
    // Todas las columnas: las que no tienen diseño se diseñan antes de dibujar el cuadro
    if (alcance === "todas") {
      b.setMensaje("Diseñando las columnas sin diseño antes de dibujar el cuadro…");
      await disenarColumnas();
      if (!sigue()) return;
    }
    const nivel = (() => {
      const c = useColumnStore.getState();
      return (c.columnaActiva && c.disenos[c.columnaActiva]?.nivel) || b.nivel;
    })();
    // El plano se arma con los resultados del motor: lo editado sin «Calcular» se recalcula antes de dibujar
    const editadas = Object.values(useColumnStore.getState().pendiente).some(Boolean);
    if (editadas || useColumnStore.getState().ocupado) {
      if (editadas) b.setMensaje("Recalculando las columnas con el armado editado antes de dibujar…");
      try {
        await useColumnStore.getState().calcularPendientes();
      } catch (err) {
        if (!sigue()) return;
        b.setMensaje(`No se dibujó: no se pudieron recalcular las columnas editadas (${err instanceof Error ? err.message : String(err)}).`);
        return;
      }
    }
    const cs = useColumnStore.getState();
    const ids = alcance === "seccion" ? (cs.columnaActiva && cs.resumen[cs.columnaActiva] ? [cs.columnaActiva] : [])
      : Object.values(cs.resumen).filter((r) => alcance === "todas" || r.nivel === nivel).map((r) => r.id);
    if (!ids.length) { b.setMensaje(alcance === "seccion" ? "Diseñe la columna activa antes de dibujarla." : "No hay columnas diseñadas para dibujar."); return; }
    // Tras abrir un proyecto el motor no tiene sus diseños: los niveles que faltan se diseñan antes (como «todas»)
    const faltan = await backend.columnasSinDiseno(ids);
    if (!sigue()) return;
    if (faltan.length) {
      b.setMensaje("Diseñando las columnas sin diseño en esta sesión antes de dibujar el cuadro…");
      for (const nv of new Set(faltan.map((i) => cs.resumen[i]?.nivel).filter(Boolean))) await useColumnStore.getState().disenarTodas(nv);
      if (!sigue()) return;
    }
    if (destino === "autocad") {
      b.setMensaje(`Dibujando ${ids.length} columna(s) de ${nivel} en AutoCAD: haga clic en el punto de inserción…`);
      const r = await backend.enviarAutocadColumnas(ids, estilos);
      b.setMensaje(r.mensaje);
      return;
    }
    b.setMensaje(`Generando el cuadro de ${ids.length} columna(s) de ${nivel} en .dxf…`);
    const r = await backend.exportarDxfColumnas(ids, estilos);
    if (!r.generado || !r.contenido) { b.setMensaje(r.mensaje); return; }
    const ruta = await backend.guardarArchivo(`Columnas ${nivel}.dxf`.replace(/[\/:*?"<>|]/g, "_"), r.contenido, { nombre: "Dibujo DXF", extensiones: ["dxf"] });
    b.setMensaje(ruta ? `Cuadro de columnas guardado: ${ruta}` : "Guardado cancelado.");
  };

  const cab = "px-1.5 py-1 text-left font-normal text-[var(--sb-text-dim)]";
  // Todos los módulos: si el motor o AutoCAD fallan, el error queda en la barra de estado
  const exportar = async (destino: "autocad" | "archivo") => {
    try {
      await exportarInterno(destino);
    } catch (err) {
      useBeamStore.getState().setMensaje(`No se pudo ${destino === "autocad" ? "enviar el plano a AutoCAD" : "guardar el .dxf"}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  return (
    <VentanaModal titulo="Plano en AutoCAD" ancho={980} alto={640} onCerrar={cerrar} redimensionable
                  barra={
                    <div className="flex h-[24px] shrink-0 items-end gap-[2px] border-b border-[var(--sb-border)] bg-[var(--sb-panel)] pl-2 text-[11px]">
                      {PESTANAS.map((q) => (
                        <button key={q.id} type="button" disabled={q.id === "elementos" && sinElementos} onClick={() => setPestana(q.id)}
                                className={`h-[21px] shrink-0 rounded-t-[3px] border border-b-0 px-2.5 disabled:opacity-45 ${pestana === q.id ? "border-[var(--sb-border)] bg-[var(--sb-bg)]" : "border-transparent text-[var(--sb-text-dim)] enabled:hover:bg-[var(--sb-hover-ui)]"}`}>
                          {q.titulo}
                        </button>
                      ))}
                    </div>}
                  pie={pestana === "detalles" ? <div ref={setPieDetalles} className="flex min-w-0 flex-1 items-center gap-2" /> : <>
                    <button type="button" className="sb-btn" onClick={() => setE(copia({ ...ESTILOS_DEFECTO, formato: nombre }))}>Restaurar valores</button>
                    <button type="button" className="sb-btn flex items-center gap-1" onClick={() => void copiarDeAutocad()}><Copy size={11} /> Copiar estilos de AutoCAD</button>
                    <div className="flex-1" />
                    <button type="button" className="sb-btn w-[96px]" title="Guarda el plano como archivo .dxf, sin necesidad de AutoCAD" onClick={() => void exportar("archivo")}>Guardar .dxf</button>
                    <button type="button" className="sb-btn sb-btn-primary w-[120px]" title="Inserta el plano en el AutoCAD abierto: haga clic en el punto de inserción" onClick={() => void exportar("autocad")}>Enviar a AutoCAD</button>
                    <button type="button" className="sb-btn w-[76px]" onClick={cerrar}>Cancelar</button>
                  </>}>
      {pestana === "detalles" ? <PanelDetalles estilos={{ ...e, formato: nombre }} pie={pieDetalles} alCerrar={cerrar} /> : <div className="px-3 py-2 text-[11px]">
        <div className="mb-1 text-[var(--sb-text-dim)]">Alcance</div>
        <select className="sb-input mb-2 w-full" value={alcance} onChange={(ev) => setAlcance(ev.target.value)}>
          {opcionesAlcance.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
        <div className="mb-1 text-[var(--sb-text-dim)]">Formato</div>
        <div className="flex gap-1.5">
          <select className="sb-input flex-1" value={nombre} onChange={(ev) => elegir(ev.target.value)}>
            {Object.keys(formatos).map((n) => <option key={n}>{n}</option>)}
          </select>
          <button type="button" className="sb-btn" onClick={nuevo}>Nuevo</button>
          <button type="button" className="sb-btn" disabled={nombre === FORMATO_BASE} onClick={eliminar}>Eliminar</button>
        </div>

        <div className="mb-1 mt-3 text-[var(--sb-text-dim)]">Capas</div>
        <div className="border border-[var(--sb-border)]">
          <table className="w-full table-fixed border-collapse">
            <colgroup><col className="w-[250px]" /><col /><col className="w-[140px]" /><col className="w-[116px]" /><col className="w-[88px]" /></colgroup>
            <thead className="sticky top-0 z-10 bg-[var(--sb-bg)]">
              <tr className="border-b border-[var(--sb-border)]">
                <th className={cab}>Elemento</th><th className={cab}>Nombre de capa</th><th className={cab}>Color</th>
                <th className={cab}>Tipo de línea</th><th className={cab}>Grosor</th>
              </tr>
            </thead>
            <tbody>
              {e.capas.map((c, i) => ({ c, i })).filter(({ c }) => delModo.includes(c.clave)).map(({ c, i }, fila) => (
                <tr key={c.clave} className={fila % 2 ? "bg-[var(--sb-panel)]" : ""}>
                  <td className="truncate px-1.5" title={c.elemento}>{c.elemento}</td>
                  <td className="px-1"><input className="sb-input h-[19px] w-full" value={c.nombre} onChange={(ev) => setCapa(i, { nombre: ev.target.value })} /></td>
                  <td className="px-1">
                    <div className="flex items-center gap-1">
                      <span className="h-[11px] w-[11px] shrink-0 border border-[var(--sb-border-strong)]" style={{ background: aciHex(c.color) }} />
                      <select className="sb-input h-[19px] w-full px-0.5" value={c.color} onChange={(ev) => setCapa(i, { color: Number(ev.target.value) })}>
                        {Array.from({ length: 255 }, (_, k) => k + 1).map((n) => <option key={n} value={n}>{n} - {NOMBRES_ACI[n] ?? "ACI"}</option>)}
                      </select>
                    </div>
                  </td>
                  <td className="px-1">
                    <select className="sb-input h-[19px] w-full px-0.5" value={c.linetype} onChange={(ev) => setCapa(i, { linetype: ev.target.value })}>
                      {TIPOS_LINEA.map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </td>
                  <td className="px-1">
                    <select className="sb-input h-[19px] w-full px-0.5" value={c.lineweight} onChange={(ev) => setCapa(i, { lineweight: Number(ev.target.value) })}>
                      {GROSORES.map((g) => <option key={g} value={g}>{g.toFixed(2)} mm</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {aviso && <p className="mt-2 rounded-[3px] border border-[var(--sb-label-orange)] px-2 py-1 text-[10.5px] text-[var(--sb-label-orange)]">{aviso}</p>}
      </div>}
    </VentanaModal>
  );
}
