# -*- coding: utf-8 -*-
"""Malla del entrepiso como la «Rectangular» de ETABS 20 (Localized y Merge Joints activos), paño por paño.

- Cada paño (objeto de área) se malla por separado: líneas por sus vértices y por los nudos que caen dentro o sobre su
  borde (vértices de otros paños, columnas y extremos de muros; ETABS las acepta siempre, aunque caigan cerca de otra),
  cada intervalo en ⌈L / tam⌉ partes iguales; elementos en las celdas cuyo centro cae dentro del paño. Un paño con un
  borde inclinado va escalonado en la rejilla global, con aviso (ETABS lo malla con elementos no rectangulares).
- Inserción local de las barras (vigas, chatas, muros y tabiques) que no caen en una línea de su rejilla: cada celda que
  atraviesan se parte por la línea de la barra y la que contiene un extremo, además por la perpendicular que pasa por él,
  de lado a lado de la celda. Merge Joints: una barra que cruza todo el paño a menos de tam/10 de una línea de
  subdivisión la mueve a la barra.
- Nudos colgantes (un nudo en medio del borde de un elemento vecino: paños con nudos distintos en el borde común y lo
  que deja la inserción local): ``resortes`` (nudo, extremos del borde que lo sostiene, elemento), unidos por el modelo
  con los resortes de las «Auto Edge Constraints» de ETABS, los de los dos lados del borde; ``colgantes``: los atados
  exactos (sobre un muro: al borde del muro; a 1 cm o menos de un extremo del borde: a ese nudo, como cuerpo rígido).
- Vigas: barras partidas en todos los nudos que tienen encima; columnas: resortes en su nudo; muros: un elemento entre
  sus extremos, con los nudos de la losa que tiene encima atados a su borde (``_atar_muros``).
- ``rejilla``: rejilla global de referencia (geometría de paños y bandas de las franjas, no el modelo de elementos).
"""
from __future__ import annotations

import bisect
import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Set, Tuple

import numpy as np

P2 = Tuple[float, float]
TOL = 1e-6
UNION = 0.02           # m: líneas de la rejilla de referencia más cercanas se funden en una
FUNDIR = 1e-3          # m: coordenadas más cercanas son la misma (ruido de lo dibujado)
UNIR = 0.01            # m: un nudo colgante a esta distancia o menos de un extremo del borde se une a ese nudo (ETABS)


@dataclass
class PanoFEM:
    """Paño de losa. Rigidez de flexión en ejes locales (1 a ``angulo`` de +X), sin modificadores (tonf·m)."""
    id: str
    poligono: List[P2]
    D1: float                       # E·I1/(1 − ν²): dirección local 1 (aligerada: la de los nervios)
    D2: float                       # dirección local 2
    D33: float                      # torsión, G·t³/12
    nu: float = 0.2
    angulo: float = 0.0             # rad
    mod: Dict[str, Tuple[float, float, float]] = field(default_factory=dict)   # rigidez → (m11, m22, m12)
    q: Dict[str, float] = field(default_factory=dict)                          # caso → tonf/m² hacia abajo
    eh3: float = 0.0                # E·h³/12 con el peralte total (tonf·m): resortes de los nudos colgantes en sus bordes

    def rigidez_borde(self) -> float:
        """E·h³/12 de los resortes de borde de ETABS: peralte total, sin nervios ni modificadores (sin dato, el de una
        maciza de la misma rigidez)."""
        return self.eh3 if self.eh3 > 0 else (1 - self.nu ** 2) * max(self.D1, self.D2)

    def D(self, rigidez: str) -> np.ndarray:
        """Matriz de flexión global con los modificadores de ETABS: D12 = ν·√(D11·D22)."""
        from .elementos import d_placa
        m1, m2, m12 = self.mod.get(rigidez, (1.0, 1.0, 1.0))
        d1, d2 = m1 * self.D1, m2 * self.D2
        return d_placa(d1, d2, self.nu * math.sqrt(d1 * d2), m12 * self.D33, self.angulo)


@dataclass
class VigaFEM:
    """Viga de a a b (paralela a X o a Y), partida en los nudos de la malla. Rigideces sin modificadores (tonf, m)."""
    id: str
    a: P2
    b: P2
    ancho: float
    EI: float
    GAs: float
    GJ: float
    mod: Dict[str, Tuple[float, float]] = field(default_factory=dict)   # rigidez → (flexión, torsión)
    q: Dict[str, float] = field(default_factory=dict)                   # caso → tonf/m hacia abajo
    articulada_a: bool = False
    articulada_b: bool = False
    rigido_a: float = 0.0           # m: brazo rígido en a y en b (zona rígida de ETABS; con rótula, todo el brazo)
    rigido_b: float = 0.0
    cargas: List[Tuple[str, float, float, float, float]] = field(default_factory=list)   # parciales: (caso, desde, hasta, w desde, w hasta), m desde a; desde = hasta: puntual
    # Peralte variable (cartela): (s desde a, EI, GAs, GJ) por punto; cada tramo de la malla toma los de su centro
    rigideces: List[Tuple[float, float, float, float]] = field(default_factory=list)


@dataclass
class ColumnaFEM:
    """Columna: resorte vertical y de giro en su nudo. ``kr``: rigidez de giro en [sx, sy] (2×2)."""
    id: str
    x: float
    y: float
    kw: float
    kr: np.ndarray
    caja: Tuple[float, float, float, float] = (0.0, 0.0, 0.0, 0.0)     # huella envolvente x0, y0, x1, y1
    kw_arriba: float = 0.0          # EA/L de la columna de arriba: solo trabaja si su extremo es la esquina de un muro de arriba


@dataclass
class MuroFEM:
    """Muro bajo (o sobre) la losa, paralelo a X o a Y: un Shell-Thin por objeto de muro de ETABS (``elementos.k_muro``)
    unido a la losa en sus dos extremos; los nudos de la losa sobre él se atan a su borde."""
    id: str
    a: P2
    b: P2
    espesor: float
    E: float                 # tonf/m²
    altura: float            # m
    arriba: bool = False     # muro del piso de arriba: extremo superior fijo salvo UZ
    nu: float = 0.2
    mod_placa: float = 1.0   # flexión fuera de su plano


@dataclass
class Rejilla:
    """Rejilla global de referencia: líneas por los bordes de los paños, vigas, muros y columnas, subdivididas; ``pano``:
    paño de cada celda (−1: sin losa). Para la geometría de paños y bandas de las franjas."""
    lx: np.ndarray
    ly: np.ndarray
    pano: np.ndarray                        # (nx − 1, ny − 1)

    def celda(self, x: float, y: float) -> Tuple[int, int]:
        i = int(np.clip(np.searchsorted(self.lx, x, side="right") - 1, 0, len(self.lx) - 2))
        j = int(np.clip(np.searchsorted(self.ly, y, side="right") - 1, 0, len(self.ly) - 2))
        return i, j

    def pano_en(self, x: float, y: float) -> int:
        """Paño en el punto (−1: fuera de la losa)."""
        if not (self.lx[0] - TOL <= x <= self.lx[-1] + TOL and self.ly[0] - TOL <= y <= self.ly[-1] + TOL):
            return -1
        return int(self.pano[self.celda(x, y)])


@dataclass
class MallaLosa:
    nodos: np.ndarray                       # (n, 2)
    elems: np.ndarray                       # (m, 4) rectángulos, antihorario desde la esquina (x0, y0)
    pano_elem: np.ndarray                   # (m,) índice del paño
    barras: List[Tuple[int, int, int]]      # (nudo, nudo, índice de viga), en el sentido a → b
    nodo_columna: List[int]                 # nudo de cada columna (−1: fuera de la malla)
    nodos_muro: List[List[int]]             # por muro: nudos sobre él, de a hacia b (vacío: fuera de la malla)
    colgantes: List[Tuple[int, int, int]]   # (nudo colgante, nudo a, nudo b): atado exacto al borde a-b; a = b: unido a ese nudo
    rejilla: Rejilla
    avisos: List[str] = field(default_factory=list)
    fijas: Tuple[np.ndarray, np.ndarray] = field(default_factory=lambda: (np.zeros(0), np.zeros(0)))   # líneas fijas en x e y
    merge: float = 0.0                                                                                 # tam/10
    cargas_seg: Dict[Tuple[P2, P2], Optional[Tuple[P2, P2]]] = field(default_factory=dict)            # tabique → su barra en la malla
    fuera: Set[Tuple[P2, P2]] = field(default_factory=set)                                              # tabiques fuera de la losa
    resortes: List[Tuple[int, int, int, int]] = field(default_factory=list)   # (colgante, a, b, elemento del borde a-b)

    @property
    def caja(self) -> np.ndarray:
        """(m, 4): x0, y0, x1, y1 de cada elemento."""
        c = self.__dict__.get("_caja")
        if c is None:
            c = self.__dict__["_caja"] = np.hstack([self.nodos[self.elems[:, 0]], self.nodos[self.elems[:, 2]]])
        return c

    def elemento_en(self, x: float, y: float) -> int:
        """Elemento que contiene el punto (el de arriba a la derecha si cae en un borde; −1: fuera de la losa)."""
        c = self.caja
        e = np.nonzero((c[:, 0] - TOL <= x) & (x <= c[:, 2] + TOL) & (c[:, 1] - TOL <= y) & (y <= c[:, 3] + TOL))[0]
        if not len(e):
            return -1
        return int(e[np.argmax(c[e, 0] + c[e, 1])]) if len(e) > 1 else int(e[0])

    def sobre_losa(self, a: P2, b: P2) -> bool:
        """Algún punto del segmento a → b (cada 5 cm) cae sobre un elemento."""
        n = max(1, min(400, math.ceil(math.hypot(b[0] - a[0], b[1] - a[1]) / 0.05)))
        t = (np.arange(n + 1) / n)[:, None]
        x, y = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        c = self.caja
        return bool(((c[:, 0] - TOL <= x) & (x <= c[:, 2] + TOL) & (c[:, 1] - TOL <= y) & (y <= c[:, 3] + TOL)).any())

    def nudos_sobre(self, a: P2, b: P2, tol: float = TOL) -> List[int]:
        """Nudos sobre el segmento a → b, ordenados en ese sentido."""
        d = np.subtract(b, a, dtype=float)
        L = float(np.hypot(*d))
        if L < TOL:
            return []
        r = self.nodos - np.asarray(a, dtype=float)
        s = r @ d / L
        ok = (np.abs(r[:, 0] * d[1] - r[:, 1] * d[0]) / L <= tol) & (s >= -tol) & (s <= L + tol)
        k = np.nonzero(ok)[0]
        return [int(q) for q in k[np.argsort(s[k], kind="stable")]]


# ---------------------------------------------------------------------------------------------------------------------
# Geometría

def lineas(valores: Sequence[float], tam: float, union: float = UNION) -> np.ndarray:
    """Líneas: los valores (fundidos si distan menos de ``union``) y sus subdivisiones iguales ≤ ``tam``."""
    uni: List[float] = []
    for v in sorted(valores):
        if not uni or v - uni[-1] > union:
            uni.append(float(v))
    out: List[float] = [uni[0]]
    for a, b in zip(uni, uni[1:]):
        n = max(1, math.ceil((b - a) / tam - 1e-6))
        out += [a + (b - a) * k / n for k in range(1, n + 1)]
    return np.array(out)


def dentro(pol: Sequence[P2], x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Puntos dentro del polígono (cruce de rayos), vectorizado."""
    m = np.zeros(np.shape(x), dtype=bool)
    n = len(pol)
    for k in range(n):
        (x1, y1), (x2, y2) = pol[k], pol[(k + 1) % n]
        if abs(y2 - y1) < 1e-12:
            continue
        cruza = ((y1 > y) != (y2 > y)) & (x < (x2 - x1) * (y - y1) / (y2 - y1) + x1)
        m ^= cruza
    return m


def _en_pano(pol: Sequence[P2], x: float, y: float, tol: float = TOL) -> bool:
    """Dentro del paño o sobre su borde (escalar, sin numpy: se llama mucho)."""
    n, adentro = len(pol), False
    for k in range(n):
        (x1, y1), (x2, y2) = pol[k], pol[(k + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        L2 = dx * dx + dy * dy
        t = 0.0 if L2 < 1e-18 else min(1.0, max(0.0, ((x - x1) * dx + (y - y1) * dy) / L2))
        if (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2 <= tol * tol:
            return True
        if (y1 > y) != (y2 > y) and x < dx * (y - y1) / dy + x1:
            adentro = not adentro
    return adentro


def _direccion(a: P2, b: P2) -> Optional[str]:
    return "x" if abs(a[1] - b[1]) < TOL else "y" if abs(a[0] - b[0]) < TOL else None


def _hay(g: np.ndarray, v: float) -> bool:
    return bool(np.abs(g - v).min() <= TOL)


@dataclass
class _Barra:
    """Barra recta paralela a X o Y para la malla: ``c``, coordenada transversal; s0 < s1, a lo largo."""
    eje: str                  # "x": corre a lo largo de X (y = c)
    c: float
    s0: float
    s1: float
    extremos: List[P2]


def _rejilla_pano(pol: Sequence[P2], fijas: Sequence[P2], tam: float, merge: float) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Líneas del paño (sus vértices y los nudos que caen en él, subdivididos) y si cada una es fija (no se mueve)."""
    def una(propias: Sequence[float], otras: Sequence[float]) -> Tuple[np.ndarray, np.ndarray]:
        uni = sorted({float(v) for v in propias})                       # los vértices del paño, siempre
        for v in sorted(set(otras) - set(propias)):                     # los de otros, salvo a menos de tam/10 (Merge)
            if all(abs(v - u) > merge for u in uni):
                uni.append(float(v))
        uni.sort()
        out, fija = [uni[0]], [True]
        for a, b in zip(uni, uni[1:]):
            n = max(1, math.ceil((b - a) / tam - 1e-6))
            out += [a + (b - a) * k / n for k in range(1, n + 1)]
            fija += [False] * (n - 1) + [True]
        return np.array(out), np.array(fija)
    gx, fx = una([p[0] for p in pol], [q[0] for q in fijas])
    gy, fy = una([p[1] for p in pol], [q[1] for q in fijas])
    return gx, gy, fx, fy


def _mover_lineas(gx: np.ndarray, gy: np.ndarray, fx: np.ndarray, fy: np.ndarray, activa: np.ndarray, barras: Sequence[_Barra]) -> None:
    """Merge Joints: la barra que cruza todo el paño a menos de tam/10 de una línea de subdivisión la lleva a la barra
    (``barras``: las que cumplen la distancia, ya filtradas)."""
    for br in barras:
        g, f, ga = (gy, fy, gx) if br.eje == "x" else (gx, fx, gy)
        k = int(np.argmin(np.abs(g - br.c)))
        if f[k] or abs(g[k] - br.c) <= TOL:
            continue
        filas = [j for j in (k - 1, k) if 0 <= j < len(g) - 1]
        cols = np.nonzero(np.any(activa[:, filas] if br.eje == "x" else activa[filas, :].T, axis=1))[0]
        if len(cols) and br.s0 <= ga[cols[0]] + TOL and br.s1 >= ga[cols[-1] + 1] - TOL:
            g[k] = br.c


def _partir(gx: np.ndarray, gy: np.ndarray, activa: np.ndarray, pol: Sequence[P2], barras: Sequence[_Barra]
            ) -> Dict[Tuple[int, int], Tuple[Set[float], Set[float]]]:
    """Inserción local: celda → (cortes en x, cortes en y) por las barras que la cruzan y los extremos que contiene."""
    cortes: Dict[Tuple[int, int], Tuple[Set[float], Set[float]]] = {}

    def agregar(i: int, j: int, x: Optional[float], y: Optional[float]) -> None:
        if activa[i, j]:
            q = cortes.setdefault((i, j), (set(), set()))
            if x is not None:
                q[0].add(x)
            if y is not None:
                q[1].add(y)

    x0, x1, y0, y1 = gx[0], gx[-1], gy[0], gy[-1]
    for br in barras:
        g, ga = (gy, gx) if br.eje == "x" else (gx, gy)
        if not _hay(g, br.c):                            # fuera de las líneas: parte las celdas que cruza
            j = int(np.searchsorted(g, br.c) - 1)
            for i in np.nonzero((ga[1:] > br.s0 + TOL) & (ga[:-1] < br.s1 - TOL))[0]:
                if br.eje == "x":
                    agregar(int(i), j, None, br.c)
                else:
                    agregar(j, int(i), br.c, None)
        for px, py in br.extremos:
            if not (x0 - TOL <= px <= x1 + TOL and y0 - TOL <= py <= y1 + TOL) or (_hay(gx, px) and _hay(gy, py)) or not _en_pano(pol, px, py):
                continue
            for i in np.nonzero((gx[:-1] <= px + TOL) & (gx[1:] >= px - TOL))[0]:
                for j in np.nonzero((gy[:-1] <= py + TOL) & (gy[1:] >= py - TOL))[0]:
                    cx = px if gx[i] + TOL < px < gx[i + 1] - TOL else None
                    cy = py if gy[j] + TOL < py < gy[j + 1] - TOL else None
                    if cx is not None or cy is not None:
                        agregar(int(i), int(j), cx, cy)
    return cortes


def _grupos(v: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Índice del grupo de cada valor (iguales a menos de TOL/10, ordenados) y el primer valor de cada grupo."""
    o = np.argsort(v, kind="stable")
    nuevo = np.concatenate([[True], np.diff(v[o]) > TOL / 10])
    ids = np.empty(len(v), dtype=np.int64)
    ids[o] = np.cumsum(nuevo) - 1
    return ids, v[o][nuevo]


def ajustar(a: P2, b: P2, fijas: Tuple[np.ndarray, np.ndarray], merge: float) -> Tuple[P2, P2]:
    """Merge Joints: una barra a menos de ``merge`` de una línea fija (vértices de paños, columnas, muros) va sobre ella."""
    d = _direccion(a, b)
    if d is None:
        return a, b
    g = fijas[1] if d == "x" else fijas[0]
    c = a[1] if d == "x" else a[0]
    if len(g):
        k = int(np.argmin(np.abs(g - c)))
        if TOL < abs(g[k] - c) < merge:
            c = float(g[k])
    return ((a[0], c), (b[0], c)) if d == "x" else ((c, a[1]), (c, b[1]))


class _Fundir:
    """Coordenadas a menos de ``FUNDIR`` son la misma. Manda la clase (vértices de paños, columnas, muros, vigas y
    tabiques, en ese orden) y dentro de ella la menor, así el resultado no depende del orden de los paños. Quita el
    ruido de coma flotante de lo dibujado (2.1 frente a 0.7 + 1.4), que dejaría elementos de lado casi nulo."""
    def __init__(self, clases: Sequence[Sequence[float]]) -> None:
        self.v: List[float] = []
        for clase in clases:
            for x in sorted(float(q) for q in clase):
                if self._cerca(x) is None:
                    bisect.insort(self.v, x)

    def _cerca(self, x: float) -> Optional[float]:
        i = bisect.bisect_left(self.v, x - FUNDIR)
        c = [self.v[k] for k in (i, i + 1) if k < len(self.v) and abs(self.v[k] - x) <= FUNDIR]
        return min(c, key=lambda r: abs(r - x)) if c else None

    def __call__(self, x: float) -> float:
        r = self._cerca(float(x))
        return float(x) if r is None else r


def mallar(panos: List[PanoFEM], vigas: List[VigaFEM], columnas: List[ColumnaFEM], muros: List[MuroFEM],
           tam: float = 0.5, cargas: Sequence[Tuple[P2, P2]] = ()) -> MallaLosa:
    """``cargas``: segmentos de las cargas lineales (tabiques), que ETABS modela como barras sin rigidez."""
    if not panos:
        raise ValueError("El nivel no tiene paños de losa.")
    avisos: List[str] = []
    merge = tam / 10
    clases = [[q for p in panos for q in p.poligono], [(c.x, c.y) for c in columnas], [q for w in muros for q in (w.a, w.b)],
              [q for v in vigas for q in (v.a, v.b)], [q for ab in cargas for q in ab]]
    fx, fy = _Fundir([[q[0] for q in c] for c in clases]), _Fundir([[q[1] for q in c] for c in clases])
    punto = lambda q: (fx(q[0]), fy(q[1]))                    # noqa: E731
    pols = [[punto(q) for q in p.poligono] for p in panos]
    xs = [q[0] for pol in pols for q in pol]
    ys = [q[1] for pol in pols for q in pol]
    bx0, bx1, by0, by1 = min(xs), max(xs), min(ys), max(ys)
    en_caja = lambda q: bx0 - UNION <= q[0] <= bx1 + UNION and by0 - UNION <= q[1] <= by1 + UNION   # noqa: E731

    def toca_caja(a: P2, b: P2) -> bool:
        return (min(a[0], b[0]) <= bx1 + UNION and max(a[0], b[0]) >= bx0 - UNION and
                min(a[1], b[1]) <= by1 + UNION and max(a[1], b[1]) >= by0 - UNION)

    # Nudos que generan líneas en el paño que los contiene: vértices de paños, columnas y extremos de muros
    pc = [punto((c.x, c.y)) for c in columnas]
    dir_muro: List[Optional[str]] = []
    ext_muro: List[Tuple[P2, P2]] = []
    for w in muros:
        a, b = punto(w.a), punto(w.b)
        d = _direccion(a, b)
        if not toca_caja(a, b):
            d = None
        elif d is None:
            avisos.append(f"Muro {w.id} inclinado: no entra en el modelo de la losa")
        dir_muro.append(d)
        ext_muro.append((a, b))
    nudos: List[P2] = list(dict.fromkeys([q for pol in pols for q in pol] + [q for q in pc if en_caja(q)] +
                                         [q for (a, b), d in zip(ext_muro, dir_muro) if d for q in (a, b)]))
    fijas = (np.unique([q[0] for q in nudos]), np.unique([q[1] for q in nudos]))
    # Líneas fijas de cada paño: sus vértices y los nudos que caen en él
    cajas_p = [(min(q[0] for q in pol), min(q[1] for q in pol), max(q[0] for q in pol), max(q[1] for q in pol)) for pol in pols]
    suyos_p = [[q for q in nudos if c[0] - TOL <= q[0] <= c[2] + TOL and c[1] - TOL <= q[1] <= c[3] + TOL and _en_pano(pol, *q)]
               for pol, c in zip(pols, cajas_p)]

    def ajustada(a: P2, b: P2) -> Tuple[P2, P2]:
        """Merge Joints contra las líneas fijas de los paños que la barra recorre (otro paño no tiene esas líneas; tocarlo
        con un extremo no cuenta)."""
        d = _direccion(a, b)
        i, j = (0, 1) if d == "x" else (1, 0)                  # i: a lo largo; j: transversal
        s0, s1 = sorted((a[i], b[i]))
        ks = [k for k, c in enumerate(cajas_p) if min(s1, c[i + 2]) - max(s0, c[i]) > TOL and c[j] - merge <= a[j] <= c[j + 2] + merge]
        return ajustar(a, b, (np.unique([q[0] for k in ks for q in suyos_p[k]]), np.unique([q[1] for k in ks for q in suyos_p[k]])), merge)

    # Barras para la malla: vigas, muros y tabiques rectos (cada una ajustada a la línea fija que tenga a menos de tam/10)
    seg_viga: List[Optional[Tuple[P2, P2]]] = []
    for v in vigas:
        a, b = punto(v.a), punto(v.b)
        d = _direccion(a, b)
        if d is None and toca_caja(a, b):
            avisos.append(f"Viga {v.id} inclinada: no entra en el modelo de la losa")
        seg_viga.append(ajustada(a, b) if d and toca_caja(a, b) else None)
    seg_muro = [ajustada(*ab) if d else None for ab, d in zip(ext_muro, dir_muro)]
    seg_carga: Dict[Tuple[P2, P2], Optional[Tuple[P2, P2]]] = {}
    for a0, b0 in cargas:
        a, b = punto(a0), punto(b0)
        seg_carga[(a0, b0)] = (ajustada(a, b) if _direccion(a, b) else (a, b)) if math.hypot(b[0] - a[0], b[1] - a[1]) > TOL else None
    def barras(segs: Sequence[Optional[Tuple[P2, P2]]]) -> List[_Barra]:
        out: List[_Barra] = []
        for seg in segs:
            d = _direccion(*seg) if seg else None
            if d is None:
                continue
            a, b = seg
            c, s = (a[1], sorted((a[0], b[0]))) if d == "x" else (a[0], sorted((a[1], b[1])))
            out.append(_Barra(d, float(c), float(s[0]), float(s[1]), [(float(a[0]), float(a[1])), (float(b[0]), float(b[1]))]))
        return out

    def de_pano(br: _Barra, k: int) -> bool:
        px0, py0, px1, py1 = cajas_p[k]
        return (br.s1 >= (px0 if br.eje == "x" else py0) - TOL and br.s0 <= (px1 if br.eje == "x" else py1) + TOL
                and (py0 if br.eje == "x" else px0) - TOL <= br.c <= (py1 if br.eje == "x" else px1) + TOL)
    barras_malla = barras(seg_viga + seg_muro + list(seg_carga.values()))

    # Rejilla de cada paño (sus líneas y las que Merge Joints lleva a una barra que lo cruza entero). Un paño con un borde
    # inclinado va en la rejilla global, como antes: así sus escalones calzan con los del paño vecino que comparte ese borde
    rejilla = _rejilla(pols, seg_viga, seg_muro, [q for q in pc if en_caja(q)], tam)
    rejillas: List[Tuple[np.ndarray, np.ndarray, np.ndarray]] = []
    for k, (p, pol) in enumerate(zip(panos, pols)):
        if any(_direccion(pol[i], pol[(i + 1) % len(pol)]) is None for i in range(len(pol))):
            avisos.append(f"Paño {p.id}: tiene un borde inclinado; su malla queda escalonada")
            rejillas.append((rejilla.lx.copy(), rejilla.ly.copy(), rejilla.pano == k))
            continue
        gx, gy, fx_, fy_ = _rejilla_pano(pol, suyos_p[k], tam, merge)
        cx, cy = np.meshgrid((gx[:-1] + gx[1:]) / 2, (gy[:-1] + gy[1:]) / 2, indexing="ij")
        activa = dentro(pol, cx, cy)
        _mover_lineas(gx, gy, fx_, fy_, activa, [br for br in barras_malla if de_pano(br, k) and np.abs((gy if br.eje == "x" else gx) - br.c).min() < merge])
        rejillas.append((gx, gy, activa))

    def a_lineas(seg: Optional[Tuple[P2, P2]]) -> Optional[Tuple[P2, P2]]:
        """La barra (su eje y sus extremos) sobre la línea de un paño que recorre si está a menos de FUNDIR: si no, la
        inserción local dejaría elementos de 1 mm o la barra sin nudos intermedios."""
        d = _direccion(*seg) if seg else None
        if d is None:
            return seg
        a, b = seg
        i, j = (0, 1) if d == "x" else (1, 0)
        s0, s1 = sorted((a[i], b[i]))
        largo: List[np.ndarray] = []
        trans: List[np.ndarray] = []
        for k, c in enumerate(cajas_p):
            if min(s1, c[i + 2]) - max(s0, c[i]) > TOL and c[j] - TOL <= a[j] <= c[j + 2] + TOL:
                largo.append(rejillas[k][i])
                trans.append(rejillas[k][j])

        def cerca(v: float, gs: List[np.ndarray]) -> float:
            g = np.concatenate(gs) if gs else np.zeros(0)
            dist = np.abs(g - v)
            ok = dist <= FUNDIR
            return float(g[ok][np.argmin(dist[ok])]) if ok.any() else v
        c = cerca(a[j], trans)
        pa, pb = [0.0, 0.0], [0.0, 0.0]
        pa[i], pb[i], pa[j], pb[j] = cerca(a[i], largo), cerca(b[i], largo), c, c
        return (pa[0], pa[1]), (pb[0], pb[1])
    seg_viga = [a_lineas(q) for q in seg_viga]
    seg_muro = [a_lineas(q) for q in seg_muro]
    seg_carga = {k: a_lineas(q) for k, q in seg_carga.items()}
    barras_malla = barras(seg_viga + seg_muro + list(seg_carga.values()))

    # Elementos de cada paño: (x0, y0, x1, y1), con la inserción local de las barras
    cajas: List[np.ndarray] = []
    pano_de: List[np.ndarray] = []
    for k, pol in enumerate(pols):
        gx, gy, activa = rejillas[k]
        suyas = [br for br in barras_malla if de_pano(br, k)]
        cortes = _partir(gx, gy, activa, pol, suyas)
        simple = activa.copy()
        for i, j in cortes:
            simple[i, j] = False
        ii, jj = np.nonzero(simple)
        filas = [np.column_stack([gx[ii], gy[jj], gx[ii + 1], gy[jj + 1]])]
        for (i, j), (sx, sy) in cortes.items():
            ux = _sin_astillas(float(gx[i]), float(gx[i + 1]), sx)
            uy = _sin_astillas(float(gy[j]), float(gy[j + 1]), sy)
            filas.append(np.array([[ux[a], uy[b], ux[a + 1], uy[b + 1]] for a in range(len(ux) - 1) for b in range(len(uy) - 1)]).reshape(-1, 4))
        caja = np.vstack(filas)
        cajas.append(caja)
        pano_de.append(np.full(len(caja), k, dtype=int))
    caja = np.vstack(cajas)
    pano_elem = np.concatenate(pano_de)
    orden = np.lexsort((caja[:, 0], caja[:, 1]))                  # por filas, como la rejilla de antes
    caja, pano_elem = caja[orden], pano_elem[orden]

    # Nudos: coordenadas únicas (la primera de cada clave); extras: columnas y extremos de vigas y muros fuera de la malla
    extras = [q for q in pc if en_caja(q)] + [q for seg in seg_viga + seg_muro if seg for q in seg]
    ex = np.array(extras, dtype=float).reshape(-1, 2)
    todos_x = np.concatenate([caja[:, 0], caja[:, 2], ex[:, 0]])
    todos_y = np.concatenate([caja[:, 1], caja[:, 3], ex[:, 1]])
    gx_, vx = _grupos(todos_x)
    gy_, vy = _grupos(todos_y)
    ne, NY = len(caja), len(vy)
    ix0, ix1, iy0, iy1 = gx_[:ne], gx_[ne:2 * ne], gy_[:ne], gy_[ne:2 * ne]
    esquinas = np.stack([ix0 * NY + iy0, ix1 * NY + iy0, ix1 * NY + iy1, ix0 * NY + iy1], axis=1)
    claves_ex = gx_[2 * ne:] * NY + gy_[2 * ne:]
    claves, inv = np.unique(np.concatenate([esquinas.ravel(), claves_ex]), return_inverse=True)
    elems = inv[:esquinas.size].reshape(-1, 4)
    nodos = np.column_stack([vx[claves // NY], vy[claves % NY]])

    # Nudos colgantes: con resortes al borde que los sostiene, los de los dos lados (como ETABS). El que cae a 1 cm o
    # menos de un extremo del borde (paños vecinos que parten el borde común en partes casi iguales) no lleva resortes:
    # ETABS lo une a ese nudo como cuerpo rígido (mismos giros, UZ con el giro por la distancia)
    exactos: List[Tuple[int, int, int]] = []
    resortes: List[Tuple[int, int, int, int]] = []
    for h, a, b, e in _colgantes(claves, NY, len(vx), elems, ix0, ix1, iy0, iy1):
        da, db = math.dist(nodos[h], nodos[a]), math.dist(nodos[h], nodos[b])
        if min(da, db) <= UNIR + TOL:
            k = a if da <= db else b
            exactos.append((h, k, k))
        else:
            resortes.append((h, a, b, e))
    colgantes = _sin_ciclos(exactos, nodos)
    m = MallaLosa(nodos, elems, pano_elem, [], [], [], colgantes, rejilla, avisos, fijas, merge, seg_carga)

    for w, seg in zip(muros, seg_muro):
        ks = m.nudos_sobre(*seg) if seg else []
        if len(ks) < 2 or np.hypot(*(nodos[ks[0]] - seg[0])) > TOL or np.hypot(*(nodos[ks[-1]] - seg[1])) > TOL:
            if seg:
                avisos.append(f"Muro {w.id} fuera de la malla")
            ks = []
        m.nodos_muro.append(ks)
    m.colgantes = _atar_muros(muros, m.nodos_muro, colgantes)
    sobre_muro = {k for ks in m.nodos_muro for k in ks[1:-1]}                  # esos los ata el muro
    m.resortes = [r for r in resortes if r[0] not in sobre_muro]
    tramos = {vi: m.nudos_sobre(*seg) for vi, seg in enumerate(seg_viga) if seg is not None}
    de_elem = np.unique(elems)
    de_barra = {k for ks in tramos.values() for k in ks}
    extremos = {p for seg in seg_viga if seg for p in seg}
    for c, q in zip(columnas, pc):
        en_viga = any(math.dist(q, p) < TOL for p in extremos)
        k = int(np.argmin((nodos[:, 0] - q[0]) ** 2 + (nodos[:, 1] - q[1]) ** 2)) if en_caja(q) or en_viga else -1
        if k >= 0 and k not in de_barra and not np.isin(k, de_elem):
            # Merge Joints: una columna a menos de tam/10 de un nudo de la losa (sin línea propia) se une a él
            dx, dy = np.abs(nodos[de_elem, 0] - q[0]), np.abs(nodos[de_elem, 1] - q[1])
            cerca = np.nonzero((dx <= merge + TOL) & (dy <= merge + TOL))[0]
            if len(cerca):
                k = int(de_elem[cerca[np.argmin(dx[cerca] ** 2 + dy[cerca] ** 2)]])
        m.nodo_columna.append(k)
    # Vigas: partidas en todos los nudos que tienen encima. Una que no toca la losa, ni un apoyo, ni otra viga que los
    # toque (una chata que termina en otra se apoya en ella) quedaría suelta: no entra
    apoyados = set(de_elem.tolist()) | {k for k in m.nodo_columna if k >= 0} | {k for ks in m.nodos_muro for k in ks}
    conectadas: Set[int] = set()
    nuevas = True
    while nuevas:
        nuevas = False
        for vi, ks in tramos.items():
            if vi not in conectadas and len(ks) >= 2 and apoyados.intersection(ks):
                conectadas.add(vi)
                apoyados.update(ks)
                nuevas = True
    m.barras = [(a, b, vi) for vi, ks in sorted(tramos.items()) if vi in conectadas for a, b in zip(ks, ks[1:])]
    m.fuera = {k for k, seg in seg_carga.items() if seg is not None and not m.sobre_losa(*seg)}
    return m


def _sin_astillas(a: float, b: float, cortes: Set[float]) -> List[float]:
    """Cortes de una celda partida, sin los que quedan a menos de FUNDIR de otro o de sus bordes."""
    out = [a]
    for c in sorted(cortes):
        if c - out[-1] > FUNDIR and b - c > FUNDIR:
            out.append(c)
    return out + [b]


def _colgantes(claves: np.ndarray, NY: int, NX: int, elems: np.ndarray, ix0: np.ndarray, ix1: np.ndarray, iy0: np.ndarray,
               iy1: np.ndarray) -> List[Tuple[int, int, int, int]]:
    """Nudos en medio de un borde de elemento (no son esquinas de él): (nudo, esquina a, esquina b, elemento) de ese
    borde."""
    ix, iy = claves // NY, claves % NY
    out: Dict[int, Tuple[int, int, int, int]] = {}
    # Bordes horizontales: nudos de la fila con ix estrictamente entre los extremos
    fila = np.sort(iy * NX + ix)
    nodo_fila = np.argsort(iy * NX + ix)
    for jj, (a, b) in ((iy0, (0, 1)), (iy1, (3, 2))):
        lo = np.searchsorted(fila, jj * NX + ix0, side="right")
        hi = np.searchsorted(fila, jj * NX + ix1, side="left")
        for e in np.nonzero(hi > lo)[0]:
            for q in range(lo[e], hi[e]):
                out.setdefault(int(nodo_fila[q]), (int(nodo_fila[q]), int(elems[e, a]), int(elems[e, b]), int(e)))
    col = np.sort(ix * NY + iy)
    nodo_col = np.argsort(ix * NY + iy)
    for ii, (a, b) in ((ix0, (0, 3)), (ix1, (1, 2))):
        lo = np.searchsorted(col, ii * NY + iy0, side="right")
        hi = np.searchsorted(col, ii * NY + iy1, side="left")
        for e in np.nonzero(hi > lo)[0]:
            for q in range(lo[e], hi[e]):
                out.setdefault(int(nodo_col[q]), (int(nodo_col[q]), int(elems[e, a]), int(elems[e, b]), int(e)))
    return list(out.values())


def _atar_muros(muros: Sequence[MuroFEM], nodos_muro: Sequence[List[int]], colgantes: List[Tuple[int, int, int]]
                ) -> List[Tuple[int, int, int]]:
    """Auto Edge Constraints de los muros: un nudo en medio del borde de un muro (el superior del de abajo, el inferior
    del de arriba) se ata a ese borde como un colgante (contrastado con ETABS en b1), también el extremo de otro muro que
    llega ahí (muro en T, como ETABS). Mandan sobre los colgantes de la losa; ``_sin_ciclos`` evita los ciclos."""
    atados: Dict[int, Tuple[int, int, int]] = {}
    for w, ks in sorted(zip(muros, nodos_muro), key=lambda q: q[0].arriba):
        for k in ks[1:-1]:
            if k not in atados:
                atados[k] = (k, ks[0], ks[-1])
    if not atados:
        return colgantes
    return _sin_ciclos(list(atados.values()) + [c for c in colgantes if c[0] not in atados], None)


def _sin_ciclos(colgantes: List[Tuple[int, int, int]], nodos: Optional[np.ndarray]) -> List[Tuple[int, int, int]]:
    """Ataduras exactas sin ciclos (un nudo colgante de otro que cuelga de él volvería singular la atadura): por largo
    del borde que sostiene, de mayor a menor, sin la que cerraría un ciclo. Sin ``nodos``, en el orden dado."""
    acept: Dict[int, Tuple[int, int, int]] = {}
    orden = colgantes if nodos is None else sorted(colgantes, key=lambda q: -float(np.hypot(*(nodos[q[2]] - nodos[q[1]]))))
    for c in orden:
        pila, visto, ciclo = [c[1], c[2]], set(), False
        while pila and not ciclo:
            q = pila.pop()
            ciclo = q == c[0]
            if q not in visto:
                visto.add(q)
                pila += list(acept[q][1:]) if q in acept else []
        if not ciclo:
            acept[c[0]] = c
    return [acept[h] for h in sorted(acept)]


def _rejilla(pols: List[List[P2]], seg_viga: List[Optional[Tuple[P2, P2]]], seg_muro: List[Optional[Tuple[P2, P2]]],
             columnas: List[P2], tam: float) -> Rejilla:
    xs = [q[0] for pol in pols for q in pol] + [q[0] for seg in seg_viga + seg_muro if seg for q in seg] + [q[0] for q in columnas]
    ys = [q[1] for pol in pols for q in pol] + [q[1] for seg in seg_viga + seg_muro if seg for q in seg] + [q[1] for q in columnas]
    lx, ly = lineas(xs, tam), lineas(ys, tam)
    cx, cy = np.meshgrid((lx[:-1] + lx[1:]) / 2, (ly[:-1] + ly[1:]) / 2, indexing="ij")
    pano = np.full(cx.shape, -1, dtype=int)
    for k, pol in enumerate(pols):
        pano[(pano < 0) & dentro(pol, cx, cy)] = k
    return Rejilla(lx, ly, pano)
