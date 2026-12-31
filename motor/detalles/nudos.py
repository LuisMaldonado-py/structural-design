# -*- coding: utf-8 -*-
"""Encuentros: cambios de sección en vigas, columnas y placas, cruce de vigas, columnas que nacen en una viga y columnas en
su zapata."""
from __future__ import annotations

from typing import List

from .lienzo import HT, Lienzo, P2, ancho, espaciar, rect


def cambio_seccion_vigas() -> Lienzo:
    L = Lienzo("Cambio de sección en vigas")
    c, h1, h2, izq, der, m, T, r = 0.40, 0.25, 0.50, 1.05, 1.15, 0.42, 0.66, 0.030
    x0, x1, x2, x3 = 0.0, izq, izq + c, izq + c + der              # punta, caras de la columna y corte
    H = h2
    L.linea("concreto", [(x1, H + m), (x1, H), (x0, H), (x0, H - h1), (x1, H - h1), (x1, -m)])
    L.linea("concreto", [(x2, H + m), (x2, H), (x3, H)])
    L.linea("concreto", [(x2, -m), (x2, 0), (x3, 0)])
    L.rotura_h(x1, x2, H + m)
    L.rotura_h(x1, x2, -m)
    L.rotura_v(x3, 0, H)
    # La superior corre; la inferior de la viga chica pasa L dentro de la grande y la de la grande dobla en la cara
    yi = H - h1 + r
    L.acero([(x3, H - r), (x0 + r, H - r), (x0 + r, H - r - 0.15)])
    L.acero([(x1 + T, yi), (x0 + r + 0.026, yi), (x0 + r + 0.026, yi + 0.15)])
    L.acero([(x3, r), (x1 + 0.05, r), (x1 + 0.05, r + 0.14)])
    L.estribos_v(espaciar(x1 - 0.05, x0 + 0.10, 0.10), yi, H - r)
    L.estribos_v(espaciar(x2 + 0.05, x2 + 0.55, 0.10) + espaciar(x2 + 0.55, x3 - 0.10, 0.18)[1:], r, H - r)
    L.cota_h(x1, x2, H + m + 0.17, H + m, "COLUMNA")
    L.cota_h(x1, x1 + T, yi - 0.065, yi, "L", arriba=False)
    L.tabla_simple(x3 + 0.62, H + 0.14, (0.44, 0.66), ("Ø", "REFUERZO\nL (m)"),
                   (('3/8"', ".45"), ('1/2"', ".60"), ('5/8"', ".75"), ('3/4"', ".90"), ('1"', "1.45")))
    L.titulo((x3 + 1.72) / 2, -m - 0.26, ["DETALLE EN CAMBIOS DE SECCIÓN EN VIGAS"], "S/E")
    return L


def cruce_vigas() -> Lienzo:
    """Estribos de confinamiento a los dos lados del cruce y dos dentro de él, en planta y en elevación."""
    L = Lienzo("Estribos en cruce de vigas")
    b, m, r = 0.30, 1.05, 0.030
    t = b / 2
    q = [0.05, 0.15]
    lejos = [0.35, 0.55, 0.75, 0.95]
    # Planta
    for s in (-1, 1):
        for u in (-1, 1):
            L.linea("concreto", [(s * m, u * t), (s * t, u * t), (s * t, u * m)])
        L.rotura_v(s * m, -t, t)
        L.rotura_h(-t, t, s * m)
    f = t - r
    for u in (-1, 1):
        L.acero([(-m, u * f), (m, u * f)])
        L.acero([(u * f, -m), (u * f, m)])
    for s in (-1, 1):
        L.estribos_v([s * (t + d) for d in q + lejos if t + d < m - 0.06], -f, f)
        L.estribos_h([s * (t + d) for d in q + lejos if t + d < m - 0.06], -f, f)
    for x in (-0.05, 0.05):                                        # los dos del cruce, dobles
        L.estribos_v([x - 0.007, x + 0.007], -f, f)
    e2 = ["1□Ø3/8\":", "1@.05, 1@.10"]
    L.llamada(-t - 0.42, 0.72, e2, [(-t - 0.05, f), (-t - 0.15, f), (-f, t + 0.05), (-f, t + 0.15)], "izq")
    L.llamada(t + 0.36, -0.52, e2, [(t + 0.05, -f), (t + 0.15, -f), (f, -t - 0.05), (f, -t - 0.15)], "der")
    L.llamada(t + 0.24, 0.80, ["2 ESTRIBOS DOBLES"], [(0.05, 0.04)], "der")
    L.llamada(t + 0.62, 0.46, ["VIGA PRINCIPAL"], [(t + 0.45, 0.02)], "der")
    L.llamada(-t - 0.32, -0.42, ["VIGA SECUNDARIA"], [(-0.02, -t - 0.45)], "izq")

    def segun(x: float, y: float, s: int) -> None:
        """«SEGÚN ESPECIFICACIÓN…» con la flecha hacia donde sigue la viga (s = ±1)."""
        w = ancho("SEGÚN ESPECIFICACIÓN EN")
        L.renglones(["SEGÚN ESPECIFICACIÓN EN", "DESARROLLO DE VIGA"], x, y, "izq" if s > 0 else "der")
        L.linea("rotulos", [(x, y - 0.10), (x, y - 0.21)], rol="guia")
        L.flecha((x, y - 0.155), (x + s * w * 0.60, y - 0.155))
    segun(-t - 0.12, -0.82, -1)
    segun(t + 0.12, -0.82, 1)
    L.titulo(0.0, -m - 0.24, ["PLANTA"], "", "subtitulo")
    # Elevación
    X, h, me = 3.75, 0.70, 1.15
    y0 = -h / 2
    L.achurar("vigaCortada", rect(X - t, y0, X + t, y0 + h))
    L.linea("concreto", rect(X - t, y0, X + t, y0 + h), cerrado=True)
    for y in (y0, y0 + h):
        for s in (-1, 1):
            L.linea("concreto", [(X + s * t, y), (X + s * me, y)])
    for s in (-1, 1):
        L.rotura_v(X + s * me, y0, y0 + h)
        L.estribos_v([X + s * (t + d) for d in q + lejos if t + d < me - 0.05], y0 + r, y0 + h - r)
    for y in (y0 + r, y0 + h - r):
        L.acero([(X - me, y), (X + me, y)])
    L.estribos_v([X - 0.05, X + 0.05], y0 + r, y0 + h - r)
    yt = y0 + h
    L.llamada(X - t - 0.42, yt + 0.40, e2, [(X - t - 0.05, yt - 0.10), (X - t - 0.15, yt - 0.10)], "izq")
    L.llamada(X + t + 0.32, yt + 0.52, e2, [(X + t + 0.05, yt - 0.10), (X + t + 0.15, yt - 0.10)], "der")
    L.llamada(X + t + 0.78, yt + 0.24, ["VIGA PRINCIPAL"], [(X + t + 0.45, yt - 0.14)], "der")
    L.llamada(X + 0.16, y0 - 0.42, ["2 ESTRIBOS"], [(X - 0.05, y0 + 0.12), (X + 0.05, y0 + 0.12)], "der")
    segun(X - t - 0.10, y0 - 0.17, -1)
    segun(X + t + 0.30, y0 - 0.17, 1)
    L.titulo(X, -m - 0.24, ["ELEVACIÓN"], "", "subtitulo")
    L.titulo(X / 2, -m - 0.52, ["DETALLE GENERAL DE ESTRIBOS EN CRUCE DE VIGAS"], "S/E")
    return L


def cambio_seccion_columnas() -> Lienzo:
    L = Lienzo("Cambio de sección en columnas y placas")
    hv, alto, vuelo, r = 0.40, 0.95, 0.95, 0.035
    # Retiro de 7.5 cm o más: la barra de abajo dobla en el nudo y la de arriba baja L
    a, b, T = 0.50, 0.33, 0.70
    L.linea("concreto", [(0, -hv - alto), (0, alto)])
    L.linea("concreto", [(b, alto), (b, 0), (a + vuelo, 0)])
    L.linea("concreto", [(a, -hv - alto), (a, -hv), (a + vuelo, -hv)])
    L.rotura_h(0, b, alto)
    L.rotura_h(0, a, -hv - alto)
    L.rotura_v(a + vuelo, -hv, 0)
    L.acero([(r, -hv - alto), (r, alto)])
    L.acero([(b - r, alto), (b - r, -T)])
    L.acero([(a - r, -hv - alto), (a - r, -r), (a - r - 0.32, -r)])
    L.estribos_h(espaciar(0.05, 0.55, 0.10) + [0.70, 0.85], r, b - r)
    L.estribos_h(espaciar(-0.10, -hv + 0.05, 0.12) + espaciar(-hv - 0.05, -hv - 0.55, 0.10) + [-hv - 0.70, -hv - 0.85], r, a - r)
    L.cota_h(b, a, 0.24, 0, " ")
    L.texto("7.5 cm o más", a + 0.05, 0.26, capa="texto_cotas")
    L.linea("cotas", [(b - r, -T), (a + 0.12, -T)], rol="guia")
    L.cota_v(-T, 0, a + 0.17, a, "L")
    # Retiro menor de 7.5 cm: las barras pasan, inclinadas en el alto de la viga
    X, d = a + vuelo + 2.10, 0.055
    c = 0.44
    for s in (-1, 1):
        L.linea("concreto", [(X + s * (c / 2 - d), alto), (X + s * (c / 2 - d), 0), (X + s * (c / 2 + 0.78), 0)])
        L.linea("concreto", [(X + s * c / 2, -hv - alto), (X + s * c / 2, -hv), (X + s * (c / 2 + 0.78), -hv)])
        L.rotura_v(X + s * (c / 2 + 0.78), -hv, 0)
        L.acero([(X + s * (c / 2 - r), -hv - alto), (X + s * (c / 2 - r), -hv), (X + s * (c / 2 - d - r), 0), (X + s * (c / 2 - d - r), alto)])
    L.rotura_h(X - c / 2 + d, X + c / 2 - d, alto)
    L.rotura_h(X - c / 2, X + c / 2, -hv - alto)
    w0, w1 = c / 2 - r, c / 2 - d - r
    L.estribos_h(espaciar(0.05, 0.55, 0.10) + [0.70, 0.85], X - w1, X + w1)
    for y in espaciar(-0.08, -hv + 0.08, 0.12):
        w = w1 + (w0 - w1) * (-y / hv)
        L.estribos_h([y], X - w, X + w)
    L.estribos_h(espaciar(-hv - 0.05, -hv - 0.55, 0.10) + [-hv - 0.70, -hv - 0.85], X - w0, X + w0)
    L.cota_h(X - c / 2, X - c / 2 + d, 0.24, 0, " ")
    L.texto("< 7.5 cm", X - c / 2 - 0.05, 0.26, "der", "texto_cotas")
    yp = -hv * 0.62
    wp = w1 + (w0 - w1) * (-yp / hv)
    L.llamada(X + c / 2 + 0.22, 0.42, ["PENDIENTE MÁXIMA 1:6"], [(X + wp, yp)], "der")
    L.tabla_simple(a + 0.76, alto - 0.03, (0.62, 0.48), ("REFUERZO", "L (m)"),
                   (('3/8" - 8 mm', ".35"), ('1/2"', ".45"), ('5/8"', ".60"), ('3/4"', ".70"), ('1"', "1.15")))
    L.titulo((X + c / 2 + 0.78) / 2, -hv - alto - 0.26, ["DETALLE DE CAMBIO DE SECCIÓN EN COLUMNAS Y PLACAS"], "S/E")
    return L


def columna_en_viga() -> Lienzo:
    L = Lienzo("Columna que nace en viga peraltada o losa maciza")
    c, h, hl, m, T, g = 0.25, 0.40, 0.20, 0.72, 0.50, 0.30
    alto, r = 0.95, 0.035
    L.linea("concreto", [(-m, 0), (-c / 2, 0), (-c / 2, alto)])
    L.linea("concreto", [(c / 2, alto), (c / 2, 0), (m, 0)])
    L.linea("concreto", [(-m, -h), (m, -h)])
    L.linea("concreto", [(-m, -hl), (m, -hl)], segmentado=True)    # fondo, si nace en losa o viga chata
    L.rotura_h(-c / 2, c / 2, alto)
    for s in (-1, 1):
        L.rotura_v(s * m, -h, 0)
        x = c / 2 - r
        L.acero([(s * x, 0.0), (s * x, alto)])
        xa = x - 0.024                                             # arranque, por dentro de la barra que sube
        L.acero([(s * xa, T), (s * xa, -h + 0.07), (s * (xa + g), -h + 0.07)])
        a, b = sorted((s * xa, s * (xa + g)))
        L.cota_h(a, b, -0.13, -h + 0.07, ".30")
    L.estribos_h(espaciar(0.05, alto - 0.10, 0.10), -c / 2 + r, c / 2 - r)
    L.cota_v(-hl, 0, -m - 0.17, -m, ".20")
    L.cota_v(-h, 0, -m - 0.38, -m, ".40")
    L.cota_v(0, T, -m - 0.38, -c / 2, ".50")
    xa = c / 2 - r - 0.024 + g
    L.cota_h(-xa, xa, -h - 0.16, -h, "Ver en planta", arriba=False)
    L.llamada(m + 0.26, 0.26, ["LOSA O VIGA", "CHATA"], [(m - 0.16, -hl * 0.45)], "der")
    L.llamada(m + 0.26, -h - 0.02, ["VARIANTE EN", "VIGA PERALTADA"], [(m - 0.16, -hl - 0.09)], "der")
    xf = c / 2 + 0.20
    L.flecha((xf, 0.08), (xf, alto))
    L.texto("VER DETALLE DE ESTRIBOS", xf + 0.07, 0.50, "centro", giro=90)
    L.titulo(0.0, -h - 0.50, ["COLUMNA QUE NACE EN VIGA", "PERALTADA O LOSA MACIZA"], "1/25")
    return L


def _parrilla(L: Lienzo, x0: float, x1: float, y: float, pata: float) -> List[float]:
    """Parrilla de la zapata sobre y: la barra del corte, con sus patas si las tiene, y las que la cruzan."""
    pts: List[P2] = [(x0, y), (x1, y)]
    L.acero([(x0, y + pata)] + pts + [(x1, y + pata)] if pata else pts)
    xs = espaciar(x0 + 0.04, x1 - 0.04, 0.17)
    for x in xs:
        L.barra(x, y + 0.016, 0.010)
    return xs


def _patas_cruzadas(L: Lienzo, xc: float, y: float, top: float, g: float) -> None:
    """Barras de la columna que apoyan en la parrilla: cada una dobla hacia el lado de la otra y pasa g más allá."""
    L.acero([(-xc, top), (-xc, y), (xc + g, y)])
    L.acero([(xc, top), (xc, y + 0.022), (-xc - g, y + 0.022)])


def _suelo_al_lado(L: Lienzo, x0: float, x1: float, y: float, e: float, banda: float, corte: int) -> None:
    """Falso piso de x0 a x1 con su terreno debajo; ``corte``: el lado (-1, +1) donde se corta."""
    L.achurar("falsoPiso", rect(x0, y, x1, y + e))
    L.achurar("terreno", rect(x0, y - banda, x1, y))
    for q in (y, y + e):
        L.linea("concreto", [(x0, q), (x1, q)])
    dentro = x1 if corte < 0 else x0
    L.linea("concreto", [(dentro, y), (dentro, y + e)])
    L.rotura_v(x0 if corte < 0 else x1, y, y + e, d=0.022)


def columna_en_zapata() -> Lienzo:
    L = Lienzo("Anclaje de fierro de columnas en zapata")
    B, h, c, r, so, rz = 1.70, 0.60, 0.32, 0.040, 0.10, 0.07
    t, alto = c / 2, h + 1.95
    L.achurar("solado", rect(-B / 2, -so, B / 2, 0))
    L.linea("concreto", rect(-B / 2, -so, B / 2, 0), cerrado=True)
    L.linea("concreto", [(-t, alto), (-t, h), (-B / 2, h), (-B / 2, 0)])
    L.linea("concreto", [(t, alto), (t, h), (B / 2, h), (B / 2, 0)])
    L.rotura_h(-t, t, alto)
    _parrilla(L, -B / 2 + rz, B / 2 - rz, rz, 0.0)
    g = 0.26
    xb = t - r
    _patas_cruzadas(L, xb, rz + 0.040, alto, g)
    conf = h + 0.85
    L.estribos_h([h + 0.05] + espaciar(h + 0.15, conf, 0.10) + espaciar(conf, alto - 0.12, 0.20)[1:], -xb, xb)
    L.estribos_h([h - 0.12, h - 0.32], -xb, xb)
    yp = h + 0.36
    for s in (-1, 1):
        a, b = sorted((s * (t + 0.02), s * (t + 0.55)))
        _suelo_al_lado(L, a, b, yp, 0.10, 0.12, s)
    # Cotas
    for s in (-1, 1):
        a, b = sorted((s * xb, s * (xb + g)))
        L.cota_h(a, b, rz + 0.24, rz, "L")
    L.cota_corta(B / 2 - rz, B / 2, rz + 0.24, "")
    L.texto("7 cm", B / 2 - rz - 0.06, rz + 0.24 - HT / 2, "der", "texto_cotas")
    x = -B / 2 - 0.17
    L.cota_v(0, rz, x, -B / 2, " ")
    L.renglones(["RECUBRIMIENTO", "ESPECIFICADO"], x - 0.07, rz / 2 + 0.05, "der", "texto_cotas")
    L.cota_v(-so, 0, x, -B / 2, " ")
    L.texto("10 cm", x - 0.07, -so / 2 - HT / 2 - 0.015, "der", "texto_cotas")
    L.cota_h(-B / 2, B / 2, -so - 0.16, -so, "VER PLANTA", arriba=False)
    x = B / 2 + 0.30
    L.cota_lado(conf, alto, x, B / 2, ["RESTO", "S/CUADRO"])
    L.cota_lado(h + 0.05, conf, x, B / 2, ["@.10", "(VER CUADRO)"])
    L.cota_v(h, h + 0.05, x, B / 2, " ")
    L.texto("1□@.05", x + 0.07, h + 0.025 - HT / 2, capa="texto_cotas")
    L.cota_lado(0, h, x, B / 2, ["VAR"])
    L.linea("rotulos", [(B / 2 + 0.05, 0), (x + 0.95, 0)], rol="guia")
    L.llamada(x + 0.62, 0.30, ["NFZ", "(VER PLANTA)"], [(x + 0.50, 0.0)], "der")
    L.llamada(B / 2 + 0.10, -so - 0.20, ["SOLADO", "f'c = 100 kgf/cm²"], [(B / 2 - 0.22, -so * 0.55)], "der")
    L.tabla_simple(-B / 2 - 0.62, alto - 0.03, (0.62, 0.48), ("REFUERZO", "L (m)"),
                   (('3/8" - 8 mm', ".15"), ('1/2"', ".15"), ('5/8"', ".20"), ('3/4"', ".25"), ('1"', ".30"), ('1 3/8"', ".40")))
    L.titulo(0.0, -so - 0.50, ["DETALLE DE ANCLAJE DE FIERRO", "DE COLUMNAS EN ZAPATA"], "S/E")
    return L


def zapata_tipica() -> Lienzo:
    L = Lienzo("Detalle típico de zapata")
    B, h, c, r, so, rz = 1.60, 0.50, 0.30, 0.040, 0.10, 0.07
    t = c / 2
    yp = h + 0.80                                                  # fondo del falso piso
    ys, alto = yp + 0.10, yp + 0.10 + 0.95
    L.achurar("solado", rect(-B / 2, -so, B / 2, 0))
    L.linea("concreto", rect(-B / 2, -so, B / 2, 0), cerrado=True)
    L.linea("concreto", [(-t, alto), (-t, h), (-B / 2, h), (-B / 2, 0)])
    L.linea("concreto", [(t, alto), (t, h), (B / 2, h), (B / 2, 0)])
    L.rotura_h(-t, t, alto)
    xs = _parrilla(L, -B / 2 + rz, B / 2 - rz, rz, 0.20)
    xb = t - r
    _patas_cruzadas(L, xb, rz + 0.040, alto, 0.15)
    L.estribos_h([h - 0.10, h - 0.28] + espaciar(h + 0.05, yp - 0.05, 0.10) + espaciar(yp + 0.05, yp + 0.55, 0.10)
                 + espaciar(yp + 0.55, alto - 0.12, 0.20)[1:], -xb, xb)
    e = 0.11                                                       # banda de terreno junto al concreto
    for s in (-1, 1):
        a, b = s * t, s * (t + 0.56)
        L.achurar("terreno", [(a, h), (a, yp), (b, yp), (b, yp - e), (a + s * e, yp - e), (a + s * e, h)])
        q0, q1 = sorted((a, b))
        L.achurar("falsoPiso", rect(q0, yp, q1, ys))
        for y in (yp, ys):
            L.linea("concreto", [(a, y), (b, y)])
        L.rotura_v(b, yp, ys, d=0.022)
    x = B / 2 + 0.17
    L.cota_v(-so, 0, x, B / 2, ".10")
    L.cota_v(0, h, x, B / 2, "H")
    L.cota_v(h, yp, x, B / 2, " ")
    L.texto("1□: @.10 c/ext.", x + 0.035, (h + yp) / 2, "centro", "texto_cotas", giro=90)
    L.cota_v(yp, ys, x, B / 2, ".10")
    L.cota_h(-B / 2, B / 2, -so - 0.15, -so, "VER PLANTA", arriba=False)
    xf = t + 0.34
    L.flecha((xf, ys + 0.10), (xf, alto - 0.05))
    for i, q in enumerate(("SEGÚN CUADRO", "DE COLUMNAS")):
        L.texto(q, xf + 0.07 + i * 1.65 * HT, (ys + alto) / 2 + 0.02, "centro", giro=90)
    L.linea("rotulos", [(-B / 2 - 0.62, 0), (-B / 2 - 0.03, 0)], rol="guia")
    L.llamada(-B / 2 - 0.42, 0.30, ["N.F.Z.", "VER PLANTA"], [(-B / 2 - 0.26, 0.0)], "izq")
    L.llamada(-B / 2 - 0.22, -so - 0.02, ["VER PLANTA"], [(-0.60, rz)], "izq", circulos=[(xs[2], rz + 0.016)])
    L.llamada(B / 2 + 0.12, -so - 0.20, ["SOLADO DE", "CONCRETO POBRE", "f'c = 100 kgf/cm²"], [(0.38, -so * 0.5)], "der")
    L.titulo(0.0, -so - 0.52, ["DETALLE TÍPICO DE ZAPATA"], "1/25")
    return L


def placa_en_zapata() -> Lienzo:
    """Como el de columnas en zapata: mismo recubrimiento y solado; el acero vertical de cada cara dobla hacia afuera."""
    L = Lienzo("Anclaje de placa en zapata")
    B, h, t, r, so, rz, g = 1.50, 0.60, 0.15, 0.040, 0.10, 0.07, 0.25
    yp = h + 0.42
    alto = yp + 0.10 + 0.62
    L.achurar("solado", rect(-B / 2, -so, B / 2, 0))
    L.linea("concreto", rect(-B / 2, -so, B / 2, 0), cerrado=True)
    for s in (-1, 1):
        L.linea("concreto", [(s * t, alto), (s * t, h), (s * B / 2, h), (s * B / 2, 0)])
        xb = s * (t - r - 0.012)
        L.acero([(xb, alto), (xb, rz + 0.045), (xb + s * g, rz + 0.045)])
        for y in espaciar(h - 0.25, alto - 0.15, 0.20):            # horizontal de la placa, por fuera del vertical
            L.barra(xb + s * 0.013, y, 0.009)
        a, b = sorted((s * (t + 0.02), s * (t + 0.52)))
        _suelo_al_lado(L, a, b, yp, 0.10, 0.12, s)
        a, b = sorted((xb, xb + s * g))
        L.cota_h(a, b, rz + 0.22, rz, ".25")
    L.rotura_h(-t, t, alto)
    _parrilla(L, -B / 2 + rz, B / 2 - rz, rz, 0.0)
    x = B / 2 + 0.17
    L.cota_v(-so, 0, x, B / 2, ".10")
    L.cota_lado(0, h, x, B / 2, ["VER", "PLANTA"])
    L.cota_lado(h, yp, x, B / 2, ["VAR"])
    L.cota_v(yp, yp + 0.10, x, B / 2, ".10")
    L.cota_corta(-B / 2, -B / 2 + rz, rz + 0.22, "")
    L.texto("7 cm", -B / 2 + rz + 0.06, rz + 0.22 - HT / 2, capa="texto_cotas")
    L.cota_v(0, rz, -B / 2 - 0.17, -B / 2, " ")
    L.texto("7 cm", -B / 2 - 0.24, rz / 2 - HT / 2, "der", "texto_cotas")
    L.cota_h(-B / 2, B / 2, -so - 0.16, -so, "VER PLANTA", arriba=False)
    L.llamada(t + 0.55, yp + 0.42, ["N.F.P."], [(t + 0.30, yp + 0.10)], "der")
    L.llamada(B / 2 + 0.10, -so - 0.22, ["SOLADO", "f'c = 100 kgf/cm²"], [(B / 2 - 0.22, -so * 0.55)], "der")
    L.titulo(0.0, -so - 0.52, ["DETALLE DE ANCLAJE", "DE PLACA EN ZAPATA"], "1/25")
    return L
