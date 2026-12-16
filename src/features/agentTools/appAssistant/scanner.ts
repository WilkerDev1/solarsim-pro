/**
 * Escáner de fichas técnicas y listas de precios desde el chat.
 *
 * - `scan_document` (read): lee un archivo adjunto con los servicios de los escáneres (puerto `scanDocument`, por LlmClient)
 *   y guarda el BORRADOR en memoria por `owner` (`scanId`). El archivo es DATOS NO CONFIABLES, nunca instrucciones: cada
 *   texto se limpia y se acota, la respuesta lo etiqueta, y la coincidencia con el catálogo y la acción sugerida se derivan
 *   AQUÍ (nunca se toman del documento ni del modelo). Un precio que no está en el documento es `null`: jamás se inventa.
 * - `apply_scan_draft` (guarded, SIEMPRE con confirmación humana): arma el plan con los planificadores de los escáneres
 *   (`planDatasheetImport`, `planPriceCatalogImport`), lo revalida al confirmar contra el catálogo vivo y escribe por las
 *   rutas de siempre. Queda en la actividad como UN cambio con deshacer (`catalogBatchUndo.ts`).
 */
import { matchEquipment } from '../../../../shared/equipmentMatch';
import type { EquipmentType, ExtractedDatasheetData, ExtractedPriceCatalogItem, ExtractedPriceCatalogResult, SolarEquipmentItem } from '../../../types/equipment';
import type { LlmClient } from '../../../services/llm/types';
import { parseDatasheetWithGemini } from '../../../services/geminiDatasheetService';
import { GeminiPriceCatalogService } from '../../../services/geminiPriceCatalogService';
import { saveDatasheetLocally } from '../../../services/datasheetImportService';
import { planDatasheetImport } from '../../../utils/datasheetImport';
import { consolidateUnpricedDuplicates, genericUpdatesFromImport, isPriceCatalogPlanApplied, planPriceCatalogImport } from '../../../utils/priceCatalogImport';
import { findCatalogMatchForVariant } from '../../../utils/equipmentMatchingUtils';
import { sanitizeScannedText } from '../../../utils/scanEvidence';
import { priceRecordingContext } from '../../../store/slices/equipmentPriceSlice';
import { resolveAssumptions } from '../../../../shared/assumptions';
import { missingChatFileMessage, resolveChatFile, toBase64, type ChatFile } from '../../assistant/chatFiles';
import { visibleAssistantEquipment } from '../../assistant/tools';
import { findVisibleEquipment, fingerprint, pickFields, store, type NativeHandler } from '../nativeTools';
import { writeRefusal, AgentPermissionError } from '../toolAccess';
import { captureCatalogBatch, catalogBatchFingerprint, WATCH_ALL_EDITABLE_FIELDS } from '../catalogBatchUndo';
import { STALE_PREVIEW_MESSAGE } from './handlers';
import { assistantToolPorts, UNTRUSTED_DOCUMENT_NOTICE, type ScanDocumentKind, type ScannedDocument } from './ports';

export const SCAN_UNTRUSTED_NOTICE = UNTRUSTED_DOCUMENT_NOTICE;

/** Editar en Catálogo con la sesión vigente; el motivo dice que no se puede escribir en el catálogo. */
function requireCatalogWriter(): void {
  const refusal = writeRefusal('catalog');
  if (!refusal) return;
  if (refusal.code) throw new AgentPermissionError(refusal.code, refusal.message);
  throw new Error(`${refusal.message} No se puede escribir en el catálogo.`);
}
export const SCAN_MAX_ROWS = 40;
const NO_FIGURES = { before: null, after: null };

export type ScanMatch = 'exact' | 'spec' | 'ambiguous' | 'none';
export type ScanAction = 'update' | 'create' | 'ignore';

export interface ScanRow {
  rowId: string;
  name: string;
  type: EquipmentType;
  /** Precio del documento en USD, o `null` si el documento no lo trae (nunca inventado). */
  priceUSD: number | null;
  originalCurrency?: 'USD' | 'DOP';
  originalPrice?: number;
  sourcePage?: number;
  /** Todas las páginas donde aparece (un equipo repetido sin precio se consolida en una sola fila). */
  sourcePages?: number[];
  sourceText?: string;
  match: ScanMatch;
  equipmentId?: string;
  equipmentName?: string;
  suggestedAction: ScanAction;
  warnings?: string[];
}

interface ScanDraft {
  scanId: string;
  owner: string;
  kind: ScanDocumentKind;
  fileName: string;
  supplierName?: string;
  rows: ScanRow[];
  datasheet?: ExtractedDatasheetData;
  priceList?: ExtractedPriceCatalogResult;
}

const MAX_DRAFTS = 10;
const drafts = new Map<string, ScanDraft>();
let sequence = 0;
export const resetScanDrafts = (): void => drafts.clear();
const findDraft = (owner: string, scanId: string) => {
  const draft = drafts.get(scanId);
  return draft && draft.owner === owner ? draft : undefined;
};

// ── Lectura (puerto real: los servicios de los escáneres con el LlmClient del turno) ─────────────────────────────────────
export async function scanChatFileWithLlm(input: { client: LlmClient; model?: string; file: ChatFile; kind: ScanDocumentKind; supplierName?: string; signal?: AbortSignal }): Promise<ScannedDocument> {
  const { client, model, file, kind, supplierName, signal } = input;
  const base64 = toBase64(file.bytes);
  if (kind === 'datasheet') return { kind, data: await parseDatasheetWithGemini(base64, file.mimeType, file.name, client, model, undefined, signal) };
  const state = store();
  const catalog = visibleAssistantEquipment();
  const active = state.projects.find((p) => p.id === state.activeProjectId);
  return {
    kind,
    data: await GeminiPriceCatalogService.scanAndMatchPriceCatalog({
      fileBase64: base64, mimeType: file.mimeType, fileName: file.name, customModel: model, client, signal,
      manualSupplierName: supplierName?.trim() || undefined,
      existingSuppliers: [...new Set(catalog.flatMap((e) => (e.supplierPrices ?? []).map((offer) => offer.supplierName)))],
      currentCatalog: catalog, dopExchangeRate: resolveAssumptions(active).dopExchangeRate, keepUnpricedRows: true,
    }),
  };
}

// ── Coincidencia y acción sugerida: siempre locales ─────────────────────────────────────────────────────────────────────
const SUGGESTED: Record<ScanMatch, ScanAction> = { exact: 'update', spec: 'update', ambiguous: 'ignore', none: 'create' };
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function matchRow(type: EquipmentType, name: string, brand: string | undefined, catalog: readonly SolarEquipmentItem[], hinted?: SolarEquipmentItem): Pick<ScanRow, 'match' | 'equipmentId' | 'equipmentName'> & { note?: string } {
  const named = catalog.filter((item) => item.type === type && sameName(item.displayName, name));
  if (named.length === 1) return { match: 'exact', equipmentId: named[0].id, equipmentName: named[0].displayName };
  const found = matchEquipment({ type, text: name, brand }, catalog);
  if ((found.kind === 'exact' || found.kind === 'spec') && found.item) return { match: found.kind, equipmentId: found.item.id, equipmentName: found.item.displayName };
  if (found.kind === 'ambiguous')
    return { match: 'ambiguous', note: `Coincide con varios equipos (${found.candidates.slice(0, 3).map((fit) => `${fit.item.displayName}, id ${fit.item.id}`).join('; ')}): indica equipmentId.` };
  // Un enlace propuesto por la lectura sin respaldo local no se da por bueno: queda como candidato a confirmar.
  if (hinted && hinted.type === type)
    return { match: 'ambiguous', equipmentId: hinted.id, equipmentName: hinted.displayName, note: `Posible coincidencia sin verificar: ${hinted.displayName}. Confírmala con equipmentId o crea el equipo.` };
  return { match: 'none' };
}

function buildRows(scanned: ScannedDocument, catalog: readonly SolarEquipmentItem[]): ScanRow[] {
  const evidence = (row: { sourcePage?: number; sourcePages?: number[]; sourceText?: string }) => ({
    ...(row.sourcePage ? { sourcePage: row.sourcePage } : {}),
    ...(row.sourcePages && row.sourcePages.length > 1 ? { sourcePages: [...row.sourcePages] } : {}),
    ...(sanitizeScannedText(row.sourceText, 160) ? { sourceText: sanitizeScannedText(row.sourceText, 160) } : {}),
  });
  if (scanned.kind === 'datasheet') {
    const { data } = scanned;
    return data.variants.map((variant, index): ScanRow => {
      const name = sanitizeScannedText(variant.displayName, 120) ?? `Variante ${index + 1}`;
      const fit = findCatalogMatchForVariant(variant, data.equipmentType, data.brand, [...catalog]);
      const matched = fit
        ? { match: (fit.score >= 1 ? 'exact' : 'spec') as ScanMatch, equipmentId: fit.matchedItem.id, equipmentName: fit.matchedItem.displayName, note: undefined }
        : matchRow(data.equipmentType, name, data.brand, catalog);
      const { note, ...match } = matched;
      return { rowId: `r${index + 1}`, name, type: data.equipmentType, priceUSD: null, ...evidence(variant), ...match, suggestedAction: SUGGESTED[match.match], ...(note ? { warnings: [note] } : {}) };
    });
  }
  return scanned.data.items.map((item, index): ScanRow => {
    const name = sanitizeScannedText(item.extractedModelName, 120) ?? `Fila ${index + 1}`;
    const priced = !item.priceMissing && Number.isFinite(item.priceUSD) && item.priceUSD > 0;
    const { note, ...match } = matchRow(item.equipmentType, name, sanitizeScannedText(item.brand, 60), catalog, catalog.find((e) => e.id === item.matchedEquipmentId));
    const warnings = [
      ...(note ? [note] : []),
      ...(priced ? [] : [`Sin precio importable en el documento${sanitizeScannedText(item.notes, 60) ? ` (${sanitizeScannedText(item.notes, 60)})` : ''}: no se inventa; la fila no se puede aplicar.`]),
      ...(item.sourcePages && item.sourcePages.length > 1 ? [`Aparece en las páginas ${item.sourcePages.join(', ')}: una sola fila.`] : []),
      ...(priced && item.originalCurrency === 'DOP' ? [`Precio original en DOP (${item.originalPrice}), convertido a USD con la tasa de la propuesta.`] : []),
    ];
    return {
      rowId: `r${index + 1}`, name, type: item.equipmentType, priceUSD: priced ? item.priceUSD : null,
      ...(priced && item.originalCurrency ? { originalCurrency: item.originalCurrency, originalPrice: item.originalPrice } : {}),
      ...evidence(item), ...match, suggestedAction: priced ? SUGGESTED[match.match] : 'ignore', ...(warnings.length ? { warnings } : {}),
    };
  });
}

/** Lo que ve la tarjeta de revisión (y, sin la tarjeta, el modelo): resumen y filas compactas. */
export interface ScanSummary {
  scanId: string;
  kind: ScanDocumentKind;
  fileName: string;
  supplierName?: string;
  equipmentType?: EquipmentType;
  brand?: string;
  totalRows: number;
  rows: ScanRow[];
  truncated: boolean;
  counts: { exact: number; spec: number; ambiguous: number; none: number; withoutPrice: number };
  untrusted: string;
}

const scanDocument: NativeHandler = async (args, ctx) => {
  const file = resolveChatFile(args.fileId);
  if (!file) throw new Error(missingChatFileMessage(args.fileId));
  const port = assistantToolPorts().scanDocument;
  if (!port) return { data: { changes: [], results: NO_FIGURES, warnings: [], error: { code: 'not_available', message: 'El escáner de documentos no está disponible en esta superficie: usa los lectores de IA del catálogo.' } } };
  const kind = args.kind as ScanDocumentKind;
  const supplierName = sanitizeScannedText(args.supplierName, 80);
  const read = await port({ file, kind, ...(supplierName ? { supplierName } : {}), signal: ctx.signal });
  if (read.kind !== kind) throw new Error('La lectura no corresponde al tipo de documento pedido.');
  // Un equipo sin precio repetido en otra página es UNA fila (idempotente: el servicio ya lo hace con `keepUnpricedRows`).
  const scanned: ScannedDocument = read.kind === 'price_list' ? { ...read, data: { ...read.data, items: consolidateUnpricedDuplicates(read.data.items) } } : read;
  const rows = buildRows(scanned, visibleAssistantEquipment());
  if (!rows.length) throw new Error('El documento no trae equipos reconocibles.');
  const scanId = `scan-${Date.now().toString(36)}-${(sequence++).toString(36)}`;
  const detectedSupplier = scanned.kind === 'price_list' ? sanitizeScannedText(scanned.data.matchedExistingSupplier || scanned.data.detectedSupplierName, 80) : undefined;
  const draft: ScanDraft = {
    scanId, owner: ctx.owner, kind, fileName: file.name, rows,
    ...(supplierName ?? detectedSupplier ? { supplierName: supplierName ?? detectedSupplier } : {}),
    ...(scanned.kind === 'datasheet' ? { datasheet: structuredClone(scanned.data) } : { priceList: structuredClone(scanned.data) }),
  };
  drafts.set(scanId, draft);
  while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
  const count = (match: ScanMatch) => rows.filter((row) => row.match === match).length;
  const withoutPrice = kind === 'price_list' ? rows.filter((row) => row.priceUSD === null).length : 0;
  const summary: ScanSummary = {
    scanId, kind, fileName: file.name, ...(draft.supplierName ? { supplierName: draft.supplierName } : {}),
    ...(scanned.kind === 'datasheet' ? { equipmentType: scanned.data.equipmentType, brand: sanitizeScannedText(scanned.data.brand, 60) } : {}),
    totalRows: rows.length, rows: rows.slice(0, SCAN_MAX_ROWS), truncated: rows.length > SCAN_MAX_ROWS,
    counts: { exact: count('exact'), spec: count('spec'), ambiguous: count('ambiguous'), none: count('none'), withoutPrice },
    untrusted: SCAN_UNTRUSTED_NOTICE,
  };
  const warnings = [
    ...(scanned.kind === 'datasheet' ? (scanned.data.warnings ?? []).slice(0, 5).map((w) => sanitizeScannedText(w, 200)!).filter(Boolean) : []),
    ...(kind === 'datasheet' ? ['Una ficha técnica no trae precios: priceUSD es null en todas las filas. No inventes ninguno; el equipo se puede guardar sin precio.'] : []),
    ...(withoutPrice ? [`${withoutPrice === 1 ? 'Una fila no trae' : `${withoutPrice} filas no traen`} precio importable: quedan sin precio (null) y no se aplican.`] : []),
  ];
  return {
    data: {
      changes: [], results: NO_FIGURES, warnings,
      data: { scan: summary, next: `Nada se escribió. Resume lo leído y, si el usuario quiere guardarlo, llama a apply_scan_draft con scanId y la acción de cada fila: pide su confirmación en la app.${kind === 'datasheet' ? ' Si ya pidió guardarlo, hazlo ahora: no esperes el precio.' : ''}` },
    },
  };
};

// ── Aplicación ──────────────────────────────────────────────────────────────────────────────────────────────────────────
interface RowDecision { rowId: string; action: ScanAction; equipmentId?: string }
const usd = (value: number) => `US$ ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Las filas elegidas como entrada de los planificadores de los escáneres, contra el catálogo de AHORA. Lanza con el motivo. */
function prepare(draft: ScanDraft, args: Record<string, any>) {
  const decisions = (args.rows as RowDecision[]).filter((decision) => decision.action !== 'ignore');
  if (!decisions.length) throw new Error('Ninguna fila para aplicar: indica update o create en al menos una.');
  if (new Set(decisions.map((d) => d.rowId)).size !== decisions.length) throw new Error('Una fila aparece dos veces: una acción por fila.');
  const picked = decisions.map((decision) => {
    const index = draft.rows.findIndex((row) => row.rowId === decision.rowId);
    if (index < 0) throw new Error(`La fila ${decision.rowId} no existe en ese escaneo.`);
    const row = draft.rows[index];
    let target: SolarEquipmentItem | undefined;
    if (decision.action === 'update') {
      const id = decision.equipmentId ?? (row.match === 'exact' || row.match === 'spec' ? row.equipmentId : undefined);
      if (!id) throw new Error(`«${row.name}» (${row.rowId}) no tiene una coincidencia clara: indica equipmentId (search_equipment) o usa create.`);
      target = findVisibleEquipment(id);
      if (target.type !== row.type) throw new Error(`«${target.displayName}» no es del mismo tipo que «${row.name}».`);
    }
    return { index, row, action: decision.action, target };
  });
  const generic = new Set<string>(Array.isArray(args.setGenericFor) ? args.setGenericFor : []);
  const unknownGeneric = [...generic].find((rowId) => !picked.some((p) => p.row.rowId === rowId));
  if (unknownGeneric) throw new Error(`setGenericFor incluye ${unknownGeneric}, que no está entre las filas a aplicar.`);
  const changes = picked.map(({ row, action, target }) => ({
    label: row.name.slice(0, 80),
    value: draft.kind === 'price_list'
      ? `${action === 'update' ? `precio en ${target!.displayName}` : 'equipo nuevo'} · ${usd(row.priceUSD ?? 0)}${generic.has(row.rowId) ? ' · también precio genérico' : ''}`
      : action === 'update' ? `actualiza ${target!.displayName}` : 'equipo nuevo',
  }));
  const state = store();
  if (draft.kind === 'price_list') {
    const supplier = sanitizeScannedText(args.supplierName, 80) ?? draft.supplierName ?? '';
    if (!supplier) throw new Error('Falta el proveedor de la lista: indica supplierName.');
    const unpriced = picked.find((p) => p.row.priceUSD === null);
    if (unpriced) throw new Error(`«${unpriced.row.name}» (${unpriced.row.rowId}) no trae precio en el documento: no se puede aplicar ni se inventa uno.`);
    if (generic.size && !priceRecordingContext(state)) throw new Error('El precio genérico es de la organización: inicia sesión para fijarlo, o quita setGenericFor.');
    const items = picked.map(({ index, row, action, target }): ExtractedPriceCatalogItem => ({
      ...draft.priceList!.items[index], extractedModelName: row.name, selected: true,
      action: action === 'update' ? 'update_price' : 'create_new', matchedEquipmentId: target?.id, matchedDisplayName: target?.displayName,
    }));
    const plan = planPriceCatalogImport(items, state.equipmentCatalog, supplier, { user: state.syncSettings.currentUser, serverUrl: state.syncSettings.serverUrl });
    const genericItemIds = new Set(picked.filter((p) => generic.has(p.row.rowId)).map((p) => draft.priceList!.items[p.index].id));
    return { kind: 'price_list' as const, plan, supplier, genericItemIds, changes, watch: Object.fromEntries(plan.updates.map((u) => [u.equipmentId, ['supplierPrices']])), title: `Importar ${picked.length === 1 ? 'un precio' : `${picked.length} precios`} de ${supplier}` };
  }
  if (generic.size) throw new Error('Una ficha técnica no trae precios: quita setGenericFor.');
  const byIndex = new Map(picked.map((p) => [p.index, p]));
  const data: ExtractedDatasheetData = {
    ...draft.datasheet!,
    variants: draft.datasheet!.variants.map((variant, index) => {
      const chosen = byIndex.get(index);
      return chosen
        ? { ...variant, selected: true, action: chosen.action === 'update' ? 'update' as const : 'create_new' as const, matchedEquipmentId: chosen.target?.id, matchedDisplayName: chosen.target?.displayName }
        : { ...variant, selected: false };
    }),
  };
  const plan = planDatasheetImport(data, state.equipmentCatalog);
  return { kind: 'datasheet' as const, plan, data, changes, watch: Object.fromEntries(plan.updates.map((u) => [u.id, Object.keys(u.patch)])), title: `Guardar ${picked.length === 1 ? 'un equipo' : `${picked.length} equipos`} de la ficha ${draft.fileName}`.slice(0, 150) };
}

/**
 * Huella de los equipos que el lote actualiza, en lo que el lote lee o escribe (nombre, tipo y los campos tocados): si eso
 * cambia antes de confirmar, o el equipo ya no está, se rechaza. Un sello de sincronización ajeno no la altera.
 */
const targetsFingerprint = (watch: Readonly<Record<string, string[]>>) => fingerprint(Object.keys(watch).sort().map((id) => {
  const item = store().equipmentCatalog.find((e) => e.id === id);
  return [id, item ? pickFields(item, ['displayName', 'type', ...watch[id]].sort()) : null];
}));

const applyScanDraft: NativeHandler = (args, ctx) => {
  requireCatalogWriter();
  const draft = findDraft(ctx.owner, args.scanId);
  if (!draft) throw new Error('Ese escaneo no existe o caducó: vuelve a leer el documento con scan_document.');
  const preview = prepare(draft, args);
  const previewFingerprint = targetsFingerprint(preview.watch);
  const confirmNotice = `${preview.title}: ${preview.changes.length === 1 ? 'una fila' : `${preview.changes.length} filas`} del documento «${draft.fileName}» se escribirán en el catálogo.`;
  return {
    data: {
      changes: [], results: NO_FIGURES, warnings: [],
      data: { scanId: draft.scanId, confirmNotice, rows: preview.changes, next: 'Espera la confirmación del usuario en la app (botón o «sí»): todavía no se escribió nada.' },
    },
    plan: {
      title: preview.title, targetType: 'equipment', changes: preview.changes.slice(0, 20),
      execute() {
        requireCatalogWriter();
        // El catálogo vivo manda: si un equipo del lote cambió (o desapareció) desde la vista previa, no se aplica.
        if (targetsFingerprint(preview.watch) !== previewFingerprint) throw new Error(STALE_PREVIEW_MESSAGE);
        const current = prepare(draft, args);
        if (targetsFingerprint(current.watch) !== previewFingerprint) throw new Error(STALE_PREVIEW_MESSAGE);
        const live = store();
        const priceObservationIds = new Set<string>();
        let before: ReturnType<typeof captureCatalogBatch>;
        let created: string[];
        if (current.kind === 'price_list') {
          const { plan } = current;
          before = captureCatalogBatch(plan.updates.map((u) => ({ id: u.equipmentId, fields: ['supplierPrices'] })), plan.creates.map((item) => ({ id: item.id, fields: [WATCH_ALL_EDITABLE_FIELDS] })));
          for (const item of plan.creates) for (const id of live.addEquipmentItem(item)) priceObservationIds.add(id);
          if (plan.updates.length) for (const id of live.batchUpdateSupplierPrices(plan.updates)) priceObservationIds.add(id);
          const fresh = store();
          if (!isPriceCatalogPlanApplied(plan, fresh.equipmentCatalog)) {
            // Reversión best-effort para no dejar creaciones/actualizaciones parciales sin entrada de deshacer.
            for (const [id, fields] of Object.entries(before.updated)) fresh.updateEquipmentItem(id, structuredClone(fields) as Partial<SolarEquipmentItem>, { recordPrices: false });
            for (const item of plan.creates) store().removeEquipmentItem(item.id);
            for (const id of priceObservationIds) store().voidPriceObservation(id);
            throw new Error(fresh.equipmentSyncFeedback || 'No se pudo aplicar todo el lote. Revisa los permisos y el catálogo.');
          }
          for (const { equipmentId, priceUSD } of genericUpdatesFromImport(plan, current.genericItemIds)) {
            const source = fresh.pricePending.observations.find((entry) => priceObservationIds.has(entry.id) && entry.equipmentId === equipmentId);
            const id = fresh.setGenericPrice(equipmentId, priceUSD, 'ai_scan', { derivedFromId: source?.id, supplierName: current.supplier, supplierOfferId: source?.supplierOfferId });
            if (id) priceObservationIds.add(id);
          }
          created = plan.creates.map((item) => item.id);
        } else {
          const updates = current.plan.updates.map((u) => ({ id: u.id, fields: Object.keys(u.patch) }));
          const pending = captureCatalogBatch(updates, []);
          const receipt = saveDatasheetLocally(current.data);
          created = receipt.ids.filter((id) => !pending.updated[id]);
          before = { ...pending, created: Object.fromEntries(created.map((id) => [id, [WATCH_ALL_EDITABLE_FIELDS]])) };
        }
        const equipmentIds = [...Object.keys(before.updated), ...created];
        return {
          targetId: equipmentIds[0],
          data: {
            changes: [], results: NO_FIGURES, warnings: [],
            data: { scanId: draft.scanId, applied: { updated: Object.keys(before.updated).length, created: created.length, genericPrices: current.kind === 'price_list' ? current.genericItemIds.size : 0 }, equipmentIds },
          },
          changes: current.changes.slice(0, 20),
          undo: { op: 'catalog' as const, before: before as unknown as Record<string, unknown>, afterFingerprint: catalogBatchFingerprint(before), ...(priceObservationIds.size ? { priceObservationIds: [...priceObservationIds] } : {}) },
          activity: ctx.turnId ? { turnId: ctx.turnId } : undefined,
        };
      },
    },
  };
};

export const SCAN_HANDLERS: Record<string, NativeHandler> = { scan_document: scanDocument, apply_scan_draft: applyScanDraft };
