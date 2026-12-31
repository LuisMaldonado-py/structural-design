# -*- coding: utf-8 -*-
"""Motor de cimentación: Proponer, Verificar y Optimizar (etapa 1).

Entrada: el edificio cargado (fuerzas por caso de columnas y placas en la base), el modelo dibujado en la app
(``ModeloCimentacionDTO``) y la ``ConfiguracionCimentacion``. Salida JSON para la planta de la base:
combinaciones, malla y campos por componente, resultado por zapata y por viga, avisos.
"""
from __future__ import annotations

import copy
import hashlib
import math
import re
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from .cimentacion.armado import D_ESTRIBO_VC, TABLA_ACEROS, as_flexion, barras_por_capa, barras_viga, db_cm, ld_compresion, ld_gancho
from .cimentacion.cargas import CargaElemento, cargas_base, combinar, extremo_viga, nivel_base, placas_sin_fuerzas, unir_contiguos
from .cimentacion.combinaciones import Combo, combinaciones
from .cimentacion.fem import ErrorVolteo, ModeloFEM, analizar_componente
from .cimentacion.malla import ComponenteFEM, RegionFEM, VigaFEM, ZapataFEM, _apoya, mallar
from .cimentacion.suelo import GAMMA_CONCRETO, ks_morrison, ks_tonf_m3, qadm_tonf_m2
from .cimentacion.verificacion import (FACTOR_SISMO_QADM, PHI_V, CortesFEM, ParamsDiseno, disenar_zapata, factor_qadm_sismo,
                                       peralte_efectivo, resumen_zapata)
from .export.json_exporter import limpiar  # noqa: F401  (lo importan albañilería y otros)
from .etabs.schemas import ConfiguracionCimentacion, EdificioDTO, ModeloCimentacionDTO, ZapataDTO

DISTORSION_LIMITE = 1 / 500        # E.050
DIST_VECINAS = 8.0                 # m


@dataclass
class Contexto:
    """Todo lo que el análisis necesita del edificio y de la configuración."""
    ed: EdificioDTO
    cfg: ConfiguracionCimentacion
    cargas: Dict[str, CargaElemento]
    combos: List[Combo]
    diam_llegada: Dict[str, str] = field(default_factory=dict)
    h_fondo: float = 0.0     # m, peralte de la zapata de mayor peralte del modelo (fondo común)
    sin_zapata: set = field(default_factory=set)   # columnetas de albañilería sobre el cimiento corrido (la app decide)
    sismo_con_signo: Dict[str, int] = field(default_factory=dict)   # modo dominante con que se firmó SX/SY (exportar a SAFE)

    @property
    def E(self) -> float:
        return 15000 * math.sqrt(self.cfg.fc) * 10

    @property
    def params(self) -> ParamsDiseno:
        c = self.cfg
        return ParamsDiseno(c.fc, c.fy, c.recubrimiento / 100, tuple(c.diametros), c.paso_s, c.contacto_min_sismo)

    def qadm(self, z: Optional[ZapataDTO] = None) -> float:
        """kgf/cm²."""
        return (z.qadm if z and z.qadm else None) or self.cfg.qadm

    def ks(self, z: Optional[ZapataDTO] = None) -> float:
        """tonf/m³."""
        k = (z.ks if z and z.ks else None) or self.cfg.ks or ks_morrison(self.qadm(z))
        return ks_tonf_m3(k)

    def hr(self, z: Optional[ZapataDTO] = None, h: Optional[float] = None) -> float:
        """Relleno (m) sobre una zapata de peralte h: con fondo común, hasta el NFZ de la de mayor peralte."""
        if z and z.hr is not None:
            return z.hr
        if self.cfg.fondo_comun and h is not None:
            return self.cfg.hr + max(self.h_fondo, h) - h
        return self.cfg.hr

    def q_relleno(self, z: Optional[ZapataDTO] = None, h: Optional[float] = None) -> float:
        """tonf/m² sobre la zapata (CM): relleno γr·(hr − e) y piso de concreto γc·e, como la hoja ZAPATAS_E060."""
        hr = self.hr(z, h)
        e = min(self.cfg.h_piso, hr)
        return self.cfg.gamma_relleno * (hr - e) + GAMMA_CONCRETO * e

    def h_minimo(self, ids: List[str]) -> float:
        """h ≥ h_min y ≥ máx(ldc, ldg) del mayor diámetro que llega + 0.10 m (E.060 12.3, 12.5 y 15.7)."""
        ld = max((max(ld_compresion(d, self.cfg.fc, self.cfg.fy), ld_gancho(d, self.cfg.fc, self.cfg.fy, self.cfg.recubrimiento / 100))
                  for d in (self.diam_llegada.get(i, '3/4"') for i in ids)), default=0.0)
        return redondear(max(self.cfg.h_min, ld + 0.10), self.cfg.paso_dim)


def redondear(v: float, paso: float) -> float:
    return round(math.ceil(v / paso - 1e-6) * paso, 3)


def contexto(ed: EdificioDTO, cfg: ConfiguracionCimentacion, huellas: Optional[Dict[str, Any]] = None,
             diam_llegada: Optional[Dict[str, str]] = None) -> Contexto:
    cargas = unir_contiguos(cargas_base(ed, {k: [tuple(p) for p in v] for k, v in (huellas or {}).items()}))
    casos = {k for c in cargas.values() for k in c.casos}
    return Contexto(ed, cfg, cargas, combinaciones(casos or {"CM", "CV"}), dict(diam_llegada or {}))


def region(c: CargaElemento) -> RegionFEM:
    return RegionFEM(c.id, c.tipo, [list(p) for p in c.piezas], c.cx, c.cy, c.casos, list(c.nudos))


def zapata_fem(ctx: Contexto, z: ZapataDTO, h: float) -> ZapataFEM:
    return ZapataFEM(z.id, (z.x0, z.y0, z.x1, z.y1), h, ctx.ks(z), ctx.E, q_cm=GAMMA_CONCRETO * h,
                     q_relleno=ctx.q_relleno(z, h), q_cv=ctx.cfg.sc_piso, d=peralte_efectivo(h, ctx.params))


def _dentro(z: ZapataDTO, x: float, y: float) -> bool:
    return z.x0 - 1e-3 <= x <= z.x1 + 1e-3 and z.y0 - 1e-3 <= y <= z.y1 + 1e-3


# ---------------------------------------------------------------------------------------------------------------------
# Verificar

MAX_MEMORIA = 160
_memoria: "OrderedDict[str, Tuple[Any, ...]]" = OrderedDict()   # componentes ya analizados (el último usado al final)


def _analizar(ctx: Contexto, comp: ComponenteFEM, dto: Dict[str, ZapataDTO], modelo: ModeloCimentacionDTO
              ) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, float], Dict[str, Any], List[str]]:
    """Resultado de un componente (zapatas, vigas, asentamiento de sus elementos, malla con campos y avisos). Se guarda por
    su contenido: al mover una zapata solo se vuelve a analizar su componente, no toda la cimentación."""
    zs, ids = [dto[z.id] for z in comp.zapatas], [r.id for r in comp.regiones]
    lindero = [_lindero_sin_viga(ctx, z, _elementos_en(z, comp.regiones), modelo) for z in zs]
    clave = hashlib.sha1(repr((comp.zapatas, comp.vigas, comp.regiones, [(z.tipo, z.qadm, z.ks) for z in zs], lindero, ctx.cfg,
                               ctx.combos, [ctx.diam_llegada.get(i) for i in ids])).encode()).hexdigest()
    r = _memoria.pop(clave, None)
    if r is None:
        r = _analizar_componente(ctx, comp, dto, dict(zip((z.id for z in zs), lindero)))
        while len(_memoria) >= MAX_MEMORIA:
            _memoria.popitem(last=False)
    _memoria[clave] = r
    return copy.deepcopy(r[0]), copy.deepcopy(r[1]), r[2], r[3], r[4]      # la distorsión y los corridos los completan


def _elementos_en(z: ZapataDTO, regiones: List[RegionFEM]) -> List[str]:
    return [r.id for r in regiones if _dentro(z, r.cx, r.cy)]


def verificar(ctx: Contexto, modelo: ModeloCimentacionDTO) -> Dict[str, Any]:
    t0 = time.perf_counter()
    ctx.h_fondo = max((modelo.seccion_zapata(z.seccion).h for z in modelo.zapatas), default=0.0)
    zs = [zapata_fem(ctx, z, modelo.seccion_zapata(z.seccion).h) for z in modelo.zapatas]
    dto = {z.id: z for z in modelo.zapatas}
    vigas: List[VigaFEM] = []
    avisos: List[str] = []
    for v in modelo.vigas:
        a, b = extremo_viga(ctx.cargas, v.colA, v.nudoA), extremo_viga(ctx.cargas, v.colB, v.nudoB)
        if not a or not b:
            avisos.append(f"{v.id}: uno de sus apoyos no arranca en la base")
            continue
        s = modelo.seccion_viga(v.seccion)
        vigas.append(VigaFEM(v.id, a, b, s.b, s.h, ctx.ks(), ctx.E, v.resorte, GAMMA_CONCRETO * s.b * s.h))
    regiones = [region(c) for c in ctx.cargas.values()]
    comps, sueltas = mallar(zs, vigas, regiones, ctx.cfg.tam_malla)
    res_z: Dict[str, Any] = {}
    res_v: Dict[str, Any] = {}
    salida_comps: List[Dict[str, Any]] = []
    w_regiones: Dict[str, float] = {}
    for comp in comps:
        rz, rv, w, cs, av = _analizar(ctx, comp, dto, modelo)
        res_z.update(rz)
        res_v.update(rv)
        w_regiones.update(w)
        salida_comps.append(cs)
        avisos += av
    grupos = unificar_corridos(res_v, vigas, ctx)
    _distorsion(ctx, res_z, w_regiones, modelo)
    for rid in sueltas:
        if rid not in ctx.sin_zapata:                    # las columnetas van sobre el cimiento corrido
            avisos.append(f"{ctx.cargas[rid].etiqueta or rid} sin zapata")
    if not (ctx.ed.info or {}).get("sismo_con_signo"):
        avisos.append("Sismo sin signo (espectral en valor absoluto): reimportar de ETABS para el signo del modo dominante")
    pies = [c for c in ctx.ed.columnas if c.nivel in (None, nivel_base(ctx.ed)) and c.fuerzas_casos]
    if ctx.ed.fuente == "etabs" and pies and not any(c.reacciones_base for c in pies):
        avisos.append("Cargas de la base de una importación anterior: reimportar de ETABS")
    for et in placas_sin_fuerzas(ctx.ed):
        avisos.append(f"Placa {et} sin fuerzas por caso: reimportar de ETABS")
    return {"combinaciones": [c.to_dict() for c in ctx.combos], "componentes": salida_comps, "zapatas": res_z,
            "vigas": res_v, "grupos_vigas": grupos, "avisos": avisos, "ks": ctx.ks() / 1000,
            "tiempo_s": round(time.perf_counter() - t0, 3)}


def _analizar_componente(ctx: Contexto, comp: ComponenteFEM, dto: Dict[str, ZapataDTO], lindero: Dict[str, bool]
                         ) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, float], Dict[str, Any], List[str]]:
    """Análisis de todas las combinaciones de un componente y diseño de sus zapatas y vigas."""
    servicio = [c for c in ctx.combos if c.tipo == "servicio"]
    ultimas = [c for c in ctx.combos if c.tipo == "ultima"]
    p = ctx.params
    res_z: Dict[str, Any] = {}
    res_v: Dict[str, Any] = {}
    w_regiones: Dict[str, float] = {}
    avisos: List[str] = []
    for r in comp.regiones:
        en = [z.id for z in comp.zapatas if _apoya(r, z.caja)]
        if len(en) > 1:
            avisos.append(f"{getattr(ctx.cargas.get(r.id), 'etiqueta', r.id) or r.id} apoya en {' y '.join(en)}: únalas en una combinada")
    m = ModeloFEM(comp)
    cargas = {k: m.cargas_caso(k) for k in {k for c in ctx.combos for k in c.factores}}
    sols: Dict[str, Any] = {}
    volteo: Dict[str, str] = {}
    for c in ctx.combos:
        try:
            sols[c.nombre] = analizar_componente(comp, c.factores, m, cargas)
        except ErrorVolteo:
            volteo[c.nombre] = "volteo"
    for zi, z in enumerate(comp.zapatas):
        zd = dto[z.id]
        qadm = ctx.qadm(zd)
        sel = comp.zapata_nodo == zi
        serv = _servicio_zapata(z, zi, sel, servicio, sols, volteo, qadm, p.contacto_min_sismo, factor_qadm_sismo(ctx.cfg))
        regs = [r for r in comp.regiones if z.caja[0] - 1e-3 <= r.cx <= z.caja[2] + 1e-3 and z.caja[1] - 1e-3 <= r.cy <= z.caja[3] + 1e-3]
        cortes = {c.nombre: CortesFEM(sols[c.nombre], zi, {r.id: combinar(r.casos, c.factores) for r in comp.regiones})
                  for c in ultimas if c.nombre in sols}
        dis = disenar_zapata(z, regs, cortes, comp.lineas_x, comp.lineas_y, p) if cortes else {}
        res_z[z.id] = resumen_zapata(z, zd.tipo, serv, dis, qadm, p)
        # Pérdida de contacto con cargas últimas (C8): las que no tienen equilibrio no entran al diseño; se avisa
        descartadas = [c.nombre for c in ultimas if c.nombre in volteo]
        k_u = min(((float(sols[c.nombre].contacto.get(z.id, 1.0)), c.nombre) for c in ultimas if c.nombre in sols), default=(1.0, ""))
        res_z[z.id]["ultimas"] = {"descartadas": descartadas, "contacto_min": round(k_u[0], 4), "combo": k_u[1]}
        if descartadas:
            avisos.append(f"{z.id}: pierde todo el contacto con {', '.join(descartadas)}; esas combinaciones no entran al diseño del concreto")
        anc = _anclaje_columnas(ctx, [region(m) for r in regs for m in getattr(ctx.cargas.get(r.id), "miembros", [])] + regs, z.h)
        if anc:
            res_z[z.id]["anclaje_columna"] = anc
            for rid, a in anc.items():
                if a["dc"] > 1 + 1e-6:
                    res_z[z.id]["fallas"].append(f"Anclaje {rid}: h {z.h:.2f} m < máx(ldc, ldg) + 0.10 = {a['h_req']:.2f} m de Ø{a['diametro']} (E.060 12.3, 12.5, 15.7)")
                    res_z[z.id]["estado"] = "falla"
                res_z[z.id]["dc"] = max(res_z[z.id]["dc"], a["dc"])
        # Zapata de lindero sin viga de conexión: la columna excéntrica la levanta; la salida es la viga o la combinada
        if zd.tipo != "combinada" and (serv["contacto"]["dc"] > 1 or serv["presion"]["dc"] > 1) and lindero[z.id]:
            res_z[z.id]["fallas"].append("Zapata de lindero sin viga de conexión: añada una viga de conexión o combínela")
            res_z[z.id]["estado"] = "falla"
        res_z[z.id]["elementos"] = [r.id for r in regs]
        res_z[z.id]["perfiles"] = _perfiles(comp, zi, z, regs, sols, res_z[z.id])
        res_z[z.id]["cargas"] = {"elementos": [r.id for r in regs],
            "casos": {k: {r.id: _pmm(r.casos[k]) for r in regs if k in r.casos} for k in sorted({k for r in regs for k in r.casos})},
            "combos": [
            {"nombre": c.nombre, "tipo": c.tipo, "valores": {r.id: _pmm(combinar(r.casos, c.factores)) for r in regs}}
            for c in ctx.combos]}
    cmcv = sols.get("CM + CV")
    if cmcv is not None:
        for rid, k in comp.maestro.items():
            w_regiones[rid] = float(cmcv.u[k, 0])
    for vi, v in enumerate(comp.vigas):
        res_v[v.id] = _resultado_viga(comp, vi, v, ultimas, servicio, sols, ctx)
    return res_z, res_v, w_regiones, _campos(comp, sols, servicio, ultimas), avisos


def _lindero_sin_viga(ctx: Contexto, zd: Any, ids: List[str], modelo: ModeloCimentacionDTO) -> bool:
    """Un solo elemento con una cara al ras (2 cm) del borde de la zapata y sin viga de conexión que llegue a él."""
    if len(ids) != 1 or ids[0] not in ctx.cargas:
        return False
    c = ctx.cargas[ids[0]]
    if any(m in (v.colA, v.colB) for v in modelo.vigas for m in [c.id] + [m.id for m in c.miembros]):
        return False
    k = c.caja()
    return any(abs(a - b) < 0.02 for a, b in ((zd.x0, k[0]), (zd.x1, k[2]), (zd.y0, k[1]), (zd.y1, k[3])))


def _servicio_zapata(z: ZapataFEM, zi: int, sel: np.ndarray, servicio: List[Combo], sols: Dict[str, Any],
                     volteo: Dict[str, str], qadm: float, cmin_sismo: float, f_sismo: float = FACTOR_SISMO_QADM) -> Dict[str, Any]:
    pr = {"max": 0.0, "combo": "", "admisible": qadm, "dc": 0.0}
    tabla: List[Dict[str, Any]] = []       # una fila por combinación de servicio, como la hoja ZAPATAS_E060
    ct = {"min": 1.0, "combo": "", "requerido": 1.0, "dc": 0.0}
    asen = {"max": 0.0, "distorsion": 0.0, "dc": 0.0}
    for c in servicio:
        adm = qadm * (f_sismo if c.sismica else 1.0)
        req = cmin_sismo if c.sismica else 1.0
        if c.nombre in volteo:
            tabla.append({"combo": c.nombre, "max": None, "min": None, "admisible": adm, "contacto": 0.0, "dc": None})
            pr.update(max=math.inf, combo=c.nombre, admisible=adm, dc=math.inf)
            ct.update(min=0.0, combo=c.nombre, requerido=req, dc=math.inf)
            continue
        s = sols[c.nombre]
        q = float(s.presion[sel].max()) / 10 if sel.any() else 0.0
        if q / adm > pr["dc"]:
            pr.update(max=q, combo=c.nombre, admisible=adm, dc=q / adm)
        k = s.contacto.get(z.id, 1.0)
        tabla.append({"combo": c.nombre, "max": q, "min": float(s.presion[sel].min()) / 10 if sel.any() else 0.0,
                      "admisible": adm, "contacto": k, "dc": q / adm})
        levanta = max(0.0, 1.0 - k) if k < 0.999 else 0.0
        dc = levanta / max(1.0 - req, 1e-3)        # fracción del levantamiento permitido que se usa
        if dc > ct["dc"] or (dc == ct["dc"] and k < ct["min"]):
            ct.update(min=k, combo=c.nombre, requerido=req, dc=dc)
        if c.nombre == "CM + CV":
            asen["max"] = float(-s.u[sel, 0].min()) * 100 if sel.any() else 0.0
    return {"presion": pr, "contacto": ct, "asentamiento": asen, "presiones": tabla}


def _anclaje_columnas(ctx: Contexto, regs: List[RegionFEM], h: float) -> Dict[str, Any]:
    """Barras de cada columna dentro de la zapata: ldc a compresión (E.060 12.3.2) y gancho a tracción ldg (12.5.2, la
    columna puede quedar en tracción con sismo); h ≥ ldg + 0.10 m (recubrimiento y parrilla)."""
    out: Dict[str, Any] = {}
    for r in regs:
        if r.tipo != "columna":
            continue
        dn = ctx.diam_llegada.get(r.id, '3/4"')
        ldc, ldg = ld_compresion(dn, ctx.cfg.fc, ctx.cfg.fy), ld_gancho(dn, ctx.cfg.fc, ctx.cfg.fy, ctx.cfg.recubrimiento / 100)
        req = max(ldc, ldg) + 0.10
        out[r.id] = {"diametro": dn, "ldc": ldc, "ldg": ldg, "h_req": req, "h": h, "dc": req / h}
    return out


def _pmm(v: List[float]) -> List[float]:
    """[P, Mx, My] con P > 0 en compresión, como en las memorias."""
    return [round(-v[2], 3), round(v[3], 3), round(v[4], 3)]


def _perfiles(comp: ComponenteFEM, zi: int, z: ZapataFEM, regs: List[RegionFEM], sols: Dict[str, Any],
              r: Dict[str, Any]) -> Dict[str, Any]:
    """Presión de contacto por los ejes del elemento (líneas de malla por su centro): en la combinación de servicio que
    gobierna (kgf/cm²) y en la última que gobierna el punzonamiento o la flexión (tonf/m²)."""
    cx = regs[0].cx if regs else (z.caja[0] + z.caja[2]) / 2
    cy = regs[0].cy if regs else (z.caja[1] + z.caja[3]) / 2
    sel = (comp.zapata_nodo == zi) & (comp.area_nodo > 0)
    pz = r.get("punzonamiento") or {}
    ultima = next(iter(pz.values()))["combo"] if pz else (r.get("flexion") or {}).get("x", {}).get("combo_pos", "")
    out: Dict[str, Any] = {}
    for clave, combo, f in (("servicio", r["presion"]["combo"], 0.1), ("ultima", ultima, 1.0)):
        s = sols.get(combo)
        perfil: Dict[str, Any] = {"combo": combo}
        for eje, ax, v in (("x", 0, cy), ("y", 1, cx)):
            ot = 1 - ax
            linea = comp.nodos[:, ot]
            # la línea de malla más cercana al eje del elemento
            cand = np.where(sel)[0]
            if s is None or not len(cand):
                perfil[eje] = []
                continue
            v0 = linea[cand][np.argmin(np.abs(linea[cand] - v))]
            ks = cand[np.abs(linea[cand] - v0) < 1e-6]
            ks = ks[np.argsort(comp.nodos[ks, ax])]
            perfil[eje] = np.round(np.stack([comp.nodos[ks, ax] - z.caja[ax], s.presion[ks] * f], axis=1), 4).tolist()
        out[clave] = perfil
    return out


def _distorsion(ctx: Contexto, res_z: Dict[str, Any], w: Dict[str, float], modelo: ModeloCimentacionDTO) -> None:
    """Distorsión angular CM + CV entre columnas y placas vecinas (≤ 8 m) ≤ 1/500 (E.050)."""
    ids = list(w)
    zona = {}
    for zid, r in res_z.items():
        for e in r.get("elementos", []):
            zona[e] = zid
    for i, a in enumerate(ids):
        for b in ids[i + 1:]:
            ca, cb = ctx.cargas[a], ctx.cargas[b]
            L = math.hypot(ca.cx - cb.cx, ca.cy - cb.cy)
            if L < 1e-6 or L > DIST_VECINAS:
                continue
            dist = abs(w[a] - w[b]) / L
            for e in (a, b):
                zid = zona.get(e)
                if zid and dist > res_z[zid]["asentamiento"]["distorsion"]:
                    res_z[zid]["asentamiento"].update(distorsion=dist, dc=dist / DISTORSION_LIMITE,
                                                      con=ctx.cargas[b if e == a else a].etiqueta)
    for r in res_z.values():
        a = r["asentamiento"]
        if a["dc"] > 1 + 1e-6:
            r["fallas"].append(f"Distorsión angular 1/{1 / a['distorsion']:.0f} > 1/500 con {a.get('con', '')} (E.050)")
            r["estado"] = "falla"
        r["dc"] = max(r["dc"], a["dc"])


def armado_cara(est: List[float], M: List[float], b: float, d: float, h: float, fc: float, fy: float, as_min: float,
                diametros: List[str], L: float, corrido: Optional[str] = None, rec_cm: float = 7.5) -> Tuple[Optional[str], List[Dict[str, Any]]]:
    """Acero de una cara de la viga de cimentación: corrido y bastones (como en los planos de vigas).

    - Corrido: ≥ As mín y ≥ 1/3 del As máximo, en el menor acero colocado (barras_viga), en toda la viga.
    - Bastones, del mismo diámetro del corrido: donde el As requerido por la envolvente pasa al del corrido; cada zona se
      prolonga máx(d, 12·db) a cada lado (E.060 12.10.3), sin salir de la viga, y se redondea a 5 cm. Su cantidad es la
      que falta en la sección más exigida de la zona; si no caben junto al corrido van en una segunda capa (capa 2), y si
      tampoco caben allí el corrido crece hasta cubrir todo.
    ``corrido``: el de la viga continua del eje (el mayor de sus tramos, ``unificar_corridos``) en lugar del propio.
    Devuelve el texto del corrido («2Ø5/8"») y los bastones [{x0, x1, n, d, texto, capa}] (m, desde la columna A)."""
    req = [as_flexion(m, b, d, fc, fy) if abs(m) > 1e-9 else 0.0 for m in M]
    if any(r is None for r in req):
        return None, []
    a_max = max([0.0] + req)
    corr = corrido or barras_viga(max(as_min, a_max / 3.0), b, diametros, rec_cm)
    m = __import__("re").match(r"(\d+)Ø(.+)", corr)
    if not m:
        return corr, []
    n_c, dn = int(m.group(1)), m.group(2)
    ab = TABLA_ACEROS[dn]["area"]
    as_c = n_c * ab
    cabe = barras_por_capa(b, dn, rec_cm)                        # barras que caben en una capa (la misma regla)
    zonas: List[List[int]] = []
    for k, r in enumerate(req):
        if r > as_c + 1e-6:
            if zonas and zonas[-1][-1] == k - 1:
                zonas[-1].append(k)
            else:
                zonas.append([k])
    ext = max(d, 12 * db_cm(dn) / 100)
    out: List[Dict[str, Any]] = []
    for z in zonas:
        n_b = math.ceil((max(req[k] for k in z) - as_c) / ab - 1e-9)
        if n_b > cabe:                                           # ni en una segunda capa: el corrido cubre todo
            return barras_viga(max(as_min, a_max), b, diametros, rec_cm), []
        capa = 1 if n_c + n_b <= cabe else 2
        x0 = max(0.0, math.floor((est[z[0]] - ext) / 0.05) * 0.05)
        x1 = min(L, math.ceil((est[z[-1]] + ext) / 0.05) * 0.05)
        if out and x0 <= out[-1]["x1"] + 1e-6:                   # zonas que se tocan: un solo bastón
            out[-1]["x1"] = x1
            out[-1]["n"] = max(out[-1]["n"], n_b)
            out[-1]["texto"] = f'{out[-1]["n"]}Ø{dn}'
            out[-1]["capa"] = max(out[-1]["capa"], capa)
            continue
        out.append({"x0": round(x0, 3), "x1": round(x1, 3), "n": n_b, "d": dn, "texto": f"{n_b}Ø{dn}", "capa": capa})
    return corr, out


def _resultado_viga(comp: ComponenteFEM, vi: int, v: VigaFEM, ultimas: List[Combo], servicio: List[Combo],
                    sols: Dict[str, Any], ctx: Contexto) -> Dict[str, Any]:
    """Diagramas M y V (envolvente de últimas) a lo largo del eje, presión en servicio y armado."""
    barras = [(k, i, j) for k, (i, j, b) in enumerate(comp.barras) if b == vi]
    L = math.hypot(v.b[0] - v.a[0], v.b[1] - v.a[1])
    ux, uy = (v.b[0] - v.a[0]) / L, (v.b[1] - v.a[1]) / L
    s_of = lambda n: (comp.nodos[n, 0] - v.a[0]) * ux + (comp.nodos[n, 1] - v.a[1]) * uy  # noqa: E731
    est: List[float] = []
    Mmax: List[float] = []
    Mmin: List[float] = []
    Vab: List[float] = []
    q_serv: List[float] = []
    ms = [0.0, 0.0]                                          # momento de servicio mínimo y máximo (tonf·m)
    for k, i, j in barras:
        si, sj = s_of(i), s_of(j)
        mi = [math.inf, -math.inf]
        mj = [math.inf, -math.inf]
        vmax = 0.0
        for c in servicio:                                   # Ms para el fs de la armadura superficial (9-19)
            s = sols.get(c.nombre)
            if s is None:
                continue
            m = s._modelo
            F = m.ke_viga[k] @ s.u.ravel()[m.dofs_viga[k]]
            cx, cy = ux * (1.0 if sj >= si else -1.0), uy * (1.0 if sj >= si else -1.0)
            for M in (-(cx * F[1] + cy * F[2]), cx * F[4] + cy * F[5]):
                ms[0], ms[1] = min(ms[0], M), max(ms[1], M)
        for c in ultimas:
            s = sols.get(c.nombre)
            if s is None:
                continue
            m = s._modelo
            uf = s.u.ravel()
            F = m.ke_viga[k] @ uf[m.dofs_viga[k]]
            sgn = 1.0 if sj >= si else -1.0
            cx, cy = ux * sgn, uy * sgn
            m1, m2 = cx * F[1] + cy * F[2], cx * F[4] + cy * F[5]
            Mi, Mj = -m1, m2
            if sgn < 0:
                Mi, Mj = Mj, Mi
            mi = [min(mi[0], Mi), max(mi[1], Mi)]
            mj = [min(mj[0], Mj), max(mj[1], Mj)]
            vmax = max(vmax, abs(F[0]))
        if not math.isfinite(mi[0]):
            continue
        a, b = sorted((si, sj))
        est += [a, b]
        Mmin += [mi[0], mj[0]]
        Mmax += [mi[1], mj[1]]
        Vab += [vmax, vmax]
        sv = sols.get("CM + CV")
        q_serv += [float(sv.presion[i]) / 10 if sv else 0.0, float(sv.presion[j]) / 10 if sv else 0.0]
    orden = np.argsort(est, kind="stable")
    est = [round(est[k], 4) for k in orden]
    Mmax, Mmin, Vab, q_serv = ([lst[k] for k in orden] for lst in (Mmax, Mmin, Vab, q_serv))
    d = v.h - 0.075 - D_ESTRIBO_VC / 100 - 0.01
    fc, fy = ctx.cfg.fc, ctx.cfg.fy
    mpos, mneg = max([0.0] + Mmax), min([0.0] + Mmin)
    as_min = (max(0.7 * math.sqrt(fc), 14.0 if ctx.cfg.criterios_aci else 0.0) / fy) * v.ancho * d * 1e4   # E.060 10.5.2 (+ACI)
    a_inf, a_sup = as_flexion(mpos, v.ancho, d, fc, fy), as_flexion(mneg, v.ancho, d, fc, fy)
    vmax = max([0.0] + Vab)
    phi_vc = PHI_V * 0.53 * math.sqrt(fc) * 10 * v.ancho * d
    fallas = []
    if a_inf is None or a_sup is None:
        fallas.append(f"Flexión: la sección {v.ancho * 100:.0f}×{v.h * 100:.0f} no alcanza (E.060 10.2)")
    if vmax > 2.1 * math.sqrt(fc) * 10 * v.ancho * d * PHI_V + phi_vc:          # Vs ≤ 2.1·√f'c·bw·d (MKS)
        fallas.append(f"Corte: Vu {vmax:.1f} t excede φVn máx (E.060 11.5.7.9)")
    av_s = max(0.0, (vmax / PHI_V - 0.53 * math.sqrt(fc) * 10 * v.ancho * d)) / (fy * 10 * d) * 1e4   # cm²/m
    r: Dict[str, Any] = {"id": v.id, "estaciones": est, "M_max": Mmax, "M_min": Mmin, "V": Vab, "q_servicio": q_serv,
                         "mu_pos": mpos, "mu_neg": mneg, "vu": vmax, "phi_vc": phi_vc,
                         "av_s": av_s, "estado": "falla" if fallas else "ok", "fallas": fallas,
                         "dc": max(vmax / phi_vc if phi_vc else 0, 0.0) if not fallas else math.inf}
    armar_viga(r, v, ctx, flexion=(a_inf is not None, a_sup is not None))
    r["acero_lateral"] = acero_lateral(v.h, ctx.cfg.recubrimiento / 100, fs_servicio(r, ms, d))
    return r


def fs_servicio(r: Dict[str, Any], ms: List[float], d: float) -> Optional[float]:
    """fs = Ms / (0.9·d·As) (E.060 9-19, MPa) de la cara más esforzada en servicio, con su corrido y su bastón mayor."""
    out: List[float] = []
    for M, cara in ((ms[1], "inf"), (-ms[0], "sup")):
        br = re.match(r"^(\d+)Ø(.+)$", r.get(f"armado_{cara}") or "")
        if M <= 0 or not br:
            continue
        a = int(br.group(1)) * TABLA_ACEROS[br.group(2)]["area"] + max([q["n"] * TABLA_ACEROS[q["d"]]["area"] for q in r.get(f"bastones_{cara}") or []] + [0.0])
        out.append(M * 9.80665e6 / (0.9 * d * 1000 * a * 100))
    return max(out) if out else None


def armar_viga(r: Dict[str, Any], v: VigaFEM, ctx: Contexto, flexion: Tuple[bool, bool] = (True, True),
               corridos: Tuple[Optional[str], Optional[str]] = (None, None)) -> None:
    """Corrido y bastones de cada cara (inferior con la envolvente positiva, superior con la negativa) en ``r``.
    ``corridos``: (inferior, superior) impuestos por la viga continua del eje."""
    d = v.h - 0.075 - D_ESTRIBO_VC / 100 - 0.01
    fc, fy = ctx.cfg.fc, ctx.cfg.fy
    as_min = (max(0.7 * math.sqrt(fc), 14.0 if ctx.cfg.criterios_aci else 0.0) / fy) * v.ancho * d * 1e4   # E.060 10.5.2 (+ACI)
    L = math.hypot(v.b[0] - v.a[0], v.b[1] - v.a[1])
    est, diam = r["estaciones"], list(ctx.cfg.diametros)
    r["armado_inf"], r["bastones_inf"] = armado_cara(est, [max(0.0, q) for q in r["M_max"]], v.ancho, d, v.h, fc, fy, as_min, diam, L,
                                                     corridos[0], ctx.cfg.recubrimiento) if flexion[0] else (None, [])
    r["armado_sup"], r["bastones_sup"] = armado_cara(est, [min(0.0, q) for q in r["M_min"]], v.ancho, d, v.h, fc, fy, as_min, diam, L,
                                                     corridos[1], ctx.cfg.recubrimiento) if flexion[1] else (None, [])
    estribos_viga(r, v, ctx)


AV_ESTRIBO = 2 * TABLA_ACEROS['3/8"']["area"]                       # cm², estribo Ø3/8" de dos ramas
S_MIN_ESTRIBO, S_MAX_ESTRIBO = 0.10, 0.30   # m


def estribos_viga(r: Dict[str, Any], v: VigaFEM, ctx: Contexto) -> None:
    """Separación ``s_estribo`` (m) de los estribos Ø3/8" de una viga de cimentación, en múltiplos de 2.5 cm:
    - corte: s ≤ Av/(Av/s), d/2 (d/4 si Vs > 1.1·√f'c·bw·d) y Av mín = máx(0.2·√f'c; 3.5)·bw·s/fy (E.060 11.5.5, 11.5.6.3);
    - acople entre zapatas: s ≤ menor dimensión, 30 cm y 16·db de la barra longitudinal más delgada (E.060 21.12.3.2).
    Falla si el corte pide menos de 10 cm."""
    d = v.h - 0.075 - D_ESTRIBO_VC / 100 - 0.01
    fc, fy, bw = ctx.cfg.fc, ctx.cfg.fy, v.ancho * 100
    vs = r["vu"] / PHI_V - 0.53 * math.sqrt(fc) * 10 * v.ancho * d
    dbs = [db_cm(m.group(1)) for t in (r.get("armado_inf"), r.get("armado_sup"))
           if t and (m := re.match(r"\d+Ø(.+)", t)) and m.group(1) in TABLA_ACEROS]
    dbs += [db_cm(b["d"]) for c in ("bastones_inf", "bastones_sup") for b in r.get(c) or [] if b.get("d") in TABLA_ACEROS]
    s_req = AV_ESTRIBO / r["av_s"] if r["av_s"] > 1e-6 else math.inf
    s_max = min(d / 4 if vs > 1.1 * math.sqrt(fc) * 10 * v.ancho * d else d / 2, S_MAX_ESTRIBO, v.ancho, v.h,
                AV_ESTRIBO * fy / (max(0.2 * math.sqrt(fc), 3.5) * bw) / 100, 16 * min(dbs, default=math.inf) / 100)
    r["s_estribo"] = max(S_MIN_ESTRIBO, math.floor(min(s_req, s_max) / 0.025 + 1e-9) * 0.025)
    msg = f"Corte: los estribos Ø3/8\" irían a {s_req * 100:.1f} cm < {S_MIN_ESTRIBO * 100:.0f} cm (E.060 11.5.5)"
    if s_req < S_MIN_ESTRIBO - 1e-9 and msg not in r["fallas"]:
        r["fallas"].append(msg)
        r["estado"], r["dc"] = "falla", math.inf


H_ACERO_LATERAL = 0.90      # m: con más peralte va acero lateral (E.060 art. 112.5 / 9.9.6 de 2009, ACI 318 9.7.2.3)
S_ACERO_LATERAL = 0.30      # m entre capas, máximo


def s_max_lateral(fs: Optional[float], cc: float) -> float:
    """Espaciamiento máximo de la armadura superficial (m), E.060 112.5: s ≤ 300 mm, s ≤ 380·(250/fs) − 2.5·Cc (9-20) y
    s ≤ 300·(250/fs) (9-21), con fs en MPa (9-19) y Cc (m) de la superficie de la barra lateral a la cara. Sin fs, 300."""
    if not fs or fs <= 0:
        return S_ACERO_LATERAL
    return min(S_ACERO_LATERAL, (380 * 250 / fs - 2.5 * cc * 1000) / 1000, (300 * 250 / fs) / 1000)


def acero_lateral(h: float, rec: float, fs: Optional[float] = None) -> Optional[Dict[str, Any]]:
    """Acero lateral de una viga de cimentación de peralte h > 0.90 m: Ø3/8" en cada cara, en capas uniformes entre el
    acero superior y el inferior a s ≤ s_max_lateral (E.060 112.5; los esfuerzos cambian de signo con el sismo, por eso
    en todo el alto y no solo en la mitad traccionada). `fs`: esfuerzo de servicio del acero principal (MPa, 9-19).
    None si no hace falta."""
    if h <= H_ACERO_LATERAL + 1e-9:
        return None
    libre = h - 2 * (rec + 2 * D_ESTRIBO_VC / 100)               # entre las barras superior e inferior (Ø3/4" típico)
    s_max = s_max_lateral(fs, rec + D_ESTRIBO_VC / 100)               # Cc: recubrimiento + estribo Ø3/8"
    capas = max(1, math.ceil(libre / s_max - 1e-9) - 1)
    return {"capas": capas, "diametro": '3/8"', "s": round(libre / (capas + 1), 3), "texto": '2Ø3/8"', "s_max": round(s_max, 3),
            "fs": round(fs, 1) if fs else None}   # por capa


def grupos_vigas(vigas: List[VigaFEM]) -> List[List[str]]:
    """Vigas consecutivas sobre un mismo eje (comparten columna, son colineales y de la misma sección): cada grupo es
    una viga continua para el detalle, en orden desde un extremo."""
    tol = 1e-3
    dirn = {v.id: ((v.b[0] - v.a[0]) / (math.hypot(v.b[0] - v.a[0], v.b[1] - v.a[1]) or 1),
                   (v.b[1] - v.a[1]) / (math.hypot(v.b[0] - v.a[0], v.b[1] - v.a[1]) or 1)) for v in vigas}
    def igual(p: Tuple[float, float], q: Tuple[float, float]) -> bool:
        return abs(p[0] - q[0]) < tol and abs(p[1] - q[1]) < tol
    def sigue(u: VigaFEM, w: VigaFEM) -> bool:
        du, dw = dirn[u.id], dirn[w.id]
        return (abs(du[0] * dw[1] - du[1] * dw[0]) < 1e-3 and abs(u.ancho - w.ancho) < 1e-6 and abs(u.h - w.h) < 1e-6
                and any(igual(p, q) for p in (u.a, u.b) for q in (w.a, w.b)))
    libres = list(vigas)
    grupos: List[List[str]] = []
    while libres:
        g = [libres.pop(0)]
        crece = True
        while crece:
            crece = False
            for w in list(libres):
                if any(sigue(u, w) for u in g):
                    g.append(w)
                    libres.remove(w)
                    crece = True
        if len(g) > 1:
            du = dirn[g[0].id]
            s = lambda v: min(p[0] * du[0] + p[1] * du[1] for p in (v.a, v.b))   # noqa: E731
            grupos.append([v.id for v in sorted(g, key=s)])
    return grupos


def _area(armado: Optional[str]) -> float:
    m = re.match(r"(\d+)Ø(.+)", armado or "")
    return int(m.group(1)) * TABLA_ACEROS[m.group(2)]["area"] if m and m.group(2) in TABLA_ACEROS else 0.0


def unificar_corridos(res_v: Dict[str, Any], vigas: List[VigaFEM], ctx: Contexto) -> List[List[str]]:
    """Viga continua del eje: el corrido de cada cara es el mayor de sus tramos y los bastones se recalculan con él
    (si algún tramo necesita un corrido mayor, se repite con ese). Devuelve los grupos."""
    porid = {v.id: v for v in vigas}
    grupos = [g for g in grupos_vigas([v for v in vigas if v.id in res_v]) if all(k in res_v for k in g)]
    for g in grupos:
        for _ in range(3):
            corr = tuple(max((res_v[k][c] for k in g if res_v[k][c]), key=_area, default=None) for c in ("armado_inf", "armado_sup"))
            for k in g:
                armar_viga(res_v[k], porid[k], ctx, (res_v[k]["armado_inf"] is not None, res_v[k]["armado_sup"] is not None), corr)
            if all(res_v[k]["armado_inf"] == corr[0] and res_v[k]["armado_sup"] == corr[1] for k in g):
                break
        for k in g:
            res_v[k]["grupo"] = g
    return grupos


def _campos(comp: ComponenteFEM, sols: Dict[str, Any], servicio: List[Combo], ultimas: List[Combo]) -> Dict[str, Any]:
    """Malla y campos para dibujar: presión por combinación de servicio, asentamiento CM + CV y envolvente M."""
    n = len(comp.nodos) - len(comp.maestro)
    placa = comp.area_nodo[:n] > 0
    pres: Dict[str, List[float]] = {}
    for c in servicio:
        s = sols.get(c.nombre)
        if s is not None:
            pres[c.nombre] = np.round(s.presion[:n] / 10, 4).tolist()
    s = sols.get("CM + CV")
    w = np.round(-s.u[:n, 0] * 100, 4).tolist() if s is not None else []
    mx_max = np.full(len(comp.elems), -np.inf)
    mx_min = np.full(len(comp.elems), np.inf)
    my_max, my_min = mx_max.copy(), mx_min.copy()
    for c in ultimas:
        s = sols.get(c.nombre)
        if s is None or not len(comp.elems):
            continue
        me = s.momentos_elementos()
        mx_max, mx_min = np.maximum(mx_max, me[:, 0]), np.minimum(mx_min, me[:, 0])
        my_max, my_min = np.maximum(my_max, me[:, 1]), np.minimum(my_min, me[:, 1])
    lim = lambda a: np.round(np.where(np.isfinite(a), a, 0.0), 3).tolist()  # noqa: E731
    return {"zapatas": [z.id for z in comp.zapatas], "nodos": np.round(comp.nodos[:n], 4).tolist(),
            "placa": placa.tolist(), "elems": comp.elems.tolist(), "zapata_elem": [comp.zapatas[i].id for i in comp.zapata_elem],
            "presion": pres, "asentamiento": w, "m11_max": lim(mx_max), "m11_min": lim(mx_min),
            "m22_max": lim(my_max), "m22_min": lim(my_min)}


# ---------------------------------------------------------------------------------------------------------------------
# Entradas del servidor IPC

def entrada(ed: EdificioDTO, p: Dict[str, Any]) -> Tuple[Contexto, ModeloCimentacionDTO]:
    cfg = ConfiguracionCimentacion.from_dict(p.get("config"))
    ctx = contexto(ed, cfg, p.get("huellas"), p.get("diametros_llegada"))
    ctx.sin_zapata = set(p.get("sin_zapata") or [])
    return ctx, ModeloCimentacionDTO.from_dict(p.get("modelo"))


def cimentacion_verificar(ed: EdificioDTO, p: Dict[str, Any]) -> Dict[str, Any]:
    ctx, modelo = entrada(ed, p)
    return limpiar(verificar(ctx, modelo))


def cimentacion_proponer(ed: EdificioDTO, p: Dict[str, Any]) -> Dict[str, Any]:
    from .cimentacion.optimizacion import proponer
    ctx, modelo = entrada(ed, p)
    nuevo = proponer(ctx, modelo)
    return limpiar({"modelo": nuevo.to_dict(), "resultado": verificar(ctx, nuevo)})


def cimentacion_optimizar(ed: EdificioDTO, p: Dict[str, Any]) -> Dict[str, Any]:
    from .cimentacion.optimizacion import optimizar
    ctx, modelo = entrada(ed, p)
    nuevo = optimizar(ctx, modelo)
    return limpiar({"modelo": nuevo.to_dict(), "resultado": verificar(ctx, nuevo)})


def cimentacion_exportar_safe(ed: EdificioDTO, p: Dict[str, Any], sm: Any = None) -> Dict[str, Any]:
    """Cimentación al SAFE abierto: ``modo`` «completo» (modelo nuevo) o «cargas» (solo patrones, cargas y combinaciones)."""
    from .cimentacion.safe import ErrorSafe, conectar_safe, exportar
    ctx, modelo = entrada(ed, p)
    try:
        modo = str(p.get("modo") or "completo")
        ctx.sismo_con_signo = dict((ed.info or {}).get("sismo_con_signo") or {})
        r = exportar(ctx, modelo, sm or conectar_safe(modo), modo)
        base = min(ed.niveles, key=lambda n: n.z).nombre if ed.niveles else None
        if r["exportado"] and any(p.material == "albanileria" and p.nivel in (None, base) for p in ed.placas):
            r["mensaje"] += " Sin la carga de los muros de albañilería: va a su cimiento corrido."
        return limpiar(r)
    except ErrorSafe as e:
        return {"exportado": False, "mensaje": str(e)}


def cimentacion_cargas_base(ed: EdificioDTO, p: Dict[str, Any]) -> Dict[str, Any]:
    """Fuerza de cada columna y placa sobre la cimentación por caso, en globales con z hacia arriba, [Fx, Fy, Fz, Mx, My,
    Mz] en (cx, cy), el nudo de ETABS de la columna o el centroide de la placa: lo mismo que recibe el FEM. Una placa trae
    además la de cada nudo de su base (``nudos``), que es la reacción que entrega ETABS; la suya es solo su suma. Para
    verlas en el 3D y revisar signos."""
    cs = unir_contiguos(cargas_base(ed, {k: [tuple(q) for q in v] for k, v in (p.get("huellas") or {}).items()}))
    return {"elementos": [{"id": c.id, "tipo": c.tipo, "etiqueta": c.etiqueta or c.id, "cx": round(c.cx, 4), "cy": round(c.cy, 4),
                           "casos": {k: [round(float(x), 4) for x in v] for k, v in c.casos.items()},
                           "nudos": [{"x": round(x, 4), "y": round(y, 4), "casos": {k: [round(float(f), 4) for f in v] for k, v in n.items()}}
                                     for x, y, n in c.nudos]} for c in cs.values()],
            "sismo_con_signo": dict((ed.info or {}).get("sismo_con_signo") or {})}
