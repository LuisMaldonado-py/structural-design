// Memoria de cálculo de una zapata: mismo estilo libro que las memorias de vigas, columnas y muros (piezasMemoria.tsx).
// Las figuras son los gráficos del panel «Zapata» (graficosZapata.tsx) con la paleta de la memoria, y el detalle es el
// plano de lib/planoZapata.ts. Sigue el orden de la hoja ZAPATAS_E060: propiedades, dimensiones, verificación inicial,
// cargas adicionales y combinaciones de servicio, esfuerzos (biaxial), flexión, corte, punzonamiento, aplastamiento,
// anclaje, resumen y esquema final, cada verificación con su cláusula.
import { useRef, type ReactNode } from "react";
import { TABLA_ACEROS } from "../../engine/aceros";
import { hrZapata } from "../../lib/cimentacion";
import { fmt2, formatoCota, nombreCombo } from "../../lib/geometria";
import { cajaDe } from "../../lib/lienzoPlano";
import { planoZapata } from "../../lib/planoZapata";
import { useBeamStore } from "../../store/useBeamStore";
import { etiquetaElemento, NOMBRE_TIPO_ZAPATA, useCimentacionStore } from "../../store/useCimentacionStore";
import type { ResultadoZapata } from "../../types/cimentacionDTO";
import { altoPunzonamientoApilado, GraficoCorte, GraficoFlexion, GraficoPresion, GraficoPunzonamiento, PALETA_ZAPATA_MEMORIA as PZ, type GeoZapata } from "../views/graficosZapata";
import { VistaPlanoMuro } from "../views/VistaPlanoMuro";
import { useZapataActiva } from "../views/ZapataView";
import { Ec, Encabezado, Estado, Fig, H2, H3, P, Pie, Sub, TablaMem, TablaParametros, texArmado, TexT } from "./piezasMemoria";
import { VentanaModal } from "./VentanaModal";
import { BarraMemoria, useZoomMemoria } from "./VisorMemoria";

const n1 = (v: number) => v.toFixed(1);
const n2 = (v: number | null | undefined) => (v !== null && v !== undefined && Number.isFinite(v) ? v.toFixed(2) : "—");
const ANCHO_HOJA = 700;
const ANCHO_FIG = 600, SEP_FIG = 16;

/** Los gráficos en X y en Y de una verificación en una sola figura: lado a lado, o uno bajo otro (a todo el ancho). */
function ParXY({ alto, lado = false, children }: { alto: number; lado?: boolean; children: (dir: "x" | "y", w: number, h: number) => ReactNode }) {
  const w = lado ? ANCHO_FIG / 2 : ANCHO_FIG;
  return (
    <Fig w={ANCHO_FIG} h={lado ? alto : 2 * alto + SEP_FIG}>
      {children("x", w, alto)}
      <g transform={lado ? `translate(${w} 0)` : `translate(0 ${alto + SEP_FIG})`}>{children("y", w, alto)}</g>
    </Fig>
  );
}

function MemoriaZapata({ r, g, elementos }: { r: ResultadoZapata; g: GeoZapata; elementos: { id: string; etiqueta: string; piezas: [number, number][][] }[] }) {
  const cim = useCimentacionStore();
  const z = cim.zapatas.find((q) => q.id === r.id)!;
  const c = cim.config, ks = c.ks ?? cim.resultado?.ks ?? 0;
  const fc = c.fc, fy = c.fy;
  let fig = 0, tab = 0;
  const T = (t: string) => `Tabla ${++tab}. ${t}`;
  const cargas = r.cargas;
  const pz = Object.entries(r.punzonamiento);
  const hrZ = hrZapata(cim, z);                      // relleno sobre esta zapata (fondo común)
  const plano = planoZapata({ z, r, elementos, hr: hrZ, rec: c.recubrimiento });
  // La caja del plano más la de sus textos con su ancho real (la nota del solado salía del borde de la figura)
  const ct = cajaDe(plano, 0.1);
  const [x0, y0, x1, y1] = [Math.min(plano.caja[0], ct[0]), Math.min(plano.caja[1], ct[1]), Math.max(plano.caja[2], ct[2]), Math.max(plano.caja[3], ct[3])];
  const W = ANCHO_FIG, km = W / (x1 - x0), H = (y1 - y0) * km;
  const geo: GeoZapata = g;
  const altoPunz = altoPunzonamientoApilado(g, ANCHO_FIG);
  const corta = Math.max(r.lx, r.ly) <= 3.2;                       // cabe a buena escala en media figura
  // Geometría y cargas adicionales (las mismas que metra el motor: relleno, piso y s/c fuera de las huellas)
  const A = r.lx * r.ly;
  const huellas = elementos.map((e) => { const xs = e.piezas.flat().map((p) => p[0]), ys = e.piezas.flat().map((p) => p[1]); return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]; });
  const aHuellas = elementos.reduce((s, e) => s + e.piezas.reduce((t, pzs) => { const xs = pzs.map((p) => p[0]), ys = pzs.map((p) => p[1]); return t + (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)); }, 0), 0);
  const hp = Math.min(c.h_piso ?? 0.1, hrZ), hs = hrZ - hp, GC = 2.4;
  const Ps = c.gamma_relleno * hs * (A - aHuellas), Pz = GC * r.h * A, Pp = GC * hp * (A - aHuellas), Psc = c.sc_piso * (A - aHuellas);
  const casos = cargas?.casos ?? {};
  const sumaCaso = (k: string) => Object.values(casos[k] ?? {}).reduce((s, v) => s + v[0], 0);
  const sigmaN = c.qadm - (c.gamma_relleno * hs + GC * (hp + r.h) + c.sc_piso) / 10;          // kgf/cm²
  const aMin = (sumaCaso("CM") + sumaCaso("CV")) / (sigmaN * 10);
  const factores = new Map((cim.resultado?.combinaciones ?? []).map((q) => [q.nombre, q.factores]));
  const sismica = new Set((cim.resultado?.combinaciones ?? []).filter((q) => q.sismica).map((q) => q.nombre));
  const sumaCombo = (nombre: string, k: 0 | 1 | 2) => { const q = cargas?.combos.find((x) => x.nombre === nombre); return q ? Object.values(q.valores).reduce((s, v) => s + v[k], 0) : 0; };
  const adicional = (nombre: string) => { const f = factores.get(nombre) ?? {}; return (f.CM ?? 0) * (Ps + Pz + Pp) + (f.CV ?? 0) * Psc; };
  const servicio = (cargas?.combos ?? []).filter((q) => q.tipo === "servicio");
  const ultimas = (cargas?.combos ?? []).filter((q) => q.tipo === "ultima");
  const filaCombo = (nombre: string, conAdicional: boolean) => [nombreCombo(nombre), n2(sumaCombo(nombre, 0) + (conAdicional ? adicional(nombre) : 0)), n2(sumaCombo(nombre, 1)), n2(sumaCombo(nombre, 2))];
  const diams = ['3/8"', '1/2"', ...c.diametros.filter((d) => d !== '3/8"' && d !== '1/2"')];
  const ap = r.aplastamiento, anc = Object.entries(r.anclaje_columna ?? {});
  const dcFlex = Math.max(r.flexion.x.dc, r.flexion.y.dc), dcCorte = Math.max(r.corte.x.dc, r.corte.y.dc);
  const dcPunz = pz.length ? Math.max(...pz.map(([, v]) => v.dc)) : null, dcAnc = anc.length ? Math.max(...anc.map(([, a]) => a.dc)) : null;
  return (
    <>
      <Encabezado elemento={`Zapatas ${NOMBRE_TIPO_ZAPATA[z.tipo].toLowerCase()}s`} detalle={`Zapata ${r.id} · ${formatoCota(r.lx)}x${formatoCota(r.ly)}x${formatoCota(r.h)}`} />

      <H2>1. Propiedades iniciales</H2>
      <TablaParametros titulo={T("Materiales y suelo")} filas={[
        ["f'_c", `${fc} kgf/cm²`, "Resistencia a la compresión del concreto"],
        ["f_y", `${fy} kgf/cm²`, "Fluencia del acero"],
        ["E_c", `${(15000 * Math.sqrt(fc)).toFixed(0)} kgf/cm²`, "Módulo de elasticidad del concreto"],
        ["q_{\\text{adm}}", `${fmt2(c.qadm)} kgf/cm²`, "Esfuerzo admisible del terreno"],
        ["\\gamma_s", `${c.gamma_relleno} tonf/m³`, "Peso específico del relleno"],
        ["\\gamma_c", `${GC} tonf/m³`, "Peso específico del concreto"],
        ["k_s", `${fmt2(ks)} kgf/cm³`, "Módulo de balasto"],
        ["r", `${c.recubrimiento} cm`, "Recubrimiento contra el suelo"],
      ]} />
      <TablaMem titulo={T("Acciones en la base (P > 0 en compresión)")} cab={["Elemento", "Carga", "P (tonf)", "Mx (tonf·m)", "My (tonf·m)"]}
                filas={Object.entries(casos).flatMap(([k, vs]) => Object.entries(vs).map(([e, v]) => [etiquetaElemento(e), k, n2(v[0]), n2(v[1]), n2(v[2])]))} />

      <H2>2. Dimensiones de la zapata</H2>
      <TablaParametros titulo={T("Dimensiones")} filas={[
        ["B \\times L", `${fmt2(r.lx)} × ${fmt2(r.ly)} m`, "Largo × ancho de la zapata"],
        ...huellas.map((h, i): [string, string, string] => [`b_1 \\times b_2`, `${fmt2(h[0])} × ${fmt2(h[1])} m`, `Sección de ${elementos[i].etiqueta}`]),
        ["h_z", `${fmt2(r.h)} m`, "Altura de la zapata"],
        ["h_p", `${fmt2(hp)} m`, "Piso de concreto"],
        ["h_s", `${fmt2(hs)} m`, "Altura del relleno"],
        ["\\text{SC}", `${c.sc_piso} tonf/m²`, "Sobrecarga del piso"],
      ]} />

      <H2>3. Verificación inicial de dimensiones</H2>
      <Ec f={`\\sigma_n = \\sigma_s - \\gamma_s h_s - \\gamma_c (h_p + h_z) - SC = ${n2(sigmaN)}\\ \\text{kgf/cm}^2`} />
      <Ec f={`A_{mín} = \\frac{P_D + P_L}{\\sigma_n} = ${n2(aMin)}\\ \\text{m}^2 \\;\\le\\; A = ${n2(A)}\\ \\text{m}^2 \\qquad \\frac{D}{C} = ${n2(aMin / A)}`} ref_="Cargas de gravedad, sin momentos" />

      <H2>4. Cargas adicionales y combinaciones de servicio</H2>
      <P>Cargas que el análisis estructural no incluye; el relleno, el piso y la sobrecarga actúan fuera de la huella de los elementos.</P>
      <TablaMem titulo={T("Cargas adicionales")} cab={["Carga", "Valor (tonf)", "Caso", "Descripción"]} filas={[
        [<TexT key="s" f="P_s" />, n2(Ps), "CM", "Peso del relleno"], [<TexT key="z" f="P_z" />, n2(Pz), "CM", "Peso de la zapata"], [<TexT key="p" f="P_p" />, n2(Pp), "CM", "Peso del piso"], [<TexT key="sc" f="P_{SC}" />, n2(Psc), "CV", "Peso de la sobrecarga"],
      ]} />
      <Ec f={"\\text{Servicio: } CM + CV,\\quad CM + CV \\pm 0.8\\,S"} ref_="E.060 15.2.5: el sismo de la E.030 está a nivel de resistencia" />
      <TablaMem titulo={T("Combinaciones de servicio finales")} cab={["Combinación", "P (tonf)", "Mx (tonf·m)", "My (tonf·m)"]} filas={servicio.map((q) => filaCombo(q.nombre, true))} />

      <H2>5. Verificación de esfuerzos en el suelo</H2>
      <P>La zapata se resuelve como placa sobre resortes que solo trabajan a compresión, sin tracciones en el contacto (E.060 15.2.3). Rígida y sin levantamiento equivale a:</P>
      <Ec f={"\\sigma_{x,y} = \\frac{P}{A_z} \\pm \\frac{M_x\\,y}{I_x} \\pm \\frac{M_y\\,x}{I_y}"} />
      <Ec f={`\\sigma_{adm} = q_{adm}${c.incremento_sismo !== false ? "\\ \\ (1.3\\,q_{adm}\\ \\text{con sismo})" : ""} \\qquad \\text{contacto} \\ge ${(c.contacto_min_sismo * 100).toFixed(0)}\\,\\%\\ \\text{con sismo},\\ 100\\,\\%\\ \\text{con } CM + CV`}
          ref_={`${c.incremento_sismo !== false ? "E.060 15.2.4 · " : ""}NCh433 7.2.1`} />
      <TablaMem titulo={T("Esfuerzos por combinación (kgf/cm²)")} cab={["Combinación", <Sub key="a" b="σ" s="máx" />, <Sub key="b" b="σ" s="mín" />, <Sub key="c" b="σ" s="adm" />, "Contacto", "D/C", ""]} filas={(r.presiones ?? []).map((q) => [
        nombreCombo(q.combo), n2(q.max), n2(q.min), n2(q.admisible), `${(q.contacto * 100).toFixed(0)} %`, n2(q.dc),
        <Estado key={q.combo} ok={q.dc !== null && q.dc <= 1 && q.contacto >= (sismica.has(q.combo) ? c.contacto_min_sismo : 0.999)} />])} />
      <figure className="my-3">
        <ParXY alto={330} lado={corta}>{(dir, w, h) => <GraficoPresion r={r} g={geo} dir={dir} clave="servicio" w={w} h={h} p={PZ} />}</ParXY>
        <Pie n={++fig}>Presión de servicio por los ejes del elemento.</Pie>
      </figure>
      <H3>Asentamiento</H3>
      <Ec f={`\\delta = \\frac{q}{k_s} \\;\\Rightarrow\\; \\delta_{máx} = ${n2(r.asentamiento.max)}\\ \\text{cm}`} ref_="Asentamiento elástico (Winkler) con CM + CV" />
      {r.asentamiento.distorsion > 0 && <Ec f={`\\beta = \\frac{\\Delta\\delta}{L} = \\frac{1}{${(1 / r.asentamiento.distorsion).toFixed(0)}} \\;${r.asentamiento.dc <= 1 ? "\\le" : ">"}\\; \\frac{1}{500}`} ref_={`Distorsión angular con ${r.asentamiento.con ?? "el elemento vecino"} · E.050`} />}

      <H2>6. Verificación por flexión</H2>
      <Ec f={"\\text{Últimas: } 1.4\\,CM + 1.7\\,CV,\\quad 1.25\\,(CM + CV) \\pm S,\\quad 0.9\\,CM \\pm S"} ref_="E.060 9.2.1 y 9.2.3" />
      <TablaMem titulo={T("Combinaciones últimas de los elementos")} cab={["Combinación", "Pu (tonf)", "Mux (tonf·m)", "Muy (tonf·m)"]} filas={ultimas.map((q) => filaCombo(q.nombre, false))} />
      <P>Mu en la cara del elemento con el cuerpo libre del volado (E.060 15.4.1 y 15.4.2): reacción del suelo hacia arriba; peso de la zapata, relleno, piso y sobrecarga hacia abajo. La malla de mayor momento va abajo ({(r.malla_inferior ?? "x").toUpperCase()}) y cada dirección usa su peralte.</P>
      <Ec f={"A_s = \\frac{0.85 f'_c b}{f_y}\\left(d - \\sqrt{d^2 - \\frac{2 M_u}{\\phi\\,0.85 f'_c b}}\\right),\\quad \\phi = 0.90 \\qquad A_{s,mín} = 0.0018\\,b\\,h"} ref_="E.060 10.5.4 → 9.7.2 (área total de la sección)" />
      {(["x", "y"] as const).map((dir) => {
        const f = r.flexion[dir], b = f.ancho, asm = Math.max(f.as_req_inf ?? 0, f.as_min) / b;
        return (
          <div key={dir}>
            <H3>Dirección {dir.toUpperCase()} · malla {f.capa === 2 ? "superior" : "inferior"} de la parrilla</H3>
            <Ec f={`b = ${fmt2(b)}\\ \\text{m} \\qquad d = ${n2(f.d ?? r.d)}\\ \\text{m} \\qquad M_u = ${n2(f.mu_pos / b)}\\ \\text{tonf·m/m} \\qquad A_s = ${n2((f.as_inf ?? 0) / b)}\\ \\text{cm}^2/\\text{m}`} />
            <Ec f={`A_{s,mín} = ${n2(f.as_min / b)}\\ \\text{cm}^2/\\text{m}${f.franja > 1.0001 ? ` \\qquad \\times\\frac{2\\beta}{\\beta + 1} = ${f.franja.toFixed(3)}` : ""}`}
                ref_={`${nombreCombo(f.combo_pos)}${f.franja > 1.0001 ? " · franja central en la dirección corta (E.060 15.4.4)" : ""}`} />
            <TablaMem cab={["Ø", ...diams.map((d) => `Ø${d}`)]} filas={[["s (m)", ...diams.map((d) => asm > 0 ? (TABLA_ACEROS[d].area / asm).toFixed(2) : "—")]]} />
            <Ec f={`\\text{Armado: } ${texArmado(f.armado_inf)} \\;\\Rightarrow\\; A_s = ${n2((f.as_col_inf ?? 0) / b)}\\ \\text{cm}^2/\\text{m} \\qquad \\frac{D}{C} = ${n2(f.dc)}`} />
            {f.armado_sup
              ? <Ec f={`M_u^- = ${n2(f.mu_neg)}\\ \\text{tonf·m} > \\phi M_n = ${n2(f.phi_mn_simple)}\\ \\text{tonf·m} \\;\\Rightarrow\\; \\text{malla superior } ${texArmado(f.armado_sup)} \\qquad A_s \\ge 0.0012\\,b\\,h`} ref_="E.060 22.5.1 (concreto simple) y 10.5.4" />
              : f.mu_neg < 0 && <Ec f={`M_u^- = ${n2(f.mu_neg)}\\ \\text{tonf·m} \\le \\phi M_n = 0.65 \\cdot 1.33\\sqrt{f'_c}\\,S = ${n2(f.phi_mn_simple)}\\ \\text{tonf·m}`} ref_="E.060 22.5.1: sin malla superior" />}
          </div>
        );
      })}
      <figure className="my-3">
        <ParXY alto={288}>{(dir, w, h) => <GraficoFlexion r={r} g={geo} dir={dir} w={w} h={h} p={PZ} />}</ParXY>
        <Pie n={++fig}>Envolvente de momentos últimos por dirección.</Pie>
      </figure>

      <H2>7. Verificación por corte</H2>
      <Ec f={`\\phi V_c = \\phi\\,0.53\\sqrt{f'_c}\\,b\\,d,\\qquad \\phi = 0.85`} ref_="E.060 11.3.1.1 · sección a d de la cara (15.5.2)" />
      <TablaMem titulo={T("Corte en una dirección")} cab={["Dirección", "Combinación", "d (m)", "Vu (tonf)", "ϕVc (tonf)", "D/C", ""]} centro={[0]} filas={(["x", "y"] as const).map((d) => {
        const v = r.corte[d];
        return [d.toUpperCase(), nombreCombo(v.combo), n2(v.d ?? r.d), n1(v.vu), n1(v.phi_vn), n2(v.dc), <Estado key={d} ok={v.dc <= 1} />];
      })} />
      <figure className="my-3">
        <ParXY alto={272}>{(dir, w, h) => <GraficoCorte r={r} g={geo} dir={dir} w={w} h={h} p={PZ} />}</ParXY>
        <Pie n={++fig}>Corte en una dirección con la presión última.</Pie>
      </figure>

      <H2>8. Verificación por punzonamiento</H2>
      {pz.length ? pz.map(([id, v]) => {
        return (
          <div key={id}>
            <H3>{etiquetaElemento(id)} · {nombreCombo(v.combo)}</H3>
            {v.poligono && <P>Sección en L o T: perímetro a <TexT f="d/2" /> de su envolvente convexa; β del rectángulo que lo encierra.</P>}
            <Ec f={`d = ${n2(v.d ?? r.d)}\\ \\text{m} \\qquad b_o = ${n2(v.bo)}\\ \\text{m} \\qquad V_u = ${n1(v.Vu)}\\ \\text{tonf}`} />
            <Ec f={`v_u = \\frac{V_u}{b_o d} + \\frac{\\gamma_v M_u c}{J_c} = ${n2(v.vu_v ?? v.vu)} + ${n2(v.vu_m ?? 0)} = ${n2(v.vu)}\\ \\text{kgf/cm}^2`} ref_="E.060 11.12.1.2 y 11.12.6 (transferencia de momento)" />
            {v.vc && <>
              <Ec f={`v_{c1} = 1.06\\,\\sqrt{f'_c} = ${n2(v.vc[2])}\\ \\text{kgf/cm}^2`} />
              <Ec f={`v_{c2} = 0.53\\left(1 + \\frac{2}{\\beta_c}\\right)\\sqrt{f'_c} = ${n2(v.vc[0])}\\ \\text{kgf/cm}^2 \\qquad \\beta_c = ${n2(v.beta)}`} />
              <Ec f={`v_{c3} = 0.27\\left(2 + \\frac{\\alpha_s d}{b_o}\\right)\\sqrt{f'_c} = ${n2(v.vc[1])}\\ \\text{kgf/cm}^2 \\qquad \\alpha_s = ${v.alfa_s}`} ref_="E.060 11.12.2.1" />
            </>}
            <Ec f={`v_u = ${n2(v.vu)}\\ \\text{kgf/cm}^2 \\;${v.dc <= 1 ? "\\le" : ">"}\\; \\phi v_c = ${n2(v.phi_vc)}\\ \\text{kgf/cm}^2,\\quad \\phi = 0.85 \\qquad \\frac{D}{C} = ${n2(v.dc)}`} />
          </div>
        );
      }) : <P>Sin perímetro crítico dentro de la zapata: gobierna el corte en una dirección.</P>}
      {pz.length > 0 && (
        <figure className="my-3">
          <Fig w={ANCHO_FIG} h={altoPunz}><GraficoPunzonamiento r={r} g={geo} w={ANCHO_FIG} h={altoPunz} p={PZ} apilado /></Fig>
          <Pie n={++fig}>Perímetro crítico{pz.length > 1 ? " del elemento que gobierna" : ""} y presión última.</Pie>
        </figure>
      )}

      {ap && <>
        <H2>9. Verificación por aplastamiento</H2>
        <Ec f={`A_1 = ${n2(ap.A1)}\\ \\text{m}^2 \\qquad A_2 = ${n2(ap.A2)}\\ \\text{m}^2`} ref_={<><TexT f="A_2" />: base del tronco de pirámide 1V:2H concéntrico con <TexT f="A_1" />, dentro de la zapata</>} />
        <Ec f={`B_{n1} = 0.85 f'_c A_1 \\sqrt{\\frac{A_2}{A_1}} = ${n1(0.85 * fc * 10 * ap.A1 * Math.sqrt(ap.A2 / ap.A1))}\\ \\text{tonf} \\qquad B_{n2} = 2 \\cdot 0.85 f'_c A_1 = ${n1(2 * 0.85 * fc * 10 * ap.A1)}\\ \\text{tonf}`} ref_="E.060 10.17.1 y 15.8.1.1" />
        <Ec f={`B_u = ${n1(ap.Pu)}\\ \\text{tonf} \\;${ap.dc <= 1 ? "\\le" : ">"}\\; \\phi B_n = ${n1(ap.phi_bn)}\\ \\text{tonf},\\quad \\phi = 0.70 \\qquad \\frac{D}{C} = ${n2(ap.dc)}`} ref_={`${nombreCombo(ap.combo)} · E.060 9.3.2.4`} />
      </>}

      <H2>{ap ? 10 : 9}. Verificación de longitud de anclaje</H2>
      {anc.map(([id, a]) => (
        <div key={id}>
          <H3>{etiquetaElemento(id)}: barras Ø{a.diametro}</H3>
          <Ec f={`l_{dc} = \\max\\left(0.075\\,\\frac{f_y}{\\sqrt{f'_c}}\\,d_b,\\ 0.0044\\,f_y d_b,\\ 20\\ \\text{cm}\\right) = ${n2(a.ldc)}\\ \\text{m} \\qquad l_{dg} = ${n2(a.ldg)}\\ \\text{m}`} ref_="E.060 12.3.2 (compresión) y 12.5.2 (gancho en tracción, con sismo)" />
          <Ec f={`H_{zm} = \\max(l_{dc}, l_{dg}) + 0.10 = ${n2(a.h_req)}\\ \\text{m} \\;${a.dc <= 1 ? "\\le" : ">"}\\; h_z = ${n2(a.h)}\\ \\text{m} \\qquad \\frac{D}{C} = ${n2(a.dc)}`} ref_="E.060 15.7" />
        </div>
      ))}
      <TablaMem titulo={T("Anclaje de la parrilla desde la cara")} cab={["Dirección", <TexT key="ld" f="l_d" despues=" (m)" />, <TexT key="ldg" f={r.flexion.x.ldg_07 || r.flexion.y.ldg_07 ? "0.7\\,l_{dg}" : "l_{dg}"} despues=" (m)" />, "Disponible (m)", "Extremo"]} centro={[0]} filas={(["x", "y"] as const).map((d) => {
        const f = r.flexion[d];
        return [d.toUpperCase(), n2(f.ld), n2(f.ldg), n2(f.ld_disponible), f.anclaje_ok === false ? "No alcanza" : f.gancho ? "Gancho estándar" : "Recto"];
      })} />

      <H2>{ap ? 11 : 10}. Resumen</H2>
      <TablaMem cab={["Verificación", "D/C", "Estado"]} filas={([
        ["Esfuerzos en el suelo", Math.max(r.presion.dc, r.contacto.dc)],
        ["Flexión", dcFlex], ["Cortante", dcCorte], ["Punzonamiento", dcPunz], ["Aplastamiento", ap?.dc ?? null], ["Anclaje", dcAnc],
      ] as [string, number | null][]).filter(([, v]) => v !== null).map(([n, v]) => [n, n2(v), <Estado key={n} ok={(v as number) <= 1} />])} />
      {r.fallas.map((f) => <P key={f}>{f}</P>)}
      {r.ultimas && r.ultimas.contacto_min < 0.999 && <P>Con cargas últimas el contacto mínimo es {(r.ultimas.contacto_min * 100).toFixed(0)} % ({nombreCombo(r.ultimas.combo)}).</P>}
      {r.ultimas && r.ultimas.descartadas.length > 0 && <P>Sin equilibrio, por pérdida total de contacto, con {r.ultimas.descartadas.map(nombreCombo).join(", ")}: esas combinaciones no entran al diseño del concreto.</P>}

      <H2>{ap ? 12 : 11}. Esquema final de la zapata</H2>
      <figure className="my-3">
        <Fig w={W} h={H}><VistaPlanoMuro plano={plano} X={(xc) => (xc / 100 - x0) * km} Y={(yc) => H - (yc / 100 - y0) * km} k={km / 100} /></Fig>
        <Pie n={++fig}>Planta con el armado y corte A-A.</Pie>
      </figure>
    </>
  );
}

export function ModalMemoriaZapata() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const { z, r, geo, elementos } = useZapataActiva();
  // Otras zapatas calculadas, para cambiar de memoria (de mayor a menor D/C)
  const zapatas = useCimentacionStore((c) => c.zapatas);
  const resultados = useCimentacionStore((c) => c.resultado?.zapatas);
  const setZapataActiva = useCimentacionStore((c) => c.setZapataActiva);
  const lista = zapatas.filter((q) => resultados?.[q.id]).sort((a, b) => resultados![b.id].dc - resultados![a.id].dc);
  const zm = useZoomMemoria(ANCHO_HOJA), { zoom, visor } = zm;
  const hoja = useRef<HTMLDivElement>(null);
  if (!z || !r || !geo) {
    return (
      <VentanaModal titulo="Memoria de cálculo" ancho={420} onCerrar={cerrar}>
        <p className="px-4 py-6 text-center text-[11px] text-[var(--sb-text-dim)]">Verifique la cimentación y abra una zapata (doble clic en la planta de la base).</p>
      </VentanaModal>
    );
  }
  const barra = (
    <BarraMemoria hoja={hoja} nombre={`Zapata ${z.id}`} zoom={zm}>
      <select className="sb-input h-[19px] text-[10.5px]" title="Zapata de la memoria" value={z.id} onChange={(e) => setZapataActiva(e.target.value)}>
        {lista.map((q) => <option key={q.id} value={q.id}>{q.id} · D/C {fmt2(resultados![q.id].dc)}{resultados![q.id].estado === "ok" ? "" : " ✕"}</option>)}
      </select>
    </BarraMemoria>
  );
  return (
    <VentanaModal titulo="Memoria de cálculo" ancho={900} alto={660} onCerrar={cerrar} barra={barra} redimensionable>
      <div ref={visor} className="min-h-full w-fit min-w-full bg-[#e5e7eb] p-4 dark:bg-[#2a2f36]">
        <div ref={hoja} className="sb-imprimible mx-auto select-text bg-white px-14 py-12 font-serif text-[13px] leading-[1.45] text-black shadow-md" style={{ zoom, width: ANCHO_HOJA }}>
          <MemoriaZapata r={r} g={geo} elementos={elementos} />
        </div>
      </div>
    </VentanaModal>
  );
}
