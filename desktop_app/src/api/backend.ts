// Acceso al motor motor. En Electron se usa el proceso Python (IPC por stdin/stdout);
// en el navegador (npm run dev) se usan los JSON precalculados de public/demo (config por defecto).

import type {
  ArmadoFijo, CasosEtabs, ConfigProyecto, ConfiguracionArmado, Edificio, EstilosCad, OpcionesImportar, PayloadDiseno, ResumenDisenoViga,
  SistemaEstructural,
} from "../types/beamDTO";
import type { ArmadoSeccion, ConfiguracionColumnas, DisenoColumnas, EdicionColumna, ElementoAdicional, EstribosColumna, ResultadoColumna } from "../types/columnaDTO";
import type { DatosSeccionColumna, LibreMotor, P2, ResultadoSeccionColumna, SeccionColumnaMotor } from "../types/seccionColumnaDTO";
import type { CargaMuro, CurvaMC, MaterialesMuro, OpcionesArmadoMuro, OpcionesMuro, PierLista, ResultadoMuro, SeccionMuro, VigaPerpendicular } from "../types/muroDTO";
import type { DetalleTipico, PlanoMuro } from "../lib/planoMuro";
import { amplificaAlbanileria } from "../lib/sistemaProyecto";
import { H_MAX_VIGA_CHATA } from "../lib/sistemaViga";
import type { ConfiguracionCimentacion, ModeloCimentacionMotor, ResultadoCimentacion, ResumenMurosDiscretizados } from "../types/cimentacionDTO";
import type { ConfiguracionLosas, ModeloLosasMotor, PlanoCadDatos, ResultadoLosas } from "../types/losaDTO";
import type { ParamsAlbanileria, ResultadoAlbanileria } from "../types/albanileriaDTO";
import type { ParamsEscaleras, ResultadoEscaleras } from "../types/escaleraDTO";
export type { ResultadoColumna };

interface PuenteElectron {
  isElectron: true;
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  guardarArchivo?: (nombre: string, contenido: string, filtro: { nombre: string; extensiones: string[] }) => Promise<string | null>;
  abrirArchivo?: (filtro: { nombre: string; extensiones: string[] }) => Promise<{ ruta: string; contenido: string } | null>;
  elegirArchivo?: (filtro: { nombre: string; extensiones: string[] }) => Promise<string | null>;
  escribirArchivo?: (ruta: string, contenido: string) => Promise<string>;
  /** Memorias de cálculo directo a Descargas (electron/memoria.cjs). */
  descargarPdf?: (nombre: string, html: string, formato: { papel: "A4" | "A3"; horizontal: boolean }) => Promise<{ ruta?: string; error?: string }>;
  descargarDocx?: (nombre: string, partes: Record<string, string | Uint8Array>) => Promise<{ ruta?: string; error?: string }>;
  abrirDescarga?: (ruta: string) => Promise<string>;
  buscarActualizacion?: () => Promise<string | null>;
  alProgreso?: (cb: (m: { hecho: number; total: number; texto: string }) => void) => void;
  window: { minimize: () => void; toggleMaximize: () => void; close: () => void };
}

declare global {
  interface Window {
    structuralBeam?: PuenteElectron;
  }
}

export type ModoBackend = "electron" | "navegador";
export type FuenteModelo = "demo" | "etabs";

const puente = (): PuenteElectron | undefined => window.structuralBeam;

export const modoBackend = (): ModoBackend => (puente() ? "electron" : "navegador");

/** Ayuda › Buscar actualizaciones: la respuesta llega en un diálogo del programa; aquí solo el motivo si no se buscó. */
export const buscarActualizacion = async (): Promise<string | null> =>
  puente()?.buscarActualizacion ? puente()!.buscarActualizacion!() : "Las actualizaciones solo se buscan en la versión instalada.";

/** Error del motor Python: el mensaje corto va a la barra de estado; el tipo y la traza, a la consola (soporte). */
export class ErrorMotor extends Error {
  constructor(mensaje: string, readonly tipo: string, readonly traza: string) {
    super(mensaje);
    this.name = tipo || "ErrorMotor";
  }
}

async function llamar<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const p = puente();
  if (!p) throw new Error("Backend Python no disponible en modo navegador.");
  const r = await p.call(method, params);
  const err = (r as { __errorMotor?: { tipo: string; mensaje: string; traza: string } } | null)?.__errorMotor;
  if (err) {
    console.error(`[motor] ${method}: ${err.tipo}: ${err.mensaje}
${err.traza}`);
    throw new ErrorMotor(err.mensaje, err.tipo, err.traza);
  }
  return r as T;
}

async function json<T>(ruta: string): Promise<T> {
  const r = await fetch(ruta);
  if (!r.ok) throw new Error(`No se pudo leer ${ruta} (${r.status}). Ejecute 'npm run snapshot'.`);
  return (await r.json()) as T;
}

const CRITERIOS_FIJOS = {
  criterio_corte: "envolvente_exacta", luz_cortante: "libre", anclaje_placas: "anclado_ld", chatas_gravedad: true,
  h_max_viga_chata: H_MAX_VIGA_CHATA, s_estribo_montaje: 0.25, factor_07_gancho: true,
} as const;

/** `sistemas`: pórticos que no se diseñan con el sistema de su dirección (solo gravedad), ver lib/sistemaViga. */
const paramsConfig = (c: ConfigProyecto, sistemas?: Record<string, SistemaEstructural>) => ({
  // Criterios fijos del proyecto (ya no se eligen en Parámetros de diseño; un proyecto guardado antes puede traer otros):
  // corte exacto, luz libre en el cortante por capacidad, acero anclado en placas (cada apoyo se cambia con clic derecho),
  // tramos chatos (h ≤ 25 cm, r = 3 cm, montaje @.25) siempre por gravedad y ldg × 0.7 en el nudo.
  // El × 1.25 de albañilería, solo en el sistema mixto y si se marcó
  config: { ...c.armado, ...CRITERIOS_FIJOS, rec_libre_chata: 3, amplificar_albanileria: amplificaAlbanileria(c) },
  sistema_x: c.sistema_x, sistema_y: c.sistema_y, sistemas: sistemas ?? {},
  tramos_gravedad: c.gravedad_tramos ?? {},
  tramos_torsion_equilibrio: c.torsion_equil_tramos ?? {},
  continuidad_apoyos: c.continuidad_apoyos ?? {},
});

/** Fuerzas de la base: [Fx, Fy, Fz, Mx, My, Mz] (tonf, tonf·m) de cada elemento sobre la cimentación, por caso. */
export interface CargasBase {
  elementos: { id: string; tipo: "columna" | "placa"; etiqueta: string; cx: number; cy: number; casos: Record<string, number[]>;
    /** Placa: la reacción de cada nudo de su base; `casos` es su suma. */
    nudos?: { x: number; y: number; casos: Record<string, number[]> }[] }[];
  /** Modo dominante con que se firmó el sismo espectral ({} si no se firmó). */
  sismo_con_signo: Record<string, number>;
}

export interface ParamsCimentacion {
  modelo: ModeloCimentacionMotor; config: ConfiguracionCimentacion; huellas: Record<string, [number, number][]>;
  diametros_llegada?: Record<string, string>;
  /** Columnetas de albañilería sobre el cimiento corrido: sin zapata aislada (lib/cimentacion.ts: columnetasSinZapata). */
  sin_zapata?: string[];
}

export const backend = {
  async configDefault(): Promise<ConfiguracionArmado> {
    return modoBackend() === "electron" ? llamar("config_default") : json("./demo/config_default.json");
  },

  /** etabs: modelo abierto en ETABS (o .EDB / .json en `op.ruta`). */
  async cargarModelo(fuente: FuenteModelo, op: OpcionesImportar = {}): Promise<Edificio> {
    if (modoBackend() === "electron") return llamar("cargar_modelo", { fuente, ...op });
    // Navegador: último modelo de ETABS exportado (solo geometría y fuerzas; el diseño requiere la app de escritorio)
    if (fuente !== "demo") return json("./etabs/edificio_etabs.json");
    return json("./demo/edificio.json");
  },

  async etabsDetectar(): Promise<{ comtypes: boolean; archivo_abierto: string | null; ultimo_modelo: string | null }> {
    if (modoBackend() !== "electron") return { comtypes: false, archivo_abierto: null, ultimo_modelo: null };
    return llamar("etabs_detectar");
  },

  async autocadEstilos(capas: string[], estiloTexto: string): Promise<{
    leido: boolean; mensaje: string; capas: { nombre: string; color: number; linetype: string; lineweight: number | null }[];
    texto?: { fuente?: string; factor_ancho?: number };
  }> {
    if (modoBackend() !== "electron") return { leido: false, mensaje: "Leer estilos de AutoCAD requiere la app de escritorio.", capas: [] };
    return llamar("autocad_estilos", { capas, estilo_texto: estiloTexto });
  },

  async etabsCasos(ruta?: string): Promise<CasosEtabs> {
    return llamar("etabs_casos", { ruta: ruta || null });
  },

  /** armadoFijo: barras fijadas y zonas prohibidas del lápiz mágico (solo en la app de escritorio). */
  async disenarViga(id: string, cfg: ConfigProyecto, armadoFijo?: ArmadoFijo, sistemas?: Record<string, SistemaEstructural>): Promise<PayloadDiseno> {
    if (modoBackend() === "electron") return llamar("disenar_viga", { id_viga: id, ...paramsConfig(cfg, sistemas), armado_fijo: armadoFijo ?? null });
    return json(`./demo/diseno/${id}.json`);
  },

  async disenarGrupo(ids: string[], cfg: ConfigProyecto, armadoFijo?: ArmadoFijo, sistemas?: Record<string, SistemaEstructural>): Promise<PayloadDiseno> {
    if (modoBackend() === "electron") return llamar("disenar_grupo", { ids, ...paramsConfig(cfg, sistemas), armado_fijo: armadoFijo ?? null });
    return json(`./demo/diseno/${ids[0]}.json`);
  },

  /** Diseño completo de varios pórticos (o grupos típicos) a la vez; el que falla trae `error`. */
  async disenarVarias(tareas: { ids: string[]; fijo?: ArmadoFijo }[], cfg: ConfigProyecto, sistemas?: Record<string, SistemaEstructural>): Promise<(PayloadDiseno | { error: string })[]> {
    if (modoBackend() === "electron") return llamar("disenar_varias", { ...paramsConfig(cfg, sistemas), tareas: tareas.map((t) => ({ ids: t.ids, armado_fijo: t.fijo ?? null })) });
    return Promise.all(tareas.map((t) => json<PayloadDiseno>(`./demo/diseno/${t.ids[0]}.json`)));
  },

  async disenarTodo(ids: string[], cfg: ConfigProyecto, grupos: string[][] = [], sistemas?: Record<string, SistemaEstructural>): Promise<ResumenDisenoViga[]> {
    if (modoBackend() === "electron") return llamar("disenar_todo", { ...paramsConfig(cfg, sistemas), grupos, ids });
    const pls = await Promise.all(ids.map((id) => json<PayloadDiseno>(`./demo/diseno/${id}.json`)));
    return pls.map((pl) => ({
      id_viga: pl.id_viga, aprobado: pl.resumen_diseno.aprobado,
      fallan: pl.resumen_diseno.resumen_verificaciones.fallan, total: pl.resumen_diseno.resumen_verificaciones.total,
      advertencias: pl.resumen_diseno.advertencias.length,
      corridas: { sup: pl.resumen_diseno.corridas.sup.texto, inf: pl.resumen_diseno.corridas.inf.texto },
    }));
  },

  // ---- Columnas
  async configColumnasDefault(): Promise<ConfiguracionColumnas> {
    return modoBackend() === "electron" ? llamar("config_columnas_default") : json("./demo/config_columnas_default.json");
  },

  /** Diseño completo de una columna; con `edicion` se rediseña con el armado y las grapas del usuario. `libre`: el acero de una «P». */
  async disenarColumna(id: string, cfg: ConfiguracionColumnas, edicion?: EdicionColumna, completo = true, libre?: LibreMotor): Promise<ResultadoColumna> {
    if (modoBackend() === "electron") {
      return llamar("disenar_columna", { id, config_columnas: cfg, armado: edicion?.armado ?? null, adicionales: edicion?.adicionales ?? null, estribos: edicion?.estribos ?? null, completo, ...(libre ? { libre } : {}) });
    }
    return json(`./demo/columnas/${id}.json`);
  },

  /** Vista previa del editor: sección armada y Ash, sin diagramas ni verificaciones. */
  /** Estribos complementarios y grapas propuestos para el armado (y el estribo, si debe subir a Ø1/2"). */
  async proponerTransversalColumna(id: string, cfg: ConfiguracionColumnas, armado: ArmadoSeccion, estribos?: EstribosColumna):
    Promise<{ adicionales: ElementoAdicional[]; armado: ArmadoSeccion | null; faltan: string[] }> {
    return llamar("proponer_transversal_columna", { id, config_columnas: cfg, armado, estribos: estribos ?? null });
  },

  async seccionColumna(id: string, cfg: ConfiguracionColumnas, edicion?: EdicionColumna): Promise<Pick<ResultadoColumna, "seccion" | "ash" | "adicionales">> {
    return llamar("seccion_columna", { id, config_columnas: cfg, armado: edicion?.armado ?? null, adicionales: edicion?.adicionales ?? null });
  },

  /** `excluir`: columnas que no se diseñan aquí (las de confinamiento de albañilería: las diseña E.070). `libres`: el acero de las
   *  «P», por grupo de armado (lo editado) o por columna (las propuestas). */
  async disenarColumnas(cfg: ConfiguracionColumnas, ediciones: Record<string, EdicionColumna>, nivel?: string, grupo?: string, excluir: string[] = [], libres?: Record<string, LibreMotor>): Promise<DisenoColumnas> {
    if (modoBackend() === "electron") {
      const armados: Record<string, unknown> = {}, adicionales: Record<string, unknown> = {}, estribos: Record<string, unknown> = {};
      Object.entries(ediciones).forEach(([g, e]) => { if (e.armado) armados[g] = e.armado; if (e.adicionales) adicionales[g] = e.adicionales; if (e.estribos) estribos[g] = e.estribos; });
      return llamar("disenar_columnas", { config_columnas: cfg, nivel: nivel ?? null, armados, adicionales, grupo: grupo ?? null, estribos, excluir, ...(libres ? { libres } : {}) });
    }
    const d = await json<DisenoColumnas>("./demo/columnas/_todas.json");
    if (!nivel && !excluir.length) return d;
    const ids = new Set(d.resumen.filter((r) => (!nivel || r.nivel === nivel) && !excluir.includes(r.id)).map((r) => r.id));
    return { resumen: d.resumen.filter((r) => ids.has(r.id)), errores: d.errores, armado3d: Object.fromEntries(Object.entries(d.armado3d).filter(([k]) => ids.has(k))) };
  },

  /** Cuadro de columnas en AutoCAD con los diseños ya calculados en la sesión (por id). */
  async enviarAutocadColumnas(ids: string[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string }> {
    if (modoBackend() !== "electron") {
      return { generado: false, mensaje: "Enviar a AutoCAD solo está disponible en la app de escritorio (Electron)." };
    }
    return llamar("enviar_autocad_columnas", { ids, estilos_cad: estilos ?? null });
  },

  /** Columnas pedidas que el motor no tiene diseñadas en esta sesión (p. ej. tras abrir un proyecto). */
  async columnasSinDiseno(ids: string[]): Promise<string[]> {
    if (modoBackend() !== "electron") return [];
    return (await llamar<{ faltan: string[] }>("columnas_sin_diseno", { ids })).faltan;
  },

  /** Cuadro de columnas como texto .dxf (sin AutoCAD). */
  async exportarDxfColumnas(ids: string[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    if (modoBackend() !== "electron") return { generado: false, mensaje: "Guardar .dxf solo está disponible en la app de escritorio (Electron)." };
    return llamar("exportar_dxf_columnas", { ids, estilos_cad: estilos ?? null });
  },

  /** Cuadro de placas en AutoCAD: cada placa va como el plano de su vista AUTOCAD (lib/planoMuro.ts). */
  async enviarAutocadMuros(planos: PlanoMuro[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string }> {
    if (modoBackend() !== "electron") {
      return { generado: false, mensaje: "Enviar a AutoCAD solo está disponible en la app de escritorio (Electron)." };
    }
    return llamar("enviar_autocad_muros", { planos, estilos_cad: estilos ?? null });
  },

  /** Cuadro de placas como texto .dxf (sin AutoCAD). */
  async exportarDxfMuros(planos: PlanoMuro[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    if (modoBackend() !== "electron") return { generado: false, mensaje: "Guardar .dxf solo está disponible en la app de escritorio (Electron)." };
    return llamar("exportar_dxf_muros", { planos, estilos_cad: estilos ?? null });
  },

  /** Guarda un archivo de texto (IFC): diálogo nativo en Electron, descarga en el navegador. */
  async guardarArchivo(nombre: string, contenido: string, filtro: { nombre: string; extensiones: string[] }): Promise<string | null> {
    const p = puente();
    if (p?.guardarArchivo) return p.guardarArchivo(nombre, contenido, filtro);
    const url = URL.createObjectURL(new Blob([contenido], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = nombre;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return nombre;
  },

  /** Modelo auxiliar elegido por el usuario: existe, es .EDB y no es el modelo original (`base`). */
  async validarModeloAuxiliar(ruta: string, base: string | null, nombre: string): Promise<{ ok: boolean; ruta: string; mensaje: string }> {
    if (modoBackend() !== "electron") return { ok: false, ruta, mensaje: "Los modelos de ETABS requieren la app de escritorio." };
    return llamar("validar_modelo_auxiliar", { ruta, base, nombre });
  },

  /** Ruta de un archivo que leerá el motor (solo en la app de escritorio). */
  async elegirArchivo(filtro: { nombre: string; extensiones: string[] }): Promise<string | null> {
    const p = puente();
    return p?.elegirArchivo ? p.elegirArchivo(filtro) : null;
  },

  /** Plano de AutoCAD (.dxf o .dwg) por capas y en metros, para calcarlo bajo la planta de losas. */
  async cadImportar(ruta: string, unidades: string): Promise<PlanoCadDatos> {
    return llamar("cad_importar", { ruta, unidades });
  },

  /** Elige y lee un archivo de texto: diálogo nativo en Electron, selector del navegador si no. */
  async abrirArchivo(filtro: { nombre: string; extensiones: string[] }): Promise<{ ruta: string; contenido: string } | null> {
    const p = puente();
    if (p?.abrirArchivo) return p.abrirArchivo(filtro);
    return new Promise((resolve) => {
      const i = document.createElement("input");
      i.type = "file";
      i.accept = filtro.extensiones.map((e) => `.${e}`).join(",");
      i.onchange = () => {
        const f = i.files?.[0];
        if (!f) { resolve(null); return; }
        void f.text().then((contenido) => resolve({ ruta: f.name, contenido }));
      };
      i.click();
    });
  },

  /** Guarda sobre un archivo ya elegido. */
  async escribirArchivo(ruta: string, contenido: string): Promise<string | null> {
    const p = puente();
    return p?.escribirArchivo ? p.escribirArchivo(ruta, contenido) : null;
  },

  /** Deja en el motor el modelo de un proyecto guardado. */
  async restaurarModelo(edificio: Edificio): Promise<void> {
    if (modoBackend() === "electron") await llamar("restaurar_modelo", { edificio });
  },

  alProgreso(cb: (m: { hecho: number; total: number; texto: string }) => void): void {
    puente()?.alProgreso?.(cb);
  },

  async enviarAutocadVigas(payloads: PayloadDiseno[]): Promise<{ generado: boolean; mensaje: string }> {
    return llamar("enviar_autocad_vigas", { payloads });
  },
  async exportarDxfVigas(payloads: PayloadDiseno[]): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    return llamar("exportar_dxf_vigas", { payloads });
  },
  async enviarAutocad(payload: PayloadDiseno): Promise<{ generado: boolean; mensaje: string }> {
    if (modoBackend() !== "electron") {
      return { generado: false, mensaje: "Enviar a AutoCAD solo está disponible en la app de escritorio (Electron)." };
    }
    return llamar("enviar_autocad", { payload });
  },

  /** Plano de la viga como texto .dxf (sin AutoCAD). */
  async exportarDxf(payload: PayloadDiseno): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    if (modoBackend() !== "electron") return { generado: false, mensaje: "Guardar .dxf solo está disponible en la app de escritorio (Electron)." };
    return llamar("exportar_dxf", { payload });
  },

  // ---------------------------------------------------------------- secciones de columna dibujadas
  /** Diagrama y superficie de interacción y cortante por capacidad de una sección dibujada, sin ETABS. */
  async columnaLibreAnalizar(seccion: SeccionColumnaMotor, materiales: { fc: number; fy: number }, cargas: DatosSeccionColumna["cargas"], hn: number,
                             opciones: { sistema_x: string; sistema_y: string; mpr_por_fy?: boolean; paso_estribos?: number; ejes_cruzados?: boolean }): Promise<ResultadoSeccionColumna> {
    return llamar("columna_libre_analizar", { seccion, materiales, cargas, hn, opciones });
  },
  /** Contorno de la sección unida con un rectángulo (dos esquinas opuestas, cm). */
  async columnaLibreUnir(contorno: P2[], rectangulo: [P2, P2]): Promise<{ contorno: P2[] }> {
    return llamar("columna_libre_unir", { contorno, rectangulo });
  },
  async columnaLibreEnviarSap(seccion: SeccionColumnaMotor, materiales: { fc: number; fy: number }): Promise<{ seccion: string; barras: number; fallas: number; modelo: string }> {
    return llamar("columna_libre_enviar_sap", { seccion, materiales });
  },

  // ---------------------------------------------------------------- muros (placas)
  /** Sección de un pier («nivel|label») con armado automático y cargas de ejemplo. Requiere la app de escritorio. */
  /** `materiales`: con ellos el motor propone el estribo de cada zona de borde que cumple. */
  async muroSeccion(id: string, armado?: Partial<OpcionesArmadoMuro>, angulo?: number | null, materiales?: MaterialesMuro): Promise<{ seccion: SeccionMuro; cargas_modelo?: CargaMuro[]; cargas_demo: CargaMuro[]; hm: number; hu?: number | null; desplazamiento?: { x?: number; y?: number } | null; z_base?: number; h_dos_pisos?: number | null; nivel_base?: string; fc?: number | null; Ec?: number | null; continuo_desde_base?: boolean; vigas_perpendiculares?: VigaPerpendicular[] }> {
    return llamar("muro_seccion", { id, armado, angulo: angulo ?? null, materiales: materiales ?? null });
  },
  /** Sección dibujada en la app (paños en cm) con armado automático, sin ETABS. */
  /** Armado de partida que cumple flexocompresión con las cargas (motor: proponer_muro). */
  async muroProponer(seccion: SeccionMuro, materiales: MaterialesMuro, cargas: CargaMuro[],
                     armado?: Partial<OpcionesArmadoMuro>): Promise<{ seccion: SeccionMuro }> {
    return llamar("muro_proponer", { seccion, materiales, cargas, armado: armado ?? null });
  },
  async muroSeccionLibre(paneles: { id: string; x1: number; y1: number; x2: number; y2: number; t: number }[], armado?: Partial<OpcionesArmadoMuro>,
                         materiales?: MaterialesMuro, nombre?: string): Promise<{ seccion: SeccionMuro }> {
    return llamar("muro_seccion_libre", { paneles, armado, materiales: materiales ?? null, nombre: nombre ?? "" });
  },
  /** Contorno (unión de paños) y centroide de una sección editada, conservando su armado. */
  async muroGeometria(seccion: SeccionMuro): Promise<{ seccion: SeccionMuro }> {
    return llamar("muro_geometria", { seccion });
  },
  // Cimentación: modelo dibujado, configuración y huellas físicas de las columnas de la base
  /** Modelo de ETABS solo para la cimentación (el abierto: copia del principal con los muros discretizados). */
  async cimentacionImportarEtabs(): Promise<Edificio> {
    return llamar("cimentacion_importar_etabs", {});
  },
  /** Modelo para la cimentación con los muros del modelo de ETABS divididos en paños de `tam` (m): copia junto al original,
   *  analizada aparte; el original no se toca. */
  async cimentacionDiscretizarMuros(tam: number): Promise<{ edificio: Edificio; resumen: ResumenMurosDiscretizados }> {
    return llamar("cimentacion_discretizar_muros", { tam });
  },
  /** El modelo de la cimentación guardado en el proyecto (null: el principal). */
  async restaurarModeloCimentacion(edificio: Edificio | null): Promise<void> {
    if (modoBackend() === "electron") await llamar("restaurar_modelo_cimentacion", { edificio });
  },
  /** Fuerza de cada columna y placa sobre la cimentación por caso (globales, z arriba), como entran al FEM. */
  async cimentacionCargasBase(huellas: Record<string, [number, number][]>): Promise<CargasBase> {
    return llamar("cimentacion_cargas_base", { huellas });
  },
  async cimentacionVerificar(p: ParamsCimentacion): Promise<ResultadoCimentacion> {
    return llamar("cimentacion_verificar", { ...p });
  },
  async cimentacionProponer(p: ParamsCimentacion): Promise<{ modelo: ModeloCimentacionMotor; resultado: ResultadoCimentacion }> {
    return llamar("cimentacion_proponer", { ...p });
  },
  async cimentacionOptimizar(p: ParamsCimentacion): Promise<{ modelo: ModeloCimentacionMotor; resultado: ResultadoCimentacion }> {
    return llamar("cimentacion_optimizar", { ...p });
  },
  async cimentacionExportarSafe(p: ParamsCimentacion & { modo: "completo" | "cargas" }): Promise<{ exportado: boolean; mensaje: string; avisos?: string[] }> {
    return llamar("cimentacion_exportar_safe", { ...p });
  },
  /** Hoja de planos ya ubicados (planta y detalles) en AutoCAD, desde el punto que se pique; `tipo`: «cimentacion» o «portico». */
  async enviarAutocadCimentacion(planos: PlanoMuro[], estilos?: EstilosCad, tipo: "cimentacion" | "portico" = "cimentacion"): Promise<{ generado: boolean; mensaje: string }> {
    return llamar("enviar_autocad_cimentacion", { planos, estilos_cad: estilos ?? null, tipo });
  },
  async exportarDxfCimentacion(planos: PlanoMuro[], estilos?: EstilosCad, tipo: "cimentacion" | "portico" = "cimentacion"): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    return llamar("exportar_dxf_cimentacion", { planos, estilos_cad: estilos ?? null, tipo });
  },
  // Losas: paños del nivel desde el modelo, y análisis por elementos finitos con el diseño de sus franjas
  async losasIniciales(nivel: string): Promise<ModeloLosasMotor> {
    return llamar("losas_iniciales", { nivel });
  },
  async losasVerificar(p: { modelo: ModeloLosasMotor; config: ConfiguracionLosas }): Promise<ResultadoLosas> {
    return llamar("losas_verificar", { ...p });
  },
  /** Plano de losas del nivel en AutoCAD, desde el punto que se pique. */
  async enviarAutocadLosas(planos: PlanoMuro[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string }> {
    return llamar("enviar_autocad_losas", { planos, estilos_cad: estilos ?? null });
  },
  async exportarDxfLosas(planos: PlanoMuro[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    return llamar("exportar_dxf_losas", { planos, estilos_cad: estilos ?? null });
  },
  // Albañilería confinada (E.070): todos los muros del edificio con sus columnas de confinamiento, soleras y cimientos
  async albanileriaDisenar(p: ParamsAlbanileria): Promise<ResultadoAlbanileria> {
    return llamar("albanileria_disenar", { ...p });
  },
  /** Planos de albañilería en AutoCAD, desde el punto que se pique. */
  async enviarAutocadAlbanileria(planos: PlanoMuro[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string }> {
    return llamar("enviar_autocad_albanileria", { planos, estilos_cad: estilos ?? null });
  },
  async exportarDxfAlbanileria(planos: PlanoMuro[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    return llamar("exportar_dxf_albanileria", { planos, estilos_cad: estilos ?? null });
  },
  // Escaleras (E.060): tramos definidos a mano; no usan el modelo
  async escalerasDisenar(p: ParamsEscaleras): Promise<ResultadoEscaleras> {
    return llamar("escaleras_disenar", { ...p });
  },
  /** Detalle de escaleras en AutoCAD, desde el punto que se pique. */
  async enviarAutocadEscaleras(planos: PlanoMuro[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string }> {
    return llamar("enviar_autocad_escaleras", { planos, estilos_cad: estilos ?? null });
  },
  async exportarDxfEscaleras(planos: PlanoMuro[], estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    return llamar("exportar_dxf_escaleras", { planos, estilos_cad: estilos ?? null });
  },
  /** Detalles típicos y especificaciones, cada uno con su plano. */
  async detallesLista(): Promise<DetalleTipico[]> {
    return llamar("detalles_lista");
  },
  /** Detalle típico en AutoCAD, como un bloque, desde el punto que se pique. */
  async enviarAutocadDetalle(clave: string, estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string }> {
    return llamar("enviar_autocad_detalle", { clave, estilos_cad: estilos ?? null });
  },
  async exportarDxfDetalle(clave: string, estilos?: EstilosCad): Promise<{ generado: boolean; mensaje: string; contenido?: string }> {
    return llamar("exportar_dxf_detalle", { clave, estilos_cad: estilos ?? null });
  },
  async murosLista(): Promise<PierLista[]> {
    return llamar("muros_lista");
  },
  async disenarMuro(seccion: SeccionMuro, materiales: MaterialesMuro, cargas: CargaMuro[], opciones: Partial<OpcionesMuro>,
                    mc?: { P: number; theta: number; n?: number }): Promise<ResultadoMuro> {
    return llamar("disenar_muro", { seccion, materiales, cargas, opciones, mc });
  },
  /** `n`: puntos de la curva, como «No. of Points» de SAP2000 (20 si no se da). */
  async muroCurvaMC(seccion: SeccionMuro, materiales: MaterialesMuro, P: number, theta: number, n?: number): Promise<CurvaMC> {
    return llamar("muro_curva_mc", { seccion, materiales, P, theta, n: n ?? null });
  },
  async muroEnviarSap(seccion: SeccionMuro, materiales: MaterialesMuro, nombre: string): Promise<{ seccion: string; barras: number; fallas: number; modelo: string; materiales_sap: Record<string, Record<string, number>> }> {
    return llamar("muro_enviar_sap", { seccion, materiales, nombre });
  },
  /** Fuerzas del pier por caso (CM, CV, SX, SY asignados al importar), leídas del ETABS abierto y combinadas con la E.060. */
  async muroCargasEtabs(id: string): Promise<{ cargas: CargaMuro[]; angulo: number | null; avisos?: string[] }> {
    return llamar("muro_cargas_etabs", { id });
  },
};
