# -*- coding: utf-8 -*-
"""Refuerzo alrededor de los ductos de una losa, en planta: vigas perimetrales embebidas que pasan .60 (o Lb) del borde."""
from __future__ import annotations

from typing import List, Sequence

from shapely.geometry import box
from shapely.ops import unary_union

from .lienzo import Caja, Lienzo, espaciar

A = 0.20                             # ancho de la viga perimetral
RV = 0.035                           # de su borde a la barra
SUP_INF = ("2Ø1/2\" (Sup.)", "2Ø1/2\" (Inf.)")
ESTRIBOS = ("1□Ø3/8\": 1@.05, rto@.20",)


def _perimetral(L: Lienzo, x0: float, x1: float, y0: float, y1: float, estribos: Sequence[float], gancho: float = 0.0) -> None:
    """Viga embebida (borde segmentado) con sus dos barras y sus estribos; ``gancho``: hacia dónde dobla su punta final."""
    if x1 - x0 > y1 - y0:
        for s, y in ((1, y0 + RV), (-1, y1 - RV)):
            L.acero([(x0, y), (x1, y)] + ([(x1, y + s * gancho)] if gancho and s < 0 else []))
        for x in estribos:
            L.linea("acero", [(x, y0 + RV), (x, y1 - RV)], rol="estribo")
    else:
        for s, x in ((1, x0 + RV), (-1, x1 - RV)):
            L.acero([(x, y0), (x, y1)] + ([(x + s * gancho, y1)] if gancho and s > 0 else []))
        for y in estribos:
            L.linea("acero", [(x0 + RV, y), (x1 - RV, y)], rol="estribo")


def _ducto(L: Lienzo, x0: float, y0: float, x1: float, y1: float) -> None:
    L.linea("concreto", [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], cerrado=True)
    L.linea("concreto", [(x0, y0), (x1, y1)], segmentado=True, rol="simbolo")
    L.linea("concreto", [(x0, y1), (x1, y0)], segmentado=True, rol="simbolo")


def _bordes(L: Lienzo, cajas: Sequence[Caja], fuera: Sequence[Caja]) -> None:
    """Borde segmentado de las vigas embebidas unidas, sin lo que coincide con el ducto o la viga de apoyo."""
    u = unary_union([box(*c) for c in cajas]).boundary.difference(unary_union([box(*f) for f in fuera]).buffer(1e-4))
    from shapely.ops import linemerge
    g = linemerge(u) if hasattr(u, "geoms") else u
    for q in getattr(g, "geoms", [g]):
        L.linea("concreto", list(q.coords), segmentado=True)


def junto_a_viga() -> Lienzo:
    L = Lienzo("Ducto en losa junto a una viga")
    d, H, v, p = 0.50, 1.20, 0.30, 0.60
    xi, xf, y0, y1 = -1.45, d + v + 0.95, -1.20, H + 1.20
    v0, v1 = d, d + v
    cajas: List[Caja] = [(-A, -A - p, 0, H + A + p), (-A - p, H, d, H + A), (-A - p, -A, d, 0)]
    for x in (v0, v1):
        L.linea("concreto", [(x, y0), (x, y1)])
    L.rotura_h(xi, xf, y0)
    L.rotura_h(xi, xf, y1)
    for x in (xi, xf):
        L.rotura_v(x, y0, y1)
    _ducto(L, 0, 0, d, H)
    _bordes(L, cajas, [(0, 0, d, H), (v0, y0, v1, y1)])
    _perimetral(L, *_xy(cajas[0]), estribos=espaciar(0.05, H - 0.05, 0.20) + [H + A + 0.05, H + A + 0.25, -A - 0.05, -A - 0.25])
    for c in cajas[1:]:
        x0, a, _, b = c
        _perimetral(L, x0, v1 - 0.05, a, b, [0.05, 0.25, 0.45, -A - 0.05, -A - 0.25], gancho=0.11)
    L.cota_h(0, d, H + A + 0.22, H + A, ".50")
    L.cota_v(0, H, v1 + 0.22, v1, "1.20")
    L.cota_v(H + A, H + A + p, -A - 0.20, -A, ".60")
    L.cota_v(-A - p, -A, -A - 0.20, -A, ".60")
    L.cota_h(-A - p, -A, H - 0.22, H, ".60")
    L.texto("VIGA (VER PLANTA)", (v0 + v1) / 2, 0.84, "centro", giro=90)
    yr = H + A - RV
    L.llamada(xi - 0.20, yr + 0.42, SUP_INF, [(-A - 0.42, yr), (-A - 0.52, H + RV)], "izq")
    L.llamada(xi - 0.20, 0.36, SUP_INF, [(-A - 0.42, -RV), (-A - 0.52, -A + RV)], "izq")
    L.llamada(0.30, y1 + 0.28, SUP_INF, [(-A + RV, H + A + 0.48), (-RV, H + A + 0.52)], "der")
    L.llamada(xf + 0.20, H + 0.62, ESTRIBOS, [(0.25, H + A / 2)], "der")
    L.llamada(xf + 0.20, -0.52, ESTRIBOS, [(0.25, -A / 2)], "der")
    L.llamada(xi - 0.20, -0.62, ESTRIBOS, [(-A / 2, 0.25)], "izq")
    L.llamada(xf + 0.20, 0.42, ["VER DETALLE DE", "VIGAS PERIMETRALES"], [(-0.012, 0.52)], "der")
    L.achurar_libre("losaMaciza", box(xi, y0, d, y1).difference(unary_union([box(0, 0, d, H)] + [box(*c) for c in cajas])))
    L.titulo(d / 2, y0 - 0.26, ["DETALLE DE DUCTO JUNTO A UNA VIGA"], "1/25")
    return L


def _xy(c: Caja) -> Caja:
    """(x0, y0, x1, y1) → (x0, x1, y0, y1)."""
    return c[0], c[2], c[1], c[3]


def junto_a_placa() -> Lienzo:
    L = Lienzo("Ducto en losa junto a una placa")
    d, H, v, p, e = 0.65, 1.00, 0.20, 0.60, 0.25
    xi, xf, y0 = -1.25, d + v + 0.80, -1.20
    cajas: List[Caja] = [(-A, -A - p, 0, H), (-A - p, -A, d, 0)]
    for y in (H, H + e):
        L.linea("concreto", [(xi, y), (xf, y)])
    for x in (d, d + v):
        L.linea("concreto", [(x, y0), (x, H)], segmentado=True)
    L.rotura_h(xi, xf, y0)
    for x in (xi, xf):
        L.rotura_v(x, y0, H + e)
    _ducto(L, 0, 0, d, H)
    _bordes(L, cajas, [(0, 0, d, H), (xi, H, xf, H + e), (d, y0, d + v, H)])
    _perimetral(L, -A, 0, -A - p, H + e - 0.06, espaciar(0.05, H - 0.05, 0.20) + [-A - 0.05, -A - 0.25], gancho=0.11)
    _perimetral(L, -A - p, d + v - 0.04, -A, 0, espaciar(0.05, d - 0.05, 0.20) + [-A - 0.05, -A - 0.25], gancho=0.11)
    L.cota_h(0, d, H + e + 0.17, H + e, ".65")
    L.cota_v(0, H, d + v + 0.22, d + v, "1.00")
    L.cota_h(-A - p, -A, 0.22, 0, ".60")
    L.cota_v(-A - p, -A, 0.20, 0, ".60")
    L.texto("PLACA (VER PLANTA)", d + 0.10, H + e / 2, "centro")
    L.texto("VIGA CHATA", d + v / 2, H / 2, "centro", giro=90)
    L.llamada(xi - 0.20, H + 0.05, SUP_INF, [(-A + RV, 0.62), (-RV, 0.74)], "izq")
    L.llamada(xf + 0.20, -0.62, SUP_INF, [(0.52, -RV), (0.40, -A + RV)], "der")
    L.llamada(xi - 0.20, 0.42, ESTRIBOS, [(-A - 0.25, -A / 2)], "izq")
    L.llamada(xi - 0.20, -0.62, ESTRIBOS, [(-A / 2, -A - 0.25)], "izq")
    L.llamada(xf + 0.20, H + 0.05, ["VER DETALLE DE", "VIGAS PERIMETRALES"], [(-0.012, 0.50)], "der")
    L.achurar_libre("losaMaciza", box(xi, y0, d, H).difference(unary_union([box(0, 0, d, H)] + [box(*c) for c in cajas])))
    L.achurar_libre("concreto", box(xi, H, xf, H + e))
    L.titulo((xi + xf) / 2, y0 - 0.26, ["DETALLE DE DUCTO JUNTO A UNA PLACA"], "1/25")
    return L


def en_losa_maciza() -> Lienzo:
    L = Lienzo("Ducto en losa maciza")
    d, H, v, Lb = 1.30, 0.90, 0.30, 0.60
    s = 0.04                                                       # del ducto a la viga perimetral
    a, b = -s - A, d + s + A
    xi, xf, y0 = -1.10, d + 1.10, -1.15
    ym = -s - A / 2
    vert = [(a, a + A), (b - A, b)]
    for y in (H, H + v):
        L.linea("concreto", [(xi, y), (xf, y)])
    L.rotura_h(xi, xf, y0)
    for x in (xi, xf):
        L.rotura_v(x, y0, H + v)
    for y in (H + RV, H + v - RV):                                 # acero de la viga que recibe
        L.linea("acero", [(xi, y), (xf, y)], segmentado=True, rol="barra")
    _ducto(L, 0, 0, d, H)
    for x0, x1 in vert:
        _perimetral(L, x0, x1, ym - Lb, H + v - 0.06, espaciar(H - 0.05, 0.05, 0.20) + [ym, ym - 0.20, ym - 0.40])
    xa, xb = a + A / 2, b - A / 2
    _perimetral(L, xa - Lb, xb + Lb, ym - A / 2, ym + A / 2, espaciar(a + A + 0.08, b - A - 0.08, 0.20) + [xa - 0.24, xa - 0.44, xb + 0.24, xb + 0.44])
    L.cota_v(ym - Lb, ym, xa - Lb - 0.14, xa - Lb, "Lb")
    y = ym - Lb - 0.16
    L.cota_h(xa - Lb, xa, y, ym - Lb, "Lb", arriba=False)
    L.cota_h(xb, xb + Lb, y, ym - Lb, "Lb", arriba=False)
    L.llamada(xf + 0.20, H + 0.02, ["VIGA PERALTADA"], [(b + 0.40, H + v / 2)], "der")
    L.llamada(xf + 0.20, 0.36, ["VER ARMADO DE", "VIGAS PERIMETRALES"], [(b - A / 2, 0.52), (d * 0.80, ym)], "der")
    L.llamada(xi - 0.20, -0.62, ["ESTRIBOS Ø3/8\" @.20"], [(0.38, ym - A / 2 + RV)], "izq")
    L.tabla_simple(xf + 0.26, -0.42, (0.42, 0.46), ("Ø", "Lb (m)"), (('3/8"', ".45"), ('1/2"', ".60")))
    L.titulo(d / 2, y0 - 0.26, ["DETALLE DE DUCTO EN LOSA MACIZA"], "S/E")
    return L
