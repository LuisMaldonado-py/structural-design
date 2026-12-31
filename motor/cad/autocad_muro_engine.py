# -*- coding: utf-8 -*-
"""
Plano de placas (muros) en AutoCAD (COM, en vivo) o como .dxf, con las capas y estilos del diálogo «Exportar a AutoCAD».

Cada placa llega ya armada como un plano de primitivas en metros (``PlanoMuro``): concreto, límites de los elementos de
borde, estribos, grapas, acero horizontal del alma, barras, textos y cotas. Es el mismo plano que la vista AUTOCAD de la
app dibuja en pantalla (desktop_app/src/lib/planoMuro.ts), así que lo que se ve allí es exactamente lo que se dibuja
aquí. Este módulo solo lo ubica (varias placas, desde un único punto de inserción) y lo traduce a las primitivas de
``GeneradorPlanoAutoCAD``: mismas capas oficiales, estilo de texto ROMANS y cotas nativas que los planos de vigas y
columnas.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple, TypedDict

import pythoncom
import win32com.client

from .autocad_engine import (H_TXT_ACERO, H_TXT_GEN, H_TXT_TITULO, LAY_ACERO, LAY_ACHURADO, LAY_CONCRETO, LAY_COTAS, LAY_EJE, LAY_ESTRIBOS,
                             LAY_TERRENO, LAY_TEXTO_COTA, LAY_TEXTO_GEN, LAY_TITULOS, GeneradorPlanoAutoCAD,
                             set_prop_seguro)
from .cuadro import Celda, agrupar_pisos, dibujar_cuadro
from .dxf_documento import DocumentoDXF

Punto = Tuple[float, float, float]
P2 = Tuple[float, float]


class TrazoPlano(TypedDict):
    capa: str
    rol: str
    puntos: List[List[float]]
    cerrado: bool
    segmentado: bool


class BarraPlano(TypedDict):
    c: List[float]
    r: float


class TextoPlano(TypedDict):
    capa: str
    texto: str
    p: List[float]
    altura: Literal["titulo", "subtitulo", "texto", "acero", "exponente"]
    alinear: Literal["centro", "izq", "der"]
    giro: float
    subrayado: bool          # %%U: títulos de vigas y «SECCIÓN-A»
    encabezado: bool         # título y f'c de la placa: en el cuadro los dan la fila NIVEL y la columna f'c
    fuente: Literal["arial"]  # membrete de la lámina (opcional): en Arial, con mayúsculas de altura ``h`` m
    h: float


class CotaPlano(TypedDict):
    vertical: bool
    a: float
    b: float
    pos: float
    ref: float
    texto: str
    arriba: bool             # horizontal con el texto sobre la línea (cotas de bastones superiores)
    p1: List[float]          # alineada (opcional): mide de p1 a p2, con su línea a ``sep`` m a la izquierda de p1→p2
    p2: List[float]
    sep: float
    tp: List[float]          # alineada: centro del texto, en la prolongación de la línea (opcional)
    detalle: bool            # cota de un elemento o de su acero: texto a H_TXT_ACERO (sin ella, la de la planta)


class AchuradoPlano(TypedDict):
    tipo: str
    contornos: List[List[List[float]]]
    patron: str              # de acadiso.pat: EARTH, ANSI31, ANSI37, AR-CONC, GRAVEL…
    escala: float
    angulo: float
    capa: Literal["achurado", "terreno"]


class PlanoMuro(TypedDict):
    nombre: str
    trazos: List[TrazoPlano]
    barras: List[BarraPlano]
    textos: List[TextoPlano]
    cotas: List[CotaPlano]
    achurados: List[AchuradoPlano]   # opcional: zonas con patrón (lib/patronesAchurado.ts)
    caja: List[float]
    escala: float            # textos y cotas respecto de una sección de muro (1:25); 2 en planos a 1:50
    ficha: Dict[str, Any]    # label, nivel, fc y caja «cuerpo» (sin encabezado), para el cuadro de placas


# Capas lógicas del plano (claves del diálogo) → capas del motor; alturas lógicas → alturas normalizadas
LAY_NO_IMPRIME = "Defpoints"      # AutoCAD nunca imprime esta capa: el borde de la hoja
CAPAS_PLANO: Dict[str, str] = {"concreto": LAY_CONCRETO, "acero": LAY_ACERO, "cotas": LAY_COTAS, "texto_cotas": LAY_TEXTO_COTA,
                               "rotulos": LAY_TEXTO_GEN, "titulos": LAY_TITULOS, "achurado": LAY_ACHURADO,
                               "terreno": LAY_TERRENO, "estribos": LAY_ESTRIBOS, "eje": LAY_EJE,
                               "borde_hoja": LAY_NO_IMPRIME,
                               **{k: v for k, v in GeneradorPlanoAutoCAD.CLAVES_CAPA.items() if k not in ("texto_cotas",)}}
ALTURAS_PLANO: Dict[str, float] = {"titulo": H_TXT_TITULO, "texto": H_TXT_GEN, "acero": H_TXT_ACERO, "exponente": H_TXT_GEN * 0.55}
H_SUBTITULO = H_TXT_GEN * 1.4     # «SECCIÓN-A» de los cortes de vigas (autocad_continuo_engine.dibujar_secciones)
ESCALA_EJE = 0.40                 # DASHED del eje de la viga (dibujar_eje_viga)
ESCALA_SEGMENTADO = 0.15          # HIDDEN de los límites de los elementos de borde (como el concreto oculto de vigas)
PLOTTER, ESTILO_PLOTEO = "DWG To PDF.pc3", "monochrome.ctb"
ESTILO_ARIAL = "ARIAL"            # estilo de texto del membrete
R_BARRA_MIN = 0.006               # m, radio mínimo de una barra dibujada
ACI_COLOR: Dict[str, int] = {"rojo": 1, "azul": 5, "verde": 3, "magenta": 6}   # = COLORES_PLANO de lib/planoMuro.ts


def papel_sin_margen(hoja: Tuple[float, float]) -> str:
    """Nombre del papel ISO A1 a sangre (sin márgenes de impresora) en «DWG To PDF.pc3»."""
    return f"ISO_full_bleed_A1_({hoja[0]:.2f}_x_{hoja[1]:.2f}_MM)"


class GeneradorPlanoMurosAutoCAD(GeneradorPlanoAutoCAD):
    """Cuadro de placas: la sección en planta de cada placa con su armado, cotas y rótulos."""

    def __init__(self, estilos: Optional[Dict[str, Any]] = None, separacion: float = 1.0, placas_por_fila: int = 3,
                 niveles: Optional[Sequence[str]] = None) -> None:
        super().__init__(escala=25.0, estilos=estilos)
        self.separacion = float(separacion)                 # m entre placas vecinas (planos sin ficha)
        self.placas_por_fila = max(1, int(placas_por_fila))
        self.niveles: List[str] = list(niveles or [])         # de abajo hacia arriba: orden de las filas del cuadro

    # ------------------------------------------------------------------
    def _capa(self, clave: str) -> str:
        return CAPAS_PLANO.get(clave, LAY_TEXTO_GEN)

    def dibujar_placa(self, plano: PlanoMuro, dx: float, dy: float, encabezado: bool = True) -> None:
        """Un plano de primitivas con su origen desplazado a (dx, dy); textos y cotas a la escala del plano. Sin
        ``encabezado`` se omiten el título y el f'c (cuadro de placas)."""
        e = float(plano.get("escala") or 1.0)
        altura0, flecha0 = self.cota_altura, self.cota_flecha
        self.cota_altura, self.cota_flecha = altura0 * e, flecha0 * e
        if not encabezado:
            plano = {**plano, "textos": [tx for tx in plano["textos"] if not tx.get("encabezado")]}   # type: ignore[typeddict-item]
        try:
            self._dibujar_primitivas(plano, dx, dy, e)
        finally:
            self.cota_altura, self.cota_flecha = altura0, flecha0

    def _dibujar_primitivas(self, plano: PlanoMuro, dx: float, dy: float, e: float) -> None:
        try:
            self._primitivas(plano, dx, dy, e)
        finally:
            self.color_forzado = None

    def _color(self, item: Dict[str, Any]) -> None:
        self.color_forzado = ACI_COLOR.get(str(item.get("color") or ""))

    def _primitivas(self, plano: PlanoMuro, dx: float, dy: float, e: float) -> None:
        detalle0 = self.cotas_detalle
        try:
            self._primitivas_en(plano, dx, dy, e)
        finally:
            self.cotas_detalle = detalle0

    def _primitivas_en(self, plano: PlanoMuro, dx: float, dy: float, e: float) -> None:
        for a in plano.get("achurados") or []:
            self._color(a)  # type: ignore[arg-type]
            self.achurado_patron([[(dx + float(x), dy + float(y)) for x, y in c] for c in a["contornos"]], str(a["patron"]),
                                 float(a["escala"]), float(a.get("angulo") or 0.0), self._capa(str(a.get("capa") or "achurado")))
        self.color_forzado = None
        for t in plano["trazos"]:
            self._color(t)  # type: ignore[arg-type]
            capa = self._capa(t["capa"])
            pts: List[P2] = [(dx + float(x), dy + float(y)) for x, y in t["puntos"]]
            if t["capa"] in ("eje", "ejes_planta"):      # el tipo de línea de su capa (DASHED), como el plano de vigas
                lt, esc = None, ESCALA_EJE * e
            else:
                lt, esc = ("HIDDEN", ESCALA_SEGMENTADO * e) if t.get("segmentado") else (None, None)
            # Un contorno (columna, placa, zapata, viga) o una barra con ganchos: una sola polilínea, no lados sueltos
            self.polilinea(pts, capa, cerrada=bool(t.get("cerrado")) and len(pts) > 2, lt=lt, lt_scale=esc)
        for b in plano["barras"]:
            self._color(b)  # type: ignore[arg-type]
            self.circulo_cad(dx + float(b["c"][0]), dy + float(b["c"][1]), max(R_BARRA_MIN, float(b["r"])), LAY_ACERO)
        for tx in plano["textos"]:
            self._color(tx)  # type: ignore[arg-type]
            alinear = {"centro": "center", "izq": "left", "der": "right"}[tx["alinear"]]
            if tx.get("fuente") == "arial":
                self.texto_arial(tx["texto"], dx + float(tx["p"][0]), dy + float(tx["p"][1]), self._capa(tx["capa"]), float(tx["h"]) * e, alinear)
                continue
            h = (H_SUBTITULO if tx["altura"] == "subtitulo" else self.alturas.get(ALTURAS_PLANO[tx["altura"]], ALTURAS_PLANO[tx["altura"]])) * e
            texto = f"%%U{tx['texto']}" if tx.get("subrayado") else tx["texto"]
            self.draw_text_compact(texto, dx + float(tx["p"][0]), dy + float(tx["p"][1]), self._capa(tx["capa"]),
                                   h_text=h, align=alinear, rot_deg=float(tx.get("giro") or 0.0))
        self.color_forzado = None
        for c in plano["cotas"]:
            self.cotas_detalle = bool(c.get("detalle"))      # la de un elemento o su acero; sin ella, la de la planta
            if c.get("p1") and c.get("p2"):          # alineada (escaleras): garganta y anclajes a lo largo de la rampa
                self.cota_alineada_cad((dx + float(c["p1"][0]), dy + float(c["p1"][1])), (dx + float(c["p2"][0]), dy + float(c["p2"][1])),
                                       float(c.get("sep") or 0.0), texto_override=c["texto"],
                                       texto_en=(dx + float(c["tp"][0]), dy + float(c["tp"][1])) if c.get("tp") else None)
                continue
            a, b, pos, ref = float(c["a"]), float(c["b"]), float(c["pos"]), float(c["ref"])
            if c["vertical"]:
                self.cota_vertical_cad(dy + a, dy + b, dx + pos, x_obj=dx + ref, texto_override=c["texto"], text_right=True)
            else:
                self.cota_lineal_cad(dx + a, dy + ref, dx + b, dy + ref, dy + pos, texto_override=c["texto"], text_below=not c.get("arriba"))

    def estilo_arial(self) -> str:
        """Nombre del estilo de texto Arial (membrete), creado en el dibujo si no está."""
        try:
            self.doc.TextStyles.Item(ESTILO_ARIAL)
        except Exception:                                    # como COM: Item falla si no existe
            set_prop_seguro(self.doc.TextStyles.Add(ESTILO_ARIAL), "fontFile", "arial.ttf")
        return ESTILO_ARIAL

    def texto_arial(self, texto: str, x: float, y: float, capa: str, h: float, alinear: str) -> None:
        romans, self.estilo_texto = self.estilo_texto, self.estilo_arial()
        try:
            self.draw_text_compact(texto, x, y, capa, h_text=h, align=alinear)
        finally:
            self.estilo_texto = romans

    def configurar_ploteo(self, nombre: str, x: float, y: float, hoja: Tuple[float, float], mm: float) -> str:
        """Deja lista para imprimir la hoja de ``hoja`` mm con su esquina superior izquierda en (x, y), a ``mm`` m de dibujo por
        mm: una configuración de página con su nombre, que además queda como la actual del espacio modelo (Ctrl+P la trae
        puesta). Conserva el estilo de impresión que ya use el dibujo. Devuelve el nombre de la configuración."""
        doc = self.doc
        modelo = doc.ModelSpace.Layout
        configs = doc.PlotConfigurations
        usados = {configs.Item(i).Name for i in range(configs.Count)}
        libre, n = nombre, 2
        while libre in usados:
            libre, n = f"{nombre} ({n})", n + 1
        estilo = str(modelo.StyleSheet or "") or ESTILO_PLOTEO
        c = configs.Add(libre, True)
        c.ConfigName = PLOTTER
        c.RefreshPlotDeviceInfo()
        c.CanonicalMediaName = papel_sin_margen(hoja)
        c.PaperUnits = 1                                     # mm
        c.PlotRotation = 0
        tx, ty = (float(v) for v in tuple(doc.GetVariable("TARGET"))[:2])       # la ventana va en coordenadas de la vista
        esquina = lambda a, b: win32com.client.VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_R8, [a - tx, b - ty])  # noqa: E731
        c.SetWindowToPlot(esquina(x, y - hoja[1] * mm), esquina(x + hoja[0] * mm, y))
        c.PlotType = 4                                       # ventana
        c.UseStandardScale = False
        c.SetCustomScale(1.0, mm)
        c.CenterPlot = True
        c.StyleSheet = estilo
        c.PlotWithPlotStyles = True
        c.PlotWithLineweights = True
        modelo.CopyFrom(c)
        return libre

    def celda(self, plano: PlanoMuro) -> Celda:
        """La placa como celda del cuadro: su plano sin encabezado, centrado por su cuerpo."""
        cx0, cy0, cx1, cy1 = (float(v) for v in plano["ficha"]["cuerpo"])
        cuerpo = {k: plano[k] for k in ("trazos", "barras", "cotas")}   # type: ignore[literal-required]
        firma = json.dumps([cuerpo, [tx for tx in plano["textos"] if not tx.get("encabezado")]], sort_keys=True)
        return Celda(ancho=cx1 - cx0, alto=cy1 - cy0, firma=firma,
                     dibujar=lambda xc, yc: self.dibujar_placa(plano, xc - (cx0 + cx1) / 2, yc - (cy0 + cy1) / 2, encabezado=False))

    def _dibujar(self, planos: Sequence[PlanoMuro], x0: float, y0: float) -> Dict[str, Any]:
        """Cuadro de placas (fila NIVEL, filas por grupo de pisos, f'c) desde (x0, y0). Planos sin ficha (de otra
        versión de la app): en filas de ``placas_por_fila``, hacia la derecha y hacia abajo, alineados arriba."""
        if not planos:
            return {"generado": True, "placas": 0}
        if all(p.get("ficha") for p in planos):
            celdas: Dict[str, Dict[str, Celda]] = {}
            fc: Dict[str, float] = {}
            for p in planos:
                f = p["ficha"]
                nivel = str(f.get("nivel") or "-")
                celdas.setdefault(nivel, {})[str(f["label"])] = self.celda(p)
                fc.setdefault(nivel, float(f.get("fc") or 0.0))
            orden = list(dict.fromkeys(list(self.niveles) + [str(p["ficha"].get("nivel") or "-") for p in planos]))
            out = dibujar_cuadro(self, "CUADRO DE PLACAS", agrupar_pisos(orden, celdas, fc), x0, y0,
                                 niveles=[n for n in orden if n in self.niveles])
            return {"generado": True, "placas": len(planos), **out}
        y_fila = y0
        for ini in range(0, len(planos), self.placas_por_fila):
            fila = list(planos[ini:ini + self.placas_por_fila])
            x = x0
            for p in fila:
                cx0, _, cx1, cy1 = (float(v) for v in p["caja"])
                self.dibujar_placa(p, x - cx0, y_fila - cy1)
                x += (cx1 - cx0) + self.separacion
            y_fila -= max(float(p["caja"][3]) - float(p["caja"][1]) for p in fila) + self.separacion
        return {"generado": True, "placas": len(planos)}

    def dibujar_plano_muros(self, planos: Sequence[PlanoMuro], punto: Optional[Punto] = None) -> Dict[str, Any]:
        """Pide el clic en AutoCAD, arma el plano en un DXF en memoria con origen en ese punto y lo importa de una vez."""
        estado = self.insertar_plano(lambda x, y: self._dibujar(planos, x, y), punto,
                                     "Seleccione el punto de inserción del cuadro de placas:")
        return estado if estado.get("generado") else {**estado, "placas": 0}

    def generar_dxf(self, planos: Sequence[PlanoMuro]) -> DocumentoDXF:
        """Cuadro de placas en un DXF en memoria, con origen en (0, 0)."""
        dxf = self.nuevo_dxf()
        self._dibujar(planos, 0.0, 0.0)
        return dxf


def generar_plano_muros(planos: List[PlanoMuro], estilos: Optional[Dict[str, Any]] = None,
                        punto: Optional[Punto] = None, niveles: Optional[Sequence[str]] = None) -> Dict[str, Any]:
    """Dibuja el cuadro de placas en el AutoCAD activo. Nunca lanza excepción: retorna el estado."""
    try:
        estado = GeneradorPlanoMurosAutoCAD(estilos=estilos, niveles=niveles).dibujar_plano_muros(planos, punto=punto)
        if estado.get("generado"):
            estado["mensaje"] = f"Cuadro de {len(planos)} placa(s) dibujado en AutoCAD."
        return estado
    except Exception as exc:   # AutoCAD cerrado, sin documento, etc.
        return {"generado": False, "mensaje": f"No se pudo dibujar en AutoCAD: {exc}"}


def generar_dxf_muros(planos: List[PlanoMuro], estilos: Optional[Dict[str, Any]] = None,
                      niveles: Optional[Sequence[str]] = None) -> Dict[str, Any]:
    """Cuadro de placas como texto .dxf (sin AutoCAD), para guardarlo en disco."""
    try:
        return {"generado": True, "contenido": GeneradorPlanoMurosAutoCAD(estilos=estilos, niveles=niveles).generar_dxf(planos).texto(),
                "mensaje": f"Cuadro de {len(planos)} placa(s) listo como .dxf."}
    except Exception as exc:
        return {"generado": False, "mensaje": f"No se pudo generar el DXF: {exc}"}
