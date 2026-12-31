"""Reconoce la forma típica (R, C, T o L) de un contorno cualquiera, con las dimensiones y el giro de las columnas de ETABS."""
from __future__ import annotations

import math
from typing import Dict, List, Sequence, Tuple

TOL = 0.5            # cm: lo que se puede desviar un vértice dibujado a mano
TOL_AREA = 0.01      # fracción del área que puede cambiar al tomarla como típica
LADOS_CIRCULO = 16   # un polígono regular de estos lados o más es una circular

Punto = Tuple[float, float]


def _area(p: Sequence[Punto]) -> float:
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(p, [*p[1:], p[0]])) / 2


def _niveles(vals: Sequence[float]) -> List[float]:
    """Valores distintos (los que se apartan hasta TOL son el mismo), de menor a mayor."""
    grupos: List[List[float]] = []
    for v in sorted(vals):
        if grupos and v - grupos[-1][0] <= TOL:
            grupos[-1].append(v)
        else:
            grupos.append([v])
    return [(g[0] + g[-1]) / 2 for g in grupos]


def _sin_quiebres(p: Sequence[Punto]) -> List[Punto]:
    """Contorno sin vértices a menos de TOL de la recta entre sus vecinos ni repetidos."""
    out = [(float(x), float(y)) for x, y in p]
    i = 0
    while i < len(out) and len(out) > 3:
        a, b, c = out[i - 1], out[i], out[(i + 1) % len(out)]
        L = math.dist(a, c)
        d = math.dist(a, b) if L < 1e-9 else abs((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / L
        entre = L < 1e-9 or -TOL <= ((b[0] - a[0]) * (c[0] - a[0]) + (b[1] - a[1]) * (c[1] - a[1])) / L <= L + TOL
        if d <= TOL and entre:
            out.pop(i)
            i = max(i - 1, 0)
        else:
            i += 1
    return out


def reconocer_forma(contorno: Sequence[Sequence[float]]) -> Tuple[str, Dict[str, float]]:
    """("R", {}), ("C", {D}), ("T", {bf, h, tf, bw, giro}), ("L", {bx, by, tx, ty, giro}) o ("P", {}); cm.

    ``contorno``: vértices en los ejes locales (2 ∥ X, 3 ∥ Y). A giro 0 la T tiene el ala en +3 y la L la esquina en (−2, −3); el
    giro es horario, como en ``ColumnaDTO.dims``. Una T de alas desiguales o una sección girada respecto a sus ejes es «P».
    """
    p = [(float(x), float(y)) for x, y in contorno]
    area = abs(_area(p))
    x0, x1, y0, y1 = min(q[0] for q in p), max(q[0] for q in p), min(q[1] for q in p), max(q[1] for q in p)
    bx, by, cx, cy = x1 - x0, y1 - y0, (x0 + x1) / 2, (y0 + y1) / 2
    igual = lambda a: abs(a - area) <= TOL_AREA * area   # noqa: E731
    if len(p) >= LADOS_CIRCULO:
        radios = [math.dist(q, (cx, cy)) for q in p]
        lados = [math.dist(a, b) for a, b in zip(p, [*p[1:], p[0]])]
        if max(radios) - min(radios) <= TOL / 2 and max(lados) <= 2 * max(radios) * math.sin(math.pi / LADOS_CIRCULO) + TOL:
            return "C", {"D": round(2 * max(radios), 2)}
    p = _sin_quiebres(p)
    if any(min(abs(a[0] - b[0]), abs(a[1] - b[1])) > TOL for a, b in zip(p, [*p[1:], p[0]])):
        return "P", {}
    if len(p) == 4 and igual(bx * by):
        return "R", {}
    r = lambda v: round(v, 2)   # noqa: E731
    for k in range(4):                                     # se deshace el giro horario de k cuartos: queda a giro 0
        q = p
        for _ in range(k):
            q = [(-y, x) for x, y in q]
        X, Y = _niveles([a for a, _ in q]), _niveles([b for _, b in q])
        W, H = X[-1] - X[0], Y[-1] - Y[0]
        if len(p) == 6 and len(X) == len(Y) == 3:
            tx, ty = X[1] - X[0], Y[1] - Y[0]
            if igual(W * ty + tx * (H - ty)) and _tiene(q, X[0], Y[0]) and not _tiene(q, X[2], Y[2]):
                return "L", {"bx": r(W), "by": r(H), "tx": r(tx), "ty": r(ty), "giro": 90 * k}
        if len(p) == 8 and len(X) == 4 and len(Y) == 3 and abs((X[1] - X[0]) - (X[3] - X[2])) <= TOL:
            bw, tf = X[2] - X[1], Y[2] - Y[1]
            if igual(W * tf + bw * (H - tf)) and _tiene(q, X[0], Y[2]) and _tiene(q, X[3], Y[2]) and not _tiene(q, X[0], Y[0]):
                return "T", {"bf": r(W), "h": r(H), "tf": r(tf), "bw": r(bw), "giro": 90 * k}
    return "P", {}


def _tiene(p: Sequence[Punto], x: float, y: float) -> bool:
    """¿Hay un vértice en esa esquina?"""
    return any(abs(a - x) <= TOL and abs(b - y) <= TOL for a, b in p)
