import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { formatoCota } from "../../lib/geometria";
import { esCartela, hEn, textoPeralte } from "../../engine/perfilViga";
import { diamBarra } from "../../engine/aceros";
import { bastonesDelTramo } from "../../engine/bastones";
import { ldE060, nombreCasoDeflexion, peralteEfectivo, recalcularCapacidad, seccionesDePayload, separacionEstribo, verificarDeflexionViga, verificarFisuracionViga, verificarGanchos, Z_MAXIMO, type Recalculo } from "../../engine/capacidad";
import type { ResultadoTorsion } from "../../engine/torsion";
import { useBeamStore, vigaDe, type DestinoMemoria } from "../../store/useBeamStore";
import type { EdicionBarra, EdicionEstribo, PayloadDiseno, PielTramo, SistemaEstructural, VigaEdificio } from "../../types/beamDTO";
import type { LineaVerif } from "../../engine/bloquesTramo";
import { filaFlexion, indicesFlexion } from "../../engine/bloquesTramo";
import { FiguraArmado, FiguraCortante, FiguraDespiece, FiguraFlexion, FiguraTorsion, FiguraTresSecciones, textoEstribos } from "./FigurasMemoria";
import { calcularBloquesTramo } from "./ModalDisenoFlexionCorte";
import { Ec, Encabezado, Estado, H2, H3, P, TablaMem, TablaParametros, Tex } from "./piezasMemoria";
import { VentanaModal } from "./VentanaModal";
import { BarraMemoria, useZoomMemoria } from "./VisorMemoria";
import { sistemaDeViga, sistemaTramo } from "../../lib/sistemaViga";

const n2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "—");
const n1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : "—");
/** Estado del gancho: si no cabe es un aviso, no una falla. */
const estadoGancho = (cumple: boolean): ReactNode => (cumple ? <b>Cumple</b> : <b className="text-[#b45309]">Aviso</b>);
const estadoTexto = (t: string) => (t === "OK" ? "Cumple" : t === "NO" ? "No cumple" : t);
/** Segunda línea del encabezado de todas las memorias de vigas. */
const ELEMENTO = "Vigas de concreto armado";
/** Sistema estructural en pocas palabras para la tabla de datos. */
const sistemaCorto = (s: SistemaEstructural, motivoTramo: string | null): string => (motivoTramo ? `${motivoTramo}, solo gravedad`
  : ({ porticos: "Pórticos o dual tipo II", muros: "Muros o dual tipo I", albanileria: "Albañilería", no_sismica: "Solo gravedad" } as Record<string, string>)[s] ?? s);
const SIN_TORSOR = "No disponible: el modelo se guardó sin el torsor. Diseñe de nuevo la viga.";

/** Identificación de la viga como en las demás memorias, nombre · nivel · sección: «Viga Eje C · T1»; la de un tramo,
 *  «Viga Eje C, tramo 1 · T1» (la sección se agrega en el encabezado). */
const nombreVigaMem = (v: VigaEdificio): string => (v.eje ? `Viga Eje ${v.eje}` : `Viga ${v.label}`);
const idViga = (v: VigaEdificio): string => [nombreVigaMem(v), v.nivel].filter(Boolean).join(" · ");
const idTramo = (v: VigaEdificio, k: number): string => [`${nombreVigaMem(v)}, tramo ${k + 1}`, v.nivel].filter(Boolean).join(" · ");
/** Sección de un tramo: «.30x.60» o, en una cartela, «.30x.20/.70» (de izquierda a derecha). */
const seccionTramo = (t: PayloadDiseno["tramos_render"][number]): string => `${formatoCota(t.b_cm / 100)}x${textoPeralte(t)}`;
/** La viga entera con su sección si es la misma en todos los tramos («Viga Eje C · T1 · .30x.60»): igual en la memoria
 *  de todos los tramos y en la de todas las vigas. */
const idVigaSec = (v: VigaEdificio, p?: PayloadDiseno): string => {
  const secs = p ? [...new Set(p.tramos_render.map(seccionTramo))] : [];
  return [idViga(v), ...(secs.length === 1 ? secs : [])].join(" · ");
};

/** Peralte de un tramo en cm: «70» o, en una cartela, «20 a 70». */
const peraltes = (t: PayloadDiseno["tramos_render"][number]): string => (esCartela(t) ? [...new Set([hEn(t, t.x_inicio), hEn(t, t.x_fin)])].join(" a ") : String(t.h_cm));

/** Por qué un tramo de un pórtico de varios va solo por gravedad (null si no): voladizo, apoyado en vigas, chato o marcado. */
function motivoTramoGravedad(p: PayloadDiseno, k: number, nTramos: number): string | null {
  const t = p.tramos_render[k];
  if (!t?.gravedad || nTramos <= 1) return null;
  const tipos = [p.apoyos_render[k]?.tipo, p.apoyos_render[k + 1]?.tipo];
  if (tipos.includes("libre")) return "Voladizo";
  if (tipos.includes("viga")) return "Apoyado en vigas";
  if (t.h_cm <= (p.viga.config?.h_max_viga_chata ?? 25) + 1e-9) return "Tramo chato";
  return "Tramo marcado";
}

/** Payload con las ediciones manuales aplicadas (barras, estribos y curvas de capacidad recalculadas). */
function payloadEditado(p: PayloadDiseno, edB: Record<string, EdicionBarra>, edE: Record<number, EdicionEstribo>, rec: Recalculo = recalcularCapacidad(p, edB, edE)): PayloadDiseno {
  return { ...p, barras_despiece: rec.barras, estribos_render: rec.estribos, curvas_analiticas: rec.curvas };
}

/** Estribos adoptados en un tramo, si el payload los trae. */
const estribosDe = (p: PayloadDiseno, k: number): string | undefined => (p.estribos_render[k] ? textoEstribos(p.estribos_render[k]) : undefined);

/** Tabla con su título: numerada en las memorias («Tabla 3. …») o bajo un subtítulo en los reportes de todos los tramos. */
function TablaTitulada({ n, titulo, ...t }: { n?: number; titulo: string; cab: string[] | ReactNode; filas: ReactNode[][]; izq?: number[]; centro?: number[] }) {
  return n ? <TablaMem titulo={`Tabla ${n}. ${titulo}`} {...t} /> : <><H3>{titulo}</H3><TablaMem {...t} /></>;
}

const TH = "px-3 font-semibold";
/** Cabecera de la tabla de flexión: superior (M⁻) izquierda y derecha · inferior (M⁺) izquierda, centro y derecha. */
const cabFlexion = (
  <>
    <tr><th className={TH} /><th className={TH} />
      <th colSpan={2} className={`${TH} pt-1 text-center`}>Superior (M⁻)</th><th colSpan={3} className={`${TH} pt-1 text-center`}>Inferior (M⁺)</th></tr>
    <tr>{["Concepto", "Unidad", "Izquierda", "Derecha", "Izquierda", "Centro", "Derecha"].map((c, i) =>
      <th key={i} className={`${TH} pb-1 ${i ? "text-center" : "text-left"}`}>{c}</th>)}</tr>
  </>
);

/** «15.44 (M+)» → «15.44 (M⁺)»: el signo del momento como en la tabla de flexión. */
const signoM = (v: string): string => v.replace("(M+)", "(M⁺)").replace("(M−)", "(M⁻)");

/** «Cumple» y «No cumple» resaltan en las tablas de diseño. */
const celdaEstado = (c: string): ReactNode => (c === "Cumple" || c === "No cumple" ? <b>{c}</b> : c);

/** Peralte efectivo común a las cinco secciones de la tabla de flexión (null si cambia: una o dos capas). */
const dComun = (bl: Bloque): number | null => {
  const ds = bl.flex.cols.map((c) => c.d);
  return ds.every((d) => Math.abs(d - ds[0]) < 0.05) ? ds[0] : null;
};

/** Filas de la tabla de flexión de la memoria (la regla, en engine/bloquesTramo: indicesFlexion). */
const filasFlexion = (bl: Bloque, conD: boolean): string[][] =>
  indicesFlexion(bl, conD).map((i) => filaFlexion(bl, i, bl.flex.tsv[i]) as string[]);

/** Rótulos de las tablas que son fórmulas o símbolos, escritos en notación matemática (KaTeX), con el texto que los
 *  acompaña antes (PREFIJO) o después (SUFIJO): una sola tipografía de fórmula en toda la memoria. Las tablas de la ventana
 *  «Diseño por flexión y corte» conservan el texto plano. */
const FORMULAS: Record<string, string> = {
  // Flexión
  "Mu": "M_u",
  "d": "d",
  "As del análisis": "A_s",
  "As mín": "A_{s,mín}",
  "As máx": "A_{s,máx}",
  "As requerido": "A_s",
  "As colocado": "A_s",
  "Requiere A's": "A'_s",
  "A's (compresión)": "A'_s",
  "d'": "d'",
  "c": "c",
  "f's": "f'_s",
  "A's fluye": "A'_s",
  "ϕMn": "\\phi M_n",
  "ϕMn ≥ Mu": "\\phi M_n \\ge M_u",
  // Cortante por capacidad y estribos
  "Mpr,i (cara izquierda)": "M_{pr,i}",
  "Mpr,d (cara derecha)": "M_{pr,d}",
  "Mn,i (cara izquierda)": "M_{n,i}",
  "Mn,d (cara derecha)": "M_{n,d}",
  "Ln (luz libre)": "L_n",
  "L (luz del modelo)": "L",
  "Vu del análisis (en la cara)": "V_{u,an}",
  "Vu de diseño (el mayor)": "V_u",
  "Vu de diseño (el mayor del análisis en las caras)": "V_u",
  "Vu de diseño (el mayor del análisis en el primer estribo)": "V_u",
  "ϕVc (fórmula detallada 11.3.2)": "\\phi V_c",
  "Av": "A_v",
  "Criterio de s": "s",
  "s requerido": "s",
  "s máx. en confinamiento": "s_{máx}",
  "s colocado (zona de confinamiento)": "s",
  "Vu al terminar el confinamiento": "V_u",
  "Vu en la sección crítica": "V_u",
  "s en la sección crítica": "s",
  "s colocado (transición)": "s",
  "s colocado (resto)": "s",
  // Criterio de la separación por corte (valor de la fila «Criterio de s»)
  "Vu ≤ ϕVc (viga chata)": "V_u \\le \\phi V_c",
  "Vu ≤ ϕVc/2 (ACI 318): s ≤ mín(16 db, 48 de, b)": "V_u \\le \\phi V_c/2:\\ s \\le \\min(16\\,d_b,\\ 48\\,d_e,\\ b)",
  "ϕVc/2 < Vu ≤ ϕVc: estribos mínimos, s ≤ mín(d/2, 60)": "\\phi V_c/2 < V_u \\le \\phi V_c:\\ s \\le \\min(d/2,\\ 60)",
  "Vu ≤ ϕVc/2: s ≤ mín(d/2, 60)": "V_u \\le \\phi V_c/2:\\ s \\le \\min(d/2,\\ 60)",
  "Vs ≤ 1.1√f'c·b·d: s ≤ mín(d/2, 60)": "V_s \\le 1.1\\sqrt{f'_c}\\,b\\,d:\\ s \\le \\min(d/2,\\ 60)",
  "1.1√f'c·b·d < Vs ≤ 2.1√f'c·b·d: s ≤ mín(d/4, 30)": "1.1\\sqrt{f'_c}\\,b\\,d < V_s \\le 2.1\\sqrt{f'_c}\\,b\\,d:\\ s \\le \\min(d/4,\\ 30)",
  // Torsión
  "Aoh, área al eje del estribo": "A_{oh}",
  "Ph, perímetro al eje del estribo": "P_h",
  "s colocado": "s",
  "Al mínimo": "A_{l,mín}",
  "Al de diseño": "A_l",
  "(Mpr,i + Mpr,d) / L": "\\dfrac{M_{pr,i} + M_{pr,d}}{L}",
  "(Mn,i + Mn,d) / L": "\\dfrac{M_{n,i} + M_{n,d}}{L}",
  "Vg = 1.25·V(CM + CV) en la cara": "V_g = 1.25\\,V_{CM+CV}\\ \\text{(en la cara)}",
  "(a) Ve = Vg + (Mpr,i + Mpr,d) / L": "(a)\\;\\; V_e = V_g + \\dfrac{M_{pr,i} + M_{pr,d}}{L}",
  "(a) Ve = Vg + (Mn,i + Mn,d) / L": "(a)\\;\\; V_e = V_g + \\dfrac{M_{n,i} + M_{n,d}}{L}",
  "(b) V con sismo × 2.5: 1.25(CM + CV) ± 2.5CS, 0.9CM ± 2.5CS": "(b)\\;\\; 1.25\\,(CM + CV) \\pm 2.5\\,S,\\;\\; 0.9\\,CM \\pm 2.5\\,S",
  "(b) V con sismo × 2.5: 1.25(CM + CV) ± 2.5CS ± CSV, 0.9CM ± 2.5CS ± CSV": "(b)\\;\\; 1.25\\,(CM + CV) \\pm 2.5\\,S \\pm S_v,\\;\\; 0.9\\,CM \\pm 2.5\\,S \\pm S_v",
  "Vu = máx(análisis, mín((a), (b)))": "V_u = \\max\\left(V_{u,an},\\ \\min\\left((a),\\ (b)\\right)\\right)",
  "Vu = máx((a), análisis)": "V_u = \\max\\left((a),\\ V_{u,an}\\right)",
  "ϕVc = ϕ·0.53√f'c·b·d": "\\phi V_c = \\phi\\,0.53\\sqrt{f'_c}\\,b\\,d",
  "Vs = (Vu − ϕVc)/ϕ": "V_s = \\dfrac{V_u - \\phi V_c}{\\phi}",
  "s por cálculo = Av·fy·d/Vs": "s = \\dfrac{A_v f_y\\, d}{V_s}",
  "s máx. por Av mín = Av·fy/(máx(0.2√f'c, 3.5)·b)": "s_{máx} = \\dfrac{A_v f_y}{\\max(0.2\\sqrt{f'_c},\\ 3.5)\\, b}",
  "ϕVn = ϕ(Vc + Vs)": "\\phi V_n = \\phi\\,(V_c + V_s)",
  "ϕVn ≥ Vu": "\\phi V_n \\ge V_u",
  "Acp = b·h": "A_{cp} = b\\,h",
  "Pcp = 2(b + h)": "P_{cp} = 2\\,(b + h)",
  "Ao = 0.85·Aoh": "A_o = 0.85\\,A_{oh}",
  "At/s por rama = Tu/(2·ϕ·Ao·fy)": "A_t/s = \\dfrac{T_u}{2\\,\\phi A_o f_y}",
  "Av/s = Vs/(fy·d)": "A_v/s = \\dfrac{V_s}{f_y\\, d}",
  "s máx. por torsión = mín(Ph/8, 30)": "s_{máx} = \\min(P_h/8,\\ 30)",
  "s máx. por estribo mínimo = 2Ab·fy/(máx(0.2√f'c, 3.5)·b)": "s_{máx} = \\dfrac{2 A_b f_y}{\\max(0.2\\sqrt{f'_c},\\ 3.5)\\,b}",
  "Al calculado = (At/s)·Ph": "A_l = (A_t/s)\\,P_h",
  "Al neto = Al de diseño − menor excedente": "A_{l,neto} = A_{l} - \\text{menor excedente}",
};
/** Texto antes de las fórmulas que no se entienden solas («s por cálculo» → «Por cálculo: s = …»). */
const PREFIJO: Record<string, string> = {
  "s por cálculo = Av·fy·d/Vs": "Por cálculo: ",
  "s máx. por Av mín = Av·fy/(máx(0.2√f'c, 3.5)·b)": "Por estribo mínimo: ",
  "At/s por rama = Tu/(2·ϕ·Ao·fy)": "Por rama: ",
  "s máx. por torsión = mín(Ph/8, 30)": "Por torsión: ",
  "s máx. por estribo mínimo = 2Ab·fy/(máx(0.2√f'c, 3.5)·b)": "Por estribo mínimo: ",
  "Vg = 1.25·V(CM + CV) en la cara": "",
  "Requiere A's": "Requiere ",
  "Criterio de s": "Criterio de ",
};
/** Texto después del símbolo («A_s» + « del análisis»). */
const SUFIJO: Record<string, string> = {
  "As del análisis": " del análisis",
  "As requerido": " requerido",
  "As colocado": " colocado",
  "A's (compresión)": " en compresión",
  "A's fluye": " fluye",
  "Mpr,i (cara izquierda)": " en la cara izquierda",
  "Mpr,d (cara derecha)": " en la cara derecha",
  "Mn,i (cara izquierda)": " en la cara izquierda",
  "Mn,d (cara derecha)": " en la cara derecha",
  "Ln (luz libre)": " (luz libre)",
  "L (luz del modelo)": " (luz del modelo)",
  "Vu del análisis (en la cara)": " en la cara",
  "Vu de diseño (el mayor)": " de diseño (el mayor)",
  "Vu de diseño (el mayor del análisis en las caras)": " de diseño (el mayor del análisis en las caras)",
  "Vu de diseño (el mayor del análisis en el primer estribo)": " de diseño (el mayor del análisis en el primer estribo)",
  "ϕVc (fórmula detallada 11.3.2)": " (fórmula detallada, 11.3.2)",
  "s requerido": " requerido",
  "s máx. en confinamiento": " en confinamiento",
  "s colocado (zona de confinamiento)": " colocado en 2h",
  "Vu al terminar el confinamiento": " al terminar el confinamiento",
  "Vu en la sección crítica": " en la sección crítica",
  "s en la sección crítica": " en la sección crítica",
  "s colocado (transición)": " colocado (transición)",
  "s colocado (resto)": " colocado (resto)",
  "Vu ≤ ϕVc (viga chata)": " (viga chata)",
  "Vu ≤ ϕVc/2 (ACI 318): s ≤ mín(16 db, 48 de, b)": " (ACI 318)",
  "Aoh, área al eje del estribo": ", área al eje del estribo",
  "Ph, perímetro al eje del estribo": ", perímetro al eje del estribo",
  "s colocado": " colocado",
  "Al de diseño": " de diseño",
};
/** Expresión en KaTeX a la altura del texto de la tabla (por defecto sale un 21 % más grande), con su texto antes y después. */
const fx = (antes: string, tex: string, despues = ""): ReactNode =>
  <span className="whitespace-nowrap">{antes}<span style={{ fontSize: "0.84em" }}><Tex f={tex} /></span>{despues}</span>;
const formula = (c: ReactNode): ReactNode =>
  (typeof c === "string" && c in FORMULAS ? fx(PREFIJO[c] ?? "", FORMULAS[c], SUFIJO[c]) : c);

/** Fórmula de s máx. fuera del confinamiento según la rama que rige (las mismas condiciones del cálculo). */
const S_MAX_FUERA: Record<"aci" | "d2" | "d4", ReactNode> = {
  aci: fx("", "s_{máx} = \\min(16\\,d_b,\\ 48\\,d_e,\\ b)", " (ACI 318)"),
  d2: fx("", "s_{máx} = \\min(d/2,\\ 60)"),
  d4: fx("", "s_{máx} = \\min(d/4,\\ 30)"),
};

/** Estado de una línea del resumen: «Aviso» en ámbar si es solo un aviso (un gancho que no cabe). */
const estadoLinea = (l: LineaVerif): ReactNode =>
  (l.estado ? <b>{l.estado}</b> : l.ok ? <b>Cumple</b> : l.aviso ? <b className="text-[#b45309]">Aviso</b> : <b>No cumple</b>);
/** Texto de una línea del resumen: la regla como fórmula y, si se revisa en dos lugares, dónde manda. */
const textoLinea = (l: LineaVerif, conDonde = true): ReactNode => {
  const donde = conDonde && l.donde ? ` (${l.donde})` : "";
  return l.tex ? fx(l.tex[0], l.tex[1], donde) : `${l.desc}${donde}`;
};

type Bloque = ReturnType<typeof calcularBloquesTramo>[number];
/** Con sismo el cortante sale de la capacidad (dos tablas: capacidad y estribos); sin él, del análisis (una). */
const conSismo = (sistema: SistemaEstructural): boolean => sistema !== "no_sismica";

/**
 * Tablas de flexión y de corte de un tramo, con las filas de «Diseño por flexión y corte». Corte: la capacidad en los dos
 * sentidos del sismo da el Vu de cada uno y los estribos se diseñan con el mayor. `n`: número de la primera tabla.
 */
function TablasTramo({ bloque, sistema, parte, conD = true, estribos, n }: {
  bloque: Bloque; sistema: SistemaEstructural; parte: "flexion" | "corte"; conD?: boolean; estribos?: string; n?: number;
}) {
  if (parte === "flexion") {
    return <TablaTitulada n={n} titulo="Acero por flexión" cab={cabFlexion} centro={[1, 2, 3, 4, 5, 6]}
                          filas={filasFlexion(bloque, conD).map((f) => f.map((c, j) => (j === 0 ? formula(c) : j > 1 ? celdaEstado(estadoTexto(c)) : c)))} />;
  }
  const corte = bloque.tsvCorteIzq.map((f) => f.map(estadoTexto));
  const cf = bloque.conf;
  const sMaxConf: ReactNode = conSismo(sistema) && !cf.vigaChata
    ? fx("En 2h: ", `s_{máx} = \\min\\left(\\tfrac{d}{4}${cf.d4Min15 ? "\\ge 15" : ""},\\ ${cf.multDbLong}\\,d_b,\\ ${cf.usa24de ? "24\\,d_e,\\ " : ""}${cf.topeConfCm}\\right)`)
    : formula("s máx. en confinamiento");
  const iVu = corte.findIndex((f) => /^Vu( =|$)/.test(f[0]));   // el Vu final (no el del análisis)
  const g = bloque.gobierna;   // sentido del sismo que da el mayor Vu
  const conCapacidad = conSismo(sistema);
  const capacidad: ReactNode[][] = corte.slice(0, iVu + 1).map((f, i) =>
    (i < iVu ? [formula(f[0]), f[1], ...f.slice(2).map(signoM)] : [formula(f[0]), f[1], ...[2, 3].map((j) => (j === g ? <b>{f[j]}</b> : f[j]))]));
  // Estribos con el Vu que manda: s por cálculo, por Av mín y por el criterio de la norma; luego el confinamiento y, fuera
  // de él, de dónde sale el resto. El criterio de s también como fórmula
  const enConf = corte.slice(iVu + 1).filter((f) => !f[0].startsWith("Fuera de 2h"));
  const valor = (f: string[]): ReactNode => (f[0] === "Criterio de s" ? formula(f[g]) : celdaEstado(f[g]));
  const conZonas = conCapacidad && !cf.vigaChata;   // dentro y fuera de la zona de confinamiento, cada una con su título
  const diseno: ReactNode[][] = [
    ...(conZonas ? [[<i key="t">Zona de confinamiento</i>, "", ""]] : []),
    [formula(conCapacidad ? "Vu de diseño (el mayor)" : `Vu de diseño (${cf.dCara ? `extremo ${g === 2 ? "izquierdo" : "derecho"}, el más exigido` : `el mayor del análisis en ${cf.sinConf ? "el primer estribo" : "las caras"}`})`), "tonf", corte[iVu][g]],
    ...(cf.dCara ? [[formula("d"), "cm", cf.dCara.toFixed(1)]] : []),
    ...enConf.map((f): ReactNode[] => [f[0] === "s máx. en confinamiento" ? sMaxConf : formula(f[0]), f[1], valor(f)]),
    ...(conZonas && bloque.filasFuera.length ? [
      [<i key="t">Fuera de la zona de confinamiento</i>, "", ""],
      ...bloque.filasFuera.map(([c, u, v]): ReactNode[] => [c === "s máx. fuera del confinamiento" ? S_MAX_FUERA[cf.fueraCriterio] : formula(c), u, celdaEstado(v)]),
    ] : []),
    ...(estribos ? [["Estribos adoptados", "-", estribos]] : []),
  ];
  return (
    <>
      {conCapacidad && <TablaTitulada n={n} titulo="Cortante por capacidad" cab={["Concepto", "Unidad", "Sismo der. → izq.", "Sismo izq. → der."]} centro={[1, 2, 3]} filas={capacidad} />}
      <TablaTitulada n={n && n + (conCapacidad ? 1 : 0)} titulo="Diseño de estribos" cab={["Concepto", "Unidad", "Valor"]} centro={[1, 2]} filas={diseno} />
    </>
  );
}

const CAB_VERIF = ["Verificación", "E.060", "Unidad", "Requerido", "Colocado", "Estado"];

/** Resumen de verificaciones de un tramo: una línea por regla, sin repetir el cálculo de las tablas de diseño. */
function TablaVerificaciones({ lineas, n }: { lineas: LineaVerif[]; n: number }) {
  return <TablaMem titulo={`Tabla ${n}. Resumen de verificaciones`} cab={CAB_VERIF}
                   filas={lineas.map((l) => [textoLinea(l), l.norma, l.unidad, l.lim, l.col, estadoLinea(l)])} />;
}

const claveLinea = (l: LineaVerif) => (l.tex ? l.tex.join("") : l.desc);

/** Reglas de todos los tramos en el orden del resumen de cada tramo (todos lo arman en el mismo orden: flexión, corte y
 *  torsión), aunque una regla aparezca recién en un tramo posterior; los avisos de gancho, al final. Cada regla va
 *  después de las que la preceden en algún tramo; entre las que quedan libres, la que apareció primero. */
function ordenarReglas(listas: LineaVerif[][]): LineaVerif[] {
  const regla = new Map<string, LineaVerif>(), previas = new Map<string, Set<string>>();
  listas.forEach((ls) => ls.forEach((l, i) => {
    const c = claveLinea(l);
    if (!regla.has(c)) { regla.set(c, l); previas.set(c, new Set()); }
    if (i > 0) previas.get(c)!.add(claveLinea(ls[i - 1]));
  }));
  const puestas = new Set<string>(), pendientes = [...regla.keys()], orden: LineaVerif[] = [];
  while (pendientes.length) {
    // Si ninguna queda libre (dos tramos con órdenes cruzados), la primera pendiente
    const i = Math.max(0, pendientes.findIndex((c) => [...previas.get(c)!].every((q) => puestas.has(q))));
    const [c] = pendientes.splice(i, 1);
    puestas.add(c);
    orden.push(regla.get(c)!);
  }
  return [...orden.filter((l) => !l.aviso), ...orden.filter((l) => l.aviso)];
}

/** Resumen de verificaciones de todos los tramos: una línea por regla y una columna por tramo con su estado. */
function MatrizVerificaciones({ bloques }: { bloques: Bloque[] }) {
  const clave = claveLinea;
  const reglas = ordenarReglas(bloques.map((bl) => bl.resumen));
  const cab = (
    <>
      <tr><th className={TH} /><th className={TH} /><th colSpan={bloques.length} className={`${TH} pt-1 text-center`}>Tramo</th></tr>
      <tr>{["Verificación", "E.060", ...bloques.map((bl) => String(bl.k + 1))].map((c, i) =>
        <th key={i} className={`${TH} pb-1 ${i ? "text-center" : "text-left"}`}>{c}</th>)}</tr>
    </>
  );
  return <TablaMem cab={cab} centro={bloques.map((_, i) => i + 2)} filas={reglas.map((r) => {
    const enTramo = bloques.map((bl) => bl.resumen.find((l) => clave(l) === clave(r)));
    const normas = [...new Set(enTramo.flatMap((l) => (l ? [l.norma] : [])))];
    // En la matriz, «Cumple» sin negrita: así resalta lo que no cumple
    return [textoLinea(r, false), normas.join(", "), ...enTramo.map((l) => (!l ? "—" : l.ok && !l.estado ? "Cumple" : estadoLinea(l)))];
  })} />;
}

/** Tablas de diseño de un tramo en la memoria de todos los tramos (sin numeración ni figuras). `conD`: el peralte
 *  efectivo va en la tabla de flexión porque no es el mismo en toda la viga. */
function TramoCompleto({ p, bloque, sistema, estribos, conD }: { p: PayloadDiseno; bloque: Bloque; sistema: SistemaEstructural; estribos?: string; conD: boolean }) {
  const motivo = motivoTramoGravedad(p, bloque.k, p.tramos_render.length);
  return (
    <div className="mt-5">
      <h3 className="text-[15px] font-bold">
        Tramo {bloque.k + 1} · {seccionTramo(p.tramos_render[bloque.k])} · L<sub>n</sub> = {n2(p.detallado!.tramos[bloque.k].L_n)} m
        {motivo ? <span className="font-normal"> · {motivo.toLowerCase()}, solo gravedad</span> : null}
      </h3>
      <TablasTramo bloque={bloque} sistema={sistema} parte="flexion" conD={conD} />
      <TablasTramo bloque={bloque} sistema={sistema} parte="corte" estribos={estribos} />
    </div>
  );
}

/** Torsión que se diseña (Tu > ϕT umbral), con los valores que da ETABS: propiedades, interacción con el corte, estribos y
 *  acero longitudinal. Si se desprecia, la memoria lo dice en una línea. `n`: primera tabla. */
function SeccionTorsion({ t, Tu, TuCentro, seccion, n, nEstribo, sColocado, piel }: {
  /** `seccion` (cartela): la del extremo que se informa, con un solo valor por fila. */
  seccion: { b: number; h: number } | null; t: ResultadoTorsion; Tu: number; TuCentro: number; n: number; nEstribo: string; sColocado: { conf: number; resto: number };
  /** Acero de piel colocado en el tramo (el del diseño o el editado). */
  piel?: PielTramo | null;
}) {
  const cm2m3 = (v: number) => (v * 100).toFixed(3);
  const sTxt = (s: number) => (Number.isFinite(s) ? n1(s) : "—");
  const cols = (cara: string, centro: string) => (seccion ? [cara] : [cara, centro]);
  const enSeccion = seccion ? ` en la sección ${formatoCota(seccion.b / 100)}x${formatoCota(seccion.h / 100)}` : "";
  const compat = t.compatibilidad && (t.TuDiseno < Tu - 1e-6 || t.TuCentroDiseno < TuCentro - 1e-6);
  return (
    <>
      <TablaMem titulo={`Tabla ${n}. Propiedades para torsión${enSeccion}`} cab={["Propiedad", "Unidad", "Valor"]} filas={([
        ["Acp = b·h", "cm²", n1(t.Acp)], ["Pcp = 2(b + h)", "cm", n1(t.Pcp)],
        ["Aoh, área al eje del estribo", "cm²", n1(t.Aoh)], ["Ao = 0.85·Aoh", "cm²", n1(t.Ao)], ["Ph, perímetro al eje del estribo", "cm", n1(t.Ph)],
      ] as ReactNode[][]).map(([c, ...r]) => [formula(c), ...r])} />
      <Ec f={`\\phi T_{umbral} = \\phi\\,0.27\\sqrt{f'_c}\\,\\frac{A_{cp}^2}{P_{cp}} = ${n2(t.umbral)}\\ \\text{tonf·m} \\qquad \\phi T_{cr} = \\phi\\,1.1\\sqrt{f'_c}\\,\\frac{A_{cp}^2}{P_{cp}} = ${n2(t.phiTcr)}\\ \\text{tonf·m}`}
          ref_="E.060 11.6.1 y 11.6.2.2" />
      {/* La misma línea que cuando se desprecia, con «>»: fórmula y resultado */}
      <P>{fx("", `T_u = ${n2(Math.max(Tu, TuCentro))} > \\phi T_{umbral} = ${n2(t.umbral)}\\ \\text{tonf·m}`)}: se diseña por torsión
        {seccion ? <>{compat ? ", de compatibilidad" : ""}, con {n2(t.TuDiseno)} tonf·m{compat ? <> ({fx("", "\\le \\phi T_{cr}")})</> : null}</>
          : compat ? <>, de compatibilidad, con {n2(t.TuDiseno)} tonf·m en las caras y {n2(t.TuCentroDiseno)} tonf·m fuera del confinamiento ({fx("", "\\le \\phi T_{cr}")})</>
          : <>, con {n2(Tu)} tonf·m en las caras y {n2(TuCentro)} tonf·m fuera del confinamiento</>}.</P>
      <Ec f={`\\sqrt{\\left(\\frac{V_u}{b\\,d}\\right)^2 + \\left(\\frac{T_u P_h}{1.7 A_{oh}^2}\\right)^2} = ${n2(t.vCombinado)} \\;${t.dc <= 1 ? "\\le" : ">"}\\; \\phi\\left(\\frac{V_c}{b\\,d} + 2.1\\sqrt{f'_c}\\right) = ${n2(t.vMaximo)}\\ \\text{kgf/cm}^2 \\quad (D/C = ${n2(t.dc)})`}
          ref_="Resistencia máxima de la sección (E.060 11.6.3.1)" />
      <TablaMem titulo={`Tabla ${n + 1}. Estribos por corte y torsión`} cab={["Parámetro", "Unidad", ...cols(seccion ? "Valor" : "Caras", "Fuera de Lo")]} filas={([
        // At/s con el Tu actuante (3 decimales, aunque sea pequeño)
        ["At/s por rama = Tu/(2·ϕ·Ao·fy)", "cm²/m", ...cols(cm2m3(t.AtSCalc), cm2m3(t.AtSCalcCentro))],
        ["Av/s = Vs/(fy·d)", "cm²/m", ...cols(cm2m3(t.AvS), cm2m3(t.AvSCentro))],
        [fx("", "s", ` con ${nEstribo} (corte + torsión)`), "cm", ...cols(sTxt(t.sTorsion), sTxt(t.sTorsionCentro))],
        ["s máx. por torsión = mín(Ph/8, 30)", "cm", ...cols(n1(t.sLimite), n1(t.sLimite))],
        ...(t.requiere ? [["s máx. por estribo mínimo = 2Ab·fy/(máx(0.2√f'c, 3.5)·b)", "cm", ...cols(n1(t.sMinimo), n1(t.sMinimo))]] : []),
        ["s colocado", "cm", ...cols(n1(sColocado.conf), n1(sColocado.resto))],
      ] as ReactNode[][]).map(([c, ...r]) => [formula(c), ...r])} />
      <TablaMem titulo={`Tabla ${n + 2}. Acero longitudinal por torsión`} cab={["Parámetro", "Unidad", "Valor"]} centro={[2]} filas={([
        ["Al calculado = (At/s)·Ph", "cm²", n2(t.AlCalc)],
        ["Al mínimo", "cm²", n2(t.AlMin)],
        ["Al de diseño", "cm²", n2(t.AlDiseno)],
        [seccion ? "Excedente de flexión" : "Excedente izq. / centro / der.", "cm²", t.excedentes.map(n2).join(" / ")],
        ["Al neto = Al de diseño − menor excedente", "cm²", n2(t.AlNeto)],
        ["Distribución", "-", t.distribucion],
        ["Acero de piel colocado", "-", piel && piel.n > 0 ? `${piel.n}Ø${piel.diametro} c/cara` : "Sin piel"],
      ] as ReactNode[][]).map(([c, ...r]) => [formula(c), ...r])} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Modo 1 · Memoria del tramo
// ---------------------------------------------------------------------------
function MemoriaTramo({ p, rec, viga, k, sistema, bloque, deflexion, fisuracion }: {
  p: PayloadDiseno; rec: Recalculo; viga: VigaEdificio; k: number; sistema: SistemaEstructural; bloque: Bloque; deflexion?: ReturnType<typeof verificarDeflexionViga>["tramos"][number];
  fisuracion?: ReturnType<typeof verificarFisuracionViga>["tramos"][number];
}) {
  const t = p.detallado!.tramos[k];
  const sec = seccionesDePayload(p)[k];
  const cfg = p.viga.config;
  const er = p.estribos_render[k];
  const cf = bloque.conf;
  const estribos = estribosDe(p, k) ?? "";
  const nEstribo = `Ø${er?.diametro ?? t.estribos.nom_est}`;

  // Bastones del tramo: lo que se prolonga el corte teórico, su desarrollo y la longitud desde la cara (total en el central)
  const tramoRender = p.tramos_render[k];
  const exacto = cfg.criterio_corte !== "coeficientes";
  const bastones = bastonesDelTramo(p.barras_despiece, tramoRender).map(({ b, lado, L }): ReactNode[] => {
    const db = diamBarra(b.diametro), cara = b.cara === "sup" ? "Superior" : "Inferior";
    return [`${cara} ${lado}`, `${b.cantidad}Ø${b.diametro}`, ...(exacto ? [
      n2(Math.max(peralteEfectivo(cfg, sec, db, b.capa), 12 * db) / 100), n2(ldE060(db, b.cara === "sup" && sec.superior, sec.fc, sec.fy, sec.norma) / 100),
    ] : []), n2(L)];
  });
  const criterioCorte: ReactNode = cfg.criterio_corte === "coeficientes"
    ? "Longitudes por coeficientes de la luz libre."
    : <>{cfg.criterio_corte === "critico" ? "El mayor entre los coeficientes de la luz libre y el corte exacto: desde" : "Desde"} el punto de corte teórico del
      diagrama se prolonga {fx("", "\\max(d,\\ 12\\,d_b)")}, y no menos que {fx("", "l_d")} desde la sección de máximo esfuerzo (E.060 12.10.3).</>;

  const anclajes = verificarGanchos(p, p.barras_despiece).filter((v) => v.ambito.startsWith(`Apoyo ${k} `) || v.ambito.startsWith(`Apoyo ${k + 1} `));
  const TuCaras = bloque.tuTorsion.caras, TuCentro = bloque.tuTorsion.fuera;
  const suspensiones = (p.suspensiones ?? []).filter((q) => q.tramo_idx === k);
  // Secciones, tablas y figuras numeradas en el orden en que aparecen
  let nSec = 3, nTab = 0, nFig = 0;
  const tabla = (cuantas = 1): number => { nTab += cuantas; return nTab - cuantas + 1; };
  const d = dComun(bloque);
  const torsionDiseno = !!bloque.torsion?.requiere;
  // Deflexiones: Ie promedio según los extremos continuos (E.060 9.6.2.4); en un voladizo, el del empotramiento
  const libreIzq = p.apoyos_render[k]?.tipo === "libre";
  const ieTex = !deflexion || deflexion.volado ? "I_e"
    : deflexion.continuo[0] && deflexion.continuo[1] ? "I_e = \\dfrac{I_{e1} + I_{e2} + 2\\,I_{e3}}{4}"
      : deflexion.continuo[0] ? "I_e = \\dfrac{I_{e1} + 2\\,I_{e3}}{3}" : deflexion.continuo[1] ? "I_e = \\dfrac{I_{e2} + 2\\,I_{e3}}{3}" : "I_e = I_{e3}";
  return (
    <>
      <Encabezado elemento={ELEMENTO} detalle={`${idTramo(viga, k)} · ${seccionTramo(tramoRender)}`} />

      <H2>1. Datos del tramo</H2>
      <TablaParametros titulo={`Tabla ${tabla()}. Materiales y geometría`} filas={[
        ["b", `${sec.b} cm`, "Ancho de la viga"],
        ["h", `${peraltes(tramoRender)} cm`, esCartela(tramoRender) ? "Peralte de la viga, variable" : "Peralte de la viga"],
        ["r", `${sec.rec_libre.toFixed(1)} cm`, "Recubrimiento libre al estribo"],
        ...(d !== null ? [["d", `${n1(d)} cm`, "Peralte efectivo"] as [string, string, string]] : []),
        ["L_n", `${n2(t.L_n)} m`, "Luz libre, de cara a cara"],
        ["f'_c", `${sec.fc} kgf/cm²`, "Resistencia a compresión del concreto"],
        ["f_y", `${sec.fy} kgf/cm²`, "Fluencia del acero"],
        ["", sistemaCorto(sistema, motivoTramoGravedad(p, k, viga.viga.tramos.length)), `Sistema estructural, dirección ${viga.direccion}${sistema === "albanileria" && p.viga.config?.amplificar_albanileria !== false ? "; momentos × 1.25" : ""}`],
      ]} />

      <H2>2. Diseño por flexión</H2>
      <TablasTramo bloque={bloque} sistema={sistema} parte="flexion" conD={d === null} n={tabla()} />
      <FiguraFlexion p={p} k={k} n={++nFig} />

      <H2>3. Diseño por cortante</H2>
      <TablasTramo bloque={bloque} sistema={sistema} parte="corte" estribos={estribos} n={tabla(conSismo(sistema) ? 2 : 1)} />
      <FiguraCortante p={p} k={k} n={++nFig} rec={rec} />

      {suspensiones.length > 0 && <>
        <H2>{++nSec}. Refuerzo de suspensión</H2>
        <Ec f={`\\phi\\,A_h\\,f_y \\ge V_u\\,\\frac{h_s}{h_p} \\qquad \\phi = 0.85`} ref_="E.060 11.5.8" />
        <TablaMem titulo={`Tabla ${tabla()}. Refuerzo de suspensión`} cab={["Viga que llega", "Vu (tonf)", "hs (cm)", "Ah (cm²)", "Colocado"]}
                  filas={suspensiones.map((q) => [q.nombres.join(", "), n2(q.Vu), n1(q.hs), n2(q.Ah),
                    `${q.n_por_lado} + ${q.n_por_lado} Ø${q.diametro} (${n2(q.As_colocado)} cm²)`])} />
      </>}

      <H2>{++nSec}. Torsión</H2>
      {!bloque.torsion ? <P><i>{SIN_TORSOR}</i></P>
        : torsionDiseno
          ? <><SeccionTorsion t={bloque.torsion} Tu={TuCaras} TuCentro={TuCentro} seccion={bloque.tuTorsion.seccion} n={tabla(3)} nEstribo={nEstribo} sColocado={{ conf: cf.sCm, resto: cf.sncCm }} piel={p.estribos_render[k]?.piel} />
            <FiguraTorsion p={p} k={k} n={++nFig} rec={rec} /></>
          // Despreciable: una línea (Luis, M-07); las tablas y el torsor solo cuando se diseña por torsión
          : <P>{fx("", `T_u = ${n2(Math.max(TuCaras, TuCentro))} \\le \\phi T_{umbral} = ${n2(bloque.torsion.umbral)}\\ \\text{tonf·m}`)}: se desprecia (E.060 11.6.1).</P>}

      <H2>{++nSec}. Longitud de los bastones</H2>
      {bastones.length ? <>
        <P>{criterioCorte} Longitud desde la cara del apoyo; en el central y en el que va en todo el tramo, total.</P>
        <TablaMem titulo={`Tabla ${tabla()}. Bastones del tramo`} filas={bastones}
                  cab={["Bastón", "Acero", ...(exacto ? [<>{fx("", "\\max(d,\\ 12\\,d_b)")} (m)</>, <>{fx("", "l_d")} (m)</>] : []), "Longitud (m)"]} />
      </> : <P><i>El tramo no lleva bastones: basta el acero corrido.</i></P>}

      <H2>{++nSec}. Deflexiones</H2>
      {deflexion ? <>
        <Ec f={`M_{cr} = \\frac{f_r\\,I_g}{y_t} = ${n2(deflexion.Mcr)}\\ \\text{tonf·m} \\qquad I_g = \\frac{b\\,h^3}{12} = ${Math.round(deflexion.Ig)}\\ \\text{cm}^4`} ref_="E.060 9.6.2.3" />
        {/* Cada sección con el símbolo de la fórmula de abajo; solo las que entran al promedio (el centro siempre) */}
        <TablaMem titulo={`Tabla ${tabla()}. Inercia efectiva con CM+CV${deflexion.estimado ? " (momentos estimados de Mu)" : ""}`}
                  cab={["Sección", "Momento (tonf·m)", <>{fx("", "I_e")} (cm⁴)</>]} filas={deflexion.volado
                    ? [["Empotramiento", n2(libreIzq ? deflexion.Mb : deflexion.Ma), Math.round(deflexion.Ie[0])]]
                    : [
                      ...(deflexion.continuo[0] ? [[fx("Cara izquierda (", "I_{e1}", ")"), n2(deflexion.Ma), Math.round(deflexion.Ie[0])]] : []),
                      [fx("Centro (", "I_{e3}", ")"), n2(deflexion.Ms), Math.round(deflexion.Ie[2])],
                      ...(deflexion.continuo[1] ? [[fx("Cara derecha (", "I_{e2}", ")"), n2(deflexion.Mb), Math.round(deflexion.Ie[1])]] : []),
                    ]} />
        <Ec f={`${ieTex} = ${Math.round(deflexion.Ie_prom)}\\ \\text{cm}^4 \\qquad \\lambda_\\Delta = \\frac{\\xi}{1 + 50\\,\\rho'} = ${n2(deflexion.lambda)}`}
            ref_="ξ = 2.0 y 30 % de la CV sostenida (E.060 9.6.2.4 y 9.6.2.5)" />
        <TablaMem titulo={`Tabla ${tabla()}. Deflexiones (${nombreCasoDeflexion(deflexion.caso).toLowerCase()})`} cab={["Verificación", "Límite (mm)", "Calculado (mm)", "Estado"]} filas={[
          [fx("Inmediata por CV: ", `\\Delta_{CV} \\le L_n/${deflexion.den_inm}`), n1(deflexion.lim_inm_mm), n1(deflexion.delta_cv_mm), <Estado ok={deflexion.delta_cv_mm <= deflexion.lim_inm_mm + 1e-3} />],
          ...(deflexion.lim_dif_mm !== null ? [[fx("Diferida: ", `\\Delta_{dif} + \\Delta_{CV} \\le L_n/${deflexion.den_dif}`), n1(deflexion.lim_dif_mm), n1(deflexion.delta_dif_mm), <Estado ok={deflexion.delta_dif_mm <= deflexion.lim_dif_mm + 1e-3} />]] : []),
        ]} />
      </> : <P><i>No se verifican: el tramo no tiene cargas de gravedad definidas.</i></P>}

      <H2>{++nSec}. Control de fisuración</H2>
      {fisuracion && fisuracion.secciones.length ? <>
        <Ec f={`Z = f_s\\,\\sqrt[3]{d_c\\,A_{ct}} \\le ${Z_MAXIMO}\\ \\text{kN/mm} \\qquad f_s = \\frac{M_s}{0.9\\,d\\,A_s} \\qquad A_{ct} = \\frac{2\\,y_s\\,b}{n}`} ref_="E.060 9.9.3" />
        <TablaMem titulo={`Tabla ${tabla()}. Fisuración`} cab={["Sección", "Ms (tonf·m)", "fs (MPa)", "Z (kN/mm)", "Estado"]}
                  filas={fisuracion.secciones.map((q) => [q.lugar === "centro" ? "Centro" : `Cara ${q.lugar === "izq" ? "izquierda" : "derecha"}`,
                    n2(q.Ms), n1(q.fs), n2(q.Z), <Estado ok={q.cumple} />])} />
      </> : <P><i>No se verifica: el tramo no tiene momentos de servicio.</i></P>}

      <H2>{++nSec}. Anclajes y empalmes</H2>
      {anclajes.length ? <TablaMem titulo={`Tabla ${tabla()}. Ganchos en los apoyos extremos`}
                                   cab={["Apoyo", "E.060", <>{fx("", "l_{dh}")} (m)</>, "Disponible (m)", "Estado"]}
                                   filas={anclajes.map((v) => [<span className="whitespace-nowrap">{v.ambito}</span>, <span className="whitespace-nowrap">{v.norma.replace("E.060 ", "")}</span>,
                                     n2(v.valor), n2(v.limite), estadoGancho(v.cumple)])} />
        : <P>Apoyos interiores: el acero pasa corrido, sin gancho.</P>}
      <P>Empalmes por traslape fuera de la zona de confinamiento, clase A o B (E.060 12.15).</P>

      <H2>{++nSec}. Verificaciones</H2>
      <TablaVerificaciones lineas={bloque.resumen} n={tabla()} />

      <H2>{++nSec}. Armado final</H2>
      <FiguraArmado p={p} k={k} n={++nFig} />
      <FiguraTresSecciones p={p} k={k} n={++nFig}
                           estribo={(pos) => (er ? `Ø${er.diametro}@${formatoCota(pos === "centro" ? er.Snc : separacionEstribo(er, er.s1))}` : "")} />
      <FiguraDespiece p={p} k={k} n={++nFig} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Modo 2 · Resumen de todos los tramos de un pórtico
// ---------------------------------------------------------------------------
/**
 * Una viga entera con su propio formato (sin numeración ni figuras): los datos de la Tabla 1 de la memoria del tramo
 * (los que cambian de un tramo a otro, con sus valores), las tablas de diseño de cada tramo y al final el resumen de
 * verificaciones, una línea por regla. La usan la memoria de todos los tramos y cada viga de la de todas las vigas.
 */
function CuerpoViga({ p, viga, sistema, bloques }: { p: PayloadDiseno; viga: VigaEdificio; sistema: SistemaEstructural; bloques: Bloque[] }) {
  const secs = seccionesDePayload(p);
  const valores = (f: (s: (typeof secs)[number]) => string) => [...new Set(secs.map(f))];
  const varios = (v: string[], desc: string) => (v.length > 1 ? `${desc}, según el tramo` : desc);
  const bs = valores((s) => String(s.b)), hs = [...new Set(p.tramos_render.map(peraltes))], rs = valores((s) => s.rec_libre.toFixed(1));
  const fcs = valores((s) => String(s.fc)), fys = valores((s) => String(s.fy));
  // El peralte efectivo va en los datos si es el mismo en toda la viga; si no, en la tabla de flexión de cada tramo
  const ds = bloques.map(dComun);
  const d = ds.length && ds.every((q) => q !== null && Math.abs(q - ds[0]!) < 0.05) ? ds[0] : null;
  return (
    <>
      <H3>Materiales y geometría</H3>
      <TablaParametros titulo="" filas={[
        ["b", `${bs.join(", ")} cm`, varios(bs, "Ancho de la viga")],
        ["h", `${hs.join(", ")} cm`, varios(hs, "Peralte de la viga")],
        ["r", `${rs.join(", ")} cm`, varios(rs, "Recubrimiento libre al estribo")],
        ...(d !== null ? [["d", `${n1(d)} cm`, "Peralte efectivo"] as [string, string, string]] : []),
        ["f'_c", `${fcs.join(", ")} kgf/cm²`, varios(fcs, "Resistencia a compresión del concreto")],
        ["f_y", `${fys.join(", ")} kgf/cm²`, varios(fys, "Fluencia del acero")],
        ["", sistemaCorto(sistema, null), `Sistema estructural, dirección ${viga.direccion}${sistema === "albanileria" && p.viga.config?.amplificar_albanileria !== false ? "; momentos × 1.25" : ""}`],
      ]} />
      {p.grupo && p.grupo.length > 1 && <P>Diseño típico: envolvente de {p.grupo.length} pórticos.</P>}
      {bloques.map((bl) => <TramoCompleto key={bl.k} p={p} bloque={bl} sistema={sistemaTramo(p.tramos_render[bl.k], sistema)} estribos={estribosDe(p, bl.k)} conD={d === null} />)}
      <H3>Resumen de verificaciones</H3>
      <MatrizVerificaciones bloques={bloques} />
    </>
  );
}

function MemoriaViga({ p, viga, sistema, bloques }: { p: PayloadDiseno; viga: VigaEdificio; sistema: SistemaEstructural; bloques: Bloque[] }) {
  return (
    <>
      <Encabezado elemento={ELEMENTO} detalle={idVigaSec(viga, p)} />
      <CuerpoViga p={p} viga={viga} sistema={sistema} bloques={bloques} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Modo 3 · Diseño de todas las vigas
// ---------------------------------------------------------------------------
function MemoriaTodas() {
  const s = useBeamStore();
  const vigas = s.edificio?.vigas ?? [];
  const datos = useMemo(() => vigas.map((v) => {
    const p = s.disenos[v.id_viga];
    if (!p?.detallado) return { v, bloques: null };
    const edB = s.ediciones[v.id_viga] ?? {}, edE = s.edicionesEstribos[v.id_viga] ?? {};
    const rec = recalcularCapacidad(p, edB, edE);
    const sistema = sistemaDeViga(s.config, s.edificio, v);
    return { v, p: payloadEditado(p, edB, edE, rec), sistema, bloques: calcularBloquesTramo(p, rec, edE, Object.keys(edB).length > 0, sistema) };
  }), [vigas, s.disenos, s.ediciones, s.edicionesEstribos, s.config, s.edificio]);
  const nTramos = datos.reduce((a, d) => a + (d.bloques?.length ?? d.v.viga.tramos.length), 0);
  const faltan = datos.filter((d) => !d.bloques).length;
  return (
    <>
      <Encabezado elemento={ELEMENTO} detalle={`Todos los niveles · ${vigas.length} pórticos, ${nTramos} tramos`} />
      {faltan > 0 && <P><i>Diseñando las vigas ({vigas.length - faltan}/{vigas.length})…</i></P>}
      {datos.map((d, idx) => (
        <section key={d.v.id_viga} style={idx > 0 ? { breakBefore: "page" } : undefined} className={idx > 0 ? "mt-10 border-t border-dashed border-gray-400 pt-8" : "mt-8"}>
          <h2 className="border-b border-black pb-0.5 text-[18px] font-bold">{idVigaSec(d.v, d.p)}</h2>
          {!d.bloques ? <P><i>Diseñando…</i></P> : <CuerpoViga p={d.p!} viga={d.v} sistema={d.sistema!} bloques={d.bloques} />}
        </section>
      ))}
    </>
  );
}

const ANCHO_HOJA = 700;

export function ModalReporteCalculo() {
  const s = useBeamStore();
  const hoja = useRef<HTMLDivElement>(null);
  const zm = useZoomMemoria(ANCHO_HOJA), { zoom, visor } = zm;
  const destino = s.memoria;
  const id = s.vigaActiva;
  const pBase = id ? s.disenos[id] : undefined;
  const viga = vigaDe(s.edificio, id);
  const sistema = sistemaDeViga(s.config, s.edificio, viga);
  const edB = id ? s.ediciones[id] : undefined, edE = id ? s.edicionesEstribos[id] : undefined;
  const rec = useMemo(() => (pBase?.detallado ? recalcularCapacidad(pBase, edB ?? {}, edE ?? {}) : null), [pBase, edB, edE]);
  const p = useMemo(() => (pBase && rec ? payloadEditado(pBase, edB ?? {}, edE ?? {}, rec) : undefined), [pBase, edB, edE, rec]);
  const bloques = useMemo(() => (pBase && rec
    ? calcularBloquesTramo(pBase, rec, edE ?? {}, Object.keys(edB ?? {}).length > 0, sistema)
    : []), [pBase, rec, edB, edE, sistema]);

  const { disenarFaltantes } = s;
  useEffect(() => { if (destino.tipo === "todas") void disenarFaltantes(); }, [destino.tipo, disenarFaltantes]);

  const casosDef = id ? s.casosDeflexion[id] : undefined;
  const deflexiones = useMemo(() => (pBase && rec ? verificarDeflexionViga(pBase, rec, casosDef) : null), [pBase, rec, casosDef]);
  const fisuraciones = useMemo(() => (pBase && rec ? verificarFisuracionViga(pBase, rec) : null), [pBase, rec]);
  const valor = destino.tipo === "todas" ? "todas" : destino.tipo === "viga" ? "viga" : `tramo:${destino.tramoIdx}`;
  const cambiar = (v: string) => {
    const d: DestinoMemoria = v === "todas" ? { tipo: "todas" } : v === "viga" ? { tipo: "viga" } : { tipo: "tramo", tramoIdx: Number(v.slice(6)) };
    s.abrirModal("memoria", d);
  };

  // El elemento solo en el selector (la ventana se llama «Memoria de cálculo», como en los demás módulos), con la misma
  // identificación del encabezado. Archivo: «Viga Eje C T1», «Viga Eje C tramo 2 T1», «Vigas» (todas)
  const nombre = destino.tipo === "todas" || !viga ? "Vigas"
    : (destino.tipo === "viga" ? idViga(viga) : idTramo(viga, destino.tramoIdx)).replace(/ · |, /g, " ");
  const barra = (
    <BarraMemoria hoja={hoja} nombre={nombre} zoom={zm}>
      <select className="ml-1 h-[20px] max-w-[300px] border-none bg-transparent text-[10.5px] text-[var(--sb-text)] outline-none" value={valor} onChange={(e) => cambiar(e.target.value)}>
        {viga && p && <option value="viga">{idViga(viga)} · todos los tramos</option>}
        {viga && p && p.tramos_render.map((_, k) => <option key={k} value={`tramo:${k}`}>{idTramo(viga, k)}</option>)}
        <option value="todas">Todas las vigas</option>
      </select>
    </BarraMemoria>
  );

  const necesitaViga = destino.tipo !== "todas";
  if (necesitaViga && (!p || !viga)) {
    return (
      <VentanaModal titulo="Memoria de cálculo" ancho={420} onCerrar={s.cerrarModal}>
        <p className="px-4 py-6 text-center text-[11px] text-[var(--sb-text-dim)]">Seleccione y diseñe una viga para generar su memoria de cálculo.</p>
      </VentanaModal>
    );
  }

  return (
    <VentanaModal titulo="Memoria de cálculo" ancho={900} alto={660} onCerrar={s.cerrarModal} barra={barra} redimensionable>
      <div ref={visor} className="min-h-full w-fit min-w-full bg-[#e5e7eb] p-4 dark:bg-[#2a2f36]">
        <div ref={hoja} className="sb-imprimible mx-auto select-text bg-white px-14 py-12 font-serif text-[13px] leading-[1.45] text-black shadow-md"
             style={{ zoom, width: ANCHO_HOJA }}>
          {destino.tipo === "viga" && p && viga && <MemoriaViga p={p} viga={viga} sistema={sistema} bloques={bloques} />}
          {destino.tipo === "tramo" && p && rec && viga && bloques[destino.tramoIdx] &&
            <MemoriaTramo p={p} rec={rec} viga={viga} k={destino.tramoIdx} sistema={sistemaTramo(p.tramos_render[destino.tramoIdx], sistema)} bloque={bloques[destino.tramoIdx]} deflexion={deflexiones?.tramos[destino.tramoIdx]}
                          fisuracion={fisuraciones?.tramos[destino.tramoIdx]} />}
          {destino.tipo === "todas" && <MemoriaTodas />}
        </div>
      </div>
    </VentanaModal>
  );
}
