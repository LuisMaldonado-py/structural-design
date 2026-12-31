"""Fachada del diseño de muros (placas) para la app: todo entra y sale como dict serializable a JSON.

- muros_del_edificio: piers del modelo (paños agrupados por nivel y etiqueta).
- seccion_muro: sección de un pier con el armado automático.
- proponer_muro: armado de partida que cumple flexocompresión con las cargas.
- disenar_muro: superficie P-M2-M3 (nominal = SAP «No phi», reducida E.060, probable 1.25fy), momento-curvatura y diseño E.060.
- curva_mc: momento-curvatura para una P y un ángulo.
- enviar_sap: dibuja la sección en el Section Designer de SAP2000.
Sin GUI ni CAD; ETABS y SAP2000 solo se importan al usarse.
"""
from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple
from .etabs.oapi.signo_modal import como_espectral, sismos_firmados

from .etabs.schemas import EdificioDTO
from .muros import (CargaMuro, DisenoMuro, MaterialesMuro, MomentoCurvatura, OpcionesArmado, OpcionesDisenoMuro, Panel,
                    SeccionMuro, seccion_desde_dict, seccion_desde_placas)
from .muros.curvatura import N_PUNTOS_SAP
from .muros.diseno import armar_detallado, estribos_de_partida, proponer_armado
from .muros.seccion import DIAMETROS


def _placas_pier(ed: EdificioDTO, nivel: str, label: str) -> List[Dict[str, Any]]:
    out = []
    for p in ed.placas:
        if p.label != label or getattr(p, "material", "concreto") != "concreto":
            continue
        if p.nivel not in (None, nivel):
            continue
        out.append({"id": p.id, "x1": p.x1, "y1": p.y1, "x2": p.x2, "y2": p.y2, "espesor": p.espesor})
    return out


def muros_del_edificio(ed: EdificioDTO) -> List[Dict[str, Any]]:
    """Piers por nivel: id «nivel|label», paños y espesor; los muros de albañilería no entran."""
    niveles = [n.nombre for n in ed.niveles]
    res: Dict[str, Dict[str, Any]] = {}
    for p in ed.placas:
        if getattr(p, "material", "concreto") != "concreto":
            continue
        for nv in ([p.nivel] if p.nivel else niveles):
            clave = f"{nv}|{p.label}"
            d = res.setdefault(clave, {"id": clave, "nivel": nv, "label": p.label, "paneles": 0, "largo": 0.0})
            d["paneles"] += 1
            d["largo"] += math.hypot(p.x2 - p.x1, p.y2 - p.y1)
    orden = {n: i for i, n in enumerate(niveles)}
    return sorted(res.values(), key=lambda d: (orden.get(d["nivel"], 99), d["label"]))


def _altura_muro(ed: EdificioDTO, label: str) -> float:
    """hm (m): altura total del muro, desde su base hasta su parte superior (E.060 11.10.5, 11.10.10.3 y 21.9.7.4).

    Es la misma en todos los pisos: la del muro completo, no la que queda sobre cada piso (con esa, αc subía en los
    pisos altos y Vc salía hasta un 51 % mayor). Va de la base del nivel más bajo al tope del más alto donde está.
    """
    zs = {n.nombre: n for n in ed.niveles}
    if not zs:
        return 15.0
    # (base del piso, altura del muro en él): un muro que sigue el techo termina antes de su nivel
    tramos = [(n.z - n.altura, p.altura_max_en(n)) for p in ed.placas if p.label == label
              for n in ([zs[p.nivel]] if p.nivel in zs else ed.niveles if p.nivel is None else [])]
    if not tramos:
        return 15.0
    return round(max(z + h for z, h in tramos) - min(z for z, _ in tramos), 3)


def fc_muro(ed: EdificioDTO, id_muro: str) -> Optional[float]:
    """f'c (kgf/cm²) del material del pier en ese nivel, leído de ETABS (None si el modelo no lo trae)."""
    nivel, label = id_muro.split("|", 1)
    return next((p.fc for p in ed.placas if p.label == label and p.nivel in (None, nivel) and p.fc), None)


def ec_muro(ed: EdificioDTO, id_muro: str) -> Optional[float]:
    """Ec (kgf/cm²) del material del pier en ese nivel, leído de ETABS (None: 15000·√f'c)."""
    nivel, label = id_muro.split("|", 1)
    return next((p.Ec for p in ed.placas if p.label == label and p.nivel in (None, nivel) and p.Ec), None)


def alturas_en_muro(ed: EdificioDTO, label: str, nivel: str) -> Dict[str, Any]:
    """Altura del piso `nivel` sobre la base del muro (z_base, m), altura de sus dos primeros pisos (h_dos_pisos, m) y su
    nivel más bajo (nivel_base): la altura crítica de la amplificación del corte (E.060 21.9.5.3)."""
    zs = {n.nombre: (n.z, n.altura) for n in ed.niveles}
    niveles = sorted({p.nivel for p in ed.placas if p.label == label and p.nivel in zs}, key=lambda n: zs[n][0])
    if not niveles:
        return {"z_base": 0.0, "h_dos_pisos": None, "nivel_base": nivel, "continuo_desde_base": True}
    z0 = zs[niveles[0]][0] - zs[niveles[0]][1]
    base_edificio = min(z - h for z, h in zs.values())
    z_piso = zs[nivel][0] - zs[nivel][1] if nivel in zs else z0
    return {"z_base": round(max(z_piso - z0, 0.0), 3), "h_dos_pisos": round(zs[niveles[min(1, len(niveles) - 1)]][0] - z0, 3),
            "nivel_base": niveles[0],
            # 21.9.7.4: el muro nace en la base del edificio (si no, sus bordes se revisan por esfuerzos, 21.9.7.5)
            "continuo_desde_base": z0 <= base_edificio + 0.05}


def _altura_piso(ed: EdificioDTO, nivel: str, label: str = "") -> Optional[float]:
    """hu (m): altura del muro ``label`` en el nivel, entre sus apoyos laterales (E.060 21.9.3.2)."""
    n = next((n for n in ed.niveles if n.nombre == nivel), None)
    if n is None:
        return None
    return round(max((p.altura_max_en(n) for p in ed.placas if p.label == label and p.nivel in (None, nivel)), default=n.altura), 3)


def _materiales(m: Optional[Dict[str, Any]]) -> MaterialesMuro:
    m = m or {}
    return MaterialesMuro.desde(fc=float(m.get("fc", 280)), fy=float(m.get("fy", 4200)), Ec=m.get("Ec"),
                                Es=float(m.get("Es", 2.0e6)))


def seccion_muro(ed: EdificioDTO, id_muro: str, armado: Optional[Dict[str, Any]] = None,
                 angulo: Optional[float] = None) -> SeccionMuro:
    """Sección del pier armada; `angulo` = eje local 2 del pier en ETABS (sin dato: el del paño más largo)."""
    nivel, label = id_muro.split("|", 1)
    placas = _placas_pier(ed, nivel, label)
    sec = seccion_desde_placas(placas, angulo=angulo, nombre=f"{label}_{nivel}")
    return estribos_de_partida(armar_detallado(sec, OpcionesArmado(**(armado or {}))))


def vigas_perpendiculares(ed: EdificioDTO, id_muro: str, sec: SeccionMuro) -> List[Dict[str, Any]]:
    """Vigas del nivel que llegan perpendiculares a un paño del pier (E.060 21.9.3.5): paño, posición a lo largo de él
    (cm, sistema local), ancho de la viga (cm) y momento que transmite en la cara (tonf·m). Con tramos a los dos lados, la
    diferencia de los momentos de las caras en el sentido más desfavorable de las envolventes."""
    nivel = id_muro.split("|", 1)[0]
    a = math.radians(sec.angulo)
    ca, sa = math.cos(a), math.sin(a)
    ox, oy = sec.origen

    def local(X: float, Y: float) -> Tuple[float, float]:
        dx, dy = (X - ox) * 100.0, (Y - oy) * 100.0
        return dx * ca + dy * sa, -dx * sa + dy * ca

    out: List[Dict[str, Any]] = []
    for v in ed.vigas:
        if v.nivel != nivel:
            continue
        L = math.hypot(v.x2 - v.x1, v.y2 - v.y1)
        if L < 1e-6:
            continue
        ux, uy = (v.x2 - v.x1) / L, (v.y2 - v.y1) / L
        lu = (ux * ca + uy * sa, -ux * sa + uy * ca)           # dirección de la viga en el sistema local
        tramos, s = v.viga.tramos, 0.0
        for k, ap in enumerate(v.viga.apoyos):
            centro = s + ap.dimension_paralela / 2.0
            s += ap.dimension_paralela + (tramos[k].L_n if k < len(tramos) else 0.0)
            if ap.tipo != "placa":
                continue
            px, py = local(v.x1 + ux * centro, v.y1 + uy * centro)
            for p in sec.paneles:
                dx, dy = p.dir
                if abs(dx * lu[0] + dy * lu[1]) > 0.3:          # no es perpendicular al paño
                    continue
                u = (px - p.x1) * dx + (py - p.y1) * dy
                w = -(px - p.x1) * dy + (py - p.y1) * dx
                if not (-1.0 <= u <= p.largo + 1.0 and abs(w) <= p.t / 2.0 + 5.0):
                    continue
                izq, der = (tramos[k - 1] if k > 0 else None), (tramos[k] if k < len(tramos) else None)
                mi = (izq.Mmax[-1], izq.Mmin[-1]) if izq is not None and izq.Mmax else None
                md = (der.Mmax[0], der.Mmin[0]) if der is not None and der.Mmax else None
                if mi and md:
                    mu = max(abs(mi[0] - md[1]), abs(mi[1] - md[0]))
                else:
                    mu = max((abs(m) for m in (mi or md or (0.0, 0.0))), default=0.0)
                b = (der or izq).b if (der or izq) is not None else v.b
                # El nombre de la sección en ETABS del tramo que llega (como las plantas); sin él, sus medidas
                kt = k if der is not None else k - 1
                nombre = (v.secciones[kt] if 0 <= kt < len(v.secciones) else "") or "V ({}x{})".format(f"{b / 100:.2f}".lstrip("0"), f"{(der or izq).h / 100:.2f}".lstrip("0"))
                out.append({"viga": nombre, "panel": p.id, "s": round(u, 1), "b": float(b), "Mu": round(mu, 3)})
                break
    return out


def seccion_libre(paneles: List[Dict[str, Any]], armado: Optional[Dict[str, Any]] = None,
                  nombre: str = "") -> SeccionMuro:
    """Sección dibujada en la app (sin ETABS): paños en cm ({id, x1, y1, x2, y2, t}) con armado automático, como un pier
    importado: zonas de borde en los extremos y encuentros, malla entre ellas y los estribos de partida."""
    if not paneles:
        raise ValueError("La sección no tiene paños: dibuje al menos uno.")
    ps = [Panel(str(q["id"]), float(q["x1"]), float(q["y1"]), float(q["x2"]), float(q["y2"]), float(q["t"])) for q in paneles]
    if any(math.hypot(q.x2 - q.x1, q.y2 - q.y1) < 1.0 or q.t <= 0 for q in ps):
        raise ValueError("Cada paño necesita largo y espesor mayores que cero.")
    sec = SeccionMuro(ps, nombre=nombre)
    return estribos_de_partida(armar_detallado(sec, OpcionesArmado(**(armado or {}))))


def proponer_muro(seccion: Dict[str, Any], materiales: Dict[str, Any], cargas: List[Dict[str, Any]],
                  armado: Optional[Dict[str, Any]] = None) -> SeccionMuro:
    """Armado de partida con las cargas (diseno.proponer_armado) sobre los paños de la sección: solo flexocompresión. Descarta
    el armado anterior."""
    sec = seccion_desde_dict(seccion)
    arm = OpcionesArmado(**{k: v for k, v in (armado or {}).items() if k in OpcionesArmado.__dataclass_fields__})
    return proponer_armado(sec, _materiales(materiales), cargas_desde_dicts(cargas), arm)


def geometria_seccion(seccion: Dict[str, Any]) -> Dict[str, Any]:
    """Rearma el contorno de una sección editada (unión de sus paños) y la recentra en su centroide, conservando sus
    zonas y barras (desplazadas igual): para seguir dibujando paños sobre una sección ya armada."""
    return seccion_desde_dict(seccion).to_dict()


def cargas_desde_dicts(cargas: List[Dict[str, Any]]) -> List[CargaMuro]:
    out = []
    for c in cargas:
        out.append(CargaMuro(combo=str(c.get("combo", "")), P=float(c.get("P", 0.0)), M2=float(c.get("M2", 0.0)),
                             M3=float(c.get("M3", 0.0)), V2=float(c.get("V2", 0.0)), V3=float(c.get("V3", 0.0)),
                             ubicacion=str(c.get("ubicacion", "Bottom")), sismica=c.get("sismica"),
                             direccion=c.get("direccion"), P_cm=c.get("P_cm"), z_base=c.get("z_base")))
    return out


def combinar_casos(fc: Dict[str, Any], firmados: Optional[set] = None) -> List[Dict[str, Any]]:
    """Combinaciones de la E.060 (9.2) del pier con sus fuerzas por caso [P, V2, V3, T, M2, M3] en la base del entrepiso
    (CM, CV, SX, SY y, si se asignó, SZ), como en columnas: 1.4CM + 1.7CV, 1.25(CM + CV) ± CS y 0.9CM ± CS, cada sismo
    con su dirección (X o Y). Así se sabe qué combinaciones tienen sismo y en qué dirección, sin depender de sus
    nombres. Convención de ETABS → P con compresión +."""
    from .columnas.config import COMBINACIONES_E060
    firmados = firmados or set()
    # El sismo espectral firmado con el modo dominante (para la cimentación) vuelve a como lo da ETABS, todo positivo, y se
    # combina con +S y −S: el flujo de diseño de Luis para placas
    caso = lambda k: (como_espectral if k in firmados else list)([float(x) for x in (fc.get(k) or [0.0] * 6)[:6]])  # noqa: E731  P, V2, V3, T, M2, M3
    cm, cv = caso("CM"), caso("CV")
    sismos = [s for s in ("SX", "SY") if fc.get(s)]
    verticales = [1.0, -1.0] if fc.get("SZ") else [0.0]
    sz = caso("SZ")
    out: List[Dict[str, Any]] = []

    def fila(nombre: str, v: List[float], direccion: Optional[str]) -> None:
        out.append({"combo": nombre, "P": round(-v[0], 3), "V2": round(v[1], 3), "V3": round(v[2], 3),
                    "M2": round(v[4], 3), "M3": round(v[5], 3), "ubicacion": "Bottom", "sismica": direccion is not None,
                    "direccion": direccion, "P_cm": round(-cm[0], 3)})
    for nombre, a, b, s in COMBINACIONES_E060:
        if s == 0.0:
            fila(nombre.replace(" ", ""), [a * x + b * y for x, y in zip(cm, cv)], None)
            continue
        for k in sismos:
            sv = caso(k)
            for z in verticales:
                txt = nombre.replace("CS", k).replace(" ", "") + ({1.0: "+SZ", -1.0: "-SZ"}.get(z, ""))
                fila(txt, [a * x + b * y + s * w + z * q for x, y, w, q in zip(cm, cv, sv, sz)], k[1])
    return out


def cargas_modelo(ed: EdificioDTO, id_muro: str) -> List[Dict[str, Any]]:
    """Cargas del pier desde el modelo importado: sus fuerzas por caso (CM, CV, SX, SY, SZ asignados al importar)
    combinadas con la E.060 (combinar_casos). Vacío si el pier no trae fuerzas por caso (entonces se usan las de ejemplo)."""
    nivel, label = id_muro.split("|", 1)
    pl = next((p for p in ed.placas if p.label == label and p.nivel in (None, nivel) and p.fuerzas_casos), None)
    if pl is None:
        return []
    return combinar_casos(pl.fuerzas_casos, sismos_firmados(ed.info))


def desplazamiento_modelo(ed: EdificioDTO, label: str) -> Optional[Dict[str, float]]:
    """Desplazamiento elástico del tope del pier con el sismo reducido (m), leído al importar: {"x": SX en U1, "y": SY en
    U2}. None si el modelo no lo trae (sin pier, sin SX/SY asignados o importado antes)."""
    d = ((ed.info or {}).get("desplazamiento_tope_piers") or {}).get(label)
    if not d:
        return None
    out = {e: float(d[k]) for e, k in (("x", "SX"), ("y", "SY")) if d.get(k) is not None}
    return out or None


def cargas_demo(ed: EdificioDTO, id_muro: str, sec: SeccionMuro) -> List[Dict[str, Any]]:
    """Sin ETABS: cargas de ejemplo a partir de la envolvente axial del pier (marcadas como «demo»)."""
    nivel, label = id_muro.split("|", 1)
    pl = next((p for p in ed.placas if p.label == label and p.nivel in (None, nivel) and p.fuerzas), None)
    Pmax = Pmin = 0.0
    if pl and pl.fuerzas:
        Pmax = -min(pl.fuerzas.get("P_min", [0.0]))      # compresión +
        Pmin = -max(pl.fuerzas.get("P_max", [0.0]))
    Pg = max(Pmax, 0.05 * 280 * sec.area / 1000)
    xmin, _, xmax, _ = sec.limites()
    M = 0.25 * Pg * (xmax - xmin) / 100.0
    H = max((n.z for n in ed.niveles), default=10.0)
    V = M / max(0.6 * H, 1.0)          # brazo de corte: 0.6 de la altura total
    return [
        {"combo": "1.4CM+1.7CV (demo)", "P": round(Pg, 2), "M3": round(0.05 * M, 2), "V2": round(0.05 * V, 2), "sismica": False},
        {"combo": "1.25(CM+CV)+SX (demo)", "P": round(0.85 * Pg, 2), "M3": round(M, 2), "V2": round(V, 2), "sismica": True},
        {"combo": "1.25(CM+CV)-SX (demo)", "P": round(0.85 * Pg, 2), "M3": round(-M, 2), "V2": round(-V, 2), "sismica": True},
        {"combo": "0.9CM+SX (demo)", "P": round(max(0.55 * Pg, Pmin), 2), "M3": round(M, 2), "V2": round(V, 2), "sismica": True},
        {"combo": "0.9CM-SX (demo)", "P": round(max(0.55 * Pg, Pmin), 2), "M3": round(-M, 2), "V2": round(-V, 2), "sismica": True},
    ]


def _json(o: Any) -> Any:
    """Convierte numpy (bool, float, arrays) y tuplas a tipos JSON."""
    import numpy as np
    if isinstance(o, dict):
        return {k: _json(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_json(v) for v in o]
    if isinstance(o, np.ndarray):
        return [_json(v) for v in o.tolist()]
    if isinstance(o, np.bool_):
        return bool(o)
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, (float, np.floating)):
        f = float(o)
        return f if math.isfinite(f) else None
    return o


def disenar_muro(seccion: Dict[str, Any] | SeccionMuro, materiales: Dict[str, Any], cargas: List[Dict[str, Any]],
                 opciones: Optional[Dict[str, Any]] = None, mc: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Diseño completo. `mc`: {"P": tonf, "theta": grados, "n": puntos, "phi_max": 1/m} para la curva momento-curvatura
    mostrada (n y phi_max como «No. of Points» y «Max Curvature» de SAP; sin ellos, 20 puntos y φ máx automático)."""
    sec = seccion if isinstance(seccion, SeccionMuro) else seccion_desde_dict(seccion)
    mat = _materiales(materiales)
    op = OpcionesDisenoMuro(**{k: v for k, v in (opciones or {}).items() if k in OpcionesDisenoMuro.__dataclass_fields__})
    cs = cargas_desde_dicts(cargas)
    dis = DisenoMuro(sec, mat, cs, op)
    res = dis.disenar()
    sup = dis.sup
    superficie = {
        "resumen": sup.resumen(),
        "curvas": [c.to_dict() for c in sup.curvas],
        "M3": {
            "nominal": sup.diagrama_eje("M3", "nominal"),
            "reducido": sup.diagrama_eje("M3", "reducido"),
            "probable": sup.diagrama_eje("M3", "probable"),
        },
        "M2": {
            "nominal": sup.diagrama_eje("M2", "nominal"),
            "reducido": sup.diagrama_eje("M2", "reducido"),
            "probable": sup.diagrama_eje("M2", "probable"),
        },
    }
    # curva M-φ: la pedida o la de la combinación sísmica con mayor P
    if mc is None:
        sis = [c for c in cs if c.es_sismica] or cs
        cr = max(sis, key=lambda c: c.P) if sis else None
        th = 0.0 if (cr is None or cr.M3 >= 0) else 180.0
        mc = {"P": cr.P if cr else 0.0, "theta": th}
    curva = dis.mc.curva(float(mc.get("P", 0.0)), float(mc.get("theta", 0.0)), **_puntos_mc(mc)).to_dict()
    return _json({"seccion": sec.to_dict(), "materiales": mat.to_dict(), "superficie": superficie,
                  "momento_curvatura": curva, "cargas": cargas, **res})


def _puntos_mc(mc: Dict[str, Any]) -> Dict[str, Any]:
    """n y φ máx de la tabla M-φ (por defecto, los de SAP)."""
    n, pm = mc.get("n"), mc.get("phi_max")
    return {"n": min(max(int(n), 2), 400) if n else N_PUNTOS_SAP, "phi_max": float(pm) if pm else None}


def curva_mc(seccion: Dict[str, Any], materiales: Dict[str, Any], P: float, theta: float, n: Optional[int] = None,
             phi_max: Optional[float] = None) -> Dict[str, Any]:
    sec = seccion_desde_dict(seccion)
    mat = _materiales(materiales)
    return _json(MomentoCurvatura(sec, mat).curva(P, theta, **_puntos_mc({"n": n, "phi_max": phi_max})).to_dict())


def enviar_sap(seccion: Dict[str, Any], materiales: Dict[str, Any], nombre: str = "") -> Dict[str, Any]:
    from .muros.sap2000 import enviar_seccion
    sec = seccion_desde_dict(seccion)
    mat = _materiales(materiales)
    return _json(enviar_seccion(sec, mat, nombre or sec.nombre))


def cargas_etabs(id_muro: str, casos: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Fuerzas del pier leídas en vivo del ETABS abierto: sus casos CM, CV, SX, SY (y SZ) asignados al importar el
    modelo, combinados con la E.060 igual que las del modelo importado (combinar_casos)."""
    from .etabs.oapi.conector import ConectorEtabs
    from .etabs.oapi.extractor_completo import ExtractorEtabsCompleto
    from .muros.etabs_piers import angulo_pier, combos_etabs
    casos = {k: v for k, v in (casos or {}).items() if v}
    if not all(casos.get(k) for k in ("CM", "CV")) or not any(casos.get(k) for k in ("SX", "SY")):
        raise ValueError("Faltan los casos del modelo: asigne CM, CV, SX y SY al importar de ETABS; con ellos se arman las "
                         "combinaciones de la placa.")
    nivel, label = id_muro.split("|", 1)
    con = ConectorEtabs()
    m = con.conectar(intentar_abrir_si_falla=False)
    try:
        m.SetPresentUnits(12)   # tonf, m
        ext = ExtractorEtabsCompleto(m, extraer_fuerzas=False)
        fc = ext._extraer_casos_piers(casos, combos_etabs(m)).get(f"{nivel}|{label}", {})
        return {"cargas": combinar_casos(fc) if fc else [], "angulo": angulo_pier(m, label, nivel),
                "avisos": list(ext.advertencias)}
    finally:
        con.desconectar()


def diametros() -> List[str]:
    return list(DIAMETROS)
