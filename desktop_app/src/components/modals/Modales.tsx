import { LimiteError } from "../ui/LimiteError";
import { lazy, Suspense } from "react";
import { useBeamStore } from "../../store/useBeamStore";
import { IconoApp } from "../layout/TitleBar";
import { ModalArmadoConfig } from "./ModalArmadoConfig";
import { ModalSeccionesVigas } from "./ModalSeccionesVigas";
import { ModalCalculoCorte } from "./ModalCalculoCorte";
import { ModalExportarDxf } from "./ModalExportarDxf";
import { ModalDisenoFlexionCorte } from "./ModalDisenoFlexionCorte";
import { ModalImportarEtabs } from "./ModalImportarEtabs";
import { ModalPisosTipicos } from "./ModalPisosTipicos";
import { ModalElevaciones } from "./ModalElevaciones";
import { ModalColores, ModalFiltros } from "./ModalVista";
import { VentanaModal } from "./VentanaModal";

// La memoria de cálculo y las ventanas con fórmulas (KaTeX) se cargan aparte, la primera vez que se abren
const ModalReporteCalculo = lazy(() => import("./ModalReporteCalculo").then((m) => ({ default: m.ModalReporteCalculo })));
const ModalAyudaNorma = lazy(() => import("./ModalAyudaNorma").then((m) => ({ default: m.ModalAyudaNorma })));
const columnas = () => import("./ModalesColumnas");
const ModalConfigColumnas = lazy(() => columnas().then((m) => ({ default: m.ModalConfigColumnas })));
const ModalCuadroColumnas = lazy(() => columnas().then((m) => ({ default: m.ModalCuadroColumnas })));
const ModalMemoriaColumna = lazy(() => columnas().then((m) => ({ default: m.ModalMemoriaColumna })));
const ModalMemoriaSeccionColumna = lazy(() => import("./ModalMemoriaSeccionColumna").then((m) => ({ default: m.ModalMemoriaSeccionColumna })));
const ModalPisosColumnas = lazy(() => columnas().then((m) => ({ default: m.ModalPisosColumnas })));
const ModalSeccionesColumnas = lazy(() => columnas().then((m) => ({ default: m.ModalSeccionesColumnas })));
const cimentacion = () => import("./ModalesCimentacion");
const ModalSeccionesCimentacion = lazy(() => cimentacion().then((m) => ({ default: m.ModalSeccionesCimentacion })));
const ModalSueloCimentacion = lazy(() => cimentacion().then((m) => ({ default: m.ModalSueloCimentacion })));
const ModalDiscretizarMuros = lazy(() => cimentacion().then((m) => ({ default: m.ModalDiscretizarMuros })));
const ModalMemoriaZapata = lazy(() => import("./ModalMemoriaZapata").then((m) => ({ default: m.ModalMemoriaZapata })));
const losas = () => import("./ModalesLosas");
const ModalConfigLosas = lazy(() => losas().then((m) => ({ default: m.ModalConfigLosas })));
const ModalSeccionesLosas = lazy(() => losas().then((m) => ({ default: m.ModalSeccionesLosas })));
const ModalMetradoLosas = lazy(() => losas().then((m) => ({ default: m.ModalMetradoLosas })));
const ModalPisosTipicosLosas = lazy(() => losas().then((m) => ({ default: m.ModalPisosTipicosLosas })));
const ModalMemoriaLosa = lazy(() => import("./ModalMemoriaLosa").then((m) => ({ default: m.ModalMemoriaLosa })));
const ModalMemoriaMuro = lazy(() => import("./ModalMemoriaMuro").then((m) => ({ default: m.ModalMemoriaMuro })));
const ModalConfigAlbanileria = lazy(() => import("./ModalesAlbanileria").then((m) => ({ default: m.ModalConfigAlbanileria })));
const ModalMemoriaAlbanileria = lazy(() => import("./ModalMemoriaAlbanileria").then((m) => ({ default: m.ModalMemoriaAlbanileria })));
const ModalConfigEscaleras = lazy(() => import("./ModalesEscaleras").then((m) => ({ default: m.ModalConfigEscaleras })));
const ModalMemoriaEscalera = lazy(() => import("./ModalMemoriaEscalera").then((m) => ({ default: m.ModalMemoriaEscalera })));

function ModalAcerca() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  return (
    <VentanaModal titulo="Acerca de STRUCTURAL DESIGN" ancho={400} onCerrar={cerrar} maximizable={false} minimizable={false}
                  pie={<><div className="flex-1" /><button type="button" className="sb-btn w-[76px]" onClick={cerrar}>OK</button></>}>
      <div className="flex gap-3 px-4 py-3 text-[11px]">
        <IconoApp size={36} />
        <div>
          <div className="text-[13px] font-semibold">STRUCTURAL DESIGN {__VERSION_APP__}</div>
          <p className="mt-1 text-[var(--sb-text-dim)]">Diseño de elementos estructurales según la NTE E.060 y E.070, con criterios del ACI 318 y el flujo de diseño de nuestra oficina.</p>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-[2px]">
            <dt className="text-[var(--sb-text-dim)]">Desarrollado por</dt><dd>Luis Maldonado de la Torre</dd>
            <dt className="text-[var(--sb-text-dim)]">Correo</dt><dd>structural.tech.py@gmail.com</dd>
            <dt className="text-[var(--sb-text-dim)]">Página web</dt><dd>https://structural-tech.pe/</dd>
          </dl>
          <p className="mt-2 text-[var(--sb-text-dim)]">Software libre y de código abierto.</p>
        </div>
      </div>
    </VentanaModal>
  );
}

/** Tras importar: las columnas y vigas que quedaron con una medida supuesta porque su sección no se leyó. Sigue a los parámetros de diseño. */
function ModalColumnasSinMedidas() {
  const info = useBeamStore((s) => s.edificio?.info);
  const avisos = [...(info?.columnas_sin_medidas ?? []), ...(info?.vigas_sin_medidas ?? [])];
  const seguir = () => useBeamStore.getState().abrirModal("armado");
  return (
    <VentanaModal titulo="Secciones sin medidas reales" ancho={470} onCerrar={seguir} maximizable={false}
                  pie={<><div className="flex-1" /><button type="button" className="sb-btn sb-btn-primary w-[80px]" onClick={seguir}>Aceptar</button></>}>
      <ul className="flex max-h-[50vh] flex-col gap-1.5 overflow-auto p-3 text-[11px]">
        {avisos.map((a) => <li key={a}>{a}</li>)}
      </ul>
    </VentanaModal>
  );
}

export function Modales() {
  const modal = useBeamStore((s) => s.modal), cerrar = useBeamStore((s) => s.cerrarModal);
  // Si una ventana falla, su error se muestra en un recuadro y la app sigue en pie
  return <LimiteError key={modal ?? ""} nombre="la ventana" alCerrar={cerrar}><Suspense fallback={null}><ModalActivo /></Suspense></LimiteError>;
}

function ModalActivo() {
  const modal = useBeamStore((s) => s.modal);
  switch (modal) {
    case "armado": return <ModalArmadoConfig />;
    case "etabs": return <ModalImportarEtabs />;
    case "columnas_sin_medidas": return <ModalColumnasSinMedidas />;
    case "pisos": return <ModalPisosTipicos />;
    case "memoria": return <ModalReporteCalculo />;
    case "tabla": return <ModalDisenoFlexionCorte />;
    case "acerca": return <ModalAcerca />;
    case "corte": return <ModalCalculoCorte />;
    case "dxf": return <ModalExportarDxf />;
    case "dxf_detalles": return <ModalExportarDxf sinElementos />;
    case "secciones": return <ModalSeccionesVigas />;
    case "ayuda": return <ModalAyudaNorma />;
    case "elevaciones": return <ModalElevaciones />;
    case "filtros": return <ModalFiltros />;
    case "colores": return <ModalColores />;
    case "pisos_columnas": return <ModalPisosColumnas />;
    case "secciones_columnas": return <ModalSeccionesColumnas />;
    case "config_columnas": return <ModalConfigColumnas />;
    case "memoria_columna": return <ModalMemoriaColumna />;
    case "memoria_seccion_columna": return <ModalMemoriaSeccionColumna />;
    case "cuadro_columnas": return <ModalCuadroColumnas />;
    case "memoria_muro": return <ModalMemoriaMuro />;
    case "secciones_cimentacion": return <ModalSeccionesCimentacion />;
    case "suelo_cimentacion": return <ModalSueloCimentacion />;
    case "discretizar_muros": return <ModalDiscretizarMuros />;
    case "memoria_zapata": return <ModalMemoriaZapata />;
    case "config_losas": return <ModalConfigLosas />;
    case "secciones_losas": return <ModalSeccionesLosas />;
    case "metrado_losas": return <ModalMetradoLosas />;
    case "tipicos_losas": return <ModalPisosTipicosLosas />;
    case "memoria_losa": return <ModalMemoriaLosa />;
    case "config_albanileria": return <ModalConfigAlbanileria />;
    case "memoria_albanileria": return <ModalMemoriaAlbanileria />;
    case "config_escaleras": return <ModalConfigEscaleras />;
    case "memoria_escalera": return <ModalMemoriaEscalera />;
    default: return null;
  }
}
