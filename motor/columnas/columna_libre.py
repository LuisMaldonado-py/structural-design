# -*- coding: utf-8 -*-
"""Columnas del modelo de sección no típica (forma «P»: trapecio, H, cruz, polígono…).

El acero no lo decide el motor: la app envía la sección armada, como en una sección dibujada (seccion_libre.py), con varias
propuestas de menor a mayor acero o la que editó el usuario. Se verifica lo mismo que en las demás columnas, con sus mismas
funciones: esbeltez, flexocompresión (D/C de la superficie P-M-M), cuantía, cortante por capacidad, separaciones (Lo, So, S),
Ash y nudo, apoyo lateral de las barras, hx y empalme. Los paneles convexos de la sección hacen de brazos, como en T y L.

La sección llega con la esquina de su caja en (0, 0) y se calcula y se devuelve con el centro de la caja en (0, 0), como el
contorno del modelo y como la leen la planta, el 3D y el plano. cm, tonf y tonf·m; P > 0 en compresión.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, replace
from typing import Any, Dict, List, Optional, Sequence, Tuple

from ..columnas_engine import (CASO_VERTICAL, CASOS, EXTREMOS, _base_json, _cerrar_resultado, _ejes_alineados, _miembros_grupo, _r,
                               _validar_columna, _verificaciones, altura_libre, cargas_extremo, grupo_armado, lleva_empalme, opciones_de,
                               texto_seccion)
from ..etabs.oapi.signo_modal import sismos_firmados
from ..etabs.schemas import ColumnaDTO, ConfiguracionColumnas, EdificioDTO
from . import confinamiento as conf
from .cargas import CargasServicio, Fuerzas, combinaciones
from .config import CriterioDC, OpcionesDiseno, ParametrosMotor
from .cortante import ResultadoCorte
from .diseno import Columna, ResultadoDiseno, _juntar_estribos, _separar_por_direccion, motor_de, nucleo_resiste
from .empalmes import empalme
from .esbeltez import pandeo
from .estribos import ash_total
from .materiales import Materiales
from .seccion_libre import (RHO_MAX, RHO_MIN, Analisis, SeccionLibre, analisis_json, biaxial_libre, estribos_exteriores, evaluar, momentos_magnificados,
                            piezas_de, seccion_de)
from .verificaciones import hx_maximo, separacion, soporte_lateral

# Campo de la app (nombres de ETABS) → fuerza del motor
CAMPOS = {"P": "P", "M33": "My", "M22": "Mx", "V2": "Vx", "V3": "Vy"}
DIFERENCIA_CONTORNO = 0.005          # fracción del área que puede diferir la sección armada de la del modelo


@dataclass
class Entrada:
    """Lo que el modelo da para una columna, con los valores que el usuario cambió a mano."""
    hn: float
    h_viga: float
    cargas: Dict[str, CargasServicio]
    hn_modelo: float
    cargas_modelo: Dict[str, Dict[str, Dict[str, float]]]
    mat: Materiales
    op: OpcionesDiseno
    params: ParametrosMotor


class ResultadoLibre(ResultadoDiseno):
    """Las verificaciones de las demás columnas. La flexocompresión es una sola: la de la superficie P-M-M."""

    @property
    def verificaciones(self) -> List[Tuple[str, Optional[float], bool]]:
        out = [v for v in super().verificaciones if v[0] not in ("Flexocompresión P-Mx", "Flexocompresión P-My")]
        return out if self.columna.elementos else out + [("Sin estribos", None, False)]


def entrada_de(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas, ajustes: Optional[Dict[str, Any]] = None) -> Entrada:
    """``ajustes``: {"hn": m, "inf.CM.P": tonf, …}; lo que falta (o es None) es lo del modelo."""
    hn_modelo, h_viga = altura_libre(col, edificio, config)
    firmados = sismos_firmados(edificio.info) if edificio is not None else []
    cargas = {e: cargas_extremo(col, e, firmados) for e in EXTREMOS}
    modelo = {e: {k: {c: _r(getattr(f, a), 3) for c, a in CAMPOS.items()} for k in (*CASOS, CASO_VERTICAL) for f in (getattr(q, k),) if f is not None}
              for e, q in cargas.items()}
    puestos = {k: float(v) for k, v in (ajustes or {}).items() if v is not None}
    hn = puestos.pop("hn", hn_modelo)
    if hn <= 0:
        raise ValueError("La altura libre hn debe ser mayor que cero.")
    for k, v in puestos.items():
        e, caso, campo = ([*k.split("."), "", ""])[:3]
        if e not in cargas or caso not in (*CASOS, CASO_VERTICAL) or campo not in CAMPOS:
            raise ValueError(f"Valor cambiado a mano que no corresponde a ninguna fuerza: {k}.")
        setattr(cargas[e], caso, replace(getattr(cargas[e], caso) or Fuerzas(), **{CAMPOS[campo]: v}))
    return Entrada(hn, h_viga, cargas, hn_modelo, modelo, Materiales(fc=col.fc or config.fc, fy=col.fy or config.fy, Ec=col.Ec or None),
                   opciones_de(config, col.angulo, lleva_empalme(col, edificio, config)), ParametrosMotor(mpr_por_fy=config.mpr_por_fy))


def _en_el_modelo(col: ColumnaDTO, seccion: Dict[str, Any], config: ConfiguracionColumnas) -> SeccionLibre:
    """La sección armada sobre el contorno del modelo. Error si se armó para otro contorno (cambió en ETABS)."""
    from shapely.geometry import Polygon
    x0, y0 = _esquina(col)
    c = seccion.get("contorno") or []
    if len(c) >= 3:
        mx, my = min(p[0] for p in c), min(p[1] for p in c)
        a, b = Polygon([(x - mx + x0, y - my + y0) for x, y in c]), Polygon([tuple(p) for p in col.contorno])
        if not a.is_valid or a.symmetric_difference(b).area > DIFERENCIA_CONTORNO * b.area:
            raise ValueError(f"La sección «{col.seccion}» cambió en el modelo: su acero se armó para otro contorno.")
    return seccion_de({"contorno": col.contorno, "barras": [{**b, "x": b["x"] + x0, "y": b["y"] + y0} for b in seccion.get("barras") or []],
                       "recubrimiento": seccion.get("recubrimiento") or config.recubrimiento, "estribo": seccion.get("estribo") or config.estribo})


def _esquina(col: ColumnaDTO) -> Tuple[float, float]:
    return min(p[0] for p in col.contorno), min(p[1] for p in col.contorno)


def elegir_seccion(col: ColumnaDTO, edificio: Optional[EdificioDTO], config: ConfiguracionColumnas, secciones: Sequence[Dict[str, Any]],
                   ajustes: Dict[str, Dict[str, Any]]) -> Tuple[int, SeccionLibre]:
    """La de menor acero con cuantía de 1 % o más y D/C de flexocompresión ≤ 1 en todas las columnas del grupo de armado; si
    ninguna alcanza, la de mayor cuantía hasta 6 %. Devuelve su lugar en ``secciones``."""
    valen: List[Tuple[int, SeccionLibre]] = []
    error: Optional[ValueError] = None
    for k, s in enumerate(secciones):
        try:
            valen.append((k, _en_el_modelo(col, s, config)))
        except ValueError as ex:             # sus barras no caben: queda la siguiente
            error = error or ex
    if not valen:
        raise error or ValueError("La sección no tiene acero.")
    if len(valen) == 1:
        return valen[0]
    valen.sort(key=lambda q: q[1].ast)
    utiles = [q for q in valen if RHO_MIN - 1e-9 <= q[1].cuantia <= RHO_MAX + 1e-9]
    if not utiles:
        return next((q for q in reversed(valen) if q[1].cuantia <= RHO_MAX), valen[0])
    miembros = [entrada_de(c, edificio, config, ajustes.get(c.id)) for c in _miembros_grupo(col, edificio, config)]
    # Como en armado_automatico: se descartan las barras cuyo traslape no cabe (E.060 21.6.3.2), si otra propuesta sí cabe
    utiles = [q for q in utiles if all(not m.op.empalme or empalme(q[1], m.mat, m.hn, m.op.empalme_clase).cabe for m in miembros)] or utiles

    def resiste(k: int) -> bool:
        return all(dc_flexion(utiles[k][1], m) <= 1.0 for m in miembros)

    if len(utiles) == 1 or resiste(0):       # el caso habitual: basta la primera
        return utiles[0]
    bajo, alto = 0, len(utiles)              # D/C baja al crecer el acero: búsqueda binaria, sin calcular la última si no hace falta
    while alto - bajo > 1:
        medio = (bajo + alto) // 2
        bajo, alto = (bajo, medio) if resiste(medio) else (medio, alto)
    return utiles[min(alto, len(utiles) - 1)]


def dc_flexion(sec: SeccionLibre, m: Entrada) -> float:
    """El mismo D/C que informa el diseño (evaluar), sin diagramas ni cortante."""
    motor = motor_de(sec, m.mat, m.op, m.params)
    dx, dy = ((motor.diagrama_eje_momento(e, "reducido") for e in "xy") if m.op.criterio_dc == CriterioDC.BRESLER else (None, None))
    peor = 0.0
    for c in m.cargas.values():
        combos = combinaciones(c)
        peor = max(peor, biaxial_libre(motor, combos, m.op, momentos_magnificados(combos, sec, m.mat, m.hn, m.op), dx, dy).dc_max)
    return peor


def _estribos_en_altura(a: Analisis, editada: bool) -> Tuple[conf.Espaciamiento, float]:
    """Lo, So y S como en diseno.disenar, con la separación ya resuelta por el cortante o la que escribió el usuario, y el So con que
    se verifica el Ash: el de la norma (aunque el cortante lo junte) o el escrito."""
    esp, s, op = conf.espaciamiento(a.sec, a.hn, a.op), float(a.estribos["s"]), a.op
    so = esp.So
    if s <= 0:
        return esp, so
    if editada:
        esp.So_max, esp.S_max = esp.So, float(a.estribos["s_max"])
        normas = dict(esp.terminos_So), dict(esp.terminos_S)
        if s < esp.So - 1e-6 or op.confinar_toda:
            esp.So = max(esp.So, s) if op.confinar_toda else esp.So
            _juntar_estribos(esp, s, op)
        esp.S = esp.resto = s
        esp.terminos_So, esp.terminos_S = normas
        return esp, esp.So
    if s < (esp.So if op.confinar_toda else esp.S) - 1e-6:
        _juntar_estribos(esp, s, op)
        if a.estribos["rige"] != "Vud":
            for t in (esp.terminos_S, esp.terminos_So):
                if "Vud (cortante)" in t:
                    t[a.estribos["rige"]] = t.pop("Vud (cortante)")
    if not op.confinar_toda and all(sum(a.sec.av_corte(a.elementos, d)) > 0 for d in ("X", "Y")):
        # Con copias: gobernante anota en cada fila el ϕVn de la separación que prueba
        _separar_por_direccion(esp, {d: [replace(f) for _, f in fs] for d, fs in a.filas.items()}, a.sec, a.mat, a.elementos, op)
    return esp, so


def _resultados(col: ColumnaDTO, m: Entrada, a: Analisis, editada: bool) -> Dict[str, ResultadoDiseno]:
    """Un resultado por extremo, con lo que comparten las dos: sección, estribos y separaciones."""
    sec, mat, op, els = a.sec, a.mat, a.op, a.elementos
    if sec.nucleo is sec.contorno:
        raise ValueError("El recubrimiento no deja núcleo dentro de los estribos.")
    sec.marcar_esquinas()
    esp, so = _estribos_en_altura(a, editada)
    emp = empalme(sec, mat, m.hn, op.empalme_clase, op.confinar_empalme and op.sistema_rige.es_porticos) if op.empalme else None
    if emp is not None and emp.confinado:
        esp.empalme = emp.tramo
    ash, sep, sop, hx = ash_total(sec, els), separacion(sec), soporte_lateral(sec, els), hx_maximo(sec, els)
    principales = [e for e in els if e.nombre.startswith("Estribo principal")] or estribos_exteriores(els)
    out: Dict[str, ResultadoDiseno] = {}
    for e, q in a.ext.items():
        c = Columna(sec, mat, m.hn, m.cargas[e], op, m.params, principales=els, nombre=col.label, descripcion=col.id, nivel=col.nivel or "",
                    h_viga=m.h_viga)
        pd = pandeo(sec, mat, q.combos, m.hn, por_direccion=op.pandeo_por_direccion, despreciar=op.despreciar_esbeltez)
        if not op.magnificar_momentos:                      # se informa lo que se usó: δ = 1 y Mc = Mu
            pd = {k: replace(p, delta=1.0, Mc=abs(p.Mu)) for k, p in pd.items()}
        nucleo = nucleo_resiste(c, ash, so)             # 21.6.4.1(d)
        corte = {}
        for d in ("X", "Y"):
            fs = [f for x, f in a.filas[d] if x == e]
            g = max(fs, key=lambda f: (round(f.Vud, 6), f.dc))
            corte[d] = ResultadoCorte(d, fs, g.Vud, g.Pu, float(a.estribos["s"]), rige=max(fs, key=lambda f: (f.dc, f.Vud)))
        out[e] = ResultadoLibre(c, a.motor, q.combos, pd, None, q.fx, q.fy, q.bi, esp, ash,  # type: ignore[arg-type]
                                conf.nudo(sec, mat, esp.s_nudo, op, els, principales, False, nucleo),
                                conf.ash_minimo(sec, mat, so, ash, op, els, nucleo), None, None, corte, sep, sop, emp, hx=hx)
    return out


def _peores(resultados: Dict[str, ResultadoDiseno]) -> List[Dict[str, Any]]:
    """Cada verificación en su peor extremo."""
    out: Dict[str, Dict[str, Any]] = {}
    for r in resultados.values():
        for v in _verificaciones(r):
            p = out.get(v["nombre"])
            if p is None or (p["cumple"], -(p["ratio"] or 0.0)) > (v["cumple"], -(v["ratio"] or 0.0)):
                out[v["nombre"]] = v
    return list(out.values())


def disenar_columna_libre(col: ColumnaDTO, edificio: Optional[EdificioDTO] = None, config: Optional[ConfiguracionColumnas] = None,
                          libre: Optional[Dict[str, Any]] = None, malla: bool = True, memo: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Diseña una columna de forma «P» con la sección armada de la app y devuelve lo mismo que ``columnas_engine.disenar_columna``.

    ``libre``: {"secciones": [{nombre, contorno, barras: [{x, y, d}], recubrimiento, estribo, transversal: [{tipo, puntos, d,
    nombre}]}, …], "s": cm (0 o sin él: automática), "ajustes": {id de columna: {"hn": m, "inf.CM.P": tonf, …}}}. Con varias
    secciones se toma la que da ``elegir_seccion`` (la misma para todo el grupo de armado); con una, esa. El contorno y los
    materiales son siempre los del modelo. ``memo`` guarda la elegida de cada grupo en un diseño por lote.
    El bloque ``libre`` del resultado lleva lo que el editor de secciones lee distinto, en su marco (caja en (0, 0)).
    """
    config = config or ConfiguracionColumnas()
    _validar_columna(col)
    libre = libre or {}
    secciones, ajustes = list(libre.get("secciones") or []), libre.get("ajustes") or {}
    if not secciones:
        raise ValueError(f"Sección «{col.seccion}»: sin acero. Abra la columna para proponerlo.")
    memo = {} if memo is None else memo
    clave = f"libre|{grupo_armado(col, edificio, config)}|{json.dumps([secciones, ajustes], sort_keys=True)}"
    if clave not in memo:
        memo[clave] = elegir_seccion(col, edificio, config, secciones, ajustes)[0]
    k = int(memo[clave])
    elegida, (x0, y0) = secciones[k], _esquina(col)
    m, s = entrada_de(col, edificio, config, ajustes.get(col.id)), float(libre.get("s") or 0.0)
    piezas = piezas_de(elegida)
    for p in piezas:
        p.puntos = [(x + x0, y + y0) for x, y in p.puntos]
    a = evaluar(_en_el_modelo(col, elegida, config), m.mat, m.cargas, m.hn, m.op, m.params, piezas, s)
    res = _resultados(col, m, a, s > 0)
    q, rige = analisis_json(a, str(elegida.get("nombre") or col.seccion), config.mpr_por_fy, malla), a.rige
    # El Ash y el nudo del extremo en que más se exige: la exención del núcleo (21.6.4.1 d) depende de sus fuerzas
    peor = max(res.values(), key=lambda r: sum(v.requerido for v in r.ash_min or []))
    out = {
        **_base_json(replace(res[rige], ash_min=peor.ash_min, nudo=peor.nudo), col, rige),
        **{c: q[c] for c in ("capacidad_axial", "diagramas", "demandas", "contorno", "contornos", "superficie", "pares", "cortante")},
        "entrada": {"params": {"mpr_por_fy": config.mpr_por_fy}}, "adicionales": [], "estribos": None, "patron": None,
        "libre": {**{c: q[c] for c in ("nombre", "mpr_por_fy", "propiedades", "extremos", "combinaciones", "estribos")},
                  "elegida": k, "cargas_modelo": m.cargas_modelo, "hn_modelo": m.hn_modelo, "ejes_cruzados": not _ejes_alineados(col.angulo)},
    }
    p = out["libre"]["propiedades"]
    p["centroide"] = [_r(v - o, 3) for v, o in zip(a.sec.centroide, (x0, y0))]
    p["caja"] = [_r(v - o, 2) for v, o in zip(p["caja"], (x0, y0, x0, y0))]
    out["seccion"]["designacion"] = texto_seccion(col)
    out["estado"].update({c: q["estado"][c] for c in ("dc_flexion", "dc_corte", "dc_max")})
    out["verificaciones"] = _peores(res)
    _cerrar_resultado(out, res, col, edificio, config)
    return out
