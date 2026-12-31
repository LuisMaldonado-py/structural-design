"""Superficie y diagramas de interacción por compatibilidad de deformaciones.

Hipótesis: εcu = 0.003, bloque de Whitney 0.85·f'c en a = β1·c, acero
elasto-plástico, se descuenta el concreto desplazado por las barras en
compresión, concreto en tracción nulo. Momentos respecto del centroide bruto.

Convención: P > 0 compresión. Mx > 0 comprime la fibra +y; My > 0 comprime +x.
El eje neutro se describe por la dirección u = (cos θ, sin θ) hacia la fibra
más comprimida y la profundidad c medida desde esa fibra.

Factor Ø del diagrama:
- ACI 318: según εt (εty → εty + 0.003), Pn,máx = 0.80·Po (estribos) / 0.85·Po (espiral).
- E.060: Ø varía linealmente de Øc a 0.90 cuando ØPn baja de min(0.1·f'c·Ag, ØPnb) a 0.
Resultados en tonf y tonf·m.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from ..core.factores import phi_flexocompresion_e060, con_quiebres_phi
from .config import FACTORES_PHI, Norma, ParametrosMotor, Transversal
from .materiales import Materiales
from .secciones import Seccion

KG_T = 1e-3        # kgf -> tonf
KGCM_TM = 1e-5     # kgf·cm -> tonf·m
# Búsquedas de raíz en lote: cada ronda divide el intervalo en 8 (3 bisecciones por llamada, con solo 7 puntos)
_N_REFINO = 8


def _raiz_acotada(f, a: float, b: float, fa: float, fb: float, tol: float, max_iter: int = 200) -> tuple[float, float]:
    """Intervalo [a, b] de ancho <= tol que encierra el cambio de signo de f (fa > 0 >= fb).

    Da el mismo resultado que la bisección (el intervalo final que pide ``tol``) con muchas menos evaluaciones:
    falsa posición con la corrección de Illinois, un paso mínimo de tol/2 hacia el otro extremo (para cerrar el
    intervalo cuando el punto cae justo sobre la raíz) y bisección si el intervalo no se reduce a la mitad.
    """
    lado, ancho_previo, lentos = 0, b - a, 0
    for _ in range(max_iter):
        ancho = b - a
        if ancho <= tol:
            break
        if lentos >= 2:
            x, lentos = 0.5 * (a + b), 0
        else:
            x = (a * fb - b * fa) / (fb - fa) if fa != fb else 0.5 * (a + b)
            d = 0.5 * tol
            x = min(max(x, a + d), b - d) if ancho > 2 * d else 0.5 * (a + b)
        fx = f(x)
        if fx > 0:
            a, fa = x, fx
            if lado == 1:
                fb *= 0.5
            lado = 1
        else:
            b, fb = x, fx
            if lado == -1:
                fa *= 0.5
            lado = -1
        lentos = lentos + 1 if b - a > 0.5 * ancho_previo else 0
        if lentos == 0:
            ancho_previo = b - a
    return a, b


def _raiz_acotada_lote(f, a: np.ndarray, b: np.ndarray, fa: np.ndarray, fb: np.ndarray, tol: np.ndarray,
                       max_iter: int = 200) -> tuple[np.ndarray, np.ndarray]:
    """_raiz_acotada para muchos intervalos a la vez, paso a paso igual; ``f(x, idx)`` evalúa los intervalos idx."""
    a, b, fa, fb = (np.array(v, dtype=float) for v in (a, b, fa, fb))
    n = len(a)
    lado, lentos = np.zeros(n, dtype=int), np.zeros(n, dtype=int)
    ancho_previo = b - a
    for _ in range(max_iter):
        ancho = b - a
        k = np.nonzero(ancho > tol)[0]
        if not len(k):
            break
        ak, bk, fak, fbk, tk = a[k], b[k], fa[k], fb[k], tol[k]
        d = 0.5 * tk
        with np.errstate(divide="ignore", invalid="ignore"):
            x = np.where(fak != fbk, (ak * fbk - bk * fak) / (fbk - fak), 0.5 * (ak + bk))
        x = np.where(ancho[k] > 2 * d, np.minimum(np.maximum(x, ak + d), bk - d), 0.5 * (ak + bk))
        bis = lentos[k] >= 2
        x = np.where(bis, 0.5 * (ak + bk), x)
        lentos[k[bis]] = 0
        fx = f(x, k)
        pos = fx > 0
        kp, kn = k[pos], k[~pos]
        a[kp], fa[kp] = x[pos], fx[pos]
        fb[kp[lado[kp] == 1]] *= 0.5
        lado[kp] = 1
        b[kn], fb[kn] = x[~pos], fx[~pos]
        fa[kn[lado[kn] == -1]] *= 0.5
        lado[kn] = -1
        lentos[k] = np.where(b[k] - a[k] > 0.5 * ancho_previo[k], lentos[k] + 1, 0)
        ap = k[lentos[k] == 0]
        ancho_previo[ap] = b[ap] - a[ap]
    return a, b


def _area_recortada(vert: list[tuple[float, float]], ux: float, uy: float,
                    limite: float) -> tuple[float, float, float]:
    """Área y centroide de la parte del polígono con u·p >= limite (Python puro: polígonos pequeños)."""
    pts = []
    n = len(vert)
    for i in range(n):
        x1, y1 = vert[i]
        x2, y2 = vert[(i + 1) % n]
        v1, v2 = x1 * ux + y1 * uy - limite, x2 * ux + y2 * uy - limite
        if v1 >= 0:
            pts.append((x1, y1))
        if (v1 >= 0) != (v2 >= 0):
            t = v1 / (v1 - v2)
            pts.append((x1 + t * (x2 - x1), y1 + t * (y2 - y1)))
    m = len(pts)
    if m < 3:
        return 0.0, 0.0, 0.0
    a2 = sx = sy = 0.0
    for i in range(m):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % m]
        cr = x1 * y2 - x2 * y1
        a2 += cr
        sx += (x1 + x2) * cr
        sy += (y1 + y2) * cr
    if abs(a2) < 1e-12:
        return 0.0, 0.0, 0.0
    return abs(a2) / 2.0, sx / (3.0 * a2), sy / (3.0 * a2)


def _areas_recortadas(vert: np.ndarray, ux: float | np.ndarray, uy: float | np.ndarray,
                      limites: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """_area_recortada para muchos límites a la vez (y una dirección u por límite, si ux y uy son arreglos), con la
    fórmula del área por el contorno.

    Cada arista aporta su parte dentro de la zona. Los tramos sobre la línea de corte unen una salida con una entrada;
    al estar todos en esa recta, su aporte solo depende de la abscisa s de cada cruce, sin importar cómo se emparejen.
    """
    x1, y1 = vert[:, 0], vert[:, 1]
    x2, y2 = np.concatenate((x1[1:], x1[:1])), np.concatenate((y1[1:], y1[:1]))   # = np.roll(·, -1)
    L = limites[:, None]
    UX, UY = np.asarray(ux, dtype=float)[..., None], np.asarray(uy, dtype=float)[..., None]
    v1, v2 = x1 * UX + y1 * UY - L, x2 * UX + y2 * UY - L
    d1, d2 = v1 >= 0, v2 >= 0
    cruza = d1 != d2
    with np.errstate(divide="ignore", invalid="ignore"):
        t = np.where(cruza, v1 / (v1 - v2), 0.0)
    ix, iy = x1 + t * (x2 - x1), y1 + t * (y2 - y1)
    ax, ay = np.where(d1, x1, ix), np.where(d1, y1, iy)
    bx, by = np.where(d2, x2, ix), np.where(d2, y2, iy)
    dentro = d1 | d2
    cr = np.where(dentro, ax * by - bx * ay, 0.0)
    s = ix * -UY + iy * UX
    entra, sale = cruza & d2, cruza & d1
    ds = (s * entra).sum(axis=1) - (s * sale).sum(axis=1)
    ds2 = (s * s * entra).sum(axis=1) - (s * s * sale).sum(axis=1)
    lim = limites
    a2 = cr.sum(axis=1) + lim * ds
    sx = ((ax + bx) * cr).sum(axis=1) + 2 * lim * lim * ux * ds - lim * uy * ds2
    sy = ((ay + by) * cr).sum(axis=1) + 2 * lim * lim * uy * ds + lim * ux * ds2
    ok = np.abs(a2) >= 1e-12
    a2s = np.where(ok, a2, 1.0)
    return np.where(ok, np.abs(a2) / 2.0, 0.0), np.where(ok, sx / (3.0 * a2s), 0.0), np.where(ok, sy / (3.0 * a2s), 0.0)


@dataclass
class Curva:
    """Puntos (P, Mx, My) de una orientación del eje neutro, de compresión a tracción."""
    theta: float
    c: np.ndarray
    et: np.ndarray
    Pn: np.ndarray
    Mnx: np.ndarray
    Mny: np.ndarray
    phi: np.ndarray
    Pu: np.ndarray
    Mux: np.ndarray
    Muy: np.ndarray
    Ppr: np.ndarray
    Mprx: np.ndarray
    Mpry: np.ndarray

    def serie(self, tipo: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """(P, Mx, My) del diagrama 'nominal', 'reducido' o 'probable'."""
        if tipo == "nominal":
            return self.Pn, self.Mnx, self.Mny
        if tipo == "reducido":
            return self.Pu, self.Mux, self.Muy
        if tipo == "probable":
            return self.Ppr, self.Mprx, self.Mpry
        raise ValueError(tipo)


class MotorInteraccion:
    def __init__(self, seccion: Seccion, mat: Materiales,
                 norma: Norma = Norma.E060,
                 transversal: Transversal = Transversal.ESTRIBOS,
                 params: ParametrosMotor | None = None):
        self.sec, self.mat, self.norma = seccion, mat, norma
        self.params = params or ParametrosMotor()
        self.espiral = transversal == Transversal.ESPIRAL
        xg, yg = seccion.centroide
        self.circular = seccion.es_circular
        self.R = seccion.D / 2 if self.circular else 0.0
        self.poly = None if self.circular else seccion.contorno - np.array([xg, yg])
        self._vert = None if self.circular else [tuple(map(float, p)) for p in self.poly]
        self.bx = np.array([b.x - xg for b in seccion.barras])
        self.by = np.array([b.y - yg for b in seccion.barras])
        self.As = np.array([b.area for b in seccion.barras])
        self.Ag = seccion.ag
        self.Ast = float(self.As.sum())

        phi = FACTORES_PHI[norma]
        self.phi_c = phi.comp_espiral if self.espiral else phi.comp_estribos
        self.phi_b = phi.flexion
        self.alfa = 0.85 if self.espiral else 0.80
        fc, fy = mat.fc, mat.fy
        self.fy_pr = fy * self.params.factor_sobrerresistencia
        self.P0 = 0.85 * fc * (self.Ag - self.Ast) + fy * self.Ast            # kgf
        self.P0_pr = 0.85 * fc * (self.Ag - self.Ast) + self.fy_pr * self.Ast
        self.Pn_max = self.alfa * self.P0
        self.phiPn_max = self.phi_c * self.Pn_max
        self.T0 = -fy * self.Ast
        self._curvas: list[Curva] | None = None

    # ------------------------------------------------------------------ base
    def _extremos(self, u: np.ndarray) -> tuple[float, float]:
        """(proyección máxima, peralte total) en la dirección u."""
        if self.circular:
            return self.R, 2 * self.R
        pr = self.poly @ u
        return float(pr.max()), float(pr.max() - pr.min())

    def _compresion(self, u: np.ndarray, a: float, ext: float) -> tuple[float, float, float]:
        """Área y centroide (respecto del centroide bruto) de la zona a profundidad <= a."""
        if a <= 0:
            return 0.0, 0.0, 0.0
        if self.circular:
            r = self.R
            if a >= 2 * r:
                return math.pi * r * r, 0.0, 0.0
            th = 2 * math.acos(max(-1.0, min(1.0, (r - a) / r)))
            den = th - math.sin(th)
            if den < 1e-12:
                return 0.0, 0.0, 0.0
            area = r * r * den / 2
            brazo = 4 * r * math.sin(th / 2) ** 3 / (3 * den)
            return area, brazo * u[0], brazo * u[1]
        return _area_recortada(self._vert, float(u[0]), float(u[1]), ext - a)

    def estado(self, u: np.ndarray, c: float, fy: float | None = None) -> tuple[float, float, float, float]:
        """Pn, Mx, My (kgf, kgf·cm) y εt (tracción +) para el eje neutro (u, c)."""
        P, Mx, My, et = self.estados(u, c, (self.mat.fy if fy is None else fy,))
        return P[0], Mx[0], My[0], et

    def estados(self, u: np.ndarray, c: float, fys: tuple[float, ...]):
        """Como estado() para varios fy a la vez (el concreto se calcula una sola vez)."""
        fc, Es, ecu = self.mat.fc, self.mat.Es, self.params.eps_cu
        ext, h = self._extremos(u)
        a = min(self.mat.beta1 * c, h)
        Ac, cx, cy = self._compresion(u, a, ext)
        Cc = 0.85 * fc * Ac
        d = ext - (self.bx * u[0] + self.by * u[1])
        eps = ecu * (c - d) / c
        desc = np.where(d < a, 0.85 * fc, 0.0)
        fy = np.asarray(fys)[:, None]
        F = self.As * (np.clip(Es * eps, -fy, fy) - desc)
        P = Cc + F.sum(axis=1)
        Mx = Cc * cy + F @ self.by
        My = Cc * cx + F @ self.bx
        return P, Mx, My, float((-eps).max())

    def _compresiones(self, u: np.ndarray, a: np.ndarray, ext: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """_compresion para muchas profundidades a la vez."""
        pos = a > 0
        if not self.circular:
            Ac, cx, cy = _areas_recortadas(self.poly, float(u[0]), float(u[1]), ext - a)
            return np.where(pos, Ac, 0.0), np.where(pos, cx, 0.0), np.where(pos, cy, 0.0)
        r = self.R
        lleno = a >= 2 * r
        th = 2 * np.arccos(np.clip((r - a) / r, -1.0, 1.0))
        den = th - np.sin(th)
        ok = pos & ~lleno & (den >= 1e-12)
        dens = np.where(ok, den, 1.0)
        brazo = np.where(ok, 4 * r * np.sin(th / 2) ** 3 / (3 * dens), 0.0)
        return np.where(lleno, math.pi * r * r, np.where(ok, r * r * dens / 2, 0.0)), brazo * u[0], brazo * u[1]

    def _estados_bloque(self, u: np.ndarray, cs: np.ndarray, fys: tuple[float, ...]):
        """estados() para muchas profundidades a la vez: P, Mx y My (fy × c) y εt (c)."""
        fc, Es, ecu = self.mat.fc, self.mat.Es, self.params.eps_cu
        ext, h = self._extremos(u)
        a = np.minimum(self.mat.beta1 * cs, h)
        Ac, cx, cy = self._compresiones(u, a, ext)
        Cc = 0.85 * fc * Ac
        d = ext - (self.bx * u[0] + self.by * u[1])
        c = cs[:, None]
        eps = ecu * (c - d) / c
        desc = np.where(d < a[:, None], 0.85 * fc, 0.0)
        fy = np.asarray(fys)[:, None, None]
        F = self.As * (np.clip(Es * eps, -fy, fy) - desc)
        return Cc + F.sum(axis=2), Cc * cy + F @ self.by, Cc * cx + F @ self.bx, (-eps).max(axis=1)

    def _esquinas_tope(self, thetas: np.ndarray) -> np.ndarray:
        """c de la esquina del tope axial (nominal y probable) para cada ángulo: (n, 2), NaN si no la hay."""
        if not self.params.recortar_nominal:
            return np.full((len(thetas), 2), np.nan)
        U = np.column_stack([np.cos(thetas), np.sin(thetas)])
        d = np.array([float((self._extremos(u)[0] - (self.bx * u[0] + self.by * u[1])).max()) for u in U])
        U2, d2 = np.repeat(U, 2, axis=0), np.repeat(d, 2)
        obj = np.tile([self.Pn_max, self.alfa * self.P0_pr], len(thetas))
        fy = np.tile([self.mat.fy, self.fy_pr], len(thetas))
        return self._c_para_P_lote(U2, obj, fy, d2).reshape(-1, 2)

    def _profundidades_c(self, u: np.ndarray, esquinas: np.ndarray | None = None) -> np.ndarray:
        ext, h = self._extremos(u)
        dt = float((ext - (self.bx * u[0] + self.by * u[1])).max())
        ey, ecu = self.mat.eps_y, self.params.eps_cu
        et = np.concatenate([
            np.linspace(-0.0029, 0.0, 24, endpoint=False),
            np.linspace(0.0, ey + 0.003, 40, endpoint=False),
            np.geomspace(ey + 0.003, 0.08, 24),
            [ey, ey + 0.003],
        ])
        c = ecu * dt / (ecu + et)
        extra = [h / self.mat.beta1, 1e-3 * dt]
        # esquina exacta donde la curva alcanza el tope axial (nominal y probable)
        if esquinas is None:
            esquinas = self._esquinas_tope(np.array([math.atan2(u[1], u[0])]))[0]
        extra += [float(x) for x in esquinas if np.isfinite(x)]
        c = np.concatenate([c, [x for x in extra if x]])
        return np.unique(c)[::-1]

    def _c_para_P_lote(self, U: np.ndarray, objetivo: np.ndarray, fy: np.ndarray, dt: np.ndarray) -> np.ndarray:
        """Profundidad c con Pn(c) = objetivo para muchos (u, objetivo, fy) a la vez (bisección en log c); NaN si no hay.

        Se queda en bisección a propósito: cerca de Pn,máx la curva Pn(c) tiene mesetas casi planas (variación de
        1e-9) con varias raíces, y otro método elegiría otra esquina válida, lo que movería ligeramente diagramas y D/C.
        """
        fc, Es, ecu, b1 = self.mat.fc, self.mat.Es, self.params.eps_cu, self.mat.beta1
        ext_h = np.array([self._extremos(u) for u in U])
        ext, h = ext_h[:, 0], ext_h[:, 1]
        d = ext[:, None] - (np.outer(U[:, 0], self.bx) + np.outer(U[:, 1], self.by))
        lim = fy[:, None]

        def Pn(c: np.ndarray) -> np.ndarray:
            a = np.minimum(b1 * c, h)
            if self.circular:
                Ac = self._compresiones(U[0], a, 0.0)[0]          # el área del círculo no depende de u
            else:
                Ac = _areas_recortadas(self.poly, U[:, 0], U[:, 1], ext - a)[0]
            Cc = 0.85 * fc * np.where(a > 0, Ac, 0.0)
            eps = ecu * (c[:, None] - d) / c[:, None]
            F = self.As * (np.clip(Es * eps, -lim, lim) - np.where(d < a[:, None], 0.85 * fc, 0.0))
            return Cc + F.sum(axis=1)

        lo, hi = np.log(1e-3 * dt), np.log(100 * dt)
        hay = Pn(np.exp(hi)) >= objetivo
        for _ in range(32):                 # |Δ ln c| < 3e-9: sobra para la esquina del tope axial
            mid = 0.5 * (lo + hi)
            bajo = Pn(np.exp(mid)) < objetivo
            lo, hi = np.where(bajo, mid, lo), np.where(bajo, hi, mid)
        return np.where(hay, np.exp(hi), np.nan)

    def _phi(self, Pn: np.ndarray, et: np.ndarray, Pnb: float) -> np.ndarray:
        pc, pb = self.phi_c, self.phi_b
        if self.norma == Norma.ACI318:
            ey = self.mat.eps_y
            phi = np.clip(pc + (pb - pc) * (et - ey) / 0.003, pc, pb)
            p10 = 0.1 * self.mat.fc * self.Ag
            if self.params.limitar_phi_balanceado and Pnb > p10:
                tramo = (Pn >= p10) & (Pn <= Pnb)
                lim = pb + (pc - pb) * (Pn - p10) / (Pnb - p10)
                phi = np.where(tramo, np.minimum(phi, lim), phi)
            return phi
        # 9.3.2.2 con la recta en ØPn (C-07), la misma función de las placas
        return phi_flexocompresion_e060(Pn, Pnb, self.mat.fc, self.Ag, pc, pb)

    # ---------------------------------------------------------------- curvas
    def curva(self, theta: float, esquinas: np.ndarray | None = None) -> Curva:
        """Diagrama completo (nominal, reducido y probable) para un ángulo del eje neutro."""
        u = np.array([math.cos(theta), math.sin(theta)])
        cs = self._profundidades_c(u, self._esquinas_tope(np.array([theta]))[0] if esquinas is None else esquinas)
        ext, _ = self._extremos(u)
        dt = float((ext - (self.bx * u[0] + self.by * u[1])).max())
        cb = self.params.eps_cu * dt / (self.params.eps_cu + self.mat.eps_y)
        fys = (self.mat.fy, self.fy_pr)
        p, mx, my, e = self._estados_bloque(u, cs, fys)
        Pnb = float(p[0][np.abs(cs - cb).argmin()])         # cb es uno de los puntos de la curva
        if self.norma == Norma.E060:
            cs, (p, mx, my, e) = con_quiebres_phi(cs, (p, mx, my, e), lambda x: self._estados_bloque(u, x, fys), Pnb,
                                                  self.mat.fc, self.Ag, self.phi_c)
        n = len(cs)
        Pn, Mx, My, et = (np.empty(n + 2) for _ in range(4))
        Pp, Mpx, Mpy = (np.empty(n + 2) for _ in range(3))
        fyp = self.fy_pr
        # punto de compresión pura y de tracción pura
        sx, sy = (self.As * self.bx).sum(), (self.As * self.by).sum()
        k0 = self.mat.fy - 0.85 * self.mat.fc
        Pn[0], Mx[0], My[0], et[0] = self.P0, k0 * sy, k0 * sx, -self.params.eps_cu
        k0p = fyp - 0.85 * self.mat.fc
        Pp[0], Mpx[0], Mpy[0] = self.P0_pr, k0p * sy, k0p * sx
        et[1:n + 1] = e
        Pn[1:n + 1], Mx[1:n + 1], My[1:n + 1] = p[0], mx[0], my[0]
        Pp[1:n + 1], Mpx[1:n + 1], Mpy[1:n + 1] = p[1], mx[1], my[1]
        Pn[-1], Mx[-1], My[-1], et[-1] = self.T0, -self.mat.fy * sy, -self.mat.fy * sx, 1.0
        Pp[-1], Mpx[-1], Mpy[-1] = -fyp * self.Ast, -fyp * sy, -fyp * sx
        c_all = np.concatenate([[np.inf], cs, [0.0]])

        phi = self._phi(Pn, et, Pnb)
        phi[-1] = self.phi_b
        Pu = np.minimum(phi * Pn, self.phiPn_max)
        if self.params.recortar_nominal:
            Pn_r = np.minimum(Pn, self.Pn_max)
            Pp_r = np.minimum(Pp, self.alfa * self.P0_pr)
        else:
            Pn_r, Pp_r = Pn, Pp
        if not self.params.mpr_por_fy:      # E.060 21.6.5.1: Mpr = 1.25·Mn a la misma carga axial
            k = self.params.factor_sobrerresistencia
            Pp_r, Mpx, Mpy = Pn_r, k * Mx, k * My
        return Curva(theta, c_all, et,
                     Pn_r * KG_T, Mx * KGCM_TM, My * KGCM_TM, phi,
                     Pu * KG_T, phi * Mx * KGCM_TM, phi * My * KGCM_TM,
                     Pp_r * KG_T, Mpx * KGCM_TM, Mpy * KGCM_TM)

    @property
    def curvas(self) -> list[Curva]:
        """Curvas de la superficie (n_angulos orientaciones del eje neutro)."""
        if self._curvas is None:
            n = self.params.n_angulos
            th = 2 * math.pi * np.arange(n) / n
            esq = self._esquinas_tope(th)                    # todas las esquinas del tope en una sola bisección
            self._curvas = [self.curva(2 * math.pi * k / n, esq[k]) for k in range(n)]
        return self._curvas

    # ------------------------------------------------------- valores límite
    @property
    def capacidad_axial(self) -> dict[str, float]:
        return {
            "Po": self.P0 * KG_T, "Pn_max": self.Pn_max * KG_T, "phiPn_max": self.phiPn_max * KG_T,
            "Pt": self.T0 * KG_T, "phiPt": self.phi_b * self.T0 * KG_T,
        }

    # -------------------------------------------------- diagramas por eje (2D)
    def _memo(self, clave: tuple, calcular) -> tuple:
        """Los diagramas solo dependen de la sección y los materiales: se calculan una vez por motor."""
        cache = self.__dict__.setdefault("_cache_dg", {})
        if clave not in cache:
            cache[clave] = calcular()
        return cache[clave]

    def diagrama_eje(self, eje: str, tipo: str = "reducido") -> tuple[np.ndarray, np.ndarray]:
        """Polígono cerrado (M, P) del diagrama P-Mx ('x') o P-My ('y') por orientación del eje neutro.

        Rama positiva: compresión en +y (Mx) o +x (My); rama negativa: la opuesta.
        """
        return self._memo(("eje", eje, tipo), lambda: self._diagrama_eje(eje, tipo))

    def _curvas_eje(self, eje: str) -> tuple[Curva, Curva]:
        """Curvas con el eje neutro paralelo a ``eje``, del lado positivo y del negativo: las mismas para el diagrama nominal,
        el reducido, el probable y la tabla."""
        def curvas() -> tuple[Curva, Curva]:
            pos, neg = (math.pi / 2, -math.pi / 2) if eje == "x" else (0.0, math.pi)
            esq = self._esquinas_tope(np.array([pos, neg]))
            return self.curva(pos, esq[0]), self.curva(neg, esq[1])
        return self._memo(("curvas", eje), curvas)

    def _diagrama_eje(self, eje: str, tipo: str) -> tuple[np.ndarray, np.ndarray]:
        k = 1 if eje == "x" else 2
        cp, cn = self._curvas_eje(eje)
        sp, sn = cp.serie(tipo), cn.serie(tipo)
        M = np.concatenate([sp[k], sn[k][::-1]])
        P = np.concatenate([sp[0], sn[0][::-1]])
        return M, P

    def diagrama_eje_momento(self, eje: str, tipo: str = "reducido", n: int = 80) -> tuple[np.ndarray, np.ndarray]:
        """Polígono (M, P) cortando la superficie en My = 0 ('x') o Mx = 0 ('y')."""
        return self._memo(("momento", eje, tipo, n), lambda: self._diagrama_eje_momento(eje, tipo, n))

    def _diagrama_eje_momento(self, eje: str, tipo: str, n: int) -> tuple[np.ndarray, np.ndarray]:
        Pmin, Pmax = self._limites_P(tipo)
        Ps = np.linspace(Pmax, Pmin, n)
        b_pos, b_neg = (0.0, math.pi) if eje == "x" else (math.pi / 2, -math.pi / 2)
        ramas = [self._rama_eje(Ps, b, tipo) for b in (b_pos, b_neg)]
        (Pp, mp), (Pn, mn) = ramas
        # el extremo de tracción une directamente el fin de cada rama (en secciones asimétricas el
        # corte no llega a M = 0 en el mismo P); se cierra con el tope axial (ØPn,máx)
        M = np.concatenate([mp, -mn[::-1], mp[:1]])
        P = np.concatenate([Pp, Pn[::-1], Pp[:1]])
        return M, P

    def _rama_eje(self, Ps: np.ndarray, beta: float, tipo: str) -> tuple[np.ndarray, np.ndarray]:
        """Rama (P, M) en la dirección beta, recortada donde deja de haber capacidad en esa
        dirección (el último P se ubica con la precisión de 30 bisecciones)."""
        m = self.momentos_capacidad(Ps, beta, tipo)
        vivo = np.abs(m) > 1e-9
        if vivo.all() or not vivo.any():
            return Ps, m
        i = int(np.nonzero(vivo)[0].max())
        if i == len(Ps) - 1:
            return Ps, m
        a, b = float(Ps[i]), float(Ps[i + 1])       # a con capacidad, b sin ella
        # 10 rondas de 8 tramos = 2^30 (lo mismo que 30 bisecciones), en 10 llamadas en lote en vez de 30
        k = np.arange(1, _N_REFINO)
        for _ in range(10):
            xs = a + (b - a) * k / _N_REFINO
            sin = np.abs(self.momentos_capacidad(xs, beta, tipo)) <= 1e-9
            j = int(np.argmax(sin)) if sin.any() else len(xs)    # primer punto sin capacidad
            a, b = (a if j == 0 else float(xs[j - 1])), (b if j == len(xs) else float(xs[j]))
        return np.append(Ps[:i + 1], a), np.append(m[:i + 1], self.momentos_capacidad(np.array([a]), beta, tipo))

    # -------------------------------------------------- contornos (Mx-My a P)
    def _limites_P(self, tipo: str) -> tuple[float, float]:
        P = self._matrices(tipo)[0]
        return float(np.nanmin(P)), float(np.nanmax(P))

    def contorno(self, P: float, tipo: str = "reducido") -> np.ndarray:
        """Contorno (Mx, My) de la superficie a carga axial P, ordenado por ángulo.

        Columnas: Mx, My, índice de curva, c interpolado.
        """
        P0, P1, dP, Mx0, dMx, My0, dMy, Cs = self._segmentos(tipo)
        # Solo se evalúan los tramos de curva que cruzan P: son pocos y el D/C pide miles de contornos
        with np.errstate(invalid="ignore"):
            fila, col = np.nonzero((P0 - P) * (P1 - P) <= 0)
        if len(fila) == 0:
            return np.empty((0, 4))
        dp = dP[fila, col]
        t = np.where(np.abs(dp) < 1e-12, 0.0, (P - P0[fila, col]) / np.where(dp == 0, 1.0, dp))
        mx = Mx0[fila, col] + t * dMx[fila, col]
        my = My0[fila, col] + t * dMy[fila, col]
        # En cada curva, el cruce de mayor radio; si empatan, el primero
        orden = np.lexsort((-col, mx * mx + my * my, fila))
        ultimo = np.append(fila[orden][1:] != fila[orden][:-1], True)
        q = orden[ultimo]
        k, jj = fila[q], col[q]
        c1, c2 = Cs[k, jj], Cs[k, jj + 1]
        cc = np.where(np.isfinite(c1), c1 + t[q] * (c2 - c1), c2)
        arr = np.column_stack([mx[q], my[q], k, cc])
        return arr[np.argsort(np.arctan2(arr[:, 1], arr[:, 0]))]

    def _tramos_finitos(self, tipo: str) -> tuple[np.ndarray, ...]:
        """Tramos válidos de la superficie (sin el relleno NaN), aplanados, con su rango de P."""
        cache = self.__dict__.setdefault("_cache_tramos", {})
        if tipo not in cache:
            P0, P1, dP, Mx0, dMx, My0, dMy, _ = self._segmentos(tipo)
            lo, hi = np.fmin(P0, P1).ravel(), np.fmax(P0, P1).ravel()
            idx = np.nonzero(np.isfinite(lo) & np.isfinite(hi))[0]
            fila, col = np.divmod(idx, P0.shape[1])
            cache[tipo] = (lo[idx], hi[idx], fila, col, P0.ravel()[idx], dP.ravel()[idx],
                           Mx0.ravel()[idx], dMx.ravel()[idx], My0.ravel()[idx], dMy.ravel()[idx])
        return cache[tipo]

    def momentos_capacidad(self, Ps: np.ndarray, beta: float | np.ndarray, tipo: str = "reducido") -> np.ndarray:
        """momento_capacidad para muchas cargas P a la vez (beta común o uno por P), con las mismas operaciones.

        En vez de revisar toda la superficie por cada P, se enumeran solo los pares (P, tramo) que se cruzan: un
        tramo cruza P si P cae en su rango [mín, máx], lo mismo que pide contorno().
        """
        Ps = np.asarray(Ps, dtype=float)
        nP = len(Ps)
        res = np.zeros(nP)
        if nP == 0:
            return res
        lo, hi, fila, col, P0, dP, Mx0, dMx, My0, dMy = self._tramos_finitos(tipo)
        orden = np.argsort(Ps, kind="stable")
        Pord = Ps[orden]
        a = np.searchsorted(Pord, lo, "left")
        cuenta = np.searchsorted(Pord, hi, "right") - a
        tramo = np.repeat(np.arange(len(lo)), cuenta)
        if len(tramo) == 0:
            return res
        inicio = np.repeat(np.cumsum(cuenta) - cuenta, cuenta)
        ip = orden[np.repeat(a, cuenta) + (np.arange(len(tramo)) - inicio)]
        P = Ps[ip]
        dp = dP[tramo]
        t = np.where(np.abs(dp) < 1e-12, 0.0, (P - P0[tramo]) / np.where(dp == 0, 1.0, dp))
        mx = Mx0[tramo] + t * dMx[tramo]
        my = My0[tramo] + t * dMy[tramo]
        f, c = fila[tramo], col[tramo]
        # En cada curva (y cada P), el cruce de mayor radio; si empatan, el primero (como contorno())
        o = np.lexsort((-c, mx * mx + my * my, f, ip))
        ip, f, mx, my = ip[o], f[o], mx[o], my[o]
        ultimo = np.append((ip[1:] != ip[:-1]) | (f[1:] != f[:-1]), True)
        ip, mx, my = ip[ultimo], mx[ultimo], my[ultimo]
        # Contorno de cada P ordenado por ángulo
        o = np.lexsort((np.arctan2(my, mx), ip))
        ip, x1, y1 = ip[o], mx[o], my[o]
        n = np.bincount(ip, minlength=nP)
        primero = np.cumsum(n) - n
        sig = np.arange(len(ip)) + 1
        cierre = np.append(ip[1:] != ip[:-1], True)
        sig[cierre] = primero[ip[cierre]]
        x2, y2 = x1[sig], y1[sig]
        # Rayo desde el origen (como _rayo_poligono), en los contornos de 3 puntos o más
        if np.ndim(beta) == 0:
            dx, dy = math.cos(float(beta)), math.sin(float(beta))     # como momento_capacidad()
        else:
            b = np.asarray(beta, dtype=float)[ip]
            dx, dy = np.cos(b), np.sin(b)
        ex, ey = x2 - x1, y2 - y1
        den = dx * ey - dy * ex
        ok = np.abs(den) > 1e-14
        den = np.where(ok, den, 1.0)
        tt = (x1 * ey - y1 * ex) / den
        s = (x1 * dy - y1 * dx) / den
        val = ok & (tt > 1e-12) & (s >= -1e-9) & (s <= 1 + 1e-9) & (n[ip] >= 3)
        np.maximum.at(res, ip[val], tt[val])
        # Con menos de 3 puntos: el mayor radio
        pocos = (n[ip] > 0) & (n[ip] < 3)
        if pocos.any():
            rad = np.zeros(nP)
            np.maximum.at(rad, ip[pocos], np.hypot(x1[pocos], y1[pocos]))
            res = np.where((n > 0) & (n < 3), rad, res)
        return res

    def _segmentos(self, tipo: str) -> tuple[np.ndarray, ...]:
        """Tramos de las curvas de la superficie, listos para cortarlos a una carga P."""
        cache = self.__dict__.setdefault("_cache_seg", {})
        if tipo not in cache:
            Ps, Mxs, Mys, Cs = self._matrices(tipo)
            cache[tipo] = (Ps[:, :-1], Ps[:, 1:], np.diff(Ps, axis=1), Mxs[:, :-1], np.diff(Mxs, axis=1),
                           Mys[:, :-1], np.diff(Mys, axis=1), Cs)
        return cache[tipo]

    def _matrices(self, tipo: str) -> tuple[np.ndarray, ...]:
        """Curvas de la superficie apiladas (n_angulos × puntos), rellenas con NaN."""
        if not hasattr(self, "_cache_mat"):
            self._cache_mat = {}
        if tipo not in self._cache_mat:
            cv = self.curvas
            n = max(len(c.c) for c in cv)

            def pila(f):
                out = np.full((len(cv), n), np.nan)
                for i, c in enumerate(cv):
                    v = f(c)
                    out[i, :len(v)] = v
                return out
            self._cache_mat[tipo] = (pila(lambda c: c.serie(tipo)[0]), pila(lambda c: c.serie(tipo)[1]),
                                     pila(lambda c: c.serie(tipo)[2]), pila(lambda c: c.c))
        return self._cache_mat[tipo]

    @staticmethod
    def _rayo_poligono(px: np.ndarray, py: np.ndarray, dx: float, dy: float) -> float:
        """Mayor t > 0 tal que t·(dx, dy) cae sobre el borde del polígono cerrado."""
        x1, y1 = px, py
        x2, y2 = np.concatenate((px[1:], px[:1])), np.concatenate((py[1:], py[:1]))   # = np.roll(·, -1)
        ex, ey = x2 - x1, y2 - y1
        den = dx * ey - dy * ex
        ok = np.abs(den) > 1e-14
        den = np.where(ok, den, 1.0)
        t = (x1 * ey - y1 * ex) / den
        s = (x1 * dy - y1 * dx) / den
        val = ok & (t > 1e-12) & (s >= -1e-9) & (s <= 1 + 1e-9)
        return float(t[val].max()) if val.any() else 0.0

    def malla(self, tipo: str = "reducido", n_puntos: int = 60, n_ang: int | None = None
              ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Superficie como malla de meridianos (una curva por orientación del eje neutro).

        Cada curva se remuestrea por longitud de arco a n_puntos y se cierra con el
        punto de tracción pura; la primera fila es el tope axial. Devuelve X = Mx,
        Y = My, Z = P con forma (n_puntos + 1, n_angulos + 1). n_ang se ignora (compatibilidad).
        """
        Ps, Mxs, Mys, _ = self._matrices(tipo)
        Pmax = float(np.nanmax(Ps))
        escP = max(float(np.nanmax(np.abs(Ps))), 1e-9)
        escM = max(float(np.nanmax(np.hypot(Mxs, Mys))), 1e-9)
        t = (1 - np.cos(np.linspace(0, math.pi, n_puntos))) / 2      # más denso en los extremos
        X, Y, Z = [], [], []
        for P, Mx, My in zip(Ps, Mxs, Mys):
            ok = ~np.isnan(P)
            P, Mx, My = P[ok], Mx[ok], My[ok]
            s = np.concatenate([[0], np.cumsum(np.sqrt(np.diff(P / escP) ** 2 + np.diff(Mx / escM) ** 2
                                                       + np.diff(My / escM) ** 2))])
            s = s / s[-1]
            X.append(np.concatenate([[0.0], np.interp(t, s, Mx)]))
            Y.append(np.concatenate([[0.0], np.interp(t, s, My)]))
            Z.append(np.concatenate([[Pmax], np.interp(t, s, P)]))
        X, Y, Z = (np.array(a).T for a in (X, Y, Z))
        cerrar = lambda a: np.column_stack([a, a[:, :1]])
        return cerrar(X), cerrar(Y), cerrar(Z)

    def anillos(self, tipo: str = "nominal", n: int = 12) -> list[np.ndarray]:
        """Contornos Mx-My a n niveles de P equiespaciados (cada uno: columnas Mx, My, P)."""
        Pmin, Pmax = self._limites_P(tipo)
        out = []
        for P in np.linspace(Pmax, Pmin, n + 2)[1:-1]:
            ct = self.contorno(P, tipo)
            if len(ct):
                out.append(np.column_stack([ct[:, 0], ct[:, 1], np.full(len(ct), P)]))
        return out

    def punto_capacidad(self, P: float, Mx: float, My: float, tipo: str = "reducido") -> tuple[float, float, float]:
        """Punto de la superficie sobre el rayo desde el origen que pasa por la demanda."""
        dc = self.dc_superficie(P, Mx, My, tipo)
        if not math.isfinite(dc) or dc <= 0:
            return P, Mx, My
        return P / dc, Mx / dc, My / dc

    def momento_capacidad(self, P: float, beta: float, tipo: str = "reducido") -> float:
        """|M| de capacidad a carga P en la dirección de momento beta = atan2(My, Mx)."""
        ct = self.contorno(P, tipo)
        if len(ct) < 3:
            return float(np.hypot(ct[:, 0], ct[:, 1]).max()) if len(ct) else 0.0
        return self._rayo_poligono(ct[:, 0], ct[:, 1], math.cos(beta), math.sin(beta))

    # ------------------------------------------------------------------ D/C
    def dc_superficie(self, P: float, Mx: float, My: float, tipo: str = "reducido") -> float:
        """D/C radial desde el origen contra la superficie: 1/λ con λ·(P, Mx, My) sobre la superficie."""
        # Las mismas demandas se piden varias veces (biaxial, pares, punto de capacidad)
        cache = self.__dict__.setdefault("_cache_dc", {})
        clave = (P, Mx, My, tipo)
        if clave not in cache:
            cache[clave] = self._dc_superficie(P, Mx, My, tipo)
        return cache[clave]

    def dc_superficies(self, Ps: np.ndarray, Mxs: np.ndarray, Mys: np.ndarray, tipo: str = "reducido") -> np.ndarray:
        """dc_superficie para muchas demandas a la vez (las combinaciones de una columna), que quedan en la caché.

        Es el mismo cálculo (falsa posición de Illinois, _raiz_acotada) con todas las demandas en cada llamada a
        momentos_capacidad, en vez de una por demanda. Las demandas sin momento, sin tope axial o sin capacidad en P = 0
        siguen el cálculo por demanda.
        """
        Ps, Mxs, Mys = (np.asarray(v, dtype=float) for v in (Ps, Mxs, Mys))
        cache = self.__dict__.setdefault("_cache_dc", {})
        claves = [(float(p), float(x), float(y), tipo) for p, x, y in zip(Ps, Mxs, Mys)]
        unicas = list(dict.fromkeys(claves))
        nuevas = [i for i, k in enumerate(unicas) if k not in cache]
        Pmin, Pmax = self._limites_P(tipo)
        lote = []
        for i in nuevas:
            P, Mx, My, _ = unicas[i]
            m = math.hypot(Mx, My)
            if m >= 1e-9 and abs(P) > 1e-12:
                lote.append(i)
            else:
                cache[unicas[i]] = self._dc_superficie(P, Mx, My, tipo)
        if lote:
            P = np.array([unicas[i][0] for i in lote])
            m = np.hypot([unicas[i][1] for i in lote], [unicas[i][2] for i in lote])
            beta = np.arctan2([unicas[i][2] for i in lote], [unicas[i][1] for i in lote])
            hi = np.where(P > 0, Pmax / P, Pmin / P)
            g = lambda lam, k: self.momentos_capacidad(lam * P[k], beta[k], tipo) - lam * m[k]   # noqa: E731
            todos = np.arange(len(lote))
            g_hi, g_0 = g(hi, todos), g(np.zeros(len(lote)), todos)
            dc = np.where(g_hi > 0, 1.0 / hi, np.nan)
            vivo = (g_hi <= 0) & (g_0 > 0)
            for k in np.nonzero(~vivo & (g_hi <= 0))[0]:          # sin capacidad en P = 0: por demanda
                dc[k] = self._dc_superficie(float(P[k]), *unicas[lote[k]][1:3], tipo)
            k = np.nonzero(vivo)[0]
            lo, hi_ = np.zeros(len(lote)), hi.copy()
            if len(k):
                a, b = _raiz_acotada_lote(lambda x, q: g(x, k[q]), np.zeros(len(k)), hi[k], g_0[k], g_hi[k], 1e-7 * hi[k])
                q = np.nonzero(b - a > 1e-7 * b)[0]      # la tolerancia es relativa al extremo superior final
                if len(q):
                    a[q], b[q] = _raiz_acotada_lote(lambda x, r: g(x, k[q[r]]), a[q], b[q], g(a[q], k[q]), g(b[q], k[q]), 1e-7 * b[q])
                lo[k], hi_[k] = a, b
            hi = hi_
            lam = 0.5 * (lo + hi)
            dc = np.where(vivo, np.where(lam > 0, 1.0 / np.where(lam > 0, lam, 1.0), math.inf), dc)
            for k, i in enumerate(lote):
                cache[unicas[i]] = float(dc[k])
        return np.array([cache[k] for k in claves])

    def _dc_superficie(self, P: float, Mx: float, My: float, tipo: str) -> float:
        Pmin, Pmax = self._limites_P(tipo)
        m = math.hypot(Mx, My)
        if m < 1e-9:
            if P > 0:
                return P / Pmax
            return P / Pmin if P < 0 else 0.0
        beta = math.atan2(My, Mx)
        lam_hi = math.inf
        if P > 1e-12:
            lam_hi = Pmax / P
        elif P < -1e-12:
            lam_hi = Pmin / P

        def g(lams: np.ndarray) -> np.ndarray:
            return self.momentos_capacidad(lams * P, beta, tipo) - lams * m

        if not math.isfinite(lam_hi):
            # 1, 2, 4… hasta 2^20 (> 1e6) de una vez: el primero sin capacidad sobrante
            pot = 2.0 ** np.arange(21)
            g_pot = g(pot)
            i = int(np.argmax(g_pot <= 0)) if (g_pot <= 0).any() else len(pot) - 1
            lam_hi, g_hi = float(pot[i]), float(g_pot[i])
        else:
            g_hi = float(g(np.array([lam_hi]))[0])
            if g_hi > 0:
                return 1.0 / lam_hi
        # Raíz de g en [0, lam_hi] con la tolerancia de antes (D/C con 7 cifras)
        g_0 = float(g(np.array([0.0]))[0])
        if g_0 > 0 and g_hi <= 0:
            def g1(lam: float) -> float:
                return self.momento_capacidad(lam * P, beta, tipo) - lam * m
            lo, hi = _raiz_acotada(g1, 0.0, lam_hi, g_0, g_hi, 1e-7 * lam_hi)
            # La tolerancia es relativa al extremo superior final, como en la bisección
            if hi - lo > 1e-7 * hi:
                lo, hi = _raiz_acotada(g1, lo, hi, g1(lo), g1(hi), 1e-7 * hi)
        else:
            # Sin capacidad ya en P = 0 (caso degenerado): la bisección de siempre
            lo, hi = 0.0, lam_hi
            for _ in range(60):
                mid = 0.5 * (lo + hi)
                if g(np.array([mid]))[0] > 0:
                    lo = mid
                else:
                    hi = mid
                if hi - lo <= 1e-7 * hi:
                    break
        lam = 0.5 * (lo + hi)
        return 1.0 / lam if lam > 0 else math.inf

    def dc_p_constante(self, P: float, Mx: float, My: float, tipo: str = "reducido") -> float:
        """|M| / M de capacidad a la misma P, en la dirección del momento resultante."""
        Pmin, Pmax = self._limites_P(tipo)
        if not Pmin <= P <= Pmax:
            return math.inf
        m = math.hypot(Mx, My)
        if m < 1e-9:
            return 0.0
        cap = self.momento_capacidad(P, math.atan2(My, Mx), tipo)
        return m / cap if cap > 0 else math.inf

    def dc_eje(self, P: float, M: float, poligono: tuple[np.ndarray, np.ndarray]) -> float:
        """D/C radial contra un diagrama P-M 2D (polígono cerrado M, P)."""
        if abs(P) < 1e-12 and abs(M) < 1e-12:        # sin demanda
            return 0.0
        Mp, Pp = poligono
        t = self._rayo_poligono(Mp, Pp, M, P)
        return 1.0 / t if t > 0 else math.inf

    def eje_neutro_en(self, P: float, Mx: float, My: float, tipo: str = "reducido") -> tuple[float, float]:
        """(θ, c) aproximados del estado de capacidad en la dirección de la demanda."""
        dc = self.dc_superficie(P, Mx, My, tipo)
        Pc = P / dc if dc > 0 else P
        ct = self.contorno(Pc, tipo)
        if len(ct) == 0:
            return math.pi / 2, 0.0
        beta = math.atan2(My, Mx)
        ang = np.arctan2(ct[:, 1], ct[:, 0])
        j = int(np.argmin(np.abs(np.angle(np.exp(1j * (ang - beta))))))
        return self.curvas[int(ct[j, 2])].theta, float(ct[j, 3])

    # ------------------------------------------------------------ tablas
    def tabla_eje(self, eje: str, n: int | None = None) -> np.ndarray:
        """Tabla por eje (n filas): Mn+, Mn−, Pn, ØMn+, ØMn−, ØPn, Mpr+, Mpr−, Ppr.

        Las filas siguen la rama positiva remuestreada por longitud de arco;
        los momentos negativos se interpolan a la misma P en la rama opuesta.
        """
        n = n or self.params.n_puntos_tabla
        k = 1 if eje == "x" else 2
        cp, cn = self._curvas_eje(eje)
        P, M = cp.Pn, cp.serie("nominal")[k]
        s = np.concatenate([[0], np.cumsum(np.hypot(np.diff(M) / max(np.abs(M).max(), 1e-9),
                                                    np.diff(P) / max(np.abs(P).max(), 1e-9)))])
        objetivo = np.linspace(0, s[-1], n)
        idx = np.clip(np.searchsorted(s, objetivo), 1, len(s) - 1)
        filas = []
        for o, i in zip(objetivo, idx):
            t = (o - s[i - 1]) / (s[i] - s[i - 1]) if s[i] > s[i - 1] else 0.0
            fila = []
            for tipo in ("nominal", "reducido", "probable"):
                Pp, Mp = cp.serie(tipo)[0], cp.serie(tipo)[k]
                p = Pp[i - 1] + t * (Pp[i] - Pp[i - 1])
                m = Mp[i - 1] + t * (Mp[i] - Mp[i - 1])
                Pn_, Mn_ = cn.serie(tipo)[0], cn.serie(tipo)[k]
                fila += [m, -self._m_en_p(Pn_, -Mn_, p), p]
            filas.append(fila)
        return np.array(filas)

    @staticmethod
    def _m_en_p(P: np.ndarray, M: np.ndarray, p: float) -> float:
        a, b = P[:-1] - p, P[1:] - p
        idx = np.nonzero(a * b <= 0)[0]
        if len(idx) == 0:
            return 0.0
        dp = P[idx + 1] - P[idx]
        t = np.where(np.abs(dp) < 1e-12, 0.0, (p - P[idx]) / np.where(dp == 0, 1, dp))
        return float((M[idx] + t * (M[idx + 1] - M[idx])).max())
