import * as d3 from "d3";
import { extensionZoom, filtroPaneo, sinAutoscroll } from "../../lib/zoomSeguro";
import { useEffect, useMemo, useRef } from "react";
import {
  columnaFisica, deNivel, extensionPlanta, fichaColumna, fmt2, huellaColumna, placaEnModo, puntoViga, rectSegmento, tramosEnPlanta, valorFuerza,
  NOMBRE_FUERZA, claveFuerzaVista, trazoMurosUnidos, type ClaveFuerza, seccionTxt } from "../../lib/geometria";
import { muroComoAlbanileria } from "../../lib/sistemaProyecto";
import { modeloFisico } from "../../lib/modeloFisico";
import { ajustarAnotaciones } from "../../lib/anotaciones";
import { alinear, cajaColumna, lineasDeAlineacion, type LineaGuia, type ResultadoAlineacion } from "../../lib/alineacion";
import { analisisViga, type FallaViga } from "../../lib/verificaciones";
import { estadoColumna, estadoEfectivo, useColumnStore } from "../../store/useColumnStore";
import { useVistaPanel } from "../../store/vistaPanel";
import { filtroDe, NOMBRE_MODO, representanteViga, useBeamStore, vigaDe } from "../../store/useBeamStore";
import { pisoMaestro } from "../../lib/pisosEtabs";
import type { Columna, VigaEdificio } from "../../types/beamDTO";
import { PlantaBase } from "./PlantaBase";
import { PlantaLosa } from "./PlantaLosa";
import { FILA_COTA, FILA_TOTAL, K_PLANTA, MARCA_COTA, MARGEN_EJE, OFF_BURBUJA, R_BURBUJA, TXT_BURBUJA, TXT_COTA, TXT_NOMBRE, TXT_NOMBRE_VIGA } from "./EjesPlanta";
import { sistemaDeViga } from "../../lib/sistemaViga";
import { clavesPier } from "../../lib/pierMuro";

const K = K_PLANTA;        // px por metro a zoom 1; medidas de ejes, cotas y nombres: las de todas las plantas (EjesPlanta)
type Sel = d3.Selection<SVGGElement, unknown, null, undefined>;

const X = (x: number) => x * K;
const Y = (y: number) => -y * K;
const P = ([x, y]: [number, number]) => `${X(x)},${Y(y)}`;

function burbuja(g0: Sel, x: number, y: number, texto: string) {
  // Se escala entera alrededor de su centro (anotación con tamaño mínimo en pantalla)
  const g = g0.append("g").attr("data-ancla", `${X(x)},${Y(y)},${TXT_BURBUJA * K}`);
  g.append("circle").attr("cx", X(x)).attr("cy", Y(y)).attr("r", R_BURBUJA * K)
    .attr("fill", "var(--sb-bg)").attr("stroke", "var(--sb-bubble)").attr("stroke-width", 1).attr("vector-effect", "non-scaling-stroke");
  g.append("text").attr("x", X(x)).attr("y", Y(y)).attr("dy", "0.35em").attr("text-anchor", "middle")
    .attr("font-size", TXT_BURBUJA * K).attr("fill", "var(--sb-bubble)").text(texto);
}

function cota(g: Sel, a: [number, number], b: [number, number], texto: string, vertical: boolean) {
  const t = MARCA_COTA;
  g.append("line").attr("x1", X(a[0])).attr("y1", Y(a[1])).attr("x2", X(b[0])).attr("y2", Y(b[1]))
    .attr("stroke", "var(--sb-cota)").attr("stroke-width", 0.7).attr("vector-effect", "non-scaling-stroke");
  [a, b].forEach((p) => {
    g.append("line").attr("x1", X(p[0] - t)).attr("y1", Y(p[1] - t)).attr("x2", X(p[0] + t)).attr("y2", Y(p[1] + t))
      .attr("stroke", "var(--sb-cota)").attr("stroke-width", 0.9).attr("vector-effect", "non-scaling-stroke");
  });
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const txt = g.append("text").attr("font-size", TXT_COTA * K).attr("fill", "var(--sb-cota)").attr("text-anchor", "middle").text(texto);
  if (vertical) txt.attr("transform", `translate(${X(mx) - 4},${Y(my)}) rotate(-90)`);
  else txt.attr("x", X(mx)).attr("y", Y(my) - 3);
}

/** Diagrama (M33 o V22) de una viga: valores positivos a +normal (azul) y negativos a -normal (naranja). */
function diagrama(g: Sel, v: VigaEdificio, campo: "M" | "V", escala: number, etiquetas: boolean) {
  tramosEnPlanta(v).forEach((tp) => {
    const t = v.viga.tramos[tp.idx];
    const maxA = campo === "M" ? t.Mmax : t.Vmax;
    const minA = campo === "M" ? t.Mmin : t.Vmin;
    const lado = (vals: number[], signo: 1 | -1, fill: string, stroke: string) => {
      const pts: [number, number][] = [puntoViga(v, tp.s0 + t.x[0])];
      t.x.forEach((x, k) => {
        const val = signo > 0 ? Math.max(0, vals[k]) : Math.min(0, vals[k]);
        pts.push(puntoViga(v, tp.s0 + x, val * escala));
      });
      pts.push(puntoViga(v, tp.s0 + t.x[t.x.length - 1]));
      g.append("polygon").attr("points", pts.map(P).join(" ")).attr("fill", fill).attr("stroke", stroke)
        .attr("stroke-width", 0.8).attr("vector-effect", "non-scaling-stroke").attr("pointer-events", "none");
      if (!etiquetas) return;
      let kExt = 0;
      vals.forEach((val, k) => { if (signo * val > signo * vals[kExt]) kExt = k; });
      const extremos = new Set([kExt, 0, vals.length - 1]);
      extremos.forEach((k) => {
        const val = vals[k];
        if (signo * val <= 0.05) return;
        const [px, py] = puntoViga(v, tp.s0 + t.x[k], val * escala + signo * 0.12);
        g.append("text").attr("x", X(px)).attr("y", Y(py)).attr("dy", "0.35em").attr("text-anchor", "middle")
          .attr("font-size", 0.15 * K).attr("fill", stroke).attr("pointer-events", "none").text(fmt2(val));
      });
    };
    if (campo === "M") {
      lado(maxA, 1, "var(--sb-mom-pos-fill)", "var(--sb-mom-pos)");
      lado(minA, -1, "var(--sb-mom-neg-fill)", "var(--sb-mom-neg)");
    } else {
      lado(maxA, 1, "var(--sb-mpos-fill)", "var(--sb-mpos-stroke)");
      lado(minA, -1, "var(--sb-mneg-fill)", "var(--sb-mneg-stroke)");
    }
  });
}

/** Lápiz sobre un elemento con cambios manuales. */
function marcaEdicion(g: d3.Selection<SVGGElement, unknown, null, undefined> | d3.Selection<SVGGElement, unknown, d3.BaseType, unknown>, x: number, y: number, r: number, titulo: string) {
  const m = (g as d3.Selection<SVGGElement, unknown, null, undefined>).append("g").attr("transform", `translate(${x},${y})`).attr("pointer-events", "all")
    .attr("data-sin-escala", "");
  m.append("title").text(titulo);
  m.append("circle").attr("r", r * 0.72).attr("fill", "var(--sb-brand)").attr("stroke", "#ffffff").attr("stroke-width", 0.8).attr("vector-effect", "non-scaling-stroke");
  m.append("text").attr("text-anchor", "middle").attr("dy", "0.36em").attr("font-size", r).attr("fill", "#ffffff").text("✎");
}

/** Planta del nivel; con «Diseño: Cimentación», la planta de la base, y con «Diseño: Losas», la de losas del nivel. */
export function PlantaView() {
  const modo = useBeamStore((s) => s.modoDiseno);
  return modo === "cimentacion" ? <PlantaBase /> : modo === "losas" ? <PlantaLosa /> : <PlantaNivel />;
}

function PlantaNivel() {
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const transformRef = useRef<d3.ZoomTransform | null>(null);
  const ajustadoPara = useRef<string>("");
  const ed = useBeamStore((s) => s.edificio);
  const { vis, nivel: nivelPanel } = useVistaPanel();
  const gruposPisos = useBeamStore((s) => s.gruposPisos);
  const gruposEjes = useBeamStore((s) => s.gruposEjes);
  const colorArea = useBeamStore((s) => s.colorArea);
  const sistemas = useBeamStore((s) => `${s.config.sistema_x}|${s.config.sistema_y}`);
  const filtro = useMemo(() => filtroDe(vis), [vis]);
  const modo = useBeamStore((s) => s.modoDiseno);
  // Vigas: la planta del piso maestro (la envolvente de su piso típico)
  const nivel = ed && modo === "vigas" && nivelPanel ? pisoMaestro(ed, gruposPisos, nivelPanel) : nivelPanel;
  const elementoActivo = useBeamStore((s) => s.elementoActivo);
  const seleccionarElemento = useBeamStore((s) => s.seleccionarElemento);
  const hover = useBeamStore((s) => s.vigaHover);
  const activa = useBeamStore((s) => s.vigaActiva);
  const resumen = useBeamStore((s) => s.resumen);
  const disenos = useBeamStore((s) => s.disenos);
  const ediciones = useBeamStore((s) => s.ediciones);
  const edicionesEstribos = useBeamStore((s) => s.edicionesEstribos);
  const config = useBeamStore((s) => s.config);
  const setHover = useBeamStore((s) => s.setVigaHover);
  const seleccionar = useBeamStore((s) => s.seleccionarViga);
  const abrirElevacion = useBeamStore((s) => s.abrirElevacion);
  const offsets = useBeamStore((s) => s.offsetsApoyos);
  const moverColumna = useBeamStore((s) => s.moverColumna);
  const resumenCol = useColumnStore((s) => s.resumen);
  const ignoradasCol = useColumnStore((s) => s.ignoradas);
  const edicionesCol = useColumnStore((s) => s.ediciones);
  const ignoradas = useBeamStore((s) => s.ignoradas);
  const colActiva = useColumnStore((s) => s.columnaActiva);
  const columnaMovil = useBeamStore((s) => s.columnaMovil);
  const alternarColumnaMovil = useBeamStore((s) => s.alternarColumnaMovil);
  const visualizacion = useBeamStore((s) => s.visualizacion);

  const dibujarRef = useRef<() => void>(() => undefined);
  const clicPendiente = useRef<number | undefined>(undefined);

  // Zoom/paneo y reajuste al cambiar el tamaño del panel
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const sel = d3.select(svg);
    const zoom = d3.zoom<SVGSVGElement, unknown>().extent(extensionZoom).filter(filtroPaneo).scaleExtent([0.15, 25]).on("zoom", (e) => {
      transformRef.current = e.transform;
      const raiz = sel.select<SVGGElement>("g.raiz").attr("transform", e.transform.toString());
      ajustarAnotaciones(raiz.node(), e.transform.k, useBeamStore.getState().visualizacion);
    });
    zoomRef.current = zoom;
    // Doble clic en el fondo: vuelve al encuadre inicial (el de una viga abre su elevación y no llega aquí)
    sel.call(zoom).on("dblclick.zoom", () => { ajustadoPara.current = ""; dibujarRef.current(); });
    // Clic fuera de la columna o Esc: se suelta la selección
    sel.on("click.columna", (ev: MouseEvent) => {
      if (!(ev.target as Element).closest("[data-columna]")) useBeamStore.getState().alternarColumnaMovil(null);
    });
    const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") useBeamStore.getState().alternarColumnaMovil(null); };
    window.addEventListener("keydown", esc);
    const ro = new ResizeObserver(() => { ajustadoPara.current = ""; dibujarRef.current(); });
    ro.observe(svg);
    const quitarAutoscroll = sinAutoscroll(svg);
    return () => { ro.disconnect(); window.removeEventListener("keydown", esc); quitarAutoscroll(); };
  }, []);

  const dibujar = () => {
    const svg = svgRef.current;
    if (!svg || !ed) return;
    const { width, height } = svg.getBoundingClientRect();
    if (width < 10 || height < 10) return;
    const sel = d3.select(svg);
    let raiz = sel.select<SVGGElement>("g.raiz");
    if (raiz.empty()) raiz = sel.append("g").attr("class", "raiz");
    raiz.selectAll("*").remove();
    const e = extensionPlanta(ed);
    const m = MARGEN_EJE;

    const gLosa = raiz.append("g");
    const gEjes = raiz.append("g");
    const gCotas = raiz.append("g");
    const gVigas = raiz.append("g");
    const gDiag = raiz.append("g");
    const gApoyos = raiz.append("g");
    const gTxt = raiz.append("g");

    if (vis.losas) {
      ed.losas.filter((l) => l.nivel === nivel).forEach((l) => {
        const pol = gLosa.append("polygon").attr("points", l.poligono.map((p) => P([p[0], p[1]])).join(" "))
          .attr("fill", "var(--sb-slab)").attr("stroke", "var(--sb-slab-stroke)").attr("vector-effect", "non-scaling-stroke");
        // Descansos y tramos de escalera están bajo el plano del piso: contorno a trazos
        if (l.z?.length) pol.attr("stroke-dasharray", "4 2").append("title").text(`Escalera · z = ${Math.min(...l.z).toFixed(2)} a ${Math.max(...l.z).toFixed(2)} m`);
      });
    }

    if (vis.ejes) {
      ed.ejes.forEach((ej) => {
        const [a, b]: [number, number][] = ej.orientacion === "X"
          ? [[ej.coordenada, e.y0 - m], [ej.coordenada, e.y1 + m]]
          : [[e.x0 - m, ej.coordenada], [e.x1 + m, ej.coordenada]];
        gEjes.append("line").attr("x1", X(a[0])).attr("y1", Y(a[1])).attr("x2", X(b[0])).attr("y2", Y(b[1]))
          .attr("stroke", "var(--sb-grid)").attr("stroke-width", 0.7).attr("stroke-dasharray", "10 3 2 3")
          .attr("vector-effect", "non-scaling-stroke");
        const off = OFF_BURBUJA;
        if (ej.orientacion === "X") { burbuja(gEjes, a[0], a[1] - off, ej.nombre); burbuja(gEjes, b[0], b[1] + off, ej.nombre); }
        else { burbuja(gEjes, a[0] - off, a[1], ej.nombre); burbuja(gEjes, b[0] + off, b[1], ej.nombre); }
      });
    }

    if (vis.cotas) {
      const ex = ed.ejes.filter((q) => q.orientacion === "X").sort((p, q) => p.coordenada - q.coordenada);
      const ey = ed.ejes.filter((q) => q.orientacion === "Y").sort((p, q) => p.coordenada - q.coordenada);
      ex.slice(1).forEach((q, i) => cota(gCotas, [ex[i].coordenada, e.y1 + FILA_COTA], [q.coordenada, e.y1 + FILA_COTA],
        fmt2(q.coordenada - ex[i].coordenada), false));
      cota(gCotas, [e.x0, e.y1 + FILA_TOTAL], [e.x1, e.y1 + FILA_TOTAL], fmt2(e.x1 - e.x0), false);
      ey.slice(1).forEach((q, i) => cota(gCotas, [e.x0 - FILA_COTA, ey[i].coordenada], [e.x0 - FILA_COTA, q.coordenada],
        fmt2(q.coordenada - ey[i].coordenada), true));
      cota(gCotas, [e.x0 - FILA_TOTAL, e.y0], [e.x0 - FILA_TOTAL, e.y1], fmt2(e.y1 - e.y0), true);
    }

    // Geometría física: vigas cortadas en las caras de columnas, muros y de la viga que las recibe (como en el IFC)
    const fisico = modeloFisico(ed, nivel, offsets);
    const secundarias = new Map((ed.vigas_secundarias ?? []).map((s) => [s.id, s]));

    // Vigas que no forman pórtico diseñable (apoyadas en vigas, voladizos): solo referencia
    fisico.vigas.filter((q) => filtro.vigas && q.tipo === "secundaria").forEach((q) => {
      const s = secundarias.get(q.id);
      gVigas.append("polygon").attr("points", q.poligono.map(P).join(" "))
        .attr("fill", "var(--sb-slab)").attr("stroke", "var(--sb-beam-stroke)").attr("stroke-width", 0.6)
        .attr("stroke-dasharray", "4 2").attr("vector-effect", "non-scaling-stroke")
        .append("title").text(`${q.label} · ${q.seccion} — no se diseña${s ? ` (${s.motivo})` : ""}`);
    });

    const vigas = ed.vigas.filter((v) => filtro.vigas && v.nivel === nivel);
    vigas.forEach((v) => {
      const w = v.b / 100;
      // Eje típico de otro pórtico (vigas): se diseña con él; en gris y sin elegirse
      const rep = modo === "vigas" ? representanteViga(ed, v, gruposPisos, gruposEjes, config) : v.id_viga;
      // Una pieza por tramo (o más, si otra viga la interrumpe), de cara a cara de lo que la recibe
      fisico.vigas.filter((q) => q.tipo === "portico" && q.id === v.id_viga).forEach((q) => {
        if (rep !== v.id_viga) {
          gVigas.append("polygon").attr("points", q.poligono.map(P).join(" ")).attr("vector-effect", "non-scaling-stroke")
            .attr("fill", "var(--sb-slab)").attr("stroke", "var(--sb-text-dim)").attr("stroke-width", 0.8)
            .append("title").text(`${v.label}: eje típico, se diseña con ${vigaDe(ed, rep)?.label ?? rep}`);
          return;
        }
        const pol = gVigas.append("polygon").attr("points", q.poligono.map(P).join(" ")).attr("data-viga", v.id_viga)
          .attr("vector-effect", "non-scaling-stroke");
        if (modo !== "vigas") return;
        pol.style("cursor", "pointer")
          .on("mouseenter", () => setHover(v.id_viga)).on("mouseleave", () => setHover(null))
          // Clic: detallado (se difiere para distinguirlo del doble clic, que abre la elevación del eje)
          .on("click", () => {
            window.clearTimeout(clicPendiente.current);
            clicPendiente.current = window.setTimeout(() => void seleccionar(v.id_viga), 230);
          })
          .on("dblclick", (ev: MouseEvent) => { ev.stopPropagation(); window.clearTimeout(clicPendiente.current); abrirElevacion(v.id_viga); })
          .append("title").text(`${v.label} (${seccionTxt(q.b, q.h)})`);
      });
      if (vis.nombres) {
        // Cada tramo con el nombre de su sección en ETABS (como las plantas de losas y cimentación); un modelo importado
        // sin él, «V (.30x.60)» con las medidas del tramo
        tramosEnPlanta(v).forEach((tp) => {
          const t = v.viga.tramos[tp.idx];
          const nombre = v.secciones?.[tp.idx] || `V (${seccionTxt(t.b / 100, t.h / 100)})`;
          if (nombre.length * TXT_NOMBRE_VIGA * 0.6 > tp.L) return;                 // no cabe en el tramo
          const [tx, ty] = puntoViga(v, tp.s0 + tp.L / 2, -(w / 2 + 0.22));
          gTxt.append("text").attr("font-size", TXT_NOMBRE_VIGA * K).attr("fill", "var(--sb-text-dim)").attr("text-anchor", "middle")
            .attr("pointer-events", "none")
            .attr("transform", `translate(${X(tx)},${Y(ty)}) rotate(${v.direccion === "Y" ? -90 : 0})`)
            .text(nombre);
        });
      }
    });

    // Fuerza que se rotula en columnas y muros cuando se diseñan (M33 y V22 en vigas van como diagrama)
    const claveEl: ClaveFuerza | null = modo === "vigas" ? null : claveFuerzaVista(vis);
    const colorValor = (val: number) => (val < 0 ? "var(--sb-mom-neg)" : "var(--sb-mom-pos)");

    if (modo === "vigas" && (vis.m33 || vis.v22)) {
      const campo = vis.v22 && !vis.m33 ? "V" : "M";
      let maxAbs = 1;
      vigas.forEach((v) => v.viga.tramos.forEach((t) => {
        (campo === "M" ? [...t.Mmax, ...t.Mmin] : [...t.Vmax, ...t.Vmin]).forEach((q) => { maxAbs = Math.max(maxAbs, Math.abs(q)); });
      }));
      const escala = 1.25 / maxAbs;
      vigas.forEach((v) => diagrama(gDiag, v, campo, escala, true));
    }

    // Columna seleccionada: se arrastra y se alinea con caras y ejes (desplazamiento gráfico para planos, no cambia el diseño).
    // Sin seleccionar, el arrastre sigue siendo el paneo de la vista. Alt mientras se arrastra: movimiento libre.
    const gGuias = raiz.append("g").attr("pointer-events", "none");
    const arrastreColumna = (c: Columna) => {
      let px = 0, py = 0;
      let res: ResultadoAlineacion = { dx: 0, dy: 0, guias: [] };
      let lineas: LineaGuia[] = [];
      const caja = cajaColumna(columnaFisica(c, off(c.id)));
      return d3.drag<SVGPolygonElement, unknown>().clickDistance(3)
        .filter((ev: MouseEvent) => ev.button === 0 && useBeamStore.getState().columnaMovil === c.id)
        .on("start", function () {
          px = py = 0;
          lineas = lineasDeAlineacion(ed, nivel, c.id, offsets);
          d3.select(this).style("cursor", "grabbing").attr("fill-opacity", 0.6);
        })
        .on("drag", function (ev) {
          px += ev.dx;
          py += ev.dy;
          const px1 = 1 / (K * (transformRef.current?.k ?? 1));      // m por píxel de pantalla
          res = ev.sourceEvent?.altKey ? { dx: px / K, dy: -py / K, guias: [] } : alinear(caja, px / K, -py / K, lineas, 8 * px1, 3 * px1);
          d3.select(this).attr("transform", `translate(${res.dx * K},${-res.dy * K})`);
          gGuias.selectAll("*").remove();
          res.guias.forEach((g) => {
            const [a, b]: [number, number][] = g.eje === "x" ? [[g.valor, e.y0 - m], [g.valor, e.y1 + m]] : [[e.x0 - m, g.valor], [e.x1 + m, g.valor]];
            gGuias.append("line").attr("x1", X(a[0])).attr("y1", Y(a[1])).attr("x2", X(b[0])).attr("y2", Y(b[1]))
              .attr("stroke", "var(--sb-select)").attr("stroke-width", 1).attr("stroke-dasharray", "6 3").attr("vector-effect", "non-scaling-stroke");
            gGuias.append("text").attr("x", X(a[0]) + 3).attr("y", Y(a[1]) - 3).attr("font-size", 0.15 * K).attr("fill", "var(--sb-select)").text(g.etiqueta);
          });
          gGuias.append("text").attr("x", X(caja.x1 + res.dx) + 4).attr("y", Y(caja.y1 + res.dy) - 4).attr("font-size", 0.15 * K).attr("fill", "var(--sb-select)")
            .text(`Δx ${res.dx.toFixed(3)}  Δy ${res.dy.toFixed(3)} m`);
        })
        .on("end", function () {
          gGuias.selectAll("*").remove();
          d3.select(this).style("cursor", "move").attr("fill-opacity", 1).attr("transform", null);
          // Menos de 3 px de pantalla es un clic; el desplazamiento en sí puede ser de milímetros
          if (Math.hypot(px, py) * (transformRef.current?.k ?? 1) > 3 && Math.hypot(res.dx, res.dy) > 1e-6) moverColumna(c.id, res.dx, res.dy, res.guias.map((g) => g.etiqueta).join(" · "));
        });
    };
    const off = (id: string) => offsets[id] ?? { dx: 0, dy: 0 };
    /** Apoyo movido o bajo el cursor: celeste translúcido con borde azul. */
    const estiloApoyo = (sel: d3.Selection<SVGPolygonElement, unknown, null, undefined>, movido: boolean,
                         fill: string, stroke: string, opacidad: number) => {
      const resaltar = (on: boolean) => sel
        .attr("fill", on ? "rgba(14, 165, 233, 0.25)" : fill).attr("fill-opacity", on ? 1 : opacidad)
        .attr("stroke", on ? "var(--sb-select)" : stroke).attr("stroke-width", on ? 1.4 : 1);
      resaltar(movido);
      sel.on("mouseenter", () => resaltar(true)).on("mouseleave", () => resaltar(movido));
      return sel;
    };

    const rotulos = new Set<string>();
    // Muros unidos como el extruido de ETABS: cada uno se rellena con su contorno cortado en los encuentros y el borde
    // exterior del conjunto se traza una vez, sin las líneas internas de las esquinas
    const murosNivel = ed.placas.filter((p) => filtro.muros && deNivel(p, nivel));
    const unidos = fisico.muros;
    // Albañilería o concreto por muro: su material o la dirección declarada en el sistema (lib/sistemaProyecto.ts)
    const sistemas = useBeamStore.getState().config;
    const claseDe = (p: (typeof murosNivel)[number]) => (muroComoAlbanileria(p, sistemas, colorArea) ? "alb" : "conc");
    // Los paños de un mismo pier (L, T, C, H) son un solo muro: se seleccionan y resaltan juntos
    const pierDe = clavesPier(ed.placas);
    // El relleno de los muros, una sola figura por material (como la planta de losas, cimentación y el plano): sin las
    // costuras ni diagonales de los encuentros de una L, T o C. Encima, cada paño transparente para resaltarlo y elegirlo.
    (["alb", "conc"] as const).forEach((clase) => {
      const cs = murosNivel.filter((p) => claseDe(p) === clase).map((p) => unidos.contornos.get(p.id) ?? rectSegmento(p.x1, p.y1, p.x2, p.y2, p.espesor));
      if (cs.length) gApoyos.append("path").attr("d", trazoMurosUnidos(cs as [number, number][][], P)).attr("fill-rule", "nonzero")
        .attr("fill", `var(--sb-wall-${clase})`).attr("fill-opacity", 0.92).attr("stroke", "none").attr("pointer-events", "none");
    });
    const RESALTE = "rgba(14, 165, 233, 0.25)";
    const resaltarPier = (clave: string, on: boolean) => gApoyos.selectAll<SVGPolygonElement, unknown>(`polygon[data-pier="${clave}"]`)
      .attr("fill", on ? RESALTE : "transparent").attr("stroke", on ? "var(--sb-select)" : "none").attr("stroke-width", on ? 1.4 : 1);
    murosNivel.forEach((p) => {
      const contorno = unidos.contornos.get(p.id) ?? rectSegmento(p.x1, p.y1, p.x2, p.y2, p.espesor);
      const clave = pierDe.get(p.id) ?? `placa:${p.id}`;
      const piezas = murosNivel.filter((q) => pierDe.get(q.id) === clave).length;
      const pol = gApoyos.append("polygon").attr("points", contorno.map(P).join(" "))
        .attr("vector-effect", "non-scaling-stroke").attr("data-pier", clave);
      const enDiseno = placaEnModo(p, modo);
      if (enDiseno) pol.style("cursor", "pointer").on("click", () => seleccionarElemento(clave));
      const activo = elementoActivo === clave;
      pol.attr("fill", activo ? RESALTE : "transparent")
        .attr("stroke", activo ? "var(--sb-select)" : "none").attr("stroke-width", activo ? 1.4 : 1)
        .on("mouseenter", () => resaltarPier(clave, true)).on("mouseleave", () => resaltarPier(clave, elementoActivo === clave))
        .append("title").text(`${p.label}${piezas > 1 ? ` (pier de ${piezas} paños)` : ""}${p.seccion ? ` · ${p.seccion}` : ""} · e = ${p.espesor.toFixed(2)} m${enDiseno ? " — clic: seleccionar el muro completo" : ""}`);
      // Un rótulo por pier (los muros de ETABS vienen en paneles)
      if ((vis.nombres || (claveEl && enDiseno && p.fuerzas)) && !rotulos.has(p.label)) {
        rotulos.add(p.label);
        const vertical = Math.abs(p.x2 - p.x1) < Math.abs(p.y2 - p.y1);
        // Pegado a la cara del muro como el de las columnas (5 cm), creciendo hacia afuera: cada texto se escala desde su
        // propio punto, así al alejar el zoom no se separa del muro ni cae sobre las cotas de los ejes
        const sep = p.espesor / 2 + 0.05;
        const [cx, cy] = [(p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2];
        const texto = (x: number, y: number, base: number, haciaAfuera: boolean) => gTxt.append("g").attr("data-ancla", `${X(x)},${Y(y)},${base}`)
          .append("text").attr("text-anchor", "middle").attr("font-size", base).attr("pointer-events", "none")
          .attr("dominant-baseline", haciaAfuera ? "auto" : "hanging")
          .attr("transform", `translate(${X(x)},${Y(y)}) rotate(${vertical ? -90 : 0})`);
        if (vis.nombres) {
          // Horizontal: bajo el muro, como el de las vigas (lejos de las cotas de los ejes); vertical: a su derecha. En los
          // dos casos las letras cuelgan hacia afuera del muro
          const [tx, ty] = vertical ? [cx + sep, cy] : [cx, cy - sep];
          texto(tx, ty, TXT_NOMBRE_VIGA * K, false).attr("fill", "var(--sb-text-dim)").text(p.label);
        }
        if (claveEl && enDiseno && p.fuerzas?.[`${claveEl}_max`]?.length) {
          const val = valorFuerza(p.fuerzas, claveEl);
          const [qx, qy] = vertical ? [cx - sep, cy] : [cx, cy + sep];
          texto(qx, qy, 0.14 * K, true).attr("fill", colorValor(val)).text(`${claveEl} ${fmt2(val)}`);
        }
      }
    });
    if (murosNivel.length && unidos.bordes.length) {
      // Cada borde con el color de su muro: el del eje más cercano a su punto medio
      const deBorde = ([a, b]: (typeof unidos.bordes)[number]) => {
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const dist = (p: (typeof murosNivel)[number]) => {
          const dx = p.x2 - p.x1, dy = p.y2 - p.y1, l2 = dx * dx + dy * dy || 1;
          const u = Math.max(0, Math.min(1, ((m[0] - p.x1) * dx + (m[1] - p.y1) * dy) / l2));
          return Math.hypot(m[0] - p.x1 - u * dx, m[1] - p.y1 - u * dy);
        };
        return claseDe(murosNivel.reduce((q, p) => (dist(p) < dist(q) ? p : q)));
      };
      (["alb", "conc"] as const).forEach((clase) => {
        const tramos = unidos.bordes.filter((s) => deBorde(s) === clase);
        if (tramos.length) gApoyos.append("path").attr("d", tramos.map(([a, b]) => `M${P(a)}L${P(b)}`).join(""))
          .attr("fill", "none").attr("stroke", `var(--sb-wall-${clase}-stroke)`).attr("stroke-width", 1)
          .attr("vector-effect", "non-scaling-stroke").attr("pointer-events", "none");
      });
    }
    ed.columnas.filter((c) => filtro.columnas && deNivel(c, nivel)).forEach((c) => {
      const o = off(c.id);
      const huella = huellaColumna(columnaFisica(c, o));
      const pol = gApoyos.append("polygon").attr("points", huella.map(P).join(" ")).attr("data-columna", c.id)
        .attr("vector-effect", "non-scaling-stroke");
      const movil = modo === "vigas" && columnaMovil === c.id;
      if (modo === "columnas") pol.style("cursor", "pointer").on("click", () => seleccionarElemento(`columna:${c.id}`));
      else if (modo === "vigas") pol.style("cursor", movil ? "move" : "pointer").on("click", () => alternarColumnaMovil(c.id));
      // Estado del diseño de columnas, solo en ese modo: activa en celeste, las que no cumplen en rojo translúcido
      const rc = modo === "columnas" ? resumenCol[c.id] : undefined;
      const activaCol = modo === "columnas" && c.id === colActiva;
      const estadoCol = rc ? estadoEfectivo(rc) : "cumple";
      const faltaTransversal = estadoCol === "falta_transversal", noCumpleCol = estadoCol === "no_cumple";
      const fill = activaCol ? "rgba(14, 165, 233, 0.45)" : faltaTransversal ? "rgba(234, 138, 0, 0.35)" : noCumpleCol ? "var(--sb-beam-fail-fill)" : "var(--sb-col-fill)";
      const stroke = activaCol ? "var(--sb-select)" : faltaTransversal ? "var(--sb-label-orange)" : noCumpleCol ? "var(--sb-fail)" : "var(--sb-col-stroke)";
      estiloApoyo(pol, movil || !!(o.dx || o.dy) || elementoActivo === `columna:${c.id}`, fill, stroke, 1);
      if (movil) pol.attr("stroke", "var(--sb-select)").attr("stroke-width", 2.2).on("mouseleave", null).call(arrastreColumna(c));
      else if (modo === "vigas") pol.call(arrastreColumna(c));
      pol.append("title").text(`${fichaColumna(c)}${rc ? `\n${rc.texto_acero} · D/C ${rc.dc_max.toFixed(2)} · ${estadoColumna(rc).texto}` : ""}\n(${movil ? "arrastre para moverla y alinearla (Alt: libre) · clic: soltar la selección" : modo === "vigas" ? "clic: seleccionar para moverla" : modo === "columnas" ? "clic: diseñar la columna" : ""})`);
      const xMax = Math.max(...huella.map((q) => q[0])), yMax = Math.max(...huella.map((q) => q[1]));
      // Nombre, lápiz y fuerza crecen juntos desde la esquina de la columna: no se tapan entre sí
      const gRot = gTxt.append("g").attr("data-ancla", `${X(xMax)},${Y(yMax)},${TXT_NOMBRE * K}`);
      if (vis.nombres) {
        gRot.append("text").attr("x", X(xMax + 0.06)).attr("y", Y(yMax + 0.04)).attr("font-size", TXT_NOMBRE * K)
          .attr("fill", "var(--sb-text-dim)").attr("pointer-events", "none").text(c.seccion || c.label);   // nombre de la sección, no la etiqueta del frame
      }
      if (modo === "columnas" && edicionesCol[rc?.grupo_armado ?? c.id]) {
        marcaEdicion(gRot, X(xMax + 0.14), Y(yMax + 0.26), 0.2 * K, `${c.label}: tiene cambios manuales`);
      }
      if (claveEl && modo === "columnas" && c.fuerzas?.[`${claveEl}_max`]?.length) {
        const val = valorFuerza(c.fuerzas, claveEl);
        gRot.append("text").attr("x", X(xMax + 0.06)).attr("y", Y(yMax - 0.2)).attr("font-size", 0.14 * K)
          .attr("fill", colorValor(val)).attr("pointer-events", "none").text(`${claveEl} ${fmt2(val)}`);
      }
    });

    const clave = `${ed.nombre}|${nivel}`;
    if (zoomRef.current && ajustadoPara.current !== clave) {
      ajustadoPara.current = clave;
      const wM = (e.x1 - e.x0 + 2 * m + 2.2) * K;
      const hM = (e.y1 - e.y0 + 2 * m + 2.2) * K;
      const k = Math.min(width / wM, height / hM) * 0.95;
      const cx = X((e.x0 + e.x1) / 2 - 0.4), cy = Y((e.y0 + e.y1) / 2 + 0.3);
      const t = d3.zoomIdentity.translate(width / 2 - cx * k, height / 2 - cy * k).scale(k);
      sel.call(zoomRef.current.transform, t);
    } else if (transformRef.current) {
      raiz.attr("transform", transformRef.current.toString());
    }
    ajustarAnotaciones(raiz.node(), transformRef.current?.k ?? 1, visualizacion);
  };

  /** Qué falla de cada pórtico (por diseño base o tras edición manual); `sinDetalle` si solo se conoce el resumen de
   *  «Diseñar todo». Se calcula al cambiar el diseño o las ediciones, no al mover el mouse. */
  const fallasPorViga = useMemo(() => {
    const mapa = new Map<string, { lista: FallaViga[]; sinDetalle: boolean }>();
    if (!ed || modo !== "vigas") return mapa;
    for (const v of ed.vigas) {
      const id = v.id_viga;
      if (mapa.has(id)) continue;
      const pl = disenos[id];
      if (pl) {
        const { fallas } = analisisViga(pl, ediciones[id], edicionesEstribos[id], sistemaDeViga(config, ed, vigaDe(ed, id)));
        mapa.set(id, { lista: fallas.filter((f) => !f.id || !ignoradas[id]?.includes(f.id)), sinDetalle: false });
      } else mapa.set(id, { lista: [], sinDetalle: Boolean(resumen[id] && !resumen[id].aprobado) });
    }
    return mapa;
  }, [ed, modo, disenos, ediciones, edicionesEstribos, ignoradas, resumen, config]);
  const fallasViga = (id: string) => fallasPorViga.get(id) ?? { lista: [] as FallaViga[], sinDetalle: false };

  /** Relleno y borde de una viga según hover, activa y fallas. */
  const colorear = (poly: SVGPolygonElement, id: string) => {
    const enVigas = modo === "vigas";
    const esHover = enVigas && hover === id, esActiva = enVigas && activa === id;
    const { lista, sinDetalle } = enVigas ? fallasViga(id) : { lista: [] as FallaViga[], sinDetalle: false };
    const falla = sinDetalle || lista.length > 0;
    d3.select(poly)
      .attr("fill", esHover ? "var(--sb-hover)" : esActiva ? "var(--sb-select)" : falla ? "var(--sb-beam-fail-fill)" : "var(--sb-beam-fill)")
      .attr("fill-opacity", esHover || esActiva ? 0.55 : 1)
      .attr("stroke", falla ? "var(--sb-fail)" : esHover ? "var(--sb-hover)" : esActiva ? "var(--sb-select)" : "var(--sb-beam-stroke)")
      .attr("stroke-width", esHover || esActiva || falla ? 1.6 : 0.8);
  };

  /** Al mover el mouse o cambiar la viga activa solo se recolorean la viga anterior y la nueva. */
  const previoSel = useRef<{ hover: string | null; activa: string | null }>({ hover: null, activa: null });
  const estilizarSeleccion = () => {
    if (!svgRef.current) return;
    const ids = new Set([previoSel.current.hover, previoSel.current.activa, hover, activa].filter((q): q is string => !!q));
    previoSel.current = { hover, activa };
    ids.forEach((id) => d3.select(svgRef.current!).selectAll<SVGPolygonElement, unknown>(`polygon[data-viga="${CSS.escape(id)}"]`)
      .each(function () { colorear(this, id); }));
  };

  /** Estilo de las vigas (hover / activa / no verifica + insignia «!») actualizado en sitio. */
  const estilizar = () => {
    if (!svgRef.current || !ed) return;
    const sel = d3.select(svgRef.current);
    const raiz = sel.select<SVGGElement>("g.raiz");
    if (raiz.empty()) return;
    let gAlertas = raiz.select<SVGGElement>("g.alertas-falla");
    if (gAlertas.empty()) gAlertas = raiz.append("g").attr("class", "alertas-falla");
    gAlertas.selectAll("*").remove();

    sel.selectAll<SVGPolygonElement, unknown>("polygon[data-viga]").each(function () {
      const id = this.getAttribute("data-viga")!;
      // Fuera del diseño de vigas, las vigas son solo geometría: sin selección ni alertas
      const enVigas = modo === "vigas";
      const { lista, sinDetalle } = enVigas ? fallasViga(id) : { lista: [] as FallaViga[], sinDetalle: false };
      const falla = sinDetalle || lista.length > 0;
      colorear(this, id);

      // Lápiz: el pórtico tiene cambios manuales
      if (enVigas && (Object.keys(ediciones[id] ?? {}).length || Object.keys(edicionesEstribos[id] ?? {}).length)) {
        const v = ed.vigas.find((q) => q.id_viga === id);
        if (v && v.nivel === nivel) {
          const [mx, my] = puntoViga(v, Math.hypot(v.x2 - v.x1, v.y2 - v.y1) * 0.2);
          marcaEdicion(gAlertas, X(mx), Y(my), 0.2 * K, `${v.label}: tiene cambios manuales`);
        }
      }

      if (falla) {
        const v = ed.vigas.find((q) => q.id_viga === id);
        if (v && v.nivel === nivel) {
          const tps = tramosEnPlanta(v);
          // Una insignia donde está el problema (tramo o apoyo), con el motivo al pasar el cursor
          const puntos = new Map<string, { p: [number, number]; textos: string[] }>();
          const anotar = (clave: string, p: [number, number], texto: string) => {
            const q = puntos.get(clave) ?? { p, textos: [] };
            q.textos.push(texto);
            puntos.set(clave, q);
          };
          const centroViga = puntoViga(v, Math.hypot(v.x2 - v.x1, v.y2 - v.y1) * 0.5);
          lista.forEach((f) => {
            const tp = f.tramoIdx !== null ? tps[f.tramoIdx] : undefined;
            if (tp) anotar(`t${tp.idx}`, puntoViga(v, tp.s0 + tp.L * 0.5), f.texto);
            else if (f.apoyoIdx !== null && tps.length) {
              const dim = v.viga.apoyos[f.apoyoIdx].dimension_paralela;
              const s = f.apoyoIdx === 0 ? tps[0].s0 - dim / 2 : tps[f.apoyoIdx - 1].s0 + tps[f.apoyoIdx - 1].L + dim / 2;
              anotar(`a${f.apoyoIdx}`, puntoViga(v, s), f.texto);
            } else anotar("viga", centroViga, f.texto);
          });
          if (sinDetalle) anotar("viga", centroViga, `${resumen[id].fallan ?? "Algunas"} verificaciones no cumplen. Clic para ver el detalle.`);
          puntos.forEach(({ p: [cx, cy], textos }) => {
            const gB = gAlertas.append("g").attr("transform", `translate(${X(cx)},${Y(cy)})`).attr("data-sin-escala", "").style("cursor", "pointer")
              .on("click", () => void seleccionar(id));
            gB.append("title").text(`${v.label}: no verifica\n${textos.join("\n")}\n\nClic: abrir el detallado`);
            gB.append("circle").attr("r", 0.145 * K).attr("fill", "var(--sb-fail)").attr("stroke", "#ffffff")
              .attr("stroke-width", 0.8).attr("vector-effect", "non-scaling-stroke");
            gB.append("text").attr("y", 0.01 * K).attr("dy", "0.34em").attr("text-anchor", "middle")
              .attr("font-size", 0.19 * K).attr("font-weight", "700").attr("fill", "#ffffff").text("!");
          });
        }
      }
    });
  };

  dibujarRef.current = () => { dibujar(); estilizar(); previoSel.current = { hover, activa }; };
  useEffect(() => { dibujar(); estilizar(); previoSel.current = { hover, activa }; }, [ed, nivel, vis, offsets, colorArea, sistemas, filtro, modo, elementoActivo, columnaMovil, resumenCol, colActiva, ignoradasCol, edicionesCol, visualizacion, gruposPisos, gruposEjes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { estilizar(); previoSel.current = { hover, activa }; }, [fallasPorViga]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(estilizarSeleccion, [hover, activa]); // eslint-disable-line react-hooks/exhaustive-deps

  const elementos = NOMBRE_MODO[modo].charAt(0).toUpperCase() + NOMBRE_MODO[modo].slice(1);
  const cf = claveFuerzaVista(vis);
  const leyenda = modo === "vigas" && !vis.p ? (vis.v22 && !vis.m33 ? `${elementos}: fuerza cortante V2-2 - envolvente de diseño (tonf)`
    : vis.m33 ? `${elementos}: momento flector M3-3 - envolvente de diseño (tonf-m)` : null)
    : !cf ? null : cf === "P" ? `${elementos}: P máx. compresión (tonf)` : `${elementos}: ${NOMBRE_FUERZA[cf]} - envolvente de diseño (${cf.startsWith("M") ? "tonf-m" : "tonf"})`;
  return (
    <div className="absolute inset-0 flex flex-col bg-[var(--sb-bg)]">
      <div className="relative min-h-0 flex-1">
        <svg ref={svgRef} className="sb-anot relative h-full w-full" />
        {leyenda && (
          <div className="absolute bottom-2 left-1.5 rounded-[2px] border border-[var(--sb-border-strong)] bg-[var(--sb-bg)] px-1 text-[9.5px]">
            {leyenda}
          </div>
        )}
        {!ed && <div className="absolute inset-0 flex items-center justify-center text-[var(--sb-text-dim)]">Cargando modelo…</div>}
      </div>
      <CintaPlanta />
    </div>
  );
}

/** Cinta de opciones de la planta: alcance por niveles (mover columnas y lo que muestra la 3D). */
function CintaPlanta() {
  const filtro = useBeamStore((s) => s.filtroNiveles);
  const setFiltro = useBeamStore((s) => s.setFiltroNiveles);
  return (
    <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
      <label className="ml-auto flex items-center gap-1">
        Niveles:
        <select className="sb-input h-[18px] w-[120px] px-0.5 text-[10.5px]" value={filtro} onChange={(e) => setFiltro(e.target.value as "solo" | "todos")}>
          <option value="solo">Solo este nivel</option>
          <option value="todos">Todos los niveles</option>
        </select>
      </label>
    </div>
  );
}
