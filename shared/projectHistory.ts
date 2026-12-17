/**
 * Historial de cambios de una propuesta (API, migración 018; cliente: pestaña «Historial» del resumen). TypeScript puro,
 * sin dependencias de la API ni del cliente: la API lo usa para decidir si una escritura cambia algo y para calcular el
 * diff que guarda; el cliente solo lo presenta (etiquetas en `src/features/projectHistory/`).
 *
 * - **Contenido comparable** (`historyContent`): la propuesta sin los campos técnicos que cambian solos (versiones, sellos,
 *   autoría, estado de sincronización, marcas internas). Dos documentos con el mismo contenido comparable son la misma
 *   propuesta: guardarlos no sube la versión ni crea una entrada.
 * - **Cambios** (`projectHistoryChanges`): hoja a hoja, con la ruta del registro de campos (`specs.panels[0].count`), la
 *   sección y los valores antes → después compactados (textos recortados, imágenes como `{ file: true }`). Las listas con
 *   `id` (grupos de equipos, extras, descuentos, anexos, reportes comerciales) se emparejan por id: un elemento añadido o
 *   quitado es un solo cambio con su resumen. Se omiten los campos internos que acompañan a otro cambio visible (id del
 *   grupo, ficha del catálogo, precio genérico copiado, miniaturas…), pero cuentan para decidir si hubo cambio.
 */
import { migrateLegacySpecs } from './equipment/index.js';
import { PROPOSAL_DECISIONS, commercialContent, isProposalCommercial } from './proposalCommercial.js';

/**
 * `locked`/`unlocked`: un ADMIN bloqueó o desbloqueó la propuesta (`shared/projectLock.ts`); las escribe la API al
 * bloquear (fase P3; la restricción de la tabla las admite desde la migración 019). Un cliente anterior las muestra como
 * «Cambios».
 */
export type ProjectHistoryKind = 'baseline' | 'created' | 'edited' | 'restored' | 'trashed' | 'untrashed' | 'commercial' | 'locked' | 'unlocked';
export const PROJECT_HISTORY_KINDS: readonly ProjectHistoryKind[] = ['baseline', 'created', 'edited', 'restored', 'trashed', 'untrashed', 'commercial', 'locked', 'unlocked'];

export type ProjectHistorySection = 'client' | 'equipment' | 'pricing' | 'consumption' | 'tariff' | 'finance' | 'document' | 'commercial' | 'proposal';
/** Orden y nombre de las secciones en la línea de tiempo. */
export const PROJECT_HISTORY_SECTIONS: Readonly<Record<ProjectHistorySection, string>> = {
  client: 'Cliente',
  equipment: 'Equipos',
  pricing: 'Precios y costos',
  consumption: 'Consumo',
  tariff: 'Tarifa',
  finance: 'Finanzas',
  document: 'Documento y textos',
  commercial: 'Comercial',
  proposal: 'Propuesta',
};

/** Valor compactado: primitivo, lista corta de primitivos, imagen/archivo o resumen de un elemento de lista. */
export type ProjectHistoryValue =
  | string
  | number
  | boolean
  | null
  | { file: true }
  | { items: number }
  | { summary: string }
  | (string | number | boolean | null)[];

export interface ProjectHistoryChange {
  /** Ruta concreta del registro (`client.name`, `specs.panels[1].count`, `customization.texts.aboutUs.intro`). */
  path: string;
  section: ProjectHistorySection;
  before: ProjectHistoryValue;
  after: ProjectHistoryValue;
  /** Elemento entero de una lista añadido o quitado. */
  op?: 'added' | 'removed';
}

export interface ProjectHistoryEntry {
  id: string;
  projectId: string;
  /** Versión de la propuesta que dejó este cambio. */
  version: number;
  kind: ProjectHistoryKind;
  /** `agent`: un agente externo con token `ssm_…` (MCP remoto). */
  source: 'app' | 'agent';
  authorId: string | null;
  authorName: string;
  /** Primer y último guardado que reúne la entrada (las ediciones seguidas de la misma persona se agrupan). */
  createdAt: string;
  updatedAt: string;
  changes: ProjectHistoryChange[];
  /** Cambios totales; puede ser mayor que `changes.length` (tope `changesPerEntry`). */
  changeCount: number;
  /** Se puede volver a este punto (la instantánea sigue guardada). */
  restorable: boolean;
  restoredFrom?: { entryId: string; version: number; at: string } | null;
}

export interface ProjectHistoryPage {
  success: true;
  entries: ProjectHistoryEntry[];
  /** Cursor para «Cargar más»; `null` al final. */
  nextCursor: string | null;
}

/**
 * Límites documentados (docs/DATABASE_AND_API_SPECIFICATION.md#historial-de-cambios-migración-018):
 * instantáneas restaurables por propuesta, entradas por propuesta, cambios guardados por entrada, largo de un texto,
 * ventana de agrupación de ediciones seguidas de la misma persona y tamaño de página.
 */
export const PROJECT_HISTORY_LIMITS = {
  snapshots: 100,
  entries: 1000,
  changesPerEntry: 200,
  valueLength: 300,
  coalesceMinutes: 5,
  page: 20,
  maxPage: 50,
} as const;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Campos que no son contenido: transporte, sellos, autoría, marcas internas. `lock` (el bloqueo, que la API sirve desde
 * sus columnas) tampoco: bloquear deja su propia entrada (`locked`/`unlocked`), no un cambio del documento.
 */
const TECHNICAL_FIELDS = new Set([
  'id', 'organizationId', 'syncServerUrl', 'version', 'baseVersion', 'syncStatus', 'createdAt', 'updatedAt', 'lastModifiedAt', 'lastModifiedBy',
  'authorId', 'authorName', 'authorEmail', 'pendingCanonicalAck', 'deletedAt', 'deletedBy', 'forceOverwrite', 'forceNewVersion', 'isDeleted', 'lock',
]);

/** Contenido comparable de una propuesta (ver cabecera). `isDeleted` va aparte: es la papelera, no el documento. */
export function historyContent(project: unknown): Json {
  const source = isObject(project) ? project : {};
  const content: Json = {};
  for (const [key, value] of Object.entries(source)) if (!TECHNICAL_FIELDS.has(key)) content[key] = value;
  if (isObject(content.specs)) content.specs = migrateLegacySpecs(content.specs as never) as unknown;
  content.commercial = isProposalCommercial(source.commercial) ? commercialContent(source.commercial) : undefined;
  content.isDeleted = source.isDeleted === true;
  return content;
}

/** JSON canónico: claves ordenadas; `undefined` y `null` equivalen a «sin valor»; el orden de las listas cuenta. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : canonical(item)));
  if (isObject(value))
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => value[key] !== undefined && value[key] !== null)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value === undefined ? null : value;
}
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** ¿Tienen dos propuestas el mismo contenido? (decide si una escritura sube la versión y crea entrada). */
export const historyContentEqual = (before: unknown, after: unknown): boolean => same(historyContent(before), historyContent(after));

/** Campos internos que se omiten en el diff (patrón con `[]`), aunque cuentan como cambio de contenido. */
const GROUP_INTERNAL = ['id', 'catalogItemId', 'manualModel', 'requestedModel', 'genericPriceInfo', 'weightKilos'];
const HIDDEN_PATTERNS = new Set([
  ...GROUP_INTERNAL.flatMap((field) => ['panels', 'inverters', 'batteries'].map((list) => `specs.${list}[].${field}`)),
  'specs.panels[].efficiencyPct', 'specs.panels[].tempCoeff', 'specs.panels[].annualDegradation', 'specs.inverters[].efficiencyPct',
  'specs.batteries[].lifespanYears', 'specs.batteries[].replacementCostUSD',
  'financials.customItems[].id', 'financials.customDiscounts[].id', 'customization.extraTocItems[].id',
  ...['thumbnailDataUrl', 'assetId', 'pageCountPending', 'uploadedAt', 'fileSize', 'pageCount', 'origin', 'catalogItemId', 'sourceDatasheetKey', 'id'].map(
    (field) => `customization.attachedPdfs[].${field}`,
  ),
  'consumptionEstimate', 'aiSource', 'commercial.ownerId', 'commercial.reports[].ownerId', 'commercial.reports[].projectId',
]);
const hidden = (pattern: string) => HIDDEN_PATTERNS.has(pattern) || [...HIDDEN_PATTERNS].some((prefix) => !prefix.includes('[]') && pattern.startsWith(`${prefix}.`));

/** Objetos que se muestran enteros, como un solo cambio con su resumen (la fila de la tarifa, el proveedor elegido). */
const ATOMIC_PATTERNS = new Set(['rates.billingTariff', 'specs.panels[].selectedSupplierInfo', 'specs.inverters[].selectedSupplierInfo', 'specs.batteries[].selectedSupplierInfo']);

const PRICING_SPECS = new Set(['pricingMode', 'dopExchangeRate', 'saleMarginMultiplier', 'installationUnitPriceUSD', 'autoSupplierPricing', 'pricePerWattUSD', 'pricePerKWpUSD', 'directPriceSurplusTarget']);
const CONSUMPTION_SPECS = new Set(['loadProfilePreset', 'daytimeLoadRatio', 'daytimeSelfConsumptionRatio', 'showSelfConsumptionBreakdown']);
const GROUP_PRICING = new Set(['unitPriceUSD', 'priceSource', 'selectedSupplierInfo']);

/** Sección de una ruta concreta. */
export function historySection(path: string): ProjectHistorySection {
  const [head, second, , fourth] = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  switch (head) {
    case 'client':
    case 'clientId':
      return 'client';
    case 'monthlyConsumption':
      return 'consumption';
    case 'rates':
      return 'tariff';
    case 'financials':
      return 'finance';
    case 'customization':
      return 'document';
    case 'commercial':
      return 'commercial';
    case 'specs':
      if (PRICING_SPECS.has(second)) return 'pricing';
      if (CONSUMPTION_SPECS.has(second)) return 'consumption';
      if (['panels', 'inverters', 'batteries'].includes(second) && GROUP_PRICING.has(fourth)) return 'pricing';
      return 'equipment';
    default:
      return 'proposal';
  }
}

const SHORT_LIST = 24;
/** Valor compactado para guardar en la entrada (ver `ProjectHistoryValue`). */
export function compactHistoryValue(value: unknown): ProjectHistoryValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (value.startsWith('data:') || value.startsWith('asset:sha256:')) return { file: true };
    const max = PROJECT_HISTORY_LIMITS.valueLength;
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
  }
  if (Array.isArray(value)) {
    const primitives = value.every((item) => item === null || ['string', 'number', 'boolean'].includes(typeof item));
    return primitives && value.length <= SHORT_LIST ? (value.map((item) => compactHistoryValue(item)) as (string | number | boolean | null)[]) : { items: value.length };
  }
  return { summary: summarize(value) };
}

/** Nombre corto de un elemento de lista (grupo, extra, anexo, reporte…). */
function summarize(value: unknown): string {
  if (!isObject(value)) return String(value ?? '');
  if (typeof value.status === 'string' && typeof value.note === 'string' && value.status in PROPOSAL_DECISIONS)
    return clip(`${PROPOSAL_DECISIONS[value.status as keyof typeof PROPOSAL_DECISIONS]}: ${value.note}`);
  if (typeof value.supplierName === 'string')
    return clip(`${value.supplierName}${typeof value.priceUSD === 'number' ? ` · US$ ${value.priceUSD}` : ''}`);
  if (typeof value.tariffCode === 'string') return clip(`${typeof value.distributor === 'string' ? `${value.distributor} · ` : ''}${value.tariffCode}`);
  const name = ['brandModel', 'description', 'title', 'fileName', 'name', 'supplierName'].map((key) => value[key]).find((item) => typeof item === 'string' && item.trim());
  const count = typeof value.count === 'number' ? `${value.count} × ` : typeof value.quantity === 'number' ? `${value.quantity} × ` : '';
  return clip(`${count}${typeof name === 'string' ? name.trim() : 'Elemento'}`);
}
const clip = (text: string) => (text.length > 120 ? `${text.slice(0, 119)}…` : text);

const pathOf = (parent: string, key: string | number) => (typeof key === 'number' ? `${parent}[${key}]` : parent ? `${parent}.${key}` : key);
const patternOf = (path: string) => path.replace(/\[\d+\]/g, '[]');
const keyed = (list: unknown[]) => list.length > 0 && list.every((item) => isObject(item) && typeof item.id === 'string' && item.id) && new Set(list.map((item) => (item as Json).id)).size === list.length;

/**
 * Cambios visibles entre dos propuestas, en orden de sección. `total` cuenta todos; `changes` se corta en
 * `PROJECT_HISTORY_LIMITS.changesPerEntry`.
 */
export function projectHistoryChanges(before: unknown, after: unknown): { changes: ProjectHistoryChange[]; total: number } {
  const changes: ProjectHistoryChange[] = [];
  const push = (path: string, from: unknown, to: unknown, op?: 'added' | 'removed') => {
    if (hidden(patternOf(path))) return;
    changes.push({ path, section: historySection(path), before: compactHistoryValue(from), after: compactHistoryValue(to), ...(op ? { op } : {}) });
  };
  const visit = (from: unknown, to: unknown, path: string) => {
    if (same(from, to) || hidden(patternOf(path))) return;
    if (ATOMIC_PATTERNS.has(patternOf(path))) return push(path, from, to);
    if (isObject(from) && isObject(to)) {
      for (const key of [...new Set([...Object.keys(from), ...Object.keys(to)])].sort()) visit(from[key], to[key], pathOf(path, key));
      return;
    }
    if (Array.isArray(from) && Array.isArray(to)) {
      if ((keyed(from) || !from.length) && (keyed(to) || !to.length) && (from.length || to.length) && (isObject(from[0]) || isObject(to[0]))) {
        const previous = new Map(from.map((item) => [(item as Json).id, item]));
        to.forEach((item, index) => {
          const old = previous.get((item as Json).id);
          if (old === undefined) push(pathOf(path, index), null, item, 'added');
          else visit(old, item, pathOf(path, index));
        });
        const current = new Set(to.map((item) => (item as Json).id));
        from.forEach((item, index) => current.has((item as Json).id) || push(pathOf(path, index), item, null, 'removed'));
        return;
      }
      const objects = [...from, ...to].some(isObject);
      if (objects || (from.length === to.length && from.length <= SHORT_LIST && path === 'monthlyConsumption')) {
        for (let index = 0; index < Math.max(from.length, to.length); index++) {
          const [a, b] = [from[index], to[index]];
          if (a === undefined) push(pathOf(path, index), null, b, 'added');
          else if (b === undefined) push(pathOf(path, index), a, null, 'removed');
          else visit(a, b, pathOf(path, index));
        }
        return;
      }
    }
    // Un objeto que aparece o desaparece se detalla hoja a hoja (una tarifa, un proveedor elegido…).
    if (isObject(to) && (from === undefined || from === null)) return visit({}, to, path);
    if (isObject(from) && (to === undefined || to === null)) return visit(from, {}, path);
    push(path, from, to);
  };
  const a = historyContent(before);
  const b = historyContent(after);
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) visit(a[key], b[key], key);
  const order = Object.keys(PROJECT_HISTORY_SECTIONS);
  changes.sort((x, y) => order.indexOf(x.section) - order.indexOf(y.section));
  return { changes: changes.slice(0, PROJECT_HISTORY_LIMITS.changesPerEntry), total: changes.length };
}

/** Tipo de la entrada que deja una escritura (`restored` lo indica quien restaura). */
export function projectHistoryKind(before: unknown, after: unknown, changes: readonly ProjectHistoryChange[]): ProjectHistoryKind {
  if (!isObject(before)) return 'created';
  const wasDeleted = before.isDeleted === true;
  const isDeleted = isObject(after) && after.isDeleted === true;
  if (!wasDeleted && isDeleted) return 'trashed';
  if (wasDeleted && !isDeleted) return 'untrashed';
  if (changes.length && changes.every((change) => change.section === 'commercial')) return 'commercial';
  return 'edited';
}
