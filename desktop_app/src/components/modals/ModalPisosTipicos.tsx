import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { claveGrupo, mismaGeometria, useBeamStore } from "../../store/useBeamStore";
import type { Edificio, VigaEdificio } from "../../types/beamDTO";
import { VentanaModal } from "./VentanaModal";
import { gruposEtabs, pisoMaestro } from "../../lib/pisosEtabs";

const GRUPOS = ["Independiente", "Típico 1", "Típico 2", "Típico 3", "Típico 4", "Típico 5"];

function SelectorGrupo({ valor, onCambio, propuesto = false }: { valor: string; onCambio: (v: string) => void; propuesto?: boolean }) {
  return (
    <div className="relative">
      <select className={`sb-input w-[118px] appearance-none pr-5${propuesto ? " !text-[var(--sb-text-dim)]" : ""}`} value={valor} onChange={(e) => onCambio(e.target.value)}>
        {GRUPOS.map((g) => <option key={g}>{g}</option>)}
      </select>
      <ChevronDown size={10} className="pointer-events-none absolute right-1.5 top-[6px] text-[var(--sb-text-dim)]" />
    </div>
  );
}

/**
 * Detecta niveles típicos: mismos pórticos por eje, con la misma geometría y momentos máximos dentro de ±15 %.
 * La azotea queda aparte porque sus cargas no son las de un piso típico.
 */
function detectarPisos(ed: Edificio): Record<string, string> {
  const firma = (nivel: string) => new Map(ed.vigas.filter((v) => v.nivel === nivel).map((v) => [`${v.direccion}|${v.eje}`, v]));
  const maxM = (v: VigaEdificio) => Math.max(...v.viga.tramos.flatMap((t) => [...t.Mmax, ...t.Mmin].map(Math.abs)));
  const parecidos = (a: Map<string, VigaEdificio>, b: Map<string, VigaEdificio>) => a.size > 0 && a.size === b.size && [...a].every(([k, va]) => {
    const vb = b.get(k);
    return !!vb && mismaGeometria(va, vb) && Math.abs(maxM(va) - maxM(vb)) <= 0.15 * Math.max(maxM(va), maxM(vb));
  });
  const res: Record<string, string> = {};
  let grupo = 0;
  const niveles = ed.niveles.map((n) => n.nombre);
  niveles.slice(0, -1).forEach((n, i) => {
    if (res[n]) return;
    const f = firma(n);
    const similares = niveles.slice(i + 1, -1).filter((m) => !res[m] && parecidos(f, firma(m)));
    if (similares.length) {
      grupo += 1;
      [n, ...similares].forEach((m) => { res[m] = `Típico ${grupo}`; });
    }
  });
  return res;
}

/** Pórticos que el usuario puso en un grupo pero no se diseñan con los del piso maestro porque su geometría difiere. */
function fueraDeGrupo(ed: Edificio, gp: Record<string, string>, ge: Record<string, string>): string[] {
  const enGrupo = (v: VigaEdificio) => (gp[v.nivel] && gp[v.nivel] !== "Independiente") || (ge[v.eje] && ge[v.eje] !== "Independiente");
  return ed.vigas.filter((v) => {
    if (!enGrupo(v)) return false;
    const k = claveGrupo(v, gp, ge), maestro = pisoMaestro(ed, gp, v.nivel), iguales = ed.vigas.filter((x) => x !== v && claveGrupo(x, gp, ge) === k && mismaGeometria(v, x));
    return !iguales.length || (v.nivel !== maestro && !iguales.some((x) => x.nivel === maestro));
  }).map((v) => v.label);
}

export function ModalPisosTipicos() {
  const ed = useBeamStore((s) => s.edificio);
  const gp0 = useBeamStore((s) => s.gruposPisos);
  const ge0 = useBeamStore((s) => s.gruposEjes);
  const aplicar = useBeamStore((s) => s.aplicarGrupos);
  const cerrar = useBeamStore((s) => s.cerrarModal);
  // Sin pisos típicos elegidos, se proponen los de ETABS, en gris (se aplican solo al aceptar)
  const etabs = useMemo(() => (ed ? gruposEtabs(ed) : {}), [ed]), propuesta = Object.keys(gp0).length ? null : etabs;
  const [gp, setGp] = useState<Record<string, string>>(propuesta ?? gp0);
  const [ge, setGe] = useState<Record<string, string>>({ ...ge0 });
  const ejes = useMemo(() => {
    if (!ed) return [];
    const m = new Map<string, { niveles: Set<string>; n: number }>();
    ed.vigas.forEach((v) => {
      const k = v.eje;
      const it = m.get(k) ?? { niveles: new Set<string>(), n: 0 };
      it.niveles.add(v.nivel);
      it.n += 1;
      m.set(k, it);
    });
    return [...m.entries()];
  }, [ed]);
  if (!ed) return null;
  const hayPisos = Object.values(gp).some((g) => g !== "Independiente");
  const hayEjes = Object.values(ge).some((g) => g !== "Independiente");
  const sueltos = fueraDeGrupo(ed, gp, ge);

  return (
    <VentanaModal titulo="Pisos y ejes típicos" ancho={510} onCerrar={cerrar} maximizable={false} minimizable={false}
                  pie={<>
                    <button type="button" className="sb-btn" disabled={!Object.keys(etabs).length} onClick={() => setGp(etabs)}
                            title={Object.keys(etabs).length ? "Pisos similares definidos en ETABS (Story Data)" : "El modelo no trae pisos similares de ETABS: reimpórtelo"}>Copiar de ETABS</button>
                    <button type="button" className="sb-btn" onClick={() => setGp(detectarPisos(ed))}>Detectar</button>
                    <button type="button" className="sb-btn" onClick={() => { setGp(Object.fromEntries(ed.niveles.map((n) => [n.nombre, "Independiente"]))); setGe({}); }}>Todo aparte</button>
                    <div className="flex-1" />
                    <button type="button" className="sb-btn w-[76px]" onClick={() => void aplicar(gp, ge)}>Aceptar</button>
                    <button type="button" className="sb-btn w-[76px]" onClick={cerrar}>Cancelar</button>
                  </>}>
      <div className="px-3 pt-1 text-[11px]">
        <div className="font-semibold">Pisos típicos</div>
        <div className="mb-1.5 text-[10.5px] text-[var(--sb-text-dim)]">Niveles del mismo grupo: un diseño con la envolvente de todos.</div>
        <div className="border border-[var(--sb-border)]">
          {[...ed.niveles].reverse().map((n) => (
            <div key={n.nombre} className="flex h-[24px] items-center px-1.5">
              <span className="w-[60px]">{n.nombre}</span>
              <span className="w-[86px] text-[var(--sb-text-dim)]">Z = {n.z.toFixed(2)} m</span>
              <span className="flex-1 text-[var(--sb-text-dim)]">{ed.vigas.filter((v) => v.nivel === n.nombre).length} pórticos</span>
              <SelectorGrupo valor={gp[n.nombre] ?? "Independiente"} propuesto={gp === propuesta} onCambio={(v) => setGp({ ...gp, [n.nombre]: v })} />
            </div>
          ))}
        </div>
        <div className="mb-3 mt-1 text-[10.5px] text-[var(--sb-text-dim)]">{hayPisos ? "Grupos definidos: se diseñará con la envolvente máxima del grupo." : "Sin pisos típicos."}</div>

        <div className="font-semibold">Ejes típicos</div>
        <div className="mb-1.5 text-[10.5px] text-[var(--sb-text-dim)]">Ejes del mismo grupo: un diseño con la envolvente de todos.</div>
        <div className="sb-scroll max-h-[160px] overflow-y-auto border border-[var(--sb-border)]">
          {ejes.map(([eje, it]) => (
            <div key={eje} className="flex h-[24px] items-center px-1.5">
              <span className="w-[60px]">Eje {eje}</span>
              <span className="w-[86px] text-[var(--sb-text-dim)]">{it.niveles.size} niveles</span>
              <span className="flex-1 text-[var(--sb-text-dim)]">{it.n} pórticos</span>
              <SelectorGrupo valor={ge[eje] ?? "Independiente"} onCambio={(v) => setGe({ ...ge, [eje]: v })} />
            </div>
          ))}
        </div>
        <div className="mt-1 text-[10.5px] text-[var(--sb-text-dim)]">{hayEjes ? "Ejes agrupados (misma geometría requerida)." : "Sin ejes típicos."}</div>
        {sueltos.length > 0 && (
          <p className="mt-1.5 rounded-[3px] border border-[var(--sb-label-orange)] px-2 py-1 text-[10.5px] text-[var(--sb-label-orange)]">
            Se diseñan aparte por tener otra geometría, sección o material: {sueltos.slice(0, 6).join(", ")}{sueltos.length > 6 ? ` y ${sueltos.length - 6} más` : ""}.
          </p>
        )}
      </div>
    </VentanaModal>
  );
}
