# -*- coding: utf-8 -*-
"""Anclaje del acero en su apoyo: vigas chatas y peraltadas, vigas de cimentación y columnas en el cimiento corrido."""
from __future__ import annotations

from typing import List, Sequence, Tuple

from .lienzo import HT, Caja, Lienzo, P2, espaciar, rect


def _tabla_e(L: Lienzo, x: float, y: float, titulo: str, filas: Sequence[Tuple[str, str]]) -> None:
    _, yb, x1, _ = L.tabla_simple(x, y, (0.42, 0.42), ("Ø", titulo), filas)
    L.texto("* SALVO INDICADO", (x + x1) / 2, yb - 0.11, "centro")


def _extremo(L: Lienzo, x0: float, y0: float, largo: float, h: float, col: float, r: float, g: float, baja: float,
             sube: float = 0.0) -> Tuple[float, float]:
    """Extremo de una viga que llega a su columna: concreto con sus roturas, barras con gancho de largo g y estribos
    confinados desde la cara. (x0, y0): la esquina inferior izquierda; ``baja`` y ``sube``: lo que sigue la columna.
    Devuelve las x de los dos ganchos (el de la barra inferior y el de la superior)."""
    x1, xc = x0 + largo, x0 + largo - col
    izq: List[P2] = [(x0, y0 + h)] + ([(xc, y0 + h), (xc, y0 + h + sube)] if sube else [])
    der: List[P2] = [(x1, y0 + h + sube), (x1, y0 - baja)]
    if sube:
        L.linea("concreto", izq)
        L.linea("concreto", der)
        L.rotura_h(xc, x1, y0 + h + sube)
    else:
        L.linea("concreto", izq + der)
    if baja:
        L.linea("concreto", [(x0, y0), (xc, y0), (xc, y0 - baja)])
        L.rotura_h(xc, x1, y0 - baja)
    else:
        L.linea("concreto", [(x0, y0), (x1, y0)])
    L.rotura_v(x0, y0, y0 + h)
    xs, xi = x1 - r, x1 - r - 0.028
    L.acero([(x0, y0 + h - r), (xs, y0 + h - r), (xs, y0 + h - r - g)])
    L.acero([(x0, y0 + r), (xi, y0 + r), (xi, y0 + r + g)])
    n = min(0.55 * (largo - col), 2 * h)
    L.estribos_v(espaciar(xc - 0.05, xc - n, 0.10) + espaciar(xc - n, x0 + 0.10, 0.18)[1:], y0 + r, y0 + h - r)
    return xi, xs


def vigas() -> Lienzo:
    L = Lienzo("Anclaje típico de vigas")
    # Chata: recubrimiento de 3 cm y gancho de 15 cm
    largo, col = 1.80, 0.40
    y = 0.0
    h, r, g = 0.20, 0.03, 0.15
    xi, xs = _extremo(L, 0.0, y, largo, h, col, r, g, 0.34)
    L.cota_v(y + h - r - g, y + h - r, largo + 0.16, largo, ".15")
    L.cota_v(y + r, y + r + g, xi - 0.20, xi, ".15")
    L.cota_h(xs, largo, y + h + 0.12, y + h, ".03")
    L.texto("CHATAS", 0.55, y - 0.16, "centro", "titulos", "subtitulo", subrayado=True)
    # Peraltada: recubrimiento de 5 cm y gancho e, según el diámetro
    h, r, g = 0.50, 0.05, 0.30
    y = -1.20
    xi, xs = _extremo(L, 0.0, y, largo, h, col, r, g, 0.40)
    L.cota_v(y + h - r - g, y + h - r, largo + 0.16, largo, "e")
    L.cota_v(y + r, y + r + g, xi - 0.20, xi, "e")
    L.cota_h(xs, largo, y + h + 0.12, y + h, ".05")
    L.texto("PERALTADAS", 0.55, y - 0.16, "centro", "titulos", "subtitulo", subrayado=True)
    _tabla_e(L, 2.42, -0.28, "e *", (('3/4"', ".35"), ('5/8"', ".30"), ('1/2"', ".30"), ('3/8"', ".30")))
    L.titulo(1.63, y - 0.68, ["ANCLAJE TÍPICO DE VIGAS"], "S/E")
    return L


def cimentacion() -> Lienzo:
    L = Lienzo("Anclaje de cimentación en placa o columna")
    h, r = 0.60, 0.05
    for x0, col, g, letra, caso in ((1.25, 0.50, 0.40, "e", "CASO 1"), (3.75, 0.28, 0.48, "E", "CASO 2")):
        largo = 1.60
        x1 = x0 + largo
        xi, _ = _extremo(L, x0, 0.0, largo, h, col, r, g, 0.0, 0.40)
        L.cota_v(h - r - g, h - r, x1 + 0.16, x1, letra)
        L.cota_v(r, r + g, xi - 0.16, xi, letra)
        L.cota_v(0, h, x0 - 0.16, x0, "H")
        if letra == "E":                                          # columna o placa angosta: la barra entra menos y dobla más
            L.cota_h(x1 - col, x1, h + 0.40 + 0.15, h + 0.40, "e < .30")
        L.texto(caso, x0 + largo / 2, -0.17, "centro", "titulos", "subtitulo", subrayado=True)
    _tabla_e(L, 0.0, 0.62, "e *", (('1"', ".40"), ('3/4"', ".30"), ('5/8"', ".25")))
    _tabla_e(L, 5.82, 0.62, "E (m) *", (('1"', ".80"), ('3/4"', ".70"), ('5/8"', ".60")))
    L.titulo(3.33, -0.48, ["ANCLAJE DE Ø DE CIMENTACIÓN EN PLACA O COLUMNA"], "1/25")
    return L


def _con_huecos(L: Lienzo, tipo: str, contorno: Sequence[P2], huecos: Sequence[Caja]) -> None:
    """Achurado que deja libre el lugar de sus textos y cotas."""
    L.achurar(tipo, contorno, *[rect(*h) for h in huecos])


def _hiladas(L: Lienzo, xa: float, xb: float, y0: float, n: int, hacia: int) -> None:
    """Muro en aparejo de soga (24 x 9 con junta de 1 cm) entre su corte y la columna, con dientes de 5 cm. ``hacia``: +1 si
    la columna está a la derecha (en xb); -1, a la izquierda (en xa)."""
    p, la, d = 0.10, 0.25, 0.05
    xc, xe = (xb, xa) if hacia > 0 else (xa, xb)
    borde: List[P2] = []
    for i in range(n):
        y = y0 + i * p
        fin = xc - hacia * (d if i % 2 else 0.0)
        borde += [(fin, y), (fin, y + p)]
        if i:                                                     # la junta pasa por el diente que sobresale
            L.linea("albanileria", [(xe, y), (xc, y)])
        x = fin - hacia * (la / 2 if i % 2 else la)
        while (x - xe) * hacia > 0.02:
            L.linea("albanileria", [(x, y), (x, y + p)])
            x -= hacia * la
    L.linea("albanileria", [(xe, y0)] + borde + [(xe, y0 + n * p)])


def columna_en_cimiento() -> Lienzo:
    L = Lienzo("Anclaje de columna en cimiento corrido")
    m, c = 1.02, 0.25                                      # medio ancho del dibujo y ancho de la columna
    ci, var, fp, so = 0.60, 0.30, 0.10, 0.20                       # cimiento, sobrecimiento variable, falso piso y lo que sube el muro
    y1 = ci
    y2, y3 = y1 + var, y1 + var + fp
    y4 = y3 + so                                                   # arranque del muro
    n = 13
    yt = y4 + n * 0.10
    x0, x1 = -c / 2, c / 2
    # Concreto: cimiento, sobrecimiento y falso piso
    L.linea("concreto", [(-m, 0), (m, 0)])
    for y in (y1, y2, y3, y4):
        for a, b in ((-m, x0), (x1, m)):
            L.linea("concreto", [(a, y), (b, y)])
    g, yg = 0.30, 0.11                                             # patas de la columna sobre el fondo
    _con_huecos(L, "piedra", rect(-m, 0, m, y1), [(x0 - g - 0.07, yg - 0.03, x1 + g + 0.07, yg + 0.27)])
    for s in (-1, 1):
        a, b = sorted((s * c / 2, s * m))
        L.achurar("sobrecimiento", rect(a, y1, b, y2))
        L.achurar("falsoPiso", rect(a, y2, b, y3))
        L.texto("N.F.P.", s * (m + c / 2) / 2, y3 + 0.055, "centro")
    # Columna con sus dientes, muro y alambres
    L.linea("concreto", [(x0, y1), (x0, y4)])
    L.linea("concreto", [(x1, y1), (x1, y4)])
    _hiladas(L, -m, x0, y4, n, 1)
    _hiladas(L, x1, m, y4, n, -1)
    for s in (-1, 1):
        L.rotura_v(s * m, 0, yt)
    L.rotura_h(-m, m, yt)
    r = 0.035
    for s in (-1, 1):
        L.acero([(s * (c / 2 - r), yt), (s * (c / 2 - r), yg), (s * (c / 2 - r + g), yg)])
    ya = [y4 + 0.10 * k for k in range(3, n, 3)]                    # cada 3 hiladas
    for y in ya:
        L.acero([(x0 - 0.50, y), (x1 + 0.50, y)])
    # Estribos: @.10 en el sobrecimiento; desde el muro 1@.05, 5@.10 y el resto según cuadro
    conf = y4 + 0.05
    ys = espaciar(y1 + 0.05, y4 - 0.05, 0.10) + [conf] + [conf + 0.10 * k for k in range(1, 6)]
    fin = conf + 0.50
    ys += [fin + 0.20 * k for k in range(1, 4) if fin + 0.20 * k < yt - 0.06]
    L.estribos_h(ys, x0 + r, x1 - r)
    # Cotas
    xi = -m - 0.17
    L.cota_v(y1, y2, xi, -m, "VAR")
    L.cota_v(y2, y3, xi, -m, ".10")
    L.cota_v(y3, y4, xi, -m, ".20")
    xd = m + 0.17
    L.cota_v(0, y1, xd, m, ".60")
    L.cota_v(y1, y4, xd, m, "@.10")
    L.cota_v(conf, fin, xd, m, "5@.10")
    L.cota_v(fin, yt, xd, m, "Rto. VER CUADRO")
    ym = (y4 + conf) / 2                                           # 5 cm: su rótulo no cabe girado; va al costado
    L.linea("cotas", [(xd, y4), (xd, conf)])
    L.linea("cotas", [(xd + 0.02, ym), (xd + 0.17, ym)], rol="guia")
    L.texto("1@.05", xd + 0.19, ym - HT / 2, "izq", "texto_cotas")
    for s in (-1, 1):
        a, b = sorted((s * (c / 2 - r), s * (c / 2 - r + g)))
        L.cota_h(a, b, yg + 0.14, yg, ".30")
        a, b = sorted((s * c / 2, s * (c / 2 + 0.50)))
        L.cota_h(a, b, yt + 0.17, yt, ".50")
    L.llamada(-m - 0.30, ya[-1] + 0.16, ["2 ALAMBRES N° 8", "CADA 3 HILADAS"], [(x0 - 0.44, ya[-1]), (x0 - 0.44, ya[-2])], "izq")
    L.llamada(-m - 0.42, y1 + 0.02, ["SOBRECIMIENTO"], [(-0.62, y1 + var * 0.45)], "izq")
    L.llamada(-m - 0.42, 0.30, ["CIMIENTO", "CORRIDO"], [(-0.72, 0.30)], "izq")
    L.titulo(0, -0.24, ["ANCLAJE DE COLUMNA", "EN CIMIENTO CORRIDO"], "1/25")
    return L
