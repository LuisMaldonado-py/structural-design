// Vista AUTOCAD de un plano (placas, cimentación y columnas): las primitivas de lib/planoMuro.ts dibujadas a escala real,
// primitiva por primitiva, igual que las dibuja el motor en AutoCAD. Textos y cotas también a escala (como en el plano):
// al acercar, se leen como en AutoCAD.
// Con `autocad` (la vista fiel, por defecto) se pinta como en AutoCAD: sin rellenos, cada primitiva con el color de su
// capa (lib/estiloAutocad.ts), texto inclinado y cotas verdes con texto rojo. Sin él, con la paleta de secciones de la app.
import type { ReactNode } from "react";
import { COLOR_SECCION } from "../../lib/coloresSeccion";
import { FUENTE_AUTOCAD, FUENTE_PLANO_APP, FUENTE_POR_ALTURA, aciHex, grosorPx, type TintaAutocad } from "../../lib/estiloAutocad";
import { ALTURA_TEXTO, alturaCota, AUX_ADENTRO, AUX_AFUERA, MARCA_COTA, R_BARRA_MIN, TRAZO_EJE, TRAZO_SEGMENTADO, lineaCotaAlineada, type CapaPlano, type ColorPlano, type EditaPlano, type MaterialRelleno, type PlanoMuro, type RolTrazo, type TrazoPlano, COLORES_PLANO } from "../../lib/planoMuro";
import type { P2 } from "../../lib/piezasTransversales";
import { trazoMurosUnidos } from "../../lib/geometria";
import { esLleno, trayectoAchurado, type AchuradoPlano, type TipoAchurado } from "../../lib/patronesAchurado";
import { anchoRomans } from "../../lib/fuenteRomans";

const COLOR_ROL: Record<RolTrazo, string> = {
  contorno: COLOR_SECCION.borde, limite: COLOR_SECCION.borde, estribo: COLOR_SECCION.estribo,
  estriboComp: COLOR_SECCION.estriboComplementario, grapa: COLOR_SECCION.grapa, horizontal: COLOR_SECCION.estriboComplementario,
  guia: "var(--sb-text-dim)", simbolo: "var(--sb-text-dim)", barra: COLOR_SECCION.barra,
};
/** Capas de las plantas con la apariencia de la app (las demás toman el color del papel de cada trazo). */
const COLOR_CAPA_APP: Partial<Record<CapaPlano, string>> = {
  ejes_planta: "var(--sb-bubble)", columnas_planta: "var(--sb-text)", vigas_planta: "var(--sb-beam-stroke)", nombres_vigas: "var(--sb-text-dim)",
  nervaduras: "var(--sb-text-dim)", zapatas: "var(--sb-text)", vigas_cimentacion: "var(--sb-beam-stroke)", texto_cimentacion: "var(--sb-text-dim)",
  cotas: "var(--sb-cota)", texto_cotas: "var(--sb-cota)", albanileria: "var(--sb-wall-alb-stroke)",
};
/** La misma piedra a 0.55 de su escala (cada achurado una sola vez: trayectoAchurado guarda su trayecto). */
const MENUDA = new WeakMap<AchuradoPlano, AchuradoPlano>();
const menuda = (a: AchuradoPlano): AchuradoPlano => { let m = MENUDA.get(a); if (!m) { m = { ...a, escala: a.escala * 0.55 }; MENUDA.set(a, m); } return m; };

/** Capas que las columnas y placas tapan en las plantas de la vista app. */
const CAPAS_BAJO_COLUMNAS = new Set<CapaPlano>(["albanileria", "zapatas", "vigas_planta", "vigas_cimentacion", "nervaduras", "terreno"]);
/** Relleno de las piezas cerradas en la vista app, con los colores de la vista «Modelo»: el plano se lee como la planta. */
const RELLENO_CAPA_APP: Partial<Record<CapaPlano, { fill: string; opacidad: number }>> = {
  zapatas: { fill: "var(--sb-plano-zapata)", opacidad: 1 }, columnas_planta: { fill: "var(--sb-plano-columna)", opacidad: 1 },
  vigas_planta: { fill: "var(--sb-beam-fill)", opacidad: 0.85 }, vigas_cimentacion: { fill: "var(--sb-beam-fill)", opacidad: 0.85 },
};
/** Rellenos suaves de la vista app por material: el concreto, el mismo de las secciones de vigas, columnas y placas. */
const RELLENO_MATERIAL: Record<MaterialRelleno, string> = {
  concreto: COLOR_SECCION.concreto, ladrillo: "var(--sb-plano-ladrillo)", sobrecimiento: "var(--sb-plano-sobrecimiento)", cimiento: "var(--sb-plano-cimiento)",
};
/** Fondo de los achurados de la vista app: en cada elevación, corte o planta, el material bajo su patrón. */
const FONDO_ACHURADO: Partial<Record<TipoAchurado, MaterialRelleno>> = {
  piedra: "cimiento", piedraPlanta: "cimiento", sobrecimiento: "sobrecimiento", ladrillo: "ladrillo", ladrilloCortado: "ladrillo",
};
/** Grosor (px de pantalla) de las líneas en la vista app: finas como en AutoCAD, a cualquier zoom; lo más marcado es el
 *  contorno del concreto y el acero (que en una sección grande toma su diámetro a escala). */
const ANCHO_APP = { contorno: 0.9, linea: 0.6, fina: 0.45, cota: 0.55 };
/** En las plantas de la vista app, columnas y placas resaltan con un borde grueso; las zapatas, algo menos que el cimiento corrido. */
const anchoPlantaApp = (t: TrazoPlano) => (t.capa === "columnas_planta" ? 2 : t.capa === "zapatas" && t.rol === "contorno" ? 1.4 : undefined);
/** Separación del texto de una cota a su línea (m): TextPosition del motor. */
const TEXTO_COTA = 0.035;

/** `X`, `Y`: de cm de la sección a px; `k`: px por cm. `tinta`: todo en un color (memoria en blanco y negro).
 *  `autocad`: colores y estilo de AutoCAD (vista fiel). `minTexto`: tamaño mínimo de letra (px del lienzo), para leer
 *  el plano sobre una planta de la app sin acercarse. `alEditar`: en la vista app, las cotas y textos con un dato que se
 *  edita en el dibujo van en azul y al pulsarlos avisan con su dato y dónde están en pantalla. */
export function VistaPlanoMuro({ plano, X, Y, k, tinta, autocad, minTexto = 0, alEditar }: {
  plano: PlanoMuro; X: (x: number) => number; Y: (y: number) => number; k: number; tinta?: string; autocad?: TintaAutocad; minTexto?: number;
  alEditar?: (ed: EditaPlano, caja: DOMRect) => void;
}) {
  const cad = autocad;
  // Lo editable, solo en la vista app (AutoCAD y la memoria muestran el plano tal cual)
  const editar = !cad && !tinta ? alEditar : undefined;
  const pulsable = (ed?: EditaPlano) => (editar && ed ? {
    className: "sb-editable", pointerEvents: "bounding-box",
    onClick: (ev: React.MouseEvent<SVGTextElement>) => { ev.stopPropagation(); editar(ed, ev.currentTarget.getBoundingClientRect()); },
  } : {});
  const props = (ed?: EditaPlano) => (editar && ed ? { ...pulsable(ed), fill: "var(--sb-cota-editable)" } : {});
  // Color y grosor de una capa del plano: en AutoCAD, los de su capa; en la app, el propio del elemento o el de su papel
  const deCapa = (capa: CapaPlano) => (cad ? cad.capas[capa]?.color : COLOR_CAPA_APP[capa]);
  const propio = (c?: ColorPlano) => (c ? (cad ? aciHex(COLORES_PLANO[c].aci) : COLORES_PLANO[c].css) : undefined);
  const color = (rol: RolTrazo) => tinta ?? COLOR_ROL[rol];
  // El acero de secciones y elevaciones resalta; el de planta (losas, zapatas) va delgado, como su capa
  const grosor = (capa: CapaPlano, rol?: RolTrazo) => (rol === "barra" && capa !== "acero_planta" ? 1.5 : grosorPx(cad?.capas[capa]?.grosor ?? 0.13));
  const cotaC = tinta ?? cad?.capas.cotas.color ?? "var(--sb-cota)", cotaTxt = tinta ?? cad?.capas.texto_cotas.color ?? "var(--sb-cota)";
  const textoC = tinta ?? "var(--sb-text)", tenueC = tinta ?? "var(--sb-text-dim)";
  const km = k * 100;                                       // px por metro
  const e = plano.escala ?? 1;                               // textos y cotas a la escala del plano
  const P = (q: P2): [number, number] => [X(q[0] * 100), Y(q[1] * 100)];
  // Texto: en AutoCAD la altura es la de las mayúsculas, con su inclinación (ROMANS a 15°) y sin negrita
  // En las dos vistas el texto es el de AutoCAD (fuente angosta, la altura es la de las mayúsculas y el ancho el del
  // plano): ocupa lo mismo y nada se encima distinto; la vista app no lo inclina
  const fuente = (h: number) => Math.max(minTexto, h * FUENTE_POR_ALTURA);
  // Como impreso (letra de AutoCAD en una tinta): la Romans es de un solo pelo y en papel blanco se pierde; lleva su trazo
  const impreso = cad && tinta ? { stroke: tinta, strokeWidth: 0.45, vectorEffect: "non-scaling-stroke" as const } : {};
  const estiloTexto = { fontFamily: cad ? FUENTE_AUTOCAD : FUENTE_PLANO_APP, ...impreso };
  const inclinar = cad ? ` skewX(${-cad.oblicuo})` : "";
  // Ancho real de AutoCAD (ROMANS, carácter por carácter: lib/fuenteRomans.ts): lo que choca en AutoCAD choca aquí
  const anchoCad = (texto: string, hpx: number) => (texto.length ? { textLength: anchoRomans(texto, hpx, cad?.factorAncho ?? 1), lengthAdjust: "spacingAndGlyphs" as const } : {});
  const linea = (a: P2, b: P2, w = ANCHO_APP.cota, c = cotaC) => {
    const [x1, y1] = P(a), [x2, y2] = P(b);
    return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={c} strokeWidth={cad ? grosor("cotas") : w} vectorEffect="non-scaling-stroke" />;
  };
  const cota = (c: PlanoMuro["cotas"][number], i: number): ReactNode => {
    const s = Math.sign(c.ref - c.pos) || -1;               // hacia el objeto acotado
    const mc = MARCA_COTA * e, ad = AUX_ADENTRO * e, af = AUX_AFUERA * e, tc = TEXTO_COTA * e;
    const marca = (q: P2) => linea([q[0] - mc / 2, q[1] - mc / 2], [q[0] + mc / 2, q[1] + mc / 2], 0.9);
    const hc = alturaCota(c) * km * e, fs = fuente(hc), med = (c.a + c.b) / 2, ac = anchoCad(c.texto, hc);
    if (c.p1 && c.p2) {
      // Alineada: línea paralela a lo que mide, auxiliares hacia lo acotado y el texto sobre la línea, girado con ella
      const q = lineaCotaAlineada(c), haciaObjeto = (p: P2, d: number): P2 => [p[0] + q.n[0] * q.lado * d, p[1] + q.n[1] * q.lado * d];
      const [tx, ty] = P(c.tp ?? [(q.a[0] + q.b[0]) / 2 + q.n[0] * tc, (q.a[1] + q.b[1]) / 2 + q.n[1] * tc]);
      // Texto fuera, en la prolongación de la línea: esta sigue hasta él
      const cerca = c.tp ? (Math.hypot(c.tp[0] - q.a[0], c.tp[1] - q.a[1]) < Math.hypot(c.tp[0] - q.b[0], c.tp[1] - q.b[1]) ? q.a : q.b) : null;
      return (
        <g key={`c${i}`}>
          {[q.a, q.b].map((p, j) => <g key={j}>{linea(haciaObjeto(p, ad), haciaObjeto(p, -af))}{marca(p)}</g>)}
          {linea(q.a, q.b)}
          {cerca && c.tp && linea(cerca, c.tp)}
          <text transform={`translate(${tx},${ty}) rotate(${-q.giro})${inclinar}`} textAnchor="middle" dominantBaseline="central" fontSize={fs} fill={cotaTxt} {...estiloTexto} {...ac} {...props(c.edita)}>{c.texto}</text>
        </g>
      );
    }
    if (c.vertical) {
      const [tx, ty] = P([c.pos + tc, med]);
      return (
        <g key={`c${i}`}>
          {[c.a, c.b].map((y, j) => <g key={j}>{linea([c.pos + s * ad, y], [c.pos - s * af, y])}{marca([c.pos, y])}</g>)}
          {linea([c.pos, c.a], [c.pos, c.b])}
          <text transform={`translate(${tx},${ty}) rotate(-90)${inclinar}`} textAnchor="middle" dominantBaseline="central" fontSize={fs} fill={cotaTxt} {...estiloTexto} {...ac} {...props(c.edita)}>{c.texto}</text>
        </g>
      );
    }
    const [tx, ty] = P([med, c.arriba ? c.pos + tc : c.pos - tc]);
    return (
      <g key={`c${i}`}>
        {[c.a, c.b].map((x, j) => <g key={j}>{linea([x, c.pos + s * ad], [x, c.pos - s * af])}{marca([x, c.pos])}</g>)}
        {linea([c.a, c.pos], [c.b, c.pos])}
        <text transform={`translate(${tx},${ty})${inclinar}`} textAnchor="middle" dominantBaseline="central" fontSize={fs} fill={cotaTxt} {...estiloTexto} {...ac} {...props(c.edita)}>{c.texto}</text>
      </g>
    );
  };
  // Rellenos de la vista app (AutoCAD no rellena): el concreto de las secciones y las piezas cerradas de las plantas. En las
  // plantas, de abajo arriba: zapatas y vigas, el achurado de los muros de albañilería y encima las columnas y placas
  const rellenos = cad ? [] : plano.trazos.filter((t) => t.rol === "contorno" || (t.cerrado && RELLENO_CAPA_APP[t.capa]))
    .map((t) => ({ t, r: RELLENO_CAPA_APP[t.capa] ?? { fill: tinta ? "#f0f0f0" : COLOR_SECCION.concreto, opacidad: 1 } }));
  const encima = (t: TrazoPlano) => t.capa === "columnas_planta";
  const relleno = ({ t, r }: (typeof rellenos)[number], i: number) =>
    <polygon key={`h${i}`} points={t.puntos.map((q) => P(q).join(",")).join(" ")} fill={tinta ? "#f0f0f0" : r.fill} fillOpacity={tinta ? 1 : r.opacidad} stroke="none" />;
  // Lo que las columnas tapan (en la vista app): el contorno de muros, zapatas, vigas y nervaduras; lo demás va encima
  const debajo = (t: TrazoPlano) => !cad && CAPAS_BAJO_COLUMNAS.has(t.capa);
  const trazos = [...plano.trazos.filter((t) => !encima(t) && !debajo(t)), ...plano.trazos.filter(encima)];
  const trazo = (t: TrazoPlano, i: number) => {
    const pts = t.puntos.map((q) => P(q).join(",")).join(" ");
    const ancho = cad ? grosor(t.capa, t.rol) : t.grosor ? Math.max(1, t.grosor * km * 0.55)
      : t.rol === "contorno" || t.rol === "limite" ? anchoPlantaApp(t) ?? ANCHO_APP.contorno : t.rol === "guia" || t.rol === "simbolo" ? ANCHO_APP.fina : ANCHO_APP.linea;
    const segmentado = t.segmentado || (cad?.capas[t.capa]?.segmentada ?? false) || t.capa === "eje" || t.capa === "ejes_planta";
    const props = {
      // El borde de la hoja no se imprime: en gris, solo para verla
      fill: "none", stroke: t.capa === "borde_hoja" ? "#b5b5b5" : tinta ?? propio(t.color) ?? deCapa(t.capa) ?? color(t.rol), strokeWidth: ancho, strokeLinejoin: "round" as const, strokeLinecap: "round" as const,
      strokeDasharray: t.capa === "eje" || t.capa === "ejes_planta" ? `${TRAZO_EJE[0] * km} ${TRAZO_EJE[1] * km}` : segmentado ? `${TRAZO_SEGMENTADO[0] * km} ${TRAZO_SEGMENTADO[1] * km}` : undefined,
      // Como en AutoCAD: el mismo grosor a cualquier zoom (al acercar, las líneas no engordan)
      vectorEffect: "non-scaling-stroke" as const,
    };
    return t.cerrado ? <polygon key={i} points={pts} {...props} /> : <polyline key={i} points={pts} {...props} />;
  };
  // Achurados: el trayecto se arma una vez en metros (lib/patronesAchurado.ts) y se lleva a px con una sola transformación
  const ax = X(0), ay = Y(0), bx = (X(100) - ax), by = (Y(100) - ay);
  // Piedra en la vista app: gris; la de los cortes, más menuda (la de la planta ya lo es en los dos)
  const piedra = (a: AchuradoPlano) => !cad && a.patron === "GRAVEL";
  // El sobrecimiento, en el gris de la piedra (en AutoCAD sigue en su capa de terreno)
  const colorAchurado = (a: AchuradoPlano) => tinta ?? (cad ? cad.capas[a.capa].color : piedra(a) || a.tipo === "sobrecimiento" ? "var(--sb-piedra)" : a.capa === "terreno" ? "var(--sb-terreno)" : a.capa === "albanileria" ? "var(--sb-wall-alb-stroke)" : "var(--sb-text-dim)");
  // (sobre el relleno de columnas y placas, en el tono del texto: que se lea)
  // El terreno es fondo: en la vista app (y la memoria) su trama va atenuada, para que el concreto y el acero manden
  const rayas = (a: AchuradoPlano, i: number) => <path key={`a${i}`} d={trayectoAchurado(piedra(a) && a.tipo === "piedra" ? menuda(a) : a)} fill={esLleno(a) ? colorAchurado(a) : "none"}
                                                       stroke={sobreColumnas(a) && !tinta ? "var(--sb-text)" : colorAchurado(a)}
                                                       strokeOpacity={!cad && !tinta && a.capa === "terreno" && !piedra(a) && a.tipo !== "sobrecimiento" ? 0.55 : undefined}
                                                       strokeWidth={cad ? 0.6 : ANCHO_APP.fina} strokeLinecap="round" vectorEffect="non-scaling-stroke" />;
  const sobreColumnas = (a: AchuradoPlano) => !cad && a.tipo === "columnaPlanta";
  return (
    <g pointerEvents="none">
      {rellenos.filter((q) => !encima(q.t)).map(relleno)}
      {/* Muros unidos (L, T, C): sus paños como una sola figura, sin las líneas de los encuentros */}
      {!cad && (plano.rellenos ?? []).filter((q) => !(tinta && q.material)).map((q, i) => {
        const r = q.material ? { fill: RELLENO_MATERIAL[q.material], opacidad: 1 } : RELLENO_CAPA_APP[q.capa] ?? { fill: COLOR_SECCION.concreto, opacidad: 1 };
        const d = trazoMurosUnidos(q.contornos, (v) => P(v).join(","));
        return <path key={`u${i}`} d={d} fillRule="nonzero" fill={tinta ? "#f0f0f0" : r.fill} fillOpacity={tinta ? 1 : r.opacidad} stroke="none" />;
      })}
      {plano.achurados?.length ? (
        <g transform={`matrix(${bx},0,0,${by},${ax},${ay})`}>
          {!cad && !tinta && plano.achurados.map((a, i) => {
            const fondo = FONDO_ACHURADO[a.tipo];
            return fondo ? <path key={`f${i}`} d={a.contornos.map((c) => `M${c.map((q) => q.join(",")).join("L")}Z`).join("")} fill={RELLENO_MATERIAL[fondo]} fillRule="evenodd" stroke="none" /> : null;
          })}
          {plano.achurados.map((a, i) => (sobreColumnas(a) ? null : rayas(a, i)))}
        </g>
      ) : null}
      {plano.trazos.filter(debajo).map((t, i) => trazo(t, i))}
      {rellenos.filter((q) => encima(q.t)).map((q, i) => relleno(q, rellenos.length + i))}
      {/* El concreto cortado de columnas y placas en planta va sobre su relleno: se ve achurado también en la vista app */}
      {plano.achurados?.some(sobreColumnas) && <g transform={`matrix(${bx},0,0,${by},${ax},${ay})`}>{plano.achurados.map((a, i) => (sobreColumnas(a) ? rayas(a, i) : null))}</g>}
      {trazos.map((t, i) => trazo(t, plano.trazos.length + i))}
      {plano.barras.map((b, i) => { const [x, y] = P(b.c); return <circle key={`b${i}`} cx={x} cy={y} r={Math.max(R_BARRA_MIN, b.r) * km} fill={tinta ?? propio(b.color) ?? (cad ? cad.capas.acero.color : COLOR_SECCION.barra)} />; })}
      {plano.cotas.map(cota)}
      {plano.textos.map((t, i) => {
        const [x, y] = P(t.p);
        const titulo = t.altura === "titulo" || t.altura === "subtitulo", h = (t.h ?? ALTURA_TEXTO[t.altura]) * km * e;
        // Un nivel editable (NPT=+0.00): su valor en azul
        const ed = editar && t.edita, igual = t.texto.indexOf("=");
        // Membrete: Arial de verdad, derecha, con su propio ancho (las mayúsculas miden 0.716 de la fuente)
        const arial = t.fuente === "arial";
        return (
          <text key={`t${i}`} x={0} y={0} transform={`translate(${x},${y})${t.giro ? ` rotate(${-t.giro})` : ""}${arial ? "" : inclinar}`} fontSize={arial ? h / 0.716 : fuente(h)}
                fontWeight={400} {...(arial ? { fontFamily: "Arial, sans-serif" } : { ...estiloTexto, ...anchoCad(t.texto, h) })} textDecoration={t.subrayado ? "underline" : undefined}
                fill={tinta ?? propio(t.color) ?? (!cad && t.capa === "columnas_planta" ? textoC : deCapa(t.capa)) ?? (titulo ? textoC : tenueC)} dominantBaseline={t.alinear === "centro" ? "central" : "alphabetic"}
                textAnchor={t.alinear === "centro" ? "middle" : t.alinear === "izq" ? "start" : "end"}
                {...pulsable(t.edita)}>
            {ed && igual >= 0 ? <>{t.texto.slice(0, igual + 1)}<tspan fill="var(--sb-cota-editable)">{t.texto.slice(igual + 1)}</tspan></> : t.texto}
          </text>
        );
      })}
    </g>
  );
}

/** Botón de la esquina superior izquierda de las vistas AUTOCAD: cambia entre la vista como en AutoCAD y la de la app. */
export function BotonVistaAutocad({ fiel, onCambiar }: { fiel: boolean; onCambiar: (v: boolean) => void }) {
  return (
    <button type="button" onClick={() => onCambiar(!fiel)}
            title={fiel ? "Colores de la app" : "Colores de AutoCAD"}
            className="absolute left-1.5 top-1.5 z-20 rounded-[3px] border border-[var(--sb-border)] bg-[var(--sb-bg)] px-1.5 py-[2px] text-[9.5px] font-semibold text-[var(--sb-text-dim)] shadow-sm hover:text-[var(--sb-text)]">
      {fiel ? "Colores de la app" : "Colores de AutoCAD"}
    </button>
  );
}
