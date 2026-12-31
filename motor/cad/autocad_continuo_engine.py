# -*- coding: utf-8 -*-
"""
GENERADOR DE PLANOS DE VIGAS CONTINUAS EN AUTOCAD EN VIVO (win32com)
====================================================================
Extiende ``GeneradorPlanoAutoCAD`` (mismas capas normalizadas, estilo ROMANS, cotas nativas con
ticks a 45° y primitivas COM) para dibujar la viga continua multi-tramo completa:

  - Un único punto de inserción interactivo (GetPoint) = fondo de la viga en la cara exterior del
    primer apoyo (x = 0, y = 0 del payload).
  - Elevación corrida de todos los vanos con muñones de columnas y placas intermedias.
  - Acero corrido continuo, bastones pasantes sobre apoyos interiores, bastones extremos con gancho,
    balancines y bastones inferiores, con sus rótulos.
  - Estribos en elevación (HIDDEN) con rótulo de distribución por tramo «1□%%C3/8":1@.05,…» (rotulo_armado), bajo las
    cotas de bastones inferiores; si se montaría sobre el del tramo vecino, una fila más abajo.
  - Cotas horizontales encadenadas: caras de apoyos / luces libres, ejes, total y longitudes de bastones.
  - Cortes transversales típicos a la derecha. Sin marcas de corte, nombres de apoyos, guías de rótulos ni traslapes:
    eso es de la app, no del plano.

Toda la geometría proviene del payload de ``ExportadorJSONVigaContinua`` (única fuente de verdad),
por lo que el plano y el frontend muestran exactamente lo mismo.
"""

from __future__ import annotations

import math
import re

from typing import Any, Dict, List, Optional, Sequence, Tuple

from .autocad_engine import (H_TXT_ACERO, H_TXT_GEN, H_TXT_TITULO, LAY_ACERO, LAY_CONCRETO, LAY_COTAS, LAY_EJE, LAY_TEXTO_GEN, LAY_TITULOS,
                             GeneradorPlanoAutoCAD, formatear_cota, safe_com)
from .fuente import ancho_romans
from .dxf_documento import DocumentoDXF
from .rotulo_armado import ESTRIBO, ancho_rotulo, dibujar_rotulo
from .rotulos import Caja, LineaBarra, RotuloBarra, ubicar_rotulos_barras

Punto = Tuple[float, float, float]
ALA_SECCION, LOSA_SECCION = 0.25, 0.20   # m, alas y losa representativa en los cortes (las mismas de la vista)
SEP_FILAS, SEP_LADO = 0.15, 1.2          # m libres entre vigas de un mismo plano: entre filas y lado a lado
LARGO_GANCHO, SEP_GANCHO = 0.10, 0.016   # m, cada extremo del gancho del estribo y separación entre los dos


def losas_seccion(s: Dict[str, Any]) -> Tuple[float, float]:
    """Espesor de la losa a cada lado de una sección (m; 0 sin ala): el del modelo (agregar_losas) o, si no se conoce, la
    representativa en vigas de piso (h > .20). Donde la losa no es más delgada que la viga (chata) no hay ala. Como
    ``losasSeccion`` de lib/planoVigaElevacion.ts."""
    h = float(s["h"])
    rep = LOSA_SECCION if h > LOSA_SECCION else 0.0
    ti, td = (rep if s.get(k) is None else float(s[k]) for k in ("losa_izq", "losa_der"))
    return (ti if 0.0 < ti < h - 0.005 else 0.0), (td if 0.0 < td < h - 0.005 else 0.0)


def contorno_con_losa(b: float, h: float, ti: float, td: float, ala: float = ALA_SECCION) -> List[Tuple[float, float]]:
    """Contorno de la sección con su losa a cada lado (en T, en L o rectangular), desde la esquina inferior izquierda del
    alma. Como ``contornoConLosa`` de lib/planoVigaElevacion.ts."""
    der = [(b, h - td), (b + ala, h - td), (b + ala, h)] if td else [(b, h)]
    izq = [(-ala, h), (-ala, h - ti), (0.0, h - ti)] if ti else [(0.0, h)]
    return [(0.0, 0.0), (b, 0.0)] + der + izq


def gancho_estribo(x0: float, y_sup: float, r: float, largo: float = LARGO_GANCHO,
                   sep: float = SEP_GANCHO) -> List[Tuple[Tuple[float, float], Tuple[float, float]]]:
    """Los dos extremos del gancho a 135° del estribo: líneas paralelas a 45° que nacen en su esquina redondeada superior
    izquierda (x0, y_sup; radio r) y entran al núcleo. Como ``ganchoEstribo`` de lib/seccionDibujo.ts."""
    c, m = math.sqrt(0.5), min(sep / 2.0, r)
    ini = r - math.sqrt(r * r - m * m) * c          # sobre el arco de la esquina
    salida = []
    for q in (-1, 1):
        dx, dy = ini + q * m * c, ini - q * m * c
        salida.append(((x0 + dx, y_sup - dy), (x0 + dx + largo * c, y_sup - dy - largo * c)))
    return salida


# Solo en el plano: los elementos verticales (columnas/placas) se acortan para que sus límites queden cerca de las
# cotas de bastones (la vista de la app no cambia). Las cotas horizontales y las secciones se corren igual.
RECORTE_APOYO_SUP, RECORTE_APOYO_INF = 0.14, 0.16   # m


SEP_SECCIONES_DERECHA = 0.45 # m de la elevación a la primera sección y entre secciones
FILA_ESTRIBOS, AIRE_ESTRIBOS = 0.09, 0.10   # m entre filas de rótulos de estribos y entre los de dos tramos (app igual)


def fondo_tramo(t: Dict[str, Any], x: float) -> float:
    """Cota del fondo de un tramo (payload, m) en la abscisa x: inclinado en una cartela. App: engine/perfilViga.ts."""
    p = t.get("perfil")
    if not p:
        return float(t["y_fondo"])
    if x <= p[0][0]:
        return float(t["y_tope"]) - p[0][1] / 100.0
    for (x0, h0, _), (x1, h1, _) in zip(p, p[1:]):
        if x <= x1:
            return float(t["y_tope"]) - (h1 if x1 - x0 < 1e-9 else h0 + (h1 - h0) * (x - x0) / (x1 - x0)) / 100.0
    return float(t["y_tope"]) - p[-1][1] / 100.0


def titulo_viga(nombre: str, niveles: Sequence[str] = ()) -> str:
    """«VIGA Eje B (0.30x0.60) (T1)» → «VIGA-B (.30x.60) - TECHO 1° PISO (EJE B)» (con el orden de los niveles, de abajo
    hacia arriba; sin él, «- T1»), como los títulos de los planos de detalle."""
    m = re.match(r"^\s*VIGA\s+(?:Eje\s+)?(\S+)\s*\((\d*\.?\d+)x(\d*\.?\d+)\)\s*\((.+)\)\s*$", nombre or "", re.IGNORECASE)
    if not m:
        return f"%%U{nombre}"
    eje, b, h, nivel = m.groups()
    piso = f"TECHO {list(niveles).index(nivel) + 1}%%d PISO" if nivel in niveles else nivel
    return f"%%UVIGA-{eje} ({formatear_cota(float(b))}x{formatear_cota(float(h))}) - {piso} (EJE {eje})"


def letras_secciones(secciones: List[Dict[str, Any]]) -> Dict[Any, str]:
    """Letra de cada corte: los cortes iguales (sección y armado) comparten letra (A, B, C…)."""
    claves: Dict[tuple, str] = {}
    out: Dict[Any, str] = {}
    for s in secciones:
        k = (round(float(s["b"]), 3), round(float(s["h"]), 3), s.get("texto_superior"), s.get("texto_inferior"), s.get("texto_piel"))
        if k not in claves:
            n = len(claves)
            claves[k] = chr(65 + n) if n < 26 else f"A{n - 25}"
        out[s["id_corte"]] = claves[k]
    return out


def _sin_longitud(rotulo: str) -> str:
    """Rótulo del bastón sin su longitud (``1%%C5/8" L=2.40m`` → ``1%%C5/8"``): el plano no la lleva en texto."""
    return re.sub(r"\s*L\s*=\s*[\d.,]+\s*m", "", rotulo).strip()


class GeneradorPlanoContinuoAutoCAD(GeneradorPlanoAutoCAD):
    """Dibuja en AutoCAD (vía COM) la viga continua completa a partir del payload JSON."""

    def __init__(self, escala: float = 25.0, escala_secciones: float = 1.0,
                 separacion_secciones: float = 0.08, estilos: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(escala=escala, estilos=estilos)
        self.escala_secciones = float(escala_secciones)
        self.separacion_secciones = float(separacion_secciones)
        self.ox = 0.0
        self.oy = 0.0

    # Transformación payload → modelo: a escala real, también las placas de apoyo largas (se dibujan completas)
    def X(self, x: float) -> float:
        return self.ox + float(x)

    def Y(self, y: float) -> float:
        return self.oy + float(y)

    def polilinea(self, puntos: Sequence[Sequence[float]], capa: str) -> None:
        """Dibuja una polilínea abierta como segmentos de línea (coordenadas del payload)."""
        for (x1, y1), (x2, y2) in zip(puntos[:-1], puntos[1:]):
            self.linea(self.X(x1), self.Y(y1), self.X(x2), self.Y(y2), capa)

    # Elevación
    def dibujar_apoyos(self, payload: Dict[str, Any]) -> None:
        """Muñones de columnas/placas abajo de la viga y, si el apoyo sigue al nivel superior, arriba, con líneas de rotura."""
        H = payload["geometria_global"]["altura_maxima"]
        tramos = payload["tramos_render"]
        for ap in payload["apoyos_render"]:
            x0, x1 = ap["x_inicio"], ap["x_fin"]
            # Fondo junto a cada cara: el del tramo que llega por ese lado (tramos de distinto peralte o acartelados)
            f_izq = next((fondo_tramo(t, x0) for t in tramos if abs(t["x_fin"] - x0) < 1e-6), None)
            f_der = next((fondo_tramo(t, x1) for t in tramos if abs(t["x_inicio"] - x1) < 1e-6), None)
            y_fondo = min((f for f in (f_izq, f_der) if f is not None), default=0.0)
            if ap.get("tipo") == "libre":
                # Punta de un voladizo: la viga se cierra en su extremo (con viga de borde, en la cara exterior de esta)
                xe = x0 if ap["apoyo_idx"] == 0 else x1
                self.linea(self.X(xe), self.Y(y_fondo), self.X(xe), self.Y(H), LAY_CONCRETO)
                continue
            if ap.get("tipo") == "viga":
                continue   # viga de apoyo: va cortada con las vigas que cruzan (dibujar_vigas_cruzadas)
            sigue = ap.get("continua_arriba", True)
            y_sup = ap["y_tope"] if sigue else H
            f_izq, f_der = (y_fondo if f is None else f for f in (f_izq, f_der))
            for x, es_cara_ext, y_f in ((x0, ap["apoyo_idx"] == 0, f_izq), (x1, ap["apoyo_idx"] == len(payload["apoyos_render"]) - 1, f_der)):
                if es_cara_ext:
                    self.linea(self.X(x), self.Y(ap["y_base"]), self.X(x), self.Y(y_sup), LAY_CONCRETO)
                else:
                    self.linea(self.X(x), self.Y(ap["y_base"]), self.X(x), self.Y(y_f), LAY_CONCRETO)
                    if sigue:
                        self.linea(self.X(x), self.Y(H), self.X(x), self.Y(y_sup), LAY_CONCRETO)
            w = self.X(x1) - self.X(x0)                  # dibujado (apoyo largo acortado)
            self.linea_rotura_columna(self.X(x0), self.Y(ap["y_base"]), w)
            if sigue:
                self.linea_rotura_columna(self.X(x0), self.Y(y_sup), w)

    def dibujar_concreto_viga(self, payload: Dict[str, Any]) -> None:
        H = payload["geometria_global"]["altura_maxima"]
        # Cara superior: no cruza una columna o placa que sigue arriba (ahí el concreto es del elemento vertical); sí la
        # viga de apoyo, la punta del voladizo y el apoyo del último piso
        tramos = [(t["x_inicio"], t["x_fin"]) for t in payload["tramos_render"]]
        tramos += [(a["x_inicio"], a["x_fin"]) for a in payload["apoyos_render"]
                   if a.get("tipo") in ("viga", "libre") or a.get("continua_arriba") is False]
        for x0, x1 in tramos:
            if x1 > x0 + 1e-6:
                self.linea(self.X(x0), self.Y(H), self.X(x1), self.Y(H), LAY_CONCRETO)
        for t in payload["tramos_render"]:
            if t.get("perfil"):
                self.polilinea([[p[0], float(t["y_tope"]) - p[1] / 100.0] for p in t["perfil"]], LAY_CONCRETO)
            else:
                self.linea(self.X(t["x_inicio"]), self.Y(t["y_fondo"]), self.X(t["x_fin"]), self.Y(t["y_fondo"]), LAY_CONCRETO)

    def dibujar_vigas_cruzadas(self, payload: Dict[str, Any]) -> None:
        """Vigas perpendiculares cortadas por el plano: contorno con achurado, en T si hay losa."""
        H = payload["geometria_global"]["altura_maxima"]
        for c in payload.get("vigas_cruzadas") or []:
            self.achurado_cerrado([(self.X(x), self.Y(H - prof)) for x, prof in c["contorno"]])

    def dibujar_eje_viga(self, payload: Dict[str, Any]) -> None:
        """Eje a media altura de cada tramo, interrumpido por las vigas que cruzan."""
        H = payload["geometria_global"]["altura_maxima"]
        cruces = sorted((min(x for x, _ in c["contorno"]), max(x for x, _ in c["contorno"]))
                        for c in payload.get("vigas_cruzadas") or [])
        for t in payload["tramos_render"]:
            y = lambda q: 0.5 * (H + fondo_tramo(t, q))  # noqa: B023, E731
            x = t["x_inicio"]
            for x0, x1 in cruces:
                if x1 <= t["x_inicio"] or x0 >= t["x_fin"]:
                    continue
                if x0 > x:
                    self.linea(self.X(x), self.Y(y(x)), self.X(x0), self.Y(y(x0)), LAY_EJE, lt_scale=0.40)
                x = max(x, x1)
            if x < t["x_fin"]:
                self.linea(self.X(x), self.Y(y(x)), self.X(t["x_fin"]), self.Y(y(t["x_fin"])), LAY_EJE, lt_scale=0.40)

    def dibujar_barras(self, payload: Dict[str, Any]) -> None:
        """
        Acero longitudinal (polilíneas con ganchos) y sus rótulos, sin guías ni flechas: las corridas llevan su rótulo
        en cada tramo, fuera de la viga; cada bastón, pegado a su propia barra sobre el tramo libre. Los traslapes son
        cálculo de la app: en el plano cada barra va continua, sin piezas ni cota de traslape.
        """
        H = payload["geometria_global"]["altura_maxima"]
        y_fondo = payload["geometria_global"]["y_fondo_min"]
        ocupadas: List[Caja] = []
        lineas: List[LineaBarra] = []
        bastones: List[Tuple[RotuloBarra, str]] = []
        h = H_TXT_ACERO                                                   # rótulos de acero: 3/4 del texto
        for b in payload["barras_despiece"]:
            self.polilinea(b["geometria_svg"], LAY_ACERO)
            es_sup = b["cara"] == "sup"
            y_barra = float(b["geometria_svg"][1 if b.get("gancho_inicio", 0) > 0 else 0][1])
            lineas.append(LineaBarra(b["id_barra"], b["x_inicio"], b["x_fin"], y_barra))
            etiqueta = f"{b['cantidad']}%%C{b['diametro']}"
            ancho = ancho_romans(etiqueta, h) + 0.02                     # el ancho real de ROMANS («%%C» es Ø)
            if b["tipo"].startswith("CORRIDA"):
                for t in payload["tramos_render"]:
                    if b["x_inicio"] <= t["x_inicio"] and b["x_fin"] >= t["x_fin"]:
                        xc = 0.5 * (t["x_inicio"] + t["x_fin"])
                        y_t = H + 0.08 if es_sup else y_fondo - 0.08 - h
                        self.draw_text_compact(etiqueta, self.X(xc), self.Y(y_t), h_text=h)
                        ocupadas.append((xc - ancho / 2, y_t - h / 2, xc + ancho / 2, y_t + h / 2))
                continue
            ap = payload["apoyos_render"][b["apoyo_idx"]] if b.get("apoyo_idx") is not None else None
            if ap is not None:                                            # sobre el tramo y no sobre el apoyo
                rangos = [(a0, a1) for a0, a1 in ((ap["x_fin"], b["x_fin"]), (b["x_inicio"], ap["x_inicio"])) if a1 - a0 > 0.05]
            else:
                rangos = [(b["x_inicio"], b["x_fin"])]
            bastones.append((RotuloBarra(b["id_barra"], tuple(rangos or [(b["x_inicio"], b["x_fin"])]), y_barra, es_sup, ancho, h), etiqueta))
        # Acero de piel: sus líneas son obstáculos y su rótulo se acomoda con los de bastones (ninguno se encima)
        for k, q in enumerate(payload.get("piel_render") or []):
            t = payload["tramos_render"][q["tramo_idx"]]
            for y in q["ys"]:
                lineas.append(LineaBarra(f"PIEL_{k}_{y}", q["x_inicio"], q["x_fin"], y))
            etiqueta = q["texto"].replace("ø", "%%C").replace("Ø", "%%C")
            bastones.append((RotuloBarra(f"PIEL_{k}", ((t["x_inicio"], t["x_fin"]),), q["ys"][-1], False,
                                         ancho_romans(etiqueta, h) + 0.02, h), etiqueta))
        # Estribos de suspensión: rectángulo entrecortado y fino en la capa de ejes (cian) y su rótulo pegado, antes que los
        # de bastones
        for s in payload.get("suspensiones") or []:
            texto = s["texto"].replace("Ø", "%%C")
            refs = [c["x_ref"] for c in payload["cotas"]["bastones"] if c["cara"] == "inf" and c.get("x_ref") is not None]
            (x0, y0, x1, y1), q = self.geometria_suspension(s, H, y_fondo, ancho_romans(texto, h) + 0.02, h, ocupadas, refs)
            for (xa, ya), (xb, yb) in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0))):
                self.linea(self.X(xa), self.Y(ya), self.X(xb), self.Y(yb), LAY_EJE, lt_scale=0.15)
            self.draw_text_compact(texto, self.X(0.5 * (q[0] + q[2])), self.Y(0.5 * (q[1] + q[3])), h_text=h)
            ocupadas.append(q)
        ubicados = ubicar_rotulos_barras([r for r, _ in bastones], lineas, ocupadas)
        for r, etiqueta in bastones:
            u = ubicados.get(r.id)
            if u is None:
                continue
            self.draw_text_compact(etiqueta, self.X(u.x), self.Y(u.y), h_text=h)

    @staticmethod
    def y_rotulo_estribos(payload: Dict[str, Any]) -> float:
        """Línea base de la primera fila de rótulos de estribos (payload): bajo el texto de la última fila de cotas de
        bastones inferiores (fila f: línea en y_fondo − .30 − .12·f, texto debajo), con aire; sin esas cotas, a .32 del
        fondo. App: planoVigaElevacion.yRotuloEstribos."""
        y_fondo = payload["geometria_global"]["y_fondo_min"]
        filas = [c["fila"] for c in payload["cotas"]["bastones"] if c["cara"] == "inf"]
        return y_fondo - 0.32 - (0.13 + 0.12 * max(filas) if filas else 0.0)

    def _texto_estribos(self, e: Dict[str, Any]) -> str:
        """Rótulo de estribos de un tramo; editados: «desde izq.» (solo desde la cara izquierda) y el resto de cantidad
        fija. App: planoVigaElevacion.textoEstribosPlano."""
        s_conf = e["So"] if e["n_confinados"] > 0 else e["Snc"]
        return self.texto_rotulo_estribos(e["diametro"], e["n_confinados"], s_conf, e["Snc"], s1=e["s1"],
                                          suffix="desde izq." if e.get("solo_izquierda") else "c/ext.",
                                          n_trans=e.get("n_transicion", 0) or 0, s_trans=e.get("S_transicion", 0.0) or 0.0,
                                          n_resto=int(e.get("n_resto") or 0))

    def filas_rotulos_estribos(self, payload: Dict[str, Any]) -> List[int]:
        """Fila de cada rótulo de estribos (orden de estribos_render; −1 sin rótulo): centrado en su tramo, baja una fila
        si se montaría sobre el de otro tramo (tramos cortos). App: planoVigaElevacion.filasRotulosEstribos."""
        h, f = self.alturas.get(H_TXT_ACERO, H_TXT_ACERO), self.factor_ancho
        tramos = payload["tramos_render"]
        usadas: List[Tuple[int, float, float]] = []
        filas: List[int] = []
        for e in payload["estribos_render"]:
            if not 0 <= e["tramo_idx"] < len(tramos) or not e["x_estribos"]:
                filas.append(-1)
                continue
            t = tramos[e["tramo_idx"]]
            xc = self.X(0.5 * (t["x_inicio"] + t["x_fin"]))
            w = ancho_rotulo(["1", ESTRIBO, self._texto_estribos(e)], h, f) / 2 + AIRE_ESTRIBOS / 2
            k = 0
            while any(g == k and x0 < xc + w and xc - w < x1 for g, x0, x1 in usadas):
                k += 1
            usadas.append((k, xc - w, xc + w))
            filas.append(k)
        return filas

    @staticmethod
    def geometria_suspension(s: Dict[str, Any], H: float, y_fondo: float, ancho: float, h: float,
                             ocupadas: List[Caja], refs: Sequence[float] = ()) -> Tuple[Tuple[float, float, float, float], Caja]:
        """Estribos de suspensión (E.060 11.5.8): rectángulo que los envuelve (5 cm a los lados; arriba y abajo sobresale
        .06 de la viga, o .01 si cruzaría el rótulo de una corrida) y la caja de su rótulo, pegado debajo o, si chocaría,
        a un lado (payload, m). App: planoVigaElevacion.geometriaSuspension."""
        x0, x1 = min(s["x_estribos"]) - 0.05, max(s["x_estribos"]) + 0.05
        cruza = lambda y: any(a < x1 and x0 < c and b <= y <= d for a, b, c, d in ocupadas)  # noqa: E731
        y1 = H + 0.01 if cruza(H + 0.06) else H + 0.06
        y0 = y_fondo - 0.01 if cruza(y_fondo - 0.06) else y_fondo - 0.06
        caja = lambda xc, yt: (xc - ancho / 2, yt - h / 2, xc + ancho / 2, yt + h / 2)  # noqa: E731
        # Sin encimarse a otro rótulo ni cruzar las líneas de referencia de las cotas de bastones inferiores (refs)
        libre = lambda q: (not any(a < q[2] and q[0] < c and b < q[3] and q[1] < d for a, b, c, d in ocupadas)  # noqa: E731
                           and not any(q[0] - 0.02 < x < q[2] + 0.02 for x in refs))
        xm = 0.5 * (x0 + x1)
        xs = [xm, x1 + 0.03 + ancho / 2, x0 - 0.03 - ancho / 2] + [v for x in refs for v in (x + 0.03 + ancho / 2, x - 0.03 - ancho / 2)]
        pares = sorted(((xc, dy) for dy in (0.0, FILA_ESTRIBOS) for xc in xs), key=lambda q: (abs(q[0] - xm), q[1]))
        opciones = [caja(xc, y0 - 0.03 - h / 2 - dy) for xc, dy in pares]
        q = next((o for o in opciones if libre(o)), opciones[0])
        return (x0, y0, x1, y1), q

    def dibujar_estribos(self, payload: Dict[str, Any]) -> None:
        """Estribos en elevación y el rótulo de cada tramo bajo las cotas de bastones inferiores (una fila más abajo si
        se montaría sobre el del tramo vecino)."""
        y_est = self.y_rotulo_estribos(payload)
        for e, fila in zip(payload["estribos_render"], self.filas_rotulos_estribos(payload)):
            t = payload["tramos_render"][e["tramo_idx"]]
            for x in e["x_estribos"]:            # en una cartela, cada uno con el alto de su sección
                self.linea_estribo(self.X(x), self.Y(e["y_inferior"] + fondo_tramo(t, x) - t["y_fondo"]), self.Y(e["y_superior"]))
            if fila < 0:
                continue
            xc = 0.5 * (t["x_inicio"] + t["x_fin"])
            dibujar_rotulo(self, ["1", ESTRIBO, self._texto_estribos(e)], self.X(xc), self.Y(y_est - FILA_ESTRIBOS * fila),
                           LAY_TEXTO_GEN, H_TXT_ACERO, "centro")
        self.dibujar_estribos_apoyos(payload)
        self.dibujar_piel(payload)
        for s in payload.get("suspensiones") or []:     # estribos de suspensión (su rectángulo va con los rótulos)
            t = payload["tramos_render"][s["tramo_idx"]]
            for x in s["x_estribos"]:
                self.linea_estribo(self.X(x), self.Y(s["y_inferior"] + fondo_tramo(t, x) - t["y_fondo"]), self.Y(s["y_superior"]))

    def dibujar_piel(self, payload: Dict[str, Any]) -> None:
        """Acero de piel de cada tramo (app: lib/pielViga.ts): sus líneas en la capa del acero. Su rótulo lo acomoda
        dibujar_barras junto con los de bastones."""
        for q in payload.get("piel_render") or []:
            for y, (x0, x1) in zip(q["ys"], q.get("rangos") or [(q["x_inicio"], q["x_fin"])] * len(q["ys"])):
                self.polilinea([[x0, y], [x1, y]], LAY_ACERO)

    def dibujar_estribos_apoyos(self, payload: Dict[str, Any]) -> None:
        """Estribos de la viga dentro de las placas de apoyo largas (app: lib/estribosApoyo.ts), con su rótulo en dos
        líneas «1□Ø3/8":1@.05,» / «rto@.25 c/ext.» bajo la viga, centrado en la placa."""
        y_fondo = payload["geometria_global"]["y_fondo_min"]
        for ea in payload.get("estribos_apoyos") or []:
            for x in ea["x_estribos"]:
                self.linea_estribo(self.X(x), self.Y(ea["y_inferior"]), self.Y(ea["y_superior"]))
            ap = payload["apoyos_render"][ea["apoyo_idx"]]
            xc = self.X(0.5 * (float(ap["x_inicio"]) + float(ap["x_fin"])))
            l1, l2 = ea["lineas"]
            y1 = y_fondo - 0.10 - H_TXT_ACERO
            dibujar_rotulo(self, ["1", ESTRIBO, l1.replace("Ø", "%%C")], xc, self.Y(y1), LAY_TEXTO_GEN, H_TXT_ACERO, "centro")
            dibujar_rotulo(self, [l2], xc, self.Y(y1 - FILA_ESTRIBOS), LAY_TEXTO_GEN, H_TXT_ACERO, "centro")

    def dibujar_cotas(self, payload: Dict[str, Any]) -> None:
        """Cadenas de cotas nativas con ticks a 45°."""
        H = payload["geometria_global"]["altura_maxima"]
        y_fondo = payload["geometria_global"]["y_fondo_min"]
        ap0 = payload["apoyos_render"][0]
        y_base, y_tope = ap0["y_base"], ap0["y_tope"]
        cot = payload["cotas"]
        # Una sola fila arriba, como los planos de detalle: ancho de cada apoyo y luz libre de cada tramo
        for c in cot["caras"]:
            self.cota_lineal_cad(self.X(c["x1"]), self.Y(y_tope), self.X(c["x2"]), self.Y(y_tope),
                                 self.Y(y_tope + 0.20), texto_override=formatear_cota(c["valor"]))
        del y_base
        # Cadenas de bastones desde la cara del apoyo, con una línea de referencia hasta el extremo de cada barra
        for c in cot["bastones"]:
            if c["cara"] == "sup":
                y_c = H + 0.30 + 0.12 * c["fila"]
                self.cota_lineal_cad(self.X(c["x1"]), self.Y(H), self.X(c["x2"]), self.Y(H), self.Y(y_c),
                                     texto_override=formatear_cota(c["valor"]))
            else:
                y_c = y_fondo - 0.30 - 0.12 * c["fila"]
                self.cota_lineal_cad(self.X(c["x1"]), self.Y(y_fondo), self.X(c["x2"]), self.Y(y_fondo), self.Y(y_c),
                                     texto_override=formatear_cota(c["valor"]), text_below=True)
            self.linea(self.X(c["x_ref"]), self.Y(c["y_ref"]), self.X(c["x_ref"]), self.Y(y_c), LAY_COTAS, lt="HIDDEN", lt_scale=0.15)

    # Secciones transversales
    def dibujar_secciones(self, payload: Dict[str, Any], x_desde: float, x_rango: Optional[Tuple[float, float]] = None) -> float:
        """Las secciones distintas en fila a la derecha de la elevación (desde ``x_desde``, en el modelo), con su cara
        superior a la altura de la de la viga y la losa que llega a ella; ``x_rango``: solo los cortes de ese tramo.
        Devuelve el borde derecho de la última."""
        e = self.escala_secciones
        H = payload["geometria_global"]["altura_maxima"]
        letras = letras_secciones(payload["secciones_transversales"])
        vistas: set = set()
        x_izq = x_desde
        for s in payload["secciones_transversales"]:
            letra = letras[s["id_corte"]]
            if letra in vistas or (x_rango and not x_rango[0] <= float(s["x_global"]) <= x_rango[1]):
                continue                                  # sección repetida (o de otro tramo): solo su marca de corte
            vistas.add(letra)
            ti, td = losas_seccion(s)
            # Espesor de la losa del modelo acotado por fuera de su ala (la izquierda; en una L hacia la derecha, la derecha)
            cota_losa = -1 if ti and s.get("losa_izq") is not None else 1 if td and s.get("losa_der") is not None else 0
            x_org_m = x_izq + (ALA_SECCION + (0.22 if cota_losa < 0 else 0.10)) * e    # modelo: el alma, con el ala izquierda
            y_org_m = self.Y(H) - s["h"] * e

            def P(px: float, py: float, x0: float = x_org_m, y0: float = y_org_m) -> Tuple[float, float]:
                return x0 + px * e, y0 + py * e

            b_s, h_s = s["b"], s["h"]
            contorno = contorno_con_losa(b_s, h_s, ti, td) if (ti or td) else s["contorno"]
            self.polilinea_cerrada([P(x, y) for x, y in contorno], LAY_CONCRETO)
            for x, t in ((0.0, ti), (b_s, td)):            # el alma continúa dentro de la losa
                if t:
                    (a, b), (c, d) = P(x, h_s), P(x, h_s - t)
                    self.linea(a, b, c, d, LAY_CONCRETO, lt="HIDDEN", lt_scale=0.15)
            # Estribo redondeado, con sus esquinas concéntricas a las barras de esquina
            xs_e, ys_e = [q[0] for q in s["estribo"]], [q[1] for q in s["estribo"]]
            ex0, ex1, ey0, ey1 = min(xs_e), max(xs_e), min(ys_e), max(ys_e)
            barras = [v for v in s["varillas"] if v.get("cara") != "lateral"]
            r = max(0.005, min((v["x"] for v in barras), default=ex0 + 0.01) - ex0)
            self.polilinea_cerrada([P(ex0 + r, ey0), P(ex1 - r, ey0), P(ex1, ey0 + r), P(ex1, ey1 - r),
                                    P(ex1 - r, ey1), P(ex0 + r, ey1), P(ex0, ey1 - r), P(ex0, ey0 + r)],
                                   LAY_ACERO, arcos=(1, 3, 5, 7))
            for ini, fin in gancho_estribo(ex0, ey1, r):
                (a, b), (c, d) = P(*ini), P(*fin)
                self.linea(a, b, c, d, LAY_ACERO)
            for v in s["varillas"]:
                cx, cy = P(v["x"], v["y"])
                self.circulo_cad(cx, cy, max(0.006, v["r"] * e), LAY_ACERO)
            xa, ya = P(0.0, 0.0)
            xb, yb = P(b_s, h_s)
            # Cotas medidas sobre la geometría real (sin escala), con el mismo estilo que las secciones de columnas
            x_cota = P(b_s + (ALA_SECCION if td else 0.0), 0.0)[0] + 0.12
            self.cotas_seccion(xa, ya, xb - xa, yb - ya, x_cota)
            if cota_losa < 0:
                self.cota_vertical_cad(P(0.0, h_s - ti)[1], yb, P(-ALA_SECCION, 0.0)[0] - 0.12, x_obj=P(-ALA_SECCION, 0.0)[0],
                                       texto_override=formatear_cota(ti))
            elif cota_losa > 0:
                self.cota_vertical_cad(P(0.0, h_s - td)[1], yb, x_cota + 0.12, x_obj=P(b_s + ALA_SECCION, 0.0)[0],
                                       texto_override=formatear_cota(td), text_right=True)
            xc = 0.5 * (xa + xb)
            self.draw_text_compact(f"%%USECCIÓN-{letra}", xc, ya - 0.25, lay=LAY_TITULOS, h_text=H_TXT_GEN * 1.4)
            x_izq = P(b_s + ALA_SECCION, 0.0)[0] + (0.42 if cota_losa > 0 else 0.30) + SEP_SECCIONES_DERECHA
        return x_izq - SEP_SECCIONES_DERECHA

    def linea_rotura_vertical(self, x: float, y0: float, y1: float) -> None:
        """Línea de corte vertical con su quiebre al medio, como la rotura de las columnas."""
        ym, d = (y0 + y1) / 2.0, 0.04
        pts = [(x, y0), (x, ym - d), (x - d, ym - d / 2), (x + d, ym + d / 2), (x, ym + d), (x, y1)]
        for (a, b), (c, e) in zip(pts[:-1], pts[1:]):
            self.linea(a, b, c, e, LAY_CONCRETO)

    # API principal
    def dibujar_plano_continuo(self, payload: Dict[str, Any], punto: Optional[Punto] = None,
                               conectar: bool = True) -> Dict[str, Any]:
        """
        Plano completo de la viga continua.

        Con ``conectar=True`` (AutoCAD en vivo) pide el clic, arma el plano en un DXF en memoria con origen en ese punto y
        lo importa de una sola vez (``insertar_plano``). Con ``conectar=False`` dibuja en el documento ya inyectado
        (``usar_documento``) en ``punto``.
        """
        if conectar:
            estado = self.insertar_plano(lambda x, y: self._dibujar(payload, x, y), punto,
                                         "Seleccione el punto de inserción de la viga continua (fondo, cara exterior):")
            return estado if estado.get("generado") else {**estado, "entidades_creadas": 0}
        if punto is None:
            punto = self.pedir_punto("Seleccione el punto de inserción de la viga continua (fondo, cara exterior):")
        if punto is None:   # Esc en AutoCAD: no se dibuja en el origen (0, 0, 0) sobre lo que haya en el dibujo
            return {"generado": False, "cancelado": True, "entidades_creadas": 0, "mensaje": "Operación cancelada por el usuario."}
        return self._dibujar(payload, float(punto[0]), float(punto[1]))

    def dibujar_planos_continuos(self, payloads: Sequence[Dict[str, Any]], punto: Optional[Punto] = None) -> Dict[str, Any]:
        """
        Varias vigas (todos los ejes) en una sola acción: un solo clic, un solo DXF en memoria y una sola importación.
        Las vigas van en filas hacia abajo desde el punto (las cortas lado a lado).
        """
        def dibujar(x: float, y: float) -> Dict[str, Any]:
            return self._dibujar_varias(payloads, x, y)
        estado = self.insertar_plano(dibujar, punto, f"Seleccione el punto de inserción de las {len(payloads)} vigas (esquina superior izquierda):")
        return estado if estado.get("generado") else {**estado, "vigas": 0}

    def _medidas_dibujo(self, pl: Dict[str, Any]) -> Tuple[float, float, float]:
        """(ancho, alto sobre el origen, alto bajo el origen) del dibujo de una viga, en m del modelo."""
        pl = self._recortar_apoyos(pl)
        aps = pl["apoyos_render"]
        ox, self.ox = self.ox, 0.0
        largo = self.X(pl["geometria_global"]["largo_total"])
        self.ox = ox
        n_sec = len(set(letras_secciones(pl["secciones_transversales"]).values()))
        b_sec = max((s["b"] for s in pl["secciones_transversales"]), default=0.3) * self.escala_secciones
        ancho = largo + SEP_SECCIONES_DERECHA + n_sec * (b_sec + 2 * ALA_SECCION * self.escala_secciones + 0.40 + SEP_SECCIONES_DERECHA)
        arriba = max(float(a["y_tope"]) for a in aps) + 0.45
        abajo = -(self.y_titulo(pl) - 0.30)
        return ancho, arriba, abajo

    def _dibujar_varias(self, payloads: Sequence[Dict[str, Any]], x: float, y: float) -> Dict[str, Any]:
        """Vigas en filas hacia abajo, con SEP_FILAS libre entre filas: las cortas van lado a lado mientras quepan
        en el ancho de la más larga, separadas por una línea vertical, como los planos de detalle."""
        medidas = [self._medidas_dibujo(pl) for pl in payloads]
        ancho_max = max((m[0] for m in medidas), default=0.0)
        filas: List[List[int]] = []
        for k, (w, _, _) in enumerate(medidas):
            if filas and sum(medidas[i][0] + SEP_LADO for i in filas[-1]) + w <= ancho_max + 1e-6:
                filas[-1].append(k)
            else:
                filas.append([k])
        n, yi = 0, y
        for fila in filas:
            arriba = max(medidas[k][1] for k in fila)
            abajo = max(medidas[k][2] for k in fila)
            xi = x
            for j, k in enumerate(fila):
                if j:                                       # línea que separa las vigas de una fila
                    self.linea(xi - SEP_LADO / 2, yi, xi - SEP_LADO / 2, yi - arriba - abajo, LAY_TEXTO_GEN)
                n += int(self._dibujar(payloads[k], xi, yi - arriba)["entidades_creadas"])
                xi += medidas[k][0] + SEP_LADO
            yi -= arriba + abajo + SEP_FILAS
        return {"generado": True, "vigas": len(payloads), "filas": len(filas), "entidades_dibujadas": n}

    def generar_dxf_varias(self, payloads: Sequence[Dict[str, Any]]) -> DocumentoDXF:
        dxf = self.nuevo_dxf()
        self._dibujar_varias(payloads, 0.0, 0.0)
        return dxf

    def generar_dxf(self, payload: Dict[str, Any]) -> DocumentoDXF:
        """Plano completo en un DXF en memoria, con origen en el fondo de la cara exterior del primer apoyo."""
        dxf = self.nuevo_dxf()
        self._dibujar(payload, 0.0, 0.0)
        return dxf

    @staticmethod
    def _recortar_apoyos(payload: Dict[str, Any]) -> Dict[str, Any]:
        """Copia del payload con los elementos verticales más bajos: tope menos RECORTE_APOYO_SUP y base más
        RECORTE_APOYO_INF. Quedan siempre fuera de la viga (tope sobre H, base bajo el fondo)."""
        H = payload["geometria_global"]["altura_maxima"]
        y_fondo = payload["geometria_global"]["y_fondo_min"]
        apoyos = []
        for ap in payload["apoyos_render"]:
            ap = dict(ap)
            ap["y_tope"] = round(max(ap["y_tope"] - RECORTE_APOYO_SUP, H + 0.20), 4)
            ap["y_base"] = round(min(ap["y_base"] + RECORTE_APOYO_INF, y_fondo - 0.20), 4)
            apoyos.append(ap)
        return {**payload, "apoyos_render": apoyos}

    def _dibujar(self, payload: Dict[str, Any], ox: float, oy: float) -> Dict[str, Any]:
        """Dibuja todo el plano en el documento actual con el origen del payload en (ox, oy)."""
        payload = self._recortar_apoyos(payload)
        self.ox, self.oy = ox, oy
        n0 = int(safe_com(lambda: self.ms.Count, 0) or 0)
        n_msp = len(self.doc.msp) if hasattr(self.doc, "msp") else 0
        tramo = payload.get("tramo_plano")             # solo ese tramo: entre los centros de sus apoyos
        aps = payload["apoyos_render"]
        corte = (float(aps[tramo]["eje_x"]), float(aps[tramo + 1]["eje_x"])) if tramo is not None and 0 <= tramo < len(aps) - 1 else None
        x_tit = corte[0] if corte else 0.0

        gg = payload["geometria_global"]
        self.dibujar_apoyos(payload)
        self.dibujar_concreto_viga(payload)
        self.dibujar_vigas_cruzadas(payload)
        self.dibujar_eje_viga(payload)
        self.dibujar_barras(payload)
        self.dibujar_estribos(payload)
        self.dibujar_cotas(payload)
        if corte and hasattr(self.doc, "recortar_x"):
            self.doc.recortar_x(self.X(corte[0]), self.X(corte[1]), n_msp)   # el título y las secciones van después
            for xc in corte:                                # línea de corte en cada borde
                self.linea_rotura_vertical(self.X(xc), self.Y(gg["y_fondo_min"] - 0.15), self.Y(gg["altura_maxima"] + 0.15))
        # Secciones a la derecha y título abajo a la izquierda, bajo los rótulos de estribos y los apoyos
        x_fin = self.X(corte[1] if corte else gg["largo_total"])
        borde = self.dibujar_secciones(payload, x_fin + SEP_SECCIONES_DERECHA, corte)
        y_tit = self.y_titulo(payload)
        self.draw_text_compact(titulo_viga(payload["viga"]["nombre"], payload.get("niveles_edificio") or ())
                               + (f" - TRAMO {tramo + 1}" if corte else ""), self.X(x_tit), self.Y(y_tit),
                               lay=LAY_TITULOS, h_text=H_TXT_TITULO, align="left")
        self.draw_text_compact(f"ESC.=1/{int(round(self.escala))}", self.X(x_tit), self.Y(y_tit - 0.14), lay=LAY_TEXTO_GEN, align="left")
        safe_com(lambda: self.doc.Regen(1))

        n1 = int(safe_com(lambda: self.ms.Count, 0) or 0)
        return {"generado": True, "punto_insercion": [self.ox, self.oy], "entidades_creadas": n1 - n0,
                "largo_total": gg["largo_total"], "n_secciones": len(payload["secciones_transversales"]),
                "ancho_dibujo": round(borde - self.ox, 3)}

    def y_titulo(self, payload: Dict[str, Any]) -> float:
        """Línea base del título (payload): bajo la fila más baja de rótulos de estribos y bajo la base de los apoyos."""
        y_est = self.y_rotulo_estribos(payload) - FILA_ESTRIBOS * max([0, *self.filas_rotulos_estribos(payload)])
        y_base = min(float(a["y_base"]) for a in payload["apoyos_render"])
        return min(y_est, y_base) - 0.30


def dibujar_plano_continuo(payload: Dict[str, Any], punto: Optional[Punto] = None,
                           escala_secciones: float = 1.0) -> Dict[str, Any]:
    """Atajo: conecta con AutoCAD activo, pide el punto (si no se da) y dibuja el plano continuo."""
    gen = GeneradorPlanoContinuoAutoCAD(escala_secciones=escala_secciones)
    return gen.dibujar_plano_continuo(payload, punto=punto)
