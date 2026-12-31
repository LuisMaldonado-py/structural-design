# -*- coding: utf-8 -*-
"""Fachada del diseño de albañilería confinada (NTE E.070): arma los muros desde el edificio y devuelve todo como JSON.

Un muro es un pier de material albañilería en un entrepiso («nivel|label»). Sus fuerzas salen de ``PlacaDTO.fuerzas_casos``
(base del entrepiso, por caso): Pm = CM + CV, Pg = CM + 0.25·CV y el sismo moderado como ``factor_moderado`` del caso
sísmico del modelo (el severo, R = 3). Solo se diseñan los muros de las direcciones declaradas de albañilería.

Entrada de ``albanileria_disenar``: {config, direcciones: ["X", "Y"], cimentacion: {qadm, hr}, areas: {nivel: m²},
ajustes: {id: {L, t, h, Nc, Lm, Pm, Pg, Ve, Me}}, clases: {clave: "confinamiento" | "concreto"},
armado_columnas: {id de columna del modelo: {As, texto, estribos}}}.

Columnas del modelo en un muro: de confinamiento (las diseña E.070 y van al cuadro de confinamiento) o de concreto armado
(forman pórtico: las diseña el módulo de columnas a flexocompresión). Regla automática (``clasificar_columnas``): es de
concreto armado si le llega una viga peraltada del modelo (h > 25 cm, más que una chata) en una dirección en la que no
tiene muros de albañilería diseñados; ``clases`` la cambia a mano. Una de concreto armado sigue confinando su muro con su
sección del modelo y el acero de su diseño P-M (``armado_columnas``), que se verifica contra 8.6.3.

Una viga del modelo sobre un muro (más de la mitad de su largo) es su solera: la solera toma su sección.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple, Union

from .albanileria import norma as N
from .albanileria.diseno import (ColumnaConfinamiento, MuroAlbanileria, disenar_muros, elegir_barras,
                                 estribos_columna, barras_maximas)
from .export.json_exporter import limpiar
from .cimentacion.suelo import GAMMA_CONCRETO
from .etabs.schemas import (ColumnaDTO, ConfiguracionAlbanileria, ConfiguracionCimentacion, EdificioDTO, PlacaDTO,
                            VigaEdificioDTO, VigaSecundariaDTO)

TOL_COLUMNA = 0.20           # m, holgura para asociar una columna del modelo al eje de un muro
TOL_ENCUENTRO = 0.30         # m, un muro transversal llega a una columna si su eje pasa a esta distancia
PASO_CLAVE = 0.05            # m, redondeo de la posición que identifica una columna en planta
H_CHATA = 25.0               # cm, peralte máximo de una viga chata: una más alta es peraltada (forma pórtico)
P2 = Tuple[float, float]
Viga = Union[VigaEdificioDTO, VigaSecundariaDTO]


def clave_de(x: float, y: float) -> str:
    return f"{round(x / PASO_CLAVE) * PASO_CLAVE:.2f},{round(y / PASO_CLAVE) * PASO_CLAVE:.2f}"


def area_poligono(pz: Sequence[Sequence[float]]) -> float:
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pz, list(pz[1:]) + [pz[0]]))) / 2.0 if len(pz) >= 3 else 0.0


def _direccion(placas: Sequence[PlacaDTO]) -> Tuple[str, P2, bool]:
    """Dirección («X» | «Y»), vector unitario del paño más largo y si el pier mezcla paños en las dos direcciones."""
    largo = max(placas, key=lambda p: math.hypot(p.x2 - p.x1, p.y2 - p.y1))
    dx, dy = largo.x2 - largo.x1, largo.y2 - largo.y1
    n = math.hypot(dx, dy) or 1.0
    u = (dx / n, dy / n) if (dx if abs(dx) >= abs(dy) else dy) >= 0 else (-dx / n, -dy / n)
    cruzados = any(abs((p.x2 - p.x1) * u[1] - (p.y2 - p.y1) * u[0]) > 0.17 * math.hypot(p.x2 - p.x1, p.y2 - p.y1) for p in placas)
    return ("X" if abs(u[0]) >= abs(u[1]) else "Y"), u, cruzados


def _dimensiones(c: ColumnaDTO, u: P2) -> Tuple[float, float]:
    """(D, b) en m de una columna del modelo: peralte a lo largo del muro y ancho perpendicular."""
    a = math.radians(c.angulo or 0.0)
    ex = (math.cos(a), math.sin(a))                                # eje de ``bx``
    paralelo = abs(ex[0] * u[0] + ex[1] * u[1]) >= 0.707
    return (c.bx, c.by) if paralelo else (c.by, c.bx)


def _fuerzas(placas: Sequence[PlacaDTO], cfg: ConfiguracionAlbanileria) -> Optional[Dict[str, float]]:
    casos = next((p.fuerzas_casos for p in placas if p.fuerzas_casos), None)
    if not casos:
        return None
    P = lambda c: -(casos.get(c) or [0.0] * 6)[0]                  # compresión positiva
    sismo = max((casos[c] for c in ("SX", "SY") if casos.get(c)), key=lambda f: abs(f[1]), default=[0.0] * 6)
    return {"Pm": max(P("CM") + P("CV"), 0.0), "Pg": max(P("CM") + cfg.fraccion_cv * P("CV"), 0.0),
            "Ve": cfg.factor_moderado * abs(sismo[1]), "Me": cfg.factor_moderado * abs(sismo[5])}


def muros_del_edificio(ed: EdificioDTO, cfg: ConfiguracionAlbanileria, direcciones: Sequence[str] = ("X", "Y"),
                       ajustes: Optional[Dict[str, Dict[str, Any]]] = None) -> List[MuroAlbanileria]:
    """Muros de albañilería (y placas de concreto, que aportan a ΣVm) de las direcciones de albañilería, por entrepiso.

    La base del modelo es el piso (NPT), como en cimentación y pórticos; si el modelo baja hasta la cimentación,
    ``profundidad_base`` descuenta ese tramo del primer entrepiso.
    """
    ajustes = ajustes or {}
    niveles = sorted(ed.niveles, key=lambda n: n.z)
    muros: List[MuroAlbanileria] = []
    geometria: Dict[str, Tuple[P2, P2, float]] = {}                # id → (origen, u, largo del eje)
    for piso, nv in enumerate(niveles, start=1):
        grupos: Dict[str, List[PlacaDTO]] = {}
        for p in ed.placas:
            if p.nivel in (None, nv.nombre):
                grupos.setdefault(f"{p.label}|{p.material}", []).append(p)
        columnas = [c for c in ed.columnas if c.nivel in (None, nv.nombre)]
        for placas in grupos.values():
            direccion, u, cruzados = _direccion(placas)
            if direccion not in direcciones:
                continue
            material = placas[0].material if placas[0].material == "albanileria" else "concreto"
            idm = f"{nv.nombre}|{placas[0].label}"
            aj = ajustes.get(idm, {})
            t = float(aj.get("t") or min(p.espesor for p in placas))
            o = (placas[0].x1, placas[0].y1)
            pr = lambda x, y: (x - o[0]) * u[0] + (y - o[1]) * u[1]
            lineales = [p for p in placas if abs((p.x2 - p.x1) * u[1] - (p.y2 - p.y1) * u[0]) <= 0.17 * math.hypot(p.x2 - p.x1, p.y2 - p.y1)]
            ss = [pr(x, y) for p in lineales for x, y in ((p.x1, p.y1), (p.x2, p.y2))]
            s0, s1 = min(ss), max(ss)
            # Columnas del modelo sobre el eje del muro: alargan L hasta sus caras exteriores
            cols: List[ColumnaConfinamiento] = []
            if material == "albanileria":
                for c in columnas:
                    s, d = pr(c.x, c.y), abs(-(c.x - o[0]) * u[1] + (c.y - o[1]) * u[0])
                    D, b = _dimensiones(c, u)
                    forma = 0.0
                    if 0 < c.area < 0.9 * c.bx * c.by:             # L o T: rectángulo equivalente con el espesor del muro
                        b, D, forma = t, min(c.area / t, D), c.area * 1e4
                    if d <= t / 2 + TOL_COLUMNA and s0 - TOL_COLUMNA - D / 2 <= s <= s1 + TOL_COLUMNA + D / 2:
                        cols.append(ColumnaConfinamiento(s, False, clave=clave_de(c.x, c.y), nombre=c.label, b=b * 100, D=D * 100, area=forma,
                                                         id_modelo=c.id))
            medio = 1 / 200 if cfg.largo_con_columnas else 0.0      # media columna (cm → m) a cada extremo
            a0 = min([s0] + [c.s - c.D * medio for c in cols])
            a1 = max([s1] + [c.s + c.D * medio for c in cols])
            L = float(aj.get("L") or a1 - a0)
            origen = (o[0] + u[0] * a0, o[1] + u[1] * a0)
            for c in cols:
                c.s -= a0
            solera = _viga_encima(ed, nv.nombre, origen, u, L, t) if material == "albanileria" else None
            hs = (solera[1] if solera else cfg.h_solera) / 100.0
            altura = max((nv.altura or 2.6) - (cfg.profundidad_base if piso == 1 else 0.0), 1.0)
            if piso == 1 and cfg.h_primer_piso > 0:            # altura típica de los muros del primer piso
                altura = cfg.h_primer_piso + hs
            h = float(aj.get("h") or max(altura - hs, 0.5))
            m = MuroAlbanileria(idm, placas[0].label, nv.nombre, direccion, piso, L, t, h, altura, material=material,
                                eje=(origen[0], origen[1], origen[0] + u[0] * L, origen[1] + u[1] * L), solera=solera or (0.0, 0.0))
            f = _fuerzas(placas, cfg)
            if f is None:
                m.avisos.append("Sin fuerzas de pier: asigne los casos CM, CV y de sismo al importar el modelo.")
            for k in ("Pm", "Pg", "Ve", "Me"):
                setattr(m, k, float(aj[k]) if aj.get(k) is not None else (f or {}).get(k, 0.0))
            if cruzados:
                m.avisos.append("El pier tiene paños en dos direcciones: etiquete un pier por muro.")
            if material == "albanileria":
                m.columnas = _columnas(cols, origen, u, L, altura, int(aj.get("Nc") or 0))
                m.Lm = float(aj.get("Lm") or 0.0)
            geometria[idm] = (origen, u, L)
            muros.append(m)
    _transversales(muros, geometria)
    return muros


def _columnas(modeladas: List[ColumnaConfinamiento], origen: P2, u: P2, L: float, altura: float, Nc: int) -> List[ColumnaConfinamiento]:
    """Columnas del muro: las del modelo, una en cada extremo y las intermedias que pide 7.2.1b (≤ 2·h y ≤ 5 m entre ejes)."""
    def nueva(s: float) -> ColumnaConfinamiento:
        return ColumnaConfinamiento(s, False, clave=clave_de(origen[0] + u[0] * s, origen[1] + u[1] * s))
    cols = sorted(modeladas, key=lambda c: c.s)
    # Una columna larga (> 60 cm) tiene su centro lejos del extremo, pero su cara está en él: no lleva otra delante
    lejos = lambda s, c: s > 0.30 and s - c.D / 200 > 0.05
    if not cols or lejos(cols[0].s, cols[0]):
        cols.insert(0, nueva(0.0))
    if lejos(L - cols[-1].s, cols[-1]):
        cols.append(nueva(L))
    if Nc >= 2 and Nc != len(cols):                                # fijado a mano: columnas equidistantes
        cols = [nueva(L * i / (Nc - 1)) for i in range(Nc)]
    else:
        maximo = min(2.0 * altura, 5.0)
        final: List[ColumnaConfinamiento] = [cols[0]]
        for c in cols[1:]:
            a = final[-1].s
            n = math.ceil((c.s - a) / maximo - 1e-6)
            final += [nueva(a + (c.s - a) * i / n) for i in range(1, n)] + [c]
        cols = final
    for i, c in enumerate(cols):
        c.extrema = i in (0, len(cols) - 1)
    return cols


def _transversales(muros: List[MuroAlbanileria], geometria: Dict[str, Tuple[P2, P2, float]]) -> None:
    """Marca las columnas a las que llega un muro transversal (δ = 1) y su carga tributaria: la del mayor entre el 25 %
    de su longitud y 6 veces su espesor, sin pasar de la mitad (8.3.6)."""
    por_nivel: Dict[str, List[MuroAlbanileria]] = {}
    for m in muros:
        por_nivel.setdefault(m.nivel, []).append(m)
    for m in muros:
        o, u, _L = geometria[m.id]
        for c in m.columnas:
            x, y = o[0] + u[0] * c.s, o[1] + u[1] * c.s
            for q in por_nivel[m.nivel]:
                oq, uq, Lq = geometria[q.id]
                if q.id == m.id or abs(u[0] * uq[0] + u[1] * uq[1]) > 0.5:
                    continue
                s = (x - oq[0]) * uq[0] + (y - oq[1]) * uq[1]
                d = abs(-(x - oq[0]) * uq[1] + (y - oq[1]) * uq[0])
                if d <= TOL_ENCUENTRO and -TOL_ENCUENTRO <= s <= Lq + TOL_ENCUENTRO:
                    c.transversal = True
                    c.Pt += q.Pg * min(max(0.25 * Lq, 6.0 * q.t), 0.5 * Lq) / Lq


def _vigas(ed: EdificioDTO, nivel: str) -> List[Viga]:
    return [v for v in [*ed.vigas, *ed.vigas_secundarias] if v.nivel == nivel]


def _viga_encima(ed: EdificioDTO, nivel: str, o: P2, u: P2, L: float, t: float) -> Optional[Tuple[float, float]]:
    """(b, h) en cm de las vigas del modelo que van sobre el eje del muro en más de la mitad de su largo (como la solera
    modelada del 3D, lib/albanileria3d.ts: soleraModelada, sumando los tramos): la sección de la que más lo cubre. None si
    no hay."""
    tol, total, mejor = t / 2 + 0.05, 0.0, (0.0, (0.0, 0.0))
    for v in _vigas(ed, nivel):
        d = [abs(-(x - o[0]) * u[1] + (y - o[1]) * u[0]) for x, y in ((v.x1, v.y1), (v.x2, v.y2))]
        if max(d) > tol:
            continue
        sa, sb = ((v.x1 - o[0]) * u[0] + (v.y1 - o[1]) * u[1]), ((v.x2 - o[0]) * u[0] + (v.y2 - o[1]) * u[1])
        traslape = min(max(sa, sb), L) - max(min(sa, sb), 0.0)
        if traslape > 0:
            total += traslape
            mejor = max(mejor, (traslape, (float(v.b), float(v.h))))
    return mejor[1] if total > 0.5 * L else None


def _llega(c: ColumnaDTO, v: Viga) -> bool:
    """El eje de la viga pasa por la columna o termina en ella."""
    x1, y1, x2, y2 = (v.nodos if getattr(v, "nodos", None) and len(v.nodos) == 4 else (v.x1, v.y1, v.x2, v.y2))
    L = math.hypot(x2 - x1, y2 - y1) or 1.0
    s = ((c.x - x1) * (x2 - x1) + (c.y - y1) * (y2 - y1)) / L
    d = abs(-(c.x - x1) * (y2 - y1) + (c.y - y1) * (x2 - x1)) / L
    r = max(c.bx, c.by) / 2 + 0.05
    return d <= r and -r <= s <= L + r


def clasificar_columnas(ed: EdificioDTO, muros: Sequence[MuroAlbanileria], clases: Optional[Dict[str, str]] = None,
                        armado: Optional[Dict[str, Dict[str, Any]]] = None) -> None:
    """Marca cada columna del modelo de los muros como de confinamiento o de concreto armado (por columna en planta,
    ``clave``, en toda la altura). Automático: de concreto armado si en algún entrepiso le llega una viga peraltada
    (h > 25 cm) en una dirección (X o Y) en la que no tiene muros de albañilería diseñados: forma pórtico en esa
    dirección (en un sistema mixto, la de concreto). ``clases`` (a mano) manda. ``armado``: diseño P-M por id del modelo."""
    clases, armado = clases or {}, armado or {}
    dirs: Dict[str, Set[str]] = {}
    for m in muros:
        for c in m.columnas:
            if c.id_modelo:
                dirs.setdefault(c.clave, set()).add(m.direccion)
    por_id = {c.id: c for c in ed.columnas}
    auto: Dict[str, bool] = {}
    for m in muros:
        for c in m.columnas:
            col = por_id.get(c.id_modelo)
            if col is None or auto.get(c.clave):
                continue
            auto[c.clave] = any(v.h > H_CHATA + 1e-9 and _direccion_viga(v) not in dirs[c.clave] and _llega(col, v)
                                for v in ed.vigas if v.nivel == (col.nivel or v.nivel))
    for m in muros:
        for c in m.columnas:
            if c.id_modelo:
                c.concreto_auto = auto.get(c.clave, False)
                c.concreto = clases.get(c.clave, "concreto" if c.concreto_auto else "confinamiento") == "concreto"
                c.pm = armado.get(c.id_modelo) if c.concreto else None


def _direccion_viga(v: Viga) -> str:
    return getattr(v, "direccion", "") or ("X" if abs(v.x2 - v.x1) >= abs(v.y2 - v.y1) else "Y")


# ---------------------------------------------------------------- resúmenes del edificio
def densidad(ed: EdificioDTO, res: Sequence[Dict[str, Any]], cfg: ConfiguracionAlbanileria, n_pisos: int,
             areas: Dict[str, float]) -> Dict[str, Any]:
    """Densidad mínima de muros reforzados por entrepiso y dirección (7.1.2b). Una placa de concreto entra con Ec/Em."""
    limite = N.densidad_minima(cfg.Z, cfg.U, cfg.S, n_pisos)
    n = lambda r: 15000.0 * math.sqrt(r.get("fc") or 210.0) / (500.0 * cfg.fm) if r["material"] == "concreto" else 1.0   # Ec/Em
    tablas: List[Dict[str, Any]] = []
    for nivel in dict.fromkeys(r["nivel"] for r in res):
        Ap = float(areas.get(nivel) or sum(area_poligono(lo.poligono) for lo in ed.losas if lo.nivel == nivel and not lo.z))
        for d in ("X", "Y"):
            filas = [{"label": r["label"], "L": r["L"], "t": r["t"], "material": r["material"],
                      "Lt": r["L"] * r["t"] * n(r)}
                     for r in res if r["nivel"] == nivel and r["direccion"] == d and r["L"] >= N.LARGO_MINIMO - 1e-9]
            if filas:
                suma = sum(f["Lt"] for f in filas)
                valor = suma / Ap if Ap > 0 else 0.0
                tablas.append({"nivel": nivel, "direccion": d, "Ap": Ap, "filas": filas, "suma": suma, "densidad": valor,
                               "cumple": valor >= limite - 1e-12})
    return {"Z": cfg.Z, "U": cfg.U, "S": cfg.S, "N": n_pisos, "limite": limite, "tablas": tablas}


def _corte_columnas(ed: EdificioDTO, nivel: str, direccion: str) -> float:
    """Suma del cortante sísmico de las columnas de un entrepiso en una dirección (tonf), de sus fuerzas por caso."""
    total = 0.0
    for c in ed.columnas:
        f = ((c.fuerzas_casos or {}).get("S" + direccion) or {}).get("inf") if c.nivel in (None, nivel) else None
        if f:
            a = math.radians(c.angulo or 0.0)                      # eje local 2 a ``angulo`` de +X
            total += abs(f[1] * math.cos(a) - f[2] * math.sin(a)) if direccion == "X" else abs(f[1] * math.sin(a) + f[2] * math.cos(a))
    return total


def resistencia(ed: EdificioDTO, res: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """ΣVm ≥ VE por entrepiso y dirección (8.5.4). VE: cortante de entrepiso del sismo severo; si el modelo no lo trae,
    la suma de los cortantes de sus muros y columnas (por encima del real: son máximos que no ocurren a la vez)."""
    cortantes = ed.info.get("cortantes_piso") or {}
    filas: List[Dict[str, Any]] = []
    for nivel in dict.fromkeys(r["nivel"] for r in res):
        for d in ("X", "Y"):
            grupo = [r for r in res if r["nivel"] == nivel and r["direccion"] == d and r["L"] >= N.LARGO_MINIMO - 1e-9]
            if not grupo:
                continue
            suma = sum(r["Vm"] for r in grupo)
            VE = (cortantes.get(nivel) or {}).get(d)
            fuente = "analisis" if VE else "muros"
            VE = float(VE) if VE else sum(r["VE"] for r in grupo) + _corte_columnas(ed, nivel, d)
            filas.append({"nivel": nivel, "direccion": d, "suma_Vm": suma, "VE": VE, "fuente": fuente,
                          "cumple": suma >= VE - 1e-9, "elastico": VE > 0 and suma >= 3.0 * VE})
    return filas


def _tipos(items: List[Dict[str, Any]], seccion: Any, prefijo: str, cfg: ConfiguracionAlbanileria) -> List[Dict[str, Any]]:
    """Agrupa por tipos (C-1, C-2… o VS-1…): en cada sección, un tipo reúne los armados con al menos ``agrupar_armado``
    veces el acero del mayor del grupo, y todos llevan ese armado y los estribos más cerrados. De mayor a menor."""
    tipos: List[Dict[str, Any]] = []
    actual: Optional[Dict[str, Any]] = None
    for q in sorted(items, key=lambda q: (-seccion(q)[0] * seccion(q)[1], seccion(q), -q["armado"]["As"])):
        if actual is None or actual["seccion"] != seccion(q) or q["armado"]["As"] < cfg.agrupar_armado * actual["armado"]["As"]:
            actual = {"tipo": f"{prefijo}-{len(tipos) + 1}", "seccion": seccion(q), "armado": q["armado"], "estribos": q["estribos"]}
            tipos.append(actual)
        if q["estribos"].get("Av", 0) / q["estribos"].get("s", 1) > actual["estribos"].get("Av", 0) / actual["estribos"].get("s", 1):
            actual["estribos"] = q["estribos"]
        q["_tipo"] = actual
    for q in items:
        t = q.pop("_tipo")
        q.update({"tipo": t["tipo"], "armado": t["armado"], "As": t["armado"]["As"], "estribos": t["estribos"]})
    return tipos


def cuadros(res: List[Dict[str, Any]], cfg: ConfiguracionAlbanileria) -> Dict[str, Any]:
    """Columnas de confinamiento en planta (la envolvente de los muros y pisos que comparten cada una, 8.5.1a) y vigas
    soleras, por tipos. Cada muro queda con el armado de su tipo. Una de concreto armado no entra a los tipos: lleva su
    nombre del modelo, su sección y, en cada muro, el acero de su diseño P-M."""
    fisicas: Dict[str, Dict[str, Any]] = {}
    for r in res:
        ex, ey = r["eje"][2] - r["eje"][0], r["eje"][3] - r["eje"][1]
        n = math.hypot(ex, ey) or 1.0
        for c in r.get("columnas") or []:
            f = fisicas.setdefault(c["clave"], {"clave": c["clave"], "nombre": c["nombre"], "modelada": c["modelada"],
                                                "x": r["eje"][0] + ex / n * c["s"], "y": r["eje"][1] + ey / n * c["s"],
                                                "bx": 0.0, "by": 0.0, "As_req": 0.0, "muros": [],
                                                "concreto": bool(c.get("concreto")), "auto": bool(c.get("concreto_auto")), "ids": [],
                                                "_dir": set(), "_min": [0.0, 0.0], "_Ac": 0.0, "_casos": [], "_menor": c})
            en_x = r["direccion"] == "X"
            dx, dy = (c["D"], c["b"]) if en_x else (c["b"], c["D"])
            f["bx"], f["by"], f["As_req"] = max(f["bx"], dx), max(f["by"], dy), max(f["As_req"], c["As_req"])
            # Para una columna de esquina: lado mínimo en cada dirección (su tamaño en el modelo, si es rectangular, o el
            # espesor del muro que llega por el otro lado) y lo que le pide cada muro
            rect = c["modelada"] and not c["area_modelo"]
            propio, otro = (c["D_modelo"] if rect else 0.0), (c["b"] if rect else r["t"] * 100.0)
            lado = (propio, otro) if en_x else (otro, propio)
            f["_min"] = [max(f["_min"][0], lado[0]), max(f["_min"][1], lado[1])]
            f["_Ac"] = max(f["_Ac"], c["Acf"], c["A15"], c["area_modelo"])
            f["_casos"].append((c["C"], c["delta"]))
            f["_dir"].add(r["direccion"])
            if r["id"] not in f["muros"]:
                f["muros"].append(r["id"])
            if c.get("id_modelo") and c["id_modelo"] not in f["ids"]:
                f["ids"].append(c["id_modelo"])
            if c["As"] < f["_menor"]["As"]:
                f["_menor"] = c
    rec = cfg.recubrimiento
    for f in fisicas.values():
        menor = f.pop("_menor")
        if f["concreto"]:                                          # su sección del modelo y el menor acero P-M de sus pisos
            for k in ("_dir", "_min", "_Ac", "_casos"):
                f.pop(k)
            f.update({"tipo": f["nombre"], "armado": menor["armado"], "estribos": menor["estribos"]})
            continue
        if len(f.pop("_dir")) == 2:                                # esquina o cruce: el menor rectángulo que sirve a los dos muros
            bx, by = (max(v, cfg.peralte_minimo) for v in f["_min"])
            while True:
                arm = elegir_barras(max(f["As_req"], 0.1 * cfg.fc * bx * by / cfg.fy), barras_maximas(max(bx, by)), cfg.diametros)
                An = max(N.area_nucleo(C, arm["As"], delta, cfg.fc, cfg.fy) for C, delta in f["_casos"])
                if (bx * by >= f["_Ac"] - 1e-6 and (bx - 2 * rec) * (by - 2 * rec) >= An - 1e-6) or max(bx, by) >= 120:
                    break
                bx, by = (bx + cfg.paso_peralte, by) if bx <= by else (bx, by + cfg.paso_peralte)
            f["bx"], f["by"] = bx, by
        for k in ("_min", "_Ac", "_casos"):
            f.pop(k)
        b, D = min(f["bx"], f["by"]), max(f["bx"], f["by"])
        f["As_req"] = max(f["As_req"], 0.1 * cfg.fc * b * D / cfg.fy)
        f["armado"] = elegir_barras(f["As_req"], barras_maximas(D), cfg.diametros)
        f["estribos"] = estribos_columna(b, D, b * D, (b - 2 * rec) * (D - 2 * rec), cfg)
    tipos = _tipos([f for f in fisicas.values() if not f["concreto"]], lambda f: (min(f["bx"], f["by"]), max(f["bx"], f["by"])), "C", cfg)
    soleras = [r["solera"] for r in res if r.get("solera")]
    tipos_solera = _tipos(soleras, lambda s: (s["b"], s["h"]), "VS", cfg)
    for r in res:                                                  # cada columna del muro, con la sección y el armado finales
        for c in r.get("columnas") or []:
            f = fisicas[c["clave"]]
            if f["concreto"]:
                c["tipo"] = f["tipo"]
                continue
            D, b = (f["bx"], f["by"]) if r["direccion"] == "X" else (f["by"], f["bx"])
            c.update({"tipo": f["tipo"], "armado": f["armado"], "As": f["armado"]["As"], "estribos": f["estribos"], "b": b, "D": D,
                      "Ac": b * D, "nucleo": (b - 2 * cfg.recubrimiento) * (D - 2 * cfg.recubrimiento),
                      "An": N.area_nucleo(c["C"], f["armado"]["As"], c["delta"], cfg.fc, cfg.fy)})
    orden = lambda f: (f["concreto"], 0 if f["concreto"] else int(f["tipo"].split("-")[1]), f["tipo"] if f["concreto"] else "", f["x"], f["y"])
    return {"columnas": sorted(fisicas.values(), key=orden),
            "tipos_columna": [{"tipo": t["tipo"], "b": t["seccion"][0], "D": t["seccion"][1], "armado": t["armado"]["texto"], "estribos": t["estribos"]["texto"]} for t in tipos],
            "tipos_solera": [{"tipo": t["tipo"], "b": t["seccion"][0], "h": t["seccion"][1], "armado": t["armado"]["texto"], "estribos": t["estribos"]["texto"]} for t in tipos_solera]}


def disenar(ed: EdificioDTO, p: Dict[str, Any]) -> Dict[str, Any]:
    cfg = ConfiguracionAlbanileria.from_dict(p.get("config"))
    cim = ConfiguracionCimentacion.from_dict(p.get("cimentacion"))
    direcciones = [d for d in (p.get("direcciones") or ["X", "Y"]) if d in ("X", "Y")]
    muros = muros_del_edificio(ed, cfg, direcciones, p.get("ajustes"))
    clasificar_columnas(ed, muros, p.get("clases"), p.get("armado_columnas"))
    n_pisos = len(ed.niveles)
    # Fondo del cimiento corrido: el propio (NFC) o el de las zapatas (NFZ, que la app manda como hr)
    # Sobre los vuelos del cimiento, el mismo metrado que las zapatas (R2-MAT-56): relleno hasta el piso, piso y s/c
    e_piso = min(cim.h_piso, cfg.bajo_npt)
    q_vuelo = cim.gamma_relleno * (cfg.bajo_npt - e_piso) + GAMMA_CONCRETO * e_piso + cim.sc_piso
    res = disenar_muros(muros, cfg, n_pisos, qadm=cim.qadm, hr=cim.hr if cfg.fondo_con_zapatas else cfg.fondo_cimiento, q_vuelo=q_vuelo)
    avisos = [f"{r['label']} ({r['nivel']}): {a}" for r in res for a in r["avisos"]]
    if not any(r["material"] == "albanileria" for r in res):
        avisos.append("El modelo no tiene muros de material albañilería en las direcciones de albañilería.")
    sin_pm = sorted({c["nombre"] for r in res for c in r.get("columnas") or [] if c.get("concreto") and not c.get("pm")})
    if sin_pm:
        avisos.append(f"{', '.join(sin_pm)}: de concreto armado y sin diseño a flexocompresión (se verifica con el acero de E.070 8.6.3).")
    return {"config": cfg.to_dict(), "direcciones": direcciones, "niveles": [n.nombre for n in sorted(ed.niveles, key=lambda n: n.z)],
            "muros": res, "densidad": densidad(ed, res, cfg, n_pisos, p.get("areas") or {}),
            "resistencia": resistencia(ed, res), **cuadros(res, cfg), "avisos": avisos}


def albanileria_config_default() -> Dict[str, Any]:
    return ConfiguracionAlbanileria().to_dict()


def albanileria_disenar(ed: EdificioDTO, p: Dict[str, Any]) -> Dict[str, Any]:
    return limpiar(disenar(ed, p))
