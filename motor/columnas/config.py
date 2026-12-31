"""Opciones, catálogos y parámetros del motor.

Todo lo que en la futura interfaz será lista desplegable o switch vive aquí,
como Enum (listas) o como campo bool / tupla de valores admitidos.
Unidades internas: kgf, cm (resultados en tonf, tonf·m).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

from ..core.constantes import TABLA_ACEROS


# ----------------------------------------------------------------------------
# Listas desplegables
# ----------------------------------------------------------------------------
class Norma(str, Enum):
    """Norma con la que se calculan los factores Ø (diagrama y cortante)."""
    E060 = "E.060"
    ACI318 = "ACI 318-25"


class Sistema(str, Enum):
    """Sistema estructural (define capítulo 21.4 o 21.6 de la E.060)."""
    PORTICOS = "SPE"            # pórticos  -> 21.6
    DUAL_II = "Dual tipo II"    # -> 21.6
    DUAL_I = "Dual tipo I"      # -> 21.4
    MUROS = "SME"               # muros estructurales -> 21.4

    @property
    def es_porticos(self) -> bool:
        """True si rige 21.6 (pórticos y dual tipo II)."""
        return self in (Sistema.PORTICOS, Sistema.DUAL_II)


class Transversal(str, Enum):
    ESTRIBOS = "Estribos"
    ESPIRAL = "Espiral"         # solo sección circular


class TipoSeccion(str, Enum):
    RECTANGULAR = "R"
    T = "T"
    L = "L"
    CIRCULAR = "C"
    DIBUJADA = "P"              # contorno cualquiera (seccion_libre.SeccionLibre)


class CriterioDC(str, Enum):
    """Criterio del D/C biaxial."""
    RADIAL = "Radial (P, Mx, My)"                 # rayo desde el origen: excentricidad constante
    P_CONSTANTE = "Contra la superficie"          # |M| / M capacidad a la misma Pu
    BRESLER = "Bresler"


class DiagramaPM(str, Enum):
    """Cómo se obtiene el diagrama P-M de cada eje."""
    EJE_NEUTRO = "Por orientación del eje neutro"     # ángulo del eje neutro como parámetro
    MOMENTO = "Por dirección del momento"             # corte de la superficie (My = 0 / Mx = 0)


class TipoElemento(str, Enum):
    ESTRIBO = "Estribo"
    GRAPA = "Grapa"
    ROMBO = "Rombo"
    ZUNCHO = "Zuncho"           # estribo circular / espiral


class Rectangulo(str, Enum):
    """Rectángulo resistente al que aporta un elemento transversal (T y L)."""
    AUTO = "Auto"
    PRINCIPAL = "Principal"
    SECUNDARIO = "Secundario"


GIROS = (0, 90, 180, 270)                     # giro de la sección T y L (grados)
DIFERENCIAS_ESPACIAMIENTO = (5, 10, 15)       # cm
ESPACIAMIENTOS_NUDO = (5, 10, 15)             # cm


# ----------------------------------------------------------------------------
# Catálogo de aceros comerciales
# ----------------------------------------------------------------------------
@dataclass(frozen=True)
class Diametro:
    nombre: str
    area: float     # cm2
    db: float       # cm


def _catalogo() -> dict[str, Diametro]:
    """La tabla única (core/constantes.py) con los nombres de este módulo: «Ø» en los diámetros en pulgadas."""
    cat = {}
    for d, q in TABLA_ACEROS.items():
        if q["area"] > 0:
            nombre = f"Ø{d}" if d.endswith('"') else d
            cat[nombre] = Diametro(nombre, q["area"], q["diam"])
    cat["#5"] = Diametro("#5", TABLA_ACEROS['5/8"']["area"], TABLA_ACEROS['5/8"']["diam"])
    return cat


ACEROS: dict[str, Diametro] = _catalogo()


def acero(nombre: str) -> Diametro:
    try:
        return ACEROS[nombre]
    except KeyError:
        raise KeyError(f"Diámetro '{nombre}' no está en el catálogo ACEROS") from None


# ----------------------------------------------------------------------------
# Factores de reducción Ø
# ----------------------------------------------------------------------------
@dataclass(frozen=True)
class FactoresPhi:
    flexion: float          # sección controlada por tracción
    comp_estribos: float
    comp_espiral: float
    cortante: float


FACTORES_PHI: dict[Norma, FactoresPhi] = {
    Norma.E060: FactoresPhi(flexion=0.90, comp_estribos=0.70, comp_espiral=0.75, cortante=0.85),
    Norma.ACI318: FactoresPhi(flexion=0.90, comp_estribos=0.65, comp_espiral=0.75, cortante=0.75),
}


# ----------------------------------------------------------------------------
# Parámetros del motor de cálculo (CONFIG)
# ----------------------------------------------------------------------------
@dataclass
class ParametrosMotor:
    n_puntos_tabla: int = 20            # puntos del diagrama en tablas (5 a 60)
    factor_sobrerresistencia: float = 1.25   # Mpr = factor·Mn (E.060 21.6.5.1); con mpr_por_fy, fy probable = factor·fy
    mpr_por_fy: bool = False            # criterio ACI 318 (18.7.6.1): Mpr con fs = 1.25·fy y Ø = 1
    meridianos: int = 24                # superficie dibujada (4 a 48)
    anillos: int = 8                    # superficie dibujada (2 a 12)
    n_angulos: int = 72                 # orientaciones del eje neutro para el cálculo
    recortar_nominal: bool = True       # Pn nominal limitado a 0.80/0.85·Po
    limitar_phi_balanceado: bool = True   # ACI: Ø ≤ recta entre 0.1f'cAg y Pb (evita el pliegue en T/L)
    eps_cu: float = 0.003


# ----------------------------------------------------------------------------
# Opciones de diseño de cada columna
# ----------------------------------------------------------------------------
@dataclass
class OpcionesDiseno:
    norma_diagrama: Norma = Norma.E060      # Ø de la E.060 (9.3.2.2); ACI 318 solo como criterio ACI
    norma_cortante: Norma = Norma.E060      # Ø de cortante y todo lo demás: E.060
    sistema: Sistema = Sistema.PORTICOS     # dirección X-X (y la Y-Y si sistema_y es None)
    sistema_y: Sistema | None = None        # dirección Y-Y (E.060: el sistema puede diferir por dirección)
    transversal: Transversal = Transversal.ESTRIBOS
    criterio_dc: CriterioDC = CriterioDC.RADIAL
    diagrama_pm: DiagramaPM = DiagramaPM.MOMENTO   # uniaxial real (My = 0 / Mx = 0), correcto en L y T
    diferencia_max: int = 10                # cm, DIFERENCIAS_ESPACIAMIENTO
    s_nudo: int | None = None               # cm, ESPACIAMIENTOS_NUDO (None: 10 SPE / 15 SME)
    suavizar_transicion: bool = False
    confinar_toda: bool = False             # columna fuerte - viga débil no cumple
    aporte_secundario: bool = True          # T y L: sumar el rectángulo secundario
    magnificar_momentos: bool = True        # False: Mu del análisis, sin δ ni M2,mín (10.11 a 10.13)
    magnificar_todas: bool = True           # δ a todas las combinaciones
    despreciar_esbeltez: bool = True        # δ = 1 si k·lu/r ≤ 34 − 12·M1/M2 (False: siempre magnifica)
    primer_estribo: float = 5.0             # cm desde la cara del nudo
    paso_espaciamiento: float = 5.0         # cm, redondeo hacia abajo de So y S
    separar_por_corte: bool = True          # S (y So) se juntan hasta que ØVn ≥ Vud (la hoja de validación no lo hace)
    paso_zuncho: float = 0.5                # cm, redondeo hacia abajo del paso del zuncho
    # --- criterios de cálculo (cada uno con su alternativa; Ash y Vu de pórticos siguen la norma)
    uniaxial_por_direccion: bool = True     # P-Mx con las combinaciones Y-Y y P-My con las X-X (el sismo que genera cada momento)
    pandeo_por_direccion: bool = True       # Pu máximo de cada dirección
    vud_minimo_porticos: str = "Vu"         # "Vu" del análisis (E.060 21.6.5.1) o "V2.5S" (sismo × 2.5)
    vud_muros_no_menor_vu: bool = False     # muros: Vud ≥ Vu además del mínimo de 21.4.3
    ash_bc_norma: bool = True               # bc ⟂ a las ramas, por rectángulo en T y L (norma) o paralelo y de la caja
    exencion_nucleo: bool = True            # 21.6.4.1(d): sin la ec. (21-3) si el núcleo solo resiste las combinaciones (la hoja no lo aplica)
    corte_por_dc: bool = True               # gobierna la combinación de mayor D/C, cada una con su Pu (norma) o la de mayor Vud
    nudo_minimo_35: bool = True             # 11.11.2 → ec. 11-13: Av,mín = 0.2·√f'c·b·s/fy, «pero no menor que» 3.5·b·s/fy
    bresler_po_reducido: bool = True        # Bresler con Po = ØPn,máx y, bajo 0.1f'cAg, D/C a Pu constante
    # --- empalmes por traslape (solo si se activa)
    empalme: bool = False                   # calcula, verifica y dibuja el empalme
    empalme_clase: float = 1.0              # Ls = T de la tabla (ya es clase B, 1.3·ld con ψt = 1); Ø1" o mayor: mecánico
    confinar_empalme: bool = True           # estribos a So en la longitud de empalme (21.6.3.2)

    def sistema_en(self, direccion: str) -> Sistema:
        """Sistema estructural de la dirección X o Y (`sistema` es el de X; sin `sistema_y`, el mismo)."""
        return self.sistema if direccion == "X" or self.sistema_y is None else self.sistema_y

    @property
    def sistema_rige(self) -> Sistema:
        """Lo que no depende de la dirección (So, nudo, empalme, zuncho) sigue al sistema más exigente."""
        return self.sistema if self.sistema.es_porticos or not self.sistema_en("Y").es_porticos else self.sistema_en("Y")

    @property
    def texto_sistema(self) -> str:
        sy = self.sistema_en("Y")
        return self.sistema.value if sy == self.sistema else f"X: {self.sistema.value} · Y: {sy.value}"

    def espaciamiento_nudo(self) -> int:
        if self.s_nudo is not None:
            return self.s_nudo
        return 10 if self.sistema_rige.es_porticos else 15

    @classmethod
    def criterios_alternativos(cls, **kw) -> "OpcionesDiseno":
        """Todas las alternativas a la norma: P-M por eje neutro, magnificación siempre, V2.5S, Ash por caja y corte por Vud."""
        base = dict(diagrama_pm=DiagramaPM.EJE_NEUTRO, magnificar_todas=False, despreciar_esbeltez=False,
                    vud_minimo_porticos="V2.5S", ash_bc_norma=False, corte_por_dc=False, exencion_nucleo=False, confinar_empalme=False)
        base.update(kw)
        return cls(**base)


# ----------------------------------------------------------------------------
# Combinaciones E.060 (editable, se pueden agregar más): (nombre, fCM, fCV, fCS)
# Cada una se arma para el sismo en X (CS = SX) y en Y (CS = SY).
# ----------------------------------------------------------------------------
COMBINACIONES_E060: list[tuple[str, float, float, float]] = [
    ("1.4CM + 1.7CV", 1.40, 1.70, 0.0),
    ("1.25(CM + CV) + CS", 1.25, 1.25, 1.0),
    ("1.25(CM + CV) - CS", 1.25, 1.25, -1.0),
    ("0.9CM + CS", 0.90, 0.0, 1.0),
    ("0.9CM - CS", 0.90, 0.0, -1.0),
]
FACTOR_AMPLIFICACION_SISMO = 2.5    # V2.5·S (Art. 21.4.3)
S_MINIMO_CONSTRUIBLE = 5.0          # cm: bajo esta separación los estribos no se pueden armar y vaciar en la práctica
