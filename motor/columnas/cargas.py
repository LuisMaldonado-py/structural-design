"""Cargas de servicio y combinaciones de diseño E.060 (tonf, tonf·m).

Convención: P > 0 compresión. Mx: momento alrededor del eje X (lo genera el
sismo en Y); My: alrededor de Y. Vx: cortante en dirección X (va con My).
"""
from __future__ import annotations

from dataclasses import dataclass, field

from .config import COMBINACIONES_E060, FACTOR_AMPLIFICACION_SISMO


@dataclass
class Fuerzas:
    P: float = 0.0
    Mx: float = 0.0
    My: float = 0.0
    Vx: float = 0.0
    Vy: float = 0.0

    def __add__(self, o: "Fuerzas") -> "Fuerzas":
        return Fuerzas(self.P + o.P, self.Mx + o.Mx, self.My + o.My, self.Vx + o.Vx, self.Vy + o.Vy)

    def __mul__(self, k: float) -> "Fuerzas":
        return Fuerzas(k * self.P, k * self.Mx, k * self.My, k * self.Vx, k * self.Vy)

    __rmul__ = __mul__


@dataclass
class CargasServicio:
    CM: Fuerzas = field(default_factory=Fuerzas)
    CV: Fuerzas = field(default_factory=Fuerzas)
    SX: Fuerzas = field(default_factory=Fuerzas)
    SY: Fuerzas = field(default_factory=Fuerzas)
    SZ: Fuerzas | None = None       # sismo vertical, opcional
    # Columna girada 90° en planta (su eje local 2 va con Y global): SX actúa según el eje 3 y SY, según el 2
    cruzados: bool = False

    @classmethod
    def desde_tabla(cls, filas: dict[str, tuple[float, float, float, float, float]]) -> "CargasServicio":
        """filas: {'CM': (P, Mx, My, Vx, Vy), ...}"""
        return cls(**{k: Fuerzas(*v) for k, v in filas.items()})

    @classmethod
    def desde_etabs(cls, filas: dict[str, tuple[float, float, float, float, float, float]]) -> "CargasServicio":
        """filas: {'CM': (P, V2, V3, T, M2, M3), ...} tal como las entrega ETABS
        (P negativo en compresión, ejes locales 2 ‖ X y 3 ‖ Y)."""
        conv = {k: Fuerzas(P=-p, Mx=m2, My=m3, Vx=v2, Vy=v3) for k, (p, v2, v3, _t, m2, m3) in filas.items()}
        return cls(**conv)


@dataclass
class Combinacion:
    nombre: str
    direccion: str          # eje local en que actúa el sismo: "X" (2: V2 y M33) o "Y" (3: V3 y M22)
    f: Fuerzas              # fuerzas amplificadas
    f25: Fuerzas            # misma combinación con 2.5·S (Art. 21.4.3)
    sismica: bool
    sismo: str = ""         # sismo que lleva: "X" (SX) o "Y" (SY); el de su dirección, salvo en una columna girada 90°

    def __post_init__(self) -> None:
        self.sismo = self.sismo or self.direccion

    @property
    def Pu(self) -> float:
        return self.f.P

    @property
    def Mux(self) -> float:
        return self.f.Mx

    @property
    def Muy(self) -> float:
        return self.f.My

    @property
    def V(self) -> float:
        """Cortante de la dirección (Vx para X-X, Vy para Y-Y)."""
        return self.f.Vx if self.direccion == "X" else self.f.Vy

    @property
    def V25(self) -> float:
        return self.f25.Vx if self.direccion == "X" else self.f25.Vy

    @property
    def etiqueta(self) -> str:
        return f"{self.nombre} ({self.sismo}-{self.sismo})"


def combinaciones(c: CargasServicio, tabla=COMBINACIONES_E060) -> list[Combinacion]:
    """Combinaciones por sismo: primero las de SX, luego las de SY, cada una con el eje local en que actúa.

    Con sismo vertical, cada combinación con sismo se desdobla: el vertical se suma y se resta.
    En la combinación con 2.5·S solo se amplifica el sismo horizontal.
    """
    out = []
    for sismo, S in (("X", c.SX), ("Y", c.SY)):
        direccion = {"X": "Y", "Y": "X"}[sismo] if c.cruzados else sismo
        for nombre, fcm, fcv, fcs in tabla:
            base = fcm * c.CM + fcv * c.CV
            variantes = [(f"{nombre} + CSV", c.SZ), (f"{nombre} - CSV", -1.0 * c.SZ)] if fcs and c.SZ else [(nombre, Fuerzas())]
            for nom, sz in variantes:
                out.append(Combinacion(nom, direccion, base + fcs * S + sz,
                                       base + (FACTOR_AMPLIFICACION_SISMO * fcs) * S + sz, fcs != 0, sismo))
    return out
