"""Procesos de trabajo para los cálculos pesados (diseño de columnas por lotes).

El servidor IPC habla con la app por stdout: los procesos hijos redirigen su stdout a stderr para que ningún
``print`` del motor corrompa ese canal. El grupo de procesos se crea al primer uso y se reutiliza (arrancar
intérpretes en Windows cuesta ~1 s), y se cierra solo tras ``ESPERA_CIERRE_S`` sin uso para devolver su memoria.
``STRUCTURAL_PROCESOS=1`` lo desactiva y todo corre en serie.
"""
from __future__ import annotations

import atexit
import multiprocessing
import os
import sys
import threading
from concurrent.futures import ProcessPoolExecutor
from contextlib import contextmanager
from typing import Iterator, Optional

# Sin uso durante este tiempo, los procesos se cierran (el siguiente diseño los vuelve a abrir en ~1 s)
ESPERA_CIERRE_S = 600.0

_POOL: Optional[ProcessPoolExecutor] = None
_N_POOL = 0
_EN_USO = 0
_TEMPORIZADOR: Optional[threading.Timer] = None
_CANDADO = threading.RLock()


def _terminar_con_el_motor() -> None:
    motor = multiprocessing.parent_process()
    if motor is not None:
        motor.join()
        os._exit(0)


def _iniciar_trabajador() -> None:
    sys.stdout = sys.stderr
    # Al cerrar la app el motor se corta sin pasar por ``cerrar``: cada proceso vigila al motor y termina con él
    threading.Thread(target=_terminar_con_el_motor, daemon=True).start()


def procesos_disponibles() -> int:
    """Procesos de trabajo a usar: los núcleos menos uno (la app sigue respondiendo), como máximo 8."""
    pedido = os.environ.get("STRUCTURAL_PROCESOS")
    if pedido:
        try:
            return max(1, int(pedido))
        except ValueError:
            pass
    return max(1, min((os.cpu_count() or 1) - 1, 8))


def abierto(n: int) -> bool:
    """El grupo de n procesos ya está abierto: usarlo no cuesta el arranque (~1 s en Windows)."""
    with _CANDADO:
        return _POOL is not None and _N_POOL == n


def grupo_procesos(n: int) -> ProcessPoolExecutor:
    global _POOL, _N_POOL
    with _CANDADO:
        if _POOL is None or _N_POOL != n:
            _cerrar_sin_candado()
            # Un hilo de numpy por proceso: sus matrices son chicas y cada hilo reserva memoria (3.4 GB entre 8 procesos)
            os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
            _POOL, _N_POOL = ProcessPoolExecutor(max_workers=n, initializer=_iniciar_trabajador), n
        return _POOL


def precalentar() -> None:
    """Abre los procesos en segundo plano (al cargar un modelo): el primer «Diseñar todo» no espera su arranque."""
    n = procesos_disponibles()
    if n < 2 or abierto(n):
        return

    def abrir() -> None:
        try:
            with en_uso(n) as pool:
                pool.submit(abs, 0).result()
        except Exception:   # noqa: BLE001 — sin procesos: el diseño los intenta abrir y, si no puede, va en serie
            cerrar()
    threading.Thread(target=abrir, daemon=True).start()


@contextmanager
def en_uso(n: int) -> Iterator[ProcessPoolExecutor]:
    """Grupo de procesos para un trabajo; al terminar el último, se programa su cierre por inactividad."""
    global _EN_USO, _TEMPORIZADOR
    with _CANDADO:
        if _TEMPORIZADOR is not None:
            _TEMPORIZADOR.cancel()
            _TEMPORIZADOR = None
        pool = grupo_procesos(n)
        _EN_USO += 1
    try:
        yield pool
    finally:
        with _CANDADO:
            _EN_USO -= 1
            if _EN_USO == 0 and _POOL is not None:
                _TEMPORIZADOR = threading.Timer(ESPERA_CIERRE_S, _cerrar_si_inactivo)
                _TEMPORIZADOR.daemon = True
                _TEMPORIZADOR.start()


def _cerrar_si_inactivo() -> None:
    with _CANDADO:
        if _EN_USO == 0:
            _cerrar_sin_candado()


def _cerrar_sin_candado() -> None:
    global _POOL
    if _POOL is not None:
        _POOL.shutdown(wait=False, cancel_futures=True)
        _POOL = None


def cerrar() -> None:
    """Termina los procesos (al salir, si el grupo quedó roto o tras la inactividad)."""
    global _TEMPORIZADOR
    with _CANDADO:
        if _TEMPORIZADOR is not None:
            _TEMPORIZADOR.cancel()
            _TEMPORIZADOR = None
        _cerrar_sin_candado()


atexit.register(cerrar)
