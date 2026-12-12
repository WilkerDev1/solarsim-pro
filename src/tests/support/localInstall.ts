/**
 * Instalación sintética para las suites de la importación de lo guardado sin cuenta: store y puerta de acceso reales sobre la
 * API sintética con datos de organización (`syntheticOrgData.ts`). Sin red.
 */
import assert from 'node:assert/strict';
import { useSimulationStore as store } from '../../store/useSimulationStore';
import { hydrateSimulationStore } from '../../store/persistence/hydrateSimulationStore';
import { emptyWorkspace, type OrganizationWorkspace } from '../../store/sync/organizationWorkspace';
import { BENCHMARK_PROJECT } from '../../engine/referenceCase';
import { DEFAULT_LOCAL_COMPANY } from '../../types/companyProfile';
import type { ProjectSimulation } from '../../types';
import type { SeedAccount } from './syntheticTeamServer';
import { installSyntheticAccountsApi, sleep, until } from './syntheticAccountsApi';
import { createSyntheticOrgData, type SyntheticOrgData } from './syntheticOrgData';

export const STAMP = '2026-11-01T12:00:00.000Z';
export const localProject = (id: string, extra: Partial<ProjectSimulation> = {}): ProjectSimulation => ({ ...structuredClone(BENCHMARK_PROJECT), id, client: { ...BENCHMARK_PROJECT.client, name: `Cliente ${id}` }, createdAt: STAMP, updatedAt: STAMP, syncStatus: 'local_only', isDeleted: false, companyProfileId: DEFAULT_LOCAL_COMPANY.id, ...extra } as ProjectSimulation);

export function createLocalInstall(serverUrl: string, organizationId: string, users: SeedAccount[]) {
  const api = installSyntheticAccountsApi(serverUrl, organizationId, users);
  const initial = { ...store.getState() };
  const tools = {
    api, initial,
    data: createSyntheticOrgData(organizationId, api.user) as SyntheticOrgData,
    /** Inicia sesión y termina la primera configuración si hace falta. */
    gateDone: async (id: string) => {
      const u = api.user(id);
      assert.equal((await store.getState().loginUser(u.email, u.password)).success, true);
      if (store.getState().accessBootstrap?.status !== 'done') assert.deepEqual(await store.getState().runAccessBootstrap(), { status: 'done' });
      await until(() => !store.getState().isSyncing, 'sincronización tras entrar');
      await sleep(5);
    },
    /** Instalación de una versión sin sesión obligatoria, con `workspace` en su espacio local activo. */
    install: (workspace: Partial<OrganizationWorkspace>, seed: () => void = () => {}) => {
      store.setState(initial, true);
      tools.data = createSyntheticOrgData(organizationId, api.user);
      Object.assign(api, { data: tools.data, online: true, losePushReply: false });
      api.seen.length = 0;
      seed();
      store.setState({ syncSettings: { serverUrl, authToken: null, currentUser: null, autoSyncEnabled: false, lastSyncTimestamp: null }, ...emptyWorkspace(), ...structuredClone(workspace), workspaceScope: 'local', organizationWorkspaces: {}, accessBootstrap: null, accessBootstrapRun: null, accountPending: {} } as never);
    },
    sync: async (times = 1) => {
      let result = await store.getState().syncProjectsWithServer(true);
      for (let i = 1; i < times; i++) result = await store.getState().syncProjectsWithServer(true);
      await sleep(5);
      return result;
    },
    importNow: async () => { const result = await store.getState().importLocalProposals(); assert.ok(result.ok, JSON.stringify(result)); return result; },
    /** Cierre y apertura: lo que hay en el disco pasa por la hidratación real. */
    reopen: (saved: string) => { const state = { ...store.getState(), ...JSON.parse(saved) }; store.setState(initial, true); hydrateSimulationStore(state); store.setState(state); },
  };
  return tools;
}
export const projectOf = (id: string) => store.getState().projects.find((p) => p.id === id);
