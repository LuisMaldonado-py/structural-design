// Planta de la base (diseño de cimentación): solo se ve con «Diseño: Cimentación». Columnas y muros que arrancan en la
// base, ejes del proyecto con sus cotas (como las demás plantas), y las herramientas para modelar zapatas y vigas de
// cimentación, con captura de puntos (centro, esquinas y caras de columnas, bordes de zapatas, cruces de ejes) y líneas guía.
// La cinta inferior lleva Proponer, Verificar y Optimizar (motor de cimentación) y «Mostrar» los resultados como ETABS;
// el análisis corre solo con esos botones: si la geometría cambia, el resultado queda «Sin verificar».

import { EjesPlanta, K_PLANTA, TXT_NOMBRE, useTamAnotacion } from "./EjesPlanta";
import { teclaParaVista } from "../modals/VentanaModal";
import * as d3 from "d3";
import { Loader2, MousePointer2, Trash2 } from "lucide-react";
import { IcoCimientoCorrido, IcoVigaCim, IcoZapataAislada, IcoZapataRect } from "../ui/Iconos";
import { ejeMuro, huellasCimientos, JUNTA_LINDERO, muroFisico } from "../../lib/cimientoAlb";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ajustarCursor, baseEdificio, clasificarZapata, columnasBase, huellaMuro, lineasGuia, murosBase, nudoPlacaEn, piezasVigaCimentacion, poligonoCaja,
  puntosCaptura, zapataEnPunto, zapataParaColumna, type Caja, type Guia, type PuntoCaptura,
} from "../../lib/cimentacion";
import { extensionPlanta, fmt2, nombreCombo, repartirBordes, trazoMurosUnidos, unirMuros } from "../../lib/geometria";
import { extensionZoom, seguirCentro, sinAutoscroll } from "../../lib/zoomSeguro";
import {
  NOMBRE_MOSTRAR, NOMBRE_TIPO_ZAPATA, resultadoVigente, useCimentacionStore, vistaCim, zapataEn, type AccionMotor, type HerramientaCim, type MostrarCim,
  type ExtremoVigaCim, type TipoZapata, type VigaCimentacion, type Zapata, etiquetaElemento,
} from "../../store/useCimentacionStore";
import { useVistaPanel, ventanaActiva } from "../../store/vistaPanel";
import type { ResultadoCimentacion } from "../../types/cimentacionDTO";
import type { OffsetApoyo, Placa } from "../../types/beamDTO";
import { CapaResultados, LeyendaResultados, RotulosResultados } from "./ResultadosBase";
import { BotonVistaAutocad, VistaPlanoMuro } from "./VistaPlanoMuro";
import { FONDO_AUTOCAD, estilosActivos, tintaAutocad, useVistaAutocadFiel } from "../../lib/estiloAutocad";
import { planoCimentacionDe, type HojaPlano } from "../../lib/planoCimentacion";
import { ejesConPortico, planoPortico } from "../../lib/planoPortico";
import { backend } from "../../api/backend";
import { useBeamStore } from "../../store/useBeamStore";
import { useColumnStore } from "../../store/useColumnStore";
import { firmaAlbanileria, idsConfinamiento, resultadoVigente as albanileriaVigente, useAlbanileriaStore } from "../../store/useAlbanileriaStore";
import { disenarColumnas } from "../layout/MenuYToolbar";
import { usaAlbanileria, reglaMuroAlb, reglaMuroAlbDiseno } from "../../lib/sistemaProyecto";
import { AvisoArmado } from "../ui/AvisoArmado";
import { anchoTexto } from "./AlzadoEstribos";

const K = K_PLANTA;               // px por metro a zoom 1, el de todas las plantas
const X = (x: number) => x * K;
const Y = (y: number) => -y * K;
const pts = (p: [number, number][]) => p.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ");
const TOL_PX = 10;                 // radio de captura en pantalla
const MIN_LADO = 0.20;             // m

type Lado = "x0" | "x1" | "y0" | "y1";
type Arrastre =
  | { tipo: "borde"; id: string; lados: Lado[]; original: Zapata }
  | { tipo: "mover"; id: string; inicio: [number, number]; original: Zapata };

interface Cursor { x: number; y: number; punto: PuntoCaptura | null; guias: Guia[] }


const SIN_OFFSETS: Record<string, OffsetApoyo> = {};

type LugarNombre = "dentro_sup" | "dentro_inf" | "fuera_sup" | "fuera_inf";
const areaComun = (a: Caja, b: Caja) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
const cajaPuntos = (p: [number, number][]): Caja => ({
  x0: Math.min(...p.map((q) => q[0])), y0: Math.min(...p.map((q) => q[1])), x1: Math.max(...p.map((q) => q[0])), y1: Math.max(...p.map((q) => q[1])),
});

/**
 * Lugar del nombre de la zapata: su esquina superior izquierda, por dentro, como siempre. Si ahí cae una columna o placa
 * (zapata de lindero o esquinera con el apoyo arriba), el nombre la taparía: va al lugar con menos encima, la esquina
 * inferior (solo sin resultados: con ellos, la mitad inferior lleva sus rótulos) o por fuera, sobre el borde superior o
 * bajo el inferior, como el nombre de la zapata en el plano. `ancho` y `alto`: los del texto (m).
 */
function lugarNombreZapata(z: Zapata, ancho: number, alto: number, apoyos: Caja[], nombres: Caja[], otras: Caja[], conResultados: boolean): LugarNombre {
  const w = 0.06 + ancho, h = 1.25 * alto;
  const caja: Record<LugarNombre, Caja> = {
    dentro_sup: { x0: z.x0, y0: z.y1 - h, x1: z.x0 + w, y1: z.y1 }, dentro_inf: { x0: z.x0, y0: z.y0, x1: z.x0 + w, y1: z.y0 + h },
    fuera_sup: { x0: z.x0, y0: z.y1, x1: z.x0 + w, y1: z.y1 + h }, fuera_inf: { x0: z.x0, y0: z.y0 - h, x1: z.x0 + w, y1: z.y0 },
  };
  if (!apoyos.some((a) => areaComun(a, caja.dentro_sup) > 0)) return "dentro_sup";
  const encima = (l: LugarNombre) => 25 * [...apoyos, ...nombres].reduce((s, a) => s + areaComun(a, caja[l]), 0) + otras.reduce((s, a) => s + areaComun(a, caja[l]), 0);
  const lugares: LugarNombre[] = conResultados ? ["fuera_sup", "fuera_inf"] : ["dentro_inf", "fuera_sup", "fuera_inf"];
  return lugares.reduce((m, l) => (encima(l) < encima(m) - 1e-9 ? l : m));
}

export function PlantaBase() {
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [t, setT] = useState<d3.ZoomTransform>(d3.zoomIdentity);
  const movida = useRef(false);   // el usuario acercó o desplazó la vista desde el último encuadre
  const edPrincipal = useBeamStore((s) => s.edificio);
  const offsetsPrincipal = useBeamStore((s) => s.offsetsApoyos);
  const { id: vista, vis } = useVistaPanel();
  const cim = useCimentacionStore();
  // La base de la cimentación: el modelo de ETABS importado para ella (muros discretizados) o, si no hay, el principal.
  // Sus columnas no tienen los movimientos hechos en la app sobre el principal
  const ed = cim.edificioCim ?? edPrincipal;
  const offsets = cim.edificioCim ? SIN_OFFSETS : offsetsPrincipal;
  // Lo que muestra esta ventana: cada una el suyo, del mismo modelo y resultado
  const { mostrar, comboPresion, ejePortico: ejeVista, fiel: fielVista } = vistaCim(cim, vista);
  // Solo «Modelo» se edita (zapatas, vigas, dimensiones): las demás vistas muestran resultados, como en losas, y no tienen
  // herramienta ni selección (son de la ventana que está en «Modelo»)
  const editable = mostrar === "modelo";
  const herramienta: HerramientaCim = editable ? cim.herramienta : "seleccionar", seleccion = editable ? cim.seleccion : null;
  const { zapatas, vigas, setHerramienta, seleccionar, agregarZapata, actualizarZapata, agregarViga, quitar } = cim;
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const abrirZapata = useBeamStore((s) => s.abrirZapata);
  const abrirModal = useBeamStore((s) => s.abrirModal);
  const vigente = resultadoVigente(cim);
  const res = vigente ? cim.resultado : null;
  // «Mostrar: Plano»: exactamente lo que se dibuja en AutoCAD (sin ayudas de vista)
  const general = useVistaAutocadFiel(), fiel = fielVista ?? general;
  const tinta = useMemo(() => tintaAutocad(), [fiel]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Albañilería: con su diseño vigente, la planta lleva los cimientos corridos y sobrecimientos de sus muros
  const albStore = useAlbanileriaStore();
  const conAlbanileria = useBeamStore((s) => usaAlbanileria(s.config));
  const sistemas = useBeamStore((s) => `${s.config.sistema_x}|${s.config.sistema_y}`), colorArea = useBeamStore((s) => s.colorArea);
  const alb = conAlbanileria ? albanileriaVigente(albStore) : null;
  // Los cimientos corridos y sobrecimientos salen del diseño de albañilería: si no está vigente (no se diseñó en esta
  // sesión o cambió el modelo), se diseña una vez para esta firma; sin él la planta quedaría sin cimientos
  const intentoAlb = useRef<string | null>(null);
  useEffect(() => {
    if (!conAlbanileria || alb || albStore.calculando || !ed) return;
    const firma = firmaAlbanileria(albStore);
    if (intentoAlb.current === firma) return;
    intentoAlb.current = firma;
    // Si el motor falla, se dice (la cimentación sigue: sin cimientos corridos hasta que se diseñe la albañilería)
    void albStore.disenar().catch((e: unknown) => useBeamStore.getState().setMensaje(`No se pudo diseñar la albañilería: ${e instanceof Error ? e.message : String(e)}`));
  }, [conAlbanileria, alb, albStore, ed]);
  const cimientos = useMemo(() => (alb?.muros ?? []).filter((m) => m.material === "albanileria" && m.cimiento), [alb]);
  const hoja = useMemo(() => (ed && (res || cimientos.length) && mostrar === "plano"
    ? planoCimentacionDe(ed, offsets, { zapatas, vigas, resultado: res, config: cim.config, vigente: !!res }, alb, reglaMuroAlb(useBeamStore.getState().config, colorArea), albStore.linderos) : null),
  [ed, offsets, zapatas, vigas, res, mostrar, cim.config, alb, cimientos, sistemas, colorArea, albStore.linderos]);
  // «Mostrar: Pórtico»: la elevación del eje elegido, de la cimentación (si está verificada) al techo
  const disenos = useBeamStore((s) => s.disenos), ediciones = useBeamStore((s) => s.ediciones), edEstribos = useBeamStore((s) => s.edicionesEstribos);
  const montajeApagado = useBeamStore((s) => s.montajeApagado);
  const armadoColumnas = useColumnStore((s) => s.armado3d);
  const ejesPortico = useMemo(() => (ed ? ejesConPortico(ed) : []), [ed]);
  const ejePortico = ejeVista && ejesPortico.includes(ejeVista) ? ejeVista : ejesPortico[0] ?? null;
  const rPortico = useMemo(() => (ed && mostrar === "portico" && ejePortico
    ? planoPortico({ ed: edPrincipal ?? ed, eje: ejePortico, disenos, ediciones, edicionesEstribos: edEstribos, montajeApagado, offsets, columnas: armadoColumnas,
      cim: res ? { zapatas, vigas, resultado: res, config: cim.config, edificioCim: cim.edificioCim } : null, alb }) : null),
  [ed, mostrar, ejePortico, disenos, ediciones, edEstribos, montajeApagado, offsets, armadoColumnas, res, zapatas, vigas, cim.config, alb]);
  const portico = useMemo((): HojaPlano | null => (rPortico ? { planos: [rPortico.plano], avisos: rPortico.avisos } : null), [rPortico]);
  // Sin el diseño completo de sus vigas o columnas el pórtico sale sin armado: el mismo aviso de la vista 3D
  const ocupadoVigas = useBeamStore((s) => s.ocupado), ocupadoColumnas = useColumnStore((s) => s.ocupado);
  const faltaVigas = rPortico ? rPortico.vigas.filter((k) => !disenos[k]).length : 0;
  // Las columnas de confinamiento de albañilería las diseña E.070: no cuentan en el aviso
  const columnasPortico = rPortico ? rPortico.columnas.filter((k) => !idsConfinamiento().has(k)) : [];
  const faltaColumnas = columnasPortico.filter((k) => !armadoColumnas[k]).length;
  const planoCad = mostrar === "portico" ? portico : hoja;
  const enviarPortico = async () => {
    if (!portico) return;
    setMensaje(`Dibujando el pórtico del eje ${ejePortico} en AutoCAD: haga clic en el punto de inserción…`);
    const r = await backend.enviarAutocadCimentacion(portico.planos, estilosActivos(), "portico");
    setMensaje(r.mensaje + (portico.avisos.length ? ` Revise: ${portico.avisos.join("; ")}.` : ""));
  };
  const herrRef = useRef(herramienta);
  herrRef.current = herramienta;
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const [menuZapata, setMenuZapata] = useState<{ id: string; px: number; py: number } | null>(null);

  const columnas = useMemo(() => (ed ? columnasBase(ed, offsets) : []), [ed, offsets]);
  const muros = useMemo(() => (ed ? murosBase(ed) : []), [ed]);
  const murosUnidos = useMemo(() => unirMuros(muros, [], columnas.map((q) => ({ nudo: [q.nx, q.ny], huella: q.huella }))), [muros, columnas]);
  const placas = useMemo(() => muros.filter((p) => p.material !== "albanileria"), [muros]);   // las que apoyan en zapatas
  const base = useMemo(() => (ed ? baseEdificio(ed) : { nivel: null, z: 0 }), [ed]);
  // Vigas de cimentación (cortadas en las caras de columnas y zapatas) y cimientos corridos (centrados o en el lindero)
  const piezasVigas = useMemo(() => vigas.map((v) => ({ v, piezas: piezasVigaCimentacion(v, columnas, zapatas, placas) })), [vigas, columnas, zapatas, placas]);
  const huellasCim = useMemo(() => {
    const porId = new Map(columnas.map((q) => [q.c.id, q.huella]));
    const hs = huellasCimientos(cimientos.map((m) => muroFisico(m, (id) => porId.get(id))), albStore.linderos, zapatas);
    return cimientos.map((m) => ({ m, ...hs.get(m.id)! }));
  }, [cimientos, albStore.linderos, columnas, zapatas]);
  // Lo que se mide (el edificio) y lo que se dibuja (más zapatas de borde, vigas de cimentación y cimientos corridos): los
  // ejes asoman de lo dibujado, sus burbujas y cotas van por fuera de ello y el encuadre lo abarca
  const extension = useMemo(() => {
    if (!ed) return null;
    const e = extensionPlanta(ed);
    const p: [number, number][] = [[e.x0, e.y0], [e.x1, e.y1], ...zapatas.flatMap((z) => poligonoCaja(z)),
      ...piezasVigas.flatMap((q) => q.piezas.flatMap((r) => r.poligono)), ...huellasCim.flatMap((h) => h.pz)];
    return { e, fuera: cajaPuntos(p) };
  }, [ed, zapatas, piezasVigas, huellasCim]);

  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [esquina, setEsquina] = useState<[number, number] | null>(null);       // primera esquina del rectángulo
  const [inicio, setInicio] = useState<(ExtremoVigaCim & { x: number; y: number }) | null>(null);   // primer apoyo de la viga
  const arrastre = useRef<Arrastre | null>(null);
  const [, refrescar] = useState(0);
  const manejadores = useRef<{ onDown: (ev: PointerEvent) => void; soltar: () => void }>({ onDown: () => undefined, soltar: () => undefined });
  const hayModelo = !!ed;

  // Clics con escuchas nativas: el contenedor de ventanas detiene el pointerdown antes de que llegue a React
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const down = (ev: PointerEvent) => manejadores.current.onDown(ev);
    const up = () => manejadores.current.soltar();
    svg.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    return () => { svg.removeEventListener("pointerdown", down); window.removeEventListener("pointerup", up); };
  }, [hayModelo]);

  // Zoom y paneo: rueda siempre; botón central siempre; izquierdo solo con «Seleccionar» y sobre el fondo
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const zoom = d3.zoom<SVGSVGElement, unknown>().extent(extensionZoom).scaleExtent([0.15, 40])
      .filter((ev: Event) => {
        if (ev.type === "wheel") return true;
        const me = ev as MouseEvent;
        if (me.button === 1) return true;
        return me.button === 0 && !me.ctrlKey && herrRef.current === "seleccionar" && !(editableRef.current && (me.target as Element).closest("[data-cim]"));
      })
      .on("zoom", (e) => { if (e.sourceEvent) movida.current = true; setT(e.transform); });
    zoomRef.current = zoom;
    d3.select(svg).call(zoom).on("dblclick.zoom", null);
    return sinAutoscroll(svg);
  }, [hayModelo]);

  // Encuadre inicial: todo el edificio; el plano, su planta entera (con las burbujas, las cotas y el título debajo)
  const encuadrar = () => {
    const svg = svgRef.current;
    if (!svg || !ed || !zoomRef.current) return;
    if (mostrar === "portico" && portico) { encuadrarPortico(); return; }
    if (mostrar === "plano" && hoja?.planos.length) { encuadrarCaja(hoja.planos[0].caja); return; }
    const w = svg.clientWidth, h = svg.clientHeight;
    if (w < 10 || h < 10) return;
    const e = extension?.fuera ?? extensionPlanta(ed), m = 3.2;   // con aire para las burbujas de los ejes
    const k = Math.min(w / ((e.x1 - e.x0 + 2 * m) * K), h / ((e.y1 - e.y0 + 2 * m) * K));
    const cx = X((e.x0 + e.x1) / 2), cy = Y((e.y0 + e.y1) / 2);
    d3.select(svg).call(zoomRef.current.transform, d3.zoomIdentity.translate(w / 2 - cx * k, h / 2 - cy * k).scale(k));
    movida.current = false;
  };
  const encuadrarRef = useRef(encuadrar);
  encuadrarRef.current = encuadrar;
  // Centrada al abrir y al cambiar el tamaño de la ventana (otra ventana al lado), como la planta del modelo
  useEffect(() => {
    encuadrar();
    const svg = svgRef.current;
    if (!svg) return;
    return seguirCentro(svg, movida, () => encuadrarRef.current(), (dx, dy) => {
      if (zoomRef.current) d3.select(svg).call(zoomRef.current.transform, (() => { const q = d3.zoomTransform(svg); return d3.zoomIdentity.translate(q.x + dx, q.y + dy).scale(q.k); })());
    });
  }, [ed, hayModelo]); // eslint-disable-line react-hooks/exhaustive-deps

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
  // El pórtico es una elevación: se encuadra en su hoja al elegirlo o cambiar de eje
  function encuadrarPortico() { if (portico) encuadrarCaja(portico.planos[0].caja); }
  // Al cambiar lo que se muestra: el pórtico es otra geometría y se encuadra siempre al entrar y al salir de él; entre la
  // planta y su plano (que suma burbujas, cotas y título), solo si él no movió la vista
  const mostrarAntes = useRef(mostrar);
  useEffect(() => {
    const antes = mostrarAntes.current;
    mostrarAntes.current = mostrar;
    if ((mostrar === "portico" && portico) || (antes === "portico" && mostrar !== "portico") || !movida.current) encuadrar();
  }, [mostrar, ejePortico, !!portico, !!hoja]); // eslint-disable-line react-hooks/exhaustive-deps

  // Teclado: Esc cancela lo que se está dibujando (o suelta la selección); Supr borra lo seleccionado. Solo en la ventana
  // activa y en «Modelo»: con varias ventanas abiertas, las demás no tocan lo que se edita en esta
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || !teclaParaVista(ev) || !editable || ventanaActiva() !== vista) return;
      if (ev.key === "Escape") {
        if (esquina || inicio) { setEsquina(null); setInicio(null); } else if (herramienta !== "seleccionar") setHerramienta("seleccionar"); else seleccionar(null);
      }
      if ((ev.key === "Delete" || ev.key === "Supr") && seleccion) quitar(seleccion);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [esquina, inicio, herramienta, seleccion, setHerramienta, seleccionar, quitar, editable, vista]);

  useEffect(() => { setEsquina(null); setInicio(null); }, [herramienta]);

  const tam = useTamAnotacion();   // nombres con el tamaño de la planta de vigas
  if (!ed) return <div className="absolute inset-0 flex items-center justify-center text-[var(--sb-text-dim)]">Cargando modelo…</div>;

  const k = t.k;
  const px = (v: number) => v / k;                      // tamaño constante en pantalla (en unidades del dibujo)
  const tol = TOL_PX / (k * K);                          // tolerancia de captura en m
  const aMundo = (ev: { clientX: number; clientY: number }): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    const [sx, sy] = t.invert([ev.clientX - r.left, ev.clientY - r.top]);
    return [sx / K, -sy / K];
  };
  const excluir = arrastre.current?.id ?? undefined;
  const capturas = puntosCaptura(ed, columnas, zapatas, excluir);
  const guias = lineasGuia(ed, columnas, zapatas, excluir);
  const columnaEn = (x: number, y: number) => columnas.find((q) => x >= q.caja.x0 && x <= q.caja.x1 && y >= q.caja.y0 && y <= q.caja.y1) ?? null;
  /** Reclasifica la zapata (columnas que recibe y, si no lo fijó el usuario, su tipo). */
  const clasificar = (z: Caja, tipoManual?: boolean, tipo?: TipoZapata) => {
    const c = clasificarZapata(z, columnas, placas);
    return { columnas: c.columnas, tipo: tipoManual && tipo ? tipo : c.tipo };
  };

  // Ajuste de un borde (o del cuerpo) de la zapata que se arrastra: a las líneas guía de su eje
  const ajustarValor = (eje: "x" | "y", v: number): { v: number; g: Guia | null } => {
    const g = guias.filter((q) => q.eje === eje && Math.abs(q.valor - v) <= tol).sort((a, b) => Math.abs(a.valor - v) - Math.abs(b.valor - v))[0] ?? null;
    return { v: g ? g.valor : v, g };
  };

  const onMove = (ev: React.PointerEvent) => {
    const [x, y] = aMundo(ev);
    const a = arrastre.current;
    if (a) {
      const z = a.original;
      const usadas: Guia[] = [];
      if (a.tipo === "borde") {
        const c: Partial<Zapata> = {};
        a.lados.forEach((l) => {
          const eje = l[0] as "x" | "y";
          const r = ajustarValor(eje, eje === "x" ? x : y);
          if (r.g) usadas.push(r.g);
          // Sin invertir la zapata: cada borde queda al menos a MIN_LADO del opuesto
          const opuesto = l === "x0" ? z.x1 : l === "x1" ? z.x0 : l === "y0" ? z.y1 : z.y0;
          c[l] = l.endsWith("0") ? Math.min(r.v, opuesto - MIN_LADO) : Math.max(r.v, opuesto + MIN_LADO);
        });
        const nueva = { ...z, ...c };
        actualizarZapata(a.id, { ...c, ...clasificar(nueva, z.tipoManual, z.tipo) });
      } else {
        let dx = x - a.inicio[0], dy = y - a.inicio[1];
        // El borde (o el centro) que quede más cerca de una línea guía se engancha a ella
        const mejor = (eje: "x" | "y", d: number, refs: number[]) => {
          let r: { d: number; g: Guia } | null = null;
          refs.forEach((ref) => { const q = ajustarValor(eje, ref + d); if (q.g && (!r || Math.abs(q.v - ref - d) < Math.abs(r.d - d))) r = { d: q.v - ref, g: q.g }; });
          return r as { d: number; g: Guia } | null;
        };
        const mx = mejor("x", dx, [z.x0, z.x1, (z.x0 + z.x1) / 2]), my = mejor("y", dy, [z.y0, z.y1, (z.y0 + z.y1) / 2]);
        if (mx) { dx = mx.d; usadas.push(mx.g); }
        if (my) { dy = my.d; usadas.push(my.g); }
        const nueva = { ...z, x0: z.x0 + dx, x1: z.x1 + dx, y0: z.y0 + dy, y1: z.y1 + dy };
        actualizarZapata(a.id, { x0: nueva.x0, x1: nueva.x1, y0: nueva.y0, y1: nueva.y1, ...clasificar(nueva, z.tipoManual, z.tipo) });
      }
      setCursor({ x, y, punto: null, guias: usadas });
      return;
    }
    if (herramienta === "seleccionar") { setCursor(null); return; }
    setCursor(ajustarCursor(x, y, capturas, guias, tol));
  };

  /**
   * Botón izquierdo presionado (escucha nativa: el contenedor de ventanas corta el pointerdown antes de React).
   * Con «Seleccionar»: pinza → estirar; zapata → mover; viga → seleccionar; fondo → soltar la selección (y paneo).
   */
  const onDown = (ev: PointerEvent) => {
    setMenuZapata(null);
    if (ev.button !== 0 || !editable) return;
    const objetivo = ev.target as Element;
    if (herramienta === "seleccionar") {
      const pinza = objetivo.closest("[data-pinza]"), zap = objetivo.closest("[data-zapata]"), vc = objetivo.closest("[data-vigacim]");
      if (pinza || zap) {
        const id = (pinza ?? zap)!.getAttribute(pinza ? "data-pinza" : "data-zapata")!.split("|");
        const z = zapatas.find((q) => q.id === id[0]);
        if (!z) return;
        ev.stopPropagation();
        svgRef.current?.setPointerCapture?.(ev.pointerId);
        arrastre.current = pinza ? { tipo: "borde", id: z.id, lados: id[1].split(",") as Lado[], original: z } : { tipo: "mover", id: z.id, inicio: aMundo(ev), original: z };
        seleccionar(z.id);
      } else if (vc) seleccionar(vc.getAttribute("data-vigacim"));
      else seleccionar(null);
      return;
    }
    // Siempre con la posición del clic (no con la del último movimiento del cursor)
    const [mx, my] = aMundo(ev);
    if (herramienta === "lindero") {
      // El muro de albañilería más cercano (a menos de 0.8 m) y de qué lado se hizo clic: todo su eje va a ese lindero
      const esAlb = reglaMuroAlbDiseno(useBeamStore.getState().config);
      const dist = (p: Placa) => {
        const dx = p.x2 - p.x1, dy = p.y2 - p.y1, k = Math.max(0, Math.min(1, ((mx - p.x1) * dx + (my - p.y1) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(mx - p.x1 - k * dx, my - p.y1 - k * dy);
      };
      const p = muros.filter(esAlb).map((q) => ({ q, d: dist(q) })).filter((q) => q.d < 0.8).sort((a, b) => a.d - b.d)[0]?.q;
      if (!p) return;
      const direccion = Math.abs(p.x2 - p.x1) >= Math.abs(p.y2 - p.y1) ? "X" as const : "Y" as const;
      const eje = ejeMuro({ direccion, eje: [p.x1, p.y1, p.x2, p.y2] });
      const lado = (direccion === "X" ? my - (p.y1 + p.y2) / 2 : mx - (p.x1 + p.x2) / 2) >= 0 ? 1 : -1;
      albStore.setLindero(eje, albStore.linderos[eje] === lado ? 0 : lado);
      return;
    }
    const c = ajustarCursor(mx, my, capturas, guias, tol);
    if (herramienta === "zapata_punto") {
      const col = c.punto?.columna ? columnas.find((q) => q.c.id === c.punto!.columna) ?? null : columnaEn(c.x, c.y);
      // Ya hay una zapata bajo esa columna: se selecciona en lugar de duplicarla
      const ya = col ? zapatas.find((z) => z.columnas.includes(col.c.id)) : null;
      if (ya) { seleccionar(ya.id); return; }
      agregarZapata(col ? zapataParaColumna(col, columnas, muros) : zapataEnPunto(c.x, c.y));
    } else if (herramienta === "zapata_rect") {
      if (!esquina) { setEsquina([c.x, c.y]); return; }
      const r: Caja = { x0: Math.min(esquina[0], c.x), y0: Math.min(esquina[1], c.y), x1: Math.max(esquina[0], c.x), y1: Math.max(esquina[1], c.y) };
      setEsquina(null);
      if (r.x1 - r.x0 < MIN_LADO || r.y1 - r.y0 < MIN_LADO) return;
      agregarZapata({ ...r, ...clasificar(r) });
    } else if (herramienta === "viga") {
      // Apoyo: el nudo de ETABS de una columna o un nudo de una placa (un extremo del muro o un punto de su eje), como en SAFE
      const col = c.punto?.columna ? columnas.find((q) => q.c.id === c.punto!.columna) ?? null : c.punto?.placa ? null : columnaEn(c.x, c.y);
      const nudo = col ? null : c.punto?.placa ? { id: c.punto.placa, nudo: [c.punto.x, c.punto.y] as [number, number] } : nudoPlacaEn(placas, c.x, c.y);
      const ext = col ? { id: col.c.id, x: col.nx, y: col.ny } : nudo ? { ...nudo, x: nudo.nudo[0], y: nudo.nudo[1] } : null;
      if (!ext) return;
      if (!inicio) { setInicio(ext); return; }
      agregarViga(inicio, ext);
      setInicio(null);
    }
  };

  /** Proponer, Verificar u Optimizar con el motor. */
  const ejecutar = async (accion: AccionMotor) => {
    if (accion === "proponer" && zapatas.length && !window.confirm("Proponer reemplaza las zapatas y vigas dibujadas. ¿Continuar?")) return;
    try {
      // Huellas, barras de llegada y columnetas: las arma el store (datosMotor), igual para la llamada y la firma
      setMensaje(await cim.ejecutar(accion));
    } catch (e) {
      setMensaje(`No se pudo ${accion} la cimentación: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const soltar = () => { if (arrastre.current) { arrastre.current = null; setCursor(null); refrescar((n) => n + 1); } };
  manejadores.current = { onDown, soltar };

  // ---------------------------------------------------------------------------------------------- dibujo
  const e = extensionPlanta(ed);
  const sel = zapatas.find((z) => z.id === seleccion) ?? null;
  const selViga = vigas.find((v) => v.id === seleccion) ?? null;

  /** Cota horizontal o vertical con texto de tamaño constante en pantalla. */
  const cota = (a: [number, number], b: [number, number], texto: string, vertical: boolean, clave: string): ReactNode => {
    const tk = px(4);
    const mx = (X(a[0]) + X(b[0])) / 2, my = (Y(a[1]) + Y(b[1])) / 2;
    return (
      <g key={clave} pointerEvents="none" stroke="var(--sb-cota)" strokeWidth={1} vectorEffect="non-scaling-stroke">
        <line x1={X(a[0])} y1={Y(a[1])} x2={X(b[0])} y2={Y(b[1])} vectorEffect="non-scaling-stroke" />
        {[a, b].map(([x, y], i) => <line key={i} x1={X(x) - tk} y1={Y(y) + tk} x2={X(x) + tk} y2={Y(y) - tk} vectorEffect="non-scaling-stroke" />)}
        <text x={vertical ? 0 : mx} y={vertical ? 0 : my - px(4)} fontSize={px(11)} fill="var(--sb-cota)" stroke="var(--sb-bg)" strokeWidth={px(3)}
              paintOrder="stroke" textAnchor="middle" transform={vertical ? `translate(${mx - px(4)},${my}) rotate(-90)` : undefined}>{texto}</text>
      </g>
    );
  };

  const pinzas = (z: Zapata): ReactNode[] => {
    const s = px(7);
    const lista: [number, number, Lado[], string][] = [
      [(z.x0 + z.x1) / 2, z.y0, ["y0"], "ns-resize"], [(z.x0 + z.x1) / 2, z.y1, ["y1"], "ns-resize"],
      [z.x0, (z.y0 + z.y1) / 2, ["x0"], "ew-resize"], [z.x1, (z.y0 + z.y1) / 2, ["x1"], "ew-resize"],
      [z.x0, z.y0, ["x0", "y0"], "nesw-resize"], [z.x1, z.y1, ["x1", "y1"], "nesw-resize"],
      [z.x1, z.y0, ["x1", "y0"], "nwse-resize"], [z.x0, z.y1, ["x0", "y1"], "nwse-resize"],
    ];
    return lista.map(([x, y, lados, cur]) => (
      <rect key={lados.join()} data-cim="" data-pinza={`${z.id}|${lados.join()}`} x={X(x) - s / 2} y={Y(y) - s / 2} width={s} height={s}
            fill="var(--sb-bg)" stroke="var(--sb-select)" strokeWidth={1.4} vectorEffect="non-scaling-stroke" style={{ cursor: cur }} />
    ));
  };

  const marcaCaptura = (p: PuntoCaptura): ReactNode => {
    const s = px(6), cx = X(p.x), cy = Y(p.y);
    const forma = p.tipo === "centro" ? <circle cx={cx} cy={cy} r={s} />
      : p.tipo === "interseccion" ? <path d={`M${cx - s},${cy - s}L${cx + s},${cy + s}M${cx - s},${cy + s}L${cx + s},${cy - s}`} />
      : p.tipo === "medio" ? <path d={`M${cx},${cy - s}L${cx + s},${cy + s}L${cx - s},${cy + s}Z`} />
      : <rect x={cx - s} y={cy - s} width={2 * s} height={2 * s} />;
    return (
      <g pointerEvents="none" fill="none" stroke="#16a34a" strokeWidth={1.6}>
        {forma}
        <text x={cx + s * 1.6} y={cy - s * 1.6} fontSize={px(10.5)} fill="#16a34a" stroke="var(--sb-bg)" strokeWidth={px(3)} paintOrder="stroke">{p.etiqueta}</text>
      </g>
    );
  };

  const cursorDibujo = cursor && herramienta !== "seleccionar" ? cursor : null;
  const guiasVisibles = cursor?.guias ?? [];

  // Nombres de zapatas y columnas (si la ventana muestra nombres, como las demás plantas), con la letra de la planta de
  // vigas. Dónde van se decide con su tamaño nominal (sin el mínimo en pantalla), para que no salten con el zoom
  const fsNombre = tam(TXT_NOMBRE, k), fsNominal = tam(TXT_NOMBRE, Infinity) / K;   // unidades del dibujo / m
  const conResultados = !!res && mostrar !== "modelo" && mostrar !== "portico";
  const conNombres = !planoCad && vis.nombres;
  // El de la columna, siempre a su derecha como en las demás plantas y en todas las vistas: los rótulos del armado lo
  // esquivan (RotulosResultados). `ocupa`: lo que tapa con su tamaño en pantalla (m)
  const nombresCol = conNombres ? columnas.map((q) => {
    const texto = q.c.seccion || q.c.label, x0 = q.caja.x1 + 0.06, yb = q.caja.y1 + 0.04;
    const caja: Caja = { x0, y0: q.caja.y1, x1: x0 + anchoTexto(texto, fsNominal), y1: yb + fsNominal };
    const ocupa: Caja = { x0, y0: yb - 0.25 * fsNombre / K, x1: x0 + anchoTexto(texto, fsNombre) / K, y1: yb + 0.8 * fsNombre / K };
    return { q, texto, caja, ocupa };
  }) : [];
  const apoyosCaja = planoCad ? [] : [...columnas.map((q) => q.caja), ...placas.map((p) => cajaPuntos(huellaMuro(p)))];
  const nombresZap = conNombres ? zapatas.map((z) => {
    const texto = `${z.id} · ${NOMBRE_TIPO_ZAPATA[z.tipo]}`;
    const l = lugarNombreZapata(z, anchoTexto(texto, fsNominal), fsNominal, apoyosCaja, nombresCol.map((n) => n.caja), zapatas.filter((o) => o !== z), conResultados);
    const [x, y] = l === "dentro_sup" ? [X(z.x0 + 0.06), Y(z.y1) + fsNombre * 1.1] : l === "dentro_inf" ? [X(z.x0 + 0.06), Y(z.y0) - fsNombre * 0.3]
      : l === "fuera_sup" ? [X(z.x0), Y(z.y1) - fsNombre * 0.35] : [X(z.x0), Y(z.y0) + fsNombre];
    // Lo que tapa (m), para los rótulos del armado
    const x0 = x / K, yb = -y / K, ocupa: Caja = { x0, y0: yb - 0.25 * fsNombre / K, x1: x0 + anchoTexto(texto, fsNombre) / K, y1: yb + 0.8 * fsNombre / K };
    return { z, texto, x, y, ocupa };
  }) : [];

  return (
    <div className="absolute inset-0 flex flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1">
        {planoCad && <BotonVistaAutocad fiel={fiel} onCambiar={(f) => cim.setFiel(f, vista)} />}
        <svg ref={svgRef} className="h-full w-full" style={{ cursor: herramienta === "seleccionar" ? "default" : "crosshair", background: planoCad && fiel ? FONDO_AUTOCAD : undefined }}
             onPointerMove={onMove} onPointerLeave={() => { if (!arrastre.current) setCursor(null); }}
             onContextMenu={(ev) => {
               // Clic derecho en una zapata verificada: su memoria de cálculo
               const zap = planoCad ? null : zapataEn(zapatas, ...aMundo(ev));
               if (!zap || !res?.zapatas[zap.id]) return;
               ev.preventDefault();
               const r = svgRef.current!.getBoundingClientRect();
               setMenuZapata({ id: zap.id, px: ev.clientX - r.left, py: ev.clientY - r.top });
             }}
             onDoubleClick={(ev) => {
               // Por posición: al arrastrar, el svg captura el puntero y el destino del evento ya no es la zapata
               const zap = herramienta === "seleccionar" ? zapataEn(zapatas, ...aMundo(ev)) : null;
               if (zap) { cim.setZapataActiva(zap.id); abrirZapata(); return; }
               if (!(ev.target as Element).closest("[data-cim]")) { encuadrar(); }
             }}>
          <g transform={t.toString()}>
            {planoCad ? planoCad.planos.map((pl, i) => <VistaPlanoMuro key={i} plano={pl} X={(xc) => X(xc / 100)} Y={(yc) => Y(yc / 100)} k={K / 100} autocad={fiel ? tinta : undefined} />) : <>
            {/* Ejes y cotas entre ejes: los de la planta de vigas, por fuera de las zapatas de borde */}
            <EjesPlanta ejes={ed.ejes} e={e} k={k} fuera={extension?.fuera} />
            {/* Zapatas: cara superior en la base, espesor hacia abajo */}
            {zapatas.map((z) => {
              const activa = z.id === seleccion;
              return (
                <g key={z.id} data-cim="" data-zapata={z.id} style={{ cursor: editable && herramienta === "seleccionar" ? "move" : undefined }}>
                  {/* Un trazo algo más fino que el de las columnas, que resaltan (jerarquía de las plantas) */}
                  <polygon points={pts(poligonoCaja(z))} fill={activa ? "rgba(14,165,233,0.16)" : "rgba(120,113,108,0.16)"}
                           stroke={activa ? "var(--sb-select)" : "var(--sb-col-stroke)"} strokeWidth={activa ? 1.8 : 0.9} vectorEffect="non-scaling-stroke" />
                  <title>{`${z.id} · zapata ${NOMBRE_TIPO_ZAPATA[z.tipo].toLowerCase()} ${fmt2(z.x1 - z.x0)} × ${fmt2(z.y1 - z.y0)} m · ${z.seccion}`}</title>
                </g>
              );
            })}
            {/* Vigas de cimentación, cortadas en las caras de columnas y zapatas */}
            {piezasVigas.map(({ v, piezas }) => {
              const activa = v.id === seleccion;
              return piezas.map((q, i) => (
                <polygon key={`${v.id}-${i}`} data-cim="" data-vigacim={v.id} points={pts(q.poligono)} fill={activa ? "rgba(14,165,233,0.25)" : "rgba(168,162,158,0.35)"}
                         stroke={activa ? "var(--sb-select)" : "var(--sb-beam-stroke)"} strokeWidth={activa ? 1.6 : 0.8} vectorEffect="non-scaling-stroke"
                         style={{ cursor: editable && herramienta === "seleccionar" ? "pointer" : undefined }}>
                  <title>{`${v.id} · viga de cimentación ${v.seccion}`}</title>
                </polygon>
              ));
            })}
            {/* Resultados del motor (solo si corresponden a la geometría actual) */}
            {res && mostrar !== "modelo" && mostrar !== "portico" && (
              <CapaResultados r={res} mostrar={mostrar} combo={comboPresion} zapatas={zapatas} vigas={vigas} columnas={columnas} placas={placas} X={X} Y={Y} px={px} />
            )}
            {/* Cimientos corridos de los muros de albañilería diseñados (salen de su diseño; centrados o en el lindero) */}
            {huellasCim.map(({ m, pz, lado }) => {
              const b = m.cimiento!.b;
              return (
                <polygon key={`cc-${m.id}`} points={pts(pz)} fill="none"
                         stroke="var(--sb-text-dim)" strokeWidth={0.8} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" pointerEvents="none">
                  <title>{`Cimiento corrido de ${m.label}${lado ? " (en el lindero)" : ""}: ${fmt2(b)} × ${fmt2(m.cimiento!.h)} m`}</title>
                </polygon>
              );
            })}
            {/* Lindero de los ejes con cimiento excéntrico: a la junta sísmica de la cara del muro */}
            {muros.map((p) => {
              const direccion = Math.abs(p.x2 - p.x1) >= Math.abs(p.y2 - p.y1) ? "X" as const : "Y" as const;
              const lado = albStore.linderos[ejeMuro({ direccion, eje: [p.x1, p.y1, p.x2, p.y2] })];
              if (!lado) return null;
              const d = lado * (p.espesor / 2 + JUNTA_LINDERO), [nx, ny] = direccion === "X" ? [0, d] : [d, 0];
              return <line key={`ld-${p.id}`} x1={X(p.x1 + nx)} y1={Y(p.y1 + ny)} x2={X(p.x2 + nx)} y2={Y(p.y2 + ny)} stroke="var(--sb-text)" strokeWidth={1.6}
                           strokeDasharray="12 3 2 3" vectorEffect="non-scaling-stroke" pointerEvents="none" />;
            })}
            {/* Muros y columnas que arrancan en la base */}
            {/* Unidos en sus encuentros (L, T, C) como en las demás plantas: un relleno por material y su borde exterior */}
            {(["alb", "conc"] as const).map((k) => {
              const alba = reglaMuroAlb(useBeamStore.getState().config, colorArea);
              const ms = muros.filter((p) => (alba(p) ? "alb" : "conc") === k);
              if (!ms.length) return null;
              const bordes = [...repartirBordes(murosUnidos.bordes, muros).entries()].filter(([p]) => (alba(p) ? "alb" : "conc") === k).flatMap(([, bs]) => bs);
              return (
                <g key={`m${k}`} pointerEvents="none">
                  <path d={trazoMurosUnidos(ms.map((p) => murosUnidos.contornos.get(p.id) ?? (huellaMuro(p) as [number, number][])), ([x, y]) => `${X(x)},${Y(y)}`)} fillRule="nonzero" fill={`var(--sb-wall-${k})`} fillOpacity={0.92} />
                  <path d={bordes.map(([a, b]) => `M${X(a[0])},${Y(a[1])}L${X(b[0])},${Y(b[1])}`).join("")} fill="none" stroke={`var(--sb-wall-${k}-stroke)`} strokeWidth={1} vectorEffect="non-scaling-stroke" />
                </g>
              );
            })}
            {columnas.map((q) => (
              <polygon key={q.c.id} pointerEvents="none" points={pts(q.huella)} fill={q.c.id === inicio?.id ? "rgba(14,165,233,0.45)" : "var(--sb-col-fill)"}
                       stroke="var(--sb-col-stroke)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            ))}
            {res && mostrar !== "modelo" && mostrar !== "portico" && (
              <RotulosResultados r={res} mostrar={mostrar} zapatas={zapatas} X={X} Y={Y} px={px} evitar={[...nombresCol, ...nombresZap].map((n) => n.ocupa)} />
            )}
            {/* Nombres de zapatas y columnas por encima de todo (zapatas, vigas, muros, contornos y colores de D/C): en gris
                oscuro y con el halo del fondo, se leen sobre cualquier color; en el lugar de siempre, como en las demás plantas */}
            {conNombres && (
              <g pointerEvents="none" fontSize={fsNombre} fill="var(--sb-cota)" stroke="var(--sb-bg)" strokeWidth={px(2.5)} strokeLinejoin="round" paintOrder="stroke">
                {nombresZap.map(({ z, texto, x, y }) => <text key={`nz-${z.id}`} x={x} y={y}>{texto}</text>)}
                {nombresCol.map(({ q, texto }) => <text key={`nc-${q.c.id}`} x={X(q.caja.x1 + 0.06)} y={Y(q.caja.y1 + 0.04)}>{texto}</text>)}
              </g>
            )}
            {/* Selección: pinzas y cotas */}
            {sel && (
              <g>
                {cota([sel.x0, sel.y1 + px(18) / K], [sel.x1, sel.y1 + px(18) / K], fmt2(sel.x1 - sel.x0), false, "cx")}
                {cota([sel.x1 + px(18) / K, sel.y0], [sel.x1 + px(18) / K, sel.y1], fmt2(sel.y1 - sel.y0), true, "cy")}
                {pinzas(sel)}
              </g>
            )}
            {/* Líneas guía y lo que se está dibujando */}
            {guiasVisibles.map((g, i) => (
              <line key={`g${i}`} pointerEvents="none" stroke="#16a34a" strokeWidth={0.8} strokeDasharray="6 4" vectorEffect="non-scaling-stroke"
                    {...(g.eje === "x" ? { x1: X(g.valor), x2: X(g.valor), y1: Y(e.y1 + 50), y2: Y(e.y0 - 50) } : { y1: Y(g.valor), y2: Y(g.valor), x1: X(e.x0 - 50), x2: X(e.x1 + 50) })} />
            ))}
            {esquina && cursorDibujo && (() => {
              const r: Caja = { x0: Math.min(esquina[0], cursorDibujo.x), y0: Math.min(esquina[1], cursorDibujo.y), x1: Math.max(esquina[0], cursorDibujo.x), y1: Math.max(esquina[1], cursorDibujo.y) };
              return (
                <g pointerEvents="none">
                  <polygon points={pts(poligonoCaja(r))} fill="rgba(14,165,233,0.10)" stroke="var(--sb-select)" strokeDasharray="5 3" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
                  {cota([r.x0, r.y1 + px(18) / K], [r.x1, r.y1 + px(18) / K], fmt2(r.x1 - r.x0), false, "px")}
                  {cota([r.x1 + px(18) / K, r.y0], [r.x1 + px(18) / K, r.y1], fmt2(r.y1 - r.y0), true, "py")}
                </g>
              );
            })()}
            {inicio && cursorDibujo && (
              <line pointerEvents="none" x1={X(inicio.x)} y1={Y(inicio.y)} x2={X(cursorDibujo.x)} y2={Y(cursorDibujo.y)}
                    stroke="var(--sb-select)" strokeWidth={1.2} strokeOpacity={0.8} strokeDasharray="6 3" vectorEffect="non-scaling-stroke" />
            )}
            {herramienta === "zapata_punto" && cursorDibujo && (
              <polygon pointerEvents="none" points={pts(poligonoCaja((() => {
                const col = cursorDibujo.punto?.columna ? columnas.find((q) => q.c.id === cursorDibujo.punto!.columna) : columnaEn(cursorDibujo.x, cursorDibujo.y);
                return col ? zapataParaColumna(col, columnas, muros) : zapataEnPunto(cursorDibujo.x, cursorDibujo.y);
              })()))} fill="rgba(14,165,233,0.08)" stroke="var(--sb-select)" strokeDasharray="5 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            )}
            {cursorDibujo?.punto && marcaCaptura(cursorDibujo.punto)}
            </>}
          </g>
        </svg>
        {menuZapata && (
          <div className="absolute z-30 rounded-[4px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] py-[2px] text-[11px] shadow-md" style={{ left: menuZapata.px, top: menuZapata.py }}>
            <button type="button" className="block w-full whitespace-nowrap px-3 py-[5px] text-left hover:bg-[var(--sb-hover-ui)]"
                    onClick={() => { cim.setZapataActiva(menuZapata.id); setMenuZapata(null); abrirModal("memoria_zapata"); }}>
              Memoria de cálculo de {menuZapata.id}
            </button>
          </div>
        )}
        {editable && (sel || selViga) && (
          <PanelSeleccion zapata={sel} viga={selViga} res={res}
                          onTipo={(tipo) => sel && actualizarZapata(sel.id, { tipo, tipoManual: true })}
                          onLados={(lx, ly) => sel && actualizarZapata(sel.id, { x1: sel.x0 + lx, y1: sel.y0 + ly, ...clasificar({ ...sel, x1: sel.x0 + lx, y1: sel.y0 + ly }, sel.tipoManual, sel.tipo) })}
                          onQuitar={() => quitar((sel?.id ?? selViga?.id)!)} />
        )}
        {res && !planoCad && mostrar !== "plano" && mostrar !== "portico" && <LeyendaResultados r={res} mostrar={mostrar} combo={comboPresion} />}
        {rPortico && (faltaVigas > 0 || faltaColumnas > 0) && (
          <AvisoArmado verFallas posicion="left-1.5 top-7" vigas={{
            total: rPortico.vigas.length, disenadas: rPortico.vigas.length - faltaVigas, fallan: 0, ocupado: ocupadoVigas, boton: "Diseñar faltantes",
            disenar: () => void useBeamStore.getState().disenarFaltantes(),
          }} columnas={{
            total: columnasPortico.length, disenadas: columnasPortico.length - faltaColumnas, fallan: 0, ocupado: ocupadoColumnas, boton: "Diseñar todo",
            disenar: () => void disenarColumnas(),
          }} />
        )}
        {!columnas.length && (
          <div className="pointer-events-none absolute inset-x-0 top-3 text-center text-[11px] text-[var(--sb-text-dim)]">El modelo no tiene columnas en el primer piso.</div>
        )}
      </div>
      <CintaBase herramienta={herramienta} setHerramienta={setHerramienta} z={base.z}
                 paso={esquina ? "Esquina opuesta" : inicio ? "Otro apoyo" : null}
                 calculando={cim.calculando} ejecutar={(a) => void ejecutar(a)} hayResultado={!!cim.resultado} vigente={vigente}
                 mostrar={mostrar} setMostrar={(m) => cim.setMostrar(m, vista)} combos={cim.resultado?.combinaciones.filter((c) => c.tipo === "servicio").map((c) => c.nombre) ?? []}
                 combo={comboPresion} setCombo={(c) => cim.setComboPresion(c, vista)} sinColumnas={!columnas.length} conCimientos={cimientos.length > 0} conAlbanileria={conAlbanileria}
                 ejes={ejesPortico} eje={ejePortico} setEje={(e) => cim.setEjePortico(e, vista)} onPortico={portico ? () => void enviarPortico() : null} />
    </div>
  );
}

/** Zapata o viga seleccionada: tipo, dimensiones y sección (editables) y, si hay resultado vigente, lo que gobierna. */
function PanelSeleccion({ zapata, viga, res, onTipo, onLados, onQuitar }: {
  zapata: Zapata | null; viga: VigaCimentacion | null; res: ResultadoCimentacion | null; onTipo: (t: TipoZapata) => void;
  onLados: (lx: number, ly: number) => void; onQuitar: () => void;
}) {
  const { seccionesZapata, seccionesViga, asignarSeccion } = useCimentacionStore();
  const [lx, setLx] = useState(""), [ly, setLy] = useState("");
  useEffect(() => { if (zapata) { setLx((zapata.x1 - zapata.x0).toFixed(2)); setLy((zapata.y1 - zapata.y0).toFixed(2)); } }, [zapata]);
  const aplicar = () => {
    const a = parseFloat(lx), b = parseFloat(ly);
    if (zapata && Number.isFinite(a) && Number.isFinite(b) && a >= MIN_LADO && b >= MIN_LADO) onLados(a, b);
  };
  const rz = zapata ? res?.zapatas[zapata.id] : undefined;
  const rv = viga ? res?.vigas[viga.id] : undefined;
  const dim = "text-[var(--sb-text-dim)]";
  const dc = (v: number) => <b className={v > 1 ? "text-[var(--sb-fail)]" : ""}>{v.toFixed(2)}</b>;
  const sel = (valor: string, opciones: string[], id: string) => (
    <select className="sb-input h-[19px] px-0.5 text-[11px]" value={valor} onChange={(e) => asignarSeccion(id, e.target.value)}>
      {opciones.map((n) => <option key={n}>{n}</option>)}
    </select>
  );
  return (
    <div className="absolute left-1.5 top-1.5 flex max-w-[300px] flex-col gap-1 rounded-[3px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] p-1.5 text-[11px] shadow">
      {zapata ? (
        <>
          <div className="flex items-center gap-1.5">
            <b>{zapata.id}</b>
            <select className="sb-input h-[19px] px-0.5 text-[11px]" value={zapata.tipo} onChange={(e) => onTipo(e.target.value as TipoZapata)}>
              {(Object.keys(NOMBRE_TIPO_ZAPATA) as TipoZapata[]).map((k) => <option key={k} value={k}>{NOMBRE_TIPO_ZAPATA[k]}</option>)}
            </select>
            {sel(zapata.seccion, seccionesZapata.map((s) => s.nombre), zapata.id)}
          </div>
          <div className="flex items-center gap-1">
            <span className={dim}>X</span>
            <input className="sb-input h-[19px] w-[52px] px-1 text-[11px]" value={lx} onChange={(e) => setLx(e.target.value)} onBlur={aplicar} onKeyDown={(e) => e.key === "Enter" && aplicar()} />
            <span className={dim}>× Y</span>
            <input className="sb-input h-[19px] w-[52px] px-1 text-[11px]" value={ly} onChange={(e) => setLy(e.target.value)} onBlur={aplicar} onKeyDown={(e) => e.key === "Enter" && aplicar()} />
            <span className={dim}>m · h {fmt2(zapata.espesor)}</span>
          </div>
          {rz && (
            <div className="grid grid-cols-[auto_1fr] gap-x-2 border-t border-[var(--sb-border)] pt-1">
              <span className={dim}>Presión</span><span>{rz.presion.max.toFixed(2)} / {rz.presion.admisible.toFixed(2)} kgf/cm² · {dc(rz.presion.dc)}</span>
              <span className={dim}>Contacto</span><span>{(rz.contacto.min * 100).toFixed(0)} % ({(rz.contacto.requerido * 100).toFixed(0)} % mín.)</span>
              <span className={dim}>Asentamiento</span><span>{rz.asentamiento.max.toFixed(2)} cm</span>
              {Object.entries(rz.punzonamiento).map(([k, v]) => (
                <span key={k} className="contents"><span className={dim}>Punzonamiento</span><span>{etiquetaElemento(k)} · {dc(v.dc)}</span></span>
              ))}
              <span className={dim}>Corte X / Y</span><span>{dc(rz.corte.x.dc)} / {dc(rz.corte.y.dc)}</span>
              <span className={dim}>Acero X</span><span>{rz.flexion.x.armado_inf ?? "—"}{rz.flexion.x.armado_sup ? ` · sup. ${rz.flexion.x.armado_sup}` : ""}</span>
              <span className={dim}>Acero Y</span><span>{rz.flexion.y.armado_inf ?? "—"}{rz.flexion.y.armado_sup ? ` · sup. ${rz.flexion.y.armado_sup}` : ""}</span>
            </div>
          )}
          {rz?.fallas.map((f) => <div key={f} className="text-[var(--sb-fail)]">{f}</div>)}
        </>
      ) : viga ? (
        <>
          <div className="flex items-center gap-1.5"><b>{viga.id}</b>{sel(viga.seccion, seccionesViga.map((s) => s.nombre), viga.id)}</div>
          {rv && (
            <div className="grid grid-cols-[auto_1fr] gap-x-2 border-t border-[var(--sb-border)] pt-1">
              <span className={dim}>Mu+ / Mu−</span><span>{rv.mu_pos.toFixed(1)} / {rv.mu_neg.toFixed(1)} tonf·m</span>
              <span className={dim}>Inferior</span><span>{rv.armado_inf ?? "—"}</span>
              <span className={dim}>Superior</span><span>{rv.armado_sup ?? "—"}</span>
              <span className={dim}>Vu / ϕVc</span><span>{rv.vu.toFixed(1)} / {rv.phi_vc.toFixed(1)} tonf</span>
              {rv.av_s > 0 && <><span className={dim}>Estribos</span><span>Av/s ≥ {rv.av_s.toFixed(1)} cm²/m</span></>}
            </div>
          )}
          {rv?.fallas.map((f) => <div key={f} className="text-[var(--sb-fail)]">{f}</div>)}
        </>
      ) : null}
      <button className="sb-btn flex h-[20px] items-center justify-center gap-1 text-[11px]" onClick={onQuitar}><Trash2 size={11} /> Borrar</button>
    </div>
  );
}

/** Etiqueta de plano de una columna («T1-C3» → «C3») o placa. */

/** Cinta de la planta de la base: modelado, motor (Proponer, Verificar, Optimizar) y resultados a mostrar. */
function CintaBase({ herramienta, setHerramienta, z, paso, calculando, ejecutar, hayResultado, vigente, mostrar, setMostrar, combos, combo, setCombo, sinColumnas,
  conCimientos, conAlbanileria, ejes, eje, setEje, onPortico }: {
  herramienta: HerramientaCim; setHerramienta: (h: HerramientaCim) => void; z: number; paso: string | null;
  calculando: AccionMotor | null; ejecutar: (a: AccionMotor) => void; hayResultado: boolean; vigente: boolean;
  mostrar: MostrarCim; setMostrar: (m: MostrarCim) => void; combos: string[]; combo: string; setCombo: (c: string) => void; sinColumnas: boolean;
  /** Hay cimientos corridos de albañilería diseñados: el plano se puede ver aunque no haya zapatas verificadas. */
  conCimientos: boolean;
  /** Proyecto con albañilería: herramienta para llevar los cimientos corridos al lindero. */
  conAlbanileria: boolean;
  ejes: string[]; eje: string | null; setEje: (e: string) => void; onPortico: (() => void) | null;
}) {
  // Sin resultado solo se ve el modelo, un pórtico (sin cimentación) o el plano de los cimientos corridos
  const opciones = (Object.keys(NOMBRE_MOSTRAR) as MostrarCim[]).filter((k) => hayResultado || k === "modelo" || (k === "portico" && ejes.length) || (k === "plano" && conCimientos));
  // Herramientas solo con icono; el nombre va en el tooltip
  const boton = (h: HerramientaCim, icono: ReactNode, titulo: string) => (
    <button title={titulo} aria-label={titulo} onClick={() => setHerramienta(herramienta === h && h !== "seleccionar" ? "seleccionar" : h)}
            className={`flex h-[19px] w-[22px] items-center justify-center rounded-[2px] ${herramienta === h ? "bg-[var(--sb-brand)] text-white" : "hover:bg-[var(--sb-hover-bg,rgba(0,0,0,0.06))]"}`}>
      {icono}
    </button>
  );
  const accion = (a: AccionMotor, texto: string, titulo: string) => (
    <button title={titulo} disabled={!!calculando || sinColumnas} onClick={() => ejecutar(a)}
            className="sb-btn flex h-[19px] items-center gap-1 px-1.5 text-[10.5px] disabled:opacity-50">
      {calculando === a && <Loader2 size={11} className="animate-spin" />}{texto}
    </button>
  );
  const sep = <span className="mx-1 h-[14px] w-px bg-[var(--sb-border)]" />;
  return (
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[3px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      {mostrar === "modelo" && <>
      {boton("seleccionar", <MousePointer2 size={12} />, "Seleccionar")}
      {boton("zapata_punto", <IcoZapataAislada size={14} />, "Zapata 1×1")}
      {boton("zapata_rect", <IcoZapataRect size={14} />, "Zapata rectangular")}
      {boton("viga", <IcoVigaCim size={14} />, "Viga de cimentación")}
      {conAlbanileria && boton("lindero", <IcoCimientoCorrido size={14} />, "Cimiento corrido en el lindero: clic junto al muro, del lado del lindero")}
      {sep}
      </>}
      {accion("proponer", "Proponer", "Zapatas aisladas óptimas (y combinadas en las placas)")}
      {accion("verificar", "Verificar", "Analizar y verificar la geometría actual")}
      {accion("optimizar", "Optimizar", "Redimensionar conservando tipos, bordes al ras, combinadas y vigas")}
      {sep}
      <select className="sb-input h-[19px] px-0.5 text-[10.5px]" value={mostrar} disabled={opciones.length < 2} onChange={(e) => setMostrar(e.target.value as MostrarCim)}>
        {opciones.map((k) => <option key={k} value={k}>{NOMBRE_MOSTRAR[k]}</option>)}
      </select>
      {mostrar === "portico" && (<>
        <select className="sb-input h-[19px] px-0.5 text-[10.5px]" value={eje ?? ""} onChange={(e) => setEje(e.target.value)}>
          {ejes.map((q) => <option key={q} value={q}>Eje {q}</option>)}
        </select>
        <button className="sb-btn h-[19px] px-1.5 text-[10.5px] disabled:opacity-50" disabled={!onPortico} onClick={() => onPortico?.()}
                title="Plano en AutoCAD">Plano en AutoCAD</button>
      </>)}
      {mostrar === "presion" && hayResultado && (
        <select className="sb-input h-[19px] px-0.5 text-[10.5px]" value={combo} onChange={(e) => setCombo(e.target.value)}>
          {/* El valor es el nombre del motor; se lee como «1.25(CM+CV)+SX», igual que en toda la app */}
          {["Envolvente", ...combos].map((c) => <option key={c} value={c}>{nombreCombo(c)}</option>)}
        </select>
      )}
      {hayResultado && !vigente && <span className="ml-1 text-[var(--sb-label-orange)]">Sin verificar</span>}
      {paso && <span className="ml-2 truncate text-[var(--sb-text-dim)]">{paso}</span>}
      <span className="ml-auto text-[var(--sb-text-dim)]">Base · Z = {z.toFixed(2)} m</span>
    </div>
  );
}
