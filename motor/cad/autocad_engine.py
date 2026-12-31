"""
MÓDULO DE GENERACIÓN DE PLANOS ESTRUCTURALES EN AUTOCAD (ACI 318 / E.060)
========================================================================
Genera planos de armado de vigas de concreto armado siguiendo fielmente
el estándar constructivo oficial de referencia:
  - Capas oficiales de ingeniería estructural normalizadas:
      * - SECCIONES - CASCOS             (Color 12 Rojo oscuro - Concreto)
      * - SECCIONES - REFUERZO            (Color 9 Gris claro - Barras longitudinales y estribos de corte)
      * - SECCIONES - ESTRIBOS (ELEVACION)(Color 8 Gris - Estribos en elevación)
      * - SECCIONES - COTAS               (Color 3 Verde - Cotas)
      * - SECCIONES - COTAS - TEXTO       (Color 14 Granate - Texto de cotas)
      * - SECCIONES - EJE                 (Color 4 Cian segmentado - Eje de la viga)
      * - SECCIONES - ACHURADO            (Color 4 Cian - Vigas que cruzan)
      * - GENERAL - TEXTOS - GENERALES    (Color 11 Salmón - Textos fierro y estribos)
      * - GENERAL - TEXTOS - SUBTITULOS   (Color 2 Amarillo - Títulos de viga)
  - Cotas NATIVAS de AutoCAD (AcDbRotatedDimension) con patas cortas (stubs de 6 cm)
    y ticks a 45° que no tocan la viga ni las columnas.
  - Cotas inferiores de columnas y luz libre alineadas en una SOLA línea horizontal continua.
  - Título de viga (%%UVS1-13 (.30x.55)) alineado a la izquierda, enrasado con la cara exterior.
  - Estribos en elevación segmentados (HIDDEN), mientras que en cortes transversales son CONTINUOS.
  - Anclaje de armadura según condición de tramo (inicial, central, final, único) con gancho simple o barra recta.
  - Sin marcas de 'CORTE 1-1' ni símbolos 'A-A' sobre la viga.
"""

import math
import os
import tempfile
from typing import Any, Callable, Dict, Optional, Sequence, Tuple
import time
import win32com.client
import pythoncom

from .dxf_documento import DocumentoDXF
from .rotulo_armado import ESTRIBO, dibujar_rotulo

# ==============================================================================
# DEFINICIÓN EXACTA DE CAPAS NORMALIZADAS
# ==============================================================================
LAY_CONCRETO  = "- SECCIONES - CASCOS"
LAY_ACERO     = "- SECCIONES - REFUERZO"
LAY_ESTRIBOS  = "- SECCIONES - ESTRIBOS (ELEVACION)"
LAY_COTAS     = "- SECCIONES - COTAS"
LAY_TEXTO_GEN = "- GENERAL - TEXTOS - GENERALES"
LAY_TITULOS   = "- GENERAL - TEXTOS - SUBTITULOS"
LAY_TEXTO_COTA = "- SECCIONES - COTAS - TEXTO"
LAY_EJE       = "- SECCIONES - EJE"
LAY_ACHURADO  = "- SECCIONES - ACHURADO"
LAY_TERRENO   = "- GENERAL - TERRENO"
LAY_CUADRO    = "- GENERAL - CUADROS"                  # marco de los cuadros de columnas y de placas
# Plantas (losas y cimentación)
LAY_EJES_PLANTA = "- PLANTA - EJES"
LAY_COLUMNAS_PLANTA = "- PLANTA - COLUMNAS Y PLACAS"
LAY_ACHURADO_PLANTA = "- PLANTA - COLUMNAS Y PLACAS - ACHURADO"   # concreto cortado en planta: fino, en su amarillo
LAY_VIGAS_PLANTA = "- PLANTA - VIGAS"
LAY_NOMBRES_VIGAS = "- PLANTA - VIGAS - NOMBRES"
LAY_NERVADURAS = "- LOSAS - NERVADURAS"
LAY_ACERO_PLANTA = "- PLANTA - REFUERZO"           # acero de losas y zapatas en planta: línea delgada
LAY_ZAPATAS   = "- CIMENTACION - ZAPATAS"
LAY_VIGAS_CIM = "- CIMENTACION - VIGAS"
LAY_TEXTO_CIM = "- CIMENTACION - TEXTOS"
LAY_ALBANILERIA = "- ALBAÑILERIA - MUROS"              # ladrillo de los muros (elevación, corte y huella en planta)

CAPAS_OFICIALES = {
    LAY_CONCRETO:  {'color': 1,  'linetype': 'Continuous', 'lineweight': 30},  # Rojo (ACI 1)
    LAY_ACERO:     {'color': 9,  'linetype': 'Continuous', 'lineweight': 30},  # Gris claro (más de 0.25: AutoCAD lo muestra grueso)
    LAY_ESTRIBOS:  {'color': 8,  'linetype': 'Continuous', 'lineweight': 13},  # Gris
    LAY_COTAS:     {'color': 3,  'linetype': 'Continuous', 'lineweight': 13},  # Verde
    LAY_TEXTO_COTA: {'color': 1,  'linetype': 'Continuous', 'lineweight': 13},  # Rojo (ACI 1)
    LAY_TEXTO_GEN: {'color': 11, 'linetype': 'Continuous', 'lineweight': 15},  # Salmón (ACI 11)
    LAY_TITULOS:   {'color': 2,  'linetype': 'Continuous', 'lineweight': 30},  # Amarillo
    LAY_EJE:       {'color': 4,  'linetype': 'DASHED',     'lineweight': 9},   # Cian segmentado
    LAY_ACHURADO:  {'color': 4,  'linetype': 'Continuous', 'lineweight': 9},   # Cian
    LAY_TERRENO:   {'color': 221, 'linetype': 'Continuous', 'lineweight': 9},  # Rosa: terreno, rellenos, falso piso
    LAY_CUADRO:    {'color': 2,  'linetype': 'Continuous', 'lineweight': 18},  # Amarillo
    LAY_EJES_PLANTA: {'color': 3, 'linetype': 'DASHED',    'lineweight': 9},   # Verde: ejes y burbujas
    LAY_COLUMNAS_PLANTA: {'color': 2, 'linetype': 'Continuous', 'lineweight': 40},  # Amarillo, más gruesas que las vigas
    LAY_ACHURADO_PLANTA: {'color': 2, 'linetype': 'Continuous', 'lineweight': 5},  # Amarillo, fino: solo el contorno resalta
    LAY_VIGAS_PLANTA: {'color': 7, 'linetype': 'Continuous', 'lineweight': 13},  # Blanco
    LAY_NOMBRES_VIGAS: {'color': 6, 'linetype': 'Continuous', 'lineweight': 13},  # Magenta
    LAY_NERVADURAS: {'color': 8, 'linetype': 'Continuous', 'lineweight': 5},  # Gris: más oscuro y fino que el acero
    LAY_ACERO_PLANTA: {'color': 9, 'linetype': 'Continuous', 'lineweight': 13},  # Gris claro, delgado: en planta solo resaltan columnas y placas
    LAY_ZAPATAS:   {'color': 6,  'linetype': 'Continuous', 'lineweight': 18},  # Magenta
    LAY_VIGAS_CIM: {'color': 5,  'linetype': 'Continuous', 'lineweight': 18},  # Azul
    LAY_TEXTO_CIM: {'color': 153, 'linetype': 'Continuous', 'lineweight': 13},  # Azul acero
    LAY_ALBANILERIA: {'color': 30, 'linetype': 'Continuous', 'lineweight': 9},  # Naranja, fino
}
OBLICUO_TEXTOS = 15.0  # grados, textos en cursiva

# Alturas de texto normalizadas (reducidas en 2 puntos para escala 1:25)
H_TXT_GEN     = 0.0450  # Textos de armadura longitudinal y estribos (~1.8 mm en papel)
H_TXT_DIM     = 0.0450  # Cotas de dimensiones (~1.8 mm en papel)
H_TXT_TITULO  = 0.0950  # Título principal de viga (~3.8 mm en papel)
H_TXT_ACERO   = 0.0340  # Rótulos de acero y estribos, datos de zapatas y cotas de los elementos: 3/4 del texto (planoMuro.ts: H_ACERO)
R_BAR_SEC     = 0.0100  # Radio geométrico de varillas en corte transversal (10 mm)


# ==============================================================================
# FUNCIONES AUXILIARES DE COM, FORMATO Y GEOMETRÍA
# ==============================================================================
def pt3d(x, y, z=0.0):
    """Crea una tupla de coordenadas 3D para AutoCAD COM."""
    return win32com.client.VARIANT(
        pythoncom.VT_ARRAY | pythoncom.VT_R8,
        [float(x), float(y), float(z)]
    )


def safe_com(fn, default=None):
    """Ejecuta una llamada COM de forma segura sin interrumpir la ejecución."""
    try:
        return fn()
    except Exception:
        return default


def set_prop_seguro(obj, prop_name, val):
    """Asigna una propiedad a un objeto COM protegiendo contra excepciones."""
    if obj is None:
        return False
    try:
        setattr(obj, prop_name, val)
        return True
    except Exception:
        return False


def formatear_cota(val):
    """
    Formatea cotas al estilo exacto de planos peruanos:
    Valores < 1.0 se expresan sin cero inicial (.75, .50, .30, .25).
    Valores >= 1.0 se expresan con 2 decimales (1.20, 2.31, 3.50).
    Espaciamientos en múltiplos de 2.5 cm conservan el tercer decimal (.075, .125).
    """
    v = round(float(val), 3)
    s = f"{v:.3f}" if abs(v * 100.0 - round(v * 100.0)) > 1e-6 else f"{v:.2f}"
    if s.startswith("0."):
        return s[1:]
    return s


def limpiar_diametro_cad(txt):
    """Reemplaza caracteres como Ø, ø, Diam., etc. por el código oficial de AutoCAD %%C, y el ² por su código Unicode
    (\\U+00B2), que AutoCAD dibuja también con ROMANS."""
    if not txt:
        return ""
    s = str(txt)
    for k in ["Ø", "ø", "Diam.", "diam.", "DIAM."]:
        s = s.replace(k, "%%C")
    return s.replace("²", "\\U+00B2")


def combinar_textos_armadura(txt_base, txt_adic):
    """Combina texto continuo con texto adicional evitando imprimir '+ -'."""
    b = limpiar_diametro_cad(txt_base).strip()
    a = limpiar_diametro_cad(txt_adic).strip() if txt_adic else ""
    if a and a not in ('-', '--', 'none', 'None', '0', ''):
        return f"{b} + {a}"
    return b


# ==============================================================================
# CLASE PRINCIPAL: GENERADOR DE PLANO AUTOCAD
# ==============================================================================
class GeneradorPlanoAutoCAD:
    """Automatiza el dibujo de planos de vigas en AutoCAD con estándar profesional."""

    def __init__(self, escala=25.0, estilos=None):
        self.app = None
        self.doc = None
        self.ms = None
        self.escala = float(escala)
        # Capas y estilos (los normalizados por defecto; «Exportar a AutoCAD» del frontend los reemplaza)
        self.mapa_capas = {}
        self.capas_def = {k: dict(v) for k, v in CAPAS_OFICIALES.items()}
        self.aplicar_grosor = True              # los grosores de la plantilla se aplican siempre (con «Ver grosores» se notan)
        self.estilo_texto = "ROMANS"
        self.fuente = "romans.shx"
        self.factor_ancho = 1.0
        self.oblicuo = math.radians(OBLICUO_TEXTOS)
        self.alturas = {}
        self.cota_altura = H_TXT_DIM
        self.cota_flecha = 0.025
        # Cotas de los elementos y su acero (vigas, columnas, secciones): texto a H_TXT_ACERO; las de la planta (ejes), no
        self.cotas_detalle = True
        if estilos:
            self.aplicar_estilos(estilos)

    # Capas lógicas del motor → claves del diálogo «Exportar a AutoCAD»
    CLAVES_CAPA = {"concreto": LAY_CONCRETO, "acero": LAY_ACERO, "estribos": LAY_ESTRIBOS, "cotas": LAY_COTAS,
                   "rotulos": LAY_TEXTO_GEN, "titulos": LAY_TITULOS, "texto_cotas": LAY_TEXTO_COTA, "eje": LAY_EJE,
                   "achurado": LAY_ACHURADO, "terreno": LAY_TERRENO, "cuadro": LAY_CUADRO, "ejes_planta": LAY_EJES_PLANTA,
                   "columnas_planta": LAY_COLUMNAS_PLANTA, "vigas_planta": LAY_VIGAS_PLANTA, "nombres_vigas": LAY_NOMBRES_VIGAS,
                   "nervaduras": LAY_NERVADURAS, "zapatas": LAY_ZAPATAS, "vigas_cimentacion": LAY_VIGAS_CIM,
                   "texto_cimentacion": LAY_TEXTO_CIM, "albanileria": LAY_ALBANILERIA,
                   "acero_planta": LAY_ACERO_PLANTA, "achurado_planta": LAY_ACHURADO_PLANTA}

    def aplicar_estilos(self, estilos):
        """Capas (nombre, color ACI, tipo de línea, grosor en mm), estilo de texto y de cotas del frontend."""
        capas = estilos.get("capas") or []
        if capas:
            self.capas_def = {}
            for c in capas:
                nombre = str(c.get("nombre") or "").strip()
                if not nombre:
                    continue
                self.capas_def[nombre] = {"color": int(c.get("color", 7)), "linetype": str(c.get("linetype") or "Continuous"),
                                          "lineweight": int(round(float(c.get("lineweight", 0.25)) * 100))}
                if c.get("clave") in self.CLAVES_CAPA:
                    self.mapa_capas[self.CLAVES_CAPA[c["clave"]]] = nombre
            for base in self.CLAVES_CAPA.values():   # capas sin fila en el diálogo: se mantienen las normalizadas
                if base not in self.mapa_capas:
                    self.capas_def[base] = dict(CAPAS_OFICIALES[base])
            self.aplicar_grosor = True
        t = estilos.get("texto") or {}
        self.estilo_texto = str(t.get("estilo") or self.estilo_texto)
        self.fuente = str(t.get("fuente") or self.fuente)
        self.factor_ancho = float(t.get("factor_ancho", self.factor_ancho))
        self.oblicuo = math.radians(float(t.get("inclinacion", OBLICUO_TEXTOS)))
        if t:
            h_gen = float(t.get("altura_textos", H_TXT_GEN))
            self.alturas = {H_TXT_GEN: h_gen, H_TXT_TITULO: float(t.get("altura_titulo", H_TXT_TITULO)), H_TXT_ACERO: h_gen * H_TXT_ACERO / H_TXT_GEN}
        k = estilos.get("cotas") or {}
        if k:
            self.cota_altura = float(k.get("altura_texto", self.cota_altura))
            self.cota_flecha = float(k.get("marca_oblicua", self.cota_flecha))

    @property
    def h_cota(self) -> float:
        """Altura del texto de la cota que se dibuja (la de los elementos, 3/4 de la del estilo)."""
        return self.cota_altura * (H_TXT_ACERO / H_TXT_DIM if self.cotas_detalle else 1.0)

    def _c(self, nombre):
        """Nombre real de la capa en el dibujo."""
        return self.mapa_capas.get(nombre, nombre)

    def _color_capa(self, nombre: str, defecto: int) -> int:
        """Color ACI definido para una capa lógica del motor (el de la fila del diálogo si la hay)."""
        return int(self.capas_def.get(self._c(nombre), {}).get("color", defecto))

    # Conexión y configuración reutilizadas entre planos (cada llamada COM cuesta; el plano en sí ya es ezdxf)
    _app_cache: Any = None
    _dibujos_configurados: set = set()

    def _firma_config(self) -> tuple:
        """Qué se enforza en el dibujo: capas (color, tipo de línea, grosor) y estilo de texto."""
        return (repr(sorted((k, sorted(v.items())) for k, v in self.capas_def.items())), self.estilo_texto, self.fuente,
                self.factor_ancho, self.oblicuo, self.aplicar_grosor)

    def conectar(self, forzar_config: bool = False):
        """
        Conecta con AutoCAD (reutiliza la conexión viva), activa el documento y, solo la primera vez en cada dibujo,
        enforza capas, estilo de texto y tipos de línea. Después basta con importar: el DXF ya trae sus definiciones.
        """
        app = GeneradorPlanoAutoCAD._app_cache
        if app is not None:
            try:
                self.doc = app.ActiveDocument            # también sirve de prueba de que AutoCAD sigue vivo
            except Exception:
                app = GeneradorPlanoAutoCAD._app_cache = None
        if app is None:
            try:
                app = win32com.client.GetActiveObject("AutoCAD.Application")
            except Exception:
                app = win32com.client.Dispatch("AutoCAD.Application")
            if not app:
                raise ConnectionError("No se pudo conectar con Autodesk AutoCAD.")
            try:
                app.Visible = True
            except Exception:
                pass
            GeneradorPlanoAutoCAD._app_cache = app
            self.doc = None
            for _ in range(6):
                try:
                    self.doc = app.ActiveDocument
                    if self.doc:
                        break
                except Exception:
                    time.sleep(0.5)
        self.app = app
        if not self.doc:
            raise ConnectionError("No hay ningún dibujo abierto en AutoCAD.")

        self.ms = self.doc.ModelSpace
        clave = (safe_com(lambda: self.doc.FullName, ""), self._firma_config())
        capa_prueba = next(iter(self.capas_def), None)
        listo = clave in GeneradorPlanoAutoCAD._dibujos_configurados and (
            capa_prueba is None or safe_com(lambda: self.doc.Layers.Item(capa_prueba), None) is not None)
        if forzar_config or not listo:
            self.configurar_estilos()
            self.configurar_capas()
            GeneradorPlanoAutoCAD._dibujos_configurados.add(clave)
        return True

    def usar_documento(self, doc):
        """Dibuja en un documento dado: el DXF en memoria (DocumentoDXF) o un doble de pruebas, sin conectarse a AutoCAD."""
        self.doc = doc
        self.ms = doc.ModelSpace
        self.configurar_estilos()
        self.configurar_capas()

    def nuevo_dxf(self) -> DocumentoDXF:
        """Documento DXF en memoria con las capas, el estilo de texto y los tipos de línea del plano, listo para dibujar."""
        dxf = DocumentoDXF()
        self.usar_documento(dxf)
        return dxf

    def insertar_plano(self, dibujar: Callable[[float, float], Dict[str, Any]], punto=None,
                       mensaje: str = "Punto de inserción: ") -> Dict[str, Any]:
        """
        Plano en el AutoCAD activo con una sola llamada COM de dibujo.

        1. Conecta y prepara en el dibujo de destino las capas, el estilo de texto y los tipos de línea (las
           definiciones del dibujo mandan: AutoCAD conserva las suyas al importar).
        2. Pide el punto con un clic (si no se da). Esc cancela sin dibujar nada.
        3. ``dibujar(x, y)`` arma el plano completo en un DXF en memoria (ezdxf), ya con origen en el clic.
        4. Lo guarda en un .dxf temporal y lo importa con ``Document.Import``: las entidades quedan sueltas y editables
           en sus capas, sin bloques intermedios. El temporal se borra siempre.

        (``ModelSpace.InsertBlock`` no sirve aquí: AutoCAD solo inserta archivos .dwg como bloque.)
        """
        self.conectar()
        destino, ms_destino = self.doc, self.ms
        if punto is None:
            punto = self.pedir_punto(mensaje)
        if punto is None:
            return {"generado": False, "cancelado": True, "mensaje": "Operación cancelada por el usuario."}
        x, y = float(punto[0]), float(punto[1])

        t0 = time.perf_counter()
        dxf = self.nuevo_dxf()
        estado = dibujar(x, y)
        t_dibujo = time.perf_counter() - t0
        self.doc, self.ms = destino, ms_destino          # el generador vuelve a apuntar al dibujo de AutoCAD
        n_entidades = len(dxf.msp)
        if not estado.get("generado", True):
            return estado

        fd, ruta = tempfile.mkstemp(prefix="SD_PLANO_", suffix=".dxf")
        os.close(fd)
        try:
            dxf.guardar(ruta)
            t1 = time.perf_counter()
            destino.Import(ruta, pt3d(0.0, 0.0), 1.0)
            t_import = time.perf_counter() - t1
        finally:
            try:
                os.remove(ruta)
            except OSError:
                pass
        return {**estado, "generado": True, "punto_insercion": [x, y], "entidades_creadas": n_entidades,
                "tiempo_dibujo_s": round(t_dibujo, 3), "tiempo_insercion_s": round(t_import, 3)}

    def activar_ventana_autocad(self):
        """Trae AutoCAD al primer plano forzando foco de ventana en Windows."""
        try:
            self.app.Visible = True
        except Exception:
            pass
        try:
            import win32gui, win32process, win32con, ctypes
            hwnd = int(self.app.HWND)
            if hwnd:
                win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
                fore_hwnd = win32gui.GetForegroundWindow()
                if fore_hwnd != hwnd:
                    fore_tid, _ = win32process.GetWindowThreadProcessId(fore_hwnd)
                    app_tid, _ = win32process.GetWindowThreadProcessId(hwnd)
                    ctypes.windll.user32.AttachThreadInput(fore_tid, app_tid, True)
                    win32gui.SetForegroundWindow(hwnd)
                    win32gui.BringWindowToTop(hwnd)
                    ctypes.windll.user32.AttachThreadInput(fore_tid, app_tid, False)
                else:
                    win32gui.SetForegroundWindow(hwnd)
        except Exception:
            pass

    def pedir_punto(self, mensaje="Punto de inserción: "):
        """Solicita un punto interactivo libre en AutoCAD al usuario."""
        try:
            self.activar_ventana_autocad()
            time.sleep(0.05)
            try:
                self.doc.Utility.Prompt("\n" + "=" * 65 + f"\n[PLANO VIGA] {mensaje}\n" + "=" * 65 + "\n")
            except Exception:
                pass
            
            pto = None
            try:
                pto = self.doc.Utility.GetPoint(pythoncom.Missing, f"\n{mensaje}")
            except Exception:
                try:
                    pto = self.doc.Utility.GetPoint()
                except Exception:
                    pass
            if pto is not None:
                return (float(pto[0]), float(pto[1]), float(pto[2]))
        except Exception as e:
            print(f"   [!] Nota: No se detectó clic interactivo ({e}). Usando punto (0, 0).")
        return None

    def configurar_estilos(self):
        """Configura el estilo de texto técnico (ROMANS/romans.shx por defecto) y carga los tipos de línea."""
        try:
            styles = self.doc.TextStyles
            try:
                st = styles.Item(self.estilo_texto)
            except Exception:
                st = styles.Add(self.estilo_texto)
            set_prop_seguro(st, 'fontFile', self.fuente)
            if self.factor_ancho != 1.0:
                set_prop_seguro(st, 'Width', self.factor_ancho)
            set_prop_seguro(st, 'ObliqueAngle', self.oblicuo)
            self.doc.ActiveTextStyle = st
        except Exception:
            pass

        # Tipos de línea usados (HIDDEN para estribos y los de las capas configuradas)
        for lt in {"HIDDEN"} | {d.get("linetype", "Continuous") for d in self.capas_def.values()}:
            if lt and lt.lower() != "continuous":
                try:
                    self.doc.Linetypes.Load(lt, "acad.lin")
                except Exception:
                    pass

    def configurar_capas(self):
        """Crea o actualiza las capas normalizadas de ingeniería."""
        try:
            layers = self.doc.Layers
            for nombre, datos in self.capas_def.items():
                lay = None
                for method in [lambda: layers.Item(nombre), lambda: layers(nombre)]:
                    try:
                        lay = method()
                        break
                    except Exception:
                        pass
                if lay is None:
                    try:
                        lay = layers.Add(nombre)
                    except Exception:
                        pass
                if lay:
                    set_prop_seguro(lay, 'Color', datos['color'])
                    if datos.get('linetype'):
                        set_prop_seguro(lay, 'Linetype', datos['linetype'])
                    if self.aplicar_grosor and datos.get('lineweight') is not None:
                        set_prop_seguro(lay, 'Lineweight', int(datos['lineweight']))
        except Exception:
            pass

    def activar_capa(self, nombre):
        """Establece la capa activa."""
        try:
            self.doc.ActiveLayer = self.doc.Layers.Item(self._c(nombre))
        except Exception:
            pass

    # ==========================================================================
    # PRIMITIVAS DE DIBUJO CAD
    # ==========================================================================
    color_forzado: Optional[int] = None    # índice ACI que reemplaza al de la capa (barras por diámetro); None: de la capa

    def _colorear(self, ent):
        if ent is not None and self.color_forzado is not None:
            set_prop_seguro(ent, 'Color', int(self.color_forzado))
        return ent

    def linea(self, x1, y1, x2, y2, capa=LAY_CONCRETO, lt=None, lt_scale=None):
        """Dibuja una línea entre dos puntos en la capa especificada."""
        self.activar_capa(capa)
        p1 = pt3d(x1, y1)
        p2 = pt3d(x2, y2)
        l = safe_com(lambda: self.ms.AddLine(p1, p2))
        set_prop_seguro(l, 'Layer', self._c(capa))
        self._colorear(l)
        if lt is not None:
            set_prop_seguro(l, 'Linetype', lt)
        if lt_scale is not None:
            set_prop_seguro(l, 'LinetypeScale', float(lt_scale))
        return l

    def polilinea(self, puntos, capa=LAY_CONCRETO, cerrada=False, lt=None, lt_scale=None):
        """Polilínea (LWPOLYLINE) por los puntos dados, abierta o cerrada: un contorno es una sola entidad, que se edita
        como tal en AutoCAD. Con un tipo de línea segmentado, el patrón sigue de corrido por los vértices (PLINEGEN)."""
        if len(puntos) < 2:
            return None
        if len(puntos) == 2 and not cerrada:
            return self.linea(puntos[0][0], puntos[0][1], puntos[1][0], puntos[1][1], capa, lt=lt, lt_scale=lt_scale)
        self.activar_capa(capa)
        planos = [float(q) for p in puntos for q in p[:2]]
        pl = safe_com(lambda: self.ms.AddLightWeightPolyline(
            win32com.client.VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_R8, planos)))
        if pl is None:
            return None
        if cerrada:
            set_prop_seguro(pl, 'Closed', True)
        set_prop_seguro(pl, 'Layer', self._c(capa))
        self._colorear(pl)
        if lt is not None:
            set_prop_seguro(pl, 'Linetype', lt)
        if lt_scale is not None:
            set_prop_seguro(pl, 'LinetypeScale', float(lt_scale))
        set_prop_seguro(pl, 'LinetypeGeneration', True)
        return pl

    def rectangulo(self, x, y, ancho, alto, capa=LAY_CONCRETO, lt="Continuous"):
        """Dibuja un rectángulo cerrado mediante 4 líneas con tipo de línea específico."""
        self.linea(x, y, x + ancho, y, capa, lt=lt)
        self.linea(x + ancho, y, x + ancho, y + alto, capa, lt=lt)
        self.linea(x + ancho, y + alto, x, y + alto, capa, lt=lt)
        self.linea(x, y + alto, x, y, capa, lt=lt)

    def circulo_cad(self, x, y, radio, capa=LAY_ACERO, relleno=True):
        """Dibuja una barra circular en corte como entidad Circle nativa, con hatch sólido si va rellena."""
        self.activar_capa(capa)
        p = pt3d(x, y)
        c = safe_com(lambda: self.ms.AddCircle(p, radio))
        set_prop_seguro(c, 'Layer', self._c(capa))
        self._colorear(c)
        if not relleno:
            return c
        try:
            hatch = self.ms.AddHatch(0, "SOLID", True)
            set_prop_seguro(hatch, 'Layer', self._c(capa))
            self._colorear(hatch)
            loop = win32com.client.VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_DISPATCH, [c])
            hatch.AppendOuterLoop(loop)
            hatch.Evaluate()
        except Exception:
            pass
        return c

    def polilinea_cerrada(self, puntos, capa=LAY_CONCRETO, arcos=()):
        """Polilínea cerrada; `arcos`: segmentos que son cuartos de círculo antihorarios (esquinas redondeadas)."""
        self.activar_capa(capa)
        planos = [float(q) for p in puntos for q in p]
        pl = safe_com(lambda: self.ms.AddLightWeightPolyline(
            win32com.client.VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_R8, planos)))
        if pl is None:
            return None
        set_prop_seguro(pl, 'Closed', True)
        set_prop_seguro(pl, 'Layer', self._c(capa))
        for i in arcos:
            safe_com(lambda: pl.SetBulge(i, math.tan(math.pi / 8)))
        return pl

    def achurado_patron(self, contornos: Sequence[Sequence[Tuple[float, float]]], patron: str, escala: float,
                        angulo: float = 0.0, capa: str = LAY_ACHURADO) -> None:
        """HATCH nativo con un patrón de acadiso.pat (EARTH, ANSI31, AR-CONC, GRAVEL…) sobre uno o más contornos, sin
        polilínea de borde. En el DXF en memoria va directo (ezdxf); en AutoCAD en vivo, con un borde temporal."""
        bucles = [[(float(x), float(y)) for x, y in c] for c in contornos if len(c) >= 3]
        if not bucles:
            return
        if isinstance(self.doc, DocumentoDXF):
            self.doc.achurado_patron(bucles, patron, escala, angulo, self._c(capa), 256 if self.color_forzado is None else int(self.color_forzado))
            return
        try:
            bordes = [self.polilinea_cerrada(c, capa) for c in bucles]
            hatch = self.ms.AddHatch(1, patron, True)
            set_prop_seguro(hatch, 'Layer', self._c(capa))
            set_prop_seguro(hatch, 'PatternScale', escala)
            set_prop_seguro(hatch, 'PatternAngle', math.radians(angulo))
            for b in bordes:
                hatch.AppendOuterLoop(win32com.client.VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_DISPATCH, [b]))
            hatch.Evaluate()
            for b in bordes:
                safe_com(lambda: b.Delete())
        except Exception:
            pass

    def achurado_cerrado(self, puntos, capa_borde=LAY_CONCRETO, capa=LAY_ACHURADO, escala=0.025):
        """Contorno cerrado (polilínea) con achurado ANSI31 a 45°, para elementos cortados."""
        borde = self.polilinea_cerrada(puntos, capa_borde)
        if borde is None:
            return None
        try:
            hatch = self.ms.AddHatch(1, "ANSI31", True)
            set_prop_seguro(hatch, 'Layer', self._c(capa))
            set_prop_seguro(hatch, 'PatternScale', escala)
            hatch.AppendOuterLoop(win32com.client.VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_DISPATCH, [borde]))
            hatch.Evaluate()
        except Exception:
            pass
        return borde

    def linea_rotura_columna(self, x_s, y, w, capa=LAY_CONCRETO):
        """Dibuja la línea de rotura arquitectónica de columna con zigzag central. El quiebre tiene el mismo tamaño en una
        columna angosta que en una placa larga (no se estira con el ancho)."""
        dx = min(w * 0.12, 0.072)
        h_z = 0.035
        xc = x_s + w / 2.0
        self.linea(x_s - 0.02, y, xc - dx, y, capa)
        self.linea(xc - dx, y, xc - dx / 2.0, y + h_z, capa)
        self.linea(xc - dx / 2.0, y + h_z, xc + dx / 2.0, y - h_z, capa)
        self.linea(xc + dx / 2.0, y - h_z, xc + dx, y, capa)
        self.linea(xc + dx, y, x_s + w + 0.02, y, capa)

    def draw_text_compact(self, txt, x, y, lay=LAY_TEXTO_GEN, h_text=H_TXT_GEN, align="center", rot_deg=0.0):
        """Dibuja texto con estilo técnico y alineación exacta (``rot_deg``: giro antihorario en grados)."""
        self.activar_capa(lay)
        p = pt3d(x, y)
        txt_clean = limpiar_diametro_cad(txt)
        h_text = self.alturas.get(h_text, h_text)
        t = safe_com(lambda: self.ms.AddText(str(txt_clean).strip(), p, h_text))
        if t:
            set_prop_seguro(t, 'StyleName', self.estilo_texto)
            set_prop_seguro(t, 'Layer', self._c(lay))
            self._colorear(t)
            if align == "center":
                set_prop_seguro(t, 'Alignment', 10)  # acAlignmentCenter
                set_prop_seguro(t, 'TextAlignmentPoint', p)
            elif align == "right":
                set_prop_seguro(t, 'Alignment', 2)   # acAlignmentRight
                set_prop_seguro(t, 'TextAlignmentPoint', p)
            elif align == "left":
                set_prop_seguro(t, 'Alignment', 0)   # acAlignmentLeft
                set_prop_seguro(t, 'TextAlignmentPoint', p)
            if rot_deg:
                set_prop_seguro(t, 'Rotation', math.radians(rot_deg))
        return t

    def cota_lineal_cad(self, x1, y1, x2, y2, y_cota, texto_override=None, rot_deg=0.0, text_below=False):
        """
        Crea una COTA NATIVA de AutoCAD (AcDbRotatedDimension) con patas cortas (stubs de 6 cm)
        y ticks a 45° que NO tocan la viga ni las columnas:
          - Capa: - SECCIONES - COTAS (Color 3 Verde).
          - Texto: Color 1 Rojo sin cero inicial (.75, .50, .30, 3.50).
          - Ticks: ArchTick a 45°.
          - text_below: Si es True, el texto va fuera de la línea de cota: debajo (horizontal) o a la derecha (vertical).
        """
        self.activar_capa(LAY_COTAS)
        if rot_deg == 0.0:
            if x2 < x1:
                x1, x2 = x2, x1
            dist = abs(x2 - x1)
            y_ref = (y1 + y2) / 2.0
            is_above = (y_cota >= y_ref)
            dy = -0.040 if is_above else 0.040
            p1 = pt3d(x1, y_cota + dy)
            p2 = pt3d(x2, y_cota + dy)
            p_line = pt3d((x1 + x2) / 2.0, y_cota)
        else:
            if y2 < y1:
                y1, y2 = y2, y1
            dist = abs(y2 - y1)
            x_ref = (x1 + x2) / 2.0
            is_right = (y_cota >= x_ref)
            dx = -0.040 if is_right else 0.040
            p1 = pt3d(y_cota + dx, y1)
            p2 = pt3d(y_cota + dx, y2)
            p_line = pt3d(y_cota, (y1 + y2) / 2.0)

        str_texto = str(texto_override) if texto_override is not None else formatear_cota(dist)
        rot_rad = math.radians(rot_deg)

        try:
            dim = self.ms.AddDimRotated(p1, p2, p_line, rot_rad)
            set_prop_seguro(dim, 'Layer', self._c(LAY_COTAS))
            set_prop_seguro(dim, 'TextStyle', self.estilo_texto)
            set_prop_seguro(dim, 'TextHeight', self.h_cota)
            set_prop_seguro(dim, 'Arrowhead1Type', 3)  # acArrowArchTick (Tick a 45°)
            set_prop_seguro(dim, 'Arrowhead2Type', 3)  # acArrowArchTick
            set_prop_seguro(dim, 'ArrowheadSize', self.cota_flecha)
            # Líneas con el color de la capa de cotas (verde) y texto con el de la capa de textos (rojo),
            # como el estilo original; con estilos del usuario siguen los colores elegidos en el diálogo
            color_lineas, color_texto = self._color_capa(LAY_COTAS, 3), self._color_capa(LAY_TEXTO_COTA, 1)
            set_prop_seguro(dim, 'DimensionLineColor', color_lineas)
            set_prop_seguro(dim, 'ExtensionLineColor', color_lineas)
            set_prop_seguro(dim, 'TextColor', color_texto)
            set_prop_seguro(dim, 'TextGap', 0.008)
            set_prop_seguro(dim, 'ExtensionLineOffset', 0.0)
            set_prop_seguro(dim, 'ExtensionLineExtend', 0.025)
            set_prop_seguro(dim, 'TextOverride', str_texto)
            if text_below:
                if rot_deg == 0.0:      # horizontal: el texto queda por debajo de la línea de cota
                    set_prop_seguro(dim, 'TextPosition', pt3d((x1 + x2) / 2.0, y_cota - 0.035, 0.0))
                else:                   # vertical: el texto queda a la derecha de la línea de cota
                    set_prop_seguro(dim, 'TextPosition', pt3d(y_cota + 0.035, (y1 + y2) / 2.0, 0.0))
            dim.Update()
            return dim
        except Exception:
            # Respaldo gráfico exacto
            pata_in = 0.035
            pata_out = 0.025
            tk = 0.025
            if rot_deg == 0.0:
                self.linea(x1, y_cota, x2, y_cota, LAY_COTAS)
                y_p_start = y_cota - pata_in if is_above else y_cota + pata_in
                y_p_end   = y_cota + pata_out if is_above else y_cota - pata_out
                self.linea(x1, y_p_start, x1, y_p_end, LAY_COTAS)
                self.linea(x2, y_p_start, x2, y_p_end, LAY_COTAS)
                self.linea(x1 - tk, y_cota - tk, x1 + tk, y_cota + tk, LAY_COTAS)
                self.linea(x2 - tk, y_cota - tk, x2 + tk, y_cota + tk, LAY_COTAS)
                y_t = y_cota - 0.010 - self.h_cota if text_below else (y_cota + 0.010 if is_above else y_cota - 0.010 - self.h_cota)
                self.draw_text_compact(str_texto, (x1 + x2) / 2.0, y_t, lay=LAY_TEXTO_GEN, h_text=self.h_cota, align="center")
            else:
                x_cota = y_cota
                self.linea(x_cota, y1, x_cota, y2, LAY_COTAS)
                x_p_start = x_cota - pata_in if is_right else x_cota + pata_in
                x_p_end   = x_cota + pata_out if is_right else x_cota - pata_out
                self.linea(x_p_start, y1, x_p_end, y1, LAY_COTAS)
                self.linea(x_p_start, y2, x_p_end, y2, LAY_COTAS)
                self.linea(x_cota - tk, y1 - tk, x_cota + tk, y1 + tk, LAY_COTAS)
                self.linea(x_cota - tk, y2 - tk, x_cota + tk, y2 + tk, LAY_COTAS)
                x_t = x_cota + 0.015 if is_right else x_cota - 0.015
                align_t = "left" if is_right else "right"
                self.draw_text_compact(str_texto, x_t, (y1 + y2) / 2.0 - (self.h_cota / 2.0), lay=LAY_TEXTO_GEN, h_text=self.h_cota, align=align_t)
            return None

    def cota_alineada_cad(self, p1, p2, sep=0.0, texto_override=None, texto_en=None):
        """Cota nativa alineada de ``p1`` a ``p2`` (garganta y anclajes de una rampa), con el mismo estilo que
        ``cota_lineal_cad``: su línea a ``sep`` m a la izquierda de p1→p2 (negativo: a la derecha; 0: sobre el segmento),
        patas cortas hacia lo acotado y el texto sobre la línea, leído de izquierda a derecha. ``texto_en``: centro del
        texto, en la prolongación de la línea (una medida corta dentro del concreto)."""
        self.activar_capa(LAY_COTAS)
        (x1, y1), (x2, y2) = p1, p2
        largo = math.hypot(x2 - x1, y2 - y1)
        if largo < 1e-6:
            return None
        ux, uy = (x2 - x1) / largo, (y2 - y1) / largo
        nx, ny = -uy, ux
        a, b = (x1 + nx * sep, y1 + ny * sep), (x2 + nx * sep, y2 + ny * sep)
        if ux < -1e-9 or (abs(ux) <= 1e-9 and uy < 0):          # siempre de izquierda a derecha (o de abajo arriba)
            a, b, ux, uy = b, a, -ux, -uy
        nx2, ny2 = -uy, ux                                       # normal de la línea ya orientada: de ese lado va el texto
        lado = -1.0 if sep == 0 else (math.copysign(1.0, -(nx * sep) * nx2 - (ny * sep) * ny2))
        pata = 0.040
        d1, d2 = (a[0] + nx2 * lado * pata, a[1] + ny2 * lado * pata), (b[0] + nx2 * lado * pata, b[1] + ny2 * lado * pata)
        medio = ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
        texto = str(texto_override) if texto_override is not None else formatear_cota(largo)
        try:
            dim = self.ms.AddDimRotated(pt3d(*d1), pt3d(*d2), pt3d(*medio), math.atan2(uy, ux))
            set_prop_seguro(dim, 'Layer', self._c(LAY_COTAS))
            set_prop_seguro(dim, 'TextStyle', self.estilo_texto)
            set_prop_seguro(dim, 'TextHeight', self.h_cota)
            set_prop_seguro(dim, 'Arrowhead1Type', 3)
            set_prop_seguro(dim, 'Arrowhead2Type', 3)
            set_prop_seguro(dim, 'ArrowheadSize', self.cota_flecha)
            color_lineas, color_texto = self._color_capa(LAY_COTAS, 3), self._color_capa(LAY_TEXTO_COTA, 1)
            set_prop_seguro(dim, 'DimensionLineColor', color_lineas)
            set_prop_seguro(dim, 'ExtensionLineColor', color_lineas)
            set_prop_seguro(dim, 'TextColor', color_texto)
            set_prop_seguro(dim, 'TextGap', 0.008)
            set_prop_seguro(dim, 'ExtensionLineOffset', 0.0)
            set_prop_seguro(dim, 'ExtensionLineExtend', 0.025)
            set_prop_seguro(dim, 'TextOverride', texto)
            if texto_en is not None:
                set_prop_seguro(dim, 'TextPosition', pt3d(texto_en[0], texto_en[1], 0.0))
            dim.Update()
            return dim
        except Exception:
            # Respaldo gráfico: línea, patas, marcas y el texto girado
            tk = 0.025
            self.linea(a[0], a[1], b[0], b[1], LAY_COTAS)
            for q in (a, b):
                self.linea(q[0] + nx2 * lado * pata, q[1] + ny2 * lado * pata, q[0] - nx2 * lado * 0.025, q[1] - ny2 * lado * 0.025, LAY_COTAS)
                self.linea(q[0] - tk, q[1] - tk, q[0] + tk, q[1] + tk, LAY_COTAS)
            self.draw_text_compact(texto, medio[0] + nx2 * 0.012, medio[1] + ny2 * 0.012, lay=LAY_TEXTO_GEN, h_text=self.h_cota,
                                   align="center", rot_deg=math.degrees(math.atan2(uy, ux)))
            return None

    def cota_vertical_cad(self, y1, y2, x_cota, x_obj=None, texto_override=None, text_right=False):
        """Crea una cota vertical con patas cortas. ``text_right``: el texto va a la derecha de la línea de cota."""
        if x_obj is None:
            x_obj = x_cota + 0.15
        return self.cota_lineal_cad(x_obj, y1, x_obj, y2, x_cota, texto_override=texto_override, rot_deg=90.0,
                                    text_below=text_right)

    def cotas_seccion(self, x0: float, y0: float, ancho: float, alto: float, x_cota: float,
                      desfase_abajo: float = 0.0, desfase_der: float = 0.0) -> None:
        """
        Cotas de una sección transversal (viga o columna), idénticas en ambas: la horizontal debajo del borde inferior
        con su texto debajo de la línea, y la vertical a la derecha (en ``x_cota``) con su texto a la derecha. El valor
        es la medida real del dibujo (ancho y alto en m), sin texto forzado. ``desfase_*``: las corre hacia afuera (m)
        para dejar lugar a las cotas de separación entre barras.
        """
        self.cota_lineal_cad(x0, y0, x0 + ancho, y0, y0 - 0.12 - desfase_abajo, texto_override=formatear_cota(ancho), text_below=True)
        self.cota_vertical_cad(y0, y0 + alto, x_cota + desfase_der, x_obj=x0 + ancho, texto_override=formatear_cota(alto), text_right=True)

    def texto_rotulo_estribos(self, diam_str, cant_conf, s_conf, s_resto, s1=0.05, suffix="c/ext.", n_trans=0, s_trans=0.0,
                              n_resto=0):
        """Distribución del rótulo de estribos: «%%C3/8":1@.05,5@.10,rto@.20 c/ext.» (con transición:
        «%%C3/8":1@.05,5@.10,4@.175,rto@.25 c/ext.»); el mismo formato en todos los planos. ``n_resto`` > 0: el resto
        tiene cantidad fija («6@.20» en lugar de «rto@.20»)."""
        d_clean = str(diam_str).replace('Ø', '').replace('ø', '').replace('"', '').replace('%%C', '').replace('%%c', '').strip()
        trans = f"{n_trans}@{formatear_cota(s_trans)}," if n_trans > 0 else ""
        conf = f"{cant_conf}@{formatear_cota(s_conf)}," if cant_conf > 0 else ""
        resto = f"{n_resto}" if n_resto > 0 else "rto"
        return f'%%C{d_clean}":1@{formatear_cota(s1)},{conf}{trans}{resto}@{formatear_cota(s_resto)} {suffix}'

    def dibujar_rotulo_estribos(self, x_c, y_c, diam_str, cant_conf, s_conf, s_resto, s1=0.05, suffix="c/ext.", n_estribos=1,
                                n_trans=0, s_trans=0.0):
        """
        Rótulo de estribos «1□%%C3/8":1@.05,5@.10,RTO.@.20 C/EXT.» centrado en x_c con su línea base en y_c, armado por
        el compositor común (rotulo_armado: el □ del tamaño de la letra y los textos medidos con su ancho real).
        """
        texto = self.texto_rotulo_estribos(diam_str, cant_conf, s_conf, s_resto, s1, suffix, n_trans, s_trans)
        return dibujar_rotulo(self, [f"{n_estribos}", ESTRIBO, texto], x_c, y_c, LAY_TEXTO_GEN, H_TXT_ACERO, "centro")

    def linea_estribo(self, x, y1, y2):
        """Dibuja una línea de estribo en elevación con el tipo de línea de su capa."""
        l = self.linea(x, y1, x, y2, capa=LAY_ESTRIBOS, lt_scale=0.30)
        return l

    # ==========================================================================
    # 1. DIBUJO DE ALZADO LONGITUDINAL SEGÚN REFERENCIA OFICIAL
    # ==========================================================================
    def dibujar_alzado(self, pto_base, geom, armadura, estribos, tipo_tramo="unico"):
        """
        Dibuja el alzado longitudinal según referencia oficial:
          - Muñones de columna proyectados arriba y abajo con líneas de rotura.
          - Anclaje de armadura según condición de tramo (gancho o barra recta continua).
          - Estribos en elevación dibujados como líneas segmentadas (HIDDEN).
          - Cotas de columnas y luz libre alineadas en una sola línea horizontal continua.
          - Rótulo de estribos ubicado JUSTO ENCIMA de la línea de cota de luz libre.
          - Título de viga (%%UVS1-13 (.30x.55)) alineado a la izquierda, enrasado con la cara exterior.
        """
        X0_base, Y0_base, _ = pto_base
        L = float(geom['L_n'])
        h = float(geom['h'])
        c_izq = float(geom.get('c_izq', 0.50))
        c_der = float(geom.get('c_der', 0.50))
        rec = float(geom.get('rec_libre', 0.04))

        tt = str(tipo_tramo).lower().strip()
        if tt in ('1', 'inicial'):
            gancho_izq, gancho_der = True, False
        elif tt in ('2', 'central', 'intermedio', 'interior'):
            gancho_izq, gancho_der = False, False
        elif tt in ('3', 'final'):
            gancho_izq, gancho_der = False, True
        else:
            gancho_izq, gancho_der = True, True

        x0 = X0_base + c_izq
        y_bot_beam = Y0_base
        y_top = y_bot_beam + h
        
        # Proyección de muñones de columna arriba y abajo (nudo de pórtico)
        h_col_stub = 0.25
        y_top_col = y_top + h_col_stub
        y_bot_col = y_bot_beam - h_col_stub

        # ----------------------------------------------------------------------
        # 1. CONTORNO DE CONCRETO (Capa - SECCIONES - CASCOS, Color 1 Rojo)
        # ----------------------------------------------------------------------
        # Borde superior continuo entre columnas
        self.linea(x0, y_top, x0 + L, y_top, LAY_CONCRETO)
        # Borde inferior continuo entre columnas
        self.linea(x0, y_bot_beam, x0 + L, y_bot_beam, LAY_CONCRETO)

        # Columna Izquierda: contorno vertical exterior continuo y muñones interiores arriba y abajo
        self.linea(x0 - c_izq, y_bot_col, x0 - c_izq, y_top_col, LAY_CONCRETO)
        self.linea(x0, y_top, x0, y_top_col, LAY_CONCRETO)
        self.linea(x0, y_bot_beam, x0, y_bot_col, LAY_CONCRETO)
        self.linea_rotura_columna(x0 - c_izq, y_top_col, c_izq, LAY_COTAS)
        self.linea_rotura_columna(x0 - c_izq, y_bot_col, c_izq, LAY_COTAS)

        # Columna Derecha: contorno vertical exterior continuo y muñones interiores arriba y abajo
        self.linea(x0 + L + c_der, y_bot_col, x0 + L + c_der, y_top_col, LAY_CONCRETO)
        self.linea(x0 + L, y_top, x0 + L, y_top_col, LAY_CONCRETO)
        self.linea(x0 + L, y_bot_beam, x0 + L, y_bot_col, LAY_CONCRETO)
        self.linea_rotura_columna(x0 + L, y_top_col, c_der, LAY_COTAS)
        self.linea_rotura_columna(x0 + L, y_bot_col, c_der, LAY_COTAS)

        # ----------------------------------------------------------------------
        # 2. ACERO CONTINUO Y GANCHOS SÍSMICOS (Capa - SECCIONES - REFUERZO)
        # ----------------------------------------------------------------------
        x_sup_start = (x0 - c_izq + rec) if gancho_izq else (x0 - c_izq)
        x_sup_end   = (x0 + L + c_der - rec) if gancho_der else (x0 + L + c_der)
        self.linea(x_sup_start, y_top - rec, x_sup_end, y_top - rec, LAY_ACERO)
        
        # Gancho vertical superior e inferior (h_gancho_sup = 0.20 m, h_gancho_inf = 0.15 m según ejemplo oficial)
        h_gancho_sup = 0.20
        h_gancho_inf = 0.15
        if gancho_izq:
            self.linea(x_sup_start, y_top - rec, x_sup_start, y_top - rec - h_gancho_sup, LAY_ACERO)
        if gancho_der:
            self.linea(x_sup_end, y_top - rec, x_sup_end, y_top - rec - h_gancho_sup, LAY_ACERO)

        # Acero inferior continuo
        x_inf_start = (x0 - c_izq + rec) if gancho_izq else (x0 - c_izq)
        x_inf_end   = (x0 + L + c_der - rec) if gancho_der else (x0 + L + c_der)
        self.linea(x_inf_start, y_bot_beam + rec, x_inf_end, y_bot_beam + rec, LAY_ACERO)
        if gancho_izq:
            self.linea(x_inf_start, y_bot_beam + rec, x_inf_start, y_bot_beam + rec + h_gancho_inf, LAY_ACERO)
        if gancho_der:
            self.linea(x_inf_end, y_bot_beam + rec, x_inf_end, y_bot_beam + rec + h_gancho_inf, LAY_ACERO)

        # ----------------------------------------------------------------------
        # 3. BASTONES Y BALANCINES (1 o 2 escalones con gancho sísmico concéntrico desplazado 45% menos)
        # ----------------------------------------------------------------------
        has_b_izq = (len(armadura.get('sup_adic_izq', [])) > 0)
        has_b_der = (len(armadura.get('sup_adic_der', [])) > 0)
        has_bal_cen = (len(armadura.get('inf_adic_cen', [])) > 0)
        has_b_inf_izq = (len(armadura.get('inf_adic_izq', [])) > 0)
        has_b_inf_der = (len(armadura.get('inf_adic_der', [])) > 0)

        b_sup_izq = float(armadura.get('corte_sup_izq', 0.0)) if has_b_izq else 0.0
        b_sup_der = float(armadura.get('corte_sup_der', 0.0)) if has_b_der else 0.0
        b_inf_cent = float(armadura.get('long_balancin', 0.0)) if has_bal_cen else 0.0
        b_inf_izq = float(armadura.get('corte_inf_izq', 0.0)) if has_b_inf_izq else 0.0
        b_inf_der = float(armadura.get('corte_inf_der', 0.0)) if has_b_inf_der else 0.0
        c_bal_izq = float(armadura.get('corte_bal_izq', 0.0))
        c_bal_der = float(armadura.get('corte_bal_der', 0.0))

        off_bar = 0.026
        dx_hk = 0.022  # Separación horizontal reducida en 45% (0.040 * 0.55 = 0.022 m)
        y_tip_sup = y_top - rec - h_gancho_sup
        y_tip_inf = y_bot_beam + rec + h_gancho_inf

        def _obtener_grupos_cad(clave_grupos, l_unica, txt_unico):
            grps = armadura.get(clave_grupos, [])
            activos = [g for g in grps if float(g.get('corte_final', 0.0)) > 0]
            if activos:
                return activos
            if l_unica > 0:
                return [{'corte_final': l_unica, 'txt': txt_unico}]
            return []

        grp_s_izq = _obtener_grupos_cad('grupos_sup_izq', b_sup_izq, armadura.get('txt_sup_ad_izq', ''))
        grp_s_der = _obtener_grupos_cad('grupos_sup_der', b_sup_der, armadura.get('txt_sup_ad_der', ''))
        grp_i_izq = _obtener_grupos_cad('grupos_inf_izq', b_inf_izq, armadura.get('txt_inf_ad_izq', ''))
        grp_i_der = _obtener_grupos_cad('grupos_inf_der', b_inf_der, armadura.get('txt_inf_ad_der', ''))

        def _dibujar_bastones_cad(grupos, lado, es_sup):
            if not grupos:
                return
            tiene_g = gancho_izq if lado == 'izq' else gancho_der
            x_base = (x0 - c_izq + rec) if (lado == 'izq' and tiene_g) else ((x0 - c_izq) if lado == 'izq' else ((x0 + L + c_der - rec) if tiene_g else (x0 + L + c_der)))
            y_tip = y_tip_sup if es_sup else y_tip_inf
            for k, g in enumerate(grupos):
                L_f = float(g['corte_final'])
                y_b = (y_top - rec - (k + 1) * off_bar) if es_sup else (y_bot_beam + rec + (k + 1) * off_bar)
                if tiene_g:
                    x_k = (x_base + (k + 1) * dx_hk) if lado == 'izq' else (x_base - (k + 1) * dx_hk)
                else:
                    x_k = x_base
                if lado == 'izq':
                    self.linea(x_k, y_b, x0 + L_f, y_b, LAY_ACERO)
                    if tiene_g:
                        self.linea(x_k, y_b, x_k, y_tip, LAY_ACERO)
                else:
                    self.linea(x0 + L - L_f, y_b, x_k, y_b, LAY_ACERO)
                    if tiene_g:
                        self.linea(x_k, y_b, x_k, y_tip, LAY_ACERO)

        _dibujar_bastones_cad(grp_s_izq, 'izq', True)
        _dibujar_bastones_cad(grp_s_der, 'der', True)

        # Balancín inferior centro
        if b_inf_cent > 0:
            if c_bal_izq > 0 or c_bal_der > 0:
                x_bal_start = x0 + c_bal_izq
                x_bal_end   = x0 + L - c_bal_der
            else:
                x_bal_start = x0 + (L / 2.0) - (b_inf_cent / 2.0)
                x_bal_end   = x0 + (L / 2.0) + (b_inf_cent / 2.0)
            self.linea(x_bal_start, y_bot_beam + rec + off_bar, x_bal_end, y_bot_beam + rec + off_bar, LAY_ACERO)
        else:
            x_bal_start = x0
            x_bal_end = x0 + L

        _dibujar_bastones_cad(grp_i_izq, 'izq', False)
        _dibujar_bastones_cad(grp_i_der, 'der', False)

        # ----------------------------------------------------------------------
        # 4. ESTRIBOS EN ALZADO (LÍNEA SEGMENTADA HIDDEN / DASHED)
        # ----------------------------------------------------------------------
        s1 = float(estribos.get('s1', 0.05))
        s_conf = float(estribos.get('s_conf', 0.075))
        cant_conf = int(estribos.get('cant_conf', 10))
        s_resto = float(estribos.get('s_resto', 0.15))

        if cant_conf > 0:
            x_est = x0 + s1
            self.linea_estribo(x_est, y_bot_beam + rec, y_top - rec)
            for _ in range(cant_conf):
                x_est += s_conf
                if x_est < x0 + L - s1:
                    self.linea_estribo(x_est, y_bot_beam + rec, y_top - rec)
            limite_izq = x_est
        else:
            limite_izq = x0

        # Confinamiento Derecho
        if cant_conf > 0:
            x_est = x0 + L - s1
            self.linea_estribo(x_est, y_bot_beam + rec, y_top - rec)
            for _ in range(cant_conf):
                x_est -= s_conf
                if x_est > limite_izq:
                    self.linea_estribo(x_est, y_bot_beam + rec, y_top - rec)
            limite_der = x_est
        else:
            limite_der = x0 + L

        # Zona central
        x_mid = (limite_izq + limite_der) / 2.0
        x_est = limite_izq + s_resto
        while x_est <= x_mid + 0.001:
            self.linea_estribo(x_est, y_bot_beam + rec, y_top - rec)
            x_est += s_resto

        x_est = limite_der - s_resto
        while x_est > x_mid - 0.001:
            self.linea_estribo(x_est, y_bot_beam + rec, y_top - rec)
            x_est -= s_resto

        # ----------------------------------------------------------------------
        # 5 Y 6. ROTULACIÓN DE ACERO Y COTAS ENCADENADAS DE BASTONES EN ALZADO
        # ----------------------------------------------------------------------
        txt_s_cont = armadura.get('txt_sup_cont', '2%%C5/8"')
        txt_i_cont = armadura.get('txt_inf_cont', '2%%C5/8"')
        txt_i_cen  = armadura.get('txt_inf_ad_cen', '')

        # Acero superior e inferior continuo
        self.draw_text_compact(txt_s_cont, x0 + L / 2.0, y_top + 0.070, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
        self.draw_text_compact(txt_i_cont, x0 + L / 2.0, y_bot_beam - 0.070, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")

        # Balancín inferior centro
        if b_inf_cent > 0 and txt_i_cen and txt_i_cen not in ('-', 'None'):
            self.draw_text_compact(txt_i_cen, x0 + L / 2.0, y_bot_beam + rec + off_bar + 0.035,
                                   LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")

        def _rotular_y_acotar_cad(grupos, lado, es_sup, y_dim):
            if not grupos:
                return
            y_ref = y_top if es_sup else y_bot_beam
            if len(grupos) == 1:
                g0 = grupos[0]
                L1 = float(g0['corte_final'])
                t0 = g0.get('txt', '')
                y_t0 = (y_top - rec - off_bar - 0.045) if es_sup else (y_bot_beam + rec + off_bar + 0.035)
                if lado == 'izq':
                    if t0 and t0 not in ('-', 'None'):
                        self.draw_text_compact(t0, x0 + L1 / 2.0, y_t0, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
                    self.cota_lineal_cad(x0, y_ref, x0 + L1, y_ref, y_dim)
                else:
                    if t0 and t0 not in ('-', 'None'):
                        self.draw_text_compact(t0, x0 + L - L1 / 2.0, y_t0, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
                    self.cota_lineal_cad(x0 + L - L1, y_ref, x0 + L, y_ref, y_dim)
            else:
                g0, g1 = grupos[0], grupos[1]
                L1, L2 = float(g0['corte_final']), float(g1['corte_final'])
                dL = max(0.0, L1 - L2)
                t0, t1 = g0.get('txt', ''), g1.get('txt', '')
                y_t0 = (y_top - rec - off_bar - 0.038) if es_sup else (y_bot_beam + rec + off_bar + 0.030)
                y_t1 = (y_top - rec - 2.0 * off_bar - 0.040) if es_sup else (y_bot_beam + rec + 2.0 * off_bar + 0.032)
                if lado == 'izq':
                    x_t0 = x0 + L2 + dL / 2.0
                    x_t1 = x0 + min(L2 / 2.0, max(0.22, (L2 + dL / 2.0) - 0.42))
                    if t1 and t1 not in ('-', 'None'):
                        self.draw_text_compact(t1, x_t1, y_t1, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
                    if t0 and t0 not in ('-', 'None'):
                        self.draw_text_compact(t0, x_t0, y_t0, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
                    self.cota_lineal_cad(x0, y_ref, x0 + L2, y_ref, y_dim)
                    if dL > 0.02:
                        self.cota_lineal_cad(x0 + L2, y_ref, x0 + L1, y_ref, y_dim)
                else:
                    x_t0 = x0 + L - (L2 + dL / 2.0)
                    x_t1 = x0 + L - min(L2 / 2.0, max(0.22, (L2 + dL / 2.0) - 0.42))
                    if t1 and t1 not in ('-', 'None'):
                        self.draw_text_compact(t1, x_t1, y_t1, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
                    if t0 and t0 not in ('-', 'None'):
                        self.draw_text_compact(t0, x_t0, y_t0, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
                    if dL > 0.02:
                        self.cota_lineal_cad(x0 + L - L1, y_ref, x0 + L - L2, y_ref, y_dim)
                    self.cota_lineal_cad(x0 + L - L2, y_ref, x0 + L, y_ref, y_dim)

        y_dim_sup = y_top + 0.22
        _rotular_y_acotar_cad(grp_s_izq, 'izq', True, y_dim_sup)
        _rotular_y_acotar_cad(grp_s_der, 'der', True, y_dim_sup)

        # Cotas de refuerzo adicional inferior (balancín central o bastones inferiores)
        has_adic_inf = (b_inf_cent > 0) or (len(grp_i_izq) > 0) or (len(grp_i_der) > 0)
        if has_adic_inf:
            y_dim_inf = y_bot_beam - 0.20
            if b_inf_cent > 0:
                if (x_bal_start - x0) > 0.15:
                    self.cota_lineal_cad(x0, y_bot_beam, x_bal_start, y_bot_beam, y_dim_inf)
                self.cota_lineal_cad(x_bal_start, y_bot_beam, x_bal_end, y_bot_beam, y_dim_inf)
                if (x0 + L - x_bal_end) > 0.15:
                    self.cota_lineal_cad(x_bal_end, y_bot_beam, x0 + L, y_bot_beam, y_dim_inf)
            _rotular_y_acotar_cad(grp_i_izq, 'izq', False, y_dim_inf)
            _rotular_y_acotar_cad(grp_i_der, 'der', False, y_dim_inf)
            y_cota_bottom = y_dim_inf - 0.28
        else:
            y_cota_bottom = y_bot_col - 0.18

        # Rótulo de estribos: centrado JUSTO ENCIMA de la línea de cota de luz libre
        nom_est = estribos.get('nom_est', '3/8"')
        y_rotulo_est = y_cota_bottom + 0.10
        self.dibujar_rotulo_estribos(x0 + L / 2.0, y_rotulo_est, nom_est, cant_conf, s_conf, s_resto, s1=s1, suffix="c/ext.")

        # Línea de cota horizontal continua con números situados DEBAJO (text_below=True):
        # Cota Columna Izquierda (.30 / .50)
        self.cota_lineal_cad(x0 - c_izq, y_bot_beam, x0, y_bot_beam, y_cota_bottom, text_below=True)
        # Cota Luz Libre (3.50 / 2.95 / 6.00)
        self.cota_lineal_cad(x0, y_bot_beam, x0 + L, y_bot_beam, y_cota_bottom, text_below=True)
        # Cota Columna Derecha (.30 / .50)
        self.cota_lineal_cad(x0 + L, y_bot_beam, x0 + L + c_der, y_bot_beam, y_cota_bottom, text_below=True)

        # Cota vertical de peralte de viga en extremo
        self.cota_vertical_cad(y_bot_beam, y_top, x0 - c_izq - 0.14, x_obj=x0 - c_izq)

        # ----------------------------------------------------------------------
        # 8. TÍTULO DE VIGA ALINEADO A LA IZQUIERDA (SUBRAYADO NATIVO %%U)
        # ----------------------------------------------------------------------
        # Enrasado a la izquierda con la cara exterior del apoyo (estilo exacto de referencia)
        nombre_viga = geom.get('nombre', 'V-1')
        nombre_clean = nombre_viga.split('(')[0].strip()
        if nombre_clean.endswith("-"):
            nombre_clean = nombre_clean[:-1].strip()
        b_cm = int(round(float(geom.get('b', 0.25)) * 100))
        h_cm = int(round(h * 100))
        
        # Formato exacto de referencia: VS1-13 (.30x.55) o VP1 (.30x.60)
        if not (nombre_clean.upper().startswith("VIGA") or nombre_clean.upper().startswith("VS")):
            texto_titulo = f"%%UVIGA {nombre_clean} (.{b_cm:02d}x.{h_cm:02d}) "
        else:
            texto_titulo = f"%%U{nombre_clean} (.{b_cm:02d}x.{h_cm:02d}) "

        y_tit_viga = y_cota_bottom - 0.32
        x_tit_viga = x0 - c_izq  # Alineado a la izquierda con el extremo exterior
        self.draw_text_compact(texto_titulo, x_tit_viga, y_tit_viga, LAY_TITULOS, h_text=H_TXT_TITULO, align="left")

        return y_tit_viga

    # ==========================================================================
    # 2. DIBUJO DE CORTES TRANSVERSALES LIMPIOS (ESTRIBO CONTINUO, SIN TEXTO CORTE 1-1)
    # ==========================================================================
    def dibujar_seccion(self, pto_base, geom, armadura_sec):
        """
        Dibuja el corte transversal limpio:
          - Contorno de concreto en rojo.
          - Estribo perimetral CONTINUO (NUNCA segmentado).
          - Barras circulares nativas rellenas.
          - Rotulación de acero superior e inferior.
          - Cotas exteriores nativas de patas cortas.
          - Sin títulos 'CORTE 1-1' bajo la sección.
        """
        x_pos, y_pos = pto_base[0], pto_base[1]
        b = float(geom['b'])
        h = float(geom['h'])
        rec = float(geom.get('rec_libre', 0.04))

        # 1. Contorno de concreto (Rojo)
        self.rectangulo(x_pos, y_pos, b, h, LAY_CONCRETO, lt="Continuous")

        # 2. Estribo perimetral en sección (CONTINUO, NUNCA SEGMENTADO)
        xs1, xs2 = x_pos + rec, x_pos + b - rec
        ys1, ys2 = y_pos + rec, y_pos + h - rec
        self.linea(xs1, ys1, xs2, ys1, capa=LAY_ACERO, lt="Continuous")
        self.linea(xs2, ys1, xs2, ys2, capa=LAY_ACERO, lt="Continuous")
        self.linea(xs2, ys2, xs1, ys2, capa=LAY_ACERO, lt="Continuous")
        self.linea(xs1, ys2, xs1, ys1, capa=LAY_ACERO, lt="Continuous")

        # Ganchos sísmicos a 135° en esquina superior (Continuos)
        L_hk = 0.045
        self.linea(xs1 + 0.015, ys2 - 0.01, xs1 + 0.015 + L_hk, ys2 - 0.01 - L_hk, capa=LAY_ACERO, lt="Continuous")
        self.linea(xs1 + 0.01, ys2 - 0.015, xs1 + 0.01 + L_hk, ys2 - 0.015 - L_hk, capa=LAY_ACERO, lt="Continuous")

        # 3. Barras longitudinales como CÍRCULOS NATIVOS con SOLID HATCH
        bars_sup = armadura_sec.get('sup', [])
        bars_inf = armadura_sec.get('inf', [])
        bars_piel = armadura_sec.get('piel', [])

        n_sup = len(bars_sup)
        if n_sup > 0:
            if n_sup == 1:
                xs_sup = [(xs1 + xs2) / 2.0]
            else:
                xs_sup = [xs1 + R_BAR_SEC + 0.005 + i * ((xs2 - xs1 - 2 * R_BAR_SEC - 0.01) / (n_sup - 1)) for i in range(n_sup)]
            for xi in xs_sup:
                self.circulo_cad(xi, ys2 - R_BAR_SEC - 0.005, R_BAR_SEC, LAY_ACERO)

        n_inf = len(bars_inf)
        if n_inf > 0:
            if n_inf == 1:
                xs_inf = [(xs1 + xs2) / 2.0]
            else:
                xs_inf = [xs1 + R_BAR_SEC + 0.005 + i * ((xs2 - xs1 - 2 * R_BAR_SEC - 0.01) / (n_inf - 1)) for i in range(n_inf)]
            for xi in xs_inf:
                self.circulo_cad(xi, ys1 + R_BAR_SEC + 0.005, R_BAR_SEC, LAY_ACERO)

        n_piel = len(bars_piel)
        if n_piel >= 2:
            n_pares = n_piel // 2
            ys_piel = [ys1 + R_BAR_SEC + 0.03 + (j + 1) * ((ys2 - ys1 - 2 * R_BAR_SEC - 0.06) / (n_pares + 1)) for j in range(n_pares)]
            for y_p in ys_piel:
                self.circulo_cad(xs1 + R_BAR_SEC + 0.005, y_p, R_BAR_SEC * 0.85, LAY_ACERO)
                self.circulo_cad(xs2 - R_BAR_SEC - 0.005, y_p, R_BAR_SEC * 0.85, LAY_ACERO)

        # 4. Rotulación de Acero (Limpia sin '+ -')
        txt_sup = armadura_sec.get('txt_sup', '')
        txt_inf = armadura_sec.get('txt_inf', '')
        if txt_sup and txt_sup not in ('-', 'None'):
            self.draw_text_compact(txt_sup, x_pos + b / 2.0, y_pos + h + 0.055, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")
        if txt_inf and txt_inf not in ('-', 'None'):
            self.draw_text_compact(txt_inf, x_pos + b / 2.0, y_pos - 0.055, LAY_TEXTO_GEN, h_text=H_TXT_ACERO, align="center")

        # 5. Cotas exteriores (Nativas de patas cortas sin cruces)
        y_dim_b = y_pos - 0.16
        self.cota_lineal_cad(x_pos, y_pos, x_pos + b, y_pos, y_dim_b, text_below=True)
        self.cota_vertical_cad(y_pos, y_pos + h, x_pos - 0.13, x_obj=x_pos)

        # Sin textos de 'CORTE 1-1', 'CORTE 2-2'


# ==============================================================================
# FUNCIÓN PRINCIPAL DE ENLACE Y GENERACIÓN COMPLETA
# ==============================================================================
def generar_plano_viga_cad(geom, armadura, estribos,
                           tipo_tramo="unico",
                           punto_insercion=None,
                           distancia_secciones_y=None,
                           escala=25.0):
    """
    Función de entrada para generar el plano estructural completo en AutoCAD.
    """
    print("\n" + "=" * 80)
    print("  GENERACIÓN DE PLANOS ESTRUCTURALES EN AUTOCAD (E.060 / ACI 318)")
    print("  Escala 1:25 - Detallado Oficial de Ingeniería")
    print("=" * 80)

    gen = GeneradorPlanoAutoCAD(escala=escala)
    if not gen.conectar():
        print("   [!] No se pudo conectar a AutoCAD.")
        return False

    print("   [+] Conexión establecida con AutoCAD exitosamente.")
    try:
        print(f"   [+] Documento activo: '{gen.doc.Name}'")
    except Exception:
        pass

    # Determinación interactiva del punto de inserción
    if punto_insercion is None:
        print("   [i] Cambie a AutoCAD y HAGA CLIC en el punto de inserción del ALZADO...")
        pto_alzado = gen.pedir_punto("Haga clic en el punto de inserción del plano (esquina viga): ")
        if pto_alzado is None:
            print("   [!] Clic no detectado o cancelado. Utilizando origen (0, 0) por defecto.")
            pto_alzado = (0.0, 0.0, 0.0)
    else:
        pto_alzado = (float(punto_insercion[0]), float(punto_insercion[1]), 0.0)

    print(f"   - Dibujando Elevación de Viga en ({pto_alzado[0]:.2f}, {pto_alzado[1]:.2f}) [Condición: {tipo_tramo.upper()}]...")
    y_tit_viga = gen.dibujar_alzado(pto_alzado, geom, armadura, estribos, tipo_tramo=tipo_tramo)

    # Ubicación limpia de los cortes transversales contiguos bajo el alzado
    h_viga = float(geom['h'])
    if distancia_secciones_y is not None:
        pto_secc_y = pto_alzado[1] - float(distancia_secciones_y)
    else:
        y_top_secc = y_tit_viga - 0.40
        pto_secc_y = y_top_secc - h_viga

    pto_secc = (pto_alzado[0], pto_secc_y, 0.0)
    print(f"   - Dibujando Cortes Transversales en Y={pto_secc[1]:.2f}...")

    def lista_barras(l):
        res = []
        for it in l:
            if isinstance(it, (list, tuple)) and len(it) >= 2:
                c = int(it[0])
                d = str(it[1])
            elif isinstance(it, dict):
                c = int(it.get('cant', 0))
                d = str(it.get('diam', '5/8"'))
            else:
                continue
            res.extend([d] * c)
        return res

    barras_s_cont = lista_barras(armadura.get('sup_cont', []))
    barras_i_cont = lista_barras(armadura.get('inf_cont', []))
    barras_s_izq = lista_barras(armadura.get('sup_adic_izq', [])) if float(armadura.get('corte_sup_izq', 0.0)) > 0 else []
    barras_s_der = lista_barras(armadura.get('sup_adic_der', [])) if float(armadura.get('corte_sup_der', 0.0)) > 0 else []
    barras_i_cen = lista_barras(armadura.get('inf_adic_cen', [])) if float(armadura.get('long_balancin', 0.0)) > 0 else []
    barras_i_izq = lista_barras(armadura.get('inf_adic_izq', [])) if float(armadura.get('corte_inf_izq', 0.0)) > 0 else []
    barras_i_der = lista_barras(armadura.get('inf_adic_der', [])) if float(armadura.get('corte_inf_der', 0.0)) > 0 else []
    barras_piel = lista_barras(armadura.get('piel_barras', [])) if armadura.get('requiere_torsion', False) else []

    txt_s_izq_full = combinar_textos_armadura(armadura.get('txt_sup_cont', ''), armadura.get('txt_sup_ad_izq', ''))
    txt_s_der_full = combinar_textos_armadura(armadura.get('txt_sup_cont', ''), armadura.get('txt_sup_ad_der', ''))
    txt_i_izq_full = combinar_textos_armadura(armadura.get('txt_inf_cont', ''), armadura.get('txt_inf_ad_izq', ''))
    txt_i_der_full = combinar_textos_armadura(armadura.get('txt_inf_cont', ''), armadura.get('txt_inf_ad_der', ''))
    txt_i_cen_full = combinar_textos_armadura(armadura.get('txt_inf_cont', ''), armadura.get('txt_inf_ad_cen', ''))

    sec1_data = {
        'sup': barras_s_cont + barras_s_izq,
        'inf': barras_i_cont + barras_i_izq,
        'piel': barras_piel,
        'txt_sup': txt_s_izq_full,
        'txt_inf': txt_i_izq_full
    }

    sec2_data = {
        'sup': barras_s_cont,
        'inf': barras_i_cont + barras_i_cen,
        'piel': barras_piel,
        'txt_sup': combinar_textos_armadura(armadura.get('txt_sup_cont', ''), ''),
        'txt_inf': txt_i_cen_full
    }

    sec3_data = {
        'sup': barras_s_cont + barras_s_der,
        'inf': barras_i_cont + barras_i_der,
        'piel': barras_piel,
        'txt_sup': txt_s_der_full,
        'txt_inf': txt_i_der_full
    }

    L_total = float(geom['L_n'])
    b_viga = float(geom['b'])
    c_izq = float(geom.get('c_izq', 0.50))

    sep_min_cortes = 1.45
    sep_cortes = max(sep_min_cortes, (L_total - b_viga) / 2.0)

    x_mid_alzado = pto_secc[0] + c_izq + (L_total / 2.0)
    x_s2 = x_mid_alzado - (b_viga / 2.0)
    x_s1 = x_s2 - sep_cortes
    x_s3 = x_s2 + sep_cortes

    # Dibujar las 3 secciones (sin textos de CORTE 1-1, CORTE 2-2)
    gen.dibujar_seccion((x_s1, pto_secc[1]), geom, sec1_data)
    gen.dibujar_seccion((x_s2, pto_secc[1]), geom, sec2_data)
    gen.dibujar_seccion((x_s3, pto_secc[1]), geom, sec3_data)

    print("   [+] Plano estructural generado exitosamente en AutoCAD.")
    print("=" * 80 + "\n")
    return True
