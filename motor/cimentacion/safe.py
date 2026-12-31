# -*- coding: utf-8 -*-
"""Exportar la cimentación al SAFE abierto (API CSI, la misma estructura que ETABS), para obtener lo mismo que la app.

Modo «completo» (en un modelo nuevo de SAFE): el mismo modelo que analiza el motor.
- Zapatas: losas tipo Footing (Shell-Thin: el DKQ del motor) con su espesor y un resorte de área ks que solo trabaja a
  compresión.
- Columnas y placas: la silueta de la columna y de cada tramo de la placa como losa Stiff con el espesor de su zapata
  (la región rígida del motor; como la modela Luis); la carga de la columna en su nudo de ETABS y la de cada nudo de la
  base de la placa en su nudo (muros discretizados), o su resultante si no hay reacciones por nudo.
- Vigas de cimentación: barras con su sección y un resorte lineal ks·b (y ks·b³/12 al giro) solo a compresión, del
  nudo de ETABS de una columna o de un nudo de una placa (un extremo del muro) a otro; los tramos dentro de una zapata pesan
  solo lo que sobresalen de ella (modificador de peso (h − h_z)/h), como en el motor.
- Peso propio en CM (SAFE lo metra con γc = 2.4; en las siluetas Stiff, que SAFE no pesa, como carga de área); relleno
  (γr·hr) en CM y s/c del piso en CV como carga de área, descontadas bajo las huellas, igual que en el motor.
- Punzonamiento: SAFE revisa el perímetro crítico del motor (columnas en T o L, excéntricas de su nudo y placas), con el
  mismo d; en una placa, en el nudo más cercano a su centro. Sin ese perímetro SAFE solo revisa cargas con lados.
- Franjas de diseño: dos por zapata, de todo su ancho («Z1-X» en la capa A y «Z1-Y» en la B): SAFE integra en ellas M11 y
  M22, los momentos con que el motor calcula el acero.
- Diseño de losas con ACI 318-08 y los φ de la E.060 (9.3.2: flexión 0.90, compresión 0.70, corte 0.85), que tiene sus
  mismas fórmulas de corte y punzonamiento, con las combinaciones últimas del proyecto (no las automáticas de SAFE).
Modo «cargas»: solo los patrones y las cargas de cada columna (en su nudo) y placa, para un modelo armado por el usuario.

Cargas: CM, CV, SX, SY (y SZ) con P, Mx y My de cada elemento en globales y con el signo del modo dominante (el sismo
espectral sin signo pierde el par de volteo). Las fuerzas horizontales no se exportan (el modelo de placa no las toma).
Combinaciones: las 14 del motor (servicio y últimas, E.060 9.2 y 15.2.5); como los resortes solo trabajan a
compresión, cada una es un caso estático no lineal (CSI: el levantamiento no admite combinaciones espectrales) y una
combinación de diseño con ese caso. Dos envolventes las resumen: ENV SERVICIO (presiones) y ENV ULTIMAS (concreto).
Unidades: tonf, m (eUnits Ton_m_C = 12).
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .cargas import extremo_viga
from .combinaciones import Combo
from .suelo import GAMMA_CONCRETO

UNIDADES_TON_M = 12
MAT_CONCRETO, MAT_ACERO, LOSA_FOOTING, LOSA_STIFF = 2, 6, 6, 2   # eMatType y eSlabType: Stiff = 2 (no Drop = 1)
CASCARA_DELGADA = 1                             # Shell-Thin (DKQ): el mismo elemento del motor
PATRON_TIPO = {"CM": 1, "CV": 3, "SX": 5, "SY": 5, "SZ": 5}
NU_CONCRETO = 0.2
DIR_GRAVEDAD = 10                               # SetLoadUniform: dirección de la gravedad
COMPRESION = 1                                  # NonlinearOption: solo compresión
# E de la huella rígida respecto del concreto: la losa Stiff tiende al bloque rígido del motor como 1/E (banco con malla
# idéntica: momentos junto a las esquinas de la columna 0.25–0.8 % con ×10⁴, 0.03–0.08 % con ×10⁵). Pero el desequilibrio
# mínimo que SAFE alcanza en el no lineal crece igual (demo: 6·10⁻⁷ con ×10⁴, 6·10⁻⁶ con ×10⁵): ×10⁴ con 10⁻⁵.
FACTOR_RIGIDO = 1.0e4
# Control de la solución no lineal (SetSolControlParameters): pasos, subpasos fallidos, iteraciones a rigidez constante
# y Newton-Raphson (las de SAFE), tolerancia de fuerzas. Con los 10⁻⁴ de SAFE el contacto con levantamiento queda w 0.2 %
# fuera de su propia solución (banco E3); con 10⁻⁵, por encima del piso de SAFE, se acerca a la del motor.
CONTROL_NO_LINEAL = (200, 50, 10, 40, 1.0e-5, False, 0.01, 20, 0.1, 1.618)

# Malla de losas de SAFE (m). Su punzonamiento descuenta la reacción de nudos enteros: colegio, 14 zapatas, Vu del motor
# respecto de SAFE con 0.25 m, D/C +0.9 a +13.7 %; con 0.15 m, 0 a +3.1 % y el mismo tiempo que la General de 0.25 m
TAM_MALLA_SAFE = 0.15
CODIGO_LOSAS = "ACI 318-08"
PHI_E060 = {"PhiTen": "0.9", "PhiComp": "0.7", "PhiShear": "0.85"}      # E.060 9.3.2
# Ubicación de SAFE según los lados del perímetro que faltan (en el borde de la zapata); borde 1 a 4: −Y, +X, +Y, −X
UBICACION = {"": "Interior", "-Y": "Edge 1", "+X": "Edge 2", "+Y": "Edge 3", "-X": "Edge 4",
             "-Y-X": "Corner 1", "-Y+X": "Corner 2", "+X+Y": "Corner 3", "+Y-X": "Corner 4"}
SUMA, ENVOLVENTE = 0, 1                         # eCombType
ENVOLVENTES = {"servicio": "ENV SERVICIO", "ultima": "ENV ULTIMAS"}

P2 = Tuple[float, float]


class ErrorSafe(RuntimeError):
    pass


def _modelo_abierto(sm: Any) -> bool:
    """SAFE en su pantalla de inicio (abierto a mano, sin modelo) no tiene archivo: ahí toda llamada falla en silencio."""
    try:
        return sm.GetModelFilename(True) is not None
    except Exception:
        return False


def _vacio(sm: Any) -> bool:
    try:
        return all(int(q.Count()) == 0 for q in (sm.AreaObj, sm.FrameObj, sm.PointObj))
    except Exception:
        return False


def _acepta_areas(sm: Any) -> bool:
    """Prueba con una losa que se borra. Un modelo iniciado y sin crear tiene nombre y acepta barras y puntos, pero
    rechaza toda área con el código 1: así salían las vigas de cimentación y ninguna zapata (medido en SAFE 22.6)."""
    r = sm.AreaObj.AddByCoord(4, [0.0, 1.0, 1.0, 0.0], [0.0, 0.0, 1.0, 1.0], [0.0] * 4, "", "Default")
    if (r[-1] if isinstance(r, (list, tuple)) else r) != 0:
        return False
    sm.AreaObj.Delete(_nombre(r))
    return True


def _nuevo_en_blanco(sm: Any) -> None:
    for _ in range(2):                                   # tras un modelo a medio crear, el primer NewBlank puede fallar
        try:
            if sm.InitializeNewModel(UNIDADES_TON_M) == 0 and sm.File.NewBlank() == 0 and _acepta_areas(sm):
                return
        except Exception:
            continue
    raise ErrorSafe("SAFE no pudo crear un modelo en blanco: cierre SAFE y vuelva a exportar (la app abre uno).")


def conectar_safe(modo: str = "completo") -> Any:
    """SapModel de SAFE listo para exportar.

    «completo»: siempre en un modelo en blanco nuevo, en el SAFE abierto si no tiene modelo o el suyo no tiene elementos; si
    no hay SAFE abierto, se abre uno. Nunca se toca un modelo con elementos. «cargas»: el modelo que el usuario tiene abierto en SAFE."""
    import comtypes.client
    helper = comtypes.client.CreateObject("SAFEv1.Helper")
    try:
        import comtypes.gen.SAFEv1 as S
        helper = helper.QueryInterface(S.cHelper)
    except Exception:
        pass
    try:
        obj = helper.GetObject("CSI.SAFE.API.ETABSObject")
    except Exception:
        obj = None
    sm = getattr(obj, "SapModel", None) if obj is not None else None
    if sm is None:
        if modo != "completo":
            raise ErrorSafe("No hay un SAFE abierto: abra en SAFE el modelo que recibe las cargas y vuelva a exportar.")
        try:                                          # se abre un SAFE nuevo, visible, que queda abierto para el usuario
            obj = helper.CreateObjectProgID("CSI.SAFE.API.ETABSObject")
            if obj.ApplicationStart() != 0:
                raise RuntimeError("ApplicationStart")
        except Exception as e:
            raise ErrorSafe("No se pudo abrir SAFE: ábralo y vuelva a exportar.") from e
        sm = obj.SapModel
        _nuevo_en_blanco(sm)
        return sm
    if modo != "completo":
        if not _modelo_abierto(sm):
            raise ErrorSafe("SAFE está abierto sin modelo: abra el modelo que recibe las cargas y vuelva a exportar.")
    elif not _modelo_abierto(sm) or _vacio(sm):
        _nuevo_en_blanco(sm)
    else:
        raise ErrorSafe("El SAFE abierto ya tiene un modelo con elementos: para el modelo completo cree uno nuevo en blanco "
                        "(File > New Model) o cierre SAFE (la app abre uno), y vuelva a exportar.")
    return sm


def _nombre(res: Any) -> str:
    """Nombre asignado que devuelve una llamada con Name de entrada/salida (comtypes devuelve una tupla)."""
    if isinstance(res, (list, tuple)):
        for v in res:
            if isinstance(v, str):
                return v
    return str(res)


class ExportadorSafe:
    def __init__(self, sm: Any) -> None:
        self.sm = sm
        self.avisos: List[str] = []
        self.n = {"zapatas": 0, "vigas": 0, "cargas": 0, "casos": 0}
        self._stiff: set = set()
        self._dim: Dict[str, P2] = {}        # nudo de la carga de una columna → su sección, para el punzonamiento
        self._puestas: set = set()           # (nudo, caso) ya cargados en esta exportación
        self._acero = ""                     # material de refuerzo de SAFE
        self._pendientes: List[str] = []     # tablas editadas sin aplicar
        self._franjas: List[List[str]] = []
        self._punz: List[List[str]] = []
        self._perimetros: List[List[str]] = []
        self._secciones: Dict[str, Dict[str, str]] = {}   # resorte lineal de cada sección de viga ya definida → su rigidez

    def _llamar(self, desc: str, fn: Any, *args: Any) -> Any:
        """La API de CSI no lanza errores: devuelve un código (0 = bien), solo o al final de la tupla. Uno distinto de 0
        se informa como aviso y se sigue con lo demás."""
        try:
            r = fn(*args)
        except Exception as e:
            self.avisos.append(f"{desc}: {e}")
            return None
        cod = r[-1] if isinstance(r, (list, tuple)) and r and isinstance(r[-1], int) else r if isinstance(r, int) else 0
        if cod != 0:
            self.avisos.append(f"{desc}: SAFE devolvió el código {cod}")
            return None
        return r

    # Definiciones ---------------------------------------------------------------------------------------------------
    def _nombres(self, lista: Any) -> List[str]:
        try:
            r = lista.GetNameList(0, [])
            return [str(n) for n in (r[1] or [])]
        except Exception:
            return []

    def patrones(self, casos: Sequence[str], peso_propio: bool) -> None:
        ya = set(self._nombres(self.sm.LoadPatterns))        # los del modelo del usuario se usan como están
        for c in casos:
            if c in ya:
                continue
            self._llamar(f"Patrón {c}", self.sm.LoadPatterns.Add, c, PATRON_TIPO.get(c, 8), 1.0 if (c == "CM" and peso_propio) else 0.0, True)

    def materiales(self, E: float, fc: float, fy: float) -> None:
        pm = self.sm.PropMaterial
        # La Stiff sin peso: SAFE no lo cuenta (demo: faltaban 4.97 t, el de las siluetas); va como carga de área en CM
        for nom, e, peso in (("CONCRETO_CIM", E, GAMMA_CONCRETO), ("RIGIDO_CIM", E * FACTOR_RIGIDO, 0.0)):
            self._llamar(f"Material {nom}", pm.SetMaterial, nom, MAT_CONCRETO)
            self._llamar(f"Material {nom}", pm.SetMPIsotropic, nom, e, NU_CONCRETO, 9.9e-6)
            self._llamar(f"Material {nom}", pm.SetWeightAndMass, nom, 1, peso)
            # f'c y fy (tonf/m²) del diseño: sin ellos SAFE diseña con los de su plantilla (f'c 281, fy 4218 kgf/cm²)
            self._llamar(f"f'c de {nom}", pm.SetOConcrete_1, nom, fc * 10, False, 1.0, 2, 4, 0.002219, 0.005, -0.1)
        self.editar_tabla("Material Properties - Basic Mechanical Properties", {
            nom: {"G12": f"{e / (2 * (1 + NU_CONCRETO)):.6g}"} for nom, e in (("CONCRETO_CIM", E), ("RIGIDO_CIM", E * FACTOR_RIGIDO))})
        try:
            barras = [str(n) for n in pm.GetNameList(0, [], MAT_ACERO)[1] or []]
        except Exception:
            barras = []
        self._acero = barras[0] if barras else ""
        for nom in barras:
            self._llamar(f"fy de {nom}", pm.SetORebar_1, nom, fy * 10, 1.5 * fy * 10, 1.1 * fy * 10, 1.65 * fy * 10, 2, 1, 0.01, 0.09, -0.1, False)

    def editar_tabla(self, tabla: str, valores: Dict[str, Dict[str, str]]) -> None:
        """Escribe campos de una tabla de SAFE: por fila (su primer campo) o «*» para todas. Queda pendiente hasta
        `aplicar_tablas`. Hace falta porque SAFE 22 no usa en el análisis lo que fijan algunas funciones de la API
        (comprobado con un caso de resultado conocido): SetLineSpringProp deja la rigidez en 1 N/mm/mm y lineal, y
        SetMPIsotropic deja el G12 de la plantilla."""
        dt = self.sm.DatabaseTables
        r = self._llamar(f"{tabla} (leer)", dt.GetTableForEditingArray, tabla, "", 0, [], 0, [])
        if not isinstance(r, (list, tuple)) or len(r) < 4 or not r[1] or not r[2]:
            self.avisos.append(f"{tabla}: SAFE no entregó la tabla")
            return
        version, campos, n, datos = r[0], list(r[1]), r[2], list(r[3])
        nc, filas = len(campos), {str(r[3][i * len(campos)]) for i in range(n)}
        faltan = sorted({k for v in valores.values() for k in v} - set(campos)) + sorted(set(valores) - filas - {"*"})
        if faltan:
            self.avisos.append(f"{tabla}: no está {', '.join(f'«{k}»' for k in faltan)}")
        for i in range(n):
            for k, v in {**valores.get("*", {}), **valores.get(str(datos[i * nc]), {})}.items():
                if k in campos:
                    datos[i * nc + campos.index(k)] = v
        if self._llamar(f"{tabla} (escribir)", dt.SetTableForEditingArray, tabla, version, campos, n, datos) is not None:
            self._pendientes.append(tabla)

    def llenar_tabla(self, tabla: str, campos: Sequence[str], filas: Sequence[Sequence[str]]) -> None:
        """Escribe filas nuevas en una tabla de SAFE (franjas, combinaciones de diseño, perímetros)."""
        if not filas:
            return
        r = self._llamar(f"{tabla} (leer)", self.sm.DatabaseTables.GetTableForEditingArray, tabla, "", 0, [], 0, [])
        if not isinstance(r, (list, tuple)):
            self.avisos.append(f"{tabla}: SAFE no entregó la tabla")
            return
        if self._llamar(f"{tabla} (escribir)", self.sm.DatabaseTables.SetTableForEditingArray, tabla, r[0], list(campos), len(filas),
                        [str(v) for f in filas for v in f]) is not None:
            self._pendientes.append(tabla)

    # Diseño ---------------------------------------------------------------------------------------------------------
    def codigo_diseno(self, rec: float) -> None:
        """ACI 318-08 con los φ de la E.060 y el recubrimiento del proyecto (libre, a la capa exterior)."""
        self.editar_tabla("Program Control", {"*": {"ConcSlbCode": CODIGO_LOSAS}})
        self.editar_tabla(f"Concrete Design Preferences - {CODIGO_LOSAS}", {"*": {**PHI_E060, "CoverTop": f"{rec:g}", "CoverBot": f"{rec:g}"}})

    def franjas(self, id_z: str, caja: Tuple[float, float, float, float]) -> None:
        """Dos franjas por el centro de la zapata y de todo su ancho, una en cada dirección."""
        x0, y0, x1, y1 = caja
        xm, ym = (x0 + x1) / 2, (y0 + y1) / 2
        for eje, capa, a, b, m in (("X", "A", (x0, ym), (x1, ym), (y1 - y0) / 2), ("Y", "B", (xm, y0), (xm, y1), (x1 - x0) / 2)):
            ps = [_nombre(r) if (r := self._llamar(f"Franja {id_z}-{eje}", self.sm.PointObj.AddCartesian, *p, 0.0, "")) is not None else "" for p in (a, b)]
            if all(ps):
                self._franjas.append([f"{id_z}-{eje}", *ps, *[f"{m:g}"] * 4, "No", capa])

    def punzonamiento(self, punto: str, xy: P2, pol: Sequence[P2], caja: Tuple[float, float, float, float], d: float) -> None:
        """Perímetro crítico ``pol`` (en globales) y d del motor en el punto de carga ``xy``; un lado sobre el borde de la
        zapata no resiste. SAFE lo guarda relativo al punto: con las globales revisaba la zapata vecina. La ubicación se
        fija: en «Auto» tomaba por columna de borde (αs = 30) a una interior con sus cuatro lados (αs = 40, E.060 11.12.2.1)."""
        lado = lambda a, b: any(abs(a[k] - v) < 1e-4 and abs(b[k] - v) < 1e-4 for k, v in ((0, caja[0]), (0, caja[2]), (1, caja[1]), (1, caja[3])))  # noqa: E731
        xs, ys = [p[0] for p in pol], [p[1] for p in pol]
        libres = "".join(n for n, a, b in (("-Y", min(ys), caja[1]), ("+X", max(xs), caja[2]), ("+Y", max(ys), caja[3]), ("-X", min(xs), caja[0])) if abs(a - b) < 1e-4)
        self._punz.append([punto, "Program Determined", UBICACION.get(libres, "Auto"), "Specified Perimeter", "Specified", f"{d:.6g}", "Auto", "None"])
        for a, b in zip(pol, list(pol[1:]) + [pol[0]]):
            self._perimetros.append([punto, f"{a[0] - xy[0]:.6g}", f"{a[1] - xy[1]:.6g}", "0", "Yes" if lado(a, b) else "No"])

    def escribir_diseno(self, combos: Sequence[Combo]) -> None:
        """Franjas, perímetros y combinaciones de diseño: después de las cargas, porque SAFE descarta sin aviso el perímetro
        de un punto cuya carga no tiene todavía sus lados, y las combinaciones que aún no existen."""
        self.llenar_tabla("Concrete Slab Design Load Combination Data", ["ComboType", "ComboName"], [["Strength", c.nombre] for c in combos if c.tipo == "ultima"])
        self.llenar_tabla("Strip Object Connectivity", ["Name", "StartPoint", "EndPoint", "WStartLeft", "WStartRight", "WEndLeft", "WEndRight", "AutoWiden", "Layer"], self._franjas)
        self.llenar_tabla("Concrete Slab Design Overwrites - Punching Shear - General", ["UniqueName", "CheckPunchingShear", "LocationType", "Perimeter", "EffDepthType", "EffDepth", "OpeningDef", "RebarType"], self._punz)
        self.llenar_tabla("Concrete Slab Design Overwrites - Punching Shear - Perimeter", ["UniqueName", "XCoord", "YCoord", "Radius", "IsNull"], self._perimetros)

    def aplicar_tablas(self) -> None:
        """Aplica juntas las tablas editadas: cada aplicación rehace el modelo de SAFE (3.5 s), sea cual sea la tabla."""
        if not self._pendientes:
            return
        a = self._llamar("Tablas (aplicar)", self.sm.DatabaseTables.ApplyEditedTables, True, 0, 0, 0, 0, "")
        if a is not None and isinstance(a, (list, tuple)) and (a[0] or a[1]):
            self.avisos.append(f"SAFE no aplicó algún valor de: {', '.join(self._pendientes)} ({str(a[-2]).strip()[-200:]})")
        self._pendientes = []

    def mallar_vigas(self, tam: float) -> None:
        """Malla de las vigas cada `tam` (m), como el motor. Sin esto SAFE deja cada tramo como un solo elemento y su
        resorte lineal se concentra en los dos extremos: el suelo no empuja la viga en la luz (comprobado en el demo)."""
        self.editar_tabla("Frame Assignments - Frame Auto Mesh Options", {"*": {"AutoMesh": "Yes", "MaxLength": "Yes", "SegLength": f"{tam:g}"}})

    def malla(self, tam: float) -> None:
        """Malla de las losas: Rectangular, con líneas por todos los nudos (sin «Localized Meshing») y a lo más
        ``TAM_MALLA_SAFE``. Con la General las franjas daban 5 % menos de momento en la cara de la columna (hasta 14 %) que el
        equilibrio con las propias presiones de SAFE; con la Rectangular, 0.4 %."""
        self.editar_tabla("Analysis Options - Automatic Mesh Settings for Floors", {"*": {
            "MeshOpt": "Rectangular", "Localized": "No", "MergeJoints": "Yes", "MaxMeshSize": f"{min(tam, TAM_MALLA_SAFE):g}"}})

    def losa_rigida(self, h: float) -> str:
        """Losa Stiff de la silueta de columnas y placas (como las modela Luis en SAFE): el espesor de su zapata; una
        propiedad por espesor. Su peso va como carga muerta (SAFE no le calcula peso propio a una losa Stiff)."""
        nom = f"STIFF-{round(h * 100):d}"
        if nom not in self._stiff:
            self._llamar(f"Losa {nom}", self.sm.PropArea.SetSlab, nom, LOSA_STIFF, CASCARA_DELGADA, "RIGIDO_CIM", h)
            self._stiff.add(nom)
        return nom

    def resorte_area(self, ks: float) -> str:
        nom = f"SUELO_{ks / 1000:.2f}"                   # ks en kgf/cm³ en el nombre
        self._llamar(f"Resorte {nom}", self.sm.PropAreaSpring.SetAreaSpringProp, nom, 0.0, 0.0, ks, COMPRESION)
        return nom

    # Objetos --------------------------------------------------------------------------------------------------------
    def area(self, pol: Sequence[P2], prop: str) -> str:
        # Siempre antihorario: SAFE orienta el eje local 3 por el orden de los vértices y, en un área horaria, el resorte
        # solo a compresión toma el asentamiento como tracción y no trabaja (placa del demo sin suelo debajo: w +4.5 %)
        pol = list(pol)
        if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pol, pol[1:] + pol[:1])) < 0:
            pol.reverse()
        xs, ys = [float(p[0]) for p in pol], [float(p[1]) for p in pol]
        r = self._llamar(f"Área {prop}", self.sm.AreaObj.AddByCoord, len(pol), xs, ys, [0.0] * len(pol), "", prop)
        return _nombre(r) if r is not None else ""

    def carga_area(self, nom: str, caso: str, q: float) -> None:
        if nom and abs(q) > 1e-9:
            # Dir 10 = gravedad (positivo hacia abajo); 6 es Z global (hacia arriba) y dejaba el relleno y la s/c empujando
            self._llamar(f"Carga de área {nom}", self.sm.AreaObj.SetLoadUniform, nom, caso, q, DIR_GRAVEDAD, False)

    def carga_puntual(self, x: float, y: float, casos: Dict[str, List[float]], dim: Optional[P2] = None) -> str:
        r = self._llamar("Punto de carga", self.sm.PointObj.AddCartesian, x, y, 0.0, "")
        nom = _nombre(r) if r is not None else ""
        if not nom:
            return ""
        for caso, v in casos.items():
            valor = [0.0, 0.0, float(v[2]), float(v[3]), float(v[4]), 0.0]        # Fz, Mx, My (z arriba)
            # Replace en la primera carga del nudo: al exportar otra vez al mismo modelo se reemplaza, no se suma. Los demás
            # elementos del mismo nudo (columna en la punta de un muro, dos muros en esquina) suman su parte
            self._llamar(f"Carga en {nom} ({caso})", self.sm.PointObj.SetLoadForce, nom, caso, valor, (nom, caso) not in self._puestas)
            self._puestas.add((nom, caso))
        if dim:
            self._dim[nom] = dim
        self.n["cargas"] += 1
        return nom

    def dimensiones_cargas(self) -> None:
        """Sección de cada columna en su carga (XDim, YDim): sin ella SAFE no revisa su punzonamiento."""
        if not self._dim:
            return
        self.editar_tabla("Joint Loads Assignments - Force", {k: {"XDim": f"{d[0]:g}", "YDim": f"{d[1]:g}"} for k, d in self._dim.items()})

    def resortes_lineales(self) -> None:
        """La tabla de resortes lineales lleva la rigidez por unidad de largo en 1/1000 de la unidad presente (probado: con
        1.6 una viga con 16 tonf/m asienta 1.000 cm = 16/1600)."""
        filas = {k: v for k, v in self._secciones.items() if v}
        if filas:
            self.editar_tabla("Spring Property Definitions - Line Springs", filas)

    def viga(self, a: P2, b: P2, seccion: str, ancho: float, alto: float, ks: float, resorte: bool,
             cajas: Sequence[Tuple[float, float, float, float]] = (), alturas: Sequence[float] = (), rec: float = 0.0945) -> None:
        """Viga partida en los bordes de las zapatas: como en el motor, el resorte (ks·b y ks·b³/12 al giro) solo va en los
        tramos fuera de ellas; dentro, la viga se apoya en la zapata (su resorte de área ya es el suelo) y solo pesa lo
        que sobresale de ella, (h − h_z)/h (``alturas``: h_z de cada caja; el volumen común ya pesa como zapata). ``rec``: del
        borde al centro del acero (7.5 cm + estribo 3/8" + media barra, el del motor)."""
        pr = f"VIGA_{seccion}_{ks / 1000:.2f}"
        if seccion not in self._secciones:
            self._secciones[seccion] = {}
            self._llamar(f"Sección {seccion}", self.sm.PropFrame.SetRectangle, seccion, "CONCRETO_CIM", alto, ancho)
            # Sección tipo viga (la de SAFE por defecto es columna): la diseña como viga y le aplica su 0.1·J, como el motor
            self._llamar(f"Tipo viga {seccion}", self.sm.PropFrame.SetRebarBeam, seccion, self._acero, self._acero, rec, rec, 0.0, 0.0, 0.0, 0.0)
        if resorte and pr not in self._secciones:
            self._llamar(f"Resorte {pr}", self.sm.PropLineSpring.SetLineSpringProp, pr, 0.0, 0.0, ks * ancho, ks * ancho ** 3 / 12, 0, COMPRESION)
            self._secciones[pr] = {"VertStiff": f"{ks * ancho / 1000:.6g}", "RotStiff": f"{ks * ancho ** 3 / 12 / 1000:.6g}", "NonlinOpt": "Compression Only"}
        dx, dy = b[0] - a[0], b[1] - a[1]
        ts = {0.0, 1.0}
        for x0, y0, x1, y1 in cajas:                       # cruces con los bordes de cada zapata
            for t in ([(x - a[0]) / dx for x in (x0, x1)] if abs(dx) > 1e-9 else []) + ([(y - a[1]) / dy for y in (y0, y1)] if abs(dy) > 1e-9 else []):
                if 1e-6 < t < 1 - 1e-6:
                    px, py = a[0] + dx * t, a[1] + dy * t
                    if x0 - 1e-6 <= px <= x1 + 1e-6 and y0 - 1e-6 <= py <= y1 + 1e-6:
                        ts.add(round(t, 9))
        tt, creados = sorted(ts), 0
        for t0, t1 in zip(tt, tt[1:]):
            p, q = (a[0] + dx * t0, a[1] + dy * t0), (a[0] + dx * t1, a[1] + dy * t1)
            r = self._llamar(f"Viga {seccion}", self.sm.FrameObj.AddByCoord, p[0], p[1], 0.0, q[0], q[1], 0.0, "", seccion)
            nom = _nombre(r) if r is not None else ""
            creados += bool(nom)
            mx, my = (p[0] + q[0]) / 2, (p[1] + q[1]) / 2
            zi = next((i for i, (x0, y0, x1, y1) in enumerate(cajas) if x0 - 1e-6 <= mx <= x1 + 1e-6 and y0 - 1e-6 <= my <= y1 + 1e-6), -1)
            if nom and resorte and zi < 0:
                self._llamar(f"Resorte en {nom}", self.sm.FrameObj.SetSpringAssignment, nom, pr)
            if nom and zi >= 0 and zi < len(alturas):
                # Modificadores: área, corte 2 y 3, torsión, I22, I33, masa y peso
                peso = max(0.0, alto - alturas[zi]) / alto
                self._llamar(f"Peso de {nom}", self.sm.FrameObj.SetModifiers, nom, [1.0] * 7 + [peso])
        self.n["vigas"] += creados == len(tt) - 1

    # Casos y combinaciones ------------------------------------------------------------------------------------------
    def combinaciones(self, combos: Sequence[Combo], no_lineal: bool) -> None:
        ya = set(self._nombres(self.sm.RespCombo))
        for c in combos:
            casos = list(c.factores)
            if c.nombre in ya:                                 # exportada antes: se rehace con sus factores
                self._llamar(f"Combinación {c.nombre}", self.sm.RespCombo.Delete, c.nombre)
            if no_lineal:
                caso = f"NL {c.nombre}"
                snl = self.sm.LoadCases.StaticNonlinear
                self._llamar(f"Caso {caso}", snl.SetCase, caso)
                self._llamar(f"Cargas de {caso}", snl.SetLoads, caso, len(casos), ["Load"] * len(casos), casos, [float(c.factores[k]) for k in casos])
                self._llamar(f"Control de {caso}", snl.SetSolControlParameters, caso, *CONTROL_NO_LINEAL)
                self._llamar(f"Combinación {c.nombre}", self.sm.RespCombo.Add, c.nombre, SUMA)
                self._llamar(f"Combinación {c.nombre}", self.sm.RespCombo.SetCaseList, c.nombre, 0, caso, 1.0)
            else:
                self._llamar(f"Combinación {c.nombre}", self.sm.RespCombo.Add, c.nombre, SUMA)
                for k in casos:
                    self._llamar(f"Combinación {c.nombre}", self.sm.RespCombo.SetCaseList, c.nombre, 0, k, float(c.factores[k]))
            self.n["casos"] += 1
        for tipo, nom in ENVOLVENTES.items():
            suyas = [c.nombre for c in combos if c.tipo == tipo]
            if nom in ya:
                self._llamar(f"Combinación {nom}", self.sm.RespCombo.Delete, nom)
            if suyas:
                self._llamar(f"Combinación {nom}", self.sm.RespCombo.Add, nom, ENVOLVENTE)
                for c in suyas:
                    self._llamar(f"Combinación {nom}", self.sm.RespCombo.SetCaseList, nom, 1, c, 1.0)


def exportar(ctx: Any, modelo: Any, sm: Any, modo: str = "completo") -> Dict[str, Any]:
    """Exporta al SapModel de SAFE. ``ctx``: Contexto del motor (cargas, combinaciones, configuración)."""
    ex = ExportadorSafe(sm)
    ex._llamar("Unidades", sm.SetPresentUnits, UNIDADES_TON_M)
    casos = sorted({k for c in ctx.cargas.values() for k in c.casos} | {"CM", "CV"}, key=lambda k: ["CM", "CV", "SX", "SY", "SZ"].index(k) if k in ("CM", "CV", "SX", "SY", "SZ") else 9)
    completo = modo == "completo"
    ex.patrones(casos, peso_propio=completo)
    if completo:
        ex.malla(ctx.cfg.tam_malla)
        ex.materiales(ctx.E, ctx.cfg.fc, ctx.cfg.fy)
        secciones = {s.nombre: s.h for s in modelo.secciones_zapata}
        ctx.h_fondo = max((secciones.get(z.seccion, modelo.seccion_zapata(z.seccion).h) for z in modelo.zapatas), default=0.0)
        for s, h in secciones.items():
            ex._llamar(f"Sección {s}", sm.PropArea.SetSlab, s, LOSA_FOOTING, CASCARA_DELGADA, "CONCRETO_CIM", h)
        from ..cimentacion_engine import verificar
        diseno = verificar(ctx, modelo)["zapatas"]         # d y perímetro crítico de cada columna y placa
        dentro = lambda z, c: z.x0 - 1e-3 <= c.cx <= z.x1 + 1e-3 and z.y0 - 1e-3 <= c.cy <= z.y1 + 1e-3  # noqa: E731
        for z in modelo.zapatas:
            nom = ex.area([(z.x0, z.y0), (z.x1, z.y0), (z.x1, z.y1), (z.x0, z.y1)], z.seccion)
            if not nom:
                continue
            suelo = ex.resorte_area(ctx.ks(z))
            ex._llamar(f"Resorte en {nom}", sm.AreaObj.SetSpringAssignment, nom, suelo)
            h = secciones.get(z.seccion, modelo.seccion_zapata(z.seccion).h)
            ex.carga_area(nom, "CM", ctx.q_relleno(z, h))
            ex.carga_area(nom, "CV", ctx.cfg.sc_piso)
            ex.n["zapatas"] += 1
            ex.franjas(z.id, (z.x0, z.y0, z.x1, z.y1))
            for c in (c for c in ctx.cargas.values() if dentro(z, c)):
                for pz in c.piezas:        # la silueta de la columna o de cada tramo de la placa, con el espesor de la zapata
                    hn = ex.area(pz, ex.losa_rigida(h))
                    # Donde se superpone, SAFE toma las propiedades del área Stiff: sin su propio resorte, bajo la columna
                    # o la placa no habría suelo (la presión se iba a los lados). Lleva el mismo de la zapata, como el motor
                    if hn:
                        ex._llamar(f"Resorte en {hn}", sm.AreaObj.SetSpringAssignment, hn, suelo)
                    # SAFE suma en la silueta la carga de área de la zapata: bajo la huella el peso del concreto (la Stiff
                    # no tiene peso propio) y ni relleno ni s/c (comprobado: reacción = la del motor)
                    ex.carga_area(hn, "CM", GAMMA_CONCRETO * h - ctx.q_relleno(z, h))
                    ex.carga_area(hn, "CV", -ctx.cfg.sc_piso)
        for v in modelo.vigas:
            a, b = extremo_viga(ctx.cargas, v.colA, v.nudoA), extremo_viga(ctx.cargas, v.colB, v.nudoB)
            if a and b:
                s = modelo.seccion_viga(v.seccion)
                ex.viga(a, b, s.nombre, s.b, s.h, ctx.ks(), v.resorte, [(z.x0, z.y0, z.x1, z.y1) for z in modelo.zapatas],
                        [secciones.get(z.seccion, modelo.seccion_zapata(z.seccion).h) for z in modelo.zapatas])
            else:
                ex.avisos.append(f"Viga {v.id}: uno de sus apoyos no está en la base del modelo")
    if completo and modelo.vigas:
        ex.resortes_lineales()
        ex.mallar_vigas(ctx.cfg.tam_malla)
    for c in ctx.cargas.values():
        if not c.casos:
            continue
        z = next((z for z in modelo.zapatas if dentro(z, c)), None) if completo else None
        pz = (diseno.get(z.id, {}).get("punzonamiento") or {}).get(c.id) if z else None
        k = c.caja()
        dim = (k[2] - k[0], k[3] - k[1]) if pz else None       # lados de la carga: sin ellos SAFE no revisa el punto
        # Columna: un solo punto, su nudo de ETABS (el mismo de la viga). Placa: la reacción de cada nudo de su base en su
        # nudo; el más cercano a su centro lleva el perímetro (las demás cargas de dentro entran al Vu neto)
        puntos = c.nudos or [(c.cx, c.cy, c.casos)]
        cerca = min(range(len(puntos)), key=lambda i: math.dist(puntos[i][:2], (c.cx, c.cy)))
        for i, (x, y, casos) in enumerate(puntos):
            nom = ex.carga_puntual(x, y, casos, dim if i == cerca else None)
            if i == cerca and nom and z and pz:
                x0, y0, x1, y1 = pz["caja"]
                ex.punzonamiento(nom, (x, y), pz.get("poligono") or [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], (z.x0, z.y0, z.x1, z.y1), pz["d"])
        ex.n["cargas"] -= len(puntos) - 1
    ex.dimensiones_cargas()
    if completo:
        ex.codigo_diseno(ctx.cfg.recubrimiento / 100)
    ex.aplicar_tablas()
    ex.combinaciones(ctx.combos, no_lineal=completo)
    if completo:
        ex.escribir_diseno(ctx.combos)
        ex.aplicar_tablas()
        # Como lo modela Luis: todos los nudos sin desplazamiento en planta ni giro alrededor de z (UX, UY, RZ). El modelo
        # de placa no toma fuerzas horizontales y, sin esto, los casos no lineales no convergen (residuo ~1e11)
        ex._llamar("Restricción UX, UY, RZ", sm.PointObj.SetRestraint, "All", [True, True, False, False, False, True], 1)
    ex._llamar("Vista", sm.View.RefreshView, 0, False)
    n = ex.n
    sin_signo = [k for k in ("SX", "SY") if k in casos and k not in (getattr(ctx, "sismo_con_signo", None) or {})]
    if sin_signo:
        ex.avisos.insert(0, f"{', '.join(sin_signo)} sin el signo del modo dominante (valor absoluto de ETABS): reimporte de ETABS "
                            "antes de usar estas cargas en SAFE.")
    # Un modelo a medias no se da por exportado: lo que falta se dice con su causa
    faltan = (completo and (n["zapatas"] < len(modelo.zapatas) or n["vigas"] < len(modelo.vigas))) or (ctx.cargas and not n["cargas"])
    if faltan:
        ex.avisos.sort(key=lambda a: not a.startswith(("Área", "Viga", "Punto")))       # primero lo que no entró
        return {"exportado": False, "mensaje": (f"SAFE recibió {n['zapatas']} de {len(modelo.zapatas)} zapatas y {n['vigas']} de {len(modelo.vigas)} vigas: "
                                                if n["zapatas"] or n["vigas"] else "SAFE no recibió el modelo: ") + (ex.avisos[0] if ex.avisos else "ninguna llamada respondió."),
                "avisos": ex.avisos[:20], **n}
    msg = (f"SAFE: {n['zapatas']} zapatas, {n['vigas']} vigas, " if completo else "SAFE: ") + \
          f"cargas de {n['cargas']} columnas y placas y {n['casos']} combinaciones" + \
          (" (casos no lineales: resortes solo a compresión)." if completo else ".")
    return {"exportado": True, "mensaje": msg + (f" {len(ex.avisos)} aviso(s)." if ex.avisos else ""), "avisos": ex.avisos[:20], **n}
