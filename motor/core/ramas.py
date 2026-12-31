# -*- coding: utf-8 -*-
"""Ramas de estribos y grapas que resisten en una dirección (Av del cortante y Ash de confinamiento), para columnas y placas.

Una rama resiste el corte que la cruza. El área que cuenta es la del corte más desfavorable: el lado corto de un estribo
interior, o una grapa que no llega de barra extrema a barra extrema, no agrega nada si hay un corte que los esquiva.
"""
from __future__ import annotations

Rama = tuple[float, float, float, float]        # posición transversal, desde, hasta (a lo largo de la rama), área


def area_en_corte(ramas: list[Rama], lo: float, hi: float) -> float:
    """Área de las ramas que cruzan el corte más desfavorable entre lo y hi (las barras extremas del rectángulo): una rama
    corta, como el lado del estribo de otro panel, solo cuenta si no hay corte que la esquive."""
    propias = [r for r in ramas if r[2] > lo and r[1] < hi]
    if not propias:
        return 0.0
    bordes = sorted({lo, hi, *(x for r in propias for x in r[1:3] if lo < x < hi)})
    # Tramos de menos de 1 cm son diferencias de redondeo entre el centro de una barra y el extremo de la rama
    cortes = [(x + y) / 2 for x, y in zip(bordes, bordes[1:]) if y - x >= 1.0] or [(lo + hi) / 2]
    return min(sum(r[3] for r in propias if r[1] - 1.0 <= c <= r[2] + 1.0) for c in cortes)
