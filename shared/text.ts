/** Piezas de texto y de datos no confiables que usan todas las capas. Puro, sin dependencias. */

/** Texto para comparar: sin acentos y en minúsculas («Batería» = «bateria»). Lo que falta cuenta como vacío. */
export const foldText = (value: unknown): string => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Un objeto JSON (ni `null` ni lista). */
export const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** «1 panel», «2 paneles». */
export const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export const SHORT_MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'] as const;

/** '2026-11-23' → '23 nov 2026' (sin Intl: no depende del idioma del sistema); `null` si no es una fecha así. */
export function shortIsoDate(iso: string | null | undefined): string | null {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '') ?? [];
  const name = SHORT_MONTHS[Number(month) - 1];
  return name ? `${Number(day)} ${name} ${year}` : null;
}
