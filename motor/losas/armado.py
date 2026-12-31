# -*- coding: utf-8 -*-
"""Armado de una franja de losa de varios tramos: selección de barras y cortes.

Aligerada (por vigueta, hasta 2 barras por cara):
- Inferior: una barra corrida en todos los tramos (la que da menos acero en total) y un bastón donde el tramo pide más.
- Superior: bastones en cada apoyo para el mayor As requerido de sus dos caras; un mismo bastón sirve a los dos tramos.
Maciza (por metro), con el espaciamiento S de la malla (20 cm: casa con las viguetas @ 40 del aligerado vecino):
- Malla inferior corrida Ø@S con 0.0012·b·h y malla superior con 0.0006·b·h: el mismo diámetro a 2S, el diámetro
  anterior a S, o igual a la inferior en luces grandes. Entre las dos suman el 0.0018 de 9.7.2.
- Bastones Ø@2S o Ø@S intercalados donde el momento pide más; arriba, en los apoyos, hasta cubrir al menos 0.0012.

Cortes exactos del diagrama de momentos: punto teórico más máx(d, 12·db) (E.060 12.10.3) y no menos de ld desde la
sección crítica (12.10.4). Al menos 1/3 del acero negativo del apoyo pasa el punto de inflexión máx(d, 12·db, ln/16)
(12.12.3): el bastón superior más largo o, en la maciza, la malla corrida si llega a ese tercio y, si no, el bastón
que lo completa.
Cortes por coeficientes (ConfiguracionLosas.criterio_corte): superior a ln/3 de la cara en un apoyo con continuidad y a
ln/5 en el extremo, el segundo bastón 0.40 m más corto; inferior desde ln/5 − máx(d, 12·db) de un apoyo con continuidad
y ln/7 − máx(d, 12·db) del extremo; nunca menos de ld; a múltiplos de 10 cm. Con ``cortes_diagrama``, donde el diagrama
con que se diseña (la envolvente, si hay alternancia de la carga viva) pide más, el corte se alarga hasta el exacto.
Redondeo a 5 cm (10 con coeficientes): los largos superiores hacia arriba y el inicio de los bastones inferiores hacia abajo.
El ensanche se mide en ladrillos enteros (30 cm).
"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from ..cimentacion.armado import ld_gancho, ld_recto, texto_s
from ..core.constantes import TABLA_ACEROS
from .diseno import Material, SeccionDiseno, phi_mn

Barras = List[Tuple[int, str]]
PASO = 0.05                     # m, múltiplo de los largos de corte (ConfiguracionLosas.paso_corte; fijar_paso)
HOLGURA_AS = 0.02            # un armado 2 % por debajo del requerido se acepta (Ø3/8"@.20 en maciza de 20 cm)
COEF_SUPERIOR = (3.0, 5.0)   # cortes por coeficientes: ln/3 en un apoyo con continuidad, ln/5 en el extremo
COEF_INFERIOR = (5.0, 7.0)   # ln/5 y ln/7, menos máx(d, 12·db)
RECORTE_SEGUNDO = 0.40       # m, el segundo bastón superior respecto al primero (cortes por coeficientes)
ENTRADA_APOYO = 0.15         # m, lo que entra el acero inferior en un apoyo (E.060 12.11.1)
S_MAX_MACIZA = 0.40          # m (9.8.1: 3h y 40 cm)
S_MIN = 0.10
LADRILLO = 0.30              # m, largo del ladrillo de techo: el ensanche retira ladrillos enteros
DIAMETRO_MENOR = {'8mm': '6mm', '3/8"': '8mm', '1/2"': '3/8"', '5/8"': '1/2"'}

Acero = Dict[str, Any]       # {"d", "s" (None: una barra por vigueta), "as" (cm² por vigueta o por metro), "texto"}


def barra(d: str, n: int = 1) -> Acero:
    """``n`` barras iguales que se cortan juntas: una por nervio de la doble vigueta."""
    return {"d": d, "s": None, "as": n * TABLA_ACEROS[d]["area"], "texto": f"{n}Ø{d}", "n": n}


def malla_de(d: str, s: float) -> Acero:
    return {"d": d, "s": round(s, 3), "as": TABLA_ACEROS[d]["area"] / s, "texto": f"Ø{d}@{texto_s(s)}"}


def mallas(diametros: Sequence[str], espaciados: Sequence[float], as_min: float = 0.0) -> List[Acero]:
    """Mallas Ø@s posibles de menor a mayor acero, con al menos ``as_min`` (cm²/m)."""
    ops = [malla_de(d, s) for d in diametros if d in TABLA_ACEROS for s in espaciados if s >= S_MIN - 1e-9]
    return sorted((o for o in ops if o["as"] >= as_min * (1 - HOLGURA_AS)), key=lambda o: (o["as"], -o["s"]))


def malla_superior(base: Acero, criterio: str, as_min: float, s_max: float) -> Acero:
    """Malla superior corrida a partir de la inferior: «2s» (mismo Ø al doble), «menor» (Ø anterior a S) o «igual»."""
    ops = {"2s": malla_de(base["d"], 2 * base["s"]), "menor": malla_de(DIAMETRO_MENOR.get(base["d"], base["d"]), base["s"]), "igual": dict(base)}
    for c in (criterio, "2s", "menor", "igual"):
        o = ops.get(c)
        if o and o["s"] <= s_max + 1e-9 and o["as"] >= as_min * (1 - HOLGURA_AS):
            return o
    return dict(base)


def leer(t: Any) -> Optional[List[Acero]]:
    """Armado escrito como en el plano: «1Ø1/2" + 1Ø3/8"» (una entrada por barra, la mayor primero) o «Ø3/8"@.20».
    Texto vacío: sin acero ([]); None si no se entiende."""
    if not isinstance(t, str):
        return None
    if not t.strip() or t.strip() in ("-", "—"):
        return []
    out: List[Acero] = []
    for parte in t.split("+"):
        m = re.fullmatch(r"\s*(\d*)\s*Ø\s*([^@]+?)\s*(?:@\s*(\d*\.?\d+))?\s*", parte)
        if not m or m.group(2) not in TABLA_ACEROS:
            return None
        if m.group(3):
            out.append(malla_de(m.group(2), float(m.group(3))))
        else:
            out += [barra(m.group(2))] * int(m.group(1) or 1)
    return sorted(out, key=lambda o: -TABLA_ACEROS[o["d"]]["diam"])


def ladrillos(x: float) -> float:
    """Largo del ensanche: ladrillos enteros."""
    return round(max(1, math.ceil(x / LADRILLO - 1e-6)) * LADRILLO, 3)


def area(b: Barras) -> float:
    return sum(n * TABLA_ACEROS[d]["area"] for n, d in b)


def db(d: str) -> float:
    """Diámetro en m."""
    return TABLA_ACEROS[d]["diam"] / 100


def texto(b: Barras) -> str:
    return " + ".join(f"{n}Ø{d}" for n, d in b) if b else "—"


def opciones(diametros: Sequence[str], max_barras: int = 2) -> List[Barras]:
    """Combinaciones de hasta ``max_barras`` barras por vigueta, de menor a mayor área (el mayor diámetro primero)."""
    ds = sorted({d for d in diametros if d in TABLA_ACEROS}, key=lambda d: TABLA_ACEROS[d]["diam"])
    out: List[Barras] = [[(1, d)] for d in ds]
    if max_barras >= 2:
        for i, d1 in enumerate(ds):
            out.append([(2, d1)])
            out += [[(1, d2), (1, d1)] for d2 in ds[i + 1:]]
    return sorted(out, key=area)


def elegir(as_req: float, ops: List[Barras], as_max: float = math.inf) -> Optional[Barras]:
    """La combinación de menor área que cubre ``as_req`` sin pasar de ``as_max``."""
    return next((o for o in ops if area(o) >= as_req * (1 - HOLGURA_AS) and area(o) <= as_max + 1e-9), None)


def malla(as_req: float, h: float, diametros: Sequence[str], paso: float = 0.025) -> Optional[Dict[str, Any]]:
    """Losa maciza: Ø@s por metro con el menor acero colocado; s ≤ 3h y 40 cm (E.060 9.8.1), s ≥ 10 cm."""
    s_max = min(3 * h, S_MAX_MACIZA)
    mejor: Optional[Dict[str, Any]] = None
    for d in diametros:
        ab = TABLA_ACEROS[d]["area"]
        s = s_max if as_req <= 0 else min(s_max, ab / (as_req * (1 - HOLGURA_AS)))
        s = math.floor(s / paso + 1e-9) * paso
        if s < S_MIN - 1e-9:
            continue
        col = ab / s
        if mejor is None or col < mejor["as"] - 1e-9:
            mejor = {"d": d, "s": round(s, 3), "as": col, "texto": f"Ø{d}@{texto_s(s)}"}
    return mejor


def fijar_paso(paso: float) -> None:
    """Múltiplo de los largos de corte de este diseño (5 o 10 cm)."""
    global PASO
    PASO = paso if paso in (0.05, 0.10) else 0.05


def arriba(x: float) -> float:
    return round(math.ceil(x / PASO - 1e-6) * PASO, 3)


def abajo(x: float) -> float:
    return round(math.floor(x / PASO + 1e-6) * PASO, 3)


def cruce(x: np.ndarray, y: np.ndarray, valor: float) -> Optional[float]:
    """Primer x (en el orden dado) donde y deja de ser menor que ``valor``; None si nunca lo alcanza."""
    if not len(x) or y[0] >= valor:
        return float(x[0]) if len(x) else None
    for k in range(1, len(x)):
        if y[k] >= valor:
            t = (valor - y[k - 1]) / (y[k] - y[k - 1]) if y[k] != y[k - 1] else 0.0
            return float(x[k - 1] + t * (x[k] - x[k - 1]))
    return None


def largo_superior(dist: np.ndarray, M: np.ndarray, grupos: List[Tuple[float, str]], sec: SeccionDiseno, mat: Material,
                   ln: float, volado: bool = False, as_corrido: float = 0.0, coef: Optional[float] = None,
                   segun_diagrama: bool = True) -> List[float]:
    """Largo desde la cara del apoyo (m) de cada grupo de bastones superiores, del más largo al más corto.

    ``dist``: distancia desde la cara hacia el tramo; ``M``: momento último en esas secciones (negativo junto al apoyo);
    ``grupos``: [(área en cm², diámetro)] en el orden en que se cortan (el primero es el más largo);
    ``as_corrido``: acero superior que sigue de largo (malla de la maciza); ``coef``: cortes por coeficientes, ln/coef;
    ``segun_diagrama``: con coeficientes, alargados donde el diagrama pide más."""
    d = sec.d / 100
    lds = [max(ld_recto(q, mat.fc, mat.fy), 0.30) for _, q in grupos]
    if volado:                        # el acero negativo cubre todo el volado
        return [arriba(ln)] * len(grupos)
    if coef and not segun_diagrama:
        return [min(arriba(max(ln / coef - RECORTE_SEGUNDO * k, lds[k])), arriba(ln)) for k in range(len(grupos))]
    # 12.12.3: 1/3 del acero negativo total pasa la inflexión máx(d, 12·db, ln/16). Sin malla corrida, el primer grupo;
    # con malla corrida que no llega a ese tercio, el grupo que lo completa
    total = as_corrido + sum(a for a, _ in grupos)
    tercio = -1
    if as_corrido < total / 3 - 1e-9:
        acum = as_corrido
        for k, (a, _) in enumerate(grupos):
            acum += a
            if acum >= total / 3 - 1e-9:
                tercio = k
                break
    x_inf = cruce(dist, M, 0.0)                                      # punto de inflexión
    out: List[float] = []
    for k, (_, q) in enumerate(grupos):
        # Capacidad que queda al cortar este grupo: la de los más largos (ninguno para el primero)
        resto = phi_mn(as_corrido + sum(a for a, _ in grupos[:k]), sec, mat, False)
        x_teo = cruce(dist, M, -resto)
        if x_teo is None:
            out.append(arriba(ln))            # momento negativo en todo el tramo: bastón corrido hasta el otro apoyo
            continue
        ext = max(d, 12 * db(q))
        x = x_teo + (max(ext, ln / 16) if k == tercio and as_corrido <= 0 else ext)
        if k == tercio and as_corrido > 0:
            x = max(x, (x_inf if x_inf is not None else ln) + max(ext, ln / 16))
        if coef:
            x = max(x, ln / coef - RECORTE_SEGUNDO * k)
        out.append(min(arriba(max(x, lds[k])), arriba(ln)))
    return out


def tramo_inferior(s: np.ndarray, M: np.ndarray, a: float, b: float, cap_corrido: float, barra: str, sec: SeccionDiseno,
                   mat: Material, coefs: Tuple[Optional[float], Optional[float]] = (None, None),
                   segun_diagrama: bool = True) -> Tuple[float, float]:
    """Inicio y fin (m, a lo largo de la franja) del bastón inferior del tramo entre las caras ``a`` y ``b``. Si el
    diagrama no pasa de lo que da el corrido (bastón fijado a mano), los puntos teóricos son la sección del máximo.
    ``coefs`` (izquierda, derecha): cortes por coeficientes, a ln/coef de cada cara; ``segun_diagrama``: alargados donde
    el diagrama pide más."""
    d = sec.d / 100
    ext = max(d, 12 * db(barra))
    ld = ld_recto(barra, mat.fc, mat.fy)
    x_max = float(s[int(np.argmax(M))])
    sobre = np.where(M > cap_corrido + 1e-9)[0]
    if not len(sobre):
        x_izq = x_der = x_max
    else:
        k0, k1 = int(sobre[0]), int(sobre[-1])
        x_izq = s[k0] if k0 == 0 else s[k0 - 1] + (cap_corrido - M[k0 - 1]) / (M[k0] - M[k0 - 1]) * (s[k0] - s[k0 - 1])
        x_der = s[k1] if k1 == len(s) - 1 else s[k1] + (M[k1] - cap_corrido) / (M[k1] - M[k1 + 1]) * (s[k1 + 1] - s[k1])
    if coefs[0]:
        x_coef = a + (b - a) / coefs[0]
        x_izq = min(x_izq, x_coef) if segun_diagrama else x_coef
    if coefs[1]:
        x_coef = b - (b - a) / coefs[1]
        x_der = max(x_der, x_coef) if segun_diagrama else x_coef
    x0 = a + abajo(max(0.0, min(x_izq - ext, x_max - ld) - a))
    x1 = b - abajo(max(0.0, b - max(x_der + ext, x_max + ld)))
    return round(x0, 3), round(x1, 3)


def capacidad_cara(a: float, b: float, barras: Sequence[Dict[str, Any]], cara: str, sec: SeccionDiseno, mat: Material) -> List[List[float]]:
    """φMn del acero de una cara entre a y b, como en vigas: cada barra aporta en proporción a lo que lleva desarrollado
    desde su extremo (lineal en ld, o en ldg si termina en gancho). Polilínea [x, φMn]."""
    bs = []
    for q in barras:
        if q["cara"] != cara or q["x1"] <= a or q["x0"] >= b:
            continue
        ld = max(ld_recto(q["d"], mat.fc, mat.fy), 0.05)
        ldg = max(ld_gancho(q["d"], mat.fc, mat.fy), 0.05)
        bs.append((q["x0"], q["x1"], q["as"], ldg if q["gancho0"] else ld, ldg if q["gancho1"] else ld))
    xs = sorted({a, b} | {x for x0, x1, _, l0, l1 in bs for x in (x0, x0 + l0, x1 - l1, x1) if a < x < b})
    return [[x, phi_mn(sum(ar * min(1.0, max(0.0, min((x - x0) / l0, (x1 - x) / l1))) for x0, x1, ar, l0, l1 in bs), sec, mat, cara == "inf")]
            for x in xs]


def ganchos(barra: str, mat: Material) -> Dict[str, float]:
    """Gancho estándar a 90° de una barra: longitud de desarrollo ldg y pata 12·db + radio (m), redondeada a 5 cm."""
    return {"ldg": round(ld_gancho(barra, mat.fc, mat.fy), 3), "pata": arriba(16 * db(barra))}
