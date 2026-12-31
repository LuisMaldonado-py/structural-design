// Vista «3D» del diseñador de losas: el piso del nivel (losas con sus viguetas, vigas y vigas chatas) sobre un tramo corto
// de sus columnas y muros, con el acero de las franjas (lib/losaPiso3d.ts). Se maneja como el 3D de la escalera y el del
// edificio (lib/escena3d.ts): cámara de ETABS en perspectiva u ortográfica, cubo de vistas, sólidos con sus aristas, acero
// coloreado por diámetro con su leyenda, concreto translúcido, vista realista y caja de sección.
import { Camera } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { useShallow } from "zustand/react/shallow";
import {
  crearVisor, DIRECCION_ETABS, encuadrar, fijarCaja, grupoArmado, leerOrtografica, liberar, OPACIDAD_TRANSPARENTE,
  paletaEfectiva, prismasPlanta, verInterior, type Paleta, type Visor3D,
} from "../../lib/escena3d";
import { piso3D, type TipoSolidoPiso } from "../../lib/losaPiso3d";
import { reglaMuroAlb } from "../../lib/sistemaProyecto";
import { LARGO_CABEZA } from "../../lib/albanileria3d";
import { aplicarRealista, fijarAmbiente, mallaTecho, type Material3D } from "../../lib/realista3d";
import { texturaLadrillo, uvMundo } from "../../lib/texturas3d";
import { useAlbanileriaStore } from "../../store/useAlbanileriaStore";
import { useBeamStore } from "../../store/useBeamStore";
import { resultadoVigente, useLosaStore } from "../../store/useLosaStore";
import { IcoCajaSeccion, IcoRealista } from "../ui/Iconos";
import { BotonHerramienta, Separador } from "../ui/MenuDesplegable";
import { diametrosALaVista, LeyendaDiametros } from "./LeyendaDiametros";
import { ViewCube, type MandoCamara } from "./ViewCube";

/** Lo que se ve: acero, concreto translúcido y vista realista (se recuerda entre sesiones). */
interface Ver3D { acero: boolean; trsp: boolean; realista: boolean }
const CLAVE_VER = "sb-losa-3d";
const VER_DEFECTO: Ver3D = { acero: true, trsp: true, realista: false };
const leerVer = (): Ver3D => { try { return { ...VER_DEFECTO, ...JSON.parse(localStorage.getItem(CLAVE_VER) ?? "{}") }; } catch { return VER_DEFECTO; } };

/** Color, opacidad translúcida y material realista de cada sólido, los mismos del 3D del edificio. */
const ESTILO: Record<TipoSolidoPiso, (pal: Paleta) => { color: number; opacidad: number; mat3d: Material3D }> = {
  losa: (pal) => ({ color: pal.losa, opacidad: OPACIDAD_TRANSPARENTE.losa, mat3d: "losa" }),
  viga: (pal) => ({ color: pal.viga, opacidad: OPACIDAD_TRANSPARENTE.viga, mat3d: "concreto" }),
  columna: (pal) => ({ color: pal.columna, opacidad: OPACIDAD_TRANSPARENTE.columna, mat3d: "concreto" }),
  placa: (pal) => ({ color: pal.placaConc, opacidad: OPACIDAD_TRANSPARENTE.muro, mat3d: "concreto" }),
  ladrillo: (pal) => ({ color: pal.placaAlb, opacidad: OPACIDAD_TRANSPARENTE.muro, mat3d: "ladrillo" }),
};

/** `cinta`: lo que va al inicio de la cinta (el «Mostrar» de la planta, para volver a las otras vistas). */
export function Losa3D({ nivel, cinta }: { nivel: string; cinta?: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const visor = useRef<Visor3D | null>(null);
  const modelo = useRef<THREE.Group | null>(null);
  const suelo = useRef<THREE.Group | null>(null);
  const mando = useRef<MandoCamara | null>(null);
  // Nivel encuadrado: la cámara se ajusta al cambiar de nivel, no al cambiar el diseño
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
  const ed = useBeamStore((s) => s.edificio);
  const offsets = useBeamStore((s) => s.offsetsApoyos);
  const colorArea = useBeamStore((s) => s.colorArea);
  const sistemas = useBeamStore((s) => `${s.config.sistema_x}|${s.config.sistema_y}`);
  const hilada = useAlbanileriaStore((s) => s.config.hilada);
  const losas = useLosaStore(useShallow((s) => ({ niveles: s.niveles, secciones: s.secciones, config: s.config, resultados: s.resultados })));
  const datos = useMemo(() => {
    if (!ed) return null;
    const m = losas.niveles[nivel];
    const d = { niveles: m ? { [nivel]: m } : {}, secciones: losas.secciones, config: losas.config, resultados: { [nivel]: resultadoVigente(nivel, losas) } };
    return piso3D(ed, nivel, offsets, d, reglaMuroAlb(useBeamStore.getState().config, colorArea));
  }, [ed, nivel, offsets, losas, colorArea, sistemas]); // eslint-disable-line react-hooks/exhaustive-deps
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
    if (!v || !datos) return;
    const pal = paletaEfectiva(tema, paletaColores, coloresPersonal);
    [modelo, suelo].forEach((q) => { if (q.current) { v.scene.remove(q.current); liberar(q.current); q.current = null; } });
    const aniso = Math.min(realista ? 16 : 8, v.renderer.capabilities.getMaxAnisotropy());
    const g = new THREE.Group();
    // Una malla por tipo de sólido: las viguetas de todo el piso se dibujan de una vez
    (Object.keys(ESTILO) as TipoSolidoPiso[]).forEach((tipo) => {
      const est = ESTILO[tipo](pal);
      const obj = prismasPlanta(datos.solidos.filter((q) => q.tipo === tipo), est.color, translucido ? est.opacidad : 1, pal.borde, 0.5);
      if (!obj) return;
      obj.userData.mat3d = est.mat3d;
      if (tipo === "ladrillo") {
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
    const techo = realista ? mallaTecho(datos.techo, aniso) : null;
    if (techo) g.add(techo);
    if (realista) aplicarRealista(g, aniso);
    if (ver.acero && datos.barras.length) g.add(grupoArmado(datos.barras, undefined, realista));
    setDiametros(ver.acero && !realista ? diametrosALaVista(datos.barras) : []);
    v.scene.add(g);
    modelo.current = g;
    const box = new THREE.Box3().setFromObject(g);
    suelo.current = fijarAmbiente(v, g, { realista, tema, fondo: pal.fondo });
    if (suelo.current) v.scene.add(suelo.current);
    verInterior(g, caja ? v.caja.planos : null);
    if (encuadrado.current !== nivel && !box.isEmpty()) {
      const el = host.current;
      if (el && el.clientWidth > 2 && el.clientHeight > 2) {
        encuadrado.current = nivel;
        encuadrar(v.camara, v.controls, box, DIRECCION_ETABS, el.clientWidth / el.clientHeight);
      } else pendiente.current = nivel;
    }
    v.invalidar();
  }, [datos, ver.acero, translucido, realista, tema, paletaColores, coloresPersonal, hilada, nivel]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (visor.current) fijarCaja(visor.current, caja, modelo.current); }, [caja]);
  /** Ajusta la caja a todo el piso y, si estaba apagada, la enciende. */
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
      {/* Cinta de la vista 3D, como la de la escalera y la del edificio: cámara, lo que se ve y la caja de sección al final */}
      <div className="flex min-h-[24px] shrink-0 flex-wrap items-center gap-x-[2px] whitespace-nowrap border-t border-[var(--sb-border)] bg-[var(--sb-panel)] px-1.5 text-[10.5px]">
        {cinta}
        {cinta && <Separador />}
        <label className="flex items-center gap-1 px-0.5" title="Tipo de cámara">
          <Camera size={12} strokeWidth={1.6} />
          <select className="sb-input h-[18px] text-[10.5px]" value={ortografica ? "orto" : "persp"} onChange={(ev) => elegirProyeccion(ev.target.value === "orto")}>
            <option value="persp">Perspectiva</option>
            <option value="orto">Ortográfica</option>
          </select>
        </label>
        <Separador />
        <BotonHerramienta titulo={datos?.barras.length ? "Acero de las losas, con el color de cada diámetro" : "Sin diseño vigente: diseñe el piso para ver su acero"}
                          activo={ver.acero} onClick={() => setVer({ acero: !ver.acero })}>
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
        <BotonHerramienta titulo="Ajustar la caja a todo el piso" deshabilitado={!caja} onClick={ajustarCaja}>Ajustar</BotonHerramienta>
      </div>
    </div>
  );
}
