# -*- coding: utf-8 -*-
"""
Motor de Detallado Continuo (E.060 / criterios ACI 318).

Implementa, para una ``VigaContinua`` completa:
  1. Acero corrido superior e inferior a lo largo de toda la viga (ganchos a 90° solo en los
     extremos de la viga; anclaje recto Ld en placas interiores si la configuración lo indica).
  2. Bastones superiores pasantes en nudos interiores (1 o 2 escalones) y bastones extremos con gancho.
  3. Refuerzo inferior: balancines centrales (vanos dominados por gravedad) y bastones inferiores en
     apoyos (sismo / inversión de momentos, E.060 Cap. 21).
  4. Estribos por capacidad sismorresistente (Ve, Lo = 2h, So, Snc) con verificación de torsión.
  5. Verificaciones normativas con estado de aprobación.

El resultado es un diccionario 100% serializable a JSON.
"""

from __future__ import annotations

import copy
import math
from dataclasses import asdict, dataclass, field
from functools import lru_cache
from typing import TYPE_CHECKING, Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

from .armadura import ArmaduraRefuerzo, GrupoBastones, SelectorVarillas
from .constantes import (DX_GANCHO_CONCENTRICO, HOLGURA_ANCLAJE_CORTO, HOLGURA_PATAS, PASO_GANCHOS, PATA_GANCHO_CHATA,
                         LONGITUD_COMERCIAL_BARRA, PHI_CORTE, REC_ANCLAJE_APOYO, TABLA_ACEROS)
from .cortante import DisenoCortante
from .cortes_teoricos import CalculadorCortesTeoricos
from .flexion import DisenoFlexion
from .nudo_apoyo import MODO_ANCLADO_GANCHO, MODO_ANCLADO_LD, MODO_GANCHO_90, MODO_PASANTE, NudoApoyo
from .torsion import DisenoTorsion
from .tramo_continuo import TramoContinuo, curvas_tramo

if TYPE_CHECKING:
    from .viga_continua import VigaContinua

PUNTA_RECTA = ("recto", MODO_PASANTE)     # extremos que se desarrollan desde su punta
TOL_AS = 1.0e-3       # cm²
TOL_M = 1.0e-3        # tonf-m
redondear_arriba = CalculadorCortesTeoricos.redondear_multiplo_05


def redondear_abajo(x_m: float) -> float:
    return CalculadorCortesTeoricos.redondear_multiplo_05(x_m, hacia_arriba=False)


def pata_gancho_90(db_cm: float) -> float:
    """Pata del gancho estándar a 90°, medida por fuera (m): 12 db de extensión después del doblez (E.060 7.1.2) más el
    radio interior del doblez y la barra: D = 6 db hasta Ø1" y 8 db de Ø1 1/8" a Ø1 3/8" (E.060 7.2.1) → 16 db o 17 db."""
    D = 6.0 if db_cm <= 2.54 + 1e-6 else 8.0
    return (12.0 + D / 2.0 + 1.0) * db_cm / 100.0


def orden_gancho(tipo: str, x_inicio: float, x_fin: float) -> Tuple[bool, float]:
    """Orden de los ganchos de un apoyo, de la cara exterior al interior: corrida y luego el bastón más largo."""
    return not tipo.startswith("CORRIDA"), -(x_fin - x_inicio)


@dataclass
class BarraDetallada:
    """Barra física de refuerzo longitudinal con su geometría global (m)."""

    id_barra: str
    tipo: str
    cara: str                       # 'sup' | 'inf'
    diametro: str
    cantidad: int
    capa: int
    x_inicio: float                 # abscisa global del inicio del tramo recto
    x_fin: float                    # abscisa global del fin del tramo recto
    longitud_total: float           # longitud de corte (incluye ganchos), múltiplo de 0.05 m
    gancho_inicio: float = 0.0      # longitud vertical del gancho a 90° en el inicio (m)
    gancho_fin: float = 0.0
    anclaje_inicio: str = "recto"   # 'gancho_90' | 'anclado_ld' | 'recto'
    anclaje_fin: str = "recto"
    escalon: int = 1
    apoyo_idx: Optional[int] = None
    tramo_idx: Optional[int] = None
    L_izq: Optional[float] = None
    L_der: Optional[float] = None
    # Barra unida de dos apoyos (va de corrido por un tramo) o editada a mano que pasa otros apoyos: L_der se mide desde
    # la cara derecha de apoyo_der_idx y L_izq desde la cara izquierda de apoyo_izq_idx (si no, desde apoyo_idx)
    apoyo_der_idx: Optional[int] = None
    apoyo_izq_idx: Optional[int] = None
    notas: List[str] = field(default_factory=list)
    # Fijada por el usuario (lápiz mágico): no se mueve de capa ni se cambia; el resto se diseña alrededor
    fija: bool = False
    # Anclaje mínimo (m, ldh) de un extremo con gancho dentro de un apoyo: el anidado de ganchos del dibujo puede correrlo
    # hacia el tramo, pero no más corto que esto
    min_inicio: float = 0.0
    min_fin: float = 0.0

    @property
    def rotulo(self) -> str:
        return f"{self.cantidad}Ø{self.diametro} L={self.longitud_total:.2f}m"

    @property
    def area(self) -> float:
        return self.cantidad * TABLA_ACEROS[self.diametro]["area"]

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["rotulo_texto"] = self.rotulo
        d["area"] = round(self.area, 3)
        return d


def texto_bastones(barras: List[BarraDetallada]) -> str:
    """«2Ø1" + 1Ø3/4"»: los bastones de una sección (sin las corridas), sumados por diámetro, del mayor al menor. Como
    ``textoBastones`` de engine/bastones.ts."""
    n: Dict[str, int] = {}
    for b in barras:
        if not b.tipo.startswith("CORRIDA"):
            n[b.diametro] = n.get(b.diametro, 0) + b.cantidad
    orden = sorted(n, key=lambda d: -TABLA_ACEROS[d]["diam"])
    return " + ".join(f"{n[d]}Ø{d}" for d in orden) or "-"


@dataclass
class DatosTramo:
    """Objetos de cálculo asociados a un tramo."""

    tramo: TramoContinuo
    flex: DisenoFlexion
    calc: CalculadorCortesTeoricos
    selector: SelectorVarillas
    curvas: Dict[str, Any]
    db_estribo: float


def _limpiar(obj: Any) -> Any:
    """Convierte recursivamente tipos numpy a tipos nativos JSON."""
    tipo = type(obj)                    # lo más frecuente primero: números y textos ya nativos
    if tipo is float:
        return obj if math.isfinite(obj) else None
    if tipo is str or tipo is int or tipo is bool or obj is None:
        return obj
    if isinstance(obj, dict):
        return {str(k): _limpiar(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_limpiar(v) for v in obj]
    if isinstance(obj, np.ndarray):
        return [_limpiar(v) for v in obj.tolist()]
    if isinstance(obj, (np.floating,)):
        return float(obj)
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.bool_,)):
        return bool(obj)
    if isinstance(obj, float) and not math.isfinite(obj):
        return None
    return obj


class DetalladorContinuo:
    """Motor de detallado de armaduras de la viga continua completa."""

    def __init__(self, viga: "VigaContinua", armado_fijo: Optional[Dict[str, Any]] = None) -> None:
        self.viga = viga
        self.cfg = viga.config
        self.sistema = self.cfg.sistema_flexion       # el de la viga; cada tramo usa _sistema(t)
        self.advertencias: List[str] = []
        self.barras: List[BarraDetallada] = []
        # Lápiz mágico: barras que el usuario fijó y zonas donde quitó un bastón o balancín (ahí no se coloca otro)
        self.fijas: List[BarraDetallada] = []
        self.corrida_fija: Dict[str, Tuple[int, str]] = {}
        self.sin_baston: set = set()       # (cara, apoyo_idx)
        # Apoyos interiores entre tramos de distinto peralte: largo disponible (m) para anclar los bastones de cada lado
        # dentro del apoyo, por (apoyo_idx, cara); lo fija _disenar_nudo
        self._disp_anclaje: Dict[Tuple[int, str], float] = {}
        self.sin_balancin: set = set()     # tramo_idx
        # Separación de los ganchos concéntricos en cada extremo de la viga («inicio», «fin»): la visible si cabe (la fija
        # _verificar con ldh); la usa el dibujo (json_exporter._anidar_ganchos)
        self.paso_ganchos: Dict[str, float] = {}
        self._cargar_armado_fijo(armado_fijo or {})
        self.verificaciones: List[Dict[str, Any]] = []
        self.datos: List[DatosTramo] = []
        self._vistas: Dict[Tuple[int, float], DatosTramo] = {}      # secciones locales de los tramos acartelados (_dt_en)
        self.corridas: Dict[str, Dict[str, Any]] = {}
        self.nudos: Dict[str, List[Dict[str, Any]]] = {"sup": [], "inf": []}
        self.balancines: List[Dict[str, Any]] = []
        self.estribos: List[Dict[str, Any]] = []
        self.caras: List[Dict[str, Any]] = []

    def _cargar_armado_fijo(self, a: Dict[str, Any]) -> None:
        """Barras fijas del usuario (la corrida de una cara fija su diámetro y cantidad) y zonas sin bastón o balancín."""
        for d in a.get("barras", []):
            cara = str(d["cara"])
            if str(d["tipo"]).startswith("CORRIDA"):
                self.corrida_fija[cara] = (int(d["cantidad"]), str(d["diametro"]))
                continue
            x0, x1 = float(d["x_inicio"]), float(d["x_fin"])
            g0, g1 = float(d.get("gancho_inicio", 0.0)), float(d.get("gancho_fin", 0.0))
            # El dibujo anida los ganchos exteriores (los corre hacia adentro y alarga la pata): se vuelven a la
            # posición de diseño para que cada pasada del lápiz no los desplace otra vez
            db = TABLA_ACEROS[str(d["diametro"])]["diam"]
            a0, an = self.viga.apoyos[0], self.viga.apoyos[-1]
            # Solo los ganchos del fondo (gancho_90); uno que el usuario dejó dentro del apoyo se queda donde está
            if g0 > 0.0 and x0 < a0.x_fin + 1.0e-6 and str(d.get("anclaje_inicio", "gancho_90")) == MODO_GANCHO_90:
                x0, g0 = a0.x_inicio + REC_ANCLAJE_APOYO, self._gancho(cara, db)
            if g1 > 0.0 and x1 > an.x_inicio - 1.0e-6 and str(d.get("anclaje_fin", "gancho_90")) == MODO_GANCHO_90:
                x1, g1 = an.x_fin - REC_ANCLAJE_APOYO, self._gancho(cara, db)
            idb = str(d["id_barra"])
            self.fijas.append(BarraDetallada(
                id_barra=idb if idb.startswith("FIJA_") else f"FIJA_{idb}", tipo=str(d["tipo"]), cara=cara,
                diametro=str(d["diametro"]), cantidad=int(d["cantidad"]), capa=int(d.get("capa", 1)),
                x_inicio=x0, x_fin=x1, longitud_total=redondear_arriba(x1 - x0 + g0 + g1), gancho_inicio=g0, gancho_fin=g1,
                anclaje_inicio=str(d.get("anclaje_inicio", "recto")), anclaje_fin=str(d.get("anclaje_fin", "recto")),
                apoyo_idx=d.get("apoyo_idx"), tramo_idx=d.get("tramo_idx"), L_izq=d.get("L_izq"), L_der=d.get("L_der"),
                apoyo_der_idx=d.get("apoyo_der_idx"), apoyo_izq_idx=d.get("apoyo_izq_idx"), notas=["Fijada por el usuario."], fija=True))
        for z in a.get("prohibidas", []):
            if z.get("apoyo_idx") is not None:
                self.sin_baston.add((str(z["cara"]), int(z["apoyo_idx"])))
            elif z.get("tramo_idx") is not None:
                self.sin_balancin.add(int(z["tramo_idx"]))

    def _as_fijas(self, cara: str, x: float, hacia: int = 0) -> float:
        """As (cm²) de las barras fijas de una cara en x; hacia = +1/−1 exige que sigan hacia la derecha/izquierda."""
        bs = [b for b in self.fijas if b.cara == cara and b.x_inicio <= x + 1.0e-6 and b.x_fin >= x - 1.0e-6]
        if hacia > 0:
            bs = [b for b in bs if b.x_fin > x + 0.01]
        elif hacia < 0:
            bs = [b for b in bs if b.x_inicio < x - 0.01]
        return sum(b.area for b in bs)

    def _as_fijas_cara(self, apoyo_idx: int, lado_nudo: str, cara: str) -> float:
        """As de las barras fijas que cruzan la cara del apoyo hacia el tramo de ese lado y ya desarrollan fy en ella: una que entra
        menos que su Ld no reemplaza al bastón que la cara necesita (en un voladizo el largo lo limita la punta: cuenta)."""
        a = self.viga.apoyos[apoyo_idx]
        x, hacia = (a.x_fin, 1) if lado_nudo == "der" else (a.x_inicio, -1)
        t = self.viga.tramo_der_de(a) if hacia > 0 else self.viga.tramo_izq_de(a)
        voladizo = t is not None and (t.apoyo_izq.es_libre or t.apoyo_der.es_libre)
        return sum(b.area for b in self.fijas if b.cara == cara and self._cruza_cara(b, x, hacia)
                   and (voladizo or self._desarrollo(b, x) >= 1.0 - 1.0e-6))

    @staticmethod
    def _cruza_cara(b: BarraDetallada, x: float, hacia: int) -> bool:
        """La barra pasa por la cara en x y sigue dentro del tramo (hacia = +1 a la derecha, −1 a la izquierda)."""
        return b.x_inicio <= x + 1.0e-6 and b.x_fin >= x - 1.0e-6 and (b.x_fin > x + 0.01 if hacia > 0 else b.x_inicio < x - 0.01)

    def _desarrollo(self, b: BarraDetallada, x: float) -> float:
        """Fracción de fy que la barra desarrolla en x: lineal en Ld desde cada punta recta (E.060 12.2), como en la app."""
        dt = min(self.datos, key=lambda q: max(0.0, q.tramo.x_inicio_global - x, x - q.tramo.x_fin_global))
        ld = dt.calc.calcular_ld_e060(TABLA_ACEROS[b.diametro]["diam"], self._es_barra_superior_ld(dt, b.cara)) / 100.0
        largos = ([x - b.x_inicio] if b.anclaje_inicio in PUNTA_RECTA else []) + ([b.x_fin - x] if b.anclaje_fin in PUNTA_RECTA else [])
        return min([1.0] + [max(0.0, q) / ld for q in largos])

    def _n_fijas_cara(self, apoyo_idx: int, lado_nudo: str, cara: str) -> int:
        """Número de barras fijas que cruzan la cara del apoyo hacia el tramo de ese lado."""
        a = self.viga.apoyos[apoyo_idx]
        x, hacia = (a.x_fin, +1) if lado_nudo == "der" else (a.x_inicio, -1)
        bs = [b for b in self.fijas if b.cara == cara and b.x_inicio <= x + 1.0e-6 and b.x_fin >= x - 1.0e-6
              and (b.x_fin > x + 0.01 if hacia > 0 else b.x_inicio < x - 0.01)]
        return sum(b.cantidad for b in bs)

    # Peralte variable (cartelas)
    def _dt_en(self, dt: DatosTramo, x: float) -> DatosTramo:
        """El tramo con la sección de la abscisa local x: con ella, h, d, As mín, ϕMn y ϕVc son los de ese punto. En un
        tramo de sección constante es el mismo objeto."""
        base = self.datos[dt.tramo.indice]
        if not base.tramo.variable:
            return dt
        clave = (base.tramo.indice, round(min(max(x, 0.0), base.tramo.L_n), 3))
        if clave not in self._vistas:
            t = copy.copy(base.tramo)
            t.seccion = base.tramo.seccion_en(clave[1])
            flex = copy.copy(base.flex)
            flex.sec = t.seccion
            self._vistas[clave] = DatosTramo(t, flex, base.calc, SelectorVarillas(t.b, t.seccion.rec_libre, base.db_estribo), base.curvas, base.db_estribo)
        return self._vistas[clave]

    def _dt_cara(self, dt: DatosTramo, lado: str) -> DatosTramo:
        """El tramo con la sección de su cara ('izq' | 'der')."""
        return self._dt_en(dt, 0.0 if lado == "izq" else dt.tramo.L_n)

    def _dt_minimo(self, dt: DatosTramo) -> DatosTramo:
        """El tramo con la sección de menor peralte."""
        p = dt.tramo.perfil
        return dt if p is None else self._dt_en(dt, float(p[int(np.argmin(p[:, 1])), 0]))

    def _zona_apoyo(self, t: TramoContinuo, lado: str) -> np.ndarray:
        """Abscisas locales que cubre el acero del apoyo de ese lado: todo un voladizo o el tercio de un vano."""
        fin = t.L_n if (t.apoyo_izq.es_libre or t.apoyo_der.es_libre) else t.L_n / 3.0
        xs = np.linspace(0.0, fin, 31)
        return xs if lado == "izq" else t.L_n - xs

    def _demanda_equivalente(self, dt: DatosTramo, cara: str, As: float, n_capas: int, db_long: float, cap: float) -> np.ndarray:
        """Diagrama de momentos de una cartela llevado a la capacidad ``cap`` de una sección: Mu(x)·cap/ϕMn(x), con ϕMn(x)
        del mismo acero en la sección de cada punto. Donde pasa de ``cap``, ese acero no alcanza."""
        c = dt.curvas
        demanda = c["Mneg_dis"] if cara == "sup" else c["Mpos_dis"]
        if not dt.tramo.variable:
            return demanda
        xs = np.linspace(0.0, dt.tramo.L_n, 41)
        caps = [max(1.0e-3, self._phiMn(self._dt_en(dt, float(x)), cara, As, n_capas, db_long)) for x in xs]
        return demanda * cap / np.interp(c["x"], xs, caps)

    # Utilidades
    def _peralte(self, dt: DatosTramo, n_capas: int, db_long: float) -> float:
        t = dt.tramo
        return DisenoFlexion.peralte_efectivo(
            t.h, self.cfg.metodo_peralte_d, t.seccion.rec_libre, dt.db_estribo, db_long, n_capas,
            self.cfg.d_practico_1capa, self.cfg.d_practico_2capas)

    def _d_corrida(self, dt: DatosTramo, cara: str) -> float:
        return self._peralte(dt, 1, self.corridas[cara]["db"])

    def _es_barra_superior_ld(self, dt: DatosTramo, cara: str) -> bool:
        """ψt = 1.3 si la barra es superior con 30 cm o más de concreto fresco debajo (E.060 Tabla 12.2)."""
        return cara == "sup" and dt.tramo.h >= 30.0 + self.cfg.d_practico_1capa - 1.0e-9

    def _gancho(self, cara: str, db_cm: float) -> float:
        if self.cfg.pata_gancho_fija > 0.0:
            return self.cfg.pata_gancho_fija
        h_cfg = self.cfg.h_gancho_sup if cara == "sup" else self.cfg.h_gancho_inf
        # Sin redondear antes al cm: la pata nunca baja de la del gancho estándar
        return round(math.ceil(max(h_cfg, pata_gancho_90(db_cm)) / 0.05 - 1.0e-6) * 0.05, 2)

    def _ldh_real(self, apoyo: NudoApoyo, dt: DatosTramo, db_cm: float) -> float:
        """ldh (m) de un gancho a 90° dentro del apoyo; ×0.7 si el recubrimiento lateral ≥ 6.5 cm (12.5.3a)."""
        rec_lat = (apoyo.ancho_b - dt.tramo.b) / 2.0 + dt.tramo.seccion.rec_libre + dt.db_estribo
        f07 = 0.7 if self.cfg.factor_07_gancho and rec_lat >= 6.5 - 1e-9 else 1.0
        return dt.calc.calcular_ldh_e060(db_cm, sismico=True, factor=f07) / 100.0

    def _factor_nucleo(self, apoyo: NudoApoyo, dt: DatosTramo) -> float:
        """Barra recta anclada en una placa de pórticos o dual II: el ld fuera del núcleo confinado del elemento de borde
        se multiplica por 1.6 (E.060 21.7.5.2); sin la ubicación del núcleo, se toma todo el ld fuera de él."""
        return 1.6 if apoyo.es_placa and self._sistema(dt.tramo) == "porticos" else 1.0

    def _ldh_en(self, apoyo: NudoApoyo, dt: DatosTramo, db_cm: float) -> float:
        """ldh (m) al múltiplo de 5 cm: la profundidad con que se coloca el gancho."""
        return redondear_arriba(self._ldh_real(apoyo, dt, db_cm))

    def _anclaje_corto_extremo(self, apoyo: NudoApoyo, dt: DatosTramo, db_cm: float, cara: str) -> Optional[Tuple[str, float]]:
        """
        Placa en el extremo de la viga: la corrida llega al fondo con su gancho, pero un bastón entra solo lo que
        necesita: Ld recto si cabe, si no un gancho con ldh (E.060 12.2 y 12.5). (modo, largo dentro de la placa en m), o
        None si no sobra sitio: la barra sigue hasta el fondo con su gancho, como en una columna extrema.
        """
        if apoyo.tipo != "placa":
            return None
        disp = apoyo.dimension_paralela - REC_ANCLAJE_APOYO
        ld = redondear_arriba(dt.calc.calcular_ld_e060(db_cm, self._es_barra_superior_ld(dt, cara)) / 100.0)
        if ld + HOLGURA_ANCLAJE_CORTO <= disp + 1.0e-9:
            return MODO_ANCLADO_LD, ld
        ldh = self._ldh_en(apoyo, dt, db_cm)
        if ldh + HOLGURA_ANCLAJE_CORTO <= disp + 1.0e-9:
            return MODO_ANCLADO_GANCHO, ldh
        return None

    def _cambia_peralte(self, apoyo: NudoApoyo) -> bool:
        """Apoyo interior entre dos tramos de distinto peralte (más de 1 cm)."""
        ti, td = self.viga.tramo_izq_de(apoyo), self.viga.tramo_der_de(apoyo)
        return ti is not None and td is not None and abs(ti.h_cara("der") - td.h_cara("izq")) > 1.0

    def _anclaje_placa(self, apoyo: NudoApoyo, dts: Sequence[DatosTramo], db_cm: float, cara: str) -> Tuple[str, float]:
        """(modo, longitud dentro del muro en m) de una barra de diámetro db que llega a una placa interior por sus lados."""
        ld = max(redondear_arriba(self._factor_nucleo(apoyo, dt) * dt.calc.calcular_ld_e060(
            db_cm, self._es_barra_superior_ld(dt, cara)) / 100.0) for dt in dts)
        ldh = max(self._ldh_en(apoyo, dt, db_cm) for dt in dts)
        disp = self._disp_anclaje.get((apoyo.indice, cara))
        if disp is not None:
            if apoyo.tipo == "columna" and not apoyo.ancla_bastones:
                # Columna: la barra que termina en el nudo llega a su cara opuesta y dobla (si cabe el gancho; si no, pasa)
                # (con sitio para anidar hasta tres ganchos hacia el tramo sin bajar de ldh)
                return (MODO_ANCLADO_GANCHO, disp) if ldh <= disp - 2.0 * DX_GANCHO_CONCENTRICO + 1.0e-9 else (MODO_PASANTE, ldh)
            # Placa o cambio de peralte: Ld recto si cabe en el apoyo, si no con gancho; si tampoco, la barra pasa
            modo = MODO_ANCLADO_LD if ld <= disp + 1.0e-9 else MODO_ANCLADO_GANCHO if ldh <= disp + 1.0e-9 else MODO_PASANTE
            return modo, (ld if modo == MODO_ANCLADO_LD else ldh)
        modo = apoyo.modo_anclaje(ld, ldh)
        return modo, (ld if modo == MODO_ANCLADO_LD else ldh)

    def _se_unen(self, separacion_m: float) -> bool:
        """Dos barras iguales cuyas puntas quedan a esta separación (m; negativa si se solapan) van de corrido: siempre si
        se cruzan (dos barras iguales una junto a la otra nunca se arman así) y, si no, hasta ``distancia_unir_barras``."""
        return separacion_m <= 1.0e-6 or (self.cfg.distancia_unir_barras > 0.0 and separacion_m <= self.cfg.distancia_unir_barras + 1.0e-6)

    def _verif(self, ambito: str, descripcion: str, valor: float, limite: float, cumple: bool,
               norma: str = "", aviso: bool = False) -> None:
        """``aviso``: si no cumple se informa, pero no cuenta como falla de la viga."""
        self.verificaciones.append({
            "ambito": ambito, "descripcion": descripcion, "valor": round(float(valor), 3),
            "limite": round(float(limite), 3), "cumple": bool(cumple), "norma": norma, "aviso": aviso,
        })

    def _torsion_compatibilidad(self, t: TramoContinuo) -> bool:
        """Torsión de compatibilidad en el tramo (Tu ≤ ϕTcr): la de defecto, salvo los tramos marcados de equilibrio."""
        if t.indice in self.cfg.tramos_torsion_equilibrio:
            return False
        return self.cfg.torsion_por_defecto == "compatibilidad" or t.indice in self.cfg.tramos_torsion_compatibilidad

    def _sistema(self, t: TramoContinuo) -> str:
        """Sistema del tramo: «no_sismica» si es chato (o la viga va por gravedad), si no el de la viga."""
        return "no_sismica" if t.gravedad else self.sistema

    def _permite_4_3(self, t: TramoContinuo) -> bool:
        """Regla 4/3 del acero mínimo (E.060 10.5.3): solo en vigas sin responsabilidad sísmica. En los sistemas sísmicos
        la E.060-2009 la excluye expresamente: «No se aplicará lo dispuesto en 10.5.3» (21.4.4.1 muros y dual I;
        21.5.2.1 pórticos y dual II), con o sin «Criterios ACI»."""
        return self._sistema(t) == "no_sismica" or bool(getattr(self.cfg, "regla_4_3", True))

    # 1. Preparación
    def _preparar(self) -> None:
        cfg = self.cfg
        nom_est0 = cfg.diametros_estribos[0]
        db_est0 = TABLA_ACEROS[nom_est0]["diam"]
        for t in self.viga.tramos:
            flex = DisenoFlexion(t.materiales, t.seccion, sistema_estructural=self._sistema(t),
                                 considerar_4_3=self._permite_4_3(t),
                                 # E.060 10.5.3; en sistemas sísmicos no (21.4.4.1 y 21.5.2.1)
                                 considerar_compresion=cfg.considerar_as_compresion,
                                 minimo_14_fy=cfg.criterios_aci)
            calc = CalculadorCortesTeoricos(t.materiales, t.seccion, t.L_n, cfg.norma_e060)
            selector = SelectorVarillas(t.b, t.seccion.rec_libre, db_est0)
            curvas = t.curvas_diseno(*curvas_tramo(cfg, t))
            self.datos.append(DatosTramo(t, flex, calc, selector, curvas, db_est0))

    # 2. Acero corrido
    def _seleccionar_corridas(self) -> None:
        cfg = self.cfg
        dt_crit = max(self.datos, key=lambda dt: max(dt.curvas["Mneg_izq"], dt.curvas["Mneg_der"]))
        # Separación de control de fisuras (ACI 318 24.3.2), con el recubrimiento libre hasta la barra
        s_max = SelectorVarillas.separacion_max_fisuras(dt_crit.tramo.materiales.fy, dt_crit.selector.rec + dt_crit.selector.dest)
        db_ref = TABLA_ACEROS[sorted(cfg.diametros_corridas, key=lambda d: TABLA_ACEROS[d]["area"])[0]]["diam"]

        req = {"sup": 0.0, "inf": 0.0}
        for dt in self.datos:
            d1 = self._peralte(dt, 1, db_ref)
            c = dt.curvas
            # Voladizo: su negativo lo cubren los bastones de su apoyo (llegan hasta donde la corrida basta); su tercio
            # central no es la zona sin bastones de un tramo entre apoyos, y no debe subir la corrida de toda la viga
            volado = dt.tramo.apoyo_izq.es_libre or dt.tramo.apoyo_der.es_libre
            for cara, M in (("sup", 0.0 if volado else c["Mneg_cen"]), ("inf", c["k2"] * c["Mmax_caras"])):
                As_calc = max(0.0, dt.flex.disenar_seccion(M, d1)["As_calc"])
                if dt.tramo.variable:      # cartela: el mayor As de la zona, cada punto con su sección
                    L = dt.tramo.L_n
                    for x in np.linspace(L / 3.0, 2.0 * L / 3.0, 11) if cara == "sup" else np.linspace(0.0, L, 21):
                        dx = self._dt_en(dt, float(x))
                        Mx = M if cara == "inf" or volado else float(np.interp(x, c["x"], c["Mneg_dis"]))
                        As_calc = max(As_calc, dx.flex.disenar_seccion(Mx, self._peralte(dx, 1, db_ref))["As_calc"])
                req[cara] = max(req[cara], As_calc, dt.flex.As_min_exigido(As_calc, d1))

        # Donde el usuario quitó un bastón o un balancín no se pone otro: lo que falte ahí lo cubre la corrida
        for cara, i in self.sin_baston:
            a = self.viga.apoyos[i]
            for t, lado, x, hacia in ((self.viga.tramo_izq_de(a), "der", a.x_inicio, -1), (self.viga.tramo_der_de(a), "izq", a.x_fin, +1)):
                if t is None:
                    continue
                dt = self._dt_cara(self.datos[t.indice], lado)
                M = dt.curvas[("Mneg_" if cara == "sup" else "Mpos_") + lado]
                As = dt.flex.disenar_seccion(M, self._peralte(dt, 1, db_ref))["As_req"] - self._as_fijas(cara, x, hacia)
                req[cara] = max(req[cara], As)
        for k in self.sin_balancin:
            dt = self._dt_en(self.datos[k], float(self.datos[k].curvas["x_Mpos_cen"]))
            x = dt.tramo.x_inicio_global + float(dt.curvas["x_Mpos_cen"])
            As = dt.flex.disenar_seccion(dt.curvas["Mpos_cen"], self._peralte(dt, 1, db_ref))["As_req"] - self._as_fijas("inf", x)
            req["inf"] = max(req["inf"], As)

        for cara in ("sup", "inf"):
            if cara in self.corrida_fija:     # la del usuario, tal cual
                n, diam = self.corrida_fija[cara]
                area = n * TABLA_ACEROS[diam]["area"]
                sel = {"barras": [(n, diam)], "diametro": diam, "cantidad": n, "area": round(area, 3),
                       "db": TABLA_ACEROS[diam]["diam"], "cubre_requerido": area >= req[cara] - 1.0e-6, "As_req": req[cara],
                       "texto": f"{n}Ø{diam}", "fija": True}
            else:
                # La combinación de menor área que cubre lo requerido (As mín, Mu del centro, zonas sin bastón), con
                # las barras a no más de la separación de control de fisuras: el número de corridas lo decide el diseño
                sel = dt_crit.selector.seleccionar_corrida_optima(req[cara], cfg.diametros_corridas, s_max)
                # Se eligió con el peralte de la barra más delgada; con la elegida (d algo menor) se revisa la regla k2 de
                # la verificación (ϕMn ≥ k2·Mu máx en las caras) y, si queda corta, se vuelve a elegir
                for dt in map(self._dt_minimo, self.datos):
                    objetivo = dt.curvas["k2"] * max(abs(dt.curvas[f"{s}_{l}"]) for s in ("Mneg", "Mpos") for l in ("izq", "der"))
                    d_sel = self._peralte(dt, 1, sel["db"])
                    if objetivo > 0 and dt.flex.calcular_phiMn_exacto(sel["area"], d_sel, 0.0, dt.tramo.h - d_sel) < objetivo - TOL_M:
                        req[cara] = max(req[cara], dt.flex.disenar_seccion(objetivo, d_sel)["As_req"])
                        sel = dt_crit.selector.seleccionar_corrida_optima(req[cara], cfg.diametros_corridas, s_max)
            sel["cara"] = cara
            self.corridas[cara] = sel
            if not sel["cubre_requerido"]:
                self.advertencias.append(f"Corrida {cara}: {sel['texto']} no cubre As_req={req[cara]:.2f} cm² "
                                         f"con los diámetros permitidos.")

        for dt in self.datos:
            d_sup = self._d_corrida(dt, "sup")
            d_inf = self._d_corrida(dt, "inf")
            dt.tramo.configurar_peralte(dt.tramo.h - d_sup, dt.tramo.h - d_inf)

        for cara in ("sup", "inf"):
            self.corridas[cara]["phiMn_por_tramo"] = [self._phiMn(dt, cara, self.corridas[cara]["area"], 1,
                                                                  self.corridas[cara]["db"])
                                                      for dt in map(self._dt_minimo, self.datos)]
            self.corridas[cara]["barras_fisicas"] = self._barras_corridas(cara)
            if cara in self.corrida_fija:
                for b in self.barras:
                    if b.cara == cara and b.tipo.startswith("CORRIDA"):
                        b.fija = True

    def _phiMn(self, dt: DatosTramo, cara: str, As_t: float, n_capas: int, db_long: float,
               As_c: Optional[float] = None) -> float:
        """ϕMn (tonf-m) de la cara indicada con As_t en tracción; compresión = corrida opuesta por defecto."""
        otra = "inf" if cara == "sup" else "sup"
        d = self._peralte(dt, n_capas, db_long)
        As_comp = self.corridas[otra]["area"] if As_c is None else As_c
        d_c = dt.tramo.h - self._d_corrida(dt, otra)
        return dt.flex.calcular_phiMn_exacto(As_t, d, As_comp, d_c)

    def _barras_corridas(self, cara: str) -> List[Dict[str, Any]]:
        """
        Segmentos físicos de la corrida. Se corta en un apoyo interior ancho que ancla su acero: cada lado entra su Ld recto
        desde la cara (la corrida nunca termina con gancho dentro del tramo de la viga) y, si las puntas de los dos lados
        casi se tocan (``distancia_unir_barras``) en cualquiera de las dos caras, las dos corridas siguen de corrido. Abajo, entre tramos de distinto peralte, cada lado se
        ancla en el apoyo con Ld recto o gancho (van a distinto nivel).
        """
        sel = self.corridas[cara]
        apoyos = self.viga.apoyos
        # apoyo → (modo, largo dentro del apoyo desde su cara izquierda, ídem desde su cara derecha)
        anclajes: Dict[int, Tuple[str, float, float]] = {}
        for a in self.viga.nudos_interiores:
            ti, td = self.viga.tramo_izq_de(a), self.viga.tramo_der_de(a)
            if ti is None or td is None:
                continue
            if cara == "inf" and self._cambia_peralte(a):
                disp = max(0.0, a.ancho - REC_ANCLAJE_APOYO)
                ld = redondear_arriba(self.datos[ti.indice].calc.calcular_ld_e060(sel["db"], False) / 100.0)
                anclajes[a.indice] = (MODO_ANCLADO_LD, ld, ld) if ld <= disp + 1.0e-9 else (MODO_ANCLADO_GANCHO, disp, disp)
            elif a.ancla_corrida:
                # Una sola decisión por apoyo para las dos corridas: si las puntas de una cara casi se tocan (o se cruzan),
                # pasan de corrido arriba y abajo; se anclan solo si en las dos caras quedan lejos
                largos = {c: tuple(redondear_arriba(self._factor_nucleo(a, self.datos[t.indice]) * self.datos[t.indice].calc.calcular_ld_e060(
                    self.corridas[c]["db"], self._es_barra_superior_ld(self.datos[t.indice], c)) / 100.0) for t in (ti, td))
                    for c in ("sup", "inf")}
                if not any(self._se_unen(a.ancho - li - ld) for li, ld in largos.values()):
                    anclajes[a.indice] = (MODO_ANCLADO_LD, *largos[cara])
        limites = [0] + sorted(anclajes) + [len(apoyos) - 1]
        gancho = self._gancho(cara, sel["db"])
        tipo = "CORRIDA_SUPERIOR" if cara == "sup" else "CORRIDA_INFERIOR"
        resumen: List[Dict[str, Any]] = []

        for k, (ia, ib) in enumerate(zip(limites[:-1], limites[1:])):
            a, b = apoyos[ia], apoyos[ib]
            ini_ext, fin_ext = ia == 0, ib == len(apoyos) - 1
            m_i, _, l_i = (MODO_GANCHO_90, 0.0, 0.0) if ini_ext else anclajes[ia]
            m_f, l_f, _ = (MODO_GANCHO_90, 0.0, 0.0) if fin_ext else anclajes[ib]
            x_ini = a.x_inicio + REC_ANCLAJE_APOYO if ini_ext else a.x_fin - l_i
            x_fin = b.x_fin - REC_ANCLAJE_APOYO if fin_ext else b.x_inicio + l_f
            g_i = gancho if m_i in (MODO_GANCHO_90, MODO_ANCLADO_GANCHO) else 0.0
            g_f = gancho if m_f in (MODO_GANCHO_90, MODO_ANCLADO_GANCHO) else 0.0
            L_tot = redondear_arriba(x_fin - x_ini + g_i + g_f)
            barra = BarraDetallada(
                id_barra=f"CORRIDA_{cara.upper()}_SEG_{k + 1}", tipo=tipo, cara=cara,
                diametro=sel["diametro"], cantidad=sel["cantidad"], capa=1,
                x_inicio=round(x_ini, 4), x_fin=round(x_fin, 4), longitud_total=L_tot,
                gancho_inicio=g_i, gancho_fin=g_f, anclaje_inicio=m_i, anclaje_fin=m_f)
            # Dónde y cuánto se empalma lo decide una sola regla, la de la app (lib/traslapes.ts, E.060 Tabla 12.3)
            emp = self._empalmes(L_tot, sel["db"], cara)
            self.barras.append(barra)
            resumen.append({"id_barra": barra.id_barra, "x_inicio": barra.x_inicio, "x_fin": barra.x_fin,
                            "longitud_total": L_tot, "gancho": gancho, "empalmes": emp,
                            "apoyo_inicio": ia, "apoyo_fin": ib})
        return resumen

    def _empalmes(self, L_total: float, db_cm: float, cara: str) -> Dict[str, Any]:
        """Cuántos empalmes pide la longitud comercial de 9 m (dato interno del resumen; la longitud, la clase y la
        ubicación de cada empalme las decide la app con la Tabla 12.3, lib/traslapes.ts)."""
        es_sup = cara == "sup" and any(self._es_barra_superior_ld(dt, cara) for dt in self.datos)
        L_emp = redondear_arriba(self.datos[0].calc.longitud_empalme(db_cm, es_sup) / 100.0)
        if L_total <= LONGITUD_COMERCIAL_BARRA:
            n = 0
        else:
            n = int(math.ceil((L_total - L_emp) / (LONGITUD_COMERCIAL_BARRA - L_emp))) - 1
        zona = ("tercio central de los vanos" if cara == "sup"
                else "fuera de los nudos y de 2h desde las caras (E.060 21.5.2.3)")
        return {"n_empalmes": max(0, n), "L_empalme": L_emp, "zona": zona}

    # 3. Bastones en nudos (superiores e inferiores)
    def _lados_nudo(self, apoyo: NudoApoyo) -> List[Tuple[str, DatosTramo, str]]:
        """[(lado_del_nudo, datos_tramo, lado_en_el_tramo), ...]"""
        lados: List[Tuple[str, DatosTramo, str]] = []
        t_izq = self.viga.tramo_izq_de(apoyo)
        t_der = self.viga.tramo_der_de(apoyo)
        if t_izq is not None:
            lados.append(("izq", self._dt_cara(self.datos[t_izq.indice], "der"), "der"))
        if t_der is not None:
            lados.append(("der", self._dt_cara(self.datos[t_der.indice], "izq"), "izq"))
        return lados

    def _momento_cara(self, dt: DatosTramo, lado_tramo: str, cara: str) -> float:
        """
        Momento de diseño en la cara, del diagrama amplificado del capítulo 21: en la cara inferior ya incluye
        M+ ≥ k1·M- de esa misma cara (``curvas_diseno``; no en un extremo liberado). El acero sigue al diagrama: no se
        sube por la resistencia negativa colocada, que suele exceder la demanda.
        """
        return float(dt.curvas[("Mneg_" if cara == "sup" else "Mpos_") + lado_tramo])

    def _as_requerido_lado(self, dt: DatosTramo, lado_tramo: str, cara: str, n_capas: int,
                           db_long: float) -> Dict[str, Any]:
        M = self._momento_cara(dt, lado_tramo, cara)
        d = self._peralte(dt, n_capas, db_long)
        otra = "inf" if cara == "sup" else "sup"
        ds = dt.flex.disenar_seccion(M, d, d_comp=dt.tramo.h - self._d_corrida(dt, otra))
        ds["n_capas"] = n_capas
        if dt.tramo.variable:
            # Cartela: lejos de la cara el momento baja, pero también el peralte. El bastón cubre el mayor As de su zona
            c = dt.curvas
            for x in self._zona_apoyo(dt.tramo, lado_tramo):
                dx = self._dt_en(dt, float(x))
                Mx = float(np.interp(x, c["x"], c["Mneg_dis" if cara == "sup" else "Mpos_dis"]))
                r = dx.flex.disenar_seccion(Mx, self._peralte(dx, n_capas, db_long), d_comp=dx.tramo.h - self._d_corrida(dx, otra))
                ds["As_req"] = max(ds["As_req"], r["As_calc"])
                ds["suficiente"] = ds["suficiente"] and r["suficiente"]
        return ds

    def _seleccionar_para_lados(self, lados: Sequence[Tuple[str, DatosTramo, str]], cara: str, apoyo_idx: Optional[int] = None
                                ) -> Tuple[Optional[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
        """
        Selecciona bastones que cubren la máxima demanda de los lados dados (con iteración de capas). Las barras fijas
        del usuario que cruzan cada cara ya aportan su As: los bastones cubren solo lo que falte.
        """
        corr = self.corridas[cara]
        fijas = {ln: (self._as_fijas_cara(apoyo_idx, ln, cara) if apoyo_idx is not None else 0.0) for ln, _, _ in lados}
        # Para el As máx cuentan todas las que cruzan la cara, desarrolladas o no
        cruzan = {ln: (self._as_fijas(cara, self.viga.apoyos[apoyo_idx].x_fin if ln == "der" else self.viga.apoyos[apoyo_idx].x_inicio,
                                      1 if ln == "der" else -1) if apoyo_idx is not None else 0.0) for ln, _, _ in lados}
        # Las barras fijas ocupan sitio en la capa: cuentan junto a la corrida para decidir si hace falta otra capa
        n_base = corr["cantidad"] + (max(self._n_fijas_cara(apoyo_idx, ln, cara) for ln, _, _ in lados)
                                     if apoyo_idx is not None else 0)
        req = {ln: self._as_requerido_lado(dt, lt, cara, 1, corr["db"]) for ln, dt, lt in lados}
        if cara == "inf" and apoyo_idx is not None:
            self._con_compresion(req, apoyo_idx, lados)
        As_adic = max(r["As_req"] - fijas[ln] for ln, r in req.items()) - corr["area"]
        if As_adic <= TOL_AS:
            return None, req
        dt_gob = max(lados, key=lambda item: req[item[0]]["As_req"])[1]
        otra = "inf" if cara == "sup" else "sup"

        topes: Dict[Tuple[int, float], float] = {}      # cientos de combinaciones, pocas parejas (capas, db)

        def tope(capas: int, db_comb: float) -> float:
            """As adicional máximo para no pasar el As máx en ningún lado (con el d de esas capas y A' = corrida opuesta)."""
            db = max(corr["db"], db_comb)
            if (capas, db) not in topes:
                topes[capas, db] = min(
                    self._As_max(dt, self._peralte(dt, capas, db), self.corridas[otra]["area"], dt.tramo.h - self._d_corrida(dt, otra))
                    - cruzan[ln] for ln, dt, _ in lados) - corr["area"]
            return topes[capas, db]
        sel = dt_gob.selector.seleccionar_adicional(As_adic, self.cfg.diametros_bastones, n_base,
                                                    max_diametros=self.cfg.max_escalones, tope=tope)
        if sel is not None and sel["capas"] >= 2:
            db_max = max(corr["db"], ArmaduraRefuerzo.diametro_maximo(sel["barras"]))
            req = {ln: self._as_requerido_lado(dt, lt, cara, 2, db_max) for ln, dt, lt in lados}
            if cara == "inf" and apoyo_idx is not None:
                self._con_compresion(req, apoyo_idx, lados)
            As_adic = max(r["As_req"] - fijas[ln] for ln, r in req.items()) - corr["area"]
            sel = dt_gob.selector.seleccionar_adicional(As_adic, self.cfg.diametros_bastones, n_base,
                                                        max_diametros=self.cfg.max_escalones, tope=tope)
        if sel is not None and not sel["cubre_requerido"]:
            self.advertencias.append(self._propuesta_sin_espacio(dt_gob, apoyo_idx, cara, As_adic, n_base, tope))
        return sel, req

    def _propuesta_sin_espacio(self, dt: DatosTramo, apoyo_idx: Optional[int], cara: str, As_adic: float, n_base: int,
                               tope: Callable[[int, float], float]) -> str:
        """Aviso con propuesta cuando los bastones que faltan no caben en 2 capas con los diámetros permitidos: con qué
        diámetro mayor sí cabrían (como el diseño, el As máx con A' lo revisa la verificación) o, si con ninguno, que falta
        sección."""
        lugar = f"Apoyo {self.viga.apoyos[apoyo_idx].label}" if apoyo_idx is not None else "Tramo"
        altura = "arriba" if cara == "sup" else "abajo"
        mayor = max(self.cfg.diametros_bastones, key=lambda q: TABLA_ACEROS[q]["diam"])
        otros = [q for q in TABLA_ACEROS if TABLA_ACEROS[q]["diam"] > TABLA_ACEROS[mayor]["diam"] + 1.0e-9
                 and TABLA_ACEROS[q]["diam"] <= 3.6]
        base = (f"{lugar}, {altura}: faltan {As_adic:.2f} cm² de bastones y no caben en 2 capas con los diámetros "
                f"permitidos (hasta {mayor})")
        for q in sorted(otros, key=lambda q: TABLA_ACEROS[q]["diam"]):
            alt = dt.selector.seleccionar_adicional(As_adic, [q], n_base, max_diametros=1, tope=tope)
            if alt is not None and alt["cubre_requerido"]:
                return f"{base}. Con {alt['texto']} sí caben: permita Ø{q} en Parámetros de diseño, o aumente la sección."
        return f"{base}, ni con diámetros mayores: aumente el peralte, el ancho o f'c."

    def _con_compresion(self, req: Dict[str, Dict[str, Any]], apoyo_idx: int,
                        lados: Sequence[Tuple[str, DatosTramo, str]]) -> None:
        """Si el negativo de una cara se diseñó con acero en compresión, el acero inferior que llega a esa cara es su A'
        (E.060 10.3.4): el requerido inferior no baja del A' que pide el momento ni del que deja el acero superior
        colocado (barras comerciales) dentro de As máx = 0.75·Asb + A'·f's/fy."""
        if not self.cfg.considerar_as_compresion or len(self.nudos["sup"]) <= apoyo_idx:
            return
        nudo = self.nudos["sup"][apoyo_idx]
        for ln, dt, _ in lados:
            r, s_l = req[ln], nudo["lados"].get(ln, {})
            A_c = float(s_l.get("As_comp_req", 0.0))
            As_sup = self.corridas["sup"]["area"] + sum(e["cantidad"] * TABLA_ACEROS[e["diametro"]]["area"]
                                                         for p in nudo["piezas"] if ln in p["lados"] for e in p["escalones"])
            d_s = float(s_l.get("d", self._d_corrida(dt, "sup")))
            # d' con el acero inferior en dos capas (lo menos favorable para f's)
            d_c = dt.tramo.h - self._peralte(dt, 2, max(TABLA_ACEROS[d]["diam"] for d in self.cfg.diametros_bastones))
            exceso = As_sup - dt.flex.As_max_doble(d_s, 0.0, d_c)
            if exceso > TOL_AS:
                f_b = dt.flex.As_max_doble(d_s, 1.0, d_c) - dt.flex.As_max_doble(d_s, 0.0, d_c)   # f's/fy en la falla balanceada
                A_c = max(A_c, exceso / f_b) if f_b > 1.0e-6 else A_c
            if math.isfinite(A_c) and A_c > r["As_req"]:
                r["As_req"] = A_c

    def _longitud_grupo_lado(self, dt: DatosTramo, lado_tramo: str, cara: str, As_base: float,
                             n_capas: int, db_cm: float, db_long_max: float, es_escalon_1: bool,
                             As_total: float) -> Dict[str, Any]:
        """Corte teórico y longitud normativa (desde la cara) de un escalón en un lado del nudo."""
        cfg = self.cfg
        c = dt.curvas
        t = dt.tramo
        demanda = c["Mneg_dis"] if cara == "sup" else c["Mpos_dis"]
        cap_base = self._phiMn(dt, cara, As_base, n_capas if As_base > self.corridas[cara]["area"] else 1,
                               db_long_max)
        if t.variable:
            demanda = self._demanda_equivalente(dt, cara, As_base, n_capas if As_base > self.corridas[cara]["area"] else 1,
                                                db_long_max, cap_base)
            x_teo = self._ultimo_corte(c["x"], demanda, cap_base, lado_tramo, t)
        else:
            x_teo = dt.calc.corte_teorico_desde_cara(c["x"], demanda, cap_base, lado_tramo, t.L_n)
        d_ef = self._peralte(dt, n_capas, db_long_max)
        ld = dt.calc.calcular_ld_e060(db_cm, self._es_barra_superior_ld(dt, cara))
        coef = cfg.coef_baston_sup if cara == "sup" else 0.0
        res = dt.calc.longitud_baston(x_teo, d_ef, db_cm, ld, coef, cfg.criterio_corte,
                                      aplicar_coeficiente=(cara == "sup" and es_escalon_1))
        res.update({"phiMn_base": cap_base, "Ld_cm": ld, "d": d_ef, "notas": []})

        # E.060 12.12.3: si la corrida no alcanza 1/3 del As negativo total, el escalón largo
        # debe prolongarse más allá del punto de inflexión max(d, 12db, Ln/16).
        # Criterio: si la envolvente negativa no cambia de signo en el tramo (sismo en luces cortas) no hay punto de
        # inflexión; la continuidad la da la corrida, que recorre todo el tramo, y el bastón se corta por 12.10. Antes se
        # tomaba la inflexión en la cara opuesta y el bastón cruzaba todo el tramo y entraba al vecino.
        x_inf = c["x_inflexion_" + lado_tramo]
        if cara == "sup" and es_escalon_1 and x_inf is None:
            res["notas"].append("Sin punto de inflexión en el tramo: la continuidad la da la corrida (E.060 12.12.3).")
        elif cara == "sup" and es_escalon_1 and self.corridas["sup"]["area"] < As_total / 3.0 - TOL_AS:
            L_inf = x_inf + max(d_ef / 100.0, 12.0 * db_cm / 100.0, t.L_n / 16.0)
            if L_inf > res["L_requerida"]:
                res["L_requerida"] = L_inf
                res["L_final"] = redondear_arriba(L_inf)
                res["gobierna"] = "inflexion_E060_12.12.3"

        L0 = res["L_final"]
        res["L_final"] = self._tope_baston(dt, lado_tramo, L0)
        if res["L_final"] == t.L_n and L0 < t.L_n:
            res["notas"].append(f"Corte a menos de {cfg.distancia_minima_extender_gancho:.2f} m de la cara opuesta: "
                                "se lleva la barra hasta el apoyo adyacente y se ancla.")
        return res

    def _ultimo_corte(self, x: np.ndarray, demanda: np.ndarray, cap: float, lado: str, t: TramoContinuo) -> float:
        """Como ``corte_teorico_desde_cara`` en una cartela: la distancia desde la cara hasta el último punto de la zona del
        apoyo donde la demanda pasa de la capacidad (con d variable puede volver a pasarla lejos de la cara)."""
        s = x if lado == "izq" else t.L_n - x
        zona = s <= float(np.max(np.abs(self._zona_apoyo(t, "izq")))) + 1.0e-9
        pasan = s[zona & (demanda > cap)]
        return float(np.max(pasan)) if pasan.size else 0.0

    def _tope_baston(self, dt: DatosTramo, lado_tramo: str, L: float) -> float:
        """Largo final (m, desde la cara) según la cara opuesta. Punta de un voladizo enfrente: es como una articulación
        (no da empotramiento), el bastón termina recto antes de la punta (la corrida, con su gancho, llega al extremo).
        Regla «Anclar»: cerca de la cara opuesta se lleva al apoyo y se ancla (0 = nunca, salvo que la barra lo alcance)."""
        t = dt.tramo
        opuesto = t.apoyo_der if lado_tramo == "izq" else t.apoyo_izq
        if opuesto.es_libre:
            tope_punta = max(0.0, t.L_n - REC_ANCLAJE_APOYO)
            return redondear_abajo(tope_punta) if L > tope_punta else L
        dist = self.cfg.distancia_minima_extender_gancho
        return t.L_n if L >= t.L_n or (dist > 0.0 and L >= t.L_n - dist) else L

    def _grupos_escalones(self, sel: Dict[str, Any], libres: int) -> List[List[Dict[str, Any]]]:
        """Alternativas de escalonamiento: grupos por diámetro y, con un diámetro único, su división en dos escalones
        (mitades, o lo que cabe en la capa 1 y el resto en la capa 2; ``libres``: sitios libres en la capa 1)."""
        grupos = GrupoBastones.desglosar_grupos(sel["barras"])
        alternativas = [grupos]
        if len(grupos) == 1 and grupos[0]["cant"] >= 2:
            g = grupos[0]
            area_u = TABLA_ACEROS[g["diam"]]["area"]
            divisiones = []
            if self.cfg.max_escalones >= 2 and g["cant"] >= 3:
                divisiones.append(g["cant"] - g["cant"] // 2)
            if 0 < libres < g["cant"]:
                divisiones.append(libres)
            for n1 in dict.fromkeys(divisiones):
                n2 = g["cant"] - n1
                alternativas.append([
                    {**g, "cant": n1, "area": n1 * area_u, "txt": f"{n1}Ø{g['diam']}"},
                    {**g, "cant": n2, "area": n2 * area_u, "txt": f"{n2}Ø{g['diam']}"},
                ])
        return alternativas

    def _evaluar_escalones(self, grupos: List[Dict[str, Any]], lados: Sequence[Tuple[str, DatosTramo, str]],
                           cara: str, capas: int) -> Tuple[List[Dict[str, Any]], int]:
        """Calcula longitudes por grupo y lado; colapsa a 1 escalón si el ahorro es insuficiente."""
        corr = self.corridas[cara]
        db_long_max = max([corr["db"]] + [g["db"] for g in grupos])
        As_total = corr["area"] + sum(g["area"] for g in grupos)
        As_acum = corr["area"]
        for k, g in enumerate(grupos):
            g["lados"] = {}
            for ln, dt, lt in lados:
                g["lados"][ln] = self._longitud_grupo_lado(dt, lt, cara, As_acum, capas, g["db"], db_long_max,
                                                           k == 0, As_total)
            As_acum += g["area"]

        # E.060 12.10.4: el escalón que continúa se ancla ld más allá del punto donde el que se corta deja de ser
        # necesario (su corte teórico)
        for k in range(1, len(grupos)):
            for ln, dt, lt in lados:
                largo, corto = grupos[k - 1]["lados"][ln], grupos[k]["lados"][ln]
                if corto["x_teo"] <= 0.0:
                    continue
                L_req = corto["x_teo"] + largo["Ld_cm"] / 100.0
                if L_req > largo["L_requerida"] + 1.0e-9 and largo["L_final"] < dt.tramo.L_n - 1.0e-9:
                    largo["L_requerida"], largo["gobierna"] = L_req, "ld_E060_12.10.4"
                    largo["L_final"] = self._tope_baston(dt, lt, redondear_arriba(L_req))

        if len(grupos) == 1:
            return grupos, 1
        ahorro = max(grupos[0]["lados"][ln]["L_final"] - grupos[1]["lados"][ln]["L_final"] for ln, _, _ in lados)
        if ahorro < self.cfg.ahorro_minimo_escalon - 1.0e-9:
            for ln, _, _ in lados:
                L0 = max(g["lados"][ln]["L_final"] for g in grupos)
                for g in grupos:
                    g["lados"][ln]["L_final"] = L0
            return grupos, 1
        return grupos, 2

    def _asignar_capas(self, grupos: List[Dict[str, Any]], dt: DatosTramo, cara: str) -> int:
        """Asigna capa 1 o 2 a cada grupo; retorna el número de capas resultante."""
        corr = self.corridas[cara]
        d_mayor = max([corr["diametro"]] + [g["diam"] for g in grupos], key=lambda d: TABLA_ACEROS[d]["diam"])
        libres = dt.selector.max_barras_capa(d_mayor) - corr["cantidad"]
        capas = 1
        for g in grupos:
            if g["cant"] <= libres:
                g["capa"] = 1
                libres -= g["cant"]
            else:
                g["capa"] = 2
                capas = 2
        return capas

    def _disenar_nudo(self, apoyo: NudoApoyo, cara: str) -> Dict[str, Any]:
        """Diseña los bastones de una cara ('sup' | 'inf') en un apoyo (extremo o interior)."""
        corr = self.corridas[cara]
        lados = self._lados_nudo(apoyo)
        sel, req = self._seleccionar_para_lados(lados, cara, apoyo.indice)
        if (cara, apoyo.indice) in self.sin_baston:     # el usuario lo quitó: no se pone otro aquí
            sel = None
        if apoyo.es_libre:
            sel = None    # punta de voladizo: es como una articulación, sin bastones (la corrida llega con su gancho)
        res: Dict[str, Any] = {
            "apoyo_idx": apoyo.indice, "label": apoyo.label, "tipo_apoyo": apoyo.tipo, "cara": cara,
            "es_extremo": apoyo.es_extremo, "As_corrida": corr["area"],
            "lados": {ln: {"Mu": req[ln]["Mu"], "As_req": req[ln]["As_req"], "d": req[ln]["d"],
                           "suficiente": req[ln]["suficiente"], "As_comp_req": req[ln].get("As_comp_req", 0.0)}
                      for ln in req},
            "requiere": sel is not None, "modo": MODO_GANCHO_90 if apoyo.es_extremo else MODO_PASANTE,
            "piezas": [],
        }
        if sel is None:
            return res

        cambio_h = not apoyo.es_extremo and self._cambia_peralte(apoyo)
        interior = not apoyo.es_extremo and len(lados) == 2
        if interior and (cambio_h or apoyo.ancla_bastones or apoyo.tipo == "columna"):
            con = [lado for lado in lados if self._seleccionar_para_lados([lado], cara, apoyo.indice)[0] is not None]
            ancho = max(0.0, apoyo.dimension_paralela - REC_ANCLAJE_APOYO)
            if cambio_h:
                # Entre tramos de distinto peralte el bastón de un lado no entra al otro tramo (sumaría acero a una sección
                # que no lo pide): se ancla en el apoyo, en todo su ancho; si los dos lados llevan bastón arriba (a la misma
                # altura), cada uno en su mitad
                self._disp_anclaje[(apoyo.indice, cara)] = ancho / 2.0 if (cara == "sup" and len(con) > 1) else ancho
            elif apoyo.ancla_bastones:
                # Apoyo ancho: el bastón de un tramo no pasa al otro si este no lo pide; se ancla con Ld recto o gancho en todo
                # el ancho si solo lo lleva un lado, o cada lado en su mitad
                self._disp_anclaje[(apoyo.indice, cara)] = ancho / 2.0 if len(con) > 1 else ancho
            elif len(con) == 1:
                # Columna interior con bastón de un solo lado (el otro tramo no lo pide): dobla en la cara opuesta del nudo
                # en vez de pasar al otro tramo; si el gancho no cabe, pasa como siempre
                self._disp_anclaje[(apoyo.indice, cara)] = ancho
        if (apoyo.indice, cara) in self._disp_anclaje:
            # Bastones de cada lado anclados en el apoyo, con Ld recto o con gancho. Si en algún lado no cabe ni el gancho,
            # el bastón pasa al otro tramo y se diseña con la demanda de los dos lados.
            propios = []
            for lado in lados:
                sel_l, _ = self._seleccionar_para_lados([lado], cara, apoyo.indice)
                if sel_l is None:
                    continue
                modo_l, _ = self._anclaje_placa(apoyo, [lado[1]], ArmaduraRefuerzo.diametro_maximo(sel_l["barras"]), cara)
                if modo_l == MODO_PASANTE:
                    propios = None
                    break
                propios.append((lado, sel_l, modo_l))
            if propios is not None:
                res["modo"] = propios[0][2] if propios else MODO_ANCLADO_LD
                for lado, sel_l, modo_l in propios:
                    res["piezas"].append(self._construir_pieza(apoyo, [lado], sel_l, cara, modo_l))
                return res
        modo = MODO_GANCHO_90 if apoyo.es_extremo else MODO_PASANTE
        res["modo"] = modo
        res["piezas"].append(self._construir_pieza(apoyo, lados, sel, cara, modo))
        return res

    def _construir_pieza(self, apoyo: NudoApoyo, lados: Sequence[Tuple[str, DatosTramo, str]],
                         sel: Dict[str, Any], cara: str, modo: str) -> Dict[str, Any]:
        """Escalonamiento, capas y barras físicas de un paquete de bastones en un apoyo."""
        corr = self.corridas[cara]
        dt0 = lados[0][1]
        d_mayor = max([corr["diametro"]] + [d for _, d in sel["barras"]], key=lambda d: TABLA_ACEROS[d]["diam"])
        libres = dt0.selector.max_barras_capa(d_mayor) - corr["cantidad"]

        def desborde(grupos: List[Dict[str, Any]]) -> int:
            """Barras que no caben en la capa 2 (E.060 7.6)."""
            capa2 = [g for g in grupos if g["capa"] == 2]
            if not capa2:
                return 0
            d2 = max((g["diam"] for g in capa2), key=lambda d: TABLA_ACEROS[d]["diam"])
            return max(0, sum(g["cant"] for g in capa2) - dt0.selector.max_barras_capa(d2))

        base = [dict(g) for g in GrupoBastones.desglosar_grupos(sel["barras"])]
        self._asignar_capas(base, dt0, cara)
        mejor: Optional[Tuple[Tuple[int, float], List[Dict[str, Any]], int, int]] = None
        desborde_base: Optional[int] = None
        # Lo que cabe en la capa 1 y el resto en la capa 2 se prueba solo si el reparto por escalones no cabe
        for alternativa in self._grupos_escalones(sel, libres if desborde(base) > 0 else 0):
            grupos = [dict(g) for g in alternativa]
            capas = self._asignar_capas(grupos, dt0, cara)
            exceso = desborde(grupos)
            desborde_base = exceso if desborde_base is None else desborde_base
            grupos, n_esc = self._evaluar_escalones(grupos, lados, cara, capas)
            peso = sum(g["area"] * sum(g["lados"][ln]["L_final"] for ln, _, _ in lados) for g in grupos)
            es_division = len(alternativa) == 2 and alternativa[0]["diam"] == alternativa[1]["diam"]
            # Dividir sin escalonar solo vale si así las barras caben en las dos capas
            if es_division and n_esc == 1 and exceso >= desborde_base:
                continue
            if mejor is None or (exceso, peso) < (mejor[0][0], mejor[0][1] - 1.0e-6):
                mejor = ((exceso, peso), grupos, n_esc, capas)
        assert mejor is not None
        _, grupos, n_esc, capas = mejor

        es_extremo = apoyo.es_extremo
        tipo = {("sup", True): "BASTON_EXTREMO_SUPERIOR", ("sup", False): "BASTON_PASANTE_SUPERIOR",
                ("inf", True): "BASTON_INFERIOR", ("inf", False): "BASTON_PASANTE_INFERIOR"}[(cara, es_extremo)]
        anclado = modo in (MODO_ANCLADO_LD, MODO_ANCLADO_GANCHO)
        if anclado:
            tipo = "BASTON_ANCLADO_SUPERIOR" if cara == "sup" else "BASTON_ANCLADO_INFERIOR"
        sufijo_lado = f"_{lados[0][0].upper()}" if anclado else ""

        barras: List[BarraDetallada] = []
        for k, g in enumerate(grupos):
            esc = k + 1 if n_esc == 2 else 1
            L_izq = g["lados"]["izq"]["L_final"] if "izq" in g["lados"] else None
            L_der = g["lados"]["der"]["L_final"] if "der" in g["lados"] else None
            notas: List[str] = []
            for ln in g["lados"]:
                notas.extend(g["lados"][ln]["notas"])
            g_ini = g_fin = 0.0
            anc_ini = anc_fin = "recto"
            if es_extremo:
                gancho = self._gancho(cara, g["db"])
                corto = self._anclaje_corto_extremo(apoyo, lados[0][1], g["db"], cara)
                if corto is not None:
                    # Apoyo extremo ancho: el bastón entra solo su Ld (o ldh con gancho); la corrida sí llega al fondo
                    modo_c, largo = corto
                    pata = gancho if modo_c == MODO_ANCLADO_GANCHO else 0.0
                    if apoyo.indice == 0:
                        x_ini, x_fin = apoyo.x_fin - largo, apoyo.x_fin + (L_der or 0.0)
                        g_ini, anc_ini = pata, modo_c
                    else:
                        x_ini, x_fin = apoyo.x_inicio - (L_izq or 0.0), apoyo.x_inicio + largo
                        g_fin, anc_fin = pata, modo_c
                elif apoyo.indice == 0:
                    x_ini, x_fin = apoyo.x_inicio + REC_ANCLAJE_APOYO, apoyo.x_fin + (L_der or 0.0)
                    g_ini, anc_ini = gancho, MODO_GANCHO_90
                else:
                    x_ini, x_fin = apoyo.x_inicio - (L_izq or 0.0), apoyo.x_fin - REC_ANCLAJE_APOYO
                    g_fin, anc_fin = gancho, MODO_GANCHO_90
            elif anclado:
                # Cada diámetro con lo suyo: recto si su Ld cabe en la mitad del muro; si no, con gancho
                ln0, dt0 = lados[0][0], lados[0][1]
                modo_g, largo = self._anclaje_placa(apoyo, [dt0], g["db"], cara)
                if modo_g == MODO_PASANTE:
                    modo_g, largo = modo, self._ldh_en(apoyo, dt0, g["db"])
                pata = self._gancho(cara, g["db"]) if modo_g == MODO_ANCLADO_GANCHO else 0.0
                if ln0 == "izq":
                    x_ini, x_fin = apoyo.x_inicio - (L_izq or 0.0), apoyo.x_inicio + largo
                    anc_fin, g_fin = modo_g, pata
                else:
                    x_ini, x_fin = apoyo.x_fin - largo, apoyo.x_fin + (L_der or 0.0)
                    anc_ini, g_ini = modo_g, pata
            else:
                x_ini, x_fin = apoyo.x_inicio - (L_izq or 0.0), apoyo.x_fin + (L_der or 0.0)
            # El escalón que llega a la cara del apoyo vecino se ancla allí
            for ln, dt, _ in lados:
                if g["lados"][ln]["L_final"] < dt.tramo.L_n - 1.0e-9:
                    continue
                ld = redondear_arriba(g["lados"][ln]["Ld_cm"] / 100.0)
                if ln == "izq":
                    x_ini, anc_ini, g_ini = self._anclar_en_apoyo(dt.tramo.apoyo_izq, "izq", g["db"], cara, ld)
                else:
                    x_fin, anc_fin, g_fin = self._anclar_en_apoyo(dt.tramo.apoyo_der, "der", g["db"], cara, ld)
            L_tot = redondear_arriba((x_fin - x_ini) + g_ini + g_fin)
            barra = BarraDetallada(
                id_barra=f"BASTON_{cara.upper()}_APOYO_{apoyo.indice}{sufijo_lado}_ESC_{esc}" +
                         (f"_G{k + 1}" if n_esc == 1 and len(grupos) > 1 else ""),
                tipo=tipo, cara=cara, diametro=g["diam"], cantidad=int(g["cant"]), capa=int(g["capa"]),
                x_inicio=round(x_ini, 4), x_fin=round(x_fin, 4), longitud_total=L_tot,
                gancho_inicio=g_ini, gancho_fin=g_fin, anclaje_inicio=anc_ini, anclaje_fin=anc_fin,
                escalon=esc, apoyo_idx=apoyo.indice, L_izq=L_izq, L_der=L_der, notas=notas)
            barras.append(barra)
            self.barras.append(barra)

        return {
            "modo": modo, "lados": [ln for ln, _, _ in lados], "seleccion": sel["texto"],
            "As_adicional": sel["area"], "As_adicional_req": sel["As_req"], "capas": capas,
            "n_escalones": n_esc,
            "escalones": [{
                "escalon": (k + 1 if n_esc == 2 else 1), "diametro": g["diam"], "cantidad": g["cant"],
                "capa": g["capa"], "texto": g["txt"],
                "lados": {ln: dict(info) for ln, info in g["lados"].items()},
            } for k, g in enumerate(grupos)],
            "barras": [b.id_barra for b in barras],
            "L_izq": barras[0].L_izq, "L_der": barras[0].L_der, "L_total": barras[0].longitud_total,
        }

    # 4. Balancines centrales
    def _disenar_balancin(self, dt: DatosTramo) -> Dict[str, Any]:
        cfg = self.cfg
        t = dt.tramo
        c = dt.curvas
        corr = self.corridas["inf"]
        # Las barras fijas del usuario que cruzan el centro también resisten
        As_f = self._as_fijas("inf", t.x_inicio_global + float(c["x_Mpos_cen"]))
        if t.variable:          # la sección del punto más exigido
            dt = self._dt_en(dt, float(c["x_Mpos_cen"]))
            t = dt.tramo
        cap = self._phiMn(dt, "inf", corr["area"] + As_f, 1, corr["db"]) if As_f > 0 or t.variable else corr["phiMn_por_tramo"][t.indice]
        M_cen = c["Mpos_cen"]
        M_cara = max(self._momento_cara(dt, "izq", "inf"), self._momento_cara(dt, "der", "inf"))
        dominado = "gravedad" if M_cen >= M_cara else "sismo"
        res: Dict[str, Any] = {
            "tramo_idx": t.indice, "nombre": t.nombre, "Mu_centro": M_cen, "x_Mu_max": c["x_Mpos_cen"],
            "Mu_pos_caras": M_cara, "phiMn_corrida": cap, "dominado_por": dominado,
            # Donde el usuario lo quitó no se pone otro: lo cubre la corrida (o queda la falla a la vista)
            "requiere": M_cen > cap + TOL_M and t.indice not in self.sin_balancin,
        }
        if not res["requiere"]:
            return res

        d1 = self._peralte(dt, 1, corr["db"])
        ds = dt.flex.disenar_seccion(M_cen, d1, d_comp=t.h - self._d_corrida(dt, "sup"))
        d_c = t.h - self._d_corrida(dt, "sup")

        def tope(capas: int, db_comb: float) -> float:
            """As del balancín que no pasa el As máx al centro (E.060 10.3.4)."""
            return self._As_max(dt, self._peralte(dt, capas, max(corr["db"], db_comb)), self.corridas["sup"]["area"], d_c) - corr["area"] - As_f
        # Un balancín es una sola barra (un diámetro, una capa): no se reparte entre capas
        sel = dt.selector.seleccionar_adicional(ds["As_req"] - corr["area"] - As_f, cfg.diametros_bastones,
                                                corr["cantidad"], max_diametros=1, tope=tope, partir=False)
        if sel is None or not ds["suficiente"]:
            # La sección no alcanza ni con ρmáx: igual se coloca el mayor balancín que no pasa el As máx (la falla
            # queda a la vista con su verificación); no se deja la corrida sola como si bastara
            sel = self._balancin_maximo(dt, corr, As_f)
            res["seccion_insuficiente"] = True
            self.advertencias.append(f"{t.nombre}: sección insuficiente para Mu+={M_cen:.2f} t-m en el vano "
                                     f"(ρ > ρmax); se colocó el As máximo. Aumentar sección o f'c.")
            if sel is None:
                res["requiere"] = False
                return res
        n_capas = sel["capas"]
        if n_capas >= 2:
            d2 = self._peralte(dt, 2, max(corr["db"], ArmaduraRefuerzo.diametro_maximo(sel["barras"])))
            ds = dt.flex.disenar_seccion(M_cen, d2, d_comp=t.h - self._d_corrida(dt, "sup"))
            sel = dt.selector.seleccionar_adicional(max(TOL_AS * 2, ds["As_req"] - corr["area"] - As_f),
                                                    cfg.diametros_bastones, corr["cantidad"], max_diametros=1,
                                                    tope=tope, partir=False) or sel
        n, diam = sel["barras"][0]
        db = TABLA_ACEROS[diam]["diam"]
        d_ef = self._peralte(dt, sel["capas"], max(corr["db"], db))

        x_max = c["x_Mpos_cen"]
        cruces = dt.calc.interseccion_curva_capacidad(
            c["x"], self._demanda_equivalente(dt, "inf", corr["area"] + As_f, 1, corr["db"], cap), cap)
        x_a = max([xc for xc in cruces if xc < x_max], default=0.0)
        x_b = min([xc for xc in cruces if xc > x_max], default=t.L_n)
        le = max(d_ef, 12.0 * db) / 100.0
        ini_env, fin_env = max(0.0, x_a - le), min(t.L_n, x_b + le)
        # Ln/7 en el extremo donde empieza o termina la viga (apoyo extremo); Ln/5 en los extremos continuos
        coef_izq = cfg.coef_baston_inf_apoyado if self.viga.tramo_izq_de(t.apoyo_izq) is None else cfg.coef_baston_inf_continuo
        coef_der = cfg.coef_baston_inf_apoyado if self.viga.tramo_der_de(t.apoyo_der) is None else cfg.coef_baston_inf_continuo
        ini_coef, fin_coef = t.L_n / coef_izq, t.L_n - t.L_n / coef_der
        if cfg.criterio_corte == "envolvente_exacta":
            x_ini, x_fin = ini_env, fin_env
        elif cfg.criterio_corte == "coeficientes":
            x_ini, x_fin = ini_coef, fin_coef
        else:
            x_ini, x_fin = min(ini_env, ini_coef), max(fin_env, fin_coef)
        ld = dt.calc.calcular_ld_e060(db, False) / 100.0
        x_ini = max(0.0, min(x_ini, x_max - ld))
        x_fin = min(t.L_n, max(x_fin, x_max + ld))

        c_izq = redondear_abajo(x_ini)
        c_der = redondear_abajo(t.L_n - x_fin)
        notas: List[str] = []
        anc_ini = anc_fin = "recto"
        g_ini = g_fin = 0.0
        x_ini_g = t.x_inicio_global + c_izq
        x_fin_g = t.x_fin_global - c_der
        ld_m = redondear_arriba(ld)
        if c_izq <= 0.0 or c_izq < cfg.distancia_minima_extender_gancho:
            c_izq = 0.0
            x_ini_g, anc_ini, g_ini = self._extender_a_apoyo(t.apoyo_izq, "izq", db, ld_m, notas)
        if c_der <= 0.0 or c_der < cfg.distancia_minima_extender_gancho:
            c_der = 0.0
            x_fin_g, anc_fin, g_fin = self._extender_a_apoyo(t.apoyo_der, "der", db, ld_m, notas)
        L_tot = redondear_arriba(x_fin_g - x_ini_g + g_ini + g_fin)

        barra = BarraDetallada(
            id_barra=f"BALANCIN_TRAMO_{t.indice + 1}", tipo="BALANCIN_CENTRAL", cara="inf", diametro=diam,
            cantidad=int(n), capa=1 if sel["capas"] == 1 else 2, x_inicio=round(x_ini_g, 4),
            x_fin=round(x_fin_g, 4), longitud_total=L_tot, gancho_inicio=g_ini, gancho_fin=g_fin,
            anclaje_inicio=anc_ini, anclaje_fin=anc_fin, tramo_idx=t.indice, notas=notas)
        self.barras.append(barra)
        res.update({
            "As_req": ds["As_req"], "As_adicional": sel["area"], "seleccion": sel["texto"], "capas": sel["capas"],
            "diametro": diam, "cantidad": int(n),
            "x_corte_teorico_izq": x_a, "x_corte_teorico_der": x_b, "le": le, "Ld_m": ld,
            "c_izq": c_izq, "c_der": c_der, "longitud_total": L_tot, "barra": barra.id_barra,
            "rotulo": barra.rotulo, "d": d_ef,
        })
        return res

    def _extender_a_apoyo(self, apoyo: NudoApoyo, lado_tramo: str, db: float, ld_m: float,
                          notas: List[str]) -> Tuple[float, str, float]:
        """Lleva una barra inferior hasta el apoyo y la ancla."""
        notas.append(f"Corte a menos de {self.cfg.distancia_minima_extender_gancho:.2f} m de la cara: "
                     f"se lleva la barra al apoyo {apoyo.label} y se ancla.")
        return self._anclar_en_apoyo(apoyo, lado_tramo, db, "inf", ld_m)

    def _anclar_en_apoyo(self, apoyo: NudoApoyo, lado_tramo: str, db: float, cara: str,
                         ld_m: float) -> Tuple[float, str, float]:
        """
        Extremo de una barra que llega a un apoyo (a la izquierda del tramo si ``lado_tramo`` es 'izq'):
        gancho en columna extrema, Ld recto en placa si cabe, o pasa el apoyo interior.
        """
        tramo = self.viga.tramo_der_de(apoyo) if lado_tramo == "izq" else self.viga.tramo_izq_de(apoyo)
        ldh_m = self._ldh_en(apoyo, self.datos[tramo.indice], db) if tramo is not None else None
        if tramo is not None and not apoyo.es_extremo:
            ld_m = redondear_arriba(self._factor_nucleo(apoyo, self.datos[tramo.indice]) * ld_m)
        modo = apoyo.modo_anclaje(ld_m, ldh_m)
        corto = self._anclaje_corto_extremo(apoyo, self.datos[tramo.indice], db, cara) \
            if (modo == MODO_GANCHO_90 and tramo is not None) else None
        if corto is not None:
            # Apoyo extremo ancho: entra solo su Ld (o ldh con gancho)
            modo_c, largo = corto
            pata = self._gancho(cara, db) if modo_c == MODO_ANCLADO_GANCHO else 0.0
            return (apoyo.x_fin - largo if lado_tramo == "izq" else apoyo.x_inicio + largo), modo_c, pata
        if modo == MODO_GANCHO_90:
            x = apoyo.x_inicio + REC_ANCLAJE_APOYO if lado_tramo == "izq" else apoyo.x_fin - REC_ANCLAJE_APOYO
            return x, modo, self._gancho(cara, db)
        if modo in (MODO_ANCLADO_LD, MODO_ANCLADO_GANCHO):
            largo = ld_m if modo == MODO_ANCLADO_LD else ldh_m
            pata = self._gancho(cara, db) if modo == MODO_ANCLADO_GANCHO else 0.0
            return (apoyo.x_fin - largo if lado_tramo == "izq" else apoyo.x_inicio + largo), modo, pata
        # Pasa el apoyo interior y, si su ancho no alcanza, sigue al otro lado hasta completar Ld desde la cara
        if lado_tramo == "izq":
            vecino = self.viga.tramo_izq_de(apoyo)
            x = min(apoyo.x_inicio, apoyo.x_fin - ld_m)
            return (max(x, vecino.x_inicio_global) if vecino is not None else x), modo, 0.0
        vecino = self.viga.tramo_der_de(apoyo)
        x = max(apoyo.x_fin, apoyo.x_inicio + ld_m)
        return (min(x, vecino.x_fin_global) if vecino is not None else x), modo, 0.0

    def _igualar_patas(self) -> None:
        """Las barras con gancho en un extremo de la viga comparten la pata; longitudes y empalmes con la pata final."""
        # Gancho que termina junto a un tramo chato (h ≤ h_max, también en un eje mixto): la pata típica de 15 cm, que
        # cabe en su peralte (la estándar de 16 db se saldría de la sección)
        if self.cfg.chatas_gravedad:
            tramos = self.viga.tramos
            for b in self.barras:
                # El tramo del que viene la barra a ese extremo (no el vecino al otro lado del apoyo donde se ancla)
                t_ini = next((q for q in tramos if q.x_fin_global > b.x_inicio + 1.0e-6), tramos[-1])
                t_fin = next((q for q in reversed(tramos) if q.x_inicio_global < b.x_fin - 1.0e-6), tramos[0])
                for clave, t, lado in (("gancho_inicio", t_ini, "izq"), ("gancho_fin", t_fin, "der")):
                    if getattr(b, clave) > PATA_GANCHO_CHATA and self.cfg.es_chata(t.h_cara(lado)):
                        pata = PATA_GANCHO_CHATA
                        if t.variable:          # punta de la cartela: la pata cabe entre los recubrimientos
                            pata = min(pata, max(0.10, redondear_abajo((t.h_cara(lado) - 2.0 * t.seccion.rec_libre) / 100.0)))
                        setattr(b, clave, pata)
                b.longitud_total = redondear_arriba(b.x_fin - b.x_inicio + b.gancho_inicio + b.gancho_fin)
        for clave in ("gancho_inicio", "gancho_fin"):
            for cara in ("sup", "inf"):
                extremo = "anclaje_inicio" if clave == "gancho_inicio" else "anclaje_fin"
                grupo = [b for b in self.barras if b.cara == cara and getattr(b, clave) > 0.0 and getattr(b, extremo) == MODO_GANCHO_90]
                pata = max((getattr(b, clave) for b in grupo), default=0.0)
                for b in grupo:
                    setattr(b, clave, pata)
                    b.longitud_total = redondear_arriba(b.x_fin - b.x_inicio + b.gancho_inicio + b.gancho_fin)
        por_id = {b.id_barra: b for b in self.barras}
        for cara in ("sup", "inf"):
            db = self.corridas[cara]["db"]
            for r in self.corridas[cara]["barras_fisicas"]:
                b = por_id[r["id_barra"]]
                r["longitud_total"] = b.longitud_total
                r["gancho"] = max(b.gancho_inicio, b.gancho_fin)
                r["empalmes"] = self._empalmes(b.longitud_total, db, cara)
            for nudo in self.nudos[cara]:
                for pieza in nudo["piezas"]:
                    pieza["L_total"] = por_id[pieza["barras"][0]].longitud_total
        for bal in self.balancines:
            if bal.get("barra"):
                b = por_id[bal["barra"]]
                bal["longitud_total"], bal["rotulo"] = b.longitud_total, b.rotulo

    def _reacomodar_capas(self) -> None:
        """
        Los bastones de cada apoyo y los balancines se ubican cada uno por su cuenta; donde se superponen pueden no
        caber juntos en la capa 1 (E.060 7.6). En cada sección donde la capa 1 se llena, la barra más corta que no es
        corrida pasa a la capa 2, hasta que quepa. Luego se actualizan las capas de nudos y balancines, que fijan d.
        """
        def tramo_en(x: float) -> DatosTramo:
            """El tramo de x; dentro de un apoyo, el más ancho de sus dos vecinos (las barras entran al apoyo, no a la
            viga angosta del otro lado: p. ej. de una chata de 25 cm a una placa junto a una viga de 20 cm)."""
            dentro = [dt for dt in self.datos if dt.tramo.x_inicio_global - 1.0e-9 <= x <= dt.tramo.x_fin_global + 1.0e-9]
            if dentro:
                return dentro[0]
            dist = lambda dt: max(0.0, dt.tramo.x_inicio_global - x, x - dt.tramo.x_fin_global)  # noqa: E731
            cerca = sorted(self.datos, key=dist)
            vecinos = [dt for dt in cerca[:2] if dist(dt) <= dist(cerca[0]) + 2.0]
            return max(vecinos, key=lambda dt: dt.tramo.b)

        for cara in ("sup", "inf"):
            # En los tramos y también dentro de los apoyos, donde se cruzan las barras de ambos lados
            puntos = [x for dt in self.datos for x in (dt.tramo.x_inicio_global + 0.005,
                                                      0.5 * (dt.tramo.x_inicio_global + dt.tramo.x_fin_global),
                                                      dt.tramo.x_fin_global - 0.005)]
            puntos += [x for b in self.barras if b.cara == cara for x in (b.x_inicio + 0.005, b.x_fin - 0.005)]
            for _ in range(len(self.barras)):
                peor: Optional[Tuple[int, List[BarraDetallada]]] = None
                for x in puntos:
                    bs = [b for b in self.barras if b.cara == cara and b.capa == 1 and b.x_inicio <= x <= b.x_fin]
                    if not bs:
                        continue
                    d_mayor = max((b.diametro for b in bs), key=lambda d: TABLA_ACEROS[d]["diam"])
                    exceso = sum(b.cantidad for b in bs) - tramo_en(x).selector.max_barras_capa(d_mayor)
                    movibles = [b for b in bs if not b.tipo.startswith("CORRIDA") and not b.fija]
                    if exceso > 0 and movibles and (peor is None or exceso > peor[0]):
                        peor = (exceso, movibles)
                if peor is None:
                    break

                def llena_capa2(b: BarraDetallada) -> bool:
                    """Si en la capa 2 la barra ya no cabría en algún punto de su largo."""
                    for x in [p for p in puntos if b.x_inicio <= p <= b.x_fin]:
                        bs2 = [q for q in self.barras if q.cara == cara and q.capa == 2 and q.x_inicio <= x <= q.x_fin] + [b]
                        d2 = max((q.diametro for q in bs2), key=lambda d: TABLA_ACEROS[d]["diam"])
                        if sum(q.cantidad for q in bs2) > tramo_en(x).selector.max_barras_capa(d2):
                            return True
                    return False
                def deficit(b: BarraDetallada) -> float:
                    """Momento que faltaría en caras y centros (tonf-m) si la barra baja a la capa 2 (menor d)."""
                    b.capa = 2
                    falta = self._deficit_momento(cara)
                    b.capa = 1
                    return round(falta, 3)
                # Baja la que cabe en la capa 2 y menos resistencia quita donde hace falta; a igualdad, la más corta
                min(peor[1], key=lambda b: (llena_capa2(b), deficit(b), b.x_fin - b.x_inicio)).capa = 2

            def exceso_en(x: float, capa: int, extra: Optional[BarraDetallada] = None) -> int:
                bs = [q for q in self.barras if q.cara == cara and q.capa == capa and q.x_inicio <= x <= q.x_fin] + ([extra] if extra else [])
                if not bs:
                    return 0
                d = max((q.diametro for q in bs), key=lambda dd: TABLA_ACEROS[dd]["diam"])
                return sum(q.cantidad for q in bs) - tramo_en(x).selector.max_barras_capa(d)
            # Si la capa 2 no alcanza, sube a la capa 1 lo que cabe allí en todo su largo (la más larga primero)
            if any(exceso_en(x, 2) > 0 for x in puntos):
                for b in sorted([q for q in self.barras if q.cara == cara and q.capa == 2 and not q.fija
                                 and not q.tipo.startswith("CORRIDA")], key=lambda q: q.x_inicio - q.x_fin):
                    if all(exceso_en(x, 1, b) <= 0 for x in puntos if b.x_inicio <= x <= b.x_fin):
                        b.capa = 1
        # Las capas de nudos y balancines siguen a sus barras (definen d en las capacidades)
        por_id = {b.id_barra: b for b in self.barras}
        for cara in ("sup", "inf"):
            for nudo in self.nudos[cara]:
                for pieza in nudo["piezas"]:
                    for esc, idb in zip(pieza["escalones"], pieza["barras"]):
                        esc["capa"] = por_id[idb].capa
                    pieza["capas"] = max([1] + [e["capa"] for e in pieza["escalones"]])
        for bal in self.balancines:
            if bal.get("barra"):
                bal["capas"] = por_id[bal["barra"]].capa

    # 5. Capacidades instaladas en caras
    def _barras_en_cara(self, apoyo_idx: int, lado_nudo: str, cara: str) -> List[BarraDetallada]:
        """Barras que cruzan la cara del apoyo y siguen dentro del tramo de ese lado (corridas, bastones y balancines)."""
        apoyo = self.viga.apoyos[apoyo_idx]
        if lado_nudo == "der":     # tramo a la derecha del apoyo: cara en x_fin
            x = apoyo.x_fin
            return [b for b in self.barras if b.cara == cara and b.x_inicio <= x + 1.0e-6 and b.x_fin > x + 0.01]
        x = apoyo.x_inicio
        return [b for b in self.barras if b.cara == cara and b.x_fin >= x - 1.0e-6 and b.x_inicio < x - 0.01]

    def _as_instalado_cara(self, apoyo_idx: int, lado_nudo: str, cara: str) -> Tuple[float, int, float]:
        """(As instalado, n_capas, db máximo) en la cara de un apoyo vista desde el lado indicado: todo lo que la cruza."""
        bs = self._barras_en_cara(apoyo_idx, lado_nudo, cara)
        if not bs:
            corr = self.corridas[cara]
            return corr["area"], 1, corr["db"]
        return (sum(b.area for b in bs), max(b.capa for b in bs), max(TABLA_ACEROS[b.diametro]["diam"] for b in bs))

    def _completar_balancines(self) -> None:
        """
        Si al pasar barras a la capa 2 (menor d) el centro del vano ya no cubre el diagrama, el balancín suma barras de
        su mismo diámetro hasta cubrirlo (como máximo 4 más).
        """
        por_id = {b.id_barra: b for b in self.barras}
        for bal, dt in zip(self.balancines, self.datos):
            b = por_id.get(bal.get("barra", ""))
            if b is None or bal.get("seccion_insuficiente"):
                continue   # sección insuficiente: ya lleva el As máximo que admite (más barras pasarían ρmáx)
            t = dt.tramo
            x = t.x_inicio_global + float(bal["x_Mu_max"])
            for _ in range(4):
                if self._phiMn_en(dt, x, "inf") >= float(bal["Mu_centro"]) - TOL_M:
                    break
                b.cantidad += 1
            if b.cantidad != bal["cantidad"]:
                bal.update({"cantidad": b.cantidad, "As_adicional": b.area, "rotulo": b.rotulo,
                            "seleccion": f"{b.cantidad}Ø{b.diametro}", "capas": b.capa})

    def _cap_cara(self, dt: DatosTramo, lado_tramo: str, cara: str) -> Tuple[float, float, float]:
        """(ϕMn, As, As máx) de una cara del tramo con todo lo que la cruza, como _capacidades_caras y _verificar."""
        dt = self._dt_cara(dt, lado_tramo)
        t = dt.tramo
        apoyo, lado_nudo = (t.apoyo_izq, "der") if lado_tramo == "izq" else (t.apoyo_der, "izq")
        otra = "inf" if cara == "sup" else "sup"
        As_t, cap_t, db_t = self._as_instalado_cara(apoyo.indice, lado_nudo, cara)
        As_c, cap_c, db_c = self._as_instalado_cara(apoyo.indice, lado_nudo, otra)
        d_t, d_c = self._peralte(dt, cap_t, db_t), t.h - self._peralte(dt, cap_c, db_c)
        return dt.flex.calcular_phiMn_exacto(As_t, d_t, As_c, d_c), As_t, self._As_max(dt, d_t, As_c, d_c)

    def _mu_cara(self, dt: DatosTramo, lado_tramo: str, cara: str) -> float:
        """Momento de diseño en la cara: Mu-; abajo, Mu+ y k1·Mu- (salvo extremo liberado), como _verificar."""
        c, t = dt.curvas, dt.tramo
        if cara == "sup":
            return c["Mneg_" + lado_tramo]
        k1 = 0.0 if t.liberado[lado_tramo] or c["k1"] <= 0 else c["k1"] * c["Mneg_" + lado_tramo]
        return max(c["Mpos_" + lado_tramo], k1)

    def _deficit_momento(self, cara: str) -> float:
        """Suma de lo que falta de ϕMn para Mu en las caras de los apoyos y, abajo, en el centro de cada vano."""
        falta = 0.0
        for dt in self.datos:
            for lado in ("izq", "der"):
                falta += max(0.0, self._mu_cara(dt, lado, cara) - self._cap_cara(dt, lado, cara)[0])
            if cara == "inf":
                x = dt.tramo.x_inicio_global + float(dt.curvas["x_Mpos_cen"])
                falta += max(0.0, float(dt.curvas["Mpos_cen"]) - self._phiMn_en(dt, x, "inf"))
        return falta

    def _completar_bastones(self) -> bool:
        """
        Como _completar_balancines en las caras de los apoyos: si al pasar barras a otra capa (menor d) una cara ya no
        cubre su momento de diseño (Mu-, o Mu+ y k1·Mu-), los bastones de ese apoyo suman barras de su diámetro (del
        escalón más largo al más corto, en la capa que tenga sitio) hasta cubrirlo, sin pasar el As máx (como máximo 4
        más). Devuelve si cambió algo.
        """
        cambio = False
        por_id = {b.id_barra: b for b in self.barras}
        for dt in self.datos:
            t = dt.tramo
            for lado_tramo, apoyo, lado_nudo in (("izq", t.apoyo_izq, "der"), ("der", t.apoyo_der, "izq")):
                for cara in ("sup", "inf"):
                    Mu = self._mu_cara(dt, lado_tramo, cara)
                    piezas = [p for p in self.nudos[cara][apoyo.indice]["piezas"] if lado_nudo in p["lados"]]
                    barras = [por_id[i] for p in piezas for i in p["barras"] if i in por_id and not por_id[i].fija]
                    if not barras:
                        continue
                    # Del escalón más largo al más corto: si una capa ya está llena, se prueba con el bastón de la otra
                    # (p. ej. la capa 1 llena con la corrida y la 2 con sitio)
                    sumadas = 0
                    for b in sorted(barras, key=lambda q: q.x_fin - q.x_inicio, reverse=True):
                        while sumadas < 4 and self._cap_cara(dt, lado_tramo, cara)[0] < Mu - TOL_M:
                            b.cantidad += 1
                            if not self._admite(b):
                                b.cantidad -= 1
                                break
                            sumadas += 1
                            cambio = True
        if cambio:
            self._sincronizar_piezas()
        return cambio

    def _admite(self, b: BarraDetallada) -> bool:
        """La barra cabe en su capa a todo su largo (E.060 7.6) y ninguna cara de apoyo que cruza pasa el As máx."""
        xs = [b.x_inicio + 0.005, b.x_fin - 0.005] + [x for dt in self.datos for x in (dt.tramo.x_inicio_global + 0.005,
              dt.tramo.x_fin_global - 0.005) if b.x_inicio + 0.005 <= x <= b.x_fin - 0.005]
        for x in xs:
            bs = [q for q in self.barras if q.cara == b.cara and q.capa == b.capa and q.x_inicio <= x <= q.x_fin]
            d_mayor = max((q.diametro for q in bs), key=lambda d: TABLA_ACEROS[d]["diam"])
            dt = min(self.datos, key=lambda q: max(0.0, q.tramo.x_inicio_global - x, x - q.tramo.x_fin_global))
            if sum(q.cantidad for q in bs) > dt.selector.max_barras_capa(d_mayor):
                return False
        for dt in self.datos:
            t = dt.tramo
            for lado_tramo, x in (("izq", t.x_inicio_global), ("der", t.x_fin_global)):
                if b.x_inicio <= x + 1.0e-6 and b.x_fin >= x - 1.0e-6:
                    _, As, As_max = self._cap_cara(dt, lado_tramo, b.cara)
                    if As > As_max + TOL_AS:
                        return False
        return True

    def _sincronizar_piezas(self) -> None:
        """Cantidades, textos y capas de los escalones de cada pieza según sus barras."""
        por_id = {b.id_barra: b for b in self.barras}
        for cara in ("sup", "inf"):
            for nudo in self.nudos[cara]:
                for pieza in nudo["piezas"]:
                    for esc, idb in zip(pieza["escalones"], pieza["barras"]):
                        b = por_id.get(idb)
                        if b is not None:
                            esc.update({"cantidad": b.cantidad, "texto": f"{b.cantidad}Ø{b.diametro}", "capa": b.capa})
                    pieza["seleccion"] = " + ".join(e["texto"] for e in pieza["escalones"])
                    pieza["As_adicional"] = round(sum(e["cantidad"] * TABLA_ACEROS[e["diametro"]]["area"] for e in pieza["escalones"]), 3)
                    pieza["capas"] = max([1] + [e["capa"] for e in pieza["escalones"]])

    def _phiMn_en(self, dt: DatosTramo, x: float, cara: str) -> float:
        """ϕMn (tonf-m) en la abscisa global x con las barras que la cruzan en esa cara, con su capa (fija d)."""
        bs = [b for b in self.barras if b.cara == cara and b.x_inicio <= x <= b.x_fin]
        if not bs:
            return 0.0
        dt = self._dt_en(dt, x - dt.tramo.x_inicio_global)
        return self._phiMn(dt, cara, sum(b.area for b in bs), max(b.capa for b in bs),
                           max(TABLA_ACEROS[b.diametro]["diam"] for b in bs))

    def _asegurar_ld_en_caras(self) -> bool:
        """
        E.060 12.10.3 y 12.11: la barra que una cara necesita entra al tramo al menos Ld, y max(d, 12·db) más allá del corte
        teórico. Cada bastón propio ya nace así; falta la barra que llega del tramo vecino (bastón o balancín), que pasa el
        apoyo solo hasta completar Ld desde la cara por donde entró: si sin ella no se cubre el diagrama, se alarga.
        True si alargó alguna.
        """
        alargo = False
        for dt in self.datos:
            t = dt.tramo
            if t.apoyo_izq.es_libre or t.apoyo_der.es_libre:
                continue
            for lado, x0, s in (("izq", t.x_inicio_global, 1), ("der", t.x_fin_global, -1)):
                for b in [q for q in self.barras if not q.fija and not q.tipo.startswith("CORRIDA") and self._cruza_cara(q, x0, s)]:
                    if (b.anclaje_fin if s > 0 else b.anclaje_inicio) not in PUNTA_RECTA:
                        continue
                    db = TABLA_ACEROS[b.diametro]["diam"]
                    ld = dt.calc.calcular_ld_e060(db, self._es_barra_superior_ld(dt, b.cara))
                    L = (b.x_fin - x0) * s if s > 0 else (b.x_inicio - x0) * s
                    if L >= ld / 100.0 - 1.0e-6 or L >= t.L_n - 1.0e-6:
                        continue
                    x_teo = self._corte_sin(dt, lado, b)
                    if x_teo is None:
                        continue            # la cara no la necesita: basta lo que pasa del apoyo
                    d = self._peralte(self._dt_cara(dt, lado), b.capa, db)
                    L_req = dt.calc.longitud_baston(x_teo, d, db, ld, 0.0, "envolvente_exacta", False)["L_final"]
                    self._alargar(b, dt, lado, self._tope_baston(dt, lado, L_req))
                    alargo = True
        return alargo

    def _corte_sin(self, dt: DatosTramo, lado: str, b: BarraDetallada) -> Optional[float]:
        """Distancia (m) desde la cara hasta donde las demás barras, con lo que desarrollan, ya cubren el diagrama sin ``b``;
        None si lo cubren desde la cara."""
        t, s = dt.tramo, 1 if lado == "izq" else -1
        x0 = t.x_inicio_global if s > 0 else t.x_fin_global
        demanda = dt.curvas["Mneg_dis" if b.cara == "sup" else "Mpos_dis"]
        for k in range(int(t.L_n / 2.0 / 0.05) + 1):
            x = x0 + s * 0.05 * k
            xl = min(max(x - t.x_inicio_global, 0.0), t.L_n)
            Mu = self._mu_cara(dt, lado, b.cara) if k == 0 else float(np.interp(xl, dt.curvas["x"], demanda))
            otras = [q for q in self.barras if q is not b and q.cara == b.cara and q.x_inicio <= x + 1.0e-6 and q.x_fin >= x - 1.0e-6]
            As = sum(q.area * self._desarrollo(q, x) for q in otras)
            cap = self._phiMn(self._dt_en(dt, xl), b.cara, As, max([1] + [q.capa for q in otras]),
                              max([self.corridas[b.cara]["db"]] + [TABLA_ACEROS[q.diametro]["diam"] for q in otras])) if As > 0.0 else 0.0
            if cap >= Mu - TOL_M:
                return None if k == 0 else 0.05 * k
        return t.L_n / 2.0

    def _alargar(self, b: BarraDetallada, dt: DatosTramo, lado: str, L: float) -> None:
        """Lleva la punta de la barra que entra por la cara ``lado`` del tramo hasta L (m); si llega a la cara opuesta, se ancla
        en ese apoyo."""
        t = dt.tramo
        ancla, pata = "recto", 0.0
        x = t.x_inicio_global + L if lado == "izq" else t.x_fin_global - L
        if L >= t.L_n - 1.0e-9:
            ld = redondear_arriba(dt.calc.calcular_ld_e060(TABLA_ACEROS[b.diametro]["diam"], self._es_barra_superior_ld(dt, b.cara)) / 100.0)
            x, ancla, pata = self._anclar_en_apoyo(t.apoyo_der if lado == "izq" else t.apoyo_izq, "der" if lado == "izq" else "izq",
                                                   TABLA_ACEROS[b.diametro]["diam"], b.cara, ld)
        if lado == "izq":
            b.x_fin, b.anclaje_fin, b.gancho_fin = round(x, 4), ancla, pata
            if b.apoyo_idx is not None:
                b.L_der, b.apoyo_der_idx = round(L, 4), (None if t.apoyo_izq.indice == b.apoyo_idx else t.apoyo_izq.indice)
        else:
            b.x_inicio, b.anclaje_inicio, b.gancho_inicio = round(x, 4), ancla, pata
            if b.apoyo_idx is not None:
                b.L_izq, b.apoyo_izq_idx = round(L, 4), (None if t.apoyo_der.indice == b.apoyo_idx else t.apoyo_der.indice)
        b.longitud_total = redondear_arriba(b.x_fin - b.x_inicio + b.gancho_inicio + b.gancho_fin)
        b.notas.append("Entra su Ld desde la cara del apoyo, que la necesita (E.060 12.10.3 y 12.11).")

    def _quitar_bastones_cubiertos(self) -> None:
        """
        Manda el diagrama: un paquete de bastones inferiores del apoyo sobra si, sin él, las barras que quedan (corrida y
        balancín que llega a la cara por la regla «Anclar») siguen cubriendo el diagrama de diseño en todo su largo.
        Se prueba con las capas ya asignadas; si en algún punto no alcanza, el paquete se repone.
        """
        for nudo in self.nudos["inf"]:
            quedan = []
            for pieza in nudo["piezas"]:
                ids = set(pieza["barras"])
                propias = [b for b in self.barras if b.id_barra in ids]
                self.barras = [b for b in self.barras if b.id_barra not in ids]
                cubierta = bool(propias)
                for dt in self.datos:
                    t, c = dt.tramo, dt.curvas
                    # Dentro del tramo, sin la cara justa: ahí empiezan las barras del tramo vecino, que no entran a este
                    x0 = max(t.x_inicio_global + 0.005, min(b.x_inicio for b in propias))
                    x1 = min(t.x_fin_global - 0.005, max(b.x_fin for b in propias))
                    if x1 <= x0:
                        continue
                    # A 5 mm de la cara rige lo que _verificar() exige en la cara: el diagrama interpolado ya bajó ahí
                    cara_izq = max(c["Mpos_izq"], 0.0 if t.liberado["izq"] else c["k1"] * c["Mneg_izq"])
                    cara_der = max(c["Mpos_der"], 0.0 if t.liberado["der"] else c["k1"] * c["Mneg_der"])
                    for xg in np.linspace(x0, x1, 25):
                        Mu = float(np.interp(xg - t.x_inicio_global, c["x"], c["Mpos_dis"]))
                        if xg <= t.x_inicio_global + 0.005 + 1.0e-9:
                            Mu = max(Mu, cara_izq)
                        elif xg >= t.x_fin_global - 0.005 - 1.0e-9:
                            Mu = max(Mu, cara_der)
                        if self._phiMn_en(dt, float(xg), "inf") < Mu - TOL_M:
                            cubierta = False
                            break
                    if not cubierta:
                        break
                # Con A' considerado, el acero inferior de la cara también es el que deja resistir el negativo sin pasar
                # As máx (E.060 10.3.4): sin él, el superior de esa cara debe seguir cumpliendo
                if cubierta and self.cfg.considerar_as_compresion:
                    a = self.viga.apoyos[nudo["apoyo_idx"]]
                    for t, lado in ((self.viga.tramo_izq_de(a), "der"), (self.viga.tramo_der_de(a), "izq")):
                        if t is None:
                            continue
                        dt = self.datos[t.indice]
                        cap, As, As_max = self._cap_cara(dt, lado, "sup")
                        if As > As_max + TOL_AS or cap < self._mu_cara(dt, lado, "sup") - TOL_M:
                            cubierta = False
                if cubierta:
                    nudo["nota"] = "Bastones inferiores innecesarios: las barras que llegan a la cara ya cubren el diagrama."
                else:
                    self.barras.extend(propias)
                    quedan.append(pieza)
            if len(quedan) != len(nudo["piezas"]):
                nudo["piezas"], nudo["requiere"] = quedan, bool(quedan)

    # Ganchos dentro de los apoyos
    def _gancho_dentro(self, b: BarraDetallada, ext: str) -> Optional[Tuple[NudoApoyo, DatosTramo, float]]:
        """(apoyo, tramo del que llega, profundidad desde su cara en m) del extremo de una barra anclada con gancho dentro
        de un apoyo; None si ese extremo no es así."""
        if getattr(b, "anclaje_" + ext) != MODO_ANCLADO_GANCHO:
            return None
        x = getattr(b, "x_" + ext)
        a = next((q for q in self.viga.apoyos if q.x_inicio - 1.0e-6 <= x <= q.x_fin + 1.0e-6), None)
        t = None if a is None else (self.viga.tramo_izq_de(a) if ext == "fin" else self.viga.tramo_der_de(a))
        if a is None or t is None:
            return None
        return a, self.datos[t.indice], (x - a.x_inicio if ext == "fin" else a.x_fin - x)

    def _ganchos_cortos_al_fondo(self) -> None:
        """
        Apoyo extremo: los bastones con anclaje corto en gancho que no caben a la separación visible (PASO_GANCHOS) antes de
        los ganchos del fondo —ni hacia el fondo ni hacia el tramo sin bajar de su ldh— llegan al fondo con la corrida (sus
        ganchos se anidan allí). Varios ganchos sueltos a 2 cm uno de otro en una placa angosta no se leen en el plano.
        """
        for apoyo, ext in ((self.viga.apoyos[0], "inicio"), (self.viga.apoyos[-1], "fin")):
            cortos = [(b, g) for b in self.barras if not b.fija for g in [self._gancho_dentro(b, ext)] if g is not None and g[0] is apoyo]
            if len(cortos) < 2:
                continue
            n = len(cortos)
            prof = [g[2] for _, g in cortos]
            minimo = max(self._ldh_real(apoyo, g[1], TABLA_ACEROS[b.diametro]["diam"]) for b, g in cortos)
            # Ganchos del fondo (corrida y bastones que llegan allí): ocupan hacia dentro hasta n·dx; los cortos, con la
            # holgura del anclaje corto antes de ellos
            n_fondo = sum(1 for b in self.barras if getattr(b, "anclaje_" + ext) == MODO_GANCHO_90 and getattr(b, "gancho_" + ext) > 0.0)
            tope = apoyo.longitud_anclaje_disponible - max(HOLGURA_ANCLAJE_CORTO, (n_fondo - 1) * DX_GANCHO_CONCENTRICO + PASO_GANCHOS)
            if min(prof) + (n - 1) * PASO_GANCHOS <= tope + 1.0e-6 or max(prof) - (n - 1) * PASO_GANCHOS >= minimo - 1.0e-6:
                continue
            for b, _ in cortos:
                x = apoyo.x_inicio + REC_ANCLAJE_APOYO if ext == "inicio" else apoyo.x_fin - REC_ANCLAJE_APOYO
                setattr(b, "x_" + ext, round(x, 4))
                setattr(b, "anclaje_" + ext, MODO_GANCHO_90)
                setattr(b, "gancho_" + ext, self._gancho(b.cara, TABLA_ACEROS[b.diametro]["diam"]))
                b.longitud_total = redondear_arriba(b.x_fin - b.x_inicio + b.gancho_inicio + b.gancho_fin)
                b.notas.append(f"Llega al fondo de {apoyo.label} con la corrida: sus ganchos cortos no cabían separados.")

    def _minimos_ganchos(self) -> None:
        """Anclaje mínimo (ldh) de cada extremo con gancho dentro de un apoyo: el dibujo no lo anida más corto."""
        for b in self.barras:
            for ext in ("inicio", "fin"):
                g = self._gancho_dentro(b, ext)
                setattr(b, "min_" + ext, round(self._ldh_real(g[0], g[1], TABLA_ACEROS[b.diametro]["diam"]), 4) if g else 0.0)

    # Barras iguales que casi se tocan: una sola barra
    def _unir_barras_cercanas(self) -> bool:
        """
        Dos bastones de una cara con el mismo diámetro y la misma cantidad que se cruzan, o cuyas puntas quedan a menos de
        ``distancia_unir_barras`` —anclados a cada lado de una placa, o dos bastones que casi se tocan en un tramo— se
        vuelven una sola barra que va de corrido, como se arma en obra. Si se cruzan con distinta cantidad (mismo
        diámetro), la cantidad común va de corrido y el resto queda como bastón de su lado. Se unen solo si la barra unida
        cabe en su capa, no pasa el As máx en las caras que cruza y, donde las dos se solapaban, lo que queda sigue cubriendo
        el diagrama. Los escalones de un mismo paquete no se unen entre sí. Devuelve si unió alguna.
        """
        cambio = False
        for cara in ("sup", "inf"):
            descartados: set = set()
            while True:
                pieza_de = {idb: (n["apoyo_idx"], k) for n in self.nudos[cara] for k, p in enumerate(n["piezas"]) for idb in p["barras"]}
                bs = sorted((b for b in self.barras if b.cara == cara and b.tipo.startswith("BASTON") and not b.fija),
                            key=lambda q: (q.x_inicio, q.x_fin, q.id_barra))
                pares = []
                for i, a in enumerate(bs):
                    for b in bs[i + 1:]:
                        if (a.id_barra, b.id_barra) in descartados or a.diametro != b.diametro:
                            continue
                        if pieza_de.get(a.id_barra, a.id_barra) == pieza_de.get(b.id_barra, b.id_barra):
                            continue
                        sep = max(a.x_inicio, b.x_inicio) - min(a.x_fin, b.x_fin)
                        # Iguales: si quedan cerca (o una repite a la otra). Con distinta cantidad, si casi se tocan o se
                        # cruzan y cada una sigue más allá de la otra (en una placa, cada lado con su anclaje): la cantidad
                        # común va de corrido; no si una queda dentro de la otra
                        cruzan = sep < -1.0e-6 and a.x_inicio < b.x_inicio - 1.0e-6 and a.x_fin < b.x_fin - 1.0e-6
                        if self._se_unen(sep) and (a.cantidad == b.cantidad or cruzan or sep >= -1.0e-6):
                            pares.append((abs(sep), a, b))
                if not pares:
                    break
                _, a, b = min(pares, key=lambda q: q[0])
                descartados.add((a.id_barra, b.id_barra))
                if self._unir(a, b):
                    cambio = True
        if cambio:
            por_id = {b.id_barra: b for b in self.barras}
            for cara in ("sup", "inf"):
                for nudo in self.nudos[cara]:
                    for pieza in nudo["piezas"]:
                        b0 = por_id[pieza["barras"][0]]
                        pieza.update({"L_izq": b0.L_izq, "L_der": b0.L_der, "L_total": b0.longitud_total})
        return cambio

    def _unir(self, a: BarraDetallada, b: BarraDetallada) -> bool:
        """Une b en a (a se alarga y b desaparece) si la barra unida se admite; si no, deja todo como estaba. Con distinta
        cantidad se alarga la de menos barras y a la otra se le quitan esas barras."""
        if a.cantidad != b.cantidad:
            menor, mayor = (a, b) if a.cantidad < b.cantidad else (b, a)
            n = menor.cantidad
            mayor.cantidad -= n
            nueva = BarraDetallada(**{**{k: getattr(mayor, k) for k in mayor.__dataclass_fields__}, "notas": list(mayor.notas),
                                      "cantidad": n, "id_barra": mayor.id_barra + "_U"})
            self.barras.append(nueva)
            if self._unir(menor, nueva):
                self._sincronizar_piezas()
                return True
            self.barras = [q for q in self.barras if q is not nueva]
            mayor.cantidad += n
            return False
        primera = a if a.x_inicio <= b.x_inicio else b
        ultima = a if a.x_fin >= b.x_fin else b
        tramos = [dt for dt in self.datos if dt.tramo.x_fin_global > min(a.x_inicio, b.x_inicio) and dt.tramo.x_inicio_global < max(a.x_fin, b.x_fin)]
        xs = [float(x) for dt in tramos for x in np.linspace(dt.tramo.x_inicio_global + 0.005, dt.tramo.x_fin_global - 0.005, 41)]

        def faltante() -> List[float]:
            salida = []
            for x in xs:
                dt = next(q for q in tramos if q.tramo.x_inicio_global <= x <= q.tramo.x_fin_global)
                c = dt.curvas
                Mu = float(np.interp(x - dt.tramo.x_inicio_global, c["x"], c["Mneg_dis"] if a.cara == "sup" else c["Mpos_dis"]))
                salida.append(max(0.0, Mu - self._phiMn_en(dt, x, a.cara)))
            return salida

        antes = faltante()
        guardado = {k: getattr(a, k) for k in ("x_inicio", "x_fin", "gancho_inicio", "gancho_fin", "anclaje_inicio", "anclaje_fin",
                                               "longitud_total", "capa", "escalon", "tipo", "apoyo_idx", "L_izq", "L_der",
                                               "apoyo_der_idx", "notas")}
        sup = a.cara == "sup"
        extremo = primera.anclaje_inicio == MODO_GANCHO_90 or ultima.anclaje_fin == MODO_GANCHO_90
        der = ultima.apoyo_der_idx if ultima.apoyo_der_idx is not None else ultima.apoyo_idx
        a.x_inicio, a.gancho_inicio, a.anclaje_inicio = primera.x_inicio, primera.gancho_inicio, primera.anclaje_inicio
        a.x_fin, a.gancho_fin, a.anclaje_fin = ultima.x_fin, ultima.gancho_fin, ultima.anclaje_fin
        a.longitud_total = redondear_arriba(a.x_fin - a.x_inicio + a.gancho_inicio + a.gancho_fin)
        a.tipo = (("BASTON_EXTREMO_SUPERIOR" if extremo else "BASTON_PASANTE_SUPERIOR") if sup
                  else ("BASTON_INFERIOR" if extremo else "BASTON_PASANTE_INFERIOR"))
        a.escalon = min(a.escalon, b.escalon)
        a.apoyo_idx, a.L_izq = primera.apoyo_idx, primera.L_izq
        a.L_der, a.apoyo_der_idx = ultima.L_der, (None if der == a.apoyo_idx else der)
        a.notas = list(dict.fromkeys(primera.notas + ultima.notas + [
            f"{a.cantidad}Ø{a.diametro} de corrido: las dos barras quedaban a menos de "
            f"{self.cfg.distancia_unir_barras:.2f} m (criterio del proyecto)."]))
        self.barras = [q for q in self.barras if q is not b]
        admitida = False
        for capa in dict.fromkeys((min(guardado["capa"], b.capa), max(guardado["capa"], b.capa))):
            a.capa = capa
            if self._admite(a) and all(d <= f + TOL_M for d, f in zip(faltante(), antes)):
                admitida = True
                break
        if not admitida:
            for k, v in guardado.items():
                setattr(a, k, v)
            self.barras.append(b)
            return False
        self._quitar_de_piezas(b.id_barra)
        return True

    def _quitar_de_piezas(self, id_barra: str) -> None:
        """Saca una barra (y su escalón) del paquete de su apoyo; un paquete sin barras desaparece."""
        for cara in ("sup", "inf"):
            for nudo in self.nudos[cara]:
                for pieza in list(nudo["piezas"]):
                    if id_barra not in pieza["barras"]:
                        continue
                    k = pieza["barras"].index(id_barra)
                    pieza["barras"].pop(k)
                    pieza["escalones"].pop(k)
                    if not pieza["barras"]:
                        nudo["piezas"].remove(pieza)
                        continue
                    pieza["n_escalones"] = len(pieza["escalones"])
                    pieza["seleccion"] = " + ".join(e["texto"] for e in pieza["escalones"])
                    pieza["As_adicional"] = round(sum(e["cantidad"] * TABLA_ACEROS[e["diametro"]]["area"] for e in pieza["escalones"]), 3)
                nudo["requiere"] = bool(nudo["piezas"])

    def _capacidades_caras(self) -> None:
        for dt in self.datos:
            t = dt.tramo
            info: Dict[str, Any] = {"tramo_idx": t.indice}
            for lado_tramo, apoyo, lado_nudo in (("izq", t.apoyo_izq, "der"), ("der", t.apoyo_der, "izq")):
                As_s, cap_s, db_s = self._as_instalado_cara(apoyo.indice, lado_nudo, "sup")
                As_i, cap_i, db_i = self._as_instalado_cara(apoyo.indice, lado_nudo, "inf")
                dl = self._dt_cara(dt, lado_tramo)          # la sección de la cara (en una cartela no es la del centro)
                h = dl.tramo.h
                d_s = self._peralte(dl, cap_s, db_s)
                d_i = self._peralte(dl, cap_i, db_i)
                info[lado_tramo] = {
                    "As_sup": As_s, "As_inf": As_i, "d_sup": d_s, "d_inf": d_i, "h": h,
                    "phiMn_sup": dl.flex.calcular_phiMn_exacto(As_s, d_s, As_i, h - d_i),
                    "phiMn_inf": dl.flex.calcular_phiMn_exacto(As_i, d_i, As_s, h - d_s),
                    "Mu_neg": dt.curvas["Mneg_" + lado_tramo], "Mu_pos": dt.curvas["Mpos_" + lado_tramo],
                    # Las mismas barras que suman el As, también las que vienen de corrido de otro apoyo
                    "bastones_sup": texto_bastones(self._barras_en_cara(apoyo.indice, lado_nudo, "sup")),
                    "bastones_inf": texto_bastones(self._barras_en_cara(apoyo.indice, lado_nudo, "inf")),
                }
            # Centro: todas las barras inferiores que cruzan el punto de Mu+ máximo (corrida, balancín y bastones que llegan)
            x_cen = t.x_inicio_global + float(dt.curvas["x_Mpos_cen"])
            bs_cen = [b for b in self.barras if b.cara == "inf" and b.x_inicio <= x_cen <= b.x_fin]
            As_cen = sum(b.area for b in bs_cen) if bs_cen else self.corridas["inf"]["area"]
            capas_cen = max([1] + [b.capa for b in bs_cen])
            db_cen = max([self.corridas["inf"]["db"]] + [TABLA_ACEROS[b.diametro]["diam"] for b in bs_cen])
            dc = self._dt_en(dt, float(dt.curvas["x_Mpos_cen"]))
            d_cen = self._peralte(dc, capas_cen, db_cen)
            # Arriba, al centro de la luz: lo que sobra ahí también cubre torsión
            x_med = 0.5 * (t.x_inicio_global + t.x_fin_global)
            sup_cen = [b for b in self.barras if b.cara == "sup" and b.x_inicio <= x_med <= b.x_fin]
            info["centro"] = {
                "As_sup": sum(b.area for b in sup_cen), "Mu_neg": dt.curvas["Mneg_cen"],
                "h": dc.tramo.h,
                "d_sup": self._peralte(self._dt_en(dt, 0.5 * t.L_n), max([1] + [b.capa for b in sup_cen]),
                                       max([self.corridas["sup"]["db"]] + [TABLA_ACEROS[b.diametro]["diam"] for b in sup_cen])),
                "As_inf": As_cen, "d_inf": d_cen, "Mu_pos": dt.curvas["Mpos_cen"],
                "bastones_inf": texto_bastones(bs_cen),
                "phiMn_inf": dc.flex.calcular_phiMn_exacto(As_cen, d_cen, self.corridas["sup"]["area"],
                                                           dc.tramo.h - self._d_corrida(dc, "sup")),
            }
            self.caras.append(info)

    def _requiere_compresion(self, dt: DatosTramo, caras: Dict[str, Any]) -> Tuple[bool, bool]:
        """(en alguna cara, al centro): el acero colocado en tracción, sin A', no resiste el Mu de diseño."""
        if not self.cfg.considerar_as_compresion:
            return False, False
        sin_comp = lambda As, d, h: dt.flex.calcular_phiMn_exacto(As, d, 0.0, h - d)  # noqa: E731
        en_cara = any(abs(caras[l]["Mu_neg"]) > sin_comp(caras[l]["As_sup"], caras[l]["d_sup"], caras[l]["h"]) + 1.0e-3 or
                      abs(caras[l]["Mu_pos"]) > sin_comp(caras[l]["As_inf"], caras[l]["d_inf"], caras[l]["h"]) + 1.0e-3 for l in ("izq", "der"))
        c = caras["centro"]
        return en_cara, abs(c["Mu_pos"]) > sin_comp(c["As_inf"], c["d_inf"], c["h"]) + 1.0e-3

    # 6. Estribos por capacidad
    def _disenar_estribos(self, dt: DatosTramo) -> Dict[str, Any]:
        cfg = self.cfg
        t = dt.tramo
        caras = self.caras[t.indice]
        sistema_v = self._sistema(t)
        # Cortante del análisis en la cara, como el diagrama que se dibuja (E.060 11.1.3 permitiría tomarlo a d de la
        # cara; aquí manda el diagrama, del lado de la seguridad); el de capacidad también se toma en la cara
        d_corte = min(t.seccion.d_sup, t.seccion.d_inf)
        Vu_izq = t.cortante_cara("izq", 0.0)
        Vu_der = t.cortante_cara("der", 0.0)
        lado_gob = "izq" if Vu_izq >= Vu_der else "der"
        Mu_crit = float(np.interp(d_corte / 100.0 if lado_gob == "izq" else t.L_n - d_corte / 100.0,
                                  dt.curvas["x"], dt.curvas["Mneg_dis"]))
        cortante = DisenoCortante(t.materiales, t.seccion, t.L_n, sistema_estructural=sistema_v,
                                  factor_servicio_vg=cfg.factor_servicio_vg, formula_vc=cfg.formula_vc,
                                  norma_e060=cfg.norma_e060, criterios_aci=cfg.criterios_aci,
                                  L_capacidad=self._luz_capacidad(t))
        res_v = cortante.calcular_cortante_capacidad(
            caras["izq"]["phiMn_sup"], caras["der"]["phiMn_inf"], caras["izq"]["phiMn_inf"], caras["der"]["phiMn_sup"],
            t.V_servicio_izq, t.V_servicio_der, Vu_izq, Vu_der,
            Mu_critico=Mu_crit if cfg.formula_vc == "detallada" else None,
            As_traccion=caras[lado_gob]["As_sup"] if cfg.formula_vc == "detallada" else None,
            # Mpr = 1.25·Mn (E.060 21.5.4.1); con la opción del proyecto, fs = 1.25·fy y ϕ = 1
            momentos_probables=tuple(cortante.momento_probable(caras[l][f"As_{q}"], caras[l][f"d_{q}"])  # type: ignore[arg-type]
                                     for l, q in (("izq", "sup"), ("der", "inf"), ("izq", "inf"), ("der", "sup"))) if cfg.mpr_por_fy else None,
            V25_izq=self._v_sismo_25(t, "izq", 0.0), V25_der=self._v_sismo_25(t, "der", 0.0))
        # El «resto» se separa con el cortante del centro; lo que pida más entre él y el confinamiento va en una transición
        Vu_centro = self._vu_diseno_en(t, res_v, 0.5 * t.L_n)

        db_long_min = min(TABLA_ACEROS[b.diametro]["diam"] for b in self.barras
                          if b.x_inicio < t.x_fin_global and b.x_fin > t.x_inicio_global)
        res: Dict[str, Any] = {
            "tramo_idx": t.indice, "nombre": t.nombre, "Vu_izq_analisis": Vu_izq, "Vu_der_analisis": Vu_der,
            "Ve_izq": res_v["Vei"], "Ve_der": res_v["Ved"], "Vu_diseno": res_v["Vu_max"], "Vc": res_v["Vc"],
            # Para dibujar Ve exacto: (Mi + Md)/Ln de cada sentido del sismo y la gravedad amplificada en cada cara
            "V1_cap": res_v["V1_cap"], "V2_cap": res_v["V2_cap"],
            "Vg_izq": self._v_gravedad(t, "izq", 0.0), "Vg_der": self._v_gravedad(t, "der", 0.0),
            "phi_Vc": res_v["phi_Vc"], "Vs_req": res_v["Vs_req"], "Vs_max": res_v["Vs_max"],
            "formula_vc": cfg.formula_vc, "d_corte": d_corte, "viga_chata": False, "L_cortante": self._luz_capacidad(t),
        }
        if sistema_v == "no_sismica":
            # Diseño por gravedad: sin cortante por capacidad ni sismo × 2.5; rige el Vu del análisis (no se reporta Ve)
            res.update({"Ve_izq": 0.0, "Ve_der": 0.0, "V1_cap": 0.0, "V2_cap": 0.0})

        chata = (cortante.verificar_viga_chata(res_v["Vu_max"], d_corte, cfg.s_estribo_montaje)
                 if cfg.viga_chata_sin_vc_estribos and DisenoCortante.es_viga_chata(t.h, cfg.h_max_viga_chata) else None)
        # Viga chata: estribos de montaje si basta el concreto; si no, se diseñan estribos como en cualquier viga
        if chata is not None and chata["cumple"]:
            nom_est = cfg.diametros_estribos[0]
            pos = DisenoCortante.posiciones_estribos(t.L_n, 0.05, 0.0, 0, cfg.s_estribo_montaje)
            res.update({"viga_chata": True, "cumple_cortante": chata["cumple"], "nom_est": nom_est,
                        "n_ramas": cfg.n_ramas_estribo, "Lo": 0.0, "So": 0.0, "Snc": cfg.s_estribo_montaje,
                        "n_conf": 0, "texto": chata["texto_distribucion"], "torsion": None})
        else:
            orden = sorted(cfg.diametros_estribos, key=lambda d: TABLA_ACEROS[d]["area"])
            db_long_max = max(TABLA_ACEROS[b.diametro]["diam"] for b in self.barras
                              if b.x_inicio < t.x_fin_global and b.x_fin > t.x_inicio_global)
            db_est_min = DisenoCortante.db_estribo_minimo(self._sistema(t), db_long_max)
            orden = [n for n in orden if TABLA_ACEROS[n]["diam"] >= db_est_min - 1.0e-6] or orden[-1:]
            nom_est = orden[-1]
            res_est: Dict[str, Any] = {}
            # E.060 7.11.1: si el acero colocado en tracción no basta sin A', las barras en compresión se arriostran con
            # s ≤ 16 db, 48 de, b (en la cara, el confinamiento; al centro, también el resto), como la verificación
            req_cara, req_centro = self._requiere_compresion(dt, caras)
            db_comp = min(self.corridas["sup"]["db"], self.corridas["inf"]["db"])
            # El cortante del sismo manda: si ni con el mayor diámetro la separación llega a 7.5 cm, se prueban 3 y 4 ramas
            # (un estribo y una grapa, o dos estribos) antes de dejar la viga sin cumplir
            # Pórticos y dual II (E.060 21.5.3): en el confinamiento las ramas verticales a no más de 30 cm (grapas)
            n0 = max(cfg.n_ramas_estribo, self._ramas_minimas(t, orden[0])) if sistema_v == "porticos" else cfg.n_ramas_estribo
            n_ramas = n0
            for nr in [n0] + [k for k in (3, 4) if k > n0]:
                for nom in orden:
                    lim711 = min(16.0 * db_comp, 48.0 * TABLA_ACEROS[nom]["diam"], t.b) if (req_cara or req_centro) else None
                    res_est = cortante.espaciamientos_normativos(nom, nr, res_v["Vs_req"],
                                                                 db_long_min, d_corte, res_v["Vu_max"], Vu_centro, res_v["Vc"],
                                                                 s_max_extra=lim711)
                    nom_est, n_ramas = nom, nr
                    if res_est["So_calc"] >= 7.5 - 1.0e-9:
                        break
                if res_est["So_calc"] >= 7.5 - 1.0e-9:
                    break
            Tu_izq, Tu_der = t.torsion_cara("izq"), t.torsion_cara("der")
            torsion = DisenoTorsion(t.materiales, t.seccion, reducir_compatibilidad=self._torsion_compatibilidad(t))
            res_t = torsion.evaluar_torsion(
                Tu_izq, Tu_der, t.x_local, t.Tmax, t.Tmin, t.L_n, res_v["Vu_max"], res_v["Vs_req"], res_v["Vc"],
                d_corte, nom_est, n_ramas, res_est["Lo_cm"], res_est["So_adop"], res_est["Snc_adop"],
                res_est["cant_conf"],
                [[(caras[s]["As_" + c], self._as_flexion(t, m, caras[s]["d_" + c])) for c, m in (("sup", neg), ("inf", pos))]
                 for s, neg, pos in (("izq", "Mneg_izq", "Mpos_izq"), ("centro", "Mneg_cen", "Mpos_cen"), ("der", "Mneg_der", "Mpos_der"))],
                Vu_no_conf=self._vu_diseno_en(t, res_v, min(res_est["Lo_cm"] / 100.0, 0.5 * t.L_n)))
            So, Snc, n_conf = res_t["So_t"], res_t["Snc_t"], int(res_t["n_est_conf_t"])
            Lo = res_est["Lo_cm"] / 100.0
            n_conf0 = n_conf
            n_conf, S_trans, n_trans, Vu_resto, phiVn_resto = self._zona_transicion(
                t, res_v, cortante, nom_est, db_long_min, d_corte, So, n_conf0, Snc, n_ramas)
            # Ningún punto fuera del confinamiento sin resistir su cortante: el resto se junta de 2.5 en 2.5 cm
            while phiVn_resto < Vu_resto - 1.0e-6 and Snc - 2.5 >= So - 1.0e-9:
                Snc -= 2.5
                n_conf, S_trans, n_trans, Vu_resto, phiVn_resto = self._zona_transicion(
                    t, res_v, cortante, nom_est, db_long_min, d_corte, So, n_conf0, Snc, n_ramas)
            pos = DisenoCortante.posiciones_estribos(t.L_n, 0.05, So / 100.0, n_conf, Snc / 100.0, S_trans / 100.0, n_trans)
            trans = f"{n_trans}@{S_trans / 100:.3f}, " if n_trans > 0 else ""
            rto = f"{Snc / 100:.3f}".rstrip("0")    # 0.175, no 0.17; 0.25, no 0.250
            texto = (f"□ Ø{nom_est}: 1@0.05, {n_conf}@{So / 100:.3f}, {trans}Rto@{rto} c/ext"
                     if n_conf > 0 else f"□ Ø{nom_est}: 1@0.05, {trans}Rto@{rto} c/ext")
            piel = self._refuerzo_piel(dt, res_t, nom_est, max(So, Snc), db_long_max)
            # So adoptado (con su piso de 5 cm) frente al Vu de la cara: 11.1.1 también dentro del confinamiento
            Av_conf = n_ramas * TABLA_ACEROS[nom_est]["area"]
            phiVn_conf = PHI_CORTE * (res_v["Vc"] + min(res_v["Vs_max"], Av_conf * t.materiales.fy * d_corte / So / 1000.0))
            res.update({
                "cumple_cortante": res_v["Vs_req"] <= res_v["Vs_max"] + 1.0e-9, "nom_est": nom_est,
                "n_ramas": n_ramas, "Lo": Lo, "So": So / 100.0, "Snc": Snc / 100.0, "n_conf": n_conf,
                "So_limite": res_est["So_limite"] / 100.0, "So_calc": res_est["So_calc"] / 100.0, "texto": texto,
                "torsion": {k: res_t[k] for k in ("requiere_diseno", "Tu_confinada", "Tu_no_conf", "phi_Tn_umbral",
                                                  "phi_Tcr", "dc_strut", "Al_dis", "Al_neto", "excedentes_flexion", "As_piel_cara_req",
                                                  "Tu_dis_confinada", "Tu_dis_no_conf", "modo_torsion")},
                "refuerzo_piel": piel, "Vu_resto": Vu_resto, "db_est_min": db_est_min, "phiVn_resto": phiVn_resto,
                "phiVn_conf": phiVn_conf, "Vu_conf": res_v["Vu_max"], "n_trans": n_trans, "S_trans": S_trans / 100.0,
            })
            # Donde el acero en compresión hace falta (el mismo criterio del diseño de arriba): s ≤ 16 db de esas barras,
            # 48 de y b (E.060 7.11.1 → 7.10.5.2), en el confinamiento y, si hace falta al centro, también en el resto
            if cfg.verificar_pandeo_estribos_16db and (req_cara or req_centro):
                lim = min(16.0 * db_comp, 48.0 * TABLA_ACEROS[nom_est]["diam"], t.b)
                s_chk = max(So if req_cara else 0.0, Snc if req_centro else 0.0)
                res["pandeo_16db"] = {"s": s_chk, "limite": lim, "cumple": s_chk <= lim + 1.0e-9}

        # Tramo chato por gravedad en un edificio sísmico: el estribaje del cap. 21 del sistema llevado a viga de
        # gravedad, cerrado donde el cortante lo pide. Si la torsión o el acero en compresión piden estribos, queda lo
        # ya diseñado. Las demás vigas (sísmicas, y las peraltadas por gravedad) no cambian
        if (sistema_v == "no_sismica" and self.sistema != "no_sismica" and "pandeo_16db" not in res
                and DisenoCortante.es_viga_chata(t.h, cfg.h_max_viga_chata)
                and not (res.get("torsion") or {}).get("requiere_diseno")):
            nom_est, n_ramas = res["nom_est"], res["n_ramas"]
            sismico = DisenoCortante(t.materiales, t.seccion, t.L_n, sistema_estructural=self.sistema, norma_e060=cfg.norma_e060)
            n_conf, So, Snc = sismico.estribos_gravedad(nom_est, n_ramas, db_long_min, d_corte, t.L_n, res_v["Vu_max"],
                                                        lambda x: self._vu_diseno_en(t, res_v, x))
            So = So or Snc
            pos = DisenoCortante.posiciones_estribos(t.L_n, 0.05, So / 100.0, n_conf, Snc / 100.0)
            rto = f"{Snc / 100:.3f}".rstrip("0")
            Av = n_ramas * TABLA_ACEROS[nom_est]["area"]
            x_e = 0.05 + n_conf * So / 100.0
            Vu_resto = self._vu_diseno_en(t, res_v, min(x_e, 0.5 * t.L_n)) if n_conf > 0 else res_v["Vu_max"]
            res.update({
                "So": So / 100.0 if n_conf > 0 else 0.0, "Snc": Snc / 100.0, "n_conf": n_conf, "Lo": 0.0, "n_trans": 0, "S_trans": 0.0,
                "texto": (f"□ Ø{nom_est}: 1@0.05, {n_conf}@{So / 100:.3f}, Rto@{rto} c/ext" if n_conf > 0
                          else f"□ Ø{nom_est}: 1@0.05, Rto@{rto} c/ext"),
                "Vu_resto": Vu_resto,
                "phiVn_resto": PHI_CORTE * (res_v["Vc"] + (0.0 if res["viga_chata"] else min(res_v["Vs_max"], Av * t.materiales.fy * d_corte / Snc / 1000.0))),
            })
        if t.variable:
            orden = [n for n in sorted(cfg.diametros_estribos, key=lambda d: TABLA_ACEROS[d]["area"])
                     if TABLA_ACEROS[n]["diam"] >= res.get("db_est_min", 0.0) - 1.0e-6] or [res["nom_est"]]
            cache: Dict[Tuple[float, str, int], float] = {}

            def s_torsion(x: float, nom: str, nr: int) -> float:
                if (x, nom, nr) not in cache:
                    q = self._torsion_cartela(dt, res, x, nom, nr)
                    cache[(x, nom, nr)] = q["Snc_t"] if q["requiere_diseno"] else math.inf
                return cache[(x, nom, nr)]
            pos = self._estribos_cartela(dt, res, res_v, db_long_min, orden, res["n_ramas"], s_torsion)
            # Al de la sección que más pide (E.060 11.6.3.7), sin descontar el excedente de flexión de otras secciones
            peores = [self._torsion_cartela(dt, res, float(x), res["nom_est"], res["n_ramas"]) for x in np.linspace(0.0, t.L_n, 13)]
            q = max(peores, key=lambda r: (r["requiere_diseno"], r["Al_neto"]))
            res["torsion"] = {k: q[k] for k in ("requiere_diseno", "Tu_confinada", "Tu_no_conf", "phi_Tn_umbral", "phi_Tcr", "dc_strut",
                                                "Al_dis", "Al_neto", "excedentes_flexion", "As_piel_cara_req", "Tu_dis_confinada",
                                                "Tu_dis_no_conf", "modo_torsion")}
            biela = max(peores, key=lambda r: r["dc_strut"])
            res["torsion"].update(dc_strut=biela["dc_strut"], h_biela=round(biela["Acp"] / t.b, 1))
            res["refuerzo_piel"] = self._refuerzo_piel(dt, q, res["nom_est"], 100.0 * max(res["So"], res["Snc"]),
                                                       max(TABLA_ACEROS[b.diametro]["diam"] for b in self.barras))
        res["x_estribos_local"] = pos
        res["x_estribos_global"] = [round(t.x_inicio_global + x, 4) for x in pos]
        res["n_estribos"] = len(pos)
        return res

    # Cartelas: cortante y estribos con la sección de cada punto
    def _phiVn_seccion(self, t: TramoContinuo, xl: float, Av: float, s_cm: float) -> Tuple[float, float, float]:
        """(ϕVn, Vc, d) en una abscisa local con la sección de ese punto (tonf, tonf, cm)."""
        sec = t.seccion_en(xl)
        d = min(sec.d_sup, sec.d_inf)
        raiz = math.sqrt(t.materiales.fc)
        Vc = 0.53 * raiz * sec.b * d / 1000.0
        Vs = min(2.1 * raiz * sec.b * d / 1000.0, Av * t.materiales.fy * d / s_cm / 1000.0) if s_cm > 0.0 else 0.0
        return PHI_CORTE * (Vc + Vs), Vc, d

    def _estribos_cartela(self, dt: DatosTramo, res: Dict[str, Any], res_v: Dict[str, Any], db_long: float, orden: List[str],
                          n_ramas: int, torsion: Callable[[float, str, int], float]) -> List[float]:
        """
        Estribos de un tramo de peralte variable: en cada punto, la separación que piden su cortante (con la componente
        inclinada si perjudica, 11.1.1.2) y su d (11.5), y la torsión en su sección. Se arma con la notación de siempre, un
        grupo desde cada cara y el resto: el grupo cubre los puntos que piden menos, normalmente la punta, donde d es menor.
        Nunca queda más abierto que lo que ya fijó el diseño de las caras. Actualiza ``res`` y devuelve las abscisas.
        """
        t = dt.tramo
        xs = [float(x) for x in np.linspace(0.0, t.L_n, 61)]
        est = {"V1_cap": res["V1_cap"], "V2_cap": res["V2_cap"]}
        vu, vs_falta = [], []
        for x in xs:
            _, Vc, d = self._phiVn_seccion(t, x, 0.0, 0.0)
            v = self._vu_en_local(t, est, x) + t.cortante_pendiente(x, d)
            vu.append(v)
            # Vs requerido frente a su máximo, 2.1√f'c·b·d (11.5.7.9)
            vs_falta.append((max(0.0, v / PHI_CORTE - Vc), 2.1 * math.sqrt(t.materiales.fc) * t.seccion_en(x).b * d / 1000.0))

        def admisible(nom: str, nr: int) -> List[float]:
            """Separación máxima (cm) en cada punto."""
            salida = []
            for x, v in zip(xs, vu):
                _, Vc, d = self._phiVn_seccion(t, x, 0.0, 0.0)
                cortante = DisenoCortante(t.materiales, t.seccion_en(x), t.L_n)
                # h ≤ 25 cm con Vu ≤ ϕVc no lleva estribos por cálculo (11.5.6.1 c): los de montaje
                s = 100.0 * self.cfg.s_estribo_montaje if t.h_en(x) <= 25.0 and v <= PHI_CORTE * Vc \
                    else cortante.separacion_por_corte(v, Vc, nom, nr, db_long, d)
                salida.append(min(s, torsion(x, nom, nr)))
            return salida

        baja = lambda s: max(5.0, math.floor(s / 2.5 + 1.0e-6) * 2.5)  # noqa: E731
        # El menor estribo (y las menos ramas) que llega a 7.5 cm o, si ninguno, a la mayor separación posible: en la punta
        # suele mandar d/2, que no mejora con más acero
        opciones = [(nom, nr, admisible(nom, nr)) for nr in [n_ramas] + [k for k in (3, 4) if k > n_ramas] for nom in orden]
        meta = min(7.5, max(baja(min(s)) for _, _, s in opciones))
        nom_est, n_ramas, s_adm = next(q for q in opciones if baja(min(q[2])) >= meta - 1.0e-9)
        So = baja(min(s_adm))
        if res["n_conf"] > 0:
            So = min(So, res["So"] * 100.0)
        mejor: Optional[Tuple[int, float, int, List[float]]] = None
        s_resto = baja(min(max(s_adm), res["Snc"] * 100.0))
        while s_resto >= So - 1.0e-9:
            # Alcance del grupo desde cada cara para cubrir todo punto que pide menos que el resto
            cubre = [min(x, t.L_n - x) for x, s in zip(xs, s_adm) if s < s_resto - 1.0e-6]
            alcance = max(cubre, default=0.0)
            if res["n_conf"] > 0:
                alcance = max(alcance, res["Lo"])
            n = int(math.ceil((alcance - 0.05) / (So / 100.0) - 1.0e-9)) if alcance > 0.0 else 0
            pos = DisenoCortante.posiciones_estribos(t.L_n, 0.05, So / 100.0, max(0, n), s_resto / 100.0)
            if mejor is None or len(pos) < len(mejor[3]):
                mejor = (max(0, n), s_resto, len(pos), pos)
            s_resto -= 2.5
        assert mejor is not None
        n, Snc, _, pos = mejor
        # El grupo de las dos caras se encuentra al centro (o el resto queda igual): una sola separación
        if n > 0 and (0.05 + n * So / 100.0 >= 0.5 * t.L_n - 1.0e-6 or Snc <= So + 1.0e-9):
            n, Snc = 0, So
            pos = DisenoCortante.posiciones_estribos(t.L_n, 0.05, 0.0, 0, Snc / 100.0)
        rto = f"{Snc / 100:.3f}".rstrip("0")
        Av = n_ramas * TABLA_ACEROS[nom_est]["area"]
        # Punto más exigido de todo el tramo, con la separación de su zona
        x_grupo = 0.05 + n * So / 100.0 if n else 0.0
        peor = max(zip(xs, vu), key=lambda q: q[1] / self._phiVn_seccion(t, q[0], Av, So if n and min(q[0], t.L_n - q[0]) <= x_grupo + 1.0e-6 else Snc)[0])
        s_peor = So if n and min(peor[0], t.L_n - peor[0]) <= x_grupo + 1.0e-6 else Snc
        falta = max(vs_falta, key=lambda q: q[0] - q[1])
        res.update({
            "nom_est": nom_est, "n_ramas": n_ramas, "n_conf": n, "So": So / 100.0 if n else 0.0, "Snc": Snc / 100.0,
            "n_trans": 0, "S_trans": 0.0, "So_calc": min(s_adm) / 100.0,
            "texto": f"□ Ø{nom_est}: 1@0.05, {n}@{So / 100:.3f}, Rto@{rto} c/ext" if n else f"□ Ø{nom_est}: 1@0.05, Rto@{rto} c/ext",
            "Vs_req": falta[0], "Vs_max": falta[1], "cumple_cortante": falta[0] <= falta[1] + 1.0e-9,
            "Vu_resto": peor[1], "phiVn_resto": self._phiVn_seccion(t, peor[0], Av, s_peor)[0], "x_critico": peor[0],
            "h_critico": t.h_en(peor[0]),
        })
        return pos

    def _verificar_cartela(self, dt: DatosTramo) -> None:
        """Flexión punto a punto de un tramo acartelado, con su sección y las barras que lo cruzan: se informa el más exigido."""
        t, c = dt.tramo, dt.curvas
        for cara, clave, signo in (("sup", "Mneg_dis", "-"), ("inf", "Mpos_dis", "+")):
            peor: Tuple[float, float, float] = (0.0, 0.0, 1.0)
            for x in np.linspace(0.0, t.L_n, 41)[1:-1]:
                Mu = float(np.interp(x, c["x"], c[clave]))
                cap = self._phiMn_en(dt, t.x_inicio_global + float(x), cara)
                if Mu / max(cap, 1.0e-6) > peor[0]:
                    peor = (Mu / max(cap, 1.0e-6), Mu, cap)
            self._verif(t.nombre, f"ϕMn{signo} ≥ Mu{signo} a lo largo de la cartela", peor[2], peor[1], peor[2] >= peor[1] - TOL_M, "E.060 9.3")

    def _excedente_en(self, dt: DatosTramo, x: float) -> List[Tuple[float, float]]:
        """[(As colocado, As requerido por flexión)] arriba y abajo en una abscisa local, con la sección de ese punto."""
        dx, c, salida = self._dt_en(dt, x), dt.curvas, []
        for cara, clave in (("sup", "Mneg_dis"), ("inf", "Mpos_dis")):
            bs = [b for b in self.barras if b.cara == cara and b.x_inicio <= dt.tramo.x_inicio_global + x <= b.x_fin]
            d = self._peralte(dx, max([1] + [b.capa for b in bs]), max([self.corridas[cara]["db"]] + [TABLA_ACEROS[b.diametro]["diam"] for b in bs]))
            As = dx.flex.disenar_seccion(float(np.interp(x, c["x"], c[clave])), d)["As_req"]
            salida.append((sum(b.area for b in bs), max(0.0, As)))
        return salida

    def _torsion_cartela(self, dt: DatosTramo, res_v: Dict[str, Any], x: float, nom: str, n_ramas: int) -> Dict[str, Any]:
        """Torsión de un punto de la cartela con su sección, su Tu y su Vu."""
        t = dt.tramo
        _, Vc, d = self._phiVn_seccion(t, x, 0.0, 0.0)
        Tu = max(abs(float(np.interp(x, t.x_local, t.Tmax))), abs(float(np.interp(x, t.x_local, t.Tmin))))
        Vu = self._vu_en_local(t, res_v, x) + t.cortante_pendiente(x, d)
        return DisenoTorsion(t.materiales, t.seccion_en(x), reducir_compatibilidad=self._torsion_compatibilidad(t)).evaluar_torsion(
            Tu, Tu, None, None, None, t.L_n, Vu, max(0.0, Vu / PHI_CORTE - Vc), Vc, d, nom, n_ramas, 0.0, 30.0, 60.0, 0,
            [self._excedente_en(dt, x)], None, Vu)

    def _luz_capacidad(self, t: TramoContinuo) -> float:
        """Luz de (Mn,i + Mn,d)/L: la del elemento en el modelo (criterio de Luis) o la libre ln (E.060 21.5.4.1)."""
        return t.L_n if self.cfg.luz_cortante == "libre" else t.L_modelo

    def _zona_transicion(self, t: TramoContinuo, res_v: Dict[str, Any], cortante: DisenoCortante, nom_est: str,
                         db_long: float, d: float, So: float, n_conf: int, Snc: float,
                         n_ramas: Optional[int] = None) -> Tuple[int, float, int, float, float]:
        """
        Estribos entre el confinamiento y el resto, si este no alcanza para el cortante de esa zona. La separación sale del
        cortante donde termina el confinamiento; si resulta igual a So, se alarga el confinamiento en vez de agregar un
        grupo. Retorna (n_conf, S_trans en cm, n_trans) y el punto más exigido fuera del confinamiento (Vu, ϕVn).
        """
        Vc, n_ramas = res_v["Vc"], n_ramas or self.cfg.n_ramas_estribo
        Av = n_ramas * TABLA_ACEROS[nom_est]["area"]
        phi_vn = lambda s: PHI_CORTE * (Vc + min(res_v["Vs_max"], Av * t.materiales.fy * d / s / 1000.0))  # noqa: E731
        vu_en = lru_cache(maxsize=None)(lambda x: self._vu_diseno_en(t, res_v, x))      # cada punto se consulta dos veces
        s_pide = lambda x: cortante.separacion_por_corte(vu_en(x), Vc, nom_est, n_ramas, db_long, d)  # noqa: E731

        x0 = 0.05 + n_conf * So / 100.0
        puntos = [float(x) for x in np.arange(x0, 0.5 * t.L_n + 1.0e-9, 0.05)]
        fuera = [x for x in puntos if s_pide(x) < Snc - 1.0e-6]
        S_trans, n_trans = 0.0, 0
        if fuera:
            S = math.floor(s_pide(x0) / 2.5 + 1.0e-9) * 2.5
            S = min(S, Snc - 2.5)
            if S <= So + 1.0e-9:
                n_conf += int(math.ceil((fuera[-1] - x0) / (So / 100.0) - 1.0e-9))
            else:
                S_trans, n_trans = S, int(math.ceil((fuera[-1] - x0) / (S / 100.0) - 1.0e-9))
        x_conf, x_trans = 0.05 + n_conf * So / 100.0, x0 + n_trans * S_trans / 100.0
        peor_vu, peor_phi = 0.0, math.inf
        for x in puntos or [x0]:
            if x < x_conf - 1.0e-9:
                continue
            phi = phi_vn(S_trans if x <= x_trans + 1.0e-9 and n_trans else Snc)
            vu = vu_en(x)
            if vu - phi > peor_vu - peor_phi:
                peor_vu, peor_phi = vu, phi
        return n_conf, S_trans, n_trans, peor_vu, (peor_phi if math.isfinite(peor_phi) else phi_vn(Snc))

    def _v_gravedad(self, t: TramoContinuo, lado: str, x: float) -> float:
        """Cortante isostático amplificado (tonf) a x (m) de la cara indicada, lineal hasta el centro de la luz."""
        Vs = t.V_servicio_izq if lado == "izq" else t.V_servicio_der
        return self.cfg.factor_servicio_vg * abs(Vs) * max(0.0, 1.0 - 2.0 * x / t.L_n)

    def _v_sismo_25(self, t: TramoContinuo, lado: str, x: float) -> float:
        """Cortante con el sismo × 2.5 (tonf) a x (m) de la cara; sin fuerzas por caso, gravedad + 2.5·(semiamplitud de la envolvente)."""
        por_casos = t.cortante_sismo_25(lado, x)
        if por_casos is not None:
            return por_casos
        xl = np.array([x if lado == "izq" else t.L_n - x])
        amp = abs(float(t.interpolar(xl, "Vmax")[0]) - float(t.interpolar(xl, "Vmin")[0])) / 2.0
        return self._v_gravedad(t, lado, x) + 2.5 * amp

    def _vu_diseno_en(self, t: TramoContinuo, res_v: Dict[str, Any], x: float) -> float:
        """Mayor cortante de diseño (tonf) a x (m) de las caras: el mismo criterio de la cara con Ve lineal."""
        v1, v2 = res_v["V1_cap"], res_v["V2_cap"]
        salida = 0.0
        for lado, signos in (("izq", (v1, -v2)), ("der", (-v1, v2))):
            vg = self._v_gravedad(t, lado, x)
            ve = max(abs(vg + c) for c in signos)
            analisis = t.cortante_cara(lado, x)
            if self._sistema(t) == "muros":
                v = max(analisis, min(ve, self._v_sismo_25(t, lado, x)))
            elif self._sistema(t) == "porticos":
                v = max(analisis, ve)
            else:
                v = analisis
            salida = max(salida, v)
        return salida

    def _refuerzo_piel(self, dt: DatosTramo, res_t: Dict[str, Any], nom_est: str, s_est_cm: float,
                       db_long: float) -> Dict[str, Any]:
        """
        Barras longitudinales en las caras laterales (por cara), la mayor de dos exigencias:
          - Torsión (E.060 11.6.6.2), en toda viga que la diseña: Al neto/2 por cara, repartido con s ≤ 30 cm entre
            las barras superior e inferior y db ≥ máx(3/8", 0.042·s del estribo).
          - Armadura superficial (9.9.6) si h > 90 cm: s ≤ mín(300; 380(250/fs) − 2.5·Cc; 300(250/fs)) mm, en toda la
            altura (en una viga continua la tracción cambia de cara), con fs de 9-19 y el Ms de servicio.
        """
        t = dt.tramo
        de = TABLA_ACEROS[nom_est]["diam"]
        h_libre = t.h - 2.0 * (t.seccion.rec_libre + de) - db_long    # entre ejes de las barras superior e inferior
        torsion = bool(res_t.get("requiere_diseno"))
        As_cara = res_t.get("Al_neto", 0.0) / 2.0 if torsion else 0.0
        s_max = 30.0 if torsion else math.inf
        s_sup, fs = math.inf, 0.0
        if t.h > 90.0:
            fs = self._fs_servicio(dt)
            Cc = 10.0 * (t.seccion.rec_libre + de)
            s_sup = min(300.0, 380.0 * 250.0 / fs - 2.5 * Cc, 300.0 * 250.0 / fs) / 10.0
            s_max = min(s_max, s_sup)
        if not math.isfinite(s_max):
            return {"requerido": False, "texto": "No requerido"}
        n_sep = max(0, int(math.ceil(h_libre / s_max - 1.0e-9)) - 1)
        db_min = max(0.95, 0.042 * s_est_cm) if torsion else 0.95
        opciones = []
        for diam in ('3/8"', '1/2"', '5/8"', '3/4"'):
            a, db = TABLA_ACEROS[diam]["area"], TABLA_ACEROS[diam]["diam"]
            n = max(n_sep, int(math.ceil(As_cara / a - 1.0e-9)) if As_cara > 1.0e-3 else 0)
            if db >= db_min - 1.0e-6 and n <= 6:
                opciones.append((n * a, n, diam))
        base = {"As_cara_req": As_cara, "s_max": s_max, "por_torsion": torsion, "superficial_996": t.h > 90.0,
                "fs_996": fs, "s_996": s_sup if math.isfinite(s_sup) else None}
        if not opciones:
            return {**base, "requerido": True, "texto": f"Requerido {As_cara:.2f} cm²/cara: revisar la sección"}
        _, n, diam = min(opciones)
        if n == 0:
            return {**base, "requerido": False, "texto": "No requerido"}
        return {**base, "requerido": True, "barras_por_cara": n, "diametro": diam, "texto": f"{n}Ø{diam} c/cara"}   # como el plano y la app (pielViga, secciones.ts)

    def _fs_servicio(self, dt: DatosTramo) -> float:
        """fs (MPa) de E.060 9-19, Ms/(0.9·d·As), el mayor entre las caras (negativo) y el centro (positivo). Ms de CM + CV
        del análisis; sin fuerzas por caso, Ms ≈ Mu/1.5 (como las deflexiones)."""
        t, caras = dt.tramo, self.caras[dt.tramo.indice]
        cm, cv = t.casos.get("CM"), t.casos.get("CV")
        if cm and cv:
            m = lambda serie, x: float(np.interp(x, t.x_local, serie))  # noqa: E731
            Ms = {"izq": max(0.0, -(m(cm["M_min"], 0.0) + m(cv["M_min"], 0.0))),
                  "der": max(0.0, -(m(cm["M_min"], t.L_n) + m(cv["M_min"], t.L_n))),
                  "centro": max(0.0, m(cm["M_max"], 0.5 * t.L_n) + m(cv["M_max"], 0.5 * t.L_n))}
        else:
            Ms = {"izq": caras["izq"]["Mu_neg"] / 1.5, "der": caras["der"]["Mu_neg"] / 1.5,
                  "centro": caras["centro"]["Mu_pos"] / 1.5}
        fs = 0.0
        for lugar, As, d in (("izq", caras["izq"]["As_sup"], caras["izq"]["d_sup"]),
                             ("der", caras["der"]["As_sup"], caras["der"]["d_sup"]),
                             ("centro", caras["centro"]["As_inf"], caras["centro"]["d_inf"])):
            if As > 0 and d > 0:
                fs = max(fs, abs(Ms[lugar]) * 1.0e5 / (0.9 * d * As) * 0.0980665)    # kgf/cm² → MPa
        return max(fs, 1.0)

    # 7. Verificaciones normativas
    def _verificar(self) -> None:
        cfg = self.cfg
        for dt in self.datos:
            t = dt.tramo
            amb = t.nombre
            caras = self.caras[t.indice]
            k1, k2 = dt.curvas["k1"], dt.curvas["k2"]
            art_k = "E.060 21.5.2.2" if self._sistema(t) == "porticos" else "E.060 21.4.4.3"
            for lado in ("izq", "der"):
                f = caras[lado]
                self._verif(amb, f"ϕMn- ≥ Mu- cara {lado}", f["phiMn_sup"], f["Mu_neg"],
                            f["phiMn_sup"] >= f["Mu_neg"] - TOL_M, "E.060 9.3 / 10.3")
                self._verif(amb, f"ϕMn+ ≥ Mu+ cara {lado}", f["phiMn_inf"], f["Mu_pos"],
                            f["phiMn_inf"] >= f["Mu_pos"] - TOL_M, "E.060 9.3")
                # Con los momentos de esa misma cara, como el diagrama amplificado (no con la resistencia negativa colocada)
                if k1 > 0 and not t.liberado[lado]:
                    self._verif(amb, f"ϕMn+ ≥ {k1:.2f}·Mu- cara {lado}", f["phiMn_inf"], k1 * f["Mu_neg"],
                                f["phiMn_inf"] >= k1 * f["Mu_neg"] - TOL_M, art_k)
                for c_t, c_c in (("sup", "inf"), ("inf", "sup")):
                    As_max = self._As_max(dt, f[f"d_{c_t}"], f[f"As_{c_c}"], f["h"] - f[f"d_{c_c}"])
                    self._verif(amb, f"ρ ≤ ρmax (As {c_t}) cara {lado}", f[f"As_{c_t}"], As_max,
                                f[f"As_{c_t}"] <= As_max + TOL_AS, "E.060 10.3.4 / 21.5.2.1")
            cen = caras["centro"]
            As_max = self._As_max(dt, cen["d_inf"], self.corridas["sup"]["area"], self.cfg.d_practico_1capa if t.variable
                                  else t.h - self._d_corrida(dt, "sup"))
            self._verif(amb, "ρ ≤ ρmax (As inf) centro de vano", cen["As_inf"], As_max, cen["As_inf"] <= As_max + TOL_AS,
                        "E.060 10.3.4 / 21.5.2.1")
            self._verif(amb, "ϕMn+ ≥ Mu+ centro de vano", cen["phiMn_inf"], cen["Mu_pos"],
                        cen["phiMn_inf"] >= cen["Mu_pos"] - TOL_M, "E.060 9.3")
            # Decisión del usuario: manda el diagrama (como k1). La corrida ≥ k2 del mayor Mu de diseño en las caras, no de
            # la resistencia colocada (que sube al redondear las barras y pediría más acero que el diagrama)
            Mu_max_caras = max(abs(caras[l][k]) for l in ("izq", "der") for k in ("Mu_neg", "Mu_pos"))
            for cara in ("sup", "inf"):
                phi_c = self.corridas[cara]["phiMn_por_tramo"][t.indice]
                if k2 > 0:      # requisito sísmico (cap. 21): no aplica a vigas solo por gravedad
                    self._verif(amb, f"ϕMn corrida {cara} ≥ {k2:.2f}·Mu máx caras", phi_c, k2 * Mu_max_caras,
                                phi_c >= k2 * Mu_max_caras - TOL_M, art_k)
                # Sin la regla 4/3 (todo sistema sísmico: 21.4.4.1 y 21.5.2.1) la corrida lleva el mínimo.
                # Sin responsabilidad sísmica rige el mínimo por sección del cap. 10 (con 4/3), no el de la corrida
                if not self._permite_4_3(t):
                    As_min = dt.flex.As_min(self._d_corrida(dt, cara))
                    self._verif(amb, f"As corrida {cara} ≥ As mín", self.corridas[cara]["area"], As_min,
                                self.corridas[cara]["area"] >= As_min - TOL_AS, "E.060 10.5")
            if t.variable:
                self._verificar_cartela(dt)
            est = self.estribos[t.indice]
            # Viga chata: sin estribos de diseño si basta el concreto, la excepción de 11.5.6.1 c (h ≤ 250 mm); los mismos
            # nombres y numerales que la app (engine/bloquesTramo.tsx)
            self._verif(amb, "Vs requerido ≤ Vs máx (sección suficiente)" if not est["viga_chata"]
                        else "Viga chata: ϕVc ≥ Vu diseño", est["Vs_req"] if not est["viga_chata"] else est["phi_Vc"],
                        est["Vs_max"] if not est["viga_chata"] else est["Vu_diseno"], est["cumple_cortante"],
                        "E.060 11.5.7.9" if not est["viga_chata"] else "E.060 11.5.6.1 c")
            if not est["viga_chata"]:
                sis = self._sistema(t)
                art_de = "7.10.5.1" if sis == "no_sismica" else "21.5.3.2" if sis == "porticos" else "21.4.4.4"
                self._verif(amb, "Diámetro del estribo ≥ mínimo según la barra", TABLA_ACEROS[est["nom_est"]]["diam"], est["db_est_min"],
                            TABLA_ACEROS[est["nom_est"]]["diam"] >= est["db_est_min"] - 1.0e-6, f"E.060 {art_de}")
                if "phiVn_conf" in est and sis != "no_sismica" and est["n_conf"] > 0:
                    self._verif(amb, "ϕVn ≥ Vu en el confinamiento", est["phiVn_conf"], est["Vu_conf"],
                                est["phiVn_conf"] >= est["Vu_conf"] - 1.0e-3, "E.060 11.5")
                self._verif(amb, "ϕVn ≥ Vu fuera del confinamiento", est["phiVn_resto"], est["Vu_resto"],
                            est["phiVn_resto"] >= est["Vu_resto"] - 1.0e-3, "E.060 11.5")
            tor = est.get("torsion")
            if tor and tor["requiere_diseno"]:
                donde = f" · h = {tor['h_biela']:g} cm" if "h_biela" in tor else ""     # cartela: la sección que manda
                self._verif(amb, f"Torsión: resistencia máxima de la sección (D/C ≤ 1){donde}", tor["dc_strut"], 1.0,
                            tor["dc_strut"] <= 1.0, "E.060 11.6.3.1")
            if "pandeo_16db" in est:
                p = est["pandeo_16db"]
                self._verif(amb, "Estribos s ≤ 16·db (barras en compresión)", p["s"], p["limite"], p["cumple"],
                            "E.060 7.10.5.2")

        for cara in ("sup", "inf"):
            for nudo in self.nudos[cara]:
                amb = f"Apoyo {nudo['apoyo_idx']} ({nudo['label']})"
                for ln, lado in nudo["lados"].items():
                    self._verif(amb, f"Sección suficiente {cara} lado {ln} (ρ ≤ ρmax)", lado["As_req"],
                                lado["As_req"], lado["suficiente"], "E.060 10.3.4")
                for pieza in nudo["piezas"]:
                    # Tercera capa: aviso (no recomendable), como en la app; más de tres, falla
                    self._verif(amb, f"Bastones {cara} caben en ≤ 2 capas", pieza["capas"], 2, pieza["capas"] <= 2,
                                "E.060 7.6", aviso=pieza["capas"] == 3)

        # Las barras presentes en las caras y al centro de cada tramo deben caber en su capa
        for dt in self.datos:
            t = dt.tramo
            for cara in ("sup", "inf"):
                for capa in (1, 2, 3):
                    peor, limite, donde = 0, 0, ""
                    for x, lugar in ((t.x_inicio_global + 0.005, "cara izq"), (0.5 * (t.x_inicio_global + t.x_fin_global), "centro"),
                                     (t.x_fin_global - 0.005, "cara der")):
                        bs = [b for b in self.barras if b.cara == cara and b.capa == capa and b.x_inicio <= x <= b.x_fin]
                        if bs:
                            cant = sum(b.cantidad for b in bs)
                            lim = dt.selector.max_barras_capa(max((b.diametro for b in bs), key=lambda d: TABLA_ACEROS[d]["diam"]))
                            if not peor or cant - lim > peor - limite:
                                peor, limite, donde = cant, lim, lugar
                    if peor > limite:
                        # Con la sección donde no caben: el aviso se marca allí (cara de un apoyo o centro del tramo)
                        self._verif(t.nombre, f"Barras {cara}. caben en la capa {capa} ({donde})", peor, limite, False, "E.060 7.6")

        for apoyo, clave in ((self.viga.apoyos[0], "gancho_inicio"), (self.viga.apoyos[-1], "gancho_fin")):
            if apoyo.es_libre:
                continue   # punta de un voladizo: momento nulo, el gancho es constructivo (no ancla nada)
            # Ganchos concéntricos: cada barra hacia el interior dispone de dx_gancho menos que la exterior
            ldh, disponible = 0.0, apoyo.longitud_anclaje_disponible
            dt = self._dt_cara(self.datos[0 if clave == "gancho_inicio" else -1], "izq" if clave == "gancho_inicio" else "der")
            # 12.5.3(a): recubrimiento lateral de la barra de esquina = (ancho de columna − bw)/2 + rec + estribo
            rec_lat = (apoyo.ancho_b - dt.tramo.b) / 2.0 + dt.tramo.seccion.rec_libre + dt.db_estribo
            f07 = 0.7 if self.cfg.factor_07_gancho and rec_lat >= 6.5 - 1e-9 else 1.0
            anc = "anclaje_inicio" if clave == "gancho_inicio" else "anclaje_fin"
            del_extremo = [b for b in self.barras if getattr(b, clave) > 0.0 and getattr(b, anc) == MODO_GANCHO_90]
            pata = {c: max((getattr(b, clave) for b in del_extremo if b.cara == c), default=0.0) for c in ("sup", "inf")}
            # Igual que json_exporter._anidar_ganchos: de eje a eje de las corridas, menos la holgura entre puntas
            libre = (dt.tramo.h - 2.0 * (dt.tramo.seccion.rec_libre + dt.db_estribo)
                     - 0.5 * (self.corridas["sup"]["db"] + self.corridas["inf"]["db"])) / 100.0 - HOLGURA_PATAS
            # Si las patas superior e inferior se alcanzan, las inferiores van hacia el interior de las superiores
            desfase = sum(1 for b in del_extremo if b.cara == "sup") if pata["sup"] + pata["inf"] >= libre else 0
            # (k, ldh) de cada gancho, de la cara exterior al interior; en una viga de apoyo el tramo es de gravedad: ldh
            # sin el requisito sísmico
            ganchos = [(k, self.datos[0].calc.calcular_ldh_e060(TABLA_ACEROS[b.diametro]["diam"], sismico=apoyo.tipo != "viga", factor=f07) / 100.0)
                       for cara in ("sup", "inf")
                       for k, b in enumerate(sorted((b for b in del_extremo if b.cara == cara), key=lambda q: orden_gancho(q.tipo, q.x_inicio, q.x_fin)),
                                             start=desfase if cara == "inf" else 0)]
            # Separación visible entre ganchos si ninguno pierde su ldh; si no, la mínima
            paso = PASO_GANCHOS if all(l <= disponible - k * PASO_GANCHOS + 1.0e-9 for k, l in ganchos) else DX_GANCHO_CONCENTRICO
            self.paso_ganchos["inicio" if clave == "gancho_inicio" else "fin"] = paso
            for k, ldh_b in ganchos:
                disp_b = apoyo.longitud_anclaje_disponible - k * paso
                if ldh_b - disp_b > ldh - disponible:
                    ldh, disponible = ldh_b, disp_b
            self._verif(f"Apoyo {apoyo.indice} ({apoyo.label})", "Gancho 90°: ldh ≤ ancho de apoyo − rec",
                        ldh, disponible, ldh <= disponible + 1.0e-9, "E.060 21.7.5.1 / 12.5" + (" (×0.7, 12.5.3)" if f07 < 1 else ""), aviso=True)

        if self.sistema == "porticos":
            self._verificar_geometria_porticos()

        # Bastones superiores de los dos apoyos que se cruzan dentro del tramo y no se pudieron unir (distinto diámetro o
        # cantidad): se informa para evaluar otra solución
        for t in self.viga.tramos:
            x0, x1 = t.x_inicio_global, t.x_fin_global
            sup = [b for b in self.barras if b.cara == "sup" and b.tipo.startswith("BASTON")]
            desde_izq = [b for b in sup if b.x_inicio < x0 + 1.0e-6 and x0 < b.x_fin < x1 - 1.0e-6]
            desde_der = [b for b in sup if b.x_fin > x1 - 1.0e-6 and x0 + 1.0e-6 < b.x_inicio < x1]
            if desde_izq and desde_der and max(b.x_fin for b in desde_izq) >= min(b.x_inicio for b in desde_der):
                L_izq = max(b.x_fin for b in desde_izq) - x0
                L_der = x1 - min(b.x_inicio for b in desde_der)
                self.advertencias.append(f"{t.nombre}: los bastones superiores de ambos apoyos se traslapan "
                                         f"({L_izq:.2f} + {L_der:.2f} m ≥ Ln={t.L_n:.2f} m); evaluar corrida adicional.")

    def _balancin_maximo(self, dt: DatosTramo, corr: Dict[str, Any], As_fijas: float) -> Optional[Dict[str, Any]]:
        """Balancín de mayor área (un diámetro, en la capa de la corrida) que no pasa ρmáx·b·d: la sección no alcanza
        y se coloca lo que admite; None si no cabe ninguno."""
        mejor: Optional[Dict[str, Any]] = None
        for diam in self.cfg.diametros_bastones:
            db = TABLA_ACEROS[diam]["diam"]
            libre = dt.selector.max_barras_capa(max(diam, corr["diametro"], key=lambda q: TABLA_ACEROS[q]["diam"])) - corr["cantidad"]
            As_lim = dt.flex.As_max(self._peralte(dt, 1, max(db, corr["db"]))) - corr["area"] - As_fijas
            for n in range(1, max(0, libre) + 1):
                area = n * TABLA_ACEROS[diam]["area"]
                if area <= As_lim + 1.0e-6 and (mejor is None or area > mejor["area"]):
                    mejor = {"barras": [(n, diam)], "area": round(area, 3), "capas": 1, "cubre_requerido": False,
                             "texto": ArmaduraRefuerzo.formatear_texto([(n, diam)]), "n_barras": n}
        return mejor

    def _As_max(self, dt: DatosTramo, d: float, As_c: float, d_c: float) -> float:
        """As máx en tracción de una sección: ρmáx·b·d o, si se considera A', con su aporte (E.060 10.3.4)."""
        return dt.flex.As_max_doble(d, As_c, d_c) if self.cfg.considerar_as_compresion else dt.flex.As_max(d)

    def _ramas_minimas(self, t: TramoContinuo, nom_est: str) -> int:
        """Ramas para que entre ellas no haya más de 30 cm (E.060 21.5.3)."""
        libre = t.b - 2.0 * (t.seccion.rec_libre + TABLA_ACEROS[nom_est]["diam"] / 2.0)
        return 1 + max(1, int(math.ceil(libre / 30.0 - 1.0e-9)))

    def _verificar_geometria_porticos(self) -> None:
        """Avisos de geometría de pórticos y dual II: E.060 21.5.1.2 a 21.5.1.4 (tramos) y 21.7.2.4 (nudos)."""
        for t in (t for t in self.viga.tramos if not t.gravedad):
            amb = t.nombre
            self._verif(amb, "Luz libre ln ≥ 4h", t.L_n, 4.0 * t.h / 100.0, t.L_n >= 4.0 * t.h / 100.0 - 1.0e-9,
                        "E.060 21.5.1.2", aviso=True)
            bmin = max(0.25 * t.h, 25.0)
            self._verif(amb, "Ancho bw ≥ 0.25h y 25 cm", t.b, bmin, t.b >= bmin - 1.0e-9, "E.060 21.5.1.3", aviso=True)
            bmax = min(t.apoyo_izq.ancho_b, t.apoyo_der.ancho_b) + 1.5 * t.h
            self._verif(amb, "Ancho bw ≤ ancho del apoyo + 3/4·h a cada lado", t.b, bmax, t.b <= bmax + 1.0e-9,
                        "E.060 21.5.1.4", aviso=True)
        for apoyo in self.viga.apoyos[1:-1]:
            pasan = [b for b in self.barras if b.x_inicio < apoyo.x_inicio - 1.0e-6 and b.x_fin > apoyo.x_fin + 1.0e-6]
            if not pasan:
                continue
            db = max(TABLA_ACEROS[b.diametro]["diam"] for b in pasan)
            dim = apoyo.dimension_paralela * 100.0
            self._verif(f"Apoyo {apoyo.indice} ({apoyo.label})", "Dimensión del apoyo ≥ 20 db de la barra que lo atraviesa",
                        dim, 20.0 * db, dim >= 20.0 * db - 1.0e-9, "E.060 21.7.2.4", aviso=True)

    # E.060 12.10.5: barras que terminan en zona de tracción
    def _vu_en_local(self, t: TramoContinuo, est: Dict[str, Any], xl: float) -> float:
        """Cortante de diseño (tonf) en la abscisa local xl (m desde la cara izquierda), con el criterio de cada cara."""
        v1, v2 = est.get("V1_cap", 0.0), est.get("V2_cap", 0.0)
        salida = 0.0
        for lado, dist, signos in (("izq", xl, (v1, -v2)), ("der", t.L_n - xl, (-v1, v2))):
            vg = self._v_gravedad(t, lado, dist)
            ve = max(abs(vg + c) for c in signos)
            analisis = t.cortante_cara(lado, dist)
            sis = self._sistema(t)
            v = (max(analisis, min(ve, self._v_sismo_25(t, lado, dist))) if sis == "muros"
                 else max(analisis, ve) if sis == "porticos" else analisis)
            salida = max(salida, v)
        return salida

    def _phiVn_en_local(self, t: TramoContinuo, est: Dict[str, Any], xl: float) -> float:
        """ϕVn (tonf) en xl con la separación de los estribos colocados alrededor de ese punto."""
        xs = sorted(est.get("x_estribos_local") or [])
        if len(xs) < 2:
            return PHI_CORTE * est.get("Vc", 0.0)
        k = max(1, min(len(xs) - 1, int(np.searchsorted(xs, xl))))
        s_cm = max(1.0, (xs[k] - xs[k - 1]) * 100.0)
        Av = int(est.get("n_ramas", self.cfg.n_ramas_estribo)) * TABLA_ACEROS[est["nom_est"]]["area"]
        if t.variable:
            return self._phiVn_seccion(t, xl, Av, s_cm)[0]
        Vs = min(est.get("Vs_max", math.inf), Av * t.materiales.fy * est.get("d_corte", t.seccion.d_sup) / s_cm / 1000.0)
        return PHI_CORTE * (est["Vc"] + Vs)

    def _corte_admisible(self, b: BarraDetallada, x: float) -> bool:
        """El extremo de la barra en x (global) cumple E.060 12.10.5: fuera de la zona de tracción de su cara, o
        (a) Vu ≤ (2/3)·ϕVn, o (b) el acero que continúa ≥ 2·As requerido y Vu ≤ (3/4)·ϕVn."""
        t = next((q for q in self.viga.tramos if q.x_inicio_global - 1.0e-6 <= x <= q.x_fin_global + 1.0e-6), None)
        if t is None:
            return True
        dt, est = self.datos[t.indice], self.estribos[t.indice]
        xl = min(max(x - t.x_inicio_global, 0.0), t.L_n)
        M = float(t.interpolar(np.array([xl]), "Mmin" if b.cara == "sup" else "Mmax")[0])
        if (b.cara == "sup" and M > -0.05) or (b.cara == "inf" and M < 0.05):
            return True                                         # no está en tracción
        Vu, phiVn = self._vu_en_local(t, est, xl), self._phiVn_en_local(t, est, xl)
        if Vu <= 2.0 / 3.0 * phiVn + 1.0e-6:
            return True
        sigue = [q for q in self.barras if q is not b and q.cara == b.cara and q.x_inicio < x - 1.0e-6 < x + 1.0e-6 < q.x_fin]
        As_sigue = sum(q.area for q in sigue)
        dt = self._dt_en(dt, xl)
        d = self._peralte(dt, max([1] + [q.capa for q in sigue]),
                          max([TABLA_ACEROS[b.diametro]["diam"]] + [TABLA_ACEROS[q.diametro]["diam"] for q in sigue]))
        Mu = float(np.interp(xl, dt.curvas["x"], dt.curvas["Mneg_dis" if b.cara == "sup" else "Mpos_dis"]))
        As_req = max(0.0, dt.flex._as_para_momento(abs(Mu), d))
        return (TABLA_ACEROS[b.diametro]["diam"] <= 3.6 and As_sigue >= 2.0 * As_req - 1.0e-6
                and Vu <= 0.75 * phiVn + 1.0e-6)

    def _cortes_en_traccion(self) -> bool:
        """
        E.060 12.10.5: el refuerzo por flexión no termina en zona de tracción salvo que cumpla (a) o (b). Un bastón o
        balancín que termina recto dentro de un tramo y no cumple se alarga de 5 en 5 cm hasta que cumpla o salga de la
        zona de tracción, sin llegar a la cara opuesta (allí rige la regla «Anclar»). True si alargó alguna.
        """
        alargo = False
        for b in self.barras:
            if b.fija or b.tipo.startswith("CORRIDA"):
                continue
            for fin in (True, False):
                if (b.anclaje_fin if fin else b.anclaje_inicio) != "recto":
                    continue
                x = b.x_fin if fin else b.x_inicio
                t = next((q for q in self.viga.tramos if q.x_inicio_global + 1.0e-6 < x < q.x_fin_global - 1.0e-6), None)
                if t is None:
                    continue
                tope = (t.x_fin_global - REC_ANCLAJE_APOYO) if fin else (t.x_inicio_global + REC_ANCLAJE_APOYO)
                nuevo = x
                while not self._corte_admisible(b, nuevo) and ((nuevo + 0.05 <= tope + 1.0e-9) if fin else (nuevo - 0.05 >= tope - 1.0e-9)):
                    nuevo = round(nuevo + (0.05 if fin else -0.05), 4)
                delta = abs(nuevo - x)
                if delta < 1.0e-6:
                    continue
                if fin:
                    b.x_fin = nuevo
                    if b.L_der is not None:
                        b.L_der = round(b.L_der + delta, 4)
                else:
                    b.x_inicio = nuevo
                    if b.L_izq is not None:
                        b.L_izq = round(b.L_izq + delta, 4)
                b.longitud_total = round(b.longitud_total + delta, 4)
                alargo = True
        return alargo

    def _as_flexion(self, t: TramoContinuo, clave: str, d: float) -> float:
        """As (cm²) requerido por flexión, con su mínimo, para el momento `clave` de las curvas de diseño del tramo."""
        dt = self.datos[t.indice]
        return max(0.0, dt.flex.disenar_seccion(dt.curvas[clave], d)["As_req"])

    def _largos_inclinados(self) -> None:
        """Las barras inferiores de una cartela siguen su fondo: su largo de corte es el inclinado."""
        for b in self.barras:
            extra = self.viga.largo_inclinado(b.x_inicio, b.x_fin) if b.cara == "inf" else 0.0
            if extra > 1.0e-4:
                b.longitud_total = redondear_arriba(b.x_fin - b.x_inicio + b.gancho_inicio + b.gancho_fin + extra)
        for r in self.corridas["inf"]["barras_fisicas"]:
            r["longitud_total"] = next(b.longitud_total for b in self.barras if b.id_barra == r["id_barra"])

    # Orquestación
    def ejecutar(self) -> Dict[str, Any]:
        """Ejecuta el detallado continuo completo y retorna el resultado serializable a JSON."""
        self._preparar()
        self._seleccionar_corridas()
        for cara in ("sup", "inf"):
            self.nudos[cara] = [self._disenar_nudo(a, cara) for a in self.viga.apoyos]
        self.balancines = [self._disenar_balancin(dt) for dt in self.datos]
        self._ganchos_cortos_al_fondo()
        self._igualar_patas()
        self.barras.extend(self.fijas)     # las del usuario, tal cual (sus ganchos no se igualan)
        self._reacomodar_capas()
        self._completar_balancines()
        for _ in range(3):       # sumar barras puede llenar otra capa: se reacomoda y se vuelve a revisar
            if not self._completar_bastones():
                break
            self._reacomodar_capas()
            self._completar_balancines()
        n_barras = len(self.barras)
        self._quitar_bastones_cubiertos()
        if len(self.barras) < n_barras:     # lo que se quitó deja sitio: lo que quedó en la capa 2 puede subir
            self._reacomodar_capas()
        if self._unir_barras_cercanas():    # dos barras iguales que casi se tocan van de corrido
            self._reacomodar_capas()
        if self._asegurar_ld_en_caras():    # una barra alargada puede cruzarse o llenar la capa de otras
            self._unir_barras_cercanas()
            self._reacomodar_capas()
        self._minimos_ganchos()
        self._capacidades_caras()
        self.estribos = [self._disenar_estribos(dt) for dt in self.datos]
        if self._cortes_en_traccion():    # una barra alargada puede llenar la capa 1 donde se suma a otras
            # Dos bastones iguales que el alargamiento cruzó o acercó (tramos cortos en tracción) se unen: una sola barra
            # de corrido entre sus apoyos, como manda «Unir»
            self._unir_barras_cercanas()
            self._reacomodar_capas()
            self._capacidades_caras()
        self._verificar()
        self._largos_inclinados()

        tramos_res: List[Dict[str, Any]] = []
        for dt in self.datos:
            t = dt.tramo
            bal = self.balancines[t.indice]
            inf_izq = self.nudos["inf"][t.apoyo_izq.indice]
            inf_der = self.nudos["inf"][t.apoyo_der.indice]
            con_bastones = any("der" in p["lados"] for p in inf_izq["piezas"]) or \
                any("izq" in p["lados"] for p in inf_der["piezas"])
            if bal["requiere"] and con_bastones:
                tipo_inf = "BALANCIN_Y_BASTONES_APOYO"
            elif bal["requiere"]:
                tipo_inf = "BALANCIN_CENTRAL"
            elif con_bastones:
                tipo_inf = "BASTONES_INFERIORES_APOYO"
            else:
                tipo_inf = "SOLO_CORRIDA"
            tramos_res.append({
                **t.to_dict(), "curvas": {k: v for k, v in dt.curvas.items() if not isinstance(v, np.ndarray)},
                "capacidades": self.caras[t.indice], "balancin": bal, "estribos": self.estribos[t.indice],
                "refuerzo_inferior": tipo_inf,
            })

        aprobado = all(v["cumple"] or v["aviso"] for v in self.verificaciones)
        resultado = {
            "viga": self.viga.to_dict(),
            "config": self.cfg.to_dict(),
            "corridas": {cara: {k: v for k, v in self.corridas[cara].items()} for cara in ("sup", "inf")},
            "nudos": {"superior": self.nudos["sup"], "inferior": self.nudos["inf"]},
            "tramos": tramos_res,
            "barras": [b.to_dict() for b in self.barras],
            "verificaciones": self.verificaciones,
            "resumen_verificaciones": {
                "total": len(self.verificaciones),
                "cumplen": sum(1 for v in self.verificaciones if v["cumple"]),
                "fallan": sum(1 for v in self.verificaciones if not v["cumple"] and not v["aviso"]),
                "avisos": sum(1 for v in self.verificaciones if not v["cumple"] and v["aviso"]),
            },
            "advertencias": self.advertencias,
            "aprobado": aprobado,
            "paso_ganchos": self.paso_ganchos,
        }
        return _limpiar(resultado)
