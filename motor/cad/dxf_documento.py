# -*- coding: utf-8 -*-
"""
Documento DXF en memoria (ezdxf) con la misma interfaz que el documento COM de AutoCAD.

Los generadores de planos dibujan llamando a ``ModelSpace.AddLine``, ``AddText``, ``AddDimRotated``, etc. y luego
asignan propiedades (``Layer``, ``Linetype``, ``Alignment``...). Esta clase recibe exactamente esas llamadas, pero
escribe las entidades en un documento ``ezdxf``. Así el plano completo se arma en milisegundos, sin miles de llamadas
COM, y luego se importa en AutoCAD de una sola vez (``Document.Import``) o se guarda como archivo .dxf.

Se usa el mismo código de dibujo que con AutoCAD en vivo: capas, estilos, cotas nativas y alineaciones no cambian.
"""

from __future__ import annotations

import contextlib
import functools
import hashlib
import io
import math
from typing import Any, Dict, Iterator, List, Optional, Tuple

import ezdxf
from ezdxf.enums import TextEntityAlignment
from ezdxf.tools.standards import ISO_LTYPE_FACTOR, linetypes as _tipos_estandar

# acAlignment de AutoCAD → alineación de ezdxf (solo las que usan los generadores)
_ALINEACION = {
    0: TextEntityAlignment.LEFT, 1: TextEntityAlignment.CENTER, 2: TextEntityAlignment.RIGHT,
    4: TextEntityAlignment.MIDDLE, 9: TextEntityAlignment.MIDDLE_LEFT, 10: TextEntityAlignment.MIDDLE_CENTER,
    11: TextEntityAlignment.MIDDLE_RIGHT, 12: TextEntityAlignment.BOTTOM_LEFT, 13: TextEntityAlignment.BOTTOM_CENTER,
}
# Arrowhead*Type de AutoCAD → bloque de flecha DXF
_FLECHAS = {0: "", 3: "ARCHTICK", 4: "OBLIQUE", 5: "OPEN", 7: "DOT", 8: "DOTSMALL"}

# Tipos de línea que se crean a pedido (solo los que usa el plano): los estándar de ezdxf más la familia HIDDEN,
# en la misma escala ISO. Patrón: [longitud total, trazo, -espacio, ...].
_k = ISO_LTYPE_FACTOR
_TIPOS_LINEA: Dict[str, Tuple[str, List[float]]] = {
    nombre: (desc, patron) for nombre, desc, patron in _tipos_estandar(scale=_k) if nombre != "CONTINUOUS"}
_TIPOS_LINEA.update({
    "HIDDEN": ("Hidden __ __ __ __ __ __ __ __ __ __ __ __ __ __", [0.375 * _k, 0.25 * _k, -0.125 * _k]),
    "HIDDEN2": ("Hidden (.5x) _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _", [0.1875 * _k, 0.125 * _k, -0.0625 * _k]),
    "HIDDENX2": ("Hidden (2x) ____ ____ ____ ____ ____ ____", [0.75 * _k, 0.5 * _k, -0.25 * _k]),
})


def _xy(p: Any) -> Tuple[float, float]:
    """Coordenadas de un punto COM (VARIANT de pt3d) o de una secuencia."""
    v = getattr(p, "value", p)
    return float(v[0]), float(v[1])


def _lista(v: Any) -> List[Any]:
    """Elementos de un VARIANT de arreglo (o de una lista)."""
    return list(getattr(v, "value", v))


# ----------------------------------------------------------------------------
# Tablas: capas, estilos de texto y tipos de línea
# ----------------------------------------------------------------------------
class _Capa:
    def __init__(self, doc: "DocumentoDXF", nombre: str) -> None:
        object.__setattr__(self, "_capa", doc.dxf.layers.get(nombre) if doc.dxf.layers.has_entry(nombre) else doc.dxf.layers.add(nombre))
        object.__setattr__(self, "_doc", doc)

    def __setattr__(self, prop: str, val: Any) -> None:
        if prop == "Color":
            self._capa.color = int(val)
        elif prop == "Linetype":
            self._capa.dxf.linetype = self._doc.tipo_linea(str(val))
        elif prop == "Lineweight":
            self._capa.dxf.lineweight = int(val)


class _Capas:
    def __init__(self, doc: "DocumentoDXF") -> None:
        self._doc = doc

    def Item(self, nombre: str) -> _Capa:
        if not self._doc.dxf.layers.has_entry(nombre):
            raise KeyError(nombre)   # como COM: Item falla si no existe y el generador llama a Add
        return _Capa(self._doc, nombre)

    def Add(self, nombre: str) -> _Capa:
        return _Capa(self._doc, nombre)

    __call__ = Item


class _Estilo:
    def __init__(self, doc: "DocumentoDXF", nombre: str) -> None:
        estilos = doc.dxf.styles
        object.__setattr__(self, "nombre", nombre)
        object.__setattr__(self, "_estilo", estilos.get(nombre) if estilos.has_entry(nombre) else estilos.add(nombre, font="romans.shx"))
        object.__setattr__(self, "_doc", doc)

    def __setattr__(self, prop: str, val: Any) -> None:
        if prop == "fontFile":
            self._estilo.dxf.font = str(val)
        elif prop == "Width":
            self._estilo.dxf.width = float(val)
        elif prop == "ObliqueAngle":                       # radianes en COM, grados en DXF
            self._estilo.dxf.oblique = math.degrees(float(val))


class _Estilos:
    def __init__(self, doc: "DocumentoDXF") -> None:
        self._doc = doc

    def Item(self, nombre: str) -> _Estilo:
        if not self._doc.dxf.styles.has_entry(nombre):
            raise KeyError(nombre)
        return _Estilo(self._doc, nombre)

    def Add(self, nombre: str) -> _Estilo:
        return _Estilo(self._doc, nombre)


class _TiposLinea:
    def __init__(self, doc: "DocumentoDXF") -> None:
        self._doc = doc

    def Load(self, nombre: str, _archivo: str = "") -> None:
        self._doc.tipo_linea(nombre)


# ----------------------------------------------------------------------------
# Entidades: reciben las propiedades que asigna el generador
# ----------------------------------------------------------------------------
class _Entidad:
    """Entidad ya creada en el DXF: Layer, Linetype y LinetypeScale se aplican al momento."""

    def __init__(self, doc: "DocumentoDXF", ent: Any) -> None:
        object.__setattr__(self, "_doc", doc)
        object.__setattr__(self, "_ent", ent)

    def __setattr__(self, prop: str, val: Any) -> None:
        if prop == "Layer":
            self._ent.dxf.layer = str(val)
        elif prop == "Linetype":
            self._ent.dxf.linetype = self._doc.tipo_linea(str(val))
        elif prop == "LinetypeScale":
            self._ent.dxf.ltscale = float(val)
        elif prop == "Color":                              # índice ACI; 256 = de la capa
            self._ent.dxf.color = int(val)
        else:
            object.__setattr__(self, prop, val)

    def Update(self) -> None:
        pass


class _Texto(_Entidad):
    def __setattr__(self, prop: str, val: Any) -> None:
        if prop == "StyleName":
            self._ent.dxf.style = str(val)
            est = self._doc.dxf.styles.get(str(val)) if self._doc.dxf.styles.has_entry(str(val)) else None
            if est is not None:                            # como AutoCAD: el texto toma la inclinación y el ancho del estilo
                self._ent.dxf.oblique = float(est.dxf.get("oblique", 0.0))
                self._ent.dxf.width = float(est.dxf.get("width", 1.0))
        elif prop == "Alignment":
            object.__setattr__(self, "_alineacion", _ALINEACION.get(int(val), TextEntityAlignment.LEFT))
        elif prop == "TextAlignmentPoint":
            self._ent.set_placement(_xy(val), align=getattr(self, "_alineacion", TextEntityAlignment.LEFT))
        elif prop == "Rotation":                           # radianes, como en AutoCAD
            self._ent.dxf.rotation = math.degrees(float(val))
        else:
            super().__setattr__(prop, val)


class _Polilinea(_Entidad):
    def __setattr__(self, prop: str, val: Any) -> None:
        if prop == "Closed":
            self._ent.closed = bool(val)
        elif prop == "LinetypeGeneration":                 # el patrón del tipo de línea sigue de corrido por los vértices
            self._ent.dxf.flags = (self._ent.dxf.flags | 128) if val else (self._ent.dxf.flags & ~128)
        else:
            super().__setattr__(prop, val)

    def SetBulge(self, i: int, bulge: float) -> None:
        x, y, *_ = self._ent[i]
        self._ent[i] = (x, y, 0.0, 0.0, float(bulge))


class _Achurado:
    """Se arma al llamar Evaluate(): patrón, escala y contorno (círculo o polilínea) ya asignados."""

    def __init__(self, doc: "DocumentoDXF", patron: str) -> None:
        object.__setattr__(self, "_doc", doc)
        object.__setattr__(self, "_patron", patron)
        object.__setattr__(self, "_props", {"Layer": "0", "PatternScale": 1.0})
        object.__setattr__(self, "_bordes", [])

    def __setattr__(self, prop: str, val: Any) -> None:
        self._props[prop] = val

    def AppendOuterLoop(self, bucle: Any) -> None:
        self._bordes.extend(_lista(bucle))

    def Evaluate(self) -> None:
        h = self._doc.msp.add_hatch(dxfattribs={"layer": str(self._props["Layer"])})
        if self._patron.upper() == "SOLID":
            h.set_solid_fill(color=int(self._props.get("Color", 256)))   # 256: color de la capa
        else:
            h.set_pattern_fill(self._patron, scale=float(self._props["PatternScale"]), color=256)
        for b in self._bordes:
            ent = getattr(b, "_ent", None)
            if ent is None:
                continue
            if ent.dxftype() == "CIRCLE":
                c, r = ent.dxf.center, ent.dxf.radius
                h.paths.add_edge_path().add_arc((c.x, c.y), r, 0.0, 360.0)
            elif ent.dxftype() == "LWPOLYLINE":
                h.paths.add_polyline_path([(x, y, b_) for x, y, _s, _e, b_ in ent.get_points("xyseb")], is_closed=True)


class _Cota:
    """Cota rotada: se crea al llamar Update(), con todas las propiedades ya asignadas (como AddDimRotated + Update)."""

    def __init__(self, doc: "DocumentoDXF", p1: Any, p2: Any, linea: Any, rot: float) -> None:
        object.__setattr__(self, "_doc", doc)
        object.__setattr__(self, "_geo", (_xy(p1), _xy(p2), _xy(linea), math.degrees(float(rot))))
        object.__setattr__(self, "_props", {})

    def __setattr__(self, prop: str, val: Any) -> None:
        self._props[prop] = val

    def Update(self) -> None:
        p1, p2, linea, rot = self._geo
        pr = self._props
        estilo = self._doc.estilo_cota(
            texto=str(pr.get("TextStyle", "Standard")), altura=float(pr.get("TextHeight", 0.045)),
            flecha=_FLECHAS.get(int(pr.get("Arrowhead1Type", 3)), "ARCHTICK"), tam_flecha=float(pr.get("ArrowheadSize", 0.025)),
            color_lineas=int(pr.get("DimensionLineColor", 256)), color_ext=int(pr.get("ExtensionLineColor", 256)),
            color_texto=int(pr.get("TextColor", 256)), separacion=float(pr.get("TextGap", 0.008)),
            desfase_ext=float(pr.get("ExtensionLineOffset", 0.0)), extension_ext=float(pr.get("ExtensionLineExtend", 0.025)))
        dim = self._doc.msp.add_linear_dim(base=linea, p1=p1, p2=p2, angle=rot, text=str(pr.get("TextOverride", "<>")),
                                           dimstyle=estilo, dxfattribs={"layer": str(pr.get("Layer", "0"))})
        if "TextPosition" in pr:
            dim.set_location(_xy(pr["TextPosition"]), leader=False, relative=False)
        dim.render()
        if dim.dimension.dxf.get("text_midpoint") is None:    # texto suprimido (« »): el rótulo va aparte, al costado
            dim.dimension.dxf.text_midpoint = (*linea, 0.0)


@functools.lru_cache(maxsize=None)
def _patrones() -> Dict[str, Any]:
    from ezdxf.tools import pattern
    return pattern.load()


def _patron(nombre: str) -> List[Any]:
    """Definición del patrón en acadiso.pat (ezdxf)."""
    return _patrones()[nombre.upper()]


class _EspacioModelo:
    def __init__(self, doc: "DocumentoDXF") -> None:
        self._doc = doc

    @property
    def Count(self) -> int:
        return len(self._doc.msp)

    def AddLine(self, p1: Any, p2: Any) -> _Entidad:
        return _Entidad(self._doc, self._doc.msp.add_line(_xy(p1), _xy(p2)))

    def AddCircle(self, centro: Any, radio: float) -> _Entidad:
        return _Entidad(self._doc, self._doc.msp.add_circle(_xy(centro), float(radio)))

    def AddText(self, texto: str, p: Any, altura: float) -> _Texto:
        t = self._doc.msp.add_text(str(texto), height=float(altura))
        t.set_placement(_xy(p))
        return _Texto(self._doc, t)

    def AddLightWeightPolyline(self, coords: Any) -> _Polilinea:
        v = [float(c) for c in _lista(coords)]
        return _Polilinea(self._doc, self._doc.msp.add_lwpolyline(list(zip(v[0::2], v[1::2])), format="xy"))

    def AddHatch(self, _tipo: int, patron: str, _asociativo: bool) -> _Achurado:
        return _Achurado(self._doc, str(patron))

    def AddDimRotated(self, p1: Any, p2: Any, linea: Any, rot: float) -> _Cota:
        return _Cota(self._doc, p1, p2, linea, rot)


# ----------------------------------------------------------------------------
# Documento
# ----------------------------------------------------------------------------
class DocumentoDXF:
    """Documento DXF (R2010) con la interfaz COM que usan los generadores de planos."""

    def __init__(self) -> None:
        # Documento limpio: sin los estilos de texto ni de cota de ejemplo de ezdxf, que pasarían al dibujo de destino
        # al importarlo. Los tipos de línea, el estilo ROMANS y el estilo de cota se crean solo cuando el plano los usa.
        self.dxf = ezdxf.new("R2010", setup=False)
        self.dxf.header["$INSUNITS"] = 0                    # sin unidades: AutoCAD no escala el plano al insertarlo
        self.dxf.header["$MEASUREMENT"] = 1
        self.msp = self.dxf.modelspace()
        self.ModelSpace = _EspacioModelo(self)
        self.Layers = _Capas(self)
        self.TextStyles = _Estilos(self)
        self.Linetypes = _TiposLinea(self)
        self.ActiveLayer: Any = None
        self.ActiveTextStyle: Any = None
        self._estilos_cota: Dict[str, str] = {}

    def Regen(self, _modo: int = 1) -> None:
        pass

    def achurado_patron(self, bucles: List[List[Tuple[float, float]]], patron: str, escala: float, angulo: float,
                        capa: str, color: int = 256) -> None:
        """HATCH con un patrón de acadiso.pat (las definiciones de ezdxf, las mismas que dibuja la app: lib/
        patronesAchurado.ts); los bucles interiores son huecos (estilo Normal, par-impar). ``color``: ACI; 256, el de la capa."""
        h = self.msp.add_hatch(dxfattribs={"layer": capa})
        if patron.upper() == "SOLID":                       # puntas de flecha y puntos de las llamadas
            h.set_solid_fill(color=color)
        else:
            h.set_pattern_fill(patron, color=color, angle=float(angulo), scale=float(escala), definition=_patron(patron))
        for b in bucles:
            h.paths.add_polyline_path(b, is_closed=True)

    @contextlib.contextmanager
    def en_bloque(self, nombre: str, punto: Tuple[float, float]) -> Iterator[None]:
        """Lo que se dibuje dentro queda en el bloque ``nombre``, insertado una vez en ``punto``: en AutoCAD es una sola
        pieza, que se mueve o se copia entera y se edita como bloque o descompuesta."""
        espacio = self.msp
        self.msp = self.dxf.blocks.new(nombre)
        try:
            yield
        finally:
            self.msp = espacio
        ref = self.msp.add_blockref(nombre, punto)
        campos = {a.dxf.tag: a.dxf.text for a in self.dxf.blocks.get(nombre).query("ATTDEF")}
        if campos:
            ref.add_auto_attribs(campos)

    def campo(self, tag: str, pregunta: str, texto: str, p: Tuple[float, float], altura: float, capa: str, estilo: str,
              centrado: bool) -> None:
        """Dato que se llena en AutoCAD con doble clic en el bloque (atributo): ``pregunta`` es su nombre en la lista."""
        a = self.msp.add_attdef(tag, text=texto, height=altura, dxfattribs={"layer": capa, "style": estilo, "prompt": pregunta})
        est = self.dxf.styles.get(estilo)
        a.dxf.oblique, a.dxf.width = float(est.dxf.get("oblique", 0.0)), float(est.dxf.get("width", 1.0))
        a.set_placement(p, align=TextEntityAlignment.MIDDLE_CENTER if centrado else TextEntityAlignment.LEFT)

    def configurar_ploteo(self, x: float, y: float, hoja: Tuple[float, float], mm: float, plotter: str, papel: str, estilo: str) -> None:
        """La hoja con su esquina superior izquierda en (x, y), lista para imprimir al abrir el .dxf (GeneradorPlanoMurosAutoCAD.
        configurar_ploteo)."""
        self.dxf.modelspace().dxf_layout.dxf.update({
            "plot_configuration_file": plotter, "paper_size": papel, "paper_width": hoja[0], "paper_height": hoja[1],
            "left_margin": 0.0, "right_margin": 0.0, "top_margin": 0.0, "bottom_margin": 0.0,
            "plot_window_x1": x, "plot_window_y1": y - hoja[1] * mm, "plot_window_x2": x + hoja[0] * mm, "plot_window_y2": y,
            "scale_numerator": 1.0, "scale_denominator": mm, "plot_paper_units": 1, "plot_rotation": 0, "plot_type": 4,
            "current_style_sheet": estilo, "plot_layout_flags": 4 | 32 | 128 | 1024})   # centrado, con estilos y grosores, espacio modelo

    def campo_parrafo(self, tag: str, pregunta: str, texto: str, p: Tuple[float, float], altura: float, capa: str, estilo: str,
                      centrado: bool, ancho: float, interlinea: float) -> None:
        """Como ``campo``, de varios renglones: el dato se parte solo al ``ancho`` y queda centrado en altura en p (a la izquierda
        de su casilla o en su centro)."""
        from ezdxf.entities import MText
        self.dxf.dxfversion = "R2018"                       # los atributos de varios renglones no existen en el DXF anterior
        a = self.msp.add_attdef(tag, dxfattribs={"layer": capa, "prompt": pregunta})
        a.embed_mtext(MText.new(dxfattribs={
            "layer": capa, "style": estilo, "char_height": altura, "width": ancho, "insert": p, "attachment_point": 5 if centrado else 4,
            "line_spacing_style": 2, "line_spacing_factor": interlinea}, doc=self.dxf))
        a.dxf.text = texto
        a._embedded_mtext.text = texto                      # type: ignore[union-attr]

    def recortar_x(self, xa: float, xb: float, desde: int = 0) -> None:
        """Deja solo lo que cae entre las abscisas ``xa`` y ``xb`` (un tramo de una viga): recorta líneas y polilíneas en
        esos bordes y quita textos, círculos, achurados y cotas que quedan fuera. Solo toca las entidades desde ``desde``."""
        tol = 1e-6

        def dentro(x: float) -> bool:
            return xa - tol <= x <= xb + tol

        def recortar_segmento(p: Tuple[float, float], q: Tuple[float, float]) -> Optional[Tuple[Tuple[float, float], Tuple[float, float]]]:
            (x1, y1), (x2, y2) = p, q
            if max(x1, x2) < xa - tol or min(x1, x2) > xb + tol:
                return None

            def en(x: float) -> Tuple[float, float]:
                return (x, y1 + (y2 - y1) * (x - x1) / (x2 - x1)) if abs(x2 - x1) > 1e-12 else (x, y1)
            a = p if dentro(x1) else en(xa if x1 < xa else xb)
            b = q if dentro(x2) else en(xa if x2 < xa else xb)
            return a, b

        for e in list(self.msp)[desde:]:
            t = e.dxftype()
            if t == "LINE":
                s = recortar_segmento((e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y))
                if s is None:
                    self.msp.delete_entity(e)
                else:
                    e.dxf.start, e.dxf.end = (s[0][0], s[0][1], 0), (s[1][0], s[1][1], 0)
            elif t == "LWPOLYLINE":
                pts = [(x, y) for x, y, *_ in e.get_points("xy")]
                if all(dentro(x) for x, _ in pts):
                    continue
                if e.closed:
                    pts.append(pts[0])
                atr = {"layer": e.dxf.layer, "linetype": e.dxf.get("linetype", "BYLAYER"), "ltscale": e.dxf.get("ltscale", 1.0)}
                for p, q in zip(pts[:-1], pts[1:]):
                    s = recortar_segmento(p, q)
                    if s is not None:
                        self.msp.add_line(s[0], s[1], dxfattribs=atr)
                self.msp.delete_entity(e)
            elif t in ("TEXT", "MTEXT", "INSERT"):
                if not dentro(e.dxf.insert.x):
                    self.msp.delete_entity(e)
            elif t in ("CIRCLE", "ARC"):
                if not dentro(e.dxf.center.x):
                    self.msp.delete_entity(e)
            elif t == "DIMENSION":
                if not (dentro(e.dxf.defpoint2.x) and dentro(e.dxf.defpoint3.x)):
                    self.msp.delete_entity(e)
            elif t == "HATCH":                          # rellenos de barras (borde circular) y achurados
                from ezdxf import bbox
                caja = bbox.extents([e])
                if caja.has_data and not (dentro(caja.extmin.x) and dentro(caja.extmax.x)):
                    self.msp.delete_entity(e)

    def tipo_linea(self, nombre: str) -> str:
        """Nombre válido de tipo de línea (HIDDEN, DASHED, CENTER...), creado en el DXF si aún no está; uno desconocido
        se reemplaza por el de la capa."""
        bajo = (nombre or "").lower()
        if bajo in ("", "bylayer"):
            return "BYLAYER"
        if bajo in ("continuous", "byblock"):
            return "Continuous" if bajo == "continuous" else "BYBLOCK"
        for lt in self.dxf.linetypes:
            if lt.dxf.name.lower() == bajo:
                return lt.dxf.name
        clave = nombre.upper()
        if clave not in _TIPOS_LINEA:
            return "BYLAYER"
        desc, patron = _TIPOS_LINEA[clave]
        self.dxf.linetypes.new(clave, dxfattribs={"description": desc, "pattern": patron})
        return clave

    def estilo_cota(self, **v: Any) -> str:
        """Estilo de cota con estas propiedades (uno por combinación; el nombre lleva una huella para no chocar con
        estilos homónimos del dibujo de destino)."""
        clave = repr(sorted(v.items()))
        if clave in self._estilos_cota:
            return self._estilos_cota[clave]
        nombre = "SD_COTAS_" + hashlib.md5(clave.encode()).hexdigest()[:6].upper()
        texto = v["texto"] if self.dxf.styles.has_entry(v["texto"]) else "Standard"
        self.dxf.dimstyles.new(nombre, dxfattribs={
            "dimtxsty": texto, "dimtxt": v["altura"], "dimblk": v["flecha"], "dimblk1": v["flecha"], "dimblk2": v["flecha"],
            "dimsah": 0, "dimasz": v["tam_flecha"], "dimtsz": 0.0, "dimclrd": v["color_lineas"], "dimclre": v["color_ext"],
            "dimclrt": v["color_texto"], "dimgap": v["separacion"], "dimexo": v["desfase_ext"], "dimexe": v["extension_ext"],
            "dimtad": 1, "dimtih": 0, "dimtoh": 0, "dimscale": 1.0, "dimlfac": 1.0, "dimdec": 2, "dimzin": 0,
        })
        self._estilos_cota[clave] = nombre
        return nombre

    # Salidas
    def texto(self) -> str:
        """Contenido del archivo .dxf."""
        buf = io.StringIO()
        self.dxf.write(buf)
        return buf.getvalue()

    def guardar(self, ruta: str) -> None:
        self.dxf.saveas(ruta)


def entidades(doc: DocumentoDXF) -> List[str]:
    """Tipos DXF de las entidades del espacio modelo (para pruebas y estadísticas)."""
    return [e.dxftype() for e in doc.msp]
