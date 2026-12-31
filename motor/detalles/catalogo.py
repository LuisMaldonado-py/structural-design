# -*- coding: utf-8 -*-
"""
Catálogo de detalles típicos: nombre, categoría y cómo se arma cada uno. ``dxf`` los entrega sueltos o en una lámina, con
las capas y estilos de «Exportar a AutoCAD».

    python -m motor.detalles.catalogo <carpeta>     → un .dxf por detalle y «Detalles típicos.dxf» con todos
"""
from __future__ import annotations

import functools
import hashlib
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from ..cad.autocad_muro_engine import (ALTURAS_PLANO, CAPAS_PLANO, ESTILO_PLOTEO, PLOTTER, GeneradorPlanoMurosAutoCAD,
                                       papel_sin_margen)
from ..cad.dxf_documento import DocumentoDXF

from . import anclajes, ductos, especificaciones as esp, losas_muros, membrete, nudos, tabiques, traslapes
from .lienzo import Lienzo


@dataclass(frozen=True)
class Detalle:
    clave: str
    nombre: str
    categoria: str
    armar: Callable[[], Lienzo]
    en_origen: bool = False           # el clic es el (0, 0) del detalle, no su esquina superior izquierda
    punto: str = "el punto de inserción"
    hoja: Optional[Tuple[float, float]] = None   # mm: es una lámina completa y se deja lista para imprimir


CATALOGO: Tuple[Detalle, ...] = (
    Detalle("lamina_a1", "Lámina A1 con membrete", "Lámina", membrete.lamina_a1, punto="la esquina superior izquierda de la hoja", hoja=membrete.HOJA),
    Detalle("membrete", "Membrete", "Lámina", membrete.membrete, en_origen=True, punto="la esquina inferior derecha del marco de la lámina"),
    Detalle("normativas_cargas", "Normativas y cargas", "Especificaciones", esp.normativas_y_cargas),
    Detalle("parametros_sismicos", "Parámetros sísmicos", "Especificaciones", esp.parametros_sismicos),
    Detalle("cimentacion", "Condiciones de cimentación", "Especificaciones", esp.condiciones_cimentacion),
    Detalle("concreto", "Concreto", "Especificaciones", esp.concreto),
    Detalle("albanileria", "Albañilería confinada", "Especificaciones", esp.albanileria),
    Detalle("notas_generales", "Notas generales y nomenclaturas", "Especificaciones", esp.notas_generales),
    Detalle("longitudes_traslape", "Longitudes de traslape", "Traslapes", esp.longitudes_traslape),
    Detalle("traslapes_vigas", "Traslapes en vigas de entrepiso", "Traslapes", traslapes.vigas_entrepiso),
    Detalle("traslapes_losas", "Traslapes en losas y vigas sobre vigas", "Traslapes", traslapes.losas_y_vigas),
    Detalle("traslapes_vigas_cimentacion", "Traslapes en vigas de cimentación", "Traslapes", traslapes.vigas_cimentacion),
    Detalle("traslapes_columnas", "Traslapes en columnas", "Traslapes", traslapes.columnas),
    Detalle("empalmes_ls02", "LS-02 Empalmes en vigas sobre vigas y losas", "Traslapes", traslapes.empalmes_ls02),
    Detalle("ganchos", "Ganchos estándar y diámetros de doblado", "Anclajes", esp.ganchos),
    Detalle("anclaje_vigas", "Anclaje típico de vigas", "Anclajes", anclajes.vigas),
    Detalle("anclaje_cimentacion", "Anclaje de cimentación en placa o columna", "Anclajes", anclajes.cimentacion),
    Detalle("anclaje_columna_cimiento", "Anclaje de columna en cimiento corrido", "Anclajes", anclajes.columna_en_cimiento),
    Detalle("columna_zapata", "Anclaje de fierro de columnas en zapata", "Anclajes", nudos.columna_en_zapata),
    Detalle("placa_zapata", "Anclaje de placa en zapata", "Anclajes", nudos.placa_en_zapata),
    Detalle("columna_viga", "Columna que nace en viga peraltada o losa maciza", "Anclajes", nudos.columna_en_viga),
    Detalle("zapata", "Detalle típico de zapata", "Nudos y cambios de sección", nudos.zapata_tipica),
    Detalle("cambio_seccion_vigas", "Cambio de sección en vigas", "Nudos y cambios de sección", nudos.cambio_seccion_vigas),
    Detalle("cambio_seccion_columnas", "Cambio de sección en columnas y placas", "Nudos y cambios de sección", nudos.cambio_seccion_columnas),
    Detalle("cruce_vigas", "Estribos en cruce de vigas", "Nudos y cambios de sección", nudos.cruce_vigas),
    Detalle("aligerado", "Sección típica de losa aligerada", "Losas", losas_muros.aligerado),
    Detalle("refuerzo_ls01", "LS-01 Posición del refuerzo", "Losas", losas_muros.posicion_refuerzo),
    Detalle("transicion", "Transición losa aligerada - losa maciza", "Losas", losas_muros.transicion),
    Detalle("malla_aligerado", "Anclaje de malla de losa maciza en losa aligerada", "Losas", losas_muros.malla_en_aligerado),
    Detalle("columneta_aligerado", "Retiro de ladrillo de techo para izaje de columneta", "Losas", losas_muros.columneta_en_aligerado),
    Detalle("ducto_viga", "Ducto en losa junto a una viga", "Losas", ductos.junto_a_viga),
    Detalle("ducto_placa", "Ducto en losa junto a una placa", "Losas", ductos.junto_a_placa),
    Detalle("ducto_maciza", "Ducto en losa maciza", "Losas", ductos.en_losa_maciza),
    Detalle("independizacion", "Independización de tabiques", "Muros y tabiques", tabiques.independizacion),
    Detalle("junta", "Detalle de junta", "Muros y tabiques", tabiques.junta),
    Detalle("arriostre", "Arriostre vertical en columnetas", "Muros y tabiques", tabiques.arriostre_columneta),
    Detalle("arriostres_solera", "Arriostres de tabiques con solera", "Muros y tabiques", tabiques.arriostres),
    Detalle("batea", "Batea para tabiquería sobre terreno natural", "Muros y tabiques", tabiques.batea),
    Detalle("cerco", "Cerco perimétrico", "Muros y tabiques", tabiques.cerco),
    Detalle("muro_portante", "Muro portante de albañilería", "Muros y tabiques", tabiques.muro_portante),
    Detalle("conexion_dentada", "Muro portante - conexión dentada", "Muros y tabiques", tabiques.conexion_dentada),
    Detalle("muro_tuberia", "Reforzamiento de muro en cruce de tubería", "Muros y tabiques", losas_muros.muro_tuberia),
)
POR_CLAVE: Dict[str, Detalle] = {d.clave: d for d in CATALOGO}


def dxf(claves: Sequence[str], estilos: Optional[Dict[str, Any]] = None, alto: float = 14.2, sep: float = 0.80) -> DocumentoDXF:
    """Los detalles pedidos en un DXF: uno solo, con su esquina superior izquierda en (0, 0); varios, en columnas de hasta
    ``alto`` m (el de una lámina A1 a 1:25), una tras otra."""
    g = GeneradorPlanoMurosAutoCAD(estilos=estilos)
    doc = g.nuevo_dxf()
    planos = [POR_CLAVE[c].armar().plano() for c in claves]
    x = y = columna = 0.0
    for p in planos:
        x0, y0, x1, y1 = p["caja"]
        if y < 0 and -y + (y1 - y0) > alto:
            x, y, columna = x + columna + sep, 0.0, 0.0
        # Sueltos (sin bloque) no hay campos: lo que falta llenar queda en blanco
        g.dibujar_placa({**p, "textos": [t for t in p["textos"] if t["texto"]]}, x - x0, y - y1)          # type: ignore[arg-type]
        y -= (y1 - y0) + sep
        columna = max(columna, x1 - x0)
    return doc


# ------------------------------------------------------------------------------------------------------------- para la app
@functools.lru_cache(maxsize=None)
def _plano(clave: str) -> Dict[str, Any]:
    return POR_CLAVE[clave].armar().plano()


def lista() -> List[Dict[str, Any]]:
    """El catálogo completo, cada detalle con su plano de primitivas: lo que la app muestra es lo que se inserta."""
    return [{"clave": d.clave, "nombre": d.nombre, "categoria": d.categoria, "plano": _plano(d.clave)} for d in CATALOGO]


def _en_bloque(g: GeneradorPlanoMurosAutoCAD, clave: str, estilos: Optional[Dict[str, Any]], x: float, y: float) -> Dict[str, Any]:
    """Dibuja el detalle como un bloque con su esquina superior izquierda (o su origen) en (x, y). El nombre lleva una huella de su
    contenido y sus capas: si una versión nueva lo cambia, AutoCAD no reutiliza el bloque anterior del dibujo."""
    p = _plano(clave)
    huella = hashlib.md5(json.dumps([p, estilos], sort_keys=True).encode()).hexdigest()[:4].upper()
    x0, _, _, y1 = (0.0,) * 4 if POR_CLAVE[clave].en_origen else p["caja"]
    campos = [t for t in p["textos"] if t.get("campo")]
    with g.doc.en_bloque(f"{POR_CLAVE[clave].nombre} - {huella}", (x, y)):
        g.dibujar_placa({**p, "textos": [t for t in p["textos"] if not t.get("campo")]}, -x0, -y1)      # type: ignore[arg-type]
        for t in campos:
            if t.get("fuente") == "arial":
                g.doc.campo_parrafo(t["campo"], t["pregunta"], t["texto"], (t["p"][0] - x0, t["p"][1] - y1), t["h"], g._c(CAPAS_PLANO[t["capa"]]),
                                    g.estilo_arial(), t["alinear"] == "centro", t["largo"], t["interlinea"])
                continue
            h = ALTURAS_PLANO[t["altura"]]
            g.doc.campo(t["campo"], t["pregunta"], t["texto"], (t["p"][0] - x0, t["p"][1] - y1), g.alturas.get(h, h),
                        g._c(CAPAS_PLANO[t["capa"]]), g.estilo_texto, t["alinear"] == "centro")
    return {"generado": True}


def generar_plano_detalle(clave: str, estilos: Optional[Dict[str, Any]] = None,
                          punto: Optional[Tuple[float, float, float]] = None) -> Dict[str, Any]:
    """Inserta el detalle en el AutoCAD activo, donde se haga clic. Nunca lanza excepción: retorna el estado."""
    nombre = POR_CLAVE[clave].nombre
    try:
        g = GeneradorPlanoMurosAutoCAD(estilos=estilos)
        estado = g.insertar_plano(lambda x, y: _en_bloque(g, clave, estilos, x, y), punto, f"Seleccione {POR_CLAVE[clave].punto} ({nombre}):")
        if estado.get("generado"):
            estado["mensaje"] = f"«{nombre}» insertado en AutoCAD."
            hoja = POR_CLAVE[clave].hoja
            if hoja:
                x, y = estado["punto_insercion"]
                try:
                    cfg = g.configurar_ploteo("Lámina A1", x, y, hoja, membrete.MM)
                    estado["mensaje"] = f"Lámina A1 insertada y lista para imprimir: Ctrl+P, configuración «{cfg}»."
                except Exception as exc:
                    estado["mensaje"] = f"Lámina A1 insertada, pero no se pudo configurar el ploteo ({exc}): elija la ventana por el borde de la hoja, A1, 1 mm = {membrete.MM}."
        return estado
    except Exception as exc:   # AutoCAD cerrado, sin documento, etc.
        return {"generado": False, "mensaje": f"No se pudo dibujar en AutoCAD: {exc}"}


def generar_dxf_detalle(clave: str, estilos: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """El detalle como texto .dxf (sin AutoCAD)."""
    nombre = POR_CLAVE[clave].nombre
    try:
        g = GeneradorPlanoMurosAutoCAD(estilos=estilos)
        doc = g.nuevo_dxf()
        _en_bloque(g, clave, estilos, 0.0, 0.0)
        hoja = POR_CLAVE[clave].hoja
        if hoja:
            doc.configurar_ploteo(0.0, 0.0, hoja, membrete.MM, PLOTTER, papel_sin_margen(hoja), ESTILO_PLOTEO)
        return {"generado": True, "contenido": doc.texto(), "mensaje": f"«{nombre}» listo como .dxf."}
    except Exception as exc:
        return {"generado": False, "mensaje": f"No se pudo generar el DXF: {exc}"}


def guardar(carpeta: Path) -> List[Path]:
    carpeta.mkdir(parents=True, exist_ok=True)
    rutas = []
    for d in CATALOGO:
        rutas.append(carpeta / f"{d.nombre}.dxf")
        dxf([d.clave]).guardar(str(rutas[-1]))
    rutas.append(carpeta / "Detalles típicos.dxf")
    dxf([d.clave for d in CATALOGO]).guardar(str(rutas[-1]))
    return rutas


if __name__ == "__main__":
    for r in guardar(Path(sys.argv[1])):
        print(r)
