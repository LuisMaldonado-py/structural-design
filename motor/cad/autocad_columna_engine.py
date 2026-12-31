# -*- coding: utf-8 -*-
"""
Plano de columnas en AutoCAD (COM, en vivo) con las capas y estilos del diálogo «Exportar a AutoCAD».

Cuadro de columnas (``cuadro.dibujar_cuadro``), desde un único punto de inserción: fila NIVEL abajo con los nombres
(C-1, C-2…), una fila por grupo de pisos seguidos con el mismo armado (pisos superiores arriba) y el f'c en vertical.
En cada celda, como los planos de detalle:
- sección transversal armada (concreto, estribos y grapas, barras del color de su diámetro) con cotas b × h,
- debajo: «•12Ø5/8"», «3▢+1◁ Ø3/8": 1@.05; 8@.10; R@.20 c/e» y «r = 4 cm».
Nada más: sin D/C ni despiece. La vista en elevación (``dibujar_alzado_columna``) queda disponible pero no se
dibuja por ahora.

Hereda las primitivas de ``GeneradorPlanoAutoCAD`` (capas oficiales, ROMANS, cotas nativas), de modo que el
estilo es idéntico al plano de vigas.
"""

from __future__ import annotations

import json
import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .cuadro import (Celda, agrupar_pisos, ancho_rotulo_acero, ancho_rotulo_estribos, dibujar_cuadro,
                     rotulo_acero, rotulo_estribos)
from .autocad_engine import (H_TXT_ACERO, H_TXT_GEN, H_TXT_TITULO, LAY_ACERO, LAY_CONCRETO, LAY_COTAS, LAY_ESTRIBOS,
                             LAY_TEXTO_GEN, LAY_TITULOS, GeneradorPlanoAutoCAD)
from .fuente import ancho_romans
from .dxf_documento import DocumentoDXF

Punto = Tuple[float, float, float]

H_TITULO_COLUMNA = H_TXT_TITULO   # altura del nombre de la columna


class GeneradorPlanoColumnasAutoCAD(GeneradorPlanoAutoCAD):
    """Cuadro de columnas: una sección ampliada por columna, con su nombre, acero y estribos."""

    def __init__(self, escala: float = 25.0, escala_secciones: float = 1.0, separacion: float = 1.20,
                 estilos: Optional[Dict[str, Any]] = None, niveles: Optional[Sequence[str]] = None) -> None:
        super().__init__(escala=escala, estilos=estilos)
        self.escala_secciones = float(escala_secciones)
        self.separacion = float(separacion)                  # holgura entre columnas, en m
        self.niveles: List[str] = list(niveles or [])         # de abajo hacia arriba: orden de las filas del cuadro

    # ------------------------------------------------------------------
    def _polilinea(self, pts: Sequence[Tuple[float, float]], capa: str, cerrada: bool = False) -> None:
        """Contorno de la sección y estribos como una sola polilínea cada uno."""
        if cerrada and len(pts) > 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 1e-9:
            pts = list(pts[:-1])
        self.polilinea(list(pts), capa, cerrada=cerrada and len(pts) > 2)

    def dibujar_seccion_columna(self, r: Dict[str, Any], x0: float, y0: float) -> Tuple[float, float]:
        """Sección con su esquina inferior izquierda en (x0, y0). Devuelve (ancho, alto) dibujados (m)."""
        s, k = r["seccion"], self.escala_secciones / 100.0          # cm → m (escala 1.0: medidas reales)
        cx0, cy0, cx1, cy1 = s["caja"]
        P = lambda x, y: (x0 + (x - cx0) * k, y0 + (y - cy0) * k)   # noqa: E731
        if s["circular"]:
            c = P(0.0, 0.0)
            self.activar_capa(LAY_CONCRETO)
            circ = self.ms.AddCircle(self._pt(c), s["D"] / 2 * k) if self.ms is not None else None
            if circ is not None:
                circ.Layer = self._c(LAY_CONCRETO)
        else:
            self._polilinea([P(x, y) for x, y in s["contorno"]], LAY_CONCRETO, cerrada=True)
        for p in s["piezas"]:
            self._polilinea([P(x, y) for x, y in p["puntos"]], LAY_ACERO, cerrada=False)
        for b in s["barras"]:
            bx, by = P(b["x"], b["y"])
            self.circulo_cad(bx, by, max(0.006, b["db"] / 2 * k), LAY_ACERO)
        ancho, alto = (cx1 - cx0) * k, (cy1 - cy0) * k
        if not s["circular"]:
            self.cotas_seccion(x0, y0, ancho, alto, x0 + ancho + 0.12)     # b y h: las mismas cotas que los cortes de viga
        return ancho, alto

    def dibujar_alzado_columna(self, r: Dict[str, Any], x0: float, y0: float) -> float:
        """Alzado de la altura libre (escala real del plano) con estribos y cotas Lo. Devuelve el ancho dibujado."""
        c = r["confinamiento"]
        cx0, _, cx1, _ = r["seccion"]["caja"]
        b, H, Hn = (cx1 - cx0) / 100.0, float(r["hn"]), float(r["h_viga"])
        # columna y viga superior (líneas de concreto); barras longitudinales extremas
        self.rectangulo(x0, y0, b, H, LAY_CONCRETO)
        self.rectangulo(x0 - 0.30, y0 + H, b + 0.60, Hn, LAY_CONCRETO)
        for xb in (x0 + 0.05, x0 + b - 0.05):
            self.linea(xb, y0 - 0.10, xb, y0 + H + Hn - 0.05, LAY_ACERO)
        for z in c["posiciones"]:
            self.linea(x0 + 0.03, y0 + z / 100.0, x0 + b - 0.03, y0 + z / 100.0, LAY_ESTRIBOS, lt="Continuous")
        for z in c["posiciones_nudo"]:
            self.linea(x0 + 0.03, y0 + H + z / 100.0, x0 + b - 0.03, y0 + H + z / 100.0, LAY_ESTRIBOS)
        Lo = c["Lo"] / 100.0
        xc = x0 + b + 0.15
        self.cota_vertical_cad(y0, y0 + Lo, xc, x_obj=x0 + b, texto_override=f"Lo={Lo:.2f}")
        self.cota_vertical_cad(y0 + H - Lo, y0 + H, xc, x_obj=x0 + b, texto_override=f"Lo={Lo:.2f}")
        self.cota_vertical_cad(y0, y0 + H, x0 - 0.18, x_obj=x0, texto_override=f"hn={H:.2f}")
        if c.get("empalme"):
            e0, e1 = c["empalme"]
            self.cota_vertical_cad(y0 + e0 / 100.0, y0 + e1 / 100.0, xc + 0.25, x_obj=x0 + b,
                                   texto_override=f"EMP.{(e1 - e0) / 100:.2f}")
        return b + 0.55

    # Bloque de una columna (m). De arriba abajo: nombre, designación + acero y estribos, centrados sobre la sección y
    # con la misma distancia entre líneas; luego la sección con sus cotas.
    _INTERLINEA = 0.085            # entre las baselines de los textos (≈ 1.9 alturas de texto: renglones juntos)
    _SEP_TEXTO_SECCION = 0.30      # de la sección a la baseline del último texto
    _MARGEN_COTA_ABAJO = 0.40      # cota de b y su texto
    _COTA_ABAJO_CELDA = 0.24       # cota de b y su texto, sin holgura (la celda ya tiene la suya)
    _MARGEN_LADO = 0.55            # cota vertical y su texto, a cada lado (para que la sección quede centrada)

    def _textos(self, r: Dict[str, Any]) -> Tuple[str, str, str]:
        s = r["seccion"]
        return (f"COLUMNA {r['label']} ({r['nivel']})", f"{s['designacion']}  {s['texto_acero']}", r["confinamiento"]["texto"])

    def _medidas(self, r: Dict[str, Any]) -> Tuple[float, float, float]:
        """(ancho de la sección, alto de la sección, ancho del texto más largo), en m del plano."""
        cx0, cy0, cx1, cy1 = r["seccion"]["caja"]
        k = self.escala_secciones / 100.0
        titulo, acero, estribos = self._textos(r)
        ancho_txt = max(ancho_romans(titulo, H_TXT_TITULO), ancho_romans(acero, H_TXT_ACERO), ancho_romans(estribos, H_TXT_ACERO))
        return (cx1 - cx0) * k, (cy1 - cy0) * k, ancho_txt

    def dibujar_columna(self, r: Dict[str, Any], xc: float, y_cima: float, titulo: bool = True) -> None:
        """Una columna con el centro de su sección en ``xc`` y la parte superior de la sección en ``y_cima``; en el
        cuadro va sin título (su nombre está en la fila NIVEL y sus pisos en la fila)."""
        ancho_sec, alto_sec, _ = self._medidas(r)
        self.dibujar_seccion_columna(r, xc - ancho_sec / 2.0, y_cima - alto_sec)
        nombre, acero, estribos = self._textos(r)
        y3 = y_cima + self._SEP_TEXTO_SECCION                      # estribos
        self.draw_text_compact(estribos, xc, y3, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
        self.draw_text_compact(acero, xc, y3 + self._INTERLINEA, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
        if titulo:
            # El título, más alto, con su propio aire sobre el renglón del acero
            self.draw_text_compact(nombre, xc, y3 + self._INTERLINEA + 0.15, LAY_TITULOS, h_text=H_TITULO_COLUMNA, align="center")

    def dibujar_plano_columnas(self, resultados: List[Dict[str, Any]], punto: Optional[Punto] = None,
                               conectar: bool = True) -> Dict[str, Any]:
        """Con ``conectar=True`` pide el clic en AutoCAD, arma el cuadro en un DXF en memoria con origen en ese punto y lo
        importa de una vez (``insertar_plano``); con ``conectar=False`` dibuja en el documento ya inyectado
        (``usar_documento``) en ``punto``."""
        if conectar:
            estado = self.insertar_plano(lambda x, y: self._dibujar(resultados, x, y), punto,
                                         "Seleccione el punto de inserción del cuadro de columnas:")
            return estado if estado.get("generado") else {**estado, "columnas": 0}
        if punto is None:
            punto = self.pedir_punto("Seleccione el punto de inserción del cuadro de columnas:")
        if punto is None:   # Esc en AutoCAD: no se dibuja en el origen (0, 0, 0) sobre lo que haya en el dibujo
            return {"generado": False, "cancelado": True, "columnas": 0, "mensaje": "Operación cancelada por el usuario."}
        return self._dibujar(resultados, float(punto[0]), float(punto[1]))

    def generar_dxf(self, resultados: List[Dict[str, Any]]) -> DocumentoDXF:
        """Cuadro de columnas en un DXF en memoria, con origen en (0, 0)."""
        dxf = self.nuevo_dxf()
        self._dibujar(resultados, 0.0, 0.0)
        return dxf

    @staticmethod
    def _juego(r: Dict[str, Any]) -> Tuple[int, int]:
        """Estribos cerrados y grapas de un juego."""
        piezas = r["seccion"]["piezas"]
        grapas = sum(1 for p in piezas if p["tipo"] == "G")
        return len(piezas) - grapas, grapas

    def celda(self, r: Dict[str, Any]) -> Celda:
        """La columna como celda del cuadro: la sección con sus cotas y, debajo, el acero y los estribos."""
        ancho_sec, alto_sec, _ = self._medidas(r)
        s, conf = r["seccion"], r["confinamiento"]
        n_est, n_grap = self._juego(r)
        h, f = self.alturas.get(H_TXT_ACERO, H_TXT_ACERO), self.factor_ancho    # los del estilo: lo que de verdad ocupa
        ancho_txt = max(ancho_rotulo_acero(s["texto_acero"], h, f), ancho_rotulo_estribos(n_est, n_grap, conf["texto"], h, f))
        alto = alto_sec + self._COTA_ABAJO_CELDA + 0.10 + self._INTERLINEA + H_TXT_ACERO
        firma = (s["designacion"], s["texto_acero"], conf["texto"], tuple(round(float(v), 1) for v in s["caja"]))
        if s.get("tipo") == "P":     # sección no típica: igual caja y cantidad de barras no es la misma sección
            firma += (json.dumps([s["contorno"], [[b["x"], b["y"], b["d"]] for b in s["barras"]], [p["puntos"] for p in s["piezas"]]]),)

        def dibujar(xc: float, yc: float) -> None:
            y_top = yc + alto / 2
            self.dibujar_seccion_columna(r, xc - ancho_sec / 2.0, y_top - alto_sec)
            y = y_top - alto_sec - self._COTA_ABAJO_CELDA - 0.10 - H_TXT_ACERO / 2
            rotulo_acero(self, s["texto_acero"], xc, y)
            rotulo_estribos(self, n_est, n_grap, conf["texto"], xc, y - self._INTERLINEA)

        return Celda(ancho=max(ancho_sec + 2 * self._MARGEN_LADO, ancho_txt), alto=alto, firma=firma, dibujar=dibujar)

    def _dibujar(self, resultados: List[Dict[str, Any]], x0: float, y0: float) -> Dict[str, Any]:
        """Cuadro de columnas con su esquina superior izquierda en (x0, y0). Los niveles van de abajo hacia arriba
        según ``self.niveles`` (o en el orden en que llegan las columnas)."""
        if not resultados:
            return {"generado": True, "columnas": 0, "ancho": 0.0}
        orden = list(self.niveles) + [r["nivel"] for r in resultados if r["nivel"] not in self.niveles]
        celdas: Dict[str, Dict[str, Celda]] = {}
        fc: Dict[str, float] = {}
        for r in resultados:
            celdas.setdefault(r["nivel"], {})[r["label"]] = self.celda(r)
            fc.setdefault(r["nivel"], float(r.get("fc") or 0.0))
        filas = agrupar_pisos(list(dict.fromkeys(orden)), celdas, fc)
        out = dibujar_cuadro(self, "CUADRO DE COLUMNAS", filas, x0, y0, niveles=[n for n in orden if n in self.niveles])
        return {"generado": True, "columnas": len(resultados), **out}

    def _pt(self, p: Tuple[float, float]) -> Any:
        from .autocad_engine import pt3d
        return pt3d(p[0], p[1])


def generar_plano_columnas(resultados: List[Dict[str, Any]], estilos: Optional[Dict[str, Any]] = None,
                           punto: Optional[Punto] = None, niveles: Optional[Sequence[str]] = None) -> Dict[str, Any]:
    """Dibuja el cuadro de columnas en el AutoCAD activo. Nunca lanza excepción: retorna el estado."""
    try:
        gen = GeneradorPlanoColumnasAutoCAD(estilos=estilos, niveles=niveles)
        estado = gen.dibujar_plano_columnas(resultados, punto=punto)
        if not estado.get("generado"):
            return estado
        estado["mensaje"] = f"Cuadro de {len(resultados)} columna(s) dibujado en AutoCAD."
        return estado
    except Exception as exc:   # AutoCAD cerrado, sin documento, etc.
        return {"generado": False, "mensaje": f"No se pudo dibujar en AutoCAD: {exc}"}


def generar_dxf_columnas(resultados: List[Dict[str, Any]], estilos: Optional[Dict[str, Any]] = None,
                         niveles: Optional[Sequence[str]] = None) -> Dict[str, Any]:
    """Cuadro de columnas como texto .dxf (sin AutoCAD), para guardarlo en disco."""
    try:
        gen = GeneradorPlanoColumnasAutoCAD(estilos=estilos, niveles=niveles)
        return {"generado": True, "contenido": gen.generar_dxf(resultados).texto(),
                "mensaje": f"Cuadro de {len(resultados)} columna(s) listo como .dxf."}
    except Exception as exc:
        return {"generado": False, "mensaje": f"No se pudo generar el DXF: {exc}"}
