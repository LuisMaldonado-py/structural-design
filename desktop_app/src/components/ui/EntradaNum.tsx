// Entrada numérica de los editores de sección (placas y columnas).
import { useEffect, useRef, useState, type InputHTMLAttributes } from "react";

/**
 * Entrada numérica que no aplica cada tecla: así se puede escribir «60» sin que el mínimo convierta el «6» en 15,
 * y no se recalcula ni se llena el historial por cada dígito. Aplica al pulsar Enter, al salir del campo o tras una
 * pausa breve (flechas incluidas), en este último caso solo si el valor ya alcanza el mínimo. Un valor vacío o no
 * numérico vuelve al anterior; uno menor que el mínimo se lleva al mínimo al confirmar. Escape descarta lo escrito.
 */
export function EntradaNum({ valor, min, alCambiar, ...resto }: { valor: number; min: number; alCambiar: (v: number) => void } &
  Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "min" | "onChange" | "type">) {
  const [texto, setTexto] = useState(String(valor));
  const espera = useRef(0);
  useEffect(() => setTexto(String(valor)), [valor]);
  useEffect(() => () => window.clearTimeout(espera.current), []);
  const aplicar = (s: string) => {
    window.clearTimeout(espera.current);
    const v = Number(s);
    if (s.trim() === "" || !Number.isFinite(v)) { setTexto(String(valor)); return; }
    const final = Math.max(min, v);
    setTexto(String(final));
    if (final !== valor) alCambiar(final);
  };
  return (
    <input type="number" {...resto} value={texto}
           onChange={(e) => {
             const s = e.target.value;
             setTexto(s);
             window.clearTimeout(espera.current);
             const v = Number(s);
             if (s.trim() !== "" && Number.isFinite(v) && v >= min) espera.current = window.setTimeout(() => aplicar(s), 700);
           }}
           onBlur={(e) => aplicar(e.target.value)}
           onKeyDown={(e) => {
             if (e.key === "Enter") aplicar(e.currentTarget.value);
             if (e.key === "Escape") { window.clearTimeout(espera.current); setTexto(String(valor)); }
           }} />
  );
}
