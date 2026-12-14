import { localIsoDate } from './localDate';

/** Fecha escrita por el usuario (DD/MM/YYYY, ISO o cualquiera que entienda `Date`), en hora local para que no salte de día. */
function parseDate(text: string): Date | null {
  const numeric = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = numeric ? new Date(+numeric[3], +numeric[2] - 1, +numeric[1]) : iso ? new Date(+iso[1], +iso[2] - 1, +iso[3]) : new Date(text);
  return isNaN(date.getTime()) ? null : date;
}

/** Fecha de emisión de una propuesta o cotización; sin fecha, la de hoy. Un texto libre («Octubre 2026») se muestra tal cual. */
export function formatProposalDate(customDate?: string | null, mode: 'numeric' | 'long' = 'numeric'): string {
  const text = customDate?.trim();
  if (text && mode === 'numeric' && /^\d{2}\/\d{2}\/\d{4}$/.test(text)) return text;
  const date = text ? parseDate(text) : new Date();
  return date ? date.toLocaleDateString('es-DO', { day: '2-digit', month: mode === 'numeric' ? '2-digit' : 'long', year: 'numeric' }) : text!;
}

/** Valor YYYY-MM-DD para un input de tipo date; vacío si el texto no es una fecha. */
export function getProposalDateInputValue(customDate?: string | null): string {
  const text = customDate?.trim();
  if (!text) return localIsoDate();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const numeric = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (numeric) return `${numeric[3]}-${numeric[2]}-${numeric[1]}`;
  const date = parseDate(text);
  return date ? localIsoDate(date) : '';
}
