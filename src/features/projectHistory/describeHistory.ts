/**
 * Presentación del historial de cambios de una propuesta (pestaña «Historial» del resumen). Puro: etiquetas en español a
 * partir del registro de campos (`src/domain/projectFields.ts`), del registro de textos del documento
 * (`shared/documentTexts`) y de una tabla corta para lo que no está en ellos; el diff lo calcula la API con
 * `shared/projectHistory.ts`.
 */
import { PROPOSAL_DECISIONS } from '../../../shared/proposalCommercial';
import { DOCUMENT_TEXT_DEFINITIONS, getDocumentTextDefinition } from '../../../shared/documentTexts';
import { PROJECT_HISTORY_SECTIONS, type ProjectHistoryChange, type ProjectHistoryEntry, type ProjectHistorySection, type ProjectHistoryValue } from '../../../shared/projectHistory';
import { fieldLabel, fieldUnit, findProjectField } from '../../domain/projectFields';

const KIND_LABELS: Record<ProjectHistoryEntry['kind'], string> = {
  baseline: 'Estado guardado antes del historial',
  created: 'Propuesta creada',
  edited: 'Cambios',
  restored: 'Restaurada a un punto anterior',
  trashed: 'Enviada a la papelera',
  untrashed: 'Recuperada de la papelera',
  commercial: 'Seguimiento comercial',
  locked: 'Propuesta bloqueada',
  unlocked: 'Propuesta desbloqueada',
};
export const historyKindLabel = (kind: ProjectHistoryEntry['kind']): string => KIND_LABELS[kind] ?? 'Cambios';

const STATUS: Record<string, string> = { Draft: 'Borrador', Final: 'Final', Archived: 'Archivada' };

/** Rutas fuera de los dos registros (patrón con `[]`). */
const EXTRA_LABELS: Record<string, string> = {
  status: 'Estado de la propuesta',
  folderId: 'Carpeta',
  clientId: 'Cliente del directorio',
  companyProfileId: 'Empresa emisora',
  isDeleted: 'En la papelera',
  'proposalLink.parentId': 'Propuesta principal del grupo',
  'proposalLink.color': 'Color del grupo',
  'commercial.status': 'Decisión comercial',
  'commercial.note': 'Nota comercial',
  'commercial.ownerName': 'Responsable comercial',
  'commercial.reports[]': 'Reporte comercial',
  'customization.attachedPdfs[]': 'Anexo PDF',
  'customization.attachedPdfs[].title': 'Título del anexo',
  'customization.attachedPdfs[].subtitle': 'Subtítulo del anexo',
  'customization.attachedPdfs[].fileName': 'Archivo del anexo',
  'customization.attachedPdfs[].enabled': 'Anexo incluido en el PDF',
  'customization.attachedPdfs[].addToTableOfContents': 'Anexo en el índice',
  'customization.extraTocItems[]': 'Sección extra del índice',
  'customization.extraTocItems[].title': 'Título de la sección extra',
  'customization.extraTocItems[].subtitle': 'Subtítulo de la sección extra',
  'customization.extraTocItems[].pageCount': 'Páginas de la sección extra',
  'customization.sectionOrder': 'Orden de las secciones',
  'customization.layout.hiddenSections': 'Secciones ocultas',
  'customization.layout.visibleSections': 'Secciones visibles',
  'customization.layout.themeId': 'Tema del documento',
  'customization.layout.showHeadersFooters': 'Cabecera y pie de página',
  'customization.watermarkOpacity': 'Opacidad de la marca de agua',
  'customization.coverLogoBase64': 'Logo de la portada',
  'customization.headerLogoBase64': 'Logo de la cabecera',
  'customization.webHeaderLogoBase64': 'Logo de la propuesta web',
  'customization.watermarkLogoBase64': 'Marca de agua',
  'customization.dismissedDatasheetKeys': 'Fichas técnicas retiradas',
  'customization.showSelfConsumptionInProposal': 'Autoconsumo en el PDF',
  'customization.quoteDate': 'Fecha de emisión del documento',
  'specs.panels[].priceSource': 'Procedencia del precio del panel',
  'specs.inverters[].priceSource': 'Procedencia del precio del inversor',
  'specs.batteries[].priceSource': 'Procedencia del precio de la batería',
  'specs.panels[].selectedSupplierInfo': 'Proveedor del panel',
  'specs.inverters[].selectedSupplierInfo': 'Proveedor del inversor',
  'specs.batteries[].selectedSupplierInfo': 'Proveedor de la batería',
  'rates.billingTariff': 'Tarifa de facturación',
  'financials.customDiscounts[]': 'Descuento',
  'financials.customItems[]': 'Ítem extra',
};
/** Textos con campo heredado de `customization` (`aboutUsIntroText`, `validityNote`…). */
const LEGACY_TEXT_LABELS = new Map(DOCUMENT_TEXT_DEFINITIONS.filter((d) => d.legacyField).map((d) => [`customization.${d.legacyField}`, d.label]));

const pattern = (path: string) => path.replace(/\[\d+\]/g, '[]');
const position = (path: string) => {
  const match = /\[(\d+)\][^[]*$/.exec(path);
  return match ? ` (#${Number(match[1]) + 1})` : '';
};

/** Nombre del campo de un cambio, en español; nunca la ruta técnica. */
export function historyFieldLabel(path: string): string {
  if (path.startsWith('customization.texts.')) {
    const key = path.slice('customization.texts.'.length);
    return getDocumentTextDefinition(key)?.label ?? 'Texto del documento';
  }
  const legacy = LEGACY_TEXT_LABELS.get(path);
  if (legacy) return legacy;
  const extra = EXTRA_LABELS[pattern(path)];
  if (extra) return `${extra}${position(path)}`;
  if (findProjectField(path) || /^(.*)\[(\d+)\]$/.test(path)) {
    const label = fieldLabel(path);
    if (label !== path) return label;
  }
  // Una hoja dentro de un campo registrado (un dato de la fila de la tarifa…): el nombre del campo que la contiene.
  const parts = path.split('.');
  for (let length = parts.length - 1; length > 0; length--) {
    const parent = parts.slice(0, length).join('.');
    const label = EXTRA_LABELS[pattern(parent)] ?? (findProjectField(parent) ? fieldLabel(parent) : undefined);
    if (label) return `${label}${EXTRA_LABELS[pattern(parent)] ? position(parent) : ''}`;
  }
  return 'Otro ajuste';
}

const number = (value: number, digits = 2) => new Intl.NumberFormat('es-DO', { maximumFractionDigits: digits }).format(value);

/** Valor legible: unidades del registro, estados y decisiones en español, imágenes y listas resumidas. */
export function formatHistoryValue(path: string, value: ProjectHistoryValue): string {
  if (value === null || value === undefined || value === '') return 'Sin valor';
  if (typeof value === 'boolean') return value ? 'Sí' : 'No';
  if (Array.isArray(value)) return value.length ? value.map((item) => (item === null ? '—' : String(item))).join(', ') : 'Ninguno';
  if (typeof value === 'object') {
    if ('file' in value) return 'Imagen o archivo';
    if ('items' in value) return `${value.items} elementos`;
    return value.summary || 'Elemento';
  }
  const key = pattern(path);
  if (typeof value === 'string') {
    if (key === 'status') return STATUS[value] ?? value;
    if (key === 'commercial.status' || key === 'commercial.reports[].status') return PROPOSAL_DECISIONS[value as keyof typeof PROPOSAL_DECISIONS] ?? value;
    return value;
  }
  const unit = fieldUnit(path);
  if (!unit) return number(value);
  if (unit === 'US$') return `US$ ${number(value)}`;
  if (unit === 'factor') return `× ${number(value, 3)}`;
  if (unit === '%') return `${number(value)} %`;
  if (unit.startsWith('US$/') || unit.startsWith('RD$/')) return `${unit.slice(0, 3)} ${number(value, 4)}/${unit.slice(4)}`;
  return `${number(value)} ${unit}`;
}

export interface HistoryChangeLine {
  key: string;
  label: string;
  before: string;
  after: string;
  op?: 'added' | 'removed';
}
export interface HistoryChangeGroup {
  section: ProjectHistorySection;
  title: string;
  lines: HistoryChangeLine[];
}

/** Cambios de una entrada agrupados por sección, en el orden de `PROJECT_HISTORY_SECTIONS`. */
export function groupHistoryChanges(changes: readonly ProjectHistoryChange[]): HistoryChangeGroup[] {
  const groups = new Map<ProjectHistorySection, HistoryChangeGroup>();
  for (const change of changes) {
    const section = change.section in PROJECT_HISTORY_SECTIONS ? change.section : 'proposal';
    if (!groups.has(section)) groups.set(section, { section, title: PROJECT_HISTORY_SECTIONS[section], lines: [] });
    groups.get(section)!.lines.push({
      key: `${change.path}:${change.op ?? ''}`,
      label: historyFieldLabel(change.path),
      before: formatHistoryValue(change.path, change.before),
      after: formatHistoryValue(change.path, change.after),
      ...(change.op ? { op: change.op } : {}),
    });
  }
  const order = Object.keys(PROJECT_HISTORY_SECTIONS);
  return [...groups.values()].sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section));
}

/** «16 dic 2026, 10:42». */
export const historyDate = (iso: string): string =>
  new Date(iso).toLocaleString('es-DO', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Línea de cabecera de una entrada: «Cambios · 3 campos». */
export function historyEntrySummary(entry: ProjectHistoryEntry): string {
  const title = historyKindLabel(entry.kind);
  if (entry.kind === 'restored' && entry.restoredFrom) return `Restaurada al punto del ${historyDate(entry.restoredFrom.at)} (v${entry.restoredFrom.version})`;
  if (entry.kind !== 'edited' && entry.kind !== 'commercial') return title;
  if (!entry.changeCount) return 'Ajustes internos sin campos visibles';
  return `${title} · ${entry.changeCount === 1 ? '1 campo' : `${entry.changeCount} campos`}`;
}
