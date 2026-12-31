"""Sección de un muro (pier): geometría, barras, zonas de borde y malla de fibras.

Sistema local de la sección (el del pier de ETABS y el del Section Designer): x = eje local 2 (a lo largo del muro
principal), y = eje local 3. Coordenadas en cm respecto del centroide bruto. Las barras son puntos (centro de barra):
sin estribos ni ganchos, que es lo que se lleva al Section Designer.

La sección se arma con los paños (paneles) del pier, cada uno un eje en planta con su espesor. Cada extremo que
llega a otro paño se prolonga medio espesor de ese paño, así las esquinas (L), encuentros (T) y cruces quedan
llenos, igual que el contorno real del muro. La unión se hace con shapely.
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field, replace
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np
import shapely
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import unary_union

from ..core.constantes import TABLA_ACEROS

# Diámetros de placas (de menor a mayor) con su área (cm²) y diámetro (cm) de la tabla única
DIAMETROS: Dict[str, Tuple[float, float]] = {
    d: (TABLA_ACEROS[d]["area"], TABLA_ACEROS[d]["diam"])
    for d in ('6mm', '8mm', '3/8"', '12mm', '1/2"', '5/8"', '3/4"', '1"', '1 3/8"')
}


def area_barra(d: str) -> float:
    return DIAMETROS[d][0]


def diam_barra(d: str) -> float:
    return DIAMETROS[d][1]


@dataclass
class Panel:
    """Paño del pier en el sistema local (cm): eje (x1, y1) → (x2, y2) y espesor t."""
    id: str
    x1: float
    y1: float
    x2: float
    y2: float
    t: float
    d_malla_v: str = '3/8"'
    s_malla_v: float = 20.0
    d_malla_h: str = '3/8"'
    s_malla_h: float = 20.0
    cortinas: int = 2
    eje_corte: str = "auto"         # "auto" | "2" | "3" | "ninguno"
    # Acero horizontal del alma: "exterior" (por defecto: por fuera de la vertical, con grifado 1:6 para entrar al núcleo
    # del borde; la vertical va un diámetro horizontal más adentro) o "interior" (por dentro, recto hasta el borde)
    armado_h: str = "exterior"
    # Grapas que confinan la malla vertical del alma (11.10.9 y 21.9.4.4, exigidas si ρv > 0.01): "ninguna", "alternadas"
    # (una barra sí y otra no, 7.10.5.3) o "continuas" (todas las barras)
    grapas_alma: str = "ninguna"

    @property
    def largo(self) -> float:
        return math.hypot(self.x2 - self.x1, self.y2 - self.y1)

    @property
    def dir(self) -> Tuple[float, float]:
        L = self.largo or 1.0
        return (self.x2 - self.x1) / L, (self.y2 - self.y1) / L


@dataclass
class Barra:
    id: int
    x: float            # cm (local 2)
    y: float            # cm (local 3)
    d: str              # diámetro comercial
    zona: str = ""      # id de la zona de borde, "malla" o "libre"

    @property
    def area(self) -> float:
        return area_barra(self.d)

    def to_dict(self) -> Dict[str, Any]:
        return {"id": self.id, "x": round(self.x, 3), "y": round(self.y, 3), "d": self.d,
                "area": self.area, "zona": self.zona}


@dataclass
class ZonaBorde:
    """Elemento de borde (zona confinada) rectangular sobre un paño."""
    id: str
    panel: str
    poligono: List[List[float]]     # cm
    largo: float                     # cm, a lo largo del paño
    espesor: float                   # cm
    d: str                           # diámetro principal de sus barras
    tipo: str = "extremo"            # "extremo" | "encuentro"
    d_esquina: str = ""              # diámetro en las 4 esquinas (vacío = usa d)
    d_borde_b: str = ""              # diámetro intermedio en cara b (vacío = usa d)
    d_borde_L: str = ""              # diámetro intermedio en cara L (vacío = usa d)
    s_b: float = 15.0                # cm, separación máx en cara b
    s_L: float = 15.0                # cm, separación máx en cara L
    d_estribo: str = '3/8"'          # diámetro del estribo de confinamiento
    s_estribo: float = 12.5          # cm, espaciamiento vertical de estribos provisto
    rec_libre: float = 2.5           # cm, recubrimiento libre al estribo
    con_barras: bool = True          # si genera barras longitudinales propias
    n_estribos_cerrados: int = 1     # cantidad de estribos cerrados a lo largo de L (1 o 2)
    n_grapas: int = 0                # grapas pedidas por Ash ⊥ L (las que exige hx van siempre)
    extremo: int = 0                 # 0 = inicio del paño (s0), 1 = fin del paño (s1)
    centro: Optional[float] = None   # elemento de borde intermedio: abscisa de su centro sobre el eje del paño (cm)
    # Edición manual del refuerzo transversal sobre la regla automática (estribos_zona):
    grapas_omitidas: List[int] = field(default_factory=list)   # columnas de barras (0 = la de la cara) sin grapa
    extras: List[Dict[str, Any]] = field(default_factory=list)  # {"tipo": "E"|"G", "nombre", "a": [x, y], "b": [x, y], "d"}

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class OpcionesArmado:
    """Armado automático (valores de partida; todo se edita después)."""
    d_borde: str = '3/4"'
    d_malla: str = '3/8"'          # malla vertical
    s_malla: float = 20.0          # cm, separación máxima de la malla (vertical y horizontal)
    d_malla_h: str = '3/8"'        # malla horizontal (corte)
    s_borde: float = 15.0          # cm, separación máxima entre barras del borde
    largo_borde: float | None = None   # cm; None = espesor + 10, mín. 25, múltiplo de 5
    rec_libre: float = 2.5         # cm (al estribo en bordes, a la barra en la malla)
    d_estribo: str = '3/8"'
    cortinas: int = 2
    armado_h: str = "exterior"     # acero horizontal del alma: "exterior" (por fuera, grifado 1:6) | "interior"
    # Malla vertical: la primera y la última barra a una separación del borde y las demás repartidas (como los planos);
    # False: repartidas en todo el tramo (las secciones de validación con SAP se armaron así)
    malla_desde_borde: bool = True
    # "detallado": bordes sin solaparse y columnas que dejan estribos de largo ≤ 2·ancho (lo que propone la app);
    # "legado": el armado con que se armaron las secciones de validación (SAP2000 y PDF de la hoja), que no cambia
    esquema: str = "detallado"

    def largo_de(self, t: float) -> float:
        if self.largo_borde:
            return float(self.largo_borde)
        return max(25.0, math.ceil((t + 10.0) / 5.0) * 5.0)


def posiciones_malla(u: float, v: float, s: float) -> List[float]:
    """Malla vertical en un tramo libre [u, v] del alma (cm): la primera y la última barra a una separación ``s`` del
    borde y las demás repartidas por igual sin pasar de ``s`` (misma regla de la app: store/useMuroStore.posicionesMalla)."""
    L = v - u
    if L <= s + 1e-6:
        return []
    if L < 2 * s - 1e-6:
        return [u + L / 2]
    n = int(math.ceil((L - 2 * s) / s - 1e-9))
    return [u + s] if n <= 0 else [u + s + (L - 2 * s) * k / n for k in range(n + 1)]


class SeccionMuro:
    """Contorno (polígonos), paños, zonas de borde y barras en cm, respecto del centroide bruto."""

    def __init__(self, paneles: Sequence[Panel], barras: Optional[List[Barra]] = None,
                 zonas: Optional[List[ZonaBorde]] = None, nombre: str = "",
                 angulo: float = 0.0, origen: Tuple[float, float] = (0.0, 0.0)) -> None:
        self.nombre = nombre
        self.angulo = angulo            # grados: eje 2 respecto del X global
        self.origen = origen            # m: punto global que corresponde a (0, 0) antes de centrar
        self.paneles = list(paneles)
        geom = unary_union([self._rect(p) for p in self.paneles])
        geom = geom.buffer(0)
        c = geom.centroid
        dx, dy = c.x, c.y
        self.desplazamiento = (dx, dy)
        self.geom = shapely.affinity.translate(geom, -dx, -dy)
        self.paneles = [replace(p, x1=p.x1 - dx, y1=p.y1 - dy, x2=p.x2 - dx, y2=p.y2 - dy) for p in self.paneles]
        self.barras: List[Barra] = []
        self.zonas: List[ZonaBorde] = []
        for z in zonas or []:
            z.poligono = [[x - dx, y - dy] for x, y in z.poligono]
            # estribos y grapas puestos a mano: se apoyan en las barras por su posición, que también se corre
            z.extras = [{**e, "a": [e["a"][0] - dx, e["a"][1] - dy], "b": [e["b"][0] - dx, e["b"][1] - dy]}
                        for e in (z.extras or []) if "a" in e and "b" in e]
            self.zonas.append(z)
        for b in barras or []:
            self.barras.append(Barra(b.id, b.x - dx, b.y - dy, b.d, b.zona))
        self._fibras: Dict[float, Tuple[np.ndarray, np.ndarray, np.ndarray]] = {}

    # ------------------------------------------------------------ geometría
    def _una_vez(self, p: Panel, clave: tuple, calcular: Callable[[], Any]) -> Any:
        """Geometría de los paños: no depende del armado y se consulta cientos de veces mientras se prueban armados. Se guarda
        hasta que cambie un paño o el contorno."""
        firma = [(q.x1, q.y1, q.x2, q.y2, q.t) for q in self.paneles]
        geom = getattr(self, "geom", None)
        previo = self.__dict__.get("_geometria")
        if previo is None or previo[0] is not geom or previo[1] != firma:
            previo = self.__dict__["_geometria"] = (geom, firma, {})
        k = next((i for i, q in enumerate(self.paneles) if q is p), None)
        if k is None:                      # un paño que no es de la sección
            return calcular()
        if (k,) + clave not in previo[2]:
            previo[2][(k,) + clave] = calcular()
        return previo[2][(k,) + clave]

    def _extension(self, p: Panel, x: float, y: float) -> float:
        """Prolongación (cm) del extremo (x, y) de p: medio espesor del mayor paño que llega ahí."""
        return self._una_vez(p, ("extension", x, y), lambda: self._calc_extension(p, x, y))

    def _calc_extension(self, p: Panel, x: float, y: float) -> float:
        pt = Point(x, y)
        ext = 0.0
        for q in self.paneles:
            if q is p:
                continue
            if LineString([(q.x1, q.y1), (q.x2, q.y2)]).distance(pt) < 1.0:
                ux, uy = p.dir
                vx, vy = q.dir
                if abs(ux * vx + uy * vy) < 0.98:      # no colineal
                    ext = max(ext, q.t / 2)
        return ext

    def tramo_corte(self, p: Panel) -> Tuple[float, float]:
        """Tramo (s_ini, s_fin) en cm sobre el eje de p, medido desde (x1, y1), que resiste el corte en su dirección:
        todo el concreto continuo de la franja del paño (su espesor), incluidos los encuentros con los paños que llegan
        o que cruzan (ACI 318-19 18.10.4.1: Acv = espesor del alma × longitud de la sección en la dirección del corte).
        Un paño alineado en la misma recta es otro tramo: no se suma."""
        return self._una_vez(p, ("tramo",), lambda: self._calc_tramo(p))

    def _calc_tramo(self, p: Panel) -> Tuple[float, float]:
        ux, uy = p.dir
        nx, ny = -uy, ux
        L, R, h = p.largo, 1.0e4, max(p.t / 2 - 0.05, 0.1)
        banda = Polygon([(p.x1 - ux * R + nx * h, p.y1 - uy * R + ny * h), (p.x2 + ux * R + nx * h, p.y2 + uy * R + ny * h),
                         (p.x2 + ux * R - nx * h, p.y2 + uy * R - ny * h), (p.x1 - ux * R - nx * h, p.y1 - uy * R - ny * h)])
        trozo = self.geom.intersection(banda)
        for q in self.paneles:
            if q is p:
                continue
            vx, vy = q.dir
            if abs(ux * vx + uy * vy) >= 0.98 and abs((q.x1 - p.x1) * nx + (q.y1 - p.y1) * ny) < 1.0:
                trozo = trozo.difference(self._rect(q))
        partes = [g for g in (getattr(trozo, "geoms", None) or [trozo]) if isinstance(g, Polygon) and g.area > 1e-6]
        medio = Point((p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2)
        cerca = [g for g in partes if g.distance(medio) < 1.0]
        if not cerca:
            return -self._extension(p, p.x1, p.y1), L + self._extension(p, p.x2, p.y2)
        g = max(cerca, key=lambda q: q.area)
        ss = [(x - p.x1) * ux + (y - p.y1) * uy for x, y in g.exterior.coords]
        return min(ss), max(ss)

    def largo_muro(self, p: Panel) -> float:
        """lm (cm) del muro al que pertenece p en su dirección: el concreto continuo de su recta, sumando los paños
        alineados que lo prolongan aunque tengan otro espesor (E.060 11.10.10.3 y 21.9.5.2: «longitud total del
        muro»). Para αc, ρv mínimo y ρv ≥ ρh; el Acv de cada paño sigue siendo el de su tramo (tramo_corte)."""
        ux, uy = p.dir
        nx, ny = -uy, ux
        lo, hi = self.tramo_corte(p)
        alineados = []
        for q in self.paneles:
            if q is p or abs(ux * q.dir[0] + uy * q.dir[1]) < 0.98 or abs((q.x1 - p.x1) * nx + (q.y1 - p.y1) * ny) >= 1.0:
                continue
            a, b = self.tramo_corte(q)
            s1 = (q.x1 - p.x1) * ux + (q.y1 - p.y1) * uy
            s2 = s1 + (q.largo if (q.x2 - q.x1) * ux + (q.y2 - q.y1) * uy > 0 else -q.largo)
            k = 1.0 if s2 >= s1 else -1.0
            alineados.append((min(s1 + k * a, s1 + k * b), max(s1 + k * a, s1 + k * b)))
        crece = True
        while crece:
            crece = False
            for a, b in alineados:
                if a <= hi + 1.0 and b >= lo - 1.0 and (a < lo - 1e-6 or b > hi + 1e-6):
                    lo, hi, crece = min(lo, a), max(hi, b), True
        return hi - lo

    def profundidad_encuentro(self, p: Panel, extremo: int) -> float:
        """Profundidad (cm) del encuentro en el extremo del paño: cuánto se meten en su franja los paños no alineados que
        llegan, desde la cara extrema del concreto continuo (en una esquina, el ancho del cuadrado común, se crucen o no
        los ejes). App: profundidadEncuentro."""
        return self._una_vez(p, ("encuentro", extremo), lambda: self._calc_encuentro(p, extremo))

    def _calc_encuentro(self, p: Panel, extremo: int) -> float:
        lo, hi = self.tramo_corte(p)
        ux, uy = p.dir
        nx, ny = -uy, ux
        h, R = p.t / 2 + 1.0, 1.0e4             # 1 cm de holgura: también un paño que solo toca la franja por un costado
        banda = Polygon([(p.x1 - ux * R + nx * h, p.y1 - uy * R + ny * h), (p.x2 + ux * R + nx * h, p.y2 + uy * R + ny * h),
                         (p.x2 + ux * R - nx * h, p.y2 + uy * R - ny * h), (p.x1 - ux * R - nx * h, p.y1 - uy * R - ny * h)])
        prof = 0.0
        for q in self.paneles:
            vx, vy = q.dir
            if q is p or abs(ux * vx + uy * vy) >= 0.98:
                continue
            g = self._rect(q).buffer(1.0, join_style=2).intersection(banda)
            if g.is_empty or g.area < 1e-6:
                continue
            ss = [(x - p.x1) * ux + (y - p.y1) * uy for x, y in g.exterior.coords] if hasattr(g, "exterior") else []
            if not ss:
                continue
            a, b = min(ss), max(ss)
            if extremo == 0 and a <= lo + 1.5:
                prof = max(prof, b - 1.0 - lo)
            elif extremo == 1 and b >= hi - 1.5:
                prof = max(prof, hi - a - 1.0)
        return prof

    def columnas_borde(self, p: Panel, ia: float, ib: float, r_b: float, s_col: float) -> List[float]:
        """Columnas de barras de un elemento de borde entre ia e ib (cm sobre el eje de p): fijas en las filas de cada paño
        no alineado que cruza ese tramo (las barras de la esquina quedan alineadas con las de la otra pierna de la L o T) y
        las demás repartidas por igual a ≤ s_col. App: columnasBorde."""
        ux, uy = p.dir
        fijas = [ia, ib]
        for q in self.paneles:
            if q is p:
                continue
            vx, vy = q.dir
            den = ux * vy - uy * vx
            if abs(den) < 0.17:
                continue
            e1, e2 = self._extension(q, q.x1, q.y1), self._extension(q, q.x2, q.y2)
            for o in (q.t / 2 - r_b, -(q.t / 2 - r_b)):
                qx, qy = q.x1 - vy * o, q.y1 + vx * o
                u = ((qx - p.x1) * vy - (qy - p.y1) * vx) / den
                tq = ((qx - p.x1) * uy - (qy - p.y1) * ux) / den
                if ia + 3 < u < ib - 3 and -e1 - p.t / 2 - 1 <= tq <= q.largo + e2 + p.t / 2 + 1:
                    fijas.append(u)
        f: List[float] = []
        for x in sorted(fijas):
            if not f or x - f[-1] > 3:
                f.append(x)
        if f[-1] < ib - 1e-6:
            f[-1] = ib
        out = [f[0]]
        for a, b in zip(f, f[1:]):
            n = max(1, int(math.ceil((b - a) / s_col - 1e-9)))
            out.extend(a + (b - a) * k / n for k in range(1, n + 1))
        return out

    def largo_alma(self, p: Panel) -> float:
        """Longitud (cm) del alma de p fuera de las zonas de borde (de este y de los paños que llegan): 0 si todo el paño
        es elemento de borde."""
        zonas = [Polygon(z.poligono) for z in self.zonas if len(z.poligono) >= 3]
        if not zonas:
            return p.largo
        resto = self._rect(p).difference(unary_union([z.buffer(0) for z in zonas]).buffer(0.5))
        return resto.area / max(p.t, 1e-6)

    def _rect(self, p: Panel) -> Polygon:
        ux, uy = p.dir
        e1 = self._extension(p, p.x1, p.y1)
        e2 = self._extension(p, p.x2, p.y2)
        a = (p.x1 - ux * e1, p.y1 - uy * e1)
        b = (p.x2 + ux * e2, p.y2 + uy * e2)
        nx, ny = -uy * p.t / 2, ux * p.t / 2
        return Polygon([(a[0] + nx, a[1] + ny), (b[0] + nx, b[1] + ny), (b[0] - nx, b[1] - ny), (a[0] - nx, a[1] - ny)])

    @property
    def poligonos(self) -> List[List[List[float]]]:
        polys = list(self.geom.geoms) if isinstance(self.geom, MultiPolygon) else [self.geom]
        out = []
        for pg in polys:
            pg = shapely.geometry.polygon.orient(pg, 1.0)
            out.append([[round(x, 4), round(y, 4)] for x, y in list(pg.exterior.coords)[:-1]])
        return out

    @property
    def poligonos_macizos(self) -> List[List[List[float]]]:
        """El contorno en polígonos sin huecos, para el Section Designer de SAP2000 (dibuja polígonos macizos): el de un
        núcleo cerrado se parte con una recta por cada hueco. La suma de sus áreas es la de la sección."""
        pend = list(self.geom.geoms) if isinstance(self.geom, MultiPolygon) else [self.geom]
        out = []
        while pend:
            pg = pend.pop()
            if not pg.interiors:
                pg = shapely.geometry.polygon.orient(pg, 1.0)
                out.append([[round(x, 4), round(y, 4)] for x, y in list(pg.exterior.coords)[:-1]])
                continue
            cx = Polygon(pg.interiors[0]).centroid.x
            x0, y0, x1, y1 = pg.bounds
            for mitad in (shapely.box(x0 - 1, y0 - 1, cx, y1 + 1), shapely.box(cx, y0 - 1, x1 + 1, y1 + 1)):
                g = pg.intersection(mitad)
                pend += [q for q in getattr(g, "geoms", [g]) if isinstance(q, Polygon) and q.area > 1e-6]
        return out

    @property
    def area(self) -> float:
        return float(self.geom.area)

    @property
    def As(self) -> float:
        return float(sum(b.area for b in self.barras))

    @property
    def anillos(self) -> List[np.ndarray]:
        """Contornos del concreto (N×2, cm, sin repetir el primer punto): exteriores antihorarios y huecos horarios,
        de modo que las integrales de Green de todos sumadas dan las de la sección."""
        if getattr(self, "_anillos", None) is None:
            polys = list(self.geom.geoms) if isinstance(self.geom, MultiPolygon) else [self.geom]
            out = []
            for pg in polys:
                pg = shapely.geometry.polygon.orient(pg, 1.0)
                out.append(np.asarray(pg.exterior.coords, float)[:-1])
                out += [np.asarray(h.coords, float)[:-1] for h in pg.interiors]
            self._anillos = out
        return self._anillos

    def integrales(self) -> Tuple[float, float, float, float, float, float]:
        """(A, ∫x dA, ∫y dA, ∫x² dA, ∫y² dA, ∫xy dA) exactas del polígono (fórmula de Green), en cm."""
        tot = np.zeros(6)
        for r in self.anillos:
            x1, y1 = r[:, 0], r[:, 1]
            x2, y2 = np.roll(x1, -1), np.roll(y1, -1)
            k = x1 * y2 - x2 * y1
            tot += [k.sum() / 2, ((x1 + x2) * k).sum() / 6, ((y1 + y2) * k).sum() / 6,
                    ((x1 * x1 + x1 * x2 + x2 * x2) * k).sum() / 12, ((y1 * y1 + y1 * y2 + y2 * y2) * k).sum() / 12,
                    ((x1 * y2 + 2 * x1 * y1 + 2 * x2 * y2 + x2 * y1) * k).sum() / 24]
        return tuple(float(v) for v in tot)  # type: ignore[return-value]

    def inercias_completas(self) -> Tuple[float, float, float]:
        """(I33, I22, I23) en cm⁴ respecto del centroide, exactas (Green): I33 = ∫x² dA (M3), I22 = ∫y² dA (M2) e
        I23 = ∫xy dA, que no es cero en secciones L, T o C sin simetría (E-08)."""
        A, Sx, Sy, Ixx, Iyy, Ixy = self.integrales()
        if A <= 0:
            return 0.0, 0.0, 0.0
        cx, cy = Sx / A, Sy / A
        return Ixx - A * cx * cx, Iyy - A * cy * cy, Ixy - A * cx * cy

    def inercias(self) -> Tuple[float, float]:
        """(I33, I22) en cm⁴ respecto del centroide: I33 = ∫x² dA (flexión en el plano 1-2, M3), I22 = ∫y² dA."""
        I33, I22, _ = self.inercias_completas()
        return I33, I22

    def limites(self) -> Tuple[float, float, float, float]:
        return tuple(float(v) for v in self.geom.bounds)  # type: ignore[return-value]

    # -------------------------------------------------------------- fibras
    def fibras(self, h: float | None = None) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Malla de fibras de concreto (x, y, área), celdas de h cm; las del borde con su área exacta."""
        xmin, ymin, xmax, ymax = self.geom.bounds
        if h is None:
            tmin = min(p.t for p in self.paneles) if self.paneles else 10.0
            h = float(np.clip(tmin / 12.0, 0.5, 2.0))
        clave = round(h, 4)
        if clave in self._fibras:
            return self._fibras[clave]
        nx = max(1, int(math.ceil((xmax - xmin) / h)))
        ny = max(1, int(math.ceil((ymax - ymin) / h)))
        hx, hy = (xmax - xmin) / nx, (ymax - ymin) / ny
        cx = xmin + (np.arange(nx) + 0.5) * hx
        cy = ymin + (np.arange(ny) + 0.5) * hy
        X, Y = np.meshgrid(cx, cy)
        X, Y = X.ravel(), Y.ravel()
        dentro = shapely.contains_xy(self.geom, X, Y)
        frontera = shapely.distance(self.geom.boundary, shapely.points(X, Y)) < 0.75 * max(hx, hy)
        llenas = dentro & ~frontera
        xs, ys, areas = [X[llenas]], [Y[llenas]], [np.full(int(llenas.sum()), hx * hy)]
        idx = np.nonzero(frontera)[0]
        if len(idx):
            cajas = shapely.box(X[idx] - hx / 2, Y[idx] - hy / 2, X[idx] + hx / 2, Y[idx] + hy / 2)
            inter = shapely.intersection(cajas, self.geom)
            a = shapely.area(inter)
            ok = a > 1e-9
            cen = shapely.centroid(inter[ok])
            xs.append(shapely.get_x(cen))
            ys.append(shapely.get_y(cen))
            areas.append(a[ok])
        res = (np.concatenate(xs), np.concatenate(ys), np.concatenate(areas))
        self._fibras[clave] = res
        return res

    # --------------------------------------------------------------- barras
    def arrays_barras(self) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        return (np.array([b.x for b in self.barras]), np.array([b.y for b in self.barras]),
                np.array([b.area for b in self.barras]))

    def renumerar(self) -> None:
        for i, b in enumerate(self.barras, start=1):
            b.id = i

    def to_dict(self) -> Dict[str, Any]:
        I33, I22 = self.inercias()
        return {
            "nombre": self.nombre, "angulo": self.angulo, "origen": list(self.origen),
            "poligonos": self.poligonos,
            "paneles": [asdict(p) for p in self.paneles],
            "zonas": [z.to_dict() for z in self.zonas],
            "barras": [b.to_dict() for b in self.barras],
            "propiedades": {"Ag": round(self.area, 2), "As": round(self.As, 2),
                            "rho": round(self.As / self.area, 5) if self.area else 0.0,
                            "I33": round(I33, 0), "I22": round(I22, 0), "I23": round(self.inercias_completas()[2], 0),
                            "limites": self.limites()},
        }

    # ------------------------------------------------------- armado auto
    def recortar_zonas(self, rangos: List[Tuple[Panel, float, float]]) -> List[Tuple[float, float]]:
        """Zonas de borde sin solaparse: en un encuentro el cuadrado común es de UNA sola zona (la del paño más grueso;
        a igual espesor, la más larga) y la otra empieza en su cara. `rangos`: (paño, a, b) sobre el eje del paño, en
        el orden de las zonas. Devuelve los tramos recortados (b − a < 5 cm: la zona quedó dentro de otra)."""
        orden = sorted(range(len(rangos)), key=lambda k: (-rangos[k][0].t, -(rangos[k][2] - rangos[k][1]), k))
        hechos: List[List[Tuple[float, float]]] = []
        out: List[Tuple[float, float]] = [(a, b) for _, a, b in rangos]
        for k in orden:
            p, a, b = rangos[k]
            ux, uy = p.dir
            nx, ny = -uy, ux
            for poly in hechos:
                ss = [(x - p.x1) * ux + (y - p.y1) * uy for x, y in poly]
                oo = [(x - p.x1) * nx + (y - p.y1) * ny for x, y in poly]
                if max(oo) <= -p.t / 2 + 0.5 or min(oo) >= p.t / 2 - 0.5:
                    continue
                qa, qb = min(ss), max(ss)
                if qb <= a + 0.5 or qa >= b - 0.5:
                    continue
                if qa <= a + 0.5:
                    a = max(a, qb)
                elif qb >= b - 0.5:
                    b = min(b, qa)
                elif qa - a >= b - qb:
                    b = qa
                else:
                    a = qb
            out[k] = (a, b)
            if b - a >= 5.0:
                hechos.append([(p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o)
                               for u, o in ((a, -p.t / 2), (b, -p.t / 2), (b, p.t / 2), (a, p.t / 2))])
        return out

    def armar(self, op: OpcionesArmado | None = None, s_zonas: Optional[Dict[str, float]] = None) -> "SeccionMuro":
        """Armado automático: un elemento de borde en cada extremo de cada paño (uno solo si el paño es corto y no le
        queda alma), sin solaparse en los encuentros, y malla de dos cortinas entre ellos. Las columnas de barras de
        cada borde quedan a una separación que permite estribos de largo ≤ 2 veces su ancho (ver disposicion_estribos);
        `s_zonas` la reduce en las zonas indicadas (diseno.armar_detallado: donde la cadena de estribos no cierra)."""
        op = op or OpcionesArmado()
        if op.esquema == "legado":
            return self._armar_legado(op)
        self.barras, self.zonas = [], []
        puntos: List[Tuple[float, float, str, str]] = []
        db_b = diam_barra(op.d_borde)
        de_b = diam_barra(op.d_estribo)
        r_b = op.rec_libre + de_b + db_b / 2      # al centro de barra del borde
        db_m = diam_barra(op.d_malla)
        armado_h = "exterior" if op.armado_h == "exterior" else "interior"
        # con la horizontal por fuera, la vertical de la malla va un diámetro horizontal más adentro
        r_m = op.rec_libre + (diam_barra(op.d_malla_h) if armado_h == "exterior" else 0.0) + db_m / 2
        # 1) Tramos crudos de las zonas de cada paño: dos extremos, o uno solo en todo el paño si no queda alma útil
        crudos: List[Tuple[Panel, float, float, int, str]] = []
        for p in self.paneles:
            # Concreto continuo en la franja del paño: incluye el cuadrado de un encuentro aunque los ejes no se crucen
            s0, s1 = self.tramo_corte(p)
            e1, e2 = max(0.0, -s0), max(0.0, s1 - p.largo)
            lb = op.largo_de(p.t)
            if (s1 - s0) <= 2 * lb + self.profundidad_encuentro(p, 0) + self.profundidad_encuentro(p, 1) + max(op.s_malla, 15.0):
                libre = 0 if e1 <= 0 else 1 if e2 <= 0 else 0
                crudos.append((p, s0, s1, libre, "extremo" if min(e1, e2) <= 0 else "encuentro"))
            else:
                # En un encuentro el largo se mide desde la cara del paño que llega: si el cuadrado común queda para
                # la otra zona, a esta le quedan lb; si queda para ella, lb más el cuadrado
                d1, d2 = self.profundidad_encuentro(p, 0), self.profundidad_encuentro(p, 1)
                crudos.append((p, s0, s0 + lb + d1, 0, "encuentro" if d1 > 0 else "extremo"))
                crudos.append((p, s1 - lb - d2, s1, 1, "encuentro" if d2 > 0 else "extremo"))
        # 2) Sin solapes en los encuentros
        tramos = self.recortar_zonas([(p, a, b) for p, a, b, _, _ in crudos])
        ocupado: Dict[str, List[Tuple[float, float]]] = {}
        nz = 0
        for (p, a0, b0, extremo, tipo), (a, b) in zip(crudos, tramos):
            if b - a < 5.0:
                continue
            ux, uy = p.dir
            nx, ny = -uy, ux
            nz += 1
            zid = f"B{nz}"
            ocupado.setdefault(p.id, []).append((a, b))
            esq = [(a, -p.t / 2), (b, -p.t / 2), (b, p.t / 2), (a, p.t / 2)]
            poly = [[p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o] for u, o in esq]
            # Columnas: la separación pedida, o menor para que los estribos encadenados queden de largo ≤ 2·ancho
            ancho = p.t - 2 * op.rec_libre - de_b
            extra = db_b + de_b
            ia, ib = a + r_b, max(a + r_b, b - r_b)
            s_col = op.s_borde
            if (ib - ia) + extra > 2 * ancho + 1e-6:
                s_col = max(7.5, min(op.s_borde, (2 * ancho - extra) / 2))
            if s_zonas and zid in s_zonas:
                s_col = min(s_col, s_zonas[zid])
            self.zonas.append(ZonaBorde(
                zid, p.id, poly, b0 - a0, p.t, op.d_borde, tipo,
                d_esquina=op.d_borde, d_borde_b=op.d_borde, d_borde_L=op.d_borde,
                s_b=op.s_borde, s_L=round(s_col, 1), d_estribo=op.d_estribo,
                s_estribo=12.5, rec_libre=op.rec_libre, con_barras=True,
                n_estribos_cerrados=1, extremo=extremo,
            ))
            # barras del borde: filas repartidas en el espesor cada ≤ s_borde (la misma regla de la app) y columnas
            # cada ≤ s_col; las filas intermedias solo en las columnas extremas, salvo que las caras queden a más de
            # hx máx = mín(35, 2t/3): entonces en todas, para que cada estribo lleve su grapa a lo largo (18.10.6.4)
            o_max = max(0.0, p.t / 2 - r_b)
            n_b = max(1, int(math.ceil(2 * o_max / op.s_borde - 1e-9))) if o_max > 0 else 1
            filas = [-o_max + 2 * o_max * j / n_b for j in range(n_b + 1)]
            medias_todas = 2 * o_max > 35.0 + 1e-6      # caras a más de 35 cm (E.060 21.6.4.3): fila media en todas
            columnas = self.columnas_borde(p, ia, ib, r_b, s_col)
            n = len(columnas) - 1
            for k, u in enumerate(columnas):
                for o in filas:
                    if o not in (filas[0], filas[-1]) and 0 < k < n and not medias_todas:
                        continue
                    puntos.append((p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o, op.d_borde, zid))
        for p in self.paneles:
            ux, uy = p.dir
            nx, ny = -uy, ux
            e1 = self._extension(p, p.x1, p.y1)
            e2 = self._extension(p, p.x2, p.y2)
            # malla en los tramos de alma que dejan las zonas: separación ≤ la pedida, ρv ≥ 0.25 % y ≤ 3t, 40 cm
            s_rho = 2.5 * math.floor(max(op.cortinas, 1) * area_barra(op.d_malla) / (0.0025 * p.t) / 2.5)
            s_m = max(10.0, min(op.s_malla, s_rho, 3 * p.t, 40.0))
            # la horizontal (corte) con la misma regla y su diámetro: ρh ≥ 0.25 %, ≤ 3t, 40 cm
            s_rho_h = 2.5 * math.floor(max(op.cortinas, 1) * area_barra(op.d_malla_h) / (0.0025 * p.t) / 2.5)
            p.d_malla_v, p.s_malla_v = op.d_malla, s_m
            p.d_malla_h, p.s_malla_h = op.d_malla_h, max(10.0, min(op.s_malla, s_rho_h, 3 * p.t, 40.0))
            p.cortinas = op.cortinas
            p.armado_h = armado_h
            filas = [-(p.t / 2 - r_m), p.t / 2 - r_m] if op.cortinas >= 2 else [0.0]
            # Alma: entre las caras de los paños que llegan, fuera de toda zona de borde (suya o del paño que llega)
            cubiertos = []
            for z in self.zonas:
                ss = [(x - p.x1) * ux + (y - p.y1) * uy for x, y in z.poligono]
                oo = [(x - p.x1) * nx + (y - p.y1) * ny for x, y in z.poligono]
                if max(oo) > -p.t / 2 + 0.5 and min(oo) < p.t / 2 - 0.5:
                    cubiertos.append((min(ss), max(ss)))
            libres, cur, fin = [], e1, p.largo - e2
            for a, b in sorted(cubiertos):
                if a > cur + 1e-6:
                    libres.append((cur, min(a, fin)))
                cur = max(cur, b)
            if fin > cur + 1e-6:
                libres.append((cur, fin))
            libres = [(a, b) for a, b in libres if b - a > 1e-6]
            for a, b in libres:
                if op.malla_desde_borde:
                    posiciones = posiciones_malla(a, b, s_m)
                else:
                    n = max(1, int(math.ceil((b - a) / s_m - 1e-9))) if b - a > s_m * 0.5 else 0
                    posiciones = [a + (b - a) * k / n for k in range(1, n)]
                for u in posiciones:
                    for o in filas:
                        puntos.append((p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o, op.d_malla, "malla"))
        # sin duplicados (encuentros): se queda la de mayor diámetro
        unicos: List[Tuple[float, float, str, str]] = []
        cerca = 0.6 * min(op.s_borde, op.s_malla) * 0.5
        for pt in sorted(puntos, key=lambda q: -area_barra(q[2])):
            x, y = pt[0], pt[1]
            if all(abs(x - q[0]) > cerca or abs(y - q[1]) > cerca or math.hypot(x - q[0], y - q[1]) > cerca for q in unicos):
                if self.geom.contains(Point(x, y)):
                    unicos.append(pt)
        unicos.sort(key=lambda q: (round(q[0], 1), round(q[1], 1)))
        self.barras = [Barra(i + 1, x, y, d, z) for i, (x, y, d, z) in enumerate(unicos)]
        return self


    def _armar_legado(self, op: OpcionesArmado) -> "SeccionMuro":
        """Armado de las secciones de validación (no cambiar: SAP2000 y la hoja se calcularon con él): zonas en los dos
        extremos de cada paño, que se solapan en los encuentros, y malla de dos cortinas entre ellas."""
        self.barras, self.zonas = [], []
        puntos: List[Tuple[float, float, str, str]] = []
        db_b = diam_barra(op.d_borde)
        r_b = op.rec_libre + diam_barra(op.d_estribo) + db_b / 2
        db_m = diam_barra(op.d_malla)
        armado_h = "interior"   # las secciones de validación se armaron con la horizontal por dentro
        r_m = op.rec_libre + (diam_barra(op.d_malla_h) if armado_h == "exterior" else 0.0) + db_m / 2
        nz = 0
        for p in self.paneles:
            ux, uy = p.dir
            nx, ny = -uy, ux
            e1 = self._extension(p, p.x1, p.y1)
            e2 = self._extension(p, p.x2, p.y2)
            s0, s1 = -e1, p.largo + e2
            lb = op.largo_de(p.t)
            zonas_p: List[Tuple[float, float]] = []
            for extremo, e in ((0, e1), (1, e2)):
                tipo = "encuentro" if e > 0 else "extremo"
                a, b = (s0, min(s0 + lb + e, s1)) if extremo == 0 else (max(s1 - lb - e, s0), s1)
                zonas_p.append((a, b))
                nz += 1
                zid = f"B{nz}"
                esq = [(a, -p.t / 2), (b, -p.t / 2), (b, p.t / 2), (a, p.t / 2)]
                poly = [[p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o] for u, o in esq]
                self.zonas.append(ZonaBorde(
                    zid, p.id, poly, b - a, p.t, op.d_borde, tipo,
                    d_esquina=op.d_borde, d_borde_b=op.d_borde, d_borde_L=op.d_borde,
                    s_b=op.s_borde, s_L=op.s_borde, d_estribo=op.d_estribo,
                    s_estribo=12.5, rec_libre=op.rec_libre, con_barras=True,
                    n_estribos_cerrados=1 if (b - a) <= 60.0 else 2, extremo=extremo,
                ))
                filas = [-(p.t / 2 - r_b), p.t / 2 - r_b]
                if p.t - 2 * r_b > 2 * op.s_borde:
                    filas.insert(1, 0.0)
                ia, ib = a + r_b, b - r_b
                n = max(1, int(math.ceil((ib - ia) / op.s_borde - 1e-9)))
                for k in range(n + 1):
                    u = ia + (ib - ia) * k / n
                    for o in filas:
                        if o not in (filas[0], filas[-1]) and 0 < k < n:
                            continue
                        puntos.append((p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o, op.d_borde, zid))
            a, b = zonas_p[0][1], zonas_p[1][0]
            s_rho = 2.5 * math.floor(max(op.cortinas, 1) * area_barra(op.d_malla) / (0.0025 * p.t) / 2.5)
            s_m = max(10.0, min(op.s_malla, s_rho, 3 * p.t, 40.0))
            s_rho_h = 2.5 * math.floor(max(op.cortinas, 1) * area_barra(op.d_malla_h) / (0.0025 * p.t) / 2.5)
            p.d_malla_v, p.s_malla_v = op.d_malla, s_m
            p.d_malla_h, p.s_malla_h = op.d_malla_h, max(10.0, min(op.s_malla, s_rho_h, 3 * p.t, 40.0))
            p.cortinas = op.cortinas
            p.armado_h = armado_h
            filas = [-(p.t / 2 - r_m), p.t / 2 - r_m] if op.cortinas >= 2 else [0.0]
            if op.malla_desde_borde:
                posiciones = posiciones_malla(a, b, s_m)
            else:
                n = max(1, int(math.ceil((b - a) / s_m - 1e-9))) if b - a > s_m * 0.5 else 0
                posiciones = [a + (b - a) * k / n for k in range(1, n)]
            for u in posiciones:
                for o in filas:
                    puntos.append((p.x1 + ux * u + nx * o, p.y1 + uy * u + ny * o, op.d_malla, "malla"))
        unicos: List[Tuple[float, float, str, str]] = []
        for pt in sorted(puntos, key=lambda q: -area_barra(q[2])):
            if all(math.hypot(pt[0] - q[0], pt[1] - q[1]) > 0.6 * min(op.s_borde, op.s_malla) * 0.5 for q in unicos):
                if self.geom.contains(Point(pt[0], pt[1])):
                    unicos.append(pt)
        unicos.sort(key=lambda q: (round(q[0], 1), round(q[1], 1)))
        self.barras = [Barra(i + 1, x, y, d, z) for i, (x, y, d, z) in enumerate(unicos)]
        return self


# ------------------------------------------------------------------ fábricas
def seccion_rectangular(largo_cm: float, espesor_cm: float, nombre: str = "") -> SeccionMuro:
    return SeccionMuro([Panel("P1", -largo_cm / 2, 0.0, largo_cm / 2, 0.0, espesor_cm)], nombre=nombre)


def unir_colineales(placas: Sequence[Dict[str, Any]], tol: float = 0.01, grados: float = 0.5) -> List[Dict[str, Any]]:
    """Un muro partido en varios shells (discretizado) es un solo muro: los paños del mismo espesor, alineados en la misma
    recta y que se tocan o se superponen se unen en un paño continuo (id del primero). Coordenadas en m."""
    out = [dict(p) for p in placas]
    cos_tol = math.cos(math.radians(grados))
    unidos = True
    while unidos:
        unidos = False
        for i in range(len(out)):
            a = out[i]
            La = math.hypot(a["x2"] - a["x1"], a["y2"] - a["y1"])
            if La < 1e-9:
                continue
            ux, uy = (a["x2"] - a["x1"]) / La, (a["y2"] - a["y1"]) / La
            for j in range(i + 1, len(out)):
                b = out[j]
                if abs(float(a["espesor"]) - float(b["espesor"])) > 1e-3:
                    continue
                Lb = math.hypot(b["x2"] - b["x1"], b["y2"] - b["y1"])
                if Lb < 1e-9 or abs(ux * (b["x2"] - b["x1"]) / Lb + uy * (b["y2"] - b["y1"]) / Lb) < cos_tol:
                    continue
                d = [(b["x1"] - a["x1"], b["y1"] - a["y1"]), (b["x2"] - a["x1"], b["y2"] - a["y1"])]
                if max(abs(-uy * dx + ux * dy) for dx, dy in d) > tol:
                    continue
                ts = [ux * dx + uy * dy for dx, dy in d]
                if min(ts) > La + tol or max(ts) < -tol:
                    continue
                t0, t1 = min(0.0, *ts), max(La, *ts)
                a.update(x1=a["x1"] + ux * t0, y1=a["y1"] + uy * t0, x2=a["x1"] + ux * t1, y2=a["y1"] + uy * t1)
                del out[j]
                unidos = True
                break
            if unidos:
                break
    return out


def seccion_desde_placas(placas: Sequence[Dict[str, Any]], angulo: float | None = None,
                         nombre: str = "") -> SeccionMuro:
    """Sección de un pier a partir de sus paños en planta (PlacaDTO: x1, y1, x2, y2 en m, espesor en m).

    angulo: eje local 2 respecto del X global (grados). Sin dato, el del paño más largo, en [0, 180).
    """
    if not placas:
        raise ValueError("El pier no tiene paños.")
    placas = unir_colineales(placas)
    if angulo is None:
        larga = max(placas, key=lambda p: math.hypot(p["x2"] - p["x1"], p["y2"] - p["y1"]))
        angulo = math.degrees(math.atan2(larga["y2"] - larga["y1"], larga["x2"] - larga["x1"])) % 180.0
    a = math.radians(angulo)
    ca, sa = math.cos(a), math.sin(a)
    X0 = sum((p["x1"] + p["x2"]) / 2 for p in placas) / len(placas)
    Y0 = sum((p["y1"] + p["y2"]) / 2 for p in placas) / len(placas)

    def loc(X: float, Y: float) -> Tuple[float, float]:
        dx, dy = (X - X0) * 100.0, (Y - Y0) * 100.0
        return dx * ca + dy * sa, -dx * sa + dy * ca

    paneles = []
    for i, p in enumerate(placas):
        x1, y1 = loc(p["x1"], p["y1"])
        x2, y2 = loc(p["x2"], p["y2"])
        paneles.append(Panel(str(p.get("id", i + 1)), x1, y1, x2, y2, float(p["espesor"]) * 100.0))
    sec = SeccionMuro(paneles, nombre=nombre, angulo=angulo)
    dx, dy = sec.desplazamiento
    # origen global (m) del centroide
    sec.origen = (X0 + (dx * ca - dy * sa) / 100.0, Y0 + (dx * sa + dy * ca) / 100.0)
    return sec


def seccion_desde_dict(d: Dict[str, Any]) -> SeccionMuro:
    """Reconstruye una sección editada (paneles, zonas y barras ya en el sistema local centrado)."""
    kp = set(Panel.__dataclass_fields__)
    kz = set(ZonaBorde.__dataclass_fields__)
    paneles = [Panel(**{k: v for k, v in p.items() if k in kp}) for p in d["paneles"]]
    zonas = [ZonaBorde(**{k: v for k, v in z.items() if k in kz}) for z in d.get("zonas", [])]
    barras = [Barra(int(b.get("id", i + 1)), float(b["x"]), float(b["y"]), b["d"], b.get("zona", ""))
              for i, b in enumerate(d.get("barras", []))]
    sec = SeccionMuro(paneles, barras=barras, zonas=zonas, nombre=d.get("nombre", ""),
                      angulo=float(d.get("angulo", 0.0)), origen=tuple(d.get("origen", (0.0, 0.0))))
    # la sección ya venía centrada: deshacer el desplazamiento si el centroide cambió por redondeos
    return sec
