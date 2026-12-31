// Piezas comunes de las vistas 3D (el edificio en Vista3D.tsx y el detalle de cada diseñador, como la escalera): cámara
// como ETABS (perspectiva u ortográfica), encuadre, suelo grillado, paletas, acero coloreado por diámetro y el visor
// (render bajo demanda, cubo de vistas y caja de sección); la vista realista, en realista3d.ts. Una vista 3D nueva se arma
// con estas piezas para que todas se vean y se manejen igual.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { MandoCamara } from "../components/views/ViewCube";
import type { Refuerzo3D } from "./armado3d";
import { CajaSeccion } from "./cajaSeccion";
import { colorBorde, colores3D, estilo3DEtabs, hexANumero, muroAlb3D, REALISTA_3D, type NumeroPaleta, type TablaColores } from "./colores";
import { diametro3D } from "./coloresSeccion";
import type { Diente } from "./albanileria3d";

export interface Paleta {
  fondo: number; columna: number; placaAlb: number; placaAlbBorde: number; placaConc: number; placaConcBorde: number;
  losa: number; viga: number; vigaSec: number; borde: number; corte: number; corteBorde: number;
  mpos: number; mneg: number; vpos: number; vneg: number; texto: string; eje: number;
  hover: number; activa: number; activaBorde: number;
  /** Estilo ETABS: losas opacas con bordes blancos en el modelo de barras y bordes oscuros en el extruido. */
  etabs: boolean; bordeLosa: number;
}

// Cámara como «Set 3D View» de ETABS: plano 225°, elevación 35° y apertura 60° (perspectiva)
export const APERTURA_ETABS = 60;
const PLANO_ETABS = (225 * Math.PI) / 180, ELEVACION_ETABS = (35 * Math.PI) / 180;
export const DIRECCION_ETABS = new THREE.Vector3(
  Math.cos(ELEVACION_ETABS) * Math.cos(PLANO_ETABS), Math.cos(ELEVACION_ETABS) * Math.sin(PLANO_ETABS), Math.sin(ELEVACION_ETABS));

export type Camara3D = THREE.PerspectiveCamera | THREE.OrthographicCamera;
/** Proyección elegida en la cinta del 3D; por defecto la perspectiva de ETABS. */
export const leerOrtografica = (): boolean => { try { return localStorage.getItem("sb-camara-orto") === "1"; } catch { return false; } };
export const ALCANCE_ORTO = 3000;   // m: profundidad de la cámara ortográfica a cada lado del objetivo

/** Alto visible (m) en el objetivo, para pasar de una proyección a la otra sin cambiar el tamaño del modelo. */
export function altoVisible(cam: Camara3D, dist: number): number {
  return cam instanceof THREE.PerspectiveCamera
    ? 2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)
    : (cam.top - cam.bottom) / cam.zoom;
}

/** Ortográfica con ese alto visible y la proporción del panel. */
export function fijarAltoOrto(cam: THREE.OrthographicCamera, alto: number, aspecto: number) {
  Object.assign(cam, { top: alto / 2, bottom: -alto / 2, left: (-alto / 2) * aspecto, right: (alto / 2) * aspecto, zoom: 1 });
  cam.updateProjectionMatrix();
}

/**
 * Suelo grillado en la base del modelo (nivel 0.0): líneas tenues cada «paso» y otra algo más marcada cada cinco,
 * en un cuadrado tres veces mayor que la planta, para dar sensación de terreno sin competir con la estructura.
 */
export function sueloGrillado(box: THREE.Box3, tema: "claro" | "oscuro"): THREE.Group {
  const g = new THREE.Group();
  const tam = box.getSize(new THREE.Vector3()), centro = box.getCenter(new THREE.Vector3());
  const lado = Math.max(tam.x, tam.y, 10) * 3;
  const crudo = lado / 40, pot = 10 ** Math.floor(Math.log10(crudo));
  const paso = [1, 2, 5, 10].map((m) => m * pot).find((q) => q >= crudo) ?? crudo;
  const n = Math.ceil(lado / paso / 5) * 5, total = n * paso;
  const [menor, mayor] = tema === "claro" ? [0xdfe4ec, 0xb9c3d2] : [0x2c333d, 0x3d4757];
  ([[n, menor, 0.7], [n / 5, mayor, 0.8]] as const).forEach(([div, color, op]) => {
    const grilla = new THREE.GridHelper(total, div, color, color);
    const mat = grilla.material as THREE.LineBasicMaterial;
    Object.assign(mat, { transparent: true, opacity: op, depthWrite: false });
    grilla.rotation.x = Math.PI / 2;   // GridHelper va en XZ; el modelo tiene Z hacia arriba
    grilla.position.set(Math.round(centro.x / paso) * paso, Math.round(centro.y / paso) * paso, box.min.z - 0.002);
    grilla.renderOrder = -1;
    g.add(grilla);
  });
  g.userData.suelo = true;
  return g;
}

/** Mira el modelo entero desde `dir` (del objetivo a la cámara), con la distancia o el alto que lo hace caber. */
export function encuadrar(camera: Camara3D, controls: OrbitControls, box: THREE.Box3, dir: THREE.Vector3, aspecto: number) {
  const centro = box.getCenter(new THREE.Vector3()), radio = Math.max(0.5, box.getSize(new THREE.Vector3()).length() / 2);
  // Con el panel oculto (0 px) la proporción no vale: la distancia saldría infinita y la vista quedaría en blanco
  if (!(aspecto > 0.05 && Number.isFinite(aspecto))) aspecto = 1;
  const medio = THREE.MathUtils.degToRad(APERTURA_ETABS) / 2;
  const angulo = Math.min(medio, Math.atan(Math.tan(medio) * aspecto));
  // ACERCAR: el modelo entero cabe con algo de margen; 0.9 ≈ dos pasos de la rueda más cerca
  const ACERCAR = 0.9;
  const dist = (radio / Math.sin(angulo)) * ACERCAR;
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.near = Math.max(0.01, radio / 500);
    camera.far = dist + radio * 20;
  } else {
    fijarAltoOrto(camera, (2.1 * radio * ACERCAR) / Math.min(1, aspecto), aspecto);
  }
  camera.position.copy(centro).addScaledVector(dir.clone().normalize(), dist);
  controls.target.copy(centro);
  camera.updateProjectionMatrix();
}

// mpos/mneg: momentos (azul/rojo, igual que el diagrama de diseño); vpos/vneg: cortantes.
export const PALETAS: Record<"claro" | "oscuro", Paleta> = {
  claro: {
    fondo: 0xffffff, columna: 0x9aa4b2,
    placaAlb: 0xc07c3c, placaAlbBorde: 0x8a5526,
    placaConc: 0x8e99a6, placaConcBorde: 0x5b6675,
    losa: 0xd8dce3, viga: 0xc9cdd3, vigaSec: 0xd3d6da, borde: 0x687280,
    corte: 0x8fd0f5, corteBorde: 0x38bdf8, mpos: 0x2550c0, mneg: 0xb8282e, vpos: 0x2550c0, vneg: 0xb8282e,
    texto: "#374151", eje: 0x8d97a6, hover: 0x06b6d4, activa: 0x0ea5e9, activaBorde: 0x0369a1,
    etabs: false, bordeLosa: 0x687280,
  },
  oscuro: {
    fondo: 0x15191e, columna: 0x647082,
    placaAlb: 0xb06f33, placaAlbBorde: 0xd9a066,
    placaConc: 0x5f6b7c, placaConcBorde: 0x8a94a3,
    losa: 0x4b5563, viga: 0x7c8491, vigaSec: 0x6b7280, borde: 0x9aa4b2,
    corte: 0x2b7bb0, corteBorde: 0x38bdf8, mpos: 0x7c9cf2, mneg: 0xf06a6e, vpos: 0x7c9cf2, vneg: 0xf06a6e,
    texto: "#d1d5db", eje: 0x6f7a89, hover: 0x22d3ee, activa: 0x38bdf8, activaBorde: 0x7dd3fc,
    etabs: false, bordeLosa: 0x9aa4b2,
  },
};

/** Paleta base de la vista con los colores elegidos en Ver > Colores. */
export function paletaEfectiva(tema: "claro" | "oscuro", paleta: NumeroPaleta, personal: Partial<TablaColores>): Paleta {
  const c = colores3D(paleta, personal, tema);
  const etabs = estilo3DEtabs(paleta, tema);
  return {
    ...PALETAS[tema], columna: hexANumero(c.columnas), viga: hexANumero(c.vigas), vigaSec: hexANumero(c.vigas), losa: hexANumero(c.losas),
    placaAlb: hexANumero(muroAlb3D(personal, tema)), placaAlbBorde: hexANumero(colorBorde(muroAlb3D(personal, tema), tema, 0.38)),
    placaConc: hexANumero(c.muroConc), placaConcBorde: hexANumero(colorBorde(c.muroConc, tema, etabs ? 0.55 : 0.38)),
    // ETABS: aristas casi negras en el extruido y bordes blancos entre paneles de losa en el modelo de barras
    ...(etabs ? { etabs, borde: tema === "claro" ? 0x1c2030 : 0xc8cde0, bordeLosa: 0xffffff } : {}),
  };
}

export const OPACIDAD_TRANSPARENTE = { columna: 0.45, muro: 0.38, losa: 0.3, viga: 0.6, vigaSec: 0.5, linea: 1, panel: 0.6, losaBarras: 0.5 };

export function grupoArmado(refs: Refuerzo3D[], color?: number, metalico = false): THREE.Group {
  const g = new THREE.Group();
  const segs: [THREE.Vector3, THREE.Vector3, number, number][] = [];
  refs.forEach((r) => {
    const pts = r.puntos.map((p) => new THREE.Vector3(...p));
    const n = r.cerrada ? pts.length : pts.length - 1;
    const c = metalico ? 0xffffff : color ?? diametro3D(r.diametro, r.db).color;
    for (let k = 0; k < n; k++) segs.push([pts[k], pts[(k + 1) % pts.length], Math.max(0.006, r.db * 0.8), c]);
  });
  if (!segs.length) return g;
  const material = metalico
    ? new THREE.MeshStandardMaterial({ color: hexANumero(REALISTA_3D.acero), metalness: 0.55, roughness: 0.4 })
    : new THREE.MeshLambertMaterial({ color: 0xffffff });
  const malla = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 7, 1), material, segs.length);
  const col = new THREE.Color();
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), eje = new THREE.Vector3(0, 1, 0), d = new THREE.Vector3(), centro = new THREE.Vector3();
  segs.forEach(([a, b, r, c], i) => {
    malla.setColorAt(i, col.setHex(c));
    d.subVectors(b, a);
    const L = d.length() || 1e-6;
    q.setFromUnitVectors(eje, d.divideScalar(L));
    centro.addVectors(a, b).multiplyScalar(0.5);
    m.compose(centro, q, new THREE.Vector3(r, L, r));
    malla.setMatrixAt(i, m);
  });
  malla.instanceMatrix.needsUpdate = true;
  if (malla.instanceColor) malla.instanceColor.needsUpdate = true;
  g.add(malla);
  return g;
}

/** El acero del edificio en una malla por elemento y piso (`userData`: elemento, nivel y diámetros), para aislar un piso
 *  encendiendo y apagando mallas, sin rehacerlas. */
export function armadoPorPiso(refs: Refuerzo3D[], color?: number, metalico = false): THREE.Group {
  const g = new THREE.Group(), partes = new Map<string, Refuerzo3D[]>();
  refs.forEach((r) => {
    const k = `${r.elemento}|${r.nivel}`, p = partes.get(k);
    if (p) p.push(r); else partes.set(k, [r]);
  });
  partes.forEach((rs) => {
    const parte = grupoArmado(rs, color, metalico);
    // Con `color` (lo que no verifica) no hay diámetros que explicar en la leyenda
    const diametros = color === undefined ? [...new Map(rs.map((r) => [`${r.diametro}|${r.db}`, { diametro: r.diametro, db: r.db }])).values()] : [];
    Object.assign(parte.userData, { elemento: rs[0].elemento, nivel: rs[0].nivel, diametros });
    g.add(parte);
  });
  return g;
}

/** Con la caja de sección (`planos`), los elementos cortados muestran su cara interior en vez de quedar huecos y dejan pasar
 *  el sol por el corte; en la vista realista esa cara va llena, como un corte macizo (lib/realista3d.ts). */
export function verInterior(obj: THREE.Object3D | null, planos: THREE.Plane[] | null) {
  obj?.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if ((o as THREE.Mesh).isMesh && m && !(o as THREE.Mesh).userData.dobleCara) {
      // Sin caja vuelve a la cara con que se creó: las losas y paneles de doble cara se ven llenos desde abajo
      if (m.userData.ladoBase === undefined) m.userData.ladoBase = m.side;
      const lado = planos ? THREE.DoubleSide : (m.userData.ladoBase as THREE.Side);
      if (m.side !== lado) { m.side = lado; m.needsUpdate = true; }
      if (m.userData.realista) { m.clippingPlanes = planos; m.clipShadows = !!planos; }
    }
  });
}

export function liberar(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    // Las texturas compartidas (lib/texturas3d.ts) siguen en uso en el modelo siguiente
    mats.forEach((mt) => { const mapa = (mt as THREE.SpriteMaterial).map; if (mapa && !mapa.userData.compartida) mapa.dispose(); mt.dispose(); });
  });
}

/** Visor 3D sobre un panel: render bajo demanda, cámara de ETABS (perspectiva u ortográfica), mando del cubo de vistas y
 *  caja de sección con sus flechas. El modelo y la selección los pone cada vista. */
export interface Visor3D {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  controls: OrbitControls;
  caja: CajaSeccion;
  luces: { cielo: THREE.HemisphereLight; sol: THREE.DirectionalLight; relleno: THREE.DirectionalLight };
  /** La cámara en uso (cambia con la proyección). */
  camara: Camara3D;
  mando: MandoCamara;
  invalidar: () => void;
  /** Cambia de proyección conservando la vista. */
  proyeccion: (ortografica: boolean) => void;
  redimensionar: () => void;
  /** Coordenadas normalizadas del cursor en el lienzo. */
  ndc: (ev: MouseEvent) => THREE.Vector2;
  liberar: () => void;
}

export interface OpcionesVisor {
  /** Lo que encuadra la casa del cubo de vistas. */
  modelo: () => THREE.Object3D | null;
  /** El panel tomó tamaño (w × h px). */
  alRedimensionar?: (w: number, h: number) => void;
  alCambiarCamara?: (cam: Camara3D) => void;
  /** Se soltó una flecha de la caja de sección. */
  alSoltarCaja?: () => void;
}

/** Capa del suelo de la vista realista (lib/realista3d.ts). */
export const CAPA_PISO = 1;

export function crearVisor(el: HTMLDivElement, op: OpcionesVisor): Visor3D {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  // Los colores, la intensidad y la posición los pone cada vista (lib/realista3d.ts: fijarAmbiente)
  const cielo = new THREE.HemisphereLight(), sol = new THREE.DirectionalLight(), relleno = new THREE.DirectionalLight();
  scene.add(cielo, sol, sol.target, relleno, relleno.target);
  // Sombras de la vista realista: el sol no se mueve, así que se calculan solo al cambiar el modelo o la caja de sección;
  // girar la cámara no las rehace
  Object.assign(renderer.shadowMap, { enabled: true, type: THREE.PCFSoftShadowMap, autoUpdate: false });
  renderer.localClippingEnabled = true;
  // Dos cámaras: perspectiva como ETABS u ortográfica; `camera` es la que está en uso
  const persp = new THREE.PerspectiveCamera(APERTURA_ETABS, 1, 0.05, 2000);
  const orto = new THREE.OrthographicCamera(-10, 10, 10, -10, -ALCANCE_ORTO, ALCANCE_ORTO);
  persp.up.set(0, 0, 1);
  orto.up.set(0, 0, 1);
  [persp, orto, cielo, sol, relleno].forEach((q) => q.layers.enable(CAPA_PISO));
  let camera: Camara3D = leerOrtografica() ? orto : persp;
  const aspectoPanel = () => el.clientWidth / Math.max(1, el.clientHeight);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  controls.zoomToCursor = true;
  const cajaSec = new CajaSeccion();
  // Render bajo demanda: solo se dibuja cuando algo cambió (cámara, escena, ventana, cursor), no 60-120 veces por
  // segundo con el modelo quieto. Unos cuadros extra cubren el amortiguado de la cámara y los cambios en cadena.
  let pendientes = 3;
  const invalidar = () => { pendientes = Math.max(pendientes, 3); };

  // Viaje de la cámara: interpola la dirección y conserva el objetivo, la distancia y el zoom
  let viaje: { de: THREE.Vector3; a: THREE.Vector3; t0: number; ms: number } | null = null;
  const hasta = (d: THREE.Vector3) => {
    const dist = camera.position.distanceTo(controls.target);
    camera.position.copy(controls.target).addScaledVector(d, dist);
    camera.lookAt(controls.target);
  };
  const ir = (dir: THREE.Vector3, ms = 0) => {
    const a = dir.clone().normalize();
    if (!ms) { viaje = null; hasta(a); return; }
    viaje = { de: camera.position.clone().sub(controls.target).normalize(), a, t0: performance.now(), ms };
  };
  const casa = () => {
    const g = op.modelo();
    if (!g) return;
    // Sin dirección (cámara aún sin colocar) se mira desde la de ETABS
    const d = camera.position.clone().sub(controls.target), dir = d.lengthSq() > 1e-12 ? d.normalize() : DIRECCION_ETABS.clone();
    encuadrar(camera, controls, new THREE.Box3().setFromObject(g), dir, aspectoPanel());
    ir(DIRECCION_ETABS.clone(), 350);
  };
  const mando: MandoCamara = { camera, ir, casa };

  const redimensionar = () => {
    const w = el.clientWidth, h = el.clientHeight;
    if (w < 2 || h < 2) return;
    renderer.setSize(w, h);
    if (camera instanceof THREE.PerspectiveCamera) camera.aspect = w / h;
    else { const a = (camera.top - camera.bottom) / 2 || 10; camera.left = -a * (w / h); camera.right = a * (w / h); }
    camera.updateProjectionMatrix();
    invalidar();
    op.alRedimensionar?.(w, h);
  };
  const proyeccion = (ortografica: boolean) => {
    const nueva: Camara3D = ortografica ? orto : persp;
    if (nueva === camera) return;
    const dir = camera.position.clone().sub(controls.target);
    let dist = dir.length();
    const alto = altoVisible(camera, dist);
    if (nueva instanceof THREE.PerspectiveCamera) {
      dist = alto / (2 * Math.tan(THREE.MathUtils.degToRad(nueva.fov) / 2));
      nueva.near = Math.max(0.01, dist / 1000);
      nueva.far = dist * 40 + 500;
    } else {
      fijarAltoOrto(nueva, alto, aspectoPanel());
    }
    nueva.position.copy(controls.target).addScaledVector(dir.normalize(), dist);
    nueva.quaternion.copy(camera.quaternion);
    nueva.updateProjectionMatrix();
    camera = nueva;
    controls.object = nueva;
    visor.camara = nueva;
    mando.camera = nueva;
    op.alCambiarCamara?.(nueva);
    redimensionar();
    controls.update();
  };
  const ro = new ResizeObserver(redimensionar);
  ro.observe(el);

  let id = 0;
  const ultimaVista = new THREE.Matrix4(), ultimaProy = new THREE.Matrix4();
  controls.addEventListener("change", invalidar);
  const eventos = ["pointerdown", "pointermove", "pointerup", "wheel", "keydown"];
  eventos.forEach((t) => el.addEventListener(t, invalidar, { passive: true }));
  const loop = () => {
    if (viaje) {
      invalidar();
      const t = Math.min(1, (performance.now() - viaje.t0) / viaje.ms), s = t * t * (3 - 2 * t);
      const ang = viaje.de.angleTo(viaje.a);
      // Entre direcciones opuestas no hay un camino único: se rodea por el lado del horizonte
      const paso = ang > 3.13 ? new THREE.Vector3().copy(viaje.de).applyAxisAngle(new THREE.Vector3(0, 0, 1), s * Math.PI)
        : viaje.de.clone().multiplyScalar(Math.sin((1 - s) * ang)).addScaledVector(viaje.a, Math.sin(s * ang)).divideScalar(Math.sin(ang) || 1);
      hasta(ang < 1e-4 ? viaje.a : paso.normalize());
      if (t >= 1) viaje = null;
    }
    if (controls.update()) invalidar();
    // La cámara pudo cambiar por fuera (encuadre, perspectiva u ortográfica, cubo de vistas)
    if (!camera.matrixWorld.equals(ultimaVista) || !camera.projectionMatrix.equals(ultimaProy)) invalidar();
    if (pendientes <= 0) { id = requestAnimationFrame(loop); return; }
    pendientes -= 1;
    ultimaVista.copy(camera.matrixWorld);
    ultimaProy.copy(camera.projectionMatrix);
    const conCaja = renderer.clippingPlanes.length > 0, contacto = scene.userData.contacto as THREE.Object3D | null | undefined;
    if (contacto) contacto.visible = !conCaja;   // es de la huella entera, no de lo que deja la caja
    if (conCaja && scene.userData.pisoAparte) {
      // El suelo de la vista realista no se corta con la caja: primero el fondo y él, y encima el modelo recortado
      const { clippingPlanes: planos, shadowMap } = renderer, fondo = scene.background, sombras = shadowMap.needsUpdate;
      Object.assign(renderer, { clippingPlanes: [] });
      shadowMap.needsUpdate = false;
      camera.layers.set(CAPA_PISO);
      renderer.render(scene, camera);
      Object.assign(renderer, { clippingPlanes: planos, autoClear: false });
      shadowMap.needsUpdate = sombras;
      camera.layers.set(0);
      scene.background = null;
      renderer.render(scene, camera);
      scene.background = fondo;
      renderer.autoClear = true;
      camera.layers.enable(CAPA_PISO);
      if (sombras) invalidar();
    } else renderer.render(scene, camera);
    if (conCaja) {
      // El marco y las flechas no se recortan y van por delante del modelo
      const planos = renderer.clippingPlanes;
      cajaSec.escalar(camera);
      renderer.clippingPlanes = [];
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(cajaSec.escena, camera);
      renderer.autoClear = true;
      renderer.clippingPlanes = planos;
    }
    id = requestAnimationFrame(loop);
  };
  loop();

  const ndc = (ev: MouseEvent) => {
    const r = renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  };
  // Las flechas de la caja se atienden antes que el giro de la cámara
  const cajaAbajo = (e: PointerEvent) => {
    if (e.button !== 0 || !renderer.clippingPlanes.length || !cajaSec.empezar(ndc(e), camera)) return;
    controls.enabled = false;
    renderer.domElement.setPointerCapture(e.pointerId);
  };
  const cajaMueve = (e: PointerEvent) => {
    if (!renderer.clippingPlanes.length) return;
    if (cajaSec.arrastrando()) { cajaSec.arrastrar(ndc(e), camera); renderer.shadowMap.needsUpdate = true; return; }
    if (!e.buttons) renderer.domElement.style.cursor = cajaSec.sobre(ndc(e), camera) ? "pointer" : "";
  };
  const cajaArriba = () => {
    if (!cajaSec.arrastrando()) return;
    cajaSec.terminar();
    controls.enabled = true;
    op.alSoltarCaja?.();
  };
  const sinMenu = (e: Event) => e.preventDefault();
  renderer.domElement.addEventListener("pointerdown", cajaAbajo, { capture: true });
  renderer.domElement.addEventListener("pointermove", cajaMueve);
  renderer.domElement.addEventListener("pointerup", cajaArriba);
  renderer.domElement.addEventListener("contextmenu", sinMenu);

  const visor: Visor3D = {
    renderer, scene, controls, caja: cajaSec, luces: { cielo, sol, relleno }, camara: camera, mando, invalidar, proyeccion, redimensionar, ndc,
    liberar: () => {
      cancelAnimationFrame(id);
      ro.disconnect();
      eventos.forEach((t) => el.removeEventListener(t, invalidar));
      controls.dispose();
      cajaSec.liberar();
      renderer.dispose();
      el.removeChild(renderer.domElement);
    },
  };
  return visor;
}

/** Caja de sección de un visor: encendida con sus límites o apagada; lo cortado muestra su cara interior. */
export function fijarCaja(v: Visor3D, caja: number[] | null, modelo: THREE.Object3D | null): void {
  if (caja) {
    v.caja.fijar(new THREE.Vector3(caja[0], caja[1], caja[2]), new THREE.Vector3(caja[3], caja[4], caja[5]));
    v.renderer.clippingPlanes = v.caja.planos;
  } else {
    v.renderer.clippingPlanes = [];
    v.renderer.domElement.style.cursor = "";
  }
  verInterior(modelo, caja ? v.caja.planos : null);
  v.renderer.shadowMap.needsUpdate = true;
  v.invalidar();
}

/** Perfil del plano XZ extruido a lo largo de Y (de y0 a y1): sólido con sus aristas, translúcido con `opacidad` < 1. Para
 *  los detalles que se dibujan en elevación (una escalera) y se levantan a lo ancho. */
export function prismaLateral(contorno: [number, number][], y0: number, y1: number, color: number, opacidad: number, borde: number, polyOffset = 1): THREE.Mesh {
  const solido = opacidad >= 1;
  const geo = new THREE.ExtrudeGeometry(new THREE.Shape(contorno.map(([x, z]) => new THREE.Vector2(x, z))), { depth: y1 - y0, bevelEnabled: false });
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
    color, transparent: !solido, opacity: opacidad, depthWrite: solido, polygonOffset: true, polygonOffsetFactor: polyOffset, polygonOffsetUnits: polyOffset,
  }));
  // La z de la extrusión pasa a −Y: el perfil queda en el plano XZ y el sólido entre y0 e y1
  m.rotation.x = Math.PI / 2;
  m.position.y = y1;
  const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), new THREE.LineBasicMaterial({ color: borde, transparent: true, opacity: solido ? 0.72 : 0.6 }));
  e.userData.esBorde = true;
  m.add(e);
  return m;
}

/** Contornos en planta extruidos en vertical (cada uno de z0 a z1) en una sola malla con sus aristas: muchas piezas
 *  iguales (las viguetas de un piso) en una sola llamada de dibujo. Para los detalles que se dibujan en planta (un piso). */
export function prismasPlanta(piezas: { contorno: [number, number][]; z0: number; z1: number }[], color: number, opacidad: number, borde: number, polyOffset = 1): THREE.Mesh | null {
  const geos = piezas.filter((p) => p.contorno.length >= 3 && p.z1 - p.z0 > 1e-4).map((p) => {
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(p.contorno.map(([x, y]) => new THREE.Vector2(x, y))), { depth: p.z1 - p.z0, bevelEnabled: false });
    g.translate(0, 0, p.z0);
    return g.index ? g.toNonIndexed() : g;
  });
  if (!geos.length) return null;
  const geo = mergeGeometries(geos);
  geos.forEach((g) => g.dispose());
  const solido = opacidad >= 1;
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
    color, transparent: !solido, opacity: opacidad, depthWrite: solido, polygonOffset: true, polygonOffsetFactor: polyOffset, polygonOffsetUnits: polyOffset,
  }));
  const e = new THREE.LineSegments(aristasLosas(piezas.map((p) => ({ pts: p.contorno, z0: p.z0, z1: p.z1 }))), new THREE.LineBasicMaterial({ color: borde, transparent: true, opacity: solido ? 0.72 : 0.6 }));
  e.userData.esBorde = true;
  m.add(e);
  return m;
}

/** Los dientes de concreto de las columnas en sus muros de ladrillo, en una sola malla con su contorno escalonado. */
export function mallaDientes(dientes: Diente[], color: number, opacidad: number, borde: number): THREE.Mesh | null {
  if (!dientes.length) return null;
  const pos: number[] = [], nor: number[] = [], lin: number[] = [], DENTRO = 0.01;   // arranca dentro de la columna
  dientes.forEach(({ o, u, largo, ancho, z0, z1 }) => {
    const n = [-u[1], u[0]], w = ancho / 2;
    const p = (s: number, t: number, z: number) => [o[0] + u[0] * s + n[0] * t, o[1] + u[1] * s + n[1] * t, z];
    const cara = (q: number[][], v: number[]) => [0, 1, 2, 0, 2, 3].forEach((i) => { pos.push(...q[i]); nor.push(...v); });
    const a = -DENTRO, b = largo;
    cara([p(a, -w, z0), p(b, -w, z0), p(b, -w, z1), p(a, -w, z1)], [-n[0], -n[1], 0]);
    cara([p(b, w, z0), p(a, w, z0), p(a, w, z1), p(b, w, z1)], [n[0], n[1], 0]);
    cara([p(b, -w, z0), p(b, w, z0), p(b, w, z1), p(b, -w, z1)], [u[0], u[1], 0]);
    cara([p(a, -w, z1), p(b, -w, z1), p(b, w, z1), p(a, w, z1)], [0, 0, 1]);
    cara([p(a, w, z0), p(b, w, z0), p(b, -w, z0), p(a, -w, z0)], [0, 0, -1]);
    [-w, w].forEach((t) => lin.push(...p(0, t, z0), ...p(b, t, z0), ...p(b, t, z0), ...p(b, t, z1), ...p(b, t, z1), ...p(0, t, z1)));
  });
  const geo = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)).setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  const solido = opacidad >= 1;
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color, transparent: !solido, opacity: opacidad, depthWrite: solido, polygonOffset: true, polygonOffsetFactor: 0.5, polygonOffsetUnits: 0.5 }));
  const e = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(lin, 3)), new THREE.LineBasicMaterial({ color: borde, transparent: true, opacity: solido ? 0.72 : 0.6 }));
  e.userData.esBorde = true;
  m.add(e);
  return m;
}

/** Aristas de losas en planta (contorno entre z0 y z1) como una sola losa: sin las que comparten dos paños vecinos, que en
 *  obra se vacían juntos. Un tramo de borde repetido en la misma recta y cota se anula; un canto vertical repetido, también. */
export function aristasLosas(piezas: { pts: number[][]; z0: number; z1: number }[]): THREE.BufferGeometry {
  const rectas = new Map<string, { d: number[]; o: number[]; z: number; t: [number, number][] }>(), cantos = new Map<string, { p: number[]; z0: number; z1: number; n: number }>();
  const red = (v: number, q: number) => Math.round(v / q + 0.137);   // corrido: ninguna medida redonda cae en el límite
  piezas.forEach(({ pts, z0, z1 }) => pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length], a = pts[(i - 1 + pts.length) % pts.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (L < 1e-4) return;
    let d = [(q[0] - p[0]) / L, (q[1] - p[1]) / L];
    if (d[0] < -1e-6 || (Math.abs(d[0]) <= 1e-6 && d[1] < 0)) d = [-d[0], -d[1]];
    const w = p[1] * d[0] - p[0] * d[1], s = [p, q].map((k) => k[0] * d[0] + k[1] * d[1]).sort((x, y) => x - y) as [number, number];
    [z0, z1].forEach((z) => {
      const k = `${red(d[0], 0.002)}|${red(d[1], 0.002)}|${red(w, 0.01)}|${red(z, 0.004)}`, r = rectas.get(k);
      if (r) r.t.push(s); else rectas.set(k, { d, o: [-d[1] * w, d[0] * w], z, t: [s] });
    });
    const giro = Math.abs((p[0] - a[0]) * (q[1] - p[1]) - (p[1] - a[1]) * (q[0] - p[0])) / (L * (Math.hypot(p[0] - a[0], p[1] - a[1]) || 1));
    if (giro > 0.42) {   // quiebra más de 25°
      const k = `${red(p[0], 0.01)}|${red(p[1], 0.01)}|${red(z0, 0.004)}|${red(z1, 0.004)}`, r = cantos.get(k);
      if (r) r.n += 1; else cantos.set(k, { p, z0, z1, n: 1 });
    }
  }));
  const v: number[] = [];
  rectas.forEach(({ d, o, z, t }) => {
    const cortes = t.flatMap(([a, b]) => [[a, 1], [b, -1]]).sort((x, y) => x[0] - y[0]);
    let n = 0;
    cortes.forEach(([s, k], i) => {
      n += k;
      const fin = cortes[i + 1]?.[0];
      if (n === 1 && fin !== undefined && fin - s > 0.012) v.push(o[0] + d[0] * s, o[1] + d[1] * s, z, o[0] + d[0] * fin, o[1] + d[1] * fin, z);
    });
  });
  cantos.forEach(({ p, z0, z1, n }) => { if (n === 1) v.push(p[0], p[1], z0, p[0], p[1], z1); });
  return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
}
