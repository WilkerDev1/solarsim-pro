import { injectableTransport, jsonTransport, readBody, type ApiTransport } from './apiClient';
import type { AgentAccessStatus, AgentActivityEntry, AgentGrantSummary, AgentScope } from '../../shared/agentAccess';

export type AgentAccessTransport = ApiTransport;

/** Body of a reply that must be ok and pass `valid`; otherwise the server's error or `fallback`. */
async function expectBody(response: Response, fallback: string, valid: (data: Record<string, any>) => boolean = () => true) {
  const data = await readBody(response);
  if (!response.ok || !valid(data)) throw new Error(typeof data.error === 'string' ? data.error : fallback);
  return data;
}

/** Remote MCP access of the signed-in account (docs/MCP_REMOTE.md, `/api/agent-access`). Tests inject a synthetic transport. */
export const AgentAccessService = {
  ...injectableTransport(jsonTransport('/api/agent-access')),
  async status(transport: AgentAccessTransport): Promise<AgentAccessStatus> {
    const response = await transport('/status');
    // An API older than this feature answers 404: same as disabled.
    if (response.status === 404) return { enabled: false, oauthEnabled: false };
    const data = await expectBody(response, 'No se pudo consultar el acceso remoto.');
    return { enabled: data.enabled === true, oauthEnabled: data.oauthEnabled === true, ...(typeof data.mcpUrl === 'string' ? { mcpUrl: data.mcpUrl } : {}) };
  },
  grants: async (transport: AgentAccessTransport): Promise<AgentGrantSummary[]> =>
    (await expectBody(await transport('/grants'), 'No se pudieron cargar los accesos.', (data) => Array.isArray(data.grants))).grants,
  /** The token is returned once: the server keeps only its hash. */
  async create(transport: AgentAccessTransport, input: { name: string; scope: AgentScope; expiresInDays: number }): Promise<{ grant: AgentGrantSummary; token: string }> {
    const response = await transport('/grants', { method: 'POST', body: JSON.stringify(input) });
    const { grant, token } = await expectBody(response, 'No se pudo crear el token.', (data) => typeof data.token === 'string');
    return { grant, token };
  },
  async revoke(transport: AgentAccessTransport, id: string): Promise<void> {
    await expectBody(await transport(`/grants/${encodeURIComponent(id)}`, { method: 'DELETE' }), 'No se pudo revocar el acceso.');
  },
  activity: async (transport: AgentAccessTransport, organization = false): Promise<AgentActivityEntry[]> =>
    (await expectBody(await transport(`/activity${organization ? '?scope=organization' : ''}`), 'No se pudo cargar la actividad.', (data) => Array.isArray(data.activity))).activity,
};
