"""Proyecto con varias columnas: guardar/abrir en JSON, diseñar todo y resumen general.

El JSON guarda solo los datos de entrada (sección, armado, materiales, cargas, opciones,
estribos adicionales); los resultados se recalculan al abrir.
"""
from __future__ import annotations

import csv
import json
import pathlib
from dataclasses import asdict, dataclass, field, fields
from enum import Enum

from .cargas import CargasServicio, Fuerzas
from .config import COMBINACIONES_E060, OpcionesDiseno, ParametrosMotor, Sistema
from .diseno import Columna, ResultadoDiseno, disenar
from .estribos import ElementoTransversal
from .materiales import Materiales
from .secciones import Seccion, SeccionCircular, SeccionL, SeccionRectangular, SeccionT

VERSION = 1

# atributo interno -> argumento del constructor, por tipo de sección
_SECCIONES = {
    "R": (SeccionRectangular, {"b": "b", "h": "h", "rc": "rc", "esquinas": "g_esq", "laterales_x": "g_lx",
                               "laterales_y": "g_ly", "estribo": "estribo"}),
    "T": (SeccionT, {"bf": "bf", "h": "h", "tf": "tf", "bw": "bw", "rc": "rc", "interseccion": "d_int",
                     "esquinas": "d_esq", "alma": "g_alma", "ala_izquierda": "g_izq", "ala_derecha": "g_der",
                     "ancho_alma": "g_aalma", "ancho_ala": "g_aala", "estribo": "estribo", "giro": "giro"}),
    "L": (SeccionL, {"bx": "bx", "by": "by", "tx": "tx", "ty": "ty", "rc": "rc", "interseccion": "d_int",
                     "esquinas": "d_esq", "ala_x": "g_ax", "ala_y": "g_ay", "ancho_ala_x": "g_anx",
                     "ancho_ala_y": "g_any", "estribo": "estribo", "giro": "giro"}),
    "C": (SeccionCircular, {"D": "D", "rc": "rc", "barras_1": "g1", "barras_2": "g2", "estribo": "estribo"}),
}


def seccion_a_dict(sec: Seccion) -> dict:
    tipo = sec.tipo.value
    _, mapa = _SECCIONES[tipo]
    return {"tipo": tipo, **{arg: _plano(getattr(sec, attr)) for arg, attr in mapa.items()}}


def seccion_de_dict(d: dict) -> Seccion:
    clase, mapa = _SECCIONES[d["tipo"]]
    kw = {k: (tuple(v) if isinstance(v, list) else v) for k, v in d.items() if k in mapa}
    return clase(**kw)


def _plano(v):
    if isinstance(v, Enum):
        return v.value
    if isinstance(v, tuple):
        return list(v)
    return v


def _dataclass_a_dict(obj) -> dict:
    return {k: _plano(v) for k, v in asdict(obj).items()}


def _dataclass_de_dict(clase, d: dict):
    base = clase()
    kw = {}
    for f in fields(clase):
        if f.name not in d:
            continue
        v = d[f.name]
        actual = getattr(base, f.name)
        if isinstance(actual, Enum):
            v = type(actual)(v)
        elif actual is None and isinstance(v, str) and "Sistema" in str(f.type):   # sistema_y opcional
            v = Sistema(v)
        kw[f.name] = v
    return clase(**kw)


def columna_a_dict(c: Columna) -> dict:
    return {
        "nombre": c.nombre, "descripcion": c.descripcion, "nivel": c.nivel,
        "hn": c.hn, "h_viga": c.h_viga, "nudo_confinado": c.nudo_confinado, "m1_m2": c.m1_m2, "k_pandeo": c.k_pandeo, "beta_d": c.beta_d,
        "seccion": seccion_a_dict(c.seccion),
        "materiales": asdict(c.materiales),
        "cargas": {k: list(asdict(getattr(c.cargas, k)).values()) for k in ("CM", "CV", "SX", "SY", "SZ") if getattr(c.cargas, k) is not None},
        "ejes_cruzados": c.cargas.cruzados,
        "opciones": _dataclass_a_dict(c.opciones),
        "params": _dataclass_a_dict(c.params),
        "combinaciones": [list(t) for t in c.tabla_combinaciones],
        "estribos": c.estribos,
        "adicionales": [_dataclass_a_dict(e) for e in c.adicionales],
        "principales": None if c.principales is None else [_dataclass_a_dict(e) for e in c.principales],
    }


def columna_de_dict(d: dict) -> Columna:
    elem = lambda e: ElementoTransversal(**e)          # noqa: E731
    return Columna(
        seccion=seccion_de_dict(d["seccion"]),
        materiales=Materiales(**d["materiales"]),
        hn=d["hn"],
        cargas=CargasServicio(**{k: Fuerzas(*v) for k, v in d["cargas"].items()}, cruzados=bool(d.get("ejes_cruzados"))),
        opciones=_dataclass_de_dict(OpcionesDiseno, d.get("opciones", {})),
        params=_dataclass_de_dict(ParametrosMotor, d.get("params", {})),
        adicionales=[elem(e) for e in d.get("adicionales", [])],
        principales=None if d.get("principales") is None else [elem(e) for e in d["principales"]],
        nombre=d.get("nombre", "C-1"), descripcion=d.get("descripcion", ""), nivel=d.get("nivel", ""),
        k_pandeo=d.get("k_pandeo", 1.0), beta_d=d.get("beta_d", 1.0), m1_m2=d.get("m1_m2", 1.0),
        h_viga=d.get("h_viga", 0.60), estribos=d.get("estribos"), nudo_confinado=bool(d.get("nudo_confinado", False)),
        tabla_combinaciones=([tuple(t) for t in d["combinaciones"]] if "combinaciones" in d
                             else list(COMBINACIONES_E060)),
    )


@dataclass
class Proyecto:
    nombre: str = "Proyecto"
    columnas: list[Columna] = field(default_factory=list)
    resultados: dict[str, ResultadoDiseno] = field(default_factory=dict, repr=False)

    # --- archivo ----------------------------------------------------------
    def guardar(self, ruta) -> pathlib.Path:
        ruta = pathlib.Path(ruta)
        data = {"version": VERSION, "nombre": self.nombre, "columnas": [columna_a_dict(c) for c in self.columnas]}
        ruta.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        return ruta

    @classmethod
    def abrir(cls, ruta) -> "Proyecto":
        data = json.loads(pathlib.Path(ruta).read_text(encoding="utf-8"))
        return cls(data.get("nombre", "Proyecto"), [columna_de_dict(d) for d in data["columnas"]])

    # --- columnas ---------------------------------------------------------
    def agregar(self, col: Columna) -> None:
        if any(c.nombre == col.nombre for c in self.columnas):
            raise ValueError(f"Ya existe una columna llamada {col.nombre}")
        self.columnas.append(col)

    def columna(self, nombre: str) -> Columna:
        return next(c for c in self.columnas if c.nombre == nombre)

    # --- cálculo ----------------------------------------------------------
    def disenar(self) -> dict[str, ResultadoDiseno]:
        self.resultados = {c.nombre: disenar(c) for c in self.columnas}
        return self.resultados

    def resumen(self) -> list[dict]:
        """Una fila por columna con los D/C, cortantes, estribos y estado."""
        if not self.resultados:
            self.disenar()
        filas = []
        for c in self.columnas:
            r = self.resultados[c.nombre]
            fila = {"columna": c.nombre, "nivel": c.nivel, "seccion": c.seccion.designacion,
                    "acero": c.seccion.texto_acero, "rho_%": round(100 * c.seccion.cuantia, 2),
                    "D/C P-Mx": round(r.flexo_x.dc_max, 3), "D/C P-My": round(r.flexo_y.dc_max, 3),
                    "D/C biaxial": round(r.biaxial.dc_max, 3), "D/C V X": round(r.corte["X"].dc, 3),
                    "D/C V Y": round(r.corte["Y"].dc, 3), "estribos": r.espaciamiento.texto,
                    "estado": "Cumple" if r.cumple else "No cumple"}
            fallas = [n for n, _, ok in r.verificaciones if not ok]
            fila["no cumple"] = ", ".join(fallas)
            filas.append(fila)
        return filas

    def exportar_resumen(self, ruta) -> pathlib.Path:
        filas = self.resumen()
        ruta = pathlib.Path(ruta)
        with ruta.open("w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=list(filas[0]), delimiter=";")
            w.writeheader()
            w.writerows(filas)
        return ruta

    def imprimir_resumen(self) -> None:
        filas = self.resumen()
        cab = ["columna", "seccion", "acero", "D/C P-Mx", "D/C P-My", "D/C biaxial", "D/C V X", "D/C V Y", "estado"]
        anchos = [max(len(str(f[k])) for f in filas + [dict(zip(cab, cab))]) for k in cab]
        print("  ".join(k.ljust(a) for k, a in zip(cab, anchos)))
        for f in filas:
            print("  ".join(str(f[k]).ljust(a) for k, a in zip(cab, anchos)))
            if f["no cumple"]:
                print(f"    no cumple: {f['no cumple']}")
