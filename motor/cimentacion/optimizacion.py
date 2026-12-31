# -*- coding: utf-8 -*-
"""Proponer y Optimizar la cimentación.

Proponer: una zapata aislada por columna, centrada en su nudo de ETABS (donde llega la carga, aunque el punto de
inserción corra el concreto), y una combinada por placa (con las columnas que la tocan), con volados iguales; una placa
nunca lleva zapata aislada. Las dimensiones se buscan con la zapata rígida (rápido) y se confirman con el FEM. Dos
zapatas que se solapan o quedan a menos de ``sep_min_zapatas`` (separación libre entre rectángulos) se reemplazan por
una combinada con todas sus columnas y placas, que se vuelve a dimensionar; se repite hasta que no quede ninguna, también
después del FEM (que puede agrandarlas).
Optimizar: igual, pero conserva la intención de lo dibujado: el tipo, los bordes al ras de una columna o placa
(perimetral, esquinera), las columnas de una combinada y las vigas. Con vigas o zapatas que se tocan, el grupo se
dimensiona con el FEM porque el modelo rígido no ve la viga.

Criterios: volados iguales en los lados libres, pasos de 0.05 m (B, L, h); h ≥ h mínimo (anclaje); presión y
contacto en servicio con el modelo rígido; punzonamiento, corte y flexión con las fuerzas de sección rígidas.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING, Dict, List, Optional, Sequence, Tuple

from ..etabs.schemas import (ModeloCimentacionDTO, SeccionZapataDTO, ZapataDTO, nombre_seccion_zapata)
from .cargas import CargaElemento, combinar
from .rigido import CargaPuntual, analisis_rigido
from .suelo import GAMMA_CONCRETO
from .verificacion import CortesRigido, disenar_zapata, factor_qadm_sismo, peralte_efectivo
from .malla import ZapataFEM

if TYPE_CHECKING:
    from ..cimentacion_engine import Contexto

Caja = Tuple[float, float, float, float]
V_MAX = 4.0
H_MAX = 2.0
N_RIGIDO = 30
RONDAS_FEM = 12
RONDAS_SEPARACION = 4      # FEM → unir las que se juntaron → FEM de las nuevas


@dataclass
class Grupo:
    """Elementos que comparten una zapata y los lados que no se mueven."""
    regiones: List[CargaElemento]
    fijos: Dict[str, float]          # "x0" | "x1" | "y0" | "y1" → coordenada fija (borde al ras)
    # Zapata de una columna, en cada dirección sin borde fijo: el nudo de la columna o, movida a mano, su centro
    centro: Tuple[Optional[float], Optional[float]] = (None, None)

    def caja(self) -> Caja:
        """Rectángulo de los elementos; en la dirección con centro, el simétrico respecto a él que los cubre."""
        cs = [r.caja() for r in self.regiones]
        k = min(c[0] for c in cs), min(c[1] for c in cs), max(c[2] for c in cs), max(c[3] for c in cs)
        (x0, x1), (y0, y1) = ((a, b) if c is None else (min(a, 2 * c - b), max(b, 2 * c - a))
                              for c, a, b in ((self.centro[0], k[0], k[2]), (self.centro[1], k[1], k[3])))
        return x0, y0, x1, y1


def _toca(a: Caja, b: Caja, tol: float = 0.01) -> bool:
    return a[0] <= b[2] + tol and b[0] <= a[2] + tol and a[1] <= b[3] + tol and b[1] <= a[3] + tol


def separacion(a: Caja, b: Caja) -> float:
    """Distancia libre entre dos rectángulos; 0 si se tocan y negativa si se solapan."""
    dx, dy = max(b[0] - a[2], a[0] - b[2]), max(b[1] - a[3], a[1] - b[3])
    return math.hypot(dx, dy) if dx > 0 and dy > 0 else max(dx, dy)     # en diagonal: de esquina a esquina


def _par_mas_junto(cajas: Sequence[Caja], sep: float) -> Optional[Tuple[int, int]]:
    """Índices (i < j) de las dos zapatas más juntas si su separación libre es menor que ``sep``."""
    s, i, j = min(((separacion(cajas[i], cajas[j]), i, j) for j in range(len(cajas)) for i in range(j)),
                  default=(math.inf, -1, -1))
    return (i, j) if s < sep - 1e-6 else None


def _caja_con_volado(g: Grupo, v: float, paso: float) -> Caja:
    """Rectángulo con volado v en los lados libres (con centro, desde la caja simétrica respecto a él)."""
    k = g.caja()
    out = []
    for i, (nom, lo, hi) in enumerate((("x", k[0], k[2]), ("y", k[1], k[3]))):
        a, b = g.fijos.get(f"{nom}0"), g.fijos.get(f"{nom}1")
        if a is not None and b is not None:
            out.append((a, b))
        elif a is not None:
            out.append((a, a + _red(hi + v - a, paso)))
        elif b is not None:
            out.append((b - _red(b - (lo - v), paso), b))
        else:
            L = _red(hi - lo + 2 * v, paso)
            c = (lo + hi) / 2
            out.append((c - L / 2, c + L / 2))
    return (out[0][0], out[1][0], out[0][1], out[1][1])


def _red(v: float, paso: float) -> float:
    return round(math.ceil(v / paso - 1e-6) * paso, 3)


def _cargas_rigidas(g: Grupo, factores: Dict[str, float]) -> List[CargaPuntual]:
    out = []
    for r in g.regiones:
        f = combinar(r.casos, factores)
        out.append(CargaPuntual(r.cx, r.cy, f[2], f[3], f[4]))
    return out


def _q_abajo(ctx: "Contexto", h: float, factores: Dict[str, float], z: Optional[ZapataDTO]) -> float:
    cm = GAMMA_CONCRETO * h + ctx.q_relleno(z, h)
    return factores.get("CM", 0.0) * cm + factores.get("CV", 0.0) * ctx.cfg.sc_piso


def _servicio_ok(ctx: "Contexto", g: Grupo, caja: Caja, h: float, z: Optional[ZapataDTO]) -> bool:
    qadm = ctx.qadm(z) * 10
    for c in (c for c in ctx.combos if c.tipo == "servicio"):
        r = analisis_rigido(caja, _cargas_rigidas(g, c.factores), _q_abajo(ctx, h, c.factores, z), ctx.ks(z), N_RIGIDO, celdas=False)
        req = ctx.cfg.contacto_min_sismo if c.sismica else 0.999
        if r.volteo or r.contacto < req or r.qmax > qadm * (factor_qadm_sismo(ctx.cfg) if c.sismica else 1.0) + 1e-6:
            return False
    return True


def _concreto_ok(ctx: "Contexto", g: Grupo, caja: Caja, h: float, z: Optional[ZapataDTO], solo: Optional[str] = None
                 ) -> Tuple[bool, str]:
    """Si el concreto cumple y la combinación que más lo exige; ``solo``: con esa combinación nada más. El diseño usa la
    envolvente: lo que falla con una combinación falla con todas."""
    p = ctx.params
    zf = ZapataFEM("_", caja, h, ctx.ks(z), ctx.E, d=peralte_efectivo(h, p))
    from ..cimentacion_engine import region
    regs = [region(r) for r in g.regiones]
    cortes = {}
    n = N_RIGIDO
    area = (caja[2] - caja[0]) * (caja[3] - caja[1]) / n ** 2
    for c in (c for c in ctx.combos if c.tipo == "ultima" and solo in (None, c.nombre)):
        r = analisis_rigido(caja, _cargas_rigidas(g, c.factores), _q_abajo(ctx, h, c.factores, z), ctx.ks(z), n)
        if r.volteo:
            continue
        cortes[c.nombre] = CortesRigido(r.puntos, r.q, area, _q_abajo(ctx, h, c.factores, z), regs,
                                        {x.id: combinar(x.casos, c.factores) for x in g.regiones})
    lx = sorted({caja[0], caja[2]} | {v for x in regs for v in (x.caja()[0], x.caja()[2])})
    ly = sorted({caja[1], caja[3]} | {v for x in regs for v in (x.caja()[1], x.caja()[3])})
    if len(regs) > 1:     # entre columnas: secciones cada 0.25 m
        lx = sorted(set(lx) | {caja[0] + 0.25 * k for k in range(1, int((caja[2] - caja[0]) / 0.25))})
        ly = sorted(set(ly) | {caja[1] + 0.25 * k for k in range(1, int((caja[3] - caja[1]) / 0.25))})
    d = disenar_zapata(zf, regs, cortes, lx, ly, p)
    dcs = [(x["dc"], x["combo"]) for k in ("punzonamiento", "corte") for x in d[k].values()]  # type: ignore[union-attr]
    flex_ok = all(x.get("as_inf") is not None and x.get("armado_inf") and not (x.get("mu_neg", 0) < 0 and x.get("as_sup") is None)
                  for x in d["flexion"].values())  # type: ignore[union-attr]
    return flex_ok and all(dc <= 1.0 for dc, _ in dcs), max(dcs, default=(0.0, ""))[1]


def volado_inicial(ctx: "Contexto", g: Grupo, z: Optional[ZapataDTO]) -> float:
    """Volado con el que el área alcanza para CM + CV centrada (con 10 % de peso propio), un poco por debajo."""
    k = g.caja()
    a, b = k[2] - k[0], k[3] - k[1]
    P = -sum(combinar(r.casos, {"CM": 1.0, "CV": 1.0})[2] for r in g.regiones)
    A = max(P, 0.0) * 1.10 / (ctx.qadm(z) * 10)
    v = max(0.10, (-(a + b) + math.sqrt((a + b) ** 2 + 4 * max(A - a * b, 0.0))) / 4 - 0.15)
    return math.floor(v / ctx.cfg.paso_dim) * ctx.cfg.paso_dim


def area_centrada(ctx: "Contexto", g: Grupo, z: Optional[ZapataDTO]) -> float:
    """m², área de la zapata centrada para CM + CV (con 10 % de peso propio), no menor que la de los elementos."""
    k = g.caja()
    P = -sum(combinar(r.casos, {"CM": 1.0, "CV": 1.0})[2] for r in g.regiones)
    return max(max(P, 0.0) * 1.10 / (ctx.qadm(z) * 10), (k[2] - k[0]) * (k[3] - k[1]))


# Zapata de lindero sin viga de conexión (R2-MAT-53): no se agranda para recentrar la carga más allá de este múltiplo del
# área centrada; queda con su falla y su salida (viga de conexión o combinada), como la práctica de las tesis
FACTOR_AREA_LINDERO = 1.5


def dimensionar_rigido(ctx: "Contexto", g: Grupo, z: Optional[ZapataDTO], area_max: Optional[float] = None) -> Tuple[Caja, float]:
    """Menor volado y menor h que cumplen servicio y concreto con la zapata rígida; con ``area_max`` el volado no crece
    más allá de esa área (la zapata queda con su falla)."""
    paso = ctx.cfg.paso_dim
    h = ctx.h_minimo([r.id for r in g.regiones])
    v0 = volado_inicial(ctx, g, z)
    caja = _caja_con_volado(g, v0, paso)
    rige = ""                      # combinación que rigió el peralte anterior: se prueba primero y descarta casi todos
    while h <= H_MAX + 1e-9:
        v = v0
        while v <= V_MAX + 1e-9:
            caja = _caja_con_volado(g, v, paso)
            if _servicio_ok(ctx, g, caja, h, z):
                break
            if area_max is not None and (caja[2] - caja[0]) * (caja[3] - caja[1]) >= area_max - 1e-9:
                break
            v = round(v + paso, 3)
        v0 = v
        if not rige or _concreto_ok(ctx, g, caja, h, z, rige)[0]:
            ok, rige = _concreto_ok(ctx, g, caja, h, z)
            if ok:
                return caja, h
        h = round(h + paso, 3)
    return caja, H_MAX


# ---------------------------------------------------------------------------------------------------------------------

def _seccion(modelo: ModeloCimentacionDTO, h: float) -> str:
    nom = nombre_seccion_zapata(h)
    if not any(s.nombre == nom for s in modelo.secciones_zapata):
        modelo.secciones_zapata.append(SeccionZapataDTO(nom, h))
    return nom


def _nuevo_id(usados: Sequence[str]) -> str:
    k = 1
    while f"Z{k}" in usados:
        k += 1
    return f"Z{k}"


def grupos_propuestos(ctx: "Contexto") -> List[Grupo]:
    """Una combinada por placa (con las columnas que la tocan) y una aislada por cada columna restante; las columnetas de
    albañilería (``ctx.sin_zapata``) van sobre su cimiento corrido."""
    placas = [c for c in ctx.cargas.values() if c.tipo == "placa"]
    cols = [c for c in ctx.cargas.values() if c.tipo == "columna" and c.id not in getattr(ctx, "sin_zapata", set())]
    usadas: set = set()
    grupos: List[Grupo] = []
    for p in placas:
        regs = [p] + [c for c in cols if c.id not in usadas and _toca(c.caja(), p.caja())]
        usadas |= {c.id for c in regs}
        grupos.append(Grupo(regs, {}))
    grupos += [Grupo([c], {}, (c.cx, c.cy)) for c in cols if c.id not in usadas]
    return grupos


def _tipo(g: Grupo) -> str:
    return "combinada" if len(g.regiones) > 1 or g.regiones[0].tipo == "placa" else "aislada"   # placa: nunca aislada


def _unir_cercanas(ctx: "Contexto", modelo: ModeloCimentacionDTO, grupo_de: Dict[str, Grupo]) -> set:
    """Mientras dos zapatas se solapen o queden a menos de sep_min, las más juntas pasan a ser una combinada con todas
    sus columnas y placas, dimensionada de nuevo. Devuelve los ids de las combinadas nuevas. Termina: cada unión quita
    una zapata."""
    nuevas: set = set()
    while (par := _par_mas_junto([(z.x0, z.y0, z.x1, z.y1) for z in modelo.zapatas], ctx.cfg.sep_min_zapatas)):
        a, b = modelo.zapatas[par[0]], modelo.zapatas[par[1]]
        g = Grupo(grupo_de.pop(a.id).regiones + grupo_de.pop(b.id).regiones, {})
        caja, h = dimensionar_rigido(ctx, g, None)
        modelo.zapatas[par[0]] = _zapata(modelo, g, caja, h, _tipo(g), a.id)
        del modelo.zapatas[par[1]]
        grupo_de[a.id] = g
        nuevas = (nuevas - {b.id}) | {a.id}
    return nuevas


def proponer(ctx: "Contexto", base: ModeloCimentacionDTO) -> ModeloCimentacionDTO:
    modelo = ModeloCimentacionDTO(zapatas=[], vigas=[], secciones_zapata=list(base.secciones_zapata),
                                  secciones_viga=list(base.secciones_viga))
    grupo_de: Dict[str, Grupo] = {}
    for g in grupos_propuestos(ctx):
        caja, h = dimensionar_rigido(ctx, g, None)
        modelo.zapatas.append(_zapata(modelo, g, caja, h, _tipo(g)))
        grupo_de[modelo.zapatas[-1].id] = g
    _unir_cercanas(ctx, modelo, grupo_de)
    revisar = {z.id for z in modelo.zapatas}
    for _ in range(RONDAS_SEPARACION):
        _confirmar_fem(ctx, modelo, revisar)
        revisar = _unir_cercanas(ctx, modelo, grupo_de)     # el FEM pudo agrandarlas hasta juntarlas
        if not revisar:
            break
    for k, z in enumerate(modelo.zapatas, 1):             # sin huecos en la numeración tras unir
        z.id = f"Z{k}"
    modelo.secciones_zapata = [s for s in modelo.secciones_zapata if any(z.seccion == s.nombre for z in modelo.zapatas)] \
        or modelo.secciones_zapata[:1]
    return modelo


def _zapata(modelo: ModeloCimentacionDTO, g: Grupo, caja: Caja, h: float, tipo: str, zid: Optional[str] = None,
            previa: Optional[ZapataDTO] = None) -> ZapataDTO:
    r = lambda v: round(v, 3)  # noqa: E731
    z = ZapataDTO(zid or _nuevo_id([q.id for q in modelo.zapatas]), tipo, r(caja[0]), r(caja[1]), r(caja[2]), r(caja[3]),
                  _seccion(modelo, h), *([x.id for r in g.regiones for x in (r.miembros or [r]) if x.tipo == t] for t in ("columna", "placa")))
    if previa:
        z.tipo_manual, z.qadm, z.ks, z.hr = previa.tipo_manual, previa.qadm, previa.ks, previa.hr
    return z


def _confirmar_fem(ctx: "Contexto", modelo: ModeloCimentacionDTO, ids: set, rondas: int = 4) -> None:
    """Verifica con el FEM y agranda lo que falle por flexibilidad: volado si falla el suelo, h si el concreto."""
    from ..cimentacion_engine import verificar
    sub = _cerradura(ctx, modelo, ids)
    for _ in range(rondas):
        res = verificar(ctx, ModeloCimentacionDTO([z for z in modelo.zapatas if z.id in sub], modelo.vigas,
                                                   modelo.secciones_zapata, modelo.secciones_viga))["zapatas"]
        cambio = False
        for z in modelo.zapatas:
            r = res.get(z.id)
            if z.id not in ids or not r or r["estado"] == "ok":
                continue
            fijos = _fijos(ctx, z)
            if r["presion"]["dc"] > 1 or r["contacto"]["dc"] > 1:
                paso = ctx.cfg.paso_dim
                if "x0" not in fijos: z.x0 = round(z.x0 - paso, 3)  # noqa: E701
                if "x1" not in fijos: z.x1 = round(z.x1 + paso, 3)  # noqa: E701
                if "y0" not in fijos: z.y0 = round(z.y0 - paso, 3)  # noqa: E701
                if "y1" not in fijos: z.y1 = round(z.y1 + paso, 3)  # noqa: E701
            else:
                z.seccion = _seccion(modelo, round(modelo.seccion_zapata(z.seccion).h + ctx.cfg.paso_dim, 3))
            cambio = True
        if not cambio:
            return


def _cerradura(ctx: "Contexto", modelo: ModeloCimentacionDTO, ids: set) -> set:
    """Zapatas a analizar juntas: las pedidas, las que tocan y las unidas por vigas (para no dejar columnas sueltas)."""
    sub = set(ids)
    while True:
        nuevo = set(sub)
        for z in modelo.zapatas:
            if z.id in nuevo:
                continue
            caja = (z.x0, z.y0, z.x1, z.y1)
            if any(_toca(caja, (o.x0, o.y0, o.x1, o.y1), 0.0) for o in modelo.zapatas if o.id in sub):
                nuevo.add(z.id)
        cols_sub = {c for z in modelo.zapatas if z.id in nuevo for c in z.columnas + z.placas}
        for v in modelo.vigas:
            if v.colA in cols_sub or v.colB in cols_sub:
                nuevo |= {z.id for z in modelo.zapatas if v.colA in z.columnas + z.placas or v.colB in z.columnas + z.placas}
        if nuevo == sub:
            return sub
        sub = nuevo


def _regiones_en(ctx: "Contexto", z: ZapataDTO) -> List[CargaElemento]:
    return [c for c in ctx.cargas.values() if z.x0 - 1e-3 <= c.cx <= z.x1 + 1e-3 and z.y0 - 1e-3 <= c.cy <= z.y1 + 1e-3]


def _fijos(ctx: "Contexto", z: ZapataDTO) -> Dict[str, float]:
    """Bordes al ras (2 cm) de una cara de columna o placa: el lindero no se mueve."""
    fijos: Dict[str, float] = {}
    for c in _regiones_en(ctx, z):
        k = c.caja()
        for nom, zv, cv in (("x0", z.x0, k[0]), ("x1", z.x1, k[2]), ("y0", z.y0, k[1]), ("y1", z.y1, k[3])):
            if abs(zv - cv) < 0.02:
                fijos[nom] = zv
    return fijos


def optimizar(ctx: "Contexto", base: ModeloCimentacionDTO) -> ModeloCimentacionDTO:
    modelo = ModeloCimentacionDTO(zapatas=[], vigas=list(base.vigas), secciones_zapata=list(base.secciones_zapata),
                                  secciones_viga=list(base.secciones_viga))
    con_viga = {c for v in base.vigas for c in (v.colA, v.colB)}
    por_fem: set = set()
    sin_inflar: set = set()
    for z in base.zapatas:
        regs = _regiones_en(ctx, z)
        if not regs:
            modelo.zapatas.append(z)
            continue
        fijos = _fijos(ctx, z)
        toca_otra = any(o.id != z.id and _toca((z.x0, z.y0, z.x1, z.y1), (o.x0, o.y0, o.x1, o.y1), 0.0) for o in base.zapatas)
        una = len(regs) == 1 and regs[0].tipo == "columna"
        libre = lambda e, a, b: (a + b) / 2 if una and f"{e}0" not in fijos and f"{e}1" not in fijos else None  # noqa: E731
        g = Grupo(regs, fijos, (libre("x", z.x0, z.x1), libre("y", z.y0, z.y1)))
        if toca_otra or any(r.id in con_viga for r in regs):
            por_fem.add(z.id)            # el rígido no ve la viga ni la zapata vecina: se ajusta con el FEM
            modelo.zapatas.append(_zapata(modelo, g, _caja_con_volado(g, volado_inicial(ctx, g, z), ctx.cfg.paso_dim),
                                          ctx.h_minimo([r.id for r in regs]), z.tipo, z.id, z))
            continue
        lindero = bool(fijos) and z.tipo != "combinada"    # perimetral o esquinera, sin viga de conexión ni zapata vecina
        caja, h = dimensionar_rigido(ctx, g, z, FACTOR_AREA_LINDERO * area_centrada(ctx, g, z) if lindero else None)
        modelo.zapatas.append(_zapata(modelo, g, caja, h, z.tipo, z.id, z))
        if lindero:
            sin_inflar.add(z.id)
    _confirmar_fem(ctx, modelo, {z.id for z in modelo.zapatas} - sin_inflar, rondas=2)    # flexibilidad de las rígidas
    if por_fem:
        _confirmar_fem(ctx, modelo, por_fem, rondas=RONDAS_FEM)
    usadas = {z.seccion for z in modelo.zapatas}
    modelo.secciones_zapata = [s for s in modelo.secciones_zapata if s.nombre in usadas] or modelo.secciones_zapata[:1]
    return modelo
