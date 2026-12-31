# -*- coding: utf-8 -*-
"""
Fachada / orquestador maestro del motor de vigas continuas.

Expone una única función pura de alto nivel, preparada para FastAPI o IPC (Electron):

    disenar_viga_continua(input_dto, config=None, generar_autocad=False) -> dict

Flujo: DTO (etabs/schemas) → VigaContinua → DetalladorContinuo → ExportadorJSON → [AutoCAD en vivo].
El motor analítico no importa librerías gráficas ni CAD: el generador de AutoCAD se importa de forma
diferida solo cuando ``generar_autocad=True``.
"""

from __future__ import annotations

import dataclasses
from typing import Any, Dict, List, Optional, Tuple, Union

from .core.suspension import CargaSuspension, disenar_suspension
from .core.viga_continua import VigaContinua
from .etabs.schemas import ConfiguracionArmado, EdificioDTO, VigaContinuaInputDTO, VigaEdificioDTO
from .export.json_exporter import ExportadorJSONVigaContinua

EntradaViga = Union[VigaContinuaInputDTO, Dict[str, Any]]


def _resolver_entrada(input_dto: EntradaViga, config: Optional[Union[ConfiguracionArmado, Dict[str, Any]]]
                      ) -> VigaContinuaInputDTO:
    """Acepta un DTO o un dict JSON y aplica (sin mutar la entrada) una configuración opcional."""
    dto = VigaContinuaInputDTO.from_dict(input_dto) if isinstance(input_dto, dict) else input_dto
    if config is None:
        return dto
    cfg = ConfiguracionArmado.from_dict(config) if isinstance(config, dict) else config
    return dataclasses.replace(dto, config=cfg)


def generar_plano_autocad(payload: Dict[str, Any], punto: Optional[Tuple[float, float, float]] = None,
                          escala_secciones: float = 1.0) -> Dict[str, Any]:
    """Dibuja el plano en el AutoCAD activo. Nunca lanza excepción: retorna el estado del intento."""
    try:
        from .cad.autocad_continuo_engine import GeneradorPlanoContinuoAutoCAD
    except ImportError as exc:
        return {"generado": False, "mensaje": f"win32com/pywin32 no disponible: {exc}"}
    try:
        gen = GeneradorPlanoContinuoAutoCAD(escala_secciones=escala_secciones, estilos=payload.get("estilos_cad"))
        estado = gen.dibujar_plano_continuo(payload, punto=punto)
        if not estado.get("generado"):
            return estado
        estado["mensaje"] = "Plano dibujado en AutoCAD."
        return estado
    except Exception as exc:  # AutoCAD cerrado, sin documento, etc.
        return {"generado": False, "mensaje": f"No se pudo dibujar en AutoCAD: {exc}"}


def generar_dxf_viga(payload: Dict[str, Any], escala_secciones: float = 1.0) -> Dict[str, Any]:
    """Plano de la viga como texto .dxf (sin AutoCAD), para guardarlo en disco. Nunca lanza excepción."""
    try:
        from .cad.autocad_continuo_engine import GeneradorPlanoContinuoAutoCAD
        gen = GeneradorPlanoContinuoAutoCAD(escala_secciones=escala_secciones, estilos=payload.get("estilos_cad"))
        return {"generado": True, "contenido": gen.generar_dxf(payload).texto(), "mensaje": "Plano listo como .dxf."}
    except Exception as exc:
        return {"generado": False, "mensaje": f"No se pudo generar el DXF: {exc}"}


def generar_plano_vigas(payloads: List[Dict[str, Any]], punto: Optional[Tuple[float, float, float]] = None) -> Dict[str, Any]:
    """Varias vigas en el AutoCAD activo con un solo clic, apiladas hacia abajo. Nunca lanza excepción."""
    try:
        from .cad.autocad_continuo_engine import GeneradorPlanoContinuoAutoCAD
        gen = GeneradorPlanoContinuoAutoCAD(estilos=payloads[0].get("estilos_cad") if payloads else None)
        estado = gen.dibujar_planos_continuos(payloads, punto=punto)
        if estado.get("generado"):
            estado["mensaje"] = f"{len(payloads)} viga(s) dibujadas en AutoCAD."
        return estado
    except Exception as exc:
        return {"generado": False, "mensaje": f"No se pudo dibujar en AutoCAD: {exc}"}


def generar_dxf_vigas(payloads: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Varias vigas como texto .dxf, apiladas. Nunca lanza excepción."""
    try:
        from .cad.autocad_continuo_engine import GeneradorPlanoContinuoAutoCAD
        gen = GeneradorPlanoContinuoAutoCAD(estilos=payloads[0].get("estilos_cad") if payloads else None)
        return {"generado": True, "contenido": gen.generar_dxf_varias(payloads).texto(), "mensaje": f"{len(payloads)} viga(s) listas como .dxf."}
    except Exception as exc:
        return {"generado": False, "mensaje": f"No se pudo generar el DXF: {exc}"}


def leer_estilos_autocad(nombres_capas: List[str], estilo_texto: str = "") -> Dict[str, Any]:
    """Lee del dibujo activo de AutoCAD las capas indicadas (color, tipo de línea, grosor) y el estilo de texto."""
    try:
        import win32com.client
    except ImportError as exc:
        return {"leido": False, "mensaje": f"win32com/pywin32 no disponible: {exc}", "capas": []}
    try:
        doc = win32com.client.GetActiveObject("AutoCAD.Application").ActiveDocument
    except Exception as exc:
        return {"leido": False, "mensaje": f"No hay un dibujo abierto en AutoCAD: {exc}", "capas": []}
    capas: List[Dict[str, Any]] = []
    for nombre in nombres_capas:
        try:
            lay = doc.Layers.Item(nombre)
        except Exception:
            continue
        lw = int(getattr(lay, "Lineweight", -3))
        capas.append({"nombre": nombre, "color": int(lay.Color), "linetype": str(lay.Linetype),
                      "lineweight": round(lw / 100.0, 2) if lw >= 0 else None})
    texto: Dict[str, Any] = {}
    if estilo_texto:
        try:
            st = doc.TextStyles.Item(estilo_texto)
            texto = {"fuente": str(st.fontFile), "factor_ancho": float(st.Width)}
        except Exception:
            pass
    return {"leido": True, "mensaje": f"{len(capas)} capas leídas de {doc.Name}.", "capas": capas, "texto": texto}


def disenar_viga_continua(input_dto: EntradaViga,
                          config: Optional[Union[ConfiguracionArmado, Dict[str, Any]]] = None,
                          generar_autocad: bool = False,
                          punto_insercion: Optional[Tuple[float, float, float]] = None,
                          n_puntos_curva: int = 200,
                          incluir_detallado: bool = True,
                          armado_fijo: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """
    Diseña y detalla una viga continua completa y retorna el payload JSON para el frontend.

    Args:
        input_dto: ``VigaContinuaInputDTO`` o su representación dict/JSON.
        config: configuración de armado que reemplaza a la del DTO (opcional).
        generar_autocad: si True, dibuja el plano en el AutoCAD activo (pide un clic si no hay punto).
        punto_insercion: punto (x, y, z) para omitir el clic interactivo.
        n_puntos_curva: puntos por tramo de las curvas analíticas.
        incluir_detallado: incluye el resultado completo del detallador bajo la clave 'detallado'.
        armado_fijo: {"barras": [...], "prohibidas": [...]} del lápiz mágico: barras que el usuario fijó y zonas
            donde quitó un bastón o balancín; el resto del armado se diseña alrededor.

    Returns:
        dict serializable a JSON con geometría, curvas, despiece, estribos, secciones, resumen
        normativo y el estado de la generación del plano en 'autocad'.
    """
    dto = _resolver_entrada(input_dto, config)
    viga = VigaContinua(dto)
    resultado = viga.disenar(armado_fijo)
    exportador = ExportadorJSONVigaContinua(viga, resultado, n_puntos_curva=n_puntos_curva)
    payload = exportador.exportar_a_json(incluir_detallado=incluir_detallado)
    for render, tramo in zip(payload["tramos_render"], dto.tramos):   # Tabla 3 de la memoria de cálculo
        if tramo.casos:
            render["casos"], render["x_casos"], render["caso_sismo"] = tramo.casos, tramo.x, tramo.caso_sismo
    payload["autocad"] = (generar_plano_autocad(payload, punto=punto_insercion) if generar_autocad
                          else {"generado": False, "mensaje": "Generación de plano desactivada (generar_autocad=False)."})
    return payload


def _en_poligono(x: float, y: float, pol: List[List[float]]) -> bool:
    """Punto dentro de un polígono en planta (rayo horizontal)."""
    dentro = False
    for (x1, y1), (x2, y2) in zip(pol, pol[1:] + pol[:1]):
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            dentro = not dentro
    return dentro


def agregar_losas(payload: Dict[str, Any], edificio: EdificioDTO, viga: VigaEdificioDTO) -> None:
    """
    Espesor real de la losa a cada lado de cada tramo (m; 0 sin losa: viga de borde), para dibujar sus secciones en T o en
    L como se construyen: «losa_izq» y «losa_der» en cada sección transversal, mirando del inicio de la viga a su fin
    (izquierda = a la izquierda del sentido de avance en planta). Se mira a 15 cm de cada cara, al centro del tramo, en
    las losas del nivel de la viga (no en descansos ni rampas, que tienen cota propia). Sin losas en el nivel no se
    agrega nada: las secciones siguen con la losa representativa.
    """
    losas = [lo for lo in edificio.losas if lo.nivel == viga.nivel and not lo.z and len(lo.poligono) >= 3]
    largo = ((viga.x2 - viga.x1) ** 2 + (viga.y2 - viga.y1) ** 2) ** 0.5
    if not losas or largo < 1.0e-6:
        return
    ux, uy = (viga.x2 - viga.x1) / largo, (viga.y2 - viga.y1) / largo
    espesor = lambda lo: lo.h if lo.tipo == "aligerada" and lo.h > 0.0 else lo.espesor  # noqa: E731
    por_tramo: Dict[int, Tuple[float, float]] = {}
    for t in payload.get("tramos_render", []):
        s = 0.5 * (t["x_inicio"] + t["x_fin"])
        d = t["b_cm"] / 200.0 + 0.15
        lados = []
        for signo in (1.0, -1.0):                   # izquierda (+90° del avance), derecha
            px, py = viga.x1 + ux * s - signo * uy * d, viga.y1 + uy * s + signo * ux * d
            lados.append(max((espesor(lo) for lo in losas if _en_poligono(px, py, lo.poligono)), default=0.0))
        por_tramo[t["tramo_idx"]] = (round(lados[0], 3), round(lados[1], 3))
    for sec in payload.get("secciones_transversales", []):
        if sec["tramo_idx"] in por_tramo:
            sec["losa_izq"], sec["losa_der"] = por_tramo[sec["tramo_idx"]]


def cargas_suspension(edificio: EdificioDTO, viga: VigaEdificioDTO) -> List[CargaSuspension]:
    """
    Vigas del mismo nivel que se apoyan en esta (sus apoyos «viga» caen sobre su eje, dentro de un tramo): abscisa de sus
    caras a lo largo de esta viga (m, desde la cara exterior de su primer apoyo), su peralte y el |Vu| de la envolvente en
    la cara de encuentro, por la cara de esta viga a la que llega cada tramo. Las que llegan en la misma abscisa (una
    secundaria continua o dos enfrentadas) se juntan.
    """
    largo = ((viga.x2 - viga.x1) ** 2 + (viga.y2 - viga.y1) ** 2) ** 0.5
    if largo < 1.0e-6:
        return []
    ux, uy = (viga.x2 - viga.x1) / largo, (viga.y2 - viga.y1) / largo
    s_de = lambda x, y: (x - viga.x1) * ux + (y - viga.y1) * uy      # noqa: E731
    n_de = lambda x, y: -(x - viga.x1) * uy + (y - viga.y1) * ux     # noqa: E731
    holgura = viga.b / 200.0 + 0.15
    cargas: List[CargaSuspension] = []
    for o in edificio.vigas:
        if o.id_viga == viga.id_viga or o.nivel != viga.nivel:
            continue
        Lo = ((o.x2 - o.x1) ** 2 + (o.y2 - o.y1) ** 2) ** 0.5
        if Lo < 1.0e-6:
            continue
        vx, vy = (o.x2 - o.x1) / Lo, (o.y2 - o.y1) / Lo
        seno = abs(vx * uy - vy * ux)
        if seno < 0.5:
            continue
        x = 0.0
        dto = o.viga
        for k, a in enumerate(dto.apoyos):
            xc = x + a.dimension_paralela / 2.0
            x += a.dimension_paralela
            if a.tipo == "viga":
                px, py = o.x1 + vx * xc, o.y1 + vy * xc
                s = s_de(px, py)
                if abs(n_de(px, py)) <= holgura and 0.0 <= s <= largo:
                    for kt, cara_o in ((k - 1, "der"), (k, "izq")):        # tramo que llega por cada lado del apoyo
                        if not 0 <= kt < len(dto.tramos):
                            continue
                        t = dto.tramos[kt]
                        i = -1 if cara_o == "der" else 0
                        Vu = max(abs(t.Vmax[i]), abs(t.Vmin[i])) if t.Vmax else 0.0
                        paso = -0.5 if cara_o == "der" else 0.5            # un punto del tramo, junto al apoyo
                        lado = "izq" if n_de(o.x1 + vx * (xc + paso), o.y1 + vy * (xc + paso)) > 0 else "der"
                        ancho = t.b / 100.0 / seno
                        c = next((q for q in cargas if abs(0.5 * (q.x_inicio + q.x_fin) - s) < 0.05), None)
                        if c is None:
                            c = CargaSuspension(s - ancho / 2.0, s + ancho / 2.0, t.h)
                            cargas.append(c)
                        c.x_inicio, c.x_fin = min(c.x_inicio, s - ancho / 2.0), max(c.x_fin, s + ancho / 2.0)
                        c.hs = max(c.hs, t.h)
                        c.Vu_caras[lado] = max(c.Vu_caras.get(lado, 0.0), Vu)
                        if o.label not in c.nombres:
                            c.nombres.append(o.label)
            if k < len(dto.tramos):
                x += dto.tramos[k].L_n
    return sorted(cargas, key=lambda q: q.x_inicio)


def agregar_suspension(payload: Dict[str, Any], edificio: EdificioDTO, vigas: List[VigaEdificioDTO]) -> None:
    """
    Refuerzo de suspensión (E.060 11.5.8, motor/core/suspension.py) donde se apoyan otras vigas en esta: «suspensiones»
    del payload, con sus estribos adicionales a cada lado de la secundaria y su rótulo. En un grupo de pórticos típicos,
    la mayor de cada abscisa.
    """
    cargas: List[CargaSuspension] = []
    for v in vigas:
        for c in cargas_suspension(edificio, v):
            q = next((q for q in cargas if abs(q.x_inicio - c.x_inicio) < 0.05 and abs(q.x_fin - c.x_fin) < 0.05), None)
            if q is None:
                cargas.append(c)
                continue
            q.hs = max(q.hs, c.hs)
            for lado, Vu in c.Vu_caras.items():
                q.Vu_caras[lado] = max(q.Vu_caras.get(lado, 0.0), Vu)
    tramos, estribos = payload.get("tramos_render") or [], payload.get("estribos_render") or []
    salida: List[Dict[str, Any]] = []
    for c in cargas:
        k = next((t["tramo_idx"] for t in tramos if t["x_inicio"] + 1.0e-6 < c.x_inicio and c.x_fin < t["x_fin"] - 1.0e-6), None)
        e = next((q for q in estribos if q["tramo_idx"] == k), None)
        if k is None or e is None:
            continue    # cae sobre un apoyo de esta viga (columna o placa): no hay suspensión
        r = disenar_suspension(c, float(tramos[k]["h_cm"]), float(vigas[0].viga.tramos[k].fy), e["diametro"], k, e["y_inferior"], e["y_superior"])
        if r["n_por_lado"]:
            salida.append(r)
    payload["suspensiones"] = salida


def resumen_portico(dto: EntradaViga, config: ConfiguracionArmado) -> Dict[str, Any]:
    """Fila de «Diseñar todo» de un pórtico: aprobado, verificaciones que fallan y corridas (sin el detallado).

    Vive aquí, y no en el servidor IPC, para que los procesos de trabajo la importen sin cargar todo el servidor.
    """
    try:
        # Solo el diseño: la fila no usa las curvas ni la geometría que se exportan para dibujar
        r = VigaContinua(_resolver_entrada(dto, config)).disenar()
        rv = r["resumen_verificaciones"]
        return {"aprobado": r["aprobado"], "fallan": rv["fallan"], "total": rv["total"], "advertencias": len(r["advertencias"]),
                "corridas": {c: r["corridas"][c]["texto"] for c in ("sup", "inf")}}
    except Exception as exc:   # noqa: BLE001 — un pórtico con datos malos no detiene el resto
        return {"aprobado": False, "error": str(exc)}


def disenar_portico(dto: EntradaViga, config: ConfiguracionArmado, armado_fijo: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Payload completo de un pórtico en un proceso de trabajo, o {"error": causa}."""
    try:
        return disenar_viga_continua(dto, config=config, armado_fijo=armado_fijo)
    except Exception as exc:   # noqa: BLE001 — un pórtico con datos malos no detiene el resto
        return {"error": str(exc)}


def resumen_porticos(tareas: List[Tuple[EntradaViga, ConfiguracionArmado]]) -> List[Dict[str, Any]]:
    """Lote de un proceso de trabajo: los pórticos en serie."""
    return [resumen_portico(dto, cfg) for dto, cfg in tareas]
