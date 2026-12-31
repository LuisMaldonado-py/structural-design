# -*- coding: utf-8 -*-
"""Sección de columna dibujada en la app (contorno y barras cualesquiera): diagrama y superficie de interacción y cortante
por capacidad con su resistencia ϕVn. Análogo a las secciones dibujadas de placas, sin ETABS.

Usa el mismo motor de las columnas (``interaccion.MotorInteraccion``), con las hipótesis de la curva «Design-Code» del
Section Designer de SAP2000: εcu = 0.003, Whitney 0.85·f'c en a = β1·c, acero elastoplástico, se descuenta el concreto
desplazado por las barras, momentos respecto del centroide bruto y tope 0.80·Po. Curva de diseño: E.060 9.3.2.2.

Ejes: 2 ∥ X y 3 ∥ Y, como en las columnas de ETABS (Mx = M22, lo genera SY; My = M33, SX). cm, tonf y tonf·m; P > 0 en
compresión. No calcula momento-curvatura. Las columnas del modelo de forma «P» (trapecio, H, polígono…) usan esta misma sección
y además verifican su confinamiento (columna_libre.py): sus paneles hacen de brazos, como en T y L.

Resistencia al corte (E.060 11.3), con las funciones de las columnas del modelo: en cada dirección la sección se parte en
franjas paralelas al cortante por las ordenadas de sus vértices. Cada franja aporta Vc y Vs con su ancho bw, su d y las ramas
que la cruzan completa, y se suman; en una rectangular, T o L son los mismos rectángulos «principal» y «secundario».
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from .cargas import CargasServicio, Fuerzas, combinaciones
from .config import OpcionesDiseno, ParametrosMotor, Sistema, TipoSeccion, acero
from .confinamiento import espaciamiento
from .cortante import FilaCapacidad, cortante_diseno, gobernante, resistencia
from .diseno import _s_por_corte, _s_por_vs_alto, motor_de
from .esbeltez import magnificar
from .estribos import Rama, area_en_corte, extension_armada, tramo_de_corte
from .flexocompresion import ResultadoBiaxial, biaxial, momento_a_P, uniaxial
from .geometria import Rect
from .materiales import Materiales
from .secciones import Barra, RectCorte, Seccion

CASOS = ("CM", "CV", "SX", "SY")
CASO_VERTICAL = "SZ"                     # sismo vertical, solo si una columna del modelo lo trae
EXTREMOS = ("inf", "sup")
RHO_MIN, RHO_MAX = 0.01, 0.06            # E.060 10.9.1
AREA_MINIMA = 100.0                      # cm²
PENDIENTE_EJE = 0.2                      # un lado de estribo con menos inclinación cuenta entero en su eje
FRANJA_DELGADA = 15.0                    # cm: una franja menor (chaflán, resalte) no es un panel con sus propias ramas
ANGULO_APOYO = 135.0                     # E.060 7.10.5.3: ángulo interior máximo de la esquina que apoya una barra
Punto = Tuple[float, float]


@dataclass
class Panel(Rect):
    """Panel convexo de lados inclinados: su caja y su polígono (shapely)."""
    pol: Any = None

    def contiene(self, x: float, y: float, tol: float = 1e-6) -> bool:
        from shapely.geometry import Point
        return self.pol.distance(Point(x, y)) <= tol

    def poligono(self) -> np.ndarray:
        return np.array(self.pol.exterior.coords[:-1])

    def extension_nucleo(self, nucleo: np.ndarray, eje: int) -> float:
        """Largo del núcleo dentro del panel, en X (eje 0) o Y (eje 1)."""
        from shapely.geometry import Polygon
        q = Polygon(nucleo).intersection(self.pol)
        return 0.0 if q.is_empty else float(q.bounds[eje + 2] - q.bounds[eje])


class SeccionLibre(Seccion):
    """Contorno poligonal (o círculo de diámetro D centrado en el origen) con barras puntuales."""
    tipo = TipoSeccion.DIBUJADA

    def __init__(self, contorno: Sequence[Punto], barras: Sequence[Dict[str, Any]], D: float = 0.0, rc: float = 0.0,
                 estribo: str = 'Ø3/8"') -> None:
        self.D = float(D)
        self._pedido = (contorno, barras)
        self._franjas: Dict[str, List[RectCorte]] = {}
        self._reales: Dict[int, Rect] = {}           # por franja (id): hasta dónde llega de verdad cada franja de lados inclinados
        self._brazos: List[Rect] = []
        self._av: Dict[Tuple[Any, ...], List[float]] = {}
        super().__init__(float(rc), estribo, 0)

    def _construir(self) -> None:
        contorno, barras = self._pedido
        if self.D > 0:
            t = np.linspace(0.0, 2.0 * math.pi, 180, endpoint=False)
            self.contorno = np.column_stack([self.D / 2 * np.cos(t), self.D / 2 * np.sin(t)])
        else:
            self.contorno = np.array(contorno_valido(contorno))
        self.nucleo = _hacia_adentro(self.contorno, self.rc)
        self.barras = [Barra(float(b["x"]), float(b["y"]), str(b["d"]), "") for b in barras]

    def _numerar(self) -> None:
        for k, b in enumerate(self.barras, start=1):       # el orden de la app
            b.numero = k

    @property
    def es_circular(self) -> bool:
        return self.D > 0

    @property
    def ag(self) -> float:
        return math.pi * self.D ** 2 / 4 if self.es_circular else super().ag

    @property
    def centroide(self) -> Punto:
        return (0.0, 0.0) if self.es_circular else super().centroide

    @property
    def designacion(self) -> str:
        return f"D{self.D:g}" if self.es_circular else "Dibujada"

    # --- cortante ------------------------------------------------------------
    def rects_corte(self, direccion: str) -> List[RectCorte]:
        """Franjas paralelas al cortante, la de mayor largo primero. Las de igual largo y d van juntas (las dos alas de una T)."""
        if self.es_circular:
            return [RectCorte("Sección", [Rect(-self.D / 2, -self.D / 2, self.D / 2, self.D / 2)], direccion)]
        if direccion not in self._franjas:
            grupos: List[RectCorte] = []
            for f, recta, real in _franjas(self.contorno, direccion):
                self._reales[id(f)] = real
                # d hasta la barra más alejada, como en las columnas; con lados inclinados, 0.8 del largo medio, como en 11.3.3
                d = self._d_corte([f], direccion) if recta else None
                q = RectCorte("", [f], direccion, d)
                if d is None or d < 0.6 * q.largo:            # sin barras en sus dos lados: hasta la parte armada de la sección
                    a, b = extension_armada(self, f, direccion)
                    lo, hi = (f.x0, f.x1) if direccion == "X" else (f.y0, f.y1)
                    q.d_real = min(0.8 * q.largo, hi - a, b - lo)
                igual = next((g for g in grupos if abs(g.largo - q.largo) < 0.1 and abs(g.d - q.d) < 0.1), None)
                if igual:
                    igual.piezas.append(f)
                else:
                    grupos.append(q)
            grupos.sort(key=lambda g: (-round(g.largo, 1), -g.area))
            for k, g in enumerate(grupos):
                g.rol = "Sección" if len(grupos) == 1 else "Principal" if k == 0 else f"Secundario{f' {k}' if len(grupos) > 2 else ''}"
            self._franjas[direccion] = grupos
        return self._franjas[direccion]

    @property
    def dim_min(self) -> float:
        """Menor dimensión. Contorno convexo (trapecio, polígono): su menor ancho en cualquier dirección. Con paneles (T, L, C): el
        menor largo de las franjas con barras en las dos direcciones, que es su menor espesor. Un resalte o un chaflán sin acero no es
        la menor dimensión de la columna."""
        if self.es_circular:
            return self.D
        if _es_convexo(self.contorno):
            return self._geo("lado_menor", self.contorno, _ancho_minimo)
        return max(min([self._largo_menor(), *(_ancho_minimo(b.poligono()) for b in self.brazos())]), 5.0)      # brazos inclinados

    @property
    def d_corto(self) -> float:
        """Para el tope d/2 de 11.5.5.1: con el largo de la franja menor, que en un trapecio resiste con menos d que su ancho."""
        return self._largo_menor() - self.inset(max((b.diametro for b in self.barras), key=lambda d: acero(d).db))

    def _largo_menor(self) -> float:
        """El menor largo de las franjas de cortante con barras."""
        gs = [g for d in ("X", "Y") for g in self.rects_corte(d)]
        con_barras = [g for g in gs if any(_fuera(p, (b.x, b.y)) < 1e-6 for p in g.piezas for b in self.barras)]
        return max(min(g.largo for g in con_barras or gs), 5.0)

    def av_corte(self, elementos: Sequence["PiezaTransversal"], direccion: str) -> List[float]:
        """Área de las ramas paralelas a la dirección en cada franja, con la regla de estribos.av_por_rectangulo: las que
        cruzan el corte más desfavorable de cada una; en la circular, todas. Memorizada: el diseño la pide en cada combinación."""
        clave = (direccion, *((e.tipo, e.diametro, *(v for p in e.puntos for v in p)) for e in elementos))
        if clave not in self._av:
            self._av[clave] = self._av_corte(elementos, direccion)
        return self._av[clave]

    def _av_corte(self, elementos: Sequence["PiezaTransversal"], direccion: str) -> List[float]:
        if self.es_circular:
            return [sum(r[3] for e in elementos for d, _, r in e.ramas_libres() if d == direccion)]
        rects = self.rects_corte(direccion)
        ramas = self.ramas_en(elementos, direccion)
        piezas = [(i, p) for i, r in enumerate(rects) for p in r.piezas]
        tramos = [tramo_de_corte(self, self._reales[id(p)], direccion) for _, p in piezas]
        grupos: List[List[Tuple[Punto, Rama]]] = [[] for _ in piezas]
        for medio, r in ramas:
            grupos[min(range(len(piezas)), key=lambda j: _fuera(piezas[j][1], medio))].append((medio, r))
        self._pasar_delgadas(rects, piezas, tramos, grupos, direccion)
        av = [0.0] * len(rects)
        for (i, _), rs, tramo in zip(piezas, grupos, tramos):
            av[i] += area_en_corte([r for _, r in rs], *tramo)
        return av

    def ramas_en(self, elementos: Sequence["PiezaTransversal"], direccion: str, grapa_entera: bool = True) -> List[Tuple[Punto, Rama]]:
        """(punto medio, rama) de las paralelas a la dirección. Una grapa inclinada cuenta entera en su eje (cortante) o, sin
        ``grapa_entera``, por su proyección (Ash)."""
        return [(medio, self._hasta_la_cara(r, direccion) if e.tipo == "Grapa" else r)
                for e in elementos for d, medio, r in e.ramas_libres(grapa_entera) if d == direccion]

    # --- confinamiento -------------------------------------------------------
    def brazos(self) -> List[Rect]:
        """Paneles de la sección, como los brazos de T y L (se traslapan en el encuentro); un contorno convexo es uno solo."""
        if not self._brazos:
            self._brazos = [self.caja] if self.es_circular or _es_convexo(self.contorno) else (
                list(_paneles(tuple(map(tuple, self.contorno.tolist())), tuple((b.x, b.y) for b in self.barras))) or [self.caja])
        return self._brazos

    def marcar_esquinas(self) -> None:
        """Grupo de cada barra, con los nombres de las columnas T y L: «Esquinas» del contorno e «Intersección» de sus paneles (la
        esquina entrante y donde cierra el estribo de un panel contra la cara del otro). Una esquina abierta más de 135° no lo es."""
        for b in self.barras:
            b.grupo = "Caras"
        brazos = self.brazos()
        for pol, exterior in [(r.poligono(), False) for r in (brazos if len(brazos) > 1 else [])] + [(self.contorno, True)]:
            for i in range(len(pol)):
                a, p, q = pol[i - 1], pol[i], pol[(i + 1) % len(pol)]
                u, v = (p - a) / np.linalg.norm(p - a), (q - p) / np.linalg.norm(q - p)
                giro = math.degrees(math.atan2(u[0] * v[1] - u[1] * v[0], float(u @ v)))
                if abs(giro) < 180.0 - ANGULO_APOYO - 1.0:
                    continue
                normales = np.array([[-u[1], u[0]], [-v[1], v[0]]])               # hacia adentro (antihorario)
                punto = lambda e: np.linalg.solve(normales, normales @ p + e)   # noqa: E731
                b = self.barra_cercana(*punto(self.inset('Ø3/4"')))
                if math.dist((b.x, b.y), punto(self.inset(b.diametro))) < 2.0:
                    b.grupo = "Esquinas" if exterior and giro > 0 else "Intersección"

    def _hasta_la_cara(self, r: Rama, direccion: str) -> Rama:
        """Una grapa que termina en la cara inclinada de su franja la abraza en todo su ancho, como el estribo que se cierra
        contra ella: llega hasta el extremo de la franja."""
        from shapely.geometry import LineString, Polygon
        en_x = direccion == "X"
        for q in (p for g in self.rects_corte(direccion) for p in g.piezas):
            caja = self._reales[id(q)]
            (a, b), (lo, hi) = ((caja.x0, caja.x1), (caja.y0, caja.y1)) if en_x else ((caja.y0, caja.y1), (caja.x0, caja.x1))
            if caja is q or not (lo <= r[0] <= hi and a <= (r[1] + r[2]) / 2 <= b):
                continue
            corte = Polygon(self.contorno).intersection(LineString([(a - 1, r[0]), (b + 1, r[0])] if en_x else [(r[0], a - 1), (r[0], b + 1)]))
            for g in getattr(corte, "geoms", [corte]):
                c0, c1 = (g.bounds[0], g.bounds[2]) if en_x else (g.bounds[1], g.bounds[3])
                if c0 <= (r[1] + r[2]) / 2 <= c1:
                    cs = [(z.x if en_x else z.y) for z in self.barras if caja.contiene(z.x, z.y)] or [r[1], r[2]]
                    # Termina en la cara si no está más lejos de ella que la barra extrema de la franja del borde de su caja
                    return (r[0], a if r[1] - c0 <= min(cs) - a + 1.0 else r[1], b if c1 - r[2] <= b - max(cs) + 1.0 else r[2], r[3])
        return r

    @staticmethod
    def _pasar_delgadas(rects: List[RectCorte], piezas: List[Tuple[int, Rect]], tramos: List[Tuple[float, float]],
                        grupos: List[List[Tuple[Punto, Rama]]], direccion: str) -> None:
        """Las ramas que caen en una franja delgada (un chaflán, un resalte) son de la franja vecina: la de mayor d entre las que
        cruzan enteras. Se queda con las suyas un ala delgada: más larga que sus vecinas y con ramas que la cruzan, o corta y con
        ramas que solo la cruzan a ella."""
        ancho = [p.alto if direccion == "X" else p.ancho for _, p in piezas]
        d = [rects[i].d for i, _ in piezas]
        gruesas = [j for j in range(len(piezas)) if ancho[j] >= FRANJA_DELGADA - 1e-6]
        cambios: List[Tuple[int, Tuple[Punto, Rama]]] = []
        for k in (k for k in range(len(piezas)) if k not in gruesas and grupos[k] and gruesas):
            vecinas = [j for j in gruesas if _se_tocan(piezas[j][1], piezas[k][1])]
            if d[k] > max(d[j] for j in vecinas or gruesas) + 1.0 and area_en_corte([r for _, r in grupos[k]], *tramos[k]) > 0:
                continue
            propias = []
            for medio, r in grupos[k]:
                cruza = [j for j in vecinas if area_en_corte([r], *tramos[j]) > 0]
                if cruza:
                    j = max(cruza, key=lambda q: d[q])
                elif area_en_corte([r], *tramos[k]) > 0:
                    propias.append((medio, r))
                    continue
                else:
                    j = min(vecinas, key=lambda q: d[q]) if vecinas else min(gruesas, key=lambda q: _fuera(piezas[q][1], medio))
                cambios.append((j, (medio, r)))
            grupos[k] = propias
        for j, r in cambios:
            grupos[j].append(r)


@dataclass
class PiezaTransversal:
    """Estribo, grapa, rombo o zuncho tal como se dibuja: sus esquinas en el centro de las barras."""
    tipo: str
    puntos: List[Punto]
    diametro: str
    nombre: str = ""                             # «Estribo principal…»: el perimetral de un panel

    @property
    def ab(self) -> float:
        return acero(self.diametro).area

    def vertices(self, sec: Seccion) -> np.ndarray:
        return np.array(self.puntos, dtype=float)

    def ash(self, sec: Seccion) -> Tuple[float, float]:
        """(Ash en X, Ash en Y): suma de ramas paralelas a cada eje."""
        r = [(d, q[3]) for d, _, q in self.ramas_libres(False)]
        return sum(a for d, a in r if d == "X"), sum(a for d, a in r if d == "Y")

    def apoyos(self) -> List[Punto]:
        """Puntos que dan apoyo lateral: los extremos de una grapa y las esquinas de un estribo de hasta 135° (E.060 7.10.5.3)."""
        if self.tipo != "Estribo":
            return self.puntos
        out: List[Punto] = []
        for k, p in enumerate(self.puntos):
            a, b = self.puntos[k - 1], self.puntos[(k + 1) % len(self.puntos)]
            u, v = (a[0] - p[0], a[1] - p[1]), (b[0] - p[0], b[1] - p[1])
            if abs(math.degrees(math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]))) <= ANGULO_APOYO + 1.0:
                out.append(p)
        return out

    def ramas_libres(self, grapa_entera: bool = True) -> List[Tuple[str, Punto, Rama]]:
        """(dirección, punto medio, rama) de cada lado, con la regla de estribos.ElementoTransversal: una grapa cuenta entera
        en el eje al que más se aproxima (sin ``grapa_entera``, por su proyección en él) y un lado inclinado, por su proyección
        en cada eje. La rama que se cierra contra un
        lado algo inclinado (a menos de 45° del otro eje) llega hasta donde ese lado termina: la abraza en todo ese ancho,
        y ahí ya no se suma la proyección de ese lado."""
        ab = acero(self.diametro).area
        if self.tipo == "Zuncho":
            return [(d, (0.0, 0.0), (0.0, -math.inf, math.inf, 2 * ab)) for d in ("X", "Y")]
        grapa = self.tipo == "Grapa"
        out: List[Tuple[str, Punto, Rama]] = []
        n = len(self.puntos)
        for k in range(1 if grapa else n):
            p, q = self.puntos[k], self.puntos[(k + 1) % n]
            dx, dy = abs(q[0] - p[0]), abs(q[1] - p[1])
            L, medio = math.hypot(dx, dy), ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)
            if L < 1e-6:
                continue
            xs, ys = [p[0], q[0]], [p[1], q[1]]
            if self.tipo == "Estribo":
                for a, o, b in ((p, q, self.puntos[k - 1]), (q, p, self.puntos[(k + 2) % n])):      # sus dos lados vecinos
                    xs += [b[0]] if _alarga(a, o, b, 0) else []
                    ys += [b[1]] if _alarga(a, o, b, 1) else []
            en_x, en_y = (medio[1], min(xs), max(xs)), (medio[0], min(ys), max(ys))
            if grapa and not grapa_entera:
                out += [(d, medio, (*en, ab * proy / L)) for d, en, proy, otra in (("X", en_x, dx, dy), ("Y", en_y, dy, dx)) if proy >= otra]
            elif grapa or (self.tipo == "Estribo" and min(dx, dy) <= PENDIENTE_EJE * max(dx, dy)):
                out.append(("X", medio, (*en_x, ab)) if dx >= dy else ("Y", medio, (*en_y, ab)))
            else:
                fin = self.puntos[(k + 2) % n]
                out += [(d, medio, (*en, ab * proy / L)) for i, d, en, proy in ((0, "X", en_x, dx), (1, "Y", en_y, dy))
                        if self.tipo != "Estribo" or not (_alarga(p, self.puntos[k - 1], q, i) or _alarga(q, fin, p, i))]
        return out


def _fuera(r: Rect, p: Punto) -> float:
    """Distancia de un punto a un rectángulo (0 adentro)."""
    return math.hypot(max(r.x0 - p[0], 0.0, p[0] - r.x1), max(r.y0 - p[1], 0.0, p[1] - r.y1))


def _es_convexo(contorno: np.ndarray) -> bool:
    from shapely.geometry import Polygon
    pg = Polygon(contorno)
    return bool(pg.convex_hull.area <= 1.001 * pg.area)


def _ancho_minimo(poligono: Any) -> float:
    """Menor ancho entre dos rectas paralelas que lo encierran, en cualquier dirección: el lado menor de su rectángulo envolvente
    girado (apoyado en uno de sus lados; el de área mínima no sirve: un triángulo tiene tres iguales de lados distintos)."""
    from shapely.geometry import MultiPoint
    q = np.array(MultiPoint([tuple(p) for p in poligono]).convex_hull.exterior.coords)
    t = np.diff(q, axis=0)
    t = t[np.hypot(t[:, 0], t[:, 1]) > 1e-6]
    n = np.column_stack([-t[:, 1], t[:, 0]]) / np.hypot(t[:, 0], t[:, 1])[:, None]
    return float(np.ptp(q @ n.T, axis=0).min())


def _hacia_adentro(contorno: np.ndarray, rc: float) -> np.ndarray:
    """Núcleo: el contorno metido el recubrimiento (a la cara exterior del estribo). El propio contorno si no queda núcleo."""
    from shapely.geometry import Polygon
    from shapely.geometry.polygon import orient
    if rc <= 0:
        return contorno
    q = Polygon(contorno).buffer(-rc, join_style="mitre")
    partes = [g for g in getattr(q, "geoms", [q]) if g.area > 1.0]
    return np.array(orient(max(partes, key=lambda g: g.area)).exterior.coords[:-1]) if partes else contorno


@lru_cache(maxsize=64)
def _paneles(contorno: Tuple[Punto, ...], barras: Tuple[Punto, ...]) -> Tuple[Rect, ...]:
    """Los mayores paneles convexos del contorno: cada esquina entrante lo parte por la prolongación de sus dos lados (en T y L
    salen sus brazos completos). Un resalte sin barras de menos de 15 cm no es un panel. Vacío si son demasiados (un arco)."""
    from shapely.geometry import Point, Polygon
    from shapely.ops import unary_union
    pend, vistos, convexos = [Polygon(contorno)], set(), []
    grande = 4.0 * float(np.ptp(contorno, axis=0).max())
    while pend:
        c = pend.pop()
        clave = tuple(round(v, 1) for v in (*c.bounds, c.area, c.centroid.x, c.centroid.y))
        if clave in vistos:
            continue
        vistos.add(clave)
        if len(vistos) > 200:
            return ()
        pts = np.array(contorno_valido(c.exterior.coords[:-1])) if c.area > AREA_MINIMA else np.empty((0, 2))
        ts = [(b - a) / np.linalg.norm(b - a) for a, b in zip(pts, np.roll(pts, -1, axis=0))]
        v = next((i for i in range(len(ts)) if ts[i - 1][0] * ts[i][1] - ts[i - 1][1] * ts[i][0] < -0.02), None)
        if v is None:
            convexos += [c] if len(pts) else []
            continue
        for t in (ts[v - 1], ts[v]):
            p, n = pts[v], np.array([-t[1], t[0]])
            for lado in (n, -n):
                semiplano = Polygon([p - grande * t, p + grande * t, p + grande * (t + lado), p + grande * (lado - t)])
                q = c.intersection(semiplano)
                pend += [g for g in getattr(q, "geoms", [q]) if g.geom_type == "Polygon" and g.area > AREA_MINIMA / 2]
    paneles: List[Any] = []
    for c in sorted(convexos, key=lambda c: -c.area):
        if not any(q.buffer(0.5).contains(c) for q in paneles):
            paneles.append(c)
    for c in list(reversed(paneles)):                                   # del menor al mayor: lo que solo él cubre
        propio = c.difference(unary_union([q for q in paneles if q is not c]).buffer(0.05)) if len(paneles) > 1 else c
        partes = [g for g in getattr(propio, "geoms", [propio]) if g.geom_type == "Polygon" and g.area > 1.0]
        if not any(g.buffer(0.05).contains(Point(b)) for g in partes for b in barras) and all(_ancho_minimo(g.exterior.coords) < FRANJA_DELGADA for g in partes):
            paneles.remove(c)
    out: List[Rect] = []
    for c in paneles:
        caja = Rect(*(float(v) for v in c.bounds))
        out.append(caja if c.area >= 0.999 * caja.area else Panel(caja.x0, caja.y0, caja.x1, caja.y1, c))
    return tuple(out)


def _alarga(a: Punto, o: Punto, b: Punto, i: int) -> bool:
    """La rama o-a del eje i (0: X, 1: Y) se alarga hasta b: su lado vecino a-b sigue hacia afuera, a menos de 45° del otro eje."""
    u, v = (a[i] - o[i], abs(a[1 - i] - o[1 - i])), (b[i] - a[i], abs(b[1 - i] - a[1 - i]))
    return abs(u[0]) >= u[1] and v[1] > abs(v[0]) + 0.1 and u[0] * v[0] > 0


def _se_tocan(a: Rect, b: Rect) -> bool:
    return max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1) < 0.1


def _franjas(contorno: np.ndarray, direccion: str) -> List[Tuple[Rect, bool, Rect]]:
    """Franjas del contorno entre las ordenadas de sus vértices, paralelas a la dirección: (rectángulo, sus lados son rectos,
    su caja). Una franja de lados inclinados se toma con su largo medio, que conserva el área."""
    from shapely.geometry import Polygon, box
    k = 1 if direccion == "X" else 0                       # se corta por y para un cortante en X
    pg = Polygon(contorno)
    cortes: List[float] = []
    for v in sorted(float(p[k]) for p in contorno):
        if not cortes or v - cortes[-1] > 0.05:
            cortes.append(v)
    lo, hi = float(contorno[:, 1 - k].min()) - 1.0, float(contorno[:, 1 - k].max()) + 1.0
    out: List[Tuple[Rect, bool, Rect]] = []
    for a, b in zip(cortes, cortes[1:]):
        parte = pg.intersection(box(lo, a, hi, b) if k else box(a, lo, b, hi))
        for g in getattr(parte, "geoms", [parte]):
            if g.area < 1e-3 * (b - a):
                continue
            # Su caja, sin el filo de menos de 1 mm que deja un vértice casi alineado con otro
            e = min(0.1, (b - a) / 4)
            dentro = g.intersection(box(lo, a + e, hi, b - e) if k else box(a + e, lo, b - e, hi))
            x0, y0, x1, y1 = (g if dentro.is_empty else dentro).bounds
            u0, u1, largo = (x0, x1, g.area / (b - a)) if k else (y0, y1, g.area / (b - a))
            recta = largo >= 0.98 * (u1 - u0)
            if not recta:
                c = g.centroid.x if k else g.centroid.y
                u0, u1 = c - largo / 2, c + largo / 2
            r = Rect(u0, a, u1, b) if k else Rect(a, u0, b, u1)
            caja = r if recta else Rect(x0, a, x1, b) if k else Rect(a, y0, b, y1)
            # Dos franjas seguidas con los mismos extremos son una (un vértice del otro lado no la parte)
            previa = next((i for i, (q, s, _) in enumerate(out) if recta and s and (
                abs(q.x0 - r.x0) + abs(q.x1 - r.x1) + abs(q.y1 - r.y0) if k else abs(q.y0 - r.y0) + abs(q.y1 - r.y1) + abs(q.x1 - r.x0)) < 0.2), None)
            if previa is None:
                out.append((r, recta, caja))
            else:
                q = out[previa][0]
                junta = Rect(min(q.x0, r.x0), min(q.y0, r.y0), max(q.x1, r.x1), max(q.y1, r.y1))
                out[previa] = (junta, True, junta)
    return out


def contorno_valido(contorno: Sequence[Sequence[float]]) -> List[Punto]:
    """Contorno antihorario sin vértices repetidos ni alineados; error si se cruza o no encierra área."""
    from shapely.geometry import Polygon
    from shapely.geometry.polygon import orient
    if len(contorno) < 3:
        raise ValueError("La sección necesita al menos tres vértices.")
    pg = Polygon([(float(x), float(y)) for x, y in contorno])
    if not pg.is_valid:
        raise ValueError("Los lados de la sección se cruzan: corrija sus vértices.")
    if pg.area < AREA_MINIMA:
        raise ValueError(f"La sección es demasiado pequeña ({pg.area:.0f} cm²).")
    return _sin_alineados([(float(x), float(y)) for x, y in orient(pg).exterior.coords[:-1]])


def _sin_alineados(pts: List[Punto], tol: float = 1e-6) -> List[Punto]:
    out = list(pts)
    i = 0
    while i < len(out) and len(out) > 3:
        (ax, ay), (bx, by), (cx, cy) = out[i - 1], out[i], out[(i + 1) % len(out)]
        largo = math.hypot(cx - ax, cy - ay)
        if abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) <= tol * max(largo, 1.0):
            out.pop(i)
            i = max(i - 1, 0)
        else:
            i += 1
    return out


def unir_rectangulo(contorno: Sequence[Sequence[float]], rectangulo: Sequence[Sequence[float]]) -> List[Punto]:
    """Contorno de la unión de la sección con un rectángulo dado por dos esquinas opuestas."""
    from shapely.geometry import Polygon, box
    from shapely.geometry.polygon import orient
    (x1, y1), (x2, y2) = rectangulo
    r = box(min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2))
    if r.area < 1.0:
        raise ValueError("El rectángulo no tiene área.")
    if len(contorno) < 3:
        return [(float(x), float(y)) for x, y in orient(r).exterior.coords[:-1]]
    u = Polygon(contorno_valido(contorno)).union(r)
    if u.geom_type != "Polygon":
        raise ValueError("El rectángulo debe compartir un lado o montarse sobre la sección.")
    if u.interiors:
        raise ValueError("El rectángulo dejaría un hueco dentro de la sección.")
    return _sin_alineados([(round(float(x), 4), round(float(y), 4)) for x, y in orient(u).exterior.coords[:-1]])


# ------------------------------------------------------------------ análisis
@dataclass
class _Extremo:
    """Verificación de un extremo con sus cargas."""
    combos: list
    fx: Any
    fy: Any
    bi: Any


def _cargas(casos: Optional[Dict[str, Dict[str, float]]], cruzados: bool = False) -> CargasServicio:
    def f(q: Optional[Dict[str, float]]) -> Fuerzas:
        v = {k: float((q or {}).get(k) or 0.0) for k in ("P", "M22", "M33", "V2", "V3")}
        return Fuerzas(P=v["P"], Mx=v["M22"], My=v["M33"], Vx=v["V2"], Vy=v["V3"])
    sz = (casos or {}).get(CASO_VERTICAL)
    return CargasServicio(**{k: f((casos or {}).get(k)) for k in CASOS}, SZ=f(sz) if sz and any(sz.values()) else None, cruzados=cruzados)


def _con_cargas(casos: Optional[Dict[str, Dict[str, float]]]) -> bool:
    return any(abs(float(v or 0.0)) > 0 for q in (casos or {}).values() for v in q.values())


@dataclass
class Analisis:
    """Lo calculado de una sección con las cargas de sus extremos, antes de pasarlo a JSON."""
    sec: SeccionLibre
    mat: Materiales
    op: OpcionesDiseno
    motor: Any
    hn: float
    ext: Dict[str, _Extremo]
    elementos: List["PiezaTransversal"]
    filas: Dict[str, List[Tuple[str, FilaCapacidad]]]        # cortante por dirección: (extremo, fila)
    cortante: Dict[str, Dict[str, Any]]
    estribos: Dict[str, Any]

    @property
    def rige(self) -> str:
        return max(self.ext, key=lambda e: self.ext[e].bi.dc_max)


def seccion_de(seccion: Dict[str, Any]) -> SeccionLibre:
    """La sección armada que envía la app; error si sus barras no caben o se montan."""
    sec = SeccionLibre(seccion.get("contorno") or [], seccion.get("barras") or [], float(seccion.get("D") or 0.0),
                       float(seccion.get("recubrimiento") or 4.0), str(seccion.get("estribo") or 'Ø3/8"'))
    if len(sec.barras) < 3:
        raise ValueError("La sección necesita al menos tres barras.")
    _barras_dentro(sec)
    _barras_sueltas(sec)
    return sec


def estribos_exteriores(piezas: Sequence["PiezaTransversal"]) -> List["PiezaTransversal"]:
    """Los estribos que no están dentro de otro: los perimetrales, cuando ninguno viene como principal."""
    from shapely.geometry import Polygon
    es = [p for p in piezas if p.tipo == "Estribo"]
    pg = [Polygon(p.puntos) for p in es]
    return [p for p, g in zip(es, pg) if not any(q.area > g.area + 1.0 and q.buffer(0.5).contains(g) for q in pg)]


def piezas_de(seccion: Dict[str, Any]) -> List["PiezaTransversal"]:
    """Estribos y grapas que envía la app. Sin nombre, es principal el estribo que no está dentro de otro."""
    ps = [PiezaTransversal(str(q["tipo"]), [(float(x), float(y)) for x, y in q["puntos"]], str(q["d"]), str(q.get("nombre") or ""))
          for q in seccion.get("transversal") or []]
    if any(p.tipo == "Estribo" and not p.nombre for p in ps):
        fuera = {id(p) for p in estribos_exteriores(ps)}
        for p in ps:
            if p.tipo == "Estribo" and not p.nombre:
                p.nombre = "Estribo principal" if id(p) in fuera else "Estribo"
    for p in ps:
        p.nombre = p.nombre or p.tipo
    return ps


def biaxial_libre(motor: Any, combos: list, op: OpcionesDiseno, momentos: Optional[Dict[str, Tuple[float, float]]] = None,
                  dx: Any = None, dy: Any = None) -> ResultadoBiaxial:
    """D/C de la superficie en cada combinación; sin momento, el de la carga axial en una sección asimétrica (_dc_axial)."""
    bi = biaxial(motor, combos, None, op, dx, dy, momentos)  # type: ignore[arg-type]
    for d in bi.filas:
        if math.hypot(d.Mx, d.My) < 1e-6:
            d.dc = _dc_axial(motor, d.P)
    return bi


def momentos_magnificados(combos: list, sec: Seccion, mat: Materiales, hn: float, op: OpcionesDiseno) -> Optional[Dict[str, Tuple[float, float]]]:
    """Los de esbeltez (E.060 10.11 a 10.13) en cada combinación, o None con los del análisis."""
    return {c.etiqueta: magnificar(c, sec, mat, hn) for c in combos} if op.magnificar_momentos else None


def evaluar(sec: SeccionLibre, mat: Materiales, servicio: Dict[str, CargasServicio], hn: float, op: OpcionesDiseno, params: ParametrosMotor,
            elementos: List["PiezaTransversal"], s: float = 0.0) -> Analisis:
    """Flexocompresión de cada extremo de ``servicio`` y cortante por capacidad con la separación ``s`` (cm; 0: automática)."""
    motor = motor_de(sec, mat, op, params)
    ext: Dict[str, _Extremo] = {}
    for e, carga in servicio.items():
        combos = combinaciones(carga)
        mom = momentos_magnificados(combos, sec, mat, hn, op)
        fx, fy = uniaxial(motor, "x", combos, None, op, mom), uniaxial(motor, "y", combos, None, op, mom)  # type: ignore[arg-type]
        bi = biaxial_libre(motor, combos, op, mom, fx.diagramas["reducido"], fy.diagramas["reducido"])
        # El D/C es el de la superficie P-M-M, como SAP2000: en una sección asimétrica el P-M de un eje supone cero el otro
        # momento, un estado que no está en ninguna combinación
        por_etiqueta = {d.etiqueta: d.dc for d in bi.filas}
        gravedad = {d.etiqueta.rsplit(" (", 1)[0]: d.dc for d in bi.filas}
        for d in fx.puntos + fy.puntos:
            d.dc = por_etiqueta.get(d.etiqueta, gravedad.get(d.etiqueta.rsplit(" (", 1)[0], d.dc))
        ext[e] = _Extremo(combos, fx, fy, bi)
    corte, estribos, filas = _cortante(ext, sec, mat, elementos, hn, op, s)
    return Analisis(sec, mat, op, motor, hn, ext, elementos, filas, corte, estribos)


def analizar(seccion: Dict[str, Any], materiales: Dict[str, float], cargas: Dict[str, Any], hn: float,
             opciones: Optional[Dict[str, Any]] = None, malla: bool = True) -> Dict[str, Any]:
    """Diagramas, superficie, pares demanda-capacidad y cortante por capacidad de una sección dibujada.

    ``seccion``: {contorno, barras: [{x, y, d}], D, recubrimiento, estribo, transversal: [{tipo, puntos, d, nombre}], s}, con ``s``
    la separación de estribos fuera de Lo en cm (sin ella, la que propone el programa); ``materiales``: fc, fy y Ec (sin él,
    15000·√f'c; solo para la esbeltez); ``cargas``: por extremo («inf», «sup»), las fuerzas de servicio {P, M22, M33, V2, V3} de CM,
    CV, SX y SY (un extremo sin fuerzas no se verifica); ``opciones``: sistema_x, sistema_y, mpr_por_fy, paso_estribos,
    magnificar_momentos y ejes_cruzados (la de una columna girada 90°: SX actúa según el eje 3); ``malla=False``: sin los puntos para dibujar la superficie. El resultado lleva los mismos campos que el de
    una columna de ETABS (columnas_engine.resultado_json).
    """
    op_in = opciones or {}
    if hn <= 0:
        raise ValueError("La altura libre hn debe ser mayor que cero.")
    mat = Materiales(fc=float(materiales["fc"]), fy=float(materiales["fy"]), Ec=float(materiales.get("Ec") or 0.0) or None)
    op = OpcionesDiseno(sistema=Sistema(op_in.get("sistema_x") or "SPE"), sistema_y=Sistema(op_in.get("sistema_y") or "SPE"),
                        magnificar_momentos=bool(op_in.get("magnificar_momentos")), paso_espaciamiento=float(op_in.get("paso_estribos") or 2.5))
    mpr = bool(op_in.get("mpr_por_fy"))
    cruz = bool(op_in.get("ejes_cruzados"))
    servicio = {e: _cargas(cargas.get(e), cruz) for e in EXTREMOS if _con_cargas(cargas.get(e))} or {"inf": _cargas(None, cruz)}
    a = evaluar(seccion_de(seccion), mat, servicio, hn, op, ParametrosMotor(mpr_por_fy=mpr), piezas_de(seccion), float(seccion.get("s") or 0.0))
    return analisis_json(a, str(seccion.get("nombre") or ""), mpr, malla)


def analisis_json(a: Analisis, nombre: str, mpr_por_fy: bool, malla: bool = True) -> Dict[str, Any]:
    from ..columnas_engine import _combinaciones_json, _combo, _demandas, _lista, _poligono, _r
    sec, mat, op, motor, ext, corte, estribos, rige = a.sec, a.mat, a.op, a.motor, a.ext, a.cortante, a.estribos, a.rige
    dc = {e: q.bi.dc_max for e, q in ext.items()}
    g = ext[rige]
    pares = [{"combinacion": _combo(d.etiqueta), "extremo": e, "Pu": _r(d.P, 3), "Mux": _r(d.Mx, 3), "Muy": _r(d.My, 3),
              **dict(zip(("phiPn", "phiMnx", "phiMny"), (_r(v, 3) for v in motor.punto_capacidad(d.P, d.Mx, d.My)))),
              "dc": _r(d.dc, 4), "cumple": bool(d.dc <= 1.0)} for e, q in ext.items() for d in q.bi.filas]
    contornos = [{"etiqueta": _combo(d.etiqueta) + (f" ({'Bottom' if e == 'inf' else 'Top'})" if len(ext) > 1 else ""),
                  "P": _r(d.P, 3), "Mx": _r(d.Mx, 3), "My": _r(d.My, 3), "dc": _r(d.dc, 4),
                  "puntos": [[_r(p[0], 3), _r(p[1], 3)] for p in motor.contorno(d.P, "reducido")] if malla else []}
                 for e, q in ext.items() for d in q.bi.filas]
    X, Y, Z = motor.malla("reducido", n_puntos=28) if malla else ([], [], [])
    cumple_rho = RHO_MIN - 1e-9 <= sec.cuantia <= RHO_MAX + 1e-9
    dc_corte = max(corte[d]["dc"] for d in ("X", "Y"))
    fallan = ((["Flexocompresión"] if dc[rige] > 1.0 else []) + ([] if cumple_rho else ["Cuantía 1 % a 6 %"])
              + [f"Cortante {d}" for d in ("X", "Y") if corte[d]["dc"] > 1.0]
              + (["Sin estribos"] if not estribos["s"] else ["Separación de estribos"] if estribos["s"] > estribos["s_max"] + 1e-6 else []))
    gob = contornos[max(range(len(contornos)), key=lambda i: contornos[i]["dc"])]
    c = sec.caja
    return {
        "nombre": nombre, "fc": mat.fc, "fy": mat.fy, "hn": a.hn, "extremo": rige,
        "sistema": {"X": op.sistema_en("X").value, "Y": op.sistema_en("Y").value},
        "mpr_por_fy": mpr_por_fy, "ejes_cruzados": any(k.sismo != k.direccion for k in g.combos),
        "propiedades": {"Ag": _r(sec.ag, 1), "As": _r(sec.ast, 2), "rho": _r(sec.cuantia, 5), "Ix": _r(sec.ix, 0), "Iy": _r(sec.iy, 0),
                        "centroide": [_r(v, 3) for v in sec.centroide], "caja": [_r(v, 2) for v in (c.x0, c.y0, c.x1, c.y1)],
                        "texto_acero": sec.texto_acero},
        "estado": {"cumple": not fallan, "dc_flexion": _r(dc[rige], 4), "dc_corte": dc_corte, "dc_max": max(_r(dc[rige], 4), dc_corte)}, "fallan": fallan,
        "extremos": {e: _r(v, 4) for e, v in dc.items()},
        "capacidad_axial": {k: _r(v, 3) for k, v in motor.capacidad_axial.items()},
        "combinaciones": {e: _combinaciones_json(q) for e, q in ext.items()},
        "diagramas": {eje: {t: _poligono(f.diagramas[t]) for t in ("nominal", "reducido", "probable")}
                      for eje, f in (("x", g.fx), ("y", g.fy))},
        "demandas": {"x": _demandas(g.fx.puntos), "y": _demandas(g.fy.puntos), "biaxial": _demandas(g.bi.por_combinacion()),
                     "gobernante": {**_demandas([g.bi.gobernante])[0], "etiqueta": gob["etiqueta"]}, "criterio": g.bi.criterio.value},
        "pares": pares, "contornos": contornos, "contorno": {"P": gob["P"], "puntos": gob["puntos"]},
        "superficie": {"Mx": [_lista(f, 3) for f in X], "My": [_lista(f, 3) for f in Y], "P": [_lista(f, 3) for f in Z]},
        "cortante": corte, "estribos": estribos,
    }


def _dc_axial(motor: Any, P: float) -> float:
    """D/C de una carga axial sin momento: donde el eje M = 0 sale de la superficie. Con el acero asimétrico eso ocurre antes de
    la tracción (o la compresión) pura, que lleva momento: se busca con un momento casi nulo en cada dirección."""
    if abs(P) < 1e-12:
        return 0.0
    m = 1e-6 * max(abs(P), 1.0)
    return max(motor.dc_superficie(P, m * math.cos(b), m * math.sin(b)) for b in np.linspace(0.0, 2.0 * math.pi, 12, endpoint=False))


def _barras_sueltas(sec: SeccionLibre) -> None:
    """Sin barras montadas unas sobre otras: su acero se contaría dos veces."""
    xy, db = np.array([[b.x, b.y] for b in sec.barras]), np.array([b.db for b in sec.barras])
    d = np.hypot(*(xy[:, None, :] - xy[None, :, :]).transpose(2, 0, 1))
    montadas = np.triu(d < (db[:, None] + db[None, :]) / 2 - 1e-3, 1)
    if montadas.any():
        i = int(np.argwhere(montadas)[0][1])
        raise ValueError(f"Hay barras montadas una sobre otra (cerca de x = {xy[i, 0]:.1f}, y = {xy[i, 1]:.1f} cm): quite o mueva una.")


def _barras_dentro(sec: SeccionLibre) -> None:
    """Todas las barras dentro del concreto: una afuera daría una capacidad que no existe."""
    if sec.es_circular:
        fuera = sum(math.hypot(b.x, b.y) + b.db / 2 > sec.D / 2 + 1e-6 for b in sec.barras)
    else:
        from shapely.geometry import Point, Polygon
        pg = Polygon(sec.contorno).buffer(1e-6)
        fuera = sum(not pg.contains(Point(b.x, b.y).buffer(b.db / 2)) for b in sec.barras)
    if fuera:
        raise ValueError(f"{fuera} barra{'s quedan' if fuera > 1 else ' queda'} fuera del concreto: muévala{'s' if fuera > 1 else ''} o quítela{'s' if fuera > 1 else ''}.")


def _cortante(ext: Dict[str, _Extremo], sec: SeccionLibre, mat: Materiales, elementos: List[PiezaTransversal], hn: float,
              op: OpcionesDiseno, pedida: float) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Any], Dict[str, List[Tuple[str, FilaCapacidad]]]]:
    """Por dirección: Mn y Mpr al Pu de cada combinación (el mayor de los dos sentidos), 2M/hn y Vud según su sistema (pórticos
    y dual II, 2·Mpr/hn ≥ Vu, 21.6.5.1; muros y dual I, mín(2·Mn/hn, V2.5S), 21.4.3), con ϕVn y D/C a la separación s fuera
    de Lo. Y la separación: la pedida o, sin ella, la que ponen las columnas del modelo (diseno.disenar)."""
    from ..columnas_engine import _combo, _r
    filas: Dict[str, List[Tuple[str, FilaCapacidad]]] = {"X": [], "Y": []}
    momentos: Dict[str, List[Tuple[float, float, int]]] = {"X": [], "Y": []}
    for d in ("X", "Y"):
        for e, q in ext.items():
            dg = (q.fy if d == "X" else q.fx).diagramas

            def m(tipo: str, P: float, dg: Any = dg) -> float:
                return max(momento_a_P(dg[tipo], P, 1.0), momento_a_P(dg[tipo], P, -1.0))
            cap, _, _ = cortante_diseno(q.combos, d, hn, op, lambda P: m("probable" if op.sistema_en(d).es_porticos else "nominal", P))
            for f in cap:
                menos = momento_a_P(dg["nominal"], f.Pu, -1.0) > 1.001 * momento_a_P(dg["nominal"], f.Pu, 1.0)
                filas[d].append((e, f))
                momentos[d].append((m("nominal", f.Pu), m("probable", f.Pu), -1 if menos else 1))

    s, estribos = _separacion({d: [f for _, f in v] for d, v in filas.items()}, sec, mat, elementos, hn, op, pedida)
    out: Dict[str, Dict[str, Any]] = {}
    for d in ("X", "Y"):
        fs = [f for _, f in filas[d]]
        rige, _ = gobernante(fs, sec, mat, elementos, d, s, op)                    # type: ignore[arg-type]
        mayor = max(fs, key=lambda f: (round(f.Vud, 6), f.dc))                     # se informa el Vud máximo; el D/C, el mayor
        out[d] = {
            "sistema": op.sistema_en(d).value, "capacidad": op.sistema_en(d).es_porticos,
            "Vud": _r(mayor.Vud, 3), "phiVn": _r(mayor.phiVn, 3), "Pu": _r(mayor.Pu, 3), "dc": _r(rige.dc, 4), "s": _r(estribos["s"], 2),
            "filas": [{"combinacion": _combo(f.combinacion, d), "extremo": e, "Pu": _r(f.Pu, 3), "Mn": _r(mn, 3), "Mpr": _r(mpr, 3), "lado": lado,
                       "Vn": _r(f.Vn, 3), "Vu": _r(f.Vu, 3), "V25": _r(f.V25, 3), "Vud": _r(f.Vud, 3), "phiVn": _r(f.phiVn, 3), "dc": _r(f.dc, 4)}
                      for (e, f), (mn, mpr, lado) in zip(filas[d], momentos[d])],
            "aportes": [{"rol": a.rol, "bw": _r(a.bw, 2), "d": _r(a.d, 2), "Vc": _r(a.Vc, 3), "Av": _r(a.Av, 3), "Vs": _r(a.Vs, 3),
                         "Vs_max": _r(a.Vs_max, 3), "phi": a.phi} for a in resistencia(sec, mat, elementos, d, mayor.Pu, s, op)],  # type: ignore[arg-type]
        }
    return out, estribos, filas


def _separacion(filas: Dict[str, List[FilaCapacidad]], sec: SeccionLibre, mat: Materiales, elementos: List[PiezaTransversal],
                hn: float, op: OpcionesDiseno, pedida: float) -> Tuple[float, Dict[str, Any]]:
    """Separación fuera de Lo (cm): la máxima de su sistema (21.6.4.5 o 21.4.5.4) y de 11.5.5 y, si no se pidió otra, la que
    además da ϕVn ≥ Vud, cada 2.5 cm. Sin estribos dibujados no hay separación: solo resiste el concreto."""
    if not elementos:
        return 1.0, {"s": 0.0, "auto": True, "s_max": 0.0, "rige": "", "articulo": ""}
    e = espaciamiento(sec, hn, op)
    if op.confinar_toda:                         # toda la altura a So: es la separación que resiste el cortante
        e.S, e.terminos_S, e.articulo_S = e.So, e.terminos_So, e.articulo_So
    rige = min(e.terminos_S, key=lambda k: e.terminos_S[k])
    con_ramas = {d: fs for d, fs in filas.items() if sum(sec.av_corte(elementos, d)) > 0}
    por_vs_alto = (lambda s: (s, "")) if op.confinar_toda else lambda s: _s_por_vs_alto(con_ramas, sec, mat, elementos, s, op)   # noqa: E731
    s_max, por_vs = por_vs_alto(e.S)
    s = pedida
    if pedida <= 0:
        s_corte = _s_por_corte(con_ramas, sec, mat, elementos, e.S, op) if con_ramas else e.S
        s, motivo = por_vs_alto(s_corte)
        s = min(s, s_max)
        rige = motivo or ("Vud" if s_corte < e.S - 1e-6 else rige)
    elif por_vs:
        rige = por_vs
    return s, {"s": s, "auto": pedida <= 0, "s_max": s_max, "rige": rige, "articulo": "11.5.5" if por_vs else e.articulo_S}


# ------------------------------------------------------------------ SAP2000
@dataclass
class _BarraSap:
    id: int
    x: float
    y: float
    d: str


@dataclass
class _SeccionSap:
    """Lo que lee ``muros.sap2000.enviar_seccion``: contorno y barras con el origen en el centroide."""
    nombre: str
    poligonos_macizos: List[List[Punto]]
    barras: List[_BarraSap]
    diametro: float = 0.0


def seccion_sap(seccion: Dict[str, Any]) -> _SeccionSap:
    sec = SeccionLibre(seccion.get("contorno") or [], seccion.get("barras") or [], float(seccion.get("D") or 0.0))
    cx, cy = sec.centroide
    barras = [_BarraSap(b.numero, b.x - cx, b.y - cy, b.diametro.lstrip("Ø")) for b in sec.barras]
    poligonos = [] if sec.es_circular else [[(float(x) - cx, float(y) - cy) for x, y in sec.contorno]]
    return _SeccionSap(str(seccion.get("nombre") or "COLUMNA"), poligonos, barras, sec.D)


def enviar_sap(seccion: Dict[str, Any], materiales: Dict[str, float], m: Any = None) -> Dict[str, Any]:
    """Crea la sección en el Section Designer del SAP2000 abierto, con sus materiales y barras."""
    from ..muros.materiales import MaterialesMuro
    from ..muros.sap2000 import enviar_seccion
    return enviar_seccion(seccion_sap(seccion), MaterialesMuro.desde(float(materiales["fc"]), float(materiales["fy"])), m=m)  # type: ignore[arg-type]
