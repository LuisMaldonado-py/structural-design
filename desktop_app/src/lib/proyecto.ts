// Guardar y abrir proyecto: el modelo, las ediciones, las alertas ignoradas, la configuración y las ventanas en un archivo.
// Los diseños no se guardan: se recalculan al abrir cada pórtico, columna o muro, con sus ediciones.

import { backend } from "../api/backend";
import {
  filtrarEdificioPorSecciones, useBeamStore, VISIBLE_INICIAL, type FiltroElementos, type Visibilidad, type Vista,
} from "../store/useBeamStore";
import { configColumnasVigente, useColumnStore } from "../store/useColumnStore";
import { useCimentacionStore, type ModeloCimentacion } from "../store/useCimentacionStore";
import { useMuroStore } from "../store/useMuroStore";
import { sinModelo, useSeccionColumnaStore } from "../store/useSeccionColumnaStore";
import { esDelModelo, fijosAlDia } from "./seccionColumna";
import { useLosaStore } from "../store/useLosaStore";
import { useAlbanileriaStore } from "../store/useAlbanileriaStore";
import { useEscaleraStore } from "../store/useEscaleraStore";
import { escritorio } from "../store/vistaPanel";
import { FUNCIONES, modoDisponible } from "./funciones";
import { clavePierDe } from "./pierMuro";
import { modoDelSistema, sistemasColumna } from "./sistemaProyecto";
import { gruposPisosVigentes } from "./pisosEtabs";
import type { ModoDiseno } from "../types/beamDTO";

const VERSION = 1;
const TIPO = "structural-design-proyecto";
const FILTRO = { nombre: "Proyecto de STRUCTURAL DESIGN", extensiones: ["sdproj"] };

/** Lo que define el proyecto en cada store. */
const CLAVES_VIGAS = [
  "config", "gruposPisos", "gruposEjes", "ediciones", "edicionesEstribos", "montajeApagado", "armadoFijo", "ignoradas", "casosDeflexion", "offsetsApoyos", "seccionesExcluidas",
  "resumen", "modoDiseno", "filtroNiveles", "vistaDetalle", "vistas", "vistaActiva",
  "nivel", "ejeElevacion", "visible",
] as const;
const CLAVES_COLUMNAS = ["config", "ediciones", "ignoradas", "resumen", "armado3d", "verSeparacion"] as const;
/** 2: con el sismo cruzado en las columnas giradas 90° (2026-12-30). Lo guardado con uno anterior no vale para ellas. */
const CALCULO_COLUMNAS = 2;
const CLAVES_MUROS = ["muroActivo", "secciones", "cargas", "fuenteCargas", "opciones", "materiales", "armado", "grupoDe", "subsecciones"] as const;

const elegir = (o: object, claves: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(claves.map((k) => [k, (o as Record<string, unknown>)[k]]));

let restaurando = false;
/** Placas que se están diseñando al abrir su proyecto: lo que escriben no es un cambio del usuario. */
let abriendoPlaca = 0;

const nombreDeRuta = (ruta: string) => ruta.split(/[\\/]/).pop() ?? ruta;

function contenido(): string {
  const b = useBeamStore.getState(), c = useColumnStore.getState(), m = useMuroStore.getState(), dib = useSeccionColumnaStore.getState(), dibujada = esDelModelo(dib.activa) ? null : dib.activa;
  return JSON.stringify({
    tipo: TIPO, version: VERSION, guardado: new Date().toISOString(),
    edificio: b.edificioOriginal,
    // En escaleras solo está abierto su detallador: se guardan las vistas que había antes de entrar
    vigas: { ...elegir(b, CLAVES_VIGAS), ...(b.modoDiseno === "escaleras" && !b.vistas.length ? { vistas: b.vistasGuardadas } : {}) },
    columnas: elegir(c, CLAVES_COLUMNAS), calculoColumnas: CALCULO_COLUMNAS,
    muros: elegir(m, CLAVES_MUROS),
    seccionesColumna: { activa: dibujada, datos: sinModelo(dib.datos) },
    cimentacion: (({ zapatas, vigas, seccionesZapata, seccionesViga, config, edificioCim }) => ({ zapatas, vigas, seccionesZapata, seccionesViga, config, edificioCim }))(useCimentacionStore.getState()),
    losas: (({ niveles, secciones, config, tipicos }) => ({ niveles, secciones, config, tipicos }))(useLosaStore.getState()),
    albanileria: (({ config, ajustes, areas, linderos, clases }) => ({ config, ajustes, areas, linderos, clases }))(useAlbanileriaStore.getState()),
    escaleras: (({ escaleras, config, plano }) => ({ escaleras, config, plano }))(useEscaleraStore.getState()),
    abierto: { viga: b.detalladoAbierto ? b.vigaActiva : null, columna: b.columnaAbierta ? c.columnaActiva : null, seccionColumna: b.columnaAbierta ? dibujada : null, muro: m.muroActivo, muroAlb: useAlbanileriaStore.getState().muroActivo, pestana: b.pestanaIzq },
    ventanas: escritorio.guardar(),
  });
}

/** Guarda sobre el archivo abierto; sin archivo o con `comoNuevo` pide dónde. */
export async function guardarProyecto(comoNuevo = false): Promise<void> {
  const b = useBeamStore.getState();
  if (!b.edificioOriginal) { b.setMensaje("No hay un modelo para guardar."); return; }
  try {
    const previa = comoNuevo ? null : b.proyecto.ruta;
    const nombre = `${b.proyecto.nombre ?? b.edificioOriginal.nombre}`.replace(/\.sdproj$/i, "");
    const ruta = previa ? await backend.escribirArchivo(previa, contenido()) : await backend.guardarArchivo(`${nombre}.sdproj`, contenido(), FILTRO);
    if (!ruta) return;
    useBeamStore.setState({ proyecto: { ruta: window.structuralBeam ? ruta : null, nombre: nombreDeRuta(ruta), cambios: false }, mensaje: `Proyecto guardado: ${nombreDeRuta(ruta)}` });
  } catch (e) {
    b.setMensaje(`No se pudo guardar el proyecto: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Deja la app como se guardó. El archivo se valida antes de tocar nada: si no sirve, todo sigue igual. */
export async function restaurarProyecto(texto: string, ruta: string): Promise<void> {
  let d: {
    tipo?: string; version?: number; edificio?: ReturnType<typeof useBeamStore.getState>["edificioOriginal"];
    vigas?: Record<string, unknown>; columnas?: Record<string, unknown>; calculoColumnas?: number; muros?: Record<string, unknown>;
    seccionesColumna?: Partial<Pick<ReturnType<typeof useSeccionColumnaStore.getState>, "activa" | "datos">>;
    cimentacion?: Partial<ModeloCimentacion>;
    losas?: Parameters<ReturnType<typeof useLosaStore.getState>["cargar"]>[0];
    albanileria?: Parameters<ReturnType<typeof useAlbanileriaStore.getState>["cargar"]>[0];
    escaleras?: Parameters<ReturnType<typeof useEscaleraStore.getState>["cargar"]>[0];
    abierto?: { viga: string | null; columna: string | null; seccionColumna?: string | null; muro?: string | null; muroAlb?: string | null; pestana: string }; ventanas?: unknown;
  };
  try { d = JSON.parse(texto) as typeof d; } catch { throw new Error("el archivo no es un proyecto válido"); }
  if (d.tipo !== TIPO || !d.edificio || !d.vigas || !d.columnas) throw new Error("el archivo no es un proyecto de STRUCTURAL DESIGN");
  if ((d.version ?? 0) > VERSION) throw new Error("el proyecto se guardó con una versión más nueva de la app");
  await backend.restaurarModelo(d.edificio);
  restaurando = true;
  try {
    const col = useColumnStore.getState();
    col.reiniciar();
    useColumnStore.setState({ ...d.columnas, disenos: {}, columnaActiva: null } as Partial<typeof col>);
    // Guardado antes de la opción de magnificar momentos: sus D/C eran con δ y ya no corresponden (se rediseña al abrir)
    if ((d.columnas.config as { magnificar_momentos?: boolean } | undefined)?.magnificar_momentos === undefined) useColumnStore.setState({ resumen: {}, armado3d: {} });
    if ((d.calculoColumnas ?? 1) < 2) {
      const giradas = d.edificio.columnas.filter((c) => { const a = ((c.angulo ?? 0) * Math.PI) / 180; return Math.abs(Math.cos(a)) < Math.abs(Math.sin(a)); }).map((c) => c.id);
      if (giradas.length) useColumnStore.setState((s) => { const resumen = { ...s.resumen }, armado3d = { ...s.armado3d }; giradas.forEach((k) => { delete resumen[k]; delete armado3d[k]; }); return { resumen, armado3d }; });
    }
    useColumnStore.setState((s) => ({ config: configColumnasVigente({ ...s.config, magnificar_momentos: !!s.config.magnificar_momentos }) }));
    useSeccionColumnaStore.getState().reiniciar();
    const dibujadas = Object.fromEntries(Object.entries(d.seccionesColumna?.datos ?? {}).map(([k, q]) => [k, { ...q, seccion: fijosAlDia(q.seccion) }]));
    useSeccionColumnaStore.setState({ datos: dibujadas, pendiente: Object.fromEntries(Object.keys(dibujadas).map((k) => [k, true])) });
    useMuroStore.getState().reiniciar();
    if (d.muros) useMuroStore.setState({ ...d.muros } as Partial<ReturnType<typeof useMuroStore.getState>>);
    const excluidas = (d.vigas.seccionesExcluidas as string[] | undefined) ?? [];
    const { filtroElementos, transparencia3D, armado3D, ...vigas } = d.vigas as Record<string, unknown> & {
      filtroElementos?: FiltroElementos; transparencia3D?: boolean; armado3D?: { vigas: boolean; columnas: boolean };
    };
    const viejo: Partial<Visibilidad> = {
      ...filtroElementos, ...(transparencia3D !== undefined ? { trsp: transparencia3D } : {}),
      ...(armado3D ? { armadoVigas: armado3D.vigas, armadoColumnas: armado3D.columnas } : {}),
    };
    if (Array.isArray(vigas.vistas)) {
      vigas.vistas = (vigas.vistas as Vista[]).map((v) => ({ ...v, visible: { ...VISIBLE_INICIAL, ...viejo, ...v.visible } }));
    }
    // Un proyecto guardado en un modo en desarrollo apagado se abre en vigas
    const sistemas = (vigas.config ?? useBeamStore.getState().config) as Parameters<typeof modoDelSistema>[1];
    useColumnStore.setState((s) => ({ config: { ...s.config, ...sistemasColumna(sistemas) } }));
    if (typeof vigas.modoDiseno === "string" && (!modoDisponible(vigas.modoDiseno as ModoDiseno) || !modoDelSistema(vigas.modoDiseno as ModoDiseno, sistemas))) vigas.modoDiseno = "vigas";
    // Sin «E.060 (2026)»: un proyecto guardado con él se abre con la E.060 (2009)
    const cfg = vigas.config as { armado?: { norma_e060?: string } } | undefined;
    if (!FUNCIONES.proyectoE060 && cfg?.armado?.norma_e060 === "2019") cfg.armado.norma_e060 = "2009";
    const enEscaleras = vigas.modoDiseno === "escaleras";      // se entra al final, con las vistas ya puestas
    // El panel de placa o de albañilería que estaba abierto (el de la viga y el de la columna los abre su diseño, al final)
    const paneles = (d.ventanas as { panels?: Record<string, unknown> } | undefined)?.panels ?? {};
    const muroAbierto = vigas.modoDiseno === "placas" && !!d.abierto?.muro && "muro" in paneles;
    const placa = muroAbierto ? d.edificio.placas.find((p) => `${p.nivel}|${p.label}` === d.abierto?.muro) : undefined;
    const muroAlb = d.abierto?.muroAlb, albanileriaAbierta = vigas.modoDiseno === "albanileria" && !!muroAlb && "albanileria" in paneles;
    const alFrente = (muroAbierto && d.abierto?.pestana === "muro") || (albanileriaAbierta && d.abierto?.pestana === "albanileria");
    if (enEscaleras) vigas.modoDiseno = "vigas";
    useBeamStore.setState({
      // Lo que el archivo no traiga no se hereda del proyecto anterior
      casosDeflexion: {}, armadoFijo: {}, montajeApagado: {}, ediciones: {}, edicionesEstribos: {}, ignoradas: {}, offsetsApoyos: {}, resumen: {}, gruposEjes: {},
      ...vigas,
      lapizPrevio: {}, lapizFuturo: {}, erroresVigas: {}, error: null,
      edificioOriginal: d.edificio, edificio: filtrarEdificioPorSecciones(d.edificio, new Set(excluidas)),
      gruposPisos: gruposPisosVigentes(d.edificio, (vigas.gruposPisos as Record<string, string> | undefined) ?? {}),
      disenos: {}, historial: {}, vigaActiva: null, vigaHover: null, detalladoAbierto: false, columnaAbierta: false, muroAbierto, zapataAbierta: false,
      franjaAbierta: false, albanileriaAbierta, escaleraAbierta: false, pestanaIzq: alFrente ? d.abierto?.pestana : "planta",
      elementoActivo: placa ? clavePierDe(d.edificio.placas, placa.id) : null, columnaMovil: null, modal: null,
      proyecto: { ruta: window.structuralBeam ? ruta : null, nombre: nombreDeRuta(ruta), cambios: false },
      mensaje: `Proyecto abierto: ${nombreDeRuta(ruta)}`,
    } as Partial<ReturnType<typeof useBeamStore.getState>>);
    if (d.ventanas && !enEscaleras) escritorio.restaurar(d.ventanas);
    useCimentacionStore.getState().cargar(d.cimentacion);
    useLosaStore.getState().cargar(d.losas);
    useAlbanileriaStore.getState().cargar(d.albanileria);
    if (muroAlb) useAlbanileriaStore.getState().setMuroActivo(muroAlb);
    useEscaleraStore.getState().cargar(d.escaleras);
    if (enEscaleras) useBeamStore.getState().aplicarModoDiseno("escaleras");
  } finally {
    restaurando = false;
  }
  const sigue = () => useBeamStore.getState().edificioOriginal === d.edificio;      // false: mientras tanto se abrió otro
  if (d.abierto?.viga) await useBeamStore.getState().seleccionarViga(d.abierto.viga);
  if (sigue() && d.abierto?.columna) await useBeamStore.getState().abrirColumna(d.abierto.columna);
  // La sección dibujada que se estaba viendo en el panel de la columna
  const dibujada = d.abierto?.seccionColumna;
  if (sigue() && dibujada && d.seccionesColumna?.datos?.[dibujada]) {
    useBeamStore.setState({ columnaAbierta: true, pestanaIzq: "columna", elementoActivo: null });
    await useSeccionColumnaStore.getState().abrir(dibujada);
  }
  if (!sigue()) return;
  const b = useBeamStore.getState();
  if (!b.vistas.length && !b.detalladoAbierto && !b.columnaAbierta && !b.muroAbierto && !b.albanileriaAbierta && !b.escaleraAbierta) b.nuevaVista("planta");
  useBeamStore.setState((s) => ({ proyecto: { ...s.proyecto, cambios: false } }));
  if (!d.abierto?.muro) return;
  abriendoPlaca += 1;
  try { await useMuroStore.getState().seleccionar(d.abierto.muro); } finally { abriendoPlaca -= 1; }
}

/** Antes de reemplazar el proyecto (abrir otro, importar, cargar el ejemplo): si hay cambios sin guardar, se confirma. */
export const confirmarDescartar = (accion: string): boolean =>
  !useBeamStore.getState().proyecto.cambios || window.confirm(`Hay cambios sin guardar en este proyecto. ¿${accion} y perderlos?`);

export async function abrirProyecto(): Promise<void> {
  if (!confirmarDescartar("Abrir otro")) return;
  try {
    const a = await backend.abrirArchivo(FILTRO);
    if (a) await restaurarProyecto(a.contenido, a.ruta);
  } catch (e) {
    useBeamStore.getState().setMensaje(`No se pudo abrir el proyecto: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// Cualquier cambio de lo que se guarda deja el proyecto «sin guardar»
const marcar = () => { if (!restaurando && !useBeamStore.getState().proyecto.cambios) useBeamStore.setState((s) => ({ proyecto: { ...s.proyecto, cambios: true } })); };
useBeamStore.subscribe((s, p) => {
  if (s.ediciones !== p.ediciones || s.edicionesEstribos !== p.edicionesEstribos || s.montajeApagado !== p.montajeApagado || s.armadoFijo !== p.armadoFijo || s.ignoradas !== p.ignoradas || s.casosDeflexion !== p.casosDeflexion || s.offsetsApoyos !== p.offsetsApoyos
    || s.config !== p.config || s.gruposPisos !== p.gruposPisos || s.gruposEjes !== p.gruposEjes || s.seccionesExcluidas !== p.seccionesExcluidas) marcar();
});
useColumnStore.subscribe((s, p) => { if (s.ediciones !== p.ediciones || s.ignoradas !== p.ignoradas || s.config !== p.config) marcar(); });
// La entrada de una columna del modelo sale de su diseño: lo editado en ella está en las ediciones de columnas
useSeccionColumnaStore.subscribe((s, p) => {
  if (s.datos !== p.datos && [...new Set([...Object.keys(s.datos), ...Object.keys(p.datos)])].some((k) => !esDelModelo(k) && s.datos[k] !== p.datos[k])) marcar();
});
useMuroStore.subscribe((s, p) => { if (!abriendoPlaca && (s.secciones !== p.secciones || s.cargas !== p.cargas || s.opciones !== p.opciones || s.materiales !== p.materiales)) marcar(); });
useCimentacionStore.subscribe((s, p) => { if (s.zapatas !== p.zapatas || s.vigas !== p.vigas || s.seccionesZapata !== p.seccionesZapata || s.seccionesViga !== p.seccionesViga || s.config !== p.config) marcar(); });
useLosaStore.subscribe((s, p) => { if (s.niveles !== p.niveles || s.secciones !== p.secciones || s.config !== p.config || s.tipicos !== p.tipicos) marcar(); });
useAlbanileriaStore.subscribe((s, p) => { if (s.config !== p.config || s.ajustes !== p.ajustes || s.areas !== p.areas || s.linderos !== p.linderos || s.clases !== p.clases) marcar(); });
useEscaleraStore.subscribe((s, p) => { if (s.escaleras !== p.escaleras || s.config !== p.config || s.plano !== p.plano) marcar(); });
useBeamStore.subscribe((s, p) => { if (!restaurando && s.edificioOriginal !== p.edificioOriginal) { useCimentacionStore.getState().reiniciar(); useLosaStore.getState().reiniciar(); useAlbanileriaStore.getState().reiniciar(); useMuroStore.getState().reiniciar(); useSeccionColumnaStore.getState().reiniciar(); } });
