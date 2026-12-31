// Figuras técnicas de la memoria de cálculo (SVG a color como el visor, estilo de plano).
import { subidaTramo, textoPeralte, trazoFondo } from "../../engine/perfilViga";
import { esApoyoVertical } from "../../lib/dibujoFisico";
import { Fragment, type SVGProps } from "react";
import { diamBarra } from "../../engine/aceros";
import { ALA_SECCION, contornoConLosa, losasSeccion, textoEstribosPlano } from "../../lib/planoVigaElevacion";
import { LARGO_GANCHO, SEP_GANCHO, acomodarBarras, ganchoEstribo } from "../../lib/seccionDibujo";
import { textoRotuloEstribos } from "../../lib/rotuloArmado";
import { seccionesEditadas } from "../../engine/secciones";
import { anchoTexto, ejesDeApoyos, formatoCota, ubicarRotulo, ubicarRotulosBarras, type CajaTexto, type LineaBarra, type LugarTexto, type RotuloBarra, type Trazo } from "../../lib/geometria";
import { estribosEnApoyos } from "../../lib/estribosApoyo";
import { pielEnTramos } from "../../lib/pielViga";
import type { Recalculo } from "../../engine/capacidad";
import { cortanteComoMuros, cortanteSismicoTramo, torsionTramo, tramoPorGravedad, type Segmento } from "../../engine/diagramasViga";
import { useBeamStore, vigaDe } from "../../store/useBeamStore";
import { HALO } from "../views/graficosComunes";
import type { ApoyoRender, BarraDespiece, EstriboRender, PayloadDiseno, SeccionTransversal } from "../../types/beamDTO";
import { COLOR_SECCION } from "../../lib/coloresSeccion";
import { Fig, Pie } from "./piezasMemoria";

// Jerarquía de líneas: concreto 1.1, barras 1.6, estribos y cotas finos; guías y ordenadas en gris
// Colores del visor (la hoja de la memoria lleva siempre las variables del tema claro): concreto, acero corrido y bastones,
// estribos, cotas y diagramas iguales que en el detallado. Texto en negro de libro
const NEGRO = "#111", GRIS_LINEA = "var(--sb-text-dim)";
const GRIS_VIGA = COLOR_SECCION.concreto, GRIS_APOYO = COLOR_SECCION.concreto, GRIS_DIAGRAMA = "var(--sb-mneg-fill)";
const LINEA_CONCRETO = "var(--sb-concrete-line)", COTA = "var(--sb-cota)", ESTRIBO = "var(--sb-estribo)", ESTRIBO_TXT = "var(--sb-estribo-txt)";
const colorBarra = (q: Pick<BarraDespiece, "tipo">) => (q.tipo.startsWith("CORRIDA") ? "var(--sb-corrida)" : "var(--sb-baston)");
const FS = 10;
const TRAZO_EJE = "9 2.5 1.5 2.5";   // guía de sección (trazo y punto)

/** Texto con subíndices: «I_e1 + 2 I_e3» baja «e1» y «e3» y pone la variable en cursiva. */
function TextoSub({ t, ...resto }: { t: string } & SVGProps<SVGTextElement>) {
  return (
    <text fontSize={FS} fill={NEGRO} {...resto}>
      {t.split(/([A-Za-z]_(?:\w|\.\d)+)/).map((q, i) => {
        const m = /^([A-Za-z])_([\w.]+)$/.exec(q);
        return m
          ? <Fragment key={i}><tspan fontStyle="italic">{m[1]}</tspan><tspan dy={2.5} fontSize="0.72em">{m[2]}</tspan></Fragment>
          : <tspan key={i} dy={i ? -2.5 : 0}>{q}</tspan>;
      })}
    </text>
  );
}

/** Cota horizontal, la única de las figuras, como la del visor (DetalladoView, cotaH): `abajo`, el texto bajo la línea;
 *  `fina`, la de las secciones (marcas más cortas y trazo más fino). */
function CotaH({ x1, x2, y, t, abajo = false, fina = false }: { x1: number; x2: number; y: number; t: string; abajo?: boolean; fina?: boolean }) {
  const m = fina ? 2 : 3;
  return (
    <g stroke={COTA} strokeWidth={fina ? 0.45 : 0.6}>
      <line x1={x1} y1={y} x2={x2} y2={y} />
      {[x1, x2].map((x, i) => <g key={i}><line x1={x} y1={y - m - 1} x2={x} y2={y + m + 1} /><line x1={x - m} y1={y + m} x2={x + m} y2={y - m} strokeWidth={fina ? 0.6 : 1} /></g>)}
      {/* Con halo, como el visor: la línea de eje y las de referencia no cruzan el texto */}
      {t && <text x={(x1 + x2) / 2} y={abajo ? y + 10 : y - 3} fontSize={FS - 1} textAnchor="middle" fill={COTA} {...HALO}>{t}</text>}
    </g>
  );
}

function Rotura({ x1, x2, y }: { x1: number; x2: number; y: number }) {
  const xc = (x1 + x2) / 2, d = Math.min(5, (x2 - x1) / 6);
  return <path d={`M${x1 - 5},${y} L${xc - d},${y} L${xc - d / 2},${y - 4} L${xc + d / 2},${y + 4} L${xc + d},${y} L${x2 + 5},${y}`} fill="none" stroke={LINEA_CONCRETO} strokeWidth={0.7} />;
}

/** Rotura en el extremo de una viga que continúa (línea vertical con quiebre). */
function RoturaV({ x, y1, y2 }: { x: number; y1: number; y2: number }) {
  const yc = (y1 + y2) / 2, d = Math.min(5, (y2 - y1) / 6);
  return <path d={`M${x},${y1 - 5} L${x},${yc - d} L${x - 4},${yc - d / 2} L${x + 4},${yc + d / 2} L${x},${yc + d} L${x},${y2 + 5}`} fill="none" stroke={LINEA_CONCRETO} strokeWidth={0.7} />;
}

const Achurado = ({ id }: { id: string }) => (
  <defs>
    <pattern id={id} patternUnits="userSpaceOnUse" width={5} height={5} patternTransform="rotate(45)">
      <line x1={0} y1={0} x2={0} y2={5} stroke={LINEA_CONCRETO} strokeWidth={0.5} />
    </pattern>
  </defs>
);

/** Estribos de un tramo con el rótulo del plano: «1□Ø3/8":1@.05,10@.125,rto@.25 c/ext.». */
export const textoEstribos = (e: EstriboRender): string =>
  textoRotuloEstribos(1, 0, textoEstribosPlano(e)) + (e.n_ramas > 2 ? ` (${e.n_ramas} ramas)` : "");

/** Barras del tramo: las que tienen largo dentro de su luz libre, de cara a cara. Las del tramo vecino (aunque entren
 *  al apoyo común, como la corrida anclada en una placa) no son de este tramo. */
export function barrasDelTramo(p: PayloadDiseno, k: number): BarraDespiece[] {
  const a = p.apoyos_render[k], b = p.apoyos_render[k + 1];
  return p.barras_despiece.filter((q) => Math.min(q.x_fin, b.x_inicio) - Math.max(q.x_inicio, a.x_fin) > 0.01);
}

/** Lo que se dibuja de un tramo: su luz libre; el apoyo extremo entero, con la viga cerrada en su cara exterior; del
 *  apoyo interior, hasta donde llegan las barras del tramo (10 cm más, sin pasar de su mitad), cortado con una rotura. */
function vistaTramo(p: PayloadDiseno, k: number): { x0: number; x1: number; cortaIzq: boolean; cortaDer: boolean; barras: BarraDespiece[] } {
  const a = p.apoyos_render[k], b = p.apoyos_render[k + 1], ultimo = p.apoyos_render.length - 1;
  const barras = barrasDelTramo(p, k);
  const alcance = (ap: ApoyoRender, haciaIzq: boolean) => {
    const mitad = (ap.x_fin - ap.x_inicio) / 2;
    const dentro = Math.max(0, ...barras.map((q) => (haciaIzq ? ap.x_fin - q.x_inicio : q.x_fin - ap.x_inicio)));
    return Math.min(mitad, Math.max(Math.min(0.3, mitad), dentro + 0.1));
  };
  const cortaIzq = k > 0 && !a.es_extremo, cortaDer = k + 1 < ultimo && !b.es_extremo;
  return {
    barras, cortaIzq, cortaDer,
    x0: cortaIzq ? a.x_fin - alcance(a, true) : a.x_inicio,
    x1: cortaDer ? b.x_inicio + alcance(b, false) : b.x_fin,
  };
}

const W_FIG = 600, MX_FIG = 20;
/** Marco común de la elevación y los diagramas de un tramo: lo que se ve de cada apoyo y la escala horizontal. Así las
 *  caras de los apoyos de un diagrama caen justo bajo las de su elevación, como en el visor. */
function useMarcoTramo(p: PayloadDiseno, k: number) {
  const a = p.apoyos_render[k], b = p.apoyos_render[k + 1];
  const vista = vistaTramo(p, k);
  // Ejes de la grilla de los apoyos del tramo, como el visor: burbuja arriba y línea de eje que baja por el apoyo. Siempre
  // los dos: del apoyo interior la vista llega hasta pasar su eje (con aire para la burbuja), sin salir del apoyo
  const edificio = useBeamStore((s) => s.edificio);
  const vigaEd = vigaDe(edificio, p.id_viga);
  const ejesAp = edificio && vigaEd ? ejesDeApoyos(edificio, vigaEd, p.apoyos_render) : [];
  const ejeA = ejesAp[k] ?? null, ejeB = ejesAp[k + 1] ?? null;
  const aire = 16 * (vista.x1 - vista.x0) / (W_FIG - 2 * MX_FIG);
  const alcanzaA = !!ejeA && (!vista.cortaIzq || (ejeA.s >= a.x_inicio && ejeA.s - aire > a.x_inicio - 1e-6 && vista.x0 - (ejeA.s - aire) < 0.6));
  const alcanzaB = !!ejeB && (!vista.cortaDer || (ejeB.s <= b.x_fin && ejeB.s + aire < b.x_fin + 1e-6 && ejeB.s + aire - vista.x1 < 0.6));
  const conEjes = alcanzaA && alcanzaB;
  const x0 = conEjes && vista.cortaIzq ? Math.min(vista.x0, ejeA!.s - aire) : vista.x0;
  const x1 = conEjes && vista.cortaDer ? Math.max(vista.x1, ejeB!.s + aire) : vista.x1;
  const sx = (W_FIG - 2 * MX_FIG) / (x1 - x0);
  return { a, b, vista, x0, x1, sx, X: (v: number) => MX_FIG + (v - x0) * sx, ejes: conEjes ? [ejeA!, ejeB!] : [] };
}

/** Qué se resalta de la elevación: el acero por flexión (sin estribos), los estribos o el acero de piel (con lo demás
 *  tenue), o el armado completo. */
type EtapaArmado = "flexion" | "estribos" | "piel" | "completo";
const TENUE = 0.3;

/** Elevación del tramo con apoyos, ejes, luz libre y el acero de la etapa. Solo el tramo y su acero: el apoyo extremo
 *  cierra la viga; el interior se corta con una rotura (sigue la viga). */
function Elevacion({ p, k, etapa }: { p: PayloadDiseno; k: number; etapa: EtapaArmado }) {
  const t = p.tramos_render[k];
  const H = t.y_tope - t.y_fondo;
  const { a, b, vista, x0, x1, sx, X, ejes } = useMarcoTramo(p, k);
  const { barras } = vista;
  const W = W_FIG, sy = Math.min(sx * 2.5, 92 / H);
  const conBarras = etapa === "flexion" || etapa === "completo", conEstribos = etapa !== "flexion";
  const rotulaEstribos = etapa === "estribos" || etapa === "completo";
  const idP = `mem-${etapa}-${k}`;
  const est = p.estribos_render.find((e) => e.tramo_idx === k);
  // Estribos de montaje de las placas del tramo (los mismos del detallado y del plano), en la parte que se dibuja
  const apagados = useBeamStore((s) => s.montajeApagado[p.id_viga]);
  const montaje = !conEstribos ? [] : estribosEnApoyos(p.apoyos_render, p.barras_despiece, p.estribos_render, apagados ?? [])
    .filter((ea) => ea.apoyo_idx === k || ea.apoyo_idx === k + 1);
  // Acero de piel del tramo, y estribos de suspensión donde llega otra viga
  const pieles = etapa === "piel" || etapa === "completo" ? pielEnTramos(p.apoyos_render, p.tramos_render, p.estribos_render, p.barras_despiece).filter((q) => q.tramo_idx === k) : [];
  const suspensiones = conEstribos ? (p.suspensiones ?? []).filter((q) => q.tramo_idx === k) : [];
  const cotasB = conBarras ? barras.filter((q) => q.apoyo_idx === k || q.apoyo_idx === k + 1) : [];
  const R_EJE = 8, yBurbuja = 10;
  // Cotas de bastones en filas para que no se monten sobre las de otras capas
  const filasSup = Math.max(conBarras ? 1 : 0, ...cotasB.filter((q) => q.cara === "sup").map((q) => q.nivel_dibujo));
  const filasInf = Math.max(0, ...cotasB.filter((q) => q.cara === "inf").map((q) => q.nivel_dibujo));
  const stub = 26, yCotaApoyos = ejes.length ? yBurbuja + R_EJE + 18 : 14, yT = yCotaApoyos + 14 * filasSup + 14 + stub;
  const Y = (v: number) => yT + (t.y_tope - v) * sy, yB = Y(t.y_fondo);
  const yCotasInf = yB + stub + 12, yLeyenda = Math.max(yCotasInf + 14 * filasInf + 8, yB + stub + (rotulaEstribos ? 20 : 0));
  const alto = yLeyenda + (etapa === "completo" ? 26 : rotulaEstribos ? 12 : 8);
  const xm = X((a.x_fin + b.x_inicio) / 2);
  // Fondo de la viga en lo que se dibuja: inclinado en una cartela, recto dentro de los apoyos
  const fondoVisto = trazoFondo(p, x0, x1).map(([x, sube]) => [X(x), Y(t.y_fondo + sube)]);
  // Rótulos como en el visor: los de las corridas ocupan su lugar y los de los bastones no tapan barras ni rótulos
  const yBarra = (q: (typeof barras)[number]) => Y(q.geometria_svg[q.gancho_inicio > 0 ? 1 : 0][1]);
  const anchoRotulo = (texto: string) => texto.length * (FS - 1) * 0.56 + 4;
  const rotulo = (q: (typeof barras)[number]) => `${q.cantidad}Ø${q.diametro}`;
  const corridas = (["sup", "inf"] as const).flatMap((c) => {
    const q = barras.find((r) => r.tipo.startsWith("CORRIDA") && r.cara === c);
    return q && conBarras ? [{ c, texto: rotulo(q), y: c === "sup" ? yT - 3 : yB + 10 }] : [];
  });
  const ocupadas: CajaTexto[] = corridas.map(({ texto, y }) => [xm - anchoRotulo(texto) / 2, y - (FS - 1), xm + anchoRotulo(texto) / 2, y + 1]);
  const lineas: LineaBarra[] = [...barras.map((q) => ({ id: q.id_barra, x0: X(q.x_inicio), x1: X(q.x_fin), y: yBarra(q) })),
    ...pieles.flatMap((q) => q.ys.map((y, i) => ({ id: `piel${i}`, x0: X(q.rangos[i][0]), x1: X(q.rangos[i][1]), y: Y(y) })))];
  const bastones = barras.filter((q) => !q.tipo.startsWith("CORRIDA") && Math.min(q.x_fin, b.x_inicio) > Math.max(q.x_inicio, a.x_fin));
  const rotulos: (RotuloBarra & { t: string; color: string })[] = [
    ...(conBarras ? bastones.map((q) => ({
      id: q.id_barra, rangos: [[X(Math.max(q.x_inicio, a.x_fin)), X(Math.min(q.x_fin, b.x_inicio))] as [number, number]],
      yBarra: yBarra(q), abajo: q.cara === "sup", ancho: anchoRotulo(rotulo(q)), alto: FS - 1, t: rotulo(q), color: colorBarra(q),
    })) : []),
    ...pieles.map((q) => ({
      id: "piel", rangos: [[X(a.x_fin), X(b.x_inicio)] as [number, number]], yBarra: Y(q.ys[q.ys.length - 1]), abajo: false,
      ancho: anchoRotulo(q.texto), alto: FS - 1, t: q.texto, color: "var(--sb-baston)",
    })),
  ];
  const ubicados = ubicarRotulosBarras(rotulos, lineas, ocupadas);
  // Textos que cruza una línea de eje (cotas y rótulo de los estribos del apoyo): la línea se corta en ellos, como en el plano
  const textosEje: [xc: number, y: number, t: string, fs: number][] = [
    ...(!vista.cortaIzq ? [[(X(a.x_inicio) + X(a.x_fin)) / 2, yCotaApoyos - 3, formatoCota(a.x_fin - a.x_inicio), FS - 1] as [number, number, string, number]] : []),
    ...(!vista.cortaDer ? [[(X(b.x_inicio) + X(b.x_fin)) / 2, yCotaApoyos - 3, formatoCota(b.x_fin - b.x_inicio), FS - 1] as [number, number, string, number]] : []),
    ...cotasB.flatMap((q): [number, number, string, number][] => {
      const ap = p.apoyos_render[q.apoyo_idx!];
      const yC = q.cara === "sup" ? yCotaApoyos + 14 * q.nivel_dibujo : yCotasInf + 14 * (q.nivel_dibujo - 1);
      return ap === a && q.L_der ? [[(X(a.x_fin) + X(a.x_fin + q.L_der)) / 2, yC - 3, formatoCota(q.L_der), FS - 1]]
        : ap === b && q.L_izq ? [[(X(b.x_inicio - q.L_izq) + X(b.x_inicio)) / 2, yC - 3, formatoCota(q.L_izq), FS - 1]] : [];
    }),
    ...(rotulaEstribos ? montaje : []).flatMap((ea): [number, number, string, number][] => {
      const ap = p.apoyos_render[ea.apoyo_idx], xc = X((Math.max(ap.x_inicio, x0) + Math.min(ap.x_fin, x1)) / 2);
      return [[xc, yB + 10, textoRotuloEstribos(1, 0, ea.lineas[0]), FS - 1.5], [xc, yB + 19, ea.lineas[1] ?? "", FS - 1.5]];
    }),
  ];
  /** Tramos de la línea de eje en `xe` entre y1 e y2, sin pasar por los textos. */
  const tramosEje = (xe: number, y1: number, y2: number): [number, number][] => {
    const cortes = textosEje.filter(([xc, , t, fs]) => t && Math.abs(xc - xe) < anchoTexto(t, fs) / 2 + 1.5)
      .map(([, y, , fs]): [number, number] => [y - fs * 0.8 - 1.5, y + fs * 0.25 + 1.5]).sort((u, v) => u[0] - v[0]);
    const res: [number, number][] = [];
    let ya = y1;
    cortes.forEach(([c0, c1]) => { if (c0 > ya) res.push([ya, c0]); ya = Math.max(ya, c1); });
    if (ya < y2) res.push([ya, y2]);
    return res;
  };
  // Estribos resaltados con el color de su rótulo; tenues donde manda la piel
  const trazoEstribo = etapa === "estribos" ? { stroke: ESTRIBO_TXT, strokeWidth: 1.1 } : { stroke: ESTRIBO, strokeWidth: 0.6 };
  const estribosTramo = conEstribos && (
    <g opacity={etapa === "piel" ? TENUE + 0.15 : undefined}>
      {est?.x_estribos.filter((q) => q > a.x_fin && q < b.x_inicio).map((q, i) => (
        <line key={i} x1={X(q)} y1={Y(est.y_superior)} x2={X(q)} y2={Y(est.y_inferior + subidaTramo(t, q))} {...trazoEstribo} />
      ))}
      {suspensiones.map((s, i) => (
        <g key={`s${i}`}>
          {s.x_estribos.map((q) => <line key={q} x1={X(q)} y1={Y(s.y_superior)} x2={X(q)} y2={Y(s.y_inferior + subidaTramo(t, q))} {...trazoEstribo} />)}
          {rotulaEstribos && <text x={X((s.x_inicio + s.x_fin) / 2)} y={yB + 20} fontSize={FS - 1.5} textAnchor="middle" fill={ESTRIBO_TXT} {...HALO}>{s.texto}</text>}
        </g>
      ))}
      {montaje.map((ea) => {
        const ap = p.apoyos_render[ea.apoyo_idx];
        const xa = Math.max(ap.x_inicio, x0), xb = Math.min(ap.x_fin, x1), xc = X((xa + xb) / 2);
        return (
          <g key={`m${ea.apoyo_idx}`}>
            {ea.x_estribos.filter((q) => q > x0 + 0.02 && q < x1 - 0.02).map((q, i) => (
              <line key={i} x1={X(q)} y1={Y(ea.y_superior)} x2={X(q)} y2={Y(ea.y_inferior)} {...trazoEstribo} />
            ))}
            {rotulaEstribos && <>
              <text x={xc} y={yB + 10} fontSize={FS - 1.5} textAnchor="middle" fill={ESTRIBO_TXT} {...HALO}>{textoRotuloEstribos(1, 0, ea.lineas[0])}</text>
              <text x={xc} y={yB + 19} fontSize={FS - 1.5} textAnchor="middle" fill={ESTRIBO_TXT} {...HALO}>{ea.lineas[1]}</text>
            </>}
          </g>
        );
      })}
    </g>
  );
  return (
      <svg viewBox={`0 0 ${W} ${alto}`} className="block w-full" fontFamily="serif">
        <Achurado id={`${idP}-ach`} />
        <clipPath id={`${idP}-clip`}><rect x={X(x0)} y={0} width={X(x1) - X(x0)} height={yLeyenda} /></clipPath>
        {([[a, true], [b, false]] as const).map(([ap, izq], i) => {
          const corta = izq ? vista.cortaIzq : vista.cortaDer;
          // Parte visible del apoyo: entero si es extremo, hasta la rotura si es interior
          const xa = izq ? x0 : ap.x_inicio, xb = izq ? ap.x_fin : x1;
          const yArriba = ap.continua_arriba === false ? yT : yT - stub, yAbajo = yB + stub;
          const cara = izq ? ap.x_fin : ap.x_inicio, exterior = izq ? ap.x_inicio : ap.x_fin;
          if (ap.tipo === "libre" && ap.x_fin - ap.x_inicio < 1e-6) return null;   // punta libre: la viga se cierra en su extremo
          if (ap.tipo === "viga" || ap.tipo === "libre") {
            // Viga de otra dirección donde se apoya: su corte b × h achurado, como en el detallado y el plano
            const c = (p.vigas_cruzadas ?? []).find((q) => Math.abs(q.x_inicio - ap.x_inicio) < 1e-3 && Math.abs(q.x_fin - ap.x_fin) < 1e-3);
            const hv = c ? Math.max(...c.contorno.map((q) => q[1])) : H;
            return (
              <g key={i}>
                <rect x={X(xa)} y={yT} width={(xb - xa) * sx} height={hv * sy} fill={GRIS_APOYO} stroke="none" />
                <rect x={X(xa)} y={yT} width={(xb - xa) * sx} height={hv * sy} fill={`url(#${idP}-ach)`} stroke={LINEA_CONCRETO} strokeWidth={1} />
              </g>
            );
          }
          return (
            <g key={i}>
              <rect x={X(xa)} y={yArriba} width={(xb - xa) * sx} height={yAbajo - yArriba} fill={GRIS_APOYO} stroke="none" />
              {/* Cara del tramo: el apoyo arriba y abajo de la viga; la viga entra al nudo */}
              {yArriba < yT && <line x1={X(cara)} y1={yArriba} x2={X(cara)} y2={yT} stroke={LINEA_CONCRETO} strokeWidth={1} />}
              <line x1={X(cara)} y1={yB} x2={X(cara)} y2={yAbajo} stroke={LINEA_CONCRETO} strokeWidth={1} />
              {/* Rotura del apoyo arriba y abajo; del lado del corte no sobresale de la rotura vertical */}
              {yArriba < yT && <Rotura x1={X(xa) + (corta && izq ? 5 : 0)} x2={X(xb) - (corta && !izq ? 5 : 0)} y={yArriba} />}
              <Rotura x1={X(xa) + (corta && izq ? 5 : 0)} x2={X(xb) - (corta && !izq ? 5 : 0)} y={yAbajo} />
              {/* Apoyo extremo: su cara exterior cierra la viga en toda su altura */}
              {!corta && <line x1={X(exterior)} y1={yArriba} x2={X(exterior)} y2={yAbajo} stroke={LINEA_CONCRETO} strokeWidth={1.1} />}
            </g>
          );
        })}
        <polygon points={[[X(x0), yT], ...fondoVisto, [X(x1), yT]].map((q) => q.join(",")).join(" ")} fill={GRIS_VIGA} stroke="none" />
        {/* Cara superior: no cruza una columna o placa que sigue arriba (como el detallado) */}
        {([[x0, a.x_fin, a], [a.x_fin, b.x_inicio, null], [b.x_inicio, x1, b]] as const)
          .filter(([, , ap]) => !ap || !esApoyoVertical(ap) || ap.continua_arriba === false)
          .map(([p, q], i) => <line key={`cs${i}`} x1={X(p)} y1={yT} x2={X(q)} y2={yT} stroke={LINEA_CONCRETO} strokeWidth={1.1} />)}
        <polyline points={fondoVisto.map((q) => q.join(",")).join(" ")} fill="none" stroke={LINEA_CONCRETO} strokeWidth={1.1} />
        {/* Apoyo extremo: la viga termina en su cara exterior (por encima del relleno de la viga) */}
        {!vista.cortaIzq && <line x1={X(a.x_inicio)} y1={yT} x2={X(a.x_inicio)} y2={fondoVisto[0][1]} stroke={LINEA_CONCRETO} strokeWidth={1.1} />}
        {!vista.cortaDer && <line x1={X(b.x_fin)} y1={yT} x2={X(b.x_fin)} y2={fondoVisto[fondoVisto.length - 1][1]} stroke={LINEA_CONCRETO} strokeWidth={1.1} />}
        {/* Apoyo interior: la viga y el apoyo siguen, se cortan con una rotura */}
        {vista.cortaIzq && <RoturaV x={X(x0)} y1={a.continua_arriba === false ? yT : yT - stub} y2={esApoyoVertical(a) ? yB + stub : yB} />}
        {vista.cortaDer && <RoturaV x={X(x1)} y1={b.continua_arriba === false ? yT : yT - stub} y2={esApoyoVertical(b) ? yB + stub : yB} />}
        {/* Línea de eje sobre el concreto y bajo el acero, hasta el final del muñón inferior; burbuja arriba como el visor */}
        {ejes.map((q) => (
          <g key={`e${q.nombre}`}>
            {tramosEje(X(q.s), yBurbuja + R_EJE, yB + stub).map(([u, v]) => (
              <line key={u} x1={X(q.s)} y1={u} x2={X(q.s)} y2={v} stroke={GRIS_LINEA} strokeWidth={0.6} strokeDasharray="10 3 2 3" />
            ))}
            <circle cx={X(q.s)} cy={yBurbuja} r={R_EJE} fill="var(--sb-bg)" stroke={GRIS_LINEA} strokeWidth={0.8} />
            <text x={X(q.s)} y={yBurbuja + 3.5} fontSize={FS - 1} textAnchor="middle" fill={COTA}>{q.nombre}</text>
          </g>
        ))}
        {/* Línea de referencia de cada cota de bastón hasta el extremo de su barra (como las cadenas del visor) */}
        {cotasB.map((q, i) => {
          const ap = p.apoyos_render[q.apoyo_idx!];
          const yC = q.cara === "sup" ? yCotaApoyos + 14 * q.nivel_dibujo : yCotasInf + 14 * (q.nivel_dibujo - 1);
          const xr = ap === a && q.L_der ? a.x_fin + q.L_der : ap === b && q.L_izq ? b.x_inicio - q.L_izq : null;
          return xr === null ? null : <line key={`r${i}`} x1={X(xr)} y1={yC} x2={X(xr)} y2={yBarra(q)} stroke={COTA} strokeWidth={0.5} strokeDasharray="2 2" />;
        })}
        {etapa !== "estribos" && estribosTramo}
        <g clipPath={`url(#${idP}-clip)`}>
          <g opacity={conBarras ? undefined : TENUE}>
            {barras.map((q) => (
              <path key={q.id_barra} d={q.geometria_svg.map(([px, py], i) => `${i ? "L" : "M"}${X(px)},${Y(py)}`).join(" ")}
                    fill="none" stroke={colorBarra(q)} strokeWidth={1.6} strokeLinejoin="round" />
            ))}
          </g>
          {pieles.flatMap((q) => q.ys.map((y, i) => (
            <line key={`p${y}`} x1={X(q.rangos[i][0])} y1={Y(y)} x2={X(q.rangos[i][1])} y2={Y(y)} stroke="var(--sb-baston)" strokeWidth={etapa === "piel" ? 1.6 : 0.9} />
          )))}
          {rotulos.map((q) => {
            const u = ubicados.get(q.id);
            if (!u) return null;
            // Un rótulo que cae sobre el borde de la viga sale entero, a la altura del de la corrida, con el halo del papel
            const y = u.y > yT - 1 && u.y - FS + 2 < yT ? yT - 3 : u.y > yB && u.y - FS + 2 < yB + 1 ? yB + 10 : u.y;
            return (
              <g key={`t${q.id}`}>
                {u.guia && <line x1={u.guia[0]} y1={u.guia[1]} x2={u.guia[2]} y2={u.guia[3]} stroke={q.color} strokeWidth={0.4} />}
                <text x={u.x} y={y} fontSize={FS - 1} textAnchor="middle" fill={q.color} {...HALO} stroke={y < yT || y > yB + 5 ? "var(--sb-bg)" : GRIS_VIGA}>{q.t}</text>
              </g>
            );
          })}
        </g>
        {etapa === "estribos" && estribosTramo}
        {corridas.map(({ c, texto, y }) => <text key={c} x={xm} y={y} fontSize={FS - 1} textAnchor="middle" fill="var(--sb-corrida)" {...HALO}>{texto}</text>)}
        {/* Ancho de los apoyos solo si se dibujan enteros (los extremos); la luz libre siempre */}
        {!vista.cortaIzq && <CotaH x1={X(a.x_inicio)} x2={X(a.x_fin)} y={yCotaApoyos} t={formatoCota(a.x_fin - a.x_inicio)} />}
        <CotaH x1={X(a.x_fin)} x2={X(b.x_inicio)} y={yCotaApoyos} t={formatoCota(t.x_fin - t.x_inicio)} />
        {!vista.cortaDer && <CotaH x1={X(b.x_inicio)} x2={X(b.x_fin)} y={yCotaApoyos} t={formatoCota(b.x_fin - b.x_inicio)} />}
        {cotasB.map((q, i) => {
          const ap = p.apoyos_render[q.apoyo_idx!];
          const yC = q.cara === "sup" ? yCotaApoyos + 14 * q.nivel_dibujo : yCotasInf + 14 * (q.nivel_dibujo - 1);
          return ap === a && q.L_der ? <CotaH key={i} x1={X(a.x_fin)} x2={X(a.x_fin + q.L_der)} y={yC} t={formatoCota(q.L_der)} />
            : ap === b && q.L_izq ? <CotaH key={i} x1={X(b.x_inicio - q.L_izq)} x2={X(b.x_inicio)} y={yC} t={formatoCota(q.L_izq)} /> : null;
        })}
        {est && rotulaEstribos && <text x={xm} y={yLeyenda + 6} fontSize={FS} textAnchor="middle" fill={ESTRIBO_TXT}>{textoEstribos(est)}</text>}
        {etapa === "completo" && <text x={xm} y={yLeyenda + 18} fontSize={FS} textAnchor="middle" fill={NEGRO}>{`V(${formatoCota(t.b_cm / 100)}x${textoPeralte(t)})`}</text>}
      </svg>
  );
}

/** Armado final del tramo: acero corrido, bastones, estribos y acero de piel, con sus cotas. */
export function FiguraArmado({ p, k, n }: { p: PayloadDiseno; k: number; n: number }) {
  return <figure className="my-3"><Elevacion p={p} k={k} etapa="completo" /><Pie n={n}>Armado del tramo {k + 1}.</Pie></figure>;
}

/** Rótulo de una cara como el del visor: bastones rellenos (●) y corridas en anillo (○), del mayor diámetro al menor.
 *  Es la misma partesCara de DetalladoView: deben quedar iguales hasta llevarla a lib/seccionDibujo.ts. */
function partesCara(s: SeccionTransversal, cara: "sup" | "inf"): { t: string; c: string; s: string }[] {
  const grupos = (corrida: boolean) => {
    const m = new Map<string, number>();
    s.varillas.filter((v) => v.cara === cara && v.tipo.startsWith("CORRIDA") === corrida && v.tipo !== "PIEL")
      .forEach((v) => m.set(v.diametro, (m.get(v.diametro) ?? 0) + 1));
    return [...m.entries()].sort((a, b) => diamBarra(b[0]) - diamBarra(a[0])).map(([d, q]) => `${q}Ø${d}`).join(" + ");
  };
  return [{ t: grupos(false), c: "var(--sb-baston)", s: "● " }, { t: grupos(true), c: "var(--sb-corrida)", s: "○ " }].filter((q) => q.t);
}
const textoCara = (s: SeccionTransversal, cara: "sup" | "inf") =>
  `${cara === "sup" ? "Sup.: " : "Inf.: "}${partesCara(s, cara).map((q) => q.s + q.t).join(" + ")}`;

/** Cota vertical de la sección (peralte y espesor de losa), la pareja fina de CotaH como en el visor (cotaV de
 *  dibujarSecciones): texto girado a un lado (`lado`), en notación de plano (.60). */
function CotaV({ x, y1, y2, t, lado = 1 }: { x: number; y1: number; y2: number; t: string; lado?: 1 | -1 }) {
  return (
    <g stroke={COTA}>
      <line x1={x} y1={y1} x2={x} y2={y2} strokeWidth={0.45} />
      {[y1, y2].map((y, i) => (
        <g key={i}>
          <line x1={x - 3} y1={y} x2={x + 3} y2={y} strokeWidth={0.35} />
          <line x1={x - 2} y1={y + 2} x2={x + 2} y2={y - 2} strokeWidth={0.6} />
        </g>
      ))}
      <text transform={`translate(${x + 9 * lado},${(y1 + y2) / 2}) rotate(-90)`} fontSize={FS - 1} textAnchor="middle" stroke="none" fill={COTA}>{t}</text>
    </g>
  );
}

/**
 * Sección de la viga como la del visor (DetalladoView, dibujarSecciones): el alma con la losa del modelo a cada lado (en
 * T, en L o rectangular, lib/planoVigaElevacion), el estribo de esquinas redondeadas con su gancho a 135°, las corridas
 * en anillo y los bastones rellenos a su diámetro, las cotas en notación de plano y debajo el acero de cada cara.
 * `ss`: px por metro; (cx, yT): centro del alma y borde superior.
 */
function SeccionVisor({ s, cx, yT, ss, fs, estribo, titulo }: {
  s: SeccionTransversal; cx: number; yT: number; ss: number; fs: number; estribo: string; titulo: string;
}) {
  const ala = ALA_SECCION, x0 = cx - (s.b * ss) / 2;
  const P = (px: number, py: number): [number, number] => [x0 + px * ss, yT + (s.h - py) * ss];
  const [ti, td] = losasSeccion(s);
  const contorno = contornoConLosa(s.b, s.h, [ti, td], ala).map(([x, y]) => P(x, y));
  // Barras dentro del estribo, a su diámetro, sin cruzar su línea ni pisarse (como el visor)
  // Sin el contorno del estribo (dato viejo), uno a 4 cm de las caras para no dejar la figura en blanco
  const est = s.estribo?.length ? s.estribo : [[0.04, 0.04], [s.b - 0.04, s.h - 0.04]];
  const xsE = est.map((q) => q[0]), ysE = est.map((q) => q[1]);
  const [ex0, ey0] = P(Math.min(...xsE), Math.max(...ysE)), [ex1, ey1] = P(Math.max(...xsE), Math.min(...ysE));
  const { circulos, radioEstribo: radio } = acomodarBarras(
    s.varillas.map((v) => { const [vx, vy] = P(v.x, v.y); return { v, cx: vx, cy: vy, r: Math.max(1.1, v.r * ss) }; }), ex0, ex1, ey0, ey1, 0.8);
  const [xa, ya] = P(0, 0), [xb] = P(s.b, 0), [, yh] = P(0, s.h);
  const xr = P(s.b + (td ? ala : 0), 0)[0] + 12;
  const piel = s.texto_piel && !/^no requerido/i.test(s.texto_piel);
  const lineas: { t: string | { t: string; c: string; s: string }[]; tenue?: boolean }[] = [
    { t: partesCara(s, "sup") }, { t: partesCara(s, "inf") }, ...(piel ? [{ t: `Lat.: ${s.texto_piel}`, tenue: true }] : []),
    ...(estribo ? [{ t: `Est.: ${estribo}`, tenue: true }] : []),
  ];
  const y0 = ya + 33;
  return (
    <g>
      <polygon points={contorno.map((q) => q.join(",")).join(" ")} fill={COLOR_SECCION.concreto} stroke={LINEA_CONCRETO} strokeWidth={0.8} strokeLinejoin="miter" />
      {/* El alma continúa dentro de la losa */}
      {([[0, ti], [s.b, td]] as const).map(([x, t]) => (t ? <line key={x} x1={P(x, s.h)[0]} y1={P(x, s.h)[1]} x2={P(x, s.h - t)[0]} y2={P(x, s.h - t)[1]}
                                                                stroke={LINEA_CONCRETO} strokeWidth={0.5} strokeDasharray="2 1.5" /> : null))}
      <rect x={ex0} y={ey0} width={ex1 - ex0} height={ey1 - ey0} rx={radio} fill="none" stroke="var(--sb-text)" strokeWidth={0.75} />
      {ganchoEstribo(ex0, ey0, radio, 1, Math.max(7, LARGO_GANCHO * ss), Math.max(1.2, SEP_GANCHO * ss)).map(([p, q], i) =>
        <line key={i} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} stroke="var(--sb-text)" strokeWidth={0.75} strokeLinecap="round" />)}
      {circulos.map(({ v, cx: vx, cy: vy, r }, i) => {
        const corrida = v.tipo.startsWith("CORRIDA"), color = corrida ? "var(--sb-corrida)" : v.tipo === "PIEL" ? "var(--sb-estribo)" : "var(--sb-baston)";
        return <circle key={i} cx={vx} cy={vy} r={r} fill={corrida ? COLOR_SECCION.concreto : color} stroke={color} strokeWidth={0.6} />;
      })}
      <CotaH x1={xa} x2={xb} y={ya + 10} t={formatoCota(s.b)} abajo fina />
      <CotaV x={xr} y1={yh} y2={ya} t={formatoCota(s.h)} />
      {/* Espesor de la losa del modelo, por fuera de su ala (la izquierda; en una viga en L hacia la derecha, la derecha) */}
      {ti > 0 && s.losa_izq !== undefined && <CotaV x={P(-ala, 0)[0] - 12} y1={yh} y2={P(0, s.h - ti)[1]} t={formatoCota(ti)} lado={-1} />}
      {!(ti > 0 && s.losa_izq !== undefined) && td > 0 && s.losa_der !== undefined && <CotaV x={xr + 14} y1={yh} y2={P(0, s.h - td)[1]} t={formatoCota(td)} />}
      {lineas.map((l, i) => (
        <text key={i} x={cx} y={y0 + i * 11} fontSize={fs} textAnchor="middle" fill={l.tenue ? "var(--sb-text-dim)" : COTA}>
          {typeof l.t === "string" ? l.t : <>
            <tspan>{i === 0 ? "Sup.: " : "Inf.: "}</tspan>
            {l.t.map((q, j) => <Fragment key={j}>{j > 0 && <tspan> + </tspan>}<tspan fill={q.c}>{q.s}</tspan><tspan>{q.t}</tspan></Fragment>)}
          </>}
        </text>
      ))}
      <text x={cx} y={y0 + lineas.length * 11 + 6} fontSize={FS} textAnchor="middle" fill={NEGRO}>{titulo}</text>
    </g>
  );
}

/** Cara izquierda, centro de la luz y cara derecha del tramo, con el dibujo de sección del visor. */
export function FiguraTresSecciones({ p, k, n, estribo }: {
  p: PayloadDiseno; k: number; n: number; estribo: (posicion: "izq" | "centro" | "der") => string;
}) {
  const secs = seccionesEditadas(p, p.barras_despiece, p.estribos_render).filter((s) => s.tramo_idx === k);
  const orden = ["izq", "centro", "der"].map((pos) => secs.find((s) => s.posicion === pos)).filter(Boolean) as SeccionTransversal[];
  if (!orden.length) return null;
  const W = 600, SLOT = W / 3;
  const hMax = Math.max(...orden.map((s) => s.h));
  // Del mayor tamaño que deja el tercio (con las alas, la cota de la losa y el rótulo de acero más largo), sin deformarla
  const anchoTxt = Math.max(...orden.flatMap((s) => [textoCara(s, "sup"), textoCara(s, "inf")]).map((t) => t.length * (FS - 1.5) * 0.52));
  // Ancho útil del tercio: el contorno con sus alas más las dos cotas verticales (≈ 26 px por lado)
  const ss = Math.min(150 / hMax, ...orden.map((s) => (SLOT - 62) / (s.b + 2 * ALA_SECCION)));
  const fs = anchoTxt > SLOT - 8 ? ((SLOT - 8) / anchoTxt) * (FS - 1.5) : FS - 1.5;
  const titulos: Record<string, string> = { izq: "Cara izquierda", centro: "Centro de la luz", der: "Cara derecha" };
  const piel = orden.some((s) => s.texto_piel && !/^no requerido/i.test(s.texto_piel));
  const yT = 10, alto = yT + hMax * ss + 33 + (piel ? 4 : 3) * 11 + 12;
  return (
    <figure className="my-3">
      <svg viewBox={`0 0 ${W} ${alto}`} className="w-full" fontFamily="serif">
        {orden.map((s, i) => (
          <SeccionVisor key={s.id_corte} s={s} cx={SLOT * (i + 0.5)} yT={yT + (hMax - s.h) * ss} ss={ss} fs={fs} estribo={estribo(s.posicion)} titulo={titulos[s.posicion]} />
        ))}
      </svg>
      <Pie n={n}>Secciones en las caras y en el centro de la luz.</Pie>
    </figure>
  );
}

/** Franja de un diagrama del tramo, como la del visor (marcoDiagrama), con el marco de su elevación: la viga es una sola
 *  línea base y las columnas o placas de apoyo se ven en corte, de su cara hacia afuera. */
function useDiagrama(p: PayloadDiseno, k: number) {
  const { a, b, vista, x0, x1, X } = useMarcoTramo(p, k);
  const c = p.curvas_analiticas[k];
  const apoyos = ([[a, a.x_fin, x0, vista.cortaIzq], [b, b.x_inicio, x1, vista.cortaDer]] as const)
    .filter(([ap]) => esApoyoVertical(ap)).map(([, cara, fuera, corta]) => ({ cara, fuera, corta }));
  return { c, xi: c.x_global[0], xf: c.x_global[c.x_global.length - 1], X, apoyos };
}

/** Apoyos de un diagrama, `sobre` y `bajo` px desde la línea base. */
function ApoyosDiagrama({ X, apoyos, yBase, sobre, bajo }: { X: (v: number) => number; apoyos: ReturnType<typeof useDiagrama>["apoyos"]; yBase: number; sobre: number; bajo: number }) {
  const y0 = yBase - sobre, y1 = yBase + bajo;
  return (
    <g>
      {apoyos.map(({ cara, fuera, corta }, i) => {
        const izq = fuera < cara, xa = X(Math.min(cara, fuera)), xb = X(Math.max(cara, fuera));
        return (
          <g key={i}>
            <rect x={xa} y={y0} width={xb - xa} height={y1 - y0} fill={GRIS_APOYO} stroke="none" />
            <line x1={X(cara)} y1={y0} x2={X(cara)} y2={y1} stroke={LINEA_CONCRETO} strokeWidth={1} />
            {corta ? <RoturaV x={X(fuera)} y1={y0} y2={y1} />
              : <line x1={X(fuera)} y1={y0} x2={X(fuera)} y2={y1} stroke={LINEA_CONCRETO} strokeWidth={1} />}
            {[y0, y1].map((y) => <Rotura key={y} x1={xa + (corta && izq ? 5 : 0)} x2={xb - (corta && !izq ? 5 : 0)} y={y} />)}
          </g>
        );
      })}
    </g>
  );
}

/** Lo que un valor del diagrama no debe tocar de los apoyos: sus caras y la punta de sus roturas. */
const trazosApoyos = (X: (v: number) => number, apoyos: ReturnType<typeof useDiagrama>["apoyos"], y0: number, y1: number): Trazo[] =>
  apoyos.flatMap(({ cara }): Trazo[] => [[[X(cara), y0], [X(cara), y1]], ...[y0, y1].map((y): Trazo => [[X(cara) - 10, y], [X(cara) + 10, y]])]);

/** Lugares de un valor junto a un extremo de su curva (px, py): `desde` 1 en el extremo izquierdo y −1 en el derecho. */
const lugaresExtremoMem = (px: number, py: number, desde: 1 | -1, arribaPrimero: boolean): LugarTexto[] => {
  const ys = arribaPrimero ? [py - 4, py + 11, py - 13, py + 20] : [py + 11, py - 4, py + 20, py - 13];
  return [6, 18, 34].flatMap((dx) => ys.map((y) => ({ x: px + desde * dx, y, anchor: desde > 0 ? "start" as const : "end" as const })));
};
/** Lugares de un valor de un tramo (xa a xb, px): encima o debajo de su punto y algo corrido a los lados, sin salir. */
const lugaresMedioMem = (px: number, py: number, arribaPrimero: boolean, xa: number, xb: number, w: number): LugarTexto[] => {
  const ys = arribaPrimero ? [py - 4, py + 11, py - 13, py + 20] : [py + 11, py - 4, py + 20, py - 13];
  const m = w / 2 + 3, dentro = (x: number) => Math.min(Math.max(x, xa + m), Math.max(xa + m, xb - m));
  return [0, -28, 28, -56, 56].flatMap((dx) => ys.map((y) => ({ x: dentro(px + dx), y, anchor: "middle" as const })));
};
interface ValorMem { t: string; color: string; lugares: LugarTexto[] }
/** Valores de un diagrama sin tapar curvas ni otros textos (el mismo criterio del visor), con halo del fondo. */
function ValoresDiagrama({ valores, trazos, ocupadas = [] }: { valores: ValorMem[]; trazos: Trazo[]; ocupadas?: CajaTexto[] }) {
  const cajas = [...ocupadas];
  return (
    <g>
      {valores.map((v, i) => {
        const l = ubicarRotulo(v.lugares, anchoTexto(v.t.replace("_", ""), FS - 1), FS - 1, trazos, cajas);
        return <TextoSub key={i} t={v.t} x={l.x} y={l.y} fontSize={FS - 1} textAnchor={l.anchor} fill={v.color} {...HALO} />;
      })}
    </g>
  );
}

/** Curva con sus saltos verticales, a mitad de las dos estaciones que los encierran (ϕVn y ϕTn cambian de golpe con la
 *  separación de los estribos), como en el visor. */
function conEscalones(xs: number[], cap: number[], dem: number[]): { xs: number[]; cap: number[]; dem: number[] } {
  const r = { xs: [xs[0]], cap: [cap[0]], dem: [dem[0]] };
  const pon = (x: number, c: number, d: number) => { r.xs.push(x); r.cap.push(c); r.dem.push(d); };
  for (let i = 1; i < xs.length; i++) {
    if (Math.abs(cap[i] - cap[i - 1]) > 0.05) {
      const xm = (xs[i] + xs[i - 1]) / 2, dm = (dem[i] + dem[i - 1]) / 2;
      pon(xm, cap[i - 1], dm); pon(xm, cap[i], dm);
    }
    pon(xs[i], cap[i], dem[i]);
  }
  return r;
}

/** Curva de capacidad en gris pizarra, en rojo los segmentos donde no alcanza la demanda (como el visor). */
function CurvaCapacidad({ xs, cap, dem, X, Y }: { xs: number[]; cap: number[]; dem: number[]; X: (v: number) => number; Y: (v: number) => number }) {
  const tramos: { color: string; pts: string[] }[] = [];
  for (let i = 0; i < xs.length - 1; i++) {
    const color = cap[i] < dem[i] - 1e-3 || cap[i + 1] < dem[i + 1] - 1e-3 ? "var(--sb-fail)" : "var(--sb-phi)";
    if (tramos[tramos.length - 1]?.color !== color) tramos.push({ color, pts: [`${X(xs[i])},${Y(cap[i])}`] });
    tramos[tramos.length - 1].pts.push(`${X(xs[i + 1])},${Y(cap[i + 1])}`);
  }
  return <g>{tramos.map((q, i) => <polyline key={i} points={q.pts.join(" ")} fill="none" stroke={q.color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />)}</g>;
}

/** Área de un diagrama desde la base: relleno suave y su borde solo por la curva (no cierra sobre la base). */
function AreaDiagrama({ xs, vals, X, Y, yBase, fill, stroke }: { xs: number[]; vals: number[]; X: (v: number) => number; Y: (v: number) => number; yBase: number; fill: string; stroke: string }) {
  const pts = xs.map((q, i) => `${X(q)},${Y(vals[i])}`);
  return (
    <g>
      <polygon points={`${X(xs[0])},${yBase} ${pts.join(" ")} ${X(xs[xs.length - 1])},${yBase}`} fill={fill} stroke="none" />
      <polyline points={pts.join(" ")} fill="none" stroke={stroke} strokeWidth={1.2} strokeLinejoin="round" />
    </g>
  );
}

/** Diseño por flexión: el acero corrido y los bastones del tramo y, debajo y alineado, su diagrama de momentos. */
export function FiguraFlexion({ p, k, n }: { p: PayloadDiseno; k: number; n: number }) {
  return (
    <figure className="my-3">
      <Elevacion p={p} k={k} etapa="flexion" />
      <DiagramaMomento p={p} k={k} />
      <Pie n={n}>Acero por flexión y diagrama de momentos (tonf·m).</Pie>
    </figure>
  );
}

/** Diseño de estribos: los estribos del tramo resaltados y, debajo, su diagrama de cortantes. */
export function FiguraCortante({ p, k, n, rec }: { p: PayloadDiseno; k: number; n: number; rec: Recalculo }) {
  const conEstribos = !!p.estribos_render.find((e) => e.tramo_idx === k)?.x_estribos.length;
  return (
    <figure className="my-3">
      {conEstribos && <Elevacion p={p} k={k} etapa="estribos" />}
      <DiagramaCortante p={p} k={k} rec={rec} />
      <Pie n={n}>{conEstribos ? "Estribos y diagrama de cortantes (tonf)." : "Diagrama de cortantes (tonf)."}</Pie>
    </figure>
  );
}

/** Diseño por torsión: el acero de piel resaltado (si lo lleva) y, debajo, su diagrama de momento torsor. */
export function FiguraTorsion({ p, k, n, rec }: { p: PayloadDiseno; k: number; n: number; rec: Recalculo }) {
  const conPiel = (p.estribos_render.find((e) => e.tramo_idx === k)?.piel?.n ?? 0) > 0;
  return (
    <figure className="my-3">
      {conPiel && <Elevacion p={p} k={k} etapa="piel" />}
      <DiagramaTorsor p={p} k={k} rec={rec} />
      <Pie n={n}>{conPiel ? "Acero de piel y diagrama de momentos torsores (tonf·m)." : "Diagrama de momentos torsores (tonf·m)."}</Pie>
    </figure>
  );
}

/** Momento del tramo como el diagrama del visor: envolvente Mu (relleno: negativo arriba, positivo abajo) y ϕMn del
 *  acero colocado (línea pizarra; roja donde no alcanza), con los apoyos en corte y los valores que deciden. */
function DiagramaMomento({ p, k }: { p: PayloadDiseno; k: number }) {
  const W = W_FIG, alto = 70;
  const { c, xi, xf, X, apoyos } = useDiagrama(p, k);
  const xs = c.x_global, nx = xs.length - 1, kc = Math.floor(nx / 2);
  const muN = c.Mu_neg.map(Math.abs), muP = c.Mu_pos.map((v) => Math.max(0, v));
  const capN = c.phiMn_sup.map(Math.abs), capP = c.phiMn_inf.map(Math.abs);
  const maxM = Math.max(1, ...muN, ...muP, ...capN, ...capP);
  const yBase = alto + 22;
  const Yn = (v: number) => yBase - (v / maxM) * alto, Yp = (v: number) => yBase + (v / maxM) * alto;
  const traza = (vals: number[], Y: (v: number) => number): Trazo => xs.map((q, i) => [X(q), Y(vals[i])]);
  const trazos: Trazo[] = [
    [[X(xi), yBase], [X(xf), yBase]], ...trazosApoyos(X, apoyos, yBase - alto - 8, yBase + alto + 8),
    traza(muN, Yn), traza(capN, Yn), traza(muP, Yp), traza(capP, Yp),
  ];
  const xa = X(xi), xb = X(xf), f2 = (v: number) => v.toFixed(2);
  const valores: ValorMem[] = [];
  ([[0, 1], [nx, -1]] as const).forEach(([i, desde]) => {
    if (muN[i] >= 0.005) valores.push({ t: f2(muN[i]), color: "var(--sb-mneg-stroke)", lugares: lugaresExtremoMem(X(xs[i]), Yn(muN[i]), desde, false) });
  });
  // ϕMn primero, por fuera de su línea; Mu⁺ después, dentro de su área: cada valor junto a su curva
  ([[capN, muN, Yn, true], [capP, muP, Yp, false]] as const).forEach(([cap, dem, Y, arriba]) => {
    const t = f2(cap[kc]);
    valores.push({ t, color: cap[kc] < dem[kc] - 1e-3 ? "var(--sb-fail)" : "var(--sb-phi)", lugares: lugaresMedioMem(X(xs[kc]), Y(cap[kc]), arriba, xa, xb, anchoTexto(t, FS - 1)) });
  });
  const kP = muP.reduce((m, v, i) => (v > muP[m] ? i : m), 0);
  if (muP[kP] > 0.005) valores.push({ t: f2(muP[kP]), color: "var(--sb-mpos-stroke)", lugares: lugaresMedioMem(X(xs[kP]), Yp(muP[kP]), true, xa, xb, anchoTexto(f2(muP[kP]), FS - 1)) });
  return (
      <svg viewBox={`0 0 ${W} ${2 * alto + 66}`} className="block w-full" fontFamily="serif">
        <ApoyosDiagrama X={X} apoyos={apoyos} yBase={yBase} sobre={alto + 8} bajo={alto + 8} />
        <AreaDiagrama xs={xs} vals={muN} X={X} Y={Yn} yBase={yBase} fill="var(--sb-mneg-fill)" stroke="var(--sb-mneg-stroke)" />
        <AreaDiagrama xs={xs} vals={muP} X={X} Y={Yp} yBase={yBase} fill="var(--sb-mpos-fill)" stroke="var(--sb-mpos-stroke)" />
        <line x1={xa} y1={yBase} x2={xb} y2={yBase} stroke={LINEA_CONCRETO} strokeWidth={1} />
        <CurvaCapacidad xs={xs} cap={capN} dem={muN} X={X} Y={Yn} />
        <CurvaCapacidad xs={xs} cap={capP} dem={muP} X={X} Y={Yp} />
        <ValoresDiagrama valores={valores} trazos={trazos} />
        <Leyenda y={2 * alto + 58} x={W / 2} items={[["area", "var(--sb-mneg-fill)", "var(--sb-mneg-stroke)", "M_u −"], ["area", "var(--sb-mpos-fill)", "var(--sb-mpos-stroke)", "M_u +"], ["linea", "none", "var(--sb-phi)", "ϕM_n"]]} />
      </svg>
  );
}

/** Cortante del tramo como el diagrama del visor: envolvente Vu (positivo arriba, negativo abajo), ϕVn de los estribos
 *  colocados y, a trazos, el cortante sísmico de diseño de cada sentido. */
function DiagramaCortante({ p, k, rec }: { p: PayloadDiseno; k: number; rec: Recalculo }) {
  const W = W_FIG, alto = 62;
  const { c, xi, xf, X, apoyos } = useDiagrama(p, k);
  const xs = c.x_global, nx = xs.length - 1, kc = Math.floor(nx / 2);
  const vPos = c.Vu_max.map((v) => Math.max(0, v)), vNeg = c.Vu_min.map((v) => Math.abs(Math.min(0, v)));
  const { der, izq } = cortanteSismicoTramo(p, rec, rec.curvas[k]);
  const maxV = Math.max(1, ...vPos, ...vNeg, ...c.phiVn, ...[...der, ...izq].flatMap((s) => [s[1], s[3]]));
  const yBase = alto + 22, xa = X(xi), xb = X(xf);
  const Yp = (v: number) => yBase - (v / maxV) * alto, Yn = (v: number) => yBase + (v / maxV) * alto;
  const cp = conEscalones(xs, c.phiVn, vPos), cn = conEscalones(xs, c.phiVn, vNeg);
  const puntos = (ax: number[], vals: number[], Y: (v: number) => number): Trazo => ax.map((q, i) => [X(q), Y(vals[i])]);
  // Segmentos seguidos en una sola polilínea: el trazo discontinuo no se reinicia en cada uno
  const cadenas = (segs: Segmento[], Y: (v: number) => number): Trazo[] => {
    const res: [number, number][][] = [];
    segs.forEach(([sx0, v0, sx1, v1]) => {
      const u = res[res.length - 1]?.at(-1), q0: [number, number] = [X(sx0), Y(v0)], q1: [number, number] = [X(sx1), Y(v1)];
      if (u && Math.hypot(u[0] - q0[0], u[1] - q0[1]) < 0.5) res[res.length - 1].push(q1); else res.push([q0, q1]);
    });
    return res;
  };
  const sismoDer = cadenas(der, Yp), sismoIzq = cadenas(izq, Yn);
  const trazos: Trazo[] = [
    [[xa, yBase], [xb, yBase]], ...trazosApoyos(X, apoyos, yBase - alto - 8, yBase + alto + 8),
    puntos(xs, vPos, Yp), puntos(xs, vNeg, Yn), puntos(cp.xs, cp.cap, Yp), puntos(cn.xs, cn.cap, Yn), ...sismoDer, ...sismoIzq,
  ];
  const f2 = (v: number) => v.toFixed(2), valores: ValorMem[] = [];
  const extremo = (v: number, i: number, desde: 1 | -1, Y: (v: number) => number, arriba: boolean, color: string) => {
    if (v > 0.005) valores.push({ t: f2(v), color, lugares: lugaresExtremoMem(X(xs[i]), Y(v), desde, arriba) });
  };
  ([[0, 1], [nx, -1]] as const).forEach(([i, desde]) => {
    extremo(vPos[i], i, desde, Yp, true, "var(--sb-mpos-stroke)");
    extremo(vNeg[i], i, desde, Yn, false, "var(--sb-mneg-stroke)");
  });
  const tVn = f2(c.phiVn[kc]);
  valores.push({ t: tVn, color: "var(--sb-phi)", lugares: lugaresMedioMem((xa + xb) / 2, Yp(c.phiVn[kc]), true, xa, xb, anchoTexto(tVn, FS - 1)) });
  ([[0, 1], [nx, -1]] as const).forEach(([i, desde]) => {
    if (Math.abs(c.phiVn[i] - c.phiVn[kc]) > 0.05) extremo(c.phiVn[i], i, desde, Yp, true, "var(--sb-phi)");
  });
  const nombreVe = cortanteComoMuros(p) ? "mín(V_e, V_2.5S)" : "V_e";
  const sismo: [string, string, Trazo[]][] = tramoPorGravedad(p, k) ? []
    : [[`${nombreVe} →`, "var(--sb-vcap1)", sismoDer], [`${nombreVe} ←`, "var(--sb-vcap2)", sismoIzq]];
  return (
    <svg viewBox={`0 0 ${W} ${2 * alto + 66}`} className="block w-full" fontFamily="serif">
      <ApoyosDiagrama X={X} apoyos={apoyos} yBase={yBase} sobre={alto + 8} bajo={alto + 8} />
      <AreaDiagrama xs={xs} vals={vPos} X={X} Y={Yp} yBase={yBase} fill="var(--sb-mpos-fill)" stroke="var(--sb-mpos-stroke)" />
      <AreaDiagrama xs={xs} vals={vNeg} X={X} Y={Yn} yBase={yBase} fill="var(--sb-mneg-fill)" stroke="var(--sb-mneg-stroke)" />
      <line x1={xa} y1={yBase} x2={xb} y2={yBase} stroke={LINEA_CONCRETO} strokeWidth={1} />
      <CurvaCapacidad {...cp} X={X} Y={Yp} />
      <CurvaCapacidad {...cn} X={X} Y={Yn} />
      {sismo.flatMap(([t, color, cads]) => cads.map((q, i) => (
        <polyline key={`${t}${i}`} points={q.map((r) => r.join(",")).join(" ")} fill="none" stroke={color} strokeWidth={1.15} strokeDasharray="3 2" />
      )))}
      <ValoresDiagrama valores={valores} trazos={trazos} />
      <Leyenda y={2 * alto + 58} x={W / 2} dash={Object.fromEntries(sismo.map(([t]) => [t, "3 2"]))} items={[
        ["area", "var(--sb-mpos-fill)", "var(--sb-mpos-stroke)", "V_u +"], ["area", "var(--sb-mneg-fill)", "var(--sb-mneg-stroke)", "V_u −"],
        ["linea", "none", "var(--sb-phi)", "ϕV_n"], ...sismo.map(([t, color]): ItemLeyenda => ["linea", "none", color, t]),
      ]} />
    </svg>
  );
}

/** Momento torsor del tramo como el diagrama del visor: |Tu|, ϕTn de los estribos cerrados, ϕTcr y el umbral. */
function DiagramaTorsor({ p, k, rec }: { p: PayloadDiseno; k: number; rec: Recalculo }) {
  const { xi, xf, X, apoyos } = useDiagrama(p, k);
  const d = torsionTramo(p, rec, rec.curvas[k]);
  if (!d) return null;
  const W = W_FIG, alto = 62, yBase = alto + 22, xa = X(xi), xb = X(xf), kc = Math.floor((d.xs.length - 1) / 2);
  // La escala la fijan Tu y ϕTcr: ϕTn suele ser mucho mayor y se corta arriba con su valor escrito, como en el visor
  const ref = Math.max(0.01, ...d.tcr, ...d.tu) * 1.15, tope = ref * 1.05;
  const Y = (v: number) => yBase - (v / ref) * alto;
  const cap = conEscalones(d.xs, d.tn.map((v) => Math.min(v, tope)), d.tu);
  const iMax = d.tu.reduce((m, v, i) => (v > d.tu[m] ? i : m), 0);
  const niveles = [[d.tcr, "#d97706", "5 3", "ϕT_cr"], [d.umbral, GRIS_LINEA, "2 2", "ϕT_umbral"]] as const;
  const traza = (vs: number[]): Trazo => d.xs.map((q, i) => [X(q), Y(vs[i])]), n = d.xs.length - 1;
  const trazos: Trazo[] = [
    [[xa, yBase], [xb, yBase]], ...trazosApoyos(X, apoyos, yBase - alto - 8, yBase + 14), ...niveles.map(([vs]) => traza(vs)),
    d.xs.map((q, i) => [X(q), Y(d.tu[i])]), cap.xs.map((q, i) => [X(q), Y(cap.cap[i])]),
  ];
  const tTu = d.tu[iMax].toFixed(2), tTn = `ϕT_n ${d.tn[kc].toFixed(2)}`;
  const valores: ValorMem[] = [
    // En una cartela, el valor de cada extremo
    ...niveles.flatMap(([vs, color, , nombre]) => [
      { t: `${nombre} ${vs[0].toFixed(2)}`, color, lugares: lugaresExtremoMem(xa, Y(vs[0]), 1, true) },
      ...(Math.abs(vs[n] - vs[0]) > 0.005 ? [{ t: `${nombre} ${vs[n].toFixed(2)}`, color, lugares: lugaresExtremoMem(xb, Y(vs[n]), -1, true) }] : []),
    ]),
    ...(d.tu[iMax] > 0.005 ? [{ t: tTu, color: "var(--sb-mneg-stroke)", lugares: lugaresMedioMem(X(d.xs[iMax]), Y(d.tu[iMax]), true, xa, xb, anchoTexto(tTu, FS - 1)) }] : []),
    { t: tTn, color: d.tn[kc] < d.tu[kc] ? "var(--sb-fail)" : "var(--sb-phi)", lugares: lugaresMedioMem((xa + xb) / 2, Y(Math.min(d.tn[kc], tope)), false, xa, xb, anchoTexto(tTn, FS - 1)) },
  ];
  return (
    <svg viewBox={`0 0 ${W} ${alto + 66}`} className="block w-full" fontFamily="serif">
      <ApoyosDiagrama X={X} apoyos={apoyos} yBase={yBase} sobre={alto + 8} bajo={14} />
      <AreaDiagrama xs={d.xs} vals={d.tu} X={X} Y={Y} yBase={yBase} fill="var(--sb-mneg-fill)" stroke="var(--sb-mneg-stroke)" />
      <line x1={xa} y1={yBase} x2={xb} y2={yBase} stroke={LINEA_CONCRETO} strokeWidth={1} />
      {niveles.map(([vs, color, dash, nombre]) => <polyline key={nombre} points={traza(vs).map((q) => q.join(",")).join(" ")} fill="none" stroke={color} strokeWidth={0.8} strokeDasharray={dash} />)}
      <CurvaCapacidad {...cap} X={X} Y={Y} />
      <ValoresDiagrama valores={valores} trazos={trazos} />
      <Leyenda y={alto + 58} x={W / 2} dash={{ "ϕT_cr": "5 3", "ϕT_umbral": "2 2" }} items={[
        ["area", "var(--sb-mneg-fill)", "var(--sb-mneg-stroke)", "|T_u|"], ["linea", "none", "var(--sb-phi)", "ϕT_n"],
        ...niveles.map(([, color, , nombre]): ItemLeyenda => ["linea", "none", color, nombre]),
      ]} />
    </svg>
  );
}

/** Despiece del acero del tramo (sus barras, las mismas de la elevación), como el del visor (dibujarDespiece): una línea
 *  por barra del color de su tipo con cantidad, diámetro y longitud total; debajo, en gris, el largo recto, y a la altura
 *  de la barra el de cada gancho; «…» en la línea de la barra que pasa el apoyo y sigue en el tramo vecino. Tamaños con
 *  las escalas del visor: rótulo del tamaño del acero de la elevación y largos un punto menor. */
export function FiguraDespiece({ p, k, n }: { p: PayloadDiseno; k: number; n: number }) {
  const { x0, x1, barras } = vistaTramo(p, k);
  const W = 600, mx = 40;
  const esc = (W - 2 * mx) / Math.max(1e-6, x1 - x0);
  const X = (v: number) => mx + (Math.min(x1, Math.max(x0, v)) - x0) * esc;
  const PASO = 24, fsR = FS - 1, fsL = FS - 2, PUNTOS = 12;   // fila del visor (22 a su letra de 9), ancho del «…»
  const sigue = barras.some((q) => q.x_inicio < x0 - 1e-6 || q.x_fin > x1 + 1e-6);
  const rotulo = (q: BarraDespiece) => `${q.cantidad}Ø${q.diametro}  L = ${formatoCota(q.longitud_total)}`;
  // Rótulo al centro de lo que se ve. Si es más ancho que la barra y un extremo está tomado (el «…» de la barra que
  // sigue, o el gancho que sube en el acero inferior, como en el visor), arranca junto a ese extremo hacia el otro
  const lugarRotulo = (q: BarraDespiece): { a: number; z: number; anchor: "start" | "middle" | "end" } => {
    const xa = X(q.x_inicio), xb = X(q.x_fin), w = anchoTexto(rotulo(q), fsR), c = (xa + xb) / 2;
    const ini = q.x_inicio >= x0 - 1e-6, fin = q.x_fin <= x1 + 1e-6;
    const tomadoIzq = !ini || (q.cara === "inf" && q.gancho_inicio > 0), tomadoDer = !fin || (q.cara === "inf" && q.gancho_fin > 0);
    if (w + 8 > xb - xa && tomadoIzq !== tomadoDer) return tomadoIzq ? { a: xa + 4, z: xa + 4 + w, anchor: "start" } : { a: xb - 4 - w, z: xb - 4, anchor: "end" };
    return { a: c - w / 2, z: c + w / 2, anchor: "middle" };
  };
  let y = 6;
  const grupos = (["sup", "inf"] as const).map((cara) => {
    const yH = y + 10;
    const lista = barras.filter((q) => q.cara === cara)
      .sort((q, r) => Number(!q.tipo.startsWith("CORRIDA")) - Number(!r.tipo.startsWith("CORRIDA")) || q.x_inicio - r.x_inicio);
    // Fila de cada barra: la primera donde caben su trazo (0.4 m tras la anterior) y sus textos (rótulo, ganchos y «…»)
    const filas: { barra: number; texto: number }[] = [];
    const filaDe = lista.map((q) => {
      const xa = X(q.x_inicio), xb = X(q.x_fin), r = lugarRotulo(q);
      const ini = q.x_inicio >= x0 - 1e-6, fin = q.x_fin <= x1 + 1e-6;
      const izq = !ini ? xa - PUNTOS : q.gancho_inicio > 0 ? xa - 4 - anchoTexto(formatoCota(q.gancho_inicio), fsL) : xa;
      const der = !fin ? xb + PUNTOS : q.gancho_fin > 0 ? xb + 4 + anchoTexto(formatoCota(q.gancho_fin), fsL) : xb;
      const desde = Math.min(izq, r.a), hasta = Math.max(der, r.z);
      let f = filas.findIndex((fl) => fl.barra + 0.4 * esc < xa && fl.texto + 6 < desde);
      if (f < 0) { filas.push({ barra: xb, texto: hasta }); f = filas.length - 1; } else filas[f] = { barra: xb, texto: hasta };
      return f;
    });
    const y0 = yH + 14;
    y = y0 + filas.length * PASO + 6;
    return { cara, lista, filaDe, y0, yH };
  });
  return (
    <figure className="my-3">
      <svg viewBox={`0 0 ${W} ${y}`} className="w-full" fontFamily="serif">
        {grupos.map(({ cara, lista, filaDe, y0, yH }) => (
          <g key={cara}>
            <text x={mx - 30} y={yH} fontSize={fsR} fill={GRIS_LINEA}>{cara === "sup" ? "Acero superior" : "Acero inferior"}</text>
            {lista.map((q, i) => {
              const yy = y0 + filaDe[i] * PASO + 6, s = cara === "sup" ? 1 : -1;
              const ini = q.x_inicio >= x0 - 1e-6, fin = q.x_fin <= x1 + 1e-6;
              const xa = X(q.x_inicio), xb = X(q.x_fin), color = colorBarra(q), r = lugarRotulo(q);
              const gi = q.gancho_inicio > 0 && ini, gf = q.gancho_fin > 0 && fin;
              let d = `M${xa},${yy} L${xb},${yy}`;
              if (gi) d = `M${xa},${yy + s * 6} L${xa},${yy} L${xb},${yy}`;
              if (gf) d += ` L${xb},${yy + s * 6}`;
              return (
                <g key={q.id_barra}>
                  <path d={d} fill="none" stroke={color} strokeWidth={1.3} strokeLinejoin="round" />
                  {!ini && <text x={xa - 2} y={yy + 1.5} fontSize={fsR} textAnchor="end" fill={GRIS_LINEA}>…</text>}
                  {!fin && <text x={xb + 2} y={yy + 1.5} fontSize={fsR} fill={GRIS_LINEA}>…</text>}
                  <text x={r.anchor === "start" ? r.a : r.anchor === "end" ? r.z : (r.a + r.z) / 2} y={yy - 3} fontSize={fsR}
                        textAnchor={r.anchor} fill={color} {...HALO}>{rotulo(q)}</text>
                  {/* Largo recto de la barra (de extremo a extremo, como el visor), bajo lo que se ve de ella */}
                  <text x={(xa + xb) / 2} y={yy + 10} fontSize={fsL} textAnchor="middle" fill={GRIS_LINEA} {...HALO}>{formatoCota(q.x_fin - q.x_inicio)}</text>
                  {gi && <text x={xa - 4} y={yy + 3} fontSize={fsL} textAnchor="end" fill={GRIS_LINEA}>{formatoCota(q.gancho_inicio)}</text>}
                  {gf && <text x={xb + 4} y={yy + 3} fontSize={fsL} fill={GRIS_LINEA}>{formatoCota(q.gancho_fin)}</text>}
                </g>
              );
            })}
          </g>
        ))}
      </svg>
      <Pie n={n}>{sigue ? `Despiece del acero del tramo ${k + 1}; «…»: la barra sigue en el tramo vecino.` : `Despiece del acero del tramo ${k + 1}.`}</Pie>
    </figure>
  );
}

/** Leyenda centrada bajo un diagrama (no a su lado: así el diagrama usa todo el ancho), como la del visor. */
type ItemLeyenda = [tipo: "area" | "linea", relleno: string, trazo: string, texto: string];
function Leyenda({ x, y, items, dash = {} }: { x: number; y: number; items: ItemLeyenda[]; dash?: Record<string, string> }) {
  // «M_u −»: variable en cursiva y subíndice, como en el visor; el ancho sin el «_»
  const ancho = (t: string) => anchoTexto(t.replace(/_/g, ""), FS - 1) + 34;
  const total = items.reduce((a, [, , , t]) => a + ancho(t), 0) - 14;
  let cx = x - total / 2;
  return (
    <g>
      {items.map(([tipo, relleno, trazo, t]) => {
        const x0 = cx; cx += ancho(t);
        return (
          <g key={t}>
            {tipo === "area" ? <rect x={x0} y={y - 7.5} width={14} height={8} fill={relleno} stroke={trazo} strokeWidth={0.9} />
              : <line x1={x0} y1={y - 3.5} x2={x0 + 14} y2={y - 3.5} stroke={trazo} strokeWidth={1.5} strokeDasharray={dash[t]} />}
            <TextoSub t={t} x={x0 + 19} y={y} fontSize={FS - 1} fill={COTA} />
          </g>
        );
      })}
    </g>
  );
}

/** Nota con su guía fina desde el elemento que señala (punto) hasta el texto. */
function Guia({ x1, y1, x2, y2, t, anchor = "start" }: { x1: number; y1: number; x2: number; y2: number; t: string; anchor?: "start" | "end" | "middle" }) {
  return (
    <g>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={GRIS_LINEA} strokeWidth={0.45} />
      <circle cx={x1} cy={y1} r={1.3} fill="var(--sb-text)" />
      <text x={x2 + (anchor === "start" ? 3 : anchor === "end" ? -3 : 0)} y={y2 + (anchor === "middle" ? -3 : 3)} fontSize={FS - 1} textAnchor={anchor} fill={COTA}>{t}</text>
    </g>
  );
}

/** Apoyo en elevación: columna con roturas arriba y abajo; la viga pasa de largo entre `yT` e `yB`. */
function ApoyoEsquema({ x0, x1, yT, yB, stub }: { x0: number; x1: number; yT: number; yB: number; stub: number }) {
  return (
    <g>
      <rect x={x0} y={yT - stub} width={x1 - x0} height={yB - yT + 2 * stub} fill={GRIS_APOYO} stroke="none" />
      <rect x={x0} y={yT} width={x1 - x0} height={yB - yT} fill={GRIS_VIGA} stroke="none" />
      {[x0, x1].map((x) => (
        <g key={x} stroke={LINEA_CONCRETO} strokeWidth={1}>
          <line x1={x} y1={yT - stub} x2={x} y2={yT} /><line x1={x} y1={yB} x2={x} y2={yB + stub} />
        </g>
      ))}
      <Rotura x1={x0} x2={x1} y={yT - stub} />
      <Rotura x1={x0} x2={x1} y={yB + stub} />
    </g>
  );
}

/** Sección transformada fisurada (E.060 9.6.2.3), con el dibujo de sección del visor: concreto comprimido achurado sobre
 *  el eje neutro, el de tracción sin relleno (no se considera), estribo con su gancho y el acero transformado. */
export function FiguraSeccionFisurada({ n }: { n: number }) {
  // Barras apoyadas en el estribo, como en la sección del visor: su centro a REC + radio (+ medio trazo) de la cara
  const REC = 10, RS = 4.2, RI = 5;
  const X0 = 164, X1 = 284, XN = X1 + 30, Y0 = 16, Y1 = 246, YN = 88, YS = Y0 + REC + RS + 0.8, YI = Y1 - REC - RI - 0.8;
  const cota = (x: number, y0: number, y1: number, t: string) => (
    <g stroke={COTA} strokeWidth={0.5}>
      <line x1={x} y1={y0} x2={x} y2={y1} />
      {[y0, y1].map((y) => <g key={y}><line x1={x - 4} y1={y} x2={x + 4} y2={y} /><line x1={x - 3} y1={y + 3} x2={x + 3} y2={y - 3} strokeWidth={0.9} /></g>)}
      <text x={x - 7} y={(y0 + y1) / 2 + 3} fontSize={FS} fontStyle="italic" textAnchor="end" fill={COTA} {...HALO}>{t}</text>
    </g>
  );
  const xsBarras = (r: number) => [X0 + REC + r + 0.8, (X0 + X1) / 2, X1 - REC - r - 0.8];
  return (
    <figure className="my-3">
      <Fig w={560} h={276}>
        <Achurado id="mem-ach-fisurada" />
        {/* Tracción: el contorno sin relleno; compresión: concreto con su achurado */}
        <rect x={X0} y={Y0} width={X1 - X0} height={Y1 - Y0} fill="var(--sb-bg)" stroke="none" />
        <rect x={X0} y={Y0} width={X1 - X0} height={YN - Y0} fill={COLOR_SECCION.concreto} stroke="none" />
        <rect x={X0} y={Y0} width={X1 - X0} height={YN - Y0} fill="url(#mem-ach-fisurada)" />
        <rect x={X0} y={Y0} width={X1 - X0} height={Y1 - Y0} fill="none" stroke={LINEA_CONCRETO} strokeWidth={1.1} />
        {/* Estribo de esquinas redondeadas y gancho a 135°, como la sección del visor */}
        <rect x={X0 + REC} y={Y0 + REC} width={X1 - X0 - 2 * REC} height={Y1 - Y0 - 2 * REC} rx={7} fill="none" stroke="var(--sb-text)" strokeWidth={0.75} />
        {[-1, 1].map((q) => <line key={q} x1={X0 + REC + 2 + q} y1={Y0 + REC + 2 - q} x2={X0 + REC + 9 + q} y2={Y0 + REC + 9 - q} stroke="var(--sb-text)" strokeWidth={0.75} strokeLinecap="round" />)}
        <line x1={X0 - 10} y1={YN} x2={XN} y2={YN} stroke="var(--sb-text)" strokeWidth={0.7} strokeDasharray={TRAZO_EJE} />
        {xsBarras(RS).map((x) => <circle key={`s${x}`} cx={x} cy={YS} r={RS} fill="var(--sb-corrida)" stroke="var(--sb-corrida)" strokeWidth={0.6} />)}
        {xsBarras(RI).map((x) => <circle key={`i${x}`} cx={x} cy={YI} r={RI} fill="var(--sb-corrida)" stroke="var(--sb-corrida)" strokeWidth={0.6} />)}
        {cota(X0 - 80, Y0, Y1, "h")}
        {cota(X0 - 50, Y0, YI, "d")}
        {cota(X0 - 20, Y0, YN, "c")}
        <Guia x1={X1 - REC - RS - 0.8} y1={YS} x2={XN} y2={YS} t="(2n − 1)·A′s, a la profundidad d′" />
        <Guia x1={X1 - 40} y1={62} x2={XN} y2={62} t="Concreto comprimido" />
        <text x={XN + 3} y={YN + 3} fontSize={FS - 1} fill={COTA}>Eje neutro</text>
        <Guia x1={X1 - 40} y1={156} x2={XN} y2={156} t="Concreto en tracción: no se considera" />
        <Guia x1={X1 - REC - RI - 0.8} y1={YI} x2={XN} y2={YI} t="n·As" />
        <CotaH x1={X0} x2={X1} y={264} t="" />
        <text x={(X0 + X1) / 2} y={260} fontSize={FS} fontStyle="italic" textAnchor="middle" fill={COTA}>b</text>
      </Fig>
      <Pie n={n}>Sección transformada fisurada.</Pie>
    </figure>
  );
}

/**
 * Tramo continuo bajo carga de servicio (E.060 9.6.2.4): viga entre dos columnas con su deformada y Δ, y debajo,
 * alineado, el diagrama de momentos con las tres secciones donde se evalúa Ie.
 */
export function FiguraTramoContinuo({ n }: { n: number }) {
  const W = 560, XA = 120, XB = 440, XC = (XA + XB) / 2, L = XB - XA, ANCHO = 30, VOLADO = 44;
  const yW = 38, yT = 58, yB = 84, STUB = 32, DELTA = 13;      // carga, viga, muñón de columna y flecha al centro
  const y0 = 186, MA = 40, MS = 20, yIe = 237, yFormula = 262; // diagrama: Ma = Mb = wL²/12 y Ms = wL²/24
  const us = Array.from({ length: 65 }, (_, i) => i / 64);
  const yM = (u: number) => y0 - MA + (MA + MS) * 4 * u * (1 - u);
  const curva = (y: (u: number) => number) => us.map((u, i) => `${i ? "L" : "M"}${(XA + L * u).toFixed(1)},${y(u).toFixed(1)}`).join(" ");
  const flechas = Array.from({ length: 15 }, (_, i) => XA + (L * (i + 1)) / 16);
  return (
    <figure className="my-3">
      <Fig w={W} h={yFormula + 10}>
        {/* Secciones donde se evalúa Ie: caras de los apoyos y centro de la luz */}
        {[XA, XC, XB].map((x) => <line key={x} x1={x} y1={yT - 4} x2={x} y2={yIe - 12} stroke={GRIS_LINEA} strokeWidth={0.45} strokeDasharray={TRAZO_EJE} />)}
        {/* Carga de servicio */}
        <line x1={XA} y1={yW} x2={XB} y2={yW} stroke={NEGRO} strokeWidth={0.7} />
        {flechas.map((x) => (
          <g key={x}>
            <line x1={x} y1={yW} x2={x} y2={yT - 5} stroke={NEGRO} strokeWidth={0.5} />
            <path d={`M${x - 2},${yT - 7.5} L${x},${yT - 2} L${x + 2},${yT - 7.5} Z`} fill={NEGRO} />
          </g>
        ))}
        <text x={XC} y={yW - 4} fontSize={FS} fontStyle="italic" textAnchor="middle" fill={COTA} {...HALO}>w</text>
        {/* Apoyos y viga, que continúa a los tramos vecinos */}
        <ApoyoEsquema x0={XA - ANCHO} x1={XA} yT={yT} yB={yB} stub={STUB} />
        <ApoyoEsquema x0={XB} x1={XB + ANCHO} yT={yT} yB={yB} stub={STUB} />
        <rect x={XA - ANCHO - VOLADO} y={yT} width={VOLADO} height={yB - yT} fill={GRIS_VIGA} stroke="none" />
        <rect x={XB + ANCHO} y={yT} width={VOLADO} height={yB - yT} fill={GRIS_VIGA} stroke="none" />
        <rect x={XA} y={yT} width={L} height={yB - yT} fill={GRIS_VIGA} stroke="none" />
        {[yT, yB].map((y) => <line key={y} x1={XA - ANCHO - VOLADO} y1={y} x2={XB + ANCHO + VOLADO} y2={y} stroke={LINEA_CONCRETO} strokeWidth={1.1} />)}
        <RoturaV x={XA - ANCHO - VOLADO} y1={yT} y2={yB} />
        <RoturaV x={XB + ANCHO + VOLADO} y1={yT} y2={yB} />
        {/* Deformada del fondo de la viga y flecha al centro */}
        <path d={curva((u) => yB + DELTA * 16 * u * u * (1 - u) * (1 - u))} fill="none" stroke="var(--sb-mpos-stroke)" strokeWidth={0.9} strokeDasharray="5 2.5" />
        <g stroke={COTA} strokeWidth={0.6}>
          <line x1={XC} y1={yB} x2={XC} y2={yB + DELTA} />
          {[yB, yB + DELTA].map((y) => <line key={y} x1={XC - 3} y1={y + 2} x2={XC + 3} y2={y - 2} strokeWidth={0.9} />)}
        </g>
        <text x={XC + 7} y={yB + DELTA - 2} fontSize={FS} fill={COTA}>Δ</text>
        <CotaH x1={XA} x2={XB} y={14} t="" />
        <text x={XC} y={10} fontSize={FS} fontStyle="italic" textAnchor="middle" fill={COTA}>L</text>
        {[XA, XB].map((x) => <line key={x} x1={x} y1={14} x2={x} y2={yT - STUB - 6} stroke={COTA} strokeWidth={0.4} />)}
        {/* Momentos de servicio, del lado de la tracción y con los colores del visor: negativo arriba, positivo abajo */}
        <clipPath id="mem-tc-neg"><rect x={0} y={0} width={W} height={y0} /></clipPath>
        <clipPath id="mem-tc-pos"><rect x={0} y={y0} width={W} height={yFormula} /></clipPath>
        {([["neg", GRIS_DIAGRAMA, "var(--sb-mneg-stroke)"], ["pos", "var(--sb-mpos-fill)", "var(--sb-mpos-stroke)"]] as const).map(([lado, fill, trazo]) => (
          <g key={lado} clipPath={`url(#mem-tc-${lado})`}>
            <path d={`${curva(yM)} L${XB},${y0} L${XA},${y0} Z`} fill={fill} stroke="none" />
            {flechas.map((x) => <line key={x} x1={x} y1={y0} x2={x} y2={yM((x - XA) / L)} stroke={trazo} strokeOpacity={0.45} strokeWidth={0.4} />)}
            <path d={`M${XA},${y0} ${curva(yM).replace("M", "L")} L${XB},${y0}`} fill="none" stroke={trazo} strokeWidth={1.2} strokeLinejoin="round" />
          </g>
        ))}
        <line x1={XA} y1={y0} x2={XB} y2={y0} stroke={LINEA_CONCRETO} strokeWidth={1} />
        <TextoSub t="M_a" x={XA - 6} y={y0 - MA + 8} textAnchor="end" fill={COTA} />
        <TextoSub t="M_b" x={XB + 6} y={y0 - MA + 8} fill={COTA} />
        <TextoSub t="M_s" x={XC} y={y0 + MS + 12} textAnchor="middle" fill={COTA} {...HALO} />
        <TextoSub t="I_e1" x={XA} y={yIe} textAnchor="middle" fill={COTA} />
        <TextoSub t="I_e3" x={XC} y={yIe} textAnchor="middle" fill={COTA} />
        <TextoSub t="I_e2" x={XB} y={yIe} textAnchor="middle" fill={COTA} />
        <TextoSub t="I_e = (I_e1 + I_e2 + 2 I_e3) / 4" x={XC} y={yFormula} textAnchor="middle" fontSize={FS + 1} />
      </Fig>
      <Pie n={n}>Tramo continuo bajo carga de servicio.</Pie>
    </figure>
  );
}
