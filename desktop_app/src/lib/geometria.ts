import type { Columna, Edificio, FuerzasElemento, ModoDiseno, Placa, VigaCruzada, VigaEdificio } from "../types/beamDTO";

type P2 = [number, number];

/** Elementos sin nivel (modelo demo) se repiten en todos los entrepisos. */
export const deNivel = (e: { nivel?: string | null }, nivel: string): boolean => e.nivel == null || e.nivel === nivel;

/** Rectángulo en planta de un segmento (x1,y1)→(x2,y2) con el ancho dado, centrado en el eje. */
export function rectSegmento(x1: number, y1: number, x2: number, y2: number, ancho: number): P2[] {
  const L = Math.hypot(x2 - x1, y2 - y1) || 1;
  const nx = (-(y2 - y1) / L) * (ancho / 2), ny = ((x2 - x1) / L) * (ancho / 2);
  return [[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]];
}

/** Contornos de muros unidos y bordes exteriores de cada grupo, como el extruido de ETABS. */
export interface MurosUnidos {
  /** Polígono en planta de cada muro (por id), ya cortado en sus encuentros con otros muros. */
  contornos: Map<string, P2[]>;
  /** Bordes que quedan a la vista: los compartidos entre dos muros se descartan. */
  bordes: [P2, P2][];
}

const TOL_NUDO = 0.02;   // m: extremos más cerca que esto son el mismo nudo

/** Viga en planta para completar muros: eje de nudo a nudo (m) y ancho (m). */
export interface VigaEnPlanta { x1: number; y1: number; x2: number; y2: number; ancho: number; nivel?: string | null }

/** Columna en planta para terminar los muros en ella: su nudo de ETABS y su huella real (m). */
export interface ColumnaEnPlanta { nudo: P2; huella: P2[]; nivel?: string | null }

/** Columnas de un nivel (null: todas) para `unirMuros`, en su posición física. */
export function columnasEnPlanta(ed: Edificio, nivel: string | null, offs: Record<string, { dx: number; dy: number }>): ColumnaEnPlanta[] {
  return ed.columnas.filter((c) => nivel === null || deNivel(c, nivel))
    .map((c) => ({ nudo: [c.x, c.y], huella: huellaColumna(columnaFisica(c, offs[c.id])), nivel: c.nivel }));
}

/** Abscisas (m, desde `o` según `u`) que ocupa una huella dentro de la franja de semiancho `w`, o null si no la toca. */
export function tramoEnFranja(huella: P2[], o: P2, u: P2, w: number): [number, number] | null {
  const e = Math.max(w - 1e-3, 1e-3), ss: number[] = [];           // apoyarse en el borde no es entrar
  const q = huella.map(([x, y]): P2 => [(x - o[0]) * u[0] + (y - o[1]) * u[1], (y - o[1]) * u[0] - (x - o[0]) * u[1]]);
  q.forEach(([s, t], i) => {
    const [s2, t2] = q[(i + 1) % q.length];
    if (Math.abs(t) <= e) ss.push(s);
    [-e, e].forEach((b) => { if ((t - b) * (t2 - b) < 0) ss.push(s + ((s2 - s) * (b - t)) / (t2 - t)); });
  });
  return ss.length ? [Math.min(...ss), Math.max(...ss)] : null;
}

/** Distancia (m) del nudo de una columna al extremo de un muro para que el muro termine en ella. */
const TOL_COLUMNA_MURO = 0.30;
/** El muro entra 12 mm en la columna: su remate queda dentro de ella, también en el 3D, que encoge el ladrillo 1 cm. */
const ENTRA_COLUMNA = 0.012;

/** Vigas (de pórtico y secundarias) de un nivel, de nudo a nudo, para `unirMuros`. */
export function vigasEnPlanta(ed: Edificio, nivel: string | null): VigaEnPlanta[] {
  const ok = (n: string | null | undefined) => nivel === null || n == null || n === nivel;
  return [
    ...ed.vigas.filter((v) => ok(v.nivel)).map((v) => { const [x1, y1, x2, y2] = ejeFisico(...nudosViga(v), v.excentricidad); return { x1, y1, x2, y2, ancho: v.b / 100, nivel: v.nivel }; }),
    ...(ed.vigas_secundarias ?? []).filter((s) => ok(s.nivel)).map((s) => { const [x1, y1, x2, y2] = ejeFisico(s.x1, s.y1, s.x2, s.y2, s.excentricidad); return { x1, y1, x2, y2, ancho: s.b / 100, nivel: s.nivel }; }),
  ];
}

/**
 * Une los muros como ETABS en lugar de superponer rectángulos, y los completa como en un plano:
 * - Donde llegan dos o más muros al mismo nudo, cada par vecino (por ángulo) corta sus caras entre sí (inglete); con
 *   tres o más, los cortes se cierran en el nudo, así el encuentro queda lleno.
 * - Un muro que termina sobre el eje de otro (encuentro en T) se recorta en la cara de ese muro.
 * - El extremo libre de un muro donde llega una viga no paralela se prolonga la mitad del ancho de esa viga (el mayor,
 *   si llegan varias): muros y vigas van a eje, y sin esto queda un hueco de media viga en la esquina. Se prolonga
 *   también cuando otra viga sigue en la línea del muro: esa viga se corta luego en la cara del muro prolongado.
 * - Un muro de albañilería que termina en una columna (`columnas`) llega a la cara de su huella real, esté donde esté
 *   (punto de inserción de ETABS o movida a mano): ni la sobrepasa ni deja un hueco.
 * Solo se unen muros del mismo nivel.
 */
export function unirMuros(placas: Placa[], vigas: VigaEnPlanta[] = [], columnas: ColumnaEnPlanta[] = []): MurosUnidos {
  const contornos = new Map<string, P2[]>();
  const conteo = new Map<string, { a: P2; b: P2; n: number }>();
  const porNivel = new Map<string, Placa[]>();
  placas.forEach((p) => porNivel.set(p.nivel ?? "", [...(porNivel.get(p.nivel ?? "") ?? []), p]));

  porNivel.forEach((muros) => {
    interface Muro { p: Placa; a: P2; b: P2; d: P2; nl: P2; t: number; L: number; ext: [ExtremoMuro, ExtremoMuro]; extra: P2[][] }
    interface ExtremoMuro { izq: P2; der: P2; centro: P2 | null }   // izq/der respecto de la dirección que entra al muro
    const ms: Muro[] = muros.filter((p) => Math.hypot(p.x2 - p.x1, p.y2 - p.y1) > 1e-6).map((p) => {
      const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1), d: P2 = [(p.x2 - p.x1) / L, (p.y2 - p.y1) / L], t = p.espesor / 2;
      const nl: P2 = [-d[1], d[0]];
      const a: P2 = [p.x1, p.y1], b: P2 = [p.x2, p.y2];
      return {
        p, a, b, d, nl, t, L, extra: [[], [], [], []],
        ext: [
          { izq: [a[0] + nl[0] * t, a[1] + nl[1] * t], der: [a[0] - nl[0] * t, a[1] - nl[1] * t], centro: null },
          { izq: [b[0] - nl[0] * t, b[1] - nl[1] * t], der: [b[0] + nl[0] * t, b[1] + nl[1] * t], centro: null },
        ],
      };
    });
    // Nudos: extremos que coinciden
    const nudos: { q: P2; inc: { m: Muro; k: 0 | 1 }[] }[] = [];
    ms.forEach((m) => ([0, 1] as const).forEach((k) => {
      const q = k ? m.b : m.a;
      let n = nudos.find((x) => Math.hypot(x.q[0] - q[0], x.q[1] - q[1]) < TOL_NUDO);
      if (!n) { n = { q, inc: [] }; nudos.push(n); }
      n.inc.push({ m, k });
    }));
    const cruce = (p1: P2, u1: P2, p2: P2, u2: P2): P2 | null => {
      const den = u1[0] * u2[1] - u1[1] * u2[0];
      if (Math.abs(den) < 1e-6) return null;
      const s = ((p2[0] - p1[0]) * u2[1] - (p2[1] - p1[1]) * u2[0]) / den;
      return [p1[0] + u1[0] * s, p1[1] + u1[1] * s];
    };

    // Albañilería: el extremo con columna llega a la cara de su huella
    const enColumna = (m: Muro, k: 0 | 1): boolean => {
      if (m.p.material !== "albanileria") return false;
      const q = k ? m.b : m.a;
      const cs = columnas.filter((c) => c.nivel == null || m.p.nivel == null || c.nivel === m.p.nivel).flatMap((c) => {
        const v: P2 = [c.nudo[0] - q[0], c.nudo[1] - q[1]], s = v[0] * m.d[0] + v[1] * m.d[1], n = v[0] * m.nl[0] + v[1] * m.nl[1];
        const i = Math.abs(s) <= TOL_COLUMNA_MURO && Math.abs(n) <= m.t + 0.10 ? tramoEnFranja(c.huella, m.a, m.d, m.t) : null;
        return i ? [{ i, d: Math.hypot(s, n) }] : [];
      }).sort((x, y) => x.d - y.d);
      if (!cs.length) return false;
      const s = k ? cs[0].i[0] + ENTRA_COLUMNA : cs[0].i[1] - ENTRA_COLUMNA;
      if (k ? s < 0.05 : s > m.L - 0.05) return false;
      const c: P2 = [m.a[0] + m.d[0] * s, m.a[1] + m.d[1] * s], mas: P2 = [c[0] + m.nl[0] * m.t, c[1] + m.nl[1] * m.t], menos: P2 = [c[0] - m.nl[0] * m.t, c[1] - m.nl[1] * m.t];
      m.ext[k] = k ? { izq: menos, der: mas, centro: null } : { izq: mas, der: menos, centro: null };
      return true;
    };

    nudos.forEach(({ q, inc: todos }) => {
      const inc = todos.filter(({ m, k }) => !enColumna(m, k));
      if (!inc.length) return;
      // Dirección que entra a cada muro desde el nudo, y su normal izquierda
      const brazos = inc.map(({ m, k }) => {
        const u: P2 = k ? [-m.d[0], -m.d[1]] : m.d;
        return { m, k, u, izq: [-u[1], u[0]] as P2, ang: Math.atan2(u[1], u[0]) };
      });
      if (brazos.length === 1) {
        // ¿Termina sobre el eje de otro muro? Se recorta en la cara de ese muro
        const { m, k, u } = brazos[0];
        const host = ms.find((h) => {
          if (h === m) return false;
          const s = (q[0] - h.a[0]) * h.d[0] + (q[1] - h.a[1]) * h.d[1];
          const dist = Math.abs((q[0] - h.a[0]) * h.nl[0] + (q[1] - h.a[1]) * h.nl[1]);
          return s > TOL_NUDO && s < h.L - TOL_NUDO && dist <= h.t + TOL_NUDO;
        });
        if (!host) {
          // Extremo libre: hasta la cara exterior de la viga no paralela que llega a ese punto, aunque otra viga siga en
          // la línea del muro (esa viga y la perpendicular terminan luego en la cara del muro prolongado)
          const nivelMuro = m.p.nivel ?? null;
          const delNivel = vigas.filter((v) => nivelMuro === null || v.nivel == null || v.nivel === nivelMuro);
          const medio = Math.max(0, ...delNivel.map((v) => {
            const L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1);
            if (L < 1e-6) return 0;
            const dv: P2 = [(v.x2 - v.x1) / L, (v.y2 - v.y1) / L];
            if (Math.abs(dv[0] * u[0] + dv[1] * u[1]) > 0.5) return 0;   // paralela o casi: no completa la esquina
            const s = (q[0] - v.x1) * dv[0] + (q[1] - v.y1) * dv[1];
            const dist = Math.abs((q[0] - v.x1) * -dv[1] + (q[1] - v.y1) * dv[0]);
            return dist <= TOL_NUDO + 0.01 && s >= -TOL_NUDO && s <= L + TOL_NUDO ? v.ancho / 2 : 0;
          }));
          if (medio > 0) {
            const e = m.ext[k];
            e.izq = [e.izq[0] - u[0] * medio, e.izq[1] - u[1] * medio];
            e.der = [e.der[0] - u[0] * medio, e.der[1] - u[1] * medio];
          }
          return;
        }
        if (Math.abs(u[0] * host.nl[0] + u[1] * host.nl[1]) < 0.2) return;
        const lado = u[0] * host.nl[0] + u[1] * host.nl[1] > 0 ? 1 : -1;
        const cara: P2 = [host.a[0] + host.nl[0] * host.t * lado, host.a[1] + host.nl[1] * host.t * lado];
        const e = m.ext[k];
        const izq = cruce(e.izq, u, cara, host.d), der = cruce(e.der, u, cara, host.d);
        if (!izq || !der) return;
        e.izq = izq; e.der = der;
        // Los puntos del recorte entran en la cara del muro que recibe, para que ese tramo de borde se anule
        host.extra[lado > 0 ? 2 : 3].push(izq, der);
        return;
      }
      brazos.sort((x, y) => x.ang - y.ang);
      const tMax = Math.max(...brazos.map((x) => x.m.t));
      brazos.forEach((bi, i) => {
        const bj = brazos[(i + 1) % brazos.length];
        // Entre bi (a su izquierda) y bj (a su derecha): cruce de esas dos caras
        const pi: P2 = [q[0] + bi.izq[0] * bi.m.t, q[1] + bi.izq[1] * bi.m.t];
        const pj: P2 = [q[0] - bj.izq[0] * bj.m.t, q[1] - bj.izq[1] * bj.m.t];
        const c = cruce(pi, bi.u, pj, bj.u);
        const util = c !== null && Math.hypot(c[0] - q[0], c[1] - q[1]) <= 4 * tMax;
        bi.m.ext[bi.k].izq = util && c ? c : pi;
        bj.m.ext[bj.k].der = util && c ? c : pj;
      });
      if (brazos.length >= 3) brazos.forEach((x) => { x.m.ext[x.k].centro = q; });
    });

    ms.forEach((m) => {
      const [ea, eb] = m.ext;
      // Lado derecho del eje (−nl) de a hacia b, luego el izquierdo de b hacia a; los puntos de encuentros en T, en orden
      const ordenar = (pts: P2[], desde: P2) => [...pts].sort((x, y) =>
        Math.hypot(x[0] - desde[0], x[1] - desde[1]) - Math.hypot(y[0] - desde[0], y[1] - desde[1]));
      const poly: P2[] = [
        ea.der, ...ordenar(m.extra[3], ea.der), eb.izq,
        ...(eb.centro ? [eb.centro] : []),
        eb.der, ...ordenar(m.extra[2], eb.der), ea.izq,
        ...(ea.centro ? [ea.centro] : []),
      ];
      contornos.set(m.p.id, poly);
      poly.forEach((p1, i) => {
        const p2 = poly[(i + 1) % poly.length];
        if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 1e-4) return;
        const kp = (p: P2) => `${Math.round(p[0] * 500)},${Math.round(p[1] * 500)}`;
        const clave = [kp(p1), kp(p2)].sort().join("|");
        const c = conteo.get(clave);
        if (c) c.n++; else conteo.set(clave, { a: p1, b: p2, n: 1 });
      });
    });
  });
  return { contornos, bordes: [...conteo.values()].filter((c) => c.n === 1).map((c) => [c.a, c.b]) };
}

/**
 * Contorno de la sección en ejes locales (m, centrado en la caja envolvente), igual que el motor de columnas:
 * T con el ala arriba y L con las alas abajo e izquierda a giro 0; `giro` (de ETABS) es horario.
 * Circular: polígono de 32 lados. No típica («P»): su contorno, que ya viene centrado en su caja.
 */
export function perfilColumna(c: Columna): P2[] {
  const d = c.dims ?? {};
  const g = (-(Number(d.giro) || 0) * Math.PI) / 180, cg = Math.cos(g), sg = Math.sin(g);
  const rot = (pts: P2[]): P2[] => pts.map(([x, y]) => [(x * cg - y * sg) / 100, (x * sg + y * cg) / 100]);
  if (c.forma === "C" && d.D) {
    return Array.from({ length: 32 }, (_, i) => [Math.cos((i / 32) * 2 * Math.PI) * d.D / 200, Math.sin((i / 32) * 2 * Math.PI) * d.D / 200] as P2);
  }
  if (c.forma === "T" && d.bf) {
    const { bf, h, tf, bw } = d, yf = h / 2 - tf;
    return rot([[-bw / 2, -h / 2], [bw / 2, -h / 2], [bw / 2, yf], [bf / 2, yf], [bf / 2, h / 2], [-bf / 2, h / 2], [-bf / 2, yf], [-bw / 2, yf]]);
  }
  if (c.forma === "L" && d.bx) {
    const { bx, by, tx, ty } = d, x0 = -bx / 2, y0 = -by / 2;
    return rot([[x0, y0], [bx / 2, y0], [bx / 2, y0 + ty], [x0 + tx, y0 + ty], [x0 + tx, by / 2], [x0, by / 2]]);
  }
  if (c.forma === "P" && c.contorno && c.contorno.length >= 3) return c.contorno.map(([u, w]): P2 => [u / 100, w / 100]);
  return [[-c.bx / 2, -c.by / 2], [c.bx / 2, -c.by / 2], [c.bx / 2, c.by / 2], [-c.bx / 2, c.by / 2]];
}

/** Huella de la columna en planta: su contorno real (R, T, L, C) girado `angulo` (eje local 2 respecto de +X). */
/**
 * Columna en su posición física (planos, 3D extruida, IFC): el eje analítico más el corrimiento del punto de inserción
 * de ETABS (`dx_fisico`, `dy_fisico`) y el movimiento hecho a mano en planta. El diseño sigue con `x`, `y`.
 */
export function columnaFisica<C extends Columna>(c: C, mov?: { dx: number; dy: number } | null): C {
  return { ...c, x: c.x + (c.dx_fisico ?? 0) + (mov?.dx ?? 0), y: c.y + (c.dy_fisico ?? 0) + (mov?.dy ?? 0) };
}

/** Viga en su eje físico: el analítico corrido `excentricidad` m hacia la normal (-uy, ux) del sentido 1→2. */
export function ejeFisico(x1: number, y1: number, x2: number, y2: number, exc: number | undefined): [number, number, number, number] {
  if (!exc) return [x1, y1, x2, y2];
  const L = Math.hypot(x2 - x1, y2 - y1) || 1, nx = -(y2 - y1) / L, ny = (x2 - x1) / L;
  return [x1 + nx * exc, y1 + ny * exc, x2 + nx * exc, y2 + ny * exc];
}

/** Cota superior (m) de una columna en su piso: la suya si termina antes del nivel (techo inclinado). */
export const topeColumna = (c: Columna | undefined, zNivel: number): number => c?.z_sup ?? zNivel;

/** Tramo recto del borde superior de un muro: su parte del contorno en planta y la cota del borde en cada punto. */
export interface FranjaMuro { pts: P2[]; cota: (x: number, y: number) => number }

/** Contorno en planta de un muro partido donde quiebra su borde superior (`tope`); vacío si el muro llega a su nivel. */
export const franjasMuro = (p: Placa, contorno: P2[]): FranjaMuro[] => franjasBorde(p, contorno);

/** Contorno en planta partido donde quiebra un borde [[d, z], …] a lo largo del eje (x1, y1)→(x2, y2): el superior de un muro o
 *  el fondo de una viga acartelada. */
export function franjasBorde(p: Pick<Placa, "x1" | "y1" | "x2" | "y2" | "tope">, contorno: P2[]): FranjaMuro[] {
  const t = p.tope ?? [], L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
  if (t.length < 2 || L < 1e-6) return [];
  const ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L, d = (x: number, y: number) => (x - p.x1) * ux + (y - p.y1) * uy;
  /** Parte del polígono con signo·(d − lim) ≥ 0. */
  const cortar = (pts: P2[], lim: number, signo: 1 | -1): P2[] => pts.flatMap((a, i) => {
    const b = pts[(i + 1) % pts.length], fa = signo * (d(...a) - lim), fb = signo * (d(...b) - lim), k = fa / (fa - fb);
    return [...(fa >= 0 ? [a] : []), ...(fa * fb < 0 ? [[a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k] as P2] : [])];
  });
  const tramos = t.slice(1).map((b, i) => [t[i], b]).filter(([a, b]) => b[0] - a[0] > 1e-6);
  return tramos.map(([a, b], i) => {
    // Los extremos siguen la misma pendiente hasta la cara del muro que cruza
    let pts = contorno;
    if (i > 0) pts = cortar(pts, a[0], 1);
    if (i < tramos.length - 1) pts = cortar(pts, b[0], -1);
    return { pts, cota: (x: number, y: number) => a[1] + ((b[1] - a[1]) * (d(x, y) - a[0])) / (b[0] - a[0]) };
  }).filter((f) => f.pts.length >= 3);
}

/** Cota del borde superior de un pier (sus paños en un piso) en cada punto de planta; undefined si llega a su nivel. */
export function topePier(placas: Placa[], zNivel: number): ((x: number, y: number) => number) | undefined {
  if (!placas.some((p) => p.tope?.length)) return undefined;
  return (x, y) => {
    let mejor = Infinity, z = zNivel;
    placas.forEach((p) => {
      const L = Math.hypot(p.x2 - p.x1, p.y2 - p.y1) || 1, ux = (p.x2 - p.x1) / L, uy = (p.y2 - p.y1) / L;
      const s = Math.min(L, Math.max(0, (x - p.x1) * ux + (y - p.y1) * uy)), dist = Math.hypot(x - p.x1 - ux * s, y - p.y1 - uy * s);
      if (dist >= mejor - 1e-6) return;
      mejor = dist;
      const t = p.tope ?? [], k = t.findIndex((q, i) => i > 0 && q[0] >= s - 1e-6 && q[0] - t[i - 1][0] > 1e-6);
      z = k > 0 ? t[k - 1][1] + ((t[k][1] - t[k - 1][1]) * (s - t[k - 1][0])) / (t[k][0] - t[k - 1][0]) : t.length ? t[t.length - 1][1] : zNivel;
    });
    return z;
  };
}

export function huellaColumna(c: Columna): P2[] {
  const a = ((c.angulo ?? 0) * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  return perfilColumna(c).map(([u, w]) => [c.x + u * ca - w * sa, c.y + u * sa + w * ca]);
}

/** Extensión en planta del modelo (ejes y elementos). */
export function extensionPlanta(ed: Edificio): { x0: number; x1: number; y0: number; y1: number } {
  const xs: number[] = [], ys: number[] = [];
  ed.ejes.forEach((e) => (e.orientacion === "X" ? xs : ys).push(e.coordenada));
  ed.columnas.forEach((c) => { xs.push(c.x); ys.push(c.y); });
  ed.placas.forEach((p) => { xs.push(p.x1, p.x2); ys.push(p.y1, p.y2); });
  ed.vigas.forEach((v) => { xs.push(v.x1, v.x2); ys.push(v.y1, v.y2); });
  if (!xs.length) xs.push(0, 10);
  if (!ys.length) ys.push(0, 10);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** Valores extremos de una envolvente de ETABS: [mínimo de *_min, máximo de *_max]. */
export function extremosFuerza(f: FuerzasElemento | null | undefined, campo: string): [number, number] {
  const mn = f?.[`${campo}_min`] ?? [], mx = f?.[`${campo}_max`] ?? [];
  return [mn.length ? Math.min(...mn) : 0, mx.length ? Math.max(...mx) : 0];
}

/** Ficha de una columna con sus fuerzas de ETABS (tooltip de planta y 3D). */
export function fichaColumna(c: Columna): string {
  const l = [`${c.label}${c.seccion ? ` · ${c.seccion}` : ` (${seccionTxt(c.bx, c.by)})`}`];
  l.push(...lineasFuerzas(c.fuerzas));
  return l.join("\n");
}

/** Líneas «P: mín / máx tonf», … de los campos presentes en la envolvente. */
export function lineasFuerzas(f: FuerzasElemento | null | undefined): string[] {
  if (!f) return [];
  return ([["P", "tonf"], ["M3", "tonf-m"], ["M2", "tonf-m"], ["V2", "tonf"], ["V3", "tonf"]] as const)
    .filter(([k]) => f[`${k}_max`]?.length)
    .map(([k, u]) => { const [mn, mx] = extremosFuerza(f, k); return `${k}: ${fmt2(mn)} / ${fmt2(mx)} ${u}`; });
}

/** Formato de cotas al estilo de planos peruanos: .50, .075, 5.20. */
export function formatoCota(v: number): string {
  const r = Math.round(v * 1000) / 1000;
  const s = Math.abs(r * 100 - Math.round(r * 100)) > 1e-6 ? r.toFixed(3) : r.toFixed(2);
  return s.startsWith("0.") ? s.slice(1) : s.startsWith("-0.") ? `-${s.slice(2)}` : s;
}

/** Nombre de combinación como en toda la app, sin espacios alrededor de los signos: «1.25(CM+CV)+SX», «CM+CV+0.8SX». */
export const nombreCombo = (t: string): string => t.replace(/\s*([+\-±])\s*/g, "$1");

/** Sección con la notación de los planos: «.30x.60» (b y h en m). */
export const seccionTxt = (b: number, h: number): string => `${formatoCota(b)}x${formatoCota(h)}`;

/** Nombre de una viga con su sección en notación de plano: «VIGA Eje C (0.30x0.60) (T1)» → «VIGA Eje C (.30x.60) (T1)». */
export const nombreViga = (nombre: string): string =>
  nombre.replace(/\((\d*\.?\d+)x(\d*\.?\d+)\)/, (_, b: string, h: string) => `(${seccionTxt(Number(b), Number(h))})`);

/** Número escrito por el usuario: acepta coma o punto decimal; vacío, no numérico o fuera de [min, max] → `previo`. */
export function leerNumero(texto: string, previo: number, rango: { min?: number; max?: number } = {}): number {
  const s = texto.trim().replace(",", ".");
  const v = Number(s);
  if (s === "" || !Number.isFinite(v)) return previo;
  if ((rango.min !== undefined && v < rango.min) || (rango.max !== undefined && v > rango.max)) return previo;
  return v;
}

export const fmt2 = (v: number): string => (Math.abs(v) < 0.005 ? "0.00" : v.toFixed(2));

/** Diámetro con símbolo Ø como en los planos: 2Ø5/8". */
export const txtBarra = (n: number, d: string): string => `${n}Ø${d}`;

export type CajaTexto = [number, number, number, number];

/** Ancho aproximado (px) de un texto de pantalla (Segoe UI) de tamaño `size`: el punto, la coma y los dos puntos miden
 *  ~0.4 de una cifra y la arroba ~1.7 (una cota «.55» no ocupa tres cifras); un subíndice «Δ_{CV}», ¾ de su largo. */
export const anchoTexto = (s: string, size: number): number =>
  [...s.replace(/_\{([^}]*)\}/g, (_, q: string) => q.slice(0, Math.ceil(q.length * 0.75)))]
    .reduce((w, c) => w + (".,:;".includes(c) ? 0.4 : c === "@" ? 1.7 : 1), 0) * size * 0.56;

/**
 * Abscisa (px) de una etiqueta sobre una barra, donde no tape otra ya colocada: prueba posiciones a lo largo de cada
 * rango, en orden de preferencia, y se queda con la de menor solape. Registra su caja en `ocupadas`.
 */
export function ubicarEtiqueta(rangos: [number, number][], yBase: number, ancho: number, alto: number, ocupadas: CajaTexto[]): number {
  let mejor = 0, solapeMin = Infinity;
  rangos.forEach(([a, b]) => {
    [0.5, 0.35, 0.65, 0.2, 0.8].forEach((f) => {
      const x = a + (b - a) * f;
      const solape = ocupadas.reduce((s, [x0, y0, x1, y1]) => {
        const dx = Math.min(x + ancho / 2, x1) - Math.max(x - ancho / 2, x0), dy = Math.min(yBase + 1, y1) - Math.max(yBase - alto, y0);
        return s + (dx > 0 && dy > 0 ? dx * dy : 0);
      }, 0);
      if (solape < solapeMin - 1e-6) { solapeMin = solape; mejor = x; }
    });
  });
  ocupadas.push([mejor - ancho / 2, yBase - alto, mejor + ancho / 2, yBase + 1]);
  return mejor;
}

/** Rótulo de una barra del alzado (px): dónde puede ir (tramos de la barra) y a qué altura está la barra. */
export interface RotuloBarra {
  id: string;
  rangos: [number, number][];
  yBarra: number;
  /** El rótulo va de preferencia bajo la barra (barras de arriba) o sobre ella (barras de abajo). */
  abajo: boolean;
  ancho: number;
  alto: number;
}
/** Tramo horizontal dibujado de una barra (px), para que los rótulos de las demás no lo tapen. */
export interface LineaBarra { id: string; x0: number; x1: number; y: number }
/** Línea base del rótulo y, si tuvo que alejarse de su barra, la guía [x, y1, x, y2] hasta ella. */
export interface UbicacionRotulo { x: number; y: number; guia: [number, number, number, number] | null }

const PASO_NIVEL_ROTULO = 11;   // px entre niveles cuando el rótulo se aleja de su barra

/**
 * Rótulos de bastones sin encimarse: primero los de menos espacio (bastones cortos); para cada uno se prueban
 * posiciones a lo largo de la barra, a su lado habitual, al otro lado y alejándose por niveles. Se evita tapar otros
 * rótulos (`ocupadas`, ya con los de las corridas) y las líneas de las demás barras. Si se aleja, lleva una guía fina
 * hasta su barra para que se sepa de quién es. Registra cada caja en `ocupadas`.
 */
export function ubicarRotulosBarras(rotulos: RotuloBarra[], lineas: LineaBarra[], ocupadas: CajaTexto[]): Map<string, UbicacionRotulo> {
  const res = new Map<string, UbicacionRotulo>();
  const libre = (r: RotuloBarra) => r.rangos.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);
  [...rotulos].sort((p, q) => libre(p) - libre(q)).forEach((r) => {
    let mejor: { costo: number; u: UbicacionRotulo; caja: CajaTexto } | null = null;
    const rangos = r.rangos.length ? r.rangos : [[0, 0] as [number, number]];
    for (const [lado, castigoLado] of [[r.abajo ? 1 : -1, 0], [r.abajo ? -1 : 1, 40]] as const) {
      for (let nivel = 0; nivel <= 2; nivel++) {
        // Línea base: bajo la barra el texto cuelga de ella; sobre la barra se apoya en ella
        const y = lado > 0 ? r.yBarra + 9 + nivel * PASO_NIVEL_ROTULO : r.yBarra - 3 - nivel * PASO_NIVEL_ROTULO;
        for (const [a, b] of rangos) {
          for (const f of [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]) {
            // Dentro del bastón si cabe; si es más corto que el texto, centrado en él
            const x = b - a > r.ancho ? Math.min(b - r.ancho / 2, Math.max(a + r.ancho / 2, a + (b - a) * f)) : (a + b) / 2;
            const caja: CajaTexto = [x - r.ancho / 2 - 1, y - r.alto - 1, x + r.ancho / 2 + 1, y + 2];
            const choques = ocupadas.filter(([x0, y0, x1, y1]) => x0 < caja[2] && caja[0] < x1 && y0 < caja[3] && caja[1] < y1).length;
            const cruces = lineas.filter((l) => l.id !== r.id && l.y > caja[1] && l.y < caja[3] && l.x0 < caja[2] && caja[0] < l.x1).length;
            const costo = choques * 1000 + cruces * 300 + castigoLado + nivel * 60 + Math.abs(f - 0.5) * 10;
            if (!mejor || costo < mejor.costo) {
              // Pegado a su barra (de cualquier lado) se entiende solo; alejado, lleva guía
              const guia: [number, number, number, number] | null = nivel === 0 ? null
                : [x, r.yBarra, x, lado > 0 ? caja[1] : caja[3]];
              mejor = { costo, u: { x, y, guia }, caja };
            }
            if (costo < 1) break;
          }
          if (mejor && mejor.costo < 1) break;
        }
        if (mejor && mejor.costo < 1) break;
      }
      if (mejor && mejor.costo < 1) break;
    }
    if (mejor) {
      ocupadas.push(mejor.caja);
      res.set(r.id, mejor.u);
    }
  });
  return res;
}

/** Polilínea dibujada (px). */
export type Trazo = [number, number][];

/** Lugar posible de un texto: punto de la línea base y alineación horizontal. */
export interface LugarTexto { x: number; y: number; anchor: "start" | "middle" | "end" }

/** Caja (px) de un texto de `ancho` y `alto` con su línea base en `l.y`, agrandada en `holgura`. */
export function cajaTexto(l: LugarTexto, ancho: number, alto: number, holgura = 0): CajaTexto {
  const x0 = l.anchor === "start" ? l.x : l.anchor === "end" ? l.x - ancho : l.x - ancho / 2;
  return [x0 - holgura, l.y - alto * 0.8 - holgura, x0 + ancho + holgura, l.y + alto * 0.2 + holgura];
}

/** ¿El segmento a-b toca la caja? (recorte de Liang-Barsky) */
function segmentoEnCaja([ax, ay]: [number, number], [bx, by]: [number, number], [x0, y0, x1, y1]: CajaTexto): boolean {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]] as const) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
}

/**
 * Primer lugar donde el texto no toca ninguna curva ni otro texto, con `holgura` px de aire; si ninguno queda libre,
 * el de menos choques. Registra su caja en `ocupadas`.
 */
export function ubicarRotulo(lugares: LugarTexto[], ancho: number, alto: number, trazos: Trazo[], ocupadas: CajaTexto[], holgura = 2.5): LugarTexto {
  let mejor = lugares[0], choquesMin = Infinity;
  for (const l of lugares) {
    const c = cajaTexto(l, ancho, alto, holgura);
    let choques = ocupadas.filter(([x0, y0, x1, y1]) => x0 < c[2] && c[0] < x1 && y0 < c[3] && c[1] < y1).length * 2;
    for (const t of trazos) for (let i = 0; i < t.length - 1; i++) if (segmentoEnCaja(t[i], t[i + 1], c)) { choques++; break; }
    if (choques < choquesMin) { choquesMin = choques; mejor = l; }
    if (!choques) break;
  }
  ocupadas.push(cajaTexto(mejor, ancho, alto));
  return mejor;
}

export interface TramoEnPlanta {
  idx: number;
  s0: number;   // abscisa a lo largo de la viga (m) de la cara izquierda del tramo
  L: number;
}

/** Ubicación de cada tramo a lo largo de la viga (desde la cara exterior del primer apoyo). */
export function tramosEnPlanta(v: VigaEdificio): TramoEnPlanta[] {
  const res: TramoEnPlanta[] = [];
  let s = v.viga.apoyos[0].dimension_paralela;
  v.viga.tramos.forEach((t, k) => {
    res.push({ idx: k, s0: s, L: t.L_n });
    s += t.L_n + v.viga.apoyos[k + 1].dimension_paralela;
  });
  return res;
}

/** ¿Este muro es de lo que se está diseñando? Placas: concreto; albañilería: su material en el modelo. */
export const placaEnModo = (p: Placa, modo: ModoDiseno): boolean =>
  (modo === "placas" && p.material !== "albanileria") || (modo === "albanileria" && p.material === "albanileria");

/** Fuerzas de columnas y muros que se dibujan (envolventes de ETABS). */
export type ClaveFuerza = "P" | "M3" | "V2" | "M2" | "V3";
/** La fuerza que piden los botones de la vista (M33, V22, M22, V33, P), o null. */
export const claveFuerzaVista = (v: { p: boolean; m33: boolean; v22: boolean; m22?: boolean; v33?: boolean }): ClaveFuerza | null =>
  v.p ? "P" : v.m33 ? "M3" : v.v22 ? "V2" : v.m22 ? "M2" : v.v33 ? "V3" : null;
/** Nombre largo de cada fuerza en las leyendas. */
export const NOMBRE_FUERZA: Record<ClaveFuerza, string> = {
  P: "fuerza axial P", M3: "momento flector M3-3", V2: "fuerza cortante V2-2", M2: "momento flector M2-2", V3: "fuerza cortante V3-3",
};

/** Valor representativo de una fuerza: la mayor compresión en P; el mayor valor absoluto en los demás. */
export function valorFuerza(f: FuerzasElemento | null | undefined, clave: ClaveFuerza): number {
  const [mn, mx] = extremosFuerza(f, clave);
  return clave === "P" || Math.abs(mn) > Math.abs(mx) ? mn : mx;
}

/** Nudos extremos del pórtico en el modelo de barras. Sin ellos (modelo demo), el eje de sus apoyos extremos. */
export function nudosViga(v: VigaEdificio): [number, number, number, number] {
  if (v.nodos?.length === 4) return v.nodos as [number, number, number, number];
  const ap = v.viga.apoyos, L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1);
  const a = puntoViga(v, ap[0].dimension_paralela / 2), b = puntoViga(v, L - ap[ap.length - 1].dimension_paralela / 2);
  return [a[0], a[1], b[0], b[1]];
}

/** Punto en planta a una abscisa s a lo largo de la viga y desplazado n (m) según la normal (+y para X, -x para Y). */
/**
 * Vigas del mismo nivel que cruzan o llegan a algún tramo de `v`, con su corte en elevación: el rectángulo real b × h de
 * esa viga (si cruza en diagonal, su ancho medido a lo largo de `v`). Se excluyen los cruces sobre un apoyo (quedan
 * dentro de la columna) y las vigas casi paralelas.
 */
export function vigasCruzadas(ed: Edificio, v: VigaEdificio, tramos: { x_inicio: number; x_fin: number }[]): VigaCruzada[] {
  const L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1) || 1;
  const ux = (v.x2 - v.x1) / L, uy = (v.y2 - v.y1) / L;
  const sDe = (x: number, y: number) => (x - v.x1) * ux + (y - v.y1) * uy;
  const nDe = (x: number, y: number) => -(x - v.x1) * uy + (y - v.y1) * ux;
  const holgura = v.b / 200 + 0.15;   // la que llega en T termina en el eje o en la cara de esta viga
  const cruces: { s: number; ancho: number; h: number; etiqueta: string }[] = [];
  const probar = (x1: number, y1: number, x2: number, y2: number, nombre: string, seccion: (so: number) => { b: number; h: number }) => {
    const Lo = Math.hypot(x2 - x1, y2 - y1);
    if (Lo < 1e-3) return;
    const n1 = nDe(x1, y1), dn = nDe(x2, y2) - n1, seno = Math.abs(dn) / Lo;
    if (seno < 0.5) return;
    const so = (-n1 / dn) * Lo;
    if (so < -holgura / seno || so > Lo + holgura / seno) return;
    const s = sDe(x1 + ((x2 - x1) * so) / Lo, y1 + ((y2 - y1) * so) / Lo);
    if (!tramos.some((t) => s > t.x_inicio && s < t.x_fin)) return;
    const q = seccion(so);
    cruces.push({ s, ancho: q.b / 100 / seno, h: q.h / 100, etiqueta: `${nombre} (${seccionTxt(q.b / 100, q.h / 100)})` });
  };
  ed.vigas.filter((o) => o.id_viga !== v.id_viga && o.nivel === v.nivel).forEach((o) => {
    const tps = tramosEnPlanta(o);
    probar(o.x1, o.y1, o.x2, o.y2, o.label, (so) => {
      const tp = tps.find((q) => so >= q.s0 && so <= q.s0 + q.L);
      const t = tp ? o.viga.tramos[tp.idx] : undefined;
      return { b: t?.b ?? o.b, h: t?.h ?? o.h };
    });
  });
  (ed.vigas_secundarias ?? []).filter((o) => o.nivel === v.nivel).forEach((o) => probar(o.x1, o.y1, o.x2, o.y2, o.label, () => o));
  const unidos: typeof cruces = [];
  cruces.sort((a, b) => a.s - b.s).forEach((c) => {
    const u = unidos[unidos.length - 1];
    if (u && c.s - u.s < 0.05) { u.ancho = Math.max(u.ancho, c.ancho); u.h = Math.max(u.h, c.h); u.etiqueta += ` · ${c.etiqueta}`; } else unidos.push({ ...c });
  });
  return unidos.map(({ s, ancho, h, etiqueta }) => {
    const x0 = s - ancho / 2, x1 = s + ancho / 2;
    return { x_inicio: x0, x_fin: x1, contorno: [[x0, 0], [x1, 0], [x1, h], [x0, h]], etiqueta };
  });
}

/**
 * Por cada tramo de apoyo [x0, x1] de la viga, medido desde el extremo (x1, y1): ¿hay columna o placa en el nivel de arriba?
 * Se compara por posición, porque un apoyo puede fundir varios elementos y su rótulo no es único por piso.
 */
export function apoyosContinuanArriba(ed: Edificio, v: VigaEdificio, apoyos: { x_inicio: number; x_fin: number }[]): boolean[] {
  const niveles = [...ed.niveles].sort((a, b) => a.z - b.z);
  const superior = niveles[niveles.findIndex((n) => n.nombre === v.nivel) + 1]?.nombre;
  if (!superior) return apoyos.map(() => false);
  const TOL = 0.10;
  const L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1) || 1;
  const ux = (v.x2 - v.x1) / L, uy = (v.y2 - v.y1) / L;
  const sDe = (x: number, y: number) => (x - v.x1) * ux + (y - v.y1) * uy;
  const nDe = (x: number, y: number) => -(x - v.x1) * uy + (y - v.y1) * ux;
  // Tramo de la viga que ocupa cada elemento del nivel superior
  const ocupado: [number, number][] = [];
  ed.columnas.filter((c) => c.nivel === superior || c.nivel == null).forEach((c) => {
    const par = (Math.abs(ux) * c.bx + Math.abs(uy) * c.by) / 2, perp = (Math.abs(uy) * c.bx + Math.abs(ux) * c.by) / 2;
    const s = sDe(c.x, c.y);
    if (Math.abs(nDe(c.x, c.y)) <= perp + TOL) ocupado.push([s - par, s + par]);
  });
  ed.placas.filter((q) => q.nivel === superior || q.nivel == null).forEach((q) => {
    const n1 = nDe(q.x1, q.y1), dn = nDe(q.x2, q.y2) - n1, w = q.espesor / 2 + TOL;
    let t0 = 0, t1 = 1;
    if (Math.abs(dn) < 1e-6) {
      if (Math.abs(n1) > w) return;
    } else {
      const [a, b] = [(-w - n1) / dn, (w - n1) / dn].sort((p, r) => p - r);
      t0 = Math.max(0, a);
      t1 = Math.min(1, b);
      if (t0 > t1) return;
    }
    const s1 = sDe(q.x1 + (q.x2 - q.x1) * t0, q.y1 + (q.y2 - q.y1) * t0), s2 = sDe(q.x1 + (q.x2 - q.x1) * t1, q.y1 + (q.y2 - q.y1) * t1);
    ocupado.push([Math.min(s1, s2), Math.max(s1, s2)]);
  });
  return apoyos.map((a) => ocupado.some(([s0, s1]) => s0 <= a.x_fin + TOL && s1 >= a.x_inicio - TOL));
}

/**
 * Eje de la grilla al que pertenece cada apoyo de una viga: el eje que cruza la viga dentro del ancho del apoyo
 * (más 5 cm). `s` es la abscisa del eje a lo largo de la viga (m, desde la cara exterior del primer apoyo); null si
 * el apoyo no cae en ningún eje.
 */
export function ejesDeApoyos(ed: Edificio, v: VigaEdificio, apoyos: { x_inicio: number; x_fin: number }[]): ({ nombre: string; s: number } | null)[] {
  const L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1) || 1;
  const ux = (v.x2 - v.x1) / L, uy = (v.y2 - v.y1) / L;
  return apoyos.map((a) => {
    const medio = (a.x_inicio + a.x_fin) / 2, tol = (a.x_fin - a.x_inicio) / 2 + 0.05;
    let mejor: { nombre: string; s: number } | null = null, dMin = Infinity;
    ed.ejes.forEach((ej) => {
      // Eje «X»: línea x = coordenada; eje «Y»: línea y = coordenada. Solo los que cruzan la viga
      const comp = ej.orientacion === "X" ? ux : uy;
      if (Math.abs(comp) < 0.3) return;
      const s = (ej.coordenada - (ej.orientacion === "X" ? v.x1 : v.y1)) / comp;
      const d = Math.abs(s - medio);
      if (d <= tol && d < dMin) { dMin = d; mejor = { nombre: ej.nombre, s }; }
    });
    return mejor;
  });
}

export function puntoViga(v: VigaEdificio, s: number, n = 0): [number, number] {
  const L = Math.hypot(v.x2 - v.x1, v.y2 - v.y1) || 1;
  const ux = (v.x2 - v.x1) / L;
  const uy = (v.y2 - v.y1) / L;
  return [v.x1 + ux * s - uy * n, v.y1 + uy * s + ux * n];
}

/** Trazo SVG de muros unidos (`unirMuros`): todos sus contornos con el mismo sentido, para rellenarlos como una sola
 *  figura con `fill-rule="nonzero"`, sin las costuras ni diagonales de los encuentros. Igual en todas las plantas. */
export function trazoMurosUnidos(contornos: P2[][], P: (q: P2) => string): string {
  return contornos.filter((c) => c.length > 2).map((c) => {
    const area = c.reduce((s, a, k) => { const b = c[(k + 1) % c.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0);
    return `M${(area < 0 ? [...c].reverse() : c).map(P).join("L")}Z`;
  }).join("");
}

/** Cada borde exterior de los muros unidos, con el muro (paño) cuyo eje está más cerca de su punto medio. */
export function repartirBordes<T extends { x1: number; y1: number; x2: number; y2: number }>(bordes: [P2, P2][], muros: T[]): Map<T, [P2, P2][]> {
  const r = new Map<T, [P2, P2][]>();
  if (!muros.length) return r;
  const dist = (q: T, m: P2) => {
    const dx = q.x2 - q.x1, dy = q.y2 - q.y1, l2 = dx * dx + dy * dy || 1;
    const u = Math.max(0, Math.min(1, ((m[0] - q.x1) * dx + (m[1] - q.y1) * dy) / l2));
    return Math.hypot(m[0] - q.x1 - u * dx, m[1] - q.y1 - u * dy);
  };
  bordes.forEach(([a, b]) => {
    const m: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], q = muros.reduce((s, t) => (dist(t, m) < dist(s, m) ? t : s));
    r.set(q, [...(r.get(q) ?? []), [a, b]]);
  });
  return r;
}
