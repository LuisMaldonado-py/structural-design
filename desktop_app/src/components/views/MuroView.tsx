import { teclaParaVista } from "../modals/VentanaModal";
import { ChevronLeft, ChevronRight, Maximize, Redo2, Trash2, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { modoBackend } from "../../api/backend";
import { fmt2, leerNumero, nombreCombo } from "../../lib/geometria";
import { dcPlaca, estadoPlaca } from "../../store/useMuroStore";
import { useBeamStore } from "../../store/useBeamStore";
import {
  AREA_BARRA, DIAMETROS_MURO, claveSub, esDibujada, tramoContinuo, textoUbicacion, useMuroStore,
  type FiltroFranjaMuro, type ModoLienzoMuro, type PestanaMuro, type SubseccionMuro,
} from "../../store/useMuroStore";
import type { ArmadoHorizontalMuro, CargaMuro, GrapasAlma, CurvaMC, CurvaPM, PanelMuro, PuntoMC, ResultadoMuro, SeccionMuro, ZonaBordeMuro } from "../../types/muroDTO";
import { Cargando } from "../ui/Cargando";
import { BarraMenus, BotonHerramienta, Separador, type ItemMenu } from "../ui/MenuDesplegable";
import { IcoArmadoAuto, IcoRestablecer } from "../ui/Iconos";
import { Flotante, HostFlotantes, type Anfitrion } from "../ui/Flotante";
import { Divisor, PestanaPlegada, useDivision } from "../ui/DivisionPaneles";
import { abrirSeccionArchivo, abrirSeccionDibujada, abrirSeccionNueva, cargarSeccionesEjemplo, guardarSeccion } from "../../lib/seccionDibujada";
import { COLOR_SECCION } from "../../lib/coloresSeccion";
import { type PiezaDibujo } from "../../lib/piezasTransversales";
import { diametroCm, geometriaZona, piezasAlma, piezasDeZona } from "../../lib/piezasMuro";
import { extensionPanel } from "../../store/useMuroStore";
import { type AnclajeHorizontal, type BarraHorizontalMuro, armadoHorizontal, mallaHorizontal, textoAnclaje } from "../../lib/mallaHorizontalMuro";
import { gruposBorde, planoMuro } from "../../lib/planoMuro";
import { CRITERIOS_ALA, alasEfectivas, rectangulosSubseccion, seccionDeSubseccion, subseccionNorma, subseccionesDe, subseccionesNorma, type CriterioAla, type SubseccionDiseno, type TramoSubseccion } from "../../lib/subseccionMuro";
import { BotonVistaAutocad, VistaPlanoMuro } from "./VistaPlanoMuro";
import { FONDO_AUTOCAD, setVistaAutocadFiel, tintaAutocad, useVistaAutocadFiel } from "../../lib/estiloAutocad";
import { COTA_FILA, COTA_SEP, Cota, CotaAlineada } from "./cotasSeccion";
import { FondoCuadricula } from "./FondoCuadricula";
import { ElevacionMuro } from "./AlzadoMuro";
import { separacionesExternas, textoSeparacion } from "../../lib/separacionesSeccion";
import { FiltroCasillas, Td, Th } from "./ColumnaView";
import { DiagramaPMDiseno, Ejes2D, FS, HALO, InteraccionBiaxial, Leyenda, Marca, escalas, rangoLibre, useTamano, type ContornoCombinacion } from "./graficosComunes";
import { CasoBorde, GraficoInterseccionCorte, Lienzo, NOMBRE_CASO_BORDE, SUBTITULO_PM, limitesSeccion, nombrePano, numeroPano, rotuloBordeTexto } from "./graficosMuro";
import { anchoTexto } from "./AlzadoEstribos";

const COLOR_EJE2 = "#16a34a", COLOR_EJE3 = "#2563eb", COLOR_C = "#ea8a1a";
/** Fluencia en el M-φ: el azul de la tracción del acero (traccion de PALETA_APP). */
const COLOR_FLUENCIA = "#3b82f6";
const COLOR_ANG: Record<number, string> = { 0: "#3b82f6", 180: "#f97316", 90: "#be185d", 270: "#a855f7" };

// ---------------------------------------------------------------------------
// Popovers flotantes del lienzo: Zona Confinada, Malla, Verificador, Ejes
// ---------------------------------------------------------------------------
/**
 * Entrada numérica que no aplica cada tecla: así se puede escribir «60» sin que el mínimo convierta el «6» en 15,
 * y no se recalcula ni se llena el historial por cada dígito. Aplica al pulsar Enter, al salir del campo o tras una
 * pausa breve (flechas incluidas), en este último caso solo si el valor ya alcanza el mínimo. Un valor vacío o no
 * numérico vuelve al anterior; uno menor que el mínimo se lleva al mínimo al confirmar. Escape descarta lo escrito.
 */
function EntradaNum({ valor, min, alCambiar, ...resto }: { valor: number; min: number; alCambiar: (v: number) => void } &
  Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "min" | "onChange" | "type">) {
  const [texto, setTexto] = useState(String(valor));
  const espera = useRef(0);
  useEffect(() => setTexto(String(valor)), [valor]);
  useEffect(() => () => window.clearTimeout(espera.current), []);
  const aplicar = (s: string) => {
    window.clearTimeout(espera.current);
    const v = Number(s);
    if (s.trim() === "" || !Number.isFinite(v)) { setTexto(String(valor)); return; }
    const final = Math.max(min, v);
    setTexto(String(final));
    if (final !== valor) alCambiar(final);
  };
  return (
    <input type="number" {...resto} value={texto}
           onChange={(e) => {
             const s = e.target.value;
             setTexto(s);
             window.clearTimeout(espera.current);
             const v = Number(s);
             if (s.trim() !== "" && Number.isFinite(v) && v >= min) espera.current = window.setTimeout(() => aplicar(s), 700);
           }}
           onBlur={(e) => aplicar(e.target.value)}
           onKeyDown={(e) => {
             if (e.key === "Enter") aplicar(e.currentTarget.value);
             if (e.key === "Escape") { window.clearTimeout(espera.current); setTexto(String(valor)); }
           }} />
  );
}

function PopoverZona({ z, sec, editable }: { z: ZonaBordeMuro; sec: SeccionMuro; editable: boolean }) {
  const ms = useMuroStore(useShallow((q) => ({ restaurarGrapas: q.restaurarGrapas, editarZona: q.editarZona, eliminarZona: q.eliminarZona, seleccionarZona: q.seleccionarZona, setModoLienzo: q.setModoLienzo, setVerificarZona: q.setVerificarZona })));
  const barrasZ = sec.barras.filter((b) => b.zona === z.id);
  const As = barrasZ.reduce((a, b) => a + (AREA_BARRA[b.d] ?? 0), 0);
  const Ac = z.largo * z.espesor;
  const rho = Ac > 0 ? (As / Ac) * 100 : 0;
  // Elemento en L o T: cada ala se edita por separado (largo, espesor, barras, estribos)
  const alas = gruposBorde(sec).find((g) => g.some((q) => q.id === z.id)) ?? [z];
  const m2 = (v: number) => (v / 100).toFixed(2).replace(/^0/, "");
  return (
    <Flotante ancho={225} className="text-[10px]" onClick={(e) => e.stopPropagation()}>
      <div className="mb-1.5 flex items-center justify-between border-b border-[var(--sb-border)] pb-1">
        <span className="font-semibold text-[var(--sb-brand)]">Zona confinada · {z.id} ({z.tipo})</span>
        <button type="button" className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" onClick={() => ms.seleccionarZona(null)}>✕</button>
      </div>
      {alas.length > 1 && (
        <div className="mb-1.5 flex flex-wrap gap-1">
          {alas.map((q, i) => (
            <button key={q.id} type="button" onClick={() => ms.seleccionarZona(q.id)}
                    className={`rounded-[3px] border px-1.5 py-[1px] tabular-nums ${q.id === z.id ? "border-[var(--sb-select)] bg-[var(--sb-select)] text-white" : "border-[var(--sb-border)] text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]"}`}>
              Ala {i + 1} · {m2(q.largo)}×{m2(q.espesor)}
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-3 gap-1.5 mb-1.5">
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">b (cm)</span>
          <EntradaNum step={5} className="sb-input h-[19px] px-1 tabular-nums" disabled={!editable} valor={z.espesor} min={10}
                 alCambiar={(v) => ms.editarZona(z.id, { espesor: v })} />
        </label>
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">L (cm)</span>
          <EntradaNum step={5} className="sb-input h-[19px] px-1 tabular-nums" disabled={!editable} valor={z.largo} min={15}
                 alCambiar={(v) => ms.editarZona(z.id, { largo: v })} />
        </label>
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">r libre (cm)</span>
          <EntradaNum step={0.5} className="sb-input h-[19px] px-1 tabular-nums" disabled={!editable} valor={z.rec_libre ?? 2.5} min={1}
                 alCambiar={(v) => ms.editarZona(z.id, { rec_libre: v })} />
        </label>
      </div>
      {z.centro !== undefined && z.centro !== null && (
        <label className="mb-1.5 flex items-center justify-between">
          <span className="text-[var(--sb-text-dim)]">Centro desde el inicio del paño (cm)</span>
          <EntradaNum step={5} className="sb-input h-[19px] w-[56px] px-1 tabular-nums" disabled={!editable} valor={z.centro} min={0}
                      alCambiar={(v) => ms.editarZona(z.id, { centro: v })} />
        </label>
      )}
      <div className="grid grid-cols-2 gap-1.5 mb-1.5">
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">Estribo Ø</span>
          <select className="sb-input h-[19px]" disabled={!editable} value={z.d_estribo ?? '3/8"'}
                  onChange={(e) => ms.editarZona(z.id, { d_estribo: e.target.value })}>
            {DIAMETROS_MURO.slice(0, 6).map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">s estribo (cm)</span>
          <EntradaNum step={2.5} className="sb-input h-[19px] px-1 tabular-nums" disabled={!editable} valor={z.s_estribo ?? 12.5} min={5}
                 alCambiar={(v) => ms.editarZona(z.id, { s_estribo: v }, false)} />
        </label>
      </div>
      <div className="grid grid-cols-2 gap-1.5 mb-1.5">
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">Esquina Ø</span>
          <select className="sb-input h-[19px]" disabled={!editable} value={z.d_esquina || z.d}
                  onChange={(e) => ms.editarZona(z.id, { d_esquina: e.target.value, d: e.target.value })}>
            {DIAMETROS_MURO.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">Estribos cerr.</span>
          <select className="sb-input h-[19px]" disabled={!editable} value={z.n_estribos_cerrados ?? (z.largo <= 60 ? 1 : 2)}
                  onChange={(e) => ms.editarZona(z.id, { n_estribos_cerrados: Number(e.target.value) }, false)}>
            <option value={1}>1 anillo</option>
            <option value={2}>2 traslapados</option>
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-1.5 mb-1.5">
        <div className="flex flex-col gap-0.5">
          <span className="text-[var(--sb-text-dim)]">Cara L (Ø / s cm)</span>
          <div className="flex gap-1">
            <select className="sb-input h-[19px] flex-1" disabled={!editable} value={z.d_borde_L || z.d}
                    onChange={(e) => ms.editarZona(z.id, { d_borde_L: e.target.value })}>
              {DIAMETROS_MURO.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <EntradaNum step={2.5} className="sb-input h-[19px] w-[42px] px-1 tabular-nums" disabled={!editable} valor={z.s_L ?? 15} min={5}
                   alCambiar={(v) => ms.editarZona(z.id, { s_L: v })} />
          </div>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="text-[var(--sb-text-dim)]">Cara b (Ø / s cm)</span>
          <div className="flex gap-1">
            <select className="sb-input h-[19px] flex-1" disabled={!editable} value={z.d_borde_b || z.d}
                    onChange={(e) => ms.editarZona(z.id, { d_borde_b: e.target.value })}>
              {DIAMETROS_MURO.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <EntradaNum step={2.5} className="sb-input h-[19px] w-[42px] px-1 tabular-nums" disabled={!editable} valor={z.s_b ?? 15} min={5}
                   alCambiar={(v) => ms.editarZona(z.id, { s_b: v })} />
          </div>
        </div>
      </div>
      <div className="mb-1.5 flex items-center justify-between border-t border-[var(--sb-border)] pt-1 tabular-nums text-[9.5px]">
        <span>As: {fmt2(As)} cm² ({barrasZ.length}b)</span>
        <span>Ac: {fmt2(Ac)} cm²</span>
        <span className="font-semibold text-[var(--sb-brand)]">ρ: {rho.toFixed(2)}%</span>
      </div>
      {((z.grapas_omitidas?.length ?? 0) > 0 || (z.extras?.length ?? 0) > 0) && (
        <div className="mb-1.5 flex items-center justify-between gap-1 text-[var(--sb-text-dim)]">
          <span>{(z.extras?.length ?? 0) > 0 ? `${z.extras!.length} pieza(s) a mano` : ""}{(z.grapas_omitidas?.length ?? 0) > 0 ? ` ${z.grapas_omitidas!.length} grapa(s) quitada(s)` : ""}</span>
          {(z.grapas_omitidas?.length ?? 0) > 0 && (
            <button type="button" className="sb-btn h-[18px] px-1.5" disabled={!editable} onClick={() => ms.restaurarGrapas(z.id)}>Restaurar grapas</button>
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-1">
        <button type="button" className="sb-btn h-[19px] flex-1" onClick={() => { ms.setModoLienzo("armado"); ms.setVerificarZona(true); }}>
          Verificar estribos
        </button>
        <button type="button" className="sb-btn h-[19px] px-1.5 text-[var(--sb-fail)]" disabled={!editable} onClick={() => ms.eliminarZona(z.id)}>
          Eliminar
        </button>
      </div>
    </Flotante>
  );
}

/** Las dos maneras de llevar el acero horizontal del alma hasta el elemento de borde. */
const OPCIONES_ARMADO_H: { id: ArmadoHorizontalMuro; et: string; desc: string }[] = [
  { id: "interior", et: "Por dentro", desc: "Por dentro de la malla vertical: entra recto al borde, por dentro de sus barras" },
  { id: "exterior", et: "Por fuera · 1:6", desc: "Por fuera de la malla vertical: antes del borde se dobla con pendiente 1:6 para quedar por dentro de sus barras (la vertical va un Ø horizontal más adentro)" },
];

/** La malla de un paño: dentro de la tarjeta de CORTE o en su propia ventana flotante. */
function Envoltura({ enLinea, children }: { enLinea: boolean; children: ReactNode }) {
  const parar = (e: React.MouseEvent) => e.stopPropagation();
  return enLinea
    ? <div className="mt-1.5 border-t border-[var(--sb-border)] pt-1.5 text-[10px]" onClick={parar}>{children}</div>
    : <Flotante ancho={220} lado="der" className="text-[10px]" onClick={parar}>{children}</Flotante>;
}

function PopoverMalla({ p, sec, r, editable, enLinea = false }: { p: PanelMuro; sec: SeccionMuro; r?: ResultadoMuro; editable: boolean; enLinea?: boolean }) {
  const ms = useMuroStore(useShallow((q) => ({ agregarZonaEnPanel: q.agregarZonaEnPanel, editarPanelMalla: q.editarPanelMalla, seleccionarPanel: q.seleccionarPanel, setArmadoHorizontal: q.setArmadoHorizontal,
    espesorPanel: q.espesorPanel, quitarPanel: q.quitarPanel, dibujada: esDibujada(q.muroActivo), nPaneles: q.muroActivo ? q.secciones[q.muroActivo]?.paneles.length ?? 0 : 0 })));
  const fc = r?.cuantias.filas.find((f) => f.panel === p.id);
  const dV = p.d_malla_v ?? '3/8"', sV = p.s_malla_v ?? 20;
  const dH = p.d_malla_h ?? '3/8"', sH = p.s_malla_h ?? 20;
  const cort = p.cortinas ?? 2;
  const rhoL = ((cort * (AREA_BARRA[dV] ?? AREA_BARRA['3/8"'])) / (p.t * sV)) * 100;
  const rhoT = ((cort * (AREA_BARRA[dH] ?? AREA_BARRA['3/8"'])) / (p.t * sH)) * 100;
  return (
    // En CORTE va dentro de la tarjeta de corte (debajo de sus datos): así las dos ventanas nunca se montan
    <Envoltura enLinea={enLinea}>
      <div className="mb-1.5 flex items-center justify-between border-b border-[var(--sb-border)] pb-1">
        <span className="font-semibold text-[var(--sb-brand)]">Malla de alma · {nombrePano(sec, p.id)} (t = {cm1(p.t)} cm)</span>
        <button type="button" className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" onClick={() => ms.seleccionarPanel(null)}>✕</button>
      </div>
      {ms.dibujada && (
        <div className="mb-1.5 flex items-center justify-between gap-1 border-b border-[var(--sb-border)] pb-1.5">
          <span className="text-[var(--sb-text-dim)]">Espesor t (cm) · largo {fmt2(Math.hypot(p.x2 - p.x1, p.y2 - p.y1) / 100)} m</span>
          <EntradaNum step={5} className="sb-input h-[19px] w-[46px] px-1 tabular-nums" disabled={!editable} valor={p.t} min={5} alCambiar={(v) => void ms.espesorPanel(p.id, v)} />
          <button type="button" className="sb-btn h-[19px] px-1.5 text-[var(--sb-fail)]" disabled={!editable || ms.nPaneles < 2}
                  title="Quitar este paño y sus elementos de borde" onClick={() => void ms.quitarPanel(p.id)}>Quitar</button>
        </div>
      )}
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[var(--sb-text-dim)]">Cortinas</span>
        <select className="sb-input h-[19px] w-[110px]" disabled={!editable} value={cort}
                onChange={(e) => ms.editarPanelMalla(p.id, { cortinas: Number(e.target.value) })}>
          <option value={2}>2 (doble malla)</option>
          <option value={1}>1 (simple central)</option>
        </select>
      </div>
      <div className="mb-1.5 grid grid-cols-2 gap-1.5">
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">Vertical Ø (ρl)</span>
          <select className="sb-input h-[19px]" disabled={!editable} value={dV}
                  onChange={(e) => ms.editarPanelMalla(p.id, { d_malla_v: e.target.value })}>
            {DIAMETROS_MURO.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">s vert. (cm)</span>
          <EntradaNum step={2.5} className="sb-input h-[19px] px-1 tabular-nums" disabled={!editable} valor={sV} min={5}
                 alCambiar={(v) => ms.editarPanelMalla(p.id, { s_malla_v: v })} />
        </label>
      </div>
      <div className="mb-1.5 grid grid-cols-2 gap-1.5">
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">Horiz. Ø (ρt corte)</span>
          <select className="sb-input h-[19px]" disabled={!editable} value={dH}
                  onChange={(e) => ms.editarPanelMalla(p.id, { d_malla_h: e.target.value }, false)}>
            {DIAMETROS_MURO.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="flex flex-col">
          <span className="text-[var(--sb-text-dim)]">s horiz. (cm)</span>
          <EntradaNum step={2.5} className="sb-input h-[19px] px-1 tabular-nums" disabled={!editable} valor={sH} min={5}
                 alCambiar={(v) => ms.editarPanelMalla(p.id, { s_malla_h: v }, false)} />
        </label>
      </div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[var(--sb-text-dim)]">Eje resistente corte</span>
        <select className="sb-input h-[19px] w-[110px]" disabled={!editable} value={p.eje_corte ?? "auto"}
                onChange={(e) => ms.editarPanelMalla(p.id, { eje_corte: e.target.value as PanelMuro["eje_corte"] }, false)}>
          <option value="auto">Auto (geometría)</option>
          <option value="2">Eje 2 (V2)</option>
          <option value="3">Eje 3 (V3)</option>
          <option value="ninguno">No aporta</option>
        </select>
      </div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[var(--sb-text-dim)]">Acero horizontal</span>
        <select className="sb-input h-[19px] w-[110px]" disabled={!editable} value={armadoHorizontal(p)}
                title={OPCIONES_ARMADO_H.find((o) => o.id === armadoHorizontal(p))?.desc}
                onChange={(e) => ms.setArmadoHorizontal(e.target.value as ArmadoHorizontalMuro, p.id)}>
          {OPCIONES_ARMADO_H.map((o) => <option key={o.id} value={o.id} title={o.desc}>{o.et}</option>)}
        </select>
      </div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[var(--sb-text-dim)]">Grapas del alma</span>
        <select className="sb-input h-[19px] w-[110px]" disabled={!editable} value={p.grapas_alma ?? "ninguna"}
                title="Confinan la malla vertical; se exigen si ρl > 1 % (E.060 11.10.9)"
                onChange={(e) => ms.editarPanelMalla(p.id, { grapas_alma: e.target.value as GrapasAlma }, false)}>
          <option value="ninguna">Sin grapas</option>
          <option value="alternadas">Alternadas</option>
          <option value="continuas">Continuas</option>
        </select>
      </div>
      <div className="flex items-center justify-between border-t border-[var(--sb-border)] pt-1 tabular-nums text-[9.5px]">
        <span className={rhoL >= 0.25 ? "text-[var(--sb-ok)]" : "text-[var(--sb-fail)]"}>ρl = {rhoL.toFixed(3)}%</span>
        <span className={rhoT >= 0.25 ? "text-[var(--sb-ok)]" : "text-[var(--sb-fail)]"}>ρt = {rhoT.toFixed(3)}%</span>
        <span className="text-[var(--sb-text-dim)]">mín {((fc?.rho_v_min ?? 0.0025) * 100).toFixed(2)}%</span>
      </div>
      <div className="mt-1.5 flex gap-1">
        <button type="button" className="sb-btn h-[18px] flex-1" disabled={!editable} onClick={() => ms.agregarZonaEnPanel(p.id, 0)}>+ Zona ini</button>
        <button type="button" className="sb-btn h-[18px] flex-1" disabled={!editable} onClick={() => ms.agregarZonaEnPanel(p.id, 1)}>+ Zona fin</button>
      </div>
    </Envoltura>
  );
}

function TarjetaVerificarBorde({ z, sec, r, pendiente, derecha }: { z: ZonaBordeMuro; sec: SeccionMuro; r?: ResultadoMuro; pendiente: boolean; derecha: boolean }) {
  const ms = useMuroStore(useShallow((q) => ({ setVerificarZona: q.setVerificarZona })));
  // Lo verifica el motor (diseno.verificar_transversal) con lo colocado: aquí solo se muestra
  const tb = pendiente ? undefined : r?.transversal_bordes.find((q) => q.zona === z.id);
  return (
    <Flotante ancho={240} lado={derecha ? "der" : "izq"} className="text-[9.5px]" onClick={(e) => e.stopPropagation()}>
      <div className="mb-1 flex items-center justify-between border-b border-[var(--sb-border)] pb-1">
        <span className="font-semibold text-[var(--sb-brand)]">Verificar · {z.id} ({cm1(z.espesor)} × {cm1(z.largo)} cm)</span>
        <button type="button" className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" onClick={() => ms.setVerificarZona(false)}>✕</button>
      </div>
      {!tb ? <div className="py-1 text-[var(--sb-text-dim)]">Pulse «Calcular» para verificar el estribo colocado.</div> : <>
        {/* El rótulo del plano (misma cuenta de estribos y grapas que el dibujo, la tabla y la memoria) */}
        <div className="mb-1">{rotuloBordeTexto([z], sec)[1]}</div>
        <table className="w-full"><tbody>{tb.checks.map((c) => (
          <tr key={c.nombre} className="border-b border-[var(--sb-border)]/40">
            <td className="py-0.5 pr-2">{c.nombre}</td>
            <td className="py-0.5 pr-1 text-right tabular-nums">{fmt2(c.valor)} {c.cond} {fmt2(c.limite)}</td>
            <td className="py-0.5 text-right"><span className={c.cumple ? "text-[var(--sb-ok)]" : "text-[var(--sb-fail)]"}>{c.cumple ? "✓" : "✕"}</span></td>
          </tr>
        ))}</tbody></table>
      </>}
    </Flotante>
  );
}

/** Tramo del alma de un paño (cm sobre su eje): lo que queda fuera de las zonas de borde, suyas o de los paños que
 *  llegan a él. `largo`: la suma; `centro`: el medio del tramo libre más largo. */
function tramoAlma(sec: SeccionMuro, p: PanelMuro): { largo: number; centro: number } {
  const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L;
  const s0 = -extensionPanel(sec.paneles, p, p.x1, p.y1), s1 = L + extensionPanel(sec.paneles, p, p.x2, p.y2);
  const ocup = sec.zonas.filter((z) => z.poligono.length >= 3).flatMap((z) => {
    const so = z.poligono.map((q) => [(q[0] - p.x1) * ux + (q[1] - p.y1) * uy, -(q[0] - p.x1) * uy + (q[1] - p.y1) * ux]);
    const oMin = Math.min(...so.map((q) => q[1])), oMax = Math.max(...so.map((q) => q[1]));
    if (oMax < -p.t / 2 + 1 || oMin > p.t / 2 - 1) return [];          // la zona no toca la franja del paño
    return [[Math.min(...so.map((q) => q[0])), Math.max(...so.map((q) => q[0]))] as [number, number]];
  }).sort((a, b) => a[0] - b[0]);
  const libres: [number, number][] = [];
  let cur = s0;
  for (const [a, b] of ocup) { if (a > cur) libres.push([cur, Math.min(a, s1)]); cur = Math.max(cur, b); }
  if (s1 > cur) libres.push([cur, s1]);
  const validos = libres.filter(([a, b]) => b - a > 0.5);
  const mayor = validos.reduce<[number, number] | null>((m, q) => (!m || q[1] - q[0] > m[1] - m[0] ? q : m), null);
  return { largo: validos.reduce((acc, [a, b]) => acc + b - a, 0), centro: mayor ? (mayor[0] + mayor[1]) / 2 : L / 2 };
}

/** Ayuda emergente de una barra horizontal del alma: cómo pasa y cómo se ancla en cada extremo. */
const textoBarraH = (bh: BarraHorizontalMuro) =>
  `${bh.nombre} · acero horizontal Ø${bh.d} ${bh.armado === "exterior" ? "por fuera de la malla vertical, grifado 1:6 al entrar al borde" : "por dentro de la malla vertical"}`
  + `\nInicio: ${textoAnclaje(bh.anclajes[0])}\nFin: ${textoAnclaje(bh.anclajes[1])}`;

const colorPiezaMuro = (p: PiezaDibujo) => (p.principal ? COLOR_SECCION.estribo : p.tipo === "G" ? COLOR_SECCION.grapa : COLOR_SECCION.estriboComplementario);
const ZOOM_MIN = 0.5, ZOOM_MAX = 12;
/** Rol de cada barra en la vista BARRAS: las de las zonas de borde, las de la malla vertical del alma y las puestas a mano. */
type RolBarra = "borde" | "malla" | "libre";
const rolBarra = (zona: string): RolBarra => (zona === "malla" ? "malla" : zona === "libre" ? "libre" : "borde");
const ROLES_BARRA: Record<RolBarra, { nombre: string; color: string }> = {
  borde: { nombre: "Borde (zonas confinadas)", color: "#dc2626" },
  malla: { nombre: "Malla vertical del alma", color: "#f59e0b" },
  libre: { nombre: "Barras libres", color: "#2563eb" },
};
/** Separación entre las cotas del verificador de estribos (px): más que la de las cotas de la sección, para que no se tapen. */
const FILA_VERIF = 26;
/** Coordenadas distintas de una lista, ordenadas. */
const unicos = (v: number[]) => [...v].sort((p, q) => p - q).filter((x, i, l) => i === 0 || x - l[i - 1] > 0.5);


/** Vistas del lienzo agrupadas: un botón por grupo y, en el grupo activo, sus variantes. */
const GRUPOS_VISTA: { id: string; et: string; desc: string; modos: { id: ModoLienzoMuro; et: string; desc: string }[] }[] = [
  {
    id: "bordes", et: "BORDES", desc: "Elementos de borde",
    modos: [
      { id: "conf", et: "ZONAS", desc: "Zonas confinadas" },
      { id: "franja", et: "EJE NEUTRO", desc: "Eje neutro c y Lconf" },
      { id: "armado", et: "ESTRIBOS", desc: "Estribos y grapas de la zona" },
    ],
  },
  { id: "corte", et: "CORTE", desc: "Paños resistentes a corte", modos: [{ id: "corte", et: "", desc: "" }] },
  { id: "subsec", et: "SUBSEC", desc: "Subsecciones", modos: [{ id: "subsec", et: "", desc: "" }] },
  { id: "barras", et: "BARRAS", desc: "Barras longitudinales", modos: [{ id: "barras", et: "", desc: "" }] },
  {
    id: "plano", et: "AUTOCAD", desc: "Plano de la placa",
    modos: [
      { id: "cad", et: "PLANO", desc: "Plano de AutoCAD" },
      { id: "despiece", et: "DETALLE", desc: "Detalle de armado" },
    ],
  },
];

// ---------------------------------------------------------------------------
// Editor de sección (BORDES, CORTE, SUBSEC, BARRAS y AUTOCAD)
// ---------------------------------------------------------------------------
function EditorSeccion({ sec, r }: { sec: SeccionMuro; r?: ResultadoMuro }) {
  const ms = useMuroStore(useShallow((q) => ({ dBarraNueva: q.dBarraNueva, setDBarraNueva: q.setDBarraNueva, agregarZonaIntermedia: q.agregarZonaIntermedia, agregarBarra: q.agregarBarra, agregarPieza: q.agregarPieza, quitarPieza: q.quitarPieza, restaurarGrapas: q.restaurarGrapas, agregarZonaEnPanel: q.agregarZonaEnPanel, barraSel: q.barraSel, cambiarDiametro: q.cambiarDiametro, editarZona: q.editarZona, filtroFranja: q.filtroFranja, herramienta: q.herramienta, materiales: q.materiales, modoLienzo: q.modoLienzo, muroActivo: q.muroActivo, ocupado: q.ocupado, setArmadoHorizontal: q.setArmadoHorizontal,
    opciones: q.opciones, subsecciones: q.subsecciones, setSubsecciones: q.setSubsecciones, subActiva: q.subActiva, setSubActiva: q.setSubActiva, grupoDe: q.grupoDe,
    agregarPanel: q.agregarPanel, espesorNuevo: q.espesorNuevo, setEspesorNuevo: q.setEspesorNuevo, armadoAutomatico: q.armadoAutomatico, enviarSap: q.enviarSap, panelSel: q.panelSel, pendiente: q.pendiente, quitarBarras: q.quitarBarras, subseccion: q.subseccion, setSubseccion: q.setSubseccion, rotarEjesAnalisis: q.rotarEjesAnalisis, seleccionarBarras: q.seleccionarBarras, seleccionarPanel: q.seleccionarPanel, seleccionarZona: q.seleccionarZona, setFiltroFranja: q.setFiltroFranja, setHerramienta: q.setHerramienta, setModoLienzo: q.setModoLienzo, setTipoFranja: q.setTipoFranja, tipoFranja: q.tipoFranja, verificarZona: q.verificarZona, zonaSel: q.zonaSel })));
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const setMensaje = useBeamStore((q) => q.setMensaje);
  // Pieza transversal elegida (para eliminarla) y primera barra de un estribo o grapa en construcción
  const [piezaSel, setPiezaSel] = useState<string | null>(null);
  const [primera, setPrimera] = useState<{ zona: string; id: number } | null>(null);
  const [popEjes, setPopEjes] = useState(false);
  // Ejes locales 2-3 y centroide (CG) dibujados en la sección: se pueden apagar; se recuerda la elección
  const [verEjes, setVerEjes] = useState(() => { try { return localStorage.getItem("sb-muro-ver-ejes") !== "0"; } catch { return true; } });
  const alternarEjes = () => setVerEjes((v) => { try { localStorage.setItem("sb-muro-ver-ejes", v ? "0" : "1"); } catch { /* sin almacenamiento: solo esta sesión */ } return !v; });
  // Cotas de separación entre barras (detalle de armado): se pueden apagar; se recuerda la elección
  const [verSep, setVerSep] = useState(() => { try { return localStorage.getItem("sb-muro-ver-sep") !== "0"; } catch { return true; } });
  const alternarSep = () => setVerSep((v) => { try { localStorage.setItem("sb-muro-ver-sep", v ? "0" : "1"); } catch { /* solo esta sesión */ } return !v; });
  const [dragZona, setDragZona] = useState<{ id: string; panelId: string; extremo: number } | null>(null);
  const [vista, setVista] = useState({ z: 1, ox: 0, oy: 0 });
  const arrastre = useRef<{ x: number; y: number; ox: number; oy: number; movio: boolean } | null>(null);
  const seMovio = useRef(false);
  const modo = ms.modoLienzo;

  const pts = sec.poligonos.flat();
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  // Sección nueva (sin paños): un lienzo de 4 × 2 m alrededor del origen para empezar a dibujar
  const [xmin, xmax, ymin, ymax] = pts.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [-200, 200, -100, 100];
  // Márgenes (px): cotas abajo y a la derecha, como en columnas; arriba, los rótulos del despiece o las cotas de c / Lconf
  // DESPIECE: separación entre barras, fuera de la sección y sin repetir lo simétrico (misma regla que en columnas); las
  // cotas de la sección y los rótulos se corren hacia afuera para darle lugar
  const sepMuro = useMemo(() => (modo === "despiece" && verSep
    ? separacionesExternas(sec.barras.map((b) => ({ x: b.x, y: b.y, db: diametroCm(b.d) })), 2.5, 3) : null), [modo, verSep, sec.barras]);
  // DESPIECE: acero horizontal del alma (por dentro o por fuera de la vertical) y su anclaje en cada elemento de borde
  // f'c de esta placa (su material de ETABS o el escrito) y el fy del proyecto
  const fcMuro = useMuroStore((q) => (q.muroActivo ? q.opciones[q.grupoDe[q.muroActivo] ?? q.muroActivo]?.fc ?? q.opciones[q.muroActivo]?.fc : null));
  const fc = fcMuro ?? ms.materiales.fc, fy = ms.materiales.fy;
  const mallaH = useMemo(() => (modo === "despiece" ? mallaHorizontal(sec, fc, fy) : []), [modo, sec, fc, fy]);
  const anclajesH = useMemo(() => {
    // Uno por elemento de borde (el más desfavorable de sus barras): primero los que no desarrollan
    const peso = (a: AnclajeHorizontal) => (a.cumple ? 0 : 1);
    const porZona = new Map<string, AnclajeHorizontal>();
    mallaH.flatMap((b) => b.anclajes).forEach((a) => {
      if (!a.zona) return;
      const prev = porZona.get(a.zona);
      if (!prev || peso(a) > peso(prev) || (peso(a) === peso(prev) && a.disponible - a.requerido < prev.disponible - prev.requerido)) porZona.set(a.zona, a);
    });
    return [...porZona.values()];
  }, [mallaH]);
  const fallasH = anclajesH.filter((a) => !a.cumple);
  // La sección va al centro del panel, con el mismo tamaño en todas las vistas (la tarjeta de CORTE, SUBSEC y BARRAS
  // flota sobre la esquina): al cambiar de vista no salta ni se achica
  const mIzq = 70, mDer = 70;
  // En DESPIECE la tarjeta del acero horizontal ocupa la esquina superior izquierda: la sección baja lo que ella mide
  const mSup = modo === "franja" ? 112 : modo === "conf" ? 80 : 54;
  const mInf = modo === "franja" ? 150 : 74;
  // AUTOCAD: el plano completo (sección, cotas, rótulos y título) se encuadra en el panel, con márgenes chicos
  const nombreMuro = ms.muroActivo ? { nivel: ms.muroActivo.slice(0, ms.muroActivo.indexOf("|")), label: ms.muroActivo.slice(ms.muroActivo.indexOf("|") + 1) } : { nivel: "", label: sec.nombre };
  // AUTOCAD (Plano y Detalle de armado): el plano que va a AutoCAD; el detalle le suma sus ayudas encima
  const plano = useMemo(() => (modo === "cad" || modo === "despiece" ? planoMuro(sec, nombreMuro, fc, fy) : null), [modo, sec, nombreMuro.label, nombreMuro.nivel, fc, fy]);   // eslint-disable-line react-hooks/exhaustive-deps
  // AUTOCAD «Plano»: como se verá en AutoCAD (fondo oscuro, colores de capa) o con la apariencia de la app
  const fiel = useVistaAutocadFiel();
  const tinta = useMemo(() => tintaAutocad(), [fiel]);   // eslint-disable-line react-hooks/exhaustive-deps
  const cadFiel = modo === "cad" && fiel;
  const [fx0, fx1, fy0, fy1] = plano ? [plano.caja[0] * 100, plano.caja[2] * 100, plano.caja[1] * 100, plano.caja[3] * 100] : [xmin, xmax, ymin, ymax];
  const [aIzq, aDer, aSup, aInf] = plano ? [18, 18, 34, 34] : [mIzq, mDer, mSup, mInf];
  const kBase = w > 0 ? Math.max(0.05, Math.min((w - aIzq - aDer) / ((fx1 - fx0) || 1), (h - aSup - aInf) / ((fy1 - fy0) || 1))) : 1;
  const k = kBase * vista.z;
  const centroX = aIzq + (w - aIzq - aDer) / 2, centroY = aSup + (h - aSup - aInf) / 2;
  const cx = centroX - ((fx0 + fx1) / 2) * k + vista.ox, cy = centroY + ((fy0 + fy1) / 2) * k + vista.oy;
  const X = (x: number) => cx + k * x, Y = (y: number) => cy - k * y;
  const P = (q: number[]): [number, number] => [X(q[0]), Y(q[1])];
  const inv = (px: number, py: number) => ({ x: Math.round(((px - cx) / k) * 2) / 2, y: Math.round(((cy - py) / k) * 2) / 2 });

  // Dibujo de paños (sección dibujada): línea (eje del paño, encadenada) o rectángulo (dos esquinas)
  const dibujando = ms.herramienta === "linea" || ms.herramienta === "rect";
  const [inicioDib, setInicioDib] = useState<[number, number] | null>(null);
  const [punteroDib, setPunteroDib] = useState<{ p: [number, number]; iman: boolean } | null>(null);
  useEffect(() => { setInicioDib(null); setPunteroDib(null); }, [ms.herramienta, ms.muroActivo]);
  /** Punto del dibujo (cm): imán a extremos y ejes de los paños (10 px), si no, ortogonal al punto anterior (salvo con
   *  Shift) y a la grilla de 5 cm. */
  const ajustar = (px: number, py: number, libre: boolean): { p: [number, number]; iman: boolean } => {
    let x = (px - cx) / k, y = (cy - py) / k;
    const tol = 10 / k;
    let mejor: [number, number] | null = null, dmin = tol;
    // Línea: imán a los ejes de los paños (extremos y a lo largo); rectángulo: a las esquinas y caras del concreto
    const segs: [number[], number[]][] = ms.herramienta === "rect"
      ? rectangulosSubseccion(sec.paneles).flatMap((r) => r.map((q, i) => [q, r[(i + 1) % r.length]] as [number[], number[]]))
      : sec.paneles.map((q) => [[q.x1, q.y1], [q.x2, q.y2]] as [number[], number[]]);
    segs.forEach(([a, b]) => [a, b].forEach(([ex, ey]) => {
      const d = Math.hypot(x - ex, y - ey);
      if (d < dmin) { dmin = d; mejor = [ex, ey]; }
    }));
    if (!mejor) segs.forEach(([a, b]) => {
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
      const s = Math.max(0, Math.min(L, Math.round(((x - a[0]) * ux + (y - a[1]) * uy) / 5) * 5));
      const ex = a[0] + ux * s, ey = a[1] + uy * s, d = Math.hypot(x - ex, y - ey);
      if (d < dmin) { dmin = d; mejor = [ex, ey]; }
    });
    if (mejor) return { p: mejor, iman: true };
    if (inicioDib && !libre && ms.herramienta === "linea") {
      if (Math.abs(x - inicioDib[0]) >= Math.abs(y - inicioDib[1])) y = inicioDib[1]; else x = inicioDib[0];
    }
    const g = (v: number, base: number) => base + Math.round((v - base) / 5) * 5;
    return { p: [inicioDib && x === inicioDib[0] ? x : g(x, 0), inicioDib && y === inicioDib[1] ? y : g(y, 0)], iman: false };
  };
  /** Paño de un rectángulo (dos esquinas): eje por el centro, a lo largo del lado mayor; el lado menor es el espesor. */
  const panoRect = (a: [number, number], b: [number, number]) => {
    const w = Math.abs(b[0] - a[0]), hh = Math.abs(b[1] - a[1]);
    const xm = (a[0] + b[0]) / 2, ym = (a[1] + b[1]) / 2;
    return w >= hh ? { x1: Math.min(a[0], b[0]), y1: ym, x2: Math.max(a[0], b[0]), y2: ym, t: hh }
      : { x1: xm, y1: Math.min(a[1], b[1]), x2: xm, y2: Math.max(a[1], b[1]), t: w };
  };
  const clicDibujo = async (px: number, py: number, libre: boolean) => {
    const { p } = ajustar(px, py, libre);
    if (!inicioDib) { setInicioDib(p); return; }
    if (ms.herramienta === "linea") {
      const [dx, dy] = await ms.agregarPanel({ x1: inicioDib[0], y1: inicioDib[1], x2: p[0], y2: p[1], t: ms.espesorNuevo });
      setInicioDib([p[0] + dx, p[1] + dy]);         // encadena: el próximo paño parte del final de este
    } else {
      const q = panoRect(inicioDib, p);
      setInicioDib(null);
      if (q.t >= 5) await ms.agregarPanel(q);
    }
  };
  // Esc termina el trazo en curso antes de soltar la herramienta
  useEffect(() => {
    if (!inicioDib) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); setInicioDib(null); } };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [inicioDib]);

  useEffect(() => { setVista({ z: 1, ox: 0, oy: 0 }); setPiezaSel(null); setPrimera(null); }, [ms.muroActivo]);
  // Cada vista abre con la sección completa y centrada; solo Zonas edita (Estribos y SUBSEC son de verificación)
  useEffect(() => { setVista({ z: 1, ox: 0, oy: 0 }); }, [modo]);
  const edita = modo === "conf";
  useEffect(() => { if (!edita) { setPiezaSel(null); setPrimera(null); ms.seleccionarBarras([]); if (ms.herramienta !== "seleccion" && ms.herramienta !== "linea" && ms.herramienta !== "rect") ms.setHerramienta("seleccion"); } }, [edita]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ms.herramienta !== "estribo" && ms.herramienta !== "grapa") setPrimera(null); }, [ms.herramienta]);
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
      const t = e.target as HTMLElement;
      if (t.tagName === "SELECT" || t.closest(".sb-scroll, [data-sin-zoom]")) return;
      e.preventDefault();
      const rc = el.getBoundingClientRect();
      acercarRef.current(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - rc.left, e.clientY - rc.top);
    };
    el.addEventListener("wheel", rueda, { passive: false });
    return () => el.removeEventListener("wheel", rueda);
  }, [ref]);
  // Arrastrar la sección para moverla
  useEffect(() => {
    const mover = (e: MouseEvent) => {
      const a = arrastre.current;
      if (!a) return;
      const dx = e.clientX - a.x, dy = e.clientY - a.y;
      if (!a.movio && Math.hypot(dx, dy) < 4) return;
      a.movio = true;
      seMovio.current = true;
      setVista((v) => ({ ...v, ox: a.ox + dx, oy: a.oy + dy }));
    };
    const soltar = () => { arrastre.current = null; };
    window.addEventListener("mousemove", mover);
    window.addEventListener("mouseup", soltar);
    return () => { window.removeEventListener("mousemove", mover); window.removeEventListener("mouseup", soltar); };
  }, []);

  const sel = new Set(ms.barraSel);
  const selBarras = sec.barras.filter((b) => sel.has(b.id));
  const editable = modoBackend() === "electron";
  const zonaActiva = sec.zonas.find((z) => z.id === ms.zonaSel) ?? (modo === "armado" ? sec.zonas[0] : undefined);
  const panelActivo = sec.paneles.find((p) => p.id === ms.panelSel);
  const piezas = useMemo(() => [...sec.zonas.flatMap((z) => piezasDeZona(z, sec)), ...piezasAlma(sec)], [sec]);
  // Paños que llegan a un borde de extremo (encuentro en L o T) y aún no tienen pierna: dónde puede crecer el elemento
  const piernasNuevas = useMemo(() => {
    const out: { panel: string; extremo: 0 | 1 | null; s: number; punto: number[]; ancho: number }[] = [];
    const eje = (q: PanelMuro) => { const L = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1; return { L, ux: (q.x2 - q.x1) / L, uy: (q.y2 - q.y1) / L }; };
    for (const z of sec.zonas) {
      const p = sec.paneles.find((q) => q.id === z.panel);
      if (!p || z.poligono.length < 3 || (z.centro !== undefined && z.centro !== null)) continue;
      const [ex, ey] = (z.extremo ?? 0) === 0 ? [p.x1, p.y1] : [p.x2, p.y2];
      for (const q of sec.paneles) {
        if (q.id === p.id) continue;
        const { L, ux, uy } = eje(q);
        if (Math.abs(ux * eje(p).ux + uy * eje(p).uy) >= 0.98) continue;
        const sq = (ex - q.x1) * ux + (ey - q.y1) * uy, sc = Math.max(0, Math.min(L, sq));
        if (Math.hypot(ex - (q.x1 + ux * sc), ey - (q.y1 + uy * sc)) > q.t / 2 + 1) continue;        // no llega a este encuentro
        // ¿q ya tiene una zona que toca el elemento?
        const caja = (pg: number[][]) => [Math.min(...pg.map((c) => c[0])), Math.min(...pg.map((c) => c[1])), Math.max(...pg.map((c) => c[0])), Math.max(...pg.map((c) => c[1]))];
        const cz = caja(z.poligono);
        if (sec.zonas.some((w) => w.panel === q.id && w.poligono.length >= 3 && (() => { const c = caja(w.poligono); return c[0] < cz[2] + 1 && cz[0] < c[2] + 1 && c[1] < cz[3] + 1 && cz[1] < c[3] + 1; })())) continue;
        // Rombo sobre el eje de q, justo fuera del elemento
        const sz = z.poligono.map((c) => (c[0] - q.x1) * ux + (c[1] - q.y1) * uy);
        const extremo: 0 | 1 | null = sq < q.t + p.t ? 0 : sq > L - q.t - p.t ? 1 : null;
        const sPunto = extremo === 0 ? Math.max(...sz) + 4 : extremo === 1 ? Math.min(...sz) - 4 : sq + Math.max(...sz.map((v) => Math.abs(v - sq))) + 4;
        out.push({ panel: q.id, extremo, s: sq, punto: [q.x1 + ux * sPunto, q.y1 + uy * sPunto], ancho: p.t });
      }
    }
    return out;
  }, [sec]);
  const grupoSel = useMemo(() => new Set(ms.zonaSel ? (gruposBorde(sec).find((g) => g.some((z) => z.id === ms.zonaSel)) ?? []).map((z) => z.id) : []), [sec, ms.zonaSel]);
  // Subsección de diseño (alma y alas efectivas): la guardada o la del ACI por defecto; la del patrón vale para su grupo
  const idPatron = ms.muroActivo ? (ms.grupoDe[ms.muroActivo] ?? ms.muroActivo) : "";
  const hw = (ms.opciones[idPatron]?.hm ?? 15) * 100;
  const subsGuardadas = ms.subsecciones[idPatron];
  const subs = useMemo(() => { const g = subseccionesDe(subsGuardadas); return g.length ? g : subseccionesNorma(sec, hw); }, [subsGuardadas, sec, hw]);
  const sub = subs.find((q) => q.id === ms.subActiva) ?? subs[0];          // la que se mira (o la primera, para dibujarla)
  const secSub = useMemo(() => (sub ? seccionDeSubseccion(sec, sub, hw) : null), [sec, sub, hw]);
  // Las franjas de c son las de la sección completa (las subsecciones son análisis aparte)
  const ptsDiseno = pts;

  // Franjas de eje neutro / longitud de confinamiento para el modo FRANJA y vista general
  const franjasActivas = useMemo(() => {
    const out: { theta: number; prof: number; color: string; etiqueta: string; a: [number, number]; b: [number, number]; ux: number; uy: number; ext: number }[] = [];
    const build = (theta: number, prof: number, color: string, etiqueta: string) => {
      if (prof <= 0) return;
      const th = (theta * Math.PI) / 180, ux = Math.cos(th), uy = Math.sin(th);
      const pr = ptsDiseno.map((p) => p[0] * ux + p[1] * uy), ext = Math.max(...pr);
      const d = ext - prof, R = 1e4;
      const vx = -uy, vy = ux;
      out.push({ theta, prof, color, etiqueta, a: [d * ux + R * vx, d * uy + R * vy], b: [d * ux - R * vx, d * uy - R * vy], ux, uy, ext });
    };
    if (modo === "franja" && r?.bordes.planos.length) {
      const f = ms.filtroFranja;
      for (const pl of r.bordes.planos) {
        if (f === "M3" && pl.eje !== "2") continue;
        if (f === "M2" && pl.eje !== "3") continue;
        if (["0", "90", "180", "270"].includes(f) && String(pl.theta) !== f) continue;
        if (f === "biaxial") continue;
        const val = ms.tipoFranja === "lconf" ? (pl.l_conf_exacto ?? pl.l_conf) : pl.critico.c;
        build(pl.theta, val, COLOR_ANG[pl.theta] ?? COLOR_C, `${pl.theta}° · ${ms.tipoFranja === "lconf" ? "Lconf" : "c"} = ${fmt2(val)} cm`);
      }
      if (f === "biaxial" && r.bordes.biaxial?.length) {
        const peor = [...r.bordes.biaxial].sort((a, b) => b.c - a.c)[0];
        const val = ms.tipoFranja === "lconf" ? peor.l_conf : peor.c;
        build(peor.theta, val, "#ec4899", `Biaxial ${fmt2(peor.theta)}° · ${ms.tipoFranja === "lconf" ? "Lconf" : "c"} = ${fmt2(val)} cm`);
      }
    }
    return out;
  }, [modo, ms.filtroFranja, ms.tipoFranja, r, ptsDiseno]);

  // Arrastre de agarradera de longitud L de zona confinada
  const onMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (dibujando) {
      const rc = e.currentTarget.getBoundingClientRect();
      setPunteroDib(ajustar(e.clientX - rc.left, e.clientY - rc.top, e.shiftKey));
      return;
    }
    if (!dragZona || !editable) return;
    const rc = e.currentTarget.getBoundingClientRect();
    const p = inv(e.clientX - rc.left, e.clientY - rc.top);
    {
      const pan = sec.paneles.find((q) => q.id === dragZona.panelId);
      if (!pan) return;
      const lp = Math.hypot(pan.x2 - pan.x1, pan.y2 - pan.y1) || 1;
      const ux = (pan.x2 - pan.x1) / lp, uy = (pan.y2 - pan.y1) / lp;
      const s = (p.x - pan.x1) * ux + (p.y - pan.y1) * uy;
      // El largo se mide desde la cara extrema del concreto continuo (en un encuentro, la cara exterior de la esquina)
      const [s0, s1] = tramoContinuo(sec.paneles, pan);
      const nuevoL = dragZona.extremo === 0 ? Math.max(15, Math.round((s - s0) / 2.5) * 2.5) : Math.max(15, Math.round((s1 - s) / 2.5) * 2.5);
      ms.editarZona(dragZona.id, { largo: nuevoL });
    }
  };

  const clic = (e: React.MouseEvent<SVGSVGElement>) => {
    if (dragZona) { setDragZona(null); return; }
    if (modo === "cad") return;          // AUTOCAD: solo lectura
    if (seMovio.current) return;
    const rc = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    if (dibujando) { void clicDibujo(e.clientX - rc.left, e.clientY - rc.top, e.shiftKey); return; }
    const p = inv(e.clientX - rc.left, e.clientY - rc.top);
    if (ms.herramienta === "barra" && editable && edita) {
      ms.agregarBarra(p.x, p.y);
      return;
    }
    if (ms.herramienta === "zona" && editable && edita) {
      // Clic en un encuentro: un elemento de borde en L o T, con una pierna en cada paño que llega (borde de extremo) y,
      // en el paño que pasa de largo, un borde centrado en el encuentro; las piernas se combinan en un solo elemento
      const ejeDe = (q: PanelMuro) => { const L = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1; return { L, ux: (q.x2 - q.x1) / L, uy: (q.y2 - q.y1) / L }; };
      for (const pan of sec.paneles) {
        for (const [ex, ey] of [[pan.x1, pan.y1], [pan.x2, pan.y2]]) {
          const llegan = sec.paneles.filter((q) => {
            const { L, ux, uy } = ejeDe(q), s = Math.max(0, Math.min(L, (ex - q.x1) * ux + (ey - q.y1) * uy));
            return q.id === pan.id || Math.hypot(ex - (q.x1 + ux * s), ey - (q.y1 + uy * s)) <= q.t / 2 + 1;   // también cara a cara
          });
          const tMax = Math.max(...llegan.map((q) => q.t));
          if (llegan.length < 2 || Math.hypot(p.x - ex, p.y - ey) > tMax / 2 + 5) continue;
          llegan.forEach((q) => {
            const { L, ux, uy } = ejeDe(q), s = (ex - q.x1) * ux + (ey - q.y1) * uy;
            if (s < q.t + pan.t) ms.agregarZonaEnPanel(q.id, 0);
            else if (s > L - q.t - pan.t) ms.agregarZonaEnPanel(q.id, 1);
            else ms.agregarZonaIntermedia(q.id, s, Math.max(...llegan.filter((w) => w.id !== q.id).map((w) => w.t)));
          });
          return;
        }
      }
      // Paño más cercano al clic: cerca de un extremo, borde de extremo; en el medio, borde intermedio en ese punto
      let mejor: { id: string; s: number; L: number; d: number } | null = null;
      for (const pan of sec.paneles) {
        const L = Math.hypot(pan.x2 - pan.x1, pan.y2 - pan.y1) || 1, ux = (pan.x2 - pan.x1) / L, uy = (pan.y2 - pan.y1) / L;
        const sp = Math.max(0, Math.min(L, (p.x - pan.x1) * ux + (p.y - pan.y1) * uy));
        const d = Math.hypot(p.x - (pan.x1 + ux * sp), p.y - (pan.y1 + uy * sp));
        if (!mejor || d < mejor.d) mejor = { id: pan.id, s: sp, L, d };
      }
      if (mejor) {
        const borde = Math.max(30, 0.15 * mejor.L);
        if (mejor.s < borde) ms.agregarZonaEnPanel(mejor.id, 0);
        else if (mejor.s > mejor.L - borde) ms.agregarZonaEnPanel(mejor.id, 1);
        else ms.agregarZonaIntermedia(mejor.id, mejor.s);
      }
      return;
    }
    // Clic sobre un paño (fuera de zonas y barras): lo elige para editar su malla (y en una sección dibujada, su espesor)
    const panel = (modo === "conf" || modo === "corte") && ms.herramienta === "seleccion" ? sec.paneles.find((q) => {
      const L = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1, ux = (q.x2 - q.x1) / L, uy = (q.y2 - q.y1) / L;
      const s = (p.x - q.x1) * ux + (p.y - q.y1) * uy, o = -(p.x - q.x1) * uy + (p.y - q.y1) * ux;
      return s >= -q.t / 2 && s <= L + q.t / 2 && Math.abs(o) <= q.t / 2;
    }) : undefined;
    ms.seleccionarZona(null);
    ms.seleccionarPanel(panel?.id ?? null);
    setPiezaSel(null);
  };

  const piezaSelRef = useRef<string | null>(null);
  piezaSelRef.current = piezaSel;
  /** Zona a la que pertenece una pieza (su nombre empieza por «{zona}-»). */
  const zonaDePieza = (nombre: string) => sec.zonas.find((z) => nombre.startsWith(`${z.id}-`));
  const quitarPiezaSel = () => {
    const nombre = piezaSelRef.current, z = nombre ? zonaDePieza(nombre) : undefined;
    if (!nombre || !z || !editable) return;
    if (/-E\d+$/.test(nombre)) { setMensaje("El estribo principal no se elimina: cambie «Estribos cerr.» en la zona confinada."); return; }
    ms.quitarPieza(z.id, nombre);
    setPiezaSel(null);
  };
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (!teclaParaVista(e)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && ms.barraSel.length) ms.quitarBarras(ms.barraSel);
      if ((e.key === "Delete" || e.key === "Backspace") && piezaSelRef.current) quitarPiezaSel();
      if (e.key === "Escape") { ms.seleccionarBarras([]); ms.seleccionarZona(null); ms.seleccionarPanel(null); ms.setHerramienta("seleccion"); setPiezaSel(null); setPrimera(null); }
    };
    window.addEventListener("keydown", tecla);
    return () => window.removeEventListener("keydown", tecla);
  }, [ms]);

  /** Estribo o grapa con dos clics en barras de una misma zona de borde (como en columnas). */
  const elegirBarraPieza = (b: { id: number; x: number; y: number; zona: string }) => {
    if (!editable) return;
    const z = sec.zonas.find((q) => q.id === b.zona);
    if (!z) { setMensaje("Elija barras de una zona confinada (borde)."); return; }
    if (!primera) { setPrimera({ zona: z.id, id: b.id }); return; }
    if (primera.id === b.id) { setPrimera(null); return; }
    if (primera.zona !== z.id) { setMensaje("Las dos barras deben ser de la misma zona confinada."); return; }
    const a = sec.barras.find((q) => q.id === primera.id);
    if (!a) { setPrimera(null); return; }
    if (ms.herramienta === "estribo") {
      const g = geometriaZona(z, sec), la = g.loc(a.x, a.y), lb = g.loc(b.x, b.y);
      if (Math.abs(la.sL - lb.sL) < 1 || Math.abs(la.sB - lb.sB) < 1) {
        setMensaje("Un estribo necesita dos barras en esquinas opuestas: para dos barras en una misma línea, use una grapa.");
        setPrimera(null);
        return;
      }
    }
    ms.agregarPieza(z.id, { tipo: ms.herramienta === "estribo" ? "E" : "G", a: [a.x, a.y], b: [b.x, b.y] });
    setPrimera(null);
  };

  const diametros = [...new Set(sec.barras.map((b) => b.d))];
  // Cinta de la vista: un grupo por tipo de acción (sección, dibujo, agregar, definir, ver y exportar)
  const herr = (h: typeof ms.herramienta) => () => {
    if (h !== "linea" && h !== "rect" && modo !== "conf") ms.setModoLienzo("conf");   // se edita en BORDES · Zonas
    ms.setHerramienta(ms.herramienta === h ? "seleccion" : h);
  };
  const soloLectura = modo === "cad";
  // Menús de la placa (como la barra principal): archivo, dibujo, piezas, armado y vista; a la derecha, la herramienta activa
  const NOMBRE_HERR: Record<string, string> = { linea: "Línea", rect: "Rectángulo", zona: "Borde", estribo: "Estribo", grapa: "Grapa", barra: "Barra" };
  const it = (etiqueta: string, accion: () => void, extra: { deshabilitado?: boolean; marcado?: boolean } = {}): ItemMenu => ({ etiqueta, accion, ...extra });
  const sep: ItemMenu = { tipo: "separador" };
  const menus: { titulo: string; items: ItemMenu[] }[] = [
    { titulo: "Archivo", items: [
      it("Nueva sección", () => void abrirSeccionNueva()), it("Abrir…", () => void abrirSeccionArchivo()), it("Guardar", () => void guardarSeccion()),
      it("Secciones de ejemplo", () => void cargarSeccionesEjemplo()), sep,
      it("Enviar a SAP2000", () => { setMensaje("Creando la sección en SAP2000…"); void ms.enviarSap().then(setMensaje); }, { deshabilitado: !editable || ms.ocupado }),
    ] },
    { titulo: "Dibujar", items: [
      it("Paño con línea", herr("linea"), { marcado: ms.herramienta === "linea", deshabilitado: soloLectura }),
      it("Paño con rectángulo", herr("rect"), { marcado: ms.herramienta === "rect", deshabilitado: soloLectura }),
    ] },
    { titulo: "Agregar", items: [
      it("Elemento de borde", herr("zona"), { marcado: ms.herramienta === "zona", deshabilitado: !editable || soloLectura }),
      it("Estribo", herr("estribo"), { marcado: ms.herramienta === "estribo", deshabilitado: !editable || soloLectura }),
      it("Grapa", herr("grapa"), { marcado: ms.herramienta === "grapa", deshabilitado: !editable || soloLectura }),
      it("Barra libre", herr("barra"), { marcado: ms.herramienta === "barra", deshabilitado: !editable || soloLectura }),
    ] },
    { titulo: "Armado", items: [
      it("Armado automático", () => void ms.armadoAutomatico(), { deshabilitado: !editable || soloLectura }),
      it("Malla de un paño", () => { if (modo !== "conf" && modo !== "corte") ms.setModoLienzo("conf"); ms.seleccionarPanel(ms.panelSel ? null : (sec.paneles[0]?.id ?? null)); },
         { marcado: !!ms.panelSel, deshabilitado: soloLectura }),
      it("Alma y alas (subsección)", () => ms.setModoLienzo("subsec"), { marcado: modo === "subsec" }),
      ...(!esDibujada(ms.muroActivo) ? [it(`Ejes de análisis (eje 2 a ${fmt2(sec.angulo)}°)…`, () => setPopEjes(true))] : []),
    ] },
    { titulo: "Ver", items: [
      it("Ejes 2-3 y centroide", alternarEjes, { marcado: verEjes }),
      it("Separación entre barras", alternarSep, { marcado: verSep }),
    ] },
  ];
  const cinta = (
    <div className="flex h-[20px] shrink-0 items-center border-b border-[var(--sb-border)] bg-[var(--sb-panel)] pr-1.5">
      <BarraMenus menus={menus} />
      <div className="flex-1" />
      {NOMBRE_HERR[ms.herramienta] && (
        <span className="flex items-center gap-1 text-[10px]">
          <span className="rounded-[3px] bg-[var(--sb-brand)] px-1.5 text-white">{NOMBRE_HERR[ms.herramienta]}</span>
          {ms.herramienta === "barra" && (
            <select className="sb-input h-[17px] text-[10px]" title="Diámetro de la barra nueva" value={ms.dBarraNueva} onChange={(e) => ms.setDBarraNueva(e.target.value)}>
              {DIAMETROS_MURO.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
          <button type="button" className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" title="Terminar (Esc)" onClick={() => ms.setHerramienta("seleccion")}>✕</button>
        </span>
      )}
      {/* Como en columnas: calcula con la sección, cargas y parámetros actuales */}
      <button type="button" className="sb-btn sb-btn-primary ml-1.5 !h-[18px] !px-2 !text-[10px] disabled:opacity-40" disabled={ms.ocupado}
              title="Calcula diagramas, M-φ y verificaciones con la sección actual" onClick={() => void useMuroStore.getState().calcular()}>
        {ms.ocupado ? "Calculando…" : "Calcular"}
      </button>
    </div>
  );
  const conPiezas = modo !== "corte" && modo !== "barras";

  // Cotas de la sección (como en columnas): parciales en la primera fila (zonas y alma) y totales en la segunda
  const dibujarCotas = (X: (x: number) => number, Y: (y: number) => number) => {
    const horiz = (p: PanelMuro) => Math.abs(p.x2 - p.x1) >= Math.abs(p.y2 - p.y1);
    const cortesX = [...xs], cortesY = [...ys];
    sec.zonas.forEach((z) => {
      const pan = sec.paneles.find((p) => p.id === z.panel);
      if (!pan || z.poligono.length < 3) return;
      (horiz(pan) ? cortesX : cortesY).push(...z.poligono.map((q) => (horiz(pan) ? q[0] : q[1])));
    });
    const ux = unicos(cortesX.filter((v) => v >= xmin - 0.5 && v <= xmax + 0.5));
    const uy = unicos(cortesY.filter((v) => v >= ymin - 0.5 && v <= ymax + 0.5));
    const yb = Y(ymin), xb = X(xmax);
    const filaH = ux.length > 2 ? 1 : 0, filaV = uy.length > 2 ? 1 : 0;
    return (
      <g pointerEvents="none">
        {filaH > 0 && ux.slice(0, -1).map((x, i) => <Cota key={`h${i}`} a={X(x)} b={X(ux[i + 1])} pos={yb + COTA_SEP} valor={(ux[i + 1] - x) / 100} indice={i} />)}
        <Cota a={X(xmin)} b={X(xmax)} pos={yb + COTA_SEP + filaH * COTA_FILA} valor={(xmax - xmin) / 100} />
        {filaV > 0 && uy.slice(0, -1).map((y, i) => <Cota key={`v${i}`} vertical a={Y(y)} b={Y(uy[i + 1])} pos={xb + COTA_SEP} valor={(uy[i + 1] - y) / 100} indice={i} />)}
        <Cota vertical a={Y(ymin)} b={Y(ymax)} pos={xb + COTA_SEP + filaV * COTA_FILA} valor={(ymax - ymin) / 100} />
      </g>
    );
  };

  /** Cara de una zona que mira hacia arriba o a la izquierda en pantalla (allí no van las cotas de la sección). */
  const caraLibre = (z: ZonaBordeMuro) => {
    const g = geometriaZona(z, sec);
    const nB: [number, number] = [g.uB[0], -g.uB[1]];       // normal en pantalla de la cara sB = lenB
    const arriba = nB[0] * 0.5 + nB[1] < 0;
    return { g, sB: arriba ? g.lenB : 0, normal: (arriba ? nB : [-nB[0], -nB[1]]) as [number, number] };
  };

  /** Detalle de armado (sobre el plano): separación entre barras a escala del plano (texto de 3 cm, líneas finas, a 4 cm
   *  de la sección, entre ella y sus cotas) y los extremos de barras horizontales que no desarrollan su anclaje. */
  const detalle = () => {
    const fs = Math.max(3, Math.min(11, 3 * k));
    const d = 4 * k;
    type G = NonNullable<typeof sepMuro>["arriba"][number];
    const cotaH = (g: G, pos: number, i: number, k2: string, adentro: 1 | -1) => <Cota key={k2} a={X(g.desde)} b={X(g.hasta)} pos={pos} adentro={adentro} texto={textoSeparacion(g)} mal={g.mal} indice={i} fs={fs} />;
    const cotaV = (g: G, pos: number, i: number, k2: string, adentro: 1 | -1) => <Cota key={k2} vertical a={Y(g.desde)} b={Y(g.hasta)} pos={pos} adentro={adentro} texto={textoSeparacion(g)} mal={g.mal} indice={i} fs={fs} />;
    return (
      <g pointerEvents="none">
        {sepMuro && <>
          {sepMuro.arriba.map((g, i) => cotaH(g, Y(ymax) - d, i, `wa${i}`, 1))}
          {sepMuro.izquierda.map((g, i) => cotaV(g, X(xmin) - d, i, `wi${i}`, 1))}
          {sepMuro.abajo.map((g, i) => cotaH(g, Y(ymin) + d, i, `wb${i}`, -1))}
          {sepMuro.derecha.map((g, i) => cotaV(g, X(xmax) + d, i, `wd${i}`, -1))}
        </>}
        {mallaH.flatMap((bh) => bh.anclajes.map((a, i) => {
          if (a.cumple) return null;
          const [ex, ey] = P(bh.extremos[i]);
          return <circle key={`fa-${bh.nombre}-${i}`} cx={ex} cy={ey} r={Math.max(4, 3 * k)} fill="none" stroke="var(--sb-fail)" strokeWidth={1.2} />;
        }))}
        {mallaH.map((bh) => (
          <polyline key={`h-${bh.nombre}`} points={bh.puntos.map((q) => P(q).join(",")).join(" ")} fill="none" stroke="transparent" strokeWidth={8} pointerEvents="stroke">
            <title>{textoBarraH(bh)}</title>
          </polyline>
        ))}
      </g>
    );
  };

  return (
    <div className="flex h-full w-full flex-col">
    {cinta}
    <div ref={ref} className="relative min-h-0 w-full flex-1 select-none overflow-hidden" onMouseUp={() => setDragZona(null)}>
      {modo === "cad" && <BotonVistaAutocad fiel={fiel} onCambiar={setVistaAutocadFiel} />}
      {w > 0 && (
        <svg width={w} height={h} onClick={clic} className={dibujando ? "[&_*]:pointer-events-none" : undefined}
             style={{ cursor: ["barra", "zona", "estribo", "grapa"].includes(ms.herramienta) ? "crosshair" : dragZona ? "ew-resize" : arrastre.current?.movio ? "grabbing" : "default" }}
             onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); if ((e.button === 0 || e.button === 1) && !dragZona) { seMovio.current = false; arrastre.current = { x: e.clientX, y: e.clientY, ox: vista.ox, oy: vista.oy, movio: false }; } }}
             onDoubleClick={() => setVista({ z: 1, ox: 0, oy: 0 })}
             onMouseMove={onMouseMove} onMouseLeave={() => setDragZona(null)}>
          <defs>
            <clipPath id="muro-clip">{sec.poligonos.map((pg, i) => <polygon key={i} points={pg.map((p) => P(p).join(",")).join(" ")} />)}</clipPath>
            {franjasActivas.map((f, i) => (
              <pattern key={i} id={`muro-franja-${i}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform={`rotate(${45 + f.theta})`}>
                <line x1={0} y1={0} x2={0} y2={6} stroke={f.color} strokeWidth={2.2} strokeOpacity={0.42} />
              </pattern>
            ))}
          </defs>

          {cadFiel ? <rect width={w} height={h} fill={FONDO_AUTOCAD} /> : <FondoCuadricula w={w} h={h} k={k} ox={X(0)} oy={Y(0)} />}

          {/* AUTOCAD: solo el plano de la placa, idéntico al que se dibuja en AutoCAD */}
          {plano ? <><VistaPlanoMuro plano={plano} X={X} Y={Y} k={k} autocad={cadFiel ? tinta : undefined} />{modo === "despiece" && detalle()}</> : <>

          {/* Concreto (la misma paleta de las columnas) */}
          {sec.poligonos.map((pg, i) => (
            <polygon key={i} points={pg.map((p) => P(p).join(",")).join(" ")} fill={COLOR_SECCION.concreto} stroke={COLOR_SECCION.borde} strokeWidth={0.9} />
          ))}

          {/* Modo CORTE: subsecciones de diseño por dirección. Con una dirección elegida, los paños que resisten esa dirección se
              resaltan (azul, con su ϕVn) y los demás quedan con borde rojo punteado: no entran en esa verificación */}
          {modo === "corte" && sec.paneles.map((p) => {
            const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1;
            const ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L;
            const nx = -uy * (p.t / 2), ny = ux * (p.t / 2);
            const esEje2 = p.eje_corte === "2" || ((p.eje_corte ?? "auto") === "auto" && Math.abs(ux) > 0.9);
            const esEje3 = p.eje_corte === "3" || ((p.eje_corte ?? "auto") === "auto" && Math.abs(uy) > 0.9);
            const dir: "2" | "3" | null = esEje2 ? "2" : esEje3 ? "3" : null;
            const enSub = ms.subseccion === "todas" ? dir !== null : dir === ms.subseccion;
            const col = ms.subseccion === "todas" ? (esEje2 ? COLOR_EJE2 : esEje3 ? COLOR_EJE3 : "#64748b") : "var(--sb-select)";
            const infoP = (dir ? r?.corte[dir] : undefined)?.paneles.find((q) => q.panel === p.id);
            // Área resistente: todo el concreto continuo del paño en su dirección (encuentros incluidos), como en el motor
            const s0 = infoP?.s_ini ?? -extensionPanel(sec.paneles, p, p.x1, p.y1);
            const s1 = infoP?.s_fin ?? L + extensionPanel(sec.paneles, p, p.x2, p.y2);
            const ax = p.x1 + ux * s0, ay = p.y1 + uy * s0, bx = p.x1 + ux * s1, by = p.y1 + uy * s1;
            const mx = X((ax + bx) / 2), my = Y((ay + by) / 2);
            const poly = [[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]];
            // Rótulo «Paño 1 · ϕVn 42.10 tonf» en una caja a la medida de su texto
            const rot = `${nombrePano(sec, p.id)} · ϕVn ${fmt2(infoP?.phiVn ?? 0)} tonf`, aRot = anchoTexto(rot, FS - 0.5) + 12;
            return (
              <g key={`corte-${p.id}`} style={{ cursor: "pointer" }} onClick={(e) => { e.stopPropagation(); ms.seleccionarPanel(p.id); }}>
                {enSub
                  ? <polygon points={poly.map((q) => P(q).join(",")).join(" ")} fill={col} fillOpacity={ms.subseccion === "todas" ? 0.18 : 0.22} stroke={col} strokeWidth={ms.subseccion === "todas" ? 1.2 : 1.8} />
                  : <polygon points={poly.map((q) => P(q).join(",")).join(" ")} fill="none" stroke="#dc2626" strokeWidth={1.1} strokeDasharray="3 3" />}
                {enSub && (
                  <>
                    <rect x={mx - aRot / 2} y={my - 9} width={aRot} height={18} rx={3} fill="var(--sb-bg)" stroke={col} strokeWidth={0.8} />
                    <text x={mx} y={my + 3} textAnchor="middle" fontSize={FS - 0.5} fontWeight={600} fill={col}>{rot}</text>
                  </>
                )}
              </g>
            );
          })}

          {/* SUBSEC: el alma y sus alas efectivas sobre la sección completa; lo que queda fuera, más tenue */}
          {modo === "subsec" && (
            <g pointerEvents="none">
              {sec.poligonos.map((pg, i) => <polygon key={`sf${i}`} points={pg.map((q) => P(q).join(",")).join(" ")} fill="var(--sb-bg)" fillOpacity={0.55} />)}
              {secSub?.poligonos.map((pg, i) => <polygon key={`ss${i}`} points={pg.map((q) => P(q).join(",")).join(" ")} fill="rgba(37,99,235,0.16)" stroke="#2563eb" strokeWidth={1.4} />)}
            </g>
          )}

          {/* Zonas de borde: contorno discontinuo; clic para editarlas */}
          {modo !== "corte" && sec.zonas.map((z) => {
            // La zona elegida y las demás piernas de su elemento (L o T) se resaltan juntas
            // (el ala que se edita, más marcada)
            const esAla = ms.zonaSel === z.id, esSel = esAla || grupoSel.has(z.id);
            return (
              <polygon key={z.id} points={z.poligono.map((p) => P(p).join(",")).join(" ")}
                       fill={esAla ? "rgba(14,165,233,0.16)" : esSel ? "rgba(14,165,233,0.06)" : "transparent"} stroke={esSel ? "var(--sb-select)" : COLOR_SECCION.borde}
                       strokeOpacity={esSel ? 1 : 0.55} strokeWidth={esAla ? 1.8 : esSel ? 1.1 : 0.8} strokeDasharray="4 2" style={{ cursor: "pointer" }}
                       onClick={(e) => { e.stopPropagation(); if (!seMovio.current) ms.seleccionarZona(z.id); }}>
                <title>{`${z.id} (${z.tipo}) · ${fmt2(z.largo)} × ${fmt2(z.espesor)} cm · clic para editar`}</title>
              </polygon>
            );
          })}

          {/* Estribos y grapas: la geometría de las columnas (ramas tangentes a las barras, ganchos de 135°) */}
          {conPiezas && piezas.map((p) => {
            const pts = p.puntos.map((q) => P(q).join(",")).join(" ");
            const elegida = piezaSel === p.nombre;
            // Las grapas del alma salen de la opción del paño: no se eligen ni se borran una a una
            const clicable = editable && edita && ms.herramienta === "seleccion" && !/-GA\d+$/.test(p.nombre);
            return (
              <g key={p.nombre}>
                <polyline points={pts} fill="none" stroke={elegida ? "var(--sb-select)" : colorPiezaMuro(p)}
                          strokeWidth={Math.max(0.35, p.db * k * 0.55) + (elegida ? 1.6 : 0)} strokeLinejoin="round" strokeLinecap="round" pointerEvents="none" />
                {clicable && (
                  <polyline points={pts} fill="none" stroke="transparent" strokeWidth={Math.max(8, p.db * k * 0.55 + 6)} strokeLinejoin="round" strokeLinecap="round"
                            style={{ cursor: "pointer" }}
                            onClick={(e) => { e.stopPropagation(); if (seMovio.current) return; ms.seleccionarBarras([]); setPiezaSel(elegida ? null : p.nombre); }}>
                    <title>{`${p.nombre} · ${p.tipo === "G" ? "grapa" : p.principal ? "estribo principal" : "estribo complementario"} · clic para elegirla; Supr la elimina`}</title>
                  </polyline>
                )}
              </g>
            );
          })}

          {/* Agarradera (rombo) para estirar L con el mouse en modo CONF */}
          {modo === "conf" && editable && sec.zonas.map((z) => {
            if (z.poligono.length !== 4 || (z.centro !== undefined && z.centro !== null)) return null;
            const ext = z.extremo ?? 0;
            const pInt = ext === 0 ? [(z.poligono[1][0] + z.poligono[2][0]) / 2, (z.poligono[1][1] + z.poligono[2][1]) / 2] : [(z.poligono[0][0] + z.poligono[3][0]) / 2, (z.poligono[0][1] + z.poligono[3][1]) / 2];
            const [hx, hy] = P(pInt);
            return (
              <rect key={`ag-${z.id}`} x={hx - 4} y={hy - 4} width={8} height={8} fill="#f59e0b" stroke="var(--sb-bg)" strokeWidth={1}
                    transform={`rotate(45 ${hx} ${hy})`} style={{ cursor: "ew-resize" }}
                    onMouseDown={(e) => { e.stopPropagation(); setDragZona({ id: z.id, panelId: z.panel, extremo: ext }); }}>
                <title>Arrastrar para modificar la longitud L de {z.id}</title>
              </rect>
            );
          })}

          {/* Crecer el elemento en L o T: en cada paño que llega a un borde de esquina y aún no tiene pierna, un rombo
              hueco en la cara del elemento; al arrastrarlo nace la pierna en ese paño (en un paño que pasa, un clic
              agrega el borde centrado en el encuentro: la T) */}
          {modo === "conf" && editable && piernasNuevas.map((g) => {
            const [hx, hy] = P(g.punto);
            return (
              <rect key={`pn-${g.panel}-${g.extremo ?? "c"}`} x={hx - 4} y={hy - 4} width={8} height={8} fill="var(--sb-bg)" stroke="#f59e0b" strokeWidth={1.6}
                    transform={`rotate(45 ${hx} ${hy})`} style={{ cursor: g.extremo === null ? "copy" : "ew-resize" }}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      if (g.extremo === null) { ms.agregarZonaIntermedia(g.panel, g.s, g.ancho); return; }
                      ms.agregarZonaEnPanel(g.panel, g.extremo);
                      const id = useMuroStore.getState().zonaSel;
                      if (id) setDragZona({ id, panelId: g.panel, extremo: g.extremo });
                    }}>
                <title>Arrastrar para agregar la pierna del elemento en este paño</title>
              </rect>
            );
          })}

          {/* Franjas comprimidas / eje neutro */}
          {franjasActivas.map((fr, i) => (
            <g key={`fr-${i}`} clipPath="url(#muro-clip)" pointerEvents="none">
              <polygon points={[[fr.a[0], fr.a[1]], [fr.b[0], fr.b[1]], [fr.b[0] + 1e4 * fr.ux, fr.b[1] + 1e4 * fr.uy], [fr.a[0] + 1e4 * fr.ux, fr.a[1] + 1e4 * fr.uy]].map((p) => P(p).join(",")).join(" ")}
                       fill={`url(#muro-franja-${i})`} />
              <line x1={X(fr.a[0])} y1={Y(fr.a[1])} x2={X(fr.b[0])} y2={Y(fr.b[1])} stroke={fr.color} strokeWidth={1.4} strokeDasharray="6 3" />
            </g>
          ))}
          {/* Cotas de c / Lconf en el modo FRANJA: arriba (M3) o a la izquierda (M2), con el estilo de cotas de la sección */}
          {modo === "franja" && (() => {
            // Cada cota va junto a la fibra comprimida que mide: arriba las de M3 (0° y 180°), a la izquierda las de M2
            // (90° y 270°), pegadas al borde de la sección en ese tramo. Solo bajan una fila si se montan sobre otra.
            // Fila de cada cota (px a lo largo de su lado): la primera libre donde no se monta sobre otra
            const usadas: { lado: "h" | "v"; a: number; b: number; fila: number }[] = [];
            const fila = (lado: "h" | "v", a: number, b: number) => {
              let n = 0;
              while (usadas.some((q) => q.lado === lado && q.fila === n && Math.min(q.b, b) > Math.max(q.a, a) - 2)) n++;
              usadas.push({ lado, a, b, fila: n });
              return n;
            };
            const enTramo = (eje: 0 | 1, lo: number, hi: number) => pts.filter((q) => q[eje] >= lo - 0.5 && q[eje] <= hi + 0.5);
            return franjasActivas.map((fr, i) => {
              const x1 = fr.ext * fr.ux, x2 = (fr.ext - fr.prof) * fr.ux, y1 = fr.ext * fr.uy, y2 = (fr.ext - fr.prof) * fr.uy;
              if (Math.abs(fr.ux) > 0.9) {
                const lo = Math.min(x1, x2), hi = Math.max(x1, x2);
                const tope = Math.max(...enTramo(0, lo, hi).map((q) => q[1]), -Infinity);
                const yT = Number.isFinite(tope) ? tope : ymax;
                return <CotaAlineada key={`cf-${i}`} a={[X(x1), Y(yT)]} b={[X(x2), Y(yT)]} normal={[0, -1]} sep={14 + fila("h", X(lo), X(hi)) * COTA_FILA} texto={fr.etiqueta} color={fr.color} negrita />;
              }
              if (Math.abs(fr.uy) > 0.9) {
                const lo = Math.min(y1, y2), hi = Math.max(y1, y2);
                const izq = Math.min(...enTramo(1, lo, hi).map((q) => q[0]), Infinity);
                const xI = Number.isFinite(izq) ? izq : xmin;
                return <CotaAlineada key={`cf-${i}`} a={[X(xI), Y(y1)]} b={[X(xI), Y(y2)]} normal={[-1, 0]} sep={14 + fila("v", Y(hi), Y(lo)) * COTA_FILA} texto={fr.etiqueta} color={fr.color} negrita />;
              }
              const nrm = Math.hypot(fr.uy, fr.ux) || 1;
              return <CotaAlineada key={`cf-${i}`} a={P([x1, y1])} b={P([x2, y2])} normal={[fr.uy / nrm, fr.ux / nrm]} sep={14} texto={fr.etiqueta} color={fr.color} negrita />;
            });
          })()}

          {/* Cotas de lo que se verifica en ARMADO: largo del estribo, hx (la mayor separación) y traslape */}
          {modo === "armado" && ms.verificarZona && zonaActiva && zonaActiva.poligono.length === 4 && (() => {
            const { g, sB, normal } = caraLibre(zonaActiva);
            const pz = piezas.filter((p) => p.tipo === "E" && p.nombre.startsWith(`${zonaActiva.id}-`));
            const ext = (p: PiezaDibujo) => {
              const s = p.puntos.map(([x, y]) => (x - g.c0[0]) * g.uL[0] + (y - g.c0[1]) * g.uL[1]);
              return [Math.min(...s), Math.max(...s)] as const;
            };
            const gaps = g.sCols.slice(1).map((c, i) => c - g.sCols[i]);
            const iHx = gaps.length ? gaps.indexOf(Math.max(...gaps)) : -1;
            const filas: ReactNode[] = [];
            if (pz[0]) { const [a, b] = ext(pz[0]); filas.push(<CotaAlineada key="e" a={P(g.pt(a, sB))} b={P(g.pt(b, sB))} normal={normal} sep={16} texto={`estribo ${fmt2(b - a)} cm`} />); }
            if (iHx >= 0) filas.push(<CotaAlineada key="hx" a={P(g.pt(g.sCols[iHx], sB))} b={P(g.pt(g.sCols[iHx + 1], sB))} normal={normal} sep={16 + FILA_VERIF} texto={`hx ${fmt2(gaps[iHx])} cm`} />);
            if (pz.length >= 2) {
              const [, b0] = ext(pz[0]), [a1] = ext(pz[1]);
              filas.push(<CotaAlineada key="t" a={P(g.pt(a1, sB))} b={P(g.pt(b0, sB))} normal={normal} sep={16 + 2 * FILA_VERIF} texto={`traslape ${fmt2(b0 - a1)} cm`} />);
            }
            return <g>{filas}</g>;
          })()}

          {/* Cuantías del alma en el modo CONF: ρl y ρt en dos filas. Un paño que es todo elemento de borde no tiene alma:
              no lleva este rótulo (sus cuantías son las del borde, en BORDES · Estribos) */}
          {modo === "conf" && sec.paneles.map((p) => {
            const alma = tramoAlma(sec, p);
            if (alma.largo < 15 || r?.cuantias.filas.find((f) => f.panel === p.id)?.es_borde) return null;
            const dV = p.d_malla_v ?? '3/8"', sV = p.s_malla_v ?? 20;
            const dH = p.d_malla_h ?? '3/8"', sH = p.s_malla_h ?? 20;
            const cort = p.cortinas ?? 2;
            const rhoL = ((cort * (AREA_BARRA[dV] ?? AREA_BARRA['3/8"'])) / (p.t * sV)) * 100;
            const rhoT = ((cort * (AREA_BARRA[dH] ?? AREA_BARRA['3/8"'])) / (p.t * sH)) * 100;
            const okL = rhoL >= 0.25 - 1e-4, okT = rhoT >= 0.25 - 1e-4;
            // En el alma (el tramo libre de bordes más largo): dentro del paño solo si cabe entre las dos cortinas de la
            // malla sin tapar sus barras; si no, afuera
            const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1;
            let [mx, my] = P([p.x1 + ((p.x2 - p.x1) / L) * alma.centro, p.y1 + ((p.y2 - p.y1) / L) * alma.centro]);
            const horizP = Math.abs(p.x2 - p.x1) >= Math.abs(p.y2 - p.y1);
            const entreCortinas = (p.t - 2 * (2.5 + diametroCm(dV))) * k - 6;
            if (entreCortinas >= (horizP ? 28 : 72)) {
              if (Math.hypot(mx - X(0), my - Y(0)) < 60) { mx += ((p.x2 - p.x1) / L) * 78; my -= ((p.y2 - p.y1) / L) * 78; }
            } else {
              const cmx = (p.x1 + p.x2) / 2, cmy = (p.y1 + p.y2) / 2;
              // hacia el centro de la sección (la concavidad de una L, C o T): afuera van las cotas
              if (horizP) my += ((cmy >= (ymin + ymax) / 2 - 1e-6) ? 1 : -1) * ((p.t * k) / 2 + 20);
              else mx += ((cmx <= (xmin + xmax) / 2 + 1e-6) ? 1 : -1) * ((p.t * k) / 2 + 42);
            }
            return (
              <g key={`rho-${p.id}`} style={{ cursor: "pointer" }} onClick={(e) => { e.stopPropagation(); ms.seleccionarPanel(p.id); }}>
                <rect x={mx - 36} y={my - 14} width={72} height={28} rx={3} fill="var(--sb-bg)" fillOpacity={0.94}
                      stroke={okL && okT ? "var(--sb-ok)" : "var(--sb-fail)"} strokeWidth={0.9} />
                <text x={mx} y={my - 2.5} textAnchor="middle" fontSize={FS - 0.5} fontWeight={600} fill={okL ? "var(--sb-ok)" : "var(--sb-fail)"}>ρl {rhoL.toFixed(3)} %</text>
                <text x={mx} y={my + 9.5} textAnchor="middle" fontSize={FS - 0.5} fontWeight={600} fill={okT ? "var(--sb-ok)" : "var(--sb-fail)"}>ρt {rhoT.toFixed(3)} %</text>
                <title>Clic para editar la malla del paño {p.id} (Ø{dV}@{sV} V · Ø{dH}@{sH} H)</title>
              </g>
            );
          })}

          {/* Ejes locales 2 (verde) y 3 (azul) en el centroide */}
          {modo !== "despiece" && verEjes && (
            <g pointerEvents="none" fontSize={FS} fontWeight={600}>
              <line x1={X(0)} y1={Y(0)} x2={X(0) + 34} y2={Y(0)} stroke={COLOR_EJE2} strokeWidth={1.3} />
              <path d={`M${X(0) + 34},${Y(0)} l-6,-3 v6 z`} fill={COLOR_EJE2} /><text x={X(0) + 38} y={Y(0) + 3} fill={COLOR_EJE2}>2</text>
              <line x1={X(0)} y1={Y(0)} x2={X(0)} y2={Y(0) - 34} stroke={COLOR_EJE3} strokeWidth={1.3} />
              <path d={`M${X(0)},${Y(0) - 34} l-3,6 h6 z`} fill={COLOR_EJE3} /><text x={X(0) + 4} y={Y(0) - 36} fill={COLOR_EJE3}>3</text>
              <circle cx={X(0)} cy={Y(0)} r={2.4} fill="#f59e0b" /><text x={X(0) + 5} y={Y(0) + 11} fontSize={FS - 2} fill="#d97706">CG</text>
            </g>
          )}

          {/* Barras longitudinales: negras, como en columnas */}
          {sec.barras.map((b) => {
            // A escala real en todos los modos, como los estribos: al alejar la sección el acero se achica con ella
            const rr = Math.max(0.6, (diametroCm(b.d) / 2) * k);
            const [bx, by] = P([b.x, b.y]);
            return (
              <g key={b.id} style={{ cursor: edita ? "pointer" : "default" }}
                 onClick={(e) => {
                   e.stopPropagation();
                   if (seMovio.current || !edita) return;
                   if (ms.herramienta === "estribo" || ms.herramienta === "grapa") { elegirBarraPieza(b); return; }
                   if (ms.herramienta !== "seleccion") return;
                   setPiezaSel(null);
                   ms.seleccionarBarras(e.shiftKey || e.ctrlKey ? (sel.has(b.id) ? ms.barraSel.filter((q) => q !== b.id) : [...ms.barraSel, b.id]) : [b.id]);
                 }}>
                <circle cx={bx} cy={by} r={rr + 4} fill="transparent" />
                {primera?.id === b.id && <circle cx={bx} cy={by} r={rr + 3} fill="none" stroke={COLOR_C} strokeWidth={1.6} strokeDasharray="2 2" />}
                {sel.has(b.id) && <circle cx={bx} cy={by} r={rr + 2.2} fill="none" stroke="var(--sb-select)" strokeWidth={1.4} />}
                <circle cx={bx} cy={by} r={rr} fill={modo === "barras" ? ROLES_BARRA[rolBarra(b.zona)].color : COLOR_SECCION.barra} />
                <title>{`#${b.id} · Ø${b.d} · (${fmt2(b.x)}, ${fmt2(b.y)}) cm · ${b.zona}`}</title>
              </g>
            );
          })}

          {/* Dibujo de paños: vista previa del paño (con su espesor) y el punto con imán */}
          {dibujando && punteroDib && (() => {
            const fin = punteroDib.p;
            let poly: number[][] | null = null, texto = "";
            if (inicioDib && ms.herramienta === "linea") {
              const L = Math.hypot(fin[0] - inicioDib[0], fin[1] - inicioDib[1]);
              if (L > 0.5) {
                const nx = (-(fin[1] - inicioDib[1]) / L) * ms.espesorNuevo / 2, ny = ((fin[0] - inicioDib[0]) / L) * ms.espesorNuevo / 2;
                poly = [[inicioDib[0] + nx, inicioDib[1] + ny], [fin[0] + nx, fin[1] + ny], [fin[0] - nx, fin[1] - ny], [inicioDib[0] - nx, inicioDib[1] - ny]];
                texto = `L = ${fmt2(L / 100)} m · e = ${fmt2(ms.espesorNuevo / 100)} m`;
              }
            } else if (inicioDib) {
              const q = panoRect(inicioDib, fin);
              poly = [[inicioDib[0], inicioDib[1]], [fin[0], inicioDib[1]], [fin[0], fin[1]], [inicioDib[0], fin[1]]];
              texto = `${fmt2(Math.hypot(q.x2 - q.x1, q.y2 - q.y1) / 100)} × ${fmt2(q.t / 100)} m`;
            }
            const [fx, fy] = P(fin);
            return (
              <g pointerEvents="none">
                {poly && <polygon points={poly.map((q) => P(q).join(",")).join(" ")} fill="rgba(37,99,235,0.14)" stroke="#2563eb" strokeWidth={1.2} strokeDasharray="5 3" />}
                {inicioDib && ms.herramienta === "linea" && <line x1={P(inicioDib)[0]} y1={P(inicioDib)[1]} x2={fx} y2={fy} stroke="#2563eb" strokeWidth={0.8} />}
                {punteroDib.iman ? <rect x={fx - 4} y={fy - 4} width={8} height={8} fill="none" stroke="#ea8a1a" strokeWidth={1.4} />
                  : <circle cx={fx} cy={fy} r={3} fill="#2563eb" />}
                {texto && <text x={fx + 8} y={fy - 8} fontSize={FS} fill="#2563eb" stroke="var(--sb-bg)" strokeWidth={2.6} strokeLinejoin="round" paintOrder="stroke">{texto}</text>}
              </g>
            );
          })()}

          {modo !== "corte" && dibujarCotas(X, Y)}
          </>}
        </svg>
      )}

      {/* Leyenda (los mismos colores de las columnas); la vista AUTOCAD es solo el plano */}
      {modo !== "cad" && modo !== "despiece" && <div className="pointer-events-none absolute left-2 right-[80px] top-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-[var(--sb-text-dim)]">
        <span><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: COLOR_SECCION.barra }} />Barras ({diametros.join(", ")})</span>
        <span><span className="mr-1 inline-block h-[3px] w-3 align-middle" style={{ background: COLOR_SECCION.estribo }} />Estribo</span>
        <span><span className="mr-1 inline-block h-[3px] w-3 align-middle" style={{ background: COLOR_SECCION.estriboComplementario }} />Estribo compl.</span>
        <span><span className="mr-1 inline-block h-[3px] w-3 align-middle" style={{ background: COLOR_SECCION.grapa }} />Grapa</span>
        <span><span className="mr-1 inline-block h-2 w-3 border border-dashed" style={{ borderColor: COLOR_SECCION.borde }} />Borde</span>
      </div>}

      {/* SUBSEC: una subsección por alma, con el ancho de ala efectivo de cada paño que le llega (norma o editado) */}
      {modo === "subsec" && (() => {
        if (!sub) return <Flotante ancho={236} className="text-[9.5px]"><div className="font-semibold text-[var(--sb-brand)]">SUBSECCIONES</div>Un solo paño: no hay alas.</Flotante>;
        const alas = alasEfectivas(sec, sub.alma, hw, sub.criterio);
        const guardar = (nueva: SubseccionDiseno) => ms.setSubsecciones(subs.map((q) => (q.id === nueva.id ? nueva : q)));
        const tramo = (id: string, c: Partial<TramoSubseccion>) => guardar({ ...sub, tramos: { ...sub.tramos, [id]: { ...(sub.tramos[id] ?? { incluido: true, ala: null }), ...c } } });
        const segunNorma = (criterio: CriterioAla) => guardar(subseccionNorma(sec, hw, sub.alma, criterio, sub.id, sub.cargas));
        const boton = (activo: boolean) => `h-[18px] flex-1 rounded-[2px] px-1 font-semibold ${activo ? "bg-[var(--sb-brand)] text-white" : "border border-[var(--sb-border)] text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`;
        const mAlma = (q: SubseccionDiseno) => { const p = sec.paneles.find((x) => x.id === q.alma); return p ? fmt2(Math.hypot(p.x2 - p.x1, p.y2 - p.y1) / 100) : "-"; };
        return (
          <Flotante ancho={236} className="text-[9.5px]">
            <div className="mb-1 font-semibold text-[var(--sb-brand)]">SUBSECCIONES</div>
            <div className="mb-1 flex gap-1">
              {subs.map((q) => (
                <button key={q.id} type="button" title={`Alma de ${mAlma(q)} m`} className={boton(q.id === sub.id)}
                        onClick={() => { if (!subseccionesDe(subsGuardadas).length) ms.setSubsecciones(subs); ms.setSubActiva(q.id); }}>{q.id} · {mAlma(q)} m</button>
              ))}
            </div>
            <div className="mb-1 flex items-center gap-1">
              <span className="w-[62px] text-[var(--sb-text-dim)]">Ala efectiva</span>
              {(Object.keys(CRITERIOS_ALA) as CriterioAla[]).map((c) => (
                <button key={c} type="button" disabled={!editable} title={CRITERIOS_ALA[c].ref} className={boton(sub.criterio === c)} onClick={() => segunNorma(c)}>{CRITERIOS_ALA[c].nombre}</button>
              ))}
            </div>
            <table className="mb-1 w-full">
              <thead><tr className="text-[var(--sb-text-dim)]"><th className="text-left font-normal">Paño</th><th className="font-normal">Entra</th><th className="text-right font-normal">Ala (cm)</th><th className="text-right font-normal">Norma</th></tr></thead>
              <tbody>{alas.map((a) => {
                const t = sub.tramos[a.panel] ?? { incluido: a.conectado, ala: a.alaNorma };
                return (
                  <tr key={a.panel} title={a.motivo}>
                    <td className="pr-1">{a.esAlma ? "Alma" : `${fmt2(a.L / 100)} m`}</td>
                    <td className="text-center"><input type="checkbox" className="sb-check" disabled={!editable || a.esAlma} checked={a.esAlma || t.incluido} onChange={(e) => tramo(a.panel, { incluido: e.target.checked })} /></td>
                    <td className="text-right">{a.alaNorma === null ? <span className="text-[var(--sb-text-dim)]">completo</span>
                      : <EntradaNum step={5} className="sb-input h-[17px] w-[52px] px-1 text-right tabular-nums" disabled={!editable || !t.incluido} valor={t.ala ?? a.alaNorma} min={0}
                                    alCambiar={(v) => tramo(a.panel, { ala: v })} />}</td>
                    <td className="text-right tabular-nums text-[var(--sb-text-dim)]">{a.alaNorma === null ? "—" : fmt2(a.alaNorma)}</td>
                  </tr>
                );
              })}</tbody>
            </table>
            <div className="text-[8.5px] text-[var(--sb-text-dim)]">
              Ala desde la cara del alma = mín(½ distancia libre al alma vecina, {CRITERIOS_ALA[sub.criterio].k.toFixed(2)}·hm), hm = {fmt2(hw / 100)} m ({CRITERIOS_ALA[sub.criterio].ref}).
            </div>
          </Flotante>
        );
      })()}

      {/* DESPIECE: cómo pasa el acero horizontal del alma; solo se avisa si un anclaje no desarrolla fy */}
      {modo === "despiece" && (() => {
        const actual = sec.paneles.every((p) => armadoHorizontal(p) === "exterior") ? "exterior"
          : sec.paneles.every((p) => armadoHorizontal(p) === "interior") ? "interior" : null;
        return (
          <div className="absolute bottom-8 left-2 z-10 max-w-[calc(100%-16px)] rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-1 text-[9.5px] shadow-md">
            <div className="flex flex-wrap items-center gap-1">
              <span className="font-semibold text-[var(--sb-text-dim)]">Acero horizontal:</span>
              {OPCIONES_ARMADO_H.map((o) => (
                <button key={o.id} type="button" title={o.desc} disabled={!editable} onClick={() => ms.setArmadoHorizontal(o.id)}
                        className={`rounded-[2px] px-1 py-0.5 font-semibold ${actual === o.id ? "bg-[var(--sb-brand)] text-white" : "border border-[var(--sb-border)] text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>
                  {o.et}
                </button>
              ))}
              {!actual && <span className="text-[var(--sb-text-dim)]">(distinto por paño)</span>}
            </div>
            {fallasH.slice(0, 3).map((a) => <div key={a.zona} className="text-[var(--sb-fail)]">✕ {textoAnclaje(a)}</div>)}
          </div>
        );
      })()}

      {/* Zoom (la rueda del mouse también; arrastrar mueve la sección y doble clic la ajusta, como en columnas) */}
      <div className="absolute right-2 top-1 z-10 flex items-center gap-1">
        {/* Zoom: rueda del mouse; arrastrar mueve la sección y doble clic la ajusta (como en columnas) */}
        <div className="ml-1 flex items-center rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] shadow-sm">
          <button type="button" title="Alejar (rueda del mouse)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => acercar(1 / 1.25)}><ZoomOut size={11} /></button>
          <button type="button" title="Acercar (rueda del mouse)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => acercar(1.25)}><ZoomIn size={11} /></button>
          <button type="button" title="Ajustar al panel (doble clic en la sección)" className="flex h-[18px] w-[20px] items-center justify-center hover:bg-[var(--sb-hover-ui)]" onClick={() => setVista({ z: 1, ox: 0, oy: 0 })}><Maximize size={10} /></button>
        </div>
      </div>

      {/* Popover de Ejes de Análisis (ETABS) */}
      {popEjes && (
        <div className="absolute right-2 top-7 z-20 w-[185px] rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] p-2 text-[10px] shadow-lg">
          <div className="mb-1 flex items-center justify-between font-semibold text-[var(--sb-brand)]">
            <span>Ejes de análisis (ETABS)</span>
            <button type="button" onClick={() => setPopEjes(false)}>✕</button>
          </div>
          <div className="mb-1.5 text-[9px] text-[var(--sb-text-dim)]">Ángulo del eje local 2 respecto de X global:</div>
          <div className="mb-1.5 grid grid-cols-4 gap-1">
            {[0, 90, 180, 270].map((ang) => (
              <button key={ang} type="button" disabled={!editable || ms.ocupado}
                      className={`sb-btn h-[19px] tabular-nums ${Math.round(sec.angulo) % 360 === ang ? "sb-btn-primary" : ""}`}
                      onClick={() => { setPopEjes(false); void ms.rotarEjesAnalisis(ang); }}>
                {ang}°
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Ayuda del dibujo de paños, con el espesor del paño nuevo */}
      {dibujando && (
        <Flotante ancho={250} className="text-[10.5px]">
          <div className="mb-1 font-semibold">{ms.herramienta === "linea" ? "Paño con línea" : "Paño con rectángulo"}</div>
          <div className="text-[var(--sb-text-dim)]">{ms.herramienta === "linea"
            ? (inicioDib ? "Clic en el fin del paño" : "Clic en el inicio del eje del paño")
            : (inicioDib ? "Clic en la esquina opuesta" : "Clic en una esquina")}</div>
          {ms.herramienta === "linea" && (
            <label className="mt-1.5 flex items-center gap-1.5"><span className="w-[70px]">Espesor (cm)</span>
              <EntradaNum step={5} className="sb-input h-[18px] w-[50px] px-1 tabular-nums" valor={ms.espesorNuevo} min={5} alCambiar={(v) => ms.setEspesorNuevo(v)} />
            </label>
          )}
          <div className="mt-1.5 text-[9.5px] leading-tight text-[var(--sb-text-dim)]">Imán a extremos y caras · Shift: ángulo libre · Esc: terminar</div>
        </Flotante>
      )}

      {/* Ayuda de la herramienta de estribo / grapa */}
      {(ms.herramienta === "estribo" || ms.herramienta === "grapa") && (
        <Flotante ancho={230} className="text-[10.5px]">
          <div className="mb-1 font-semibold">{ms.herramienta === "estribo" ? "Estribo" : "Grapa"}</div>
          <div className="text-[var(--sb-text-dim)]">{primera ? "Elija la segunda barra" : ms.herramienta === "estribo" ? "Elija dos barras en esquinas opuestas" : "Elija dos barras enfrentadas"} · Esc cancela</div>
        </Flotante>
      )}

      {/* Pieza transversal elegida: eliminarla (Supr) */}
      {piezaSel && (() => {
        const z = zonaDePieza(piezaSel);
        const principal = /-E\d+$/.test(piezaSel);
        const hechaAMano = Boolean(z?.extras?.some((e) => e.nombre === piezaSel));
        return (
          <div className="absolute right-2 top-7 z-20 flex items-center gap-1.5 rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-[2px] text-[10.5px] shadow-sm">
            <span className="tabular-nums">{piezaSel} · {principal ? "estribo de la zona" : /-G\d+$/.test(piezaSel) && !hechaAMano ? "grapa" : hechaAMano ? "dibujada a mano" : "pieza"}</span>
            <button type="button" className="sb-btn h-[18px] px-1.5 text-[var(--sb-fail)]" disabled={!editable || principal}
                    title={principal ? "El estribo principal se ajusta con «Estribos cerr.» en la zona" : "Eliminar (Supr)"} onClick={quitarPiezaSel}>Eliminar</button>
            <button type="button" aria-label="Cerrar" className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]" onClick={() => setPiezaSel(null)}>✕</button>
          </div>
        );
      })()}

      {/* Barra de edición cuando hay barras puntuales seleccionadas */}
      {selBarras.length > 0 && (
        <div className="absolute right-2 top-7 z-20 flex items-center gap-1.5 rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-[2px] text-[10.5px] shadow-sm">
          <span className="tabular-nums">{selBarras.length} barra{selBarras.length > 1 ? "s" : ""} · As {fmt2(selBarras.reduce((a, b) => a + (AREA_BARRA[b.d] ?? 0), 0))} cm²</span>
          <select className="sb-input h-[18px] text-[10.5px]" disabled={!editable} value={selBarras.every((b) => b.d === selBarras[0].d) ? selBarras[0].d : ""}
                  onChange={(e) => ms.cambiarDiametro(ms.barraSel, e.target.value)}>
            <option value="" disabled>Ø</option>
            {DIAMETROS_MURO.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <button type="button" className="sb-btn h-[18px] px-1.5" disabled={!editable} onClick={() => ms.quitarBarras(ms.barraSel)}>Quitar</button>
        </div>
      )}

      {/* Popovers contextuales según el modo y elemento seleccionado */}
      {modo === "conf" && zonaActiva && ms.zonaSel && <PopoverZona key={zonaActiva.id} z={zonaActiva} sec={sec} editable={editable} />}
      {(modo === "conf" || (modo === "corte" && !r)) && panelActivo && <PopoverMalla key={panelActivo.id} p={panelActivo} sec={sec} r={r} editable={editable} />}
      {modo === "armado" && ms.verificarZona && zonaActiva && <TarjetaVerificarBorde key={zonaActiva.id} z={zonaActiva} sec={sec} r={r} pendiente={!!ms.muroActivo && !!ms.pendiente[ms.muroActivo]}
                                                                   derecha={X(zonaActiva.poligono.reduce((a, q) => a + q[0], 0) / Math.max(1, zonaActiva.poligono.length)) < w / 2} />}

      {/* Modo BARRAS: cantidad y área de acero por rol */}
      {modo === "barras" && (() => {
        const filas = (["borde", "malla", "libre"] as RolBarra[]).map((rol) => {
          const bs = sec.barras.filter((b) => rolBarra(b.zona) === rol);
          const porD = new Map<string, number>();
          bs.forEach((b) => porD.set(b.d, (porD.get(b.d) ?? 0) + 1));
          return { rol, n: bs.length, As: bs.reduce((a, b) => a + (AREA_BARRA[b.d] ?? 0), 0), texto: [...porD.entries()].map(([d, n]) => `${n}Ø${d}`).join(" + ") };
        }).filter((f) => f.n > 0);
        const total = filas.reduce((a, f) => a + f.As, 0);
        return (
          <Flotante ancho={236} className="text-[9.5px]">
            <div className="mb-1 font-semibold text-[var(--sb-brand)]">BARRAS · ACERO LONGITUDINAL POR ROL</div>
            {filas.map((f) => (
              <div key={f.rol} className="mb-1 border-b border-[var(--sb-border)]/40 pb-0.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1 font-semibold"><span className="inline-block h-2 w-2 rounded-full" style={{ background: ROLES_BARRA[f.rol].color }} />{ROLES_BARRA[f.rol].nombre}</span>
                  <span className="tabular-nums">{f.n} barras</span>
                </div>
                <div className="flex justify-between tabular-nums text-[var(--sb-text-dim)]"><span>{f.texto}</span><span>As = {fmt2(f.As)} cm² ({total > 0 ? ((f.As / total) * 100).toFixed(0) : 0} %)</span></div>
              </div>
            ))}
            <div className="flex justify-between tabular-nums font-semibold"><span>Total</span><span>{sec.barras.length} barras · As = {fmt2(total)} cm²</span></div>
          </Flotante>
        );
      })()}

      {/* Modo CORTE: subsección de diseño por dirección y su ΣϕVn */}
      {modo === "corte" && r && (
        <Flotante ancho={236} className="sb-scroll max-h-[calc(100%-24px)] overflow-auto text-[9.5px]">
          <div className="mb-1 font-semibold text-[var(--sb-brand)]">CORTE · SUBSECCIÓN DE DISEÑO</div>
          <div className="mb-1.5 flex gap-[2px]">
            {([["todas", "Todas"], ["2", "Eje 2 · V2"], ["3", "Eje 3 · V3"]] as [SubseccionMuro, string][]).map(([v, et]) => (
              <button key={v} type="button" onClick={() => ms.setSubseccion(v)}
                      className={`h-[18px] flex-1 rounded-[2px] px-1 text-[9.5px] font-semibold ${ms.subseccion === v ? "bg-[var(--sb-brand)] text-white" : "border border-[var(--sb-border)] text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>{et}</button>
            ))}
          </div>
          {(["2", "3"] as const).filter((ej) => ms.subseccion === "todas" || ms.subseccion === ej).map((ej) => {
            const c = r.corte[ej];
            if (!c) return <div key={ej} className="mb-1 text-[var(--sb-text-dim)]">Eje {ej}: ningún paño resiste en esta dirección.</div>;
            const col = ej === "2" ? COLOR_EJE2 : COLOR_EJE3;
            const peor = c.filas.reduce((a, q) => (q.dc > a.dc ? q : a), c.filas[0]);
            return (
              <div key={ej} className="mb-1.5 border-b border-[var(--sb-border)]/40 pb-1 tabular-nums">
                <div className="flex items-center justify-between">
                  <span style={{ color: col, fontWeight: 600 }}>Eje {ej} · {c.paneles.length > 1 ? "paños" : "paño"} {c.paneles.map((q) => numeroPano(sec, q.panel)).join(", ")}</span>
                  <span className={c.cumple ? "text-[var(--sb-ok)]" : "text-[var(--sb-fail)]"}>D/C {fmt2(c.dc)}</span>
                </div>
                <div className="mt-0.5 grid grid-cols-2 gap-x-2 text-[var(--sb-text-dim)]">
                  <span>lm = {fmt2(c.lm / 100)} m</span><span>Vc = {fmt2(c.Vc)} tonf</span>
                  <span>Vs = {fmt2(c.Vs)} tonf</span><span>Vn máx = {fmt2(c.Vn_max)} tonf</span>
                </div>
                <div>ΣϕVn = <b>{fmt2(c.phiVn)} tonf</b>{peor ? <span className="text-[var(--sb-text-dim)]"> · Vu = {fmt2(peor.Vu)} tonf ({nombreCombo(peor.combo)})</span> : null}</div>
              </div>
            );
          })}
          {panelActivo && <PopoverMalla p={panelActivo} sec={sec} r={r} editable={editable} enLinea />}
        </Flotante>
      )}

      {/* Modo FRANJA: selector superior y tabla inferior de profundidades del eje neutro c y Lconf */}
      {modo === "franja" && r && (
        <>
          <div className="absolute left-2 top-11 z-10 flex flex-wrap items-center gap-1 rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-1 text-[9.5px] shadow-md">
            <span className="font-semibold text-[var(--sb-text-dim)]">Ángulo:</span>
            {(["todos", "M3", "M2", "0", "180", "90", "270", "biaxial"] as FiltroFranjaMuro[]).map((f) => (
              <button key={f} type="button" onClick={() => ms.setFiltroFranja(f)}
                      className={`rounded-[2px] px-1 py-0.5 tabular-nums ${ms.filtroFranja === f ? "bg-[var(--sb-brand)] text-white" : "hover:bg-[var(--sb-hover-ui)]"}`}>
                {f === "todos" ? "Todos" : f === "biaxial" ? "Biaxial" : ["0", "90", "180", "270"].includes(f) ? `${f}°` : f}
              </button>
            ))}
            <span className="mx-0.5 text-[var(--sb-border)]">|</span>
            <button type="button" onClick={() => ms.setTipoFranja(ms.tipoFranja === "c" ? "lconf" : "c")} className="sb-btn h-[17px] px-1.5 tabular-nums">
              Ver: {ms.tipoFranja === "c" ? "c (eje neutro)" : "Lconf"}
            </button>
          </div>
          <div data-sin-zoom className="sb-scroll absolute bottom-7 left-1 right-1 z-10 max-h-[82px] overflow-auto rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] p-1 text-[9px] shadow-md">
            <table className="w-full">
              <thead>
                <tr className="border-b border-[var(--sb-border)] text-[var(--sb-text-dim)]">
                  <th className="px-1 text-left">Áng.</th><th className="px-1 text-right">Lw</th><th className="px-1 text-left">Gobierna (combo)</th>
                  <th className="px-1 text-right">c máx</th><th className="px-1 text-right">c lím</th><th className="px-1 text-center">Conf.</th>
                  <th className="px-1 text-right">Lb act</th><th className="px-1 text-right">c/2</th><th className="px-1 text-right">c-0.1Lw</th><th className="px-1 text-right">Lconf</th>
                </tr>
              </thead>
              <tbody>
                {r.bordes.planos.map((pl) => (
                  <tr key={pl.theta} className="tabular-nums hover:bg-[var(--sb-hover-ui)]" style={{ cursor: "pointer" }}
                      onClick={() => ms.setFiltroFranja(String(pl.theta) as FiltroFranjaMuro)}>
                    <td className="px-1 font-semibold" style={{ color: COLOR_ANG[pl.theta] ?? COLOR_C }}>{pl.theta}° ({pl.lado})</td>
                    {/* Medidas en cm como en Verificaciones: 30, 17.5 */}
                    <td className="px-1 text-right">{cm1(pl.lm)}</td>
                    <td className="px-1 font-sans" title={pl.critico.sin_momento ? "Ninguna combinación sísmica flexiona hacia este lado: c se calcula con la de mayor Pu" : undefined}>
                      {nombreCombo(pl.critico.combo)}{pl.critico.sin_momento && <span className="text-[var(--sb-text-dim)]"> · sin momento</span>}
                    </td>
                    <td className="px-1 text-right font-semibold">{cm1(pl.critico.c)}</td>
                    <td className="px-1 text-right">{cm1(pl.c_lim)}</td>
                    <td className="px-1 text-center"><span className={pl.requiere ? "text-[var(--sb-label-orange)]" : "text-[var(--sb-ok)]"}>{pl.requiere ? "Sí" : "No"}</span></td>
                    <td className="px-1 text-right">{cm1(pl.lb_actual ?? 0)}</td>
                    <td className="px-1 text-right">{cm1(pl.c_medio ?? pl.critico.c / 2)}</td>
                    <td className="px-1 text-right">{cm1(pl.c_menos_01lw ?? Math.max(0, pl.critico.c - 0.1 * pl.lm))}</td>
                    <td className="px-1 text-right font-semibold">{pl.requiere ? cm1(pl.l_conf) : "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Botonera inferior: un botón por grupo de vistas y, en el grupo activo, sus variantes */}
      <div className="absolute bottom-1 right-1.5 z-10 flex items-center gap-[2px] rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] p-[2px] text-[9px] shadow-sm">
        {GRUPOS_VISTA.map((g) => {
          const activo = g.modos.some((m) => m.id === modo);
          return (
            <div key={g.id} className="flex items-center gap-[2px]">
              {activo && g.modos.length > 1 && (
                <div className="mr-[2px] flex items-center gap-[1px] rounded-[3px] bg-[var(--sb-panel)] p-[1px]">
                  {g.modos.map((m) => (
                    <button key={m.id} type="button" title={m.desc} onClick={() => ms.setModoLienzo(m.id)}
                            className={`whitespace-nowrap rounded-[2px] px-1.5 py-[1px] font-semibold ${modo === m.id ? "bg-[var(--sb-bg)] text-[var(--sb-brand)] shadow-sm" : "text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]"}`}>
                      {m.et}
                    </button>
                  ))}
                </div>
              )}
              <button type="button" title={g.desc} onClick={() => { if (!activo) ms.setModoLienzo(g.modos[0].id); }}
                      className={`whitespace-nowrap rounded-[2px] px-1.5 py-[2px] font-semibold tracking-tight transition-colors ${activo ? "bg-[var(--sb-brand)] text-white" : "text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)] hover:text-[var(--sb-text)]"}`}>
                {g.et}
              </button>
            </div>
          );
        })}
      </div>
    </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Diagramas de interacción: los mismos componentes de las columnas (solo la curva de diseño reducida)
// ---------------------------------------------------------------------------
function DiagramaPMMuro({ r, eje }: { r: ResultadoMuro; eje: "M3" | "M2" }) {
  const red = r.superficie[eje].reducido;
  const M = useMemo(() => [...red.M_pos, ...[...red.M_neg].reverse()], [red]);
  const P = useMemo(() => [...red.P, ...[...red.P].reverse()], [red]);
  const puntos = useMemo(() => r.flexocompresion.filas.map((f) => ({
    clave: `${f.combo}|${f.ubicacion}`, M: f[eje], P: f.P, dc: f.dc,
    texto: `${nombreCombo(f.combo)} (${textoUbicacion(f.ubicacion)}): Pu = ${fmt2(f.P)} tonf · M3 = ${fmt2(f.M3)} · M2 = ${fmt2(f.M2)} tonf·m · D/C = ${fmt2(f.dc)}`,
  })), [r, eje]);
  return <DiagramaPMDiseno M={M} P={P} puntos={puntos} etM={`${eje} (tonf·m)`}
                           titulo={`P-${eje}`} subtitulo={SUBTITULO_PM[eje].toUpperCase()} />;
}

/** Pares de demanda y capacidad por combinación (método radial, como ETABS): la capacidad está sobre el mismo rayo de la
 *  demanda, a 1/(D/C) de ella. Mismo formato de la tabla de columnas. */
function TablaParesMuro({ r }: { r: ResultadoMuro }) {
  const todos = r.flexocompresion.filas;
  const [sinCombos, setSinCombos] = useState<string[]>([]);
  const [sinExtremos, setSinExtremos] = useState<string[]>([]);
  const combos = [...new Set(todos.map((f) => f.combo))];
  const extremos = [...new Set(todos.map((f) => f.ubicacion))];
  const nombreExtremo = (u: string) => textoUbicacion(u);
  const filas = todos.filter((f) => !sinCombos.includes(f.combo) && !sinExtremos.includes(f.ubicacion));
  const cap = (c: number | null | undefined) => (c === null || c === undefined ? "—" : fmt2(c));
  const gob = Math.max(...todos.map((f) => f.dc), 0);
  return (
    <div className="flex h-full flex-col">
      <div className="sb-scroll min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-[10.5px]">
          <thead className="sticky top-0 bg-[var(--sb-bg)]">
            <tr><Th izq>Combinación</Th><Th izq>Extremo</Th><Th>Pu</Th><Th>Mu3</Th><Th>Mu2</Th><Th>ϕPn</Th><Th>ϕMn3</Th><Th>ϕMn2</Th><Th>D/C</Th><Th izq>Estado</Th></tr>
            <tr className="border-b border-[var(--sb-border)]">
              <th className="px-1 py-[2px] font-normal">
                <FiltroCasillas titulo="Filtrar por combinación" todas="Todas" opciones={combos.map((c) => ({ valor: c, texto: nombreCombo(c) }))} fuera={sinCombos} onCambio={setSinCombos} />
              </th>
              <th className="px-1 py-[2px] font-normal">
                <FiltroCasillas titulo="Filtrar por extremo" todas="Todos" opciones={extremos.map((u) => ({ valor: u, texto: nombreExtremo(u) }))} fuera={sinExtremos} onCambio={setSinExtremos} />
              </th>
              <th colSpan={8} className="px-1.5 text-right font-normal text-[var(--sb-text-dim)]">{filas.length} de {todos.length}</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={`${f.ubicacion}-${f.combo}`} className={Math.abs(f.dc - gob) < 1e-4 ? "bg-[var(--sb-hover-ui)]" : ""}>
                <Td izq>{nombreCombo(f.combo)}</Td><Td izq>{nombreExtremo(f.ubicacion)}</Td>
                <Td>{fmt2(f.P)}</Td><Td>{fmt2(f.M3)}</Td><Td>{fmt2(f.M2)}</Td>
                <Td>{cap(f.phiPn)}</Td><Td>{cap(f.phiM3)}</Td><Td>{cap(f.phiM2)}</Td>
                <Td mal={f.dc > 1} fuerte>{f.dc.toFixed(3)}</Td><Td izq mal={f.dc > 1}>{f.dc <= 1 ? "Cumple" : "No cumple"}</Td>
              </tr>
            ))}
            {!todos.length && <tr><Td izq>Sin pares: cargue las fuerzas de la placa.</Td></tr>}
            {todos.length > 0 && !filas.length && <tr><td colSpan={10} className="px-1.5 py-1 text-[var(--sb-text-dim)]">Ningún par con este filtro.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** P-M3-M2: la misma vista de las columnas (superficie 3D a la izquierda y contorno de una combinación a la derecha).
 *  Cada curva (ángulo) se remuestrea a los mismos niveles de P, para que la malla una puntos de igual carga axial, y se
 *  cierra repitiendo la primera. */
function InteraccionMuro({ r }: { r: ResultadoMuro }) {
  const d = useMemo(() => {
    const curvas = r.superficie.curvas;
    const pMax = Math.min(...curvas.map((c) => Math.max(...c.Pu))), pMin = Math.max(...curvas.map((c) => Math.min(...c.Pu)));
    const N = 36;
    const niveles = Array.from({ length: N + 1 }, (_, i) => pMax - ((pMax - pMin) * i) / N);
    const filas = curvas.length ? [...curvas, curvas[0]].map((c) => niveles.map((P) => contornoEn(c, P) ?? [0, 0])) : [];
    const contornos: ContornoCombinacion[] = r.flexocompresion.filas.map((f) => ({
      etiqueta: `${nombreCombo(f.combo)} (${textoUbicacion(f.ubicacion)})`, P: f.P, Mx: f.M3, My: f.M2, dc: f.dc, puntos: contornoA(curvas, f.P),
    }));
    const gob = contornos.reduce<ContornoCombinacion | undefined>((a, b) => (!a || b.dc > a.dc ? b : a), undefined);
    return {
      superficie: { Mx: filas.map((f) => f.map((q) => q[0])), My: filas.map((f) => f.map((q) => q[1])), P: filas.map(() => niveles) },
      puntos: r.flexocompresion.filas.map((f) => ({ Mx: f.M3, My: f.M2, P: f.P, dc: f.dc })), contornos, gob: gob?.etiqueta ?? "",
    };
  }, [r]);
  return <InteraccionBiaxial superficie={d.superficie} puntos={d.puntos} contornos={d.contornos} gobernante={d.gob}
                             etX="M3 (tonf·m)" etY="M2 (tonf·m)" nombreX="M3" nombreY="M2" />;
}

/** (ϕM3, ϕM2) de una curva de diseño a la carga P, interpolando entre sus puntos (null si P queda fuera). */
function contornoEn(cv: CurvaPM, P: number): number[] | null {
  const Ps = cv.Pu;
  if (P > Math.max(...Ps) + 1e-9 || P < Math.min(...Ps) - 1e-9) return null;
  const i = Ps.findIndex((v) => v <= P);
  if (i <= 0) return [cv.Mu3[0], cv.Mu2[0]];
  const t = Ps[i - 1] !== Ps[i] ? (Ps[i - 1] - P) / (Ps[i - 1] - Ps[i]) : 0;
  return [cv.Mu3[i - 1] + t * (cv.Mu3[i] - cv.Mu3[i - 1]), cv.Mu2[i - 1] + t * (cv.Mu2[i] - cv.Mu2[i - 1])];
}

/** Contorno ϕM3 - ϕM2 de diseño a la Pu de una combinación, interpolado en las curvas de la superficie. */
function contornoA(curvas: CurvaPM[], P: number): number[][] {
  return curvas.map((cv) => contornoEn(cv, P)).filter((q): q is number[] => q !== null);
}

const indiceMayor = (v: number[]) => v.reduce((m, x, i) => (x > v[m] ? i : m), 0);

// ---------------------------------------------------------------------------
// Elementos de borde: los cuatro casos de compresión
// ---------------------------------------------------------------------------
const ORDEN_CASOS = [180, 0, 90, 270];

function PanelBordes({ r }: { r: ResultadoMuro }) {
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const planos = [...r.bordes.planos].sort((a, b) => ORDEN_CASOS.indexOf(a.theta) - ORDEN_CASOS.indexOf(b.theta));
  const cols = w >= 640 ? 2 : 1;
  // Una placa larga y delgada en un caso ±2 no llena un panel alto: el caso toma el alto de su dibujo (sección a lo ancho,
  // cotas y deformaciones), sin franjas vacías arriba y abajo; los casos ±3 siguen llenando el panel
  const L = limitesSeccion(r.seccion), prop = (L.ymax - L.ymin) / ((L.xmax - L.xmin) || 1);
  const ideal = Math.max(...planos.map((pl) => (pl.theta === 0 || pl.theta === 180 ? (w / cols - 48) * prop + 300 : Infinity)), 0);
  const alto = Math.min(Math.max(330, (h - 26) / Math.max(1, Math.ceil(planos.length / cols))), Math.max(300, ideal));
  return (
    <div ref={ref} className="sb-scroll h-full overflow-auto">
      <div className="sticky top-0 z-[1] border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[3px] text-[10px]">
        δu/hm = {r.bordes.delta_hm.toFixed(4)}{(r.bordes.factor ?? 1) !== 1 ? ` · c lím con ${r.bordes.factor}·δu/hm` : ""}
      </div>
      {!planos.length && <div className="p-3 text-[11px] text-[var(--sb-text-dim)]">Sin combinaciones sísmicas: no se evalúan bordes.</div>}
      <div className="grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {planos.map((pl) => (
          <div key={pl.theta} className="border-b border-r border-[var(--sb-border)]" style={{ height: alto }}>
            <div className="flex h-full flex-col">
              <div className="min-h-0 flex-1"><Lienzo>{(cw, ch) => <CasoBorde r={r} pl={pl} w={cw} h={ch} subtitulo={false} />}</Lienzo></div>
              <div className="shrink-0 px-2 pb-1 text-[10px] text-[var(--sb-text-dim)]" title={NOMBRE_CASO_BORDE[pl.theta]}>
                c = {cm1(pl.critico.c)} cm · c lím = {cm1(pl.c_lim)} cm · {pl.requiere
                  ? <span className={pl.lb_cumple === false ? "font-semibold text-[var(--sb-fail)]" : "text-[var(--sb-text)]"}>requiere borde: Lc = {cm1(pl.l_conf)} cm{pl.lb_cumple === false ? ` > ${cm1(pl.lb_actual ?? 0)} cm modelados` : ""}</span>
                  : "no requiere borde"}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cortante por capacidad
// ---------------------------------------------------------------------------
function PanelCortante({ r }: { r: ResultadoMuro }) {
  const ejes = Object.keys(r.corte);
  const [sel, setSel] = useState<Record<string, number>>({});
  useEffect(() => setSel({}), [r]);
  if (!ejes.length) return <div className="flex h-full items-center justify-center text-[11px] text-[var(--sb-text-dim)]">Sin paños resistentes a corte.</div>;
  const fila = (eje: string) => {
    const c = r.corte[eje];
    return sel[eje] ?? c.gobernante ?? indiceMayor(c.filas.map((f) => f.dc));
  };
  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1">
        {ejes.map((eje, i) => {
          const c = r.corte[eje], j = fila(eje), f = c.filas[j];
          return (
            <div key={eje} className={`flex min-w-0 flex-1 flex-col ${i ? "border-l border-[var(--sb-border)]" : ""}`}>
              <div className="flex shrink-0 items-center gap-1 border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[2px] text-[10px]">
                <span className="font-semibold">V{eje}</span>
                <select className="sb-input h-[17px] min-w-0 flex-1 text-[10px]" value={j} onChange={(e) => setSel({ ...sel, [eje]: Number(e.target.value) })}>
                  {c.filas.map((q, k) => <option key={k} value={k}>{nombreCombo(q.combo)} ({textoUbicacion(q.ubicacion)}) · Vu {fmt2(q.Vu)} · D/C {fmt2(q.dc)}</option>)}
                </select>
                {/* ϕVn de la combinación (con tracción axial, Vc reducido por 11.10.6): el del D/C que se lee al lado */}
                {f && <span className={`shrink-0 font-semibold ${f.dc > 1 ? "text-[var(--sb-fail)]" : "text-[var(--sb-ok)]"}`}>Vu = {fmt2(f.Vu)} tonf · ϕVn = {fmt2(f.phiVn ?? c.phiVn)} tonf · D/C {fmt2(f.dc)}</span>}
              </div>
              <div className="min-h-0 flex-1">{f && <Lienzo>{(w, h) => <GraficoInterseccionCorte r={r} eje={eje} f={f} w={w} h={h} />}</Lienzo>}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Momento-curvatura
// ---------------------------------------------------------------------------
/** Curva M-φ; con `phiMax` el eje horizontal llega hasta ese valor (la curva se corta allí). */
function CurvaMomento({ c, phiMax }: { c: CurvaMC; phiMax: number | null }) {
  const [ref, { w, h }] = useTamano<HTMLDivElement>();
  const todos = c.puntos.filter((p): p is NonNullable<typeof p> => !!p);
  const tope = phiMax && phiMax > 0 ? phiMax : Math.max(...todos.map((p) => p.phi), 1e-6);
  // Puntos hasta el tope, con el último interpolado justo en el borde
  const pts = todos.filter((p) => p.phi <= tope + 1e-12);
  const sig = todos.find((p) => p.phi > tope);
  const ultimo = pts[pts.length - 1];
  const borde = sig && ultimo ? { phi: tope, M: ultimo.M + ((sig.M - ultimo.M) * (tope - ultimo.phi)) / ((sig.phi - ultimo.phi) || 1) } : null;
  const traza = borde ? [...pts, borde] : pts;
  const ys = traza.map((p) => p.M);
  // Eje vertical con aire y en marca redonda, como los P-M (rangoLibre); el horizontal llega al tope de la curva
  // (los momentos casi nulos del arranque no abren un tramo negativo)
  const mMax = Math.max(...ys, 1e-6);
  const rango = rangoLibre([...ys.map((v) => (Math.abs(v) < 0.02 * mMax ? 0 : v)), mMax]);
  // rangoLibre baja media marca bajo cero aunque no haya negativos: el eje arranca en 0 si la curva no baja de él
  const ejeX = [0, tope], ejeY = [Math.min(...ys) >= -0.02 * mMax ? 0 : rango[0], rango[1]];
  const e = escalas(w, h, ejeX, ejeY, { l: 46, r: 14, t: 34, b: 34 });
  const camMC = traza.map((p, i) => `${i ? "L" : "M"}${e.X(p.phi)},${e.Y(p.M)}`).join(" ");
  const visible = (p: PuntoMC | null | undefined): p is PuntoMC => !!p && p.phi <= tope + 1e-12;
  // Marcas con la misma forma que su muestra en la leyenda (antes todas eran puntos en la leyenda)
  const marca = (p: PuntoMC | null | undefined, color: string, forma: "o" | "d" | "s", texto: string) => visible(p) && (
    <g><Marca x={e.X(p.phi)} y={e.Y(p.M)} r={forma === "d" ? 4 : 3.4} forma={forma} color={color} borde="var(--sb-bg)" /><title>{texto}</title></g>
  );
  // Leyenda abajo, en el primer hueco libre (esquina derecha, centro o barrido de izquierda a derecha): su caja no toca la
  // curva, ni las guías punteadas de φy y εc, ni sus rótulos (la caja es opaca y taparía lo que cruce)
  const anchoLey = 15 + anchoTexto("φy: fluencia", FS - 2) + 4, yLey = e.Y(ejeY[0]) - 38;
  const cajaLey = (x: number) => ({ x0: x - 4, x1: x + anchoLey, y0: yLey - 6, y1: yLey + 29 });
  const obstaculos: { x0: number; x1: number; y0: number; y1: number }[] = [];
  for (let i = 1; i < traza.length; i++) {
    // La curva en tramos cortos (cada ~3 px), para no saltar sobre la caja entre dos puntos lejanos
    const a = traza[i - 1], b = traza[i], n = Math.max(1, Math.ceil(Math.hypot(e.X(b.phi) - e.X(a.phi), e.Y(b.M) - e.Y(a.M)) / 3));
    for (let k = 0; k <= n; k++) {
      const x = e.X(a.phi + ((b.phi - a.phi) * k) / n), y = e.Y(a.M + ((b.M - a.M) * k) / n);
      obstaculos.push({ x0: x - 2, x1: x + 2, y0: y - 2, y1: y + 2 });
    }
  }
  if (visible(c.fluencia)) {
    const x = e.X(c.fluencia.phi), y = e.Y(c.fluencia.M);
    obstaculos.push({ x0: x - 6, x1: x + 6, y0: y, y1: e.Y(ejeY[0]) }, { x0: x + 5, x1: x + 9 + anchoTexto("φy", FS - 1), y0: y - 6, y1: y + 6 });
  }
  if (visible(c.punto_003)) {
    const x = e.X(c.punto_003.phi), y = e.Y(c.punto_003.M);
    obstaculos.push({ x0: x - 6, x1: x + 6, y0: y, y1: e.Y(ejeY[0]) },
      { x0: x + 5, x1: x + 9 + anchoTexto(`εc = 0.003 · c = ${fmt2(c.punto_003.c)} cm`, FS - 1), y0: y + 6, y1: y + 20 });
  }
  const libreLey = (x: number) => {
    const q = cajaLey(x);
    return q.x0 >= e.X(0) + 2 && q.x1 <= e.X(tope) - 2
      && obstaculos.every((o) => o.x1 < q.x0 || o.x0 > q.x1 || o.y1 < q.y0 || o.y0 > q.y1);
  };
  const centroLey = (e.X(0) + e.X(tope)) / 2 - anchoLey / 2;
  const candidatosLey = [e.X(tope) - anchoLey - 6, centroLey];
  for (let x = e.X(0) + 8; x <= e.X(tope) - anchoLey; x += 4) candidatosLey.push(x);
  const xLey = candidatosLey.find(libreLey) ?? centroLey;
  // Guía punteada de un punto hasta el eje de φ
  const guia = (p: PuntoMC | null | undefined, color: string) => visible(p) && (
    <line x1={e.X(p.phi)} x2={e.X(p.phi)} y1={e.Y(ejeY[0])} y2={e.Y(p.M)} stroke={color} strokeDasharray="3 3" strokeWidth={0.8} />
  );
  return (
    <div ref={ref} className="relative h-full w-full">
      {w > 0 && traza.length > 1 && (
        <svg width={w} height={h}>
          <text x={w / 2} y={13} fontSize={FS} textAnchor="middle" fill="var(--sb-text)" fontWeight={600}>
            M-φ · P = {fmt2(c.P)} tonf · θ = {c.theta}°
          </text>
          <Ejes2D e={e} xs={ejeX} ys={ejeY} etX="φ (1/m)" etY="M (tonf·m)" />
          {guia(c.fluencia, COLOR_FLUENCIA)}
          {guia(c.punto_003, COLOR_C)}
          {/* Curva con la tinta de las curvas de capacidad (gris pizarra), no con el color de selección */}
          <path d={camMC} fill="none" stroke="var(--sb-phi)" strokeWidth={1.7} strokeLinejoin="round" />
          {marca(c.maximo, "var(--sb-text)", "s", `M máx = ${fmt2(c.maximo?.M ?? 0)}`)}
          {marca(c.fluencia, COLOR_FLUENCIA, "o", `φy = ${c.fluencia?.phi.toFixed(5)} · M = ${fmt2(c.fluencia?.M ?? 0)}`)}
          {marca(c.punto_003, COLOR_C, "d", `εc = 0.003: c = ${fmt2(c.punto_003?.c ?? 0)} cm · M = ${fmt2(c.punto_003?.M ?? 0)}`)}
          {visible(c.punto_003) && (
            <text x={e.X(c.punto_003.phi) + 7} y={e.Y(c.punto_003.M) + 16} fontSize={FS - 1} fill={COLOR_C} {...HALO}>εc = 0.003 · c = {fmt2(c.punto_003.c)} cm</text>
          )}
          {visible(c.fluencia) && (
            <text x={e.X(c.fluencia.phi) + 7} y={e.Y(c.fluencia.M) + 4} fontSize={FS - 1} fill={COLOR_FLUENCIA} {...HALO}>φy</text>
          )}
          {/* Leyenda abajo, en el hueco libre de curva, guías y rótulos */}
          <Leyenda x={xLey} y={yLey} items={[
            { color: COLOR_FLUENCIA, texto: "φy: fluencia", punto: true }, { color: COLOR_C, texto: "εc = 0.003", punto: true, forma: "d" },
            { color: "var(--sb-text)", texto: "M máx", punto: true, forma: "s" },
          ]} />
        </svg>
      )}
      {traza.length <= 1 && <div className="flex h-full items-center justify-center text-[11px] text-[var(--sb-text-dim)]">{c.fin || "Sin curva."}</div>}
    </div>
  );
}

/** Número con el formato de las tablas de SAP2000: «-4.579E-04» si es chico, hasta cuatro decimales si no. */
const numSap = (v: number | undefined): string => {
  if (v === undefined || v === null || !Number.isFinite(v)) return "-";
  if (v === 0) return "0";
  if (Math.abs(v) >= 0.01) return Number(v.toFixed(4)).toString();
  const [m, e] = v.toExponential(3).split("e");
  return `${m}E${e[0]}${e.slice(1).padStart(2, "0")}`;
};

/** La curva M-φ en tabla, fila por fila como «Details» del Section Designer (signos de SAP: compresión −), con la lectura
 *  de εc = 0.003 intercalada entre las dos filas que la encierran. */
function TablaMC({ c }: { c: CurvaMC }) {
  const filas = c.puntos.filter((p): p is PuntoMC => !!p);
  const p3 = c.punto_003;
  const i3 = p3 ? filas.findIndex((p) => p.phi > p3.phi) : -1;
  const fila = (p: PuntoMC, k: string, lectura = false) => (
    <tr key={k} className={lectura ? "font-semibold" : ""} style={lectura ? { color: COLOR_C } : undefined}>
      <Td>{numSap(-p.ec)}</Td><Td>{numSap(p.na ?? 0)}</Td><Td>{numSap(p.es)}</Td>
      <Td>{numSap(-(p.Cc ?? 0))}</Td><Td>{numSap(-(p.Cs ?? 0))}</Td><Td>{numSap(p.Ts ?? 0)}</Td>
      <Td>{numSap(p.phi)}</Td><Td>{numSap(p.M)}</Td>
    </tr>
  );
  return (
    <div className="sb-scroll h-full overflow-auto p-2 text-[10.5px]">
      <table className="w-full whitespace-nowrap tabular-nums">
        <thead><tr>{["εc", "E.N. (m)", "εs", "Cc (tonf)", "Cs (tonf)", "Ts (tonf)", "φ (1/m)", "M (tonf·m)"].map((t) => <Th key={t}>{t}</Th>)}</tr></thead>
        <tbody>{filas.flatMap((p, i) => [...(p3 && i === i3 ? [fila(p3, "p3", true)] : []), fila(p, String(i))])}</tbody>
      </table>
    </div>
  );
}

function PanelMC({ r }: { r: ResultadoMuro }) {
  const ms = useMuroStore(useShallow((q) => ({ curvaMC: q.curvaMC, ocupado: q.ocupado })));
  const c = r.momento_curvatura;
  const [P, setP] = useState(String(fmt2(c.P)));
  const [th, setTh] = useState(String(c.theta));
  const n = 20;                                          // «No. of Points» de SAP, fijo
  const [tabla, setTabla] = useState(false);
  useEffect(() => { setP(String(fmt2(c.P))); setTh(String(c.theta)); }, [c.P, c.theta]);
  // La curva siempre es la de P y θ que se ven: se recalcula al cambiar cualquiera de los dos (acepta coma decimal)
  const calcular = (p: string, t: string) => {
    const v = Number(p.replace(",", "."));
    if (p.trim() === "" || !Number.isFinite(v)) { setP(String(fmt2(c.P))); return; }
    if (Math.abs(v - c.P) > 0.005 || Number(t) !== c.theta || n !== (c.n ?? 20)) void ms.curvaMC(v, Number(t) || 0, n);
  };
  // Al cambiar de dirección se toma la Pu con que se verifica ese borde, para que c y εs sean los de la pestaña Bordes
  const cambiarAngulo = (t: string) => {
    const pu = r.bordes.planos.find((pl) => pl.theta === Number(t))?.critico.P;
    const p = pu !== undefined ? String(fmt2(pu)) : P;
    setTh(t); setP(p); calcular(p, t);
  };
  const fila = (k: ReactNode, v: ReactNode) => <tr><td className="pr-3 text-[var(--sb-text-dim)]">{k}</td><td className="text-right tabular-nums">{v}</td></tr>;
  const p3 = c.punto_003, py = c.fluencia, pm = c.maximo;
  const ult = c.falla_concreto && c.falla_acero ? (c.falla_concreto.phi < c.falla_acero.phi ? c.falla_concreto : c.falla_acero)
    : (c.falla_concreto ?? c.falla_acero ?? [...c.puntos].reverse().find(Boolean));
  // Rango de la gráfica automático: hasta 1.2·φu, un poco más allá de la primera falla
  const phiMax: number | null = ult ? Number((1.2 * ult.phi).toFixed(4)) : null;
  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1">{tabla ? <TablaMC c={c} /> : <CurvaMomento c={c} phiMax={phiMax} />}</div>
      <div className="sb-scroll w-[230px] shrink-0 overflow-auto border-l border-[var(--sb-border)] p-2 text-[10.5px]">
        <div className="mb-1 font-semibold">Carga y dirección</div>
        <div className="mb-1 flex items-center gap-1"><span className="w-[70px]">P (tonf, +comp)</span>
          <input className="sb-input w-[70px] px-1 text-right tabular-nums" value={P} onChange={(e) => setP(e.target.value)}
                 onBlur={() => calcular(P, th)} onKeyDown={(e) => { if (e.key === "Enter") calcular(P, th); }} /></div>
        <div className="mb-1 flex items-center gap-1"><span className="w-[70px]">θ (°)</span>
          <select className="sb-input w-[70px]" value={th} disabled={ms.ocupado} onChange={(e) => cambiarAngulo(e.target.value)}>
            {["0", "90", "180", "270"].concat(["0", "90", "180", "270"].includes(th) ? [] : [th]).map((v) => <option key={v} value={v}>{v}</option>)}
          </select></div>
        <div className="mb-2 flex gap-1">
          <button type="button" className={`sb-btn h-[18px] flex-1 px-1 text-[9.5px] ${!tabla ? "sb-btn-primary" : ""}`} onClick={() => setTabla(false)}>Gráfica</button>
          <button type="button" className={`sb-btn h-[18px] flex-1 px-1 text-[9.5px] ${tabla ? "sb-btn-primary" : ""}`} onClick={() => setTabla(true)}>Tabla</button>
        </div>
        <div className="mb-1 border-t border-[var(--sb-border)] pt-1.5 font-semibold">εc = 0.003</div>
        <table className="w-full"><tbody>
          {fila("φ (1/m)", p3 ? p3.phi.toFixed(5) : "-")}
          {fila("M (tonf·m)", p3 ? fmt2(p3.M) : "-")}
          {fila(<b className="text-[var(--sb-text)]">c (cm)</b>, <b style={{ color: COLOR_C }}>{p3 ? fmt2(p3.c) : "-"}</b>)}
          {fila("εs", p3 ? p3.es.toFixed(5) : "-")}
          {fila("Eje neutro (m)", p3?.na !== undefined ? p3.na.toFixed(4) : "-")}
        </tbody></table>
        <details className="mt-1.5">
          <summary className="cursor-pointer text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]">Más detalles</summary>
          <table className="mt-1 w-full"><tbody>
            {fila("φy (1/m)", py ? py.phi.toFixed(5) : "-")}
            {fila("My (tonf·m)", py ? fmt2(py.M) : "-")}
            {fila("M máx", pm ? fmt2(pm.M) : "-")}
            {fila("Phi-Conc", c.falla_concreto ? `${c.falla_concreto.phi.toFixed(5)} · ${fmt2(c.falla_concreto.M)}` : "-")}
            {fila("Phi-Steel", c.falla_acero ? `${c.falla_acero.phi.toFixed(5)} · ${fmt2(c.falla_acero?.M)}` : "-")}
            {fila("φu", ult ? ult.phi.toFixed(5) : "-")}
            {fila("μφ", ult && py ? fmt2(ult.phi / py.phi) : "-")}
            {/* c con εc = 0.003 resuelto sin la tabla de 20 puntos: al que tiende SAP con más puntos */}
            {c.c_directo ? fila("c directo (cm)", fmt2(c.c_directo)) : null}
          </tbody></table>
        </details>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tablas de diseño
// ---------------------------------------------------------------------------
const Ok = ({ v }: { v: boolean }) => <span className={v ? "text-[var(--sb-ok)]" : "text-[var(--sb-fail)]"}>{v ? "✓" : "✕"}</span>;
/** Medidas en cm sin ceros de sobra: 30, 17.5. */
const cm1 = (v: number) => `${+v.toFixed(1)}`;
/** Tablas como las de columnas (Th, Td de ColumnaView), ajustadas a su contenido. */
const TABLA = "border-collapse tabular-nums";

/** Título de sección como en las verificaciones de columnas. */
function Seccion({ titulo, children }: { titulo: string; children: ReactNode }) {
  return <div className="mb-3"><div className="mb-1 font-semibold">{titulo}</div>{children}</div>;
}

/** Línea de datos bajo un título: no ensancha el bloque (lo miden las tablas), se parte a su ancho. */
const Nota = ({ children }: { children: ReactNode }) => <div className="mb-1 w-0 min-w-full text-[var(--sb-text-dim)]">{children}</div>;

/** `sec`: la sección completa del editor. Paños y bordes se nombran siempre con ella, como en la elevación y en CORTE: la
 *  de una subsección (r.seccion) es recortada, sus paños se filtran y la numeración se correría. */
function TablasDiseno({ r, sec }: { r: ResultadoMuro; sec: SeccionMuro }) {
  const zv = r.zona_vigas ?? [];
  return (
    <div className="sb-scroll h-full overflow-auto p-2 text-[10.5px]">
      {/* Un bloque centrado del ancho de la tabla mayor: títulos y tablas alineados a su izquierda */}
      <div className="mx-auto w-fit max-w-full">
        <Seccion titulo={`Flexocompresión biaxial (excentricidad constante) · D/C máx ${fmt2(r.flexocompresion.dc)}`}>
          <table className={TABLA}><thead><tr><Th izq>Combinación</Th><Th izq>Extremo</Th><Th>Pu</Th><Th>Mu3</Th><Th>Mu2</Th><Th>D/C</Th></tr></thead>
            <tbody>{r.flexocompresion.filas.map((f, i) => (
              <tr key={i}><Td izq>{nombreCombo(f.combo)}</Td><Td izq>{textoUbicacion(f.ubicacion)}</Td><Td>{fmt2(f.P)}</Td><Td>{fmt2(f.M3)}</Td><Td>{fmt2(f.M2)}</Td><Td mal={f.dc > 1}>{fmt2(f.dc)}</Td></tr>
            ))}</tbody></table>
        </Seccion>
        {Object.entries(r.corte).map(([eje, c]) => (
          <Seccion key={eje} titulo={`Corte en dirección ${eje} (V${eje}, con M${eje === "2" ? "3" : "2"}) · ϕVn = ${fmt2(c.phiVn)} tonf · D/C ${fmt2(c.dc)}`}>
            <Nota>
              Acv = {(c.paneles.reduce((s, q) => s + q.t * q.d, 0) / 1e4).toFixed(3)} m² · Vc = {fmt2(c.Vc)} tonf · Vs = {fmt2(c.Vs)} tonf · Vn máx = {fmt2(c.Vn_max)} tonf
              {c.paneles.map((p) => ` · ${nombrePano(sec, p.panel)}: lw = ${fmt2(p.lw / 100)} m, αc = ${fmt2(p.alfa_c)}, ρh = ${(p.rho_h * 100).toFixed(3)} %, ϕVn = ${fmt2(p.phiVn ?? 0)} tonf`).join("")}
            </Nota>
            <table className={TABLA}><thead><tr><Th izq>Combinación</Th><Th izq>Extremo</Th><Th>Vua</Th><Th>Mua</Th><Th>Mn</Th><Th>Factor</Th><Th>Vu</Th><Th>D/C</Th></tr></thead>
              <tbody>{c.filas.map((f, i) => (
                <tr key={i}><Td izq>{nombreCombo(f.combo)}</Td><Td izq>{textoUbicacion(f.ubicacion)}</Td><Td>{fmt2(f.Vua)}</Td><Td>{fmt2(f.Mua)}</Td><Td>{f.Mn != null ? fmt2(f.Mn) : "-"}</Td>
                  <Td>{fmt2(f.factor)}</Td><Td>{fmt2(f.Vu)}</Td><Td mal={f.dc > 1}>{fmt2(f.dc)}</Td></tr>
              ))}</tbody></table>
          </Seccion>
        ))}
        <Seccion titulo={`Elementos de borde · δu/hm = ${r.bordes.delta_hm.toFixed(4)} (E.060 21.9.7.4 y 21.9.7.5)`}>
          <table className={TABLA}><thead><tr><Th izq>Plano</Th><Th izq>Lado comp.</Th><Th izq>Combinación crítica</Th><Th>Pu</Th><Th>c</Th><Th>c lím</Th><Th izq>Requiere</Th><Th>Lb act.</Th><Th>L conf.</Th><Th>σ</Th><Th>0.2f'c</Th></tr></thead>
            <tbody>{r.bordes.planos.map((p, i) => (
              <tr key={i}><Td izq>M{p.eje === "2" ? "3" : "2"}</Td><Td izq>{p.lado}</Td><Td izq>{nombreCombo(p.critico.combo)}</Td><Td>{fmt2(p.critico.P)}</Td>
                <Td fuerte><span style={{ color: COLOR_C }}>{cm1(p.critico.c)}</span></Td><Td>{cm1(p.c_lim)}</Td>
                <Td izq><span className={p.requiere ? "text-[var(--sb-label-orange)]" : "text-[var(--sb-ok)]"}>{p.requiere ? "Sí" : "No"}</span></Td>
                <Td>{cm1(p.lb_actual ?? 0)}</Td><Td mal={p.lb_cumple === false} fuerte={p.lb_cumple === false}>{p.requiere ? cm1(p.l_conf) : "-"}</Td>
                <Td>{fmt2(p.sigma_max ?? p.critico.sigma)}</Td><Td>{fmt2(p.sigma_lim)}</Td></tr>
            ))}</tbody></table>
          {!r.bordes.planos.length && <div className="text-[var(--sb-text-dim)]">Sin combinaciones sísmicas: no se evalúan bordes.</div>}
        </Seccion>
        <Seccion titulo="Cuantías y espaciamientos (E.060 11.10)">
          <table className={TABLA}><thead><tr><Th izq>Paño</Th><Th>t</Th><Th>ρh</Th><Th>ρv</Th><Th>ρv mín</Th><Th>sv</Th><Th>sh</Th><Th>s máx</Th><Th /></tr></thead>
            <tbody>{r.cuantias.filas.map((f, i) => f.es_borde
              ? <tr key={i}><Td izq>{numeroPano(sec, f.panel)}</Td><Td>{cm1(f.t)}</Td><td colSpan={7} className="border-b border-[var(--sb-border)] px-1.5 py-[2px] text-[var(--sb-text-dim)]">elemento de borde, sin alma</td></tr>
              : <tr key={i}><Td izq>{numeroPano(sec, f.panel)}</Td><Td>{cm1(f.t)}</Td><Td>{(f.rho_h * 100).toFixed(3)} %</Td><Td>{(f.rho_v * 100).toFixed(3)} %</Td><Td>{(f.rho_v_min * 100).toFixed(3)} %</Td>
                  <Td>{cm1(f.s_v)}</Td><Td>{cm1(f.s_h)}</Td><Td>{cm1(f.s_max)}</Td><Td izq><Ok v={f.cumple} /></Td></tr>)}</tbody></table>
        </Seccion>
        <Seccion titulo="Refuerzo transversal de bordes (E.060 21.9.7.6 / ACI 318 18.10.6.4)">
          <table className={TABLA}><thead><tr><Th izq>Zona</Th><Th>b × L (cm)</Th><Th izq>Colocado</Th><Th>s máx</Th><Th>Ash ⊥L req / prov</Th><Th>Ash ⊥b req / prov</Th><Th>hx / máx</Th><Th /></tr></thead>
            <tbody>{r.transversal_bordes.map((z) => {
              const ash = (n: string) => z.checks.find((c) => c.nombre.startsWith(n));
              const cel = (n: string) => { const c = ash(n); return c ? <span className={c.cumple ? "" : "font-semibold text-[var(--sb-fail)]"}>{fmt2(c.limite)} / {fmt2(c.valor)}</span> : "-"; };
              // El rótulo del plano: la misma cuenta de estribos y grapas que el dibujo, el verificador y la memoria
              const zona = sec.zonas.find((q) => q.id === z.zona);
              return <tr key={z.zona}><Td izq>{z.zona}</Td><Td>{cm1(z.b)} × {cm1(z.L)}</Td>
                <Td izq>{zona ? rotuloBordeTexto([zona], sec)[1] : "-"}</Td>
                <Td>{cm1(z.s_max)}</Td><Td>{cel("Ash ⊥ L")}</Td><Td>{cel("Ash ⊥ b")}</Td>
                <Td>{cm1(z.hx)} / {cm1(z.hx_max)}</Td><Td izq><Ok v={z.cumple} /></Td></tr>;
            })}</tbody></table>
        </Seccion>
        {zv.length > 0 && (
          <Seccion titulo="Zona bajo vigas (E.060 21.9.3.5)">
            <table className={TABLA}><thead><tr><Th izq>Viga</Th><Th izq>Paño</Th><Th>b</Th><Th>Mu</Th><Th>ϕMn</Th><Th>D/C</Th><Th /></tr></thead>
              <tbody>{zv.map((z, i) => (
                <tr key={i}><Td izq>{z.viga}</Td><Td izq>{numeroPano(sec, z.panel)}</Td><Td>{cm1(z.b)}</Td><Td>{fmt2(z.Mu)}</Td><Td>{fmt2(z.phiMn)}</Td>
                  <Td mal={z.dc > 1}>{fmt2(z.dc)}</Td><Td izq><Ok v={z.cumple} /></Td></tr>
              ))}</tbody></table>
          </Seccion>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cargas y parámetros
// ---------------------------------------------------------------------------
/** `sub`: la subsección que se está mirando; sus cargas son propias (a mano) y los parámetros, los de la placa. */
function TablaCargas({ id, sub }: { id: string; sub?: SubseccionDiseno }) {
  const ms = useMuroStore(useShallow((q) => ({ cargas: q.cargas, fuenteCargas: q.fuenteCargas, leerEtabs: q.leerEtabs, materiales: q.materiales, ocupado: q.ocupado, opciones: q.opciones, resultados: q.resultados, setCargas: q.setCargas, setMateriales: q.setMateriales, setOpciones: q.setOpciones })));
  const cargas = sub ? sub.cargas : ms.cargas[id] ?? [];
  const op = ms.opciones[id];
  // δu automático de cada dirección (en gris): el del último cálculo (ETABS × 0.75R o 0.85R, o 0.005·hm sin dato)
  const deltaAuto = (d: "X" | "Y"): string => {
    const pl = ms.resultados[id]?.bordes.planos.find((p) => p.direccion === d);
    if (pl?.delta_u != null && pl.fuente_delta !== "manual") return pl.delta_u.toFixed(3);
    return (d === "X" ? op?.desp_x : op?.desp_y) ? "ETABS" : "0.005hm";
  };
  const sismoDe = (c: CargaMuro): string => (c.direccion ?? (c.sismica ? "XY" : ""));
  const setSismo = (i: number, v: string) => ms.setCargas(cargas.map((c, j) => (j === i ? { ...c, sismica: v !== "", direccion: v === "X" || v === "Y" ? v : null } : c)));
  const fuente = sub ? "manual" : ms.fuenteCargas[id];
  const editar = (i: number, k: keyof CargaMuro, v: string | boolean) =>
    ms.setCargas(cargas.map((c, j) => (j === i ? { ...c, [k]: typeof v === "boolean" || k === "combo" || k === "ubicacion" ? v : leerNumero(v, Number(c[k] ?? 0)) } : c)));
  const num = (v: number | undefined, i: number, k: keyof CargaMuro) => (
    <input className="sb-input w-[62px] px-1 text-right tabular-nums" defaultValue={fmt2(v ?? 0)} key={`${i}${k}${v}`} onBlur={(e) => editar(i, k, e.target.value)} />
  );
  const par = (t: string, el: ReactNode) => <label className="flex items-center gap-1"><span className="text-[var(--sb-text-dim)]">{t}</span>{el}</label>;
  return (
    <div className="sb-scroll h-full overflow-auto p-2 text-[10.5px]">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        {op && par("hm (m)", <input className="sb-input w-[50px] px-1 text-right tabular-nums" defaultValue={op.hm} key={`hm${op.hm}`} onBlur={(e) => ms.setOpciones({ hm: leerNumero(e.target.value, op.hm, { min: 0.1 }) })} />)}
        {op && (["X", "Y"] as const).map((d) => {
          const k = d === "X" ? "delta_u_x" : "delta_u_y";
          return <span key={d} title={`δu del tope en ${d}. Vacío: de ETABS o 0.005·hm`}>
            {par(`δu ${d} (m)`, <input className="sb-input w-[74px] px-1 text-right tabular-nums" placeholder={deltaAuto(d)} defaultValue={op[k] ?? ""} key={`${k}${op[k] ?? ""}`}
                                      onBlur={(e) => { const v = Number(e.target.value.replace(",", ".")); ms.setOpciones({ [k]: e.target.value.trim() && v > 0 ? v : null }); }} />)}
          </span>;
        })}
        {op && (
          <label className="flex items-center gap-1" title="Bordes: c lím = lm / (600·1.5·δu/hm). Sin marcar: lm / (600·δu/hm)">
            <input type="checkbox" className="sb-check" checked={op.amplificar_deriva_bordes !== false} onChange={(e) => ms.setOpciones({ amplificar_deriva_bordes: e.target.checked })} />
            <span className="text-[var(--sb-text-dim)]">1.5·δu/hm en c lím</span>
          </label>
        )}
        {op && (
          <label className="flex items-center gap-1" title="Método de esfuerzos (E.060 21.9.7.5): borde si σu ≥ 0.2·f'c, con el σu leído de un modelo con la placa discretizada">
            <input type="checkbox" className="sb-check" checked={op.esfuerzo_manual === true} onChange={(e) => ms.setOpciones({ esfuerzo_manual: e.target.checked })} />
            <span className="text-[var(--sb-text-dim)]">σu (kgf/cm²)</span>
            <input className="sb-input w-[50px] px-1 text-right tabular-nums" disabled={!op.esfuerzo_manual} defaultValue={op.sigma_manual ?? ""}
                   onBlur={(e) => ms.setOpciones({ sigma_manual: e.target.value.trim() ? leerNumero(e.target.value, op.sigma_manual ?? 0, { min: 0 }) : null })} />
          </label>
        )}
      </div>
      <div className="mb-1 flex items-center gap-2">
        <span className="font-semibold">{sub ? `Cargas últimas de la subsección ${sub.id} (P compresión +; eje 2 a lo largo de su alma)` : "Cargas últimas (P compresión +, ejes locales de la placa)"}</span>
        {!sub && <span className={fuente === "etabs" || fuente === "modelo" ? "text-[var(--sb-ok)]" : "text-[var(--sb-label-orange)]"}>{fuente === "etabs" ? "ETABS en vivo (base del piso)" : fuente === "modelo" ? "modelo importado (base del piso)" : fuente === "manual" ? "editadas" : "de ejemplo: la placa no trae fuerzas"}</span>}
        <div className="flex-1" />
        {!sub && <button type="button" className="sb-btn" disabled={ms.ocupado} title="Lee del ETABS abierto las fuerzas de la placa por caso (CM, CV, SX, SY asignados al importar) y arma las combinaciones de la E.060" onClick={() => void ms.leerEtabs()}>Leer de ETABS</button>}
        <button type="button" className="sb-btn" onClick={() => ms.setCargas([...cargas, { combo: `C${cargas.length + 1}`, P: 0, M2: 0, M3: 0, V2: 0, V3: 0, ubicacion: "Bottom", sismica: true }])}>+ Fila</button>
      </div>
      <table className={TABLA}><thead><tr><Th izq>Combinación</Th><Th izq>Extremo</Th><Th>P</Th><Th>M2</Th><Th>M3</Th><Th>V2</Th><Th>V3</Th><Th izq>Sismo</Th><Th /></tr></thead>
        <tbody>{cargas.map((c, i) => (
          <tr key={i}>
            <td><input className="sb-input w-[150px] px-1" defaultValue={c.combo} key={`n${i}${c.combo}`} onBlur={(e) => editar(i, "combo", e.target.value)} /></td>
            <td><input className="sb-input w-[52px] px-1" defaultValue={c.ubicacion ?? "Bottom"} key={`u${i}${c.ubicacion}`} onBlur={(e) => editar(i, "ubicacion", e.target.value)} /></td>
            <td>{num(c.P, i, "P")}</td><td>{num(c.M2, i, "M2")}</td><td>{num(c.M3, i, "M3")}</td><td>{num(c.V2, i, "V2")}</td><td>{num(c.V3, i, "V3")}</td>
            <td>
              <select className="sb-input px-0.5" value={sismoDe(c)} title="Dirección del sismo de la combinación" onChange={(e) => setSismo(i, e.target.value)}>
                <option value="">—</option><option value="X">X</option><option value="Y">Y</option><option value="XY">X e Y</option>
              </select>
            </td>
            <td><button type="button" title="Quitar" className="px-1 text-[var(--sb-text-dim)] hover:text-[var(--sb-fail)]" onClick={() => ms.setCargas(cargas.filter((_, j) => j !== i))}>×</button></td>
          </tr>
        ))}</tbody></table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Ventana
// ---------------------------------------------------------------------------
const PESTANAS: { id: PestanaMuro; titulo: string }[] = [
  // Primero los datos (cargas, materiales y parámetros sísmicos) y luego los resultados que salen de ellos
  { id: "cargas", titulo: "Cargas" }, { id: "pm", titulo: "P-M" }, { id: "mxmy", titulo: "P-M-M" },
  { id: "mc", titulo: "M-φ" }, { id: "bordes", titulo: "Bordes" }, { id: "cortante", titulo: "Cortante" }, { id: "elevacion", titulo: "Elevación" }, { id: "diseno", titulo: "Verificaciones" },
];

export function MuroView() {
  const ms = useMuroStore(useShallow((q) => ({ errores: q.errores, grupoDe: q.grupoDe, muroActivo: q.muroActivo, ocupado: q.ocupado, opciones: q.opciones, pendiente: q.pendiente, pestana: q.pestana, resultados: q.resultados, resultadosSub: q.resultadosSub, secciones: q.secciones, setPestana: q.setPestana, setSubActiva: q.setSubActiva, setSubsecciones: q.setSubsecciones, subActiva: q.subActiva, subsecciones: q.subsecciones })));
  const [raiz, { w, h }] = useTamano<HTMLDivElement>();
  const id = ms.muroActivo;
  const sec = id ? ms.secciones[id] : undefined;
  const r = id ? ms.resultados[id] : undefined;
  const err = id ? ms.errores[id] : undefined;
  // Ventanas flotantes: pueden ir a cualquier parte del editor, pero se abren en el panel de la derecha (libre mientras
  // se dibuja o edita)
  const [capaFlotantes, setCapaFlotantes] = useState<HTMLDivElement | null>(null);
  const zonaLibre = useRef<HTMLDivElement>(null);
  const hostFlotantes = useMemo<Anfitrion | null>(() => capaFlotantes && {
    el: capaFlotantes,
    zona: () => {
      const a = capaFlotantes.getBoundingClientRect(), b = zonaLibre.current?.getBoundingClientRect() ?? a;
      return { x: b.left - a.left, y: b.top - a.top, w: b.width, h: b.height };
    },
  }, [capaFlotantes]);
  const vertical = w > 0 && w < 760;
  // Divisor entre la sección y los resultados (común con columnas): se arrastra, se pliega y se vuelve a abrir
  const div = useDivision("sb-muro-division", 0.42, raiz);
  const { division, plegado } = div;
  if (!sec || !id) {
    if (!err && (ms.ocupado || id)) return <div ref={raiz} className="h-full w-full"><Cargando texto="Armando la sección de la placa…" /></div>;
    return (
      <div ref={raiz} className="flex h-full flex-col items-center justify-center gap-2 text-[11px] text-[var(--sb-text-dim)]">
        <span>{err ? `No se pudo abrir la placa: ${err}` : "Clic en una placa de la planta o la 3D, o dibuje una sección."}</span>
        <div className="flex gap-1.5">
          <button type="button" className="sb-btn sb-btn-primary" onClick={() => void abrirSeccionNueva()}>Dibujar una sección nueva</button>
          <button type="button" className="sb-btn" onClick={() => void abrirSeccionArchivo()}>Abrir sección…</button>
          <button type="button" className="sb-btn" onClick={() => void cargarSeccionesEjemplo()}>Secciones de ejemplo</button>
        </div>
      </div>
    );
  }
  // Estado con el formato de columnas: «D/C 0.62 · Cumple» o «No cumple: <qué falla>» (estadoPlaca, el mismo del mensaje)
  const claseEstado = (q: ResultadoMuro) => (q.resumen.cumple ? "text-[var(--sb-ok)]" : "text-[var(--sb-fail)]");
  // Pisos que comparten el armado: el patrón se verifica con las fuerzas de todos
  const patron = ms.grupoDe[id];
  const grupo = patron ? Object.keys(ms.grupoDe).filter((x) => ms.grupoDe[x] === patron).map((x) => x.split("|")[0]) : [];
  const textoGrupo = !patron ? "" : patron === id ? `patrón de ${grupo.join(", ")} · ` : `armado de ${patron.split("|")[0]} · `;
  // Mientras se edita (sección, cargas o parámetros sin calcular) los resultados viejos no se muestran: ese panel queda
  // libre para las ventanas flotantes del editor, que se abren ahí y se pueden mover
  const rVigente = ms.pendiente[id] ? undefined : r;
  // Análisis que se mira: la sección completa o una de sus subsecciones (análisis aparte, con sus cargas)
  const idPatron = patron ?? id;
  const guardadas = subseccionesDe(ms.subsecciones[idPatron]);
  const subs = guardadas.length ? guardadas : subseccionesNorma(sec, (ms.opciones[idPatron]?.hm ?? 15) * 100);
  const sub = subs.find((q) => q.id === ms.subActiva);
  const rSub = sub ? ms.resultadosSub[claveSub(idPatron, sub.id)] : undefined;
  const rTab = sub ? rSub : rVigente;
  const elegirAnalisis = (v: string) => { if (v && !guardadas.length) ms.setSubsecciones(subs); ms.setSubActiva(v || null); };
  return (
    <HostFlotantes.Provider value={hostFlotantes}>
    <div ref={raiz} className={`relative flex h-full w-full ${vertical ? "flex-col" : ""}`}>
      <div ref={setCapaFlotantes} className="pointer-events-none absolute inset-0 z-30 overflow-hidden" />
      {!vertical && plegado === "izq" ? (
        <PestanaPlegada texto="Sección" lado="izq" onAbrir={div.abrir} />
      ) : (
        <div className={`flex shrink-0 border-[var(--sb-border)] ${vertical ? "w-full border-b" : "h-full"} ${!vertical && plegado === "der" ? "min-w-0 flex-1" : ""}`}
             style={vertical ? { height: Math.max(260, Math.min(440, h * 0.48)) } : plegado === "der" ? undefined : { width: `${division * 100}%` }}>
          <div className="min-h-0 min-w-0 flex-1"><EditorSeccion sec={sec} r={r} /></div>
        </div>
      )}
      {!vertical && <Divisor d={div} />}
      {!vertical && plegado === "der" ? (
        <PestanaPlegada texto="Resultados" lado="der" onAbrir={div.abrir} />
      ) : (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="sb-sin-barra flex h-[22px] shrink-0 items-end gap-[2px] overflow-x-auto whitespace-nowrap border-b border-[var(--sb-border)] bg-[var(--sb-panel)] pl-2 text-[10px]">
          {subs.length > 0 && (
            <select className="sb-input mb-[2px] mr-1 h-[18px] shrink-0 text-[10px]" title="Análisis que se muestra: la sección completa o una subsección (alma con sus alas efectivas)"
                    value={sub?.id ?? ""} onChange={(e) => elegirAnalisis(e.target.value)}>
              <option value="">Sección completa</option>
              {subs.map((q) => <option key={q.id} value={q.id}>Subsección {q.id}</option>)}
            </select>
          )}
          {PESTANAS.map((p) => (
            <button key={p.id} type="button" onClick={() => ms.setPestana(p.id)}
                    className={`h-[19px] shrink-0 rounded-t-[3px] border border-b-0 px-2 ${ms.pestana === p.id ? "border-[var(--sb-border)] bg-[var(--sb-bg)]" : "border-transparent text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>
              {p.titulo}
            </button>
          ))}
          <div className="flex-1" />
          {!sub && r && (
            <button type="button" className={`mb-[3px] mr-2 font-semibold hover:underline ${claseEstado(r)}`} onClick={() => ms.setPestana("diseno")}>
              {textoGrupo}D/C {fmt2(dcPlaca(r))} · {estadoPlaca(r)}
            </button>
          )}
          {sub && rSub && (
            <button type="button" className={`mb-[3px] mr-2 font-semibold hover:underline ${claseEstado(rSub)}`} onClick={() => ms.setPestana("diseno")}>
              {sub.id} · D/C {fmt2(dcPlaca(rSub))} · {estadoPlaca(rSub)}
            </button>
          )}
        </div>
        {sub && !rSub && (
          <div className="shrink-0 border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[2px] text-[10px] text-[var(--sb-label-orange)]">
            Subsección {sub.id} sin calcular: escriba sus cargas.
          </div>
        )}
        {!sub && ms.pendiente[id] && (
          <div className="shrink-0 border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[2px] text-[10px] text-[var(--sb-label-orange)]">
            Datos modificados: pulse «Calcular».
          </div>
        )}
        <div ref={zonaLibre} className="relative min-h-0 flex-1">
          {ms.ocupado && <Cargando texto="Calculando…" retraso={250} sobre />}
          {!r && err && <div className="p-3 text-[11px] text-[var(--sb-fail)]">{err}</div>}
          {rTab && ms.pestana === "pm" && (
            <div className="flex h-full flex-col">
              <div className="flex min-h-0 flex-[3]">
                <div className="min-h-0 min-w-0 flex-1"><DiagramaPMMuro r={rTab} eje="M3" /></div>
                <div className="min-h-0 min-w-0 flex-1 border-l border-[var(--sb-border)]"><DiagramaPMMuro r={rTab} eje="M2" /></div>
              </div>
              <div className="min-h-[110px] flex-[2] border-t border-[var(--sb-border)]"><TablaParesMuro r={rTab} /></div>
            </div>
          )}
          {rTab && ms.pestana === "mxmy" && <InteraccionMuro r={rTab} />}
          {rTab && ms.pestana === "mc" && <PanelMC r={rTab} />}
          {rTab && ms.pestana === "bordes" && <PanelBordes r={rTab} />}
          {rTab && ms.pestana === "cortante" && <PanelCortante r={rTab} />}
          {ms.pestana === "elevacion" && <ElevacionMuro sec={sec} r={r} nivel={id.split("|", 1)[0]} label={id.slice(id.indexOf("|") + 1)} />}
          {rTab && ms.pestana === "diseno" && <TablasDiseno r={rTab} sec={sec} />}
          {ms.pestana === "cargas" && <TablaCargas id={id} sub={sub} />}
        </div>
      </div>
      )}
    </div>
    </HostFlotantes.Provider>
  );
}

/** Barra inferior del panel «Muro» (mismo formato que la de columnas). */
export function BarraMuro() {
  const s = useBeamStore(useShallow((q) => ({ abrirModal: q.abrirModal, abrirMuro: q.abrirMuro, edificio: q.edificio, nivel: q.nivel, setMensaje: q.setMensaje })));
  const ms = useMuroStore(useShallow((q) => ({ armadoAutomatico: q.armadoAutomatico, barraSel: q.barraSel, calcular: q.calcular, dBarraNueva: q.dBarraNueva, deshacer: q.deshacer, enviarSap: q.enviarSap, futuro: q.futuro, herramienta: q.herramienta, historial: q.historial, modoLienzo: q.modoLienzo, muroActivo: q.muroActivo, ocupado: q.ocupado, opciones: q.opciones, pendiente: q.pendiente, quitarBarras: q.quitarBarras, rehacer: q.rehacer, restablecer: q.restablecer, resultados: q.resultados, secciones: q.secciones, setDBarraNueva: q.setDBarraNueva, setHerramienta: q.setHerramienta, setModoLienzo: q.setModoLienzo })));
  const id = ms.muroActivo;
  const sec = id ? ms.secciones[id] : undefined;
  const editable = modoBackend() === "electron";
  const lista = useMemo(() => {
    const nivel = id?.split("|")[0] ?? s.nivel;
    const vistos = new Map<string, string>();
    (s.edificio?.placas ?? []).filter((p) => (p.material ?? "concreto") === "concreto" && (p.nivel ?? nivel) === nivel)
      .forEach((p) => { if (!vistos.has(p.label)) vistos.set(p.label, p.id); });
    return [...vistos.entries()].map(([label, idPlaca]) => ({ clave: `${nivel}|${label}`, label, idPlaca }));
  }, [s.edificio, s.nivel, id]);
  const dibujadas = Object.keys(ms.secciones).filter(esDibujada);
  const mover = (d: 1 | -1) => {
    const i = lista.findIndex((q) => q.clave === id);
    const sig = lista[(i + d + lista.length) % lista.length];
    if (sig) void s.abrirMuro(sig.idPlaca);
  };
  const estado = (k: string) => {
    const r = ms.resultados[k];
    return r ? `   ${r.resumen.cumple ? "OK" : "✕"} ${dcPlaca(r).toFixed(2)}` : "";
  };
  const p = sec?.propiedades;
  const cad = ms.modoLienzo === "cad";   // vista AUTOCAD: solo lectura
  const f = id ? ms.futuro[id] : undefined;
  const puedeRehacer = !!id && !!f?.pila.length && sec === f.tras;
  return (
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] gap-y-[1px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      <select className="sb-input h-[18px] w-[150px] shrink-0 text-[10.5px]" value={id ?? ""}
              onChange={(e) => { const v = e.target.value; if (esDibujada(v)) { void abrirSeccionDibujada(v); return; } const q = lista.find((x) => x.clave === v); if (q) void s.abrirMuro(q.idPlaca); }}>
        {lista.map((q) => <option key={q.clave} value={q.clave}>{q.label} · {q.clave.split("|")[0]}{estado(q.clave)}</option>)}
        {dibujadas.length > 0 && <optgroup label="Secciones dibujadas">{dibujadas.map((k) => <option key={k} value={k}>{ms.secciones[k].nombre} · dibujada{estado(k)}</option>)}</optgroup>}
      </select>
      <BotonHerramienta titulo="Placa anterior" onClick={() => mover(-1)}><ChevronLeft size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Placa siguiente" onClick={() => mover(1)}><ChevronRight size={12} /></BotonHerramienta>
      <Separador />
      {/* Mismo juego y orden que la barra de columnas */}
      {!cad && (
        <BotonHerramienta titulo="Armado automático: bordes, malla, estribos y grapas (descarta ediciones)" onClick={() => void ms.armadoAutomatico()} deshabilitado={!sec || !editable || ms.ocupado}>
          <IcoArmadoAuto size={13} />
        </BotonHerramienta>
      )}
      <BotonHerramienta titulo="Deshacer (Ctrl+Z)" onClick={ms.deshacer} deshabilitado={!id || !ms.historial[id]?.length}><Undo2 size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Rehacer (Ctrl+Y)" onClick={ms.rehacer} deshabilitado={!puedeRehacer}><Redo2 size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Restablecer el armado editado" onClick={ms.restablecer} deshabilitado={!id || !ms.historial[id]?.length}><IcoRestablecer size={13} /></BotonHerramienta>
      {!cad && (
        <>
          <Separador />
          <BotonHerramienta titulo="Quitar barras seleccionadas (Supr)" onClick={() => ms.quitarBarras(ms.barraSel)} deshabilitado={!ms.barraSel.length}><Trash2 size={12} /></BotonHerramienta>
        </>
      )}
      {p && <span className="ml-1 text-[10px] text-[var(--sb-text-dim)]">Ag = {fmt2(p.Ag / 1e4)} m² · As = {fmt2(p.As)} cm² ({sec?.barras.length} barras) · ρ = {(p.rho * 100).toFixed(2)} % · hm = {fmt2(ms.opciones[id ?? ""]?.hm ?? 0)} m · eje 2 a {fmt2(sec?.angulo ?? 0)}°</span>}
      {!editable && <span className="ml-2 text-[10px] text-[var(--sb-label-orange)]">Diseño de placas: app de escritorio</span>}
    </div>
  );
}
