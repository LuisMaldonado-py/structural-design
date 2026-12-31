"""Espaciamiento de estribos, refuerzo transversal mínimo, nudo y zuncho (E.060 Cap. 21 y 7.10).

- Sistemas de muros y dual tipo I: Art. 21.4.5.
- Sistemas de pórticos y dual tipo II: Art. 21.6.4.
Medidas en cm; So y S se redondean hacia abajo al paso elegido, Lo hacia arriba a 5 cm.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

from .config import OpcionesDiseno, TipoElemento, Transversal, acero
from .estribos import ElementoTransversal, area_en_corte, ash_total, ramas_con_tramo
from .geometria import Rect
from .materiales import Materiales
from .secciones import Seccion


def _metros(cm: float) -> str:
    """Separación en metros para los rótulos: 7.5 cm es 0.075, 10 cm es 0.10."""
    txt = f"{cm / 100:.3f}"
    return txt[:-1] if txt.endswith("0") else txt


def _abajo(v: float, paso: float) -> float:
    r = math.floor(v / paso + 1e-9) * paso
    return r if r > 0 else math.floor(v / (paso / 2) + 1e-9) * (paso / 2)


def _arriba(v: float, paso: float) -> float:
    return math.ceil(v / paso - 1e-9) * paso


@dataclass
class Espaciamiento:
    articulo: str
    terminos_Lo: dict[str, float]
    Lo: float
    articulo_So: str
    terminos_So: dict[str, float]
    So: float
    articulo_S: str
    terminos_S: dict[str, float]
    S: float
    s_nudo: float
    tramos: list[tuple[int, float]] = field(default_factory=list)   # (cantidad, s) desde la cara
    resto: float = 0.0
    zuncho: bool = False
    diametro: str = 'Ø3/8"'
    empalme: tuple[float, float] | None = None        # tramo (cm) con estribos a So
    So_max: float | None = None                       # con estribos editados: los límites de la norma
    S_max: float | None = None
    nudo_completo: bool = False                       # pórticos (21.7.3): en el nudo van todos los estribos y grapas
    # Dos sistemas distintos (X e Y): las separaciones de cada dirección y el sistema del que sale el So y el S finales
    por_direccion: dict[str, dict] = field(default_factory=dict)
    sistema_So: str = ""
    sistema_S: str = ""

    @property
    def texto(self) -> str:
        if self.zuncho:
            return f"Zuncho {self.diametro}: @{self.So / 100:.3f} continuo, 1.5 vueltas de anclaje en cada extremo"
        if self.resto == self.So and len(self.tramos) == 1:            # confinar toda la columna
            p1 = self.tramos[0][1]
            txt = f"Estribos {self.diametro}: @{_metros(self.So)} en toda la altura"
            return txt if math.isclose(p1, self.So) else txt + f" (el 1.º a {_metros(p1)})"
        partes = [f"{n}@{_metros(s)}" for n, s in self.tramos]
        txt = f"Estribos {self.diametro}: " + ", ".join(partes + [f"Rto@{_metros(self.resto)}"])
        if self.empalme and self.resto != self.So:
            txt += f" (@{_metros(self.So)} en empalme)"
        return txt

    def posiciones(self, hn: float) -> list[float]:
        """Cotas (cm) de los estribos en la luz libre hn (m), como en el alzado:
        zonas confinadas desde ambas caras y el resto a S desde el último confinado."""
        H = hn * 100
        if self.zuncho:
            n = int(H // self.So)
            return [k * self.So for k in range(n + 1)]
        abajo, z = [], 0.0
        for n, s in self.tramos:
            for _ in range(n):
                z += s
                if z < H - z:
                    abajo.append(z)
        if self.resto == self.So and len(self.tramos) == 1:          # confinar toda la columna
            while z + self.So < H - z - self.So:
                z += self.So
                abajo.append(z)
            return abajo + [H - p for p in reversed(abajo)]
        z0 = abajo[-1] if abajo else 0.0
        e0, e1 = self.empalme if self.empalme else (math.inf, math.inf)
        centro, y = [], z0 + self.resto
        while y < H - z0 - 0.5:
            centro.append(y)
            if e0 - 1e-6 <= y < e1 - 1e-6:
                s = self.So                       # empalme confinado
            elif y < e0 < y + self.resto:
                s = e0 - y                        # un estribo justo al inicio del empalme
            else:
                s = self.resto
            y += s
        return abajo + centro + [H - p for p in reversed(abajo)]

    def posiciones_nudo(self, h_viga: float) -> list[float]:
        """Cotas (cm, medidas desde la cara inferior de la viga) de los estribos del nudo."""
        H = h_viga * 100
        out, y = [], self.s_nudo
        while y < H - 2.0:
            out.append(y)
            y += self.s_nudo
        return out

    def cantidad(self, hn: float) -> int:
        """Número de estribos (juegos) en la luz libre."""
        return len(self.posiciones(hn))

    def cantidad_nudo(self, h_viga: float) -> int:
        """Estribos del nudo superior (solo perimetrales)."""
        return 0 if self.zuncho else len(self.posiciones_nudo(h_viga))


def aplicar_edicion(e: Espaciamiento, ed: dict) -> None:
    """Estribos que eligió el usuario: {"p1": cm, "n": cantidad a So, "So": cm, "resto": cm}. Guarda los límites para verificarlos."""
    e.So_max, e.S_max = e.So, e.S
    e.So, e.S, e.resto = float(ed["So"]), float(ed["resto"]), float(ed["resto"])
    e.tramos = [(1, float(ed["p1"])), (int(ed["n"]), e.So)]


def _limites(sec: Seccion, hn: float, op: OpcionesDiseno, porticos: bool, nudo_confinado: bool) -> dict:
    """Separaciones del cap. 21 con las reglas de un sistema: pórticos y dual II (21.6.4) o muros y dual I (21.4.5)."""
    de = acero(sec.estribo).db
    db = sec.db_min
    paso = op.paso_espaciamiento
    if porticos:
        art, art_so, art_s = "21.6.4", "21.6.4.2", "21.6.4.5"
        so_terms = {"6 db": 6 * db, "min (b, h) / 3": sec.dim_min / 3, "S E.060": 10.0}
        s_terms = {"S E.060": 25.0, "10 db": 10 * db}
    else:
        art, art_so, art_s = "21.4.5", "21.4.5.3", "21.4.5.4"
        so_terms = {"8 db": 8 * db, "min (b, h) / 2": sec.dim_min / 2, "S E.060": 10.0}
        # 21.4.5.4 → 7.10 y 11.5.5.1: además s ≤ d/2, con el d real en la dirección más corta (0.8·D en circulares)
        d_corto = 0.8 * sec.dim_min if sec.es_circular else sec.d_corto
        s_terms = {"S E.060": 30.0, "16 db": 16 * db, "48 de": 48 * de, "min (b, h)": sec.dim_min, "d / 2": d_corto / 2}
    So = _abajo(min(so_terms.values()), paso)
    s_min = min(s_terms.values())
    if op.suavizar_transicion:              # S no mayor que So + diferencia máxima
        s_min = min(s_min, So + op.diferencia_max)
    S = max(_abajo(s_min, paso), So)
    # Nudo: pórticos (21.7.3.1) a So, o hasta 15 cm si llegan vigas por las cuatro caras (21.7.3.2); muros (21.4.5.5) ≤ 15 cm
    s_max_nudo = 15.0 if nudo_confinado or not porticos else So
    s_nudo = min(float(op.s_nudo) if op.s_nudo is not None else s_max_nudo, s_max_nudo)
    return {"porticos": porticos, "articulo": art, "articulo_So": art_so, "articulo_S": art_s,
            "terminos_So": so_terms, "So": So, "terminos_S": s_terms, "S": S, "s_nudo": s_nudo}


def espaciamiento(sec: Seccion, hn: float, op: OpcionesDiseno, nudo_confinado: bool = False) -> Espaciamiento:
    """Separaciones por dirección, cada una con las reglas de su sistema; rige la menor de cada una (So, S y nudo)."""
    lo_terms = {"hn / 6": hn * 100 / 6, "max (b, h)": sec.dim_max, "S E.060": 50.0}
    Lo = _arriba(max(lo_terms.values()), 5.0)
    sistemas = {d: op.sistema_en(d) for d in "XY"}
    lim = {d: _limites(sec, hn, op, sistemas[d].es_porticos, nudo_confinado) for d in "XY"}
    d_so = min("XY", key=lambda d: lim[d]["So"])        # en empate, X
    d_s = min("XY", key=lambda d: lim[d]["S"])
    So, S = lim[d_so]["So"], lim[d_s]["S"]
    e = Espaciamiento(lim[d_so]["articulo"], lo_terms, Lo, lim[d_so]["articulo_So"], dict(lim[d_so]["terminos_So"]), So,
                      lim[d_s]["articulo_S"], dict(lim[d_s]["terminos_S"]), max(S, So),
                      min(lim[d]["s_nudo"] for d in "XY"), diametro=sec.estribo,
                      nudo_completo=any(lim[d]["porticos"] for d in "XY"))
    if sistemas["X"].es_porticos != sistemas["Y"].es_porticos:
        e.sistema_So, e.sistema_S = sistemas[d_so].value, sistemas[d_s].value
        e.por_direccion = {d: {"sistema": sistemas[d].value, "Lo": Lo, "So": lim[d]["So"], "S": lim[d]["S"],
                               "s_nudo": lim[d]["s_nudo"], "articulo_So": lim[d]["articulo_So"],
                               "articulo_S": lim[d]["articulo_S"]} for d in "XY"}
    So = e.So

    if op.transversal == Transversal.ESPIRAL:
        e.zuncho = True
        return e
    p1 = min(op.primer_estribo, math.floor(So / 2 * 2 + 1e-9) / 2)   # 7.10.5.4: a no más de So/2 de la cara
    if op.confinar_toda:
        e.tramos, e.resto = [(1, p1)], So
        return e
    n_o = max(int(math.ceil((Lo - p1) / So - 1e-9)), 0)
    e.tramos = [(1, p1), (n_o, So)]
    e.resto = e.S
    return e


# ---------------------------------------------------------------------------
@dataclass
class VerificacionAsh:
    direccion: str
    s: float
    bc: float
    Ash1: float
    Ash2: float
    Ash: float
    exigido: bool
    rol: str = "Sección"    # rectángulo verificado: "Sección" (núcleo completo) o el brazo de la T o L que gobierna
    exento_21_3: bool = False   # 21.6.4.1(d): el núcleo solo resiste las combinaciones, la ecuación (21-3) no rige

    @property
    def requerido(self) -> float:
        return self.Ash2 if self.exento_21_3 else max(self.Ash1, self.Ash2)

    @property
    def estado(self) -> str:
        if self.Ash >= self.requerido - 1e-9:
            return "Cumple"
        return "No cumple" if self.exigido else "No cumple (no exigido)"


def _extension_nucleo(sec: Seccion, pieza: Rect, eje: int) -> float:
    """Largo (cm) del núcleo de la sección dentro de `pieza`, medido en X (eje 0) o Y (eje 1).

    Recorta el polígono del núcleo con el rectángulo (Sutherland-Hodgman): en una T o L la cara de la pieza que da a
    la otra no lleva recubrimiento, porque el núcleo sigue hacia el otro brazo.
    """
    propia = getattr(pieza, "extension_nucleo", None)     # panel de lados inclinados de una sección dibujada
    if propia is not None:
        return propia(sec.nucleo, eje)
    poli = [(float(x), float(y)) for x, y in sec.nucleo]
    for k, lim, dentro_si_mayor in ((0, pieza.x0, True), (0, pieza.x1, False), (1, pieza.y0, True), (1, pieza.y1, False)):
        def dentro(p: tuple[float, float]) -> bool:
            return p[k] >= lim - 1e-9 if dentro_si_mayor else p[k] <= lim + 1e-9
        nuevo: list[tuple[float, float]] = []
        for i, p in enumerate(poli):
            q = poli[i - 1]
            if dentro(p) != dentro(q):
                t = (lim - q[k]) / (p[k] - q[k])
                nuevo.append((q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t))
            if dentro(p):
                nuevo.append(p)
        poli = nuevo
        if not poli:
            return 0.0
    vals = [p[eje] for p in poli]
    return max(vals) - min(vals)


def ash_minimo(sec: Seccion, mat: Materiales, s: float, ash: tuple[float, float],
               op: OpcionesDiseno, elementos: list[ElementoTransversal] | None = None,
               nucleo_resiste: bool = False) -> list[VerificacionAsh]:
    """Art. 21.6.4.1. bc: dimensión del núcleo perpendicular a las ramas. Una verificación por dirección.

    ``nucleo_resiste``: la resistencia de diseño del núcleo cumple todas las combinaciones con sismo (21.6.4.1 d), y
    entonces basta la ecuación (21-4).

    Sección rectangular (o con ``ash_bc_norma=False``): bc del núcleo completo y el Ash ``ash`` (estribos.ash_total:
    en la rectangular, las ramas que cruzan toda la sección). T y L con ``elementos``: cada brazo completo (los brazos se traslapan en el encuentro) se verifica con su
    propio bc y las ramas que cruzan su corte más desfavorable (ACI 318 R18.7.5.4); se informa el de menor
    Ash / Ash requerido. Con la caja envolvente, la dirección corta de cada brazo exigía el bc de toda la sección.
    Ag/Ach es el de toda la sección.
    """
    nuc = sec.caja_nucleo
    k = sec.ag / sec.ach - 1
    out = []
    # Ash es del núcleo en sus dos dimensiones (21.6.4.1, bc normal a cada juego de ramas): si en alguna dirección rige
    # 21.6 (pórticos o dual II), se exige en las dos
    exigido = any(op.sistema_en(q).es_porticos for q in "XY")
    for i, d in enumerate("XY"):
        brazos = sec.brazos() if op.ash_bc_norma and elementos is not None else []
        if len(brazos) > 1:
            eje = 1 if d == "X" else 0     # ramas en X: bc en Y; ramas en Y: bc en X
            ramas = ramas_con_tramo(sec, elementos, d, grapa_entera=False)
            peor: VerificacionAsh | None = None
            for n, p in enumerate(brazos, start=1):
                bc = _extension_nucleo(sec, p, eje)
                if bc <= 0:
                    continue
                # Cortes entre las barras extremas del brazo a lo largo de las ramas (fuera queda el recubrimiento)
                kk = 0 if d == "X" else 1
                en = [(b.x, b.y)[kk] for b in sec.barras if p.contiene(b.x, b.y)]
                if not en:
                    continue
                lo, hi = (p.y0, p.y1) if d == "X" else (p.x0, p.x1)
                a = area_en_corte([r for r in ramas if lo - 0.5 <= r[0] <= hi + 0.5], min(en), max(en))
                v = VerificacionAsh(d, s, bc, 0.3 * s * bc * mat.fc / mat.fyh * k, 0.09 * s * bc * mat.fc / mat.fyh,
                                    a, exigido, f"Brazo {n} ({p.ancho:g}x{p.alto:g})", nucleo_resiste)
                if peor is None or v.Ash / v.requerido < peor.Ash / peor.requerido:
                    peor = v
            if peor is not None:
                out.append(peor)
                continue
        if op.ash_bc_norma:
            bc = nuc.alto if d == "X" else nuc.ancho
        else:
            bc = nuc.ancho if d == "X" else nuc.alto
        a1 = 0.3 * s * bc * mat.fc / mat.fyh * k
        a2 = 0.09 * s * bc * mat.fc / mat.fyh
        out.append(VerificacionAsh(d, s, bc, a1, a2, ash[i], exigido, exento_21_3=nucleo_resiste))
    return out


@dataclass
class VerificacionNudo:
    direccion: str
    s: float
    b: float
    Av_min: float       # pórticos: Ash requerido (circular: área de la barra del estribo para ρs)
    Av: float
    articulo: str = "11.11.2"

    @property
    def estado(self) -> str:
        return "Cumple" if self.Av >= self.Av_min - 1e-9 else "No cumple"


def nudo(sec: Seccion, mat: Materiales, s: float, op: OpcionesDiseno, elementos: list[ElementoTransversal],
         principales: list[ElementoTransversal], confinado: bool = False, nucleo_resiste: bool = False) -> list[VerificacionNudo]:
    """Refuerzo transversal dentro del nudo superior, por dirección.

    Pórticos y dual II (21.7.3.1): Ash de 21.6.4.1 (ec. 21-3 y 21-4) con todos los estribos y grapas; si llegan vigas
    por las cuatro caras con ancho ≥ ¾ del de la columna, la mitad y s ≤ 15 cm (21.7.3.2). Circular: ρs de 21-2 y 10-5.
    Muros y dual I (21.4.5.5 → 11.11.2, ec. 11-13): Av ≥ 0.2·√f'c·b·s/fy (≥ 3.5·b·s/fy) con los estribos perimetrales.
    """
    f = 0.5 if confinado else 1.0
    art = "21.7.3.2" if confinado else "21.7.3.1"
    coef = 0.2 * math.sqrt(mat.fc)
    if op.nudo_minimo_35:
        coef = max(coef, 3.5)
    caja = sec.caja
    ash_p = ash_total(sec, principales)
    # 21.7.3.1: el refuerzo de 21.6.4 sigue en el nudo; como el Ash, en las dos dimensiones si alguna dirección es de pórticos
    porticos = [any(op.sistema_en(q).es_porticos for q in "XY")] * 2
    ash_req = ash_minimo(sec, mat, s, ash_total(sec, elementos), op, elementos, nucleo_resiste) if any(porticos) and not sec.es_circular else []
    out = []
    for i, d in enumerate("XY"):
        if porticos[i] and sec.es_circular:
            req = max(0.45 * (sec.ag / sec.ach - 1), 0.12) * mat.fc / mat.fyh
            out.append(VerificacionNudo(d, s, sec.dc, f * req * sec.dc * s / 4, acero(sec.estribo).area, art))
        elif porticos[i]:
            v = ash_req[i]
            out.append(VerificacionNudo(d, s, v.bc, f * v.requerido, v.Ash, art))
        else:
            if sec.es_circular:
                b = sec.D
            elif op.ash_bc_norma:
                b = caja.alto if d == "X" else caja.ancho
            else:
                b = caja.ancho if d == "X" else caja.alto
            out.append(VerificacionNudo(d, s, b, coef * b * s / mat.fyh, ash_p[i]))
    return out


# ---------------------------------------------------------------------------
@dataclass
class DisenoZuncho:
    dc: float
    Ach: float
    rho1: float         # 0.45 (Ag/Ach − 1) f'c/fyt   (Art. 10.9.3)
    rho2: float         # 0.12 f'c/fyt                (Art. 21.6.4.1, pórticos)
    Ss: float           # paso por cuantía
    smin: float
    smax: float
    S: float
    rho_col: float
    diametro: str

    @property
    def rho_req(self) -> float:
        return max(self.rho1, self.rho2)

    @property
    def estado(self) -> str:
        ok = self.rho_col >= self.rho_req - 1e-9 and self.S >= self.smin - 1e-9
        return "Cumple" if ok else "No cumple"

    @property
    def texto(self) -> str:
        return (f"Zuncho {self.diametro} @ {self.S:.1f} cm, continuo en toda la altura y anclado "
                f"con 1.5 vueltas adicionales de la barra en cada extremo.")


def zuncho(sec: Seccion, mat: Materiales, op: OpcionesDiseno) -> DisenoZuncho:
    d = acero(sec.estribo)
    dc, ach = sec.dc, sec.ach
    rho1 = 0.45 * (sec.ag / ach - 1) * mat.fc / mat.fyh
    rho2 = 0.12 * mat.fc / mat.fyh if op.sistema_rige.es_porticos else 0.0
    req = max(rho1, rho2)
    Ss = 4 * d.area / (dc * req)
    smin, smax = 2.5 + d.db, 7.5 + d.db
    S = _abajo(min(Ss, smax), op.paso_zuncho)
    return DisenoZuncho(dc, ach, rho1, rho2, Ss, smin, smax, S, 4 * d.area / (dc * S), sec.estribo)


def rho_s(sec: Seccion, s: float) -> float:
    """Cuantía volumétrica de un estribo circular o zuncho a paso s."""
    return 4 * acero(sec.estribo).area / (sec.dc * s)
