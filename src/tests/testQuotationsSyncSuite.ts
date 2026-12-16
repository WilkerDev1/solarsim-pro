// Cotizaciones con el store real: numeración local, bloqueos, transiciones, enlaces, persistencia y espacios; la
// sincronización contra una API sintética alineada con server/src/modules/quotations.ts; y la compatibilidad de
// `dismissedSourceDocuments` con la API 2.10.0 y la nueva.
import { createHash } from 'node:crypto';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { hydrateSimulationStore } from '../store/persistence/hydrateSimulationStore';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { captureWorkspace, changeWorkspace } from '../store/sync/organizationWorkspace';
import { canonicalQuotationContent, forgetQuotationApiSupport, keepLocalOnlyFields, planQuotationPush, sameQuotationContent } from '../store/sync/quotationContent';
import { contentEqual } from '../store/sync/projectDifferences';
import type { SimulationStore } from '../store/types';
import { assumptionFields } from '../../shared/assumptions';
import { canTransitionQuotation, emptyQuotationContent, formatQuotationNumber, quotationNumberYear, validateQuotationContent, validateQuotationSignature, validateQuotationTemplate } from '../../shared/quotations';
import { isAssetRef } from '../../shared/documentAssets';
import { localIsoDate } from '../utils/localDate';
import { quotationSyncIssue } from '../utils/quotationSummary';
import { syncQuotationsOnOpen } from '../features/quotations/hubSync';
import { quotationEditorActions } from '../features/quotations/editorActions';
import { QuotationSyncService } from '../services/quotationSyncService';
import { DocumentAssetService } from '../services/documentAssetService';
import { PDFAttachmentStorage } from '../services/pdfAttachmentStorage';
import { ClientSyncService } from '../services/clientSyncService';
import { QuotationLibrarySyncService } from '../services/quotationLibrarySyncService';
import { checkDocumentDataUrl } from '../../shared/fileSignatures';
import { emptyQuotationLibrary, type LibraryKind } from '../types/quotationLibrary';
import type { QuotationContent, QuotationLine, QuotationRecord } from '../types/quotation';
import { installLockingApi, type LockingApiOptions } from './quotationLockingApi';
import { assert, eq, isolateStore, json, onReset, pick, section, suite } from './support/testKitB';

const done = suite('Quotations sync');
isolateStore(store);
const readAttachment = PDFAttachmentStorage.getAttachment;
onReset(() => {
  QuotationSyncService.setTransportFactory(null); ClientSyncService.setTransportFactory(null); DocumentAssetService.setTransportFactory(null); QuotationLibrarySyncService.setTransportFactory(null);
  PDFAttachmentStorage.getAttachment = readAttachment; forgetQuotationApiSupport();
});
const api = () => store.getState();
const find = (id: string) => api().quotations.find((q) => q.id === id)!;
const printed = { name: 'Cliente impreso', attention: '', taxId: '', phone: '', email: '', address: '' };
/** Lo que guarda `createQuotationRecord` (una cotización nueva va dirigida a un cliente). */
const printedNew = { ...printed, role: 'cliente' as const };

await section('store local: numeración, bloqueos, enlaces, persistencia y espacios', () => {
  const today = localIsoDate(), year = Number(today.slice(0, 4));
  const number = (sequence: number) => `COT-${year}-${String(sequence).padStart(4, '0')}`;
  const line = (id: string, extra: Partial<QuotationLine> = {}): QuotationLine => ({ id, kind: 'item', description: 'Panel 550 W', quantity: 2, unit: 'UD', unitPriceCents: 1_500_000, discountPct: 0, taxable: true, ...extra });
  api().setSyncSettings({ currentUser: null, authToken: null, autoSyncEnabled: false });
  store.setState({ quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationNumberCounters: {}, clients: [], clientChanges: {}, clientDeletionQueue: [], folders: [], folderChanges: {}, folderDeletionQueue: [] });
  // Sin cuenta: fecha de hoy, tasa efectiva de las propuestas nuevas, vendedor del store y número local al crear.
  const created = api().createQuotationRecord({ client: { name: 'Hotel Las Palmas', attention: '', taxId: '', phone: '', email: '', address: '' } });
  assert.ok(created.ok, !created.ok ? created.error : '');
  const first = created.quotation;
  assert.match(first.id, /^quotation-/);
  eq(pick(first, 'status', 'issueDate', 'exchangeRate', 'seller', 'number', 'version', 'baseVersion'), { status: 'draft', issueDate: today, exchangeRate: assumptionFields(undefined, api().defaultSimulationSettings).specs.dopExchangeRate,
    seller: api().localUserProfile.name, number: number(1), version: 0, baseVersion: 0 });
  eq([api().quotationChanges[first.id].baseVersion, api().quotationNumberCounters], [0, { [String(year)]: 1 }]);
  const forced = api().createQuotationRecord({ status: 'issued' });
  assert.ok(forced.ok && forced.quotation.status === 'draft', 'una nueva siempre es borrador');
  assert.equal(api().quotations.at(-1)!.number, number(2));
  eq([api().createQuotationRecord({ exchangeRate: 0 }).ok, api().quotations.length, api().createQuotationRecord({ clientId: 'client-missing' }).ok], [false, 2, false], 'contenido inválido y cliente desconocido');
  // Editar valida, nunca cambia el estado ni el número e ignora claves desconocidas.
  const edited = api().updateQuotationRecord(first.id, { items: [line('l1')], notes: '  Entrega en 15 días ', status: 'issued' });
  assert.ok(edited.ok);
  eq(pick(edited.quotation, 'status', 'notes', 'number'), { status: 'draft', notes: 'Entrega en 15 días', number: number(1) });
  eq([api().updateQuotationRecord(first.id, { items: [line('l1', { quantity: -1 })] }).ok, api().updateQuotationRecord('missing', { notes: 'x' }).ok], [false, false]);
  // Transiciones con las reglas compartidas; emitir exige contenido válido como emitida; emitida = bloqueada.
  const emptyDraft = api().quotations[1];
  eq([api().setQuotationStatus(first.id, 'accepted').ok, api().setQuotationStatus(emptyDraft.id, 'issued').ok, api().quotations[1].status], [false, false, 'draft']);
  const issued = api().setQuotationStatus(first.id, 'issued');
  assert.ok(issued.ok && issued.quotation.status === 'issued');
  eq([api().setQuotationStatus(first.id, 'issued').ok, api().updateQuotationRecord(first.id, { notes: 'Cambio tardío' }).ok, api().quotations[0].notes], [false, false, 'Entrega en 15 días']);
  for (const step of [() => api().setQuotationStatus(first.id, 'draft'), () => api().updateQuotationRecord(first.id, { notes: 'Cambio tras reabrir' }), () => api().setQuotationStatus(first.id, 'issued'),
    () => api().setQuotationStatus(first.id, 'accepted')]) assert.ok(step().ok, 'reabrir → editar → emitir → aceptar');
  assert.equal(api().setQuotationStatus(first.id, 'draft').ok, false, 'accepted → draft no es transición');
  assert.ok(api().setQuotationStatus(first.id, 'void').ok);
  assert.equal(api().setQuotationStatus(first.id, 'draft').ok, false, 'anulada es final');
  // Duplicar: id y número nuevos, borrador, hoy, sin la vigencia vencida; el origen no cambia.
  store.setState((s) => ({ quotations: s.quotations.map((q) => (q.id === first.id ? { ...q, issueDate: '2025-01-02', validUntil: '2025-01-10' } : q)) }));
  const copy = api().duplicateQuotationRecord(first.id);
  assert.ok(copy.ok && copy.quotation.id !== first.id);
  eq([pick(copy.quotation, 'status', 'issueDate', 'validUntil', 'number'), copy.quotation.items, find(first.id).status], [{ status: 'draft', issueDate: today, validUntil: null, number: number(3) }, api().quotations[0].items, 'void']);
  const future = `${year + 1}-12-31`;
  assert.ok(api().updateQuotationRecord(copy.quotation.id, { validUntil: future }).ok);
  const copy2 = api().duplicateQuotationRecord(copy.quotation.id);
  assert.ok(copy2.ok && copy2.quotation.validUntil === future, 'una vigencia no vencida se conserva');
  // Borrar nunca reutiliza un número local; el comando guarda una copia por si la API lo rechaza.
  eq([api().deleteQuotationRecord(copy2.quotation.id), api().deleteQuotationRecord(copy2.quotation.id).ok, api().quotations.some((q) => q.id === copy2.quotation.id), api().quotationChanges[copy2.quotation.id]], [{ ok: true }, false, false, undefined]);
  const queued = api().quotationDeletionQueue.at(-1)!;
  eq([pick(queued, 'id', 'ownerId', 'baseVersion'), queued.quotation?.id], [{ id: copy2.quotation.id, ownerId: undefined, baseVersion: 0 }, copy2.quotation.id]);
  const afterDelete = api().createQuotationRecord();
  assert.ok(afterDelete.ok && afterDelete.quotation.number === number(5), 'la secuencia 4 era de la borrada');
  const numbers = api().quotations.map((q) => q.number);
  assert.equal(new Set(numbers).size, numbers.length, 'sin números repetidos');
  // Enlaces opcionales a cliente y carpeta; el cliente impreso nunca se reescribe; una bloqueada conserva sus enlaces.
  const client = api().createClientRecord({ name: 'Cliente del directorio', phone: '809-555-0000' });
  assert.ok(client.ok);
  const folder = api().createFolder('Cotizaciones 2026')!, draftId = copy.quotation.id, printedBefore = find(draftId).client;
  eq(api().linkQuotationToClient(draftId, client.client.id), { ok: true });
  eq([find(draftId).clientId, find(draftId).client], [client.client.id, printedBefore], 'enlazar nunca reescribe el cliente impreso');
  eq([api().linkQuotationToClient(draftId, 'client-unknown').ok, api().linkQuotationToClient('missing', client.client.id).ok], [false, false]);
  eq(api().moveQuotationToFolder(draftId, folder.id), { ok: true });
  eq([find(draftId).folderId, api().moveQuotationToFolder(draftId, 'folder-unknown').ok, api().linkQuotationToClient(first.id, client.client.id).ok], [folder.id, false, false]);
  // Espacio local (sin cascada de la API): borrar cliente o carpeta quita el enlace de todas, también de las bloqueadas.
  const issuedLinked = api().createQuotationRecord({ client: { name: 'Cliente impreso', attention: '', taxId: '', phone: '', email: '', address: '' }, items: [line('l9')] });
  const tempClient = api().createClientRecord({ name: 'Temporal' }), tempFolder = api().createFolder('Temporal')!;
  assert.ok(issuedLinked.ok && tempClient.ok);
  assert.ok(api().linkQuotationToClient(issuedLinked.quotation.id, tempClient.client.id).ok && api().moveQuotationToFolder(issuedLinked.quotation.id, tempFolder.id).ok && api().setQuotationStatus(issuedLinked.quotation.id, 'issued').ok);
  assert.equal(api().deleteClientRecord(tempClient.client.id), true);
  api().deleteFolder(tempFolder.id);
  eq(pick(find(issuedLinked.quotation.id), 'clientId', 'folderId', 'status'), { clientId: undefined, folderId: undefined, status: 'issued' });
  assert.equal(find(issuedLinked.quotation.id).client.name, 'Cliente impreso');
  assert.equal(api().deleteClientRecord(client.client.id), true);
  eq([find(draftId).clientId, find(draftId).client], [undefined, printedBefore]);
  api().deleteFolder(folder.id);
  assert.equal(find(draftId).folderId, undefined);
  assert.ok(api().moveQuotationToFolder(draftId, null).ok, 'desenlazar lo ya desenlazado es inocuo');
  // Persistencia: serializar → hidratar conserva cotizaciones, colas, cursor y contador.
  store.setState({ quotationSyncCursor: { scope: 'local', serverTimestamp: '2026-11-01T00:00:00.000Z' } });
  const serialized = serializeSimulationStore(api());
  eq([serialized.quotations.length, !!serialized.quotationChanges[draftId], serialized.quotationDeletionQueue.length, serialized.quotationSyncCursor, serialized.quotationNumberCounters],
    [api().quotations.length, true, 1, { scope: 'local', serverTimestamp: '2026-11-01T00:00:00.000Z' }, { [String(year)]: 6 }]);
  const keys = ['quotations', 'quotationChanges', 'quotationDeletionQueue', 'quotationSyncCursor', 'quotationNumberCounters'] as const;
  const before = structuredClone(pick(api(), ...keys));
  const restored = { ...store.getState(), ...JSON.parse(JSON.stringify(serialized)) } as SimulationStore;
  hydrateSimulationStore(restored);
  eq(pick(restored, ...keys), JSON.parse(JSON.stringify(before)));
  // Espacios: lo local nunca pasa a una organización y vuelve al cerrar sesión.
  assert.equal(captureWorkspace(api()).quotations?.length, before.quotations.length);
  const editor = { id: 'editor', name: 'Editora', email: 'e@example.invalid', role: 'EDITOR' as const, organizationId: 'org-q' };
  const orgSession = { ...api().syncSettings, serverUrl: 'https://quotations-store.invalid', currentUser: editor, authToken: 'synthetic' };
  const orgWorkspace = changeWorkspace(api(), orgSession);
  eq(pick(orgWorkspace, ...keys), { quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationNumberCounters: {} });
  store.setState({ ...orgWorkspace, syncSettings: orgSession });
  // Con sesión, el número espera al servidor.
  const orgDraft = api().createQuotationRecord();
  assert.ok(orgDraft.ok);
  eq([pick(orgDraft.quotation, 'number', 'organizationId', 'seller'), api().quotationNumberCounters], [{ number: null, organizationId: 'org-q', seller: 'Editora' }, {}]);
  const orgCopy = api().duplicateQuotationRecord(orgDraft.quotation.id);
  assert.ok(orgCopy.ok && orgCopy.quotation.number === null);
  // Duplicar: una carpeta borrada en el servidor no es destino (la API rechaza su id); una viva se conserva.
  const live = api().createFolder('Viva')!, gone = api().createFolder('Borrada en el servidor')!;
  for (const target of [live, gone]) {
    assert.ok(api().moveQuotationToFolder(orgDraft.quotation.id, target.id).ok);
    if (target === gone) store.setState((s) => ({ folderChanges: { ...s.folderChanges, [gone.id]: { ...s.folderChanges[gone.id], serverDeleted: true } } }));
    const duplicated = api().duplicateQuotationRecord(orgDraft.quotation.id);
    assert.ok(duplicated.ok && duplicated.quotation.folderId === (target === live ? live.id : undefined), target.name);
    store.setState((s) => ({ quotations: s.quotations.filter((q) => q.id !== duplicated.quotation.id) }));
  }
  assert.ok(api().moveQuotationToFolder(orgDraft.quotation.id, null).ok);
  // Un lector no escribe.
  api().setSyncSettings({ currentUser: { ...editor, role: 'LECTOR' } });
  eq([api().createQuotationRecord().ok, api().updateQuotationRecord(orgDraft.quotation.id, { notes: 'x' }).ok, api().deleteQuotationRecord(orgDraft.quotation.id).ok], [false, false, false]);
  api().setSyncSettings({ currentUser: editor });
  const back = changeWorkspace(api(), { ...orgSession, currentUser: null, authToken: null });
  eq([back.quotations, back.quotationNumberCounters], [before.quotations, before.quotationNumberCounters], 'las locales vuelven al cerrar sesión');
  assert.equal(Object.values(back.organizationWorkspaces ?? {}).find((w) => w.quotations?.some((q) => q.id === orgDraft.quotation.id))?.quotations?.length, 2, 'las de la organización se archivan con su espacio');
});

await section('sincronización contra la API sintética', async () => {
  const serverUrl = 'https://quotations-sync.invalid';
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  let clock = Date.parse('2026-11-01T00:00:00.000Z');
  const tick = () => new Date(++clock).toISOString();
  type Row = { record: QuotationRecord; changedAt: string };
  let rows = new Map<string, Row>(), tombstones = new Map<string, { changedAt: string; version: number }>(), sequences = new Map<number, number>();
  let online = true, dropResponseFor: string | null = null, holdList: Promise<void> | null = null, forbidDelete = false;
  let onPut: ((id: string) => void) | null = null;
  let failNextPut: { status: number; error: string; code?: string; missing?: string[] } | null = null;
  const invalidClients = new Set<string>(), invalidFolders = new Set<string>(), calls: string[] = [];
  const reply = (value: unknown, status = 200) => Response.json(value, { status });
  const strip = ({ status: _s, ...rest }: QuotationContent) => rest;
  const hasInlineImage = (c: QuotationContent) => (!!c.issuer?.logo && !isAssetRef(c.issuer.logo)) || (c.attachments ?? []).some((a) => !!a.thumbnailDataUrl && !isAssetRef(a.thumbnailDataUrl));
  const reset = () => { rows = new Map(); tombstones = new Map(); sequences = new Map(); calls.length = 0; dropResponseFor = null; holdList = null; online = true; forbidDelete = false; invalidClients.clear(); invalidFolders.clear(); };
  // Mismo orden que la API: validación 400 → imágenes en línea → versión/id borrado 409 → estado inicial y transición → bloqueo → cliente → carpeta.
  const serverPut = (id: string, baseVersion: number, raw: QuotationContent): Response => {
    const current = rows.get(id)?.record;
    const validated = validateQuotationContent(raw);
    if (!validated.ok) return reply({ error: validated.error }, 400);
    const content = validated.value;
    if (hasInlineImage(content)) return reply({ error: 'Imágenes en línea no admitidas', code: 'inline_image_not_allowed' }, 400);
    if (tombstones.has(id) || (current?.version ?? 0) !== baseVersion) return reply({ error: 'La cotización cambió', quotation: tombstones.has(id) ? null : current ?? null }, 409);
    if (!current && content.status !== 'draft' && content.status !== 'issued') return reply({ error: 'Una cotización nueva es borrador o emitida', code: 'invalid_transition' }, 400);
    if (current && content.status !== current.status && !canTransitionQuotation(current.status, content.status)) return reply({ error: 'Transición no permitida', code: 'invalid_transition' }, 400);
    if (current && current.status !== 'draft') { // lo bloqueado se compara sin el estado
      const stored = validateQuotationContent(current);
      if (!stored.ok || !contentEqual(strip(content), strip(stored.value))) return reply({ error: 'La cotización está bloqueada', code: 'quotation_locked' }, 400);
    }
    if (content.clientId && invalidClients.has(content.clientId)) return reply({ error: 'Cliente inválido', code: 'invalid_client', reason: 'invalid_client', quotation: current ?? null }, 409);
    if (content.folderId && invalidFolders.has(content.folderId)) return reply({ error: 'Carpeta inválida', code: 'invalid_folder', reason: 'invalid_folder', quotation: current ?? null }, 409);
    let number = current?.number ?? null;
    if (!current) { const year = quotationNumberYear(content.issueDate), next = (sequences.get(year) ?? 0) + 1; sequences.set(year, next); number = formatQuotationNumber(year, next); }
    const changedAt = tick(), version = (current?.version ?? 0) + 1;
    const record: QuotationRecord = { ...content, id, number, organizationId: user.organizationId, version, baseVersion: version, createdById: current?.createdById ?? user.id,
      createdBy: current?.createdBy ?? user.name, createdAt: current?.createdAt ?? changedAt, updatedAt: changedAt };
    rows.set(id, { record, changedAt });
    return reply({ success: true, quotation: record });
  };
  /** Otro miembro escribe directamente en el servidor; un borrado deja la fila con la versión subida. */
  const teammateWrite = (id: string, edit: (q: QuotationRecord) => Partial<QuotationRecord>) => {
    const row = rows.get(id)!, changedAt = tick();
    rows.set(id, { record: { ...row.record, ...edit(row.record), version: row.record.version + 1, baseVersion: row.record.version + 1, updatedAt: changedAt }, changedAt });
  };
  const teammateDelete = (id: string) => { const version = rows.get(id)!.record.version + 1; rows.delete(id); tombstones.set(id, { changedAt: tick(), version }); };
  /** Cascada del borrado de cliente/carpeta (`unlinkQuotations`): quita el enlace y sube la versión. */
  const serverUnlink = (field: 'clientId' | 'folderId', linked: string) => {
    for (const [id, row] of rows) if (row.record[field] === linked) teammateWrite(id, (q) => { const { [field]: _gone, ...rest } = q; return { ...rest, [field]: undefined }; });
  };
  QuotationSyncService.setTransportFactory((url, token) => async (path, init = {}) => {
    assert.equal(url, serverUrl, 'solo el servidor de la sesión');
    assert.equal(token(), 'synthetic');
    const method = init.method || 'GET';
    calls.push(`${method} ${path}`);
    if (!online) throw new Error('Sin conexión');
    if (method === 'GET') {
      const since = new URLSearchParams(path.replace(/^\?/, '')).get('since');
      const serverTimestamp = tick();
      const quotations = [...rows.values()].filter((r) => !since || r.changedAt > since).map((r) => structuredClone(r.record));
      const deletedIds = [...tombstones.entries()].filter(([, t]) => !since || t.changedAt > since).map(([id]) => id);
      if (holdList) await holdList;
      return reply({ success: true, quotations, deletedIds, serverTimestamp });
    }
    const id = decodeURIComponent(path.slice(1).split('?')[0]);
    if (method === 'DELETE') {
      if (forbidDelete) return reply({ error: 'Permisos insuficientes' }, 403);
      const baseVersion = Number(new URLSearchParams(path.split('?')[1]).get('baseVersion'));
      const current = rows.get(id)?.record, tombstone = tombstones.get(id);
      if (!current && !tombstone) return reply({ error: 'Cotización no encontrada' }, 404);
      if ((current?.version ?? tombstone!.version) !== baseVersion) return reply({ error: 'La cotización cambió', quotation: current ?? null }, 409);
      if (current) teammateDelete(id);
      return reply({ success: true });
    }
    const body = JSON.parse(String(init.body));
    eq(Object.keys(body).sort(), ['baseVersion', 'content']);
    const response = serverPut(id, body.baseVersion, body.content);
    onPut?.(id);
    if (failNextPut) { const { status, ...rest } = failNextPut; failNextPut = null; return reply(rest, status); }
    if (id === dropResponseFor) { dropResponseFor = null; throw new Error('Conexión interrumpida tras enviar'); }
    return response;
  });
  const line = (id: string): QuotationLine => ({ id, kind: 'item', description: 'Inversor 10 kW', quantity: 1, unit: 'UD', unitPriceCents: 9_000_000, discountPct: 0, taxable: true });
  const begin = () => {
    reset();
    api().setSyncSettings({ serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
    store.setState({ quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationNumberCounters: {}, quotationSyncFeedback: null });
  };
  const sync = () => api().syncQuotationsWithServer();
  const ok = async (expected = true, label = '') => assert.equal((await sync()).success, expected, label);
  const create = (content: Partial<QuotationContent> = {}) => { const result = api().createQuotationRecord({ client: printed, ...content }); assert.ok(result.ok); return result.quotation.id; };
  const puts = () => calls.filter((c) => c.startsWith('PUT'));
  const change = (id: string) => api().quotationChanges[id];
  const has = (id: string) => api().quotations.some((q) => q.id === id);
  const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const ASSET = `asset:sha256:${'a'.repeat(64)}`;

  // 1. Creada sin conexión con sesión: número null → sincroniza → el número del servidor queda y nunca cambia.
  begin();
  online = false;
  const created = api().createQuotationRecord({ client: printed, items: [line('l1')] });
  assert.ok(created.ok && created.quotation.number === null);
  const id = created.quotation.id;
  await ok(false);
  assert.ok(api().quotationSyncFeedback && find(id).number === null);
  online = true;
  calls.length = 0;
  await ok();
  eq(calls, ['GET ', `PUT /${encodeURIComponent(id)}`], 'la primera descarga es completa (sin cursor)');
  const assigned = find(id).number;
  eq([assigned, find(id).version, change(id), api().quotationSyncFeedback, !!api().quotationSyncCursor?.serverTimestamp], [formatQuotationNumber(Number(created.quotation.issueDate.slice(0, 4)), 1), 1, undefined, null, true]);
  assert.ok(api().updateQuotationRecord(id, { notes: 'Edición posterior' }).ok && change(id).baseVersion === 1);
  await ok();
  eq([find(id).number, rows.get(id)!.record.notes], [assigned, 'Edición posterior'], 'el número nunca cambia');

  // 2. La siguiente descarga usa `since` y aplica solo cambios y deletedIds; un delta vacío conserva la referencia.
  const other = create();
  await sync();
  const cursor = api().quotationSyncCursor!.serverTimestamp;
  teammateWrite(id, () => ({ notes: 'Cambio de otro miembro' }));
  teammateDelete(other);
  const unchanged = find(id);
  calls.length = 0;
  await ok();
  eq([calls, find(id).notes, find(id).version, has(other), api().quotationSyncCursor!.serverTimestamp !== cursor], [[`GET ?since=${encodeURIComponent(cursor)}`], 'Cambio de otro miembro', unchanged.version + 1, false, true]);
  const kept = api().quotations;
  await ok();
  assert.equal(api().quotations, kept, 'un delta vacío conserva la misma colección');

  // 3a. Recibo perdido con el mismo contenido en el servidor: se reconoce sin segunda escritura.
  const lost = create({ notes: 'Recibo perdido' });
  dropResponseFor = lost;
  await ok(false, 'el PUT llegó pero su respuesta no');
  assert.ok(rows.has(lost) && find(lost).number === null);
  calls.length = 0;
  await ok();
  eq([puts(), find(lost).number, find(lost).version, change(lost)], [[], rows.get(lost)!.record.number, 1, undefined]);
  // 3b. Recibo perdido y el contenido cambió entretanto: conflicto, nunca se reconoce.
  const lost2 = create({ notes: 'Primera versión' });
  dropResponseFor = lost2;
  await sync();
  assert.ok(api().updateQuotationRecord(lost2, { notes: 'Segunda versión local' }).ok);
  await ok(false);
  assert.equal(change(lost2).serverQuotation?.notes, 'Primera versión');
  api().resolveQuotationConflict(lost2, 'keep_local');
  assert.equal(change(lost2).baseVersion, 1);
  await ok();
  eq([rows.get(lost2)!.record.notes, find(lost2).number], ['Segunda versión local', rows.get(lost2)!.record.number]);

  // 4. Conflicto de versión (409) resuelto en ambos sentidos; sin resolver no se reenvía.
  teammateWrite(id, () => ({ notes: 'Servidor A' }));
  assert.ok(api().updateQuotationRecord(id, { notes: 'Local A' }).ok);
  await ok(false);
  assert.equal(change(id).serverQuotation?.notes, 'Servidor A');
  assert.match(api().quotationSyncFeedback!, /cotizaci/i);
  assert.equal(find(id).notes, 'Local A', 'la copia local espera a que se elija');
  calls.length = 0;
  await ok(false);
  eq(puts(), []);
  api().resolveQuotationConflict(id, 'keep_local');
  await ok();
  assert.equal(rows.get(id)!.record.notes, 'Local A');
  teammateWrite(id, () => ({ notes: 'Servidor B' }));
  assert.ok(api().updateQuotationRecord(id, { notes: 'Local B (se descarta)' }).ok);
  await sync();
  api().resolveQuotationConflict(id, 'accept_server');
  eq([find(id).notes, find(id).number, change(id)], ['Servidor B', assigned, undefined]);
  await ok();

  // 5. Borrada en el servidor con una edición local pendiente: conflicto de borrado; el id nunca revive.
  const doomed = create({ notes: 'Antes' });
  await sync();
  const doomedNumber = find(doomed).number;
  teammateDelete(doomed);
  assert.ok(api().updateQuotationRecord(doomed, { notes: 'Edición sin conexión' }).ok);
  calls.length = 0;
  await ok(false);
  eq([puts(), change(doomed).serverDeleted, find(doomed).notes], [[], true, 'Edición sin conexión'], 'nunca se envía a un id borrado');
  api().resolveQuotationConflict(doomed, 'keep_local');
  assert.ok(!has(doomed));
  const revived = api().quotations.find((q) => q.notes === 'Edición sin conexión')!;
  eq([revived.id !== doomed, revived.number, revived.version], [true, null, 0], 'lo conservado es una cotización nueva sin número');
  await ok();
  assert.ok(!rows.has(doomed) && tombstones.has(doomed) && find(revived.id).number && find(revived.id).number !== doomedNumber);
  const doomed2 = create();
  await sync();
  teammateDelete(doomed2);
  api().updateQuotationRecord(doomed2, { notes: 'Se descarta' });
  await sync();
  api().resolveQuotationConflict(doomed2, 'accept_server');
  eq([has(doomed2), change(doomed2)], [false, undefined], 'descartar quita la copia local');

  // 6. Emitida, reabierta, editada y emitida de nuevo sin conexión: reabrir y después editar + emitir; sin ediciones, nada.
  const flow = create({ items: [line('l1')] });
  assert.ok(api().setQuotationStatus(flow, 'issued').ok);
  await ok(true, 'un borrador se edita y emite en el mismo PUT');
  assert.equal(rows.get(flow)!.record.status, 'issued');
  assert.ok(api().setQuotationStatus(flow, 'draft').ok && api().updateQuotationRecord(flow, { notes: 'Corrección tras reabrir' }).ok && api().setQuotationStatus(flow, 'issued').ok);
  calls.length = 0;
  await ok();
  eq([puts().length, pick(rows.get(flow)!.record, 'status', 'notes'), change(flow)], [2, { status: 'issued', notes: 'Corrección tras reabrir' }, undefined]);
  assert.ok(api().setQuotationStatus(flow, 'draft').ok && api().setQuotationStatus(flow, 'issued').ok);
  calls.length = 0;
  await ok();
  eq([puts(), change(flow)], [[], undefined]);

  // 7. Un 400 quotation_locked es un error visible de esa cotización y no se reintenta en bucle.
  teammateWrite(flow, () => ({ status: 'accepted' }));
  await sync();
  assert.equal(find(flow).status, 'accepted');
  store.setState((s) => ({ quotations: s.quotations.map((q) => (q.id === flow ? { ...q, status: 'issued' as const, notes: 'Forzado' } : q)),
    quotationChanges: { ...s.quotationChanges, [flow]: { revision: 'forced', ownerId: user.id, baseVersion: find(flow).version } } }));
  await ok(false);
  const rejected = change(flow).rejected;
  assert.ok(rejected && ['quotation_locked', 'invalid_transition'].includes(rejected.code!), JSON.stringify(rejected));
  calls.length = 0;
  await ok(false);
  await ok(false);
  eq(puts(), [], 'sin bucle de reintentos');
  assert.match(api().quotationSyncFeedback!, /cotizaci/i);
  api().resolveQuotationConflict(flow, 'accept_server');
  assert.equal(change(flow), undefined);
  await ok();
  eq([find(flow).status, find(flow).notes], ['accepted', rows.get(flow)!.record.notes], 'descartar restaura la copia del servidor');

  // 8. Imágenes como referencias: una imagen que no se pudo subir nunca viaja como hueco vacío.
  let assetsOnline = false;
  const uploadedAssets = new Map<string, string>();
  DocumentAssetService.setTransportFactory(() => async (_path, init = {}) => {
    if (!assetsOnline) throw new Error('Sin conexión con los activos');
    const { content } = JSON.parse(String(init.body));
    const hash = createHash('sha256').update(content, 'utf8').digest('hex');
    uploadedAssets.set(hash, content);
    return Response.json({ success: true, sha256: hash, ref: `asset:sha256:${hash}` });
  });
  const LOGO_REF = `asset:sha256:${createHash('sha256').update(LOGO, 'utf8').digest('hex')}`;
  const imaged = create({ issuer: { name: 'Emisor', taxId: '', address: '', phone: '', email: '', website: '', logo: LOGO }, attachments: [
    { id: 'a1', fileName: 'ficha.pdf', fileSize: 10, pageCount: 1, title: 'Ficha', uploadedAt: '2026-11-01', mode: 'related', origin: 'manual', thumbnailDataUrl: LOGO },
    { id: 'a2', fileName: 'plano.pdf', fileSize: 10, pageCount: 1, title: 'Plano', uploadedAt: '2026-11-01', mode: 'related', origin: 'manual', thumbnailDataUrl: ASSET }] });
  calls.length = 0;
  await ok(false, 'el logo no se pudo subir: la cotización espera');
  assert.ok(!rows.has(imaged), 'nunca se publica con el logo vacío');
  assert.match(change(imaged).assetsPending!, /No se pudo subir/);
  assert.equal(change(imaged).rejected, undefined, 'no es un rechazo permanente');
  assetsOnline = true;
  await ok(true, 'la siguiente pasada sube y publica');
  const sent = rows.get(imaged)!.record;
  eq([sent.issuer.logo, sent.attachments[0].thumbnailDataUrl, sent.attachments[1].thumbnailDataUrl, uploadedAssets.get(LOGO_REF.slice(13))], [LOGO_REF, LOGO_REF, ASSET, LOGO]);
  eq([find(imaged).issuer.logo, find(imaged).attachments[0].thumbnailDataUrl, change(imaged)], [LOGO, LOGO, undefined], 'la copia local conserva su logo tras el recibo');
  teammateWrite(imaged, () => ({ notes: 'Nota del equipo' }));
  await sync();
  eq([find(imaged).notes, find(imaged).issuer.logo], ['Nota del equipo', LOGO], 'una descarga posterior también conserva la imagen local');
  await ok();
  // Ya confirmada por el servidor (en la base): una subida posterior que falla nunca la borra.
  assetsOnline = false;
  DocumentAssetService.setTransportFactory(() => async () => { throw new Error('Sin conexión con los activos'); });
  assert.ok(api().updateQuotationRecord(imaged, { notes: 'Otra edición' }).ok);
  await ok();
  assert.equal(rows.get(imaged)!.record.issuer.logo, LOGO_REF, 'se reenvía la referencia confirmada, nunca vacía');
  // Al servidor le falta un activo referido (unknown_document_asset): reintentable, nunca rechazo permanente.
  failNextPut = { status: 400, error: 'La cotización usa un archivo que el servidor no tiene.', code: 'unknown_document_asset' };
  assert.ok(api().updateQuotationRecord(imaged, { notes: 'Tras perder un activo' }).ok);
  await ok(false);
  assert.equal(change(imaged).rejected, undefined);
  assert.match(change(imaged).assetsPending!, /se volverá a subir/);
  await ok(true, 'se reintenta en la siguiente pasada');
  assert.equal(rows.get(imaged)!.record.notes, 'Tras perder un activo');
  // Sin los bytes del adjunto en este equipo ningún reintento ayuda: rechazo visible, sin prometer reintento.
  assert.ok(api().updateQuotationRecord(imaged, { attachments: [...find(imaged).attachments, { id: 'lost', fileName: 'perdido.pdf', fileSize: 10, pageCount: 1, title: 'Perdido', uploadedAt: '2026-11-01', mode: 'include', origin: 'manual', assetId: `asset:sha256:${'9'.repeat(64)}` }] }).ok);
  failNextPut = { status: 400, error: 'Falta un archivo', code: 'unknown_document_asset', missing: ['9'.repeat(64)] };
  await ok(false);
  assert.match(change(imaged).rejected!.error, /quita el adjunto o súbelo desde el equipo que lo tiene/);
  assert.equal(change(imaged).assetsPending, undefined, 'no promete reintentar');
  assert.match(api().quotationSyncFeedback!, /subidas de imágenes o adjuntos pendientes/);
  api().resolveQuotationConflict(imaged, 'accept_server');

  // 9. Borrar: las publicadas usan CAS; los borradores nunca publicados se quitan sin petición; un borrado viejo vuelve a revisión.
  online = false;
  const neverPublished = create();
  assert.ok(api().deleteQuotationRecord(neverPublished).ok);
  online = true;
  calls.length = 0;
  await ok();
  eq([calls.filter((c) => !c.startsWith('GET')), api().quotationDeletionQueue], [[], []]);
  assert.ok(api().deleteQuotationRecord(imaged).ok);
  await ok();
  eq([tombstones.has(imaged), api().quotationDeletionQueue], [true, []]);
  teammateWrite(lost, () => ({ notes: 'Cambio previo al borrado' }));
  assert.ok(api().deleteQuotationRecord(lost).ok);
  await ok(false, 'un borrado viejo devuelve el registro del servidor para revisar');
  eq([find(lost).notes, !!change(lost).serverQuotation, rows.has(lost)], ['Cambio previo al borrado', true, true]);
  api().resolveQuotationConflict(lost, 'accept_server');
  // 9b–9c. invalid_client / invalid_folder (409): solo cae el enlace; el cambio sigue pendiente y no es un conflicto.
  for (const [field, dead, invalid] of [['clientId', 'client-dead', invalidClients], ['folderId', 'folder-dead', invalidFolders]] as const) {
    const linked = create({ notes: `Con ${field} borrado` });
    store.setState((s) => ({ quotations: s.quotations.map((q) => (q.id === linked ? { ...q, [field]: dead } : q)) }));
    invalid.add(dead);
    await ok(false);
    eq([find(linked)[field], find(linked).client], [undefined, printedNew], 'el cliente impreso no cambia');
    const pending = change(linked);
    assert.ok(pending && !pending.serverQuotation && !pending.serverDeleted && !pending.rejected, 'no es un conflicto que resolver');
    await ok(true, 'el siguiente intento publica sin el enlace');
    eq([rows.get(linked)!.record[field], change(linked)], [undefined, undefined]);
    invalid.clear();
  }
  // 9d. Anulada sin publicar: se descarta sin petición; rechazada sin conexión se crea antes como emitida.
  online = false;
  const voided = create();
  assert.ok(api().setQuotationStatus(voided, 'void').ok);
  const refused = create({ items: [line('l1')] });
  assert.ok(api().setQuotationStatus(refused, 'issued').ok && api().setQuotationStatus(refused, 'rejected').ok);
  online = true;
  calls.length = 0;
  await ok();
  eq([calls.some((c) => c.includes(encodeURIComponent(voided))), has(voided), change(voided)], [false, false, undefined], 'ninguna petición para la anulada');
  eq([calls.filter((c) => c === `PUT /${encodeURIComponent(refused)}`).length, rows.get(refused)!.record.status, !!find(refused).number], [2, 'rejected', true]);

  // 10. Aislamiento: un cambio de organización durante una descarga descarta la respuesta.
  begin();
  const mine = create();
  await sync();
  const cursorA = api().quotationSyncCursor;
  teammateWrite(mine, () => ({ notes: 'Llega tarde' }));
  let release!: () => void;
  holdList = new Promise((resolve) => { release = resolve; });
  const pass = sync();
  await new Promise((resolve) => setTimeout(resolve, 0));
  api().setSyncSettings({ currentUser: { ...user, organizationId: 'other-org' } });
  eq(api().quotations, [], 'la otra organización empieza vacía');
  release();
  holdList = null;
  assert.equal((await pass).success, false);
  eq([api().quotations, api().quotationSyncCursor], [[], null], 'la respuesta tardía no se aplica al espacio nuevo');
  api().setSyncSettings({ currentUser: user });
  eq([api().quotationSyncCursor, find(mine).notes !== 'Llega tarde'], [cursorA, true], 'ni al archivado');
  await ok();
  assert.equal(find(mine).notes, 'Llega tarde');
  // 10b. Igual mientras este equipo busca los bytes de un adjunto que al servidor le falta: ningún rechazo aparece en otro espacio.
  begin();
  create({ attachments: [{ id: 'sin-bytes', fileName: 'x.pdf', fileSize: 10, pageCount: 1, title: 'X', uploadedAt: '2026-11-01', mode: 'include', origin: 'manual', assetId: `asset:sha256:${'8'.repeat(64)}` }] });
  let reads = 0;
  PDFAttachmentStorage.getAttachment = async () => { if (++reads === 2) api().setSyncSettings({ currentUser: { ...user, organizationId: 'other-org' } }); return null; };
  failNextPut = { status: 400, error: 'Falta un archivo', code: 'unknown_document_asset', missing: ['8'.repeat(64)] };
  await ok(false);
  PDFAttachmentStorage.getAttachment = readAttachment;
  eq([reads, api().quotationChanges], [2, {}], 'la otra organización no recibe cambios de la pasada tardía');
  api().setSyncSettings({ currentUser: user });
  // 10c. Editada aquí con otro PUT en vuelo, tras leer la lista de borrados: conflicto de borrado contado en el resultado.
  begin();
  const slowPut = create({ notes: 'Lenta' }), vanished = create({ notes: 'Original' });
  await sync();
  teammateDelete(vanished);
  api().updateQuotationRecord(slowPut, { notes: 'Lenta 2' });
  onPut = () => { onPut = null; api().updateQuotationRecord(vanished, { notes: 'Editada durante la pasada' }); };
  const lateConflict = await sync();
  assert.equal(lateConflict.success, false);
  assert.match(lateConflict.message, /^1 cotización/);
  assert.match(api().quotationSyncFeedback ?? '', /^1 cotización/);
  eq([find(vanished)?.notes, change(vanished)?.serverDeleted], ['Editada durante la pasada', true]);
  assert.equal((await api().syncQuotationsWithServer({ pullOnly: true })).success, true, 'solo descarga: se anuncia sin bloquear');
  assert.match(api().quotationSyncFeedback ?? '', /^1 cotización/);
  // 10d. Nueva sesión de la MISMA cuenta mientras se calcula el hash del adjunto: la pasada anterior no sube nada con ella.
  begin();
  const bytes = new TextEncoder().encode('%PDF-1.4 sesion');
  const attachmentUrl = `data:application/pdf;base64,${Buffer.from(bytes).toString('base64')}`;
  const uploads: string[] = [];
  DocumentAssetService.setTransportFactory((_url, token) => async () => { uploads.push(token()); return json({ error: 'no' }, 500); });
  const withFile = create({ attachments: [{ id: 'con-bytes', fileName: 'x.pdf', fileSize: bytes.length, pageCount: 1, title: 'X', uploadedAt: '2026-11-01', mode: 'include', origin: 'manual', assetId: `asset:sha256:${createHash('sha256').update(attachmentUrl, 'utf8').digest('hex')}` }] });
  PDFAttachmentStorage.getAttachment = async () => bytes.buffer.slice(0) as ArrayBuffer;
  const subtle = crypto.subtle, digest = subtle.digest.bind(subtle);
  let hashed = 0;
  Object.defineProperty(subtle, 'digest', { configurable: true, value: async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    if (new TextDecoder().decode(data) === attachmentUrl && ++hashed === 2) { const { syncSettings } = api(); api().setSyncSettings({ authToken: null }); api().setSyncSettings({ ...syncSettings }); }
    return digest(algorithm, data);
  } });
  calls.length = 0;
  try { await ok(false); } finally { delete (subtle as { digest?: unknown }).digest; PDFAttachmentStorage.getAttachment = readAttachment; DocumentAssetService.setTransportFactory(null); }
  eq([hashed, uploads, calls.filter((c) => !c.startsWith('GET')), !!change(withFile)], [2, [], [], true], 'nada sale con el token de la sesión nueva; el cambio sigue pendiente');

  // 11. Lápidas de cliente y carpeta: la API ya desenlazó (cascada con versión subida); la copia local no se toca y la descarga instala la revisión.
  begin();
  const issuedLinked = create({ items: [line('l1')] });
  store.setState((s) => ({
    clients: [{ id: 'client-gone', name: 'Se borra', kind: 'persona', taxId: '', phone: '', email: '', address: '', province: '', notes: '', createdAt: '2026-11-01', version: 1, baseVersion: 1 }], clientChanges: {}, clientDeletionQueue: [],
    folders: [{ id: 'folder-gone', name: 'Se borra', color: '#10b981', createdAt: '2026-11-01', version: 1, baseVersion: 1 } as never], folderChanges: {}, folderDeletionQueue: [],
    quotations: s.quotations.map((q) => (q.id === issuedLinked ? { ...q, clientId: 'client-gone', folderId: 'folder-gone' } : q)),
  }));
  assert.ok(api().setQuotationStatus(issuedLinked, 'issued').ok);
  await ok();
  serverUnlink('clientId', 'client-gone');
  serverUnlink('folderId', 'folder-gone');
  const beforeTombstones = find(issuedLinked);
  ClientSyncService.setTransportFactory(() => async () => json({ success: true, clients: [], deletedIds: ['client-gone'] }));
  assert.equal((await api().syncClientsWithServer()).success, true);
  const baseFetch = globalThis.fetch;
  globalThis.fetch = async (input) => { assert.ok(new URL(String(input)).pathname.endsWith('/api/folders')); return json({ success: true, folders: [], deletedIds: ['folder-gone'] }); };
  try { await api().syncFoldersWithServer(); } finally { globalThis.fetch = baseFetch; }
  assert.equal(find(issuedLinked), beforeTombstones, 'las lápidas nunca dejan una copia que diverja de su revisión');
  await ok();
  eq([pick(find(issuedLinked), 'clientId', 'folderId', 'client', 'version')], [{ clientId: undefined, folderId: undefined, client: printedNew, version: rows.get(issuedLinked)!.record.version }]);
  assert.ok(api().setQuotationStatus(issuedLinked, 'accepted').ok);
  await ok(true, 'un cambio de estado posterior se publica sin quotation_locked');
  assert.equal(rows.get(issuedLinked)!.record.status, 'accepted');
  // C. Borrar en local una carpeta o cliente sin publicar nunca edita una bloqueada; los borradores pierden el enlace y quedan pendientes.
  const localFolder = api().createFolder('Carpeta sin publicar')!, localClient = api().createClientRecord({ name: 'Cliente sin publicar' });
  assert.ok(localClient.ok);
  const issuedInFolder = create({ items: [line('l1')], folderId: localFolder.id, clientId: localClient.client.id }), draftInFolder = create({ folderId: localFolder.id, clientId: localClient.client.id });
  assert.ok(api().setQuotationStatus(issuedInFolder, 'issued').ok);
  await ok(true, 'la API acepta ids de carpeta y cliente desconocidos');
  api().deleteFolder(localFolder.id);
  assert.equal(api().deleteClientRecord(localClient.client.id), true);
  eq([find(issuedInFolder).folderId, find(issuedInFolder).clientId, change(issuedInFolder), find(draftInFolder).folderId, find(draftInFolder).clientId, !!change(draftInFolder)],
    [localFolder.id, localClient.client.id, undefined, undefined, undefined, true]);
  assert.ok(api().setQuotationStatus(issuedInFolder, 'accepted').ok);
  await ok();
  eq([change(issuedInFolder), rows.get(issuedInFolder)!.record.status, rows.get(draftInFolder)!.record.folderId], [undefined, 'accepted', undefined]);
  // A. accept_server instala la copia más nueva conocida, también si llega con `since` durante el conflicto; una lápida lo vuelve conflicto de borrado.
  const raced = create({ notes: 'v1' });
  await sync();
  teammateWrite(raced, () => ({ notes: 'v2 del compañero' }));
  assert.ok(api().updateQuotationRecord(raced, { notes: 'Edición local' }).ok);
  await ok(false);
  assert.equal(change(raced).serverQuotation?.notes, 'v2 del compañero');
  teammateWrite(raced, () => ({ notes: 'v3 del compañero' }));
  const cursorBefore = api().quotationSyncCursor!.serverTimestamp;
  await ok(false);
  eq([api().quotationSyncCursor!.serverTimestamp !== cursorBefore, change(raced).serverQuotation?.notes], [true, 'v3 del compañero'], 'el cursor avanza y el conflicto guarda la copia más nueva');
  api().resolveQuotationConflict(raced, 'accept_server');
  eq([find(raced).notes, find(raced).version], ['v3 del compañero', rows.get(raced)!.record.version]);
  await ok();
  assert.equal(find(raced).notes, 'v3 del compañero');
  teammateWrite(raced, () => ({ notes: 'v4' }));
  api().updateQuotationRecord(raced, { notes: 'Otra edición' });
  await sync();
  assert.ok(change(raced).serverQuotation);
  teammateDelete(raced);
  await sync();
  eq([change(raced).serverDeleted, change(raced).serverQuotation], [true, undefined]);
  // B. Borrar una ya borrada en el servidor (409 con quotation null) libera el comando.
  api().deleteQuotationRecord(raced);
  assert.equal(change(raced), undefined);
  calls.length = 0;
  await ok();
  assert.ok(calls.some((c) => c.startsWith(`DELETE /${encodeURIComponent(raced)}?`)), JSON.stringify(calls));
  eq([api().quotationDeletionQueue, api().quotationSyncFeedback, has(raced)], [[], null, false]);
  // D. Un borrado viejo (409 con un registro más nuevo) es conflicto de borrado: keep_local borra con la versión del servidor.
  const stale = create(), stale2 = create();
  await sync();
  teammateWrite(stale, () => ({ notes: 'Más nueva' }));
  teammateWrite(stale2, () => ({ notes: 'Más nueva 2' }));
  api().deleteQuotationRecord(stale);
  api().deleteQuotationRecord(stale2);
  await ok(false);
  eq([change(stale).deletionConflict, find(stale).notes], [true, 'Más nueva']);
  api().resolveQuotationConflict(stale, 'keep_local');
  eq([has(stale), api().quotationDeletionQueue.find((c) => c.id === stale)?.baseVersion], [false, 2]);
  api().resolveQuotationConflict(stale2, 'accept_server');
  eq([find(stale2).notes, change(stale2)], ['Más nueva 2', undefined]);
  await ok();
  eq([tombstones.has(stale) && !rows.has(stale), rows.has(stale2), api().quotationDeletionQueue], [true, true, []]);
  // F. Otro 4xx en DELETE (403 tras perder el rol) es un comando rechazado: no se reintenta y la cotización vuelve a verse.
  forbidDelete = true;
  api().deleteQuotationRecord(stale2);
  const forbidden = create();
  await sync();
  api().deleteQuotationRecord(forbidden);
  await ok(false);
  eq([api().quotationDeletionQueue.find((c) => c.id === stale2)?.rejected?.status, has(stale2), has(forbidden)], [403, true, true], 'vuelven a verse');
  calls.length = 0;
  await ok(false);
  eq(calls.filter((c) => c.startsWith('DELETE')), [], 'no se reintenta sola');
  assert.match(api().quotationSyncFeedback!, /cotizaci/i);
  forbidDelete = false;
  api().resolveQuotationConflict(stale2, 'keep_local');
  assert.ok(!has(stale2), 'reintentar la oculta de nuevo');
  api().resolveQuotationConflict(forbidden, 'accept_server');
  assert.ok(has(forbidden), 'descartar el borrado la conserva');
  await ok();
  eq([tombstones.has(stale2), rows.has(forbidden), has(forbidden), api().quotationDeletionQueue, api().quotationSyncFeedback], [true, true, true, [], null]);
  // Un borrado rechazado de una que un compañero borra después sale de la cola (sin comando huérfano).
  forbidDelete = true;
  api().deleteQuotationRecord(forbidden);
  await sync();
  assert.ok(api().quotationDeletionQueue.find((c) => c.id === forbidden)?.rejected);
  forbidDelete = false;
  teammateDelete(forbidden);
  await ok();
  eq([api().quotationDeletionQueue, api().quotationSyncFeedback, has(forbidden)], [[], null, false], 'la lápida lo libera');
  // Editar una en conflicto de borrado la conserva: sigue como conflicto de versión normal.
  const keptQ = create();
  await sync();
  teammateWrite(keptQ, () => ({ notes: 'Del compañero' }));
  api().deleteQuotationRecord(keptQ);
  await sync();
  assert.equal(change(keptQ).deletionConflict, true);
  assert.ok(api().updateQuotationRecord(keptQ, { notes: 'Me la quedo y la edito' }).ok);
  eq([change(keptQ).deletionConflict, !!change(keptQ).serverQuotation], [undefined, true], 'editar quita la intención de borrar');
  api().resolveQuotationConflict(keptQ, 'keep_local');
  await ok();
  eq([rows.get(keptQ)!.record.notes, find(keptQ).notes], ['Me la quedo y la edito', 'Me la quedo y la edito'], 'la edición se publica, no se borra');
  // Un conflicto resuelto mientras una pasada sigue en curso no revive por esa pasada.
  const pusher = create({ notes: 'Empuja' }), racing = create({ notes: 'v1' });
  await sync();
  teammateWrite(racing, () => ({ notes: 'v2' }));
  api().updateQuotationRecord(racing, { notes: 'Local' });
  await sync();
  assert.ok(change(racing).serverQuotation);
  api().updateQuotationRecord(pusher, { notes: 'Empuja otra vez' });
  store.setState((s) => { // el cambio de `pusher` va primero: su PUT corre antes de examinar el conflicto en la misma pasada
    const { [pusher]: first, [racing]: second, ...rest } = s.quotationChanges;
    return { quotationChanges: { [pusher]: first, [racing]: second, ...rest } };
  });
  teammateWrite(racing, () => ({ notes: 'v3' }));
  onPut = (putId) => { if (putId === pusher) api().resolveQuotationConflict(racing, 'accept_server'); };
  await sync();
  onPut = null;
  eq([change(racing), find(racing).notes, api().quotationSyncFeedback], [undefined, 'v3', null], 'resuelto sigue resuelto y la misma pasada instala la copia nueva');

  // 11b. Editada con un PUT en vuelo que acaba en 4xx: el rechazo es de la revisión anterior y se ve como pendiente.
  begin();
  const inFlight = create({ items: [line('l1')] });
  failNextPut = { status: 400, error: 'Rechazado por validación', code: 'invalid' };
  onPut = (putId) => { if (putId === inFlight) api().updateQuotationRecord(putId, { notes: 'Editada durante el PUT' }); };
  await sync();
  onPut = null;
  const afterFlight = change(inFlight);
  assert.ok(afterFlight.rejected && afterFlight.rejected.revision !== afterFlight.revision, 'el 4xx es de la revisión enviada');
  assert.equal(quotationSyncIssue(inFlight, { changes: api().quotationChanges, deletionQueue: api().quotationDeletionQueue, userId: user.id, signedIn: true })?.kind, 'pending');
  // Abrir el catálogo durante una pasada se une a ella (una descarga); una llamada normal durante la pasada la repite una vez.
  begin();
  await sync();
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
  const gets = () => calls.filter((c) => c.startsWith('GET')).length;
  let releaseJoin!: () => void;
  holdList = new Promise((resolve) => { releaseJoin = resolve; });
  calls.length = 0;
  const startup = sync();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const joined = api().syncQuotationsWithServer({ joinRunning: true });
  assert.equal(joined, startup, 'se une a la pasada en curso');
  holdList = null;
  releaseJoin();
  await joined;
  await settle();
  assert.equal(gets(), 1, `una sola descarga: ${JSON.stringify(calls)}`);
  holdList = new Promise((resolve) => { releaseJoin = resolve; });
  calls.length = 0;
  const edited = sync();
  await new Promise((resolve) => setTimeout(resolve, 0));
  void sync();
  holdList = null;
  releaseJoin();
  await edited;
  await settle();
  assert.equal(gets(), 2, `una edición durante la pasada la repite: ${JSON.stringify(calls)}`);
  // La sincronización al abrir el catálogo se omite con la pasada global en curso o sin sincronización automática.
  calls.length = 0;
  const opening = (patch: { isSyncing?: boolean; autoSyncEnabled?: boolean }) => syncQuotationsOnOpen({ ...api(), isSyncing: patch.isSyncing ?? false, syncSettings: { ...api().syncSettings, autoSyncEnabled: patch.autoSyncEnabled ?? true } });
  eq([opening({ isSyncing: true }), opening({ autoSyncEnabled: false }), gets()], [null, null, 0]);
  const opened = opening({});
  assert.ok(opened);
  await opened;
  await settle();
  assert.equal(gets(), 1);

  // 12. La sincronización de propuestas corre cotizaciones justo tras clientes; un fallo de cotizaciones no bloquea propuestas.
  const order: string[] = [];
  store.setState({
    syncFoldersWithServer: async () => { order.push('folders'); return { success: true, message: 'ok' }; },
    syncClientsWithServer: async () => { order.push('clients'); return { success: true, message: 'ok' }; },
    syncQuotationsWithServer: async (options) => { order.push(options?.joinRunning ? 'quotations' : 'quotations (rerun)'); return { success: false, message: 'Sin conexión' }; },
    syncEquipmentWithServer: async () => ({ success: true, message: 'Synthetic' }), syncOrganizationCompanyProfile: async () => ({ success: true }), projects: [],
  });
  globalThis.fetch = async (input) => { order.push('pull'); assert.ok(new URL(String(input)).pathname.endsWith('/api/sync/pull')); return json({ success: true, projects: [], deletedIds: [] }); };
  const result = await api().syncProjectsWithServer();
  assert.ok(result.success && /cotizaciones pendientes/i.test(result.message));
  eq(order.slice(0, 4), ['folders', 'clients', 'quotations', 'pull']);
});

await section('dismissedSourceDocuments: comparación y copia del servidor (puras)', () => {
  const content = (extra: Partial<QuotationContent> = {}): QuotationContent => ({ ...emptyQuotationContent('2026-11-27'), sourceProjectId: 'p1', ...extra });
  const server = content(), local = content({ dismissedSourceDocuments: ['a1'] });
  eq([sameQuotationContent(server, local), sameQuotationContent(content({ dismissedSourceDocuments: ['a2'] }), local), sameQuotationContent(local, server), sameQuotationContent(content({ notes: 'x' }), local)],
    [true, false, false, false], 'la API anterior no lo guarda: no cuenta; un valor distinto o ausente en local sí; cualquier otro cambio sí');
  eq([planQuotationPush(server, local), planQuotationPush(content({ notes: 'x' }), local).length], [[], 1], 'solo añadir el campo no publica nada');
  // Bloqueada con la base sin el campo: el cambio de estado no la reabre y el PUT no lleva lo que la base no tiene.
  const issuedBase = content({ status: 'issued', client: { ...content().client, name: 'C' }, items: [{ id: 'l1', kind: 'item', description: 'x', quantity: 1, unit: 'UD', unitPriceCents: 100, discountPct: 0, taxable: false }] });
  const accepted = { ...issuedBase, status: 'accepted' as const, dismissedSourceDocuments: ['a1'] };
  const plan = planQuotationPush(issuedBase, accepted);
  eq([plan.map((c) => c.status), plan[0].dismissedSourceDocuments, planQuotationPush(issuedBase, { ...accepted, status: 'void' }).map((c) => c.status), planQuotationPush(issuedBase, { ...issuedBase, dismissedSourceDocuments: ['a1'] })],
    [['accepted'], undefined, ['void'], []]);
  // Salir de una bloqueada lleva el campo exactamente como la base (copia del servidor).
  const fromServer = planQuotationPush({ ...issuedBase, dismissedSourceDocuments: ['a2'] }, accepted);
  eq([fromServer.map((c) => c.status), fromServer[0].dismissedSourceDocuments], [['accepted'], ['a2']]);
  const record = (c: QuotationContent): QuotationRecord => ({ ...c, id: 'q', number: 'COT-2026-0001', version: 1, baseVersion: 1, createdById: '', createdBy: '', createdAt: '', updatedAt: '' });
  eq([keepLocalOnlyFields(record(server), record(local)).dismissedSourceDocuments, keepLocalOnlyFields(record(content({ sourceProjectId: 'p2' })), record(local)).dismissedSourceDocuments,
    keepLocalOnlyFields(record(content({ dismissedSourceDocuments: ['b'] })), record(local)).dismissedSourceDocuments, keepLocalOnlyFields(record(server), undefined).dismissedSourceDocuments],
  [['a1'], undefined, ['b'], undefined], 'se conserva lo local salvo otra propuesta enlazada; si el servidor lo trae, manda el servidor');
});

await section('dismissedSourceDocuments con la API 2.10.0 y la nueva', async () => {
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'org' };
  const ids = (id: string) => find(id).attachments.map((a) => a.id);
  const setup = async (apiVersion: 'old' | 'new', options: LockingApiOptions = {}) => {
    // La 2.10.0 valida con el `shared/` anterior y descarta el campo sin error; las dos aplican el bloqueo real.
    const validate = (raw: unknown) => { const result = validateQuotationContent(raw); if (result.ok && apiVersion === 'old') delete result.value.dismissedSourceDocuments; return result; };
    const lockingApi = installLockingApi(validate, { declares: apiVersion === 'new', ...options });
    api().setSyncSettings({ serverUrl: `https://${apiVersion}.invalid`, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
    const annex = (id: string, hash: string) => ({ id, enabled: true, fileName: `${id}.pdf`, title: id, fileSize: 10, pageCount: 1, uploadedAt: '2026-11-01', assetId: `asset:sha256:${hash.repeat(64)}`, origin: 'manual', addToTableOfContents: false });
    store.setState({ quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationSyncFeedback: null,
      projects: [{ id: 'p1', isDeleted: false, client: { name: 'Propuesta' }, customization: { attachedPdfs: [annex('a1', 'a'), annex('a2', 'b'), annex('a3', 'c')] } } as never] });
    const created = api().createQuotationRecord({ client: { name: 'Cliente', attention: '', taxId: '', phone: '', email: '', address: '' }, items: [{ id: 'l1', kind: 'item', description: 'Sistema', quantity: 1, unit: 'UD', unitPriceCents: 100_00, discountPct: 0, taxable: false }] });
    assert.ok(created.ok);
    const id = created.ok ? created.quotation.id : '';
    const actions = quotationEditorActions(api, id);
    assert.equal(actions.linkProposal('p1').added, 3);
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    return { ...lockingApi, id, actions };
  };
  const sync = async (expected?: boolean, label = '') => { const result = await api().syncQuotationsWithServer(); if (expected !== undefined) assert.equal(result.success, expected, label); return result; };

  for (const apiVersion of ['old', 'new'] as const) {
    const { rows, puts, id, actions, drop } = await setup(apiVersion);
    // Quitar y sincronizar: lo quitado sigue recordado, sin bucle de PUT, y «Actualizar» no lo trae.
    assert.equal(actions.removeProposalDocument('a1'), null);
    await sync(true, `${apiVersion}: sync tras quitar`);
    eq([api().quotationChanges[id], rows.get(id)!.dismissedSourceDocuments, find(id).dismissedSourceDocuments], [undefined, apiVersion === 'new' ? ['a1'] : undefined, ['a1']], `${apiVersion}: publicado y recordado`);
    let before = puts.length;
    await sync(true);
    assert.equal(puts.length, before, `${apiVersion}: sin bucle de PUT`);
    eq([actions.refreshProposalDocuments(), ids(id)], [{ error: null, added: 0, overflow: 0 }, ['a2', 'a3']], `${apiVersion}: «Actualizar» no reactiva lo quitado`);
    // Recibo perdido: la siguiente pasada lo recupera sin reenviar ni conflicto.
    assert.equal(actions.removeProposalDocument('a2'), null);
    drop();
    await sync(false);
    before = puts.length;
    await sync(true, `${apiVersion}: recibo recuperado`);
    eq([puts.length, api().quotationChanges[id], find(id).dismissedSourceDocuments, actions.refreshProposalDocuments().added, ids(id)], [before, undefined, ['a1', 'a2'], 0, ['a3']], `${apiVersion}: sin reenviar`);
    before = puts.length;
    await sync();
    assert.equal(puts.length, before, `${apiVersion}: sigue sin bucle`);
    // Otro equipo cambia la propuesta enlazada: lo local de la anterior no se arrastra.
    rows.set(id, { ...rows.get(id)!, sourceProjectId: 'p-otra', dismissedSourceDocuments: undefined, version: rows.get(id)!.version + 1 });
    store.setState({ quotationSyncCursor: null });
    await sync();
    eq([find(id).sourceProjectId, find(id).dismissedSourceDocuments], ['p-otra', undefined], apiVersion);
  }
  for (const apiVersion of ['old', 'new'] as const) {
    // Bloqueada con la base sin el campo tras «Conservar la mía»: el cambio de estado no la reabre por el campo.
    for (const next of ['accepted', 'void'] as const) {
      const { rows, puts, id, actions } = await setup(apiVersion);
      assert.equal(actions.removeProposalDocument('a1'), null);
      assert.ok(api().setQuotationStatus(id, 'issued').ok);
      await sync(true);
      eq([find(id).status, find(id).dismissedSourceDocuments], ['issued', ['a1']]);
      rows.set(id, { ...rows.get(id)!, version: rows.get(id)!.version + 1, updatedAt: '2026-11-02T00:00:00.000Z' }); // otro equipo cambia la emitida
      assert.ok(api().setQuotationStatus(id, next).ok);
      await sync();
      assert.ok(api().quotationChanges[id]?.serverQuotation, `${apiVersion}: conflicto`);
      const before = puts.length;
      api().resolveQuotationConflict(id, 'keep_local');
      await sync();
      eq([puts.slice(before).map((c) => c.status), rows.get(id)!.status, api().quotationChanges[id], find(id).dismissedSourceDocuments], [[next], next, undefined, ['a1']], `${apiVersion}: issued → ${next} sin reabrir`);
    }
    // «Usar la del servidor» descarta la lista local (queda la del servidor, o ninguna).
    const { rows, id, actions } = await setup(apiVersion);
    assert.equal(actions.removeProposalDocument('a1'), null);
    await sync(true);
    const serverList = apiVersion === 'new' ? ['a3'] : undefined;
    rows.set(id, { ...rows.get(id)!, version: rows.get(id)!.version + 1, notes: 'del otro equipo', dismissedSourceDocuments: serverList });
    assert.equal(actions.removeProposalDocument('a2'), null);
    await sync();
    assert.ok(api().quotationChanges[id]?.serverQuotation, `${apiVersion}: conflicto`);
    api().resolveQuotationConflict(id, 'accept_server');
    eq([find(id).notes, find(id).dismissedSourceDocuments], ['del otro equipo', serverList], `${apiVersion}: «Usar la del servidor»`);
    eq(ids(id), ['a1', 'a2', 'a3'].filter((a) => (rows.get(id)!.attachments as { id: string }[] | undefined)?.some((x) => x.id === a)));
  }
  // Solo API nueva: un cliente 2.10.0 borra el campo y emite; aceptar sale con lo del servidor, nunca 400 `quotation_locked`.
  for (const [restart, declares] of [[false, true], [true, true], [true, false]] as const) {
    const { rows, responses, id, actions } = await setup('new', { declares });
    assert.equal(actions.removeProposalDocument('a1'), null);
    await sync(true);
    const { dismissedSourceDocuments: _erased, ...row } = rows.get(id)!;
    rows.set(id, { ...row, status: 'issued', notes: 'emitida en 2.10.0', version: rows.get(id)!.version + 1 });
    if (restart) forgetQuotationApiSupport();
    store.setState({ quotationSyncCursor: null });
    await sync(true);
    const keepsLocal = restart && !declares;
    eq([find(id).status, find(id).dismissedSourceDocuments], ['issued', keepsLocal ? ['a1'] : undefined], keepsLocal ? 'sin declaración ni memoria: se conserva lo local' : 'API que guarda el campo: manda el servidor');
    const before = responses.length;
    assert.ok(api().setQuotationStatus(id, 'accepted').ok);
    await sync(true, 'aceptar no queda atascado');
    eq([responses.slice(before), rows.get(id)!.status, api().quotationChanges[id]], [['ok'], 'accepted', undefined], 'un solo PUT, sin 400');
  }
  // Registro guardado por una versión anterior (sin la copia confirmada): el 400 `quotation_locked` se reintenta una vez.
  for (const incremental of [false, true]) {
    const { rows, responses, id, actions } = await setup('new', { declares: false, incremental });
    assert.equal(actions.removeProposalDocument('a1'), null);
    assert.ok(api().setQuotationStatus(id, 'issued').ok);
    await sync(true);
    const { dismissedSourceDocuments: _erased, ...row } = rows.get(id)!;
    rows.set(id, { ...row, version: rows.get(id)!.version + 1 });
    forgetQuotationApiSupport();
    store.setState({ quotationSyncCursor: null });
    await sync();
    eq(find(id).dismissedSourceDocuments, ['a1']);
    store.setState({ quotations: api().quotations.map((q) => { const { confirmedLocalOnly: _old, ...rest } = q; return rest; }) });
    const before = responses.length;
    if (!incremental) store.setState({ quotationSyncCursor: null }); // incremental: la cotización no viene y el respaldo usa la base sin el campo
    assert.ok(api().setQuotationStatus(id, 'void').ok);
    await sync(true);
    eq([responses.slice(before), rows.get(id)!.status, api().quotationChanges[id]], [['quotation_locked', 'ok'], 'void', undefined], 'reintento único con la copia del servidor');
  }
});

await section('biblioteca: plantillas, firmas y sellos con CAS e imágenes como referencias', async () => {
  const serverUrl = 'https://library-sync.invalid';
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'qa-org' };
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const SVG_AS_PNG = `data:image/png;base64,${Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64')}`;
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  // API sintética alineada con server/src/modules/quotationLibrary.ts y documentAssets.ts.
  let clock = Date.parse('2026-11-01T00:00:00.000Z');
  const tick = () => new Date(++clock).toISOString();
  type Row = { record: any; changedAt: string; deleted?: boolean };
  const tables: Record<LibraryKind, Map<string, Row>> = { templates: new Map(), signatures: new Map() };
  const assets = new Map<string, string>(), calls: string[] = [];
  let online = true, legacyApi = false; // legacyApi: API anterior a 2.10.0 o en un rollback, sin estas rutas
  const reply = (value: unknown, status = 200) => Response.json(value, { status });
  const ITEM = { templates: 'template', signatures: 'signature' } as const;
  QuotationLibrarySyncService.setTransportFactory((url, token) => async (kind, path, init = {}) => {
    assert.equal(url, serverUrl);
    assert.equal(token(), 'synthetic');
    const method = init.method || 'GET';
    calls.push(`${method} ${kind}${path}`);
    if (!online) throw new Error('Sin conexión');
    if (legacyApi) return reply({ error: 'Not Found' }, 404);
    const table = tables[kind];
    if (method === 'GET') {
      const since = new URLSearchParams(path.replace(/^\?/, '')).get('since');
      const rows = [...table.values()].filter((r) => !since || r.changedAt > since);
      return reply({ success: true, [kind]: rows.filter((r) => !r.deleted).map((r) => structuredClone(r.record)), deletedIds: rows.filter((r) => r.deleted).map((r) => r.record.id), serverTimestamp: tick() });
    }
    const id = decodeURIComponent(path.slice(1).split('?')[0]);
    const row = table.get(id);
    if (method === 'DELETE') {
      const baseVersion = Number(new URLSearchParams(path.split('?')[1]).get('baseVersion'));
      if (!row) return reply({ error: 'No encontrada' }, 404);
      if (row.record.version !== baseVersion) return reply({ error: 'Cambió', [ITEM[kind]]: row.deleted ? null : row.record }, 409);
      table.set(id, { record: { ...row.record, version: row.record.version + 1 }, changedAt: tick(), deleted: true });
      return reply({ success: true });
    }
    const body = JSON.parse(String(init.body));
    const validated = (kind === 'templates' ? validateQuotationTemplate : validateQuotationSignature)(body.content);
    if (!validated.ok) return reply({ error: validated.error }, 400);
    const value: any = validated.value;
    if (kind === 'signatures' && !isAssetRef(value.image)) return reply({ error: 'En línea', code: 'inline_image_not_allowed' }, 400);
    if (kind === 'signatures' && !assets.has(value.image.slice(13))) return reply({ error: 'Desconocida', code: 'unknown_document_asset' }, 400);
    if (row?.deleted || (row ? row.record.version !== body.baseVersion : body.baseVersion !== 0)) return reply({ error: 'Cambió', [ITEM[kind]]: row && !row.deleted ? row.record : null }, 409);
    const changedAt = tick(), version = (row?.record.version ?? 0) + 1;
    const record = { ...value, id, organizationId: user.organizationId, version, baseVersion: version, createdById: user.id, createdBy: user.name, createdAt: row?.record.createdAt ?? changedAt, updatedAt: changedAt };
    table.set(id, { record, changedAt });
    const cleared: { id: string; version: number }[] = [];
    if (value.isDefault) for (const [otherId, other] of table) if (otherId !== id && !other.deleted && other.record.isDefault && (kind === 'templates' || other.record.kind === value.kind)) {
      table.set(otherId, { record: { ...other.record, isDefault: false, version: other.record.version + 1, baseVersion: other.record.version + 1 }, changedAt: tick() });
      cleared.push({ id: otherId, version: other.record.version + 1 });
    }
    return reply({ success: true, [ITEM[kind]]: record, cleared });
  });
  const assetFactory = (url: string, token: () => string) => async (path: string, init: RequestInit = {}) => {
    assert.equal(url, serverUrl);
    token(); // como el transporte real: se lee antes de salir a la red
    const method = init.method || 'GET';
    calls.push(`${method} assets${path}`);
    if (!online) throw new Error('Sin conexión');
    if (method === 'POST') {
      const { content } = JSON.parse(String(init.body));
      if (!checkDocumentDataUrl(content, { maxBytes: 8 * 1024 * 1024 }).ok) return reply({ error: 'Formato no admitido', code: 'unsupported_asset_type' }, 415);
      assets.set(sha(content), content);
      return reply({ success: true, sha256: sha(content), ref: `asset:sha256:${sha(content)}` });
    }
    const content = assets.get(path.slice(1));
    return content ? reply({ success: true, content }) : reply({ error: 'No' }, 404);
  };
  const lib = () => api().quotationLibrary;
  const templates = () => lib().templates.items, signatures = () => lib().signatures.items;
  const local = { serverUrl, currentUser: null, authToken: null, autoSyncEnabled: false, lastSyncTimestamp: null };
  const session = { serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null };
  const begin = (settings: typeof local | typeof session) => {
    tables.templates.clear(); tables.signatures.clear(); assets.clear(); calls.length = 0; online = true; legacyApi = false;
    DocumentAssetService.setTransportFactory(assetFactory); // una API nueva en cada caso: el registro de lo subido se reinicia con el transporte
    api().setSyncSettings(settings as any);
    store.setState({ quotationLibrary: emptyQuotationLibrary(), quotationLibrarySyncFeedback: null });
  };
  const sync = () => api().syncQuotationLibraryWithServer();
  const template = (name: string, extra = {}) => ({ name, design: { layout: 'clasica' as const, accent: '#087b58', typography: 'sans' as const, showSignature: true, showStamp: true }, ...extra });
  const idOf = (result: { ok: boolean; record?: { id: string } }) => { assert.ok(result.ok); return result.record!.id; };
  const tpl = (id: string) => templates().find((t) => t.id === id)!;

  // 1. Espacio local sin cuenta: todo funciona sin red; una sola predeterminada (firma y sello, cada uno la suya).
  begin(local);
  const a = api().createQuotationTemplate(template('Electsun clásica', { isDefault: true }));
  assert.ok(a.ok && a.record.version === 0);
  assert.ok(api().createQuotationTemplate(template('Banda azul', { isDefault: true })).ok);
  eq(templates().map((t) => [t.name, t.isDefault]), [['Electsun clásica', false], ['Banda azul', true]]);
  assert.ok(api().setDefaultQuotationTemplate(a.record.id).ok);
  eq(templates().map((t) => t.isDefault), [true, false]);
  assert.ok(api().setDefaultQuotationTemplate(null).ok && templates().every((t) => !t.isDefault));
  const copy = api().duplicateQuotationTemplate(a.record.id);
  assert.ok(copy.ok && copy.record.name === 'Electsun clásica (copia)' && copy.record.id !== a.record.id);
  assert.ok(api().updateQuotationTemplate(copy.record.id, { name: 'Renombrada' }).ok && tpl(copy.record.id).name === 'Renombrada');
  assert.equal(api().updateQuotationTemplate(copy.record.id, { name: '' }).ok, false);
  assert.ok(api().deleteQuotationTemplate(copy.record.id).ok && templates().length === 2);
  assert.ok(api().createQuotationSignature({ kind: 'signature', name: 'Idali Candelario', role: 'Ventas', image: PNG, isDefault: true }).ok);
  assert.ok(api().createQuotationSignature({ kind: 'stamp', name: 'Sello Electsun', image: PNG, isDefault: true }).ok);
  eq(signatures().map((s) => s.isDefault), [true, true], 'firma y sello tienen su propia predeterminada');
  assert.equal(api().createQuotationSignature({ kind: 'signature', name: 'Falsa', image: SVG_AS_PNG }).ok, false, 'una imagen disfrazada no entra');
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]).toString('base64');
  const mislabelled = api().createQuotationSignature({ kind: 'signature', name: 'JPEG como PNG', image: `data:image/png;base64,${jpegBytes}` });
  assert.ok(mislabelled.ok && mislabelled.record.image === `data:image/jpeg;base64,${jpegBytes}`, 'un JPEG declarado PNG se importa con su tipo real');
  assert.ok(api().deleteQuotationSignature(mislabelled.record.id).ok);
  eq([(await sync()).success, calls.length], [false, 0], 'sin cuenta no hay sincronización ni red');
  // Un lector no escribe.
  api().setSyncSettings({ ...session, currentUser: { ...user, role: 'LECTOR' } } as any);
  eq([api().createQuotationTemplate(template('Del lector')).ok, api().deleteQuotationTemplate(a.record.id).ok, api().createQuotationSignature({ kind: 'stamp', name: 'S', image: PNG }).ok], [false, false, false]);

  // 2. Con sesión: la imagen se sube antes del PUT y viaja como referencia; la copia local conserva la suya.
  begin(session);
  const t1 = api().createQuotationTemplate(template('Plantilla A', { isDefault: true, validityDays: 15 }));
  const s1 = api().createQuotationSignature({ kind: 'signature', name: 'Idali Candelario', role: 'Ventas', image: PNG, isDefault: true });
  assert.ok(t1.ok && s1.ok);
  assert.equal((await sync()).success, true, JSON.stringify(api().quotationLibrarySyncFeedback));
  assert.ok(calls.includes('POST assets') && calls.indexOf('POST assets') < calls.indexOf(`PUT signatures/${s1.record.id}`), 'la imagen se sube antes del PUT');
  eq([tables.signatures.get(s1.record.id)!.record.image, signatures()[0].image, signatures()[0].version, templates()[0].version, lib().templates.changes, lib().signatures.changes, !!lib().templates.cursor?.serverTimestamp],
    [`asset:sha256:${sha(PNG)}`, PNG, 1, 1, {}, {}, true]);
  const tid = t1.record.id;
  // 3. Delta con `since`; la predeterminada que desmarca el servidor también (con la versión que subió).
  const cursor = lib().templates.cursor!.serverTimestamp;
  tables.templates.set(tid, { record: { ...tables.templates.get(tid)!.record, name: 'Renombrada por otro', version: 2, baseVersion: 2 }, changedAt: tick() });
  calls.length = 0;
  assert.equal((await sync()).success, true);
  assert.ok(calls.includes(`GET templates?since=${encodeURIComponent(cursor)}`));
  eq(pick(templates()[0], 'name', 'version'), { name: 'Renombrada por otro', version: 2 });
  const t2id = idOf(api().createQuotationTemplate(template('Plantilla B', { isDefault: true })));
  assert.equal(tpl(tid).isDefault, false, 'desmarcada en local al instante');
  await sync();
  eq([tables.templates.get(tid)!.record.isDefault, tpl(tid).version], [false, 3], 'y en el servidor, con su versión');
  // 4. CAS: una edición sobre una base vieja es conflicto; «usar la del servidor» la instala; «conservar la mía» publica sobre ella.
  tables.templates.set(tid, { record: { ...tables.templates.get(tid)!.record, notes: 'Del servidor', version: 4, baseVersion: 4 }, changedAt: tick() });
  assert.ok(api().updateQuotationTemplate(tid, { notes: 'Local' }).ok);
  assert.equal((await sync()).success, false);
  assert.ok(lib().templates.changes[tid].server?.version === 4 && api().quotationLibrarySyncFeedback);
  api().resolveQuotationLibraryConflict('templates', tid, 'accept_server');
  eq([tpl(tid).notes, lib().templates.changes[tid]], ['Del servidor', undefined]);
  tables.templates.set(tid, { record: { ...tables.templates.get(tid)!.record, notes: 'Otra vez del servidor', version: 5, baseVersion: 5 }, changedAt: tick() });
  assert.ok(api().updateQuotationTemplate(tid, { notes: 'La mía' }).ok);
  await sync();
  api().resolveQuotationLibraryConflict('templates', tid, 'keep_local');
  assert.equal((await sync()).success, true);
  eq(pick(tables.templates.get(tid)!.record, 'notes', 'version'), { notes: 'La mía', version: 6 });
  // 5. Recibo perdido: el servidor ya tiene el mismo contenido → se confirma sin conflicto.
  assert.ok(api().updateQuotationTemplate(tid, { description: 'Recibo perdido' }).ok);
  tables.templates.set(tid, { record: { ...tables.templates.get(tid)!.record, description: 'Recibo perdido', version: 7, baseVersion: 7 }, changedAt: tick() });
  assert.equal((await sync()).success, true);
  eq([tpl(tid).version, lib().templates.changes[tid]], [7, undefined]);
  // 6. Borrada en el servidor con edición pendiente: conflicto de borrado; conservarla crea otra con id nuevo.
  assert.ok(api().updateQuotationTemplate(tid, { description: 'Edición huérfana' }).ok);
  tables.templates.set(tid, { record: { ...tables.templates.get(tid)!.record, version: 8 }, changedAt: tick(), deleted: true });
  assert.equal((await sync()).success, false);
  assert.equal(lib().templates.changes[tid].server, null);
  api().resolveQuotationLibraryConflict('templates', tid, 'keep_local');
  assert.ok(!templates().some((t) => t.id === tid));
  const reborn = templates().find((t) => t.description === 'Edición huérfana')!;
  assert.equal(reborn.version, 0);
  assert.equal((await sync()).success, true);
  assert.equal(tables.templates.get(reborn.id)!.record.version, 1);
  // 7. Borrado con la versión confirmada; el delta de otro equipo quita la copia local.
  calls.length = 0;
  assert.ok(api().deleteQuotationTemplate(reborn.id).ok);
  assert.equal((await sync()).success, true);
  assert.ok(calls.includes(`DELETE templates/${reborn.id}?baseVersion=1`) && tables.templates.get(reborn.id)!.deleted);
  tables.templates.set(t2id, { ...tables.templates.get(t2id)!, changedAt: tick(), deleted: true });
  await sync();
  assert.ok(!templates().some((t) => t.id === t2id), 'deletedIds quita la copia local');
  // 8. La validación local rechaza una imagen disfrazada: nada se publica y el cambio queda pendiente sin bucle.
  const count = signatures().length;
  store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, signatures: { ...s.quotationLibrary.signatures, items: [...s.quotationLibrary.signatures.items, { ...signatures()[0], id: 'qsignature-bad', image: SVG_AS_PNG, version: 0, baseVersion: 0, isDefault: false }],
    changes: { ...s.quotationLibrary.signatures.changes, 'qsignature-bad': { revision: 'r1', ownerId: user.id, baseVersion: 0 } } } } }));
  assert.equal(signatures().length, count + 1);
  assert.equal((await sync()).success, false);
  assert.ok(!tables.signatures.has('qsignature-bad'));
  // 9. La biblioteca es del espacio activo: la local no pasa a la organización y vuelve al restaurarla.
  begin(local);
  assert.ok(api().createQuotationTemplate(template('Solo en este equipo')).ok);
  store.setState({ workspaceScope: 'local' });
  const org = changeWorkspace(api(), session as any);
  assert.ok(!org.quotationLibrary!.templates.items.some((t) => t.name === 'Solo en este equipo'), 'lo local nunca pasa a la organización');
  assert.ok(org.quotationLibrary!.signatures.items.some((s) => s.name === 'Idali Candelario'), 'la organización recupera su biblioteca archivada');
  store.setState(org);
  assert.ok(api().createQuotationTemplate(template('De la organización')).ok);
  const back = changeWorkspace(api(), local as any);
  eq(back.quotationLibrary!.templates.items.map((t) => t.name), ['Solo en este equipo']);
  assert.ok(back.organizationWorkspaces![org.workspaceScope!]?.quotationLibrary?.templates.items.some((t) => t.name === 'De la organización'), 'archivada con su espacio');
  // 10. Cotizaciones: el logo en línea y los adjuntos guardados en este equipo viajan como referencias.
  let lastPut: any = null;
  QuotationSyncService.setTransportFactory(() => async (path, init = {}) => {
    if ((init.method || 'GET') === 'GET') return reply({ success: true, quotations: [], deletedIds: [], serverTimestamp: tick() });
    const body = JSON.parse(String(init.body));
    const value = validateQuotationContent(body.content);
    assert.ok(value.ok);
    lastPut = body.content;
    return reply({ success: true, quotation: { ...value.value, id: decodeURIComponent(path.slice(1)), number: 'COT-2026-0001', version: body.baseVersion + 1, baseVersion: body.baseVersion + 1, createdById: user.id, createdBy: user.name, createdAt: tick(), updatedAt: tick() } });
  });
  begin(session);
  store.setState({ quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null });
  const quotation = api().createQuotationRecord({ issuer: { name: 'Electsun', taxId: '', address: '', phone: '', email: '', website: '', logo: PNG } });
  assert.ok(quotation.ok);
  const qid = quotation.quotation.id;
  await api().syncQuotationsWithServer();
  eq([lastPut.issuer.logo, assets.get(sha(PNG)), api().quotations[0].issuer.logo, api().quotationChanges[qid]], [`asset:sha256:${sha(PNG)}`, PNG, PNG, undefined]);
  const pdf = Buffer.from('%PDF-1.4\n%%EOF\n');
  const pdfUrl = `data:application/pdf;base64,${pdf.toString('base64')}`;
  await PDFAttachmentStorage.saveAttachment('att-1', 'q', 'plano.pdf', pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength));
  assert.ok(api().updateQuotationRecord(qid, { attachments: [{ id: 'att-1', fileName: 'plano.pdf', fileSize: pdf.length, pageCount: 1, title: 'Plano', uploadedAt: '2026-11-26T00:00:00Z', mode: 'include', origin: 'manual', assetId: `asset:sha256:${sha(pdfUrl)}` }] }).ok);
  await api().syncQuotationsWithServer();
  eq([assets.get(sha(pdfUrl)), lastPut.attachments[0].assetId], [pdfUrl, `asset:sha256:${sha(pdfUrl)}`], 'los bytes del adjunto llegan al servidor');
  // Una emitida cuyo logo se subió después no se reabre para cambiar de estado: un PUT con la imagen confirmada.
  const plan = planQuotationPush({ ...canonicalQuotationContent({ ...api().quotations[0], status: 'issued', issuer: { ...api().quotations[0].issuer, logo: '' } }) }, { ...api().quotations[0], status: 'accepted' as const });
  eq([plan.map((p) => p.status), plan[0].issuer.logo], [['accepted'], '']);
  // 11. Marcar otra predeterminada y editar la anterior antes de sincronizar: la base es la versión que subió el servidor (sin 409 espurio).
  begin(session);
  const firstId = idOf(api().createQuotationTemplate(template('Primera', { isDefault: true })));
  await sync();
  const secondId = idOf(api().createQuotationTemplate(template('Segunda')));
  await sync();
  assert.ok(api().setDefaultQuotationTemplate(secondId).ok && api().updateQuotationTemplate(firstId, { name: 'Primera renombrada' }).ok);
  store.setState((s) => { // la segunda se publica antes que la primera
    const { [secondId]: mine, ...rest } = s.quotationLibrary.templates.changes;
    return { quotationLibrary: { ...s.quotationLibrary, templates: { ...s.quotationLibrary.templates, changes: { [secondId]: mine, ...rest } } } };
  });
  assert.equal((await sync()).success, true, JSON.stringify(lib().templates.changes));
  eq([pick(tables.templates.get(firstId)!.record, 'name', 'isDefault'), tables.templates.get(secondId)!.record.isDefault], [{ name: 'Primera renombrada', isDefault: false }, true]);
  store.setState({ quotationLibrarySyncFeedback: 'pendiente' });
  api().resolveQuotationLibraryConflict('templates', 'no-existe', 'accept_server');
  assert.equal(api().quotationLibrarySyncFeedback, null, 'resolver un aviso limpia el mensaje');
  // API sin plantillas ni firmas: nada se marca rechazado ni se da por borrado; al volver la API se publica solo.
  begin(session);
  assert.ok(api().createQuotationTemplate(template('Pendiente')).ok);
  tables.templates.set('qtemplate-server', { record: { ...template('Del servidor'), id: 'qtemplate-server', organizationId: user.organizationId, version: 1, baseVersion: 1, createdById: user.id, createdBy: user.name, createdAt: tick(), updatedAt: tick(), isDefault: false, description: '', notes: '', paymentTerms: '', validityDays: 30 }, changedAt: tick() });
  await sync();
  assert.ok(templates().some((t) => t.id === 'qtemplate-server') && api().deleteQuotationTemplate('qtemplate-server').ok && api().createQuotationTemplate(template('Otra pendiente')).ok);
  legacyApi = true;
  calls.length = 0;
  await sync();
  assert.ok(calls.every((c) => c.startsWith('GET ')), `sin escrituras contra una API sin plantillas: ${calls.join(', ')}`);
  assert.ok(Object.values(lib().templates.changes).every((c) => !c.rejected) && lib().templates.deletions.some((d) => d.id === 'qtemplate-server' && !d.rejected), 'nada rechazado; el borrado sigue pendiente');
  legacyApi = false;
  await sync();
  eq([Object.keys(lib().templates.changes).length, lib().templates.deletions.length, !!tables.templates.get('qtemplate-server')?.deleted, [...tables.templates.values()].some((r) => r.record.name === 'Otra pendiente')], [0, 0, true, true]);

  // 12. Cambiar de organización durante el hash de una imagen: ni se instala en el espacio nuevo ni sale con la sesión nueva.
  const image = { kind: 'signature' as const, name: 'Firma', image: PNG };
  const elsewhere = { ...session, currentUser: { ...user, organizationId: 'otra-org' } };
  const hookDigest = (onPng: (seen: number) => void) => {
    const subtle = crypto.subtle, digest = subtle.digest.bind(subtle);
    let seen = 0;
    Object.defineProperty(subtle, 'digest', { configurable: true, value: async (algorithm: AlgorithmIdentifier, data: BufferSource) => { if (new TextDecoder().decode(data) === PNG) onPng(++seen); return digest(algorithm, data); } });
    return { seen: () => seen, restore: () => { delete (subtle as { digest?: unknown }).digest; } };
  };
  /** El espacio nuevo tiene un registro con el MISMO id y otra revisión: en uno vacío, una escritura indebida por id no se vería. */
  const switchDuringHash = async (nth: number, id: string) => {
    const seeded = { ...emptyQuotationLibrary(), signatures: { items: [{ ...signatures()[0], ...image, id, name: 'De la otra organización', organizationId: 'otra-org', role: '', isDefault: false, version: 7, baseVersion: 7,
      createdById: user.id, createdBy: user.name, createdAt: '2026-01-01', updatedAt: '2026-01-01' }], changes: { [id]: { revision: 'de-la-otra', ownerId: user.id, baseVersion: 7 } }, deletions: [], cursor: null } };
    const untouched = structuredClone(seeded);
    const hook = hookDigest((seen) => { if (seen === nth) { api().setSyncSettings(elsewhere as any); store.setState({ quotationLibrary: seeded }); } });
    try { assert.equal((await sync()).success, false); } finally { hook.restore(); }
    assert.ok(hook.seen() >= nth, 'el cambio de sesión ocurrió durante el hash');
    eq([lib(), api().quotationLibrarySyncFeedback], [untouched, null], 'el registro del espacio nuevo queda intacto');
  };
  begin(session); // a) antes de subir la imagen
  const beforeUpload = idOf(api().createQuotationSignature(image));
  calls.length = 0;
  await switchDuringHash(1, beforeUpload);
  eq(calls.filter((c) => !c.startsWith('GET ')), [], 'ni la imagen ni la firma salen');
  begin(session); // b) con el recibo del PUT ya recibido
  await switchDuringHash(2, idOf(api().createQuotationSignature(image)));
  begin(session); // c) al devolver a la lista la copia de un borrado obsoleto (409)
  const stale = api().createQuotationSignature(image);
  const staleId = idOf(stale);
  await sync();
  tables.signatures.set(staleId, { record: { ...tables.signatures.get(staleId)!.record, name: 'Otra', version: 2, baseVersion: 2 }, changedAt: tick() });
  assert.ok(api().deleteQuotationSignature(staleId).ok);
  store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, signatures: { ...s.quotationLibrary.signatures, items: [{ ...(stale.ok ? stale.record : null)!, version: 1 }] } } }));
  await switchDuringHash(1, staleId);
  begin(session); // d) sesión nueva de la MISMA cuenta durante el hash
  assert.ok(api().createQuotationSignature(image).ok);
  calls.length = 0;
  const hook = hookDigest((seen) => { if (seen === 1) { api().setSyncSettings({ authToken: null } as any); api().setSyncSettings(session as any); } });
  try { assert.equal((await sync()).success, false); } finally { hook.restore(); }
  eq([hook.seen(), calls.filter((c) => !c.startsWith('GET ')), Object.keys(lib().signatures.changes).length], [1, [], 1], 'nada sale con el token nuevo; el cambio sigue pendiente');

  const createOriginal = (kind: LibraryKind) => idOf(kind === 'signatures' ? api().createQuotationSignature({ kind: 'signature', name: 'Original', image: PNG }) : api().createQuotationTemplate(template('Original')));
  const rename = (kind: LibraryKind, id: string, name: string) => (kind === 'signatures' ? api().updateQuotationSignature(id, { name }) : api().updateQuotationTemplate(id, { name }));
  const names = (kind: LibraryKind) => (lib()[kind].items as { name: string; version: number }[]).map((item) => [item.name, item.version]);
  // 13. Conflicto CAS y después borrado en el servidor: manda el borrado; lo local se descarta o se conserva con otro id.
  for (const kind of ['signatures', 'templates'] as const) for (const resolution of ['accept_server', 'keep_local'] as const) {
    begin(session);
    const id = createOriginal(kind), table = tables[kind];
    assert.equal((await sync()).success, true);
    table.set(id, { record: { ...table.get(id)!.record, name: 'Del servidor', version: 2, baseVersion: 2 }, changedAt: tick() });
    assert.ok(rename(kind, id, 'Local').ok);
    await sync();
    assert.equal(lib()[kind].changes[id].server?.version, 2, `${kind}: conflicto CAS`);
    table.set(id, { record: { ...table.get(id)!.record, version: 3 }, changedAt: tick(), deleted: true });
    assert.equal((await sync()).success, false, 'sigue pendiente de resolver');
    eq([lib()[kind].changes[id].server, (lib()[kind].items as { id: string; name: string }[]).find((item) => item.id === id)?.name], [null, 'Local'], `${kind}: el borrado manda; lo local espera la decisión`);
    api().resolveQuotationLibraryConflict(kind, id, resolution);
    assert.ok(!(lib()[kind].items as { id: string }[]).some((item) => item.id === id), `${kind}: el id borrado no reaparece`);
    assert.equal((await sync()).success, true);
    eq(names(kind), resolution === 'keep_local' ? [['Local', 1]] : []);
  }
  // 14. Conflicto sin resolver con el servidor cambiando: cuenta una vez y «Usar la del servidor» instala la última recibida.
  for (const kind of ['signatures', 'templates'] as const) {
    begin(session);
    const id = createOriginal(kind), table = tables[kind];
    assert.equal((await sync()).success, true);
    const serverEdit = (name: string, version: number) => table.set(id, { record: { ...table.get(id)!.record, name, version, baseVersion: version }, changedAt: tick() });
    serverEdit('Servidor v2', 2);
    assert.ok(rename(kind, id, 'Local').ok);
    assert.match((await sync()).message, /^1 plantilla/, `${kind}: un conflicto es uno`);
    assert.match((await sync()).message, /^1 plantilla/, `${kind}: también en las pasadas siguientes`);
    serverEdit('Servidor v3', 3);
    await sync();
    await sync();
    const pending = lib()[kind].changes[id];
    eq([pending.server?.version, pending.server?.name, (lib()[kind].items as { id: string; name: string }[]).find((item) => item.id === id)?.name], [3, 'Servidor v3', 'Local'], `${kind}: la copia del conflicto se pone al día`);
    api().resolveQuotationLibraryConflict(kind, id, 'accept_server');
    eq(names(kind), [['Servidor v3', 3]], `${kind}: se instala la vigente`);
    assert.equal((await sync()).success, true);
  }
  // 14b. Una copia anticuada guardada por una versión anterior (el cursor ya pasó la v3) se corrige en la siguiente sincronización.
  begin(session);
  const oldId = idOf(api().createQuotationTemplate(template('Original')));
  await sync();
  const v2 = { ...lib().templates.items[0], name: 'Servidor v2', version: 2, baseVersion: 2 };
  tables.templates.set(oldId, { record: { ...v2, name: 'Servidor v3', version: 3, baseVersion: 3 }, changedAt: tick() });
  store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, templates: { ...s.quotationLibrary.templates, changes: { [oldId]: { revision: 'r', ownerId: user.id, baseVersion: 1, server: v2 } }, cursor: { ...s.quotationLibrary.templates.cursor!, serverTimestamp: tick() } } } }));
  api().resolveQuotationLibraryConflict('templates', oldId, 'accept_server');
  await sync();
  eq(names('templates'), [['Servidor v3', 3]]);
  // 15. Un borrado rechazado cuyo registro desaparece del servidor ya está hecho; un equipo que quedó atascado así se recupera.
  for (const kind of ['signatures', 'templates'] as const) {
    begin(session);
    const id = createOriginal(kind);
    assert.equal((await sync()).success, true);
    const record = lib()[kind].items[0];
    const rejectedDeletion = (cursor?: object) => store.setState((s) => ({ quotationLibrary: { ...s.quotationLibrary, [kind]: { ...s.quotationLibrary[kind], deletions: [{ id, ownerId: user.id, baseVersion: 1, record, rejected: { status: 403, error: 'Sin permiso' } }], ...(cursor ? { cursor } : {}) } } }) as never);
    rejectedDeletion();
    assert.match((await sync()).message, /^1 plantilla/, `${kind}: rechazado, sigue pendiente de revisar`);
    tables[kind].set(id, { record: { ...tables[kind].get(id)!.record, version: 2 }, changedAt: tick(), deleted: true });
    assert.equal((await sync()).success, true, `${kind}: el servidor ya lo borró`);
    eq([lib()[kind].items, lib()[kind].deletions, api().quotationLibrarySyncFeedback], [[], [], null]);
    rejectedDeletion({ ...lib()[kind].cursor!, serverTimestamp: tick() });
    assert.equal((await sync()).success, true, `${kind}: la cola atascada se suelta`);
    eq([lib()[kind].items, lib()[kind].deletions], [[], []]);
  }
});


await section('hidePrice (precio oculto por línea) con la API 2.19.1 y la nueva', async () => {
  const user = { id: 'owner', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'org' };
  const lines = (): QuotationLine[] => [
    { id: 'l1', kind: 'item', description: 'Panel 620 W', quantity: 10, unit: 'UD', unitPriceCents: 1_234_500, discountPct: 0, taxable: false },
    { id: 'l2', kind: 'item', description: 'Estructura', quantity: 1, unit: 'UD', unitPriceCents: 4_321_700, discountPct: 0, taxable: true },
  ];
  // La 2.19.1 valida con el `shared/` anterior, que rearma cada línea sin el campo: lo descarta sin error.
  const olderApi = (raw: unknown) => { const result = validateQuotationContent(raw); if (result.ok) result.value.items = result.value.items.map(({ hidePrice: _unknown, ...rest }) => rest); return result; };
  for (const apiVersion of ['old', 'new'] as const) {
    const { rows, puts, responses } = installLockingApi(apiVersion === 'old' ? olderApi : validateQuotationContent, { declares: apiVersion === 'new' });
    api().setSyncSettings({ serverUrl: `https://hide-${apiVersion}.invalid`, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
    store.setState({ quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationSyncFeedback: null });
    const created = api().createQuotationRecord({ client: printed, items: lines() });
    assert.ok(created.ok);
    const id = created.ok ? created.quotation.id : '';
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    assert.ok(api().updateQuotationRecord(id, { items: find(id).items.map((l) => (l.id === 'l2' ? { ...l, hidePrice: true as const } : l)) }).ok);
    assert.equal((await api().syncQuotationsWithServer()).success, true, `${apiVersion}: publica`);
    const kept = apiVersion === 'new' ? true : undefined;
    eq([api().quotationChanges[id], (rows.get(id)!.items as QuotationLine[])[1].hidePrice, find(id).items[1].hidePrice], [undefined, kept, kept],
      apiVersion === 'new' ? 'new: se guarda y vuelve' : 'old: la API lo descarta y el equipo instala lo del servidor, sin conflicto');
    let before = puts.length;
    await api().syncQuotationsWithServer();
    assert.equal(puts.length, before, `${apiVersion}: sin bucle de PUT`);
    // Emitir y aceptar: ningún 400 `quotation_locked`.
    assert.ok(api().setQuotationStatus(id, 'issued').ok);
    await api().syncQuotationsWithServer();
    assert.ok(api().setQuotationStatus(id, 'accepted').ok);
    before = responses.length;
    assert.equal((await api().syncQuotationsWithServer()).success, true);
    eq([responses.slice(before), rows.get(id)!.status, api().quotationChanges[id], find(id).items[1].hidePrice], [['ok'], 'accepted', undefined, kept], `${apiVersion}: emitida y aceptada sin 400`);
  }
  // Solo API nueva: un cliente 2.19.1 (sin el campo) cambia el estado de una emitida con precios ocultos y se conservan.
  const { rows, responses } = installLockingApi(validateQuotationContent, { declares: true });
  api().setSyncSettings({ serverUrl: 'https://hide-mixed.invalid', currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
  store.setState({ quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationSyncFeedback: null });
  const created = api().createQuotationRecord({ client: printed, items: lines().map((l) => (l.id === 'l2' ? { ...l, hidePrice: true as const } : l)) });
  const id = created.ok ? created.quotation.id : '';
  assert.ok(api().setQuotationStatus(id, 'issued').ok);
  assert.equal((await api().syncQuotationsWithServer()).success, true);
  const row = rows.get(id)!;
  const older = { ...row, status: 'void', items: (row.items as QuotationLine[]).map(({ hidePrice: _unknown, ...rest }) => rest) };
  const before = responses.length;
  const response = await QuotationSyncService.put(QuotationSyncService.transport('https://hide-mixed.invalid', () => 'synthetic'), id, older as never, row.version as number);
  eq([responses.slice(before), rows.get(id)!.status, (rows.get(id)!.items as QuotationLine[])[1].hidePrice, response.ok], [['ok'], 'void', true, true], 'cambio de estado puro: conserva el campo');
});

done();
