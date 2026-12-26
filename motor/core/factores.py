# -*- coding: utf-8 -*-
"""Factores de reducción comunes a columnas y placas (NTE E.060 9.3.2)."""

from __future__ import annotations

from typing import Callable

import numpy as np

Estados = tuple[np.ndarray, ...]


def phi_flexocompresion_e060(Pn: np.ndarray, Pnb: float, fc: float, Ag: float, phi_c: float, phi_b: float) -> np.ndarray:
    """
    E.060 9.3.2.2: Ø crece linealmente hasta Øb mientras ØPn baja desde P0 = mín(0.1·f'c·Ag, Øc·Pb) hasta cero (la φ
    se pierde al copiar el texto del PDF y queda «Pn»; auditoría C-07). La recta es en ØPn:
        Ø = Øb − (Øb − Øc)·ØPn/P0  →  Ø = Øb / (1 + (Øb − Øc)·Pn/P0)
    Unidades coherentes entre Pn, Pnb, fc·Ag. Columnas y placas usan esta misma función.
    """
    p0 = min(0.1 * fc * Ag, phi_c * Pnb)
    if p0 <= 0:
        return np.where(Pn > 0, phi_c, phi_b)
    return np.clip(phi_b / (1 + (phi_b - phi_c) * np.maximum(Pn, 0.0) / p0), phi_c, phi_b)


def con_quiebres_phi(cs: np.ndarray, est: Estados, estados: Callable[[np.ndarray], Estados], Pnb: float,
                     fc: float, Ag: float, phi_c: float) -> tuple[np.ndarray, Estados]:
    """La curva (c, estados) con un punto más en cada quiebre de Ø: Pn = 0 y ØPn = P0 (9.3.2.2).

    Sin un punto ahí, la recta entre los puntos vecinos del diagrama reducido se aparta hasta 1.4 % del ØMn exacto. El tramo
    que cruza cada nivel se divide en 12 y se interpola en el que lo contiene (error < 0.02 %), con una sola evaluación.
    ``est``: arreglos con las c en el último eje; el primero es Pn (o Pn en su primera fila).
    """
    Pn = est[0] if est[0].ndim == 1 else est[0][0]
    niveles = dict.fromkeys((0.0, max(min(0.1 * fc * Ag, phi_c * Pnb), 0.0) / phi_c))
    cruces = [(i, q) for q in niveles for i in np.nonzero((Pn[:-1] - q) * (Pn[1:] - q) < 0)[0]]
    if not cruces:
        return cs, est
    i, q = np.array([k for k, _ in cruces]), np.array([v for _, v in cruces])
    t = np.linspace(0.0, 1.0, 13)
    C = (cs[i][:, None] + (cs[i + 1] - cs[i])[:, None] * t).ravel()
    fino = estados(C)
    F = (fino[0] if fino[0].ndim == 1 else fino[0][0]).reshape(len(i), -1) - q[:, None]
    k = (F[:, :-1] * F[:, 1:] <= 0).argmax(axis=1)
    f = np.arange(len(i))
    a, b = F[f, k], F[f, k + 1]
    r = a / np.where(a == b, 1.0, a - b)
    j = f * len(t) + k
    nuevo = lambda v: v[..., j] + (v[..., j + 1] - v[..., j]) * r      # noqa: E731
    orden = np.argsort(-np.concatenate([cs, nuevo(C)]), kind="stable")
    une = lambda v, w: np.concatenate([v, w], axis=-1)[..., orden]     # noqa: E731
    return une(cs, nuevo(C)), tuple(une(v, nuevo(w)) for v, w in zip(est, fino))
