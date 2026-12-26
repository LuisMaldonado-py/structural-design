import { FUNCIONES } from "../../lib/funciones";
import { useBeamStore, VISIBLE_INICIAL, type PestanaIzq, type TipoVista, type Visibilidad } from "../../store/useBeamStore";

const TITULO = "px-1 pb-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-[var(--sb-text-dim)]";

function Casilla({ etiqueta, marcado, onCambio }: { etiqueta: string; marcado: boolean; onCambio: () => void }) {
  return (
    <label className="flex h-[19px] cursor-pointer items-center gap-1.5 rounded-[2px] px-1 hover:bg-[var(--sb-hover-ui)]">
      <input type="checkbox" className="sb-check" checked={marcado} onChange={onCambio} />{etiqueta}
    </label>
  );
}

/** Pestañas de los diseñadores (ventanas únicas del escritorio): con una al frente no hay una vista del modelo activa. */
export const PESTANAS_DISENO = ["detallado", "columna", "muro", "zapata", "franja", "albanileria", "escalera"] as const satisfies readonly PestanaIzq[];
export type PestanaDiseno = (typeof PESTANAS_DISENO)[number];
/** ¿La pestaña es la de un diseñador? */
export const esPestanaDiseno = (p: string): p is PestanaDiseno => (PESTANAS_DISENO as readonly string[]).includes(p);

/** Tipo de la ventana de vista activa (planta, elevación o 3D); null si al frente está un diseñador. */
export function useTipoVistaActiva(): TipoVista | null {
  return useBeamStore((s) => (esPestanaDiseno(s.pestanaIzq) ? null : s.vistas.find((q) => q.id === s.vistaActiva)?.tipo ?? null));
}

/** Opciones del filtro que se apartan de lo inicial en la ventana activa (para el indicador del botón). */
export function cuantosFiltros(v: Visibilidad, tipo: TipoVista | null): number {
  if (!tipo) return 0;
  const claves: (keyof Visibilidad)[] = ["vigas", "columnas", "muros", ...(tipo !== "elevacion" ? ["losas" as const] : []),
    ...(tipo === "3d" ? ["armadoVigas", "armadoColumnas", "armadoPlacas", "armadoCimentacion", "armadoLosas"] as const : [])];
  return claves.filter((k) => v[k] !== VISIBLE_INICIAL[k]).length;
}

/**
 * Filtro de la ventana activa: cada ventana lleva el suyo. En planta y elevación, qué elementos se ven; en la 3D,
 * además el armado.
 */
export function PanelFiltro() {
  const tipo = useTipoVistaActiva();
  const v = { ...VISIBLE_INICIAL, ...useBeamStore((s) => s.visible) };
  const toggle = useBeamStore((s) => s.toggleVisible);
  if (!tipo) return <div className="px-1 py-0.5 text-[var(--sb-text-dim)]">Active una ventana de planta, elevación o 3D.</div>;
  return (
    <>
      <div className={`${TITULO} pt-0.5`}>Elementos · {tipo === "3d" ? "vista 3D" : tipo === "elevacion" ? "elevación" : "planta"}</div>
      <Casilla etiqueta="Vigas" marcado={v.vigas} onCambio={() => toggle("vigas")} />
      <Casilla etiqueta="Columnas" marcado={v.columnas} onCambio={() => toggle("columnas")} />
      <Casilla etiqueta="Muros" marcado={v.muros} onCambio={() => toggle("muros")} />
      {tipo !== "elevacion" && <Casilla etiqueta="Losas" marcado={v.losas} onCambio={() => toggle("losas")} />}
      {/* La transparencia está en la cinta rápida (trsp) */}
      {tipo === "3d" && <>
        <div className="my-1 h-px bg-[var(--sb-border)]" />
        <div className={TITULO}>Armado 3D</div>
        <Casilla etiqueta="Armado de vigas" marcado={v.armadoVigas} onCambio={() => toggle("armadoVigas")} />
        <Casilla etiqueta={FUNCIONES.albanileria ? "Armado de columnas y albañilería" : "Armado de columnas"} marcado={v.armadoColumnas} onCambio={() => toggle("armadoColumnas")} />
        <Casilla etiqueta="Armado de placas" marcado={!!v.armadoPlacas} onCambio={() => toggle("armadoPlacas")} />
        {FUNCIONES.cimentacion && <Casilla etiqueta="Armado de cimentación" marcado={v.armadoCimentacion} onCambio={() => toggle("armadoCimentacion")} />}
        <Casilla etiqueta="Armado de losas" marcado={!!v.armadoLosas} onCambio={() => toggle("armadoLosas")} />
        {(v.armadoVigas || v.armadoColumnas || v.armadoPlacas) &&
          <Casilla etiqueta="Incluir los que no verifican" marcado={v.armadoFallas} onCambio={() => toggle("armadoFallas")} />}
      </>}
    </>
  );
}
