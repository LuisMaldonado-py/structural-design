# -*- coding: utf-8 -*-
"""Modelo de elementos finitos de un entrepiso (solo ese piso), equivalente al de ETABS con losas Shell-Thin.

- Losas: placa delgada DKQ con su matriz ortótropa y los modificadores m11, m22 y m12 (``PanoFEM.D``).
- Vigas: barras de Timoshenko partidas en los nudos de la malla, con sus modificadores de inercia y torsión; su eje se
  analiza en el plano de la losa (ETABS no transforma la rigidez por el punto de inserción en pisos sin postensado).
- Columnas: resorte vertical EA/L de la columna inferior y de giro de la inferior y la superior (extremo lejano
  empotrado). Muros: un Shell-Thin por objeto de muro, como ETABS (membrana con giro de taladro y placa DKQ, iguales a
  los suyos término a término), con la base empotrada o, el de arriba, el extremo superior fijo salvo UZ; los nudos de
  la losa sobre él, atados a su borde, y en sus esquinas el resorte de giro que ETABS agrega con esa atadura.
- Liberación de borde (edge release, momento alrededor del borde): los elementos del paño usan en ese borde un giro
  propio, independiente del resto del piso.
- Nudos colgantes (malla local): unidos al borde del elemento opuesto con los resortes de las «Auto Edge Constraints»
  de ETABS, los de los dos lados (``resortes_borde``); los que caen sobre un muro, atados exactos a su borde, y los que
  caen a 1 cm o menos de un extremo del borde, unidos a ese nudo como cuerpo rígido (``restricciones``: u = T·u_l).
- Zona rígida de vigas (``VigaFEM.rigido_a``, ``rigido_b``): brazo rígido a flexión y corte medido desde el nudo, sobre
  los tramos de la barra que lo contienen; la rótula de un extremo va al final de su brazo.
- Cargas: uniforme del paño repartida a los nudos (q·A/4, como ETABS); tabiques como barras sin rigidez partidas en
  los nudos que tienen encima, cada tramo con sus fuerzas de empotramiento (wL/2, wL²/12); vigas con las suyas.
- Los casos (CM, CV…) se resuelven con una sola factorización; las combinaciones son lineales.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from functools import lru_cache
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spla

from .elementos import barra, carga_barra, empotramiento, k_muro_global, k_placa_rect, momentos_rect
from .malla import TOL, UNION, ColumnaFEM, MallaLosa, MuroFEM, PanoFEM, VigaFEM, ajustar

P2 = Tuple[float, float]


@dataclass
class CargaLineal:
    """Carga a lo largo de un segmento (tabique): tonf/m hacia abajo."""
    a: P2
    b: P2
    w: float
    caso: str = "CM"


@dataclass
class Liberacion:
    """Borde de un paño con el momento liberado (losa simplemente apoyada en ese borde)."""
    pano: str
    a: P2
    b: P2


class ErrorModelo(RuntimeError):
    pass


class ModeloLosa:
    def __init__(self, malla: MallaLosa, panos: List[PanoFEM], vigas: List[VigaFEM], columnas: List[ColumnaFEM],
                 muros: List[MuroFEM], liberaciones: Sequence[Liberacion] = (), rigidez: str = "diseno") -> None:
        self.m, self.panos, self.vigas, self.columnas, self.muros = malla, panos, vigas, columnas, muros
        self.rigidez = rigidez
        n = len(malla.nodos)
        self.n = n
        # GDL de cada elemento: los del nudo, salvo el giro normal a un borde liberado de su paño
        dofs = (3 * malla.elems[:, :, None] + np.arange(3)).reshape(-1, 12)
        extra: Dict[Tuple[int, int, int], int] = {}
        indice = {p.id: k for k, p in enumerate(panos)}
        for lib in liberaciones:
            pk = indice.get(lib.pano)
            if pk is None:
                continue
            horizontal = abs(lib.a[1] - lib.b[1]) < UNION
            comp = 2 if horizontal else 1                     # giro que flecta alrededor del borde
            eje, otro = (1, 0) if horizontal else (0, 1)
            lo, hi = sorted((lib.a[otro], lib.b[otro]))
            en = (np.abs(malla.nodos[:, eje] - lib.a[eje]) < UNION) & (malla.nodos[:, otro] >= lo - UNION) & (malla.nodos[:, otro] <= hi + UNION)
            for e in np.nonzero((malla.pano_elem == pk) & (en[malla.elems].sum(axis=1) >= 2))[0]:
                ks = malla.elems[e]
                for q, k in enumerate(ks):
                    if en[k]:
                        clave = (pk, int(k), comp)
                        if clave not in extra:
                            extra[clave] = 3 * n + len(extra)
                        dofs[e, 3 * q + comp] = extra[clave]
        self.dofs_elem = dofs
        self.nd = 3 * n + len(extra)
        # Rigidez de placas: una matriz por tamaño de elemento y matriz D (se repite en casi toda la malla)
        Dp = [tuple(p.D(rigidez).ravel()) for p in panos]
        id_D = {d: k for k, d in enumerate(dict.fromkeys(Dp))}
        dk = np.array([id_D[d] for d in Dp])[malla.pano_elem] if len(malla.elems) else np.zeros(0, dtype=int)
        caja = malla.caja
        lados = np.round(np.column_stack([caja[:, 2] - caja[:, 0], caja[:, 3] - caja[:, 1]]), 9)
        _, primero, inv, cuenta = np.unique(np.column_stack([lados, dk]), axis=0, return_index=True, return_inverse=True,
                                            return_counts=True)
        por_grupo = np.split(np.argsort(inv.ravel(), kind="stable"), np.cumsum(cuenta)[:-1])
        self._grupos = [(es, (float(lados[e, 0]), float(lados[e, 1]), Dp[malla.pano_elem[e]])) for es, e in zip(por_grupo, primero)]
        filas: List[np.ndarray] = []
        cols: List[np.ndarray] = []
        vals: List[np.ndarray] = []
        for es, clave in self._grupos:
            d = dofs[es]
            filas.append(np.repeat(d, 12, axis=1).ravel())
            cols.append(np.tile(d, (1, 12)).ravel())
            vals.append(np.broadcast_to(k_placa_rect(*clave).ravel(), (len(es), 144)).ravel())
        # Vigas
        self._fq_barra: List[np.ndarray] = []
        self._k_barra: List[np.ndarray] = []
        self.dofs_barra: List[np.ndarray] = []
        primera: Dict[int, int] = {}
        ultima: Dict[int, int] = {}
        for q, (_, _, vi) in enumerate(malla.barras):
            primera.setdefault(vi, q)
            ultima[vi] = q
        self.barra_unida = np.zeros(0, dtype=bool)          # tramos de barra entre dos nudos unidos a 1 cm (sin rigidez)
        self._parciales: List[Tuple[str, np.ndarray, np.ndarray]] = []      # (caso, GDL, cargas nodales) de cargas parciales de vigas
        unidos = {(h, a) for h, a, b in malla.colgantes if a == b}
        if malla.barras:
            nb = np.array(malla.barras)
            dxy = np.round(malla.nodos[nb[:, 1]] - malla.nodos[nb[:, 0]], 9)
            largo = np.hypot(dxy[:, 0], dxy[:, 1])
            s1 = np.zeros(len(nb))                    # distancia de cada tramo al inicio de su viga
            for vi in primera:
                s1[primera[vi]:ultima[vi] + 1] = np.concatenate([[0.0], np.cumsum(largo[primera[vi]:ultima[vi]])])
            self.barra_unida = np.array([(k1, k2) in unidos or (k2, k1) in unidos for k1, k2, _ in malla.barras])
            # Tramo que lleva la rótula de cada extremo: donde termina su brazo rígido, sin contar los tramos entre nudos unidos
            rot_a: Dict[int, int] = {}
            rot_b: Dict[int, int] = {}
            for q, (_, _, vi) in enumerate(malla.barras):
                v = vigas[vi]
                fin = float(s1[ultima[vi]] + largo[ultima[vi]]) - v.rigido_b
                if not self.barra_unida[q]:
                    if v.articulada_a and vi not in rot_a and s1[q] + largo[q] > v.rigido_a + TOL:
                        rot_a[vi] = q
                    if v.articulada_b and s1[q] < fin - TOL:
                        rot_b[vi] = q
            for q, ((k1, k2, vi), (dx, dy)) in enumerate(zip(malla.barras, dxy.tolist())):
                v = vigas[vi]
                fI, fJ = v.mod.get(rigidez, (1.0, 1.0))
                L, a = float(largo[q]), float(s1[q])
                fin = float(s1[ultima[vi]] + largo[ultima[vi]]) - v.rigido_b          # donde empieza el brazo rígido de b
                ra, rb = round(min(L, max(0.0, v.rigido_a - a)), 9), round(min(L, max(0.0, a + L - fin)), 9)
                art = (rot_a.get(vi) == q, rot_b.get(vi) == q)
                EI0, GAs, GJ = v.EI, v.GAs, v.GJ
                if v.rigideces:                                  # cartela: la sección del centro del tramo
                    ss, *props = zip(*v.rigideces)
                    EI0, GAs, GJ = (float(np.interp(a + L / 2, ss, y)) for y in props)
                EI = fI * EI0
                if ra + rb >= L - TOL and not any(art):          # tramo entero dentro del brazo: rígido a flexión y corte
                    EI, GAs, ra, rb = EI * RIGIDO, GAs * RIGIDO, 0.0, 0.0
                K, fq = _barra(L, dx / L, dy / L, EI, GAs, fJ * GJ, art, ra, rb)
                if self.barra_unida[q]:          # entre dos nudos unidos como cuerpo rígido no se deforma
                    K = np.zeros((6, 6))
                self._k_barra.append(K)
                self._fq_barra.append(fq)
                for caso, x0, x1, w0, w1 in v.cargas:
                    puntual = x1 - x0 < TOL
                    c0, c1 = max(x0, a), min(x1, a + L)
                    if (puntual and not (a <= x0 < a + L or (ultima[vi] == q and x0 >= a + L - TOL))) or (not puntual and c1 - c0 < TOL):
                        continue
                    p0, p1 = (w0, w0) if puntual else (w0 + (w1 - w0) * (c0 - x0) / (x1 - x0), w0 + (w1 - w0) * (c1 - x0) / (x1 - x0))
                    self._parciales.append((caso, 3 * np.array([k1, k1, k1, k2, k2, k2]) + np.array([0, 1, 2, 0, 1, 2]),
                                            carga_barra(L, dx / L, dy / L, EI, GAs, art, ra, rb, c0 - a, c1 - a, p0, p1)))
            db = (3 * nb[:, [0, 0, 0, 1, 1, 1]] + np.array([0, 1, 2, 0, 1, 2]))
            self.dofs_barra = list(db)
            filas.append(np.repeat(db, 6, axis=1).ravel())
            cols.append(np.tile(db, (1, 6)).ravel())
            vals.append(np.concatenate([K.ravel() for K in self._k_barra]))
        # Apoyos: columnas y muros
        self.kw = np.zeros(n)
        for c, k in zip(columnas, malla.nodo_columna):
            if k < 0:
                continue
            self.kw[k] += c.kw
            d = np.array([3 * k + 1, 3 * k + 2])
            filas.append(np.repeat(d, 2))
            cols.append(np.tile(d, 2))
            vals.append(np.asarray(c.kr, dtype=float).ravel())
        self._k_muro: List[np.ndarray] = []
        self.dofs_muro: List[np.ndarray] = []
        self._muros_ok: List[MuroFEM] = []
        con_barra = {k for b in malla.barras for k in b[:2]} | {k for k in malla.nodo_columna if k >= 0}
        arriba: Dict[int, int] = {}          # UZ de los nudos de arriba de los muros de arriba (compartido entre vecinos)
        for w, ks in zip(muros, malla.nodos_muro):
            if not ks:
                continue
            (dx, dy), L = malla.nodos[ks[-1]] - malla.nodos[ks[0]], math.dist(malla.nodos[ks[-1]], malla.nodos[ks[0]])
            unidas = (len(ks) > 2 or ks[0] in con_barra, len(ks) > 2 or ks[-1] in con_barra)
            Kw = k_muro_global(round(L, 9), w.altura, w.espesor, w.E, w.nu, w.mod_placa, w.arriba, dx / L, dy / L, unidas)
            d = 3 * np.repeat([ks[0], ks[-1]], 3) + np.tile([0, 1, 2], 2)
            if w.arriba:
                d = np.concatenate([d, [arriba.setdefault(k, self.nd + len(arriba)) for k in (ks[0], ks[-1])]])
            self._k_muro.append(Kw)
            self.dofs_muro.append(d)
            self._muros_ok.append(w)
            filas.append(np.repeat(d, len(d)))
            cols.append(np.tile(d, len(d)))
            vals.append(Kw.ravel())
        # Columna de arriba en la esquina de un muro de arriba: en ETABS comparten el nudo de arriba (libre en UZ), así que
        # su EA/L une la losa con ese UZ; en otro caso su extremo de arriba está libre y no trabaja axialmente
        for c, k in zip(columnas, malla.nodo_columna):
            if k >= 0 and c.kw_arriba > 0 and k in arriba:
                d = np.array([3 * k, arriba[k]])
                filas.append(np.repeat(d, 2))
                cols.append(np.tile(d, 2))
                vals.append(c.kw_arriba * np.array([1.0, -1.0, -1.0, 1.0]))
        self.nd += len(arriba)
        if malla.resortes:                   # nudos colgantes: resortes de borde de ETABS, los de los dos lados
            d, Ke = resortes_borde(malla, panos)
            filas.append(np.repeat(d, 9, axis=1).ravel())
            cols.append(np.tile(d, (1, 9)).ravel())
            vals.append(Ke.ravel())
        if not (self.kw > 0).any() and not any(not w.arriba and ks for w, ks in zip(muros, malla.nodos_muro)):
            raise ErrorModelo("El piso no tiene columnas ni muros que lo apoyen.")
        filas.append(3 * np.arange(n))
        cols.append(3 * np.arange(n))
        vals.append(self.kw)
        K = sp.coo_matrix((np.concatenate(vals), (np.concatenate(filas), np.concatenate(cols))), shape=(self.nd, self.nd)).tocsc()
        # Nudos atados exactos (sobre un muro o casi en un extremo del borde): u = T·u_libres
        self.T = restricciones(malla, self.nd)
        if self.T is not None:
            K = (self.T.T @ K @ self.T).tocsc()
        # GDL sin rigidez (giro de un nudo cuyos elementos usan todos un giro liberado, nudo sin nada): se fija
        sueltos = np.where(K.diagonal() <= 0)[0]
        if len(sueltos):
            K = K + sp.coo_matrix((np.ones(len(sueltos)), (sueltos, sueltos)), shape=K.shape).tocsc()
        try:
            # K es simétrica y definida positiva: orden de grado mínimo de A + Aᵀ y sin pivoteo de filas (2-3 veces más rápido)
            self._lu = spla.splu(K, permc_spec="MMD_AT_PLUS_A", diag_pivot_thresh=0.0, options={"SymmetricMode": True})
        except RuntimeError as e:
            raise ErrorModelo(f"El modelo del piso es inestable: {e}") from e
        self.K = K

    # Cargas ----------------------------------------------------------------------------------------------------------
    def casos(self, lineales: Sequence[CargaLineal] = ()) -> List[str]:
        cs = {c for p in self.panos for c, q in p.q.items() if q} | {c for v in self.vigas for c, q in v.q.items() if q}
        cs |= {c[0] for v in self.vigas for c in v.cargas}
        return sorted(cs | {c.caso for c in lineales})

    def cargas(self, caso: str, lineales: Sequence[CargaLineal] = ()) -> np.ndarray:
        """Fuerzas nodales del caso (GDL completos, antes de atar los colgantes)."""
        m = self.m
        f = np.zeros(self.nd)
        q = np.array([p.q.get(caso, 0.0) for p in self.panos])[m.pano_elem] if len(m.elems) else np.zeros(0)
        if q.any():
            area = (m.caja[:, 2] - m.caja[:, 0]) * (m.caja[:, 3] - m.caja[:, 1])
            np.add.at(f, 3 * m.elems.ravel(), np.repeat(-q * area / 4, 4))
        for (k1, k2, vi), fq, d in zip(m.barras, self._fq_barra, self.dofs_barra):
            w = self.vigas[vi].q.get(caso, 0.0)
            if w:
                f[d] += w * fq
        for c, d, fp in self._parciales:
            if c == caso:
                np.add.at(f, d, fp)
        for c in lineales:
            if c.caso == caso and c.w:
                self._tabique(f, c)
        return f

    def cargas_por_pano(self, caso: str, unidad: Sequence[int], lineales: Sequence[Tuple[CargaLineal, int]] = ()) -> np.ndarray:
        """(GDL, unidades): fuerzas nodales del caso separadas por paño de carga (``unidad``: el de cada paño). ``lineales``:
        tabiques con el paño de carga que los lleva."""
        m, u = self.m, np.asarray(unidad)
        F = np.zeros((self.nd, int(u.max()) + 1), order="F")
        q = np.array([p.q.get(caso, 0.0) for p in self.panos])[m.pano_elem]
        area = (m.caja[:, 2] - m.caja[:, 0]) * (m.caja[:, 3] - m.caja[:, 1])
        np.add.at(F, (3 * m.elems.ravel(), np.repeat(u[m.pano_elem], 4)), np.repeat(-q * area / 4, 4))
        for c, k in lineales:
            if c.caso == caso and c.w:
                self._tabique(F[:, k], c)
        return F

    def _tabique(self, f: np.ndarray, c: CargaLineal) -> None:
        """Tabique como en ETABS: una barra sin rigidez partida en los nudos de la malla que tiene encima; cada tramo pasa a
        sus nudos su fuerza de empotramiento (wL/2 y wL²/12). Lo que queda fuera de la losa va al nudo más cercano; un
        tabique oblicuo (ETABS lo malla con elementos no rectangulares), en trozos de 5 cm con las funciones de forma."""
        m = self.m
        L = math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1])
        if L < 1e-9:
            return
        seg = m.cargas_seg[(c.a, c.b)] if (c.a, c.b) in m.cargas_seg else ajustar(c.a, c.b, m.fijas, m.merge)
        if seg is None or (c.a, c.b) in m.fuera:          # fuera de la losa: no entra (el motor lo avisa)
            return
        a, b = seg
        ks = m.nudos_sobre(a, b) if abs(a[0] - b[0]) < TOL or abs(a[1] - b[1]) < TOL else []
        if len(ks) < 2:
            n = max(1, math.ceil(L / 0.05))
            for k in range(n):
                t = (k + 0.5) / n
                self._fuerza(f, c.a[0] + (c.b[0] - c.a[0]) * t, c.a[1] + (c.b[1] - c.a[1]) * t, c.w * L / n)
            return
        ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
        for k1, k2 in zip(ks, ks[1:]):
            dx, dy = m.nodos[k2] - m.nodos[k1]
            l = math.hypot(dx, dy)
            f[[3 * k1, 3 * k1 + 1, 3 * k1 + 2, 3 * k2, 3 * k2 + 1, 3 * k2 + 2]] += c.w * empotramiento(l, ux, uy)
        for k, extremo in ((ks[0], a), (ks[-1], b)):        # trozos sin losa debajo
            fuera = math.hypot(*(m.nodos[k] - np.asarray(extremo)))
            if fuera > TOL:
                f[3 * k] -= c.w * fuera

    def _fuerza(self, f: np.ndarray, x: float, y: float, P: float) -> None:
        """Fuerza P hacia abajo en (x, y), repartida a los nudos de su elemento con las funciones de forma bilineales."""
        m = self.m
        e = m.elemento_en(x, y)
        if e < 0:        # fuera de la losa (p. ej. sobre una viga de borde): al nudo más cercano de la malla
            k = int(np.argmin((m.nodos[:, 0] - x) ** 2 + (m.nodos[:, 1] - y) ** 2))
            f[3 * k] -= P
            return
        x0, y0, x1, y1 = m.caja[e]
        t, s = (x - x0) / (x1 - x0), (y - y0) / (y1 - y0)
        for k, peso in zip(m.elems[e], ((1 - t) * (1 - s), t * (1 - s), t * s, (1 - t) * s)):
            f[3 * k] -= P * peso

    # Solución --------------------------------------------------------------------------------------------------------
    def resolver(self, f: np.ndarray) -> np.ndarray:
        """Desplazamientos de todos los GDL (los colgantes, de sus bordes). ``f``: una carga o varias, por columnas."""
        T = self.T
        u = self._lu.solve(f if T is None else T.T @ f)
        if T is not None:
            u = T @ u
        if not np.all(np.isfinite(u)):
            raise ErrorModelo("El modelo del piso es inestable (sistema singular).")
        return u

    def w(self, u: np.ndarray) -> np.ndarray:
        """Desplazamiento vertical por nudo (m, hacia arriba)."""
        return u[0:3 * self.n:3]

    def reacciones(self, u: np.ndarray) -> np.ndarray:
        """Reacción vertical por nudo (tonf, hacia arriba) de columnas y muros."""
        r = -self.kw * self.w(u)
        for w, K, d in zip(self._muros_ok, self._k_muro, self.dofs_muro):
            if w.arriba:                 # con la columna de arriba suma cero sobre la losa: su extremo de arriba no tiene apoyo
                continue
            f = K @ u[d]
            r[d[[0, 3]] // 3] -= f[[0, 3]]
        return r

    def momentos(self, u: np.ndarray) -> np.ndarray:
        """(m, 4, 3): [Mxx, Myy, Mxy] en los 4 vértices de cada elemento (tonf·m/m; positivo = tracción inferior)."""
        ue = u[self.dofs_elem]
        out = np.zeros((len(ue), 4, 3))
        for es, clave in self._grupos:
            out[es] = np.einsum("ncd,ed->enc", momentos_rect(*clave), ue[es])
        return out

    def fuerzas_barras(self, u: np.ndarray) -> np.ndarray:
        """(nb, 6) fuerzas nodales K·u de cada barra (sin restar la carga repartida)."""
        return np.array([K @ u[d] for K, d in zip(self._k_barra, self.dofs_barra)]).reshape(-1, 6)

    def promedio_nodal(self, valores: np.ndarray) -> np.ndarray:
        """Promedio por nudo de un campo dado por elemento y vértice (m, 4): para dibujar contornos suaves."""
        suma = np.bincount(self.m.elems.ravel(), valores.ravel(), self.n)
        cuenta = np.bincount(self.m.elems.ravel(), None, self.n)
        return np.divide(suma, cuenta, out=np.zeros(self.n), where=cuenta > 0)

    def w_en(self, u: np.ndarray, x: float, y: float) -> float:
        """Desplazamiento vertical en un punto (interpolación bilineal en su elemento; m, hacia arriba)."""
        m = self.m
        e = m.elemento_en(x, y)
        if e < 0:
            return 0.0
        x0, y0, x1, y1 = m.caja[e]
        t, s = (x - x0) / (x1 - x0), (y - y0) / (y1 - y0)
        return float(sum(u[3 * k] * p for k, p in zip(m.elems[e], ((1 - t) * (1 - s), t * (1 - s), t * s, (1 - t) * s))))


@lru_cache(maxsize=8192)
def _barra(L: float, cx: float, cy: float, EI: float, GAs: float, GJ: float, art: Tuple[bool, bool], ra: float = 0.0,
           rb: float = 0.0) -> Tuple[np.ndarray, np.ndarray]:
    """Rigidez y cargas de una barra (casi todas se repiten: mismos tramos de la malla y la misma sección)."""
    return barra(L, cx, cy, EI, GAs, GJ, art, ra, rb)


RIGIDO = 1.0e4        # factor de EI y GAs de un tramo de barra que cae entero en una zona rígida

CN_BORDE = 199.8      # resorte del giro normal al borde, en unidades de EI·(1/L1 + 1/L2) (constante de ETABS)


def resortes_borde(malla: MallaLosa, panos: Sequence[PanoFEM]) -> Tuple[np.ndarray, np.ndarray]:
    """«Auto Edge Constraints» de ETABS: cada nudo colgante h, a cada lado del borde, unido al borde a-b del elemento
    opuesto con resortes sobre la diferencia Δ entre h y el borde deformado de la placa DKQ (w cúbica de Hermite con w
    y la pendiente tangencial de a y b, pendiente tangencial su derivada, normal lineal). La rigidez es la de una viga de
    dos tramos empotrados de h a a (L1) y de h a b (L2), con EI = E·W·h³/12 (W: ancho del elemento a-b normal al borde;
    h: peralte total de su sección, sin nervios ni modificadores):
    k_ww = 12EI(1/L1³ + 1/L2³), k_wt = 6EI(1/L2² − 1/L1²), k_tt = 4EI(1/L1 + 1/L2), k_nn = 199.8·EI(1/L1 + 1/L2).
    Deducido de la rigidez que ETABS 20.3 agrega en el borde (residuo K·u − f con cargas unitarias, exacto a 1e-7 con
    t, L, W, h, ν, E, modificadores, aligerados y bordes en X e Y; el manual no la da). Devuelve los GDL (n, 9) de
    [h, a, b] y las matrices (n, 9, 9)."""
    R = np.array(malla.resortes, dtype=np.int64)
    h, a, b, e = R.T
    pa, pb, ph = malla.nodos[a], malla.nodos[b], malla.nodos[h]
    L = np.hypot(*(pb - pa).T)
    cx, cy = ((pb - pa) / L[:, None]).T
    t = ((ph - pa) * (pb - pa)).sum(axis=1) / L ** 2
    caja = malla.caja[e]
    W = np.where(np.abs(cx) > 0.5, caja[:, 3] - caja[:, 1], caja[:, 2] - caja[:, 0])
    EI = np.array([p.rigidez_borde() for p in panos])[malla.pano_elem[e]] * W
    L1, L2 = t * L, (1 - t) * L
    k = np.zeros((len(R), 3, 3))                      # en (Δw, Δs_normal, Δs_tangencial)
    k[:, 0, 0] = 12 * EI * (1 / L1 ** 3 + 1 / L2 ** 3)
    k[:, 0, 2] = k[:, 2, 0] = 6 * EI * (1 / L2 ** 2 - 1 / L1 ** 2)
    k[:, 1, 1] = CN_BORDE * EI * (1 / L1 + 1 / L2)
    k[:, 2, 2] = 4 * EI * (1 / L1 + 1 / L2)
    # Δ = G·[w, sx, sy de h, a, b]; s_t = cx·sx + cy·sy, s_n = −cy·sx + cx·sy
    h1, h2, h3, h4 = 1 - 3 * t * t + 2 * t ** 3, t - 2 * t * t + t ** 3, 3 * t * t - 2 * t ** 3, -t * t + t ** 3
    d1, d2, d3, d4 = (6 * t * t - 6 * t) / L, 1 - 4 * t + 3 * t * t, (6 * t - 6 * t * t) / L, 3 * t * t - 2 * t
    z, u = np.zeros_like(t), np.ones_like(t)
    G = np.stack([np.stack([u, z, z, -h1, -h2 * L * cx, -h2 * L * cy, -h3, -h4 * L * cx, -h4 * L * cy], axis=1),
                  np.stack([z, -cy, cx, z, (1 - t) * cy, -(1 - t) * cx, z, t * cy, -t * cx], axis=1),
                  np.stack([z, cx, cy, -d1, -d2 * cx, -d2 * cy, -d3, -d4 * cx, -d4 * cy], axis=1)], axis=1)
    Ke = np.einsum("nri,nrs,nsj->nij", G, k, G)
    d = (3 * np.stack([h, a, b], axis=1)[:, :, None] + np.arange(3)).reshape(-1, 9)
    return d, Ke


def restricciones(malla: MallaLosa, nd: int) -> Optional[sp.csc_matrix]:
    """T (nd × libres) con u = T·u_libres. Cada nudo atado exacto (``malla.colgantes``) sobre un muro queda sobre ese
    borde deformado: w cúbica de Hermite con w y la pendiente tangencial de sus extremos, la pendiente tangencial su
    derivada y la normal lineal. El unido a un nudo (a = b, a 1 cm o menos) lo sigue como cuerpo rígido: sus giros, y
    w con ellos por la distancia. Si un extremo es a su vez atado, la cadena se resuelve exacta: (I − A)·u_c = B·u_libres."""
    if not malla.colgantes:
        return None
    filas: List[int] = []
    cols: List[int] = []
    vals: List[float] = []
    for h, a, b in malla.colgantes:
        pa, pb, ph = malla.nodos[a], malla.nodos[b], malla.nodos[h]
        if a == b:
            filas += [3 * h, 3 * h, 3 * h, 3 * h + 1, 3 * h + 2]
            cols += [3 * a, 3 * a + 1, 3 * a + 2, 3 * a + 1, 3 * a + 2]
            vals += [1.0, float(ph[0] - pa[0]), float(ph[1] - pa[1]), 1.0, 1.0]
            continue
        L = float(np.hypot(*(pb - pa)))
        cx, cy = (pb - pa) / L                         # tangente; normal (−cy, cx)
        t = float((ph - pa) @ (pb - pa)) / L ** 2
        # w(t) = h1·wa + h2·L·sa + h3·wb + h4·L·sb (s: pendiente tangencial = cx·sx + cy·sy); su derivada, d·
        h1, h2, h3, h4 = 1 - 3 * t * t + 2 * t ** 3, t - 2 * t * t + t ** 3, 3 * t * t - 2 * t ** 3, -t * t + t ** 3
        d1, d2, d3, d4 = (6 * t * t - 6 * t) / L, 1 - 4 * t + 3 * t * t, (6 * t - 6 * t * t) / L, 3 * t * t - 2 * t
        fila = {3 * h: {3 * a: h1, 3 * a + 1: h2 * L * cx, 3 * a + 2: h2 * L * cy, 3 * b: h3, 3 * b + 1: h4 * L * cx, 3 * b + 2: h4 * L * cy}}
        for comp, ct, cn in ((1, cx, -cy), (2, cy, cx)):       # sx = cx·s_t − cy·s_n ; sy = cy·s_t + cx·s_n
            fila[3 * h + comp] = {3 * a: ct * d1, 3 * b: ct * d3,
                                  3 * a + 1: ct * d2 * cx - cn * cy * (1 - t), 3 * a + 2: ct * d2 * cy + cn * cx * (1 - t),
                                  3 * b + 1: ct * d4 * cx - cn * cy * t, 3 * b + 2: ct * d4 * cy + cn * cx * t}
        for f, cs in fila.items():
            for c, v in cs.items():
                filas.append(f)
                cols.append(c)
                vals.append(v)
    A = sp.csr_matrix((vals, (filas, cols)), shape=(nd, nd))
    A.eliminate_zeros()
    dep = np.zeros(nd, dtype=bool)
    dep[np.unique(filas)] = True
    libres, dependientes = np.nonzero(~dep)[0], np.nonzero(dep)[0]
    Ad = A[dependientes]
    Add, Adl = Ad[:, dependientes].tocsr(), Ad[:, libres].tocsr()
    # (I − A)⁻¹ = I + A + A² + …: A es nilpotente (``_sin_ciclos``: ninguna cadena de colgantes se cierra)
    Tdep, P = Adl, Adl
    for _ in range(len(dependientes)):
        if Add.nnz == 0 or P.nnz == 0:
            break
        P = Add @ P
        P.eliminate_zeros()
        Tdep = Tdep + P
    else:
        Tdep = sp.csr_matrix(spla.spsolve((sp.identity(len(dependientes)) - Add).tocsc(), Adl.tocsc()))
    T = sp.vstack([sp.identity(len(libres), format="csr"), Tdep]).tocsr()
    return T[np.argsort(np.concatenate([libres, dependientes]))].tocsc()
