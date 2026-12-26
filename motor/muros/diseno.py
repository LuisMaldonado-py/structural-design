"""Diseño de un muro (pier) según la NTE E.060-2009, con algunos criterios del ACI 318.

- Flexocompresión: D/C biaxial con excentricidad constante sobre la superficie reducida (E.060 9.3.2.2); se informa
  también el D/C a carga axial constante y el diagrama P-M en el plano del momento resultante de cada combinación.
- Corte (11.10 y 21.9.5.3): Vu = Vua·(Mn/Mua), con 1.5 ≤ Mn/Mua ≤ R (mínimo configurable);
  Vc = αc·√f'c·Acv, Vs = ρh·fy·Acv, Vn ≤ 2.6·√f'c·Acv, Ø = 0.85; Acv = t·d con d = 0.8·lm.
- Elementos de borde (21.9.7.4): c ≥ lm / (600·k·δu/hm), δu/hm ≥ 0.005 (k = 1 E.060-2009; k = 1.5 ACI 318-19
  18.10.6.2 y propuesta de actualización de la E.060); c con εc = 0.003 (curva M-φ con Pu). Longitud de confinamiento:
  máx(c − 0.1·lm, c/2); altura: máx(lm, Mu/4Vu). Criterio por esfuerzos 21.9.7.5: σ = Pu/Ag + Mu·y/I ≥ 0.2·f'c.
- Cuantías (11.10.7 y 11.10.10): ρh ≥ 0.0025, ρv ≥ 0.0025 + 0.5(2.5 − hm/lm)(ρh − 0.0025) ≥ 0.0025; s ≤ 3t, 40 cm.
- Refuerzo transversal del borde: Ash ≥ máx(0.3(Ag/Ach − 1), 0.09)·s·bc·f'c/fyt y s ≤ mín(8·db, b, 25) (criterio del
  proyecto, como su hoja de placas); b ≥ 15 cm (E.060 21.9.7.2)
  según E.060 21.9.7.6 y ACI 318 18.10.6.4.

Cargas: P con compresión positiva (tonf), M2 y M3 (tonf·m) y V2, V3 (tonf) en los ejes locales del pier.
"""
from __future__ import annotations

import math
import re
from dataclasses import asdict, dataclass, replace
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from .curvatura import MomentoCurvatura
from .interaccion import SuperficieInteraccion
from .materiales import MaterialesMuro
from .seccion import OpcionesArmado, SeccionMuro, area_barra, diam_barra

_SISMO = re.compile(r"(S[XYDE]|SIS|SDX|SDY|EQ|CS\b|\bE[XY]\b|SPEC|DIN)", re.IGNORECASE)


def columnas_zona(barras: List[Any], p: Any) -> List[float]:
    """Posiciones (cm, a lo largo del paño) de las columnas de barras de una zona de borde, ordenadas."""
    ux, uy = p.dir
    return sorted({round((q.x - p.x1) * ux + (q.y - p.y1) * uy, 1) for q in barras})


def estribos_zona(n_cols: int, n_cerrados: int) -> tuple[List[tuple[int, int]], List[int]]:
    """Regla única de detallado de la zona de borde (la misma que dibuja la app en el modo ARMADO):
    estribos cerrados (índices de columna de inicio y fin) y grapas en las demás columnas.

    1 estribo: de la primera a la última columna. 2 estribos: se traslapan en el tramo central entre dos columnas
    vecinas (ambas ramas sobre barras). Toda columna que no es rama de un estribo lleva una grapa."""
    if n_cols < 2:
        return [], []
    if n_cerrados >= 2 and n_cols >= 4:
        m = (n_cols - 1) // 2
        anillos = [(0, m + 1), (m, n_cols - 1)]
    else:
        anillos = [(0, n_cols - 1)]
    ramas = {i for a in anillos for i in a}
    return anillos, [i for i in range(n_cols) if i not in ramas]


HX_ESPESOR = 35.0   # cm: barras apoyadas a través del espesor del muro (E.060 21.6.4.3; app: piezasMuro.HX_ESPESOR)
TOL_TRASLAPE = 0.5   # cm: tolerancia constructiva del traslape entre estribos (app: piezasMuro.parametrosZona)


def tramos_estribos(n_cols: int, n: int) -> List[tuple[int, int]]:
    """n estribos cerrados encadenados de la primera a la última columna; cada uno se traslapa con el siguiente en un
    vano (comparten dos columnas de barras). Los vanos se reparten por igual."""
    vanos = n_cols + n - 2
    base, resto = divmod(vanos, n)
    out, i = [], 0
    for k in range(n):
        j = min(n_cols - 1, i + base + (1 if k < resto else 0))
        out.append((i, j))
        i = j - 1
    return out


def disposicion_estribos(cols: List[float], n_pedidos: int, largo_max: float, hx_max: float,
                         extra: float = 0.0, traslape_min: float = 0.0, n_grapas: int = 0,
                         validas: Optional[List[bool]] = None) -> tuple[List[tuple[int, int]], List[int]]:
    """Regla única del refuerzo transversal de una zona de borde (la misma dibuja la app, lib/piezasMuro.ts).

    `cols`: posiciones (cm) de las columnas de barras a lo largo de L. Devuelve los estribos cerrados (columnas de
    inicio y fin) y las columnas con grapa:
      1. Estribos cerrados encadenados de la primera a la última columna: cada uno tan largo como se pueda con
         largo ≤ largo_max (largo = cols[j] − cols[i] + extra) y el siguiente empieza lo bastante atrás para traslaparse
         ≥ traslape_min (y al menos un vano). Si se piden más estribos de los que salen, se reparten por igual.
      2. Grapas solo donde hacen falta para que la distancia entre barras apoyadas lateralmente no pase de hx_max
         (ACI 318-19 18.10.6.4(f), E.060 21.6.4.3): desde cada columna apoyada se salta a la más lejana a ≤ hx_max.
         Así toda barra queda apoyada o a menos de 15 cm libres de una apoyada (ACI 25.7.2.3).
      3. Si se piden más grapas (`n_grapas`, para Ash ⊥ L), cada una va en la columna libre que parte por la mitad el
         mayor vano entre columnas apoyadas.
    Solo llevan grapa las columnas `validas` (con barra en las dos caras).
    """
    N = len(cols)
    if N < 2:
        return [], []
    largo = lambda i, j: cols[j] - cols[i] + extra   # noqa: E731
    anillos: List[tuple[int, int]] = []
    i = 0
    while True:
        j = max([k for k in range(i + 1, N) if largo(i, k) <= largo_max + 1e-6] or [i + 1])
        anillos.append((i, j))
        if j >= N - 1:
            break
        atras = [k for k in range(i + 1, j) if cols[j] - cols[k] + extra >= traslape_min - 1e-6]
        i = max(atras) if atras else j - 1 if j - 1 > i else j
    if n_pedidos > len(anillos) and n_pedidos <= max(1, N - 2):
        anillos = tramos_estribos(N, n_pedidos)
    ok = lambda k: validas is None or validas[k]   # noqa: E731
    apoyadas = sorted({i for par in anillos for i in par})
    grapas: List[int] = []
    for a, b in zip(apoyadas, apoyadas[1:]):
        cur = a
        while cols[b] - cols[cur] > hx_max + 1e-6:
            cand = [k for k in range(cur + 1, b) if cols[k] - cols[cur] <= hx_max + 1e-6 and ok(k)]
            if not cand:
                break
            cur = max(cand)
            grapas.append(cur)
    while len(grapas) < n_grapas:
        sop = sorted(set(apoyadas) | set(grapas))
        libres = [k for k in range(N) if k not in sop and ok(k) and sop[0] < k < sop[-1]]
        if not libres:
            break
        # la que deja más lejos a su vecina apoyada más cercana (parte el mayor vano)
        vecina = lambda k: min(cols[k] - cols[max(q for q in sop if q < k)], cols[min(q for q in sop if q > k)] - cols[k])  # noqa: E731
        grapas.append(max(libres, key=lambda k: (round(vecina(k), 1), -k)))
    return anillos, sorted(grapas)


def tramo_crudo(z: Any, sec: SeccionMuro) -> Optional[tuple[float, float]]:
    """Tramo pedido de una zona sobre el eje de su paño (cm), antes de recortarla en los encuentros: en una esquina llega
    a la cara exterior del cuadrado común (app: piezasMuro.tramoCrudo)."""
    p = next((q for q in sec.paneles if q.id == z.panel), None)
    if p is None:
        return None
    s0, s1 = sec.tramo_corte(p)              # concreto continuo: también el cuadrado de un encuentro cara a cara
    lb = max(15.0, min(s1 - s0, z.largo))
    if z.centro is not None:
        c = max(s0 + lb / 2, min(s1 - lb / 2, z.centro))
        return c - lb / 2, c + lb / 2
    return (s0, min(s1, s0 + lb)) if (z.extremo or 0) == 0 else (max(s0, s1 - lb), s1)


def barras_pierna(z: Any, sec: SeccionMuro) -> List[Any]:
    """Barras que abrazan los estribos de una zona: las de borde en su tramo pedido, también las del cuadrado de la
    esquina que quedó para la otra pierna del elemento en L o T (así sus estribos se traslapan en la esquina)."""
    p = next((q for q in sec.paneles if q.id == z.panel), None)
    tr = tramo_crudo(z, sec)
    if p is None or tr is None:
        return [q for q in sec.barras if q.zona == z.id]
    ux, uy = p.dir
    sz = [(q[0] - p.x1) * ux + (q[1] - p.y1) * uy for q in z.poligono] or [tr[0], tr[1]]
    a, b = min(sz), max(sz)                     # tramo recortado (lo que es suyo)
    cand = []
    for q in sec.barras:
        if q.zona in ("malla", "libre"):
            continue
        s_ = (q.x - p.x1) * ux + (q.y - p.y1) * uy
        o_ = -(q.x - p.x1) * uy + (q.y - p.y1) * ux
        if tr[0] - 0.5 <= s_ <= tr[1] + 0.5 and abs(o_) <= p.t / 2 + 0.5:
            cand.append((s_, q))
    # Del cuadrado de la esquina solo la columna más cercana: el estribo de la pierna se traslapa una columna con el de
    # la otra (con todo el cuadrado no se podría cumplir el traslape mínimo en alas delgadas)
    antes = [s_ for s_, _ in cand if s_ < a - 0.5]
    despues = [s_ for s_, _ in cand if s_ > b + 0.5]
    lo = max(antes) - 1.0 if antes else a - 0.5
    hi = min(despues) + 1.0 if despues else b + 0.5
    # y solo sus barras alineadas con las filas propias (si las caras no coinciden, el estribo cierra en sus barras)
    fila = lambda q: -(q.x - p.x1) * uy + (q.y - p.y1) * ux   # noqa: E731
    propias = [q for s_, q in cand if a - 0.5 <= s_ <= b + 0.5]
    if not propias:
        return []
    fs = [fila(q) for q in propias]
    f_min, f_max = min(fs), max(fs)

    def caras(lado: Any) -> List[Any]:
        # La columna de la esquina solo entra si tiene barra en las dos caras de la pierna
        e = [q for s_, q in cand if lo <= s_ <= hi and lado(s_) and any(abs(f - fila(q)) < 1.5 for f in fs)]
        ok = any(abs(fila(q) - f_min) < 1.5 for q in e) and any(abs(fila(q) - f_max) < 1.5 for q in e)
        return e if ok else []
    return propias + caras(lambda s_: s_ < a - 0.5) + caras(lambda s_: s_ > b + 0.5)


def columnas_con_dos_caras(barras: List[Any], p: Any, cols: List[float]) -> List[bool]:
    """Por columna de barras: si tiene barra en las dos caras del espesor (solo ahí cabe una grapa; app: piezasDeZona)."""
    ux, uy = p.dir
    pos = [((q.x - p.x1) * ux + (q.y - p.y1) * uy, -(q.x - p.x1) * uy + (q.y - p.y1) * ux) for q in barras]
    return [sum(1 for s_, _ in pos if abs(s_ - c) < 0.06) >= 2 for c in cols]


def filas_medias(barras: List[Any], p: Any, cols: List[float], filas: List[float]) -> List[set]:
    """Por columna de barras: las filas intermedias del espesor (no las caras) en que tiene barra."""
    ux, uy = p.dir
    pos = [((q.x - p.x1) * ux + (q.y - p.y1) * uy, -(q.x - p.x1) * uy + (q.y - p.y1) * ux) for q in barras]
    medias = [f for f in filas[1:-1]]
    return [{f for f in medias if any(abs(s_ - c) < 0.06 and abs(o_ - f) < 1.0 for s_, o_ in pos)} for c in cols]


def filas_zona(barras: List[Any], p: Any) -> List[float]:
    """Posiciones (cm, en el espesor del paño) de las filas de barras de una zona de borde, ordenadas."""
    ux, uy = p.dir
    return sorted({round(-(q.x - p.x1) * uy + (q.y - p.y1) * ux, 1) for q in barras})


RHO_V_CONFINAR = 0.01        # E.060 11.10.9 y 21.9.4.4: sobre esta cuantía la malla vertical se confina con grapas
D_GRAPA_ALMA = '3/8"'        # grapa del alma (criterio fijo)


def s_grapas_alma(p: Any) -> float:
    """s (cm) de las grapas del alma, como los estribos de columnas (7.10.5.2): ≤ 16 db vertical, 48 de y el espesor,
    al múltiplo inferior de 2.5 cm."""
    s = min(16.0 * diam_barra(p.d_malla_v), 48.0 * diam_barra(D_GRAPA_ALMA), p.t)
    return math.floor(s / 2.5 + 1e-9) * 2.5


def _check(nombre: str, valor: float, limite: float, mayor: bool = False) -> Dict[str, Any]:
    """Fila de verificación: valor ≤ límite (o ≥ si ``mayor``)."""
    ok = valor >= limite - 1e-6 if mayor else valor <= limite + 1e-6
    return {"nombre": nombre, "valor": round(valor, 2), "limite": round(limite, 2), "cond": "≥" if mayor else "≤", "cumple": ok}


@dataclass
class CargaMuro:
    combo: str
    P: float            # tonf, compresión +
    M2: float = 0.0
    M3: float = 0.0
    V2: float = 0.0
    V3: float = 0.0
    ubicacion: str = "Bottom"
    sismica: Optional[bool] = None
    direccion: Optional[str] = None     # "X" o "Y": sismo de la combinación (None: gravedad o carga escrita a mano)
    P_cm: Optional[float] = None        # tonf, carga muerta del piso (compresión +): Nu = 0.9·CM del corte por fricción
    z_base: Optional[float] = None      # m, base de su piso sobre la base del muro (None o 0: la sección crítica)

    @property
    def es_sismica(self) -> bool:
        """Las combinaciones del modelo llevan su sismo y su dirección (muros_engine.combinar_casos) y las escritas, la
        marca de la tabla. El nombre solo se mira en cargas guardadas por versiones anteriores, que no traen la marca."""
        if self.sismica is not None:
            return bool(self.sismica)
        return self.direccion is not None or bool(_SISMO.search(self.combo))


@dataclass
class OpcionesDisenoMuro:
    hm: float = 15.0                 # m, altura total del muro sobre la sección crítica
    hu: float | None = None          # m, altura del piso entre apoyos laterales (espesor mínimo, 21.9.3.2)
    delta_u: float | None = None     # m, desplazamiento inelástico del tope (None: δu/hm = 0.005)
    # δu por dirección del sismo (m) escrito por el usuario: manda sobre el de ETABS
    delta_u_x: float | None = None
    delta_u_y: float | None = None
    # Desplazamiento elástico del tope del muro con el sismo reducido (m), leído de ETABS: δu = desp × 0.75R (regular) o
    # × 0.85R (irregular), con el R de la dirección (E.030 art. 31: desplazamientos laterales)
    desp_x: float | None = None
    desp_y: float | None = None
    irregular: bool = False
    R: float = 6.0                   # tope de Mn/Mua (E.060 21.9.5.3)
    R_x: float | None = None         # R de cada dirección (sistema del proyecto); sin dato, R
    R_y: float | None = None
    # Amplificación del corte (21.9.5.3): χ = Mn/Mua de cada combinación en la base, el mismo en toda la altura crítica
    # h = máx(lm, Mu/4Vu, dos primeros pisos); por encima no se amplifica. Los pisos altos reciben de la base su χ y h.
    h_dos_pisos: float | None = None                     # m, altura de los dos primeros pisos del muro
    chi_base: Optional[Dict[str, Dict[str, float]]] = None   # {eje: {combinación: χ}} de la base
    h_critica: Optional[Dict[str, float]] = None             # {eje: h (m)} de la base
    amplificacion_min: float = 1.5   # mínimo de Mn/Mua (1.0 = sin mínimo)
    phi_corte: float = 0.85
    # Refuerzo horizontal del alma: cada paño usa su malla (d_malla_h, s_malla_h). Si se dan, estos dos valores la
    # reemplazan en TODOS los paños
    d_horizontal: Optional[str] = None
    s_horizontal: Optional[float] = None  # cm
    d_estribo: str = '3/8"'          # transversal del borde (informativo)
    rec_libre: float = 2.5
    factor_db: float = 8.0           # s ≤ factor·db (E.060: 10; ACI: 6)
    # Factor sobre δu/hm en el límite de c de los bordes: 1.0 = E.060-2009 21.9.7.4; 1.5 = ACI 318-19 18.10.6.2(a)
    # (criterio de la propuesta de actualización de la E.060). El mínimo 0.005 se aplica antes del factor.
    factor_desplazamiento: float = 1.0
    # Método de esfuerzos (21.9.7.5) con el σu que el usuario lee de un modelo con el muro discretizado: bordes si
    # σu ≥ 0.2·f'c (se descontinúan donde σ < 0.15·f'c). Sin marcar rige el de desplazamientos (21.9.7.4).
    esfuerzo_manual: bool = False
    # 21.9.7.4 solo vale para muros continuos desde la base; los demás (p. ej. sobre una viga de transferencia) se revisan
    # por esfuerzos (21.9.7.5) con el σu de ETABS escrito por el usuario o, sin él, el σ de la sección bruta del motor
    continuo_desde_base: bool = True
    sigma_manual: Optional[float] = None    # kgf/cm², compresión máxima en la fibra extrema (fuerzas amplificadas)
    # Del modelo: vigas que llegan perpendiculares a un paño (muros_engine.vigas_perpendiculares), 21.9.3.5
    vigas_perpendiculares: Optional[List[Dict[str, Any]]] = None


def verificar_transversal(z: Any, sec: SeccionMuro, mat: MaterialesMuro, factor_db: float = 8.0,
                          d_estribo: str = '3/8"', rec_libre: float = 2.5, rho_h: float = 0.0,
                          requerido: bool = True) -> Dict[str, Any]:
    """Verifica el refuerzo transversal COLOCADO en cada zona de borde (E.060 21.9.7.6, ACI 318 18.10.6.4).

    Lo colocado sigue disposicion_estribos (estribos encadenados de largo ≤ 2 veces su ancho y grapas donde hacen
    falta para hx) y, si la zona tiene una fila media de barras y sus caras quedan a más de 35 cm, una grapa a lo largo
    por estribo que apoya esa fila. Con s = s_estribo:
      - Ash ⊥ L (ramas paralelas a b: 2 por estribo + grapas) ≥ k·s·bc_L
      - Ash ⊥ b (ramas paralelas a L: 2 + grapas a lo largo)   ≥ k·s·bc_b,   k = máx(0.3(Ag/Ach − 1), 0.09)·f'c/fy
      - s ≤ mín(factor·db, b, 25) (criterio del proyecto: 8·db) y b ≥ 15 cm (E.060 21.9.7.2)
      - hx ≤ mín(35, 2b/3); largo del estribo ≤ 2 veces su ancho; traslape ≥ mín(15, 2b/3)
      - corte: en el núcleo del borde los estribos hacen de refuerzo horizontal, Av ∥ L / s ≥ ρh·b con ρh la cuantía
        horizontal que exige el corte del paño (``rho_h``, E.060 11.10.10.1, ACI 318 R18.10.6.4)
      - estribo ≥ 8 mm (barras ≤ 5/8"), 3/8" (≤ 1") o 1/2" (E.060 7.10.5.1, 21.9.7.6 d)
    Si el muro no requiere bordes (``requerido`` falso), la zona es refuerzo vertical concentrado y basta 21.9.7.7 a:
    s ≤ mín(16·db, 48·de, menor dimensión, 25 cm) y hx ≤ 35 cm (7.10.5.2, 21.6.4.3).
    """
    fc, fy = mat.concreto.fc, mat.acero.fy
    p = next((q for q in sec.paneles if q.id == z.panel), None)
    b_zona = barras_pierna(z, sec)
    db = min((diam_barra(q.d) for q in b_zona), default=diam_barra(z.d))
    d_est = z.d_estribo or d_estribo
    de, Ab_est = diam_barra(d_est), area_barra(d_est)
    b = z.espesor
    # Largo real de la zona (recortada en los encuentros): su extensión a lo largo del paño
    if p is not None and len(z.poligono) >= 3:
        ux_, uy_ = p.dir
        ss_ = [(q[0] - p.x1) * ux_ + (q[1] - p.y1) * uy_ for q in z.poligono]
        L = max(ss_) - min(ss_)
    else:
        L = z.largo
    r = z.rec_libre or rec_libre
    bc_b, bc_L = max(b - 2 * r, 1.0), max(L - 2 * r, 1.0)
    Ag, Ach = b * L, max(bc_b * bc_L, 1e-6)
    k = max(0.3 * (Ag / Ach - 1.0), 0.09) * fc / fy
    s = float(z.s_estribo)
    hx_max = min(35.0, 2.0 * b / 3.0)
    ancho = bc_b - de
    cols = columnas_zona(b_zona, p) if p else []
    validas = columnas_con_dos_caras(b_zona, p, cols) if p else []
    # Traslape mínimo de estribos: mín(15, 2b/3) con 0.5 cm de tolerancia constructiva
    tras_min = min(15.0, 2.0 * b / 3.0) - TOL_TRASLAPE
    anillos, grapas = disposicion_estribos(cols, z.n_estribos_cerrados, 2.0 * ancho, hx_max, db + de, tras_min,
                                           int(getattr(z, "n_grapas", 0) or 0), validas)
    grapas = [i for i in grapas if i not in set(getattr(z, "grapas_omitidas", None) or [])]   # grapas quitadas a mano
    apoyadas = sorted({i for par in anillos for i in par} | set(grapas))
    hx = max((cols[j] - cols[i] for i, j in zip(apoyadas, apoyadas[1:])), default=bc_L)
    # En el espesor (E.060 21.6.4.3): las caras apoyadas por las ramas de los estribos a ≤ 35 cm; solo si quedan más
    # lejos, una grapa a lo largo por estribo une las barras medias de sus dos columnas extremas (app: piezasDeZona).
    # Así el armado va en las caras y no hay armado interior en espesores habituales
    filas = filas_zona(b_zona, p) if p else []
    n_gl = 0
    hx_b = 0.0
    if len(filas) >= 2:
        hx_b = filas[-1] - filas[0]
        if len(filas) > 2 and hx_b > HX_ESPESOR + 1e-6:
            medias = filas_medias(b_zona, p, cols, filas)
            n_gl = sum(1 for i, j in anillos if medias[i] & medias[j])
            if n_gl == len(anillos):
                hx_b = float(np.max(np.diff(filas)))
    hx_o = max(hx, hx_b)
    s_o = max(10.0, min(15.0, 10.0 + (35.0 - hx_o) / 3.0))   # informativo (ACI 18.7.5.3): no rige
    s_max = min(factor_db * db, b, 25.0)
    ramas_b = 2 * len(anillos) + len(grapas)          # paralelas a b: resisten ⊥ a L
    ramas_L = 2 + (1 if n_gl == len(anillos) and n_gl else 0)   # paralelas a L en cualquier corte: resisten ⊥ a b
    area_b, area_L = ramas_b * Ab_est, ramas_L * Ab_est
    # Piezas dibujadas a mano: un estribo suma 2 ramas en cada dirección; una grapa, 1 rama a lo largo de la recta
    # que une sus dos barras (paralela a b si las barras están a distinta profundidad, paralela a L si no)
    n_extra_E = n_extra_G = 0
    if p is not None:
        ux, uy = p.dir
        for ex in getattr(z, "extras", None) or []:
            a_e = ex.get("a") or [0.0, 0.0]
            b_e = ex.get("b") or [0.0, 0.0]
            Ab_e = area_barra(ex.get("d") or d_est)
            if ex.get("tipo") == "E":
                n_extra_E += 1
                ramas_b += 2
                ramas_L += 2
                area_b += 2 * Ab_e
                area_L += 2 * Ab_e
            else:
                n_extra_G += 1
                dx, dy = b_e[0] - a_e[0], b_e[1] - a_e[1]
                d_L = abs(dx * ux + dy * uy)
                d_b = abs(-dx * uy + dy * ux)
                if d_b >= d_L:
                    ramas_b += 1
                    area_b += Ab_e
                else:
                    ramas_L += 1
                    area_L += Ab_e
    Ash_b, Ash_L = k * s * bc_L, k * s * bc_b
    # Largo del estribo más largo (entre ramas extremas, al eje del estribo) frente a su ancho
    largo = max((cols[j] - cols[i] for i, j in anillos), default=bc_L) + db + de
    traslapes = [cols[a[1]] - cols[c[0]] + db + de for a, c in zip(anillos, anillos[1:])]
    traslape = min(traslapes) if traslapes else None
    traslape_min = tras_min
    # Peso por metro de altura (kg/m): estribos (perímetro), grapas (ancho) y grapas a lo largo, con 12·de de ganchos
    largo_barra = (sum(2 * (cols[j] - cols[i] + db + de + ancho) for i, j in anillos) + len(grapas) * ancho
                   + n_gl * (largo - db - de) + 12 * de * (len(anillos) + len(grapas) + n_gl))
    kg_m = largo_barra / 100.0 * Ab_est * 0.785 * 100.0 / s
    db_max = max((diam_barra(q.d) for q in b_zona), default=diam_barra(z.d))
    de_min = 0.8 if db_max <= 1.6 else 0.95 if db_max <= 2.6 else 1.27
    c_estribo = _check("Ø estribo (cm)", de, de_min, mayor=True)
    if not requerido:
        s_max = min(16.0 * db, 48.0 * de, b, L, 25.0)
        checks = [
            _check("s ≤ 16·db", s, 16.0 * db),
            _check("s ≤ 48·de", s, 48.0 * de),
            _check("s ≤ menor dimensión", s, min(b, L)),
            _check("s ≤ 25", s, 25.0),
            _check("hx", hx, 35.0),
            c_estribo,
        ]
    else:
        checks = [
            _check(f"s ≤ {factor_db:g}·db", s, factor_db * db),
            _check("s ≤ b", s, b),
            _check("s ≤ 25", s, 25.0),
            _check("b ≥ 15 (cm)", b, 15.0, mayor=True),
            _check("hx", hx, hx_max),
            _check("hx en el espesor", hx_b, HX_ESPESOR),
            _check("Ash ⊥ L (cm²)", area_b, Ash_b, mayor=True),
            _check("Ash ⊥ b (cm²)", area_L, Ash_L, mayor=True),
            _check("largo / ancho del estribo", largo / max(ancho, 1.0), 2.0),
            c_estribo,
        ]
    if traslape is not None:
        checks.append(_check("traslape de estribos", traslape, traslape_min, mayor=True))
    if rho_h > 0:
        checks.append(_check("Av ∥ L / s corte (cm²/m)", 100.0 * area_L / s, 100.0 * rho_h * b, mayor=True))
    return {
        "zona": z.id, "b": b, "L": round(L, 1), "estribo": d_est, "s_prov": round(s, 1),
        "s": max(5.0, math.floor(s_max / 2.5) * 2.5), "s_max": round(s_max, 1), "s_b3": round(b / 3.0, 1),
        "s_o": round(s_o, 1), "hx": round(hx, 1), "hx_max": round(hx_max if requerido else 35.0, 1), "requerido": requerido,
        "ramas_b": ramas_b, "ramas_L": ramas_L, "Ash_b": round(Ash_b, 2), "Ash_L": round(Ash_L, 2),
        "n_estribos_cerrados": len(anillos), "grapas": len(grapas) + n_gl, "grapas_L": n_gl,
        "estribos_extra": n_extra_E, "grapas_extra": n_extra_G,
        "l_pata": round(largo, 1), "l_pata_max": round(2.0 * ancho, 1), "rho_h": round(rho_h, 5), "kg_m": round(kg_m, 2),
        "checks": checks, "cumple": all(c["cumple"] for c in checks),
    }


def proponer_estribos(sec: SeccionMuro, mat: MaterialesMuro, factor_db: float = 8.0,
                      rho_h: Optional[Dict[str, float]] = None) -> SeccionMuro:
    """Estribos y grapas de cada zona de borde: de lo que cumple verificar_transversal (estribo Ø3/8" o Ø1/2",
    s = 15, 12.5, 10 o 7.5 cm y grapas añadidas por Ash ⊥ L), lo más liviano en kg por metro de altura; a igual peso, la
    mayor s. Con barras mayores que Ø1", estribo Ø1/2" (E.060 7.10.5.1). `rho_h`: cuantía horizontal que exige el corte
    en cada paño (DisenoMuro.rho_h_requerido). Si nada cumple, s = 5 cm y, si aún falla, lo más cercano; la verificación
    lo informa."""
    rho_h = rho_h or {}
    for z in sec.zonas:
        r = rho_h.get(z.panel, 0.0)
        db_max = max((diam_barra(q.d) for q in barras_pierna(z, sec)), default=diam_barra(z.d))
        ds = ('3/8"', '1/2"') if db_max <= 2.6 else ('1/2"',)
        z.n_estribos_cerrados, z.grapas_omitidas = 1, []

        def buscar(separaciones: tuple) -> Optional[tuple]:
            mejor = None
            for d in ds:
                for s_ in separaciones:
                    for g in range(0, 13):
                        z.d_estribo, z.s_estribo, z.n_grapas = d, s_, g
                        v = verificar_transversal(z, sec, mat, factor_db, rho_h=r)
                        if v["grapas"] - v["grapas_L"] < g:
                            break                      # ya no caben más grapas
                        if v["cumple"]:
                            clave = (v["kg_m"], -s_)
                            if mejor is None or clave < mejor[0]:
                                mejor = (clave, d, s_, g)
                            break                      # con más grapas solo pesa más
            return mejor
        mejor = buscar((15.0, 12.5, 10.0, 7.5)) or buscar((5.0,))
        if mejor:
            _, z.d_estribo, z.s_estribo, z.n_grapas = mejor
        else:
            z.d_estribo, z.n_grapas = ds[-1], 12
            z.s_estribo = max(5.0, math.floor(verificar_transversal(z, sec, mat, factor_db, rho_h=r)["s_max"] / 2.5) * 2.5)
            z.n_grapas = verificar_transversal(z, sec, mat, factor_db, rho_h=r)["grapas"]
    return sec


class DisenoMuro:
    def __init__(self, sec: SeccionMuro, mat: MaterialesMuro, cargas: List[CargaMuro],
                 op: OpcionesDisenoMuro | None = None) -> None:
        self.sec, self.mat, self.cargas = sec, mat, cargas
        self.op = op or OpcionesDisenoMuro()
        self.sup = SuperficieInteraccion(sec, mat)
        self.mc = MomentoCurvatura(sec, mat)
        self._ejes: Dict[Tuple[float, float], Optional[Dict[str, float]]] = {}   # c por (P, θ): se repite entre planos

    # ---------------------------------------------------------- geometría
    def _paneles_dir(self, eje: str) -> List[Any]:
        """Paños paralelos al eje local (2 → x, 3 → y), respetando p.eje_corte si fue asignado manualmente."""
        out = []
        for p in self.sec.paneles:
            ec = getattr(p, "eje_corte", "auto")
            if ec == "ninguno":
                continue
            if ec in ("2", "3"):
                if ec == eje:
                    out.append(p)
                continue
            ux, uy = p.dir
            if (eje == "2" and abs(ux) > 0.9) or (eje == "3" and abs(uy) > 0.9):
                out.append(p)
        return out

    def _direccion(self, eje: str) -> str:
        """Dirección global del sismo que flexiona la sección según el eje local 2 o 3 (por el ángulo del pier)."""
        a = math.radians(self.sec.angulo + (0.0 if eje == "2" else 90.0))
        return "X" if abs(math.cos(a)) >= abs(math.sin(a)) else "Y"

    def _cargas_eje(self, eje: str) -> List[CargaMuro]:
        """Combinaciones que se verifican en el eje: las de gravedad y las del sismo de su dirección (como P-M de
        columnas). Las cargas sin dirección (escritas a mano o de ejemplo) entran en los dos ejes."""
        d = self._direccion(eje)
        return [c for c in self.cargas if c.direccion in (None, d)]

    def delta_u(self, direccion: Optional[str]) -> Tuple[Optional[float], str]:
        """δu (m) del tope del muro en la dirección y su origen: «manual» (escrito), «ETABS» (desplazamiento elástico del
        sismo reducido × 0.75R o 0.85R) o «mínimo» (sin dato: se usa δu/hm = 0.005, es decir 0.005·hm)."""
        manual = {"X": self.op.delta_u_x, "Y": self.op.delta_u_y}.get(direccion or "") or self.op.delta_u
        if manual:
            return float(manual), "manual"
        desp = {"X": self.op.desp_x, "Y": self.op.desp_y}.get(direccion or "")
        if desp:
            return float(desp) * (0.85 if self.op.irregular else 0.75) * self._R(direccion), "ETABS"
        return None, "mínimo"

    def _eta(self, direccion: Optional[str]) -> float:
        """δu/hm de la dirección, no menor que 0.005 (E.060 21.9.7.4 a)."""
        du, _ = self.delta_u(direccion)
        return max((du / self.op.hm) if du else 0.005, 0.005)

    def _R(self, direccion: Optional[str]) -> float:
        return float({"X": self.op.R_x, "Y": self.op.R_y}.get(direccion or "") or self.op.R)

    def _lm(self, eje: str) -> float:
        xmin, ymin, xmax, ymax = self.sec.limites()
        return (xmax - xmin) if eje == "2" else (ymax - ymin)

    def _malla_h_panel(self, p: Any) -> tuple[str, float, int]:
        """(diámetro, espaciamiento, cortinas) del refuerzo horizontal en el paño p: el suyo, salvo que las opciones
        fijen uno para todos los paños."""
        return self.op.d_horizontal or p.d_malla_h, float(self.op.s_horizontal or p.s_malla_h), int(p.cortinas)

    # ------------------------------------------------------------- flexión
    def flexocompresion(self) -> Dict[str, Any]:
        filas = []
        for c in self.cargas:
            dc = self.sup.dc(c.P, c.M2, c.M3, "reducido")
            # Método radial (como ETABS): la capacidad está en el mismo rayo de la demanda, a 1/dc de ella
            cap = (lambda v: round(v / dc, 3)) if 0.0 < dc < math.inf else (lambda v: None)
            # Carga axial constante: capacidad en la dirección del momento resultante a la misma Pu
            dc_p, md = self.sup.dc_carga_constante(c.P, c.M2, c.M3, "reducido")
            psi = self.sup.angulo_momento(c.M2, c.M3)
            filas.append({"combo": c.combo, "ubicacion": c.ubicacion, "P": c.P, "M2": c.M2, "M3": c.M3,
                          "dc": round(dc, 3), "phiPn": cap(c.P), "phiM2": cap(c.M2), "phiM3": cap(c.M3),
                          "psi": round(psi, 2), "MR": round(math.hypot(c.M2, c.M3), 3),
                          "dc_p": round(dc_p, 3), "phiMn_P": round(md, 3),
                          "plano": {"nominal": self.sup.diagrama_plano(psi, "nominal"),
                                    "reducido": self.sup.diagrama_plano(psi, "reducido")}})
        dc_max = max((f["dc"] for f in filas), default=0.0)
        return {"filas": filas, "dc": dc_max, "cumple": dc_max <= 1.0}

    # --------------------------------------------------------------- corte
    def corte(self) -> Dict[str, Any]:
        fc, fy = self.mat.concreto.fc, self.mat.acero.fy
        hm = self.op.hm * 100.0
        out: Dict[str, Any] = {}
        for eje, comp_v, comp_m in (("2", "V2", "M3"), ("3", "V3", "M2")):
            pans = self._paneles_dir(eje)
            if not pans:
                continue
            lm = self._lm(eje)
            filas_p = []
            Vc = Vs = Vmax = 0.0
            for p in pans:
                d_h, s_h, cort_h = self._malla_h_panel(p)
                Ab = area_barra(d_h)
                # Longitud resistente: todo el concreto continuo en la dirección del paño, encuentros incluidos
                s_ini, s_fin = self.sec.tramo_corte(p)
                lw = max(s_fin - s_ini, p.largo)
                d = 0.8 * lw
                acv = p.t * d
                # αc con la longitud total del muro (11.10.5): un muro partido en paños alineados no es más bajo
                lm_p = max(lw, self.sec.largo_muro(p))
                r = hm / lm_p if lm_p > 0 else 99.0
                ac = 0.80 if r <= 1.5 else (0.53 if r >= 2.0 else 0.80 - 0.54 * (r - 1.5))
                rho_h = cort_h * Ab / (p.t * s_h) if (p.t * s_h) > 0 else 0.0
                vc_p = ac * math.sqrt(fc) * acv
                vs_p = rho_h * fy * acv
                vmax_p = 2.6 * math.sqrt(fc) * acv
                vn_p = min(vc_p + vs_p, vmax_p)
                phivn_p = self.op.phi_corte * vn_p / 1000.0
                Vc += vc_p
                Vs += vs_p
                Vmax += vmax_p
                filas_p.append({
                    "panel": p.id, "lw": round(lw, 1), "lm": round(lm_p, 1), "t": p.t, "d": round(d, 1), "alfa_c": round(ac, 3),
                    "s_ini": round(s_ini, 2), "s_fin": round(s_fin, 2),
                    "rho_h": round(rho_h, 5), "Vc": round(vc_p / 1000.0, 2), "Vs": round(vs_p / 1000.0, 2),
                    "phiVn": round(phivn_p, 2),
                })
            Vn = min(Vc + Vs, Vmax)
            phiVn = self.op.phi_corte * Vn / 1000.0
            filas = []
            ag = self.sec.area
            R_eje = self._R(self._direccion(eje))
            # Tope de Mn/Mua: R/2 (criterio de la propuesta de la norma) y el mínimo del proyecto (1.5)
            tope = R_eje / 2.0
            cargas_eje = self._cargas_eje(eje)
            base = [c for c in cargas_eje if not c.z_base]
            chi: Dict[str, float] = dict((self.op.chi_base or {}).get(eje, {}))
            mn_base: Dict[str, Any] = {}
            for c in base:
                Mua = getattr(c, comp_m)
                if not c.es_sismica or abs(Mua) <= 1e-6:
                    continue
                m2, m3 = (0.0, Mua) if comp_m == "M3" else (Mua, 0.0)
                psi = self.sup.angulo_momento(m2, m3)
                # Mn en la curva nominal del eje, a la Pu de la combinación y del lado del signo de Mua
                inter = self.sup.interseccion(c.P, psi, "nominal")
                Mn = inter["M"] if inter else self.sup.momento_capacidad(c.P, m2, m3, "nominal")
                prob = self.sup.interseccion(c.P, psi, "probable")
                mn_base[c.combo] = (Mn, inter, prob)
                chi[c.combo] = max(chi.get(c.combo, 0.0), Mn / abs(Mua))
            # Altura crítica: máx(lm, Mu/4Vu de la base, dos primeros pisos)
            mu4v = max((abs(getattr(c, comp_m)) / (4.0 * abs(getattr(c, comp_v))) for c in base
                        if c.es_sismica and abs(getattr(c, comp_v)) > 1e-6), default=0.0)
            h_cr = (self.op.h_critica or {}).get(eje) or max(lm / 100.0, mu4v, self.op.h_dos_pisos or 0.0)
            chi_max = max(chi.values(), default=None)
            for c in cargas_eje:
                # 11.10.6: con tracción axial (P < 0), Vc × (1 − Nu/(35·Ag)) ≥ 0, Nu/Ag en kgf/cm²
                f_t = max(0.0, 1.0 - (-c.P * 1000.0) / (35.0 * ag)) if c.P < 0 and ag > 0 else 1.0
                phiVn_c = self.op.phi_corte * min(Vc * f_t + Vs, Vmax) / 1000.0 if f_t < 1.0 else phiVn
                Vua = abs(getattr(c, comp_v))
                Mua = getattr(c, comp_m)
                fac = 1.0
                Mn = None
                inter = prob = None
                x = None
                dentro = (c.z_base or 0.0) < h_cr - 1e-6
                if c.es_sismica and dentro:
                    # χ de la base para la misma combinación (o el mayor de la base si no está), nunca uno propio del piso
                    x = chi.get(c.combo, chi_max)
                    if not c.z_base and c.combo in mn_base:
                        Mn, inter, prob = mn_base[c.combo]
                    if x is not None:
                        fac = min(max(x, self.op.amplificacion_min), tope)
                Vu = Vua * fac
                filas.append({"combo": c.combo, "ubicacion": c.ubicacion, "P": c.P, "P_cm": c.P_cm, "Vua": round(Vua, 3),
                              "Mua": round(Mua, 3), "Mn": round(Mn, 2) if Mn is not None else None,
                              "chi": round(x, 3) if x is not None else None, "en_h_critica": dentro,
                              "interseccion": inter, "Mpr": prob["M"] if prob else None, "factor": round(fac, 3),
                              "Vu": round(Vu, 3), "fac_traccion": round(f_t, 3), "Vc": round(Vc * f_t / 1000.0, 2),
                              "phiVn": round(phiVn_c, 2), "dc": round(Vu / phiVn_c, 3) if phiVn_c > 0 else math.inf})
            dc = max((f["dc"] for f in filas), default=0.0)
            gob = max(range(len(filas)), key=lambda i: filas[i]["dc"]) if filas else None
            out[eje] = {"lm": round(lm, 1), "direccion": self._direccion(eje), "R": R_eje, "tope": tope,
                        "h_critica": round(h_cr, 3), "chi": {k: round(v, 4) for k, v in chi.items()}, "paneles": filas_p, "gobernante": gob, "Vc": round(Vc / 1000, 2), "Vs": round(Vs / 1000, 2),
                        "Vn_max": round(Vmax / 1000, 2), "phiVn": round(phiVn, 2), "filas": filas, "dc": dc,
                        "cumple": dc <= 1.0}
        return out

    def corte_fuera_plano(self) -> Dict[str, Any]:
        """Corte perpendicular al plano (E.060 11.10.1 → 11.12.1.1, como losa): en el eje local sin paños paralelos (V3
        de una placa rectangular) todos los paños lo resisten fuera de su plano con ϕVc = ϕ·0.53√f'c·b·d, b = largo del
        paño y d = t − recubrimiento − barra horizontal exterior − db/2 (t/2 con una cortina). Sin amplificar."""
        fc = self.mat.concreto.fc
        out: Dict[str, Any] = {}
        for eje, comp_v in (("2", "V2"), ("3", "V3")):
            if self._paneles_dir(eje):
                continue
            pans = [p for p in self.sec.paneles if getattr(p, "eje_corte", "auto") != "ninguno"]
            if not pans:
                continue
            filas_p, vc = [], 0.0
            for p in pans:
                exterior = diam_barra(p.d_malla_h) if getattr(p, "armado_h", "exterior") == "exterior" else 0.0
                d = p.t / 2.0 if p.cortinas < 2 else p.t - OpcionesArmado.rec_libre - exterior - diam_barra(p.d_malla_v) / 2.0
                vc_p = 0.53 * math.sqrt(fc) * p.largo * d
                vc += vc_p
                filas_p.append({"panel": p.id, "b": round(p.largo, 1), "d": round(d, 2),
                                "phiVc": round(self.op.phi_corte * vc_p / 1000.0, 2)})
            phi_vc = self.op.phi_corte * vc / 1000.0
            filas = [{"combo": c.combo, "ubicacion": c.ubicacion, "Vu": round(abs(getattr(c, comp_v)), 3),
                      "dc": round(abs(getattr(c, comp_v)) / phi_vc, 3) if phi_vc > 0 else math.inf}
                     for c in self._cargas_eje(eje)]
            dc = max((f["dc"] for f in filas), default=0.0)
            out[eje] = {"paneles": filas_p, "phiVc": round(phi_vc, 2), "filas": filas, "dc": dc, "cumple": dc <= 1.0,
                        "gobernante": max(range(len(filas)), key=lambda i: filas[i]["dc"]) if filas else None}
        return out

    def zona_bajo_vigas(self) -> List[Dict[str, Any]]:
        """E.060 21.9.3.5: la zona del paño bajo una viga perpendicular se diseña como columna para el momento que la viga
        le transmite. Ancho efectivo b + 2t a cada lado (dentro del paño); resiste la malla vertical que cae en él, en la
        cara menos armada (el momento cambia de signo), con d a esa capa; sin la carga axial (del lado seguro) ni A's."""
        fc, fy = self.mat.concreto.fc, self.mat.acero.fy
        out: List[Dict[str, Any]] = []
        for v in self.op.vigas_perpendiculares or []:
            p = next((q for q in self.sec.paneles if q.id == v.get("panel")), None)
            if p is None:
                continue
            s, b = float(v.get("s", 0.0)), float(v.get("b", 0.0))
            a0, a1 = max(0.0, s - b / 2.0 - 2.0 * p.t), min(p.largo, s + b / 2.0 + 2.0 * p.t)
            dx, dy = p.dir
            caras: Dict[int, List[Tuple[float, float]]] = {1: [], -1: []}
            for br in self.sec.barras:
                u = (br.x - p.x1) * dx + (br.y - p.y1) * dy
                w = -(br.x - p.x1) * dy + (br.y - p.y1) * dx
                if a0 - 1e-6 <= u <= a1 + 1e-6 and 1e-6 < abs(w) <= p.t / 2.0:
                    caras[1 if w > 0 else -1].append((br.area, abs(w)))
            cara = min(caras.values(), key=lambda c: sum(a for a, _ in c))
            As = sum(a for a, _ in cara)
            d = p.t / 2.0 + (sum(a * w for a, w in cara) / As if As > 0 else 0.0)
            bef = a1 - a0
            a_blq = As * fy / (0.85 * fc * bef) if bef > 0 else 0.0
            phiMn = 0.9 * As * fy * (d - a_blq / 2.0) / 1.0e5 if As > 0 else 0.0
            Mu = abs(float(v.get("Mu", 0.0)))
            dc = Mu / phiMn if phiMn > 0 else (0.0 if Mu < 1e-6 else math.inf)
            out.append({"viga": v.get("viga", ""), "panel": p.id, "b": b, "b_ef": round(bef, 1), "As": round(As, 2),
                        "d": round(d, 1), "Mu": round(Mu, 3), "phiMn": round(phiMn, 3), "dc": round(dc, 3), "cumple": dc <= 1.0})
        return out

    # ------------------------------------------------------------- bordes
    def _lb_actual_en_direccion(self, theta: float) -> float:
        """Longitud actual de zona de borde (cm) en el extremo comprimido para el ángulo theta."""
        th = math.radians(theta)
        ux, uy = math.cos(th), math.sin(th)
        best = 0.0
        pts = [pt for pg in self.sec.poligonos for pt in pg]
        if not pts:
            return 0.0
        ext = max(pt[0] * ux + pt[1] * uy for pt in pts)
        for z in self.sec.zonas:
            if not z.poligono:
                continue
            zext = max(pt[0] * ux + pt[1] * uy for pt in z.poligono)
            if abs(zext - ext) <= max(z.espesor, 5.0):
                best = max(best, z.largo)
        return round(best, 1)

    def _eje_neutro(self, P: float, theta: float) -> Optional[Dict[str, float]]:
        """c = 0.003/φ y εs con εc = 0.003, leídos de la curva M-φ como en el Section Designer de SAP2000 (sus 20 puntos e
        interpolación lineal); si la curva no llega a εc = 0.003, el eje neutro exacto con εc fijo."""
        clave = (round(P, 4), round(theta, 4))
        if clave not in self._ejes:
            self._ejes[clave] = self.mc.punto_sap(P, theta) or self.mc.eje_neutro(P, theta)
        return self._ejes[clave]

    def _ala(self, theta: float) -> float:
        """cm, espesor del ala en la fibra extrema comprimida (paño ⟂ a la dirección, en el extremo, y con un alma que
        llega a él); 0 si la sección no tiene ala de ese lado."""
        u = (math.cos(math.radians(theta)), math.sin(math.radians(theta)))
        ext = float((self.sup._vert @ np.array(u)).max())
        pr = lambda x, y: x * u[0] + y * u[1]                     # noqa: E731
        alas = [p.t for p in self.sec.paneles if abs(p.dir[0] * u[0] + p.dir[1] * u[1]) < 0.1
                and abs(pr(p.x1, p.y1) + p.t / 2 - ext) < 1.0 and p.largo > p.t]
        almas = [p for p in self.sec.paneles if abs(p.dir[0] * u[0] + p.dir[1] * u[1]) > 0.9]
        return max(alas, default=0.0) if almas else 0.0

    def _dt(self, theta: float) -> float:
        """cm, de la fibra extrema comprimida a la barra más alejada, para el ángulo θ."""
        u = np.array([math.cos(math.radians(theta)), math.sin(math.radians(theta))])
        proj = self.sup._vert @ u
        return float((proj.max() - (self.sup.bx * u[0] + self.sup.by * u[1])).max()) if len(self.sup.As) else float(np.ptp(proj))

    def bordes(self) -> Dict[str, Any]:
        fc = self.mat.concreto.fc
        rel = max(self._eta(self._direccion(e)) for e in ("2", "3"))     # el mayor, para el resumen
        k = self.op.factor_desplazamiento
        # Esfuerzo elástico en la fibra extrema con flexión asimétrica (E-08): σ = P/A + a·x + b·y en el vértice más
        # comprimido, a = (M3·I22 − M2·I23)/D y b = (M2·I33 − M3·I23)/D, D = I33·I22 − I23² (I23 ≠ 0 en L, T y C)
        I33, I22, I23 = self.sec.inercias_completas()
        D = max(I33 * I22 - I23 * I23, 1e-9)
        vx = np.concatenate([r[:, 0] for r in self.sec.anillos])
        vy = np.concatenate([r[:, 1] for r in self.sec.anillos])

        def sigma_fibra(P: float, M3: float, M2: float) -> float:
            a, b = (M3 * I22 - M2 * I23) / D, (M2 * I33 - M3 * I23) / D
            return P * 1000 / self.sec.area + 1e5 * float((a * vx + b * vy).max())
        manual = (self.op.esfuerzo_manual or not self.op.continuo_desde_base) and self.op.sigma_manual is not None
        req_manual = manual and float(self.op.sigma_manual) >= 0.2 * fc - 1e-9   # type: ignore[arg-type]
        esfuerzos = manual or not self.op.continuo_desde_base
        out: Dict[str, Any] = {"delta_hm": round(rel, 5), "factor": k, "planos": [], "biaxial": [],
                               "metodo": "esfuerzos" if esfuerzos else "desplazamientos",
                               "sigma_manual": float(self.op.sigma_manual) if manual else None,   # type: ignore[arg-type]
                               "sigma_descontinuar": round(0.15 * fc, 1)}
        for eje, comp, thetas in (("2", "M3", (0.0, 180.0)), ("3", "M2", (90.0, 270.0))):
            if not self._paneles_dir(eje):
                continue
            lm = self._lm(eje)
            dir_eje = self._direccion(eje)
            rel_e = self._eta(dir_eje)
            c_lim = lm / (600.0 * k * rel_e)
            comp_v = "V2" if eje == "2" else "V3"
            cargas_eje = self._cargas_eje(eje)
            for th in thetas:
                signo = 1 if th in (0.0, 90.0) else -1
                peor = None
                sigma_max = None      # criterio por esfuerzos (21.9.7.5): el mayor de todas las combinaciones
                for c in cargas_eje:
                    M = getattr(c, comp)
                    if not c.es_sismica or M * signo <= 0:
                        continue
                    r = self._eje_neutro(c.P, th)
                    if r is None:
                        continue
                    sigma = sigma_fibra(c.P, M, 0.0) if eje == "2" else sigma_fibra(c.P, 0.0, M)
                    fila = {"combo": c.combo, "ubicacion": c.ubicacion, "P": c.P, "M": M, "V": getattr(c, comp_v),
                            "c": round(r["c"], 2), "es": round(r["es"], 5), "sigma": round(sigma, 2)}
                    if peor is None or fila["c"] > peor["c"]:
                        peor = fila
                    sigma_max = sigma if sigma_max is None else max(sigma_max, sigma)
                if peor is None:
                    # Ninguna combinación sísmica flexiona hacia este lado: c (εc = 0.003) solo depende de Pu y de la
                    # dirección, así que se informa con la de mayor Pu (sísmica si hay), marcada «sin momento»
                    cand = [c for c in cargas_eje if c.es_sismica] or list(cargas_eje)
                    cr = max(cand, key=lambda c: c.P) if cand else None
                    r = self._eje_neutro(cr.P, th) if cr else None
                    if cr is None or r is None:
                        continue
                    sigma = cr.P * 1000 / self.sec.area
                    peor = {"combo": cr.combo, "ubicacion": cr.ubicacion, "P": cr.P, "M": 0.0, "V": getattr(cr, comp_v),
                            "c": round(r["c"], 2), "es": round(r["es"], 5), "sigma": round(sigma, 2), "sin_momento": True}
                    sigma_max = sigma
                c = peor["c"]
                req = req_manual if manual else (sigma_max >= 0.2 * fc - 1e-9 if esfuerzos else c >= c_lim)
                c_medio = c / 2.0
                c_01lw = max(c - 0.1 * lm, 0.0)
                ala = self._ala(th)
                lconf = max(c_01lw, c_medio, ala + 30.0 if ala else 0.0)   # con ala: ≥ 30 cm dentro del alma (21.9.7.6 b)
                lb_act = self._lb_actual_en_direccion(th)
                # Altura del borde (21.9.7.4 b): máx(lm, Mu/4Vu) con la combinación crítica
                v_cr = abs(peor["V"])
                h_conf = max(lm, 100.0 * abs(peor["M"]) / (4.0 * v_cr)) if v_cr > 1e-6 else lm
                out["planos"].append({
                    "eje": eje, "theta": th, "lado": ("+2" if th == 0 else "−2") if eje == "2" else ("+3" if th == 90 else "−3"),
                    "lm": round(lm, 1), "direccion": dir_eje, "delta_hm": round(rel_e, 5),
                    "delta_u": round(self.delta_u(dir_eje)[0] or 0.005 * self.op.hm, 4), "fuente_delta": self.delta_u(dir_eje)[1],
                    "R": self._R(dir_eje),
                    "c_lim": round(c_lim, 2), "c_lim_e060": round(lm / (600.0 * rel_e), 2),
                    "critico": peor, "requiere": req, "h_conf": round(h_conf, 1),
                    "l_conf": round(math.ceil(lconf / 5) * 5, 1) if req else 0.0,
                    "l_conf_exacto": round(lconf, 1),
                    "c_medio": round(c_medio, 1),
                    "c_menos_01lw": round(c_01lw, 1), "ala_mas_30": round(ala + 30.0, 1) if ala else None,
                    "lb_actual": lb_act, "lb_cumple": (not req) or lb_act >= lconf - 0.5,
                    "sigma_max": round(sigma_max, 2),
                    "sigma_requiere": sigma_max >= 0.2 * fc, "sigma_lim": round(0.2 * fc, 1)})
        # Evaluación biaxial por combinación sísmica (ángulo real del vector momento M3, M2)
        pts = [pt for pg in self.sec.poligonos for pt in pg]
        for c in self.cargas:
            if not c.es_sismica or (abs(c.M3) < 1e-6 and abs(c.M2) < 1e-6):
                continue
            th_b = math.degrees(math.atan2(c.M2, c.M3)) % 360.0
            rad = math.radians(th_b)
            ux, uy = math.cos(rad), math.sin(rad)
            projs = [pt[0] * ux + pt[1] * uy for pt in pts] if pts else [0.0]
            lw_b = (max(projs) - min(projs)) if projs else 100.0
            clim_b = lw_b / (600.0 * k * self._eta(c.direccion))
            rb = self._eje_neutro(c.P, th_b)
            if rb is None:
                continue
            cb = round(rb["c"], 2)
            req_b = req_manual if manual else ((sigma_fibra(c.P, c.M3, c.M2) >= 0.2 * fc - 1e-9) if esfuerzos else cb >= clim_b)
            lconf_b = max(cb - 0.1 * lw_b, cb / 2.0)
            out["biaxial"].append({
                "combo": c.combo, "ubicacion": c.ubicacion, "P": c.P, "M2": c.M2, "M3": c.M3,
                "theta": round(th_b, 1), "lm": round(lw_b, 1), "c": cb, "c_lim": round(clim_b, 2),
                "requiere": req_b, "l_conf": round(lconf_b, 1) if req_b else 0.0,
            })
        return out

    # ------------------------------------------------------------ cuantías
    def cuantias(self, cor: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        hm = self.op.hm * 100.0
        fc = self.mat.concreto.fc
        # 21.9.4.3 (b): dos capas en los paños de una dirección donde Vu > 0.53·√f'c·Acv (Acv = Σ t·lw, MKS)
        cor = cor if cor is not None else self.corte()
        dos_capas_v = set()
        for r in cor.values():
            vu = max((f["Vu"] for f in r["filas"]), default=0.0)
            if vu * 1000.0 > 0.53 * math.sqrt(fc) * sum(q["t"] * q["lw"] for q in r["paneles"]):
                dos_capas_v.update(q["panel"] for q in r["paneles"])
        filas = []
        for p in self.sec.paneles:
            d_h, s_h, cort_h = self._malla_h_panel(p)
            Ab = area_barra(d_h)
            rho_h = cort_h * Ab / (p.t * s_h) if (p.t * s_h) > 0 else 0.0
            # malla vertical: barras «malla» dentro del paño
            ux, uy = p.dir
            As = 0.0
            sabs = []
            for b in self.sec.barras:
                if b.zona != "malla":
                    continue
                rx, ry = b.x - p.x1, b.y - p.y1
                s = rx * ux + ry * uy
                o = -rx * uy + ry * ux
                if -1 <= s <= p.largo + 1 and abs(o) <= p.t / 2:
                    As += b.area
                    sabs.append(s)
            # ρv = Av/(t·s) con la separación real de la malla (11.10.10): contar barras entre las zonas la subestima,
            # porque la malla no lleva barra junto a las zonas de borde
            pos = sorted(set(round(s, 1) for s in sabs))
            sv = float(np.median(np.diff(pos))) if len(pos) > 1 else float(p.s_malla_v)
            rho_v = cort_h * area_barra(p.d_malla_v) / (p.t * sv) if As > 0 and sv > 0 else 0.0
            lm_p = max(self.sec.largo_muro(p), p.largo)
            r = hm / lm_p if lm_p else 99.0
            # 11.10.10.3 (hm/lm con la longitud total del muro, no la del paño): no necesita ser mayor que el refuerzo horizontal (pesa en muros bajos, hm/lm < 0.5)
            rho_v_min = max(0.0025, min(0.0025 + 0.5 * (2.5 - r) * (rho_h - 0.0025), rho_h))
            if r <= 2.0:                                   # 21.9.5.2: si hm/lm ≤ 2, ρv ≥ ρh
                rho_v_min = max(rho_v_min, rho_h)
            # 21.9.4.3: dos capas si t ≥ 20 cm o Vu > 0.53·√f'c·Acv
            req_2 = p.t >= 20.0 - 1e-9 or p.id in dos_capas_v
            s_max = min(3 * p.t, 40.0)
            # Un paño que es todo elemento de borde no tiene alma: sus cuantías son las del borde (transversal_bordes)
            alma = self.sec.largo_alma(p)
            es_borde = alma < 15.0
            cumple_h = es_borde or (rho_h >= 0.0025 - 1e-9 and s_h <= s_max + 0.5)
            cumple_v = es_borde or (rho_v >= rho_v_min - 1e-6 and (sv <= s_max + 0.5 or sv == 0.0))
            cumple_capas = es_borde or not req_2 or cort_h >= 2
            grapas = getattr(p, "grapas_alma", "ninguna")
            exige_grapas = not es_borde and rho_v > RHO_V_CONFINAR + 1e-9
            cumple_grapas = not exige_grapas or grapas != "ninguna"
            # 21.9.3.2: alma ≥ hu/25 y 15 cm (salvo muros de ductilidad limitada): se informa, no cuenta en `cumple`
            t_min = max(15.0, (self.op.hu or 0.0) * 100.0 / 25.0)
            filas.append({"panel": p.id, "t": p.t, "es_borde": es_borde, "largo_alma": round(alma, 1), "lm": round(lm_p, 1),
                          "rho_h": round(rho_h, 5), "rho_v": round(rho_v, 5),
                          "rho_v_min": round(rho_v_min, 5), "s_v": round(sv, 1), "s_h": round(s_h, 1),
                          "d_h": d_h, "d_v": getattr(p, "d_malla_v", '3/8"'), "cortinas": cort_h,
                          "s_max": s_max, "cumple_h": cumple_h, "cumple_v": cumple_v,
                          "requiere_dos_capas": req_2, "cumple_capas": cumple_capas,
                          "t_min": round(t_min, 1), "cumple_espesor": es_borde or p.t >= t_min - 1e-6,
                          "grapas": grapas, "s_grapas": s_grapas_alma(p), "exige_grapas": exige_grapas,
                          "cumple_grapas": cumple_grapas,
                          "cumple": cumple_h and cumple_v and cumple_capas and cumple_grapas})
        return {"filas": filas, "cumple": all(f["cumple"] for f in filas)}

    def rho_h_requerido(self, cor: Optional[Dict[str, Any]] = None) -> Dict[str, float]:
        """Cuantía horizontal que exige el corte en cada paño: ρh = máx(0.0025, (Vu/Ø − Vc)/(fy·Acv)) con el Vu
        amplificado más desfavorable de su dirección (E.060 11.10.10.1)."""
        cor = cor if cor is not None else self.corte()
        fy, out = self.mat.acero.fy, {}
        for eje, r in cor.items():
            acv = sum(q["t"] * q["d"] for q in r["paneles"])
            # Vs útil hasta Vn máx = 2.6√f'c·Acv: más acero no sube la resistencia (falla el concreto, D/C > 1).
            # Vc de cada combinación: con tracción axial es menor (11.10.6)
            vs = max((min(max(0.0, f["Vu"] * 1000.0 / self.op.phi_corte - f.get("Vc", r["Vc"]) * 1000.0),
                          r["Vn_max"] * 1000.0 - f.get("Vc", r["Vc"]) * 1000.0) for f in r["filas"]), default=0.0)
            rho = max(0.0025, vs / (fy * acv)) if acv > 0 else 0.0025
            for q in r["paneles"]:
                out[q["panel"]] = max(out.get(q["panel"], 0.0), rho)
        return out

    def transversal_bordes(self, rho_h: Optional[Dict[str, float]] = None, requerido: bool = True) -> List[Dict[str, Any]]:
        """Refuerzo transversal colocado en cada zona de borde (ver verificar_transversal)."""
        rho_h = rho_h if rho_h is not None else self.rho_h_requerido()
        return [verificar_transversal(z, self.sec, self.mat, self.op.factor_db, self.op.d_estribo, self.op.rec_libre,
                                      rho_h.get(z.panel, 0.0), requerido)
                for z in self.sec.zonas]

    def _malla_vertical(self, p: Any) -> float:
        """Área (cm²) de la malla vertical del alma del paño p (sin las barras de los bordes)."""
        ux, uy = p.dir
        As = 0.0
        for b in self.sec.barras:
            if b.zona != "malla":
                continue
            rx, ry = b.x - p.x1, b.y - p.y1
            if -1 <= rx * ux + ry * uy <= p.largo + 1 and abs(-rx * uy + ry * ux) <= p.t / 2:
                As += b.area
        return As

    def friccion(self, cor: Dict[str, Any]) -> Dict[str, Any]:
        """Corte por fricción en las juntas de construcción (E.060 21.9.8, Ec. 21-7): φVn = φ·μ·(Nu + Av·fy) ≥ Vu, con
        φ = 0.85, μ = 0.6 (11.7.4.3, junta sin rugosidad intencional), Nu = 0.9·CM del piso, Av = malla vertical del alma
        de los paños del eje y Vn ≤ mín(0.2·f'c, 56 kgf/cm²)·Ac (11.7.5). Vu: el de diseño de cada combinación (21.9.5.3).
        Cada piso se verifica en su base, que es la junta con el piso de abajo (o con la cimentación)."""
        fc, fy, mu = self.mat.concreto.fc, self.mat.acero.fy, 0.6
        out: Dict[str, Any] = {}
        for eje, r in cor.items():
            pans = [p for p in self.sec.paneles if p.id in {q["panel"] for q in r["paneles"]}]
            Av = sum(self._malla_vertical(p) for p in pans)
            Ac = sum(q["t"] * q["lw"] for q in r["paneles"])
            tope = min(0.2 * fc, 56.0) * Ac
            filas = []
            for f in r["filas"]:
                if f.get("P_cm") is None:
                    continue
                Nu = 0.9 * max(float(f["P_cm"]), 0.0)
                phiVn = 0.85 * min(mu * (Nu * 1000.0 + Av * fy), tope) / 1000.0
                filas.append({"combo": f["combo"], "ubicacion": f["ubicacion"], "Nu": round(Nu, 2), "Vu": f["Vu"],
                              "phiVn": round(phiVn, 2), "dc": round(f["Vu"] / phiVn, 3) if phiVn > 0 else math.inf})
            if filas:
                dc = max(q["dc"] for q in filas)
                out[eje] = {"Av": round(Av, 2), "mu": mu, "filas": filas, "dc": dc, "cumple": dc <= 1.0}
        return out

    def anclaje_horizontal(self) -> List[Dict[str, Any]]:
        """Gancho de la malla horizontal dentro del núcleo confinado del borde (E.060 21.9.7.6 g y 12.5.2): disponible =
        largo de la zona − 2·recubrimiento − Ø estribo ≥ ldh = máx(0.075·fy·db/√f'c, 8·db, 15). Mismo cálculo que la
        app (mallaHorizontalMuro.ts)."""
        fc, fy = self.mat.concreto.fc, self.mat.acero.fy
        out = []
        for p in self.sec.paneles:
            d_h, _, _ = self._malla_h_panel(p)
            db = diam_barra(d_h)
            ldh = max(15.0, 8.0 * db, 0.075 * fy * db / math.sqrt(fc))
            ux, uy = p.dir
            for z in self.sec.zonas:
                if z.panel != p.id or z.centro is not None or len(z.poligono) < 3:
                    continue
                ss = [(q[0] - p.x1) * ux + (q[1] - p.y1) * uy for q in z.poligono]
                disp = (max(ss) - min(ss)) - 2.0 * (z.rec_libre or 2.5) - diam_barra(z.d_estribo)
                out.append({"panel": p.id, "zona": z.id, "d": d_h, "ldh": round(ldh, 1), "disponible": round(disp, 1),
                            "largo": round(max(ss) - min(ss), 1),
                            "cumple": disp >= ldh - 1e-6})
        return out

    def empalmes_verticales(self) -> List[Dict[str, Any]]:
        """Empalme por traslape del refuerzo vertical por diámetro: Ls = T de la tabla del proyecto (la de columnas,
        clase B de 12.15) y 1.25·T dentro de la altura crítica (E.060 21.9.4.5 c). Ø1" y mayores: empalme mecánico."""
        from ..columnas.empalmes import longitud_traslape_tabla
        fc = self.mat.concreto.fc
        ds = sorted({b.d for b in self.sec.barras}, key=diam_barra)
        out = []
        for d in ds:
            T = longitud_traslape_tabla(d, fc)
            out.append({"d": d, "Ls": T, "Ls_critica": math.ceil(1.25 * T / 5.0) * 5.0 if T else None})
        return out

    def disenar(self) -> Dict[str, Any]:
        flex = self.flexocompresion()
        cor = self.corte()
        cfp = self.corte_fuera_plano()
        zv = self.zona_bajo_vigas()
        bor = self.bordes()
        cua = self.cuantias(cor)
        fri = self.friccion(cor)
        anc = self.anclaje_horizontal()
        dc_corte = max((v["dc"] for v in [*cor.values(), *cfp.values()]), default=0.0)
        requiere = any(p["requiere"] for p in bor["planos"])
        tb = self.transversal_bordes(self.rho_h_requerido(cor), requiere)
        # Bordes: si se requieren, la zona modelada debe ser tan larga como la exigida; su transversal cumple siempre
        # (sin bordes requeridos, la de 21.9.7.7 para el refuerzo concentrado)
        cumple_bordes = all(t["cumple"] for t in tb) and ((not requiere) or all(p["lb_cumple"] for p in bor["planos"]))
        # 21.9.7.6 g: con bordes requeridos, la malla horizontal se ancla en su núcleo
        cumple_bordes = cumple_bordes and ((not requiere) or all(a["cumple"] for a in anc))
        cumple_friccion = all(v["cumple"] for v in fri.values())
        return {
            "flexocompresion": flex, "corte": cor, "corte_fuera_plano": cfp, "zona_vigas": zv, "bordes": bor, "cuantias": cua, "transversal_bordes": tb,
            "friccion": fri, "anclaje_horizontal": anc, "empalmes": self.empalmes_verticales(),
            "resumen": {"dc_flexion": flex["dc"], "dc_corte": dc_corte, "requiere_bordes": requiere,
                        "cumple_bordes": cumple_bordes, "cumple_friccion": cumple_friccion,
                        "cumple": flex["cumple"] and dc_corte <= 1.0 and cua["cumple"] and cumple_bordes and cumple_friccion
                        and all(z["cumple"] for z in zv)},
            "opciones": asdict(self.op),
        }


DIAMETROS_BORDE = ('5/8"', '3/4"', '1"', '1 3/8"')


def cadena_cierra(z: Any, sec: SeccionMuro) -> bool:
    """Si los estribos de la zona se pueden encadenar con su geometría de columnas (largo ≤ 2·ancho y traslape
    ≥ mín(15, 2b/3)), con el estribo de la zona. Solo depende de la geometría, no del material."""
    v = verificar_transversal(z, sec, MaterialesMuro.desde(fc=210, fy=4200))
    return all(c["cumple"] for c in v["checks"] if c["nombre"] in ("largo / ancho del estribo", "traslape de estribos"))


def armar_detallado(sec: SeccionMuro, arm: Optional[OpcionesArmado] = None) -> SeccionMuro:
    """Armado automático (SeccionMuro.armar) en el que todos los estribos se pueden encadenar: en un borde cuyas
    columnas fijas (las filas de un paño que lo cruza, en un encuentro L o T) no dejan cerrar la cadena con estribos de
    largo ≤ 2·ancho traslapados ≥ mín(15, 2b/3), sus demás columnas se juntan (12.5, 10 y 7.5 cm) hasta que cierre."""
    arm = arm or OpcionesArmado()
    s_z: Dict[str, float] = {}
    for _ in range(4):
        sec.armar(arm, s_z)
        cambio = False
        for z in sec.zonas:
            if cadena_cierra(z, sec):
                continue
            nuevo = next((x for x in (12.5, 10.0, 7.5) if x < z.s_L - 0.05), None)
            if nuevo is not None:
                s_z[z.id], cambio = nuevo, True
        if not cambio:
            break
    return sec


def proponer_armado(sec: SeccionMuro, mat: MaterialesMuro, cargas: List[CargaMuro],
                    op: OpcionesDisenoMuro | None = None, arm: Optional[OpcionesArmado] = None) -> SeccionMuro:
    """Diseño inicial de la sección con sus cargas (todo se edita después):
      1. Flexocompresión: de los bordes con Ø5/8" a Ø1 3/8" y largo base, +15, +30 o +45 cm, el de menor As que cumple
         (D/C ≤ 1); si ninguno cumple, el de mayor As y el diseño lo informa.
      2. Si se requieren elementos de borde, su largo llega a la longitud de confinamiento (21.9.7.4).
      3. Malla horizontal de cada paño con la cuantía que exige el corte (ρh ≥ 0.25 %, s ≤ 3t, 40 cm); la vertical se
         cierra si no da ρv mín (11.10.10.3).
      4. Estribos y grapas de cada borde: lo más liviano que cumple confinamiento, hx y corte (proponer_estribos).
      5. Paños con ρv > 0.01: grapas alternadas en el alma (11.10.9).
    """
    op = op or OpcionesDisenoMuro()
    arm = arm or OpcionesArmado()
    base = max(arm.largo_de(p.t) for p in sec.paneles)
    l_min, s_malla = arm.largo_borde or base, arm.s_malla

    def armado(d: str, largo: float) -> OpcionesArmado:
        return replace(arm, d_borde=d, largo_borde=largo, s_malla=s_malla)

    flexion: Dict[tuple, bool] = {}
    orden = list(cargas)      # la combinación que falló primero se revisa primero

    def cumple(d: str, largo: float) -> bool:
        # con el mismo Ø, un borde más largo (más barras) también cumple
        if any(ok and k[0] == d and k[2] == s_malla and k[1] <= largo for k, ok in flexion.items()):
            return True
        if (d, largo, s_malla) not in flexion:
            armar_detallado(sec, armado(d, largo))
            sup = SuperficieInteraccion(sec, mat)
            mala = next((c for c in orden if sup.dc(c.P, c.M2, c.M3, "reducido") > 1.0), None)
            if mala is not None:
                orden.remove(mala)
                orden.insert(0, mala)
            flexion[(d, largo, s_malla)] = mala is None
        return flexion[(d, largo, s_malla)]

    for _ in range(6):        # el largo de confinamiento y la malla vertical dependen del armado anterior
        cand = []
        for d in DIAMETROS_BORDE:
            for extra in (0.0, 15.0, 30.0, 45.0):
                sec.armar(armado(d, l_min + extra))      # As aproximado (sin juntar columnas): solo para ordenar
                cand.append((sum(q.area for q in sec.barras), d, l_min + extra))
        cand.sort()
        # bisección sobre As: el D/C baja al crecer el acero
        lo, hi, elegido = 0, len(cand) - 1, cand[-1]
        while lo <= hi:
            m = (lo + hi) // 2
            if cumple(cand[m][1], cand[m][2]):
                elegido, hi = cand[m], m - 1
            else:
                lo = m + 1
        armar_detallado(sec, armado(elegido[1], elegido[2]))
        dis = DisenoMuro(sec, mat, cargas, op)
        faltan = [q["l_conf"] for q in dis.bordes()["planos"] if not q["lb_cumple"]]
        if faltan:
            l_min = max(l_min, math.ceil(max(faltan) / 5.0) * 5.0)
            continue
        rho = poner_malla_h(dis)
        # 21.9.7.6 g: con bordes requeridos, el borde se alarga hasta que el gancho de la malla horizontal desarrolle ldh
        if any(q["requiere"] for q in dis.bordes()["planos"]):
            falta = [a for a in dis.anclaje_horizontal() if not a["cumple"]]
            if falta:
                l_min = max(l_min, math.ceil(max(a["ldh"] + a["largo"] - a["disponible"] for a in falta) / 5.0) * 5.0)
                continue
        if all(f["cumple_v"] for f in dis.cuantias()["filas"]) or s_malla <= 10.0:
            break
        s_malla = max(10.0, s_malla - 2.5)
    else:
        rho = poner_malla_h(DisenoMuro(sec, mat, cargas, op))
    # 11.10.9: la malla vertical con ρv > 0.01 se confina; de partida, grapas alternadas (7.10.5.3)
    for f in DisenoMuro(sec, mat, cargas, op).cuantias()["filas"]:
        p = next(q for q in sec.paneles if q.id == f["panel"])
        if f["exige_grapas"] and p.grapas_alma == "ninguna":
            p.grapas_alma = "alternadas"
    return proponer_estribos(sec, mat, op.factor_db, rho)


def poner_malla_h(dis: DisenoMuro) -> Dict[str, float]:
    """Malla horizontal de cada paño con la cuantía que exige el corte; devuelve esas cuantías."""
    rho = dis.rho_h_requerido()
    for p in dis.sec.paneles:
        p.d_malla_h, p.s_malla_h = malla_horizontal(rho.get(p.id, 0.0025), p.t, int(p.cortinas))
    return rho


def malla_horizontal(rho: float, t: float, cortinas: int) -> tuple[str, float]:
    """Diámetro y separación (múltiplo de 2.5 cm, 10 cm ≤ s ≤ mín(3t, 40)) que dan la cuantía ρ: Ø3/8", luego Ø1/2" y
    Ø5/8"."""
    s_max = min(3.0 * t, 40.0)
    for d in ('3/8"', '1/2"', '5/8"'):
        s = math.floor(max(cortinas, 1) * area_barra(d) / (rho * t) / 2.5 + 1e-9) * 2.5
        if s >= 10.0:
            return d, min(s, s_max)
    return '5/8"', 10.0
