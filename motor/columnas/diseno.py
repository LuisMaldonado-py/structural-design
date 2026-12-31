"""Diseño completo de una columna.

1. Propiedades de sección, combinaciones y pandeo.
2. Flexocompresión uniaxial (P-Mx, P-My) y biaxial.
3. Cortante por capacidad, espaciamiento de estribos, detallado y verificación por cortante.
"""
from __future__ import annotations

import copy
import math
from collections import OrderedDict
from dataclasses import astuple, dataclass, field, replace as dc_replace

import numpy as np

from . import confinamiento as conf
from .cargas import CargasServicio, Combinacion, combinaciones
from .config import COMBINACIONES_E060, DiagramaPM, OpcionesDiseno, ParametrosMotor, Transversal, acero  # noqa: F401
from .cortante import FilaCapacidad, ResultadoCorte, cortante_diseno, gobernante, resistencia
from .empalmes import Empalme, empalme
from .esbeltez import ResultadoPandeo, magnificar, pandeo
from .verificaciones import HX_MAX, VerificacionSeparacion, VerificacionSoporte, hx_maximo, separacion, soporte_lateral
from .estribos import ElementoTransversal, ash_total, elementos_principales
from .flexocompresion import (Demanda, ResultadoBiaxial, ResultadoUniaxial, biaxial, biaxial_2d,
                              momento_a_P, uniaxial)
from .interaccion import MotorInteraccion
from .materiales import Materiales
from .secciones import Seccion


@dataclass
class Columna:
    seccion: Seccion
    materiales: Materiales
    hn: float                                    # luz libre (m)
    cargas: CargasServicio
    opciones: OpcionesDiseno = field(default_factory=OpcionesDiseno)
    params: ParametrosMotor = field(default_factory=ParametrosMotor)
    adicionales: list[ElementoTransversal] = field(default_factory=list)   # grapas, estribos, rombos
    principales: list[ElementoTransversal] | None = None                  # None: automáticos
    nombre: str = "C-1"
    descripcion: str = ""
    nivel: str = ""
    k_pandeo: float = 1.0
    beta_d: float = 1.0
    m1_m2: float = 1.0                           # +1 curvatura simple (conservador)
    h_viga: float = 0.60                         # peralte de la viga que llega al nudo (m)
    tabla_combinaciones: list = field(default_factory=lambda: list(COMBINACIONES_E060))
    estribos: dict | None = None                 # distribución elegida por el usuario (confinamiento.aplicar_edicion)
    nudo_confinado: bool = False                 # vigas en las cuatro caras del nudo superior, ancho ≥ ¾ del de la columna (21.7.3.2)

    @property
    def elementos(self) -> list[ElementoTransversal]:
        base = self.principales if self.principales is not None else elementos_principales(self.seccion)
        return base + self.adicionales

    @property
    def designacion(self) -> str:
        return f"{self.seccion.designacion}   {self.seccion.texto_acero}"


@dataclass
class ResultadoDiseno:
    columna: Columna
    motor: MotorInteraccion
    combos: list[Combinacion]
    pandeo: dict[str, ResultadoPandeo]
    magnificado: Demanda
    flexo_x: ResultadoUniaxial
    flexo_y: ResultadoUniaxial
    biaxial: ResultadoBiaxial
    espaciamiento: conf.Espaciamiento
    ash: tuple[float, float]
    nudo: list[conf.VerificacionNudo]
    ash_min: list[conf.VerificacionAsh] | None
    zuncho: conf.DisenoZuncho | None
    rho_estribo_circular: tuple[float, float] | None    # (ρs colocado, ρs requerido)
    corte: dict[str, ResultadoCorte]
    separacion: VerificacionSeparacion
    soporte: VerificacionSoporte
    empalme: Empalme | None
    rapido: bool = False                                # sin superficie: biaxial estimado con los diagramas 2D
    hx: float = 0.0                                     # cm, mayor distancia entre ramas de una cara (21.6.4.3)

    @property
    def dc_flexion(self) -> float:
        return max(self.flexo_x.dc_max, self.flexo_y.dc_max, self.biaxial.dc_max)

    @property
    def dc_corte(self) -> float:
        return max(r.dc for r in self.corte.values())

    @property
    def verificaciones(self) -> list[tuple[str, float | None, bool]]:
        """(nombre, ratio, cumple) de cada control implementado."""
        out = [
            ("Pandeo X", self.pandeo["X"].Pu / self.pandeo["X"].phiPcr, self.pandeo["X"].cumple),
            ("Pandeo Y", self.pandeo["Y"].Pu / self.pandeo["Y"].phiPcr, self.pandeo["Y"].cumple),
            ("Esbeltez k·lu/r ≤ 100", max(p.klu_r for p in self.pandeo.values()) / 100,       # 10.11.5
             max(p.klu_r for p in self.pandeo.values()) <= 100 + 1e-9),
            ("Flexocompresión P-Mx", self.flexo_x.dc_max, self.flexo_x.dc_max <= 1),
            ("Flexocompresión P-My", self.flexo_y.dc_max, self.flexo_y.dc_max <= 1),
            ("Flexocompresión biaxial (estimada en 2D)" if self.rapido else "Flexocompresión biaxial", self.biaxial.dc_max, self.biaxial.dc_max <= 1),
            ("Cortante X", self.corte["X"].dc, self.corte["X"].dc <= 1),
            ("Cortante Y", self.corte["Y"].dc, self.corte["Y"].dc <= 1),
        ]
        for n in self.nudo:
            out.append((f"Nudo {n.direccion}", n.Av_min / n.Av if n.Av else math.inf, n.estado == "Cumple"))
        for a in self.ash_min or []:
            out.append((f"Ash mín {a.direccion}", a.requerido / a.Ash if a.Ash else math.inf,
                        a.estado != "No cumple"))
        if self.zuncho:
            out.append(("Zuncho ρs", self.zuncho.rho_req / self.zuncho.rho_col, self.zuncho.estado == "Cumple"))
        if self.rho_estribo_circular:
            col, req = self.rho_estribo_circular
            exig = self.columna.opciones.sistema_rige.es_porticos
            out.append(("Estribo circular ρs", req / col, col >= req or not exig))
        c = self.columna                                        # Arts. 7.10.5.1 y 21.4.5.3
        # 8 mm para barras hasta 5/8" (se admite también en pórticos, aunque lo usual del proyecto es 3/8"); 3/8" hasta
        # 1"; 1/2" para barras mayores
        db_long = max(b.db for b in c.seccion.barras)
        db_min = 1.27 if db_long > 2.54 + 1e-6 else (0.95 if db_long > 1.6 else 0.8)
        de = acero(c.seccion.estribo).db
        out.append(("Estribo mínimo según la barra", db_min / de, de >= db_min - 1e-3))
        rho = self.columna.seccion.cuantia                      # Art. 10.9.1
        out.append(("Cuantía 1% - 6%", max(0.01 / rho, rho / 0.06), 0.01 <= rho <= 0.06))
        s = self.separacion
        out.append(("Separación libre barras", s.requerido / s.s_libre_min if s.s_libre_min > 0 else math.inf,
                    s.cumple))
        sp = self.soporte
        out.append(("Soporte lateral barras", sp.ratio, sp.cumple))
        if self.columna.opciones.sistema_rige.es_porticos and not self.columna.seccion.es_circular:   # 21.6.4.3
            out.append(("hx ≤ 35 cm entre ramas", self.hx / HX_MAX, self.hx <= HX_MAX + 1e-6))
        e = self.empalme
        if e is not None:
            out.append(("Empalme en mitad central", e.Ls / (e.zona[1] - e.zona[0]), e.cabe))
        q = self.espaciamiento
        if q.So_max is not None:
            largo = sum(n * s for n, s in q.tramos)
            out.append(("So colocado ≤ So máx", q.So / q.So_max, q.So <= q.So_max + 1e-6))
            out.append(("S colocado ≤ S máx", q.S / q.S_max, q.S <= q.S_max + 1e-6))
            out.append(("Longitud confinada ≥ Lo", q.Lo / largo if largo else math.inf, largo >= q.Lo - 1e-6))
        return out

    def piezas(self, op_det=None):
        """Piezas dobladas del refuerzo transversal (detallado constructivo)."""
        from .detallado import piezas
        c = self.columna
        return piezas(c.seccion, c.elementos, op_det, c.opciones.transversal == Transversal.ESPIRAL)

    def despiece(self, op_det=None):
        """Despiece: luz libre + nudo superior (pórticos: todo el juego; muros: solo los perimetrales); zuncho por vueltas."""
        from .detallado import despiece
        c, e = self.columna, self.espaciamiento
        vueltas = (c.hn + c.h_viga) * 100 / e.So + 3 if e.zuncho else None
        return despiece(self.piezas(op_det), e.cantidad(c.hn), vueltas, e.cantidad_nudo(c.h_viga), e.nudo_completo)

    @property
    def cumple(self) -> bool:
        return all(ok for _, _, ok in self.verificaciones)

    def resumen(self) -> dict:
        c = self.columna
        return {
            "columna": c.nombre, "seccion": c.designacion, "sistema": c.opciones.texto_sistema,
            "D/C P-Mx": self.flexo_x.dc_max, "D/C P-My": self.flexo_y.dc_max,
            "D/C biaxial": self.biaxial.dc_max,
            "Vud X": self.corte["X"].Vud, "ØVn X": self.corte["X"].phiVn, "D/C V X": self.corte["X"].dc,
            "Vud Y": self.corte["Y"].Vud, "ØVn Y": self.corte["Y"].phiVn, "D/C V Y": self.corte["Y"].dc,
            "Ash x": self.ash[0], "Ash y": self.ash[1], "estribos": self.espaciamiento.texto,
            "estado": "Cumple" if self.cumple else "No cumple",
        }


_MOTORES: "OrderedDict[tuple, MotorInteraccion]" = OrderedDict()
# Memoria: cada motor ocupa ~0.7 MB en lo caro de calcular (curvas y diagramas) y ~3.6 MB más en tablas derivadas que
# se rehacen en milisegundos. Se guardan hasta _MAX_MOTORES, y solo los _MOTORES_CON_TABLAS más recientes conservan
# sus tablas (peor caso ~125 MB en vez de ~410 MB). Los procesos de trabajo usan límites menores (configurar_cache).
_MAX_MOTORES = 96
_MOTORES_CON_TABLAS = 16


def _clave_motor(sec: Seccion, mat: Materiales, op: OpcionesDiseno, params: ParametrosMotor) -> tuple:
    """La superficie de interacción depende solo de la forma, las barras, los materiales y los parámetros."""
    forma = (round(sec.D, 4),) if sec.es_circular else tuple(np.round(np.asarray(sec.contorno, float), 4).ravel())
    barras = tuple((round(b.x, 4), round(b.y, 4), round(b.area, 4)) for b in sec.barras)
    return (type(sec).__name__, forma, barras, sec.__dict__.get("_centroide_ref"), astuple(mat), op.norma_diagrama, op.transversal, astuple(params))


# Tablas que el motor rehace al pedirlas (rápido): no viajan entre procesos (~4 MB por motor con ellas, ~1 MB sin)
_CACHES_DERIVADAS = ("_cache_mat", "_cache_seg", "_cache_tramos")


def motor_ligero(motor: MotorInteraccion) -> MotorInteraccion:
    """Copia del motor con las curvas y los diagramas ya calculados, sin las tablas derivadas."""
    m = copy.copy(motor)
    m.__dict__ = {k: v for k, v in motor.__dict__.items() if k not in _CACHES_DERIVADAS}
    return m


def configurar_cache(max_motores: int, con_tablas: int) -> None:
    """Límites de la caché de este proceso (los procesos de trabajo usan menos: devuelven sus motores al principal)."""
    global _MAX_MOTORES, _MOTORES_CON_TABLAS
    _MAX_MOTORES, _MOTORES_CON_TABLAS = max(1, max_motores), max(1, con_tablas)
    _limitar_cache()


def _aligerar(motor: MotorInteraccion) -> None:
    """Suelta las tablas derivadas: el motor las rehace al volver a pedirlas, con el mismo resultado."""
    for k in _CACHES_DERIVADAS:
        motor.__dict__.pop(k, None)


def _limitar_cache() -> None:
    """Respeta el máximo de motores (se va el menos usado) y aligera los que no están entre los más recientes."""
    while len(_MOTORES) > _MAX_MOTORES:
        _MOTORES.popitem(last=False)
    viejos = len(_MOTORES) - _MOTORES_CON_TABLAS
    for i, motor in enumerate(_MOTORES.values()):
        if i >= viejos:
            break
        _aligerar(motor)


def guardar_motor(clave: tuple, motor: MotorInteraccion) -> None:
    """Agrega a la caché un motor calculado en otro proceso (si ya hay uno con esa clave, se conserva el propio)."""
    if clave in _MOTORES:
        return
    _MOTORES[clave] = motor
    _limitar_cache()


def motor_de(sec: Seccion, mat: Materiales, op: OpcionesDiseno, params: ParametrosMotor) -> MotorInteraccion:
    """Motor de interacción reutilizado entre columnas iguales (en un edificio se repiten las secciones)."""
    clave = _clave_motor(sec, mat, op, params)
    motor = _MOTORES.get(clave)
    if motor is None:
        motor = MotorInteraccion(sec, mat, op.norma_diagrama, op.transversal, params)
        _MOTORES[clave] = motor
    else:
        _MOTORES.move_to_end(clave)
    _limitar_cache()
    return motor


def seccion_nucleo(sec: Seccion) -> Seccion:
    """Núcleo confinado como sección (21.6.4.1 d): contorno por el exterior de los estribos, las mismas barras y el mismo
    centro de referencia que la sección completa, para que los momentos de las combinaciones se lean igual."""
    n = copy.deepcopy(sec)
    n.__dict__.pop("_cache_geo", None)
    n.contorno = np.array(sec.nucleo, dtype=float)
    n._centroide_ref = tuple(map(float, sec.centroide))   # type: ignore[attr-defined]
    return n


_DC_NUCLEO: "OrderedDict[tuple, float]" = OrderedDict()


def dc_nucleo(col: Columna) -> float:
    """D/C a flexocompresión del núcleo confinado con todas las combinaciones (las mismas δ de la sección completa),
    con los diagramas por eje neutro y el biaxial estimado (rápido). Se memoriza: no depende de estribos ni grapas."""
    sec, mat, op = col.seccion, col.materiales, col.opciones
    if sec.es_circular:
        return math.inf
    nuc = seccion_nucleo(sec)
    combos = combinaciones(col.cargas, col.tabla_combinaciones)
    clave = (_clave_motor(nuc, mat, op, col.params), tuple(astuple(c) for c in combos), col.hn, col.k_pandeo, col.beta_d,
             col.m1_m2, op.despreciar_esbeltez, op.magnificar_todas, op.magnificar_momentos)
    if clave in _DC_NUCLEO:
        _DC_NUCLEO.move_to_end(clave)
        return _DC_NUCLEO[clave]
    motor = motor_de(nuc, mat, op, copy.copy(col.params))
    desp = op.despreciar_esbeltez
    pd = pandeo(sec, mat, combos, col.hn, col.k_pandeo, col.beta_d, op.pandeo_por_direccion, col.m1_m2, desp)
    mag = Demanda("Magnificado (δ)", max(pd["X"].Pu, pd["Y"].Pu), pd["X"].Mc, pd["Y"].Mc, magnificado=True)
    momentos = None
    if not op.magnificar_momentos:
        mag = None
    elif op.magnificar_todas:
        momentos = {c.etiqueta: magnificar(c, sec, mat, col.hn, col.k_pandeo, col.beta_d, col.m1_m2, desp) for c in combos}
        mag = None
    elif pd["X"].despreciable and pd["Y"].despreciable:
        mag = None
    op_pm = dc_replace(op, diagrama_pm=DiagramaPM.EJE_NEUTRO)
    fx = uniaxial(motor, "x", combos, mag, op_pm, momentos)
    fy = uniaxial(motor, "y", combos, mag, op_pm, momentos)
    bi = biaxial_2d(motor, combos, mag, op, fx.diagramas["reducido"], fy.diagramas["reducido"], momentos)
    dc = max(fx.dc_max, fy.dc_max, bi.dc_max)
    _DC_NUCLEO[clave] = dc
    while len(_DC_NUCLEO) > 256:
        _DC_NUCLEO.popitem(last=False)
    return dc


def nucleo_resiste(col: Columna, ash: tuple[float, float], s: float | None = None) -> bool:
    """21.6.4.1(d): solo se calcula el núcleo cuando la ecuación (21-3) es la que decide en alguna dirección exigida."""
    sec, op = col.seccion, col.opciones
    if sec.es_circular or not op.exencion_nucleo:
        return False
    s = s if s is not None else conf.espaciamiento(sec, col.hn, op, col.nudo_confinado).So
    ver = conf.ash_minimo(sec, col.materiales, s, ash, op, col.elementos)
    if not any(a.exigido and a.Ash1 > a.Ash2 and a.Ash < a.Ash1 - 1e-9 for a in ver):
        return False
    return dc_nucleo(col) <= 1.0 + 1e-9


def disenar(col: Columna, motor=None, rapido: bool = False) -> ResultadoDiseno:
    """``motor``: superficie de interacción ya calculada, para columnas de igual sección armada, materiales y opciones.

    ``rapido``: solo con los diagramas P-M de cada eje, sin generar la superficie; el D/C biaxial queda estimado.
    """
    sec, mat, op = col.seccion, col.materiales, col.opciones
    params = copy.copy(col.params)
    if op.transversal == Transversal.ESPIRAL and not sec.es_circular:
        raise ValueError("El zuncho (espiral) solo aplica a secciones circulares")
    motor = motor if motor is not None else motor_de(sec, mat, op, params)
    combos = combinaciones(col.cargas, col.tabla_combinaciones)

    # pandeo y punto magnificado (si la esbeltez es despreciable, δ = 1)
    desp = op.despreciar_esbeltez
    pd = pandeo(sec, mat, combos, col.hn, col.k_pandeo, col.beta_d, op.pandeo_por_direccion, col.m1_m2, desp)
    mag = Demanda("Magnificado (δ)", max(pd["X"].Pu, pd["Y"].Pu), pd["X"].Mc, pd["Y"].Mc, magnificado=True)
    momentos = None
    if not op.magnificar_momentos:
        mag = None
    elif op.magnificar_todas:
        momentos = {c.etiqueta: magnificar(c, sec, mat, col.hn, col.k_pandeo, col.beta_d, col.m1_m2, desp)
                    for c in combos}
        mag = None
    elif pd["X"].despreciable and pd["Y"].despreciable:
        mag = None

    if not op.magnificar_momentos:      # se informa lo que se usó: δ = 1 y Mc = Mu
        pd = {k: dc_replace(q, delta=1.0, Mc=abs(q.Mu)) for k, q in pd.items()}

    op_pm = dc_replace(op, diagrama_pm=DiagramaPM.EJE_NEUTRO) if rapido else op
    fx = uniaxial(motor, "x", combos, mag, op_pm, momentos)
    fy = uniaxial(motor, "y", combos, mag, op_pm, momentos)
    verificar = biaxial_2d if rapido else biaxial
    bi = verificar(motor, combos, mag, op, fx.diagramas["reducido"], fy.diagramas["reducido"], momentos)

    # empalme, espaciamiento y refuerzo transversal
    emp = (empalme(sec, mat, col.hn, op.empalme_clase, op.confinar_empalme and op.sistema_rige.es_porticos)
           if op.empalme else None)
    esp = conf.espaciamiento(sec, col.hn, op, col.nudo_confinado)
    if emp is not None and emp.confinado and not esp.zuncho:
        esp.empalme = emp.tramo
    if col.estribos and not esp.zuncho:
        conf.aplicar_edicion(esp, col.estribos)
    elementos = col.elementos
    zun = None
    if op.transversal == Transversal.ESPIRAL:
        zun = conf.zuncho(sec, mat, op)
        esp.So = esp.S = esp.resto = zun.S
    s_corte = esp.S if not op.confinar_toda else esp.So
    ash = ash_total(sec, elementos)
    principales = [e for e in elementos if e.nombre.startswith("Estribo principal")]
    nucleo = nucleo_resiste(col, ash, esp.So)    # 21.6.4.1(d): el núcleo solo resiste, la (21-3) no rige
    nudo = conf.nudo(sec, mat, esp.s_nudo, op, elementos, principales, col.nudo_confinado, nucleo)
    ash_min, rho_circ = None, None
    if not sec.es_circular:
        ash_min = conf.ash_minimo(sec, mat, esp.So, ash, op, elementos, nucleo)
    elif op.transversal == Transversal.ESTRIBOS:
        req = max(0.45 * (sec.ag / sec.ach - 1), 0.12) * mat.fc / mat.fyh
        rho_circ = (conf.rho_s(sec, esp.So), req)

    # cortante: X usa el diagrama P-My, Y el diagrama P-Mx
    # pórticos (21.6.5.1): Mpr = 1.25·Mn (criterio ACI: 1.25 fy); muros y dual I (21.4): Mn nominal — según el sistema de cada dirección
    corte = {}
    tipo = {d: "probable" if op.sistema_en(d).es_porticos else "nominal" for d in ("X", "Y")}
    filas_d = {}
    for d, dg in (("X", fy.diagramas[tipo["X"]]), ("Y", fx.diagramas[tipo["Y"]])):
        def m_cap(P, dg=dg):
            return max(momento_a_P(dg, P, 1.0), momento_a_P(dg, P, -1.0))
        filas_d[d], _, _ = cortante_diseno(combos, d, col.hn, op, m_cap)
    # Separación por cortante: si con la de la norma (21.4.5 / 21.6.4) ØVn < Vud, los estribos se juntan cada 2.5 cm
    # hasta que alcance (sin bajar de S_MINIMO_CONSTRUIBLE); no se toca la distribución que eligió el usuario
    if op.separar_por_corte and not col.estribos and not esp.zuncho:
        s_v = _s_por_corte(filas_d, sec, mat, elementos, s_corte, op)
        if s_v < s_corte - 1e-6:
            _juntar_estribos(esp, s_v, op)
            s_corte = esp.S if not op.confinar_toda else esp.So
    if not col.estribos and not esp.zuncho and not op.confinar_toda:
        s_a, motivo = _s_por_vs_alto(filas_d, sec, mat, elementos, esp.S, op)
        if s_a < esp.S - 1e-6:
            _juntar_estribos(esp, s_a, op)
            for terminos in (esp.terminos_S, esp.terminos_So):
                if terminos.get("Vud (cortante)") == s_a:
                    terminos[motivo] = terminos.pop("Vud (cortante)")
            s_corte = esp.S
    if not col.estribos and not esp.zuncho and not op.confinar_toda:
        _separar_por_direccion(esp, filas_d, sec, mat, elementos, op)
    for d in ("X", "Y"):
        gob, aportes = gobernante(filas_d[d], sec, mat, elementos, d, s_corte, op)   # mayor D/C, cada una con su Pu
        rige = gob
        if op.corte_por_dc:     # se informa el Vud máximo (a igual Vud, el de mayor D/C); el D/C, el mayor de todas
            gob = max(filas_d[d], key=lambda f: (round(f.Vud, 6), f.dc))
            aportes = resistencia(sec, mat, elementos, d, gob.Pu, s_corte, op)
        corte[d] = ResultadoCorte(d, filas_d[d], gob.Vud, gob.Pu, s_corte, aportes, op.aporte_secundario, rige)

    return ResultadoDiseno(col, motor, combos, pd, mag, fx, fy, bi, esp, ash, nudo,
                           ash_min, zun, rho_circ, corte, separacion(sec), soporte_lateral(sec, elementos),
                           emp, rapido, hx_maximo(sec, elementos))


def _separar_por_direccion(esp: conf.Espaciamiento, filas_d: dict, sec: Seccion, mat: Materiales, elementos: list, op: OpcionesDiseno) -> None:
    """Dos sistemas: la separación de cada dirección con su cortante, para mostrarla junto a la final (la menor)."""
    for d, q in esp.por_direccion.items():
        s_d = q["S"]
        if op.separar_por_corte:
            s_d = min(s_d, _s_por_corte({d: filas_d[d]}, sec, mat, elementos, s_d, op))
        s_d = min(s_d, _s_por_vs_alto({d: filas_d[d]}, sec, mat, elementos, s_d, op)[0])
        q["So"], q["S"] = min(q["So"], s_d), max(s_d, min(q["So"], s_d))


def _s_por_corte(filas: dict, sec: Seccion, mat: Materiales, elementos: list, s0: float, op: OpcionesDiseno) -> float:
    """Mayor separación (múltiplo de 2.5 cm, ≤ s0) con ØVn ≥ Vud en las dos direcciones; S_MINIMO_CONSTRUIBLE si ni así."""
    from .config import S_MINIMO_CONSTRUIBLE
    s = s0
    while s > S_MINIMO_CONSTRUIBLE + 1e-6:
        if all(gobernante(filas[d], sec, mat, elementos, d, s, op)[0].dc <= 1.0 + 1e-9 for d in filas):
            return s
        s = max(S_MINIMO_CONSTRUIBLE, math.floor((s - 1e-6) / 2.5) * 2.5)
    return S_MINIMO_CONSTRUIBLE


def _s_por_vs_alto(filas: dict, sec: Seccion, mat: Materiales, elementos: list, s0: float, op: OpcionesDiseno) -> tuple[float, str]:
    """Fuera de Lo, el refuerzo que toma cortante cumple 11.5.5 (7.10.1 → cap. 11): si el cortante que debe tomar el
    acero, Vud/Ø − Vc, supera 1.1·√f'c·bw·d, s ≤ d/4 (11.5.5.3). En pórticos y dual II, además, s ≤ d/2 (11.5.5.1)
    cuando hay Vs > 0 (en muros y dual I el d/2 ya está en los límites de 21.4.5.4). Criterio C-05 reemplazado.
    Devuelve la separación y el término que la fija."""
    from .config import S_MINIMO_CONSTRUIBLE
    s, motivo = s0, ""
    for d, fs in filas.items():
        porticos = op.sistema_en(d).es_porticos
        for f in fs:
            us = resistencia(sec, mat, elementos, d, f.Pu, s0, op)
            us = us if op.aporte_secundario else us[:1]
            if not us:
                continue
            vs_req = f.Vud / us[0].phi - sum(a.Vc for a in us)
            if porticos and vs_req > 1e-9:      # d del alma que resiste el corte en esa dirección
                s2 = max(S_MINIMO_CONSTRUIBLE, math.floor(us[0].d / 2 / 2.5 + 1e-9) * 2.5)
                if s2 < s - 1e-9:
                    s, motivo = s2, "d / 2 (Vs > 0)"
            if vs_req > sum(1.1 * math.sqrt(mat.fc) * a.bw * a.d / 1000 for a in us) + 1e-9:
                s4 = max(S_MINIMO_CONSTRUIBLE, math.floor(us[0].d / 4 / 2.5 + 1e-9) * 2.5)
                if s4 < s - 1e-9:
                    s, motivo = s4, "d / 4 (Vs > 1.1√f'c·bw·d)"
    return s, motivo


def _primer_estribo(op: OpcionesDiseno, So: float) -> float:
    """E.060 7.10.5.4: el primer estribo a no más de la mitad del espaciamiento (So) desde la cara."""
    return min(op.primer_estribo, math.floor(So / 2 * 2 + 1e-9) / 2)


def _juntar_estribos(esp: conf.Espaciamiento, s: float, op: OpcionesDiseno) -> None:
    """La separación que pide el cortante: S (y So si es mayor), con sus términos y la cantidad confinada rehecha."""
    esp.terminos_S["Vud (cortante)"] = s
    esp.S = s
    if s < esp.So - 1e-6 or op.confinar_toda:
        esp.terminos_So["Vud (cortante)"] = s
        esp.So = min(esp.So, s)
    p1 = _primer_estribo(op, esp.So)
    if op.confinar_toda:
        esp.tramos, esp.resto = [(1, p1)], esp.So
        return
    n_o = max(int(math.ceil((esp.Lo - p1) / esp.So - 1e-9)), 0)
    esp.tramos = [(1, p1), (n_o, esp.So)]
    esp.resto = esp.S
