/**
 * Clases del árbol de los docks laterales (Inicio y Cotizaciones), en claro y oscuro. Ambos docks las comparten para
 * verse idénticos; el marcado de Inicio está fijado por `testSidebarChrome` (copias doradas).
 */
export const TREE = {
  /** Contenedor del árbol bajo la marca. */
  body: 'p-3 flex flex-col gap-5 text-xs',
  /** Fila de una sección o carpeta (sin el estado). */
  row: 'flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer transition-all',
  rowIdle: 'text-slate-700 dark:text-zinc-300 hover:bg-slate-100/80 dark:hover:bg-[#202634]',
  /** Sección general («Propuestas», «Cotizaciones») seleccionada. */
  rowGeneralSelected:
    'bg-emerald-50/80 text-emerald-900 border border-emerald-200/60 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/40 font-bold shadow-2xs',
  /** Carpeta seleccionada. */
  rowFolderSelected:
    'bg-emerald-50 text-emerald-900 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60 font-bold shadow-2xs',
  /** Sección «Equipo» (se pliega; no se selecciona). */
  rowTeam:
    'flex items-center justify-between px-3 py-2 rounded-xl text-slate-700 dark:text-zinc-300 hover:bg-slate-100/80 dark:hover:bg-[#202634] cursor-pointer transition-colors',
  chevron: 'p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-white',
  sectionLabel: 'font-semibold text-sm',
  /** Recuento de la sección general. */
  countPill: 'text-[11px] px-2 py-0.5 rounded-full font-mono bg-slate-100 dark:bg-[#242b3b] text-slate-600 dark:text-zinc-400 font-semibold',
  /** Recuento de una carpeta (círculo). */
  folderCount: 'w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold',
  folderCountSelected: 'bg-emerald-200 text-emerald-900 dark:bg-emerald-800 dark:text-emerald-100',
  folderCountIdle: 'bg-slate-100 dark:bg-[#242b3b] text-slate-600 dark:text-zinc-400',
  /** Sublista sangrada con la guía a la izquierda. */
  sublist: 'pl-6 pr-1 flex flex-col gap-1 mt-1 border-l-2 border-slate-100 dark:border-[#272f3e] ml-4',
  /** Elemento arrastrable de una sublista (propuesta o cotización). */
  item:
    'w-full text-left px-2.5 py-1.5 rounded-lg text-xs text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#202634] flex items-center gap-2 transition-all truncate cursor-grab active:cursor-grabbing group shrink-0',
  /** Miembro de «Equipo». */
  member: 'w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between transition-all cursor-pointer truncate',
  memberSelected: 'bg-blue-50 text-blue-900 dark:bg-blue-950/50 dark:text-blue-300 font-bold',
  memberIdle: 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#202634]',
  /** Cabecera «Carpetas» con el «+» de administrador. */
  foldersHeader: 'flex items-center justify-between px-3 pt-2',
  foldersLabel: 'text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500',
  foldersAdd:
    'p-1 rounded-md text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-[#202634] transition-colors cursor-pointer',
  foldersEmpty: 'px-3 py-3 text-center border border-dashed border-slate-200 dark:border-[#272f3e] rounded-xl my-1',
  foldersEmptyText: 'text-[11px] text-slate-400 dark:text-zinc-500',
  foldersEmptyAction: 'mt-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold hover:underline',
  folderEdit:
    'p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-white transition-colors cursor-pointer hover:bg-slate-200/50 dark:hover:bg-[#242b3b]',
  /** Carpeta bajo un arrastre. */
  dropTarget: 'ring-2 ring-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/40',
  /** Sección general bajo un arrastre. */
  dropGeneral: 'bg-emerald-50/40 dark:bg-emerald-950/20',
  emptyNote: 'text-[10px] text-slate-400 italic py-1 pl-2',
} as const;

/** Color de una carpeta, con el verde de la marca si no tiene. */
export const folderColor = (color: string | undefined) => color || '#10b981';

/** Elemento de una sublista con su estado: el seleccionado en la vista de al lado se marca en verde. */
export const treeItemClass = (selected: boolean) =>
  selected
    ? TREE.item.replace('text-slate-600 dark:text-zinc-400', 'text-emerald-900 dark:text-emerald-300 bg-emerald-50/80 dark:bg-emerald-950/40 font-semibold')
    : TREE.item;
