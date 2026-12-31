"""Envío de la sección del muro al Section Designer de SAP2000 (COM, OAPI v24) y lectura de sus resultados copiados.

Qué hace `enviar_seccion`:
1. Unidades kgf-cm-C (14).
2. Concreto: material nuevo con f'c y Ec de la app; la parte no lineal queda como SAP la define por defecto
   (Mander, ε'c = 2·f'c/Ec, εu = 0.005, pendiente final −0.1). Se lee lo que SAP asigna y solo se cambia f'c.
   Con esos materiales, el M-φ del SD y el de la app (curvatura.py) dan la misma tabla.
3. Acero: material de refuerzo nuevo con fy y Es; fu = 1.5·fy y lo demás por defecto de SAP («Simple»,
   εsh = 0.01, εsu = 0.09). Esperados (fye, fue) = 1.1 × nominales, como SAP.
4. Tamaños de barra con los nombres de la app (3/8", 1/2", ...).
5. Sección SD: un polígono por contorno (material concreto, curva por defecto; el de un núcleo cerrado, partido en
   polígonos sin hueco) y una barra puntual por barra.
   En el SD el eje local 2 es +Y y el 3 es −X (verificado en SAP v24: «Angle from X to 2-Axis = 90»), así que
   cada punto (x2, x3) de la app va a (X, Y)_SD = (−x3, x2). Origen en el centroide.
6. Área de las barras: SetReinfSingle deja BarArea = 0 (el SD no ve el acero, la superficie queda deshabilitada y
   SAP puede cerrarse al recalcular). Se completa por la tabla editable «Section Designer Properties 17».

No usa ETABS ni la interfaz de la app. Requiere SAP2000 abierto.
"""
from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Tuple

from .materiales import MaterialesMuro
from .seccion import DIAMETROS, SeccionMuro

UNIDADES_KGF_CM = 14
PROGID = "CSI.SAP2000.API.SapObject"


def conectar_sap() -> Any:
    """SapModel de la instancia de SAP2000 abierta."""
    import comtypes.client  # import perezoso: el motor no depende de COM
    try:
        obj = comtypes.client.GetActiveObject(PROGID)
    except OSError as e:
        raise RuntimeError("No hay una instancia de SAP2000 abierta (o no está registrada para la API).") from e
    return obj.SapModel


def _ok(ret: Any) -> bool:
    if isinstance(ret, (list, tuple)):
        ret = ret[-1]
    return ret == 0


def nombre_concreto(fc: float) -> str:
    return f"MURO_fc{fc:g}"


def nombre_acero(fy: float) -> str:
    return f"MURO_fy{fy:g}"


def crear_materiales(m: Any, mat: MaterialesMuro) -> Tuple[str, str]:
    pm = m.PropMaterial
    con, ac = mat.concreto, mat.acero
    nc, na = nombre_concreto(con.fc), nombre_acero(ac.fy)
    pm.SetMaterial(nc, 2)
    pm.SetMPIsotropic(nc, con.ec, 0.2, 9.9e-6)
    oc = pm.GetOConcrete_1(nc)
    # f'c de la app; ε'c como SAP la fija por defecto (2·f'c/Ec); el resto tal como lo deja SAP
    if not _ok(pm.SetOConcrete_1(nc, con.fc, False, 0.0, oc[3], oc[4], con.e0, oc[6], oc[7], 0.0, 0.0)):
        raise RuntimeError("SAP2000 no aceptó el concreto.")
    pm.SetMaterial(na, 6)
    pm.SetMPUniaxial(na, ac.Es, 1.17e-5)
    orb = pm.GetORebar_1(na)
    if not _ok(pm.SetORebar_1(na, ac.fy, ac.fu_, 1.1 * ac.fy, 1.1 * ac.fu_, orb[4], orb[5], orb[6], orb[7],
                              orb[8], orb[9])):
        raise RuntimeError("SAP2000 no aceptó el acero.")
    return nc, na


def leer_materiales(m: Any, nc: str, na: str) -> Dict[str, Any]:
    """Parámetros no lineales que SAP tiene asignados (para comprobar que coinciden con la app)."""
    pm = m.PropMaterial
    oc = pm.GetOConcrete_1(nc)
    orb = pm.GetORebar_1(na)
    iso = pm.GetMPIsotropic(nc)
    return {"concreto": {"fc": oc[0], "SSType": oc[3], "eps_c0": oc[5], "eps_u": oc[6], "final_slope": oc[7],
                         "Ec": iso[0]},
            "acero": {"fy": orb[0], "fu": orb[1], "fye": orb[2], "fue": orb[3], "SSType": orb[4],
                      "eps_sh": orb[6], "eps_su": orb[7], "final_slope": orb[8]}}


def crear_barras(m: Any) -> None:
    pr = m.PropRebar
    for nombre, (area, d) in DIAMETROS.items():
        pr.SetProp(nombre, area, d)


TABLA_BARRAS_SD = "Section Designer Properties 17 - Shape Reinforcing Single"


def completar_areas_barras(m: Any) -> int:
    """Llena BarArea de todas las barras puntuales del SD con el área de su diámetro (unidades actuales)."""
    dt = m.DatabaseTables
    r = dt.GetTableForEditingArray(TABLA_BARRAS_SD, "", 0, [], 0, [])
    if r[-1] != 0 or not r[2]:
        return 0
    ver, campos, n, datos = r[0], list(r[1]), int(r[2]), list(r[3])
    nf = len(campos)
    ia, isz = campos.index("BarArea"), campos.index("BarSize")
    areas: Dict[str, float] = {}
    cambios = 0
    for i in range(n):
        s = datos[i * nf + isz]
        if s not in areas:
            g = m.PropRebar.GetProp(s)
            areas[s] = float(g[0]) if g[-1] == 0 else 0.0
        try:
            actual = float(datos[i * nf + ia] or 0)
        except ValueError:
            actual = 0.0
        if actual <= 0 and areas[s] > 0:
            datos[i * nf + ia] = repr(areas[s])
            cambios += 1
    if not cambios:
        return 0
    if not _ok(dt.SetTableForEditingArray(TABLA_BARRAS_SD, ver, campos, n, datos)):
        raise RuntimeError("SAP2000 no aceptó las áreas de las barras (tabla del Section Designer).")
    ap = dt.ApplyEditedTables(True, 0, 0, 0, 0, "")
    if not _ok(ap) or ap[0] or ap[1]:
        raise RuntimeError(f"SAP2000 rechazó las áreas de las barras: {ap[4][-400:] if len(ap) > 4 else ap}")
    return cambios


def nombre_seccion(nombre: str) -> str:
    limpio = re.sub(r"[^A-Za-z0-9_\-]", "_", nombre or "MURO")
    return limpio[:30] or "MURO"


def enviar_seccion(sec: SeccionMuro, mat: MaterialesMuro, nombre: str = "", m: Any = None) -> Dict[str, Any]:
    """Dibuja la sección (contorno + barras) en un Section Designer nuevo. Devuelve lo creado."""
    m = m or conectar_sap()
    if m.GetModelIsLocked():
        m.SetModelIsLocked(False)
    unidades = m.GetPresentUnits()
    m.SetPresentUnits(UNIDADES_KGF_CM)
    try:
        nc, na = crear_materiales(m, mat)
        crear_barras(m)
        ns = nombre_seccion(nombre or sec.nombre)
        pf = m.PropFrame
        if ns in (pf.GetNameList()[1] or ()):
            pf.Delete(ns)                                 # se reemplaza la sección anterior del mismo nombre
        if not _ok(pf.SetSDSection(ns, nc, 2)):          # 2 = columna de concreto (verificación)
            raise RuntimeError(f"SAP2000 no creó la sección '{ns}'.")
        sd = pf.SDShape
        for k, poly in enumerate(sec.poligonos_macizos, start=1):   # sin huecos: un núcleo cerrado va en varias piezas
            X = [-p[1] for p in poly]                      # X_SD = −x3
            Y = [p[0] for p in poly]                       # Y_SD = x2
            r = sd.SetPolygon(ns, f"Muro{k}", nc, "Default", len(X), X, Y, [0.0] * len(X), -1, False, "")
            if not _ok(r):
                raise RuntimeError("SAP2000 no aceptó el polígono del muro.")
        if getattr(sec, "diametro", 0.0):                   # columna circular dibujada (columnas/seccion_libre.py)
            if not _ok(sd.SetSolidCircle(ns, "Circulo", nc, "Default", 0.0, 0.0, sec.diametro, -1, False)):
                raise RuntimeError("SAP2000 no aceptó el círculo de la sección.")
        fallas = 0
        for b in sec.barras:
            if not _ok(sd.SetReinfSingle(ns, f"B{b.id}", -b.y, b.x, b.d, na)):
                fallas += 1
        completar_areas_barras(m)
        return {"seccion": ns, "concreto": nc, "acero": na, "barras": len(sec.barras) - fallas,
                "fallas": fallas, "materiales_sap": leer_materiales(m, nc, na),
                "modelo": m.GetModelFilename() or "(sin guardar)"}
    finally:
        m.SetPresentUnits(unidades)


# ------------------------------------------------- resultados copiados de SAP
def leer_copy_all(texto: str) -> List[Tuple[float, float, float]]:
    """Puntos (P, M2, M3) del texto que deja «Edit > Copy All» del diagrama de interacción del SD.

    Acepta tabulaciones o espacios; ignora encabezados. Las unidades son las de SAP al copiar (usar tonf-m).
    """
    pts = []
    for linea in texto.splitlines():
        nums = re.findall(r"-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?", linea.replace(",", ""))
        if len(nums) >= 3:
            v = [float(x) for x in nums[-3:]]
            pts.append((v[0], v[1], v[2]))
    return pts


def leer_copy_all_sd(texto: str) -> Dict[float, List[Tuple[float, float, float]]]:
    """«Edit > Copy All» del SD v24: encabezado «Curve k <tab> θ degrees» y filas con (P, M2, M3) por curva en columnas.

    Devuelve {θ: [(P, M2, M3), ...]} con P de tracción positiva, en las unidades de SAP al copiar.
    """
    lineas = [l for l in re.split(r"\r\n|\r|\n", texto) if l.strip()]
    thetas = [float(x) for x in re.findall(r"(-?\d+(?:\.\d+)?)\s*degrees", lineas[0])] if lineas else []
    curvas: Dict[float, List[Tuple[float, float, float]]] = {t: [] for t in thetas}
    for l in lineas[1:]:
        celdas = [c for c in l.split("\t")]
        nums = [c for c in celdas if c.strip()]
        if len(nums) < 1 + 3 * len(thetas):
            continue
        v = [float(x) for x in nums[1:1 + 3 * len(thetas)]]
        for k, t in enumerate(thetas):
            curvas[t].append((v[3 * k], v[3 * k + 1], v[3 * k + 2]))
    return curvas


def comparar_por_angulo(app_curvas: Dict[float, Tuple[List[float], List[float], List[float]]],
                        sap: Dict[float, List[Tuple[float, float, float]]]) -> Dict[str, Any]:
    """Para cada punto de SAP: momento de la app a la misma P y ángulo (interpolado en su curva) contra el de SAP.

    app_curvas: {θ: (P tracción +, M2, M3)}. Error relativo al mayor |M| de la curva de SAP de ese ángulo.
    """
    import numpy as np
    filas = []
    for t, pts in sap.items():
        if t not in app_curvas:
            continue
        P, M2, M3 = (np.asarray(a, float) for a in app_curvas[t])
        mmax = max(max(math.hypot(p[1], p[2]) for p in pts), 1e-9)
        ptope = min(p[0] for p in pts)                     # tope 0.80·Po (compresión = P más negativa)
        # tramo útil de la app: desde la esquina del tope (último punto con P = tope) hasta la tracción pura
        en_tope = np.nonzero(P <= ptope + 1e-6)[0]
        i0 = int(en_tope[-1]) if len(en_tope) else 0
        Pc, M2c, M3c = P[i0:], M2[i0:], M3[i0:]
        orden = np.argsort(Pc, kind="stable")
        for k, (ps, m2s, m3s) in enumerate(pts):
            if not (Pc.min() - 1e-6 <= ps <= Pc.max() + 1e-6):
                continue
            if abs(ps - ptope) < 1e-6 and math.hypot(m2s, m3s) < 1e-6:
                continue                                    # punto de compresión pura sobre el tope (M = 0)
            if abs(ps - ptope) < 1e-6:
                m2a, m3a = float(M2c[0]), float(M3c[0])     # esquina del tope
            else:
                m2a = float(np.interp(ps, Pc[orden], M2c[orden]))
                m3a = float(np.interp(ps, Pc[orden], M3c[orden]))
            err = math.hypot(m2a - m2s, m3a - m3s) / mmax
            filas.append({"theta": t, "P": ps, "M2_sap": m2s, "M3_sap": m3s, "M2_app": round(m2a, 4),
                          "M3_app": round(m3a, 4), "error": err})
    errs = [f["error"] for f in filas]
    return {"puntos": len(filas), "error_max": max(errs, default=0.0),
            "error_medio": sum(errs) / len(errs) if errs else 0.0, "filas": filas}


def comparar_superficie(app_tabla: List[Dict[str, Any]], sap_pts: List[Tuple[float, float, float]]) -> Dict[str, float]:
    """Distancia de cada punto de SAP a la curva de la app del mismo meridiano (error relativo máximo y medio)."""
    import numpy as np
    errs = []
    escala = max(max(abs(p[0]) for p in sap_pts), 1.0)
    curvas = [np.column_stack([c["P"], c["M2"], c["M3"]]) for c in app_tabla]
    for p in sap_pts:
        q = np.array(p)
        mejor = math.inf
        for cv in curvas:
            for a, b in zip(cv[:-1], cv[1:]):
                ab = b - a
                t = float(np.clip(np.dot(q - a, ab) / max(np.dot(ab, ab), 1e-12), 0, 1))
                mejor = min(mejor, float(np.linalg.norm(q - (a + t * ab))))
        errs.append(mejor / escala)
    return {"error_max": max(errs) if errs else 0.0, "error_medio": sum(errs) / len(errs) if errs else 0.0,
            "puntos": len(errs)}
