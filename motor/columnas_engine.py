# -*- coding: utf-8 -*-
"""
Fachada del diseño de columnas (NTE E.060, diagrama de interacción ACI 318) para la app.

Traduce un ``ColumnaDTO`` del edificio (geometría, materiales y fuerzas por caso de ETABS) a una
``columnas.diseno.Columna``, la diseña con el motor de columnas y
devuelve un diccionario serializable a JSON con todo lo que dibuja el frontend: sección armada,
diagramas P-M, contorno Mx-My, superficie, cortante por capacidad, confinamiento, verificaciones,
despiece y la geometría del refuerzo.

Decisiones:
- Sistema estructural por dirección (X-X / Y-Y); en columnas giradas cada eje local toma el sistema de
  la dirección global con la que coincide.
- Se diseña con el peor de los dos extremos del entrepiso (inferior y superior).
- Armado inicial automático: la menor cuantía desde ρ = 1 % (``armado.sugerir_armado``) con D/C de flexocompresión ≤ 1.
- Sin grapas por defecto: el refuerzo transversal adicional lo coloca el usuario; lo que falte se informa aparte
  (``falta_transversal``) y no como una falla de resistencia a flexocompresión.
- Diseño por piso; el armado puede compartirse por etiqueta, por tramos de pisos (``compartir_armado``), por pisos
  típicos o por sección (``secciones_uniformes``): mismo tipo y dimensión, cualquiera sea su orientación.
- Una sección no típica (forma «P»: trapecio, H, polígono) llega armada de la app, como una sección dibujada, y se verifica
  igual que las demás (columnas/columna_libre.py).
- Orientación: sección y fuerzas están en los ejes locales de cada columna (X = local 2, Y = local 3). Mx > 0 comprime +y
  y My > 0 comprime +x, igual que M2 y M3 de ETABS (medido con una columna en voladizo). Por eso cada columna de un
  grupo se verifica con su giro y sus fuerzas, con el mismo armado girado junto con la sección.

Sin dependencias de GUI ni de CAD.
"""

from __future__ import annotations

import dataclasses
import json
import math
import re
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple
from .etabs.oapi.signo_modal import como_espectral, sismos_firmados

import numpy as np

from .columnas.armado import sugerir_armado
from .columnas.cargas import CargasServicio, Fuerzas
from .columnas.config import CriterioDC, Norma, OpcionesDiseno, ParametrosMotor, Sistema
from .columnas.detallado import discretizar
from .columnas.config import S_MINIMO_CONSTRUIBLE
from .columnas.diseno import Columna, ResultadoDiseno, disenar
from .columnas.estribos import ElementoTransversal
from .columnas.geometria import rotar
from .columnas.materiales import Materiales
from .columnas.proyecto import columna_a_dict, columna_de_dict, seccion_a_dict, seccion_de_dict
from .columnas.secciones import Seccion, SeccionCircular, SeccionL, SeccionRectangular, SeccionT
from .etabs.schemas import ColumnaDTO, ConfiguracionColumnas, EdificioDTO

CASOS = ("CM", "CV", "SX", "SY")
CASO_VERTICAL = "SZ"             # sismo vertical: opcional, solo si se asignó al importar
EXTREMOS = ("inf", "sup")
BASE_DIAMETRO = 'Ø5/8"'          # provisional, solo para construir la geometría antes de la propuesta
PASO_RHO = 0.0025                # paso de cuantía al buscar el armado que resiste la demanda
# Verificaciones que dependen del refuerzo transversal: el usuario las resuelve agregando estribos, grapas o rombos
VERIFICACIONES_TRANSVERSAL = ("Ash", "Soporte lateral", "hx", "Cortante", "Nudo", "Zuncho", "Estribo circular", "Estribo mínimo",
                              "So colocado", "S colocado", "Longitud confinada", "Sin estribos")


# ---------------------------------------------------------------------------
# Utilidades de serialización
# ---------------------------------------------------------------------------
def _r(v: float, n: int = 4) -> float:
    f = float(v)
    return round(f, n) if math.isfinite(f) else (1e9 if f > 0 else -1e9)


def _combo(t: str, direccion: Optional[str] = None) -> str:
    """Nombre de combinación como en toda la app: «1.25(CM + CV) + CS (X-X)» → «1.25(CM+CV)+SX» («CSV» → «SZ»).
    Solo para la salida: el motor sigue usando su etiqueta con la dirección como clave."""
    m = re.search(r"\s*\(([XY])-\1\)", t)
    if m:
        direccion, t = m.group(1), t[:m.start()] + t[m.end():]
    if direccion:
        t = t.replace("CSV", "SZ").replace("CS", f"S{direccion}")
    return re.sub(r"\s*([+\-])\s*", r"\1", t)


def _lista(a: Any, n: int = 4) -> List[float]:
    # Igual que _r por valor (mismo round de Python), sin una llamada por cada número de la malla
    return [round(x, n) if math.isfinite(x) else (1e9 if x > 0 else -1e9) for x in np.asarray(a, dtype=float).ravel().tolist()]


def _poligono(pol: Tuple[np.ndarray, np.ndarray]) -> Dict[str, List[float]]:
    M, P = pol
    return {"M": _lista(M, 3), "P": _lista(P, 3)}


# ---------------------------------------------------------------------------
# DTO → Columna
# ---------------------------------------------------------------------------
def _ejes_alineados(angulo: float) -> bool:
    """True si el eje local 2 de la columna coincide con X global (|cos| ≥ |sin|)."""
    a = math.radians(angulo or 0.0)
    return abs(math.cos(a)) >= abs(math.sin(a)) - 1e-9        # a 45° y 315° (−45°), la misma columna, lo mismo


def opciones_de(config: ConfiguracionColumnas, angulo: float = 0.0, empalme: Optional[bool] = None) -> OpcionesDiseno:
    """Opciones del motor; los sistemas se asignan a los ejes locales según el giro de la columna.
    El Ø del diagrama es siempre el de la E.060 (9.3.2.2, por carga axial), aunque la configuración traiga otra norma."""
    sx, sy = Sistema(config.sistema_x), Sistema(config.sistema_y)
    if not _ejes_alineados(angulo):
        sx, sy = sy, sx
    return OpcionesDiseno(sistema=sx, sistema_y=sy, criterio_dc=CriterioDC[config.criterio_dc],
                          norma_diagrama=Norma.E060, empalme=config.empalme if empalme is None else empalme,
                          confinar_toda=config.confinar_toda, paso_espaciamiento=config.paso_estribos,
                          magnificar_momentos=config.magnificar_momentos)


def lleva_empalme(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas) -> bool:
    """Hay traslape si está activo y la columna continúa arriba: las barras que terminan en este nivel no se empalman."""
    if not config.empalme or edificio is None or not col.nivel:
        return config.empalme
    niveles = sorted(edificio.niveles, key=lambda n: n.z)
    i = next((k for k, n in enumerate(niveles) if n.nombre == col.nivel), None)
    if i is None:
        return True
    if i + 1 >= len(niveles):
        return False
    tol = max(col.bx, col.by) / 2
    return any(c.nivel == niveles[i + 1].nombre and math.hypot(c.x - col.x, c.y - col.y) <= tol for c in edificio.columnas)


def geometria_base(col: ColumnaDTO, config: ConfiguracionColumnas) -> Seccion:
    """Sección sin armar (barras provisionales) con la forma y dimensiones de ETABS."""
    d, rc, est = col.dims or {}, config.recubrimiento, config.estribo
    forma = (col.forma or "R").upper()
    if forma == "P":
        raise ValueError(f"Sección «{col.seccion}»: no es rectangular, circular, T ni L; su acero se define en el editor de la sección.")
    if forma == "C" and d.get("D"):
        return SeccionCircular(float(d["D"]), rc, (6, BASE_DIAMETRO), estribo=est)
    if forma == "T" and d.get("bf"):
        return SeccionT(d["bf"], d["h"], d["tf"], d["bw"], rc, BASE_DIAMETRO, BASE_DIAMETRO, estribo=est,
                        giro=int(d.get("giro", 0)))
    if forma == "L" and d.get("bx"):
        return SeccionL(d["bx"], d["by"], d["tx"], d["ty"], rc, BASE_DIAMETRO, BASE_DIAMETRO, estribo=est,
                        giro=int(d.get("giro", 0)))
    return SeccionRectangular(round(col.bx * 100, 2), round(col.by * 100, 2), rc, BASE_DIAMETRO, estribo=est)


def armado_automatico(col: ColumnaDTO, config: ConfiguracionColumnas,
                      edificio: Optional[EdificioDTO] = None) -> Dict[str, Any]:
    """Armado inicial: cuantía mínima, uniforme y simétrico (dict de ``seccion_a_dict``).

    Con empalme activo, si el traslape (Ls = T de la tabla; Ø1" y mayores, empalme mecánico) de la barra mayor no cabe en la
    mitad central de la altura libre se descarta ese diámetro y se vuelve a proponer con los menores (E.060 21.6.3.2).
    """
    from .columnas.armado import DIAMETROS
    from .columnas.empalmes import empalme
    base = geometria_base(col, config)
    diametros = list(DIAMETROS)
    prop = sugerir_armado(base, config.rho_inicial, diametros=tuple(diametros))
    if lleva_empalme(col, edificio, config):
        hn, _ = altura_libre(col, edificio, config)
        mat = Materiales(fc=col.fc or config.fc, fy=col.fy or config.fy, Ec=col.Ec or None)
        while len(diametros) > 1 and not empalme(prop.seccion, mat, hn).cabe:
            diametros.pop()
            prop = sugerir_armado(base, config.rho_inicial, diametros=tuple(diametros))
    return seccion_a_dict(prop.seccion)


def cargas_extremo(col: ColumnaDTO, extremo: str, firmados: Sequence[str] = ()) -> CargasServicio:
    """Cargas de servicio de un extremo (convención de ETABS → P > 0 compresión del motor). El sismo espectral que la
    importación firmó con el modo dominante (``firmados``, para la cimentación) vuelve a como lo da ETABS, todo positivo,
    y se combina con +S y −S: el flujo de diseño de Luis para columnas. Con la columna girada 90°, SX actúa según su eje 3."""
    filas: Dict[str, Tuple[float, ...]] = {}
    for caso in CASOS + ((CASO_VERTICAL,) if col.fuerzas_casos.get(CASO_VERTICAL) else ()):
        v = (col.fuerzas_casos.get(caso) or {}).get(extremo) or [0.0] * 6
        if caso in firmados:
            v = como_espectral(v)
        filas[caso] = tuple(float(x) for x in v[:6])
    cargas = CargasServicio.desde_etabs(filas)
    cargas.cruzados = not _ejes_alineados(col.angulo)
    return cargas


def altura_libre(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas) -> Tuple[float, float]:
    """(hn, h_viga) en m: altura del entrepiso menos el peralte de la viga que llega arriba."""
    h_viga = col.h_viga or config.h_viga_defecto
    altura = 3.0
    if edificio is not None:
        n = next((n for n in edificio.niveles if n.nombre == col.nivel), None)
        if n is not None:
            altura = col.altura_en(n)
    return round(max(0.5, altura - h_viga), 3), h_viga


def nudo_confinado(col: ColumnaDTO, edificio: Optional[EdificioDTO]) -> bool:
    """E.060 21.7.3.2: al nudo superior llegan vigas por las cuatro caras, cada una de ancho ≥ ¾ del de la cara que cubre.

    Solo columnas rectangulares. Las vigas del nivel de la columna son las del nudo superior; el ancho es el del tramo
    que llega por cada lado (los centros de apoyo se ubican sumando apoyos y luces libres desde el primer nudo).
    """
    if edificio is None or (col.forma or "R").upper() != "R":
        return False
    ax, ay = (col.bx, col.by) if _ejes_alineados(col.angulo) else (col.by, col.bx)    # m, en X e Y globales
    tol = max(ax, ay) / 2
    caras: set = set()
    for v in edificio.vigas:
        if v.nivel != col.nivel:
            continue
        ap, tr = v.viga.apoyos, v.viga.tramos
        x1, y1, x2, y2 = v.nodos or (v.x1, v.y1, v.x2, v.y2)
        L = math.hypot(x2 - x1, y2 - y1)
        if L < 1e-6:
            continue
        ux, uy = (x2 - x1) / L, (y2 - y1) / L
        t = (col.x - x1) * ux + (col.y - y1) * uy
        if abs((col.y - y1) * ux - (col.x - x1) * uy) > tol:
            continue
        c = 0.0 if v.nodos else ap[0].dimension_paralela / 2        # centro del primer apoyo (x1: su cara exterior)
        centros = [c]
        for k, q in enumerate(tr):
            c += ap[k].dimension_paralela / 2 + q.L_n + ap[k + 1].dimension_paralela / 2
            centros.append(c)
        k = min(range(len(centros)), key=lambda i: abs(centros[i] - t))
        if abs(centros[k] - t) > tol:
            continue
        en_x = abs(ux) >= abs(uy)
        cara = (ay if en_x else ax) * 100                             # cm, ancho de la cara que cubre la viga
        sig = 1 if (ux if en_x else uy) > 0 else -1
        for lado, q in ((-sig, tr[k - 1] if k >= 1 else None), (sig, tr[k] if k < len(tr) else None)):
            if q is not None and q.b >= 0.75 * cara - 1e-6:
                caras.add(("X" if en_x else "Y", lado))
    return len(caras) == 4


def columna_motor(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas,
                  armado: Optional[Dict[str, Any]], extremo: str,
                  adicionales: Optional[List[Dict[str, Any]]] = None, estribos: Optional[Dict[str, Any]] = None) -> Columna:
    hn, h_viga = altura_libre(col, edificio, config)
    sec = seccion_de_dict(armado) if armado else seccion_de_dict(armado_automatico(col, config, edificio))
    mat = Materiales(fc=col.fc or config.fc, fy=col.fy or config.fy, Ec=col.Ec or None)
    elem = [ElementoTransversal(**{k: v for k, v in e.items() if k not in ("ai", "aj")}) for e in (adicionales or [])]
    firmados = sismos_firmados(edificio.info) if edificio is not None else []
    return Columna(sec, mat, hn=hn, cargas=cargas_extremo(col, extremo, firmados),
                   opciones=opciones_de(config, col.angulo, lleva_empalme(col, edificio, config)),
                   params=ParametrosMotor(mpr_por_fy=config.mpr_por_fy), adicionales=elem, nombre=col.label, descripcion=col.id, nivel=col.nivel or "", h_viga=h_viga, estribos=estribos,
                   nudo_confinado=nudo_confinado(col, edificio))


def clave_seccion(col: ColumnaDTO) -> str:
    """Tipo y dimensión de la sección, sin importar su orientación ni su nombre en ETABS (cm).

    Debe coincidir con ``claveSeccion`` de ModalesColumnas.tsx.
    """
    d, forma = col.dims or {}, (col.forma or "R").upper()
    n = lambda v: f"{round(float(v), 1):g}"   # noqa: E731
    if forma == "P":        # vértices en décimas de mm enteras (cm × 100, el medio hacia arriba como Math.round) desde la esquina de la caja
        x0, y0 = min((p[0] for p in col.contorno), default=0.0), min((p[1] for p in col.contorno), default=0.0)
        return "P:" + ";".join(f"{math.floor((x - x0) * 100 + 0.5)},{math.floor((y - y0) * 100 + 0.5)}" for x, y in col.contorno)
    if forma == "C" and d.get("D"):
        return f"C:{n(d['D'])}"
    if forma == "T" and d.get("bf"):
        return f"T:{n(d['bf'])}:{n(d['h'])}:{n(d['tf'])}:{n(d['bw'])}"
    if forma == "L" and d.get("bx"):
        alas = sorted([(float(d["bx"]), float(d["tx"])), (float(d["by"]), float(d["ty"]))], reverse=True)
        return f"L:{n(alas[0][0])}:{n(alas[0][1])}:{n(alas[1][0])}:{n(alas[1][1])}"
    a, b = sorted([col.bx * 100, col.by * 100], reverse=True)
    return f"R:{n(a)}:{n(b)}"


def _miembros_grupo(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas) -> List[ColumnaDTO]:
    """Columnas que comparten el armado de ``col`` (ella sola si no está en un grupo)."""
    if edificio is None:
        return [col]
    g = grupo_armado(col, edificio, config)
    if g == col.id:
        return [col]
    return [c for c in edificio.columnas if grupo_armado(c, edificio, config) == g and c.fuerzas_casos] or [col]


def _apoyos_cara(pos: List[float], db: List[float], fijos: set, hx_max: float = 35.0, libre_max: float = 15.0) -> set:
    """Columnas de una cara (posiciones ordenadas; las de los extremos y las fijas ya están en esquinas de estribos
    principales) que deben quedar apoyadas por una esquina de estribo o una grapa (E.060 7.10.5.3 y 21.6.4.2): al menos
    una de cada dos barras, ninguna barra a más de 15 cm libres de una apoyada y apoyadas a ≤ hx máx entre ejes. Si la
    cara es simétrica, lo que se apoya a un lado también al otro."""
    n = len(pos)
    libre = lambda a, b: abs(pos[a] - pos[b]) - (db[a] + db[b]) / 2   # noqa: E731
    base = sorted({0, n - 1} | fijos)
    sup = set(base)
    for a, b in zip(base, base[1:]):
        i = a
        while i < b:
            j = min(i + 2, b)
            while j > i + 1 and not (pos[j] - pos[i] <= hx_max + 1e-6
                                     and all(min(libre(k, i), libre(k, j)) <= libre_max + 1e-6 for k in range(i + 1, j))):
                j -= 1
            sup.add(j)
            i = j
    if _simetrica(pos):
        sup |= {n - 1 - k for k in sup}
    return sup


def _simetrica(pos: List[float]) -> bool:
    return all(abs(pos[k] + pos[len(pos) - 1 - k] - pos[0] - pos[-1]) < 1.0 for k in range(len(pos)))


def proponer_transversal(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas,
                         armado: Dict[str, Any], estribos: Optional[Dict[str, Any]] = None, subir_estribo: bool = True,
                         memo: Optional[Dict[str, Dict[str, ResultadoDiseno]]] = None) -> Dict[str, Any]:
    """Propuesta de refuerzo transversal del grupo de armado de ``col`` (ver _transversal_propuesto), verificada con las
    fuerzas de todas sus columnas: con el estribo del armado y, si así aún falta Ash o cortante (y ``subir_estribo``),
    con Ø1/2" (estribo principal y piezas). Devuelve {"adicionales", "armado" (con el estribo cambiado, o None),
    "faltan": direcciones que aún no alcanzan}."""
    adic, faltan = _transversal_propuesto(col, edificio, config, armado, estribos, memo)
    if faltan and subir_estribo and armado.get("estribo") in ('Ø8mm', 'Ø3/8"'):
        otro = {**armado, "estribo": 'Ø1/2"'}
        adic2, faltan2 = _transversal_propuesto(col, edificio, config, otro, estribos, memo)
        if len(faltan2) < len(faltan):
            return {"adicionales": adic2, "armado": otro, "faltan": faltan2}
    return {"adicionales": adic, "armado": None, "faltan": faltan}


def transversal_automatico(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas,
                           armado: Dict[str, Any], estribos: Optional[Dict[str, Any]], armado_auto: bool,
                           memo: Optional[Dict[str, Dict[str, ResultadoDiseno]]] = None) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    """Diseño inicial del refuerzo transversal de un grupo sin piezas editadas: (armado, adicionales). El estribo
    principal solo sube a Ø1/2" si el armado también es automático (no se cambia el que eligió el usuario)."""
    try:
        p = proponer_transversal(col, edificio, config, armado, estribos, subir_estribo=armado_auto, memo=memo)
    except Exception:   # noqa: BLE001 — sin propuesta, la columna se diseña sin piezas adicionales (y lo informa)
        return armado, []
    return p["armado"] or armado, p["adicionales"]


def _transversal_propuesto(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas,
                           armado: Dict[str, Any], estribos: Optional[Dict[str, Any]] = None,
                           memo: Optional[Dict[str, Dict[str, ResultadoDiseno]]] = None) -> Tuple[List[Dict[str, Any]], List[str]]:
    """Estribos complementarios y grapas de una columna (rectangular, T o L), con criterio de detallado:

    1. Cada brazo de la sección se trata como un rectángulo: sus barras enfrentadas en dos caras opuestas son las
       posiciones donde cabe una rama (a través del espesor del brazo, o a lo largo si mide ≤ 60 cm: no una grapa de
       toda un ala larga). Las esquinas de los estribos principales ya están apoyadas.
    2. Soporte lateral: al menos una de cada dos barras, ninguna a más de 15 cm libres de una apoyada y apoyadas a
       ≤ 35 cm (E.060 7.10.5.3, 21.6.4.2), simétrico si la cara lo es.
    3. Si en algún extremo no alcanza Ash mín (21.6.4.1, también en el nudo) o el cortante (ØVn ≥ Vud) en una dirección, se apoya otra
       posición con ramas en esa dirección (y su simétrica): la que parte el mayor vano entre apoyadas.
    4. Piezas: si en una cara quedan dos posiciones interiores nuevas, un estribo complementario que las une (dos ramas
       que cruzan la sección; sus lados cortos no suman ni al Ash ni al cortante); si no, una grapa por posición. Mismo diámetro que el estribo principal.
    Devuelve las piezas con su ancla (grupo y posición de sus barras), como las que dibuja el usuario.
    """
    from .columnas import confinamiento as conf
    from .columnas.config import TipoElemento
    from .columnas.cortante import gobernante
    from .columnas.diseno import dc_nucleo
    from .columnas.estribos import ash_total, elementos_principales
    from .columnas.verificaciones import barras_apoyadas
    # El grupo de armado: la propuesta se hace en su primera columna y se verifica con las fuerzas de todas las que tienen
    # la sección en la misma orientación (las de ejes cruzados llevan las mismas piezas, giradas con su armado)
    miembros = sorted(_miembros_grupo(col, edificio, config), key=lambda c: c.id)
    destino = seccion_a_dict(geometria_base(miembros[0], config))
    col = miembros[0]
    misma = [c for c in miembros if not _ejes_intercambiados(destino, seccion_a_dict(geometria_base(c, config)))]
    arm = armado_para(armado, col, config)
    res_todos = [r for c in misma for r in _extremos(c, edificio, config, armado_para(armado, c, config), [], memo, estribos, rapido=True).values()]
    res = {"inf": res_todos[0]}
    c0 = res["inf"].columna
    sec, mat, op = c0.seccion, c0.materiales, c0.opciones
    if sec.es_circular:
        return [], []
    d_est = sec.estribo
    principales = elementos_principales(sec)
    fijas = barras_apoyadas(sec, principales)
    # Caras con ramas posibles: dirección de las ramas, posiciones, pares de barras enfrentadas y columnas ya apoyadas
    caras: List[Dict[str, Any]] = []
    for r in sec.brazos():
        dentro = [b for b in sec.barras if r.x0 - 1 <= b.x <= r.x1 + 1 and r.y0 - 1 <= b.y <= r.y1 + 1]
        if not dentro:
            continue
        corto = min(r.ancho, r.alto)
        for d, eje, otro, largo_rama in (("Y", "x", "y", r.alto), ("X", "y", "x", r.ancho)):
            if largo_rama > max(1.5 * corto, 60.0):     # rama a lo largo de un brazo largo: no
                continue
            v = [getattr(b, otro) for b in dentro]
            lo = [b for b in dentro if abs(getattr(b, otro) - min(v)) < 1.0]
            hi = [b for b in dentro if abs(getattr(b, otro) - max(v)) < 1.0]
            pares = sorted(((a, b) for a in lo for b in hi if abs(getattr(a, eje) - getattr(b, eje)) < 0.8),
                           key=lambda q: getattr(q[0], eje))
            if len(pares) < 3:
                continue
            fijos = {k for k, (a, b) in enumerate(pares) if a.numero in fijas and b.numero in fijas}
            pos = [getattr(a, eje) for a, _ in pares]
            db = [max(a.db, b.db) for a, b in pares]
            caras.append({"d": d, "pos": pos, "pares": pares, "fijos": fijos, "sup": _apoyos_cara(pos, db, fijos)})

    def piezas() -> List[ElementoTransversal]:
        out: List[ElementoTransversal] = []
        vistos: set = set()
        for c in caras:
            par = lambda k: (c["pares"][k][0].numero, c["pares"][k][1].numero)   # noqa: E731
            nuevas = [k for k in sorted(c["sup"]) if k not in c["fijos"] and 0 < k < len(c["pos"]) - 1 and par(k) not in vistos]
            vistos |= {par(k) for k in nuevas}
            if len(nuevas) == 2:
                out.append(ElementoTransversal(TipoElemento.ESTRIBO, par(nuevas[0])[0], par(nuevas[1])[1], d_est))
            else:
                out += [ElementoTransversal(TipoElemento.GRAPA, *par(k), d_est) for k in nuevas]
        return out

    exentos: Dict[int, bool] = {}

    def exento(r: ResultadoDiseno) -> bool:
        """21.6.4.1(d) en cada extremo: el núcleo no depende de estribos ni grapas, se calcula una vez."""
        if id(r) not in exentos:
            exentos[id(r)] = (op.exencion_nucleo and any(op.sistema_en(d).es_porticos for d in "XY")
                              and dc_nucleo(r.columna) <= 1.0 + 1e-9)
        return exentos[id(r)]

    def fallan(elem: List[ElementoTransversal]) -> List[str]:
        todos = principales + elem
        out = set()
        for r in res_todos:
            # Con la separación del diseño (r.ash_min): la de r.espaciamiento ya viene junta por el cortante sin piezas, y con
            # ellas vuelve a abrirse
            for a in conf.ash_minimo(sec, mat, r.ash_min[0].s, ash_total(sec, todos), op, todos, exento(r)):
                if a.estado == "No cumple":
                    out.add(a.direccion)
            for n in conf.nudo(sec, mat, r.espaciamiento.s_nudo, op, todos, principales, r.columna.nudo_confinado, exento(r)):
                if n.articulo.startswith("21.7") and n.estado == "No cumple":      # 21.7.3: el Ash sigue en el nudo
                    out.add(n.direccion)
            for d in ("X", "Y"):
                f, _ = gobernante(r.corte[d].filas, sec, mat, todos, d, r.corte[d].s, op)
                if f.dc > 1.0 + 1e-6:
                    out.add(d)
        return sorted(out)

    for _ in range(12):
        cambio = False
        for d in fallan(piezas()):
            mejor = None
            for c in caras:
                if c["d"] != d:
                    continue
                pos, ap = c["pos"], sorted(c["sup"])
                for k in range(1, len(pos) - 1):
                    if k in c["sup"]:
                        continue
                    vec = min(pos[k] - pos[max(q for q in ap if q < k)], pos[min(q for q in ap if q > k)] - pos[k])
                    if mejor is None or round(vec, 1) > mejor[0]:
                        mejor = (round(vec, 1), c, k)
            if mejor:
                _, c, k = mejor
                c["sup"] |= {k} | ({len(c["pos"]) - 1 - k} if _simetrica(c["pos"]) else set())
                cambio = True
        if not cambio:
            break
    elegidas = piezas()
    faltan = fallan(elegidas)
    for n, e in enumerate(elegidas, start=1):
        e.nombre = f"{'Estribo' if e.tipo == TipoElemento.ESTRIBO else 'Grapa'} {n}"
    barras = {b.numero: b for b in sec.barras}

    def ancla(k: int) -> Dict[str, Any]:
        b = barras[k]
        x, y = rotar(np.array([[b.x, b.y]]), sec.giro)[0] if sec.giro else (b.x, b.y)   # en la sección sin girar
        return {"grupo": b.grupo, "x": float(x), "y": float(y)}
    salida = [{"tipo": e.tipo.value, "i": e.i, "j": e.j, "diametro": e.diametro, "nombre": e.nombre,
               "ai": ancla(e.i), "aj": ancla(e.j)} for e in elegidas]
    # Anclas en el marco del armado (si la columna tiene sus ejes cruzados respecto de él)
    if salida and _ejes_intercambiados(armado, seccion_a_dict(geometria_base(col, config))):
        salida = _trasponer_adicionales(salida)
    return salida, faltan


def _ejes_intercambiados(armado: Dict[str, Any], destino: Dict[str, Any]) -> bool:
    """True si la sección de destino es la misma con sus dos direcciones cruzadas (30x60 frente a 60x30)."""
    if armado.get("tipo") == "R":
        return not (math.isclose(armado["b"], destino["b"], abs_tol=0.05) and math.isclose(armado["h"], destino["h"], abs_tol=0.05))
    if armado.get("tipo") == "L":
        return not (math.isclose(armado["bx"], destino["bx"], abs_tol=0.05) and math.isclose(armado["tx"], destino["tx"], abs_tol=0.05))
    return False


def armado_para(armado: Dict[str, Any], col: ColumnaDTO, config: ConfiguracionColumnas) -> Dict[str, Any]:
    """La misma distribución de barras sobre la geometría y el giro de ``col``.

    Los grupos de barras se definen en la sección sin girar, así que el armado gira con ella. Si las direcciones están
    cruzadas, las caras cambian de nombre: cada grupo sigue en la misma cara física.
    """
    destino = seccion_a_dict(geometria_base(col, config))
    if armado.get("tipo") != destino["tipo"]:
        return armado
    salida = dict(armado)
    for k in ("b", "h", "bf", "tf", "bw", "bx", "by", "tx", "ty", "D", "giro"):
        if k in destino:
            salida[k] = destino[k]
    if _ejes_intercambiados(armado, destino):
        pares = {"R": (("laterales_x", "laterales_y"),), "L": (("ala_x", "ala_y"), ("ancho_ala_x", "ancho_ala_y"))}[armado["tipo"]]
        for a, b in pares:
            salida[a], salida[b] = armado[b], armado[a]
    return salida


def grupo_armado(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas) -> str:
    """Clave del armado compartido (decisión 7): por sección, por piso típico, por columna, por etiqueta o por tramo.

    Una sección uniforme lleva un armado por grupo de pisos típicos; sin pisos típicos, uno para todo el edificio.
    Los pisos marcados en la elevación de una columna (``pisos_tipicos_columna``) priman sobre los pisos típicos generales.
    """
    clave = clave_seccion(col)
    firma = clave if clave.startswith("P:") else f"{col.forma}:{round(col.bx, 3)}x{round(col.by, 3)}:{sorted((col.dims or {}).items())}"
    tipico = config.pisos_tipicos.get(col.nivel or "")
    marca = _marca_tipica(col, config)
    if clave in config.secciones_uniformes:
        return f"Sección {clave}|Marcado {marca + 1}" if marca is not None else f"Sección {clave}|{tipico or ''}"
    if marca is not None:
        # La sección y el f'c van en la clave: un piso marcado con otra sección o concreto queda aparte
        return f"{col.label}|Marcado {marca + 1}|{clave}|fc{_fc(col, config):g}"
    if tipico:
        return f"{col.label}|{tipico}|{firma}"
    if config.compartir_armado == "etiqueta":
        return f"{col.label}|{firma}"
    if config.compartir_armado == "tramos" and edificio is not None:
        orden = [n.nombre for n in edificio.niveles]
        k = orden.index(col.nivel) if col.nivel in orden else -1
        for i, (a, b) in enumerate(config.tramos_pisos):
            if a in orden and b in orden and orden.index(a) <= k <= orden.index(b):
                return f"{col.label}|T{i}|{firma}"
    return col.id


# ---------------------------------------------------------------------------
# Pisos típicos marcados en la elevación de una columna
# ---------------------------------------------------------------------------
def _fc(col: ColumnaDTO, config: ConfiguracionColumnas) -> float:
    return float(col.fc or config.fc)


def agrupador_pisos(col: ColumnaDTO, config: ConfiguracionColumnas) -> str:
    """Clave de ``pisos_tipicos_columna``: la sección si es uniforme (vale para todas sus columnas); si no, la etiqueta."""
    clave = clave_seccion(col)
    return f"Sección {clave}" if clave in config.secciones_uniformes else col.label


def _marca_tipica(col: ColumnaDTO, config: ConfiguracionColumnas) -> Optional[int]:
    """Índice del grupo de pisos marcados que contiene el nivel de la columna (None si no está marcado)."""
    for i, g in enumerate((config.pisos_tipicos_columna or {}).get(agrupador_pisos(col, config)) or []):
        if col.nivel in g:
            return i
    return None


def _cota(m: float) -> str:
    """Medida en la notación de los planos, como formatoCota de la app: .60, .075, 1.20."""
    v = round(float(m), 3)
    s = f"{v:.3f}" if abs(v * 100.0 - round(v * 100.0)) > 1e-6 else f"{v:.2f}"
    return s[1:] if s.startswith("0.") else s


def texto_seccion(col: ColumnaDTO) -> str:
    """Sección en la notación de los planos, en los ejes locales de la columna: .30x.60, Ø.50; en T, L o una no típica, su nombre en
    el modelo o, sin él, sus medidas: T .60x.50 (alma .25, ala .20), L .50x.50 (alas .25 y .25). La misma regla que
    nombreSeccion de la app (lib/planoColumna.ts): la columna se nombra igual en pisos típicos, el título y el cuadro."""
    d, forma = col.dims or {}, (col.forma or "R").upper()
    n = lambda v: _cota(float(v) / 100)   # noqa: E731  (dims en cm)
    if forma in ("T", "L", "P") and col.seccion:
        return col.seccion
    if forma == "C" and d.get("D"):
        return f"Ø{n(d['D'])}"
    if forma == "T" and d.get("bf"):
        return f"T {n(d['bf'])}x{n(d['h'])} (alma {n(d['bw'])}, ala {n(d['tf'])})"
    if forma == "L" and d.get("bx"):
        return f"L {n(d['bx'])}x{n(d['by'])} (alas {n(d['tx'])} y {n(d['ty'])})"
    return f"{_cota(col.bx)}x{_cota(col.by)}"


def _columna_en(edificio: EdificioDTO, col: ColumnaDTO, nivel: str) -> Optional[ColumnaDTO]:
    """La columna de la misma etiqueta en ``nivel`` (la más cercana en planta si hay varias)."""
    cands = [c for c in edificio.columnas if c.label == col.label and c.nivel == nivel]
    return min(cands, key=lambda c: math.hypot(c.x - col.x, c.y - col.y)) if cands else None


def elegible_para_agrupar(base: ColumnaDTO, otra: Optional[ColumnaDTO], config: ConfiguracionColumnas) -> Tuple[bool, str]:
    """(puede compartir el armado de ``base``, motivo si no): misma sección (tipo y dimensiones, en cualquier
    orientación: el armado gira con ella) y mismo f'c. Sin fuerzas no hay nada que verificar."""
    if otra is None:
        return False, "No hay columna en este piso"
    if not otra.fuerzas_casos:
        return False, "Sin fuerzas de ETABS"
    if clave_seccion(otra) != clave_seccion(base):
        return False, f"Sección {texto_seccion(otra)} distinta de {texto_seccion(base)}"
    if abs(_fc(otra, config) - _fc(base, config)) > 0.5:
        return False, f"f'c = {_fc(otra, config):g} distinto de {_fc(base, config):g} kgf/cm²"
    return True, ""


def pisos_columna(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas) -> List[Dict[str, Any]]:
    """La columna en todos los niveles (de abajo hacia arriba): sección, f'c, si puede agruparse con ``col`` y si ya
    comparte su armado. Es lo que dibuja la elevación de todos los pisos y lo que muestran sus casillas."""
    if edificio is None or not col.nivel:
        return []
    grupo = grupo_armado(col, edificio, config)
    salida = []
    for n in sorted(edificio.niveles, key=lambda q: q.z):
        c = col if n.nombre == col.nivel else _columna_en(edificio, col, n.nombre)
        ok, motivo = (True, "") if c is col else elegible_para_agrupar(col, c, config)
        salida.append({
            "nivel": n.nombre, "z": _r(c.z_sup if c and c.z_sup is not None else n.z, 3),
            "altura": _r(c.altura_en(n) if c else n.altura, 3), "id": c.id if c else None,
            "seccion": texto_seccion(c) if c else "", "forma": (c.forma or "R").upper() if c else "",
            "bx": _r(c.bx * 100, 1) if c else 0.0, "by": _r(c.by * 100, 1) if c else 0.0,
            "fc": _fc(c, config) if c else 0.0, "h_viga": _r((c.h_viga or config.h_viga_defecto) if c else 0.0, 3),
            "elegible": ok, "motivo": motivo, "activo": c is col,
            "mismo_grupo": bool(c is not None and grupo_armado(c, edificio, config) == grupo),
        })
    return salida


# ---------------------------------------------------------------------------
# Resultado → JSON
# ---------------------------------------------------------------------------
def _seccion_json(sec: Seccion, piezas_seccion: Sequence[Any]) -> Dict[str, Any]:
    piezas = []
    for p in piezas_seccion:
        pts = discretizar(p.vertices, p.cerrada, paso=8.0)
        piezas.append({"nombre": p.nombre, "elemento": p.elemento.nombre, "tipo": p.tipo, "db": _r(p.db, 3), "cerrada": p.cerrada,
                       "puntos": [[_r(x, 2), _r(y, 2)] for x, y in pts]})
    contorno = ([] if sec.es_circular else [[_r(x, 2), _r(y, 2)] for x, y in sec.contorno])
    return {
        "tipo": sec.tipo.value, "designacion": sec.designacion, "texto_acero": sec.texto_acero,
        "circular": sec.es_circular, "D": _r(getattr(sec, "D", 0.0), 2), "contorno": contorno,
        "caja": [_r(v, 2) for v in (sec.caja.x0, sec.caja.y0, sec.caja.x1, sec.caja.y1)],
        "rc": sec.rc, "estribo": sec.estribo, "giro": sec.giro,
        "barras": [{"n": b.numero, "x": _r(b.x, 2), "y": _r(b.y, 2), "d": b.diametro, "db": _r(b.db, 3),
                    "grupo": b.grupo} for b in sec.barras],
        "piezas": piezas,
        "Ag": _r(sec.ag, 1), "As": _r(sec.ast, 2), "rho": _r(sec.cuantia, 5),
        "armado": {"tipo": "P"} if sec.tipo.value == "P" else seccion_a_dict(sec),
    }


def _ash_json(lista: Sequence[Any]) -> List[Dict[str, Any]]:
    return [{"direccion": a.direccion, "rol": a.rol, "s": _r(a.s, 2), "bc": _r(a.bc, 2), "Ash1": _r(a.Ash1, 3), "Ash2": _r(a.Ash2, 3),
             "Ash": _r(a.Ash, 3), "exigido": bool(a.exigido), "exento_21_3": bool(a.exento_21_3), "estado": a.estado} for a in lista]


def _demandas(lista: Sequence[Any]) -> List[Dict[str, Any]]:
    return [{"etiqueta": _combo(d.etiqueta), "P": _r(d.P, 3), "Mx": _r(d.Mx, 3), "My": _r(d.My, 3), "dc": _r(d.dc, 4),
             "magnificado": bool(d.magnificado)} for d in lista]


def _detalle_soporte(res: ResultadoDiseno) -> str:
    """Qué barra falla y qué hacer, en palabras: el ratio no lo dice cuando falta apoyo en una esquina."""
    sp, partes = res.soporte, []
    if sp.esquinas_sin_apoyo:
        nombres = {b.numero: b.grupo.lower() for b in res.columna.seccion.barras}
        lista = ", ".join(f"{n} ({nombres[n]})" for n in sp.esquinas_sin_apoyo)
        partes.append(f"Sin esquina de estribo ni grapa: barra {lista}, marcada en rojo en la sección. Agrégale una grapa o un estribo.")
    if sp.lejanas:
        lista = ", ".join(f"{n} ({d:.1f} cm)" for n, d in sp.lejanas)
        partes.append(f"A más de {sp.limite:.0f} cm libres de una barra apoyada: {lista}. Agrega una grapa.")
    if sp.consecutivas:
        partes.append(f"Barras seguidas sin apoyo (se apoya una de cada dos, 7.10.5.3): {', '.join(map(str, sp.consecutivas))}. Agrega una grapa.")
    return " ".join(partes)


def _verificaciones(res: ResultadoDiseno) -> List[Dict[str, Any]]:
    salida = [{"nombre": n, "ratio": None if r is None else _r(r, 4), "cumple": bool(ok)} for n, r, ok in res.verificaciones]
    for v in salida:
        if v["nombre"] == "Soporte lateral barras" and not v["cumple"]:
            v["detalle"] = _detalle_soporte(res)
    e = res.espaciamiento
    s_min = min(e.So, e.resto) if not e.zuncho else e.So
    if not e.zuncho and s_min < S_MINIMO_CONSTRUIBLE - 1e-6:
        # Aviso: no es falla de la norma ni cuenta en `cumple`
        salida.append({"nombre": "Separación de estribos construible", "ratio": _r(S_MINIMO_CONSTRUIBLE / s_min, 4), "cumple": False, "aviso": True,
                       "detalle": f"Estribos cada {s_min:.1f} cm: menos de {S_MINIMO_CONSTRUIBLE:.0f} cm es difícil de armar y vaciar. "
                                  "Usa un estribo de mayor diámetro, agrega grapas o aumenta la sección."})
    salida += _avisos_geometria(res)
    return salida


def _avisos_geometria(res: ResultadoDiseno) -> List[Dict[str, Any]]:
    """Requisitos de geometría de la E.060 que no cambian el diseño; en ámbar, sin contar en `cumple`."""
    c = res.columna
    sec, op, fc = c.seccion, c.opciones, c.materiales.fc
    out: List[Dict[str, Any]] = []
    espiral = op.transversal.name == "ESPIRAL"
    n_min = 6 if espiral else 4                                          # 10.9.2
    if len(sec.barras) < n_min:
        out.append({"nombre": "Número mínimo de barras", "ratio": _r(n_min / max(len(sec.barras), 1), 4), "cumple": False, "aviso": True,
                    "detalle": f"{len(sec.barras)} barras: la E.060 10.9.2 pide al menos {n_min} {'con espiral' if espiral else 'dentro de estribos'}."})
    pu = max((cb.Pu for cb in res.combos), default=0.0)
    if op.sistema_rige.es_porticos and pu > 0.1 * fc * sec.ag / 1000.0:   # 21.6.1.1: columnas de pórticos con Pu > 0.1·f'c·Ag
        if sec.dim_min < 25.0 - 1e-6:
            out.append({"nombre": "Dimensión menor ≥ 25 cm", "ratio": _r(25.0 / sec.dim_min, 4), "cumple": False, "aviso": True,
                        "detalle": f"Dimensión menor {sec.dim_min:.0f} cm < 25 cm (E.060 21.6.1.2)."})
        if sec.tipo.name == "RECTANGULAR" and sec.dim_min / sec.dim_max < 0.25 - 1e-9:
            out.append({"nombre": "Relación de lados ≥ 0.25", "ratio": _r(0.25 * sec.dim_max / sec.dim_min, 4), "cumple": False, "aviso": True,
                        "detalle": f"{sec.dim_min:.0f}/{sec.dim_max:.0f} = {sec.dim_min / sec.dim_max:.2f} < 0.25 (E.060 21.6.1.3)."})
    return out


def _contornos_por_combinacion(res: ResultadoDiseno, malla: bool) -> List[Dict[str, Any]]:
    """Contorno ϕMnx-ϕMny de cada combinación, cortado a la Pu de esa combinación (las mismas filas que los pares)."""
    if res.rapido or not malla:
        return []
    salida = []
    for d in res.biaxial.filas:
        pts = res.motor.contorno(d.P, "reducido")
        salida.append({"etiqueta": _combo(d.etiqueta), "P": _r(d.P, 3), "Mx": _r(d.Mx, 3), "My": _r(d.My, 3), "dc": _r(d.dc, 4),
                       "puntos": [[_r(p[0], 3), _r(p[1], 3)] for p in pts]})
    return salida


def pares_radiales(res: ResultadoDiseno, extremo: str) -> List[Dict[str, Any]]:
    """Pares demanda-capacidad por combinación (método radial, como ETABS): punto de la superficie ϕPn-ϕMn
    sobre el rayo que pasa por (Pu, Mux, Muy) y su D/C. Sin superficie, el D/C estimado con los diagramas 2D."""
    filas = []
    for d in res.biaxial.filas:
        if res.rapido:
            dc = d.dc
            k = dc if math.isfinite(dc) and dc > 0 else 1.0
            pc, mxc, myc = d.P / k, d.Mx / k, d.My / k
        else:
            pc, mxc, myc = res.motor.punto_capacidad(d.P, d.Mx, d.My, "reducido")
            dc = res.motor.dc_superficie(d.P, d.Mx, d.My, "reducido")
        filas.append({"combinacion": _combo(d.etiqueta), "extremo": extremo, "Pu": _r(d.P, 3), "Mux": _r(d.Mx, 3),
                      "Muy": _r(d.My, 3), "phiPn": _r(pc, 3), "phiMnx": _r(mxc, 3), "phiMny": _r(myc, 3),
                      "dc": _r(dc, 4), "cumple": bool(dc <= 1.0)})
    return filas


def _combinaciones_json(res: ResultadoDiseno) -> List[Dict[str, Any]]:
    """Fuerzas amplificadas de cada combinación, sin magnificar por esbeltez."""
    return [{"nombre": k.nombre, "direccion": k.sismo, "etiqueta": _combo(k.etiqueta), "sismica": k.sismica,
             "P": _r(k.f.P, 3), "Mx": _r(k.f.Mx, 3), "My": _r(k.f.My, 3), "Vx": _r(k.f.Vx, 3),
             "Vy": _r(k.f.Vy, 3)} for k in res.combos]


def _casos_json(res: ResultadoDiseno) -> List[Dict[str, Any]]:
    """Fuerzas de servicio de cada caso (CM, CV, SX, SY y SZ si hay), las que entran a las combinaciones."""
    c = res.columna.cargas
    return [{"caso": n, "P": _r(f.P, 3), "Mx": _r(f.Mx, 3), "My": _r(f.My, 3), "Vx": _r(f.Vx, 3), "Vy": _r(f.Vy, 3)}
            for n, f in (("CM", c.CM), ("CV", c.CV), ("SX", c.SX), ("SY", c.SY), ("SZ", c.SZ)) if f is not None]


def _base_json(res: ResultadoDiseno, col: ColumnaDTO, extremo: str) -> Dict[str, Any]:
    """Lo que llevan todas las columnas, también las de sección no típica: datos, sección armada, estado, verificaciones,
    esbeltez, estribos en la altura, Ash, nudo, empalme y despiece."""
    c, e, emp = res.columna, res.espaciamiento, res.empalme
    return {
        "id": col.id, "label": col.label, "nivel": col.nivel, "angulo": col.angulo, "x": col.x, "y": col.y,
        "ejes_cruzados": not _ejes_alineados(col.angulo),
        "seccion_etabs": col.seccion, "extremo": extremo,
        "hn": c.hn, "h_viga": c.h_viga, "fc": c.materiales.fc, "fy": c.materiales.fy,
        "sistema": {"X": c.opciones.sistema_en("X").value, "Y": c.opciones.sistema_en("Y").value,
                    "texto": c.opciones.texto_sistema},
        "seccion": {**_seccion_json(c.seccion, res.piezas()), "sin_apoyo": res.soporte.sin_apoyo},
        "estado": {"cumple": bool(res.cumple), "dc_flexion": _r(res.dc_flexion, 4), "dc_corte": _r(res.dc_corte, 4),
                   "dc_max": _r(max(res.dc_flexion, res.dc_corte), 4), "estribos": e.texto},
        "verificaciones": _verificaciones(res),
        "combinaciones": _combinaciones_json(res),
        "completo": not res.rapido,
        "magnificado": bool(c.opciones.magnificar_momentos),
        "pandeo": {k: {"combinacion": _combo(p.combinacion), "Pu": _r(p.Pu, 3), "Mu": _r(p.Mu, 3), "phiPcr": _r(p.phiPcr, 2),
                       "delta": _r(p.delta, 4), "Mc": _r(p.Mc, 3), "klu_r": _r(p.klu_r, 2), "limite": _r(p.limite, 2),
                       "despreciable": bool(p.despreciable), "cumple": bool(p.cumple)} for k, p in res.pandeo.items()},
        "confinamiento": {
            "Lo": e.Lo, "So": e.So, "S": e.S, "s_nudo": e.s_nudo, "nudo_completo": e.nudo_completo, "nudo_confinado": c.nudo_confinado, "resto": e.resto, "zuncho": bool(e.zuncho),
            "diametro": e.diametro, "texto": e.texto, "tramos": [list(t) for t in e.tramos],
            "articulo": e.articulo, "articulo_So": e.articulo_So, "articulo_S": e.articulo_S,
            "terminos_Lo": {k: _r(v, 2) for k, v in e.terminos_Lo.items()},
            "terminos_So": {k: _r(v, 2) for k, v in e.terminos_So.items()},
            "terminos_S": {k: _r(v, 2) for k, v in e.terminos_S.items()},
            "posiciones": [_r(z, 1) for z in e.posiciones(c.hn)],
            "posiciones_nudo": [_r(z, 1) for z in e.posiciones_nudo(c.h_viga)],
            "empalme": None if e.empalme is None else [_r(v, 1) for v in e.empalme],
            "editado": e.So_max is not None,
            # Dos sistemas distintos: separaciones de cada dirección y de qué sistema salen el So y el S finales
            "por_direccion": {d: {k: (_r(v, 2) if isinstance(v, float) else v) for k, v in q.items()} for d, q in e.por_direccion.items()},
            "sistema_So": e.sistema_So, "sistema_S": e.sistema_S,
        },
        "ash": _ash_json(res.ash_min or []),
        "nudo": [{"direccion": n.direccion, "s": _r(n.s, 2), "b": _r(n.b, 2), "Av_min": _r(n.Av_min, 3),
                  "Av": _r(n.Av, 3), "articulo": n.articulo, "estado": n.estado} for n in res.nudo],
        "empalme": None if emp is None else {"diametro": emp.diametro, "ld": _r(emp.ld, 1), "Ls": _r(emp.Ls, 1),
                                             "T": None if emp.T is None else _r(emp.T, 1),
                                             "zona": [_r(v, 1) for v in emp.zona], "tramo": [_r(v, 1) for v in emp.tramo],
                                             "confinado": bool(emp.confinado), "cabe": bool(emp.cabe),
                                             "mecanico": bool(emp.mecanico)},
        "separacion": {"s_libre_min": _r(res.separacion.s_libre_min, 2), "requerido": _r(res.separacion.requerido, 2),
                       "cumple": bool(res.separacion.cumple)},
        "despiece": [{"marca": f.marca, "tipo": f.pieza.tipo, "db": _r(f.pieza.db, 3), "diametro": f.pieza.elemento.diametro,
                     "por_seccion": f.por_seccion, "juegos": f.juegos, "largo": _r(f.largo, 1)} for f in res.despiece()],
    }


def resultado_json(res: ResultadoDiseno, col: ColumnaDTO, extremo: str, malla: bool = True) -> Dict[str, Any]:
    c, m = res.columna, res.motor
    gob = res.biaxial.gobernante
    # ``malla=False`` (diseño por lote): el D/C sigue saliendo de la superficie, pero no se arman los puntos para
    # dibujarla, que el lote no envía a la app
    contorno_red = np.empty((0, 4)) if res.rapido or not malla else m.contorno(gob.P, "reducido")
    X, Y, Z = ([], [], []) if res.rapido or not malla else m.malla("reducido", n_puntos=28)
    corte = {}
    for d, rc in res.corte.items():
        corte[d] = {
            "Vud": _r(rc.Vud, 3), "phiVn": _r(rc.phiVn, 3), "dc": _r(rc.dc, 4), "s": _r(rc.s, 2),
            "Pu": _r(rc.Pu_asociado, 3), "sistema": c.opciones.sistema_en(d).value,
            "capacidad": bool(c.opciones.sistema_en(d).es_porticos),
            "filas": [{"combinacion": _combo(f.combinacion, d), "Pu": _r(f.Pu, 3), "Mn": _r(f.Mn, 3), "Vn": _r(f.Vn, 3),
                       "Vu": _r(f.Vu, 3), "V25": _r(f.V25, 3), "Vud": _r(f.Vud, 3),
                       "phiVn": _r(f.phiVn, 3), "dc": _r(f.dc, 4)} for f in rc.filas],
            "aportes": [{"rol": a.rol, "bw": _r(a.bw, 2), "d": _r(a.d, 2), "Vc": _r(a.Vc, 3),   # tonf (motor)
                         "Av": _r(a.Av, 3), "Vs": _r(a.Vs, 3), "Vs_max": _r(a.Vs_max, 3),
                         "phi": a.phi} for a in rc.aportes],
        }
    return {
        **_base_json(res, col, extremo),
        "entrada": columna_a_dict(c),
        "capacidad_axial": {k: _r(v, 3) for k, v in m.capacidad_axial.items()},
        "diagramas": {
            "x": {t: _poligono(res.flexo_x.diagramas[t]) for t in ("nominal", "reducido", "probable")},
            "y": {t: _poligono(res.flexo_y.diagramas[t]) for t in ("nominal", "reducido", "probable")},
        },
        "demandas": {"x": _demandas(res.flexo_x.puntos), "y": _demandas(res.flexo_y.puntos),
                     "biaxial": _demandas(res.biaxial.por_combinacion()),
                     "gobernante": _demandas([gob])[0], "criterio": res.biaxial.criterio.value},
        "contorno": {"P": _r(gob.P, 3), "puntos": [[_r(p[0], 3), _r(p[1], 3)] for p in contorno_red]},
        "contornos": _contornos_por_combinacion(res, malla),
        "superficie": {"Mx": [_lista(f, 3) for f in X], "My": [_lista(f, 3) for f in Y], "P": [_lista(f, 3) for f in Z]},
        "cortante": corte,
    }


# ---------------------------------------------------------------------------
# API pública
# ---------------------------------------------------------------------------
def _validar_columna(col: ColumnaDTO) -> None:
    forma = (col.forma or "R").upper()
    if forma not in ("R", "C", "T", "L", "P") or (forma == "P" and len(col.contorno) < 3):
        raise ValueError(f"Sección '{col.seccion}': forma no soportada (rectangular, circular, T o L).")
    if not col.fuerzas_casos:
        raise ValueError("La columna no tiene fuerzas por caso (CM, CV, SX, SY): vuelva a importar el modelo de "
                         "ETABS eligiendo esos casos.")


def _extremos(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas, armado: Dict[str, Any],
              adicionales: List[Dict[str, Any]], memo: Optional[Dict[str, Dict[str, ResultadoDiseno]]] = None,
              estribos: Optional[Dict[str, Any]] = None, rapido: bool = False) -> Dict[str, ResultadoDiseno]:
    """Diseño de los dos extremos; ``memo`` evita repetirlo cuando la búsqueda del armado ya lo calculó."""
    clave = f"{col.id}|{json.dumps(armado, sort_keys=True)}|{json.dumps(adicionales, sort_keys=True)}|{json.dumps(estribos, sort_keys=True)}|{rapido}"
    if memo is not None and clave in memo:
        return memo[clave]
    out: Dict[str, ResultadoDiseno] = {}
    for ext in EXTREMOS:
        c = columna_motor(col, edificio, config, armado, ext, adicionales, estribos)
        # La superficie solo depende de la sección armada, los materiales y las opciones: se comparte dentro del grupo
        k_motor = f"motor|{json.dumps(armado, sort_keys=True)}|{c.materiales.fc}|{c.materiales.fy}|{c.opciones}"
        previo = memo.get(k_motor) if memo is not None else None
        out[ext] = disenar(c, previo, rapido)
        if memo is not None:
            memo[k_motor] = out[ext].motor
    if memo is not None:
        memo[clave] = out
    return out


def _candidatos_armado(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas) -> List[Dict[str, Any]]:
    """Armados automáticos de menor a mayor cuantía, desde ρ inicial hasta 6 %, sin repetidos."""
    vistos, out, rho = set(), [], config.rho_inicial
    while rho <= 0.06 + 1e-9:
        try:
            a = armado_automatico(col, dataclasses.replace(config, rho_inicial=rho), edificio)
        except ValueError:
            break
        firma = json.dumps(a, sort_keys=True)
        if firma not in vistos:
            vistos.add(firma)
            out.append(a)
        rho += PASO_RHO
    return out


def armado_propuesto(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas,
                     memo: Optional[Dict[str, Dict[str, ResultadoDiseno]]] = None) -> Dict[str, Any]:
    """Armado inicial: el de menor cuantía (desde el mínimo de 1 %) con D/C de flexocompresión ≤ 1 en todo su grupo.

    Si comparte armado (pisos típicos, etiqueta o tramos) se revisan todas las columnas del grupo. Solo la flexocompresión
    gobierna: el cortante y el Ash se resuelven con refuerzo transversal, no con más acero longitudinal. Si ninguna
    cuantía alcanza, queda la mayor y el diseño informa que no cumple. Es una propuesta: se busca con los diagramas P-M
    de cada eje, sin generar la superficie de interacción.
    """
    miembros = [col]
    if edificio is not None:
        g = grupo_armado(col, edificio, config)
        if g != col.id:
            miembros = [c for c in edificio.columnas if grupo_armado(c, edificio, config) == g and c.fuerzas_casos]
    # El empalme debe caber en todos los pisos del grupo: los diámetros se limitan con la menor altura libre
    referencia = min(miembros, key=lambda c: altura_libre(c, edificio, config)[0])
    candidatos = _candidatos_armado(referencia, edificio, config)
    if not candidatos:
        return armado_automatico(referencia, config, edificio)

    def resiste(a: Dict[str, Any]) -> bool:
        return all(r.dc_flexion <= 1.0 for c in miembros
                   for r in _extremos(c, edificio, config, armado_para(a, c, config), [], memo, rapido=True).values())

    if resiste(candidatos[0]):       # el caso habitual: basta la cuantía mínima
        return candidatos[0]
    bajo, alto = 0, len(candidatos) - 1
    if not resiste(candidatos[alto]):
        return candidatos[alto]
    while alto - bajo > 1:           # D/C baja al crecer el acero: búsqueda binaria
        medio = (bajo + alto) // 2
        if resiste(candidatos[medio]):
            alto = medio
        else:
            bajo = medio
    return candidatos[alto]


def seccion_columna(col: ColumnaDTO, edificio: Optional[EdificioDTO] = None, config: Optional[ConfiguracionColumnas] = None,
                    armado: Optional[Dict[str, Any]] = None, adicionales: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """Vista previa del editor: sección armada y Ash, sin diagramas ni verificaciones (eso se calcula al pedirlo)."""
    from .columnas import confinamiento as conf
    from .columnas.config import Transversal
    from .columnas.detallado import piezas
    from .columnas.diseno import nucleo_resiste
    from .columnas.estribos import ash_total
    from .columnas.verificaciones import soporte_lateral
    config = config or ConfiguracionColumnas()
    _validar_columna(col)
    armado = armado or armado_propuesto(col, edificio, config)
    adicionales = _adicionales_para(adicionales, armado, col, config)
    c = columna_motor(col, edificio, config, armado_para(armado, col, config), "inf", adicionales)
    pz = piezas(c.seccion, c.elementos, None, c.opciones.transversal == Transversal.ESPIRAL)
    so = conf.espaciamiento(c.seccion, c.hn, c.opciones).So
    ash = [] if c.seccion.es_circular else conf.ash_minimo(c.seccion, c.materiales, so, ash_total(c.seccion, c.elementos), c.opciones,
                                                           c.elementos, nucleo_resiste(c, ash_total(c.seccion, c.elementos), so))
    return {"seccion": {**_seccion_json(c.seccion, pz), "sin_apoyo": soporte_lateral(c.seccion, c.elementos).sin_apoyo},
            "ash": _ash_json(ash), "adicionales": adicionales}


def _adicionales_para(adicionales: Optional[List[Dict[str, Any]]], armado: Dict[str, Any], col: ColumnaDTO,
                      config: ConfiguracionColumnas) -> List[Dict[str, Any]]:
    """
    Estribos y grapas del grupo, apoyados en las barras de la sección actual. Si las direcciones están cruzadas
    (30x60 frente a 60x30), las anclas se trasponen como las barras (``armado_para``): cada pieza sigue en las mismas
    barras físicas y la columna conserva su confinamiento.
    """
    if not adicionales:
        return []
    if _ejes_intercambiados(armado, seccion_a_dict(geometria_base(col, config))):
        adicionales = _trasponer_adicionales(adicionales)
    return resolver_adicionales(adicionales, seccion_de_dict(armado_para(armado, col, config)))


# Grupos de barras que cambian de nombre al cruzar las direcciones (los demás conservan el suyo)
_GRUPO_TRASPUESTO = {"Laterales X": "Laterales Y", "Laterales Y": "Laterales X", "Ala X": "Ala Y", "Ala Y": "Ala X",
                     "Ancho del ala X": "Ancho del ala Y", "Ancho del ala Y": "Ancho del ala X"}


def _trasponer_adicionales(adicionales: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Anclas (x, y) → (y, x) con el grupo de la otra dirección; las piezas sin anclas se dejan como están."""
    def ancla(a: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        if not a:
            return a
        return {**a, "x": a["y"], "y": a["x"], "grupo": _GRUPO_TRASPUESTO.get(a["grupo"], a["grupo"])}
    return [{**e, "ai": ancla(e.get("ai")), "aj": ancla(e.get("aj"))} if e.get("ai") and e.get("aj") else e for e in adicionales]


def resolver_adicionales(adicionales: List[Dict[str, Any]], sec: Any) -> List[Dict[str, Any]]:
    """
    Cada pieza se ancla a sus barras por grupo y posición en la sección sin girar (``ai``, ``aj``), no por número: la
    numeración cambia al agregar barras. Va a la barra más cercana de ese grupo; se retira si el grupo se queda sin
    barras, si sus dos extremos caen en una misma barra o si repite otra pieza. Sin anclas conserva los números.
    """
    por_grupo: Dict[str, List[Tuple[Any, float, float]]] = {}
    for b in sec.barras:
        x, y = rotar(np.array([[b.x, b.y]]), sec.giro)[0] if sec.giro else (b.x, b.y)
        por_grupo.setdefault(b.grupo, []).append((b, float(x), float(y)))

    def barra_de(ancla: Dict[str, Any]) -> Optional[Any]:
        lista = por_grupo.get(ancla["grupo"], [])
        return min(lista, key=lambda q: math.hypot(q[1] - ancla["x"], q[2] - ancla["y"]))[0] if lista else None

    salida: List[Dict[str, Any]] = []
    vistos: set = set()
    for e in adicionales:
        if not e.get("ai") or not e.get("aj"):
            salida.append(e)
            continue
        a, b = barra_de(e["ai"]), barra_de(e["aj"])
        if a is None or b is None or a is b:
            continue
        clave = (e["tipo"], min(a.numero, b.numero), max(a.numero, b.numero))
        # Un estribo sigue necesitando dos esquinas opuestas tras moverse sus barras
        if clave in vistos or (e["tipo"] == "Estribo" and (abs(a.x - b.x) < 1.0 or abs(a.y - b.y) < 1.0)):
            continue
        vistos.add(clave)
        salida.append({**e, "i": a.numero, "j": b.numero})
    return salida


def _estado_global(resultados: Dict[str, ResultadoDiseno]) -> Tuple[str, List[str]]:
    """("cumple" | "falta_transversal" | "no_cumple", verificaciones de refuerzo transversal que faltan)."""
    fallan = {n for r in resultados.values() for n, _, ok in r.verificaciones if not ok}
    transversal = sorted(n for n in fallan if n.startswith(VERIFICACIONES_TRANSVERSAL))
    if not fallan:
        return "cumple", []
    return ("falta_transversal" if len(transversal) == len(fallan) else "no_cumple"), transversal


# ---------------------------------------------------------------------------
# Columna patrón: fuerzas de todos los pisos típicos y columnas del grupo
# ---------------------------------------------------------------------------
Simetria = Tuple[Tuple[int, int], Tuple[int, int]]
# Giros de 90° y reflexiones de la sección (la identidad primero): el armado compartido gira con cada sección
_SIMETRIAS: Tuple[Simetria, ...] = (((1, 0), (0, 1)), ((0, 1), (1, 0)), ((-1, 0), (0, -1)), ((0, -1), (1, 0)),
                                    ((0, 1), (-1, 0)), ((-1, 0), (0, 1)), ((1, 0), (0, -1)), ((0, -1), (-1, 0)))


def transformacion_seccion(sec: Seccion, patron: Seccion) -> Optional[Simetria]:
    """Simetría T (coordenadas de ``sec`` → de ``patron``, desde el centro de la caja) que lleva cada barra sobre una
    barra igual del patrón. None si no hay ninguna (secciones distintas)."""
    def barras(s: Seccion) -> List[Tuple[float, float, float]]:
        cx, cy = (s.caja.x0 + s.caja.x1) / 2, (s.caja.y0 + s.caja.y1) / 2
        return [(b.x - cx, b.y - cy, b.area) for b in s.barras]
    bm, bp = barras(sec), barras(patron)
    if len(bm) != len(bp):
        return None
    for T in _SIMETRIAS:
        if all(any(abs(T[0][0] * x + T[0][1] * y - u) < 0.6 and abs(T[1][0] * x + T[1][1] * y - v) < 0.6 and abs(a - ap) < 1e-3
                   for u, v, ap in bp) for x, y, a in bm):
            return T
    return None


def momentos_en_patron(T: Simetria, Mx: float, My: float) -> Tuple[float, float]:
    """(Mx, My) en los ejes del patrón. My > 0 comprime +x y Mx > 0 comprime +y: la dirección comprimida (My, Mx)
    gira con la sección; el signo se conserva."""
    return T[1][0] * My + T[1][1] * Mx, T[0][0] * My + T[0][1] * Mx


def _ejes_cruzados(T: Simetria) -> bool:
    return T[0][0] == 0


def _combinacion_corte(rc: Any) -> str:
    """Combinación que da el Vud de diseño (el máximo) de una dirección, con su Pu."""
    f = next((f for f in rc.filas if math.isclose(f.Vud, rc.Vud, abs_tol=1e-9) and math.isclose(f.Pu, rc.Pu_asociado, abs_tol=1e-9)), None)
    return f.combinacion if f else ""


def _orden_niveles(edificio: Optional[EdificioDTO]) -> Dict[str, int]:
    return {n.nombre: i for i, n in enumerate(sorted(edificio.niveles, key=lambda q: q.z))} if edificio else {}


def columna_patron(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas, armado: Dict[str, Any],
                   adicionales: Optional[List[Dict[str, Any]]], propios: Dict[str, ResultadoDiseno],
                   memo: Optional[Dict[str, Dict[str, ResultadoDiseno]]] = None, estribos: Optional[Dict[str, Any]] = None,
                   rapido: bool = False, malla: bool = True) -> Optional[Dict[str, Any]]:
    """La columna activa como patrón de su grupo de armado (pisos típicos marcados y secciones uniformes).

    Flexocompresión: sin envolvente. Cada par (P, Mx) / (P, My) y cada terna (P, Mx, My) de cada combinación, extremo,
    piso y columna del grupo, con su signo, se verifica con el armado de esa columna (su giro y sus fuerzas) y se lleva a
    los ejes del patrón para dibujarlo. Cortante: la envolvente (Vud máximo) por dirección, con su origen.
    ``armado`` y ``adicionales``: los del grupo, antes de llevarlos a cada columna. None si la columna está sola.
    """
    miembros = _miembros_grupo(col, edificio, config)
    if len(miembros) < 2:
        return None
    orden = _orden_niveles(edificio)
    miembros = sorted(miembros, key=lambda c: (orden.get(c.nivel or "", -1), c.label, c.id))
    sec_p = propios["inf"].columna.seccion
    motor_p = max(propios.values(), key=lambda r: r.dc_flexion).motor
    lista_m: List[Dict[str, Any]] = []
    pares: List[Dict[str, Any]] = []
    dem: Dict[str, List[Dict[str, Any]]] = {"x": [], "y": []}
    corte: Dict[str, List[Dict[str, Any]]] = {"X": [], "Y": []}
    corte_dc: Dict[str, List[Dict[str, Any]]] = {"X": [], "Y": []}     # la combinación de mayor D/C de cada extremo
    peores: List[Dict[str, Any]] = []
    errores: Dict[str, str] = {}
    for m in miembros:
        try:
            res = propios if m.id == col.id else _extremos(m, edificio, config, armado_para(armado, m, config),
                                                           _adicionales_para(adicionales, armado, m, config), memo, estribos, rapido)
        except Exception as ex:   # noqa: BLE001 — una columna inválida del grupo se informa y no detiene el patrón
            errores[m.id] = str(ex)
            continue
        T = transformacion_seccion(res["inf"].columna.seccion, sec_p)
        exacto = T is not None
        T = T or _SIMETRIAS[0]
        cruz = _ejes_cruzados(T)
        origen = {"id": m.id, "label": m.label, "nivel": m.nivel or ""}
        peor_m: Optional[Dict[str, Any]] = None
        for ext in EXTREMOS:
            r = res[ext]
            for f in pares_radiales(r, ext):
                mx, my = momentos_en_patron(T, f["Mux"], f["Muy"])
                cx, cy = momentos_en_patron(T, f["phiMnx"], f["phiMny"])
                fila = {**f, **origen, "Mux": _r(mx, 3), "Muy": _r(my, 3), "phiMnx": _r(cx, 3), "phiMny": _r(cy, 3)}
                pares.append(fila)
                if peor_m is None or fila["dc"] > peor_m["dc"]:
                    peor_m = fila
            # Uniaxial: el diagrama P-Mx del patrón es el P-My de una columna con los ejes cruzados
            for eje_p in ("x", "y"):
                eje_m = ("y" if eje_p == "x" else "x") if cruz else eje_p
                flexo = r.flexo_x if eje_m == "x" else r.flexo_y
                for d in flexo.puntos:
                    mx, my = momentos_en_patron(T, d.Mx, d.My)
                    dem[eje_p].append({**origen, "extremo": ext, "etiqueta": _combo(d.etiqueta), "P": _r(d.P, 3),
                                       "M": _r(mx if eje_p == "x" else my, 3), "dc": _r(d.dc, 4), "magnificado": bool(d.magnificado)})
            for d_m, rc in r.corte.items():
                d_p = ({"X": "Y", "Y": "X"}[d_m]) if cruz else d_m
                comun = {**origen, "extremo": ext, "hn": _r(r.columna.hn, 3)}
                corte[d_p].append({**comun, "combinacion": _combo(_combinacion_corte(rc), d_m), "Vud": _r(rc.Vud, 3),
                                   "phiVn": _r(rc.phiVn, 3), "dc": _r(rc.dc_vud, 4), "Pu": _r(rc.Pu_asociado, 3)})
                g = rc.rige
                corte_dc[d_p].append(corte[d_p][-1] if g is None else {
                    **comun, "combinacion": _combo(g.combinacion, d_m), "Vud": _r(g.Vud, 3), "phiVn": _r(g.phiVn, 3),
                    "dc": _r(g.dc, 4), "Pu": _r(g.Pu, 3)})
        dc_f = max(r.dc_flexion for r in res.values())
        dc_v = max(r.dc_corte for r in res.values())
        esp, cm = res["inf"].espaciamiento, res["inf"].columna
        lista_m.append({**origen, "activa": m.id == col.id, "ejes_cruzados": cruz, "exacto": exacto,
                        "hn": _r(cm.hn, 3), "h_viga": _r(cm.h_viga, 3), "Lo": _r(esp.Lo, 1), "So": _r(esp.So, 1),
                        "resto": _r(esp.resto, 1), "zuncho": bool(esp.zuncho), "estribos": esp.texto,
                        "dc_flexion": _r(dc_f, 4), "dc_corte": _r(dc_v, 4), "cumple": bool(all(r.cumple for r in res.values())),
                        "gobernante": None if peor_m is None else {"combinacion": peor_m["combinacion"], "extremo": peor_m["extremo"],
                                                                   "Pu": peor_m["Pu"], "Mux": peor_m["Mux"], "Muy": peor_m["Muy"]}})
        if peor_m is not None:
            peores.append(peor_m)

    # Contorno Mx-My a la Pu del par que gobierna en cada columna del grupo (con la superficie del patrón)
    contornos = []
    if not rapido and malla and not propios["inf"].rapido:
        for q in peores:
            pts = motor_p.contorno(q["Pu"], "reducido")
            contornos.append({"etiqueta": f"{q['nivel']} · {q['label']} · {q['combinacion']} · {'inf' if q['extremo'] == 'inf' else 'sup'}",
                              "P": q["Pu"], "Mx": q["Mux"], "My": q["Muy"], "dc": q["dc"],
                              "id": q["id"], "label": q["label"], "nivel": q["nivel"],
                              "puntos": [[_r(p[0], 3), _r(p[1], 3)] for p in pts]})

    def envolvente(filas: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        return max(filas, key=lambda f: (f["Vud"], f["dc"])) if filas else None
    gob_f = max(pares, key=lambda f: f["dc"]) if pares else None
    dc_flex = max((m["dc_flexion"] for m in lista_m), default=0.0)
    m_flex = max(lista_m, key=lambda m: m["dc_flexion"]) if lista_m else None
    m_corte = max(lista_m, key=lambda m: m["dc_corte"]) if lista_m else None
    return {
        "grupo": grupo_armado(col, edificio, config), "agrupador": agrupador_pisos(col, config),
        "miembros": lista_m, "pares": pares, "demandas": dem, "contornos": contornos,
        "cortante": {d: {"envolvente": envolvente(f), "gobernante": max(corte_dc[d], key=lambda q: q["dc"]) if f else None, "filas": f}
                     for d, f in corte.items()},
        "gobernante": {
            "dc_flexion": _r(dc_flex, 4), "dc_corte": _r(max((m["dc_corte"] for m in lista_m), default=0.0), 4),
            "flexion": None if m_flex is None else {k: m_flex[k] for k in ("id", "label", "nivel")},
            "corte": None if m_corte is None else {k: m_corte[k] for k in ("id", "label", "nivel")},
            "par": gob_f,
        },
        "errores": errores,
    }


def _cerrar_resultado(out: Dict[str, Any], resultados: Dict[str, ResultadoDiseno], col: ColumnaDTO, edificio: Optional[EdificioDTO],
                      config: ConfiguracionColumnas) -> None:
    """Fuerzas y estado con los dos extremos, y los pisos de la columna."""
    out["fuerzas"] = {k: {"casos": _casos_json(r), "combinaciones": _combinaciones_json(r)} for k, r in resultados.items()}
    out["extremos"] = {k: {"dc_flexion": _r(r.dc_flexion, 4), "dc_corte": _r(r.dc_corte, 4), "cumple": bool(r.cumple)}
                       for k, r in resultados.items()}
    out["cumple"] = bool(all(r.cumple for r in resultados.values()))
    out["estado"]["cumple"] = out["cumple"]
    out["estado_global"], out["falta_transversal"] = _estado_global(resultados)
    out["grupo_armado"] = grupo_armado(col, edificio, config)
    out["fallan"] = sorted({n for r in resultados.values() for n, _, ok in r.verificaciones if not ok})
    out["pisos"] = pisos_columna(col, edificio, config)
    out["agrupador_pisos"] = agrupador_pisos(col, config)


def disenar_columna(col: ColumnaDTO, edificio: Optional[EdificioDTO] = None,
                    config: Optional[ConfiguracionColumnas] = None, armado: Optional[Dict[str, Any]] = None,
                    adicionales: Optional[List[Dict[str, Any]]] = None,
                    memo: Optional[Dict[str, Dict[str, ResultadoDiseno]]] = None,
                    estribos: Optional[Dict[str, Any]] = None, completo: bool = True, malla: bool = True,
                    patron: bool = True, libre: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Diseña la columna con el peor de sus dos extremos y devuelve el resultado completo en JSON.

    Sin ``armado``, propone el de menor cuantía que resiste la demanda. Sin ``adicionales`` (None), propone estribos
    complementarios y grapas por soporte lateral, Ash y cortante (proponer_transversal); lo que aun así falte se informa.
    ``completo=False``: sin superficie de interacción; el D/C biaxial queda estimado con los diagramas P-M.
    ``patron``: si comparte armado, agrega las fuerzas de todo su grupo con su origen (``columna_patron``); el diseño
    por lote no lo pide (lo calcula al abrir cada columna).
    ``libre``: solo en la forma «P», su sección armada (columnas.columna_libre.disenar_columna_libre).
    """
    config = config or ConfiguracionColumnas()
    if (col.forma or "R").upper() == "P":
        from .columnas.columna_libre import disenar_columna_libre
        return disenar_columna_libre(col, edificio, config, libre, malla, memo)
    _validar_columna(col)
    memo = {} if memo is None else memo
    armado_auto = armado is None
    armado = armado or armado_propuesto(col, edificio, config, memo)
    # Sin piezas editadas (None; una lista vacía es una decisión del usuario): estribos complementarios y grapas propuestos
    if adicionales is None:
        armado, adicionales = transversal_automatico(col, edificio, config, armado, estribos, armado_auto, memo)
    armado_grupo, adicionales_grupo = armado, adicionales
    adicionales = _adicionales_para(adicionales, armado, col, config)
    armado = armado_para(armado, col, config)
    resultados = _extremos(col, edificio, config, armado, adicionales, memo, estribos, not completo)
    peor = max(EXTREMOS, key=lambda k: max(resultados[k].dc_flexion, resultados[k].dc_corte))
    out = resultado_json(resultados[peor], col, peor, malla)
    out["pares"] = [fila for ext in EXTREMOS for fila in pares_radiales(resultados[ext], ext)]
    _cerrar_resultado(out, resultados, col, edificio, config)
    out["adicionales"] = adicionales or []
    out["estribos"] = estribos
    out["patron"] = (columna_patron(col, edificio, config, armado_grupo, adicionales_grupo, resultados, memo, estribos,
                                    not completo, malla) if patron else None)
    return out


def resumen_columna(r: Dict[str, Any]) -> Dict[str, Any]:
    """Fila liviana para planta, 3D y cuadro de columnas. n_estribos y n_grapas: el juego del rótulo «3□+1◁Ø3/8":…»."""
    s, e = r["seccion"], r["estado"]
    n_grap = sum(1 for p in s["piezas"] if p["tipo"] == "G")
    return {"id": r["id"], "label": r["label"], "nivel": r["nivel"], "cumple": r["cumple"], "dc_max": e["dc_max"],
            "dc_flexion": e["dc_flexion"], "dc_corte": e["dc_corte"], "texto_acero": s["texto_acero"],
            "designacion": s["designacion"], "estribos": e["estribos"], "n_estribos": len(s["piezas"]) - n_grap, "n_grapas": n_grap,
            "rho": s["rho"], "grupo_armado": r["grupo_armado"],
            "extremo": r["extremo"], "estado_global": r["estado_global"], "falta_transversal": r["falta_transversal"], "fallan": r["fallan"],
            "completo": r["completo"]}


def disenar_columnas(edificio: EdificioDTO, config: Optional[ConfiguracionColumnas] = None,
                     nivel: Optional[str] = None, armados: Optional[Dict[str, Dict[str, Any]]] = None,
                     adicionales: Optional[Dict[str, List[Dict[str, Any]]]] = None,
                     grupo: Optional[str] = None, estribos: Optional[Dict[str, Dict[str, Any]]] = None,
                     progreso: Optional[Callable[[int, int, str], None]] = None, malla: bool = True,
                     excluir: Optional[Sequence[str]] = None, libres: Optional[Dict[str, Dict[str, Any]]] = None) -> Dict[str, Any]:
    """Diseña todas las columnas (o las de un nivel o un grupo de armado). ``armados``: armado editado por grupo.
    ``excluir``: ids que no se diseñan aquí (columnas de confinamiento de albañilería: las diseña E.070).
    ``libres``: secciones armadas de las columnas de forma «P», por grupo de armado (lo editado) o por id (la propuesta).

    En un grupo compartido, todas las columnas usan el mismo armado (el editado o la propuesta automática
    de la primera columna del grupo) y cada una se verifica con sus fuerzas.
    """
    config = config or ConfiguracionColumnas()
    fuera = set(excluir or ())
    lista = [c for c in edificio.columnas if c.id not in fuera and (not nivel or c.nivel == nivel) and (not grupo or grupo_armado(c, edificio, config) == grupo)]
    resultados: Dict[str, Dict[str, Any]] = {}
    errores: Dict[str, str] = {}
    # Los grupos de armado son independientes entre sí: con varios, se reparten entre procesos
    por_grupo: Dict[str, List[ColumnaDTO]] = {}
    for col in lista:
        por_grupo.setdefault(grupo_armado(col, edificio, config), []).append(col)
    if not _disenar_en_paralelo(edificio, config, por_grupo, armados, adicionales, estribos, progreso, malla, len(lista),
                                resultados, errores, libres):
        res, err = _disenar_lista(lista, edificio, config, dict(armados or {}), adicionales, estribos, malla, progreso, libres)
        resultados.update(res)
        errores.update(err)
    # Mismo orden que el diseño en serie
    resultados = {c.id: resultados[c.id] for c in lista if c.id in resultados}
    errores = {c.id: errores[c.id] for c in lista if c.id in errores}
    if progreso:
        progreso(len(lista), len(lista), "")
    return {"resultados": resultados, "resumen": [resumen_columna(r) for r in resultados.values()], "errores": errores}


def _disenar_lista(lista: List[ColumnaDTO], edificio: EdificioDTO, config: ConfiguracionColumnas, armados: Dict[str, Dict[str, Any]],
                   adicionales: Optional[Dict[str, List[Dict[str, Any]]]], estribos: Optional[Dict[str, Dict[str, Any]]], malla: bool,
                   progreso: Optional[Callable[[int, int, str], None]] = None,
                   libres: Optional[Dict[str, Dict[str, Any]]] = None) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, str]]:
    """Diseño en serie, en el orden de ``lista``; ``armados`` se completa con la propuesta de cada grupo."""
    resultados: Dict[str, Dict[str, Any]] = {}
    errores: Dict[str, str] = {}
    memo: Dict[str, Dict[str, ResultadoDiseno]] = {}
    propuestas: Dict[str, List[Dict[str, Any]]] = {}      # estribos y grapas propuestos por grupo (sin piezas editadas)
    for k, col in enumerate(lista):
        if progreso:
            progreso(k, len(lista), f"Columna {col.label} ({col.nivel})")
        g = grupo_armado(col, edificio, config)
        try:
            _validar_columna(col)
            if (col.forma or "R").upper() == "P":
                resultados[col.id] = disenar_columna(col, edificio, config, memo=memo, malla=malla, libre=(libres or {}).get(g) or (libres or {}).get(col.id))
                continue
            adic = (adicionales or {}).get(g)
            if g not in armados:
                armados[g] = armado_propuesto(col, edificio, config, memo)
                if adic is None:
                    armados[g], propuestas[g] = transversal_automatico(col, edificio, config, armados[g], (estribos or {}).get(g), True, memo)
            elif adic is None and g not in propuestas:
                armados[g], propuestas[g] = transversal_automatico(col, edificio, config, armados[g], (estribos or {}).get(g), False, memo)
            resultados[col.id] = disenar_columna(col, edificio, config, armados[g], adic if adic is not None else propuestas.get(g, []), memo,
                                                 (estribos or {}).get(g), malla=malla, patron=False)
        except Exception as ex:   # noqa: BLE001 — una columna con datos inválidos no detiene el resto
            errores[col.id] = str(ex)
    return resultados, errores


# Diseño en paralelo: vale la pena desde estos tamaños (arrancar los procesos cuesta ~1 s la primera vez)
_MIN_COLUMNAS_PARALELO = 16
_MIN_GRUPOS_PARALELO = 4
# Caché de cada proceso de trabajo (peor caso ~45 MB por proceso)
_MOTORES_HIJO = 24
_MOTORES_HIJO_CON_TABLAS = 8


def _formas_motor(col: ColumnaDTO, config: ConfiguracionColumnas) -> set:
    """Contornos (sección y núcleo) con que se guardan las superficies de esta columna en la caché: los de ``_clave_motor``.
    Vacío si su sección no se arma con la propuesta automática."""
    try:
        b = geometria_base(col, config)
    except ValueError:
        return set()
    if b.es_circular:
        return {(round(b.D, 4),)}
    return {tuple(np.round(np.asarray(c, float), 4).ravel()) for c in (b.contorno, b.nucleo)}


def _disenar_lote(edificio: EdificioDTO, config: ConfiguracionColumnas, ids: List[str], armados: Dict[str, Dict[str, Any]],
                  adicionales: Optional[Dict[str, List[Dict[str, Any]]]], estribos: Optional[Dict[str, Dict[str, Any]]], malla: bool,
                  claves_conocidas: set, libres: Optional[Dict[str, Dict[str, Any]]] = None,
                  motores: Sequence[Tuple[tuple, Any]] = ()) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, str], List[Tuple[tuple, Any]]]:
    """Trabajo de un proceso hijo: diseña sus grupos en serie y devuelve las superficies nuevas para la caché principal.
    ``motores``: superficies de sus secciones que el proceso principal ya tiene."""
    from .columnas import diseno as dis
    # Caché chica en los procesos de trabajo: sus motores nuevos vuelven al proceso principal
    dis.configurar_cache(_MOTORES_HIJO + len(motores), _MOTORES_HIJO_CON_TABLAS)
    for k, m in motores:
        dis.guardar_motor(k, m)
    por_id = {c.id: c for c in edificio.columnas}
    res, err = _disenar_lista([por_id[i] for i in ids], edificio, config, armados, adicionales, estribos, malla, libres=libres)
    return res, err, [(k, dis.motor_ligero(m)) for k, m in dis._MOTORES.items() if k not in claves_conocidas]


def _disenar_en_paralelo(edificio: EdificioDTO, config: ConfiguracionColumnas, por_grupo: Dict[str, List[ColumnaDTO]],
                         armados: Optional[Dict[str, Dict[str, Any]]], adicionales: Optional[Dict[str, List[Dict[str, Any]]]],
                         estribos: Optional[Dict[str, Dict[str, Any]]], progreso: Optional[Callable[[int, int, str], None]],
                         malla: bool, total: int, resultados: Dict[str, Dict[str, Any]], errores: Dict[str, str],
                         libres: Optional[Dict[str, Dict[str, Any]]] = None) -> bool:
    """Reparte los grupos de armado entre procesos. False si no conviene o si el grupo de procesos falla (se diseña
    en serie: el resultado es el mismo, cada grupo se calcula igual en cualquier proceso).

    Las columnas de la misma sección, giro y materiales (una familia) comparten superficies de interacción, lo más caro del diseño:
    primero se diseña el grupo más exigido de cada familia que aún no las tiene (el que prueba más armados) y los demás las
    reciben ya calculadas."""
    from . import paralelo
    from .columnas import diseno as dis
    n = paralelo.procesos_disponibles()
    if n < 2 or total < _MIN_COLUMNAS_PARALELO or len(por_grupo) < _MIN_GRUPOS_PARALELO:
        return False
    familias: Dict[Tuple[str, int, float, float], List[str]] = {}
    for g, cols in por_grupo.items():
        c0 = cols[0]
        familias.setdefault((clave_seccion(c0), int((c0.dims or {}).get("giro", 0)), float(c0.fc or 0), float(c0.fy or 0)), []).append(g)

    def exigencia(g: str) -> float:      # mayor momento por caso: solo decide el orden
        return max((abs(float(m)) for c in por_grupo[g] for ext in (c.fuerzas_casos or {}).values() for v in ext.values()
                    for m in v[4:6]), default=0.0)

    conocidas = {k[1] for k in dis._MOTORES}
    # Cada familia: sus contornos, el grupo que va primero (si aún no tiene superficies) y el resto en tramos de grupos
    # consecutivos (pisos vecinos), chicos para que los procesos se equilibren
    objetivo = max(1, -(-total // (3 * n)))
    colas: List[Tuple[set, Optional[str], List[List[str]]]] = []
    for gs in familias.values():
        formas = set().union(*(_formas_motor(c, config) for g in gs for c in por_grupo[g]))      # un grupo puede llevar varios giros
        primero = max(gs, key=exigencia) if len(gs) > 1 and formas and not formas <= conocidas else None
        tramos: List[List[str]] = []
        for g in gs:
            if g == primero:
                continue
            if not tramos or sum(len(por_grupo[x]) for x in tramos[-1]) >= objetivo:
                tramos.append([])
            tramos[-1].append(g)
        colas.append((formas, primero, tramos))
    try:
        with paralelo.en_uso(n) as pool:
            if progreso:
                progreso(0, total, f"Diseñando {total} columnas en {n} procesos")
            _repartir(pool, n, colas, por_grupo, edificio, config, armados, adicionales, estribos, malla, progreso, total,
                      resultados, errores, libres)
            return True
    except Exception:   # noqa: BLE001 — sin procesos (entorno restringido, proceso caído): en serie
        paralelo.cerrar()
        resultados.clear()
        errores.clear()
        return False


def _repartir(pool: Any, n: int, colas: List[Tuple[set, Optional[str], List[List[str]]]], por_grupo: Dict[str, List[ColumnaDTO]],
              edificio: EdificioDTO, config: ConfiguracionColumnas, armados: Optional[Dict[str, Dict[str, Any]]],
              adicionales: Optional[Dict[str, List[Dict[str, Any]]]], estribos: Optional[Dict[str, Dict[str, Any]]],
              malla: bool, progreso: Optional[Callable[[int, int, str], None]], total: int,
              resultados: Dict[str, Dict[str, Any]], errores: Dict[str, str], libres: Optional[Dict[str, Dict[str, Any]]] = None) -> None:
    """Un lote por proceso a la vez: cada uno sale con todas las superficies de su sección que ya se tienen. Los tramos de una
    familia esperan a su primer grupo."""
    from concurrent.futures import FIRST_COMPLETED, wait
    from .columnas import diseno as dis
    listos: List[Tuple[List[str], set, List[List[str]]]] = []      # (grupos, contornos, tramos que libera al terminar)
    for formas, primero, tramos in colas:
        listos += [([primero], formas, tramos)] if primero is not None else [(t, formas, []) for t in tramos]
    activos: Dict[Any, Tuple[set, List[List[str]]]] = {}
    while listos or activos:
        while listos and len(activos) < n:
            gs, formas, libera = listos.pop(0)
            ids = [c.id for g in gs for c in por_grupo[g]]
            arm = {g: a for g, a in (armados or {}).items() if g in gs}
            lib = {k: v for k, v in (libres or {}).items() if k in gs or k in ids}
            motores = [(k, dis.motor_ligero(m)) for k, m in dis._MOTORES.items() if k[1] in formas]
            activos[pool.submit(_disenar_lote, edificio, config, ids, arm, adicionales, estribos, malla, set(dis._MOTORES), lib,
                                motores)] = (formas, libera)
        for f in wait(activos, return_when=FIRST_COMPLETED).done:
            formas, libera = activos.pop(f)
            res, err, motores = f.result()
            resultados.update(res)
            errores.update(err)
            for k, m in motores:
                dis.guardar_motor(k, m)
            listos += [(t, formas, []) for t in libera]
            if progreso:
                hecho = len(resultados) + len(errores)
                progreso(hecho, total, f"Columnas diseñadas: {hecho} de {total}")


def armado_3d(r: Dict[str, Any]) -> Dict[str, Any]:
    """Refuerzo de la columna para la vista 3D y el IFC (cm en ejes locales de la sección; cotas en cm).

    Barras longitudinales en toda la altura del entrepiso; estribos y grapas en ``posiciones`` (desde la cara
    superior de la losa inferior) y los del nudo en ``posiciones_nudo`` (desde el fondo de la viga).
    """
    s, c = r["seccion"], r["confinamiento"]
    return {"id": r["id"], "label": r["label"], "nivel": r["nivel"], "x": r["x"], "y": r["y"], "angulo": r["angulo"],
            "hn": r["hn"], "h_viga": r["h_viga"], "cumple": r["cumple"],
            "barras": [[b["x"], b["y"], b["db"]] for b in s["barras"]],
            "piezas": [{"db": p["db"], "cerrada": p["cerrada"], "tipo": p["tipo"], "puntos": p["puntos"]} for p in s["piezas"]],
            "piezas_nudo": [i for i, p in enumerate(s["piezas"]) if c.get("nudo_completo") or p["tipo"] in ("E", "C", "Z")],
            "posiciones": c["posiciones"], "posiciones_nudo": c["posiciones_nudo"], "zuncho": c["zuncho"],
            "So": c["So"]}


def columna_desde_entrada(entrada: Dict[str, Any]) -> Columna:
    """Reconstruye la columna del motor desde ``resultado['entrada']`` (memoria de cálculo, pruebas)."""
    return columna_de_dict(entrada)


__all__ = ["disenar_columna", "disenar_columnas", "columna_patron", "pisos_columna", "elegible_para_agrupar", "agrupador_pisos",
           "transformacion_seccion", "momentos_en_patron", "armado_automatico", "armado_propuesto", "armado_para", "clave_seccion", "seccion_columna", "resumen_columna", "opciones_de", "armado_3d",
           "cargas_extremo", "grupo_armado", "columna_desde_entrada", "CASOS", "Fuerzas"]
