# -*- coding: utf-8 -*-
"""
Lienzo de los detalles típicos: arma cada detalle como un plano de primitivas en metros (``PlanoMuro``), el mismo formato
de los demás planos. Así sale con las capas, el texto ROMANS, las cotas nativas y los achurados del resto del proyecto, y
la app puede mostrarlo e insertarlo con lo que ya tiene.

Todo se dibuja para una lámina a 1:25: título 0.095, texto y cotas 0.045 (m). Un detalle a otra escala se dibuja ya
agrandado (la sección del aligerado a 1:10, 2.5 veces) y sus cotas llevan escrita la medida real.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple, Union

from shapely.geometry import LineString, MultiPolygon, Polygon
from shapely.ops import unary_union

from ..cad.autocad_engine import H_TXT_ACERO, H_TXT_GEN, H_TXT_TITULO
from ..cad.autocad_muro_engine import H_SUBTITULO
from ..cad.fuente import ancho_arial, ancho_romans
from ..cad.rotulo_armado import ANTES, DESPUES, LADO, _trazos_simbolo

P2 = Tuple[float, float]
Caja = Tuple[float, float, float, float]

HT = H_TXT_GEN                       # texto de notas, rótulos, cotas y tablas
ALTURAS: Dict[str, float] = {"titulo": H_TXT_TITULO, "subtitulo": H_SUBTITULO, "texto": HT, "acero": H_TXT_ACERO, "exponente": 0.55 * HT}
INTERLINEA = 1.9 * HT                # entre renglones de un párrafo
ALTO_FILA = 0.115                    # fila de una tabla con un renglón
MARCO = 0.030                        # separación del marco doble de los cuadros

# Patrón, escala a 1:25 y capa: los de lib/patronesAchurado.ts, y las zonas donde no se traslapa (rojo)
ACHURADOS: Dict[str, Tuple[str, float, float, str, Optional[str]]] = {
    "solado": ("ANSI31", 0.012, 0.0, "achurado", None),
    "terreno": ("AR-PARQ1", 0.00035, 0.0, "terreno", None),
    "falsoPiso": ("AR-CONC", 0.0012, 0.0, "terreno", None),
    "sobrecimiento": ("AR-CONC", 0.0012, 0.0, "terreno", None),
    "piedra": ("GRAVEL", 0.02, 0.0, "terreno", None),
    "ladrilloCortado": ("ANSI31", 0.010, 0.0, "albanileria", None),
    "ladrilloHueco": ("ANSI31", 0.010, 90.0, "albanileria", None),
    "vigaCortada": ("ANSI31", 0.025, 0.0, "achurado", None),
    "losaCortada": ("ANSI37", 0.020, 0.0, "achurado", None),
    "tecnopor": ("AR-SAND", 0.0022, 0.0, "achurado", None),
    "losaMaciza": ("ANSI31", 0.036, 0.0, "achurado", None),
    "junta": ("ANSI31", 0.006, 90.0, "achurado", None),           # poliestireno de una junta angosta: ahí el punteado no se ve
    "concreto": ("ANSI31", 0.016, 0.0, "achurado", None),
    "acero": ("ANSI31", 0.005, 0.0, "estribos", None),
    "prohibido": ("ANSI31", 0.016, 0.0, "achurado", "rojo"),
    "critico": ("ANSI37", 0.011, 0.0, "achurado", "rojo"),
    "lleno": ("SOLID", 1.0, 0.0, "rotulos", None),
    "relleno": ("AR-CONC", 0.0012, 0.0, "terreno", None),
    "sello": ("SOLID", 1.0, 0.0, "estribos", None),
    "llenoCota": ("SOLID", 1.0, 0.0, "cotas", None),
}


# Lo que la romans.shx de AutoCAD avanza de más o de menos que ancho_romans (unidades de la fuente, mayúscula = 21)
AJUSTE_ROMANS: Dict[str, int] = {" ": 5, "í": -8, "Í": -11, "Ó": 2, "Ú": 3, "°": -5, "²": 4, "□": 6, "³": -4, '"': -2, "Δ": -2}


def ancho(texto: str, altura: str = "texto") -> float:
    """Ancho del texto medido con la romans.shx de AutoCAD 2024."""
    return ancho_romans(texto, ALTURAS[altura]) + sum(AJUSTE_ROMANS.get(c, 0) for c in texto) / 21 * ALTURAS[altura]


def rect(x0: float, y0: float, x1: float, y1: float) -> List[P2]:
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def arco(cx: float, cy: float, r: float, a0: float, a1: float, paso: float = 6.0) -> List[P2]:
    """Puntos del arco de a0 a a1 (grados; a1 < a0: horario)."""
    n = max(2, math.ceil(abs(a1 - a0) / paso))
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)), cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / n)))
            for i in range(n + 1)]


def espaciar(a: float, b: float, s: float) -> List[float]:
    """Posiciones de a hasta b cada s (las dos incluidas; el paso se ajusta para llegar justo)."""
    n = max(1, round(abs(b - a) / s))
    return [a + (b - a) * i / n for i in range(n + 1)]


def partir(texto: str, largo: float) -> List[str]:
    """Renglones del texto que caben en ``largo`` con el ancho real de ROMANS."""
    out: List[str] = []
    for p in texto.split():
        if out and ancho(f"{out[-1]} {p}") <= largo:
            out[-1] = f"{out[-1]} {p}"
        else:
            out.append(p)
    return out


@dataclass
class Celda:
    """Celda de una tabla en (fila, columna), que puede ocupar varias; el texto con «\\n» va en varios renglones."""
    fila: int
    col: int
    texto: str = ""
    filas: int = 1
    cols: int = 1
    alinear: str = "centro"
    titulo: bool = False             # encabezado: en el amarillo del cuadro, como NIVEL y RESISTENCIA
    sangria: int = 0
    altura: str = "texto"
    campo: str = ""                  # dato de cada proyecto: se llena en AutoCAD (atributo del bloque)
    pregunta: str = ""               # cómo se llama ese dato en la lista de AutoCAD


@dataclass
class Lienzo:
    nombre: str
    trazos: List[Dict[str, Any]] = field(default_factory=list)
    barras: List[Dict[str, Any]] = field(default_factory=list)
    textos: List[Dict[str, Any]] = field(default_factory=list)
    cotas: List[Dict[str, Any]] = field(default_factory=list)
    achurados: List[Dict[str, Any]] = field(default_factory=list)

    # -------------------------------------------------------------------------------------------------- primitivas
    def linea(self, capa: str, puntos: Sequence[P2], cerrado: bool = False, segmentado: bool = False,
              color: Optional[str] = None, rol: str = "limite") -> None:
        t: Dict[str, Any] = {"capa": capa, "rol": rol, "puntos": [[round(x, 5), round(y, 5)] for x, y in puntos],
                             "cerrado": cerrado, "segmentado": segmentado}
        if color:
            t["color"] = color
        self.trazos.append(t)

    def texto(self, t: str, x: float, y: float, alinear: str = "izq", capa: str = "rotulos", altura: str = "texto",
              giro: float = 0.0, subrayado: bool = False) -> None:
        """«izq» y «der»: (x, y) en la línea base; «centro»: el centro del texto. ROMANS no trae «³» ni el «□» de los
        estribos: el primero va como un 3 chico y el segundo, dibujado como en los rótulos de los planos."""
        if "□" in t:
            h, w = ALTURAS[altura], ancho(t, altura)
            c, s = math.cos(math.radians(giro)), math.sin(math.radians(giro))
            u0 = -w / 2 if alinear == "centro" else -w if alinear == "der" else 0.0
            v0 = -h / 2 if alinear == "centro" else 0.0

            def p(u: float, v: float) -> P2:
                return x + u * c - v * s, y + u * s + v * c
            antes, _, despues = t.partition("□")
            u = u0
            if antes:
                self.texto(antes, *p(u, v0), "izq", capa, altura, giro)
                u += ancho(antes, altura) + ANTES * h
            for pts, cerrado in _trazos_simbolo("estribo", 0.0, 0.0, h):
                self.linea(capa, [p(u + a, v0 + b) for a, b in pts], cerrado=cerrado, rol="simbolo")
            u += (LADO + DESPUES) * h
            if despues:
                self.texto(despues, *p(u, v0), "izq", capa, altura, giro)
            return
        if "³" in t:
            h, w = ALTURAS[altura], ancho(t, altura)
            x0, yb = (x - w / 2, y - h / 2) if alinear == "centro" else (x - (w if alinear == "der" else 0), y)
            i = t.index("³")
            x3 = x0 + ancho(t[:i], altura)
            self.texto(t[:i], x0, yb, "izq", capa, altura)
            self.texto("3", x3 + 0.16 * h, yb + 0.55 * h, "izq", capa, "exponente")
            if t[i + 1:]:
                self.texto(t[i + 1:], x3 + 0.72 * h, yb, "izq", capa, altura)
            return
        self.textos.append({"capa": capa, "texto": t, "p": [round(x, 5), round(y, 5)], "altura": altura, "alinear": alinear,
                            "giro": giro, "subrayado": subrayado, "encabezado": False})

    def texto_arial(self, t: str, x: float, y: float, h: float) -> None:
        """Texto del membrete, en Arial, con su línea base desde (x, y) y mayúsculas de altura ``h``."""
        self.textos.append({"capa": "rotulos", "texto": t, "p": [round(x, 5), round(y, 5)], "altura": "texto", "alinear": "izq", "giro": 0.0,
                            "subrayado": False, "encabezado": False, "fuente": "arial", "h": round(h, 5)})

    def campo_arial(self, campo: str, pregunta: str, x: float, y: float, h: float, largo: float, texto: str = "", alinear: str = "centro",
                    interlinea: float = 1.0) -> None:
        """Dato del membrete que se llena en AutoCAD, partido en renglones de ``largo`` m; y: el centro del párrafo."""
        self.textos.append({"capa": "rotulos", "texto": texto, "p": [round(x, 5), round(y, 5)], "altura": "texto", "alinear": alinear, "giro": 0.0,
                            "subrayado": False, "encabezado": False, "fuente": "arial", "h": round(h, 5), "campo": campo, "pregunta": pregunta,
                            "largo": round(largo, 5), "interlinea": interlinea})

    def barra(self, x: float, y: float, r: float = 0.010, color: Optional[str] = None) -> None:
        self.barras.append({"c": [round(x, 5), round(y, 5)], "r": r, **({"color": color} if color else {})})

    def achurar(self, tipo: str, *contornos: Sequence[P2]) -> None:
        patron, escala, angulo, capa, color = ACHURADOS[tipo]
        a: Dict[str, Any] = {"tipo": tipo, "contornos": [[[round(x, 5), round(y, 5)] for x, y in c] for c in contornos],
                             "patron": patron, "escala": escala, "angulo": angulo, "capa": capa}
        if color:
            a["color"] = color
        self.achurados.append(a)

    def cota_h(self, a: float, b: float, y: float, ref: float, texto: str, arriba: bool = True) -> None:
        """Cota horizontal nativa de a a b con su línea en y; ``ref``: y de lo acotado (hacia allá van las patas)."""
        self.cotas.append({"vertical": False, "a": a, "b": b, "pos": y, "ref": ref, "texto": texto, "arriba": arriba, "detalle": False})

    def cota_v(self, a: float, b: float, x: float, ref: float, texto: str) -> None:
        self.cotas.append({"vertical": True, "a": a, "b": b, "pos": x, "ref": ref, "texto": texto, "arriba": False, "detalle": False})

    def cota_a(self, p1: P2, p2: P2, sep: float, texto: str) -> None:
        """Cota alineada de p1 a p2 con su línea a ``sep`` m a la izquierda de p1→p2."""
        self.cotas.append({"vertical": False, "a": 0.0, "b": 0.0, "pos": 0.0, "ref": 0.0, "texto": texto, "arriba": True,
                           "p1": list(p1), "p2": list(p2), "sep": sep, "detalle": False})

    def marca(self, x: float, y: float, giro: float = 0.0) -> None:
        """Marca oblicua a 45° de las cotas nativas, para las cotas que se dibujan a mano (en arco, muy cortas)."""
        a = math.radians(giro + 45)
        ux, uy, vx, vy = math.cos(a) * 0.0177, math.sin(a) * 0.0177, -math.sin(a) * 0.0019, math.cos(a) * 0.0019
        self.achurar("llenoCota", [(x - ux - vx, y - uy - vy), (x + ux - vx, y + uy - vy), (x + ux + vx, y + uy + vy), (x - ux + vx, y - uy + vy)])

    def cota_lado(self, a: float, b: float, x: float, ref: float, lineas: Sequence[str]) -> None:
        """Cota vertical con su texto sin girar, a la derecha de la línea (a la izquierda si lo acotado está a la derecha):
        rótulos de dos renglones («RESTO / S/CUADRO») o medidas que varían."""
        self.cota_v(a, b, x, ref, " ")
        self.renglones(lineas, x + (0.07 if x > ref else -0.07), (a + b) / 2, "izq" if x > ref else "der", "texto_cotas")

    def renglones(self, lineas: Sequence[str], x: float, y: float, alinear: str = "centro", capa: str = "rotulos") -> None:
        """Bloque de renglones centrado en altura en y; ``alinear``: respecto de x."""
        for i, t in enumerate(lineas):
            yc = y + (len(lineas) - 1) * 0.825 * HT - i * 1.65 * HT
            self.texto(t, x, yc if alinear == "centro" else yc - HT / 2, alinear, capa)

    def cota_corta(self, a: float, b: float, pos: float, texto: str, vertical: bool = False) -> None:
        """Cota de una medida más corta que su texto: la línea sigue por fuera de las marcas y el texto va al costado (vertical)
        o debajo (horizontal), sin tocarla."""
        def p(u: float, v: float) -> P2:
            return (v, u) if vertical else (u, v)
        self.linea("cotas", [p(a - 0.045, pos), p(b + 0.045, pos)])
        for u in (a, b):
            self.linea("cotas", [p(u, pos - (0.040 if vertical else 0.025)), p(u, pos + (0.025 if vertical else 0.040))], rol="guia")
            self.marca(*p(u, pos))
        if not texto:
            return
        if vertical:
            self.texto(texto, pos + 0.055, (a + b) / 2 - HT / 2, "izq", "texto_cotas")
        else:
            self.texto(texto, (a + b) / 2, pos - 0.070, "centro", "texto_cotas")

    # ----------------------------------------------------------------------------------------------- piezas del plano
    def rotura_h(self, x0: float, x1: float, y: float, capa: str = "concreto", d: float = 0.04) -> None:
        """Rotura de una columna o muro cortado en y (lienzoPlano.ts: columnaCortada)."""
        m = (x0 + x1) / 2
        self.linea(capa, [(x0 - 0.05, y), (m - d, y), (m - d / 2, y + d), (m + d / 2, y - d), (m + d, y), (x1 + 0.05, y)], rol="simbolo")

    def rotura_v(self, x: float, y0: float, y1: float, capa: str = "concreto", d: float = 0.04) -> None:
        m = (y0 + y1) / 2
        self.linea(capa, [(x, y0 - 0.05), (x, m - d), (x - d, m - d / 2), (x + d, m + d / 2), (x, m + d), (x, y1 + 0.05)], rol="simbolo")

    def estribos_v(self, xs: Iterable[float], y0: float, y1: float) -> None:
        """Estribos en elevación de un elemento horizontal: de la barra inferior a la superior."""
        for x in xs:
            self.linea("estribos", [(x, y0), (x, y1)], rol="estribo")

    def estribos_h(self, ys: Iterable[float], x0: float, x1: float) -> None:
        for y in ys:
            self.linea("estribos", [(x0, y), (x1, y)], rol="estribo")

    def acero(self, puntos: Sequence[P2], color: Optional[str] = None) -> None:
        self.linea("acero", puntos, color=color, rol="barra")

    def punta(self, p: P2, desde: P2, largo: float = 0.050, medio: float = 0.0085) -> None:
        """Punta de flecha llena en p, que viene de ``desde``."""
        d = math.hypot(p[0] - desde[0], p[1] - desde[1]) or 1.0
        ux, uy = (p[0] - desde[0]) / d, (p[1] - desde[1]) / d
        b = (p[0] - ux * largo, p[1] - uy * largo)
        self.achurar("lleno", [p, (b[0] - uy * medio, b[1] + ux * medio), (b[0] + uy * medio, b[1] - ux * medio)])

    def circulo(self, x: float, y: float, r: float, capa: str = "rotulos") -> None:
        self.linea(capa, arco(x, y, r, 0, 350, 10), cerrado=True, rol="simbolo")

    def flecha(self, desde: P2, hasta: P2) -> None:
        self.linea("rotulos", [desde, hasta], rol="guia")
        self.punta(hasta, desde)

    def aparejo(self, zona: Any, y0: float, junta: Callable[[int], float], hilada: float = 0.10, largo: float = 0.25,
                huecos: Sequence[Caja] = ()) -> None:
        """Muro en soga dentro de ``zona`` (polígono de shapely): juntas horizontales cada hilada y verticales trabadas.
        ``junta(i)``: x de una junta vertical de la hilada i. No dibuja dentro de los ``huecos`` (los textos)."""
        from shapely.geometry import MultiLineString, box
        xa, ya, xb, yb = zona.bounds
        libre = zona
        for q in huecos:
            libre = libre.difference(box(*q))
        n = math.ceil((yb - y0) / hilada - 1e-6)
        lineas = []
        for i in range(n):
            y = y0 + i * hilada
            if i:
                lineas.append([(xa - 1, y), (xb + 1, y)])
            x = junta(i) - math.ceil((junta(i) - xa) / largo) * largo
            while x < xb:
                lineas.append([(x, y), (x, y + hilada)])
                x += largo
        r = MultiLineString(lineas).intersection(libre)
        for g in getattr(r, "geoms", [r]):
            if g.geom_type == "LineString" and g.length > 0.004 and not zona.boundary.buffer(1e-4).contains(g):
                self.linea("albanileria", list(g.coords))

    def libre_de_textos(self, zona: Any, aire: float = 0.018) -> Any:
        """La zona (polígono de shapely) sin el lugar de los textos y cotas ya puestos: el rayado y el ladrillo no los cruzan."""
        from shapely.geometry import box
        return zona.difference(unary_union([box(a - aire, b - aire, c + aire, d + aire) for _, (a, b, c, d) in self.cajas_texto()]))

    def achurar_libre(self, tipo: str, zona: Any) -> None:
        z = self.libre_de_textos(zona)
        for g in getattr(z, "geoms", [z]):
            if g.area > 1e-5:
                self.achurar(tipo, list(g.exterior.coords)[:-1], *[list(q.coords)[:-1] for q in g.interiors])

    def seccion(self, x: float, y: float, b: float, h: float, rotulo: Sequence[str], nombre: str, k: float = 1.0) -> None:
        """Sección de cuatro barras con su estribo de gancho a 135°, cotas, armado y título debajo; (x, y): esquina inferior izquierda;
        ``k``: cuánto está agrandada."""
        r = 0.030 * k
        self.linea("concreto", rect(x, y, x + b, y + h), cerrado=True)
        re = 0.020 * k
        x0, x1, y0, y1 = x + r, x + b - r, y + r, y + h - r
        self.linea("acero", arco(x1 - re, y1 - re, re, 0, 90, 30) + arco(x0 + re, y1 - re, re, 90, 180, 30) + arco(x0 + re, y0 + re, re, 180, 270, 30)
                   + arco(x1 - re, y0 + re, re, 270, 360, 30), cerrado=True, rol="estribo")
        q = 0.045 * k * 0.7071
        for g in (45, 225):
            px, py = x0 + re + re * math.cos(math.radians(g)), y1 - re + re * math.sin(math.radians(g))
            self.linea("acero", [(px, py), (px + q, py - q)], rol="estribo")
        rb = 0.0085 * k
        for bx in (x0 + rb + 0.003, x1 - rb - 0.003):
            for by in (y0 + rb + 0.003, y1 - rb - 0.003):
                self.barra(bx, by, rb)
        xm = x + b / 2
        for i, t in enumerate(rotulo):
            self.texto(t, xm, y - 0.10 - i * 1.75 * HT, "centro")
        self.titulo(xm, y - 0.13 - len(rotulo) * 1.75 * HT, [nombre], "", "subtitulo")

    def ladrillo_techo(self, x: float, y: float, w: float, h: float, celdas: int = 4) -> None:
        """Ladrillo de techo en corte, el único de todos los detalles: ``celdas`` por dos, rayadas."""
        self.linea("albanileria", rect(x, y, x + w, y + h), cerrado=True)
        t = 0.12 * w / celdas
        a, b = (w - (celdas + 1) * t) / celdas, (h - 3 * t) / 2
        for c in range(celdas):
            for f in range(2):
                q = rect(x + t + c * (a + t), y + t + f * (b + t), x + t + c * (a + t) + a, y + t + f * (b + t) + b)
                self.linea("albanileria", q, cerrado=True)
                self.achurar("ladrilloCortado", q)

    def punto(self, p: P2, r: float = 0.013) -> None:
        self.achurar("lleno", arco(p[0], p[1], r, 0, 345, 15))

    def llamada(self, x: float, y: float, lineas: Sequence[str], puntos: Sequence[P2], lado: str = "der", marca: str = "flecha",
                circulos: Sequence[P2] = ()) -> None:
        """Llamada como la de los demás planos (lienzoPlano.ts): el bloque centrado bajo su primera línea, subrayada, y la
        guía de cada punto al extremo del subrayado. (x, y): el borde del bloque del lado del dibujo y el centro del
        primer renglón. ``marca``: flecha, punto o nada en lo señalado; ``circulos``: barras en corte que se encierran."""
        w, w0 = max(ancho(t) for t in lineas), ancho(lineas[0])
        cx = x + w / 2 if lado == "der" else x - w / 2
        yl = y - 0.85 * HT
        a, b = (cx - w / 2 - 0.03, cx + w0 / 2 + 0.01) if lado == "der" else (cx + w / 2 + 0.03, cx - w0 / 2 - 0.01)
        for i, p in enumerate(puntos):
            self.linea("rotulos", [p, (a, yl)] + ([(b, yl)] if i == 0 else []), rol="guia")
            if marca == "flecha":
                self.punta(p, (a, yl))
            elif marca == "punto":
                self.punto(p)
        for p in circulos:
            r, d = 0.022, math.hypot(p[0] - a, p[1] - yl)
            self.circulo(p[0], p[1], r)
            self.linea("rotulos", [(p[0] + (a - p[0]) * r / d, p[1] + (yl - p[1]) * r / d), (a, yl)]
                       + ([] if puntos else [(b, yl)]), rol="guia")
        for i, t in enumerate(lineas):
            self.texto(t, cx, y - (0.35 * HT if i else 0) - i * 1.65 * HT, "centro")

    def titulo(self, xc: float, y: float, lineas: Sequence[str], escala: str = "", altura: str = "titulo") -> float:
        """Título subrayado y su escala, centrados en xc con el primer renglón en y (su centro). Devuelve el pie."""
        for t in lineas:
            self.texto(t, xc, y, "centro", "titulos", altura, subrayado=True)
            y -= 1.75 * ALTURAS[altura]
        if escala:
            y += 0.45 * ALTURAS[altura] - 0.01
            self.texto(f"ESC.={escala}", xc, y, "centro")
            y -= HT
        return y

    def parrafo(self, t: str, x: float, y: float, largo: float) -> float:
        """Párrafo con la base de su primer renglón en y; devuelve la base del renglón que sigue."""
        for r in partir(t, largo):
            self.texto(r, x, y)
            y -= INTERLINEA
        return y

    def notas(self, titulo: str, items: Sequence[str], x: float, y: float, largo: float) -> float:
        """Notas numeradas con sangría, bajo su título."""
        self.texto(titulo, x, y, capa="titulos", altura="subtitulo", subrayado=True)
        y -= 0.135
        sangria = 0.14
        for i, t in enumerate(items):
            self.texto(f"{i + 1}.", x + sangria - 0.045, y, "der")
            y = self.parrafo(t, x + sangria, y, largo - sangria) - 0.025
        return y

    def muestra(self, x: float, y: float, tipo: Optional[str], texto: Sequence[str], lado: float = 0.13) -> float:
        """Leyenda de un achurado: el cuadro con su muestra y el texto a la derecha; (x, y): su esquina superior izquierda."""
        c = rect(x, y - lado, x + lado, y)
        if tipo:
            self.achurar(tipo, c)
        self.linea("cuadro", c, cerrado=True)
        y0 = y - lado / 2 + (len(texto) - 1) * INTERLINEA / 2 if len(texto) * INTERLINEA < lado else y - HT / 2
        for i, t in enumerate(texto):
            self.texto(t, x + lado + 0.07, y0 - HT / 2 - i * INTERLINEA)
        return min(y - lado, y0 - (len(texto) - 1) * INTERLINEA - HT)

    # -------------------------------------------------------------------------------------------------------- acero grueso
    def acero_grueso(self, ejes: Sequence[Sequence[P2]], t: float) -> None:
        """Barras a su espesor (ganchos, traslapes): contorno y rayado de sección, unidas donde se superponen."""
        u: Union[Polygon, MultiPolygon] = unary_union([LineString(e).buffer(t / 2, cap_style=2, join_style=1, quad_segs=12) for e in ejes])
        for g in (u.geoms if isinstance(u, MultiPolygon) else [u]):
            anillos = [list(g.simplify(0.0002).exterior.coords)[:-1]] + [list(q.simplify(0.0002).coords)[:-1] for q in g.interiors]
            self.achurar("acero", *anillos)
            for a in anillos:
                self.linea("acero", a, cerrado=True, rol="barra")

    # -------------------------------------------------------------------------------------------------------------- tablas
    def tabla(self, x: float, y: float, anchos: Sequence[float], altos: Sequence[float], celdas: Sequence[Celda],
              marco: bool = True, quitar: Sequence[Tuple[int, int]] = ()) -> Caja:
        """Tabla con su esquina superior izquierda en (x, y). Las divisiones se unen en líneas largas y una celda que ocupa
        varias no lleva las suyas por dentro. ``marco``: el doble, como los cuadros de especificaciones."""
        xs, ys = [x], [y]
        for a in anchos:
            xs.append(xs[-1] + a)
        for h in altos:
            ys.append(ys[-1] - h)
        nf, nc = len(altos), len(anchos)
        dueno = [[(f, c) for c in range(nc)] for f in range(nf)]
        for q in celdas:
            for f in range(q.fila, q.fila + q.filas):
                for c in range(q.col, q.col + q.cols):
                    dueno[f][c] = (q.fila, q.col)

        def tramos(marcas: Sequence[bool]) -> List[Tuple[int, int]]:
            out: List[Tuple[int, int]] = []
            for i, m in enumerate(marcas):
                if m and out and out[-1][1] == i:
                    out[-1] = (out[-1][0], i + 1)
                elif m:
                    out.append((i, i + 1))
            return out
        self.linea("cuadro", rect(xs[0], ys[-1], xs[-1], ys[0]), cerrado=True)
        for f in range(1, nf):
            for a, b in tramos([dueno[f - 1][c] != dueno[f][c] for c in range(nc)]):
                self.linea("cuadro", [(xs[a], ys[f]), (xs[b], ys[f])])
        for c in range(1, nc):
            for a, b in tramos([dueno[f][c - 1] != dueno[f][c] for f in range(nf)]):
                self.linea("cuadro", [(xs[c], ys[a]), (xs[c], ys[b])])
        for q in celdas:
            x0, x1, y0, y1 = xs[q.col], xs[q.col + q.cols], ys[q.fila + q.filas], ys[q.fila]
            if q.campo:
                centro = q.alinear == "centro"
                yc = (y0 + y1) / 2
                self.textos.append({"capa": "rotulos", "texto": q.texto, "altura": q.altura, "alinear": "centro" if centro else "izq",
                                    "p": [round((x0 + x1) / 2, 5), round(yc, 5)] if centro
                                    else [round(x0 + 0.05 + 0.08 * q.sangria, 5), round(yc - ALTURAS[q.altura] / 2, 5)],
                                    "giro": 0.0, "subrayado": False, "encabezado": False, "campo": q.campo, "pregunta": q.pregunta})
                continue
            lineas = q.texto.split("\n") if q.texto else []
            paso = 1.65 * ALTURAS[q.altura]
            for i, t in enumerate(lineas):
                yc = (y0 + y1) / 2 + (len(lineas) - 1) * paso / 2 - i * paso
                capa = "titulos" if q.altura == "subtitulo" else "cuadro" if q.titulo else "rotulos"
                if q.alinear == "centro":
                    self.texto(t, (x0 + x1) / 2, yc, "centro", capa, q.altura)
                else:
                    self.texto(t, x0 + 0.05 + 0.08 * q.sangria, yc - ALTURAS[q.altura] / 2, "izq", capa, q.altura)
        if marco:
            self.linea("cuadro", rect(xs[0] - MARCO, ys[-1] - MARCO, xs[-1] + MARCO, ys[0] + MARCO), cerrado=True)
        return xs[0], ys[-1], xs[-1], ys[0]

    def tabla_simple(self, x: float, y: float, anchos: Sequence[float], encabezado: Sequence[str], filas: Sequence[Sequence[str]],
                     titulo: str = "") -> Caja:
        """Tabla de encabezado y datos, con su título encima si lo tiene."""
        k = 1 if titulo else 0
        c = [Celda(0, 0, titulo, cols=len(anchos), titulo=True, altura="subtitulo")] if titulo else []
        c += [Celda(k, j, t, titulo=True) for j, t in enumerate(encabezado)]
        c += [Celda(i + k + 1, j, t) for i, f in enumerate(filas) for j, t in enumerate(f)]
        cab = ALTO_FILA + max(t.count("\n") for t in encabezado) * 1.65 * HT
        return self.tabla(x, y, anchos, ([0.17] if titulo else []) + [cab] + [ALTO_FILA] * len(filas), c)

    # ---------------------------------------------------------------------------------------------------------------- salida
    def cajas_texto(self) -> List[Tuple[str, Caja]]:
        """Caja de cada texto y del texto de cada cota, con el ancho real de ROMANS."""
        out: List[Tuple[str, Caja]] = []

        def agrega(t: str, xc: float, yc: float, w: float, h: float, vertical: bool) -> None:
            a, b = (h / 2, w / 2) if vertical else (w / 2, h / 2)
            out.append((t, (xc - a, yc - b, xc + a, yc + b)))
        for q in self.textos:
            if not q["texto"]:                                     # campo por llenar
                continue
            h = q.get("h") or ALTURAS[q["altura"]]
            w = ancho_arial(q["texto"], h) if q.get("fuente") == "arial" else ancho(q["texto"], q["altura"])
            x, y = q["p"]
            if q["alinear"] == "centro":
                agrega(q["texto"], x, y, w, h, abs(q["giro"]) == 90)
            else:
                agrega(q["texto"], x + (w / 2 if q["alinear"] == "izq" else -w / 2), y + h / 2, w, h, False)
        for c in self.cotas:
            w = ancho(c["texto"])
            if c.get("p1") or not c["texto"].strip():
                continue
            m = (c["a"] + c["b"]) / 2
            if c["vertical"]:
                agrega(c["texto"], c["pos"] + 0.035, m, w, HT, True)
            else:
                agrega(c["texto"], m, c["pos"] + (0.008 + HT / 2 if c["arriba"] else -0.035), w, HT, False)
        return out

    def caja(self) -> Caja:
        xs: List[float] = []
        ys: List[float] = []
        for t in self.trazos:
            xs += [p[0] for p in t["puntos"]]
            ys += [p[1] for p in t["puntos"]]
        for b in self.barras:
            xs.append(b["c"][0])
            ys.append(b["c"][1])
        for _, (x0, y0, x1, y1) in self.cajas_texto():
            xs += [x0, x1]
            ys += [y0, y1]
        for c in self.cotas:
            if c.get("p1"):
                xs += [c["p1"][0], c["p2"][0]]
                ys += [c["p1"][1], c["p2"][1]]
            elif c["vertical"]:
                xs.append(c["pos"])
                ys += [c["a"], c["b"]]
            else:
                ys.append(c["pos"])
                xs += [c["a"], c["b"]]
        return min(xs), min(ys), max(xs), max(ys)

    def plano(self) -> Dict[str, Any]:
        """El detalle como plano de primitivas (PlanoMuro), serializable a JSON."""
        return {"nombre": self.nombre, "trazos": self.trazos, "barras": self.barras, "textos": self.textos, "cotas": self.cotas,
                "achurados": self.achurados, "caja": list(self.caja()), "escala": 1.0}
