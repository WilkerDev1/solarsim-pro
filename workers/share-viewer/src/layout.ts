/** Bloques de HTML de la propuesta web. Reciben HTML ya escapado: aquí solo se decide la presentación. */
import { tailwindThemeConfig, themeHead, themeStyle } from './theme';

const TWO_DECIMALS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
export const usd = (value: number): string => `US$ ${value.toLocaleString('en-US', TWO_DECIMALS)}`;
export const longDate = (value: Date): string => value.toLocaleDateString('es-DO', { day: '2-digit', month: 'long', year: 'numeric' });
export const each = <T>(items: T[], render: (item: T, index: number) => string): string => items.map(render).join('');

/** `<head>` común a la propuesta y al aviso de enlace caducado. El tema va antes de Tailwind para no pintar el equivocado. */
export function documentHead(options: { title: string; meta?: string; scripts?: string; fonts: string; css?: string }): string {
  return `<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${options.title}</title>
  ${options.meta ?? ''}
  ${themeHead()}
  <script src="https://cdn.tailwindcss.com"></script>
  <script>${tailwindThemeConfig()}</script>
  ${options.scripts ?? ''}
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=${options.fonts}&display=swap" rel="stylesheet">
  <style>
    body { font-family: 'Plus Jakarta Sans', sans-serif; }
    ${options.css ?? ''}
  </style>
  ${themeStyle()}
</head>`;
}

export const section = (content: string, attributes = ''): string =>
  `<section${attributes} class="bg-surface border border-sky-100 rounded-2xl sm:rounded-3xl p-4 sm:p-8 shadow-xs sm:shadow-sm space-y-4 sm:space-y-6">${content}</section>`;

export const sectionTitle = (square: string, title: string, subtitle: string): string =>
  `<h2 class="text-xs sm:text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-1.5 sm:gap-2"><span class="w-2.5 h-2.5 rounded-xs ${square} shrink-0"></span>${title}</h2>
  <p class="text-[11px] sm:text-xs text-slate-500 font-medium">${subtitle}</p>`;

export const sectionHeader = (square: string, title: string, subtitle: string): string =>
  `<div class="border-b border-slate-100 pb-3">${sectionTitle(square, title, subtitle)}</div>`;

/** Rótulo con punto de color sobre una tabla o un gráfico. */
export const blockLabel = (tone: string, dot: string, text: string): string =>
  `<div class="text-[10.5px] sm:text-[11px] font-black uppercase ${tone} tracking-wider flex items-center gap-1.5"><span class="w-1.5 h-1.5 rounded-full ${dot}"></span> ${text}</div>`;

/** Una celda: clases propias y contenido. `table` antepone el relleno común de la fila. */
export type Cell = [classes: string, content: string | number];
const cells = (tag: 'td' | 'th', padding: string, row: Cell[]): string =>
  each(row, ([classes, content]) => `<${tag} class="${classes ? `${padding} ${classes}` : padding}">${content}</${tag}>`);
export const tableRow = (classes: string, padding: string, row: Cell[]): string => `<tr${classes ? ` class="${classes}"` : ''}>${cells('td', padding, row)}</tr>`;

export function table(options: { frame: string; width?: string; head: string; headPadding: string; columns: Cell[]; body: string; rows: string; foot?: string }): string {
  return `<div class="border border-slate-200 rounded-xl sm:rounded-2xl ${options.frame}">
    <table class="w-full text-left${options.width ? ` ${options.width}` : ''}">
      <thead class="bg-head text-on-head uppercase font-bold ${options.head}"><tr>${cells('th', options.headPadding, options.columns)}</tr></thead>
      <tbody class="divide-y ${options.body}">${options.rows}</tbody>${options.foot ?? ''}
    </table>
  </div>`;
}

/** Tabla ancha con el aviso móvil de desplazamiento lateral. */
export const scrollableTable = (hint: string, count: string, content: string): string => `<div class="space-y-1.5">
  <div class="sm:hidden flex items-center justify-between text-[10px] text-slate-400 font-medium px-1">
    <span class="flex items-center gap-1 text-sky-700 font-semibold">
      <svg class="w-3.5 h-3.5 animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"/></svg>
      ${hint}
    </span>
    <span class="font-mono text-slate-400">${count}</span>
  </div>
  ${content}
</div>`;

/** Tarjeta del resumen ejecutivo: icono, rótulo y cifra. */
export const iconCard = (card: string, icon: [classes: string, glyph: string], label: [tone: string, text: string], value: [tone: string, text: string], span = ''): string =>
  `<div class="${card} rounded-xl sm:rounded-2xl p-3 sm:p-4 flex items-center gap-2.5 sm:gap-3.5 ${span}">
    <div class="w-9 h-9 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl ${icon[0]} shrink-0">${icon[1]}</div>
    <div class="min-w-0">
      <span class="text-[9px] sm:text-[10px] uppercase font-bold ${label[0]} block truncate">${label[1]}</span>
      <span class="text-sm sm:text-base font-black font-mono ${value[0]} block truncate">${value[1]}</span>
    </div>
  </div>`;

/** Tarjeta centrada de un indicador (retorno o energía entregada). */
export const metricCard = (card: string, labelTone: string, label: string, valueClasses: string, value: string, span = ''): string =>
  `<div class="${card} rounded-xl sm:rounded-2xl p-2.5 sm:p-3 text-center${span}">
    <p class="text-[9px] sm:text-[9.5px] uppercase font-bold ${labelTone} mb-0.5">${label}</p>
    <p class="${valueClasses}">${value}</p>
  </div>`;

/** Línea «rótulo … importe» del desglose de la inversión. */
export const amountLine = (line: string, labelClasses: string, label: string, valueClasses: string, value: string): string =>
  `<div class="flex items-center justify-between gap-2 ${line}"><span${labelClasses ? ` class="${labelClasses}"` : ''}>${label}</span><span class="font-mono ${valueClasses}">${value}</span></div>`;
