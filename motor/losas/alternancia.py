# -*- coding: utf-8 -*-
"""Alternancia de la carga viva (damero): qué paños llevan carga viva en cada caso.

La carga muerta va siempre en todos los paños; en cada caso solo se activa o se desactiva la carga viva de cada uno
(E.060 8.9.2 y ACI 318-19 6.4.2: tramos alternados para el M⁺ y los dos tramos adyacentes al apoyo para su M⁻).

- Paño de carga: lo que hay entre vigas peraltadas y muros. Dos losas del modelo sin un apoyo entre ellas (las separa
  una viga chata, o nada) son un mismo tramo y llevan la carga viva juntas.
- Vecinos: dos paños a los lados de un apoyo que cruza el sentido en que trabajan los dos (el aligerado en el de sus
  viguetas, la maciza en X y en Y), con la losa continua sobre él. Una maciza junto a un aligerado es su vecina solo en
  el sentido de las viguetas; dos aligerados de distinto sentido no lo son.
- Grupo: los paños unidos por vecindad. Cada grupo alterna por su cuenta; el paño que no tiene vecinos es un grupo de
  uno y solo se carga o se descarga.
- Casos de un grupo: todos; alternados y su inverso (en una dirección, tramos intercalados; en dos, damero); y uno por
  apoyo interior: los dos paños que apoyan en él cargados y, desde ahí, alternando (la distancia en vecinos al par).
- Los casos de todos los grupos se arman a la vez, porque un grupo casi no influye en otro; en los alternados se
  combinan además las dos fases de los grupos contiguos (a la par y en damero entre filas).
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass
from typing import Dict, List, Optional, Sequence, Set, Tuple

import numpy as np

HOLGURA_VECINO = 0.35     # m: entre bordes de paños vecinos dibujados a la cara de una viga
CONTACTO = 0.30           # m: dos paños se tocan si comparten al menos esto de borde

P2 = Sequence[float]
Apoyo = Tuple[P2, P2, float]          # (a, b, ancho) de una viga peraltada o un muro


@dataclass
class Caso:
    nombre: str
    cargados: Tuple[int, ...]         # paños (índices) con carga viva


@dataclass
class Alternancia:
    unidad: List[int]                 # paño → paño de carga (los que van juntos)
    grupo: List[int]                  # paño de carga → grupo
    casos: List[Caso]

    @property
    def n_unidades(self) -> int:
        return len(self.grupo)

    def matriz(self) -> np.ndarray:
        """(casos, paños de carga): 1 donde el paño lleva carga viva."""
        C = np.zeros((len(self.casos), self.n_unidades))
        for k, c in enumerate(self.casos):
            C[k, [self.unidad[p] for p in c.cargados]] = 1.0
        return C


def comun(a: P2, b: P2, c: P2, d: P2, tol: float) -> Optional[Tuple[float, float]]:
    """Tramo [s0, s1] del borde a-b (m desde a) que acompaña al segmento paralelo c-d a menos de ``tol``."""
    L = math.hypot(b[0] - a[0], b[1] - a[1])
    if L < 1e-9:
        return None
    ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
    if max(abs((q[0] - a[0]) * uy - (q[1] - a[1]) * ux) for q in (c, d)) > tol:
        return None
    s = sorted((q[0] - a[0]) * ux + (q[1] - a[1]) * uy for q in (c, d))
    s0, s1 = max(0.0, s[0]), min(L, s[1])
    return (s0, s1) if s1 > s0 else None


def cubierto(tramos: Sequence[Tuple[float, float]], a: float, b: float) -> float:
    """Largo de [a, b] cubierto por la unión de los tramos colineales (m): los segmentos de una viga partida en sus
    columnas, o una viga y un muro seguidos, cuentan como una sola línea de apoyo."""
    largo, hasta = 0.0, a
    for r0, r1 in sorted((max(a, min(r)), min(b, max(r))) for r in tramos):
        if r1 > r0 and r1 > hasta:
            largo += r1 - max(r0, hasta)
            hasta = r1
    return largo


def _raiz(padre: List[int], i: int) -> int:
    while padre[i] != i:
        padre[i] = padre[padre[i]]
        i = padre[i]
    return i


def _agrupar(n: int, pares: Sequence[Tuple[int, int]]) -> List[int]:
    """Componentes conexas, numeradas en el orden de su primer elemento."""
    padre = list(range(n))
    for i, j in pares:
        a, b = _raiz(padre, i), _raiz(padre, j)
        padre[max(a, b)] = min(a, b)
    num: Dict[int, int] = {}
    return [num.setdefault(_raiz(padre, i), len(num)) for i in range(n)]


def _distancias(vecinos: Sequence[Set[int]], desde: Sequence[int]) -> Dict[int, int]:
    d = {i: 0 for i in desde}
    cola = deque(desde)
    while cola:
        i = cola.popleft()
        for j in sorted(vecinos[i]):
            if j not in d:
                d[j] = d[i] + 1
                cola.append(j)
    return d


def armar(poligonos: Sequence[Sequence[P2]], sentidos: Sequence[str], apoyos: Sequence[Apoyo],
          liberados: Optional[Set[Tuple[int, int]]] = None, con_viva: Optional[Sequence[bool]] = None) -> Alternancia:
    """Grupos y casos de carga viva de un piso.

    ``poligonos``: los paños; ``sentidos``: en qué dirección trabaja cada uno («X», «Y» o «XY» la maciza); ``apoyos``:
    vigas peraltadas y muros; ``liberados``: (paño, borde) con el momento liberado: ahí la losa no continúa;
    ``con_viva``: los paños que tienen carga viva (los demás no se cuentan como cargados)."""
    n, libres = len(poligonos), liberados or set()
    juntos: List[Tuple[int, int]] = []                    # sin apoyo entre ellos: el mismo tramo
    vecinos: List[Tuple[int, int]] = []                   # continuos sobre un apoyo que cruza el sentido de los dos
    contiguos: List[Tuple[int, int]] = []                 # se tocan sobre un apoyo, sin continuidad que alternar
    for i in range(n):
        p = poligonos[i]
        for k in range(len(p)):
            a, b = p[k], p[(k + 1) % len(p)]
            L = math.hypot(b[0] - a[0], b[1] - a[1])
            if L < 1e-6:
                continue
            cruza = "X" if abs(b[0] - a[0]) / L <= 0.7071 else "Y"       # sentido de las viguetas que cruzan el borde
            sobre = [t for q in apoyos if (t := comun(a, b, q[0], q[1], q[2] / 2 + HOLGURA_VECINO / 2)) is not None]
            for j in range(i + 1, n):
                q = poligonos[j]
                for m in range(len(q)):
                    t = comun(a, b, q[m], q[(m + 1) % len(q)], HOLGURA_VECINO)
                    if t is None or t[1] - t[0] < CONTACTO:
                        continue
                    if cubierto(sobre, *t) < 0.5 * (t[1] - t[0]):
                        juntos.append((i, j))
                    elif cruza in sentidos[i] and cruza in sentidos[j] and (i, k) not in libres and (j, m) not in libres:
                        vecinos.append((i, j))
                    else:
                        contiguos.append((i, j))
    unidad = _agrupar(n, juntos)
    nu = max(unidad) + 1 if n else 0

    def pasar(pares: Sequence[Tuple[int, int]]) -> List[Tuple[int, int]]:
        return sorted({(min(unidad[i], unidad[j]), max(unidad[i], unidad[j])) for i, j in pares if unidad[i] != unidad[j]})
    ady = pasar(vecinos)
    grupo = _agrupar(nu, ady)
    ng = max(grupo) + 1 if nu else 0
    red: List[Set[int]] = [set() for _ in range(nu)]
    for u, v in ady:
        red[u].add(v)
        red[v].add(u)

    # Orden en planta: de izquierda a derecha y de abajo arriba (el primero de cada grupo es el «impar»)
    lugar: List[Tuple[float, float]] = [(math.inf, math.inf)] * nu
    for i, p in enumerate(poligonos):
        lugar[unidad[i]] = min(lugar[unidad[i]], (round(min(q[0] for q in p), 2), round(min(q[1] for q in p), 2)))
    miembros = [sorted((u for u in range(nu) if grupo[u] == g), key=lambda u: lugar[u]) for g in range(ng)]
    fase = {u: d % 2 for g in range(ng) for u, d in _distancias(red, miembros[g][:1]).items()}
    # Filas: la fase de cada grupo frente a los contiguos, para el damero entre grupos
    red_g: List[Set[int]] = [set() for _ in range(ng)]
    for u, v in pasar(contiguos):
        if grupo[u] != grupo[v]:
            red_g[grupo[u]].add(grupo[v])
            red_g[grupo[v]].add(grupo[u])
    fila: Dict[int, int] = {}
    for g in sorted(range(ng), key=lambda g: lugar[miembros[g][0]][::-1]):
        if g not in fila:
            fila.update({h: d % 2 for h, d in _distancias(red_g, [g]).items() if h not in fila})

    todos = frozenset(range(nu))
    listas: List[Tuple[str, frozenset]] = [("Todos", todos)]
    for nombre, damero in (("Alternados", False), ("Alternados", True)):
        for f in (0, 1):
            listas.append((nombre, frozenset(u for u in todos if (fase[u] + (fila[grupo[u]] if damero else 0)) % 2 == f)))
    # Un caso por apoyo interior: los dos paños que apoyan en él y, desde ahí, alternando
    por_grupo: List[List[frozenset]] = []
    for g in range(ng):
        cs: List[frozenset] = []
        for u, v in sorted(((u, v) if lugar[u] <= lugar[v] else (v, u) for u, v in ady if grupo[u] == g), key=lambda q: (lugar[q[0]], lugar[q[1]])):
            c = frozenset(w for w, d in _distancias(red, (u, v)).items() if d % 2 == 0)
            if c not in cs:
                cs.append(c)
        por_grupo.append(cs)
    for k in range(max((len(cs) for cs in por_grupo), default=0)):
        listas.append(("Adyacentes", frozenset().union(*(cs[k % len(cs)] if cs else frozenset(miembros[g]) for g, cs in enumerate(por_grupo)))))
    casos: List[Caso] = []
    vistos: Set[Tuple[int, ...]] = {()}
    for nombre, us in listas:
        cargados = tuple(i for i in range(n) if unidad[i] in us and (con_viva is None or con_viva[i]))
        if cargados not in vistos:
            vistos.add(cargados)
            casos.append(Caso(nombre, cargados))
    return Alternancia(unidad, grupo, casos)
