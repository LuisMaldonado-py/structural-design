# -*- coding: utf-8 -*-
"""
DTOs (Data Transfer Objects) de entrada del motor de vigas continuas.

Estos modelos desacoplan el motor analítico de ETABS: cualquier fuente de datos
(ETABS en vivo, Mock, JSON del frontend, FastAPI) debe resolverse a estas
estructuras antes de llegar al núcleo de cálculo. Todos son serializables a JSON
mediante ``to_dict()`` y reconstruibles con ``from_dict()``.

Unidades:
    - Luces / longitudes a lo largo del eje: m
    - Secciones (b, h, recubrimientos): cm
    - f'c, fy, Es: kgf/cm²
    - Vu: tonf ; Mu, Tu: tonf-m
    - Momento positivo = tracción inferior.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional

# "no_sismica": viga solo por gravedad (sótanos bajo la base sísmica, vigas chatas o a pedido): sin los requisitos del
# cap. 21 (Vu del análisis sin capacidad, sin zona de confinamiento, sin M⁺ ≥ k·M⁻) y con ρmáx = 0.75ρb (10.3.4)
SISTEMAS_VALIDOS = ("porticos", "muros", "albanileria", "no_sismica")
# «viga»: viga de otra dirección donde se apoya (gravedad); «libre»: extremo de un voladizo (ancho 0)
TIPOS_APOYO_VALIDOS = ("columna", "placa", "viga", "libre")
METODOS_PERALTE = ("practico", "automatico_exacto")
FORMULAS_VC = ("simplificada", "detallada")
CRITERIOS_CORTE = ("envolvente_exacta", "coeficientes", "critico")
ANCLAJES_PLACA = ("anclado_ld", "corrido")
NORMAS_E060 = ("2009", "2019")


@dataclass
class ConfiguracionArmado:
    """Panel de configuración normativa del armado (equivalente al modal 'Armado' de la app)."""

    sistema_estructural: str = "porticos"
    # Norma de diseño: versión de la E.060 y, adicionalmente, los criterios del ACI 318 adoptados en el proyecto
    norma_e060: str = "2009"
    criterios_aci: bool = True
    # E.060 10.5.3 (4/3·As requerido en lugar del mínimo) también en vigas sísmicas: la E.060 lo excluye (21.4.4.1 y
    # 21.5.2.1), pero se deja como opción del proyecto, activada por defecto (Luis, 2026-12-21, R2-VIG-03)
    regla_4_3: bool = True
    # Mpr de pórticos con fs = 1.25·fy y ϕ = 1 (opción, como en columnas); sin ella, 1.25·Mn (E.060 21.5.4.1)
    mpr_por_fy: bool = False
    # E.060 12.5.3(a): ldg × 0.7 en el gancho del nudo si el recubrimiento lateral es ≥ 6.5 cm (cola: 5 cm del apoyo)
    factor_07_gancho: bool = True
    diametros_corridas: List[str] = field(default_factory=lambda: ['5/8"', '3/4"'])
    diametros_bastones: List[str] = field(default_factory=lambda: ['5/8"', '3/4"', '1"'])
    diametros_estribos: List[str] = field(default_factory=lambda: ['3/8"'])
    n_ramas_estribo: int = 2

    # Peralte efectivo
    metodo_peralte_d: str = "practico"
    d_practico_1capa: float = 6.0
    d_practico_2capas: float = 8.0
    rec_libre: float = 4.0

    # Cortante del concreto
    formula_vc: str = "simplificada"
    factor_servicio_vg: float = 1.25

    # Corte de bastones
    criterio_corte: str = "envolvente_exacta"
    coef_baston_sup: float = 3.0            # Ln/3 desde la cara del apoyo
    coef_baston_inf_continuo: float = 5.0   # balancín inferior: Ln/5 desde un extremo continuo
    coef_baston_inf_apoyado: float = 7.0    # balancín inferior: Ln/7 desde el inicio o el final de la viga
    distancia_minima_extender_gancho: float = 0.30  # m
    # Dos barras iguales (mismo diámetro y cantidad) que quedan a menos de esto, en una placa o dentro de un tramo, van de
    # corrido: una sola barra en vez de dos anclajes o dos bastones que casi se tocan (criterio del proyecto). Las que se
    # cruzan van siempre como una sola; 0 = solo esas
    distancia_unir_barras: float = 0.50     # m
    max_escalones: int = 2
    ahorro_minimo_escalon: float = 0.15     # m, diferencia mínima entre escalones

    # Ganchos estándar a 90° en extremos de la viga completa (m)
    h_gancho_sup: float = 0.20
    h_gancho_inf: float = 0.15
    # Pata fija de los ganchos (m), sin subir a la del gancho estándar: la usan las vigas chatas (detalle típico de
    # Luis: 15 cm con 3 cm de recubrimiento). 0 = gancho estándar
    pata_gancho_fija: float = 0.0

    # Vigas chatas (h ≤ h_max: 17, 20 o 25 cm, del espesor de la losa)
    viga_chata_sin_vc_estribos: bool = True
    h_max_viga_chata: float = 25.0          # cm
    s_estribo_montaje: float = 0.25         # m
    # Cada tramo chato se diseña solo por gravedad (sin cap. 21), aunque el resto del pórtico sea sísmico
    chatas_gravedad: bool = True
    rec_libre_chata: float = 3.0            # cm, recubrimiento práctico de las vigas chatas
    # Sistema mixto (albañilería en una dirección, concreto armado en la otra): momentos × 1.25 en las vigas peraltadas
    # de la dirección de albañilería que trabajan a flexión. Criterio del proyecto, opcional y desactivado; la app solo
    # lo ofrece en el sistema mixto (en albañilería pura las soleras trabajan a tracción con el muro).
    amplificar_albanileria: bool = False

    # Flexión
    considerar_as_compresion: bool = False
    considerar_4_3: bool = True
    verificar_pandeo_estribos_16db: bool = True

    # Torsión de compatibilidad (E.060 11.6.2.2): en estructuras hiperestáticas donde la torsión se redistribuye tras
    # fisurarse, Tu se reduce a ϕ·1.1·√f'c·Acp²/Pcp. No vale si la torsión es necesaria para el equilibrio (11.6.2.1).
    torsion_compatibilidad: bool = False

    # Placas interiores (y columnas anchas): «anclado_ld» (defecto) ancla el acero de cada tramo dentro del apoyo —la corrida
    # con Ld recto, de corrido si las puntas de los dos lados quedan a ≤ distancia_unir_barras; los bastones con Ld recto o
    # gancho—; «corrido» lo pasa de un tramo al otro, como en una columna
    anclaje_placas: str = "anclado_ld"
    # m: una columna interior con este largo o más a lo largo de la viga se ancla como una placa (0 = nunca)
    ancho_columna_como_placa: float = 1.00
    # Decisión por apoyo (la marca el usuario con clic derecho): {índice de apoyo: {"corrida": pasa, "bastones": pasan}},
    # True = el acero pasa de corrido por el apoyo, False = se ancla en él; lo que no se marca sigue a `anclaje_placas`
    continuidad_apoyos: Dict[str, Dict[str, bool]] = field(default_factory=dict)
    # Luz del cortante por capacidad (Mn,i + Mn,d)/L: «libre», la luz libre ln de la E.060 21.4.3 / 21.5.4.1 (la del
    # proyecto), o «modelo», la del elemento en ETABS
    luz_cortante: str = "libre"
    # Tramos (índices) que se diseñan solo por gravedad aunque el pórtico sea sísmico: los marca el usuario, uno por uno
    tramos_gravedad: List[int] = field(default_factory=list)
    # Torsión por tramo (E.060 11.6.2): por defecto de compatibilidad, Tu ≤ ϕTcr (la mayoría de vigas); los tramos de
    # equilibrio (la torsión es necesaria para el equilibrio, p. ej. una viga que sostiene un voladizo) se marcan a mano.
    # `tramos_torsion_compatibilidad` sirve si el defecto fuera «equilibrio»
    torsion_por_defecto: str = "compatibilidad"
    tramos_torsion_equilibrio: List[int] = field(default_factory=list)
    tramos_torsion_compatibilidad: List[int] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.sistema_estructural = self.sistema_estructural.lower().strip()
        self.validar()

    def validar(self) -> None:
        """Valida los valores enumerados de la configuración."""
        reglas = (
            ("sistema_estructural", self.sistema_estructural, SISTEMAS_VALIDOS),
            ("metodo_peralte_d", self.metodo_peralte_d, METODOS_PERALTE),
            ("formula_vc", self.formula_vc, FORMULAS_VC),
            ("criterio_corte", self.criterio_corte, CRITERIOS_CORTE),
            ("anclaje_placas", self.anclaje_placas, ANCLAJES_PLACA),
            ("luz_cortante", self.luz_cortante, ("modelo", "libre")),
            ("norma_e060", self.norma_e060, NORMAS_E060),
        )
        for nombre, valor, validos in reglas:
            if valor not in validos:
                raise ValueError(f"ConfiguracionArmado.{nombre}='{valor}' inválido. Opciones: {validos}")
        if not self.diametros_corridas or not self.diametros_bastones or not self.diametros_estribos:
            raise ValueError("Las listas de diámetros permitidos no pueden estar vacías.")
        if self.max_escalones not in (1, 2):
            raise ValueError("max_escalones debe ser 1 o 2.")

    @property
    def factor_sismo(self) -> float:
        """Factor de amplificación de los momentos: 1.25 en las vigas de albañilería si se pidió, 1.0 en otro caso."""
        return 1.25 if self.sistema_estructural == "albanileria" and self.amplificar_albanileria else 1.0

    def es_chata(self, h_cm: float) -> bool:
        """Tramo chato: peralte de losa, h ≤ h_max_viga_chata."""
        return h_cm <= self.h_max_viga_chata + 1.0e-9

    def gravedad_tramo(self, h_cm: float) -> bool:
        """El tramo se diseña solo por gravedad: toda la viga lo está o es chato y así se pidió."""
        return self.sistema_estructural == "no_sismica" or (self.chatas_gravedad and self.es_chata(h_cm))

    @property
    def sistema_flexion(self) -> str:
        """Sistema equivalente para límites de cuantía y capacidad (albañilería → muros)."""
        return "muros" if self.sistema_estructural == "albanileria" else self.sistema_estructural

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "ConfiguracionArmado":
        campos = {k: v for k, v in data.items() if k in cls.__dataclass_fields__}
        return cls(**campos)


@dataclass
class NudoApoyoDTO:
    """Apoyo (columna o placa) de la viga continua."""

    id_apoyo: int
    tipo: str                    # "columna" | "placa"
    ancho_b: float               # cm, dimensión perpendicular al eje de la viga
    peralte_h: float             # cm, peralte de la sección del apoyo (informativo, ≈ dimension_paralela·100)
    dimension_paralela: float    # m, ancho de columna o longitud de placa a lo largo del eje
    es_extremo: bool = False
    label: str = ""

    def __post_init__(self) -> None:
        self.tipo = self.tipo.lower().strip()
        if self.tipo not in TIPOS_APOYO_VALIDOS:
            raise ValueError(f"Tipo de apoyo '{self.tipo}' inválido. Opciones: {TIPOS_APOYO_VALIDOS}")
        if self.dimension_paralela <= 0.0 and self.tipo != "libre":
            raise ValueError(f"Apoyo {self.id_apoyo}: dimension_paralela debe ser > 0.")
        if not self.label:
            prefijo = "C" if self.tipo == "columna" else "P"
            self.label = f"{prefijo}{self.id_apoyo}"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "NudoApoyoDTO":
        campos = {k: v for k, v in data.items() if k in cls.__dataclass_fields__}
        return cls(**campos)


@dataclass
class TramoContinuoDTO:
    """
    Tramo de la viga continua con sus envolventes discretas.

    ``x`` es local y se mide en metros desde la cara del apoyo izquierdo (x=0)
    hasta la cara del apoyo derecho (x=L_n).
    """

    id_tramo: int
    L_n: float                   # m, luz libre cara a cara
    b: float                     # cm
    h: float                     # cm
    rec: float = 4.0             # cm, recubrimiento libre al estribo
    fc: float = 210.0
    fy: float = 4200.0
    Es: float = 2000000.0
    Ec: float = 0.0              # kgf/cm², del material de ETABS (0: 15000·√f'c)
    x: List[float] = field(default_factory=list)
    Mmax: List[float] = field(default_factory=list)
    Mmin: List[float] = field(default_factory=list)
    Vmax: List[float] = field(default_factory=list)
    Vmin: List[float] = field(default_factory=list)
    Tmax: List[float] = field(default_factory=list)
    Tmin: List[float] = field(default_factory=list)
    V_servicio_izq: float = 0.0  # tonf, cortante de servicio (CM+CV) en la cara izquierda
    V_servicio_der: float = 0.0  # tonf, cortante de servicio (CM+CV) en la cara derecha
    nombre: str = ""
    # Solicitaciones por caso para la memoria: {"CM"|"CV"|"SX"|"SY": {"M_max", "M_min", "V_max", "V_min"}} en las estaciones x
    casos: Dict[str, Dict[str, List[float]]] = field(default_factory=dict)
    caso_sismo: str = ""         # "SX" | "SY": sismo en la dirección del pórtico; vacío: el de mayor cortante
    # Extremo con el momento M3 liberado en ETABS (rótula): no transmite momento al nudo, así que ahí no rige
    # la resistencia mínima sísmica ϕMn+ ≥ k1·ϕMn- de la cara (E.060 21.4.3 / 21.5.2.2)
    liberado_izq: bool = False
    liberado_der: bool = False
    # Luz del elemento en el modelo, de nudo a nudo de ETABS (m); 0 = desconocida (se toma de eje a eje de los apoyos)
    L_modelo: float = 0.0
    # Peralte variable (cartela): [[x, h, b], ...] con x (m) desde la cara izquierda y h, b en cm, lineal entre puntos y con la
    # cara superior recta. ``h`` es entonces el mayor peralte y ``b`` el menor ancho del tramo. Vacío: sección constante
    perfil: List[List[float]] = field(default_factory=list)

    def __post_init__(self) -> None:
        if self.L_n <= 0.0:
            raise ValueError(f"Tramo {self.id_tramo}: L_n debe ser > 0.")
        n = len(self.x)
        if n < 3:
            raise ValueError(f"Tramo {self.id_tramo}: se requieren al menos 3 estaciones en x.")
        for nombre in ("Mmax", "Mmin", "Vmax", "Vmin", "Tmax", "Tmin"):
            if len(getattr(self, nombre)) != n:
                raise ValueError(f"Tramo {self.id_tramo}: '{nombre}' debe tener {n} valores (igual que x).")
        if any(x2 < x1 for x1, x2 in zip(self.x[:-1], self.x[1:])):
            raise ValueError(f"Tramo {self.id_tramo}: x debe ser no decreciente.")
        if not self.nombre:
            self.nombre = f"Tramo {self.id_tramo}"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "TramoContinuoDTO":
        campos = {k: v for k, v in data.items() if k in cls.__dataclass_fields__}
        return cls(**campos)


@dataclass
class VigaContinuaInputDTO:
    """Entrada completa del motor: N tramos, N+1 apoyos y configuración de armado."""

    id_viga: str
    apoyos: List[NudoApoyoDTO]
    tramos: List[TramoContinuoDTO]
    config: ConfiguracionArmado = field(default_factory=ConfiguracionArmado)
    nombre: str = ""
    piso: Optional[str] = None
    eje: Optional[str] = None

    def __post_init__(self) -> None:
        if len(self.tramos) < 1:
            raise ValueError("La viga continua requiere al menos 1 tramo.")
        if len(self.apoyos) != len(self.tramos) + 1:
            raise ValueError(f"Se requieren N+1 apoyos: {len(self.tramos)} tramos y {len(self.apoyos)} apoyos.")
        for k, apoyo in enumerate(self.apoyos):
            debe_ser_extremo = k in (0, len(self.apoyos) - 1)
            if apoyo.es_extremo != debe_ser_extremo:
                apoyo.es_extremo = debe_ser_extremo
        if not self.nombre:
            self.nombre = self.id_viga

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id_viga": self.id_viga,
            "nombre": self.nombre,
            "piso": self.piso,
            "eje": self.eje,
            "config": self.config.to_dict(),
            "apoyos": [a.to_dict() for a in self.apoyos],
            "tramos": [t.to_dict() for t in self.tramos],
        }

    def to_json(self, indent: Optional[int] = 2) -> str:
        return json.dumps(self.to_dict(), indent=indent, ensure_ascii=False)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "VigaContinuaInputDTO":
        return cls(
            id_viga=str(data["id_viga"]),
            nombre=str(data.get("nombre", "")),
            piso=data.get("piso"),
            eje=data.get("eje"),
            config=ConfiguracionArmado.from_dict(data.get("config", {})),
            apoyos=[NudoApoyoDTO.from_dict(a) for a in data["apoyos"]],
            tramos=[TramoContinuoDTO.from_dict(t) for t in data["tramos"]],
        )

    @classmethod
    def from_json(cls, texto: str) -> "VigaContinuaInputDTO":
        return cls.from_dict(json.loads(texto))


# ---------------------------------------------------------------------------
# DTOs de edificio (planta 2D / vista 3D). Coordenadas de planta en m.
# Cualquier fuente de modelo (demo, ETABS en vivo) debe producir un EdificioDTO.
# ---------------------------------------------------------------------------

@dataclass
class EjeGrillaDTO:
    """Eje de grilla. 'X' = eje numérico vertical en planta (x constante); 'Y' = eje literal (y constante)."""

    nombre: str
    orientacion: str        # "X" (x = coordenada) | "Y" (y = coordenada)
    coordenada: float


@dataclass
class NivelDTO:
    nombre: str
    z: float                # m, cota del nivel (cara superior de losa)
    altura: float           # m, altura de entrepiso
    # Pisos típicos de ETABS: el piso maestro y, en los demás, a qué maestro son similares (Story Data: Similar To)
    es_maestro: bool = False
    similar_a: Optional[str] = None


@dataclass
class ColumnaDTO:
    """Columna en planta. Sin ``nivel`` se repite en todos los entrepisos (modelo demo).

    Con ``angulo`` ≠ 0, ``bx`` y ``by`` son las dimensiones según los ejes locales 2 y 3 de la sección,
    y el eje local 2 forma ``angulo`` (grados) con +X global.
    ``fuerzas``: envolvente por estación desde la base del entrepiso (P, V2, V3, T, M2, M3 _max/_min).
    """

    id: str
    label: str
    x: float
    y: float
    bx: float               # m, dimensión a lo largo de X
    by: float               # m, dimensión a lo largo de Y
    nivel: Optional[str] = None
    angulo: float = 0.0
    seccion: str = ""
    fuerzas: Optional[Dict[str, List[float]]] = None
    # --- diseño de columnas (opcionales: los JSON anteriores siguen siendo válidos)
    forma: str = "R"                     # "R", "C", "T", "L" (de ETABS) o "P" (no típica: su `contorno`); bx/by valen para "R"
    dims: Dict[str, float] = field(default_factory=dict)   # cm, como app_column (T: bf, h, tf, bw, giro; L: bx, by, tx, ty, giro; C: D)
    fc: float = 0.0                      # kgf/cm², de ETABS (0: el de la configuración)
    fy: float = 0.0                      # kgf/cm²
    Ec: float = 0.0                      # kgf/cm², del material de ETABS (0: 15000·√f'c)
    # Fuerzas por caso en los extremos del entrepiso, convención de ETABS (P < 0 compresión, ejes locales):
    # {"CM": {"inf": [P, V2, V3, T, M2, M3], "sup": [...]}, "CV": ..., "SX": ..., "SY": ...}
    fuerzas_casos: Dict[str, Dict[str, List[float]]] = field(default_factory=dict)
    h_viga: float = 0.0                  # m, peralte máximo de las vigas que llegan al nudo superior
    z_sup: Optional[float] = None        # m, cota del extremo superior si no llega al nivel (None: el nivel)
    area: float = 0.0                    # m², área de la sección del modelo (0: bx·by); una L o T llega con su caja en bx, by
    # Solo para planos (modelo físico): centro real de la sección respecto al eje analítico (x, y), en m, por el punto
    # de inserción (cardinal point) y los desplazamientos de ETABS. El diseño sigue con x, y.
    dx_fisico: float = 0.0
    dy_fisico: float = 0.0
    # Modelo analítico: longitud de los extremos dentro del nudo (m, «End Length Offsets» de ETABS, abajo y arriba) y la
    # fracción que es rígida («Rigid-zone factor»)
    brazo_inf: float = 0.0
    brazo_sup: float = 0.0
    factor_rigido: float = 0.0
    nu: float = 0.0                      # módulo de Poisson del material de ETABS (0: 0.2)
    # Columna que arranca en un apoyo: reacción de su nudo por caso (globales, la del apoyo sobre la columna), como en las
    # placas: [{"xy": [x, y], "CM": [F1, F2, F3, M1, M2, M3], ...}]. Es la carga de la cimentación
    reacciones_base: List[Dict[str, List[float]]] = field(default_factory=list)
    # Fuerzas de su pie en el modelo base cuando `fuerzas_casos` trae los axiales de un modelo auxiliar
    casos_pie_base: Dict[str, Dict[str, List[float]]] = field(default_factory=dict)
    # Forma «P» (sección no típica: trapecio, H, polígono…): vértices en cm, [según el eje 2, según el 3], antihorario y con
    # el centro de su caja (bx, by) en (0, 0). Vacío en las demás
    contorno: List[List[float]] = field(default_factory=list)

    def altura_en(self, nivel: "NivelDTO") -> float:
        """Altura (m) de la columna desde la base de su piso."""
        return nivel.altura if self.z_sup is None else self.z_sup - (nivel.z - nivel.altura)


@dataclass
class ConfiguracionColumnas:
    """Opciones del diseño de columnas (espejo de ``columnas.config.OpcionesDiseno`` para la interfaz)."""

    sistema_x: str = "SPE"               # valores de columnas.config.Sistema
    sistema_y: str = "SPE"
    fc: float = 210.0                    # kgf/cm², solo si la columna no trae el suyo (proyectos antiguos)
    fy: float = 4200.0                   # el refuerzo siempre es 4200
    recubrimiento: float = 4.0           # cm a la cara exterior del estribo
    estribo: str = 'Ø3/8"'
    rho_inicial: float = 0.01            # armado automático: cuantía mínima, uniforme y simétrico
    criterio_dc: str = "RADIAL"          # nombre de columnas.config.CriterioDC
    norma_diagrama: str = "E060"         # solo informativo: el Ø del diagrama es siempre el de la E.060 (columnas_engine.opciones_de)
    mpr_por_fy: bool = False             # criterio ACI: Mpr con 1.25·fy (E.060: Mpr = 1.25·Mn)
    magnificar_momentos: bool = False    # δ y M2,mín por esbeltez (E.060 10.11 a 10.13); False: Mu del análisis
    empalme: bool = False
    paso_estribos: float = 2.5     # cm, redondeo hacia abajo de So y S
    confinar_toda: bool = False
    compartir_armado: str = "no"         # "no" | "etiqueta" | "tramos"
    tramos_pisos: List[List[str]] = field(default_factory=list)   # [["T1", "T3"], ["T4", "T6"]]
    pisos_tipicos: Dict[str, str] = field(default_factory=dict)   # {"T1": "Típico 1", "T2": "Típico 1"}: comparten armado por etiqueta
    secciones_uniformes: List[str] = field(default_factory=list)  # claves de sección (columnas_engine.clave_seccion) con un solo armado
    # Pisos típicos marcados desde la elevación de una columna, por agrupador (la etiqueta, o "Sección <clave>" si la
    # sección es uniforme): {"C1": [["T1", "T2", "T3"], ["T4"]]}. Priman sobre ``pisos_tipicos``.
    pisos_tipicos_columna: Dict[str, List[List[str]]] = field(default_factory=dict)
    h_viga_defecto: float = 0.50         # m, si no se conoce la viga que llega

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "ConfiguracionColumnas":
        validos = {f for f in cls.__dataclass_fields__}
        return cls(**{k: v for k, v in (data or {}).items() if k in validos})


@dataclass
class PlacaDTO:
    """Segmento de muro en planta (eje x1,y1 → x2,y2). Sin ``nivel`` se repite en todos los entrepisos.

    ``fuerzas``: envolvente del pier (P, V2, M3 ... _max/_min) en la base y el tope del entrepiso; los paneles de
    un mismo pier comparten la misma envolvente.
    """

    id: str
    label: str
    x1: float
    y1: float
    x2: float
    y2: float
    espesor: float          # m
    nivel: Optional[str] = None
    seccion: str = ""
    fuerzas: Optional[Dict[str, List[float]]] = None
    material: str = "concreto"   # "concreto" | "albanileria"
    # Fuerza del pier por caso en la base del entrepiso, convención de ETABS (P < 0 compresión, ejes del pier: 2 a lo
    # largo del muro): {"CM": [P, V2, V3, T, M2, M3], ...}. Los paneles de un mismo pier comparten el valor.
    fuerzas_casos: Dict[str, List[float]] = field(default_factory=dict)
    angulo_pier: Optional[float] = None   # grados del eje 2 del pier con +X (None: el del panel)
    fc: Optional[float] = None            # kgf/cm², f'c del material del muro en ETABS (placas)
    Ec: Optional[float] = None            # kgf/cm², Ec del material del muro en ETABS
    # Muro que arranca en la base sin fuerzas de pier: reacción de cada nudo de su borde inferior por caso (globales, la
    # del apoyo sobre el muro), [{"xy": [x, y], "CM": [F1, F2, F3, M1, M2, M3], ...}]. Los paneles de un muro la comparten.
    reacciones_base: List[Dict[str, List[float]]] = field(default_factory=list)
    # Objetos de muro de ETABS en que está partido (x1, y1, x2, y2 de cada uno; vacío: uno solo). El modelo de losas
    # pone un elemento por objeto, como ETABS
    paneles: List[List[float]] = field(default_factory=list)
    nu: float = 0.0                      # módulo de Poisson del material de ETABS (0: 0.2)
    # Borde superior real si no llega al nivel (techo inclinado, parapeto): [[d, z], ...], d (m) desde (x1, y1) y z la cota
    # absoluta (m). Vacío: hasta el nivel
    tope: List[List[float]] = field(default_factory=list)

    def altura_en(self, nivel: "NivelDTO") -> float:
        """Altura media (m) del muro en su piso."""
        if not self.tope:
            return nivel.altura
        L = self.tope[-1][0] - self.tope[0][0]
        area = sum((b[0] - a[0]) * (a[1] + b[1]) / 2 for a, b in zip(self.tope, self.tope[1:]))
        return (area / L if L > 1e-6 else self.tope[0][1]) - (nivel.z - nivel.altura)

    def altura_max_en(self, nivel: "NivelDTO") -> float:
        """Altura (m) del punto más alto del muro sobre la base de su piso."""
        return max(z for _, z in self.tope) - (nivel.z - nivel.altura) if self.tope else nivel.altura


@dataclass
class LosaDTO:
    """Losa, descanso o tramo de escalera. ``z``: cota real de cada vértice (vacía: el área está en la cara superior del nivel)."""

    nivel: str
    poligono: List[List[float]]
    espesor: float = 0.20
    id: str = ""
    z: List[float] = field(default_factory=list)
    # --- diseño de losas (opcionales: los modelos guardados antes siguen siendo válidos)
    seccion: str = ""                    # sección del modelo
    tipo: str = ""                       # "aligerada" | "maciza" | "" (membrana o sin espesor real: se define en la app)
    h: float = 0.0                       # m, peralte total (0: no se conoce)
    hf: float = 0.05                     # m, losa superior de la aligerada
    bw: float = 0.10                     # m, ancho del nervio
    s: float = 0.40                      # m, entre ejes de nervios
    angulo: float = 0.0                  # grados con +X de los nervios (aligerada) o del eje local 1
    cm: float = 0.0                      # tonf/m², carga muerta del modelo sobre el paño (con el peso propio que le da ETABS)
    cv: float = 0.0                      # tonf/m², carga viva
    fc: float = 0.0                      # kgf/cm² (0: el de la configuración)
    Ec: float = 0.0                      # kgf/cm², del material de ETABS (0: 15000·√f'c)
    liberados: List[int] = field(default_factory=list)   # bordes con el momento liberado (borde k: vértice k → k + 1)
    nu: float = 0.0                      # módulo de Poisson del material de ETABS (0: 0.2)
    una_direccion: bool = False          # reparte su carga en una dirección, la de ``angulo`` (membrana de un aligerado)
    membrana: bool = False               # membrana delgada del modelo, sin sección real: la app propone su peralte


@dataclass
class VigaSecundariaDTO:
    """Viga que no forma un pórtico diseñable (apoyada en vigas, voladizo, sin dos apoyos): solo se dibuja."""

    id: str
    label: str
    nivel: str
    x1: float
    y1: float
    x2: float
    y2: float
    b: float                # cm
    h: float                # cm
    seccion: str = ""
    motivo: str = ""
    fuerzas: Optional[Dict[str, List[float]]] = None
    nodos: Optional[List[float]] = None   # [x1, y1, x2, y2] de sus nudos en el modelo de barras, si difieren de sus extremos
    # Solo para planos: eje real de la sección corrido en planta, perpendicular al eje analítico (m, hacia la normal
    # (-uy, ux) del sentido 1→2), y cara superior respecto al nivel (m), por el punto de inserción de ETABS.
    excentricidad: float = 0.0
    dz_superior: float = 0.0
    cargas: Dict[str, float] = field(default_factory=dict)   # {"CM", "CV"} tonf/m sobre la viga, sin su peso propio
    fc: float = 0.0                      # kgf/cm², del material de ETABS (0: el de la configuración)
    Ec: float = 0.0                      # kgf/cm², del material de ETABS (0: 15000·√f'c)


@dataclass
class VigaAnaliticaDTO:
    """Viga del modelo analítico de ETABS: una barra de nudo a nudo, tal como está en el modelo, con sus rótulas, su zona
    rígida y sus cargas donde están. Es la que entra en los análisis de la app (losas); los pórticos y las secundarias
    son el modelo de detalle (diseño y planos)."""

    id: str
    label: str
    nivel: str
    x1: float               # nudo I
    y1: float
    x2: float               # nudo J
    y2: float
    b: float                # cm
    h: float                # cm
    seccion: str = ""
    articulada_i: bool = False           # momento M3 liberado en el extremo
    articulada_j: bool = False
    brazo_i: float = 0.0                 # m, extremo dentro del nudo («End Length Offset»)
    brazo_j: float = 0.0
    factor_rigido: float = 0.0           # fracción rígida de los brazos («Rigid-zone factor»)
    excentricidad: float = 0.0           # m, eje real en planta respecto al analítico (hacia la normal): huella de apoyo
    cargas: List[List[Any]] = field(default_factory=list)      # ["CM" | "CV", desde, hasta, w desde, w hasta]: m desde I, tonf/m, sin peso propio
    puntuales: List[List[Any]] = field(default_factory=list)   # ["CM" | "CV", distancia desde I (m), P (tonf)]
    fc: float = 0.0                      # kgf/cm², del material de ETABS (0: el de la configuración)
    Ec: float = 0.0                      # kgf/cm², del material de ETABS (0: 15000·√f'c)
    nu: float = 0.0                      # módulo de Poisson del material de ETABS (0: 0.2)
    # Peralte variable: [[s, h, b], ...] con s (m) desde el nudo I y h, b en cm. ``h`` es el mayor. Vacío: constante
    perfil: List[List[float]] = field(default_factory=list)


@dataclass
class VigaEdificioDTO:
    """Pórtico (viga continua) ubicado en planta, con su entrada de diseño completa."""

    id_viga: str
    label: str
    nivel: str
    eje: str
    direccion: str          # "X" | "Y" (dirección del eje longitudinal de la viga)
    x1: float
    y1: float
    x2: float
    y2: float
    b: float                # cm
    h: float                # cm
    viga: VigaContinuaInputDTO
    nodos: Optional[List[float]] = None   # [x1, y1, x2, y2] de los nudos extremos en el modelo de barras (x1..y2 son caras de apoyo)
    # Solo para planos (como en VigaSecundariaDTO): el diseño sigue con el eje analítico
    excentricidad: float = 0.0
    dz_superior: float = 0.0
    cargas: Dict[str, float] = field(default_factory=dict)   # {"CM", "CV"} tonf/m sobre la viga, sin su peso propio
    etiquetas: List[str] = field(default_factory=list)       # nombre de la viga del modelo en cada tramo («B23»)
    secciones: List[str] = field(default_factory=list)       # sección del modelo en cada tramo («VS1-05»): la que va en los planos en planta

    def to_dict(self) -> Dict[str, Any]:
        d = {k: getattr(self, k) for k in ("id_viga", "label", "nivel", "eje", "direccion", "x1", "y1", "x2", "y2", "b", "h",
                                            "nodos", "excentricidad", "dz_superior", "cargas", "etiquetas", "secciones")}
        d["viga"] = self.viga.to_dict()
        return d

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "VigaEdificioDTO":
        campos = {k: data[k] for k in ("id_viga", "label", "nivel", "eje", "direccion",
                                        "x1", "y1", "x2", "y2", "b", "h")}
        return cls(**campos, viga=VigaContinuaInputDTO.from_dict(data["viga"]), nodos=data.get("nodos"),
                   excentricidad=float(data.get("excentricidad", 0.0)), dz_superior=float(data.get("dz_superior", 0.0)),
                   cargas=dict(data.get("cargas") or {}), etiquetas=[str(q) for q in data.get("etiquetas") or []],
                   secciones=[str(q) for q in data.get("secciones") or []])


@dataclass
class EdificioDTO:
    nombre: str
    fuente: str             # "demo" | "etabs"
    niveles: List[NivelDTO]
    ejes: List[EjeGrillaDTO]
    columnas: List[ColumnaDTO]
    placas: List[PlacaDTO]
    losas: List[LosaDTO]
    vigas: List[VigaEdificioDTO]
    vigas_secundarias: List[VigaSecundariaDTO] = field(default_factory=list)
    info: Dict[str, Any] = field(default_factory=dict)   # archivo, versión, combinaciones, advertencias
    vigas_analiticas: List[VigaAnaliticaDTO] = field(default_factory=list)   # modelo analítico (vacío: modelo guardado antes)

    def viga(self, id_viga: str) -> VigaEdificioDTO:
        for v in self.vigas:
            if v.id_viga == id_viga:
                return v
        raise KeyError(f"No existe la viga '{id_viga}'.")

    def to_dict(self) -> Dict[str, Any]:
        return {
            "nombre": self.nombre, "fuente": self.fuente,
            "niveles": [asdict(n) for n in self.niveles], "ejes": [asdict(e) for e in self.ejes],
            "columnas": [asdict(c) for c in self.columnas], "placas": [asdict(p) for p in self.placas],
            "losas": [asdict(lo) for lo in self.losas], "vigas": [v.to_dict() for v in self.vigas],
            "vigas_secundarias": [asdict(v) for v in self.vigas_secundarias], "info": dict(self.info),
            "vigas_analiticas": [asdict(v) for v in self.vigas_analiticas],
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "EdificioDTO":
        return cls(
            nombre=data["nombre"], fuente=data["fuente"],
            niveles=[NivelDTO(**n) for n in data["niveles"]], ejes=[EjeGrillaDTO(**e) for e in data["ejes"]],
            columnas=[ColumnaDTO(**c) for c in data["columnas"]], placas=[PlacaDTO(**p) for p in data["placas"]],
            losas=[LosaDTO(**lo) for lo in data["losas"]], vigas=[VigaEdificioDTO.from_dict(v) for v in data["vigas"]],
            vigas_secundarias=[VigaSecundariaDTO(**v) for v in data.get("vigas_secundarias", [])],
            info=dict(data.get("info", {})),
            vigas_analiticas=[VigaAnaliticaDTO(**v) for v in data.get("vigas_analiticas", [])],
        )


# ---------------------------------------------------------------------------------------------------------------------
# Cimentación (zapatas y vigas de cimentación dibujadas en la planta de la base). Unidades: m; qadm en kgf/cm².

@dataclass
class SeccionZapataDTO:
    nombre: str
    h: float                 # m, espesor; el largo y el ancho se dibujan en planta


@dataclass
class SeccionVigaCimDTO:
    nombre: str
    b: float                 # m
    h: float                 # m


@dataclass
class ZapataDTO:
    id: str
    tipo: str                # "aislada" | "perimetral" | "esquinera" | "combinada"
    x0: float
    y0: float
    x1: float
    y1: float
    seccion: str
    columnas: List[str] = field(default_factory=list)
    placas: List[str] = field(default_factory=list)      # etiquetas de pier
    tipo_manual: bool = False
    qadm: Optional[float] = None                          # kgf/cm² (None: el del proyecto)
    ks: Optional[float] = None                            # kgf/cm³ (None: el del proyecto)
    hr: Optional[float] = None                            # m, relleno sobre la zapata (None: el del proyecto)


@dataclass
class VigaCimentacionDTO:
    """Viga de cimentación entre dos extremos: el nudo de ETABS de una columna (``colA``: su id) o un nudo de una placa
    (``colA``: la etiqueta del pier; ``nudoA``: el punto de su eje, p. ej. un extremo del muro), como en SAFE."""
    id: str
    colA: str
    colB: str
    seccion: str
    resorte: bool = True     # resorte lineal ks·b en los tramos fuera de las zapatas
    nudoA: Optional[List[float]] = None   # m, [x, y]
    nudoB: Optional[List[float]] = None


@dataclass
class ConfiguracionCimentacion:
    qadm: float = 2.0                    # kgf/cm²
    hr: float = 1.00                     # m, relleno sobre la zapata de mayor peralte (NPT a su cara superior)
    # Todas las zapatas y los cimientos corridos se fundan al mismo nivel: NFZ = −(hr + h de la zapata de mayor
    # peralte); una zapata más delgada lleva más relleno encima. Sin él, cada zapata a hr de su cara superior.
    fondo_comun: bool = True
    gamma_relleno: float = 1.8           # tonf/m³
    sc_piso: float = 0.25                # tonf/m², va a CV
    h_piso: float = 0.10                 # m, piso de concreto sobre el relleno (dentro de hr), con γ del concreto
    ks: Optional[float] = None           # kgf/cm³; None = Morrison(qadm)
    fc: float = 210.0                    # kgf/cm², zapatas y vigas de cimentación
    fy: float = 4200.0
    recubrimiento: float = 7.5           # cm, contra el suelo (E.060 7.7.1)
    h_min: float = 0.50                  # m
    diametros: List[str] = field(default_factory=lambda: ['1/2"', '5/8"', '3/4"'])
    paso_dim: float = 0.05               # m, redondeo de B, L y h
    sep_min_zapatas: float = 0.30        # m, separación libre mínima entre zapatas de Proponer (menos: una combinada)
    paso_s: float = 0.025                # m, redondeo de espaciamientos
    contacto_min_sismo: float = 0.80     # NCh433 7.2.1
    tam_malla: float = 0.25              # m
    criterios_aci: bool = True           # ACI 318: 14/fy en el As mín de vigas de cimentación
    incremento_sismo: bool = True        # 1.3·qadm con sismo (E.060 15.2.4)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "ConfiguracionCimentacion":
        validos = set(cls.__dataclass_fields__)
        return cls(**{k: v for k, v in (data or {}).items() if k in validos})


@dataclass
class ConfiguracionAlbanileria:
    """Albañilería confinada (NTE E.070). Los casos SX y SY del modelo son el sismo severo (R = 3)."""
    # Albañilería confinada de arcilla (la única que diseña la app): Tabla 9 de la E.070 (King Kong industrial: f'm = 65,
    # v'm = 8.1); Em = 500·f'm. f'm y v'm son independientes; en diseño v'm ≤ √f'm (5.1.8)
    fm: float = 65.0                     # kgf/cm²
    vm: float = 8.1                      # kgf/cm²
    hilada: float = 0.10                 # m, ladrillo más junta
    largo_con_columnas: bool = True      # L hasta las caras exteriores de las columnas modeladas en sus extremos (7.1.1b)
    profundidad_base: float = 0.0        # m, base del modelo bajo el piso (0: arranca en el NPT, como en cimentación y pórticos)
    # m, altura libre de los muros del primer piso (sobre el sobrecimiento) para todos a la vez; 0: la del modelo. El
    # modelo suele empotrarse en la zapata, así que su primer entrepiso es más alto que el muro (t ≥ h/20, 7.1.1a)
    h_primer_piso: float = 0.0
    ladrillo: str = "LADRILLO TIPO IV|KK 18H"   # rótulo del muro en los planos («|»: salto de línea)
    # Confinamientos
    fc: float = 175.0                    # kgf/cm² (7.2.1f: mínimo 175)
    fy: float = 4200.0
    recubrimiento: float = 2.0           # cm, al estribo (11.10)
    mu: float = 1.0                      # corte-fricción: 0.8 junta sin tratamiento, 1.0 junta rugosa (8.6.3-a.2)
    peralte_minimo: float = 15.0         # cm (7.2.5)
    paso_peralte: float = 5.0            # cm
    diametros: List[str] = field(default_factory=lambda: ['8mm', '3/8"', '1/2"', '5/8"', '3/4"'])
    estribos: List[str] = field(default_factory=lambda: ['6mm', '8mm', '3/8"'])
    h_solera: float = 20.0               # cm, peralte de la solera: el espesor de la losa (7.2.4)
    agrupar_armado: float = 0.65         # un mismo tipo reúne los armados de una sección con al menos esta fracción del mayor
    # Sismo (E.030)
    Z: float = 0.45
    U: float = 1.0
    S: float = 1.0
    factor_moderado: float = 0.5         # sismo moderado = mitad del severo (8.2.2b)
    fraccion_cv: float = 0.25            # carga viva en Pg (E.030 art. 26; 0.5 en edificaciones A y B)
    zona_1: bool = False                 # zona sísmica 1: t ≥ h/25 (7.1.1a)
    # Cimiento corrido y sobrecimiento (qadm: el de la cimentación). Su fondo (NFC, bajo el NPT) es propio, como en los
    # planos de Luis (NFC = −1.00), o el de las zapatas (NFZ) con ``fondo_con_zapatas``
    fondo_cimiento: float = 1.00         # m bajo el NPT
    fondo_con_zapatas: bool = False
    ancho_minimo_cimiento: float = 0.40  # m
    paso_cimiento: float = 0.10          # m
    sobre_npt: float = 0.20              # m, sobrecimiento por encima del piso
    bajo_npt: float = 0.30               # m, del piso a la cara superior del cimiento (falso piso y relleno)
    sobrecimiento_armado: bool = False
    gamma_ciclopeo: float = 2.3          # tonf/m³

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "ConfiguracionAlbanileria":
        validos = set(cls.__dataclass_fields__)
        return cls(**{k: v for k, v in (data or {}).items() if k in validos})



@dataclass
class ConfiguracionEscaleras:
    """Escaleras de concreto armado: losa en una dirección, solo gravedad (NTE E.060). Diseño por metro de ancho."""
    fc: float = 210.0                    # kgf/cm²
    fy: float = 4200.0
    recubrimiento: float = 2.0           # cm, libre a la barra (7.7.1: losas)
    gamma: float = 2.4                   # tonf/m³, concreto armado
    # Armado: el principal inferior no baja de ``d_inferior``; el superior y el transversal parten de los suyos
    d_inferior: str = '1/2"'
    d_superior: str = '3/8"'
    d_transversal: str = '3/8"'
    diametros: List[str] = field(default_factory=lambda: ['3/8"', '1/2"', '5/8"', '3/4"'])
    s_max: float = 0.25                  # m, separación máxima que se coloca (la norma: 3·t y 0.40 m)
    # Como los planos de detalle: el principal inferior se elige con reserva sobre el As calculado (queda entre 1.3 y 1.5
    # en el tramo más exigido de cada lámina; con 1.06 ya pasan a la separación siguiente) y todos los tramos llevan el
    # armado del más exigido. El transversal sigue la separación del principal.
    holgura_inferior: float = 1.25
    uniformar: bool = True
    superior: str = "corrido"            # "corrido" | "bastones" (hipotenusa / 3.5 desde cada extremo de la rampa)
    transversal: str = "cada_capa"       # 0.0018·b·t "cada_capa" | "repartido" entre las dos capas (lo que pide 9.7.2)
    # Criterios
    relacion_peralte: float = 25.0       # garganta mínima t = Ln / relación (predimensionamiento usual: 20 a 25)
    # Cimiento del arranque
    qadm: float = 2.0                    # kgf/cm²
    gamma_ciclopeo: float = 2.3          # tonf/m³
    # Uso de la edificación: la app da con él la sobrecarga de los tramos (E.020: vivienda 0.20; oficinas y centros
    # educativos 0.40 tonf/m²). El motor usa la CV de cada tramo
    uso: str = "vivienda"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "ConfiguracionEscaleras":
        validos = set(cls.__dataclass_fields__)
        return cls(**{k: v for k, v in (data or {}).items() if k in validos})


SECCION_ZAPATA_DEFECTO = SeccionZapataDTO("Z-60", 0.60)
SECCION_VIGA_CIM_DEFECTO = SeccionVigaCimDTO("VC-40x70", 0.40, 0.70)


def nombre_seccion_zapata(h: float) -> str:
    return f"Z-{round(h * 100):g}"


def nombre_seccion_viga_cim(b: float, h: float) -> str:
    return f"VC-{round(b * 100):g}x{round(h * 100):g}"


@dataclass
class ModeloCimentacionDTO:
    zapatas: List[ZapataDTO] = field(default_factory=list)
    vigas: List[VigaCimentacionDTO] = field(default_factory=list)
    secciones_zapata: List[SeccionZapataDTO] = field(default_factory=lambda: [SECCION_ZAPATA_DEFECTO])
    secciones_viga: List[SeccionVigaCimDTO] = field(default_factory=lambda: [SECCION_VIGA_CIM_DEFECTO])

    def seccion_zapata(self, nombre: str) -> SeccionZapataDTO:
        return next((s for s in self.secciones_zapata if s.nombre == nombre), self.secciones_zapata[0])

    def seccion_viga(self, nombre: str) -> SeccionVigaCimDTO:
        return next((s for s in self.secciones_viga if s.nombre == nombre), self.secciones_viga[0])

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        for v in d["vigas"]:                     # sin nudo: el extremo es una columna (como guarda la app)
            for k in ("nudoA", "nudoB"):
                if v[k] is None:
                    del v[k]
        return d

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "ModeloCimentacionDTO":
        """Acepta el formato anterior de la app (zapatas con ``espesor``, vigas con ``b`` y ``h``) y lo migra a secciones."""
        data = data or {}
        sz = [SeccionZapataDTO(**s) for s in data.get("secciones_zapata") or []]
        sv = [SeccionVigaCimDTO(**s) for s in data.get("secciones_viga") or []]
        zapatas: List[ZapataDTO] = []
        for z in data.get("zapatas") or []:
            z = dict(z)
            if not z.get("seccion"):
                nom = nombre_seccion_zapata(float(z.get("espesor", SECCION_ZAPATA_DEFECTO.h)))
                if not any(s.nombre == nom for s in sz):
                    sz.append(SeccionZapataDTO(nom, float(z.get("espesor", SECCION_ZAPATA_DEFECTO.h))))
                z["seccion"] = nom
            if "tipoManual" in z:
                z["tipo_manual"] = z.pop("tipoManual")
            zapatas.append(ZapataDTO(**{k: v for k, v in z.items() if k in ZapataDTO.__dataclass_fields__}))
        vigas: List[VigaCimentacionDTO] = []
        for v in data.get("vigas") or []:
            v = dict(v)
            if not v.get("seccion"):
                b, h = float(v.get("b", SECCION_VIGA_CIM_DEFECTO.b)), float(v.get("h", SECCION_VIGA_CIM_DEFECTO.h))
                nom = nombre_seccion_viga_cim(b, h)
                if not any(s.nombre == nom for s in sv):
                    sv.append(SeccionVigaCimDTO(nom, b, h))
                v["seccion"] = nom
            vigas.append(VigaCimentacionDTO(**{k: x for k, x in v.items() if k in VigaCimentacionDTO.__dataclass_fields__}))
        return cls(zapatas=zapatas, vigas=vigas, secciones_zapata=sz or [SECCION_ZAPATA_DEFECTO],
                   secciones_viga=sv or [SECCION_VIGA_CIM_DEFECTO])


# ---------------------------------------------------------------------------------------------------------------------
# Losas (aligeradas y macizas) de un entrepiso, analizadas por elementos finitos. Unidades: m, tonf/m², tonf/m.

@dataclass
class SeccionLosaDTO:
    nombre: str
    tipo: str                # "aligerada" | "maciza"
    h: float                 # m, peralte total
    hf: float = 0.05         # m, losa superior (aligerada)
    bw: float = 0.10         # m, ancho del nervio
    s: float = 0.40          # m, entre ejes de nervios


@dataclass
class PanoLosaDTO:
    """Paño de losa del nivel: su sección, la dirección de las viguetas y sus cargas repartidas."""
    id: str
    poligono: List[List[float]]
    seccion: str
    direccion: str = "X"                 # "X" | "Y": hacia dónde corren las viguetas (la maciza trabaja en las dos)
    cm: float = 0.40                     # tonf/m², carga muerta total: con el peso propio, como el caso muerto del modelo
    cv: float = 0.20                     # tonf/m², carga viva
    liberados: List[int] = field(default_factory=list)   # bordes simplemente apoyados (borde k: vértice k → k + 1)
    continuos: List[int] = field(default_factory=list)   # bordes que se dejan continuos aunque la regla los libere
    etabs: str = ""                      # sección de la losa en el modelo (informativo)
    Ec: float = 0.0                      # kgf/cm², del material de la losa en ETABS (0: 15000·√f'c de la configuración)
    nu: float = 0.0                      # módulo de Poisson del material de ETABS (0: 0.2)


@dataclass
class CargaLinealDTO:
    """Carga a lo largo de un segmento (tabique): tonf/m."""
    id: str
    x1: float
    y1: float
    x2: float
    y2: float
    w: float
    caso: str = "CM"


@dataclass
class VigaChataLosaDTO:
    """Viga chata o de borde dibujada en la app (de cara a cara de sus apoyos): barra b × h del concreto de la losa."""
    id: str
    x1: float
    y1: float
    x2: float
    y2: float
    b: float                 # m
    h: float                 # m


@dataclass
class FranjaDTO:
    """Franja de diseño dibujada por el usuario: eje de (x1, y1) a (x2, y2), paralelo a X o a Y, y su ancho."""
    id: str
    x1: float
    y1: float
    x2: float
    y2: float
    ancho: float = 0.40


SECCIONES_LOSA_DEFECTO = [SeccionLosaDTO("A-17", "aligerada", 0.17), SeccionLosaDTO("A-20", "aligerada", 0.20),
                          SeccionLosaDTO("A-25", "aligerada", 0.25), SeccionLosaDTO("A-30", "aligerada", 0.30),
                          SeccionLosaDTO("M-15", "maciza", 0.15), SeccionLosaDTO("M-20", "maciza", 0.20)]


@dataclass
class ConfiguracionLosas:
    fc: float = 210.0                    # kgf/cm²
    fy: float = 4200.0
    recubrimiento: float = 3.0           # cm, al centro del acero: d = h − 3
    tam_malla: float = 0.40              # m, como «Approximate Maximum Mesh Size» de ETABS
    # Agrietamiento (modificadores de rigidez, como en ETABS)
    mod_losa: float = 0.20               # flexión de la losa: m11 de la aligerada en sus nervios; m11 = m22 = m12 de la maciza
    mod_transversal: float = 0.01        # aligerada: m22 y m12 (casi nulos: trabaja en una dirección)
    mod_viga: float = 0.50               # inercia de las vigas
    mod_torsion_viga: float = 0.001
    mod_columna: float = 1.0
    mod_muro: float = 1.0                # flexión del muro fuera de su plano
    peso_vigas: bool = True              # peso propio de las vigas en CM
    # Combinación de diseño (E.060 9.2.1)
    f_cm: float = 1.4
    f_cv: float = 1.7
    alternancia: bool = False            # carga viva alternada entre paños (E.060 8.9.2): envolvente de sus casos
    # Armado
    diametros: List[str] = field(default_factory=lambda: ['3/8"', '1/2"'])
    diametros_maciza: List[str] = field(default_factory=lambda: ['8mm', '3/8"', '1/2"'])
    # Losa maciza: malla corrida a ``s_malla`` con 0.0012 abajo y 0.0006 arriba (0.0018 entre las dos, E.060 9.7.2)
    s_malla: float = 0.20                # m; casa con las viguetas @ .40 del aligerado vecino
    cuantia_inferior: float = 0.0012
    cuantia_superior: float = 0.0006
    malla_superior: str = "2s"           # "2s" (mismo Ø al doble) | "menor" (Ø anterior a S) | "igual" a la inferior
    luz_malla_igual: float = 4.5         # m: desde esta luz la malla superior es igual a la inferior
    considerar_4_3: bool = True          # E.060 10.5.3
    momento_minimo_borde: bool = True    # M⁻ ≥ wu·ln²/24 en los apoyos extremos (E.060 8.3.3)
    extremos_apoyados: bool = True       # aligerada: extremo de viguetas sin losa que continúe, simplemente apoyado (edge release)
    criterio_corte: str = "exacto"       # "exacto" (del diagrama) | "coeficientes" (ln/3, ln/5, ln/7; losas/armado.py)
    cortes_diagrama: bool = False        # coeficientes: alargar el corte donde el diagrama (o su envolvente) pide más
    paso_corte: float = 0.05             # m (con coeficientes, siempre 0.10): los largos de corte de las barras, múltiplos de 5 cm (o de 10 cm)
    temperatura: str = 'Ø1/4"@.25'       # acero de temperatura de la aligerada (o 'Ø6mm@.25')
    ancho_franja_maciza: float = 1.0     # m
    # Deflexiones (E.060 9.6.2)
    cv_sostenida: float = 0.30           # fracción de la carga viva que actúa de forma permanente
    xi: float = 2.0                      # 5 años o más
    techo: bool = False                  # techo plano: inmediata por carga viva ≤ l/180 (piso: l/360)
    elementos: str = "no_danables"       # elementos no estructurales ligados: "ninguno" | "danables" (l/480) | "no_danables" (l/240)
    # Sistema estructural del proyecto en cada dirección (el de Parámetros de diseño; no es un parámetro de losas):
    # de él salen los estribos de las vigas chatas
    sistema_x: str = "porticos"
    sistema_y: str = "porticos"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "ConfiguracionLosas":
        validos = set(cls.__dataclass_fields__)
        return cls(**{k: v for k, v in (data or {}).items() if k in validos})


@dataclass
class ModeloLosasDTO:
    """Losas de un nivel tal como están en la app."""
    nivel: str
    panos: List[PanoLosaDTO] = field(default_factory=list)
    secciones: List[SeccionLosaDTO] = field(default_factory=lambda: list(SECCIONES_LOSA_DEFECTO))
    cargas_lineales: List[CargaLinealDTO] = field(default_factory=list)       # tabiques (sin cargas puntuales)
    vigas_chatas: List[VigaChataLosaDTO] = field(default_factory=list)       # chatas y vigas de borde dibujadas en la app
    franjas: List[FranjaDTO] = field(default_factory=list)
    franjas_automaticas: bool = True
    # Armado fijado a mano por franja: {"sup": {apoyo: texto}, "supc": texto, "inf": texto, "bast": {tramo: texto}}
    armado: Dict[str, Dict[str, Any]] = field(default_factory=dict)

    def seccion(self, nombre: str) -> SeccionLosaDTO:
        return next((s for s in self.secciones if s.nombre == nombre), self.secciones[0])

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "ModeloLosasDTO":
        data = data or {}

        def lista(tipo: Any, clave: str) -> List[Any]:
            campos = set(tipo.__dataclass_fields__)
            return [tipo(**{k: v for k, v in q.items() if k in campos}) for q in data.get(clave) or []]
        return cls(nivel=str(data.get("nivel") or ""), panos=lista(PanoLosaDTO, "panos"),
                   secciones=lista(SeccionLosaDTO, "secciones") or list(SECCIONES_LOSA_DEFECTO),
                   cargas_lineales=lista(CargaLinealDTO, "cargas_lineales"), vigas_chatas=lista(VigaChataLosaDTO, "vigas_chatas"),
                   franjas=lista(FranjaDTO, "franjas"), franjas_automaticas=bool(data.get("franjas_automaticas", True)),
                   armado=dict(data.get("armado") or {}))
