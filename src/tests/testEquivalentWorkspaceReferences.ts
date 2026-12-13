/**
 * Referencias por id al fusionar dos espacios equivalentes (`mergeEquivalentWorkspaces`): cada entidad sigue apuntando a lo
 * de SU espacio de origen aunque al fusionar una de las dos versiones haya recibido un id nuevo.
 *
 *  1. Reproducciones de los defectos encontrados al revisar la fusión.
 *  2. Inventario: dos espacios en los que TODO choca con cambios distintos; ninguna referencia puede cruzar de lado.
 *  3. Idempotencia: fusionar dos y tres veces da exactamente lo mismo.
 *
 * El inventario vive en `src/store/sync/workspaceReferences.ts`: un campo `…Id` nuevo sin clasificar no compila, y uno
 * clasificado como referencia que este archivo no siembra hace fallar la prueba.
 */
import assert from 'node:assert/strict';
import { PDFAttachmentStorage } from '../services/pdfAttachmentStorage';
import { flushSimulationStorePersistence, useSimulationStore as store } from '../store/useSimulationStore';
import { emptyWorkspace, type OrganizationWorkspace } from '../store/sync/organizationWorkspace';
import { annexSessionKey, createManualAnnexRegistry, manualAnnexKey, remoteAnnexCacheIndex } from '../store/sync/manualAnnexRegistry';
import { settleSessionAnnexPurge } from '../store/sync/remoteAnnexPurge';
import { mergeEquivalentWorkspaces } from '../store/sync/workspaceMerge';
import {
  ACTIVITY_REFERENCES, CLIENT_REFERENCES, COMPANY_REFERENCES, CONFLICT_REFERENCES, EQUIPMENT_REFERENCES, FOLDER_REFERENCES, OBSERVATION_REFERENCES, PROJECT_REFERENCES,
  QUOTATION_REFERENCES, SIGNATURE_REFERENCES, SNAPSHOT_REFERENCES, TEMPLATE_REFERENCES, VOID_REFERENCES, WORKSPACE_ENTITIES, mapReferences, type WorkspaceEntity,
} from '../store/sync/workspaceReferences';
import { digestFingerprint, fingerprint, matchesFingerprint } from '../store/agentActivity/undoFingerprint';
import { canonicalServerText } from '../store/persistence/equivalentServerScopes';
import type { AgentActivityEntry } from '../store/slices/agentSlice';
import { DEFAULT_LOCAL_COMPANY } from '../types/companyProfile';
import { DEFAULT_DOCUMENT_CUSTOMIZATION } from '../constants/defaultDocumentCustomization';
import { resolveGroupCatalogItem } from '../utils/equipmentGroups';
import { effectiveGenericPrice, type PendingPriceObservation } from '../store/slices/equipmentPriceSlice';
import { printedSignature } from '../features/quotations/library';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { featureScope } from '../../shared/applicationFeatures';
import { emptyQuotationContent } from '../../shared/quotations';
import type { ProjectSimulation, SolarEquipmentItem } from '../types';
import type { QuotationRecord } from '../types/quotation';
import type { QuotationSignature, QuotationTemplate } from '../types/quotationLibrary';

type Full = Required<OrganizationWorkspace>;
type Tag = 'A' | 'B';
const PINNED = 'https://solarsim.electsun.net';
const VARIANT = 'https://SolarSim.electsun.net';
const ORG = 'org-qa-referencias';
const SCOPE = featureScope(PINNED, ORG);
const USER = 'u-qa';
const stamp = '2026-12-01T12:00:00.000Z';
const later = '2026-12-05T12:00:00.000Z';
const po = (n: number) => `po-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const ws = (partial: Partial<Full> = {}): Full => ({ ...(emptyWorkspace() as Full), equipmentCatalog: [], ...partial });
const change = (baseVersion = 1) => ({ revision: `rev-${baseVersion}`, ownerId: USER, baseVersion });
const project = (id: string, name: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => {
  const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
  return { ...base, id, createdAt: stamp, updatedAt: stamp, client: { ...base.client, name, projectId: 'SP-2026-010', quoteNumber: 'C-0010' }, organizationId: ORG, syncServerUrl: PINNED, version: 3, baseVersion: 3, isDeleted: false, syncStatus: 'pending', ...extra };
};
const equipment = (id: string, name: string, extra: Partial<SolarEquipmentItem> = {}): SolarEquipmentItem => ({ id, type: 'panel', brand: 'X', modelSeries: 'X', displayName: name, organizationId: ORG, syncServerUrl: PINNED, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp, ...extra });
const quotation = (id: string, label: string, extra: Partial<QuotationRecord> = {}): QuotationRecord => ({ ...emptyQuotationContent('2026-12-01', { projectLabel: label }), id, number: 'COT-2026-0001', version: 2, baseVersion: 2, createdById: USER, createdBy: 'QA', createdAt: stamp, updatedAt: stamp, ...extra });
const library = { version: 1, baseVersion: 1, createdById: USER, createdBy: 'QA', createdAt: stamp, updatedAt: stamp };
const signature = (id: string, name: string, extra: Partial<QuotationSignature> = {}): QuotationSignature => ({ ...library, id, kind: 'signature', name, role: '', image: `data:image/png;base64,${name}`, isDefault: false, ...extra });
const template = (id: string, name: string, design: Partial<QuotationTemplate['design']> = {}): QuotationTemplate => ({ ...library, id, name, description: '', notes: '', paymentTerms: '', validityDays: null, isDefault: false, design: { ...emptyQuotationContent('2026-12-01').design, ...design } });
const collection = <T extends { id: string }>(...items: T[]) => ({ items, changes: Object.fromEntries(items.map((item) => [item.id, change()])), deletions: [], cursor: null });
const observation = (n: number, equipmentId: string, extra: Partial<PendingPriceObservation> = {}): PendingPriceObservation => ({ id: po(n), equipmentId, kind: 'generic', priceUSD: 100, source: 'manual', observedAt: stamp, scope: SCOPE, userId: USER, ...extra });
const find = <T,>(items: readonly T[] | undefined, test: (item: T) => boolean): T => { const item = (items ?? []).find(test); assert.ok(item, 'falta el registro esperado'); return item; };

const session = { serverUrl: PINNED, autoSyncEnabled: false, lastSyncTimestamp: null, authToken: 'token-qa', currentUser: { id: USER, name: 'QA', email: 'qa@example.invalid', role: 'ADMIN' as const, organizationId: ORG } };

const failures: string[] = [];
/** Cada caso corre aunque otro falle: el informe dice todos los que fallan. */
async function check(name: string, run: () => void | Promise<void>) {
  try { await run(); } catch (error) { failures.push(`✗ ${name}\n    ${(error as Error).message.split('\n').slice(0, 12).join('\n    ')}`); }
}

// ── 1. Reproducciones ────────────────────────────────────────────────────────────────────────────────────────────────

await check('1. los precios pendientes siguen al equipo y a la propuesta de su espacio', () => {
  const side = (tag: Tag, price: number) => ws({
    equipmentCatalog: [equipment('eq', `Panel ${tag}`)], equipmentChanges: { eq: { scope: SCOPE, baseVersion: 1, revision: tag } },
    projects: [project('p', `Propuesta ${tag}`)],
    pricePending: { observations: [observation(price, 'eq', { priceUSD: price }), observation(price + 1, 'eq', { kind: 'observation', source: 'proposal', projectId: 'p', priceUSD: price })], voids: [] },
    proposalPriceLive: { 'p|eq': po(price + 1) },
  });
  const merged = mergeEquivalentWorkspaces(side('A', 100), side('B', 999), SCOPE) as Full;
  const copy = find(merged.equipmentCatalog, (item) => item.id !== 'eq');
  const copiedProject = find(merged.projects, (item) => item.id !== 'p');
  const state = { syncSettings: session, genericPrices: merged.genericPrices, pricePending: merged.pricePending };
  assert.equal(effectiveGenericPrice(state, 'eq')?.priceUSD, 100, 'el genérico del secundario no se aplica al equipo del principal');
  assert.equal(effectiveGenericPrice(state, copy.id)?.priceUSD, 999, 'la copia conserva su genérico pendiente');
  const [, , generic, live] = merged.pricePending.observations;
  assert.deepEqual(merged.pricePending.observations.map((o) => [o.id, o.equipmentId, o.projectId]), [
    [po(100), 'eq', undefined], [po(101), 'eq', 'p'], [generic.id, copy.id, undefined], [live.id, copy.id, copiedProject.id],
  ], 'los que se reenvían iguales conservan su id; referencias de su espacio');
  assert.equal(new Set([po(999), po(1000), generic.id, live.id]).size, 4, 'los que cambian de equipo o propuesta son registros nuevos (testEquivalentWorkspacePriceReceipt)');
  assert.deepEqual(merged.proposalPriceLive, { 'p|eq': po(101), [`${copiedProject.id}|${copy.id}`]: live.id });
});

await check('1b. equipo copiado y propuesta no copiada: el registro vivo también sigue al equipo', () => {
  const side = (tag: Tag, n: number) => ws({
    equipmentCatalog: [equipment('eq', `Panel ${tag}`)], equipmentChanges: { eq: { scope: SCOPE, baseVersion: 1, revision: tag } },
    projects: tag === 'B' ? [project('solo-b', 'Solo B')] : [], proposalPriceLive: tag === 'B' ? { 'solo-b|eq': po(n) } : {},
  });
  const merged = mergeEquivalentWorkspaces(side('A', 1), side('B', 2), SCOPE) as Full;
  const copy = find(merged.equipmentCatalog, (item) => item.id !== 'eq');
  assert.deepEqual(merged.proposalPriceLive, { [`solo-b|${copy.id}`]: po(2) });
});

await check('2. una cotización imprime la firma de su espacio', () => {
  const side = (tag: Tag, id: string) => ws({
    quotationLibrary: { signatures: collection(signature('s', `Firma ${tag}`)), templates: collection(template('t', `Plantilla ${tag}`, { signatureId: 's' })) },
    quotations: [quotation(id, `Obra ${tag}`, { design: { ...emptyQuotationContent('2026-12-01').design, signatureId: 's', templateId: 't' } })], quotationChanges: { [id]: change() },
  });
  const merged = mergeEquivalentWorkspaces(side('A', 'qa'), side('B', 'qb'), SCOPE) as Full;
  const { signatures, templates } = merged.quotationLibrary;
  for (const tag of ['A', 'B'] as Tag[]) {
    const own = find(merged.quotations, (q) => q.projectLabel === `Obra ${tag}`);
    assert.match(printedSignature(own, signatures.items)?.name ?? '', new RegExp(`^Firma ${tag}`), `la cotización ${tag} imprime la firma ${tag}`);
    const ownTemplate = find(templates.items, (t) => t.name.startsWith(`Plantilla ${tag}`));
    assert.equal(own.design.templateId, ownTemplate.id);
    assert.match(find(signatures.items, (s) => s.id === ownTemplate.design.signatureId).name, new RegExp(`^Firma ${tag}`), `la plantilla ${tag} usa la firma ${tag}`);
  }
});

await check('2b. un borrador sin firma elegida conserva la predeterminada de su espacio', () => {
  const side = (tag: Tag, id: string) => ws({
    quotationLibrary: { signatures: collection(signature('s', `Firma ${tag}`, { isDefault: true })), templates: collection() },
    quotations: [quotation(id, `Obra ${tag}`)], quotationChanges: { [id]: change() },
  });
  const merged = mergeEquivalentWorkspaces(side('A', 'qa'), side('B', 'qb'), SCOPE) as Full;
  for (const tag of ['A', 'B'] as Tag[])
    assert.match(printedSignature(find(merged.quotations, (q) => q.projectLabel === `Obra ${tag}`), merged.quotationLibrary.signatures.items)?.name ?? '', new RegExp(`^Firma ${tag}`));
});

await check('3. con la principal en la papelera gana la secundaria y cada cotización sigue a la suya', () => {
  const side = (tag: Tag, isDeleted: boolean) => ws({
    projects: [project('p', `Propuesta ${tag}`, { isDeleted })], activeProjectId: 'p',
    quotations: [quotation(`q${tag}`, `Obra ${tag}`, { sourceProjectId: 'p' })], quotationChanges: { [`q${tag}`]: change() },
    pricePending: { observations: [observation(tag === 'A' ? 1 : 2, 'eq', { kind: 'observation', source: 'proposal', projectId: 'p' })], voids: [] },
  });
  const merged = mergeEquivalentWorkspaces(side('A', true), side('B', false), SCOPE) as Full;
  const kept = find(merged.projects, (p) => p.id === 'p');
  const copy = find(merged.projects, (p) => p.id !== 'p');
  assert.deepEqual([kept.client.name, kept.isDeleted, copy.isDeleted], ['Propuesta B', false, true]);
  assert.deepEqual(merged.quotations.map((q) => [q.id, q.sourceProjectId]), [['qA', copy.id], ['qB', 'p']]);
  assert.deepEqual(merged.pricePending.observations.map((o) => [o.projectId, o.id === po(1) || o.id === po(2)]), [[copy.id, false], ['p', true]]);
  assert.equal(merged.activeProjectId, 'p');
});

const initial = store.getState();
async function boot(state: Record<string, unknown>) {
  store.setState(initial, true);
  flushSimulationStorePersistence();
  localStorage.clear();
  localStorage.setItem('solarsim-pro-storage', JSON.stringify({ state: { sidebarTheme: 'light', activeView: 'dashboard', ...state }, version: 0 }));
  const g = globalThis as { window?: unknown };
  g.window = { location: { origin: 'file://', pathname: '/index.html' }, electronAPI: { checkForUpdates: async () => ({ success: true }) } };
  try { await store.persist.rehydrate(); } finally { delete g.window; }
  await settleSessionAnnexPurge();
  return store.getState();
}

await check('4. normalizar la URL conserva los anexos descargados de la misma cuenta, y solo esos', async () => {
  const bytes = new TextEncoder().encode('%PDF-1.7 sintetico').buffer as ArrayBuffer;
  const sessions: Record<string, string> = {
    'att-propio': annexSessionKey(VARIANT, ORG, USER), 'att-puerto': annexSessionKey(`${PINNED}:443`, ORG, USER), 'att-canonico': annexSessionKey(PINNED, ORG, USER),
    'att-otra-org': annexSessionKey(VARIANT, 'org-otra', USER), 'att-otro-usuario': annexSessionKey(VARIANT, ORG, 'u-otro'), 'att-otro-servidor': annexSessionKey('https://otro.example.invalid', ORG, USER),
  };
  for (const [id, key] of Object.entries(sessions)) {
    await PDFAttachmentStorage.saveAttachment(id, 'p', `${id}.pdf`, bytes);
    remoteAnnexCacheIndex.record(id, { projectId: 'p', session: key, savedAt: stamp });
  }
  const state = await boot({ syncSettings: { ...session, serverUrl: VARIANT }, workspaceScope: featureScope(VARIANT, ORG), projects: [project('p', 'P', { syncServerUrl: VARIANT })], organizationWorkspaces: {} });
  assert.equal(state.syncSettings.serverUrl, PINNED);
  for (const id of ['att-propio', 'att-puerto', 'att-canonico']) {
    assert.equal(await PDFAttachmentStorage.hasAttachment(id), true, `${id}: sigue disponible sin conexión`);
    assert.equal(remoteAnnexCacheIndex.get(id)?.session, annexSessionKey(PINNED, ORG, USER), `${id}: se purgará al cerrar sesión`);
  }
  for (const id of ['att-otra-org', 'att-otro-usuario', 'att-otro-servidor']) assert.equal(await PDFAttachmentStorage.hasAttachment(id), false, `${id}: ajeno, se purga`);
});

// ── 2. Inventario ────────────────────────────────────────────────────────────────────────────────────────────────────

/** El id que cada entidad tiene en los DOS espacios. Al ser únicos como texto, un cruce se ve en cualquier parte. */
const ID: Record<WorkspaceEntity, string> = { folder: 'id-folder', client: 'id-client', equipment: 'id-equipment', company: 'id-company', signature: 'id-signature', template: 'id-template', project: 'id-project', price: po(7) };
const linkedCustomization = (tag: Tag): Full['defaultDocumentCustomization'] => ({ ...DEFAULT_DOCUMENT_CUSTOMIZATION, attachedPdfs: [{ id: `att-${tag}`, title: `Ficha ${tag}`, fileName: `${tag}.pdf`, fileSize: 1, pageCount: 1, enabled: true, addToTableOfContents: true, uploadedAt: stamp, catalogItemId: ID.equipment }] });
const linkedSpecs = (qty: number) => ({ ...structuredClone(BENCHMARK_PROJECT).specs,
  panels: [{ id: 'grupo-panel', brandModel: 'Panel', quantity: qty, catalogItemId: ID.equipment, genericPriceInfo: { priceUSD: 100, observedAt: stamp, observationId: ID.price } }],
  inverters: [{ id: 'grupo-inversor', brandModel: 'Inversor', quantity: 1, catalogItemId: ID.equipment, genericPriceInfo: { priceUSD: 100, observedAt: stamp, observationId: ID.price } }],
  batteries: [{ id: 'grupo-bateria', brandModel: 'Batería', quantity: 1, catalogItemId: ID.equipment, genericPriceInfo: { priceUSD: 100, observedAt: stamp, observationId: ID.price } }],
}) as unknown as ProjectSimulation['specs'];
const linkedProject = (id: string, tag: Tag, extra: Partial<ProjectSimulation> = {}) => project(id, `${tag} ${id === ID.project ? 'principal' : 'otra'}`, {
  folderId: ID.folder, clientId: ID.client, companyProfileId: ID.company, specs: linkedSpecs(tag === 'A' ? 10 : 20), customization: linkedCustomization(tag),
  commercial: { status: 'draft', reports: [{ id: `rep-${id}-${tag}`, projectId: id, type: 'note', title: tag, date: stamp, createdAt: stamp, updatedAt: stamp }] } as unknown as ProjectSimulation['commercial'],
  ...extra,
});
const linkedQuotation = (id: string, tag: Tag) => quotation(id, `${tag} cotización`, {
  folderId: ID.folder, clientId: ID.client, sourceProjectId: ID.project,
  design: { ...emptyQuotationContent('2026-12-01').design, signatureId: ID.signature, stampId: ID.signature, templateId: ID.template },
  items: [{ id: `linea-${tag}`, description: tag, quantity: 1, unitPrice: 1, catalogItemId: ID.equipment }] as unknown as QuotationRecord['items'],
  attachments: [{ id: `adj-${tag}`, name: tag, catalogItemId: ID.equipment, sourceProjectId: ID.project }] as unknown as QuotationRecord['attachments'],
});
const childOf = (tag: Tag) => linkedProject('id-child', tag, { proposalLink: { parentId: ID.project, color: '#123456' } as unknown as ProjectSimulation['proposalLink'] });

/** Un espacio con TODAS las entidades, los mismos ids en los dos lados y todo con cambios sin enviar. */
function inventorySide(tag: Tag, options: { trashed?: boolean; factory?: boolean } = {}): Full {
  const main = linkedProject(ID.project, tag, { isDeleted: !!options.trashed });
  const beforeSpecs = linkedSpecs(1);
  const activity = (id: string, targetType: AgentActivityEntry['targetType'], targetId: string, extra: Partial<AgentActivityEntry> = {}): AgentActivityEntry => ({ id: `act-${id}-${tag}`, at: stamp, source: 'app', tool: 'x', kind: 'update', targetType, targetId, title: tag, changes: [], status: 'applied', ...extra } as AgentActivityEntry);
  return ws({
    folders: [{ id: ID.folder, name: `${tag} carpeta`, visibility: 'organization', organizationId: ORG, createdById: USER, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp } as unknown as Full['folders'][number]],
    folderChanges: { [ID.folder]: change() },
    clients: [{ id: ID.client, name: `${tag} cliente`, organizationId: ORG, createdById: USER, version: 1, baseVersion: 1, createdAt: stamp, updatedAt: stamp } as unknown as Full['clients'][number]],
    clientChanges: { [ID.client]: change() },
    equipmentCatalog: [equipment(ID.equipment, `${tag} equipo`)], equipmentChanges: { [ID.equipment]: { scope: SCOPE, baseVersion: 1, revision: tag } },
    companies: [...(emptyWorkspace() as Full).companies, { ...DEFAULT_LOCAL_COMPANY, id: ID.company, name: `${tag} empresa`, isDefault: false }],
    activeCompanyId: options.factory ? DEFAULT_LOCAL_COMPANY.id : ID.company,
    localUserProfile: { ...(emptyWorkspace() as Full).localUserProfile, activeCompanyId: options.factory ? DEFAULT_LOCAL_COMPANY.id : ID.company },
    documentTemplatesByCompany: { [ID.company]: linkedCustomization(tag) }, defaultDocumentCustomization: options.factory ? DEFAULT_DOCUMENT_CUSTOMIZATION : linkedCustomization(tag),
    quotationLibrary: {
      signatures: collection(signature(ID.signature, `${tag} firma`)),
      templates: { ...collection(template(ID.template, `${tag} plantilla`, { signatureId: ID.signature })), deletions: [{ id: `plantilla-borrada-${tag}`, baseVersion: 1, operationId: tag, record: template(`plantilla-borrada-${tag}`, `${tag} borrada`, { signatureId: ID.signature }) }] as unknown as Full['quotationLibrary']['templates']['deletions'] },
    },
    projects: [main, childOf(tag)], activeProjectId: ID.project,
    projectDeletionQueue: [{ id: `borrada-${tag}`, scope: SCOPE, baseVersion: 1, project: linkedProject(`borrada-${tag}`, tag) }] as unknown as Full['projectDeletionQueue'],
    projectConflicts: { [`${SCOPE}|${ID.project}`]: { projectId: ID.project, scope: SCOPE, localProject: main, serverProject: project(ID.project, 'servidor'), serverVersion: 9, detectedAt: stamp } as unknown as Full['projectConflicts'][string] },
    snapshotsByProject: { [ID.project]: [{ id: `punto-${tag}`, projectId: ID.project, name: tag, createdAt: stamp, data: main } as unknown as Full['snapshotsByProject'][string][number]] },
    quotations: [linkedQuotation('id-quotation', tag)], quotationChanges: { 'id-quotation': change() },
    quotationDeletionQueue: [{ id: `cot-borrada-${tag}`, baseVersion: 1, operationId: tag, quotation: linkedQuotation(`cot-borrada-${tag}`, tag) }] as unknown as Full['quotationDeletionQueue'],
    // El derivado va antes que su origen: el orden de la cola no importa. `supplierName` dice de qué espacio es cada uno.
    pricePending: { observations: [
      observation(8, ID.equipment, { source: 'proposal', derivedFromId: ID.price, supplierName: `${tag} derivado` }),
      observation(7, ID.equipment, { kind: 'observation', source: 'proposal', projectId: ID.project, supplierName: `${tag} precio` }),
    ], voids: [] },
    proposalPriceLive: { [`${ID.project}|${ID.equipment}`]: ID.price },
    agentActivity: [
      activity('nueva', 'project', ID.project, { at: later, subject: { proposalId: ID.project, label: tag, outsideOpen: false }, undo: { before: { specs: beforeSpecs }, afterFingerprint: digestFingerprint(fingerprint({ specs: main.specs })) } }),
      activity('vieja', 'project', ID.project, { undo: { before: { specs: linkedSpecs(2) }, afterFingerprint: digestFingerprint(fingerprint({ specs: beforeSpecs })) } }),
      activity('lote', 'equipment', ID.equipment, { undo: { op: 'catalog', priceObservationIds: [ID.price], before: { updated: { [ID.equipment]: { displayName: 'antes' } }, created: { [ID.equipment]: 'huella' } }, afterFingerprint: '' } }),
      activity('cliente', 'client', ID.client),
    ],
  });
}

type Row = { table: string; references: Readonly<Record<string, string>>; tag: Tag; document: object };
const tagOf = (text: string | undefined): Tag => { assert.match(text ?? '', /^[AB]( |$)/); return text![0] as Tag; };
/** Todo documento del espacio que referencia a otro, con su tabla y el espacio del que viene. */
function referencingDocuments(w: Full): Row[] {
  const row = (table: string, references: Readonly<Record<string, string>>, tag: Tag, document: object): Row => ({ table, references, tag, document });
  const proposal = (table: string, p: ProjectSimulation) => row(table, PROJECT_REFERENCES, tagOf(p.client.name), p);
  const conflicts = Object.values(w.projectConflicts);
  const snapshots = Object.values(w.snapshotsByProject).flat();
  const withoutDocuments = <T extends object>(value: T, ...fields: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !fields.includes(key)));
  return [
    ...w.projects.map((p) => proposal('propuesta', p)),
    ...w.projectDeletionQueue.map((c) => proposal('propuesta (cola de borrado)', c.project!)),
    ...snapshots.map((s) => row('punto de historial', SNAPSHOT_REFERENCES, s.id.slice(-1) as Tag, withoutDocuments(s, 'data'))),
    ...snapshots.map((s) => proposal('propuesta (historial)', s.data)),
    ...conflicts.map((c) => row('conflicto', CONFLICT_REFERENCES, tagOf(c.localProject!.client.name), withoutDocuments(c, 'localProject', 'serverProject'))),
    ...conflicts.map((c) => proposal('propuesta (conflicto)', c.localProject!)),
    ...w.quotations.map((q) => row('cotización', QUOTATION_REFERENCES, tagOf(q.projectLabel), q)),
    ...w.quotationDeletionQueue.map((c) => row('cotización (cola de borrado)', QUOTATION_REFERENCES, tagOf(c.quotation!.projectLabel), c.quotation!)),
    ...w.quotationLibrary.templates.items.map((t) => row('plantilla', TEMPLATE_REFERENCES, tagOf(t.name), t)),
    ...w.quotationLibrary.templates.deletions.map((c) => row('plantilla (cola de borrado)', TEMPLATE_REFERENCES, tagOf(c.record!.name), c.record!)),
    ...w.pricePending.observations.map((o) => row('precio pendiente', OBSERVATION_REFERENCES, tagOf(o.supplierName), o)),
    ...w.agentActivity.map((e) => row('actividad', ACTIVITY_REFERENCES, e.title as Tag, e)),
  ];
}
const isReference = ([, target]: [string, string]) => !target.startsWith('fija: ');
const valuesAt = (document: object, path: string, target: string): string[] => {
  const found: string[] = [];
  mapReferences(document, { [path]: target as WorkspaceEntity }, (_entity, id) => { found.push(id); return id; });
  return found;
};
/** Id final de cada entidad de un lado, localizado por su contenido. */
function finalIds(w: Full, tag: Tag): Record<WorkspaceEntity, string> {
  const own = <T extends { id: string }>(items: readonly T[], name: (item: T) => string | undefined) => find(items, (item) => (name(item) ?? '').startsWith(`${tag} `)).id;
  return {
    folder: own(w.folders, (f) => f.name), client: own(w.clients, (c) => c.name), equipment: own(w.equipmentCatalog, (e) => e.displayName), company: own(w.companies, (c) => c.name),
    signature: own(w.quotationLibrary.signatures.items, (s) => s.name), template: own(w.quotationLibrary.templates.items, (t) => t.name),
    project: find(w.projects, (p) => p.client.name.startsWith(`${tag} principal`)).id, price: find(w.pricePending.observations, (o) => o.supplierName === `${tag} precio`).id,
  };
}
const same = (actual: unknown, expected: unknown, message: string) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message);

await check('inventario: los espacios de prueba siembran TODAS las referencias de las tablas', () => {
  const missing = new Set<string>();
  const seeded = referencingDocuments(inventorySide('A'));
  for (const row of seeded) for (const [path, target] of Object.entries(row.references).filter(isReference)) {
    const peers = seeded.filter((other) => other.references === row.references);
    if (!peers.some((other) => valuesAt(other.document, path, target).includes(ID[target as WorkspaceEntity]))) missing.add(`${row.table}.${path}`);
  }
  assert.deepEqual([...missing], [], 'una referencia nueva de workspaceReferences.ts se siembra en inventorySide');
  const exercised = new Set<unknown>(seeded.map((row) => row.references));
  for (const [name, table] of Object.entries({ PROJECT_REFERENCES, QUOTATION_REFERENCES, TEMPLATE_REFERENCES, SIGNATURE_REFERENCES, FOLDER_REFERENCES, CLIENT_REFERENCES, COMPANY_REFERENCES, EQUIPMENT_REFERENCES, OBSERVATION_REFERENCES, VOID_REFERENCES, SNAPSHOT_REFERENCES, CONFLICT_REFERENCES, ACTIVITY_REFERENCES }))
    assert.ok(exercised.has(table) || !Object.entries(table).some(isReference), `${name} tiene referencias y ningún documento la recorre`);
});

for (const swap of [false, true]) {
  const label = swap ? 'la principal en la papelera (el secundario conserva el id de la propuesta)' : 'el principal conserva todos los ids';
  const a = inventorySide('A', { trashed: swap, factory: swap });
  const b = inventorySide('B');
  const untouched = structuredClone([a, b]);
  const merged = mergeEquivalentWorkspaces(a, b, SCOPE) as Full;

  await check(`inventario, ${label}: cada referencia apunta a lo de su espacio`, () => {
    same([a, b], untouched, 'la fusión no muta los espacios');
    const ids = { A: finalIds(merged, 'A'), B: finalIds(merged, 'B') };
    for (const entity of WORKSPACE_ENTITIES) {
      assert.notEqual(ids.A[entity], ids.B[entity], `${entity}: hay una versión por espacio`);
      // Con la propuesta del principal copiada, los dos precios cambian de referencias: ninguno conserva el id.
      if (swap && entity === 'price') assert.ok(!Object.values(ids).some((own) => own.price === ID.price));
      else assert.equal(ids[swap && entity === 'project' ? 'B' : 'A'][entity], ID[entity], `${entity}: quién conserva el id`);
    }
    const wrong: string[] = [];
    for (const { table, references, tag, document } of referencingDocuments(merged)) for (const [path, target] of Object.entries(references).filter(isReference)) {
      const own = path === 'commercial.reports.[].projectId' ? (document as ProjectSimulation).id : ids[tag][target as WorkspaceEntity];
      for (const id of valuesAt(document, path, target)) if (id !== own) wrong.push(`${tag} ${table}.${path} → ${id} (se esperaba ${own})`);
    }
    assert.deepEqual(wrong, []);

    // Sin tablas: ningún id del otro lado en ninguna parte de lo de cada espacio (también claves e ids sin sufijo «Id»).
    const entityOf = (tag: Tag) => merged.agentActivity.filter((e) => e.title === tag);
    for (const tag of ['A', 'B'] as Tag[]) {
      const other = tag === 'A' ? 'B' : 'A';
      const text = JSON.stringify([referencingDocuments(merged).filter((row) => row.tag === tag).map((row) => row.document), entityOf(tag), merged.companies.filter((c) => c.name.startsWith(`${tag} `))]);
      for (const entity of WORKSPACE_ENTITIES) assert.ok(!text.includes(`"${ids[other][entity]}"`), `${tag} nombra ${ids[other][entity]} (${entity} de ${other})`);
    }
    const child = (tag: Tag) => find(merged.projects, (p) => p.client.name.startsWith(`${tag} otra`));
    assert.equal(child('B').proposalLink?.parentId, ids.B.project);
    assert.equal(child('A').proposalLink?.parentId, swap ? null : ID.project, 'una principal copiada en la papelera no se puede enlazar: la API lo rechazaría');

    // Mapas con ids en la clave y campos sueltos.
    for (const tag of ['A', 'B'] as Tag[]) {
      assert.equal(merged.proposalPriceLive[`${ids[tag].project}|${ids[tag].equipment}`], ids[tag].price);
      same(merged.documentTemplatesByCompany[ids[tag].company].attachedPdfs?.map((pdf) => [pdf.id, pdf.catalogItemId]), [[`att-${tag}`, ids[tag].equipment]], 'plantilla de documento de su empresa');
      same(merged.snapshotsByProject[ids[tag].project].map((s) => [s.id, s.projectId, s.data.id]), [[`punto-${tag}`, ids[tag].project, ids[tag].project]], 'historial');
      const entry = (name: string) => find(merged.agentActivity, (e) => e.id === `act-${name}-${tag}`);
      assert.deepEqual(['nueva', 'lote', 'cliente'].map((name) => entry(name).targetId), [ids[tag].project, ids[tag].equipment, ids[tag].client]);
      same([entry('lote').undo?.before.updated, entry('lote').undo?.before.created].map((r) => Object.keys(r as object)), [[ids[tag].equipment], [ids[tag].equipment]], 'lote de catálogo');
      const own = find(merged.projects, (p) => p.id === ids[tag].project);
      assert.ok(matchesFingerprint(entry('nueva').undo!.afterFingerprint, { specs: own.specs }), `${tag}: el último cambio del asistente se puede deshacer`);
      assert.ok(matchesFingerprint(entry('vieja').undo!.afterFingerprint, entry('nueva').undo!.before), `${tag}: y después el anterior`);
    }
    const active = swap ? 'B' : 'A';
    assert.equal(merged.activeProjectId, ids[active].project);
    assert.deepEqual([merged.activeCompanyId, merged.localUserProfile.activeCompanyId], [ids[active].company, ids[active].company]);
    assert.equal(merged.defaultDocumentCustomization.attachedPdfs?.[0].catalogItemId, ids[active].equipment);
    const conflict = merged.projectConflicts[`${SCOPE}|${ID.project}`];
    assert.equal(tagOf(conflict.localProject!.client.name), active, 'el conflicto viaja con quien conserva el id');
    assert.equal(conflict.serverProject.client.name, 'servidor');
  });

  await check(`idempotencia, ${label}: repetir la fusión no cambia nada ni crea copias`, () => {
    const ids = (w: Full) => [w.folders, w.clients, w.equipmentCatalog, w.companies, w.quotationLibrary.signatures.items, w.quotationLibrary.templates.items, w.projects, w.quotations, w.pricePending.observations].map((items) => items.map((item) => item.id));
    assert.deepEqual(ids(merged).map((list) => new Set(list).size), [2, 2, 2, 3, 2, 2, 4, 2, 4]);
    assert.deepEqual(ids(mergeEquivalentWorkspaces(a, b, SCOPE) as Full), ids(merged), 'desde cero: los mismos ids');
    const twice = mergeEquivalentWorkspaces(merged, b, SCOPE) as Full;
    same(twice, merged, 'segunda vez');
    same(mergeEquivalentWorkspaces(twice, b, SCOPE), merged, 'tercera vez');
  });
}

// ── 3. Casos que las tablas no expresan ──────────────────────────────────────────────────────────────────────────────

await check('un documento sin cambios pendientes no se toca: sus referencias son del servidor', () => {
  const synced = linkedProject('sincronizada', 'B', { syncStatus: 'synced' });
  const sent = linkedQuotation('enviada', 'B');
  const b = inventorySide('B');
  const merged = mergeEquivalentWorkspaces(inventorySide('A'), { ...b, projects: [...b.projects, synced], quotations: [...b.quotations, sent] }, SCOPE) as Full;
  same(find(merged.projects, (p) => p.id === 'sincronizada'), synced, 'propuesta');
  same(find(merged.quotations, (q) => q.id === 'enviada'), sent, 'cotización');
});

await check('un grupo vinculado por su id o por el nombre exacto sigue a su equipo', () => {
  const side = (tag: Tag) => ws({
    equipmentCatalog: [equipment('eq', tag === 'A' ? 'Panel' : 'Panel ajustado')], equipmentChanges: { eq: { scope: SCOPE, baseVersion: 1, revision: tag } },
    projects: [project(`p${tag}`, tag, { specs: { ...linkedSpecs(1), panels: [{ id: 'eq', brandModel: 'x', quantity: 1 }, { id: 'g2', brandModel: tag === 'A' ? 'Panel' : 'Panel ajustado', quantity: 1 }, { id: 'eq', brandModel: 'a mano', quantity: 1, manualModel: true }] } as unknown as ProjectSimulation['specs'] })],
  });
  const merged = mergeEquivalentWorkspaces(side('A'), side('B'), SCOPE) as Full;
  const copy = find(merged.equipmentCatalog, (e) => e.id !== 'eq');
  const linked = (id: string) => find(merged.projects, (p) => p.id === id).specs.panels!.map((g) => resolveGroupCatalogItem(g, 'panel', merged.equipmentCatalog)?.id ?? null);
  assert.deepEqual(linked('pA'), ['eq', 'eq', null]);
  assert.deepEqual(linked('pB'), [copy.id, copy.id, null]);
});

await check('carpeta y cliente borrados en un espacio: lo pendiente del otro pierde solo ese enlace', () => {
  const base = inventorySide('B');
  const b: Full = { ...base, folderChanges: {}, clientChanges: {} };
  const a = ws({ folderDeletionQueue: [{ id: ID.folder, baseVersion: 1, operationId: 'x' }] as unknown as Full['folderDeletionQueue'], clientDeletionQueue: [{ id: ID.client, baseVersion: 1, operationId: 'y' }] as unknown as Full['clientDeletionQueue'] });
  const merged = mergeEquivalentWorkspaces(a, b, SCOPE) as Full;
  for (const doc of [...merged.projects, ...merged.quotations]) assert.deepEqual([doc.folderId, doc.clientId], [undefined, undefined], doc.id);
  same(mergeEquivalentWorkspaces(merged, b, SCOPE), merged, 'repetir');
});

await check('el precio vivo de una propuesta es el del espacio cuya versión se conservó', () => {
  const side = (tag: Tag, syncStatus: 'synced' | 'pending') => ws({ projects: [project('p', tag, { syncStatus })], proposalPriceLive: { 'p|eq': po(tag === 'A' ? 1 : 2) } });
  assert.deepEqual((mergeEquivalentWorkspaces(side('A', 'synced'), side('B', 'pending'), SCOPE) as Full).proposalPriceLive, { 'p|eq': po(2) });
  assert.deepEqual((mergeEquivalentWorkspaces(side('A', 'pending'), side('B', 'synced'), SCOPE) as Full).proposalPriceLive, { 'p|eq': po(1) });
});

await check('una cadena de propuestas enlazadas sigue entera en su espacio', () => {
  const chain = (tag: Tag) => ws({ projects: ['p3', 'p2', 'p1'].map((id) => project(id, id === 'p1' ? `${tag} p1` : 'igual', {
    proposalLink: { parentId: id === 'p1' ? null : `p${Number(id[1]) - 1}`, color: '#123456' } as unknown as ProjectSimulation['proposalLink'],
  })) });
  const merged = mergeEquivalentWorkspaces(chain('A'), chain('B'), SCOPE) as Full;
  const root = find(merged.projects, (p) => p.client.name.startsWith('B p1'));
  assert.equal(root.id.startsWith('proj-'), true);
  // Iguales tal como estaban guardadas: una sola, y con la principal de quien conserva el id.
  assert.deepEqual(merged.projects.filter((p) => p.id.startsWith('p') && !p.id.startsWith('proj-')).map((p) => [p.id, p.proposalLink?.parentId]), [['p3', 'p2'], ['p2', 'p1'], ['p1', null]]);
  same(mergeEquivalentWorkspaces(merged, chain('B'), SCOPE), merged, 'repetir');
});

await check('el registro de anexos manuales pasa a la URL canónica; si dos claves coinciden, la más reciente', () => {
  const registry = createManualAnnexRegistry(null);
  registry.set(manualAnnexKey(VARIANT, ORG, 'p', 'x'), { status: 'conflict', sha256: 'h', updatedAt: later });
  registry.set(manualAnnexKey(PINNED, ORG, 'p', 'x'), { status: 'pending', updatedAt: stamp });
  registry.set(manualAnnexKey('https://otro.example.invalid', ORG, 'p', 'x'), { status: 'synced', updatedAt: stamp });
  registry.rekey(canonicalServerText(PINNED));
  assert.equal(registry.get(manualAnnexKey(PINNED, ORG, 'p', 'x'))?.status, 'conflict');
  assert.equal(registry.get(manualAnnexKey(VARIANT, ORG, 'p', 'x')), undefined);
  assert.equal(registry.get(manualAnnexKey('https://otro.example.invalid', ORG, 'p', 'x'))?.status, 'synced');
});

store.setState(initial, true);
localStorage.clear();
if (failures.length) { console.error(`${failures.join('\n')}\n${failures.length} caso(s) fallan.`); process.exit(1); }
console.log('PASS: al fusionar espacios equivalentes cada referencia sigue en su lado.');
process.exit(0);
