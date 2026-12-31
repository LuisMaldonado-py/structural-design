# -*- coding: utf-8 -*-
"""Diseño de consulta de una viga chata o de borde de la losa (E.060), con sus fuerzas del modelo de la losa.

Solo informativo: la vista «Armado» lo muestra al hacer clic en la chata; no va a la memoria ni al plano.
Unidades: m y tonf en los diagramas; cm, cm², kgf/cm² en la sección.

- Fuerzas: Mu = f_cm·M_CM + f_cv·M_CV, Vu igual; con alternancia de la carga viva, la envolvente de sus casos como en
  las franjas (M⁺ del máximo, M⁻ del mínimo, |Vu| mayor); de cara a cara de sus apoyos.
- Flexión (10.2): sección rectangular b × h, d = h − r − de − db/2 con r = 3 cm libres; As mínimo 0.7·√f'c/fy·b·d
  (10.5.2) o 4/3 del calculado (10.5.3); As máximo 0.75·Asb (10.3.4). Dos barras corridas por cara, de 1/2"; donde el
  momento pide más, bastones de 1/2" o 5/8" en la misma capa (separación libre ≥ db y 2.5 cm, 7.6.1): superiores en
  cada apoyo e inferior al centro. Si con bastones no alcanza, las corridas de esa cara pasan a 5/8". Cortes de los
  bastones como en las franjas (12.10.3, 12.10.4, 12.12.3).
- Estribos Ø3/8": los del cap. 21 para el sistema de su dirección (zona de confinamiento 2h con So, 21.4.4.4 o
  21.5.3.2) llevados a viga de gravedad (``DisenoCortante.estribaje_gravedad``: So + 2.5 cm, 3 estribos menos y el
  resto al doble). Donde el cortante lo pide (Vu > ϕVc; con h > 25 cm, Vu > ϕVc/2, 11.5.6.1) la separación baja a la
  que da 11.5: Av·fy·d/Vs, d/2 o d/4, Av mín. Vu a d de la cara. Sin sismo (sistema «no_sismica»): montaje @.25.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from ..cimentacion.armado import texto_s
from ..core.constantes import PHI_CORTE, TABLA_ACEROS
from ..core.cortante import DisenoCortante
from ..core.materiales import Materiales
from ..core.seccion import GeometriaSeccion
from . import armado as arm
from .diseno import Material, SeccionDiseno, as_flexion, as_maximo, phi_mn

REC_LIBRE = 3.0                       # cm, recubrimiento libre de las chatas (ConfiguracionArmado.rec_libre_chata)
N_CORRIDAS = 2                        # barras corridas por cara
CORRIDAS = ('1/2"', '5/8"')           # primero 1/2"; 5/8" solo si con bastones no alcanza
DIAMETROS = ('1/2"', '5/8"')          # bastones
MAX_BASTONES = 6                      # tope; lo que manda es que entren en la capa
ESTRIBO = '3/8"'
S_MONTAJE = 0.25                      # m, sin sismo
ENTRADA = 0.04                        # m: lo que falta para el fondo del apoyo donde dobla el gancho

Barras = List[Tuple[int, str]]


def _d(h_cm: float, barra: str) -> float:
    return h_cm - REC_LIBRE - TABLA_ACEROS[ESTRIBO]["diam"] - TABLA_ACEROS[barra]["diam"] / 2


def _entra(barras: Sequence[Tuple[int, str]], b_cm: float) -> bool:
    """Una capa: separación libre ≥ db mayor y 2.5 cm (E.060 7.6.1)."""
    dbs = [TABLA_ACEROS[d]["diam"] for k, d in barras for _ in range(k)]
    libre = b_cm - 2 * (REC_LIBRE + TABLA_ACEROS[ESTRIBO]["diam"]) - sum(dbs)
    return len(dbs) <= 1 or libre / (len(dbs) - 1) >= max(2.5, max(dbs)) - 1e-9


def _area(q: Sequence[Tuple[int, str]]) -> float:
    return sum(k * TABLA_ACEROS[d]["area"] for k, d in q)


def _texto(q: Sequence[Tuple[int, str]]) -> str:
    return " + ".join(f"{k}Ø{d}" for k, d in q)


def _mayor(q: Sequence[Tuple[int, str]]) -> str:
    return max(q, key=lambda t: TABLA_ACEROS[t[1]]["diam"])[1]


def _seccion(b_cm: float, h_cm: float, barras: Sequence[Tuple[int, str]]) -> SeccionDiseno:
    return SeccionDiseno(b_cm, b_cm, h_cm, h_cm, _d(h_cm, _mayor(barras)), False)


def _sitio(mu: float, x: float, corridas: Barras, b_cm: float, h_cm: float, mat: Material, positivo: bool) -> Dict[str, Any]:
    """Acero de una cara en un sitio (un apoyo o el centro) para |Mu|: las corridas y, si no bastan, el bastón de menor
    área que entra en la capa. ``cumple`` falso: ni con el mayor bastón (queda el que da más capacidad)."""
    bastones: List[Optional[Tuple[int, str]]] = [None] + sorted(((n, d) for n in range(1, MAX_BASTONES + 1) for d in DIAMETROS),
                                                               key=lambda q: (round(_area([q]), 4), q[0]))
    mejor: Optional[Dict[str, Any]] = None
    for bas in bastones:
        q = list(corridas) + ([bas] if bas else [])
        entra = _entra(q, b_cm)
        if not entra and bas:
            continue
        sec = _seccion(b_cm, h_cm, q)
        calc = as_flexion(mu, sec, mat, positivo)
        amin = 0.7 * math.sqrt(mat.fc) / mat.fy * b_cm * sec.d
        amax = as_maximo(sec, mat, positivo)
        req = None if calc is None else (0.0 if abs(mu) < 1e-9 else calc if calc >= amin else min(amin, 4 / 3 * calc))
        col = _area(q)
        r = {"mu": mu, "x": x, "d": sec.d, "as_calc": calc, "as_min": amin, "as_max": amax, "as_req": req, "as_col": col,
             "barras": _texto(q), "baston": bas, "phi_mn": phi_mn(col, sec, mat, positivo), "sec": sec}
        r["cumple"] = entra and req is not None and col >= req - 1e-9 and col <= amax + 1e-9
        r["entra"] = entra
        if r["cumple"]:
            mejor = r
            break
        if mejor is None or (col <= amax + 1e-9 and r["phi_mn"] > mejor["phi_mn"]):
            mejor = r
    assert mejor is not None
    mejor["dc"] = abs(mu) / mejor["phi_mn"] if mejor["phi_mn"] > 0 else math.inf
    return mejor


def _cara(demandas: Dict[str, Tuple[float, float]], b_cm: float, h_cm: float, mat: Material, positivo: bool
          ) -> Tuple[Barras, Dict[str, Dict[str, Any]]]:
    """Corridas de una cara y el acero de cada sitio (``demandas``: sitio → (|Mu|, x)): 2Ø1/2" corridas con sus
    bastones; si algún sitio no alcanza, 2Ø5/8"."""
    for diam in CORRIDAS:
        corridas: Barras = [(N_CORRIDAS, diam)]
        sitios = {k: _sitio(mu, x, corridas, b_cm, h_cm, mat, positivo) for k, (mu, x) in demandas.items()}
        if all(q["cumple"] for q in sitios.values()):
            break
    return corridas, sitios


def _rotulo(n: int, s_grupo: float, s_resto: float) -> str:
    """Rótulo de estribos de toda la app: 1□Ø3/8":1@.05,6@.125,rto@.25 c/ext."""
    grupo = f"{n}@{texto_s(s_grupo)}," if n > 0 else ""
    return f'1□Ø{ESTRIBO}:1@.05,{grupo}rto@{texto_s(s_resto)} c/ext.'


def _estribos(ss: np.ndarray, vu: np.ndarray, a: float, c: float, b_cm: float, h_cm: float, d: float, db_long: float,
              mat: Material, sistema: str) -> Dict[str, Any]:
    """Estribos de la chata y su verificación por corte (ver el encabezado). ``ss``, ``vu``: diagrama de cara a cara."""
    ln = c - a
    sis = "muros" if sistema == "albanileria" else sistema
    cor = DisenoCortante(Materiales(mat.fc, mat.fy), GeometriaSeccion(b_cm, h_cm, h_cm - d, h_cm - d, REC_LIBRE), ln, sis)
    vc = cor.resistencia_concreto_simplificada(d)
    pvc = PHI_CORTE * vc
    vs_max = 2.1 * math.sqrt(mat.fc) * b_cm * d / 1000
    av = 2 * TABLA_ACEROS[ESTRIBO]["area"]
    base = cor.espaciamientos_normativos(ESTRIBO, 2, 0.0, db_long, d)            # solo las disposiciones del cap. 21
    # Vu a d de cada cara (en una chata más corta que 2d, al centro) y en lo que queda fuera del grupo de cada extremo
    xi, xd = a + d / 100, c - d / 100
    if xd <= xi:
        xi = xd = (a + c) / 2
    v_izq, v_der = abs(float(np.interp(xi, ss, vu))), abs(float(np.interp(xd, ss, vu)))
    dentro = (ss >= xi - 1e-9) & (ss <= xd + 1e-9)
    vu_d = max([v_izq, v_der] + [abs(float(v)) for v in vu[dentro]])

    def fuera(x_e: float) -> float:
        """Mayor |Vu| entre los grupos de los dos extremos (m desde cada cara)."""
        x0, x1 = max(a + x_e, xi), min(c - x_e, xd)
        if x1 <= x0:
            return 0.0
        m = (ss > x0) & (ss < x1)
        return max([abs(float(np.interp(x0, ss, vu))), abs(float(np.interp(x1, ss, vu)))] + [abs(float(v)) for v in vu[m]])

    if base["Lo_cm"] > 0:
        n, s_grupo, s_resto = cor.estribos_gravedad(ESTRIBO, 2, db_long, d, ln, vu_d, fuera)
    else:                                  # sin sismo: montaje, o lo que pida el cortante
        n, s_grupo, s_resto = 0, 0.0, S_MONTAJE * 100
        if vu_d > (pvc if h_cm <= 25 + 1e-9 else 0.5 * pvc) + 1e-9:
            s_resto = min(s_resto, max(2.5, math.floor(cor.separacion_por_corte(vu_d, vc, ESTRIBO, 2, db_long, d) / 2.5 + 1e-9) * 2.5))
    x_e = 0.05 + n * s_grupo / 100 if n else 0.0
    vu_r = fuera(x_e) if n else vu_d

    def phi_vn(s: float) -> float:
        return PHI_CORTE * (vc + min(vs_max, av * mat.fy * d / s / 1000)) if s > 0 else pvc

    vs = max(0.0, vu_d / PHI_CORTE - vc)
    posible = vs <= vs_max + 1e-9 and min(s_resto, s_grupo if n else s_resto) >= 5 - 1e-9
    if n > 0:
        zonas = [{"x0": a, "x1": a + x_e, "s": s_grupo / 100, "phi_vn": phi_vn(s_grupo), "vu": vu_d},
                 {"x0": a + x_e, "x1": c - x_e, "s": s_resto / 100, "phi_vn": phi_vn(s_resto), "vu": vu_r},
                 {"x0": c - x_e, "x1": c, "s": s_grupo / 100, "phi_vn": phi_vn(s_grupo), "vu": vu_d}]
    else:
        zonas = [{"x0": a, "x1": c, "s": s_resto / 100, "phi_vn": phi_vn(s_resto), "vu": vu_d}]
    for z in zonas:
        z["dc"] = z["vu"] / z["phi_vn"] if z["phi_vn"] > 0 else math.inf
    cumple = posible and all(z["dc"] <= 1 + 1e-9 for z in zonas)
    return {"vu": vu_d, "vu_izq": v_izq, "vu_der": v_der, "phi_vc": pvc, "vs": vs, "vs_max": vs_max, "posible": posible, "estribo": ESTRIBO,
            "s": s_resto / 100, "n": n, "s_grupo": s_grupo / 100 if n else 0.0, "s_resto": s_resto / 100,
            "phi_vn": zonas[0]["phi_vn"], "zonas": zonas, "cumple": cumple,
            "texto": _rotulo(n, s_grupo / 100, s_resto / 100) if posible else "—",
            # Los del cap. 21 de los que sale el estribaje de gravedad
            "sismico": {"Lo": base["Lo_cm"] / 100, "So": base["So_adop"] / 100, "n": int(base["cant_conf"]),
                        "resto": base["Snc_adop"] / 100} if base["Lo_cm"] > 0 else None}


def _en(s: np.ndarray, v: np.ndarray, x: float) -> float:
    """Valor del diagrama en x (s puede repetir los nudos: se toma el lado de adentro del tramo)."""
    return float(np.interp(x, s, v))


def disenar(s: Sequence[float], M: Dict[str, Sequence[float]], V: Dict[str, Sequence[float]], caras: Tuple[float, float],
            largo: float, b: float, h: float, mat: Material, f_cm: float, f_cv: float, sistema: str = "porticos",
            envolvente: Optional[Dict[str, np.ndarray]] = None) -> Dict[str, Any]:
    """Diseño de consulta de la chata. ``s``, ``M``, ``V``: diagramas por caso a lo largo de la barra (m desde su
    inicio); ``caras``: sus extremos dibujados (las caras de sus apoyos); ``largo``: la barra; b, h en m; ``sistema``:
    el del proyecto en la dirección de la chata («porticos», «muros», «albanileria» o «no_sismica»); ``envolvente``:
    «Mmax», «Mmin», «Vmax» y «Vmin» últimos en ``s`` (alternancia de la carga viva)."""
    s_ = np.asarray(s, float)
    Mu = f_cm * np.asarray(M["CM"], float) + f_cv * np.asarray(M.get("CV", np.zeros_like(s_)), float)
    Vu = f_cm * np.asarray(V["CM"], float) + f_cv * np.asarray(V.get("CV", np.zeros_like(s_)), float)
    a, c = caras
    ln = c - a
    dentro = (s_ > a + 1e-6) & (s_ < c - 1e-6)

    def entre_caras(v: np.ndarray) -> np.ndarray:
        return np.concatenate([[_en(s_, v, a)], v[dentro], [_en(s_, v, c)]])
    ss = np.concatenate([[a], s_[dentro], [c]])
    mu, vu = entre_caras(Mu), entre_caras(Vu)
    env = {k: entre_caras(v) for k, v in envolvente.items()} if envolvente else None
    mu_max, mu_min = (env["Mmax"], env["Mmin"]) if env else (mu, mu)
    vu_abs = np.maximum(np.abs(env["Vmax"]), np.abs(env["Vmin"])) if env else vu
    b_cm, h_cm = b * 100, h * 100
    # Flexión: el negativo de cada mitad con sus bastones en su apoyo; el positivo, con el suyo al centro
    hay_izq, hay_der = a > 1e-3, largo - c > 1e-3
    # Con un solo apoyo (la chata termina en la losa) todo el negativo es de ese apoyo
    medio = (a + c) / 2 if hay_izq == hay_der else c + 1.0 if hay_izq else a - 1.0
    izq, der = ss <= medio + 1e-9, ss >= medio - 1e-9
    k_izq = int(np.argmin(np.where(izq, mu_min, np.inf))) if izq.any() else 0
    k_der = int(np.argmin(np.where(der, mu_min, np.inf))) if der.any() else len(ss) - 1
    k_pos = int(np.argmax(mu_max))
    corr_sup, sup = _cara({"izq": (min(0.0, float(mu_min[k_izq])) if izq.any() else 0.0, float(ss[k_izq])),
                           "der": (min(0.0, float(mu_min[k_der])) if der.any() else 0.0, float(ss[k_der]))},
                          b_cm, h_cm, mat, False)
    corr_inf, inf = _cara({"centro": (max(0.0, float(mu_max[k_pos])), float(ss[k_pos]))}, b_cm, h_cm, mat, True)
    inf_c = inf["centro"]
    sup_rige = max(sup.values(), key=lambda q: abs(q["mu"]))

    # Barras, en el formato de las franjas: corridas de fondo a fondo de sus apoyos (con gancho) y bastones con su corte
    apoyos = ([{"s0": -a, "s1": a}] if hay_izq else []) + ([{"s0": c, "s1": 2 * largo - c}] if hay_der else [])
    x_ini, x_fin = (-a + ENTRADA if hay_izq else a + 0.03), (2 * largo - c - ENTRADA if hay_der else c - 0.03)
    barras: List[Dict[str, Any]] = []
    for cara, corr, clave in (("sup", corr_sup, "supc"), ("inf", corr_inf, "inf")):
        barras.append({"cara": cara, "corrido": True, "orden": 0, "d": corr[0][1], "n": corr[0][0], "s": None, "as": _area(corr),
                       "texto": _texto(corr), "x0": x_ini, "x1": x_fin, "gancho0": hay_izq, "gancho1": hay_der, "clave": clave, "fijo": False})
    for lado, q in sup.items():
        if not q["baston"]:
            continue
        n, diam = q["baston"]
        dist, m_ = (ss - a, mu_min) if lado == "izq" else ((c - ss)[::-1], mu_min[::-1])
        L = arm.largo_superior(dist, m_, [(_area([q["baston"]]), diam)], q["sec"], mat, ln, as_corrido=_area(corr_sup))[0]
        hay = hay_izq if lado == "izq" else hay_der
        x0, x1 = ((x_ini, min(a + L, c)) if lado == "izq" else (max(c - L, a), x_fin))
        barras.append({"cara": "sup", "apoyo": 0 if lado == "izq" else len(apoyos) - 1, "orden": 1, "d": diam, "n": n, "s": None,
                       "as": _area([q["baston"]]), "texto": _texto([q["baston"]]), "x0": x0, "x1": x1,
                       "gancho0": lado == "izq" and hay, "gancho1": lado == "der" and hay,
                       "largo_izq": L if lado == "der" else 0.0, "largo_der": L if lado == "izq" else 0.0, "clave": f"sup:{lado}", "fijo": False})
    if inf_c["baston"]:
        n, diam = inf_c["baston"]
        x0, x1 = arm.tramo_inferior(ss, mu_max, a, c, phi_mn(_area(corr_inf), inf_c["sec"], mat, True), diam, inf_c["sec"], mat)
        barras.append({"cara": "inf", "tramo": 0, "orden": 1, "d": diam, "n": n, "s": None, "as": _area([inf_c["baston"]]),
                       "texto": _texto([inf_c["baston"]]), "x0": x0, "x1": x1, "gancho0": False, "gancho1": False, "clave": "bast:0", "fijo": False})

    d = min(q["d"] for q in list(sup.values()) + [inf_c])
    db_long = min(TABLA_ACEROS[q["d"]]["diam"] for q in barras)
    corte = _estribos(ss, vu_abs, a, c, b_cm, h_cm, d, db_long, mat, sistema)
    fallas: List[str] = []
    for nombre, q in (("superior", sup_rige), ("inferior", inf_c)):
        if q["cumple"]:
            continue
        if not q["entra"]:
            fallas.append(f"Flexión {nombre}: {q['barras']} no entran en b = {b_cm:g} cm (E.060 7.6.1)")
        elif q["as_req"] is None or q["dc"] > 1 + 1e-9:
            fallas.append(f"Flexión {nombre}: Mu = {abs(q['mu']):.2f} tonf·m > ϕMn = {q['phi_mn']:.2f} tonf·m con "
                          f"{q['barras']} (E.060 10.2)")
        elif q["as_col"] > q["as_max"] + 1e-9:
            fallas.append(f"Flexión {nombre}: As = {q['as_col']:.2f} cm² > As máx = {q['as_max']:.2f} cm² (E.060 10.3.4)")
        else:
            fallas.append(f"Flexión {nombre}: As = {q['as_col']:.2f} cm² < As req. = {q['as_req']:.2f} cm²; no entran más barras (E.060 7.6.1)")
    if not corte["cumple"]:
        z = max(corte["zonas"], key=lambda q: q["dc"])
        if z["dc"] > 1 + 1e-9:
            fallas.append(f"Corte: Vu = {z['vu']:.2f} tonf > ϕVn = {z['phi_vn']:.2f} tonf (E.060 11.1)")
        elif corte["vs"] > corte["vs_max"] + 1e-9:
            fallas.append(f"Corte: Vs = {corte['vs']:.2f} tonf > 2.1·√f'c·b·d = {corte['vs_max']:.2f} tonf (E.060 11.5.7.9)")
        else:
            fallas.append("Corte: los estribos quedan a menos de 5 cm (E.060 11.5)")

    def limpio(q: Dict[str, Any]) -> Dict[str, Any]:
        return {**{k: v for k, v in q.items() if k not in ("sec", "baston", "entra")}, "baston": _texto([q["baston"]]) if q["baston"] else ""}

    def cara(v: float) -> Dict[str, Any]:
        z = corte["zonas"][0]
        return {"vu": v, "phi_vc": corte["phi_vc"], "ensanche": "sin", "phi_vc_final": z["phi_vn"], "largo": 0.0,
                "ladrillos": 0, "dc": v / z["phi_vn"] if z["phi_vn"] > 0 else math.inf}

    sup_s, inf_s = {k: limpio(q) for k, q in sup.items()}, limpio(inf_c)
    flexion = {"izq": {**(sup_s["izq"] if mu_min[0] < 0 else inf_s), "mu": float(mu_min[0]), "x": a},
               "der": {**(sup_s["der"] if mu_min[-1] < 0 else inf_s), "mu": float(mu_min[-1]), "x": c}}
    if mu_max[k_pos] > 1e-6:
        flexion["centro"] = inf_s
    mayor = lambda k: max((q["d"] for q in barras if q["cara"] == k), key=lambda t: TABLA_ACEROS[t]["diam"])          # noqa: E731
    return {
        "b": b, "h": h, "d": d / 100, "caras": [a, c], "apoyos": apoyos,
        "s": ss.tolist(), "Mu": mu.tolist(), "Vu": vu.tolist(), **({"env": {k: v.tolist() for k, v in env.items()}} if env else {}),
        "flexion": flexion, "corte": {"izq": cara(corte["vu_izq"]), "der": cara(corte["vu_der"])},
        "capacidad": {k: arm.capacidad_cara(a, c, barras, k, _seccion(b_cm, h_cm, [(1, mayor(k))]), mat) for k in ("sup", "inf")},
        "capacidad_corte": [[z["x0"], z["x1"], z["phi_vn"]] for z in corte["zonas"]],
        "sup": limpio(sup_rige), "inf": inf_s, "sitios": {"sup_izq": sup_s["izq"], "sup_der": sup_s["der"], "inf": inf_s},
        "cortante": corte, "barras": barras,
        "armado": {"sup": _texto(corr_sup), "inf": _texto(corr_inf), "estribos": corte["texto"],
                   "bastones": {"sup_izq": sup_s["izq"]["baston"], "sup_der": sup_s["der"]["baston"], "inf": inf_s["baston"]}},
        "cumple": not fallas, "fallas": fallas,
    }
