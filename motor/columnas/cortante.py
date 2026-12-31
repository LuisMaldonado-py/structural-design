"""Diseño por cortante: cortante de diseño por capacidad y resistencia ØVn.

Cortante de diseño (por combinación y dirección):
- Muros / dual I (Art. 21.4.3): Vud = menor entre Vn = (Mni + Mns)/ln con Mn nominal
  y V2.5·S (sismo amplificado por 2.5); nunca menor que el Vu del análisis.
- Pórticos / dual II (Art. 21.6.5.1): Vud = Vpr = 2·Mpr/ln (Mpr = 1.25·Mn; criterio ACI: 1.25·fy, Ø = 1) y nunca
  menor que el Vu del análisis (o V2.5·S como mínimo, con vud_minimo_porticos).
El cortante en X (Vx) va con el momento My, por lo que se usa el diagrama P-My.

Resistencia (Art. 11.3): cada dirección se verifica sobre un rectángulo principal
y uno secundario (T y L), con d hasta la barra más alejada (0.8·D en la circular) y Nu
repartida según el área.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from .cargas import Combinacion
from .config import FACTORES_PHI, OpcionesDiseno
from .estribos import ElementoTransversal, av_por_rectangulo
from .materiales import Materiales
from .secciones import RectCorte, Seccion

FY_CORTE_MAX = 4200.0       # kgf/cm², fy del refuerzo por cortante (E.060 11.5.2)


@dataclass
class FilaCapacidad:
    combinacion: str
    Pu: float
    Mn: float           # momento (nominal o probable) proyectado a Pu
    Vn: float           # 2·Mn / ln
    Vu: float           # análisis
    V25: float          # con 2.5·S
    Vud: float
    phiVn: float = math.nan   # resistencia con el Pu de esta combinación (Vc depende de Pu)
    dc: float = math.nan      # Vud / ØVn de esta combinación


@dataclass
class AporteRect:
    rol: str
    bw: float
    d: float
    Nu: float
    Ag: float
    Vc: float
    Av: float
    Vs: float
    Vs_max: float
    phi: float

    @property
    def phiVc(self) -> float:
        return self.phi * self.Vc

    @property
    def phiVn(self) -> float:
        return self.phi * (self.Vc + min(self.Vs, self.Vs_max))


@dataclass
class ResultadoCorte:
    direccion: str
    filas: list[FilaCapacidad]
    Vud: float
    Pu_asociado: float
    s: float
    aportes: list[AporteRect] = field(default_factory=list)
    considera_secundario: bool = True
    # Combinación de mayor D/C (con su Pu): puede no ser la de Vud máximo, porque Vc baja con menos compresión
    rige: FilaCapacidad | None = None

    @property
    def usados(self) -> list[AporteRect]:
        return self.aportes if self.considera_secundario else self.aportes[:1]

    @property
    def phiVc(self) -> float:
        return sum(a.phiVc for a in self.usados)

    @property
    def phiVn(self) -> float:
        return sum(a.phiVn for a in self.usados)

    @property
    def dc(self) -> float:
        """El mayor D/C de todas las combinaciones, no solo el de la de Vud máximo."""
        return self.rige.dc if self.rige is not None else self.dc_vud

    @property
    def dc_vud(self) -> float:
        """D/C de la combinación de Vud máximo."""
        return self.Vud / self.phiVn if self.phiVn > 0 else math.inf


def vc(fc: float, Nu: float, Ag: float, bw: float, d: float) -> float:
    """Art. 11.3.1.2 (compresión) / 11.3.2.3 (tracción). kgf, cm. Nu > 0 compresión (kgf)."""
    if Nu >= 0:
        return 0.53 * math.sqrt(fc) * (1 + Nu / (140 * Ag)) * bw * d
    return max(0.53 * math.sqrt(fc) * (1 + Nu / (35 * Ag)) * bw * d, 0.0)


def cortante_diseno(combos: list[Combinacion], direccion: str, hn: float, op: OpcionesDiseno,
                    m_capacidad) -> tuple[list[FilaCapacidad], float, float]:
    """m_capacidad(P) -> momento máximo (nominal o probable) del diagrama asociado a la dirección (eje local).

    Mpr (21.6.5.1) o Mn (21.4.3) de cada combinación: el del diagrama a su propio Pu (criterio de Luis, como su hoja), el
    mayor de los dos sentidos.
    Devuelve las filas y el Vud máximo con su Pu; la combinación que gobierna la elige `gobernante` por D/C.
    """
    filas = []
    for c in combos:
        if c.direccion != direccion:
            continue
        Mn = m_capacidad(c.Pu)
        Vn = 2 * Mn / hn
        Vu, V25 = abs(c.V), abs(c.V25)
        if op.sistema_en(direccion).es_porticos:
            Vud = max(Vn, V25 if op.vud_minimo_porticos == "V2.5S" else Vu)
        else:
            Vud = min(Vn, V25)
            if op.vud_muros_no_menor_vu:
                Vud = max(Vud, Vu)
        filas.append(FilaCapacidad(c.etiqueta, c.Pu, Mn, Vn, c.V, c.V25, Vud))
    gob = max(filas, key=lambda f: f.Vud)
    return filas, gob.Vud, gob.Pu


def gobernante(filas: list[FilaCapacidad], sec: Seccion, mat: Materiales, elementos: list[ElementoTransversal],
               direccion: str, s: float, op: OpcionesDiseno) -> tuple[FilaCapacidad, list[AporteRect]]:
    """Combinación que gobierna el cortante: la de mayor D/C, cada una con su propio Pu.

    Vc depende de Pu (Art. 11.3.1.2 / 11.3.2.3): una combinación con poca compresión o en tracción (0.9D ± S)
    puede tener menos Vud que otra y aun así mayor D/C. Por eso se verifican todas, no solo la de mayor Vud.
    Guarda ØVn y D/C en cada fila. A igual D/C, gobierna la de mayor Vud. Con ``corte_por_dc=False``
    gobierna la de mayor Vud, aunque el D/C de cada fila se informa igual.
    """
    mejor: tuple[FilaCapacidad, list[AporteRect]] | None = None
    # Los rectángulos y sus ramas no dependen de Pu: se cuentan una vez para todas las combinaciones
    corte = (sec.rects_corte(direccion), av_por_rectangulo(sec, elementos, direccion)) if filas else None
    for f in filas:
        aportes = resistencia(sec, mat, elementos, direccion, f.Pu, s, op, corte)
        usados = aportes if op.aporte_secundario else aportes[:1]
        f.phiVn = sum(a.phiVn for a in usados)
        f.dc = f.Vud / f.phiVn if f.phiVn > 0 else (math.inf if f.Vud > 1e-9 else 0.0)
        clave = (f.dc, f.Vud) if op.corte_por_dc else (f.Vud, 0.0)
        if mejor is None or clave > ((mejor[0].dc, mejor[0].Vud) if op.corte_por_dc else (mejor[0].Vud, 0.0)):
            mejor = (f, aportes)
    if mejor is None:
        raise ValueError(f"No hay combinaciones de cortante en la dirección {direccion}")
    return mejor


def resistencia(sec: Seccion, mat: Materiales, elementos: list[ElementoTransversal],
                direccion: str, Pu: float, s: float, op: OpcionesDiseno,
                corte: tuple[list[RectCorte], list[float]] | None = None) -> list[AporteRect]:
    """``corte``: rectángulos resistentes y su área de ramas, si ya se contaron."""
    phi = FACTORES_PHI[op.norma_cortante].cortante
    rects, av = corte or (sec.rects_corte(direccion), av_por_rectangulo(sec, elementos, direccion))
    unico = len(rects) == 1
    out = []
    for r, a in zip(rects, av):
        Ag = sec.ag if unico else r.area
        Nu = Pu if unico else Pu * r.area / sec.ag
        bw, d = r.bw, r.d
        Vc = vc(mat.fc, Nu * 1000, Ag, bw, d) / 1000
        Vs = a * min(mat.fyh, FY_CORTE_MAX) * d / s / 1000
        Vs_max = 2.1 * math.sqrt(mat.fc) * bw * d / 1000
        out.append(AporteRect(r.rol, bw, d, Nu, Ag, Vc, a, Vs, Vs_max, phi))
    return out
