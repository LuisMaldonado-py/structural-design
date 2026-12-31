// Vista realista de los visores 3D (el edificio, el piso de losas y la escalera): los materiales con su textura a escala
// real, las aristas finas y el sol con sus sombras; el fondo y el suelo son los de la vista normal. Todo se calcula una vez
// al cambiar el modelo (también las sombras): girar la cámara cuesta casi lo mismo que en la vista normal.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { hexANumero, REALISTA_3D } from "./colores";
import { CAPA_PISO, sueloGrillado, type Visor3D } from "./escena3d";
import { texturaConcreto, texturaTecho, uvMundo, uvMuro } from "./texturas3d";

/** Material de cada malla del modelo extruido en la vista realista. */
export type Material3D = "concreto" | "losa" | "cimiento" | "sobrecimiento" | "ciclopeo" | "ladrillo" | "techo";

/** Luz de cada vista. En la realista el sol entra por −X (la cámara de ETABS mira desde −X −Y) y deja la cara de −Y en media
 *  sombra, para que cada volumen se lea; el relleno, de ese otro lado, es la claridad del cielo: también se tapa bajo techo. */
const LUZ = {
  app: { cielo: 0xffffff, suelo: 0xb0bac8, hemi: 1.35, sol: 0xffffff, iSol: 1.15, dir: [-24, -34, 46], relleno: 0.55, dirRelleno: [28, 26, 20] },
  realista: { cielo: 0xe9f0fa, suelo: 0xbab6af, hemi: 1.5, sol: 0xfff6ea, iSol: 2.45, dir: [-33, -17, 34], relleno: 0.75, dirRelleno: [20, -34, 26] },
} as const;

const esMalla = (o: THREE.Object3D): o is THREE.Mesh => (o as THREE.Mesh).isMesh;
const materialDe = (o: THREE.Object3D) => (o.userData.mat3d ?? o.parent?.userData.mat3d) as Material3D | undefined;

/** Material estándar con dos agregados: con la caja de sección, las caras interiores van de un solo color y el elemento se ve
 *  macizo en el corte; y en el concreto, unas manchas grandes que borran la repetición de la textura. */
function materialRealista(p: THREE.MeshStandardMaterialParameters, corte: string, manchas: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ metalness: 0, ...p });
  m.userData.realista = true;
  m.onBeforeCompile = (s) => {
    s.uniforms.uCorte = { value: new THREE.Color(corte) };
    s.fragmentShader = `uniform vec3 uCorte;\n${s.fragmentShader}`
      // El ladrillo, un poco más suave a la distancia: no centellea al girar
      .replace("#include <map_fragment>", `${manchas ? "#include <map_fragment>" : "diffuseColor *= texture2D(map, vMapUv, 0.4);"}${manchas ? `
        diffuseColor.rgb *= mix(vec3(1.0), textureLod(map, vMapUv * 0.137 + 0.31, 5.0).rgb * textureLod(map, vMapUv.yx * 0.041 + 0.17, 5.0).rgb * 1.42, 0.6);` : ""}`)
      .replace("#include <tonemapping_fragment>", `#ifdef DOUBLE_SIDED
        if (!gl_FrontFacing) gl_FragColor = vec4(uCorte, 1.0);
        #endif
        #include <tonemapping_fragment>`);
  };
  m.customProgramCacheKey = () => `realista|${manchas}`;
  return m;
}

/**
 * Vista realista, como el estilo «Realista» de Revit: cada malla con material pasa a uno estándar con su textura y su
 * relieve a escala real, sin transparencia, con aristas finas y sombras. Cada malla conserva un material propio: el
 * resaltado de la selección cambia su color.
 */
export function aplicarRealista(g: THREE.Group, anisotropia: number) {
  g.updateMatrixWorld(true);
  g.traverse((o) => {
    if ((o as THREE.LineSegments).isLineSegments && o.userData.esBorde) {
      const b = (o as THREE.LineSegments).material as THREE.LineBasicMaterial;
      Object.assign(b, { transparent: true, opacity: 0.38 }).color.set(REALISTA_3D.borde);
      o.userData.borde = { color: hexANumero(REALISTA_3D.borde), opacidad: 0.38 };
      return;
    }
    const tipo = materialDe(o);
    if (!esMalla(o) || !tipo) return;
    const viejo = o.material as THREE.MeshLambertMaterial, arcilla = tipo === "ladrillo" || tipo === "techo";
    // La arcilla ya trae su aparejo (realista) y sus UV; el concreto toma los suyos en metros
    if (!arcilla) uvMundo(o.geometry, o.matrixWorld);
    const map = arcilla ? viejo.map! : texturaConcreto(anisotropia, tipo === "ciclopeo");
    const color = arcilla ? 0xffffff : hexANumero(REALISTA_3D[tipo === "ciclopeo" ? "cimiento" : tipo as "concreto"]);
    const relieve = tipo === "ladrillo" ? 1 : tipo === "techo" ? 0.8 : tipo === "ciclopeo" ? 0.5 : 0.3;
    o.material = materialRealista({
      color, map, normalMap: map.userData.relieve as THREE.Texture, normalScale: new THREE.Vector2(relieve, relieve), roughness: arcilla ? 0.93 : 0.88,
      // La losa tapa las aristas de lo que queda bajo su cara (Vista3D: BAJO_LOSA)
      polygonOffset: viejo.polygonOffset, polygonOffsetFactor: tipo === "losa" ? 0.5 : viejo.polygonOffsetFactor, polygonOffsetUnits: tipo === "losa" ? 0.5 : viejo.polygonOffsetUnits,
    }, REALISTA_3D.corte[arcilla ? "ladrillo" : "concreto"], !arcilla);
    viejo.dispose();
    o.castShadow = o.receiveShadow = true;
    if (o.userData.colorBase !== undefined) o.userData.colorBase = color;
  });
}

/** Ladrillo de techo de los aligerados: prismas en planta de z0 a z1 con sus unidades a lo largo de las viguetas (`enX`). */
export function mallaTecho(piezas: { contorno: [number, number][]; z0: number; z1: number; enX: boolean }[], anisotropia: number): THREE.Mesh | null {
  if (!piezas.length) return null;
  const geos = piezas.map((q) => {
    const geo = new THREE.ExtrudeGeometry(new THREE.Shape(q.contorno.map(([x, y]) => new THREE.Vector2(x, y))), { depth: q.z1 - q.z0, bevelEnabled: false }).translate(0, 0, q.z0);
    uvMuro(geo, q.contorno[0], q.enX ? [1, 0] : [0, 1], 0, 0);
    return geo;
  });
  const m = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshLambertMaterial({ map: texturaTecho(anisotropia), polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 3 }));
  geos.forEach((g) => g.dispose());
  m.userData.mat3d = "techo";
  return m;
}

/** Sombra de contacto: la huella de lo que apoya en el piso, difuminada. Une el modelo con el suelo también fuera del sol. */
function contacto(g: THREE.Group, z: number, cx: number, cy: number, lado: number): THREE.CanvasTexture {
  const N = 1024, c = Object.assign(document.createElement("canvas"), { width: N, height: N }), h = c.cloneNode() as HTMLCanvasElement;
  const ctx = h.getContext("2d")!, p = new THREE.Vector3(), k = N / lado;
  g.traverse((o) => {
    if (!esMalla(o) || !materialDe(o)) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    if (o.geometry.boundingBox!.min.z + o.matrixWorld.elements[14] > z + 0.8) return;
    const pos = o.geometry.getAttribute("position"), idx = o.geometry.index, n = idx?.count ?? pos.count;
    ctx.beginPath();
    const t = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      p.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(o.matrixWorld);
      t[2 * (i % 3)] = N / 2 + (p.x - cx) * k;
      t[2 * (i % 3) + 1] = N / 2 - (p.y - cy) * k;
      // Solo las caras de un lado: las de arriba y las de abajo se anularían entre sí
      if (i % 3 < 2 || (t[2] - t[0]) * (t[5] - t[1]) - (t[3] - t[1]) * (t[4] - t[0]) <= 0) continue;
      ctx.moveTo(t[0], t[1]); ctx.lineTo(t[2], t[3]); ctx.lineTo(t[4], t[5]);
    }
    ctx.fill();
  });
  const d = c.getContext("2d")!;
  [[1.1, 0.5], [0.35, 0.55]].forEach(([m, alfa]) => { d.filter = `blur(${m * k}px)`; d.globalAlpha = alfa; d.drawImage(h, 0, 0); });
  return new THREE.CanvasTexture(c);
}

/** El suelo grillado de siempre, con la sombra del sol y la de contacto encima. `caja`: la del modelo, con su fondo donde
 *  apoya; `solido`: la de sus elementos. */
function sueloConSombra(g: THREE.Group, caja: THREE.Box3, solido: THREE.Box3, tema: "claro" | "oscuro"): THREE.Group {
  const out = sueloGrillado(caja, tema), tam = solido.getSize(new THREE.Vector3()), c = solido.getCenter(new THREE.Vector3()), planta = Math.max(tam.x, tam.y, 6);
  const plano = (l: number, mat: THREE.Material, orden: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(l, l), mat);
    m.position.set(c.x, c.y, caja.min.z - 0.004);
    m.renderOrder = orden;
    Object.assign(mat, { transparent: true, depthWrite: false });
    out.add(m);
    return m;
  };
  const l = planta + 8;
  out.userData.contacto = plano(l, new THREE.MeshBasicMaterial({ map: contacto(g, caja.min.z, c.x, c.y, l), color: 0x1c2126, opacity: tema === "claro" ? 0.5 : 0.7 }), -4);
  // Solo la sombra del sol (la primera luz con sombra): la del relleno no se ve en un suelo a cielo abierto
  const sombra = new THREE.ShadowMaterial({ color: tema === "claro" ? 0x1a222c : 0x000000, opacity: tema === "claro" ? 0.24 : 0.45 });
  sombra.onBeforeCompile = (q) => {
    q.fragmentShader = q.fragmentShader.replace("getShadowMask()", `getShadow(directionalShadowMap[0], directionalLightShadows[0].shadowMapSize,
      directionalLightShadows[0].shadowIntensity, directionalLightShadows[0].shadowBias, directionalLightShadows[0].shadowRadius, vDirectionalShadowCoord[0])`);
  };
  plano(planta * 7 + tam.z * 2, sombra, -3).receiveShadow = true;
  out.traverse((q) => q.layers.set(CAPA_PISO));
  return out;
}

/** Encuadra la sombra de una luz a la caja del modelo: el mapa se aprovecha entero. */
function enfocar(luz: THREE.DirectionalLight, caja: THREE.Box3, px: number) {
  const c = caja.getCenter(new THREE.Vector3()), dir = luz.position.clone().normalize(), R = Math.max(1, caja.getSize(new THREE.Vector3()).length());
  luz.target.position.copy(c);
  luz.position.copy(c).addScaledVector(dir, R);
  const vista = new THREE.Matrix4().lookAt(luz.position, c, new THREE.Vector3(0, 1, 0)).setPosition(luz.position).invert(), e = new THREE.Box3(), p = new THREE.Vector3();
  for (let i = 0; i < 8; i++) e.expandByPoint(p.set(i & 1 ? caja.max.x : caja.min.x, i & 2 ? caja.max.y : caja.min.y, i & 4 ? caja.max.z : caja.min.z).applyMatrix4(vista));
  const s = luz.shadow, cam = s.camera;
  Object.assign(cam, { left: e.min.x - 0.2, right: e.max.x + 0.2, bottom: e.min.y - 0.2, top: e.max.y + 0.2, near: 0.1, far: 2.2 * R });
  cam.updateProjectionMatrix();
  if (s.mapSize.x !== px) { s.mapSize.set(px, px); s.map?.dispose(); s.map = null; }
  s.bias = -0.0004;
  s.normalBias = Math.max(0.012, (1.6 * Math.max(e.max.x - e.min.x, e.max.y - e.min.y)) / px);
}

/** Fondo (el de la vista), luz, sombras y suelo de un visor según sea realista o no. Devuelve el suelo, aparte del modelo (no entra en el
 *  encuadre ni en la selección), o null si no hay modelo. */
export function fijarAmbiente(v: Pick<Visor3D, "renderer" | "scene" | "luces">, g: THREE.Group, o: { realista: boolean; tema: "claro" | "oscuro"; fondo: number }): THREE.Group | null {
  const luz = LUZ[o.realista ? "realista" : "app"], { cielo, sol, relleno } = v.luces;
  cielo.color.setHex(luz.cielo);
  cielo.groundColor.setHex(luz.suelo);
  cielo.intensity = luz.hemi;
  cielo.position.set(0, o.realista ? 0 : 1, o.realista ? 1 : 0);
  sol.color.setHex(luz.sol);
  sol.intensity = luz.iSol;
  relleno.intensity = luz.relleno;
  sol.position.fromArray(luz.dir);
  relleno.position.fromArray(luz.dirRelleno);
  [sol, relleno].forEach((q) => { q.target.position.set(0, 0, 0); q.castShadow = o.realista; });
  Object.assign(v.scene.userData, { pisoAparte: o.realista, contacto: null });
  v.scene.background = new THREE.Color(o.fondo);
  const caja = new THREE.Box3().setFromObject(g);
  if (caja.isEmpty()) return null;
  if (!o.realista) return sueloGrillado(caja, o.tema);
  const solido = new THREE.Box3();
  let apoyo = Infinity;   // el suelo va donde apoya la estructura, aunque una rampa arranque algo más abajo
  g.traverse((q) => {
    if (!esMalla(q) || !materialDe(q)) return;
    const k = new THREE.Box3().setFromObject(q);
    solido.union(k);
    if (materialDe(q) !== "losa") apoyo = Math.min(apoyo, k.min.z);
  });
  if (solido.isEmpty()) return sueloGrillado(caja, o.tema);
  if (Number.isFinite(apoyo)) solido.min.z = apoyo;
  caja.min.z = solido.min.z;
  const px = v.renderer.capabilities.maxTextureSize >= 8192 ? 4096 : 2048;
  enfocar(sol, solido, px);
  enfocar(relleno, solido, px / 2);
  v.renderer.shadowMap.needsUpdate = true;
  const suelo = sueloConSombra(g, caja, solido, o.tema);
  v.scene.userData.contacto = suelo.userData.contacto;
  return suelo;
}
