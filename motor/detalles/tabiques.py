# -*- coding: utf-8 -*-
"""Muros y tabiques de albañilería: independización y su junta, muro portante, conexión dentada y arriostre en columnetas."""
from __future__ import annotations

from typing import Callable, List, Sequence

from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import linemerge

from .lienzo import HT, Caja, Lienzo, P2, ancho, arco, espaciar, rect

HILADA = 0.10


def _hueco(t: str, xc: float, yc: float, vertical: bool = False) -> Caja:
    """Caja libre de ladrillo alrededor del texto de una cota."""
    a, b = ancho(t) / 2 + 0.02, HT / 2 + 0.012
    return (xc - b, yc - a, xc + b, yc + a) if vertical else (xc - a, yc - b, xc + a, yc + b)


def _soga(x: float) -> Callable[[int], float]:
    """Trabado en soga: las juntas de una hilada, a media pieza de las de la otra."""
    return lambda i: x + (0.125 if i % 2 else 0.0)


def independizacion() -> Lienzo:
    L = Lienzo("Independización de tabiques")
    H, e = 2.60, 0.025                                             # alto del tabique y junta
    j0, a0 = 0.30, 0.325                                           # estructura vecina, junta y primera columneta
    cw = 0.20
    a1 = a0 + cw
    b0 = a0 + 2.50
    b1 = b0 + cw
    fin, top, bot = b1 + 0.62, H + 0.42, -0.62
    yt = H - e                                                     # bajo la junta de arriba
    # Marco: viga o losa arriba y abajo, y la estructura vecina
    L.linea("concreto", [(0, bot), (0, top)])
    L.linea("concreto", [(fin, H), (j0, H), (j0, 0)])
    L.linea("concreto", [(0, 0), (j0, 0)])
    L.linea("concreto", [(j0, 0), (fin, 0)])
    L.linea("concreto", [(0, H + 0.20), (fin, H + 0.20)], segmentado=True)
    L.rotura_h(0, fin, top)
    L.rotura_h(0, fin, bot)
    L.rotura_v(fin, bot, top)
    L.achurar("junta", [(j0, 0), (a0, 0), (a0, yt), (fin, yt), (fin, H), (j0, H)])
    L.linea("concreto", [(a0, 0), (a0, yt), (fin, yt)])
    for x in (a1, b0, b1):
        L.linea("concreto", [(x, 0), (x, yt)])
    # Refuerzo del muro cada dos hiladas
    filas = [0.30 + 0.20 * i for i in range(11)]
    for y in filas:
        L.acero([(a1 - 0.125, y - 0.10), (a1 - 0.125, y), (a1 + 0.40, y)])
        L.acero([(b0 - 0.40, y), (b1 + 0.40, y)])
    xc = b1 + 0.44
    L.linea("rotulos", [(xc, filas[0]), (xc, filas[-1])], rol="guia")
    for y in filas:
        L.circulo(xc, y, 0.018)
    # Columnetas: arranques de 50 cm, barras, estribos y el pasador que las une arriba
    for x0 in (a0, b0):
        x1 = x0 + cw
        xm = (x0 + x1) / 2
        for s, xb in ((1, x0 + 0.04), (-1, x1 - 0.04)):
            L.acero([(xb, 0.02), (xb, yt - 0.06), (xb + s * 0.09, yt - 0.06)])
            xd = xb + s * 0.024
            L.acero([(xb, -0.50), (xb, -0.03), (xd, 0.05), (xd, 0.50)])
            L.acero([(xb, -0.17), (xb - s * 0.25, -0.17)])
        L.estribos_h(espaciar(0.05, 0.45, 0.10) + espaciar(0.65, 2.25, 0.20) + [2.35, 2.45], x0 + 0.04, x1 - 0.04)
        L.acero([(xm, H + 0.17), (xm, yt - 0.40)])                 # DET. 1: corre en un tubo embebido en la viga
        L.linea("concreto", [(xm - 0.022, H), (xm - 0.022, H + 0.20), (xm + 0.022, H + 0.20), (xm + 0.022, H)])
    am, bm = (a0 + a1) / 2, (b0 + b1) / 2
    # Cotas (dentro del muro, con su lugar libre de ladrillo)
    yc = 1.76
    huecos = [_hueco(".40", (a1 + a1 + 0.40) / 2, yc + 0.03), _hueco(".40", b0 - 0.20, yc + 0.03), _hueco(".40", b1 + 0.20, yc + 0.03),
              _hueco(".50", b0 - 0.38 + 0.035, 0.15, True)]
    L.cota_h(a1, a1 + 0.40, yc, yc - 0.1, ".40")
    L.cota_h(b0 - 0.40, b0, yc, yc - 0.1, ".40")
    L.cota_h(b1, b1 + 0.40, yc, yc - 0.1, ".40")
    L.cota_h(a1 - 0.125, a1, yc, yc - 0.1, " ")
    L.linea("cotas", [(a1 - 0.125, yc), (0.27, yc)], rol="guia")
    L.texto(".125", 0.25, yc - HT / 2, "der", "texto_cotas")
    L.cota_v(filas[4] - 0.10, filas[4], 0.17, 0.25, ".10")
    L.cota_v(0, 0.50, b0 - 0.38, b0, " ")
    L.texto(".50", b0 - 0.38 + 0.035, 0.15, "centro", "texto_cotas", giro=90)
    L.cota_v(-0.50, 0, b0 - 0.38, b0, ".50")
    L.cota_h(am, bm, H + 0.27, H + 0.1, "2.50 m máx.")
    L.cota_corta(yt, H, 0.05, '1/2"', vertical=True)
    L.cota_h(b1 - 0.04, b1 + 0.21, bot - 0.16, bot, ".25", arriba=False)
    L.cota_v(0, H, fin + 0.17, fin, "H <= 2.60 m")
    for x0, x1 in ((a1, b0), (b1, fin)):
        L.aparejo(box(x0, 0, x1, yt), 0.0, _soga(a1), HILADA, huecos=huecos)
    # Rótulos
    L.circulo(am, yt - 0.09, 0.15)
    L.llamada(-0.20, H + 0.28, ["Ver DET. 1"], [(am - 0.106, yt - 0.09 + 0.106)], "izq", marca="")
    L.llamada(-0.20, 2.10, ["VER DETALLE", "DE JUNTA"], [(j0 + e / 2, 1.45)], "izq")
    L.llamada(-0.20, 1.02, ["COLUMNETA"], [(a0 + 0.08, 0.60)], "izq")
    xd = fin + 0.42
    L.llamada(xd, H + 0.42, ["POLIESTIRENO", "EXPANDIDO"], [(fin - 0.14, H - e / 2)], "der")
    L.llamada(xd, 1.86, ["2Ø6mm", "c/2 hiladas"], [(xc, 1.60)], "der", marca="")
    L.llamada(xd, 0.92, ["COLUMNETA"], [(b0 + 0.12, 0.58)], "der")
    L.llamada(xd, -0.22, ["EN CASO DE LOSA"], [(b1 + 0.10, -0.17)], "der")
    L.llamada(xd, -0.46, ["EN CASO DE VIGA"], [(b1 - 0.04, -0.34)], "der")
    L.llamada(1.25, -0.24, ["MURO TABIQUE", "DE ALBAÑILERÍA"], [(1.52, 0.42)], "izq")
    L.texto("VIGA O LOSA", 1.95, -0.33, "centro")
    L.texto("VIGA O LOSA", b1 + 0.34, H + 0.31, "centro")
    L.titulo(fin / 2, bot - 0.46, ["DETALLE DE INDEPENDIZACIÓN DE TABIQUES"])
    L.titulo(fin / 2, bot - 0.63, ["H <= 2.60 m"], "S/E", "subtitulo")
    _det1(L, fin + 2.75, 1.70)
    return L


def _det1(L: Lienzo, x: float, y: float) -> None:
    """DET. 1, 2.5 veces la elevación: el pasador fijo en la columneta corre dentro del tubo de la viga, que puede bajar sin
    cargar el tabique. (x, y): eje de la columneta y fondo de la viga."""
    k = 2.5
    e, ev, c, muro, col = 0.0127 * k, 0.025 * k, 0.10 * k, 0.20 * k, 0.12 * k
    x0, x1 = x - c, x + c                                          # caras de la columneta
    xi, xf = x0 - ev - col, x1 + muro
    yb, yv, yt = y - 0.52 * k, y + 0.30 * k, y - e
    L.achurar("junta", [(x0 - ev, yb), (x0, yb), (x0, yt), (xf, yt), (xf, y), (x0 - ev, y)])
    L.linea("concreto", [(x0 - ev, yb), (x0 - ev, y), (xf, y)])
    L.linea("concreto", [(x0, yb), (x0, yt), (xf, yt)])
    L.linea("concreto", [(x1, yb), (x1, yt)])
    L.rotura_h(xi, xf, yb)
    L.rotura_h(xi, xf, yv)
    for q in (xi, xf):
        L.rotura_v(q, yb, yv)
    r = 0.035 * k
    for s, xb in ((1, x0 + r), (-1, x1 - r)):
        yq = yt - 0.035 * k - (0.030 if s < 0 else 0.0)
        L.acero([(xb, yb), (xb, yq), (xb + s * 0.09 * k, yq)])
    L.estribos_h([yt - d * k for d in (0.10, 0.20, 0.30, 0.40, 0.48)], x0 + r, x1 - r)
    # Pasador y tubo, a su diámetro
    d, t = 0.0159 * k / 2, 0.0254 * k / 2
    L.linea("concreto", [(x - t, y), (x - t, y + 0.20 * k), (x + t, y + 0.20 * k), (x + t, y)])
    pas = rect(x - d, yt - 0.40 * k, x + d, y + 0.17 * k)
    L.achurar("acero", pas)
    L.linea("acero", pas, cerrado=True, rol="barra")
    # Medidas, a la derecha
    xq = xf + 0.24
    ys = [yt - 0.40 * k, yt, y, y + 0.17 * k, y + 0.20 * k]
    L.linea("cotas", [(xq, ys[0]), (xq, ys[-1] + 0.05)])
    for q in ys:
        L.linea("cotas", [(xq - 0.05, q), (xq + 0.03, q)], rol="guia")
        L.marca(xq, q)
    for q, tx in (((ys[0] + ys[1]) / 2, ".40"), ((ys[1] + ys[2]) / 2, '1/2"'), ((ys[2] + ys[3]) / 2, ".17"), ((ys[3] + ys[4]) / 2, ".03")):
        L.texto(tx, xq + 0.055, q - HT / 2, capa="texto_cotas")
    L.aparejo(box(x1, yb, xf, yt), yb, lambda i: x1 + (0.125 * k if i % 2 else 0.0), HILADA * k, 0.25 * k)
    L.texto("VIGA O LOSA", (xi + x - t) / 2, y + 0.24 * k, "centro")
    L.llamada(xi - 0.20, y + 0.13 * k, ['TUBO Ø1"'], [(x - t, y + 0.10 * k)], "izq")
    L.llamada(xi - 0.20, y - 0.07 * k, ["POLIESTIRENO", "EXPANDIDO"], [(x0 - ev / 2, y - 0.12 * k)], "izq")
    L.llamada(xi - 0.20, y - 0.23 * k, ['PASADOR Ø5/8"'], [(x - d, y - 0.27 * k)], "izq")
    L.llamada(xi - 0.20, y - 0.40 * k, ["COLUMNETA"], [(x0 + 0.05, y - 0.445 * k)], "izq")
    L.titulo((xi + xf) / 2, yb - 0.24, ["DET. 1"], "S/E")


def junta() -> Lienzo:
    """Junta del tabique con la estructura, en planta. Dibujada 2.5 veces: sin escala."""
    L = Lienzo("Detalle de junta")
    k = 2.5
    cx, cy, w, e, se, lar = 0.14 * k, 0.24 * k, 0.13 * k, 0.022 * k, 0.0125 * k, 0.28 * k
    col = rect(-cx, -cy, cx, cy)
    L.achurar("vigaCortada", col)
    L.linea("concreto", col, cerrado=True)
    t = w / 2
    for s in (-1, 1):
        x0, x1, x2 = s * cx, s * (cx + e), s * (cx + e + lar)
        muro = rect(min(x1, x2), -t, max(x1, x2), t)
        L.achurar("ladrilloCortado", muro)
        L.linea("albanileria", [(x2, t), (x1, t), (x1, -t), (x2, -t)])
        L.rotura_v(x2, -t, t, "albanileria")
        a, b = sorted((x0, x1))
        L.achurar("junta", rect(a, -t + se, b, t - se))
        for u in (-1, 1):
            y0, y1 = sorted((u * t, u * (t - se)))
            L.achurar("sello", rect(a, y0, b, y1))
            L.linea("concreto", [(a, u * (t - se)), (b, u * (t - se))])
            L.linea("concreto", [(a, u * t), (b, u * t)])
        L.cota_corta(a, b, cy + 0.10, "")
        L.texto("e", (a + b) / 2, cy + 0.185, "centro", "texto_cotas")
        for y0, y1 in ((t - se, t), (-t, -t + se)):                # los sellos, acotados sobre el muro
            xq = s * (cx + e + 0.20)
            for y in (y0, y1):
                L.linea("cotas", [(x1, y), (xq + s * 0.03, y)], rol="guia")
    xf = cx + e + lar
    L.cota_v(-t, t, xf + 0.17, xf, " ")
    L.texto(">= .125", xf + 0.24, -HT / 2, capa="texto_cotas")
    for y0, y1, yt in ((t - se, t, t + 0.13), (-t, -t + se, -t - 0.13)):
        for s in (-1, 1):
            xq = s * (cx + e + 0.20)
            lado = 1 if yt > 0 else -1
            L.linea("cotas", [(xq, y0 - 0.03 if lado > 0 else y1 + 0.03), (xq, yt - lado * 0.02)])
            L.marca(xq, y0)
            L.marca(xq, y1)
            L.texto("12.5 mm", xq + s * 0.03, yt - HT / 2 + lado * 0.015, "izq" if s > 0 else "der", "texto_cotas")
    ya = cy + 0.16
    L.llamada(cx + e + 0.36, ya, ["SELLO ELASTOMÉRICO", "DE POLIURETANO"], [(cx + e * 0.5, t - se * 0.4)], "der")
    L.llamada(-cx - e - 0.36, ya, ["SELLO ELASTOMÉRICO", "DE POLIURETANO"], [(-cx - e * 0.5, t - se * 0.4)], "izq")
    L.llamada(cx + e + 0.36, -ya + 0.05, ["SELLO ELASTOMÉRICO", "DE POLIURETANO"], [(cx + e * 0.5, -t + se * 0.4)], "der")
    L.llamada(-cx - e - 0.36, -ya + 0.05, ["POLIESTIRENO", "EXPANDIDO"], [(-cx - e * 0.5, -t * 0.45)], "izq")
    L.llamada(0.16, cy + 0.38, ["COLUMNA, PLACA", "O VIGA"], [(0.06, cy)], "der")
    _, yb, _, _ = L.tabla_simple(-0.77, -cy - 0.34, (1.06, 0.48), ("JUNTA", "e"),
                                 (("H <= 2.50 m", '3/4"'), ("2.50 m < H <= 3.50 m", '1"'), ("3.50 m < H <= 4.50 m", '1 3/8"')))
    L.titulo(0.0, yb - 0.20, ["DETALLE DE JUNTA"], "S/E")
    return L


def muro_portante() -> Lienzo:
    L = Lienzo("Muro portante de albañilería")
    H, xc, fin, top, bot = 2.60, 0.30, 3.70, 3.02, -0.62
    L.linea("concreto", [(0, bot), (0, top)])
    L.linea("concreto", [(0, 0), (fin, 0)])
    L.linea("concreto", [(xc, 0), (xc, H), (fin, H)])
    L.linea("concreto", [(0, H + 0.20), (fin, H + 0.20)], segmentado=True)
    L.rotura_h(0, fin, top)
    L.rotura_h(0, fin, bot)
    L.rotura_v(0, bot, top)
    L.trazos.pop(0)                                                # el borde izquierdo es su misma rotura
    L.rotura_v(fin, bot, top)
    filas = [0.30 + 0.20 * i for i in range(11)]
    for y in filas:
        L.acero([(xc - 0.15, y - 0.10), (xc - 0.15, y), (xc + 0.40, y)])
    xq = fin - 0.22
    L.linea("rotulos", [(xq, filas[0]), (xq, filas[-1])], rol="guia")
    for y in filas:
        L.circulo(xq, y, 0.018)
    yc = 1.76
    L.cota_h(xc, xc + 0.40, yc, yc - 0.1, ".40")
    L.cota_v(filas[4] - 0.10, filas[4], -0.17, 0, ".10")
    for y in (filas[4] - 0.10, filas[4]):
        L.linea("cotas", [(-0.10, y), (xc - 0.17, y)], rol="guia")
    L.cota_v(0, H, fin + 0.17, fin, "H <= 2.60 m")
    wt = ancho("c/2 hiladas")
    xt = xq - 0.62
    caja = (xt - wt / 2 - 0.05, 1.47 - 0.075, xt + wt / 2 + 0.05, 1.47 + 0.08)
    L.renglones(["2Ø6mm", "c/2 hiladas"], xt, 1.47)
    L.linea("rotulos", [(caja[2], 1.47), (xq, 1.47)], rol="guia")
    L.aparejo(box(xc, 0, fin, H), 0.0, _soga(xc), HILADA, huecos=[_hueco(".40", xc + 0.20, yc + 0.03), caja])
    L.llamada(1.18, -0.24, ["MURO PORTANTE", "DE ALBAÑILERÍA"], [(1.46, 0.42)], "izq")
    L.texto("VIGA", fin / 2 + 0.10, -0.33, "centro")
    L.texto("VIGA O LOSA", fin / 2, H + 0.30, "centro")
    L.titulo(fin / 2, bot - 0.26, ["DETALLE DE MURO PORTANTE", "DE ALBAÑILERÍA"], "S/E")
    return L


def conexion_dentada() -> Lienzo:
    L = Lienzo("Muro portante - conexión dentada")
    R, c, d = 0.72, 0.25, 0.05
    circ = Point(0, 0).buffer(R, quad_segs=24)
    y0 = -0.80
    n = 16
    for s in (-1, 1):
        borde: List[P2] = []
        for i in range(n):
            x = s * (c / 2 + (d if i % 2 else 0.0))
            borde += [(x, y0 + i * HILADA), (x, y0 + (i + 1) * HILADA)]
        lejos = s * (R + 0.2)
        muro = Polygon([(lejos, y0)] + borde + [(lejos, y0 + n * HILADA)]).intersection(circ)
        L.aparejo(muro, y0, lambda i, s=s: s * (c / 2 + (d if i % 2 else 0.0) + (0.125 if i % 2 else 0.25)), HILADA)
        g = linemerge(LineString(borde).intersection(circ))
        for q in getattr(g, "geoms", [g]):
            L.linea("concreto", list(q.coords))
        xb = s * (c / 2 - 0.035)
        yb = (R * R - xb * xb) ** 0.5
        L.acero([(xb, -yb), (xb, yb)])
    L.estribos_h(espaciar(-0.60, 0.60, 0.20), -c / 2 + 0.035, c / 2 - 0.035)
    L.linea("rotulos", arco(0, 0, R, 0, 356, 4), cerrado=True, rol="simbolo")
    for s in (-1, 1):
        a, b = sorted((s * c / 2, s * (c / 2 + d)))
        yq = R + 0.10
        L.linea("cotas", [(a - 0.045, yq), (b + 0.045, yq)])
        for x in (a, b):
            L.linea("cotas", [(x, yq - 0.14), (x, yq + 0.03)], rol="guia")
            L.marca(x, yq)
        L.texto(".05", (a + b) / 2, yq + 0.075, "centro", "texto_cotas")
    L.llamada(-R - 0.10, -0.34, ["MURO PORTANTE", "DE ALBAÑILERÍA"], [(-0.42, 0.12)], "izq")
    L.titulo(0.0, -R - 0.22, ["DETALLE DE MURO PORTANTE DE", "ALBAÑILERÍA - CONEXIÓN DENTADA"], "S/E")
    return L


def arriostre_columneta() -> Lienzo:
    L = Lienzo("Arriostre vertical en columnetas")
    ci, so, cw, e, d = 0.55, 0.45, 0.20, 0.0254, 0.05              # cimiento, sobrecimiento, columneta, junta 1" y dentado
    col, fin = 0.42, 1.98
    j1 = col + e
    c1 = j1 + cw
    y1, y2 = ci, ci + so
    n = 6
    top = y2 + n * HILADA
    L.linea("concreto", [(0, 0), (0, top)])
    L.linea("concreto", [(col, 0), (col, top)])
    L.achurar("junta", rect(col, 0, j1, top))
    L.linea("concreto", [(j1, 0), (j1, top)])
    L.linea("concreto", [(j1, 0), (fin, 0)])
    L.linea("concreto", [(c1, y1), (fin, y1)])
    L.linea("concreto", [(c1, y2), (fin, y2)])
    L.linea("concreto", [(c1, y1), (c1, y2)])
    L.rotura_h(0, col, top)
    L.rotura_h(0, col, 0)
    L.rotura_v(fin, 0, top)
    r, g = 0.040, 0.25
    x0, x1 = j1 + r, c1 - r
    L.acero([(x0, top), (x0, 0.07 + 0.022), (x0 + g, 0.07 + 0.022)])
    L.acero([(x1, top), (x1, 0.07), (x1 + g, 0.07)])
    L.estribos_h(espaciar(y1 + 0.05, top - 0.05, 0.10), x0, x1)
    # Ladrillos con su mortero de 1 cm, dentados contra la columneta
    borde: List[P2] = []
    for i in range(n):
        y = y2 + i * HILADA
        x = c1 + (d if i % 2 else 0.0)
        borde += [(x, y), (x, y + HILADA)]
        a = x
        while a < fin - 0.03:
            b = min(a + 0.24, fin)
            q = [(a, y + 0.005), (b, y + 0.005), (b, y + 0.095), (a, y + 0.095)]
            if b < fin:
                L.linea("albanileria", q, cerrado=True)
            else:
                L.linea("albanileria", [q[1], q[0], q[3], q[2]])
            a = b + 0.01
    L.linea("concreto", borde)
    # Sobrecimiento y cimiento, con sus textos en su lugar libre
    xs = c1 + 0.16
    t1 = ["SOBRECIMIENTO", "f'c = 140 kgf/cm²", "+ 25% P.M."]
    t2 = ["CIMIENTO", "CONCRETO CICLÓPEO", "f'c = 100 kgf/cm²", '+ 30% P.G. (6" T. máx.)']

    def bloque(ts: Sequence[str], x: float, y: float) -> Caja:
        L.renglones(ts, x, y)
        a, b = max(ancho(t) for t in ts) / 2 + 0.03, len(ts) * 0.825 * HT + 0.02
        return x - a, y - b, x + a, y + b
    xt = (xs + 0.10 + fin) / 2
    h1 = bloque(t1, xt, (y1 + y2) / 2)
    h2 = bloque(t2, xt + 0.02, y1 - 0.20)
    te = "□@ indicado"
    he = (xs - 0.02, (y1 + y2) / 2 - ancho(te) / 2 - 0.02, xs + 0.075, (y1 + y2) / 2 + ancho(te) / 2 + 0.02)
    L.achurar("sobrecimiento", rect(c1, y1, fin, y2), rect(*h1), rect(*he))
    hc = (x0 - 0.02, 0.05, x1 + g + 0.05, 0.05 + 0.24)
    L.achurar("piedra", rect(j1, 0, fin, y1), rect(*h2), rect(*hc))
    L.cota_v(y1, y2, xs, c1, " ")
    L.texto(te, xs + 0.045, (y1 + y2) / 2, "centro", "texto_cotas", giro=90)
    L.cota_h(x1, x1 + g, 0.07 + 0.13, 0.07, ".25")
    yq = top + 0.17
    L.cota_h(j1, c1, yq, top, ".20")
    L.cota_h(c1, c1 + d, yq, top, " ")
    L.texto(".05", c1 + d + 0.05, yq - HT / 2 + 0.03, capa="texto_cotas")
    L.cota_lado(y1, y2, fin + 0.17, fin, ["Según corte"])
    L.cota_lado(0, y1, fin + 0.17, fin, ["Ver detalle de", "cimientos corridos", "para tabiquería"])
    L.texto("COLUMNA", col / 2, top / 2 + 0.10, "centro", giro=90)
    L.llamada(col - 0.16, top + 0.26, ['JUNTA 1"'], [(col + e / 2, top - 0.12)], "izq")
    L.titulo((fin + 0.3) / 2, -0.26, ["DETALLE DE ARRIOSTRE VERTICAL", "EN COLUMNETAS"], "1/25")
    return L


def batea() -> Lienzo:
    """Tabique sobre el terreno: la losa del piso se ensancha hacia abajo, con su acero en forma de batea."""
    L = Lienzo("Batea para tabiquería sobre terreno natural")
    e, p, f, c, w, m, r = 0.10, 0.30, 0.15, 0.25, 0.13, 0.80, 0.035
    yf = -e - p
    perfil = [(-m, -e), (-c, -e), (-f, yf), (f, yf), (c, -e), (m, -e)]
    L.linea("concreto", [(-m, 0), (m, 0)])
    L.linea("concreto", perfil)
    b = 0.12
    L.achurar("terreno", perfil + [(m, -e - b), (c + b, -e - b), (f + b * 0.9, yf - b), (-f - b * 0.9, yf - b), (-c - b, -e - b), (-m, -e - b)])
    for s in (-1, 1):
        L.rotura_v(s * m, -e, 0, d=0.022)
    # La barra sigue la batea y ancla .20 en la losa, a cada lado
    k = (c - f) / p
    xa, xb = c - 0.045, f - 0.045 + k * r
    L.acero([(-xa - 0.20, -r), (-xa, -r), (-xb, yf + r), (xb, yf + r), (xa, -r), (xa + 0.20, -r)])
    for s in (-1, 1):
        L.barra(s * (xb - 0.022), yf + r + 0.014, 0.010)
    top = 0.60
    muro = rect(-w / 2, 0, w / 2, top)
    L.achurar("ladrilloCortado", muro)
    for s in (-1, 1):
        L.linea("albanileria", [(s * w / 2, 0), (s * w / 2, top)])
    L.rotura_h(-w / 2, w / 2, top, "albanileria", d=0.025)
    L.cota_h(-w / 2, w / 2, top + 0.17, top, ".10 o .15")
    for s in (-1, 1):
        a, q = sorted((s * xa, s * (xa + 0.20)))
        L.cota_h(a, q, 0.17, 0, ".20")
    x = m + 0.17
    L.cota_v(-e, 0, x, m, ".10")
    L.cota_v(yf, -e, x, m, ".30")
    y = yf - b - 0.16
    L.cota_h(-c, -f, y, yf - b, ".10", arriba=False)
    L.cota_h(-f, f, y, yf - b, ".30", arriba=False)
    L.cota_h(f, c, y, yf - b, ".10", arriba=False)
    L.llamada(0.62, 0.46, ['Ø3/8" @.30'], [(xa + 0.15, -r)], "der")
    L.llamada(0.62, yf - 0.03, ['2Ø3/8"'], [(xb - 0.022, yf + r + 0.014)], "der")
    L.llamada(-0.62, yf - 0.03, ["TERRENO", "COMPACTADO"], [(-c - 0.03, -e - 0.09)], "izq")
    L.titulo(0.0, y - 0.26, ["DETALLE DE BATEA PARA TABIQUERÍA", "SOBRE TERRENO NATURAL"], "1/25")
    return L


def _marca_corte(L: Lienzo, p: P2, q: P2, letra: str, hacia: P2) -> None:
    """Marca de corte de p a q: un trazo por fuera de cada cara, la flecha hacia donde se mira y su letra."""
    d = ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2) ** 0.5
    ux, uy = (q[0] - p[0]) / d, (q[1] - p[1]) / d
    for (x, y), s in ((p, -1), (q, 1)):
        a = (x + s * ux * 0.10, y + s * uy * 0.10)
        L.linea("rotulos", [(x + s * ux * 0.015, y + s * uy * 0.015), a, (a[0] + hacia[0] * 0.09, a[1] + hacia[1] * 0.09)], rol="guia")
        L.punta((a[0] + hacia[0] * 0.11, a[1] + hacia[1] * 0.11), a)
        L.texto(letra, a[0] + hacia[0] * 0.05 + s * ux * 0.055, a[1] + hacia[1] * 0.05 + s * uy * 0.055, "centro")


def arriostres() -> Lienzo:
    """Tabiques con columnas de confinamiento y solera intermedia, separados de la estructura con tecnopor."""
    L = Lienzo("Arriostres de tabiques con solera")
    H, e, cw, r = 3.00, 0.0254, 0.25, 0.040
    ce = 0.30                                                      # columna estructural
    a0 = ce + e
    a1 = a0 + cw
    b0 = a1 + 2.60
    b1 = b0 + cw
    fin, top = b1 + 1.30, H + 0.36
    s0, s1 = 1.40, 1.60                                            # solera
    yt = H - e
    L.linea("concreto", [(0, 0), (0, H), (-0.20, H)])
    L.linea("concreto", [(-0.20, top), (fin, top)])
    L.linea("concreto", [(0, 0), (fin, 0)])
    L.linea("concreto", [(ce, 0), (ce, H), (fin, H)])
    L.rotura_v(-0.20, H, top)
    L.rotura_v(fin, 0, top)
    L.achurar("junta", [(ce, 0), (a0, 0), (a0, yt), (fin, yt), (fin, H), (ce, H)])
    L.linea("concreto", [(a0, 0), (a0, yt), (fin, yt)])
    for x0, x1 in ((a1, b0), (b1, fin)):
        L.linea("concreto", [(x0, 0), (x0, s0), (x1, s0)] + ([(x1, 0)] if x1 < fin else []))
        L.linea("concreto", [(x0, yt), (x0, s1), (x1, s1)] + ([(x1, yt)] if x1 < fin else []))
    nombre = "COLUMNA DE CONFINAMIENTO"
    yn, mn = s0 / 2, ancho(nombre) / 2 + 0.05
    for x0 in (a0, b0):
        x1, xm = x0 + cw, x0 + cw / 2
        for s, xb in ((1, x0 + r), (-1, x1 - r)):
            yq = yt - r - (0.022 if s < 0 else 0.0)
            L.acero([(xb, 0), (xb, yq), (xb + s * 0.12, yq)])
        ys = [y for y in [0.05, 0.15, 0.25] + espaciar(0.45, 2.45, 0.20) + [2.70, 2.80, 2.90] if abs(y - yn) > mn and not s0 - 0.02 < y < s1 + 0.02]
        L.estribos_h(ys, x0 + r, x1 - r)
        L.texto(nombre, xm, yn, "centro", giro=90)
        # Pasador de 5/8" que corre dentro de un tubo embebido en la viga
        L.linea("concreto", [(xm - 0.022, H), (xm - 0.022, H + 0.20), (xm + 0.022, H + 0.20), (xm + 0.022, H)])
        L.acero([(xm, H + 0.17), (xm, yt - 0.40)])
    L.texto("COLUMNA ESTRUCTURAL", ce / 2, 0.95, "centro", giro=90)
    for y, g in ((s1 - r, -0.09), (s0 + r, 0.0)):
        L.acero(([(a0 + r + 0.024, y + g)] if g else []) + [(a0 + r + 0.024, y), (fin, y)])
    L.texto("SOLERA", (a1 + b0) / 2 - 0.45, (s0 + s1) / 2, "centro")
    L.texto("VIGA", (a1 + b0) / 2, H + 0.18, "centro")
    # Medidas del pasador, junto a la primera columna
    xq = a1 + 0.16
    ys2 = [yt - 0.40, yt, H, H + 0.17, H + 0.20]
    L.linea("cotas", [(xq, ys2[0]), (xq, ys2[-1] + 0.05)])
    for y in ys2:
        L.linea("cotas", [(xq - 0.05, y), (xq + 0.03, y)], rol="guia")
        L.marca(xq, y)
    for y, t in ((yt - 0.20, ".40"), (yt - 0.048, ".02"), (H + 0.085, ".17"), (H + 0.205, ".03")):
        L.texto(t, xq + 0.055, y - HT / 2, capa="texto_cotas")
    ym = 0.62
    L.cota_h(a1, b0, ym, 0, " ")
    L.renglones(["MÁXIMO 4.00 m PARA e = .25", "MÁXIMO 3.00 m PARA e = .15"], (a1 + b0) / 2, ym + 0.10)
    _marca_corte(L, ((a1 + b0) / 2 + 0.35, s0), ((a1 + b0) / 2 + 0.35, s1), "X", (1.0, 0.0))
    _marca_corte(L, (b0, 2.20), (b1, 2.20), "Y", (0.0, -1.0))
    L.llamada((a1 + b0) / 2 - 0.55, top + 0.18, ['TECNOPOR e = 1"'], [((a1 + b0) / 2 - 0.75, H - e / 2)], "der")
    L.llamada(b0 - 0.16, top + 0.18, ['PASADOR Ø5/8"'], [(b0 + cw / 2, H + 0.09)], "izq")
    L.llamada(b1 + 0.16, top + 0.18, ['TUBO Ø1"'], [(b0 + cw / 2 + 0.022, H + 0.15)], "der")
    L.llamada(-0.42, 1.92, ['TECNOPOR', 'e = 1"'], [(ce + e / 2, 1.70)], "izq")
    for x0, x1 in ((a1, b0), (b1, fin)):
        for y0, y1 in ((0.0, s0), (s1, yt)):
            z = L.libre_de_textos(box(x0, y0, x1, y1), 0.022)
            L.aparejo(z, y0, _soga(a1), HILADA)
    y = L.parrafo("Todos los tabiques estarán separados de la estructura, tanto en el extremo superior como en los laterales. Colocar una solera cada 3 m.",
                  0.0, -0.14, fin)
    L.titulo(fin / 2, y - 0.12, ["ARRIOSTRES DE TABIQUES CON SOLERA"], "S/E")
    # Cortes
    xs = fin + 1.05
    arm = ['4Ø3/8"', "1□Ø6mm: 1@.05,2@.10,", "rto@.20 c/ext."]
    k = 2.0                                                        # los cortes, al doble: no están a escala
    L.seccion(xs - 0.065 * k, 2.20, 0.13 * k, 0.20 * k, arm, "CORTE X-X", k)
    L.cota_h(xs - 0.065 * k, xs + 0.065 * k, 2.20 + 0.20 * k + 0.14, 2.20 + 0.20 * k, ".13")
    L.cota_v(2.20, 2.20 + 0.20 * k, xs + 0.065 * k + 0.14, xs + 0.065 * k, ".20")
    y0, c, h, m = 0.80, 0.125 * k, 0.13 * k, 0.25 * k
    L.seccion(xs - c, y0, 2 * c, h, arm + ["LLENAR LAS COLUMNAS ENTRE", "MUROS DENTADOS"], "CORTE Y-Y", k)
    for s in (-1, 1):
        a, b = sorted((s * c, s * m))
        L.achurar("ladrilloCortado", rect(xs + a, y0, xs + b, y0 + h))
        for q in (y0, y0 + h):
            L.linea("albanileria", [(xs + a, q), (xs + b, q)])
        L.rotura_v(xs + s * m, y0, y0 + h, "albanileria", d=0.022)
    L.cota_h(xs - c, xs + c, y0 + h + 0.14, y0 + h, ".25")
    L.cota_v(y0, y0 + h, xs + m + 0.14, xs + m, ".13")
    return L


def cerco() -> Lienzo:
    L = Lienzo("Cerco perimétrico")
    c, luz, so, ci, sb, H, hs, r = 0.25, 3.24, 0.10, 0.60, 0.45, 2.40, 0.20, 0.040
    a1 = c
    b0 = a1 + luz
    b1 = b0 + c
    fin = b1 + 1.75
    y1, y2 = ci, ci + sb
    y3 = y2 + H
    top = y3 + hs
    n, hn = 0.22, 0.40                                             # el cimiento se abre junto a cada columna
    L.linea("concreto", [(fin, top), (0, top), (0, -so), (fin, -so)])
    L.linea("concreto", [(0, 0), (fin, 0)])
    L.linea("concreto", [(a1 + n, 0), (a1 + n, hn), (a1, hn), (a1, y3), (b0, y3), (b0, hn), (b0 - n, hn), (b0 - n, 0)])
    L.linea("concreto", [(b1 + n, 0), (b1 + n, hn), (b1, hn), (b1, y3), (fin, y3)])
    for x0, x1 in ((a1, b0), (b1, fin)):
        for y in (y1, y2):
            L.linea("concreto", [(x0, y), (x1, y)])
    L.rotura_v(fin, -so, top)
    L.achurar("solado", rect(0, -so, fin, 0))
    # Columnas: patas en la base, y arriba anclan en la solera
    yb = 0.07
    for x0, lados in ((0.0, (1, 1)), (b0, (-1, 1))):
        for k, (xb, s) in enumerate(zip((x0 + r, x0 + c - r), lados)):
            yp, yq = yb + 0.022 * k, top - 0.065 - 0.022 * k
            st = s if x0 else 1
            L.acero([(xb + s * 0.20, yp), (xb, yp), (xb, yq), (xb + st * 0.20, yq)])
        for x in ([x0 + 0.07, x0 + 0.20, x0 + 0.36] if not x0 else [x0 - 0.10, x0 + 0.03, x0 + c - 0.03, x0 + c + 0.10]):
            L.barra(x, yb - 0.014, 0.008)
        conf = [0.05 + 0.10 * i for i in range(6)]
        L.estribos_h(espaciar(0.17, y2 - 0.08, 0.20) + [y2 + d for d in conf] + espaciar(y2 + 0.55, y3 - 0.55, 0.20)[1:-1] + [y3 - d for d in conf],
                     x0 + r, x0 + c - r)
    # Viga solera
    for y, g in ((top - r, -0.13), (y3 + r, 0.0)):
        L.acero(([(r + 0.024, y + g)] if g else []) + [(r + 0.024, y), (fin, y)])
    conf = [0.05 + 0.10 * i for i in range(6)]
    L.estribos_v([a1 + d for d in conf] + espaciar(a1 + 0.55, b0 - 0.55, 0.20)[1:-1] + [b0 - d for d in conf]
                 + [b1 + d for d in conf] + espaciar(b1 + 0.55, fin - 0.10, 0.20)[1:], y3 + r, top - r)
    # Refuerzo horizontal del muro
    filas = [y2 + 0.20 + 0.40 * i for i in range(6)]
    for y in filas:
        L.acero([(r + 0.024, y - 0.15), (r + 0.024, y), (a1 + 0.50, y)])
        L.acero([(b0 - 0.50, y), (b1 + 0.50, y)])
        L.cota_v(y - 0.15, y, -0.17, 0, ".15")
    yc = filas[4] + 0.12
    for a, b in ((a1, a1 + 0.50), (b0 - 0.50, b0), (b1, b1 + 0.50)):
        L.cota_h(a, b, yc, filas[4], ".50")
        L.texto('2Ø3/8"', (a + b) / 2, filas[3] + 0.055, "centro")
    est = ["Distribución de estribos", "Ø6mm: 1@.05,5@.10,", "rto@.20 c/ext. (típico)"]
    ye = y2 + 0.98
    for x in (a1 + 0.72, b0 - 0.95, b1 + 0.72):
        for i, t in enumerate(est):
            L.texto(t, x + i * 1.75 * HT, ye, "centro", giro=90)
        L.flecha((x + 0.21, ye - 0.46), (x + 0.21, ye + 0.46))
    xm = (a1 + b0) / 2
    L.texto("MURO DE LADRILLO K-K", xm, y2 + 0.45, "centro")
    for x in (xm, b1 + 1.05):
        L.texto("SOBRECIMIENTO", x, y1 + sb / 2, "centro")
        L.texto("CIMIENTO CORRIDO", x, ci / 2, "centro")
    # Rótulos y cotas de la solera
    yl = top + 0.17
    ts = "Estribos Ø6mm: 1@.05,5@.10,rto@.20 c/ext."
    L.texto(ts, xm, top + 0.32, "centro")
    L.texto("Estribos Ø6mm:", b1 + 1.10, top + 0.40, "centro")
    L.texto("1@.05,5@.10,rto@.20 c/ext.", b1 + 1.10, top + 0.32, "centro")
    for x in (a1 + 0.62, b0 - 0.95, b1 + 0.40):
        L.llamada(x, yl, ['2Ø3/8"'], [(x + 0.18, top - r)], "izq")
    for x in (a1 + 0.95, b0 - 0.88, b1 + 0.86):
        L.llamada(x, y3 - 0.10, ['2Ø3/8"'], [(x + 0.20, y3 + r)], "izq")
    _marca_corte(L, (xm + 0.06, y3), (xm + 0.06, top), "1", (1.0, 0.0))
    y = top + 0.60
    for a, b, t in ((0, a1, ".25"), (a1, b0, "3.24"), (b0, b1, ".25"), (b1, fin, "CORTE")):
        L.cota_h(a, b, y, top, t)
    x = fin + 0.20
    for a, b, t in ((-so, 0, ".10"), (0, y1, ".60"), (y1, y2, ".45"), (y2, y3, "2.40"), (y3, top, ".20")):
        L.cota_v(a, b, x, fin, t)
    L.llamada(-0.42, -0.16, ["SOLADO", "e = 10 cm"], [(0.0, -so / 2)], "izq")
    L.llamada(b1 + 0.42, -0.30, ["ESTRIBOS DE", "MONTAJE @.20"], [(b1 - r, 0.77)], "der")
    # Ladrillo, sobrecimiento y cimiento, sin cruzar los textos
    for x0, x1 in ((a1, b0), (b1, fin)):
        z = L.libre_de_textos(box(x0, y2, x1, y3), 0.022)
        L.aparejo(z, y2, _soga(a1), HILADA)
        L.achurar_libre("sobrecimiento", box(x0, y1, x1, y2))
        zc = box(x0, 0, x1, ci).difference(box(x0, 0, x0 + n, hn))
        if x1 == b0:
            zc = zc.difference(box(b0 - n, 0, b0, hn))
        L.achurar_libre("piedra", zc)
    for a, b in ((c - r, c - r + 0.20), (b0 + r - 0.20, b0 + r), (b1 - r, b1 - r + 0.20)):
        L.cota_h(a, b, 0.24, yb, ".20")
    # Cortes
    arm = ['4Ø3/8"', "1□Ø6mm: 1@.05,5@.10,", "rto@.20 c/ext."]
    for xs, b, h, t in ((xm - 0.85, 0.25, 0.25, "COLUMNA DE CERCO"), (xm + 0.75, 0.15, 0.20, "CORTE 1-1: VIGA SOLERA")):
        y0 = -0.92
        L.seccion(xs - b / 2, y0, b, h, arm, t)
        L.cota_h(xs - b / 2, xs + b / 2, y0 + h + 0.12, y0 + h, f"{b:.2f}"[1:])
        L.cota_v(y0, y0 + h, xs + b / 2 + 0.14, xs + b / 2, f"{h:.2f}"[1:])
    L.titulo(fin / 2, -1.58, ["DETALLE DE CERCO PERIMÉTRICO"], "1/25")
    return L
