import { ChevronLeft, ChevronRight, Redo2, Undo2 } from "lucide-react";
import { IcoArmadoAuto, IcoCotas, IcoRedisenar, IcoRestablecer } from "../ui/Iconos";
import { useMemo, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { esDelModelo, hayForma } from "../../lib/seccionColumna";
import { abrirSeccionColumna } from "../../lib/archivoSeccionColumna";
import { useSeccionColumnaStore } from "../../store/useSeccionColumnaStore";
import { modoBackend } from "../../api/backend";
import { useBeamStore } from "../../store/useBeamStore";
import { useColumnStore } from "../../store/useColumnStore";
import { BotonHerramienta, Separador } from "../ui/MenuDesplegable";

const OpcionesDibujadas = () => {
  const { datos, resultados, pendiente } = useSeccionColumnaStore(useShallow((q) => ({ datos: q.datos, resultados: q.resultados, pendiente: q.pendiente })));
  const ids = Object.keys(datos).filter((k) => !esDelModelo(k));
  if (!ids.length) return null;
  const estado = (k: string) => (resultados[k] && !pendiente[k] ? `   ${resultados[k].estado.cumple ? "OK" : "✕"} ${resultados[k].estado.dc_max.toFixed(2)}` : "");
  return <optgroup label="Secciones dibujadas">{ids.map((k) => <option key={k} value={k}>{datos[k].seccion.nombre} · dibujada{estado(k)}</option>)}</optgroup>;
};

/** Barra inferior con una sección dibujada abierta: el mismo juego y orden que la de una columna del modelo. */
function BarraSeccion({ id, columnas, abrirColumna }: { id: string; columnas: ReactNode; abrirColumna: (id: string) => void }) {
  const st = useSeccionColumnaStore(), h = st.historial[id], ids = Object.keys(st.datos).filter((k) => !esDelModelo(k));
  const mover = (d: 1 | -1) => void st.abrir(ids[(ids.indexOf(id) + d + ids.length) % ids.length]);
  return (
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] gap-y-[1px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      <select className="sb-input h-[18px] w-[210px] shrink-0 text-[10.5px]" value={id} onChange={(e) => { const v = e.target.value; if (st.datos[v]) void st.abrir(v); else abrirColumna(v); }}>
        {columnas}<OpcionesDibujadas />
      </select>
      <BotonHerramienta titulo="Sección anterior" onClick={() => mover(-1)} deshabilitado={ids.length < 2}><ChevronLeft size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Sección siguiente" onClick={() => mover(1)} deshabilitado={ids.length < 2}><ChevronRight size={12} /></BotonHerramienta>
      <Separador />
      <BotonHerramienta titulo="Armado automático: esquinas y caras (descarta ediciones)" onClick={() => st.setPropuesta({})} deshabilitado={!hayForma(st.datos[id].seccion)}><IcoArmadoAuto size={13} /></BotonHerramienta>
      <BotonHerramienta titulo="Deshacer (Ctrl+Z)" onClick={st.deshacer} deshabilitado={!h?.pasado.length}><Undo2 size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Rehacer (Ctrl+Y)" onClick={st.rehacer} deshabilitado={!h?.futuro.length}><Redo2 size={12} /></BotonHerramienta>
      {modoBackend() !== "electron" && <span className="ml-2 text-[10px] text-[var(--sb-label-orange)]">Cálculo: app de escritorio</span>}
    </div>
  );
}

/** Barra inferior del panel «Columna» (mismo formato que la del detallado de vigas). */
export function BarraColumna() {
  const s = useBeamStore();
  const cs = useColumnStore();
  const id = cs.columnaActiva;
  const dibujada = useSeccionColumnaStore((q) => (q.activa && !esDelModelo(q.activa) && q.datos[q.activa] ? q.activa : null));
  const r = id ? cs.disenos[id] : undefined;
  const g = r?.grupo_armado;
  const h = g ? cs.historial[g] : undefined;
  const editable = modoBackend() === "electron";
  const cad = cs.capaSeccion === "cad" && !r?.libre;   // vista AUTOCAD: solo lectura, sin controles de edición ni cotas de ayuda

  // Columnas del nivel de la activa, con su estado si ya se diseñaron
  const lista = useMemo(() => {
    const nivel = s.edificio?.columnas.find((c) => c.id === id)?.nivel ?? s.nivel;
    return (s.edificio?.columnas ?? []).filter((c) => (c.nivel ?? nivel) === nivel);
  }, [s.edificio, s.nivel, id]);
  const estado = (k: string) => {
    const q = cs.resumen[k];
    const lapiz = cs.ediciones[q?.grupo_armado ?? k] ? "  ✎" : "";
    return q ? `   ${q.cumple ? "OK" : q.estado_global === "falta_transversal" ? "~" : "✕"} ${q.dc_max.toFixed(2)}${lapiz}` : lapiz;
  };
  const mover = (d: 1 | -1) => {
    const i = lista.findIndex((c) => c.id === id);
    const sig = lista[(i + d + lista.length) % lista.length];
    if (sig) void s.abrirColumna(sig.id);
  };
  // Sin ediciones el motor propone el longitudinal (la menor cuantía que resiste) y, sobre él, estribos y grapas
  const automatica = () => void cs.restablecer().then(() => cs.calcular())
    .then((m) => s.setMensaje(`Armado automático · ${m}`)).catch((e: unknown) => s.setMensaje(e instanceof Error ? e.message : String(e)));

  const opciones = lista.map((c) => <option key={c.id} value={c.id}>{c.label} · {c.nivel}{estado(c.id)}</option>);
  if (dibujada) return <BarraSeccion id={dibujada} columnas={opciones} abrirColumna={(k) => void s.abrirColumna(k)} />;
  return (
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] gap-y-[1px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      <select className="sb-input h-[18px] w-[150px] shrink-0 text-[10.5px]" value={id ?? ""} onChange={(e) => { const v = e.target.value; if (v.startsWith("DIB|")) void abrirSeccionColumna(v); else void s.abrirColumna(v); }}>
        {!id && <option value="" disabled>Elija una columna</option>}
        {opciones}<OpcionesDibujadas />
      </select>
      <BotonHerramienta titulo="Columna anterior" onClick={() => mover(-1)}><ChevronLeft size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Columna siguiente" onClick={() => mover(1)}><ChevronRight size={12} /></BotonHerramienta>
      <Separador />
      {!cad && (
        <BotonHerramienta titulo="Armado automático: longitudinal, estribos complementarios y grapas (descarta ediciones)" onClick={automatica} deshabilitado={!r || !editable}>
          <IcoArmadoAuto size={13} />
        </BotonHerramienta>
      )}
      <BotonHerramienta titulo="Deshacer (Ctrl+Z)" onClick={() => void cs.deshacer()} deshabilitado={!h?.pasado.length}><Undo2 size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Rehacer (Ctrl+Y)" onClick={() => void cs.rehacer()} deshabilitado={!h?.futuro.length}><Redo2 size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Restablecer el armado editado" onClick={() => void cs.restablecer()} deshabilitado={!g || !cs.ediciones[g] || !!cs.ediciones[g].libre?.auto}><IcoRestablecer size={13} /></BotonHerramienta>
      {!cad && (
        <>
          <Separador />
          <BotonHerramienta titulo="Diseñar este elemento" onClick={() => id && void cs.redisenarActiva()} deshabilitado={!id}><IcoRedisenar size={13} /></BotonHerramienta>
          {!r?.libre && <BotonHerramienta titulo="Cotas entre barras" activo={cs.verSeparacion} onClick={cs.toggleSeparacion} deshabilitado={!r}>
            <IcoCotas size={12} />
          </BotonHerramienta>}
        </>
      )}
      {!editable && <span className="ml-2 text-[10px] text-[var(--sb-label-orange)]">Edición del armado: app de escritorio</span>}
    </div>
  );
}
