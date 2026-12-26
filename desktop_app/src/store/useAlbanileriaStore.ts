// Albañilería confinada (NTE E.070): la configuración, lo que se fija a mano de cada muro y el último diseño del motor.
// El diseño cubre todos los muros del edificio y corre solo con «Diseñar»: si algo cambia, queda «Sin diseñar».
// Todo es serializable y se guarda con el proyecto (el resultado no: se vuelve a calcular).
//
// Unidades: m, tonf, tonf·m.

import { create } from "zustand";
import { backend } from "../api/backend";
import { areaBarra, varillaDeDb } from "../engine/aceros";
import {
  CONFIG_ALBANILERIA_DEFECTO, esAlbanileria, type AjusteMuroAlb, type ClaseColumna, type ConfiguracionAlbanileria, type MuroAlb,
  type ParamsAlbanileria, type ResultadoAlbanileria,
} from "../types/albanileriaDTO";
import { useBeamStore } from "./useBeamStore";
import { useColumnStore } from "./useColumnStore";
import { useCimentacionStore } from "./useCimentacionStore";
import { nivelesCimentacion } from "../lib/cimentacion";

export type PestanaAlbanileria = "muros" | "confinamiento" | "densidad";
export const NOMBRE_PESTANA_ALB: Record<PestanaAlbanileria, string> = { muros: "Muros", confinamiento: "Columnas y soleras", densidad: "Densidad" };
/** Qué dibuja el lienzo del panel: la elevación del muro activo o la hoja de su entrepiso (elevaciones, cortes y cuadros). */
export type ModoLienzoAlb = "muro" | "hoja";

interface Estado {
  config: ConfiguracionAlbanileria;
  ajustes: Record<string, AjusteMuroAlb>;
  /** Área en planta por nivel (m²) fijada a mano para la densidad de muros; sin ella, la de sus losas. */
  areas: Record<string, number>;
  /** Cimientos corridos excéntricos (perimetrales), por eje de muro del primer piso (lib/cimientoAlb.ts: ejeMuro): el lado
   *  del lindero, +1 a la izquierda del eje del muro y −1 a la derecha. Sin él, centrado. No cambia el ancho del diseño. */
  linderos: Record<string, 1 | -1>;
  /** Clase de cada columna del modelo en un muro (clave en planta) cambiada a mano; sin ella, la regla automática. */
  clases: Record<string, ClaseColumna>;
  resultado: ResultadoAlbanileria | null;
  firma: string | null;
  calculando: boolean;
  /** Muro en estudio, «nivel|label». */
  muroActivo: string | null;
  pestana: PestanaAlbanileria;
  modoLienzo: ModoLienzoAlb;
  setConfig: (c: Partial<ConfiguracionAlbanileria>) => void;
  ajustar: (id: string, a: Partial<AjusteMuroAlb>) => void;
  setArea: (nivel: string, area: number | null) => void;
  /** Lado del lindero de un eje (0: cimiento centrado). */
  setLindero: (eje: string, lado: 1 | -1 | 0) => void;
  /** Clase de una columna; la de la regla automática (`auto`) no se guarda. */
  setClase: (clave: string, clase: ClaseColumna, auto: ClaseColumna) => void;
  setMuroActivo: (id: string | null) => void;
  setPestana: (p: PestanaAlbanileria) => void;
  setModoLienzo: (m: ModoLienzoAlb) => void;
  /** Diseña todos los muros; devuelve el resumen para la barra de estado. */
  disenar: () => Promise<string>;
  cargar: (d?: { config?: Partial<ConfiguracionAlbanileria>; ajustes?: Estado["ajustes"]; areas?: Estado["areas"]; linderos?: Estado["linderos"]; clases?: Estado["clases"] } | null) => void;
  reiniciar: () => void;
}

/** Direcciones declaradas de albañilería en el proyecto. */
export function direccionesAlbanileria(): ("X" | "Y")[] {
  const c = useBeamStore.getState().config;
  return [...(c.sistema_x === "albanileria" ? ["X" as const] : []), ...(c.sistema_y === "albanileria" ? ["Y" as const] : [])];
}

/** Diseño P-M de las columnas del modelo (módulo de columnas): acero colocado (cm²) y rótulos. */
function armadoColumnas(): ParamsAlbanileria["armado_columnas"] {
  const cs = useColumnStore.getState();
  return Object.fromEntries(Object.entries(cs.armado3d).filter(([id]) => cs.resumen[id]).map(([id, a]) => [id, {
    As: Math.round(a.barras.reduce((s, [, , db]) => s + areaBarra(varillaDeDb(db)), 0) * 1000) / 1000,
    texto: cs.resumen[id].texto_acero, estribos: cs.resumen[id].estribos.replace(/^Estribos\s*/, ""),
  }]));
}

type Entrada = Pick<Estado, "config" | "ajustes" | "areas" | "clases">;

/** Lo que recibe el motor: el suelo y la profundidad son los de la cimentación. */
export function paramsMotor(s: Entrada): ParamsAlbanileria {
  // El primer piso arranca en la base del modelo; el NFZ de las zapatas va como hr (el cimiento corrido lo usa si se pide)
  const c = useCimentacionStore.getState();
  const nv = nivelesCimentacion(c.config, c.zapatas.map((z) => z.espesor));
  return { config: { ...s.config, profundidad_base: nv.pb }, direcciones: direccionesAlbanileria(), cimentacion: { qadm: c.config.qadm, hr: nv.df },
    areas: s.areas, ajustes: s.ajustes, clases: s.clases ?? {}, armado_columnas: armadoColumnas() };
}

/** Lo que se envía al motor y el modelo del que sale: la parte de la firma que no depende del resultado. */
interface EntradaFirma { p: ParamsAlbanileria; modelo: [string | undefined, number | undefined] }
const entradaFirma = (s: Entrada): EntradaFirma => {
  const ed = useBeamStore.getState().edificio;
  return { p: paramsMotor(s), modelo: [ed?.nombre, ed?.placas.length] };
};

/** Firma con lo enviado y el resultado. Del diseño P-M, solo el de las columnas de concreto armado del resultado:
 *  rediseñar las demás columnas no lo deja sin diseñar. */
function firmaDe(e: EntradaFirma, resultado: ResultadoAlbanileria | null): string {
  const ids = new Set((resultado?.columnas ?? []).filter((c) => c.concreto).flatMap((c) => c.ids ?? []));
  const pm = Object.fromEntries(Object.entries(e.p.armado_columnas).filter(([id]) => ids.has(id)));
  return JSON.stringify([{ ...e.p, armado_columnas: pm }, ...e.modelo]);
}

/** Huella de todo lo que cambia el diseño (firmaDe con lo actual). */
export const firmaAlbanileria = (s: Entrada & Pick<Estado, "resultado">): string => firmaDe(entradaFirma(s), s.resultado);

/** Diseño si corresponde a lo actual; si no, null. */
export const resultadoVigente = (s: Entrada & Pick<Estado, "resultado" | "firma">): ResultadoAlbanileria | null =>
  s.resultado && s.firma === firmaAlbanileria(s) ? s.resultado : null;

/** Columnas del modelo (id por entrepiso) que son de confinamiento según el último diseño de albañilería: las diseña E.070,
 *  no el módulo de columnas. */
export function idsConfinamiento(): Set<string> {
  const r = direccionesAlbanileria().length ? useAlbanileriaStore.getState().resultado : null;
  return new Set((r?.columnas ?? []).filter((c) => c.modelada && !c.concreto).flatMap((c) => c.ids ?? []));
}

/** Muros de albañilería de un resultado (sin las placas de concreto), en el orden de los pisos y las etiquetas. */
export const murosDe = (r: ResultadoAlbanileria | null): MuroAlb[] => r?.muros.filter(esAlbanileria) ?? [];

export interface VerificacionMuro { nombre: string; dc: number; texto: string }

/** Verificaciones del muro como demanda / capacidad (cumple con D/C ≤ 1), de la más exigida a la menos: espesor
 *  (7.1.1a), esfuerzo axial (7.1.1b), fisuración (8.5.2) y sus confinamientos. */
export function verificacionesMuro(m: MuroAlb, zona1 = false): VerificacionMuro[] {
  const f = (v: number) => v.toFixed(2);
  const lim = Math.min(m.Fa, m.sigma_limite), n = zona1 ? 25 : 20;
  const v: VerificacionMuro[] = [
    { nombre: `t ≥ h/${n}`, dc: m.t_min / m.t, texto: `t = ${f(m.t)} ${m.cumple_espesor ? "≥" : "<"} h/${n} = ${f(m.t_min)} m (E.070 7.1.1a)` },
    { nombre: "σm ≤ Fa", dc: m.sigma_m / lim, texto: `σm = ${f(m.sigma_m)} ${m.cumple_axial ? "≤" : ">"} ${f(lim)} tonf/m² (E.070 7.1.1b)` },
    { nombre: "Ve ≤ 0.55·Vm", dc: m.Ve / Math.max(m.Vm_055, 1e-9), texto: `Ve = ${f(m.Ve)} ${m.cumple_fisuracion ? "≤" : ">"} 0.55·Vm = ${f(m.Vm_055)} tonf (E.070 8.5.2)` },
  ];
  const cols = m.columnas.filter((c) => !c.cumple && !c.concreto);
  if (cols.length) v.push({ nombre: "Columnas", dc: 99, texto: `${cols.map((c) => c.tipo).join(", ")}: sección o acero insuficiente (E.070 8.6.3)` });
  // De concreto armado: su sección y su acero P-M deben llegar a lo que pide el muro
  m.columnas.filter((c) => c.concreto && !c.cumple).forEach((c) => {
    const [dc, texto] = c.As < c.As_req - 1e-6 ? [c.As_req / Math.max(c.As, 1e-9), `As = ${f(c.As)} < ${f(c.As_req)} cm²`]
      : c.nucleo < c.An - 1e-6 ? [c.An / Math.max(c.nucleo, 1e-9), `núcleo = ${f(c.nucleo)} < An = ${f(c.An)} cm²`]
      : [Math.max(c.Acf, c.A15) / Math.max(c.Ac, 1e-9), `Ac = ${f(c.Ac)} < ${f(Math.max(c.Acf, c.A15))} cm²`];
    v.push({ nombre: c.tipo, dc, texto: `${c.tipo}${c.pm ? "" : " (sin diseño P-M)"}: ${texto} (E.070 8.6.3)` });
  });
  if (!m.solera.cumple) v.push({ nombre: "Solera", dc: 99, texto: `${m.solera.tipo}: acero insuficiente (E.070 8.6.3b)` });
  return v.sort((a, b) => b.dc - a.dc);
}

/** Verificación que gobierna el muro. */
export const gobierna = (m: MuroAlb, zona1 = false): VerificacionMuro => verificacionesMuro(m, zona1)[0];

/** Muro más exigido: el que se abre si no hay uno activo. */
export const muroCritico = (r: ResultadoAlbanileria | null): MuroAlb | null =>
  murosDe(r).reduce<MuroAlb | null>((m, q) => (!m || gobierna(q).dc > gobierna(m).dc ? q : m), null);

const VACIO = {
  config: CONFIG_ALBANILERIA_DEFECTO, ajustes: {} as Estado["ajustes"], areas: {} as Estado["areas"], linderos: {} as Estado["linderos"], clases: {} as Estado["clases"],
  resultado: null, firma: null, muroActivo: null,
};

export const useAlbanileriaStore = create<Estado>((set, get) => ({
  ...VACIO,
  calculando: false,
  pestana: "muros",
  modoLienzo: "muro",
  setConfig: (c) => set((s) => ({ config: { ...s.config, ...c } })),
  ajustar: (id, a) => set((s) => {
    const limpio = Object.fromEntries(Object.entries({ ...s.ajustes[id], ...a }).filter(([, v]) => v != null && v !== 0));
    const { [id]: _quitado, ...resto } = s.ajustes;
    return { ajustes: Object.keys(limpio).length ? { ...resto, [id]: limpio } : resto };
  }),
  setArea: (nivel, area) => set((s) => {
    const { [nivel]: _quitada, ...resto } = s.areas;
    return { areas: area && area > 0 ? { ...resto, [nivel]: area } : resto };
  }),
  setLindero: (eje, lado) => set((s) => {
    const { [eje]: _quitado, ...resto } = s.linderos;
    return { linderos: lado ? { ...resto, [eje]: lado } : resto };
  }),
  setClase: (clave, clase, auto) => set((s) => {
    const { [clave]: _quitada, ...resto } = s.clases;
    return { clases: clase === auto ? resto : { ...resto, [clave]: clase } };
  }),
  setMuroActivo: (muroActivo) => set({ muroActivo }),
  setPestana: (pestana) => set({ pestana }),
  setModoLienzo: (modoLienzo) => set({ modoLienzo }),
  disenar: async () => {
    if (!direccionesAlbanileria().length) return "Ninguna dirección del proyecto es de albañilería (Parámetros de diseño).";
    if (get().calculando) return "Ya se están diseñando los muros de albañilería.";
    // Lo enviado se toma antes de llamar al motor: lo que se edite mientras calcula deja el diseño sin vigencia
    const e = entradaFirma(get());
    set({ calculando: true });
    try {
      const r = await backend.albanileriaDisenar(e.p);
      const muros = murosDe(r);
      // La firma: lo enviado y, del resultado nuevo, sus columnas de concreto armado
      set((s) => ({ resultado: r, firma: firmaDe(e, r), muroActivo: muros.some((m) => m.id === s.muroActivo) ? s.muroActivo : muroCritico(r)?.id ?? null }));
      return resumen(r);
    } finally {
      set({ calculando: false });
    }
  },
  cargar: (d) => set({ ...VACIO, config: { ...CONFIG_ALBANILERIA_DEFECTO, ...(d?.config ?? {}) }, ajustes: d?.ajustes ?? {}, areas: d?.areas ?? {}, linderos: d?.linderos ?? {}, clases: d?.clases ?? {} }),
  reiniciar: () => set({ ...VACIO }),
}));

function resumen(r: ResultadoAlbanileria): string {
  const muros = murosDe(r);
  if (!muros.length) return r.avisos[0] ?? "No hay muros de albañilería.";
  const malos = muros.filter((m) => !m.cumple).length;
  const densidad = r.densidad.tablas.filter((t) => !t.cumple).length, corte = r.resistencia.filter((f) => !f.cumple).length;
  return `Albañilería: ${muros.length} muro${muros.length === 1 ? "" : "s"}, ${malos ? `${malos} no cumple${malos === 1 ? "" : "n"}` : "todos cumplen"}`
    + `${densidad ? " · densidad de muros insuficiente" : ""}${corte ? " · ΣVm < VE" : ""}${r.avisos.length ? ` · ${r.avisos[0]}` : ""}`;
}
