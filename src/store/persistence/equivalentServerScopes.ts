/**
 * El mismo servidor escrito de varias formas (mayúsculas en el host, `:443`, barra final) en lo guardado. Hasta la 2.17.1 el
 * servidor se podía editar en Electron y cada forma abría otro espacio (`servidor|organización`). Al fijar el servidor, todo
 * lo equivalente pasa a su forma canónica —también lo que no es del espacio activo— y los espacios que coinciden se fusionan
 * (`mergeEquivalentWorkspaces`). Trabaja sobre el estado que se hidrata: nada llega al disco hasta el guardado siguiente,
 * que escribe todo de una vez; si no llega, el próximo arranque repite la migración con el mismo resultado.
 */
import { captureWorkspace, hiddenPrivateFolders, type OrganizationWorkspace } from '../sync/organizationWorkspace';
import { mergeEquivalentWorkspaces } from '../sync/workspaceMerge';
import type { ProjectSimulation } from '../../types';
import type { SimulationStore } from '../types';
import { serializeSimulationStore } from './serializeSimulationStore';

/** Origen + ruta normalizados (`new URL`: host en minúsculas, sin puerto predeterminado); `null` si no es una URL. */
function normalizedApiUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || url.search || url.hash) return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** `true` si `stored` es el mismo servidor que `pinned` escrito de otra forma equivalente. */
export function sameApiOrigin(stored: string, pinned: string): boolean {
  const a = normalizedApiUrl(stored);
  return a !== null && a === normalizedApiUrl(pinned);
}

/** Reescribe `servidor` o `servidor|…` a la forma canónica si el servidor es el fijado; cualquier otro texto, igual. */
export function canonicalServerText(pinned: string): (text: string) => string {
  const heads = new Map<string, string>();
  return (text) => {
    if (!/^\s*https?:/i.test(text)) return text;
    const split = text.indexOf('|');
    const head = split < 0 ? text : text.slice(0, split);
    let canonical = heads.get(head);
    if (canonical === undefined) heads.set(head, (canonical = sameApiOrigin(head, pinned) ? pinned : head));
    return canonical === head ? text : canonical + (split < 0 ? '' : text.slice(split));
  };
}

/** Campos guardados cuyo valor es un servidor o un espacio. Ningún otro texto (notas, documentos) se toca. */
const SCOPE_FIELDS = new Set(['syncServerUrl', 'scope', 'workspaceScope', 'doneScopes']);

/** Copia con las claves y los campos de servidor en forma canónica; la misma referencia si nada cambia. */
function rewrite<T>(value: T, canonical: (text: string) => string, field = ''): T {
  if (typeof value === 'string') return (SCOPE_FIELDS.has(field) ? canonical(value) : value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => { const out = rewrite(item, canonical, field); changed ||= out !== item; return out; });
    return (changed ? next : value) as T;
  }
  if (!value || typeof value !== 'object') return value;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const nextKey = canonical(key);
    const out = rewrite(item, canonical, key);
    changed ||= nextKey !== key || out !== item;
    // Dos formas de la misma clave: se queda la de versión más alta (políticas de funciones) o, sin versión, la ya canónica.
    const existing = next[nextKey] as { version?: number } | undefined;
    if (existing !== undefined && ((existing?.version ?? 0) > ((out as { version?: number } | null)?.version ?? 0) || ((existing?.version ?? 0) === ((out as { version?: number } | null)?.version ?? 0) && nextKey !== key))) continue;
    next[nextKey] = out;
  }
  return (changed ? next : value) as T;
}

/** Textos con servidor de un espacio, sin recorrer sus documentos: basta para saber si hay algo que migrar. */
function* scopesIn(workspace: Partial<OrganizationWorkspace>): Generator<string | undefined> {
  for (const project of workspace.projects ?? []) yield project.syncServerUrl;
  for (const item of workspace.equipmentCatalog ?? []) yield item.syncServerUrl;
  for (const command of [...(workspace.projectDeletionQueue ?? []), ...(workspace.equipmentDeletionQueue ?? [])]) yield command.scope;
  for (const change of Object.values(workspace.equipmentChanges ?? {})) yield change.scope;
  for (const conflict of Object.values(workspace.projectConflicts ?? {})) yield conflict.scope;
  for (const entry of [...(workspace.pricePending?.observations ?? []), ...(workspace.pricePending?.voids ?? [])]) yield entry.scope;
  yield workspace.projectSyncCursor?.scope;
  yield workspace.quotationSyncCursor?.scope;
  yield workspace.quotationLibrary?.templates?.cursor?.scope;
  yield workspace.quotationLibrary?.signatures?.cursor?.scope;
}

function* storedScopes(state: SimulationStore): Generator<string | undefined> {
  yield state.workspaceScope;
  yield state.accessBootstrap?.scope;
  yield* state.accessBootstrap?.doneScopes ?? [];
  yield* Object.keys(state.organizationFeaturePolicies ?? {});
  yield* scopesIn(state);
  for (const [key, workspace] of Object.entries(state.organizationWorkspaces ?? {})) {
    yield key;
    if (workspace) yield* scopesIn(workspace);
  }
}

/**
 * Espacios archivados cuya descarga de propuestas se completó alguna vez (cursor de su propio espacio): solo esos cuentan
 * como configurados al migrar la 2.17.1. Se mira antes de fusionar, porque la fusión deja los cursores en `null`.
 */
export function downloadedArchiveScopes(state: Pick<SimulationStore, 'organizationWorkspaces'>, pinned: string | null): string[] {
  const canonical = pinned ? canonicalServerText(pinned) : (text: string) => text;
  return [...new Set(Object.entries(state.organizationWorkspaces ?? {})
    .filter(([key, workspace]) => workspace?.projectSyncCursor?.scope === key)
    .map(([key]) => canonical(key)))];
}

/** El principal de dos archivos: el de la descarga más reciente; si empatan, el que ya tenía la forma canónica. */
const lastPull = (workspace: OrganizationWorkspace) => Date.parse(workspace.projectSyncCursor?.serverTimestamp ?? '') || 0;

/**
 * Pasa al servidor fijado todo lo equivalente guardado y fusiona los espacios que resultan ser el mismo. Muta `state`.
 * `normalizeProject` es la limpieza que la hidratación ya aplicó a las propuestas activas: sin ella, la misma propuesta en un
 * archivo parecería distinta.
 */
export function unifyEquivalentScopes(state: SimulationStore, pinned: string, normalizeProject: (project: ProjectSimulation) => ProjectSimulation): void {
  const canonical = canonicalServerText(pinned);
  let pending = false;
  for (const text of storedScopes(state)) if (text && canonical(text) !== text) { pending = true; break; }
  if (!pending) return;

  const activeKey = state.workspaceScope;
  const groups = new Map<string, { key: string; workspace: OrganizationWorkspace }[]>();
  for (const [key, workspace] of Object.entries(state.organizationWorkspaces ?? {})) {
    const scope = canonical(key);
    groups.set(scope, [...(groups.get(scope) ?? []), { key, workspace: rewrite(workspace, canonical) }]);
  }
  const target = state as unknown as Record<string, unknown>;
  for (const key of Object.keys(serializeSimulationStore(state))) {
    if (key !== 'syncSettings' && key !== 'organizationWorkspaces') target[key] = rewrite(target[key], canonical, key);
  }

  const archives: Record<string, OrganizationWorkspace> = {};
  for (const [scope, entries] of groups) {
    // El archivo con la clave exacta del espacio activo es una copia vieja de él: solo aporta las carpetas privadas de otra
    // persona que el espacio activo oculta (`changeWorkspace`).
    const shadow = scope === state.workspaceScope ? entries.find((entry) => entry.key === activeKey) : undefined;
    const sources = entries.filter((entry) => entry !== shadow)
      .sort((a, b) => lastPull(b.workspace) - lastPull(a.workspace) || Number(b.key === scope) - Number(a.key === scope) || (a.key < b.key ? -1 : 1));
    if (sources.length > 1 || scope === state.workspaceScope)
      for (const entry of sources) entry.workspace = { ...entry.workspace, projects: (entry.workspace.projects ?? []).map(normalizeProject) };
    if (scope !== state.workspaceScope) {
      archives[scope] = sources.slice(1).reduce((merged, entry) => mergeEquivalentWorkspaces(merged, entry.workspace, scope), sources[0].workspace);
      continue;
    }
    if (!sources.length) {
      if (shadow) archives[scope] = shadow.workspace;
      continue;
    }
    const merged = sources.reduce((current, entry) => mergeEquivalentWorkspaces(current, entry.workspace, scope), captureWorkspace(state));
    const known = new Set(merged.folders.map((folder) => folder.id));
    const folders = [...merged.folders, ...hiddenPrivateFolders(shadow?.workspace.folders ?? [], state.syncSettings).filter((folder) => !known.has(folder.id))];
    const hidden = new Set(hiddenPrivateFolders(folders, state.syncSettings).map((folder) => folder.id));
    Object.assign(state, merged, { folders: folders.filter((folder) => !hidden.has(folder.id)) });
    if (hidden.size) archives[scope] = { ...merged, folders };
  }
  state.organizationWorkspaces = archives;
}
