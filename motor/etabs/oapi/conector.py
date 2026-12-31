# -*- coding: utf-8 -*-
"""
Módulo de Conexión a CSI ETABS (vía COM OAPI).

Soporta:
1. Conectar a una instancia de ETABS actualmente abierta en la máquina (vía Helper.GetObject / Running Object Table).
2. Conectar a la instancia abierta detectando el proceso activo en Windows y su modelo.
3. Iniciar una nueva instancia o abrir un archivo .EDB específico si se requiere.
4. Gestión segura de unidades (garantizando Tonf, m, °C = Unit 12) y restauración de estado.
"""

from __future__ import annotations

import os
import time
import subprocess
from typing import Any, List, Optional


class ConectorEtabs:
    """Gestiona la conexión OAPI con CSI ETABS de forma robusta."""

    PROGID = "CSI.ETABS.API.ETABSObject"
    RUTA_EXE_DEFAULT = r"C:\Program Files\Computers and Structures\ETABS 20\ETABS.exe"

    def __init__(self, ruta_modelo: Optional[str] = None, ruta_exe: Optional[str] = None):
        self.ruta_modelo = os.path.abspath(ruta_modelo) if ruta_modelo else None
        self.ruta_exe = ruta_exe or self._detectar_ruta_exe()
        self.etabs_object: Any = None
        self.sap_model: Any = None
        self.unidades_originales: Optional[int] = None
        self.instancia_creada: bool = False

    @classmethod
    def _detectar_ruta_exe(cls) -> str:
        """Busca el ejecutable de ETABS instalado en la máquina."""
        candidatos = [
            cls.RUTA_EXE_DEFAULT,
            r"C:\Program Files\Computers and Structures\ETABS 21\ETABS.exe",
            r"C:\Program Files\Computers and Structures\ETABS 19\ETABS.exe",
            r"C:\Program Files\Computers and Structures\ETABS 18\ETABS.exe",
        ]
        for c in candidatos:
            if os.path.exists(c):
                return c
        return cls.RUTA_EXE_DEFAULT

    @classmethod
    def detectar_modelo_abierto_en_windows(cls) -> Optional[str]:
        """
        Inspecciona los procesos ETABS activos en el sistema operativo
        para extraer la ruta del archivo .EDB que tiene abierto.
        """
        try:
            cmd = 'Get-CimInstance Win32_Process -Filter "Name like \'%ETABS%\'" | Select-Object -ExpandProperty CommandLine'
            res = subprocess.run(["powershell", "-NoProfile", "-Command", cmd], capture_output=True, text=True, timeout=5)
            lineas = res.stdout.strip().splitlines()
            for l in lineas:
                # Buscar patrón con .edb
                partes = l.split('"')
                for p in partes:
                    p = p.strip()
                    if p.lower().endswith(".edb") and os.path.exists(p):
                        return os.path.abspath(p)
                # O sin comillas
                for token in l.split():
                    token = token.strip().strip('"').strip("'")
                    if token.lower().endswith(".edb") and os.path.exists(token):
                        return os.path.abspath(token)
        except Exception:
            pass
        return None

    def conectar(self, intentar_abrir_si_falla: bool = True) -> Any:
        """
        Se conecta a ETABS. Retorna el objeto SapModel.
        
        1. Intenta conectarse a la instancia activa en el ROT mediante ETABSv1.Helper.
        2. Si falla y se detectó un modelo abierto (o se pasó uno), inicia instancia API
           para acceder al modelo de manera garantizada.
        """
        print("[*] Intentando conectar con CSI ETABS OAPI...")

        # Inicializar COM Helper
        helper = None
        try:
            import comtypes.client
            helper = comtypes.client.CreateObject("ETABSv1.Helper")
            import comtypes.gen.ETABSv1 as E
            helper = helper.QueryInterface(E.cHelper)
        except Exception as e:
            print(f"    [!] Advertencia al inicializar ETABSv1.Helper con comtypes: {e}")

        # Con varios ETABS abiertos, el que tiene el modelo pedido (GetObject entrega cualquiera de ellos)
        if helper is not None and self.ruta_modelo:
            obj = self._instancia_con(helper, self.ruta_modelo)
            if obj is not None:
                self.etabs_object, self.sap_model, self.instancia_creada = obj, obj.SapModel, False
                self._configurar_unidades()
                return self.sap_model

        # Intentar obtener objeto activo del ROT
        if helper is not None:
            try:
                obj = helper.GetObject(self.PROGID)
                if obj is not None and getattr(obj, "SapModel", None) is not None:
                    self.etabs_object = obj
                    self.sap_model = obj.SapModel
                    self.instancia_creada = False
                    print(f"    [+] ¡Conexión exitosa a instancia activa de ETABS!")
                    self._configurar_unidades()
                    return self.sap_model
            except Exception as e:
                print(f"    [i] No se pudo enganchar vía helper.GetObject: {e}")

        # Intentar comtypes GetActiveObject
        try:
            import comtypes.client
            obj = comtypes.client.GetActiveObject(self.PROGID)
            if obj is not None and getattr(obj, "SapModel", None) is not None:
                self.etabs_object = obj
                self.sap_model = obj.SapModel
                self.instancia_creada = False
                print(f"    [+] ¡Conexión exitosa a ETABS vía GetActiveObject!")
                self._configurar_unidades()
                return self.sap_model
        except Exception:
            pass

        # Si no se pudo enganchar directamente a la instancia viva en el ROT:
        if not intentar_abrir_si_falla:
            raise RuntimeError("No se encontró ninguna instancia activa de ETABS accesible vía COM ROT.")

        # Buscar el archivo de modelo abierto
        modelo_a_abrir = self.ruta_modelo
        if not modelo_a_abrir:
            modelo_a_abrir = self.detectar_modelo_abierto_en_windows()

        if not modelo_a_abrir:
            raise RuntimeError(
                "ETABS está en ejecución pero no fue posible vincularse al objeto COM activo, "
                "y no se detectó la ruta del archivo .EDB abierto. Por favor especifique la ruta del archivo."
            )

        print(f"    [+] Modelo detectado en el sistema: '{modelo_a_abrir}'")
        print(f"    [*] Inicializando enlace API con ETABS para acceso directo al modelo...")

        if helper is None:
            raise RuntimeError("No fue posible instanciar ETABSv1.Helper.")

        if not os.path.exists(self.ruta_exe):
            raise FileNotFoundError(f"No se encontró el ejecutable de ETABS en '{self.ruta_exe}'")

        # Crear objeto ETABS
        t0 = time.time()
        self.etabs_object = helper.CreateObject(self.ruta_exe)
        self.etabs_object.ApplicationStart()
        self.sap_model = self.etabs_object.SapModel
        self.instancia_creada = True

        print(f"    [*] Abriendo archivo de modelo en la sesión API...")
        ret = self.sap_model.File.OpenFile(modelo_a_abrir)
        if ret != 0:
            raise RuntimeError(f"Error al abrir el modelo '{modelo_a_abrir}' en ETABS (ret={ret})")

        print(f"    [+] Modelo cargado exitosamente en {time.time() - t0:.1f} s.")
        self._configurar_unidades()
        return self.sap_model

    @staticmethod
    def pids_abiertos() -> List[int]:
        """Procesos de ETABS en ejecución."""
        try:
            r = subprocess.run(["tasklist", "/FI", "IMAGENAME eq ETABS.exe", "/FO", "CSV", "/NH"], capture_output=True, text=True, timeout=10)
        except Exception:
            return []
        return [int(p[1].strip('"')) for l in r.stdout.splitlines() if len(p := l.split('","')) > 1 and p[1].strip('"').isdigit()]

    @classmethod
    def _instancia_con(cls, helper: Any, ruta: str) -> Any:
        """La instancia abierta cuyo modelo es ``ruta``; None si hay una sola o ninguna lo tiene."""
        pids = cls.pids_abiertos()
        if len(pids) < 2:
            return None
        for pid in pids:
            try:
                obj = helper.GetObjectProcess(cls.PROGID, pid)
                if obj is not None and os.path.normcase(os.path.abspath(str(obj.SapModel.GetModelFilename(True)))) == os.path.normcase(os.path.abspath(ruta)):
                    return obj
            except Exception:
                continue
        return None

    def _configurar_unidades(self) -> None:
        """Configura unidades estándar de trabajo: 12 = Tonf_m_C."""
        if self.sap_model is not None:
            try:
                self.unidades_originales = self.sap_model.GetPresentUnits()
                # 12 = Tonf, m, C
                self.sap_model.SetPresentUnits(12)
                print(f"    [+] Unidades configuradas a Tonf-m-°C (código 12).")
            except Exception as e:
                print(f"    [!] Advertencia al configurar unidades: {e}")

    def desconectar(self, cerrar_si_creada: bool = False) -> None:
        """Restaura unidades y libera referencias COM."""
        if self.sap_model is not None:
            try:
                if self.unidades_originales is not None:
                    self.sap_model.SetPresentUnits(self.unidades_originales)
            except Exception:
                pass

        if self.instancia_creada and cerrar_si_creada and self.etabs_object is not None:
            try:
                print("    [*] Cerrando instancia API de ETABS...")
                self.etabs_object.ApplicationExit(False)
            except Exception:
                pass

        self.sap_model = None
        self.etabs_object = None
        print("    [+] Sesión con ETABS finalizada.")
