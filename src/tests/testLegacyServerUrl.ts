import assert from 'node:assert/strict';
import { hydrateSimulationStore, pinWebApiOrigin, serverUrlFingerprint } from '../store/persistence/hydrateSimulationStore';
import { desktopApiOrigin } from '../platform/runtime';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { useSimulationStore } from '../store/useSimulationStore';

/** URL del servidor tras hidratar un estado guardado con `serverUrl`. */
function hydratedServerUrl(serverUrl: string | undefined): string | undefined {
  const base = serializeSimulationStore({ ...useSimulationStore.getState(), projects: [] });
  const durable = JSON.parse(JSON.stringify({ ...base, syncSettings: { ...base.syncSettings, serverUrl } }));
  hydrateSimulationStore(durable);
  return durable.syncSettings.serverUrl;
}

const OFFICIAL = 'https://solarsim.electsun.net';

// La huella es FNV-1a de 32 bits (vectores conocidos), así que la URL retirada se reconoce sin escribirla.
assert.equal(serverUrlFingerprint(''), '811c9dc5');
assert.equal(serverUrlFingerprint('a'), 'e40c292c');
assert.equal(serverUrlFingerprint('foobar'), 'bf9cf968');

// El dominio anterior y la URL vacía pasan al dominio oficial.
for (const legacy of ['https://api.electsun.com', '', undefined]) {
  assert.equal(hydratedServerUrl(legacy), OFFICIAL, `migra ${String(legacy)}`);
}

// Sin servidor fijado (web de desarrollo sin `apiOrigin`), un servidor propio, también en la LAN 10.x sin TLS, se conserva:
// solo migra la URL exacta del servidor retirado.
for (const kept of [OFFICIAL, 'http://10.20.30.40', 'http://10.20.30.40:3000', 'https://10.20.30.40', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://192.168.1.5:3000', 'https://staging.example.test']) {
  assert.equal(hydratedServerUrl(kept), kept, `conserva ${kept}`);
}

// Electron fija el servidor en producción (como la web con `apiOrigin`): un servidor propio se archiva con su espacio, sin
// perder nada, y su sesión se suelta; el de producción no cambia.
{
  const OWN = 'http://10.20.30.40:3000';
  const user = { id: 'u-lan', name: 'LAN QA', email: 'lan@example.invalid', role: 'ADMIN' as const, organizationId: 'org-lan', organizationName: 'LAN' };
  const base = serializeSimulationStore({ ...useSimulationStore.getState(), projects: [] });
  const ownScope = `${OWN}|org-lan`;
  const project = { ...structuredClone(useSimulationStore.getState().projects[0] ?? {}), id: 'lan-1', organizationId: 'org-lan', syncServerUrl: OWN } as never;
  const state = JSON.parse(JSON.stringify({ ...base, syncSettings: { ...base.syncSettings, serverUrl: OWN, authToken: 'token-lan', currentUser: user }, workspaceScope: ownScope, organizationWorkspaces: {}, projects: [project], activeProjectId: 'lan-1' }));
  const purged: unknown[] = [];
  pinWebApiOrigin(state, { pinned: desktopApiOrigin({ DEV: false, MODE: 'production' }), purge: (options) => purged.push(options) });
  assert.equal(state.syncSettings.serverUrl, OFFICIAL);
  assert.equal(state.syncSettings.authToken, null, 'la sesión del otro servidor se suelta');
  assert.equal(state.syncSettings.currentUser, null);
  assert.equal(state.workspaceScope, 'local');
  assert.deepEqual(state.organizationWorkspaces[ownScope]?.projects.map((p: { id: string }) => p.id), ['lan-1'], 'el espacio del otro servidor queda archivado');
  assert.deepEqual(purged, [{ previousScope: ownScope }]);
  const kept = JSON.parse(JSON.stringify({ ...base, syncSettings: { ...base.syncSettings, serverUrl: `${OFFICIAL}/`, authToken: 't', currentUser: user } }));
  pinWebApiOrigin(kept, { pinned: OFFICIAL, purge: () => assert.fail('producción no purga') });
  assert.equal(kept.syncSettings.serverUrl, OFFICIAL);
  assert.equal(kept.syncSettings.authToken, 't');
  // Override solo de desarrollo/QA: un `npm run build` lo ignora.
  assert.equal(desktopApiOrigin({ DEV: false, MODE: 'production', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://localhost:8787' }), OFFICIAL);
  assert.equal(desktopApiOrigin({ DEV: true, MODE: 'development', VITE_SOLARSIM_DESKTOP_API_ORIGIN: 'http://localhost:8787' }), 'http://localhost:8787');
}

console.log('Legacy server URL: dominio anterior, vacío y el servidor LAN retirado migran; Electron fija producción y archiva un servidor propio sin perder datos.');
