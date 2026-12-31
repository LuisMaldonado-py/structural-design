# -*- coding: utf-8 -*-
"""
Servidor IPC por stdin/stdout (JSON por línea) para el frontend Electron de STRUCTURAL DESIGN.

Petición:   {"id": 1, "method": "disenar_viga", "params": {...}}
Respuesta:  {"id": 1, "result": {...}}  |  {"id": 1, "error": {"mensaje": "...", "tipo": "..."}}

Métodos: ping, config_default, cargar_modelo, disenar_viga, disenar_grupo, disenar_varias, disenar_todo, enviar_autocad,
etabs_detectar, etabs_casos, autocad_estilos, config_columnas_default, disenar_columna, disenar_columnas,
enviar_autocad_columnas, exportar_dxf, exportar_dxf_columnas, columnas_sin_diseno, muros_lista, muro_seccion, disenar_muro, muro_curva_mc,
muro_enviar_sap, muro_cargas_etabs, enviar_autocad_muros, exportar_dxf_muros,
muro_seccion_libre, muro_proponer, muro_geometria, proponer_transversal_columna, columna_libre_analizar, columna_libre_unir,
columna_libre_enviar_sap, cimentacion_config_default, cimentacion_proponer,
cimentacion_verificar, cimentacion_optimizar, cimentacion_cargas_base, cimentacion_importar_etabs,
restaurar_modelo_cimentacion, losas_config_default, losas_iniciales, losas_verificar,
enviar_autocad_losas, exportar_dxf_losas, albanileria_config_default, albanileria_disenar, enviar_autocad_albanileria,
exportar_dxf_albanileria, escaleras_config_default, escaleras_disenar, enviar_autocad_escaleras, exportar_dxf_escaleras.

Uso:
    python -m motor.ipc_server                     # modo servidor (lo lanza Electron)
    python -m motor.ipc_server --snapshot <dir>    # genera JSON estáticos para el modo navegador
    python -m motor.ipc_server --snapshot <dir> --modelo-etabs <modelo.json>
                                                      # además, edificio_etabs.json (geometría y fuerzas)
"""

from __future__ import annotations

import argparse
import dataclasses
import importlib
import json
import os
import sys
import threading
import traceback
from typing import Any, Callable, Dict, List, Optional

import numpy as np

from .etabs.fuentes import RUTA_ULTIMO_MODELO, FuenteEtabs, obtener_fuente
from .columnas_engine import armado_3d, disenar_columna, disenar_columnas, resumen_columna, seccion_columna
from .etabs.schemas import (ConfiguracionArmado, ConfiguracionColumnas, EdificioDTO, TramoContinuoDTO,
                            VigaContinuaInputDTO, VigaEdificioDTO)
from .viga_engine import agregar_losas, agregar_suspension, disenar_portico, disenar_viga_continua, generar_dxf_viga, generar_plano_autocad, leer_estilos_autocad, resumen_portico, resumen_porticos

VERSION_IPC = "1.0.0"


class ServidorIPC:
    """Estado de sesión (modelo cargado y diseños en caché) y despacho de métodos."""

    def __init__(self) -> None:
        self.edificio: Optional[EdificioDTO] = None
        self.edificio_cim: Optional[EdificioDTO] = None   # modelo de ETABS solo para la cimentación (muros discretizados)
        self.cache: Dict[str, Dict[str, Any]] = {}
        self.cache_col: Dict[str, Dict[str, Any]] = {}
        # Avance de los diseños largos: (hechos, total, texto); el bucle del servidor lo manda como evento
        self.avisar: Optional[Callable[[int, int, str], None]] = None
        self.metodos: Dict[str, Callable[[Dict[str, Any]], Any]] = {
            "ping": self.ping, "config_default": self.config_default, "cargar_modelo": self.cargar_modelo,
            "restaurar_modelo": self.restaurar_modelo,
            "disenar_viga": self.disenar_viga, "disenar_grupo": self.disenar_grupo,
            "validar_modelo_auxiliar": self.validar_modelo_auxiliar,
            "disenar_varias": self.disenar_varias, "disenar_todo": self.disenar_todo, "enviar_autocad": self.enviar_autocad,
            "etabs_detectar": self.etabs_detectar, "etabs_casos": self.etabs_casos,
            "autocad_estilos": self.autocad_estilos, "config_columnas_default": self.config_columnas_default,
            "disenar_columna": self.disenar_columna, "disenar_columnas": self.disenar_columnas,
            "seccion_columna": self.seccion_columna,
            "columna_libre_analizar": self.columna_libre_analizar, "columna_libre_unir": self.columna_libre_unir,
            "columna_libre_enviar_sap": self.columna_libre_enviar_sap,
            "enviar_autocad_columnas": self.enviar_autocad_columnas, "exportar_dxf": self.exportar_dxf,
            "exportar_dxf_columnas": self.exportar_dxf_columnas, "columnas_sin_diseno": self.columnas_sin_diseno,
            "enviar_autocad_vigas": self.enviar_autocad_vigas, "exportar_dxf_vigas": self.exportar_dxf_vigas,
            # Muros (placas): solo se usan en «Diseño: Placas»
            "muros_lista": self.muros_lista, "muro_seccion": self.muro_seccion, "disenar_muro": self.disenar_muro,
            "muro_curva_mc": self.muro_curva_mc, "muro_enviar_sap": self.muro_enviar_sap,
            "muro_cargas_etabs": self.muro_cargas_etabs, "enviar_autocad_muros": self.enviar_autocad_muros,
            "exportar_dxf_muros": self.exportar_dxf_muros,
            "muro_seccion_libre": self.muro_seccion_libre, "muro_proponer": self.muro_proponer, "proponer_transversal_columna": self.proponer_transversal_columna, "muro_geometria": self.muro_geometria,
            # Cimentación (planta de la base)
            "cimentacion_config_default": self.cimentacion_config_default,
            "cimentacion_proponer": self.cimentacion_proponer, "cimentacion_verificar": self.cimentacion_verificar,
            "cimentacion_optimizar": self.cimentacion_optimizar,
            "cimentacion_exportar_safe": self.cimentacion_exportar_safe,
            "cimentacion_cargas_base": self.cimentacion_cargas_base,
            "cimentacion_importar_etabs": self.cimentacion_importar_etabs,
            "cimentacion_discretizar_muros": self.cimentacion_discretizar_muros,
            "restaurar_modelo_cimentacion": self.restaurar_modelo_cimentacion,
            "enviar_autocad_cimentacion": self.enviar_autocad_cimentacion, "exportar_dxf_cimentacion": self.exportar_dxf_cimentacion,
            # Losas (planta del nivel)
            "losas_config_default": self.losas_config_default, "losas_iniciales": self.losas_iniciales,
            "losas_verificar": self.losas_verificar,
            "enviar_autocad_losas": self.enviar_autocad_losas, "exportar_dxf_losas": self.exportar_dxf_losas,
            "cad_importar": self.cad_importar,
            # Albañilería confinada (E.070): solo con una dirección declarada de albañilería
            "albanileria_config_default": self.albanileria_config_default, "albanileria_disenar": self.albanileria_disenar,
            "enviar_autocad_albanileria": self.enviar_autocad_albanileria, "exportar_dxf_albanileria": self.exportar_dxf_albanileria,
            # Escaleras (E.060): tramos definidos a mano, sin el modelo
            "escaleras_config_default": self.escaleras_config_default, "escaleras_disenar": self.escaleras_disenar,
            "enviar_autocad_escaleras": self.enviar_autocad_escaleras, "exportar_dxf_escaleras": self.exportar_dxf_escaleras,
            # Detalles típicos y especificaciones: en todos los modos, sin el modelo
            "detalles_lista": self.detalles_lista,
            "enviar_autocad_detalle": self.enviar_autocad_detalle, "exportar_dxf_detalle": self.exportar_dxf_detalle,
        }

    # Utilidades
    def _modelo_cim(self) -> EdificioDTO:
        """Modelo de la cimentación: el de ETABS con los muros discretizados si se importó (solo para la cimentación);
        si no, el principal."""
        return getattr(self, "edificio_cim", None) or self._modelo()

    def _modelo(self) -> EdificioDTO:
        if self.edificio is None:
            self.cargar_modelo({"fuente": "demo"})
        assert self.edificio is not None
        return self.edificio

    def _con_niveles(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """Payload de una viga con los niveles del modelo (de abajo hacia arriba): su título dice «TECHO 1° PISO»."""
        return {**payload, "niveles_edificio": self._niveles()} if self.edificio and "niveles_edificio" not in payload else payload

    def _niveles(self) -> List[str]:
        """Nombres de los niveles del modelo cargado, de abajo hacia arriba (filas de los cuadros)."""
        return [n.nombre for n in sorted(self.edificio.niveles, key=lambda q: q.z)] if self.edificio else []

    @staticmethod
    def _config_para(viga: VigaEdificioDTO, params: Dict[str, Any]) -> ConfiguracionArmado:
        """Configuración de armado con el sistema estructural del pórtico: el que decide la app para esa viga
        (``sistemas``: id → sistema, p. ej. «no_sismica» en sótanos y vigas chatas) o el de su dirección."""
        base = dict(params.get("config") or {})
        sistema = (params.get("sistemas") or {}).get(viga.id_viga) \
            or params.get("sistema_x" if viga.direccion == "X" else "sistema_y")
        if sistema:
            base["sistema_estructural"] = sistema
        # Tramos de este pórtico marcados a mano para diseñarse solo por gravedad
        base["tramos_gravedad"] = [int(k) for k in (params.get("tramos_gravedad") or {}).get(viga.id_viga, [])]
        # Tramos con torsión de equilibrio (los demás, de compatibilidad: la de defecto)
        base["tramos_torsion_equilibrio"] = [int(k) for k in (params.get("tramos_torsion_equilibrio") or {}).get(viga.id_viga, [])]
        # Apoyos anchos donde el usuario decidió que el acero pase o se ancle (los demás siguen a «Placas interiores»)
        base["continuidad_apoyos"] = {str(k): {c: bool(v) for c, v in (d or {}).items() if c in ("corrida", "bastones")}
                                      for k, d in ((params.get("continuidad_apoyos") or {}).get(viga.id_viga) or {}).items()}
        return ConfiguracionArmado.from_dict({**ConfiguracionArmado().to_dict(), **base})

    # Métodos
    def ping(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        return {"version": VERSION_IPC, "python": sys.version.split()[0]}

    def config_default(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        return ConfiguracionArmado().to_dict()

    def cargar_modelo(self, p: Dict[str, Any]) -> Dict[str, Any]:
        fuente = obtener_fuente(p.get("fuente", "demo"), ruta=p.get("ruta") or None,
                                combo_envolvente=p.get("combo_envolvente"), combo_servicio=p.get("combo_servicio"),
                                casos_asignados=p.get("casos_asignados"),
                                envolvente_propia=bool(p.get("envolvente_propia", False)),
                                casos_columnas=p.get("casos_columnas"),
                                usar_articulado_vg=bool(p.get("usar_articulado_vg", False)),
                                usar_corregido_axiales=bool(p.get("usar_corregido_axiales", False)),
                                metodo_gravedad=p.get("metodo_gravedad") or "modificadores_ea",
                                factor_axial_columnas=float(p.get("factor_axial_columnas") or 100.0),
                                factor_axial_muros=float(p.get("factor_axial_muros") or 100.0),
                                ruta_articulado_usuario=p.get("ruta_articulado_usuario") or None,
                                ruta_axial_usuario=p.get("ruta_axial_usuario") or None)
        self.edificio = fuente.cargar()
        self.edificio_cim = None
        # Los casos de esta importación (CM, CV, SX, SY): la del modelo para la cimentación usa los mismos
        self.edificio.info = {**(self.edificio.info or {}), "opciones_importacion": {
            k: p.get(k) for k in ("casos_asignados", "casos_columnas", "combo_envolvente", "combo_servicio") if p.get(k)}}
        self.cache.clear()
        self.cache_col.clear()
        return self.edificio.to_dict()

    @staticmethod
    def validar_modelo_auxiliar(p: Dict[str, Any]) -> Dict[str, Any]:
        """Un modelo auxiliar elegido por el usuario: que exista, sea .EDB y no sea el modelo original (`base`). La
        apertura en ETABS y la comprobación de que sea copia del modelo se hacen al importar."""
        from .etabs.oapi.modelos_auxiliares import validar_ruta_modelo_usuario
        try:
            ruta = validar_ruta_modelo_usuario(p.get("ruta") or "", p.get("base") or "", p.get("nombre") or "modelo auxiliar")
            return {"ok": True, "ruta": ruta, "mensaje": ""}
        except (FileNotFoundError, ValueError) as exc:
            return {"ok": False, "ruta": p.get("ruta") or "", "mensaje": str(exc)}

    def restaurar_modelo(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Modelo guardado en un proyecto: no hace falta ETABS."""
        self.edificio = EdificioDTO.from_dict(p["edificio"])
        self.cache.clear()
        self.cache_col.clear()
        return {"vigas": len(self.edificio.vigas), "columnas": len(self.edificio.columnas)}

    def etabs_detectar(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        """Estado de la conexión: comtypes, modelo abierto en ETABS y último modelo extraído guardado."""
        fuente = FuenteEtabs()
        archivo: Optional[str] = None
        if fuente.disponible():
            archivo = fuente.modelo_abierto()
        return {"comtypes": fuente.disponible(), "archivo_abierto": archivo,
                "ultimo_modelo": RUTA_ULTIMO_MODELO if os.path.isfile(RUTA_ULTIMO_MODELO) else None}

    def autocad_estilos(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Capas y estilo de texto existentes en el dibujo activo de AutoCAD («Copiar estilos de AutoCAD»)."""
        return leer_estilos_autocad(list(p.get("capas") or []), str(p.get("estilo_texto") or ""))

    def etabs_casos(self, p: Dict[str, Any]) -> Dict[str, Any]:
        return FuenteEtabs(ruta_modelo=p.get("ruta") or None).leer_casos()

    def disenar_viga(self, p: Dict[str, Any]) -> Dict[str, Any]:
        viga = self._modelo().viga(p["id_viga"])
        payload = disenar_viga_continua(viga.viga, config=self._config_para(viga, p),
                                        incluir_detallado=bool(p.get("incluir_detallado", True)),
                                        armado_fijo=p.get("armado_fijo") or None)
        return self._completar_portico(payload, [viga])

    def _completar_portico(self, payload: Dict[str, Any], vigas: List[VigaEdificioDTO]) -> Dict[str, Any]:
        """Lo que el diseño toma del edificio (losas y vigas que se apoyan) y su lugar en la caché; ``vigas``: el pórtico o
        su grupo típico."""
        payload["id_viga"] = vigas[0].id_viga
        if len(vigas) > 1:
            payload["grupo"] = [v.id_viga for v in vigas]
        agregar_losas(payload, self._modelo(), vigas[0])
        agregar_suspension(payload, self._modelo(), vigas)
        for v in vigas:
            self.cache[v.id_viga] = payload
        return payload

    def disenar_grupo(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Diseña con la envolvente máxima de un grupo de pórticos típicos (misma geometría)."""
        vigas = [self._modelo().viga(i) for i in p["ids"]]
        base = vigas[0]
        dto = envolvente_grupo([v.viga for v in vigas])
        payload = disenar_viga_continua(dto, config=self._config_para(base, p), armado_fijo=p.get("armado_fijo") or None)
        return self._completar_portico(payload, vigas)

    def disenar_varias(self, p: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Payload completo de varios pórticos (armado 3D y memoria de todas las vigas), en paralelo. ``tareas``: {ids: el
        pórtico o su grupo típico, armado_fijo}. El que falla devuelve {"error": causa}."""
        from . import paralelo
        tareas = []
        for t in p.get("tareas") or []:
            vigas = [self._modelo().viga(i) for i in t["ids"]]
            try:
                dto = envolvente_grupo([v.viga for v in vigas]) if len(vigas) > 1 else vigas[0].viga
                tareas.append((vigas, (dto, self._config_para(vigas[0], p), t.get("armado_fijo") or None)))
            except Exception as exc:   # noqa: BLE001
                tareas.append((vigas, str(exc)))
        validas = [a for _, a in tareas if not isinstance(a, str)]
        n, hechas = paralelo.procesos_disponibles(), None
        if n > 1 and len(validas) > 1:
            try:
                with paralelo.en_uso(n) as pool:
                    hechas = list(pool.map(disenar_portico, *zip(*validas)))
            except Exception:   # noqa: BLE001 — sin procesos (entorno restringido, proceso caído): en serie
                paralelo.cerrar()
                hechas = None
        resultados = iter(hechas if hechas is not None else [disenar_portico(*a) for a in validas])
        salida: List[Dict[str, Any]] = []
        for vigas, a in tareas:
            r = {"error": a} if isinstance(a, str) else next(resultados)
            salida.append(r if "error" in r else self._completar_portico(r, vigas))
        return salida

    def disenar_todo(self, p: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Diseña todos los pórticos (o solo `ids`, p. ej. los de un nivel); los de un grupo típico (`grupos`: listas de
        ids) comparten un diseño con su envolvente, así que un pórtico pedido trae a su grupo completo."""
        modelo = self._modelo()
        grupo_de = {i: g for g in (p.get("grupos") or []) if len(g) > 1 for i in g}
        pedidos = set(p.get("ids") or [])
        vigas = [v for v in modelo.vigas
                 if not pedidos or any(i in pedidos for i in grupo_de.get(v.id_viga, [v.id_viga]))]
        # Una tarea por pórtico o grupo típico (con su envolvente)
        tareas: List[tuple] = []
        vistos: set = set()
        for v in vigas:
            if v.id_viga in vistos:
                continue
            ids = grupo_de.get(v.id_viga, [v.id_viga])
            vistos.update(ids)
            try:
                dto = envolvente_grupo([modelo.viga(i).viga for i in ids]) if len(ids) > 1 else v.viga
                tareas.append((ids, v, dto, self._config_para(v, p)))
            except Exception as exc:   # noqa: BLE001
                tareas.append((ids, v, None, str(exc)))
        filas = self._porticos_en_paralelo(tareas, len(vigas))
        if filas is None:
            filas = []
            for k, (ids, v, dto, cfg) in enumerate(tareas):
                if self.avisar:
                    self.avisar(sum(len(t[0]) for t in tareas[:k]), len(vigas), f"Pórtico {v.label} ({v.nivel})")
                filas.append(resumen_portico(dto, cfg) if dto is not None else {"aprobado": False, "error": cfg})
        resumen = {i: {"id_viga": i, **fila} for (ids, _, _, _), fila in zip(tareas, filas) for i in ids}
        if self.avisar:
            self.avisar(len(vigas), len(vigas), "")
        return [resumen[v.id_viga] for v in vigas]

    # Desde este número de pórticos conviene repartir «Diseñar todo» entre procesos (~35 ms por pórtico en serie; abrir
    # los procesos cuesta ~1.5 s, y ya abiertos, por columnas o un diseño anterior, rinde desde pocos pórticos)
    MIN_PORTICOS_PARALELO = 40
    MIN_PORTICOS_PROCESOS_ABIERTOS = 8

    def abrir_procesos(self) -> None:
        """Abre los procesos de trabajo si el modelo es del tamaño que los usa."""
        from . import paralelo
        from .columnas_engine import _MIN_COLUMNAS_PARALELO
        ed = self.edificio
        if ed is not None and (len(ed.vigas) >= self.MIN_PORTICOS_PARALELO or len(ed.columnas) >= _MIN_COLUMNAS_PARALELO):
            paralelo.precalentar()

    def _porticos_en_paralelo(self, tareas: List[tuple], total: int) -> Optional[List[Dict[str, Any]]]:
        """Filas de «Diseñar todo» repartidas en lotes entre los procesos de trabajo (los mismos de columnas). None si no
        conviene o si los procesos fallan: se diseña en serie, con el mismo resultado."""
        from . import paralelo
        n = paralelo.procesos_disponibles()
        validas = [k for k, t in enumerate(tareas) if t[2] is not None]
        minimo = self.MIN_PORTICOS_PROCESOS_ABIERTOS if paralelo.abierto(n) else self.MIN_PORTICOS_PARALELO
        if n < 2 or len(validas) < minimo:
            return None
        n_lotes = min(len(validas), 4 * n)            # lotes chicos: el avance se ve y la carga se equilibra
        lotes = [validas[i::n_lotes] for i in range(n_lotes)]
        filas: List[Optional[Dict[str, Any]]] = [None] * len(tareas)
        for k, t in enumerate(tareas):
            if t[2] is None:
                filas[k] = {"aprobado": False, "error": t[3]}
        try:
            from concurrent.futures import as_completed
            with paralelo.en_uso(n) as pool:
                futuros = {pool.submit(resumen_porticos, [(tareas[k][2], tareas[k][3]) for k in lote]): lote for lote in lotes}
                hecho = 0
                if self.avisar:
                    self.avisar(0, total, f"Diseñando {total} pórticos en {n} procesos")
                for f in as_completed(futuros):
                    lote = futuros[f]
                    for k, fila in zip(lote, f.result()):
                        filas[k] = fila
                        hecho += len(tareas[k][0])
                    if self.avisar:
                        self.avisar(hecho, total, f"Pórticos diseñados: {hecho} de {total}")
        except Exception:   # noqa: BLE001 — sin procesos (entorno restringido, proceso caído): en serie
            paralelo.cerrar()
            return None
        return [f for f in filas if f is not None] if all(f is not None for f in filas) else None

    # Columnas
    def config_columnas_default(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        return ConfiguracionColumnas().to_dict()

    def _columna(self, id_col: str) -> Any:
        col = next((c for c in self._modelo().columnas if c.id == id_col), None)
        if col is None:
            raise KeyError(f"No existe la columna '{id_col}'.")
        return col

    def disenar_columna(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Diseño completo de una columna (con el armado y las grapas editados, si se envían)."""
        cfg = ConfiguracionColumnas.from_dict(p.get("config_columnas"))
        r = disenar_columna(self._columna(p["id"]), self._modelo(), cfg, p.get("armado") or None,
                            p.get("adicionales"), estribos=p.get("estribos"), completo=bool(p.get("completo", True)), libre=p.get("libre"))
        self.cache_col[r["id"]] = r
        return r

    def proponer_transversal_columna(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Estribos complementarios y grapas propuestos para el armado de una columna (y el estribo, si debe subir)."""
        from .columnas_engine import proponer_transversal
        cfg = ConfiguracionColumnas.from_dict(p.get("config_columnas"))
        return proponer_transversal(self._columna(p["id"]), self._modelo(), cfg, p["armado"], p.get("estribos"))

    def seccion_columna(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Vista previa del editor de sección: geometría del armado y Ash, sin diagramas ni verificaciones."""
        cfg = ConfiguracionColumnas.from_dict(p.get("config_columnas"))
        return seccion_columna(self._columna(p["id"]), self._modelo(), cfg, p.get("armado") or None, p.get("adicionales"))

    # Secciones de columna dibujadas en la app (sin ETABS)
    def columna_libre_analizar(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Diagrama y superficie de interacción, pares demanda-capacidad y cortante por capacidad."""
        from .columnas.seccion_libre import analizar
        return analizar(p["seccion"], p["materiales"], p.get("cargas") or {}, float(p["hn"]), p.get("opciones"))

    def columna_libre_unir(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Contorno de la sección unida con un rectángulo (dos esquinas)."""
        from .columnas.seccion_libre import unir_rectangulo
        return {"contorno": unir_rectangulo(p.get("contorno") or [], p["rectangulo"])}

    def columna_libre_enviar_sap(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .columnas.seccion_libre import enviar_sap
        return enviar_sap(p["seccion"], p["materiales"])

    def disenar_columnas(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Todas las columnas (o las de un nivel): resumen y armado 3D; el detalle queda en caché."""
        cfg = ConfiguracionColumnas.from_dict(p.get("config_columnas"))
        out = disenar_columnas(self._modelo(), cfg, p.get("nivel") or None, p.get("armados"), p.get("adicionales"), p.get("grupo") or None, p.get("estribos"), self.avisar,
                                malla=bool(p.get("malla", False)), excluir=p.get("excluir"), libres=p.get("libres"))   # la app solo recibe resumen y armado 3D: sin puntos de dibujo
        self.cache_col.update(out["resultados"])
        return {"resumen": out["resumen"], "errores": out["errores"],
                "armado3d": {k: armado_3d(r) for k, r in out["resultados"].items()}}

    def columnas_sin_diseno(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Ids pedidos sin diseño en esta sesión del motor (p. ej. tras abrir un proyecto): la app los diseña antes de dibujar."""
        return {"faltan": [i for i in (p.get("ids") or []) if i not in self.cache_col]}

    def _resultados_columnas(self, ids: List[str]) -> List[Dict[str, Any]]:
        """Resultados en caché de las columnas pedidas; si falta alguna, error con sus nombres (nunca un cuadro incompleto)."""
        faltan = [i for i in ids if i not in self.cache_col]
        if faltan:
            raise ValueError(f"Columnas sin diseño en esta sesión: {', '.join(faltan[:8])}{'…' if len(faltan) > 8 else ''}. Diséñelas antes de dibujar.")
        return [self.cache_col[i] for i in ids]

    def enviar_autocad_columnas(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .cad.autocad_columna_engine import generar_plano_columnas
        resultados = self._resultados_columnas(list(p.get("ids") or [])) if not p.get("resultados") else []
        if p.get("resultados"):
            resultados = list(p["resultados"])
        if not resultados:
            raise ValueError("No hay columnas diseñadas para enviar a AutoCAD; diseñe las columnas primero.")
        return generar_plano_columnas(resultados, p.get("estilos_cad"), niveles=self._niveles())

    def exportar_dxf_columnas(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Cuadro de columnas como texto .dxf, sin AutoCAD."""
        from .cad.autocad_columna_engine import generar_dxf_columnas
        resultados = list(p["resultados"]) if p.get("resultados") else self._resultados_columnas(list(p.get("ids") or []))
        if not resultados:
            raise ValueError("No hay columnas diseñadas para exportar; diseñe las columnas primero.")
        return generar_dxf_columnas(resultados, p.get("estilos_cad"), niveles=self._niveles())

    def enviar_autocad_muros(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Cuadro de placas en el AutoCAD abierto: cada placa llega como el plano que muestra su vista AUTOCAD."""
        from .cad.autocad_muro_engine import generar_plano_muros
        planos = list(p.get("planos") or [])
        if not planos:
            raise ValueError("No hay placas abiertas para enviar a AutoCAD; abra el diseño de una placa primero.")
        return generar_plano_muros(planos, p.get("estilos_cad"), niveles=self._niveles())

    def exportar_dxf_muros(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Cuadro de placas como texto .dxf, sin AutoCAD."""
        from .cad.autocad_muro_engine import generar_dxf_muros
        planos = list(p.get("planos") or [])
        if not planos:
            raise ValueError("No hay placas abiertas para exportar; abra el diseño de una placa primero.")
        return generar_dxf_muros(planos, p.get("estilos_cad"), niveles=self._niveles())

    def cimentacion_exportar_safe(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .cimentacion_engine import cimentacion_exportar_safe
        return cimentacion_exportar_safe(self._modelo_cim(), p)

    def enviar_autocad_cimentacion(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Hoja de cimentación (planta y vigas) o de un pórtico en el AutoCAD abierto: la misma que muestra la app."""
        from .cad.autocad_cimentacion_engine import generar_plano_cimentacion
        planos = p.get("planos") or p.get("plano")
        if not planos:
            raise ValueError("Verifique la cimentación antes de dibujar su plano.")
        return generar_plano_cimentacion(planos, p.get("estilos_cad"), tipo=str(p.get("tipo") or "cimentacion"))

    def exportar_dxf_cimentacion(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Hoja de cimentación o de un pórtico como texto .dxf, sin AutoCAD."""
        from .cad.autocad_cimentacion_engine import generar_dxf_cimentacion
        planos = p.get("planos") or p.get("plano")
        if not planos:
            raise ValueError("Verifique la cimentación antes de exportar su plano.")
        return generar_dxf_cimentacion(planos, p.get("estilos_cad"), tipo=str(p.get("tipo") or "cimentacion"))

    # Muros
    def muros_lista(self, _p: Dict[str, Any]) -> List[Dict[str, Any]]:
        from .muros_engine import muros_del_edificio
        return muros_del_edificio(self._modelo())

    def muro_seccion(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Sección del pier con armado automático y sus cargas: las del modelo importado (fuerzas por caso del pier) o,
        si no las trae, de ejemplo."""
        from .muros_engine import (_altura_muro, _altura_piso, _json, alturas_en_muro, cargas_demo, cargas_modelo,
                                   desplazamiento_modelo, ec_muro, fc_muro, seccion_muro, vigas_perpendiculares)
        ed = self._modelo()
        sec = seccion_muro(ed, p["id"], p.get("armado"), p.get("angulo"))
        nivel = p["id"].split("|", 1)[0]
        return _json({"seccion": sec.to_dict(), "cargas_modelo": cargas_modelo(ed, p["id"]),
                      "cargas_demo": cargas_demo(ed, p["id"], sec), "hm": _altura_muro(ed, p["id"].split("|", 1)[1]),
                      "hu": _altura_piso(ed, nivel, p["id"].split("|", 1)[1]), "desplazamiento": desplazamiento_modelo(ed, p["id"].split("|", 1)[1]),
                      "fc": fc_muro(ed, p["id"]), "Ec": ec_muro(ed, p["id"]), "vigas_perpendiculares": vigas_perpendiculares(ed, p["id"], sec),
                      **alturas_en_muro(ed, p["id"].split("|", 1)[1], nivel)})

    def muro_seccion_libre(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Sección dibujada en la app: sus paños con armado automático (sin ETABS)."""
        from .muros_engine import _json, seccion_libre
        return _json({"seccion": seccion_libre(list(p.get("paneles") or []), p.get("armado"),
                                               str(p.get("nombre") or "")).to_dict()})

    def muro_proponer(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Armado de partida de una sección con sus cargas: el que cumple flexocompresión."""
        from .muros_engine import _json, proponer_muro
        return _json({"seccion": proponer_muro(p["seccion"], p.get("materiales") or {}, list(p.get("cargas") or []),
                                               p.get("armado")).to_dict()})

    def muro_geometria(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Contorno (unión de paños) y centroide de una sección editada, sin cambiar su armado."""
        from .muros_engine import _json, geometria_seccion
        return _json({"seccion": geometria_seccion(p["seccion"])})

    def disenar_muro(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .muros_engine import disenar_muro
        return disenar_muro(p["seccion"], p.get("materiales") or {}, p.get("cargas") or [], p.get("opciones"), p.get("mc"))

    def muro_curva_mc(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .muros_engine import curva_mc
        return curva_mc(p["seccion"], p.get("materiales") or {}, float(p.get("P", 0.0)), float(p.get("theta", 0.0)),
                        p.get("n"), p.get("phi_max"))

    def muro_enviar_sap(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .muros_engine import enviar_sap
        return enviar_sap(p["seccion"], p.get("materiales") or {}, p.get("nombre") or "")

    def muro_cargas_etabs(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .muros_engine import cargas_etabs
        op = (self.edificio.info or {}).get("opciones_importacion") or {} if self.edificio else {}
        return cargas_etabs(p["id"], op.get("casos_columnas") or op.get("casos_asignados"))

    # Cimentación: params = {modelo, config, huellas, diametros_llegada}
    def cimentacion_config_default(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        from .etabs.schemas import ConfiguracionCimentacion
        return ConfiguracionCimentacion().to_dict()

    def cimentacion_proponer(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .cimentacion_engine import cimentacion_proponer
        return cimentacion_proponer(self._modelo_cim(), p)

    def cimentacion_importar_etabs(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Modelo de ETABS solo para la cimentación (el abierto o el .EDB indicado): una copia del principal con los muros
        discretizados, responsabilidad del usuario. Trae la base: columnas (con su nudo y su punto de inserción), placas y
        las reacciones de cada nudo de la base de los muros, con el sismo firmado por el modo dominante. No toca el modelo
        principal ni su caché."""
        from .etabs.fuentes import FuenteEtabs
        op = dict((self._modelo().info or {}).get("opciones_importacion") or {})
        fuente = FuenteEtabs(ruta_modelo=p.get("ruta") or None, ruta_cache=None, casos_asignados=op.get("casos_asignados"),
                             casos_columnas=op.get("casos_columnas"))
        fuente.reacciones_muros = True
        self.edificio_cim = fuente.cargar()
        return self.edificio_cim.to_dict()

    def cimentacion_discretizar_muros(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Modelo para la cimentación con los muros divididos físicamente en paños de ``tam`` (m, 0.50 por defecto): una
        copia del modelo abierto en ETABS (o del importado, si ETABS no está abierto) junto al original, analizada en una
        instancia aparte; trae la reacción de cada nudo de la base de los muros, con el sismo firmado por el modo
        dominante. El modelo original no se toca; reemplaza el modelo de la cimentación."""
        from .etabs.fuentes import FuenteEtabs
        from .etabs.oapi.muros_discretizados import TAM_DEFECTO, generar_modelo_muros_discretizados
        info = dict(self._modelo().info or {})
        op = dict(info.get("opciones_importacion") or {})
        fuente = FuenteEtabs()
        importado = str(info.get("archivo") or "") or None
        abierto = fuente.modelo_abierto(importado) if fuente.disponible() else None
        igual = lambda a, b: os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))  # noqa: E731
        if abierto and importado and not igual(abierto, importado):
            raise RuntimeError(f"ETABS tiene abierto «{os.path.basename(abierto)}», pero la app importó «{os.path.basename(importado)}»: "
                               "abra en ETABS el modelo importado.")
        ruta = abierto or (importado if importado and os.path.isfile(importado) else None)
        if not ruta:
            raise RuntimeError("Abra en ETABS el modelo importado para discretizar sus muros.")
        edificio, resumen = generar_modelo_muros_discretizados(ruta, float(p.get("tam") or TAM_DEFECTO),
                                                               op.get("casos_columnas"), op.get("casos_asignados"))
        self.edificio_cim = edificio
        return {"edificio": edificio.to_dict(), "resumen": resumen}

    def restaurar_modelo_cimentacion(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """El modelo de la cimentación guardado en el proyecto (o ninguno: vuelve a usar el principal)."""
        self.edificio_cim = EdificioDTO.from_dict(p["edificio"]) if p.get("edificio") else None
        return {"cargado": self.edificio_cim is not None}

    def cimentacion_cargas_base(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Fuerzas de la base por caso, como entran al FEM de la cimentación (para el 3D)."""
        from .cimentacion_engine import cimentacion_cargas_base
        return cimentacion_cargas_base(self._modelo_cim(), p)

    def cimentacion_verificar(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .cimentacion_engine import cimentacion_verificar
        return cimentacion_verificar(self._modelo_cim(), p)

    def cimentacion_optimizar(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .cimentacion_engine import cimentacion_optimizar
        return cimentacion_optimizar(self._modelo_cim(), p)

    # Losas: params = {modelo: {nivel, panos, secciones, cargas…}, config}
    def losas_config_default(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        from .etabs.schemas import ConfiguracionLosas
        return ConfiguracionLosas().to_dict()

    def losas_iniciales(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Paños de un nivel a partir de las losas del modelo (sección, dirección y cargas de ETABS)."""
        from .losas_engine import losas_iniciales
        return losas_iniciales(self._modelo(), p)

    def losas_verificar(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Análisis por elementos finitos del nivel y diseño de sus franjas."""
        from .losas_engine import losas_verificar
        return losas_verificar(self._modelo(), p)

    def cad_importar(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Plano de arquitectura (.dxf o .dwg) por capas, en metros, para calcarlo bajo la planta de losas."""
        from .cad.importar_plano import leer_plano_cad
        return leer_plano_cad(str(p.get("ruta") or ""), str(p.get("unidades") or "auto"))

    def enviar_autocad_losas(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Plano de losas del nivel en el AutoCAD abierto: el mismo que muestra «Plano» en la app."""
        from .cad.autocad_cimentacion_engine import generar_plano_cimentacion
        planos = p.get("planos") or p.get("plano")
        if not planos:
            raise ValueError("Diseñe las losas del nivel antes de dibujar su plano.")
        return generar_plano_cimentacion(planos, p.get("estilos_cad"), tipo="losas")

    def exportar_dxf_losas(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .cad.autocad_cimentacion_engine import generar_dxf_cimentacion
        planos = p.get("planos") or p.get("plano")
        if not planos:
            raise ValueError("Diseñe las losas del nivel antes de exportar su plano.")
        return generar_dxf_cimentacion(planos, p.get("estilos_cad"), tipo="losas")

    # Albañilería: params = {config, direcciones, cimentacion: {qadm, hr}, areas, ajustes}
    def albanileria_config_default(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        from .albanileria_engine import albanileria_config_default
        return albanileria_config_default()

    def albanileria_disenar(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Muros de albañilería del edificio con sus columnas de confinamiento, soleras y cimientos corridos."""
        from .albanileria_engine import albanileria_disenar
        return albanileria_disenar(self._modelo(), p)

    def enviar_autocad_albanileria(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Planos de albañilería en el AutoCAD abierto: los mismos que muestra «Plano» en la app."""
        from .cad.autocad_cimentacion_engine import generar_plano_cimentacion
        planos = p.get("planos") or p.get("plano")
        if not planos:
            raise ValueError("Diseñe los muros de albañilería antes de dibujar su plano.")
        return generar_plano_cimentacion(planos, p.get("estilos_cad"), tipo="albanileria")

    def exportar_dxf_albanileria(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .cad.autocad_cimentacion_engine import generar_dxf_cimentacion
        planos = p.get("planos") or p.get("plano")
        if not planos:
            raise ValueError("Diseñe los muros de albañilería antes de exportar su plano.")
        return generar_dxf_cimentacion(planos, p.get("estilos_cad"), tipo="albanileria")

    # Escaleras: params = {config, escaleras: [...]}; no usan el modelo
    def escaleras_config_default(self, _p: Dict[str, Any]) -> Dict[str, Any]:
        from .escaleras_engine import escaleras_config_default
        return escaleras_config_default()

    def escaleras_disenar(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Tramos de escalera: metrado, análisis, acero, corte, anclajes y cimiento del arranque."""
        from .escaleras_engine import escaleras_disenar
        return escaleras_disenar(p)

    def enviar_autocad_escaleras(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Detalle de escaleras en el AutoCAD abierto: el mismo que muestra «Plano» en la app."""
        from .cad.autocad_cimentacion_engine import generar_plano_cimentacion
        planos = p.get("planos") or p.get("plano")
        if not planos:
            raise ValueError("Defina una escalera antes de dibujar su plano.")
        return generar_plano_cimentacion(planos, p.get("estilos_cad"), tipo="escaleras")

    def exportar_dxf_escaleras(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .cad.autocad_cimentacion_engine import generar_dxf_cimentacion
        planos = p.get("planos") or p.get("plano")
        if not planos:
            raise ValueError("Defina una escalera antes de exportar su plano.")
        return generar_dxf_cimentacion(planos, p.get("estilos_cad"), tipo="escaleras")

    # Detalles típicos: params = {clave, estilos_cad}
    def detalles_lista(self, _p: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Detalles típicos y especificaciones de la ventana «Plano en AutoCAD», cada uno con su plano."""
        from .detalles.catalogo import lista
        return lista()

    def enviar_autocad_detalle(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .detalles.catalogo import generar_plano_detalle
        return generar_plano_detalle(str(p["clave"]), p.get("estilos_cad"))

    def exportar_dxf_detalle(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .detalles.catalogo import generar_dxf_detalle
        return generar_dxf_detalle(str(p["clave"]), p.get("estilos_cad"))

    def enviar_autocad(self, p: Dict[str, Any]) -> Dict[str, Any]:
        payload = p.get("payload") or self.cache.get(p.get("id_viga", ""))
        if payload is None:
            raise ValueError("No hay un diseño para enviar a AutoCAD; diseñe la viga primero.")
        return generar_plano_autocad(self._con_niveles(payload))

    def enviar_autocad_vigas(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Varias vigas (todas las diseñadas) en el AutoCAD abierto con un solo clic."""
        from .viga_engine import generar_plano_vigas
        payloads = list(p.get("payloads") or [])
        if not payloads:
            raise ValueError("No hay vigas diseñadas para dibujar.")
        return generar_plano_vigas([self._con_niveles(q) for q in payloads])

    def exportar_dxf_vigas(self, p: Dict[str, Any]) -> Dict[str, Any]:
        from .viga_engine import generar_dxf_vigas
        payloads = list(p.get("payloads") or [])
        if not payloads:
            raise ValueError("No hay vigas diseñadas para exportar.")
        return generar_dxf_vigas([self._con_niveles(q) for q in payloads])

    def exportar_dxf(self, p: Dict[str, Any]) -> Dict[str, Any]:
        """Plano de la viga como texto .dxf, sin AutoCAD (la interfaz lo guarda con «Guardar como»)."""
        payload = p.get("payload") or self.cache.get(p.get("id_viga", ""))
        if payload is None:
            raise ValueError("No hay un diseño para exportar; diseñe la viga primero.")
        return generar_dxf_viga(self._con_niveles(payload))

    # Bucle
    def atender(self, peticion: Dict[str, Any]) -> Dict[str, Any]:
        pid = peticion.get("id")
        metodo = peticion.get("method", "")
        try:
            if metodo not in self.metodos:
                raise ValueError(f"Método desconocido: '{metodo}'.")
            return {"id": pid, "result": self.metodos[metodo](peticion.get("params") or {})}
        except Exception as exc:
            return {"id": pid, "error": {"mensaje": str(exc), "tipo": type(exc).__name__,
                                         "traza": traceback.format_exc(limit=6)}}


def envolvente_grupo(vigas: List[VigaContinuaInputDTO]) -> VigaContinuaInputDTO:
    """Envolvente punto a punto (máx. de Mmax/Vmax/Tmax, mín. de Mmin/Vmin/Tmin) de pórticos de igual geometría."""
    base = vigas[0]
    for v in vigas[1:]:
        if not misma_geometria(base, v):
            raise ValueError(f"Los pórticos del grupo típico deben tener la misma geometría: {v.id_viga} difiere de {base.id_viga}.")
    tramos: List[TramoContinuoDTO] = []
    for k, t in enumerate(base.tramos):
        datos = {nombre: np.array([getattr(v.tramos[k], nombre) for v in vigas], dtype=float)
                 for nombre in ("Mmax", "Mmin", "Vmax", "Vmin", "Tmax", "Tmin")}
        tramos.append(dataclasses.replace(
            t, Mmax=datos["Mmax"].max(axis=0).tolist(), Mmin=datos["Mmin"].min(axis=0).tolist(),
            Vmax=datos["Vmax"].max(axis=0).tolist(), Vmin=datos["Vmin"].min(axis=0).tolist(),
            Tmax=datos["Tmax"].max(axis=0).tolist(), Tmin=datos["Tmin"].min(axis=0).tolist(),
            V_servicio_izq=max(v.tramos[k].V_servicio_izq for v in vigas),
            V_servicio_der=max(v.tramos[k].V_servicio_der for v in vigas),
            casos=_envolvente_casos([v.tramos[k] for v in vigas])))
    return dataclasses.replace(base, tramos=tramos)


def misma_geometria(a: VigaContinuaInputDTO, b: VigaContinuaInputDTO, tol_m: float = 0.01) -> bool:
    """Igual número de tramos, luces y anchos de apoyo (±1 cm), sección y materiales: condición para compartir un diseño."""
    if len(a.tramos) != len(b.tramos) or len(a.apoyos) != len(b.apoyos):
        return False
    tramos_ok = all(abs(p.L_n - q.L_n) <= tol_m and (p.b, p.h, p.fc, p.fy, p.perfil) == (q.b, q.h, q.fc, q.fy, q.perfil) and len(p.x) == len(q.x)
                    for p, q in zip(a.tramos, b.tramos))
    return tramos_ok and all(abs(p.dimension_paralela - q.dimension_paralela) <= tol_m for p, q in zip(a.apoyos, b.apoyos))


def _envolvente_casos(tramos: List[TramoContinuoDTO]) -> Dict[str, Dict[str, List[float]]]:
    """Solicitación de cada caso en cada estación: la de mayor valor absoluto entre los pórticos que la tienen."""
    salida: Dict[str, Dict[str, List[float]]] = {}
    for clave in {c for t in tramos for c in t.casos}:
        series = [t.casos[clave] for t in tramos if clave in t.casos]
        salida[clave] = {}
        for campo in series[0]:
            m = np.array([s[campo] for s in series], dtype=float)
            salida[clave][campo] = np.take_along_axis(m, np.abs(m).argmax(axis=0)[None, :], axis=0)[0].tolist()
    return salida


# Motores con librerías pesadas (scipy, shapely, ezdxf: 1.5 a 3.5 s la primera vez), que se importan al usarlos
MODULOS_PESADOS = ("muros_engine", "losas_engine", "cimentacion_engine", "cad.dxf_documento")


def _precargar() -> None:
    """Importa en segundo plano lo que se carga al primer uso: la primera placa, losa o zapata no espera sus librerías."""
    for m in MODULOS_PESADOS:
        try:
            importlib.import_module(f"{__package__}.{m}")
        except Exception:   # noqa: BLE001 — un módulo que esta versión no trae; si falla de verdad, avisa al usarlo
            pass


def servir() -> None:
    """Bucle principal: una petición JSON por línea en stdin, una respuesta por línea en stdout."""
    salida = sys.stdout
    sys.stdout = sys.stderr   # cualquier print del motor no debe corromper el canal IPC
    if hasattr(salida, "reconfigure"):
        salida.reconfigure(encoding="utf-8")
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    servidor = ServidorIPC()

    def avisar(hecho: int, total: int, texto: str) -> None:
        salida.write(json.dumps({"id": None, "evento": "progreso", "hecho": hecho, "total": total, "texto": texto}, ensure_ascii=False) + "\n")
        salida.flush()

    servidor.avisar = avisar
    salida.write(json.dumps({"id": None, "evento": "listo", "version": VERSION_IPC}) + "\n")
    salida.flush()
    threading.Thread(target=_precargar, daemon=True).start()
    for linea in sys.stdin:
        linea = linea.lstrip("﻿").strip()
        if not linea:
            continue
        try:
            peticion = json.loads(linea)
        except json.JSONDecodeError as exc:
            respuesta: Dict[str, Any] = {"id": None, "error": {"mensaje": f"JSON inválido: {exc}", "tipo": "JSONDecodeError"}}
        else:
            respuesta = servidor.atender(peticion)
        salida.write(json.dumps(respuesta, ensure_ascii=False) + "\n")
        salida.flush()
        if respuesta.get("id") is not None and peticion.get("method") in ("cargar_modelo", "restaurar_modelo") and "result" in respuesta:
            servidor.abrir_procesos()


def generar_snapshot(directorio: str) -> Dict[str, int]:
    """Escribe edificio.json, config_default.json y diseno/<id>.json para el modo navegador (sin Python)."""
    servidor = ServidorIPC()
    os.makedirs(os.path.join(directorio, "diseno"), exist_ok=True)
    edificio = servidor.cargar_modelo({"fuente": "demo"})
    with open(os.path.join(directorio, "edificio.json"), "w", encoding="utf-8") as f:
        json.dump(edificio, f, ensure_ascii=False)
    with open(os.path.join(directorio, "config_default.json"), "w", encoding="utf-8") as f:
        json.dump(servidor.config_default({}), f, ensure_ascii=False, indent=2)
    for v in edificio["vigas"]:
        payload = servidor.disenar_viga({"id_viga": v["id_viga"]})
        with open(os.path.join(directorio, "diseno", f"{v['id_viga']}.json"), "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
    # Columnas: resumen + armado 3D de todas y el detalle de cada una
    os.makedirs(os.path.join(directorio, "columnas"), exist_ok=True)
    with open(os.path.join(directorio, "config_columnas_default.json"), "w", encoding="utf-8") as f:
        json.dump(servidor.config_columnas_default({}), f, ensure_ascii=False, indent=2)
    todas = servidor.disenar_columnas({"malla": True})   # los JSON por columna sí llevan la superficie
    with open(os.path.join(directorio, "columnas", "_todas.json"), "w", encoding="utf-8") as f:
        json.dump(todas, f, ensure_ascii=False)
    for id_col, r in servidor.cache_col.items():
        with open(os.path.join(directorio, "columnas", f"{id_col}.json"), "w", encoding="utf-8") as f:
            json.dump(r, f, ensure_ascii=False)
    return {"vigas": len(edificio["vigas"]), "columnas": len(servidor.cache_col)}


def generar_snapshot_etabs(ruta_modelo: str, directorio: str) -> Dict[str, int]:
    """edificio_etabs.json a partir de un ModeloEtabs guardado (el modo navegador solo muestra geometría y fuerzas)."""
    edificio = ServidorIPC().cargar_modelo({"fuente": "etabs_json", "ruta": ruta_modelo})
    os.makedirs(directorio, exist_ok=True)
    with open(os.path.join(directorio, "edificio_etabs.json"), "w", encoding="utf-8") as f:
        json.dump(edificio, f, ensure_ascii=False)
    return {"vigas": len(edificio["vigas"])}


def main() -> None:
    parser = argparse.ArgumentParser(description="Servidor IPC de STRUCTURAL DESIGN (motor).")
    parser.add_argument("--snapshot", help="Genera JSON estáticos del edificio demo en este directorio y termina.")
    parser.add_argument("--modelo-etabs", help="Con --snapshot: ModeloEtabs (.json) para generar edificio_etabs.json.")
    args = parser.parse_args()
    if args.snapshot:
        if args.modelo_etabs:
            info = generar_snapshot_etabs(args.modelo_etabs, args.snapshot)
            print(f"edificio_etabs.json generado en {os.path.abspath(args.snapshot)}: {info['vigas']} pórticos.")
            return
        info = generar_snapshot(args.snapshot)
        print(f"Snapshot generado en {os.path.abspath(args.snapshot)}: {info['vigas']} pórticos, "
              f"{info['columnas']} columnas.")
        return
    servir()


if __name__ == "__main__":
    main()
