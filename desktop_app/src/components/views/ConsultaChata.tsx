// Consulta de una viga chata o de borde en la vista «Armado» de losas: sus fuerzas (Mu, Vu de la envolvente) y el armado
// que piden: 2Ø1/2" corridas por cara con sus bastones y los estribos por zonas. Solo informativo: ni la memoria ni el
// plano lo llevan.
import { useState } from "react";
import { X } from "lucide-react";
import { fmt2, formatoCota, seccionTxt } from "../../lib/geometria";
import { posicionesEstribos } from "../../lib/losas3d";
import type { DetalleLosa, DisenoChata, ResultadoFranja, SitioChata } from "../../types/losaDTO";
import { VentanaFlotante } from "../ui/VentanaFlotante";
import { GraficoArmado, GraficoCortantes, GraficoMomentos, altoArmado } from "./graficosLosa";

/** «VCH (.25x.20)» / «VB (.15x.20)», como en la planta y el plano. */
export const nombreChata = (q: DetalleLosa): string => `${q.tipo === "viga_chata" ? "VCH" : "VB"} (${seccionTxt(q.b, q.h)})`;

/** Armado en la planta de «Armado»: las corridas y el estribo del tramo, «4Ø1/2", □Ø3/8"@.15» (las dos caras
 *  iguales) o cada cara con la suya. Los bastones y las zonas de estribos, en la consulta. */
export function armadoChata(dz: DisenoChata): string {
  const { sup, inf } = dz.armado;
  const barras = sup === inf ? sup.replace(/(\d+)Ø/g, (_, n: string) => `${2 * Number(n)}Ø`) : `${sup} sup., ${inf} inf.`;
  return dz.cortante.texto === "—" ? barras : `${barras}, □Ø${dz.cortante.estribo}@${formatoCota(dz.cortante.s)}`;
}

/** La chata como un tramo de franja: la misma elevación del armado y los mismos diagramas que las franjas. */
function comoFranja(id: string, dz: DisenoChata): ResultadoFranja {
  const [a, b] = dz.caras;
  return {
    id, direccion: "X", c: 0, ancho: dz.b, s0: a, s1: b, tipo: "maciza", automatica: false, unidad: 1, banda: [0, 0],
    apoyos: dz.apoyos.map((q, i) => ({ ...q, tipo: "viga" as const, id: `${i}`, h: 0 })),
    tramos: [{
      k: 0, tipo: dz.apoyos.length === 1 ? (dz.apoyos[0].s1 <= a + 1e-6 ? "volado_der" : "volado_izq") : "interior", a, b, ln: b - a, izq: null, der: null, seccion: "", h: dz.h, d: dz.d,
      s: dz.s, Mu: dz.Mu, Vu: dz.Vu, env: dz.env, Mcm: [], Mcv: [], flexion: dz.flexion, corte: dz.corte,
      capacidad: dz.capacidad, capacidad_corte: dz.capacidad_corte, costuras: 0,
    }],
    barras: dz.barras ?? [], superior: [],
  } as unknown as ResultadoFranja;
}

const W = 470, H = 120;

export function ConsultaChata({ q, dz, combinacion, x, y, onCerrar }: {
  q: DetalleLosa; dz: DisenoChata; combinacion: string; x: number; y: number; onCerrar: () => void;
}) {
  const [tabla, setTabla] = useState(false);
  const f = comoFranja(q.id, dz), c = dz.cortante, hA = altoArmado(f);
  const [ca, cb] = dz.caras;
  const estribos = { xs: c.texto === "—" ? [] : posicionesEstribos(cb - ca, c.n ?? 0, c.s_grupo ?? 0, c.s_resto ?? c.s).map((s) => ca + s), rotulo: c.texto };
  // Una fila por zona de estribos distinta: los extremos y el centro, o una sola
  const zonas = (c.zonas ?? []).length === 3 ? [{ nombre: "Extremos", z: c.zonas[0] }, { nombre: "Centro", z: c.zonas[1] }]
    : [{ nombre: "a d de la cara", z: c.zonas?.[0] ?? { vu: c.vu, phi_vn: c.phi_vn, dc: c.cumple ? 0 : 2, s: c.s, x0: 0, x1: 0 } }];
  const celda = "px-1.5 py-[2px] text-right font-mono", cab = "px-1.5 py-[2px] text-right font-normal text-[var(--sb-text-dim)]";
  const filaFlexion = (nombre: string, s: SitioChata) => (
    <tr className="border-t border-[var(--sb-border)]">
      <td className="px-1.5 py-[2px]">{nombre}</td>
      <td className={celda}>{fmt2(Math.abs(s.mu))}</td>
      <td className={celda}>{s.as_req === null ? "—" : fmt2(s.as_req)}</td>
      <td className={celda}>{fmt2(s.as_col)}</td>
      <td className="px-1.5 py-[2px] font-mono">{s.barras}</td>
      <td className={`${celda} ${s.dc > 1 ? "text-[var(--sb-fail)]" : ""}`}>{fmt2(s.phi_mn)}</td>
    </tr>
  );
  return (
    <VentanaFlotante x={x} y={y} ancho={W + 20} centrada>
      <div className="mb-1.5 flex items-center">
        <span className="font-semibold">{nombreChata(q)}</span>
        <span className="ml-3 flex-1 text-[var(--sb-text-dim)]">{combinacion}</span>
        <button type="button" title="Cerrar" onClick={onCerrar} className="text-[var(--sb-text-dim)] hover:text-[var(--sb-text)]"><X size={12} /></button>
      </div>
      <svg width={W} height={hA} className="block"><GraficoArmado f={f} w={W} titulo="" estribos={estribos} /></svg>
      {/* Clic en los diagramas: la tabla del diseño */}
      <div className="cursor-pointer" title="Clic: tabla del diseño" onClick={() => setTabla((v) => !v)}>
        <svg width={W} height={H} className="block"><GraficoMomentos f={f} w={W} h={H} unidad="tonf·m" /></svg>
        <svg width={W} height={H} className="block"><GraficoCortantes f={f} w={W} h={H} unidad="tonf" resistente="ϕVn" /></svg>
      </div>
      {tabla && <>
      <table className="mt-1.5 w-full border-collapse text-[11px]">
        <thead>
          <tr><th className="px-1.5 py-[2px] text-left font-normal text-[var(--sb-text-dim)]">Flexión (tonf·m, cm²)</th><th className={cab}>Mu</th><th className={cab}>As req.</th>
            <th className={cab}>As col.</th><th className="px-1.5 py-[2px] text-left font-normal text-[var(--sb-text-dim)]">Barras</th><th className={cab}>ϕMn</th></tr>
        </thead>
        <tbody>
          {filaFlexion("Superior izq.", dz.sitios?.sup_izq ?? dz.sup)}
          {filaFlexion("Superior der.", dz.sitios?.sup_der ?? dz.sup)}
          {filaFlexion("Inferior", dz.sitios?.inf ?? dz.inf)}
        </tbody>
      </table>
      <table className="mt-1 w-full border-collapse text-[11px]">
        <thead>
          <tr><th className="px-1.5 py-[2px] text-left font-normal text-[var(--sb-text-dim)]">Corte (tonf)</th><th className={cab}>Vu</th><th className={cab}>ϕVc</th>
            <th className={cab}>ϕVn</th><th className="px-1.5 py-[2px] text-left font-normal text-[var(--sb-text-dim)]">Estribos</th></tr>
        </thead>
        <tbody>
          {zonas.map(({ nombre, z }, i) => (
            <tr key={nombre} className="border-t border-[var(--sb-border)]">
              <td className="px-1.5 py-[2px]">{nombre}</td>
              <td className={celda}>{fmt2(z.vu)}</td>
              <td className={celda}>{fmt2(c.phi_vc)}</td>
              <td className={`${celda} ${z.dc > 1 ? "text-[var(--sb-fail)]" : ""}`}>{fmt2(z.phi_vn)}</td>
              {i === 0 && <td rowSpan={zonas.length} className="px-1.5 py-[2px] align-top font-mono">{c.texto}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      </>}
      {dz.fallas.map((t) => <div key={t} className="mt-1 text-[var(--sb-fail)]">{t}</div>)}
    </VentanaFlotante>
  );
}
