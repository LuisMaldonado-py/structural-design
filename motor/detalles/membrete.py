# -*- coding: utf-8 -*-
"""
Lámina A1 (hoja, marco y membrete) y membrete suelto de los planos de estructuras. El membrete está medido en los planos
de Luis (E-02, E-03 y E-06, láminas A1): 177.5 x 74 mm en papel, en dos cuerpos separados 2 mm, con la letra Arial. Se
dibuja a 1:25, como los demás detalles, y su origen (0, 0) es la esquina inferior derecha del marco de la lámina, a 2.5 mm del membrete: con un clic en ella queda en su sitio.

Los datos van en blanco, como campos del bloque; «ESTRUCTURAS», «INDICADA» y «E-» salen puestos porque se repiten.
"""
from __future__ import annotations

from .lienzo import Lienzo, rect

MM = 0.025                                     # m de dibujo por mm de papel (1:25)
ANCHO, ALTO, SEP = 177.5, 74.0, 2.0            # membrete y luz entre sus dos cuerpos (mm)
CUERPO = (ANCHO - SEP) / 2
HOJA = (841.0, 594.0)                          # A1 (mm)
MARGEN = 10.0                                  # del borde de la hoja al marco: 821 x 574 mm
AL_MARCO = 2.5                                 # luz al marco de la lámina
H_ROTULO, H_ROTULO_MAYOR, H_DATO, H_FECHA, H_LAMINA = 1.7, 2.6, 3.0, 4.4, 11.8


def membrete() -> Lienzo:
    L = Lienzo("Membrete")
    xi, ys = -(AL_MARCO + ANCHO), AL_MARCO + ALTO              # esquina superior izquierda (mm)
    xd = xi + CUERPO + SEP

    def p(x: float, y: float) -> tuple[float, float]:
        """De mm hacia la derecha y hacia abajo de la esquina superior izquierda, a m de dibujo."""
        return (xi + x) * MM, (ys - y) * MM

    def caja(x0: float, y0: float, x1: float, y1: float) -> None:
        (a, b), (c, d) = p(x0, y1), p(x1, y0)
        L.linea("cuadro", rect(a, b, c, d), cerrado=True)

    def rotulo(t: str, x: float, y: float, h: float = H_ROTULO) -> None:
        """Nombre de una casilla, junto a su esquina superior izquierda (x, y)."""
        L.texto_arial(t, *p(x + 2.5, y + 2.0 + h), h * MM)

    def dato(campo: str, pregunta: str, x0: float, y0: float, x1: float, y1: float, h: float = H_DATO, texto: str = "",
             alinear: str = "centro", interlinea: float = 0.85) -> None:
        """Campo centrado en altura en la casilla; si es largo, AutoCAD lo parte en renglones."""
        x, y = p((x0 + x1) / 2 if alinear == "centro" else x0 + 2.5, (y0 + y1) / 2)
        L.campo_arial(campo, pregunta, x, y, h * MM, (x1 - x0 - (2.0 if alinear == "centro" else 5.0)) * MM, texto, alinear, interlinea)

    # Cuerpo izquierdo: de quién es y dónde queda
    y1, y2, y3, c1, c2 = 27.25, 36.5, 60.75, 34.25, 62.5
    caja(0, 0, CUERPO, ALTO)
    for y in (y1, y2, y3):
        L.linea("cuadro", [p(0, y), p(CUERPO, y)])
    for x in (c1, c2):
        L.linea("cuadro", [p(x, y3), p(x, ALTO)])
    rotulo("PROPIETARIOS", 0, 0)
    dato("PROPIETARIOS", "Propietarios", 0, 4, CUERPO, y1, alinear="izq", interlinea=1.5)
    rotulo("PROYECTO", 0, y1 - 1.0)
    dato("PROYECTO", "Proyecto", 16.5, y1, CUERPO, y2)
    rotulo("DIRECCIÓN", 0, y2)
    dato("DIRECCION", "Dirección", 0, y2 + 4, CUERPO, y3, alinear="izq")
    for campo, t, a, b in (("DISTRITO", "DISTRITO", 0.0, c1), ("PROVINCIA", "PROVINCIA", c1, c2), ("DEPARTAMENTO", "DEPARTAMENTO", c2, CUERPO)):
        rotulo(t, a, y3 - 0.5)
        dato(campo, t.capitalize(), a, y3 + 4, b, ALTO)

    # Cuerpo derecho: la lámina
    x0 = xd - xi
    f1, f2, f3, c3, c4 = 20.0, 39.75, 42.75, 29.5, CUERPO / 2
    caja(x0, 0, ANCHO, f2)
    caja(x0, f3, ANCHO, ALTO)
    L.linea("cuadro", [p(x0, f1), p(x0 + c3, f1)])
    L.linea("cuadro", [p(x0 + c3, 0), p(x0 + c3, f2)])
    L.linea("cuadro", [p(x0 + c4, f3), p(x0 + c4, ALTO)])
    rotulo("FECHA", x0, 0, H_ROTULO_MAYOR)
    dato("FECHA", "Fecha", x0, 9, x0 + c3, f1, H_FECHA)
    rotulo("ESCALA", x0, f1, H_ROTULO_MAYOR)
    dato("ESCALA", "Escala", x0, f1 + 3, x0 + c3, f2, texto="INDICADA")
    rotulo("LÁMINA", x0 + c3, 0, H_ROTULO_MAYOR)
    dato("LAMINA", "Lámina", x0 + c3, 0, ANCHO, f2 + 2, H_LAMINA, "E-")
    rotulo("ESPECIALIDAD", x0, f3)
    dato("ESPECIALIDAD", "Especialidad", x0, f3, x0 + c4, ALTO, texto="ESTRUCTURAS")
    rotulo("PLANO", x0 + c4, f3)
    dato("PLANO", "Plano", x0 + c4, f3, ANCHO, ALTO)
    return L


def lamina_a1() -> Lienzo:
    """La hoja A1 a su medida real (21.025 x 14.85 m a 1:25), con el marco a 10 mm del borde y el membrete en su esquina. El
    borde de la hoja va en una capa que no se imprime: es la ventana de ploteo."""
    L = membrete()
    L.nombre = "Lámina A1 con membrete"
    b, h = HOJA
    L.linea("cuadro", rect(-(b - 2 * MARGEN) * MM, 0.0, 0.0, (h - 2 * MARGEN) * MM), cerrado=True)
    L.linea("borde_hoja", rect(-(b - MARGEN) * MM, -MARGEN * MM, MARGEN * MM, (h - MARGEN) * MM), cerrado=True)
    return L
