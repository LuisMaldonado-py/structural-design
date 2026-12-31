# -*- coding: utf-8 -*-
"""
Dónde se traslapa y dónde no, en vigas de entrepiso, losas y vigas sobre vigas, vigas de cimentación y columnas.

La forma y los criterios son los de Luis (2H y L/4 sin traslape, T, 1.3T en un solo punto); el nivel de detalle, el de los
planos que dio como ejemplo: estribos en elevación con su confinamiento, columnas con su rotura y barras con sus ganchos.
"""
from __future__ import annotations

from typing import List, Sequence

from .lienzo import HT, Lienzo, P2, arco, espaciar, partir, rect

R = 0.030                            # de la cara del concreto a la barra dibujada
DB = 0.022                           # entre dos barras traslapadas


def _zona(L: Lienzo, *contorno: P2, tipo: str = "prohibido") -> None:
    L.achurar(tipo, contorno)


def _estribos_viga(L: Lienzo, xs: Sequence[float], y0: float, y1: float) -> None:
    L.estribos_v(xs, y0 + R, y1 - R)


def _confinados(a: float, b: float, s: float = 0.10) -> List[float]:
    """1@.05 desde la cara a y el resto cada s, hasta b."""
    d = 1 if b > a else -1
    return espaciar(a + 0.05 * d, b, s)


def vigas_entrepiso() -> Lienzo:
    L = Lienzo("Traslapes en vigas de entrepiso")
    H, c, T, m = 0.32, 0.40, 0.60, 0.42                            # peralte, columna, traslape y muñón de columna
    xi = 0.0
    a0 = xi + 0.16 + 2 * H                                         # cara izquierda de la primera columna
    a1 = a0 + c
    z1 = a1 + 2 * H                                                # fin de la zona sin traslape
    t0 = z1 + 0.88                                                 # traslape superior, al centro
    b0 = t0 + T + 0.88 + 2 * H
    b1 = b0 + c
    v1 = b1 + 1.20                                                 # punta del volado
    # Zonas sin traslape (en el volado, abajo sí se puede: ahí el acero de abajo no trabaja)
    n = b1 + 0.18
    _zona(L, *rect(a0 - 2 * H, 0, z1, H))
    _zona(L, (b0 - 2 * H, 0), (n, 0), (n, H / 2), (v1, H / 2), (v1, H), (b0 - 2 * H, H))
    # Concreto
    L.linea("concreto", [(xi, H), (a0, H), (a0, H + m)])
    L.linea("concreto", [(a1, H + m), (a1, H), (b0, H), (b0, H + m)])
    L.linea("concreto", [(b1, H + m), (b1, H), (v1, H), (v1, 0), (b1, 0), (b1, -m)])
    L.linea("concreto", [(xi, 0), (a0, 0), (a0, -m)])
    L.linea("concreto", [(a1, -m), (a1, 0), (b0, 0), (b0, -m)])
    for x0, x1 in ((a0, a1), (b0, b1)):
        L.rotura_h(x0, x1, H + m)
        L.rotura_h(x0, x1, -m)
    L.rotura_v(xi, 0, H)
    # Acero: arriba, un traslape al centro; abajo, uno fuera de 2H y otro en el volado
    yt, yb, g = H - R, R, 0.17
    L.acero([(xi, yt - DB), (t0 + T, yt - DB)])
    L.acero([(t0, yt), (v1 - R, yt), (v1 - R, yt - g)])
    L.acero([(xi, yb), (z1 + T, yb)])
    L.acero([(z1, yb + DB), (n + T, yb + DB)])
    L.acero([(n, yb), (v1 - R - DB, yb), (v1 - R - DB, yb + g)])
    # Estribos: confinamiento en 2H, @.15 en los traslapes y el resto más abierto
    xs = [x for x in _confinados(a0, xi + 0.10)] + _confinados(a1, z1)
    xs += espaciar(z1, z1 + T, 0.15)[1:] + espaciar(z1 + T, t0, 0.20)[1:-1] + espaciar(t0, t0 + T, 0.15)
    xs += espaciar(t0 + T, b0 - 2 * H, 0.20)[1:-1] + _confinados(b0, b0 - 2 * H) + _confinados(b1, v1 - 0.10)
    _estribos_viga(L, xs, 0, H)
    # Cotas y rótulos
    L.cota_v(0, H, xi - 0.16, xi, "H")
    y = -0.17
    L.cota_h(a0 - 2 * H, a0, y, 0, "2H", arriba=False)
    L.cota_h(a1, z1, y, 0, "2H", arriba=False)
    L.cota_h(z1, z1 + T, y, 0, "T", arriba=False)
    L.cota_h(b0 - 2 * H, b0, y, 0, "2H", arriba=False)
    L.cota_h(n, n + T, y, 0, "T", arriba=False)
    L.cota_h(t0, t0 + T, H + 0.15, H, "T")
    L.llamada(z1 + T - 0.16, H + 0.44, ["Estribos @ .15 en", "traslape"], [(z1 + 0.30, yb + DB)], "izq", "punto")
    L.muestra(xi + 0.10, -m - 0.16, "prohibido", ["Zonas prohibidas para hacer traslape."])
    L.titulo((xi + v1) / 2, -m - 0.48, ["TRASLAPES EN VIGAS DE ENTREPISO"], "S/E")
    return L


def losas_y_vigas() -> Lienzo:
    L = Lienzo("Traslapes en losas y vigas sobre vigas")
    h, b, hv, luz, T = 0.25, 0.30, 0.42, 3.00, 0.50               # losa, ancho y peralte de la viga, luz y traslape
    xi = 0.0
    a0 = 0.70
    a1 = a0 + b
    b0 = a1 + luz
    b1 = b0 + b
    v1 = b1 + 1.10
    e = 0.085                                                      # espesor de la zona marcada
    # Arriba, hasta L/4 de cada apoyo; abajo, el tercio central
    _zona(L, *rect(xi, h - e, a1 + luz / 4, h), tipo="critico")
    _zona(L, *rect(b0 - luz / 4, h - e, v1, h), tipo="critico")
    _zona(L, *rect(a1 + luz / 3, 0, b0 - luz / 3, e), tipo="critico")
    for x0, x1 in ((a0, a1), (b0, b1)):
        L.achurar("vigaCortada", rect(x0, h - hv, x1, h - e))
    L.linea("concreto", [(xi, h), (v1, h), (v1, 0), (b1, 0), (b1, h - hv), (b0, h - hv), (b0, 0), (a1, 0), (a1, h - hv), (a0, h - hv), (a0, 0), (xi, 0)])
    L.rotura_v(xi, 0, h)
    yt, yb, g = h - R, R, 0.13
    xm = (a1 + b0) / 2
    L.acero([(xi, yt - DB), (xm + T / 2, yt - DB)])
    L.acero([(xm - T / 2, yt), (v1 - R, yt), (v1 - R, yt - g)])
    ca, cb = (a0 + a1) / 2, b1 + 0.45
    L.acero([(xi, yb), (ca + T / 2, yb)])
    L.acero([(ca - T / 2, yb + DB), (cb + T / 2, yb + DB)])
    L.acero([(cb - T / 2, yb), (v1 - R - DB, yb), (v1 - R - DB, yb + g)])
    # Acero de repartición, en corte
    for x in espaciar(xi + 0.12, v1 - 0.16, 0.25):
        if not any(p - 0.02 < x < q + 0.02 for p, q in ((a0, a1), (b0, b1))):
            L.barra(x, yt - DB - 0.020 if x < xm + T / 2 else yt - 0.020, 0.007)
            L.barra(x, yb + DB + 0.020 if ca - T / 2 < x < cb + T / 2 else yb + 0.020, 0.007)
    ya = h + 0.16
    L.cota_h(a1, a1 + luz / 4, ya, h, "L/4")
    L.cota_h(b0 - luz / 4, b0, ya, h, "L/4")
    L.cota_h(xm - T / 2, xm + T / 2, ya, h, "T")
    L.cota_h(ca - T / 2, ca + T / 2, h - hv - 0.14, h - hv, "T", arriba=False)
    L.cota_h(cb - T / 2, cb + T / 2, -0.14, 0, "T", arriba=False)
    L.cota_h(a1 + luz / 3, b0 - luz / 3, -0.14, 0, "L/3", arriba=False)
    L.cota_h(a1, b0, -0.50, 0, "L", arriba=False)
    y = -0.68
    largo = v1 - xi - 0.20 - 0.10
    y = L.muestra(xi + 0.10, y, "critico", partir("Si el traslape se ubica en un punto crítico (por ejemplo en el centro inferior de vigas con alta carga de "
                  "gravedad o sobre el apoyo, sea viga, muro u otro), aumente el traslape en un 30%.", largo)) - 0.07
    y = L.muestra(xi + 0.10, y, None, partir("Si se traslapa más del 50% en el mismo punto (CASO A), aumente el traslape en un 30%. Si el traslape es escalonado "
                  "(CASO B) no es necesario aumentar. A no ser que se trate de un punto crítico como el mencionado en el enunciado anterior.", largo)) - 0.07
    y = L.parrafo("La norma prohíbe los traslapes en las zonas rojas cuando se trata de vigas y columnas con responsabilidad sísmica, en los demás puntos "
                  "sí es posible, así se trate de máximos esfuerzos. Consulte con el ingeniero estructural.", xi + 0.30, y - HT, largo)
    L.titulo((xi + v1) / 2, y - 0.10, ["TRASLAPES EN LOSAS Y VIGAS SOBRE VIGAS"], "S/E")
    return L


def vigas_cimentacion() -> Lienzo:
    L = Lienzo("Traslapes en vigas de cimentación")
    H, c, T, m, s = 0.36, 0.40, 0.62, 0.55, 0.10                   # viga, columna, traslape, muñón de columna y solado
    xi = 0.0
    hz, yz = 0.36, -0.15                                           # zapata: peralte y su fondo bajo la viga
    a0 = xi + 0.16 + 2 * H
    a1 = a0 + c
    z1 = a1 + 2 * H
    t0 = z1 + T + 0.30                                             # traslape de abajo, al centro
    b0 = t0 + T + 0.85 + 2 * H
    b1 = b0 + c
    zaps = ((xi + 0.13, z1 + 0.03), (b0 - 2 * H - 0.10, b1))
    _zona(L, *rect(a0 - 2 * H, 0, z1, H))
    _zona(L, *rect(b0 - 2 * H, 0, b1, H))
    for x0, x1 in zaps:
        L.linea("zapatas", [(x0, 0), (x0, yz), (x1, yz), (x1, 0)])
        L.linea("zapatas", [(x0, 0), (x0, yz + hz), (x1, yz + hz)] + ([(x1, 0)] if x1 < b1 else []), segmentado=True)
        # Parrilla de la zapata y solado
        L.acero([(x0 + 0.05, yz + 0.13), (x0 + 0.05, yz + 0.055), (x1 - 0.05, yz + 0.055), (x1 - 0.05, yz + 0.13)])
        for x in espaciar(x0 + 0.13, x1 - 0.13, 0.15):
            L.barra(x, yz + 0.055 + 0.018, 0.008)
        so = rect(x0 - 0.05, yz - s, x1 + (0.05 if x1 < b1 else 0.0), yz)
        L.achurar("solado", so)
        L.linea("concreto", so, cerrado=True)
        L.texto("ZAPATA", (x0 + x1) / 2, yz - s - 0.075, "centro")
    L.linea("concreto", [(xi, H), (a0, H), (a0, H + m)])
    L.linea("concreto", [(a1, H + m), (a1, H), (b0, H), (b0, H + m)])
    L.linea("concreto", [(b1, H + m), (b1, 0), (xi, 0)])
    for x0, x1 in ((a0, a1), (b0, b1)):
        L.rotura_h(x0, x1, H + m)
    L.rotura_v(xi, 0, H)
    yt, yb, g = H - R, R, 0.20
    L.acero([(xi, yt), (z1 + T, yt)])
    L.acero([(z1, yt - DB), (b1 - R, yt - DB), (b1 - R, yt - DB - g)])
    L.acero([(xi, yb + DB), (t0 + T, yb + DB)])
    L.acero([(t0, yb), (b1 - R - DB, yb), (b1 - R - DB, yb + g)])
    xs = _confinados(a0, xi + 0.10) + _confinados(a1, z1) + espaciar(z1, z1 + T, 0.15)[1:] + espaciar(z1 + T, t0, 0.20)[1:-1]
    xs += espaciar(t0, t0 + T, 0.15) + espaciar(t0 + T, b0 - 2 * H, 0.20)[1:-1] + _confinados(b0, b0 - 2 * H)
    _estribos_viga(L, xs, 0, H)
    L.cota_v(0, H, xi - 0.16, xi, "H")
    y = H + 0.17
    L.cota_h(a0 - 2 * H, a0, y, H, "2H")
    L.cota_h(a1, z1, y, H, "2H")
    L.cota_h(z1, z1 + T, y, H, "T")
    L.cota_h(b0 - 2 * H, b0, y, H, "2H")
    L.cota_h(t0, t0 + T, -0.15, 0, "T", arriba=False)
    L.llamada(z1 + T + 0.12, H + 0.47, ["Estribos @ .15 en", "traslape"], [(z1 + 0.42, yt - DB / 2)], "der", "punto")
    y = yz - s - 0.24
    L.muestra(xi + 0.13, y, "prohibido", ["Zonas prohibidas para hacer traslape."])
    L.titulo((xi + b1) / 2, y - 0.33, ["TRASLAPES EN VIGAS DE CIMENTACIÓN"], "S/E")
    return L


def _columna(L: Lienzo) -> None:
    """Elevación de un entrepiso: L/4 sin traslape en cada extremo y los dos traslapes en la mitad central."""
    c, h, luz, T, vuelo = 0.40, 0.34, 2.60, 0.52, 0.62
    q = luz / 4
    y0, y1 = 0.0, luz                                              # del piso (cara de arriba de la losa) al fondo de la viga de arriba
    yb = -h - q - 0.45                                             # corte de la columna, abajo
    _zona(L, *rect(0, y1 - q, c, y1 + h))
    _zona(L, *rect(0, -h - q, c, q))
    for y in (q, y1 - q):
        L.linea("concreto", [(0, y), (c, y)], rol="simbolo")
    L.linea("concreto", [(0, -h - q), (c, -h - q)], rol="simbolo")
    for s, x in ((-1, 0.0), (1, c)):
        xe = x + s * vuelo
        L.linea("concreto", [(xe, y1), (x, y1), (x, y0), (xe, y0)])
        L.linea("concreto", [(xe, -h), (x, -h), (x, yb)])
        for a, b in ((y1, y1 + h), (-h, 0.0)):
            L.rotura_v(xe, a, b)
    L.linea("concreto", [(-vuelo, y1 + h), (c + vuelo, y1 + h)])
    L.rotura_h(0, c, yb)
    # Izquierda: traslapa arriba; derecha: traslapa abajo; las que llegan al último techo doblan
    xl, xr, yt = R, c - R, y1 + h - R
    L.acero([(xl, y1 - q - T), (xl, yt), (xl + 0.20, yt)])
    L.acero([(xl + DB, yb), (xl + DB, y1 - q)])
    L.acero([(xr - DB, q), (xr - DB, yt - DB), (xr - DB - 0.20, yt - DB)])
    L.acero([(xr, yb), (xr, q + T)])
    # Estribos: confinamiento en los extremos, @.10 en los traslapes y el resto más abierto
    ys = _confinados(0.0, q) + espaciar(q, q + T, 0.10)[1:] + espaciar(q + T, y1 - q - T, 0.20)[1:-1] + espaciar(y1 - q - T, y1 - q, 0.10)
    ys += _confinados(y1, y1 - q)[:-1] + espaciar(y1 + 0.08, y1 + h - 0.08, 0.10) + espaciar(-h + 0.08, -0.08, 0.10)
    ys += _confinados(-h, -h - q) + espaciar(-h - q, yb + 0.12, 0.20)[1:]
    L.estribos_h(ys, R, c - R)
    x = -0.17
    L.cota_v(y1 - q, y1, x, 0, "L/4")
    L.cota_v(y1 - q - T, y1 - q, x, 0, "T")
    L.cota_v(y0, y1, x - 0.24, 0, "L")
    x = c + 0.14
    L.cota_v(q, q + T, x, c, "T")
    L.cota_v(0, q, x, c, "L/4")
    L.llamada(c + 0.24, y1 - q - 0.10, ["Estribos @ .10 en", "traslape"], [(xl + DB / 2, y1 - q - 0.26)], "der", "punto")
    L.titulo(c / 2, yb - 0.24, ["TRASLAPES EN COLUMNAS"], "S/E")


def _empalme(L: Lienzo, x: float, y: float) -> None:
    """Empalme de cerca: las barras de abajo doblan ligeramente para quedar junto a las de arriba; (x, y): eje de la
    columna y su corte de abajo. Barras superiores en azul, inferiores en el gris del acero."""
    b, alto, r = 0.62, 2.05, 0.075
    x0, x1 = x - b / 2, x + b / 2
    ya, yz, yt = y + 0.62, y + 0.44, y + 1.42                       # inicio del traslape, inicio del doblez y fin del traslape
    for xc in (x0, x1):
        L.linea("concreto", [(xc, y), (xc, y + alto)])
    for yr in (y, y + alto):
        L.rotura_h(x0, x1, yr)
    d = 0.030
    for xs, xi in ((x0 + r, x0 + r + d), (x, x - d), (x1 - r, x1 - r - d)):
        L.acero([(xs, ya), (xs, y + alto)], "azul")
        L.acero([(xs, y), (xs, yz), (xi, ya), (xi, yt)])
    ys = espaciar(ya, yt, 0.10)
    L.estribos_h(ys + espaciar(ya, y + 0.10, 0.20)[1:] + espaciar(yt, y + alto - 0.10, 0.20)[1:], x0 + r - 0.030, x1 - r + 0.030)
    # Corte Y-Y: marca a los dos lados y sección
    yc = (ya + yt) / 2 + 0.05
    for s, xc in ((-1, x0), (1, x1)):
        xm = xc + s * 0.17
        L.linea("rotulos", [(xc + s * 0.02, yc), (xm, yc), (xm, yc - 0.10)], rol="guia")
        L.punta((xm, yc - 0.12), (xm, yc))
        L.texto("Y", xm, yc - 0.18, "centro")
    sx, sy, w = x1 + 1.24, y + 1.12, 0.56
    L.linea("concreto", rect(sx, sy, sx + w, sy + w), cerrado=True)
    r2, re = 0.055, 0.036
    p0x, p1x, p0y, p1y = sx + r2, sx + w - r2, sy + r2, sy + w - r2
    L.linea("acero", arco(p1x - re, p1y - re, re, 0, 90, 15) + arco(p0x + re, p1y - re, re, 90, 180, 15) + arco(p0x + re, p0y + re, re, 180, 270, 15)
            + arco(p1x - re, p0y + re, re, 270, 360, 15), cerrado=True, rol="estribo")
    k, q = 0.7071, 0.11                                            # ganchos a 135° del estribo
    for g0, g1 in ((90, 45), (180, 225)):
        dob = arco(p0x + re, p1y - re, re, g0, g1, 15)
        L.linea("acero", dob + [(dob[-1][0] + q * k, dob[-1][1] - q * k)], rol="estribo")
    rb = 0.017
    f = rb + 0.004
    xs3, ys3 = (p0x + f, (p0x + p1x) / 2, p1x - f), (p0y + f, (p0y + p1y) / 2, p1y - f)
    for i, bx in enumerate(xs3):
        for j, by in enumerate(ys3):
            if i == 1 and j == 1:
                continue
            L.barra(bx, by, rb, "azul")
            if i == 1:                                             # la inferior, pegada por dentro
                L.barra(bx, by + (2 * rb + 0.002) * (1 if j == 0 else -1), rb)
            else:
                L.barra(bx + (2 * rb + 0.002) * (1 if i == 0 else -1), by, rb)
    L.cota_corta(xs3[0] + 3 * rb + 0.002, xs3[1] - rb, sy - 0.11, "Espaciamiento libre")
    L.texto("CORTE Y-Y", sx + w / 2, sy - 0.31, "centro", "titulos", "subtitulo", subrayado=True)
    # Llamadas, entre la columna y su corte
    L.llamada(x1 + 0.30, y + alto - 0.12, ["BARRAS SUPERIORES"], [(x1 - r, y + alto - 0.36)], "der")
    L.llamada(x1 + 0.22, y + 0.33, ["LIGERO DOBLEZ", "(BARRAS INFERIORES)"], [(x1 - r - d / 2, (yz + ya) / 2)], "der")


def _caso(L: Lienzo, x: float, y: float, titulo: str, nota: str, escalonado: bool) -> None:
    """Cuatro barras de una columna vista de lado (acostada): todas traslapadas en un punto o de dos en dos; (x, y): la
    esquina inferior izquierda."""
    w, h, T, r = 2.85, 0.46, 0.80, 0.050
    L.linea("concreto", [(x, y), (x + w, y)])
    L.linea("concreto", [(x, y + h), (x + w, y + h)])
    L.rotura_v(x, y, y + h)
    L.rotura_v(x + w, y, y + h)
    m = x + w / 2
    paso = (h - 2 * r - DB) / 3
    if escalonado:
        tramos = [(m - T, m), (m, m + T)]
    else:
        tramos = [(m - 0.65 * T, m + 0.65 * T)] * 2
    for i in range(4):
        yb = y + h - r - i * paso
        a, b = tramos[i % 2]
        color = "azul" if i % 2 == 0 else None
        L.acero([(x, yb), (b, yb)], color)
        L.acero([(a, yb - DB), (x + w, yb - DB)], color)
    a, b = min(t[0] for t in tramos), max(t[1] for t in tramos)
    L.estribos_v(espaciar(x + 0.12, a, 0.20)[:-1] + espaciar(a, b, 0.10) + espaciar(b, x + w - 0.12, 0.20)[1:], y + r - 0.020, y + h - r + 0.020)
    if escalonado:
        L.cota_h(*tramos[0], y + h + 0.13, y + h, "T")
        L.cota_h(*tramos[1], y - 0.13, y, "T", arriba=False)
    else:
        L.cota_h(a, b, y - 0.13, y, "1.3T", arriba=False)
    L.texto(titulo, m, y - 0.31, "centro", "titulos", "subtitulo")
    if nota:
        L.texto(nota, m, y - 0.42, "centro")


def columnas() -> Lienzo:
    L = Lienzo("Traslapes en columnas")
    _columna(L)
    _empalme(L, 2.35, 0.89)
    _caso(L, 1.75, -0.06, "(CASO A) - EN UN SOLO PUNTO", "* se agrega 30%", False)
    _caso(L, 1.75, -1.26, "(CASO B) - ESCALONADO", "", True)
    return L


def empalmes_ls02() -> Lienzo:
    """LS-02: arriba se empalma en el tercio central y abajo en el cuarto junto al apoyo; Le, de la tabla de traslapes."""
    L = Lienzo("LS-02 Empalmes en vigas sobre vigas y losas")
    H, hv, b, luz, ext, Le = 0.36, 0.48, 0.30, 3.00, 0.42, 0.55
    a0 = ext
    a1 = a0 + b
    b0 = a1 + luz
    b1 = b0 + b
    fin = b1 + ext
    ya, yb = H - R, R
    # El concreto, sin el lugar de la cota de Le
    yl, l0 = yb + DB + 0.10, a1 + 0.12
    for x0, x1 in ((0.0, a0), (a1, b0), (b1, fin)):
        hueco = [rect(l0 + Le / 2 - 0.08, yl - 0.02, l0 + Le / 2 + 0.08, yl + 0.075)] if x0 == a1 else []
        L.achurar("relleno", rect(x0, 0, x1, H), *hueco)
    for x0, x1 in ((a0, a1), (b0, b1)):
        L.achurar("vigaCortada", rect(x0, H - hv, x1, H))
    L.linea("concreto", [(0, H), (fin, H)])
    L.linea("concreto", [(0, 0), (a0, 0), (a0, H - hv), (a1, H - hv), (a1, 0), (b0, 0), (b0, H - hv), (b1, H - hv), (b1, 0), (fin, 0)])
    for x in (a0, a1, b0, b1):
        L.linea("concreto", [(x, 0), (x, H)])
    for x in (0.0, fin):
        L.rotura_v(x, 0, H)
    s0 = a1 + luz / 2 - Le / 2
    L.acero([(0, ya), (s0 + Le, ya)])
    L.acero([(s0, ya - DB), (fin, ya - DB)])
    L.acero([(0, yb + DB), (l0 + Le, yb + DB)])
    L.acero([(l0, yb), (fin, yb)])
    y = H + 0.36
    for i in range(3):
        L.cota_h(a1 + luz * i / 3, a1 + luz * (i + 1) / 3, y, H, "L/3")
    L.cota_h(s0, s0 + Le, H + 0.14, H, "Le")
    L.cota_h(l0, l0 + Le, yl, 0, "Le")
    y = H - hv - 0.14
    for i in range(4):
        L.cota_h(a1 + luz * i / 4, a1 + luz * (i + 1) / 4, y, 0, "L/4", arriba=False)
    L.cota_v(0, H, fin + 0.16, fin, "H")
    L.llamada(a0 - 0.22, H - hv - 0.12, ["Viga"], [(a0 + 0.08, H - hv + 0.06)], "izq")
    L.llamada(b1 + 0.22, H - hv - 0.12, ["Viga"], [(b1 - 0.08, H - hv + 0.06)], "der")
    x, y, largo = 0.0, H - hv - 0.52, fin + 0.35
    L.texto("NOTA:", x, y)
    for k, t in (("a.", "No empalmar más del 50% del área total en una misma sección."),
                 ("b.", "En caso de no empalmarse en las zonas indicadas o con los porcentajes especificados, aumentar la longitud en un 30% o consultar al proyectista."),
                 ("c.", 'Para aligerados y vigas chatas el acero inferior se empalmará sobre los apoyos.'),
                 ("d.", "Le: ver tabla LONGITUDES DE TRASLAPE.")):
        L.texto(k, x + 0.24, y)
        y = L.parrafo(t, x + 0.33, y, largo - 0.33) - 0.015
    L.titulo(largo / 2, y - 0.12, ["DETALLE LS-02: EMPALMES TRASLAPADOS PARA VIGAS", "SOBRE VIGAS, LOSAS MACIZAS Y ALIGERADAS"], "S/E")
    return L
