// Panel «Albañilería» (NTE E.070): a la izquierda la elevación del muro activo, que es el dibujo que va a AutoCAD
// (lib/planoAlbanileria.ts), y a la derecha las tablas de su entrepiso: la de muros con el formato de la hoja de cálculo,
// la vertical de columnas de confinamiento y vigas soleras, y la densidad de muros. Las mismas tablas van a la memoria.
// Se abre con un clic en un muro de albañilería; el diseño cubre todo el edificio y se rehace solo al cambiar un dato.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { fmt2 } from "../../lib/geometria";
import { clavePierDe } from "../../lib/pierMuro";
import { elevacionMuro, hojaAlbanileria } from "../../lib/planoAlbanileria";
import {
  NOMBRE_PESTANA_ALB, direccionesAlbanileria, firmaAlbanileria, murosDe, resultadoVigente, useAlbanileriaStore, verificacionesMuro, type ModoLienzoAlb, type PestanaAlbanileria,
  type VerificacionMuro,
} from "../../store/useAlbanileriaStore";
import { useBeamStore } from "../../store/useBeamStore";
import { textoNoCumple } from "../../store/useColumnStore";
import { useCimentacionStore } from "../../store/useCimentacionStore";
import type { AjusteMuroAlb, ClaseColumna, ColumnaAlb, MuroAlb, ResultadoAlbanileria } from "../../types/albanileriaDTO";
import { Cargando } from "../ui/Cargando";
import { BotonHerramienta } from "../ui/MenuDesplegable";
import { PlanoConZoom } from "./PlanoConZoom";
import { PlantaMiniAlb } from "./PlantaMiniAlb";
import { useTamano } from "./graficosComunes";
import { TablaConfinamientoAlb, TablaDensidadAlb, TablaMurosAlb, TablaResistenciaAlb, TablaTiposAlb } from "./tablasAlbanileria";

const PESTANAS = Object.keys(NOMBRE_PESTANA_ALB) as PestanaAlbanileria[];
// La hoja del entrepiso (lib/planoAlbanileria.ts: hojaAlbanileria) sigue disponible para AutoCAD, pero no como vista
const LIENZOS: { id: ModoLienzoAlb; et: string; desc: string }[] = [
  { id: "muro", et: "MURO", desc: "Elevación del muro" },
];

/** Familia de una verificación del muro (verificacionesMuro): las de las columnas llevan el nombre de su tipo. */
const familiaDe = (nombre: string): string =>
  (/^t ≥/.test(nombre) ? "espesor" : /^σm/.test(nombre) ? "esfuerzo axial" : /^Ve ≤/.test(nombre) ? "fisuración" : nombre === "Solera" ? "solera" : "columnas");

/** Qué falla en el muro, por familias: primero la del mayor D/C (la que da el D/C del estado) y al final las que no tienen
 *  número (columnas de confinamiento y solera, que fallan por sección o acero). */
function fallasMuro(m: MuroAlb, v: VerificacionMuro[]): string[] {
  const dcDe = (f: string) => Math.max(-1, ...v.filter((q) => q.dc < 50 && familiaDe(q.nombre) === f).map((q) => q.dc));
  return [
    ...(m.cumple_espesor ? [] : ["espesor"]), ...(m.cumple_axial ? [] : ["esfuerzo axial"]), ...(m.cumple_fisuracion ? [] : ["fisuración"]),
    ...(m.columnas.every((c) => c.cumple) ? [] : ["columnas"]), ...(m.solera.cumple ? [] : ["solera"]),
  ].sort((a, b) => dcDe(b) - dcDe(a));
}

/** Estado del muro con el formato de columnas y placas: «D/C 0.62 · Cumple» o «D/C 1.22 · No cumple: espesor». El D/C es el
 *  mayor de sus verificaciones con número (espesor, esfuerzo axial, fisuración y las columnas de concreto armado); el
 *  detalle de cada una va en `detalle` (para el título). */
function estadoMuro(m: MuroAlb, zona1 = false): { dc: number; texto: string; detalle: string } {
  const v = verificacionesMuro(m, zona1);
  const dc = Math.max(0, ...v.filter((q) => q.dc < 50).map((q) => q.dc));
  return { dc, texto: `D/C ${fmt2(dc)} · ${m.cumple ? "Cumple" : textoNoCumple(fallasMuro(m, v))}`, detalle: v.filter((q) => q.dc > 1).map((q) => q.texto).join("\n") };
}

/** Diseño vigente y muro activo; se vuelve a evaluar si cambia el sistema del proyecto o el suelo de la cimentación. */
export function useAlbanileria(): { r: ResultadoAlbanileria | null; muro: MuroAlb | null; firma: string } {
  const st = useAlbanileriaStore(useShallow((q) => ({ config: q.config, ajustes: q.ajustes, areas: q.areas, clases: q.clases, resultado: q.resultado, firma: q.firma, muroActivo: q.muroActivo })));
  useBeamStore((s) => `${s.config.sistema_x}|${s.config.sistema_y}|${s.edificio?.nombre}`);
  useCimentacionStore((c) => `${c.config.qadm}|${c.config.hr}|${c.config.fondo_comun}|${c.config.base_modelo}|${c.zapatas.map((z) => z.espesor).join()}`);
  const firma = firmaAlbanileria(st);
  const r = resultadoVigente(st);
  const muro = useMemo(() => murosDe(r).find((m) => m.id === st.muroActivo) ?? murosDe(r)[0] ?? null, [r, st.muroActivo]);
  return { r, muro, firma };
}

export function AlbanileriaView() {
  const { r, muro, firma } = useAlbanileria();
  const st = useAlbanileriaStore(useShallow((q) => ({ calculando: q.calculando, disenar: q.disenar, modoLienzo: LIENZOS.some((g) => g.id === q.modoLienzo) ? q.modoLienzo : "muro" as ModoLienzoAlb, pestana: q.pestana, setModoLienzo: q.setModoLienzo, setMuroActivo: q.setMuroActivo, setPestana: q.setPestana, linderos: q.linderos })));
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const setClase = useAlbanileriaStore((q) => q.setClase);
  // Columna del modelo: de confinamiento (E.070) o de concreto armado (diseño P-M); la de la regla automática no se guarda
  const clasificar = useCallback((q: ColumnaAlb, k: ClaseColumna) => setClase(q.clave, k, q.concreto_auto ? "concreto" : "confinamiento"), [setClase]);
  const [raiz, { w, h }] = useTamano<HTMLDivElement>();
  // Alto del dibujo, ajustable con el divisor (se recuerda entre sesiones)
  const [alto, setAltoEstado] = useState<number | null>(() => Number(localStorage.getItem("sb-alb-alto")) || null);
  const setAlto = (v: number) => { setAltoEstado(v); try { localStorage.setItem("sb-alb-alto", String(Math.round(v))); } catch { /* solo esta sesión */ } };
  // Las tablas no crecen más que su contenido: lo que sobra lo toma el dibujo (sin franja vacía bajo las tablas)
  const [contenido, { h: hTablas }] = useTamano<HTMLDivElement>();
  const ENCABEZADO_TABLAS = 5 + 22 + 22 + 14;    // divisor, pestañas de dirección y de tablas, y la barra horizontal
  // El dibujo no baja del alto de su panel de datos (L, t, h, Nc, Lm), que si no tapa las pestañas
  const minDibujo = hTablas > 0 ? Math.max(200, h - ENCABEZADO_TABLAS - hTablas) : 200;
  const altoDibujo = Math.max(minDibujo, Math.min(Math.max(200, h - 120), alto ?? Math.max(220, Math.min(460, h * 0.42))));
  // El diseño de todo el edificio es inmediato: se rehace con cada cambio (una sola vez por huella, aunque falle)
  const intentada = useRef("");
  const [fallo, setFallo] = useState<{ firma: string; texto: string } | null>(null);
  const abierta = useBeamStore((s) => s.albanileriaAbierta);   // al abrir un proyecto de otro modo, el panel se quita después: ya no diseña
  useEffect(() => {
    if (!abierta || r || st.calculando || intentada.current === firma) return;
    intentada.current = firma;
    st.disenar().then(setMensaje).catch((e) => {
      const texto = e instanceof Error ? e.message : String(e);
      setFallo({ firma, texto });
      setMensaje(`No se pudo diseñar la albañilería: ${texto}`);
    });
  }, [abierta, r, firma, st.calculando]); // eslint-disable-line react-hooks/exhaustive-deps
  // El muro activo queda resaltado en la planta y la 3D, en su nivel
  useEffect(() => {
    const b = useBeamStore.getState();
    const pl = muro && b.edificio?.placas.find((p) => p.material === "albanileria" && p.label === muro.label && (p.nivel ?? muro.nivel) === muro.nivel);
    const clave = pl && b.edificio ? clavePierDe(b.edificio.placas, pl.id) : null;
    if (muro && clave && (b.elementoActivo !== clave || b.nivel !== muro.nivel)) useBeamStore.setState({ elementoActivo: clave, nivel: muro.nivel });
  }, [muro?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const plano = useMemo(() => (r && muro && st.modoLienzo === "muro" ? elevacionMuro(r, muro.id) : null), [r, muro, st.modoLienzo]);
  const hoja = useMemo(() => (r && muro && st.modoLienzo === "hoja" ? hojaAlbanileria(r, murosDe(r).filter((m) => m.nivel === muro.nivel).map((m) => m.id), st.linderos).planos : null),
    [r, muro?.nivel, st.modoLienzo, st.linderos]); // eslint-disable-line react-hooks/exhaustive-deps
  const aviso = (t: string) => <div ref={raiz} className="flex h-full items-center justify-center px-6 text-center text-[11px] text-[var(--sb-text-dim)]">{t}</div>;
  if (!r) {
    // Sin diseño vigente: la causa real (el diseño automático corre solo una vez por cambio)
    if (!direccionesAlbanileria().length) return aviso("Ninguna dirección del proyecto es de albañilería (Parámetros de diseño).");
    if (fallo?.firma === firma) return aviso(`No se pudo diseñar la albañilería: ${fallo.texto}`);
    if (st.calculando || intentada.current !== firma) return <div ref={raiz} className="h-full w-full"><Cargando texto="Diseñando los muros de albañilería…" /></div>;
    return aviso("Sin diseño: pulse «Diseñar».");
  }
  if (!muro) return aviso(r.avisos[0] ?? "El modelo no tiene muros de albañilería.");
  // Las pestañas muestran una sola dirección: la del muro activo; cambiarla abre el primer muro de la otra en el nivel
  const direcciones = r.direcciones.filter((d) => murosDe(r).some((m) => m.nivel === muro.nivel && m.direccion === d));
  const d = muro.direccion;
  const elegir = (id: string) => st.setMuroActivo(id);
  const aDireccion = (q: "X" | "Y") => { const m = murosDe(r).find((x) => x.nivel === muro.nivel && x.direccion === q); if (m) elegir(m.id); };
  const titulo = (t: string) => <div className="px-2 pb-1 pt-2 text-[10.5px] font-semibold">{t}</div>;
  return (
    // El dibujo arriba (un muro es ancho y bajo) y las tablas debajo, a todo el ancho
    <div ref={raiz} className="flex h-full w-full flex-col">
      <div className="flex w-full shrink-0" style={{ height: altoDibujo }}>
        {/* Datos del muro en una franja sobre el dibujo (el muro es ancho y bajo: le sobra alto, no ancho); flotando
            sobre él tapaban sus cotas */}
        <div className="flex min-w-0 flex-1 flex-col">
          {st.modoLienzo === "muro" && <PanelMuroAlb muro={muro} />}
          <div className="relative min-h-0 flex-1">
            {plano && <PlanoConZoom plano={plano} />}
            {hoja && <PlanoConZoom planos={hoja} />}
          </div>
        </div>
        {/* Planta del nivel: qué muro es y desde dónde se cambia de nivel */}
        <div className="h-full shrink-0 border-l border-[var(--sb-border)]" style={{ width: Math.max(220, Math.min(380, w * 0.26)) }}>
          <PlantaMiniAlb r={r} muro={muro} alElegir={elegir} />
        </div>
        {/* Botonera de vistas, como en zapatas y muros (con una sola vista no hace falta) */}
        {LIENZOS.length > 1 && <div className="absolute bottom-1 right-1.5 z-10 flex items-center gap-[2px] rounded-[4px] border border-[var(--sb-border)] bg-[var(--sb-bg)] p-[2px] text-[9px] shadow-sm">
          {LIENZOS.map((g) => (
            <button key={g.id} type="button" title={g.desc} onClick={() => st.setModoLienzo(g.id)}
                    className={`rounded-[2px] px-1.5 py-[2px] font-semibold tracking-tight transition-colors ${st.modoLienzo === g.id ? "bg-[var(--sb-brand)] text-white" : "text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)] hover:text-[var(--sb-text)]"}`}>
              {g.et}
            </button>
          ))}
        </div>}
      </div>
      {/* Divisor: arrastrar para dar más alto al dibujo o a las tablas */}
      <div className="h-[5px] shrink-0 cursor-row-resize border-y border-[var(--sb-border)] bg-[var(--sb-panel)] hover:bg-[var(--sb-hover-ui)]" title="Arrastre para cambiar el alto"
           onPointerDown={(e) => {
             const y0 = e.clientY, a0 = altoDibujo;
             const mover = (ev: PointerEvent) => setAlto(Math.max(minDibujo, Math.min(h - 120, a0 + ev.clientY - y0)));
             const soltar = () => { window.removeEventListener("pointermove", mover); window.removeEventListener("pointerup", soltar); };
             window.addEventListener("pointermove", mover); window.addEventListener("pointerup", soltar);
           }} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex h-[22px] shrink-0 items-center gap-[2px] border-b border-[var(--sb-border)] px-2 text-[10px]">
          {direcciones.map((q) => (
            <button key={q} type="button" onClick={() => aDireccion(q)}
                    className={`h-[18px] rounded-[3px] px-2 font-semibold ${q === d ? "bg-[var(--sb-brand)] text-white" : "text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>
              Dirección {q}
            </button>
          ))}
        </div>
        <div className="sb-sin-barra flex h-[22px] shrink-0 items-end gap-[2px] overflow-x-auto whitespace-nowrap border-b border-[var(--sb-border)] bg-[var(--sb-panel)] pl-2 text-[10px]">
          {PESTANAS.map((p) => (
            <button key={p} type="button" onClick={() => st.setPestana(p)}
                    className={`h-[19px] shrink-0 rounded-t-[3px] border border-b-0 px-2 ${st.pestana === p ? "border-[var(--sb-border)] bg-[var(--sb-bg)]" : "border-transparent text-[var(--sb-text-dim)] hover:bg-[var(--sb-hover-ui)]"}`}>
              {NOMBRE_PESTANA_ALB[p]}
            </button>
          ))}
          <div className="flex-1" />
          {muro.piso === 1 && st.pestana === "muros" && <AlturaPrimerPiso />}
          {(() => {
            // Estado como en columnas y placas; clic: la pestaña donde se ve lo que falla
            const e = estadoMuro(muro, r.config.zona_1), confinamiento = muro.cumple_espesor && muro.cumple_axial && muro.cumple_fisuracion && !muro.cumple;
            return (
              <button type="button" title={e.detalle || undefined} onClick={() => st.setPestana(confinamiento ? "confinamiento" : "muros")}
                      className={`mb-[3px] mr-2 shrink-0 font-semibold hover:underline ${muro.cumple ? "text-[var(--sb-ok)]" : "text-[var(--sb-fail)]"}`}>
                {e.texto}
              </button>
            );
          })()}
        </div>
        {/* Un solo desplazamiento para la tabla: la barra horizontal queda siempre al pie del panel, a la vista */}
        <div className="sb-scroll relative min-h-0 flex-1 overflow-auto [&_.sb-tabla-alb]:max-w-none [&_.sb-tabla-alb]:overflow-visible">
          {st.calculando && <Cargando texto="Diseñando…" retraso={250} sobre />}
          <div ref={contenido} className="w-fit min-w-full">
          {st.pestana === "muros" && <div>{titulo(`Muros en ${d} · ${muro.nivel}`)}<TablaMurosAlb res={r} nivel={muro.nivel} direccion={d} activo={muro.id} alElegir={elegir} /></div>}
          {st.pestana === "confinamiento" && <div>{titulo(`Columnas de confinamiento y vigas soleras en ${d} · ${muro.nivel}`)}<TablaConfinamientoAlb res={r} nivel={muro.nivel} direccion={d} activo={muro.id} alElegir={elegir} alClasificar={clasificar} /></div>}
          {st.pestana === "densidad" && (
            // Tres columnas a lo ancho: densidad, resistencia al corte y los tipos de columnas y soleras (uno bajo el otro)
            <div className="flex flex-wrap items-start gap-x-8 gap-y-3 px-3 pb-3 pt-2 [&>*]:min-w-fit [&>*]:flex-1">
              <TablaDensidadAlb res={r} direccion={d} />
              <TablaResistenciaAlb res={r} direccion={d} titulo={`Resistencia al corte del edificio en ${d}`} />
              <TablaTiposAlb res={r} direccion={d} apiladas />
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Altura libre de todos los muros del primer piso (sobre el sobrecimiento): el modelo suele empotrarse en la zapata y
 *  su primer entrepiso es más alto que el muro (t ≥ h/20). Vacío: la del modelo; el ajuste de cada muro (su panel) manda. */
function AlturaPrimerPiso() {
  const hp = useAlbanileriaStore((s) => s.config.h_primer_piso ?? 0);
  const setConfig = useAlbanileriaStore((s) => s.setConfig);
  return (
    <label className="mb-[3px] mr-3 flex shrink-0 items-center gap-1 text-[var(--sb-text-dim)]" title="Altura libre de los muros del 1er piso (vacío: la del modelo)">
      h 1er piso
      <input key={hp} className={`sb-input h-[17px] w-[52px] px-1 text-right text-[10px] ${hp ? "font-semibold text-[var(--sb-text)]" : ""}`}
             defaultValue={hp ? hp.toFixed(2) : ""} placeholder="modelo"
             onBlur={(e) => { const x = parseFloat(e.target.value); const v = Number.isFinite(x) && x > 0 ? x : 0; if (Math.abs(v - hp) > 1e-9) setConfig({ h_primer_piso: v }); }}
             onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      m
    </label>
  );
}

/** Lo que se puede fijar a mano del muro activo; vacío, vuelve al valor del modelo. */
function PanelMuroAlb({ muro }: { muro: MuroAlb }) {
  const ajuste = useAlbanileriaStore((s) => s.ajustes[muro.id]);
  const ajustar = useAlbanileriaStore((s) => s.ajustar);
  const dim = "text-[var(--sb-text-dim)]";
  const num = (k: keyof AjusteMuroAlb, v: number, unidad: string, titulo: string, decimales = 2) => (
    // Cada dato con su unidad en un bloque: al pasar de renglón no se separan
    <span className="mr-2 inline-flex items-center gap-x-1 last:mr-0">
      <span className={dim} title={titulo}>{k}</span>
      <input key={`${muro.id}${k}${v}`} className={`sb-input h-[18px] w-[46px] shrink-0 px-1 text-right text-[10.5px] ${ajuste?.[k] != null ? "font-semibold" : ""}`}
             defaultValue={decimales ? v.toFixed(decimales) : v}
             onBlur={(e) => { const x = parseFloat(e.target.value); if (Number.isFinite(x) && x > 0 && Math.abs(x - v) > 1e-9) ajustar(muro.id, { [k]: x }); }}
             onDoubleClick={() => ajustar(muro.id, { [k]: 0 })}
             onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      {unidad && <span className={dim}>{unidad}</span>}
    </span>
  );
  return (
    // Con el panel angosto pasa a un segundo renglón: desplazada en horizontal cortaba Lm sin que se notara
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-1 gap-y-[3px] whitespace-nowrap border-b border-[var(--sb-border)] bg-[var(--sb-panel)] px-2 py-[2px] text-[10.5px]"
         title="En negrita, lo fijado a mano; doble clic lo devuelve al valor del modelo">
      {num("L", muro.L, "m", "Longitud total, con sus columnas")}
      {num("t", muro.t, "m", "Espesor efectivo")}
      {num("h", muro.h, "m", "Altura libre")}
      {num("Nc", muro.Nc, "", "Columnas de confinamiento", 0)}
      {num("Lm", muro.Lm, "m", "Paño mayor")}
    </div>
  );
}

/** Barra inferior, como la de columnas: los muros del nivel activo con su estado (el nivel se cambia en la planta) y
 *  anterior / siguiente; diseñar, memoria y parámetros están en la barra superior. */
export function BarraAlbanileria() {
  const { r, muro } = useAlbanileria();
  const st = useAlbanileriaStore(useShallow((q) => ({ setMuroActivo: q.setMuroActivo })));
  const muros = murosDe(r).filter((m) => m.nivel === muro?.nivel);
  const mover = (d: 1 | -1) => {
    const sig = muros[(muros.findIndex((m) => m.id === muro?.id) + d + muros.length) % muros.length];
    if (sig) st.setMuroActivo(sig.id);
  };
  const zona1 = !!r?.config.zona_1;
  return (
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      <select className="sb-input h-[18px] w-[150px] shrink-0 text-[10.5px]" value={muro?.id ?? ""} onChange={(e) => st.setMuroActivo(e.target.value)}>
        {muros.map((m) => <option key={m.id} value={m.id}>{m.label} · {m.nivel}   {m.cumple ? "OK" : "✕"} {estadoMuro(m, zona1).dc.toFixed(2)}</option>)}
      </select>
      <BotonHerramienta titulo="Muro anterior" onClick={() => mover(-1)}><ChevronLeft size={12} /></BotonHerramienta>
      <BotonHerramienta titulo="Muro siguiente" onClick={() => mover(1)}><ChevronRight size={12} /></BotonHerramienta>
      {muro && (
        <span className="ml-1 text-[10px] text-[var(--sb-text-dim)]">
          Vm = {fmt2(muro.Vm)} tonf · Vu = {fmt2(muro.Vu)} tonf · {muro.agrietado ? "agrietado" : "no agrietado"}
          {muro.refuerzo_horizontal.requerido ? ` · ${muro.refuerzo_horizontal.texto}` : ""}
        </span>
      )}
    </div>
  );
}
