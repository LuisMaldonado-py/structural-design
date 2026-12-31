# -*- coding: utf-8 -*-
"""
Serializador JSON headless de la viga continua para el frontend (React + D3.js + Three.js)
y para el generador de planos de AutoCAD.

El payload contiene TODA la geometría ya resuelta, de modo que el consumidor no realiza
cálculos geométricos. Convenciones de coordenadas (m):
  - x: global, 0.0 en la cara exterior del primer apoyo.
  - y: hacia arriba, 0.0 en el fondo de la viga de mayor peralte; y = H (altura máxima) en la cara superior.
  - Las curvas analíticas usan signo: negativo = tracción superior (Mu_neg, phiMn_sup).
  - Las secciones transversales usan coordenadas locales (m) con origen en la esquina inferior izquierda.
"""

from __future__ import annotations

import json
import math
import os
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from ..core.constantes import (DX_GANCHO_CONCENTRICO, HOLGURA_ANCLAJE_CORTO, HOLGURA_PATAS, PASO_GANCHOS, PHI_CORTE, REC_ANCLAJE_APOYO,
                               SEPARACION_CAPAS, TABLA_ACEROS)
from ..core.cortes_teoricos import CalculadorCortesTeoricos
from ..core.flexion import DisenoFlexion
from ..core.tramo_continuo import TramoContinuo, curvas_tramo
from ..core.viga_continua import VigaContinua

VERSION_PAYLOAD = "1.0.0"


def limpiar(x: Any) -> Any:
    """JSON válido para el navegador: D/C infinito (volteo, sección insuficiente) → 99; NaN → None."""
    if isinstance(x, float):
        return x if math.isfinite(x) else (None if math.isnan(x) else math.copysign(99.0, x))
    if isinstance(x, dict):
        return {k: limpiar(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        if x and type(x[0]) is float and all(type(v) is float for v in x):      # listas largas de campos y curvas
            return list(x) if math.isfinite(sum(map(abs, x))) else [limpiar(v) for v in x]
        return [limpiar(v) for v in x]
    if isinstance(x, (np.floating, np.integer)):
        return limpiar(float(x))
    return x
SEPARACION_NIVEL_DIBUJO = 0.045   # m, paso visual entre niveles de bastones en elevación (máximo; baja en vigas chatas)
CLAVES_PAYLOAD = (
    "version", "viga", "geometria_global", "apoyos_render", "tramos_render", "cotas", "curvas_analiticas",
    "barras_despiece", "estribos_render", "secciones_transversales", "resumen_diseno",
)
TIPOS_BARRA_SUPERIOR = ("CORRIDA_SUPERIOR", "BASTON_PASANTE_SUPERIOR", "BASTON_EXTREMO_SUPERIOR",
                        "BASTON_ANCLADO_SUPERIOR")


def _r(x: float, n: int = 4) -> float:
    return round(float(x), n)


TOL_FONDO = 0.07       # m: ganchos en la cara opuesta (hasta tres anidados) llegan al fondo, no se acotan
TOL_ANIDADOS = 0.03    # m: ganchos anidados a dx_gancho dentro de un apoyo, una sola cota


def _anclajes_distintos(puntos: List[Tuple[float, Dict[str, Any]]]) -> List[Tuple[float, Dict[str, Any]]]:
    """Anclajes dentro de un apoyo (distancias negativas), del más corto al más profundo: los ganchos anidados a dx_gancho
    son un solo anclaje, con la medida de diseño (la que es múltiplo de 5 cm: la barra que no se movió). Como
    ``anclajesDistintos`` de engine/bastones.ts."""
    orden = sorted(puntos, key=lambda q: -q[0])
    grupos: List[List[Tuple[float, Dict[str, Any]]]] = []
    for n, q in enumerate(orden):
        if n and orden[n - 1][0] - q[0] <= TOL_ANIDADOS:
            grupos[-1].append(q)
        else:
            grupos.append([q])
    desvio = lambda d: abs(d / 0.05 - round(d / 0.05))  # noqa: E731
    salida = []
    for g in grupos:
        m = g[0]
        for q in g[1:]:
            if desvio(q[0]) < desvio(m[0]) - 1.0e-6:
                m = q
        salida.append(m)
    return salida


class ExportadorJSONVigaContinua:
    """Construye el payload geométrico y analítico de una viga continua ya detallada."""

    def __init__(self, viga: VigaContinua, resultado: Dict[str, Any], n_puntos_curva: int = 200,
                 alto_columna_abajo: float = 0.60, alto_columna_arriba: float = 0.60) -> None:
        self.viga = viga
        self.res = resultado
        self.cfg = viga.config
        self.n_puntos = int(n_puntos_curva)
        self.col_abajo = float(alto_columna_abajo)
        self.col_arriba = float(alto_columna_arriba)
        self.H = viga.altura_maxima / 100.0
        self.barras: List[Dict[str, Any]] = [dict(b) for b in resultado["barras"]]
        self._niveles = self._niveles_dibujo()
        self._paso = self._pasos_dibujo()
        self._puntas: Dict[Tuple[str, str], float] = {}
        # Punta dibujada (y) de cada gancho dentro de un apoyo interior o corto: (id_barra, extremo) → y
        self._puntas_apoyo: Dict[Tuple[str, str], float] = {}
        self._anidar_ganchos()

    # Utilidades geométricas
    def y_fondo(self, t: TramoContinuo) -> float:
        """Cota y (m) del fondo de un tramo (las vigas se alinean por la cara superior)."""
        return self.H - t.h / 100.0

    def _largo_corte(self, b: Dict[str, Any]) -> float:
        """Longitud de corte (m) de una barra con sus ganchos; la inferior de una cartela, con su pendiente."""
        extra = self.viga.largo_inclinado(b["x_inicio"], b["x_fin"]) if b["cara"] == "inf" else 0.0
        return CalculadorCortesTeoricos.redondear_multiplo_05(b["x_fin"] - b["x_inicio"] + b["gancho_inicio"] + b["gancho_fin"] + extra)

    def tramo_en(self, x: float) -> TramoContinuo:
        """Tramo más cercano a la abscisa global x."""
        for t in self.viga.tramos:
            if t.x_inicio_global - 1e-9 <= x <= t.x_fin_global + 1e-9:
                return t
        return min(self.viga.tramos, key=lambda t: min(abs(x - t.x_inicio_global), abs(x - t.x_fin_global)))

    def _db_estribo(self, t: TramoContinuo) -> float:
        nom = self.res["tramos"][t.indice]["estribos"]["nom_est"]
        return TABLA_ACEROS[nom]["diam"]

    def recubrimiento_capa(self, t: TramoContinuo, db_cm: float, capa: int, db_capa1_cm: Optional[float] = None) -> float:
        """
        Distancia (m) de la fibra extrema al eje de una barra en la capa 1, 2 o 3 (geometría real), igual que
        ``engine/secciones.ts``: sobre la capa 1 (diámetro de la corrida) cada capa suma la separación libre y, desde la
        tercera, el diámetro de la capa anterior (se toma el de la propia barra).
        """
        rec = t.seccion.rec_libre + self._db_estribo(t)
        if capa <= 1:
            return (rec + db_cm / 2.0) / 100.0
        db1 = db_capa1_cm if db_capa1_cm is not None else db_cm
        return (rec + db1 + (capa - 1) * SEPARACION_CAPAS + (capa - 2) * db_cm + db_cm / 2.0) / 100.0

    def y_barra(self, barra: Dict[str, Any]) -> float:
        """Cota y real (m) del eje del paquete de barras en elevación."""
        t = self.tramo_en(0.5 * (barra["x_inicio"] + barra["x_fin"]))
        db = TABLA_ACEROS[barra["diametro"]]["diam"]
        corr = self.res["corridas"][barra["cara"]]
        rec = self.recubrimiento_capa(t, db, barra["capa"], corr["db"])
        return self.H - rec if barra["cara"] == "sup" else self.y_fondo(t) + rec

    def _niveles_dibujo(self) -> Dict[str, int]:
        """Apila visualmente (por cara) los paquetes que se superponen en x: corrida en nivel 0."""
        niveles: Dict[str, int] = {}
        for cara in ("sup", "inf"):
            ocupados: Dict[int, List[Tuple[float, float]]] = {}
            otras = [b for b in self.barras if b["cara"] == cara]
            otras.sort(key=lambda b: (not b["tipo"].startswith("CORRIDA"), -(b["x_fin"] - b["x_inicio"])))
            for b in otras:
                if b["tipo"].startswith("CORRIDA"):
                    niveles[b["id_barra"]] = 0
                    continue
                nivel = 1
                while any(not (b["x_fin"] <= a or b["x_inicio"] >= c) for a, c in ocupados.get(nivel, [])):
                    nivel += 1
                ocupados.setdefault(nivel, []).append((b["x_inicio"], b["x_fin"]))
                niveles[b["id_barra"]] = nivel
        return niveles

    def y_corrida(self, t: TramoContinuo, cara: str) -> float:
        """Cota y (m) del eje de la corrida de una cara en un tramo: de ahí salen, a paso uniforme, los bastones."""
        rec = self.recubrimiento_capa(t, self.res["corridas"][cara]["db"], 1)
        return self.H - rec if cara == "sup" else self.y_fondo(t) + rec

    def _pasos_dibujo(self) -> Dict[str, float]:
        """Paso visual (m) entre niveles de bastones de cada cara: uniforme en toda la viga, el máximo que deja a todos
        los niveles en su mitad de la sección del tramo más bajo (con aire al eje), sin pasar de SEPARACION_NIVEL_DIBUJO."""
        pasos: Dict[str, float] = {}
        for cara in ("sup", "inf"):
            n = max([self._niveles[b["id_barra"]] for b in self.barras if b["cara"] == cara] + [1])
            libre = min(t.h / 200.0 - self.recubrimiento_capa(t, self.res["corridas"][cara]["db"], 1) - 0.015
                        for t in self.viga.tramos)
            # En secciones bajas (vigas chatas) el bastón va pegado a su corrida: a lo más 12 % del peralte por nivel
            # (en vigas de 40 cm o más manda SEPARACION_NIVEL_DIBUJO, como siempre)
            h_min = min(t.h for t in self.viga.tramos) / 100.0
            pasos[cara] = round(max(0.012, min(SEPARACION_NIVEL_DIBUJO, libre / max(1, n), 0.12 * h_min)), 4)
        return pasos

    def _anidar_ganchos(self) -> None:
        """
        Ganchos concéntricos en los apoyos extremos: la corrida va por fuera y cada bastón hacia el interior, a la
        separación que fijó el motor (visible si ninguno pierde su ldh), con la misma longitud de pata y las puntas
        alineadas. Una sola fuente para plano, 3D e IFC.
        """
        for extremo, clave, sentido in (("inicio", "gancho_inicio", 1.0), ("fin", "gancho_fin", -1.0)):
            paso = float(self.res.get("paso_ganchos", {}).get(extremo, DX_GANCHO_CONCENTRICO))
            desfase = 0
            for cara in ("sup", "inf"):
                signo = -1.0 if cara == "sup" else 1.0
                # Del nivel de dibujo más externo al más interno, para que las barras no se crucen en el apoyo
                grupo = sorted((b for b in self.barras if b["cara"] == cara and b[clave] > 0.0
                                and b.get("anclaje_" + extremo, "gancho_90") == "gancho_90"),
                               key=lambda b: self._niveles[b["id_barra"]])
                if not grupo:
                    continue
                pata = max(b[clave] for b in grupo)
                punta = self.y_barra(grupo[0]) + signo * pata
                if cara == "inf":
                    punta += self.viga.subida_fondo(grupo[0]["x_" + extremo])
                self._puntas[(cara, extremo)] = punta
                # Si la pata inferior alcanza a la superior, va hacia el interior de todas ellas para no chocar
                if cara == "inf" and ("sup", extremo) in self._puntas and punta >= self._puntas[("sup", extremo)] - HOLGURA_PATAS:
                    desfase = sum(1 for b in self.barras if b["cara"] == "sup" and b[clave] > 0.0
                                  and b.get("anclaje_" + extremo, "gancho_90") == "gancho_90")
                for k, b in enumerate(grupo, start=desfase):
                    b["x_" + extremo] = _r(b["x_" + extremo] + sentido * k * paso)
                    b[clave] = pata
                    b["longitud_total"] = self._largo_corte(b)
                    b["rotulo_texto"] = f"{b['cantidad']}Ø{b['diametro']} L={b['longitud_total']:.2f}m"
        self._anidar_ganchos_apoyos()

    def _anidar_ganchos_apoyos(self) -> None:
        """
        Ganchos de bastones anclados dentro de un apoyo (anclaje corto en un apoyo extremo ancho, bastón de un solo lado
        en una columna interior, apoyo ancho que ancla su acero), por apoyo y por lado, en un orden que se lee y sin que se
        crucen: en cada cara la barra exterior más adentro, y los superiores por fuera de los inferiores. Cada cara a la
        separación visible (PASO_GANCHOS) o, si no cabe, a dx_gancho: hacia el fondo, sin llegar a lo que ancla el otro lado
        ni a los ganchos del fondo de un apoyo extremo, o hacia el tramo, sin bajar del ldh de cada gancho (``min_inicio`` /
        ``min_fin`` del motor). Si nada de eso cabe, por profundidad como antes.
        """
        anclado = ("anclado_ld", "anclado_gancho")
        for a in self.viga.apoyos:
            ancho = a.dimension_paralela - REC_ANCLAJE_APOYO
            for extremo, cara0, entra in (("fin", a.x_inicio, 1.0), ("inicio", a.x_fin, -1.0)):
                otro = "inicio" if extremo == "fin" else "fin"
                dentro = lambda b, ext, modos: (b.get("anclaje_" + ext) in modos  # noqa: E731
                                                and a.x_inicio - 1.0e-6 <= b["x_" + ext] <= a.x_fin + 1.0e-6)
                grupo = [b for b in self.barras if dentro(b, extremo, ("anclado_gancho",)) and b["gancho_" + extremo] > 0.0]
                if not grupo:
                    continue
                # El tramo del que llegan
                t = self.tramo_en(cara0 - entra * 0.01)
                if len(grupo) < 2:
                    self._puntas_ganchos_apoyo(grupo, extremo, t)
                    continue
                prof = {id(b): entra * (b["x_" + extremo] - cara0) for b in grupo}
                minimo = {id(b): min(prof[id(b)], float(b.get("min_" + extremo) or prof[id(b)])) for b in grupo}
                # Tope de cada cara: lo que ancla el otro lado en esa cara y los ganchos del otro lado en la otra (sus patas
                # cruzan la altura), y en un apoyo extremo el gancho del fondo más adentro, con PASO_GANCHOS de aire
                lejano = lambda b, ext: abs(b["x_" + ext] - (a.x_fin if ext == "inicio" else a.x_inicio))  # noqa: E731
                fondo = [lejano(b, e) for b in self.barras for e in ("inicio", "fin") if dentro(b, e, ("gancho_90",))]
                tope = {}
                for cara in ("sup", "inf"):
                    ocupa = [lejano(b, otro) for b in self.barras if dentro(b, otro, anclado)
                             and (b["cara"] == cara or b.get("anclaje_" + otro) == "anclado_gancho")]
                    ocupa += [ancho - d for d in fondo]
                    tope[cara] = max([prof[id(b)] for b in grupo if b["cara"] == cara] + [ancho - max([0.0] + [d + PASO_GANCHOS for d in ocupa])])

                def cadena(orden: List[Dict[str, Any]], paso: float, piso: float = 0.0, techo: float = math.inf) -> Optional[List[float]]:
                    """Profundidades de una cara, del gancho exterior al interior, a `paso` uno de otro, por encima de
                    `piso` y por debajo de `techo`: hacia el fondo sin pasar su tope o, si no, hacia el tramo sin bajar del
                    ldh; None si no cabe."""
                    if not orden:
                        return []
                    tp = min(tope[orden[0]["cara"]], techo)
                    pr: List[float] = []
                    for b in reversed(orden):
                        pr.append(max(prof[id(b)], piso) if not pr else max(prof[id(b)], pr[-1] + paso))
                    pr.reverse()
                    if pr[0] <= tp + 1.0e-6:
                        return pr
                    pr = []
                    for b in orden:
                        pr.append(min(prof[id(b)], tp) if not pr else min(prof[id(b)], pr[-1] - paso))
                    return pr if all(p >= max(minimo[id(b)], piso) - 1.0e-6 for b, p in zip(orden, pr)) else None

                caras = {c: sorted((b for b in grupo if b["cara"] == c), key=lambda b: self._niveles[b["id_barra"]]) for c in ("sup", "inf")}
                orden: List[Dict[str, Any]] = []
                nuevas: Optional[List[float]] = None
                for paso_i, paso_s in ((PASO_GANCHOS, PASO_GANCHOS), (DX_GANCHO_CONCENTRICO, PASO_GANCHOS),
                                       (PASO_GANCHOS, DX_GANCHO_CONCENTRICO), (DX_GANCHO_CONCENTRICO, DX_GANCHO_CONCENTRICO)):
                    # Los superiores por fuera de los inferiores: los inferiores en su sitio y los superiores más afuera, o
                    # los superiores en el suyo y los inferiores más adentro
                    inf = cadena(caras["inf"], paso_i)
                    sup = None if inf is None else cadena(caras["sup"], paso_s, piso=(max(inf) + paso_s) if inf else 0.0)
                    if sup is None:
                        sup = cadena(caras["sup"], paso_s)
                        inf = None if sup is None else cadena(caras["inf"], paso_i, techo=(min(sup) - paso_i) if sup else math.inf)
                    if sup is not None and inf is not None:
                        orden, nuevas = caras["sup"] + caras["inf"], sup + inf
                        break
                if nuevas is None:
                    orden = sorted(grupo, key=lambda b: (-prof[id(b)], b["cara"] != "sup"))
                    nuevas = []
                    for b in orden:
                        nuevas.append(prof[id(b)] if not nuevas else min(prof[id(b)], nuevas[-1] - DX_GANCHO_CONCENTRICO))
                for b, pr_b in zip(orden, nuevas):
                    if abs(pr_b - prof[id(b)]) < 1.0e-6:
                        continue
                    # Corrido por el anidado: su profundidad no es la de diseño y no se acota (la del gancho vecino sí)
                    b["anidado_" + extremo] = True
                    b["x_" + extremo] = _r(cara0 + entra * pr_b)
                    b["longitud_total"] = self._largo_corte(b)
                    b["rotulo_texto"] = f"{b['cantidad']}Ø{b['diametro']} L={b['longitud_total']:.2f}m"
                self._puntas_ganchos_apoyo(grupo, extremo, t)

    def _y_dibujo(self, barra: Dict[str, Any]) -> float:
        """Cota y (m) con que se dibuja el tramo recto de una barra: cada paquete a paso uniforme desde la corrida."""
        signo = -1.0 if barra["cara"] == "sup" else 1.0
        nivel = self._niveles[barra["id_barra"]]
        t = self.tramo_en(0.5 * (barra["x_inicio"] + barra["x_fin"]))
        return (self.y_barra(barra) if nivel == 0 else self.y_corrida(t, barra["cara"])) + signo * self._paso[barra["cara"]] * nivel

    def _puntas_ganchos_apoyo(self, grupo: List[Dict[str, Any]], extremo: str, t: TramoContinuo) -> None:
        """Puntas de los ganchos de un lado de un apoyo: alineadas por cara, como en los extremos de la viga, dentro del
        peralte (no pasan la corrida de la otra cara) y sin cruzar las barras de la otra cara que pasan sobre sus patas."""
        for cara in ("sup", "inf"):
            bs = [b for b in grupo if b["cara"] == cara]
            if not bs:
                continue
            signo = -1.0 if cara == "sup" else 1.0
            otra = "inf" if cara == "sup" else "sup"
            exterior = min(bs, key=lambda b: self._niveles[b["id_barra"]])
            punta = self._y_dibujo(exterior) + signo * max(b["gancho_" + extremo] for b in bs)
            xs = [b["x_" + extremo] for b in bs]
            # Barras de la otra cara dibujadas sobre (o bajo) las patas, y la corrida de la otra cara del tramo
            cruzan = [self._y_dibujo(q) for q in self.barras if q["cara"] == otra
                      and any(q["x_inicio"] - 1.0e-6 <= x <= q["x_fin"] + 1.0e-6 for x in xs)] + [self.y_corrida(t, otra)]
            limite = (max(cruzan) + HOLGURA_PATAS) if cara == "sup" else (min(cruzan) - HOLGURA_PATAS)
            punta = max(punta, limite) if cara == "sup" else min(punta, limite)
            for b in bs:
                self._puntas_apoyo[(b["id_barra"], extremo)] = punta

    def geometria_barra(self, barra: Dict[str, Any]) -> List[List[float]]:
        """Polilínea absoluta de dibujo [[x, y], ...] incluyendo los dobleces de ganchos a 90°."""
        # En elevación cada paquete va a paso uniforme desde la corrida, por nivel (la capa real va en las secciones):
        # ni pegados ni separados de más, igual en la app y en el plano
        signo = -1.0 if barra["cara"] == "sup" else 1.0
        y = self._y_dibujo(barra)
        x0, x1 = barra["x_inicio"], barra["x_fin"]
        puntos: List[List[float]] = []
        # Gancho del extremo de la viga: punta común (anidados); gancho dentro de un apoyo: la de su grupo (dentro de la viga
        # y sin cruzar las barras de la otra cara)
        punta = lambda ext: (self._puntas.get((barra["cara"], ext)) if barra.get("anclaje_" + ext, "gancho_90") == "gancho_90"  # noqa: E731
                             else self._puntas_apoyo.get((barra["id_barra"], ext))) or y + signo * barra["gancho_" + ext]
        if barra["gancho_inicio"] > 0.0:
            puntos.append([_r(x0), _r(punta("inicio"))])
        # La inferior de una cartela va paralela a su fondo
        trazo = self.viga.trazo_fondo(x0, x1) if barra["cara"] == "inf" else [(x0, 0.0), (x1, 0.0)]
        puntos.extend([_r(x), _r(y + sube)] for x, sube in trazo)
        if barra["gancho_fin"] > 0.0:
            puntos.append([_r(x1), _r(punta("fin"))])
        return puntos

    def apoyos_cruzados(self, barra: Dict[str, Any]) -> List[int]:
        return [a.indice for a in self.viga.apoyos
                if barra["x_inicio"] <= a.x_inicio + 1e-6 and barra["x_fin"] >= a.x_fin - 1e-6]

    # Bloques del payload
    def geometria_global(self) -> Dict[str, Any]:
        v = self.viga
        return {
            "largo_total": _r(v.longitud_total), "cantidad_tramos": v.n_tramos, "cantidad_apoyos": v.n_apoyos,
            "altura_maxima": _r(self.H), "y_cara_superior": _r(self.H), "y_fondo_min": _r(min(self.y_fondo(t) for t in v.tramos)),
            # Paso visual entre niveles de bastones (m), por cara: la app lo usa para un bastón agregado a mano
            "paso_nivel": {c: _r(self._paso[c]) for c in ("sup", "inf")},
            "ejes": [{"apoyo_idx": a.indice, "label": a.label, "x": _r(a.x_centro)} for a in v.apoyos],
            "unidades": {"longitud": "m", "seccion": "cm", "momento": "tonf-m", "cortante": "tonf", "area": "cm2"},
        }

    def apoyos_render(self) -> List[Dict[str, Any]]:
        y_base = min(self.y_fondo(t) for t in self.viga.tramos) - self.col_abajo
        y_tope = self.H + self.col_arriba
        return [{
            "apoyo_idx": a.indice, "x_inicio": _r(a.x_inicio), "x_fin": _r(a.x_fin), "y_base": _r(y_base),
            "y_tope": _r(y_tope), "tipo": a.tipo, "label": a.label, "ancho": _r(a.dimension_paralela),
            "ancho_b_cm": a.ancho_b, "eje_x": _r(a.x_centro), "es_extremo": a.es_extremo,
            # Apoyo interior ancho que ancla el acero de cada tramo (la corrida con Ld recto, los bastones con Ld o gancho)
            "ancla_corrida": a.ancla_corrida, "ancla_bastones": a.ancla_bastones,
            "rect": [_r(a.x_inicio), _r(y_base), _r(a.x_fin), _r(y_tope)],
        } for a in self.viga.apoyos]

    def vigas_de_apoyo(self) -> List[Dict[str, Any]]:
        """Vigas de otra dirección donde se apoya esta (apoyos «viga») o que llegan a la punta de su voladizo: su corte
        b × h achurado, igual que una viga que cruza (contorno como [x, profundidad bajo la cara superior])."""
        salida: List[Dict[str, Any]] = []
        for a in self.viga.apoyos:
            # Viga de apoyo, o viga de borde en la punta de un voladizo
            if a.tipo != "viga" and not (a.tipo == "libre" and a.dimension_paralela > 0.0):
                continue
            x0, x1, h = _r(a.x_inicio), _r(a.x_fin), _r(a.peralte_h / 100.0)
            salida.append({"x_inicio": x0, "x_fin": x1, "contorno": [[x0, 0.0], [x1, 0.0], [x1, h], [x0, h]],
                           "etiqueta": f"{a.label} ({a.ancho_b:.0f}×{a.peralte_h:.0f})"})
        return salida

    def tramos_render(self) -> List[Dict[str, Any]]:
        salida: List[Dict[str, Any]] = []
        for t in self.viga.tramos:
            yb = self.y_fondo(t)
            salida.append({
                "tramo_idx": t.indice, "nombre": t.nombre, "seccion": f"{t.b:.0f}x{t.h:.0f}",
                "b_cm": t.b, "h_cm": t.h, "x_inicio": _r(t.x_inicio_global), "x_fin": _r(t.x_fin_global),
                "y_fondo": _r(yb), "y_tope": _r(self.H), "gravedad": bool(t.gravedad), "rec_cm": t.seccion.rec_libre,
                "contorno": [[_r(t.x_inicio_global), _r(yb)], [_r(t.x_fin_global), _r(yb)],
                             [_r(t.x_fin_global), _r(self.H)], [_r(t.x_inicio_global), _r(self.H)]],
                "cota_luz_libre": {"x1": _r(t.x_inicio_global), "x2": _r(t.x_fin_global), "valor": _r(t.L_n, 3),
                                   "texto": f"{t.L_n:.2f}"},
                "cota_peralte": {"y1": _r(yb), "y2": _r(self.H), "x": _r(t.x_inicio_global), "texto": f"{t.h / 100:.2f}"},
                "refuerzo_inferior": self.res["tramos"][t.indice]["refuerzo_inferior"],
            })
            if t.variable:      # cartela: peralte y ancho (cm) por abscisa; ``y_fondo`` y ``h_cm`` son los del mayor peralte
                perfil = [[_r(t.x_inicio_global + float(x)), _r(float(h), 2), _r(float(b), 2)] for x, h, b in t.perfil]
                hs = [float(h) for h in t.perfil[:, 1]]
                salida[-1].update({
                    "perfil": perfil, "seccion": f"{t.b:.0f}x{max(hs):.0f}/{min(hs):.0f}",
                    "contorno": [[x, _r(self.H - h / 100.0)] for x, h, _ in perfil]
                    + [[_r(t.x_fin_global), _r(self.H)], [_r(t.x_inicio_global), _r(self.H)]],
                })
        return salida

    def cotas(self) -> Dict[str, List[Dict[str, Any]]]:
        """Cadenas de cotas horizontales listas para dibujar (caras de apoyos, ejes y total)."""
        cadena: List[Dict[str, Any]] = []
        for fila in self.viga.tabla_geometria():
            cadena.append({"x1": _r(fila["x_inicio"]), "x2": _r(fila["x_fin"]),
                           "valor": _r(fila["longitud"], 3), "texto": f"{fila['longitud']:.2f}",
                           "elemento": fila["elemento"]})
        ejes = [{"x1": _r(a.x_centro), "x2": _r(b.x_centro), "valor": _r(b.x_centro - a.x_centro, 3),
                 "texto": f"{b.x_centro - a.x_centro:.2f}"} for a, b in zip(self.viga.apoyos[:-1], self.viga.apoyos[1:])]
        L = self.viga.longitud_total
        return {"caras": cadena, "ejes": ejes, "bastones": self.cadenas_bastones(),
                "total": [{"x1": 0.0, "x2": _r(L), "valor": _r(L, 3), "texto": f"{L:.2f}"}]}

    def _anclaje_dentro(self, b: Dict[str, Any], fin: bool) -> Optional[Tuple[int, float]]:
        """(apoyo, profundidad en m desde la cara por donde entra) del extremo de una barra anclada dentro de un apoyo;
        None si no se ancla allí, si llega al fondo (gancho en la cara opuesta: es el ancho del apoyo, no se acota) o si el
        anidado de ganchos lo corrió (se acota el gancho vecino, con la medida de diseño). Como ``anclajeDentro`` de
        engine/bastones.ts."""
        ext = "fin" if fin else "inicio"
        if b.get("anclaje_" + ext) not in ("anclado_ld", "anclado_gancho") or b.get("anidado_" + ext):
            return None
        x = b["x_" + ext]
        a = next((q for q in self.viga.apoyos if q.x_inicio - 1.0e-6 <= x <= q.x_fin + 1.0e-6), None)
        if a is None:
            return None
        prof = x - a.x_inicio if fin else a.x_fin - x
        return (a.indice, prof) if 0.005 < prof < a.dimension_paralela - REC_ANCLAJE_APOYO - TOL_FONDO else None

    def cadenas_bastones(self) -> List[Dict[str, Any]]:
        """
        Por cara y por cara de apoyo, una sola cadena que sale del apoyo y mide cada corte como incremento, con su fila
        para que las cadenas no se pisen. Hacia dentro del apoyo, desde la cara, el anclaje de cada barra que se queda en él
        (bastón o corrida: Ld recto o con gancho). Debe coincidir con ``cadenasBastones`` de engine/bastones.ts.
        """
        salida: List[Dict[str, Any]] = []
        for cara in ("sup", "inf"):
            cortes: Dict[Tuple[int, int], List[Tuple[float, Dict[str, Any]]]] = {}
            for b in self.barras:
                if b["cara"] != cara:
                    continue
                # Anclaje dentro del apoyo: distancia negativa (hacia dentro desde la cara por donde entra la barra)
                for fin in (False, True):
                    q = self._anclaje_dentro(b, fin)
                    if q is not None:
                        cortes.setdefault((q[0], -1 if fin else 1), []).append((-q[1], b))
                if b["tipo"].startswith("CORRIDA"):
                    continue
                izq, der = b.get("apoyo_izq_idx"), b.get("apoyo_der_idx")
                if b["apoyo_idx"] is not None or izq is not None or der is not None:
                    # Cada extremo desde la cara del apoyo de su lado: el del bastón o, en una barra unida o editada que
                    # pasa otros apoyos, el último que cruza hacia ese lado
                    if b["L_izq"]:
                        cortes.setdefault((b["apoyo_idx"] if izq is None else izq, -1), []).append((b["L_izq"], b))
                    if b["L_der"]:
                        cortes.setdefault((b["apoyo_idx"] if der is None else der, 1), []).append((b["L_der"], b))
                    continue
                xm = 0.5 * (b["x_inicio"] + b["x_fin"])
                t = next((q for q in self.viga.tramos if q.x_inicio_global <= xm <= q.x_fin_global), None)
                if t is None:
                    continue
                d0, d1 = b["x_inicio"] - t.x_inicio_global, t.x_fin_global - b["x_fin"]
                # Bastón central: se ubica desde la cara más cercana
                if d0 <= d1:
                    clave = (t.indice, 1)
                    puntos = ([d0] if d0 > 0.005 else []) + [b["x_fin"] - t.x_inicio_global]
                else:
                    clave = (t.indice + 1, -1)
                    puntos = ([d1] if d1 > 0.005 else []) + [t.x_fin_global - b["x_inicio"]]
                cortes.setdefault(clave, []).extend((d, b) for d in puntos)
            # Cadena principal: los cortes hacia el tramo, como incrementos desde la cara, y el anclaje más corto dentro del
            # apoyo; cada anclaje más profundo, medido desde la cara, en su propia fila por fuera (como los planos de detalle)
            cadenas: List[Tuple[int, float, float, float, int, Tuple[int, int], List[Tuple[float, Dict[str, Any]]]]] = []
            for clave, lista in cortes.items():
                i, lado = clave
                ap = self.viga.apoyos[i]
                cara0 = ap.x_fin if lado > 0 else ap.x_inicio
                fuera = sorted((q for q in lista if q[0] > 0.0), key=lambda q: q[0])
                fuera = [q for n, q in enumerate(fuera) if n == 0 or q[0] - fuera[n - 1][0] > 0.005]
                dentro = _anclajes_distintos([q for q in lista if q[0] < 0.0])
                for minimo, ds in [(0, dentro[:1] + fuera)] + [(n + 1, [q]) for n, q in enumerate(dentro[1:])]:
                    xs = [cara0] + [cara0 + lado * d for d, _ in ds]
                    cadenas.append((minimo, min(xs), max(xs), cara0, lado, clave, ds))
            filas: List[List[Tuple[float, float]]] = []
            fila_de: Dict[Tuple[int, int], int] = {}
            for minimo, ini, fin, cara0, lado, clave, ds in sorted(cadenas, key=lambda q: (q[0], q[1])):
                # Primera fila libre (5 cm entre cadenas); un anclaje profundo va por fuera de la cadena de su apoyo
                fila = fila_de.get(clave, 0) + minimo if minimo else 0
                while any(ini < x1 + 0.05 - 1.0e-6 and x0 < fin + 0.05 - 1.0e-6 for x0, x1 in (filas[fila] if fila < len(filas) else [])):
                    fila += 1
                while len(filas) <= fila:
                    filas.append([])
                filas[fila].append((ini, fin))
                if not minimo:
                    fila_de[clave] = fila
                previo = 0.0
                for d, b in ds:
                    # Dentro del apoyo desde la cara; hacia el tramo, desde el corte anterior
                    desde = 0.0 if d < 0.0 else previo
                    # Al centímetro, medio hacia arriba como Math.round de la app (round() de Python redondea al par)
                    xa, xb, valor = cara0 + lado * desde, cara0 + lado * d, math.floor(abs(d - desde) * 100.0 + 0.5) / 100.0
                    salida.append({"x1": _r(min(xa, xb)), "x2": _r(max(xa, xb)), "valor": valor, "texto": f"{valor:.2f}",
                                   "cara": cara, "id_barra": b["id_barra"], "fila": fila, "x_ref": _r(xb), "y_ref": _r(self.y_barra(b))})
                    if d > 0.0:
                        previo = d
        return salida

    def _as_en_x(self, x: float, cara: str) -> Tuple[float, int, float]:
        """(As, n_capas, db máximo) de las barras de una cara presentes en la abscisa global x."""
        As, capas, db = 0.0, 1, 0.0
        for b in self.barras:
            if b["cara"] == cara and b["x_inicio"] - 1e-9 <= x <= b["x_fin"] + 1e-9:
                As += b["area"]
                capas = max(capas, b["capa"])
                db = max(db, TABLA_ACEROS[b["diametro"]]["diam"])
        return As, capas, db

    def curvas_analiticas(self) -> List[Dict[str, Any]]:
        """Por tramo, n puntos de {x_global, Mu_neg, Mu_pos, phiMn_sup, phiMn_inf, Vu, phiVn}."""
        cfg = self.cfg
        salida: List[Dict[str, Any]] = []
        for t in self.viga.tramos:
            est = self.res["tramos"][t.indice]["estribos"]
            curvas = t.curvas_diseno(*curvas_tramo(cfg, t), n_puntos=self.n_puntos)
            x_loc = curvas["x"]
            flex = DisenoFlexion(t.materiales, t.seccion, sistema_estructural="no_sismica" if t.gravedad else cfg.sistema_flexion,
                                 considerar_compresion=cfg.considerar_as_compresion)
            db_est = self._db_estribo(t)
            Av = est["n_ramas"] * TABLA_ACEROS[est["nom_est"]]["area"]
            xs_est = np.asarray(est["x_estribos_local"], dtype=float)
            phi_sup, phi_inf, phi_vn = [], [], []
            hechos: Dict[tuple, Tuple[float, float]] = {}      # ϕMn (sup, inf) de cada juego de barras: pocos por tramo
            for xl in x_loc:
                xg = t.x_inicio_global + xl
                As_s, cap_s, db_s = self._as_en_x(xg, "sup")
                As_i, cap_i, db_i = self._as_en_x(xg, "inf")
                Vc, Vs_max, d_corte, h = est["Vc"], est["Vs_max"], est["d_corte"], t.h
                if t.variable:                       # cartela: la sección de cada punto
                    flex.sec = t.seccion_en(float(xl))
                    h, d_corte = flex.sec.h, min(flex.sec.d_sup, flex.sec.d_inf)
                    Vc, Vs_max = (k * np.sqrt(t.materiales.fc) * flex.sec.b * d_corte / 1000.0 for k in (0.53, 2.1))
                juego = (h, As_s, cap_s, db_s, As_i, cap_i, db_i)
                if juego not in hechos:
                    d_s = DisenoFlexion.peralte_efectivo(h, cfg.metodo_peralte_d, t.seccion.rec_libre, db_est, db_s,
                                                         cap_s, cfg.d_practico_1capa, cfg.d_practico_2capas)
                    d_i = DisenoFlexion.peralte_efectivo(h, cfg.metodo_peralte_d, t.seccion.rec_libre, db_est, db_i,
                                                         cap_i, cfg.d_practico_1capa, cfg.d_practico_2capas)
                    hechos[juego] = (-flex.calcular_phiMn_exacto(As_s, d_s, As_i, h - d_i), flex.calcular_phiMn_exacto(As_i, d_i, As_s, h - d_s))
                phi_sup.append(hechos[juego][0])
                phi_inf.append(hechos[juego][1])
                # Toda la zona de estribos cerrados: Lo y hasta el último estribo a So (sin saltos en ϕVn al pasar 2h)
                fin_conf = max(est["Lo"], 0.05 + est["n_conf"] * est["So"]) if est["Lo"] > 0.0 or est["n_conf"] > 0 else 0.0
                if est["viga_chata"] or xs_est.size < 2:
                    Vs = 0.0
                else:
                    # Con la separación de la zona (So, transición o resto), como la app (capacidad.separacionEstribo):
                    # el hueco que queda al centro no es una resistencia que se diseñó
                    d_cara = min(xl, t.L_n - xl)
                    fin_trans = (0.05 + est["n_conf"] * est["So"] if est["n_conf"] > 0 else 0.05) + est.get("n_trans", 0) * est.get("S_trans", 0.0)
                    s_m = (est["So"] if est["n_conf"] > 0 and d_cara <= fin_conf + 1.0e-4
                           else est["S_trans"] if est.get("n_trans") and d_cara <= fin_trans + 1.0e-4 else est["Snc"])
                    s_cm = max(1.0, s_m * 100.0)
                    Vs = min(Vs_max, Av * t.materiales.fy * d_corte / s_cm / 1000.0)
                phi_vn.append(PHI_CORTE * (Vc + Vs))
            Vmax = t.interpolar(x_loc, "Vmax")
            Vmin = t.interpolar(x_loc, "Vmin")
            salida.append({
                "tramo_idx": t.indice, "n_puntos": int(x_loc.size),
                "x_global": [_r(t.x_inicio_global + x) for x in x_loc],
                "Mu_neg": [_r(-m, 3) for m in curvas["Mneg_dis"]],
                "Mu_pos": [_r(m, 3) for m in curvas["Mpos_dis"]],
                "Mu_max_envolvente": [_r(m, 3) for m in curvas["Mmax_s"]],
                "Mu_min_envolvente": [_r(m, 3) for m in curvas["Mmin_s"]],
                "phiMn_sup": [_r(m, 3) for m in phi_sup],
                "phiMn_inf": [_r(m, 3) for m in phi_inf],
                "Vu": [_r(max(abs(a), abs(b)), 3) for a, b in zip(Vmax, Vmin)],
                "Vu_max": [_r(v, 3) for v in Vmax], "Vu_min": [_r(v, 3) for v in Vmin],
                "Tu_max": [_r(v, 3) for v in t.interpolar(x_loc, "Tmax")],
                "Tu_min": [_r(v, 3) for v in t.interpolar(x_loc, "Tmin")],
                "phiVn": [_r(v, 3) for v in phi_vn],
                "Ve_izq": _r(est["Ve_izq"], 3), "Ve_der": _r(est["Ve_der"], 3), "Vu_diseno": _r(est["Vu_diseno"], 3),
            })
        return salida

    def barras_despiece(self) -> List[Dict[str, Any]]:
        salida: List[Dict[str, Any]] = []
        for b in self.barras:
            cruzados = self.apoyos_cruzados(b)
            salida.append({
                "id_barra": b["id_barra"], "tipo": b["tipo"], "cara": b["cara"], "diametro": b["diametro"],
                "cantidad": b["cantidad"], "capa": b["capa"], "escalon": b["escalon"],
                "nivel_dibujo": self._niveles[b["id_barra"]],
                "geometria_svg": self.geometria_barra(b), "y_real": _r(self.y_barra(b)),
                "x_inicio": b["x_inicio"], "x_fin": b["x_fin"],
                "longitud_total": b["longitud_total"], "rotulo_texto": b["rotulo_texto"],
                "rotulo_cad": b["rotulo_texto"].replace("Ø", "%%C"),
                "cruce_apoyo_idx": b["apoyo_idx"] if b["apoyo_idx"] in cruzados else (cruzados[0] if len(cruzados) == 1 else None),
                "apoyos_cruzados": cruzados, "apoyo_idx": b["apoyo_idx"], "tramo_idx": b["tramo_idx"],
                "L_izq": b["L_izq"], "L_der": b["L_der"], "apoyo_izq_idx": b.get("apoyo_izq_idx"), "apoyo_der_idx": b.get("apoyo_der_idx"),
                "gancho_inicio": b["gancho_inicio"],
                "gancho_fin": b["gancho_fin"], "anclaje_inicio": b["anclaje_inicio"], "anclaje_fin": b["anclaje_fin"],
                "anidado_inicio": bool(b.get("anidado_inicio")), "anidado_fin": bool(b.get("anidado_fin")),
                "area": b["area"], "notas": b["notas"],
                # Barra que el usuario fijó (lápiz mágico): el resto del armado se diseñó alrededor de ella
                "fija": bool(b.get("fija", False)),
            })
        return salida

    def estribos_render(self) -> List[Dict[str, Any]]:
        salida: List[Dict[str, Any]] = []
        for t in self.viga.tramos:
            est = self.res["tramos"][t.indice]["estribos"]
            rec = t.seccion.rec_libre / 100.0
            Lo = est["Lo"]
            salida.append({
                "tramo_idx": t.indice, "x_estribos": est["x_estribos_global"], "n_estribos": est["n_estribos"],
                "y_inferior": _r(self.y_fondo(t) + rec), "y_superior": _r(self.H - rec),
                "diametro": est["nom_est"], "n_ramas": est["n_ramas"], "s1": 0.05, "So": est["So"],
                "n_confinados": est["n_conf"], "Snc": est["Snc"], "Lo": Lo,
                "n_transicion": est.get("n_trans", 0), "S_transicion": est.get("S_trans", 0.0),
                "zonas_confinamiento": [[_r(t.x_inicio_global), _r(t.x_inicio_global + Lo)],
                                        [_r(t.x_fin_global - Lo), _r(t.x_fin_global)]] if Lo > 0 else [],
                "rotulo_texto": est["texto"], "viga_chata": est["viga_chata"],
            })
        return salida

    @staticmethod
    def _posiciones_capa(n: int, x_a: float, x_b: float) -> List[float]:
        if n <= 1:
            return [0.5 * (x_a + x_b)]
        return [x_a + (x_b - x_a) * k / (n - 1) for k in range(n)]

    def _barras_en_seccion(self, t: TramoContinuo, xg: float, cara: str, h_cm: Optional[float] = None) -> List[Dict[str, Any]]:
        """Coordenadas locales de las varillas de una cara en la abscisa global xg."""
        b_m, h_m = t.b / 100.0, (h_cm or t.h) / 100.0
        rec_lat = (t.seccion.rec_libre + self._db_estribo(t)) / 100.0
        presentes = [b for b in self.barras if b["cara"] == cara and b["x_inicio"] - 1e-9 <= xg <= b["x_fin"] + 1e-9]
        corr = self.res["corridas"][cara]
        varillas: List[Dict[str, Any]] = []
        for capa in (1, 2, 3):          # la tercera solo si el usuario la pone (no recomendable)
            paquetes = [b for b in presentes if b["capa"] == capa]
            if not paquetes:
                continue
            paquetes.sort(key=lambda b: not b["tipo"].startswith("CORRIDA"))
            lista: List[Tuple[Dict[str, Any], str]] = [(b, b["diametro"]) for b in paquetes for _ in range(b["cantidad"])]
            n = len(lista)
            db_max = max(TABLA_ACEROS[d]["diam"] for _, d in lista) / 100.0
            xs = self._posiciones_capa(n, rec_lat + db_max / 2.0, b_m - rec_lat - db_max / 2.0)
            n_corr = sum(1 for b, _ in lista if b["tipo"].startswith("CORRIDA"))
            idx_corr = sorted(set(int(round(v)) for v in np.linspace(0, n - 1, n_corr))) if n_corr else []
            idx_otros = [i for i in range(n) if i not in idx_corr]
            asignacion = idx_corr + idx_otros
            for (b, diam), i in zip(lista, asignacion):
                db = TABLA_ACEROS[diam]["diam"]
                rec = self.recubrimiento_capa(t, db, capa, corr["db"])
                y = h_m - rec if cara == "sup" else rec
                varillas.append({"x": _r(xs[i]), "y": _r(y), "r": _r(db / 200.0, 5), "diametro": diam,
                                 "id_barra": b["id_barra"], "tipo": b["tipo"], "capa": capa, "cara": cara})
        return varillas

    def secciones_transversales(self) -> List[Dict[str, Any]]:
        """Tres cortes por tramo (izquierda, centro, derecha) con varillas y estribo cerrado."""
        salida: List[Dict[str, Any]] = []
        contador = 1
        for t in self.viga.tramos:
            tr = self.res["tramos"][t.indice]
            est = tr["estribos"]
            b_m, h_m = t.b / 100.0, t.h / 100.0
            o = (t.seccion.rec_libre + self._db_estribo(t) / 2.0) / 100.0
            # En una cartela, los cortes de los extremos muestran la sección de la cara y la de la punta
            x_lado = 0.05 if t.variable else min(0.30, t.L_n / 8.0)
            cortes = (("izq", x_lado), ("centro", tr["balancin"]["x_Mu_max"] if tr["balancin"]["requiere"] else t.L_n / 2.0),
                      ("der", t.L_n - x_lado))
            piel = est.get("refuerzo_piel") or {}
            for pos, xl in cortes:
                xg = t.x_inicio_global + xl
                h_cm = t.h if not t.variable else t.h_en(xl) if pos == "centro" else t.h_cara(pos)
                h_m = h_cm / 100.0
                varillas = self._barras_en_seccion(t, xg, "sup", h_cm) + self._barras_en_seccion(t, xg, "inf", h_cm)
                if piel.get("requerido") and piel.get("barras_por_cara"):
                    n_p = int(piel["barras_por_cara"])
                    db_p = TABLA_ACEROS[piel["diametro"]]["diam"] / 100.0
                    # En una cartela, a altura fija bajo la cara superior: quedan las que caben en este corte
                    ys = [y for y in (t.h / 100.0 * (k + 1) / (n_p + 1) - (t.h / 100.0 - h_m) for k in range(n_p)) if not t.variable or y > 0.08]
                    for xp in (o + self._db_estribo(t) / 200.0 + db_p / 2.0, b_m - o - self._db_estribo(t) / 200.0 - db_p / 2.0):
                        for yp in ys:
                            varillas.append({"x": _r(xp), "y": _r(yp), "r": _r(db_p / 2.0, 5), "diametro": piel["diametro"],
                                             "id_barra": f"PIEL_TRAMO_{t.indice + 1}", "tipo": "PIEL", "capa": 0,
                                             "cara": "lateral"})
                cuenta: Dict[str, str] = {}
                for cara in ("sup", "inf"):
                    agrup: Dict[str, int] = {}
                    for v in varillas:
                        if v["cara"] == cara:
                            agrup[v["diametro"]] = agrup.get(v["diametro"], 0) + 1
                    cuenta[cara] = " + ".join(f"{n}Ø{d}" for d, n in sorted(agrup.items(), key=lambda it: -TABLA_ACEROS[it[0]]["diam"]))
                salida.append({
                    "id_corte": contador, "label": f"CORTE {contador}-{contador}", "tramo_idx": t.indice,
                    "posicion": pos, "x_local": _r(xl), "x_global": _r(xg), "b": _r(b_m), "h": _r(h_m),
                    "contorno": [[0.0, 0.0], [_r(b_m), 0.0], [_r(b_m), _r(h_m)], [0.0, _r(h_m)]],
                    "estribo": [[_r(o), _r(o)], [_r(b_m - o), _r(o)], [_r(b_m - o), _r(h_m - o)], [_r(o), _r(h_m - o)], [_r(o), _r(o)]],
                    "varillas": varillas, "texto_superior": cuenta["sup"], "texto_inferior": cuenta["inf"],
                    "texto_estribo": est["texto"], "texto_piel": piel.get("texto", "No requerido"),
                })
                contador += 1
        return salida

    def resumen_diseno(self) -> Dict[str, Any]:
        r = self.res
        return {
            "corridas": {c: {k: r["corridas"][c][k] for k in ("texto", "diametro", "cantidad", "area", "As_req")}
                         for c in ("sup", "inf")},
            "bastones_superiores": [{
                "apoyo_idx": n["apoyo_idx"], "label": n["label"], "tipo_apoyo": n["tipo_apoyo"], "modo": n["modo"],
                "piezas": [{"seleccion": p["seleccion"], "n_escalones": p["n_escalones"], "L_izq": p["L_izq"],
                            "L_der": p["L_der"], "L_total": p["L_total"], "barras": p["barras"]} for p in n["piezas"]],
            } for n in r["nudos"]["superior"]],
            "bastones_inferiores": [{
                "apoyo_idx": n["apoyo_idx"], "label": n["label"], "modo": n["modo"],
                "piezas": [{"seleccion": p["seleccion"], "L_izq": p["L_izq"], "L_der": p["L_der"], "L_total": p["L_total"]}
                           for p in n["piezas"]],
            } for n in r["nudos"]["inferior"]],
            "balancines": [{k: t["balancin"].get(k) for k in ("tramo_idx", "requiere", "dominado_por", "rotulo",
                                                               "Mu_centro", "phiMn_corrida")} for t in r["tramos"]],
            "estribos": [{k: t["estribos"][k] for k in ("tramo_idx", "texto", "Ve_izq", "Ve_der", "Vu_diseno",
                                                         "Vs_req", "n_estribos")} for t in r["tramos"]],
            "verificaciones": r["verificaciones"], "resumen_verificaciones": r["resumen_verificaciones"],
            "advertencias": r["advertencias"], "aprobado": r["aprobado"],
        }

    # API pública
    def exportar_a_json(self, incluir_detallado: bool = True) -> Dict[str, Any]:
        """Payload completo listo para el frontend (y para el motor de AutoCAD)."""
        payload: Dict[str, Any] = {
            "version": VERSION_PAYLOAD,
            "viga": {"id_viga": self.viga.id_viga, "nombre": self.viga.nombre, "config": self.cfg.to_dict()},
            "geometria_global": self.geometria_global(),
            "apoyos_render": self.apoyos_render(),
            "tramos_render": self.tramos_render(),
            "cotas": self.cotas(),
            "curvas_analiticas": self.curvas_analiticas(),
            "barras_despiece": self.barras_despiece(),
            "estribos_render": self.estribos_render(),
            "secciones_transversales": self.secciones_transversales(),
            "resumen_diseno": self.resumen_diseno(),
        }
        cortes = self.vigas_de_apoyo()
        if cortes:
            payload["vigas_cruzadas"] = cortes
        if incluir_detallado:
            payload["detallado"] = self.res
        return payload

    @staticmethod
    def guardar(payload: Dict[str, Any], ruta: str) -> str:
        """Escribe el payload en disco (UTF-8, indentado) y retorna la ruta absoluta."""
        ruta_abs = os.path.abspath(ruta)
        os.makedirs(os.path.dirname(ruta_abs) or ".", exist_ok=True)
        with open(ruta_abs, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        return ruta_abs

    @staticmethod
    def validar_estructura(payload: Dict[str, Any], n_puntos: Optional[int] = None) -> List[str]:
        """Valida claves, cantidades y que todas las coordenadas sean numéricas y finitas. Retorna errores."""
        errores: List[str] = []
        for k in CLAVES_PAYLOAD:
            if k not in payload:
                errores.append(f"Falta la clave '{k}'.")
        if errores:
            return errores
        gg = payload["geometria_global"]
        if len(payload["apoyos_render"]) != gg["cantidad_apoyos"]:
            errores.append("apoyos_render no coincide con cantidad_apoyos.")
        if len(payload["tramos_render"]) != gg["cantidad_tramos"]:
            errores.append("tramos_render no coincide con cantidad_tramos.")
        claves_curva = ("x_global", "Mu_neg", "Mu_pos", "phiMn_sup", "phiMn_inf", "Vu", "phiVn")
        for c in payload["curvas_analiticas"]:
            n = n_puntos or c["n_puntos"]
            for k in claves_curva:
                if len(c.get(k, [])) != n:
                    errores.append(f"Curva tramo {c['tramo_idx']}: '{k}' no tiene {n} puntos.")
        claves_barra = ("id_barra", "tipo", "diametro", "cantidad", "capa", "geometria_svg", "longitud_total",
                        "rotulo_texto", "cruce_apoyo_idx")
        ids = set()
        for b in payload["barras_despiece"]:
            for k in claves_barra:
                if k not in b:
                    errores.append(f"Barra {b.get('id_barra')}: falta '{k}'.")
            if b.get("id_barra") in ids:
                errores.append(f"id_barra duplicado: {b.get('id_barra')}.")
            ids.add(b.get("id_barra"))
            if len(b.get("geometria_svg", [])) < 2:
                errores.append(f"Barra {b.get('id_barra')}: geometría con menos de 2 puntos.")
        if len(payload["secciones_transversales"]) != 3 * gg["cantidad_tramos"]:
            errores.append("Se esperaban 3 secciones transversales por tramo.")

        def recorrer(obj: Any, ruta: str) -> None:
            if isinstance(obj, dict):
                for k, v in obj.items():
                    recorrer(v, f"{ruta}.{k}")
            elif isinstance(obj, list):
                for i, v in enumerate(obj):
                    recorrer(v, f"{ruta}[{i}]")
            elif isinstance(obj, float) and not math.isfinite(obj):
                errores.append(f"Valor no finito en {ruta}.")

        recorrer({k: payload[k] for k in CLAVES_PAYLOAD}, "payload")
        return errores
