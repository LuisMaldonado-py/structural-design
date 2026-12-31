# -*- coding: utf-8 -*-
"""
Especificaciones técnicas: cuadros y notas que van en la lámina de estructuras. Todas con el mismo ancho de columna, para
que se apilen una debajo de otra.

Los datos de cada proyecto (suelo, parámetros sísmicos, cargas muertas, niveles) van en blanco, como campos del bloque
que se llenan en AutoCAD con doble clic: «?CAMPO» en los datos de un cuadro, o «?CAMPO|texto» si sale con un texto por
completar.
"""
from __future__ import annotations

import math
from typing import Any, List, Optional, Sequence, Tuple, Union

from .lienzo import ALTO_FILA, ALTURAS, HT, INTERLINEA, Celda, Lienzo, arco, espaciar, partir, rect

W = 4.10                             # ancho común de las especificaciones (m a 1:25: 16.4 cm en papel)
Fila = Union[str, Sequence[str]]     # «texto»: subtítulo a todo el ancho; «>texto»: párrafo; lista: una celda por columna


def _cuadro(L: Lienzo, y: float, anchos: Sequence[float], encabezado: Optional[Sequence[str]], filas: Sequence[Fila],
            centrados: Sequence[str] = (), sin_sangria: bool = False) -> float:
    """Cuadro de datos: encabezado, subtítulos a la izquierda (o centrados) y datos con sangría bajo su subtítulo. Los
    anchos de columna se reparten en el ancho común."""
    anchos = [a * W / sum(anchos) for a in anchos]
    celdas: List[Celda] = []
    altos: List[float] = []

    def alto(ts: Sequence[str]) -> float:
        n = max(t.count("\n") + 1 for t in ts)
        return ALTO_FILA + (n - 1) * 1.65 * HT
    if encabezado:
        celdas += [Celda(0, c, t, titulo=True) for c, t in enumerate(encabezado)]
        altos.append(alto(encabezado) + 0.02)
    hay_subtitulo = False
    grupo = bloque = ""                                            # subtítulos bajo los que está la fila: distinguen sus campos

    def celda(i: int, c: int, t: str, nombre: str, **k: Any) -> Celda:
        """Celda de dato; «?CAMPO|texto»: un campo que se llena en AutoCAD."""
        if not t.startswith("?"):
            return Celda(i, c, t, **k)
        campo, _, texto = t[1:].partition("|")
        pregunta = " - ".join(q for q in (grupo, nombre) if q)
        repetidas = sum(q.pregunta.split(" · ")[0] == pregunta for q in celdas)
        return Celda(i, c, texto, campo=campo, pregunta=pregunta + (f" · {repetidas + 1}" if repetidas else ""), **k)
    for f in filas:
        i = len(altos)
        if isinstance(f, str) and f.startswith(">"):              # párrafo a todo el ancho
            t = "\n".join(partir(f[1:], W - 0.25))
            celdas.append(Celda(i, 0, t, cols=len(anchos), alinear="izq", sangria=1))
            altos.append(alto([t]) + 0.02)
            continue
        if isinstance(f, str):
            hay_subtitulo = True
            grupo = f
            bloque = f if f in centrados else bloque
            celdas.append(Celda(i, 0, f, cols=len(anchos), alinear="centro" if f in centrados else "izq", titulo=True))
            altos.append(ALTO_FILA)
            continue
        # Un dato que es su propio subtítulo («#…») va sin sangría y en amarillo
        cab = f[0].startswith("#")
        hay_subtitulo = hay_subtitulo or cab
        nombre = f[0].lstrip("#").split("|")[-1].split("  ")[0].rsplit(" (", 1)[0] if "  " in f[0] else f[0].lstrip("#").split("|")[-1]
        if cab:
            grupo = bloque
        celdas.append(celda(i, 0, f[0].lstrip("#"), f"{nombre} (texto)", alinear="izq", titulo=cab, sangria=0 if cab or sin_sangria or not hay_subtitulo else 1))
        celdas += [celda(i, c, t, nombre) for c, t in enumerate(f) if c > 0]
        altos.append(alto([t for t in f]))
    return L.tabla(0.0, y, anchos, altos, celdas)[1] - 0.03


def _seccion(L: Lienzo, y: float, t: str) -> float:
    """Título numerado («5. CONCRETO»); devuelve la y de lo que sigue."""
    L.texto(t, 0.0, y - ALTURAS["titulo"], capa="titulos", altura="titulo", subrayado=True)
    return y - 0.095 - 0.15


def _sub(L: Lienzo, y: float, t: str) -> float:
    L.texto(t, 0.0, y - ALTURAS["subtitulo"], capa="titulos", altura="subtitulo")
    return y - 0.063 - 0.10


def normativas_y_cargas() -> Lienzo:
    L = Lienzo("Normativas y cargas")
    y = _seccion(L, 0.0, "1. NORMATIVAS UTILIZADAS")
    y = L.parrafo("Se utiliza el Reglamento Nacional de Edificaciones (VIGENTE):", 0.0, y, W)
    for t in ("E.020 - Cargas", "E.030 - Diseño Sismorresistente", "E.050 - Suelos y Cimentaciones", "E.060 - Concreto Armado", "E.070 - Albañilería"):
        L.texto("-", 0.06, y)
        L.texto(t, 0.14, y)
        y -= INTERLINEA
    y = _seccion(L, y - 0.04, "2. CARGAS EMPLEADAS")
    y = _sub(L, y + 0.05, "2.1 Pesos Específicos")
    a = (2.40, 1.20)
    y = _cuadro(L, y, a, ("MATERIAL", "PESO ESPECÍFICO (kgf/m³)"), [
        ("Unidades de arcilla cocida sólidas", "1800"), ("Unidades de arcilla cocida huecas", "1350"), ("Concreto simple", "2300"),
        ("Concreto armado", "2400"), ("Mortero de cemento", "2000"), ("Acero", "7850"), ("Ladrillo pastelero", "1600"), ("Losetas", "2400")])
    y = _sub(L, y - 0.13, "2.2 Cargas Muertas")
    y = _cuadro(L, y, a, ("ELEMENTO", "CARGA"), [
        "LOSAS INTERMEDIAS",
        ("#CARGAS SUPERFICIALES", "kgf/m²"), ("?LI_LOSA_DESC|Peso propio de la losa aligerada (h =        )", "?LI_LOSA"), ("Ladrillos de Techo de Arcilla", "?LI_LADRILLO"),
        ("?LI_CONTRAPISO_DESC|Contrapiso (e =        )", "?LI_CONTRAPISO"), ("?LI_TARRAJEO_DESC|Tarrajeo de cielorraso (e =        )", "?LI_TARRAJEO"),
        ("Acabado cerámico/porcelanato y pegamento", "?LI_ACABADO"), ("Carga de terreno de jardines y sardineles", "?LI_TERRENO"),
        ("#CARGAS LINEALES", "kgf/m"), ("?LI_TABIQUE1_DESC|Tabique alto con ladr./arcilla/huecos (h =         m)", "?LI_TABIQUE1"),
        ("?LI_TABIQUE2_DESC|Tabique alto con ladr./arcilla/huecos (h =         m)", "?LI_TABIQUE2"),
        "LOSA DE AZOTEA",
        ("#CARGAS SUPERFICIALES", "kgf/m²"), ("?AZ_LOSA_DESC|Peso propio de la losa aligerada (h =        )", "?AZ_LOSA"), ("Ladrillos de Techo de Arcilla", "?AZ_LADRILLO"),
        ("?AZ_CONTRAPISO_DESC|Contrapiso (e =        )", "?AZ_CONTRAPISO"), ("?AZ_TARRAJEO_DESC|Tarrajeo de cielorraso (e =        )", "?AZ_TARRAJEO"),
        ("?AZ_TANQUE1_DESC|Tanque elevado 1 (           L)", "?AZ_TANQUE1"), ("?AZ_TANQUE2_DESC|Tanque elevado 2 (           L)", "?AZ_TANQUE2"),
        ("#CARGAS LINEALES", "kgf/m"), ("?AZ_TABIQUE_DESC|Tabique alto con ladr./arcilla/huecos (h =         m)", "?AZ_TABIQUE"),
        ("?AZ_PARAPETO_DESC|Parapeto (h =        )", "?AZ_PARAPETO"),
    ], centrados=("LOSAS INTERMEDIAS", "LOSA DE AZOTEA"))
    y = _sub(L, y - 0.13, "2.3 Cargas Vivas")
    _cuadro(L, y, a, ("OCUPACIÓN O USO", "CARGA (kgf/m²)"), [
        "LOSAS INTERMEDIAS", ("Sobrecarga para viviendas", "200"), ("Baños, corredores y escaleras", "200"),
        "TECHO DE AZOTEA", ("Techos no accesibles - techo de escalera", "100")],
        centrados=("LOSAS INTERMEDIAS", "TECHO DE AZOTEA"), sin_sangria=True)
    return L


def parametros_sismicos() -> Lienzo:
    L = Lienzo("Parámetros sísmicos")
    y = _seccion(L, 0.0, "3. PARÁMETROS SÍSMICOS Y RESUMEN DE RESULTADOS")
    _cuadro(L, y + 0.03, (2.40, 1.20), None, [
        ("#TIPO DE ANÁLISIS SÍSMICO", "?ANALISIS"),
        "SISTEMA ESTRUCTURAL", ("Dirección x-x", "?SISTEMA_X"), ("Dirección y-y", "?SISTEMA_Y"),
        "PERIODO FUNDAMENTAL DE VIBRACIÓN (T)", ("Dirección x-x [s]", "?T_X"), ("Dirección y-y [s]", "?T_Y"),
        "PERIODOS TP y TL", ("TP [s]", "?TP"), ("TL [s]", "?TL"),
        "FACTOR DE ZONA (Z)", ("?ZONA|Zona", "?Z"),
        "FACTOR DE USO (U)", ("?CATEGORIA|Categoría", "?U"),
        "FACTOR DE AMPLIFICACIÓN SÍSMICA (C)", ("Modo fundamental - Eje X", "?C_X"), ("Modo fundamental - Eje Y", "?C_Y"),
        ("#PERFIL DE SUELO (E.030 - 2026)", "?PERFIL_SUELO"), ("#FACTOR DE SUELO (S)", "?S"),
        "COEF. DE REDUCCIÓN DE FUERZAS SÍSMICAS (R)", ("Dirección x-x (Rx = Ro*Ia*Ip)", "?R_X"), ("Dirección y-y (Ry = Ro*Ia*Ip)", "?R_Y"),
        "PESO SÍSMICO (P)", ("P = CM+%CV+%CVT [tonf]", "?PESO"),
        "FUERZA CORTANTE DE DISEÑO EN LA BASE (V)", ("Dirección x-x (Vx) [tonf]", "?V_X"), ("Dirección y-y (Vy) [tonf]", "?V_Y"),
        "DESPLAZAMIENTO MÁXIMO DEL ÚLTIMO NIVEL", ("Dirección x-x (Δx) [cm]", "?DESP_X"), ("Dirección y-y (Δy) [cm]", "?DESP_Y"),
        "MÁXIMO DESPLAZAMIENTO RELATIVO DE ENTREPISO", ("Dirección x-x (Δx) [cm]", "?RELATIVO_X"), ("Dirección y-y (Δy) [cm]", "?RELATIVO_Y"),
        "MÁXIMA DISTORSIÓN (DERIVA) DE ENTREPISO", ("Dirección x-x (Δx/he)", "?DERIVA_X"), ("Dirección y-y (Δy/he)", "?DERIVA_Y"),
    ])
    return L


def condiciones_cimentacion() -> Lienzo:
    L = Lienzo("Condiciones de cimentación")
    y = _seccion(L, 0.0, "4. RESUMEN DE LAS CONDICIONES DE CIMENTACIÓN")
    y = _cuadro(L, y + 0.03, (2.30, 1.30), None, [
        ("#PROFESIONAL RESPONSABLE", "?PROFESIONAL"), ("#TIPO DE CIMENTACIÓN", "?TIPO_CIMENTACION"),
        ("#ESTRATO DE APOYO DE LA CIMENTACIÓN", "?ESTRATO"), ("#PROFUNDIDAD DE NAPA FREÁTICA", "?NAPA_FREATICA"),
        "PARÁMETROS DE LA CIMENTACIÓN",
        ("Profundidad de la cimentación - (Df) [m]", "?DF"), ("Presión Admisible (qadm) [kgf/cm²]", "?QADM"),
        ("Factor de seguridad (F.S.)", "?FS"), ("Asentamiento Diferencial Máx. Aceptable (cm)", "?ASENTAMIENTO"),
        ("Módulo de Reacción del suelo (ks) (kgf/cm³)", "?KS"),
        ("#AGRESIVIDAD DEL SUELO", "?AGRESIVIDAD"),
        "PROBLEMAS ESPECIALES DE CIMENTACIÓN", ("Licuación", "?LICUACION"), ("Colapso", "?COLAPSO"), ("Expansión", "?EXPANSION"),
        "INDICACIONES ADICIONALES",
        ">No deberá cimentarse sobre suelo orgánico, relleno No tratado. Estos materiales deben ser removidos en su totalidad y reemplazados "
        "por relleno controlado.",
    ]) + 0.03
    L.notas("NOTAS RESPECTO A LA CIMENTACIÓN", [
        "Las excavaciones deben mantenerse libres de agua antes y durante el vaciado de concreto.",
        "En el caso en el que a nivel de cimentación se encuentre un lente de bolsón de limo, deberá profundizarse la excavación hasta sobrepasarlo, "
        "por lo menos 0.20 m y vaciar en la altura de sobreexcavación efectuada un falso cimiento de concreto ciclópeo f'c = 100 kgf/cm².",
        "Las cisternas deben ser cuidadosamente impermeabilizadas, las instalaciones de agua y desagüe deben ser probadas de tal manera que se asegure "
        "que no habrá pérdidas. La filtración podrá causar asentamientos y daños estructurales.",
        "Antes de vaciar el falso piso, deberá retirarse la capa de material orgánico (pastos y raíces), en un espesor no menor de 0.25 m y reemplazarse "
        "por un material granular seleccionado, colocado en capas de no más de 0.20 m de espesor, compactadas al 95% de la máxima densidad seca del ensayo "
        "proctor modificado. De esta manera se logrará un apoyo adecuado para los pisos y se evitará la formación de rajaduras.",
    ], 0.0, y - 0.24, W)
    return L


def concreto() -> Lienzo:
    L = Lienzo("Concreto")
    y = _seccion(L, 0.0, "5. CONCRETO")
    y = _sub(L, y + 0.05, "5.1 Concretos Simples")
    y = _cuadro(L, y, (1.00, 0.92, 0.60, 0.60, 0.48), ("ELEMENTO", "DOSIFICACIÓN", "TAMAÑO\nMÁXIMO DEL\nAGREGADO", "RESISTENCIA\n(kgf/cm²)", "TIPO DE\nCEMENTO"), [
        ("Solados", "C:H: 1:12", '2"', "80", "TIPO IP"), ("Cimientos Corridos", "C:H: 1:10 + 30% PG", '8"', "120", "TIPO IP"),
        ("Sobrecimientos y\nVeredas", "C:A:P: 1:2.5:2.5", '3/4"', "175", "TIPO IP"), ("Falso Piso", "C:H: 1:10", '3/4"', "100", "TIPO IP")])
    y = _sub(L, y - 0.13, "5.2 Concretos Armados")
    y += 0.02
    L.texto("-", 0.06, y - HT)
    L.texto("Acero corrugado de fy = 4200 kgf/cm² (ASTM A615)", 0.14, y - HT)
    y = _cuadro(L, y - HT - 0.12, (1.74, 0.62, 0.68, 0.56), ("ELEMENTO", "RESISTENCIA\nf'c (kgf/cm²)", "RECUBRIMIENTO\nre (cm)", "TIPO DE\nCEMENTO"), [
        "ELEMENTOS ESTRUCTURALES",
        ("Zapatas", "210", "7", "TIPO IP"), ("Vigas de Cimentación", "210", "5", "TIPO IP"), ("Cisterna", "280", "5", "TIPO IP"),
        ("Columnas de Pórtico del 1° Nivel", "210", "4", "TIPO IP"), ("Columnas de Pórtico Niveles Superiores", "210", "4", "TIPO I (GU)"),
        ("Placas del 1° Nivel", "210", "4", "TIPO IP"), ("Placas Niveles Superiores", "210", "4", "TIPO I (GU)"),
        ("Vigas Peraltadas de Entrepiso", "210", "4", "TIPO I (GU)"), ("Vigas Chatas y de Borde", "210", "2.5", "TIPO I (GU)"),
        ("Losas y Escaleras", "210", "2", "TIPO I (GU)"),
        "ELEMENTOS NO ESTRUCTURALES",
        ("Columnetas de Arriostre del 1° Nivel", "175", "2", "TIPO IP"), ("Columnetas de Arriostre Niveles Superiores", "175", "2", "TIPO I (GU)"),
        ("Vigas de Arriostre y Dinteles", "175", "2", "TIPO I (GU)")])
    L.notas("NOTAS RESPECTO AL CONCRETO", [
        "Todo concreto de los elementos que tienen contacto con el suelo en alguno de sus puntos, en este proyecto, deben ser fabricados con cemento Portland "
        "Tipo IP. Lo demás puede fabricarse con cemento Tipo I (Uso General Tipo GU).",
        "Los recubrimientos y resistencias se indican en las respectivas secciones, regrese a esta tabla en caso no se indique.",
        "Todo concreto que sea colocado contra el suelo, y expuesto permanentemente a él, el recubrimiento de la armadura será de 7 cm.",
        'Todo concreto que sea encofrado con materiales impermeables, podrá tener un recubrimiento de 5 cm si la barra es mayor o igual a 3/4", y 4 cm si la '
        'barra es igual o menor a 5/8".',
        "Toda cara que quede expuesta a la intemperie, deberá tener un recubrimiento mínimo de 4 cm, excepto en elementos de sección reducida como los "
        "elementos de confinamiento.",
    ], 0.0, y - 0.21, W)
    return L


def _ladrillo(L: Lienzo, x: float, y: float, largo: str, ancho_: str, alto: str, huecos: Tuple[int, int], radio: float) -> None:
    """Ladrillo en isometría (30°) con sus huecos y sus tres medidas; (x, y): su arista de abajo, al frente."""
    e = 1.55                                                       # agrandado: es un símbolo
    ux, uy = math.cos(math.radians(30)), math.sin(math.radians(30))
    lo, an, al = 0.24 * e, 0.13 * e, 0.09 * e

    def p(a: float, b: float, c: float) -> Tuple[float, float]:
        """a: a lo largo (derecha arriba); b: a lo ancho (izquierda arriba); c: alto."""
        return x + a * ux - b * ux, y + (a + b) * uy + c
    for c in ([p(0, 0, 0), p(lo, 0, 0), p(lo, 0, al), p(0, 0, al)], [p(0, 0, 0), p(0, 0, al), p(0, an, al), p(0, an, 0)],
              [p(0, 0, al), p(lo, 0, al), p(lo, an, al), p(0, an, al)]):
        L.linea("albanileria", c, cerrado=True)
    nl, na = huecos
    for i in range(nl):
        for j in range(na):
            ca, cb, r = lo * (i + 0.5) / nl, an * (j + 0.5) / na, min(lo / nl, an / na) * radio
            L.linea("albanileria", [p(ca + r * math.cos(t), cb + r * math.sin(t), al) for t in [math.radians(k * 24) for k in range(15)]], cerrado=True)
    # Cotas: el largo al frente derecho, el ancho al frente izquierdo y el alto a la derecha
    L.cota_a(p(0, 0, 0), p(lo, 0, 0), -0.09, largo)
    L.cota_a(p(0, an, 0), p(0, 0, 0), -0.09, ancho_)
    q = p(lo, 0, 0)
    L.cota_v(q[1], q[1] + al, q[0] + 0.12, q[0], alto)


def _simbolo_muro(L: Lienzo, xc: float, yc: float, tipo: str) -> None:
    """Muro en planta con el rayado que lo identifica."""
    a, h = 0.24, 0.065
    L.achurar(tipo, rect(xc - a, yc - h, xc + a, yc + h))
    for s in (-1, 1):
        L.linea("albanileria", [(xc - a, yc + s * h), (xc + a, yc + s * h)])
        L.rotura_v(xc + s * a, yc - h, yc + h, "albanileria", d=0.022)
    L.texto("SÍMBOLO", xc, yc + h + 0.12, "centro")


def albanileria() -> Lienzo:
    L = Lienzo("Albañilería confinada")
    y = _seccion(L, 0.0, "6. ALBAÑILERÍA CONFINADA")
    y = _sub(L, y + 0.05, "6.1 Albañilería Estructural (Muros Portantes)")
    f = 0.30
    dib = 1.02
    anchos = [a * W / 3.60 for a in (0.56, 1.24, 0.62, 0.62, 0.56)]
    c = [Celda(0, i, t, titulo=True) for i, t in enumerate(("NIVEL", "TIPO DE\nLADRILLO", "RESISTENCIA\nf'b (kgf/cm²)", "DOSIFICACIÓN\nMORTERO", "CLASE DE\nUNIDAD"))]
    c += [Celda(1, i, t) for i, t in enumerate(("", "Ladrillo King Kong 18 Huecos", ">= 130", "C:A: 1:4", "LADRILLO IV"))]
    c += [Celda(2, i, t) for i, t in enumerate(("", "Ladrillo King Kong 30% Vacío", ">= 180", "C:A: 1:4", "LADRILLO V"))]
    for q, campo, clase in ((c[5], "NIVEL_IV", "LADRILLO IV"), (c[10], "NIVEL_V", "LADRILLO V")):      # los pisos, de cada proyecto
        q.campo, q.pregunta = campo, f"NIVEL - {clase}"
    _, yb, _, _ = L.tabla(0.0, y, anchos, (0.22, f, f), c, marco=False)
    yb -= 0.03                                                    # los dos tipos de ladrillo, en su propio cuadro
    m = W / 2
    L.tabla(0.0, yb, (m, m), (dib,), [Celda(0, 0), Celda(0, 1)], marco=False)
    L.linea("cuadro", rect(-0.03, yb - dib - 0.03, W + 0.03, y + 0.03), cerrado=True)
    for x0, medidas, nombre, tipo, r in ((0.0, (".24", ".13", ".09"), "LADRILLO V (SÓLIDO INDUSTRIAL)", "ladrilloCortado", 0.34),
                                         (m, (".23", ".125", ".09"), "LADRILLO IV (HUECO INDUSTRIAL)", "ladrilloHueco", 0.44)):
        _ladrillo(L, x0 + 0.55, yb - 0.70, *medidas, (6, 3), r)
        _simbolo_muro(L, x0 + 1.58, yb - 0.52, tipo)
        L.texto(nombre, x0 + m / 2, yb - dib + 0.09, "centro")
    L.llamada(0.86, yb - 0.10, ["Máx. 30% de Vacíos"], [(0.60, yb - 0.70 + 0.14 + 0.19)], "der")
    L.notas("NOTAS RESPECTO A LOS MUROS PORTANTES", [
        "Para evitar el paso de la humedad en los muros del primer nivel, usar IMPERMEABILIZANTE (Sika o Similar) en el mortero para asentado de la primera "
        "hilada de ladrillo. Rayar la superficie con una profundidad de 0.50 cm.",
        "Primero se levantarán los muros, luego se vaciarán las columnas o columnetas que usarán a los muros como encofrado.",
        "Las columnas y columnetas son vaciadas desde la zapata, viga de cimentación o cimiento corrido, nunca desde el sobrecimiento.",
        "Para la conexión con las columnas o columnetas se usará un dentado de máximo 5 cm y mínimo 3 cm. También podría llevar mechas o refuerzo horizontal "
        "continuo, se indicará en los planos.",
        "Las juntas verticales y horizontales entre ladrillos, será de 1 cm mínimo y 1.5 cm máximo. De lo contrario el muro pierde resistencia.",
    ], 0.0, yb - dib - 0.24, W)
    return L


def notas_generales() -> Lienzo:
    L = Lienzo("Notas generales y nomenclaturas")
    largo = 3.62                                                   # el renglón más largo: el bloque queda centrado bajo su título
    L.titulo(largo / 2, 0.0, ["NOTAS GENERALES"])
    y = -0.21
    for i, t in enumerate(("LAS COTAS INDICADAS EN LOS PLANOS MANDAN SOBRE LAS MEDIDAS EN PLANOS.", "EL TRAZO DEBERÁ REALIZARSE TOMANDO LAS MEDIDAS DE ARQUITECTURA.",
                           "ESTOS PLANOS DEBERÁN COMPLEMENTARSE CON LOS PLANOS DE ARQUITECTURA Y ESPECIALIDADES.",
                           "CUALQUIER DISCREPANCIA EN LOS PLANOS DEBERÁ SER INFORMADA AL PROYECTISTA.", "LAS MEDIDAS INDICADAS NO INCLUYEN ACABADOS.")):
        L.texto(f"{i + 1})", 0.095, y, "der")
        y = L.parrafo(t, 0.14, y, largo - 0.14) - 0.025
    L.titulo(largo / 2, y - 0.10, ["NOMENCLATURAS"])
    y -= 0.31
    for k, t in (("NFZ", "NIVEL DE FONDO DE ZAPATA O CIMIENTO"), ("NFFZ", "NIVEL DE FONDO DE FALSA ZAPATA O CIMIENTO"), ("NPT", "NIVEL DE PISO TERMINADO"),
                 ("NFP", "NIVEL DE FALSO PISO"), ("NIV", "NIVEL"), ("S/E", "SIN ESCALA")):
        L.texto(k, 0.0, y)
        L.texto(f"= {t}", 0.24, y)
        y -= INTERLINEA + 0.015
    return L


DIAMETROS = ("6 mm", "8 mm", '3/8"', "12 mm", '1/2"', '5/8"', '3/4"', '1"', '1 3/8"')


def longitudes_traslape() -> Lienzo:
    L = Lienzo("Longitudes de traslape")
    fc = ("175", "210", "245", "280", "350")
    val = {0: (35, 45, 50, 65, 65, 85, 100), 1: (30, 40, 45, 60, 60, 75, 90), 3: (30, 35, 40, 50, 55, 65, 80)}
    f, w0, w = ALTO_FILA, 0.56, 0.46
    c = [Celda(0, 0, "LONGITUDES DE TRASLAPE", cols=6, titulo=True, altura="subtitulo"), Celda(1, 0, "DIÁMETRO\n(Ø)", filas=2, titulo=True),
         Celda(1, 1, "[T] TRASLAPE SEGÚN RESISTENCIA\nDEL CONCRETO (cm)", cols=5, titulo=True)]
    c += [Celda(2, j + 1, t, titulo=True) for j, t in enumerate(fc)]
    c += [Celda(i + 3, 0, d) for i, d in enumerate(DIAMETROS)]
    c += [Celda(i + 3, j + 1, str(v)) for j, vs in val.items() for i, v in enumerate(vs)]
    altos = [0.20, 0.24, f] + [f] * 9 + [0.58]
    dib = Celda(12, 0, cols=6)
    x0, y0, x1, _ = L.tabla(0.0, 0.0, [w0] + [w] * 5, altos, c + [dib])
    # Sin valor: los 245 y 350, y las barras de 1" y 1 3/8" (no se traslapan)
    yt = -0.20 - 0.24 - f
    for a, b, i0, i1 in ((2, 3, 0, 9), (4, 5, 0, 9), (0, 2, 7, 9), (3, 4, 7, 9)):
        xa, xb, ya, yb = w0 + a * w, w0 + b * w, yt - i0 * f, yt - i1 * f
        L.linea("cuadro", [(xa, ya), (xb, yb)])
        L.linea("cuadro", [(xa, yb), (xb, ya)])
    # Las dos barras traslapadas, amarradas con alambre
    t, ym, xa, xb = 0.042, y0 + 0.17, x1 * 0.37, x1 * 0.63
    L.acero_grueso([[(0.25, ym), (xb, ym)]], t)
    L.acero_grueso([[(xa, ym + t + 0.002), (x1 - 0.25, ym + t + 0.002)]], t)
    for x, y in ((0.25, ym), (x1 - 0.25, ym + t)):
        L.rotura_v(x, y - t / 2, y + t / 2, "acero", d=0.012)
    for x in espaciar(xa + 0.09, xb - 0.09, 0.13):
        b, a = ym - t / 2 - 0.008, ym + 1.5 * t + 0.010
        for s in (-1, 1):
            L.linea("acero", [(x, b), (x + s * 0.007, b + 0.006), (x + s * 0.007, a), (x - s * 0.020, a + 0.032)], rol="estribo")
    L.cota_h(xa, xb, ym + 0.20, ym, "T")
    return L


def ganchos() -> Lienzo:
    L = Lienzo("Ganchos estándar y diámetros de doblado")
    f = ALTO_FILA
    datos = (("3.6", "9", "11", "2.4", "7.5", "7.5", "10"), ("4.8", "11", "13", "3.2", "7.5", "7.5", "11"), ("5.7", "13", "14", "3.8", "7.5", "8", "12"),
             ("7.2", "17", "15", "4.8", "7.5", "10", "13"), ("7.7", "18", "16", "5.1", "8", "11", "13"), ("9.6", "22", "18", "6.4", "10", "13", "15"),
             ("11.5", "26", "21", "11.5", "12", "16", "21"), ("15.3", "35", "28", "15.3", "16", "21", "28"), ("28.7", "50", "47", "21.5", "22", "29", "39"))
    a = (0.52, 0.52, 0.44, 0.44, 0.52, 0.42, 0.42, 0.42)
    tit = "D (cm)\nDIÁMETRO\nDE\nDOBLEZ"
    c = [Celda(0, 0, "GANCHOS ESTÁNDAR MÍNIMOS Y DIÁMETROS MÍNIMOS DE DOBLADO", cols=8, titulo=True, altura="subtitulo"),
         Celda(1, 0, "Ø\nDIÁMETRO", filas=4, titulo=True), Celda(1, 1, "REFUERZO LONGITUDINAL", cols=3, titulo=True),
         Celda(1, 4, "ESTRIBOS Y GRAPAS SUPLEMENTARIAS", cols=4, titulo=True),
         Celda(2, 1, tit, filas=3, titulo=True), Celda(2, 2, "G (cm)", cols=2, titulo=True), Celda(3, 2, "GANCHO ESTÁNDAR", cols=2, titulo=True),
         Celda(2, 4, tit, filas=3, titulo=True), Celda(2, 5, "G (cm)", cols=3, titulo=True), Celda(3, 5, "GANCHO ESTÁNDAR", cols=3, titulo=True)]
    c += [Celda(4, j, t, titulo=True) for j, t in ((2, "90°"), (3, "180°"), (5, "90°"), (6, "135°"), (7, "180°"))]
    for i, (d, vs) in enumerate(zip(DIAMETROS, datos)):
        c.append(Celda(5 + i, 0, d))
        c += [Celda(5 + i, j + 1, v) for j, v in enumerate(vs)]
    alto = 1.21
    altos = [0.20, f, f, f, f] + [f] * 9 + [alto]
    _, yb, x1, _ = L.tabla(0.0, 0.0, a, altos, c + [Celda(14, 0, cols=8)])
    t, r = 0.042, 0.18                                             # espesor de la barra y radio interior del doblez
    rc = r + t / 2
    yt = yb + alto - 0.32                                          # cara interior de la barra de arriba
    sin25, cos25 = math.sin(math.radians(25)), math.cos(math.radians(25))

    def guia(cx: float, cy: float, largo: float) -> None:
        """Desde el centro del doblez, por donde empieza a medirse G (25°)."""
        L.linea("cotas", [(cx, cy), (cx - largo * cos25, cy + largo * sin25)], rol="guia")

    # Gancho a 90°
    cx, cy = 0.62, yt - r
    L.acero_grueso([[(cx - rc, cy - 0.40)] + arco(cx, cy, rc, 180, 90) + [(cx + 0.50, cy + rc)]], t)
    L.rotura_v(cx + 0.50, cy + r, cy + r + t, "acero", d=0.014)
    L.linea("acero", arco(cx, cy, r, 90, -180, 8), segmentado=True, rol="guia")
    xg = cx - rc - 0.17
    guia(cx, cy, (cx - xg) / cos25 + 0.02)
    L.cota_v(cy - 0.40, cy + (cx - xg) * sin25 / cos25, xg, cx, "G")
    L.cota_v(cy - r, cy + r, cx + r + 0.16, cx, "D")
    # Gancho a 180°
    cx = 1.80
    L.acero_grueso([[(cx + 0.14, cy - rc)] + arco(cx, cy, rc, 270, 90) + [(cx + 0.55, cy + rc)]], t)
    L.rotura_v(cx + 0.55, cy + r, cy + r + t, "acero", d=0.014)
    L.linea("acero", arco(cx, cy, r, 90, -90, 8), segmentado=True, rol="guia")
    rg = rc + 0.15
    guia(cx, cy, rg + 0.02)
    L.linea("cotas", arco(cx, cy, rg, 155, 270) + [(cx + 0.14, cy - rg)])
    L.linea("cotas", [(cx + 0.14, cy - rc - t), (cx + 0.14, cy - rg - 0.025)], rol="guia")
    for (px, py), ang in (((cx - rg * cos25, cy + rg * sin25), 245.0), ((cx + 0.14, cy - rg), 0.0)):
        L.marca(px, py, ang)
    L.texto("G", cx - (rg + 0.05) * math.cos(math.radians(40)), cy - (rg + 0.05) * math.sin(math.radians(40)), "centro", "texto_cotas")
    L.cota_v(cy - r, cy + r, cx + r + 0.20, cx, "D")
    # Estribo con gancho a 135°
    ri, xe, lado = 0.085, 2.86, 0.62
    rs = ri + t / 2
    cx, cy2 = xe + rs, yt + t / 2 - rs
    x2, y2 = xe + lado - t, yt + t / 2 - (lado - t)
    q, d45 = 0.30, math.sqrt(0.5)
    ini, fin = arco(cx, cy2, rs, 90, 225), arco(cx, cy2, rs, 180, 45)
    eje = ([(fin[-1][0] + q * d45, fin[-1][1] - q * d45)] + fin[::-1] + arco(cx, y2 + rs, rs, 180, 270) + arco(x2 - rs, y2 + rs, rs, 270, 360)
           + arco(x2 - rs, cy2, rs, 0, 90) + ini + [(ini[-1][0] + q * d45, ini[-1][1] - q * d45)])
    corte = len(fin) + 8
    L.acero_grueso([eje[:corte], eje[corte - 3:]], t)
    L.cota_v(cy2 - ri, cy2 + ri, xe - 0.17, xe, "D")
    ps, pe = (cx, cy2), (cx + q * d45, cy2 - q * d45)
    s = 0.42
    for p in (ps, pe):
        L.linea("cotas", [p, (p[0] + (s + 0.03) * d45, p[1] + (s + 0.03) * d45)], rol="guia")
    L.cota_a(ps, pe, s, "G")
    for x, t1 in ((0.72, "GANCHO A 90°"), (1.86, "GANCHO A 180°"), (xe + lado / 2 - t / 2, "GANCHO A 135°")):
        L.texto(t1, x, yb + 0.10, "centro")
    return L
