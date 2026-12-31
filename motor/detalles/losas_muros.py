# -*- coding: utf-8 -*-
"""Secciones típicas de losas y muros: aligerado, posición del refuerzo, encuentros de losa maciza y aligerada, columneta
sobre el aligerado y refuerzo de un muro con tubería."""
from __future__ import annotations

import math
from typing import List

from .lienzo import Lienzo, P2, arco, espaciar, rect


def aligerado() -> Lienzo:
    """Losa aligerada de 17 cm. A 1:10: se dibuja 2.5 veces, para que en la lámina a 1:25 salga a su escala."""
    L = Lienzo("Sección típica de losa aligerada")
    k = 2.5
    lad, vig, hl, los = 0.30, 0.10, 0.12, 0.05                     # ladrillo, vigueta, su alto y la losa
    ancho_, h = 3 * lad + 2 * vig, hl + los

    def p(x: float, y: float) -> P2:
        return x * k, y * k
    L.linea("concreto", [p(0, h), p(ancho_, h)])
    for i in range(3):
        x = i * (lad + vig)
        L.ladrillo_techo(x * k, 0.0, lad * k, hl * k)
        if i < 2:                                                  # fondo de la vigueta
            L.linea("concreto", [p(x + lad, 0), p(x + lad + vig, 0)])
    # Como en LS-01: el acero de temperatura arriba, a 2 cm libres y sobre sus dados, y la barra de la vigueta debajo
    dt, db = 0.006, 0.0095
    yt = h - 0.02 - dt / 2
    L.acero([p(0, yt), p(ancho_, yt)])
    for i in range(3):
        xm = i * (lad + vig) + lad / 2
        d = [p(*q) for q in rect(xm - 0.025, hl, xm + 0.025, yt - dt / 2)]
        L.achurar("concreto", d)
        L.linea("concreto", d, cerrado=True)
    xv = [lad + vig / 2, 2 * lad + 1.5 * vig]
    for x in xv:
        L.barra(*p(x, yt - dt / 2 - db / 2), db / 2 * k)
        L.barra(*p(x, 0.02 + db / 2), db / 2 * k)
    for x in (0.0, ancho_):
        L.rotura_v(x * k, 0, h * k)
    # Cotas
    y = -0.16
    for i in range(3):
        x = i * (lad + vig)
        L.cota_h(x * k, (x + lad) * k, y, 0, ".30", arriba=False)
        if i < 2:
            L.cota_h((x + lad) * k, (x + lad + vig) * k, y, 0, ".10", arriba=False)
    L.cota_h(xv[0] * k, xv[1] * k, h * k + 0.18, h * k, ".40")
    L.cota_v(0, hl * k, -0.17, 0, ".12")
    L.cota_v(hl * k, h * k, -0.17, 0, ".05")
    L.cota_v(0, h * k, -0.36, 0, ".17")
    xr = ancho_ * k + 0.17                                         # recubrimientos, fuera del ladrillo
    L.cota_corta((h - 0.02) * k, h * k, xr, ".02", vertical=True)
    L.cota_corta(0.0, 0.02 * k, xr, ".02", vertical=True)
    L.llamada(ancho_ * k - 0.55, h * k + 0.42, ["Ø6mm @.25 ACERO DE TEMPERATURA", "USAR VARILLAS, ANCLAR 15 cm", "EN EXTREMOS"],
              [(2 * (lad + vig) * k + 0.12, yt * k)], "der")
    L.titulo(ancho_ * k / 2, -0.47, ["SECCIÓN TÍPICA LOSA ALIGERADA h = 0.17"], "1/10")
    return L


def transicion() -> Lienzo:
    L = Lienzo("Transición losa aligerada - losa maciza")
    h, b, hv = 0.20, 0.25, 0.40
    xi, xd = -1.05, b + 1.05
    r = 0.030
    # Aligerado, cortado a lo largo de la vigueta: el ladrillo detrás, con sus tabiques
    L.linea("albanileria", [(0.0, h - 0.05), (xi, h - 0.05)])
    for k in range(1, 4):
        L.linea("albanileria", [(xi, h - 0.05 - 0.15 * k / 4), (0.0, h - 0.05 - 0.15 * k / 4)])
    for x in (-0.30, -0.60, -0.90):
        L.linea("albanileria", [(x, 0.0), (x, h - 0.05)])
    # Viga y losa maciza
    viga: List[P2] = rect(0, h - hv, b, h)
    L.achurar("vigaCortada", viga)
    L.achurar("losaCortada", rect(b, 0, xd, h))
    L.linea("concreto", [(xi, h), (xd, h)])
    L.linea("concreto", [(xi, 0), (0, 0), (0, h - hv), (b, h - hv), (b, 0), (xd, 0)])
    L.linea("concreto", [(0, 0), (0, h)])
    L.linea("concreto", [(b, 0), (b, h)])
    for x in (xi, xd):
        L.rotura_v(x, 0, h)
    # El acero de la vigueta pasa completo a la losa maciza
    L.acero([(xi, h - r), (xd, h - r)])
    L.acero([(xi, r), (xd, r)])
    for x in espaciar(xi + 0.13, -0.17, 0.25):
        L.barra(x, h - r + 0.012, 0.006)                           # temperatura
    xs = espaciar(b + 0.15, xd - 0.15, 0.25)
    for x in xs:
        L.barra(x, h - r - 0.014, 0.009)
        L.barra(x, r + 0.014, 0.009)
    # Tabique bajo la viga, separado con su junta
    t, y0 = 0.13, h - hv
    L.achurar("junta", rect(0, y0 - 0.025, t, y0))
    L.linea("albanileria", rect(0, y0 - 0.025, t, y0), cerrado=True)
    ym = y0 - 0.025 - 0.34
    L.linea("albanileria", [(0, y0 - 0.025), (0, ym)])
    L.linea("albanileria", [(t, y0 - 0.025), (t, ym)])
    y = y0 - 0.025
    while y - 0.09 > ym:
        q = rect(0, y - 0.09, t, y)
        L.achurar("ladrilloCortado", q)
        L.linea("albanileria", [(0, y - 0.09), (t, y - 0.09)])
        L.linea("albanileria", [(0, y - 0.10), (t, y - 0.10)])
        y -= 0.10
    L.rotura_h(0, t, ym, "albanileria", d=0.025)
    L.cota_v(0, h, xi - 0.17, xi, ".20")
    L.cota_v(0, h, xd + 0.15, xd, ".20")
    L.llamada(-0.38, h + 0.30, ["Acero de la vigueta"], [(-0.22, h - r)], "izq")
    L.llamada(b + 0.16, h + 0.30, ["VIGA"], [(b * 0.72, h)], "der")
    L.llamada(b + 0.66, -0.24, ["Ver en planta"], [(xs[1], h - r - 0.014), (xs[1], r + 0.014)], "der")
    L.texto("LOSA ALIGERADA", xi / 2, -0.10, "centro")
    L.texto("LOSA MACIZA", b + 0.84, -0.10, "centro")
    L.parrafo("NOTA: Pase el acero de las viguetas completo, luego complete los faltantes en la losa maciza.", b + 0.16, -0.44, 1.14)
    L.titulo(b / 2, ym - 0.32, ["TRANSICIÓN", "LOSA ALIGERADA | LOSA MACIZA"], "1/25")
    return L


def muro_tuberia() -> Lienzo:
    L = Lienzo("Reforzamiento de muro en cruce de tubería")
    e, la, j, cx = 0.125, 0.24, 0.012, 0.115                       # espesor, ladrillo, junta y medio ancho del concreto
    fin = 0.60
    for s in (-1, 1):
        a = cx
        while a < fin - 1e-9:
            b = min(a + la, fin)
            q = rect(min(s * a, s * b), 0, max(s * a, s * b), e)
            L.achurar("ladrilloCortado", q)
            L.linea("albanileria", [(s * a, 0), (s * a, e)])
            if b < fin:
                L.linea("albanileria", [(s * b, 0), (s * b, e)])
            L.linea("albanileria", [(s * a, 0), (s * b, 0)])
            L.linea("albanileria", [(s * a, e), (s * b, e)])
            a = b + j
        L.rotura_v(s * fin, 0, e, "albanileria", d=0.025)
    L.linea("concreto", rect(-cx, 0, cx, e), cerrado=True)
    rt = 0.0254
    L.linea("rotulos", arco(0, e / 2, rt, 0, 345, 15), cerrado=True, rol="simbolo")
    d = rt * math.sqrt(0.5)
    for s in (-1, 1):
        L.linea("rotulos", [(-d, e / 2 - s * d), (d, e / 2 + s * d)], rol="simbolo")
    for y in (0.020, e - 0.020):
        L.acero([(-0.40, y), (0.40, y)])
    L.cota_h(-0.40, 0.40, -0.16, 0, ".80", arriba=False)
    L.cota_v(0, e, -fin - 0.16, -fin, ".125")
    L.llamada(-0.34, e + 0.32, ["Concreto fluido", "f'c = 175 kgf/cm²"], [(-0.055, e * 0.86)], "izq")
    L.llamada(0.34, e + 0.32, ["2Ø6mm @ 2", "hiladas"], [(0.30, e - 0.020), (0.22, 0.020)], "der")
    L.llamada(0.50, -0.24, ["Baja Tubería", 'Montante Ø2"'], [(d, e / 2 - d)], "der")
    L.titulo(0.0, -0.55, ["REFORZAMIENTO DE MURO", 'EN CRUCE DE TUBERÍA - Ø2"'], "1/25")
    return L


def columneta_en_aligerado() -> Lienzo:
    """Se retira el ladrillo bajo la columneta y su lugar se llena de concreto. Dibujado al doble (1:12.5): sin escala."""
    L = Lienzo("Retiro de ladrillo de techo para izaje de columneta")
    k = 2.0
    lad, vig, hl, los, cn = 0.30 * k, 0.10 * k, 0.20 * k, 0.05 * k, 0.12 * k
    h = hl + los
    x1, x2 = lad + vig, 2 * lad + vig                              # el paño que se llena
    W = 3 * lad + 2 * vig
    xm = (x1 + x2) / 2
    ca, cb = xm - cn / 2, xm + cn / 2
    top = h + 0.62
    L.ladrillo_techo(0.0, 0.0, lad, hl)
    L.ladrillo_techo(x2 + vig, 0.0, lad, hl)
    L.achurar("relleno", rect(x1, 0, x2, hl))
    L.linea("concreto", [(x1, hl), (x1, 0), (x2, 0), (x2, hl)])
    L.linea("concreto", [(x1, hl), (x2, hl)])
    L.linea("concreto", [(lad, 0), (x1, 0)])
    L.linea("concreto", [(x2, 0), (x2 + vig, 0)])
    L.linea("concreto", [(0, h), (ca, h), (ca, top)])
    L.linea("concreto", [(cb, top), (cb, h), (W, h)])
    L.rotura_h(ca, cb, top)
    for x in (0.0, W):
        L.rotura_v(x, 0, h)
    # Temperatura arriba y las barras de las viguetas debajo, como en LS-01
    yt, r = h - 0.02 * k, 0.011
    L.acero([(0, yt), (W, yt)])
    for x in (lad + vig / 2, x2 + vig / 2):
        L.barra(x, yt - r - 0.004, r)
        L.barra(x, 0.02 * k + r, r)
    # Columneta: arranques con su pata en el relleno, que doblan para quedar por dentro de las barras de arriba
    rb, d, ya = 0.045, 0.024, 0.085
    for s, xb in ((-1, ca + rb), (1, cb - rb)):
        L.acero([(xb, h + 0.03), (xb, top)])
        L.acero([(xb + s * 0.21, ya), (xb, ya), (xb, hl - 0.03), (xb - s * d, hl + 0.05), (xb - s * d, h + 0.40)])
    L.estribos_h(espaciar(h + 0.08, top - 0.08, 0.10), ca + rb, cb - rb)
    # Cotas
    L.cota_h(ca, cb, top + 0.17, top, "Columneta")
    L.cota_v(hl, h, -0.17, 0, ".05")
    L.cota_lado(0, hl, -0.17, 0, [".12, .15,", ".20 o .25"])
    L.cota_lado(0, h, W + 0.46, W, [".17, .20,", ".25 o .30"])
    for a, b, t in ((lad, x1, ".10"), (x1, x2, ".30"), (x2, x2 + vig, ".10")):
        L.cota_h(a, b, -0.16, 0, t, arriba=False)
    L.cota_h(lad + vig / 2, x2 + vig / 2, -0.36, 0, ".40", arriba=False)
    L.cota_corta(yt, h, W + 0.15, ".02", vertical=True)
    L.llamada(x2 + vig + 0.10, h + 0.34, ["Ø6mm @.25", "TEMPERATURA"], [(x2 + vig + 0.02, yt)], "der")
    L.texto("CORTE A-A", W / 2, -0.55, "centro", "titulos", "subtitulo", subrayado=True)
    L.titulo(W / 2, -0.80, ["RETIRO DE LADRILLO DE TECHO PARA IZAJE", "DE COLUMNETA Y RELLENO DE CONCRETO"], "S/E")
    # Planta: tres ladrillos de una fila; el del centro es el que se retira
    a = 0.30 * k
    px, py = W + 1.35, -0.36
    for i in (0, 2):
        q = rect(px, py + i * a, px + a, py + (i + 1) * a)
        L.linea("albanileria", q, cerrado=True)
        for j in (1, 2):
            L.linea("albanileria", [(px + j * a / 3, py + i * a), (px + j * a / 3, py + (i + 1) * a)])
            L.linea("albanileria", [(px, py + i * a + j * a / 3), (px + a, py + i * a + j * a / 3)])
    cx, cy, cw, ch = px + a / 2, py + 1.5 * a, 0.15 * k, 0.20 * k
    col = rect(cx - cw / 2, cy - ch / 2, cx + cw / 2, cy + ch / 2)
    L.achurar("relleno", rect(px, py + a, px + a, py + 2 * a), col)
    L.achurar("concreto", col)
    L.linea("concreto", [(px, py + a), (px, py + 2 * a)])
    L.linea("concreto", [(px + a, py + a), (px + a, py + 2 * a)])
    L.linea("concreto", col, cerrado=True)
    for s in (-1, 1):
        xo = cx + s * (a / 2 + 0.24)
        L.linea("rotulos", [(cx + s * (a / 2 + 0.03), cy), (xo, cy), (xo, cy + 0.09)], rol="guia")
        L.punta((xo, cy + 0.11), (xo, cy))
        L.texto("A", xo, cy + 0.17, "centro")
    L.llamada(px - 0.22, py + 3 * a + 0.12, ["Ladrillo de techo", "e: .12, .15, .20 o .25"], [(px + a * 0.30, py + 2.55 * a)], "izq")
    L.llamada(px + a + 0.16, py + 2.15 * a, ["Columneta"], [(cx + cw * 0.25, cy + ch * 0.25)], "der")
    L.titulo(px + a / 2, -0.61, ["PLANTA"], "S/E", "subtitulo")
    return L


def posicion_refuerzo() -> Lienzo:
    """LS-01, a 1:10 (2.5 veces): la dirección corta por fuera, a 2 cm libres; en el aligerado, la temperatura encima."""
    L = Lienzo("LS-01 Posición del refuerzo")
    k = 2.5
    # Losa maciza
    w, h, r = 1.80, 0.20 * k, 0.014
    c = 0.02 * k
    for y in (0.0, h):
        L.linea("concreto", [(0, y), (w, y)])
    for x in (0.0, w):
        L.rotura_v(x, 0, h)
    e = 0.012                                                      # medio espesor de la barra que corre en el corte
    for s, yc in ((1, c), (-1, h - c)):
        y = yc + s * e
        L.linea("acero", rect(0, y - e, w, y + e), cerrado=True, rol="barra")
        for x in espaciar(0.15, w - 0.15, 0.25):
            L.barra(x, y + s * (e + r + 0.002), r)
    L.cota_v(0, h, -0.17, 0, "H")
    L.cota_corta(h - c, h, w + 0.15, ".02 (libres)", vertical=True)
    L.cota_corta(0, c, w + 0.15, ".02 (libres)", vertical=True)
    xs = espaciar(0.15, w - 0.15, 0.25)
    di = c + 2 * e + r + 0.002
    L.llamada(0.52, h + 0.32, ["Ø SUPERIOR", "(DIRECCIÓN LARGA)"], [(xs[2], h - di + r)], "izq")
    L.llamada(1.22, h + 0.32, ["Ø SUPERIOR", "(DIRECCIÓN CORTA)"], [(1.10, h - c)], "der")
    L.llamada(0.52, -0.26, ["Ø INFERIOR", "(DIRECCIÓN LARGA)"], [(xs[2], di - r)], "izq")
    L.llamada(1.36, -0.26, ["Ø INFERIOR", "(DIRECCIÓN CORTA)"], [(1.22, c)], "der")
    # Aligerado, con el ladrillo de los demás detalles
    x0 = w + 1.25
    lad, vig, hl, ha = 0.30 * k, 0.10 * k, 0.12 * k, 0.17 * k
    y0 = (h - ha) / 2
    x = [x0, x0 + lad / 2, x0 + lad / 2 + vig, x0 + 1.5 * lad + vig, x0 + 1.5 * lad + 2 * vig, x0 + 2 * lad + 2 * vig]
    L.ladrillo_techo(x[0], y0, lad / 2, hl, 2)
    L.ladrillo_techo(x[2], y0, lad, hl)
    L.ladrillo_techo(x[4], y0, lad / 2, hl, 2)
    L.linea("concreto", [(x[0], y0 + ha), (x[5], y0 + ha)])
    for a, b in ((x[1], x[2]), (x[3], x[4])):
        L.linea("concreto", [(a, y0), (b, y0)])
    for q in (x[0], x[5]):
        L.rotura_v(q, y0, y0 + ha)
    yt = y0 + ha - c - 0.0075
    L.acero([(x[0], yt), (x[5], yt)])
    rb = 0.012
    xm = (x[2] + x[3]) / 2
    dado = rect(xm - 0.0625, y0 + hl, xm + 0.0625, yt - 0.0075)
    L.achurar("concreto", dado)
    L.linea("concreto", dado, cerrado=True)
    for a, b in ((x[1], x[2]), (x[3], x[4])):
        L.barra((a + b) / 2, yt - 0.0075 - rb, rb)
        L.barra((a + b) / 2, y0 + c + rb, rb)
    L.cota_v(0 + y0, y0 + ha, x[0] - 0.36, x[0], "H")
    L.cota_v(y0 + hl, y0 + ha, x[0] - 0.17, x[0], ".05")
    L.cota_corta(y0 + ha - c, y0 + ha, x[5] + 0.15, ".02 (libres)", vertical=True)
    for a, b, t in ((x[1], x[2], ".10"), (x[2], x[3], ".30"), (x[3], x[4], ".10")):
        L.cota_h(a, b, y0 - 0.16, y0, t, arriba=False)
    L.llamada(xm + 0.22, h + 0.32, ["Ø6mm @.25", "DOBLAN .15 EN EXTREMOS"], [(xm + 0.12, yt)], "der")
    L.titulo((x[5]) / 2, -0.62, ["DETALLE LS-01: POSICIÓN DEL REFUERZO"], "1/10")
    return L


def malla_en_aligerado() -> Lienzo:
    """Anclaje de la malla de una losa maciza en la aligerada vecina: cinco encuentros, a 1:25."""
    L = Lienzo("Anclaje de malla de losa maciza en losa aligerada")
    h, r, T = 0.20, 0.028, 0.45
    lad, vig, hl = 0.30, 0.10, 0.15
    mac = 0.90                                                     # largo de losa maciza dibujado

    def maciza(x: float, y: float) -> List[float]:
        """Losa maciza de x a x + mac con sus dos mallas; las barras del corte, sin las que siguen a la derecha."""
        L.rotura_v(x, y, y + h)
        xs = espaciar(x + 0.14, x + mac - 0.13, 0.20)
        for q in xs:
            L.barra(q, y + h - r - 0.012, 0.008)
            L.barra(q, y + r + 0.012, 0.008)
        L.llamada(x - 0.12, y + h + 0.17, ["Ø Malla Sup."], [(xs[0] + 0.05, y + h - r)], "izq", circulos=[(xs[1], y + h - r - 0.012)])
        L.llamada(x - 0.12, y - 0.13, ["Ø Malla Inf."], [(xs[0] + 0.05, y + r)], "izq", circulos=[(xs[1], y + r + 0.012)])
        return xs

    def ladrillos(x: float, y: float) -> float:
        """Aligerado cortado a través de las viguetas: dos ladrillos con su vigueta. Devuelve su fin."""
        L.ladrillo_techo(x, y, lad, hl)
        L.ladrillo_techo(x + lad + vig, y, lad, hl)
        fin = x + 2 * lad + vig
        L.linea("concreto", [(x + lad, y), (x + lad + vig, y)])
        L.linea("concreto", [(fin, y), (fin + 0.08, y)])
        L.rotura_v(fin + 0.08, y, y + h)
        return fin + 0.08

    def malla(x: float, y: float, fin_sup: float, fin_inf: float) -> None:
        L.acero([(x, y + h - r), (fin_sup, y + h - r)])
        L.acero([(x, y + r), (fin_inf, y + r), (fin_inf, y + r + 0.10)])
    esp = 3.55
    b = 0.25
    yt = -0.012                                                    # la temperatura, sobre la malla

    def apoyo(x: float, y: float) -> None:
        """Placa, muro, columna o viga: corta la losa y sigue arriba y abajo."""
        a, z0, z1 = x + mac, y - 0.24, y + h + 0.26
        L.achurar("vigaCortada", rect(a, z0, a + b, z1))
        for q, s in ((a, -1), (a + b, 1)):
            L.linea("concreto", [(q, z0), (q, z1)])
        L.rotura_h(a, a + b, z0)
        L.rotura_h(a, a + b, z1)
        for yy in (y, y + h):
            L.linea("concreto", [(x, yy), (a, yy)])

    # Caso 1: apoyo y aligerado cortado a lo largo de la vigueta
    x = y = 0.0
    fin = x + mac + b + 0.80
    apoyo(x, y)
    maciza(x, y)
    malla(x, y, x + mac + b + T, x + mac + b - r)
    for yy in (y, y + h):
        L.linea("concreto", [(x + mac + b, yy), (fin, yy)])
    L.rotura_v(fin, y, y + h)
    L.cota_h(x + mac + b, x + mac + b + T, y + h + 0.16, y + h, ".45")
    L.llamada(fin + 0.08, y + h + 0.20, ["Losa aligerada"], [(fin - 0.12, y + h * 0.55)], "der")
    L.titulo(x + mac + b / 2, y - 0.42, ["CASO 1: PARA UNA PLACA, MURO, COLUMNA Y VIGA"], "", "subtitulo")
    # Caso 2: apoyo y aligerado cortado a través; la temperatura ancla en el apoyo
    y = -1.45
    apoyo(x, y)
    maciza(x, y)
    malla(x, y, x + mac + b + T, x + mac + b - r)
    fin = ladrillos(x + mac + b, y)
    L.linea("concreto", [(x + mac + b, y + h), (fin, y + h)])
    L.acero([(x + mac + r, y + h - r - 0.12), (x + mac + r, y + h - r - yt), (fin, y + h - r - yt)])
    L.cota_h(x + mac + b, x + mac + b + T, y + h + 0.14, y + h, ".45")
    L.llamada(fin + 0.08, y + h + 0.42, ["Fierro corrido de", "temperatura"], [(fin - 0.12, y + h - r - yt)], "der")
    L.llamada(fin + 0.08, y - 0.12, ["Losa aligerada"], [(x + mac + b + lad + vig / 2, y + 0.05)], "der")
    L.titulo(x + mac + b / 2, y - 0.42, ["CASO 2: PARA UNA PLACA, MURO, COLUMNA Y VIGA"], "", "subtitulo")
    # Caso 3: viga chata, del alto de la losa
    x, y = esp, 0.0
    maciza(x, y)
    a = x + mac
    L.achurar("vigaCortada", rect(a, y, a + b, y + h))
    L.linea("concreto", rect(a, y, a + b, y + h), cerrado=True)
    for yy in (y, y + h):
        L.linea("concreto", [(x, yy), (a, yy)])
    malla(x, y, a + b + T, a + b - r)
    fin = ladrillos(a + b, y)
    L.linea("concreto", [(a + b, y + h), (fin, y + h)])
    L.acero([(a + r, y + h - r - 0.12), (a + r, y + h - r - yt), (fin, y + h - r - yt)])
    L.cota_h(a + b, a + b + T, y + h + 0.14, y + h, ".45")
    L.cota_h(a, a + b, y + h + 0.14, y + h, " ")
    L.renglones(["b (ver en", "planta)"], a + b / 2, y + h + 0.24)
    L.llamada(fin + 0.08, y + h + 0.42, ["Fierro corrido de", "temperatura"], [(fin - 0.12, y + h - r - yt)], "der")
    L.llamada(fin + 0.08, y - 0.12, ["Losa aligerada"], [(a + b + lad + vig / 2, y + 0.05)], "der")
    L.llamada(a + b + 0.10, y - 0.17, ["Ver viga chata", "en planta"], [(a + b * 0.60, y + 0.0)], "der")
    L.titulo(a + b / 2, y - 0.42, ["CASO 3: PARA UNA VIGA CHATA"], "", "subtitulo")
    # Caso 4: sin elemento intermedio, el aligerado no sigue en la maciza
    y = -1.45
    maciza(x, y)
    L.linea("concreto", [(a, y), (a, y + h)])
    L.linea("concreto", [(x, y), (a, y)])
    malla(x, y, a + T, a - r)
    fin = ladrillos(a, y)
    L.linea("concreto", [(x, y + h), (fin, y + h)])
    L.acero([(a - T, y + h - r - yt), (fin, y + h - r - yt)])
    L.cota_h(a - T, a, y + h + 0.14, y + h, ".45")
    L.cota_h(a, a + T, y + h + 0.14, y + h, ".45")
    L.llamada(fin + 0.08, y + h + 0.42, ["Fierro corrido de", "temperatura"], [(fin - 0.12, y + h - r - yt)], "der")
    L.llamada(fin + 0.08, y - 0.12, ["Losa aligerada"], [(a + lad + vig / 2, y + 0.05)], "der")
    L.titulo(a, y - 0.42, ["CASO 4: SIN ELEMENTOS INTERMEDIOS Y LOSA ALIGERADA", "SIN CONTINUIDAD CON LA LOSA MACIZA"], "", "subtitulo")
    # Caso 5: sin elemento intermedio, el acero inferior del aligerado entra en la maciza
    x, y = 0.0, -2.90
    a = x + mac
    maciza(x, y)
    fin = a + 0.95
    for yy in (y, y + h):
        L.linea("concreto", [(x, yy), (fin, yy)])
    L.linea("concreto", [(a, y), (a, y + h)])
    L.rotura_v(fin, y, y + h)
    malla(x, y, a + T, a - r)
    d = 0.030                                                      # sube sobre la malla inferior
    L.acero([(fin, y + r), (a + 0.05, y + r), (a - 0.10, y + r + d), (a - T, y + r + d)])
    L.cota_h(a, a + T, y + h + 0.14, y + h, ".45")
    L.cota_h(a - T, a, y - 0.14, y, ".45", arriba=False)
    L.llamada(fin + 0.08, y + h + 0.20, ["Losa aligerada"], [(fin - 0.12, y + h * 0.55)], "der")
    L.llamada(fin + 0.08, y - 0.12, ["Fierro corrido inferior", "de losa aligerada"], [(fin - 0.20, y + r)], "der")
    L.titulo(a, y - 0.42, ["CASO 5: SIN ELEMENTOS INTERMEDIOS Y LOSA ALIGERADA", "CON CONTINUIDAD CON LA LOSA MACIZA"], "", "subtitulo")
    L.titulo(esp / 2 + mac, y - 0.82, ["ANCLAJE DE MALLA DE LOSA MACIZA EN LOSA ALIGERADA CONVENCIONAL"], "1/25")
    return L
