// Ventana flotante de un editor de sección (placas): siempre entera a la vista y arrastrable a cualquier parte. Se abre
// siempre en el mismo lugar, arriba del panel de la derecha y junto a la sección: no tapa el dibujo ni sus botones.
import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Contenedor de las ventanas flotantes (toda la ventana del editor) y el panel de la derecha donde se abren, o null si
 *  está plegado. */
export interface Anfitrion { el: HTMLElement; zona: () => { x: number; y: number; w: number } | null }
export const HostFlotantes = createContext<Anfitrion | null>(null);

const MARGEN = 10;
const INTERACTIVO = "input, select, textarea, button, label, a, [data-no-arrastre]";

export function Flotante({ children, className = "", ancho, lado = "izq", onClick }: {
  children: ReactNode; className?: string; ancho: number;
  /** Sin anfitrión: esquina inicial del lienzo. */
  lado?: "izq" | "der";
  onClick?: (e: React.MouseEvent) => void;
}) {
  const host = useContext(HostFlotantes);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const arrastre = useRef<{ x0: number; y0: number; px: number; py: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const calcular = (): { x: number; y: number } => {
    if (host) {
      const z = host.zona();                                // plegado o muy angosto: a la derecha del editor
      return z && z.w >= ancho + 2 * MARGEN ? { x: z.x + 2 * MARGEN, y: z.y + MARGEN }
        : { x: Math.max(MARGEN, host.el.clientWidth - ancho - MARGEN), y: 40 };
    }
    // Sin anfitrión, sobre el lienzo bajo su cinta
    const w = (ref.current?.offsetParent as HTMLElement | null)?.clientWidth ?? 0;
    return { x: lado === "der" && w ? Math.max(MARGEN, w - ancho - MARGEN) : MARGEN, y: 34 + MARGEN };
  };
  // Se fija al abrir: un clic dentro de la ventana o en el dibujo no la mueve (solo arrastrarla)
  const movida = useRef(false);
  const fija = useRef<{ x: number; y: number } | null>(null);
  if (host && !fija.current) fija.current = calcular();
  const inicial = (): { x: number; y: number } => fija.current ?? calcular();
  // Si no cabe hacia abajo (o crece), sube lo justo para no cortarse
  useLayoutEffect(() => {
    const el = ref.current;
    if (!host || !el) return;
    // Con otra ventana ya abierta ahí, debajo de ella o, si no cabe, a su lado
    const f = fija.current!, otras = [...host.el.children].filter((o): o is HTMLElement => o !== el && o instanceof HTMLElement);
    const tapada = otras.find((o) => o.offsetLeft < f.x + ancho && o.offsetLeft + o.offsetWidth > f.x && o.offsetTop < f.y + el.offsetHeight && o.offsetTop + o.offsetHeight > f.y);
    if (tapada) {
      const y = tapada.offsetTop + tapada.offsetHeight + MARGEN, x = tapada.offsetLeft + tapada.offsetWidth + MARGEN;
      fija.current = y + el.offsetHeight <= host.el.clientHeight - MARGEN || x + ancho > host.el.clientWidth ? { x: f.x, y } : { x, y: f.y };
    }
    const dentro = () => setPos((q) => {
      const p = q ?? fija.current!, y = Math.max(MARGEN, Math.min(p.y, host.el.clientHeight - el.offsetHeight - MARGEN));
      return q && y === q.y ? q : { x: p.x, y };
    });
    dentro();
    const ro = new ResizeObserver(dentro);
    ro.observe(el);
    // El editor cambió de tamaño (se maximizó al abrirlo): si no la movieron, la ventana vuelve al panel de la derecha
    let ancho0 = host.el.clientWidth;
    const rh = new ResizeObserver(() => {
      if (host.el.clientWidth === ancho0) return;
      ancho0 = host.el.clientWidth;
      if (!movida.current) { const c = calcular(); fija.current = { x: c.x, y: fija.current?.y ?? c.y }; setPos(fija.current); }
      dentro();
    });
    rh.observe(host.el);
    return () => { ro.disconnect(); rh.disconnect(); };
  }, [host]);   // eslint-disable-line react-hooks/exhaustive-deps
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest(INTERACTIVO)) return;
    const p = pos ?? inicial();
    arrastre.current = { x0: e.clientX, y0: e.clientY, px: p.x, py: p.y };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.stopPropagation();
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const a = arrastre.current;
    if (!a) return;
    movida.current = true;
    const padre = ref.current?.offsetParent as HTMLElement | null, el = ref.current;
    const maxX = padre && el ? padre.clientWidth - el.offsetWidth : Infinity, maxY = padre && el ? padre.clientHeight - 24 : Infinity;
    setPos({ x: Math.min(Math.max(0, a.px + e.clientX - a.x0), Math.max(0, maxX)), y: Math.min(Math.max(0, a.py + e.clientY - a.y0), Math.max(0, maxY)) });
  };
  const up = () => { arrastre.current = null; };

  const p = pos ?? inicial();
  const estilo: CSSProperties = { left: p.x, top: p.y, width: ancho, ...(host ? { maxHeight: `calc(100% - ${2 * MARGEN}px)`, overflowY: "auto" } : {}) };
  const ventana = (
    <div ref={ref} style={estilo} onPointerDown={down} onPointerMove={move} onPointerUp={up} onClick={onClick}
         className={`sb-scroll pointer-events-auto absolute z-20 cursor-move rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] p-2 shadow-lg ${className}`}>
      {children}
    </div>
  );
  return host ? createPortal(ventana, host.el) : ventana;
}
