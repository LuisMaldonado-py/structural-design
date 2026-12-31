// Planta de losas del nivel (diseño de losas): solo se ve con «Diseño: Losas». Paños con su sección, el sentido de sus
// viguetas y sus cargas; vigas, columnas y muros del nivel como apoyos (las columnas, donde se movieron); tabiques,
// franjas de diseño y detalles constructivos dibujados con captura de puntos.
// La cinta inferior lleva las herramientas, Diseñar (análisis por elementos finitos del piso) y «Mostrar» como ETABS,
// propio de cada ventana; si el modelo cambia, el resultado queda «Sin diseñar». Doble clic en una franja (o en su
// acero, en «Armado») abre su panel.
// Un plano de AutoCAD (arquitectura) se puede calcar debajo, como «Importar CAD» de Revit (PlanoCad.tsx): sus vértices se
// capturan al dibujar tabiques y cargas.

import { EjesPlanta, K_PLANTA, TXT_NOMBRE, TXT_NOMBRE_VIGA, useTamAnotacion } from "./EjesPlanta";
import { teclaParaVista } from "../modals/VentanaModal";
import { reglaMuroAlb } from "../../lib/sistemaProyecto";
import * as d3 from "d3";
import { Calculator, ChevronLeft, ChevronRight, Eye, Loader2, MousePointer2, RefreshCw, Trash2 } from "lucide-react";
import { IcoAutocad, IcoCargaLineal, IcoFranja, IcoVigaBorde, IcoVigaChata, IcoVigueta } from "../ui/Iconos";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { backend } from "../../api/backend";
import { FONDO_AUTOCAD, estilosActivos, tintaAutocad, useVistaAutocadFiel } from "../../lib/estiloAutocad";
import { bordesLiberados, liberadosPano } from "../../lib/bordesLosa";
import { columnaFisica, deNivel, extensionPlanta, fmt2, huellaColumna, repartirBordes, trazoMurosUnidos, seccionTxt } from "../../lib/geometria";
import { modeloFisico } from "../../lib/modeloFisico";
import { girar, indiceCad, trasladar } from "../../lib/planoCad";
import { peldanosColumna } from "../../lib/lienzoPlano";
import { armadoLosas, franjaEnArmado } from "../../lib/planoLosa";
import { extensionZoom, seguirCentro, sinAutoscroll } from "../../lib/zoomSeguro";
import { useBeamStore } from "../../store/useBeamStore";
import {
  NOMBRE_CAPA_LOSA, NOMBRE_MOSTRAR_LOSA, capasLosa, hojaLosasPiso, nivelLosas, nivelPatronLosas, resultadoVigente, useLosaStore, vistaLosa, type CapaLosa, type HerramientaLosa, type MostrarLosa,
} from "../../store/useLosaStore";
import { useVistaPanel, ventanaActiva } from "../../store/vistaPanel";
import { NOMBRE_DETALLE, type CasoCarga, type DireccionLosa, type DetalleLosa, type PanoLosa, type ResultadoFranja } from "../../types/losaDTO";
import { CapaResultadosLosa, LeyendaResultadosLosa, ROTULO_AL_CENTRO, RotulosResultadosLosa, puntoFranja } from "./ResultadosLosa";
import { CapaPlanoCad, DialogoImportarCad, PanelPlanoCad } from "./PlanoCad";
import { Cargando } from "../ui/Cargando";
import { ConsultaChata, armadoChata, nombreChata } from "./ConsultaChata";
import { BotonVistaAutocad, VistaPlanoMuro } from "./VistaPlanoMuro";

const Losa3D = lazy(() => import("./Losa3D").then((m) => ({ default: m.Losa3D })));

const K = K_PLANTA;                // px por metro a zoom 1: el de todas las plantas
const X = (x: number) => x * K;
const Y = (y: number) => -y * K;
const pts = (p: number[][]) => p.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ");
const TOL_PX = 9;
const PASO = 0.05;                 // m, cuadrícula de dibujo
const CERCA = 0.60;                // m: un extremo dibujado a menos de esto de un apoyo termina en su cara

type P2 = [number, number];
const cajaDe = (p: number[][]) => ({ x0: Math.min(...p.map((q) => q[0])), x1: Math.max(...p.map((q) => q[0])), y0: Math.min(...p.map((q) => q[1])), y1: Math.max(...p.map((q) => q[1])) });

/** Punto dentro de un polígono (cruce de rayos). */
function dentro(pol: number[][], x: number, y: number): boolean {
  let d = false;
  for (let i = 0, j = pol.length - 1; i < pol.length; j = i++) {
    const [xi, yi] = pol[i], [xj, yj] = pol[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) d = !d;
  }
  return d;
}

/** Distancia desde p, en la dirección u, a la primera cara de un apoyo (m); null si no hay. */
function rayo(pols: number[][][], p: P2, u: P2): number | null {
  let mejor: number | null = null;
  for (const pol of pols) for (let i = 0; i < pol.length; i++) {
    const a = pol[i], b = pol[(i + 1) % pol.length], ex = b[0] - a[0], ey = b[1] - a[1], den = u[0] * ey - u[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((a[0] - p[0]) * ey - (a[1] - p[1]) * ex) / den, q = ((a[0] - p[0]) * u[1] - (a[1] - p[1]) * u[0]) / den;
    if (t > 1e-6 && q >= 0 && q <= 1 && (mejor === null || t < mejor)) mejor = t;
  }
  return mejor;
}
export type Caras = Record<"izq" | "der" | "abajo" | "arriba", number | null>;
const DIRS: Record<keyof Caras, P2> = { izq: [-1, 0], der: [1, 0], abajo: [0, -1], arriba: [0, 1] };

/** Una viga chata o vigueta dibujada de eje a eje, de cara a cara o pasándose: termina en la cara interior de cada apoyo. */
function entreCaras(pols: number[][][], a: P2, b: P2): [P2, P2] {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, u: P2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  let t0 = 0, t1 = L;
  for (const pol of pols) {
    const ts: number[] = [];
    for (let i = 0; i < pol.length; i++) {
      const p = pol[i], q = pol[(i + 1) % pol.length], ex = q[0] - p[0], ey = q[1] - p[1], den = u[0] * ey - u[1] * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den, r = ((p[0] - a[0]) * u[1] - (p[1] - a[1]) * u[0]) / den;
      if (r >= 0 && r <= 1) ts.push(t);
    }
    if (ts.length < 2) continue;
    const m0 = Math.min(...ts), m1 = Math.max(...ts);
    if (m1 < L / 2 && m0 - CERCA <= 0 && m1 + CERCA >= 0) t0 = Math.max(t0, m1);
    if (m0 > L / 2 && m0 - CERCA <= L && m1 + CERCA >= L) t1 = Math.min(t1, m0);
  }
  return [[a[0] + u[0] * t0, a[1] + u[1] * t0], [a[0] + u[0] * t1, a[1] + u[1] * t1]];
}

export function PlantaLosa() {
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [t, setT] = useState<d3.ZoomTransform>(d3.zoomIdentity);
  const tRef = useRef(t);
  tRef.current = t;
  const movida = useRef(false);   // el usuario acercó o desplazó la vista desde el último encuadre
  const ed = useBeamStore((s) => s.edificio);
  const offsets = useBeamStore((s) => s.offsetsApoyos);
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const abrirFranja = useBeamStore((s) => s.abrirFranja);
  const abrirModal = useBeamStore((s) => s.abrirModal);
  const modoBackend = useBeamStore((s) => s.modo);
  const { id: vista, nivel: nivelPanel, vis } = useVistaPanel();
  const st = useLosaStore();
  const nivel = nivelPatronLosas(nivelPanel, st);   // en un piso típico, la planta es la de su maestro
  const v = vistaLosa(st, vista);
  // Lo que muestra esta ventana: sin un diseño vigente solo hay «Modelo» (y se puede editar sin volver a diseñar)
  const vigente = resultadoVigente(nivel, st);
  const mostrar = v.mostrar === "3d" || (vigente && (v.mostrar !== "casos" || vigente.alternancia)) ? v.mostrar : "modelo";
  const editable = mostrar === "modelo";            // solo «Modelo» se edita: de él salen todas las demás vistas
  // «3D» reemplaza el svg de la planta: al volver, el zoom, los clics y el encuadre se enganchan al svg nuevo
  const conPlanta = mostrar !== "3d";
  // En las demás ventanas no hay herramienta ni selección: son de la que está en «Modelo»
  const herramienta: HerramientaLosa = editable ? st.herramienta : "seleccionar", seleccion = editable ? st.seleccion : null;
  const { setHerramienta, seleccionar } = st;
  const modelo = nivelLosas(st, nivel);
  const res = vigente;
  // «Casos de carga viva»: los paños que la llevan en el caso que mira esta ventana
  const casos = res?.alternancia?.casos ?? null, caso = casos ? Math.min(v.caso, casos.length - 1) : 0;
  const conViva = new Set(mostrar === "casos" ? casos?.[caso].panos : []);
  const hayResultado = !!st.resultados[nivel];
  const general = useVistaAutocadFiel(), fiel = v.fiel ?? general;
  const tinta = useMemo(() => tintaAutocad(), [fiel]);   // eslint-disable-line react-hooks/exhaustive-deps
  const fisico = useMemo(() => (ed ? modeloFisico(ed, nivel, offsets) : null), [ed, nivel, offsets]);
  const capas = capasLosa(v);
  // Extremos de viguetas simplemente apoyados por la regla (los mismos que libera el motor)
  const bordesAuto = useMemo(() => (!ed || !fisico || !st.config.extremos_apoyados ? new Map<string, number[]>()
    : bordesLiberados(modelo.panos, (p) => st.secciones.find((q) => q.nombre === p.seccion)?.tipo, [
      ...fisico.vigas.map((q) => ({ a: [q.eje[0], q.eje[1]], b: [q.eje[2], q.eje[3]], ancho: q.b })),
      ...ed.placas.filter((m) => deNivel(m, nivel)).map((m) => ({ a: [m.x1, m.y1], b: [m.x2, m.y2], ancho: m.espesor }))])),
  [ed, fisico, nivel, modelo.panos, st.secciones, st.config.extremos_apoyados]);
  const editableRef = useRef(editable);
  editableRef.current = editable;
  /** Huellas de los apoyos del nivel: vigas, muros y columnas (`apoyosArmado`: como las recorta el acero del plano). */
  const [apoyos, apoyosArmado] = useMemo<[number[][][], number[][][]]>(() => {
    if (!ed || !fisico) return [[], []];
    const otros = [...fisico.vigas.map((v) => v.poligono), ...fisico.muros.contornos.values()];
    const cols = ed.columnas.filter((c) => deNivel(c, nivel)).map((c) => ({ forma: c.forma, h: fisico.columnas.get(c.id) ?? huellaColumna(columnaFisica(c, offsets[c.id])) }));
    return [[...otros, ...cols.map((c) => c.h)], [...otros, ...cols.flatMap((c) => peldanosColumna(c.h, c.forma))]];
  }, [ed, fisico, nivel, offsets]);
  // «D/C máximo» y rótulos de franja: cada paño hasta las caras de sus apoyos como se dibujan y sin salir de la losa
  // (estables entre cuadros del zoom: la capa no rehace sus rayos al acercar)
  const caraEn = useCallback((p: P2, u: P2) => rayo(apoyos, p, u), [apoyos]);
  const panosPol = useMemo(() => modelo.panos.map((p) => p.poligono), [modelo.panos]);
  const sistemas = useBeamStore((s) => `${s.config.sistema_x}|${s.config.sistema_y}`), colorArea = useBeamStore((s) => s.colorArea);
  const claseMuro = useMemo(() => { const r = reglaMuroAlb(useBeamStore.getState().config, colorArea); return (p: Parameters<typeof r>[0]) => (r(p) ? "alb" : "conc"); }, [sistemas, colorArea]); // eslint-disable-line react-hooks/exhaustive-deps
  // En pisos típicos, el título del plano es el de todo el grupo
  const hoja = useMemo(() => (ed && mostrar === "plano" ? hojaLosasPiso(nivel, st, { ed, offs: offsets, esAlb: reglaMuroAlb(useBeamStore.getState().config, colorArea) }) : null),
    [ed, mostrar, nivel, offsets, st.niveles, st.resultados, st.secciones, st.config, st.tipicos, sistemas, colorArea]); // eslint-disable-line react-hooks/exhaustive-deps
  // «Armado»: el mismo acero del plano de AutoCAD, con los colores de la app
  const armado = useMemo(() => (res && mostrar === "armado" ? armadoLosas(res, st.secciones, apoyosArmado, modelo.panos) : null), [res, mostrar, st.secciones, apoyosArmado, modelo.panos]);
  const herrRef = useRef(herramienta);
  herrRef.current = herramienta;
  const [cursor, setCursor] = useState<P2 | null>(null);
  // «Armado»: la chata cuyo diseño de consulta se ve (clic en ella)
  const [chataVista, setChataVista] = useState<{ id: string; px: number; py: number } | null>(null);
  const [inicio, setInicio] = useState<P2 | null>(null);
  const manejadores = useRef<{ onDown: (ev: PointerEvent) => void }>({ onDown: () => undefined });
  const hayModelo = !!ed;
  // Plano de AutoCAD calcado: ajustes (se guardan) y líneas leídas (no se guardan)
  const aj = modelo.cad ?? null, datosCad = st.planosCad[nivel] ?? null;
  const indice = useMemo(() => (aj && datosCad ? indiceCad(datosCad, aj) : null), [aj, datosCad]);
  const [panelCad, setPanelCad] = useState(false);
  const [importando, setImportando] = useState(false);
  const [encaje, setEncaje] = useState<{ cad?: P2; mod?: P2; cad2?: P2 }>({});
  const [consulta, setConsulta] = useState<{ capa: string; px: number; py: number } | null>(null);
  const arrastreCad = useRef<{ inicio: P2; dx: number; dy: number } | null>(null);

  // Un proyecto abierto trae los ajustes del plano, no sus líneas: se vuelven a leer del archivo
  useEffect(() => {
    if (!aj || datosCad || modoBackend !== "electron") return;
    void st.importarCad(nivel).catch((e: unknown) => setMensaje(`No se pudo leer el plano ${aj.archivo}: ${e instanceof Error ? e.message : String(e)}`));
  }, [aj?.ruta, datosCad, nivel, modoBackend]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setEncaje({}); setConsulta(null); }, [herramienta, nivel]);
  useEffect(() => {
    const soltar = () => { arrastreCad.current = null; };
    window.addEventListener("pointerup", soltar);
    return () => window.removeEventListener("pointerup", soltar);
  }, []);

  // Paños del nivel desde el modelo la primera vez que se abre (necesita el motor)
  useEffect(() => {
    if (!ed || st.niveles[nivel] || modoBackend !== "electron") return;
    void st.iniciar(nivel).then((avisos) => { if (avisos.length) setMensaje(`Losas de ${nivel}: ${avisos.slice(0, 3).join(" · ")}`); })
      .catch((e: unknown) => setMensaje(`No se pudieron leer las losas de ${nivel}: ${e instanceof Error ? e.message : String(e)}`));
  }, [ed, nivel, modoBackend]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const down = (ev: PointerEvent) => manejadores.current.onDown(ev);
    svg.addEventListener("pointerdown", down);
    return () => svg.removeEventListener("pointerdown", down);
  }, [hayModelo, conPlanta]);

  // Zoom y paneo: rueda y botón central siempre; izquierdo solo con «Seleccionar» y sobre el fondo
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const zoom = d3.zoom<SVGSVGElement, unknown>().extent(extensionZoom).scaleExtent([0.15, 40])
      .filter((ev: Event) => {
        if (ev.type === "wheel") return true;
        const me = ev as MouseEvent;
        if (me.button === 1) return true;
        return me.button === 0 && !me.ctrlKey && herrRef.current === "seleccionar" && !arrastreCad.current && !(editableRef.current && (me.target as Element).closest("[data-losa],[data-borde]"));
      })
      .on("zoom", (e) => { if (e.sourceEvent) movida.current = true; setT(e.transform); });
    zoomRef.current = zoom;
    d3.select(svg).call(zoom).on("dblclick.zoom", null);
    return sinAutoscroll(svg);
  }, [hayModelo, conPlanta]);

  // Encuadre: todo el edificio; el plano, su hoja entera (con las burbujas, las cotas y el título debajo), como la planta
  // de cimentación
  const encuadrar = () => {
    const svg = svgRef.current;
    if (!svg || !ed || !zoomRef.current) return;
    if (mostrar === "plano" && hoja?.planos.length) { encuadrarCaja(hoja.planos[0].caja); return; }
    const w = svg.clientWidth, h = svg.clientHeight;
    if (w < 10 || h < 10) return;
    const e = extensionPlanta(ed), m = 3.2;   // con aire para las burbujas de los ejes
    const k = Math.min(w / ((e.x1 - e.x0 + 2 * m) * K), h / ((e.y1 - e.y0 + 2 * m) * K));
    d3.select(svg).call(zoomRef.current.transform, d3.zoomIdentity.translate(w / 2 - X((e.x0 + e.x1) / 2) * k, h / 2 - Y((e.y0 + e.y1) / 2) * k).scale(k));
    movida.current = false;
  };
  /** Encuadra una caja del plano (m) con un poco de aire. */
  function encuadrarCaja([x0, y0, x1, y1]: [number, number, number, number]) {
    const svg = svgRef.current;
    if (!svg || !zoomRef.current) return;
    const w = svg.clientWidth, h = svg.clientHeight;
    if (w < 10 || h < 10) return;
    const k = 0.95 * Math.min(w / ((x1 - x0) * K), h / ((y1 - y0) * K));
    d3.select(svg).call(zoomRef.current.transform, d3.zoomIdentity.translate(w / 2 - X((x0 + x1) / 2) * k, h / 2 - Y((y0 + y1) / 2) * k).scale(k));
    movida.current = false;
  }
  const encuadrarRef = useRef(encuadrar);
  encuadrarRef.current = encuadrar;
  // Entre la planta y su plano (que suma burbujas, cotas y título) se encuadra de nuevo, solo si él no movió la vista
  useEffect(() => { if (!movida.current) encuadrar(); }, [mostrar, !!hoja]); // eslint-disable-line react-hooks/exhaustive-deps
  // Centrada al abrir y al cambiar el tamaño de la ventana (otra ventana al lado), como la planta del modelo. Al volver
  // del 3D, si él había movido la vista, el svg nuevo toma su zoom y su centro (y la rueda sigue desde ahí)
  const conPlantaAntes = useRef(conPlanta);
  useEffect(() => {
    const svg = svgRef.current, vuelta = conPlanta && !conPlantaAntes.current;
    conPlantaAntes.current = conPlanta;
    if (vuelta && movida.current && svg && zoomRef.current) d3.select(svg).call(zoomRef.current.transform, tRef.current);
    else encuadrar();
    if (!svg) return;
    return seguirCentro(svg, movida, () => encuadrarRef.current(), (dx, dy) => {
      if (zoomRef.current) d3.select(svg).call(zoomRef.current.transform, (() => { const q = d3.zoomTransform(svg); return d3.zoomIdentity.translate(q.x + dx, q.y + dy).scale(q.k); })());
    });
  }, [ed, hayModelo, conPlanta]); // eslint-disable-line react-hooks/exhaustive-deps

  // Teclado: Esc cancela lo que se dibuja (o suelta la selección); Supr borra lo seleccionado. Solo en la ventana activa
  // y en «Modelo»: con varias ventanas abiertas, las demás no tocan lo que se edita en esta
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || !teclaParaVista(ev) || !editable || ventanaActiva() !== vista) return;
      if (ev.key === "Escape") {
        if (inicio) setInicio(null);
        else if (herramienta === "cad_encajar" && encaje.mod) { setHerramienta("seleccionar"); setMensaje("Plano movido."); } else if (herramienta !== "seleccionar") setHerramienta("seleccionar"); else seleccionar(null);
      }
      if ((ev.key === "Delete" || ev.key === "Supr") && seleccion && !seleccion.startsWith("pano:")) st.quitar(nivel, seleccion);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inicio, herramienta, seleccion, nivel, editable, vista, encaje]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setInicio(null); }, [herramienta, nivel]);

  // Líneas de captura: vértices de paños, caras de vigas y columnas
  const guias = useMemo(() => {
    const xs = new Set<number>(), ys = new Set<number>();
    const pt = ([x, y]: number[]) => { xs.add(Math.round(x * 1000) / 1000); ys.add(Math.round(y * 1000) / 1000); };
    modelo.panos.forEach((p) => p.poligono.forEach(pt));
    fisico?.vigas.forEach((v) => v.poligono.forEach(pt));
    fisico?.columnas.forEach((h) => h.forEach(pt));
    ed?.ejes.forEach((q) => (q.orientacion === "X" ? xs : ys).add(Math.round(q.coordenada * 1000) / 1000));   // ejes: sus cruces se capturan
    return { xs: [...xs], ys: [...ys] };
  }, [modelo.panos, fisico, ed]);

  const tam = useTamAnotacion();   // nombres con el tamaño de la planta de vigas
  if (!ed || !fisico) return <div className="absolute inset-0 flex items-center justify-center text-[var(--sb-text-dim)]">Cargando modelo…</div>;

  const k = t.k;
  const px = (v: number) => v / k;
  const tol = TOL_PX / (k * K);
  const aMundo = (ev: { clientX: number; clientY: number }): P2 => {
    const r = svgRef.current!.getBoundingClientRect();
    const [sx, sy] = t.invert([ev.clientX - r.left, ev.clientY - r.top]);
    return [sx / K, -sy / K];
  };
  const caras = (p: P2): Caras => ({ izq: rayo(apoyos, p, DIRS.izq), der: rayo(apoyos, p, DIRS.der), abajo: rayo(apoyos, p, DIRS.abajo), arriba: rayo(apoyos, p, DIRS.arriba) });
  const verCad = !!(capas.cad && aj && datosCad);
  /** Punto capturado: a un vértice del plano CAD visible, a un vértice o eje del modelo cercano o, si no, a múltiplos de
   *  5 cm medidos desde la cara del apoyo de la izquierda y de abajo. «cad»: solo vértices del plano; «modelo»: sin él. */
  const capturar = ([x, y]: P2, modo: "todo" | "cad" | "modelo" = "todo"): P2 => {
    if (modo !== "modelo" && verCad && indice) {
      const v = indice.vertice([x, y], tol);
      if (v || modo === "cad") return v ?? [x, y];
    }
    const c = caras([x, y]);
    const a = (v: number, gs: number[], d: number | null) => {
      const g = gs.filter((q) => Math.abs(q - v) <= tol).sort((p, q) => Math.abs(p - v) - Math.abs(q - v))[0];
      return g ?? (d === null ? Math.round(v / PASO) * PASO : v - d + Math.round(d / PASO) * PASO);
    };
    return [a(x, guias.xs, c.izq), a(y, guias.ys, c.abajo)];
  };
  /** Segundo punto alineado con el primero en X o en Y (Alt: libre). */
  const ortogonal = (a: P2, b: P2, libre: boolean): P2 => (libre ? b : Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? [b[0], a[1]] : [a[0], b[1]]);
  const panoEn = (x: number, y: number): PanoLosa | null => modelo.panos.find((p) => dentro(p.poligono, x, y)) ?? null;
  const seccionDe = (p: PanoLosa) => st.secciones.find((s) => s.nombre === p.seccion) ?? st.secciones[0];

  const onDown = (ev: PointerEvent) => {
    setConsulta(null);
    setChataVista(null);
    if (ev.button !== 0 || !editable) return;
    const objetivo = ev.target as Element;
    const crudo = aMundo(ev);
    // Plano CAD: consultar la capa de una línea, o encajarlo por pares de puntos (plano → modelo)
    if (herramienta === "cad_consultar") {
      const capa = verCad ? indice!.capaEn(crudo, tol * 1.5) : null;
      const r = svgRef.current!.getBoundingClientRect();
      if (capa) setConsulta({ capa, px: ev.clientX - r.left, py: ev.clientY - r.top }); else setMensaje("No hay una línea del plano aquí.");
      return;
    }
    if (herramienta === "cad_encajar" && aj) {
      if (!encaje.cad) { setEncaje({ cad: capturar(crudo, "cad") }); return; }
      if (!encaje.mod) {
        const mod = capturar(crudo, "modelo");
        st.ajustarCad(nivel, trasladar(aj, encaje.cad, mod));
        setEncaje({ cad: mod, mod });
        return;
      }
      if (!encaje.cad2) { setEncaje({ ...encaje, cad2: capturar(crudo, "cad") }); return; }
      const mod2 = capturar(crudo, "modelo");
      const { aj: nuevo, razon } = girar(aj, encaje.mod, encaje.cad2, mod2);
      st.ajustarCad(nivel, nuevo);
      setHerramienta("seleccionar");
      setMensaje(Math.abs(razon - 1) > 0.005
        ? `Plano encajado y girado ${fmt2(nuevo.giro)}°; sus distancias difieren ${fmt2(Math.abs(razon - 1) * 100)} % de las del modelo: revise las unidades o la escala.`
        : `Plano encajado y girado ${fmt2(nuevo.giro)}°.`);
      return;
    }
    if (herramienta === "seleccionar") {
      const borde = objetivo.closest("[data-borde]");
      if (borde) { const [id, n, auto] = borde.getAttribute("data-borde")!.split("|"); st.alternarLiberado(nivel, id, Number(n), auto === "1"); ev.stopPropagation(); return; }
      // Plano CAD sin bloquear: un clic en sus líneas lo selecciona y, ya seleccionado, se arrastra
      if (verCad && !aj!.bloqueado && indice!.capaEn(crudo, tol)) {
        if (seleccion === "cad") arrastreCad.current = { inicio: crudo, dx: aj!.dx, dy: aj!.dy };
        else { seleccionar("cad"); setPanelCad(true); }
        return;
      }
      seleccionar(objetivo.closest("[data-losa]")?.getAttribute("data-losa") ?? null);
      return;
    }
    const p = capturar(aMundo(ev));
    if (!inicio) { setInicio(p); return; }
    const q = ortogonal(inicio, p, ev.altKey && herramienta === "tabique");
    setInicio(null);
    if (Math.hypot(q[0] - inicio[0], q[1] - inicio[1]) < 0.20) return;
    // Vigas chatas, de borde y viguetas: de cara a cara de sus apoyos, se dibujen como se dibujen
    const [ea, eb] = herramienta === "tabique" || herramienta === "franja" ? [inicio, q] : entreCaras(apoyos, inicio, q);
    const seg = { x1: ea[0], y1: ea[1], x2: eb[0], y2: eb[1] };
    // Su eje, a un múltiplo de 5 cm de la cara del apoyo de abajo (o de la izquierda), aunque el primer punto cayera en una viga
    const horizontal = Math.abs(seg.x2 - seg.x1) >= Math.abs(seg.y2 - seg.y1);
    const d = caras([(seg.x1 + seg.x2) / 2, (seg.y1 + seg.y2) / 2])[horizontal ? "abajo" : "izq"];
    // (un tabique calcado del plano CAD se queda donde está el muro del plano)
    const corr = d === null || ev.altKey || (herramienta === "tabique" && verCad) ? 0 : Math.round(d / PASO) * PASO - d;
    if (horizontal) { seg.y1 += corr; seg.y2 += corr; } else { seg.x1 += corr; seg.x2 += corr; }
    if (herramienta === "tabique") st.agregar(nivel, "carga", { ...seg, w: st.cargaNueva.w, caso: st.cargaNueva.caso });
    else if (herramienta === "franja") {
      const pano = panoEn((seg.x1 + seg.x2) / 2, (seg.y1 + seg.y2) / 2);
      const sec = pano ? seccionDe(pano) : null;
      st.agregar(nivel, "franja", { ...seg, ancho: sec && sec.tipo === "aligerada" ? sec.s : st.config.ancho_franja_maciza });
    } else if (herramienta === "viga_chata") {
      const pano = panoEn((seg.x1 + seg.x2) / 2, (seg.y1 + seg.y2) / 2);
      st.agregar(nivel, "detalle", { ...seg, tipo: "viga_chata", b: 0.25, h: pano ? seccionDe(pano).h : 0.20, acero: '4Ø1/2", □Ø3/8"@.25' });
    } else if (herramienta === "viga_borde") {
      const pano = panoEn((seg.x1 + seg.x2) / 2, (seg.y1 + seg.y2) / 2);
      st.agregar(nivel, "detalle", { ...seg, tipo: "viga_borde", b: 0.15, h: pano ? seccionDe(pano).h : 0.20, acero: '2Ø3/8", □Ø1/4"@.25' });
    } else if (herramienta === "vigueta") st.agregar(nivel, "detalle", { ...seg, tipo: "vigueta", b: 0.10, h: 0.20, acero: '2Ø3/8"' });
  };
  manejadores.current = { onDown };

  const disenar = async () => {
    try { setMensaje(await st.disenar(nivel)); } catch (e) { setMensaje(`No se pudo diseñar las losas: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const enviarPlano = async () => {
    if (!hoja) return;
    setMensaje("Dibujando el plano de losas en AutoCAD: haga clic en el punto de inserción…");
    const r = await backend.enviarAutocadLosas(hoja.planos, estilosActivos());
    setMensaje(r.mensaje + (hoja.avisos.length ? ` Revise: ${hoja.avisos.join("; ")}.` : ""));
  };
  const abrir = (f: ResultadoFranja) => { st.setFranjaActiva({ nivel, id: f.id }); abrirFranja(); };

  // ---------------------------------------------------------------------------------------------- dibujo
  const e = extensionPlanta(ed);
  const halo = { stroke: "var(--sb-bg)", strokeWidth: px(2.5), paintOrder: "stroke" as const };
  const sel = (clave: string) => seleccion === clave;
  const plano = mostrar === "plano" ? hoja : null;
  const conNombres = vis.nombres && mostrar !== "armado";
  // Los nombres de viga, solo donde no hay diagramas de franja encima (momentos y cortantes los cruzan)
  const conNombresVigas = conNombres && mostrar !== "momentos" && mostrar !== "cortantes";
  const modoCaptura = herramienta === "cad_encajar" ? (encaje.cad && !encaje.mod) || (encaje.cad2 && encaje.mod) ? "modelo" : "cad" : "todo";
  const cur = cursor && herramienta !== "seleccionar" && herramienta !== "cad_consultar" ? capturar(cursor, modoCaptura) : null;
  const capaCad = verCad && !plano ? <CapaPlanoCad d={datosCad!} aj={aj!} K={K} resaltada={consulta?.capa ?? (seleccion === "cad" ? "*" : null)} /> : null;
  const fin = inicio && cur ? ortogonal(inicio, cur, false) : null;
  const panoSel = seleccion?.startsWith("pano:") ? modelo.panos.find((p) => `pano:${p.id}` === seleccion) ?? null : null;
  const franjasRes = res?.franjas ?? [];

  /** Sentido de las viguetas del paño (aligerada) o cruz de la maciza, con su sección: al centro del paño. */
  const simboloPano = (p: PanoLosa): ReactNode => {
    const c = cajaDe(p.poligono), s = seccionDe(p), enY = s.tipo === "aligerada" && p.direccion === "Y";
    const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
    const L = Math.min(1.4, 0.35 * Math.min(c.x1 - c.x0, c.y1 - c.y0)), f = L * 0.12;
    const flecha = (dir: DireccionLosa) => (dir === "X"
      ? `M${X(cx - L / 2 + f)},${Y(cy + f)}L${X(cx - L / 2)},${Y(cy)}L${X(cx + L / 2)},${Y(cy)}L${X(cx + L / 2 - f)},${Y(cy - f)}`
      : `M${X(cx - f)},${Y(cy - L / 2 + f)}L${X(cx)},${Y(cy - L / 2)}L${X(cx)},${Y(cy + L / 2)}L${X(cx + f)},${Y(cy + L / 2 - f)}`);
    return (
      <g pointerEvents="none">
        <path d={s.tipo === "aligerada" ? flecha(p.direccion) : `${flecha("X")}${flecha("Y")}`} fill="none" stroke="var(--sb-text-dim)" strokeWidth={1.1} vectorEffect="non-scaling-stroke" />
        <text x={X(cx)} y={Y(cy) - (enY ? 0 : px(8))} dy={enY ? "0.35em" : undefined} fontSize={px(10.5)} fontWeight={600} textAnchor="middle" fill="var(--sb-text)" {...halo}>{s.nombre}</text>
      </g>
    );
  };
  /** Detalle constructivo en planta: su huella y, dentro de ella, su nombre. */
  const detalle = (q: DetalleLosa): ReactNode => {
    const L = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1, ux = (q.x2 - q.x1) / L, uy = (q.y2 - q.y1) / L, nx = -uy * q.b / 2, ny = ux * q.b / 2;
    const activa = sel(`detalle:${q.id}`), xm = X((q.x1 + q.x2) / 2), ym = Y((q.y1 + q.y2) / 2);
    // Como en el plano (planoLosa) y los nombres de viga: «VCH (.25x.20)»; en «Armado», con el acero de su diseño de
    // consulta (no va al plano ni a la memoria) y un clic abre sus fuerzas y su diseño
    const dz = mostrar === "armado" && q.tipo !== "vigueta" ? res?.chatas?.find((c) => c.id === q.id)?.diseno : undefined;
    const nombre = q.tipo === "vigueta" ? "" : `${nombreChata(q)}${dz ? ` ${armadoChata(dz)}` : ""}`;
    const falla = !!dz && !dz.cumple;
    const giro = Math.abs(ux) >= Math.abs(uy) ? 0 : -90;
    // Del tamaño de los nombres de viga (los dos van en «nombres_vigas» del plano), sin salir de su huella
    const fs = Math.min(tam(TXT_NOMBRE_VIGA, k), q.b * K * 0.8, (0.95 * L * K) / (0.6 * Math.max(1, nombre.length)));
    return (
      <g key={q.id} {...(editable ? { "data-losa": `detalle:${q.id}`, style: { cursor: "pointer" } }
        : dz ? { style: { cursor: "pointer" }, onClick: (ev: { clientX: number; clientY: number }) => { const r = svgRef.current!.getBoundingClientRect(); setChataVista({ id: q.id, px: ev.clientX - r.left, py: ev.clientY - r.top }); } }
        : { pointerEvents: "none" })}>
        <polygon points={pts([[q.x1 + nx, q.y1 + ny], [q.x2 + nx, q.y2 + ny], [q.x2 - nx, q.y2 - ny], [q.x1 - nx, q.y1 - ny]])}
                 fill={activa || chataVista?.id === q.id ? "rgba(14,165,233,0.2)" : "var(--sb-beam-fill)"} strokeWidth={1} strokeDasharray="5 3" vectorEffect="non-scaling-stroke"
                 stroke={activa || chataVista?.id === q.id ? "var(--sb-select)" : falla ? "var(--sb-fail)" : "var(--sb-beam-stroke)"}>
          <title>{q.tipo === "vigueta" ? `${NOMBRE_DETALLE[q.tipo]} · ${q.acero}` : `${NOMBRE_DETALLE[q.tipo]} (${seccionTxt(q.b, q.h)})${dz ? "\nClic: fuerzas y diseño" : ""}`}</title>
        </polygon>
        {nombre && q.b * K * k >= 7 && fs * k >= 5 && <text x={xm} y={ym} dy="0.35em" fontSize={fs} textAnchor="middle" fill="var(--sb-text-dim)" pointerEvents="none" transform={`rotate(${giro} ${xm} ${ym})`}>{nombre}</text>}
      </g>
    );
  };
  /** Borde simplemente apoyado: la línea del borde y triángulos de apoyo con la punta en él, hacia dentro del paño, en
   *  el color de los bordes liberados; su tamaño y separación van en píxeles de pantalla para que se vean igual con cualquier zoom. */
  const bordesApoyados = (p: PanoLosa, bordes: number[]): ReactNode => {
    const n = p.poligono.length, m = px(1) / K;                    // m por píxel de pantalla
    const giro = p.poligono.reduce((s, a, i) => { const b = p.poligono[(i + 1) % n]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) >= 0 ? 1 : -1;
    return bordes.map((b) => {
      const a = p.poligono[b], c = p.poligono[(b + 1) % n], L = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (L < 1e-6) return null;
      const ux = (c[0] - a[0]) / L, uy = (c[1] - a[1]) / L, nx = -uy * giro, ny = ux * giro;
      const lado = 9 * m, alto = 7.5 * m, cuantos = Math.max(2, Math.min(40, Math.floor(L / (38 * m))));
      const d = Array.from({ length: cuantos }, (_, i) => {
        const s = ((i + 0.5) * L) / cuantos, x = a[0] + ux * s, y = a[1] + uy * s;
        return `M${X(x)},${Y(y)}L${X(x - ux * lado / 2 + nx * alto)},${Y(y - uy * lado / 2 + ny * alto)}L${X(x + ux * lado / 2 + nx * alto)},${Y(y + uy * lado / 2 + ny * alto)}Z`;
      }).join("");
      return (
        <g key={b}>
          <line x1={X(a[0])} y1={Y(a[1])} x2={X(c[0])} y2={Y(c[1])} stroke="var(--sb-borde-apoyado)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          <path d={d} fill="var(--sb-borde-apoyado)" fillOpacity={0.22} stroke="var(--sb-borde-apoyado)" strokeWidth={1} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </g>
      );
    });
  };
  /** Distancias del punto que se va a marcar a las caras de los apoyos que lo rodean. */
  const cotasCursor = (p: P2): ReactNode => {
    const c = caras(p);
    return (Object.keys(DIRS) as (keyof Caras)[]).map((lado) => {
      const d = c[lado], u = DIRS[lado];
      if (d === null || d < 0.03) return null;
      const q: P2 = [p[0] + u[0] * d, p[1] + u[1] * d], xm = X((p[0] + q[0]) / 2), ym = Y((p[1] + q[1]) / 2);
      return (
        <g key={lado} pointerEvents="none">
          <line x1={X(p[0])} y1={Y(p[1])} x2={X(q[0])} y2={Y(q[1])} stroke="var(--sb-select)" strokeWidth={0.7} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
          <text x={xm + (u[1] ? px(4) : 0)} y={ym - (u[0] ? px(4) : 0)} fontSize={px(9.5)} textAnchor={u[1] ? "start" : "middle"} fill="var(--sb-select)" {...halo}>{fmt2(d)}</text>
        </g>
      );
    });
  };

  // «3D»: el piso extruido con su acero, en lugar de la planta
  if (mostrar === "3d") {
    return (
      <Suspense fallback={<Cargando texto="Cargando el 3D…" sobre />}>
        <Losa3D nivel={nivel} cinta={<SelectorMostrar vigente={!!res} conCasos={!!casos} mostrar={mostrar} setMostrar={(m) => st.setMostrar(m, vista)} />} />
      </Suspense>
    );
  }
  return (
    <div className="absolute inset-0 flex flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1">
        {plano && <BotonVistaAutocad fiel={fiel} onCambiar={(f) => st.setFiel(f, vista)} />}
        <svg ref={svgRef} className="h-full w-full" style={{ cursor: herramienta === "seleccionar" ? "default" : "crosshair", background: plano && fiel ? FONDO_AUTOCAD : undefined }}
             onPointerMove={(ev) => {
               const a = arrastreCad.current;
               if (a) { const p = aMundo(ev); st.ajustarCad(nivel, { dx: a.dx + p[0] - a.inicio[0], dy: a.dy + p[1] - a.inicio[1] }); return; }
               setCursor(herramienta === "seleccionar" ? null : aMundo(ev));
             }} onPointerLeave={() => setCursor(null)}
             onDoubleClick={(ev) => {
               if (plano) { encuadrar(); return; }
               // En «Armado», también por su acero (barras y rótulos)
               const id = (ev.target as Element).closest("[data-franja]")?.getAttribute("data-franja") ?? (armado ? franjaEnArmado(armado, aMundo(ev), tol) : null);
               const f = id ? franjasRes.find((q) => q.id === id) : null;
               if (f) { abrir(f); return; }
               if (!(ev.target as Element).closest("[data-losa]")) { encuadrar(); }
             }}>
          <g transform={t.toString()}>
            {plano ? plano.planos.map((pl, i) => <VistaPlanoMuro key={i} plano={pl} X={(xc) => X(xc / 100)} Y={(yc) => Y(yc / 100)} k={K / 100} autocad={fiel ? tinta : undefined} />) : <>
            {/* Paños */}
            {modelo.panos.map((p) => {
              const activa = sel(`pano:${p.id}`);
              return (
                <polygon key={p.id} {...(editable ? { "data-losa": `pano:${p.id}` } : {})} points={pts(p.poligono)} fill={activa ? "rgba(14,165,233,0.16)" : conViva.has(p.id) ? "var(--sb-viva)" : "var(--sb-slab)"}
                         stroke={activa ? "var(--sb-select)" : "var(--sb-slab-stroke)"} strokeWidth={activa ? 1.8 : 1} vectorEffect="non-scaling-stroke"
                         style={{ cursor: editable && herramienta === "seleccionar" ? "pointer" : undefined }} />
              );
            })}
            {res && mostrar !== "modelo" && mostrar !== "armado" && <CapaResultadosLosa r={res} mostrar={mostrar} X={X} Y={Y} px={px} caraEn={caraEn} panos={panosPol} />}
            {/* Plano CAD detrás: sobre las losas, bajo vigas, columnas y muros */}
            {aj?.fondo && capaCad}
            {capas.etiquetas && modelo.panos.map((p) => <g key={`s${p.id}`}>{simboloPano(p)}</g>)}
            {/* Ejes y cotas entre ejes: los de la planta de vigas */}
            <EjesPlanta ejes={ed.ejes} e={e} k={k} />
            {/* Vigas, muros y columnas del nivel: como se construyen o, con «Modelo analítico», sus ejes, nudos y la malla */}
            {capas.analitico ? (
              <g pointerEvents="none" fill="none" vectorEffect="non-scaling-stroke">
                {res?.campos && <path d={res.campos.elems.map((el) => `M${el.map((n) => `${X(res.campos!.nodos[n][0])},${Y(res.campos!.nodos[n][1])}`).join("L")}Z`).join("")}
                                      stroke="var(--sb-text-dim)" strokeOpacity={0.35} strokeWidth={0.5} vectorEffect="non-scaling-stroke" />}
                {fisico.vigas.map((v, i) => <line key={`v${i}`} x1={X(v.eje[0])} y1={Y(v.eje[1])} x2={X(v.eje[2])} y2={Y(v.eje[3])} stroke="var(--sb-beam-stroke)" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />)}
                {ed.placas.filter((m) => deNivel(m, nivel)).map((m) => <line key={m.id} x1={X(m.x1)} y1={Y(m.y1)} x2={X(m.x2)} y2={Y(m.y2)} stroke={`var(--sb-wall-${claseMuro(m)}-stroke)`} strokeWidth={3} vectorEffect="non-scaling-stroke" />)}
                {ed.columnas.filter((c) => deNivel(c, nivel)).map((c) => <rect key={c.id} x={X(c.x) - px(3)} y={Y(c.y) - px(3)} width={px(6)} height={px(6)} fill="var(--sb-col-stroke)" />)}
              </g>
            ) : (
              <g pointerEvents="none">
                {fisico.vigas.map((v, i) => <polygon key={`v${i}`} points={pts(v.poligono)} fill="var(--sb-beam-fill)" stroke="var(--sb-beam-stroke)" strokeWidth={0.8} vectorEffect="non-scaling-stroke" />)}
                {/* Muros unidos como en la planta del modelo: un relleno por material y solo su borde exterior */}
                {(["alb", "conc"] as const).map((k) => {
                  const ms = ed.placas.filter((m) => fisico.muros.contornos.has(m.id) && claseMuro(m) === k);
                  if (!ms.length) return null;
                  const bordes = [...repartirBordes(fisico.muros.bordes, ed.placas.filter((m) => fisico.muros.contornos.has(m.id))).entries()]
                    .filter(([m]) => claseMuro(m) === k).flatMap(([, bs]) => bs);
                  return (
                    <g key={k}>
                      <path d={trazoMurosUnidos(ms.map((m) => fisico.muros.contornos.get(m.id)!), ([x, y]) => `${X(x)},${Y(y)}`)} fillRule="nonzero" fill={`var(--sb-wall-${k})`} fillOpacity={0.92} />
                      <path d={bordes.map(([a, b]) => `M${X(a[0])},${Y(a[1])}L${X(b[0])},${Y(b[1])}`).join("")} fill="none" stroke={`var(--sb-wall-${k}-stroke)`} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                    </g>
                  );
                })}
                {ed.columnas.filter((c) => deNivel(c, nivel)).map((c) => (
                  <polygon key={c.id} points={pts(fisico.columnas.get(c.id) ?? huellaColumna(columnaFisica(c, offsets[c.id])))} fill="var(--sb-col-fill)" stroke="var(--sb-col-stroke)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                ))}
                {/* Nombres de columnas y vigas como en las demás plantas (vis.nombres): la sección del modelo, en gris,
                    junto a su elemento (la de vigas, un poco mayor), con halo porque cruzan los contornos. En «Armado»
                    no: los rótulos del acero no los esquivan (armadoLosas) */}
                {conNombres && ed.columnas.filter((c) => deNivel(c, nivel)).map((c) => {
                  const h = fisico.columnas.get(c.id) ?? huellaColumna(columnaFisica(c, offsets[c.id]));
                  const xM = Math.max(...h.map((q) => q[0])), yM = Math.max(...h.map((q) => q[1]));
                  return <text key={`n${c.id}`} x={X(xM + 0.06)} y={Y(yM + 0.04)} fontSize={tam(TXT_NOMBRE, k)} fill="var(--sb-text-dim)" {...halo}>{c.seccion || c.label}</text>;
                })}
                {conNombresVigas && fisico.vigas.map((v, i) => {
                  const [x1, y1, x2, y2] = v.eje, L = Math.hypot(x2 - x1, y2 - y1), nombre = v.nombreSeccion || `V (${seccionTxt(v.b, v.h)})`;
                  if (!L || nombre.length * TXT_NOMBRE_VIGA * 0.6 > L) return null;      // no cabe en el tramo
                  const vert = Math.abs(x2 - x1) < Math.abs(y2 - y1), d = v.b / 2 + 0.22;
                  const tx = (x1 + x2) / 2 + (vert ? d : 0), ty = (y1 + y2) / 2 - (vert ? 0 : d);
                  return <text key={`nv${i}`} textAnchor="middle" fontSize={tam(TXT_NOMBRE_VIGA, k)} fill="var(--sb-text-dim)" {...halo}
                               transform={`translate(${X(tx)},${Y(ty)}) rotate(${vert ? -90 : 0})`}>{nombre}</text>;
                })}
              </g>
            )}
            {/* Bordes simplemente apoyados (momento liberado): el borde resaltado y triángulos de apoyo hacia el paño */}
            {capas.apoyos && <g pointerEvents="none">{modelo.panos.map((p) => <g key={`ap${p.id}`}>{bordesApoyados(p, liberadosPano(p, bordesAuto))}</g>)}</g>}
            {/* Vigas chatas, de borde y viguetas de distribución: elementos de la losa, en todas las vistas */}
            {modelo.detalles.map(detalle)}
            {/* El armado va encima de todo lo construido */}
            {armado?.map((q) => <VistaPlanoMuro key={q.id} plano={q.plano} X={(xc) => X(xc / 100)} Y={(yc) => Y(yc / 100)} k={K / 100} minTexto={px(7.5)} />)}
            {/* Franjas: las dibujadas y las del resultado (doble clic: su panel) */}
            {capas.franjas && modelo.franjas.filter((f) => !franjasRes.some((q) => q.id === f.id)).map((f) => (
              <line key={f.id} {...(editable ? { "data-losa": `franja:${f.id}` } : {})} x1={X(f.x1)} y1={Y(f.y1)} x2={X(f.x2)} y2={Y(f.y2)} stroke={sel(`franja:${f.id}`) ? "var(--sb-select)" : "var(--sb-label-orange)"}
                    strokeWidth={Math.max(f.ancho * K, px(3))} strokeOpacity={0.35} style={{ cursor: "pointer" }} />
            ))}
            {capas.franjas && franjasRes.map((f) => {
              const a = puntoFranja(f, f.s0), b = puntoFranja(f, f.s1), clave = `franja:${f.id}`, propia = !f.automatica;
              return (
                <g key={`f${f.id}`} data-franja={f.id} {...(propia && editable ? { "data-losa": clave } : {})} style={{ cursor: "pointer" }}>
                  <line x1={X(a[0])} y1={Y(a[1])} x2={X(b[0])} y2={Y(b[1])} strokeWidth={Math.max(f.ancho * K, px(4))} strokeOpacity={mostrar === "modelo" ? 0.3 : 0.12}
                        stroke={sel(clave) ? "var(--sb-select)" : f.estado === "ok" ? "var(--sb-label-orange)" : "var(--sb-fail)"} />
                  <line x1={X(a[0])} y1={Y(a[1])} x2={X(b[0])} y2={Y(b[1])} stroke={f.estado === "ok" ? "var(--sb-label-orange)" : "var(--sb-fail)"} strokeWidth={0.9} strokeDasharray="8 4" vectorEffect="non-scaling-stroke" />
                  {/* Su nombre dentro del paño, pasada la cara del primer apoyo (no sobre la viga); en los diagramas y en
                      «D/C máximo» va al centro del paño (RotulosResultadosLosa), lejos de los valores junto a las caras */}
                  {!ROTULO_AL_CENTRO.includes(mostrar) && (() => {
                    // A lo largo de la franja, como los nombres de viga y el rótulo de los resultados: girado en una
                    // franja en Y (de abajo arriba), a su izquierda, que es el lado de arriba de la franja en X
                    const [x0, y0] = puntoFranja(f, f.tramos[0]?.a ?? f.s0), enX = f.direccion === "X";
                    return <text textAnchor="start" fontSize={px(10)} fill={f.estado === "ok" ? "var(--sb-label-orange)" : "var(--sb-fail)"} {...halo}
                                 transform={enX ? `translate(${X(x0) + px(5)},${Y(y0) - px(5)})` : `translate(${X(x0) - px(5)},${Y(y0) - px(5)}) rotate(-90)`}>{f.id}</text>;
                  })()}
                  <title>{`${f.id} · ${f.tipo} · D/C ${f.dc.toFixed(2)}${f.fallas.length ? `\n${f.fallas.join("\n")}` : ""}\nDoble clic: abrir la franja`}</title>
                </g>
              );
            })}
            {res && mostrar !== "modelo" && mostrar !== "armado" && <RotulosResultadosLosa r={res} mostrar={mostrar} X={X} Y={Y} px={px} caraEn={caraEn} nombres={capas.franjas} />}
            {/* Tabiques y detalles constructivos */}
            {capas.cargas && modelo.cargasLineales.map((c) => {
              const activa = sel(`carga:${c.id}`);
              return (
                <g key={c.id} {...(editable ? { "data-losa": `carga:${c.id}`, style: { cursor: "pointer" } } : { pointerEvents: "none" })}>
                  <line x1={X(c.x1)} y1={Y(c.y1)} x2={X(c.x2)} y2={Y(c.y2)} stroke={activa ? "var(--sb-select)" : "#b45309"} strokeWidth={activa ? 4 : 3} vectorEffect="non-scaling-stroke" />
                  <text x={X((c.x1 + c.x2) / 2)} y={Y((c.y1 + c.y2) / 2) - px(5)} fontSize={px(9.5)} textAnchor="middle" fill="#b45309" pointerEvents="none" {...halo}>{c.id} · {fmt2(c.w)} tonf/m</text>
                </g>
              );
            })}
            {/* Paño seleccionado: un clic en un borde lo deja simplemente apoyado */}
            {panoSel && editable && herramienta === "seleccionar" && panoSel.poligono.map((a, b) => {
              const c = panoSel.poligono[(b + 1) % panoSel.poligono.length], s = px(8), auto = !!bordesAuto.get(panoSel.id)?.includes(b);
              const lib = liberadosPano(panoSel, bordesAuto).includes(b);
              return (
                <rect key={b} data-borde={`${panoSel.id}|${b}|${auto ? 1 : 0}`} x={X((a[0] + c[0]) / 2) - s / 2} y={Y((a[1] + c[1]) / 2) - s / 2} width={s} height={s}
                      fill={lib ? "var(--sb-borde-apoyado)" : "var(--sb-bg)"} stroke={lib ? "var(--sb-borde-apoyado)" : "var(--sb-select)"} strokeWidth={1.4} vectorEffect="non-scaling-stroke" style={{ cursor: "pointer" }}>
                  <title>{lib ? `Borde simplemente apoyado${auto ? " (extremo sin continuidad)" : ""}: clic para darle continuidad` : "Clic: borde simplemente apoyado (momento liberado)"}</title>
                </rect>
              );
            })}
            {!aj?.fondo && capaCad}
            {/* Encaje del plano: los puntos marcados */}
            {herramienta === "cad_encajar" && (() => {
              // El punto del plano que espera su par (con una guía hasta el cursor) y el pivote del giro
              const pendiente = encaje.mod ? encaje.cad2 : encaje.cad, marca = (q: P2, k: string) => (
                <circle key={k} cx={X(q[0])} cy={Y(q[1])} r={px(5)} fill="none" stroke="var(--sb-select)" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />);
              return (
                <g pointerEvents="none">
                  {encaje.mod && marca(encaje.mod, "pivote")}
                  {pendiente && marca(pendiente, "p")}
                  {pendiente && cur && <line x1={X(pendiente[0])} y1={Y(pendiente[1])} x2={X(cur[0])} y2={Y(cur[1])} stroke="var(--sb-select)" strokeWidth={1} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />}
                </g>
              );
            })()}
            {/* Lo que se está dibujando */}
            {inicio && fin && <line pointerEvents="none" x1={X(inicio[0])} y1={Y(inicio[1])} x2={X(fin[0])} y2={Y(fin[1])} stroke="var(--sb-select)" strokeWidth={1.4} strokeDasharray="6 3" vectorEffect="non-scaling-stroke" />}
            {inicio && fin && <text pointerEvents="none" x={X(fin[0]) + px(8)} y={Y(fin[1]) - px(8)} fontSize={px(10.5)} fill="var(--sb-select)" {...halo}>{fmt2(Math.hypot(fin[0] - inicio[0], fin[1] - inicio[1]))} m</text>}
            {cur && herramienta !== "cad_encajar" && cotasCursor(fin ?? cur)}
            {cur && <circle pointerEvents="none" cx={X(cur[0])} cy={Y(cur[1])} r={px(3.5)} fill="none" stroke="#16a34a" strokeWidth={1.4} vectorEffect="non-scaling-stroke" />}
            </>}
          </g>
        </svg>
        {seleccion && editable && <PanelSeleccionLosa nivel={nivel} caras={caras} />}
        {mostrar === "armado" && chataVista && (() => {
          const q = modelo.detalles.find((z) => z.id === chataVista.id), dz = res?.chatas?.find((c) => c.id === chataVista.id)?.diseno;
          return q && dz && res ? <ConsultaChata q={q} dz={dz} combinacion={res.combinacion} x={chataVista.px - 240} y={chataVista.py + 14} onCerrar={() => setChataVista(null)} /> : null;
        })()}
        {consulta && (
          <div className="absolute z-30 flex items-center gap-2 rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] px-2 py-1 text-[11px] shadow"
               style={{ left: consulta.px + 10, top: consulta.py + 10 }}>
            <span>Capa <b>{consulta.capa}</b></span>
            <button className="sb-btn h-[19px] px-1.5" onClick={() => { st.ajustarCad(nivel, { ocultas: [...(aj?.ocultas ?? []), consulta.capa] }); setConsulta(null); }}>Ocultar capa</button>
          </div>
        )}
        {editable && aj && panelCad && (
          <PanelPlanoCad d={datosCad} aj={aj} visible={capas.cad} setVisible={(x) => st.setVer("cad", x, vista)} ajustar={(c) => st.ajustarCad(nivel, c)}
                         herramienta={herramienta} setHerramienta={setHerramienta} onCerrar={() => setPanelCad(false)}
                         recargar={() => void st.importarCad(nivel).then(setMensaje).catch((e: unknown) => setMensaje(`No se pudo leer el plano: ${e instanceof Error ? e.message : String(e)}`))}
                         quitar={() => { if (window.confirm(`¿Quitar el plano ${aj.archivo} de ${nivel}?`)) { st.quitarCad(nivel); setPanelCad(false); } }} />
        )}
        {editable && importando && (
          <DialogoImportarCad onCerrar={() => setImportando(false)}
                              elegir={() => backend.elegirArchivo({ nombre: "Plano de referencia", extensiones: ["dxf", "dwg"] })}
                              onImportar={async (ruta, op) => {
                                try {
                                  setMensaje(await st.importarCad(nivel, ruta, { ...op, centro: [(e.x0 + e.x1) / 2, (e.y0 + e.y1) / 2] }));
                                  setImportando(false);
                                  setPanelCad(true);
                                } catch (err) { setMensaje(`No se pudo importar el plano: ${err instanceof Error ? err.message : String(err)}`); }
                              }} />
        )}
        {res && !plano && <LeyendaResultadosLosa r={res} mostrar={mostrar} />}
        {!modelo.panos.length && (
          <div className="pointer-events-none absolute inset-x-0 top-3 text-center text-[11px] text-[var(--sb-text-dim)]">
            {st.calculando === nivel ? "Leyendo las losas del modelo…" : modoBackend !== "electron" ? "El diseño de losas necesita la app de escritorio." : `El nivel ${nivel} no tiene losas.`}
          </div>
        )}
      </div>
      <CintaLosa herramienta={herramienta} setHerramienta={setHerramienta} paso={herramienta === "cad_encajar" ? (!encaje.cad ? "Punto del plano de referencia" : !encaje.mod ? "Su punto en el modelo (eje, cara o esquina)" : !encaje.cad2 ? "Segundo punto del plano para girarlo · Esc: solo mover" : "Su punto en el modelo")
                   : herramienta === "cad_consultar" ? "Clic en una línea del plano" : inicio ? "Segundo punto · Esc cancela" : herramienta !== "seleccionar" ? "Primer punto (las cotas son a las caras de los apoyos)" : null} calculando={st.calculando === nivel}
                 disenar={() => void disenar()} hayResultado={hayResultado} vigente={!!res} mostrar={mostrar} setMostrar={(m) => st.setMostrar(m, vista)}
                 casos={casos?.map((c) => c.nombre) ?? null} caso={caso} setCaso={(n) => st.setCaso(n, vista)}
                 capas={capas} setVer={(c, x) => st.setVer(c, x, vista)}
                 nivel={nivel} z={ed.niveles.find((n) => n.nombre === nivel)?.z ?? 0} sinPanos={!modelo.panos.length}
                 automaticas={modelo.franjasAutomaticas} setAutomaticas={(v) => st.setFranjasAutomaticas(nivel, v)}
                 onMetrado={() => abrirModal("metrado_losas")} hayCad={!!aj} onCad={() => (aj ? setPanelCad(!panelCad) : setImportando(true))} onPlano={hoja ? () => void enviarPlano() : null}
                 onReleer={() => { if (window.confirm(`¿Volver a leer del modelo los paños de ${nivel}? Se pierden su sección y cargas editadas.`)) void st.iniciar(nivel, true); }} />
    </div>
  );
}

/** Lo seleccionado: paño (sección, sentido, cargas), tabique, franja o detalle; editable. */
function PanelSeleccionLosa({ nivel, caras }: { nivel: string; caras: (p: P2) => Caras }) {
  const st = useLosaStore();
  const abrirModal = useBeamStore((s) => s.abrirModal);
  const modelo = nivelLosas(st, nivel);
  const [tipo, id] = (st.seleccion ?? ":").split(":");
  const dim = "text-[var(--sb-text-dim)]";
  const num = (v: number, f: (x: number) => void, ancho = 52) => (
    <input key={`${st.seleccion}${v}`} className="sb-input h-[19px] px-1 text-right text-[11px]" style={{ width: ancho }} defaultValue={v}
           onBlur={(e) => { const x = parseFloat(e.target.value); if (Number.isFinite(x) && x >= 0) f(x); }} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
  );
  const caso = (v: CasoCarga, f: (c: CasoCarga) => void) => (
    <select className="sb-input h-[19px] px-0.5 text-[11px]" value={v} onChange={(e) => f(e.target.value as CasoCarga)}><option>CM</option><option>CV</option></select>
  );
  /** Distancia de un elemento a la cara del apoyo de la izquierda o de abajo: al cambiarla, el elemento se mueve. */
  const aCara = (p: P2, lado: "izq" | "abajo", mover: (d: number) => void) => {
    const d = caras(p)[lado];
    return d === null ? null : <><span className={dim}>{lado === "izq" ? "A la cara izq." : "A la cara inferior"}</span>{num(Math.round(d * 1000) / 1000, (v) => mover(v - d))}<span className={dim}>m</span></>;
  };
  /** La distancia que ubica un segmento: transversal a él. */
  const ubicar = (q: { x1: number; y1: number; x2: number; y2: number }) => {
    const m: P2 = [(q.x1 + q.x2) / 2, (q.y1 + q.y2) / 2];
    return <div className="flex items-center gap-1.5">{Math.abs(q.x2 - q.x1) >= Math.abs(q.y2 - q.y1)
      ? aCara(m, "abajo", (d) => st.actualizar(nivel, st.seleccion!, { y1: q.y1 + d, y2: q.y2 + d }))
      : aCara(m, "izq", (d) => st.actualizar(nivel, st.seleccion!, { x1: q.x1 + d, x2: q.x2 + d }))}</div>;
  };
  const borrar = <button className="sb-btn flex h-[20px] items-center justify-center gap-1 text-[11px]" onClick={() => st.quitar(nivel, st.seleccion!)}><Trash2 size={11} /> Borrar</button>;
  let cuerpo: ReactNode = null;
  if (tipo === "pano") {
    const p = modelo.panos.find((q) => q.id === id);
    if (!p) return null;
    const sec = st.secciones.find((s) => s.nombre === p.seccion) ?? st.secciones[0];
    const todos = modelo.panos.map((q) => q.id);
    const cambiar = (c: Parameters<typeof st.actualizarPano>[2]) => st.actualizarPano(nivel, [p.id], c);
    cuerpo = (
      <>
        <div className="flex items-center gap-1.5">
          <b>{p.id}</b>
          <select className="sb-input h-[19px] px-0.5 text-[11px]" title="Sección (peralte) con la que se analiza y diseña el paño" value={p.seccion} onChange={(e) => cambiar({ seccion: e.target.value })}>
            {st.secciones.map((s) => <option key={s.nombre}>{s.nombre}</option>)}
          </select>
          {sec.tipo === "aligerada" && <span className={dim}>viguetas en {p.direccion}</span>}
        </div>
        {p.etabs && <span className={dim}>ETABS: {p.etabs}</span>}
        <div className="grid grid-cols-[auto_auto_1fr] items-center gap-x-1.5 gap-y-1">
          <span className={dim} title="Con el peso propio, como el caso muerto del modelo">Carga muerta (CM)</span>{num(p.cm, (v) => cambiar({ cm: v }))}<span className={dim}>tonf/m²</span>
          <span className={dim}>Carga viva (CV)</span>{num(p.cv, (v) => cambiar({ cv: v }))}<span className={dim}>tonf/m²</span>
        </div>
        <button className="sb-btn h-[20px] text-[11px]" title="Sección y cargas de este paño a todos los del nivel"
                onClick={() => st.actualizarPano(nivel, todos, { seccion: p.seccion, cm: p.cm, cv: p.cv })}>Aplicar a todos los paños</button>
      </>
    );
  } else if (tipo === "carga") {
    const c = modelo.cargasLineales.find((q) => q.id === id);
    if (!c) return null;
    cuerpo = (
      <>
        <div className="flex items-center gap-1.5"><b>{c.id}</b><span className={dim}>tabique · {fmt2(Math.hypot(c.x2 - c.x1, c.y2 - c.y1))} m</span></div>
        <div className="flex items-center gap-1.5">{num(c.w, (v) => st.actualizar(nivel, st.seleccion!, { w: v }))}<span className={dim}>tonf/m</span>{caso(c.caso, (v) => st.actualizar(nivel, st.seleccion!, { caso: v }))}
          <button className="sb-btn flex h-[19px] items-center px-1" title="Metrado de la carga" onClick={() => abrirModal("metrado_losas")}><Calculator size={11} /></button></div>
        {ubicar(c)}
        {borrar}
      </>
    );
  } else if (tipo === "franja") {
    const f = modelo.franjas.find((q) => q.id === id);
    if (!f) return null;
    cuerpo = (
      <>
        <div className="flex items-center gap-1.5"><b>{f.id}</b><span className={dim}>franja · {fmt2(Math.hypot(f.x2 - f.x1, f.y2 - f.y1))} m</span></div>
        <div className="flex items-center gap-1.5"><span className={dim}>Ancho</span>{num(f.ancho, (v) => v >= 0.1 && st.actualizar(nivel, st.seleccion!, { ancho: v }))}<span className={dim}>m</span></div>
        {ubicar(f)}
        {borrar}
      </>
    );
  } else if (tipo === "detalle") {
    const q = modelo.detalles.find((z) => z.id === id);
    if (!q) return null;
    cuerpo = (
      <>
        <div className="flex items-center gap-1.5"><b>{q.id}</b><span className={dim}>{NOMBRE_DETALLE[q.tipo].toLowerCase()}</span></div>
        <div className="flex items-center gap-1.5"><span className={dim}>b × h</span>{num(q.b, (v) => v > 0 && st.actualizar(nivel, st.seleccion!, { b: v }), 44)}{num(q.h, (v) => v > 0 && st.actualizar(nivel, st.seleccion!, { h: v }), 44)}<span className={dim}>m</span></div>
        {q.tipo === "vigueta" && <input key={q.id} className="sb-input h-[19px] px-1 text-[11px]" defaultValue={q.acero} onBlur={(e) => st.actualizar(nivel, st.seleccion!, { acero: e.target.value })} />}
        {ubicar(q)}
        {borrar}
      </>
    );
  }
  if (!cuerpo) return null;
  return <div className="absolute left-1.5 top-1.5 flex max-w-[300px] flex-col gap-1 rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] p-1.5 text-[11px] shadow">{cuerpo}</div>;
}

/** «Mostrar» de cada ventana, como ETABS; sin diseño vigente, el modelo y el 3D (solo el concreto). */
function SelectorMostrar({ vigente, conCasos, mostrar, setMostrar }: { vigente: boolean; conCasos: boolean; mostrar: MostrarLosa; setMostrar: (m: MostrarLosa) => void }) {
  const opciones = (Object.keys(NOMBRE_MOSTRAR_LOSA) as MostrarLosa[]).filter((k) => (k === "casos" ? conCasos : vigente || k === "modelo" || k === "3d"));
  return (
    <select className="sb-input h-[19px] px-0.5 text-[10.5px]" value={opciones.includes(mostrar) ? mostrar : "modelo"} onChange={(e) => setMostrar(e.target.value as MostrarLosa)}>
      {opciones.map((k) => <option key={k} value={k}>{NOMBRE_MOSTRAR_LOSA[k]}</option>)}
    </select>
  );
}

/** Caso de carga viva que se mira: en la lista o uno por uno. */
function SelectorCaso({ casos, caso, setCaso }: { casos: string[]; caso: number; setCaso: (n: number) => void }) {
  const boton = (paso: number, titulo: string, icono: ReactNode) => (
    <button title={titulo} aria-label={titulo} onClick={() => setCaso((caso + paso + casos.length) % casos.length)}
            className="flex h-[19px] w-[18px] items-center justify-center rounded-[2px] hover:bg-[var(--sb-hover-bg,rgba(0,0,0,0.06))]">{icono}</button>
  );
  return (
    <span className="flex items-center">
      {boton(-1, "Caso anterior", <ChevronLeft size={12} />)}
      <select className="sb-input h-[19px] px-0.5 text-[10.5px]" title="Paños con carga viva; la carga muerta va en todos" value={caso} onChange={(e) => setCaso(Number(e.target.value))}>
        {casos.map((n, i) => <option key={i} value={i}>{i + 1} de {casos.length} · {n}</option>)}
      </select>
      {boton(1, "Caso siguiente", <ChevronRight size={12} />)}
    </span>
  );
}

/** Cinta de la planta de losas: herramientas, Diseñar y resultados a mostrar. */
function CintaLosa({ herramienta, setHerramienta, paso, calculando, disenar, hayResultado, vigente, mostrar, setMostrar, casos, caso, setCaso, capas, setVer, nivel, z, sinPanos, automaticas, setAutomaticas, onMetrado, hayCad, onCad, onPlano, onReleer }: {
  herramienta: HerramientaLosa; setHerramienta: (h: HerramientaLosa) => void; paso: string | null; calculando: boolean; disenar: () => void;
  hayResultado: boolean; vigente: boolean; mostrar: MostrarLosa; setMostrar: (m: MostrarLosa) => void; casos: string[] | null; caso: number; setCaso: (n: number) => void; capas: Record<CapaLosa, boolean>; setVer: (c: CapaLosa, v: boolean) => void; nivel: string; z: number; sinPanos: boolean;
  automaticas: boolean; setAutomaticas: (v: boolean) => void; onMetrado: () => void; hayCad: boolean; onCad: () => void; onPlano: (() => void) | null; onReleer: () => void;
}) {
  const boton = (h: HerramientaLosa, icono: ReactNode, titulo: string) => (
    <button title={titulo} aria-label={titulo} onClick={() => setHerramienta(herramienta === h && h !== "seleccionar" ? "seleccionar" : h)}
            className={`flex h-[19px] w-[22px] items-center justify-center rounded-[2px] ${herramienta === h ? "bg-[var(--sb-brand)] text-white" : "hover:bg-[var(--sb-hover-bg,rgba(0,0,0,0.06))]"}`}>
      {icono}
    </button>
  );
  const sep = <span className="mx-1 h-[14px] w-px bg-[var(--sb-border)]" />;
  const [verAbierto, setVerAbierto] = useState(false);
  const modelo = mostrar === "modelo";
  return (
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[3px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      {modelo && <>
      {boton("seleccionar", <MousePointer2 size={12} />, "Seleccionar")}
      {boton("franja", <IcoFranja size={14} />, "Franja de diseño")}
      {boton("tabique", <IcoCargaLineal size={14} />, "Carga lineal (tabique)")}
      {boton("viga_chata", <IcoVigaChata size={14} />, "Viga chata: dos puntos; termina en las caras de sus apoyos")}
      {boton("viga_borde", <IcoVigaBorde size={14} />, "Viga de borde: dos puntos; termina en las caras de sus apoyos")}
      {boton("vigueta", <IcoVigueta size={14} />, "Vigueta de distribución: dos puntos; termina en las caras de sus apoyos")}
      <button title="Metrado de cargas" aria-label="Metrado de cargas" onClick={onMetrado} className="flex h-[19px] w-[22px] items-center justify-center rounded-[2px] hover:bg-[var(--sb-hover-bg,rgba(0,0,0,0.06))]"><Calculator size={12} /></button>
      <button title={hayCad ? "Plano de referencia" : "Importar plano de referencia"} aria-label="Plano de referencia" onClick={onCad}
              className={`flex h-[19px] w-[22px] items-center justify-center rounded-[2px] ${hayCad ? "text-[var(--sb-brand)]" : ""} hover:bg-[var(--sb-hover-bg,rgba(0,0,0,0.06))]`}><IcoAutocad size={13} /></button>
      {sep}
      </>}
      {/* Repite «Diseñar el nivel» de la barra superior: pendiente de que Luis decida si sale de la cinta (C-15/C-17) */}
      <button title="Diseñar el nivel" disabled={calculando || sinPanos} onClick={disenar}
              className="sb-btn flex h-[19px] items-center gap-1 px-1.5 text-[10.5px] disabled:opacity-50">
        {calculando && <Loader2 size={11} className="animate-spin" />}Diseñar
      </button>
      {modelo && <label className="flex items-center gap-1" title="Una franja por paño corrido, al centro, en el sentido de las viguetas">
        <input type="checkbox" className="sb-check" checked={automaticas} onChange={(e) => setAutomaticas(e.target.checked)} />Franjas automáticas
      </label>}
      {sep}
      <SelectorMostrar vigente={vigente} conCasos={!!casos} mostrar={mostrar} setMostrar={setMostrar} />
      {mostrar === "casos" && casos && <SelectorCaso casos={casos} caso={caso} setCaso={setCaso} />}
      {mostrar !== "plano" && (
        <span className="relative">
          <button title="Capas visibles" aria-label="Capas visibles" onClick={() => setVerAbierto(!verAbierto)}
                  className={`flex h-[19px] w-[22px] items-center justify-center rounded-[2px] ${verAbierto ? "bg-[var(--sb-brand)] text-white" : "hover:bg-[var(--sb-hover-bg,rgba(0,0,0,0.06))]"}`}><Eye size={12} /></button>
          {verAbierto && <>
            <div className="fixed inset-0 z-20" onClick={() => setVerAbierto(false)} />
            <div className="absolute bottom-full left-0 z-30 mb-1 flex flex-col gap-[3px] rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] px-2 py-1.5 shadow">
              {(Object.keys(NOMBRE_CAPA_LOSA) as CapaLosa[]).map((c) => (
                <label key={c} className="flex items-center gap-1.5"><input type="checkbox" className="sb-check" checked={capas[c]} onChange={(e) => setVer(c, e.target.checked)} />{NOMBRE_CAPA_LOSA[c]}</label>
              ))}
            </div>
          </>}
        </span>
      )}
      {mostrar === "plano" && onPlano && (
        <button className="sb-btn h-[19px] px-1.5 text-[10.5px] disabled:opacity-50" disabled={!onPlano} onClick={() => onPlano?.()} title="Plano en AutoCAD">Plano en AutoCAD</button>
      )}
      {hayResultado && !vigente && <span className="ml-1 text-[var(--sb-label-orange)]">Sin diseñar</span>}
      {paso && <span className="ml-2 truncate text-[var(--sb-text-dim)]">{paso}</span>}
      <button title="Volver a leer los paños del modelo" aria-label="Volver a leer los paños del modelo" onClick={onReleer} className="ml-auto flex h-[19px] w-[22px] items-center justify-center rounded-[2px] hover:bg-[var(--sb-hover-bg,rgba(0,0,0,0.06))]"><RefreshCw size={11} /></button>
      <span className="text-[var(--sb-text-dim)]">{nivel} · Z = {z.toFixed(2)} m</span>
    </div>
  );
}
