"""Propuesta automática de armado longitudinal (sugerencia que el usuario acepta o no).

Criterios:
- Cuantía ρ ≥ ρmín (1 %) con la menor área posible (y ρ ≤ 6 %).
- Barras en todas las esquinas, todas del mismo diámetro, mayor o igual que el de las
  barras de las caras (si hace falta más acero, crecen primero las esquinas).
- Simetría: caras equivalentes (opuestas, alas iguales) con la misma cantidad de barras.
- Uniformidad: barras equiespaciadas en cada cara.
- Separación libre entre barras: ≥ máx(1.5·db, 4 cm, 1.33·TMA) (E.060 7.6.3) y ≤ s_libre_max.

La sección se describe por "caras": tramos rectos entre dos barras fijas (esquinas), con su
longitud entre centros y cuántas veces se repiten. Así el mismo algoritmo sirve para
secciones poligonales futuras: basta describir sus caras.
"""
from __future__ import annotations

import itertools
import math
from dataclasses import dataclass, field

from .config import acero
from .secciones import Seccion, SeccionCircular, SeccionL, SeccionRectangular, SeccionT
from .verificaciones import separacion

DIAMETROS = ('Ø1/2"', 'Ø5/8"', 'Ø3/4"', 'Ø1"')


@dataclass
class Cara:
    grupo: tuple[str, ...]   # argumentos del constructor que comparten la cantidad (p. ej. ("laterales_x",))
    longitud: float          # cm, entre centros de las barras de esquina que la limitan
    veces: int               # caras equivalentes con la misma cantidad de barras


@dataclass
class Propuesta:
    seccion: Seccion
    rho: float
    As: float
    esquinas: str
    caras: str
    conteo: dict[str, int]
    s_libre: tuple[float, float]           # separación libre mínima y máxima entre barras (cm)
    avisos: list[str] = field(default_factory=list)

    @property
    def texto(self) -> str:
        return (f"{self.seccion.texto_acero}  (ρ = {100 * self.rho:.2f} %, s libre "
                f"{self.s_libre[0]:.1f}–{self.s_libre[1]:.1f} cm)")


def _s_min(db: float, tma: float) -> float:
    return max(1.5 * db, 4.0, 1.33 * tma)


def _rango_n(L: float, dc: float, dl: float, s_max: float, tma: float) -> tuple[int, int] | None:
    """Cantidad de barras intermedias admisible en una cara de longitud L (entre centros)."""
    d = max(dc, dl)
    n_min = 0
    while L / (n_min + 1) - d > s_max + 1e-9:          # separación libre demasiado grande
        n_min += 1
    n_max = n_min
    while L / (n_max + 2) - d >= _s_min(d, tma) - 1e-9:
        n_max += 1
    if L / (n_min + 1) - d < _s_min(d, tma) - 1e-9:
        return None                                     # ni siquiera cabe sin barras intermedias
    return n_min, n_max


def _inset(rc: float, estribo: str, d: str) -> float:
    return rc + acero(estribo).db + acero(d).db / 2


def caras_de(sec: Seccion, dc: str) -> tuple[int, list[Cara]]:
    """(número de barras fijas, caras) de la sección para un diámetro de esquina dc."""
    i = _inset(sec.rc, sec.estribo, dc)
    if isinstance(sec, SeccionRectangular):
        caras = [Cara(("laterales_x",), sec.b - 2 * i, 2), Cara(("laterales_y",), sec.h - 2 * i, 2)]
        return 4, _unir_simetricas(caras)
    if isinstance(sec, SeccionT):
        return 10, [Cara(("alma",), sec.h - sec.tf, 2),
                    Cara(("alas",), (sec.bf - sec.bw) / 2, 4),         # izquierda y derecha, sup. e inf.
                    Cara(("ancho_alma",), sec.bw - 2 * i, 1),
                    Cara(("ancho_ala",), sec.tf - 2 * i, 2)]
    if isinstance(sec, SeccionL):
        caras = [Cara(("ala_x",), sec.bx - sec.tx, 2), Cara(("ala_y",), sec.by - sec.ty, 2),
                 Cara(("ancho_ala_x",), sec.ty - 2 * i, 1), Cara(("ancho_ala_y",), sec.tx - 2 * i, 1)]
        if math.isclose(sec.bx, sec.by) and math.isclose(sec.tx, sec.ty):   # L de alas iguales
            caras = _unir_simetricas(caras)
        return 8, caras
    raise TypeError(f"Sin descripción de caras para {type(sec).__name__}")


def _unir_simetricas(caras: list[Cara]) -> list[Cara]:
    """Une caras de igual longitud (sección simétrica): llevarán la misma cantidad de barras."""
    out: list[Cara] = []
    for c in caras:
        par = next((o for o in out if math.isclose(o.longitud, c.longitud) and o.veces == c.veces), None)
        if par is None:
            out.append(Cara(c.grupo, c.longitud, c.veces))
        else:
            par.grupo += c.grupo
            par.veces += c.veces
    return out


def _construir(sec: Seccion, dc: str, dl: str, n: dict[str, int]) -> Seccion:
    if isinstance(sec, SeccionRectangular):
        return SeccionRectangular(sec.b, sec.h, sec.rc, dc, (n["laterales_x"], dl), (n["laterales_y"], dl),
                                  sec.estribo)
    if isinstance(sec, SeccionT):
        return SeccionT(sec.bf, sec.h, sec.tf, sec.bw, sec.rc, dc, dc, alma=(n["alma"], dl),
                        ala_izquierda=(n["alas"], dl), ala_derecha=(n["alas"], dl),
                        ancho_alma=(n["ancho_alma"], dl), ancho_ala=(n["ancho_ala"], dl),
                        estribo=sec.estribo, giro=sec.giro)
    return SeccionL(sec.bx, sec.by, sec.tx, sec.ty, sec.rc, dc, dc, ala_x=(n["ala_x"], dl),
                    ala_y=(n["ala_y"], dl), ancho_ala_x=(n["ancho_ala_x"], dl),
                    ancho_ala_y=(n["ancho_ala_y"], dl), estribo=sec.estribo, giro=sec.giro)


def _elegir(candidatos: list[tuple]) -> tuple:
    """candidatos: (As, n_barras, n_diametros, desuniformidad, datos...). Entre los que no superan
    en más de `tolerancia` el área mínima, el de menos barras (barras más gruesas y fáciles de armar)."""
    As_min = min(c[0] for c in candidatos)
    cerca = [c for c in candidatos if c[0] <= As_min * (1 + TOLERANCIA_AREA) + 1e-9]
    return min(cerca, key=lambda c: (c[1], c[2], c[0], c[3]))


TOLERANCIA_AREA = 0.10      # se acepta hasta 10 % más de área para usar menos barras


_DISTRIBUCIONES: dict[tuple, list[tuple]] = {}      # por geometría: la búsqueda del armado prueba muchas cuantías


def _distribuciones(sec: Seccion, diametros, s_libre_max: float, tma: float, extra: int) -> list[tuple]:
    """Distribuciones posibles de la geometría hasta ρ = 6 %, cada una con su cuantía delante: no dependen de ρ mínimo."""
    dims = tuple(getattr(sec, k, None) for k in ("b", "h", "bf", "tf", "bw", "bx", "by", "tx", "ty"))
    clave = (type(sec).__name__, dims, sec.contorno.tobytes(), sec.rc, sec.estribo, sec.giro, tuple(diametros), s_libre_max, tma, extra)
    if clave in _DISTRIBUCIONES:
        return _DISTRIBUCIONES[clave]
    Ag = sec.ag
    candidatos = []
    for dc, dl in itertools.product(diametros, diametros):
        if acero(dl).db > acero(dc).db:                    # las esquinas, siempre las mayores
            continue
        n_fijas, caras = caras_de(sec, dc)
        rangos = []
        for c in caras:
            r = _rango_n(c.longitud, acero(dc).db, acero(dl).db, s_libre_max, tma)
            if r is None:
                break
            rangos.append(range(r[0], min(r[1], r[0] + extra) + 1))
        else:
            for ns in itertools.product(*rangos):
                n_lat = sum(n * c.veces for n, c in zip(ns, caras))
                As = n_fijas * acero(dc).area + n_lat * acero(dl).area
                rho = As / Ag
                if rho > 0.06:
                    continue
                libres = [c.longitud / (n + 1) - max(acero(dc).db, acero(dl).db) for n, c in zip(ns, caras)]
                conteo = {g: n for c, n in zip(caras, ns) for g in c.grupo}
                candidatos.append((rho, As, n_fijas + n_lat, 1 + (dc != dl) if n_lat else 1,
                                   max(libres) - min(libres), dc, dl, conteo))
    if len(_DISTRIBUCIONES) >= 64:
        _DISTRIBUCIONES.clear()
    _DISTRIBUCIONES[clave] = candidatos
    return candidatos


def sugerir_armado(sec: Seccion, rho_min: float = 0.01, diametros=DIAMETROS, s_libre_max: float = 15.0,
                   tma: float = 2.54, extra: int = 4) -> Propuesta:
    """Propuesta de armado para la geometría de `sec` (su armado actual se ignora).

    extra: barras adicionales por cara que se exploran por encima del mínimo de separación.
    """
    if isinstance(sec, SeccionCircular):
        return _sugerir_circular(sec, rho_min, diametros, s_libre_max, tma)
    candidatos = [q[1:] for q in _distribuciones(sec, diametros, s_libre_max, tma, extra) if not q[0] < rho_min - 1e-12]
    if not candidatos:
        raise ValueError("No hay distribución que cumpla ρ mínimo y separaciones con los diámetros dados")
    *_, dc, dl, n = _elegir(candidatos)
    n = dict(n)
    if not any(n.values()):
        dl = dc
    return _propuesta(_construir(sec, dc, dl, n), dc, dl, n, tma)


def _sugerir_circular(sec: SeccionCircular, rho_min, diametros, s_libre_max, tma) -> Propuesta:
    candidatos = []
    for d in diametros:
        db = acero(d).db
        rb = sec.D / 2 - sec.rc - acero(sec.estribo).db - db / 2
        for n in range(6, 61, 2):                           # mínimo 6 barras y cantidad par (simetría)
            libre = 2 * rb * math.sin(math.pi / n) - db
            if libre < _s_min(db, tma) - 1e-9:
                break
            if libre > s_libre_max + 1e-9:
                continue
            As = n * acero(d).area
            if As / sec.ag < rho_min - 1e-12 or As / sec.ag > 0.06:
                continue
            candidatos.append((As, n, 1, 0.0, d, n))
    if not candidatos:
        raise ValueError("No hay distribución circular que cumpla ρ mínimo y separaciones")
    *_, d, n = _elegir(candidatos)
    nueva = SeccionCircular(sec.D, sec.rc, (n, d), estribo=sec.estribo)
    return _propuesta(nueva, d, d, {"barras": n}, tma)


def _propuesta(sec: Seccion, dc: str, dl: str, n: dict[str, int], tma: float) -> Propuesta:
    # separaciones libres reales entre barras vecinas (cada barra con su más cercana)
    libres = []
    for a in sec.barras:
        libres.append(min(math.hypot(a.x - b.x, a.y - b.y) - a.db / 2 - b.db / 2
                          for b in sec.barras if b is not a))
    avisos = []
    sep = separacion(sec, tma)
    if not sep.cumple:
        avisos.append(f"separación libre {sep.s_libre_min:.1f} < {sep.requerido:.1f} cm")
    return Propuesta(sec, sec.cuantia, sec.ast, dc, dl, n, (min(libres), max(libres)), avisos)
