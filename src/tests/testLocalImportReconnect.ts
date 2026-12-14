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

/** Retiene la primera petición a `path` hasta `release`: entonces entrega lo que el servidor contestó al enviarla, o falla la red. */
function holdFirst(path: string, outcome: 'answers' | 'fails') {
  const transport = globalThis.fetch;
  let count = 0;
  let release = () => {};
  let markSent = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const sent = new Promise<void>((resolve) => { markSent = resolve; });
  globalThis.fetch = async (input, init) => {
    if (!String(input instanceof Request ? input.url : input).endsWith(path) || count++) return transport(input, init);
    const response = outcome === 'answers' ? await transport(input, init) : null;
    markSent();
    await gate;
    if (!response) throw new TypeError('Failed to fetch');
    return response;
  };
  return { sent, release: () => release(), count: () => count, restore: () => { globalThis.fetch = transport; } };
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

  // ── 5c. La red vuelve con la comprobación anterior todavía en curso y esa comprobación acaba fallando (sin sincronización
  // automática no hay otra pasada): el aviso no se pierde y se repite una sola vez.
  await openOffline('u-ana');
  {
    const held = holdFirst('/api/auth/me', 'fails');
    const opening = store.getState().validateSession();
    await held.sent;
    api.online = true;
    for (let i = 0; i < 3; i++) await store.getState().confirmKnownAccount();
    assert.equal(held.count(), 1, 'con una en curso no se lanza otra');
    held.release();
    assert.equal((await opening).valid, false);
    await sleep(20);
    assert.ok(offered(), 'al terminar la que estaba en curso se confirma la cuenta');
    assert.deepEqual([held.count(), asked('/api/me/profile')], [2, 1], 'varios avisos son una sola repetición');
    held.restore();
  }
  // Si la repetición también falla no hay bucle: se espera al siguiente aviso.
  await openOffline('u-ana');
  {
    const held = holdFirst('/api/auth/me', 'fails');
    const opening = store.getState().validateSession();
    await held.sent;
    await store.getState().confirmKnownAccount();
    held.release();
    await opening; await sleep(30);
    assert.equal(held.count(), 2, 'una repetición y nada más');
    held.restore();
  }
  // Si la que estaba en curso sale bien, no hace falta repetir nada.
  await openOffline('u-ana');
  {
    api.online = true;
    const held = holdFirst('/api/auth/me', 'answers');
    const opening = store.getState().validateSession();
    await held.sent;
    await store.getState().confirmKnownAccount();
    held.release();
    await opening; await sleep(20);
    assert.ok(offered());
    assert.deepEqual([held.count(), asked('/api/me/profile')], [1, 1]);
    held.restore();
  }

  // ── 5d. Contraseña temporal pendiente y cuenta sin confirmar: el foco no vuelve a preguntar por la cuenta.
  await openOffline('u-ana');
  app.api.user('u-ana').mustChangePassword = true;
  api.online = true;
  await sync(); await sleep(20);
  assert.equal(store.getState().syncSettings.currentUser?.mustChangePassword, true);
  assert.ok(store.getState().syncSettings.authToken);
  api.seen.length = 0;
  for (let i = 0; i < 3; i++) await store.getState().confirmKnownAccount();
  assert.deepEqual(checks(), [0, 0], 'con el cambio pendiente no se valida');
  app.api.user('u-ana').mustChangePassword = false;

  // ── 5e. Una respuesta de `/me` anterior al bloqueo llega después: no lo levanta.
  await openOffline('u-ana');
  {
    api.online = true;
    const held = holdFirst('/api/auth/me', 'answers');
    const opening = store.getState().validateSession();
    await held.sent;
    app.api.user('u-ana').mustChangePassword = true;
    await sync(); await sleep(20);
    assert.equal(store.getState().syncSettings.currentUser?.mustChangePassword, true);
    // Ni un instante: la puerta se abriría hasta que otra petición volviera a recibir el 403 (sin red, no volvería a cerrarse).
    let lifted = false;
    const stop = store.subscribe((state) => { lifted ||= !state.syncSettings.currentUser?.mustChangePassword; });
    held.release();
    await opening; await sleep(20);
    stop();
    assert.equal(lifted, false, 'el bloqueo no se levanta');
    assert.equal(store.getState().syncSettings.currentUser?.mustChangePassword, true);
    assert.equal(store.getState().knownAccount, null);
    held.restore();
    app.api.user('u-ana').mustChangePassword = false;
  }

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
