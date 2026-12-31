"""Momento-curvatura de la sección del muro para una carga axial, con el procedimiento de «Show Moment Curvature Curve»
del Section Designer de SAP2000 v24 (ayuda del SD y nota técnica S-TN-MAT-001; verificado con 30 tablas suyas de muros
rectangulares, L, T y C: tests/datos/).

- Materiales (materiales.py): concreto de Mander continuo sobre el área neta (se descuenta el área de las barras) y
  acero «Simple» poligonal; secciones planas; sin tracción en el concreto.
- Puntos: n curvaturas (20 en SAP) φk = φmáx·(k² + 3k)/((n − 1)² + 3(n − 1)), k = 0 … n − 1. Sin dato, φmáx = εsu/db,
  db = mayor distancia de una barra al centroide en la dirección de la flexión.
- Equilibrio: para cada φ se mueve el eje neutro hasta que ΣF = P. Pasado el pico del concreto puede haber varios; se
  busca como SAP, desde el punto anterior (`_equilibrio`).
- Lecturas: como al mover el punto sobre la gráfica de SAP, por interpolación lineal entre dos puntos de la tabla:
  εc = 0.003, «Phi-Conc» (εc = εu), «Phi-Steel» (εs = εsu) y la primera fluencia (εs = εy).
- «Neutral Axis» de SAP: posición del eje neutro medida desde el centroide (+ hacia la fibra comprimida) = ext − c.
- c = 0.003/φ con εc = 0.003 es el que se compara con el límite de la E.060 21.9.7.4 (c ≥ lm / (600·δu/hm)).

`eje_neutro` resuelve aparte el punto exacto con εc fijo (sin la discretización de SAP): con más puntos, SAP tiende a él.

Ángulo θ como en SAP (θ = 0 → +M3, comprime +2; θ = 90 → +M2, comprime +3). P con COMPRESIÓN POSITIVA (tonf).
Salida: φ en 1/m, M en tonf·m, c en cm, eje neutro en m, fuerzas en tonf.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
from scipy.optimize import brentq

from .materiales import MaterialesMuro
from .seccion import SeccionMuro

KG_T = 1e-3
KGCM_TM = 1e-5
N_PUNTOS_SAP = 20           # «No. of Points» por defecto del SD
EC_BORDE = 0.003            # deformación del concreto con que se lee c (E.060 21.9.7.4)
TOL_EPS0 = 2.5e-4           # si el equilibrio está a menos de esto de la deformación anterior del centroide, es ese
PASO_EPS0 = 1e-4            # primer paso de la búsqueda desde el eje neutro anterior (deformación); se duplica


@dataclass
class PuntoMC:
    phi: float          # 1/cm
    M: float            # kgf·cm (momento en la dirección del ángulo, + si comprime la fibra extrema)
    M2: float
    M3: float
    c: float            # cm, de la fibra extrema comprimida al eje neutro
    ec: float           # deformación de la fibra extrema comprimida (compresión +)
    es: float           # deformación de la barra más traccionada (tracción +)
    eps0: float         # deformación en el centroide (compresión +)
    na: float = 0.0     # cm, eje neutro desde el centroide («Neutral Axis» de SAP)
    Cc: float = 0.0     # kgf, compresión del concreto (área neta)
    Cs: float = 0.0     # kgf, compresión del acero
    Ts: float = 0.0     # kgf, tracción del acero


@dataclass
class ResultadoMC:
    P: float                        # tonf (comp +)
    theta: float
    puntos: List[PuntoMC] = field(default_factory=list)
    fin: str = ""
    punto_003: Optional[PuntoMC] = None
    fluencia: Optional[PuntoMC] = None
    falla_concreto: Optional[PuntoMC] = None     # fibra extrema en εu (Phi-Conc de SAP)
    falla_acero: Optional[PuntoMC] = None        # primera barra en εsu (Phi-Steel de SAP)
    c_directo: Optional[float] = None            # cm, c con εc = 0.003 resuelto sin la tabla (lo que da SAP con más puntos)

    def to_dict(self) -> Dict[str, Any]:
        def pt(p: Optional[PuntoMC]) -> Optional[Dict[str, float]]:
            if p is None:
                return None
            return {"phi": round(p.phi * 100.0, 7), "M": round(p.M * KGCM_TM, 3), "M2": round(p.M2 * KGCM_TM, 3),
                    "M3": round(p.M3 * KGCM_TM, 3), "c": round(p.c, 2), "ec": round(p.ec, 7), "es": round(p.es, 7),
                    "na": round(p.na / 100.0, 4), "Cc": round(p.Cc * KG_T, 3), "Cs": round(p.Cs * KG_T, 3),
                    "Ts": round(p.Ts * KG_T, 3)}
        mmax = max(self.puntos, key=lambda p: p.M) if self.puntos else None
        return {"P": self.P, "theta": self.theta, "fin": self.fin, "n": len(self.puntos),
                "puntos": [pt(p) for p in self.puntos], "punto_003": pt(self.punto_003),
                "fluencia": pt(self.fluencia), "maximo": pt(mmax),
                "falla_concreto": pt(self.falla_concreto), "falla_acero": pt(self.falla_acero),
                "c_directo": round(self.c_directo, 2) if self.c_directo else None}


class MomentoCurvatura:
    def __init__(self, sec: SeccionMuro, mat: MaterialesMuro, h_fibra: float | None = None,
                 descontar_desplazado: bool = True) -> None:
        self.sec, self.mat = sec, mat
        self.fx, self.fy_, self.fa = sec.fibras(h_fibra)
        self.bx, self.by, self.bA = sec.arrays_barras()
        self.desc = descontar_desplazado
        self._verts = np.vstack([np.array(pg, dtype=float) for pg in sec.poligonos])

    # ------------------------------------------------------------ fuerzas
    def _direccion(self, theta_deg: float) -> Tuple[np.ndarray, float, float, float]:
        """(u, θ rad, ext, h): dirección de la flexión, distancia del centroide a la fibra comprimida y peralte (cm)."""
        th = math.radians(theta_deg)
        u = np.array([math.cos(th), math.sin(th)])
        proj = self._verts @ u
        return u, th, float(proj.max()), float(proj.max() - proj.min())

    def _fuerzas(self, u: np.ndarray, eps0: float, phi: float) -> Tuple[float, float, float, np.ndarray]:
        N, M2, M3, eb, _ = self._partes(u, eps0, phi)
        return N, M2, M3, eb

    def _axial(self, u: np.ndarray, phi: float) -> Callable[[float], float]:
        """N (kgf) en función de ε0, para buscar el equilibrio: la suma de ``_partes`` sin momentos ni desglose."""
        dc, db = phi * (self.fx * u[0] + self.fy_ * u[1]), phi * (self.bx * u[0] + self.by * u[1])

        def N(eps0: float) -> float:
            eb = eps0 + db
            Fs = self.mat.acero.esfuerzo(eb) * self.bA
            Fd = self.mat.concreto.esfuerzo(eb) * self.bA if self.desc else np.zeros_like(Fs)
            return float((self.mat.concreto.esfuerzo(eps0 + dc) * self.fa).sum() + (Fs - Fd).sum())
        return N

    def _partes(self, u: np.ndarray, eps0: float, phi: float) -> Tuple[float, float, float, np.ndarray, Tuple[float, float, float]]:
        """N, M2, M3 (kgf, kgf·cm, respecto del centroide), deformación de las barras y (Cc neta, Cs, Ts)."""
        ec = eps0 + phi * (self.fx * u[0] + self.fy_ * u[1])
        Fc = self.mat.concreto.esfuerzo(ec) * self.fa
        eb = eps0 + phi * (self.bx * u[0] + self.by * u[1])
        Fs = self.mat.acero.esfuerzo(eb) * self.bA          # curva simétrica: compresión + con ε de compresión +
        Fd = self.mat.concreto.esfuerzo(eb) * self.bA if self.desc else np.zeros_like(Fs)   # concreto desplazado
        Fb = Fs - Fd
        N = float(Fc.sum() + Fb.sum())
        M3 = float(Fc @ self.fx + Fb @ self.bx)
        M2 = float(Fc @ self.fy_ + Fb @ self.by)
        partes = (float(Fc.sum() - Fd.sum()), float(Fs[Fs > 0].sum()), float(-Fs[Fs < 0].sum()))
        return N, M2, M3, eb, partes

    def _axiales(self, u: np.ndarray, eps0: np.ndarray, phi: float) -> np.ndarray:
        """N (kgf) para varias deformaciones del centroide a la vez."""
        e0 = np.asarray(eps0, dtype=float)[:, None]
        ec = e0 + phi * (self.fx * u[0] + self.fy_ * u[1])[None, :]
        N = self.mat.concreto.esfuerzo(ec) @ self.fa
        if len(self.bA):
            eb = e0 + phi * (self.bx * u[0] + self.by * u[1])[None, :]
            sb = self.mat.acero.esfuerzo(eb)
            if self.desc:
                sb = sb - self.mat.concreto.esfuerzo(eb)
            N = N + sb @ self.bA
        return N

    def _equilibrio(self, u: np.ndarray, phi: float, P: float, prev: Optional[Tuple[float, float]]) -> Optional[float]:
        """ε0 (deformación del centroide) tal que N = P (kgf). `prev` = (φ, ε0) del punto anterior de la tabla.

        Cuando el concreto extremo se aplasta o se rompen barras, N(ε0) deja de ser monótona y puede haber varios
        equilibrios. SAP toma el que conserva la deformación anterior del centroide, si lo hay; si no, el más cercano a la
        posición anterior del eje neutro (282 de las 283 filas con εc ≤ 0.03 de 30 tablas suyas). None si no hay equilibrio.
        """
        N = self._axial(u, phi)
        f = lambda e0: N(e0) - P   # noqa: E731

        def cruce(ref: float, paso: float, tope: float) -> Optional[float]:
            """Primer cambio de signo alrededor de `ref`, abriendo la búsqueda hasta `tope`."""
            f0, ant = f(ref), 0.0
            if f0 == 0.0:
                return ref
            while paso <= tope:
                for s in (-1.0, 1.0):
                    a, b = ref + s * ant, ref + s * paso
                    if (f(b) > 0) != (f0 > 0):
                        return float(brentq(f, min(a, b), max(a, b), xtol=1e-13))
                ant, paso = paso, 2.0 * paso
            return None

        if prev is None:
            return cruce(0.0, PASO_EPS0, 1.0)
        phi_a, e0_a = prev
        e0 = cruce(e0_a, TOL_EPS0, TOL_EPS0)
        if e0 is not None:
            return e0
        ref = e0_a * phi / phi_a if phi_a > 0 else e0_a     # el eje neutro en la misma posición, con la nueva curvatura
        e0 = cruce(ref, PASO_EPS0, 1.0)
        if e0 is not None:
            return e0
        # La búsqueda saltó por encima de un tramo corto con equilibrio: el cruce más cercano, en una malla
        for w in (8e-3, 3.2e-2, 0.128, 0.5):
            g = ref + np.linspace(-w, w, 257)
            v = self._axiales(u, g, phi) - P
            idx = np.nonzero((v[:-1] > 0) != (v[1:] > 0))[0]
            if len(idx):
                k = int(min(idx, key=lambda i: abs(0.5 * (g[i] + g[i + 1]) - ref)))
                return float(brentq(f, g[k], g[k + 1], xtol=1e-13))
        return None

    def _punto(self, u: np.ndarray, phi: float, e0: float, ext: float, th: float) -> PuntoMC:
        N, M2, M3, eb, (Cc, Cs, Ts) = self._partes(u, e0, phi)
        ec = e0 + phi * ext
        c = ec / phi if phi > 0 else math.inf
        es = float((-eb).max()) if len(eb) else 0.0
        M = M3 * math.cos(th) + M2 * math.sin(th)
        return PuntoMC(phi, M, M2, M3, c, ec, es, e0, ext - c if phi > 0 else 0.0, Cc, Cs, Ts)

    # ------------------------------------------------------------- curva
    def curvaturas(self, theta_deg: float, n: int = N_PUNTOS_SAP, phi_max: float | None = None) -> np.ndarray:
        """Las n curvaturas (1/cm) de la tabla de SAP; `phi_max` en 1/m (None: εsu / distancia de la barra más alejada)."""
        u, _, _, h = self._direccion(theta_deg)
        n = max(2, int(n))
        if phi_max and phi_max > 0:
            pm = phi_max / 100.0
        else:
            db = float(np.abs(self.bx * u[0] + self.by * u[1]).max()) if len(self.bA) else h / 2.0
            pm = self.mat.acero.eps_su / max(db, 1e-6)
        k = np.arange(n)
        return pm * (k * k + 3 * k) / ((n - 1) ** 2 + 3 * (n - 1))

    def _recorrer(self, P_tonf: float, theta_deg: float, n: int, phi_max: float | None):
        """Puntos de la tabla, uno por curvatura, cada uno desde el equilibrio del anterior."""
        u, th, ext, _ = self._direccion(theta_deg)
        prev: Optional[Tuple[float, float]] = None
        for phi in self.curvaturas(theta_deg, n, phi_max):
            e0 = self._equilibrio(u, float(phi), P_tonf / KG_T, prev)
            if e0 is None:
                return
            prev = (float(phi), e0)
            yield self._punto(u, float(phi), e0, ext, th)

    @staticmethod
    def _entre(a: PuntoMC, b: PuntoMC, t: float) -> PuntoMC:
        """Punto a la fracción t del tramo a-b, por interpolación lineal (la lectura de SAP sobre la gráfica)."""
        v = {k: getattr(a, k) + t * (getattr(b, k) - getattr(a, k)) for k in ("phi", "M", "M2", "M3", "ec", "es", "eps0", "na", "Cc", "Cs", "Ts")}
        return PuntoMC(c=v["ec"] / v["phi"] if v["phi"] > 0 else math.inf, **v)

    @classmethod
    def _leer(cls, pts: List[PuntoMC], clave: str, valor: float) -> Optional[PuntoMC]:
        """Primer punto de la curva en que `clave` (ec o es) llega a `valor`."""
        for a, b in zip(pts[:-1], pts[1:]):
            va, vb = getattr(a, clave), getattr(b, clave)
            if va < valor <= vb:
                return cls._entre(a, b, (valor - va) / (vb - va))
        return None

    def curva(self, P_tonf: float, theta_deg: float = 0.0, n: int = N_PUNTOS_SAP, phi_max: float | None = None) -> ResultadoMC:
        """Curva M-φ con los mismos puntos y lecturas que SAP. `n`: «No. of Points»; `phi_max` (1/m): «Max Curvature»."""
        res = ResultadoMC(P_tonf, theta_deg)
        res.puntos = list(self._recorrer(P_tonf, theta_deg, n, phi_max))
        if not res.puntos:
            res.fin = "La sección no resiste la carga axial."
            return res
        ac, pts = self.mat.acero, res.puntos
        res.punto_003 = self._leer(pts, "ec", EC_BORDE)
        res.c_directo = (self.eje_neutro(P_tonf, theta_deg) or {}).get("c")
        res.falla_concreto = self._leer(pts, "ec", self.mat.concreto.eps_u)
        res.falla_acero = self._leer(pts, "es", ac.eps_su)
        res.fluencia = self._leer(pts, "es", ac.eps_y)
        fc_, fa_ = res.falla_concreto, res.falla_acero
        if len(pts) < max(2, int(n)):
            res.fin = "Sin equilibrio para la carga axial pasada la última curvatura."
        elif fc_ and (not fa_ or fc_.phi <= fa_.phi):
            res.fin = "Primera falla: concreto (εc = εu)."
        elif fa_:
            res.fin = "Primera falla: acero (εs = εsu)."
        else:
            res.fin = "Sin falla hasta la curvatura máxima."
        return res

    def punto_sap(self, P_tonf: float, theta_deg: float, ec: float = EC_BORDE, n: int = N_PUNTOS_SAP) -> Optional[Dict[str, float]]:
        """Lectura de la curva de SAP con la fibra extrema en εc = ec: c = ec/φ (cm), M (tonf·m), φ (1/m), εs y eje
        neutro desde el centroide (m). Solo recorre la tabla hasta ese punto. None si la curva no llega a ec."""
        a: Optional[PuntoMC] = None
        for b in self._recorrer(P_tonf, theta_deg, n, None):
            if a is not None and a.ec < ec <= b.ec:
                p = self._entre(a, b, (ec - a.ec) / (b.ec - a.ec))
                return {"c": p.c, "M": p.M * KGCM_TM, "phi": p.phi * 100.0, "es": p.es, "na": p.na / 100.0}
            a = b
        return None

    def eje_neutro(self, P_tonf: float, theta_deg: float, ec: float = EC_BORDE) -> Optional[Dict[str, float]]:
        """Eje neutro exacto con εc fijo en la fibra extrema, resuelto directo en c (sin los 20 puntos de SAP).

        c tal que N(c) = Pu con εc = ec. Devuelve c (cm), M (tonf·m), φ (1/m) y εs de la barra más traccionada; None si
        P no se equilibra.
        """
        u, th, ext, h = self._direccion(theta_deg)
        P = P_tonf / KG_T

        def N(c: float) -> float:
            phi = ec / c
            return self._fuerzas(u, ec - phi * ext, phi)[0] - P

        # N(c) crece con c, salvo con c muy chico (barras rotas): se toma el cambio de signo de mayor c
        cs = np.geomspace(1e-3 * h, 1e3 * h, 121)
        vals = np.array([N(c) for c in cs])
        idx = np.nonzero((vals[:-1] < 0) & (vals[1:] >= 0))[0]
        if not len(idx):
            return None
        k = int(idx[-1])
        c = brentq(N, cs[k], cs[k + 1], xtol=1e-9, rtol=1e-12)
        phi = ec / c
        p = self._punto(u, phi, ec - phi * ext, ext, th)
        return {"c": p.c, "M": p.M * KGCM_TM, "phi": phi * 100.0, "es": p.es, "na": p.na / 100.0}
