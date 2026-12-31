// Vista «3D» del diseñador de escaleras: solo la escalera (sin el edificio), con la geometría y el acero de su detalle
// (lib/escalera3d.ts). Se maneja como el 3D del edificio (lib/escena3d.ts): cámara de ETABS en perspectiva u ortográfica,
// cubo de vistas, sólidos con sus aristas, acero coloreado por diámetro con su leyenda, concreto translúcido, vista
// realista y caja de sección.
import { Camera } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useShallow } from "zustand/react/shallow";
import { escalera3D, type Solido3D, type TipoSolido } from "../../lib/escalera3d";
import {
  crearVisor, DIRECCION_ETABS, encuadrar, fijarCaja, grupoArmado, leerOrtografica, liberar, OPACIDAD_TRANSPARENTE,
  paletaEfectiva, prismaLateral, verInterior, type Paleta, type Visor3D,
} from "../../lib/escena3d";
import { LARGO_CABEZA } from "../../lib/albanileria3d";
import { aplicarRealista, fijarAmbiente, type Material3D } from "../../lib/realista3d";
import { texturaLadrillo, uvMundo } from "../../lib/texturas3d";
import { useAlbanileriaStore } from "../../store/useAlbanileriaStore";
import { useBeamStore } from "../../store/useBeamStore";
import { resultadoVigente, useEscaleraStore } from "../../store/useEscaleraStore";
import type { Escalera, ResultadoEscalera } from "../../types/escaleraDTO";
import { IcoCajaSeccion, IcoRealista } from "../ui/Iconos";
import { BotonHerramienta, Separador } from "../ui/MenuDesplegable";
import { diametrosALaVista, LeyendaDiametros } from "./LeyendaDiametros";
import { ViewCube, type MandoCamara } from "./ViewCube";

/** Lo que se ve: acero, concreto translúcido y vista realista (se recuerda entre sesiones). */
interface Ver3D { acero: boolean; trsp: boolean; realista: boolean }
const CLAVE_VER = "sb-escalera-3d";
const VER_DEFECTO: Ver3D = { acero: true, trsp: true, realista: false };
const leerVer = (): Ver3D => { try { return { ...VER_DEFECTO, ...JSON.parse(localStorage.getItem(CLAVE_VER) ?? "{}") }; } catch { return VER_DEFECTO; } };

/** Color, opacidad translúcida y material realista de cada sólido, los mismos del 3D del edificio. */
function estiloSolido(tipo: TipoSolido, pal: Paleta): { color: number; opacidad: number; mat3d: Material3D } {
  switch (tipo) {
    case "viga": return { color: pal.viga, opacidad: OPACIDAD_TRANSPARENTE.viga, mat3d: "concreto" };
    case "placa": return { color: pal.placaConc, opacidad: OPACIDAD_TRANSPARENTE.muro, mat3d: "concreto" };
    case "ladrillo": return { color: pal.placaAlb, opacidad: OPACIDAD_TRANSPARENTE.muro, mat3d: "ladrillo" };
    case "ciclopeo": return { color: pal.columna, opacidad: OPACIDAD_TRANSPARENTE.columna, mat3d: "ciclopeo" };
    default: return { color: pal.losa, opacidad: OPACIDAD_TRANSPARENTE.losa, mat3d: "losa" };
  }
}

export function Escalera3D({ e, r }: { e: Escalera; r: ResultadoEscalera | null }) {
  const host = useRef<HTMLDivElement>(null);
  const visor = useRef<Visor3D | null>(null);
  const modelo = useRef<THREE.Group | null>(null);
  const suelo = useRef<THREE.Group | null>(null);
  const mando = useRef<MandoCamara | null>(null);
  // Tramo encuadrado: la cámara se ajusta al cambiar de tramo, no al cambiar una medida
  const encuadrado = useRef(""), pendiente = useRef("");
  const [ortografica, setOrtografica] = useState(leerOrtografica);
  const [ver, setVerEstado] = useState(leerVer);
  const setVer = (c: Partial<Ver3D>) => setVerEstado((v) => {
    const n = { ...v, ...c };
    try { localStorage.setItem(CLAVE_VER, JSON.stringify(n)); } catch { /* sin almacenamiento: solo esta sesión */ }
    return n;
  });
  const [caja, setCaja] = useState<number[] | null>(null);
  const [diametros, setDiametros] = useState<[string, number][]>([]);
  const tema = useBeamStore((s) => s.tema);
  const paletaColores = useBeamStore((s) => s.paletaColores);
  const coloresPersonal = useBeamStore((s) => s.coloresPersonal);
  const hilada = useAlbanileriaStore((s) => s.config.hilada);
  const config = useEscaleraStore((s) => s.config);
  const ctx = useEscaleraStore(useShallow((q) => ({ escaleras: q.escaleras, resultados: resultadoVigente(q)?.escaleras ?? null })));
  const datos = useMemo(() => escalera3D(e, r, config, ctx), [e, r, config, ctx]);
  const realista = ver.realista, translucido = !realista && ver.trsp;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const v = crearVisor(el, {
      modelo: () => modelo.current,
      // Se armó con la ventana oculta: se encuadra ahora que se ve
      alRedimensionar: (w, h) => {
        if (!pendiente.current || !modelo.current) return;
        encuadrar(v.camara, v.controls, new THREE.Box3().setFromObject(modelo.current), DIRECCION_ETABS, w / h);
        encuadrado.current = pendiente.current;
        pendiente.current = "";
      },
      alSoltarCaja: () => setCaja([...v.caja.min.toArray(), ...v.caja.max.toArray()]),
    });
    visor.current = v;
    mando.current = v.mando;
    // Un visor nuevo (también al volver a montarse) se encuadra con el modelo que reciba
    encuadrado.current = "";
    v.redimensionar();
    return () => {
      mando.current = null;
      [modelo, suelo].forEach((q) => { if (q.current) liberar(q.current); q.current = null; });
      v.liberar();
      visor.current = null;
    };
  }, []);

  useEffect(() => {
    const v = visor.current;
    if (!v) return;
    const pal = paletaEfectiva(tema, paletaColores, coloresPersonal);
    [modelo, suelo].forEach((q) => { if (q.current) { v.scene.remove(q.current); liberar(q.current); q.current = null; } });
    const aniso = Math.min(realista ? 16 : 8, v.renderer.capabilities.getMaxAnisotropy());
    const g = new THREE.Group();
    datos.solidos.forEach((q: Solido3D) => {
      const est = estiloSolido(q.tipo, pal);
      // Lo enterrado y los apoyos van detrás del casco donde se tocan
      const obj = prismaLateral(q.contorno, q.y0, q.y1, est.color, translucido ? est.opacidad : 1, pal.borde, q.tipo === "casco" ? 1 : 1.5);
      obj.userData.mat3d = est.mat3d;
      if (q.tipo === "ladrillo") {
        // Aparejo de ladrillo, como los muros de albañilería del edificio
        const mat = obj.material as THREE.MeshLambertMaterial;
        obj.updateMatrix();
        uvMundo(obj.geometry, obj.matrix);
        mat.map = texturaLadrillo(realista ? "realista" : "app", LARGO_CABEZA, hilada, aniso);
        mat.emissive.setHex(est.color);
        mat.emissiveIntensity = 0.3;
        mat.emissiveMap = mat.map;
      }
      g.add(obj);
    });
    if (realista) aplicarRealista(g, aniso);
    if (ver.acero && datos.barras.length) g.add(grupoArmado(datos.barras, undefined, realista));
    setDiametros(ver.acero && !realista ? diametrosALaVista(datos.barras) : []);
    v.scene.add(g);
    modelo.current = g;
    const box = new THREE.Box3().setFromObject(g);
    suelo.current = fijarAmbiente(v, g, { realista, tema, fondo: pal.fondo });
    if (suelo.current) v.scene.add(suelo.current);
    verInterior(g, caja ? v.caja.planos : null);
    if (encuadrado.current !== e.id && !box.isEmpty()) {
      const el = host.current;
      if (el && el.clientWidth > 2 && el.clientHeight > 2) {
        encuadrado.current = e.id;
        encuadrar(v.camara, v.controls, box, DIRECCION_ETABS, el.clientWidth / el.clientHeight);
      } else pendiente.current = e.id;
    }
    v.invalidar();
  }, [datos, ver.acero, translucido, realista, tema, paletaColores, coloresPersonal, hilada, e.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (visor.current) fijarCaja(visor.current, caja, modelo.current); }, [caja]);
  /** Ajusta la caja a toda la escalera y, si estaba apagada, la enciende. */
  const ajustarCaja = () => {
    if (!modelo.current) return;
    const box = new THREE.Box3().setFromObject(modelo.current).expandByScalar(0.15);
    setCaja([...box.min.toArray(), ...box.max.toArray()]);
  };
  const elegirProyeccion = (o: boolean) => {
    try { localStorage.setItem("sb-camara-orto", o ? "1" : "0"); } catch { /* sin almacenamiento: solo esta sesión */ }
    setOrtografica(o);
    visor.current?.proyeccion(o);
  };

  return (
    <div className="absolute inset-0 flex flex-col">
      <div ref={host} className="relative min-h-0 flex-1 overflow-hidden">
        <ViewCube mando={mando} />
        <LeyendaDiametros diametros={diametros} />
      </div>
      {/* Cinta de la vista 3D, como la del edificio: cámara, lo que se ve y la caja de sección al final */}
      <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
        <label className="flex items-center gap-1 px-0.5" title="Tipo de cámara">
          <Camera size={12} strokeWidth={1.6} />
          <select className="sb-input h-[18px] text-[10.5px]" value={ortografica ? "orto" : "persp"} onChange={(ev) => elegirProyeccion(ev.target.value === "orto")}>
            <option value="persp">Perspectiva</option>
            <option value="orto">Ortográfica</option>
          </select>
        </label>
        <Separador />
        <BotonHerramienta titulo="Acero" activo={ver.acero} onClick={() => setVer({ acero: !ver.acero })}>
          <span className="px-0.5">Acero</span>
        </BotonHerramienta>
        <BotonHerramienta titulo={realista ? "La vista realista no lleva transparencia: use la caja de sección" : "Concreto translúcido, para ver el acero"}
                          activo={translucido} deshabilitado={realista} onClick={() => setVer({ trsp: !ver.trsp })}>
          <span className="px-0.5">Transparente</span>
        </BotonHerramienta>
        <BotonHerramienta titulo="Vista realista" activo={realista} onClick={() => setVer({ realista: !realista })}>
          <span className="flex items-center gap-1 px-0.5"><IcoRealista size={13} />Realista</span>
        </BotonHerramienta>
        <div className="flex-1" />
        <BotonHerramienta titulo="Caja de sección" activo={!!caja}
                          onClick={() => (caja ? setCaja(null) : ajustarCaja())}>
          <span className="flex items-center gap-1 px-0.5"><IcoCajaSeccion size={13} />Caja de sección</span>
        </BotonHerramienta>
        <BotonHerramienta titulo="Ajustar la caja a toda la escalera" deshabilitado={!caja} onClick={ajustarCaja}>Ajustar</BotonHerramienta>
      </div>
    </div>
  );
}
