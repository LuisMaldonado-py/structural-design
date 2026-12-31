// Detalles típicos y especificaciones de la ventana «Plano en AutoCAD», en todos los modos: la lista por categorías, su
// vista como sale impresa (negro sobre blanco) y el envío a AutoCAD, donde queda como un bloque. Los arma el motor
// (motor/detalles) una sola vez por sesión. La ventana sigue abierta tras insertar uno: suelen ponerse varios.
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { backend } from "../../api/backend";
import { useBeamStore } from "../../store/useBeamStore";
import type { DetalleTipico } from "../../lib/planoMuro";
import type { EstilosCad } from "../../types/beamDTO";
import { PlanoConZoom } from "../views/PlanoConZoom";

let catalogo: DetalleTipico[] | null = null;
/** El último detalle visto: la ventana vuelve a él al abrirla de nuevo. */
let ultimo = "";

export function PanelDetalles({ estilos, pie, alCerrar }: { estilos: EstilosCad; pie: HTMLElement | null; alCerrar: () => void }) {
  const [lista, setLista] = useState<DetalleTipico[]>(catalogo ?? []);
  const [clave, setClave] = useState(ultimo);
  const [estado, setEstado] = useState<string>(catalogo ? "" : "Cargando los detalles…");
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => {
    if (catalogo) return;
    let vivo = true;
    backend.detallesLista().then((l) => { catalogo = l; if (vivo) { setLista(l); setEstado(""); } })
      .catch((err) => { if (vivo) setEstado(err instanceof Error ? err.message : String(err)); });
    return () => { vivo = false; };
  }, []);
  const categorias = useMemo(() => [...new Set(lista.map((d) => d.categoria))], [lista]);
  const activo = lista.find((d) => d.clave === clave) ?? lista[0];
  const elegir = (c: string) => { ultimo = c; setClave(c); if (!ocupado) setEstado(""); };

  const exportar = async (destino: "autocad" | "archivo") => {
    if (!activo) return;
    const decir = (m: string) => { setEstado(m); useBeamStore.getState().setMensaje(m); };
    setOcupado(true);
    try {
      if (destino === "autocad") {
        decir(`Insertando «${activo.nombre}»: haga clic en el punto de inserción en AutoCAD…`);
        decir((await backend.enviarAutocadDetalle(activo.clave, estilos)).mensaje);
        return;
      }
      const r = await backend.exportarDxfDetalle(activo.clave, estilos);
      if (!r.generado || !r.contenido) { decir(r.mensaje); return; }
      const ruta = await backend.guardarArchivo(`${activo.nombre}.dxf`.replace(/[\/:*?"<>|]/g, "_"), r.contenido, { nombre: "Dibujo DXF", extensiones: ["dxf"] });
      decir(ruta ? `Detalle guardado: ${ruta}` : "Guardado cancelado.");
    } catch (err) {
      decir(`No se pudo ${destino === "autocad" ? "enviar el detalle a AutoCAD" : "guardar el .dxf"}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="flex h-full text-[11px]">
      <div className="sb-scroll w-[300px] shrink-0 overflow-y-auto border-r border-[var(--sb-border)] py-1">
        {categorias.map((c) => (
          <div key={c} className="mb-1">
            <div className="px-3 py-1 text-[var(--sb-text-dim)]">{c}</div>
            {lista.filter((d) => d.categoria === c).map((d) => (
              <button key={d.clave} type="button" onClick={() => elegir(d.clave)} title={d.nombre}
                      className={`block w-full truncate py-[3px] pl-5 pr-2 text-left ${activo?.clave === d.clave ? "bg-[var(--sb-select-ui)]" : "hover:bg-[var(--sb-hover-ui)]"}`}>
                {d.nombre}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="relative min-w-0 flex-1 bg-white">{activo && <PlanoConZoom key={activo.clave} plano={activo.plano} papel />}</div>
      {pie && createPortal(<>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--sb-text-dim)]" title={estado}>{estado}</span>
        <button type="button" className="sb-btn w-[96px]" disabled={!activo || ocupado} title="Guarda el detalle como archivo .dxf, sin necesidad de AutoCAD" onClick={() => void exportar("archivo")}>Guardar .dxf</button>
        <button type="button" className="sb-btn sb-btn-primary w-[120px]" disabled={!activo || ocupado} title="Inserta el detalle en el AutoCAD abierto: haga clic en el punto de inserción" onClick={() => void exportar("autocad")}>Enviar a AutoCAD</button>
        <button type="button" className="sb-btn w-[76px]" onClick={alCerrar}>Cerrar</button>
      </>, pie)}
    </div>
  );
}
