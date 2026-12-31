// Las verificaciones que no cumplen, dichas en palabras claras: qué pasa, con sus cifras, y qué hacer.
// El círculo «i» agrega otras soluciones prácticas y el artículo de la norma; sin teoría.
import type { SistemaEstructural } from "../types/beamDTO";

/** Dónde dibujar el marcador de una falla en el detallado. */
export interface Lugar {
  /** Identifica el tipo de falla: junto con el tramo o apoyo y la cara da el id para ignorarla. */
  clave: string;
  zona: "corrida" | "baston" | "estribos" | "apoyo" | "tramo";
  cara?: "sup" | "inf";
  lado?: "izq" | "der" | "centro";
  /** Abscisa global, si se conoce el punto exacto (m). */
  x?: number;
}

export interface MotivoFalla {
  /** Qué pasa, cuánto y qué hacer. */
  texto: string;
  /** Otras soluciones; puede ir vacío. */
  detalle: string;
  norma: string;
  /** Con esto se ignora la alerta: sigue valiendo aunque cambien las cifras. */
  id?: string;
  lugar?: Lugar;
}

const LUGAR_ETIQUETA: Record<string, { txt: string; cara: "sup" | "inf"; lado: "izq" | "der" | "centro" }> = {
  "Bastón sup. izq.": { txt: "arriba, junto al apoyo izquierdo", cara: "sup", lado: "izq" },
  "Bastón sup. der.": { txt: "arriba, junto al apoyo derecho", cara: "sup", lado: "der" },
  "Bastón inf. izq.": { txt: "abajo, junto al apoyo izquierdo", cara: "inf", lado: "izq" },
  "Bastón inf. der.": { txt: "abajo, junto al apoyo derecho", cara: "inf", lado: "der" },
  "Centro inf.": { txt: "abajo, al centro del tramo", cara: "inf", lado: "centro" },
};
const altura = (q: string) => (/^(sup|⁻)/.test(q) ? "arriba" : "abajo");
const caraDe = (q: string): "sup" | "inf" => (/^(sup|⁻)/.test(q) ? "sup" : "inf");
const ladoDe = (q: string): "izq" | "der" => (q.startsWith("izq") ? "izq" : "der");
const lado = (q: string) => (q.startsWith("izq") ? "izquierdo" : "derecho");

interface Cifras {
  val: string;
  lim: string;
}
type Mensaje = [problema: string, accion: string, detalle: string, lugar: Lugar];
type Regla = [patron: RegExp, armar: (m: RegExpExecArray, c: Cifras) => Mensaje];

const MAS_SECCION = "También sirve aumentar la sección o f'c.";

const REGLAS: Regla[] = [
  [/^As colocado ≤ As máx.*· (.+)$/, (m, c) => {
    const q = LUGAR_ETIQUETA[m[1]];
    return [
      `Demasiado acero ${q?.txt ?? m[1]}: tiene ${c.val} cm² y el máximo es ${c.lim} cm².`,
      "Quita barras o usa un diámetro menor.",
      MAS_SECCION,
      { clave: "as_max", zona: "baston", cara: q?.cara, lado: q?.lado },
    ];
  }],
  [/^ρ ≤ ρmax \(As sup\) cara (izq|der)/, (m, c) => [
    `Demasiado acero arriba, junto al apoyo ${lado(m[1])}: tiene ${c.val} cm² y el máximo es ${c.lim} cm².`,
    "Quita barras o usa un diámetro menor.",
    MAS_SECCION,
    { clave: "as_max", zona: "baston", cara: "sup", lado: ladoDe(m[1]) },
  ]],
  [/^Mínimo 2 barras corridas (superiores|inferiores)/, (m, c) => [
    `Faltan barras corridas ${altura(m[1])}: hay ${c.val} y se piden al menos ${c.lim}.`,
    "Agrega barras corridas.",
    "",
    { clave: "corrida_n", zona: "corrida", cara: caraDe(m[1]) },
  ]],
  [/^(?:Corrida|As corrida) (superior|inferior|sup|inf) ≥ As mín/, (m, c) => [
    `Poco acero corrido ${altura(m[1])}: tiene ${c.val} cm² y el mínimo es ${c.lim} cm².`,
    "Agrega barras corridas o usa un diámetro mayor.",
    "",
    { clave: "corrida_min", zona: "corrida", cara: caraDe(m[1]) },
  ]],
  [/^Cara (izquierda|derecha): ϕMn⁺ ≥ (\S+) Mu⁻/, (m, c) => [
    `El acero de abajo resiste poco junto al apoyo ${lado(m[1])}: ${c.val} tonf·m, y debe llegar a ${c.lim} tonf·m.`,
    "Agrega acero inferior en esa zona.",
    "O usa un diámetro mayor en la corrida inferior.",
    { clave: "phi_pos", zona: "baston", cara: "inf", lado: ladoDe(m[1]) },
  ]],
  [/^ϕMn\+ ≥ ([\d.]+)·Mu- cara (izq|der)/, (m, c) => [
    `El acero de abajo resiste poco junto al apoyo ${lado(m[2])}: ${c.val} tonf·m, y debe llegar a ${c.lim} tonf·m.`,
    "Agrega acero inferior en esa zona.",
    "O usa un diámetro mayor en la corrida inferior.",
    { clave: "phi_pos", zona: "baston", cara: "inf", lado: ladoDe(m[2]) },
  ]],
  [/^(?:Cualquier sección: ϕMn([⁺⁻]) ≥ |ϕMn corrida (sup|inf) ≥)/, (m, c) => [
    `El acero corrido de ${altura(m[2] ?? m[1])} resiste poco: ${c.val} tonf·m, y debe llegar a ${c.lim} tonf·m.`,
    "Agrega barras corridas o usa un diámetro mayor.",
    "",
    { clave: "corrida_cuarto", zona: "corrida", cara: caraDe(m[2] ?? m[1]) },
  ]],
  [/^ϕMn([-+]) ≥ Mu[-+] (cara (izq|der)|centro)/, (m, c) => [
    `Falta resistencia ${m[3] ? `${m[1] === "-" ? "arriba" : "abajo"}, junto al apoyo ${lado(m[3])}` : "abajo, al centro del tramo"}: resiste ${c.val} tonf·m y necesita ${c.lim} tonf·m.`,
    "Agrega barras o usa un diámetro mayor.",
    "",
    { clave: "flexion", zona: "baston", cara: m[1] === "-" ? "sup" : "inf", lado: m[3] ? ladoDe(m[3]) : "centro" },
  ]],
  [/^(?:Viga chata: ϕVc ≥ Vu|ϕVc ≥ Vu \(viga chata\))/, (_, c) => [
    `El concreto no alcanza para el cortante: resiste ${c.val} tonf y se necesitan ${c.lim} tonf.`,
    "Aumenta el ancho o el peralte de la viga.",
    "",
    { clave: "chata", zona: "tramo" },
  ]],
  [/^Estribos de montaje/, (_, c) => [
    `Estribos de montaje muy separados: cada ${c.val} cm y el máximo es ${c.lim} cm.`,
    "Reduce la separación.",
    "",
    { clave: "montaje", zona: "estribos", lado: "centro" },
  ]],
  [/^Zona de confinamiento/, (_, c) => [
    `Zona de confinamiento corta: mide ${c.val} m y debe medir ${c.lim} m.`,
    "Coloca más estribos a la separación menor junto a los apoyos.",
    "",
    { clave: "lo", zona: "estribos" },
  ]],
  [/^s ≤ (.+)$/, (m, c) => [
    `Estribos muy separados junto a los apoyos: cada ${c.val} cm y el máximo es ${c.lim} cm (manda ${m[1]}).`,
    "Reduce la separación en la zona de confinamiento.",
    "",
    { clave: "so", zona: "estribos" },
  ]],
  [/^Primer estribo/, (_, c) => [
    `Primer estribo lejos del apoyo: está a ${c.val} cm de la cara y el máximo es ${c.lim} cm.`,
    "Acércalo a la cara del apoyo.",
    "",
    { clave: "primero", zona: "estribos" },
  ]],
  [/^Diámetro (?:de|del) estribo/, (_, c) => [
    `Estribo muy delgado para estas barras: tiene ${c.val} mm y el mínimo es ${c.lim} mm.`,
    "Usa un estribo de mayor diámetro.",
    "",
    { clave: "de", zona: "estribos" },
  ]],
  [/^(?:Con A's requerido|Estribos s ≤ 16·db)/, (_, c) => [
    `Estribos muy separados para sujetar el acero en compresión: cada ${c.val} cm y el máximo es ${c.lim} cm.`,
    "Reduce la separación.",
    "",
    { clave: "s_compresion", zona: "estribos" },
  ]],
  [/^Fuera del confinamiento/, (_, c) => [
    `Estribos muy separados en el centro del tramo: cada ${c.val} cm y el máximo es ${c.lim} cm.`,
    "Reduce la separación del resto de estribos.",
    "",
    { clave: "resto", zona: "estribos", lado: "centro" },
  ]],
  [/^ϕVn ≥ Vu en el confinamiento/, (_, c) => [
    `No resiste el cortante en el confinamiento: resiste ${c.val} tonf y necesita ${c.lim} tonf.`,
    "Reduce la separación o aumenta el diámetro, las ramas o la sección.",
    "",
    { clave: "v_conf", zona: "estribos" },
  ]],
  [/^ϕVn ≥ Vu fuera del confinamiento/, (_, c) => [
    `No resiste el cortante fuera del confinamiento: resiste ${c.val} tonf y necesita ${c.lim} tonf.`,
    "Agrega estribos de transición, alarga el confinamiento o reduce la separación del resto.",
    "",
    { clave: "v_resto", zona: "estribos", lado: "centro" },
  ]],
  [/^ϕVn ≥ Vu en todo el tramo/, (_, c) => [
    `No resiste el cortante: resiste ${c.val} tonf y necesita ${c.lim} tonf.`,
    "Reduce la separación de estribos o usa un diámetro mayor.",
    "",
    { clave: "v_tramo", zona: "estribos" },
  ]],
  [/^Estribos: s ≤/, (_, c) => [
    `Estribos muy separados: cada ${c.val} cm y el máximo es ${c.lim} cm.`,
    "Reduce la separación.",
    "",
    { clave: "resto", zona: "estribos", lado: "centro" },
  ]],
  [/^Av ≥ Av mín/, (_, c) => [
    `Muy pocos estribos: están cada ${c.val} cm y el máximo es ${c.lim} cm.`,
    "Reduce la separación o usa un estribo de mayor diámetro.",
    "",
    { clave: "av_min", zona: "estribos" },
  ]],
  [/^Vu diseño ≤ ϕVn máx/, (_, c) => [
    `La sección es pequeña para este cortante: recibe ${c.val} tonf y admite hasta ${c.lim} tonf.`,
    "Aumenta el ancho, el peralte o la resistencia del concreto.",
    "",
    { clave: "v_max", zona: "tramo" },
  ]],
  [/^Vs requerido ≤ Vs máx/, (_, c) => [
    `La sección es pequeña para este cortante: los estribos tendrían que tomar ${c.val} tonf y el máximo es ${c.lim} tonf.`,
    "Aumenta el ancho, el peralte o la resistencia del concreto.",
    "",
    { clave: "vs_max", zona: "tramo" },
  ]],
  [/^Torsión: s ≤/, (_, c) => [
    `Estribos muy separados para la torsión: cada ${c.val} cm y el máximo es ${c.lim} cm.`,
    "Reduce la separación o usa un diámetro mayor.",
    "",
    { clave: "s_torsion", zona: "estribos" },
  ]],
  // En una cartela, con el peralte de la sección que manda (la punta)
  [/^Torsión[^·]*(?:· (h = .+))?$/, (m, c) => [
    `La torsión con el cortante supera lo que admite la sección${m[1] ? ` de ${m[1]}` : ""}: D/C = ${c.val}.`,
    m[1] ? "Aumenta ahí el peralte o el ancho de la viga." : "Aumenta el ancho o el peralte de la viga.",
    "",
    { clave: "torsion", zona: "tramo" },
  ]],
  [/^Sección suficiente (sup|inf) lado (izq|der)/, (m, c) => [
    `La sección no alcanza ${altura(m[1])}, a la ${m[2] === "izq" ? "izquierda" : "derecha"} del apoyo: pide ${c.val} cm², más de lo permitido.`,
    "Aumenta la sección de la viga.",
    "",
    { clave: "seccion", zona: "apoyo", cara: caraDe(m[1]) },
  ]],
  [/^Bastones (sup|inf) caben/, (m, c) => [
    `Los bastones de ${altura(m[1])} no caben: necesitan ${c.val} capas y se admiten ${c.lim}.`,
    "Usa menos barras de mayor diámetro o una viga más ancha.",
    "",
    { clave: "capas", zona: "apoyo", cara: caraDe(m[1]) },
  ]],
  [/^Barras (sup|inf)\. caben en la capa (\d)(?: \((?:cara (izq|der)|centro)\))?/, (m, c) => [
    `No caben las barras de ${altura(m[1])} en la capa ${m[2]}${m[3] ? `, junto al apoyo ${lado(m[3])}` : ", al centro del tramo"}: hay ${c.val} y caben ${c.lim}.`,
    "Quita barras, pásalas a otra capa o usa una viga más ancha.",
    "",
    { clave: `capa${m[2]}`, zona: "baston", cara: caraDe(m[1]), lado: m[3] ? ladoDe(m[3]) : "centro" },
  ]],
  [/^Gancho 90°/, (_, c) => [
    `el gancho necesita ldh = ${c.val} cm y hay ${c.lim} cm disponibles.`,
    "",
    "Usa un diámetro menor o un apoyo más ancho. Es un aviso: no cuenta como falla de la viga.",
    { clave: "gancho", zona: "apoyo" },
  ]],
];

/**
 * Mensaje de una verificación que no cumple. `val` y `lim` llegan como cifras ya redondeadas y en la unidad de la regla;
 * sin regla conocida se muestra la verificación tal cual, con sus cifras.
 */
export function explicarFalla(ambito: string, descripcion: string, val: string, lim: string, norma: string): MotivoFalla {
  const c = { val, lim: lim.replace(/^≤\s*/, "") };
  for (const [patron, armar] of REGLAS) {
    const m = patron.exec(descripcion);
    if (m) {
      const [problema, accion, detalle, lugar] = armar(m, c);
      return { texto: `${ambito}: ${problema} ${accion}`.trim(), detalle, norma, lugar };
    }
  }
  const cifras = val !== lim ? ` (${val} frente a ${lim})` : "";
  return { texto: `${ambito}: no cumple «${descripcion}»${cifras}.`, detalle: "", norma, lugar: { clave: descripcion, zona: "tramo" } };
}

/**
 * Mensaje para la tarjeta junto al punto de falla: el punto ya dice dónde ocurre, así que sin tramo, apoyo, abscisa
 * ni «junto al apoyo …». La lista general de alertas sigue usando el texto completo.
 */
export function textoBreve(texto: string): string {
  const t = texto
    .replace(/^(?:Tramo|Apoyo)[^:]*:\s*/, "")
    .replace(/,? junto al apoyo (?:izquierdo|derecho)/g, "")
    .replace(/,? a la (?:izquierda|derecha) del apoyo/g, "")
    .replace(/, al centro del tramo/g, "")
    .replace(/,? (?:en|a) x = [\d.]+ ?m/g, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** «Apoyo 0 (C1)» se lee «Apoyo C1»: el índice interno no le dice nada a quien revisa. */
export const nombreAmbito = (ambito: string) => ambito.replace(/^Apoyo \d+ \((.+)\)$/, "Apoyo $1");

/** Numeral del cortante de diseño según el sistema del tramo: pórticos 21.5.4.1, muros (y albañilería) 21.4.3, gravedad 11.5. */
const ART_CORTANTE: Record<SistemaEstructural, string> = { porticos: "21.5.4.1", muros: "21.4.3", albanileria: "21.4.3", no_sismica: "11.5" };

/** Cortante con el acero colocado; `lado` es la cara donde más se pide; `sistema`, el del tramo (sistemaTramo). */
export const fallaCortante = (tramo: number, phiVn: number, vu: number, ladoPeor: "izq" | "der", sistema: SistemaEstructural): MotivoFalla => ({
  texto: `Tramo ${tramo}: no resiste el cortante. Resiste ${phiVn.toFixed(2)} tonf y necesita ${vu.toFixed(2)} tonf. Reduce la separación de estribos o usa un diámetro mayor.`,
  detalle: sistema === "no_sismica" ? "" : "Agregar acero longitudinal también sube esta exigencia.",
  norma: `E.060 ${ART_CORTANTE[sistema] ?? "21.4.3"}`,
  lugar: { clave: "cortante", zona: "estribos", lado: ladoPeor },
});

/** Flexión en un punto: lo que resiste frente a lo que se le pide. */
export const fallaResistencia = (lugar: string, phiMn: number, mu: number, cara: "sup" | "inf", x: number, extra = ""): MotivoFalla => ({
  texto: `${lugar}: falta resistencia. Resiste ${phiMn.toFixed(2)} tonf·m y necesita ${mu.toFixed(2)} tonf·m. Agrega barras o alarga el bastón hasta ese punto.${extra}`,
  detalle: "",
  norma: "E.060 9.3 / 10.3",
  lugar: { clave: "flexion", zona: "baston", cara, x },
});
