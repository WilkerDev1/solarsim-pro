/**
 * La oferta de importar lo guardado sin cuenta cuando la app se abrió SIN que la API respondiera y la conexión vuelve sin
 * cerrarla (actualizar desde una versión sin sesión obligatoria, con la sesión iniciada): la primera sincronización correcta
 * confirma la cuenta y la oferta aparece, una vez y sin peticiones de más. Store real; API sintética.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { localArchiveStatus, shouldOfferLocalImport } from '../store/slices/localImportSlice';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { createLocalInstall, localProject } from './support/localInstall';
import { sleep } from './support/syntheticAccountsApi';

const app = createLocalInstall('https://reconexion.example.invalid', 'org-reconexion', [
  { id: 'u-ana', name: 'Ana', email: 'ana@example.invalid', password: 'clave-ana-1', role: 'EDITOR' },
  { id: 'u-lector', name: 'Lia', email: 'lia@example.invalid', password: 'clave-lia-1', role: 'LECTOR' },
]);
const { api, gateDone, reopen, sync } = app;
const offered = () => shouldOfferLocalImport(store.getState());
const asked = (path: string) => api.seen.filter((line) => line === `GET ${path}`).length;
const checks = () => [asked('/api/auth/me'), asked('/api/me/profile')];

/** Disco de la versión anterior (sesión iniciada, espacio configurado y cuenta nunca confirmada), abierto sin red. */
async function openOffline(id: string) {
  app.install({ projects: [localProject('l-1'), localProject('l-2')], activeProjectId: 'l-1' });
  await gateDone(id);
  const saved = { ...JSON.parse(JSON.stringify(serializeSimulationStore(store.getState()))), knownAccount: null };
  api.online = false;
  reopen(JSON.stringify(saved));
  // Lo que hace la app al abrir: validación silenciosa y primera sincronización.
  assert.equal((await store.getState().validateSession()).valid, false);
  assert.equal((await sync()).success, false);
  assert.equal(offered(), false, 'sin cuenta confirmada no se ofrece');
  assert.equal(localArchiveStatus(store.getState()).kind, 'unverified');
  api.seen.length = 0;
}

try {
  // ── 1. Vuelve la red: la sincronización confirma la cuenta y aparece la oferta; después no se pregunta más.
  await openOffline('u-ana');
  assert.equal((await sync()).success, false);
  assert.deepEqual(checks(), [0, 0], 'sin red no se insiste con la cuenta');
  api.online = true;
  assert.equal((await sync()).success, true);
  await sleep(20);
  assert.ok(offered(), 'al volver la red se ofrece, sin cerrar la app');
  assert.deepEqual(checks(), [1, 1]);
  await sync(3);
  await sleep(20);
  assert.deepEqual(checks(), [1, 1], 'cuenta confirmada: no se repite');
  // «No importar» sigue valiendo tras otro corte.
  store.getState().declineLocalImport();
  api.online = false; await sync();
  api.online = true; await sync(2);
  assert.equal(offered(), false);

  // ── 2. «No importar» ya decidido antes: la cuenta se confirma y no se pregunta.
  await openOffline('u-ana');
  store.setState((s) => ({ localImport: { ...s.localImport, status: 'declined', scope: s.workspaceScope } }));
  api.online = true;
  await sync(); await sleep(20);
  assert.ok(store.getState().knownAccount);
  assert.equal(offered(), false);

  // ── 3. LECTOR: se le explica una vez y no gasta la oferta.
  await openOffline('u-lector');
  api.online = true;
  await sync(); await sleep(20);
  assert.ok(offered());
  store.getState().acknowledgeReaderLocalImport();
  await sync(); await sleep(20);
  assert.equal(offered(), false);
  assert.equal(store.getState().localImport.status, 'undecided');

  // ── 4. Una API sin `/api/me/profile` contesta 404: se le pregunta una vez, no en cada sincronización.
  await openOffline('u-ana');
  api.legacy = true;
  api.online = true;
  await sync(4); await sleep(20);
  assert.deepEqual(checks(), [1, 1], 'respuesta definitiva: no se repite');
  assert.equal(offered(), false);
  api.legacy = false;

  // ── 5. Con la sincronización automática apagada no hay pasada que la confirme: el aviso de red de App lo hace solo.
  await openOffline('u-ana');
  api.online = true;
  await Promise.all([store.getState().confirmKnownAccount(), store.getState().confirmKnownAccount()]);
  await sleep(20);
  assert.ok(offered());
  assert.deepEqual(checks(), [1, 1], 'dos avisos seguidos son una petición');

  // ── 5b. La red se corta a mitad de la ficha (cabeceras 200, cuerpo cortado): no es una respuesta definitiva y se reintenta.
  await openOffline('u-ana');
  const transport = globalThis.fetch;
  let cut = 0;
  globalThis.fetch = async (input, init) => {
    const response = await transport(input, init);
    if (!String(input instanceof Request ? input.url : input).endsWith('/api/me/profile') || cut++) return response;
    return new Response(new ReadableStream({ start: (body) => body.error(new TypeError('conexión cortada')) }), { status: 200 });
  };
  api.online = true;
  await sync(); await sleep(20);
  assert.equal(cut, 1);
  assert.equal(offered(), false);
  await sync(); await sleep(20);
  globalThis.fetch = transport;
  assert.ok(offered(), 'tras un corte pasajero se vuelve a preguntar');

  // ── 6. La sesión ya no vale: no se ofrece nada y se pide volver a entrar, sin bucle.
  await openOffline('u-ana');
  app.api.user('u-ana').authVersion++;
  api.online = true;
  await sync(3); await sleep(20);
  assert.equal(offered(), false);
  assert.equal(store.getState().syncSettings.authToken, null);
  assert.ok(checks()[0] <= 1 && checks()[1] === 0);
  console.log('PASS: la oferta de importar aparece al volver la red, una vez y sin peticiones de más.');
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
