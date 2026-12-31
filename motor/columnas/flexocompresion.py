"""Verificación por flexocompresión uniaxial (P-Mx, P-My) y biaxial."""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .cargas import Combinacion
from .config import CriterioDC, DiagramaPM, OpcionesDiseno
from .interaccion import MotorInteraccion

Poligono = tuple[np.ndarray, np.ndarray]     # (M, P) cerrado


@dataclass
class Demanda:
    etiqueta: str
    P: float
    Mx: float
    My: float
    dc: float = 0.0
    magnificado: bool = False


@dataclass
class ResultadoUniaxial:
    eje: str                                  # "x" (P-Mx) o "y" (P-My)
    diagramas: dict[str, Poligono]            # nominal, reducido, probable
    puntos: list[Demanda]

    def M(self, d: Demanda) -> float:
        return d.Mx if self.eje == "x" else d.My

    @property
    def dc_max(self) -> float:
        return max(p.dc for p in self.puntos)


@dataclass
class ResultadoBiaxial:
    criterio: CriterioDC
    filas: list[Demanda]
    gobernante: Demanda
    capacidad: dict[str, tuple[float, float]] = field(default_factory=dict)   # eje -> (M+, M−) a P gob.

    @property
    def dc_max(self) -> float:
        return max(f.dc for f in self.filas)

    def por_combinacion(self) -> list[Demanda]:
        """Una fila por combinación: la dirección (X-X o Y-Y) con mayor D/C."""
        mejores: dict[str, Demanda] = {}
        for f in self.filas:
            clave = f.etiqueta.rsplit(" (", 1)[0] if not f.magnificado else f.etiqueta
            if clave not in mejores or f.dc > mejores[clave].dc:
                mejores[clave] = f
        return list(mejores.values())


def momento_a_P(pol: Poligono, P: float, signo: float) -> float:
    """|M| del diagrama 2D a la carga P, del lado del signo indicado."""
    M, Pp = pol
    t = MotorInteraccion._rayo_poligono(M, Pp - P, signo, 0.0)
    return t


def diagramas(motor: MotorInteraccion, eje: str, modo: DiagramaPM) -> dict[str, Poligono]:
    f = motor.diagrama_eje if modo == DiagramaPM.EJE_NEUTRO else motor.diagrama_eje_momento
    return {t: f(eje, t) for t in ("nominal", "reducido", "probable")}


def demandas_unicas(combos: list[Combinacion]) -> list[Combinacion]:
    """Todas las combinaciones sin repetir las de gravedad (aparecen en X-X y en Y-Y)."""
    vistas, out = set(), []
    for c in combos:
        clave = c.nombre if not c.sismica else c.etiqueta
        if clave not in vistas:
            vistas.add(clave)
            out.append(c)
    return out


# Mx lo genera el sismo que actúa según el eje local 3 (Y) y My, el del 2 (X) (cargas.py): P-Mx con las combinaciones de dirección
# Y y P-My con las de X
DIRECCION_DE_EJE = {"x": "Y", "y": "X"}


def uniaxial(motor: MotorInteraccion, eje: str, combos: list[Combinacion],
             magnificado: Demanda, op: OpcionesDiseno,
             momentos: dict[str, tuple[float, float]] | None = None) -> ResultadoUniaxial:
    """momentos: etiqueta -> (Mx, My) para reemplazar los de la combinación (δ en todas)."""
    dg = diagramas(motor, eje, op.diagrama_pm)
    red = dg["reducido"]
    if op.uniaxial_por_direccion:
        lista = [c for c in combos if c.direccion == DIRECCION_DE_EJE[eje]]
    else:
        lista = demandas_unicas(combos)
    puntos = []
    for c in lista:
        mx, my = (momentos or {}).get(c.etiqueta, (c.Mux, c.Muy))
        d = Demanda(c.etiqueta, c.Pu, mx, my)
        d.dc = motor.dc_eje(d.P, mx if eje == "x" else my, red)
        puntos.append(d)
    if magnificado is not None:
        m = magnificado.Mx if eje == "x" else magnificado.My
        dm = Demanda(magnificado.etiqueta, magnificado.P, magnificado.Mx, magnificado.My, magnificado=True)
        dm.dc = max(motor.dc_eje(dm.P, m, red), motor.dc_eje(dm.P, -m, red))
        puntos.append(dm)
    return ResultadoUniaxial(eje, dg, puntos)


def _dc_bresler(motor: MotorInteraccion, d: Demanda, dx: Poligono, dy: Poligono,
                po_reducido: bool = False) -> float:
    """Carga recíproca de Bresler si Pu ≥ 0.1·f'c·Ag; si no, contorno de carga lineal.
    po_reducido=True: Po = ØPn,máx (tope) y, bajo 0.1·f'c·Ag, D/C contra la superficie a Pu."""
    p10 = 0.1 * motor.mat.fc * motor.Ag / 1000
    if d.P >= p10:
        tx = MotorInteraccion._rayo_poligono(dx[0], dx[1], d.Mx, d.P)
        ty = MotorInteraccion._rayo_poligono(dy[0], dy[1], d.My, d.P)
        phiPo = (motor.phiPn_max if po_reducido else motor.phi_c * motor.P0) / 1000
        inv = 1 / (d.P * tx) + 1 / (d.P * ty) - 1 / phiPo
        return d.P * inv
    if po_reducido:
        return motor.dc_p_constante(d.P, d.Mx, d.My)
    mx = momento_a_P(dx, d.P, math.copysign(1, d.Mx) if d.Mx else 1)
    my = momento_a_P(dy, d.P, math.copysign(1, d.My) if d.My else 1)
    return (abs(d.Mx) / mx if mx else math.inf) + (abs(d.My) / my if my else math.inf)


# Exponente del contorno de carga con el que se estima la flexión biaxial sin la superficie
EXPONENTE_CONTORNO = 1.3


def dc_2d(motor: MotorInteraccion, d: Demanda, dx: Poligono, dy: Poligono) -> float:
    """D/C estimado solo con los diagramas P-Mx y P-My: el mayor de cada eje y el contorno (Mx/ϕMnx)^α + (My/ϕMny)^α."""
    base = max(motor.dc_eje(d.P, d.Mx, dx), motor.dc_eje(d.P, d.My, dy))
    if abs(d.Mx) < 1e-9 or abs(d.My) < 1e-9:
        return base
    cx = momento_a_P(dx, d.P, math.copysign(1.0, d.Mx))
    cy = momento_a_P(dy, d.P, math.copysign(1.0, d.My))
    if cx <= 0 or cy <= 0:
        return math.inf
    a = EXPONENTE_CONTORNO
    return max(base, ((abs(d.Mx) / cx) ** a + (abs(d.My) / cy) ** a) ** (1 / a))


def biaxial_2d(motor: MotorInteraccion, combos: list[Combinacion], magnificado: Demanda, op: OpcionesDiseno,
               dx: Poligono, dy: Poligono, momentos: dict[str, tuple[float, float]] | None = None) -> ResultadoBiaxial:
    """Como biaxial(), sin generar la superficie de interacción."""
    filas = []
    for c in demandas_unicas(combos):
        mx, my = (momentos or {}).get(c.etiqueta, (c.Mux, c.Muy))
        filas.append(Demanda(c.etiqueta, c.Pu, mx, my))
    if magnificado is not None:
        filas.append(magnificado)
    for f in filas:
        f.dc = dc_2d(motor, f, dx, dy)
    return ResultadoBiaxial(op.criterio_dc, filas, max(filas, key=lambda f: f.dc))


def biaxial(motor: MotorInteraccion, combos: list[Combinacion], magnificado: Demanda,
            op: OpcionesDiseno, dx: Poligono, dy: Poligono,
            momentos: dict[str, tuple[float, float]] | None = None) -> ResultadoBiaxial:
    filas = []
    for c in demandas_unicas(combos):
        mx, my = (momentos or {}).get(c.etiqueta, (c.Mux, c.Muy))
        filas.append(Demanda(c.etiqueta, c.Pu, mx, my))
    if magnificado is not None:
        filas.append(magnificado)
    if op.criterio_dc not in (CriterioDC.BRESLER, CriterioDC.P_CONSTANTE):     # todas las combinaciones a la vez
        motor.dc_superficies(np.array([f.P for f in filas]), np.array([f.Mx for f in filas]), np.array([f.My for f in filas]))
    for f in filas:
        if op.criterio_dc == CriterioDC.BRESLER:
            f.dc = _dc_bresler(motor, f, dx, dy, op.bresler_po_reducido)
        elif op.criterio_dc == CriterioDC.P_CONSTANTE:
            f.dc = motor.dc_p_constante(f.P, f.Mx, f.My)
        else:
            f.dc = motor.dc_superficie(f.P, f.Mx, f.My)
    gob = max(filas, key=lambda f: f.dc)
    P = gob.P
    cap = {
        "X": (motor.momento_capacidad(P, 0.0), -motor.momento_capacidad(P, math.pi)),
        "Y": (motor.momento_capacidad(P, math.pi / 2), -motor.momento_capacidad(P, -math.pi / 2)),
    }
    return ResultadoBiaxial(op.criterio_dc, filas, gob, cap)
