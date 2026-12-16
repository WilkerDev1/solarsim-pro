import { useMemo, useState } from 'react';
import { CloudRestrictionHint } from '../../features/session/components/CloudRestrictionHint';
import { ArrowLeft, Plus, RefreshCw, Search, Users } from 'lucide-react';
import { useShellMode } from '../../features/shell/useShellMode';
import { can } from '../../../shared/permissions';
import { CLIENT_KINDS, CLIENT_ROLES, type ClientKind, type ClientRoleFilter } from '../../../shared/clients';
import { useAssetImage } from '../../features/quotations/assetImages';
import type { ClientRecord } from '../../types/client';
import { useSimulationStore } from '../../store/useSimulationStore';
import { useShallow } from 'zustand/react/shallow';
import { filterClients, linkedProposalCounts } from '../../utils/clientSummary';
import { draftOwnerKey } from '../../utils/draftOwnerKey';
import { ClientDetailPanel } from './ClientDetailPanel';
import { ClientForm, emptyClientFor } from './ClientForm';
import './clients-hub.css';
import '../quotations/linked/linked-quotations.css';

/** Drafts belong to one workspace owner: switching account or organization remounts the view and drops them. */
export function ClientsHubView() {
  const owner = useSimulationStore((s) => draftOwnerKey(s.workspaceScope, s.syncSettings));
  return <ClientsHub key={owner} />;
}

const ROLE_TABS: [ClientRoleFilter, string][] = [['all', 'Todos'], ['cliente', 'Clientes'], ['proveedor', 'Proveedores']];

/** Miniatura del logo en la lista (o las iniciales). */
function ListLogo({ client }: { client: ClientRecord }) {
  const image = useAssetImage(client.logo || null);
  const initials = client.name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '·';
  return <span className="cl-list-logo" aria-hidden="true">{image ? <img src={image} alt="" /> : initials}</span>;
}

/** Clients and suppliers directory: search, role and kind filters, duplicate warnings, detail and linked proposals. */
function ClientsHub() {
  const {
    clients, projects, sidebarTheme, syncSettings, clientSyncFeedback, activeClientId, setActiveClientId,
    createClientRecord, syncClientsWithServer,
  } = useSimulationStore(useShallow((s) => ({ clients: s.clients, projects: s.projects, sidebarTheme: s.sidebarTheme, syncSettings: s.syncSettings, clientSyncFeedback: s.clientSyncFeedback, activeClientId: s.activeClientId, setActiveClientId: s.setActiveClientId, createClientRecord: s.createClientRecord, syncClientsWithServer: s.syncClientsWithServer })));
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<ClientKind | 'all'>('all');
  const [role, setRole] = useState<ClientRoleFilter>('all');
  const [creating, setCreating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const readOnly = !can(syncSettings.currentUser, 'clients', 'edit');
  const visible = useMemo(() => filterClients(clients, query, kind, role), [clients, query, kind, role]);
  const newLabel = role === 'proveedor' ? 'Nuevo proveedor' : 'Nuevo cliente';
  const counts = useMemo(() => linkedProposalCounts(projects), [projects]);
  const active = clients.find((c) => c.id === activeClientId);
  const online = !!syncSettings.currentUser && !!syncSettings.authToken;
  // Móvil: dos niveles. La lista ocupa la pantalla; al abrir un cliente (o «Nuevo cliente») se ve solo su detalle, con
  // «← Clientes» para volver. En escritorio, directorio y detalle conviven como siempre.
  const mobile = useShellMode() === 'mobile';
  const mobileLevel = creating || active ? 'detail' : 'list';
  const backToList = () => { setCreating(false); setActiveClientId(null); };
  return (
    <div className="clients-hub" data-theme={sidebarTheme} data-mobile-level={mobile ? mobileLevel : undefined}>
      <header>
        {mobile && mobileLevel === 'detail' ? (
          <button type="button" className="cl-back" onClick={backToList}><ArrowLeft className="h-5 w-5" aria-hidden="true" />Clientes</button>
        ) : <h1>Clientes y proveedores</h1>}
        <div className="cl-header-actions" style={{ display: 'flex', gap: 12 }} hidden={mobile && mobileLevel === 'detail'}>
          {online && (
            <button type="button" disabled={syncing} aria-busy={syncing} onClick={async () => { setSyncing(true); await syncClientsWithServer(); setSyncing(false); }}>
              <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
              Sincronizar
            </button>
          )}
          {!readOnly && (
            <button type="button" className="cl-primary" onClick={() => { setCreating(true); setActiveClientId(null); }}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {newLabel}
            </button>
          )}
        </div>
      </header>
      {syncSettings.currentUser && !online && <CloudRestrictionHint reason="reauth_required" action="sincronizar los clientes" className="px-6 pt-2" />}
      <div className="clients-hub-body">
        <aside aria-label="Directorio de clientes y proveedores">
          <div className="cl-filters">
            <div className="cl-role-tabs" role="group" aria-label="Filtrar por rol">
              {ROLE_TABS.map(([key, label]) => (
                <button key={key} type="button" aria-pressed={role === key} onClick={() => setRole(key)}>{label}</button>
              ))}
            </div>
            <label>
              <span className="sr-only">Buscar clientes y proveedores</span>
              <span style={{ position: 'relative', display: 'block' }}>
                <Search className="h-4 w-4" aria-hidden="true" style={{ position: 'absolute', left: 12, top: 13, color: 'var(--cl-muted)' }} />
                <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nombre, RNC, teléfono o correo" style={{ paddingLeft: 36 }} />
              </span>
            </label>
            <div className="cl-kind-filter" role="group" aria-label="Filtrar por tipo">
              {([['all', 'Todos'], ...Object.entries(CLIENT_KINDS).map(([k, l]) => [k, `${l}s`])] as [ClientKind | 'all', string][]).map(([key, label]) => (
                <button key={key} type="button" aria-pressed={kind === key} onClick={() => setKind(key)}>{label}</button>
              ))}
            </div>
          </div>
          {visible.length === 0 ? <p className="cl-list-empty">{clients.length ? (role === 'proveedor' ? 'Ningún proveedor coincide con la búsqueda.' : 'Ningún registro coincide con la búsqueda.') : 'Todavía no hay clientes ni proveedores en este espacio de trabajo.'}</p> : (
            <ul className="cl-list">
              {visible.map((client) => (
                <li key={client.id}>
                  <button type="button" aria-current={client.id === activeClientId && !creating ? 'page' : undefined} onClick={() => { setActiveClientId(client.id); setCreating(false); }}>
                    <ListLogo client={client} />
                    <span className="cl-list-name">
                      <span style={{ overflowWrap: 'anywhere' }}>{client.name}</span>
                      <small>{[client.role && client.role !== 'cliente' ? CLIENT_ROLES[client.role] : '', CLIENT_KINDS[client.kind], client.taxId, client.province].filter(Boolean).join(' · ')}</small>
                    </span>
                    <span className="cl-count" aria-label={`${counts.get(client.id) ?? 0} propuestas`}>{counts.get(client.id) ?? 0}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
        <main>
          {clientSyncFeedback && <div className="cl-content" style={{ marginBottom: 24 }}><p className="cl-notice cl-error" role="alert">{clientSyncFeedback}</p></div>}
          {creating ? (
            <div className="cl-content">
              <div className="cl-identity"><div><h2>{newLabel}</h2><p className="cl-explainer">Solo el nombre es obligatorio. Los datos impresos de cada propuesta o cotización se mantienen independientes.</p></div></div>
              <ClientForm initial={emptyClientFor(role === 'proveedor' ? 'proveedor' : 'cliente')} clients={clients} readOnly={readOnly} submitLabel={role === 'proveedor' ? 'Crear proveedor' : 'Crear cliente'} onCancel={() => setCreating(false)}
                onSubmit={(value) => { const result = createClientRecord(value); if (!result.ok) return result.error; setCreating(false); setActiveClientId(result.client.id); return null; }} />
            </div>
          ) : active ? <ClientDetailPanel key={active.id} client={active} readOnly={readOnly} /> : (
            <div className="cl-empty">
              <Users className="h-8 w-8" aria-hidden="true" style={{ color: 'var(--cl-muted)' }} />
              <h2>Directorio de clientes y proveedores</h2>
              <p>Agrupa las propuestas de un mismo cliente y consulta sus estados. Una cotización puede ir dirigida a un cliente o a un proveedor, con su logo. Enlazar no cambia los datos impresos del documento.</p>
              {!readOnly && <button type="button" className="cl-primary" onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden="true" />{newLabel}</button>}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
