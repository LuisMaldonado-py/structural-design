// Texturas procedurales de la vista 3D a escala real: las mallas que las usan llevan UV en metros del mundo (uvMundo), así
// que cada textura fija su repetición una sola vez. Se crean una vez y las comparten todas las mallas
// (`userData.compartida`: no se liberan con el modelo). Con mipmaps y filtrado anisótropo el aparejo se funde en su color
// medio a la distancia, sin moiré.
import * as THREE from "three";
import { REALISTA_3D } from "./colores";

/** «app»: unidad blanca y junta gris, el color lo pone la paleta; «realista»: cada unidad con su tono de arcilla, su
 *  rayado y su junta de mortero hundida (con su relieve en `userData.relieve`). */
export type EstiloTextura = "app" | "realista";

const UNIDADES = 4, HILADAS = 8;            // celda de la textura: 4 unidades × 8 hiladas, sin costuras al repetirse
const PX_UNIDAD = 128, PX_HILADA = 64;
/** Lado (m) del ladrillo de techo de los aligerados. */
export const LADRILLO_TECHO = 0.30;
const hechas = new Map<string, THREE.Texture>();

/** Azar con semilla: la misma textura en cada carga. */
function azar(semilla: number): () => number {
  let s = semilla >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

function compartida(clave: string, w: number, h: number, anisotropia: number, dibujar: (ctx: CanvasRenderingContext2D) => void): THREE.Texture {
  let t = hechas.get(clave);
  if (!t) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    dibujar(c.getContext("2d")!);
    t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = anisotropia;
    t.userData.compartida = true;
    hechas.set(clave, t);
  }
  return t;
}

/** Ruido suave de −1 a 1 con `nx` × `ny` celdas, que se repite sin costuras. */
function ruido(w: number, h: number, nx: number, ny: number, r: () => number): Float32Array {
  const red = new Float32Array(nx * ny), out = new Float32Array(w * h), i0 = new Int32Array(w), i1 = new Int32Array(w), fx = new Float32Array(w);
  for (let k = 0; k < red.length; k++) red[k] = r() * 2 - 1;
  const paso = (k: number, n: number, m: number) => { const q = (k * m) / n, i = q | 0, f = q - i; return { i, f: f * f * (3 - 2 * f) }; };
  for (let x = 0; x < w; x++) { const { i, f } = paso(x, w, nx); i0[x] = i; i1[x] = (i + 1) % nx; fx[x] = f; }
  const fila = new Float32Array(nx);
  for (let y = 0, p = 0; y < h; y++) {
    const { i, f } = paso(y, h, ny), a = i * nx, b = ((i + 1) % ny) * nx;
    for (let k = 0; k < nx; k++) fila[k] = red[a + k] * (1 - f) + red[b + k] * f;
    for (let x = 0; x < w; x++, p++) { const v = fila[i0[x]]; out[p] = v + (fila[i1[x]] - v) * fx[x]; }
  }
  return out;
}

/** Grano fino de −1 a 1: una baldosa de 256 × 256 leída con `(y & 255) << 8 | x & 255`. */
const GRANO = (() => { const r = azar(3); return Float32Array.from({ length: 65536 }, () => (r() + r()) - 1); })();

/** Textura calculada punto a punto, con su relieve (mapa de normales) en `userData.relieve`. `pintar` llena el color
 *  (sRGB, 0–255) y la altura (en puntos de la textura); la fila 0 es la de abajo. */
function calculada(clave: string, w: number, h: number, anisotropia: number, pintar: (rgba: Uint8ClampedArray, alto: Float32Array) => void): THREE.Texture {
  let t = hechas.get(clave);
  if (!t) {
    const rgba = new Uint8ClampedArray(w * h * 4), alto = new Float32Array(w * h), nor = new Uint8Array(w * h * 4);
    pintar(rgba, alto);
    for (let y = 0, k = 0; y < h; y++) {
      const f = y * w, sube = ((y + 1) % h) * w, baja = ((y + h - 1) % h) * w;
      for (let x = 0; x < w; x++, k += 4) {
        const dx = (alto[f + (x ? x - 1 : w - 1)] - alto[f + (x + 1 < w ? x + 1 : 0)]) / 2, dy = (alto[baja + x] - alto[sube + x]) / 2;
        const l = 127.5 / Math.sqrt(dx * dx + dy * dy + 1);
        nor[k] = 127.5 + dx * l; nor[k + 1] = 127.5 + dy * l; nor[k + 2] = 127.5 + l; nor[k + 3] = 255;
        rgba[k + 3] = 255;
      }
    }
    const crear = (datos: Uint8Array | Uint8ClampedArray, color: boolean) => {
      const q = new THREE.DataTexture(datos, w, h, THREE.RGBAFormat);
      Object.assign(q, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter,
        generateMipmaps: true, anisotropy: anisotropia, needsUpdate: true });
      if (color) q.colorSpace = THREE.SRGBColorSpace;
      q.userData.compartida = true;
      return q;
    };
    t = crear(rgba, true);
    t.userData.relieve = crear(nor, false);
    hechas.set(clave, t);
  }
  return t;
}

const suave = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Aparejo realista: 8 hiladas pares e impares trabadas, unos 2 m de muro sin repetirse. Cada unidad, con su tono de
 *  cocción, el rayado fino de su cara y sus aristas gastadas; la junta, hundida y más clara. */
function aparejoRealista(modulo: number, hilada: number, anisotropia: number): THREE.Texture {
  const PX = 640, pu = Math.round(modulo * PX), ph = Math.round(hilada * PX), nu = Math.max(4, Math.round(2 / modulo)), nh = 16, W = pu * nu, H = ph * nh;
  const t = calculada(`aparejo|${modulo.toFixed(3)}|${hilada.toFixed(3)}`, W, H, anisotropia, (rgba, alto) => {
    const r = azar(17), junta = 0.011 * PX / 2, arcilla = REALISTA_3D.arcilla.map(rgb), mortero = rgb(REALISTA_3D.mortero);
    const mancha = ruido(W, H, nu * 3, nh * 2, r), raya = ruido(W, H, nu * 2, nh * 9, r), borde = ruido(W, H, W >> 4, H >> 4, r);
    for (let i = 0; i < nh; i++) for (let j = 0; j < nu; j++) {
      // Cada unidad: su color (mezcla de dos tonos de arcilla), un poco de giro y si sobresale o se mete
      const a = arcilla[Math.floor(r() * arcilla.length)], b = arcilla[Math.floor(r() * arcilla.length)], q = r(), v = 0.94 + r() * 0.12;
      const [c0, c1, c2] = a.map((w, c) => (w * q + b[c] * (1 - q)) * v), giro = (r() - 0.5) * 0.02, fuera = r() * 1.2, x0 = j * pu + W - (i % 2 ? pu >> 1 : 0);
      for (let yy = 0; yy < ph; yy++) for (let xx = 0; xx < pu; xx++) {
        const x = (x0 + xx) % W, y = i * ph + yy, p = y * W + x, k = 4 * p, g = GRANO[((y & 255) << 8) | (x & 255)], m = mancha[p];
        const ax = Math.min(xx + 0.5, pu - xx - 0.5) - junta, ay = Math.min(yy + 0.5, ph - yy - 0.5) - junta + giro * (xx - pu / 2);
        // Distancia al canto de la unidad (esquinas redondeadas), con el canto algo irregular
        const d = (ax < 3 && ay < 3 ? 3 - Math.sqrt((3 - ax) * (3 - ax) + (3 - ay) * (3 - ay)) : Math.min(ax, ay)) + borde[p] * 0.8;
        const dentro = d > 0.9 ? 1 : suave(-0.6, 0.9, d), canto = d > 5 ? 1 : suave(0, 5, d), fr = 1 - dentro;
        const tono = (1 + m * 0.10 + raya[p] * 0.07 + g * 0.07) * (0.80 + 0.20 * canto) * dentro, tm = (1 + m * 0.05 + g * 0.09) * fr;
        rgba[k] = c0 * tono + mortero[0] * tm; rgba[k + 1] = c1 * tono + mortero[1] * tm; rgba[k + 2] = c2 * tono + mortero[2] * tm;
        alto[p] = dentro * (2.2 + canto * 1.6 + fuera + raya[p] * 0.35 + g * 0.35) + fr * g * 0.6;
      }
    }
  });
  t.repeat.set(1 / (nu * modulo), 1 / (nh * hilada));
  (t.userData.relieve as THREE.Texture).repeat.copy(t.repeat);
  return t;
}

/** Aparejo trabado de ladrillo (juntas verticales a media unidad entre hiladas): `modulo`, largo de la unidad con su
 *  junta (m, soga o cabeza), y `hilada`, su alto (m). La junta mide ≈ 1 cm. */
export function texturaLadrillo(estilo: EstiloTextura, modulo: number, hilada: number, anisotropia = 1): THREE.Texture {
  if (estilo === "realista") return aparejoRealista(modulo, hilada, anisotropia);
  const t = compartida(`ladrillo|${estilo}|${modulo.toFixed(3)}`, UNIDADES * PX_UNIDAD, HILADAS * PX_HILADA, anisotropia, (ctx) => {
    const W = UNIDADES * PX_UNIDAD, H = HILADAS * PX_HILADA;
    const junta = Math.max(4, Math.round(PX_HILADA * 0.1));
    ctx.fillStyle = "#a3a3a3";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < HILADAS; i++) {
      const y = i * PX_HILADA, desfase = i % 2 ? PX_UNIDAD / 2 : 0;
      for (let j = -1; j <= UNIDADES; j++) ctx.fillRect(j * PX_UNIDAD + desfase + junta / 2, y + junta / 2, PX_UNIDAD - junta, PX_HILADA - junta);
    }
  });
  t.repeat.set(1 / (UNIDADES * modulo), 1 / (HILADAS * hilada));
  return t;
}

/** Concreto caravista sobre blanco (el color lo pone el material), 2 m de lado: manchas de humedad y de desencofrado,
 *  grano de la pasta y poros sueltos. `rustico`: concreto ciclópeo, vaciado contra el terreno, con sus piedras a la vista. */
export function texturaConcreto(anisotropia = 1, rustico = false): THREE.Texture {
  const N = 1024;
  const t = calculada(`concreto|${rustico}`, N, N, anisotropia, (rgba, alto) => {
    const r = azar(rustico ? 9 : 5), grande = ruido(N, N, 5, 5, r), medio = ruido(N, N, 17, 17, r), chico = ruido(N, N, 90, 90, r);
    // Regueros verticales de la lechada: manchas estiradas en altura
    const reguero = ruido(N, N, 60, 5, r), k0 = rustico ? 1.35 : 1;
    for (let p = 0; p < N * N; p++) {
      const g = GRANO[((p >> 10 & 255) << 8) | (p & 255)], v = 236 * (1 + k0 * (grande[p] * 0.045 + medio[p] * 0.04 + chico[p] * 0.022 + g * 0.035) + reguero[p] * 0.02), k = 4 * p;
      rgba[k] = v; rgba[k + 1] = v * 0.995; rgba[k + 2] = v * (0.985 + medio[p] * 0.008);
      alto[p] = k0 * (medio[p] * 1.2 + chico[p] * 0.7 + g * 0.22);
    }
    /** Mancha redonda (poro o piedra) que tiñe por `tinte` y levanta o hunde `h`; pasa de un borde al otro. */
    const redondo = (cx: number, cy: number, rad: number, tinte: number, h: number, achate = 1) => {
      const R = Math.ceil(rad) + 1;
      for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
        const f = 1 - suave(0.75, 1, Math.hypot(x, y * achate) / rad + chico[(((cy + y) & (N - 1)) * N) + ((cx + x) & (N - 1))] * 0.12);
        if (f <= 0) continue;
        const p = ((cy + y) & (N - 1)) * N + ((cx + x) & (N - 1)), q = 1 + (tinte - 1) * f;
        for (let c = 0; c < 3; c++) rgba[4 * p + c] *= q;
        alto[p] += h * f;
      }
    };
    const N1 = (q: number) => Math.floor(r() * q);
    if (rustico) for (let i = 0; i < 90; i++) redondo(N1(N), N1(N), 14 + r() * 38, 0.90 + r() * 0.17, 1, 1 + r() * 0.8);
    for (let i = 0; i < (rustico ? 500 : 420); i++) redondo(N1(N), N1(N), 0.8 + r() * r() * 2.6, 0.62 + r() * 0.2, -1.6);
  });
  t.repeat.set(0.5, 0.5);
  (t.userData.relieve as THREE.Texture).repeat.copy(t.repeat);
  return t;
}

/** Ladrillo de techo visto desde abajo: unidades de 30 × 30 en damero recto con sus estrías; la textura mide 1.20 m. */
export function texturaTecho(anisotropia = 1): THREE.Texture {
  const N = 4, pu = 160, W = N * pu;
  const t = calculada("techo", W, W, anisotropia, (rgba, alto) => {
    const r = azar(23), mancha = ruido(W, W, 14, 14, r), arcilla = REALISTA_3D.arcilla.map(rgb);
    const tonos = Array.from({ length: N * N }, () => { const a = arcilla[Math.floor(r() * arcilla.length)], k = 0.9 + r() * 0.16; return a.map((v) => v * k); });
    for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
      const p = y * W + x, g = GRANO[((y & 255) << 8) | (x & 255)], i = Math.floor(y / pu), j = Math.floor(x / pu), fx = x - j * pu, fy = y - i * pu;
      const d = Math.min(fx, fy, pu - 1 - fx, pu - 1 - fy), dentro = suave(1, 3, d);
      const estria = suave(0.55, 0.9, Math.abs(Math.sin((fy / pu) * Math.PI * 7))), k = 4 * p, c0 = tonos[i * N + j];
      const f = (0.93 + 0.12 * estria) * (1 + mancha[p] * 0.08 + g * 0.06) * (0.55 + 0.45 * dentro);
      for (let c = 0; c < 3; c++) rgba[k + c] = c0[c] * f;
      alto[p] = dentro * 3 + estria * 1.4 + g * 0.3;
    }
  });
  t.repeat.set(1 / (N * LADRILLO_TECHO), 1 / (N * LADRILLO_TECHO));
  (t.userData.relieve as THREE.Texture).repeat.copy(t.repeat);
  return t;
}

/** UV en metros del mundo: en las caras verticales, u a lo largo de la cara y v la altura sobre `z0`; en las horizontales,
 *  la planta. `matriz`: la de la malla en el mundo. Así una sola textura vale para cualquier malla, con el aparejo a
 *  escala real y sus hiladas desde el arranque del muro. */
export function uvMundo(geo: THREE.BufferGeometry, matriz: THREE.Matrix4, z0 = 0): void {
  const pos = geo.getAttribute("position"), nor = geo.getAttribute("normal");
  if (!pos || !nor) return;
  const nm = new THREE.Matrix3().getNormalMatrix(matriz), p = new THREE.Vector3(), n = new THREE.Vector3();
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).applyMatrix4(matriz);
    n.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize();
    const horizontal = Math.abs(n.z) > 0.7;
    uv[2 * i] = horizontal ? p.x : p.y * n.x - p.x * n.y;
    uv[2 * i + 1] = horizontal ? p.y : p.z - z0;
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** UV de un muro de ladrillo: en sus caras, u desde la abscisa `s0` del eje (origen `o`, dirección `e`) y v desde el arranque
 *  del muro; en sus cantos, a lo ancho. Así cada paño empieza con unidad entera en la cara de su columna, como su
 *  elevación. `geo`, en planta del modelo y con z desde el arranque. */
export function uvMuro(geo: THREE.BufferGeometry, o: [number, number], e: [number, number], s0: number, t: number): void {
  const pos = geo.getAttribute("position"), nor = geo.getAttribute("normal"), uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) - o[0], y = pos.getY(i) - o[1], s = x * e[0] + y * e[1] - s0, w = y * e[0] - x * e[1] + t / 2;
    const canto = Math.abs(nor.getX(i) * e[0] + nor.getY(i) * e[1]) > 0.7, plano = Math.abs(nor.getZ(i)) > 0.7;
    uv[2 * i] = canto ? w : s;
    uv[2 * i + 1] = plano ? w : pos.getZ(i);
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}
