import katex from "katex";
import { useMemo, type ReactNode } from "react";
import { limitesConfinamiento } from "../../lib/norma";
import { useBeamStore, type TemaAyuda } from "../../store/useBeamStore";
import { ModalControlDeflexiones } from "./ModalControlDeflexiones";
import { VentanaModal } from "./VentanaModal";

function Tex({ f, bloque = false }: { f: string; bloque?: boolean }) {
  const html = useMemo(() => katex.renderToString(f, { throwOnError: false, displayMode: bloque }), [f, bloque]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

const H = ({ children }: { children: ReactNode }) => <h3 className="mb-1 mt-3 text-[12px] font-semibold">{children}</h3>;
const P = ({ children }: { children: ReactNode }) => <p className="mb-1.5 leading-[1.5]">{children}</p>;

const TITULOS: Record<TemaAyuda, string> = {
  flexion_corte: "Diseño por flexión, cortante y cap. 21 (E.060)",
  anclaje: "Anclaje del refuerzo (E.060)",
  empalmes: "Empalmes por traslape (E.060)",
  deflexiones: "Control de deflexiones (E.060)",
};

function FlexionCorte() {
  const cfg = useBeamStore((s) => s.config.armado);
  const m = limitesConfinamiento("muros", cfg.norma_e060), po = limitesConfinamiento("porticos", cfg.norma_e060);
  const lista = (l: typeof m) => `s ≤ d/4${l.d4Min15 ? " (no es necesario menos de 15 cm)" : ""}, ${l.multDb} db, ${l.usa24de ? "24 de, " : ""}${l.topeCm} cm`;
  return (
    <>
      <H>Factores de reducción (9.3.2)</H>
      <P>Flexión <Tex f="\phi_f = 0.90" /> · cortante y torsión <Tex f="\phi_v = 0.85" />.</P>
      <H>Flexión (10.2 – 10.5)</H>
      <Tex bloque f="\beta_1 = 0.85 \;\; (f'_c \le 280),\quad \beta_1 = 0.85 - 0.05\,\frac{f'_c-280}{70} \ge 0.65" />
      <Tex bloque f="\rho_{\min} = \frac{0.7\sqrt{f'_c}}{f_y} \qquad \rho_b = 0.85\,\beta_1\,\frac{f'_c}{f_y}\,\frac{6000}{6000+f_y}" />
      {cfg.criterios_aci
        ? <P>Acero mínimo con criterios del ACI 318: <Tex f="A_{s,min} = \max(0.7\sqrt{f'_c},\ 14)\,b\,d/f_y" />. Si el análisis pide menos, basta el menor entre <Tex f="A_{s,min}" /> y <Tex f="\tfrac{4}{3}A_s" /> del análisis.</P>
        : <P>Acero mínimo por disposición sísmica (21.4.4.1 y 21.5.2.1): <Tex f="\max(\rho_{\min}\,b\,d,\ A_s \text{ de } 1.2\,M_{cr})" />, siempre, sin aplicar <Tex f="\tfrac{4}{3}A_s" />.</P>}
      <P>Cuantía máxima: <Tex f="\rho_{\max} = 0.75\,\rho_b" /> en todo elemento en flexión (10.3.4) y, en pórticos, además <Tex f="\rho \le 0.025" /> (21.5.2.1). Con acero en
        compresión se suma <Tex f="A'_s f'_s / f_y" />, siempre que los estribos cumplan 7.11.1 (s ≤ 16 d<sub>b</sub>, 48 d<sub>e</sub> y b).</P>
      <H>Resistencias mínimas en las caras (21.4.4.3 / 21.5.2.2)</H>
      <Tex bloque f="\phi M_n^+ \ge \tfrac{1}{3}\,\phi M_n^- \;(\text{muros}),\quad \tfrac{1}{2}\,\phi M_n^- \;(\text{pórticos}),\qquad \phi M_n \ge \tfrac{1}{4}\,\phi M_{n,\max}\ \text{en toda sección}" />
      <P>Al menos 2 barras corridas arriba y abajo (21.4.4.1 / 21.5.2.1).</P>
      <H>Cortante por capacidad (21.4.3)</H>
      <Tex bloque f="V_e = V_{iso} + \frac{M_i + M_d}{L_n},\qquad V_{iso} = 1.25\,(CM+CV)\,\frac{L_n}{2}" />
      <P>En muros o dual tipo I, <Tex f="V_e" /> no necesita exceder el cortante de las combinaciones con el sismo amplificado por 2.5 (21.4.3 b); en
        pórticos se usa {cfg.mpr_por_fy ? <><Tex f="M_{pr}" /> con <Tex f="f_s = 1.25\,f_y" /> y <Tex f="\phi = 1" /></> : <Tex f="M_{pr} = 1.25\,M_n" />}. El cortante del análisis se toma en la cara (la norma permitiría tomarlo a d de ella), como en el diagrama.</P>
      <Tex bloque f="V_c = 0.53\sqrt{f'_c}\,b_w d \qquad V_s = \frac{A_v f_y d}{s} \le 2.1\sqrt{f'_c}\,b_w d \qquad V_u \le \phi\,(V_c + V_s)" />
      <H>Confinamiento (21.4.4.4 / 21.5.3.2)</H>
      <P>E.060 ({cfg.norma_e060}). Zona <Tex f="L_o = 2h" /> desde cada cara; primer estribo a 5 cm. Muros o dual I: {lista(m)}. Pórticos o dual II: {lista(po)}. Estribo mínimo: 8 mm para barras hasta 5/8" (pórticos 3/8"), 3/8" hasta 1" y 1/2" mayores. Fuera de L<sub>o</sub>, <Tex f="s \le d/2" /> y 60 cm, o <Tex f="d/4" /> y 30 cm si <Tex f="V_s > 1.1\sqrt{f'_c}\,b\,d" />. Si <Tex f="V_u > \phi V_c / 2" />, <Tex f="A_v \ge \max(0.2\sqrt{f'_c},\ 3.5)\,b\,s/f_y" />.{cfg.criterios_aci && <> Si <Tex f="V_u \le \phi V_c / 2" />, <Tex f="s = \min(16\,d_b,\ 48\,d_e,\ b)" /> (ACI 318).</>}</P>
    </>
  );
}

function Anclaje() {
  return (
    <>
      <H>Longitud de desarrollo en tracción (12.2.2, Tabla 12.1)</H>
      <Tex bloque f="l_d = \frac{\psi_t\,\psi_e\,f_y}{8.2\sqrt{f'_c}}\,d_b \;\;(d_b \le 3/4''),\qquad l_d = \frac{\psi_t\,\psi_e\,f_y}{6.6\sqrt{f'_c}}\,d_b \;\;(d_b > 3/4''),\qquad l_d \ge 30\text{ cm}" />
      <P>Constantes en kgf/cm² del Anexo II de la E.060-2009 (en el SI de la norma: 2.6·√f'c y 2.1·√f'c).
        No se reduce por As requerido / As colocado en elementos con responsabilidad sísmica (12.2.5).</P>
      <P><Tex f="\psi_t = 1.3" /> para barras superiores con más de 30 cm de concreto fresco debajo (barra alta); 1.0 en los demás casos.
        <Tex f="\;\psi_e = 1.0" /> para barras sin recubrimiento epóxico.</P>
      <H>Gancho estándar a 90° (12.5)</H>
      <Tex bloque f="l_{dh} = \frac{0.075\,\psi_e\,f_y}{\sqrt{f'_c}}\,d_b \ge 8\,d_b,\ 15\text{ cm} \qquad\text{extensión recta } 12\,d_b" />
      <P>En nudos de elementos sismorresistentes la E.060-2009 (21.7.5.1) remite a esta misma fórmula, con el gancho dentro del núcleo confinado de la
        columna y medido desde su cara. Con la casilla de Parámetros de diseño se aplica el factor 0.7 de 12.5.3(a) cuando el recubrimiento lateral es ≥ 65 mm
        (columna más ancha que la viga); el 0.8 por estribos a ≤ 3 d<sub>b</sub> no se aplica.</P>
      <H>Corte de bastones (12.10 – 12.12)</H>
      <Tex bloque f="L = x_{teo} + \max(d,\ 12\,d_b) \ge l_d" />
      <P>x<sub>teo</sub> es la sección donde el acero que continúa ya resiste M<sub>u</sub> (12.10.3). El refuerzo negativo se prolonga al menos
        d, 12 d<sub>b</sub> o L<sub>n</sub>/16 más allá del punto de inflexión (12.12.3).</P>
    </>
  );
}

function Empalmes() {
  return (
    <>
      <H>Empalmes por traslape en tracción (12.15)</H>
      <Tex bloque f="\text{Clase A: } l_s = 1.0\,l_d \qquad \text{Clase B: } l_s = 1.3\,l_d \qquad l_s \ge 30\text{ cm}" />
      <P>Clase A cuando el área colocada es al menos el doble de la requerida y se empalma la mitad o menos del refuerzo en la longitud de traslape;
        Clase B en los demás casos.</P>
      <H>Ubicación en elementos sismorresistentes (21.4.4 / 21.5.2.3)</H>
      <P>No se permiten traslapes dentro de los nudos, dentro de <Tex f="L_o = 2h" /> desde la cara de los apoyos, ni donde el análisis indique
        fluencia por desplazamientos inelásticos del pórtico.</P>
      <P>En la longitud de traslape se colocan estribos cerrados de confinamiento con <Tex f="s \le \min(d/4,\ 15\text{ cm})" /> (21.5.2.3; el ACI 318 pide 10 cm).</P>
    </>
  );
}

export function ModalAyudaNorma() {
  const cerrar = useBeamStore((s) => s.cerrarModal);
  const tema = useBeamStore((s) => s.temaAyuda) ?? "flexion_corte";
  if (tema === "deflexiones") return <ModalControlDeflexiones />;
  return (
    <VentanaModal titulo={TITULOS[tema]} ancho={560} alto={560} onCerrar={cerrar}
                  pie={<><div className="flex-1" /><button type="button" className="sb-btn w-[76px]" onClick={cerrar}>Cerrar</button></>}>
      <div className="px-4 py-2 text-[11px]">
        {tema === "flexion_corte" && <FlexionCorte />}
        {tema === "anclaje" && <Anclaje />}
        {tema === "empalmes" && <Empalmes />}
      </div>
    </VentanaModal>
  );
}
