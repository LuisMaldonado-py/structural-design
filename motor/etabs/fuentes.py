# -*- coding: utf-8 -*-
"""
Fuentes de modelo estructural intercambiables. Todas producen un ``EdificioDTO``.

    demo        edificio analítico de 4 niveles (sin ETABS)
    etabs       modelo abierto en ETABS (o un .EDB) leído en vivo por OAPI
    etabs_json  modelo de ETABS extraído antes y guardado como JSON (``ModeloEtabs``)

Cada extracción en vivo se guarda en ``ultimo_modelo_etabs.json`` (carpeta del usuario) para poder
reabrirla sin ETABS.
"""

from __future__ import annotations

import os
import threading
from typing import Any, Dict, List, Optional, Protocol

from .mock_edificio import MockEdificioGenerator
from .schemas import ConfiguracionArmado, EdificioDTO

CARPETA_CACHE = os.path.join(os.path.expanduser("~"), ".structural_beam")
RUTA_ULTIMO_MODELO = os.path.join(CARPETA_CACHE, "ultimo_modelo_etabs.json")

# Guardados de la extracción en curso (en segundo plano), por archivo
_GUARDADOS: Dict[str, threading.Thread] = {}
_CANDADO_GUARDADOS = threading.Lock()


def esperar_guardado(ruta: Optional[str] = None) -> None:
    """Espera a que termine de escribirse el modelo guardado (todos, sin ``ruta``) antes de leerlo."""
    with _CANDADO_GUARDADOS:
        clave = os.path.normcase(os.path.abspath(ruta)) if ruta else None
        hilos = [h for k, h in _GUARDADOS.items() if clave is None or k == clave]
    for h in hilos:
        h.join()


class FuenteModelo(Protocol):
    nombre: str

    def disponible(self) -> bool: ...

    def cargar(self) -> EdificioDTO: ...


class FuenteDemo:
    """Edificio demo de 4 niveles generado analíticamente."""

    nombre = "demo"

    def __init__(self, config: Optional[ConfiguracionArmado] = None) -> None:
        self.config = config

    def disponible(self) -> bool:
        return True

    def cargar(self) -> EdificioDTO:
        return MockEdificioGenerator(config=self.config).generar()


class FuenteEtabs:
    """Modelo abierto en ETABS (o el .EDB indicado), extraído en vivo vía OAPI."""

    nombre = "etabs"

    def __init__(self, ruta_modelo: Optional[str] = None, config: Optional[ConfiguracionArmado] = None,
                 combo_envolvente: Optional[str] = None, combo_servicio: Optional[str] = None,
                 ruta_cache: Optional[str] = RUTA_ULTIMO_MODELO, casos_columnas: Optional[Dict[str, str]] = None,
                 usar_articulado_vg: bool = False, usar_corregido_axiales: bool = False,
                 metodo_gravedad: str = "modificadores_ea", factor_axial_columnas: float = 100.0,
                 factor_axial_muros: float = 100.0, casos_asignados: Optional[Dict[str, List[str]]] = None,
                 envolvente_propia: bool = False, ruta_articulado_usuario: Optional[str] = None,
                 ruta_axial_usuario: Optional[str] = None) -> None:
        self.ruta_modelo = ruta_modelo or None
        # Modelos auxiliares hechos por el usuario (si no, el programa crea sus copias)
        self.ruta_articulado_usuario = ruta_articulado_usuario or None
        self.ruta_axial_usuario = ruta_axial_usuario or None
        self.config = config
        self.combo_envolvente = combo_envolvente or None
        self.combo_servicio = combo_servicio or None
        self.casos_asignados = casos_asignados or None
        self.envolvente_propia = bool(envolvente_propia)
        self.ruta_cache = ruta_cache
        self.casos_columnas = casos_columnas or None
        self.usar_articulado_vg = bool(usar_articulado_vg)
        self.usar_corregido_axiales = bool(usar_corregido_axiales)
        self.metodo_gravedad = metodo_gravedad
        self.factor_axial_columnas = float(factor_axial_columnas)
        self.factor_axial_muros = float(factor_axial_muros)
        self.reacciones_muros = False           # modelo para la cimentación: reacciones por nudo de los muros
    def disponible(self) -> bool:
        try:
            import comtypes.client  # noqa: F401
            return True
        except ImportError:
            return False

    def _conectar(self) -> Any:
        if not self.disponible():
            raise RuntimeError("Falta el paquete 'comtypes' para conectarse con ETABS (pip install comtypes).")
        from .oapi.conector import ConectorEtabs
        conector = ConectorEtabs(ruta_modelo=self.ruta_modelo)
        conector.conectar(intentar_abrir_si_falla=bool(self.ruta_modelo))
        if self.ruta_modelo and not conector.instancia_creada:
            # Nunca se cambia el modelo de la sesión del usuario (podría tener cambios sin guardar)
            abierto = ""
            try:
                abierto = str(conector.sap_model.GetModelFilename(True))
            except Exception:
                pass
            if os.path.normcase(os.path.abspath(abierto)) != os.path.normcase(os.path.abspath(self.ruta_modelo)):
                conector.desconectar()
                raise RuntimeError(f"ETABS tiene abierto '{abierto or 'otro modelo'}'. Abra '{self.ruta_modelo}' en ETABS "
                                   "o deje la ruta vacía para importar el modelo abierto.")
        return conector

    def modelo_abierto(self, preferido: Optional[str] = None) -> Optional[str]:
        """Archivo del modelo abierto en ETABS (None si no hay uno accesible). Con varios ETABS abiertos, el de
        ``preferido`` si alguno lo tiene."""
        from .oapi.conector import ConectorEtabs
        conector = ConectorEtabs(ruta_modelo=preferido)
        try:
            conector.conectar(intentar_abrir_si_falla=False)
            return str(conector.sap_model.GetModelFilename(True)) or None
        except Exception:
            return None
        finally:
            conector.desconectar()

    def leer_casos(self) -> Dict[str, Any]:
        """Casos y combinaciones del modelo con el uso sugerido (envolvente de diseño / servicio)."""
        from .oapi.casos_memoria import sugerir_casos_asignados
        from .oapi.extractor_completo import ExtractorEtabsCompleto, sugerir_combos
        conector = self._conectar()
        try:
            meta, cargas = ExtractorEtabsCompleto(conector.sap_model).leer_casos()
        finally:
            conector.desconectar()
        env, serv = sugerir_combos(cargas)
        # Una combinación sin casos (creada y dejada vacía) da cero: se marca para no asignarla por error
        filas: List[Dict[str, Any]] = [{"nombre": c.nombre, "tipo": f"Combinación: {c.tipo}" + ("" if c.items else " (vacía)"), "es_combo": True}
                                       for c in cargas.combinaciones]
        filas += [{"nombre": c.nombre, "tipo": f"Caso ({c.tipo})", "es_combo": False} for c in cargas.casos]
        return {"archivo": meta.archivo, "programa": meta.version_programa, "analizado": meta.analizado,
                "casos": filas, "combo_envolvente": env, "combo_servicio": serv,
                "casos_asignados": sugerir_casos_asignados(cargas, env)}

    def _guardar_cache(self, modelo: Any) -> None:
        """Guarda la extracción para «Reabrir último modelo» sin hacer esperar la importación (en un edificio grande
        son ~25 MB y varios segundos). Se escribe a un temporal y se renombra: nunca queda un archivo a medias."""
        if not self.ruta_cache:
            return
        ruta = self.ruta_cache
        # Una importación seguida de otra: la escritura anterior termina primero (nunca dos sobre el mismo archivo)
        esperar_guardado(ruta)

        def escribir() -> None:
            tmp = f"{ruta}.{os.getpid()}.{threading.get_ident()}.tmp"
            try:
                os.makedirs(os.path.dirname(ruta), exist_ok=True)
                modelo.guardar(tmp)
                os.replace(tmp, ruta)
            except OSError:
                try:
                    os.remove(tmp)
                except OSError:
                    pass
        # No es daemon: si la app se cierra enseguida, el archivo se termina de escribir
        hilo = threading.Thread(target=escribir, name="guardar-ultimo-modelo")
        with _CANDADO_GUARDADOS:
            _GUARDADOS[os.path.normcase(os.path.abspath(ruta))] = hilo
        hilo.start()

    def _cargar_con_auxiliares(self) -> EdificioDTO:
        """Modelo base + copias auxiliares en una sesión aparte de ETABS; el .EDB del usuario solo se lee."""
        from .oapi.modelos_auxiliares import ConfigModelosAuxiliares, GestorModelosAuxiliaresEtabs
        # El archivo abierto se pregunta a ETABS: la línea de comandos del proceso puede ser otro modelo
        ruta = self.ruta_modelo or self.modelo_abierto()
        if not ruta:
            raise RuntimeError("Abra el modelo en ETABS o indique la ruta del .EDB para ejecutar los modelos auxiliares.")
        res = GestorModelosAuxiliaresEtabs(ruta, ConfigModelosAuxiliares(
            usar_articulado_vg=self.usar_articulado_vg, usar_corregido_axiales=self.usar_corregido_axiales,
            metodo_gravedad=self.metodo_gravedad, factor_axial_columnas=self.factor_axial_columnas,
            factor_axial_muros=self.factor_axial_muros, combo_envolvente=self.combo_envolvente,
            combo_servicio=self.combo_servicio, config_armado=self.config,
            casos_columnas=self.casos_columnas, casos_asignados=self.casos_asignados,
            envolvente_propia=self.envolvente_propia, ruta_articulado_usuario=self.ruta_articulado_usuario,
            ruta_axial_usuario=self.ruta_axial_usuario)).ejecutar()
        self._guardar_cache(res.modelo_integrado)
        return res.edificio_integrado

    def cargar(self) -> EdificioDTO:
        if self.usar_articulado_vg or self.usar_corregido_axiales:
            return self._cargar_con_auxiliares()
        from .oapi.conversor_edificio import ConversorEdificio
        from .oapi.extractor_completo import ExtractorEtabsCompleto
        conector = self._conectar()
        try:
            modelo = ExtractorEtabsCompleto(conector.sap_model, extraer_fuerzas=True,
                                            combo_envolvente=self.combo_envolvente,
                                            combo_servicio=self.combo_servicio,
                                            casos_columnas=self.casos_columnas,
                                            casos_asignados=self.casos_asignados,
                                            envolvente_propia=self.envolvente_propia).extraer()
        finally:
            conector.desconectar()
        edificio = ConversorEdificio.convertir(modelo, config=self.config, reacciones_muros=self.reacciones_muros)
        self._guardar_cache(modelo)     # en segundo plano, después de lo que la app espera
        return edificio


class FuenteEtabsJSON:
    """Modelo de ETABS guardado como JSON (contrato ``ModeloEtabs``); no requiere ETABS."""

    nombre = "etabs_json"

    def __init__(self, ruta: Optional[str] = None, config: Optional[ConfiguracionArmado] = None) -> None:
        self.ruta = ruta or RUTA_ULTIMO_MODELO
        self.config = config

    def disponible(self) -> bool:
        esperar_guardado(self.ruta)
        return os.path.isfile(self.ruta)

    def cargar(self) -> EdificioDTO:
        from .oapi.conversor_edificio import ConversorEdificio
        from .oapi.modelo import ModeloEtabs
        esperar_guardado(self.ruta)     # la importación recién hecha puede estar escribiéndolo todavía
        if not self.disponible():
            raise FileNotFoundError(f"No existe el modelo guardado '{self.ruta}'.")
        return ConversorEdificio.convertir(ModeloEtabs.cargar(self.ruta), config=self.config)


FUENTES: Dict[str, type] = {"demo": FuenteDemo, "etabs": FuenteEtabs, "etabs_json": FuenteEtabsJSON}


def obtener_fuente(nombre: str, config: Optional[ConfiguracionArmado] = None, ruta: Optional[str] = None,
                   combo_envolvente: Optional[str] = None, combo_servicio: Optional[str] = None,
                   casos_columnas: Optional[Dict[str, str]] = None, usar_articulado_vg: bool = False,
                   usar_corregido_axiales: bool = False, metodo_gravedad: str = "modificadores_ea",
                   factor_axial_columnas: float = 100.0, factor_axial_muros: float = 100.0,
                   casos_asignados: Optional[Dict[str, List[str]]] = None,
                   envolvente_propia: bool = False, ruta_articulado_usuario: Optional[str] = None,
                   ruta_axial_usuario: Optional[str] = None) -> FuenteModelo:
    if nombre == "demo":
        return FuenteDemo(config)
    if nombre == "etabs":
        if ruta and ruta.lower().endswith(".json"):
            return FuenteEtabsJSON(ruta, config)
        return FuenteEtabs(ruta_modelo=ruta, config=config, combo_envolvente=combo_envolvente, casos_asignados=casos_asignados,
                           envolvente_propia=envolvente_propia,
                           combo_servicio=combo_servicio, casos_columnas=casos_columnas,
                           usar_articulado_vg=usar_articulado_vg, usar_corregido_axiales=usar_corregido_axiales,
                           metodo_gravedad=metodo_gravedad, factor_axial_columnas=factor_axial_columnas,
                           factor_axial_muros=factor_axial_muros, ruta_articulado_usuario=ruta_articulado_usuario,
                           ruta_axial_usuario=ruta_axial_usuario)
    if nombre == "etabs_json":
        return FuenteEtabsJSON(ruta, config)
    raise ValueError(f"Fuente de modelo desconocida: '{nombre}'. Opciones: {list(FUENTES)}")
