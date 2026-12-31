// Losas por nivel: paños (sección, dirección de viguetas y cargas), tabiques, franjas dibujadas y detalles constructivos,
// las secciones y la configuración comunes a todos los niveles, y el último resultado del motor de cada nivel.
// El análisis por elementos finitos corre solo con «Diseñar»: si algo cambia, el resultado queda «Sin diseñar».
// Todo es serializable y se guarda con el proyecto (los resultados no: se vuelven a calcular).
//
// Unidades: m, tonf/m², tonf/m.

import { apilar } from "../lib/lienzoPlano";
import type { DatosLosas3D } from "../lib/losas3d";
import { mismaPlanta } from "../lib/pisosEtabs";
import { grupoTipico, hojaLosas } from "../lib/planoLosa";
import type { HojaPlano } from "../lib/planoCimentacion";
import type { Edificio, OffsetApoyo, Placa } from "../types/beamDTO";
import { create } from "zustand";
import { backend } from "../api/backend";
import { setVistaAutocadFiel } from "../lib/estiloAutocad";
import { AJUSTES_CAD_INICIALES } from "../lib/planoCad";
import {
  CONFIG_LOSAS_DEFECTO, SECCIONES_LOSA_DEFECTO, pesoSeccion, type PlanoCadAjustes, type PlanoCadDatos, type ArmadoFijo, type CargaLinealLosa, type CasoCarga, type ConfiguracionLosas,
  type DetalleLosa, type FranjaLosa, type ModeloLosasMotor, type PanoLosa, type ResultadoFranja, type ResultadoLosas, type SeccionLosa,
} from "../types/losaDTO";
import { useBeamStore } from "./useBeamStore";
import { conFiel, otraEnModelo, seguirVentanas, ventanaActiva } from "./vistaPanel";

export type HerramientaLosa = "seleccionar" | "franja" | "tabique" | "viga_chata" | "viga_borde" | "vigueta"
  | "cad_encajar" | "cad_consultar";

/** Resultado que se dibuja en la planta (como «Mostrar» de ETABS). */
export type MostrarLosa = "modelo" | "deformada" | "m11" | "m22" | "m12" | "v13" | "v23" | "momentos" | "cortantes" | "casos" | "dc" | "armado" | "plano" | "3d";

/** Lo que se puede ver u ocultar en la planta; cada vista trae lo suyo encendido. */
export type CapaLosa = "etiquetas" | "apoyos" | "franjas" | "cargas" | "analitico" | "cad";
export const NOMBRE_CAPA_LOSA: Record<CapaLosa, string> = { etiquetas: "Etiquetas de paños", apoyos: "Bordes simplemente apoyados", franjas: "Franjas", cargas: "Cargas", analitico: "Modelo analítico", cad: "Plano de referencia" };
const CON_FRANJAS: MostrarLosa[] = ["modelo", "momentos", "cortantes", "dc"];
export const capasLosa = ({ mostrar, ver }: VistaLosa): Record<CapaLosa, boolean> => ({
  etiquetas: mostrar === "modelo" || mostrar === "casos", apoyos: false, franjas: CON_FRANJAS.includes(mostrar), cargas: mostrar === "modelo" || mostrar === "deformada", analitico: false, cad: mostrar === "modelo",
  ...(ver[mostrar] ?? {}),
});

/** Lo que muestra una ventana de planta (store/vistaPanel.ts). */
export interface VistaLosa {
  mostrar: MostrarLosa;
  /** Capas cambiadas a mano, por vista. */
  ver: Partial<Record<MostrarLosa, Partial<Record<CapaLosa, boolean>>>>;
  fiel: boolean | null;
  /** «Casos de carga viva»: el que se mira (0: todos los paños cargados). */
  caso: number;
}
const VISTA_LOSA: VistaLosa = { mostrar: "modelo", ver: {}, fiel: null, caso: 0 };
export const vistaLosa = (s: Pick<Estado, "vistas">, id: string | null): VistaLosa => (id && s.vistas[id]) || VISTA_LOSA;

export const NOMBRE_MOSTRAR_LOSA: Record<MostrarLosa, string> = {
  modelo: "Modelo", deformada: "Deformada", m11: "Momento M11", m22: "Momento M22", m12: "Momento M12", v13: "Cortante V13", v23: "Cortante V23", momentos: "Franjas: momentos",
  cortantes: "Franjas: cortantes", casos: "Casos de carga viva", dc: "D/C máximo", armado: "Armado", plano: "Plano (AutoCAD)", "3d": "3D",
};

/** Vistas del panel «Franja». */
export type ModoFranja = "armado" | "tablas";

export interface ModeloNivelLosas {
  panos: PanoLosa[];
  /** Tabiques: las únicas cargas que se dibujan (sin cargas puntuales). */
  cargasLineales: CargaLinealLosa[];
  franjas: FranjaLosa[];
  detalles: DetalleLosa[];
  franjasAutomaticas: boolean;
  /** Armado fijado a mano, por franja. */
  armado: Record<string, ArmadoFijo>;
  /** Plano de AutoCAD calcado bajo la planta: archivo y cómo se muestra (sus líneas no se guardan: se releen). */
  cad?: PlanoCadAjustes | null;
}

const NIVEL_VACIO: ModeloNivelLosas = { panos: [], cargasLineales: [], franjas: [], detalles: [], franjasAutomaticas: true, armado: {} };

/** Lo seleccionado en la planta: «pano:L1», «carga:T2», «franja:F1», «detalle:D1». */
export type SeleccionLosa = string | null;

/** Opciones al importar, como las de Revit: unidades, posición (origen con origen o centro con centro, `centro` el del
 *  modelo), colores y si entran apagadas las capas apagadas en el archivo. */
export interface OpcionesImportarCad {
  unidades: PlanoCadAjustes["unidades"]; centrar: boolean; centro?: [number, number]; colores: PlanoCadAjustes["colores"]; soloEncendidas: boolean;
}

/** Pisos típicos de losas: los niveles del grupo y su piso maestro (`patron`), el que se diseña y va al plano por todos. */
export interface GrupoTipicoLosa { niveles: string[]; patron: string }

interface Estado {
  niveles: Record<string, ModeloNivelLosas>;
  tipicos: GrupoTipicoLosa[];
  setTipicos: (t: GrupoTipicoLosa[]) => void;
  secciones: SeccionLosa[];
  config: ConfiguracionLosas;
  resultados: Record<string, { r: ResultadoLosas; firma: string }>;
  herramienta: HerramientaLosa;
  seleccion: SeleccionLosa;
  /** Lo que muestra cada ventana de planta (por id); sin ventana: la activa. */
  vistas: Record<string, VistaLosa>;
  setMostrar: (m: MostrarLosa, vista?: string | null) => void;
  setVer: (capa: CapaLosa, v: boolean, vista?: string | null) => void;
  setFiel: (fiel: boolean, vista?: string | null) => void;
  setCaso: (caso: number, vista?: string | null) => void;
  calculando: string | null;
  /** Planos de AutoCAD leídos, por nivel (no se guardan con el proyecto). */
  planosCad: Record<string, PlanoCadDatos>;
  /** Lee el plano del archivo y lo calca en el nivel; sin `opciones`, vuelve a leer el que ya tiene. */
  importarCad: (nivel: string, ruta?: string, opciones?: OpcionesImportarCad) => Promise<string>;
  ajustarCad: (nivel: string, cambios: Partial<PlanoCadAjustes>) => void;
  quitarCad: (nivel: string) => void;
  /** Carga que lleva el próximo tabique que se dibuje (la calculadora de metrado la fija). */
  cargaNueva: { w: number; caso: CasoCarga };
  /** Franja del panel «Franja» (nivel e id) y la vista que muestra. */
  franjaActiva: { nivel: string; id: string } | null;
  modoFranja: ModoFranja;
  setFranjaActiva: (f: { nivel: string; id: string } | null) => void;
  setModoFranja: (m: ModoFranja) => void;
  setHerramienta: (h: HerramientaLosa) => void;
  seleccionar: (s: SeleccionLosa) => void;
  setCargaNueva: (c: Partial<Estado["cargaNueva"]>) => void;
  /** Paños del nivel desde el modelo (ETABS): solo la primera vez que se abre el nivel, o al pedirlo. */
  iniciar: (nivel: string, reemplazar?: boolean) => Promise<string[]>;
  actualizarPano: (nivel: string, ids: string[], cambios: Partial<Omit<PanoLosa, "id" | "poligono">>) => void;
  /** Borde simplemente apoyado ↔ continuo; `auto`: la regla de extremos lo libera (lib/bordesLosa.ts). */
  alternarLiberado: (nivel: string, id: string, borde: number, auto: boolean) => void;
  agregar: (nivel: string, tipo: "carga" | "franja" | "detalle", dato: Record<string, unknown>) => string;
  actualizar: (nivel: string, clave: string, cambios: Record<string, unknown>) => void;
  quitar: (nivel: string, clave: string) => void;
  setFranjasAutomaticas: (nivel: string, v: boolean) => void;
  definirSecciones: (s: SeccionLosa[]) => void;
  setConfig: (c: ConfiguracionLosas) => void;
  /** Fija el armado de una barra («sup:1», «supc», «inf», «bast:0») y vuelve a diseñar con eso; null lo libera. */
  fijarArmado: (nivel: string, franja: string, clave: string, texto: string | null) => Promise<string>;
  /** Fija el corte de una barra («sup:apoyo:orden» o «bast:tramo»): sus dos largos en m. */
  fijarLargo: (nivel: string, franja: string, clave: string, largos: [number | null, number | null]) => Promise<string>;
  /** Vuelve al armado propuesto por el programa en la franja. */
  liberarArmado: (nivel: string, franja: string) => Promise<string>;
  disenar: (nivel: string) => Promise<string>;
  cargar: (d: Partial<Pick<Estado, "niveles" | "secciones" | "config" | "tipicos">> | null | undefined) => void;
  reiniciar: () => void;
}

const LISTA = { carga: "cargasLineales", franja: "franjas", detalle: "detalles" } as const;
const PREFIJO = { carga: "T", franja: "F", detalle: "D" } as const;

/** Modelo del nivel en el formato del motor. */
export function modeloMotor(nivel: string, m: ModeloNivelLosas, secciones: SeccionLosa[]): ModeloLosasMotor {
  const vigas_chatas = (m.detalles ?? []).filter((d) => d.tipo !== "vigueta").map(({ id, x1, y1, x2, y2, b, h }) => ({ id, x1, y1, x2, y2, b, h }));
  return { nivel, panos: m.panos, secciones, cargas_lineales: m.cargasLineales, vigas_chatas, franjas: m.franjas,
    franjas_automaticas: m.franjasAutomaticas, armado: m.armado ?? {} };
}

/** Configuración que se envía al motor: la de losas con el sistema estructural del proyecto en cada dirección (de él
 *  salen los estribos de las vigas chatas). */
export function configMotor(config: ConfiguracionLosas): ConfiguracionLosas {
  const { sistema_x, sistema_y } = useBeamStore.getState().config;
  return { ...config, sistema_x, sistema_y };
}

/** Huella de todo lo que cambia el análisis de un nivel. */
export const firmaNivel = (nivel: string, s: Pick<Estado, "niveles" | "secciones" | "config">): string =>
  JSON.stringify([modeloMotor(nivel, s.niveles[nivel] ?? NIVEL_VACIO, s.secciones), configMotor(s.config)]);

/** Solo se agrupan pisos con la misma planta que su maestro: el diseño del maestro no vale para otra. */
function tipicosValidos(t: GrupoTipicoLosa[]): GrupoTipicoLosa[] {
  const ed = useBeamStore.getState().edificioOriginal;
  return t.map((g) => ({ ...g, niveles: g.niveles.filter((n) => !ed || mismaPlanta(ed, g.patron, n)) })).filter((g) => g.niveles.length > 1 && g.niveles.includes(g.patron));
}

/** Nivel que se diseña y se dibuja por `nivel`: en un grupo de pisos típicos, su maestro (todo el grupo se diseña con él). */
export const nivelPatronLosas = (nivel: string, s: Pick<Estado, "tipicos">): string => grupoTipico(s.tipicos, nivel)?.patron ?? nivel;

/** Resultado del nivel si corresponde al modelo actual; si no, null. */
export const resultadoVigente = (nivel: string, s: Pick<Estado, "niveles" | "secciones" | "config" | "resultados">): ResultadoLosas | null => {
  const q = s.resultados[nivel];
  return q && q.firma === firmaNivel(nivel, s) ? q.r : null;
};

const VACIO = {
  niveles: {} as Record<string, ModeloNivelLosas>, tipicos: [] as GrupoTipicoLosa[], secciones: SECCIONES_LOSA_DEFECTO, config: CONFIG_LOSAS_DEFECTO,
  resultados: {} as Estado["resultados"], seleccion: null as SeleccionLosa, herramienta: "seleccionar" as HerramientaLosa, franjaActiva: null,
};

/** La ventana pasa a mostrar `mostrar`. Solo «Modelo» se edita: si ninguna otra planta sigue en él, se sueltan la
 *  herramienta y la selección. */
const mostrarEn = (s: Estado, vista: string, mostrar: MostrarLosa): Partial<Estado> => ({
  vistas: { ...s.vistas, [vista]: { ...vistaLosa(s, vista), mostrar } },
  ...(mostrar === "modelo" || otraEnModelo(s.vistas, vista) ? {} : { herramienta: "seleccionar" as HerramientaLosa, seleccion: null }),
});

export const useLosaStore = create<Estado>((set, get) => {
  const editar = (nivel: string, f: (m: ModeloNivelLosas) => Partial<ModeloNivelLosas>) =>
    set((s) => { const m = s.niveles[nivel] ?? NIVEL_VACIO; return { niveles: { ...s.niveles, [nivel]: { ...m, ...f(m) } } }; });
  return {
    ...VACIO,
    vistas: {},
    calculando: null,
    planosCad: {},
    importarCad: async (nivel, ruta, op) => {
      const previo = get().niveles[nivel]?.cad;
      const archivo = ruta ?? previo?.ruta;
      if (!archivo) return "No hay un plano que leer.";
      const d = await backend.cadImportar(archivo, op?.unidades ?? previo?.unidades ?? "auto");
      const centro = op?.centrar && op.centro ? op.centro : null;
      const aj: PlanoCadAjustes = op || !previo ? {
        ...AJUSTES_CAD_INICIALES, ruta: archivo, archivo: d.archivo, unidades: op?.unidades ?? "auto", colores: op?.colores ?? "byn",
        dx: centro ? centro[0] - (d.caja[0] + d.caja[2]) / 2 : 0, dy: centro ? centro[1] - (d.caja[1] + d.caja[3]) / 2 : 0,
        ocultas: op?.soloEncendidas === false ? [] : d.capas.filter((c) => !c.encendida).map((c) => c.nombre),
      } : { ...previo, archivo: d.archivo };
      set((s) => ({ planosCad: { ...s.planosCad, [nivel]: d } }));
      editar(nivel, () => ({ cad: aj }));
      return `${d.archivo}: ${d.capas.length} capas en ${d.unidades}${d.avisos.length ? ` · ${d.avisos.join(" · ")}` : ""}`;
    },
    ajustarCad: (nivel, cambios) => editar(nivel, (m) => (m.cad ? { cad: { ...m.cad, ...cambios } } : {})),
    quitarCad: (nivel) => {
      editar(nivel, () => ({ cad: null }));
      set((s) => ({ planosCad: Object.fromEntries(Object.entries(s.planosCad).filter(([n]) => n !== nivel)), herramienta: "seleccionar" }));
    },
    cargaNueva: { w: 0.5, caso: "CM" },
    modoFranja: "armado",
    setFranjaActiva: (franjaActiva) => set({ franjaActiva }),
    setModoFranja: (modoFranja) => set({ modoFranja }),
    setHerramienta: (herramienta) => set((s) => ({ herramienta, seleccion: herramienta === "seleccionar" ? s.seleccion : null })),
    seleccionar: (seleccion) => set({ seleccion }),
    setMostrar: (mostrar, vista) => set((s) => mostrarEn(s, vista ?? ventanaActiva(), mostrar)),
    setVer: (capa, v, vista) => set((s) => {
      const id = vista ?? ventanaActiva(), q = vistaLosa(s, id);
      return { vistas: { ...s.vistas, [id]: { ...q, ver: { ...q.ver, [q.mostrar]: { ...(q.ver[q.mostrar] ?? {}), [capa]: v } } } } };
    }),
    setCaso: (caso, vista) => set((s) => { const id = vista ?? ventanaActiva(); return { vistas: { ...s.vistas, [id]: { ...vistaLosa(s, id), caso } } }; }),
    setFiel: (fiel, vista) => {
      set((s) => ({ vistas: conFiel(s.vistas, VISTA_LOSA, vista ?? ventanaActiva(), fiel) }));
      setVistaAutocadFiel(fiel);
    },
    setCargaNueva: (c) => set((s) => ({ cargaNueva: { ...s.cargaNueva, ...c } })),
    iniciar: async (nivel, reemplazar = false) => {
      if (!reemplazar && get().niveles[nivel]) return [];
      set({ calculando: nivel });
      try {
        const m = await backend.losasIniciales(nivel);
        set((s) => {
          const previo = s.niveles[nivel] ?? NIVEL_VACIO;
          // Secciones que trae el modelo y no están definidas todavía
          const nuevas = m.secciones.filter((q) => !s.secciones.some((z) => z.nombre === q.nombre));
          return { secciones: [...s.secciones, ...nuevas], niveles: { ...s.niveles, [nivel]: { ...previo, panos: m.panos } } };
        });
        return m.avisos ?? [];
      } finally {
        set({ calculando: null });
      }
    },
    actualizarPano: (nivel, ids, cambios) => editar(nivel, (m) => ({ panos: m.panos.map((p) => (ids.includes(p.id) ? { ...p, ...cambios } : p)) })),
    alternarLiberado: (nivel, id, borde, auto) => editar(nivel, (m) => ({
      panos: m.panos.map((p) => {
        if (p.id !== id) return p;
        const sin = (l: number[] | undefined) => (l ?? []).filter((k) => k !== borde), con = (l: number[] | undefined) => [...sin(l), borde].sort((a, b) => a - b);
        const libre = (auto || p.liberados.includes(borde)) && !(p.continuos ?? []).includes(borde);
        // Lo que coincide con la regla no se guarda: si la regla cambia (otro paño vecino), el borde la sigue
        return libre ? { ...p, liberados: sin(p.liberados), continuos: auto ? con(p.continuos) : sin(p.continuos) }
                     : { ...p, continuos: sin(p.continuos), liberados: auto ? sin(p.liberados) : con(p.liberados) };
      }),
    })),
    agregar: (nivel, tipo, dato) => {
      const lista = (get().niveles[nivel] ?? NIVEL_VACIO)[LISTA[tipo]] as { id: string }[];
      let k = lista.length + 1;
      while (lista.some((q) => q.id === `${PREFIJO[tipo]}${k}`)) k++;
      const id = `${PREFIJO[tipo]}${k}`;
      editar(nivel, (m) => ({ [LISTA[tipo]]: [...(m[LISTA[tipo]] as unknown[]), { ...dato, id }] }));
      set({ seleccion: `${tipo}:${id}` });
      return id;
    },
    actualizar: (nivel, clave, cambios) => {
      const [tipo, id] = clave.split(":") as [keyof typeof LISTA, string];
      if (!LISTA[tipo]) return;
      editar(nivel, (m) => ({ [LISTA[tipo]]: (m[LISTA[tipo]] as { id: string }[]).map((q) => (q.id === id ? { ...q, ...cambios } : q)) }));
    },
    quitar: (nivel, clave) => {
      const [tipo, id] = clave.split(":") as [keyof typeof LISTA, string];
      if (!LISTA[tipo]) return;
      editar(nivel, (m) => ({ [LISTA[tipo]]: (m[LISTA[tipo]] as { id: string }[]).filter((q) => q.id !== id) }));
      set((s) => ({ seleccion: s.seleccion === clave ? null : s.seleccion }));
    },
    setFranjasAutomaticas: (nivel, v) => editar(nivel, () => ({ franjasAutomaticas: v })),
    definirSecciones: (secciones) => set((s) => {
      const lista = secciones.length ? secciones : SECCIONES_LOSA_DEFECTO;
      const niveles = Object.fromEntries(Object.entries(s.niveles).map(([n, m]) => [n, {
        ...m, panos: m.panos.map((p) => (lista.some((q) => q.nombre === p.seccion) ? p : { ...p, seccion: lista[0].nombre })),
      }]));
      return { secciones: lista, niveles };
    }),
    setConfig: (config) => set({ config }),
    setTipicos: (t) => set((s) => {
      // La franja abierta de un piso que ahora es típico pasa a ser la de su maestro
      const tipicos = tipicosValidos(t), f = s.franjaActiva, nivel = f ? nivelPatronLosas(f.nivel, { tipicos }) : "";
      return { tipicos, franjaActiva: !f || nivel === f.nivel ? f : resultadoVigente(nivel, s)?.franjas.some((q) => q.id === f.id) ? { nivel, id: f.id } : null };
    }),
    fijarArmado: (nivel, franja, clave, texto) => {
      const [grupo, k] = clave.split(":") as ["sup" | "bast" | "supc" | "inf", string | undefined];
      editar(nivel, (m) => {
        const a: ArmadoFijo = { ...(m.armado?.[franja] ?? {}) };
        if (k === undefined) { if (texto === null) delete a[grupo as "supc" | "inf"]; else a[grupo as "supc" | "inf"] = texto; }
        else {
          const lista = { ...(a[grupo as "sup" | "bast"] ?? {}) };
          if (texto === null) delete lista[k]; else lista[k] = texto;
          a[grupo as "sup" | "bast"] = lista;
        }
        return { armado: { ...m.armado, [franja]: a } };
      });
      return get().disenar(nivel);
    },
    fijarLargo: (nivel, franja, clave, largos) => {
      editar(nivel, (m) => {
        const a: ArmadoFijo = { ...(m.armado?.[franja] ?? {}) };
        return { armado: { ...m.armado, [franja]: { ...a, largos: { ...(a.largos ?? {}), [clave]: largos } } } };
      });
      return get().disenar(nivel);
    },
    liberarArmado: (nivel, franja) => {
      editar(nivel, (m) => ({ armado: Object.fromEntries(Object.entries(m.armado ?? {}).filter(([id]) => id !== franja)) }));
      return get().disenar(nivel);
    },
    disenar: async (nivel) => {
      const s = get();
      const m = s.niveles[nivel];
      if (!m?.panos.length) return `El nivel ${nivel} no tiene losas.`;
      if (s.calculando) return "Ya se están diseñando losas.";
      // La firma, de lo que se envía y antes de llamar al motor: lo que se edite mientras calcula deja el nivel sin diseñar
      const firma = firmaNivel(nivel, s);
      set({ calculando: nivel });
      try {
        const r = await backend.losasVerificar({ modelo: modeloMotor(nivel, m, s.secciones), config: configMotor(s.config) });
        // La ventana desde la que se diseñó pasa a los momentos de las franjas
        const activa = ventanaActiva();
        set((q) => ({ resultados: { ...q.resultados, [nivel]: { r, firma } }, ...(vistaLosa(q, activa).mostrar === "modelo" ? mostrarEn(q, activa, "momentos") : {}) }));
        return resumen(r);
      } finally {
        set({ calculando: null });
      }
    },
    cargar: (d) => set({
      ...VACIO, planosCad: {}, tipicos: tipicosValidos(d?.tipicos ?? []), config: { ...CONFIG_LOSAS_DEFECTO, ...(d?.config ?? {}) }, secciones: d?.secciones?.length ? d.secciones : SECCIONES_LOSA_DEFECTO,
      niveles: Object.fromEntries(Object.entries(d?.niveles ?? {}).map(([n, m]) => [n, { ...NIVEL_VACIO, ...sinPuntuales(m), panos: (m.panos ?? []).map((p) => sinPesoPropio(p, d?.secciones)) }])),
    }),
    reiniciar: () => set({ ...VACIO, planosCad: {} }),
  };
});
seguirVentanas(useLosaStore);

/** Proyectos guardados con cargas puntuales (ya no existen: solo cargas repartidas y tabiques): se ignoran. */
function sinPuntuales(m: ModeloNivelLosas & { cargasPuntuales?: unknown }): ModeloNivelLosas {
  const { cargasPuntuales: _, ...q } = m;
  return q;
}

/** Proyectos guardados con el peso propio aparte: pasa a la carga muerta, que ahora es la total. */
function sinPesoPropio(p: PanoLosa & { pp?: number | null }, secciones?: SeccionLosa[]): PanoLosa {
  if (!("pp" in p)) return p;
  const { pp, ...q } = p;
  const sec = (secciones?.length ? secciones : SECCIONES_LOSA_DEFECTO).find((s) => s.nombre === p.seccion);
  return { ...q, cm: Math.round((p.cm + (pp ?? (sec ? pesoSeccion(sec) : 0))) * 1e4) / 1e4 };
}

export const nivelLosas = (s: Pick<Estado, "niveles">, nivel: string): ModeloNivelLosas => s.niveles[nivel] ?? NIVEL_VACIO;

function resumen(r: ResultadoLosas): string {
  const malas = r.franjas.filter((f) => f.estado !== "ok").length;
  return `${r.nivel}: ${r.franjas.length} franja${r.franjas.length === 1 ? "" : "s"}, ${malas ? `${malas} no cumplen` : "todas cumplen"} ` +
    `(${r.elementos} elementos, ${r.tiempo_s.toFixed(1)} s)${r.avisos.length ? ` · ${r.avisos.slice(0, 3).join(" · ")}` : ""}`;
}

/** Franja más exigida de un resultado. */
export const franjaCritica = (r: ResultadoLosas | null): ResultadoFranja | null =>
  r?.franjas.reduce<ResultadoFranja | null>((m, f) => (!m || f.dc > m.dc ? f : m), null) ?? null;

// ------------------------------------------------------------------------------------------------ planos por piso típico
type EstadoLosas = Pick<Estado, "niveles" | "secciones" | "config" | "resultados"> & { tipicos: GrupoTipicoLosa[] };
interface ContextoPlanoLosa { ed: Edificio; offs: Record<string, OffsetApoyo>; esAlb?: (p: Placa) => boolean }

/** Losas del edificio para la vista 3D y el IFC: cada piso típico lleva las de su maestro, con su acero. */
export function datosLosas3D(st: EstadoLosas): DatosLosas3D {
  const niveles = { ...st.niveles };
  st.tipicos.forEach((g) => g.niveles.forEach((n) => { niveles[n] = nivelLosas(st, g.patron); }));
  return { niveles, secciones: st.secciones, config: st.config,
    resultados: Object.fromEntries(Object.keys(niveles).map((n) => [n, resultadoVigente(nivelPatronLosas(n, st), st)])) };
}

/** Plano de un nivel: el de su piso patrón si está en pisos típicos, con el título de todo el grupo. null: el patrón
 *  (o el nivel) no está diseñado. */
export function hojaLosasPiso(nivel: string, st: EstadoLosas, c: ContextoPlanoLosa): HojaPlano | null {
  const g = grupoTipico(st.tipicos, nivel), patron = g?.patron ?? nivel, res = resultadoVigente(patron, st);
  return res ? hojaLosas({ ...c, nivel: patron, modelo: nivelLosas(st, patron), secciones: st.secciones, cfg: st.config, res, tipicos: g?.niveles }) : null;
}

/** Las plantas del edificio, de abajo arriba: una por grupo de pisos típicos (su patrón) y una por cada nivel suelto con
 *  losas. `faltan`: los patrones o niveles sin diseñar. */
export function hojasLosasEdificio(st: EstadoLosas, c: ContextoPlanoLosa): HojaPlano & { faltan: string[] } {
  const orden = [...c.ed.niveles].sort((a, b) => a.z - b.z).map((n) => n.nombre);
  const piezas = orden.filter((n) => { const g = grupoTipico(st.tipicos, n); return g ? g.patron === n : !!st.niveles[n]?.panos.length || c.ed.losas.some((l) => l.nivel === n && !l.z?.length); });
  const hojas = piezas.map((n) => ({ n, h: hojaLosasPiso(n, st, c) }));
  return {
    planos: apilar(hojas.flatMap(({ h }) => h?.planos ?? []), 1.5),
    avisos: hojas.flatMap(({ n, h }) => (h?.avisos ?? []).map((a) => `${n}: ${a}`)),
    faltan: hojas.filter(({ h }) => !h).map(({ n }) => n),
  };
}
