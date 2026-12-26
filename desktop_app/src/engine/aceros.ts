// Varillas comerciales del Perú: área (cm²), diámetro (cm) y peso (kg/m) nominales. Única tabla de la app, copia de
// motor/core/constantes.py (tests/test_aceros_unicos.py las compara). El área de una barra nunca sale de π·d²/4.
export const TABLA_ACEROS: Record<string, { area: number; diam: number; peso: number }> = {
  '1/4"': { area: 0.32, diam: 0.635, peso: 0.25 },
  '3/8"': { area: 0.71, diam: 0.95, peso: 0.56 },
  "12mm": { area: 1.13, diam: 1.2, peso: 0.888 },
  '1/2"': { area: 1.29, diam: 1.27, peso: 0.994 },
  '5/8"': { area: 1.99, diam: 1.588, peso: 1.552 },
  '3/4"': { area: 2.84, diam: 1.905, peso: 2.235 },
  '1"': { area: 5.1, diam: 2.54, peso: 3.973 },
  '1 3/8"': { area: 10.06, diam: 3.581, peso: 7.907 },
  "6mm": { area: 0.28, diam: 0.6, peso: 0.222 },
  "8mm": { area: 0.5, diam: 0.8, peso: 0.395 },
};

export const DIAMETROS_POPOVER = ['3/8"', '1/2"', '5/8"', '3/4"', '1"'];
export const DIAMETROS_ESTRIBO = ["6mm", "8mm", '1/4"', '3/8"', '1/2"', '5/8"'];

export const areaBarra = (d: string): number => TABLA_ACEROS[d]?.area ?? 0;
export const diamBarra = (d: string): number => TABLA_ACEROS[d]?.diam ?? 0;
/** La varilla comercial de diámetro más cercano a db (cm), cuando solo se conoce su diámetro. */
export const varillaDeDb = (db: number): string =>
  Object.keys(TABLA_ACEROS).reduce((m, d) => (Math.abs(TABLA_ACEROS[d].diam - db) < Math.abs(TABLA_ACEROS[m].diam - db) ? d : m));
