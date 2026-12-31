# -*- coding: utf-8 -*-
"""Módulo de Tramo Continuo: un vano perteneciente a un eje de viga continua."""

from __future__ import annotations

from typing import Any, Dict, Optional

import numpy as np
import numpy.typing as npt

from .materiales import Materiales
from .nudo_apoyo import NudoApoyo
from .seccion import GeometriaSeccion
from ..etabs.schemas import TramoContinuoDTO

ArrayF = npt.NDArray[np.float64]


def factores_capacidad_sismica(sistema: str) -> tuple[float, float]:
    """
    Factores (k1, k2) de E.060 Cap. 21 para la resistencia mínima a flexión:
      - k1: M+ en la cara del nudo >= k1 * M- en esa cara (1/2 pórticos, 1/3 muros/dual I).
      - k2: M+ y M- en cualquier sección >= k2 * máximo momento en las caras (1/4).
    """
    if sistema == "porticos":
        return 0.50, 0.25
    if sistema in ("muros", "albanileria"):
        return 1.0 / 3.0, 0.25
    return 0.0, 0.0


def curvas_tramo(cfg: Any, t: "TramoContinuo") -> tuple[str, float]:
    """(sistema, factor de momentos) con que se arman las curvas de diseño del tramo: por gravedad, sin cap. 21 ni 1.25."""
    return ("no_sismica", 1.0) if t.gravedad else (cfg.sistema_estructural, cfg.factor_sismo)


class TramoContinuo:
    """
    Tramo de viga continua: geometría, sección, materiales, referencias a sus apoyos
    y envolventes discretas (x local desde la cara izquierda, en m).
    """

    def __init__(self, dto: TramoContinuoDTO, indice: int,
                 apoyo_izq: NudoApoyo, apoyo_der: NudoApoyo,
                 rec_cg_sup: float = 6.0, rec_cg_inf: float = 6.0) -> None:
        self.indice: int = int(indice)
        self.id_tramo: int = int(dto.id_tramo)
        self.nombre: str = dto.nombre
        self.L_n: float = float(dto.L_n)
        self.apoyo_izq: NudoApoyo = apoyo_izq
        self.apoyo_der: NudoApoyo = apoyo_der
        # Luz del elemento en el modelo (de nudo a nudo); sin dato, de eje a eje de los apoyos
        self.L_modelo: float = float(dto.L_modelo) if dto.L_modelo > 0.0 else \
            self.L_n + 0.5 * (apoyo_izq.dimension_paralela + apoyo_der.dimension_paralela)

        self.materiales: Materiales = Materiales(fc=dto.fc, fy=dto.fy, Es=dto.Es, Ec=dto.Ec)
        self.seccion: GeometriaSeccion = GeometriaSeccion(b=dto.b, h=dto.h, rec_sup=rec_cg_sup,
                                                          rec_inf=rec_cg_inf, rec_libre=dto.rec)

        self.x_local: ArrayF = np.asarray(dto.x, dtype=float)
        self.Mmax: ArrayF = np.asarray(dto.Mmax, dtype=float)
        self.Mmin: ArrayF = np.asarray(dto.Mmin, dtype=float)
        self.Vmax: ArrayF = np.asarray(dto.Vmax, dtype=float)
        self.Vmin: ArrayF = np.asarray(dto.Vmin, dtype=float)
        self.Tmax: ArrayF = np.asarray(dto.Tmax, dtype=float)
        self.Tmin: ArrayF = np.asarray(dto.Tmin, dtype=float)
        self.V_servicio_izq: float = float(dto.V_servicio_izq)
        self.V_servicio_der: float = float(dto.V_servicio_der)
        self.casos: Dict[str, Dict[str, Any]] = dto.casos
        self.caso_sismo: str = dto.caso_sismo
        self.liberado: Dict[str, bool] = {"izq": bool(dto.liberado_izq), "der": bool(dto.liberado_der)}
        self.gravedad: bool = False        # solo por gravedad (tramo chato o viga no sísmica): lo fija VigaContinua

        if abs(self.x_local[-1] - self.L_n) > 0.05 or abs(self.x_local[0]) > 0.05:
            raise ValueError(f"{self.nombre}: las estaciones x deben ir de 0 a L_n={self.L_n:.2f} m "
                             f"(recibido {self.x_local[0]:.2f} a {self.x_local[-1]:.2f}).")

        self.x_inicio_global: float = 0.0
        self.x_fin_global: float = self.L_n

        # Peralte variable (cartela): abscisas locales y, en cada una, h y b; la cara superior es recta
        self.perfil: Optional[ArrayF] = np.asarray(dto.perfil, dtype=float) if dto.perfil else None

    @property
    def variable(self) -> bool:
        """La sección cambia a lo largo del tramo (cartela)."""
        return self.perfil is not None

    def h_en(self, x_local: float) -> float:
        """Peralte total (cm) en una abscisa local."""
        return self.h if self.perfil is None else float(np.interp(x_local, self.perfil[:, 0], self.perfil[:, 1]))

    def h_cara(self, lado: str) -> float:
        """Peralte total (cm) en la cara del apoyo indicada ('izq' | 'der')."""
        return self.h_en(0.0 if lado == "izq" else self.L_n)

    def seccion_en(self, x_local: float) -> GeometriaSeccion:
        """Sección transversal en una abscisa local."""
        if self.perfil is None:
            return self.seccion
        s = self.seccion
        return GeometriaSeccion(b=float(np.interp(x_local, self.perfil[:, 0], self.perfil[:, 2])), h=self.h_en(x_local),
                                rec_sup=s.rec_sup, rec_inf=s.rec_inf, rec_libre=s.rec_libre)

    def cortante_pendiente(self, x_local: float, d_cm: float) -> float:
        """
        Aumento del cortante (tonf) por la cara inclinada de una cartela (E.060 11.1.1.2): la componente vertical de la
        resultante inclinada, |M|/(0.9·d)·tan β. Solo cuando perjudica, donde |M| crece hacia el lado en que h baja; si el
        peralte crece con el momento (el voladizo usual) lo reduce y, del lado de la seguridad, no se descuenta.
        """
        if self.perfil is None or d_cm <= 0.0:
            return 0.0
        dx = 0.01 * self.L_n
        a, b = max(0.0, x_local - dx), min(self.L_n, x_local + dx)
        pend = (self.h_en(b) - self.h_en(a)) / 100.0 / (b - a)
        salida = 0.0
        for nombre, signo in (("Mmin", -1.0), ("Mmax", 1.0)):
            m = lambda x: max(0.0, signo * float(np.interp(x, self.x_local, getattr(self, nombre))))  # noqa: B023, E731
            if (m(b) - m(a)) * pend < 0.0:
                salida = max(salida, m(x_local) / (0.9 * d_cm / 100.0) * abs(pend))
        return salida

    # Geometría global
    @property
    def b(self) -> float:
        return self.seccion.b

    @property
    def h(self) -> float:
        return self.seccion.h

    def ubicar(self, x_inicio_global: float) -> float:
        """Fija la coordenada global de la cara izquierda del tramo y retorna la de la derecha."""
        self.x_inicio_global = round(float(x_inicio_global), 6)
        self.x_fin_global = round(self.x_inicio_global + self.L_n, 6)
        return self.x_fin_global

    def x_global(self, x_local: ArrayF | float) -> ArrayF | float:
        """Convierte abscisas locales del tramo a coordenadas globales de la viga (m)."""
        return np.asarray(x_local, dtype=float) + self.x_inicio_global if isinstance(x_local, np.ndarray) \
            else float(x_local) + self.x_inicio_global

    @property
    def x_estaciones_global(self) -> ArrayF:
        return self.x_local + self.x_inicio_global

    def configurar_peralte(self, rec_cg_sup: float, rec_cg_inf: float) -> None:
        """Actualiza los recubrimientos al centroide del acero (cm) que definen d_sup y d_inf."""
        self.seccion.rec_sup = float(rec_cg_sup)
        self.seccion.rec_inf = float(rec_cg_inf)

    # Envolventes
    def interpolar(self, x: ArrayF, nombre: str) -> ArrayF:
        """Interpola una envolvente discreta ('Mmax', 'Mmin', 'Vmax', ...) en las abscisas x locales."""
        return np.interp(x, self.x_local, getattr(self, nombre))

    def cortante_cara(self, lado: str, distancia: float = 0.0) -> float:
        """|Vu| máximo (tonf) a una distancia (m) de la cara indicada ('izq' | 'der')."""
        x = distancia if lado == "izq" else self.L_n - distancia
        x = min(max(x, 0.0), self.L_n)
        return float(max(abs(np.interp(x, self.x_local, self.Vmax)), abs(np.interp(x, self.x_local, self.Vmin))))

    def cortante_sismo_25(self, lado: str, distancia: float = 0.0) -> Optional[float]:
        """
        |V| (tonf) a una distancia de la cara con el sismo del pórtico × 2.5 (E.060 21.4.3 b):
        el mayor de 1.25(CM+CV) ± 2.5 CS y 0.9 CM ± 2.5 CS; con sismo vertical, ± CSV sin amplificar (como columnas).
        None si el modelo no trae fuerzas por caso.
        """
        cm, cv = self.casos.get("CM"), self.casos.get("CV")
        sismos = [self.casos[c] for c in ([self.caso_sismo] if self.caso_sismo in self.casos else ("SX", "SY")) if c in self.casos]
        if not cm or not cv or not sismos:
            return None
        x = min(max(distancia if lado == "izq" else self.L_n - distancia, 0.0), self.L_n)
        en = lambda serie: float(np.interp(x, self.x_local, serie))  # noqa: E731
        vs = max(max(abs(en(s["V_max"])), abs(en(s["V_min"]))) for s in sismos)
        vcm, vcv = en(cm["V_max"]), en(cv["V_max"])
        sz = self.casos.get("SZ")
        vsz = max(abs(en(sz["V_max"])), abs(en(sz["V_min"]))) if sz else 0.0
        return max(abs(1.25 * (vcm + vcv)), abs(0.9 * vcm)) + 2.5 * vs + vsz

    def torsion_cara(self, lado: str) -> float:
        """|Tu| máximo (tonf-m) en la cara indicada."""
        k = 0 if lado == "izq" else -1
        return float(max(abs(self.Tmax[k]), abs(self.Tmin[k])))

    def curvas_diseno(self, sistema: str, factor_sismo: float = 1.0, n_puntos: int = 301) -> Dict[str, Any]:
        """
        Construye las curvas de momento de diseño del tramo aplicando E.060 Cap. 21:
          - M-dis(x) = max(|Mmin(x)|, k2·Mmax_caras)
          - M+dis(x) = max(Mmax(x), k2·Mmax_caras), con M+ en caras >= k1·M- en caras.
        Retorna magnitudes positivas (tonf-m) sobre ``n_puntos`` abscisas locales.
        """
        k1, k2 = factores_capacidad_sismica(sistema)
        Mmax_f = self.Mmax * factor_sismo
        Mmin_f = self.Mmin * factor_sismo

        Mneg_izq = max(0.0, -float(Mmin_f[0]))
        Mneg_der = max(0.0, -float(Mmin_f[-1]))
        Mpos_izq = max(0.0, float(Mmax_f[0]))
        Mpos_der = max(0.0, float(Mmax_f[-1]))
        Mmax_caras = max(Mneg_izq, Mneg_der, Mpos_izq, Mpos_der)

        # M+ ≥ k1·M- en cada cara, salvo en un extremo liberado (rótula): no es nudo sismorresistente
        Mmax_mod = Mmax_f.copy()
        if not self.liberado["izq"]:
            Mmax_mod[0] = max(Mmax_mod[0], k1 * Mneg_izq)
        if not self.liberado["der"]:
            Mmax_mod[-1] = max(Mmax_mod[-1], k1 * Mneg_der)

        x = np.linspace(0.0, self.L_n, n_puntos)
        Mmin_s = np.interp(x, self.x_local, Mmin_f)
        Mmax_s = np.interp(x, self.x_local, Mmax_mod)
        Mneg_dis = np.maximum(-Mmin_s, k2 * Mmax_caras)
        Mpos_dis = np.maximum(Mmax_s, k2 * Mmax_caras)

        # Momentos de diseño por tercios del diagrama modificado, como ETABS: el mayor positivo de un
        # tercio extremo no tiene por qué estar en la cara
        tercio = (x >= self.L_n / 3.0) & (x <= 2.0 * self.L_n / 3.0)
        tercio_izq, tercio_der = x <= self.L_n / 3.0, x >= 2.0 * self.L_n / 3.0
        # En una cartela la sección crítica no es la de mayor momento, sino la de mayor M/d
        brazo = np.ones(n_puntos) if self.perfil is None else \
            np.array([max(5.0, self.h_en(float(q)) - self.seccion.rec_inf) for q in x]) / max(5.0, self.h - self.seccion.rec_inf)
        idx_pos = int(np.argmax(np.where(tercio, Mpos_dis / brazo, -np.inf)))
        Mneg_cen = float(np.max(Mneg_dis[tercio]))

        return {
            "x": x,
            "Mneg_dis": Mneg_dis,
            "Mpos_dis": Mpos_dis,
            "Mmin_s": Mmin_s,
            "Mmax_s": np.interp(x, self.x_local, Mmax_f),
            "k1": k1,
            "k2": k2,
            "Mmax_caras": Mmax_caras,
            # En la punta de un voladizo el momento es nulo (articulación): su cara se verifica con el valor en la cara,
            # no con el mayor del tercio, que es el negativo que crece hacia el empotramiento. En una cartela, también el de la
            # cara (su sección es otra); el resto del tramo se revisa punto a punto (DetalladorContinuo._as_en_zona)
            "Mneg_izq": float(Mneg_dis[0] if self.apoyo_izq.es_libre or self.variable else np.max(Mneg_dis[tercio_izq])),
            "Mneg_der": float(Mneg_dis[-1] if self.apoyo_der.es_libre or self.variable else np.max(Mneg_dis[tercio_der])),
            # El positivo de la cara es el del diagrama en la cara (ya con M+ ≥ k1·M- del cap. 21): el mayor de un
            # tercio extremo suele ser el del vano, que cubre el balancín donde el diagrama supera a la corrida
            "Mpos_izq": float(Mpos_dis[0]),
            "Mpos_der": float(Mpos_dis[-1]),
            "Mpos_cen": float(Mpos_dis[idx_pos]),
            "x_Mpos_cen": float(x[idx_pos]),
            "Mneg_cen": Mneg_cen,
            "Mpos_cen_envolvente": float(np.max(np.interp(x, self.x_local, Mmax_f)[tercio])),
            "x_inflexion_izq": self._punto_inflexion(x, Mmin_s, "izq"),
            "x_inflexion_der": self._punto_inflexion(x, Mmin_s, "der"),
        }

    def _punto_inflexion(self, x: ArrayF, Mmin_s: ArrayF, lado: str) -> Optional[float]:
        """Distancia (m) desde la cara indicada hasta donde la envolvente negativa se anula."""
        negativo = Mmin_s < 0.0
        if lado == "izq":
            if not negativo[0]:
                return 0.0
            idx = np.where(~negativo)[0]
            return float(x[idx[0]]) if idx.size else None
        if not negativo[-1]:
            return 0.0
        idx = np.where(~negativo)[0]
        return float(self.L_n - x[idx[-1]]) if idx.size else None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "indice": self.indice,
            "id_tramo": self.id_tramo,
            "nombre": self.nombre,
            "L_n": self.L_n,
            "L_modelo": self.L_modelo,
            "x_inicio_global": self.x_inicio_global,
            "x_fin_global": self.x_fin_global,
            "apoyo_izq": self.apoyo_izq.indice,
            "apoyo_der": self.apoyo_der.indice,
            "seccion": self.seccion.to_dict(),
            "materiales": self.materiales.to_dict(),
            "liberado_izq": self.liberado["izq"],
            "liberado_der": self.liberado["der"],
            "perfil": [] if self.perfil is None else self.perfil.tolist(),
        }

    def __repr__(self) -> str:
        return (f"<TramoContinuo {self.indice} Ln={self.L_n:.2f} m {self.b:.0f}x{self.h:.0f} "
                f"x=[{self.x_inicio_global:.2f}, {self.x_fin_global:.2f}]>")
