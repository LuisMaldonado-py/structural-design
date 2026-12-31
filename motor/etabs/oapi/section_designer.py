# -*- coding: utf-8 -*-
"""Contorno de concreto de las secciones definidas en el Section Designer (SD) de ETABS. Su acero se ignora.

La API nombra las formas de cada sección (``PropFrame.GetSDSection``) pero no da los polígonos ni los muros: las medidas salen de
las tablas «Section Designer Shapes - Concrete …», y solo se leen las de las formas que el modelo usa. Convenciones medidas en
ETABS 20.3 (docs/columnas/SECCIONES_SECTION_DESIGNER.md): local 2 = +Y del SD y 3 = −X; el giro es antihorario y va después de los
espejos. ETABS ubica mal el centroide de una T o L girada, así que sus inercias no sirven para comprobar la lectura.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

Vec = List[float]
Fila = Dict[str, Any]
LeerTabla = Callable[[str], Optional[List[Fila]]]

TABLA = "Section Designer Shapes - Concrete "
# Código de la forma en GetSDSection → su tabla. El 0 es común a los tres muros, al punto de referencia y al arco de acero
TABLAS: Dict[int, Tuple[str, ...]] = {
    61: ("Tee",), 62: ("L",), 65: ("Cross",), 101: ("Rectangle",), 102: ("Circle",), 103: ("Pie Arc",), 104: ("Pie",),
    201: ("Polygon",), 0: ("Straight Wall", "Flanged Wall", "Curved Wall")}
PUNTO_REFERENCIA = "Section Designer Shapes - Reference Point"
HUECAS = (63, 64)                                  # cajón y tubo de concreto
ACERO = range(1, 21)                               # perfiles de acero estructural
IGNORADOS = (range(300, 400), range(400, 500))     # barras de refuerzo; líneas y círculos de referencia
PASO_ARCO = 15.0                                   # grados: un arco va en lados rectos, con una barra en cada quiebre
PASO_CIRCULO = 5.0                                 # la columna circular sola, que se reconoce por sus vértices
AREA_MINIMA = 0.01                                 # m²

HUECA = "es hueca y no se diseña"
METALICA = "tiene acero estructural y no se diseña"
SEPARADA = "tiene partes de concreto separadas y no se diseña"
DESCONOCIDA = "tiene una forma del Section Designer que no se reconoce"
VACIA = "no tiene formas de concreto en el Section Designer"


@dataclass
class ContornoSD:
    """Contorno (m) en ejes locales [u2, u3], antihorario y con el centro de su caja en (0, 0); vacío si no se puede usar."""
    contorno: List[Vec] = field(default_factory=list)
    motivo: str = ""
    materiales: List[str] = field(default_factory=list)      # los de sus formas de concreto


def _n(q: Fila, campo: str) -> float:
    v = q.get(campo)
    return float(v) if v not in (None, "") else 0.0


def _arco(radio: float, a0: float, a1: float, paso: float = PASO_ARCO) -> List[Tuple[float, float]]:
    """Puntos de un arco (grados), con sus dos extremos."""
    n = max(2, math.ceil(abs(a1 - a0) / paso - 1e-9))
    return [(radio * math.cos(math.radians(a0 + (a1 - a0) * k / n)), radio * math.sin(math.radians(a0 + (a1 - a0) * k / n)))
            for k in range(n + 1)]


def _ala(y0: float, y1: float, ancho: float, exc: float) -> Any:
    """Ala de un muro a lo largo de Y; la excentricidad positiva la corre hacia +X."""
    from shapely.geometry import box
    return box(exc - ancho / 2, min(y0, y1), exc + ancho / 2, max(y0, y1))


def _forma(tabla: str, q: Fila, puntos: Sequence[Tuple[float, float]] = (), sola: bool = False) -> Any:
    """Una forma en los ejes X, Y del SD (m)."""
    from shapely.affinity import rotate, scale, translate
    from shapely.geometry import Polygon, box
    if tabla == "Polygon":
        return Polygon(puntos)
    H, B, tf, tw = _n(q, "Height"), _n(q, "Width"), _n(q, "FlangeThick"), _n(q, "WebThick")
    if tabla == "Rectangle":
        g = box(-B / 2, -H / 2, B / 2, H / 2)
    elif tabla == "Tee":
        g = box(-B / 2, H / 2 - tf, B / 2, H / 2).union(box(-tw / 2, -H / 2, tw / 2, H / 2))
    elif tabla == "L":
        g = box(-B / 2, -H / 2, B / 2, -H / 2 + tf).union(box(-B / 2, -H / 2, -B / 2 + tw, H / 2))
    elif tabla == "Cross":
        g = box(-tw / 2, -H / 2, tw / 2, H / 2).union(box(-B / 2, -tf / 2, B / 2, tf / 2))
    elif tabla == "Circle":
        g = Polygon(_arco(_n(q, "Diameter") / 2, 0, 360, PASO_CIRCULO if sola else PASO_ARCO)[:-1])
    elif tabla == "Pie":
        a = _n(q, "SubAngle") / 2
        g = Polygon([(0.0, 0.0), *_arco(_n(q, "Radius"), -a, a)])
    elif tabla == "Pie Arc":
        a = _n(q, "SubAngle") / 2
        g = Polygon(_arco(_n(q, "Radius"), -a, a))
    elif tabla == "Curved Wall":
        a, r = _n(q, "Angle") / 2, _n(q, "InnerRadius")
        g = Polygon([*_arco(r + _n(q, "Thickness"), -a, a), *reversed(_arco(r, -a, a))])
    elif tabla == "Straight Wall":
        g = box(-B / 2, -_n(q, "Length") / 2, B / 2, _n(q, "Length") / 2)
    else:                                          # Flanged Wall: el ala izquierda en +Y y la derecha en −Y
        L = _n(q, "Length")
        g = box(-_n(q, "StemWidth") / 2, -L / 2, _n(q, "StemWidth") / 2, L / 2)
        for lado, s in (("Left", 1), ("Right", -1)):
            if _n(q, lado + "FlgLen") > 0 and _n(q, lado + "FlgWid") > 0:
                g = g.union(_ala(s * L / 2, s * (L / 2 - _n(q, lado + "FlgLen")), _n(q, lado + "FlgWid"), _n(q, lado + "FlgEcc")))
    if str(q.get("MirrorAbt2")) == "Yes":
        g = scale(g, -1, 1, origin=(0, 0))
    if str(q.get("MirrorAbt3")) == "Yes":
        g = scale(g, 1, -1, origin=(0, 0))
    return translate(rotate(g, _n(q, "Rotation"), origin=(0, 0)), _n(q, "XCenter"), _n(q, "YCenter"))


def contorno_unido(formas: Sequence[Any]) -> ContornoSD:
    """Une las formas (ejes del SD, m) y da el contorno en los ejes locales, o por qué no se puede usar."""
    from shapely.geometry import JOIN_STYLE
    from shapely.geometry.polygon import orient
    from shapely.ops import unary_union
    if not formas:
        return ContornoSD(motivo=VACIA)
    # 0.5 mm: formas dibujadas borde con borde que quedaron separadas por el redondeo
    cierre = {"join_style": JOIN_STYLE.mitre, "mitre_limit": 10.0}
    g = unary_union([f.buffer(0) for f in formas])
    if g.geom_type != "Polygon" or g.interiors:
        g = g.buffer(0.0005, **cierre).buffer(-0.0005, **cierre)
    if g.geom_type != "Polygon":
        return ContornoSD(motivo=SEPARADA if g.area > 0 else VACIA)
    if any(_area(r.coords) > 1e-4 for r in g.interiors):              # un poro de menos de 1 cm² es de dibujo, no un hueco
        return ContornoSD(motivo=HUECA)
    g = orient(g).simplify(0.0002)
    if g.area < AREA_MINIMA:
        return ContornoSD(motivo=VACIA)
    pts = [(y, -x) for x, y in g.exterior.coords[:-1]]                 # (X, Y) del SD → (2, 3) = (Y, −X): un giro, sigue antihorario
    c2, c3 = ((min(v) + max(v)) / 2 for v in zip(*pts))
    return ContornoSD([[round(a - c2, 5), round(b - c3, 5)] for a, b in pts])


def _area(coords: Any) -> float:
    p = list(coords)
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(p, p[1:]))) / 2


class LectorSD:
    """Lee las secciones del SD de un modelo: cada tabla, una sola vez y solo si alguna sección la usa."""

    def __init__(self, leer_tabla: LeerTabla, es_concreto: Callable[[str], bool] = lambda _: True) -> None:
        self._leer, self._es_concreto = leer_tabla, es_concreto
        self._tablas: Dict[str, Dict[str, List[Fila]]] = {}

    def _filas(self, tabla: str, seccion: str) -> List[Fila]:
        """Filas de una sección de barra («Frame»; las de los piers son otras secciones, aunque se llamen igual)."""
        if tabla not in self._tablas:
            por_seccion: Dict[str, List[Fila]] = {}
            for q in self._leer(tabla) or []:
                if str(q.get("SectionType", "Frame")).startswith("Frame"):
                    por_seccion.setdefault(str(q.get("SectionName")), []).append(q)
            self._tablas[tabla] = por_seccion
        return self._tablas[tabla].get(seccion, [])

    def leer(self, seccion: str, codigos: Sequence[int]) -> ContornoSD:
        """Contorno de una sección con las formas que dice la API. Si alguna no se identifica, no se lee a medias."""
        concreto = [c for c in codigos if not any(c in r for r in IGNORADOS)]
        if any(c in ACERO for c in concreto):
            return ContornoSD(motivo=METALICA)
        if any(c in HUECAS for c in concreto):
            return ContornoSD(motivo=HUECA)
        if any(c not in TABLAS for c in concreto):
            return ContornoSD(motivo=DESCONOCIDA)
        crudas: List[Tuple[str, Fila, List[Tuple[float, float]]]] = []
        for c in dict.fromkeys(concreto):
            leidas = 0
            for t in TABLAS[c]:
                por_forma: Dict[str, List[Fila]] = {}
                for q in self._filas(TABLA + t, seccion):
                    por_forma.setdefault(str(q.get("ShapeName")), []).append(q)
                crudas += [(t, qs[0], [(_n(q, "X"), _n(q, "Y")) for q in qs] if t == "Polygon" else []) for qs in por_forma.values()]
                leidas += len(por_forma)
            faltan = concreto.count(c) - leidas
            if faltan and (c != 0 or len(self._filas(PUNTO_REFERENCIA, seccion)) != faltan):
                return ContornoSD(motivo=DESCONOCIDA)
        if any(t == "Flanged Wall" and _n(q, "LeftFlgLen") + _n(q, "RightFlgLen") > _n(q, "Length") + 1e-6 for t, q, _ in crudas):
            return ContornoSD(motivo=DESCONOCIDA)          # alas encimadas: ETABS las recorta a su modo
        materiales: Set[str] = {str(q["Material"]) for _, q, _ in crudas if q.get("Material")}
        if not all(self._es_concreto(m) for m in materiales):
            return ContornoSD(motivo=METALICA)
        leido = contorno_unido([_forma(t, q, p, len(crudas) == 1) for t, q, p in crudas])
        leido.materiales = sorted(materiales)
        return leido


def contorno_trapecio(t3: float, t2: float, t2b: float) -> ContornoSD:
    """«Concrete Trapezoidal» nativa: ``t2`` arriba (+2) y ``t2b`` abajo."""
    from shapely.geometry import Polygon
    return contorno_unido([Polygon([(-t2b / 2, -t3 / 2), (t2b / 2, -t3 / 2), (t2 / 2, t3 / 2), (-t2 / 2, t3 / 2)])])


def contorno_cruz(t3: float, t2: float, tf: float, tw: float) -> ContornoSD:
    """«Concrete Cross» nativa."""
    return contorno_unido([_forma("Cross", {"Height": t3, "Width": t2, "FlangeThick": tf, "WebThick": tw})])
