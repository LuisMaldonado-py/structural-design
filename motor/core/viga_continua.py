# -*- coding: utf-8 -*-
"""Módulo contenedor del eje de viga continua (N tramos, N+1 apoyos)."""

from __future__ import annotations

from dataclasses import replace
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import numpy.typing as npt

from .constantes import TABLA_ACEROS
from .constantes import PATA_GANCHO_CHATA
from .nudo_apoyo import APOYOS_GRAVEDAD, NudoApoyo
from .tramo_continuo import TramoContinuo
from ..etabs.schemas import ConfiguracionArmado, NudoApoyoDTO, VigaContinuaInputDTO

DIAMETROS_CHATA = ('1/2"', '5/8"')

ArrayF = npt.NDArray[np.float64]

COLUMNAS_MATRIZ = ("x_global", "tramo", "Mmax", "Mmin", "Vmax", "Vmin", "Tmax", "Tmin")


def recubrimiento_cg_1capa(config: ConfiguracionArmado, rec_libre: float,
                           diam_estribo: str, diam_long: str) -> float:
    """Distancia (cm) de la fibra extrema al centroide del acero en 1 capa según el método de peralte."""
    if config.metodo_peralte_d == "practico":
        return config.d_practico_1capa
    dest = TABLA_ACEROS[diam_estribo]["diam"]
    dlong = TABLA_ACEROS[diam_long]["diam"]
    return rec_libre + dest + dlong / 2.0


def _requiere_compresion(res: Dict[str, Any]) -> bool:
    """Alguna cara o algún centro de vano no alcanza simplemente reforzado, o las barras comerciales colocadas pasan
    ρmáx·b·d (el acero de la cara opuesta, en compresión, sube ese límite: E.060 10.3.4)."""
    lados = [l for c in ("superior", "inferior") for n in res["nudos"][c] for l in n["lados"].values()]
    return (any(not l["suficiente"] for l in lados) or any(t["balancin"].get("seccion_insuficiente") for t in res["tramos"])
            or any(v["descripcion"].startswith("ρ ≤ ρmax") and not v["cumple"] for v in res["verificaciones"]))


def _n_fallas(res: Dict[str, Any]) -> int:
    return sum(1 for v in res["verificaciones"] if not v["cumple"] and not v["aviso"])


class VigaContinua:
    """
    Eje de viga continua. Encadena apoyos y tramos y calcula las coordenadas globales
    X_global (m) desde 0.0 en la cara exterior del primer apoyo hasta la cara exterior
    del último apoyo.
    """

    def __init__(self, dto: VigaContinuaInputDTO) -> None:
        self.dto: VigaContinuaInputDTO = dto
        self.id_viga: str = dto.id_viga
        self.nombre: str = dto.nombre
        self.config: ConfiguracionArmado = dto.config
        # Viga chata en todos sus tramos: armado sencillo de 1/2" y 5/8" (2Ø1/2" arriba y abajo, más si se requiere)
        if self.config.chatas_gravedad and dto.tramos and all(self.config.es_chata(t.h) for t in dto.tramos):
            self.config = replace(self.config, diametros_corridas=list(DIAMETROS_CHATA), diametros_bastones=list(DIAMETROS_CHATA),
                                  pata_gancho_fija=PATA_GANCHO_CHATA)

        self.apoyos: List[NudoApoyo] = [NudoApoyo(a, k, *self._anclajes_apoyo(a, k)) for k, a in enumerate(dto.apoyos)]
        self.tramos: List[TramoContinuo] = []
        for k, t_dto in enumerate(dto.tramos):
            # Tramo chato por gravedad: su recubrimiento práctico (3 cm)
            if self.config.chatas_gravedad and self.config.es_chata(t_dto.h):
                t_dto = replace(t_dto, rec=self.config.rec_libre_chata)
            rec_cg = recubrimiento_cg_1capa(self.config, t_dto.rec, self.config.diametros_estribos[0],
                                            self.config.diametros_corridas[0])
            tramo = TramoContinuo(t_dto, k, self.apoyos[k], self.apoyos[k + 1], rec_cg_sup=rec_cg, rec_cg_inf=rec_cg)
            # Solo por gravedad: chato, toda la viga, el tramo que el usuario marcó, o el que no llega a dos elementos
            # verticales (apoyado en una viga de otra dirección o voladizo: las liberaciones vienen del modelo de ETABS)
            tramo.gravedad = (self.config.gravedad_tramo(t_dto.h) or k in self.config.tramos_gravedad
                              or self.apoyos[k].tipo in APOYOS_GRAVEDAD or self.apoyos[k + 1].tipo in APOYOS_GRAVEDAD)
            self.tramos.append(tramo)
        # Pórticos y dual II (E.060 21.7.2.3): la barra que termina en una columna llega a la cara más distante de su núcleo
        # confinado; no se ancla en la mitad de una columna ancha: pasa al otro tramo o, si solo un lado la lleva, dobla en
        # la cara opuesta. Salvo que los dos tramos sean solo por gravedad (sin capítulo 21)
        if self.config.sistema_flexion == "porticos":
            for a in self.apoyos:
                if a.tipo == "columna" and not a.es_extremo and any(
                        not t.gravedad for t in self.tramos[max(0, a.indice - 1):a.indice + 1]):
                    a.ancla_corrida = a.ancla_bastones = False
        self._calcular_coordenadas_globales()

    def _anclajes_apoyo(self, a: NudoApoyoDTO, k: int) -> Tuple[bool, bool]:
        """(ancla la corrida, ancla los bastones) en el apoyo k: solo en un apoyo interior ancho —placa, o columna de
        ``ancho_columna_como_placa`` o más a lo largo de la viga—; por defecto según ``anclaje_placas`` y, si el usuario
        decidió para este apoyo que su acero pase o se ancle (``continuidad_apoyos``), lo suyo."""
        cfg = self.config
        ancho = a.tipo == "placa" or (a.tipo == "columna" and 0.0 < cfg.ancho_columna_como_placa <= a.dimension_paralela + 1.0e-9)
        if a.es_extremo or not ancho:
            return False, False
        defecto = cfg.anclaje_placas == "anclado_ld"
        propio = cfg.continuidad_apoyos.get(str(k), {})
        return (not propio["corrida"] if "corrida" in propio else defecto,
                not propio["bastones"] if "bastones" in propio else defecto)

    def _calcular_coordenadas_globales(self) -> None:
        """Ubica apoyos y tramos de forma encadenada a lo largo del eje global X."""
        x = self.apoyos[0].ubicar(0.0)
        for k, tramo in enumerate(self.tramos):
            x = tramo.ubicar(x)
            x = self.apoyos[k + 1].ubicar(x)

    # Propiedades geométricas
    @property
    def n_tramos(self) -> int:
        return len(self.tramos)

    @property
    def n_apoyos(self) -> int:
        return len(self.apoyos)

    @property
    def longitud_total(self) -> float:
        """Longitud total de la viga entre caras exteriores de los apoyos extremos (m)."""
        return self.apoyos[-1].x_fin

    @property
    def nudos_interiores(self) -> List[NudoApoyo]:
        return [a for a in self.apoyos if not a.es_extremo]

    @property
    def altura_maxima(self) -> float:
        return max(t.h for t in self.tramos)

    def tramo_izq_de(self, apoyo: NudoApoyo) -> TramoContinuo | None:
        return self.tramos[apoyo.indice - 1] if apoyo.indice > 0 else None

    def tramo_der_de(self, apoyo: NudoApoyo) -> TramoContinuo | None:
        return self.tramos[apoyo.indice] if apoyo.indice < self.n_tramos else None

    # Fondo inclinado (cartelas): la cara superior es recta y el fondo sube donde el peralte baja
    def subida_fondo(self, x: float) -> float:
        """Cuánto está el fondo (m) sobre el del mayor peralte de su tramo en la abscisa global x; en un apoyo, el de la cara
        de la cartela que llega a él. 0 en tramos de sección constante."""
        for t in self.tramos:
            if t.variable and t.x_inicio_global - 1.0e-9 <= x <= t.x_fin_global + 1.0e-9:
                return (t.h - t.h_en(x - t.x_inicio_global)) / 100.0
        for a in self.apoyos:
            if a.x_inicio - 1.0e-9 <= x <= a.x_fin + 1.0e-9:
                ti, td = self.tramo_izq_de(a), self.tramo_der_de(a)
                return max([(t.h - t.h_cara(lado)) / 100.0 for t, lado in ((ti, "der"), (td, "izq")) if t is not None and t.variable] or [0.0])
        return 0.0

    def trazo_fondo(self, x0: float, x1: float) -> List[Tuple[float, float]]:
        """[(x, subida del fondo)] de una barra inferior entre x0 y x1: sus extremos y los quiebres de las cartelas."""
        xs = {x0, x1}
        for t in self.tramos:
            if t.variable:
                xs |= {round(t.x_inicio_global + float(q), 6) for q in t.perfil[:, 0] if x0 < t.x_inicio_global + float(q) < x1}
        return [(x, self.subida_fondo(x)) for x in sorted(xs)]

    def largo_inclinado(self, x0: float, x1: float) -> float:
        """Lo que una barra paralela al fondo mide de más (m) entre x0 y x1 por la pendiente de las cartelas."""
        pts = self.trazo_fondo(x0, x1)
        return sum(float(np.hypot(b[0] - a[0], b[1] - a[1])) - (b[0] - a[0]) for a, b in zip(pts, pts[1:]))

    # Matrices numéricas
    def matriz_envolventes_global(self) -> ArrayF:
        """
        Matriz (n_estaciones x 8) con columnas COLUMNAS_MATRIZ:
        [x_global, índice_tramo, Mmax, Mmin, Vmax, Vmin, Tmax, Tmin].
        """
        bloques: List[ArrayF] = []
        for t in self.tramos:
            n = t.x_local.size
            bloques.append(np.column_stack([
                t.x_estaciones_global, np.full(n, float(t.indice)),
                t.Mmax, t.Mmin, t.Vmax, t.Vmin, t.Tmax, t.Tmin,
            ]))
        return np.vstack(bloques)

    def x_global_discretizado(self, n_por_tramo: int = 50) -> ArrayF:
        """Abscisas globales discretizadas: apoyos (extremos de cara) + tramos con n puntos cada uno."""
        puntos: List[float] = [self.apoyos[0].x_inicio]
        for k, t in enumerate(self.tramos):
            puntos.extend(np.linspace(t.x_inicio_global, t.x_fin_global, n_por_tramo).tolist())
            puntos.append(self.apoyos[k + 1].x_fin)
        return np.unique(np.round(np.asarray(puntos, dtype=float), 6))

    def tabla_geometria(self) -> List[Dict[str, Any]]:
        """Tabla ordenada de segmentos (apoyo/tramo) con sus coordenadas globales."""
        filas: List[Dict[str, Any]] = []
        for k, a in enumerate(self.apoyos):
            filas.append({"elemento": "apoyo", "indice": a.indice, "tipo": a.tipo, "label": a.label,
                          "x_inicio": a.x_inicio, "x_fin": a.x_fin, "longitud": a.dimension_paralela})
            if k < self.n_tramos:
                t = self.tramos[k]
                filas.append({"elemento": "tramo", "indice": t.indice, "tipo": f"{t.b:.0f}x{t.h:.0f}",
                              "label": t.nombre, "x_inicio": t.x_inicio_global, "x_fin": t.x_fin_global,
                              "longitud": t.L_n})
        return filas

    # Diseño
    def disenar(self, armado_fijo: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """
        Ejecuta el detallado continuo completo y retorna el resultado serializable. ``armado_fijo``: barras que el
        usuario fijó y zonas donde quitó un bastón o balancín (lápiz mágico); el resto se diseña alrededor.
        """
        from .detallador_continuo import DetalladorContinuo
        res = DetalladorContinuo(self, armado_fijo).ejecutar()
        if self.config.considerar_as_compresion or not _requiere_compresion(res):
            return res
        # La sección no alcanza simplemente reforzada (ρ > ρmáx): se diseña con el acero en compresión (E.060 10.3.4),
        # solo esta viga. Se queda si falla menos; el resultado lleva su configuración (la memoria y la app la siguen)
        cfg0 = self.config
        self.config = replace(cfg0, considerar_as_compresion=True)
        doble = DetalladorContinuo(self, armado_fijo).ejecutar()
        if _n_fallas(doble) < _n_fallas(res):
            doble["advertencias"].insert(0, "Se consideró el acero en compresión: simplemente reforzada, la sección no "
                                            "alcanza o pasa ρmáx (E.060 10.3.4).")
            doble["compresion_automatica"] = True
            return doble
        self.config = cfg0
        return DetalladorContinuo(self, armado_fijo).ejecutar()

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id_viga": self.id_viga,
            "nombre": self.nombre,
            "longitud_total": self.longitud_total,
            "n_tramos": self.n_tramos,
            "n_apoyos": self.n_apoyos,
            "altura_maxima": self.altura_maxima,
            "apoyos": [a.to_dict() for a in self.apoyos],
            "tramos": [t.to_dict() for t in self.tramos],
        }
