# -*- coding: utf-8 -*-
"""Motor de losas: análisis por elementos finitos de un entrepiso y diseño de sus franjas (aligeradas y macizas).

Entrada: el edificio cargado (vigas, columnas y muros del nivel), las losas del nivel tal como están en la app
(``ModeloLosasDTO``: sección, dirección y cargas de cada paño, tabiques, franjas) y la ``ConfiguracionLosas``.

Pasos (lo que se haría a mano en ETABS, solo para ese piso):
1. Losas como Shell-Thin con sus dimensiones reales (aligerada: ala 5, nervios 10 @ 40) y agrietadas con los
   modificadores de la configuración; vigas como Frame (I = 0.5, J ≈ 0), las del modelo analítico de ETABS barra por
   barra (nudos, rótulas, zona rígida y cargas donde están); columnas como apoyos elásticos, con su zona rígida; muros de
   abajo y de arriba como en ETABS, un Shell-Thin por objeto de muro con los nudos de la losa atados a su borde. Las
   vigas chatas y de borde dibujadas en la app, como una chata de ETABS: barra b × h en el plano de la losa, llevada
   del eje de un apoyo al del otro; no parten tramos ni bandas de franjas.
2. Malla «Rectangular» de ETABS por paño (``tam_malla``, refinada a lo largo de chatas y tabiques), casos CM y CV,
   combinación 1.4·CM + 1.7·CV. Con «Alternancia de carga viva» (losas/alternancia.py), además, los casos que cargan
   solo parte de los paños: cada paño se resuelve por separado con la misma factorización y los casos se suman; las
   franjas llevan su envolvente (M⁺ del máximo, M⁻ del mínimo, |Vu| mayor) y la deflexión, la del caso más desfavorable.
3. Franjas de diseño: una por paño corrido en la dirección de las viguetas (ancho = una vigueta, sobre la más cercana
   al centro) o de 1 m en las dos direcciones de la maciza, y en el aligerado otra bajo cada tabique que la del centro
   no ve (bajo un tabique paralelo, doble vigueta); momentos y cortantes integrados como «Strip Forces» de
   ETABS y leídos a la cara del apoyo.
4. Diseño por tramo (flexión, corte con ensanches, deflexiones) y armado de la franja completa con sus cortes.
5. Encuentro entre franjas del mismo sentido (maciza con aligerada, cambio de peralte): el acero inferior no pasa; el
   superior del apoyo común es uno solo, lo pone la maciza (o la de más acero) y cubre el negativo de la otra. Si la
   losa vecina cambia de sentido, el acero superior entra 0.40 m en ella. El armado fijado a mano se respeta.

Salida JSON para la planta del nivel: malla y campos, franjas con diagramas, verificaciones, armado y avisos.
"""
from __future__ import annotations

import math
import time
from dataclasses import dataclass, field, replace
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from .columnas.geometria import area_centroide, inercias
from .export.json_exporter import limpiar
from .etabs.schemas import ConfiguracionLosas, EdificioDTO, ModeloLosasDTO, NivelDTO, PanoLosaDTO, PlacaDTO
from .losas import alternancia as alt
from .losas import armado as arm
from .losas import chata as dis_chata
from .losas.alternancia import HOLGURA_VECINO, cubierto as _cubierto
from .losas.deflexiones import PERALTE_MINIMO, verificar as verificar_deflexion
from .losas.diseno import Material, SeccionDiseno, as_requerido, i_cr, m_cr, phi_mn, phi_vc
from .losas.elementos import j_rectangulo
from .losas.franjas import DELTA, Franja, cortes, lineas as lineas_malla
from .losas.malla import ColumnaFEM, MallaLosa, MuroFEM, PanoFEM, UNION, VigaFEM, dentro, mallar
from .losas.modelo import CargaLineal, ErrorModelo, Liberacion, ModeloLosa
from .losas.secciones import GAMMA_CONCRETO, NU, SeccionLosa

E_ALBANILERIA = 325000.0          # tonf/m²: 500·f'm con f'm = 65 kgf/cm² (E.070)
LN_MINIMA = 0.30                  # m: tramos más cortos se absorben en el apoyo
H_CHATA = 0.25                    # m: viga chata (como en vigas, ConfiguracionArmado.es_chata): no parte tramos ni bandas
LUZ_COSTURA = (5.5, 9.0)          # m: desde 5.5 una vigueta de distribución; desde 9, dos
CONTINUIDAD = 0.40                # m: lo que entra el acero superior en la losa vecina de otro sentido o sección (anclaje)


def e_concreto(fc: float, Ec: Optional[float] = None) -> float:
    """tonf/m²: el Ec del material de ETABS (kgf/cm²); sin él, 15000·√f'c."""
    return (Ec if Ec else 15000 * math.sqrt(fc)) * 10


@dataclass
class LineaApoyo:
    """Viga o muro en planta, como línea de apoyo de las franjas (eje físico y ancho)."""
    id: str
    tipo: str                     # "viga" | "muro" | "chata" (dibujada en la app)
    a: Tuple[float, float]
    b: Tuple[float, float]
    ancho: float
    h: float = 0.0                # m, peralte de la viga (0 en muros)


@dataclass
class Contexto:
    ed: EdificioDTO
    cfg: ConfiguracionLosas
    modelo: ModeloLosasDTO
    nivel: NivelDTO
    superior: Optional[NivelDTO]
    avisos: List[str] = field(default_factory=list)

    @property
    def mat(self) -> Material:
        return Material(self.cfg.fc, self.cfg.fy)

    def seccion(self, p: PanoLosaDTO) -> SeccionLosa:
        s = self.modelo.seccion(p.seccion)
        return SeccionLosa(s.nombre, s.tipo, s.h, s.hf, s.bw, s.s)


def contexto(ed: EdificioDTO, p: Dict[str, Any]) -> Contexto:
    modelo = ModeloLosasDTO.from_dict(p.get("modelo"))
    niveles = sorted(ed.niveles, key=lambda n: n.z)
    k = next((i for i, n in enumerate(niveles) if n.nombre == modelo.nivel), None)
    if k is None:
        raise ValueError(f"No existe el nivel «{modelo.nivel}».")
    cfg = ConfiguracionLosas.from_dict(p.get("config"))
    # Todo lo que se corte en esta llamada, a múltiplos de 5 o 10 cm; con coeficientes, siempre de 10
    arm.fijar_paso(0.10 if cfg.criterio_corte == "coeficientes" else cfg.paso_corte)
    return Contexto(ed, cfg, modelo, niveles[k], niveles[k + 1] if k + 1 < len(niveles) else None)


# ---------------------------------------------------------------------------------------------------------------------
# Modelo de elementos finitos del nivel

def panos_fem(ctx: Contexto) -> Tuple[List[PanoFEM], List[SeccionLosa]]:
    cfg = ctx.cfg
    panos: List[PanoFEM] = []
    secs: List[SeccionLosa] = []
    r = cfg.mod_transversal / cfg.mod_losa if cfg.mod_losa else 1.0
    for p in ctx.modelo.panos:
        sec = ctx.seccion(p)
        E, nu = e_concreto(cfg.fc, p.Ec), p.nu or NU
        D1, D2, D33 = sec.rigidez(E, nu)
        if sec.aligerada:
            mod = {"diseno": (cfg.mod_losa, cfg.mod_transversal, cfg.mod_transversal), "servicio": (1.0, r, r)}
        else:
            mod = {"diseno": (cfg.mod_losa,) * 3, "servicio": (1.0, 1.0, 1.0)}
        panos.append(PanoFEM(p.id, [(float(x), float(y)) for x, y in p.poligono], D1, D2, D33, nu,
                             math.pi / 2 if sec.aligerada and p.direccion.upper() == "Y" else 0.0, mod,
                             {"CM": p.cm, "CV": p.cv}, E * sec.h ** 3 / 12))
        secs.append(sec)
    return panos, secs


def vigas_fem(ctx: Contexto) -> Tuple[List[VigaFEM], List[LineaApoyo]]:
    """Vigas del nivel: las del modelo analítico de ETABS, cada barra de nudo a nudo con sus rótulas, su zona rígida (con
    rótula, todo el brazo: ETABS la pone en la cara) y sus cargas donde están. Un modelo guardado sin ellas usa los
    tramos de los pórticos, de centro a centro de apoyos y con la carga promedio."""
    cfg, ed, nivel = ctx.cfg, ctx.ed, ctx.nivel.nombre
    mod = {k: (cfg.mod_viga, cfg.mod_torsion_viga) for k in ("diseno", "servicio")}
    vigas: List[VigaFEM] = []
    lineas: List[LineaApoyo] = []

    def agregar(vid: str, a: Tuple[float, float], b: Tuple[float, float], bw: float, h: float, fc: float, cargas: Dict[str, float],
                art: Tuple[bool, bool], exc: float, Ec: float = 0.0, rigido: Tuple[float, float] = (0.0, 0.0),
                parciales: Sequence[Tuple[str, float, float, float, float]] = (), nu: float = 0.0,
                perfil: Sequence[Sequence[float]] = ()) -> None:
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        if L < 0.05 or bw <= 0 or h <= 0:
            return
        E = e_concreto(fc or cfg.fc, Ec)
        G = E / (2 * (1 + (nu or NU)))
        area, rigideces = bw * h, []
        if perfil:                                               # cartela: rigidez en 21 puntos y peso del área media
            ss, hs, bs = zip(*perfil)
            for s in np.linspace(0.0, L, 21):
                hx, bx = float(np.interp(s, ss, hs)) / 100, float(np.interp(s, ss, bs)) / 100
                rigideces.append((float(s), E * bx * hx ** 3 / 12, G * 5 / 6 * bx * hx, G * j_rectangulo(bx, hx)))
            area = float(np.mean([r[2] for r in rigideces])) / (G * 5 / 6)
        q = {"CM": (GAMMA_CONCRETO * area if cfg.peso_vigas else 0.0) + cargas.get("CM", 0.0), "CV": cargas.get("CV", 0.0)}
        vigas.append(VigaFEM(vid, a, b, bw, E * bw * h ** 3 / 12, G * 5 / 6 * bw * h, G * j_rectangulo(bw, h), mod, q, art[0], art[1],
                             rigido[0], rigido[1], list(parciales), rigideces))
        nx, ny = -(b[1] - a[1]) / L, (b[0] - a[0]) / L          # eje físico: corrido ``exc`` hacia la normal
        lineas.append(LineaApoyo(vid, "viga", (a[0] + exc * nx, a[1] + exc * ny), (b[0] + exc * nx, b[1] + exc * ny), bw, h))

    if ed.vigas_analiticas:
        for w in ed.vigas_analiticas:
            if w.nivel != nivel:
                continue
            L = math.hypot(w.x2 - w.x1, w.y2 - w.y1)
            uniformes: Dict[str, float] = {}
            parciales: List[Tuple[str, float, float, float, float]] = []
            for caso, x0, x1, w0, w1 in w.cargas:
                if x0 <= 1e-4 and x1 >= L - 1e-4 and abs(w1 - w0) < 1e-9:
                    uniformes[caso] = uniformes.get(caso, 0.0) + w0
                else:
                    parciales.append((caso, float(x0), float(x1), float(w0), float(w1)))
            parciales += [(caso, float(d), float(d), float(P), float(P)) for caso, d, P in w.puntuales]
            rigido = (w.brazo_i * (1.0 if w.articulada_i else w.factor_rigido), w.brazo_j * (1.0 if w.articulada_j else w.factor_rigido))
            agregar(w.label or w.id, (w.x1, w.y1), (w.x2, w.y2), w.b / 100, w.h / 100, w.fc, uniformes, (w.articulada_i, w.articulada_j),
                    w.excentricidad, w.Ec, rigido, parciales, w.nu, w.perfil)
        return vigas, lineas
    for v in ed.vigas:
        if v.nivel != nivel:
            continue
        L = math.hypot(v.x2 - v.x1, v.y2 - v.y1)
        if L < 1e-6:
            continue
        ux, uy = (v.x2 - v.x1) / L, (v.y2 - v.y1) / L
        n = v.nodos or [v.x1, v.y1, v.x2, v.y2]
        s_ini = (n[0] - v.x1) * ux + (n[1] - v.y1) * uy
        s_fin = (n[2] - v.x1) * ux + (n[3] - v.y1) * uy
        # Centros de los apoyos medidos desde la cara exterior del primero; cada tramo va de centro a centro
        s, centros = 0.0, []
        for k, ap in enumerate(v.viga.apoyos):
            centros.append(s + ap.dimension_paralela / 2)
            s += ap.dimension_paralela + (v.viga.tramos[k].L_n if k < len(v.viga.tramos) else 0.0)
        cortes = [s_ini] + centros[1:-1] + [s_fin]
        for k, t in enumerate(v.viga.tramos):
            pa = (v.x1 + ux * cortes[k], v.y1 + uy * cortes[k])
            pb = (v.x1 + ux * cortes[k + 1], v.y1 + uy * cortes[k + 1])
            agregar(f"{v.id_viga}:{k + 1}", pa, pb, t.b / 100, t.h / 100, t.fc, v.cargas, (t.liberado_izq, t.liberado_der), v.excentricidad, t.Ec)
    for v in ed.vigas_secundarias:
        if v.nivel != nivel:
            continue
        n = v.nodos or [v.x1, v.y1, v.x2, v.y2]
        agregar(v.id, (n[0], n[1]), (n[2], n[3]), v.b / 100, v.h / 100, v.fc, v.cargas, (False, False), v.excentricidad, v.Ec)
    return vigas, lineas


HOLGURA_APOYO = 0.10     # m: una chata que termina a esta distancia de la cara de un apoyo llega a su eje


@dataclass
class ChataLosa:
    """Viga chata o de borde dibujada en la app: su barra en el modelo (``k``, índice en las vigas), su huella (ancho b)
    y dónde caen sus extremos dibujados a lo largo de la barra (m desde su inicio)."""
    id: str
    k: int
    huella: LineaApoyo
    caras: Tuple[float, float]


def _hasta_apoyo(p: Tuple[float, float], u: Tuple[float, float], vigas: Sequence[VigaFEM], muros: Sequence[MuroFEM],
                 columnas: Sequence[ColumnaFEM], medio: float = 0.0) -> float:
    """Lo que se prolonga el extremo ``p`` de una chata hacia afuera (``u``) hasta el eje del apoyo en cuya cara termina
    (viga, muro o columna), como se modela en ETABS (de nudo a nudo); 0 si termina en la losa. ``medio``: medio ancho de
    la chata, lo que el apoyo puede quedar corto si es otra chata dibujada hasta su cara (en L)."""
    cruz = lambda a, b: a[0] * b[1] - a[1] * b[0]          # noqa: E731
    ts: List[float] = []
    for a, b, ancho in [(v.a, v.b, v.ancho) for v in vigas] + [(w.a, w.b, w.espesor) for w in muros]:
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        if L < 1e-9:
            continue
        d = ((b[0] - a[0]) / L, (b[1] - a[1]) / L)
        den = cruz(u, d)
        if abs(den) < 0.5:                                    # paralelo: no es su apoyo
            continue
        ap = (a[0] - p[0], a[1] - p[1])
        t, r = cruz(ap, d) / den, cruz(ap, u) / den
        if -HOLGURA_APOYO <= t <= ancho / 2 + HOLGURA_APOYO and -HOLGURA_APOYO - medio <= r <= L + HOLGURA_APOYO + medio:
            ts.append(t)
    for c in columnas:
        x0, y0, x1, y1 = c.caja
        t, n = (c.x - p[0]) * u[0] + (c.y - p[1]) * u[1], abs(cruz((c.x - p[0], c.y - p[1]), u))
        largo, ancho = abs(u[0]) * (x1 - x0) + abs(u[1]) * (y1 - y0), abs(u[1]) * (x1 - x0) + abs(u[0]) * (y1 - y0)
        if -HOLGURA_APOYO <= t <= largo / 2 + HOLGURA_APOYO and n <= ancho / 2 + 1e-6:
            ts.append(t)
    return min(ts) if ts else 0.0


def chatas_fem(ctx: Contexto, vigas: Sequence[VigaFEM], columnas: Sequence[ColumnaFEM], muros: Sequence[MuroFEM]
               ) -> Tuple[List[VigaFEM], List[ChataLosa]]:
    """Vigas chatas y de borde de la app: barras b × h del concreto de la losa con los modificadores de las vigas y su
    peso propio, de eje a eje de sus apoyos. Sus índices siguen a los de ``vigas``."""
    cfg = ctx.cfg
    mod = {k: (cfg.mod_viga, cfg.mod_torsion_viga) for k in ("diseno", "servicio")}
    fem: List[VigaFEM] = []
    out: List[ChataLosa] = []
    validas = [c for c in ctx.modelo.vigas_chatas if math.hypot(c.x2 - c.x1, c.y2 - c.y1) >= 0.05 and c.b > 0 and c.h > 0]
    # Una chata que termina en la cara de otra llega a su eje (como en ETABS, de nudo a nudo)
    otras = [VigaFEM(c.id, (c.x1, c.y1), (c.x2, c.y2), c.b, 0.0, 0.0, 0.0) for c in validas]
    for c in validas:
        L = math.hypot(c.x2 - c.x1, c.y2 - c.y1)
        u = ((c.x2 - c.x1) / L, (c.y2 - c.y1) / L)
        apoyos = list(vigas) + [o for o in otras if o.id != c.id]
        ta = _hasta_apoyo((c.x1, c.y1), (-u[0], -u[1]), apoyos, muros, columnas, c.b / 2)
        tb = _hasta_apoyo((c.x2, c.y2), u, apoyos, muros, columnas, c.b / 2)
        a, b = (c.x1 - ta * u[0], c.y1 - ta * u[1]), (c.x2 + tb * u[0], c.y2 + tb * u[1])
        xm, ym = (c.x1 + c.x2) / 2, (c.y1 + c.y2) / 2
        pano = next((p for p in ctx.modelo.panos if dentro(p.poligono, np.array([xm]), np.array([ym]))[0]), None)
        E = e_concreto(cfg.fc, pano.Ec if pano else 0.0)
        G = E / (2 * (1 + ((pano.nu if pano else 0.0) or NU)))
        q = {"CM": GAMMA_CONCRETO * c.b * c.h if cfg.peso_vigas else 0.0, "CV": 0.0}
        out.append(ChataLosa(c.id, len(vigas) + len(fem), LineaApoyo(c.id, "chata", (c.x1, c.y1), (c.x2, c.y2), c.b, c.h), (ta, ta + L)))
        fem.append(VigaFEM(f"chata {c.id}", a, b, c.b, E * c.b * c.h ** 3 / 12, G * 5 / 6 * c.b * c.h, G * j_rectangulo(c.b, c.h), mod, q))
    return fem, out


def _de_nivel(elemento_nivel: Optional[str], nivel: Optional[NivelDTO]) -> bool:
    return nivel is not None and (elemento_nivel is None or elemento_nivel == nivel.nombre)


def columnas_fem(ctx: Contexto) -> List[ColumnaFEM]:
    """Columna inferior: resorte vertical y de giro; superior: solo de giro (extremo lejano empotrado). La zona rígida
    de ETABS acorta el tramo que flecta; la rigidez axial usa toda la altura."""
    cfg = ctx.cfg
    grupos: Dict[Tuple[int, int], ColumnaFEM] = {}
    for c in ctx.ed.columnas:
        for nivel, inferior in ((ctx.nivel, True), (ctx.superior, False)):
            if not _de_nivel(c.nivel, nivel) or nivel is None or nivel.altura <= 0:
                continue
            E = e_concreto(c.fc or cfg.fc, c.Ec)
            G, L = E / (2 * (1 + (c.nu or NU))), c.altura_en(nivel)
            if c.forma == "C" and c.dims.get("D"):
                D = c.dims["D"] / 100
                A, I2, I3 = math.pi * D * D / 4, math.pi * D ** 4 / 64, math.pi * D ** 4 / 64
                As, bx, by = 0.9 * A, D, D
            elif c.forma == "P" and len(c.contorno) >= 3:              # su contorno (cm); Ix = ∫y² gira según el eje 3
                pg = np.array(c.contorno, dtype=float) / 100
                bx, by, A = c.bx, c.by, abs(area_centroide(pg)[0])
                I3, I2, _ = inercias(pg)
                As = 5 / 6 * A
            else:
                bx, by = c.bx, c.by
                A, I2, I3, As = bx * by, by * bx ** 3 / 12, bx * by ** 3 / 12, 5 / 6 * bx * by

            # Zona rígida: ``r`` en el nudo de la losa (arriba en la columna de abajo, abajo en la de arriba) y el resto
            # en el extremo empotrado; el tramo flexible queda entre los dos
            f = c.factor_rigido * min(1.0, 0.9 * L / max(c.factor_rigido * (c.brazo_sup + c.brazo_inf), 1e-9))   # al menos L/10 flexible
            r = f * (c.brazo_sup if inferior else c.brazo_inf)
            Lf = L - f * (c.brazo_sup + c.brazo_inf)

            def kr(I: float) -> float:
                phi = 12 * E * I / (G * As * Lf * Lf)
                return cfg.mod_columna * E * I / (Lf ** 3 * (1 + phi)) * ((4 + phi) * Lf * Lf + 12 * r * Lf + 12 * r * r)
            a = math.radians(c.angulo)
            R = np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])
            K = R.T @ np.diag([kr(I2), kr(I3)]) @ R
            clave = (round(c.x * 100), round(c.y * 100))
            g = grupos.get(clave)
            if g is None:
                dx = (abs(bx * math.cos(a)) + abs(by * math.sin(a))) / 2
                dy = (abs(bx * math.sin(a)) + abs(by * math.cos(a))) / 2
                g = grupos[clave] = ColumnaFEM(c.id, c.x, c.y, 0.0, np.zeros((2, 2)), (c.x - dx, c.y - dy, c.x + dx, c.y + dy))
            g.kr = g.kr + K
            if inferior:
                g.kw += E * A / L
            else:
                g.kw_arriba += E * A / L
    return [g for g in grupos.values() if g.kw > 0]


def _objetos_muro(p: PlacaDTO) -> List[Tuple[Tuple[float, float], Tuple[float, float]]]:
    """Tramos del muro entre los extremos de sus objetos de ETABS (``paneles``; los apilados en altura comparten tramo)."""
    L = math.hypot(p.x2 - p.x1, p.y2 - p.y1)
    if L < 1e-9:
        return []
    ux, uy = (p.x2 - p.x1) / L, (p.y2 - p.y1) / L
    s = sorted({0.0, round(L, 4)} | {round(min(L, max(0.0, (q[k] - p.x1) * ux + (q[k + 1] - p.y1) * uy)), 4)
                                     for q in p.paneles for k in (0, 2)})
    return [((p.x1 + ux * a, p.y1 + uy * a), (p.x1 + ux * b, p.y1 + uy * b)) for a, b in zip(s, s[1:]) if b - a > 0.05]


def muros_fem(ctx: Contexto) -> Tuple[List[MuroFEM], List[LineaApoyo]]:
    """Muros del nivel y del de arriba: un elemento por objeto de muro de ETABS, de la altura de su piso. Líneas de apoyo
    de las franjas: los muros de abajo."""
    cfg = ctx.cfg
    muros: List[MuroFEM] = []
    lineas: Dict[Tuple[int, int, int, int], LineaApoyo] = {}
    for nivel, arriba in ((ctx.nivel, False), (ctx.superior, True)):
        if nivel is None or nivel.altura <= 0:
            continue
        for p in ctx.ed.placas:
            if not _de_nivel(p.nivel, nivel):
                continue
            E = E_ALBANILERIA if p.material == "albanileria" else e_concreto(p.fc or cfg.fc, p.Ec)
            muros += [MuroFEM(p.id, a, b, p.espesor, E, p.altura_en(nivel), arriba, p.nu or NU, cfg.mod_muro) for a, b in _objetos_muro(p)]
            if not arriba:
                lineas.setdefault((round(p.x1 * 100), round(p.y1 * 100), round(p.x2 * 100), round(p.y2 * 100)),
                                  LineaApoyo(p.id, "muro", (p.x1, p.y1), (p.x2, p.y2), p.espesor))
    return muros, list(lineas.values())


def _comun(a: Sequence[float], b: Sequence[float], c: Sequence[float], d: Sequence[float], tol: float) -> float:
    """Largo del borde a-b que acompaña al segmento c-d paralelo a menos de ``tol`` de él (m)."""
    t = alt.comun(a, b, c, d, tol)
    return t[1] - t[0] if t else 0.0


def bordes_liberados(panos: Sequence[PanoLosaDTO], tipo: Dict[str, str], apoyos: Sequence[LineaApoyo]) -> Dict[str, List[int]]:
    """Extremos de viguetas simplemente apoyados (edge release de ETABS): bordes de un aligerado que cruzan sus viguetas,
    sobre una viga o un muro, sin losa que continúe al otro lado. Continúan una maciza (la malla une los elementos) y un
    aligerado del mismo sentido; un aligerado del otro sentido no. Un paño que no apoya en sus dos extremos (volado)
    queda empotrado. Igual que ``bordesLiberados`` de la app (lib/bordesLosa.ts)."""
    out: Dict[str, List[int]] = {}
    for p in panos:
        if tipo.get(p.id) != "aligerada":
            continue
        n, rx = len(p.poligono), p.direccion.upper() != "Y"
        extremos: List[Tuple[int, bool]] = []          # (borde, sobre apoyo sin continuidad)
        for k in range(n):
            a, b = p.poligono[k], p.poligono[(k + 1) % n]
            L = math.hypot(b[0] - a[0], b[1] - a[1])
            if L < 1e-6 or abs((b[0] - a[0]) if rx else (b[1] - a[1])) / L > 0.7071:
                continue                                 # paralelo a las viguetas: no es un extremo
            sigue = sum(_comun(a, b, q.poligono[j], q.poligono[(j + 1) % len(q.poligono)], HOLGURA_VECINO)
                        for q in panos if q is not p and (tipo.get(q.id) == "maciza" or q.direccion.upper() == p.direccion.upper())
                        for j in range(len(q.poligono)))
            apoya = sum(_comun(a, b, ap.a, ap.b, ap.ancho / 2 + 0.05) for ap in apoyos)
            if sigue >= 0.5 * L:
                extremos.append((k, False))
            elif apoya >= 0.5 * L:
                extremos.append((k, True))
        if len(extremos) >= 2:
            out[p.id] = [k for k, libre in extremos if libre]
    return out


def liberaciones(ctx: Contexto, apoyos: Sequence[LineaApoyo] = ()) -> List[Liberacion]:
    """Bordes con el momento liberado: los de la regla (si está activa) y los marcados a mano, menos los dejados continuos."""
    auto = bordes_liberados(ctx.modelo.panos, {p.id: ctx.seccion(p).tipo for p in ctx.modelo.panos}, apoyos) if ctx.cfg.extremos_apoyados else {}
    out: List[Liberacion] = []
    for p in ctx.modelo.panos:
        n = len(p.poligono)
        for k in sorted((set(auto.get(p.id, [])) | set(p.liberados)) - set(p.continuos)):
            a, b = p.poligono[k % n], p.poligono[(k + 1) % n]
            out.append(Liberacion(p.id, (a[0], a[1]), (b[0], b[1])))
    return out


@dataclass
class Analisis:
    """Modelo resuelto del nivel (agrietado, como en ETABS)."""
    malla: MallaLosa
    panos: List[PanoFEM]
    secciones: List[SeccionLosa]
    lineas: List[LineaApoyo]
    diseno: ModeloLosa
    u: Dict[str, np.ndarray]              # caso → desplazamientos
    M: np.ndarray                         # (2, m, 4, 3): momentos por vértice de CM y CV
    cargas: Dict[str, float]              # caso → carga total (tonf)
    reacciones: Dict[str, float]
    chatas: List[ChataLosa] = field(default_factory=list)
    viva: Optional["VivaAlternada"] = None          # solo con la alternancia de carga viva

    @property
    def huellas(self) -> List[LineaApoyo]:
        """Vigas, muros y chatas de la app: lo que una franja no pisa y lo que lleva un tabique que cae encima."""
        return self.lineas + [c.huella for c in self.chatas]


@dataclass
class VivaAlternada:
    """Carga viva por paños: la respuesta de cada paño de carga (y, al final, la de la viva que va en todos los casos: la
    de las vigas y la de los tabiques que cruzan varios paños) y qué lleva cada caso. El primer caso es «Todos»."""
    alternancia: alt.Alternancia
    C: np.ndarray                         # (casos, partes): 1 donde la parte está cargada
    u: np.ndarray                         # (GDL, partes)
    M: np.ndarray                         # (partes, m, 4, 3)


CASOS = ("CM", "CV")


def carga_viva_alternada(ctx: Contexto, diseno: ModeloLosa, secs: Sequence[SeccionLosa], apoyos: Sequence[LineaApoyo],
                         libs: Sequence[Liberacion], lin: Sequence[CargaLineal], total: np.ndarray) -> VivaAlternada:
    """Casos de carga viva del piso (losas/alternancia.py) y la respuesta de cada paño, con la factorización del modelo.
    ``total``: fuerzas nodales de toda la carga viva."""
    panos = ctx.modelo.panos
    libre = {(q.pano, q.a) for q in libs}                 # cada borde, por el vértice donde empieza
    libres = {(i, k) for i, p in enumerate(panos) for k, a in enumerate(p.poligono) if (p.id, (a[0], a[1])) in libre}
    alternancia = alt.armar([p.poligono for p in panos], [p.direccion.upper() if s.aligerada else "XY" for p, s in zip(panos, secs)],
                            [(ln.a, ln.b, ln.ancho) for ln in apoyos], libres, [p.cv > 0 for p in panos])

    def donde(c: CargaLineal) -> int:
        """Paño de carga del tabique; −1 si no cae entero en uno."""
        ks = {next((alternancia.unidad[i] for i, p in enumerate(panos) if dentro(p.poligono, np.array([x]), np.array([y]))[0]), -1)
              for x, y in ((c.a[0] + t * (c.b[0] - c.a[0]), c.a[1] + t * (c.b[1] - c.a[1])) for t in (0.02, 0.5, 0.98))}
        return ks.pop() if len(ks) == 1 else -1
    F = diseno.cargas_por_pano("CV", alternancia.unidad, [(c, k) for c in lin if c.caso == "CV" and (k := donde(c)) >= 0])
    F = np.column_stack([F, total - F.sum(axis=1)])
    C = np.column_stack([alternancia.matriz(), np.ones(len(alternancia.casos))])
    C[0] = 1.0
    u = diseno.resolver(F)
    return VivaAlternada(alternancia, C, u, np.stack([diseno.momentos(u[:, k]) for k in range(u.shape[1])]))


def analizar(ctx: Contexto) -> Analisis:
    panos, secs = panos_fem(ctx)
    if not panos:
        raise ValueError(f"El nivel {ctx.nivel.nombre} no tiene paños de losa.")
    vigas, lineas_v = vigas_fem(ctx)
    columnas = columnas_fem(ctx)
    muros, lineas_m = muros_fem(ctx)
    extra, chatas = chatas_fem(ctx, vigas, columnas, [w for w in muros if not w.arriba])
    vigas += extra
    lin = [CargaLineal((c.x1, c.y1), (c.x2, c.y2), c.w, c.caso) for c in ctx.modelo.cargas_lineales]
    malla = mallar(panos, vigas, columnas, muros, ctx.cfg.tam_malla, [(c.a, c.b) for c in lin if c.w])
    ctx.avisos += malla.avisos
    con_barra = {b[2] for b in malla.barras}
    ctx.avisos += [f"Viga chata {c.id} fuera de la losa: no entra en el modelo" for c in chatas if c.k not in con_barra]
    ctx.avisos += [f"Tabique {t.id} fuera de la losa: no entra en el modelo" for t, c in zip(ctx.modelo.cargas_lineales, lin)
                   if c.w and (c.a, c.b) in malla.fuera]
    libs = liberaciones(ctx, lineas_v + lineas_m)
    try:
        diseno = ModeloLosa(malla, panos, vigas, columnas, muros, libs, "diseno")
    except ErrorModelo as e:
        raise ValueError(str(e)) from e
    f = {c: diseno.cargas(c, lin) for c in CASOS}
    u = {c: diseno.resolver(f[c]) for c in CASOS}
    n = 3 * diseno.n
    an = Analisis(malla, panos, secs, lineas_v + lineas_m, diseno, u, np.stack([diseno.momentos(u[c]) for c in CASOS]),
                  {c: float(-f[c][0:n:3].sum()) for c in CASOS}, {c: float(diseno.reacciones(u[c]).sum()) for c in CASOS}, chatas)
    if ctx.cfg.alternancia and f["CV"].any():
        an.viva = carga_viva_alternada(ctx, diseno, secs, [ln for ln in an.lineas if not _chata(ln, _h_junto(an, ln))], libs, lin, f["CV"])
    return an


# ---------------------------------------------------------------------------------------------------------------------
# Franjas: automáticas y dibujadas

def _celdas_tipo(an: Analisis, ctx: Contexto, direccion: str) -> np.ndarray:
    """Celdas de la rejilla de referencia que trabajan en esa dirección (aligeradas con sus viguetas así, y todas las
    macizas), con el índice de su sección: el acero inferior no pasa de una sección a otra, así que cada una es una
    franja. −1: no."""
    indice = {s.nombre: k for k, s in enumerate(ctx.modelo.secciones)}
    tipo = np.array([indice.get(p.seccion, 0) if not sec.aligerada or p.direccion.upper() == direccion else -1
                     for p, sec in zip(ctx.modelo.panos, an.secciones)] + [-1])
    return tipo[an.malla.rejilla.pano]


def franjas_automaticas(an: Analisis, ctx: Contexto) -> List[Tuple[Franja, bool]]:
    """Una franja por paño corrido y dirección: al centro de cada banda entre apoyos paralelos a ella, a lo largo de
    cada tramo continuo de losa. Devuelve (franja, es maciza)."""
    rj = an.malla.rejilla
    out: List[Tuple[Franja, bool]] = []
    for direccion in ("X", "Y"):
        en_x = direccion == "X"
        la, lt = (rj.lx, rj.ly) if en_x else (rj.ly, rj.lx)
        tipo = _celdas_tipo(an, ctx, direccion)
        if not en_x:
            tipo = tipo.T
        # Apoyos paralelos a la franja (vigas peraltadas y muros): separan bandas; las chatas no, como las de la app
        paralelas = []
        for ln in an.lineas:
            if (abs(ln.a[1] - ln.b[1]) < UNION) != en_x or _chata(ln, _h_junto(an, ln)):
                continue
            c = ln.a[1] if en_x else ln.a[0]
            r = sorted((ln.a[0], ln.b[0])) if en_x else sorted((ln.a[1], ln.b[1]))
            paralelas.append((c, r[0], r[1]))
        cortes = sorted({round(float(lt[0]), 3), round(float(lt[-1]), 3)} | {round(c, 3) for c, _, _ in paralelas if lt[0] < c < lt[-1]})
        bandas: List[Tuple[float, float, float, float, int]] = []          # (t0, t1, s0, s1, tipo)
        for t0, t1 in zip(cortes, cortes[1:]):
            if t1 - t0 < 0.30:
                continue
            j = int(np.clip(np.searchsorted(lt, (t0 + t1) / 2, side="right") - 1, 0, len(lt) - 2))
            fila = tipo[:, j]
            i = 0
            while i < len(fila):
                if fila[i] < 0:
                    i += 1
                    continue
                k = i
                while k + 1 < len(fila) and fila[k + 1] == fila[i]:
                    k += 1
                bandas.append((t0, t1, float(la[i]), float(la[k + 1]), int(fila[i])))
                i = k + 1
        # Bandas vecinas con el mismo tramo y sin un apoyo real entre ellas son un mismo paño. ETABS parte las vigas en
        # cada columna: lo que separa es la unión de los segmentos de vigas y muros sobre esa línea, no cada uno.
        bandas.sort(key=lambda b: (b[2], b[3], b[4], b[0]))
        unidas: List[List[float]] = []
        for b in bandas:
            u = unidas[-1] if unidas else None
            separa = _cubierto([(r0, r1) for c, r0, r1 in paralelas if abs(c - b[0]) < 0.02], b[2], b[3]) > 0.5 * (b[3] - b[2])
            if u and abs(u[2] - b[2]) < 0.02 and abs(u[3] - b[3]) < 0.02 and u[4] == b[4] and abs(u[1] - b[0]) < 0.02 and not separa:
                u[1] = b[1]
            else:
                unidas.append(list(b))
        for t0, t1, s0, s1, ks in unidas:
            tp = int(ctx.modelo.secciones[int(ks)].tipo == "maciza")
            ancho = ctx.cfg.ancho_franja_maciza if tp == 1 else _ancho_vigueta(an, ctx, direccion, (t0 + t1) / 2, (s0 + s1) / 2)
            if t1 - t0 < ancho * 0.75 or s1 - s0 < 0.60:
                continue
            ancho = min(ancho, t1 - t0)
            # Aligerado: sobre la vigueta real más cercana al centro (con un número par, no entre dos); nunca sobre una
            # viga, un muro o una chata paralelos (leería los momentos junto al apoyo, no los del paño)
            centro = (t0 + t1) / 2
            sobre = [(ln.a[1] if en_x else ln.a[0], ln.ancho) for ln in an.huellas
                     if (abs(ln.a[1] - ln.b[1]) < UNION) == en_x
                     and _solape(ln, en_x, s0, s1) > 0.05]
            if tp == 1:
                opciones = [centro] + [q + k * (w / 2 + ancho / 2) for q, w in sobre for k in (-1, 1)]
                opciones = [o for o in opciones if t0 + ancho / 2 - 1e-6 <= o <= t1 - ancho / 2 + 1e-6]
            else:
                opciones = _ejes_viguetas(t0, t1, ancho)
            libres = [o for o in opciones if all(abs(o - q) >= w / 2 + 0.05 for q, w in sobre)]
            if not libres:
                ctx.avisos.append(f"Paño en {direccion} entre {t0:.2f} y {t1:.2f} m: su franja caería sobre una viga; dibuje una")
                continue
            c = min(libres, key=lambda e: abs(e - centro))
            out.append((Franja("", direccion, round(c, 3), ancho, s0, s1, (t0, t1)), tp == 1))
    out.sort(key=lambda q: (q[0].direccion, q[0].c, q[0].s0))
    cuenta = {"X": 0, "Y": 0}
    for f, _ in out:
        cuenta[f.direccion] += 1
        f.id = f"F{f.direccion}{cuenta[f.direccion]}"
    return out + franjas_cargas(an, ctx, out)


def _solape(ln: LineaApoyo, en_x: bool, s0: float, s1: float) -> float:
    """Largo que una línea de apoyo paralela a la franja acompaña al tramo [s0, s1] de esta (m)."""
    r0, r1 = sorted((ln.a[0], ln.b[0]) if en_x else (ln.a[1], ln.b[1]))
    return min(r1, s1) - max(r0, s0)


PARALELO = 0.10           # rad: un tabique a menos de esto del sentido de las viguetas corre sobre ellas


def _ejes_viguetas(t0: float, t1: float, sep: float) -> List[float]:
    """Ejes de las viguetas de un paño entre t0 y t1, centradas en él (como lib/losas3d.ts: ejesViguetas)."""
    n = max(1, round((t1 - t0) / sep))
    ini = (t0 + t1) / 2 - (n - 1) * sep / 2
    return [ini + k * sep for k in range(n)]


def franjas_cargas(an: Analisis, ctx: Contexto, automaticas: List[Tuple[Franja, bool]]) -> List[Tuple[Franja, bool]]:
    """Una franja bajo cada tabique de un aligerado que la franja del centro no ve: la losa apenas reparte en la otra
    dirección (modificador transversal 0.01), así que la vigueta de debajo lleva casi toda la carga y se diseña con su
    propio armado.
    - Tabique paralelo a las viguetas: doble vigueta bajo él (dos nervios juntos sobre la vigueta más cercana, con dos
      viguetas de losa y el tabique); si no alcanza, va viga chata. Si cae sobre la vigueta de la franja del centro,
      esta pasa a la vigueta libre más cercana.
    - Tabique perpendicular (o inclinado): la vigueta en el centro de su largo dentro del paño.
    Lo que cae sobre una viga, un muro o una chata paralelos a las viguetas lo lleva ese apoyo. Si ya hay una franja sobre esa
    vigueta (la del centro u otro tabique), no se crea otra. Se llama como su franja y su tabique: «FY1-T2». Su deflexión
    se verifica con l/480 (E.060 Tabla 9.2: soporta un elemento no estructural que puede dañarse)."""
    out: List[Tuple[Franja, bool]] = []
    for f, maciza in automaticas:
        if maciza or f.banda is None:
            continue
        en_x = f.direccion == "X"
        t0, t1 = f.banda
        ejes = _ejes_viguetas(t0, t1, f.ancho)
        # Huellas de los apoyos paralelos a la franja: (t inferior, t superior, s inicial, s final)
        huellas: List[Tuple[float, float, float, float]] = []
        for ln in an.huellas:
            if (abs(ln.a[1] - ln.b[1]) < UNION) != en_x:
                continue
            c = ln.a[1] if en_x else ln.a[0]
            r0, r1 = sorted((ln.a[0], ln.b[0])) if en_x else sorted((ln.a[1], ln.b[1]))
            huellas.append((c - ln.ancho / 2, c + ln.ancho / 2, r0, r1))
        candidatos: List[Tuple[str, float, float, float, int]] = []     # (carga, t, s inicial, s final, nervios)
        for c in ctx.modelo.cargas_lineales:
            if not c.w:
                continue
            (s_a, t_a), (s_b, t_b) = ((c.x1, c.y1), (c.x2, c.y2)) if en_x else ((c.y1, c.x1), (c.y2, c.x2))
            largo = math.hypot(s_b - s_a, t_b - t_a)
            if largo < 1e-6:
                continue
            if abs(t_b - t_a) <= PARALELO * largo:                       # paralelo: doble vigueta bajo él
                if largo >= 0.60:
                    candidatos.append((c.id, (t_a + t_b) / 2, min(s_a, s_b), max(s_a, s_b), 2))
                continue
            # Perpendicular: el centro de lo que tiene dentro del paño
            u0, u1 = sorted(((t0 - t_a) / (t_b - t_a), (t1 - t_a) / (t_b - t_a)))
            u0, u1 = max(0.0, u0), min(1.0, u1)
            if u1 - u0 < 1e-9:
                continue
            um = (u0 + u1) / 2
            sm = s_a + um * (s_b - s_a)
            candidatos.append((c.id, t_a + um * (t_b - t_a), sm, sm, 1))
        validos: List[Tuple[str, float, int]] = []                     # (carga, vigueta de debajo, nervios)
        for cid, t, sa, sb, nervios in candidatos:
            if not t0 <= t <= t1 or min(sb, f.s1) - max(sa, f.s0) < (0.30 if sb - sa > 1e-9 else 0.0):
                continue
            if any(h0 <= t <= h1 and min(sb, r1) - max(sa, r0) >= -1e-6 for h0, h1, r0, r1 in huellas):
                continue                                     # sobre una viga o un muro: lo lleva el apoyo
            validos.append((cid, min(ejes, key=lambda e: abs(e - t)), nervios))      # la vigueta de debajo (o la más cercana)
        # Las dobles viguetas primero; la franja del centro no queda sobre una de ellas
        validos.sort(key=lambda q: -q[2])
        dobles = [tc for _, tc, n in validos if n == 2]
        if any(abs(tc - f.c) < f.ancho / 2 for tc in dobles):
            # La vigueta libre más cercana al centro, mejor si no es vecina de una doble (la malla no las separa)
            libres = ([e for e in ejes if all(abs(e - tc) > 1.5 * f.ancho for tc in dobles)]
                      or [e for e in ejes if all(abs(e - tc) >= f.ancho / 2 for tc in dobles)])
            if libres:
                f.c = round(min(libres, key=lambda e: abs(e - (t0 + t1) / 2)), 3)
        for cid, tc, nervios in validos:
            if abs(tc - f.c) < f.ancho / 2 or any(q.direccion == f.direccion and abs(q.c - tc) < f.ancho / 2 and q.s0 < f.s1 and f.s0 < q.s1
                                                  for q, _ in out):
                continue                                     # ya hay una franja sobre esa vigueta
            ancho = nervios * f.ancho
            out.append((Franja(f"{f.id}-{cid}", f.direccion, round(tc, 3), ancho, f.s0, f.s1,
                               (tc - ancho / 2, tc + ancho / 2), carga=cid, nervios=nervios), False))
    return out


def _pano_en(an: Analisis, x: float, y: float) -> int:
    return an.malla.rejilla.pano_en(x, y)


def _ancho_vigueta(an: Analisis, ctx: Contexto, direccion: str, c: float, s: float) -> float:
    k = _pano_en(an, s, c) if direccion == "X" else _pano_en(an, c, s)
    return an.secciones[k].s if k >= 0 else 0.40


def franjas_usuario(an: Analisis, ctx: Contexto) -> List[Tuple[Franja, bool]]:
    out: List[Tuple[Franja, bool]] = []
    for f in ctx.modelo.franjas:
        en_x = abs(f.y2 - f.y1) <= abs(f.x2 - f.x1)
        c = (f.y1 + f.y2) / 2 if en_x else (f.x1 + f.x2) / 2
        s0, s1 = sorted((f.x1, f.x2) if en_x else (f.y1, f.y2))
        if s1 - s0 < 0.60:
            continue
        k = _pano_en(an, (s0 + s1) / 2, c) if en_x else _pano_en(an, c, (s0 + s1) / 2)
        out.append((Franja(f.id, "X" if en_x else "Y", c, f.ancho, s0, s1), k >= 0 and not an.secciones[k].aligerada))
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Diseño de una franja

@dataclass
class Apoyo:
    s0: float                     # caras a lo largo de la franja
    s1: float
    tipo: str
    id: str
    h: float = 0.0                # m, peralte de la viga (0 en muros: siguen hacia abajo)

    @property
    def eje(self) -> float:
        return (self.s0 + self.s1) / 2


def _h_junto(an: Analisis, ln: LineaApoyo) -> float:
    """Peralte de la losa junto a la viga: el menor de los paños a sus dos lados, a la mitad de su largo."""
    L = math.hypot(ln.b[0] - ln.a[0], ln.b[1] - ln.a[1])
    if L < 1e-9:
        return 0.0
    xm, ym, nx, ny = (ln.a[0] + ln.b[0]) / 2, (ln.a[1] + ln.b[1]) / 2, -(ln.b[1] - ln.a[1]) / L, (ln.b[0] - ln.a[0]) / L
    d = ln.ancho / 2 + 0.05
    hs = [an.secciones[k].h for k in (an.malla.rejilla.pano_en(xm + d * nx, ym + d * ny), an.malla.rejilla.pano_en(xm - d * nx, ym - d * ny)) if k >= 0]
    return min(hs) if hs else 0.0


def _chata(ln: LineaApoyo, h_losa: float) -> bool:
    """Viga chata: h ≤ 25 cm o no más peraltada que la losa (las de la app no están en ``an.lineas``)."""
    return ln.tipo == "viga" and ln.h <= max(H_CHATA, h_losa) + 1e-6


def apoyos_franja(an: Analisis, f: Franja) -> List[Apoyo]:
    """Vigas peraltadas y muros que cruzan la franja; los que se tocan se funden. Una viga chata no parte tramos."""
    en_x = f.direccion == "X"
    crudos: List[Apoyo] = []
    for ln in an.lineas:
        if (abs(ln.a[0] - ln.b[0]) < UNION) != en_x or _chata(ln, _h_junto(an, ln)):
            continue
        s = ln.a[0] if en_x else ln.a[1]
        r0, r1 = sorted((ln.a[1], ln.b[1])) if en_x else sorted((ln.a[0], ln.b[0]))
        if r0 - 0.05 <= f.c <= r1 + 0.05 and f.s0 - ln.ancho <= s <= f.s1 + ln.ancho:
            crudos.append(Apoyo(s - ln.ancho / 2, s + ln.ancho / 2, ln.tipo, ln.id, ln.h))
    out: List[Apoyo] = []
    for a in sorted(crudos, key=lambda q: q.s0):
        if out and a.s0 - out[-1].s1 < LN_MINIMA:
            out[-1].s1 = max(out[-1].s1, a.s1)
            out[-1].tipo = "muro" if "muro" in (out[-1].tipo, a.tipo) else "viga"
            out[-1].h = 0.0 if out[-1].tipo == "muro" else max(out[-1].h, a.h)
        else:
            out.append(Apoyo(a.s0, a.s1, a.tipo, a.id, a.h))
    return out


def _tramos(f: Franja, ap: List[Apoyo]) -> List[Dict[str, Any]]:
    ts: List[Dict[str, Any]] = []
    vol_izq, vol_der = ap[0].s0 - f.s0 > 0.20, f.s1 - ap[-1].s1 > 0.20
    if vol_izq:
        ts.append({"a": f.s0, "b": ap[0].s0, "izq": None, "der": 0, "tipo": "volado_izq"})
    for j in range(len(ap) - 1):
        cont_izq, cont_der = j > 0 or vol_izq, j + 1 < len(ap) - 1 or vol_der
        tipo = "interior" if cont_izq and cont_der else "extremo_izq" if cont_der else "extremo_der" if cont_izq else "simple"
        ts.append({"a": ap[j].s1, "b": ap[j + 1].s0, "izq": j, "der": j + 1, "tipo": tipo})
    if vol_der:
        ts.append({"a": ap[-1].s1, "b": f.s1, "izq": len(ap) - 1, "der": None, "tipo": "volado_der"})
    return ts


def _sigue_losa(an: Analisis, ctx: Contexto, f: Franja, pano: Optional[str]) -> bool:
    """El paño que sigue tras un apoyo extremo trabaja en el sentido de la franja (maciza o aligerado del mismo sentido)."""
    k = next((i for i, p in enumerate(ctx.modelo.panos) if p.id == pano), None)
    return k is not None and (not an.secciones[k].aligerada or ctx.modelo.panos[k].direccion.upper() == f.direccion)


def _r(v: Any, n: int = 4) -> Any:
    if isinstance(v, np.ndarray):
        return np.round(v.astype(float), n).tolist()
    if isinstance(v, (list, tuple)):
        return [_r(q, n) for q in v]
    return round(float(v), n)


def _fijos(ctx: Contexto, f: Franja) -> Dict[str, Any]:
    """Armado fijado a mano en la franja, ya leído: «sup» por apoyo y «bast» por tramo (lista de aceros; vacía: sin
    bastón), «inf» y «supc» (corridos) y «largos»: por barra («sup:apoyo:orden» o «bast:tramo»), lo que mide a cada
    lado desde la cara del apoyo (bastón superior) o lo que dista de cada cara del tramo (bastón inferior)."""
    crudo = ctx.modelo.armado.get(f.id) or {}
    out: Dict[str, Any] = {"sup": {}, "bast": {}, "largos": {}}
    for k, v in (crudo.get("largos") or {}).items():
        if isinstance(v, (list, tuple)) and len(v) == 2:
            out["largos"][str(k)] = [None if q is None else max(0.0, arm.arriba(float(q))) for q in v]
    for clave in ("sup", "bast"):
        for k, txt in (crudo.get(clave) or {}).items():
            a = arm.leer(txt)
            if a is not None and str(k).isdigit():
                out[clave][int(k)] = a
    for clave in ("inf", "supc"):
        a = arm.leer(crudo.get(clave))
        if a:
            out[clave] = a[0]
    return out


def _tramo_baston(t: Dict[str, Any], base: arm.Acero, b: arm.Acero, mat: Material) -> Tuple[float, float]:
    return arm.tramo_inferior(t["s"], t["Mmax"], t["a"], t["b"], phi_mn(base["as"], t["sd"], mat, True), b["d"], t["sd"], mat, t["coefs"], t["segun_diagrama"])


def _inferior(bases: List[arm.Acero], refuerzos: List[arm.Acero], r_inf: List[Tuple[Dict[str, Any], float]], largo: float,
              fijos: Dict[int, List[arm.Acero]], mat: Material) -> Dict[str, Any]:
    """Acero inferior de menor peso: un corrido de ``bases`` y, en cada tramo que pide más, el menor bastón de
    ``refuerzos`` con su largo real. Los bastones fijados a mano se respetan."""
    mejor: Optional[Tuple[bool, float, arm.Acero, Dict[int, Dict[str, Any]]]] = None
    for base in bases:
        bast: Dict[int, Dict[str, Any]] = {}
        completo, costo = True, base["as"] * largo
        for t, r in r_inf:
            k = t["k"]
            if k in fijos:
                b = fijos[k][0] if fijos[k] else None
            elif base["as"] >= r * (1 - arm.HOLGURA_AS):
                b = None
            else:
                b = next((q for q in refuerzos if base["as"] + q["as"] >= r * (1 - arm.HOLGURA_AS)), None)
                if b is None:
                    completo, b = False, refuerzos[-1]
            if b is not None:
                x0, x1 = _tramo_baston(t, base, b, mat)
                bast[k] = {**b, "x0": x0, "x1": x1}
                costo += b["as"] * (x1 - x0)
        if mejor is None or (completo, -costo) > (mejor[0], -mejor[1]):
            mejor = (completo, costo, base, bast)
    assert mejor is not None
    return {"base": mejor[2], "bastones": mejor[3]}


def _texto_barras(grupos: List[arm.Acero]) -> str:
    """«1Ø1/2" + 1Ø3/8"», «2Ø3/8"» o «Ø3/8"@.20»."""
    if any(g["s"] for g in grupos):
        return " + ".join(g["texto"] for g in grupos)
    cuenta: Dict[str, int] = {}
    for g in grupos:
        cuenta[g["d"]] = cuenta.get(g["d"], 0) + g.get("n", 1)
    return " + ".join(f"{n}Ø{d}" for d, n in cuenta.items()) or "—"


def disenar_franja(an: Analisis, ctx: Contexto, f: Franja, maciza: bool, automatica: bool,
                   socios: Optional[Dict[int, Dict[str, Any]]] = None, malla: Optional[Dict[str, arm.Acero]] = None) -> Optional[Dict[str, Any]]:
    """``socios``: por apoyo extremo compartido con otra franja del mismo sentido, «as_m» (cm²/m que pide la otra),
    «largos» (hasta dónde entra el acero en ella) y «oculta» (el acero lo pone la otra). ``malla``: la de su zona de
    losa maciza («inf» y «sup», _mallas_macizas), en lugar de la suya; lo que le falte va en bastones."""
    cfg, mat, m = ctx.cfg, ctx.mat, an.malla
    en_x = f.direccion == "X"
    punto = (lambda s: (s, f.c)) if en_x else (lambda s: (f.c, s))
    la = lineas_malla(m, f.direccion, f.c, f.ancho)
    kc = _pano_en(an, *punto((f.s0 + f.s1) / 2))
    if kc < 0:
        return None
    apoyos = apoyos_franja(an, f)
    if not apoyos:
        ctx.avisos.append(f"Franja {f.id}: no cruza ninguna viga ni muro")
        return None
    fallas: List[str] = []
    tramos = _tramos(f, apoyos)
    if not tramos:
        ctx.avisos.append(f"Franja {f.id}: no tiene tramos entre apoyos")
        return None
    fu =np.array([cfg.f_cm, cfg.f_cv])
    nervios = f.nervios
    for k, t in enumerate(tramos):
        a, b = t["a"], t["b"]
        kp = _pano_en(an, *punto((a + b) / 2))
        sec = an.secciones[kp if kp >= 0 else kc]
        if nervios > 1 and sec.aligerada:                           # doble vigueta: dos viguetas juntas
            sec = replace(sec, bw=nervios * sec.bw, s=nervios * sec.s)
        sd = SeccionDiseno.de(sec, cfg.recubrimiento)
        d = sd.d / 100
        pts = {a + 1e-7, b - 1e-7} | {x for x in (a + d, b - d) if a < x < b}
        for l in la:
            if a + 2 * DELTA < l < b - 2 * DELTA:
                pts |= {l - DELTA, l + DELTA}
        ss = np.array(sorted(pts))
        Mc, Vc, ancho = cortes(m, an.M, f.direccion, f.c, f.ancho, ss)
        ancho = np.maximum(ancho, 1e-9)
        k_u = sec.ancho / ancho                                     # a una vigueta, o a 1 m de maciza
        Mc, Vc = Mc * k_u, Vc * k_u                                 # (2, n): CM y CV del modelo de diseño
        t.update(k=k, ln=b - a, sec=sec, sd=sd, s=ss, Mu=fu @ Mc, Vu=fu @ Vc, Mc=Mc)
        t.update(Mmax=t["Mu"], Mmin=t["Mu"], Vabs=np.abs(t["Vu"]))
        if an.viva is not None:                                     # envolvente de los casos de carga viva
            Mp, Vp, _ = cortes(m, an.viva.M, f.direccion, f.c, f.ancho, ss)
            t["Mviva"] = an.viva.C @ (Mp * k_u)                     # (casos, n)
            t["env"] = _envolvente(cfg, Mc[0], t["Mviva"], Vc[0], an.viva.C @ (Vp * k_u))
            t.update(Mmax=t["env"]["Mmax"], Mmin=t["env"]["Mmin"], Vabs=np.maximum(np.abs(t["env"]["Vmax"]), np.abs(t["env"]["Vmin"])))
        if ancho.min() < 0.999 * f.ancho and automatica is False:
            ctx.avisos.append(f"Franja {f.id}: parte de su ancho queda fuera de la losa")

    # Flexión: As requerido en las caras y en el máximo positivo de cada tramo
    no_alcanza = False                                              # la sección no da: la doble vigueta pide viga chata
    for t in tramos:
        sd, Mu, ln = t["sd"], t["Mmax"], t["ln"]
        volado = t["tipo"].startswith("volado")
        m_izq, m_der = min(0.0, float(t["Mmin"][0])), min(0.0, float(t["Mmin"][-1]))
        minimo = {"izq": False, "der": False}                      # el momento mínimo wu·ln²/24 rige en esa cara
        if cfg.momento_minimo_borde and not volado:
            wu = max(0.0, float(t["Vu"][-1] - t["Vu"][0]) / ln)
            m24 = -wu * ln * ln / 24
            if t["tipo"] in ("extremo_izq", "simple"):
                minimo["izq"], m_izq = m24 < m_izq, min(m_izq, m24)
            if t["tipo"] in ("extremo_der", "simple"):
                minimo["der"], m_der = m24 < m_der, min(m_der, m24)
        kmax = int(np.argmax(Mu))
        secciones = {"izq": (m_izq, t["a"], False), "centro": (max(0.0, float(Mu[kmax])), float(t["s"][kmax]), True), "der": (m_der, t["b"], False)}
        if t["tipo"] == "volado_izq":
            secciones.pop("izq")
        if t["tipo"] == "volado_der":
            secciones.pop("der")
        t["flexion"] = {}
        for clave, (mu, x, positivo) in secciones.items():
            r = as_requerido(mu, sd, mat, positivo, cfg.considerar_4_3, cfg.cuantia_inferior)
            t["flexion"][clave] = {"mu": mu, "x": x, "positivo": positivo, "minimo": minimo.get(clave, False), **r}
            if r["req"] is None:
                no_alcanza = True
                fallas.append(f"Tramo {t['k'] + 1}: la sección no alcanza a flexión (Mu = {abs(mu):.2f} tonf·m)")

    fijo, socios, H = _fijos(ctx, f), socios or {}, arm.HOLGURA_AS
    sd0 = tramos[0]["sd"]
    unidad = tramos[0]["sec"].ancho
    primero_extremo, ultimo_extremo = tramos[0]["tipo"] != "volado_izq", tramos[-1]["tipo"] != "volado_der"

    def vecino(j: int, lado: str) -> Optional[str]:
        """Paño que sigue al otro lado de un apoyo extremo (None: borde de la losa)."""
        k = _pano_en(an, *punto(apoyos[j].s0 - 0.25 if lado == "izq" else apoyos[j].s1 + 0.25))
        return ctx.modelo.panos[k].id if k >= 0 else None
    vec = {"ini": vecino(0, "izq") if primero_extremo else None, "fin": vecino(len(apoyos) - 1, "der") if ultimo_extremo else None}

    # Cortes por coeficientes: un apoyo tiene continuidad si es interior o si tras él sigue losa en el mismo sentido
    def continua(j: int) -> bool:
        lado = "ini" if j == 0 and primero_extremo else "fin" if j == len(apoyos) - 1 and ultimo_extremo else None
        return lado is None or _sigue_losa(an, ctx, f, vec[lado])
    por_coef = cfg.criterio_corte == "coeficientes"

    def coef(j: Optional[int], cs: Tuple[float, float]) -> Optional[float]:
        return cs[0 if continua(j) else 1] if por_coef and j is not None else None
    for t in tramos:
        t["coefs"] = (coef(t["izq"], arm.COEF_INFERIOR), coef(t["der"], arm.COEF_INFERIOR))
        t["segun_diagrama"] = cfg.cortes_diagrama

    # Acero inferior: corrido en toda la franja y bastón donde el tramo pide más
    r_inf = [(t, t["flexion"]["centro"]["req"] if t["flexion"]["centro"]["req"] is not None else math.inf) for t in tramos if "centro" in t["flexion"]]
    ds = sorted({d for d in cfg.diametros if d in arm.TABLA_ACEROS}, key=lambda d: arm.TABLA_ACEROS[d]["diam"]) or ['3/8"']
    if maciza:
        bh, S, s_max = 100 * sd0.h, cfg.s_malla, min(3 * sd0.h / 100, arm.S_MAX_MACIZA)
        dm = [d for d in cfg.diametros_maciza if d in arm.TABLA_ACEROS] or ['3/8"']
        bases = arm.mallas(dm, (S, S / 2), cfg.cuantia_inferior * bh) or arm.mallas(dm, (S / 2,))
        refuerzos = arm.mallas(dm, (2 * S, S))
    else:
        bases = refuerzos = [arm.barra(d, nervios) for d in ds]          # doble vigueta: una barra por nervio
    inferior = _inferior([fijo["inf"]] if "inf" in fijo else [malla["inf"]] if maciza and malla else bases, refuerzos, r_inf,
                         f.s1 - f.s0, fijo["bast"], mat)
    base = inferior["base"]

    # Acero superior: malla corrida de la maciza y, por apoyo, bastones para el mayor requerido de sus dos caras
    sup_corr: Optional[arm.Acero] = None
    if maciza:
        igual = any(t["ln"] >= cfg.luz_malla_igual for t in tramos if not t["tipo"].startswith("volado"))
        sup_corr = fijo.get("supc") or (dict(malla["sup"]) if malla else
                                        arm.malla_superior(base, "igual" if igual else cfg.malla_superior, cfg.cuantia_superior * bh, s_max))
    as_sc = sup_corr["as"] if sup_corr else 0.0
    ops = [[(n * nervios, d) for n, d in o] for o in arm.opciones(ds)]
    superior: List[Dict[str, Any]] = []
    for j, ap in enumerate(apoyos):
        izq = next((t for t in tramos if t["der"] == j), None)
        der = next((t for t in tramos if t["izq"] == j), None)
        lados = [(t, t["flexion"]["der" if t is izq else "izq"]) for t in (izq, der) if t is not None]
        req = max((q["req"] if q["req"] is not None else math.inf) for _, q in lados)
        amax = min(q["max"] for _, q in lados)
        sd = min((t["sd"] for t, _ in lados), key=lambda q: q.d)
        pide = max(req if math.isfinite(req) else amax, (socios.get(j) or {}).get("as_m", 0.0) * unidad)
        if j in fijo["sup"]:
            grupos = fijo["sup"][j]
        elif maciza:
            falta = pide * (1 - H) - as_sc
            grupos = [] if falta <= 1e-9 else [next((q for q in refuerzos if q["as"] >= falta), refuerzos[-1])]
        else:
            b_ = arm.elegir(pide, ops, amax) or max((o for o in ops if arm.area(o) <= amax + 1e-9), key=arm.area, default=ops[-1])
            grupos = sorted((arm.barra(d, nervios) for n, d in b_ for _ in range(n // nervios)), key=lambda g: -arm.TABLA_ACEROS[g["d"]]["diam"])
        col = as_sc + sum(g["as"] for g in grupos)
        txt = " + ".join(q for q in (sup_corr["texto"] if sup_corr else "", _texto_barras(grupos) if grupos else "") if q)
        if col < (req if math.isfinite(req) else 0.0) * (1 - H):
            no_alcanza = no_alcanza or j not in fijo["sup"]
            fallas.append(f"Apoyo {j + 1}: As superior {col:.2f} < {req:.2f} cm² requerido")
        if col > amax + 1e-9:
            no_alcanza = no_alcanza or j not in fijo["sup"]
            fallas.append(f"Apoyo {j + 1}: As superior {col:.2f} > As máx {amax:.2f} cm² (E.060 10.3.4)")
        superior.append({"apoyo": j, "req": req, "max": amax, "sd": sd, "izq": izq, "der": der, "grupos": grupos, "as": col, "texto": txt})

    # Barras con sus cortes ---------------------------------------------------------------------------------------
    barras: List[Dict[str, Any]] = []
    for sp in superior:
        j, ap = sp["apoyo"], apoyos[sp["apoyo"]]
        extremo = (j == 0 and primero_extremo) or (j == len(apoyos) - 1 and ultimo_extremo)
        socio = socios.get(j) or {}
        gs = [(g["as"], g["d"]) for g in sp["grupos"]]
        largos: Dict[str, List[float]] = {}
        for lado, t in (("izq", sp["izq"]), ("der", sp["der"])):
            if t is None:
                continue
            dist = (t["b"] - t["s"])[::-1] if lado == "izq" else t["s"] - t["a"]
            Mu = t["Mmin"][::-1] if lado == "izq" else t["Mmin"]
            largos[lado] = arm.largo_superior(dist, Mu, gs, t["sd"], mat, t["ln"], t["tipo"].startswith("volado"), as_sc,
                                              coef(j, arm.COEF_SUPERIOR), cfg.cortes_diagrama)
            if extremo and largos[lado] and t["flexion"].get("der" if lado == "izq" else "izq", {}).get("minimo"):
                # Rige el momento mínimo wu·ln²/24, que no está en el diagrama: su bastón mide ln/5 desde la cara
                # (nunca menos que ld, que ya cumple el corte del diagrama)
                largos[lado][0] = max(largos[lado][0], min(arm.arriba(t["ln"] / 5), arm.arriba(t["ln"])))
        for g in range(len(sp["grupos"])):                   # largos fijados a mano
            for lado, q in zip(("izq", "der"), fijo["largos"].get(f"sup:{j}:{g}") or (None, None)):
                if q is not None and lado in largos:
                    largos[lado][g] = min(q, arm.arriba(sp[lado]["ln"]))
        sp["largos"] = largos
        # Tras un apoyo extremo con losa al otro lado el acero sigue: lo que pide la franja vecina o el anclaje de 0.40
        sigue = extremo and vec["ini" if "izq" not in largos else "fin"] is not None
        otros = socio.get("largos") or []
        for g, gr in enumerate(sp["grupos"]):
            paso = (otros[min(g, len(otros) - 1)] if otros else CONTINUIDAD) if sigue else 0.0
            x0 = ap.s0 - largos["izq"][g] if "izq" in largos else ap.s0 - paso if sigue else ap.s0 + 0.04
            x1 = ap.s1 + largos["der"][g] if "der" in largos else ap.s1 + paso if sigue else ap.s1 - 0.04
            barras.append({"cara": "sup", "apoyo": j, "orden": g, "d": gr["d"], "n": 0 if gr["s"] else gr.get("n", 1), "s": gr["s"], "as": gr["as"],
                           "texto": gr["texto"], "x0": x0, "x1": x1,
                           "gancho0": "izq" not in largos and not sigue, "gancho1": "der" not in largos and not sigue,
                           "largo_izq": largos["izq"][g] if "izq" in largos else paso, "largo_der": largos["der"][g] if "der" in largos else paso,
                           "clave": f"sup:{j}", "fijo": j in fijo["sup"], "oculta": bool(socio.get("oculta")),
                           "largo_fijo": f"sup:{j}:{g}" in fijo["largos"]})
    _unir_tramos_cortos(barras, tramos)
    a0, a1 = apoyos[0], apoyos[-1]
    if sup_corr:
        barras.append({"cara": "sup", "corrido": True, "orden": 0, "d": sup_corr["d"], "n": 0, "s": sup_corr["s"], "as": as_sc, "texto": sup_corr["texto"],
                       "x0": (a0.s0 - CONTINUIDAD if vec["ini"] else a0.s0 + 0.04) if primero_extremo else f.s0 + 0.03,
                       "x1": (a1.s1 + CONTINUIDAD if vec["fin"] else a1.s1 - 0.04) if ultimo_extremo else f.s1 - 0.03,
                       "gancho0": primero_extremo and not vec["ini"], "gancho1": ultimo_extremo and not vec["fin"],
                       "clave": "supc", "fijo": "supc" in fijo})
    barras.append({"cara": "inf", "corrido": True, "orden": 0, "d": base["d"], "n": 0 if base["s"] else base.get("n", 1), "s": base["s"], "as": base["as"],
                   "texto": base["texto"], "x0": a0.s0 + 0.04 if primero_extremo else f.s0 + 0.03, "x1": a1.s1 - 0.04 if ultimo_extremo else f.s1 - 0.03,
                   "gancho0": primero_extremo, "gancho1": ultimo_extremo, "clave": "inf", "fijo": "inf" in fijo})
    for k, b in inferior["bastones"].items():
        d0, d1 = fijo["largos"].get(f"bast:{k}") or (None, None)
        if d0 is not None:
            b["x0"] = tramos[k]["a"] + min(d0, tramos[k]["ln"] / 2 - 0.1)
        if d1 is not None:
            b["x1"] = tramos[k]["b"] - min(d1, tramos[k]["ln"] / 2 - 0.1)
        barras.append({"cara": "inf", "tramo": k, "orden": 1, "d": b["d"], "n": 0 if b["s"] else b.get("n", 1), "s": b["s"], "as": b["as"], "texto": b["texto"],
                       "x0": b["x0"], "x1": b["x1"], "gancho0": False, "gancho1": False, "clave": f"bast:{k}", "fijo": k in fijo["bast"],
                       "largo_fijo": f"bast:{k}" in fijo["largos"]})

    # Verificaciones por tramo ------------------------------------------------------------------------------------
    salida_tramos: List[Dict[str, Any]] = []
    dc_max = 0.0
    for t in tramos:
        sd, k = t["sd"], t["k"]
        bast = inferior["bastones"].get(k)
        as_inf = base["as"] + (bast["as"] if bast else 0.0)
        flex: Dict[str, Any] = {}
        for clave, q in t["flexion"].items():
            if q["positivo"]:
                col, txt = as_inf, base["texto"] + (f" + {bast['texto']}" if bast else "")
            else:
                sp = superior[t["izq"] if clave == "izq" else t["der"]]
                col, txt = sp["as"], sp["texto"]
            pm = phi_mn(col, sd, mat, q["positivo"])
            req = q["req"] if q["req"] is not None else math.inf
            dc = max(req / col if col else math.inf, abs(q["mu"]) / pm if pm else math.inf) if abs(q["mu"]) > 1e-9 else 0.0
            if q["positivo"] and col < req * (1 - H):
                no_alcanza = no_alcanza or ("inf" not in fijo and k not in fijo["bast"])
                fallas.append(f"Tramo {k + 1}: As inferior {col:.2f} < {req:.2f} cm² requerido")
            if col > q["max"] + 1e-9:
                no_alcanza = no_alcanza or (q["positivo"] and "inf" not in fijo and k not in fijo["bast"])
                fallas.append(f"Tramo {k + 1}: As {col:.2f} > As máx {q['max']:.2f} cm² (E.060 10.3.4)")
            flex[clave] = {"mu": _r(q["mu"]), "x": _r(q["x"], 3), "as_calc": q["calc"], "as_min": _r(q["min"], 3), "as_max": _r(q["max"], 3),
                           "as_req": q["req"], "as_col": _r(col, 3), "barras": txt, "phi_mn": _r(pm), "dc": dc,
                           **({"minimo": True} if q["minimo"] else {})}
            dc_max = max(dc_max, dc if math.isfinite(dc) else 99.0)
        cap = _capacidad(t, barras, mat)
        if fijo["largos"]:                                   # un corte hecho a mano tiene que seguir cubriendo el diagrama
            for cara, signo, Mu in (("inf", 1.0, t["Mmax"]), ("sup", -1.0, t["Mmin"])):
                xs, ys = [q[0] for q in cap[cara]] or [t["a"]], [q[1] for q in cap[cara]] or [0.0]
                falta = signo * Mu - np.interp(t["s"], xs, ys)
                i = int(np.argmax(falta))
                if falta[i] > 0.03 * max(float(np.max(np.abs(t["Mmax"]))), float(np.max(np.abs(t["Mmin"]))), 1e-6):
                    fallas.append(f"Tramo {k + 1}: φMn {float(np.interp(t['s'][i], xs, ys)):.2f} < Mu {abs(float(Mu[i])):.2f} tonf·m a {t['s'][i] - t['a']:.2f} m "
                                  f"de la cara ({'acero inferior' if signo > 0 else 'acero superior'} corto, E.060 12.10)")
                    dc_max = max(dc_max, 1.01)
        if por_coef and not cfg.cortes_diagrama:
            cortos = _cortes_cortos(t, superior, barras, base, bast, as_sc, mat)
            fallas += cortos
            dc_max = max(dc_max, 1.01) if cortos else dc_max
        cor = _corte_tramo(t, mat, maciza, fallas)
        dc_max = max([dc_max] + [q["dc"] for q in cor.values()])
        defl = _deflexion_tramo(ctx, t, superior, as_inf, base["as"], as_sc, bool(f.carga))
        no_alcanza = no_alcanza or any(q["dc"] > 1 + 1e-9 for q in cor.values()) or defl["dc"] > 1 + 1e-9
        if defl["dc"] > 1 + 1e-9:
            fallas.append(f"Tramo {k + 1}: deflexión por carga viva {defl['inmediata_cv']:.1f} mm > l/{defl['denominador_cv']} = {defl['limite_cv']:.1f} mm (E.060 Tabla 9.2)"
                          if defl["inmediata_cv"] > defl["limite_cv"] else
                          f"Tramo {k + 1}: deflexión diferida más viva {defl['total']:.1f} mm > l/{defl['denominador_total']} = {defl['limite_total']:.1f} mm (E.060 Tabla 9.2)")
        dc_max = max(dc_max, defl["dc"])
        salida_tramos.append({
            "k": k, "tipo": t["tipo"], "a": _r(t["a"], 3), "b": _r(t["b"], 3), "ln": _r(t["ln"], 3), "izq": t["izq"], "der": t["der"],
            "seccion": t["sec"].nombre, "h": t["sec"].h, "d": _r(sd.d / 100, 3), "s": _r(t["s"], 4), "Mu": _r(t["Mu"]), "Vu": _r(t["Vu"]),
            "Mcm": _r(t["Mc"][0]), "Mcv": _r(t["Mc"][1]), **({"env": {q: _r(v) for q, v in t["env"].items()}} if "env" in t else {}), "flexion": flex, "corte": cor, "deflexion": defl,
            "capacidad": cap, "capacidad_corte": _capacidad_corte(t, cor),
            "costuras": 0 if maciza or t["tipo"].startswith("volado") else sum(1 for q in LUZ_COSTURA if t["ln"] >= q)})
    if nervios > 1 and no_alcanza:
        fallas.append(f"La doble vigueta no alcanza bajo {f.carga}: va viga chata")
    return {"id": f.id, "direccion": f.direccion, "c": _r(f.c, 3), "ancho": _r(f.ancho, 3), "s0": _r(f.s0, 3), "s1": _r(f.s1, 3),
            "tipo": "maciza" if maciza else "aligerada", "automatica": automatica, "unidad": _r(unidad, 3), "vecinos": vec, "carga": f.carga or None, "nervios": nervios,
            "banda": _r(f.banda, 3) if f.banda else [_r(f.c - f.ancho / 2, 3), _r(f.c + f.ancho / 2, 3)],
            "apoyos": [{"s0": _r(a.s0, 3), "s1": _r(a.s1, 3), "tipo": a.tipo, "id": a.id, "h": _r(a.h, 3)} for a in apoyos],
            "tramos": salida_tramos, "barras": [{**b, "x0": _r(b["x0"], 3), "x1": _r(b["x1"], 3)} for b in barras],
            "superior": [{"apoyo": s["apoyo"], "texto": s["texto"], "as_req": s["req"], "as_col": _r(s["as"], 3), "as_m": _r(s["as"] / unidad, 3),
                          "largos": s["largos"], "fijo": s["apoyo"] in fijo["sup"]} for s in superior],
            "inferior": {"texto": base["texto"], "as": _r(base["as"], 3), "bastones": {str(k): b["texto"] for k, b in inferior["bastones"].items()}},
            "malla_superior": sup_corr["texto"] if sup_corr else None,
            # Malla en dos direcciones de su zona (la del achurado del plano); sin otra franja que la cambie, la suya
            "malla": ({"sup": (malla or {"sup": sup_corr})["sup"]["texto"], "inf": (malla or {"inf": base})["inf"]["texto"]}
                      if maciza and sup_corr else None),
            "opciones": {"sup": [q["texto"] for q in refuerzos] if maciza else [arm.texto(o) for o in ops],
                         "inf": [q["texto"] for q in bases], "bast": [q["texto"] for q in refuerzos],
                         "supc": [q["texto"] for q in arm.mallas(dm + ['6mm'], (2 * S, S))] if maciza else []},
            "dc": dc_max, "estado": "falla" if fallas else "ok", "fallas": list(dict.fromkeys(fallas))}


HUECO_MINIMO = 0.30       # m: dos bastones superiores de apoyos vecinos más cerca que esto se vuelven una sola barra


def _unir_tramos_cortos(barras: List[Dict[str, Any]], tramos: List[Dict[str, Any]]) -> None:
    """En un tramo corto los bastones superiores de sus dos apoyos se cruzan (o casi se tocan): se cambian por una sola
    barra corrida de un apoyo al otro, como se construye, con el mayor de los dos aceros. Así el acero presente no se
    suma donde se solapan (φMn no sube en medio del tramo) y en el plano no quedan dos barras encimadas."""
    for t in tramos:
        if t["izq"] is None or t["der"] is None:
            continue
        izq = {b["orden"]: b for b in barras if b["cara"] == "sup" and not b.get("corrido") and b.get("apoyo_fin", b["apoyo"]) == t["izq"]}
        der = {b["orden"]: b for b in barras if b["cara"] == "sup" and not b.get("corrido") and b["apoyo"] == t["der"]}
        for g in sorted(set(izq) & set(der)):
            a, b = izq[g], der[g]
            if b["x0"] - a["x1"] >= HUECO_MINIMO or a.get("oculta") or b.get("oculta"):
                continue
            mayor = a if a["as"] >= b["as"] else b
            a.update({"d": mayor["d"], "n": mayor["n"], "s": mayor["s"], "as": mayor["as"], "texto": mayor["texto"], "x1": b["x1"],
                      "gancho1": b["gancho1"], "largo_der": b["largo_der"], "apoyo_fin": b.get("apoyo_fin", b["apoyo"]),
                      "fijo": a["fijo"] or b["fijo"]})
            barras.remove(b)


def _cortes_cortos(t: Dict[str, Any], superior: List[Dict[str, Any]], barras: List[Dict[str, Any]], base: arm.Acero,
                   bast: Optional[Dict[str, Any]], as_sc: float, mat: Material) -> List[str]:
    """Cortes por coeficientes sin alargar: los bastones que terminan donde el acero que queda no cubre el diagrama con
    que se diseña (la envolvente, si hay alternancia). Un 3 % del mayor momento del tramo se acepta."""
    s, sd, k = t["s"], t["sd"], t["k"] + 1
    tol = 0.03 * max(float(np.max(np.abs(t["Mmax"]))), float(np.max(np.abs(t["Mmin"]))))
    out: List[str] = []

    def revisar(cara: str, falta: np.ndarray, cap: float) -> None:
        i = int(np.argmax(falta))
        if falta[i] > cap + tol:
            out.append(f"Tramo {k}: bastón {cara} corto, Mu {falta[i]:.2f} > φMn {cap:.2f} tonf·m a {min(s[i] - t['a'], t['b'] - s[i]):.2f} m de la cara (E.060 12.10)")
    # Cada mitad del tramo, con los bastones de su apoyo (o la barra que los une en un tramo corto)
    for lado, j in (("izq", t["izq"]), ("der", t["der"])):
        if j is None:
            continue
        dist = s - t["a"] if lado == "izq" else t["b"] - s
        medio = dist <= t["ln"] / 2 + 1e-9 if t["izq"] is not None and t["der"] is not None else dist >= 0
        grupos = superior[j]["grupos"]
        for g in range(len(grupos)):
            fuera = medio.copy()
            for b in barras:
                if b["cara"] == "sup" and not b.get("corrido") and b["orden"] == g:
                    fuera &= (s < b["x0"] - 1e-6) | (s > b["x1"] + 1e-6)
            revisar("superior", np.where(fuera, -t["Mmin"], -np.inf), phi_mn(as_sc + sum(q["as"] for q in grupos[:g]), sd, mat, False))
    if bast:
        revisar("inferior", np.where((s < bast["x0"] - 1e-6) | (s > bast["x1"] + 1e-6), t["Mmax"], -np.inf), phi_mn(base["as"], sd, mat, True))
    return list(dict.fromkeys(out))


def _envolvente(cfg: ConfiguracionLosas, Mcm: np.ndarray, Mcv: np.ndarray, Vcm: np.ndarray, Vcv: np.ndarray) -> Dict[str, np.ndarray]:
    """Máximos y mínimos últimos de los casos de carga viva (filas de ``Mcv`` y ``Vcv``), con la muerta en todos."""
    M, V = cfg.f_cm * Mcm + cfg.f_cv * Mcv, cfg.f_cm * Vcm + cfg.f_cv * Vcv
    return {"Mmax": M.max(axis=0), "Mmin": M.min(axis=0), "Vmax": V.max(axis=0), "Vmin": V.min(axis=0)}


def _capacidad(t: Dict[str, Any], barras: List[Dict[str, Any]], mat: Material) -> Dict[str, List[List[float]]]:
    """φMn del acero presente a lo largo del tramo, por cara, como en vigas: cada barra aporta en proporción a lo que
    lleva desarrollado desde su extremo (lineal en ld, o en ldg si termina en gancho). Polilínea [x, φMn]."""
    return {cara: [[_r(x, 3), _r(m)] for x, m in arm.capacidad_cara(t["a"], t["b"], barras, cara, t["sd"], mat)] for cara in ("sup", "inf")}


def _corte_tramo(t: Dict[str, Any], mat: Material, maciza: bool, fallas: List[str]) -> Dict[str, Any]:
    """Vu a d de cada cara contra φVc; en la aligerada, el ensanche que haga falta y hasta dónde (ladrillos enteros)."""
    sd, s, Vu = t["sd"], t["s"], t["Vabs"]
    d = sd.d / 100
    out: Dict[str, Any] = {}
    for lado in ("izq", "der"):
        if (lado == "izq" and t["izq"] is None) or (lado == "der" and t["der"] is None):
            continue
        dist = s - t["a"] if lado == "izq" else (t["b"] - s)[::-1]
        V = Vu if lado == "izq" else Vu[::-1]
        vu = float(np.interp(min(d, t["ln"] / 2), dist, V))
        vc = {e: phi_vc(sd, mat, e) for e in (("sin",) if maciza else ("sin", "alternado", "corrido"))}
        tipo = next((e for e, v in vc.items() if vu <= v + 1e-9), None)
        largo = 0.0
        if tipo is None:
            tipo = "corrido" if not maciza else "sin"
            fallas.append(f"Tramo {t['k'] + 1}: Vu {vu:.2f} > φVc {vc[tipo]:.2f} tonf" + ("" if maciza else " aun con ensanche corrido") + " (E.060 11.3)")
        if tipo != "sin":
            x = arm.cruce(dist, -V, -vc["sin"])
            largo = arm.ladrillos(x if x is not None else t["ln"] / 2)
        out[lado] = {"vu": _r(vu), "phi_vc": _r(vc["sin"]), "ensanche": tipo, "phi_vc_final": _r(vc[tipo]), "largo": largo,
                     "ladrillos": round(largo / arm.LADRILLO), "dc": vu / vc[tipo] if vc[tipo] else 99.0}
    return out


def _capacidad_corte(t: Dict[str, Any], cor: Dict[str, Any]) -> List[List[float]]:
    """φVc a lo largo del tramo: escalones [x0, x1, φVc], con el ensanche junto a cada apoyo."""
    a, b = t["a"], t["b"]
    base = next((q["phi_vc"] for q in cor.values()), 0.0)
    x0 = a + min(cor["izq"]["largo"], t["ln"] / 2) if "izq" in cor else a
    x1 = b - min(cor["der"]["largo"], t["ln"] / 2) if "der" in cor else b
    esc = [[a, x0, cor["izq"]["phi_vc_final"]]] if x0 > a else []
    if x1 > x0:
        esc.append([x0, x1, base])
    if x1 < b:
        esc.append([x1, b, cor["der"]["phi_vc_final"]])
    return [[_r(p, 3), _r(q, 3), v] for p, q, v in esc]


def _deflexion_tramo(ctx: Contexto, t: Dict[str, Any], superior: List[Dict[str, Any]], as_inf: float, as_corrido: float,
                     as_sup_corrido: float, bajo_tabique: bool = False) -> Dict[str, Any]:
    """La deflexión del tramo; con alternancia, la del caso de carga viva más desfavorable (cada caso con sus propios
    momentos: los de la envolvente no ocurren a la vez)."""
    casos = [np.stack([t["Mc"][0], q]) for q in t["Mviva"]] if "Mviva" in t else [t["Mc"]]
    return max((_deflexion_caso(ctx, t, Mc, superior, as_inf, as_corrido, as_sup_corrido, bajo_tabique) for Mc in casos), key=lambda r: r["dc"])


def _deflexion_caso(ctx: Contexto, t: Dict[str, Any], Mc: np.ndarray, superior: List[Dict[str, Any]], as_inf: float, as_corrido: float,
                    as_sup_corrido: float, bajo_tabique: bool) -> Dict[str, Any]:
    """Como en vigas: momentos de servicio por caso en las caras y en el máximo positivo, Icr de cada sección con su acero.
    La vigueta bajo un tabique soporta un elemento que se daña con la deflexión: l/480 (Tabla 9.2), sea cual sea la
    opción del proyecto."""
    cfg, mat, sd = ctx.cfg, ctx.mat, t["sd"]
    volado = "der" if t["tipo"] == "volado_izq" else "izq" if t["tipo"] == "volado_der" else None
    kmax = int(np.argmax(Mc[0] + Mc[1]))
    m = [[max(0.0, -float(q[0])), max(0.0, -float(q[-1])), max(0.0, float(q[kmax]))] for q in Mc]
    ig = sd.bruta()[2]
    as_izq = superior[t["izq"]]["as"] if t["izq"] is not None else 0.0
    as_der = superior[t["der"]]["as"] if t["der"] is not None else 0.0
    icr = [i_cr(as_izq, as_corrido, sd, mat, False), i_cr(as_der, as_corrido, sd, mat, False), i_cr(as_inf, as_sup_corrido, sd, mat, True)]
    # ρ' del acero en compresión: la malla superior al centro del tramo, o el inferior en el apoyo del volado
    rho = as_corrido / (sd.bw * sd.d) if volado else as_sup_corrido / (sd.bf * sd.d)
    r = verificar_deflexion(t["ln"], volado, m[0], m[1], icr, ig, (m_cr(sd, mat, False), m_cr(sd, mat, True)), mat.Ec,
                            cfg.cv_sostenida, cfg.xi / (1 + 50 * rho), cfg.techo, "danables" if bajo_tabique else cfg.elementos,
                            # E.060 9.6.2.4 por el tipo de apoyo (R2-MAT-52): el de borde, discontinuo (9-14 con el
                            # interior); los interiores, continuos (9-13). Sin el salto del 10 % de momento en el borde
                            continuidad=(t["tipo"] in ("interior", "extremo_der"), t["tipo"] in ("interior", "extremo_izq")))
    clave = "volado" if volado else "interior" if t["tipo"] == "interior" else "simple" if t["tipo"] == "simple" else "extremo"
    relacion = PERALTE_MINIMO["aligerada" if sd.aligerada else "maciza"][clave]
    r.update(ig=round(ig), mcr_pos=_r(m_cr(sd, mat, True)), mcr_neg=_r(m_cr(sd, mat, False)), h_min=_r(t["ln"] / relacion, 3), relacion_h=relacion)
    return r


# ---------------------------------------------------------------------------------------------------------------------
# Resultado para la planta

def _campos(an: Analisis, ctx: Contexto) -> Dict[str, Any]:
    """Malla y campos por nudo para dibujar, como «Display > Shell Stresses/Forces» de ETABS: deformada con CM + CV y,
    con la combinación de diseño, M11, M22, M12 y los cortantes V13 = −(∂M11/∂x + ∂M12/∂y), V23 = −(∂M12/∂x + ∂M22/∂y)."""
    cfg, m, md = ctx.cfg, an.malla, an.diseno
    Mu = cfg.f_cm * an.M[0] + cfg.f_cv * an.M[1]
    w = (md.w(an.u["CM"]) + md.w(an.u["CV"])) * 1000
    xy = m.nodos[m.elems]                                    # (m, 4, 2): vértices en sentido antihorario desde (x0, y0)
    a, b = xy[:, 1, 0] - xy[:, 0, 0], xy[:, 3, 1] - xy[:, 0, 1]

    def dx(k: int) -> np.ndarray:
        return ((Mu[:, 1, k] - Mu[:, 0, k]) + (Mu[:, 2, k] - Mu[:, 3, k])) / (2 * a)

    def dy(k: int) -> np.ndarray:
        return ((Mu[:, 3, k] - Mu[:, 0, k]) + (Mu[:, 2, k] - Mu[:, 1, k])) / (2 * b)
    v13, v23 = -(dx(0) + dy(2)), -(dx(2) + dy(1))
    nodal = md.promedio_nodal
    return {"nodos": _r(m.nodos, 4), "elems": m.elems.tolist(), "pano_elem": [an.panos[k].id for k in m.pano_elem],
            "w": _r(-w, 3), "m11": _r(nodal(Mu[:, :, 0]), 4), "m22": _r(nodal(Mu[:, :, 1]), 4), "m12": _r(nodal(Mu[:, :, 2]), 4),
            "v13": _r(nodal(np.repeat(v13[:, None], 4, axis=1)), 4), "v23": _r(nodal(np.repeat(v23[:, None], 4, axis=1)), 4)}


def _fuerzas_chatas(an: Analisis, ctx: Contexto) -> List[Dict[str, Any]]:
    """M y V de cada chata de la app a lo largo de su barra, por caso, como las «Frame Forces» de ETABS (M positivo =
    tracción inferior, V = −dM/ds): s desde el inicio de la barra (eje del apoyo), al inicio, al centro y al final de cada
    tramo entre nudos de la malla (los saltos en los nudos son los momentos que recibe de la losa)."""
    md, m = an.diseno, an.malla
    vi = np.array([b[2] for b in m.barras], dtype=int)
    out: List[Dict[str, Any]] = []
    for ch in an.chatas:
        todos = np.nonzero(vi == ch.k)[0]
        if not len(todos):
            continue
        p0 = m.nodos[m.barras[todos[0]][0]]
        largo = float(np.hypot(*(m.nodos[m.barras[todos[-1]][1]] - p0)))
        qs = todos[~md.barra_unida[todos]]          # entre nudos unidos K·u no da la fuerza interna
        nb = np.array([m.barras[q][:2] for q in qs])
        d = m.nodos[nb[:, 1]] - m.nodos[nb[:, 0]]
        L = np.hypot(d[:, 0], d[:, 1])
        cx, cy = d[:, 0] / L, d[:, 1] / L
        K, fq = np.stack([md._k_barra[q] for q in qs]), np.stack([md._fq_barra[q] for q in qs])
        D = np.stack([md.dofs_barra[q] for q in qs])
        t = L[:, None] * np.array([0.0, 0.5, 1.0])
        res: Dict[str, Dict[str, Any]] = {"M": {}, "V": {}}

        def diagramas(u: np.ndarray, w: float) -> Tuple[np.ndarray, np.ndarray]:
            F = np.einsum("nij,nj->ni", K, u[D]) - w * fq                   # fuerzas de los nudos sobre cada tramo
            Mi, dM = -(cx * F[:, 1] + cy * F[:, 2]), F[:, 0]                # momento y dM/ds al inicio del tramo
            return (Mi[:, None] + dM[:, None] * t - w * t * t / 2).ravel(), (w * t - dM[:, None]).ravel()
        por_caso = {c: diagramas(an.u[c], md.vigas[ch.k].q.get(c, 0.0)) for c in CASOS}
        for caso, (Mch, Vch) in por_caso.items():
            res["M"][caso], res["V"][caso] = _r(Mch), _r(Vch)
        env: Optional[Dict[str, np.ndarray]] = None
        if an.viva is not None:                     # las chatas de la app no llevan carga viva propia
            partes = [diagramas(an.viva.u[:, k], 0.0) for k in range(an.viva.u.shape[1])]
            env = _envolvente(ctx.cfg, por_caso["CM"][0], an.viva.C @ np.stack([q[0] for q in partes]),
                              por_caso["CM"][1], an.viva.C @ np.stack([q[1] for q in partes]))
        s = np.hypot(*(m.nodos[nb[:, 0]] - p0).T)[:, None] + t
        # Diseño de consulta (solo la vista «Armado»: ni memoria ni plano), con los diagramas sin redondear
        Ms = {c: np.asarray(res["M"][c]) for c in CASOS}
        Vs = {c: np.asarray(res["V"][c]) for c in CASOS}
        en_x = abs(ch.huella.b[0] - ch.huella.a[0]) >= abs(ch.huella.b[1] - ch.huella.a[1])
        dz = dis_chata.disenar(s.ravel(), Ms, Vs, ch.caras, largo, ch.huella.ancho, ch.huella.h, ctx.mat,
                               ctx.cfg.f_cm, ctx.cfg.f_cv, ctx.cfg.sistema_x if en_x else ctx.cfg.sistema_y, env)
        out.append({"id": ch.id, "a": _r(m.nodos[nb[0, 0]], 3), "b": _r(m.nodos[nb[-1, 1]], 3), "caras": _r(ch.caras, 3),
                    "s": _r(s.ravel()), **res, "diseno": dz})
    return out


def _mallas_macizas(res: List[Dict[str, Any]]) -> Dict[str, Dict[str, arm.Acero]]:
    """Malla en dos direcciones de cada zona de losa maciza, como se arma y como la achura el plano: las franjas macizas
    que se cruzan (y, por ellas, las que siguen) llevan una misma malla superior e inferior, la mayor que pidió cada
    una. Lo que una dirección pide de más va en bastones, lo único que el plano dibuja sobre el achurado."""
    mac = [r for r in res if r["tipo"] == "maciza" and r.get("malla")]
    padre = list(range(len(mac)))

    def raiz(i: int) -> int:
        while padre[i] != i:
            padre[i] = padre[padre[i]]
            i = padre[i]
        return i

    for i, a in enumerate(mac):
        for j, b in enumerate(mac[:i]):
            cruza = (a["direccion"] != b["direccion"] and a["s0"] < b["banda"][1] - 0.05 and a["s1"] > b["banda"][0] + 0.05
                     and b["s0"] < a["banda"][1] - 0.05 and b["s1"] > a["banda"][0] + 0.05)
            if cruza:
                padre[raiz(i)] = raiz(j)
    zonas: Dict[int, List[Dict[str, Any]]] = {}
    for i, r in enumerate(mac):
        zonas.setdefault(raiz(i), []).append(r)
    out: Dict[str, Dict[str, arm.Acero]] = {}
    for rs in zonas.values():
        malla = {c: max((q for r in rs for q in (arm.leer(r["malla"][c]) or [])[:1]), key=lambda q: (q["as"], -q["s"])) for c in ("sup", "inf")}
        out.update({r["id"]: malla for r in rs})
    return out


def _socios(res: List[Dict[str, Any]]) -> Dict[str, Dict[int, Dict[str, Any]]]:
    """Encuentros de dos franjas del mismo sentido en un apoyo extremo común: el acero superior es uno solo. Lo pone la
    maciza (o la de más acero por metro), cubre lo que pide la otra y entra en ella lo que su diagrama pide."""
    out: Dict[str, Dict[int, Dict[str, Any]]] = {}
    for a in res:
        for b in res:
            if a is b or a["direccion"] != b["direccion"] or not (a["vecinos"]["fin"] and b["vecinos"]["ini"]):
                continue
            ja, jb = len(a["apoyos"]) - 1, 0
            comun = min(a["banda"][1], b["banda"][1]) - max(a["banda"][0], b["banda"][0])
            if abs(a["apoyos"][ja]["s0"] - b["apoyos"][jb]["s0"]) > 0.05 or comun < 0.10:
                continue
            sa, sb = a["superior"][ja], b["superior"][jb]
            manda_a = a["tipo"] == "maciza" if a["tipo"] != b["tipo"] else sa["as_m"] >= sb["as_m"]
            (dueno, jd), (otro, jo, so, lado) = ((a, ja), (b, jb, sb, "der")) if manda_a else ((b, jb), (a, ja, sa, "izq"))
            q = out.setdefault(dueno["id"], {}).setdefault(jd, {"as_m": 0.0, "largos": []})
            q["as_m"] = max(q["as_m"], so["as_m"])
            q["largos"] = max(q["largos"], so["largos"].get(lado) or [], key=lambda v: v[0] if v else 0.0)
            if comun >= 0.5 * (otro["banda"][1] - otro["banda"][0]) - 1e-6:
                out.setdefault(otro["id"], {}).setdefault(jo, {})["oculta"] = True
    return out


def verificar(ctx: Contexto, campos: bool = True) -> Dict[str, Any]:
    t0 = time.perf_counter()
    an = analizar(ctx)
    franjas = (franjas_automaticas(an, ctx) if ctx.modelo.franjas_automaticas else []) + franjas_usuario(an, ctx)
    auto = len(franjas) - len(ctx.modelo.franjas) if ctx.modelo.franjas_automaticas else 0
    primera = [disenar_franja(an, ctx, f, maciza, k < auto) for k, (f, maciza) in enumerate(franjas)]
    # Malla en dos direcciones por zona maciza: la franja cuya malla cambia se diseña de nuevo con la de su zona
    mallas = _mallas_macizas([r for r in primera if r is not None])
    for k, (f, maciza) in enumerate(franjas):
        r, m = primera[k], mallas.get(f.id)
        if r is not None and m and r["malla"] != {"sup": m["sup"]["texto"], "inf": m["inf"]["texto"]}:
            primera[k] = disenar_franja(an, ctx, f, maciza, k < auto, None, m)
    # El acero superior se comparte entre franjas de paños vecinos; la vigueta bajo una carga lleva el suyo
    bajo_carga = {f.id for f, _ in franjas if f.carga}
    socios = _socios([r for r in primera if r is not None and r["id"] not in bajo_carga])
    res: List[Dict[str, Any]] = []
    for k, (f, maciza) in enumerate(franjas):
        r = disenar_franja(an, ctx, f, maciza, k < auto, socios.get(f.id), mallas.get(f.id)) if f.id in socios else primera[k]
        if r is not None:
            res.append(r)
    for c in CASOS:
        if abs(an.cargas[c] - an.reacciones[c]) > 1e-5 * max(1.0, abs(an.cargas[c])):
            ctx.avisos.append(f"{c}: la suma de reacciones ({an.reacciones[c]:.2f} tonf) no iguala a la carga ({an.cargas[c]:.2f} tonf)")
    out: Dict[str, Any] = {
        "nivel": ctx.nivel.nombre, "franjas": res, "avisos": list(dict.fromkeys(ctx.avisos)),
        "cargas": {c: _r(an.cargas[c], 3) for c in CASOS}, "combinacion": f"{ctx.cfg.f_cm:g}CM + {ctx.cfg.f_cv:g}CV",
        "apoyos": [{"id": ln.id, "tipo": ln.tipo, "a": _r(ln.a, 3), "b": _r(ln.b, 3), "ancho": _r(ln.ancho, 3)} for ln in an.lineas],
        "temperatura": _temperatura(ctx, [q for q in an.secciones if q.aligerada]), "chatas": _fuerzas_chatas(an, ctx),
        "elementos": len(an.malla.elems), "nudos": len(an.malla.nodos), "tiempo_s": round(time.perf_counter() - t0, 3)}
    if an.viva is not None:
        q = an.viva.alternancia
        out["alternancia"] = {"casos": [{"nombre": c.nombre, "panos": [ctx.modelo.panos[i].id for i in c.cargados]} for c in q.casos]}
    if campos:
        out["campos"] = _campos(an, ctx)
    return out


def _temperatura(ctx: Contexto, secciones: Sequence[SeccionLosa]) -> Optional[Dict[str, Any]]:
    """Acero de temperatura de la losa superior del aligerado: 0.0018·b·hf, s ≤ 5·hf y 40 cm (E.060 9.7.2 y 9.7.3),
    una fila por cada sección aligerada del nivel (cada una con su hf). None si el nivel no tiene aligerados."""
    import re
    m = re.match(r"Ø(.+)@(.+)", ctx.cfg.temperatura)
    d, s = (m.group(1), float("0" + m.group(2) if m.group(2).startswith(".") else m.group(2))) if m else ('1/4"', 0.25)
    ab = arm.TABLA_ACEROS.get(d, arm.TABLA_ACEROS['1/4"'])["area"]
    filas: List[Dict[str, Any]] = []
    for sec in sorted({q.nombre: q for q in secciones}.values(), key=lambda q: (q.hf, q.nombre)):
        req, s_max = 0.0018 * 100 * sec.hf * 100, min(5 * sec.hf, 0.40)
        filas.append({"seccion": sec.nombre, "hf": _r(sec.hf, 3), "as_req": _r(req, 3), "s_max": _r(s_max, 3),
                      "cumple": ab / s >= req - 1e-9 and s <= s_max + 1e-9})
    if not filas:
        return None
    return {"texto": ctx.cfg.temperatura, "as_col": _r(ab / s, 3), "s": s, "secciones": filas, "cumple": all(q["cumple"] for q in filas)}


# ---------------------------------------------------------------------------------------------------------------------
# Entradas del servidor IPC

def _ejes_apoyo(ed: EdificioDTO, nivel: str) -> List[Tuple[float, float, float, float]]:
    """Ejes de los muros y de las vigas del nivel, paralelos a X o a Y, por donde ETABS pasa una línea de la malla de la
    losa que cruzan: vigas de columna (o muro) a columna (o muro). Una viga que nace en otra (chata, secundaria) no la
    pone: ETABS malla la losa de una pieza y la inserta localmente, así que partirla cambiaría su malla."""
    niveles = sorted(ed.niveles, key=lambda n: n.z)
    i = next((k for k, n in enumerate(niveles) if n.nombre == nivel), None)
    sup = niveles[i + 1].nombre if i is not None and i + 1 < len(niveles) else None
    muros = [(p.x1, p.y1, p.x2, p.y2) for p in ed.placas if p.nivel in (None, nivel)]
    nudos = [(c.x, c.y) for c in ed.columnas if c.nivel in (None, nivel, sup)]
    nudos += [(q[k], q[k + 1]) for q in muros + [(p.x1, p.y1, p.x2, p.y2) for p in ed.placas if p.nivel == sup] for k in (0, 2)]

    def entre_nudos(q: Tuple[float, float, float, float]) -> Optional[Tuple[float, float, float, float]]:
        """El eje recortado a sus nudos extremos (un volado o el tramo que nace en otra viga no cuentan)."""
        L = math.hypot(q[2] - q[0], q[3] - q[1])
        if L < 1e-9:
            return None
        ux, uy = (q[2] - q[0]) / L, (q[3] - q[1]) / L
        ts = [(a - q[0]) * ux + (b - q[1]) * uy for a, b in nudos if abs((a - q[0]) * uy - (b - q[1]) * ux) < UNION]
        ts = [t for t in ts if -UNION <= t <= L + UNION]
        if len(ts) < 2 or max(ts) - min(ts) < 0.30:
            return None
        return (q[0] + ux * min(ts), q[1] + uy * min(ts), q[0] + ux * max(ts), q[1] + uy * max(ts))
    vigas = [entre_nudos((v.x1, v.y1, v.x2, v.y2)) for v in list(ed.vigas) + list(ed.vigas_secundarias) if v.nivel == nivel]
    out = [q for q in vigas if q] + muros
    return [q for q in out if abs(q[0] - q[2]) < UNION or abs(q[1] - q[3]) < UNION]


def partir_en_panos(poligono: Sequence[Sequence[float]], ejes: Sequence[Tuple[float, float, float, float]]) -> List[List[List[float]]]:
    """Una losa rectangular dibujada de una pieza se parte en sus paños: los recuadros que cierran las vigas y los muros
    que la cruzan. Las celdas sin apoyo entre ellas siguen juntas si forman un rectángulo. Otras formas no se parten."""
    xs, ys = sorted({round(float(p[0]), 4) for p in poligono}), sorted({round(float(p[1]), 4) for p in poligono})
    if len(poligono) != 4 or len(xs) != 2 or len(ys) != 2:
        return [[[float(p[0]), float(p[1])] for p in poligono]]
    (x0, x1), (y0, y1) = xs, ys
    vert = [(q[0], min(q[1], q[3]), max(q[1], q[3])) for q in ejes if abs(q[0] - q[2]) < UNION]      # (x, y desde, y hasta)
    horz = [(q[1], min(q[0], q[2]), max(q[0], q[2])) for q in ejes if abs(q[1] - q[3]) < UNION]
    cx = sorted({x0, x1} | {round(c, 4) for c, a, b in vert if x0 + 0.3 < c < x1 - 0.3 and min(b, y1) - max(a, y0) > 0.3})
    cy = sorted({y0, y1} | {round(c, 4) for c, a, b in horz if y0 + 0.3 < c < y1 - 0.3 and min(b, x1) - max(a, x0) > 0.3})
    nx, ny = len(cx) - 1, len(cy) - 1

    def separa(lineas: List[Tuple[float, float, float]], c: float, a: float, b: float) -> bool:
        return any(abs(q - c) < 0.02 and min(f, b) - max(d, a) > 0.5 * (b - a) for q, d, f in lineas)
    grupo = {(i, j): (i, j) for i in range(nx) for j in range(ny)}

    def raiz(k: Tuple[int, int]) -> Tuple[int, int]:
        while grupo[k] != k:
            k = grupo[k]
        return k
    for i in range(nx):
        for j in range(ny):
            if i + 1 < nx and not separa(vert, cx[i + 1], cy[j], cy[j + 1]):
                grupo[raiz((i + 1, j))] = raiz((i, j))
            if j + 1 < ny and not separa(horz, cy[j + 1], cx[i], cx[i + 1]):
                grupo[raiz((i, j + 1))] = raiz((i, j))
    juntos: Dict[Tuple[int, int], List[Tuple[int, int]]] = {}
    for k in grupo:
        juntos.setdefault(raiz(k), []).append(k)
    panos: List[List[List[float]]] = []
    for celdas in juntos.values():
        i0, i1 = min(c[0] for c in celdas), max(c[0] for c in celdas)
        j0, j1 = min(c[1] for c in celdas), max(c[1] for c in celdas)
        cajas = [(i0, i1, j0, j1)] if len(celdas) == (i1 - i0 + 1) * (j1 - j0 + 1) else [(i, i, j, j) for i, j in celdas]
        panos += [[[cx[a], cy[c]], [cx[b + 1], cy[c]], [cx[b + 1], cy[d + 1]], [cx[a], cy[d + 1]]] for a, b, c, d in cajas]
    return sorted(panos, key=lambda q: (-q[0][1], q[0][0]))          # de arriba abajo y de izquierda a derecha


ESPESOR_REAL = 0.10        # m: una losa del modelo más delgada es una membrana simbólica


def _bordes_sobre(parte: Sequence[Sequence[float]], poligono: Sequence[Sequence[float]], bordes: Sequence[int]) -> List[int]:
    """Bordes de ``parte`` que caen sobre los ``bordes`` del polígono de la losa entera (las liberaciones de ETABS)."""
    def sobre(p: Sequence[float], a: Sequence[float], b: Sequence[float]) -> bool:
        dx, dy = b[0] - a[0], b[1] - a[1]
        L = math.hypot(dx, dy)
        if L < 1e-9:
            return False
        t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L
        return abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L < 0.01 and -0.01 <= t <= L + 0.01
    n, m = len(parte), len(poligono)
    return [k for k in range(n) if any(sobre(parte[k], poligono[j], poligono[(j + 1) % m]) and sobre(parte[(k + 1) % n], poligono[j], poligono[(j + 1) % m])
                                       for j in bordes if 0 <= j < m)]


LUZ_PERALTE = ((4.00, 0.17), (5.50, 0.20), (6.50, 0.25), (7.50, 0.30))   # m: luz libre máxima de cada peralte de aligerado
SC_TABLA = 0.35            # tonf/m²: sobrecarga hasta la que vale la tabla; con más, Ln/20


def peralte_aligerado(ln: float, sc: float) -> float:
    """Predimensionamiento del aligerado en una dirección (m): por la luz libre con sobrecarga hasta 350 kgf/m² (17 cm
    hasta 4.00 m, 20 hasta 5.50, 25 hasta 6.50 y 30 hasta 7.50); con más sobrecarga, Ln/20 subido al peralte siguiente."""
    if sc <= SC_TABLA + 1e-9:
        return next((h for L, h in LUZ_PERALTE if ln <= L + 1e-6), LUZ_PERALTE[-1][1])
    return next((h for _, h in LUZ_PERALTE if h >= ln / 20 - 1e-6), LUZ_PERALTE[-1][1])


def _direccion_losa(lo: Any, poligono: Optional[Sequence[Sequence[float]]] = None) -> str:
    """Sentido de las viguetas: el del modelo (nervios de la sección, o el eje local 1 de una membrana que reparte en
    una dirección); sin ese dato, el lado corto del paño (``poligono``; por defecto, la losa entera)."""
    if lo.tipo or lo.una_direccion:
        return "X" if abs(math.cos(math.radians(lo.angulo))) >= 0.7071 else "Y"
    pol = poligono if poligono is not None else lo.poligono
    xs, ys = [p[0] for p in pol], [p[1] for p in pol]
    return "X" if max(xs) - min(xs) <= max(ys) - min(ys) else "Y"


def _apoyos_planta(ed: EdificioDTO, nivel: str) -> List[Tuple[float, float, float, float, float]]:
    """(x1, y1, x2, y2, ancho) de lo que apoya la losa del nivel: sus muros y sus vigas peraltadas (una chata no)."""
    out = [(p.x1, p.y1, p.x2, p.y2, p.espesor) for p in ed.placas if p.nivel in (None, nivel)]
    if ed.vigas_analiticas:
        for v in ed.vigas_analiticas:
            L = math.hypot(v.x2 - v.x1, v.y2 - v.y1)
            if v.nivel == nivel and v.h / 100 > H_CHATA + 1e-6 and L > 1e-6:
                nx, ny = -(v.y2 - v.y1) / L * v.excentricidad, (v.x2 - v.x1) / L * v.excentricidad
                out.append((v.x1 + nx, v.y1 + ny, v.x2 + nx, v.y2 + ny, v.b / 100))
        return out
    out += [(v.x1, v.y1, v.x2, v.y2, t.b / 100) for v in ed.vigas if v.nivel == nivel for t in v.viga.tramos[:1] if v.h / 100 > H_CHATA + 1e-6]
    return out + [(v.x1, v.y1, v.x2, v.y2, v.b / 100) for v in ed.vigas_secundarias if v.nivel == nivel and v.h / 100 > H_CHATA + 1e-6]


def luz_libre(caja: Sequence[float], en_x: bool, cajas: Sequence[Sequence[float]],
              apoyos: Sequence[Tuple[float, float, float, float, float]]) -> float:
    """Luz libre (m) del paño ``caja`` (x0, y0, x1, y1) en X o en Y: la mayor entre caras de las vigas peraltadas y los
    muros que cruzan sus viguetas, medida en tres líneas del paño (un apoyo que solo cubre parte del borde no corta las
    demás). Un borde sin apoyo (viga chata, losa que sigue) no la corta: continúa por el paño vecino de ``cajas`` (las
    losas por las que las viguetas pueden seguir), dibujado al eje o a la cara."""
    i, j = (0, 1) if en_x else (1, 0)

    def en_linea(t: float) -> float:
        cruzan = sorted((q[i], q[4]) for q in apoyos if abs(q[i] - q[i + 2]) < UNION and min(q[j], q[j + 2]) - 0.05 <= t <= max(q[j], q[j + 2]) + 0.05)

        def borde(c: float, sentido: int) -> Tuple[float, Optional[Tuple[float, float]]]:
            """Hasta dónde llega la losa desde el borde c y el apoyo (eje, ancho) que la cierra ahí (None: borde libre)."""
            actual = caja
            for _ in range(len(cajas) + 1):
                ap = [(x, w) for x, w in cruzan if abs(x - c) <= max(HOLGURA_VECINO / 2, w / 2 + 0.05)]
                if ap:
                    return c, min(ap, key=lambda q: abs(q[0] - c))
                sigue = next((q for q in cajas if q is not actual and q[j] - 0.05 <= t <= q[j + 2] + 0.05
                              and -0.05 <= sentido * (q[i if sentido > 0 else i + 2] - c) <= HOLGURA_VECINO
                              and sentido * (q[i + 2 if sentido > 0 else i] - c) > 0.05), None)
                if sigue is None:
                    return c, None
                actual, c = sigue, sigue[i + 2 if sentido > 0 else i]
            return c, None
        (c0, a0), (c1, a1) = borde(caja[i], -1), borde(caja[i + 2], 1)
        ini, fin = (a0[0] + a0[1] / 2 if a0 else c0), (a1[0] - a1[1] / 2 if a1 else c1)
        # Apoyos dentro de la losa corrida (paño sin partir): la mayor luz entre caras consecutivas
        cortes = [(x, w) for x, w in cruzan if ini + 0.05 < x - w / 2 and x + w / 2 < fin - 0.05]
        caras = [ini] + [v for x, w in cortes for v in (x - w / 2, x + w / 2)] + [fin]
        return max([0.0] + [caras[k + 1] - caras[k] for k in range(0, len(caras), 2)])
    return max(en_linea(caja[j] + f * (caja[j + 2] - caja[j])) for f in (0.25, 0.5, 0.75))


def peraltes_propuestos(ed: EdificioDTO) -> Dict[str, float]:
    """Peralte propuesto (m) de las membranas delgadas del modelo, por nombre de sección: el mayor que pide alguno de sus
    paños en todo el edificio (``peralte_aligerado`` con su luz libre en el sentido de las viguetas y su sobrecarga).
    Las del mismo nombre comparten peralte. Es una propuesta: el peralte se cambia en la app. Se calcula una vez por
    edificio."""
    guardado = ed.__dict__.get("_peraltes_propuestos")
    if guardado is not None:
        return guardado
    out: Dict[str, float] = {}
    for nivel in sorted({lo.nivel for lo in ed.losas if not lo.z and lo.membrana}):
        ejes, apoyos = _ejes_apoyo(ed, nivel), _apoyos_planta(ed, nivel)
        partes = [(lo, pol, (min(p[0] for p in pol), min(p[1] for p in pol), max(p[0] for p in pol), max(p[1] for p in pol)))
                  for lo in ed.losas if lo.nivel == nivel and not lo.z for pol in partir_en_panos(lo.poligono, ejes)]
        # Las viguetas siguen por una maciza y por un aligerado del mismo sentido; por uno del otro sentido, no
        sentido = [None if lo.tipo == "maciza" else _direccion_losa(lo, pol if lo.membrana else None) for lo, pol, _ in partes]
        for (lo, pol, c), dr in zip(partes, sentido):
            if lo.membrana:
                cajas = [q for (_, _, q), d in zip(partes, sentido) if d is None or d == dr]
                out[lo.seccion] = max(out.get(lo.seccion, 0.0), peralte_aligerado(luz_libre(c, dr == "X", cajas, apoyos), lo.cv))
    ed.__dict__["_peraltes_propuestos"] = out
    return out


def modelo_inicial(ed: EdificioDTO, nivel: str) -> ModeloLosasDTO:
    """Paños del nivel a partir de las losas del modelo: sección, dirección y cargas. La carga muerta es la del modelo
    y ya trae el peso propio (el de ETABS o el asignado como carga repartida): la app no suma otro. Una membrana con
    espesor real es una maciza de ese espesor; una delgada, un aligerado convencional con el sentido del modelo y el
    peralte propuesto para su sección (``peraltes_propuestos``), que se cambia en la app. Una losa de una sola pieza
    sobre varias vigas se parte en sus paños."""
    from .etabs.schemas import SECCIONES_LOSA_DEFECTO, SeccionLosaDTO
    from .losas.secciones import PESO_ALIGERADO
    modelo = ModeloLosasDTO(nivel=nivel)
    modelo_avisos: List[str] = []
    secs = {s.nombre: s for s in SECCIONES_LOSA_DEFECTO}
    ejes = _ejes_apoyo(ed, nivel)
    propuestos = peraltes_propuestos(ed)
    for k, lo in enumerate(q for q in ed.losas if q.nivel == nivel and not q.z):
        h = lo.h or lo.espesor
        tipo = lo.tipo or "aligerada"
        if lo.membrana:
            h = propuestos.get(lo.seccion, 0.20)
        elif not lo.tipo:                # sin sección ni modelo de ETABS detrás: el aligerado del peralte más cercano
            h = min(PESO_ALIGERADO, key=lambda c: abs(c / 100 - h)) / 100 if h >= ESPESOR_REAL else 0.20
        nombre = f"{'A' if tipo == 'aligerada' else 'M'}-{round(h * 100, 1):g}"
        if nombre not in secs or (lo.tipo == "aligerada" and (abs(secs[nombre].bw - lo.bw) > 1e-6 or abs(secs[nombre].s - lo.s) > 1e-6
                                                             or abs(secs[nombre].hf - lo.hf) > 1e-6)):
            if nombre in secs:
                nombre = f"{nombre} ({round(lo.bw * 100):g}@{round(lo.s * 100):g})"
            secs[nombre] = SeccionLosaDTO(nombre, tipo, h, lo.hf, lo.bw, lo.s)
        s = secs[nombre]
        pp = SeccionLosa(s.nombre, s.tipo, s.h, s.hf, s.bw, s.s).peso()
        # Con cargas del modelo se respetan tal cual (la viva puede ser nula); sin ninguna, piso terminado y vivienda
        con_cargas = lo.cm > 0 or lo.cv > 0
        partes = partir_en_panos(lo.poligono, ejes)
        for n, pol in enumerate(partes):
            modelo.panos.append(PanoLosaDTO((lo.id or f"L{k + 1}") + (f"-{n + 1}" if len(partes) > 1 else ""), pol, nombre, _direccion_losa(lo, pol if lo.membrana else None),
                                            cm=round(lo.cm, 4) if con_cargas else round(pp + 0.10, 4), cv=round(lo.cv, 4) if con_cargas else 0.20,
                                            liberados=_bordes_sobre(pol, lo.poligono, lo.liberados),
                                            etabs=lo.seccion, Ec=lo.Ec, nu=lo.nu))
        if con_cargas and lo.cm < pp - 1e-6 and not lo.membrana:        # con un peralte propuesto no hay qué comparar
            modelo_avisos.append(f"{lo.id}: la carga muerta del modelo ({lo.cm:.2f} tonf/m²) no alcanza el peso propio de {nombre} ({pp:.2f}): revise que lo incluya")
    modelo.secciones = list(secs.values())
    modelo.avisos = modelo_avisos            # type: ignore[attr-defined]
    return modelo


def losas_iniciales(ed: EdificioDTO, p: Dict[str, Any]) -> Dict[str, Any]:
    m = modelo_inicial(ed, str(p.get("nivel") or ""))
    return {**m.to_dict(), "avisos": getattr(m, "avisos", [])}


def losas_verificar(ed: EdificioDTO, p: Dict[str, Any]) -> Dict[str, Any]:
    return limpiar(verificar(contexto(ed, p)))
