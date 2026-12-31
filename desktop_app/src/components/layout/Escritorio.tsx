import { useShallow } from "zustand/react/shallow";
import {
  DockviewReact, type DockviewApi, type DockviewTheme, type IDockviewHeaderActionsProps, type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "dockview";
import "dockview/dist/styles/dockview.css";
import { Maximize2, Minimize2, SquareArrowDownLeft, X } from "lucide-react";
import { lazy, Suspense, useEffect, useReducer, useRef, useState, type FunctionComponent } from "react";
import { nombrePortico, useBeamStore, vigaDe, type Vista } from "../../store/useBeamStore";
import { baseEdificio } from "../../lib/cimentacion";
import { pisoMaestro, rangoPisos, textoPisos } from "../../lib/pisosEtabs";
import { grupoTipico } from "../../lib/planoLosa";
import { escritorio, VistaContext } from "../../store/vistaPanel";
import { LimiteError } from "../ui/LimiteError";
import { esPestanaDiseno, PESTANAS_DISENO, type PestanaDiseno } from "../ui/PanelFiltro";
import { useColumnStore } from "../../store/useColumnStore";
import { useCimentacionStore } from "../../store/useCimentacionStore";
import { useLosaStore } from "../../store/useLosaStore";
import { useMuroStore } from "../../store/useMuroStore";
import { useSeccionColumnaStore } from "../../store/useSeccionColumnaStore";
import { esDelModelo } from "../../lib/seccionColumna";
import { useAlbanileriaStore } from "../../store/useAlbanileriaStore";
import { useEscaleraStore } from "../../store/useEscaleraStore";
import { BarraColumna } from "../views/BarraColumna";
import { BarraDetallado } from "../views/BarraDetallado";
import { DetalladoView } from "../views/DetalladoView";
import { ElevacionView } from "../views/ElevacionView";
import { PlantaView } from "../views/PlantaView";

// Las vistas con Three.js se cargan aparte, al abrirlas: el arranque no espera a la librería 3D
const Vista3D = lazy(() => import("../views/Vista3D").then((m) => ({ default: m.Vista3D })));
const PanelColumna = lazy(() => import("../views/SeccionColumnaView").then((m) => ({ default: m.PanelColumna })));
const MuroView = lazy(() => import("../views/MuroView").then((m) => ({ default: m.MuroView })));
const BarraMuro = lazy(() => import("../views/MuroView").then((m) => ({ default: m.BarraMuro })));
const ZapataView = lazy(() => import("../views/ZapataView").then((m) => ({ default: m.ZapataView })));
const BarraZapata = lazy(() => import("../views/ZapataView").then((m) => ({ default: m.BarraZapata })));
const FranjaView = lazy(() => import("../views/FranjaView").then((m) => ({ default: m.FranjaView })));
const BarraFranja = lazy(() => import("../views/FranjaView").then((m) => ({ default: m.BarraFranja })));
const AlbanileriaView = lazy(() => import("../views/AlbanileriaView").then((m) => ({ default: m.AlbanileriaView })));
const BarraAlbanileria = lazy(() => import("../views/AlbanileriaView").then((m) => ({ default: m.BarraAlbanileria })));
const EscaleraView = lazy(() => import("../views/EscaleraView").then((m) => ({ default: m.EscaleraView })));
const BarraEscalera = lazy(() => import("../views/EscaleraView").then((m) => ({ default: m.BarraEscalera })));
const cargando = <div className="flex h-full items-center justify-center text-[11px] text-[var(--sb-text-dim)]">Cargando…</div>;

/** Diseñadores que ocupan todo el escritorio (no se comparten con otra vista). Vigas sí, junto a una planta; en
 *  escaleras el detallador es la única ventana que se abre. */
const EXCLUSIVOS: readonly string[] = ["columna", "muro", "albanileria"];

/** Tema de dockview mapeado a la paleta de la app (clase en index.css). */
const TEMA: DockviewTheme = { name: "structural", className: "dockview-theme-sd", gap: 5, dndOverlayMounting: "absolute" };

/** Título de una ventana según su contenido (nivel, eje, viga activa). */
function useTitulo(id: string): string {
  const s = useBeamStore(useShallow((q) => ({ edificio: q.edificio, elementoActivo: q.elementoActivo, modoDiseno: q.modoDiseno, nivel: q.nivel, vigaActiva: q.vigaActiva, vistas: q.vistas, gruposPisos: q.gruposPisos })));
  const idCol = useColumnStore((c) => c.columnaActiva);
  const secCol = useSeccionColumnaStore((c) => (c.activa && !esDelModelo(c.activa) ? c.datos[c.activa]?.seccion.nombre : undefined));
  const zapataActiva = useCimentacionStore((c) => c.zapataActiva);
  const franjaActiva = useLosaStore((c) => c.franjaActiva);
  const tipicosLosa = useLosaStore((c) => c.tipicos);
  const muroAlb = useAlbanileriaStore((c) => c.muroActivo);
  const muroSec = useMuroStore((c) => c.muroActivo);
  const tramo = useEscaleraStore((c) => (c.escaleras.find((q) => q.id === c.activa) ?? c.escaleras[0])?.nombre);
  if (id === "muro") {
    const pl = s.edificio?.placas.find((p) => `placa:${p.id}` === s.elementoActivo);
    // Una sección dibujada lleva su nombre (S1, S2…)
    return `Placa - ${pl ? `${pl.label} (${pl.nivel ?? s.nivel})` : muroSec ? muroSec.slice(muroSec.indexOf("|") + 1) : "-"}`;
  }
  if (id === "detallado") {
    const v = vigaDe(s.edificio, s.vigaActiva);
    return `Viga - ${v ? nombrePortico(v) : "-"}`;
  }
  if (id === "zapata") return `Zapata - ${zapataActiva ?? "-"}`;
  if (id === "franja") return `Franja - ${franjaActiva ? `${franjaActiva.id} (${franjaActiva.nivel})` : "-"}`;
  if (id === "albanileria") return `Muro - ${muroAlb ? `${muroAlb.split("|")[1]} (${muroAlb.split("|")[0]})` : "-"}`;
  if (id === "escalera") return `Escalera - ${tramo ?? "-"}`;
  if (id === "columna") {
    const col = s.edificio?.columnas.find((c) => c.id === idCol);
    return `Columna - ${secCol ?? (col ? `${col.label} (${col.nivel ?? s.nivel})` : "-")}`;
  }
  const v: Vista | undefined = s.vistas.find((q) => q.id === id);
  if (v?.tipo === "3d") return "Vista 3D";
  if (v?.tipo === "elevacion") return `Elevación - Eje ${v.eje?.eje ?? "-"}`;
  // Diseño de cimentación: toda planta muestra la base del edificio (solo se ve en este modo)
  if (s.modoDiseno === "cimentacion") {
    const ed = useCimentacionStore.getState().edificioCim ?? s.edificio;
    return `Planta - Base - Z = ${ed ? baseEdificio(ed).z.toFixed(2) : "-"} (m)`;
  }
  let nombre = v?.nivel ?? s.nivel;
  // Vigas: la planta es la del piso maestro, con los pisos que engloba («Story1–Story9»)
  if (s.modoDiseno === "vigas" && s.edificio && nombre) {
    nombre = pisoMaestro(s.edificio, s.gruposPisos, nombre);
    const rango = rangoPisos(s.edificio, s.gruposPisos, nombre);
    if (rango) return `Planta - ${rango}`;
  }
  if (s.modoDiseno === "losas" && nombre) {
    const pisos = grupoTipico(tipicosLosa, nombre)?.niveles;
    if (pisos && s.edificio) return `Planta - ${textoPisos(s.edificio, pisos)}`;
  }
  const nivel = s.edificio?.niveles.find((n) => n.nombre === nombre);
  return `Planta - ${nombre} - Z = ${nivel ? nivel.z.toFixed(2) : "-"} (m)`;
}

const lleno = (hijo: JSX.Element) => <div className="relative h-full w-full bg-[var(--sb-bg)]"><div className="absolute inset-0">{hijo}</div></div>;

/** Ventana de vista: un clic la deja activa y cambia de contenido con pln, elv y 3-d. */
function PanelVista(props: IDockviewPanelProps) {
  const id = props.api.id;
  const tipo = useBeamStore((s) => s.vistas.find((q) => q.id === id)?.tipo);
  const activar = useBeamStore((s) => s.activarVista);
  return (
    <VistaContext.Provider value={id}>
      <div className="h-full w-full" onPointerDownCapture={() => activar(id)}>
        {lleno(tipo === "3d" ? <LimiteError key="3d" nombre="la vista 3D"><Suspense fallback={cargando}><Vista3D /></Suspense></LimiteError>
          : tipo === "elevacion" ? <LimiteError key="elevacion" nombre="la elevación"><ElevacionView /></LimiteError>
          : <LimiteError key="planta" nombre="la planta"><PlantaView /></LimiteError>)}
      </div>
    </VistaContext.Provider>
  );
}

const COMPONENTES: Record<string, FunctionComponent<IDockviewPanelProps>> = {
  vista: PanelVista,
  detallado: () => (
    <div className="flex h-full w-full flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1"><div className="absolute inset-0"><LimiteError nombre="el detallado"><DetalladoView /></LimiteError></div></div>
      <LimiteError nombre="la barra" enLinea><BarraDetallado /></LimiteError>
    </div>
  ),
  columna: () => (
    <div className="flex h-full w-full flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1"><div className="absolute inset-0"><LimiteError nombre="la columna"><Suspense fallback={cargando}><PanelColumna /></Suspense></LimiteError></div></div>
      <LimiteError nombre="la barra" enLinea><BarraColumna /></LimiteError>
    </div>
  ),
  muro: () => (
    <div className="flex h-full w-full flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1"><div className="absolute inset-0"><LimiteError nombre="la placa"><Suspense fallback={cargando}><MuroView /></Suspense></LimiteError></div></div>
      <LimiteError nombre="la barra" enLinea><Suspense fallback={null}><BarraMuro /></Suspense></LimiteError>
    </div>
  ),
  zapata: () => (
    <div className="flex h-full w-full flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1"><div className="absolute inset-0"><LimiteError nombre="la zapata"><Suspense fallback={cargando}><ZapataView /></Suspense></LimiteError></div></div>
      <LimiteError nombre="la barra" enLinea><Suspense fallback={null}><BarraZapata /></Suspense></LimiteError>
    </div>
  ),
  franja: () => (
    <div className="flex h-full w-full flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1"><div className="absolute inset-0"><LimiteError nombre="la franja"><Suspense fallback={cargando}><FranjaView /></Suspense></LimiteError></div></div>
      <LimiteError nombre="la barra" enLinea><Suspense fallback={null}><BarraFranja /></Suspense></LimiteError>
    </div>
  ),
  albanileria: () => (
    <div className="flex h-full w-full flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1"><div className="absolute inset-0"><LimiteError nombre="el muro"><Suspense fallback={cargando}><AlbanileriaView /></Suspense></LimiteError></div></div>
      <LimiteError nombre="la barra" enLinea><Suspense fallback={null}><BarraAlbanileria /></Suspense></LimiteError>
    </div>
  ),
  escalera: () => (
    <div className="flex h-full w-full flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1"><div className="absolute inset-0"><LimiteError nombre="la escalera"><Suspense fallback={cargando}><EscaleraView /></Suspense></LimiteError></div></div>
      <LimiteError nombre="la barra" enLinea><Suspense fallback={null}><BarraEscalera /></Suspense></LimiteError>
    </div>
  ),
};

/** Pestaña: título y ×; se arrastra para acoplarla en otro lado y doble clic maximiza su grupo. */
function Pestana(props: IDockviewPanelHeaderProps) {
  const titulo = useTitulo(props.api.id);
  const activa = useBeamStore((s) => s.vistaActiva === props.api.id && !esPestanaDiseno(s.pestanaIzq));
  return (
    <div className="flex h-full items-center gap-1.5 px-2" title="Arrastre para mover la ventana · doble clic para maximizar"
         onDoubleClick={() => (props.api.group.api.isMaximized() ? props.api.group.api.exitMaximized() : props.api.group.api.maximize())}>
      <span className={`whitespace-nowrap ${activa ? "font-semibold" : ""}`}>{titulo}</span>
      <button type="button" title="Cerrar" className="rounded-sm opacity-70 hover:bg-[var(--sb-hover-ui)] hover:opacity-100"
              onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); props.api.close(); }}>
        <X size={9} strokeWidth={1.8} />
      </button>
    </div>
  );
}

/** Acciones del grupo: maximizar / restaurar (se cierra con la × de su pestaña; una ventana flotante de un proyecto anterior se puede acoplar). */
function AccionesGrupo(props: IDockviewHeaderActionsProps) {
  const [, refrescar] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const a = props.api.onDidLocationChange(refrescar);
    const b = props.containerApi.onDidMaximizedGroupChange(refrescar);
    return () => { a.dispose(); b.dispose(); };
  }, [props.api, props.containerApi]);
  const flotante = props.api.location.type === "floating";
  const maximizado = props.api.isMaximized();
  const btn = "flex h-[15px] w-[15px] items-center justify-center rounded-sm text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)] hover:text-[var(--sb-text)]";
  return (
    <div className="flex h-full items-center gap-1 pr-1.5">
      {flotante && (
        <button type="button" className={btn} title="Acoplar la ventana" onClick={() => props.api.moveTo({ position: "right" })}>
          <SquareArrowDownLeft size={11} strokeWidth={1.6} />
        </button>
      )}
      {!flotante && (
        <button type="button" className={btn} title={maximizado ? "Restaurar" : "Maximizar"}
                onClick={() => (maximizado ? props.api.exitMaximized() : props.api.maximize())}>
          {maximizado ? <Minimize2 size={10} strokeWidth={1.6} /> : <Maximize2 size={10} strokeWidth={1.6} />}
        </button>
      )}
    </div>
  );
}

/**
 * Área de trabajo con ventanas acoplables (dockview): las pestañas se arrastran a otro grupo o a cualquier borde,
 * se pueden poner flotantes, maximizar y redimensionar. El store decide qué vistas están abiertas.
 */
export function Escritorio() {
  const [api, setApi] = useState<DockviewApi | null>(null);
  const s = useBeamStore(useShallow((q) => ({ columnaAbierta: q.columnaAbierta, detalladoAbierto: q.detalladoAbierto, edificio: q.edificio, maximizarColumna: q.maximizarColumna, muroAbierto: q.muroAbierto, zapataAbierta: q.zapataAbierta, franjaAbierta: q.franjaAbierta, albanileriaAbierta: q.albanileriaAbierta, escaleraAbierta: q.escaleraAbierta, pestanaIzq: q.pestanaIzq, vigaActiva: q.vigaActiva, vistaActiva: q.vistaActiva, vistas: q.vistas })));
  const abiertos: Record<PestanaDiseno, boolean> = {
    detallado: s.detalladoAbierto && !!vigaDe(s.edificio, s.vigaActiva),
    columna: s.columnaAbierta,
    muro: s.muroAbierto,
    zapata: s.zapataAbierta,
    franja: s.franjaAbierta,
    albanileria: s.albanileriaAbierta,
    escalera: s.escaleraAbierta,
  };
  const idsVistas = s.vistas.map((q) => q.id).join("|");
  const objetivo = esPestanaDiseno(s.pestanaIzq) ? s.pestanaIzq : s.vistaActiva;
  const [version, refrescar] = useReducer((n: number) => n + 1, 0);
  const cerrandoDesdeStore = useRef(false);
  const ultimaActiva = useRef<string | null>(null);
  /** Mientras se reacomoda una pestaña por código: ni cierre ni cambio de ventana activa van al store. */
  const moviendo = useRef(false);

  useEffect(() => {
    if (!api) return;
    escritorio.guardar = () => api.toJSON();
    escritorio.restaurar = (d) => {
      cerrandoDesdeStore.current = true;
      try {
        api.fromJSON(d as Parameters<DockviewApi["fromJSON"]>[0]);
      } catch {
        api.clear();   // distribución dañada: las ventanas se vuelven a abrir desde el store
      } finally {
        cerrandoDesdeStore.current = false;
        ultimaActiva.current = null;
        refrescar();
      }
    };
    escritorio.reiniciar = () => {
      cerrandoDesdeStore.current = true;
      try {
        api.clear();
      } finally {
        cerrandoDesdeStore.current = false;
        ultimaActiva.current = null;
        refrescar();
      }
    };
  }, [api]);

  // dockview → store: cierre con la × y pestaña activa
  useEffect(() => {
    if (!api) return;
    const quitar = api.onDidRemovePanel((p) => {
      if (cerrandoDesdeStore.current || moviendo.current) return;
      const st = useBeamStore.getState();
      if (esPestanaDiseno(p.id)) st.cerrarPestana(p.id);
      else st.cerrarVista(p.id);
      refrescar();   // si el store no permite cerrarla (única ventana), la sincronización la vuelve a abrir
    });
    const activa = api.onDidActivePanelChange((p) => {
      if (!p || moviendo.current) return;
      ultimaActiva.current = p.id;
      const st = useBeamStore.getState();
      if (esPestanaDiseno(p.id)) {
        if (st.pestanaIzq !== p.id) st.setPestanaIzq(p.id);
        // Columnas, placas y albañilería: siempre a pantalla completa del escritorio
        if (EXCLUSIVOS.includes(p.id) && p.api.location.type === "grid") requestAnimationFrame(() => { if (!p.api.isMaximized()) p.api.maximize(); });
      }
      else if (st.vistaActiva !== p.id || esPestanaDiseno(st.pestanaIzq)) st.activarVista(p.id);
    });
    return () => { quitar.dispose(); activa.dispose(); };
  }, [api]);

  // store → dockview: abrir, cerrar y activar ventanas
  useEffect(() => {
    if (!api) return;
    const cerrar = (id: string) => {
      const panel = api.getPanel(id);
      if (!panel) return;
      cerrandoDesdeStore.current = true;
      panel.api.close();
      cerrandoDesdeStore.current = false;
    };
    /**
     * Distribución inicial (planta a un lado, 3D al otro, nada más): al abrirse el detallado en el grupo de la planta,
     * la planta pasa al grupo de la 3D para seguir eligiendo tramos; la 3D queda en su pestaña. Solo se mueven
     * pestañas: los tamaños de los grupos no cambian. Con cualquier otra distribución no se toca nada.
     */
    const planta3DaDetalladoPlanta = () => {
      const det = api.getPanel("detallado");
      const grupos = api.groups.filter((g) => g.api.location.type === "grid");
      if (!det || grupos.length !== 2 || api.groups.length !== 2 || api.hasMaximizedGroup()) return;
      const tipo = (pid: string) => s.vistas.find((q) => q.id === pid)?.tipo;
      const g3d = grupos.find((g) => g.panels.length === 1 && tipo(g.panels[0].id) === "3d");
      const gPlanta = grupos.find((g) => g !== g3d);
      const plantas = gPlanta?.panels.filter((p) => p.id !== "detallado") ?? [];
      if (!g3d || !gPlanta || det.group !== gPlanta || plantas.length !== 1 || tipo(plantas[0].id) !== "planta") return;
      moviendo.current = true;
      try {
        plantas[0].api.moveTo({ group: g3d, position: "center", skipSetActive: true });
        // La planta queda al frente de su grupo y el detallado sigue siendo la ventana activa
        plantas[0].api.setActive();
        det.api.setActive();
      } finally {
        moviendo.current = false;
      }
    };
    api.panels.filter((p) => !esPestanaDiseno(p.id) && !s.vistas.some((q) => q.id === p.id)).forEach((p) => cerrar(p.id));
    s.vistas.forEach((v, i) => {
      if (api.getPanel(v.id)) return;
      const previa = s.vistas.slice(0, i).reverse().map((q) => api.getPanel(q.id)).find(Boolean) ?? api.panels[0];
      api.addPanel({
        id: v.id, component: "vista", tabComponent: "pestana",
        position: previa ? { referencePanel: previa, direction: v.tipo === "elevacion" ? "within" as const : "right" as const } : undefined,
      });
    });
    PESTANAS_DISENO.forEach((id) => {
      if (abiertos[id] && !api.getPanel(id)) {
        const vecina = api.panels.find((p) => p.id !== "3d");
        api.addPanel({ id, component: id, tabComponent: "pestana",
          position: vecina ? { referencePanel: vecina, direction: "within" as const } : undefined });
        if (id === "detallado") planta3DaDetalladoPlanta();
      } else if (!abiertos[id]) cerrar(id);
    });
    if (ultimaActiva.current !== objetivo) {
      ultimaActiva.current = objetivo;
      api.getPanel(objetivo)?.api.setActive();
    }
  }, [api, abiertos.detallado, abiertos.columna, abiertos.muro, abiertos.zapata, abiertos.franja, abiertos.albanileria, abiertos.escalera, idsVistas, objetivo, version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Losas y cimentación: su única planta ocupa todo el escritorio (sin grupos maximizados ni flotantes de antes)
  const modo = useBeamStore((q) => q.modoDiseno);
  useEffect(() => {
    if (!api || (modo !== "losas" && modo !== "cimentacion")) return;
    const id = requestAnimationFrame(() => {
      if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
      const unica = api.panels.filter((p) => !esPestanaDiseno(p.id));
      if (unica.length === 1 && unica[0].api.location.type !== "grid") unica[0].api.moveTo({ position: "center" });
    });
    return () => cancelAnimationFrame(id);
  }, [api, modo]);

  // Clic en una columna, placa o muro de albañilería de la planta o la 3D: su ventana ocupa todo el escritorio y las demás
  // quedan ocultas tras sus pestañas
  useEffect(() => {
    if (!api || !s.maximizarColumna) return;
    const id = requestAnimationFrame(() => {
      const pest = useBeamStore.getState().pestanaIzq;
      if (pest === "escalera") return;
      const panel = api.getPanel(pest === "muro" || pest === "albanileria" ? pest : "columna");
      if (!panel || panel.api.location.type === "floating") return;
      panel.api.setActive();
      if (!panel.api.isMaximized()) panel.api.maximize();
    });
    return () => cancelAnimationFrame(id);
  }, [api, s.maximizarColumna]);

  return (
    <DockviewReact className="h-full w-full" theme={TEMA}
                   components={COMPONENTES} tabComponents={{ pestana: Pestana }} rightHeaderActionsComponent={AccionesGrupo}
                   disableTabsOverflowList scrollbars="native" floatingGroupBounds="boundedWithinViewport"
                   onReady={(e) => setApi(e.api)} />
  );
}
