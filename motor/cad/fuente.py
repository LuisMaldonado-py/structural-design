# -*- coding: utf-8 -*-
"""Ancho real de un texto en ROMANS (romans.shx, la Roman Simplex de Hershey) en AutoCAD.

Cada carácter con su avance en unidades de la fuente, cuya altura de mayúsculas es 21 («1» = 20, «m» = 30, «.» = 10).
Es la misma tabla de la app (desktop_app/src/lib/fuenteRomans.ts): los cuadros y rótulos se acomodan con el ancho que
AutoCAD de verdad dibuja.
"""
from __future__ import annotations

import re
from typing import Dict, List

# Avance de los caracteres ASCII 32 («espacio») a 126 («~»)
AVANCE: List[int] = [
    16, 10, 16, 21, 20, 24, 26, 10, 14, 14, 16, 26, 10, 26, 10, 22, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 10, 10, 24, 26, 24, 18,
    27, 18, 21, 21, 21, 19, 18, 21, 22, 8, 16, 21, 17, 24, 22, 22, 21, 22, 21, 20, 16, 22, 18, 24, 20, 18, 20, 14, 14, 14, 16, 16,
    10, 19, 19, 18, 19, 18, 12, 19, 19, 8, 10, 17, 8, 30, 19, 19, 19, 19, 13, 17, 12, 19, 16, 22, 17, 16, 17, 14, 8, 14, 24,
]
ALTO = 21
# Fuera de la tabla: Ø (%%c) como una O, ° y ² como un dígito chico, el resto como una minúscula media
OTROS: Dict[str, int] = {"Ø": 22, "ø": 22, "°": 14, "²": 14, "³": 14, "Δ": 20, "φ": 20, "□": 22, "⊐": 22, "Ñ": 22, "ñ": 19}


# Arial (membrete de las láminas): avance de cada carácter en 2048 por em, con las mayúsculas de 1466
AVANCE_ARIAL: Dict[str, int] = {c: a for a, cs in {
    1366: "ABEKPSVXYÁÉ&", 1479: "CDHNÑRUÚÜ", 1251: "FTZ", 1593: "GOQÓ", 569: "IÍ .,/;:", 1024: "J", 1139: "L0123456789#", 1706: "M",
    1933: "W", 682: "-()", 819: "°", 727: '"', 391: "'"}.items() for c in cs}
ALTO_ARIAL = 1466


def ancho_arial(texto: str, h: float) -> float:
    """Ancho del texto con mayúsculas de altura ``h`` en Arial."""
    return sum(AVANCE_ARIAL.get(c, 1139) for c in texto) / ALTO_ARIAL * h


def ancho_romans(texto: str, h: float, factor: float = 1.0) -> float:
    """Ancho del texto de altura ``h`` en ROMANS, con su factor de ancho. «%%C» cuenta como Ø; «%%U» no ocupa."""
    t = re.sub(r"%%[cC]", "Ø", texto).replace("%%U", "").replace("%%u", "")
    u = sum(AVANCE[ord(c) - 32] if 32 <= ord(c) <= 126 else OTROS.get(c, 19) for c in t)
    return u / ALTO * h * factor
