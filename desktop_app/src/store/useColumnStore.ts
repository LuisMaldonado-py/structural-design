import { create } from "zustand";
import { backend, modoBackend } from "../api/backend";
import type {
  Armado3DColumna, ConfiguracionColumnas, EdicionColumna, EstribosColumna, ResultadoColumna, ResumenColumna,
} from "../types/columnaDTO";
import type { EdicionLibre, LibreMotor, ResultadoLibre } from "../types/seccionColumnaDTO";
import { libreMotor, mismasBarras, seccionVigente, seccionesLibres } from "../lib/seccionColumna";
import type { Columna } from "../types/beamDTO";

/** Pestaña interna del panel «Columna». */
export type PestanaColumna = "pm" | "mxmy" | "cortante" | "elevacion" | "verificaciones";
/** Herramienta del editor de sección: seleccionar lo dibujado o agregar una pieza transversal. */
export type HerramientaSeccion = "seleccion" | "estribo" | "grapa" | "rombo";

const CONFIG_INICIAL: ConfiguracionColumnas = {
  sistema_x: "SPE", sistema_y: "SPE", fc: 210, fy: 4200, recubrimiento: 4, estribo: 'Ø3/8"', rho_inicial: 0.01,
  criterio_dc: "RADIAL", norma_diagrama: "E060", mpr_por_fy: false, magnificar_momentos: false, empalme: false, confinar_toda: false, compartir_armado: "no",
  tramos_pisos: [], pisos_tipicos: {}, secciones_uniformes: [], pisos_tipicos_columna: {}, h_viga_defecto: 0.5, paso_estribos: 2.5,
  rho_max_recomendada: 0.04,
};

/** Criterios fijos (ya no se eligen en Parámetros de columnas; un proyecto guardado puede traer otros): armado inicial
 *  desde ρ = 1 %, D/C radial, So y S cada 2.5 cm, viga de 0.50 m si no se conoce y sin confinar toda la altura. */
const CRITERIOS_FIJOS_COLUMNAS = { rho_inicial: 0.01, criterio_dc: "RADIAL", paso_estribos: 2.5, h_viga_defecto: 0.5, confinar_toda: false } as const;

/** Configuración que se usa: con los criterios fijos y siempre el Ø de la E.060 (9.3.2.2, por carga axial). */
export const configColumnasVigente = (c: ConfiguracionColumnas): ConfiguracionColumnas => {
  const f = { ...c, ...CRITERIOS_FIJOS_COLUMNAS, rho_max_recomendada: c.rho_max_recomendada ?? 0.04 };
  return { ...f, norma_diagrama: "E060" };
};

/** Estado a mostrar: la falta de refuerzo transversal va aparte de una falla de resistencia a flexocompresión. */
type EstadoDe = { id?: string; cumple: boolean; estado_global?: string; fallan?: string[]; falta_transversal?: string[] };

/** Estado sin contar las alertas ignoradas por el usuario. */
export function estadoEfectivo(q: EstadoDe): "cumple" | "falta_transversal" | "no_cumple" {
  if (q.cumple) return "cumple";
  const ign = q.id ? useColumnStore.getState().ignoradas[q.id] : undefined;
  if (!ign?.length || !q.fallan?.length) return q.estado_global === "falta_transversal" ? "falta_transversal" : "no_cumple";
  const vivas = q.fallan.filter((n) => !ign.includes(n));
  if (!vivas.length) return "cumple";
  return vivas.every((n) => q.falta_transversal?.includes(n)) ? "falta_transversal" : "no_cumple";
}

export const estadoColumna = (q: EstadoDe): { texto: string; clase: string } => {
  const e = estadoEfectivo(q);
  return e === "cumple" ? { texto: q.cumple ? "Cumple" : "Cumple (alertas ignoradas)", clase: q.cumple ? "text-[var(--sb-ok)]" : "text-[var(--sb-text-dim)]" }
    : e === "falta_transversal" ? { texto: "Falta refuerzo transversal", clase: "text-[var(--sb-label-orange)]" }
    : { texto: textoNoCumple(fallasVivas(q)), clase: "text-[var(--sb-fail)]" };
};

/** Verificaciones que fallan sin las alertas ignoradas. */
const fallasVivas = (q: EstadoDe): string[] => {
  const ign = q.id ? useColumnStore.getState().ignoradas[q.id] ?? [] : [];
  return (q.fallan ?? []).filter((n) => !ign.includes(n));
};

/** Familia de cada verificación de columnas (columnas/diseno.py, verificaciones) y su prioridad en el estado; las de
 *  placas (fallasPlaca) y vigas (estadoViga) ya llegan por familia: «flexión» de vigas va primero, como flexocompresión.
 *  Lo que no está aquí va al final, con su nombre y en su orden. */
const FAMILIAS_FALLA: [RegExp, string, number][] = [
  [/^flexi[oó]n$/i, "flexión", 0],
  [/^flexocompresión/i, "flexocompresión", 0], [/^(pandeo|esbeltez)/i, "esbeltez", 1], [/^cuantía \d/i, "cuantía", 2],
  [/^cortante/i, "cortante", 3], [/^nudo/i, "nudo", 4], [/^Ash\b/, "Ash", 5], [/^S(o)? colocado/, "separación de estribos", 5],
];
/** Los símbolos (Ash, So, S, hx) no pasan a minúscula. */
const SIMBOLO = /^(Ash|So|S|Lo|hx)\b/;

/** «No cumple: flexocompresión, cortante»: las dos primeras familias que fallan, sin repetir (P-Mx, P-My y biaxial son
 *  «flexocompresión»), por prioridad (flexión o flexocompresión, esbeltez, cuantía, cortante, nudo, resto); el mismo
 *  formato en columnas, placas (estadoPlaca) y vigas (estadoViga: «No cumple: flexión, cortante»). */
export const textoNoCumple = (fallas: string[]): string => {
  const familias = new Map<string, number>();
  fallas.forEach((n) => {
    const f = FAMILIAS_FALLA.find(([re]) => re.test(n));
    const t = f ? f[1] : SIMBOLO.test(n) ? n : n.charAt(0).toLowerCase() + n.slice(1);
    if (!familias.has(t)) familias.set(t, f ? f[2] : 5);
  });
  const orden = [...familias].sort((a, b) => a[1] - b[1]).map(([t]) => t);   // sort estable: el resto, en su orden
  return orden.length ? `No cumple: ${orden.slice(0, 2).join(", ")}${orden.length > 2 ? "…" : ""}` : "No cumple";
};

/** Pestaña donde se ve cada verificación. */
const PESTANA_ALERTA: [RegExp, PestanaColumna][] = [
  [/^Flexocompresión/, "pm"], [/^(Cortante|Nudo|Ash|So |S colocado|Longitud|Empalme|Separación de estribos|Zuncho)/, "elevacion"],
];

interface EstadoColumnas {
  config: ConfiguracionColumnas;
  columnaActiva: string | null;
  columnaHover: string | null;
  disenos: Record<string, ResultadoColumna>;
  resumen: Record<string, ResumenColumna>;
  armado3d: Record<string, Armado3DColumna>;
  errores: Record<string, string>;
  /** Armado y grapas editados por grupo de armado (compartido entre pisos según la configuración). */
  ediciones: Record<string, EdicionColumna>;
  /** Columnas con el armado cambiado y sin calcular: sus resultados son del armado anterior. */
  pendiente: Record<string, boolean>;
  historial: Record<string, { pasado: EdicionColumna[]; futuro: EdicionColumna[] }>;
  pestana: PestanaColumna;
  herramienta: HerramientaSeccion;
  /** Muestra la separación libre entre barras vecinas sobre la sección. */
  verSeparacion: boolean;
  /** Capa de visualización de la sección: «armado» (edición), «seccion» (limpia) o «cad» (como el plano de AutoCAD). */
  capaSeccion: CapaSeccion;
  setCapaSeccion: (c: CapaSeccion) => void;
  ocupado: boolean;
  /** Verificaciones que el usuario ignoró, por columna: siguen a la vista apagadas y ya no cuentan como error. */
  ignoradas: Record<string, string[]>;
  /** Verificación señalada en los dibujos. */
  alerta: string | null;

  inicializar: () => Promise<void>;
  reiniciar: () => void;
  setPestana: (p: PestanaColumna) => void;
  setHerramienta: (h: HerramientaSeccion) => void;
  toggleSeparacion: () => void;
  setHover: (id: string | null) => void;
  alternarIgnorada: (id: string, nombre: string) => void;
  /** Señala la verificación en los dibujos y abre la pestaña donde se ve; otra vez, la apaga. */
  setAlerta: (nombre: string | null) => void;
  /** Distribución de estribos del grupo (sin argumento, vuelve a la propuesta) y recalcula la columna. */
  editarEstribos: (e?: EstribosColumna) => Promise<void>;
  seleccionar: (id: string) => Promise<ResultadoColumna | undefined>;
  disenarTodas: (nivel?: string) => Promise<string>;
  editar: (e: EdicionColumna) => Promise<void>;
  /** Sección no típica («P»): cambia lo editado de su grupo, con historial (sin argumento, vuelve a la propuesta). Con otras
   *  barras espera «Calcular»; si no, se rehace sola. */
  editarLibre: (e?: EdicionLibre) => void;
  /** Calcula la columna activa con el armado editado y verifica las demás de su grupo; devuelve el resumen. */
  calcular: () => Promise<string>;
  /**
   * Recalcula, con su edición vigente, cada grupo de armado que tenga columnas pendientes (armado cambiado sin
   * «Calcular»), para que el plano de AutoCAD salga con lo que se ve en pantalla. Devuelve cuántas columnas recalculó.
   */
  calcularPendientes: () => Promise<number>;
  /** Genera la superficie de la columna activa si aún no se generó (pestañas 3D y Mx-My, memoria). */
  completar: () => Promise<void>;
  restablecer: () => Promise<void>;
  /** Propone estribos complementarios y grapas para el armado vigente (soporte lateral, Ash y cortante) y calcula. */
  proponerTransversal: () => Promise<string>;
  deshacer: () => Promise<void>;
  rehacer: () => Promise<void>;
  aplicarConfig: (c: ConfiguracionColumnas) => Promise<void>;
  /** Rediseña solo la columna activa (y las de su grupo de armado) con la configuración actual. */
  redisenarActiva: () => Promise<void>;
  /**
   * Pisos donde la columna activa lleva el mismo armado (incluye el suyo): pasa a ser la columna patrón de esos pisos.
   * Se quitan de sus grupos anteriores; los demás grupos marcados siguen igual.
   */
  marcarPisosTipicos: (niveles: string[]) => Promise<string>;
}

const sinClave = <T,>(r: Record<string, T>, k: string): Record<string, T> => Object.fromEntries(Object.entries(r).filter(([q]) => q !== k));

const resumenDe = (r: ResultadoColumna): ResumenColumna => ({
  id: r.id, label: r.label, nivel: r.nivel, cumple: r.cumple, dc_max: r.estado.dc_max, dc_flexion: r.estado.dc_flexion,
  dc_corte: r.estado.dc_corte, texto_acero: r.seccion.texto_acero, designacion: r.seccion.designacion,
  estribos: r.estado.estribos, rho: r.seccion.rho, grupo_armado: r.grupo_armado, extremo: r.extremo,
  // El juego del rótulo de estribos, como columnas_engine.resumen_columna
  n_grapas: r.seccion.piezas.filter((p) => p.tipo === "G").length,
  n_estribos: r.seccion.piezas.filter((p) => p.tipo !== "G").length,
  estado_global: r.estado_global, falta_transversal: r.falta_transversal, fallan: r.fallan, completo: r.completo,
});

/** Refuerzo 3D a partir del resultado completo (igual que columnas_engine.armado_3d). */
export const armado3DDe = (r: ResultadoColumna): Armado3DColumna => ({
  id: r.id, label: r.label, nivel: r.nivel, x: r.x, y: r.y, angulo: r.angulo, hn: r.hn, h_viga: r.h_viga, cumple: r.cumple,
  barras: r.seccion.barras.map((b) => [b.x, b.y, b.db]),
  piezas: r.seccion.piezas.map((p) => ({ db: p.db, cerrada: p.cerrada, tipo: p.tipo, puntos: p.puntos })),
  piezas_nudo: r.seccion.piezas.flatMap((p, i) => (r.confinamiento.nudo_completo || ["E", "C", "Z"].includes(p.tipo) ? [i] : [])),
  posiciones: r.confinamiento.posiciones, posiciones_nudo: r.confinamiento.posiciones_nudo,
  zuncho: r.confinamiento.zuncho, So: r.confinamiento.So,
});

export type CapaSeccion = "armado" | "cad";
/** Capa con la que se abre la sección: ARMADO (la de trabajo); AUTOCAD se elige en el panel. */
function capaInicial(): CapaSeccion {
  return "armado";
}

/** Memoria de la columna activa: antes completa el diseño con la superficie P-Mx-My (verificación biaxial radial). Es
 *  la única entrada a la memoria: menú Archivo, menú Diseño, barra principal y barra de la columna. */
export async function abrirMemoriaColumna(): Promise<void> {
  await useColumnStore.getState().completar();
  const { useBeamStore } = await import("./useBeamStore"), { columnaActiva: id, disenos } = useColumnStore.getState();
  useBeamStore.getState().abrirModal(id && disenos[id]?.libre ? "memoria_seccion_columna" : "memoria_columna");
}

export const useColumnStore = create<EstadoColumnas>((set, get) => {
  /** Modelo abierto: lo que termine de calcularse para el anterior no se guarda en este. */
  let modelo = 0;
  const OTRO_MODELO = "Se abrió otro modelo: el diseño anterior se interrumpió.";
  /** Respuesta del motor, o nada si mientras tanto se abrió otro modelo (tampoco su error). */
  const delModelo = async <T,>(pedido: Promise<T>): Promise<T | undefined> => {
    const m = modelo;
    try {
      const r = await pedido;
      return m === modelo ? r : undefined;
    } catch (e) {
      if (m === modelo) throw e;
      return undefined;
    }
  };
  /** Columnas de sección no típica («P»): el motor recibe su acero de la app (importación diferida: ese store lee este). */
  const columnasP = async (): Promise<Columna[]> =>
    ((await import("./useBeamStore")).useBeamStore.getState().edificio?.columnas ?? []).filter((c) => c.forma === "P" && (c.contorno?.length ?? 0) >= 3);
  /** Diseño de una columna con la edición de su grupo; en una «P», con esa sección o las propuestas. */
  const pedir = async (id: string, ed: EdicionColumna | undefined, completo: boolean): Promise<ResultadoColumna | undefined> => {
    const m = modelo, config = get().config, col = (await columnasP()).find((c) => c.id === id);
    if (m !== modelo) return undefined;
    if (!col) return delModelo(backend.disenarColumna(id, config, ed, completo));
    const secciones = seccionesLibres(col.contorno!, config, ed?.libre), propia = !!ed?.libre && !ed.libre.auto;
    const r = await delModelo(backend.disenarColumna(id, config, undefined, true, libreMotor(secciones, ed?.libre)));
    if (!r?.libre) return r;
    const seccion = secciones[r.libre.elegida] ?? secciones[0];
    // La propuesta se recuerda al editar: volver a ella se dibuja al instante
    return { ...r, libre: { ...r.libre, seccion, propuesta: propia ? get().disenos[id]?.libre?.propuesta : seccion, edicion: ed?.libre, config } };
  };
  /** El acero de las «P» para diseñar varias: las propuestas por columna y lo editado por grupo. */
  const libresDe = async (f: { nivel?: string; grupo?: string } = {}): Promise<Record<string, LibreMotor> | undefined> => {
    const m = modelo, cols = await columnasP(), { config, ediciones } = get();
    if (m !== modelo || !cols.length) return undefined;
    const editadas = Object.entries(ediciones).filter(([g, e]) => e.libre && (!f.grupo || f.grupo === g));
    const propuestas = f.grupo && editadas.length ? [] : cols.filter((c) => !f.nivel || (c.nivel ?? f.nivel) === f.nivel);
    return {
      ...Object.fromEntries(propuestas.map((c) => [c.id, libreMotor(seccionesLibres(c.contorno!, config))])),
      ...Object.fromEntries(editadas.map(([g, e]) => [g, libreMotor(seccionesLibres(e.libre!.seccion.contorno, config, e.libre), e.libre)])),
    };
  };

  /** Rediseña la columna activa con la edición de su grupo (las demás del grupo se marcan pendientes). */
  const redisenarActiva = async (completo = true): Promise<void> => {
    const { columnaActiva: id, disenos, ediciones } = get();
    if (!id) return;
    const g = disenos[id]?.grupo_armado, m = modelo;
    set({ ocupado: true });
    try {
      const r = await pedir(id, g ? ediciones[g] : undefined, completo);
      if (!r) return;
      if (r.libre && (get().config !== r.libre.config || get().ediciones[r.grupo_armado]?.libre !== r.libre.edicion)) return;   // se siguió editando: ya no vale
      // Las columnas del mismo grupo comparten armado: su diseño anterior ya no vale
      const otros = Object.values(get().disenos).filter((d) => d.grupo_armado === g && d.id !== id).map((d) => d.id);
      set((s) => {
        const dis = { ...s.disenos, [id]: r };
        otros.forEach((k) => delete dis[k]);
        const pendiente = { ...s.pendiente };
        delete pendiente[id];
        return { disenos: dis, pendiente, resumen: { ...s.resumen, [id]: resumenDe(r) }, armado3d: { ...s.armado3d, [id]: armado3DDe(r) } };
      });
    } finally {
      if (m === modelo) set({ ocupado: false });
    }
  };

  /** Grupos de «P» ya armados en todas sus columnas, con qué parámetros y edición. */
  const armadosP = new Map<string, { config: ConfiguracionColumnas; ed?: EdicionLibre }>();
  /** El armado de una columna vale para todo su grupo (pisos típicos, sección uniforme): las que no lo tienen, o tienen otro,
   *  también lo llevan en el 3D, como en vigas, cada una verificada con sus fuerzas. Sin esperarlo: el panel ya está abierto.
   *  `editado`: se rehacen todas. */
  const armarGrupo = async (r: ResultadoColumna, editado = false): Promise<void> => {
    // La cantidad de estribos cambia con la altura de cada piso: se compara el acero, el diámetro y las separaciones
    const armado = (q?: { texto_acero: string; estribos: string }) => q && `${q.texto_acero}|${q.estribos.replace(/\d+@/g, "@")}`, suyo = armado(resumenDe(r));
    const falta = (id: string) => id !== r.id && (editado || !get().armado3d[id] || armado(get().resumen[id]) !== suyo);
    const { config, ediciones } = get();
    if (r.libre && !r.patron) {
      // En una «P» el motor no trae los miembros del grupo: se rehace una vez por edición
      const g = r.grupo_armado, hecho = armadosP.get(g);
      if (g === r.id || (hecho?.config === config && hecho.ed === r.libre.edicion)) return;
      armadosP.set(g, { config, ed: r.libre.edicion });
    } else if (!r.patron?.miembros.some((q) => falta(q.id))) return;
    // Las de confinamiento de albañilería las diseña E.070 (importación diferida, como en «Diseñar todas»)
    const confinamiento = (await import("./useAlbanileriaStore")).idsConfinamiento();
    if (r.patron && !r.patron.miembros.some((q) => falta(q.id) && !confinamiento.has(q.id))) return;
    const olvidar = (): void => { if (r.libre) armadosP.delete(r.grupo_armado); };      // no se guardó: se vuelve a pedir al abrir otra del grupo
    let d;
    try {
      d = await delModelo(backend.disenarColumnas(config, ediciones, undefined, r.grupo_armado, [...confinamiento], r.libre && await libresDe({ grupo: r.grupo_armado })));
    } catch (e) { olvidar(); throw e; }
    const cambio = r.libre ? get().ediciones[r.grupo_armado] !== ediciones[r.grupo_armado] : get().ediciones !== ediciones;
    if (!d || get().config !== config || cambio) { olvidar(); return; }                  // ya cambió: ese armado no vale
    const faltan = d.resumen.filter((q) => (r.libre ? q.id !== r.id : falta(q.id)));
    set((s) => ({
      resumen: { ...s.resumen, ...Object.fromEntries(faltan.map((q) => [q.id, q])) },
      armado3d: { ...s.armado3d, ...Object.fromEntries(faltan.filter((q) => d.armado3d[q.id]).map((q) => [q.id, d.armado3d[q.id]])) },
    }));
  };

  /** Cada cambio del armado solo redibuja la sección; los cálculos pesados esperan al botón «Calcular». */
  const previsualizar = async (): Promise<void> => {
    const { columnaActiva: id, disenos, config, ediciones } = get();
    const r = id ? disenos[id] : undefined;
    if (!id || !r) return;
    const p = await delModelo(backend.seccionColumna(id, config, ediciones[r.grupo_armado]));
    if (!p) return;
    set((s) => ({ disenos: { ...s.disenos, [id]: { ...s.disenos[id], ...p } }, pendiente: { ...s.pendiente, [id]: true } }));
  };

  const conHistorial = (g: string, nueva: EdicionColumna) => {
    const { historial, ediciones } = get();
    const h = historial[g] ?? { pasado: [], futuro: [] };
    return {
      ediciones: { ...ediciones, [g]: nueva },
      historial: { ...historial, [g]: { pasado: [...h.pasado, ediciones[g] ?? {}].slice(-50), futuro: [] } },
    };
  };

  const grupoActivo = (): string | null => {
    const { columnaActiva: id, disenos } = get();
    return id ? disenos[id]?.grupo_armado ?? null : null;
  };

  /** La «P» activa con su último resultado y la edición vigente de su grupo. */
  const libreActiva = (): { id: string; g: string; r: ResultadoColumna; q: ResultadoLibre; ed?: EdicionLibre } | null => {
    const { columnaActiva: id, disenos, ediciones } = get(), r = id ? disenos[id] : undefined;
    return id && r?.libre ? { id, g: r.grupo_armado, r, q: r.libre, ed: ediciones[r.grupo_armado]?.libre } : null;
  };
  let enCurso: Promise<string> | null = null;
  /** Calcula la «P» activa y su grupo hasta que el resultado sea de lo último editado: se puede seguir editando mientras tanto. */
  const calcularP = (base: () => Promise<string>): Promise<string> => {
    enCurso ??= (async () => {
      const m = modelo;
      try {
        for (;;) {
          const a = libreActiva();
          if (!a) return "";
          try {
            const texto = await base();
            if (m !== modelo) return "";
            // Se abrió otra con lo último sin calcular: queda pendiente (el plano lo rehace)
            const quedo = get().columnaActiva !== a.id && get().disenos[a.id]?.libre?.edicion !== get().ediciones[a.g]?.libre;
            set((s) => ({ errores: sinClave(s.errores, a.id), ...(quedo ? { pendiente: { ...s.pendiente, [a.id]: true } } : {}) }));
            const b = libreActiva();
            if (!b || get().pendiente[b.id] || b.q.edicion === b.ed) {
              // La barra de estado dice lo mismo que el panel, también cuando se rehizo sola
              if (texto) void import("./useBeamStore").then(({ useBeamStore }) => { if (m === modelo && get().columnaActiva === a.id) useBeamStore.getState().setMensaje(texto); });
              return texto;
            }
          } catch (e) {
            // Sin resultado: el anterior ya no corresponde
            if (m === modelo) set((s) => ({ pendiente: { ...s.pendiente, [a.id]: true }, errores: { ...s.errores, [a.id]: e instanceof Error ? e.message : String(e) } }));
            return "";
          }
        }
      } finally {
        enCurso = null;
      }
    })();
    return enCurso;
  };
  /** Deja `libre` como la edición del grupo (sin ella, la propuesta). */
  const conEdicionP = (ediciones: Record<string, EdicionColumna>, g: string, libre?: EdicionLibre): Record<string, EdicionColumna> =>
    (libre ? { ...ediciones, [g]: { libre } } : sinClave(ediciones, g));
  /** Tras cambiar lo editado: otras barras cambian el diagrama y esperan «Calcular»; estribos, separación, hn y cargas se rehacen solos. */
  const trasEditarP = (): void => {
    const a = libreActiva();
    if (!a) return;
    const otraConfig = a.q.config !== get().config, igual = a.q.edicion === a.ed && !otraConfig;
    const espera = !igual && (!mismasBarras(seccionVigente(a.q, a.ed), a.q.seccion) || (otraConfig && !!get().pendiente[a.id]));
    set((s) => ({ pendiente: { ...s.pendiente, [a.id]: espera }, errores: sinClave(s.errores, a.id) }));
    if (!igual && !espera) void calcularP(calcularBase);
  };

  const calcularBase = async (): Promise<string> => {
    const m = modelo, id = get().columnaActiva;      // la que se calcula, aunque mientras tanto se abra otra
    await redisenarActiva();
    if (m !== modelo) return "";
    const { disenos, config, ediciones } = get();
    const g = id ? disenos[id]?.grupo_armado : undefined;
    const r = id ? disenos[id] : undefined;
    if (!id || !g || !r) return "";
    if (r.libre && r.libre.edicion !== ediciones[g]?.libre) return "";      // se siguió editando
    if (g === id) return `${r.label}: D/C ${r.estado.dc_max.toFixed(2)} · ${estadoColumna(r).texto}`;
    // Armado compartido: cada columna del grupo se verifica con sus fuerzas y su orientación
    set({ ocupado: true });
    try {
      if (r.libre) armadosP.set(g, { config, ed: r.libre.edicion });
      const libres = r.libre && await libresDe({ grupo: g });
      if (m !== modelo) return "";
      const d = await delModelo(backend.disenarColumnas(config, ediciones, undefined, g, [], libres));
      if (!d || (r.libre && get().ediciones[g]?.libre !== r.libre.edicion)) return "";
      const resumen = Object.fromEntries(d.resumen.map((q) => [q.id, q]));
      set((s) => ({ resumen: { ...s.resumen, ...resumen }, armado3d: { ...s.armado3d, ...d.armado3d } }));
      if (!d.resumen.length) return "";
      const peor = d.resumen.reduce((a, b) => (b.dc_flexion > a.dc_flexion ? b : a));
      const noResisten = d.resumen.filter((q) => q.dc_flexion > 1).length;
      return `Grupo de ${d.resumen.length} columnas con el mismo armado: D/C de flexocompresión máximo ${peor.dc_flexion.toFixed(2)} en ${peor.label} (${peor.nivel})` +
        (noResisten ? ` · ${noResisten} no resisten` : "");
    } finally {
      if (m === modelo) set({ ocupado: false });
    }
  };

  return {
    config: CONFIG_INICIAL,
    columnaActiva: null,
    columnaHover: null,
    disenos: {},
    resumen: {},
    armado3d: {},
    errores: {},
    ediciones: {},
    pendiente: {},
    historial: {},
    pestana: "pm",
    herramienta: "seleccion",
    verSeparacion: false,
    capaSeccion: capaInicial(),
    ocupado: false,
    ignoradas: {},
    alerta: null,

    inicializar: async () => {
      try {
        const c = await backend.configColumnasDefault();
        set({ config: configColumnasVigente({ ...CONFIG_INICIAL, ...c }) });
      } catch { /* demo sin snapshot de columnas: valores iniciales */ }
    },
    reiniciar: () => {
      modelo++;
      armadosP.clear();
      set({ columnaActiva: null, columnaHover: null, disenos: {}, resumen: {}, armado3d: {}, errores: {}, ediciones: {}, pendiente: {}, historial: {}, ignoradas: {}, alerta: null, ocupado: false });
    },
    setPestana: (pestana) => set({ pestana }),
    setHerramienta: (herramienta) => set({ herramienta }),
    toggleSeparacion: () => set((s) => ({ verSeparacion: !s.verSeparacion })),
    setCapaSeccion: (capaSeccion) => {
      set({ capaSeccion });
    },
    setHover: (columnaHover) => set({ columnaHover }),
    alternarIgnorada: (id, nombre) => set((s) => {
      const lista = s.ignoradas[id] ?? [];
      return { ignoradas: { ...s.ignoradas, [id]: lista.includes(nombre) ? lista.filter((q) => q !== nombre) : [...lista, nombre] } };
    }),
    setAlerta: (nombre) => set((s) => {
      if (!nombre || s.alerta === nombre) return { alerta: null };
      const destino = PESTANA_ALERTA.find(([p]) => p.test(nombre))?.[1];
      return { alerta: nombre, pestana: destino ?? s.pestana };
    }),
    editarEstribos: async (e) => {
      const g = grupoActivo();
      if (!g) return;
      if (modoBackend() !== "electron") throw new Error("Editar los estribos de columnas requiere la app de escritorio (motor Python).");
      const id = get().columnaActiva;
      const r = id ? get().disenos[id] : undefined;
      const { ediciones, historial } = get();
      set(conHistorial(g, { armado: r?.seccion.armado, adicionales: r?.adicionales, ...(ediciones[g] ?? {}), estribos: e }));
      try {
        await redisenarActiva(r?.completo !== false);
        const nuevo = id ? get().disenos[id] : undefined;
        if (nuevo) void armarGrupo(nuevo, true).catch(() => undefined);
      } catch (err) {
        set({ ediciones, historial });
        throw err;
      }
    },

    seleccionar: async (id) => {
      set({ columnaActiva: id, alerta: null });
      const previo = get().disenos[id];
      // Una «P» cuyo grupo se editó desde otra columna se rediseña con lo último
      const alDia = !previo?.libre || get().pendiente[id] || previo.libre.edicion === get().ediciones[previo.grupo_armado]?.libre;
      if (previo && alDia) return previo;
      if (previo) set((s) => ({ disenos: sinClave(s.disenos, id) }));
      const m = modelo;
      set({ ocupado: true });
      try {
        // el grupo se conoce tras el primer diseño; si ya hay una edición de ese grupo se rediseña con ella
        // Al abrirla no se genera la superficie, salvo que «Diseñar todas» ya la haya verificado con ella
        const completo = get().resumen[id]?.completo === true;
        const suya = get().ediciones[previo?.grupo_armado ?? get().resumen[id]?.grupo_armado ?? ""], conocida = suya?.libre ? suya : undefined;
        // Una «P» con una edición que el motor no acepta se abre con la propuesta y lo editado a la vista, para corregirlo
        let fallo = "";
        const texto = (e: unknown): string => (e instanceof Error ? e.message : String(e));
        let r = conocida ? await pedir(id, conocida, completo).catch((e: unknown) => { fallo = texto(e); return pedir(id, undefined, completo); }) : await pedir(id, undefined, completo);
        const ed = r && get().ediciones[r.grupo_armado], base = r;
        if (r && !fallo && ed !== conocida && modoBackend() === "electron") r = await pedir(id, ed, completo).catch((e: unknown) => { if (!base?.libre) throw e; fallo = texto(e); return base; });
        if (!r) return undefined;
        const nuevo = r;
        if (fallo) {
          set((s) => ({ disenos: { ...s.disenos, [id]: nuevo }, pendiente: { ...s.pendiente, [id]: true }, errores: { ...s.errores, [id]: fallo } }));
          return nuevo;
        }
        set((s) => ({
          disenos: { ...s.disenos, [id]: nuevo }, resumen: { ...s.resumen, [id]: resumenDe(nuevo) }, armado3d: { ...s.armado3d, [id]: armado3DDe(nuevo) },
          ...(nuevo.libre ? { pendiente: { ...s.pendiente, [id]: false }, errores: sinClave(s.errores, id) } : {}),
        }));
        void armarGrupo(nuevo).catch(() => undefined);
        return nuevo;
      } catch (e) {
        set((s) => ({ errores: { ...s.errores, [id]: e instanceof Error ? e.message : String(e) } }));
        throw e;
      } finally {
        if (m === modelo) set({ ocupado: false });
      }
    },

    disenarTodas: async (nivel) => {
      if (get().ocupado) return "Ya se están diseñando columnas.";
      const m = modelo;
      set({ ocupado: true });
      try {
        // Las de confinamiento de albañilería las diseña E.070: aquí no se diseñan y se quita su diseño anterior
        // (importación diferida: el store de albañilería lee este al cargar)
        const confinamiento = (await import("./useAlbanileriaStore")).idsConfinamiento();
        const libres = await libresDe({ nivel });
        if (m !== modelo) return "";
        const d = await delModelo(backend.disenarColumnas(get().config, get().ediciones, nivel, undefined, [...confinamiento], libres));
        if (!d) return "";
        const resumen = Object.fromEntries(d.resumen.map((r) => [r.id, r]));
        // Los resultados en caché de las columnas recalculadas ya no valen: el panel activo se vuelve a pedir
        const activa = get().columnaActiva;
        set((s) => {
          const disenos = { ...s.disenos }, pendiente = { ...s.pendiente }, res = { ...s.resumen, ...resumen }, a3 = { ...s.armado3d, ...d.armado3d };
          d.resumen.forEach((r) => { delete disenos[r.id]; delete pendiente[r.id]; });
          confinamiento.forEach((id) => { delete disenos[id]; delete pendiente[id]; delete res[id]; delete a3[id]; });
          Object.keys(d.errores).forEach((id) => { delete res[id]; delete a3[id]; });      // sin diseño: el anterior ya no vale
          return { disenos, pendiente, resumen: res, armado3d: a3, errores: d.errores };
        });
        if (activa && resumen[activa]) await get().seleccionar(activa);
        if (m !== modelo) return "";
        const faltan = d.resumen.filter((r) => r.estado_global === "falta_transversal").length;
        const fallan = d.resumen.filter((r) => !r.cumple && r.estado_global !== "falta_transversal").length;
        const nErr = Object.keys(d.errores).length;
        return `${d.resumen.length} columnas diseñadas${nivel ? ` en ${nivel}` : ""}: ${d.resumen.length - fallan - faltan} cumplen, ` +
          `${faltan} con falta de refuerzo transversal, ${fallan} no cumplen` +
          (nErr ? ` · ${nErr} sin diseñar (${Object.values(d.errores)[0]})` : "") +
          (confinamiento.size ? " · sin las de confinamiento (E.070)" : "");
      } finally {
        if (m === modelo) set({ ocupado: false });
      }
    },

    editar: async (e) => {
      const g = grupoActivo();
      if (!g) return;
      if (modoBackend() !== "electron") throw new Error("Editar el armado de columnas requiere la app de escritorio (motor Python).");
      const id = get().columnaActiva;
      const armado = id ? get().disenos[id]?.seccion.armado : undefined;
      const { ediciones, historial } = get();
      set(conHistorial(g, { armado, adicionales: id ? get().disenos[id]?.adicionales : undefined, ...(ediciones[g] ?? {}), ...e }));
      try {
        await previsualizar();
      } catch (err) {
        // Armado que el motor no acepta: se descarta para que la sección siga como estaba
        set({ ediciones, historial });
        throw err;
      }
    },

    completar: async () => {
      const { columnaActiva: id, disenos, ocupado } = get();
      if (id && disenos[id]?.completo === false && !ocupado) await redisenarActiva(true);
    },

    calcular: async () => {
      if (!libreActiva()) return calcularBase();
      await enCurso;
      return calcularP(calcularBase);
    },

    editarLibre: (e) => {
      const a = libreActiva();
      if (!a) return;
      set((s) => { const h = conHistorial(a.g, {}); return { ...h, ediciones: conEdicionP(s.ediciones, a.g, e) }; });
      trasEditarP();
    },

    calcularPendientes: async () => {
      await enCurso;
      const { pendiente, disenos, resumen } = get();
      const ids = Object.keys(pendiente).filter((k) => pendiente[k]);
      // Todo el grupo comparte el armado editado: sus demás columnas también quedaron con el armado anterior
      const grupos = [...new Set(ids.map((k) => disenos[k]?.grupo_armado ?? resumen[k]?.grupo_armado).filter((g): g is string => !!g))];
      if (!grupos.length) return 0;
      const activa = get().columnaActiva, m = modelo;
      let n = 0;
      set({ ocupado: true });
      try {
        for (const g of grupos) {
          const libres = await libresDe({ grupo: g });
          if (m !== modelo) throw new Error(OTRO_MODELO);
          const d = await delModelo(backend.disenarColumnas(get().config, get().ediciones, undefined, g, [], libres));
          if (!d) throw new Error(OTRO_MODELO);
          n += d.resumen.length;
          set((s) => {
            const dis = { ...s.disenos }, pend = { ...s.pendiente };
            d.resumen.forEach((r) => { delete dis[r.id]; delete pend[r.id]; });
            return {
              disenos: dis, pendiente: pend, errores: { ...s.errores, ...d.errores },
              resumen: { ...s.resumen, ...Object.fromEntries(d.resumen.map((r) => [r.id, r])) },
              armado3d: { ...s.armado3d, ...d.armado3d },
            };
          });
          // Una «P» con lo editado sin poder calcularse no se dibuja con el armado anterior
          const mal = libres && Object.keys(libres).length ? Object.entries(d.errores)[0] : undefined;
          if (mal) { const q = disenos[mal[0]] ?? resumen[mal[0]]; throw new Error(`${q ? `${q.label} (${q.nivel}): ` : ""}${mal[1]}`); }
        }
      } finally {
        if (m === modelo) set({ ocupado: false });
      }
      // El panel activo se vuelve a pedir con el resultado nuevo
      if (activa && !get().disenos[activa]) await get().seleccionar(activa);
      return n;
    },

    proponerTransversal: async () => {
      const { columnaActiva: id, disenos, config, ediciones } = get();
      const r = id ? disenos[id] : undefined;
      if (!id || !r) return "";
      const g = r.grupo_armado ?? id;
      const armado = ediciones[g]?.armado ?? r.seccion.armado, m = modelo;
      set({ ocupado: true });
      let p: Awaited<ReturnType<typeof backend.proponerTransversalColumna>> | undefined;
      try {
        p = await delModelo(backend.proponerTransversalColumna(id, config, armado, ediciones[g]?.estribos));
      } finally {
        if (m === modelo) set({ ocupado: false });
      }
      if (!p) return "";
      await get().editar({ armado: p.armado ?? armado, adicionales: p.adicionales });
      if (m !== modelo) return "";
      await get().calcular();
      if (m !== modelo) return "";
      const nE = p.adicionales.filter((a) => a.tipo === "Estribo").length, nG = p.adicionales.length - nE;
      const piezas = [nE ? `${nE} estribo${nE > 1 ? "s" : ""} complementario${nE > 1 ? "s" : ""}` : "", nG ? `${nG} grapa${nG > 1 ? "s" : ""}` : ""].filter(Boolean).join(" + ") || "sin piezas adicionales";
      return `${r.label}: ${piezas}${p.armado ? ` · estribo ${p.armado.estribo}` : ""}` +
        (p.faltan.length ? ` · aún falta en ${p.faltan.join(" y ")}: reduzca So o aumente el estribo` : " · cumple soporte lateral, Ash y cortante");
    },

    redisenarActiva: async () => {
      const id = get().columnaActiva;
      if (!id) return;
      const g = get().disenos[id]?.grupo_armado;
      const ids = new Set([id, ...Object.values(get().disenos).filter((d) => g && d.grupo_armado === g).map((d) => d.id)]);
      const quitar = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => !ids.has(k)));
      set((s) => ({ disenos: quitar(s.disenos), pendiente: quitar(s.pendiente), errores: quitar(s.errores) }));
      await get().seleccionar(id);
    },

    restablecer: async () => {
      const a = libreActiva();
      if (a) {      // vuelve al acero propuesto; las cargas y hn escritos siguen
        if (!a.ed || a.ed.auto) return;
        const libre: EdicionLibre | undefined = a.ed.ajustes ? { seccion: seccionVigente(a.q), auto: true, ajustes: a.ed.ajustes } : undefined;
        set((s) => ({ ...conHistorial(a.g, {}), ediciones: conEdicionP(s.ediciones, a.g, libre), pendiente: { ...s.pendiente, [a.id]: true } }));
        return;
      }
      const g = grupoActivo();
      if (!g || !get().ediciones[g]) return;
      const ed = { ...get().ediciones };
      delete ed[g];
      set({ ...conHistorial(g, {}), ediciones: ed });
      await previsualizar();
    },

    deshacer: async () => {
      const g = grupoActivo();
      const h = g ? get().historial[g] : undefined;
      if (!g || !h?.pasado.length) return;
      const previo = h.pasado[h.pasado.length - 1], esP = !!libreActiva();
      set((s) => ({
        ediciones: esP ? conEdicionP(s.ediciones, g, previo.libre) : { ...s.ediciones, [g]: previo },
        historial: { ...s.historial, [g]: { pasado: h.pasado.slice(0, -1), futuro: [s.ediciones[g] ?? {}, ...h.futuro] } },
      }));
      if (esP) trasEditarP(); else await previsualizar();
    },

    rehacer: async () => {
      const g = grupoActivo();
      const h = g ? get().historial[g] : undefined;
      if (!g || !h?.futuro.length) return;
      const sig = h.futuro[0], esP = !!libreActiva();
      set((s) => ({
        ediciones: esP ? conEdicionP(s.ediciones, g, sig.libre) : { ...s.ediciones, [g]: sig },
        historial: { ...s.historial, [g]: { pasado: [...h.pasado, s.ediciones[g] ?? {}], futuro: h.futuro.slice(1) } },
      }));
      if (esP) trasEditarP(); else await previsualizar();
    },

    aplicarConfig: async (cfg) => {
      const config = configColumnasVigente(cfg);
      set({ config, disenos: {}, resumen: {}, armado3d: {}, errores: {}, pendiente: {} });
      const id = get().columnaActiva;
      if (id) await get().seleccionar(id);
    },

    marcarPisosTipicos: async (niveles) => {
      const { columnaActiva: id, disenos, config } = get();
      const r = id ? disenos[id] : undefined;
      if (!r) return "";
      if (modoBackend() !== "electron") throw new Error("Agrupar pisos típicos requiere la app de escritorio (motor Python).");
      const clave = r.agrupador_pisos ?? r.label;
      const marcados = [...new Set([r.nivel, ...niveles])];
      const todos = { ...(config.pisos_tipicos_columna ?? {}) };
      // Un piso queda en un solo grupo: se quita de los anteriores (los que quedan vacíos se descartan)
      const grupos = (todos[clave] ?? []).map((g) => g.filter((n) => !marcados.includes(n))).filter((g) => g.length > 0);
      grupos.push(marcados);
      todos[clave] = grupos;
      const antes = get().ediciones, previa = r.libre ? antes[r.grupo_armado]?.libre : undefined;
      await get().aplicarConfig({ ...config, pisos_tipicos_columna: todos });
      const nueva = get().disenos[r.id];
      if (nueva?.libre) {      // la sección editada de la patrón y las cargas y hn escritos de sus pisos pasan al grupo nuevo
        const g2 = nueva.grupo_armado, suyas = new Set((await columnasP()).filter((c) => c.label === r.label && marcados.includes(c.nivel ?? "")).map((c) => c.id));
        const ajustes = Object.fromEntries(Object.values(antes).flatMap((e) => Object.entries(e.libre?.ajustes ?? {})).filter(([k]) => suyas.has(k)));
        const { ajustes: _, ...base } = previa ?? { seccion: nueva.libre.seccion, auto: true };
        if (!base.auto || Object.keys(ajustes).length) {
          set((s) => ({ ediciones: conEdicionP(sinClave(s.ediciones, r.grupo_armado), g2, { ...base, ...(Object.keys(ajustes).length ? { ajustes } : {}) }) }));
          await get().calcular();
        }
      }
      return marcados.length > 1
        ? `${r.label} (${r.nivel}) es la columna patrón de ${marcados.length} pisos: ${marcados.join(", ")}. Se verifica con las fuerzas de todos ellos.`
        : `${r.label} (${r.nivel}) lleva su propio armado.`;
    },
  };
});
