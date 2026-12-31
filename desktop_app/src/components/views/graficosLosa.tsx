// Gráficos de una franja de losa que comparten el panel «Franja» y su memoria de cálculo, con el estilo del detallado
// de vigas (DetalladoView): mismos tamaños de letra, colores de corridas y bastones, rótulos pegados a su barra
// (geometria.ts: ubicarRotulosBarras), cadenas de cotas desde la cara del apoyo, cotas de caras arriba, capacidad como
// línea continua (roja donde no alcanza) y leyenda a la derecha (en la memoria, abajo: los tramos largos usan todo el ancho).
// - armado: elevación de la franja con sus barras; clic en una barra cambia su acero, clic derecho agrega un bastón;
// - momentos: Mu de cara a cara de los apoyos frente a ϕMn del acero colocado (superior e inferior);
// - cortantes: Vu frente a ϕVc, con la sección a d de la cara y los ensanches.
// Cada gráfico es un <g> de w × h dibujado con los colores de la app; en la memoria, con su letra serif y sin título (lo
// lleva su pie de figura).
import { useState, type ReactNode } from "react";
import { COLOR_SECCION } from "../../lib/coloresSeccion";
import {
  anchoTexto, fmt2, formatoCota, ubicarRotulo, ubicarRotulosBarras, type CajaTexto, type LineaBarra, type LugarTexto, type RotuloBarra, type Trazo,
} from "../../lib/geometria";
import { achurado, trayectoAchurado } from "../../lib/patronesAchurado";
import { diagramasDe, type BarraFranja, type ResultadoFranja, type TramoFranja } from "../../types/losaDTO";

const FS = 9;                          // como el detallado de vigas
const DESFASE_GANCHO = 0.05;           // m: el gancho inferior, dentro del superior (como el plano de losas)

export interface PaletaLosa {
  texto: string; tenue: string; fs: number; fuente?: string;
  /** Títulos de los gráficos (en la memoria los lleva el pie de figura). */
  titulos: boolean;
  concreto: string; borde: string; positivo: string; rellenoPositivo: string; negativo: string; rellenoNegativo: string;
  resistente: string; falla: string; corrida: string; baston: string; cota: string; ensanche: string; fondo: string;
  /** Leyenda bajo el gráfico, en una fila (memoria): el dibujo usa todo el ancho. */
  leyendaAbajo?: boolean;
}

/** Diagramas con los mismos colores que los de vigas (DetalladoView: Mu+ y Vu+ azul, Mu− y Vu− rojo, ϕ en pizarra). */
export const PALETA_LOSA_APP: PaletaLosa = {
  texto: "var(--sb-text)", tenue: "var(--sb-text-dim)", fs: FS, titulos: true,
  concreto: COLOR_SECCION.concreto, borde: "var(--sb-concrete-line)", positivo: "var(--sb-mpos-stroke)", rellenoPositivo: "var(--sb-mpos-fill)",
  negativo: "var(--sb-mneg-stroke)", rellenoNegativo: "var(--sb-mneg-fill)", resistente: "var(--sb-phi)", falla: "var(--sb-fail)",
  corrida: "var(--sb-corrida)", baston: "var(--sb-baston)", cota: "var(--sb-cota)", ensanche: "rgba(234,138,26,0.22)", fondo: "var(--sb-bg)",
};

/** La memoria usa los colores del visor (la hoja tiene siempre los del tema claro), con la letra del libro. */
export const PALETA_LOSA_MEMORIA: PaletaLosa = {
  ...PALETA_LOSA_APP, texto: "#111", tenue: "#444", fs: 10, fuente: "serif", titulos: false, fondo: "#fff", leyendaAbajo: true,
};

const MARGEN_IZQ = 70, MARGEN_DER = 96;   // los del detallado de vigas; a la derecha va la leyenda
const MARGEN_MEMORIA = 44;                // a cada lado, con la leyenda abajo
const ALTO_LEYENDA = 16;                  // px bajo el gráfico para la leyenda en una fila

/** Escala horizontal común a los gráficos de una franja: de un extremo al otro (sin la columna de la leyenda si va abajo). */
function ejeX(f: ResultadoFranja, w: number, p?: PaletaLosa) {
  const a = Math.min(f.s0, f.apoyos[0]?.s0 ?? f.s0), b = Math.max(f.s1, f.apoyos[f.apoyos.length - 1]?.s1 ?? f.s1);
  const [izq, der] = p?.leyendaAbajo ? [MARGEN_MEMORIA, MARGEN_MEMORIA] : [MARGEN_IZQ, MARGEN_DER];
  const k = (w - izq - der) / Math.max(b - a, 1e-6);
  return { X: (s: number) => izq + (s - a) * k, a, b, k };
}

/** Título de un gráfico: chico y tenue a la izquierda, como los de vigas. */
function Titulo({ p, y, children }: { p: PaletaLosa; y: number; children: ReactNode }) {
  return p.titulos ? <text x={MARGEN_IZQ - 20} y={y} fontSize={p.fs - 1} fill={p.tenue}>{children}</text> : null;
}

/** Leyenda a la derecha del gráfico, como en vigas; con `leyendaAbajo`, en una fila centrada bajo el dibujo. */
function Leyenda({ p, x, y, items, w, h }: { p: PaletaLosa; x: number; y: number; items: { color: string; texto: string; area?: boolean }[]; w: number; h: number }) {
  if (p.leyendaAbajo) {
    const paso = (t: string) => 26 + anchoTexto(t, p.fs - 1);   // muestra, texto y aire hasta la siguiente
    const total = items.reduce((s, it) => s + paso(it.texto), 0);
    let xi = (w - total) / 2;
    const yi = h - 4;
    return (
      <g>
        {items.map((it, i) => {
          const x0 = xi;
          xi += paso(it.texto);
          return (
            <g key={i}>
              {it.area ? <rect x={x0} y={yi - 7} width={10} height={7} fill={it.color} fillOpacity={0.6} stroke={it.color} />
                : <line x1={x0} y1={yi - 3.5} x2={x0 + 10} y2={yi - 3.5} stroke={it.color} strokeWidth={1.5} />}
              <text x={x0 + 14} y={yi} fontSize={p.fs - 1} fill={p.tenue}>{conSubindice(it.texto)}</text>
            </g>
          );
        })}
      </g>
    );
  }
  return (
    <g>
      {items.map((it, i) => (
        <g key={i}>
          {it.area ? <rect x={x} y={y + i * 11 - 6} width={9} height={7} fill={it.color} fillOpacity={0.6} stroke={it.color} />
            : <line x1={x} y1={y + i * 11 - 2.5} x2={x + 9} y2={y + i * 11 - 2.5} stroke={it.color} strokeWidth={1.5} />}
          <text x={x + 13} y={y + i * 11} fontSize={p.fs - 2} fill={p.tenue}>{conSubindice(it.texto)}</text>
        </g>
      ))}
    </g>
  );
}

/** Cota horizontal como la de vigas (cotaH): línea, topes y su texto arriba o abajo, con halo (las referencias de las
 *  filas de abajo pasan por él). */
function Cota({ x1, x2, y, texto, abajo = false, xTexto, p }: { x1: number; x2: number; y: number; texto: string; abajo?: boolean; xTexto?: number; p: PaletaLosa }) {
  if (x2 - x1 < 4) return null;
  return (
    <g stroke={p.cota} strokeWidth={0.7}>
      <line x1={x1} y1={y} x2={x2} y2={y} />
      {[x1, x2].map((x) => <g key={x}><line x1={x} y1={y - 4} x2={x} y2={y + 4} /><line x1={x - 3} y1={y + 3} x2={x + 3} y2={y - 3} strokeWidth={1} /></g>)}
      <text x={xTexto ?? (x1 + x2) / 2} y={abajo ? y + 10 : y - 3} fontSize={p.fs - 1} textAnchor="middle" fill={p.cota} stroke={p.fondo} strokeWidth={2.6}
            strokeLinejoin="round" paintOrder="stroke">{texto}</text>
    </g>
  );
}

/** Apoyos en un diagrama: el diagrama de la franja es como verla en planta, así que cada viga (o muro) que la recibe es
 *  un rectángulo de cara a cara, cerrado a la altura del diagrama y con el contorno de concreto de vigas; no un muñón
 *  de columna que sigue arriba y abajo con su rotura. */
function Apoyos({ f, X, y0, y1, p }: { f: ResultadoFranja; X: (s: number) => number; y0: number; y1: number; p: PaletaLosa }) {
  return (
    <g>
      {f.apoyos.map((a, i) => (
        <rect key={i} x={X(a.s0)} y={y0} width={Math.max(2, X(a.s1) - X(a.s0))} height={y1 - y0}
              fill={p.concreto} fillOpacity={0.55} stroke={p.borde} strokeWidth={1} />
      ))}
    </g>
  );
}

/** Eje del diagrama: la losa de cara a cara de sus apoyos (y hasta su borde libre en un volado); no cruza los apoyos,
 *  que quedan como rectángulos limpios. */
function EjeDiagrama({ f, X, y, p }: { f: ResultadoFranja; X: (s: number) => number; y: number; p: PaletaLosa }) {
  const [e0, e1] = extremosLosa(f), tramos: [number, number][] = [];
  let desde = e0;
  [...f.apoyos].sort((a, b) => a.s0 - b.s0).forEach((a) => {
    if (a.s0 > desde + 1e-6) tramos.push([desde, Math.min(a.s0, e1)]);
    desde = Math.max(desde, a.s1);
  });
  if (e1 > desde + 1e-6) tramos.push([desde, e1]);
  return <path d={tramos.map(([a, b]) => `M${X(a)},${y}L${X(b)},${y}`).join("")} fill="none" stroke={p.borde} strokeWidth={1} />;
}

/** Extremos de la losa en la elevación: hasta la cara exterior del apoyo extremo, o su borde libre si vuela. */
function extremosLosa(f: ResultadoFranja): [number, number] {
  const a0 = f.apoyos[0], a1 = f.apoyos[f.apoyos.length - 1];
  return [a0 && f.tramos[0]?.tipo !== "volado_izq" ? a0.s0 : f.s0, a1 && f.tramos[f.tramos.length - 1]?.tipo !== "volado_der" ? a1.s1 : f.s1];
}

/** «Mu+» → M con subíndice u y el signo; «ϕMn colocado», «Vu», «ϕVc» igual (tspan dentro de un <text>). */
function conSubindice(t: string): ReactNode {
  const m = /^([φϕ]?)([MV])([ucn])(.*)$/.exec(t);
  if (!m) return t;
  return <>{m[1]}{m[2]}<tspan fontSize="0.75em" dy="2.5">{m[3]}</tspan><tspan dy="-2.5">{m[4]}</tspan></>;
}

const vigueta = (f: ResultadoFranja) => ((f.nervios ?? 1) > 1 ? "doble vigueta" : "vigueta");
const unidadM = (f: ResultadoFranja) => (f.tipo === "aligerada" ? `tonf·m/${vigueta(f)}` : "tonf·m/m");
const unidadV = (f: ResultadoFranja) => (f.tipo === "aligerada" ? `tonf/${vigueta(f)}` : "tonf/m");

/** Valor de una polilínea [x, v] en x (0 fuera de ella). */
const enX = (pts: [number, number][], x: number): number => {
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, v0] = pts[i], [x1, v1] = pts[i + 1];
    if (x >= x0 - 1e-9 && x <= x1 + 1e-9) return x1 - x0 < 1e-9 ? Math.max(v0, v1) : v0 + ((v1 - v0) * (x - x0)) / (x1 - x0);
  }
  return 0;
};

/** Diagrama de un tramo como en vigas (areaDesde): el área de cada signo sin borde y la curva con su trazo, solo donde
 *  tiene ese signo (el eje y las caras ya los dibujan el eje y los apoyos). Con alternancia de carga viva, los positivos
 *  salen del máximo de la envolvente y los negativos del mínimo. */
function DiagramaTramo({ t, max, min, X, Y, y0, p }: { t: TramoFranja; max: number[]; min: number[]; X: (s: number) => number; Y: (m: number) => number; y0: number; p: PaletaLosa }) {
  const n = t.s.length;
  const y = (signo: 1 | -1, i: number) => Y(signo > 0 ? Math.max(0, max[i]) : Math.min(0, min[i]));
  const area = (signo: 1 | -1) => `${X(t.s[0])},${y0} ${t.s.map((s, i) => `${X(s)},${y(signo, i)}`).join(" ")} ${X(t.s[n - 1])},${y0}`;
  const curva = (signo: 1 | -1) => {
    const v = signo > 0 ? max : min;
    let d = "", abierta = false;
    for (let i = 0; i < n - 1; i++) {
      if (signo * v[i] > 1e-9 || signo * v[i + 1] > 1e-9) {
        d += `${abierta ? "" : `M${X(t.s[i])},${y(signo, i)}`}L${X(t.s[i + 1])},${y(signo, i + 1)}`;
        abierta = true;
      } else abierta = false;
    }
    return d;
  };
  return (
    <g>
      <polygon points={area(1)} fill={p.rellenoPositivo} stroke="none" />
      <polygon points={area(-1)} fill={p.rellenoNegativo} stroke="none" />
      <path d={curva(1)} fill="none" stroke={p.positivo} strokeWidth={1.2} strokeLinejoin="round" />
      <path d={curva(-1)} fill="none" stroke={p.negativo} strokeWidth={1.2} strokeLinejoin="round" />
    </g>
  );
}

/** Valor de un diagrama por colocar: se prueba cada lugar en orden hasta uno que no toque curvas ni textos (como
 *  colocarValores de vigas). */
interface ValorDiagrama { t: string; color: string; lugares: LugarTexto[] }

/** Lugares de un valor en la cara de un apoyo (px, py): hacia el tramo (`desde` 1 desde la cara izquierda, −1 desde la
 *  derecha), con 6 px de aire para no tocar el borde del apoyo. Encima de una línea la base va 5 px arriba (no 4 como
 *  en vigas): con la letra algo mayor de losas y de la memoria, la caja del texto no toca la línea. */
const lugaresExtremo = (px: number, py: number, desde: 1 | -1, arribaPrimero: boolean): LugarTexto[] => {
  const ys = arribaPrimero ? [py - 5, py + 11, py - 14, py + 20] : [py + 11, py - 5, py + 20, py - 14];
  return [6, 18, 34].flatMap((dx) => ys.map((y) => ({ x: px + desde * dx, y, anchor: desde > 0 ? "start" as const : "end" as const })));
};

/** Lugares de un valor del interior de un tramo [xa, xb] (px): encima o debajo y algo corrido, sin salir del tramo.
 *  `hondo`: el valor va dentro de su área (Mu+ del tramo); antes de pasar al otro lado de la curva se prueba más
 *  adentro, para que quede del mismo lado en la memoria y en el visor aunque el trazo roce el primer lugar. */
const lugaresMedio = (px: number, py: number, arribaPrimero: boolean, xa: number, xb: number, ancho: number, hondo = false): LugarTexto[] => {
  const ys = hondo ? (arribaPrimero ? [py - 5, py - 14, py - 24, py + 11, py + 20] : [py + 11, py + 20, py + 30, py - 5, py - 14])
    : arribaPrimero ? [py - 5, py + 11, py - 14, py + 20] : [py + 11, py - 5, py + 20, py - 14];
  const m = ancho / 2 + 3, dentro = (x: number) => Math.min(Math.max(x, xa + m), Math.max(xa + m, xb - m));
  return [0, -28, 28, -56, 56].flatMap((dx) => ys.map((y) => ({ x: dentro(px + dx), y, anchor: "middle" as const })));
};

/** Escribe los valores sin tapar curvas, bordes de apoyos ni otros textos; un halo del fondo los separa de lo cercano. */
function Valores({ valores, trazos, p }: { valores: ValorDiagrama[]; trazos: Trazo[]; p: PaletaLosa }) {
  const ocupadas: CajaTexto[] = [], fs = p.fs - 1;
  return (
    <g pointerEvents="none">
      {valores.map((v, i) => {
        const l = ubicarRotulo(v.lugares, anchoTexto(v.t, fs), fs, trazos, ocupadas);
        return <text key={i} x={l.x} y={l.y} fontSize={fs} textAnchor={l.anchor} fill={v.color} stroke={p.fondo} strokeWidth={2.6}
                     strokeLinejoin="round" paintOrder="stroke">{v.t}</text>;
      })}
    </g>
  );
}

/** Bordes de los apoyos y eje de un diagrama como trazos: los valores no los cruzan. */
const trazosApoyos = (f: ResultadoFranja, X: (s: number) => number, y0: number, y1: number, yEje: number): Trazo[] => [
  ...f.apoyos.flatMap((a) => [X(a.s0), X(a.s1)].map((x): Trazo => [[x, y0], [x, y1]])),
  [[X(extremosLosa(f)[0]), yEje], [X(extremosLosa(f)[1]), yEje]],
];

/** Límite de un diagrama con aire (≈ 15 % sobre el mayor valor) y en un valor redondo. */
const redondo = (m: number) => { const paso = 10 ** Math.floor(Math.log10(m * 1.15)) / 2; return Math.ceil((m * 1.15) / paso) * paso; };

/** Mu de cara a cara de los apoyos (positivo hacia abajo, del lado en tracción) y ϕMn del acero colocado. */
export function GraficoMomentos({ f, w, h, p = PALETA_LOSA_APP, unidad }: { f: ResultadoFranja; w: number; h: number; p?: PaletaLosa; unidad?: string }) {
  const { X } = ejeX(f, w, p);
  const vals = [...f.tramos.flatMap((t) => [...diagramasDe(t).Mmax, ...diagramasDe(t).Mmin, ...t.capacidad.inf.map((c) => c[1]), ...t.capacidad.sup.map((c) => -c[1])])];
  // Aire sobre el mayor de Mu y ϕMn: la línea del ϕMn colocado se ve entera y los rótulos de Mu no quedan sobre ella ni
  // contra el borde
  const mPos = redondo(Math.max(0.05, ...vals)), mNeg = redondo(Math.max(0.05, ...vals.map((v) => -v)));
  const top = (p.titulos ? 22 : 8) + 6, bot = 16 + (p.leyendaAbajo ? ALTO_LEYENDA : 0);
  const y0 = top + (h - top - bot) * (mNeg / (mPos + mNeg)), kM = (h - top - bot) / (mPos + mNeg);
  const Y = (m: number) => y0 + m * kM;
  // ϕMn continua: roja en los tramos donde no alcanza al Mu de su signo; una polilínea por color, como curvaCapacidad
  // de vigas (sin quiebres sueltos en las uniones al acercar)
  const capacidad = (t: TramoFranja, cara: "inf" | "sup") => {
    const sg = cara === "inf" ? 1 : -1, mu = cara === "inf" ? diagramasDe(t).Mmax : diagramasDe(t).Mmin, pts = t.capacidad[cara], trazos: { color: string; d: string }[] = [];
    pts.slice(0, -1).forEach(([x0, c0], i) => {
      const [x1, c1] = pts[i + 1];
      const falta = t.s.some((s, j) => s >= x0 - 1e-9 && s <= x1 + 1e-9 && sg * mu[j] > enX(pts, s) + 1e-3);
      const color = falta ? p.falla : p.resistente, u = trazos[trazos.length - 1];
      if (u?.color === color) u.d += `L${X(x1)},${Y(sg * c1)}`;
      else trazos.push({ color, d: `M${X(x0)},${Y(sg * c0)}L${X(x1)},${Y(sg * c1)}` });
    });
    return trazos.map((q, i) => <path key={i} d={q.d} fill="none" stroke={q.color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />);
  };
  // Apoyo extremo donde rige el momento mínimo (wu·ln²/24): no está en el diagrama; se marca un poco dentro del tramo
  // para no montarse sobre el contorno del apoyo
  const minimos = f.tramos.flatMap((t) => (["izq", "der"] as const).flatMap((clave) => {
    const q = t.flexion[clave], mu = diagramasDe(t).Mmin, m = clave === "izq" ? mu[0] : mu[mu.length - 1];
    return q && q.mu <= Math.min(0, m) - 0.01 ? [{ k: `${t.k}${clave}`, x: X(q.x) + (clave === "izq" ? 2 : -2), m, mu: q.mu }] : [];
  }));
  // Valores como en vigas: Mu en cada sección de diseño (en las caras, hacia el tramo) y ϕMn de cada cara al centro de la
  // luz, en pizarra (rojo si no alcanza); ninguno cruza las curvas ni los bordes de los apoyos
  const trazosM: Trazo[] = [
    ...trazosApoyos(f, X, Y(-mNeg), Y(mPos), y0),
    ...f.tramos.flatMap((t): Trazo[] => [
      ...[diagramasDe(t).Mmax, ...(t.env ? [t.env.Mmin] : [])].map((v) => t.s.map((s, i): [number, number] => [X(s), Y(v[i])])),
      t.capacidad.inf.map(([s, c]): [number, number] => [X(s), Y(c)]),
      t.capacidad.sup.map(([s, c]): [number, number] => [X(s), Y(-c)]),
    ]),
    ...minimos.map(({ x, m, mu }): Trazo => [[x - 4, Y(mu)], [x + 4, Y(mu)], [x, Y(mu)], [x, Y(Math.min(0, m))]]),
  ];
  // El valor del momento mínimo va siempre junto a su marca: a la altura del tope, debajo o encima de él. No se aleja
  // aunque roce el escalón de ϕMn (lejos parecería rotular esa línea): entre lugares que chocan, gana el primero
  const lugaresMinimo = (px: number, py: number, desde: 1 | -1): LugarTexto[] => {
    const anchor = desde > 0 ? "start" as const : "end" as const;
    return [
      { x: px + desde * 7, y: py + 3.5, anchor }, { x: px + desde * 4, y: py + 13, anchor }, { x: px + desde * 7, y: py + 11.5, anchor },
      { x: px + desde * 2, y: py - 6, anchor },
    ];
  };
  const valoresM: ValorDiagrama[] = f.tramos.flatMap((t, it) => {
    const xa = X(t.a), xb = X(t.b), out: ValorDiagrama[] = [];
    (["izq", "centro", "der"] as const).forEach((clave) => {
      const q = t.flexion[clave];
      if (!q || Math.abs(q.mu) < 0.005) return;
      // Dentro del área, como en vigas: por fuera pasa la línea de ϕMn
      const tx = fmt2(q.mu), color = q.mu < 0 ? p.negativo : p.positivo, arriba = q.mu > 0;
      const minimo = minimos.find((m) => m.k === `${t.k}${clave}`);
      out.push({ t: tx, color, lugares: clave === "centro" ? lugaresMedio(X(q.x), Y(q.mu), arriba, xa, xb, anchoTexto(tx, p.fs - 1), true)
        : minimo ? lugaresMinimo(minimo.x, Y(q.mu), clave === "izq" ? 1 : -1)
        : lugaresExtremo(X(q.x), Y(q.mu), clave === "izq" ? 1 : -1, arriba) });
    });
    // ϕMn+ donde rige el Mu+ del tramo (el bastón no siempre va centrado: al medio podría caer en su rampa)
    const xc = t.flexion.centro?.x ?? (t.a + t.b) / 2, ci = enX(t.capacidad.inf, xc);
    if (ci >= 0.005) {
      const falta = t.s.some((s, j) => diagramasDe(t).Mmax[j] > enX(t.capacidad.inf, s) + 1e-3), tx = fmt2(ci);
      out.push({ t: tx, color: falta ? p.falla : p.resistente, lugares: lugaresMedio(X(xc), Y(ci), false, xa, xb, anchoTexto(tx, p.fs - 1)) });
    }
    // ϕMn− en la cara de cada apoyo, donde rige el Mu− (al centro de la luz la losa no lleva acero arriba): uno por
    // apoyo, del lado del tramo que sigue si los dos lados dan lo mismo; rojo si no alcanza al Mu− de esa cara
    (["izq", "der"] as const).forEach((lado) => {
      const q = t.flexion[lado];
      if (!q || q.mu > -0.005) return;
      const c = enX(t.capacidad.sup, q.x);
      if (c < 0.005) return;
      const previo = f.tramos[it - 1];
      if (lado === "izq" && previo?.flexion.der && Math.abs(enX(previo.capacidad.sup, previo.flexion.der.x) - c) < 0.005
          && Math.abs(previo.b - t.a) < 1.5) return;
      const mu = diagramasDe(t).Mmin, muCara = Math.min(q.mu, lado === "izq" ? mu[0] : mu[mu.length - 1]), tx = fmt2(c);
      out.push({ t: tx, color: -muCara > c + 1e-3 ? p.falla : p.resistente, lugares: lugaresExtremo(X(q.x), Y(-c), lado === "izq" ? 1 : -1, true) });
    });
    return out;
  });
  return (
    <g fontFamily={p.fuente}>
      <Titulo p={p} y={12}>{f.tramos.some((t) => t.env) ? "Envolvente de momento último" : "Momento último"} y resistente ({unidad ?? unidadM(f)})</Titulo>
      {f.tramos.map((t) => <DiagramaTramo key={t.k} t={t} max={diagramasDe(t).Mmax} min={diagramasDe(t).Mmin} X={X} Y={Y} y0={y0} p={p} />)}
      <EjeDiagrama f={f} X={X} y={y0} p={p} />
      <Apoyos f={f} X={X} y0={Y(-mNeg)} y1={Y(mPos)} p={p} />
      {/* ϕMn baja en rampa donde una barra termina o aún no se desarrolla (ld, o ldg si tiene gancho), como en vigas */}
      {f.tramos.map((t) => <g key={`c${t.k}`}>{capacidad(t, "inf")}{capacidad(t, "sup")}</g>)}
      {minimos.map(({ k, x, m, mu }) => (
        <g key={`m${k}`} stroke={p.negativo} strokeWidth={0.9}>
          <line x1={x} y1={Y(Math.min(0, m))} x2={x} y2={Y(mu)} strokeDasharray="3 2" />
          <line x1={x - 4} y1={Y(mu)} x2={x + 4} y2={Y(mu)} />
        </g>
      ))}
      <Valores valores={valoresM} trazos={trazosM} p={p} />
      <Leyenda p={p} w={w} h={h} x={w - MARGEN_DER + 14} y={y0 - 11} items={[
        { color: p.negativo, texto: "Mu−", area: true }, { color: p.positivo, texto: "Mu+", area: true }, { color: p.resistente, texto: "ϕMn colocado" },
      ]} />
    </g>
  );
}

/** Vu frente a ϕVc: sección crítica a d de cada cara y los ensanches (alternado o corrido) con su largo. Vu positivo
 *  hacia arriba, como el cortante de vigas: el rojo junto al apoyo izquierdo queda abajo y el azul del derecho arriba. */
export function GraficoCortantes({ f, w, h, p = PALETA_LOSA_APP, unidad, resistente = "ϕVc" }: {
  f: ResultadoFranja; w: number; h: number; p?: PaletaLosa; unidad?: string; resistente?: string;
}) {
  const { X } = ejeX(f, w, p);
  const esc = f.tramos.flatMap((t) => t.capacidad_corte);
  // Con aire, como el de momentos: la línea de ϕVc no queda pegada al borde del diagrama ni a la tapa de los apoyos
  const vmax = redondo(Math.max(0.05, ...esc.map((e) => e[2]), ...f.tramos.flatMap((t) => [...diagramasDe(t).Vmax, ...diagramasDe(t).Vmin].map(Math.abs))));
  const top = p.titulos ? 22 : 8, bot = 16 + (p.leyendaAbajo ? ALTO_LEYENDA : 0);   // aire para un valor bajo ϕVc
  const y0 = top + (h - top - bot) / 2, kV = (h - top - bot) / 2 / vmax;
  const Y = (v: number) => y0 - v * kV;
  const yArriba = Y(vmax), yAbajo = Y(-vmax);
  const ensanches = f.tramos.flatMap((t) => (["izq", "der"] as const).map((lado) => ({ t, lado, c: t.corte[lado] })))
    .filter((q) => q.c && q.c.ensanche !== "sin" && q.c.largo > 0).map(({ t, lado, c }) => {
      const [a, b] = lado === "izq" ? [t.a, t.a + c!.largo] : [t.b - c!.largo, t.b];
      return { clave: `${t.k}${lado}`, lado, a, b, texto: `Ensanche ${c!.ensanche} ${formatoCota(c!.largo)}` };
    });
  // Sección crítica a d de cada cara: su Vu (V = −dM/ds, negativo junto al apoyo izquierdo) con su referencia al eje
  const criticas = f.tramos.flatMap((t) => (["izq", "der"] as const).flatMap((lado) => {
    const c = t.corte[lado];
    return c ? [{ k: `v${t.k}${lado}`, t, lado, c, x: lado === "izq" ? t.a + t.d : t.b - t.d, v: lado === "izq" ? -c.vu : c.vu }] : [];
  }));
  const trazosV: Trazo[] = [
    ...trazosApoyos(f, X, yArriba, yAbajo, y0),
    ...f.tramos.flatMap((t): Trazo[] => [
      ...[diagramasDe(t).Vmax, ...(t.env ? [t.env.Vmin] : [])].map((v) => t.s.map((s, i): [number, number] => [X(s), Y(v[i])])),
      ...[1, -1].map((sg) => t.capacidad_corte.flatMap(([a, b, v]): [number, number][] => [[X(a), Y(sg * v)], [X(b), Y(sg * v)]])),
    ]),
    ...criticas.map((q): Trazo => [[X(q.x), y0], [X(q.x), Y(q.v)]]),
  ];
  // Vu junto a su referencia, hacia el tramo; ϕVc al centro de cada luz, sobre su línea (como ϕVn de
  // vigas), en pizarra o rojo si algún extremo no alcanza
  // Un Vu no queda al otro lado de la línea de ϕVc (parecería rotularla): si entre el punto y la línea no cabe la letra,
  // va dentro del área, más hondo si hace falta
  const fsV = p.fs - 1;
  const capEn = (t: TramoFranja, x: number) => t.capacidad_corte.find(([a, b]) => x >= a - 1e-6 && x <= b + 1e-6)?.[2];
  const lugaresVu = (t: TramoFranja, x: number, v: number, lado: "izq" | "der"): LugarTexto[] => {
    const px = X(x) + (lado === "izq" ? -3 : 3), py = Y(v), cap = capEn(t, x), yCap = cap === undefined ? undefined : Y(Math.sign(v) * cap);
    const base = lugaresExtremo(px, py, lado === "izq" ? 1 : -1, v > 0);
    const hondos = [6, 18, 34].map((dx) => ({ ...base[0], x: px + (lado === "izq" ? dx : -dx), y: v > 0 ? py + 29 : py - 23 }));
    const lugares = [...base, ...hondos];
    // Tampoco pasa al otro lado del eje (ahí ya es el área del otro signo)
    const delEje = (l: LugarTexto) => (v > 0 ? l.y + 0.2 * fsV + 1 <= y0 : l.y - 0.8 * fsV - 1 >= y0);
    const delLado = (l: LugarTexto) => delEje(l) && (yCap === undefined || Math.abs(v) > cap! + 1e-3
      || (v > 0 ? l.y - 0.8 * fsV - 1 >= yCap : l.y + 0.2 * fsV + 1 <= yCap));
    // Si no cabe en ninguno (la capacidad pegada al Vu y el área angosta), mejor por fuera de la línea que sobre la curva
    return [...lugares.filter(delLado), ...lugares.filter((l) => !delLado(l) && delEje(l)), ...lugares.filter((l) => !delEje(l))];
  };
  // La nota de cada ensanche (se escribe aparte, abajo): sus valores no la tapan
  const xNota = (q: typeof ensanches[number]) => (q.lado === "izq" ? X(q.a) + 4 : X(q.b) - 4);
  const yNota = (q: typeof ensanches[number]) => (q.lado === "izq" ? yArriba + 10 : yAbajo - 4);
  const trazosNotas = ensanches.map((q): Trazo => {
    const a = anchoTexto(q.texto, p.fs - 2), x0 = q.lado === "izq" ? xNota(q) : xNota(q) - a, y = yNota(q), y1 = y - 0.8 * (p.fs - 2);
    return [[x0, y1], [x0 + a, y1], [x0 + a, y], [x0, y], [x0, y1]];
  });
  const valoresV: ValorDiagrama[] = [
    ...criticas.map(({ t, c, x, v, lado }) => ({ t: fmt2(c.vu), color: c.dc > 1 ? p.falla : v > 0 ? p.positivo : p.negativo,
      lugares: lugaresVu(t, x, v, lado) })),
    ...f.tramos.flatMap((t) => {
      const xm = (t.a + t.b) / 2, cap = capEn(t, xm);
      const falla = Object.values(t.corte).some((c) => c && c.dc > 1), color = falla ? p.falla : p.resistente;
      const central: ValorDiagrama[] = cap === undefined || cap < 0.005 ? []
        : [{ t: fmt2(cap), color, lugares: lugaresMedio(X(xm), Y(cap), true, X(t.a), X(t.b), anchoTexto(fmt2(cap), fsV)) }];
      // ϕVc de cada escalón distinto del central (el del ensanche), bajo su línea y dentro de su banda
      const otros = t.capacidad_corte.filter(([a, b, v]) => !(xm >= a - 1e-6 && xm <= b + 1e-6) && v >= 0.005 && Math.abs(v - (cap ?? 0)) >= 0.005)
        .map(([a, b, v]): ValorDiagrama => ({ t: fmt2(v), color, lugares: lugaresMedio(X((a + b) / 2), Y(v), false, X(a), X(b), anchoTexto(fmt2(v), fsV)) }));
      return [...central, ...otros];
    }),
  ];
  return (
    <g fontFamily={p.fuente}>
      <Titulo p={p} y={12}>{f.tramos.some((t) => t.env) ? "Envolvente de cortante último" : "Cortante último"} y resistente ({unidad ?? unidadV(f)})</Titulo>
      {ensanches.map((q) => <rect key={q.clave} x={X(q.a)} y={yArriba} width={X(q.b) - X(q.a)} height={yAbajo - yArriba} fill={p.ensanche} />)}
      {f.tramos.map((t) => <DiagramaTramo key={t.k} t={t} max={diagramasDe(t).Vmax} min={diagramasDe(t).Vmin} X={X} Y={Y} y0={y0} p={p} />)}
      <EjeDiagrama f={f} X={X} y={y0} p={p} />
      <Apoyos f={f} X={X} y0={yArriba} y1={yAbajo} p={p} />
      {/* ϕVc de la sección a lo largo de cada tramo: sube donde hay ensanche; roja si no alcanza a d de la cara */}
      {f.tramos.map((t) => [1, -1].map((sg) => {
        const falla = Object.values(t.corte).some((c) => c && c.dc > 1);
        return <polyline key={`r${t.k}${sg}`} fill="none" stroke={falla ? p.falla : p.resistente} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round"
                         points={t.capacidad_corte.map(([a, b, v]) => `${X(a)},${Y(sg * v)} ${X(b)},${Y(sg * v)}`).join(" ")} />;
      }))}
      {criticas.map((q) => <line key={q.k} x1={X(q.x)} y1={y0} x2={X(q.x)} y2={Y(q.v)} stroke={p.tenue} strokeWidth={0.8} strokeDasharray="2 2" />)}
      <Valores valores={valoresV} trazos={[...trazosV, ...trazosNotas]} p={p} />
      {/* La nota de cada ensanche, del lado libre (junto al apoyo izquierdo Vu es negativo, abajo, y junto al derecho,
          positivo), encima de las líneas y con halo: ϕVc puede pasar por ella */}
      {ensanches.map((q) => (
        <text key={`n${q.clave}`} x={xNota(q)} y={yNota(q)} fontSize={p.fs - 2}
              textAnchor={q.lado === "izq" ? "start" : "end"} fill={p.texto} stroke={p.fondo} strokeWidth={2.6} paintOrder="stroke" pointerEvents="none">{q.texto}</text>
      ))}
      <Leyenda p={p} w={w} h={h} x={w - MARGEN_DER + 14} y={y0 - 11} items={[
        { color: p.positivo, texto: "Vu+", area: true }, { color: p.negativo, texto: "Vu−", area: true }, { color: p.resistente, texto: resistente },
      ]} />
    </g>
  );
}

/** Lo que hace falta de una barra para editarla: la barra, o un bastón por agregar (texto «+»). */
export type BarraEditable = Pick<BarraFranja, "clave" | "texto" | "fijo"> & Partial<BarraFranja>;
type AlClic = (b: BarraEditable, e: { clientX: number; clientY: number }) => void;

/** ¿Lleva el tramo un ensanche por corte en ese extremo? */
const conEnsanche = (c?: TramoFranja["corte"]["izq"]) => !!c && c.ensanche !== "sin" && c.largo > 0;

/** Medidas verticales de la elevación (px): arriba, los rótulos y las cotas de los bastones superiores; abajo, las cotas
 *  de los bastones inferiores y de los ensanches y, al pie, la cadena de caras (apoyos y luces libres). */
function medidasArmado(f: ResultadoFranja, p: PaletaLosa) {
  const barras = f.barras.filter((b) => !b.oculta);
  const filasSup = Math.max(0, ...barras.filter((b) => b.cara === "sup" && !b.corrido).map((b) => b.orden + 1));
  // Fila 0 de abajo: los ensanches; desde la 1, los bastones inferiores
  const filasInf = Math.max(f.tramos.some((t) => conEnsanche(t.corte.izq) || conEnsanche(t.corte.der)) ? 1 : 0,
    ...barras.filter((b) => b.cara === "inf" && !b.corrido).map((b) => b.orden + 1));
  const alto = 42, hLosa = Math.max(0.05, f.tramos[0]?.h ?? 0.2), kv = alto / hLosa;
  // Lo que cuelga bajo la losa, corto: vigas hasta su fondo (como mucho una vez la losa) y muros o columnas con su rotura
  const cuelga = (a: ResultadoFranja["apoyos"][number]) => (a.tipo === "muro" || a.h <= 0 ? 0.8 * alto : Math.max(0, Math.min(a.h - hLosa, hLosa)) * kv);
  const yTop = (p.titulos ? 22 : 4) + 18 + 15 * filasSup, yBot = yTop + alto;
  const yBase = yBot + Math.max(0.4 * alto, ...f.apoyos.map(cuelga));
  const yCaras = filasInf ? yBase + 30 + 15 * filasInf : Math.max(yBase, yBot + 14) + 22;
  return { barras, filasSup, filasInf, alto, cuelga, yTop, yBot, yBase, yCaras, total: yCaras + 6 };
}

/** Alto que necesita la elevación del armado. */
export const altoArmado = (f: ResultadoFranja, p: PaletaLosa = PALETA_LOSA_APP): number => medidasArmado(f, p).total;

/** Armado, momentos y cortantes de la franja, uno bajo otro con la misma escala horizontal, como el detallado de vigas. */
export function GraficoDetalle({ f, w, h, temperatura, onBarra }: { f: ResultadoFranja; w: number; h: number; temperatura?: string; onBarra?: AlClic }) {
  const hA = altoArmado(f), resto = Math.max(300, h - hA - 10), hM = Math.max(160, resto * 0.55), hV = Math.max(140, resto - hM);
  return (
    <g>
      <GraficoArmado f={f} w={w} h={hA} temperatura={temperatura} onBarra={onBarra} />
      <g transform={`translate(0 ${hA + 4})`}><GraficoMomentos f={f} w={w} h={hM} /></g>
      <g transform={`translate(0 ${hA + 4 + hM + 6})`}><GraficoCortantes f={f} w={w} h={hV} /></g>
    </g>
  );
}

/** Rayado de un rectángulo en px con el patrón ANSI31 del plano (lib/patronesAchurado.ts): «////» los apoyos cortados,
 *  «\\\\» los ensanches. */
const rayado = (x0: number, y0: number, x1: number, y1: number, paso: number, angulo: number): string =>
  trayectoAchurado({ ...achurado("concreto", [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]]), escala: paso / 3.175, angulo });

/** Elevación de la franja como en los planos de losas: la losa, los apoyos cortados y achurados, las barras con su rótulo
 *  pegado (corridas en cada tramo, por fuera; bastones junto a su barra), las cadenas de cotas de los bastones desde la
 *  cara (superiores arriba, inferiores abajo), los ensanches achurados con su nota y su largo, el acero de temperatura
 *  del aligerado en puntos con su rótulo (`temperatura`: «Ø1/4"@.25») y, al pie, las caras: apoyos y luces libres.
 *  Con `onBarra`: clic en una barra para cambiar su acero o su corte; clic derecho en un tramo (o, en la maciza, sobre
 *  un apoyo) para agregar un bastón. Lo fijado a mano va en negrita. */
export function GraficoArmado({ f, w, p = PALETA_LOSA_APP, temperatura, onBarra, titulo = `Franja ${f.id}`, estribos }: {
  f: ResultadoFranja; w: number; h?: number; p?: PaletaLosa; temperatura?: string; onBarra?: AlClic; titulo?: string;
  /** Viga (chata): sus estribos uno a uno (m a lo largo) y su rótulo, como en el detallado de vigas; el concreto, sin relleno. */
  estribos?: { xs: number[]; rotulo: string };
}) {
  const [sobre, setSobre] = useState<string | null>(null);
  const { X, k } = ejeX(f, w, p);
  const { barras, cuelga, yTop, yBot, yBase, yCaras, alto } = medidasArmado(f, p);
  const [e0, e1] = extremosLosa(f);
  const fsR = p.fs - 1.5, anchoR = (t: string) => t.length * fsR * 0.56 + 4;
  const yBarra = (b: BarraFranja) => (b.cara === "sup" ? yTop + 6 + (b.corrido ? 0 : 4 * b.orden) : yBot - 6 - (b.corrido ? 0 : 4 * b.orden));
  const color = (b: BarraFranja) => (b.corrido ? p.corrida : p.baston);
  const clave = (b: BarraFranja, i: number) => `${b.clave}|${b.orden}|${i}`;
  // Texto dentro de la losa: con los tonos y el halo del concreto (la viga chata va sin relleno)
  const sobreConcreto = (y: number) => (!estribos && y - fsR > yTop - 2 && y < yBot + 2 ? "sb-sobre-concreto" : undefined);
  // Trazo de cada barra con sus ganchos; el inferior, metido dentro del superior
  const trazo = (b: BarraFranja) => {
    const y = yBarra(b), g = b.cara === "sup" ? 12 : -12, d = b.cara === "inf" ? DESFASE_GANCHO : 0;
    const x0 = X(b.x0 + (b.gancho0 ? d : 0)), x1 = X(b.x1 - (b.gancho1 ? d : 0));
    return `M${b.gancho0 ? `${x0},${y + g}L` : ""}${x0},${y}L${x1},${y}${b.gancho1 ? `L${x1},${y + g}` : ""}`;
  };
  // Apoyos cortados: de cara a cara, desde lo alto de la losa hasta su fondo (los muros, hasta su rotura)
  const apoyos = f.apoyos.map((a) => ({ a, x0: Math.max(X(a.s0), X(e0)), x1: Math.min(X(a.s1), X(e1)), y1: yBot + cuelga(a), muro: a.tipo === "muro" || a.h <= 0 }));
  // Ensanches por corte: del paño, de la cara del apoyo hacia el tramo; su nota dentro de la losa
  const ensanches = f.tramos.flatMap((t) => (["izq", "der"] as const).filter((l) => conEnsanche(t.corte[l])).map((l) => {
    const c = t.corte[l]!, [a, b] = l === "izq" ? [t.a, t.a + c.largo] : [t.b - c.largo, t.b];
    return { a, b, lado: l, borde: l === "izq" ? b : a, texto: `Ensanche ${c.ensanche}` };
  }));
  // Rótulos: las corridas, por fuera de la losa en cada tramo; los bastones, junto a su barra sin encimarse
  const ocupadas: CajaTexto[] = [], corridas: { x: number; y: number; b: BarraFranja }[] = [];
  barras.filter((b) => b.corrido).forEach((b) => f.tramos.forEach((t) => {
    if (t.b <= b.x0 || t.a >= b.x1) return;
    const x = X((Math.max(t.a, b.x0) + Math.min(t.b, b.x1)) / 2), y = b.cara === "sup" ? yTop - 3 : yBot + 9, a = anchoR(b.texto);
    corridas.push({ x, y, b });
    ocupadas.push([x - a / 2, y - fsR, x + a / 2, y + 1]);
  }));
  // La nota del ensanche, en la mitad baja de la losa: arriba queda libre para el rótulo de un bastón de segunda capa
  const yNota = yBot - 12;
  // Nota al centro de su ensanche; si no cabe, desde la cara del apoyo hacia el tramo: las de los dos lados de un apoyo
  // no se encuentran
  const notas = ensanches.map((q) => {
    const a = anchoR(q.texto), cabe = X(q.b) - X(q.a) >= a + 4;
    const x = cabe ? X((q.a + q.b) / 2) : q.lado === "izq" ? X(q.a) + 3 : X(q.b) - 3;
    const anchor = cabe ? "middle" as const : q.lado === "izq" ? "start" as const : "end" as const;
    const x0 = anchor === "middle" ? x - a / 2 : anchor === "start" ? x : x - a;
    ocupadas.push([x0, yNota - fsR, x0 + a, yNota + 1]);
    return { x, anchor, texto: q.texto };
  });
  const lineas: LineaBarra[] = barras.map((b, i) => ({ id: clave(b, i), x0: X(b.x0), x1: X(b.x1), y: yBarra(b) }));
  const rotulos: RotuloBarra[] = barras.map((b, i) => ({ b, i })).filter(({ b }) => !b.corrido).map(({ b, i }) => {
    // Sobre el tramo y no sobre el apoyo
    const ap = b.apoyo !== undefined ? f.apoyos[b.apoyo] : undefined, apD = f.apoyos[b.apoyo_fin ?? b.apoyo ?? 0] ?? ap;
    const ancho = anchoR(b.texto);
    // Un lado más corto que el rótulo se alarga hacia afuera del apoyo: el rótulo arranca en la cara y no pisa el apoyo
    const rangos = (ap && apD ? [[apD.s1, b.x1, 1], [b.x0, ap.s0, -1], ...(apD !== ap ? [[ap.s1, apD.s0, 0]] : [])] : [[b.x0, b.x1, 0]])
      .filter(([a0, a1]) => a1 - a0 > 0.05).map(([a0, a1, lado]): [number, number] => {
        const x0 = X(a0), x1 = X(a1);
        return x1 - x0 >= ancho + 2 || !lado ? [x0, x1] : lado > 0 ? [x0, x0 + ancho + 2] : [x1 - ancho - 2, x1];
      });
    return { id: clave(b, i), rangos: rangos.length ? rangos : [[X(b.x0), X(b.x1)]], yBarra: yBarra(b), abajo: b.cara === "sup", ancho, alto: fsR };
  });
  const ubicados = ubicarRotulosBarras(rotulos, lineas, ocupadas);
  // Acero de temperatura del aligerado (perpendicular a las viguetas): un punto cada «s» sobre la losa, fuera de los
  // apoyos, y su rótulo sobre la losa en cada tramo, donde no tape otro, con su guía hasta un punto
  const sTemp = f.tipo === "aligerada" && temperatura ? parseFloat(/@\s*(\d*\.?\d+)/.exec(temperatura)?.[1] ?? "") : NaN;
  const yPunto = yTop + 3.2;
  const puntos = Number.isFinite(sTemp) && sTemp > 0.05
    ? Array.from({ length: Math.floor((e1 - e0 - 0.1) / sTemp) + 1 }, (_, i) => e0 + 0.05 + i * sTemp).filter((s) => !f.apoyos.some((a) => s > a.s0 - 0.03 && s < a.s1 + 0.03))
    : [];
  const rotulosTemp = puntos.length ? f.tramos.flatMap((t) => {
    const a = anchoR(temperatura!), y = yTop - 4;
    for (const r of [0.5, 0.35, 0.65, 0.25, 0.75]) {
      const x = X(t.a + r * t.ln), caja: CajaTexto = [x - a / 2, y - fsR, x + a / 2, y + 1];
      if (caja[0] < X(t.a) || caja[2] > X(t.b) || ocupadas.some((o) => o[0] < caja[2] && caja[0] < o[2] && o[1] < caja[3] && caja[1] < o[3])) continue;
      ocupadas.push(caja);
      const sp = puntos.reduce((m, q) => (Math.abs(X(q) - x) < Math.abs(X(m) - x) ? q : m), puntos[0]);
      return [{ x, y, xp: X(sp) }];
    }
    return [];
  }) : [];
  // Cadenas de cotas: bastones superiores desde la cara de su apoyo (arriba); inferiores de cara a cara del tramo (abajo)
  const yCadSup = (orden: number) => yTop - 22 - 15 * orden, yCadInf = (orden: number) => yBase + 20 + 15 * orden;
  // Las referencias de las filas lejanas pasan por los textos de las cercanas: se cortan donde cruzan un texto de cota
  type CotaH = { clave: string; x1: number; x2: number; y: number; texto: string; abajo?: boolean };
  const cotas: CotaH[] = [], refs: { clave: string; x: number; y1: number; y2: number }[] = [];
  const cota = (clave: string, x1: number, x2: number, y: number, texto: string, abajo = false) => cotas.push({ clave, x1, x2, y, texto, abajo });
  const referencia = (clave: string, x: number, y1: number, y2: number) => refs.push({ clave, x: X(x), y1: Math.min(y1, y2), y2: Math.max(y1, y2) });
  barras.forEach((b, i) => {
    if (b.corrido) return;
    if (b.cara === "sup") {
      const ap = f.apoyos[b.apoyo ?? 0], apD = f.apoyos[b.apoyo_fin ?? b.apoyo ?? 0] ?? ap, y = yCadSup(b.orden);
      if (!ap) return;
      if ((b.largo_izq ?? 0) > 0) cota(`ci${i}`, X(b.x0), X(ap.s0), y, formatoCota(ap.s0 - b.x0));
      if ((b.largo_der ?? 0) > 0) cota(`cd${i}`, X(apD.s1), X(b.x1), y, formatoCota(b.x1 - apD.s1));
      [b.x0, b.x1].forEach((x, j) => referencia(`r${i}${j}`, x, y, yBarra(b)));
    } else {
      const t = f.tramos[b.tramo ?? 0], y = yCadInf(b.orden);
      if (!t) return;
      cota(`gi${i}`, X(t.a), X(b.x0), y, formatoCota(b.x0 - t.a), true);
      cota(`gl${i}`, X(b.x0), X(b.x1), y, formatoCota(b.x1 - b.x0), true);
      cota(`gd${i}`, X(b.x1), X(t.b), y, formatoCota(t.b - b.x1), true);
      [b.x0, b.x1].forEach((x, j) => referencia(`r${i}${j}`, x, yBarra(b), y));
    }
  });
  // El largo de cada ensanche, en la primera fila de abajo, con su referencia desde el fondo de la losa
  ensanches.forEach((q, i) => {
    cota(`e${i}`, X(q.a), X(q.b), yCadInf(0), formatoCota(q.b - q.a), true);
    [q.a, q.b].forEach((x, j) => referencia(`er${i}${j}`, x, yBot, yCadInf(0)));
  });
  // Cotas de las caras, al pie: apoyos y luces libres, como en los planos de losas
  const caras = [...f.tramos.map((t) => [t.a, t.b] as [number, number]), ...f.apoyos.map((a) => [a.s0, a.s1] as [number, number])].sort((q, r) => q[0] - r[0]);
  caras.forEach(([a, b], i) => cota(`f${i}`, X(a), X(b), yCaras, formatoCota(b - a)));
  // Texto que no cabe entre sus marcas (la cota de un apoyo, un retazo corto): sale a un lado, junto a su marca, como las
  // cotas cortas de vigas (separarTextos); primero el lado sin otro texto ni tramo con texto en su fila, y dentro del dibujo
  const fsC = p.fs - 1, SALIDA = 5, AIRE = 3;
  const anchoC = (c: CotaH) => anchoTexto(c.texto, fsC);
  const cabe = (c: CotaH) => c.x2 - c.x1 >= anchoC(c) + 8;
  const mismaFila = (c: CotaH, o: CotaH) => o !== c && Math.abs(o.y - c.y) < 1 && !!o.abajo === !!c.abajo;
  const xTexto = new Map<CotaH, number>(cotas.filter(cabe).map((c) => [c, (c.x1 + c.x2) / 2]));
  cotas.filter((c) => c.x2 - c.x1 >= 4 && !cabe(c)).sort((q, r) => q.x1 - r.x1).forEach((c) => {
    const a = anchoC(c), lados = [c.x1 - SALIDA - a / 2, c.x2 + SALIDA + a / 2].filter((x) => x - a / 2 >= 0 && x + a / 2 <= w);
    const libre = (x: number) => ![...xTexto].some(([o, xo]) => mismaFila(c, o) && Math.abs(xo - x) < (anchoC(o) + a) / 2 + AIRE);
    const sobreTramo = (x: number) => cotas.some((o) => mismaFila(c, o) && cabe(o) && x + a / 2 > o.x1 + 3 && x - a / 2 < o.x2 - 3);
    xTexto.set(c, lados.find((x) => libre(x) && !sobreTramo(x)) ?? lados.find(libre) ?? (c.x1 + c.x2) / 2);
  });
  // Caja de cada texto de cota (como la dibuja Cota) y cada referencia en trozos que la saltan
  const cajas = cotas.filter((c) => c.x2 - c.x1 >= 4).map((c): CajaTexto => {
    const xm = xTexto.get(c) ?? (c.x1 + c.x2) / 2, a = anchoTexto(c.texto, fsC) / 2 + 1.5, yb = c.abajo ? c.y + 10 : c.y - 3;
    return [xm - a, yb - 0.8 * fsC - 1, xm + a, yb + 0.2 * fsC + 1];
  });
  const referencias = refs.flatMap(({ clave, x, y1, y2 }) => {
    const cortes = cajas.filter(([x0, c0, x1, c1]) => x > x0 && x < x1 && c1 > y1 && c0 < y2).sort((q, r) => q[1] - r[1]);
    const trozos: [number, number][] = [];
    let desde = y1;
    cortes.forEach(([, c0, , c1]) => { if (c0 > desde) trozos.push([desde, c0]); desde = Math.max(desde, c1); });
    if (y2 > desde) trozos.push([desde, y2]);
    return trozos.map(([a, b], j) => <line key={`${clave}-${j}`} x1={x} y1={a} x2={x} y2={b} stroke={p.cota} strokeWidth={0.5} strokeDasharray="2 2" />);
  });
  // Clic derecho: agregar un bastón inferior en el tramo, o superior sobre un apoyo de la maciza
  const agregar = (ev: React.MouseEvent<SVGRectElement>) => {
    if (!onBarra) return;
    ev.preventDefault();
    const svg = (ev.currentTarget as SVGRectElement).ownerSVGElement, r = svg?.getBoundingClientRect();
    const s = ((ev.clientX - (r?.left ?? 0)) - MARGEN_IZQ) / k + ejeX(f, w, p).a;
    const arriba = ev.clientY - (r?.top ?? 0) < (yTop + yBot) / 2 + 0;
    const ap = f.apoyos.findIndex((a) => s >= a.s0 - 0.3 && s <= a.s1 + 0.3);
    if (arriba && f.tipo === "maciza" && ap >= 0) onBarra({ clave: `sup:${ap}`, texto: "+", fijo: false }, ev);
    const t = f.tramos.find((q) => s >= q.a && s <= q.b && q.flexion.centro);
    if (!arriba && t && !barras.some((b) => b.clave === `bast:${t.k}`)) onBarra({ clave: `bast:${t.k}`, texto: "+", fijo: false }, ev);
  };
  return (
    <g fontFamily={p.fuente}>
      {p.titulos && titulo && <text x={w / 2} y={14} fontSize={p.fs + 1} textAnchor="middle" fill={p.texto} textDecoration="underline">{titulo}</text>}
      {/* La losa y, encima, los apoyos cortados: achurados de lo alto de la losa a su fondo */}
      <rect x={X(e0)} y={yTop} width={X(e1) - X(e0)} height={alto} fill={estribos ? "none" : p.concreto} stroke={p.borde} strokeWidth={1} />
      {estribos?.xs.map((s, i) => <line key={`es${i}`} x1={X(s)} y1={yTop + 3} x2={X(s)} y2={yBot - 3} stroke="var(--sb-estribo)" strokeWidth={0.6} />)}
      {estribos && <text x={(X(e0) + X(e1)) / 2} y={yBot + 20} fontSize={fsR} textAnchor="middle" fill="var(--sb-estribo-txt)">{estribos.rotulo}</text>}
      {ensanches.map((q, i) => (
        <g key={`en${i}`}>
          <rect x={X(q.a)} y={yTop} width={X(q.b) - X(q.a)} height={alto} fill={p.ensanche} stroke="none" />
          <path d={rayado(X(q.a), yTop, X(q.b), yBot, 5, 0)} fill="none" stroke={p.tenue} strokeWidth={0.5} />
          <line x1={X(q.borde)} y1={yTop} x2={X(q.borde)} y2={yBot} stroke={p.tenue} strokeWidth={0.6} />
        </g>
      ))}
      {apoyos.map(({ x0, x1, y1, muro }, i) => (
        <g key={`ap${i}`}>
          <rect x={x0} y={yTop} width={Math.max(1, x1 - x0)} height={y1 - yTop} fill={p.concreto} stroke="none" />
          <path d={rayado(x0, yTop, x1, y1, 5, 90)} fill="none" stroke={p.borde} strokeWidth={0.5} />
          <path d={muro ? `M${x0},${y1}L${x0},${yTop}L${x1},${yTop}L${x1},${y1}` : `M${x0},${yTop}L${x1},${yTop}L${x1},${y1}L${x0},${y1}Z`} fill="none" stroke={p.borde} strokeWidth={1} />
          {/* El muro sigue: línea de rotura en su base */}
          {muro && <path d={`M${x0 - 4},${y1}L${(x0 + x1) / 2 - 3},${y1}L${(x0 + x1) / 2 - 1.5},${y1 - 4}L${(x0 + x1) / 2 + 1.5},${y1 + 4}L${(x0 + x1) / 2 + 3},${y1}L${x1 + 4},${y1}`} fill="none" stroke={p.borde} strokeWidth={0.8} />}
        </g>
      ))}
      {onBarra && <rect x={X(e0)} y={yTop} width={X(e1) - X(e0)} height={alto} fill="transparent" onContextMenu={agregar}>
        <title>Clic en una barra: cambiar su acero · clic derecho: agregar un bastón</title>
      </rect>}
      {referencias}
      {cotas.map((c) => <Cota key={c.clave} x1={c.x1} x2={c.x2} y={c.y} texto={c.texto} abajo={c.abajo} xTexto={xTexto.get(c)} p={p} />)}
      {puntos.map((s, i) => <circle key={`pt${i}`} cx={X(s)} cy={yPunto} r={1.3} fill={p.tenue} />)}
      {rotulosTemp.map(({ x, y, xp }, i) => (
        <g key={`tt${i}`} pointerEvents="none">
          <line x1={x} y1={y + 1.5} x2={xp} y2={yPunto - 1.6} stroke={p.tenue} strokeWidth={0.5} />
          <text x={x} y={y} fontSize={fsR} textAnchor="middle" fill={p.tenue} stroke={p.fondo} strokeWidth={2.6} paintOrder="stroke">{temperatura}</text>
        </g>
      ))}
      {barras.map((b, i) => {
        const id = clave(b, i), activa = sobre === id;
        return (
          <g key={id} style={onBarra ? { cursor: "pointer" } : undefined} onMouseEnter={onBarra ? () => setSobre(id) : undefined} onMouseLeave={onBarra ? () => setSobre(null) : undefined}
             onClick={onBarra ? (e) => { e.stopPropagation(); onBarra(b, e); } : undefined}>
            {onBarra && <path d={trazo(b)} fill="none" stroke="transparent" strokeWidth={9} />}
            {/* Grosor y resaltado de las barras del detallado de vigas */}
            <path d={trazo(b)} fill="none" stroke={activa ? "var(--sb-hover)" : color(b)} strokeWidth={activa ? 2.2 : 1.3} strokeLinejoin="round" />
            {onBarra && <title>{b.texto} (clic: cambiar su acero o su corte)</title>}
          </g>
        );
      })}
      {notas.map((q, i) => (
        <text key={`et${i}`} className={sobreConcreto(yNota)} x={q.x} y={yNota} fontSize={fsR} textAnchor={q.anchor} fill={p.texto} stroke={p.fondo} strokeWidth={2.6} paintOrder="stroke" pointerEvents="none">{q.texto}</text>
      ))}
      {corridas.map(({ x, y, b }, i) => (
        <text key={`tc${i}`} x={x} y={y} fontSize={fsR} textAnchor="middle" fill={color(b)} fontWeight={b.fijo ? 700 : undefined}
              stroke={p.fondo} strokeWidth={2.6} paintOrder="stroke" pointerEvents="none">{b.texto}</text>
      ))}
      {barras.map((b, i) => {
        const u = ubicados.get(clave(b, i));
        if (!u) return null;
        return (
          <g key={`tb${i}`} className={sobreConcreto(u.y)} pointerEvents="none">
            {u.guia && <line x1={u.guia[0]} y1={u.guia[1]} x2={u.guia[2]} y2={u.guia[3]} stroke={color(b)} strokeWidth={0.5} opacity={0.75} />}
            <text x={u.x} y={u.y} fontSize={fsR} textAnchor="middle" fill={color(b)} fontWeight={b.fijo || b.largo_fijo ? 700 : undefined}
                  stroke={p.fondo} strokeWidth={2.6} paintOrder="stroke">{b.texto}</text>
          </g>
        );
      })}
    </g>
  );
}
