// Memoria de cálculo de un muro (placa): mismo estilo libro que las demás memorias (piezasMemoria.tsx). Las figuras son
// los gráficos del visor de muros (graficosMuro.tsx), a color con la letra de la hoja; el anexo, el plano de la vista
// AUTOCAD (lib/planoMuro.ts).
import { Fragment, useMemo, useRef, type ReactNode } from "react";
import { modoBackend } from "../../api/backend";
import { formatoCota, seccionTxt } from "../../lib/geometria";
import { piezasDeZona } from "../../lib/piezasMuro";
import { longitudPolilinea } from "../../lib/piezasTransversales";
import { planoMuro } from "../../lib/planoMuro";
import { useBeamStore } from "../../store/useBeamStore";
import { AREA_BARRA, partirUbicacion, useMuroStore } from "../../store/useMuroStore";
import type { FilaCorte, PlanoBorde, ResultadoMuro, SeccionMuro } from "../../types/muroDTO";
import {
  CasoBorde, GraficoInterseccionCorte, GraficoPMEje, GraficoPlanoPM, NOMBRE_CASO_BORDE, PALETA_MEMORIA_COLOR as PM,
  SeccionEjes, limitesSeccion, numeroPano, puntosPlano, rotuloBordeTexto,
} from "../views/graficosMuro";
import { VistaPlanoMuro } from "../views/VistaPlanoMuro";
import { Ec, Encabezado, Estado, Fig, H2, H3, P, Pie, Sub, TablaMem, TablaParametros, TexT, TINTA_HOJA } from "./piezasMemoria";
import { VentanaModal } from "./VentanaModal";
import { BarraMemoria, useZoomMemoria } from "./VisorMemoria";

const n2 = (v: number | null | undefined) => (v !== null && v !== undefined && Number.isFinite(v) ? v.toFixed(2) : "—");
const n1 = (v: number | null | undefined) => (v !== null && v !== undefined && Number.isFinite(v) ? v.toFixed(1) : "—");
const n3 = (v: number | null | undefined) => (v !== null && v !== undefined && Number.isFinite(v) ? v.toFixed(3) : "—");
const pct = (v: number) => (v * 100).toFixed(3);
const KG_M = 0.785;   // kg por metro lineal y cm² de acero (7850 kg/m³)
/** Malla o estribos con la notación del plano, sin espacios para que no se parta en la tabla: 2×Ø3/8"@.20 (s en cm). */
const armado = (n: number, d: string, s: number) => `${n}×Ø${d}@${formatoCota(s / 100)}`;

/** Alto de la caja de una sección dibujada en `ancho` px: el de su proporción más `extra` px de títulos y rótulos, entre
 *  `min` y `max`. Así el dibujo llena su caja y queda centrado, sin vacíos. */
function altoSeccion(sec: SeccionMuro, ancho: number, extra: number, min: number, max: number): number {
  const L = limitesSeccion(sec);
  return Math.round(Math.min(max, Math.max(min, extra + (ancho * (L.ymax - L.ymin)) / ((L.xmax - L.xmin) || 1))));
}

/** Sección de la placa con la notación del plano: «.30x2.20» si es un rectángulo (su área bruta llena la caja); si no
 *  (L, T, C), su espesor «t = .25» (o «t = .20 y .25»), con la t de la tabla de paños y de las memorias hermanas. */
function seccionPlaca(sec: SeccionMuro, Ag: number): string | null {
  const L = limitesSeccion(sec), dx = L.xmax - L.xmin, dy = L.ymax - L.ymin;
  if (dx > 0 && dy > 0 && Math.abs(Ag - dx * dy) <= 0.005 * dx * dy) return seccionTxt(Math.min(dx, dy) / 100, Math.max(dx, dy) / 100);
  const t = [...new Set(sec.paneles.map((q) => Math.round(q.t * 10) / 10))].sort((a, b) => a - b);
  return t.length ? `t = ${t.map((v) => formatoCota(v / 100)).join(" y ")}` : null;
}

/** Comprobaciones de una zona de borde (motor/muros/diseno.py: «s ≤ 16·db», «Ash ⊥ L (cm²)»…) como fórmula, con la unidad
 *  aparte y a la altura del texto de la tabla (TexT); las que no son una expresión («traslape de estribos», «Ø estribo
 *  (cm)») quedan como texto. */
const COMPROBACION: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^s ≤ ([\d.]+)·d([be])$/, (m) => `s \\le ${m[1]}\\,d_${m[2]}`],
  [/^s ≤ menor dimensión$/, () => "s \\le \\min(b,\\ L)"],
  [/^s ≤ (b|[\d.]+)$/, (m) => `s \\le ${m[1]}`],
  [/^b ≥ ([\d.]+)$/, (m) => `b \\ge ${m[1]}`],
  [/^hx( en el espesor)?$/, (m) => `h_x${m[1] ? "\\ \\text{en el espesor}" : ""}`],
  [/^Ash ⊥ ([bL])$/, (m) => `A_{sh} \\perp ${m[1]}`],
  [/^Av ∥ L \/ s corte$/, () => "A_v \\parallel L\\,/\\,s"],
];
function comprobacion(nombre: string): ReactNode {
  const u = /\s*(\([^)]*\))$/.exec(nombre);
  const base = u ? nombre.slice(0, u.index) : nombre;
  for (const [re, tex] of COMPROBACION) {
    const m = re.exec(base);
    if (m) return <span className="whitespace-nowrap"><TexT f={tex(m)} />{u ? ` ${u[1]}` : ""}</span>;
  }
  return nombre;
}

/** «inferior» o, si el patrón se verifica con las fuerzas de varios pisos, «inferior de T2». */
const extremo = (u: string) => {
  const [piso, ext] = partirUbicacion(u);
  const t = /top/i.test(ext) ? "superior" : /bot/i.test(ext) ? "inferior" : ext;
  return piso ? `${t} de ${piso}` : t;
};

// ---------------------------------------------------------------------------
// Cómputo de acero por metro de altura del muro
// ---------------------------------------------------------------------------
function computoAcero(r: ResultadoMuro) {
  const sec = r.seccion;
  const porD = new Map<string, { n: number; a: number }>();
  for (const b of sec.barras) {
    const q = porD.get(b.d) ?? { n: 0, a: b.area ?? AREA_BARRA[b.d] ?? 0 };
    q.n += 1;
    porD.set(b.d, q);
  }
  const longitudinal = [...porD.entries()].map(([d, q]) => ({ d, n: q.n, As: q.n * q.a, kg: q.n * q.a * KG_M }))
    .sort((a, b) => b.As / b.n - a.As / a.n);
  const horizontal = r.cuantias.filas.map((f) => {
    const p = sec.paneles.find((q) => q.id === f.panel);
    const L = p ? Math.hypot(p.x2 - p.x1, p.y2 - p.y1) : 0;
    const a = AREA_BARRA[f.d_h ?? '3/8"'] ?? AREA_BARRA['3/8"'], cort = f.cortinas ?? 2;
    return { panel: numeroPano(sec, f.panel), texto: armado(cort, f.d_h ?? '3/8"', f.s_h), kg: f.s_h > 0 ? (100 / f.s_h) * cort * (L / 100) * a * KG_M : 0 };
  });
  const transversal = sec.zonas.map((z) => {
    const piezas = piezasDeZona(z, sec);
    const largo = piezas.reduce((s, q) => s + longitudPolilinea(q.puntos), 0);
    const a = AREA_BARRA[z.d_estribo ?? '3/8"'] ?? AREA_BARRA['3/8"'], s = z.s_estribo ?? 10;
    return { zona: z.id, texto: armado(piezas.length, z.d_estribo ?? '3/8"', s), kg: (100 / s) * (largo / 100) * a * KG_M };
  });
  const suma = (v: { kg: number }[]) => v.reduce((s, q) => s + q.kg, 0);
  return { longitudinal, horizontal, transversal, kgL: suma(longitudinal), kgH: suma(horizontal), kgT: suma(transversal) };
}

// ---------------------------------------------------------------------------
// Memoria
// ---------------------------------------------------------------------------
function MemoriaMuro({ r, id, fuente }: { r: ResultadoMuro; id: string; fuente?: string }) {
  const [nivel, label] = id.split("|");
  // Pisos que comparten el armado de este muro (su patrón se verifica con las fuerzas de todos)
  const grupoDe = useMuroStore((q) => q.grupoDe);
  const pisosGrupo = grupoDe[id] ? Object.keys(grupoDe).filter((x) => grupoDe[x] === grupoDe[id]).map((x) => x.split("|")[0]) : [nivel];
  const sec = r.seccion, sup = r.superficie.resumen, op = r.opciones ?? {};
  const fc = Number(r.materiales.concreto.fc ?? 210), fy = Number(r.materiales.acero.fy ?? 4200), Es = Number(r.materiales.acero.Es ?? 2e6);
  const hm = Number(op.hm ?? 0), R = Number(op.R ?? 6), ampMin = Number(op.amplificacion_min ?? 1.5);
  const phiV = Number(op.phi_corte ?? 0.85), k = Number(r.bordes.factor ?? op.factor_desplazamiento ?? 1);
  const filas = r.flexocompresion.filas;
  const gob = filas.reduce((m, f, i) => (f.dc > filas[m].dc ? i : m), 0);
  const fg = filas[gob];
  const planos = [...r.bordes.planos].sort((a, b) => [180, 0, 90, 270].indexOf(a.theta) - [180, 0, 90, 270].indexOf(b.theta));
  // δu y R de cada dirección del sismo (los da el motor en los planos de bordes)
  const porDir = (["X", "Y"] as const).map((d) => planos.find((pl) => pl.direccion === d)).filter((pl): pl is NonNullable<typeof pl> => !!pl);
  const factorDesp = op.irregular ? 0.85 : 0.75;
  // Sin δu de ETABS ni escrito, rige el mínimo δu/hm = 0.005 de 21.9.7.4(a)
  const textoDelta = (pl: (typeof planos)[number]): ReactNode => pl.fuente_delta === "ETABS" ? `Desplazamiento inelástico del tope (${factorDesp}R)`
    : pl.fuente_delta === "manual" ? "Desplazamiento inelástico del tope" : <>Desplazamiento mínimo del tope, <TexT f={"0.005\\,h_m"} /></>;
  const tb = r.transversal_bordes;
  const acero = computoAcero(r);
  const ejesCorte = Object.keys(r.corte);
  let fig = 0, tab = 0;
  const T = (t: string) => `Tabla ${++tab}. ${t}`;
  const cumpleBordes = r.resumen.cumple_bordes ?? true;
  // Caja de la figura de la sección, a su proporción: márgenes de SeccionEjes (graficosMuro.tsx), 40 px a cada lado y 62 px
  // entre arriba y la cota de abajo; a lo más 2.5 px/cm para que una placa corta no salga enorme junto a las demás figuras
  const limSec = limitesSeccion(sec);
  const wSeccion = Math.round(Math.min(560, 80 + 2.5 * (limSec.xmax - limSec.xmin)));
  const hSeccion = altoSeccion(sec, wSeccion - 80, 62, 130, 380);
  const seccion = seccionPlaca(sec, sup.Ag);
  return (
    <>
      <Encabezado elemento="Placas de concreto armado"
                  detalle={[`Placa ${label}`, pisosGrupo.length > 1 ? pisosGrupo.join(", ") : nivel, seccion].filter(Boolean).join(" · ")} />

      {/* 1 ------------------------------------------------------------------------------------------------ */}
      <H2>1. Datos de la placa</H2>
      <TablaParametros titulo={T("Materiales y geometría")} filas={[
        ["f'_c", `${fc} kgf/cm²`, "Resistencia del concreto"],
        ["f_y", `${fy} kgf/cm²`, "Fluencia del acero"],
        ["E_s", `${(Es / 1e6).toFixed(1)}×10⁶ kgf/cm²`, "Módulo de elasticidad del acero"],
        ["h_m", `${n2(hm)} m`, "Altura sobre la sección crítica"],
        ["A_g", `${(sup.Ag / 1e4).toFixed(3)} m²`, "Área bruta de la sección"],
        ["A_s", `${n2(sup.As)} cm²`, `Acero longitudinal (ρ = ${(sup.rho * 100).toFixed(2)} %)`],
        ...porDir.map((pl): [string, string, ReactNode] => [`\\delta_{u,${pl.direccion}}`, `${n2((pl.delta_u ?? 0.005 * hm) * 100)} cm`, textoDelta(pl)]),
        ...(porDir.length ? porDir.map((pl): [string, string, string] => [`R_{${pl.direccion}}`, n1(pl.R ?? R), `Coeficiente de reducción sísmica en ${pl.direccion}`])
                          : [["R", n1(R), "Coeficiente de reducción sísmica"] as [string, string, string]]),
      ]} />
      {/* El ϕ del diagrama ya lo dice su fórmula en 2 */}
      <P>Fuerzas {fuente === "etabs" || fuente === "modelo" ? "de ETABS" : fuente === "manual" ? "editadas" : "de ejemplo"} en los ejes locales de la placa.</P>
      <figure className="my-3" style={TINTA_HOJA}>
        <Fig w={wSeccion} h={hSeccion}><SeccionEjes sec={sec} w={wSeccion} h={hSeccion} p={PM} piezas /></Fig>
        <Pie n={++fig}>Sección y ejes locales.</Pie>
      </figure>

      {/* 2 ------------------------------------------------------------------------------------------------ */}
      <H2>2. Flexocompresión</H2>
      <P>Superficie de interacción por compatibilidad de deformaciones (<TexT f={"\\varepsilon_{cu} = 0.003"} />, bloque de Whitney, acero elastoplástico, descontando el concreto desplazado) en 72 orientaciones del eje neutro. <TexT f="P > 0" /> en compresión; M3 y M2 en los ejes locales.</P>
      {/* Las fórmulas que no caben en el ancho de la hoja van en dos renglones (gathered / aligned), nunca fuera del papel */}
      <Ec f={`\\begin{gathered} P_o = 0.85\\,f'_c\\,(A_g - A_{st}) + f_y\\,A_{st} = ${n2(sup.Po)}\\ \\text{tonf} \\\\ \\phi P_{n,\\text{máx}} = 0.70\\,(0.80\\,P_o) = ${n2(sup.phiPn_max)}\\ \\text{tonf} \\end{gathered}`} ref_="E.060 10.3.6 y 9.3.2.2" />
      <Ec f={"\\phi = 0.90 - 0.20\\,\\frac{\\phi P_n}{P_0},\\qquad 0.70 \\le \\phi \\le 0.90,\\qquad P_0 = \\min\\!\\left(0.1\\,f'_c A_g,\\ 0.70\\,P_b\\right)"} ref_="E.060 9.3.2.2" />
      <figure className="my-3">
        <div className="grid grid-cols-2 gap-2">
          <Fig w={330} h={300}><GraficoPMEje r={r} eje="M3" w={330} h={300} p={PM} /></Fig>
          <Fig w={330} h={300}><GraficoPMEje r={r} eje="M2" w={330} h={300} p={PM} /></Fig>
        </div>
        <Pie n={++fig}>Diagramas de interacción en los ejes principales y demandas.</Pie>
      </figure>
      <TablaMem titulo={T("Demanda y capacidad (tonf, tonf·m)")} cab={["Combinación", "Extremo", <Sub b="P" s="u" />, <Sub b="M" s="u3" />, <Sub b="M" s="u2" />, "D/C", "Estado"]}
                filas={filas.map((f, i) => [i === gob ? <b>{f.combo}</b> : f.combo, extremo(f.ubicacion), n2(f.P), n2(f.M3), n2(f.M2),
                  i === gob ? <b>{n3(f.dc)}</b> : n3(f.dc), <Estado ok={f.dc <= 1} />])} />

      {fg && (() => {
        const { MR, Ce } = puntosPlano(fg);
        return (
          <>
            <H3>2.1. Estado crítico: {fg.combo}, extremo {extremo(fg.ubicacion)}</H3>
            <Ec f={`M_R = \\sqrt{M_{u3}^2 + M_{u2}^2} = ${n2(MR)}\\ \\text{tonf·m} \\qquad \\psi = \\operatorname{atan2}(M_{u2},\\ M_{u3}) = ${n2(fg.psi ?? 0)}^\\circ`} />
            {Ce && <Ec f={`(P_C,\\ M_C) = (${n2(Ce.P)},\\ ${n2(Ce.M)}) \\qquad t = ${n3(1 / fg.dc)} \\qquad \\frac{D}{C} = \\frac{1}{t} = ${n3(fg.dc)}`} />}
            <Ec f={`\\left(\\frac{D}{C}\\right)_P = \\frac{M_R}{\\phi M_n(P_u)} = ${n3(fg.dc_p)} \\qquad \\phi M_n(P_u) = ${n2(fg.phiMn_P)}\\ \\text{tonf·m}`} />
            <figure className="my-3">
              <Fig w={600} h={380}><GraficoPlanoPM f={fg} w={600} h={380} p={PM} simple /></Fig>
              <Pie n={++fig}>Plano del momento resultante del estado crítico.</Pie>
            </figure>
          </>
        );
      })()}

      {/* 3 ------------------------------------------------------------------------------------------------ */}
      <H2>3. Elementos de borde</H2>
      {/* El mínimo 0.005 y el factor del ACI ya se leen en la fórmula: la nota solo cita las cláusulas */}
      <Ec f={`\\begin{gathered} \\eta_u = \\max\\!\\left(\\frac{\\delta_u}{h_m},\\ 0.005\\right) \\qquad ${porDir.map((pl) => `\\eta_{u,${pl.direccion}} = ${(pl.delta_hm ?? r.bordes.delta_hm).toFixed(4)}`).join("\\qquad ")} \\\\ c \\ge c_{\\text{lím}} = \\frac{l_m}{600\\,${k !== 1 ? `(${k})\\,` : ""}\\eta_u} \\;\\Rightarrow\\; \\text{confinar} \\end{gathered}`}
          ref_={k !== 1 ? `E.060 21.9.7.4(a); factor ${k} del ACI 318-19 18.10.6.2(a)` : "E.060 21.9.7.4(a)"} />
      <Ec f={"l_c = \\max\\!\\left(c - 0.1\\,l_m,\\ \\frac{c}{2},\\ t_{ala} + 30\\right) \\quad\\ h_{conf} = \\max\\!\\left(l_m,\\ \\frac{|M_u|}{4\\,|V_u|}\\right) \\quad\\ \\sigma = \\frac{P_u}{A_g} + \\frac{M_u\\,y}{I}"}
          ref_="E.060 21.9.7.6, 21.9.7.4(b) y 21.9.7.5" />
      {/* c y εs se definen una vez aquí; cada caso solo dice qué combinación gobierna */}
      <P><TexT f="c" />: profundidad del eje neutro con <TexT f={"\\varepsilon_c = 0.003"} /> en la fibra extrema comprimida, del diagrama momento-curvatura (concreto de Mander, acero con endurecimiento) a la carga axial de cada combinación sísmica, en los cuatro sentidos de compresión; <TexT f={"\\varepsilon_s"} />: deformación de la barra más traccionada.</P>
      {!planos.length && <P>No hay combinaciones sísmicas con momento en los ejes de la placa: no se evalúan elementos de borde.</P>}
      {planos.length > 0 && (
        <TablaMem titulo={T("Casos de compresión (cm)")} cab={["Caso", "Combinación", "c", <Sub b="c" s="lím" />, <Sub b="L" s="c" />, "Borde", "Estado"]}
                  filas={planos.map((pl, i) => [<span className="whitespace-nowrap">{i + 1} · {pl.lado}</span>, pl.critico.combo, n2(pl.critico.c), n2(pl.c_lim),
                    pl.requiere ? n1(pl.l_conf) : "—", pl.requiere ? n1(pl.lb_actual) : "—",
                    pl.requiere ? <Estado ok={pl.lb_cumple !== false} /> : <span className="whitespace-nowrap">No requiere</span>])} />
      )}
      {planos.map((pl, i) => <CasoMemoria key={pl.theta} pl={pl} i={i} r={r} k={k} eta={pl.delta_hm ?? r.bordes.delta_hm} fc={fc} n={++fig} />)}

      <H3>3.{planos.length + 1}. Refuerzo transversal de los bordes</H3>
      {tb.length ? (
        <>
          {tb[0].requerido === false
            ? <Ec f={"s \\le \\min\\!\\left(16\\,d_b,\\ 48\\,d_e,\\ b,\\ 25\\ \\text{cm}\\right),\\quad h_x \\le 35\\ \\text{cm}"} ref_="E.060 21.9.7.7(a), sin bordes requeridos" />
            : <>
              <Ec f={"A_{sh} \\ge \\max\\!\\left(0.3\\left(\\frac{A_g}{A_{ch}} - 1\\right),\\ 0.09\\right)\\frac{s\\,b_c\\,f'_c}{f_{yt}}"} ref_="E.060 21.9.7.6 y ACI 318-19 18.10.6.4" />
              <Ec f={`s \\le \\min\\!\\left(${Number(op.factor_db ?? 8)}\\,d_b,\\ b,\\ 25\\ \\text{cm}\\right),\\quad b \\ge 15\\ \\text{cm},\\quad h_x \\le \\min\\!\\left(35,\\ \\frac{2b}{3}\\right)`} />
            </>}
          {/* Colocado: el rótulo del plano, con la misma cuenta de estribos y grapas que el dibujo y la app */}
          <TablaMem titulo={T("Refuerzo transversal colocado")} cab={["Zona", "b × L (cm)", "Colocado"]}
                    filas={tb.map((z) => { const zona = sec.zonas.find((q) => q.id === z.zona);
                      return [z.zona, `${n1(z.b)} × ${n1(z.L)}`, zona ? rotuloBordeTexto([zona], sec)[1] : "—"]; })} />
          <TablaMem titulo={T("Comprobaciones por zona")} cab={["Zona", "Comprobación", "Valor", "", "Límite", "Estado"]} izq={[1]}
                    filas={tb.flatMap((z) => z.checks.map((q, j) => [j === 0 ? z.zona : "", comprobacion(q.nombre), n2(q.valor), q.cond, n2(q.limite), <Estado ok={q.cumple} />]))} />
          {r.resumen.requiere_bordes && (r.anclaje_horizontal ?? []).length > 0 && (
            <TablaMem titulo={T("Gancho de la malla horizontal en el núcleo (cm)")} cab={["Zona", "Malla", <Sub b="l" s="dh" />, "Disponible", "Estado"]}
                      filas={(r.anclaje_horizontal ?? []).map((a) => [a.zona, `Ø${a.d}`, n1(a.ldh), n1(a.disponible), <Estado ok={a.cumple} />])} />
          )}
        </>
      ) : <P>La placa no tiene zonas de borde modeladas.</P>}

      {/* 4 ------------------------------------------------------------------------------------------------ */}
      <H2>4. Cortante por capacidad</H2>
      {/* Lo que la nota decía en palabras («por encima de h, Vu = Vua») va en la fórmula */}
      <Ec f={`\\chi = \\frac{M_n(P_u)}{|M_{ua}|}\\ \\text{(base)} \\qquad V_u = \\min\\!\\left(\\max(\\chi,\\ ${ampMin}),\\ \\frac{R}{2}\\right) V_{ua}`} />
      <Ec f={"\\text{hasta}\\ \\ h = \\max\\!\\left(l_m,\\ \\frac{M_u}{4V_u},\\ 2\\ \\text{pisos}\\right);\\quad \\text{por encima},\\ \\ V_u = V_{ua}"} ref_="E.060 21.9.5.3" />
      <Ec f={"d = 0.8\\,l_w \\qquad A_{cv} = t\\,d"} />
      <Ec f={"V_c = \\alpha_c\\sqrt{f'_c}\\,A_{cv},\\quad \\alpha_c = \\begin{cases} 0.80 & h_m/l_m \\le 1.5\\\\ 0.53 & h_m/l_m \\ge 2.0\\\\ \\text{lineal} & \\text{entre ambos} \\end{cases}"} ref_="E.060 11.10.5 (kgf, cm)" />
      <Ec f={"V_s = \\rho_h\\,f_y\\,A_{cv} \\qquad V_n = \\min\\!\\left(V_c + V_s,\\ 2.6\\sqrt{f'_c}\\,A_{cv}\\right)"} ref_="E.060 11.10.10 y 11.10.4" />
      {Object.entries(r.corte).map(([eje, c], i) => {
        const g = c.gobernante !== null && c.gobernante !== undefined ? c.filas[c.gobernante] : undefined;
        return (
          <div key={eje}>
            <H3>4.{i + 1}. Dirección {eje} (V{eje}, con M{eje === "2" ? 3 : 2})</H3>
            <TablaMem titulo={T(`Paños que resisten V${eje} (cm, tonf; ρ en %)`)}
                      cab={["Paño", <Sub b="l" s="w" />, <Sub b="l" s="m" />, "t", <><Sub b="A" s="cv" /> (m²)</>, <><Sub b="h" s="m" />/<Sub b="l" s="m" /></>, <Sub b="α" s="c" />, <Sub b="ρ" s="h" />, "Vc", "Vs", "ϕVn"]}
                      filas={c.paneles.map((q) => [numeroPano(sec, q.panel), n1(q.lw), n1(q.lm ?? q.lw), n1(q.t), n3((q.t * q.d) / 1e4), n2((hm * 100) / (q.lm ?? q.lw)), n3(q.alfa_c), pct(q.rho_h), n2(q.Vc), n2(q.Vs), n2(q.phiVn)])} />
            <Ec f={`\\begin{aligned} \\phi V_n &= ${phiV.toFixed(2)}\\,\\min\\!\\left(\\textstyle\\sum V_c + \\sum V_s,\\ 2.6\\sqrt{f'_c}\\,A_{cv}\\right) \\\\ &= ${phiV.toFixed(2)}\\,\\min(${n2(c.Vc)} + ${n2(c.Vs)},\\ ${n2(c.Vn_max)}) = ${n2(c.phiVn)}\\ \\text{tonf} \\end{aligned}`} />
            <TablaMem titulo={T(`Amplificación de V${eje} (tonf, tonf·m; h = ${n2(c.h_critica ?? 0)} m)`)} cab={["Combinación", "Extremo", <Sub b="V" s="ua" />, <Sub b="M" s="ua" />, "Mn", "Factor", "Vu", "D/C"]}
                      filas={c.filas.map((f, j) => [j === c.gobernante ? <b>{f.combo}</b> : f.combo, extremo(f.ubicacion), n2(f.Vua), n2(f.Mua), f.Mn !== null ? n2(f.Mn) : "—",
                        n2(f.factor), n2(f.Vu), j === c.gobernante ? <b>{n3(f.dc)}</b> : n3(f.dc)])} />
            {g && <DesarrolloCorte r={r} eje={eje} f={g} phiV={phiV} phiVn={c.phiVn} ampMin={ampMin} R={Number(c.tope ?? R / 2)}
                                   tabla={g.interseccion ? T("Puntos vecinos de la curva nominal") : ""} n={g.Mn !== null ? ++fig : 0} />}
          </div>
        );
      })}
      {r.friccion && Object.keys(r.friccion).length > 0 && (<>
        <H3>4.{ejesCorte.length + 1}. Corte por fricción en la junta</H3>
        <Ec f={"\\phi V_n = 0.85\\,\\mu\\left(N_u + A_v f_y\\right),\\quad \\mu = 0.6,\\quad N_u = 0.9\\,P_{CM}"} ref_="E.060 21.9.8; Av: malla vertical del alma" />
        <TablaMem titulo={T("Corte por fricción (tonf)")} cab={["Dirección", "Combinación", "Extremo", <Sub b="N" s="u" />, "Vu", "ϕVn", "D/C", "Estado"]}
                  filas={Object.entries(r.friccion).map(([eje, q]) => { const f = q.filas.reduce((m, x) => (x.dc > m.dc ? x : m), q.filas[0]);
                    return [`V${eje}`, f.combo, extremo(f.ubicacion), n2(f.Nu), n2(f.Vu), n2(f.phiVn), n3(f.dc), <Estado ok={f.dc <= 1} />]; })} />
      </>)}
      {Object.entries(r.corte_fuera_plano ?? {}).map(([eje, q]) => { const f = q.gobernante !== null ? q.filas[q.gobernante] : undefined;
        return (<div key={`fp${eje}`}>
          <H3>4.{ejesCorte.length + (r.friccion && Object.keys(r.friccion).length > 0 ? 2 : 1)}. Corte fuera del plano (V{eje})</H3>
          {/* Barras dobles, como las demás: en un template literal «\t» de \textstyle sería un tabulador (M-01) */}
          <Ec f={`\\phi V_c = ${phiV.toFixed(2)} \\cdot 0.53\\sqrt{f'_c}\\,\\textstyle\\sum b\\,d = ${n2(q.phiVc)}\\ \\text{tonf}`} ref_="E.060 11.12.1.1; b: largo del paño, d: hasta la malla vertical" />
          <TablaMem titulo={T(`Corte fuera del plano V${eje} (cm, tonf)`)} cab={["Paño", "b", "d", "ϕVc", "Combinación", "Vu", "D/C", "Estado"]}
                    filas={q.paneles.map((p, j) => [numeroPano(sec, p.panel), n1(p.b), n1(p.d), n2(p.phiVc), j === 0 && f ? f.combo : "", j === 0 && f ? n2(f.Vu) : "",
                      j === 0 ? n3(q.dc) : "", j === 0 ? <Estado ok={q.cumple} /> : ""])} />
        </div>); })}

      {(r.zona_vigas ?? []).length > 0 && (<>
        <H3>4.{ejesCorte.length + (r.friccion && Object.keys(r.friccion).length > 0 ? 1 : 0) + Object.keys(r.corte_fuera_plano ?? {}).length + 1}. Zona bajo vigas perpendiculares</H3>
        <Ec f={"b_{ef} = b + 2t\\ \\text{a cada lado},\\qquad \\phi M_n = 0.9\\,A_s f_y\\left(d - \\frac{a}{2}\\right),\\quad a = \\frac{A_s f_y}{0.85 f'_c\\,b_{ef}}"} ref_="E.060 21.9.3.5; As: malla vertical de una cara en el ancho efectivo" />
        <TablaMem titulo={T("Zona bajo vigas perpendiculares (cm, cm², tonf·m)")} cab={["Viga", "Paño", "b", <Sub b="b" s="ef" />, "As", "d", "Mu", "ϕMn", "D/C", "Estado"]}
                  filas={(r.zona_vigas ?? []).map((z) => [z.viga, numeroPano(sec, z.panel), n1(z.b), n1(z.b_ef), n2(z.As), n1(z.d), n2(z.Mu), n2(z.phiMn), n3(z.dc), <Estado ok={z.cumple} />])} />
      </>)}

      {/* 5 ------------------------------------------------------------------------------------------------ */}
      <H2>5. Cuantías del alma</H2>
      <Ec f={"\\begin{gathered} \\rho_h \\ge 0.0025 \\qquad \\rho_v \\ge 0.0025 + 0.5\\left(2.5 - \\frac{h_m}{l_m}\\right)(\\rho_h - 0.0025) \\ge 0.0025 \\\\ s \\le \\min(3t,\\ 40\\ \\text{cm}) \\end{gathered}"} ref_="E.060 11.10.7 y 11.10.10" />
      {/* Antes un párrafo con las reglas en palabras; ahora fórmulas, con la cláusula al pie (en 21.9.4.3, Acv = t·lm) */}
      <Ec f={"\\rho_v \\ge \\rho_h\\ \\ \\text{si}\\ \\frac{h_m}{l_m} \\le 2 \\qquad t \\ge \\max\\!\\left(\\frac{h_u}{25},\\ 15\\ \\text{cm}\\right)"} ref_="E.060 21.9.5.2 y 21.9.3.2" />
      <Ec f={"\\text{dos capas si}\\ \\ t \\ge 20\\ \\text{cm}\\ \\ \\text{o}\\ \\ V_u > 0.53\\sqrt{f'_c}\\,t\\,l_m"} ref_="E.060 21.9.4.3" />
      <TablaMem titulo={T("Refuerzo distribuido por paño (ρ en %, s en cm)")} cab={["Paño", "Horizontal", <Sub b="ρ" s="h" />, "Vertical", <Sub b="ρ" s="v" />, <Sub b="ρ" s="v,mín" />, <Sub b="s" s="máx" />, "Estado"]}
                filas={r.cuantias.filas.map((f) => f.es_borde
                  ? [numeroPano(sec, f.panel), <i>elemento de borde</i>, "—", `ver 3.${planos.length + 1}`, "—", "—", "—", "No aplica"]
                  : [numeroPano(sec, f.panel), armado(f.cortinas ?? 2, f.d_h ?? "—", f.s_h), pct(f.rho_h), <>{armado(f.cortinas ?? 2, f.d_v ?? "—", f.s_v)}{f.grapas && f.grapas !== "ninguna" ? ` + grapas Ø3/8"@${n1(f.s_grapas ?? 0)}${f.grapas === "alternadas" ? " alt." : ""}` : ""}</>,
                    pct(f.rho_v), pct(f.rho_v_min), n1(f.s_max), <Estado ok={f.cumple} />])} />
      {(r.empalmes ?? []).length > 0 && (
        <TablaMem titulo={T("Empalme del refuerzo vertical (cm)")} cab={["Barra", <Sub b="L" s="s" />, <><Sub b="L" s="s" /> en h crítica</>]}
                  filas={(r.empalmes ?? []).map((e) => [`Ø${e.d}`, e.Ls != null ? n1(e.Ls) : "mecánico", e.Ls_critica != null ? n1(e.Ls_critica) : "mecánico"])} />
      )}
      {/* Solo las fallas, con su valor y cláusula: las reglas ya están en las fórmulas de arriba */}
      {(() => {
        const capas = r.cuantias.filas.filter((f) => f.cumple_capas === false), grapas = r.cuantias.filas.filter((f) => f.cumple_grapas === false);
        const espesor = r.cuantias.filas.filter((f) => f.cumple_espesor === false);
        return capas.length + grapas.length + espesor.length > 0 && (
          <P>
            {capas.length > 0 && <b>Paños con una sola capa que requieren dos (21.9.4.3): {capas.map((f) => numeroPano(sec, f.panel)).join(", ")}. </b>}
            {grapas.length > 0 && <b>Paños con <TexT f={"\\rho_v > 1\\,\\%"} /> sin grapas en el alma (11.10.9): {grapas.map((f) => numeroPano(sec, f.panel)).join(", ")}. </b>}
            {espesor.length > 0 && <b>Espesor del alma menor que el mínimo (21.9.3.2): {espesor.map((f, j) => (
              <Fragment key={f.panel}>{j ? ", " : ""}{numeroPano(sec, f.panel)} <span className="whitespace-nowrap">(<TexT f={`t = ${n1(f.t)} < ${n1(f.t_min)}\\ \\text{cm}`} />)</span></Fragment>))}.</b>}
          </P>
        );
      })()}

      {/* 6 ------------------------------------------------------------------------------------------------ */}
      <H2>6. Resumen</H2>
      <TablaMem cab={["Verificación", "Valor", "Estado"]} filas={[
        ["Flexocompresión biaxial", n3(r.flexocompresion.dc), <Estado ok={r.flexocompresion.cumple} />],
        ...Object.entries(r.corte).map(([eje, c]) => [`Cortante por capacidad V${eje}`, n3(c.dc), <Estado ok={c.cumple} />]),
        ...Object.entries(r.friccion ?? {}).map(([eje, q]) => [`Corte por fricción V${eje}`, n3(q.dc), <Estado ok={q.cumple} />]),
        ...Object.entries(r.corte_fuera_plano ?? {}).map(([eje, q]) => [`Corte fuera del plano V${eje}`, n3(q.dc), <Estado ok={q.cumple} />]),
        ...((r.zona_vigas ?? []).length ? [["Zona bajo vigas perpendiculares", n3(Math.max(...(r.zona_vigas ?? []).map((z) => z.dc))), <Estado ok={(r.zona_vigas ?? []).every((z) => z.cumple)} />]] : []),
        ["Elementos de borde", r.resumen.requiere_bordes ? "requeridos" : "no requeridos", <Estado ok={cumpleBordes} />],
        ["Refuerzo transversal de bordes", `${tb.filter((z) => z.cumple).length} de ${tb.length} zonas`, <Estado ok={tb.every((z) => z.cumple)} />],
        ["Cuantías del alma", `${r.cuantias.filas.filter((f) => f.cumple && !f.es_borde).length} de ${r.cuantias.filas.filter((f) => !f.es_borde).length} almas`, <Estado ok={r.cuantias.cumple} />],
      ]} />
      <P>Resultado: la placa <b>{r.resumen.cumple ? "cumple" : "no cumple"}</b>.</P>

      <H3>6.1. Acero por metro de altura</H3>
      <TablaMem titulo={T("Acero por metro de altura, sin traslapes ni anclajes")} cab={["Refuerzo", "Detalle", "As (cm²)", "kg/m"]} filas={[
        ...acero.longitudinal.map((q) => ["Longitudinal", `${q.n}Ø${q.d}`, n2(q.As), n2(q.kg)]),
        ...acero.horizontal.map((q) => [`Malla horizontal, paño ${q.panel}`, q.texto, "", n2(q.kg)]),
        ...acero.transversal.map((q) => [`Estribos y grapas ${q.zona}`, q.texto, "", n2(q.kg)]),
        [<b>Total</b>, "", <b>{n2(acero.longitudinal.reduce((s, q) => s + q.As, 0))}</b>, <b>{n2(acero.kgL + acero.kgH + acero.kgT)}</b>],
      ]} />

      {/* Anexo -------------------------------------------------------------------------------------------- */}
      <H2>Anexo A. Plano de refuerzo</H2>
      <FigPlano sec={sec} label={label} nivel={nivel} fc={fc} fy={fy} n={++fig} />
    </>
  );
}

/** Un caso de compresión de borde: números y figura con la distribución de deformaciones. */
function CasoMemoria({ pl, i, r, k, eta, fc, n }: { pl: PlanoBorde; i: number; r: ResultadoMuro; k: number; eta: number; fc: number; n: number }) {
  const c = pl.critico;
  const kTxt = k !== 1 ? `(${k})\\,` : "";
  const mv = c.V ? (100 * Math.abs(c.M)) / (4 * Math.abs(c.V)) : null;
  // Caja del gráfico: la sección y, debajo o a la derecha según el eje de compresión, la franja de deformaciones
  const horizontal = pl.theta === 0 || pl.theta === 180;
  // Extra: banda de cotas (c, c lím y Lc si se confina) y deformaciones (CasoBorde, graficosMuro.tsx); sin título, que
  // repetiría el H3 del caso
  const h = altoSeccion(r.seccion, horizontal ? 552 : 320, horizontal ? 200 + (pl.requiere ? 18 : 0) : 48, 250, 440);
  return (
    <div>
      <H3>3.{i + 1}. Caso {i + 1}: {NOMBRE_CASO_BORDE[pl.theta]?.toLowerCase() ?? `θ = ${pl.theta}°`}</H3>
      {/* Las fuerzas del caso como fórmula, no en un párrafo; εs (definida en la entrada de 3) con los decimales de la figura */}
      <P>Gobierna <b>{c.combo}</b>, extremo {extremo(c.ubicacion)}.</P>
      <Ec f={`P_u = ${n2(c.P)}\\ \\text{tonf} \\quad\\ M_u = ${n2(c.M)}\\ \\text{tonf·m}${c.V !== undefined ? ` \\quad\\ V_u = ${n2(c.V)}\\ \\text{tonf}` : ""} \\quad\\ \\varepsilon_s = ${c.es.toFixed(5)}`} />
      {r.bordes.metodo === "esfuerzos"
        ? <Ec f={`\\sigma_u = ${n2(r.bordes.sigma_manual ?? pl.sigma_max ?? 0)}\\ \\text{kgf/cm}^2 \\;${(r.bordes.sigma_manual ?? pl.sigma_max ?? 0) >= 0.2 * fc ? "\\ge" : "<"}\\; 0.2 f'_c = ${n1(0.2 * fc)} \\;\\Rightarrow\\; \\text{${pl.requiere ? "requiere borde" : "no requiere borde"}} \\qquad (\\text{se descontinúa con } \\sigma < 0.15 f'_c = ${n1(r.bordes.sigma_descontinuar ?? 0.15 * fc)})`} ref_="Método de esfuerzos, E.060 21.9.7.5" />
        : <Ec f={`c_{\\text{lím}} = \\frac{${n1(pl.lm)}}{600\\,${kTxt}(${eta.toFixed(4)})} = ${n2(pl.c_lim)}\\ \\text{cm} \\qquad c = ${n2(c.c)}\\ \\text{cm} ${c.c >= pl.c_lim ? "\\ge" : "<"} c_{\\text{lím}} \\;\\Rightarrow\\; \\text{${pl.requiere ? "requiere borde" : "no requiere borde"}}`} />}
      {pl.requiere && <Ec f={`l_c = \\max(${n2(pl.c_menos_01lw)},\\ ${n2(pl.c_medio)}${pl.ala_mas_30 ? `,\\ ${n2(pl.ala_mas_30)}` : ""}) =${n2(pl.l_conf_exacto)} \\to ${n1(pl.l_conf)}\\ \\text{cm}${pl.h_conf !== undefined ? ` \\quad\\ h_{conf} = \\max\\!\\left(${n2(pl.lm / 100)},\\ ${mv !== null ? n2(mv / 100) : "\\text{—}"}\\right) = ${n2(pl.h_conf / 100)}\\ \\text{m}` : ""}`} />}
      <Ec f={`\\sigma_{\\text{máx}} = ${n2(pl.sigma_max ?? c.sigma)}\\ \\text{kgf/cm}^2 \\;${(pl.sigma_max ?? c.sigma) >= 0.2 * fc ? "\\ge" : "<"}\\; 0.2 f'_c = ${n1(pl.sigma_lim)}\\ \\text{kgf/cm}^2`} />
      <figure className="my-3">
        {/* Sin subtítulo: c, c lím y Lc van en las cotas de la figura y en la fórmula de encima */}
        <Fig w={600} h={h}><CasoBorde r={r} pl={pl} w={600} h={h} p={PM} subtitulo={false} titulo={false} /></Fig>
        <Pie n={n}>Eje neutro y deformaciones del caso {i + 1}.</Pie>
      </figure>
    </div>
  );
}

/** Desarrollo de la combinación de corte que gobierna: intersección con la curva nominal y amplificación. `tabla` y `n`:
 *  título de su tabla y número de su figura, que la memoria numera en orden de lectura. */
function DesarrolloCorte({ r, eje, f, phiV, phiVn, ampMin, R, tabla, n }: { r: ResultadoMuro; eje: string; f: FilaCorte; phiV: number; phiVn: number; ampMin: number; R: number; tabla: string; n: number }) {
  const it = f.interseccion;
  return (
    <>
      {/* Como en los casos de borde: el párrafo dice qué gobierna y la carga axial va en fórmula; solo hace falta donde
          se lee Mn a esa Pu (sin Mn, Vu = Vua) */}
      <P>Gobierna <b>{f.combo}</b>, extremo {extremo(f.ubicacion)}.</P>
      {f.Mn !== null && <Ec f={`P_u = ${n2(f.P)}\\ \\text{tonf}`} />}
      {it && (
        <>
          <TablaMem titulo={tabla} cab={["Punto", <><Sub b="P" s="n" /> (tonf)</>, "Mn (tonf·m)"]}
                    filas={[["1", n3(it.P1), n3(it.M1)], ["2", n3(it.P2), n3(it.M2)]]} />
          <Ec f={`\\begin{aligned} M_n &= M_{n1} + \\frac{P_u - P_{n1}}{P_{n2} - P_{n1}}\\,(M_{n2} - M_{n1}) \\\\ &= ${n3(it.M1)} + ${it.alfa.toFixed(4)}\\,(${n3(it.M2)} - ${n3(it.M1)}) = ${n3(it.M)}\\ \\text{tonf·m} \\end{aligned}`} />
        </>
      )}
      {/* Mpr (informativo) en su propia línea, con su curva en la fórmula y no en una nota; la cláusula de la tracción, al pie */}
      {f.Mn !== null && <Ec f={`\\chi = \\frac{${n2(f.Mn)}}{${n2(Math.abs(f.Mua))}} = ${n2(f.chi)} \\qquad \\text{factor} = \\min(\\max(\\chi,\\ ${ampMin}),\\ ${R}) = ${n2(f.factor)}`} />}
      {f.Mn !== null && f.Mpr ? <Ec f={`M_{pr} = ${n2(f.Mpr)}\\ \\text{tonf·m} \\qquad (1.25\\,f_y,\\ \\phi = 1,\\ \\text{informativo})`} /> : null}
      {(f.fac_traccion ?? 1) < 1 && <Ec f={`V_c\\left(1 - \\frac{N_u}{35\\,A_g}\\right) = ${n2(f.Vc)}\\ \\text{tonf} \\qquad \\phi V_n = ${n2(f.phiVn)}\\ \\text{tonf}`} ref_="E.060 11.10.6, con tracción axial" />}
      <Ec f={`V_u = ${n2(f.factor)} \\times ${n2(f.Vua)} = ${n2(f.Vu)}\\ \\text{tonf} \\qquad \\frac{D}{C} = \\frac{${n2(f.Vu)}}{${n2(f.phiVn ?? phiVn)}} = ${n3(f.dc)} \\;${f.dc <= 1 ? "\\le" : ">"}\\; 1 \\qquad (\\phi_v = ${phiV.toFixed(2)})`} />
      {f.Mn !== null && (
        <figure className="my-3">
          <Fig w={600} h={360}><GraficoInterseccionCorte r={r} eje={eje} f={f} w={600} h={360} p={PM} simple /></Fig>
          <Pie n={n}>Momento nominal a la carga <Sub b="P" s="u" />.</Pie>
        </figure>
      )}
    </>
  );
}

/** Ancho útil de la hoja y alto máximo del plano (px); escala máxima (px/m) para que una placa corta no salga enorme. */
const ANCHO_PLANO = 588, ALTO_PLANO = 620, ESCALA_PLANO = 200, MARGEN_PLANO = 6;

/** Plano de la placa: el mismo de la vista AUTOCAD (lib/planoMuro.ts + VistaPlanoMuro), encuadrado en la hoja. */
function FigPlano({ sec, label, nivel, fc, fy, n }: { sec: SeccionMuro; label: string; nivel: string; fc: number; fy: number; n: number }) {
  const plano = useMemo(() => planoMuro(sec, { label, nivel }, fc, fy), [sec, label, nivel, fc, fy]);
  const [x0, y0, x1, y1] = plano.caja;
  const km = Math.min((ANCHO_PLANO - 2 * MARGEN_PLANO) / (x1 - x0), (ALTO_PLANO - 2 * MARGEN_PLANO) / (y1 - y0), ESCALA_PLANO);
  const W = (x1 - x0) * km + 2 * MARGEN_PLANO, H = (y1 - y0) * km + 2 * MARGEN_PLANO;
  return (
    <figure className="my-3" style={TINTA_HOJA}>
      <Fig w={W} h={H}>
        <VistaPlanoMuro plano={plano} X={(xc) => MARGEN_PLANO + (xc / 100 - x0) * km} Y={(yc) => H - MARGEN_PLANO - (yc / 100 - y0) * km} k={km / 100} minTexto={5.5} />
      </Fig>
      <Pie n={n}>Armado de {label} - {nivel}.</Pie>
    </figure>
  );
}

const ANCHO_HOJA = 700;

export function ModalMemoriaMuro() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const ms = useMuroStore();
  const zm = useZoomMemoria(ANCHO_HOJA), { zoom, visor } = zm;
  const hoja = useRef<HTMLDivElement>(null);
  const id = ms.muroActivo;
  const r = id ? ms.resultados[id] : undefined;
  if (!id || !r) {
    return (
      <VentanaModal titulo="Memoria de cálculo" ancho={420} onCerrar={cerrar}>
        <p className="px-4 py-6 text-center text-[11px] text-[var(--sb-text-dim)]">Abra una placa (clic en una placa de la planta) y calcúlela para generar su memoria de cálculo.</p>
      </VentanaModal>
    );
  }
  const [nivel, label] = id.split("|");
  const barra = (
    <BarraMemoria hoja={hoja} nombre={`Placa ${label}`} zoom={zm}>
      <span className="text-[var(--sb-text)]">Placa {label} · {nivel}</span>
      {ms.pendiente[id] && <span className="text-[var(--sb-label-orange)]">resultados desactualizados: pulse «Calcular» en la placa</span>}
      {modoBackend() !== "electron" && <span>(diseño de placas: app de escritorio)</span>}
    </BarraMemoria>
  );
  return (
    // El elemento ya va en la barra: el título de la ventana no lo repite (M-19)
    <VentanaModal titulo="Memoria de cálculo" ancho={900} alto={660} onCerrar={cerrar} barra={barra} redimensionable>
      <div ref={visor} className="min-h-full w-fit min-w-full bg-[#e5e7eb] p-4 dark:bg-[#2a2f36]">
        <div ref={hoja} className="sb-imprimible mx-auto select-text bg-white px-14 py-12 font-serif text-[13px] leading-[1.45] text-black shadow-md" style={{ zoom, width: ANCHO_HOJA }}>
          <MemoriaMuro r={r} id={id} fuente={ms.fuenteCargas[id]} />
        </div>
      </div>
    </VentanaModal>
  );
}
