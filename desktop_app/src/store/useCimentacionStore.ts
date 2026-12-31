// Modelo de la cimentación: zapatas y vigas de cimentación dibujadas en la planta de la base, sus secciones (zapata:
// espesor; viga: b × h), la configuración del suelo y el último resultado del motor (Proponer / Verificar /
// Optimizar). Se modelan desde su cara superior, en la base del edificio, hacia abajo. Todo es serializable a JSON y se
// guarda con el proyecto (el resultado no: se vuelve a verificar).
//
// Unidades: m.

import { create } from "zustand";
import { backend } from "../api/backend";
import { setVistaAutocadFiel } from "../lib/estiloAutocad";
import {
  CONFIG_CIMENTACION_DEFECTO, type ConfiguracionCimentacion, type ModeloCimentacionMotor, type ResultadoCimentacion,
  type SeccionVigaCim, type SeccionZapata,
} from "../types/cimentacionDTO";
import { conFiel, otraEnModelo, seguirVentanas, ventanaActiva } from "./vistaPanel";
import { columnasBase, columnetasSinZapata, diametroMayor } from "../lib/cimentacion";
import { H_MAX_VIGA_CHATA } from "../lib/sistemaViga";
import { useBeamStore } from "./useBeamStore";
import { useColumnStore } from "./useColumnStore";
import { resultadoVigente as albanileriaVigente, useAlbanileriaStore } from "./useAlbanileriaStore";

// Constantes de zapatas: viven con los tipos (lib/ no depende de los stores, que traen el de vigas y la interfaz)
export { ESPESOR_ZAPATA, LADO_ZAPATA, NOMBRE_TIPO_ZAPATA, type TipoZapata } from "../types/cimentacionDTO";
import type { TipoZapata } from "../types/cimentacionDTO";
import type { Edificio } from "../types/beamDTO";

/** Columnas, placas y signo del sismo del modelo de la cimentación, para el mensaje. */
const resumenModeloCim = (ed: Edificio): string => {
  const placas = new Set(ed.placas.map((p) => p.label)).size, signo = Object.keys(ed.info?.sismo_con_signo ?? {}).length;
  return `${ed.columnas.length} columnas · ${placas} placas` + (signo ? " · sismo con el signo del modo dominante" : " · ⚠ sismo sin signo");
};
export const SECCION_ZAPATA_DEFECTO: SeccionZapata = { nombre: "Z-60", h: 0.60 };
export const SECCION_VIGA_DEFECTO: SeccionVigaCim = { nombre: "VC-40x70", b: 0.40, h: 0.70 };

export const nombreSeccionZapata = (h: number) => `Z-${Math.round(h * 100)}`;
export const nombreSeccionViga = (b: number, h: number) => `VC-${Math.round(b * 100)}x${Math.round(h * 100)}`;

/** Zapata rectangular, alineada con X e Y. ``espesor`` es el de su sección (se mantiene sincronizado). */
export interface Zapata {
  id: string;
  tipo: TipoZapata;
  x0: number; y0: number; x1: number; y1: number;
  seccion: string;
  espesor: number;
  /** Columnas que apoya (id). */
  columnas: string[];
  /** Placas que apoya (etiqueta del pier), según el motor. */
  placas?: string[];
  /** El tipo lo eligió el usuario: ya no se reclasifica al mover o estirar la zapata. */
  tipoManual?: boolean;
}

/** Extremo de una viga de cimentación: el nudo de ETABS de una columna (``id``: la columna) o un nudo de una placa (``id``: la
 *  etiqueta del pier; ``nudo``: el punto de su eje, p. ej. un extremo del muro), como en SAFE. */
export interface ExtremoVigaCim { id: string; nudo?: [number, number] }

/** Viga de cimentación entre dos extremos (``colA``/``nudoA`` y ``colB``/``nudoB``), con su resorte lineal; ``b`` y ``h``
 *  son los de su sección. Los proyectos anteriores solo tienen columnas (sin nudo). */
export interface VigaCimentacion {
  id: string;
  colA: string;
  colB: string;
  nudoA?: [number, number];
  nudoB?: [number, number];
  seccion: string;
  b: number;
  h: number;
  resorte: boolean;
}

/** «lindero»: clic junto a un muro de albañilería, del lado del lindero, para llevar su cimiento corrido al lindero
 *  (todo su eje; otro clic del mismo lado lo vuelve a centrar). */
export type HerramientaCim = "seleccionar" | "zapata_punto" | "zapata_rect" | "viga" | "lindero";

/** Resultado que se dibuja en la planta (como «Mostrar» de ETABS). */
export type MostrarCim = "modelo" | "presion" | "asentamiento" | "m11" | "m22" | "punzonamiento" | "corte" | "dc" | "armado" | "plano" | "portico";

export const NOMBRE_MOSTRAR: Record<MostrarCim, string> = {
  modelo: "Modelo", presion: "Presión de contacto", asentamiento: "Asentamiento", m11: "Momento M11 (X)", m22: "Momento M22 (Y)",
  punzonamiento: "D/C punzonamiento", corte: "D/C corte", dc: "D/C máximo", armado: "Armado", plano: "Plano (AutoCAD)", portico: "Pórtico (AutoCAD)",
};

/** Lo que muestra una ventana de la planta de la base (store/vistaPanel.ts). */
export interface VistaCim {
  mostrar: MostrarCim;
  comboPresion: string;          // "Envolvente" o una combinación de servicio
  /** Eje del pórtico de «Mostrar: Pórtico». */
  ejePortico: string | null;
  fiel: boolean | null;
}
const VISTA_CIM: VistaCim = { mostrar: "modelo", comboPresion: "Envolvente", ejePortico: null, fiel: null };
export const vistaCim = (s: Pick<Estado, "vistas">, id: string | null): VistaCim => (id && s.vistas[id]) || VISTA_CIM;

export interface ModeloCimentacion {
  zapatas: Zapata[];
  vigas: VigaCimentacion[];
  seccionesZapata: SeccionZapata[];
  seccionesViga: SeccionVigaCim[];
  config: ConfiguracionCimentacion;
  /** Modelo de ETABS solo para la cimentación (copia del principal con los muros discretizados): su base, nudos y
   *  reacciones reemplazan a los del principal en este modo. null: el principal. */
  edificioCim?: Edificio | null;
}

export type AccionMotor = "proponer" | "verificar" | "optimizar";

/** Vistas del panel «Zapata». */
export type ModoZapata = "presiones" | "corte" | "punzonamiento" | "flexion" | "cad";

/** Lo que el motor necesita aparte del modelo: huellas físicas de las columnas de la base y la barra más gruesa de
 *  cada una (diseño de columnas), que fija el peralte por anclaje; sin diseño, el motor supone Ø3/4". */
export interface DatosMotor { huellas: Record<string, [number, number][]>; diametros_llegada?: Record<string, string>; sin_zapata?: string[] }

interface Estado extends ModeloCimentacion {
  herramienta: HerramientaCim;
  /** Zapata o viga seleccionada (id). */
  seleccion: string | null;
  seccionZapataActiva: string;
  seccionVigaActiva: string;
  resultado: ResultadoCimentacion | null;
  /** Huella del modelo con el que se obtuvo el resultado: si cambia, el resultado queda «Sin verificar». */
  firmaResultado: string | null;
  /** Lo que muestra cada ventana de planta (por id); sin ventana: la activa. */
  vistas: Record<string, VistaCim>;
  setMostrar: (m: MostrarCim, vista?: string | null) => void;
  setComboPresion: (c: string, vista?: string | null) => void;
  setEjePortico: (e: string | null, vista?: string | null) => void;
  setFiel: (fiel: boolean, vista?: string | null) => void;
  calculando: AccionMotor | null;
  /** Zapata del panel «Zapata» y la vista que muestra. */
  zapataActiva: string | null;
  modoZapata: ModoZapata;
  setZapataActiva: (id: string | null) => void;
  setModoZapata: (m: ModoZapata) => void;
  setHerramienta: (h: HerramientaCim) => void;
  seleccionar: (id: string | null) => void;
  agregarZapata: (z: Omit<Zapata, "id" | "seccion" | "espesor">) => string;
  actualizarZapata: (id: string, cambios: Partial<Omit<Zapata, "id">>) => void;
  agregarViga: (a: ExtremoVigaCim, b: ExtremoVigaCim) => string | null;
  quitar: (id: string) => void;
  asignarSeccion: (id: string, seccion: string) => void;
  definirSecciones: (zapatas: SeccionZapata[], vigas: SeccionVigaCim[]) => void;
  setSeccionActiva: (tipo: "zapata" | "viga", nombre: string) => void;
  setConfig: (c: ConfiguracionCimentacion) => void;
  /** Proponer, Verificar u Optimizar con el modelo y los datos de los demás módulos (datosMotor). */
  ejecutar: (accion: AccionMotor) => Promise<string>;
  /** Cimentación al SAFE abierto: «completo» (modelo nuevo) o «cargas». */
  exportarSafe: (modo: "completo" | "cargas", datos: DatosMotor) => Promise<string>;
  cargar: (m: Partial<ModeloCimentacion> | null | undefined) => void;
  edificioCim: Edificio | null;
  /** Importa del ETABS abierto el modelo para la cimentación; vacía las zapatas y vigas dibujadas (otra base). */
  importarEtabs: () => Promise<string>;
  /** Divide los muros del modelo de ETABS en paños de `tam` (m) en una copia y la usa para la cimentación (vacía la dibujada). */
  discretizarMuros: (tam: number) => Promise<string>;
  /** Vuelve al modelo principal (también vacía la cimentación dibujada). */
  usarModeloPrincipal: () => Promise<string>;
  reiniciar: () => void;
}

const nuevoId = (prefijo: string, usados: { id: string }[]) => {
  let k = usados.length + 1;
  while (usados.some((q) => q.id === `${prefijo}${k}`)) k++;
  return `${prefijo}${k}`;
};

/** Rectángulo con x0 < x1 e y0 < y1, redondeado al milímetro. */
export const normalizar = <T extends { x0: number; y0: number; x1: number; y1: number }>(z: T): T => {
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return { ...z, x0: r(Math.min(z.x0, z.x1)), x1: r(Math.max(z.x0, z.x1)), y0: r(Math.min(z.y0, z.y1)), y1: r(Math.max(z.y0, z.y1)) };
};

/** Modelo en el formato del motor. */
export function modeloMotor(s: ModeloCimentacion): ModeloCimentacionMotor {
  return {
    zapatas: s.zapatas.map((z) => ({ id: z.id, tipo: z.tipo, x0: z.x0, y0: z.y0, x1: z.x1, y1: z.y1, seccion: z.seccion, columnas: z.columnas,
      placas: z.placas ?? [], tipo_manual: !!z.tipoManual })),
    vigas: s.vigas.map((v) => ({ id: v.id, colA: v.colA, colB: v.colB, seccion: v.seccion, resorte: v.resorte,
      ...(v.nudoA ? { nudoA: v.nudoA } : {}), ...(v.nudoB ? { nudoB: v.nudoB } : {}) })),
    secciones_zapata: s.seccionesZapata, secciones_viga: s.seccionesViga,
  };
}

/** Datos del motor que salen de los demás módulos y su huella (`json`); `conZapata`: columnetas que llevan zapata porque
 *  el cimiento corrido no las soporta (solo para el mensaje). */
export interface DatosMotorCim { datos: Required<DatosMotor>; conZapata: string[]; json: string }

let ultimoDatos: { clave: unknown[]; d: DatosMotorCim } | null = null;

/** Lo que el motor recibe aparte del modelo dibujado: huellas físicas de las columnas de la base (con sus movimientos en
 *  planta), la barra más gruesa de cada una (diseño de columnas: fija el peralte por anclaje) y las columnetas de
 *  albañilería sobre el cimiento corrido (sin zapata). Lo mismo da la llamada y la firma: si después se rediseña o mueve
 *  una columna, o cambian las columnetas, la cimentación deja de estar vigente. Se recalcula solo si cambia algo de lo
 *  que lo arma (la firma se consulta en cada dibujo). */
export function datosMotor(s: Pick<ModeloCimentacion, "edificioCim" | "config" | "zapatas">): DatosMotorCim {
  const b = useBeamStore.getState(), cs = useColumnStore.getState(), al = useAlbanileriaStore.getState();
  const clave = [b.edificio, b.offsetsApoyos, b.config, s.edificioCim ?? null, s.config, cs.resumen, cs.armado3d, al, s.zapatas.map((z) => z.espesor).join(",")];
  if (ultimoDatos && ultimoDatos.clave.every((v, i) => v === clave[i])) return ultimoDatos.d;
  // La base de la cimentación: el modelo importado para ella (sin los movimientos de la app) o el principal
  const ed = s.edificioCim ?? b.edificio, cols = ed ? columnasBase(ed, s.edificioCim ? {} : b.offsetsApoyos) : [];
  const huellas = Object.fromEntries(cols.map((q) => [q.c.id, q.huella])) as Record<string, [number, number][]>;
  const diametros_llegada = Object.fromEntries(cols.flatMap((q) => {
    const d = diametroMayor(cs.resumen[q.c.id]?.texto_acero);
    return d ? [[q.c.id, d]] : [];
  })) as Record<string, string>;
  // Columnetas de albañilería: sobre su cimiento corrido, salvo que este no las soporte (qadm)
  const col = b.edificio ? columnetasSinZapata(b.edificio, b.offsetsApoyos, b.config, H_MAX_VIGA_CHATA, albanileriaVigente(al), s.config.qadm)
    : { ids: [], conZapata: [] };
  const datos = { huellas, diametros_llegada, sin_zapata: col.ids };
  const d = { datos, conZapata: col.conZapata, json: JSON.stringify(datos) };
  ultimoDatos = { clave, d };
  return d;
}

/** Huella del modelo dibujado con los datos que acompañaron su cálculo. */
const firmaCon = (s: ModeloCimentacion, datos: DatosMotorCim): string => `${JSON.stringify([modeloMotor(s), s.config])}|${datos.json}`;

/** Huella de todo lo que cambia el análisis: geometría, secciones, configuración y lo que llega de los demás módulos
 *  (datosMotor). */
export const firmaModelo = (s: ModeloCimentacion): string => firmaCon(s, datosMotor(s));

const conSeccionZapata = (z: Omit<Zapata, "espesor"> & { espesor?: number }, secs: SeccionZapata[]): Zapata => {
  const s = secs.find((q) => q.nombre === z.seccion) ?? secs[0];
  return { ...z, seccion: s.nombre, espesor: s.h };
};
const conSeccionViga = (v: Omit<VigaCimentacion, "b" | "h" | "nudoA" | "nudoB"> & { b?: number; h?: number; nudoA?: [number, number] | null; nudoB?: [number, number] | null },
  secs: SeccionVigaCim[]): VigaCimentacion => {
  const s = secs.find((q) => q.nombre === v.seccion) ?? secs[0];
  const { nudoA, nudoB, ...resto } = v;                     // el motor manda null sin nudo
  return { ...resto, ...(nudoA ? { nudoA } : {}), ...(nudoB ? { nudoB } : {}), seccion: s.nombre, b: s.b, h: s.h };
};

/** Mismo extremo: la misma columna, o el mismo nudo de la misma placa (al milímetro). */
const mismoExtremo = (p: ExtremoVigaCim, q: ExtremoVigaCim) => p.id === q.id && (!p.nudo && !q.nudo
  || !!p.nudo && !!q.nudo && Math.abs(p.nudo[0] - q.nudo[0]) < 1e-3 && Math.abs(p.nudo[1] - q.nudo[1]) < 1e-3);

const VACIO = {
  zapatas: [] as Zapata[], vigas: [] as VigaCimentacion[], seccionesZapata: [SECCION_ZAPATA_DEFECTO], seccionesViga: [SECCION_VIGA_DEFECTO],
  config: CONFIG_CIMENTACION_DEFECTO, seleccion: null, herramienta: "seleccionar" as HerramientaCim, resultado: null, firmaResultado: null,
  seccionZapataActiva: SECCION_ZAPATA_DEFECTO.nombre, seccionVigaActiva: SECCION_VIGA_DEFECTO.nombre,
  edificioCim: null as Edificio | null,
};

/** Cambia lo que muestra una ventana (la activa si no se da). */
const enVista = (s: Estado, vista: string | null | undefined, cambios: Partial<VistaCim>): Pick<Estado, "vistas"> => {
  const id = vista ?? ventanaActiva();
  return { vistas: { ...s.vistas, [id]: { ...vistaCim(s, id), ...cambios } } };
};
/** La ventana pasa a mostrar `mostrar`. Solo «Modelo» se edita: si ninguna otra planta sigue en él, se sueltan la
 *  herramienta y la selección. */
const mostrarEn = (s: Estado, vista: string, mostrar: MostrarCim): Partial<Estado> => ({
  ...enVista(s, vista, { mostrar }),
  ...(mostrar === "modelo" || otraEnModelo(s.vistas, vista) ? {} : { herramienta: "seleccionar" as HerramientaCim, seleccion: null }),
});

export const useCimentacionStore = create<Estado>((set, get) => ({
  ...VACIO,
  vistas: {},
  setMostrar: (mostrar, vista) => set((s) => mostrarEn(s, vista ?? ventanaActiva(), mostrar)),
  setComboPresion: (comboPresion, vista) => set((s) => enVista(s, vista, { comboPresion })),
  setEjePortico: (ejePortico, vista) => set((s) => enVista(s, vista, { ejePortico })),
  setFiel: (fiel, vista) => {
    set((s) => ({ vistas: conFiel(s.vistas, VISTA_CIM, vista ?? ventanaActiva(), fiel) }));
    setVistaAutocadFiel(fiel);
  },
  calculando: null,
  zapataActiva: null,
  modoZapata: "cad",
  setZapataActiva: (zapataActiva) => set({ zapataActiva }),
  setModoZapata: (modoZapata) => set({ modoZapata }),
  setHerramienta: (herramienta) => set({ herramienta, seleccion: herramienta === "seleccionar" ? get().seleccion : null }),
  seleccionar: (seleccion) => set({ seleccion }),
  agregarZapata: (z) => {
    const id = nuevoId("Z", get().zapatas);
    set((s) => ({ zapatas: [...s.zapatas, normalizar(conSeccionZapata({ ...z, id, seccion: s.seccionZapataActiva }, s.seccionesZapata))], seleccion: id }));
    return id;
  },
  actualizarZapata: (id, cambios) => set((s) => ({ zapatas: s.zapatas.map((z) => (z.id === id ? normalizar(conSeccionZapata({ ...z, ...cambios }, s.seccionesZapata)) : z)) })),
  agregarViga: (a, b) => {
    if (a.id === b.id) return null;                       // la columna o la placa es una sola región rígida
    const ya = get().vigas.find((v) => {
      const p = { id: v.colA, nudo: v.nudoA }, q = { id: v.colB, nudo: v.nudoB };
      return (mismoExtremo(p, a) && mismoExtremo(q, b)) || (mismoExtremo(p, b) && mismoExtremo(q, a));
    });
    if (ya) return ya.id;
    const id = nuevoId("VC", get().vigas);
    const mm = (p?: [number, number]): [number, number] | undefined => p && [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000];
    // Toda viga de cimentación nace con su resorte lineal (ks·b) en los tramos fuera de las zapatas
    set((s) => ({ vigas: [...s.vigas, conSeccionViga({ id, colA: a.id, colB: b.id, nudoA: mm(a.nudo), nudoB: mm(b.nudo), seccion: s.seccionVigaActiva, resorte: true }, s.seccionesViga)], seleccion: id }));
    return id;
  },
  quitar: (id) => set((s) => ({ zapatas: s.zapatas.filter((z) => z.id !== id), vigas: s.vigas.filter((v) => v.id !== id), seleccion: s.seleccion === id ? null : s.seleccion })),
  asignarSeccion: (id, seccion) => set((s) => ({
    zapatas: s.zapatas.map((z) => (z.id === id ? conSeccionZapata({ ...z, seccion }, s.seccionesZapata) : z)),
    vigas: s.vigas.map((v) => (v.id === id ? conSeccionViga({ ...v, seccion }, s.seccionesViga) : v)),
  })),
  definirSecciones: (sz, sv) => set((s) => {
    const z = sz.length ? sz : [SECCION_ZAPATA_DEFECTO], v = sv.length ? sv : [SECCION_VIGA_DEFECTO];
    return {
      seccionesZapata: z, seccionesViga: v,
      zapatas: s.zapatas.map((q) => conSeccionZapata(q, z)), vigas: s.vigas.map((q) => conSeccionViga(q, v)),
      seccionZapataActiva: z.some((q) => q.nombre === s.seccionZapataActiva) ? s.seccionZapataActiva : z[0].nombre,
      seccionVigaActiva: v.some((q) => q.nombre === s.seccionVigaActiva) ? s.seccionVigaActiva : v[0].nombre,
    };
  }),
  setSeccionActiva: (tipo, nombre) => set(tipo === "zapata" ? { seccionZapataActiva: nombre } : { seccionVigaActiva: nombre }),
  setConfig: (config) => set({ config }),
  ejecutar: async (accion) => {
    // Lo que se envía y su firma se toman antes de llamar al motor: lo que se edite mientras calcula deja el resultado
    // sin verificar
    const s = get(), d = datosMotor(s);
    set({ calculando: accion });
    // La ventana desde la que se corrió el motor pasa al D/C
    const alDc = (): Partial<Estado> => { const q = get(), activa = ventanaActiva(); return vistaCim(q, activa).mostrar === "modelo" ? mostrarEn(q, activa, "dc") : {}; };
    const nota = [d.datos.sin_zapata.length ? `${d.datos.sin_zapata.length} columnetas sobre el cimiento corrido` : "",
      d.conZapata.length ? `${d.conZapata.length} con zapata (el cimiento no alcanza la qadm)` : ""].filter(Boolean).join("; ");
    const conNota = (msj: string) => (nota ? `${msj} · ${nota}` : msj);
    try {
      const params = { modelo: modeloMotor(s), config: s.config, ...d.datos };
      if (accion === "verificar") {
        const firmaResultado = firmaCon(s, d);
        const resultado = await backend.cimentacionVerificar(params);
        set({ resultado, firmaResultado, ...alDc() });
        return conNota(resumen(resultado));
      }
      // Proponer u Optimizar: el modelo que devuelve el motor, con la configuración y los datos que se enviaron
      const r = accion === "proponer" ? await backend.cimentacionProponer(params) : await backend.cimentacionOptimizar(params);
      aplicarModeloMotor(r.modelo);
      set({ resultado: r.resultado, firmaResultado: firmaCon({ ...get(), config: s.config }, d), ...alDc() });
      return conNota(resumen(r.resultado));
    } finally {
      set({ calculando: null });
    }
  },
  exportarSafe: async (modo, datos) => {
    const s = get();
    const r = await backend.cimentacionExportarSafe({ modelo: modeloMotor(s), config: s.config, huellas: datos.huellas, modo });
    return r.avisos?.length ? `${r.mensaje} ${r.avisos.slice(0, 3).join(" · ")}` : r.mensaje;
  },
  importarEtabs: async () => {
    const ed = await backend.cimentacionImportarEtabs();
    set({ edificioCim: ed, zapatas: [], vigas: [], resultado: null, firmaResultado: null, seleccion: null });
    return `Modelo para la cimentación: ${ed.nombre} · ${resumenModeloCim(ed)}. La cimentación dibujada se vació.`;
  },
  discretizarMuros: async (tam) => {
    const { edificio: ed, resumen: r } = await backend.cimentacionDiscretizarMuros(tam);
    set({ edificioCim: ed, zapatas: [], vigas: [], resultado: null, firmaResultado: null, seleccion: null });
    return `Muros discretizados en ${tam.toFixed(2)} m: ${r.muros} muros en ${r.panos} paños (${Math.round(r.tiempos.total ?? 0)} s) · ` +
      `${resumenModeloCim(ed)}. Modelo: ${r.ruta}. La cimentación dibujada se vació.`;
  },
  usarModeloPrincipal: async () => {
    await backend.restaurarModeloCimentacion(null);
    set({ edificioCim: null, zapatas: [], vigas: [], resultado: null, firmaResultado: null, seleccion: null });
    return "La cimentación vuelve a usar el modelo principal. La cimentación dibujada se vació.";
  },
  cargar: (m) => {
    const sz = m?.seccionesZapata?.length ? m.seccionesZapata : [SECCION_ZAPATA_DEFECTO];
    const sv = m?.seccionesViga?.length ? m.seccionesViga : [SECCION_VIGA_DEFECTO];
    // Proyectos anteriores: zapatas con espesor y vigas con b × h, sin sección
    (m?.zapatas ?? []).forEach((z) => { if (!z.seccion && !sz.some((q) => Math.abs(q.h - z.espesor) < 1e-6)) sz.push({ nombre: nombreSeccionZapata(z.espesor), h: z.espesor }); });
    (m?.vigas ?? []).forEach((v) => { if (!v.seccion && !sv.some((q) => Math.abs(q.b - v.b) < 1e-6 && Math.abs(q.h - v.h) < 1e-6)) sv.push({ nombre: nombreSeccionViga(v.b, v.h), b: v.b, h: v.h }); });
    const secZ = (z: Zapata) => z.seccion || sz.find((q) => Math.abs(q.h - z.espesor) < 1e-6)!.nombre;
    const secV = (v: VigaCimentacion) => v.seccion || sv.find((q) => Math.abs(q.b - v.b) < 1e-6 && Math.abs(q.h - v.h) < 1e-6)!.nombre;
    set({
      ...VACIO, seccionesZapata: sz, seccionesViga: sv, config: { ...CONFIG_CIMENTACION_DEFECTO, ...(m?.config ?? {}) },
      zapatas: (m?.zapatas ?? []).map((z) => normalizar(conSeccionZapata({ ...z, seccion: secZ(z) }, sz))),
      vigas: (m?.vigas ?? []).map((v) => conSeccionViga({ ...v, seccion: secV(v), resorte: v.resorte ?? true }, sv)),
      seccionZapataActiva: sz[0].nombre, seccionVigaActiva: sv[0].nombre, edificioCim: m?.edificioCim ?? null,
    });
    void backend.restaurarModeloCimentacion(m?.edificioCim ?? null).catch(() => undefined);
  },
  reiniciar: () => set({ ...VACIO }),
}));
seguirVentanas(useCimentacionStore);

/** Reemplaza zapatas y secciones por las que devolvió el motor (Proponer u Optimizar). */
function aplicarModeloMotor(m: ModeloCimentacionMotor): void {
  const st = useCimentacionStore.getState();
  const sz = m.secciones_zapata.length ? m.secciones_zapata : st.seccionesZapata;
  const sv = m.secciones_viga.length ? m.secciones_viga : st.seccionesViga;
  useCimentacionStore.setState({
    seccionesZapata: sz, seccionesViga: sv,
    zapatas: m.zapatas.map((z) => normalizar(conSeccionZapata({ ...z, tipo: z.tipo as TipoZapata, tipoManual: z.tipo_manual }, sz))),
    vigas: m.vigas.map((v) => conSeccionViga(v, sv)),
    seccionZapataActiva: sz.some((q) => q.nombre === st.seccionZapataActiva) ? st.seccionZapataActiva : sz[0].nombre,
  });
}

function resumen(r: ResultadoCimentacion): string {
  const zs = Object.values(r.zapatas), vs = Object.values(r.vigas);
  const malas = zs.filter((z) => z.estado !== "ok").length + vs.filter((v) => v.estado !== "ok").length;
  return `${zs.length} zapata${zs.length === 1 ? "" : "s"}${vs.length ? ` y ${vs.length} viga${vs.length === 1 ? "" : "s"}` : ""}: ${malas ? `${malas} no cumplen` : "todas cumplen"} (${r.tiempo_s.toFixed(1)} s)` +
    (r.avisos.length ? ` · ${r.avisos.join(" · ")}` : "");
}

/** El resultado corresponde al modelo actual. */
export const resultadoVigente = (s: Pick<Estado, "resultado" | "firmaResultado"> & ModeloCimentacion): boolean =>
  !!s.resultado && s.firmaResultado === firmaModelo(s);

/** Zapata bajo un punto en planta (con 5 cm de holgura), o null. */
export function zapataEn(zapatas: Zapata[], x: number, y: number): Zapata | null {
  const t = 0.05;
  return zapatas.find((z) => x >= z.x0 - t && x <= z.x1 + t && y >= z.y0 - t && y <= z.y1 + t) ?? null;
}

/** Nombre de una columna o placa de la cimentación (su etiqueta de ETABS), no su id del modelo. */
export const etiquetaElemento = (id: string): string => {
  const ed = useCimentacionStore.getState().edificioCim ?? useBeamStore.getState().edificio;
  return ed?.columnas.find((c) => c.id === id)?.label || id.replace(/^[^-]*-/, "");
};
