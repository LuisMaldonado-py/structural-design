// Secciones de columna dibujadas en la app (sin ETABS): forma, acero y cargas a mano, y su diagrama de interacción. Aparte de
// las columnas del modelo (useColumnStore): no cambian su diseño ni su armado.
// Una columna del modelo de sección no típica («P») se ve con este mismo editor en una entrada «COL|id» que sale de
// useColumnStore cada vez (`ligar`): lo que se edita se escribe allá (ediciones de su grupo) y aquí no se guarda nada.
import { create } from "zustand";
import { backend, modoBackend } from "../api/backend";
import {
  CASOS_CARGA, alinearYRepartir, alOrigen, areaContorno, barraMontada, cargasDeEjemplo, conForma, contornoForma, datosDelModelo, dentroDe, errorMedidas, esCircular, esDelModelo, girar, hayForma, idDelModelo, limpiarContorno,
  paraMotor, pasarPiezas, proponerAcero, reflejar, seCruza, seccionForma, seccionPuntos, seccionVacia, sinCargas,
} from "../lib/seccionColumna";
import type { BarraLibre, CampoCarga, CargasExtremo, CasoCarga, DatosSeccionColumna, EdicionLibre, FormaColumna, P2, PropuestaAcero, ResultadoSeccionColumna, SeccionColumna } from "../types/seccionColumnaDTO";
import type { ResultadoColumna } from "../types/columnaDTO";
import { textoNoCumple, useColumnStore } from "./useColumnStore";

export type HerramientaColumna = "seleccion" | "puntos" | "rectangulo" | "vertices" | "barra" | "linea" | "estribo" | "grapa" | "rombo";
export type PestanaSeccionColumna = "cargas" | "pm" | "mxmy" | "cortante";      // en una «P», las demás de useColumnStore.pestana

interface Historial { pasado: SeccionColumna[]; futuro: SeccionColumna[] }

interface EstadoSeccionColumna {
  /** Sección dibujada abierta en el diseñador de columnas; null: se ve la columna del modelo. */
  activa: string | null;
  datos: Record<string, DatosSeccionColumna>;
  resultados: Record<string, ResultadoSeccionColumna>;
  /** Cambió la sección y falta «Calcular». */
  pendiente: Record<string, boolean>;
  errores: Record<string, string>;
  historial: Record<string, Historial>;
  pestana: PestanaSeccionColumna;
  herramienta: HerramientaColumna;
  /** Ventana «Sección» (forma, medidas, materiales y acero). */
  ventana: boolean;
  /** Barras elegidas (idBarra) y caras elegidas (tramos). */
  barras: string[];
  caras: number[];
  dBarra: string;
  nLinea: number;
  ocupado: boolean;
  mensaje: string | null;

  reiniciar: () => void;
  nueva: () => string;
  /** Agrega una sección (archivo, ejemplo o columna del modelo); con `activar`, la abre y la calcula. */
  agregar: (d: DatosSeccionColumna, activar?: boolean) => string;
  abrir: (id: string | null) => Promise<void>;
  eliminar: (id: string) => void;
  renombrar: (nombre: string) => void;
  setPestana: (p: PestanaSeccionColumna) => void;
  setHerramienta: (h: HerramientaColumna) => void;
  setVentana: (v: boolean) => void;
  elegirBarras: (ids: string[]) => void;
  elegirCaras: (ks: number[]) => void;
  setDBarra: (d: string) => void;
  setNLinea: (n: number) => void;

  /** Cambia la sección activa con historial; queda pendiente de calcular. `quita`: los complementarios se quitan a propósito. */
  editar: (f: (s: SeccionColumna) => SeccionColumna, quita?: boolean) => void;
  setForma: (f: Exclude<FormaColumna, "libre">) => void;
  /** Falso si con esa medida no se puede armar la forma (`mensaje` dice por qué). */
  setMedida: (clave: string, v: number) => boolean;
  /** Contorno por puntos nuevo (reemplaza la forma) o con sus vértices movidos (`conserva`: el acero cambiado a mano sigue). */
  setContorno: (pts: P2[], conserva?: boolean) => boolean;
  unirRectangulo: (a: P2, b: P2) => Promise<void>;
  girar: () => void;
  reflejar: () => void;
  setPropuesta: (p: Partial<PropuestaAcero>) => void;
  setCubierta: (c: Partial<Pick<SeccionColumna, "recubrimiento" | "estribo">>) => void;
  agregarBarras: (bs: BarraLibre[]) => void;
  /** Alinea y reparte las barras a mano elegidas o, sin elegir, todas. */
  alinear: () => void;

  /** Pone en cero las cargas de ejemplo que quedan. */
  quitarEjemplo: () => void;
  /** En una columna del modelo, sin valor vuelve a la del modelo. */
  setCarga: (extremo: "inf" | "sup", caso: CasoCarga, campo: CampoCarga, v?: number) => void;
  /** `s` sin valor: separación automática; `hn` sin valor, la del modelo. */
  setDatos: (d: Partial<Pick<DatosSeccionColumna, "fc" | "fy" | "hn" | "s">>) => void;
  /** Calcula la sección activa (o la pedida). */
  calcular: (id?: string) => Promise<void>;
  deshacer: () => void;
  rehacer: () => void;
  /** Pone al día la entrada de la columna «P» activa del modelo (o la quita). */
  ligar: () => void;
}

/** «D/C 0.62 · Cumple» o «No cumple: <qué falla>», con el formato de las columnas del modelo. */
export const estadoSeccion = (r: ResultadoSeccionColumna): { texto: string; clase: string } =>
  (r.estado.cumple ? { texto: "Cumple", clase: "text-[var(--sb-ok)]" } : { texto: textoNoCumple(r.fallan), clase: "text-[var(--sb-fail)]" });

/** Solo las secciones dibujadas: sin la entrada de la columna del modelo. */
export const sinModelo = <T,>(r: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(r).filter(([k]) => !esDelModelo(k)));

export const useSeccionColumnaStore = create<EstadoSeccionColumna>((set, get) => {
  /** Modelo abierto: lo que termine de calcularse para el anterior no se guarda en este. */
  let modelo = 0;
  /** Diseño y edición con que se armó la entrada de la columna del modelo. */
  let visto: { r: ResultadoColumna; ed?: EdicionLibre } | null = null;
  const DEL_MODELO = {
    activa: null, datos: {}, resultados: {}, pendiente: {}, errores: {}, historial: {}, herramienta: "seleccion", ventana: false, barras: [], caras: [], mensaje: null,
  } satisfies Partial<EstadoSeccionColumna>;
  const CERO: Record<CampoCarga, number> = { P: 0, M33: 0, M22: 0, V2: 0, V3: 0 };
  const LIMPIA = { barras: [] as string[], caras: [] as number[] };

  /** Las cargas de ejemplo siguen a la sección; las escritas a mano se quedan. */
  const conEjemplo = (d: DatosSeccionColumna, ejemplo: DatosSeccionColumna["cargas"]): DatosSeccionColumna["cargas"] => {
    const extremo = (e: "inf" | "sup"): CargasExtremo => {
      const out = { ...d.cargas[e] };
      CASOS_CARGA.forEach((c) => {
        const v = ejemplo[e][c] ?? CERO, de = d.cargas[e][c] ?? CERO;
        out[c] = Object.fromEntries((Object.keys(CERO) as CampoCarga[]).map((k) => [k, d.escritas?.includes(`${e}.${c}.${k}`) ? de[k] : v[k]])) as Record<CampoCarga, number>;
      });
      return out;
    };
    return { inf: extremo("inf"), sup: extremo("sup") };
  };
  const vacias = () => ({ inf: sinCargas(), sup: sinCargas() });
  const alDia = (d: DatosSeccionColumna): DatosSeccionColumna =>
    (d.cargasEjemplo ? { ...d, cargas: conEjemplo(d, hayForma(d.seccion) ? cargasDeEjemplo(d.seccion, d.fc, d.hn) : vacias()) } : d);
  /** Queda alguna carga de ejemplo distinta de cero sin escribir. */
  const quedaEjemplo = (d: DatosSeccionColumna): boolean => (["inf", "sup"] as const).some((e) => CASOS_CARGA.some((c) =>
    (Object.entries(d.cargas[e][c] ?? CERO) as [CampoCarga, number][]).some(([k, v]) => v !== 0 && !d.escritas?.includes(`${e}.${c}.${k}`))));

  /** Lo que entra al motor: con lo mismo, el resultado sigue valiendo (el nombre no cuenta). */
  const firma = (d: DatosSeccionColumna): string => JSON.stringify([{ ...paraMotor(d.seccion), nombre: "" }, d.fc, d.fy, d.hn, d.s ?? 0, d.cargas, !!d.ejesCruzados]);
  /** Lo que define el diagrama: el refuerzo transversal solo cambia ϕVn, que se rehace sin pedir «Calcular». */
  const firmaDiagrama = (d: DatosSeccionColumna): string => {
    const { contorno, D, barras } = paraMotor(d.seccion);
    return JSON.stringify([contorno, D, barras, d.fc, d.fy, d.hn, d.cargas, !!d.ejesCruzados]);
  };

  /** Cambia la edición del grupo de la columna del modelo abierta; `ligar` la trae de vuelta. */
  const editarModelo = (f: (e: EdicionLibre) => EdicionLibre): void => {
    const c = useColumnStore.getState(), r = c.columnaActiva ? c.disenos[c.columnaActiva] : undefined, d = get().activa ? get().datos[get().activa!] : undefined;
    if (!r?.libre || !d || d.delModelo?.id !== r.id) return;
    const { ajustes, ...e } = f(c.ediciones[r.grupo_armado]?.libre ?? { seccion: d.seccion, auto: true });
    const quedan = Object.fromEntries(Object.entries(ajustes ?? {}).filter(([, a]) => Object.keys(a).length)), hay = Object.keys(quedan).length > 0;
    c.editarLibre(e.auto && !hay ? undefined : { ...e, ...(hay ? { ajustes: quedan } : {}) });
  };
  /** hn o una carga de esa columna; sin valor, la del modelo. */
  const ajustar = (idCol: string, clave: string, v?: number): void => editarModelo((e) => {
    const { [clave]: _, ...otros } = e.ajustes?.[idCol] ?? {};
    return { ...e, ajustes: { ...e.ajustes, [idCol]: v === undefined ? otros : { ...otros, [clave]: v } } };
  });

  const poner = (id: string, seccion: SeccionColumna, historial: Historial, extra: Partial<EstadoSeccionColumna> = {}) => {
    if (esDelModelo(id)) { set(extra); editarModelo(({ auto: _, ...e }) => ({ ...e, seccion })); return; }
    const antes = get(), d = alDia({ ...antes.datos[id], seccion });
    const pendiente = antes.pendiente[id] || !antes.resultados[id] || firmaDiagrama(d) !== firmaDiagrama(antes.datos[id]);
    const otroCorte = !pendiente && firma(d) !== firma(antes.datos[id]);
    set((s) => ({
      datos: { ...s.datos, [id]: d }, historial: { ...s.historial, [id]: historial },
      pendiente: { ...s.pendiente, [id]: pendiente }, errores: { ...s.errores, [id]: "" }, ...extra,
    }));
    if (otroCorte) void get().calcular(id);
  };

  const idLibre = (): string => {
    let n = 1;
    while (get().datos[`DIB|${n}`]) n++;
    return `DIB|${n}`;
  };
  const nombreLibre = (base: string): string => {
    const usados = new Set(Object.values(get().datos).map((d) => d.seccion.nombre));
    let nombre = base;
    for (let k = 2; usados.has(nombre); k++) nombre = `${base} (${k})`;
    return nombre;
  };

  return {
    ...DEL_MODELO, pestana: "cargas", dBarra: 'Ø3/4"', nLinea: 3, ocupado: false,
    reiniciar: () => { modelo++; visto = null; set({ ...DEL_MODELO, ocupado: false }); },

    nueva: () => {
      const id = idLibre();
      let n = 1;
      while (Object.values(get().datos).some((d) => d.seccion.nombre === `S${n}`)) n++;
      const { fc, fy, recubrimiento, estribo } = useColumnStore.getState().config;
      const seccion = { ...seccionVacia(`S${n}`), recubrimiento, estribo };
      set((s) => ({
        activa: id, datos: { ...s.datos, [id]: { seccion, fc, fy, hn: 2.5, cargas: { inf: sinCargas(), sup: sinCargas() }, cargasEjemplo: true } },
        pendiente: { ...s.pendiente, [id]: true }, herramienta: "puntos", ventana: true, pestana: "cargas", mensaje: `Sección ${seccion.nombre}: elija una forma o dibuje su contorno.`, ...LIMPIA,
      }));
      return id;
    },
    agregar: (d, activar = true) => {
      const id = idLibre(), nombre = nombreLibre(d.seccion.nombre || "S");
      set((s) => ({ datos: { ...s.datos, [id]: { ...d, seccion: { ...d.seccion, nombre } } }, pendiente: { ...s.pendiente, [id]: true } }));
      if (activar) void get().abrir(id);
      return id;
    },
    abrir: async (id) => {
      set({ activa: id, herramienta: "seleccion", ventana: false, mensaje: null, ...LIMPIA });
      get().ligar();
      if (!id || get().resultados[id] || !get().datos[id] || !hayForma(get().datos[id].seccion)) return;
      if (get().pestana === "cargas") set({ pestana: "pm" });
      await get().calcular();
    },
    eliminar: (id) => {
      if (esDelModelo(id)) return;
      const s = get(), sin = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== id));
      const datos = sin(s.datos), quedan = Object.keys(sinModelo(datos));
      set({ datos, resultados: sin(s.resultados), pendiente: sin(s.pendiente), errores: sin(s.errores), historial: sin(s.historial) });
      if (s.activa === id) void get().abrir(quedan[quedan.length - 1] ?? null);
    },
    renombrar: (nombre) => set((s) => {
      const id = s.activa, d = id ? s.datos[id] : undefined, t = nombre.trim();
      return id && d && t && !d.delModelo ? { datos: { ...s.datos, [id]: { ...d, seccion: { ...d.seccion, nombre: t } } } } : {};
    }),

    setPestana: (pestana) => set({ pestana }),
    // Al dibujar el contorno, la ventana de la sección sigue a la vista (con su ayuda y sus vértices); con las demás, se cierra
    setHerramienta: (herramienta) => set((s) => ({ herramienta, mensaje: null, ventana: s.ventana && ["seleccion", "puntos", "vertices"].includes(herramienta), ...LIMPIA })),
    setVentana: (ventana) => set({ ventana, ...(ventana ? LIMPIA : {}) }),
    elegirBarras: (barras) => set({ barras, caras: [], ...(barras.length ? { ventana: false } : {}) }),
    elegirCaras: (caras) => set({ caras, barras: [], ...(caras.length ? { ventana: false } : {}) }),
    setDBarra: (dBarra) => set({ dBarra }),
    setNLinea: (n) => set({ nLinea: Math.max(2, Math.min(30, Math.round(n))) }),

    editar: (f, quita = false) => {
      const { activa: id, datos, historial } = get(), d = id ? datos[id] : undefined;
      if (!id || !d) return;
      let nueva = f(d.seccion);
      // Cambió el acero sin tocar los complementarios: siguen a sus barras
      if (nueva !== d.seccion && nueva.piezas === d.seccion.piezas && nueva.piezas.length) nueva = pasarPiezas(d.seccion, nueva);
      if (nueva === d.seccion || (d.delModelo && nueva.contorno !== d.seccion.contorno)) return;      // la geometría de ETABS no se cambia
      const perdidas = d.seccion.libres.length - nueva.libres.length;
      poner(id, nueva, { pasado: [...(historial[id]?.pasado ?? []), d.seccion].slice(-50), futuro: [] }, { mensaje: null });
      if (perdidas > 0 && nueva.contorno !== d.seccion.contorno) set({ mensaje: `Se ${perdidas > 1 ? `quitaron ${perdidas} barras que quedaban` : "quitó una barra que quedaba"} fuera de la sección.` });
      const sueltas = d.seccion.piezas.length - nueva.piezas.length;
      if (sueltas > 0 && !quita) set({ mensaje: `Se retiraron ${sueltas} estribo(s), grapa(s) o rombo(s) porque perdieron una barra de apoyo o saldrían del concreto.` });
    },
    setForma: (forma) => {
      get().editar((s) => (s.forma === forma ? s : seccionForma({ ...s, libres: [] }, forma)), true);
      set({ herramienta: "seleccion" });
    },
    setMedida: (clave, v) => {
      const s = get().activa ? get().datos[get().activa!]?.seccion : undefined;
      if (!s || s.forma === "libre") return false;
      const medidas = { ...s.medidas, [clave]: v }, error = errorMedidas(s.forma, medidas);
      if (error) { set({ mensaje: error }); return false; }
      get().editar((q) => {
        // El primer vértice (la base del alma de una T) es el punto que no se mueve: el acero a mano acompaña al concreto
        const contorno = contornoForma(q.forma, medidas, q.giro, q.espejo), a = q.contorno[0], b = contorno[0];
        const [dx, dy] = a && b ? [b[0] - a[0], b[1] - a[1]] : [0, 0];
        const antes = { ...q, contorno: q.contorno.map(([x, y]) => [x + dx, y + dy] as P2), libres: q.libres.map((l) => ({ ...l, x: l.x + dx, y: l.y + dy })) };
        return conForma(antes, { ...q, medidas, contorno });
      });
      return true;
    },
    setContorno: (pts, conserva = false) => {
      const c = limpiarContorno(pts);
      const error = c.length < 3 ? "La sección necesita al menos tres vértices." : seCruza(c) ? "Los lados de la sección se cruzan." : Math.abs(areaContorno(c)) < 100 ? "La sección es demasiado pequeña." : null;
      if (error) { set({ mensaje: error }); return false; }
      if (!conserva) { get().editar((s) => seccionPuntos({ ...s, libres: [] }, c), true); return true; }
      const anti = areaContorno(c) < 0 ? [...c].reverse() : c;
      get().editar((s) => {
        // Mismo origen para la de antes y la nueva: el acero se pasa por su posición
        const n = alOrigen(anti, s.libres), dx = n.contorno[0][0] - anti[0][0], dy = n.contorno[0][1] - anti[0][1];
        const antes = { ...s, contorno: s.contorno.map(([x, y]) => [x + dx, y + dy] as P2), libres: n.libres };
        return conForma(antes, { ...s, forma: "libre", medidas: {}, giro: 0, espejo: false, contorno: n.contorno });
      });
      return true;
    },
    unirRectangulo: async (a, b) => {
      const id = get().activa, d = id ? get().datos[id] : undefined, m = modelo;
      if (!id || !d) return;
      if (esCircular(d.seccion)) { set({ mensaje: "A una sección circular no se le agregan rectángulos." }); return; }
      if (!d.seccion.contorno.length) { get().setContorno([a, [b[0], a[1]], b, [a[0], b[1]]]); return; }
      try {
        const r = await backend.columnaLibreUnir(d.seccion.contorno, [a, b]);
        if (m === modelo && get().datos[id]?.seccion === d.seccion && get().activa === id) get().setContorno(r.contorno, true);
      } catch (e) {
        if (m === modelo) set({ mensaje: e instanceof Error ? e.message : String(e) });
      }
    },
    girar: () => { get().editar(girar); set(LIMPIA); },
    reflejar: () => { get().editar(reflejar); set(LIMPIA); },
    setPropuesta: (p) => { get().editar((s) => proponerAcero({ ...s, propuesta: { ...s.propuesta, ...p } })); set(LIMPIA); },
    setCubierta: (c) => get().editar((s) => (s.manual ? { ...s, ...c } : proponerAcero({ ...s, ...c }))),
    agregarBarras: (bs) => {
      const d = get().activa ? get().datos[get().activa!] : undefined;
      if (!d) return;
      const dentro = bs.filter((b) => dentroDe(d.seccion, [b.x, b.y]));
      if (dentro.length < bs.length) { set({ mensaje: "La barra debe quedar dentro del concreto." }); return; }
      const nuevas = dentro.filter((b) => !barraMontada(d.seccion, b));
      if (nuevas.length) get().editar((s) => ({ ...s, manual: true, libres: [...s.libres, ...nuevas] }));
      if (nuevas.length < bs.length) set({ mensaje: bs.length === 1 ? "Ya hay una barra en ese lugar." : `${bs.length - nuevas.length} de ${bs.length} barras no se pusieron: ya hay una en su lugar.` });
    },
    alinear: () => {
      const ks = get().barras.filter((b) => b.startsWith("l")).map((b) => Number(b.slice(1)));
      get().editar((s) => alinearYRepartir(s, ks.length ? ks : undefined));
      set(LIMPIA);
    },

    setCarga: (extremo, caso, campo, v) => {
      const { activa: id, datos } = get(), d = id ? datos[id] : undefined;
      if (!id || !d) return;
      if (d.delModelo) { ajustar(d.delModelo.id, `${extremo}.${caso}.${campo}`, v); return; }
      if (v === undefined) return;
      const cargas = { ...d.cargas, [extremo]: { ...d.cargas[extremo], [caso]: { ...(d.cargas[extremo][caso] ?? CERO), [campo]: v } } };
      const nuevo = { ...d, cargas, escritas: [...new Set([...(d.escritas ?? []), `${extremo}.${caso}.${campo}`])] };
      set((s) => ({ datos: { ...s.datos, [id]: { ...nuevo, cargasEjemplo: d.cargasEjemplo && quedaEjemplo(nuevo) } } }));
      if (!get().pendiente[id]) void get().calcular();
    },
    quitarEjemplo: () => {
      const { activa: id, datos } = get(), d = id ? datos[id] : undefined;
      if (!id || !d) return;
      set((s) => ({ datos: { ...s.datos, [id]: { ...d, cargas: conEjemplo(d, vacias()), cargasEjemplo: false } } }));
      if (!get().pendiente[id]) void get().calcular();
    },
    setDatos: (c) => {
      const { activa: id, datos } = get(), d = id ? datos[id] : undefined;
      if (!id || !d) return;
      if (d.delModelo) {        // f'c y fy son los de ETABS
        if ("hn" in c) ajustar(d.delModelo.id, "hn", c.hn);
        if ("s" in c) editarModelo(({ auto: _, ...e }) => ({ ...e, seccion: d.seccion, s: c.s }));
        return;
      }
      set((s) => ({ datos: { ...s.datos, [id]: alDia({ ...d, ...c }) } }));
      if (!get().pendiente[id]) void get().calcular();
    },

    calcular: async (pedido) => {
      const id = pedido ?? get().activa, d = id ? get().datos[id] : undefined, m = modelo;
      if (!id || !d || !hayForma(d.seccion)) return;
      if (d.delModelo) {
        const texto = await useColumnStore.getState().calcular();
        if (m === modelo && get().activa === id && !get().pendiente[id]) set({ ventana: false, herramienta: "seleccion", mensaje: texto || null, ...LIMPIA });
        return;
      }
      if (modoBackend() !== "electron") { set((s) => ({ errores: { ...s.errores, [id]: "El análisis de secciones requiere la app de escritorio (motor Python)." } })); return; }
      set({ ocupado: true });
      const parametros = () => { const { sistema_x, sistema_y, mpr_por_fy, paso_estribos } = useColumnStore.getState().config; return JSON.stringify([sistema_x, sistema_y, mpr_por_fy, paso_estribos]); };
      const pedidos = parametros();
      try {
        const { sistema_x, sistema_y, mpr_por_fy, paso_estribos } = useColumnStore.getState().config;
        const [sx, sy] = d.ejesCruzados ? [sistema_y, sistema_x] : [sistema_x, sistema_y];
        const r = await backend.columnaLibreAnalizar({ ...paraMotor(d.seccion), s: d.s }, { fc: d.fc, fy: d.fy }, d.cargas, d.hn, { sistema_x: sx, sistema_y: sy, mpr_por_fy, paso_estribos, ejes_cruzados: !!d.ejesCruzados });
        if (m !== modelo) return;
        const ahora = get().datos[id];
        const otros = parametros() !== pedidos;
        if (!ahora || otros || firma(ahora) !== firma(d)) {         // se quitó o cambió mientras tanto: vale el último cálculo
          set({ ocupado: false });
          if (ahora && (otros || !get().pendiente[id])) await get().calcular(id);
          return;
        }
        set((s) => ({
          resultados: { ...s.resultados, [id]: r }, pendiente: { ...s.pendiente, [id]: false }, errores: { ...s.errores, [id]: "" }, ocupado: false,
          ...(s.activa === id && s.pendiente[id] ? { ventana: false, herramienta: "seleccion" as const, mensaje: null, ...LIMPIA } : {}),
        }));
      } catch (e) {
        // Sin resultado: el anterior ya no corresponde
        if (m === modelo) set((s) => ({ ocupado: false, pendiente: { ...s.pendiente, [id]: true }, errores: s.datos[id] ? { ...s.errores, [id]: e instanceof Error ? e.message : String(e) } : s.errores }));
      }
    },

    deshacer: () => {
      const { activa: id, datos, historial } = get(), h = id ? historial[id] : undefined;
      if (esDelModelo(id)) { set({ mensaje: null, ...LIMPIA }); void useColumnStore.getState().deshacer(); return; }
      if (!id || !h?.pasado.length) return;
      poner(id, { ...h.pasado[h.pasado.length - 1], nombre: datos[id].seccion.nombre }, { pasado: h.pasado.slice(0, -1), futuro: [datos[id].seccion, ...h.futuro] }, { mensaje: null, ...LIMPIA });
    },
    rehacer: () => {
      const { activa: id, datos, historial } = get(), h = id ? historial[id] : undefined;
      if (esDelModelo(id)) { set({ mensaje: null, ...LIMPIA }); void useColumnStore.getState().rehacer(); return; }
      if (!id || !h?.futuro.length) return;
      poner(id, { ...h.futuro[0], nombre: datos[id].seccion.nombre }, { pasado: [...h.pasado, datos[id].seccion], futuro: h.futuro.slice(1) }, { mensaje: null, ...LIMPIA });
    },

    ligar: () => {
      const c = useColumnStore.getState(), s = get(), r = c.columnaActiva ? c.disenos[c.columnaActiva] : undefined;
      const mia = Object.keys(s.datos).find(esDelModelo);
      if (!r?.libre || (s.activa && !esDelModelo(s.activa))) {        // no es una «P», o se está viendo una sección dibujada
        if (mia || esDelModelo(s.activa)) set({ datos: sinModelo(s.datos), resultados: sinModelo(s.resultados), pendiente: sinModelo(s.pendiente), errores: sinModelo(s.errores),
          ...(esDelModelo(s.activa) ? { activa: null, herramienta: "seleccion" as const, ventana: false, ...LIMPIA } : {}) });
        visto = null;
        return;
      }
      const id = idDelModelo(r.id), ed = c.ediciones[r.grupo_armado]?.libre, pendiente = !!c.pendiente[r.id], error = c.errores[r.id] ?? "";
      if (s.activa === id && visto?.r === r && visto.ed === ed && s.pendiente[id] === pendiente && s.errores[id] === error) return;
      const igual = visto?.r === r && visto.ed === ed && !!s.datos[id];
      visto = { r, ed };
      set({
        activa: id, datos: igual ? s.datos : { ...sinModelo(s.datos), [id]: datosDelModelo(r, ed) },
        resultados: igual ? s.resultados : { ...sinModelo(s.resultados), [id]: { ...r, ...r.libre } as unknown as ResultadoSeccionColumna },
        pendiente: { ...sinModelo(s.pendiente), [id]: pendiente }, errores: { ...sinModelo(s.errores), [id]: error },
        ...(s.activa === id ? {} : { herramienta: "seleccion" as const, ventana: false, mensaje: null, ...LIMPIA, ...(s.pestana === "cargas" ? { pestana: "pm" as const } : {}) }),
      });
    },
  };
});

// El cortante depende del sistema de cada dirección, de cómo se toma Mpr y del redondeo de la separación (Parámetros de diseño)
useColumnStore.subscribe((s, p) => {
  if (s.config.sistema_x === p.config.sistema_x && s.config.sistema_y === p.config.sistema_y && s.config.mpr_por_fy === p.config.mpr_por_fy && s.config.paso_estribos === p.config.paso_estribos) return;
  const st = useSeccionColumnaStore.getState(), vivo = st.activa && !esDelModelo(st.activa) && !st.pendiente[st.activa] ? st.activa : null;
  if (!Object.keys(sinModelo(st.resultados)).length) return;
  useSeccionColumnaStore.setState({ resultados: Object.fromEntries(Object.entries(st.resultados).filter(([k]) => esDelModelo(k))) });
  if (vivo) void st.calcular();
});

useColumnStore.subscribe((s, p) => {
  if (s.columnaActiva !== p.columnaActiva || s.disenos !== p.disenos || s.ediciones !== p.ediciones || s.pendiente !== p.pendiente || s.errores !== p.errores) useSeccionColumnaStore.getState().ligar();
});
