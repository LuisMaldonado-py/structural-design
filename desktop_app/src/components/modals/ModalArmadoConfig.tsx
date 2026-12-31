import { Info } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { useBeamStore } from "../../store/useBeamStore";
import { FUNCIONES } from "../../lib/funciones";
import { amplificaAlbanileria, diametrosVigaPorSistema, rAutomatico, sistemaMixto } from "../../lib/sistemaProyecto";
import { sistemasEspeciales } from "../../lib/sistemaViga";
import type { ConfigProyecto, ConfiguracionArmado, SistemaEstructural } from "../../types/beamDTO";
import { Tex } from "./piezasMemoria";
import { InfoTip, Seccion, VentanaModal } from "./VentanaModal";

const SISTEMAS: { valor: SistemaEstructural; texto: string }[] = [
  { valor: "porticos", texto: "Pórticos o dual tipo II" },
  { valor: "muros", texto: "Muros o dual tipo I" },
  ...(FUNCIONES.albanileria ? [{ valor: "albanileria" as const, texto: "Albañilería confinada" }] : []),
];

/** R de la dirección: vacío = R₀ del sistema (en gris); lo escrito manda. */
function CampoR({ valor, auto, onCambio }: { valor?: number | null; auto: number; onCambio: (v: number | null) => void }) {
  return (
    <label className="flex items-center gap-1" title="R de la E.030 (R₀·Ia·Ip). Vacío: R₀ del sistema">
      <span className="text-[var(--sb-text-dim)]">R</span>
      <input className="sb-input w-[38px] px-1 text-right font-mono" placeholder={String(auto)} defaultValue={valor ?? ""} key={`${valor ?? ""}`}
             onBlur={(e) => { const v = Number(e.target.value.replace(",", ".")); onCambio(e.target.value.trim() && v > 0 ? v : null); }} />
    </label>
  );
}

function Fila({ etiqueta, children, ancho = 70 }: { etiqueta: ReactNode; children: ReactNode; ancho?: number }) {
  return (
    <div className="mb-1.5 flex items-center gap-2">
      <span style={{ width: ancho }} className="shrink-0 text-[11px] text-[var(--sb-text)]">{etiqueta}</span>
      {children}
    </div>
  );
}

function Num({ valor, onCambio, ancho = 70, deshabilitado = false, paso = 1 }: { valor: number; onCambio: (v: number) => void; ancho?: number; deshabilitado?: boolean; paso?: number }) {
  return (
    <input type="number" step={paso} disabled={deshabilitado} className="sb-input sb-sin-flechas text-center" style={{ width: ancho }} value={valor}
           onChange={(e) => onCambio(parseFloat(e.target.value) || 0)} />
  );
}

function Checks({ opciones, valores, onCambio }: { opciones: string[]; valores: string[]; onCambio: (v: string[]) => void }) {
  return (
    <div className="flex items-center gap-4">
      {opciones.map((d) => (
        <label key={d} className="flex w-[44px] items-center gap-1.5 text-[11px]">
          <input type="checkbox" className="sb-check" checked={valores.includes(d)}
                 onChange={(e) => onCambio(e.target.checked ? [...valores, d] : valores.filter((x) => x !== d))} />
          {d}
        </label>
      ))}
    </div>
  );
}

/** Opción de norma con su círculo de información: dice qué se está eligiendo. */
function OpcionNorma({ etiqueta, marcada, onCambio, lineas, deshabilitada = false }: { etiqueta: string; marcada: boolean; onCambio: (v: boolean) => void; lineas: string[]; deshabilitada?: boolean }) {
  return (
    <div className="flex items-center gap-1">
      <label className={`flex items-center gap-1.5 text-[11px] ${deshabilitada ? "text-[var(--sb-text-dim)]" : "cursor-pointer"}`}>
        <input type="checkbox" className="sb-check" checked={marcada} disabled={deshabilitada} onChange={(e) => onCambio(e.target.checked)} />
        {etiqueta}
      </label>
      <InfoTip texto={lineas.join("\n")} />
    </div>
  );
}

export function ModalArmadoConfig() {
  const config = useBeamStore((s) => s.config);
  const aplicar = useBeamStore((s) => s.aplicarConfig);
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const setColorArea = useBeamStore((s) => s.setColorArea);
  const [c, setC] = useState<ConfigProyecto>(structuredClone(config));
  const a = c.armado;
  const setA = (p: Partial<ConfiguracionArmado>) => setC({ ...c, armado: { ...a, ...p } });
  const valido = a.diametros_corridas.length > 0 && a.diametros_bastones.length > 0 && a.diametros_estribos.length > 0;
  const [ayudaVc, setAyudaVc] = useState(false);
  const cerrarAyuda = useCallback(() => setAyudaVc(false), []);
  // Al cambiar el sistema se proponen sus diámetros (se pueden cambiar antes de «OK»)
  const setSistema = (p: Pick<ConfigProyecto, "sistema_x"> | Pick<ConfigProyecto, "sistema_y">) => {
    const n = { ...c, ...p };
    setC({ ...n, armado: { ...n.armado, ...diametrosVigaPorSistema(n) } });
  };
  const edificio = useBeamStore((s) => s.edificio);
  const niveles = [...(edificio?.niveles ?? [])].sort((x, y) => y.z - x.z);
  const nGravedad = Object.keys(sistemasEspeciales(c, edificio)).length;

  return (
    <>
    <VentanaModal titulo="Parámetros de diseño" ancho={800} onCerrar={cerrar} maximizable={false} minimizable={false}
                  pie={<><span className="flex-1 text-[10px] text-[var(--sb-fail)]">{valido ? "" : "Seleccione al menos un diámetro por fila."}</span>
                    <button type="button" className="sb-btn w-[84px]" disabled={!valido} onClick={() => {
                      // Al cambiar el sistema, los muros toman su color (albañilería o concreto); en Ver > Colores se puede cambiar a mano
                      if (c.sistema_x !== config.sistema_x || c.sistema_y !== config.sistema_y) {
                        setColorArea(c.sistema_x === "albanileria" || c.sistema_y === "albanileria" ? "albanileria" : "concreto");
                      }
                      void aplicar(c);
                    }}>OK</button></>}>
      <div className="grid grid-cols-2 gap-6 px-3 pb-2 pt-3">
        <div>
          <Seccion titulo="Norma de diseño">
            <div className="flex items-center gap-2.5">
              {/* La E.060 se elige una sola: marcar una desmarca la otra y no se puede quedar sin ninguna */}
              <OpcionNorma etiqueta="E.060 (2009)" marcada={a.norma_e060 === "2009"} onCambio={() => setA({ norma_e060: "2009" })} lineas={[
                "Norma vigente. Separación de estribos en la zona de confinamiento de vigas:",
                "• Muros o dual I (21.4.4.4): d/4, sin necesidad de bajar de 15 cm; 10 db; 24 de; 30 cm.",
                "• Pórticos o dual II (21.5.3.2): d/4; 8 db; 24 de; 30 cm.",
              ]} />
              <OpcionNorma etiqueta="E.060 (2026)" marcada={a.norma_e060 === "2019"} onCambio={() => setA({ norma_e060: "2019" })} deshabilitada={!FUNCIONES.proyectoE060} lineas={[
                "Aún no disponible.",
              ]} />
              <OpcionNorma etiqueta="Criterios ACI 318" marcada={a.criterios_aci} onCambio={(v) => setA({ criterios_aci: v })} lineas={[
                "Se suman a la E.060 elegida. Solo estos criterios:",
                "• As mínimo: máx(0.7√f'c, 14)·b·d/fy. Sin marcar (E.060): máx(0.7√f'c·b·d/fy, As de 1.2·Mcr).",
                "• Estribos con Vu ≤ ϕVc/2: s = mín(16 db, 48 de, b).",
              ]} />
            </div>
          </Seccion>

          <Seccion titulo="Sistema estructural (también define el color de los muros)">
            <Fila etiqueta="Dirección X">
              <select className="sb-input w-[200px]" value={c.sistema_x} onChange={(e) => setSistema({ sistema_x: e.target.value as SistemaEstructural })}>
                {SISTEMAS.map((s) => <option key={s.valor} value={s.valor}>{s.texto}</option>)}
              </select>
              <CampoR valor={c.R_x} auto={rAutomatico(c.sistema_x)} onCambio={(v) => setC({ ...c, R_x: v })} />
            </Fila>
            <Fila etiqueta="Dirección Y">
              <select className="sb-input w-[200px]" value={c.sistema_y} onChange={(e) => setSistema({ sistema_y: e.target.value as SistemaEstructural })}>
                {SISTEMAS.map((s) => <option key={s.valor} value={s.valor}>{s.texto}</option>)}
              </select>
              <CampoR valor={c.R_y} auto={rAutomatico(c.sistema_y)} onCambio={(v) => setC({ ...c, R_y: v })} />
            </Fila>
            <label className="mb-1.5 flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" className="sb-check" checked={c.irregular === true} onChange={(e) => setC({ ...c, irregular: e.target.checked })} />
              Estructura irregular
            </label>
            {sistemaMixto(c) && (
              <label className="flex items-center gap-1.5 text-[11px]">
                <input type="checkbox" className="sb-check" checked={amplificaAlbanileria(c)} onChange={(e) => setC({ ...c, amplificar_albanileria: e.target.checked })} />
                Momentos × 1.25 en las vigas de albañilería (sistema mixto)
                <InfoTip texto="Criterio del proyecto, no de la norma: las vigas peraltadas que trabajan a flexión en la dirección de albañilería se diseñan con sus momentos × 1.25, para que no fluyan antes que los muros. Las soleras no: trabajan a tracción con el muro (E.070)." />
              </label>
            )}
          </Seccion>

          <Seccion titulo="Vigas solo por gravedad (sin requisitos sísmicos del cap. 21)">
            <Fila etiqueta="Hasta el nivel" ancho={86}>
              <select className="sb-input w-[184px]" value={c.nivel_gravedad ?? ""}
                      onChange={(e) => setC({ ...c, nivel_gravedad: e.target.value || null })}>
                <option value="">Ninguno (todas sísmicas)</option>
                {niveles.map((n) => <option key={n.nombre} value={n.nombre}>{n.nombre} y los de abajo</option>)}
              </select>
              <InfoTip texto={[
                "Sótanos bajo la base sísmica: sus vigas se diseñan con los caps. 10, 11 y 12, sin el cap. 21.",
                "• Cortante: el del análisis, sin cortante por capacidad (Mpr) ni zona de confinamiento 2h.",
                "• Flexión: ρmáx = 0.75ρb y sin M⁺ ≥ M⁻/2 (o /3) ni el cuarto del mayor momento en toda la viga.",
                "Las fuerzas siguen siendo las de todas las combinaciones (sismo incluido): solo cambia el detallado.",
                "Elige el nivel donde termina el sótano, no el de la base: el diafragma de la base sí transfiere sismo.",
              ].join("\n")} />
            </Fila>
            <p className="mt-1 text-[10px] text-[var(--sb-text-dim)]">
              {nGravedad} de {edificio?.vigas.length ?? 0} pórticos quedan solo por gravedad. En el detallado de cada pórtico se puede cambiar a mano.
            </p>
          </Seccion>

          <Seccion titulo="Diámetros">
            <Fila etiqueta="Corridas"><Checks opciones={['1/2"', '5/8"', '3/4"', '1"']} valores={a.diametros_corridas} onCambio={(v) => setA({ diametros_corridas: v })} /></Fila>
            <Fila etiqueta="Bastones"><Checks opciones={['1/2"', '5/8"', '3/4"', '1"']} valores={a.diametros_bastones} onCambio={(v) => setA({ diametros_bastones: v })} /></Fila>
            <Fila etiqueta="Estribos"><Checks opciones={["8mm", '3/8"', '1/2"']} valores={a.diametros_estribos} onCambio={(v) => setA({ diametros_estribos: v })} /></Fila>
          </Seccion>

        </div>

        <div>
          <Seccion titulo="Corte de bastones">
            <div className="flex items-center gap-2 text-[11px]">
              <span className="w-[44px] shrink-0">Anclar</span>
              <span className="flex-1 leading-[13px]">Llevar el bastón al apoyo con gancho si queda a menos de</span>
              <Num valor={Math.round(a.distancia_minima_extender_gancho * 100)} ancho={52} onCambio={(v) => setA({ distancia_minima_extender_gancho: v / 100 })} />
              <span className="text-[var(--sb-text-dim)]">cm</span>
              <InfoTip texto="Si el bastón termina más cerca que este valor de la cara de un apoyo, se lleva al apoyo y se ancla (gancho en columna extrema, Ld recto en placa si cabe, o pasa el apoyo interior). Un valor de 0: nunca." />
            </div>
            <div className="mt-1.5 flex items-center gap-2 text-[11px]">
              <span className="w-[44px] shrink-0">Unir</span>
              <span className="flex-1 leading-[13px]">Correr de largo dos barras iguales si sus puntas quedan a menos de</span>
              <Num valor={Math.round((a.distancia_unir_barras ?? 0.5) * 100)} ancho={52} onCambio={(v) => setA({ distancia_unir_barras: v / 100 })} />
              <span className="text-[var(--sb-text-dim)]">cm</span>
              <InfoTip texto="Mismo diámetro: la corrida anclada a cada lado de una placa interior y dos bastones que casi se tocan van como una sola barra; con distinta cantidad, la cantidad común va de corrido. Los que se cruzan, siempre. Un valor de 0: solo los que se cruzan." />
            </div>
          </Seccion>

          <Seccion titulo="Peralte efectivo d">
            <Fila etiqueta="Criterio" ancho={70}>
              <select className="sb-input w-[230px]" value={a.metodo_peralte_d} onChange={(e) => setA({ metodo_peralte_d: e.target.value as ConfiguracionArmado["metodo_peralte_d"] })}>
                <option value="practico">Práctico: h menos un valor fijo</option>
                <option value="automatico_exacto">Automático: al centroide del acero</option>
              </select>
            </Fila>
            <div className="ml-[78px] flex items-center gap-1.5 text-[11px]">
              <span className="w-[92px] whitespace-nowrap text-right">Una capa: d = h −</span><Num valor={a.d_practico_1capa} ancho={52} paso={0.5} deshabilitado={a.metodo_peralte_d !== "practico"} onCambio={(v) => setA({ d_practico_1capa: v })} />
              <span className="text-[var(--sb-text-dim)]">cm</span>
            </div>
            <div className="ml-[78px] mt-1.5 flex items-center gap-1.5 text-[11px]">
              <span className="w-[92px] whitespace-nowrap text-right">Dos capas: d = h −</span><Num valor={a.d_practico_2capas} ancho={52} paso={0.5} deshabilitado={a.metodo_peralte_d !== "practico"} onCambio={(v) => setA({ d_practico_2capas: v })} />
              <span className="text-[var(--sb-text-dim)]">cm</span>
            </div>
          </Seccion>

          <Seccion titulo="Cortante">
            <Fila etiqueta="Mpr del cortante" ancho={100}>
              <select className="sb-input w-[150px]" value={a.mpr_por_fy ? "fy" : "Mn"} onChange={(e) => setA({ mpr_por_fy: e.target.value === "fy" })}>
                <option value="Mn">1.25·Mn (E.060)</option>
                <option value="fy">Con 1.25·fy y ϕ = 1</option>
              </select>
              <InfoTip texto="Solo en pórticos y dual II. E.060 21.5.4.1: Mpr = 1.25·Mn. La otra opción recalcula el bloque de compresión con fs = 1.25·fy y ϕ = 1. En muros y dual I se usa Mn." />
            </Fila>
            <label className="flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" className="sb-check" checked={a.formula_vc === "detallada"} onChange={(e) => setA({ formula_vc: e.target.checked ? "detallada" : "simplificada" })} />
              Vc por el método detallado (E.060 11.3.2.1)
              <button type="button" title="Resistencia a cortante del concreto" className="inline-flex cursor-help text-[var(--sb-text-dim)] hover:text-[var(--sb-brand)]"
                      onClick={() => setAyudaVc(true)}><Info size={12} /></button>
            </label>
            <label className="mt-1.5 flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" className="sb-check" checked={a.verificar_pandeo_estribos_16db !== false} onChange={(e) => setA({ verificar_pandeo_estribos_16db: e.target.checked })} />
              Verificar s ≤ 16 db de los estribos cuando se usa A's
              <InfoTip texto="E.060 7.10.5.2: si el acero en compresión (A's) se considera en la resistencia, los estribos lo arriostran con s ≤ 16 db de la barra longitudinal. Solo se verifica con «Considerar A's» activado." />
            </label>
          </Seccion>

          <Seccion titulo="Acero mínimo por flexión">
            <label className="flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" className="sb-check" checked={a.regla_4_3 !== false} onChange={(e) => setA({ regla_4_3: e.target.checked })} />
              Regla 4/3·As req también en vigas sísmicas
              <InfoTip texto={[
                "E.060 10.5.3: si el As requerido es menor que el As mínimo, basta colocar 4/3 del As requerido (el menor de los dos).",
                "En vigas por gravedad se aplica siempre. En vigas sísmicas la E.060 no la admite (21.4.4.1 y 21.5.2.1): marcada, se aplica igual; sin marcar, rige el As mínimo.",
              ].join("\n")} />
            </label>
          </Seccion>
        </div>
      </div>
    </VentanaModal>
    {ayudaVc && (
      <VentanaModal titulo="Resistencia a cortante del concreto" ancho={560} onCerrar={cerrarAyuda} maximizable={false} minimizable={false}
                    pie={<><div className="flex-1" /><button type="button" className="sb-btn w-[84px]" onClick={cerrarAyuda}>Aceptar</button></>}>
        <div className="flex gap-3 px-4 pb-1 pt-3 text-[11px] leading-[16px]">
          <Info size={22} strokeWidth={1.4} className="shrink-0 text-[var(--sb-text-dim)]" />
          <div className="flex flex-1 flex-col gap-2">
            <p>Sin marcar, método simplificado (E.060 11.3.1.1):</p>
            <Tex bloque f={String.raw`V_c = 0.53\,\sqrt{f'_c}\;b_w\,d`} />
            <p>Marcado, método detallado (E.060 11.3.2.1), en cada sección con su <Tex f="V_u" /> y <Tex f="M_u" /> simultáneos:</p>
            <Tex bloque f={String.raw`V_c = \left(0.5\,\sqrt{f'_c} + 176\,\rho_w\,\frac{V_u\,d}{M_u}\right) b_w\,d \;\le\; 0.93\,\sqrt{f'_c}\;b_w\,d`} />
            <Tex bloque f={String.raw`\frac{V_u\,d}{M_u} \le 1, \qquad \rho_w = \frac{A_s}{b_w\,d}`} />
            <p className="text-[var(--sb-text-dim)]"><Tex f="f'_c" /> en kgf/cm², <Tex f="b_w" /> y <Tex f="d" /> en cm; <Tex f="V_c" /> en kgf.</p>
          </div>
        </div>
      </VentanaModal>
    )}
    </>
  );
}
