// Proveedores en el directorio de clientes y logos de clientes y proveedores impresos en las cotizaciones
// (docs/CLIENTS.md#roles-y-logo, docs/QUOTATION_EDITOR.md). Validación compartida, store, sincronización con subida del
// logo como activo, copia de datos y logo a la cotización, hoja A4 y persistencia local.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import './support/cssStub';
import './support/assetStub';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore as store, useSimulationStore } from '../store/useSimulationStore';
import { filterClients, hasClientRole, validateClientInput } from '../../shared/clients';
import { assetRef } from '../../shared/documentAssets';
import { emptyQuotationContent, validateQuotationContent, withoutLocalOnlyMissingIn, type QuotationContent } from '../../shared/quotations';
import { ClientSyncService } from '../services/clientSyncService';
import { DocumentAssetService } from '../services/documentAssetService';
import { quotationEditorActions } from '../features/quotations/editorActions';
import { keepLocalImages, publishableContent, quotationImageSlots, registerImageRef } from '../store/sync/quotationContent';
import { QuotationSheet, type QuotationSheetData } from '../components/quotations/sheet/QuotationSheet';
import { estimatePartiesHeight } from '../features/quotations/paginate';
import { createPersistedDocumentAssets } from '../store/persistence/persistedDocumentAssets';
import { setRecipientLogo, setRecipientRole } from '../domain/quotationEdit';
import { CLIENT_LOGO_REJECTED, readClientLogo } from '../features/clients/clientLogo';
import { dataUrlToBytes } from '../utils/dataUrl';
import type { ClientRecord } from '../types/client';
import type { QuotationRecord } from '../types/quotation';
import { section, finish, resetEachSection, restoreEachSection } from './support/testKitA';

resetEachSection(useSimulationStore);
restoreEachSection(ClientSyncService, DocumentAssetService);

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SVG = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const PNG_REF = assetRef(sha(PNG));
const OTHER_REF = assetRef('c'.repeat(64));
const record = (id: string, extra: Partial<ClientRecord> = {}): ClientRecord => ({
  id, kind: 'empresa', role: 'cliente', name: id, taxId: '', phone: '', email: '', address: '', province: '', notes: '', logo: '', createdAt: '2026-12-01T00:00:00.000Z', ...extra,
});
const localMode = () => store.setState({
  syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
  clients: [], clientChanges: {}, clientDeletionQueue: [], quotations: [], quotationChanges: {},
});

await section('ClientRolesAndLogoValidation', async () => {
  const supplier = validateClientInput({ name: 'Distribuidora Solar del Caribe', role: 'proveedor', logo: PNG });
  assert.ok(supplier.ok);
  assert.equal(supplier.value.role, 'proveedor');
  assert.equal(supplier.value.logo, PNG);
  assert.equal(validateClientInput({ name: 'X', logo: SVG }).ok, false, 'sin SVG');
  assert.equal(validateClientInput({ name: 'X', role: 'socio' }).ok, false);
  // Un registro sin rol (guardado antes de 2.19.2) es un cliente; `ambos` sale en las dos listas.
  const legacy = { id: 'legacy', kind: 'persona' as const, name: 'Antiguo', email: '', phone: '', taxId: '' };
  const all = [legacy, record('Cliente A'), record('Proveedor B', { role: 'proveedor' }), record('Mixto C', { role: 'ambos' })];
  assert.deepEqual(filterClients(all, '', 'all', 'cliente').map((c) => c.id), ['legacy', 'Cliente A', 'Mixto C']);
  assert.deepEqual(filterClients(all, '', 'all', 'proveedor').map((c) => c.id), ['Mixto C', 'Proveedor B']);
  assert.equal(filterClients(all, '', 'all').length, 4, 'por defecto, todos (el MCP remoto no cambia)');
  assert.equal(hasClientRole({}, 'cliente'), true);
  assert.equal(hasClientRole({ role: 'proveedor' }, 'cliente'), false);
});

await section('ClientRolesStore', async () => {
  localMode();
  const created = store.getState().createClientRecord({ kind: 'empresa', role: 'proveedor', name: 'Distribuidora Solar del Caribe', logo: PNG });
  assert.ok(created.ok);
  assert.equal(created.client.role, 'proveedor');
  assert.equal(created.client.logo, PNG);
  const updated = store.getState().updateClientRecord(created.client.id, { phone: '809-555-0110' });
  assert.ok(updated.ok);
  assert.equal(updated.client.role, 'proveedor', 'editar otro campo conserva el rol');
  assert.equal(updated.client.logo, PNG, 'y el logo');
  assert.equal(store.getState().updateClientRecord(created.client.id, { logo: SVG }).ok, false);
  const removed = store.getState().updateClientRecord(created.client.id, { logo: '' });
  assert.ok(removed.ok && removed.client.logo === '');
  // Un registro guardado sin rol ni logo (versiones anteriores) se edita sin errores y queda como cliente.
  store.setState({ clients: [...store.getState().clients, { ...record('old'), role: undefined, logo: undefined }] });
  const old = store.getState().updateClientRecord('old', { phone: '809' });
  assert.ok(old.ok);
  assert.equal(old.client.role, 'cliente');
  assert.equal(old.client.logo, '');
});

await section('ClientLogoSync', async () => {
  const serverUrl = 'https://client-logos.invalid';
  const user = { id: 'editor', name: 'QA', email: 'qa@example.invalid', role: 'EDITOR' as const, organizationId: 'org-logos' };
  const remote = new Map<string, ClientRecord>();
  const uploads: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  DocumentAssetService.setTransportFactory(() => async (path, init = {}) => {
    if (init.method !== 'POST') return Response.json({ error: 'no' }, { status: 404 });
    const content = JSON.parse(String(init.body)).content as string;
    uploads.push(content);
    return Response.json({ success: true, sha256: sha(content), ref: assetRef(sha(content)) });
  });
  ClientSyncService.setTransportFactory(() => async (path, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') return Response.json({ success: true, clients: [...remote.values()], deletedIds: [] });
    const id = decodeURIComponent(path.slice(1).split('?')[0]);
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    if (typeof body.logo === 'string' && body.logo.startsWith('data:')) return Response.json({ error: 'inline', code: 'inline_image_not_allowed' }, { status: 400 });
    const { baseVersion: _base, ...content } = body;
    const saved = { ...record(id), ...content, version: (remote.get(id)?.version ?? 0) + 1 };
    remote.set(id, saved);
    return Response.json({ success: true, client: saved });
  });
  store.getState().setSyncSettings({ serverUrl, currentUser: user, authToken: 'synthetic', autoSyncEnabled: false, lastSyncTimestamp: null });
  store.setState({ clients: [], clientChanges: {}, clientDeletionQueue: [], clientSyncFeedback: null });
  const created = store.getState().createClientRecord({ kind: 'empresa', role: 'proveedor', name: 'Distribuidora Solar del Caribe', logo: PNG });
  assert.ok(created.ok);
  const result = await store.getState().syncClientsWithServer();
  assert.equal(result.success, true, result.message);
  assert.deepEqual(uploads, [PNG], 'el logo se sube una vez como activo');
  assert.equal(bodies[0].logo, PNG_REF, 'viaja la referencia, nunca la imagen');
  assert.equal(bodies[0].role, 'proveedor');
  const local = store.getState().clients.find((c) => c.id === created.client.id)!;
  assert.equal(local.logo, PNG, 'la copia local conserva su imagen (misma referencia)');
  assert.equal(local.version, 1);
  assert.deepEqual(store.getState().clientChanges, {});
  // La descarga siguiente trae la referencia: sigue siendo la misma imagen, no hay cambio ni reenvío.
  const again = await store.getState().syncClientsWithServer();
  assert.equal(again.success, true);
  assert.equal(bodies.length, 1);
  assert.equal(store.getState().clients.find((c) => c.id === created.client.id)!.logo, PNG);
  // El logo de otro equipo llega como referencia y se resuelve al dibujar.
  remote.set('client-otro', { ...record('client-otro', { role: 'ambos', logo: OTHER_REF }), version: 1 });
  await store.getState().syncClientsWithServer();
  assert.equal(store.getState().clients.find((c) => c.id === 'client-otro')!.logo, OTHER_REF);
});

await section('QuotationRecipientFromDirectory', async () => {
  localMode();
  const supplier = store.getState().createClientRecord({ kind: 'empresa', role: 'proveedor', name: 'Distribuidora Solar del Caribe', taxId: '101555551', phone: '809-555-0110', logo: PNG });
  const mixed = store.getState().createClientRecord({ kind: 'empresa', role: 'ambos', name: 'Hotel Brisa Caribe', taxId: '131123456' });
  const plain = store.getState().createClientRecord({ kind: 'persona', name: 'Ana Pérez' });
  assert.ok(supplier.ok && mixed.ok && plain.ok);
  const created = store.getState().createQuotationRecord();
  assert.ok(created.ok);
  const id = created.quotation.id;
  const actions = quotationEditorActions(store.getState, id);
  const saved = () => store.getState().quotations.find((q) => q.id === id)!;
  assert.equal(actions.chooseClient(supplier.client), null);
  assert.equal(saved().clientId, supplier.client.id);
  assert.equal(saved().client.name, 'Distribuidora Solar del Caribe');
  assert.equal(saved().client.role, 'proveedor', 'elegir un proveedor dirige la cotización a un proveedor');
  assert.equal(saved().client.logo, PNG, 'y copia su logo');
  // Un registro con los dos roles conserva a quién va dirigida.
  assert.equal(actions.chooseClient(mixed.client), null);
  assert.equal(saved().client.role, 'proveedor');
  assert.equal(saved().client.logo, undefined, 'su ficha no tiene logo: la cotización tampoco');
  assert.equal(actions.chooseClient(plain.client), null);
  assert.equal(saved().client.role, 'cliente');
  // El logo de la ficha se copia: cambiarla después no reescribe la cotización.
  assert.equal(actions.chooseClient(supplier.client), null);
  assert.ok(store.getState().updateClientRecord(supplier.client.id, { logo: '' }).ok);
  assert.equal(saved().client.logo, PNG);
  // Se puede quitar el logo (o cambiar el rol) de una cotización concreta.
  assert.equal(actions.edit((c) => setRecipientLogo(c, '')), null);
  assert.equal(saved().client.logo, undefined);
  assert.equal(actions.edit((c) => setRecipientLogo(c, PNG)), null);
  assert.equal(saved().client.logo, PNG);
  assert.equal(actions.edit((c) => setRecipientRole(c, 'cliente')), null);
  assert.equal(saved().client.role, 'cliente');
  assert.equal(saved().client.name, 'Distribuidora Solar del Caribe', 'el rol no toca los datos impresos');
  assert.equal(actions.edit((c) => setRecipientLogo(c, SVG)) !== null, true, 'un SVG no entra');
  // Quitar el enlace no reescribe los datos impresos ni el logo.
  assert.equal(actions.chooseClient(null), null);
  assert.equal(saved().clientId, undefined);
  assert.equal(saved().client.logo, PNG);
});

await section('QuotationRecipientSync', async () => {
  const content: QuotationContent = emptyQuotationContent('2026-12-16', {
    client: { name: 'Distribuidora Solar del Caribe', attention: '', taxId: '', phone: '', email: '', address: '', role: 'proveedor', logo: PNG },
  });
  assert.ok(quotationImageSlots(content).some((s) => s.image === PNG && /destinatario/.test(s.label)), 'el logo del destinatario se sube como las demás imágenes');
  registerImageRef(PNG, PNG_REF);
  const published = publishableContent(content);
  assert.equal(published.client.logo, PNG_REF);
  assert.equal(published.client.role, 'proveedor');
  assert.equal('logo' in publishableContent({ ...content, client: { ...content.client, logo: undefined } }).client, false, 'sin logo no viaja la clave');
  const local = { ...content, id: 'q', number: null, version: 1, baseVersion: 1, createdAt: '' } as unknown as QuotationRecord;
  const server = { ...local, client: { ...local.client, logo: PNG_REF } };
  assert.equal(keepLocalImages(server, local).client.logo, PNG, 'la copia local conserva la imagen de la misma referencia');
  assert.equal(keepLocalImages({ ...server, client: { ...server.client, logo: OTHER_REF } }, local).client.logo, OTHER_REF);
  // Un cliente 2.19.1 rearma `client` sin rol ni logo: cambiar el estado no es una edición.
  const stored = validateQuotationContent(published);
  assert.ok(stored.ok);
  const { role: _role, logo: _logo, ...older } = stored.value.client;
  const relaxed = withoutLocalOnlyMissingIn(stored.value, { ...stored.value, client: older });
  assert.deepEqual(relaxed.client, older);
});

await section('QuotationSheetRecipient', async () => {
  const sheet = (client: Partial<QuotationContent['client']>): QuotationSheetData => ({
    ...emptyQuotationContent('2026-12-16', {
      client: { name: 'Distribuidora Solar del Caribe', attention: 'Ing. Rosa Peña', taxId: '101555551', phone: '809-555-0110', email: '', address: 'Av. Luperón 12', ...client },
      issuer: { name: 'M&A Electsun SRL', taxId: '132040882', address: 'Plaza Toledo', phone: '809-378-6590', email: 'info@electsun.com.do', website: 'electsun.com.do', logo: '' },
    }),
    number: 'COT-2026-0042',
  });
  const html = (client: Partial<QuotationContent['client']>) => renderToStaticMarkup(React.createElement(QuotationSheet, { quotation: sheet(client) }));
  const supplier = html({ role: 'proveedor', logo: PNG });
  assert.match(supplier, />Proveedor</);
  const img = supplier.match(/<img[^>]*alt="Logo de Distribuidora Solar del Caribe"[^>]*>/)?.[0];
  assert.ok(img, 'el logo se imprime en el bloque del destinatario');
  for (const rule of ['max-h-[', 'max-w-[', 'w-auto', 'h-auto']) assert.ok(img!.includes(rule), `regla html2canvas: ${rule}`);
  assert.match(html({ role: 'cliente', logo: PNG }), />Cliente</);
  const legacy = html({});
  assert.match(legacy, />Para</, 'lo guardado sin rol se imprime como siempre');
  assert.equal(/alt="Logo de Distribuidora/.test(legacy), false);
  // Una referencia sin resolver no se dibuja (la hoja recibe solo imágenes).
  assert.equal(/alt="Logo de Distribuidora/.test(html({ role: 'proveedor', logo: PNG_REF })), false);
  // La paginación cuenta el alto del logo.
  const base = sheet({ role: 'proveedor' });
  assert.ok(estimatePartiesHeight({ ...base, client: { ...base.client, logo: PNG } }) > estimatePartiesHeight(base));
});

await section('PersistedClientLogos', async () => {
  const big = `data:image/png;base64,${'QUJD'.repeat(400)}`;
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
  const assets = createPersistedDocumentAssets({ hash: async (text) => sha(text) });
  const state = {
    clients: [record('con-logo', { logo: big }), record('con-ref', { logo: OTHER_REF })],
    clientChanges: { 'con-logo': { revision: 'r', baseVersion: 1, serverClient: record('con-logo', { logo: big }) } },
  };
  assets.encode('qa-clients', state, storage);
  await assets.settled();
  const encoded = assets.encode('qa-clients', state, storage) as typeof state;
  assets.committed!('qa-clients', storage);
  assert.equal(encoded.clients[0].logo!.startsWith('data:'), false, 'el logo en línea se guarda una sola vez aparte');
  assert.equal(encoded.clientChanges['con-logo'].serverClient!.logo!.startsWith('data:'), false);
  assert.equal(encoded.clients[1].logo, OTHER_REF, 'una referencia del servidor se guarda tal cual');
  const decoded = assets.decode('qa-clients', JSON.parse(JSON.stringify(encoded)), storage) as typeof state;
  assert.equal(decoded.clients[0].logo, big);
  assert.equal(decoded.clientChanges['con-logo'].serverClient!.logo, big);
  assert.equal(decoded.clients[1].logo, OTHER_REF, 'y sigue siendo una referencia al hidratar');
});

await section('ClientLogoFile', async () => {
  const file = (dataUrl: string) => new Blob([dataUrlToBytes(dataUrl)! as BlobPart]);
  const never = async () => { throw new Error('no debe reducir'); };
  assert.deepEqual(await readClientLogo(file(PNG), never), { dataUrl: PNG });
  // Un JPEG con extensión o tipo de PNG se guarda con su tipo real; un SVG nunca entra.
  assert.deepEqual(await readClientLogo(file(SVG), never), { error: CLIENT_LOGO_REJECTED });
  assert.deepEqual(await readClientLogo(new Blob(['<html></html>']), never), { error: CLIENT_LOGO_REJECTED });
  // Demasiado pesado: se reduce; si no se puede, se rechaza con el mismo mensaje.
  const heavy = new Uint8Array(400_000);
  heavy.set(dataUrlToBytes(PNG)!.subarray(0, 16));
  assert.deepEqual(await readClientLogo(new Blob([heavy]), async () => PNG), { dataUrl: PNG });
  assert.deepEqual(await readClientLogo(new Blob([heavy]), async () => null), { error: CLIENT_LOGO_REJECTED });
});

finish();
