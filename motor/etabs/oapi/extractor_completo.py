# -*- coding: utf-8 -*-
"""
Extractor Completo de Geometría y Fuerzas desde CSI ETABS OAPI.

Genera una instancia de ``ModeloEtabs`` con:
- Metadatos del modelo
- Niveles y elevaciones (Stories)
- Grillas (Grid Systems con coordenadas y burbujas)
- Materiales (Concreto, Acero, Albañilería con f'c, fy, E)
- Secciones Frame y Area (dimensiones, modificadores, recubrimientos, perfiles locales)
- Nudos y apoyos (coordenadas 3D y restricciones)
- Barras / Frames (analítico con ejes locales + prisma 3D extruido)
- Áreas / Shells (muros, placas, losas con normales y sólidos extruidos)
- Cargas y combinaciones
- Fuerzas internas a flexión, cortante, torsión y axial (vigas y columnas)

El ensamblado de pórticos continuos para el diseño lo hace ``conversor_edificio`` a partir de este
modelo (sin depender de ETABS), de modo que también funciona con un JSON guardado.
"""

from __future__ import annotations

import math
import os
import re
import time
from typing import Any, Dict, List, Optional, Set, Tuple

import numpy as np

from ...columnas.reconocer import reconocer_forma
from .casos_memoria import (CASO_MODAL, NOMBRE_ENVOLVENTE_PROPIA, casos_espectrales, sin_sismo_vacio, clasificar_casos_memoria, envolvente_de_campo, etiquetas_casos,
                            lector_campo, lector_filas, nombres_caso,
                            series_memoria, servicio_de_casos)
from .geometria_area import TOL_TOPE, borde_superior, clasificar_area
from .modelo import (
    AreaModelo, BarraModelo, CargasModelo, CasoCarga, Combinacion,
    ExtruidoArea, ExtruidoFrame, FuerzasBarra, FuerzasModelo,
    GrillaModelo, ItemCombinacion, MaterialModelo, MetaModelo, ModeloEtabs,
    NivelModelo, NudoModelo, PatronCarga, SeccionAreaModelo,
    SeccionFrameModelo, Vec, ZonaRigida
)
from .section_designer import METALICA, ContornoSD, LectorSD, contorno_cruz, contorno_trapecio

# Envolvente de muros por pier (Results.PierForce con la combinación envolvente): desactivada; son ~7 s de ETABS en un
# edificio grande. Las placas se diseñan con las fuerzas por caso (piers_casos), que se leen siempre.
EXTRAER_FUERZAS_MUROS = False

CANDIDATOS_ENVOLVENTE = ("ENVOLVENTE", "ENV", "ENVELOPE", "COMB_ENV", "ENVOLVENTE 1")
CANDIDATOS_SERVICIO = ("PM=CM+CV", "CM+CV", "CARGA SERVICIO", "SERVICIO", "GRAVEDAD", "DEAD+LIVE", "CM", "DEAD")


def sugerir_combos(cargas: CargasModelo) -> Tuple[Optional[str], Optional[str]]:
    """(envolvente de diseño, servicio) sugeridos según los nombres y tipos de combinaciones del modelo."""
    combos = [c.nombre for c in cargas.combinaciones]
    nombres = combos + [c.nombre for c in cargas.casos]
    env = next((cn for cand in CANDIDATOS_ENVOLVENTE for cn in combos if cn.strip().upper() == cand), None)
    if env is None:
        env = next((c.nombre for c in cargas.combinaciones if c.tipo == "envolvente"), combos[-1] if combos else None)
    serv = next((cn for cand in CANDIDATOS_SERVICIO for cn in nombres if cn.strip().upper() == cand), None)
    return env, serv


_PATRONES_CASOS = {
    "CM": r"^(dead|cm|pp|d|muerta|carga muerta|peso propio|sdead|super ?dead|scm|acabados?|tabiquer[ií]a)$",
    "CV": r"^(live|cv|viva|carga viva|l|lr|cvt|cv ?techo|live ?roof)$",
    "SX": r"^(sx|sdx|sxx|sismo ?x|sis ?x|ex|espectro ?x|esp ?x|din ?x|spec ?x|rsx|sx ?din(amico)?|sx ?est(atico)?)$",
    "SY": r"^(sy|sdy|syy|sismo ?y|sis ?y|ey|espectro ?y|esp ?y|din ?y|spec ?y|rsy|sy ?din(amico)?|sy ?est(atico)?)$",
}


def sugerir_casos_columnas(cargas: CargasModelo) -> Dict[str, str]:
    """Casos de servicio CM, CV, SX, SY para las columnas según los nombres de los casos del modelo.

    CM y CV suman todos los casos que coinciden ("Dead+CM"); en el sismo se prefiere el espectral.
    """
    out: Dict[str, str] = {}
    for clave, patron in _PATRONES_CASOS.items():
        hallados = [c for c in cargas.casos if re.match(patron, c.nombre.strip(), re.IGNORECASE)]
        if not hallados:
            continue
        if clave in ("CM", "CV"):
            out[clave] = "+".join(c.nombre for c in hallados)
        else:
            espectral = [c for c in hallados if "spectr" in str(c.tipo).lower() or "espectr" in str(c.tipo).lower()]
            out[clave] = (espectral or hallados)[0].nombre
    return out


class ExtractorEtabsCompleto:
    """Extrae toda la información geométrica, estructural y de análisis desde un SapModel de ETABS."""

    def __init__(self, sap_model: Any, extraer_fuerzas: bool = True,
                 combo_envolvente: Optional[str] = None, combo_servicio: Optional[str] = None,
                 casos_columnas: Optional[Dict[str, str]] = None,
                 casos_asignados: Optional[Dict[str, List[str]]] = None, envolvente_propia: bool = False,
                 solo_base: bool = False) -> None:
        self.m = sap_model
        self.extraer_fuerzas_flag = extraer_fuerzas
        self.solo_base = bool(solo_base)     # sin fuerzas de vigas: el modelo de los muros discretizados de la cimentación
        self.combo_envolvente = combo_envolvente
        self.combo_servicio = combo_servicio
        self.casos_asignados = casos_asignados or None
        self.envolvente_propia = bool(envolvente_propia)
        self.casos_columnas = {k: v for k, v in (casos_columnas or casos_asignados or {}).items() if v}
        self.advertencias: List[str] = []
        self.material_seccion_area: Dict[str, str] = {}   # sección de área → tipo de su material («albanileria»…)
        self._tipos_material: Dict[str, int] = {}          # material → eMatType
        self._fc_material: Dict[str, Optional[float]] = {}  # material → f'c
        self._lector_sd: Optional[LectorSD] = None         # secciones del Section Designer, si el modelo tiene
        self._cruces: Optional[Dict[str, Dict[str, Any]]] = None      # secciones «Concrete Cross», si el modelo tiene

    def leer_casos(self) -> Tuple[MetaModelo, CargasModelo]:
        """Lectura rápida (sin geometría) de metadatos, casos y combinaciones para elegir su uso."""
        return self._extraer_metadatos(), self._extraer_cargas()

    def extraer(self) -> ModeloEtabs:
        """Ejecuta el pipeline completo de extracción."""
        t_inicio = time.time()
        print("\n" + "=" * 80)
        print("  INICIANDO EXTRACCIÓN COMPLETA DE MODELO ETABS (GEOMETRÍA 3D + FUERZAS)")
        print("=" * 80)

        # 1. Metadatos
        print("[1/8] Extrayendo metadatos y estado del modelo...")
        meta = self._extraer_metadatos()

        # 2. Niveles
        print("[2/8] Extrayendo niveles y cotas (Stories)...")
        niveles = self._extraer_niveles()
        print(f"      -> {len(niveles)} niveles detectados.")

        # 3. Grillas
        print("[3/8] Extrayendo sistemas de grillas y ejes...")
        grillas = self._extraer_grillas()
        print(f"      -> {len(grillas)} ejes de grilla procesados.")

        # 4. Materiales y Secciones
        print("[4/8] Extrayendo materiales y secciones transversales...")
        materiales = self._extraer_materiales()
        self._fc_material = {q.nombre: q.fc for q in materiales}
        secciones_frame = self._extraer_secciones_frame()
        secciones_area = self._extraer_secciones_area()
        print(f"      -> {len(materiales)} materiales, {len(secciones_frame)} secciones frame, {len(secciones_area)} secciones area.")

        # 5. Nudos y Apoyos
        print("[5/8] Extrayendo nudos y condiciones de contorno...")
        nudos, mapa_nudos = self._extraer_nudos(niveles)
        self.mapa_nudos = mapa_nudos
        print(f"      -> {len(nudos)} nudos extraídos.")

        # 6. Elementos Frame (Barras: Columnas, Vigas, Arriostres)
        print("[6/8] Extrayendo barras (frames) y generando geometría analítica + extruida...")
        mapa_sec_frame = {s.nombre: s for s in secciones_frame}
        barras = self._extraer_barras(mapa_nudos, mapa_sec_frame)
        n_col = sum(1 for b in barras if b.tipo == "columna")
        n_vig = sum(1 for b in barras if b.tipo == "viga")
        print(f"      -> {len(barras)} barras procesadas ({n_col} columnas, {n_vig} vigas).")

        # 7. Elementos Area (Shells: Muros/Placas, Losas)
        print("[7/8] Extrayendo elementos de área (placas, muros, losas) y prismas extruidos...")
        mapa_sec_area = {s.nombre: s for s in secciones_area}
        tipo_material = {q.nombre: q.tipo for q in materiales}
        self.material_seccion_area = {q.nombre: tipo_material.get(q.material, "") for q in secciones_area}
        areas = self._extraer_areas(mapa_nudos, mapa_sec_area)
        n_mur = sum(1 for a in areas if a.tipo == "muro")
        n_los = sum(1 for a in areas if a.tipo == "losa")
        print(f"      -> {len(areas)} áreas procesadas ({n_mur} muros/placas, {n_los} losas).")

        # 8. Cargas y Fuerzas Internas
        print("[8/8] Extrayendo cargas, combinaciones y fuerzas internas...")
        cargas = self._extraer_cargas()
        self._extraer_cargas_objetos(areas, barras)
        fuerzas = None
        if self.extraer_fuerzas_flag and meta.analizado:
            fuerzas = self._extraer_fuerzas(barras, cargas, areas)
            meta.combos_diseno = list(fuerzas.combos)
            meta.servicio = list(fuerzas.servicio)
            print(f"      -> Fuerzas internas extraídas para {len(fuerzas.barras)} barras.")
        else:
            if not meta.analizado:
                self.advertencias.append("El modelo no está analizado: no se extrajeron fuerzas internas.")
                print("      [i] El modelo no está analizado o locked=False; se omite extracción de fuerzas.")
        meta.casos_analizados = [c.nombre for c in cargas.casos if c.estado == 4]

        meta.tiempo_extraccion_s = round(time.time() - t_inicio, 2)
        meta.advertencias = list(self.advertencias)

        modelo = ModeloEtabs(
            meta=meta,
            niveles=niveles,
            grillas=grillas,
            materiales=materiales,
            secciones_frame=secciones_frame,
            secciones_area=secciones_area,
            nudos=nudos,
            barras=barras,
            areas=areas,
            cargas=cargas,
            diafragmas=self._extraer_lista_segura(lambda: self.m.Diaphragm.GetNameList(0, [])),
            piers=self._extraer_lista_segura(lambda: self.m.PierLabel.GetNameList(0, [])),
            fuerzas=fuerzas,
        )

        print("\n" + "=" * 80)
        res = modelo.resumen()
        print("  [+] EXTRACCIÓN EXITOSA:")
        print(f"      - Niveles: {res['niveles']} | Grillas: {res['grillas']} | Nudos: {res['nudos']}")
        print(f"      - Columnas: {res['columnas']} | Vigas: {res['vigas']} | Muros: {res['muros']} | Losas: {res['losas']}")
        print(f"      - Barras con fuerzas: {res['barras_con_fuerzas']}")
        print(f"      - Tiempo total: {meta.tiempo_extraccion_s} s")
        print("=" * 80 + "\n")

        return modelo

    # -----------------------------------------------------------------------
    # Sub-rutinas de extracción
    # -----------------------------------------------------------------------

    def _extraer_metadatos(self) -> MetaModelo:
        meta = MetaModelo()
        try:
            meta.archivo = self.m.GetModelFilename(True)
            meta.nombre = os.path.splitext(os.path.basename(meta.archivo))[0]
        except Exception:
            pass

        try:
            ver = self.m.GetVersion("", 0.0)
            meta.version_programa = f"ETABS v{ver[0]}"
        except Exception:
            meta.version_programa = "ETABS"

        try:
            meta.analizado = bool(self.m.GetModelIsLocked())
        except Exception:
            meta.analizado = False

        meta.fecha_extraccion = time.strftime("%Y-%m-%d %H:%M:%S")
        return meta

    def _extraer_niveles(self) -> List[NivelModelo]:
        niveles: List[NivelModelo] = []
        try:
            st2 = self.m.Story.GetStories_2(0.0, 0, [], [], [], [], [], [], [], [])
            base_elev = float(st2[0])
            n_stories = int(st2[1])
            nombres = list(st2[2])
            elevs = [float(z) for z in st2[3]]
            alturas = [float(h) for h in st2[4]]
            maestros = list(st2[5])
            similares = list(st2[6])

            # Nivel Base
            niveles.append(NivelModelo(nombre="Base", z=round(base_elev, 4), altura=0.0, es_base=True))

            # Pisos
            for i in range(n_stories):
                niveles.append(NivelModelo(
                    nombre=str(nombres[i]),
                    z=round(elevs[i], 4),
                    altura=round(alturas[i], 4),
                    es_base=False,
                    es_maestro=bool(maestros[i]),
                    similar_a=str(similares[i]) if similares[i] and str(similares[i]).lower() != "none" else None,
                ))
            # Ordenar por elevación ascendente
            niveles.sort(key=lambda n: n.z)
        except Exception as e:
            self.advertencias.append(f"Error al extraer niveles vía GetStories_2: {e}")
            # Fallback simple
            try:
                st = self.m.Story.GetStories(0, [], [], [], [], [], [], [])
                for i in range(st[0]):
                    niveles.append(NivelModelo(
                        nombre=str(st[1][i]),
                        z=round(float(st[2][i]), 4),
                        altura=round(float(st[3][i]), 4),
                        es_base=(str(st[1][i]).lower() == "base" or float(st[2][i]) == 0.0),
                    ))
                niveles.sort(key=lambda n: n.z)
            except Exception as e2:
                self.advertencias.append(f"Error en fallback de niveles: {e2}")

        return niveles

    def _extraer_grillas(self) -> List[GrillaModelo]:
        grillas: List[GrillaModelo] = []
        try:
            gn = self.m.GridSys.GetNameList(0, [])
            nombres_sistemas = list(gn[1]) if gn[0] > 0 else []
            for sys_name in nombres_sistemas:
                try:
                    g2 = self.m.GridSys.GetGridSys_2(sys_name, 0.0, 0.0, 0.0, "", 0, 0, [], [], [], [], [], [], [], [])
                    # g2: Xo, Yo, RZ, GridSysType, NumXLines, NumYLines, GridLineIDX, GridLineIDY, OrdinateX, OrdinateY, VisibleX, VisibleY, BubbleLocX, BubbleLocY
                    x_lines = list(g2[6])
                    y_lines = list(g2[7])
                    x_coords = [float(x) for x in g2[8]]
                    y_coords = [float(y) for y in g2[9]]
                    x_vis = [bool(v) for v in g2[10]]
                    y_vis = [bool(v) for v in g2[11]]
                    x_bub = list(g2[12])
                    y_bub = list(g2[13])

                    if not x_coords or not y_coords:
                        continue

                    min_x, max_x = min(x_coords), max(x_coords)
                    min_y, max_y = min(y_coords), max(y_coords)
                    margen_x = max(1.0, (max_x - min_x) * 0.08)
                    margen_y = max(1.0, (max_y - min_y) * 0.08)

                    # Líneas en X (coordenada X constante, corren a lo largo de Y)
                    for idx, x_val in enumerate(x_coords):
                        nom = str(x_lines[idx])
                        grillas.append(GrillaModelo(
                            sistema=sys_name,
                            nombre=nom,
                            orientacion="X",
                            coordenada=round(x_val, 4),
                            x1=round(x_val, 4),
                            y1=round(min_y - margen_y, 4),
                            x2=round(x_val, 4),
                            y2=round(max_y + margen_y, 4),
                            visible=x_vis[idx] if idx < len(x_vis) else True,
                            burbuja=str(x_bub[idx]) if idx < len(x_bub) else "End",
                        ))

                    # Líneas en Y (coordenada Y constante, corren a lo largo de X)
                    for idx, y_val in enumerate(y_coords):
                        nom = str(y_lines[idx])
                        grillas.append(GrillaModelo(
                            sistema=sys_name,
                            nombre=nom,
                            orientacion="Y",
                            coordenada=round(y_val, 4),
                            x1=round(min_x - margen_x, 4),
                            y1=round(y_val, 4),
                            x2=round(max_x + margen_x, 4),
                            y2=round(y_val, 4),
                            visible=y_vis[idx] if idx < len(y_vis) else True,
                            burbuja=str(y_bub[idx]) if idx < len(y_bub) else "End",
                        ))
                except Exception as ex_g:
                    self.advertencias.append(f"Error procesando sistema de grilla '{sys_name}': {ex_g}")
        except Exception as e:
            self.advertencias.append(f"Error extrayendo grillas: {e}")

        return grillas

    def _extraer_materiales(self) -> List[MaterialModelo]:
        materiales: List[MaterialModelo] = []
        # f'c se lee en tonf/m² (× 0.1 = kg/cm²): exige que ETABS esté en Tonf-m (código 12)
        try:
            if self.m.GetPresentUnits() != 12:
                self.m.SetPresentUnits(12)
            if self.m.GetPresentUnits() != 12:
                self.advertencias.append("ETABS no quedó en unidades Tonf-m: los f'c leídos pueden estar mal convertidos.")
        except Exception as e:
            self.advertencias.append(f"No se pudieron verificar las unidades de ETABS antes de leer materiales: {e}")
        try:
            pm = self.m.PropMaterial.GetNameList(0, [])
            nombres = list(pm[1]) if pm[0] > 0 else []
            for n in nombres:
                m_tipo_etabs = 0
                try:
                    m_tipo_etabs = self.m.PropMaterial.GetMaterial(n, 0, 0, "", "")[0]
                except Exception:
                    pass

                # Tipos ETABS: 1: Acero, 2: Concreto, 3: Sin diseño, 4: Aluminio, 5: ColdFormed, 6: Rebar, 7: Tendon, 8: Albañilería
                mapa_tipos = {
                    1: "acero", 2: "concreto", 6: "refuerzo", 7: "tendon", 8: "albanileria", 4: "aluminio"
                }
                tipo_str = mapa_tipos.get(m_tipo_etabs, "otro")

                E_mod = 0.0
                nu = 0.2
                try:
                    iso = self.m.PropMaterial.GetMPIsotropic(n, 0.0, 0.0, 0.0, 0.0)
                    E_mod = round(float(iso[0]), 2)  # tonf/m2
                    nu = round(float(iso[1]), 3)
                except Exception:
                    pass

                peso_esp = 2.4
                try:
                    wm = self.m.PropMaterial.GetWeightAndMass(n, 0.0, 0.0)
                    peso_esp = round(float(wm[0]), 3)  # tonf/m3
                except Exception:
                    pass

                fc_val: Optional[float] = None
                fy_val: Optional[float] = None
                fu_val: Optional[float] = None

                # Concreto f'c
                if tipo_str == "concreto":
                    try:
                        # tonf/m2 * 0.1 = kgf/cm2
                        fc_raw = self.m.PropMaterial.GetOConcrete_1(n, 0.0, False, 0.0, 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0)[0]
                        fc_val = round(float(fc_raw) * 0.1, 1)
                    except Exception as ex_fc:
                        # Sin valor: el conversor usa 210 kg/cm² y lo avisa
                        self.advertencias.append(f"No se pudo leer el f'c del material '{n}': {ex_fc}")

                # Acero de refuerzo fy
                if tipo_str in ("refuerzo", "acero"):
                    try:
                        reb = self.m.PropMaterial.GetORebar_1(n, 0.0, 0.0, 0.0, 0.0, 0, 0, 0.0, 0.0, 0.0, False)
                        fy_val = round(float(reb[0]) * 0.1, 1)
                        fu_val = round(float(reb[1]) * 0.1, 1)
                    except Exception:
                        try:
                            stl = self.m.PropMaterial.GetOSteel_1(n, 0.0, 0.0, 0.0, 0.0, 0, 0, 0.0, 0.0, 0.0, 0.0)
                            fy_val = round(float(stl[0]) * 0.1, 1)
                            fu_val = round(float(stl[1]) * 0.1, 1)
                        except Exception:
                            fy_val = 4200.0

                materiales.append(MaterialModelo(
                    nombre=n,
                    tipo=tipo_str,
                    E=E_mod,
                    nu=nu,
                    peso_especifico=peso_esp,
                    fc=fc_val,
                    fy=fy_val,
                    fu=fu_val,
                ))
        except Exception as e:
            self.advertencias.append(f"Error extrayendo materiales: {e}")

        return materiales

    def _nombres_secciones_frame(self) -> List[str]:
        """Las secciones de la lista de ETABS y las asignadas a barras que no estén en ella (en algún modelo con secciones
        importadas la lista llega vacía)."""
        nombres: List[str] = []
        try:
            pf = self.m.PropFrame.GetNameList(0, [])
            nombres = [str(n) for n in pf[1]] if pf[0] > 0 else []
        except Exception as e:
            self.advertencias.append(f"Error leyendo la lista de secciones: {e}")
        try:
            asignadas = self.m.FrameObj.GetAllFrames(0, [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [])[2]
            nombres += [str(n) for n in asignadas if n and str(n).upper() != "NONE"]
        except Exception:
            pass          # sin barras legibles: lo avisa _extraer_barras
        return list(dict.fromkeys(nombres))

    def _extraer_secciones_frame(self) -> List[SeccionFrameModelo]:
        secciones: List[SeccionFrameModelo] = []
        try:
            for n in self._nombres_secciones_frame():
                tipo_oapi = 0
                try:
                    tipo_oapi = self.m.PropFrame.GetTypeOAPI(n, 0)[0]
                except Exception:
                    pass

                t3 = 0.0
                t2 = 0.0
                mat_name = ""
                forma = "general"
                tf = tw = 0.0
                espejo2 = espejo3 = False
                segmentos: List[List[float]] = []
                contorno: List[Vec] = []
                motivo = ""

                # 8: Rectangular
                if tipo_oapi == 8:
                    forma = "rectangular"
                    try:
                        rect = self.m.PropFrame.GetRectangle(n, "", "", 0.0, 0.0, 0, "", "")
                        mat_name = str(rect[1])
                        t3 = round(float(rect[2]), 4)  # peralte local 2
                        t2 = round(float(rect[3]), 4)  # ancho local 3
                    except Exception:
                        pass
                # 9: Circular
                elif tipo_oapi == 9:
                    forma = "circular"
                    try:
                        circ = self.m.PropFrame.GetCircle(n, "", "", 0.0, 0, "", "")
                        mat_name = str(circ[1])
                        t3 = round(float(circ[2]), 4)
                        t2 = t3
                    except Exception:
                        pass
                # 28 y 35: L y T de concreto. Sus medidas y espejos; el espesor del alma llega en el ala y en la punta
                elif tipo_oapi in (28, 35):
                    forma = "L" if tipo_oapi == 28 else "T"
                    try:
                        if forma == "L":
                            r = self.m.PropFrame.GetConcreteL(n, "", "", 0.0, 0.0, 0.0, 0.0, 0.0, False, False, 0, "", "")
                            espejo2, espejo3 = bool(r[7]), bool(r[8])
                        else:
                            r = self.m.PropFrame.GetConcreteTee(n, "", "", 0.0, 0.0, 0.0, 0.0, 0.0, False, 0, "", "")
                            espejo3 = bool(r[7])
                        mat_name = str(r[1])
                        t3, t2, tf = (round(float(v), 4) for v in r[2:5])
                        tw = round((float(r[5]) + float(r[6])) / 2, 4)
                        if abs(float(r[5]) - float(r[6])) > 1e-3:
                            self.advertencias.append(f"Sección «{n}»: alma de espesor variable; se usa el promedio, {tw * 100:g} cm.")
                    except Exception:
                        pass
                # 14: no prismática. Sus segmentos, si todas sus secciones extremas son rectangulares
                elif tipo_oapi == 14:
                    forma = "no_prismatica"
                    try:
                        segmentos, mat_name = self._segmentos_no_prismaticos(n)
                    except Exception as e:
                        self.advertencias.append(f"Sección «{n}»: no se pudieron leer sus segmentos ({e}).")
                # Section Designer, trapezoidal y cruz (ETABS 20 no da el tipo de la trapezoidal: 0). Su contorno; si resulta
                # rectangular o circular, como cualquiera
                elif tipo_oapi in (13, 46, 38, 0):
                    try:
                        mat_name, leido = self._contorno_seccion(n, tipo_oapi)
                        contorno, motivo = leido.contorno, leido.motivo
                    except Exception as e:
                        if tipo_oapi:
                            self.advertencias.append(f"Sección «{n}»: no se pudo leer su geometría ({e}).")
                    if contorno:
                        forma, dims = reconocer_forma([[100 * u, 100 * v] for u, v in contorno])
                        t3, t2 = (round(max(p[k] for p in contorno) - min(p[k] for p in contorno), 4) for k in (0, 1))
                        if forma == "C":
                            t3 = t2 = round(dims["D"] / 100, 4)
                        forma = {"R": "rectangular", "C": "circular"}.get(forma, "poligonal")
                        contorno = contorno if forma == "poligonal" else []
                else:
                    # Otros tipos (I, tubo, etc.)
                    try:
                        mat_name = str(self.m.PropFrame.GetMaterial(n, "")[0])
                    except Exception:
                        pass

                # Modificadores y propiedades
                mods = [1.0] * 8
                try:
                    m_arr = self.m.PropFrame.GetModifiers(n, [])
                    if m_arr and m_arr[0]:
                        mods = [round(float(v), 5) for v in m_arr[0]]
                except Exception:
                    pass

                area = t3 * t2
                i33 = (t2 * (t3 ** 3)) / 12.0 if (t2 and t3) else 0.0
                i22 = (t3 * (t2 ** 3)) / 12.0 if (t2 and t3) else 0.0
                try:
                    sp = self.m.PropFrame.GetSectProps(n, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
                    area = round(float(sp[0]), 5)
                    i33 = round(float(sp[5]), 7)
                    i22 = round(float(sp[4]), 7)
                except Exception:
                    pass

                # Armadura y recubrimientos
                uso_conc = None
                mat_ref = ""
                rec_sup = None
                rec_inf = None
                rec_col = None

                # Intentar leer RebarBeam
                try:
                    # El último elemento de la tupla OAPI es el código de retorno (0 = la sección tiene ese refuerzo)
                    rb = self.m.PropFrame.GetRebarBeam(n, "", "", 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)
                    if rb and rb[-1] == 0:
                        uso_conc = "viga"
                        mat_ref = str(rb[0])
                        rec_sup = round(float(rb[2]), 4)
                        rec_inf = round(float(rb[3]), 4)
                except Exception:
                    pass

                # Intentar leer RebarColumn
                if uso_conc is None:
                    try:
                        rc = self.m.PropFrame.GetRebarColumn(n, "", "", 0, 0, 0.0, 0, 0, 0, "", "", 0.0, 0, 0, False)
                        if rc and rc[-1] == 0:
                            uso_conc = "columna"
                            mat_ref = str(rc[0])
                            rec_col = round(float(rc[4]), 4)
                    except Exception:
                        pass

                # Si no se detectó por rebar, deducir por el nombre (ej. VP, C1, etc.)
                if uso_conc is None:
                    nom_upper = n.upper()
                    if nom_upper.startswith("C") or "COL" in nom_upper:
                        uso_conc = "columna"
                    elif nom_upper.startswith("V") or "BEAM" in nom_upper or "VIGA" in nom_upper:
                        uso_conc = "viga"

                # Generar perfil local 2D para extrusión [u2, u3]
                perfil_local: List[Vec] = []
                if forma == "rectangular" and t2 > 0 and t3 > 0:
                    h2 = t3 / 2.0
                    b2 = t2 / 2.0
                    perfil_local = [
                        [-b2, -h2],
                        [b2, -h2],
                        [b2, h2],
                        [-b2, h2],
                    ]
                elif forma == "circular" and t3 > 0:
                    rad = t3 / 2.0
                    puntos_circ = 16
                    for ic in range(puntos_circ):
                        ang = 2.0 * math.pi * ic / puntos_circ
                        perfil_local.append([round(rad * math.cos(ang), 5), round(rad * math.sin(ang), 5)])
                elif contorno:
                    perfil_local = [list(p) for p in contorno]
                else:
                    # Perfil por defecto
                    dt = 0.30
                    perfil_local = [[-dt/2, -dt/2], [dt/2, -dt/2], [dt/2, dt/2], [-dt/2, dt/2]]

                secciones.append(SeccionFrameModelo(
                    nombre=n,
                    forma=forma,
                    tipo_etabs=tipo_oapi,
                    material=mat_name,
                    t3=t3,
                    t2=t2,
                    tf=tf,
                    tw=tw,
                    espejo2=espejo2,
                    espejo3=espejo3,
                    segmentos=segmentos,
                    contorno=contorno,
                    motivo_sin_medidas=motivo,
                    area=area,
                    I33=i33,
                    I22=i22,
                    modificadores=mods,
                    uso_concreto=uso_conc,
                    material_refuerzo=mat_ref,
                    recubrimiento_sup=rec_sup,
                    recubrimiento_inf=rec_inf,
                    recubrimiento_col=rec_col,
                    perfil_local=perfil_local,
                ))
        except Exception as e:
            self.advertencias.append(f"Error extrayendo secciones frame: {e}")

        return secciones

    def _contorno_seccion(self, nombre: str, tipo: int) -> Tuple[str, ContornoSD]:
        """(material, contorno de concreto) de una sección del Section Designer (13), trapezoidal (46) o en cruz (38); con tipo 0,
        el que ETABS no pudo dar, el de la trapezoidal o la cruz si es una de ellas."""
        pf = self.m.PropFrame
        if tipo in (0, 46):
            r = pf.GetTrapezoidal(nombre, "", "", 0.0, 0.0, 0.0, 0, "", "")
            if r[-1] == 0:
                return str(r[1]), contorno_trapecio(*(float(v) for v in r[2:5]))
        if tipo != 13:
            if self._cruces is None:
                self._cruces = {str(q.get("Name")): q for q in self._tabla("Frame Section Property Definitions - Concrete Cross") or []}
            q = self._cruces.get(nombre)
            return str(pf.GetMaterial(nombre, "")[0]), contorno_cruz(*(float(q[k]) for k in ("t3", "t2", "tf", "tw"))) if q else ContornoSD()
        r = pf.GetSDSection(nombre, "", 0, [], [], 0, 0, "", "")
        if r[-1] != 0:
            return str(pf.GetMaterial(nombre, "")[0]), ContornoSD()
        base = str(r[0])
        if self._lector_sd is None:
            self._lector_sd = LectorSD(self._tabla, self._es_concreto)
        leido = self._lector_sd.leer(nombre, [int(c) for c in r[3] or ()])
        if not leido.materiales:
            return base, leido if leido.motivo or self._es_concreto(base) else ContornoSD(motivo=METALICA)
        # El concreto es el de la forma dibujada; el material base solo sirve a ETABS para transformar la sección
        fc = lambda n: self._fc_material.get(n) or math.inf   # noqa: E731
        propio = min(leido.materiales, key=fc)
        if len(leido.materiales) > 1:
            self.advertencias.append(f"Sección «{nombre}»: tiene formas de distinto concreto; se usa el de menor f'c, «{propio}».")
        elif leido.contorno and fc(propio) != fc(base):
            self.advertencias.append(f"Sección «{nombre}»: su forma es de «{propio}» y su material base, «{base}»; se usa «{propio}».")
        return propio, leido

    def _es_concreto(self, material: str) -> bool:
        """Solo descarta el acero estructural (eMatType 1): un material que no se pueda leer no quita la sección."""
        if material not in self._tipos_material:
            try:
                self._tipos_material[material] = int(self.m.PropMaterial.GetMaterial(material, 0, 0, "", "")[0])
            except Exception:
                self._tipos_material[material] = 2
        return self._tipos_material[material] != 1

    def _segmentos_no_prismaticos(self, nombre: str) -> Tuple[List[List[float]], str]:
        """(segmentos, material) de una sección no prismática, de I a J: [t3 inicio, t2 inicio, t3 fin, t2 fin, largo, tipo de
        largo (1 relativo, 2 absoluto)]. Sin segmentos si alguna de sus secciones no es rectangular."""
        r = self.m.PropFrame.GetNonPrismatic(nombre, 0, [], [], [], [], [], [], 0, "", "")
        if not r or r[-1] != 0:
            return [], ""
        medidas: Dict[str, Tuple[float, float]] = {}
        material = ""
        for s in dict.fromkeys(list(r[1]) + list(r[2])):
            if self.m.PropFrame.GetTypeOAPI(s, 0)[0] != 8:
                return [], ""
            q = self.m.PropFrame.GetRectangle(s, "", "", 0.0, 0.0, 0, "", "")
            medidas[s] = (round(float(q[2]), 4), round(float(q[3]), 4))
            material = material or str(q[1])
        return [[*medidas[a], *medidas[b], round(float(L), 4), int(t)] for a, b, L, t in zip(r[1], r[2], r[3], r[4])], material

    def _extraer_secciones_area(self) -> List[SeccionAreaModelo]:
        secciones: List[SeccionAreaModelo] = []
        try:
            pa = self.m.PropArea.GetNameList(0, [])
            nombres = list(pa[1]) if pa[0] > 0 else []
            for n in nombres:
                tipo = "otro"
                mat_name = ""
                espesor = 0.0
                tipo_shell = 1
                tipo_losa = 0
                nervios: Dict[str, float] = {}

                # 1. Probar Slab
                try:
                    sl = self.m.PropArea.GetSlab(n, 0, 0, "", 0.0, 0, "", "")
                    if sl and sl[2]:
                        tipo = "losa"
                        tipo_losa = int(sl[0])
                        tipo_shell = int(sl[1])
                        mat_name = str(sl[2])
                        espesor = float(sl[3])
                        if tipo_losa in (3, 4):      # nervada o reticular: dimensiones reales de los nervios
                            rb = (self.m.PropArea.GetSlabRibbed(n, 0, 0, 0, 0, 0, 0) if tipo_losa == 3
                                  else self.m.PropArea.GetSlabWaffle(n, 0, 0, 0, 0, 0, 0))
                            if rb and int(rb[-1]) == 0:
                                nervios = {"h": float(rb[0]), "hf": float(rb[1]), "bw_sup": float(rb[2]), "bw_inf": float(rb[3]),
                                           "s": float(rb[4]), "direccion": float(rb[5]) if tipo_losa == 3 else 0.0}
                except Exception:
                    pass

                # 2. Probar Wall
                if tipo == "otro":
                    try:
                        wl = self.m.PropArea.GetWall(n, 0, 0, "", 0.0, 0, "", "")
                        if wl and wl[2]:
                            tipo = "muro"
                            tipo_shell = int(wl[1])
                            mat_name = str(wl[2])
                            espesor = float(wl[3])
                    except Exception:
                        pass

                # 3. Probar Deck
                if tipo == "otro":
                    try:
                        dk = self.m.PropArea.GetDeck(n, 0, 0, "", 0.0, 0, "", "")
                        if dk and dk[2]:
                            tipo = "deck"
                            tipo_shell = int(dk[1])
                            mat_name = str(dk[2])
                            espesor = float(dk[3])
                    except Exception:
                        pass

                # Modificadores
                mods = [1.0] * 10
                try:
                    m_arr = self.m.PropArea.GetModifiers(n, [])
                    if m_arr and m_arr[0]:
                        mods = [round(float(v), 5) for v in m_arr[0]]
                except Exception:
                    pass

                # Deducir espesor de render si en ETABS es muy pequeño o nulo (membranas/aligerados)
                espesor_render = espesor
                estimado = False
                if espesor_render < 0.05:
                    # Analizar texto del nombre (ej. "LA 20", "e=13", "H=22", "e=24")
                    m_num = re.search(r'(?:e|h|la|los|espesor)\s*[=:-]?\s*(\d+(?:\.\d+)?)', n, re.IGNORECASE)
                    if m_num:
                        val_cm = float(m_num.group(1))
                        # Si es entre 5 y 100 probablemente son cm
                        if 5.0 <= val_cm <= 100.0:
                            espesor_render = val_cm / 100.0
                            estimado = True
                    elif "20" in n:
                        espesor_render = 0.20
                        estimado = True
                    else:
                        espesor_render = 0.20
                        estimado = True

                secciones.append(SeccionAreaModelo(
                    nombre=n,
                    tipo=tipo,
                    tipo_shell=tipo_shell,
                    material=mat_name,
                    espesor=round(espesor, 4),
                    espesor_render=round(espesor_render, 4),
                    espesor_estimado=estimado,
                    modificadores=mods,
                    tipo_losa=tipo_losa,
                    nervios=nervios,
                ))
        except Exception as e:
            self.advertencias.append(f"Error extrayendo secciones area: {e}")
        # Losas que reparten en una dirección («One Way Load Distribution»): solo está en la tabla
        una = {str(f.get("Name")) for f in self._tabla("Slab Property Definitions") or [] if str(f.get("OneWayLoad")).lower() == "yes"}
        for s in secciones:
            s.una_direccion = s.nombre in una

        return secciones

    def _extraer_nudos(self, niveles: List[NivelModelo]) -> Tuple[List[NudoModelo], Dict[str, NudoModelo]]:
        nudos: List[NudoModelo] = []
        mapa_nudos: Dict[str, NudoModelo] = {}

        try:
            pts = self.m.PointObj.GetAllPoints(0, [], [], [], [])
            nombres = list(pts[1])
            xs = [float(v) for v in pts[2]]
            ys = [float(v) for v in pts[3]]
            zs = [float(v) for v in pts[4]]

            # Labels y Story
            labels = [""] * len(nombres)
            stories = [""] * len(nombres)
            try:
                lbls = self.m.PointObj.GetLabelNameList(0, [], [], [])
                if lbls and len(lbls[1]) == len(nombres):
                    n_map = {str(lbls[1][i]): (str(lbls[2][i]), str(lbls[3][i])) for i in range(len(lbls[1]))}
                    for i, nom in enumerate(nombres):
                        if nom in n_map:
                            labels[i], stories[i] = n_map[nom]
            except Exception:
                pass

            # Cota base
            z_base = min((n.z for n in niveles), default=0.0)

            for i, nom in enumerate(nombres):
                x, y, z = xs[i], ys[i], zs[i]
                restr = [False] * 6
                # Si está cerca de la base, consultar restricciones
                if abs(z - z_base) < 0.15:
                    try:
                        r_res = self.m.PointObj.GetRestraint(nom, [])
                        if r_res and r_res[0]:
                            restr = [bool(v) for v in r_res[0]]
                    except Exception:
                        pass

                # Asignar nivel por elevación Z si story está vacío
                nivel_asignado = stories[i]
                if not nivel_asignado or nivel_asignado.lower() == "none":
                    nivel_asignado = self._deducir_nivel(z, niveles)

                lbl = labels[i] or f"P{nom}"

                nudo = NudoModelo(
                    id=str(nom),
                    label=lbl,
                    nivel=nivel_asignado,
                    x=round(x, 4),
                    y=round(y, 4),
                    z=round(z, 4),
                    restricciones=restr,
                )
                nudos.append(nudo)
                mapa_nudos[str(nom)] = nudo

        except Exception as e:
            self.advertencias.append(f"Error extrayendo nudos: {e}")

        return nudos, mapa_nudos

    def _extraer_barras(self, mapa_nudos: Dict[str, NudoModelo],
                        mapa_sec_frame: Dict[str, SeccionFrameModelo]) -> List[BarraModelo]:
        barras: List[BarraModelo] = []
        try:
            fr = self.m.FrameObj.GetAllFrames(0, [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [])
            # fr indices:
            # 1: MyName, 2: PropName, 3: StoryName, 4: PointName1, 5: PointName2,
            # 6: P1X, 7: P1Y, 8: P1Z, 9: P2X, 10: P2Y, 11: P2Z, 12: Angle,
            # 13: Off1X, 14: Off2X, 15: Off1Y, 16: Off2Y, 17: Off1Z, 18: Off2Z, 19: CardinalPoint
            nombres = list(fr[1])
            props = list(fr[2])
            stories = list(fr[3])
            pts1 = [str(p) for p in fr[4]]
            pts2 = [str(p) for p in fr[5]]
            p1xs, p1ys, p1zs = [float(v) for v in fr[6]], [float(v) for v in fr[7]], [float(v) for v in fr[8]]
            p2xs, p2ys, p2zs = [float(v) for v in fr[9]], [float(v) for v in fr[10]], [float(v) for v in fr[11]]
            angles = [float(v) for v in fr[12]]
            cardinals = [int(v) for v in fr[19]]

            # Labels de frames
            labels = [""] * len(nombres)
            try:
                fl = self.m.FrameObj.GetLabelNameList(0, [], [], [])
                if fl and len(fl[1]) == len(nombres):
                    f_map = {str(fl[1][i]): str(fl[2][i]) for i in range(len(fl[1]))}
                    for i, nom in enumerate(nombres):
                        labels[i] = f_map.get(nom, "")
            except Exception:
                pass

            for i, nom in enumerate(nombres):
                sec_nom = str(props[i])
                sec_obj = mapa_sec_frame.get(sec_nom)
                p1 = [p1xs[i], p1ys[i], p1zs[i]]
                p2 = [p2xs[i], p2ys[i], p2zs[i]]

                dx = p2[0] - p1[0]
                dy = p2[1] - p1[1]
                dz = p2[2] - p1[2]
                longitud = math.sqrt(dx*dx + dy*dy + dz*dz)

                # Clasificación geométrica
                tipo = "viga"
                if abs(dz) >= 0.7 * longitud:
                    tipo = "columna"
                elif abs(dz) <= 0.1 * longitud:
                    tipo = "viga"
                else:
                    tipo = "arriostre"

                # Comprobar con la orientación de diseño si está disponible
                try:
                    des_orient = self.m.FrameObj.GetDesignOrientation(nom, 0)[0]
                    if des_orient == 1:
                        tipo = "columna"
                    elif des_orient == 2:
                        tipo = "viga"
                    elif des_orient == 3:
                        tipo = "arriostre"
                    elif des_orient == 4:
                        tipo = "nulo"
                except Exception:
                    pass

                # Ejes locales (matriz de transformación 3x3)
                e1 = [dx/longitud, dy/longitud, dz/longitud] if longitud > 1e-6 else [1.0, 0.0, 0.0]
                e2 = [0.0, 0.0, 1.0] if tipo == "viga" else [0.0, 1.0, 0.0]
                e3 = [0.0, -1.0, 0.0] if tipo == "viga" else [1.0, 0.0, 0.0]

                try:
                    # Matriz de local a global, por filas: los ejes locales 1, 2 y 3 son sus columnas (medido en ETABS 20:
                    # así e1 va de I a J).
                    tm_res = self.m.FrameObj.GetTransformationMatrix(nom, [], True)
                    if tm_res and tm_res[0] and len(tm_res[0]) == 9:
                        mat = [float(v) for v in tm_res[0]]
                        e1, e2, e3 = mat[0::3], mat[1::3], mat[2::3]
                except Exception:
                    pass

                # Offsets de extremos
                off_i = [float(fr[13][i]), float(fr[15][i]), float(fr[17][i])]
                off_j = [float(fr[14][i]), float(fr[16][i]), float(fr[18][i])]

                # GetAllFrames no dice si los desplazamientos están en ejes locales ni el «Mirror about local 2» (que solo
                # importa en los puntos laterales, en una L y en un contorno): se consulta solo en esas barras
                espejo = False
                if any(off_i) or any(off_j) or cardinals[i] in (1, 3, 4, 6, 7, 9) or (sec_obj is not None and (sec_obj.forma == "L" or bool(sec_obj.contorno))):
                    try:
                        ins = self.m.FrameObj.GetInsertionPoint(nom, 0, False, False, [], [], "")
                        espejo = bool(ins[1])
                        if str(ins[5]).lower() == "local":
                            off_i, off_j = ([sum(float(d[j]) * (e1, e2, e3)[j][k] for j in range(3)) for k in range(3)] for d in ins[3:5])
                    except Exception as e:
                        self.advertencias.append(f"Barra {nom}: no se pudo leer su punto de inserción ({e}).")

                # Zonas rígidas
                zr = ZonaRigida()
                try:
                    elo = self.m.FrameObj.GetEndLengthOffset(nom, False, 0.0, 0.0, 0.0)
                    zr = ZonaRigida(automatica=bool(elo[0]), L1=round(float(elo[1]), 4),
                                    L2=round(float(elo[2]), 4), factor_rigido=round(float(elo[3]), 3))
                except Exception:
                    pass

                # Liberaciones
                rel_i = [False] * 6
                rel_j = [False] * 6
                try:
                    rel_res = self.m.FrameObj.GetReleases(nom, [], [], [], [])
                    if rel_res and len(rel_res) >= 2:
                        rel_i = [bool(v) for v in rel_res[0]]
                        rel_j = [bool(v) for v in rel_res[1]]
                except Exception:
                    pass

                # Generar prisma 3D extruido
                extruido = self._generar_extruido_frame(p1, p2, e1, e2, e3, sec_obj)

                lbl = labels[i] or f"{'C' if tipo=='columna' else 'V'}{nom}"

                barras.append(BarraModelo(
                    id=str(nom),
                    label=lbl,
                    nivel=str(stories[i]),
                    tipo=tipo,
                    seccion=sec_nom,
                    nudo_i=pts1[i],
                    nudo_j=pts2[i],
                    pi=[round(v, 4) for v in p1],
                    pj=[round(v, 4) for v in p2],
                    longitud=round(longitud, 4),
                    angulo=round(angles[i], 2),
                    cardinal=cardinals[i],
                    espejo2=espejo,
                    offset_i=[round(v, 4) for v in off_i],
                    offset_j=[round(v, 4) for v in off_j],
                    e1=[round(v, 4) for v in e1],
                    e2=[round(v, 4) for v in e2],
                    e3=[round(v, 4) for v in e3],
                    zona_rigida=zr,
                    liberaciones_i=rel_i,
                    liberaciones_j=rel_j,
                    extruido=extruido,
                ))
        except Exception as e:
            self.advertencias.append(f"Error extrayendo barras: {e}")

        return barras

    def _generar_extruido_frame(self, p1: Vec, p2: Vec, e1: Vec, e2: Vec, e3: Vec,
                                sec_obj: Optional[SeccionFrameModelo]) -> Optional[ExtruidoFrame]:
        """Calcula los vértices y caras del prisma 3D extruido para Three.js / WebGL."""
        if sec_obj is None or not sec_obj.perfil_local:
            t3 = 0.30
            t2 = 0.30
            perfil = [[-0.15, -0.15], [0.15, -0.15], [0.15, 0.15], [-0.15, 0.15]]
        else:
            t3 = sec_obj.t3 or 0.30
            t2 = sec_obj.t2 or 0.30
            perfil = sec_obj.perfil_local

        ci = list(p1)
        cj = list(p2)

        vertices: List[Vec] = []
        n_puntos = len(perfil)

        # Anillo I (extremo inicial)
        for u2, u3 in perfil:
            vx = ci[0] + u2 * e2[0] + u3 * e3[0]
            vy = ci[1] + u2 * e2[1] + u3 * e3[1]
            vz = ci[2] + u2 * e2[2] + u3 * e3[2]
            vertices.append([round(vx, 4), round(vy, 4), round(vz, 4)])

        # Anillo J (extremo final)
        for u2, u3 in perfil:
            vx = cj[0] + u2 * e2[0] + u3 * e3[0]
            vy = cj[1] + u2 * e2[1] + u3 * e3[1]
            vz = cj[2] + u2 * e2[2] + u3 * e3[2]
            vertices.append([round(vx, 4), round(vy, 4), round(vz, 4)])

        # Caras laterales + tapas
        caras: List[List[int]] = []
        # Caras laterales
        for k in range(n_puntos):
            k_next = (k + 1) % n_puntos
            caras.append([k, k_next, n_puntos + k_next, n_puntos + k])
        # Tapa I (sentido horario)
        caras.append(list(reversed(range(n_puntos))))
        # Tapa J
        caras.append(list(range(n_puntos, 2 * n_puntos)))

        return ExtruidoFrame(
            forma=sec_obj.forma if sec_obj else "rectangular",
            ci=[round(v, 4) for v in ci],
            cj=[round(v, 4) for v in cj],
            t3=round(t3, 4),
            t2=round(t2, 4),
            vertices=vertices,
            caras=caras,
        )

    def _extraer_areas(self, mapa_nudos: Dict[str, NudoModelo],
                       mapa_sec_area: Dict[str, SeccionAreaModelo]) -> List[AreaModelo]:
        areas: List[AreaModelo] = []
        try:
            ar = self.m.AreaObj.GetAllAreas(0, [], [], 0, [], [], [], [], [])
            # ar: 1: MyName, 2: DesignOrientation, 3: NumberBoundaryPts, 4: PointDelimiter, 5: PointNames, 6: PointX, 7: PointY, 8: PointZ
            nombres = list(ar[1])
            orients = [int(v) for v in ar[2]]
            delims = [int(v) for v in ar[4]]
            pt_names = [str(v) for v in ar[5]]
            xs = [float(v) for v in ar[6]]
            ys = [float(v) for v in ar[7]]
            zs = [float(v) for v in ar[8]]

            labels = [""] * len(nombres)
            stories = [""] * len(nombres)
            try:
                al = self.m.AreaObj.GetLabelNameList(0, [], [], [])
                if al and len(al[1]) == len(nombres):
                    a_map = {str(al[1][i]): (str(al[2][i]), str(al[3][i])) for i in range(len(al[1]))}
                    for i, nom in enumerate(nombres):
                        if nom in a_map:
                            labels[i], stories[i] = a_map[nom]
            except Exception:
                pass

            asignaciones = self._asignaciones_areas()

            idx_ini = 0
            for i, nom in enumerate(nombres):
                idx_fin = delims[i] + 1
                nudos_area = pt_names[idx_ini:idx_fin]
                poly = [[xs[k], ys[k], zs[k]] for k in range(idx_ini, idx_fin)]
                idx_ini = idx_fin

                if len(poly) < 3:
                    continue

                # Propiedad, abertura, pier, spandrel y diafragma: de las tablas leídas en bloque o, si falta, uno por uno
                prop_nom, es_abertura, pier, spandrel, diafragma = asignaciones.get(nom) or self._asignacion_area(nom)

                sec_obj = mapa_sec_area.get(prop_nom)

                tipo = clasificar_area(poly, orients[i])

                espesor = sec_obj.espesor_render if sec_obj else 0.20
                if espesor <= 0.0:
                    espesor = 0.20

                # Procesar geometría según tipo (muro vs losa)
                x1_val: Optional[float] = None
                y1_val: Optional[float] = None
                x2_val: Optional[float] = None
                y2_val: Optional[float] = None
                long_val: float = 0.0
                tope: List[List[float]] = []

                if tipo == "muro":
                    zmin = min(p[2] for p in poly)
                    zmax = max(p[2] for p in poly)
                    # Encontrar el par de vértices con máxima distancia en planta (eje del muro)
                    max_d = 0.0
                    pa, pb = poly[0], poly[1]
                    for a_pt in poly:
                        for b_pt in poly:
                            d_h = math.hypot(b_pt[0] - a_pt[0], b_pt[1] - a_pt[1])
                            if d_h > max_d:
                                max_d = d_h
                                pa, pb = a_pt, b_pt

                    # Ordenar inicio y fin consistentemente (menor X o menor Y)
                    if pb[0] < pa[0] - 1e-4 or (abs(pb[0] - pa[0]) < 1e-4 and pb[1] < pa[1]):
                        pa, pb = pb, pa

                    x1_val = round(pa[0], 4)
                    y1_val = round(pa[1], 4)
                    x2_val = round(pb[0], 4)
                    y2_val = round(pb[1], 4)
                    long_val = round(max_d, 4)

                    if long_val > 1e-4:
                        ux = (x2_val - x1_val) / long_val
                        uy = (y2_val - y1_val) / long_val
                        nx = -uy
                        ny = ux
                    else:
                        nx, ny = 0.0, 1.0
                    normal = [round(nx, 4), round(ny, 4), 0.0]

                    # Polígono analítico ordenado de 4 vértices
                    poly_ordenado = [
                        [x1_val, y1_val, round(zmin, 4)],
                        [x2_val, y2_val, round(zmin, 4)],
                        [x2_val, y2_val, round(zmax, 4)],
                        [x1_val, y1_val, round(zmax, 4)],
                    ]

                    # El polígono y el sólido son rectangulares; un borde superior inclinado o quebrado va aparte
                    borde = borde_superior(poly, x1_val, y1_val, x2_val, y2_val)
                    if any(abs(z - zmax) > TOL_TOPE for _, z in borde):
                        tope = borde

                    # Sólido extruido de 8 vértices y 6 caras
                    h_esp = espesor / 2.0
                    v_ext = [
                        [round(x1_val + nx * h_esp, 4), round(y1_val + ny * h_esp, 4), round(zmin, 4)],
                        [round(x2_val + nx * h_esp, 4), round(y2_val + ny * h_esp, 4), round(zmin, 4)],
                        [round(x2_val + nx * h_esp, 4), round(y2_val + ny * h_esp, 4), round(zmax, 4)],
                        [round(x1_val + nx * h_esp, 4), round(y1_val + ny * h_esp, 4), round(zmax, 4)],
                        [round(x1_val - nx * h_esp, 4), round(y1_val - ny * h_esp, 4), round(zmin, 4)],
                        [round(x2_val - nx * h_esp, 4), round(y2_val - ny * h_esp, 4), round(zmin, 4)],
                        [round(x2_val - nx * h_esp, 4), round(y2_val - ny * h_esp, 4), round(zmax, 4)],
                        [round(x1_val - nx * h_esp, 4), round(y1_val - ny * h_esp, 4), round(zmax, 4)],
                    ]
                    caras_ext = [
                        [0, 1, 2, 3],  # Front
                        [7, 6, 5, 4],  # Back
                        [0, 4, 5, 1],  # Bottom
                        [3, 2, 6, 7],  # Top
                        [0, 3, 7, 4],  # Left
                        [1, 5, 6, 2],  # Right
                    ]
                    extruido = ExtruidoArea(
                        espesor=round(espesor, 4),
                        desplazamiento=0.0,
                        cara_superior=[v_ext[0], v_ext[1], v_ext[2], v_ext[3]],
                        cara_inferior=[v_ext[4], v_ext[5], v_ext[6], v_ext[7]],
                        vertices=v_ext,
                        caras=caras_ext,
                    )
                    poly_final = poly_ordenado
                else:
                    # Losa horizontal o rampa (tramo de escalera): conserva sus coordenadas reales
                    normal = self._calcular_normal_poligono(poly)
                    n_pts = len(poly)
                    v_ext = [[round(p[0], 4), round(p[1], 4), round(p[2], 4)] for p in poly]
                    for p in poly:
                        v_ext.append([round(p[0], 4), round(p[1], 4), round(p[2] - espesor, 4)])
                    caras_ext = [
                        list(range(n_pts)),  # Cara superior
                        list(range(2 * n_pts - 1, n_pts - 1, -1)),  # Cara inferior
                    ]
                    for k in range(n_pts):
                        j_pt = (k + 1) % n_pts
                        caras_ext.append([k, j_pt, j_pt + n_pts, k + n_pts])
                    extruido = ExtruidoArea(
                        espesor=round(espesor, 4),
                        desplazamiento=0.0,
                        cara_superior=v_ext[:n_pts],
                        cara_inferior=v_ext[n_pts:],
                        vertices=v_ext,
                        caras=caras_ext,
                    )
                    poly_final = [[round(v, 4) for v in p] for p in poly]

                lbl = labels[i] or f"{'W' if tipo=='muro' else 'F'}{nom}"

                areas.append(AreaModelo(
                    id=str(nom),
                    label=lbl,
                    nivel=str(stories[i]),
                    tipo=tipo,
                    seccion=prop_nom,
                    nudos=nudos_area,
                    poligono=poly_final,
                    normal=[round(v, 4) for v in normal],
                    espesor=round(espesor, 4),
                    es_abertura=es_abertura,
                    pier=pier,
                    spandrel=spandrel,
                    diafragma=diafragma,
                    x1=x1_val,
                    y1=y1_val,
                    x2=x2_val,
                    y2=y2_val,
                    longitud=long_val,
                    tope=tope,
                    extruido=extruido,
                ))
        except Exception as e:
            self.advertencias.append(f"Error extrayendo áreas: {e}")

        return areas

    def _frame_force_lote(self, ids: set) -> Dict[str, List[Any]]:
        """``Results.FrameForce`` de todas las barras con una sola llamada (grupo «All», ItemTypeElm=2), separada por
        barra con la misma forma que la respuesta de una llamada por barra (mismas filas, en el mismo orden).

        Si la llamada en lote falla, devuelve {} y cada barra se pide sola, como antes; una barra que no aparezca
        en el lote también se pide sola.
        """
        try:
            grupos = self.m.GroupDef.GetNameList(0, [])
            nombres = [str(g) for g in grupos[1]] if grupos and grupos[0] > 0 else []
            grupo = next((g for g in ("All", "ALL") if g in nombres), None)
            if grupo is None:
                return {}
            ff = self.m.Results.FrameForce(grupo, 2, 0, [], [], [], [], [], [], [], [], [], [], [], [], [])
            if not ff or int(ff[-1]) != 0 or not ff[0]:
                return {}
        except Exception:
            return {}
        objetos = [str(o) for o in ff[1]]
        filas: Dict[str, List[int]] = {}
        for k, o in enumerate(objetos):
            if o in ids:
                filas.setdefault(o, []).append(k)
        columnas = [list(ff[j]) for j in range(1, 14)]
        return {o: [len(ks)] + [[c[k] for k in ks] for c in columnas] + [0] for o, ks in filas.items()}

    @staticmethod
    def _etiqueta(v: Any) -> Optional[str]:
        """Pier, spandrel o diafragma asignado (None si no hay)."""
        s = "" if v is None else str(v)
        return s if s and s.lower() != "none" else None

    def _asignacion_area(self, nom: str) -> Tuple[str, bool, Optional[str], Optional[str], Optional[str]]:
        """(propiedad, abertura, pier, spandrel, diafragma) de un área, con una llamada a ETABS por dato."""
        def leer(fn, defecto):
            try:
                return fn()
            except Exception:
                return defecto
        prop = leer(lambda: str(self.m.AreaObj.GetProperty(nom, "")[0]), "")
        abertura = leer(lambda: bool(self.m.AreaObj.GetOpening(nom, False)[0]), False)
        pier = leer(lambda: self._etiqueta(self.m.AreaObj.GetPier(nom, "")[0]), None)
        spandrel = leer(lambda: self._etiqueta(self.m.AreaObj.GetSpandrel(nom, "")[0]), None)
        diafragma = leer(lambda: self._etiqueta(self.m.AreaObj.GetDiaphragm(nom, "")[0]), None)
        return prop, abertura, pier, spandrel, diafragma

    def _tabla(self, clave: str) -> Optional[List[Dict[str, Any]]]:
        """Filas de una tabla de ETABS (DatabaseTables) como diccionarios; None si no se pudo leer."""
        try:
            res = self.m.DatabaseTables.GetTableForDisplayArray(clave, [], "", 0, [], 0, [])
            if int(res[-1]) != 0:
                return None
            campos = [str(c) for c in res[2]]
            n, datos, w = int(res[3]), list(res[4]), len(campos)
            if not w or len(datos) < n * w:
                return None
            return [dict(zip(campos, datos[i * w:(i + 1) * w])) for i in range(n)]
        except Exception:
            return None

    def _asignaciones_areas(self) -> Dict[str, Tuple[str, bool, Optional[str], Optional[str], Optional[str]]]:
        """Asignaciones de todas las áreas en pocas lecturas de tablas, en vez de 5 llamadas por área (en un edificio
        con muros divididos son decenas de miles: ~1 min). Lo que no se pueda leer así queda fuera del resultado y
        se pide área por área (``_asignacion_area``), como antes.

        ETABS solo ofrece las tablas que tienen datos: si no aparece la de spandrels o diafragmas de áreas, ningún área
        los tiene. Si hay spandrels definidos pero no se encuentra su tabla, no se arriesga: se usa el método anterior.
        """
        try:
            disp = self.m.DatabaseTables.GetAvailableTables(0, [], [], [])
            tablas = {str(k) for k in disp[1]}
        except Exception:
            return {}
        resumen = self._tabla("Area Assignments - Summary") if "Area Assignments - Summary" in tablas else None
        if not resumen or not {"UniqueName", "SectProp"} <= set(resumen[0]):
            return {}

        def etiquetas(clave: str, campos: Tuple[str, ...]) -> Optional[Dict[str, Optional[str]]]:
            """Nombre del área -> etiqueta; {} si la tabla no existe (nadie la tiene); None si no se pudo leer."""
            if clave not in tablas:
                return {}
            filas = self._tabla(clave)
            campo = next((c for c in campos if filas and c in filas[0]), None)
            if not filas or campo is None or "UniqueName" not in filas[0]:
                return None
            return {str(f["UniqueName"]): self._etiqueta(f.get(campo)) for f in filas}

        def tabla_de(palabra: str) -> str:
            return next((t for t in sorted(tablas) if t.startswith("Area Assignments") and palabra in t), "")

        piers = etiquetas(tabla_de("Pier"), ("PierName", "Pier"))
        spandrels = etiquetas(tabla_de("Spandrel"), ("SpandrelName", "Spandrel"))
        diafragmas = etiquetas(tabla_de("Diaphragm"), ("Diaphragm", "DiaphragmName"))
        if piers is None or spandrels is None or diafragmas is None:
            return {}
        out: Dict[str, Tuple[str, bool, Optional[str], Optional[str], Optional[str]]] = {}
        for f in resumen:
            nom = str(f["UniqueName"])
            prop = "" if f.get("SectProp") is None else str(f["SectProp"])
            if not prop or prop.lower() == "none":
                continue    # sin sección (posible abertura): se lee con las llamadas de siempre
            pier = piers.get(nom) if piers else self._etiqueta(f.get("Pier"))
            out[nom] = (prop, False, pier, spandrels.get(nom), diafragmas.get(nom))
        return out

    def _extraer_cargas_objetos(self, areas: List[AreaModelo], barras: List[BarraModelo]) -> None:
        """Para el diseño de losas: carga uniforme de gravedad de cada losa por patrón (asignada directamente o por
        conjunto de cargas), carga de las vigas como uniforme equivalente, eje local y bordes liberados de las losas.
        Todo sale de tablas leídas en bloque; lo que no se pueda leer queda vacío, con una advertencia."""
        try:
            disp = self.m.DatabaseTables.GetAvailableTables(0, [], [], [])
            tablas = {str(k) for k in disp[1]}
        except Exception:
            self.advertencias.append("No se pudieron leer las cargas de losas y vigas (tablas de ETABS no disponibles).")
            return

        def filas(nombre: str) -> List[Dict[str, Any]]:
            return (self._tabla(nombre) or []) if nombre in tablas else []

        def gravedad(direccion: Any, valor: Any) -> float:
            """Componente hacia abajo de una carga: «Gravity» tal cual, «Z» global con el signo cambiado."""
            d, v = str(direccion or "").strip().lower(), float(valor or 0.0)
            return v if d == "gravity" else -v if d in ("z", "global z") else 0.0

        por_area = {a.id: a for a in areas}
        for f in filas("Area Load Assignments - Uniform"):
            a = por_area.get(str(f.get("UniqueName")))
            q = gravedad(f.get("Dir"), f.get("Load"))
            if a is not None and q:
                pat = str(f.get("LoadPattern"))
                a.cargas[pat] = round(a.cargas.get(pat, 0.0) + q, 6)
        conjuntos: Dict[str, List[Tuple[str, float]]] = {}
        for f in filas("Shell Uniform Load Sets"):
            conjuntos.setdefault(str(f.get("Name")), []).append((str(f.get("LoadPattern")), float(f.get("LoadValue") or 0.0)))
        for f in filas("Area Load Assignments - Uniform Load Sets"):
            a = por_area.get(str(f.get("UniqueName")))
            for pat, q in conjuntos.get(str(f.get("LoadSet")), []) if a is not None else []:
                a.cargas[pat] = round(a.cargas.get(pat, 0.0) + q, 6)
        for f in filas("Area Assignments - Local Axes"):
            a = por_area.get(str(f.get("UniqueName")))
            if a is not None:
                a.angulo_local = float(f.get("Angle") or 0.0)
        for f in filas("Area Assignments - Edge Releases"):
            a = por_area.get(str(f.get("UniqueName")))
            if a is not None and str(f.get("RBending")).lower() == "yes":
                a.bordes_liberados.append(int(float(f.get("EdgeNumber") or 1)) - 1)
        por_barra = {b.id: b for b in barras}
        for f in filas("Frame Loads Assignments - Distributed"):
            b = por_barra.get(str(f.get("UniqueName")))
            if b is None or b.longitud <= 0 or str(f.get("LoadType")).lower() != "force":
                continue
            da, db = float(f.get("AbsDistA") or 0.0), float(f.get("AbsDistB") or 0.0)
            wa, wb = gravedad(f.get("Dir"), f.get("ForceA")), gravedad(f.get("Dir"), f.get("ForceB"))
            w = (wa + wb) / 2 * (db - da) / b.longitud
            if w:
                pat = str(f.get("LoadPattern"))
                b.cargas[pat] = round(b.cargas.get(pat, 0.0) + w, 6)
                b.cargas_tramos.append([pat, round(da, 4), round(db, 4), round(wa, 6), round(wb, 6)])
        for f in filas("Frame Loads Assignments - Point"):
            b = por_barra.get(str(f.get("UniqueName")))
            if b is None or b.longitud <= 0 or str(f.get("LoadType")).lower() != "force":
                continue
            P = gravedad(f.get("Dir"), f.get("Force"))
            if P:
                pat = str(f.get("LoadPattern"))
                b.cargas[pat] = round(b.cargas.get(pat, 0.0) + P / b.longitud, 6)
                d = f.get("AbsDist") if f.get("AbsDist") is not None else float(f.get("RelDist") or 0.0) * b.longitud
                b.cargas_puntuales.append([pat, round(float(d), 4), round(P, 6)])

    def _calcular_normal_poligono(self, poly: List[Vec]) -> Vec:
        """Calcula vector normal unitario de un polígono 3D mediante algoritmo de Newell."""
        nx = 0.0
        ny = 0.0
        nz = 0.0
        n = len(poly)
        for i in range(n):
            j = (i + 1) % n
            nx += (poly[i][1] - poly[j][1]) * (poly[i][2] + poly[j][2])
            ny += (poly[i][2] - poly[j][2]) * (poly[i][0] + poly[j][0])
            nz += (poly[i][0] - poly[j][0]) * (poly[i][1] + poly[j][1])

        mag = math.sqrt(nx*nx + ny*ny + nz*nz)
        if mag > 1e-7:
            return [nx/mag, ny/mag, nz/mag]
        return [0.0, 0.0, 1.0]

    def _generar_extruido_area(self, poly: List[Vec], normal: Vec, espesor: float) -> ExtruidoArea:
        h_esp = espesor / 2.0
        cara_sup: List[Vec] = []
        cara_inf: List[Vec] = []
        for p in poly:
            cara_sup.append([
                round(p[0] + normal[0] * h_esp, 4),
                round(p[1] + normal[1] * h_esp, 4),
                round(p[2] + normal[2] * h_esp, 4),
            ])
            cara_inf.append([
                round(p[0] - normal[0] * h_esp, 4),
                round(p[1] - normal[1] * h_esp, 4),
                round(p[2] - normal[2] * h_esp, 4),
            ])
        return ExtruidoArea(
            espesor=round(espesor, 4),
            desplazamiento=0.0,
            cara_superior=cara_sup,
            cara_inferior=cara_inf,
        )

    def _extraer_cargas(self) -> CargasModelo:
        cargas = CargasModelo()
        try:
            # Patrones
            lp = self.m.LoadPatterns.GetNameList(0, [])
            if lp and lp[0] > 0:
                for nom in lp[1]:
                    t_oapi = self.m.LoadPatterns.GetLoadType(nom, 0)[0]
                    try:
                        peso = float(self.m.LoadPatterns.GetSelfWTMultiplier(nom, 0.0)[0])
                    except Exception:
                        peso = 0.0
                    cargas.patrones.append(PatronCarga(nombre=nom, tipo=str(t_oapi), tipo_etabs=t_oapi, peso_propio=peso))

            # Casos
            lc = self.m.LoadCases.GetNameList(0, [])
            if lc and lc[0] > 0:
                for nom in lc[1]:
                    t_oapi = self.m.LoadCases.GetTypeOAPI(nom, 0, 0)[0]
                    st_val = 0
                    try:
                        st_val = self.m.Analyze.GetCaseStatus(0, [nom], [])[2][0]
                    except Exception:
                        pass
                    cargas.casos.append(CasoCarga(nombre=nom, tipo=str(t_oapi), tipo_etabs=t_oapi, estado=st_val))

            # Combinaciones
            rc = self.m.RespCombo.GetNameList(0, [])
            if rc and rc[0] > 0:
                for nom in rc[1]:
                    t_oapi = self.m.RespCombo.GetTypeOAPI(nom, 0)[0]
                    # 0: Linear Add, 1: Envelope, 2: Absolute Add, 3: SRSS, 4: Range Add
                    tipo_combo_str = {0: "lineal", 1: "envolvente", 2: "absoluta", 3: "srss", 4: "rango"}.get(t_oapi, "lineal")
                    items_comb: List[ItemCombinacion] = []
                    try:
                        cl = self.m.RespCombo.GetCaseList(nom, 0, [], [], [])
                        # cl: NumberItems, CNameType (0 case, 1 combo), CName, SF
                        for idx in range(cl[0]):
                            items_comb.append(ItemCombinacion(
                                nombre=str(cl[2][idx]),
                                es_combo=bool(cl[1][idx] == 1),
                                factor=float(cl[3][idx]),
                            ))
                    except Exception:
                        pass

                    cargas.combinaciones.append(Combinacion(nombre=nom, tipo=tipo_combo_str, items=items_comb))

        except Exception as e:
            self.advertencias.append(f"Error extrayendo cargas y combinaciones: {e}")

        return cargas

    def _extraer_fuerzas(self, barras: List[BarraModelo], cargas: CargasModelo,
                         areas: Optional[List[Any]] = None) -> FuerzasModelo:
        """Extrae envolventes de fuerzas internas (M3, V2, T, P) para todas las vigas."""
        fuerzas = FuerzasModelo()
        casos_mem: Dict[str, List[str]] = {}
        espectrales = casos_espectrales(cargas)

        # Envolvente de diseño y servicio: los elegidos por el usuario o los sugeridos por nombre/tipo
        combos_nombres = [c.nombre for c in cargas.combinaciones]
        env_sug, serv_sug = sugerir_combos(cargas)
        combo_env = self.combo_envolvente or env_sug
        # Sismo asignado a una combinación vacía en ETABS: se cambia por la de diseño y se avisa
        self.casos_asignados = sin_sismo_vacio(self.casos_asignados, cargas, combo_env, self.advertencias)
        self.casos_columnas = sin_sismo_vacio(self.casos_columnas, cargas, combo_env, []) or {}
        env_deduccion = combo_env
        propia = self.envolvente_propia
        if propia:
            previos = clasificar_casos_memoria(cargas, env_deduccion, self.casos_asignados)
            if previos.get("CM") and previos.get("CV"):
                fuerzas.combos.append(NOMBRE_ENVOLVENTE_PROPIA)
                combo_env = None
            else:
                propia = False
                self.advertencias.append("Envolvente propia sin CM o CV asignadas: se usó la envolvente del modelo.")
        # Con CM y CV asignados, sin combinación de servicio elegida: Vg = CM + CV
        combo_serv = self.combo_servicio or (None if self.casos_asignados else serv_sug)

        if combo_env:
            fuerzas.combos.append(combo_env)
        if combo_serv:
            fuerzas.servicio.append(combo_serv)
        elif self.casos_asignados:
            fuerzas.servicio.append("CM+CV")

        # La cimentación (solo_base) no lee vigas: solo la base (columnas, piers y muros por caso)
        if not self.solo_base:
            # Seleccionar salida en ETABS
            try:
                self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
                if combo_env:
                    self.m.Results.Setup.SetComboSelectedForOutput(combo_env)
                if combo_serv:
                    if combo_serv in combos_nombres:
                        self.m.Results.Setup.SetComboSelectedForOutput(combo_serv)
                    else:
                        self.m.Results.Setup.SetCaseSelectedForOutput(combo_serv)
                # CM, CV y sismo por separado para la Tabla 3 de la memoria (sin envolvente no se distinguen las filas)
                if env_deduccion or self.casos_asignados:
                    casos_mem = clasificar_casos_memoria(cargas, env_deduccion, self.casos_asignados)
                    for nombre in {n for lista in casos_mem.values() for n in lista}:
                        if nombre in combos_nombres:
                            self.m.Results.Setup.SetComboSelectedForOutput(nombre)
                        else:
                            self.m.Results.Setup.SetCaseSelectedForOutput(nombre)
            except Exception as e:
                self.advertencias.append(f"Error configurando selección de resultados: {e}")
                return fuerzas

            # Extraer fuerzas para todas las vigas y columnas
            barras_fuerzas = [b for b in barras if b.tipo in ("viga", "columna")]
            n_vigas = sum(1 for b in barras_fuerzas if b.tipo == "viga")
            n_cols = sum(1 for b in barras_fuerzas if b.tipo == "columna")
            print(f"      [*] Extrayendo FrameForce para {len(barras_fuerzas)} elementos ({n_vigas} vigas, {n_cols} columnas)...")

            # Todas las barras en una sola lectura (las que falten se piden una por una, como antes)
            lote = self._frame_force_lote({v.id for v in barras_fuerzas})
            for v in barras_fuerzas:
                try:
                    # FrameForce para la barra v.id
                    # [0] NumberResults, [1] Obj, [2] ObjSta, [3] Elm, [4] ElmSta, [5] LoadCase, [6] StepType, [7] StepNum,
                    # [8] P, [9] V2, [10] V3, [11] T, [12] M2, [13] M3, [14] ret
                    ff = lote.get(v.id) or self.m.Results.FrameForce(v.id, 0, 0, [], [], [], [], [], [], [], [], [], [], [], [], [])
                    if not ff or ff[0] == 0:
                        continue

                    num_res = ff[0]
                    stas = np.array(ff[2], dtype=float)
                    casos = list(ff[5])
                    step_types = list(ff[6])
                    p_arr = np.array(ff[8], dtype=float)
                    v2_arr = np.array(ff[9], dtype=float)
                    v3_arr = np.array(ff[10], dtype=float)
                    t_arr = np.array(ff[11], dtype=float)
                    m2_arr = np.array(ff[12], dtype=float)
                    m3_arr = np.array(ff[13], dtype=float)

                    # Estaciones únicas ordenadas
                    estaciones_unicas = np.unique(np.round(stas, 4))
                    estaciones_unicas.sort()

                    p_max, p_min = [], []
                    v2_max, v2_min = [], []
                    v3_max, v3_min = [], []
                    t_max, t_min = [], []
                    m2_max, m2_min = [], []
                    m3_max, m3_min = [], []
                    v2_serv = []

                    del_env = np.array([c == combo_env for c in casos]) if combo_env else None
                    del_serv = np.array([c == combo_serv for c in casos]) if combo_serv else None
                    for s_val in estaciones_unicas:
                        mask = np.abs(stas - s_val) < 0.005
                        # Filtrar por combo_env
                        if combo_env:
                            mask_env = mask & del_env
                            if not np.any(mask_env):
                                mask_env = mask
                        else:
                            mask_env = mask

                        p_sub = p_arr[mask_env]
                        v2_sub = v2_arr[mask_env]
                        v3_sub = v3_arr[mask_env]
                        t_sub = t_arr[mask_env]
                        m2_sub = m2_arr[mask_env]
                        m3_sub = m3_arr[mask_env]

                        p_max.append(round(float(p_sub.max()), 3) if len(p_sub) else 0.0)
                        p_min.append(round(float(p_sub.min()), 3) if len(p_sub) else 0.0)
                        v2_max.append(round(float(v2_sub.max()), 3) if len(v2_sub) else 0.0)
                        v2_min.append(round(float(v2_sub.min()), 3) if len(v2_sub) else 0.0)
                        v3_max.append(round(float(v3_sub.max()), 3) if len(v3_sub) else 0.0)
                        v3_min.append(round(float(v3_sub.min()), 3) if len(v3_sub) else 0.0)
                        t_max.append(round(float(t_sub.max()), 3) if len(t_sub) else 0.0)
                        t_min.append(round(float(t_sub.min()), 3) if len(t_sub) else 0.0)
                        m2_max.append(round(float(m2_sub.max()), 3) if len(m2_sub) else 0.0)
                        m2_min.append(round(float(m2_sub.min()), 3) if len(m2_sub) else 0.0)
                        m3_max.append(round(float(m3_sub.max()), 3) if len(m3_sub) else 0.0)
                        m3_min.append(round(float(m3_sub.min()), 3) if len(m3_sub) else 0.0)

                        # Servicio
                        if combo_serv:
                            mask_s = mask & del_serv
                            v2_s = v2_arr[mask_s]
                            v2_serv.append(round(float(abs(v2_s[0])), 3) if len(v2_s) else 0.0)
                        else:
                            v2_serv.append(0.0)

                    fuerzas.barras[v.id] = FuerzasBarra(
                        estaciones=[round(float(x), 4) for x in estaciones_unicas],
                        P_max=p_max, P_min=p_min,
                        V2_max=v2_max, V2_min=v2_min,
                        V3_max=v3_max, V3_min=v3_min,
                        T_max=t_max, T_min=t_min,
                        M2_max=m2_max, M2_min=m2_min,
                        M3_max=m3_max, M3_min=m3_min,
                        V2_servicio=v2_serv,
                    )
                    if propia:
                        filas_cache: Dict[str, Any] = {}     # filas de cada caso por estación: iguales para las 6 fuerzas
                        for campo, valores in (("P", p_arr), ("V2", v2_arr), ("V3", v3_arr), ("T", t_arr), ("M2", m2_arr), ("M3", m3_arr)):
                            leer = lector_campo(stas, casos, valores, estaciones_unicas, filas_cache)
                            env = envolvente_de_campo(casos_mem, leer, leer)
                            if env is None:
                                env = (np.zeros(len(estaciones_unicas)), np.zeros(len(estaciones_unicas)))
                                self.advertencias.append(f"La barra {v.id} no tiene resultados de CM: su envolvente propia queda en cero.")
                            setattr(fuerzas.barras[v.id], f"{campo}_max", [round(float(x), 3) for x in env[0]])
                            setattr(fuerzas.barras[v.id], f"{campo}_min", [round(float(x), 3) for x in env[1]])
                    if v.tipo == "viga" and casos_mem:
                        lector = lector_filas(stas, casos, m3_arr, v2_arr, estaciones_unicas)
                        fuerzas.barras[v.id].por_combo = series_memoria(len(estaciones_unicas), casos_mem, lector, lector, espectrales)
                        vg = None if combo_serv else servicio_de_casos(fuerzas.barras[v.id].por_combo)
                        if vg:
                            fuerzas.barras[v.id].V2_servicio = vg
                except Exception as ex_f:
                    self.advertencias.append(f"No se pudieron leer las fuerzas de la barra {v.id}: {ex_f}")

        casos_col = self.casos_columnas or sugerir_casos_columnas(cargas)
        if casos_col:
            fuerzas.casos_columnas = etiquetas_casos(casos_col)
            fuerzas.columnas_casos = self._extraer_casos_columnas([b for b in barras if b.tipo == "columna"],
                                                                  casos_col, combos_nombres)
            print(f"      -> Fuerzas por caso ({', '.join(f'{k}={v}' for k, v in fuerzas.casos_columnas.items())}) "
                  f"para {len(fuerzas.columnas_casos)} columnas.")

        if EXTRAER_FUERZAS_MUROS:
            fuerzas.piers = self._extraer_fuerzas_piers(combo_env, casos_mem if propia else None)
        # Fuerza de cada pier por caso (CM, CV, SX, SY) en la base de cada piso: con ellas el motor arma las
        # combinaciones de la E.060 de placas (como en columnas), la cimentación y los muros de albañilería (E.070)
        albanileria = self._piers_albanileria(areas or [])
        if casos_col:
            fuerzas.piers_casos = self._extraer_casos_piers(casos_col, combos_nombres)
        if casos_col and albanileria:
            fuerzas.cortantes_piso = self._cortantes_piso(casos_col, combos_nombres)
        if casos_col and areas:   # cimentación: muros de la base por reacciones de sus nudos (con o sin pier)
            nudos_muro = self._nudos_base_muros(areas, getattr(self, "mapa_nudos", {}))
            if nudos_muro:
                fuerzas.muros_reacciones = self._extraer_reacciones(nudos_muro, casos_col, combos_nombres)
        if casos_col:             # cimentación: cada columna de la base por la reacción de su nudo
            fuerzas.columnas_reacciones = self._extraer_reacciones(
                self._nudos_base_columnas([b for b in barras if b.tipo == "columna"]), casos_col, combos_nombres)
        if casos_col and areas:   # placas: δ del tope de cada pier con el sismo reducido (δu de E.060 21.9.7.4)
            fuerzas.desplazamiento_tope_piers, fuerzas.factores_sismo = self._desplazamientos_tope_piers(
                areas, getattr(self, "mapa_nudos", {}), casos_col, combos_nombres, cargas)
        if casos_col:
            self._firmar_sismo(fuerzas, [b for b in barras if b.tipo == "columna"], casos_col, combos_nombres, cargas)
        if fuerzas.piers:
            print(f"      -> Fuerzas de muros (pier) extraídas para {len(fuerzas.piers)} piers por piso.")

        # Deseleccionar al terminar
        try:
            self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
        except Exception:
            pass

        return fuerzas

    def _extraer_casos_columnas(self, columnas: List[BarraModelo], casos: Dict[str, str],
                                combos_nombres: List[str]) -> Dict[str, Dict[str, Dict[str, List[float]]]]:
        """Fuerzas [P, V2, V3, T, M2, M3] de cada columna en su extremo inferior y superior, por caso de servicio.

        Cada uno puede ser un caso o una combinación. Varios en CM o CV se suman ("Dead+SCM"); varios en sismo se
        envuelven. Con varios pasos (espectrales o envolventes) se toma el paso "Max" o el primero.
        """
        out: Dict[str, Dict[str, Dict[str, List[float]]]] = {}
        for clave, expresion in casos.items():
            nombres = nombres_caso(expresion, combos_nombres)
            for nombre in nombres:
                try:
                    self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
                    if nombre in combos_nombres:
                        self.m.Results.Setup.SetComboSelectedForOutput(nombre)
                    else:
                        self.m.Results.Setup.SetCaseSelectedForOutput(nombre)
                except Exception as e:
                    self.advertencias.append(f"No se pudo seleccionar '{nombre}' para las columnas: {e}")
                    continue
                lote = self._frame_force_lote({b.id for b in columnas})
                for b in columnas:
                    try:
                        ff = lote.get(b.id) or self.m.Results.FrameForce(b.id, 0, 0, [], [], [], [], [], [], [], [], [], [], [], [], [])
                    except Exception:
                        continue
                    if not ff or not ff[0]:
                        continue
                    stas = [float(s) for s in ff[2]]
                    pasos = [str(t).lower() for t in ff[6]]
                    # el nudo I es el inferior salvo columnas dibujadas de arriba hacia abajo
                    i_abajo = b.pi[2] <= b.pj[2]
                    for ext, est in (("inf", min(stas) if i_abajo else max(stas)), ("sup", max(stas) if i_abajo else min(stas))):
                        filas = [k for k in range(int(ff[0])) if abs(stas[k] - est) < 1e-4]
                        k = next((k for k in filas if pasos[k].startswith("max")), filas[0] if filas else None)
                        if k is None:
                            continue
                        v = [float(ff[j][k]) for j in (8, 9, 10, 11, 12, 13)]
                        previo = out.setdefault(b.id, {}).setdefault(clave, {}).get(ext)
                        if not previo:
                            out[b.id][clave][ext] = [round(a, 4) for a in v]
                        elif clave in ("CM", "CV"):
                            out[b.id][clave][ext] = [round(a + p, 4) for a, p in zip(v, previo)]
                        else:
                            out[b.id][clave][ext] = [round(a, 4) if abs(a) > abs(p) else p for a, p in zip(v, previo)]
        return out

    @staticmethod
    def _nudos_base_muros(areas: List[Any], nudos: Dict[str, Any]) -> Dict[str, Dict[str, List[float]]]:
        """Muros que arrancan en la base del edificio: {etiqueta (pier o muro): {nudo: [x, y]}} de su borde inferior, con
        las coordenadas del propio nudo (el polígono del muro está reordenado: no va en el orden de sus nudos)."""
        muros = [a for a in areas if a.tipo == "muro" and not a.es_abertura and a.poligono]
        if not muros:
            return {}
        z0 = min(p[2] for a in muros for p in a.poligono)
        out: Dict[str, Dict[str, List[float]]] = {}
        for a in muros:
            for n in map(str, a.nudos):
                q = nudos.get(n)
                if q is not None and abs(q.z - z0) < 0.02:
                    out.setdefault(a.pier or a.label, {})[n] = [round(float(q.x), 4), round(float(q.y), 4)]
        return out

    @staticmethod
    def _nudos_base_columnas(columnas: List[Any]) -> Dict[str, Dict[str, List[float]]]:
        """Columnas que no arrancan sobre otra: {barra: {nudo inferior: [x, y]}}. Si ese nudo no es un apoyo (columna
        sobre viga), ETABS no le da reacción y la columna queda sin ella."""
        ext = {b.id: ((b.nudo_i, b.pi), b.nudo_j) if b.pi[2] <= b.pj[2] else ((b.nudo_j, b.pj), b.nudo_i) for b in columnas}
        topes = {tope for _, tope in ext.values()}
        return {k: {str(n): [round(float(p[0]), 4), round(float(p[1]), 4)]} for k, ((n, p), _) in ext.items() if n not in topes}

    def _reacciones_nudos(self, nudos: Any) -> Dict[str, List[float]]:
        """``Results.JointReact`` del caso o modo seleccionado: {nudo: [F1, F2, F3, M1, M2, M3]} (paso «Max» o el primero)."""
        out: Dict[str, List[float]] = {}
        for n in nudos:
            try:
                # [0] NumberResults, [1] Obj, [2] Elm, [3] LoadCase, [4] StepType, [5] StepNum, [6..11] F1..M3, [12] ret
                r = self.m.Results.JointReact(str(n), 0, 0, [], [], [], [], [], [], [], [], [], [], [])
            except Exception:
                continue
            if not r or not r[0]:
                continue
            pasos = [str(t).lower() for t in r[4]]
            k = next((i for i in range(int(r[0])) if pasos[i].startswith("max")), 0)
            out[str(n)] = [float(r[j][k]) for j in (6, 7, 8, 9, 10, 11)]
        return out

    def _extraer_reacciones(self, nudos_elem: Dict[str, Dict[str, List[float]]], casos: Dict[str, str],
                            combos_nombres: List[str]) -> Dict[str, Dict[str, Dict[str, List[float]]]]:
        """Reacción de los nudos de la base de cada columna o muro, {elemento: {nudo: [x, y]}}, por caso de servicio:
        varios nombres en CM o CV se suman; en sismo se envuelven por valor absoluto (el signo lo pone luego el modo
        dominante). Un elemento sin reacción en ninguno de sus nudos no sale."""
        todos = {n for ns in nudos_elem.values() for n in ns}
        por_caso: Dict[str, Dict[str, List[float]]] = {}
        for clave, expresion in casos.items():
            for nombre in nombres_caso(expresion, combos_nombres):
                try:
                    self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
                    if nombre in combos_nombres:
                        self.m.Results.Setup.SetComboSelectedForOutput(nombre)
                    else:
                        self.m.Results.Setup.SetCaseSelectedForOutput(nombre)
                except Exception as e:
                    self.advertencias.append(f"No se pudo seleccionar '{nombre}' para las reacciones de la base: {e}")
                    continue
                for n, v in self._reacciones_nudos(todos).items():
                    previo = por_caso.setdefault(clave, {}).get(n)
                    if not previo:
                        por_caso[clave][n] = [round(a, 4) for a in v]
                    elif clave in ("CM", "CV"):
                        por_caso[clave][n] = [round(a + p, 4) for a, p in zip(v, previo)]
                    else:
                        por_caso[clave][n] = [round(a, 4) if abs(a) > abs(p) else p for a, p in zip(v, previo)]
        if todos and not por_caso:
            self.advertencias.append("No se pudieron leer las reacciones de la base (JointReact).")
        con_reaccion = {n for v in por_caso.values() for n, r in v.items() if any(r)}
        return {et: {n: {"xy": xy, **{c: por_caso[c][n] for c in por_caso if n in por_caso[c]}} for n, xy in ns.items()}
                for et, ns in nudos_elem.items() if con_reaccion & set(ns)}

    def _firmar_sismo(self, fuerzas: FuerzasModelo, columnas: List[BarraModelo], casos: Dict[str, str],
                      combos_nombres: List[str], cargas: CargasModelo) -> None:
        """SX y SY espectrales de columnas y piers con el signo de su modo dominante (signo_modal.py)."""
        from .signo_modal import filas_modales, firmar, modos_dominantes
        espectrales = casos_espectrales(cargas)
        modal = next((c.nombre for c in cargas.casos if c.tipo_etabs == CASO_MODAL), None)
        claves = [k for k in ("SX", "SY") if any(n in espectrales for n in nombres_caso(casos.get(k), combos_nombres))]
        if not claves:
            return
        if modal is None:
            self.advertencias.append("El sismo es espectral y el modelo no tiene caso modal: la cimentación queda sin el signo del sismo.")
            return
        try:
            self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
            self.m.Results.Setup.SetCaseSelectedForOutput(modal)
            r = self.m.Results.ModalParticipatingMassRatios(0, [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [])
            filas = filas_modales(r, modal)
        except Exception as e:
            self.advertencias.append(f"Sin masa participativa del caso modal '{modal}': el sismo de la cimentación queda sin signo ({e}).")
            return
        modos = modos_dominantes(filas)
        for k in claves:
            m = modos.get(k)
            if not m:
                self.advertencias.append(f"{k}: no se halló el modo dominante en '{modal}': la cimentación queda sin el signo del sismo.")
                continue
            try:
                self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
                self.m.Results.Setup.SetCaseSelectedForOutput(modal)
                self.m.Results.Setup.SetOptionModeShape(m, m, False)
            except Exception as e:
                self.advertencias.append(f"No se pudo leer el modo {m} ({k}): {e}")
                continue
            # Columnas: extremo inferior y superior del modo m
            lote = self._frame_force_lote({b.id for b in columnas})
            for b in columnas:
                ff = lote.get(b.id)
                cc = fuerzas.columnas_casos.get(b.id, {}).get(k)
                if not ff or not ff[0] or not cc:
                    continue
                stas = [float(s) for s in ff[2]]
                i_abajo = b.pi[2] <= b.pj[2]
                for ext, est in (("inf", min(stas) if i_abajo else max(stas)), ("sup", max(stas) if i_abajo else min(stas))):
                    fila = next((j for j in range(int(ff[0])) if abs(stas[j] - est) < 1e-4), None)
                    if fila is not None and cc.get(ext):
                        cc[ext] = [round(v, 4) for v in firmar(cc[ext], [float(ff[j][fila]) for j in (8, 9, 10, 11, 12, 13)])]
            # Nudos de la base (columnas y muros): su reacción en el modo m (el par del muro sale de los signos opuestos)
            reacciones = [*fuerzas.muros_reacciones.values(), *fuerzas.columnas_reacciones.values()]
            if reacciones:
                rm = self._reacciones_nudos({n for ns in reacciones for n in ns})
                for ns in reacciones:
                    for n, dat in ns.items():
                        if dat.get(k) and n in rm:
                            dat[k] = [round(v, 4) for v in firmar(dat[k], rm[n])]
            # Piers: base de cada piso en el modo m
            try:
                rp = self.m.Results.PierForce(0, [], [], [], [], [], [], [], [], [], [])
                for i in range(int(rp[0])):
                    if not str(rp[4][i]).lower().startswith("b"):
                        continue
                    cp = fuerzas.piers_casos.get(f"{rp[1][i]}|{rp[2][i]}", {}).get(k)
                    if cp:
                        fuerzas.piers_casos[f"{rp[1][i]}|{rp[2][i]}"][k] = [round(v, 4) for v in firmar(cp, [float(rp[j][i]) for j in (5, 6, 7, 8, 9, 10)])]
            except Exception as e:
                self.advertencias.append(f"No se pudieron leer los piers en el modo {m} ({k}): {e}")
            fuerzas.sismo_con_signo[k] = m
        try:
            self.m.Results.Setup.SetOptionModeShape(1, 100000, True)
            self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
        except Exception:
            pass

    @staticmethod
    def _factor_sismo(nombres: List[str], cargas: CargasModelo) -> Optional[float]:
        """Factor con que el sismo de diseño escala al sismo reducido: el de la combinación asignada (todos sus términos con
        el mismo factor) o 1 si se asignó el caso. None si no se puede saber (varios nombres o factores distintos)."""
        if len(nombres) != 1:
            return None
        combo = next((c for c in cargas.combinaciones if c.nombre == nombres[0]), None)
        if combo is None:
            return 1.0
        fs = {round(abs(float(it.factor)), 6) for it in combo.items}
        return fs.pop() if len(fs) == 1 and 0.0 not in fs else None

    def _desplazamientos_tope_piers(self, areas: List[Any], mapa_nudos: Dict[str, Any], casos: Dict[str, Any],
                                    combos_nombres: List[str], cargas: CargasModelo
                                    ) -> Tuple[Dict[str, Dict[str, float]], Dict[str, float]]:
        """Desplazamiento elástico del tope de cada pier (m) con el sismo reducido: el del sismo de diseño (SX en U1, SY en
        U2, el mayor de los nudos del borde superior del pier) dividido entre el factor de escala de su combinación
        (E.030: los desplazamientos se calculan con el sismo reducido, sin el escalamiento al cortante mínimo). El motor
        de placas lo multiplica por 0.75R (regular) o 0.85R (irregular) para obtener δu."""
        tope: Dict[str, Tuple[float, Set[str]]] = {}
        for a in areas:
            if a.tipo != "muro" or not a.pier or getattr(a, "es_abertura", False):
                continue
            nds = [mapa_nudos[str(n)] for n in a.nudos if str(n) in mapa_nudos]
            if not nds:
                continue
            z = max(n.z for n in nds)
            zt, ids = tope.get(a.pier, (-1e9, set()))
            if z > zt + 0.05:
                tope[a.pier] = (z, {n.id for n in nds if abs(n.z - z) < 0.05})
            elif abs(z - zt) <= 0.05:
                ids.update(n.id for n in nds if abs(n.z - z) < 0.05)
        desp: Dict[str, Dict[str, float]] = {p: {"z": round(z, 3)} for p, (z, _) in tope.items()}
        factores: Dict[str, float] = {}
        for k, iu in (("SX", 6), ("SY", 7)):
            nombres = nombres_caso(casos.get(k), combos_nombres)
            if not nombres or not tope:
                continue
            f = self._factor_sismo(nombres, cargas)
            if f is None:
                self.advertencias.append(f"{k}: no se pudo saber el factor de escala de «{' + '.join(nombres)}»; el δu de las "
                                         "placas se toma sin dividir (factor 1).")
                f = 1.0
            factores[k] = f
            u: Dict[str, float] = {}
            for nombre in nombres:
                try:
                    self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
                    if nombre in combos_nombres:
                        self.m.Results.Setup.SetComboSelectedForOutput(nombre)
                    else:
                        self.m.Results.Setup.SetCaseSelectedForOutput(nombre)
                except Exception as e:
                    self.advertencias.append(f"No se pudieron leer los desplazamientos con '{nombre}': {e}")
                    continue
                for nid in {n for _, ids in tope.values() for n in ids}:
                    try:
                        # [0] NumberResults, [1] Obj, [2] Elm, [3] LoadCase, [4] StepType, [5] StepNum, [6] U1, [7] U2, [8] U3
                        r = self.m.Results.JointDispl(str(nid), 0, 0, [], [], [], [], [], [], [], [], [], [], [])
                    except Exception:
                        continue
                    if r and r[0]:
                        u[nid] = max(u.get(nid, 0.0), max(abs(float(v)) for v in r[iu]))
            for p, (_, ids) in tope.items():
                vals = [u[n] for n in ids if n in u]
                if vals:
                    desp[p][k] = round(max(vals) / f, 6)
        return {p: d for p, d in desp.items() if "SX" in d or "SY" in d}, factores

    def _piers_albanileria(self, areas: List[Any]) -> bool:
        """Hay muros de albañilería con pier: su diseño (E.070) necesita la fuerza de cada pier por caso."""
        return any(a.tipo == "muro" and a.pier and self.material_seccion_area.get(a.seccion) == "albanileria" for a in areas)

    def _cortantes_piso(self, casos: Dict[str, str], combos_nombres: List[str]) -> Dict[str, Dict[str, float]]:
        """Cortante de entrepiso del sismo de cada dirección (tabla «Story Forces», base del piso): {nivel: {"X": V, "Y": V}}.

        Es el VE de la E.070 26.4. Si la tabla no se puede leer queda vacío y el diseño lo estima con sus muros y columnas.
        """
        out: Dict[str, Dict[str, float]] = {}
        for clave, campo in (("SX", "VX"), ("SY", "VY")):
            nombres = nombres_caso(casos[clave], combos_nombres) if casos.get(clave) else []
            if not nombres:
                continue
            try:
                self.m.DatabaseTables.SetLoadCasesSelectedForDisplay([n for n in nombres if n not in combos_nombres])
                self.m.DatabaseTables.SetLoadCombinationsSelectedForDisplay([n for n in nombres if n in combos_nombres])
                filas = self._tabla("Story Forces") or []
            except Exception as e:
                self.advertencias.append(f"No se pudo leer el cortante de entrepiso con '{', '.join(nombres)}': {e}")
                continue
            for f in filas:
                dato = {str(k).lower(): v for k, v in f.items()}
                if not str(dato.get("location", "")).lower().startswith("b") or str(dato.get("outputcase")) not in nombres:
                    continue
                try:
                    v = abs(float(dato.get(campo.lower()) or 0.0))
                except (TypeError, ValueError):
                    continue
                piso = out.setdefault(str(dato.get("story")), {})
                piso[clave[1]] = round(max(piso.get(clave[1], 0.0), v), 4)
        return out

    def _extraer_casos_piers(self, casos: Dict[str, str], combos_nombres: List[str]) -> Dict[str, Dict[str, List[float]]]:
        """Fuerza [P, V2, V3, T, M2, M3] de cada pier en la base (Bottom) de cada piso, por caso de servicio.

        Igual que las columnas: varios nombres en CM o CV se suman; en sismo se envuelven por valor absoluto; con varios
        pasos (espectral) se toma el paso "Max" o el primero.
        """
        out: Dict[str, Dict[str, List[float]]] = {}
        for clave, expresion in casos.items():
            for nombre in nombres_caso(expresion, combos_nombres):
                try:
                    self.m.Results.Setup.DeselectAllCasesAndCombosForOutput()
                    if nombre in combos_nombres:
                        self.m.Results.Setup.SetComboSelectedForOutput(nombre)
                    else:
                        self.m.Results.Setup.SetCaseSelectedForOutput(nombre)
                    r = self.m.Results.PierForce(0, [], [], [], [], [], [], [], [], [], [])
                except Exception as e:
                    self.advertencias.append(f"No se pudieron leer los piers con '{nombre}': {e}")
                    continue
                if not r or not r[0]:
                    continue
                vistos: Dict[str, List[float]] = {}
                for i in range(int(r[0])):
                    if not str(r[4][i]).lower().startswith("b"):
                        continue
                    k = f"{r[1][i]}|{r[2][i]}"
                    if k in vistos:     # varios pasos: el primero (o "Max", que ETABS lista primero)
                        continue
                    vistos[k] = [float(r[j][i]) for j in (5, 6, 7, 8, 9, 10)]
                for k, v in vistos.items():
                    previo = out.setdefault(k, {}).get(clave)
                    if not previo:
                        out[k][clave] = [round(a, 4) for a in v]
                    elif clave in ("CM", "CV"):
                        out[k][clave] = [round(a + p, 4) for a, p in zip(v, previo)]
                    else:
                        out[k][clave] = [round(a, 4) if abs(a) > abs(p) else p for a, p in zip(v, previo)]
        return out

    def _extraer_fuerzas_piers(self, combo_env: Optional[str],
                               casos_propios: Optional[Dict[str, List[str]]] = None) -> Dict[str, FuerzasBarra]:
        """
        Envolvente de P, V2, M3... de cada pier por piso (Results.PierForce, ubicaciones Bottom/Top).
        Con `casos_propios` (CM, CV, SX, SY) se arma con las combinaciones E.060 en vez de leer una combinación.
        """
        try:
            # [0] NumberResults, [1] StoryName, [2] PierName, [3] LoadCase, [4] Location, [5] P, [6] V2, [7] V3,
            # [8] T, [9] M2, [10] M3, [11] ret
            r = self.m.Results.PierForce(0, [], [], [], [], [], [], [], [], [], [])
        except Exception as e:
            self.advertencias.append(f"No se pudieron leer las fuerzas de los muros (PierForce): {e}")
            return {}
        if not r or not r[0]:
            return {}
        filas: Dict[Tuple[str, str], Dict[int, Dict[str, List[float]]]] = {}
        casos_fila: Dict[Tuple[str, str, int], List[str]] = {}
        campos = {"P": 5, "V2": 6, "V3": 7, "T": 8, "M2": 9, "M3": 10}
        for i in range(int(r[0])):
            if combo_env and r[3][i] != combo_env:
                continue
            k = 1 if str(r[4][i]).lower().startswith("t") else 0   # 0 = base del piso, 1 = tope
            est = filas.setdefault((str(r[1][i]), str(r[2][i])), {}).setdefault(k, {c: [] for c in campos})
            for c, j in campos.items():
                est[c].append(float(r[j][i]))
            casos_fila.setdefault((str(r[1][i]), str(r[2][i]), k), []).append(str(r[3][i]))
        piers: Dict[str, FuerzasBarra] = {}
        for (piso, pier), est in filas.items():
            ks = sorted(est)
            datos: Dict[str, Any] = {"estaciones": [float(k) for k in ks]}
            for c in campos:
                if casos_propios:
                    pares = [self._envolvente_pier(casos_propios, casos_fila[(piso, pier, k)], est[k][c]) for k in ks]
                    datos[f"{c}_max"], datos[f"{c}_min"] = [p[0] for p in pares], [p[1] for p in pares]
                    continue
                datos[f"{c}_max"] = [round(max(est[k][c]), 3) for k in ks]
                datos[f"{c}_min"] = [round(min(est[k][c]), 3) for k in ks]
            piers[f"{piso}|{pier}"] = FuerzasBarra(**datos)
        return piers

    @staticmethod
    def _envolvente_pier(casos_propios: Dict[str, List[str]], casos_fila: List[str], valores: List[float]) -> Tuple[float, float]:
        """(máximo, mínimo) E.060 de una fuerza de un pier en una ubicación, a partir de sus filas por caso."""
        def leer(nombre: str) -> Optional[Tuple[np.ndarray, np.ndarray]]:
            vals = [v for v, c in zip(valores, casos_fila) if c == nombre]
            return (np.array([max(vals)]), np.array([min(vals)])) if vals else None
        env = envolvente_de_campo(casos_propios, leer, leer)
        return (round(float(env[0][0]), 3), round(float(env[1][0]), 3)) if env else (0.0, 0.0)

    # -----------------------------------------------------------------------
    # Utilidades
    # -----------------------------------------------------------------------

    def _deducir_nivel(self, z: float, niveles: List[NivelModelo]) -> str:
        if not niveles:
            return "Nivel 1"
        mejor = min(niveles, key=lambda n: abs(n.z - z))
        return mejor.nombre

    def _extraer_lista_segura(self, func_api: Any) -> List[str]:
        try:
            res = func_api()
            if res and res[0] > 0 and len(res) > 1:
                return [str(x) for x in res[1]]
        except Exception:
            pass
        return []
