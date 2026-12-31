"""Refuerzo transversal de la sección: estribos, grapas, rombos y zunchos.

Cada elemento se declara con dos barras (numeración de la sección):
- Estribo: barras i, j en esquinas opuestas.
- Grapa: une las barras i y j.
- Rombo: i y j son vértices consecutivos; los otros dos se obtienen por simetría.
- Zuncho: estribo circular o espiral.

El área de cada rama se acredita a la dirección a la que es paralela; una grapa se
asigna entera al eje al que más se aproxima (en el Ash, por su proyección) y los lados de un rombo reparten su
área por proyección entre las dos direcciones.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from ..core.ramas import Rama, area_en_corte
from .config import Rectangulo, TipoElemento, acero
from .geometria import Rect
from .secciones import RectCorte, Seccion


@dataclass
class ElementoTransversal:
    tipo: TipoElemento
    i: int
    j: int
    diametro: str = 'Ø3/8"'
    rectangulo: Rectangulo = Rectangulo.AUTO    # solo T y L
    nombre: str = ""
    esquina_gancho: int | None = None           # 0 sup-izq, 1 sup-der, 2 inf-der, 3 inf-izq (None: automática)
    voltear: bool = False                       # invierte el lado de los ganchos

    def __post_init__(self):
        self.tipo = TipoElemento(self.tipo)
        self.rectangulo = Rectangulo(self.rectangulo)
        if not self.nombre:
            self.nombre = self.tipo.value

    @property
    def ab(self) -> float:
        return acero(self.diametro).area

    def vertices(self, sec: Seccion) -> np.ndarray:
        """Vértices (centros de barra) que definen la geometría del elemento."""
        a, b = sec.barra(self.i), sec.barra(self.j)
        A, B = np.array([a.x, a.y]), np.array([b.x, b.y])
        if self.tipo == TipoElemento.ESTRIBO:
            return np.array([[A[0], A[1]], [B[0], A[1]], [B[0], B[1]], [A[0], B[1]]])
        if self.tipo == TipoElemento.ROMBO:
            # una barra en cara superior/inferior (A) y otra en cara lateral (B);
            # los otros vértices se reflejan respecto del centro del rectángulo envolvente
            c = sec.caja
            cx, cy, hx, hy = (c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2, c.ancho / 2, c.alto / 2

            def en_cara_horizontal(p):
                return abs(p[1] - cy) / hy >= abs(p[0] - cx) / hx
            if en_cara_horizontal(B) and not en_cara_horizontal(A):
                A, B = B, A
            return np.array([A, B, [A[0], 2 * cy - A[1]], [2 * cx - B[0], B[1]]])
        if self.tipo == TipoElemento.ZUNCHO:
            return np.array([[b.x, b.y] for b in sec.barras])
        return np.array([A, B])

    def ramas(self, sec: Seccion) -> list[tuple[str, float | None, float]]:
        """Ramas como (dirección a la que es paralela, posición transversal, área).

        La posición es la y de una rama en X o la x de una rama en Y (None: zuncho). El cortante y el
        Ash cuentan solo las completas (av_por_rectangulo, ash_total); la circular, todas.
        """
        ab = self.ab
        if self.tipo == TipoElemento.ZUNCHO:
            return [("X", None, 2 * ab), ("Y", None, 2 * ab)]
        v = self.vertices(sec)
        if self.tipo == TipoElemento.ESTRIBO:
            (xa, ya), (xb, yb) = v[0], v[2]
            return [("X", ya, ab), ("X", yb, ab), ("Y", xa, ab), ("Y", xb, ab)]
        if self.tipo == TipoElemento.GRAPA:
            dx, dy = abs(v[1, 0] - v[0, 0]), abs(v[1, 1] - v[0, 1])
            if dx >= dy:
                return [("X", (v[0, 1] + v[1, 1]) / 2, ab)]
            return [("Y", (v[0, 0] + v[1, 0]) / 2, ab)]
        out = []
        for k in range(4):                       # rombo: cada lado se proyecta
            p, q = v[k], v[(k + 1) % 4]
            L = float(np.hypot(*(q - p)))
            out += [("X", (p[1] + q[1]) / 2, ab * abs(q[0] - p[0]) / L),
                    ("Y", (p[0] + q[0]) / 2, ab * abs(q[1] - p[1]) / L)]
        return out

    def ash(self, sec: Seccion) -> tuple[float, float]:
        """(Ash en X, Ash en Y): suma de ramas paralelas a cada eje."""
        r = self.ramas(sec)
        return sum(a for d, _, a in r if d == "X"), sum(a for d, _, a in r if d == "Y")


def elementos_principales(sec: Seccion, diametro: str | None = None) -> list[ElementoTransversal]:
    """Estribo(s) perimetral(es) por defecto: uno por rectángulo de la sección."""
    d = diametro or sec.estribo
    if sec.es_circular:
        return [ElementoTransversal(TipoElemento.ZUNCHO, 1, len(sec.barras), d, nombre="Estribo principal")]
    pts = sec.puntos_estribo_principal()
    pares = [(pts[k], pts[k + 1]) for k in range(0, len(pts), 2)]
    out = []
    for n, (p, q) in enumerate(pares, start=1):
        a, b = sec.barra_cercana(*p), sec.barra_cercana(*q)
        nombre = "Estribo principal" if len(pares) == 1 else f"Estribo principal {n}"
        out.append(ElementoTransversal(TipoElemento.ESTRIBO, a.numero, b.numero, d, nombre=nombre))
    return out


def ramas_con_tramo(sec: Seccion, elementos: list[ElementoTransversal], direccion: str, grapa_entera: bool = True) -> list[Rama]:
    """Ramas paralelas a `direccion` con su posición transversal y su tramo. Una grapa inclinada cuenta entera en su eje (cortante)
    o, sin ``grapa_entera``, por su proyección (Ash)."""
    propias = getattr(sec, "ramas_en", None)          # una sección dibujada trae estribos de cualquier forma
    if propias is not None:
        return [r for _, r in propias(elementos, direccion, grapa_entera)]
    k = 0 if direccion == "X" else 1     # coordenada a lo largo de la rama
    out = []
    for e in elementos:
        if e.tipo == TipoElemento.ZUNCHO:
            continue
        v = e.vertices(sec)
        lados = [(v[0], v[1])] if e.tipo == TipoElemento.GRAPA else [(v[n], v[(n + 1) % 4]) for n in range(4)]
        for p, q in lados:
            L = float(math.hypot(q[0] - p[0], q[1] - p[1]))
            proy, otra = abs(q[k] - p[k]), abs(q[1 - k] - p[1 - k])
            if L < 1e-9 or proy < 1e-9:
                continue
            if e.tipo == TipoElemento.GRAPA and (proy < otra or (grapa_entera and k == 1 and proy == otra)):
                continue                          # grapa en la otra dirección
            out.append(((p[1 - k] + q[1 - k]) / 2, min(p[k], q[k]), max(p[k], q[k]), e.ab if grapa_entera and e.tipo == TipoElemento.GRAPA else e.ab * proy / L))
    return out


def extension_armada(sec: Seccion, pieza: Rect, direccion: str) -> tuple[float, float]:
    """Parte de un rectángulo, a lo largo de la dirección, entre las barras extremas de toda la sección: un saliente de concreto
    sin acero no la alarga."""
    lo, hi = (pieza.x0, pieza.x1) if direccion == "X" else (pieza.y0, pieza.y1)
    cs = [b.x if direccion == "X" else b.y for b in sec.barras]
    a, b = max(lo, min(cs)), min(hi, max(cs))
    return (float(a), float(b)) if b > a else (float(lo), float(hi))


def tramo_de_corte(sec: Seccion, pieza: Rect, direccion: str) -> tuple[float, float]:
    """Entre qué puntos, a lo largo de la dirección, se buscan los cortes de un rectángulo: sus barras extremas o, si no las
    tiene en sus dos lados, la mitad central de su parte armada."""
    a, b = extension_armada(sec, pieza, direccion)
    cs = [q.x if direccion == "X" else q.y for q in sec.barras if pieza.contiene(q.x, q.y)]
    medio = (pieza.x0 + pieza.x1) / 2 if direccion == "X" else (pieza.y0 + pieza.y1) / 2
    if cs and (min(cs) < medio < max(cs) or max(cs) - min(cs) >= 0.5 * (b - a)):
        return float(min(cs)), float(max(cs))
    return a + 0.25 * (b - a), b - 0.25 * (b - a)


def ash_total(sec: Seccion, elementos: list[ElementoTransversal]) -> tuple[float, float]:
    """(Ash en X, Ash en Y) de la sección. Rectangular: las ramas que cruzan su corte más desfavorable, como en cada brazo de
    una T o L (confinamiento.ash_minimo): los lados cortos de un estribo interior no son una rama más. Circular, T y L: la suma."""
    if sec.es_circular or len(sec.brazos()) > 1:
        r = [e.ash(sec) for e in elementos]
        return sum(a for a, _ in r), sum(a for _, a in r)
    x, y = (area_en_corte(ramas_con_tramo(sec, elementos, d, grapa_entera=False), *tramo_de_corte(sec, sec.caja, d)) for d in ("X", "Y"))
    return float(x), float(y)


def av_por_rectangulo(sec: Seccion, elementos: list[ElementoTransversal], direccion: str) -> list[float]:
    """Área de ramas paralelas a la dirección en cada rectángulo resistente.

    Cuentan las que cruzan el corte más desfavorable de cada rectángulo: los lados cortos de un estribo interior o del
    estribo de otro brazo no son una rama más. En T y L, cada rama va al principal si cae dentro de su franja y si no, al
    secundario (un elemento con rectangulo PRINCIPAL/SECUNDARIO fuerza todas sus ramas a ese). Circular: todas.
    """
    propio = getattr(sec, "av_corte", None)          # una sección dibujada reparte sus ramas en sus franjas
    if propio is not None:
        return propio(elementos, direccion)
    rects = sec.rects_corte(direccion)
    if sec.es_circular:
        return [sum(e.ash(sec)[0 if direccion == "X" else 1] for e in elementos)]

    def franja(p: Rect) -> tuple[float, float]:
        return (p.y0, p.y1) if direccion == "X" else (p.x0, p.x1)
    lo, hi = franja(rects[0].piezas[0])
    grupos: list[list[Rama]] = [[] for _ in rects]
    for e in elementos:
        for r in ramas_con_tramo(sec, [e], direccion):
            if e.rectangulo == Rectangulo.PRINCIPAL:
                k = 0
            elif e.rectangulo == Rectangulo.SECUNDARIO:
                k = 1
            else:
                k = 0 if lo - 0.5 <= r[0] <= hi + 0.5 else 1
            grupos[min(k, len(rects) - 1)].append(r)

    def fuera(p: Rect, pos: float) -> float:
        a, b = franja(p)
        return max(a - pos, pos - b, 0.0)
    return [sum(area_en_corte([r for r in ramas if min(q.piezas, key=lambda x: fuera(x, r[0])) is p], *tramo_de_corte(sec, p, direccion))
                for p in q.piezas) for q, ramas in zip(rects, grupos)]
