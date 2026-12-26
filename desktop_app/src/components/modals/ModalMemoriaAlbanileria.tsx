// Memorias de cálculo de albañilería confinada (NTE E.070), con las piezas comunes de todas las memorias (piezasMemoria.tsx):
//  · «Todos los muros»: hoja apaisada con la densidad de muros, la tabla de muros de cada piso y dirección y la tabla
//    vertical de columnas de confinamiento y vigas soleras (las mismas tablas del panel: views/tablasAlbanileria.tsx).
//  · Un muro: hoja vertical con el orden de la memoria de Luis (características, cargas, esfuerzo axial, agrietamiento,
//    sismo severo, refuerzo horizontal, columnas, solera y cimiento) y, al final, su detalle (lib/planoAlbanileria.ts).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { A3_HORIZONTAL, A4_VERTICAL } from "../../lib/descargaMemoria";
import { fmt2, formatoCota } from "../../lib/geometria";
import { FUENTE_POR_ALTURA } from "../../lib/estiloAutocad";
import { elevacionMuroMemoria, rotuloEstribosAlb, seccionesMuro, textoArmado } from "../../lib/planoAlbanileria";
import { H_TEXTO, type PlanoMuro } from "../../lib/planoMuro";
import { direccionesAlbanileria, murosDe, resultadoVigente, useAlbanileriaStore } from "../../store/useAlbanileriaStore";
import { useBeamStore } from "../../store/useBeamStore";
import { esAlbanileria, type ColumnaAlb, type ConfiguracionAlbanileria, type MuroAlb, type ResultadoAlbanileria } from "../../types/albanileriaDTO";
import {
  cuantasTablasDensidad, juegoEstribosAlb, nombrePiso, pisoDe, porEtiqueta, seccionPlano, TablaConfinamientoAlb, TablaDensidadAlb, TablaMurosAlb, TablaResistenciaAlb, TablaTiposAlb,
} from "../views/tablasAlbanileria";
import { VistaPlanoMuro } from "../views/VistaPlanoMuro";
import { Ec, Encabezado, Fig, H2, H3, P, Pie, TablaMem, TablaParametros, Tex, texArmado, TexT, TINTA_HOJA } from "./piezasMemoria";
import { VentanaModal } from "./VentanaModal";
import { BarraMemoria, useZoomMemoria } from "./VisorMemoria";

/** Hoja de un muro y hoja apaisada de todos los muros (px). La apaisada se descarga en A3 horizontal: en A4 horizontal
 *  su letra quedaría en unos 6 pt y la de sus tablas en 5 pt. */
const ANCHO_VERTICAL = 700, ANCHO_APAISADA = 1740;
/** Em = 500·f'm: albañilería confinada de arcilla, la única que diseña la app (E.070 8.3.7). */
const FACTOR_EM = 500;
const TF = "\\ \\text{tonf}", TFM = "\\ \\text{tonf·m}", TM2 = "\\ \\text{tonf/m}^2", CM2 = "\\ \\text{cm}^2";
const cumple = (ok: boolean): string => `\\qquad \\textbf{${ok ? "Cumple" : "No cumple"}}`;

/** Filas de la tabla de parámetros: símbolo (TeX), valor y descripción (TablaParametros de piezasMemoria). */
type FilaParametro = [string, ReactNode, ReactNode];

function materiales(cfg: ConfiguracionAlbanileria): FilaParametro[] {
  const k = FACTOR_EM, vm = Math.min(cfg.vm, Math.sqrt(cfg.fm));
  return [
    ["f'_m", `${cfg.fm} kgf/cm²`, "Resistencia a compresión de la albañilería (arcilla)"],
    ["v'_m", `${fmt2(vm)} kgf/cm²`, "Resistencia al corte"],
    ["E_m", `${(k * cfg.fm).toFixed(0)} kgf/cm²`, <>Módulo de elasticidad, <Tex f={`${k}\\,f'_m`} /></>],
    ["f'_c", `${cfg.fc} kgf/cm²`, "Concreto de columnas y soleras"],
    ["f_y", `${cfg.fy} kgf/cm²`, "Fluencia del acero"],
  ];
}

// ---------------------------------------------------------------- los muros de un entrepiso
/** Memoria de todos los muros de un entrepiso: su densidad, sus muros, sus columnas y soleras y sus tipos. */
function MemoriaGeneral({ res, nombre, nivel }: { res: ResultadoAlbanileria; nombre?: string; nivel: string }) {
  const cfg = res.config;
  let tab = 0;
  const T = (t: string) => `Tabla ${++tab}. ${t}`;
  const muros = res.muros.filter((m) => esAlbanileria(m) && m.nivel === nivel), piso = nombrePiso(pisoDe(res, nivel));
  const grupos = (["X", "Y"] as const).filter((d) => muros.some((m) => m.direccion === d)).map((d) => ({ nivel, d }));
  const rotulo = (g: { nivel: string; d: string }) => `en ${g.d}`;
  const noAgrietados = muros.some((m) => m.diseno === "no_agrietado"), internas = muros.some((m) => m.columnas.some((q) => !q.extrema));
  const k = 0.5;
  // Las tablas de densidad llevan su propia numeración, a continuación de la de materiales
  const tituloMateriales = T("Albañilería y confinamientos"), tablaDensidad = tab + 1;
  tab += cuantasTablasDensidad(res, nivel);
  return (
    <>
      <Encabezado elemento="Muros de albañilería confinada" norma="Según la NTE E.070" detalle={[piso, nombre].filter(Boolean).join(" · ")} />

      <H2>1. Materiales</H2>
      <TablaParametros titulo={tituloMateriales} filas={materiales(cfg)} />

      <H2>2. Densidad de muros</H2>
      <Ec f="\frac{\sum L\,t}{A_p} \;\ge\; \frac{Z\,U\,S\,N}{56}" ref_="E.070 7.1.2b" />
      <TablaDensidadAlb res={res} memoria tabla={tablaDensidad} nivel={nivel} />

      <H2>3. Diseño de muros</H2>
      <Ec f="\sigma_m = \frac{P_m}{L\,t} \;\le\; F_a = 0.2\,f'_m\left[1 - \left(\frac{h}{35\,t}\right)^{2}\right] \;\le\; 0.15\,f'_m" ref_="E.070 7.1.1b" />
      <Ec f={`V_m = ${k}\\,v'_m\\,\\alpha\\,t\\,L + 0.23\\,P_g \\qquad \\tfrac{1}{3} \\le \\alpha = \\frac{V_e\\,L}{M_e} \\le 1 \\qquad V_e \\le 0.55\\,V_m`} ref_="E.070 8.5.3 y 8.5.2" />
      <Ec f="V_u = V_e\,\frac{V_{m1}}{V_{e1}} \qquad M_u = M_e\,\frac{V_{m1}}{V_{e1}} \qquad 2 \le \frac{V_{m1}}{V_{e1}} \le 3 \qquad \sum V_m \ge V_E" ref_="E.070 8.6 y 8.5.4" />
      <Ec f={`\\text{Refuerzo horizontal: } V_u \\ge V_m \\ \\text{ o } \\ \\sigma_m \\ge 0.05\\,f'_m${res.densidad.N > 3 ? " \\ \\text{ o primer piso}" : ""} \\qquad \\rho = \\frac{A_s}{s\\,t} \\ge 0.001`} ref_="E.070 8.6.1" />
      {grupos.map((g) => <TablaMurosAlb key={`${g.nivel}${g.d}`} res={res} memoria nivel={g.nivel} direccion={g.d} titulo={T(`Muros ${rotulo(g)}`)} />)}
      <TablaResistenciaAlb res={res} memoria nivel={nivel} titulo={T("Resistencia al corte del entrepiso")} />

      <H2>4. Columnas de confinamiento y vigas soleras</H2>
      <TablaMem titulo={T("Fuerzas en las columnas de confinamiento")} centro={[0]}
                cab={<tr>{["Columna", "V_c", "T", "C"].map((f, j) => <th key={j} className="px-3 py-1 text-center font-semibold">{j ? <Tex f={f} /> : f}</th>)}</tr>}
                filas={[
                  ...(internas ? [["Interna", <Tex f="\dfrac{V_{m1}\,L_m}{L\,(N_c + 1)}" />, <Tex f="V_{m1}\,\dfrac{h}{L} - P_c" />, <Tex f="P_c - \dfrac{V_{m1}\,h}{2\,L}" />]] : []),
                  ["Extrema", <Tex f="1.5\,\dfrac{V_{m1}\,L_m}{L\,(N_c + 1)}" />, <Tex f="F - P_c" />, <Tex f="P_c + F" />],
                ]} />
      <Ec f="M = M_{u1} - \tfrac{1}{2}\,V_{m1}\,h \qquad F = \frac{M}{L} \qquad P_c = \frac{P_g}{N_c}" ref_="E.070 Tabla 11" />
      <Ec f={`A_s = A_{sf} + A_{st} = \\frac{V_c}{f_y\\,\\mu\\,\\phi} + \\frac{T}{f_y\\,\\phi} \\;\\ge\\; \\frac{0.1\\,f'_c\\,A_c}{f_y} \\qquad (\\phi = 0.85,\\ \\mu = ${cfg.mu.toFixed(1)};\\ \\text{mínimo 4Ø8mm})`} ref_="E.070 8.6.3-a.2" />
      <Ec f="A_n = A_s + \frac{C/\phi - A_s\,f_y}{0.85\,\delta\,f'_c} \quad (\phi = 0.70;\ \delta = 0.8,\ \text{o 1.0 con muro transversal}) \qquad A_{cf} = \frac{V_c}{0.2\,f'_c\,\phi} \ge A_c \ge 15\,t \quad (\phi = 0.85)" ref_="E.070 8.6.3-a.1" />
      <Ec f="s_1 = \frac{A_v\,f_y}{0.3\,t_n\,f'_c\,(A_c/A_n - 1)} \qquad s_2 = \frac{A_v\,f_y}{0.12\,t_n\,f'_c} \qquad s_3 = \frac{d}{4} \ge 5\ \text{cm} \qquad s_4 = 10\ \text{cm}" ref_="E.070 8.6.3-a.3" />
      <Ec f="T_s = V_{m1}\,\frac{L_m}{2\,L} \qquad A_s = \frac{T_s}{\phi\,f_y} \;\ge\; \frac{0.1\,f'_c\,A_{cs}}{f_y} \qquad (\phi = 0.90)" ref_="E.070 8.6.3-b" />
      {noAgrietados && <Ec f="\text{Pisos superiores no agrietados: } \ F = \frac{M_u}{L} \qquad T = F - P_c \qquad C = P_c + F \qquad A_s = \frac{T}{\phi\,f_y} \ (\phi = 0.90) \qquad T_s = V_u\,\frac{L_m}{2\,L}" ref_="E.070 8.6.4" />}
      {grupos.map((g) => <TablaConfinamientoAlb key={`${g.nivel}${g.d}`} res={res} memoria nivel={g.nivel} direccion={g.d} porBloque={16} titulo={T(`Columnas y soleras ${rotulo(g)}`)} />)}

      <H2>5. Tipos de columnas y de vigas soleras</H2>
      <TablaTiposAlb res={res} memoria tabla={tab + 1} nivel={nivel} />
    </>
  );
}

// ---------------------------------------------------------------- un muro
/** Ancho útil de la hoja y alto máximo de una figura (px). */
const ANCHO_PLANO = 588, ALTO_PLANO = 640, MARGEN_PLANO = 6;
/** Secciones de la solera y las columnas: escala máxima (px/m); una de 25 cm queda de unos 58 px, compacta y legible. */
const ESCALA_SECCIONES = 230;
/** Elevación: escala máxima (px/m) y alto máximo (px) propios; con la del plano (150 px/m) un muro de 2 m llenaba la página
 *  y su letra se perdía en él. Así el corto queda mediano y la relación letra-dibujo se parece a la de un muro largo. */
const ESCALA_ELEVACION = 85, ALTO_ELEVACION = 380;
/** Letra del texto del plano en la hoja (px): con ella se acomodan los rótulos, cotas y llamadas, sin agrandar nada después
 *  (agrandar la letra de un plano hecho a 1:25 la encimaba con las juntas, el acero y los otros rótulos). En las secciones,
 *  algo mayor: su acero y sus estribos son lo que se lee ahí. */
const LETRA_PLANO = 8.2, LETRA_SECCIONES = 7.8;

/** Encuadre de un plano en la hoja: la escala de su letra sale de la escala del dibujo (que a su vez depende del tamaño de
 *  esa letra); dos pasadas bastan. */
function encuadrar(dibujar: (escala: number) => PlanoMuro | null, kmMax: number, letra: number, altoMax = ALTO_PLANO): { plano: PlanoMuro; km: number } | null {
  let e = 1, r: { plano: PlanoMuro; km: number } | null = null;
  for (let i = 0; i < 3; i++) {
    const plano = dibujar(e);
    if (!plano) return null;
    const [x0, y0, x1, y1] = plano.caja;
    const km = Math.min((ANCHO_PLANO - 2 * MARGEN_PLANO) / (x1 - x0), (altoMax - 2 * MARGEN_PLANO) / (y1 - y0), kmMax);
    r = { plano, km };
    e = Math.min(4, Math.max(0.25, letra / (H_TEXTO * FUENTE_POR_ALTURA * km)));
  }
  return r;
}

/** Un plano de la memoria (lib/planoAlbanileria.ts + VistaPlanoMuro, como la vista), centrado y con su pie. */
function FigPlano({ dibujar, kmMax, altoMax, letra, n, pie }: { dibujar: (escala: number) => PlanoMuro | null; kmMax: number; altoMax?: number; letra: number; n: number; pie: ReactNode }) {
  const r = useMemo(() => encuadrar(dibujar, kmMax, letra, altoMax), [dibujar, kmMax, letra, altoMax]);
  if (!r) return null;
  const { plano, km } = r, [x0, y0, x1, y1] = plano.caja;
  const W = (x1 - x0) * km + 2 * MARGEN_PLANO, H = (y1 - y0) * km + 2 * MARGEN_PLANO;
  return (
    <figure className="my-3" style={TINTA_HOJA}>
      <Fig w={W} h={H}>
        <VistaPlanoMuro plano={plano} X={(xc) => MARGEN_PLANO + (xc / 100 - x0) * km} Y={(yc) => H - MARGEN_PLANO - (yc / 100 - y0) * km} k={km / 100} />
      </Fig>
      <Pie n={n}>{pie}</Pie>
    </figure>
  );
}

/** Elevación del muro, sin sus secciones (van en su figura): el plano de la vista con la letra acomodada a la hoja. */
function FigDetalle({ res, m, n }: { res: ResultadoAlbanileria; m: MuroAlb; n: number }) {
  const dibujar = useCallback((e: number) => elevacionMuroMemoria(res, m.id, e), [res, m.id]);
  return <FigPlano dibujar={dibujar} kmMax={ESCALA_ELEVACION} altoMax={ALTO_ELEVACION} letra={LETRA_PLANO} n={n} pie={<>Elevación de {m.label} – {nombrePiso(m.piso)}.</>} />;
}

/** Secciones de la solera y de las columnas de confinamiento del muro, en fila y a una escala que se lee. */
function FigSecciones({ res, m, n }: { res: ResultadoAlbanileria; m: MuroAlb; n: number }) {
  const dibujar = useCallback((e: number) => seccionesMuro(res, m.id, e), [res, m.id]);
  return <FigPlano dibujar={dibujar} kmMax={ESCALA_SECCIONES} letra={LETRA_SECCIONES} n={n} pie={<>Secciones de la solera y de las columnas de {m.label}.</>} />;
}

const lista = (ns: string[]): string => (ns.length > 1 ? `${ns.slice(0, -1).join(", ")} y ${ns[ns.length - 1]}` : ns[0]);

/** Qué no cumple en una columna, con su valor y su límite. */
function fallasColumna(q: ColumnaAlb): string[] {
  return [
    ...(q.nucleo < q.An - 1e-6 ? [`núcleo ${fmt2(q.nucleo)} < An = ${fmt2(q.An)} cm²`] : []),
    ...(q.Ac < Math.max(q.Acf, q.A15) - 1e-6 ? [`Ac = ${fmt2(q.Ac)} < ${fmt2(Math.max(q.Acf, q.A15))} cm²`] : []),
    ...(!q.armado.cumple ? [`As = ${fmt2(q.As)} < ${fmt2(q.As_req)} cm²`] : []),
    ...(!q.estribos.cumple ? [`estribos Ø${q.estribos.d}: s = ${fmt2(q.estribos.s_calculo)} < 5 cm`] : []),
  ];
}

function MemoriaMuro({ res, m }: { res: ResultadoAlbanileria; m: MuroAlb }) {
  const cfg = res.config;
  let tab = 0, fig = 0;
  const T = (t: string) => `Tabla ${++tab}. ${t}`;
  const agr = m.diseno === "agrietado", rh = m.refuerzo_horizontal;
  const k = 0.5, divisor = cfg.zona_1 ? 25 : 20;
  // Primer piso del mismo muro: de él sale Vm1/Ve1
  const m1 = res.muros.find((q) => esAlbanileria(q) && q.label === m.label && q.primer_piso) ?? m;
  const limite = Math.min(m.Fa, m.sigma_limite);
  // Columnas con el mismo diseño, una sola vez
  const grupos: { nombres: string[]; q: ColumnaAlb }[] = [];
  m.columnas.forEach((q, i) => {
    const firma = (z: ColumnaAlb) => JSON.stringify([z.tipo, z.extrema, z.transversal, z.Pt, z.Vc, z.T, z.C, z.b, z.D, z.armado.texto, z.estribos.texto]);
    const g = grupos.find((z) => firma(z.q) === firma(q));
    if (g) g.nombres.push(`C${i + 1}`); else grupos.push({ nombres: [`C${i + 1}`], q });
  });
  const conPt = m.columnas.some((q) => q.Pt > 0), internas = m.columnas.some((q) => !q.extrema);
  const s = m.solera, ci = m.cimiento;
  return (
    <>
      <Encabezado elemento="Muros de albañilería confinada" norma="Según la NTE E.070" detalle={`Muro ${m.label} · ${nombrePiso(m.piso)} · t = ${formatoCota(m.t)}`} />

      <H2>1. Características del muro</H2>
      <TablaParametros titulo={T("Materiales y geometría")} filas={[
        ...materiales(cfg),
        ["L", `${fmt2(m.L)} m`, "Longitud total, con sus columnas"],
        ["t", `${fmt2(m.t)} m`, "Espesor efectivo"],
        ["h", `${fmt2(m.h)} m`, "Altura libre"],
        ...(Math.abs(m.hp - m.h) > 1e-6 ? [["h_p", `${fmt2(m.hp)} m`, "Altura del entrepiso"] as FilaParametro] : []),
      ]} />

      <H2>2. Cargas</H2>
      <TablaMem titulo={T("Cargas de gravedad y de sismo en la base del entrepiso")} centro={[0]}
                cab={<tr>{([[`P_m = D + L`, "tonf"], [`P_g = D + ${cfg.fraccion_cv}L`, "tonf"], ["V_e", "tonf"], ["M_e", "tonf·m"], ["V_u", "tonf"], ["M_u", "tonf·m"]] as const)
                  .map(([f, u], j) => <th key={j} className="px-3 py-1 text-center font-semibold"><Tex f={f} /> ({u})</th>)}</tr>}
                filas={[[fmt2(m.Pm), fmt2(m.Pg), fmt2(m.Ve), fmt2(m.Me), fmt2(m.Vu), fmt2(m.Mu)]]} />

      <H2>3. Esfuerzo axial</H2>
      <Ec f={`\\sigma_m = \\frac{P_m}{L\\,t} = ${fmt2(m.sigma_m)}${TM2}`} />
      <Ec f={`F_a = 0.2\\,f'_m\\left[1 - \\left(\\frac{h}{35\\,t}\\right)^{2}\\right] = ${fmt2(m.Fa)}${TM2} \\qquad 0.15\\,f'_m = ${fmt2(m.sigma_limite)}${TM2}`} />
      <Ec f={`\\sigma_m = ${fmt2(m.sigma_m)} \\;${m.cumple_axial ? "\\le" : ">"}\\; ${fmt2(limite)}${TM2}${cumple(m.cumple_axial)}`} ref_="E.070 7.1.1b" />
      <Ec f={`t = ${fmt2(m.t)}\\ \\text{m} \\;${m.cumple_espesor ? "\\ge" : "<"}\\; \\frac{h}{${divisor}} = ${fmt2(m.t_min)}\\ \\text{m}${cumple(m.cumple_espesor)}`} ref_="E.070 7.1.1a" />

      <H2>4. Resistencia al agrietamiento diagonal</H2>
      <Ec f={`\\alpha = \\frac{V_e\\,L}{M_e} = ${fmt2(m.alfa_bruto)}${Math.abs(m.alfa - m.alfa_bruto) > 1e-9 ? ` \\;\\Rightarrow\\; \\alpha = ${fmt2(m.alfa)}` : ""} \\qquad \\left(\\tfrac{1}{3} \\le \\alpha \\le 1\\right)`} />
      <Ec f={`V_m = ${k}\\,v'_m\\,\\alpha\\,t\\,L + 0.23\\,P_g = ${fmt2(m.Vm)}${TF}`} ref_="E.070 8.5.3" />
      <Ec f={`V_e = ${fmt2(m.Ve)} \\;${m.cumple_fisuracion ? "\\le" : ">"}\\; 0.55\\,V_m = ${fmt2(m.Vm_055)}${TF}${cumple(m.cumple_fisuracion)}`} ref_="E.070 8.5.2" />

      <H2>5. Fuerzas del sismo severo</H2>
      <Ec f={`\\frac{V_{m1}}{V_{e1}} = \\frac{${fmt2(m1.Vm)}}{${fmt2(m1.Ve)}} = ${fmt2(m.factor_bruto)}${Math.abs(m.factor - m.factor_bruto) > 1e-9 ? ` \\;\\Rightarrow\\; ${fmt2(m.factor)}` : ""} \\qquad \\left(2 \\le \\frac{V_{m1}}{V_{e1}} \\le 3\\right)`} ref_={m.primer_piso ? "E.070 8.6" : `E.070 8.6, con el ${nombrePiso(m1.piso)}`} />
      <Ec f={`V_u = V_e\\,\\frac{V_{m1}}{V_{e1}} = ${fmt2(m.Vu)}${TF} \\qquad M_u = M_e\\,\\frac{V_{m1}}{V_{e1}} = ${fmt2(m.Mu)}${TFM}`} />
      {!m.primer_piso && <Ec f={`V_m = ${fmt2(m.Vm)} \\;${m.agrietado ? "\\le" : ">"}\\; V_u = ${fmt2(m.Vu)}${TF} \\qquad \\textbf{${m.agrietado ? "Se agrieta: se diseña como el primer piso" : "No se agrieta"}}`} ref_="E.070 8.6.2" />}

      <H2>6. Refuerzo horizontal</H2>
      <Ec f={`V_u = ${fmt2(m.Vu)} \\;${m.agrietado ? "\\ge" : "<"}\\; V_m = ${fmt2(m.Vm)}${TF} \\qquad \\sigma_m = ${fmt2(m.sigma_m)} \\;${m.por_axial ? "\\ge" : "<"}\\; 0.05\\,f'_m = ${fmt2(m.sigma_005)}${TM2}`} ref_="E.070 8.6.1a" />
      {m.por_pisos && <P>Primer piso de un edificio de {res.densidad.N} pisos: lleva refuerzo horizontal (E.070 8.6.1b).</P>}
      {rh.requerido ? (
        <Ec f={`${texArmado(rh.texto)} \\qquad \\rho = \\frac{A_s}{s\\,t} = ${rh.rho.toFixed(4)} \\;\\ge\\; 0.001`} ref_="E.070 8.6.1c" />
      ) : <P>No requiere refuerzo horizontal.</P>}

      <H2>7. Fuerzas en las columnas de confinamiento</H2>
      <Ec f={`N_c = ${m.Nc} \\qquad L_m = ${fmt2(m.Lm)}\\ \\text{m} \\qquad P_c = \\frac{P_g}{N_c} = ${fmt2(m.Pg / m.Nc)}${TF}`} />
      {agr ? (
        <>
          <Ec f={`M = M_u - \\tfrac{1}{2}\\,V_m\\,h = ${fmt2(m.M)}${TFM} \\qquad F = \\frac{M}{L} = ${fmt2(m.F)}${TF}`} ref_="E.070 Tabla 11" />
          <Ec f={`\\text{Extrema: } \\ V_c = 1.5\\,\\frac{V_m\\,L_m}{L\\,(N_c + 1)} \\qquad T = F - P_c \\qquad C = P_c + F`} />
          {internas && <Ec f="\text{Interna: } \ V_c = \frac{V_m\,L_m}{L\,(N_c + 1)} \qquad T = V_m\,\frac{h}{L} - P_c \qquad C = P_c - \frac{V_m\,h}{2\,L}" />}
        </>
      ) : (
        <Ec f={`F = \\frac{M_u}{L} = ${fmt2(m.F)}${TF} \\qquad T = F - P_c \\qquad C = P_c + F`} ref_="E.070 8.6.4, muro no agrietado" />
      )}
      <TablaMem titulo={T("Fuerzas en las columnas")} centro={[0]}
                cab={<tr>{["Columna", "Ubicación", ...(conPt ? ["P_t"] : []), "V_c", "T", "C"].map((f, j) =>
                  <th key={j} className="px-3 py-1 text-center font-semibold">{j > 1 ? <><Tex f={f} /> (tonf)</> : f}</th>)}</tr>}
                filas={m.columnas.map((q, i) => [`C${i + 1} (${q.tipo})`, q.extrema ? "Extrema" : "Interna", ...(conPt ? [q.Pt > 0 ? fmt2(q.Pt) : "–"] : []), fmt2(q.Vc), fmt2(q.T), fmt2(q.C)])} />
      {conPt && <P>La compresión incluye la carga del muro transversal, <TexT f="P_t" /> (E.070 8.3.6).</P>}

      <H2>8. Columnas de confinamiento</H2>
      {grupos.map(({ nombres, q }) => {
        const minima = !agr && !q.extrema, fallas = fallasColumna(q), e = q.estribos;
        return (
          <div key={nombres.join()}>
            <H3>{lista(nombres)} · {q.tipo} {seccionPlano(q.b, q.D)} · {q.extrema ? "extrema" : "interna"}{q.modelada && q.nombre ? ` · ${q.nombre} del modelo` : ""}</H3>
            {agr && <Ec f={`A_{sf} = \\frac{V_c}{f_y\\,\\mu\\,\\phi} = ${fmt2(q.Asf)}${CM2} \\qquad A_{st} = \\frac{T}{f_y\\,\\phi} = ${fmt2(q.Ast)}${CM2}`} ref_="E.070 8.6.3-a.2" />}
            {!agr && !minima && <Ec f={`A_s = \\frac{T}{\\phi\\,f_y} = ${fmt2(q.Ast)}${CM2}`} ref_="E.070 8.6.4a" />}
            <Ec f={`A_s = ${fmt2(q.As_req)}${CM2} \\quad \\left(\\frac{0.1\\,f'_c\\,A_c}{f_y} = ${fmt2(q.As_min)}${CM2}\\right) \\;\\Rightarrow\\; ${texArmado(`${q.tipo}: ${textoArmado(q.armado.texto)}`)} = ${fmt2(q.As)}${CM2}`} ref_={minima ? "E.070 8.6.4c, refuerzo mínimo" : undefined} />
            <Ec f={`A_n = A_s + \\frac{C/\\phi - A_s\\,f_y}{0.85\\,\\delta\\,f'_c} = ${fmt2(q.An)}${CM2} \\qquad (\\phi = 0.70,\\ \\delta = ${q.delta.toFixed(1)})`} ref_="E.070 8.6.3-a.1" />
            <Ec f={`${agr ? `A_{cf} = \\frac{V_c}{0.2\\,f'_c\\,\\phi} = ${fmt2(q.Acf)}${CM2} \\qquad ` : ""}15\\,t = ${fmt2(q.A15)}${CM2}`} ref_={agr ? "E.070 8.6.3-a.1'" : undefined} />
            <Ec f={`A_c = ${fmt2(q.Ac)}${CM2} \\qquad \\text{núcleo} = ${fmt2(q.nucleo)}${CM2}`} />
            {agr && <Ec f={`s_1 = ${e.s1 === null || e.s1 >= 99 ? "\\text{–}" : fmt2(e.s1)} \\qquad s_2 = ${fmt2(e.s2)} \\qquad s_3 = ${fmt2(e.s3)} \\qquad s_4 = ${fmt2(e.s4)}\\ \\text{cm} \\qquad (A_v = ${fmt2(e.Av)}${CM2},\\ t_n = ${fmt2(e.tn)}\\ \\text{cm})`} ref_="E.070 8.6.3-a.3" />}
            <P>Estribos {rotuloEstribosAlb(e.texto, juegoEstribosAlb(q))}; zona confinada de {e.zona} cm.</P>
            {fallas.length > 0 && <P><b>No cumple:</b> {fallas.join("; ")}.</P>}
          </div>
        );
      })}

      <H2>9. Viga solera</H2>
      <Ec f={`T_s = ${agr ? "V_m" : "V_u"}\\,\\frac{L_m}{2\\,L} = ${fmt2(s.Ts)}${TF}`} ref_={agr ? "E.070 8.6.3-b" : "E.070 8.6.4d"} />
      <Ec f={`A_s = \\max\\left(\\frac{T_s}{\\phi\\,f_y},\\ \\frac{0.1\\,f'_c\\,A_{cs}}{f_y}\\right) = \\max(${fmt2(s.As_calculo)},\\ ${fmt2(s.As_min)}) = ${fmt2(s.As_req)}${CM2} \\qquad (\\phi = 0.90)`} />
      <P>{s.tipo} {seccionPlano(s.b, s.h)}: {textoArmado(s.armado.texto)} ({fmt2(s.As)} cm²). Estribos {rotuloEstribosAlb(s.estribos.texto)}{s.cumple ? "" : <b> No cumple: <TexT f={`A_s = ${fmt2(s.As)} < ${fmt2(s.As_req)}${CM2}`} />.</b>}</P>
      <FigSecciones res={res} m={m} n={++fig} />

      {ci && (
        <>
          <H2>10. Cimiento corrido</H2>
          {/* q_vuelo en la fórmula; la nota solo dice de qué sale */}
          <Ec f={`w = \\frac{P_m}{L} + \\gamma\\,t\\,h_s${ci.q_vuelo ? " + (b - t)\\,q_{\\text{vuelo}}" : ""} = ${fmt2(ci.w)}\\ \\text{tonf/m}${ci.q_vuelo ? ` \\qquad q_{\\text{vuelo}} = ${fmt2(ci.q_vuelo)}${TM2}` : ""}`}
              ref_={ci.q_vuelo ? <><TexT f={"q_{\\text{vuelo}}"} />: relleno, piso y s/c sobre el cimiento</> : undefined} />
          <Ec f={`\\sigma = \\frac{w}{b} + \\gamma\\,h_c = ${fmt2(ci.sigma)} \\;${ci.cumple ? "\\le" : ">"}\\; q_{\\text{adm}} = ${fmt2(ci.qadm)}${TM2}${cumple(ci.cumple)}`} />
          <P>Cimiento corrido {seccionPlano(ci.b * 100, ci.h * 100)}, <TexT f={`\\text{NFC} = ${fmt2(ci.nfc)}`} />, y sobrecimiento {seccionPlano(ci.sobrecimiento.b * 100, ci.sobrecimiento.h * 100)}.</P>
        </>
      )}

      <FigDetalle res={res} m={m} n={++fig} />
    </>
  );
}

// ---------------------------------------------------------------- ventana
let pedido: string | null = null;
/** Deja elegido el muro («nivel|label») cuya memoria se verá al abrir la ventana; `null`: la de los muros del primer piso. */
export function abrirMemoriaMuroAlb(id: string | null): void { pedido = id; }

export function ModalMemoriaAlbanileria() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const nombre = useBeamStore((s) => s.edificio?.nombre);
  const st = useAlbanileriaStore(useShallow((q) => ({ config: q.config, ajustes: q.ajustes, areas: q.areas, clases: q.clases, resultado: q.resultado, firma: q.firma })));
  const res = st.resultado;
  const muros = useMemo(() => murosDe(res).slice().sort((a, b) => a.piso - b.piso || a.direccion.localeCompare(b.direccion) || porEtiqueta(a, b)), [res]);
  // «nivel:NIVEL 1»: todos los muros de ese entrepiso; si no, un muro («nivel|label»)
  const niveles = useMemo(() => (res ? [...res.niveles].sort((a, b) => pisoDe(res, a) - pisoDe(res, b)).filter((n) => muros.some((q) => q.nivel === n)) : []), [res, muros]);
  const [elegido, setElegido] = useState<string>(() => pedido ?? "");
  useEffect(() => () => { pedido = null; }, []);
  const m = muros.find((q) => q.id === elegido) ?? null;
  const nivelMemoria = elegido.startsWith("nivel:") && niveles.includes(elegido.slice(6)) ? elegido.slice(6) : niveles[0];
  const ancho = m ? ANCHO_VERTICAL : ANCHO_APAISADA;
  const zm = useZoomMemoria(ancho), { zoom, setZoom, visor, ajustarAncho } = zm;
  const hoja = useRef<HTMLDivElement>(null);
  // La hoja apaisada se abre ajustada al ancho de la ventana; la de un muro, a su tamaño de lectura
  useEffect(() => { if (ancho === ANCHO_APAISADA) ajustarAncho(); else setZoom(1.18); }, [ancho, ajustarAncho, setZoom]);
  if (!res || !muros.length) {
    return (
      <VentanaModal titulo="Memoria de cálculo" ancho={420} onCerrar={cerrar}>
        <p className="px-4 py-6 text-center text-[11px] text-[var(--sb-text-dim)]">
          {!direccionesAlbanileria().length ? "Ninguna dirección del proyecto es de albañilería (Parámetros de diseño)."
            : res ? res.avisos[0] ?? "El modelo no tiene muros de albañilería." : "Sin diseño de albañilería: pulse «Diseñar»."}
        </p>
      </VentanaModal>
    );
  }
  const barra = (
    <BarraMemoria hoja={hoja} nombre={`Albañilería ${m ? m.label : nombrePiso(pisoDe(res, nivelMemoria))}`} papel={m ? A4_VERTICAL : A3_HORIZONTAL} zoom={zm}>
      <select className="sb-input h-[19px] text-[10.5px]" title="Memoria" value={m ? m.id : `nivel:${nivelMemoria}`} onChange={(e) => setElegido(e.target.value)}>
        {niveles.map((n) => <option key={n} value={`nivel:${n}`}>Muros del {nombrePiso(pisoDe(res, n))}</option>)}
        {muros.map((q) => <option key={q.id} value={q.id}>{q.label} · {nombrePiso(q.piso)}{q.cumple ? "" : " ✕"}</option>)}
      </select>
      {!resultadoVigente(st) && <span className="text-[var(--sb-label-orange)]">resultados desactualizados: pulse «Diseñar»</span>}
    </BarraMemoria>
  );
  return (
    <VentanaModal titulo="Memoria de cálculo" ancho={m ? 900 : 1180} alto={660} onCerrar={cerrar} barra={barra} redimensionable>
      <div ref={visor} className="min-h-full w-fit min-w-full bg-[#e5e7eb] p-4 dark:bg-[#2a2f36]">
        <div ref={hoja} className={`sb-imprimible mx-auto select-text bg-white py-12 font-serif text-[13px] leading-[1.45] text-black shadow-md ${m ? "px-14" : "px-10"}`} style={{ zoom, width: ancho }}>
          {m ? <MemoriaMuro res={res} m={m} /> : <MemoriaGeneral res={res} nombre={nombre} nivel={nivelMemoria} />}
        </div>
      </div>
    </VentanaModal>
  );
}
