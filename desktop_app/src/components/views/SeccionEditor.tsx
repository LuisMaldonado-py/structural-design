import { FondoCuadricula } from "./FondoCuadricula";
import { Maximize, Minus, Plus, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { modoBackend } from "../../api/backend";
import { useBeamStore } from "../../store/useBeamStore";
import { useColumnStore, type HerramientaSeccion } from "../../store/useColumnStore";
import { COLOR_SECCION, colorPieza } from "../../lib/coloresSeccion";
import { FONDO_AUTOCAD, setVistaAutocadFiel, tintaAutocad, useVistaAutocadFiel } from "../../lib/estiloAutocad";
import { nombreSeccion, planoColumna } from "../../lib/planoColumna";
import { BotonVistaAutocad, VistaPlanoMuro } from "./VistaPlanoMuro";
import { BarraMenus } from "../ui/MenuDesplegable";
import { menuArchivoColumna } from "./menuArchivoColumna";
import { COTA_FILA, COTA_SEP, Cota } from "./cotasSeccion";
import { separacionesExternas, textoSeparacion } from "../../lib/separacionesSeccion";
import type { CapaSeccion } from "../../store/useColumnStore";
import type { ArmadoSeccion, BarraSeccion, ElementoAdicional, PiezaSeccion, ResultadoColumna } from "../../types/columnaDTO";

const FS = 9;
export const DIAMETROS_COLUMNA = ['Ø1/2"', 'Ø5/8"', 'Ø3/4"', 'Ø1"'];
export const DIAMETROS_ESTRIBO = ['Ø3/8"', 'Ø1/2"'];
const TMA = 2.54;   // tamaño máximo del agregado (cm), el de columnas/verificaciones.py

type P2 = [number, number];

/** Clave del grupo de armado de una barra: "Laterales X" → "laterales_x". */
export function claveGrupo(grupo: string, armado: ArmadoSeccion): string | null {
  // «Ancho del ala» → ancho_ala; las barras de una sección circular están en barras_1
  const k = grupo.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim().replace(/\s+del\s+/g, " ").replace(/\s+/g, "_");
  return k in armado ? k : `${k}_1` in armado ? `${k}_1` : null;
}

function dentro(pol: P2[], x: number, y: number): boolean {
  let d = false;
  for (let i = 0, j = pol.length - 1; i < pol.length; j = i++) {
    const [xi, yi] = pol[i], [xj, yj] = pol[j];
    if ((yi > y) !== (yj > y) && x < xi + ((y - yi) * (xj - xi)) / (yj - yi)) d = !d;
  }
  return d;
}

/** Vértices de un elemento transversal (misma regla que columnas.estribos.ElementoTransversal.vertices). */
function verticesElemento(tipo: string, a: BarraSeccion, b: BarraSeccion, caja: number[]): P2[] {
  if (tipo === "Estribo") return [[a.x, a.y], [b.x, a.y], [b.x, b.y], [a.x, b.y]];
  if (tipo === "Rombo") {
    const cx = (caja[0] + caja[2]) / 2, cy = (caja[1] + caja[3]) / 2, hx = (caja[2] - caja[0]) / 2, hy = (caja[3] - caja[1]) / 2;
    const horizontal = (p: BarraSeccion) => Math.abs(p.y - cy) / hy >= Math.abs(p.x - cx) / hx;
    let A = a, B = b;
    if (horizontal(B) && !horizontal(A)) { A = b; B = a; }
    return [[A.x, A.y], [B.x, B.y], [A.x, 2 * cy - A.y], [2 * cx - B.x, B.y]];
  }
  return [[a.x, a.y], [b.x, b.y]];
}

/** Elementos que se agregan eligiendo dos barras sobre la sección. */
const HERRAMIENTAS: { id: HerramientaSeccion; texto: string; titulo: string; ayuda: string }[] = [
  { id: "estribo", texto: "Estribo", titulo: "Agrega un estribo: clic en dos barras en esquinas opuestas.", ayuda: "elija dos barras en esquinas opuestas" },
  { id: "grapa", texto: "Grapa", titulo: "Agrega una grapa: clic en dos barras enfrentadas.", ayuda: "elija dos barras enfrentadas" },
  { id: "rombo", texto: "Rombo", titulo: "Agrega un rombo: clic en una barra de cara horizontal y otra de cara vertical.", ayuda: "elija una barra de cara horizontal y otra de cara vertical" },
];

/** Distancia de un punto al contorno de la sección (cm). */
function distanciaContorno(pol: P2[], x: number, y: number): number {
  let d = Infinity;
  pol.forEach(([ax, ay], i) => {
    const [bx, by] = pol[(i + 1) % pol.length];
    const lx = bx - ax, ly = by - ay;
    const u = Math.max(0, Math.min(1, ((x - ax) * lx + (y - ay) * ly) / (lx * lx + ly * ly || 1)));
    d = Math.min(d, Math.hypot(x - ax - u * lx, y - ay - u * ly));
  });
  return d;
}

export interface Separacion { a: BarraSeccion; b: BarraSeccion; libre: number; requerido: number }

/** Separación libre entre barras vecinas de cada cara, con el mínimo de E.060 7.6.3 (como columnas/verificaciones.py). */
export function separaciones(s: Pick<ResultadoColumna["seccion"], "circular" | "barras" | "contorno" | "rc">): Separacion[] {
  const par = (a: BarraSeccion, b: BarraSeccion): Separacion => ({
    a, b, libre: Math.hypot(a.x - b.x, a.y - b.y) - a.db / 2 - b.db / 2, requerido: Math.max(1.5 * Math.max(a.db, b.db), 4, 1.33 * TMA),
  });
  if (s.circular) {
    const o = [...s.barras].sort((p, q) => Math.atan2(p.y, p.x) - Math.atan2(q.y, q.x));
    return o.map((b, i) => par(b, o[(i + 1) % o.length]));
  }
  const pol = s.contorno, tope = s.rc + 5;
  const out: Separacion[] = [];
  const filas = (clave: (b: BarraSeccion) => number, orden: (b: BarraSeccion) => number) => {
    const grupos: BarraSeccion[][] = [];
    s.barras.forEach((b) => {
      const g = grupos.find((q) => Math.abs(clave(q[0]) - clave(b)) < 0.6);
      if (g) g.push(b); else grupos.push([b]);
    });
    grupos.forEach((g) => [...g].sort((p, q) => orden(p) - orden(q)).forEach((b, i, l) => {
      const sig = l[i + 1];
      if (!sig) return;
      const mx = (b.x + sig.x) / 2, my = (b.y + sig.y) / 2;
      // Solo barras vecinas sobre una misma cara, no las que se enfrentan a través de la sección
      if (dentro(pol, mx, my) && distanciaContorno(pol, mx, my) <= tope) out.push(par(b, sig));
    }));
  };
  filas((b) => b.y, (b) => b.x);
  filas((b) => b.x, (b) => b.y);
  return out;
}

/** Círculo que señala dónde está el problema que eligió el usuario. */
function AnilloAlerta({ c, r }: { c: [number, number]; r: number }) {
  return (
    <circle cx={c[0]} cy={c[1]} r={r} fill="rgba(220, 38, 38, 0.1)" stroke="#dc2626" strokeWidth={1.6} strokeDasharray="4 2" pointerEvents="none">
      <animate attributeName="stroke-opacity" values="1;0.25;1" dur="1.2s" repeatCount="indefinite" />
    </circle>
  );
}

/** Coordenadas distintas de una lista, ordenadas. */
const unicos = (v: number[]) => [...v].sort((p, q) => p - q).filter((x, i, l) => i === 0 || x - l[i - 1] > 0.5);

/** Pieza transversal seleccionada y dónde abrir su cuadro. */
interface Seleccion { nombre: string; px: number; py: number }

const ZOOM_MIN = 0.5, ZOOM_MAX = 12;

/**
 * Cara de cada grupo de barras en la sección sin girar, respecto al centro de su caja (cm): punto de la cara y normal
 * hacia afuera. T: ala arriba y alma abajo. L: ala X abajo y ala Y a la izquierda (columnas/secciones.py).
 */
function caraDeGrupos(s: ResultadoColumna["seccion"]): { clave: string; x: number; y: number; nx: number; ny: number }[] {
  const q = s.armado as unknown as Record<string, number>;
  if (s.circular) return [{ clave: "barras_1", x: 0, y: s.D / 2, nx: 0, ny: 1 }];
  if (s.tipo === "T") {
    const { bf, h, tf, bw } = q;
    return [
      { clave: "ala_izquierda", x: -(bf + bw) / 4, y: h / 2, nx: 0, ny: 1 }, { clave: "ala_derecha", x: (bf + bw) / 4, y: h / 2, nx: 0, ny: 1 },
      { clave: "ancho_ala", x: bf / 2, y: h / 2 - tf / 2, nx: 1, ny: 0 }, { clave: "alma", x: bw / 2, y: -tf / 2, nx: 1, ny: 0 },
      { clave: "ancho_alma", x: 0, y: -h / 2, nx: 0, ny: -1 },
    ];
  }
  if (s.tipo === "L") {
    const { bx, by, tx, ty } = q;
    return [
      { clave: "ala_x", x: tx / 2, y: -by / 2, nx: 0, ny: -1 }, { clave: "ala_y", x: -bx / 2, y: ty / 2, nx: -1, ny: 0 },
      { clave: "ancho_ala_x", x: bx / 2, y: -by / 2 + ty / 2, nx: 1, ny: 0 }, { clave: "ancho_ala_y", x: -bx / 2 + tx / 2, y: by / 2, nx: 0, ny: 1 },
    ];
  }
  const [x0, y0, x1, y1] = s.caja;
  return [{ clave: "laterales_x", x: 0, y: (y1 - y0) / 2, nx: 0, ny: 1 }, { clave: "laterales_y", x: (x1 - x0) / 2, y: 0, nx: 1, ny: 0 }];
}

/** Caras de los grupos con la sección girada (giro horario): punto respecto al centro de la caja y normal redondeada. */
function carasGiradas(s: ResultadoColumna["seccion"]): { clave: string; x: number; y: number; nx: number; ny: number }[] {
  const a = (s.giro * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  return caraDeGrupos(s).map(({ clave, x, y, nx, ny }) => ({
    clave, x: x * cos + y * sin, y: -x * sin + y * cos, nx: Math.round(nx * cos + ny * sin), ny: Math.round(-nx * sin + ny * cos),
  }));
}

/** Ancho que se reserva junto a la sección para un control de grupo (px). */
const CHIP_RESERVA = 105;

/** Editor de la sección armada: todo se edita sobre la sección, seleccionando barras y piezas transversales (R, T, L y circular). */
export function SeccionEditor({ r }: { r: ResultadoColumna }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tam, setTam] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setTam({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const cs = useColumnStore();
  const setMensaje = useBeamStore((q) => q.setMensaje);
  const [primera, setPrimera] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [grupoHover, setGrupoHover] = useState<string | null>(null);
  const [piezaHover, setPiezaHover] = useState<string | null>(null);
  const [sel, setSel] = useState<Seleccion | null>(null);
  const [grupoSel, setGrupoSel] = useState<string | null>(null);
  const [vista, setVista] = useState({ z: 1, ox: 0, oy: 0 });
  const arrastre = useRef<{ x: number; y: number; ox: number; oy: number; movio: boolean } | null>(null);
  const seMovio = useRef(false);
  // Etiquetas de grupo movidas a mano, por forma de sección: se conservan al pasar a otra columna igual
  const [desplChip, setDesplChip] = useState<Record<string, P2>>({});
  const moverChip = useRef<{ clave: string; x: number; y: number; dx: number; dy: number } | null>(null);
  const { w, h } = tam;
  const s = r.seccion;
  const [x0, y0, x1, y1] = s.caja;
  const capa = cs.capaSeccion;
  const esCad = capa === "cad", esArmado = !esCad;
  // AUTOCAD fiel: la celda del cuadro de columnas tal como sale en AutoCAD (fondo oscuro, colores de capa, rótulos debajo)
  const fiel = useVistaAutocadFiel();
  const cadFiel = esCad && fiel;
  const tinta = useMemo(() => tintaAutocad(), [fiel]);   // eslint-disable-line react-hooks/exhaustive-deps
  // La vista AUTOCAD, fiel o con la apariencia de la app, es el mismo plano que placas, zapatas y losas (VistaPlanoMuro)
  const planoCad = useMemo(() => (esCad ? planoColumna(r) : null), [esCad, r]);
  // Cotas de separación entre barras: fuera de la sección, arriba y a la izquierda (donde no están las de b y h). No van
  // en la vista AUTOCAD, que muestra solo lo que se dibuja en el plano
  const conSep = !s.circular && cs.verSeparacion && !esCad;
  const conChips = esArmado && w > 400 && h > 260;
  // Margen de cada lado (px): solo se reserva espacio para los controles de las caras que los llevan; cotas a la derecha y abajo
  const caras = carasGiradas(s).filter((c) => Array.isArray((s.armado as unknown as Record<string, unknown>)[c.clave]));
  const lado = (nx: number, ny: number) => conChips && caras.some((c) => c.nx === nx && c.ny === ny);
  const extraSep = conSep ? 40 : 0;   // las cotas de separación ocupan el borde izquierdo y el superior
  // Fila inferior y columna derecha: solo si no son el espejo de las opuestas (L, T…); las cotas de b y h se corren afuera
  const sepExt = useMemo(() => (conSep ? separacionesExternas(s.barras) : null), [conSep, s.barras]);
  const extraAbajo = sepExt?.abajo.length ? 24 : 0, extraDer = sepExt?.derecha.length ? 24 : 0;
  const mIzq = (lado(-1, 0) ? CHIP_RESERVA + 14 : 24) + extraSep;
  const mDer = (lado(1, 0) ? 66 + CHIP_RESERVA + 6 : 64) + extraDer;
  const mSup = (esCad ? 128 : lado(0, 1) ? 72 : 56) + extraSep;
  const mInf = (lado(0, -1) ? 100 : 66) + extraAbajo;
  // En la vista fiel se encuadra la celda completa (sección, cotas y rótulos), en cm
  const [fx0, fy0, fx1, fy1] = planoCad ? planoCad.caja.map((v) => v * 100) : [x0, y0, x1, y1];
  // Encuadre inicial: la vista AUTOCAD, la celda completa del plano (con sus rótulos); el armado llena lo que dejan libre los controles de
  // cada cara, sin pasar de la mitad del panel (que no se vea enorme en un panel ancho); la AUTOCAD de la app, un paso más lejos
  const kBase = planoCad
    ? Math.max(0.1, Math.min((w - 40) / (fx1 - fx0), (h - 40) / (fy1 - fy0)))
    : Math.max(0.1, Math.min((w - mIzq - mDer) / (x1 - x0), (h - mSup - mInf) / (y1 - y0), 0.5 * w / (x1 - x0), 0.5 * h / (y1 - y0)) / (esCad ? 1.15 : 1));
  const k = kBase * vista.z;
  const centroX = planoCad ? w / 2 : mIzq + (w - mIzq - mDer) / 2, centroY = planoCad ? h / 2 : mSup + (h - mSup - mInf) / 2;
  const cxp = centroX - ((fx0 + fx1) / 2) * k + vista.ox, cyp = centroY + ((fy0 + fy1) / 2) * k + vista.oy;
  const P = (x: number, y: number): P2 => [cxp + x * k, cyp - y * k];
  const editable = modoBackend() === "electron";
  const armado = s.armado;
  const barra = (n: number) => s.barras.find((b) => b.n === n);
  const herr = cs.herramienta;
  const dosClics = herr !== "seleccion";
  const nombreTipo = herr === "estribo" ? "Estribo" : herr === "rombo" ? "Rombo" : "Grapa";

  useEffect(() => setPrimera(null), [herr, r.id]);
  useEffect(() => { setSel(null); setGrupoSel(null); }, [r.id, herr]);
  useEffect(() => setVista({ z: 1, ox: 0, oy: 0 }), [r.id]);

  /** Acerca o aleja manteniendo fijo el punto (mx, my) del panel. */
  const acercar = (f: number, mx = centroX, my = centroY) => setVista((v) => {
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.z * f)), q = z / v.z;
    return { z, ox: mx - centroX - (mx - centroX - v.ox) * q, oy: my - centroY - (my - centroY - v.oy) * q };
  });
  const acercarRef = useRef(acercar);
  acercarRef.current = acercar;
  // Rueda: nativa, para poder evitar que se desplace el panel
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rueda = (e: WheelEvent) => {
      if ((e.target as HTMLElement).tagName === "SELECT") return;
      e.preventDefault();
      const rc = el.getBoundingClientRect();
      acercarRef.current(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - rc.left, e.clientY - rc.top);
      setSel(null);
    };
    el.addEventListener("wheel", rueda, { passive: false });
    return () => el.removeEventListener("wheel", rueda);
  }, []);
  // Arrastrar la sección para moverla
  useEffect(() => {
    const mover = (e: MouseEvent) => {
      const m = moverChip.current;
      if (m) {
        setDesplChip((q) => ({ ...q, [m.clave]: [m.dx + e.clientX - m.x, m.dy + e.clientY - m.y] }));
        return;
      }
      const a = arrastre.current;
      if (!a) return;
      const dx = e.clientX - a.x, dy = e.clientY - a.y;
      if (!a.movio && Math.hypot(dx, dy) < 4) return;
      a.movio = true;
      seMovio.current = true;
      setSel(null);
      setVista((v) => ({ ...v, ox: a.ox + dx, oy: a.oy + dy }));
    };
    const soltar = () => { arrastre.current = null; moverChip.current = null; };
    window.addEventListener("mousemove", mover);
    window.addEventListener("mouseup", soltar);
    return () => { window.removeEventListener("mousemove", mover); window.removeEventListener("mouseup", soltar); };
  }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setPrimera(null);
      setSel(null);
      setGrupoSel(null);
      cs.setHerramienta("seleccion");
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [cs]);

  const editar = (e: { armado?: ArmadoSeccion; adicionales?: ElementoAdicional[] }, luego?: () => void) => {
    if (!editable) { setMensaje("Editar el armado de columnas requiere la app de escritorio (motor Python)."); return; }
    void cs.editar(e).then(luego).catch((err: unknown) => setMensaje(err instanceof Error ? err.message : String(err)));
  };
  /** Ancla de una barra: su grupo y su posición en la sección sin girar, para que valga también en columnas giradas del grupo. */
  const ancla = (b: BarraSeccion) => {
    const g = (s.giro * Math.PI) / 180, c = Math.cos(g), n = Math.sin(g);
    return { grupo: b.grupo, x: b.x * c - b.y * n, y: b.x * n + b.y * c };
  };
  const nombreLibre = (base: string) => {
    let i = 1;
    while (r.adicionales.some((a) => a.nombre === `${base} ${i}`)) i++;
    return `${base} ${i}`;
  };
  const cambiarCantidad = (clave: string, delta: number) => {
    const g = armado[clave];
    if (!Array.isArray(g)) return;
    const n = Math.max(s.circular && clave === "barras_1" ? 6 : 0, g[0] + delta * (s.circular ? 2 : 1));
    if (n === g[0]) return;
    // Las piezas siguen a sus barras; solo se retiran las que pierden una barra de apoyo
    const antes = r.adicionales.length;
    editar({ armado: { ...armado, [clave]: [n, g[1]] } }, () => {
      const quedan = useColumnStore.getState().disenos[r.id]?.adicionales.length ?? antes;
      if (quedan < antes) setMensaje(`Se retiraron ${antes - quedan} estribo(s), grapa(s) o rombo(s) porque ya no existe una barra donde se apoyaban.`);
    });
  };
  const cambiarDiametro = (clave: string, d: string) => {
    const g = armado[clave];
    editar({ armado: { ...armado, [clave]: Array.isArray(g) ? [g[0], d] : d } });
  };
  const clicBarra = (b: BarraSeccion, ev: React.MouseEvent) => {
    ev.stopPropagation();
    if (seMovio.current) return;
    if (!dosClics) {
      setSel(null);
      setGrupoSel(claveGrupo(b.grupo, armado));
      return;
    }
    if (primera === null) { setPrimera(b.n); return; }
    if (primera === b.n) { setPrimera(null); return; }
    const a = barra(primera)!;
    if (herr === "estribo" && (Math.abs(a.x - b.x) < 1 || Math.abs(a.y - b.y) < 1)) {
      setMensaje("Un estribo necesita dos barras en esquinas opuestas: para dos barras en una misma línea, use una grapa.");
      return;
    }
    editar({ adicionales: [...r.adicionales, { tipo: nombreTipo, i: primera, j: b.n, diametro: s.estribo, nombre: nombreLibre(nombreTipo), ai: ancla(a), aj: ancla(b) }] });
    setPrimera(null);
    cs.setHerramienta("seleccion");
  };
  const seleccionarPieza = (nombre: string, ev: React.MouseEvent) => {
    if (seMovio.current) return;
    const rc = ref.current?.getBoundingClientRect();
    setGrupoSel(null);
    setSel({ nombre, px: ev.clientX - (rc?.left ?? 0), py: ev.clientY - (rc?.top ?? 0) });
  };
  const piezaSel = sel ? s.piezas.find((p) => p.nombre === sel.nombre) : undefined;
  const adicionalDe = (p: PiezaSeccion) => r.adicionales.find((a) => a.nombre === p.elemento);
  const quitarPieza = (p: PiezaSeccion) => {
    const ad = adicionalDe(p);
    if (ad) { editar({ adicionales: r.adicionales.filter((a) => a !== ad) }); setSel(null); }
  };
  const diametroPieza = (p: PiezaSeccion, d: string) => {
    const ad = adicionalDe(p);
    if (ad) editar({ adicionales: r.adicionales.map((a) => (a === ad ? { ...a, diametro: d } : a)) });
    else editar({ armado: { ...armado, estribo: d } });
  };

  // Vista previa del elemento que se está dibujando
  const previa = dosClics && primera !== null && hover !== null && primera !== hover
    ? verticesElemento(nombreTipo, barra(primera)!, barra(hover)!, s.caja) : null;

  // Controles de cantidad por grupo: cada uno junto a su cara, aunque el grupo no tenga barras todavía
  const posChip: Record<string, { left: number; top: number; transform: string }> = {};
  carasGiradas(s).forEach(({ clave, x: xr, y: yr, nx: nxr, ny: nyr }) => {
    const [px, py] = P((x0 + x1) / 2 + xr, (y0 + y1) / 2 + yr);
    // Dentro del panel, y más allá de las cotas en las caras que las llevan
    const ancho = 100, medio = ancho / 2;
    const enH = (v: number) => Math.max(medio + 2, Math.min(v, w - medio - 2)), enV = (v: number) => Math.max(38, Math.min(v, h - 22));
    if (nxr > 0) posChip[clave] = { left: Math.max(2, Math.min(px + (Math.abs(px - P(x1, 0)[0]) < 1 ? 66 : 8), w - ancho - 2)), top: enV(py), transform: "translate(0,-50%)" };
    else if (nxr < 0) posChip[clave] = { left: Math.max(ancho + 2, Math.min(px - 8 - extraSep, w - 2)), top: enV(py), transform: "translate(-100%,-50%)" };
    else if (nyr > 0) posChip[clave] = { left: enH(px), top: enV(py - 8 - extraSep), transform: "translate(-50%,-100%)" };
    else posChip[clave] = { left: enH(px), top: enV(py + (Math.abs(py - P(0, y0)[1]) < 1 ? 66 : 8)), transform: "translate(-50%,0)" };
  });
  const chips = Object.entries(armado).filter(([clave, v]) => Array.isArray(v) && posChip[clave]).map(([clave, v]) => (
    { clave, n: (v as [number, string])[0], d: (v as [number, string])[1] }
  ));
  // Ash mínimo (21.6.4.1): solo se exige en pórticos y dual II; en muros y dual I no se muestra
  const ashX = r.ash.find((a) => a.direccion === "X" && a.exigido), ashY = r.ash.find((a) => a.direccion === "Y" && a.exigido);
  const nombre = (k2: string) => (k2 === "interseccion" ? "Intersección" : k2.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()));
  const seps = separaciones(s);
  const sepMin = seps.length ? seps.reduce((a, q) => (q.libre - q.requerido < a.libre - a.requerido ? q : a)) : null;

  const claveActiva = grupoHover ?? grupoSel;
  // Esquinas e intersección tienen cantidad fija: su etiqueta solo cambia el diámetro
  const fijos = ["esquinas", "interseccion"].filter((c) => typeof armado[c] === "string" && armado[c]);
  const Ash = ({ a, d }: { a: NonNullable<typeof ashX>; d: string }) => {
    const min = a.exento_21_3 ? a.Ash2 : Math.max(a.Ash1, a.Ash2), ok = a.Ash >= min - 1e-9;
    return <span className={ok ? "" : "font-semibold text-[var(--sb-fail)]"} title={a.exento_21_3 ? `Área de ramas en ${d} frente a la mínima: solo (21-4), el núcleo resiste las combinaciones (E.060 21.6.4.1 d)` : `Área de ramas en ${d} frente a la mínima (E.060 21.6.4)`}>Ash {d} = {a.Ash.toFixed(2)} {ok ? "≥" : "<"} {min.toFixed(2)} cm²</span>;
  };
  const Dato = ({ children }: { children: ReactNode }) => <span className="whitespace-nowrap">{children}</span>;

  const claveChip = (clave: string) => `${s.tipo}:${clave}`;
  /** Desplazamiento a mano de una etiqueta, para sumarlo a su posición. */
  const trasladoChip = (clave: string) => {
    const [dx, dy] = desplChip[claveChip(clave)] ?? [0, 0];
    return `translate(${dx}px,${dy}px)`;
  };

  /** Etiqueta de un grupo: cantidad por cara (si se puede cambiar) y diámetro, todo a la vista. Se mueve arrastrando su nombre. */
  const chip = (clave: string, n: number | null, d: string) => (
    <div className="flex flex-col items-start gap-[1px]"
         title={n === null ? `${nombre(clave)}: cantidad fija` : `${nombre(clave)}: barras por cara, repartidas simétricas`}
         onMouseEnter={() => setGrupoHover(clave)} onMouseLeave={() => setGrupoHover(null)}>
      {/* Nombre del grupo: solo texto, encima del control; se arrastra para mover la etiqueta */}
      <span className={`cursor-move select-none whitespace-nowrap px-[1px] text-[9.5px] leading-[11px] hover:text-[var(--sb-text)] ${claveActiva === clave ? "text-[var(--sb-brand)]" : "text-[var(--sb-text-dim)]"}`} title="Arrastra para mover la etiqueta · doble clic: volver a su lugar"
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              const [dx, dy] = desplChip[claveChip(clave)] ?? [0, 0];
              moverChip.current = { clave: claveChip(clave), x: e.clientX, y: e.clientY, dx, dy };
            }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setDesplChip((q) => { const { [claveChip(clave)]: _, ...resto } = q; return resto; });
            }}>{nombre(clave)}</span>
      <div className={`flex h-[18px] items-center gap-[2px] rounded-[3px] border bg-[var(--sb-bg)] pl-[2px] text-[9.5px] shadow-sm ${claveActiva === clave ? "border-[var(--sb-brand)]" : "border-[var(--sb-border-strong)]"}`}>
      {n !== null && <>
        <button type="button" disabled={!editable} title="Una barra menos" onClick={() => cambiarCantidad(clave, -1)} className="flex h-[16px] w-[14px] items-center justify-center hover:bg-[var(--sb-hover-ui)] disabled:opacity-40"><Minus size={9} /></button>
        <span className="min-w-[10px] text-center tabular-nums text-[var(--sb-text)]">{n}</span>
        <button type="button" disabled={!editable} title="Una barra más" onClick={() => cambiarCantidad(clave, 1)} className="flex h-[16px] w-[14px] items-center justify-center hover:bg-[var(--sb-hover-ui)] disabled:opacity-40"><Plus size={9} /></button>
      </>}
      <select disabled={!editable} title="Diámetro del grupo" value={d} onChange={(e) => cambiarDiametro(clave, e.target.value)}
              className="h-[16px] border-0 bg-transparent pr-0 text-[9.5px] text-[var(--sb-text)] outline-none hover:bg-[var(--sb-hover-ui)]">
        {DIAMETROS_COLUMNA.map((q) => <option key={q}>{q}</option>)}
      </select>
      </div>
    </div>
  );

  return (
    <div className="flex h-full w-full flex-col">
      {/* Agregar piezas transversales; lo demás se edita sobre la sección */}
      <div className="flex shrink-0 items-center gap-x-1 whitespace-nowrap border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 py-[3px] text-[10px]">
        <div className="-my-[3px] -ml-1 mr-1 h-[23px]"><BarraMenus menus={[menuArchivoColumna()]} /></div>
        {esArmado && <span className="text-[var(--sb-text-dim)]">Agregar:</span>}
        {esArmado && HERRAMIENTAS.map((t) => (
          <button key={t.id} type="button" title={t.titulo} disabled={!editable || s.circular} onClick={() => cs.setHerramienta(herr === t.id ? "seleccion" : t.id)}
                  className={`h-[17px] rounded-[3px] border px-1.5 disabled:opacity-40 ${herr === t.id ? "border-[var(--sb-brand)] bg-[var(--sb-select-ui)]" : "border-[var(--sb-border)] hover:bg-[var(--sb-hover-ui)]"}`}>{t.texto}</button>
        ))}
        {esArmado && (
          <button type="button" disabled={!editable || s.circular || cs.ocupado}
                  title="Proponer estribos complementarios y grapas: soporte lateral de barras (E.060 7.10.5), Ash mín y cortante (reemplaza los dibujados)"
                  className="h-[17px] rounded-[3px] border border-[var(--sb-border)] px-1.5 hover:bg-[var(--sb-hover-ui)] disabled:opacity-40"
                  onClick={() => void cs.proponerTransversal().then((m) => { if (m) setMensaje(m); }).catch((err: unknown) => setMensaje(err instanceof Error ? err.message : String(err)))}>
            Proponer
          </button>
        )}
        <button type="button" className="sb-btn sb-btn-primary ml-auto !h-[18px] !px-2 !text-[10px] disabled:opacity-40" disabled={(!cs.pendiente[r.id] && r.completo !== false) || cs.ocupado}
                title="Calcula diagramas, verificaciones y armado 3D con la distribución actual"
                onClick={() => void cs.calcular().then((m) => { if (m) setMensaje(m); }).catch((err: unknown) => setMensaje(err instanceof Error ? err.message : String(err)))}>
          {cs.ocupado ? "Calculando…" : "Calcular"}
        </button>
      </div>
      <div ref={ref} className="relative min-h-0 flex-1">
        {esCad && <BotonVistaAutocad fiel={fiel} onCambiar={setVistaAutocadFiel} />}
        {w > 0 && (
          <svg width={w} height={h} className="select-none" style={{ cursor: arrastre.current?.movio ? "grabbing" : "default" }}
               onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); if (e.button === 0 || e.button === 1) { seMovio.current = false; arrastre.current = { x: e.clientX, y: e.clientY, ox: vista.ox, oy: vista.oy, movio: false }; } }}
               onDoubleClick={() => setVista({ z: 1, ox: 0, oy: 0 })}
               onClick={() => { if (!seMovio.current) { setSel(null); setGrupoSel(null); } }}>
            {cadFiel ? <rect width={w} height={h} fill={FONDO_AUTOCAD} /> : <FondoCuadricula w={w} h={h} k={k} ox={P(0, 0)[0]} oy={P(0, 0)[1]} />}
            {planoCad && <VistaPlanoMuro plano={planoCad} X={(xc) => P(xc, 0)[0]} Y={(yc) => P(0, yc)[1]} k={k} autocad={cadFiel ? tinta : undefined} />}
            {/* Sin plano (la vista AUTOCAD lo dibuja con VistaPlanoMuro): la sección de trabajo con su título */}
            {!planoCad && <>
            <text x={w / 2} y={14} fontSize={FS + 0.5} textAnchor="middle" fill="var(--sb-text)" fontWeight={600}>
              {r.label} · {nombreSeccion(r)} · {s.texto_acero}
            </text>
            {s.circular
              ? <circle cx={P(0, 0)[0]} cy={P(0, 0)[1]} r={(s.D / 2) * k} fill={COLOR_SECCION.concreto} stroke={COLOR_SECCION.borde} strokeWidth={0.9} />
              : <polygon points={s.contorno.map(([x, y]) => P(x, y).join(",")).join(" ")} fill={COLOR_SECCION.concreto} stroke={COLOR_SECCION.borde} strokeWidth={0.9} strokeLinejoin="round" />}
            {s.piezas.map((p) => {
              const puntos = p.puntos.map(([x, y]) => P(x, y).join(",")).join(" ");
              const activa = piezaHover === p.nombre || piezaSel?.nombre === p.nombre;
              const ad = adicionalDe(p);
              const grosor = Math.max(0.35, p.db * k * 0.55);
              return (
                <g key={p.nombre} onMouseEnter={() => setPiezaHover(p.nombre)} onMouseLeave={() => setPiezaHover(null)}
                   onClick={(e) => { e.stopPropagation(); if (!dosClics && !esCad) seleccionarPieza(p.nombre, e); }}
                   style={{ cursor: dosClics || esCad ? undefined : "pointer" }}>
                  <polyline points={puntos} fill="none" stroke="transparent" strokeWidth={9} />
                  {/* Resaltado con un halo: la pieza conserva su color (azul, verde o naranja) */}
                  {activa && !dosClics && <polyline points={puntos} fill="none" stroke="var(--sb-select)" strokeOpacity={0.5} strokeWidth={grosor + 4} strokeLinejoin="round" strokeLinecap="round" />}
                  <polyline points={puntos} fill="none" stroke={colorPieza(p)} strokeWidth={grosor} strokeLinejoin="round" strokeLinecap="round" />
                  <title>{ad ? `${ad.nombre} ${ad.diametro}` : `Estribo principal ${s.estribo}`}</title>
                </g>
              );
            })}
            {previa && <polyline points={[...previa, ...(herr === "grapa" ? [] : [previa[0]])].map(([x, y]) => P(x, y).join(",")).join(" ")}
                                 fill="none" stroke="var(--sb-select)" strokeWidth={1.4} strokeDasharray="4 3" pointerEvents="none" />}
            {s.barras.map((b) => {
              const [bx, by] = P(b.x, b.y);
              const rad = Math.max(0.6, (b.db / 2) * k);
              const kG = claveGrupo(b.grupo, armado);
              const enGrupo = !dosClics && kG !== null && kG === claveActiva;
              const activo = hover === b.n || primera === b.n;
              return (
                <g key={b.n} onClick={(e) => { if (esCad) { e.stopPropagation(); return; } clicBarra(b, e); }} style={{ cursor: esCad ? undefined : "pointer" }}
                   onMouseEnter={() => { setHover(b.n); setGrupoHover(kG); }} onMouseLeave={() => { setHover(null); setGrupoHover(null); }}>
                  <circle cx={bx} cy={by} r={rad + 4} fill="transparent" />
                  {enGrupo && <circle cx={bx} cy={by} r={rad + 2.2} fill="none" stroke="var(--sb-select)" strokeWidth={1.4} />}
                  {s.sin_apoyo?.includes(b.n) && <circle cx={bx} cy={by} r={rad + 3.6} fill="none" stroke="var(--sb-fail)" strokeWidth={1.4} strokeDasharray="3 2" />}
                  <circle cx={bx} cy={by} r={rad} fill={activo && dosClics ? "var(--sb-select)" : COLOR_SECCION.barra} />
                  <title>{nombre(kG ?? b.grupo)} · {b.d}{s.sin_apoyo?.includes(b.n) ? " · sin soporte lateral: agrega una grapa o un estribo" : ""}</title>
                </g>
              );
            })}
            {cs.alerta?.startsWith("Soporte") && s.barras.filter((b) => s.sin_apoyo?.includes(b.n)).map((b) => <AnilloAlerta key={b.n} c={P(b.x, b.y)} r={Math.max(2.6, (b.db / 2) * k) + 7} />)}
            {cs.alerta?.startsWith("Separación libre") && sepMin && [sepMin.a, sepMin.b].map((b) => <AnilloAlerta key={b.n} c={P(b.x, b.y)} r={Math.max(2.6, (b.db / 2) * k) + 7} />)}
            {cs.alerta && /^(Cuantía|Estribo mínimo|Estribo circular|Pandeo)/.test(cs.alerta) && (() => {
              const [xa, yb] = P(x0, y0), [xb, yt] = P(x1, y1);
              return <rect x={Math.min(xa, xb) - 5} y={Math.min(yb, yt) - 5} width={Math.abs(xb - xa) + 10} height={Math.abs(yb - yt) + 10} rx={4} fill="none" stroke="#dc2626" strokeWidth={1.6} strokeDasharray="5 3" pointerEvents="none" />;
            })()}
            {conSep && sepExt && (() => {
              // Fuera de la sección: arriba y a la izquierda siempre; abajo y a la derecha solo si no repiten lo de enfrente
              const { arriba, izquierda, abajo, derecha } = sepExt;
              const [xa, yb] = P(x0, y0), [xb, yt] = P(x1, y1);
              // Una cota por separación, con el mismo estilo de las cotas de la sección (líneas auxiliares cortas)
              const cotaH = (g: typeof arriba[number], pos: number, i: number, k2: string, adentro: 1 | -1) =>
                <Cota key={k2} a={P(g.desde, 0)[0]} b={P(g.hasta, 0)[0]} pos={pos} adentro={adentro} texto={textoSeparacion(g)} mal={g.mal} indice={i} />;
              const cotaV = (g: typeof arriba[number], pos: number, i: number, k2: string, adentro: 1 | -1) =>
                <Cota key={k2} vertical a={P(0, g.desde)[1]} b={P(0, g.hasta)[1]} pos={pos} adentro={adentro} texto={textoSeparacion(g)} mal={g.mal} indice={i} />;
              return (
                <g>
                  {arriba.map((g, i) => cotaH(g, Math.min(yt, yb) - COTA_SEP * 0.55, i, `sa${i}`, 1))}
                  {izquierda.map((g, i) => cotaV(g, Math.min(xa, xb) - COTA_SEP * 0.55, i, `si${i}`, 1))}
                  {abajo.map((g, i) => cotaH(g, Math.max(yt, yb) + 14, i, `sb${i}`, -1))}
                  {derecha.map((g, i) => cotaV(g, Math.max(xa, xb) + 14, i, `sd${i}`, -1))}
                </g>
              );
            })()}
            {(() => {
              // Cotas: anchos y alturas parciales en la primera fila (si la sección tiene alas) y totales en la segunda
              const pts: P2[] = s.circular ? [[x0, y0], [x1, y1]] : s.contorno;
              const xs = unicos(pts.map((q) => q[0])), ys = unicos(pts.map((q) => q[1]));
              const [xa, yb] = P(x0, y0), [xb, yt] = P(x1, y1);
              const filaH = xs.length > 2 ? 1 : 0, filaV = ys.length > 2 ? 1 : 0;
              return (
                <g>
                  {filaH > 0 && xs.slice(0, -1).map((x, i) => <Cota key={`h${i}`} a={P(x, 0)[0]} b={P(xs[i + 1], 0)[0]} pos={yb + COTA_SEP + extraAbajo} valor={(xs[i + 1] - x) / 100} />)}
                  <Cota a={xa} b={xb} pos={yb + COTA_SEP + extraAbajo + filaH * COTA_FILA} valor={(x1 - x0) / 100} />
                  {filaV > 0 && ys.slice(0, -1).map((y, i) => <Cota key={`v${i}`} vertical a={P(0, y)[1]} b={P(0, ys[i + 1])[1]} pos={xb + COTA_SEP + extraDer} valor={(ys[i + 1] - y) / 100} />)}
                  <Cota vertical a={yb} b={yt} pos={xb + COTA_SEP + extraDer + filaV * COTA_FILA} valor={(y1 - y0) / 100} />
                </g>
              );
            })()}
            </>}
          </svg>
        )}
        {/* Grupos de barras: junto a su cara (si no hay espacio, en una fila arriba) */}
        {conChips && chips.map((c) => (
          <div key={c.clave} className="absolute z-10" style={{ ...posChip[c.clave], transform: `${trasladoChip(c.clave)} ${posChip[c.clave].transform}` }}>{chip(c.clave, c.n, c.d)}</div>
        ))}
        {esArmado && (
          <div className={`absolute top-[20px] z-10 flex flex-wrap gap-[3px] ${conChips ? "left-1.5 flex-col items-start" : "inset-x-1 justify-center"}`}>
            {fijos.map((c) => <div key={c} style={{ transform: trasladoChip(c) }}>{chip(c, null, String(armado[c]))}</div>)}
            {!conChips && chips.map((c) => <div key={c.clave} style={{ transform: trasladoChip(c.clave) }}>{chip(c.clave, c.n, c.d)}</div>)}
          </div>
        )}
        {/* Capas de visualización: ARMADO (edición) y AUTOCAD (como el plano) */}
        <div className="absolute bottom-1 right-1.5 z-10 flex items-center gap-[2px] rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] p-[2px] text-[9px] shadow-sm">
          {([
            { id: "armado", et: "ARMADO", desc: "Edición del armado" },
            { id: "cad", et: "AUTOCAD", desc: "Plano de la columna" },
          ] as { id: CapaSeccion; et: string; desc: string }[]).map((m) => (
            <button key={m.id} type="button" title={m.desc} onClick={() => { cs.setCapaSeccion(m.id); cs.setHerramienta("seleccion"); setSel(null); setGrupoSel(null); }}
                    className={`rounded-[2px] px-1.5 py-[2px] font-semibold tracking-tight transition-colors ${capa === m.id ? "bg-[var(--sb-brand)] text-white" : "text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)] hover:text-[var(--sb-text)]"}`}>
              {m.et}
            </button>
          ))}
        </div>
        {/* Zoom: rueda del mouse; arrastrar mueve la sección y doble clic la ajusta */}
        <div className="absolute right-1 top-[20px] z-10 flex items-center rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] shadow-sm">
          <button type="button" title="Alejar (rueda del mouse)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => acercar(1 / 1.25)}><ZoomOut size={11} /></button>
          <button type="button" title="Acercar (rueda del mouse)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => acercar(1.25)}><ZoomIn size={11} /></button>
          <button type="button" title="Ajustar al panel (doble clic en la sección)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => setVista({ z: 1, ox: 0, oy: 0 })}><Maximize size={10} /></button>
        </div>
        {/* Cuadro de la pieza transversal seleccionada */}
        {sel && piezaSel && (
          <div className="absolute z-20 w-[170px] rounded-[4px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] p-1.5 text-[10.5px] shadow-lg"
               style={{ left: Math.max(4, Math.min(sel.px + 10, w - 176)), top: Math.max(4, Math.min(sel.py + 10, h - 76)) }}>
            <div className="mb-1 flex items-center">
              <span className="flex-1 truncate font-semibold">{adicionalDe(piezaSel)?.nombre ?? "Estribo principal"}</span>
              <button type="button" title="Cerrar (Esc)" onClick={() => setSel(null)} className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]"><X size={11} /></button>
            </div>
            <label className="mb-1 flex items-center gap-1">
              <span className="flex-1 text-[var(--sb-text-dim)]">Diámetro</span>
              <select className="sb-input h-[18px] w-[66px] px-0.5 text-[10.5px]" disabled={!editable} value={adicionalDe(piezaSel)?.diametro ?? s.estribo} onChange={(e) => diametroPieza(piezaSel, e.target.value)}>
                {DIAMETROS_ESTRIBO.map((d) => <option key={d}>{d}</option>)}
              </select>
            </label>
            {adicionalDe(piezaSel)
              ? <button type="button" disabled={!editable} className="sb-btn h-[19px] w-full disabled:opacity-40" onClick={() => quitarPieza(piezaSel)}>Quitar</button>
              : <p className="text-[9.5px] leading-[12px] text-[var(--sb-text-dim)]">Es obligatorio: no se puede quitar.</p>}
          </div>
        )}
      </div>
      {/* Resumen de la sección */}
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 py-[2px] text-[10px] text-[var(--sb-text-dim)]">
        {/* Sobre la cuantía máxima recomendada (Parámetros de columnas, 4 %): solo este aviso ámbar, no es una falla */}
        <Dato>{s.rho > (cs.config.rho_max_recomendada ?? 0.04) + 1e-9
          ? <b className="text-[var(--sb-label-orange)]" title={`Mayor que la cuantía máxima recomendada (${((cs.config.rho_max_recomendada ?? 0.04) * 100).toFixed(0)} %): la norma admite 6 %; sobre 4 %, detallar el nudo en los planos (21.6.3.1)`}>ρ = {(s.rho * 100).toFixed(2)} %</b>
          : <b className="text-[var(--sb-text)]">ρ = {(s.rho * 100).toFixed(2)} %</b>}</Dato>
        {ashX && <Dato><Ash a={ashX} d="X" /></Dato>}
        {ashY && <Dato><Ash a={ashY} d="Y" /></Dato>}
        {cs.verSeparacion && sepMin && (
          <Dato><span className={sepMin.libre < sepMin.requerido - 1e-6 ? "font-semibold text-[var(--sb-fail)]" : ""} title="Separación libre mínima">
            s libre = {sepMin.libre.toFixed(1)} cm (mín. {sepMin.requerido.toFixed(1)})
          </span></Dato>
        )}
      </div>
    </div>
  );
}
