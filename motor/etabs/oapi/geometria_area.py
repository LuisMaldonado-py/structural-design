"""Clasificación geométrica de elementos área de ETABS. Módulo puro, sin ETABS."""

from __future__ import annotations

import math
from typing import List, Sequence

NZ_VERTICAL = 0.05     # |nz| menor: el plano es vertical (hasta ~3° de desplome)
NZ_HORIZONTAL = 0.995  # |nz| mayor: el plano es horizontal (hasta ~6° de pendiente)
ORIENTACION_MURO = 1   # eAreaDesignOrientation.Wall


def normal_unitaria_z(poly: Sequence[Sequence[float]]) -> float:
    """Componente vertical de la normal unitaria del polígono (Newell); -1 si el polígono está degenerado."""
    nx = ny = nz = 0.0
    for k, a in enumerate(poly):
        b = poly[(k + 1) % len(poly)]
        nx += (a[1] - b[1]) * (a[2] + b[2])
        ny += (a[2] - b[2]) * (a[0] + b[0])
        nz += (a[0] - b[0]) * (a[1] + b[1])
    largo = math.sqrt(nx * nx + ny * ny + nz * nz)
    return nz / largo if largo > 1e-9 else -1.0


def clasificar_area(poly: Sequence[Sequence[float]], orientacion: int) -> str:
    """
    "muro", "losa" o "rampa" según el plano real del área.

    Manda la geometría: ETABS reporta como Wall áreas inclinadas (tramos de escalera), que no son muros. La orientación
    de diseño solo decide si el polígono está degenerado y no define un plano.
    """
    nz = normal_unitaria_z(poly)
    if nz == -1.0:
        return "muro" if orientacion == ORIENTACION_MURO else "losa"
    if abs(nz) >= NZ_HORIZONTAL:
        return "losa"
    return "muro" if abs(nz) <= NZ_VERTICAL else "rampa"


TOL_TOPE = 0.01        # m: un borde superior a menos de 1 cm de una recta (o del nivel) es esa recta


def simplificar_perfil(perfil: Sequence[Sequence[float]]) -> List[List[float]]:
    """Quita los puntos que quedan a menos de ``TOL_TOPE`` de la recta entre sus vecinos; conserva los escalones."""
    pts = [[float(d), float(z)] for d, z in perfil]
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    if b[0] - a[0] < 1e-6:
        return [a, b]
    desvio = [abs(z - a[1] - (b[1] - a[1]) * (d - a[0]) / (b[0] - a[0])) for d, z in pts]
    k = max(range(len(pts)), key=lambda i: desvio[i])
    if desvio[k] <= TOL_TOPE:
        return [a, b]
    return simplificar_perfil(pts[:k + 1])[:-1] + simplificar_perfil(pts[k:])


def borde_superior(poly: Sequence[Sequence[float]], x1: float, y1: float, x2: float, y2: float) -> List[List[float]]:
    """Borde superior de un muro: [[d, z], ...] con d (m) desde (x1, y1) hacia (x2, y2). Sigue un techo inclinado."""
    L = math.hypot(x2 - x1, y2 - y1)
    if L < 1e-6 or len(poly) < 3:
        return []
    ux, uy = (x2 - x1) / L, (y2 - y1) / L
    pts = [((p[0] - x1) * ux + (p[1] - y1) * uy, float(p[2])) for p in poly]
    ds: List[float] = []
    for d in sorted(min(L, max(0.0, p[0])) for p in pts):
        if not ds or d - ds[-1] > 1e-3:
            ds.append(d)
    perfil: List[List[float]] = []
    for d in ds:
        zs = [z for q, z in pts if abs(q - d) <= 1e-3]
        for (d0, z0), (d1, z1) in zip(pts, pts[1:] + pts[:1]):
            if min(d0, d1) + 1e-3 < d < max(d0, d1) - 1e-3:
                zs.append(z0 + (z1 - z0) * (d - d0) / (d1 - d0))
        perfil.append([round(d, 4), round(max(zs), 4)])
    return perfil
