# -*- coding: utf-8 -*-
"""
DTOs del modelo estructural completo extraído de ETABS (vista 3D analítica + extruida + fuerzas).

Es el contrato JSON que consume el frontend (Electron/React/Three.js) para replicar el modelo:

    ModeloEtabs
    ├── meta                 archivo, versión, unidades, combinaciones usadas, advertencias
    ├── niveles              Base + pisos (z, altura)
    ├── grillas              ejes con extremos globales en planta (x1, y1, x2, y2)
    ├── materiales           E, ν, γ, f'c, fy (kgf/cm²)
    ├── secciones_frame      forma, t3/t2/tf/tw, perfil local 2-3, recubrimientos
    ├── secciones_area       losa / muro / deck, espesor real y espesor de render
    ├── nudos                coordenadas y restricciones
    ├── barras               modelo analítico (pi, pj, ejes locales, offsets) + extruido (prisma)
    ├── areas                polígono analítico + prisma extruido (cara superior/inferior)
    ├── cargas               patrones, casos y combinaciones
    ├── porticos             vigas continuas por nivel y eje con apoyos, luces libres y tramos
    └── fuerzas              envolventes por barra y estación (P, V2, V3, T, M2, M3)

Unidades del JSON: longitudes en m, fuerzas en tonf, momentos en tonf-m, E en tonf/m²,
f'c y fy en kgf/cm² (como en ``motor``). Los ejes locales siguen la convención CSI:
la matriz ``[e1, e2, e3]`` se expresa en coordenadas globales.

Todos los DTOs se serializan con ``to_dict()`` y se reconstruyen con ``ModeloEtabs.from_dict()``.
"""

from __future__ import annotations

import dataclasses
import json
import typing
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Type, TypeVar

T = TypeVar("T")
Vec = List[float]

VERSION_CONTRATO = "1.0.0"


# ---------------------------------------------------------------------------
# Serialización genérica (dataclasses anidadas, listas, diccionarios y Optional)
# ---------------------------------------------------------------------------

def _construir(tipo: Any, valor: Any) -> Any:
    """Reconstruye ``valor`` (proveniente de JSON) según la anotación ``tipo``."""
    if valor is None:
        return None
    origen = typing.get_origin(tipo)
    args = typing.get_args(tipo)
    if origen is typing.Union:  # Optional[X]
        no_nulos = [a for a in args if a is not type(None)]
        return _construir(no_nulos[0], valor) if len(no_nulos) == 1 else valor
    if origen in (list, List):
        return [_construir(args[0], v) for v in valor] if args else list(valor)
    if origen in (dict, Dict):
        return {k: _construir(args[1], v) for k, v in valor.items()} if args else dict(valor)
    if dataclasses.is_dataclass(tipo) and isinstance(valor, dict):
        return desde_dict(tipo, valor)
    return valor


def desde_dict(cls: Type[T], data: Dict[str, Any]) -> T:
    """Construye la dataclass ``cls`` ignorando claves desconocidas (compatibilidad hacia adelante)."""
    pistas = typing.get_type_hints(cls)
    kwargs = {f.name: _construir(pistas[f.name], data[f.name])
              for f in dataclasses.fields(cls) if f.name in data}  # type: ignore[arg-type]
    return cls(**kwargs)


class _Serializable:
    def to_dict(self) -> Dict[str, Any]:
        return dataclasses.asdict(self)  # type: ignore[call-overload]


# ---------------------------------------------------------------------------
# Metadatos y definiciones
# ---------------------------------------------------------------------------

@dataclass
class MetaModelo(_Serializable):
    archivo: str = ""
    nombre: str = ""
    programa: str = "ETABS"
    version_programa: str = ""
    version_contrato: str = VERSION_CONTRATO
    fecha_extraccion: str = ""
    unidades: Dict[str, str] = field(default_factory=lambda: {
        "longitud": "m", "fuerza": "tonf", "momento": "tonf-m", "E": "tonf/m2",
        "fc_fy": "kgf/cm2", "peso_especifico": "tonf/m3", "seccion_motor": "cm"})
    analizado: bool = False
    casos_analizados: List[str] = field(default_factory=list)
    combos_diseno: List[str] = field(default_factory=list)
    servicio: List[str] = field(default_factory=list)
    tiempo_extraccion_s: float = 0.0
    advertencias: List[str] = field(default_factory=list)
    modelos_auxiliares: Dict[str, Any] = field(default_factory=dict)   # resumen de la corrida (vacío: solo modelo original)


@dataclass
class NivelModelo(_Serializable):
    nombre: str
    z: float
    altura: float
    es_base: bool = False
    es_maestro: bool = False
    similar_a: Optional[str] = None


@dataclass
class GrillaModelo(_Serializable):
    """Eje de grilla en planta. ``orientacion``: 'X' (x = cte), 'Y' (y = cte) o 'G' (general)."""

    sistema: str
    nombre: str
    orientacion: str
    coordenada: Optional[float]
    x1: float
    y1: float
    x2: float
    y2: float
    visible: bool = True
    burbuja: str = "End"


@dataclass
class MaterialModelo(_Serializable):
    nombre: str
    tipo: str                         # acero | concreto | albanileria | refuerzo | tendon | aluminio | otro
    E: float = 0.0                    # tonf/m²
    nu: float = 0.0
    peso_especifico: float = 0.0      # tonf/m³
    fc: Optional[float] = None        # kgf/cm²
    fy: Optional[float] = None        # kgf/cm²
    fu: Optional[float] = None        # kgf/cm²


@dataclass
class SeccionFrameModelo(_Serializable):
    """Sección de barra. ``perfil_local``: contorno [u2, u3] (m) respecto al centro de la sección."""

    nombre: str
    forma: str                        # rectangular | circular | I | T | L | tubo | tubo_circular | canal | general
    tipo_etabs: int = 0
    material: str = ""
    t3: float = 0.0                   # m, peralte (dirección local 2)
    t2: float = 0.0                   # m, ancho (dirección local 3)
    tf: float = 0.0
    tw: float = 0.0
    t2b: float = 0.0
    tfb: float = 0.0
    area: float = 0.0
    I33: float = 0.0
    I22: float = 0.0
    J: float = 0.0
    modificadores: List[float] = field(default_factory=list)
    uso_concreto: Optional[str] = None          # 'viga' | 'columna' | None
    material_refuerzo: str = ""
    recubrimiento_sup: Optional[float] = None   # m (al centroide de barras, criterio ETABS)
    recubrimiento_inf: Optional[float] = None
    recubrimiento_col: Optional[float] = None
    perfil_local: List[Vec] = field(default_factory=list)
    perfil_hueco: List[Vec] = field(default_factory=list)
    # T y L («Mirror about 2 / 3»): sin espejo, el ala de la T queda hacia +2 y la esquina de la L en (−2, +3)
    espejo2: bool = False
    espejo3: bool = False
    # Sección no prismática (cartela) con extremos rectangulares: por segmento, de I a J, [t3 inicio, t2 inicio, t3 fin,
    # t2 fin, largo, tipo]; tipo 1: largo relativo, 2: absoluto (m). ``t3`` y ``t2`` quedan en 0
    segmentos: List[List[float]] = field(default_factory=list)
    # Sección del Section Designer que no es rectangular ni circular, trapezoidal o cruz (forma «poligonal»): vértices [u2, u3]
    # (m), antihorario y con el centro de su caja (t3 x t2) en (0, 0)
    contorno: List[Vec] = field(default_factory=list)
    motivo_sin_medidas: str = ""                # por qué no se pudo usar su geometría: «es hueca y no se diseña»…


@dataclass
class SeccionAreaModelo(_Serializable):
    nombre: str
    tipo: str                         # losa | muro | deck | losa_nervada | losa_reticular | otro
    subtipo: int = 0
    tipo_shell: int = 0               # 1 shell delgado, 2 grueso, 3 membrana, ...
    material: str = ""
    espesor: float = 0.0              # m, espesor real en ETABS (membranas pueden ser ~0)
    espesor_render: float = 0.0       # m, espesor usado para extruir
    espesor_estimado: bool = False    # True si el espesor de render se dedujo del nombre
    modificadores: List[float] = field(default_factory=list)
    tipo_losa: int = 0                # eSlabType: 0 losa, 1 ábaco, 2 rígida, 3 nervada, 4 reticular, 5 platea, 6 zapata
    # Losa nervada: {h, hf, bw_sup, bw_inf, s, direccion} en m; direccion = eje local (1 o 2) paralelo a los nervios
    nervios: Dict[str, float] = field(default_factory=dict)
    una_direccion: bool = False       # losa que reparte su carga en una dirección (la del eje local 1 del área)


# ---------------------------------------------------------------------------
# Objetos
# ---------------------------------------------------------------------------

@dataclass
class NudoModelo(_Serializable):
    id: str
    label: str
    nivel: str
    x: float
    y: float
    z: float
    restricciones: List[bool] = field(default_factory=lambda: [False] * 6)

    @property
    def es_apoyo(self) -> bool:
        return any(self.restricciones)


@dataclass
class ExtruidoFrame(_Serializable):
    """Prisma de la barra: ``ci``/``cj`` son los centros de la sección en cada extremo (con offsets)."""

    forma: str
    ci: Vec
    cj: Vec
    t3: float
    t2: float
    vertices: List[Vec] = field(default_factory=list)   # anillo i (n pts) + anillo j (n pts)
    caras: List[List[int]] = field(default_factory=list)


@dataclass
class ZonaRigida(_Serializable):
    automatica: bool = False
    L1: float = 0.0
    L2: float = 0.0
    factor_rigido: float = 0.0


@dataclass
class BarraModelo(_Serializable):
    id: str
    label: str
    nivel: str
    tipo: str                         # columna | viga | arriostre | nulo | otro
    seccion: str
    nudo_i: str
    nudo_j: str
    pi: Vec
    pj: Vec
    longitud: float
    angulo: float = 0.0
    cardinal: int = 10
    espejo2: bool = False
    offset_i: Vec = field(default_factory=lambda: [0.0, 0.0, 0.0])
    offset_j: Vec = field(default_factory=lambda: [0.0, 0.0, 0.0])
    e1: Vec = field(default_factory=lambda: [1.0, 0.0, 0.0])
    e2: Vec = field(default_factory=lambda: [0.0, 0.0, 1.0])
    e3: Vec = field(default_factory=lambda: [0.0, -1.0, 0.0])
    zona_rigida: ZonaRigida = field(default_factory=ZonaRigida)
    liberaciones_i: List[bool] = field(default_factory=lambda: [False] * 6)
    liberaciones_j: List[bool] = field(default_factory=lambda: [False] * 6)
    pier: Optional[str] = None
    spandrel: Optional[str] = None
    extruido: Optional[ExtruidoFrame] = None
    # Cargas de gravedad asignadas, por patrón: uniforme equivalente (total / longitud), tonf/m hacia abajo
    cargas: Dict[str, float] = field(default_factory=dict)
    # Las mismas con su posición, para el modelo analítico: [patrón, desde, hasta, w desde, w hasta] (m desde el nudo I,
    # tonf/m hacia abajo) y las puntuales [patrón, distancia, P] (tonf)
    cargas_tramos: List[List[Any]] = field(default_factory=list)
    cargas_puntuales: List[List[Any]] = field(default_factory=list)


@dataclass
class ExtruidoArea(_Serializable):
    espesor: float
    desplazamiento: float = 0.0        # m, desplazamiento del plano medio respecto al objeto (sobre la normal)
    cara_superior: List[Vec] = field(default_factory=list)
    cara_inferior: List[Vec] = field(default_factory=list)
    vertices: List[Vec] = field(default_factory=list)   # 8 vértices para un prisma cuadrilátero
    caras: List[List[int]] = field(default_factory=list) # caras poligonales [v0, v1, v2, v3]


@dataclass
class AreaModelo(_Serializable):
    id: str
    label: str
    nivel: str
    tipo: str                         # muro | losa | rampa | nulo | otro
    seccion: str
    nudos: List[str]
    poligono: List[Vec]
    normal: Vec
    espesor: float = 0.0
    es_abertura: bool = False
    pier: Optional[str] = None
    spandrel: Optional[str] = None
    diafragma: Optional[str] = None
    material_tipo: Optional[str] = None
    x1: Optional[float] = None        # Extremo 1 en planta para muros
    y1: Optional[float] = None
    x2: Optional[float] = None        # Extremo 2 en planta para muros
    y2: Optional[float] = None
    longitud: float = 0.0             # Longitud del muro en planta
    # Muros: borde superior real [[d, z], ...], d (m) desde (x1, y1); vacío si es horizontal (``poligono`` ya lo dice)
    tope: List[List[float]] = field(default_factory=list)
    extruido: Optional[ExtruidoArea] = None
    # Losas: ángulo del eje local 1 con +X (grados), carga uniforme de gravedad por patrón (tonf/m² hacia abajo) y
    # bordes con el momento liberado (edge release; borde k va del vértice k al k + 1, desde 0)
    angulo_local: float = 0.0
    cargas: Dict[str, float] = field(default_factory=dict)
    bordes_liberados: List[int] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Cargas
# ---------------------------------------------------------------------------

@dataclass
class PatronCarga(_Serializable):
    nombre: str
    tipo: str
    tipo_etabs: int = 0
    peso_propio: float = 0.0          # multiplicador de peso propio del patrón


@dataclass
class CasoCarga(_Serializable):
    nombre: str
    tipo: str
    tipo_etabs: int = 0
    estado: int = 0                   # 4 = análisis terminado


@dataclass
class ItemCombinacion(_Serializable):
    nombre: str
    es_combo: bool
    factor: float


@dataclass
class Combinacion(_Serializable):
    nombre: str
    tipo: str                         # lineal | envolvente | absoluta | srss | rango
    items: List[ItemCombinacion] = field(default_factory=list)


@dataclass
class CargasModelo(_Serializable):
    patrones: List[PatronCarga] = field(default_factory=list)
    casos: List[CasoCarga] = field(default_factory=list)
    combinaciones: List[Combinacion] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Pórticos (vigas continuas) y fuerzas
# ---------------------------------------------------------------------------

@dataclass
class ApoyoPortico(_Serializable):
    """Apoyo a lo largo del pórtico. ``s_*`` es la abscisa (m) medida desde el inicio del pórtico."""

    idx: int
    tipo: str                         # columna | placa
    label: str
    elementos: List[str]
    s_ini: float
    s_fin: float
    dimension_paralela: float         # m
    ancho_b: float                    # cm (perpendicular al eje de la viga)
    material_tipo: Optional[str] = None


@dataclass
class TramoPortico(_Serializable):
    id_tramo: int
    apoyo_izq: int
    apoyo_der: int
    s_cara_izq: float
    s_cara_der: float
    L_n: float
    seccion: str
    b: float                          # cm
    h: float                          # cm
    barras: List[str] = field(default_factory=list)
    fc: Optional[float] = None
    fy: Optional[float] = None
    rec_etabs: Optional[float] = None  # cm, recubrimiento al centroide de barras definido en ETABS


@dataclass
class EnvolventeTramo(_Serializable):
    """Envolvente del tramo con ``x`` local desde la cara izquierda (convención ``motor``)."""

    x: List[float] = field(default_factory=list)
    Mmax: List[float] = field(default_factory=list)
    Mmin: List[float] = field(default_factory=list)
    Vmax: List[float] = field(default_factory=list)
    Vmin: List[float] = field(default_factory=list)
    Tmax: List[float] = field(default_factory=list)
    Tmin: List[float] = field(default_factory=list)
    V_servicio_izq: float = 0.0
    V_servicio_der: float = 0.0
    extrapolado: bool = False


@dataclass
class PorticoModelo(_Serializable):
    id: str
    label: str
    nivel: str
    eje: str
    direccion: str                    # X | Y
    angulo: float                     # grados del eje del pórtico respecto a +X global
    z: float
    origen: Vec                       # punto global donde s = 0
    sentido: Vec                      # vector unitario global del eje del pórtico
    s_ini: float
    s_fin: float
    barras: List[str]
    apoyos: List[ApoyoPortico] = field(default_factory=list)
    tramos: List[TramoPortico] = field(default_factory=list)
    voladizo_izq: float = 0.0
    voladizo_der: float = 0.0
    disenable: bool = True
    envolventes: List[EnvolventeTramo] = field(default_factory=list)
    advertencias: List[str] = field(default_factory=list)

    def punto(self, s: float) -> Vec:
        return [self.origen[0] + self.sentido[0] * s, self.origen[1] + self.sentido[1] * s, self.z]


@dataclass
class FuerzasBarra(_Serializable):
    """Envolvente de fuerzas internas por estación. ``estaciones``: distancia desde el nudo I (m)."""

    estaciones: List[float] = field(default_factory=list)
    P_max: List[float] = field(default_factory=list)
    P_min: List[float] = field(default_factory=list)
    V2_max: List[float] = field(default_factory=list)
    V2_min: List[float] = field(default_factory=list)
    V3_max: List[float] = field(default_factory=list)
    V3_min: List[float] = field(default_factory=list)
    T_max: List[float] = field(default_factory=list)
    T_min: List[float] = field(default_factory=list)
    M2_max: List[float] = field(default_factory=list)
    M2_min: List[float] = field(default_factory=list)
    M3_max: List[float] = field(default_factory=list)
    M3_min: List[float] = field(default_factory=list)
    V2_servicio: List[float] = field(default_factory=list)
    por_combo: Dict[str, Dict[str, List[float]]] = field(default_factory=dict)


@dataclass
class FuerzasModelo(_Serializable):
    combos: List[str] = field(default_factory=list)
    servicio: List[str] = field(default_factory=list)
    barras: Dict[str, FuerzasBarra] = field(default_factory=dict)
    # Muros con etiqueta pier, clave "nivel|pier"; estaciones relativas a la altura del piso (0 = base, 1 = tope)
    piers: Dict[str, FuerzasBarra] = field(default_factory=dict)
    # Columnas: fuerzas por caso de servicio en sus extremos, {barra: {"CM": {"inf": [P,V2,V3,T,M2,M3], "sup": [...]}}}
    columnas_casos: Dict[str, Dict[str, Dict[str, List[float]]]] = field(default_factory=dict)
    casos_columnas: Dict[str, str] = field(default_factory=dict)   # {"CM": "Dead+SCM", "CV": "Live", ...}
    # Piers: fuerza por caso de servicio en la base (Bottom) de cada piso, {"nivel|pier": {"CM": [P,V2,V3,T,M2,M3]}}
    piers_casos: Dict[str, Dict[str, List[float]]] = field(default_factory=dict)
    # Cortante de entrepiso del sismo de cada dirección en la base del piso (tonf): {"nivel": {"X": V, "Y": V}}
    cortantes_piso: Dict[str, Dict[str, float]] = field(default_factory=dict)
    # Sismo espectral con el signo del modo dominante: {"SX": modo, "SY": modo} (vacío: magnitudes sin signo)
    sismo_con_signo: Dict[str, int] = field(default_factory=dict)
    # Muros que arrancan en la base: reacción de cada nudo de su borde inferior por caso de servicio (globales, la del
    # apoyo sobre el muro), {"etiqueta": {"nudo": {"xy": [x, y], "CM": [F1, F2, F3, M1, M2, M3], ...}}}. La etiqueta
    # es el pier o, sin pier, la del muro. Sirve a la cimentación con muros sin discretizar y sin pier.
    muros_reacciones: Dict[str, Dict[str, Dict[str, List[float]]]] = field(default_factory=dict)
    # Columnas que arrancan en un apoyo: la reacción de su nudo, con la misma forma, {barra: {nudo: {"xy": ..., "CM": ...}}}
    columnas_reacciones: Dict[str, Dict[str, Dict[str, List[float]]]] = field(default_factory=dict)
    # Con el modelo auxiliar de axiales: las fuerzas del pie de esas columnas en el modelo base, el de las reacciones
    columnas_casos_base: Dict[str, Dict[str, Dict[str, List[float]]]] = field(default_factory=dict)
    # Placas: desplazamiento elástico del tope de cada pier (m) con el sismo reducido, = el del sismo de diseño dividido
    # entre su factor de escala; SX en U1 y SY en U2: {"pier": {"SX": dx, "SY": dy, "z": z_tope}}
    desplazamiento_tope_piers: Dict[str, Dict[str, float]] = field(default_factory=dict)
    # Factor de escala del sismo de diseño (combinación asignada a SX y SY) sobre el sismo reducido: {"SX": 1.12, ...}
    factores_sismo: Dict[str, float] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# Modelo completo
# ---------------------------------------------------------------------------

@dataclass
class ModeloEtabs(_Serializable):
    meta: MetaModelo = field(default_factory=MetaModelo)
    niveles: List[NivelModelo] = field(default_factory=list)
    grillas: List[GrillaModelo] = field(default_factory=list)
    materiales: List[MaterialModelo] = field(default_factory=list)
    secciones_frame: List[SeccionFrameModelo] = field(default_factory=list)
    secciones_area: List[SeccionAreaModelo] = field(default_factory=list)
    nudos: List[NudoModelo] = field(default_factory=list)
    barras: List[BarraModelo] = field(default_factory=list)
    areas: List[AreaModelo] = field(default_factory=list)
    cargas: CargasModelo = field(default_factory=CargasModelo)
    diafragmas: List[str] = field(default_factory=list)
    piers: List[str] = field(default_factory=list)
    porticos: List[PorticoModelo] = field(default_factory=list)
    fuerzas: Optional[FuerzasModelo] = None

    # Índices de consulta
    def seccion_frame(self, nombre: str) -> Optional[SeccionFrameModelo]:
        return next((s for s in self.secciones_frame if s.nombre == nombre), None)

    def seccion_area(self, nombre: str) -> Optional[SeccionAreaModelo]:
        return next((s for s in self.secciones_area if s.nombre == nombre), None)

    def material(self, nombre: str) -> Optional[MaterialModelo]:
        return next((m for m in self.materiales if m.nombre == nombre), None)

    def barra(self, id_barra: str) -> BarraModelo:
        for b in self.barras:
            if b.id == id_barra:
                return b
        raise KeyError(f"No existe la barra '{id_barra}'.")

    def portico(self, id_portico: str) -> PorticoModelo:
        for p in self.porticos:
            if p.id == id_portico:
                return p
        raise KeyError(f"No existe el pórtico '{id_portico}'.")

    def niveles_pisos(self) -> List[NivelModelo]:
        return [n for n in self.niveles if not n.es_base]

    def resumen(self) -> Dict[str, int]:
        return {
            "niveles": len(self.niveles_pisos()), "grillas": len(self.grillas), "nudos": len(self.nudos),
            "columnas": sum(1 for b in self.barras if b.tipo == "columna"),
            "vigas": sum(1 for b in self.barras if b.tipo == "viga"),
            "otras_barras": sum(1 for b in self.barras if b.tipo not in ("columna", "viga")),
            "muros": sum(1 for a in self.areas if a.tipo == "muro"),
            "losas": sum(1 for a in self.areas if a.tipo == "losa"),
            "porticos": len(self.porticos),
            "porticos_disenables": sum(1 for p in self.porticos if p.disenable),
            "barras_con_fuerzas": len(self.fuerzas.barras) if self.fuerzas else 0,
        }

    # Serialización
    def to_json(self, indent: Optional[int] = None) -> str:
        return json.dumps(self.to_dict(), ensure_ascii=False, indent=indent)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "ModeloEtabs":
        return desde_dict(cls, data)

    @classmethod
    def from_json(cls, texto: str) -> "ModeloEtabs":
        return cls.from_dict(json.loads(texto))

    def guardar(self, ruta: str, indent: Optional[int] = None) -> None:
        with open(ruta, "w", encoding="utf-8") as f:
            f.write(self.to_json(indent=indent))

    @classmethod
    def cargar(cls, ruta: str) -> "ModeloEtabs":
        with open(ruta, "r", encoding="utf-8") as f:
            return cls.from_json(f.read())
