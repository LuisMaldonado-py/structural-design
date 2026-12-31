# -*- coding: utf-8 -*-
"""
Conversión del modelo extraído de ETABS (``ModeloEtabs``) al ``EdificioDTO`` que consumen el motor
de diseño y el frontend (planta 2D, vista 3D y detallado).

No depende de ETABS: funciona igual con el modelo recién extraído por OAPI o con un JSON guardado.

Ensamblado de pórticos (vigas continuas) por nivel:
    1. Las vigas horizontales del nivel se agrupan por línea directriz (dirección y desplazamiento) y se
       encadenan las que son contiguas. Las uniones viga-viga intermedias NO son apoyos.
    2. Apoyos = columnas cuya huella en planta corta el eje de la viga y muros (paralelos o transversales)
       que lo cortan. Los apoyos que se tocan se fusionan (p. ej. placa en L o columna + muro).
    3. Tramos entre caras de apoyos consecutivos; la envolvente M3/V2/T de cada tramo se obtiene
       interpolando las estaciones de las barras que lo componen, con la convención de ``motor``
       (x local desde la cara izquierda, M+ = tracción inferior, V = -dM/dx como en ETABS).
    4. Lo que no forma un pórtico diseñable (menos de dos apoyos, voladizos, tramos apoyados en vigas)
       se entrega como ``VigaSecundariaDTO`` para dibujarlo.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np

from ...columnas.geometria import area_centroide
from ...columnas.reconocer import reconocer_forma
from ...core.materiales import FC_POR_DEFECTO, FY_REFUERZO, normalizar_fc
from ..schemas import (
    ColumnaDTO, ConfiguracionArmado, EdificioDTO, EjeGrillaDTO, LosaDTO, NivelDTO, NudoApoyoDTO,
    PlacaDTO, TramoContinuoDTO, VigaAnaliticaDTO, VigaContinuaInputDTO, VigaEdificioDTO, VigaSecundariaDTO,
)
from .casos_memoria import caso_gravedad
from .geometria_area import TOL_TOPE, simplificar_perfil
from .modelo import AreaModelo, BarraModelo, FuerzasBarra, ModeloEtabs, SeccionFrameModelo

TOL_ANGULO = math.radians(1.0)    # vigas colineales
TOL_EJE = 0.10                    # m, desplazamiento máximo entre ejes de vigas de una misma línea
TOL_CONTIGUO = 0.05               # m, separación máxima entre barras encadenadas
TOL_APOYO = 0.03                  # m, holgura para detectar y fusionar apoyos
LN_MINIMA = 0.30                  # m, tramos más cortos se absorben en el apoyo
LADO_SIN_MEDIDAS = 0.40           # m, lado de una columna cuya sección no trae medidas (siempre con aviso)
TIPO_SECTION_DESIGNER = 13        # eFramePropType.SD
ESPESOR_REAL_MEMBRANA = 0.10      # m: una membrana más delgada solo reparte carga (un aligerado); desde aquí es una maciza
N_ESTACIONES = 21
CAMPOS_FUERZA = ("estaciones", "P_max", "P_min", "V2_max", "V2_min", "V3_max", "V3_min",
                 "T_max", "T_min", "M2_max", "M2_min", "M3_max", "M3_min")

Vec2 = Tuple[float, float]


@dataclass
class _Segmento:
    barra: BarraModelo
    sa: float                 # abscisa del extremo inicial sobre la línea (sa < sb)
    sb: float
    invertida: bool           # el nudo I de la barra está en sb (la barra va en -u)


@dataclass
class _Linea:
    nivel: str
    u: Vec2                   # dirección unitaria normalizada (u.x > 0, o u.x = 0 y u.y > 0)
    c: float                  # desplazamiento: n·p con n = (-u.y, u.x)
    segmentos: List[_Segmento] = field(default_factory=list)

    @property
    def n(self) -> Vec2:
        return (-self.u[1], self.u[0])

    def s(self, x: float, y: float) -> float:
        return self.u[0] * x + self.u[1] * y

    def dist(self, x: float, y: float) -> float:
        return self.n[0] * x + self.n[1] * y - self.c

    def punto(self, s: float) -> Vec2:
        return (self.u[0] * s + self.n[0] * self.c, self.u[1] * s + self.n[1] * self.c)


@dataclass
class _Apoyo:
    s_ini: float
    s_fin: float
    tipo: str                 # columna | placa | viga (viga de otra dirección) | libre (extremo de un voladizo)
    ancho_b: float            # cm, dimensión perpendicular al eje de la viga
    labels: List[str] = field(default_factory=list)
    h: float = 0.0            # m, peralte de la viga de apoyo

    @property
    def dim(self) -> float:
        return self.s_fin - self.s_ini

    @property
    def label(self) -> str:
        unicos = list(dict.fromkeys(self.labels))
        return "+".join(unicos[:2]) + ("…" if len(unicos) > 2 else "")


def contorno_dto(pts: Sequence[Vec2]) -> List[List[float]]:
    """``ColumnaDTO.contorno``: cm con 2 decimales, sin vértices alineados y desde el de menor y (luego menor x), para que dos
    secciones iguales den la misma clave."""
    p = [(round(100 * u, 2) + 0.0, round(100 * v, 2) + 0.0) for u, v in pts]
    p = [q for i, q in enumerate(p) if abs((q[0] - p[i - 1][0]) * (p[(i + 1) % len(p)][1] - q[1])
                                           - (q[1] - p[i - 1][1]) * (p[(i + 1) % len(p)][0] - q[0])) > 0.02]
    k = min(range(len(p)), key=lambda i: (p[i][1], p[i][0]))
    return [[x, y] for x, y in p[k:] + p[:k]]


def _fuerzas_dict(fb: Optional[FuerzasBarra]) -> Optional[Dict[str, List[float]]]:
    if fb is None or not fb.estaciones:
        return None
    return {k: list(getattr(fb, k)) for k in CAMPOS_FUERZA}


# Paños de un muro dividido en ETABS: se unen si están alineados y se tocan (tolerancias en m y grados)
_TOL_UNION_M = 0.01
_TOL_UNION_GRADOS = 0.5


def _unir_panos_muro(muros: Sequence[AreaModelo], material_de: Optional[Dict[str, str]] = None) -> List[List[AreaModelo]]:
    """Agrupa los paños en que se dividió cada muro en un tramo continuo por muro (shells discretizados).

    Se unen paños del mismo nivel, pier, material y espesor, sobre la misma línea en planta y que se tocan o se
    superponen (los apilados en altura dentro del piso caen en el mismo tramo), aunque tengan otro nombre de sección.
    Paños de piers distintos o en otra dirección quedan separados. El primer paño de cada tramo (en el orden de
    ETABS) le da id y etiqueta.
    """
    material_de = material_de or {}
    grupos: Dict[Tuple, List[int]] = {}
    for i, a in enumerate(muros):
        grupos.setdefault((a.nivel, a.pier, material_de.get(a.seccion, ""), round(a.espesor, 3)), []).append(i)
    padre = list(range(len(muros)))

    def raiz(i: int) -> int:
        while padre[i] != i:
            padre[i] = padre[padre[i]]
            i = padre[i]
        return i

    cos_tol = math.cos(math.radians(_TOL_UNION_GRADOS))
    tol = _TOL_UNION_M

    def alineados(a: AreaModelo, b: AreaModelo) -> bool:
        """Misma dirección, b sobre la recta de a y sus tramos se tocan o se superponen.

        Las direcciones se normalizan con el largo real de las coordenadas: ``longitud`` viene redondeada y, en paños
        cortos, deja vectores no unitarios que fallaban la prueba de paralelismo."""
        La, Lb = math.hypot(a.x2 - a.x1, a.y2 - a.y1), math.hypot(b.x2 - b.x1, b.y2 - b.y1)
        if La < 1e-9 or Lb < 1e-9:
            return False
        ax, ay = (a.x2 - a.x1) / La, (a.y2 - a.y1) / La
        bx, by = (b.x2 - b.x1) / Lb, (b.y2 - b.y1) / Lb
        if abs(ax * bx + ay * by) < cos_tol:
            return False
        d1x, d1y, d2x, d2y = b.x1 - a.x1, b.y1 - a.y1, b.x2 - a.x1, b.y2 - a.y1
        if max(abs(-ay * d1x + ax * d1y), abs(-ay * d2x + ax * d2y)) > tol:
            return False
        t1, t2 = ax * d1x + ay * d1y, ax * d2x + ay * d2y
        return min(t1, t2) <= La + tol and 0.0 <= max(t1, t2) + tol

    for idx in grupos.values():
        # Barrido por x: solo se comparan paños cuyas cajas en planta se tocan
        caja = {i: (min(muros[i].x1, muros[i].x2), max(muros[i].x1, muros[i].x2),
                    min(muros[i].y1, muros[i].y2), max(muros[i].y1, muros[i].y2)) for i in idx}
        orden = sorted(idx, key=lambda i: caja[i][0])
        for k, i in enumerate(orden):
            x0, x1, y0, y1 = caja[i]
            for j in orden[k + 1:]:
                if caja[j][0] > x1 + tol:
                    break
                if caja[j][2] > y1 + tol or caja[j][3] < y0 - tol or raiz(i) == raiz(j):
                    continue
                if alineados(muros[i], muros[j]):
                    padre[raiz(j)] = raiz(i)
    tramos: Dict[int, List[AreaModelo]] = {}
    for i, a in enumerate(muros):
        tramos.setdefault(raiz(i), []).append(a)
    return list(tramos.values())     # en el orden de ETABS: cada tramo empieza con su primer paño


def _distancia_segmentos(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]) -> float:
    """Distancia mínima en planta entre dos segmentos (x1, y1, x2, y2)."""
    def punto_seg(px: float, py: float, s: Tuple[float, float, float, float]) -> float:
        x1, y1, x2, y2 = s
        dx, dy = x2 - x1, y2 - y1
        L2 = dx * dx + dy * dy
        u = 0.0 if L2 < 1e-12 else max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / L2))
        return math.hypot(px - (x1 + u * dx), py - (y1 + u * dy))
    return min(punto_seg(a[0], a[1], b), punto_seg(a[2], a[3], b), punto_seg(b[0], b[1], a), punto_seg(b[2], b[3], a))


def _etiquetas_muros_conectados(tramos: Sequence[Sequence[AreaModelo]], ejes: Sequence[Tuple[float, float, float, float]],
                                incluir: Sequence[bool]) -> Dict[int, str]:
    """Muros de concreto sin pier: los tramos del mismo nivel que se tocan (alineados, en L, T o cruz) son un solo muro y
    llevan la etiqueta del primero (orden de ETABS). Devuelve {índice del tramo: etiqueta}."""
    padre = list(range(len(tramos)))

    def raiz(i: int) -> int:
        while padre[i] != i:
            padre[i] = padre[padre[i]]
            i = padre[i]
        return i
    idx = [i for i in range(len(tramos)) if incluir[i]]
    for k, i in enumerate(idx):
        for j in idx[k + 1:]:
            if tramos[i][0].nivel != tramos[j][0].nivel or raiz(i) == raiz(j):
                continue
            tol = max(tramos[i][0].espesor, tramos[j][0].espesor) / 2 + _TOL_UNION_M
            if _distancia_segmentos(ejes[i], ejes[j]) <= tol:
                padre[raiz(j)] = raiz(i)
    primero: Dict[int, int] = {}
    for i in idx:
        primero.setdefault(raiz(i), i)
    return {i: tramos[primero[raiz(i)]][0].label for i in idx}


def _extremos_tramo(tramo: Sequence[AreaModelo]) -> Tuple[float, float, float, float]:
    """Extremos en planta del muro entero: los más alejados sobre la línea del paño más largo."""
    if len(tramo) == 1:
        a = tramo[0]
        return a.x1, a.y1, a.x2, a.y2   # type: ignore[return-value]
    ref = max(tramo, key=lambda a: a.longitud)
    p0 = np.array([ref.x1, ref.y1], dtype=float)
    u = np.array([ref.x2, ref.y2], dtype=float) - p0
    u = u / float(np.hypot(u[0], u[1]))
    ts = [float(u @ (np.array(p, dtype=float) - p0)) for a in tramo for p in ((a.x1, a.y1), (a.x2, a.y2))]
    q1, q2 = p0 + min(ts) * u, p0 + max(ts) * u
    return round(float(q1[0]), 4), round(float(q1[1]), 4), round(float(q2[0]), 4), round(float(q2[1]), 4)


def _tope_tramo(tramo: Sequence[AreaModelo], eje: Tuple[float, float, float, float], z_nivel: float) -> List[List[float]]:
    """Borde superior real de un muro (el más alto de sus paños en cada punto) a lo largo de su eje: [[d, z], ...] con la
    cota absoluta; vacío si llega a su nivel. Dos puntos con la misma ``d`` son un escalón entre paños."""
    L = math.hypot(eje[2] - eje[0], eje[3] - eje[1])
    if L < 1e-6 or any(not a.tope and not a.poligono for a in tramo):
        return []
    ux, uy = (eje[2] - eje[0]) / L, (eje[3] - eje[1]) / L
    panos: List[Tuple[List[float], List[float]]] = []
    for a in tramo:
        borde = a.tope or [[0.0, max(p[2] for p in a.poligono)], [a.longitud, max(p[2] for p in a.poligono)]]
        La = math.hypot(a.x2 - a.x1, a.y2 - a.y1) or 1.0
        s0 = (a.x1 - eje[0]) * ux + (a.y1 - eje[1]) * uy
        k = ((a.x2 - a.x1) * ux + (a.y2 - a.y1) * uy) / La
        pts = sorted((min(L, max(0.0, s0 + k * d)), z) for d, z in borde)
        panos.append(([p[0] for p in pts], [p[1] for p in pts]))
    ds: List[float] = []
    for d in sorted(d for xs, _ in panos for d in xs):
        if not ds or d - ds[-1] > 1e-3:
            ds.append(d)
    perfil: List[List[float]] = []
    for a, b in zip(ds, ds[1:]):
        zs = [(float(np.interp(a, xs, z)), float(np.interp(b, xs, z))) for xs, z in panos
              if xs[0] <= a + 2e-3 and xs[-1] >= b - 2e-3]
        if zs:
            for d, z in ((a, max(q[0] for q in zs)), (b, max(q[1] for q in zs))):
                if not perfil or abs(perfil[-1][0] - d) > 1e-6 or abs(perfil[-1][1] - z) > TOL_TOPE:
                    perfil.append([d, z])
    if not perfil or all(abs(z - z_nivel) <= TOL_TOPE for _, z in perfil):
        return []
    return [[round(d, 4), round(z, 4)] for d, z in simplificar_perfil(perfil)]


class ConversorEdificio:
    """Traduce un ``ModeloEtabs`` a ``EdificioDTO`` (geometría por nivel, pórticos diseñables y fuerzas)."""

    def __init__(self, modelo: ModeloEtabs, config: Optional[ConfiguracionArmado] = None, reacciones_muros: bool = False) -> None:
        self.m = modelo
        # Modelo para la cimentación (muros discretizados): las reacciones de los nudos de la base de cada muro siempre,
        # aunque tenga pier (cada una se aplica en su nudo)
        self.reacciones_muros = reacciones_muros
        self.config = config if config is not None else ConfiguracionArmado()
        self.secciones: Dict[str, SeccionFrameModelo] = {s.nombre: s for s in modelo.secciones_frame}
        self.fuerzas: Dict[str, FuerzasBarra] = modelo.fuerzas.barras if modelo.fuerzas else {}
        self.advertencias: List[str] = []
        self.sin_geometria: List[str] = []           # secciones de viga cuya forma no se leyó de ETABS
        self.avisos_materiales: Dict[str, str] = {}   # uno por material (o sección sin material)
        self.columnas_sin_medidas: Dict[str, List[str]] = {}   # sección → columnas que quedaron en .40x.40

    @classmethod
    def convertir(cls, modelo: ModeloEtabs, config: Optional[ConfiguracionArmado] = None, reacciones_muros: bool = False) -> EdificioDTO:
        return cls(modelo, config, reacciones_muros).ejecutar()

    # ------------------------------------------------------------------
    def ejecutar(self) -> EdificioDTO:
        niveles = [NivelDTO(nombre=n.nombre, z=n.z, altura=n.altura, es_maestro=n.es_maestro, similar_a=n.similar_a)
                   for n in sorted(self.m.niveles_pisos(), key=lambda n: n.z)]
        ejes = [EjeGrillaDTO(nombre=g.nombre, orientacion=g.orientacion, coordenada=float(g.coordenada))
                for g in self.m.grillas if g.visible and g.coordenada is not None and g.orientacion in ("X", "Y")]
        columnas = self._columnas()
        placas = self._placas()
        cota = {n.nombre: n.z for n in niveles}
        losas = [LosaDTO(nivel=a.nivel, poligono=[[round(p[0], 4), round(p[1], 4)] for p in a.poligono],
                         espesor=round(a.espesor, 3), id=a.id,
                         # Descansos y tramos de escalera: cada vértice a su cota real, no a la del nivel
                         z=[round(p[2], 4) for p in a.poligono] if any(abs(p[2] - cota.get(a.nivel, p[2])) > 0.02 for p in a.poligono) else [],
                         **self._datos_losa(a))
                 for a in self.m.areas if a.tipo in ("losa", "rampa") and not a.es_abertura]

        vigas: List[VigaEdificioDTO] = []
        secundarias: List[VigaSecundariaDTO] = []
        nombres = {n.nombre for n in niveles}
        for nivel in niveles:
            lineas_nivel = self._lineas(nivel.nombre)
            for linea in lineas_nivel:
                apoyos_linea = self._apoyos(linea, min(q.sa for q in linea.segmentos), max(q.sb for q in linea.segmentos))
                for cadena in self._cadenas(linea, apoyos_linea):
                    v, sec = self._portico(linea, cadena, apoyos_linea, ejes, lineas_nivel)
                    if v is not None:
                        vigas.append(v)
                    secundarias.extend(sec)
        self._ids_unicos(vigas)
        if not self.fuerzas:
            self.advertencias.append("El modelo no tiene fuerzas internas (¿no está analizado?): las envolventes son nulas.")

        meta = self.m.meta
        info = {
            "archivo": meta.archivo, "programa": meta.version_programa or meta.programa,
            "fecha_extraccion": meta.fecha_extraccion, "analizado": meta.analizado,
            "combo_envolvente": (self.m.fuerzas.combos[0] if self.m.fuerzas and self.m.fuerzas.combos else None),
            "combo_servicio": (self.m.fuerzas.servicio[0] if self.m.fuerzas and self.m.fuerzas.servicio else None),
            "resumen": {**{k: v for k, v in self.m.resumen().items() if k != "porticos"},
                        "porticos_disenables": len(vigas), "vigas_secundarias": len(secundarias)},
            "niveles_sin_vigas": sorted(nombres - {v.nivel for v in vigas}),
            "modelos_auxiliares": dict(meta.modelos_auxiliares) if meta.modelos_auxiliares else None,
            "sismo_con_signo": dict(self.m.fuerzas.sismo_con_signo) if self.m.fuerzas else {},
            "cortantes_piso": dict(getattr(self.m.fuerzas, "cortantes_piso", {}) or {}) if self.m.fuerzas else {},
            "desplazamiento_tope_piers": dict(getattr(self.m.fuerzas, "desplazamiento_tope_piers", {}) or {}) if self.m.fuerzas else {},
            "factores_sismo": dict(getattr(self.m.fuerzas, "factores_sismo", {}) or {}) if self.m.fuerzas else {},
            "avisos_materiales": list(self.avisos_materiales.values()),
            "columnas_sin_medidas": self._avisos_columnas(),
            "vigas_sin_medidas": [self._aviso_sin_geometria()] if self.sin_geometria else [],
            # Primero, las columnas y vigas cuya sección no se leyó (la app solo diseña vigas rectangulares)
            "advertencias": self._avisos_columnas() + ([self._aviso_sin_geometria()] if self.sin_geometria else []) + (list(self.avisos_materiales.values()) + list(meta.advertencias) + self.advertencias)[:60],
        }
        nombre = meta.nombre or (meta.archivo.replace("\\", "/").split("/")[-1].rsplit(".", 1)[0] if meta.archivo else "Modelo ETABS")
        return EdificioDTO(nombre=nombre, fuente="etabs", niveles=niveles, ejes=ejes, columnas=columnas,
                           placas=placas, losas=losas, vigas=vigas, vigas_secundarias=secundarias, info=info,
                           vigas_analiticas=self._vigas_analiticas(nombres))

    def _vigas_analiticas(self, niveles: Set[str]) -> List[VigaAnaliticaDTO]:
        """Las vigas horizontales del modelo, barra por barra (modelo analítico): nudos, rótulas, zona rígida y cargas de
        gravedad con su posición."""
        casos = self._casos_gravedad()
        cota = {n.nombre: n.z for n in self.m.niveles_pisos()}
        out: List[VigaAnaliticaDTO] = []
        for b in self.m.barras:
            # Solo las del plano de la losa: ni inclinadas ni a otra cota (viga de descanso)
            if (b.tipo != "viga" or b.nivel not in niveles or abs(b.pi[2] - b.pj[2]) > 0.02 or b.longitud < 0.05
                    or abs(b.pi[2] - cota.get(b.nivel, b.pi[2])) > 0.05):
                continue
            t3, t2 = self._medidas(b.seccion)
            sec = self.secciones.get(b.seccion)
            L = math.hypot(b.pj[0] - b.pi[0], b.pj[1] - b.pi[1])
            dx, dy, _ = self._desp_fisico(b, t3, t2, self._ejes_viga(b))
            # Sin posiciones (modelo extraído antes): la uniforme equivalente, que ya incluye las puntuales
            tramos = b.cargas_tramos if b.cargas_tramos or b.cargas_puntuales else [[pat, 0.0, L, w, w] for pat, w in b.cargas.items()]
            out.append(VigaAnaliticaDTO(
                id=b.id, label=b.label, nivel=b.nivel, x1=round(b.pi[0], 4), y1=round(b.pi[1], 4), x2=round(b.pj[0], 4),
                y2=round(b.pj[1], 4), b=round(t2 * 100, 1), h=round(t3 * 100, 1), seccion=b.seccion,
                articulada_i=bool(b.liberaciones_i[5]), articulada_j=bool(b.liberaciones_j[5]),
                brazo_i=b.zona_rigida.L1, brazo_j=b.zona_rigida.L2, factor_rigido=b.zona_rigida.factor_rigido,
                excentricidad=round((-(b.pj[1] - b.pi[1]) * dx + (b.pj[0] - b.pi[0]) * dy) / L, 4) if L > 0 else 0.0,
                cargas=[[casos[q[0]][0], *q[1:]] for q in tramos if q[0] in casos],
                puntuales=[[casos[q[0]][0], *q[1:]] for q in b.cargas_puntuales if q[0] in casos],
                fc=self._materiales(sec, b.seccion)[0] if sec is not None else 0.0, Ec=self._ec(sec), nu=self._nu(sec),
                perfil=self._perfil_barra(b)))
        return out

    # ------------------------------------------------------------------
    # Losas: sección, dirección y cargas para su diseño
    # ------------------------------------------------------------------
    def _casos_gravedad(self) -> Dict[str, Tuple[str, float]]:
        """Patrón → («CM» | «CV», multiplicador de peso propio); solo los de gravedad."""
        cache = self.__dict__.get("_cache_gravedad")
        if cache is None:
            cache = self.__dict__["_cache_gravedad"] = {
                p.nombre: (c, p.peso_propio) for p in self.m.cargas.patrones
                for c in [caso_gravedad(p.nombre, p.tipo_etabs)] if c}
        return cache

    def _cargas_cm_cv(self, cargas: Dict[str, float]) -> Dict[str, float]:
        out: Dict[str, float] = {}
        casos = self._casos_gravedad()
        for patron, q in cargas.items():
            if patron in casos:
                out[casos[patron][0]] = round(out.get(casos[patron][0], 0.0) + q, 5)
        return out

    def _datos_losa(self, a: AreaModelo) -> Dict[str, object]:
        """Sección, dirección y cargas de una losa. Una membrana o una sección sin espesor real queda sin tipo:
        la app le asigna la sección (aligerada o maciza) con la que se diseña."""
        sec = self.m.seccion_area(a.seccion)
        mat = self.m.material(sec.material) if sec is not None and sec.material else None
        fc = normalizar_fc(mat.fc if mat is not None else None)[0]
        d: Dict[str, object] = {"seccion": a.seccion, "angulo": round(a.angulo_local, 2), "fc": fc, "Ec": self._ec(sec), "nu": self._nu(sec),
                                "liberados": sorted(set(a.bordes_liberados)),
                                "una_direccion": bool(sec is not None and sec.una_direccion)}
        t_eq = 0.0                                   # espesor equivalente de concreto para el peso propio de ETABS
        nv = sec.nervios if sec is not None else {}
        if sec is not None and sec.tipo_losa == 3 and nv.get("h", 0) > 0 and nv.get("s", 0) > 0:
            bw = (nv["bw_sup"] + nv["bw_inf"]) / 2
            d.update(tipo="aligerada", h=round(nv["h"], 4), hf=round(nv["hf"], 4), bw=round(bw, 4), s=round(nv["s"], 4),
                     angulo=round(a.angulo_local + (90.0 if int(nv.get("direccion", 1)) == 2 else 0.0), 2))
            t_eq = nv["hf"] + bw * (nv["h"] - nv["hf"]) / nv["s"]
        elif sec is not None and sec.tipo == "losa" and sec.espesor >= (ESPESOR_REAL_MEMBRANA if sec.tipo_shell == 3 else 0.05):
            d.update(tipo="maciza", h=round(sec.espesor, 4))      # también la membrana con su espesor real
            t_eq = sec.espesor
        elif sec is not None:
            d.update(membrana=sec.tipo == "losa" and sec.tipo_shell == 3)
            t_eq = sec.espesor
        cargas = self._cargas_cm_cv(a.cargas)
        # Peso propio que ETABS le da a la losa: γ·t·(modificador de peso) en cada patrón con multiplicador
        gamma = mat.peso_especifico if mat is not None else 0.0
        wmod = sec.modificadores[9] if sec is not None and len(sec.modificadores) > 9 else 1.0
        for caso, mult in self._casos_gravedad().values():
            if mult and gamma and t_eq:
                cargas[caso] = round(cargas.get(caso, 0.0) + mult * gamma * t_eq * wmod, 5)
        d.update(cm=cargas.get("CM", 0.0), cv=cargas.get("CV", 0.0))
        return d

    def _cargas_barras(self, qs: Sequence[_Segmento]) -> Dict[str, float]:
        """Carga CM y CV (tonf/m) de una cadena de barras: promedio de sus cargas uniformes equivalentes por su largo."""
        L = sum(max(q.sb - q.sa, 1e-6) for q in qs)
        out: Dict[str, float] = {}
        for q in qs:
            for caso, w in self._cargas_cm_cv(q.barra.cargas).items():
                out[caso] = out.get(caso, 0.0) + w * max(q.sb - q.sa, 1e-6) / L
        return {k: round(v, 5) for k, v in out.items()}

    # ------------------------------------------------------------------
    # Columnas y muros
    # ------------------------------------------------------------------
    def _dims_columna(self, b: BarraModelo) -> Tuple[float, float]:
        """(dimensión según el eje local 2, según el eje local 3) en m: t3 y t2 de la sección."""
        sec = self.secciones.get(b.seccion)
        if sec is None or sec.t3 <= 0:
            return LADO_SIN_MEDIDAS, LADO_SIN_MEDIDAS
        return sec.t3, sec.t2 if sec.t2 > 0 else sec.t3

    def _avisos_columnas(self) -> List[str]:
        """«Columnas C1, C2: la sección «P-01» es hueca y no se diseña; se usa .40x.40, que no es su medida real. …»"""
        out: List[str] = []
        for nombre, cols in self.columnas_sin_medidas.items():
            sec = self.secciones.get(nombre)
            tipo = sec.tipo_etabs if sec is not None else 0
            motivo = (sec.motivo_sin_medidas if sec is not None and sec.motivo_sin_medidas
                      else "es de Section Designer y no se pudieron leer sus medidas" if tipo == TIPO_SECTION_DESIGNER
                      else "no trae medidas en ETABS" if tipo in (0, 8, 9, 28, 35, 38, 46) else "no es de concreto o es hueca y no se diseña")
            varias = len(cols) > 1
            out.append(f"{'Columnas' if varias else 'Columna'} {', '.join(cols[:8])}{'…' if len(cols) > 8 else ''}: la sección "
                       f"«{nombre or '(sin nombre)'}» {motivo}; se usa .40x.40, que no es su medida real. "
                       f"{'Revíselas' if varias else 'Revísela'} antes de diseñar.")
        return out

    @staticmethod
    def _lados(sec: SeccionFrameModelo, b: BarraModelo) -> Tuple[int, int]:
        """Lado (±1) del ala según el eje local 2 y del alma de la L según el 3, con los espejos de la sección y el de la
        barra (punto de inserción)."""
        if sec.forma == "T":
            return (-1 if sec.espejo3 else 1), 0
        return (1 if sec.espejo3 else -1), (-1 if sec.espejo2 != b.espejo2 else 1)

    @staticmethod
    def _contorno(sec: Optional[SeccionFrameModelo], b: BarraModelo) -> List[Tuple[float, float]]:
        """Contorno (m) de una sección poligonal con el «Mirror about local 2» de su barra, que invierte el eje 3."""
        if sec is None or not sec.contorno:
            return []
        return [(u, -v) for u, v in reversed(sec.contorno)] if b.espejo2 else [(u, v) for u, v in sec.contorno]

    def _centroide(self, sec: Optional[SeccionFrameModelo], b: BarraModelo) -> Tuple[float, float]:
        """Centroide de una T, L o poligonal respecto al centro de su caja, según los ejes locales 2 y 3 (m); (0, 0) en las demás."""
        pts = self._contorno(sec, b)
        if pts:
            _, c2, c3 = area_centroide(np.array(pts))
            return float(c2), float(c3)
        if sec is None or sec.forma not in ("T", "L") or not (sec.tf > 0 and sec.tw > 0):
            return 0.0, 0.0
        s2, s3 = self._lados(sec, b)
        ala, alma = sec.t2 * sec.tf, (sec.t3 - sec.tf) * sec.tw
        return (s2 * (ala * (sec.t3 - sec.tf) - alma * sec.tf) / 2 / (ala + alma), s3 * alma * (sec.t2 - sec.tw) / 2 / (ala + alma))

    def _forma_columna(self, b: BarraModelo) -> Tuple[str, Dict[str, float]]:
        """Forma real de la sección ("R", "C", "T", "L" o, no típica, "P") y sus dimensiones en cm, en ejes de la sección
        (local 2 = X). Las que no se diseñan (huecas, de acero) van en .40x.40 con aviso (`_avisos_columnas`).
        """
        sec = self.secciones.get(b.seccion)
        if sec is None or sec.forma == "rectangular":
            return "R", {}
        pts = self._contorno(sec, b)
        if pts:
            return reconocer_forma([(100 * u, 100 * v) for u, v in pts])
        t3, t2, tf, tw = sec.t3 * 100, sec.t2 * 100, sec.tf * 100, sec.tw * 100
        if sec.forma == "circular":
            return "C", {"D": round(t3, 2)}
        if sec.forma in ("T", "L") and tf > 0 and tw > 0:
            t3, t2, tf, tw = (round(v, 2) for v in (t3, t2, tf, tw))
            s2, s3 = self._lados(sec, b)
            if sec.forma == "T":                           # giro horario desde el ala en +3
                return "T", {"bf": t2, "h": t3, "tf": tf, "bw": tw, "giro": 90 if s2 > 0 else 270}
            # Giro horario desde la esquina en (−2, −3); a 90° y 270° los lados bx y by se intercambian
            giro = {(-1, -1): 0, (-1, 1): 90, (1, 1): 180, (1, -1): 270}[(s2, s3)]
            if giro in (0, 180):
                return "L", {"bx": t3, "by": t2, "tx": tf, "ty": tw, "giro": giro}
            return "L", {"bx": t2, "by": t3, "tx": tw, "ty": tf, "giro": giro}
        return "R", {}

    def _h_viga_en(self, b: BarraModelo, d2: float, d3: float) -> float:
        """Peralte (m) de la viga más alta que llega al nudo superior de la columna."""
        top = b.pi if b.pi[2] > b.pj[2] else b.pj
        radio = max(d2, d3) / 2 + 0.10
        h = 0.0
        for v in self.m.barras:
            if v.tipo != "viga" or abs(v.pi[2] - top[2]) > 0.10:
                continue
            if any(math.hypot(p[0] - top[0], p[1] - top[1]) <= radio for p in (v.pi, v.pj)):
                sec = self.secciones.get(v.seccion)
                if sec is not None and sec.segmentos:      # cartela: el peralte del extremo que llega a la columna
                    en_i = math.hypot(v.pi[0] - top[0], v.pi[1] - top[1]) <= radio
                    h = max(h, sec.segmentos[0][0] if en_i else sec.segmentos[-1][2])
                else:
                    h = max(h, sec.t3 if sec and sec.t3 > 0 else 0.0)
        return round(h, 3)

    @staticmethod
    def _desp_fisico(b: BarraModelo, t3: float, t2: float,
                     ejes_23: Optional[Tuple[Sequence[float], Sequence[float]]] = None) -> Tuple[float, float, float]:
        """
        Centro real de la sección respecto al eje analítico (global, m), solo para planos: desplazamientos de los
        extremos (promedio de I y J) más el punto de inserción. Puntos 1-9: abajo/arriba según 2 (t3) e izquierda/derecha
        según 3 (t2), con la izquierda en -3 (medido en ETABS 20 con columnas y vigas, 2026-12-26); «Mirror about local 2»
        los invierte. 10 (centroide) y 11 (centro de corte) no corren la sección.
        """
        fila = col = 0
        if 1 <= b.cardinal <= 9:
            fila = (1, 0, -1)[(b.cardinal - 1) // 3]      # abajo: el centro queda t3/2 por encima del punto
            col = (1, 0, -1)[(b.cardinal - 1) % 3]        # izquierda (-3): el centro queda t2/2 hacia +3
            col = -col if b.espejo2 else col
        oi, oj = b.offset_i or [0.0, 0.0, 0.0], b.offset_j or [0.0, 0.0, 0.0]
        e2, e3 = ejes_23 if ejes_23 is not None else (b.e2, b.e3)
        d = [(oi[k] + oj[k]) / 2 + fila * t3 / 2 * e2[k] + col * t2 / 2 * e3[k] for k in range(3)]
        return d[0], d[1], d[2]

    @staticmethod
    def _ejes_viga(b: BarraModelo) -> Tuple[Tuple[float, float, float], Tuple[float, float, float]]:
        """
        Ejes locales 2 y 3 de una viga horizontal según ETABS: 1 de I a J, 2 = +Z girado ``angulo`` alrededor de 1 y
        3 = 1 × 2. Se calculan de los nudos (no de la matriz guardada, que en modelos extraídos antes venía traspuesta).
        """
        dx, dy = b.pj[0] - b.pi[0], b.pj[1] - b.pi[1]
        L = math.hypot(dx, dy) or 1.0
        e1 = (dx / L, dy / L, 0.0)
        e2 = (0.0, 0.0, 1.0)
        e3 = (e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0])
        a = math.radians(b.angulo)
        c, s = math.cos(a), math.sin(a)
        return (tuple(c * e2[k] + s * e3[k] for k in range(3)),  # type: ignore[return-value]
                tuple(-s * e2[k] + c * e3[k] for k in range(3)))

    def _aviso_sin_geometria(self) -> str:
        """«No se leyó de ETABS la sección «VT-1»: la app solo diseña vigas rectangulares. Revísela en el modelo.»"""
        varias = len(self.sin_geometria) > 1
        nombres = ", ".join(f"«{n}»" for n in self.sin_geometria)
        return (f"No se leyó de ETABS {'las secciones' if varias else 'la sección'} de viga {nombres}: la app solo diseña vigas "
                f"rectangulares, también acarteladas. Se usa .25x.50, que no es su medida real. "
                f"{'Revíselas' if varias else 'Revísela'} en el modelo.")

    def _medidas(self, nombre: str) -> Tuple[float, float]:
        """(t3, t2) en m de una sección de viga rectangular (en una cartela, los mayores). La app solo diseña vigas rectangulares: si ETABS no dio sus
        medidas (forma T, L u otra, o no se pudo leer), queda en la lista del aviso de la importación y se toma
        0.50 × 0.25 solo para no detenerla."""
        sec = self.secciones.get(nombre)
        del_sd = sec is not None and sec.forma == "circular" and sec.tipo_etabs == TIPO_SECTION_DESIGNER
        if sec and sec.forma not in ("T", "L", "poligonal") and not del_sd and sec.t3 > 0 and sec.t2 > 0:
            return sec.t3, sec.t2
        if sec and sec.segmentos:                     # cartela: su mayor peralte y su menor ancho
            return max(max(q[0], q[2]) for q in sec.segmentos), min(min(q[1], q[3]) for q in sec.segmentos)
        if (nombre or "(sin nombre)") not in self.sin_geometria:
            self.sin_geometria.append(nombre or "(sin nombre)")
        return 0.50, 0.25

    def _perfil_barra(self, b: BarraModelo, cara_i: float = 0.0, cara_j: float = 0.0) -> List[List[float]]:
        """[[s, h, b], ...] de una barra de sección variable: s (m) desde el nudo I, h y b en cm. Los segmentos se reparten en
        la luz entre brazos rígidos; dentro de ellos la sección es la de la cara (CSI Analysis Reference, «Effect upon
        Non-prismatic Elements»). ``cara_i`` y ``cara_j`` (m desde cada nudo): caras reales de los apoyos, para el modelo de
        detalle; la cartela se construye de cara a cara aunque ETABS no tenga brazo rígido. Vacío si la sección es constante."""
        sec = self.secciones.get(b.seccion)
        if sec is None or not sec.segmentos:
            return []
        a, z = max(b.zona_rigida.L1, cara_i), b.longitud - max(b.zona_rigida.L2, cara_j)
        if z - a < 0.05:
            a, z = 0.0, b.longitud
        fijos = sum(q[4] for q in sec.segmentos if int(q[5]) == 2)
        relativos = sum(q[4] for q in sec.segmentos if int(q[5]) != 2)
        resto = max(0.0, z - a - fijos)
        esc = 1.0 if relativos > 0 or fijos <= 0 else (z - a) / fijos
        s, out = a, [[0.0, sec.segmentos[0][0] * 100, sec.segmentos[0][1] * 100]]
        for t3i, t2i, t3j, t2j, largo, tipo in sec.segmentos:
            out.append([s, t3i * 100, t2i * 100])
            s += largo * esc if int(tipo) == 2 else resto * largo / relativos
            out.append([s, t3j * 100, t2j * 100])
        out.append([b.longitud, sec.segmentos[-1][2] * 100, sec.segmentos[-1][3] * 100])
        return [[round(v, 4) for v in p] for k, p in enumerate(out) if k == 0 or p != out[k - 1]]

    def _perfil_tramo(self, cadena: Sequence[_Segmento], s_izq: float, s_der: float,
                      bordes: Tuple[float, float]) -> List[List[float]]:
        """Perfil [[x, h, b], ...] de un tramo entre sus caras si alguna de sus barras es de sección variable; las barras
        rectas de la misma cadena entran con su sección constante. ``bordes``: caras exteriores de sus dos apoyos."""
        def perfil(q: _Segmento) -> List[List[float]]:
            # Solo si el extremo de la barra cae dentro del apoyo
            izq = s_izq - q.sa if bordes[0] - TOL_APOYO <= q.sa <= s_izq else 0.0
            der = q.sb - s_der if s_der <= q.sb <= bordes[1] + TOL_APOYO else 0.0
            return self._perfil_barra(q.barra, *((der, izq) if q.invertida else (izq, der)))

        partes: List[Tuple[float, float, List[List[float]]]] = []
        for q in cadena:
            a, z = max(q.sa, s_izq), min(q.sb, s_der)
            if z - a < 1e-3:
                continue
            p = perfil(q)
            if p and q.invertida:
                p = [[q.barra.longitud - s, h, b] for s, h, b in reversed(p)]
            if not p:
                t3, t2 = self._medidas(q.barra.seccion)
                p = [[0.0, t3 * 100, t2 * 100], [q.barra.longitud, t3 * 100, t2 * 100]]
            partes.append((a - s_izq, z - s_izq, [[s + q.sa - s_izq, h, b] for s, h, b in p]))
        if not any(perfil(q) for q in cadena if min(q.sb, s_der) - max(q.sa, s_izq) >= 1e-3):
            return []
        out: List[List[float]] = []
        for a, z, p in sorted(partes, key=lambda q: q[0]):
            xs, hs, bs = zip(*p)
            for x in sorted({a, z} | {v for v in xs if a < v < z}):
                punto = [round(x, 4), round(float(np.interp(x, xs, hs)), 2), round(float(np.interp(x, xs, bs)), 2)]
                if not out or out[-1] != punto:
                    out.append(punto)
        if out:
            out[0][0], out[-1][0] = 0.0, round(s_der - s_izq, 4)
        return out if max(p[1] for p in out) - min(p[1] for p in out) > 0.5 or max(p[2] for p in out) - min(p[2] for p in out) > 0.5 else []

    def _excentricidad(self, linea: _Linea, qs: Sequence[_Segmento]) -> Tuple[float, float]:
        """(desplazamiento perpendicular del eje real en planta, cara superior respecto al nivel) en m, promedio por largo."""
        e = dz = L = 0.0
        for q in qs:
            t3, t2 = self._medidas(q.barra.seccion)
            dx, dy, dzc = self._desp_fisico(q.barra, t3, t2, self._ejes_viga(q.barra))
            w = max(q.sb - q.sa, 1e-6)
            e += w * (linea.n[0] * dx + linea.n[1] * dy)
            dz += w * (dzc + t3 / 2)      # cara superior = centro + t3/2 (eje 2 vertical en vigas)
            L += w
        return (round(e / L, 4), round(dz / L, 4)) if L > 0 else (0.0, 0.0)

    def _columnas(self) -> List[ColumnaDTO]:
        cols: List[ColumnaDTO] = []
        cotas = {n.nombre: n.z for n in self.m.niveles}
        reac = (getattr(self.m.fuerzas, "columnas_reacciones", {}) or {}) if self.m.fuerzas else {}
        pie = (getattr(self.m.fuerzas, "columnas_casos_base", {}) or {}) if self.m.fuerzas else {}
        for b in self.m.barras:
            if b.tipo != "columna":
                continue
            d2, d3 = self._dims_columna(b)
            forma, dims = self._forma_columna(b)
            sec = self.secciones.get(b.seccion)
            if sec is None or sec.t3 <= 0:
                afectadas = self.columnas_sin_medidas.setdefault(b.seccion, [])
                if b.label not in afectadas:
                    afectadas.append(b.label)
            fc, fy = self._materiales(sec, b.seccion)
            # Ejes 2 y 3 en planta según el ángulo, como la huella de la columna (`_apoyos` y el frontend)
            ang = math.radians(b.angulo)
            ca, sa = math.cos(ang), math.sin(ang)
            dxf, dyf, _ = self._desp_fisico(b, d2, d3, ((ca, sa, 0.0), (-sa, ca, 0.0)))
            if b.cardinal >= 10:                           # el nudo está en el centroide, que en T y L no es el centro de la caja
                c2, c3 = self._centroide(sec, b)
                dxf, dyf = dxf - c2 * ca + c3 * sa, dyf - c2 * sa - c3 * ca
            z_sup = max(b.pi[2], b.pj[2])
            pts = self._contorno(sec, b)                   # con el área de su geometría: la de ETABS puede llevar el acero del SD
            area = abs(area_centroide(np.array(pts))[0]) if pts else sec.area if sec else 0.0
            cols.append(ColumnaDTO(id=b.id, label=b.label, x=round((b.pi[0] + b.pj[0]) / 2, 4),
                                   y=round((b.pi[1] + b.pj[1]) / 2, 4), bx=round(d2, 4), by=round(d3, 4),
                                   nivel=b.nivel, angulo=round(b.angulo, 2), seccion=b.seccion,
                                   fuerzas=_fuerzas_dict(self.fuerzas.get(b.id)), forma=forma, dims=dims,
                                   h_viga=self._h_viga_en(b, d2, d3), fc=fc, fy=fy, Ec=self._ec(sec), area=round(float(area), 6),
                                   contorno=contorno_dto(pts) if forma == "P" else [],
                                   fuerzas_casos=(self.m.fuerzas.columnas_casos.get(b.id, {}) if self.m.fuerzas else {}),
                                   dx_fisico=round(dxf, 4), dy_fisico=round(dyf, 4), brazo_inf=b.zona_rigida.L1,
                                   brazo_sup=b.zona_rigida.L2, factor_rigido=b.zona_rigida.factor_rigido, nu=self._nu(sec),
                                   reacciones_base=list(reac.get(b.id, {}).values()),
                                   casos_pie_base=dict(pie.get(b.id, {})),
                                   z_sup=round(z_sup, 4) if abs(cotas.get(b.nivel, z_sup) - z_sup) > 0.02 else None))
        return cols

    def _placas(self) -> List[PlacaDTO]:
        placas: List[PlacaDTO] = []
        tipo_material = {q.nombre: q.tipo for q in self.m.materiales}
        material_seccion = {q.nombre: tipo_material.get(q.material, "") for q in self.m.secciones_area}
        piers = self.m.fuerzas.piers if self.m.fuerzas else {}
        niveles = {n.nombre: n for n in self.m.niveles}
        muros = [a for a in self.m.areas if a.tipo == "muro" and not a.es_abertura and a.x1 is not None and a.longitud > 1e-3]
        tramos = _unir_panos_muro(muros, material_seccion)
        secciones_area = {q.nombre: q for q in self.m.secciones_area}
        ejes = [_extremos_tramo(tr) for tr in tramos]
        # Shells de concreto sin pier conectados entre sí: un solo muro (con pier, el pier ya los agrupa)
        conectados = _etiquetas_muros_conectados(
            tramos, ejes, [not tr[0].pier and material_seccion.get(tr[0].seccion) != "albanileria" for tr in tramos])
        topes = [_tope_tramo(tr, ejes[i], niveles[tr[0].nivel].z) if tr[0].nivel in niveles else [] for i, tr in enumerate(tramos)]
        # Altura de cada pier en su piso (la de su punto más alto): sus estaciones de fuerzas son relativas a ella
        altura_pier: Dict[Tuple[str, str], float] = {}
        for tr, tope in zip(tramos, topes):
            nv = niveles.get(tr[0].nivel or "")
            if nv is not None and tr[0].pier:
                h = max(z for _, z in tope) - (nv.z - nv.altura) if tope else nv.altura
                altura_pier[(nv.nombre, tr[0].pier)] = max(h, altura_pier.get((nv.nombre, tr[0].pier), 0.0))
        nivel_base = min((a.nivel for a in muros if a.nivel in niveles), key=lambda k: niveles[k].z, default=None)
        mr = (getattr(self.m.fuerzas, "muros_reacciones", {}) or {}) if self.m.fuerzas else {}
        for i_tr, tramo in enumerate(tramos):
            a = tramo[0]
            x1, y1, x2, y2 = ejes[i_tr]
            fp = piers.get(f"{a.nivel}|{a.pier}") if a.pier else None
            fuerzas = _fuerzas_dict(fp)
            if fuerzas is not None:   # estaciones relativas del pier → distancia desde la base del piso (m)
                fuerzas["estaciones"] = [round(s * altura_pier.get((a.nivel or "", a.pier or ""), 1.0), 4) for s in fuerzas["estaciones"]]
            casos_pier = (self.m.fuerzas.piers_casos.get(f"{a.nivel}|{a.pier}", {}) if self.m.fuerzas and a.pier else {})
            # Los muros de la base llevan las reacciones de sus nudos (cimentación, como las transmite ETABS): las de todos
            # los paños del tramo (un muro sin pier dividido en paños trae una etiqueta por paño)
            reac = [] if not self.m.fuerzas or a.nivel != nivel_base else \
                list({n: r for k in dict.fromkeys(q.pier or q.label for q in tramo) for n, r in mr.get(k, {}).items()}.values())
            placas.append(PlacaDTO(id=a.id, label=a.pier or conectados.get(i_tr, a.label), x1=x1, y1=y1, x2=x2, y2=y2,
                                   espesor=round(a.espesor, 3), nivel=a.nivel, seccion=a.seccion, fuerzas=fuerzas,
                                   fuerzas_casos=casos_pier, reacciones_base=reac,
                                   fc=self._fc_muro(secciones_area.get(a.seccion)),
                                   Ec=self._ec(secciones_area.get(a.seccion)) or None, nu=self._nu(secciones_area.get(a.seccion)),
                                   paneles=[[q.x1, q.y1, q.x2, q.y2] for q in tramo] if len(tramo) > 1 else [], tope=topes[i_tr],
                                   material="albanileria" if material_seccion.get(a.seccion) == "albanileria" else "concreto"))
        return placas

    # ------------------------------------------------------------------
    # Líneas y cadenas de vigas
    # ------------------------------------------------------------------
    def _lineas(self, nivel: str) -> List[_Linea]:
        lineas: List[_Linea] = []
        inclinadas: List[Tuple[str, float]] = []
        for b in self.m.barras:
            if b.tipo != "viga" or b.nivel != nivel:
                continue
            dz = abs(b.pj[2] - b.pi[2])
            if dz > 0.05:
                inclinadas.append((b.label, dz))
                continue
            dx, dy = b.pj[0] - b.pi[0], b.pj[1] - b.pi[1]
            L = math.hypot(dx, dy)
            if L < 1e-3:
                continue
            u = (dx / L, dy / L)
            invertida = u[0] < -1e-9 or (abs(u[0]) <= 1e-9 and u[1] < 0)
            if invertida:
                u = (-u[0], -u[1])
            linea = next((ln for ln in lineas if abs(ln.u[0] * u[1] - ln.u[1] * u[0]) < TOL_ANGULO
                          and abs(ln.dist(b.pi[0], b.pi[1])) < TOL_EJE), None)
            if linea is None:
                linea = _Linea(nivel=nivel, u=u, c=-u[1] * b.pi[0] + u[0] * b.pi[1])
                lineas.append(linea)
            si, sj = linea.s(b.pi[0], b.pi[1]), linea.s(b.pj[0], b.pj[1])
            linea.segmentos.append(_Segmento(barra=b, sa=min(si, sj), sb=max(si, sj), invertida=si > sj))
        if inclinadas:      # rampas o techos inclinados: no se diseñan, y el usuario debe saberlo
            muestra = ", ".join(lbl for lbl, _ in inclinadas[:5]) + (", …" if len(inclinadas) > 5 else "")
            self.advertencias.append(f"{nivel}: {len(inclinadas)} viga(s) inclinada(s) no se diseñan ({muestra}; "
                                     f"desnivel hasta {max(dz for _, dz in inclinadas):.2f} m).")
        return lineas

    @staticmethod
    def _cadenas(linea: _Linea, apoyos: Sequence[_Apoyo]) -> List[List[_Segmento]]:
        """Barras contiguas, o separadas por un apoyo (viga no modelada sobre un muro en línea)."""
        cadenas: List[List[_Segmento]] = []
        for seg in sorted(linea.segmentos, key=lambda q: q.sa):
            fin = max(q.sb for q in cadenas[-1]) if cadenas else 0.0
            if cadenas and (seg.sa <= fin + TOL_CONTIGUO or any(
                    a.s_ini - TOL_APOYO <= fin and seg.sa <= a.s_fin + TOL_APOYO for a in apoyos)):
                cadenas[-1].append(seg)
            else:
                cadenas.append([seg])
        return cadenas

    # ------------------------------------------------------------------
    # Apoyos
    # ------------------------------------------------------------------
    def _apoyos(self, linea: _Linea, s0: float, s1: float) -> List[_Apoyo]:
        u, n = linea.u, linea.n
        crudos: List[_Apoyo] = []
        columnas, muros, (wx1, wy1, wx2, wy2, wt) = self._apoyos_nivel(linea.nivel)
        for b in columnas:
            d2, d3 = self._dims_columna(b)
            a = math.radians(b.angulo)
            e2, e3 = (math.cos(a), math.sin(a)), (-math.sin(a), math.cos(a))
            par = d2 * abs(e2[0] * u[0] + e2[1] * u[1]) + d3 * abs(e3[0] * u[0] + e3[1] * u[1])
            perp = d2 * abs(e2[0] * n[0] + e2[1] * n[1]) + d3 * abs(e3[0] * n[0] + e3[1] * n[1])
            x, y = b.pj[0], b.pj[1]
            sc = linea.s(x, y)
            if abs(linea.dist(x, y)) <= perp / 2 + TOL_APOYO and s0 - par / 2 - TOL_APOYO <= sc <= s1 + par / 2 + TOL_APOYO:
                crudos.append(_Apoyo(sc - par / 2, sc + par / 2, "columna", round(perp * 100, 1), [b.label]))

        # Descarte previo (holgado) de los muros que no pueden tocar la línea entre s0 y s1: los que quedan se
        # revisan con _apoyo_muro como siempre, en el mismo orden
        if muros:
            d1 = n[0] * wx1 + n[1] * wy1 - linea.c
            d2_ = n[0] * wx2 + n[1] * wy2 - linea.c
            sa = u[0] * wx1 + u[1] * wy1
            sb = u[0] * wx2 + u[1] * wy2
            holgura = 6 * wt + 2 * TOL_APOYO + 1e-6
            cerca = (np.sign(d1) != np.sign(d2_)) | (np.minimum(np.abs(d1), np.abs(d2_)) <= wt / 2 + TOL_APOYO + 1e-9)
            cruza = (np.maximum(sa, sb) + holgura >= s0 - TOL_APOYO) & (np.minimum(sa, sb) - holgura <= s1 + TOL_APOYO)
            candidatos = [muros[k] for k in np.nonzero(cerca & cruza)[0]]
        else:
            candidatos = []
        for w in candidatos:
            ap = self._apoyo_muro(linea, w)
            if ap is not None and ap.s_fin >= s0 - TOL_APOYO and ap.s_ini <= s1 + TOL_APOYO:
                crudos.append(ap)

        fusionados: List[_Apoyo] = []
        for ap in sorted(crudos, key=lambda q: q.s_ini):
            if fusionados and ap.s_ini <= fusionados[-1].s_fin + TOL_APOYO:
                f = fusionados[-1]
                f.s_fin = max(f.s_fin, ap.s_fin)
                f.tipo = "placa" if "placa" in (f.tipo, ap.tipo) else "columna"
                f.ancho_b = max(f.ancho_b, ap.ancho_b)
                f.labels.extend(ap.labels)
            else:
                fusionados.append(_Apoyo(ap.s_ini, ap.s_fin, ap.tipo, ap.ancho_b, list(ap.labels)))
        return fusionados

    def _apoyos_nivel(self, nivel: str) -> Tuple[List[BarraModelo], List[AreaModelo], Tuple[np.ndarray, ...]]:
        """Columnas y muros del nivel (en el orden del modelo) con las coordenadas de los muros en arreglos; se arma
        una vez por nivel en vez de recorrer todo el modelo por cada línea de vigas."""
        cache = self.__dict__.setdefault("_cache_apoyos", {})
        if nivel not in cache:
            cols = [b for b in self.m.barras if b.tipo == "columna" and b.nivel == nivel]
            muros = [w for w in self.m.areas if w.tipo == "muro" and not w.es_abertura and w.nivel == nivel
                     and w.x1 is not None and w.longitud > 1e-3]
            arr = tuple(np.array([float(getattr(w, k)) for w in muros]) for k in ("x1", "y1", "x2", "y2", "espesor"))
            cache[nivel] = (cols, muros, arr)
        return cache[nivel]

    @staticmethod
    def _apoyo_muro(linea: _Linea, w: AreaModelo) -> Optional[_Apoyo]:
        x1, y1, x2, y2 = float(w.x1), float(w.y1), float(w.x2), float(w.y2)  # type: ignore[arg-type]
        Lw = math.hypot(x2 - x1, y2 - y1)
        wv = ((x2 - x1) / Lw, (y2 - y1) / Lw)
        t = w.espesor
        seno = abs(linea.n[0] * wv[0] + linea.n[1] * wv[1])   # |sen| del ángulo viga-muro
        etiqueta = w.pier or w.label
        if seno < 0.1:      # muro paralelo: la viga corre sobre él
            if abs(linea.dist(x1, y1)) > t / 2 + TOL_APOYO:
                return None
            s1_, s2_ = linea.s(x1, y1), linea.s(x2, y2)
            return _Apoyo(min(s1_, s2_), max(s1_, s2_), "placa", round(t * 100, 1), [etiqueta])
        lam = -linea.dist(x1, y1) / (linea.n[0] * wv[0] + linea.n[1] * wv[1])
        if not (-t / 2 - TOL_APOYO <= lam <= Lw + t / 2 + TOL_APOYO):
            return None
        si = linea.s(x1 + lam * wv[0], y1 + lam * wv[1])
        media = t / (2 * seno)
        return _Apoyo(si - media, si + media, "placa", round(Lw * 100, 1), [etiqueta])

    # ------------------------------------------------------------------
    # Pórtico
    # ------------------------------------------------------------------
    def _viga_transversal(self, linea: _Linea, s: float, lineas: Sequence[_Linea],
                          entre_apoyos: bool) -> Optional[Tuple[float, float, str]]:
        """Viga de otra dirección que pasa por el punto ``s`` de la línea (donde se apoya una viga en otra): su ancho b
        y su peralte h (m) y su nombre; None si no llega ninguna. Con ``entre_apoyos`` solo vale la que en ese punto
        está entre columnas o placas de su propio eje: la punta de un voladizo que recibe una viga de borde sigue
        siendo voladizo (la viga de borde es la que se apoya en él)."""
        x, y = linea.punto(s)
        for ln in lineas:
            if ln is linea or ln.nivel != linea.nivel or abs(ln.u[0] * linea.u[1] - ln.u[1] * linea.u[0]) < math.sin(TOL_ANGULO):
                continue
            if abs(ln.dist(x, y)) > TOL_EJE:
                continue
            st = ln.s(x, y)
            if entre_apoyos:
                cache = self.__dict__.setdefault("_cache_apoyos_linea", {})
                if id(ln) not in cache:
                    cache[id(ln)] = self._apoyos(ln, min(q.sa for q in ln.segmentos), max(q.sb for q in ln.segmentos))
                ap = cache[id(ln)]
                if not (any(a.s_fin <= st + TOL_APOYO for a in ap) and any(a.s_ini >= st - TOL_APOYO for a in ap)):
                    continue
            for q in ln.segmentos:
                if q.sa - TOL_APOYO <= st <= q.sb + TOL_APOYO:
                    h, b = self._medidas(q.barra.seccion)
                    return b, h, str(q.barra.label or q.barra.seccion or "viga")
        return None

    def _apoyos_viga_y_libres(self, linea: _Linea, cadena: List[_Segmento], verticales: List[_Apoyo],
                              lineas: Sequence[_Linea]) -> List[_Apoyo]:
        """
        Apoyos que no son columnas ni placas, solo fuera de las extremas (o en una cadena sin ninguna): donde llega una
        viga de otra dirección, la viga se apoya en ella (apoyo «viga»); un extremo sin nada es libre (voladizo). Las
        liberaciones de la viga vienen del modelo de ETABS: aquí solo se leen sus fuerzas. Entre las columnas y placas
        nada cambia.
        """
        s0, s1 = min(q.sa for q in cadena), max(q.sb for q in cadena)

        def fuera(s: float) -> bool:
            return not verticales or s < verticales[0].s_ini - TOL_CONTIGUO or s > verticales[-1].s_fin + TOL_CONTIGUO

        extra: List[_Apoyo] = []
        for s in sorted({q.sa for q in cadena} | {q.sb for q in cadena}):
            if not fuera(s) or any(a.s_ini - TOL_APOYO <= s <= a.s_fin + TOL_APOYO for a in extra):
                continue
            w = self._viga_transversal(linea, s, lineas, entre_apoyos=bool(verticales))
            if w is not None:
                b, h, nombre = w
                extra.append(_Apoyo(s - b / 2, s + b / 2, "viga", round(b * 100, 1), [nombre], h=h))
        if not verticales and not extra:
            return []
        for s_ext in (s0, s1):
            if fuera(s_ext) and not any(a.s_ini - TOL_APOYO <= s_ext <= a.s_fin + TOL_APOYO for a in extra):
                # Punta del voladizo: si llega una viga de borde (que se apoya en él), la punta es esa viga, b × h, y el
                # voladizo termina en su cara (el momento que ETABS da en el nudo es de la viga de borde); si no, libre
                w = self._viga_transversal(linea, s_ext, lineas, entre_apoyos=False)
                if w is not None:
                    b, h, nombre = w
                    extra.append(_Apoyo(s_ext - b / 2, s_ext + b / 2, "libre", round(b * 100, 1), [nombre], h=h))
                else:
                    extra.append(_Apoyo(s_ext, s_ext, "libre", 0.0, ["voladizo"]))
        return extra

    def _portico(self, linea: _Linea, cadena: List[_Segmento], apoyos_linea: Sequence[_Apoyo],
                 ejes: Sequence[EjeGrillaDTO], lineas: Sequence[_Linea] = ()) -> Tuple[Optional[VigaEdificioDTO], List[VigaSecundariaDTO]]:
        s0 = min(q.sa for q in cadena)
        s1 = max(q.sb for q in cadena)
        apoyos = [_Apoyo(a.s_ini, a.s_fin, a.tipo, a.ancho_b, list(a.labels)) for a in apoyos_linea
                  if a.s_fin >= s0 - TOL_APOYO and a.s_ini <= s1 + TOL_APOYO]
        # Tramos demasiado cortos: los apoyos se funden
        k = 0
        while k < len(apoyos) - 1:
            if apoyos[k + 1].s_ini - apoyos[k].s_fin < LN_MINIMA:
                a, b = apoyos[k], apoyos.pop(k + 1)
                a.s_fin = max(a.s_fin, b.s_fin)
                a.tipo = "placa" if "placa" in (a.tipo, b.tipo) else "columna"
                a.ancho_b = max(a.ancho_b, b.ancho_b)
                a.labels.extend(b.labels)
            else:
                k += 1

        # Vigas apoyadas en vigas de otra dirección y voladizos: apoyos «viga» y extremos libres fuera de las columnas y
        # placas extremas (o en una cadena sin ninguna). Un tramo nuevo más corto que LN_MINIMA no se agrega
        if lineas:
            todos = sorted(apoyos + self._apoyos_viga_y_libres(linea, cadena, apoyos, lineas), key=lambda q: (q.s_ini, q.s_fin))
            limpios: List[_Apoyo] = []
            for a in todos:
                if limpios and a.s_ini - limpios[-1].s_fin < LN_MINIMA and "columna" != a.tipo != "placa":
                    continue
                if limpios and a.s_ini - limpios[-1].s_fin < LN_MINIMA and limpios[-1].tipo in ("viga", "libre"):
                    limpios.pop()
                limpios.append(a)
            # Hace falta una columna o placa, o dos vigas de apoyo: un voladizo que sale de una sola viga solo se
            # sostendría con la torsión de esa viga, y queda sin diseñar como hasta ahora
            reales = [a for a in limpios if a.tipo != "libre"]
            if any(a.tipo in ("columna", "placa") for a in reales) or len(reales) >= 2:
                apoyos = limpios

        if len(apoyos) < 2:
            motivo = "sin apoyos" if not apoyos else "un solo apoyo"
            return None, [self._secundaria(linea, q, q.sa, q.sb, motivo) for q in cadena]

        ini, fin = apoyos[0].s_ini, apoyos[-1].s_fin
        # Nudos extremos para el modelo de barras: el extremo real de la barra de ETABS. Los extremos del pórtico (ini, fin)
        # son las caras exteriores de sus apoyos, datos de diseño y del modelo extruido. Si la barra sigue como voladizo, el nudo es el del apoyo.
        nodo_ini = s0 if s0 >= ini - TOL_CONTIGUO else (apoyos[0].s_ini + apoyos[0].s_fin) / 2
        nodo_fin = s1 if s1 <= fin + TOL_CONTIGUO else (apoyos[-1].s_ini + apoyos[-1].s_fin) / 2
        secundarias: List[VigaSecundariaDTO] = []
        for q in cadena:   # partes fuera de los apoyos extremos (voladizos o apoyadas en vigas)
            if q.sa < ini - TOL_CONTIGUO:
                sec = self._secundaria(linea, q, q.sa, min(q.sb, ini), "fuera de los apoyos extremos")
                if q.sb >= ini:
                    sec.nodos = [round(v, 4) for v in linea.punto(q.sa) + linea.punto(nodo_ini)]
                secundarias.append(sec)
            if q.sb > fin + TOL_CONTIGUO:
                sec = self._secundaria(linea, q, max(q.sa, fin), q.sb, "fuera de los apoyos extremos")
                if q.sa <= fin:
                    sec.nodos = [round(v, 4) for v in linea.punto(nodo_fin) + linea.punto(q.sb)]
                secundarias.append(sec)

        eje = self._nombre_eje(linea, ejes)
        direccion = "X" if abs(linea.u[0]) >= abs(linea.u[1]) else "Y"
        tramos: List[TramoContinuoDTO] = []
        avisos: List[str] = []
        for k in range(len(apoyos) - 1):
            tramos.append(self._tramo(k + 1, linea, cadena, apoyos[k].s_fin, apoyos[k + 1].s_ini, avisos,
                                      (apoyos[k].s_ini, apoyos[k + 1].s_fin)))
        nudos = [NudoApoyoDTO(id_apoyo=k, tipo=a.tipo, ancho_b=max(a.ancho_b, 10.0),
                              # De una viga de apoyo, su peralte (para dibujar su sección cortada)
                              peralte_h=round((a.h if a.tipo in ("viga", "libre") else a.dim) * 100, 1),
                              dimension_paralela=round(a.dim, 4), es_extremo=k in (0, len(apoyos) - 1),
                              label=a.label or f"A{k + 1}")
                 for k, a in enumerate(apoyos)]
        b, h = tramos[0].b, tramos[0].h
        nivel = linea.nivel
        dto = VigaContinuaInputDTO(id_viga=f"{nivel}-{eje}", apoyos=nudos, tramos=tramos, config=self.config,
                                   nombre=f"VIGA Eje {eje} ({b / 100:.2f}x{h / 100:.2f}) ({nivel})", piso=nivel, eje=eje)
        p1, p2 = linea.punto(ini), linea.punto(fin)
        if avisos:
            self.advertencias.append(f"{nivel} Eje {eje}: " + "; ".join(dict.fromkeys(avisos)))
        exc, dz_sup = self._excentricidad(linea, cadena)
        viga = VigaEdificioDTO(id_viga=dto.id_viga, label=f"{nivel} Eje {eje}", nivel=nivel, eje=eje, direccion=direccion,
                               x1=round(p1[0], 4), y1=round(p1[1], 4), x2=round(p2[0], 4), y2=round(p2[1], 4),
                               b=b, h=h, viga=dto, nodos=[round(v, 4) for v in linea.punto(nodo_ini) + linea.punto(nodo_fin)],
                               excentricidad=exc, dz_superior=dz_sup, cargas=self._cargas_barras(cadena),
                               etiquetas=[self._etiqueta_tramo(cadena, (apoyos[k].s_fin + apoyos[k + 1].s_ini) / 2)
                                          for k in range(len(apoyos) - 1)],
                               secciones=[self._etiqueta_tramo(cadena, (apoyos[k].s_fin + apoyos[k + 1].s_ini) / 2, "seccion")
                                          for k in range(len(apoyos) - 1)])
        return viga, secundarias

    @staticmethod
    def _etiqueta_tramo(cadena: List[_Segmento], s: float, campo: str = "label") -> str:
        """Nombre (o sección) en el modelo de la barra que pasa por la abscisa ``s`` (el centro de un tramo)."""
        q = next((q for q in cadena if q.sa - 1e-6 <= s <= q.sb + 1e-6), None)
        return str(getattr(q.barra, campo, "") or "") if q is not None else ""

    @staticmethod
    def _liberado_m3(cadena: List[_Segmento], s_cara: float, s_apoyo: float, lado: str) -> bool:
        """
        ¿La barra que llega a la cara tiene M3 liberado en su extremo dentro del apoyo? ``s_apoyo`` es el borde
        exterior del apoyo: el extremo de la barra debe quedar entre la cara y ese borde.
        """
        lo, hi = sorted((s_cara, s_apoyo))
        for q in cadena:
            s_ext = q.sa if lado == "izq" else q.sb          # extremo de la barra del lado del apoyo
            if not (lo - TOL_APOYO <= s_ext <= hi + TOL_APOYO):
                continue
            # Sin invertir, el nudo I está en sa; invertida, en sb
            en_i = (lado == "izq") != q.invertida
            lib = q.barra.liberaciones_i if en_i else q.barra.liberaciones_j
            if len(lib) == 6 and lib[5]:
                return True
        return False

    def _tramo(self, id_tramo: int, linea: _Linea, cadena: List[_Segmento], s_izq: float, s_der: float,
               avisos: List[str], bordes: Tuple[float, float] = (float("nan"), float("nan"))) -> TramoContinuoDTO:
        L_n = s_der - s_izq
        xs = np.linspace(0.0, L_n, N_ESTACIONES)
        seg_medio = self._segmento_en(cadena, (s_izq + s_der) / 2)
        sec = self.secciones.get(seg_medio.barra.seccion)
        t3, t2 = self._medidas(seg_medio.barra.seccion)
        h, b = round(t3 * 100, 1), round(t2 * 100, 1)
        perfil = self._perfil_tramo(cadena, s_izq, s_der, bordes)
        if perfil:
            h, b = round(max(p[1] for p in perfil), 1), round(min(p[2] for p in perfil), 1)
        fc, fy = self._materiales(sec, seg_medio.barra.seccion)

        campos = {k: np.zeros(N_ESTACIONES) for k in ("Mmax", "Mmin", "Vmax", "Vmin", "Tmax", "Tmin")}
        vserv = np.zeros(N_ESTACIONES)
        casos: Dict[str, Dict[str, np.ndarray]] = {}
        # Estaciones agrupadas por segmento: cada serie se interpola una vez para todas sus estaciones (np.interp da
        # lo mismo elemento a elemento que llamándolo por estación)
        grupos: Dict[int, Tuple[_Segmento, List[int], List[float]]] = {}
        for i, x in enumerate(xs):
            s = s_izq + x
            q = self._segmento_en(cadena, s, preferir_siguiente=i == 0)
            fb = self.fuerzas.get(q.barra.id)
            if fb is None or len(fb.estaciones) < 1:
                avisos.append(f"la barra {q.barra.id} no tiene fuerzas")
                continue
            g = grupos.setdefault(id(q), (q, [], []))
            g[1].append(i)
            g[2].append((q.sb - s) if q.invertida else (s - q.sa))
        for q, idx, ds in grupos.values():
            fb = self.fuerzas[q.barra.id]
            st, d = fb.estaciones, np.array(ds)

            def f(arr: List[float]) -> np.ndarray:
                return np.interp(d, st, arr) if arr else np.zeros(len(idx))
            campos["Mmax"][idx], campos["Mmin"][idx] = f(fb.M3_max), f(fb.M3_min)
            if q.invertida:   # V y T cambian de signo al invertir el eje local 1
                campos["Vmax"][idx], campos["Vmin"][idx] = -f(fb.V2_min), -f(fb.V2_max)
                campos["Tmax"][idx], campos["Tmin"][idx] = -f(fb.T_min), -f(fb.T_max)
            else:
                campos["Vmax"][idx], campos["Vmin"][idx] = f(fb.V2_max), f(fb.V2_min)
                campos["Tmax"][idx], campos["Tmin"][idx] = f(fb.T_max), f(fb.T_min)
            vserv[idx] = np.abs(f(fb.V2_servicio))
            for clave, serie in fb.por_combo.items():
                q_caso = casos.setdefault(clave, {c: np.zeros(N_ESTACIONES) for c in ("M_max", "M_min", "V_max", "V_min")})
                q_caso["M_max"][idx], q_caso["M_min"][idx] = f(serie["M3_max"]), f(serie["M3_min"])
                if q.invertida:
                    q_caso["V_max"][idx], q_caso["V_min"][idx] = -f(serie["V2_min"]), -f(serie["V2_max"])
                else:
                    q_caso["V_max"][idx], q_caso["V_min"][idx] = f(serie["V2_max"]), f(serie["V2_min"])
        r = lambda a: [round(float(v), 3) for v in a]  # noqa: E731
        # Luz del elemento en el modelo: de nudo a nudo de las barras que llegan a cada apoyo; si la barra cruza el apoyo
        # sin nudo dentro, su centro
        q_i, q_d = self._segmento_en(cadena, s_izq, preferir_siguiente=True), self._segmento_en(cadena, s_der)
        borde_i = bordes[0] if not math.isnan(bordes[0]) else s_izq
        borde_d = bordes[1] if not math.isnan(bordes[1]) else s_der
        nudo_i = q_i.sa if borde_i - TOL_APOYO <= q_i.sa <= s_izq + TOL_APOYO else 0.5 * (borde_i + s_izq)
        nudo_d = q_d.sb if s_der - TOL_APOYO <= q_d.sb <= borde_d + TOL_APOYO else 0.5 * (s_der + borde_d)
        return TramoContinuoDTO(
            id_tramo=id_tramo, L_n=round(L_n, 4), b=b, h=h, rec=self.config.rec_libre, fc=fc, fy=fy, Ec=self._ec(sec),
            x=r(xs), Mmax=r(campos["Mmax"]), Mmin=r(campos["Mmin"]), Vmax=r(campos["Vmax"]), Vmin=r(campos["Vmin"]),
            Tmax=r(campos["Tmax"]), Tmin=r(campos["Tmin"]),
            V_servicio_izq=round(float(vserv[0]), 3), V_servicio_der=round(float(vserv[-1]), 3),
            nombre=f"Tramo {id_tramo} ({seg_medio.barra.seccion})",
            casos={k: {c: r(a) for c, a in v.items()} for k, v in casos.items()},
            caso_sismo="SX" if abs(linea.u[0]) >= abs(linea.u[1]) else "SY",
            liberado_izq=not math.isnan(bordes[0]) and self._liberado_m3(cadena, s_izq, bordes[0], "izq"),
            liberado_der=not math.isnan(bordes[1]) and self._liberado_m3(cadena, s_der, bordes[1], "der"),
            L_modelo=round(max(L_n, nudo_d - nudo_i), 4), perfil=perfil)

    @staticmethod
    def _segmento_en(cadena: List[_Segmento], s: float, preferir_siguiente: bool = False) -> _Segmento:
        dentro = [q for q in cadena if q.sa - 1e-6 <= s <= q.sb + 1e-6]
        if dentro:
            return dentro[-1] if preferir_siguiente else dentro[0]
        return min(cadena, key=lambda q: min(abs(s - q.sa), abs(s - q.sb)))

    def _fc_muro(self, sec: Any) -> Optional[float]:
        """f'c (kgf/cm²) del concreto de un muro leído de ETABS; sin él (otro material), None: la placa
        usa el f'c del proyecto."""
        mat = self.m.material(sec.material) if sec is not None and getattr(sec, "material", "") else None
        if mat is None or mat.tipo != "concreto" or not mat.fc:
            return None
        fc, comun = normalizar_fc(mat.fc)
        return fc if comun else None

    def _ec(self, sec: Any) -> float:
        """Ec (kgf/cm²) del concreto de la sección, el del material de ETABS (tonf/m² × 0.1); sin él, 0: 15000·√f'c."""
        mat = self.m.material(sec.material) if sec is not None and getattr(sec, "material", "") else None
        return round(mat.E * 0.1, 1) if mat is not None and mat.tipo == "concreto" and mat.E > 0 else 0.0

    def _nu(self, sec: Any) -> float:
        """Módulo de Poisson del concreto de la sección, el del material de ETABS; sin él, 0: 0.2."""
        mat = self.m.material(sec.material) if sec is not None and getattr(sec, "material", "") else None
        return round(mat.nu, 4) if mat is not None and mat.tipo == "concreto" and mat.nu > 0 else 0.0

    def _materiales(self, sec: Optional[SeccionFrameModelo], nombre_seccion: str = "") -> Tuple[float, float]:
        """(f'c, fy) en kg/cm²: f'c del concreto de la sección leído de ETABS (sin él, 210 con aviso); fy siempre 4200."""
        mat = self.m.material(sec.material) if sec is not None and sec.material else None
        fc_leido = mat.fc if mat is not None else None
        fc, comun = normalizar_fc(fc_leido)
        if not comun:
            clave = mat.nombre if mat is not None else f"sección {sec.nombre if sec else nombre_seccion or '?'}"
            if clave not in self.avisos_materiales:
                if mat is None:
                    motivo = f"la sección {sec.nombre if sec else nombre_seccion or '?'} no tiene material de concreto"
                else:
                    motivo = f"no se pudo leer el f'c del material «{mat.nombre}»"
                self.avisos_materiales[clave] = f"{motivo}; se usa f'c = {FC_POR_DEFECTO:g} kg/cm²."
        return fc, FY_REFUERZO

    def _secundaria(self, linea: _Linea, q: _Segmento, sa: float, sb: float, motivo: str) -> VigaSecundariaDTO:
        sec = self.secciones.get(q.barra.seccion)
        p1, p2 = linea.punto(sa), linea.punto(sb)
        exc, dz_sup = self._excentricidad(linea, [q])
        return VigaSecundariaDTO(
            excentricidad=exc, dz_superior=dz_sup,
            id=q.barra.id if (sa, sb) == (q.sa, q.sb) else f"{q.barra.id}:{sa:.2f}", label=q.barra.label,
            nivel=linea.nivel, x1=round(p1[0], 4), y1=round(p1[1], 4), x2=round(p2[0], 4), y2=round(p2[1], 4),
            b=round(self._medidas(q.barra.seccion)[1] * 100, 1), h=round(self._medidas(q.barra.seccion)[0] * 100, 1),
            seccion=q.barra.seccion, motivo=motivo, fuerzas=_fuerzas_dict(self.fuerzas.get(q.barra.id)),
            cargas=self._cargas_barras([q]), fc=self._materiales(sec, q.barra.seccion)[0] if sec is not None else 0.0, Ec=self._ec(sec))

    @staticmethod
    def _nombre_eje(linea: _Linea, ejes: Sequence[EjeGrillaDTO]) -> str:
        ux, uy = linea.u
        if abs(uy) < 1e-3:      # viga en X: y = c
            orient, coord = "Y", linea.c
        elif abs(ux) < 1e-3:    # viga en Y: x = -c
            orient, coord = "X", -linea.c
        else:
            return f"{math.degrees(math.atan2(uy, ux)):.0f}° c={linea.c:.2f}"
        cand = [e for e in ejes if e.orientacion == orient and abs(e.coordenada - coord) <= TOL_EJE]
        if cand:
            return min(cand, key=lambda e: abs(e.coordenada - coord)).nombre
        return f"{'y' if orient == 'Y' else 'x'}={coord:.2f}"

    @staticmethod
    def _ids_unicos(vigas: List[VigaEdificioDTO]) -> None:
        """Varias cadenas en un mismo eje y nivel: sufijos -1, -2… en orden de abscisa."""
        grupos: Dict[str, List[VigaEdificioDTO]] = {}
        for v in vigas:
            grupos.setdefault(v.id_viga, []).append(v)
        for base, lista in grupos.items():
            if len(lista) < 2:
                continue
            lista.sort(key=lambda v: (v.x1, v.y1))
            for k, v in enumerate(lista, start=1):
                v.id_viga = v.viga.id_viga = f"{base}-{k}"
                v.label = f"{v.label}-{k}"
