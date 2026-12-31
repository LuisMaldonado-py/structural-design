// Memoria de cálculo de una franja de losa: mismo estilo libro que las memorias de vigas, columnas, muros y zapatas
// (piezasMemoria.tsx). Las figuras son los gráficos del panel «Franja» (graficosLosa.tsx) con la paleta de la memoria.
// Datos, análisis, flexión, corte, deflexiones, acero de temperatura y armado, cada verificación con su cláusula.
// Las tablas por sección tienen el formato de la de flexión de vigas: Concepto · Unidad · una columna por sección.
import { useRef, type ReactNode } from "react";
import { fmt2, formatoCota } from "../../lib/geometria";
import { useBeamStore } from "../../store/useBeamStore";
import { nivelLosas, useLosaStore } from "../../store/useLosaStore";
import { pasoCorte, type FlexionSeccion, type ResultadoFranja, type ResultadoLosas, type TramoFranja } from "../../types/losaDTO";
import { NOMBRE_TRAMO, n2, useFranjaActiva } from "../views/FranjaView";
import { altoArmado, GraficoArmado, GraficoCortantes, GraficoMomentos, PALETA_LOSA_MEMORIA as PL } from "../views/graficosLosa";
import { Ec, Encabezado, Estado, Fig, H2, P, Pie, TablaMem, TablaParametros, TexT } from "./piezasMemoria";
import { VentanaModal } from "./VentanaModal";
import { BarraMemoria, useZoomMemoria } from "./VisorMemoria";

const ANCHO_HOJA = 700;
/** Columnas centradas de una tabla Concepto · Unidad · secciones: todas menos el concepto. */
const centradas = (n: number): number[] => Array.from({ length: n + 1 }, (_, i) => i + 1);

function MemoriaFranja({ f, r, nivel }: { f: ResultadoFranja; r: ResultadoLosas; nivel: string }) {
  const st = useLosaStore();
  const c = st.config;
  const modelo = nivelLosas(st, nivel);
  const t0 = f.tramos[0];
  const sec = st.secciones.find((s) => s.nombre === t0.seccion) ?? st.secciones[0];
  const al = f.tipo === "aligerada";
  // Paño que cruza la franja en su primer tramo: de él salen las cargas del metrado
  const xm = (t0.a + t0.b) / 2;
  const [px, py] = f.direccion === "X" ? [xm, f.c] : [f.c, xm];
  const pano = modelo.panos.find((p) => {
    const xs = p.poligono.map((q) => q[0]), ys = p.poligono.map((q) => q[1]);
    return px >= Math.min(...xs) && px <= Math.max(...xs) && py >= Math.min(...ys) && py <= Math.max(...ys);
  }) ?? modelo.panos[0];
  const d0 = f.tramos[0].deflexion;
  let fig = 0, tab = 0;
  const T = (t: string) => `Tabla ${++tab}. ${t}`;
  const unidad = al ? ((f.nervios ?? 1) > 1 ? "por doble vigueta" : "por vigueta") : "por metro";
  const minimo = f.tramos.some((t) => t.flexion.izq?.minimo || t.flexion.der?.minimo);
  // Signo según el resultado: ≤ si cumple, > si no
  const cmp = (v: number, lim: number) => `${n2(v)} ${v <= lim + 1e-9 ? "≤" : ">"} ${n2(lim)}`;
  // Secciones a lo largo de la franja, como las columnas de la hoja de cálculo: apoyo, tramo, apoyo, …
  type Col = { nombre: string; apoyo?: number; tramo?: TramoFranja };
  const cols: Col[] = [];
  f.tramos.forEach((t) => {
    if (t.izq !== null && !cols.some((q) => q.apoyo === t.izq)) cols.push({ nombre: `Apoyo ${t.izq + 1}`, apoyo: t.izq });
    cols.push({ nombre: `Tramo ${t.k + 1}`, tramo: t });
    if (t.der !== null) cols.push({ nombre: `Apoyo ${t.der + 1}`, apoyo: t.der });
  });
  // En un apoyo, la cara del tramo vecino que más pide
  const caras = (j: number) => f.tramos.flatMap((t) => [t.der === j ? ([t, "der", 1] as const) : null, t.izq === j ? ([t, "izq", 0] as const) : null]).filter((q): q is NonNullable<typeof q> => !!q);
  const flex = (q: Col): FlexionSeccion | undefined => q.tramo ? q.tramo.flexion.centro
    : caras(q.apoyo!).map(([t, lado]) => t.flexion[lado]).filter((x): x is FlexionSeccion => !!x).sort((a, b) => (b.as_req ?? 0) - (a.as_req ?? 0))[0];
  const defl = (q: Col): [TramoFranja, 0 | 1 | 2] | undefined => q.tramo ? [q.tramo, 2]
    : caras(q.apoyo!).map(([t, , k]) => [t, k] as [TramoFranja, 0 | 1]).sort((a, b) => b[0].deflexion.etapas.cmcv.m[b[1]] - a[0].deflexion.etapas.cmcv.m[a[1]])[0];
  // Como la tabla de flexión de vigas: el concepto (su símbolo como fórmula, TexT), la unidad y una columna por sección
  const fila = (concepto: ReactNode, u: string, g: (q: Col) => ReactNode): ReactNode[] => [concepto, u, ...cols.map(g)];
  const cab = ["Concepto", "Unidad", ...cols.map((q) => q.nombre)];
  const porTramo = (concepto: ReactNode, u: string, g: (t: TramoFranja) => ReactNode): ReactNode[] => [concepto, u, ...f.tramos.map(g)];
  const cabT = ["Concepto", "Unidad", ...f.tramos.map((t) => `Tramo ${t.k + 1}`)];
  const E = (t: TramoFranja, e: "cm" | "cmcv" | "sostenida") => t.deflexion.etapas[e];
  /** Valor de servicio en una sección: el de la cara que más pide en un apoyo, el del centro en un tramo. */
  const enDefl = (q: Col, v: (x: [TramoFranja, 0 | 1 | 2]) => ReactNode): ReactNode => { const x = defl(q); return x ? v(x) : "—"; };
  // Corte: cada extremo calculado; las filas del ensanche, solo si algún extremo lo lleva
  const extremos = f.tramos.flatMap((t) => (["izq", "der"] as const).flatMap((k) => (t.corte[k] ? [{ q: t.corte[k]!, nombre: `T${t.k + 1} ${k}.` }] : [])));
  const conEnsanche = al && extremos.some((e) => e.q.ensanche !== "sin");
  const filaCorte = (concepto: ReactNode, u: string, g: (q: (typeof extremos)[number]["q"]) => ReactNode): ReactNode[] => [concepto, u, ...extremos.map((e) => g(e.q))];
  const sost = `CM+${+c.cv_sostenida.toFixed(2)}CV`;          // carga sostenida, p. ej. CM+0.3CV
  const porCoef = c.criterio_corte === "coeficientes", alargados = !!c.cortes_diagrama, multiplo = `largos a múltiplos de ${Math.round(pasoCorte(c) * 100)} cm`;
  // Acero de temperatura: una fila por cada sección aligerada que cruza la franja (cada una con su hf)
  const propias = r.temperatura?.secciones.filter((q) => f.tramos.some((t) => t.seccion === q.seccion));
  const temp = r.temperatura ? (propias?.length ? propias : r.temperatura.secciones) : null;
  return (
    <>
      <Encabezado elemento={al ? "Losas aligeradas" : "Losas macizas"} detalle={`Franja ${f.id} · ${nivel} · h = ${formatoCota(sec.h)}`} />

      <H2>1. Datos</H2>
      <TablaParametros titulo={T("Sección, materiales y cargas")} filas={[
        ["h", `${fmt2(sec.h)} m`, "Peralte de la losa"],
        ["d", `${fmt2(t0.d)} m`, "Peralte efectivo"],
        ["f'_c", `${c.fc} kgf/cm²`, "Resistencia a la compresión del concreto"],
        ["f_y", `${c.fy} kgf/cm²`, "Fluencia del acero"],
        ["\\text{CM}", `${fmt2(pano?.cm ?? 0)} tonf/m²`, "Carga muerta, con el peso propio"],
        ["\\text{CV}", `${fmt2(pano?.cv ?? 0)} tonf/m²`, "Carga viva"],
      ]} />

      <H2>2. Análisis</H2>
      {/* El párrafo dice el método; las rigideces agrietadas, como fórmula */}
      <P>Piso analizado por elementos finitos: losas como placas delgadas con su sección real y malla de {fmt2(c.tam_malla)} m ({r.elementos} elementos), vigas{r.chatas?.length ? " y vigas chatas" : ""} como barras, columnas y muros como apoyos, con las rigideces agrietadas.{c.extremos_apoyados !== false ? " Extremos de viguetas sin losa que continúe, simplemente apoyados (momento liberado en el borde)." : ""} Momentos y cortantes de la franja de {fmt2(f.ancho)} m, a la cara de los apoyos, {r.alternancia ? `envolvente de ${r.alternancia.casos.length} casos con la carga viva alternada entre paños (E.060 8.9.2); deflexiones, con el caso más desfavorable de cada tramo` : "sin alternancia de carga viva"}.</P>
      <Ec f={`\\text{Losa: } m_{11} = ${c.mod_losa}${al ? `,\\ m_{22} = m_{12} = ${c.mod_transversal}` : ""} \\qquad \\text{Vigas: } I = ${c.mod_viga}\\,I_g,\\ J = ${c.mod_torsion_viga}\\,J_g`} ref_="Rigideces agrietadas" />
      <figure className="my-3">
        <Fig w={600} h={240}><GraficoMomentos f={f} w={600} h={240} p={PL} /></Fig>
        <Pie n={++fig}>{r.alternancia ? "Envolvente de momentos" : "Momentos"} de la franja (tonf·m {unidad}).</Pie>
      </figure>

      <H2>3. Flexión</H2>
      <Ec f={"A_s = \\frac{0.85 f'_c b}{f_y}\\left(d - \\sqrt{d^2 - \\frac{2 M_u}{\\phi\\,0.85 f'_c b}}\\right),\\quad \\phi = 0.90"} ref_="E.060 10.2" />
      {al
        ? <Ec f={`A_{s,mín}^+ = \\frac{0.7\\sqrt{f'_c}}{f_y}\\,b_w d \\qquad A_{s,mín}^-:\\ \\phi M_n = 1.2\\,M_{cr}^- \\qquad A_{s,máx} = 0.75\\,A_{sb}`}
              ref_={<>E.060 10.5 y 10.3.4{c.considerar_4_3 && <> · basta 4/3 del <TexT f="A_s" /> calculado</>}</>} />
        : <Ec f={`A_{s,inf} \\ge ${c.cuantia_inferior}\\,b\\,h \\qquad A_{s,sup} \\ge ${c.cuantia_superior}\\,b\\,h \\qquad s \\le 3h,\\ 40\\ \\text{cm}`}
              ref_={<>E.060 9.7.2, 10.5.4 y 9.8.1 · en los apoyos, con bastones, al menos <TexT f={`${c.cuantia_inferior}\\,b\\,h`} /></>} />}
      {/* Momento mínimo del apoyo extremo: como fórmula, no en la nota */}
      {al && c.momento_minimo_borde && <Ec f={"M_u^- \\ge \\frac{w_u\\,\\ell_n^2}{24}"} ref_={<>Apoyo extremo{minimo && <> · bastón <TexT f={"\\ell_n/5"} /> donde rige</>}</>} />}
      <TablaMem titulo={T(`Diseño por flexión (${unidad})`)} cab={cab} centro={centradas(cols.length)} filas={[
        fila(<TexT f="M_u" />, "tonf·m", (q) => n2(flex(q)?.mu)),
        fila(<TexT f="A_s" despues=" del análisis" />, "cm²", (q) => n2(flex(q)?.as_calc)),
        fila(<TexT f="A_{s,mín}" />, "cm²", (q) => n2(flex(q)?.as_min)),
        fila(<TexT f="A_{s,máx}" />, "cm²", (q) => n2(flex(q)?.as_max)),
        fila(<TexT f="A_s" despues=" requerido" />, "cm²", (q) => n2(flex(q)?.as_req)),
        fila("Acero colocado", "-", (q) => flex(q)?.barras ?? "—"),
        fila(<TexT f="A_s" despues=" colocado" />, "cm²", (q) => n2(flex(q)?.as_col)),
        fila(<TexT f={"\\phi M_n"} />, "tonf·m", (q) => n2(flex(q)?.phi_mn)),
        fila("D/C", "-", (q) => { const x = flex(q); return x ? <b>{n2(x.dc)}</b> : "—"; }),
      ]} />

      <H2>4. Corte</H2>
      <Ec f={al ? "\\phi V_c = \\phi\\,1.1 \\cdot 0.53\\sqrt{f'_c}\\,b_w\\,d,\\qquad \\phi = 0.85" : "\\phi V_c = \\phi\\,0.53\\sqrt{f'_c}\\,b\\,d,\\qquad \\phi = 0.85"}
          ref_={<>E.060 11.3.1.1{al ? " y 8.11.8" : ""} · <TexT f="V_u" /> a d de la cara{conEnsanche && <> · ensanche alternado (<TexT f={"b_w + 15\\ \\text{cm}"} />) o corrido (40 cm, sin el 1.1)</>}</>} />
      <TablaMem titulo={T(`Verificación por corte (${unidad})`)} cab={["Concepto", "Unidad", ...extremos.map((e) => e.nombre)]} centro={centradas(extremos.length)}
                filas={[
                  filaCorte(<TexT f="V_u" />, "tonf", (q) => n2(q.vu)),
                  ...(conEnsanche ? [
                    filaCorte(<TexT f={"\\phi V_c"} despues=" sin ensanche" />, "tonf", (q) => n2(q.phi_vc)),
                    filaCorte("Ensanche", "-", (q) => (q.ensanche === "sin" ? "—" : q.ensanche)),
                    filaCorte("Largo del ensanche", "m", (q) => (q.largo ? `${n2(q.largo)} (${q.ladrillos} lad.)` : "—")),
                    filaCorte(<TexT f={"\\phi V_c"} despues=" con ensanche" />, "tonf", (q) => n2(q.phi_vc_final)),
                  ] : [filaCorte(<TexT f={"\\phi V_c"} />, "tonf", (q) => n2(q.phi_vc_final))]),
                  filaCorte("D/C", "-", (q) => <b>{n2(q.dc)}</b>),
                ]} />
      <figure className="my-3">
        <Fig w={600} h={210}><GraficoCortantes f={f} w={600} h={210} p={PL} /></Fig>
        <Pie n={++fig}>{r.alternancia ? "Envolvente de cortantes" : "Cortantes"} de la franja (tonf {unidad}).</Pie>
      </figure>

      <H2>5. Deflexiones</H2>
      <Ec f={"I_e = \\left(\\frac{M_{cr}}{M_a}\\right)^3 I_g + \\left[1 - \\left(\\frac{M_{cr}}{M_a}\\right)^3\\right] I_{cr} \\le I_g"}
          ref_="E.060 9.6.2.3 · acero en compresión con 2n" />
      <Ec f={`I_g = ${d0.ig}\\ \\text{cm}^4 \\qquad M_{cr}^+ = ${n2(d0.mcr_pos)}\\ \\text{tonf·m} \\qquad M_{cr}^- = ${n2(d0.mcr_neg)}\\ \\text{tonf·m}`} />
      <TablaMem titulo={T("Momentos de servicio e inercias efectivas")} cab={cab} centro={centradas(cols.length)} filas={[
        fila(<TexT f="M_{CM}" />, "tonf·m", (q) => enDefl(q, ([t, k]) => n2(E(t, "cm").m[k]))),
        fila(<TexT f="M_{CM+CV}" />, "tonf·m", (q) => enDefl(q, ([t, k]) => n2(E(t, "cmcv").m[k]))),
        fila(<TexT f={`M_{${sost}}`} />, "tonf·m", (q) => enDefl(q, ([t, k]) => n2(E(t, "sostenida").m[k]))),
        fila(<TexT f="I_{cr}" />, "cm⁴", (q) => enDefl(q, ([t, k]) => t.deflexion.icr[k])),
        fila(<TexT f="I_{e,CM}" />, "cm⁴", (q) => enDefl(q, ([t, k]) => E(t, "cm").ie[k])),
        fila(<TexT f="I_{e,CM+CV}" />, "cm⁴", (q) => enDefl(q, ([t, k]) => E(t, "cmcv").ie[k])),
        fila(<TexT f={`I_{e,${sost}}`} />, "cm⁴", (q) => enDefl(q, ([t, k]) => E(t, "sostenida").ie[k])),
      ]} />
      <Ec f={"I_e = \\tfrac14(I_{e1} + I_{e2} + 2 I_{em}) \\qquad I_e = \\tfrac13(I_{e,cont} + 2 I_{em}) \\qquad I_e = I_{em}"} ref_="E.060 9.6.2.4: dos extremos continuos, uno, ninguno" />
      <Ec f={"\\Delta = \\delta\\,\\frac{I_g}{I_e},\\qquad \\delta = \\frac{5\\,\\ell_n^2}{48\\,E_c I_g}\\left[M_s - 0.1\\,(M_a + M_b)\\right]"} />
      <Ec f={`\\Delta_{dif} = \\lambda_\\Delta\\,\\Delta_{sost},\\quad \\lambda_\\Delta = \\frac{\\xi}{1 + 50\\rho'},\\quad \\xi = ${c.xi} \\qquad \\Delta_{i,CV} = \\Delta_{CM+CV} - \\Delta_{CM}`} ref_="E.060 9.6.2.5" />
      {/* Ie, Ig/Ie, δ y Δ en los tres estados de carga, en ese orden: CM · CM+CV · sostenida */}
      <TablaMem titulo={T("Deflexiones inmediatas y diferidas")} cab={cabT} centro={centradas(f.tramos.length)} filas={[
        porTramo(<TexT f={"\\ell_n"} />, "m", (t) => n2(t.ln)),
        porTramo("Tipo", "-", (t) => NOMBRE_TRAMO[t.tipo]),
        porTramo(<TexT f="I_e" despues=" (CM · CM+CV · sost.)" />, "cm⁴", (t) => `${E(t, "cm").ie_prom} · ${E(t, "cmcv").ie_prom} · ${E(t, "sostenida").ie_prom}`),
        porTramo(<TexT f="I_g/I_e" />, "-", (t) => `${n2(E(t, "cm").factor)} · ${n2(E(t, "cmcv").factor)} · ${n2(E(t, "sostenida").factor)}`),
        porTramo(<TexT f={"\\delta"} />, "mm", (t) => `${n2(E(t, "cm").elastica)} · ${n2(E(t, "cmcv").elastica)} · ${n2(E(t, "sostenida").elastica)}`),
        porTramo(<TexT f={"\\Delta"} />, "mm", (t) => `${n2(t.deflexion.inmediata_cm)} · ${n2(t.deflexion.inmediata_cmcv)} · ${n2(t.deflexion.sostenida)}`),
        porTramo(<TexT f={"\\lambda_\\Delta"} />, "-", (t) => n2(t.deflexion.lambda)),
        porTramo(<TexT f={`\\Delta_{i,CV} \\le \\ell/${d0.denominador_cv}`} />, "mm", (t) => cmp(t.deflexion.inmediata_cv, t.deflexion.limite_cv)),
        porTramo(<TexT f={"\\Delta_{dif}"} />, "mm", (t) => n2(t.deflexion.diferida)),
        ...(d0.denominador_total ? [porTramo(<TexT f={`\\Delta_{dif} + \\Delta_{i,CV} \\le \\ell/${d0.denominador_total}`} />, "mm", (t) => cmp(t.deflexion.total, t.deflexion.limite_total ?? 0))] : []),
        ...(f.tramos.some((t) => t.deflexion.contraflecha > 0) ? [porTramo("Contraflecha", "mm", (t) => n2(t.deflexion.contraflecha))] : []),
        porTramo("D/C", "-", (t) => <b>{n2(t.deflexion.dc)}</b>),
      ]} />
      <P>Tabla 9.2 de la E.060: {c.techo ? "techo" : "piso"} {f.carga ? `que soporta el tabique ${f.carga}, susceptible de dañarse` : d0.denominador_total === 480 ? "con elementos no estructurales que pueden dañarse" : d0.denominador_total === 240 ? "con elementos no estructurales que no se dañan" : "sin elementos no estructurales ligados"}.</P>

      {al && temp && <>
        <H2>6. Acero de temperatura</H2>
        <Ec f={"A_{s,temp} = 0.0018 \\cdot 100 \\cdot h_f \\qquad s \\le 5\\,h_f"} ref_="E.060 9.7.2 y 9.7.3 · perpendicular a las viguetas" />
        <TablaMem titulo={T("Acero de temperatura (por metro)")} cab={["Sección", <TexT f="h_f" despues=" (m)" />, <TexT f="A_{s,temp}" despues=" (cm²)" />, <TexT f="s_{máx}" despues=" (m)" />, "Acero", <TexT f="A_s" despues=" colocado (cm²)" />, ""]} centro={[0]}
                  filas={temp.map((q) => [q.seccion, n2(q.hf), n2(q.as_req), n2(q.s_max), r.temperatura!.texto, n2(r.temperatura!.as_col), <Estado key={q.seccion} ok={q.cumple} />])} />
      </>}

      <H2>{al && temp ? 7 : 6}. Armado</H2>
      {porCoef && <Ec f={`x_{sup} ${alargados ? "\\ge" : "="} \\frac{\\ell_n}{3}\\ \\left(\\text{extremo: }\\frac{\\ell_n}{5}\\right) \\qquad x_{inf} ${alargados ? "\\le" : "="} \\frac{\\ell_n}{5}\\ \\left(\\text{extremo: }\\frac{\\ell_n}{7}\\right) - \\max(d,\\ 12\\,d_b)`}
                      ref_={`Desde la cara del apoyo, no menos de ld · segundo bastón superior, 0.40 m menos · ${multiplo}`} />}
      {(!porCoef || alargados) && <>
        <Ec f={"x_{\\text{corte}} = x_{\\text{teórico}} + \\max(d,\\ 12\\,d_b) \\;\\ge\\; x_{\\text{crítica}} + l_d"} ref_={porCoef ? "E.060 12.10, donde el diagrama pide más" : "E.060 12.10"} />
        <Ec f={"x_{\\text{corte}} \\ge x_{\\text{inflexión}} + \\max\\left(d,\\ 12\\,d_b,\\ \\frac{\\ell_n}{16}\\right)"} ref_={`E.060 12.12.3, el bastón superior más largo${porCoef ? "" : ` · ${multiplo}`}`} />
      </>}
      {f.barras.some((b) => b.fijo || b.largo_fijo) && <P>El acero en negrita se fijó a mano.</P>}
      <figure className="my-3">
        <Fig w={600} h={altoArmado(f, PL)}><GraficoArmado f={f} w={600} p={PL} temperatura={r.temperatura?.texto} /></Fig>
        <Pie n={++fig}>Elevación con el armado.</Pie>
      </figure>
      <p className="mt-4 text-center text-[12.5px]">Resultado: <Estado ok={f.estado === "ok"} /> · D/C máximo {n2(f.dc)}</p>
      {f.fallas.map((q) => <P key={q}>{q}</P>)}
    </>
  );
}

export function ModalMemoriaLosa() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const { f, r, nivel } = useFranjaActiva();
  const setFranjaActiva = useLosaStore((s) => s.setFranjaActiva);
  const zm = useZoomMemoria(ANCHO_HOJA), { zoom, visor } = zm;
  const hoja = useRef<HTMLDivElement>(null);
  if (!f || !r || !nivel) {
    return (
      <VentanaModal titulo="Memoria de cálculo" ancho={420} onCerrar={cerrar}>
        <p className="px-4 py-6 text-center text-[11px] text-[var(--sb-text-dim)]">Diseñe las losas del nivel y abra una franja (doble clic en la planta).</p>
      </VentanaModal>
    );
  }
  const lista = [...r.franjas].sort((a, b) => b.dc - a.dc);
  const barra = (
    <BarraMemoria hoja={hoja} nombre={`Losa ${nivel} ${f.id}`} zoom={zm}>
      <select className="sb-input h-[19px] text-[10.5px]" title="Franja de la memoria" value={f.id} onChange={(e) => setFranjaActiva({ nivel, id: e.target.value })}>
        {lista.map((q) => <option key={q.id} value={q.id}>{q.id} · D/C {fmt2(q.dc)}{q.estado === "ok" ? "" : " ✕"}</option>)}
      </select>
    </BarraMemoria>
  );
  return (
    <VentanaModal titulo="Memoria de cálculo" ancho={900} alto={660} onCerrar={cerrar} barra={barra} redimensionable>
      <div ref={visor} className="min-h-full w-fit min-w-full bg-[#e5e7eb] p-4 dark:bg-[#2a2f36]">
        <div ref={hoja} className="sb-imprimible mx-auto select-text bg-white px-14 py-12 font-serif text-[13px] leading-[1.45] text-black shadow-md" style={{ zoom, width: ANCHO_HOJA }}>
          <MemoriaFranja f={f} r={r} nivel={nivel} />
        </div>
      </div>
    </VentanaModal>
  );
}
