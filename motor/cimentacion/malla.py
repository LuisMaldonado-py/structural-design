# -*- coding: utf-8 -*-
"""Malla de la cimentación por componente conectado.

Un componente es un grupo de zapatas que se tocan o que une una viga de cimentación, con sus columnas y placas. Cada
componente se malla con una rejilla ortogonal cuyas líneas pasan por los bordes de las zapatas, las caras de columnas
y placas, sus secciones críticas (a d y a d/2 de las caras) y los ejes de las vigas; los intervalos se subdividen hasta
el tamaño pedido. Así las secciones de diseño caen sobre líneas de malla y los cortes se integran sin interpolar.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field, replace
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

P2 = Tuple[float, float]
Caja = Tuple[float, float, float, float]
TOL = 1e-6


@dataclass
class ZapataFEM:
    id: str
    caja: Caja
    h: float                 # m
    ks: float                # tonf/m³
    E: float                 # tonf/m²
    q_cm: float = 0.0        # tonf/m², peso propio (CM) en toda la zapata
    q_relleno: float = 0.0   # tonf/m², relleno (CM) fuera de las huellas
    q_cv: float = 0.0        # tonf/m², s/c del piso (CV) fuera de las huellas
    d: float = 0.0           # m, peralte efectivo (para las líneas de las secciones críticas)


@dataclass
class VigaFEM:
    id: str
    a: P2
    b: P2
    ancho: float             # m
    h: float                 # m
    ks: float
    E: float
    resorte: bool = True
    q_cm: float = 0.0        # tonf/m, peso propio


@dataclass
class RegionFEM:
    """Columna o placa: región rígida sobre su huella (la silueta Stiff de SAFE), cargada en (cx, cy): el nudo de ETABS de la
    columna o el centroide de la placa. Con `puntos`
    (placa con las reacciones de los nudos de su base), cada fuerza va en el nudo de la malla de su punto, dentro de la
    región."""
    id: str
    tipo: str
    piezas: List[List[P2]]
    cx: float
    cy: float
    casos: Dict[str, List[float]] = field(default_factory=dict)   # [Fx, Fy, Fz, Mx, My, Mz]
    puntos: List[Tuple[float, float, Dict[str, List[float]]]] = field(default_factory=list)

    def caja(self) -> Caja:
        xs = [p[0] for pz in self.piezas for p in pz]
        ys = [p[1] for pz in self.piezas for p in pz]
        return min(xs), min(ys), max(xs), max(ys)

    def contiene(self, x: float, y: float, tol: float = 1e-4) -> bool:
        return any(_en_poligono(x, y, pz, tol) for pz in self.piezas)

    def bajo_huella(self, xy: np.ndarray, tol: float = 1e-4) -> List[int]:
        """Índices de los nodos (n, 2) dentro de alguna de sus piezas: ``contiene`` para todos a la vez."""
        en = np.zeros(len(xy), dtype=bool)
        for pz in self.piezas:
            p = np.array(pz, dtype=float)
            q = np.roll(p, -1, axis=0) - p
            L = np.hypot(q[:, 0], q[:, 1])
            c = (q[:, 0] * (xy[:, 1, None] - p[:, 1]) - q[:, 1] * (xy[:, 0, None] - p[:, 0])) / np.where(L > 0, L, 1.0)
            en |= ~((c > tol).any(axis=1) & (c < -tol).any(axis=1))
        return np.where(en)[0].tolist()


def _en_poligono(x: float, y: float, pol: Sequence[P2], tol: float) -> bool:
    """Polígono convexo (en cualquier sentido), con tolerancia en los bordes."""
    n, signo = len(pol), 0
    for i in range(n):
        (x1, y1), (x2, y2) = pol[i], pol[(i + 1) % n]
        L = math.hypot(x2 - x1, y2 - y1) or 1.0
        c = ((x2 - x1) * (y - y1) - (y2 - y1) * (x - x1)) / L
        if abs(c) <= tol:
            continue
        s = 1 if c > 0 else -1
        if signo and s != signo:
            return False
        signo = s
    return True


def _dentro(c: Caja, x: float, y: float, tol: float = TOL) -> bool:
    return c[0] - tol <= x <= c[2] + tol and c[1] - tol <= y <= c[3] + tol


@dataclass
class ComponenteFEM:
    zapatas: List[ZapataFEM]
    vigas: List[VigaFEM]
    regiones: List[RegionFEM]
    nodos: np.ndarray                   # (n, 2) incluye maestros de las regiones al final
    elems: np.ndarray                   # (m, 4) placa, nodos en sentido antihorario desde (x0, y0)
    zapata_elem: List[int]              # índice de zapata de cada elemento
    barras: List[Tuple[int, int, int]]  # (nodo i, nodo j, índice de viga)
    area_nodo: np.ndarray               # m², área tributaria de placa por nodo
    largo_viga_nodo: np.ndarray         # m, longitud tributaria de las barras de viga fuera de zapatas por nodo (L/2 en sus dos extremos)
    ancho_viga_nodo: np.ndarray         # m, ancho de la viga en esos nodos
    zapata_nodo: np.ndarray             # índice de zapata del nodo (−1: nodo solo de viga o maestro)
    maestro: Dict[str, int]             # región → nodo maestro
    esclavos: Dict[str, List[int]]      # región → nodos atados
    lineas_x: List[float]
    lineas_y: List[float]
    puntos_nodo: Dict[str, List[Tuple[int, Dict[str, List[float]]]]] = field(default_factory=dict)   # región → (nodo, casos)
    huella_nodos: Dict[str, List[int]] = field(default_factory=dict)   # región → nodos bajo su huella
    zapata_barra: List[int] = field(default_factory=list)     # zapata bajo el centro de cada barra (−1: fuera de todas)
    fraccion_huella: np.ndarray = field(default_factory=lambda: np.zeros(0))   # fracción del área del elemento bajo las huellas
    area_viga_nodo: np.ndarray = field(default_factory=lambda: np.zeros(0))   # m², Σ b·L/2 de las barras fuera de zapatas


SEP_LINEAS = 0.01        # m, entre líneas de la malla: más juntas, la rigidez de esa franja (1/a³) le quita cifras al sistema


def _lineas(bordes: List[float], valores: List[float], auxiliares: Sequence[float], lo: float, hi: float, tam: float) -> List[float]:
    """Líneas de la malla, por prioridad: ``bordes`` de las zapatas (en su sitio), ``valores`` (caras de columnas y placas,
    nudos con carga y ejes de viga) y ``auxiliares`` (a d y d/2 de las caras). Una a menos de 1 cm de otra anterior se
    queda con ella; las caras se llevan a su línea (``_a_las_lineas``)."""
    uni: List[float] = []
    for vs, sep in ((bordes, 1e-3), (valores, SEP_LINEAS), (auxiliares, SEP_LINEAS)):
        for v in vs:
            if lo - TOL <= v <= hi + TOL and all(abs(v - q) > sep for q in uni):
                uni.append(v)
    uni.sort()
    out: List[float] = [uni[0]]
    for a, b in zip(uni, uni[1:]):
        n = max(1, math.ceil((b - a) / tam - 1e-9))
        out += [a + (b - a) * k / n for k in range(1, n + 1)]
    return out


class _Uniones:
    def __init__(self, n: int) -> None:
        self.p = list(range(n))

    def raiz(self, i: int) -> int:
        while self.p[i] != i:
            self.p[i] = self.p[self.p[i]]
            i = self.p[i]
        return i

    def unir(self, a: int, b: int) -> None:
        self.p[self.raiz(a)] = self.raiz(b)


def _apoya(r: RegionFEM, caja: Caja, tol: float = 0.01) -> bool:
    """La región tiene su punto de carga o parte de su huella sobre la zapata (un muro puede cruzar dos)."""
    k = (caja[0] + tol, caja[1] + tol, caja[2] - tol, caja[3] - tol)
    return _dentro(caja, r.cx, r.cy, 1e-3) or any(_area_en_caja(pz, k) > tol * tol for pz in r.piezas)


def _cruza(a: P2, b: P2, caja: Caja, tol: float = 1e-3) -> bool:
    """El segmento a-b entra en el rectángulo (Liang-Barsky)."""
    t0, t1 = 0.0, 1.0
    for k in (0, 1):
        d = b[k] - a[k]
        lo, hi = caja[k] + (tol if abs(d) < 1e-9 else 0.0), caja[k + 2] - (tol if abs(d) < 1e-9 else 0.0)
        if abs(d) < 1e-9:
            if not lo - 2 * tol <= a[k] <= hi + 2 * tol:
                return False
            continue
        u, v = sorted(((lo - a[k]) / d, (hi - a[k]) / d))
        t0, t1 = max(t0, u), min(t1, v)
    return t1 >= t0 - TOL


def mallar(zapatas: List[ZapataFEM], vigas: List[VigaFEM], regiones: List[RegionFEM], tam: float = 0.25
           ) -> Tuple[List[ComponenteFEM], List[str]]:
    """Componentes mallados y regiones que no apoyan en ninguna zapata ni viga («sin zapata»)."""
    nz, nv = len(zapatas), len(vigas)
    u = _Uniones(nz + nv + len(regiones))
    toca = lambda a, b: a[0] <= b[2] + 1e-3 and b[0] <= a[2] + 1e-3 and a[1] <= b[3] + 1e-3 and b[1] <= a[3] + 1e-3  # noqa: E731
    for i in range(nz):
        for j in range(i + 1, nz):
            if toca(zapatas[i].caja, zapatas[j].caja):
                u.unir(i, j)
    for r_i, r in enumerate(regiones):
        for i, z in enumerate(zapatas):
            if _apoya(r, z.caja):
                u.unir(nz + nv + r_i, i)
    for v_i, v in enumerate(vigas):
        for r_i, r in enumerate(regiones):
            if any(r.contiene(*p, tol=1e-3) for p in (v.a, v.b)):
                u.unir(nz + v_i, nz + nv + r_i)
        for i, z in enumerate(zapatas):
            if _cruza(v.a, v.b, z.caja):        # también una zapata intermedia: la viga se apoya en ella
                u.unir(nz + v_i, i)
    grupos: Dict[int, Tuple[List[int], List[int], List[int]]] = {}
    for i in range(nz):
        grupos.setdefault(u.raiz(i), ([], [], []))[0].append(i)
    for i in range(nv):
        grupos.setdefault(u.raiz(nz + i), ([], [], []))[1].append(i)
    sueltas: List[str] = []
    for i, r in enumerate(regiones):
        g = grupos.get(u.raiz(nz + nv + i))
        if g is None:
            sueltas.append(r.id)
        else:
            g[2].append(i)
    comps = [_mallar_componente([zapatas[i] for i in zs], [vigas[i] for i in vs], [regiones[i] for i in rs], tam)
             for zs, vs, rs in grupos.values() if zs or vs]
    return comps, sueltas


def _a_las_lineas(r: RegionFEM, lx: Sequence[float], ly: Sequence[float]) -> RegionFEM:
    """La región con sus vértices en las líneas de la malla que los reemplazaron (a menos de 1 cm): su cara es una línea, sus
    nudos quedan atados y su momento se evalúa ahí."""
    def f(v: float, ls: Sequence[float]) -> float:
        q = min(ls, key=lambda w: abs(w - v), default=v)
        return q if abs(q - v) <= SEP_LINEAS + TOL else v
    return replace(r, piezas=[[(f(x, lx), f(y, ly)) for x, y in pz] for pz in r.piezas])


def _mallar_componente(zs: List[ZapataFEM], vs: List[VigaFEM], rs: List[RegionFEM], tam: float) -> ComponenteFEM:
    xs: List[float] = []
    ys: List[float] = []
    ax: List[float] = []
    ay: List[float] = []
    bx: List[float] = []
    by: List[float] = []
    for z in zs:
        bx += [z.caja[0], z.caja[2]]
        by += [z.caja[1], z.caja[3]]
        tam = min(tam, max(0.10, min(z.caja[2] - z.caja[0], z.caja[3] - z.caja[1]) / 8))
    for r in rs:
        c = r.caja()
        z = next((z for z in zs if _dentro(z.caja, r.cx, r.cy, 1e-3)), None)
        xs += [c[0], c[2]]
        ys += [c[1], c[3]]
        for o in [z.d / 2, z.d] if z and z.d > 0 else []:
            ax += [c[0] - o, c[2] + o]
            ay += [c[1] - o, c[3] + o]
        for pz in r.piezas:                 # los vértices de cada pieza: las caras interiores de una placa en L o T
            xs += [p[0] for p in pz]
            ys += [p[1] for p in pz]
    for r in rs:
        xs.append(r.cx)
        ys.append(r.cy)
        for px, py, _ in r.puntos:          # los nudos de la base del muro son nudos de la malla
            xs.append(px)
            ys.append(py)
    for v in vs:
        if abs(v.a[0] - v.b[0]) < 1e-6:
            xs.append(v.a[0])
        if abs(v.a[1] - v.b[1]) < 1e-6:
            ys.append(v.a[1])
        for x, y in (v.a, v.b):          # el extremo es un nudo de la malla (un nudo de placa no está en sus caras)
            xs.append(x)
            ys.append(y)
    if zs:
        x0, y0 = min(z.caja[0] for z in zs), min(z.caja[1] for z in zs)
        x1, y1 = max(z.caja[2] for z in zs), max(z.caja[3] for z in zs)
        lx, ly = _lineas(bx, xs, ax, x0, x1, tam), _lineas(by, ys, ay, y0, y1, tam)
        rs = [_a_las_lineas(r, lx, ly) for r in rs]
    else:
        lx, ly = [], []
    # Celdas activas: centro dentro de alguna zapata (de la primera que lo contiene)
    gx, gy = np.array(lx, dtype=float), np.array(ly, dtype=float)
    xc, yc = (gx[1:] + gx[:-1]) / 2, (gy[1:] + gy[:-1]) / 2
    zona = np.full((len(xc), len(yc)), -1)
    for k in range(len(zs) - 1, -1, -1):
        c = zs[k].caja
        zona[np.ix_((c[0] <= xc) & (xc <= c[2]), (c[1] <= yc) & (yc <= c[3]))] = k
    ci, cj = np.where(zona >= 0)
    zap_elem: List[int] = zona[ci, cj].tolist()
    ny = max(1, len(gy))
    usados, elems = np.unique(np.stack([ci * ny + cj, (ci + 1) * ny + cj, (ci + 1) * ny + cj + 1, ci * ny + cj + 1], axis=1), return_inverse=True)
    elems = elems.reshape(-1, 4)
    nodos: List[P2] = list(zip(gx[usados // ny].tolist(), gy[usados % ny].tolist())) if len(usados) else []
    n_placa = len(nodos)
    # Vigas: estaciones en los cruces con la rejilla y cada `tam`; dentro de una zapata se usan los nodos de placa
    barras: List[Tuple[int, int, int]] = []
    zap_barra: List[int] = []
    largo_extra: Dict[int, float] = {}
    ancho_extra: Dict[int, float] = {}
    area_extra: Dict[int, float] = {}
    pn = np.array(nodos) if nodos else np.zeros((0, 2))
    for vi, v in enumerate(vs):
        L = math.hypot(v.b[0] - v.a[0], v.b[1] - v.a[1])
        if L < 1e-6:
            continue
        ux, uy = (v.b[0] - v.a[0]) / L, (v.b[1] - v.a[1]) / L
        ts = {0.0, 1.0}
        for gx in lx:
            if abs(ux) > 1e-9:
                ts.add((gx - v.a[0]) / (ux * L))
        for gy in ly:
            if abs(uy) > 1e-9:
                ts.add((gy - v.a[1]) / (uy * L))
        # Sus dos extremos siempre; los demás cruces, a más de 1 cm de ellos (una barra más corta arruina la precisión)
        ts = [0.0] + sorted(t for t in ts if SEP_LINEAS < t * L < L - SEP_LINEAS) + [1.0]
        finos: List[float] = [ts[0]]
        for a, b in zip(ts, ts[1:]):
            if (b - a) * L < SEP_LINEAS - TOL:
                continue
            n = max(1, math.ceil((b - a) * L / tam - 1e-9))
            finos += [a + (b - a) * k / n for k in range(1, n + 1)]
        ids: List[int] = []
        for t in finos:
            x, y = v.a[0] + ux * L * t, v.a[1] + uy * L * t
            en_zap = any(_dentro(z.caja, x, y, 1e-6) for z in zs)
            if en_zap and len(pn):
                k = int(np.argmin((pn[:, 0] - x) ** 2 + (pn[:, 1] - y) ** 2))
            else:
                k = len(nodos)
                nodos.append((x, y))
            if not ids or ids[-1] != k:
                ids.append(k)
        for a, b in zip(ids, ids[1:]):
            barras.append((a, b, vi))
            # Por barra, como el resorte lineal de SAFE: fuera de las zapatas (su centro) k·L/2 en sus dos extremos, también
            # en el nodo de placa del borde; dentro, el suelo es el resorte de área de la zapata
            xm, ym = (nodos[a][0] + nodos[b][0]) / 2, (nodos[a][1] + nodos[b][1]) / 2
            zap_barra.append(next((i for i, z in enumerate(zs) if _dentro(z.caja, xm, ym, 1e-6)), -1))
            if v.resorte and zap_barra[-1] < 0:
                lab = math.hypot(nodos[b][0] - nodos[a][0], nodos[b][1] - nodos[a][1])
                for k in (a, b):
                    largo_extra[k] = largo_extra.get(k, 0.0) + lab / 2
                    ancho_extra[k] = v.ancho
                    area_extra[k] = area_extra.get(k, 0.0) + v.ancho * lab / 2
    # Regiones rígidas: maestro al final, esclavos = nodos dentro de la huella (o el más cercano)
    maestro: Dict[str, int] = {}
    esclavos: Dict[str, List[int]] = {}
    puntos_nodo: Dict[str, List[Tuple[int, Dict[str, List[float]]]]] = {}
    huella_nodos: Dict[str, List[int]] = {}
    pp = np.array(nodos[:n_placa]) if n_placa else np.zeros((0, 2))
    pt = np.array(nodos, dtype=float).reshape(-1, 2)
    for r in rs:
        dentro = r.bajo_huella(pt)
        huella_nodos[r.id] = list(dentro)
        if r.puntos and len(pp):            # la fuerza de cada nudo de la base, en el nudo de la malla de su punto
            puntos_nodo[r.id] = _puntos_en_malla(r, pp, len(nodos))
        if not dentro and nodos:
            dentro = [int(np.argmin([(x - r.cx) ** 2 + (y - r.cy) ** 2 for x, y in nodos]))]
        maestro[r.id] = len(nodos)
        nodos.append((r.cx, r.cy))
        esclavos[r.id] = dentro
    n = len(nodos)
    xy = np.array(nodos, dtype=float).reshape(-1, 2)
    area = np.zeros(n)
    np.add.at(area, elems.ravel(), np.repeat(np.abs(np.prod(xy[elems[:, 2]] - xy[elems[:, 0]], axis=1)) / 4, 4))
    zap_nodo = np.full(n, -1)
    zap_nodo[elems.ravel()] = np.repeat(np.array(zap_elem, dtype=int), 4)
    largo = np.zeros(n)
    ancho = np.zeros(n)
    area_v = np.zeros(n)
    for k, L in largo_extra.items():
        largo[k], ancho[k], area_v[k] = L, ancho_extra[k], area_extra[k]
    return ComponenteFEM(zs, vs, rs, xy, elems, zap_elem, barras, area, largo, ancho, zap_nodo, maestro, esclavos, lx, ly,
                         puntos_nodo, huella_nodos, zap_barra, _fraccion_huella(xy, elems, rs), area_v)


def _puntos_en_malla(r: RegionFEM, pp: np.ndarray, maestro: int) -> List[Tuple[int, Dict[str, List[float]]]]:
    """Nudo de la malla de cada punto de carga de la región. Un punto fuera de las zapatas (muro que sobresale de la suya o
    que va sobre vigas) lleva su fuerza al maestro con su momento, F y M + r × F: la región es rígida y el equilibrio, el
    mismo. En el nudo de placa más cercano, la fuerza cambiaba de sitio sin ese momento."""
    out: List[Tuple[int, Dict[str, List[float]]]] = []
    for px, py, casos in r.puntos:
        d2 = (pp[:, 0] - px) ** 2 + (pp[:, 1] - py) ** 2
        k = int(np.argmin(d2))
        if d2[k] <= TOL ** 2:
            out.append((k, casos))
            continue
        x, y = (pp[k, 0], pp[k, 1]) if d2[k] <= 2 * (SEP_LINEAS + TOL) ** 2 else (r.cx, r.cy)      # la línea que lo reemplazó
        rx, ry = float(px - x), float(py - y)
        out.append((k if (x, y) != (r.cx, r.cy) else maestro, {c: [v[0], v[1], v[2], v[3] + ry * v[2], v[4] - rx * v[2], *v[5:]] for c, v in casos.items()}))
    return out


def _area_en_caja(pol: Sequence[P2], caja: Caja) -> float:
    """Área de un polígono convexo dentro de un rectángulo (recorte de Sutherland-Hodgman)."""
    out = list(pol)
    for k, lim, mayor in ((0, caja[0], True), (0, caja[2], False), (1, caja[1], True), (1, caja[3], False)):
        nuevo: List[P2] = []
        for i, v in enumerate(out):
            u = out[i - 1]
            en_v, en_u = (v[k] >= lim, u[k] >= lim) if mayor else (v[k] <= lim, u[k] <= lim)
            if en_v != en_u:
                t = (lim - u[k]) / (v[k] - u[k])
                nuevo.append((u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t))
            if en_v:
                nuevo.append(v)
        out = nuevo
        if len(out) < 3:
            return 0.0
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(out, out[1:] + out[:1]))) / 2


def _fraccion_huella(xy: np.ndarray, el: np.ndarray, rs: Sequence[RegionFEM]) -> np.ndarray:
    """Fracción del área de cada elemento bajo las huellas de columnas y placas (la silueta exacta que descuenta SAFE):
    la suma de sus piezas, hasta 1. En una pieza de lados paralelos a los ejes (sus vértices son líneas de la malla) cada
    elemento queda entero dentro o fuera; una pieza inclinada se recorta con cada elemento que toca."""
    if not len(el):
        return np.zeros(0)
    p0, p1 = xy[el[:, 0]], xy[el[:, 2]]
    area = (p1[:, 0] - p0[:, 0]) * (p1[:, 1] - p0[:, 1])
    cubierta = np.zeros(len(el))
    for r in rs:
        for pz in r.piezas:
            px, py = [p[0] for p in pz], [p[1] for p in pz]
            ox = np.minimum(p1[:, 0], max(px)) - np.maximum(p0[:, 0], min(px))
            oy = np.minimum(p1[:, 1], max(py)) - np.maximum(p0[:, 1], min(py))
            toca = np.where((ox > TOL) & (oy > TOL))[0]
            recto = len(pz) == 4 and all(abs(a[0] - b[0]) < TOL or abs(a[1] - b[1]) < TOL for a, b in zip(pz, pz[1:] + pz[:1]))
            if recto:
                cubierta[toca] += ox[toca] * oy[toca]
            else:
                for e in toca:
                    cubierta[e] += _area_en_caja(pz, (p0[e, 0], p0[e, 1], p1[e, 0], p1[e, 1]))
    return np.minimum(1.0, cubierta / area)


def zapata_de(comp: ComponenteFEM, id_zapata: str) -> Optional[int]:
    return next((i for i, z in enumerate(comp.zapatas) if z.id == id_zapata), None)
