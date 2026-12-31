// Un plano o una hoja de planos ya ubicados (lib/planoMuro.ts) encuadrados en su ventana, con zoom, paneo y el cambio
// entre la vista de la app y la de AutoCAD. Doble clic vuelve a encuadrar. Lo usan los paneles de diseño que muestran su
// plano (zapata, albañilería, escaleras). Con `alEditar`, las cotas de detalle (en azul en la vista app) se cambian en el
// mismo dibujo: un clic abre su valor ahí mismo; Enter o salir lo confirma y Esc lo deja.
import * as d3 from "d3";
import { useEffect, useMemo, useRef, useState } from "react";
import { FONDO_AUTOCAD, setVistaAutocadFiel, tintaAutocad, useVistaAutocadFiel } from "../../lib/estiloAutocad";
import type { EditaPlano, PlanoMuro } from "../../lib/planoMuro";
import { extensionZoom, sinAutoscroll } from "../../lib/zoomSeguro";
import { useTamano } from "./graficosComunes";
import { BotonVistaAutocad, VistaPlanoMuro } from "./VistaPlanoMuro";

/** Valor de una medida para editarlo: dos decimales, tres si los tiene (0.50, 0.175). */
const valorCota = (v: number): string => (Math.abs(v * 100 - Math.round(v * 100)) > 1e-6 ? v.toFixed(3) : v.toFixed(2));

export function PlanoConZoom({ plano, planos, alEditar, papel }: {
  plano?: PlanoMuro; planos?: PlanoMuro[];
  /** Como impreso: en negro sobre blanco, con los grosores y la letra de AutoCAD (detalles típicos). */
  papel?: boolean;
  /** Una cota de detalle cambió en el dibujo: su dato, su nuevo valor y el que tenía (m). */
  alEditar?: (clave: string, nuevo: number, valor: number) => void;
}) {
  const hoja = useMemo(() => planos ?? (plano ? [plano] : []), [plano, planos]);
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement>(null);
  const [t, setT] = useState<d3.ZoomTransform>(d3.zoomIdentity);
  // Cota en edición: su dato y dónde está su texto en el panel (px)
  const [edicion, setEdicion] = useState<{ ed: EditaPlano; x: number; y: number; w: number } | null>(null);
  useEffect(() => setEdicion(null), [t, plano, planos]);
  const abrir = (ed: EditaPlano, caja: DOMRect) => {
    const c = svgRef.current?.getBoundingClientRect();
    hecha.current = false;
    if (c) setEdicion({ ed, x: caja.left - c.left + caja.width / 2, y: caja.top - c.top + caja.height / 2, w: Math.max(caja.width, caja.height) });
  };
  const hecha = useRef(false);   // Enter y la salida del campo confirman una sola vez
  const confirmar = (texto: string) => {
    if (!edicion || hecha.current) return;
    hecha.current = true;
    const v = Number(texto.trim().replace(",", "."));
    if (texto.trim() && Number.isFinite(v) && Math.abs(v - edicion.ed.valor) > 1e-6) alEditar?.(edicion.ed.clave, v, edicion.ed.valor);
    setEdicion(null);
  };
  const fiel = useVistaAutocadFiel();
  const tinta = useMemo(() => tintaAutocad(), [fiel]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const zoom = d3.zoom<SVGSVGElement, unknown>().extent(extensionZoom).scaleExtent([0.3, 30]).on("zoom", (e) => setT(e.transform));
    d3.select(svg).call(zoom).on("dblclick.zoom", () => d3.select(svg).call(zoom.transform, d3.zoomIdentity));
    return sinAutoscroll(svg);
  }, [w > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const [x0, y0, x1, y1] = useMemo(() => hoja.reduce<[number, number, number, number]>((c, p) =>
    [Math.min(c[0], p.caja[0]), Math.min(c[1], p.caja[1]), Math.max(c[2], p.caja[2]), Math.max(c[3], p.caja[3])], [Infinity, Infinity, -Infinity, -Infinity]), [hoja]);
  const km = w > 0 && h > 0 ? Math.min(w / (x1 - x0), h / (y1 - y0)) * 0.94 : 1;   // px por metro
  const ox = (w - (x1 - x0) * km) / 2 - x0 * km, oy = (h + (y1 - y0) * km) / 2 + y0 * km;
  return (
    <div ref={ref} className="absolute inset-0 bg-[var(--sb-bg)]">
      {!papel && <BotonVistaAutocad fiel={fiel} onCambiar={setVistaAutocadFiel} />}
      {w > 0 && hoja.length > 0 && (
        <svg ref={svgRef} width={w} height={h} style={{ background: papel ? "#fff" : fiel ? FONDO_AUTOCAD : undefined }}>
          <g transform={t.toString()}>
            {hoja.map((p, i) => <VistaPlanoMuro key={i} plano={p} X={(xc) => ox + (xc / 100) * km} Y={(yc) => oy - (yc / 100) * km} k={km / 100} autocad={papel || fiel ? tinta : undefined} tinta={papel ? "#000" : undefined}
                                                alEditar={alEditar ? abrir : undefined} />)}
          </g>
        </svg>
      )}
      {edicion && (
        <input autoFocus defaultValue={valorCota(edicion.ed.valor)} onFocus={(ev) => ev.target.select()}
               onKeyDown={(ev) => { if (ev.key === "Enter") confirmar(ev.currentTarget.value); else if (ev.key === "Escape") { hecha.current = true; setEdicion(null); } }}
               onBlur={(ev) => confirmar(ev.currentTarget.value)}
               className="sb-input absolute z-20 h-[18px] px-1 text-center text-[10.5px] text-[var(--sb-cota-editable)]"
               style={{ left: edicion.x - Math.max(46, edicion.w + 14) / 2, top: edicion.y - 9, width: Math.max(46, edicion.w + 14) }} />
      )}
    </div>
  );
}
