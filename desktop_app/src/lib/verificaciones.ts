// Qué no cumple un pórtico y dónde: da contenido a la alerta «!» de la planta y a los avisos del detallado.

import { calcularBloquesTramo } from "../engine/bloquesTramo";
import { recalcularCapacidad, verificarCapas, verificarGanchos, verificarGeometriaPorticos, type Recalculo } from "../engine/capacidad";
import type { EdicionBarra, EdicionEstribo, PayloadDiseno, SistemaEstructural, Verificacion } from "../types/beamDTO";
import { sistemaTramo } from "./sistemaViga";
import { explicarFalla, fallaCortante, fallaResistencia, nombreAmbito, type MotivoFalla } from "./mensajesFalla";

/** Separación de estribos (m) bajo la cual no se pueden armar y vaciar en la práctica. */
const S_MINIMO_CONSTRUIBLE = 0.05;

/** Identificador estable de una alerta, para ignorarla aunque cambien sus cifras. */
function conId<T extends MotivoFalla>(m: T, tramoIdx: number | null, apoyoIdx: number | null): T {
  const dueno = tramoIdx !== null ? `t${tramoIdx}` : apoyoIdx !== null ? `a${apoyoIdx}` : "v";
  const q = m.lugar;
  return { ...m, id: `${dueno}|${q?.clave ?? m.texto}|${q?.cara ?? ""}|${q?.clave === "flexion" ? "" : q?.lado ?? ""}` };
}

export interface FallaViga extends MotivoFalla {
  /** Tramo o apoyo donde ocurre (null si no se puede ubicar). */
  tramoIdx: number | null;
  apoyoIdx: number | null;
  /** Falta de ϕMn en un punto: el detallado ya la marca donde ocurre. */
  esFlexion?: boolean;
}

const num = (v: number) => (Number.isInteger(v) || Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2));

export interface ContextoEdicion {
  edB: Record<string, EdicionBarra>;
  edE: Record<number, EdicionEstribo>;
  sistema: SistemaEstructural;
}

/** Cifras en la unidad del mensaje: el gancho falla por milímetros y el diámetro del estribo se lee en mm. */
const cifra = (d: string, v: number) => (d.includes("ldh") ? (v * 100).toFixed(1) : d.startsWith("Diámetro") ? (v * 10).toFixed(1) : num(v));

const fallaDe = (p: PayloadDiseno, v: Verificacion): FallaViga => {
  const apoyo = /^Apoyo (\d+) /.exec(v.ambito);
  const tramoIdx = p.tramos_render.findIndex((t) => t.nombre === v.ambito);
  const t = tramoIdx >= 0 ? tramoIdx : null, a = apoyo ? Number(apoyo[1]) : null;
  // Lo que falla en la cara de un apoyo (ρ máx, ϕMn, barras que no caben) se marca sobre ese apoyo, no a media luz: allí
  // el punto quedaba junto al rótulo de la corrida y parecía ser de ella. El id sigue siendo del tramo
  const cara = t !== null ? /(?:cara|lado) (izq|der)\b/.exec(v.descripcion) : null;
  return {
    tramoIdx: t,
    apoyoIdx: a ?? (cara ? t! + (cara[1] === "der" ? 1 : 0) : null),
    esFlexion: /^ϕMn[-+] ≥ Mu/.test(v.descripcion),
    ...conId(explicarFalla(nombreAmbito(v.ambito), v.descripcion, cifra(v.descripcion, v.valor), cifra(v.descripcion, v.limite), v.norma), t, a),
  };
};

/** Lo que no cumple con las barras y estribos editados: recalculado, porque las verificaciones del diseño ya no valen. */
function fallasEditadas(p: PayloadDiseno, rec: Recalculo, c: ContextoEdicion): FallaViga[] {
  const out: FallaViga[] = [];
  calcularBloquesTramo(p, rec, c.edE, Object.keys(c.edB).length > 0, c.sistema).forEach((bl) => {
    const noCumple = [...bl.verFlex.tsv, ...bl.tsvVerCorte].filter((f) => f[5] === "NO" && !f[0].includes("ldh"));
    // Los límites de separación dicen lo mismo: basta el que manda
    const manda = noCumple.filter((f) => f[0].startsWith("s ≤ ")).reduce<string[] | null>((m, f) => (!m || Number(f[3]) < Number(m[3]) ? f : m), null);
    noCumple.filter((f) => !f[0].startsWith("s ≤ ") || f === manda).forEach((f) => {
      out.push({ tramoIdx: bl.k, apoyoIdx: null, ...conId(explicarFalla(`Tramo ${bl.k + 1}`, f[0], f[4], f[3], `E.060 ${f[1]}`), bl.k, null) });
    });
    // En gravedad ya lo dice la fila «ϕVn ≥ Vu en todo el tramo»; sin estribos cerrados, solo ella (desde el primer estribo)
    const peor = bl.corte.reduce((m, q) => (q.vu - q.phiVn > m.vu - m.phiVn ? q : m));
    if (!bl.conf.sinConf && peor.phiVn < peor.vu - 1e-3 && !noCumple.some((f) => f[0] === "ϕVn ≥ Vu en todo el tramo")) {
      out.push({ tramoIdx: bl.k, apoyoIdx: null, ...conId(fallaCortante(bl.k + 1, peor.phiVn, peor.vu, peor.lado, sistemaTramo(p.tramos_render[bl.k], c.sistema)), bl.k, null) });
    }
  });
  verificarCapas(p, rec.barras, c.edB).forEach((v) => out.push(fallaDe(p, v)));
  return out;
}

/** Lo que se informa en ámbar sin ser falla de la viga: gancho que no cabe, estribos muy juntos y tercera capa. */
export function avisosDeViga(p: PayloadDiseno, rec: Recalculo): FallaViga[] {
  const avisos = [...verificarGanchos(p, rec.barras), ...verificarGeometriaPorticos(p, rec.barras)].filter((v) => !v.cumple).map((v) => fallaDe(p, v));
  rec.estribos.forEach((er) => {
    if (er.viga_chata) return;
    const seps = [er.Snc, ...(er.n_confinados > 0 ? [er.So] : []), ...((er.n_transicion ?? 0) > 0 ? [er.S_transicion ?? er.Snc] : [])].filter((s) => s > 0);
    const s = Math.min(...seps);
    if (seps.length && s < S_MINIMO_CONSTRUIBLE - 1e-6) {
      avisos.push({
        tramoIdx: er.tramo_idx, apoyoIdx: null,
        ...conId({
          texto: `Tramo ${er.tramo_idx + 1}: estribos cada ${(s * 100).toFixed(1)} cm, muy juntos para armarlos y vaciar. Usa un estribo de mayor diámetro, más ramas o aumenta la sección.`,
          detalle: "", norma: "", lugar: { clave: "estribos_juntos", zona: "estribos" },
        }, er.tramo_idx, null),
      });
    }
  });
  rec.barras.filter((b) => b.capa >= 3).forEach((b) => {
    const xm = (b.x_inicio + b.x_fin) / 2;
    const k = p.tramos_render.findIndex((t) => t.x_inicio <= xm && xm <= t.x_fin);
    const t = k >= 0 ? k : null;
    avisos.push({
      tramoIdx: t, apoyoIdx: null,
      ...conId({
        texto: `${t !== null ? `Tramo ${t + 1}: ` : ""}${b.cantidad}Ø${b.diametro} en tercera capa: no es recomendable. Lo normal son dos capas; usa un diámetro mayor si puedes.`,
        detalle: "", norma: "", lugar: { clave: `capa3_${b.id_barra}`, zona: "baston", cara: b.cara, x: xm },
      }, t, null),
    });
  });
  return avisos;
}

/** Verificaciones normativas que no cumplen y barras sin capacidad suficiente. */
export function fallasDeViga(p: PayloadDiseno, rec: Recalculo, c: ContextoEdicion): FallaViga[] {
  const hayEdicion = rec.editado || Object.keys(c.edE).length > 0;
  const fallas: FallaViga[] = hayEdicion && p.detallado
    ? fallasEditadas(p, rec, c)
    : p.resumen_diseno.verificaciones.filter((v) => !v.cumple && !v.aviso).map((v) => fallaDe(p, v));
  rec.barras.forEach((b) => {
    const dc = rec.dcBarra[b.id_barra];
    if (dc && !dc.cumple) {
      const cara = b.cara === "sup" ? "superior" : "inferior";
      const nombre = b.tipo.startsWith("CORRIDA") ? `corrida ${cara}`
        : b.apoyo_idx === null ? `bastón ${cara} central` : `bastón ${cara} ${b.apoyo_idx === dc.tramo ? "izquierdo" : "derecho"}`;
      fallas.push({
        tramoIdx: dc.tramo, apoyoIdx: null, esFlexion: true,
        ...conId(fallaResistencia(`Tramo ${dc.tramo + 1}, ${nombre}, a ${dc.x.toFixed(2)} m`, dc.phiMn, dc.Mu, b.cara, dc.x, ` Allí hay ${dc.As_col.toFixed(2)} cm² colocados.`), dc.tramo, null),
      });
    }
  });
  return conAceroMaximo(p, fallas);
}

/** Donde «agregar barras» no sirve, el mensaje dice por qué y qué hacer: abajo al centro de un tramo cuya sección no
 *  alcanza ni con el acero máximo (el motor ya colocó ρmáx·b·d y probó A'), o junto a un apoyo donde los bastones que
 *  faltan no caben en 2 capas con los diámetros permitidos (con el diámetro que el motor propone). */
function conAceroMaximo(p: PayloadDiseno, fallas: FallaViga[]): FallaViga[] {
  const tramos = (p.detallado?.tramos ?? []) as { balancin?: { seccion_insuficiente?: boolean } }[];
  const conAp = p.viga.config.considerar_as_compresion === true;
  const texto = conAp
    ? "Ya tiene el acero máximo de la sección, contando el acero en compresión A' (E.060 10.3.4): no admite más barras. Aumenta el peralte, el ancho o f'c."
    : "Ya tiene el acero máximo de la sección (ρmáx·b·d, E.060 10.3.4) y con acero en compresión A' haría falta más acero del que cabe: no admite más barras. Aumenta el peralte, el ancho o f'c.";
  // Bastones que no caben en 2 capas con los diámetros permitidos: el motor propone el diámetro con que sí caben
  const sinEspacio = ((p.detallado?.advertencias ?? []) as string[]).filter((a) => a.includes("no caben en 2 capas"));
  const propuesta = (f: FallaViga): string | null => {
    if (f.tramoIdx === null) return null;
    const ap = [p.apoyos_render[f.tramoIdx], p.apoyos_render[f.tramoIdx + 1]].filter(Boolean).map((a) => `Apoyo ${a.label},`);
    const altura = /arriba|superior/.test(f.texto) ? "arriba" : "abajo";
    const a = sinEspacio.find((q) => ap.some((x) => q.startsWith(x)) && q.includes(`, ${altura}:`));
    return a ? a.slice(a.indexOf(":") + 2).replace(/^./, (c) => c.toUpperCase()) : null;
  };
  return fallas.map((f) => {
    const prop = propuesta(f);
    if (prop) return { ...f, texto: f.texto.replace(/Agrega barras[^.]*\./, prop) };
    if (f.tramoIdx === null || !tramos[f.tramoIdx]?.balancin?.seccion_insuficiente || !/abajo|inferior/.test(f.texto)) return f;
    return { ...f, texto: f.texto.replace(/Agrega barras[^.]*\./, texto) };
  });
}

const SIN_BARRAS: Record<string, EdicionBarra> = {}, SIN_ESTRIBOS: Record<number, EdicionEstribo> = {};
const memoAnalisis = new WeakMap<PayloadDiseno, { edB: object; edE: object; sistema: string; rec: Recalculo; fallas: FallaViga[] }>();

/** Recalculo y fallas de un pórtico; se repiten solo si cambian su diseño, sus ediciones o el sistema. */
export function analisisViga(p: PayloadDiseno, edB: Record<string, EdicionBarra> | undefined, edE: Record<number, EdicionEstribo> | undefined, sistema: SistemaEstructural): { rec: Recalculo; fallas: FallaViga[] } {
  const b = edB ?? SIN_BARRAS, e = edE ?? SIN_ESTRIBOS;
  const previo = memoAnalisis.get(p);
  if (previo && previo.edB === b && previo.edE === e && previo.sistema === sistema) return previo;
  const rec = recalcularCapacidad(p, b, e);
  const res = { edB: b, edE: e, sistema, rec, fallas: fallasDeViga(p, rec, { edB: b, edE: e, sistema }) };
  memoAnalisis.set(p, res);
  return res;
}

/** El pórtico cumple todo: lo que recalcula con ediciones o, sin ellas, lo que resolvió el diseño automático. */
export function vigaVerifica(p: PayloadDiseno, rec: Recalculo, c: ContextoEdicion, ignoradas?: string[], fallas?: FallaViga[]): boolean {
  if (ignoradas?.length) {
    const viva = (m: MotivoFalla) => !m.id || !ignoradas.includes(m.id);
    return !(fallas ?? fallasDeViga(p, rec, c)).some(viva) && !fallasFlexion(rec).some(viva);
  }
  if (rec.editado || Object.keys(c.edE).length > 0) {
    return (fallas ?? fallasDeViga(p, rec, c)).length === 0 && Math.max(rec.dcCara.sup, rec.dcCara.inf) <= 1.001;
  }
  return p.resumen_diseno.aprobado && rec.dcMax <= 1.001;
}

export interface FallaFlexion extends MotivoFalla {
  /** «a{i}» en la cara del apoyo i o «t{k}» dentro del tramo k. */
  clave: string;
  x: number;
  exceso: number;
}

/** Zonas de cada tramo donde ϕMn < Mu, con el valor más desfavorable y los puntos que abarca. */
export function fallasFlexion(rec: Recalculo): FallaFlexion[] {
  const out: FallaFlexion[] = [];
  rec.curvas.forEach((c) => {
    const n = c.x_global.length - 1;
    (["sup", "inf"] as const).forEach((cara) => {
      const mu = cara === "sup" ? c.Mu_neg : c.Mu_pos, phi = cara === "sup" ? c.phiMn_sup : c.phiMn_inf;
      const exc = (i: number) => Math.abs(mu[i]) - Math.abs(phi[i]);
      let i = 0;
      while (i <= n) {
        if (!(exc(i) > 1e-3)) { i += 1; continue; }   // también si no es número: sin esto el bucle no avanza
        const ini = i;
        let peor = i;
        while (i <= n && exc(i) > 1e-3) { if (exc(i) > exc(peor)) peor = i; i += 1; }
        const fin = i - 1;
        const puntos = fin - ini + 1;
        const zona = puntos > 1 ? ` Ocurre entre ${c.x_global[ini].toFixed(2)} y ${c.x_global[fin].toFixed(2)} m.` : "";
        out.push({
          clave: ini === 0 ? `a${c.tramo_idx}` : fin === n ? `a${c.tramo_idx + 1}` : `t${c.tramo_idx}`,
          x: c.x_global[peor], exceso: exc(peor),
          ...conId(fallaResistencia(`Tramo ${c.tramo_idx + 1}, ${cara === "sup" ? "arriba" : "abajo"}, a ${c.x_global[peor].toFixed(2)} m`, Math.abs(phi[peor]), Math.abs(mu[peor]), cara, c.x_global[peor], zona), c.tramo_idx, null),
        });
      }
    });
  });
  return out;
}
