# -*- coding: utf-8 -*-
"""Verificaciones de zapatas (E.060) a partir de las fuerzas de sección del FEM o del modelo rígido.

Servicio (por combinación):
- Presión de contacto ≤ qadm (CM + CV) o ≤ 1.3·qadm con sismo (E.060 15.2.4); sismo de servicio 0.8·S (15.2.5).
- Área en contacto: 100 % en CM + CV; ≥ 80 % con sismo (NCh433 Of.96 Mod.2009, 7.2.1).
- Asentamiento elástico (Winkler) en CM + CV.
Últimas (E.060 9.2), φ de 9.3.2:
- d de cada dirección: la malla con mayor momento abajo, d = h − r − db/2, y la otra encima, d = h − r − db₁ − db/2
  (como la hoja ZAPATAS_E060); el punzonamiento usa el d promedio.
- Punzonamiento a d/2 de la cara (11.12.1.2; placas en L o T con su envolvente convexa): vc = mín{0.53(1 + 2/β), 0.27(αs·d/bo + 2), 1.06}·√f'c (11.12.2.1),
  sin factor de tamaño λs: la E.060 no lo tiene y el ACI 318-19 (13.2.6.2) lo toma igual a 1 en zapatas, como SAFE;
  αs = 40/30/20 según los lados de la sección crítica dentro de la zapata; con transferencia de momento
  vu = Vu/(bo·d) + γv·Mu·c/J, γv = 1 − 1/(1 + 2/3·√(b1/b2)) (11.12.6), con Vu y Mu (en el
  centroide de la sección crítica) del cuerpo libre dentro del perímetro: los de la columna más las cargas de otros elementos dentro de él, menos la reacción neta del suelo. En placas el término β lleva vc al valor de
  una dirección (FAQ del ACI: aplicable pero rara vez gobierna); en placas en L o T solo se verifica el corte.
- Corte en una dirección a d de la cara (11.1.3.1, 15.5): φVc = 0.85·0.53·√f'c·b·d.
- Flexión en las caras (15.4.2) y en todo el ancho entre columnas; As mín 0.0018·b·h; en zapatas rectangulares de
  una columna, la dirección corta lleva 2β/(β+1)·As para cumplir la franja central (15.4.4) con un solo espaciamiento.
  Malla superior solo cuando el momento negativo supera φMn del concreto simple, 0.65·1.33·√f'c·S (22.5.1).
- Aplastamiento en zapatas aisladas (10.17, 15.8.1.1): φBn = 0.70·0.85·f'c·A1·√(A2/A1), √(A2/A1) ≤ 2, A2 del tronco
  1V:2H dentro de la zapata.
- Las fuerzas de sección salen del cuerpo libre con todas las cargas (E.060 15.4.1): reacción del suelo hacia arriba y
  peso propio, relleno, piso y s/c hacia abajo, como SAFE.
"""
from __future__ import annotations

import math
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Protocol, Sequence, Tuple, Union

import numpy as np

from .armado import CUANTIA_CARA_TRACCION, as_flexion, as_minimo, db_cm, ld_gancho, ld_recto, parrilla
from .malla import RegionFEM, ZapataFEM, _area_en_caja, _en_poligono

PHI_V = 0.85
PHI_APLASTAMIENTO = 0.70            # E.060 9.3.2.4
FACTOR_SISMO_QADM = 1.3


def factor_qadm_sismo(cfg: Any) -> float:
    """Incremento de la presión admisible con sismo: 1.3 (E.060 15.2.4) salvo que la configuración lo quite."""
    return FACTOR_SISMO_QADM if getattr(cfg, "incremento_sismo", True) else 1.0
DB_REF = 0.019                      # m, Ø3/4" para estimar d antes de elegir la parrilla
Caja = Tuple[float, float, float, float]
Zona = Union[Caja, List[Tuple[float, float]]]


@dataclass
class ParamsDiseno:
    fc: float = 210.0
    fy: float = 4200.0
    rec: float = 0.075
    diametros: Sequence[str] = ('5/8"', '3/4"', '1"')
    paso_s: float = 0.025
    contacto_min_sismo: float = 0.80


def peralte_efectivo(h: float, p: ParamsDiseno) -> float:
    """d al centro de las dos capas de la parrilla (Ø3/4" de referencia): mallado del FEM y predimensionamiento."""
    return h - p.rec - DB_REF


def diametro_m(d: str) -> float:
    """Diámetro (m) de «3/4"»; el de referencia si no hay barra."""
    return db_cm(d) / 100 if d else DB_REF


class Cortes(Protocol):
    """``neto_en`` y ``momento_en``: la fuerza vertical neta dentro de una zona, caja o polígono convexo (reacción del suelo, pesos, relleno, s/c
    y las cargas de las demás columnas y placas) sin la del elemento ``rid`` que se verifica, que entra con su
    resultante (``fuerza_region``)."""
    def corte(self, eje: str, valor: float, rango: Tuple[float, float], lado: int) -> Tuple[float, float]: ...
    def neto_en(self, zona: Zona, rid: str) -> float: ...
    def momento_en(self, zona: Zona, xc: float, yc: float, rid: str) -> Tuple[float, float]: ...
    def fuerza_region(self, rid: str) -> List[float]: ...


# ---------------------------------------------------------------------------------------------------------------------
# Proveedores de fuerzas de sección

class CortesFEM:
    """Cortes de una zapata en una combinación resuelta por el FEM."""

    def __init__(self, sol, zi: int, fuerzas_region: Dict[str, List[float]]) -> None:  # type: ignore[no-untyped-def]
        self.s, self.zi, self.fr = sol, zi, fuerzas_region
        c = sol.comp
        placa = np.where(c.zapata_nodo == zi)[0]
        self.lx, self.ly = np.unique(np.round(c.nodos[placa, 0], 9)), np.unique(np.round(c.nodos[placa, 1], 9))
        # Con los maestros sobre la zapata: ahí está la carga de una columna (o de una placa con su resultante)
        x0, y0, x1, y1 = c.zapatas[zi].caja
        maestros = [k for k in c.maestro.values() if x0 - 1e-3 <= c.nodos[k, 0] <= x1 + 1e-3 and y0 - 1e-3 <= c.nodos[k, 1] <= y1 + 1e-3]
        self.sel = np.concatenate([placa, np.array(maestros, dtype=int)])
        self.xy = c.nodos[self.sel]
        self._externa = sol.externa[self.sel]           # reacción del suelo y todas las cargas
        self._pos = {int(k): i for i, k in enumerate(self.sel)}
        self._netas: Dict[str, np.ndarray] = {}
        self._pesos: Dict[str, np.ndarray] = {}

    def _neta(self, rid: str) -> np.ndarray:
        """Fuerza vertical externa por nodo sin la carga del elemento ``rid`` (va en ``fuerza_region``)."""
        if rid not in self._netas:
            n = self._externa.copy()
            for k, fz in zip(*self.s.fz_regiones.get(rid, ((), ()))):
                i = self._pos.get(int(k))
                if i is not None:
                    n[i] -= fz
            self._netas[rid] = n
        return self._netas[rid]

    def corte(self, eje: str, valor: float, rango: Tuple[float, float], lado: int) -> Tuple[float, float]:
        """En una línea de la malla, el corte de SAFE; entre dos líneas, interpolado (d de cada dirección)."""
        lineas = self.lx if eje == "x" else self.ly
        k = int(np.searchsorted(lineas, valor))
        if k < len(lineas) and abs(lineas[k] - valor) < 1e-6 or k == 0 or k >= len(lineas):
            return self.s.corte(eje, valor, rango, lado, self.zi)
        a, b = float(lineas[k - 1]), float(lineas[k])
        (Ma, Va), (Mb, Vb) = (self.s.corte(eje, v, rango, lado, self.zi) for v in (a, b))
        t = (valor - a) / (b - a)
        return Ma + (Mb - Ma) * t, Va + (Vb - Va) * t

    def _peso(self, zona: Zona) -> np.ndarray:
        clave = repr(zona)
        if clave not in self._pesos:
            self._pesos[clave] = _peso_area(self.xy, zona, self.lx, self.ly) if isinstance(zona, tuple) else _peso_poligono(self.xy, zona, self.lx, self.ly)
        return self._pesos[clave]

    def neto_en(self, zona: Zona, rid: str) -> float:
        return float((self._peso(zona) * self._neta(rid)).sum())

    def momento_en(self, zona: Zona, xc: float, yc: float, rid: str) -> Tuple[float, float]:
        """(Σ N·(x − xc), Σ N·(y − yc)) de la fuerza neta N dentro de la zona, con los pesos de ``neto_en``."""
        n = self._peso(zona) * self._neta(rid)
        return float((n * (self.xy[:, 0] - xc)).sum()), float((n * (self.xy[:, 1] - yc)).sum())

    def fuerza_region(self, rid: str) -> List[float]:
        return self.fr.get(rid, [0.0] * 6)


class CortesRigido:
    """Cuerpo libre con las presiones de la zapata rígida (celdas) y las cargas de columnas y placas."""

    def __init__(self, puntos: Sequence[Tuple[float, float]], q: Sequence[float], area_celda: float, q_abajo: float,
                 regiones: Sequence[RegionFEM], fuerzas_region: Dict[str, List[float]]) -> None:
        self.xy = np.asarray(puntos, dtype=float)
        self.F = (np.asarray(q, dtype=float) - q_abajo) * area_celda
        self.reg = [(r.cx, r.cy, fuerzas_region.get(r.id, [0.0] * 6)) for r in regiones]
        self.ids = [r.id for r in regiones]
        self.fr = fuerzas_region
        self._acum: Dict[int, Tuple[List[float], List[Tuple[float, float, float]]]] = {}

    def _acumuladas(self, ax: int) -> Tuple[List[float], List[Tuple[float, float, float]]]:
        """Coordenadas ordenadas y sumas acumuladas de F, F·s y M (el momento que flexiona ese corte: −My en x, Mx en y) de
        las celdas y de las cargas de columnas y placas: cada corte se resuelve sin recorrer las celdas."""
        if ax not in self._acum:
            s = np.concatenate([self.xy[:, ax], np.array([r[ax] for r in self.reg], dtype=float)])
            F = np.concatenate([self.F, np.array([r[2][2] for r in self.reg], dtype=float)])
            M = np.concatenate([np.zeros(len(self.F)), np.array([-r[2][4] if ax == 0 else r[2][3] for r in self.reg], dtype=float)])
            lin, i = np.unique(s, return_inverse=True)
            por = np.stack([np.bincount(i, w, len(lin)) for w in (F, F * s, M)], axis=1)
            self._acum[ax] = lin.tolist(), [(0.0, 0.0, 0.0)] + [tuple(v) for v in np.cumsum(por, axis=0).tolist()]
        return self._acum[ax]

    def corte(self, eje: str, valor: float, rango: Tuple[float, float], lado: int) -> Tuple[float, float]:
        """Cuerpo libre del lado ``lado``: M = lado·(Σ F·(s − valor) + Σ M) y V = −Σ F."""
        lin, ac = self._acumuladas(0 if eje == "x" else 1)
        tot = ac[-1]
        if lado > 0:
            a = ac[bisect_right(lin, valor)]
            F, Fs, M = tot[0] - a[0], tot[1] - a[1], tot[2] - a[2]
        else:
            F, Fs, M = ac[bisect_left(lin, valor)]
        return lado * (Fs - F * valor + M), -F

    def _en(self, zona: Zona, rid: str) -> Tuple[np.ndarray, np.ndarray]:
        """Celdas dentro de la zona con su fuerza, más las cargas de las demás columnas y placas dentro de ella."""
        x, y = self.xy[:, 0], self.xy[:, 1]
        if isinstance(zona, tuple):
            m = (x > zona[0]) & (x < zona[2]) & (y > zona[1]) & (y < zona[3])
            en = lambda cx, cy: zona[0] < cx < zona[2] and zona[1] < cy < zona[3]  # noqa: E731
        else:
            m = np.ones(len(x), dtype=bool)
            for (xa, ya), (xb, yb) in zip(zona, zona[1:] + zona[:1]):
                m &= (xb - xa) * (y - ya) - (yb - ya) * (x - xa) > 0
            en = lambda cx, cy: _en_poligono(cx, cy, zona, 0.0)  # noqa: E731
        otras = [(cx, cy, v[2]) for i, (cx, cy, v) in zip(self.ids, self.reg) if i != rid and en(cx, cy)]
        xy = np.concatenate([self.xy[m], np.array([(cx, cy) for cx, cy, _ in otras]).reshape(-1, 2)])
        return xy, np.concatenate([self.F[m], np.array([f for _, _, f in otras], dtype=float)])

    def neto_en(self, zona: Zona, rid: str) -> float:
        return float(self._en(zona, rid)[1].sum())

    def momento_en(self, zona: Zona, xc: float, yc: float, rid: str) -> Tuple[float, float]:
        xy, F = self._en(zona, rid)
        return float((F * (xy[:, 0] - xc)).sum()), float((F * (xy[:, 1] - yc)).sum())

    def fuerza_region(self, rid: str) -> List[float]:
        return self.fr.get(rid, [0.0] * 6)


def _tributaria(v: np.ndarray, lineas: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Franja de cada nodo: hasta la mitad de sus líneas vecinas."""
    medios = (lineas[1:] + lineas[:-1]) / 2
    lo, hi = np.concatenate([[lineas[0]], medios]), np.concatenate([medios, [lineas[-1]]])
    k = np.clip(np.searchsorted(lineas, np.round(v, 9)), 1, len(lineas) - 1)
    k = np.where(np.abs(lineas[k - 1] - v) <= np.abs(lineas[k] - v), k - 1, k)
    return lo[k], hi[k]


def _peso_poligono(xy: np.ndarray, pol: Sequence[Tuple[float, float]], lx: np.ndarray, ly: np.ndarray) -> np.ndarray:
    """``_peso_area`` para una sección crítica poligonal (columnas y placas en T o L, o giradas)."""
    (x0, x1), (y0, y1) = _tributaria(xy[:, 0], lx), _tributaria(xy[:, 1], ly)
    xs, ys = [p[0] for p in pol], [p[1] for p in pol]
    out = np.zeros(len(xy))
    for i in np.where((x1 > min(xs)) & (x0 < max(xs)) & (y1 > min(ys)) & (y0 < max(ys)))[0]:
        out[i] = _area_en_caja(pol, (x0[i], y0[i], x1[i], y1[i])) / max((x1[i] - x0[i]) * (y1[i] - y0[i]), 1e-12)
    return out


def _peso_area(xy: np.ndarray, caja: Caja, lx: np.ndarray, ly: np.ndarray) -> np.ndarray:
    """Fracción del área tributaria de cada nodo (hasta la mitad de sus vecinos) dentro de la caja; en una caja sobre
    líneas de la malla equivale a ½ en un borde y ¼ en una esquina, y entre líneas varía de forma continua. Un punto
    fuera de las líneas (el maestro de una región a menos de 1 cm de una) toma el de la línea más cercana."""
    def f(v: np.ndarray, lineas: np.ndarray, a: float, b: float) -> np.ndarray:
        if len(lineas) < 2:
            return ((v > a) & (v < b)).astype(float)
        l0, l1 = _tributaria(v, lineas)
        ancho = np.maximum(l1 - l0, 1e-12)
        return np.clip((np.minimum(l1, b) - np.maximum(l0, a)) / ancho, 0.0, 1.0)
    return f(xy[:, 0], lx, caja[0], caja[2]) * f(xy[:, 1], ly, caja[1], caja[3])


# ---------------------------------------------------------------------------------------------------------------------
# Punzonamiento

@dataclass
class Perimetro:
    caja: Caja            # rectángulo crítico recortado a la zapata
    lados: Dict[str, bool]  # x0, x1, y0, y1 → el lado existe (queda dentro de la zapata)
    bo: float
    alfa_s: int


def perimetro_critico(reg: Caja, zap: Caja, d: float) -> Perimetro:
    c = (reg[0] - d / 2, reg[1] - d / 2, reg[2] + d / 2, reg[3] + d / 2)
    t = 1e-6
    lados = {"x0": c[0] > zap[0] + t, "x1": c[2] < zap[2] - t, "y0": c[1] > zap[1] + t, "y1": c[3] < zap[3] - t}
    k = (max(c[0], zap[0]), max(c[1], zap[1]), min(c[2], zap[2]), min(c[3], zap[3]))
    bo = (lados["x0"] + lados["x1"]) * (k[3] - k[1]) + (lados["y0"] + lados["y1"]) * (k[2] - k[0])
    n = sum(lados.values())
    return Perimetro(k, lados, bo, 40 if n == 4 else 30 if n == 3 else 20)


def _esfuerzo_perimetro(lados: Sequence[Tuple[Tuple[float, float], Tuple[float, float]]], caja: Caja, d: float, Vu: float,
                        Mx: float, My: float, cx: float, cy: float) -> float:
    """Mayor esfuerzo vertical (tonf/m²) en los lados del perímetro crítico: v = Vu/(bo·d) + γv·Mu·c/J (E.060 11.12.6.2) con
    Mu alrededor del centroide de la sección crítica, como SAFE: si la columna no está centrada en ella (su nudo de ETABS
    fuera de su centro, o perímetro de borde o de esquina) Vu añade su excentricidad. ``Mx``, ``My`` llegan en (cx, cy)."""
    A = Sx = Sy = 0.0
    for (xa, ya), (xb, yb) in lados:
        L = math.hypot(xb - xa, yb - ya)
        A, Sx, Sy = A + L * d, Sx + L * d * (xa + xb) / 2, Sy + L * d * (ya + yb) / 2
    if A <= 0:
        return 0.0
    xg, yg = Sx / A, Sy / A
    Jx = Jy = Jxy = 0.0                                  # ∫x² dA y ∫y² dA (con el d³ de los lados paralelos) y ∫x·y dA
    for (xa, ya), (xb, yb) in lados:
        u, v, lx, ly = (xa + xb) / 2 - xg, (ya + yb) / 2 - yg, xb - xa, yb - ya
        L = math.hypot(lx, ly) or 1.0
        Jx += d * L * (u * u + lx * lx / 12) + d ** 3 / 12 * lx * lx / L
        Jy += d * L * (v * v + ly * ly / 12) + d ** 3 / 12 * ly * ly / L
        Jxy += d * L * (u * v + lx * ly / 12)
    b1, b2 = caja[2] - caja[0], caja[3] - caja[1]
    gx, gy = (1 - 1 / (1 + 2 / 3 * math.sqrt(p / q)) for p, q in ((b1, b2), (b2, b1)))
    mx, my = gx * (My + Vu * (cx - xg)), -gy * (Mx - Vu * (cy - yg))       # ∫v·x dA y ∫v·y dA
    det = Jx * Jy - Jxy * Jxy
    if det <= 1e-12 * Jx * Jy:
        return Vu / A
    a, b = (mx * Jy - my * Jxy) / det, (my * Jx - mx * Jxy) / det
    return Vu / A + max(a * (x - xg) + b * (y - yg) for lado in lados for x, y in lado)


def momentos_netos(reg: RegionFEM, zona: Zona, cortes: Cortes, v: Sequence[float]) -> Tuple[float, float]:
    """(Mx, My) que transfiere la sección crítica, por estática del cuerpo libre dentro de ella: los de la columna en su
    nudo menos los de la fuerza neta N (reacción del suelo y cargas, también las de otros elementos) dentro del
    perímetro, con los mismos pesos que Vu: Mx + Σ N·(y − yc) y My − Σ N·(x − xc) (una fuerza vertical F en (dx, dy) es
    Mx = F·dy, My = −F·dx)."""
    sx, sy = cortes.momento_en(zona, reg.cx, reg.cy, reg.id)
    return v[3] + sy, v[4] - sx


def _envolvente(pts: Sequence[Tuple[float, float]]) -> List[Tuple[float, float]]:
    """Envolvente convexa en sentido antihorario (cadena monótona)."""
    q = sorted(set((round(x, 6), round(y, 6)) for x, y in pts))
    if len(q) < 3:
        return q
    def giro(o: Tuple[float, float], a: Tuple[float, float], b: Tuple[float, float]) -> float:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    abajo: List[Tuple[float, float]] = []
    for v in q:
        while len(abajo) >= 2 and giro(abajo[-2], abajo[-1], v) <= 0:
            abajo.pop()
        abajo.append(v)
    arriba: List[Tuple[float, float]] = []
    for v in reversed(q):
        while len(arriba) >= 2 and giro(arriba[-2], arriba[-1], v) <= 0:
            arriba.pop()
        arriba.append(v)
    return abajo[:-1] + arriba[:-1]


def _desfasar(poli: Sequence[Tuple[float, float]], dist: float) -> List[Tuple[float, float]]:
    """Polígono convexo antihorario desplazado ``dist`` hacia afuera, con esquinas en arista viva."""
    n = len(poli)
    lineas = []
    for i in range(n):
        (x1, y1), (x2, y2) = poli[i], poli[(i + 1) % n]
        L = math.hypot(x2 - x1, y2 - y1) or 1.0
        nx, ny = (y2 - y1) / L, -(x2 - x1) / L               # normal exterior de un polígono antihorario
        lineas.append(((x1 + nx * dist, y1 + ny * dist), (x2 - x1, y2 - y1)))
    out = []
    for i in range(n):
        (p1, d1), (p2, d2) = lineas[i - 1], lineas[i]
        den = d1[0] * d2[1] - d1[1] * d2[0]
        if abs(den) < 1e-12:
            out.append(p2)
            continue
        t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / den
        out.append((p1[0] + t * d1[0], p1[1] + t * d1[1]))
    return out


def _recortar(poli: Sequence[Tuple[float, float]], caja: Caja) -> List[Tuple[float, float]]:
    """Polígono recortado al rectángulo de la zapata (Sutherland-Hodgman)."""
    out = list(poli)
    for k, lim, mayor in ((0, caja[0], True), (0, caja[2], False), (1, caja[1], True), (1, caja[3], False)):
        dentro = (lambda v, k=k, lim=lim, mayor=mayor: v[k] >= lim - 1e-9 if mayor else v[k] <= lim + 1e-9)  # noqa: E731
        nuevo: List[Tuple[float, float]] = []
        for i, v in enumerate(out):
            u = out[i - 1]
            if dentro(v) != dentro(u):
                t = (lim - u[k]) / (v[k] - u[k])
                nuevo.append((u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t))
            if dentro(v):
                nuevo.append(v)
        out = nuevo
        if not out:
            break
    return out


def _punzonamiento_poligonal(reg: RegionFEM, zap: Caja, d: float, cortes: Cortes, fc: float) -> Optional[Dict[str, object]]:
    """Columna o placa en L o T, o girada: perímetro crítico a d/2 de su envolvente convexa (el menor que la rodea: el
    contorno de SAFE, con diagonales en las esquinas entrantes), sin los tramos que salen de la zapata. Vu y Mu netos de
    lo que cae dentro del polígono; centroide y J de sus lados; γv y β con el rectángulo que lo encierra (ACI 318 R22.6.4
    y R22.6.5)."""
    hull = _envolvente([v for pz in reg.piezas for v in pz])
    if len(hull) < 3:
        return None
    critico = _desfasar(hull, d / 2)
    dentro = _recortar(critico, zap)
    if len(dentro) < 3:
        return None
    t = 1e-6
    al_borde = lambda a, b: any(abs(a[k] - lim) < t and abs(b[k] - lim) < t  # noqa: E731
                                for k, lim in ((0, zap[0]), (0, zap[2]), (1, zap[1]), (1, zap[3])))
    tramos = [(a, b) for a, b in zip(dentro, dentro[1:] + dentro[:1]) if not al_borde(a, b)]
    bo = sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in tramos)
    if bo <= 0:
        return None
    xs, ys = [v[0] for v in dentro], [v[1] for v in dentro]
    k = (min(xs), min(ys), max(xs), max(ys))
    lados = {"x0": k[0] > zap[0] + t, "x1": k[2] < zap[2] - t, "y0": k[1] > zap[1] + t, "y1": k[3] < zap[3] - t}
    n = sum(lados.values())
    per = Perimetro(k, lados, bo, 40 if n == 4 else 30 if n == 3 else 20)
    v = cortes.fuerza_region(reg.id)
    Vu = -v[2] - cortes.neto_en(dentro, reg.id)
    Mx, My = momentos_netos(reg, dentro, cortes, v)
    rc = reg.caja()
    a_, b_ = rc[2] - rc[0], rc[3] - rc[1]
    beta = max(a_, b_) / max(1e-6, min(a_, b_))
    raiz = math.sqrt(fc)
    vcs = [0.53 * (1 + 2 / beta) * raiz, 0.27 * (per.alfa_s * d / bo + 2) * raiz, 1.06 * raiz]
    vc = min(vcs) * 10
    vu_v = max(Vu, 0.0) / (bo * d)
    vu = _esfuerzo_perimetro(tramos, k, d, max(Vu, 0.0), Mx, My, reg.cx, reg.cy)
    return {"vu": vu / 10, "phi_vc": PHI_V * vc / 10, "dc": vu / (PHI_V * vc), "Vu": Vu, "bo": bo, "alfa_s": per.alfa_s,
            "caja": list(k), "poligono": [[round(x, 4), round(y, 4)] for x, y in dentro], "beta": beta, "d": d,
            "vc": vcs, "vu_v": vu_v / 10, "vu_m": (vu - vu_v) / 10}


def _recta(reg: RegionFEM) -> bool:
    """Un solo rectángulo paralelo a los ejes: su caja es su sección."""
    k = reg.caja()
    return len(reg.piezas) == 1 and area_poligono(reg.piezas[0]) > 0.999 * (k[2] - k[0]) * (k[3] - k[1])


def area_poligono(p: Sequence[Tuple[float, float]]) -> float:
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(p, list(p[1:]) + [p[0]]))) / 2


def punzonamiento(reg: RegionFEM, zap: Caja, d: float, cortes: Cortes, fc: float) -> Optional[Dict[str, float]]:
    """D/C de punzonamiento de una columna o placa (en L o T, o girada, con su envolvente convexa)."""
    if not _recta(reg):
        return _punzonamiento_poligonal(reg, zap, d, cortes, fc)  # type: ignore[return-value]
    rc = reg.caja()
    p = perimetro_critico(rc, zap, d)
    if p.bo <= 0:
        return None
    v = cortes.fuerza_region(reg.id)
    Vu = -v[2] - cortes.neto_en(p.caja, reg.id)
    Mx, My = momentos_netos(reg, p.caja, cortes, v)
    a, b = rc[2] - rc[0], rc[3] - rc[1]
    beta = max(a, b) / max(1e-6, min(a, b))
    raiz = math.sqrt(fc)
    vcs = [0.53 * (1 + 2 / beta) * raiz, 0.27 * (p.alfa_s * d / p.bo + 2) * raiz, 1.06 * raiz]             # kgf/cm²
    vc = min(vcs) * 10                                                                                   # tonf/m²
    vu_v = max(Vu, 0.0) / (p.bo * d)
    x0, y0, x1, y1 = p.caja
    tramos = [t for n, t in (("x0", ((x0, y0), (x0, y1))), ("x1", ((x1, y0), (x1, y1))), ("y0", ((x0, y0), (x1, y0))),
                             ("y1", ((x0, y1), (x1, y1)))) if p.lados[n]]
    vu = _esfuerzo_perimetro(tramos, p.caja, d, max(Vu, 0.0), Mx, My, reg.cx, reg.cy)
    return {"vu": vu / 10, "phi_vc": PHI_V * vc / 10, "dc": vu / (PHI_V * vc), "Vu": Vu, "bo": p.bo, "alfa_s": p.alfa_s,
            "caja": list(p.caja), "beta": beta, "d": d,
            "vc": vcs, "vu_v": vu_v / 10, "vu_m": (vu - vu_v) / 10}


# ---------------------------------------------------------------------------------------------------------------------
# Diseño de una zapata (últimas)

@dataclass
class Gobierna:
    valor: float = 0.0
    dc: float = 0.0
    combo: str = ""
    extra: Dict[str, float] = field(default_factory=dict)


def _lineas_flexion(lineas: Sequence[float], lo: float, hi: float, regiones: Sequence[Caja], ax: int,
                    caja_z: Caja) -> List[float]:
    """Líneas de la zapata fuera del interior de las huellas (las caras se incluyen)."""
    ot = 1 - ax
    out = []
    for v in lineas:
        if not (lo + 1e-6 < v < hi - 1e-6):
            continue
        dentro = any(r[ax] + 1e-6 < v < r[ax + 2] - 1e-6 and r[ot] < caja_z[ot + 2] and r[ot + 2] > caja_z[ot] for r in regiones)
        if not dentro:
            out.append(v)
    return out


def peraltes(h: float, p: ParamsDiseno, inferior: str, db_x: float = DB_REF, db_y: float = DB_REF) -> Dict[str, float]:
    """d de cada dirección: la malla de ``inferior`` va abajo (d = h − r − db/2), la otra encima (h − r − db_inf − db/2)."""
    db = {"x": db_x, "y": db_y}
    otra = "y" if inferior == "x" else "x"
    return {inferior: h - p.rec - db[inferior] / 2, otra: h - p.rec - db[inferior] - db[otra] / 2}


def aplastamiento(reg: RegionFEM, zap: Caja, h: float, cortes: Dict[str, Cortes], fc: float) -> Optional[Dict[str, object]]:
    """Aplastamiento de la columna sobre la zapata (E.060 10.17, 15.8.1.1): φBn = φ·0.85·f'c·A1·√(A2/A1) ≤ 2·φ·0.85·f'c·A1,
    φ = 0.70; A2 = base del tronco de pirámide 1V:2H concéntrico con A1, dentro de la zapata."""
    if reg.tipo != "columna":
        return None
    c = reg.caja()
    e = max(0.0, min(2 * h, c[0] - zap[0], zap[2] - c[2], c[1] - zap[1], zap[3] - c[3]))
    A1 = sum(area_poligono(p) for p in reg.piezas)                       # la de la sección: en una T o L, no la de su caja
    hull = _envolvente([v for p in reg.piezas for v in p])
    A2 = area_poligono(_desfasar(hull, e)) * A1 / area_poligono(hull)
    phi_bn = PHI_APLASTAMIENTO * 0.85 * fc * 10 * A1 * min(math.sqrt(A2 / A1), 2.0)       # tonf
    g = Gobierna()
    for nom, ct in cortes.items():
        Pu = -ct.fuerza_region(reg.id)[2]
        if Pu / phi_bn > g.dc:
            g = Gobierna(Pu, Pu / phi_bn, nom)
    return {"Pu": g.valor, "phi_bn": phi_bn, "dc": g.dc, "combo": g.combo, "A1": A1, "A2": A2}


def disenar_zapata(z: ZapataFEM, regiones: Sequence[RegionFEM], cortes_ultimas: Dict[str, Cortes],
                   lineas_x: Sequence[float], lineas_y: Sequence[float], p: ParamsDiseno) -> Dict[str, object]:
    """Flexión, punzonamiento, corte y aplastamiento de una zapata con las combinaciones últimas.

    La malla de la dirección con mayor momento va abajo y cada dirección usa su d (como la hoja ZAPATAS_E060); el
    punzonamiento usa el d promedio."""
    cz = z.caja
    cajas = [r.caja() for r in regiones]
    raiz = math.sqrt(p.fc)
    out: Dict[str, object] = {}
    # Momentos de cada dirección (no dependen de d)
    lx, ly = cz[2] - cz[0], cz[3] - cz[1]
    momentos: Dict[str, Tuple[Gobierna, Gobierna, List[Tuple[float, float, float]]]] = {}
    for eje, ax, lineas in (("x", 0, lineas_x), ("y", 1, lineas_y)):
        ot = 1 - ax
        pos, neg = Gobierna(), Gobierna(valor=0.0)
        diag: List[Tuple[float, float, float]] = []      # (posición, M+ máx, M− mín) por línea
        for v in _lineas_flexion(lineas, cz[ax], cz[ax + 2], cajas, ax, cz):
            mmax, mmin = -math.inf, math.inf
            for nom, ct in cortes_ultimas.items():
                # M es el mismo de los dos lados; en la cara de una columna o placa el corte toma el volado (FEM)
                M, _ = ct.corte(eje, v, (cz[ot], cz[ot + 2]), +1)
                if M > pos.valor:
                    pos = Gobierna(M, 0, nom, {"x": v})
                if M < neg.valor:
                    neg = Gobierna(M, 0, nom, {"x": v})
                mmax, mmin = max(mmax, M), min(mmin, M)
            diag.append((v, mmax, mmin))
        # Cara de un elemento cuya línea cruza a otro (columna junto a un muro largo): ahí no hay sección de ancho completo;
        # se toma cada lado libre, con su momento por metro llevado a todo el ancho
        for i, rc in enumerate(cajas):
            for v in (rc[ax], rc[ax + 2]):
                cruza = sorted((o[ot], o[ot + 2]) for j, o in enumerate(cajas) if j != i and o[ax] + 1e-6 < v < o[ax + 2] - 1e-6)
                if not cruza or not cz[ax] + 1e-6 < v < cz[ax + 2] - 1e-6:
                    continue
                bordes = [cz[ot]] + [q for par in cruza for q in par] + [cz[ot + 2]]
                for a, b in zip(bordes[::2], bordes[1::2]):
                    if b - a < 0.10 or rc[ot + 2] <= a or rc[ot] >= b:
                        continue
                    for nom, ct in cortes_ultimas.items():
                        M = ct.corte(eje, v, (a, b), +1)[0] * (cz[ot + 2] - cz[ot]) / (b - a)
                        if M > pos.valor:
                            pos = Gobierna(M, 0, nom, {"x": v})
                        if M < neg.valor:
                            neg = Gobierna(M, 0, nom, {"x": v})
        momentos[eje] = (pos, neg, diag)
    # Abajo la malla con mayor momento por metro
    inferior = "x" if momentos["x"][0].valor / ly >= momentos["y"][0].valor / lx else "y"
    una_columna = len(regiones) == 1
    flex: Dict[str, Dict[str, object]] = {}
    dd = peraltes(z.h, p, inferior)
    for _ in range(2):                                   # 2.ª pasada con los diámetros elegidos
        for eje, ax in (("x", 0), ("y", 1)):
            ot = 1 - ax
            ancho = cz[ot + 2] - cz[ot]
            pos, neg, diag = momentos[eje]
            d = dd[eje]
            as_min = as_minimo(ancho, z.h)
            as_inf = as_flexion(pos.valor, ancho, d, p.fc, p.fy)
            factor = 1.0
            corto = (eje == "x" and lx < ly) or (eje == "y" and ly < lx)
            if una_columna and corto:
                beta = max(lx, ly) / min(lx, ly)
                factor = 2 * beta / (beta + 1)
            res: Dict[str, object] = {"mu_pos": pos.valor, "combo_pos": pos.combo, "seccion_pos": pos.extra.get("x"),
                                      "mu_neg": neg.valor, "combo_neg": neg.combo, "seccion_neg": neg.extra.get("x"),
                                      "as_min": as_min, "ancho": ancho, "diagrama": diag, "franja": factor, "d": d,
                                      "capa": 1 if eje == inferior else 2}
            if as_inf is None:
                res.update({"as_inf": None, "armado_inf": None, "dc": math.inf})
            else:
                req = max(as_inf * factor, as_min)
                arm = parrilla(req, ancho, z.h, p.diametros, p.paso_s)
                res.update({"as_inf": as_inf, "as_req_inf": req, "armado_inf": arm.texto if arm else None,
                            "as_col_inf": arm.as_colocado if arm else None,
                            "dc": (as_inf * factor) / arm.as_colocado if arm else math.inf,
                            "diametro_inf": arm.diametro if arm else None, "s_inf": arm.s if arm else None})
            # Malla superior solo si el concreto simple no resiste el momento negativo (E.060 22.5.1: φ = 0.65)
            phi_mn_simple = 0.65 * 1.33 * raiz * 10 * ancho * z.h ** 2 / 6
            res["phi_mn_simple"] = phi_mn_simple
            as_sup = as_flexion(neg.valor, ancho, d, p.fc, p.fy) if -neg.valor > phi_mn_simple else 0.0
            if as_sup is None:
                res.update({"as_sup": None, "armado_sup": None, "dc": math.inf})
            elif as_sup > 1e-6:
                # 10.5.4: la cara en tracción con 0.0012·b·h; la inferior ya lleva 0.0018·b·h, así que la suma cumple 9.7.2
                req = max(as_sup, as_minimo(ancho, z.h, CUANTIA_CARA_TRACCION))
                arm = parrilla(req, ancho, z.h, p.diametros, p.paso_s)
                res.update({"as_sup": as_sup, "armado_sup": arm.texto if arm else None,
                            "diametro_sup": arm.diametro if arm else None, "s_sup": arm.s if arm else None})
                if arm is None:
                    res["dc"] = math.inf
            else:
                res.update({"as_sup": 0.0, "armado_sup": None})
            # Desarrollo de la parrilla inferior desde la cara (volado más corto)
            dn = res.get("diametro_inf")
            if dn:
                volados = [min(rc[ax] - cz[ax], cz[ax + 2] - rc[ax + 2]) for rc in cajas] or [0.0]
                disp = max(0.0, min(volados)) - p.rec
                ld, ldg = ld_recto(str(dn), p.fc, p.fy), ld_gancho(str(dn), p.fc, p.fy, p.rec)
                res.update({"ld": ld, "ldg": ldg, "ldg_07": ldg < ld_gancho(str(dn), p.fc, p.fy) - 1e-9, "ld_disponible": disp, "gancho": disp < ld, "anclaje_ok": disp >= ldg - 1e-9})
            flex[eje] = res
        db = {e: diametro_m(str(flex[e].get("diametro_inf") or "")) for e in ("x", "y")}
        dd = peraltes(z.h, p, inferior, db["x"], db["y"])
    out["flexion"] = flex
    out.update({"d_x": dd["x"], "d_y": dd["y"], "malla_inferior": inferior})
    d = (dd["x"] + dd["y"]) / 2
    out["d"] = d
    # Punzonamiento por elemento (d promedio)
    punz: Dict[str, Dict[str, float]] = {}
    for r in regiones:
        mejor: Optional[Dict[str, float]] = None
        for nom, ct in cortes_ultimas.items():
            res_p = punzonamiento(r, cz, d, ct, p.fc)
            if res_p and (mejor is None or res_p["dc"] > mejor["dc"]):
                mejor = {**res_p, "combo": nom}  # type: ignore[dict-item]
        if mejor:
            punz[r.id] = mejor
    out["punzonamiento"] = punz
    # Corte en una dirección a d de las caras (el d de cada dirección)
    corte: Dict[str, Dict[str, object]] = {}
    for eje, ax in (("x", 0), ("y", 1)):
        ot = 1 - ax
        ancho = cz[ot + 2] - cz[ot]
        de = dd[eje]
        phi_vc = PHI_V * 0.53 * raiz * 10 * ancho * de
        g = Gobierna()
        for rc in cajas:
            for v, lado in ((rc[ax] - de, -1), (rc[ax + 2] + de, +1)):
                # La línea no puede atravesar otra huella: su corte pasa por el elemento, no por la zapata
                if not (cz[ax] + 1e-6 < v < cz[ax + 2] - 1e-6) or any(o[ax] + 1e-6 < v < o[ax + 2] - 1e-6 for o in cajas if o is not rc):
                    continue
                for nom, ct in cortes_ultimas.items():
                    _, V = ct.corte(eje, v, (cz[ot], cz[ot + 2]), lado)
                    if abs(V) / phi_vc > g.dc:
                        g = Gobierna(abs(V), abs(V) / phi_vc, nom, {"x": v})
        corte[eje] = {"vu": g.valor, "phi_vn": phi_vc, "dc": g.dc, "combo": g.combo, "seccion": g.extra.get("x"), "d": de}
    out["corte"] = corte
    # Aplastamiento: solo zapatas aisladas (una columna)
    if una_columna:
        ap = aplastamiento(regiones[0], cz, z.h, cortes_ultimas, p.fc)
        if ap:
            out["aplastamiento"] = ap
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Resumen y fallas

def resumen_zapata(z: ZapataFEM, tipo: str, servicio: Dict[str, object], diseno: Dict[str, object],
                   qadm: float, p: ParamsDiseno) -> Dict[str, object]:
    """Une servicio y diseño en el formato del resultado; D/C gobernante y fallas con su valor, límite y cláusula."""
    fallas: List[str] = []
    pr = servicio["presion"]  # type: ignore[index]
    if pr["dc"] > 1 + 1e-6:  # type: ignore[index]
        fallas.append(f"Presión {pr['max']:.2f} > {pr['admisible']:.2f} kgf/cm² en {pr['combo']} (E.060 15.2.4)")  # type: ignore[index]
    ct = servicio["contacto"]  # type: ignore[index]
    if ct["dc"] > 1 + 1e-6:  # type: ignore[index]
        fallas.append(f"Contacto {ct['min'] * 100:.0f} % < {ct['requerido'] * 100:.0f} % en {ct['combo']}"  # type: ignore[index]
                      + (" (NCh433 7.2.1)" if ct["requerido"] < 1 else " (sin levantamiento con CM + CV)"))  # type: ignore[index]
    for rid, pz in (diseno.get("punzonamiento") or {}).items():  # type: ignore[union-attr]
        if pz["dc"] > 1 + 1e-6:
            fallas.append(f"Punzonamiento {rid}: vu {pz['vu']:.2f} > φvc {pz['phi_vc']:.2f} kgf/cm² en {pz['combo']} (E.060 11.12)")
    for eje, cv in (diseno.get("corte") or {}).items():  # type: ignore[union-attr]
        if cv["dc"] > 1 + 1e-6:
            fallas.append(f"Corte {eje.upper()}: Vu {cv['vu']:.1f} > φVc {cv['phi_vn']:.1f} t en {cv['combo']} (E.060 11.3)")
    for eje, fx in (diseno.get("flexion") or {}).items():  # type: ignore[union-attr]
        if fx.get("as_inf") is None or (fx.get("mu_neg", 0) < 0 and fx.get("as_sup") is None):
            fallas.append(f"Flexión {eje.upper()}: la sección no alcanza con h = {z.h:.2f} m (E.060 10.2)")
        elif fx.get("armado_inf") is None:
            fallas.append(f"Flexión {eje.upper()}: As {fx['as_req_inf']:.1f} cm² no cabe con s ≥ 10 cm")
        if fx.get("anclaje_ok") is False:
            fallas.append(f"Anclaje {eje.upper()}: {fx['ld_disponible']:.2f} m disponibles < ldg {fx['ldg']:.2f} m del gancho (E.060 12.5)")
    ap = diseno.get("aplastamiento")
    if ap and ap["dc"] > 1 + 1e-6:  # type: ignore[index]
        fallas.append(f"Aplastamiento: Pu {ap['Pu']:.1f} > φBn {ap['phi_bn']:.1f} t en {ap['combo']} (E.060 10.17)")  # type: ignore[index]
    dcs = [pr["dc"], ct["dc"]] + ([ap["dc"]] if ap else [])  # type: ignore[index]
    dcs += [x["dc"] for x in (diseno.get("punzonamiento") or {}).values()]  # type: ignore[union-attr]
    dcs += [x["dc"] for x in (diseno.get("corte") or {}).values()]  # type: ignore[union-attr]
    dcs += [min(9.99, x["dc"]) for x in (diseno.get("flexion") or {}).values()]  # type: ignore[union-attr]
    x0, y0, x1, y1 = z.caja
    return {"id": z.id, "tipo": tipo, "lx": round(x1 - x0, 3), "ly": round(y1 - y0, 3), "h": z.h, **servicio, **diseno,
            "dc": max(dcs), "estado": "falla" if fallas else "ok", "fallas": fallas}
