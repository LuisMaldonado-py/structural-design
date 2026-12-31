// Memoria de cálculo de una sección de columna dibujada: flexocompresión y cortante por capacidad con ϕVn, con las piezas y las
// figuras de la memoria de columnas. Una columna del modelo de sección no típica («P») agrega su esbeltez, su confinamiento y sus
// verificaciones.
import { useRef } from "react";
import { COLOR_SECCION } from "../../lib/coloresSeccion";
import { formatoCota } from "../../lib/geometria";
import { barrasDe, cajaSeccion, esCircular, transversalDe } from "../../lib/seccionColumna";
import { useBeamStore } from "../../store/useBeamStore";
import { useColumnStore } from "../../store/useColumnStore";
import type { ResultadoColumna } from "../../types/columnaDTO";
import { useSeccionColumnaStore } from "../../store/useSeccionColumnaStore";
import type { DatosSeccionColumna, ResultadoSeccionColumna, SeccionColumna } from "../../types/seccionColumnaDTO";
import { COTA_SEP, Cota } from "../views/cotasSeccion";
import { FigPM, FormulaCorte, NOMBRES_SISTEMA_COL, ReglaCapacidad, ResistenciaCorte, confinamientoMemoria, esbeltezMemoria, resumenMemoria, tituloAportes } from "./ModalesColumnas";
import { direccionCorte } from "../../lib/planoColumna";
import { Ec, Encabezado, Estado, Fig, H2, H3, P, Pie, Sub, TablaMem, TablaParametros, TexT, TINTA_HOJA } from "./piezasMemoria";
import { VentanaModal } from "./VentanaModal";
import { BarraMemoria, useZoomMemoria } from "./VisorMemoria";

const n2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "—");
const ext = (e: "inf" | "sup") => (e === "inf" ? "Inferior" : "Superior");

function FigSeccion({ s, texto, n }: { s: SeccionColumna; texto: string; n: number }) {
  const [x0, y0, x1, y1] = cajaSeccion(s), k = Math.min(300 / (x1 - x0), 260 / (y1 - y0)), circ = esCircular(s);
  const lado = COTA_SEP + 16, W = Math.max((x1 - x0) * k + 2 * lado, texto.length * 6 + 24), yRot = 10 + (y1 - y0) * k + COTA_SEP + 34, H = yRot + 10;
  const pt = (x: number, y: number) => [W / 2 + (x - (x0 + x1) / 2) * k, 10 + (y1 - y) * k];
  return (
    <figure className="my-3" style={TINTA_HOJA}>
      <Fig w={W} h={H}>
        {circ ? <circle cx={W / 2} cy={10 + ((y1 - y0) / 2) * k} r={(s.medidas.D / 2) * k} fill={COLOR_SECCION.concreto} stroke={COLOR_SECCION.borde} strokeWidth={0.9} />
          : <polygon points={s.contorno.map(([x, y]) => pt(x, y).join(",")).join(" ")} fill={COLOR_SECCION.concreto} stroke={COLOR_SECCION.borde} strokeWidth={0.9} strokeLinejoin="round" />}
        {transversalDe(s).map((p) => <polyline key={p.nombre} points={p.puntos.map(([x, y]) => pt(x, y).join(",")).join(" ")} fill="none" strokeWidth={Math.max(0.35, p.db * k * 0.55)} strokeLinejoin="round" strokeLinecap="round"
                                              stroke={p.principal ? COLOR_SECCION.estribo : p.tipo === "G" ? COLOR_SECCION.grapa : COLOR_SECCION.estriboComplementario} />)}
        {barrasDe(s).map((b) => { const [bx, by] = pt(b.x, b.y); return <circle key={b.id} cx={bx} cy={by} r={Math.max(0.6, (b.db / 2) * k)} fill={COLOR_SECCION.barra} />; })}
        <Cota a={pt(x0, 0)[0]} b={pt(x1, 0)[0]} pos={pt(0, y0)[1] + COTA_SEP} valor={(x1 - x0) / 100} fs={10} />
        {!circ && <Cota vertical a={pt(0, y1)[1]} b={pt(0, y0)[1]} pos={pt(x1, 0)[0] + COTA_SEP} valor={(y1 - y0) / 100} fs={10} />}
        <text x={W / 2} y={yRot} fontSize={11} textAnchor="middle" fill="var(--sb-text)">{texto}</text>
      </Fig>
      <Pie n={n}>Sección {s.nombre}.</Pie>
    </figure>
  );
}

function Memoria({ d, r, rc }: { d: DatosSeccionColumna; r: ResultadoSeccionColumna; rc?: ResultadoColumna }) {
  const s = d.seccion, q = r.propiedades, ca = r.capacidad_axial, extremos = (["inf", "sup"] as const).filter((e) => r.combinaciones[e]);
  const dos = extremos.length > 1, mismaRegla = r.cortante.X.capacidad === r.cortante.Y.capacidad;
  const sistema = (k: string) => (NOMBRES_SISTEMA_COL as Record<string, string>)[k] ?? k;
  const vertical = !!(d.cargas.inf.SZ || d.cargas.sup.SZ);
  let fig = 0, tab = 0, ap = 0;
  const H = (t: string) => <H2>{`${++ap}. ${t}`}</H2>;
  const T = (t: string) => `Tabla ${++tab}. ${t}`;
  const de = (e: "inf" | "sup") => (dos ? ` en el extremo ${ext(e).toLowerCase()}` : "");
  return (
    <>
      <Encabezado elemento="Columna de concreto armado" detalle={rc ? `Columna ${rc.label} · ${rc.nivel} · ${rc.seccion_etabs}` : `Sección ${s.nombre}`} />
      {H(rc ? "Datos de la columna" : "Datos de la sección")}
      <TablaParametros titulo={T("Materiales y geometría")} filas={[
        ["f'_c", `${r.fc} kgf/cm²`, "Resistencia del concreto"], ["f_y", `${r.fy} kgf/cm²`, "Fluencia del acero"],
        ...(esCircular(s) ? [["D", `${s.medidas.D} cm`, "Diámetro de la sección"] as [string, string, string]]
          : [["b", `${+(q.caja[2] - q.caja[0]).toFixed(1)} cm`, "Ancho total (X)"], ["h", `${+(q.caja[3] - q.caja[1]).toFixed(1)} cm`, "Peralte total (Y)"]] as [string, string, string][]),
        ...(rc?.angulo ? [["\\theta", `${rc.angulo}°`, "Giro de la sección"] as [string, string, string]] : []),
        ["A_g", `${q.Ag.toFixed(0)} cm²`, "Área bruta"], ["r", `${s.recubrimiento} cm`, "Recubrimiento"], ["h_n", `${r.hn.toFixed(2)} m`, "Altura libre"], ["A_s", `${q.texto_acero} (${n2(q.As)} cm²)`, "Refuerzo longitudinal"],
        ...(r.estribos.s ? [["A_v", `${s.estribo}@${formatoCota(r.estribos.s / 100)}`, "Estribos, fuera de la zona confinada"] as [string, string, string]] : []),
      ]} />
      <Ec f={`\\rho = \\frac{A_s}{A_g} = ${(q.rho * 100).toFixed(2)}\\% \\qquad 1\\% \\le \\rho \\le 6\\%`} ref_="E.060 10.9.1" />
      <FigSeccion s={s} texto={q.texto_acero} n={++fig} />

      {H("Cargas y combinaciones")}
      {extremos.map((e) => <TablaMem key={e} titulo={T(`Cargas de servicio${de(e)} (tonf, tonf·m; P > 0 en compresión)`)} cab={["Caso", "P", "Mx", "My", "Vx", "Vy"]}
                                     filas={(["CM", "CV", "SX", "SY", ...(d.cargas[e].SZ ? ["SZ" as const] : [])] as const).map((k) => { const f = d.cargas[e][k]!; return [k, n2(f.P), n2(f.M22), n2(f.M33), n2(f.V2), n2(f.V3)]; })} />)}
      <Ec f={"\\text{Últimas: } 1.4\\,CM + 1.7\\,CV,\\quad 1.25\\,(CM + CV) \\pm S" + (vertical ? " \\pm SZ" : "") + ",\\quad 0.9\\,CM \\pm S" + (vertical ? " \\pm SZ" : "")} ref_="E.060 9.2.1 y 9.2.3" />
      {d.cargasEjemplo && <P>Incluye cargas de ejemplo del programa: no son las de un proyecto.</P>}
      {extremos.map((e) => <TablaMem key={e} titulo={T(`Combinaciones de diseño${de(e)}`)} cab={["Combinación", "Pu", "Mux", "Muy", "Vux", "Vuy"]}
                                     filas={r.combinaciones[e]!.filter((k, i, l) => l.findIndex((x) => x.etiqueta === k.etiqueta) === i).map((k) => [k.etiqueta, n2(k.P), n2(k.Mx), n2(k.My), n2(k.Vx), n2(k.Vy)])} />)}

      {rc && <>{H("Esbeltez")}{esbeltezMemoria(rc)}</>}

      {H("Flexocompresión")}
      <P>Diagrama de interacción por compatibilidad de deformaciones (<TexT f={"\\varepsilon_{cu} = 0.003"} />, bloque de Whitney) en 72 orientaciones del eje neutro.</P>
      <Ec f={`P_o = 0.85 f'_c (A_g - A_{st}) + f_y A_{st} = ${n2(ca.Po)}\\ \\text{tonf} \\qquad \\phi P_{n,máx} = 0.80\\,\\phi\\,P_o = ${n2(ca.phiPn_max)}\\ \\text{tonf}`} />
      <TablaMem titulo={T("Demanda y capacidad sobre el mismo rayo (tonf, tonf·m)")} cab={["Combinación", ...(dos ? ["Extremo"] : []), "Pu", "Mux", "Muy", "ϕPn", "ϕMnx", "ϕMny", "D/C", "Estado"]}
                filas={r.pares.map((p) => [p.combinacion, ...(dos ? [ext(p.extremo)] : []), n2(p.Pu), n2(p.Mux), n2(p.Muy), n2(p.phiPn), n2(p.phiMnx), n2(p.phiMny), n2(p.dc), <Estado key="e" ok={p.cumple} />])} />
      <FigPM r={r} n={++fig} />

      {H("Cortante por capacidad")}
      {mismaRegla && <ReglaCapacidad capacidad={r.cortante.X.capacidad} mprPorFy={r.mpr_por_fy} />}
      <FormulaCorte />
      {r.estribos.s > 0 && <Ec f={`s = ${r.estribos.s.toFixed(1)}\\ \\text{cm} \\;${r.estribos.s <= r.estribos.s_max + 1e-6 ? "\\le" : ">"}\\; s_{máx} = ${r.estribos.s_max.toFixed(1)}\\ \\text{cm}`} ref_={`E.060 ${r.estribos.articulo}`} />}
      {(["X", "Y"] as const).map((k) => {
        const c = r.cortante[k];
        return (
          <div key={k}>
            <H3>Dirección {direccionCorte(k, r.ejes_cruzados)} · {sistema(c.sistema).replace(/\s*\([^)]*\)\s*$/, "")}</H3>
            {!mismaRegla && <ReglaCapacidad capacidad={c.capacidad} mprPorFy={r.mpr_por_fy} />}
            <TablaMem titulo={T(`Momentos y cortante de diseño en ${direccionCorte(k, r.ejes_cruzados)} (tonf, tonf·m)`)}
                      cab={["Combinación", ...(dos ? ["Extremo"] : []), "Pu", "Mn", "Mpr", <>2M/<Sub b="h" s="n" /></>, "Vu", ...(c.capacidad ? [] : [<><Sub b="V" s="u" /> (2.5S)</>]), <Sub b="V" s="ud" />, "ϕVn", "D/C"]}
                      filas={c.filas.map((f) => [f.combinacion, ...(dos ? [ext(f.extremo)] : []), n2(f.Pu), n2(f.Mn), n2(f.Mpr), n2(f.Vn), n2(f.Vu), ...(c.capacidad ? [] : [n2(f.V25)]), Math.abs(f.Vud - c.Vud) < 1e-6 ? <b key="v">{n2(f.Vud)}</b> : n2(f.Vud), n2(f.phiVn), f.dc.toFixed(3)])} />
            <ResistenciaCorte k={c} titulo={tituloAportes(c, T)} />
          </div>
        );
      })}
      {rc && <>{H("Confinamiento y refuerzo transversal")}{confinamientoMemoria(rc, T)}{H("Resumen de verificaciones")}{resumenMemoria(rc)}</>}
      {!rc && <P>Resultado: la sección <b>{r.estado.cumple ? "cumple" : `no cumple (${r.fallan.map((t) => t.charAt(0).toLowerCase() + t.slice(1)).join(", ")})`}</b>, con D/C = {n2(r.estado.dc_flexion)} en flexocompresión y {n2(r.estado.dc_corte)} en cortante.</P>}
    </>
  );
}

const ANCHO_HOJA = 700;

export function ModalMemoriaSeccionColumna() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const d = useSeccionColumnaStore((s) => (s.activa ? s.datos[s.activa] : undefined)), r = useSeccionColumnaStore((s) => (s.activa && !s.pendiente[s.activa] ? s.resultados[s.activa] : undefined));
  const rc = useColumnStore((s) => (d?.delModelo ? s.disenos[d.delModelo.id] : undefined));
  const zm = useZoomMemoria(ANCHO_HOJA), { zoom, visor } = zm;
  const hoja = useRef<HTMLDivElement>(null);
  if (!d || !r) {
    return <VentanaModal titulo="Memoria de cálculo" ancho={420} onCerrar={cerrar}><p className="px-4 py-6 text-center text-[11px] text-[var(--sb-text-dim)]">Calcule la sección para generar su memoria.</p></VentanaModal>;
  }
  const barra = <BarraMemoria hoja={hoja} nombre={`Columna ${rc?.label ?? d.seccion.nombre}`} zoom={zm}><span className="text-[var(--sb-text)]">{rc ? `Columna ${rc.label} · ${rc.nivel}` : `Sección ${d.seccion.nombre}`}{d.cargasEjemplo ? " · con cargas de ejemplo" : ""}</span></BarraMemoria>;
  return (
    <VentanaModal titulo="Memoria de cálculo" ancho={900} alto={660} onCerrar={cerrar} barra={barra} redimensionable>
      <div ref={visor} className="min-h-full w-fit min-w-full bg-[#e5e7eb] p-4 dark:bg-[#2a2f36]">
        <div ref={hoja} className="sb-imprimible mx-auto select-text bg-white px-14 py-12 font-serif text-[13px] leading-[1.45] text-black shadow-md" style={{ zoom, width: ANCHO_HOJA }}><Memoria d={d} r={r} rc={rc} /></div>
      </div>
    </VentanaModal>
  );
}
