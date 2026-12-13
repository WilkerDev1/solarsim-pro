/**
 * Un administrador restablece la contraseña a mitad de una sincronización: las cotizaciones, plantillas y firmas que faltaban
 * por subir esperan a que se cambie. El 403 de la sesión no es un rechazo de su contenido, así que nada queda a la espera
 * de un reintento a mano. Transporte sintético.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { accessHold } from '../features/session/accessGate';
import { emptyQuotationLibrary } from '../types/quotationLibrary';
import { installSyntheticAccountsApi, json, until } from './support/syntheticAccountsApi';

const serverUrl = 'https://puerta-cotizaciones.example.invalid';
const org = 'org-cotizaciones';
const TEMP = 'temporal-sintetica-1';
const api = installSyntheticAccountsApi(serverUrl, org, [{ id: 'u-caro', name: 'Carolina', email: 'carolina@example.invalid', password: TEMP, role: 'EDITOR' }]);
const caro = api.user('u-caro');
const s = () => store.getState();
const initial = { ...s() };

/** Rutas de cotizaciones, plantillas y firmas con la autenticación de la API sintética. */
const server = globalThis.fetch;
const rows = new Map<string, any>();
const writes: string[] = [];
/** Se llama justo antes de que el servidor reciba cada escritura; puede retener su respuesta. */
let onWrite: (route: string) => void | Promise<void> = () => {};
let onAnswer: (status: number) => void | Promise<void> = () => {};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const [, kind, id] = /^\/api\/(quotations|quotation-templates|quotation-signatures)\/(.+)$/.exec(url.pathname) ?? [];
  if (!kind) return server(input, init);
  const method = init!.method!;
  writes.push(`${method} ${kind}`);
  await onWrite(`${method} ${kind}`);
  const allowed = await server(input, init);
  await onAnswer(allowed.status);
  if (!allowed.ok) return allowed;
  if (method === 'DELETE') { rows.delete(id); return json({ success: true }); }
  const { content, baseVersion } = JSON.parse(String(init!.body));
  const record = { ...content, id, organizationId: org, version: baseVersion + 1, updatedAt: new Date().toISOString(), ...(kind === 'quotations' ? { number: `COT-${rows.size + 1}` } : {}) };
  rows.set(id, record);
  return json({ success: true, [kind === 'quotations' ? 'quotation' : kind === 'quotation-templates' ? 'template' : 'signature']: record, cleared: [] });
}) as typeof fetch;

async function start() {
  await until(() => !s().isSyncing, 'nada en curso');
  store.setState(initial, true);
  store.setState({
    syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, workspaceScope: 'local', organizationWorkspaces: {}, projects: [], activeProjectId: '',
    accessBootstrap: null, accessBootstrapRun: null, quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationSyncCursor: null, quotationLibrary: emptyQuotationLibrary(),
  });
  onWrite = () => {}; onAnswer = () => {};
  rows.clear(); writes.length = 0;
  Object.assign(caro, { password: TEMP, mustChangePassword: false, isActive: true });
  assert.equal((await s().loginUser(caro.email, TEMP)).success, true);
  assert.deepEqual(await s().runAccessBootstrap(), { status: 'done' });
  await until(() => !s().isSyncing, 'fin de la entrada');
}
const change = async () => {
  assert.equal((await s().changePassword(`clave-propia-${Date.now()}`, TEMP)).success, true);
  await until(() => !s().isSyncing, 'fin de la sincronización');
};
const quotation = (notes: string) => {
  const created = s().createQuotationRecord({ client: { name: 'Cliente', attention: '', taxId: '', phone: '', email: '', address: '' }, notes });
  assert.ok(created.ok);
  return created.quotation.id;
};
const template = (name: string) => {
  const created = s().createQuotationTemplate({ name, isDefault: false, notes: '', lines: [] } as never);
  assert.ok(created.ok, JSON.stringify(created));
};
const rejected = (changes: Record<string, { rejected?: unknown }>) => Object.values(changes).filter((c) => c.rejected).length;

let failures = 0;
async function scenario(name: string, run: () => Promise<void>) {
  await start();
  try { await run(); console.log(`  ✔ ${name}`); } catch (error) { failures++; console.error(`  ✘ ${name}\n    ${(error as Error).message.split('\n').slice(0, 12).join('\n    ')}`); }
}

await scenario('cotizaciones: lo que faltaba por subir espera y se sube solo tras el cambio', async () => {
  quotation('uno'); quotation('dos'); quotation('tres');
  onWrite = () => { if (writes.length === 2) caro.mustChangePassword = true; };
  await s().syncQuotationsWithServer();
  assert.ok(accessHold(s()));
  assert.equal(rejected(s().quotationChanges), 0, 'la sesión retenida no es un rechazo');
  assert.equal(Object.keys(s().quotationChanges).length, 2);
  assert.equal(writes.length, 2, 'tras el aviso no se intenta nada más');
  assert.equal(s().quotationSyncFeedback, null, 'sin errores de la puerta guardados');
  await change();
  await until(() => rows.size === 3, 'las tres publicadas');
  assert.deepEqual(s().quotationChanges, {});
});

await scenario('cotizaciones: un borrado a medias sigue en la cola', async () => {
  const id = quotation('uno');
  assert.equal((await s().syncQuotationsWithServer()).success, true);
  // Como si la descarga ya lo hubiera traído (esta API sintética no lista cotizaciones).
  s().deleteQuotationRecord(id);
  onWrite = () => { caro.mustChangePassword = true; };
  await s().syncQuotationsWithServer();
  assert.ok(accessHold(s()));
  assert.deepEqual(s().quotationDeletionQueue.map((c) => [c.id, c.rejected]), [[id, undefined]]);
  assert.ok(!s().quotations.some((q) => q.id === id), 'no reaparece');
  onWrite = () => {};
  await change();
  await until(() => rows.size === 0 && !s().quotationDeletionQueue.length, 'borrada');
});

await scenario('cotizaciones: la respuesta de la credencial anterior llega con la contraseña ya cambiada', async () => {
  quotation('uno');
  let deliver!: () => void;
  const gate = new Promise<void>((resolve) => { deliver = resolve; });
  let answered = false;
  onWrite = () => { caro.mustChangePassword = true; };
  onAnswer = async () => { onAnswer = () => {}; answered = true; await gate; };
  const pass = s().syncQuotationsWithServer();
  await until(() => answered, 'el servidor ya respondió');
  onWrite = () => {};
  await s().validateSession();
  assert.ok(accessHold(s()));
  // Sin esperar a su sincronización: se une a la pasada retenida.
  assert.equal((await s().changePassword('clave-propia-tardia', TEMP)).success, true);
  deliver();
  await pass;
  assert.equal(accessHold(s()), null);
  assert.equal(rejected(s().quotationChanges), 0);
  await until(() => !s().isSyncing, 'fin de la sincronización');
  await s().syncQuotationsWithServer();
  assert.equal(rows.size, 1);
  assert.deepEqual(s().quotationChanges, {});
});

await scenario('plantillas: lo mismo', async () => {
  template('Una'); template('Otra');
  onWrite = () => { caro.mustChangePassword = true; };
  await s().syncQuotationLibraryWithServer();
  assert.ok(accessHold(s()));
  const { changes } = s().quotationLibrary.templates;
  assert.equal(Object.keys(changes).length, 2);
  assert.equal(rejected(changes), 0);
  assert.equal(writes.length, 1);
  assert.equal(s().quotationLibrarySyncFeedback, null);
  onWrite = () => {};
  await change();
  await until(() => rows.size === 2 && !Object.keys(s().quotationLibrary.templates.changes).length, 'las dos publicadas');
});

await scenario('una pasada con la puerta ya puesta no deja su aviso guardado', async () => {
  quotation('uno'); template('Una');
  caro.mustChangePassword = true;
  await s().validateSession();
  assert.ok(accessHold(s()));
  assert.equal((await s().syncQuotationsWithServer()).success, false);
  assert.equal((await s().syncQuotationLibraryWithServer()).success, false);
  assert.deepEqual([s().quotationSyncFeedback, s().quotationLibrarySyncFeedback, writes.length], [null, null, 0]);
  await change();
  await until(() => rows.size === 2, 'las dos publicadas tras el cambio');
});

await scenario('un 403 por permisos sigue siendo un rechazo', async () => {
  const id = quotation('uno');
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'PUT' ? json({ error: 'Permisos insuficientes' }, 403) : before(input, init))) as typeof fetch;
  try { await s().syncQuotationsWithServer(); } finally { globalThis.fetch = before; }
  assert.equal(s().quotationChanges[id].rejected?.status, 403);
});

store.setState(initial, true);
if (failures) { console.error(`FALLO testPasswordGateQuotationSync: ${failures}`); process.exit(1); }
console.log('OK testPasswordGateQuotationSync');
process.exit(0);
