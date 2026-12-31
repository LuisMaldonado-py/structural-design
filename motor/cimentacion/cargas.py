# -*- coding: utf-8 -*-
"""Cargas en la base por caso: la reacción de los nudos de ETABS de cada columna y de cada placa del primer piso.

Fuerzas del elemento sobre la cimentación en globales, z hacia arriba: ``[Fx, Fy, Fz, Mx, My, Mz]``.
- Columna: −R de su nudo, aplicada en ese nudo. La reacción ya trae la excentricidad del punto de inserción (ETABS la
  incluye en la rigidez): no se añade nada más. El sismo espectral va firmado por el modo dominante.
- Placa con las reacciones de los nudos de su base: −R en cada nudo; su resultante, −ΣR y −Σ(Mi + ri × Ri) respecto al
  centroide de su huella. Una placa son todos sus paneles de la base con la misma etiqueta de pier (o del muro, sin pier).
- Sin reacciones (proyecto importado antes, modelo demo o placa con pier): la fuerza interna del pie, la de la cara
  positiva de la sección, que es lo que el elemento aplica sobre lo que está debajo: Fz = P (P < 0 comprime), M3 gira
  alrededor de +3 y M2 alrededor de −2 (M2 > 0 comprime la cara +3). En la columna se lleva de su centro al nudo.
Cada nudo entra una sola vez: si a él también llega un muro u otra columna, cada elemento lleva su parte.
"""
from __future__ import annotations

import math
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from ..columnas.geometria import area_centroide
from ..etabs.schemas import ColumnaDTO, EdificioDTO, PlacaDTO
from .malla import _en_poligono

P2 = Tuple[float, float]


@dataclass
class CargaElemento:
    id: str                       # columna: id del DTO; placa: etiqueta del pier
    tipo: str                     # "columna" | "placa"
    huella: List[P2]
    piezas: List[List[P2]]        # polígonos convexos que forman la huella (paneles de la placa; alas y alma de una T o L)
    cx: float
    cy: float
    casos: Dict[str, List[float]] = field(default_factory=dict)   # caso → [Fx, Fy, Fz, Mx, My, Mz]
    etiqueta: str = ""
    # Placa con las reacciones de los nudos de su base (muros discretizados en ETABS): cada nudo con su fuerza sobre la
    # cimentación por caso; el FEM y SAFE las aplican en su nudo, sin región rígida. `casos` es su resultante.
    nudos: List[Tuple[float, float, Dict[str, List[float]]]] = field(default_factory=list)
    # Elementos que se tocan y trabajan como uno (``unir_contiguos``): los que lo forman; vacío si es uno solo
    miembros: List["CargaElemento"] = field(default_factory=list)

    def caja(self) -> Tuple[float, float, float, float]:
        xs, ys = [p[0] for p in self.huella], [p[1] for p in self.huella]
        return min(xs), min(ys), max(xs), max(ys)


def vector_global(v: Sequence[float], angulo_grados: float) -> List[float]:
    """[P, V2, V3, T, M2, M3] (ETABS) → [Fx, Fy, Fz, Mx, My, Mz] con el eje 2 a ``angulo`` de +X. M2 > 0 comprime la
    cara +3: su vector va en −2."""
    p, v2, v3, t, m2, m3 = (list(v) + [0.0] * 6)[:6]
    c, s = math.cos(math.radians(angulo_grados)), math.sin(math.radians(angulo_grados))
    return [v2 * c - v3 * s, v2 * s + v3 * c, p, -m2 * c - m3 * s, -m2 * s + m3 * c, t]


def nivel_base(ed: EdificioDTO) -> Optional[str]:
    return min(ed.niveles, key=lambda n: n.z).nombre if ed.niveles else None


def rectangulo(cx: float, cy: float, a: float, b: float, angulo: float = 0.0) -> List[P2]:
    c, s = math.cos(math.radians(angulo)), math.sin(math.radians(angulo))
    return [(cx + c * x - s * y, cy + s * x + c * y) for x, y in ((-a / 2, -b / 2), (a / 2, -b / 2), (a / 2, b / 2), (-a / 2, b / 2))]


def _en_planta(c: ColumnaDTO, u: float, w: float) -> P2:
    """(u, w) en los ejes 2 y 3 de la columna → vector en globales."""
    k, s = math.cos(math.radians(c.angulo)), math.sin(math.radians(c.angulo))
    return k * u - s * w, s * u + k * w


def huella_columna(c: ColumnaDTO) -> List[P2]:
    if c.forma == "P" and len(c.contorno) >= 3:
        return [(c.x + c.dx_fisico + dx, c.y + c.dy_fisico + dy) for dx, dy in (_en_planta(c, u / 100, w / 100) for u, w in c.contorno)]
    return rectangulo(c.x + c.dx_fisico, c.y + c.dy_fisico, c.bx, c.by, c.angulo)


def huella_panel(p: PlacaDTO) -> List[P2]:
    L = math.hypot(p.x2 - p.x1, p.y2 - p.y1) or 1.0
    nx, ny = -(p.y2 - p.y1) / L * p.espesor / 2, (p.x2 - p.x1) / L * p.espesor / 2
    return [(p.x1 + nx, p.y1 + ny), (p.x2 + nx, p.y2 + ny), (p.x2 - nx, p.y2 - ny), (p.x1 - nx, p.y1 - ny)]


def area_y_centroide(pol: Sequence[P2]) -> Tuple[float, float, float]:
    n = len(pol)
    a = sx = sy = 0.0
    for i in range(n):
        (x1, y1), (x2, y2) = pol[i], pol[(i + 1) % n]
        cr = x1 * y2 - x2 * y1
        a, sx, sy = a + cr / 2, sx + (x1 + x2) * cr / 6, sy + (y1 + y2) * cr / 6
    return a, sx, sy


def centroide(piezas: Sequence[Sequence[P2]]) -> P2:
    A = sx = sy = 0.0
    for pol in piezas:
        a, x, y = area_y_centroide(pol)
        A, sx, sy = A + a, sx + x, sy + y
    return (sx / A, sy / A) if abs(A) > 1e-12 else tuple(piezas[0][0])  # type: ignore[return-value]


def piezas_convexas(pol: Sequence[P2], tol: float = 1e-6) -> List[List[P2]]:
    """La sección en piezas convexas (la región rígida y el recorte de la malla suponen polígonos convexos). Una convexa
    queda igual; una T, L o + de lados perpendiculares, en franjas rectangulares entre sus quiebres, en sus propios ejes; con
    lados inclinados, las franjas son trapecios."""
    p = [(float(x), float(y)) for x, y in pol]
    n = len(p)
    cruces = [(p[i][0] - p[i - 1][0]) * (p[(i + 1) % n][1] - p[i][1]) - (p[i][1] - p[i - 1][1]) * (p[(i + 1) % n][0] - p[i][0]) for i in range(n)]
    if all(c >= -tol for c in cruces) or all(c <= tol for c in cruces):
        return [p]
    (x0, y0), (x1, y1) = max(zip(p, p[1:] + p[:1]), key=lambda ab: math.dist(*ab))
    ang = math.atan2(y1 - y0, x1 - x0)
    c, s = math.cos(ang), math.sin(ang)
    loc = [(c * (x - x0) + s * (y - y0), -s * (x - x0) + c * (y - y0)) for x, y in p]
    vs: List[float] = []
    for v in sorted(q[1] for q in loc):
        if not vs or v - vs[-1] > 1e-4:
            vs.append(v)
    lados = list(zip(loc, loc[1:] + loc[:1]))
    rectos = all(min(abs(a[0] - b[0]), abs(a[1] - b[1])) < 2e-3 for a, b in lados)

    def en(a: P2, b: P2, v: float) -> float:
        return a[0] + (b[0] - a[0]) * (min(max(v, min(a[1], b[1])), max(a[1], b[1])) - a[1]) / (b[1] - a[1])
    piezas: List[List[P2]] = []
    for v0, v1 in zip(vs, vs[1:]):
        vm = (v0 + v1) / 2
        # Cada lado que cruza la franja: su u al medio, abajo y arriba (la misma si todos son perpendiculares)
        us = sorted((en(a, b, vm), *(en(a, b, vm if rectos else v) for v in (v0, v1))) for a, b in lados if (a[1] - vm) * (b[1] - vm) < 0)
        for (_, a0, a1), (_, b0, b1) in zip(us[::2], us[1::2]):
            q = [(x0 + c * u - s * v, y0 + s * u + c * v) for u, v in ((a0, v0), (b0, v0), (b1, v1), (a1, v1))]
            piezas.append([p for i, p in enumerate(q) if math.dist(p, q[i - 1]) > tol])          # un triángulo, sin el vértice repetido
    return piezas


def _se_tocan(a: Sequence[P2], b: Sequence[P2], tol: float) -> bool:
    """Dos polígonos convexos que se solapan o quedan a menos de ``tol`` (ejes separadores)."""
    for pol in (a, b):
        for (x1, y1), (x2, y2) in zip(pol, list(pol[1:]) + [pol[0]]):
            L = math.hypot(x2 - x1, y2 - y1)
            if L < 1e-9:
                continue
            nx, ny = (y2 - y1) / L, -(x2 - x1) / L
            pa, pb = [x * nx + y * ny for x, y in a], [x * nx + y * ny for x, y in b]
            if max(pa) < min(pb) - tol or max(pb) < min(pa) - tol:
                return False
    return True


def unir_contiguos(cargas: Dict[str, CargaElemento], tol: float = 1e-3) -> Dict[str, CargaElemento]:
    """Columnas y muros que se tocan como un solo elemento: en obra son una pieza (un muro sin pier pegado a otro que sí lo
    tiene, dos piers que forman una L, una columna en la punta de una placa). Una sola región rígida y una sola sección
    crítica; por separado, sus perímetros se solapan y cada uno lleva la carga del otro. Cada carga sigue en su nudo.
    El conjunto lleva el id de su mayor placa (o elemento)."""
    els = list(cargas.values())
    grupo = list(range(len(els)))
    for i, a in enumerate(els):
        for j in range(i):
            b, (ka, kb) = els[j], (a.caja(), els[j].caja())
            if grupo[i] == grupo[j] or ka[0] > kb[2] + tol or kb[0] > ka[2] + tol or ka[1] > kb[3] + tol or kb[1] > ka[3] + tol:
                continue
            if any(_se_tocan(p, q, tol) for p in a.piezas for q in b.piezas):
                viejo, nuevo = grupo[i], grupo[j]
                grupo = [nuevo if g == viejo else g for g in grupo]
    out: Dict[str, CargaElemento] = {}
    for g in dict.fromkeys(grupo):
        ms = [e for e, k in zip(els, grupo) if k == g]
        if len(ms) == 1:
            out[ms[0].id] = ms[0]
            continue
        ppal = max(ms, key=lambda e: (e.tipo == "placa", sum(abs(area_y_centroide(p)[0]) for p in e.piezas)))
        piezas = [p for e in ms for p in e.piezas]
        cx, cy = centroide([p if area_y_centroide(p)[0] > 0 else p[::-1] for p in piezas])
        casos: Dict[str, List[float]] = {}
        for e in ms:
            rx, ry = e.cx - cx, e.cy - cy
            for k, v in e.casos.items():
                fx, fy, fz, mx, my, mz = v
                acc = casos.setdefault(k, [0.0] * 6)
                for i, f in enumerate((fx, fy, fz, mx + ry * fz, my - rx * fz, mz + rx * fy - ry * fx)):
                    acc[i] += f
        # Un nudo de ETABS entre dos de ellos es un solo punto, con su reacción completa
        por_xy: Dict[P2, Tuple[float, float, Dict[str, List[float]]]] = {}
        for x, y, cs in (n for e in ms for n in (e.nudos or [(e.cx, e.cy, e.casos)])):
            _, _, acum = por_xy.setdefault(_nudo((x, y)), (x, y, {}))
            for k, v in cs.items():
                acum[k] = [a + b for a, b in zip(acum.get(k, [0.0] * 6), v)]
        nudos = list(por_xy.values())
        out[ppal.id] = CargaElemento(ppal.id, ppal.tipo, [q for p in piezas for q in p], piezas, cx, cy, casos,
                                     " + ".join(e.etiqueta or e.id for e in [ppal] + [e for e in ms if e is not ppal]), nudos, ms)
    return out


def fuerzas_pie(c: ColumnaDTO) -> Dict[str, List[float]]:
    """Lo que la columna aplica en su nudo por caso, desde la fuerza interna de su pie: F y M + r × F, con r del nudo al
    centro de la sección (punto de inserción de ETABS; en una no típica, a su centroide). Si al nudo solo llega ella, es
    −R en CM y CV; en el sismo espectral de una columna excéntrica se aproxima (el CQC del momento en el nudo no es el del
    pie trasladado)."""
    out: Dict[str, List[float]] = {}
    rx, ry = c.dx_fisico, c.dy_fisico
    if c.forma == "P" and len(c.contorno) >= 3:
        _, u, w = area_centroide(np.array(c.contorno, dtype=float) / 100)
        dx, dy = _en_planta(c, float(u), float(w))
        rx, ry = rx + dx, ry + dy
    for k, v in (c.casos_pie_base or c.fuerzas_casos).items():
        fx, fy, fz, mx, my, mz = vector_global(v.get("inf") or [0.0] * 6, c.angulo)
        out[k] = [fx, fy, fz, mx + ry * fz, my - rx * fz, mz + rx * fy - ry * fx]
    return out


def _accion(n: Dict[str, Any]) -> Dict[str, List[float]]:
    """Acción sobre la cimentación por caso, −R, de la reacción de un nudo."""
    return {k: [-float(x) for x in (list(v) + [0.0] * 6)[:6]] for k, v in n.items() if k != "xy"}


def _en_eje(x: float, y: float, p: PlacaDTO, tol: float = 0.01) -> bool:
    L = math.hypot(p.x2 - p.x1, p.y2 - p.y1) or 1.0
    ux, uy = (p.x2 - p.x1) / L, (p.y2 - p.y1) / L
    t = (x - p.x1) * ux + (y - p.y1) * uy
    return -tol <= t <= L + tol and abs((y - p.y1) * ux - (x - p.x1) * uy) <= tol


def _nudo(xy: Sequence[float]) -> P2:
    return round(float(xy[0]), 3), round(float(xy[1]), 3)


def cargas_base(ed: EdificioDTO, huellas: Optional[Dict[str, List[P2]]] = None) -> Dict[str, CargaElemento]:
    """Columnas y placas que arrancan en la base, con sus fuerzas por caso en globales.

    ``huellas``: posición física de las columnas que manda la app (con los desplazamientos de apoyos).
    Las placas sin fuerzas por caso se omiten (la app avisa «Reimportar de ETABS»).

    Cada columna se carga en su nudo de ETABS (como SAFE): el punto de inserción y los movimientos de la app solo
    desplazan su concreto (la huella, región rígida), no el nudo donde ETABS entrega su reacción. Ahí también se unen las
    vigas de cimentación.
    """
    base = nivel_base(ed)
    out: Dict[str, CargaElemento] = {}
    cols = [c for c in ed.columnas if base is not None and c.nivel in (None, base)]
    muros = [p for p in ed.placas if p.nivel in (None, base)]
    nudo_col = {c.id: next((n for n in c.reacciones_base if n.get("xy")), None) for c in cols}
    xy_col = {c.id: (float(n["xy"][0]), float(n["xy"][1])) if (n := nudo_col[c.id]) else (float(c.x), float(c.y)) for c in cols}
    if any(nudo_col.values()):       # importación con reacciones: la que no trae la suya no llega a un apoyo (va sobre una viga)
        cols = [c for c in cols if nudo_col[c.id]]
    en_nudo = Counter(_nudo(xy_col[c.id]) for c in cols)
    con_reac = {_nudo(n["xy"]) for p in muros for n in p.reacciones_base or [] if n.get("xy")}
    parte: Dict[P2, List[Dict[str, List[float]]]] = {}    # nudo → lo que ya llevan sus columnas
    for c in cols:
        hu = [tuple(p) for p in (huellas or {}).get(c.id) or huella_columna(c)]
        n, (x, y) = nudo_col[c.id], xy_col[c.id]
        q = _nudo((x, y))
        sola = en_nudo[q] == 1 and q not in con_reac and not any(_en_eje(x, y, p) for p in muros if not p.reacciones_base)
        casos = _accion(n) if n and (sola or not c.fuerzas_casos) else fuerzas_pie(c)
        parte.setdefault(q, []).append(casos)
        out[c.id] = CargaElemento(c.id, "columna", hu, piezas_convexas(hu), x, y, casos, c.label)  # type: ignore[arg-type]
    grupos: Dict[str, List[PlacaDTO]] = {}
    for p in muros:
        if p.material == "concreto":
            grupos.setdefault(p.label or p.id, []).append(p)
    de_muros = Counter(q for ps in grupos.values() for q in {_nudo(n["xy"]) for p in ps for n in p.reacciones_base or [] if n.get("xy")})
    for nombre, paneles in grupos.items():
        etiqueta = nombre if nombre not in out else f"placa {nombre}"      # un pier que se llama como una columna
        ref = next((p for p in paneles if p.fuerzas_casos), None)
        # Muro en varios paños (discretizado o en L/T sin pier): las reacciones de los nudos de todos sus paños, una vez
        # por nudo (los paños de un mismo pier traen la misma lista)
        vistos: Dict[Any, Dict[str, Any]] = {}
        for p in paneles:
            for n in p.reacciones_base or []:
                vistos.setdefault(tuple(round(float(v), 4) for v in n.get("xy") or []) or id(n), n)
        reac = [_parte_muro(n, parte.get(_nudo(n["xy"]), []), de_muros[_nudo(n["xy"])]) if n.get("xy") else n for n in vistos.values()] or None
        if ref is None and not reac:
            continue
        piezas = [huella_panel(p) for p in paneles]
        cx, cy = centroide(piezas)
        if reac:
            # Reacciones de los nudos de la base: cada una va en su nudo (la fuerza sobre la cimentación es −R)
            casos = resultante_reacciones(reac, cx, cy)
            nudos = [(float(n["xy"][0]), float(n["xy"][1]), _accion(n)) for n in reac if n.get("xy")]
            out[etiqueta] = CargaElemento(etiqueta, "placa", [q for pz in piezas for q in pz], piezas, cx, cy, casos, etiqueta, nudos)
            continue
        largo = max(paneles, key=lambda p: math.hypot(p.x2 - p.x1, p.y2 - p.y1))
        ang = ref.angulo_pier if ref.angulo_pier is not None else math.degrees(math.atan2(largo.y2 - largo.y1, largo.x2 - largo.x1))
        casos = {k: vector_global(v, ang) for k, v in ref.fuerzas_casos.items()}
        out[etiqueta] = CargaElemento(etiqueta, "placa", [q for pz in piezas for q in pz], piezas, cx, cy, casos, etiqueta)
    return out


def _parte_muro(n: Dict[str, Any], columnas: List[Dict[str, List[float]]], muros: int) -> Dict[str, Any]:
    """Reacción de un nudo que toca al muro: la leída menos la de las columnas del nudo, entre los muros que se juntan ahí."""
    if not columnas and muros <= 1:
        return n
    return {k: v if k == "xy" else [(float(r) + sum(c.get(k, [0.0] * 6)[i] for c in columnas)) / max(muros, 1)
                                    for i, r in enumerate((list(v) + [0.0] * 6)[:6])] for k, v in n.items()}


def resultante_reacciones(nudos: Sequence[Dict[str, List[float]]], cx: float, cy: float) -> Dict[str, List[float]]:
    """Acción del muro sobre la cimentación por caso, [Fx, Fy, Fz, Mx, My, Mz] en (cx, cy), desde las reacciones de los
    nudos de su base: F = −ΣR y M = −Σ(Mi + ri × Ri), con ri = (x − cx, y − cy, 0)."""
    out: Dict[str, List[float]] = {}
    for n in nudos:
        x, y = (list(n.get("xy") or [cx, cy]) + [cx, cy])[:2]
        rx, ry = x - cx, y - cy
        for caso, v in n.items():
            if caso == "xy":
                continue
            f1, f2, f3, m1, m2, m3 = (list(v) + [0.0] * 6)[:6]
            acc = out.setdefault(caso, [0.0] * 6)
            # r × R con r en planta: (ry·F3, −rx·F3, rx·F2 − ry·F1)
            for i, val in enumerate((f1, f2, f3, m1 + ry * f3, m2 - rx * f3, m3 + rx * f2 - ry * f1)):
                acc[i] -= val
    return {k: [round(a, 4) for a in v] for k, v in out.items()}


def extremo_viga(cargas: Dict[str, CargaElemento], id: str, nudo: Optional[Sequence[float]] = None) -> Optional[P2]:
    """Extremo de una viga de cimentación: el nudo de ETABS de su columna o un nudo de su placa (un punto de su huella,
    como en SAFE). None si el elemento no arranca en la base o el nudo quedó fuera de la placa (se movió o se reimportó)."""
    c = cargas.get(id) or next((m for e in cargas.values() for m in e.miembros if m.id == id), None)
    if c is None:
        return None
    if not nudo:
        return c.cx, c.cy
    x, y = float(nudo[0]), float(nudo[1])
    return (x, y) if any(_en_poligono(x, y, pz, 0.02) for pz in c.piezas) else None


def placas_sin_fuerzas(ed: EdificioDTO) -> List[str]:
    base = nivel_base(ed)
    con = {p.label for p in ed.placas if p.fuerzas_casos or p.reacciones_base}
    return sorted({p.label for p in ed.placas if p.nivel in (None, base) and p.material == "concreto"} - con)


def combinar(casos: Dict[str, List[float]], factores: Dict[str, float]) -> List[float]:
    v = [0.0] * 6
    for k, f in factores.items():
        for i, x in enumerate(casos.get(k) or [0.0] * 6):
            v[i] += f * x
    return v
