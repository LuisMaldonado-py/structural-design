"""Geometría constructiva del refuerzo transversal: piezas dobladas y despiece.

Cada estribo, rombo o grapa se convierte en una polilínea por el eje de la barra
(vértices con bulge, formato DXF): las ramas son tangentes exteriores a las barras
longitudinales que abraza. Ganchos sísmicos de 135° con extensión de 8·db, no menor que
7.5 cm (E.060 21.1, Fig. 21.1d); grapas siempre 135°/135°. En las esquinas de estribos y
rombos el doblez respeta el diámetro interior mínimo de 4·db (E.060 7.2.2): si es mayor que
la barra abrazada, el centro del doblez se desplaza hacia adentro sin mover las ramas.
Unidades: cm.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .config import TipoElemento, acero
from .estribos import ElementoTransversal
from .secciones import Seccion

Vertice = tuple[float, float, float]        # x, y, bulge del tramo que sale de este vértice


@dataclass
class OpcionesDetalle:
    """Opciones del dibujo constructivo (futuros controles de la interfaz)."""
    ext_db: float = 8.0                     # extensión del gancho sísmico en diámetros
    ext_min: float = 7.5                    # cm, extensión mínima
    mandril: float = 4.0                    # diámetro interior mínimo de doblez / de (0: sin límite)
    esquina_inicial: int = 0                # 0 sup-izq, 1 sup-der, 2 inf-der, 3 inf-izq
    alternar_esquinas: bool = True          # estribos sucesivos con el gancho en otra esquina
    radio_sin_barra: float = 2.0            # radio = 2·de donde no hay barra en la esquina


@dataclass
class Pieza:
    nombre: str
    tipo: str                               # E estribo, O rombo, G grapa, C estribo circular, Z zuncho
    elemento: ElementoTransversal
    db: float                               # cm
    vertices: list[Vertice]
    cerrada: bool = False
    pines: list[tuple[float, float, float]] = field(default_factory=list)   # (x, y, r) de doblez
    ganchos: tuple[float, float] = (135.0, 135.0)

    @property
    def diametro(self) -> str:
        return self.elemento.diametro

    @property
    def largo(self) -> float:
        """Longitud de corte por el eje de la barra (cm). Zuncho: por vuelta."""
        return longitud(self.vertices, self.cerrada)

    @property
    def peso_ml(self) -> float:
        return acero(self.diametro).area * 0.785          # kg/m

    def cotas(self) -> dict[str, float]:
        """Medidas por el eje de la barra (cm) para el despiece."""
        if self.tipo in ("C", "Z"):
            return {"D": 2 * self.pines[0][2]}
        if self.tipo == "G":
            (xa, ya, _), (xb, yb, _) = self.pines
            return {"L": math.hypot(xb - xa, yb - ya)}
        xs = [x for x, _, r in self.pines] + [x - r for x, _, r in self.pines] + [x + r for x, _, r in self.pines]
        ys = [y for _, y, r in self.pines] + [y - r for _, y, r in self.pines] + [y + r for _, y, r in self.pines]
        return {"a": max(xs) - min(xs), "b": max(ys) - min(ys)}

    @property
    def firma(self) -> str:
        c = ";".join(f"{k}{v:.1f}" for k, v in self.cotas().items())
        principal = self.elemento.nombre.startswith("Estribo principal")
        return f"{self.tipo}|{self.diametro}|{c}|{min(self.ganchos):.0f}|{principal}"

    def puntos(self, paso_grados: float = 10.0) -> np.ndarray:
        """Polilínea discretizada (para dibujar con matplotlib)."""
        return discretizar(self.vertices, self.cerrada, paso_grados)


# ---------------------------------------------------------------------------
# utilidades de polilíneas con bulge
# ---------------------------------------------------------------------------
def _u(grados: float) -> np.ndarray:
    t = math.radians(grados)
    return np.array([math.cos(t), math.sin(t)])


def _tangente(grados: float) -> np.ndarray:
    """Sentido de avance horario sobre una circunferencia en el ángulo dado."""
    t = math.radians(grados)
    return np.array([math.sin(t), -math.cos(t)])


def _bulge_horario(desde: float, hasta: float) -> float:
    barrido = (desde - hasta) % 360.0
    return -math.tan(math.radians(barrido) / 4.0)


def _arco(p1, p2, b: float, paso: float) -> list[np.ndarray]:
    """Puntos del tramo p1→p2 con bulge b (b > 0 antihorario), sin incluir p2."""
    p1, p2 = np.asarray(p1, float), np.asarray(p2, float)
    if abs(b) < 1e-12:
        return [p1]
    th = 4 * math.atan(b)                     # barrido con signo
    c = float(np.linalg.norm(p2 - p1))
    r = c / (2 * math.sin(abs(th) / 2))
    d = (p2 - p1) / c
    izq = np.array([-d[1], d[0]])
    lado = 1.0 if b > 0 else -1.0
    centro = (p1 + p2) / 2 + lado * izq * r * math.cos(abs(th) / 2)
    a1 = math.atan2(p1[1] - centro[1], p1[0] - centro[0])
    k = max(int(abs(math.degrees(th)) / paso), 2)
    return [centro + r * np.array([math.cos(a1 + th * i / k), math.sin(a1 + th * i / k)])
            for i in range(k)]


def discretizar(v: list[Vertice], cerrada: bool, paso: float = 10.0) -> np.ndarray:
    pts = []
    n = len(v)
    tramos = n if cerrada else n - 1
    for i in range(tramos):
        x1, y1, b = v[i]
        x2, y2, _ = v[(i + 1) % n]
        pts += _arco((x1, y1), (x2, y2), b, paso)
    if not cerrada:
        pts.append(np.array(v[-1][:2]))
    else:
        pts.append(np.array(v[0][:2]))
    return np.array(pts)


def longitud(v: list[Vertice], cerrada: bool) -> float:
    n = len(v)
    tot = 0.0
    for i in range(n if cerrada else n - 1):
        x1, y1, b = v[i]
        x2, y2, _ = v[(i + 1) % n]
        c = math.hypot(x2 - x1, y2 - y1)
        if abs(b) < 1e-12:
            tot += c
        else:
            th = 4 * math.atan(abs(b))
            tot += c * th / (2 * math.sin(th / 2))
    return tot


# ---------------------------------------------------------------------------
# construcción de piezas
# ---------------------------------------------------------------------------
def _normal_exterior(c1, r1, c2, r2) -> float:
    """Ángulo de la normal exterior (a la izquierda del avance horario) de la tangente común."""
    d = np.asarray(c2) - np.asarray(c1)
    L = float(np.hypot(*d))
    d = d / L
    izq = np.array([-d[1], d[0]])
    s = max(-1.0, min(1.0, (r1 - r2) / L))
    n = izq * math.sqrt(1 - s * s) + d * s
    return math.degrees(math.atan2(n[1], n[0]))


def _envolver_cerrado(pines: list[tuple[np.ndarray, float]], ext: float) -> list[Vertice]:
    """Estribo o rombo: recorrido horario desde el pin 0, ganchos de 135° en el pin 0."""
    n = len(pines)
    th = [_normal_exterior(pines[k][0], pines[k][1], pines[(k + 1) % n][0], pines[(k + 1) % n][1])
          for k in range(n)]
    c0, r0 = pines[0]
    v: list[Vertice] = []
    a_ini = th[0] + 135.0
    s = c0 + r0 * _u(a_ini)
    t = s - ext * _tangente(a_ini)
    v.append((*t, 0.0))
    v.append((*s, _bulge_horario(a_ini, th[0])))
    v.append((*(c0 + r0 * _u(th[0])), 0.0))
    for k in range(1, n):
        ck, rk = pines[k]
        v.append((*(ck + rk * _u(th[k - 1])), _bulge_horario(th[k - 1], th[k])))
        v.append((*(ck + rk * _u(th[k])), 0.0))
    a_fin = th[n - 1] - 135.0
    v.append((*(c0 + r0 * _u(th[n - 1])), _bulge_horario(th[n - 1], a_fin)))
    e = c0 + r0 * _u(a_fin)
    v.append((*e, 0.0))
    v.append((*(e + ext * _tangente(a_fin)), 0.0))
    return v


def _envolver_grapa(a: np.ndarray, ra: float, b: np.ndarray, rb: float,
                    ga: float, gb: float, ext_a: float, ext_b: float) -> list[Vertice]:
    tn = _normal_exterior(a, ra, b, rb)
    a_ini = tn + ga
    s = a + ra * _u(a_ini)
    v: list[Vertice] = [(*(s - ext_a * _tangente(a_ini)), 0.0),
                        (*s, _bulge_horario(a_ini, tn)),
                        (*(a + ra * _u(tn)), 0.0),
                        (*(b + rb * _u(tn)), _bulge_horario(tn, tn - gb))]
    e = b + rb * _u(tn - gb)
    v += [(*e, 0.0), (*(e + ext_b * _tangente(tn - gb)), 0.0)]
    return v


def _radio_pin(sec: Seccion, x: float, y: float, de: float, op: OpcionesDetalle, tol: float = 3.0) -> float:
    b = sec.barra_cercana(x, y)
    if math.hypot(b.x - x, b.y - y) < tol:
        return b.db / 2 + de / 2
    return op.radio_sin_barra * de


def _aplicar_mandril(pines: list[tuple[np.ndarray, float]], de: float,
                    op: OpcionesDetalle) -> list[tuple[np.ndarray, float]]:
    """Radio de doblez ≥ mandril·de/2 (interior) sin mover las ramas: el centro se desplaza
    hacia el interior por la bisectriz del vértice."""
    if op.mandril <= 0:
        return pines
    r_min = op.mandril * de / 2 + de / 2                  # radio al eje de la barra
    n = len(pines)
    out = []
    for k, (c, r) in enumerate(pines):
        if r >= r_min:
            out.append((c, r))
            continue
        a = pines[k - 1][0] - c
        b = pines[(k + 1) % n][0] - c
        a, b = a / np.hypot(*a), b / np.hypot(*b)
        bis = a + b
        nb = np.hypot(*bis)
        if nb < 1e-9:
            out.append((c, r_min))
            continue
        medio = math.acos(max(-1.0, min(1.0, float(a @ b)))) / 2
        out.append((c + bis / nb * (r_min - r) / math.sin(medio), r_min))
    return out


def _horario(p: np.ndarray) -> np.ndarray:
    x, y = p[:, 0], p[:, 1]
    area = (x * np.roll(y, -1) - np.roll(x, -1) * y).sum()
    return p if area < 0 else p[::-1]


def piezas(sec: Seccion, elementos: list[ElementoTransversal],
           op: OpcionesDetalle | None = None, espiral: bool = False) -> list[Pieza]:
    """Piezas dobladas de todos los elementos transversales de la sección."""
    op = op or OpcionesDetalle()
    out: list[Pieza] = []
    n_est = n_gra = n_rom = 0
    n_pri = sum(e.nombre.startswith("Estribo principal") for e in elementos)
    for idx, e in enumerate(elementos):
        de = acero(e.diametro).db
        ext = max(op.ext_db * de, op.ext_min)
        if e.tipo == TipoElemento.ZUNCHO:
            r = max(math.hypot(b.x, b.y) + b.db / 2 for b in sec.barras) + de / 2
            v = [(-r, 0.0, 1.0), (r, 0.0, 1.0)]
            out.append(Pieza("Z" if espiral else "C", "Z" if espiral else "C", e, de, v, True,
                             [(0.0, 0.0, r)], (0.0, 0.0)))
            continue
        dibujada = not isinstance(e, ElementoTransversal)     # sección dibujada: sus esquinas, y el gancho donde lo pone el editor
        if e.tipo in (TipoElemento.ESTRIBO, TipoElemento.ROMBO):
            p = e.vertices(sec)
            if dibujada:
                cerca = [(q, sec.barra_cercana(*q)) for q in p]       # la esquina va a su barra, si la tiene a menos de 2 cm
                p = np.array([(b.x, b.y) if math.hypot(b.x - q[0], b.y - q[1]) < 2.0 else q for q, b in cerca], dtype=float)
                u, v = p - np.roll(p, 1, axis=0), np.roll(p, -1, axis=0) - p
                if np.abs(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0]).min() < 2.0:      # dos esquinas juntas o tres en línea
                    raise ValueError(f"{e.nombre}: las barras de un estribo deben estar en esquinas opuestas (use una grapa)")
                p = np.roll(_horario(p), -((idx if idx < n_pri else idx - n_pri + 1) % 4), axis=0)
                tipo = "E" if e.tipo == TipoElemento.ESTRIBO else "O"
                n_est, n_rom = n_est + (tipo == "E"), n_rom + (tipo == "O")
                nombre = f"{tipo}{n_est if tipo == 'E' else n_rom}"
            elif e.tipo == TipoElemento.ESTRIBO:
                # orden horario sup-izq, sup-der, inf-der, inf-izq y giro a la esquina del gancho
                x0, x1 = p[:, 0].min(), p[:, 0].max()
                y0, y1 = p[:, 1].min(), p[:, 1].max()
                if x1 - x0 < 1.0 or y1 - y0 < 1.0:
                    raise ValueError(f"{e.nombre} {e.i}-{e.j}: las barras de un estribo deben estar "
                                     "en esquinas opuestas (use una grapa)")
                p = np.array([[x0, y1], [x1, y1], [x1, y0], [x0, y0]])
                esq = e.esquina_gancho
                if esq is None:
                    esq = (op.esquina_inicial + (n_est if op.alternar_esquinas else 0)) % 4
                if e.voltear:
                    esq = (esq + 2) % 4
                p = np.roll(p, -esq, axis=0)
                n_est += 1
                tipo, nombre = "E", f"E{n_est}"
            else:
                p = _horario(p)
                k0 = int(np.argmax(p[:, 1]))              # gancho en el vértice superior
                p = np.roll(p, -k0, axis=0)
                n_rom += 1
                tipo, nombre = "O", f"O{n_rom}"
            pines = _aplicar_mandril([(q, _radio_pin(sec, *q, de, op, 2.0 if dibujada else 3.0)) for q in p], de, op)
            v = _envolver_cerrado(pines, ext)
            out.append(Pieza(nombre, tipo, e, de, v, False,
                             [(float(q[0]), float(q[1]), r) for q, r in pines]))
            continue
        # grapa
        a, b = (sec.barra_cercana(*q) for q in e.vertices(sec)) if dibujada else (sec.barra(e.i), sec.barra(e.j))
        if a is b:
            raise ValueError(f"{e.nombre}: una grapa une dos barras distintas")
        if not dibujada and e.voltear:
            a, b = b, a
        A, B = np.array([a.x, a.y]), np.array([b.x, b.y])
        ra, rb = a.db / 2 + de / 2, b.db / 2 + de / 2
        ga = gb = 135.0
        n_gra += 1
        v = _envolver_grapa(A, ra, B, rb, ga, gb, ext, ext)
        out.append(Pieza(f"G{n_gra}", "G", e, de, v, False,
                         [(a.x, a.y, ra), (b.x, b.y, rb)], (ga, gb)))
    return out


# ---------------------------------------------------------------------------
# despiece
# ---------------------------------------------------------------------------
@dataclass
class FilaDespiece:
    marca: str
    pieza: Pieza                    # representativa
    por_seccion: int
    juegos: int                     # estribos (secciones armadas) en la columna
    largo: float                    # cm

    @property
    def cantidad(self) -> int:
        return self.por_seccion * self.juegos

    @property
    def longitud_total(self) -> float:      # m
        return self.cantidad * self.largo / 100

    @property
    def peso(self) -> float:                # kg
        return self.longitud_total * self.pieza.peso_ml


def es_principal(p: Pieza) -> bool:
    return p.tipo in ("C", "Z") or p.elemento.nombre.startswith("Estribo principal")


def despiece(lista: list[Pieza], juegos: int = 1, vueltas_zuncho: float | None = None,
             juegos_nudo: int = 0, nudo_completo: bool = False) -> list[FilaDespiece]:
    """Agrupa piezas iguales (tipo, diámetro, medidas y ganchos).

    juegos: estribos en la luz libre; juegos_nudo: estribos del nudo, que llevan todo el juego en pórticos
    (``nudo_completo``, 21.7.3) y solo los perimetrales (principales) en muros. vueltas_zuncho: vueltas de un zuncho.
    """
    grupos: dict[str, list[Pieza]] = {}
    for p in lista:
        grupos.setdefault(p.firma, []).append(p)
    filas = []
    cuenta: dict[str, int] = {}
    for ps in grupos.values():
        p = ps[0]
        letra = {"E": "E", "O": "R", "G": "G", "C": "C", "Z": "Z"}[p.tipo]
        cuenta[letra] = cuenta.get(letra, 0) + 1
        marca = letra if letra == "Z" else f"{letra}{cuenta[letra]}"
        j = juegos + (juegos_nudo if nudo_completo or es_principal(p) else 0)
        if p.tipo == "Z" and vueltas_zuncho is not None:
            j = math.ceil(vueltas_zuncho)
        filas.append(FilaDespiece(marca, p, len(ps), j, p.largo))
    return filas
