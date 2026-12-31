// Elevación de la placa en toda la altura del edificio: un tramo por piso (cada piso es una placa con su propio diseño,
// sin secciones típicas, agrupadas por altura), con los pares P-M3 y las ternas P-M2-M3 que gobiernan en cada extremo de
// cada piso y la altura crítica sobre la base del muro: h = máx(lm, Mu/4Vu) (E.060 21.9.7.4 b), la misma de la memoria.
// Como los pisos típicos de columnas, se marcan los pisos que llevan el mismo armado que el activo: este pasa a ser su
// patrón y se verifica con las fuerzas de todos ellos (su P-M engloba los pares y ternas de todas esas alturas).
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { fmt2, formatoCota, nombreCombo } from "../../lib/geometria";
import { useBeamStore } from "../../store/useBeamStore";
import { partirUbicacion, textoUbicacion, useMuroStore } from "../../store/useMuroStore";
import type { Edificio } from "../../types/beamDTO";
import type { FilaFlexo, PlanoBorde, ResultadoMuro, SeccionMuro } from "../../types/muroDTO";
import { PALETA_PANTALLA } from "./AlzadoEstribos";
import { Cota } from "./cotasSeccion";
import { FS } from "./graficosComunes";

/** Piso de la placa: nivel (cara superior en z), altura de entrepiso (m) e id del muro en ese nivel. */
interface PisoMuro { nivel: string; z: number; altura: number; id: string; idPlaca: string; firma: string }

const MARGEN = 14, CIMIENTO = 0.6, LOSA = 0.2, FILA_MIN = 58, ANCHO_SVG = 160;
/** Columnas de los pares y ternas: extremo («Bottom»), Pu, Mu3, Mu2 y D/C. */
const COLUMNAS = "38px 50px 54px 44px 36px";
/** Extremo «Bottom» / «Top», sin el piso: cada fila ya es de su piso. */
const extremo = (u: string) => textoUbicacion(partirUbicacion(u)[1]);
const esTop = (u: string) => /top/i.test(extremo(u));

/** Altura crítica de la placa en su base: la mayor h = máx(lm, Mu/4Vu) de los casos de compresión del piso más bajo. */
export function alturaCritica(r: ResultadoMuro | undefined): PlanoBorde | null {
  const planos = (r?.bordes.planos ?? []).filter((p) => p.h_conf !== undefined);
  if (!planos.length) return null;
  const con = planos.filter((p) => p.requiere);
  return (con.length ? con : planos).reduce((a, p) => ((p.h_conf ?? 0) > (a.h_conf ?? 0) ? p : a));
}

/** ¿La fila es del piso `nivel`? Sin piso en la ubicación, el diseño es solo de ese piso. */
const delPiso = (u: string, nivel: string) => { const [piso] = partirUbicacion(u); return piso === null || piso === nivel; };

/** Combinación que gobierna (mayor D/C) en cada extremo del piso. */
function gobernantes(r: ResultadoMuro, nivel: string): FilaFlexo[] {
  const porExtremo = new Map<string, FilaFlexo>();
  r.flexocompresion.filas.filter((f) => delPiso(f.ubicacion, nivel))
    .forEach((f) => { const g = porExtremo.get(f.ubicacion); if (!g || f.dc > g.dc) porExtremo.set(f.ubicacion, f); });
  // Top arriba y Bottom abajo, como se leen en el dibujo
  return [...porExtremo.values()].sort((a, b) => (esTop(a.ubicacion) ? -1 : 1) - (esTop(b.ubicacion) ? -1 : 1));
}

/** D/C a flexocompresión y a cortante de las fuerzas de un piso (en un grupo, las de ese piso). */
function dcPiso(r: ResultadoMuro, nivel: string): { flex: number; corte: number } {
  const flex = Math.max(0, ...r.flexocompresion.filas.filter((f) => delPiso(f.ubicacion, nivel)).map((f) => f.dc));
  const corte = Math.max(0, ...Object.values(r.corte).flatMap((c) => c?.filas ?? []).filter((f) => delPiso(f.ubicacion, nivel)).map((f) => f.dc));
  return { flex, corte };
}

/** Geometría de la placa en un nivel (paños y espesores, relativos a su esquina): solo pisos iguales comparten armado. */
function firmaPlaca(ed: Edificio, label: string, nivel: string): string {
  const pl = ed.placas.filter((q) => q.label === label && (q.nivel ?? "") === nivel && (q.material ?? "concreto") === "concreto");
  if (!pl.length) return "";
  const x0 = Math.min(...pl.flatMap((q) => [q.x1, q.x2])), y0 = Math.min(...pl.flatMap((q) => [q.y1, q.y2]));
  const r = (v: number) => Math.round(v * 100);
  return pl.map((q) => {
    const a = [r(q.x1 - x0), r(q.y1 - y0)], b = [r(q.x2 - x0), r(q.y2 - y0)];
    const [p1, p2] = a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? [a, b] : [b, a];
    return `${p1.join(",")}-${p2.join(",")}/${r(q.espesor)}`;
  }).sort().join(";");
}

const largo = (sec: SeccionMuro) => Math.max(...sec.paneles.map((q) => Math.hypot(q.x2 - q.x1, q.y2 - q.y1)), 1);

/** Pisos de la zona crítica: los que empiezan por debajo de la altura crítica medida desde la base del muro, con la
 * misma sección que el piso más bajo. Llevan un solo armado, el de la base, verificado con las fuerzas de todos. */
function pisosCriticos(pisos: PisoMuro[], hc: PlanoBorde | null): PisoMuro[] {
  if (!pisos.length || !hc?.h_conf) return [];
  const base = pisos[0], tope = base.z - base.altura + hc.h_conf / 100;
  return pisos.filter((q) => q.firma === base.firma && q.z - q.altura < tope - 1e-3);
}

/** Placas cuya zona crítica ya se agrupó sola en esta sesión: después manda lo que él marque a mano. */
const zonaCriticaAplicada = new Set<string>();

export function AlturaTotalMuro({ label, nivelActivo, secActiva }: { label: string; nivelActivo: string; secActiva: SeccionMuro }) {
  const ed = useBeamStore((s) => s.edificio);
  const abrirMuro = useBeamStore((s) => s.abrirMuro);
  const setMensaje = useBeamStore((s) => s.setMensaje);
  const ms = useMuroStore(useShallow((q) => ({
    resultados: q.resultados, secciones: q.secciones, pendiente: q.pendiente, ocupado: q.ocupado, grupoDe: q.grupoDe,
    disenarPisos: q.disenarPisos, agruparPisos: q.agruparPisos,
  })));
  const p = PALETA_PANTALLA;
  const idActivo = `${nivelActivo}|${label}`;

  // Pisos donde está la placa (con su etiqueta), de abajo arriba
  const pisos = useMemo<PisoMuro[]>(() => {
    if (!ed) return [];
    const niveles = [...ed.niveles].sort((a, b) => a.z - b.z);
    return niveles.flatMap((n) => {
      const pl = ed.placas.find((q) => q.label === label && (q.nivel ?? "") === n.nombre && (q.material ?? "concreto") === "concreto");
      // El punto más alto del muro si termina antes del nivel (techo inclinado)
      const topes = ed.placas.filter((q) => q.label === label && q.nivel === n.nombre).map((q) => (q.tope?.length ? Math.max(...q.tope.map((t) => t[1])) : n.z));
      const z = topes.length ? Math.max(...topes) : n.z;
      return pl ? [{ nivel: n.nombre, z, altura: n.altura - (n.z - z), id: `${n.nombre}|${label}`, idPlaca: pl.id, firma: firmaPlaca(ed, label, n.nombre) }] : [];
    });
  }, [ed, label]);

  // Pisos que comparten el armado del activo (aplicados) y los marcados en las casillas
  const patron = ms.grupoDe[idActivo];
  const actuales = useMemo(() => (patron ? pisos.filter((q) => ms.grupoDe[q.id] === patron).map((q) => q.nivel) : [nivelActivo]), [pisos, ms.grupoDe, patron, nivelActivo]);
  const [marcados, setMarcados] = useState<Set<string>>(() => new Set(actuales));
  useEffect(() => setMarcados(new Set(actuales)), [actuales]);

  // Zona crítica (21.9.7.4 b): en cuanto la base tiene resultado, sus pisos críticos toman el armado de la base
  const baseId = pisos[0]?.id;
  const hcBase = baseId && !ms.pendiente[baseId] ? alturaCritica(ms.resultados[baseId]) : null;
  const criticos = useMemo(() => pisosCriticos(pisos, hcBase), [pisos, hcBase]);
  useEffect(() => {
    if (!baseId || idActivo !== baseId || criticos.length < 2 || ms.grupoDe[baseId] || ms.ocupado || zonaCriticaAplicada.has(baseId)) return;
    zonaCriticaAplicada.add(baseId);
    void ms.agruparPisos(criticos.map((q) => q.id)).then((t) => { if (t) setMensaje(`Zona crítica: ${t}`); });
  }, [baseId, idActivo, criticos, ms, setMensaje]);

  if (!pisos.length) return <div className="p-2 text-[10.5px] text-[var(--sb-text-dim)]">Sin modelo del edificio.</div>;

  const activoP = pisos.find((q) => q.nivel === nivelActivo);
  const elegible = (q: PisoMuro) => !!activoP && q.firma === activoP.firma;
  // Cada marca se aplica al hacer clic (sin «Aplicar»), como en los pisos típicos de columnas
  const fijar = (n: Set<string>) => { setMarcados(n); void ms.agruparPisos(pisos.filter((q) => n.has(q.nivel)).map((q) => q.id)).then((t) => { if (t) setMensaje(t); }); };
  const alternar = (q: PisoMuro) => { const n = new Set(marcados); if (n.has(q.nivel)) n.delete(q.nivel); else n.add(q.nivel); fijar(n); };
  const enGrupo = (q: PisoMuro) => !!ms.grupoDe[q.id];
  const patronDe = (q: PisoMuro) => ms.grupoDe[q.id]?.slice(0, ms.grupoDe[q.id].indexOf("|"));

  const base = pisos[0];
  const hc = hcBase;
  const faltan = pisos.filter((q) => !ms.resultados[q.id] || ms.pendiente[q.id]);

  // Escala vertical única: cada piso deja lugar a su fila de pares y ternas
  const k = Math.min(60, Math.max(10, FILA_MIN / Math.max(0.5, Math.min(...pisos.map((q) => q.altura)))));
  const zTop = Math.max(...pisos.map((q) => q.z)), zBot = Math.min(...pisos.map((q) => q.z - q.altura));
  const y = (z: number) => MARGEN + (zTop - z) * k;
  const alto = y(zBot) + CIMIENTO * k + MARGEN;
  // Ancho del muro dibujado: su largo a la misma escala, acotado para que entre (alzado esquemático en planta larga)
  const anchoMuro = Math.min(60, Math.max(32, (largo(secActiva) / 100) * k));
  const cx = 84, xl = cx - anchoMuro / 2, xr = cx + anchoMuro / 2, vuelo = 12;
  const borde = (x1: number, y1: number, x2: number, y2: number, g = 0.9) => <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={p.bordeConcreto} strokeWidth={g} />;
  const yBase = y(base.z - base.altura);

  const disenar = () => { void ms.disenarPisos(faltan.map((q) => q.id)).then((t) => { if (t) setMensaje(t); }); };
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-1">
        <span className="mr-1 font-semibold">Pisos típicos · placa {label}</span>
        <div className="flex-1" />
        {/* Los comunes con columnas (mismo orden y título) y después lo propio de placas */}
        <button type="button" className="sb-btn" title="Marcar todos los pisos con la misma sección" disabled={ms.ocupado} onClick={() => fijar(new Set(pisos.filter(elegible).map((q) => q.nivel)))}>Todos</button>
        <button type="button" className="sb-btn" title="Solo este piso: armado propio" disabled={ms.ocupado} onClick={() => fijar(new Set([nivelActivo]))}>Solo este</button>
        <button type="button" className="sb-btn" disabled={!faltan.length || ms.ocupado}
                title="Diseñar los pisos sin resultado (los que comparten armado, con su patrón)" onClick={disenar}>
          {ms.ocupado ? "Diseñando…" : faltan.length ? `Diseñar ${faltan.length} piso${faltan.length === 1 ? "" : "s"}` : "Todos diseñados"}
        </button>
      </div>
      <div className={`mb-1 text-[10.5px] ${hc ? "" : "text-[var(--sb-text-dim)]"}`}>
        {hc ? <>Sección crítica en la base ({base.nivel}): h = máx(lm, Mu/4Vu) = máx({formatoCota(hc.lm / 100)}, {hc.critico.V ? formatoCota(Math.abs(hc.critico.M) / (4 * Math.abs(hc.critico.V))) : "—"}) = <b>{formatoCota((hc.h_conf ?? 0) / 100)} m</b> · {hc.lado} ({nombreCombo(hc.critico.combo)}, {textoUbicacion(hc.critico.ubicacion)}){hc.requiere ? "" : " · no requiere borde"}
          {criticos.length > 1 && <> · zona crítica: <b>{criticos.map((q) => q.nivel).join(", ")}</b> (armado de {base.nivel})</>}</>
          : `Sección crítica: diseñe ${base.nivel}.`}
      </div>
      <div className="relative" style={{ height: alto }}>
        <svg width={ANCHO_SVG} height={alto} className="absolute left-0 top-0" fontSize={FS - 1}>
          {/* Cimentación */}
          <rect x={xl - vuelo * 2} y={yBase} width={anchoMuro + vuelo * 4} height={CIMIENTO * k} fill={p.concreto} />
          {borde(xl - vuelo * 2, yBase, xl, yBase)}{borde(xr, yBase, xr + vuelo * 2, yBase)}
          {pisos.map((q, i) => {
            const yT = y(q.z), yB = y(q.z - q.altura), yL = yT + LOSA * k;
            // Elementos de borde del paño más largo de ese piso, sombreados en su extremo a escala de su largo
            const sec = ms.secciones[q.id];
            const pan = sec ? [...sec.paneles].sort((u, v) => Math.hypot(v.x2 - v.x1, v.y2 - v.y1) - Math.hypot(u.x2 - u.x1, u.y2 - u.y1))[0] : undefined;
            const L = pan ? Math.hypot(pan.x2 - pan.x1, pan.y2 - pan.y1) || 1 : 1;
            const anchoZona = (ext: number) => {
              const z = sec?.zonas.find((w) => w.panel === pan?.id && w.extremo === ext && w.poligono.length >= 3);
              return z ? Math.min(anchoMuro / 2, (z.largo / L) * anchoMuro) : 0;
            };
            const zonas = [anchoZona(0), anchoZona(1)];
            const activo = q.nivel === nivelActivo;
            return (
              <g key={q.id} style={{ cursor: activo ? undefined : "pointer" }} onClick={activo ? undefined : () => void abrirMuro(q.idPlaca)}>
                <rect x={xl - vuelo} y={yT} width={anchoMuro + 2 * vuelo} height={yL - yT} fill={p.concreto} />
                {i === pisos.length - 1 ? borde(xl - vuelo, yT, xr + vuelo, yT) : <>{borde(xl - vuelo, yT, xl, yT)}{borde(xr, yT, xr + vuelo, yT)}</>}
                {borde(xl - vuelo, yL, xl, yL)}{borde(xr, yL, xr + vuelo, yL)}
                <rect x={xl} y={yL} width={anchoMuro} height={yB - yL} fill={p.columna} />
                {zonas[0] > 0 && <rect x={xl} y={yL} width={zonas[0]} height={yB - yL} fill={p.zonaLo} />}
                {zonas[1] > 0 && <rect x={xr - zonas[1]} y={yL} width={zonas[1]} height={yB - yL} fill={p.zonaLo} />}
                {/* Empalme del vertical en la base del piso: el de la barra mayor, × 1.25 dentro de la altura crítica */}
                {(() => {
                  const r = ms.resultados[q.id];
                  const hcr = r ? Math.max(0, ...Object.values(r.corte).map((c) => c.h_critica ?? 0)) : 0;
                  const dentro = q.z - q.altura - (base.z - base.altura) < hcr - 1e-6;
                  const ls = Math.max(0, ...(r?.empalmes ?? []).map((e) => (dentro ? e.Ls_critica : e.Ls) ?? 0));
                  const dEmp = (ls / 100) * k;
                  return i > 0 && ls > 0 && dEmp < (yB - yL) * 0.9
                    ? <rect x={xl} y={yB - dEmp} width={anchoMuro} height={dEmp} fill={p.empalme}><title>{`Empalme Ls = ${formatoCota(ls / 100)}`}</title></rect> : null;
                })()}
                {borde(xl, yL, xl, yB, activo ? 1.8 : 0.9)}{borde(xr, yL, xr, yB, activo ? 1.8 : 0.9)}
                <text x={xr + vuelo + 3} y={yT + FS * 0.35} fill={p.guia} fontSize={FS - 2}>{`+${q.z.toFixed(2)}`}</text>
                {/* Pisos que comparten el armado del activo (sólida) y los marcados sin aplicar (punteada) */}
                {(actuales.includes(q.nivel) && actuales.length > 1 || marcados.has(q.nivel) && marcados.size > 1) && (
                  <line x1={xl - vuelo - 3} x2={xl - vuelo - 3} y1={yT + 1} y2={yB - 1} stroke="var(--sb-phi)" strokeWidth={3}
                        strokeDasharray={actuales.includes(q.nivel) && actuales.length > 1 ? undefined : "3 2"} />
                )}
                {activo && <path d={`M${xl - vuelo - 12},${(yL + yB) / 2 - 4} L${xl - vuelo - 8},${(yL + yB) / 2} L${xl - vuelo - 12},${(yL + yB) / 2 + 4} Z`} fill={p.texto} />}
                <title>{activo ? `${q.nivel} (activo)` : `Abrir la placa ${label} de ${q.nivel}`}</title>
              </g>
            );
          })}
          {/* Sección crítica: banda sobre la base del muro y su cota */}
          {hc && hc.h_conf !== undefined && (() => {
            const yh = y(base.z - base.altura + hc.h_conf / 100);
            return (
              <g pointerEvents="none">
                <rect x={xl} y={yh} width={anchoMuro} height={yBase - yh} fill="rgba(234,138,26,0.16)" />
                <line x1={xl} x2={xr} y1={yh} y2={yh} stroke="#ea8a1a" strokeWidth={1.1} strokeDasharray="4 2" />
                <Cota vertical a={yh} b={yBase} pos={xl - vuelo - 24} adentro={1} texto={`h crít. ${formatoCota(hc.h_conf / 100)}`} />
              </g>
            );
          })()}
        </svg>
        {/* Pares P-M3 y ternas P-M2-M3 que gobiernan en cada extremo de cada piso (tonf, tonf·m) */}
        <div className="absolute grid tabular-nums text-[9px] text-[var(--sb-text-dim)]" style={{ left: ANCHO_SVG + 25, top: 0, gridTemplateColumns: COLUMNAS }}>
          <span>Ext.</span><span className="text-right">Pu</span><span className="text-right">Mu3</span><span className="text-right">Mu2</span><span className="text-right">D/C</span>
        </div>
        {[...pisos].reverse().map((q) => {
          const r = ms.resultados[q.id], pend = ms.pendiente[q.id];
          const yC = (y(q.z) + LOSA * k + y(q.z - q.altura)) / 2;
          const activo = q.nivel === nivelActivo;
          const dc = r ? dcPiso(r, q.nivel) : null;
          const ok = !!dc && dc.flex <= 1 && dc.corte <= 1;
          const pat = patronDe(q);
          return (
            <div key={q.id} className={`absolute flex flex-col justify-center rounded-[3px] px-1 tabular-nums text-[9.5px] leading-[12.5px] ${activo ? "bg-[var(--sb-hover-ui)]" : ""}`}
                 style={{ left: ANCHO_SVG + 2, right: 0, top: yC - 22, height: 44 }} title={elegible(q) ? undefined : `Sección distinta de la de ${nivelActivo}: no puede compartir su armado`}>
              <label className={`flex items-center gap-1.5 font-sans text-[10px] ${elegible(q) && !activo ? "cursor-pointer" : ""}`}>
                <input type="checkbox" className="sb-check" checked={marcados.has(q.nivel)} disabled={activo || !elegible(q) || ms.ocupado} onChange={() => alternar(q)} />
                <span className={activo ? "font-semibold" : ""}>{q.nivel}</span>
                <span className={!elegible(q) ? "text-[var(--sb-label-orange)]" : "text-[var(--sb-text-dim)]"}>
                  {!elegible(q) ? "sección distinta" : enGrupo(q) ? (pat === q.nivel ? "patrón" : `armado de ${pat}`) : `h = ${formatoCota(q.altura)}`}
                </span>
                {/* D/C en gris tenue (rojo si falla), como los pisos típicos de columnas */}
                {dc && <span className={`ml-auto shrink-0 ${ok ? "text-[var(--sb-text-dim)]" : "text-[var(--sb-fail)]"}`}>
                  D/C {fmt2(Math.max(dc.flex, dc.corte))}{pend ? " (sin recalcular)" : ""}
                </span>}
              </label>
              {r ? gobernantes(r, q.nivel).map((f) => (
                <div key={f.ubicacion} className="grid pl-[19px] text-[var(--sb-text-dim)]" style={{ gridTemplateColumns: COLUMNAS }}
                     title={`${textoUbicacion(f.ubicacion)} · ${nombreCombo(f.combo)}: par P-M3 (${fmt2(f.P)}, ${fmt2(f.M3)}) · terna P-M2-M3 (${fmt2(f.P)}, ${fmt2(f.M2)}, ${fmt2(f.M3)}) · D/C ${fmt2(f.dc)}`}>
                  <span>{extremo(f.ubicacion)}</span><span className="text-right">{fmt2(f.P)}</span><span className="text-right">{fmt2(f.M3)}</span>
                  <span className="text-right">{fmt2(f.M2)}</span><span className={`text-right ${f.dc > 1 ? "text-[var(--sb-fail)]" : ""}`}>{fmt2(f.dc)}</span>
                </div>
              )) : <div className="pl-[19px] font-sans text-[var(--sb-text-dim)]">sin diseñar</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
