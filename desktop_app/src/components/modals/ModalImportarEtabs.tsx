import { useEffect, useState } from "react";
import { backend } from "../../api/backend";
import { useBeamStore } from "../../store/useBeamStore";
import { escritorio } from "../../store/vistaPanel";
import { FUNCIONES } from "../../lib/funciones";
import type { CasosEtabs, ClaveCaso } from "../../types/beamDTO";
import { VentanaModal } from "./VentanaModal";

// La envolvente de diseño la arma siempre el programa (E.060, sismo con + y con −) con lo asignado aquí:
// cada uso admite casos de carga o combinaciones de ETABS.
// El servicio (Vg) es CM + CV: no se asigna aparte.
type Uso = "CM" | "CV" | "SX DISEÑO" | "SY DISEÑO" | "Sismo Vertical" | "No se usa";
const USOS: Uso[] = ["CM", "CV", "SX DISEÑO", "SY DISEÑO", "Sismo Vertical", "No se usa"];
/** Todos admiten varias filas: CM y CV se suman; el sismo se envuelve. */
const USO_CASO: Partial<Record<Uso, ClaveCaso>> = { CM: "CM", CV: "CV", "SX DISEÑO": "SX", "SY DISEÑO": "SY", "Sismo Vertical": "SZ" };
const USOS_CASO = Object.keys(USO_CASO) as Uso[];
type Fila = { caso: string; tipo: string; uso: Uso };

const filasDe = (c: CasosEtabs): Fila[] => c.casos.map((q) => ({
  caso: q.nombre, tipo: q.tipo,
  uso: USOS_CASO.find((u) => c.casos_asignados?.[USO_CASO[u]!]?.includes(q.nombre)) ?? "No se usa",
}));

/** Lo último que se asignó en cada modelo, por nombre de archivo. */
interface AsignacionGuardada { env: string | null; serv: string | null; casos: Partial<Record<ClaveCaso, string[]>>; propia: boolean }
const claveAsignacion = (archivo: string) => `sb-casos:${archivo}`;
const leerAsignacion = (archivo: string): AsignacionGuardada | null => {
  try { return JSON.parse(localStorage.getItem(claveAsignacion(archivo)) ?? "null") as AsignacionGuardada | null; } catch { return null; }
};

export function ModalImportarEtabs() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const cargarModelo = useBeamStore((s) => s.cargarModelo);
  const modo = useBeamStore((s) => s.modo);
  const ocupado = useBeamStore((s) => s.ocupado);
  // Por defecto, solo el modelo original (Luis, 2026-12-21): los auxiliares corren copias en ETABS y tardan. Con ellos,
  // Vg isostático del modelo articulado para el cortante por capacidad (E.060 21.4.3 y 21.5.4.1) y gravedad sin
  // acortamiento axial; la opción sigue disponible
  const [auxiliares, setAuxiliares] = useState(false);
  // Modelos auxiliares: los crea el programa o los indica el usuario (sus copias ya corregidas)
  const [propios, setPropios] = useState(false);
  const [rutaArt, setRutaArt] = useState("");
  const [rutaAx, setRutaAx] = useState("");
  const [articulado, setArticulado] = useState(true);
  const [gravitatorio, setGravitatorio] = useState(true);
  const [metodoGravedad, setMetodoGravedad] = useState<"modificadores_ea" | "apoyos_z">("modificadores_ea");
  const [factorCol, setFactorCol] = useState("100");
  const [factorMuros, setFactorMuros] = useState("100");
  const [casos, setCasos] = useState<Fila[]>([]);
  const [conexion, setConexion] = useState<{ archivo: string; analizado: boolean } | null>(null);
  const [leyendo, setLeyendo] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [recordada, setRecordada] = useState(false);

  /** Se conecta con la instancia de ETABS abierta y lee sus casos de carga y combinaciones. */
  const detectar = async () => {
    if (modo !== "electron") {
      setAviso("La conexión con ETABS requiere la app de escritorio. En el navegador se muestra el último modelo exportado (solo geometría y fuerzas).");
      return;
    }
    setLeyendo(true);
    setAviso(null);
    try {
      const c = await backend.etabsCasos();
      const previa = leerAsignacion(c.archivo);
      setConexion({ archivo: c.archivo, analizado: c.analizado });
      setRecordada(!!previa);
      setCasos(filasDe(previa ? { ...c, casos_asignados: previa.casos } : c));
      if (!c.analizado) setAviso("El modelo no está analizado (candado abierto): se importará la geometría sin fuerzas internas.");
    } catch (e) {
      setConexion(null);
      setCasos([]);
      setAviso(e instanceof Error ? e.message : String(e));
    } finally {
      setLeyendo(false);
    }
  };

  useEffect(() => { void detectar(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setUso = (i: number, uso: Uso) => setCasos(casos.map((q, k) => (k === i ? { ...q, uso } : q)));

  /** Elige el .EDB de un modelo auxiliar y lo valida (existe, es .EDB y no es el modelo original). */
  const elegirModelo = async (nombre: string, poner: (r: string) => void) => {
    const r = await backend.elegirArchivo({ nombre: "Modelo de ETABS", extensiones: ["EDB", "edb"] });
    if (!r) return;
    const v = await backend.validarModeloAuxiliar(r, conexion?.archivo ?? null, nombre);
    if (v.ok) { poner(v.ruta); setAviso(null); } else setAviso(v.mensaje);
  };
  const campoModelo = (ruta: string, nombre: string, poner: (r: string) => void) => (
    <div className="ml-5 flex items-center gap-1">
      <input className="sb-input h-[19px] flex-1 px-1 text-[10.5px]" value={ruta} placeholder="Copia del modelo con esta corrección (.EDB)"
             onChange={(e) => poner(e.target.value)} title={ruta} />
      <button type="button" className="sb-btn h-[19px] px-2 text-[10.5px]" onClick={() => void elegirModelo(nombre, poner)}>Examinar…</button>
    </div>
  );

  const sinAsignar = USOS_CASO.filter((u) => u !== "Sismo Vertical" && !casos.some((q) => q.uso === u));

  const importar = async () => {
    setAviso(null);
    // Sin combinación de servicio: el motor usa Vg = CM + CV
    const serv = null;
    if (modo === "electron" && casos.length && conexion?.analizado && sinAsignar.length) {
      setAviso(`Falta definir: ${sinAsignar.join(", ")}.`);
      return;
    }
    const nombres = (u: Uso) => casos.filter((q) => q.uso === u).map((q) => q.caso);
    const casos_asignados = { CM: nombres("CM"), CV: nombres("CV"), SX: nombres("SX DISEÑO"), SY: nombres("SY DISEÑO"), SZ: nombres("Sismo Vertical") };
    const fCol = parseFloat(factorCol), fMuros = parseFloat(factorMuros);
    if (auxiliares && propios && ((articulado && !rutaArt) || (gravitatorio && !rutaAx))) {
      setAviso("Indique el archivo de cada modelo auxiliar marcado.");
      return;
    }
    if (auxiliares && !propios && gravitatorio && metodoGravedad === "modificadores_ea" && !(fCol > 0 && fMuros > 0)) {
      setAviso("Los factores de rigidez axial deben ser mayores que cero.");
      return;
    }
    if (conexion && casos.length) {
      const guardada: AsignacionGuardada = { env: null, serv, casos: casos_asignados, propia: true };
      try { localStorage.setItem(claveAsignacion(conexion.archivo), JSON.stringify(guardada)); } catch { /* sin almacenamiento: solo esta sesión */ }
    }
    const ok = await cargarModelo("etabs", {
      combo_envolvente: null, combo_servicio: serv,
      usar_articulado_vg: auxiliares && articulado, usar_corregido_axiales: auxiliares && gravitatorio,
      metodo_gravedad: metodoGravedad, factor_axial_columnas: fCol || 100, factor_axial_muros: fMuros || 100,
      ruta_articulado_usuario: auxiliares && propios && articulado ? rutaArt : null,
      ruta_axial_usuario: auxiliares && propios && gravitatorio ? rutaAx : null,
      ...(casos.length ? { casos_asignados, envolvente_propia: true } : {}),
    });
    // Recién importado: planta a la izquierda y 3D a la derecha; se revisan los parámetros de diseño antes de diseñar
    // (primero, si las hay, las columnas y vigas que quedaron sin sus medidas)
    if (ok) {
      escritorio.reiniciar();
      const s = useBeamStore.getState();
      const info = s.edificio?.info;
      s.abrirModal(info?.columnas_sin_medidas?.length || info?.vigas_sin_medidas?.length ? "columnas_sin_medidas" : "armado");
    }
    else setAviso(useBeamStore.getState().error ?? "No se pudo importar el modelo.");
  };

  return (
    <VentanaModal titulo="Importar de ETABS" ancho={470} onCerrar={cerrar}
                  pie={<><div className="flex-1" />
                    <button type="button" className="sb-btn sb-btn-primary w-[80px]" disabled={ocupado || leyendo} onClick={() => void importar()}>Importar</button>
                    <button type="button" className="sb-btn w-[66px]" onClick={cerrar}>Cerrar</button></>}>
      <div className="px-3 pt-2 text-[11px]">
        <div className="mb-1 text-[var(--sb-text-dim)]">1. Modelo de ETABS</div>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className={conexion ? "font-semibold text-[var(--sb-brand)]" : "text-[var(--sb-text-dim)]"}>
              {leyendo ? "Conectando con ETABS…" : conexion ? "Conectado a instancia activa de ETABS" : "Sin conexión con ETABS"}
            </div>
            {conexion && !leyendo && (
              <div className="truncate text-[10.5px] text-[var(--sb-text-dim)]" title={conexion.archivo}>{conexion.archivo}</div>
            )}
            {conexion && !leyendo && (!conexion.analizado || recordada) && (
              <div className="text-[10.5px] text-[var(--sb-text-dim)]">
                {[conexion.analizado ? "" : "Sin analizar", recordada ? "Asignación recordada" : ""].filter(Boolean).join(" · ")}
              </div>
            )}
          </div>
          <button type="button" className="shrink-0 text-[10px] text-[var(--sb-cut)] hover:underline disabled:opacity-50" disabled={leyendo}
                  onClick={() => void detectar()}>{conexion ? "Reconectar" : "Conectar"}</button>
        </div>

        {/* Modelos auxiliares (src/lib/funciones.ts) */}
        {FUNCIONES.modelosAuxiliares && (<>
        <div className="mb-1 mt-4 text-[var(--sb-text-dim)]">2. Modelos de análisis</div>
        <label className="flex items-center gap-1.5"><input type="radio" className="sb-check" checked={!auxiliares} onChange={() => setAuxiliares(false)} /> Solo el modelo original</label>
        <label className="mt-1.5 flex items-center gap-1.5"><input type="radio" className="sb-check" checked={auxiliares} onChange={() => setAuxiliares(true)} /> Con modelos auxiliares</label>
        {auxiliares && (
          <div className="ml-5 mt-1 flex flex-col gap-1">
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1"><input type="radio" className="sb-check" name="origen_aux" checked={!propios} onChange={() => setPropios(false)} /> Los crea el programa</label>
              <label className="flex items-center gap-1"><input type="radio" className="sb-check" name="origen_aux" checked={propios} onChange={() => setPropios(true)} /> Indicar mis modelos</label>
            </div>
            <label className="flex items-center gap-1.5"><input type="checkbox" className="sb-check" checked={articulado} onChange={(e) => setArticulado(e.target.checked)} />
              Usar modelo articulado para cortante isostático (Vg)</label>
            {propios && articulado && campoModelo(rutaArt, "modelo articulado", setRutaArt)}
            <label className="flex items-center gap-1.5"><input type="checkbox" className="sb-check" checked={gravitatorio} onChange={(e) => setGravitatorio(e.target.checked)} />
              Usar modelo gravitatorio corregido de axiales</label>
            {propios && gravitatorio && campoModelo(rutaAx, "modelo corregido de axiales", setRutaAx)}
            {!propios && gravitatorio && (
              <div className="ml-5 flex flex-col gap-1 text-[10.5px] text-[var(--sb-text-dim)]">
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1"><input type="radio" className="sb-check" name="metodo_gravedad"
                    checked={metodoGravedad === "modificadores_ea"} onChange={() => setMetodoGravedad("modificadores_ea")} /> Rigidización axial (EA × factor)</label>
                  <label className="flex items-center gap-1"><input type="radio" className="sb-check" name="metodo_gravedad"
                    checked={metodoGravedad === "apoyos_z"} onChange={() => setMetodoGravedad("apoyos_z")} /> Apoyos fijos en Z en entrepisos</label>
                </div>
                {metodoGravedad === "modificadores_ea" && (
                  <div className="ml-2 flex items-center gap-3">
                    <label className="flex items-center gap-1">Factor columnas:
                      <input type="number" min={1} step="any" className="sb-input h-[19px] w-[54px] px-1 text-right" value={factorCol} onChange={(e) => setFactorCol(e.target.value)} /> ×</label>
                    <label className="flex items-center gap-1">Placas / muros:
                      <input type="number" min={1} step="any" className="sb-input h-[19px] w-[54px] px-1 text-right" value={factorMuros} onChange={(e) => setFactorMuros(e.target.value)} /> ×</label>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        </>)}

        <div className="mb-1 mt-4 text-[var(--sb-text-dim)]">{FUNCIONES.modelosAuxiliares ? 3 : 2}. Uso de cada caso o combinación de carga</div>
        <div className="sb-scroll h-[260px] overflow-y-auto border border-[var(--sb-border)]">
          <table className="w-full border-collapse text-[11px]">
            {/* z-10: las filas tenues (opacidad) no deben pintarse encima del encabezado al desplazar */}
            <thead className="sticky top-0 z-10 bg-[var(--sb-bg)]">
              <tr className="border-b border-[var(--sb-border)] text-left text-[var(--sb-text-dim)]">
                <th className="w-[44%] px-1.5 py-1 font-normal">Caso</th><th className="px-1.5 font-normal">Tipo</th><th className="w-[30%] px-1.5 font-normal">Uso</th>
              </tr>
            </thead>
            <tbody>
              {casos.map((c, i) => {
                // Lo que se usa va sombreado; lo que no, en gris tenue
                const usado = c.uso !== "No se usa";
                return (
                <tr key={c.caso} onMouseDown={() => setSel(i)}
                    className={`${sel === i ? "bg-[var(--sb-select-ui)]" : usado ? "bg-[color-mix(in_srgb,var(--sb-brand)_14%,transparent)]" : ""} ${usado ? "" : "text-[var(--sb-text-dim)] opacity-70"} h-[19.5px]`}>
                  <td className={`truncate px-1.5 ${usado ? "font-semibold" : ""}`}>{c.caso}</td>
                  <td className="truncate px-1.5">{c.tipo}</td>
                  <td className="px-1">
                    {sel === i ? (
                      <select className="sb-input h-[17px] w-full" value={c.uso} onChange={(e) => setUso(i, e.target.value as Uso)}>
                        {USOS.map((u) => <option key={u}>{u}</option>)}
                      </select>
                    ) : <span className={`px-0.5 ${usado ? "font-semibold text-[var(--sb-brand)]" : ""}`}>{c.uso}</span>}
                  </td>
                </tr>
                );
              })}
              {!casos.length && (
                <tr><td colSpan={3} className="px-1.5 py-2 text-[var(--sb-text-dim)]">
                  {leyendo ? "Leyendo casos y combinaciones…" : "Sin conexión con ETABS."}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
        {casos.length > 0 && sinAsignar.length > 0 && (
          <p className="mt-1 text-[10px] text-[var(--sb-label-orange)]">Falta definir: {sinAsignar.join(", ")}.</p>
        )}
        {auxiliares && gravitatorio && metodoGravedad === "apoyos_z" && (
          <p className="mt-1 text-[10px] text-[var(--sb-label-orange)]">Con apoyos fijos en Z las columnas usan las fuerzas del modelo base, porque con este método casi no reciben axial por gravedad.</p>
        )}
        {aviso && <p className="mt-2 rounded-[3px] border border-[var(--sb-label-orange)] px-2 py-1 text-[10.5px] text-[var(--sb-label-orange)]">{aviso}</p>}
      </div>
    </VentanaModal>
  );
}
