/**
 * Caché del espacio según los permisos por módulo (puro; ADR 0016). Cuando una cuenta pierde «Ver» en Propuestas,
 * Cotizaciones o Clientes, este equipo deja de guardar lo que ya no puede ver:
 *
 * - Las copias sincronizadas se eliminan, con lo que cuelga de ellas: diarios de deshacer, conflictos, actividad del
 *   agente (sus instantáneas para deshacer) y lo abierto en pantalla.
 * - El trabajo local sin enviar (cambios, altas, borrados en cola, conflictos) no se pierde: pasa a
 *   `restrictedArchive[espacio]`, oculto, persistido y nunca enviado, a nombre de la cuenta. Vuelve tal cual si esa misma
 *   cuenta recupera el acceso (un conflicto vuelve como pendiente: el envío con CAS lo detecta otra vez).
 * - Los cursores de descarga del módulo se reinician: al recuperar el acceso la descarga es completa.
 *
 * Pasar de «Editar» a «Ver» no toca nada aquí: lo pendiente se queda sin enviar, como con un LECTOR. El catálogo y las
 * tarifas no se purgan (son datos de referencia con valores de fábrica, y perderlos ya quita Propuestas y Cotizaciones por
 * la dependencia): solo dejan de sincronizarse (`moduleSync.ts`). La conversación del asistente y el historial local de
 * enlaces publicados los descarta quien llama (no viven en el store).
 */
import { PERMISSION_MODULES, can, subjectPermissions, type PermissionModule, type PermissionSubject } from '../../../shared/permissions';
import type { ProjectSimulation } from '../../types';
import type { ClientChange, ClientDeletionCommand, ClientRecord } from '../../types/client';
import type { QuotationChange, QuotationDeletionCommand, QuotationRecord } from '../../types/quotation';
import { emptyQuotationLibrary, type LibraryCollectionState, type QuotationLibraryState } from '../../types/quotationLibrary';
import { dropJournal, undoAvailability } from '../undo/projectUndoJournal';
import type { SimulationStore } from '../types';
import { without } from './structuralSharing';

/** Módulos con copia local en el espacio de trabajo. */
export const SCOPED_MODULES = Object.freeze(['proposals', 'quotations', 'clients'] as const);
export type ScopedModule = (typeof SCOPED_MODULES)[number];

type PendingLibrary<T> = Pick<LibraryCollectionState<T>, 'items' | 'changes' | 'deletions'>;
type ProjectDeletion = SimulationStore['projectDeletionQueue'][number];

/** Trabajo sin enviar de una cuenta en módulos que perdió, por módulo. */
export interface RestrictedArchive {
  at: string;
  proposals?: { projects: ProjectSimulation[]; deletions: ProjectDeletion[] };
  quotations?: {
    quotations: QuotationRecord[];
    changes: Record<string, QuotationChange>;
    deletions: QuotationDeletionCommand[];
    templates: PendingLibrary<QuotationLibraryState['templates']['items'][number]>;
    signatures: PendingLibrary<QuotationLibraryState['signatures']['items'][number]>;
  };
  clients?: { clients: ClientRecord[]; changes: Record<string, ClientChange>; deletions: ClientDeletionCommand[] };
}

export type PermissionScopeState = Pick<SimulationStore,
  | 'projects' | 'activeProjectId' | 'projectDeletionQueue' | 'projectConflicts' | 'activeConflict' | 'undoHistory' | 'canUndo' | 'canRedo' | 'projectSyncCursor'
  | 'quotations' | 'quotationChanges' | 'quotationDeletionQueue' | 'quotationSyncCursor' | 'quotationLibrary' | 'activeQuotationId'
  | 'clients' | 'clientChanges' | 'clientDeletionQueue' | 'activeClientId' | 'agentActivity' | 'restrictedArchive'>;

export interface PermissionScopeContext {
  /** Espacio activo (`servidor|organización`). */
  scope: string;
  accountId: string;
  subject: PermissionSubject | null | undefined;
  now: string;
}

export interface PermissionScopeResult {
  /** Lo que cambia en el store; vacío si nada cambia. */
  patch: Partial<PermissionScopeState>;
  /** Módulos con copia local que la cuenta no puede ver. */
  hidden: ScopedModule[];
  /** Elementos apartados ahora (sin enviar) y eliminados (sincronizados). */
  archived: number;
  removed: number;
  /** Elementos que vuelven del apartado. */
  restored: number;
}

/** Módulos sin «Ver», en el orden de `PERMISSION_MODULES`. */
export const hiddenModules = (subject: PermissionSubject | null | undefined): PermissionModule[] =>
  PERMISSION_MODULES.filter((module) => !can(subject, module, 'view'));

/** Huella de lo visible: cambia solo si un módulo se oculta o vuelve (la conversación del asistente la usa). */
export const visibilityKey = (subject: PermissionSubject | null | undefined): string => {
  const hidden = hiddenModules(subject);
  return hidden.length ? `sin:${hidden.join(',')}` : '';
};

/** ¿Cambió lo que la cuenta puede ver o editar? */
export function permissionsChanged(before: PermissionSubject | null | undefined, after: PermissionSubject | null | undefined): boolean {
  const a = subjectPermissions(before), b = subjectPermissions(after);
  return PERMISSION_MODULES.some((module) => a[module] !== b[module]);
}

/** Apartados por espacio y cuenta. */
export type RestrictedArchives = Record<string, Record<string, RestrictedArchive>>;

/** Apartado de la cuenta en el espacio. */
export const restrictedArchiveOf = (archives: RestrictedArchives | undefined, scope: string, accountId: string | undefined): RestrictedArchive | undefined =>
  (accountId ? archives?.[scope]?.[accountId] : undefined);

/** Elementos en el apartado de la cuenta para el espacio. */
export function restrictedCount(archive: RestrictedArchive | undefined): number {
  if (!archive) return 0;
  const library = archive.quotations ? archive.quotations.templates.items.length + archive.quotations.templates.deletions.length + archive.quotations.signatures.items.length + archive.quotations.signatures.deletions.length : 0;
  return (archive.proposals ? archive.proposals.projects.length + archive.proposals.deletions.length : 0)
    + (archive.quotations ? archive.quotations.quotations.length + archive.quotations.deletions.length + library : 0)
    + (archive.clients ? archive.clients.clients.length + archive.clients.deletions.length : 0);
}

/** Propuesta con algo sin enviar o sin confirmar. */
const unsentProject = (project: ProjectSimulation) => project.syncStatus !== 'synced' || !!project.pendingCanonicalAck;
const byId = <T extends { id: string }>(items: readonly T[]) => new Set(items.map(({ id }) => id));
/** Une `restored` a `items`: lo apartado (sin enviar) manda sobre una copia con el mismo id. */
const merge = <T extends { id: string }>(items: readonly T[], restored: readonly T[]): T[] => {
  const ids = byId(restored);
  return [...items.filter(({ id }) => !ids.has(id)), ...restored];
};
const mergeQueue = <T extends { id: string }>(queue: readonly T[], restored: readonly T[]) => merge(queue, restored);

function splitLibrary<T extends { id: string }>(collection: LibraryCollectionState<T>): PendingLibrary<T> {
  return { items: collection.items.filter(({ id }) => collection.changes[id]), changes: collection.changes, deletions: collection.deletions };
}
const libraryCount = <T,>(pending: PendingLibrary<T>) => pending.items.length + pending.deletions.length;
function mergeLibrary<T extends { id: string }, C extends PendingLibrary<T>>(collection: C, pending: PendingLibrary<T>): C {
  return { ...collection, items: merge(collection.items, pending.items), changes: { ...collection.changes, ...pending.changes }, deletions: mergeQueue(collection.deletions, pending.deletions) };
}

/**
 * Ajusta la caché del espacio a lo que la cuenta puede ver: aparta y elimina lo de los módulos ocultos y devuelve lo
 * apartado de los que vuelven. Idempotente: con todo en orden, `patch` vacío.
 */
export function applyPermissionScope(state: PermissionScopeState, context: PermissionScopeContext): PermissionScopeResult {
  const hidden = SCOPED_MODULES.filter((module) => !can(context.subject, module, 'view'));
  const archives = state.restrictedArchive ?? {};
  // El apartado es de una cuenta: otra cuenta del mismo espacio nunca lo recibe ni lo pisa.
  const accounts = archives[context.scope] ?? {};
  const own = accounts[context.accountId];
  let archive: RestrictedArchive = own ? { ...own } : { at: context.now };
  const patch: Partial<PermissionScopeState> = {};
  let archived = 0, removed = 0, restored = 0;

  // ── Propuestas ───────────────────────────────────────────────────────────────────────────────────────────────────
  if (hidden.includes('proposals')) {
    const unsent = state.projects.filter(unsentProject);
    const deletions = state.projectDeletionQueue.filter((command) => command.scope === context.scope);
    if (state.projects.length || deletions.length) {
      archived += unsent.length + deletions.length;
      removed += state.projects.length - unsent.length;
      // Un conflicto vuelve como pendiente: el envío con CAS lo vuelve a detectar con la copia de la nube al día.
      const kept = unsent.map((project) => (project.syncStatus === 'conflict' ? { ...project, syncStatus: 'pending' as const } : project));
      archive.proposals = {
        projects: merge(archive.proposals?.projects ?? [], kept),
        deletions: mergeQueue(archive.proposals?.deletions ?? [], deletions),
      };
      let undoHistory = state.undoHistory;
      for (const project of state.projects) undoHistory = dropJournal(undoHistory, project.id);
      Object.assign(patch, {
        projects: [],
        activeProjectId: '',
        projectDeletionQueue: state.projectDeletionQueue.filter((command) => command.scope !== context.scope),
        projectConflicts: Object.fromEntries(Object.entries(state.projectConflicts).filter(([, conflict]) => conflict.scope !== context.scope)),
        activeConflict: state.activeConflict?.scope === context.scope ? null : state.activeConflict,
        undoHistory,
        ...undoAvailability(undoHistory, ''),
      });
    }
    if (state.projectSyncCursor) patch.projectSyncCursor = null;
  } else if (archive.proposals) {
    const { projects, deletions } = archive.proposals;
    restored += projects.length + deletions.length;
    patch.projects = merge(state.projects, projects);
    patch.projectDeletionQueue = merge(state.projectDeletionQueue.filter((command) => command.scope !== context.scope || !byId(deletions).has(command.id)), deletions);
    delete archive.proposals;
  }

  // ── Cotizaciones, plantillas y firmas ─────────────────────────────────────────────────────────────────────────────
  if (hidden.includes('quotations')) {
    const library = state.quotationLibrary;
    const libraryPending = library.templates.items.length + library.templates.deletions.length + library.signatures.items.length + library.signatures.deletions.length;
    if (state.quotations.length || state.quotationDeletionQueue.length || libraryPending) {
      const unsent = state.quotations.filter(({ id }) => state.quotationChanges[id]);
      const templates = splitLibrary(library.templates), signatures = splitLibrary(library.signatures);
      archived += unsent.length + state.quotationDeletionQueue.length + libraryCount(templates) + libraryCount(signatures);
      removed += state.quotations.length - unsent.length + library.templates.items.length - templates.items.length + library.signatures.items.length - signatures.items.length;
      const before = archive.quotations;
      archive.quotations = {
        quotations: merge(before?.quotations ?? [], unsent),
        changes: { ...before?.changes, ...state.quotationChanges },
        deletions: mergeQueue(before?.deletions ?? [], state.quotationDeletionQueue),
        templates: before ? mergeLibrary(before.templates, templates) : templates,
        signatures: before ? mergeLibrary(before.signatures, signatures) : signatures,
      };
      Object.assign(patch, { quotations: [], quotationChanges: {}, quotationDeletionQueue: [], quotationLibrary: emptyQuotationLibrary(), activeQuotationId: null });
    }
    if (state.quotationSyncCursor) patch.quotationSyncCursor = null;
  } else if (archive.quotations) {
    const back = archive.quotations;
    restored += back.quotations.length + back.deletions.length + libraryCount(back.templates) + libraryCount(back.signatures);
    Object.assign(patch, {
      quotations: merge(state.quotations, back.quotations),
      quotationChanges: { ...state.quotationChanges, ...back.changes },
      quotationDeletionQueue: mergeQueue(state.quotationDeletionQueue, back.deletions),
      quotationLibrary: { templates: mergeLibrary(state.quotationLibrary.templates, back.templates), signatures: mergeLibrary(state.quotationLibrary.signatures, back.signatures) },
    });
    delete archive.quotations;
  }

  // ── Clientes y proveedores ────────────────────────────────────────────────────────────────────────────────────────
  if (hidden.includes('clients')) {
    if (state.clients.length || state.clientDeletionQueue.length) {
      const unsent = state.clients.filter(({ id }) => state.clientChanges[id]);
      archived += unsent.length + state.clientDeletionQueue.length;
      removed += state.clients.length - unsent.length;
      archive.clients = {
        clients: merge(archive.clients?.clients ?? [], unsent),
        changes: { ...archive.clients?.changes, ...state.clientChanges },
        deletions: mergeQueue(archive.clients?.deletions ?? [], state.clientDeletionQueue),
      };
      Object.assign(patch, { clients: [], clientChanges: {}, clientDeletionQueue: [], activeClientId: null });
    }
  } else if (archive.clients) {
    const back = archive.clients;
    restored += back.clients.length + back.deletions.length;
    Object.assign(patch, {
      clients: merge(state.clients, back.clients),
      clientChanges: { ...state.clientChanges, ...back.changes },
      clientDeletionQueue: mergeQueue(state.clientDeletionQueue, back.deletions),
    });
    delete archive.clients;
  }

  // ── Actividad del agente: sus instantáneas son copias de lo que ya no se ve ─────────────────────────────────────────
  const hiddenTarget = (entry: SimulationStore['agentActivity'][number]) =>
    (hidden.includes('proposals') && (entry.targetType === 'project' || !!entry.subject?.proposalId)) || (hidden.includes('clients') && entry.targetType === 'client');
  if (state.agentActivity.some(hiddenTarget)) patch.agentActivity = state.agentActivity.filter((entry) => !hiddenTarget(entry));

  const empty = !archive.proposals && !archive.quotations && !archive.clients;
  const unchangedArchive = archived === 0 && restored === 0;
  if (!unchangedArchive) {
    archive = { ...archive, at: archived ? context.now : archive.at };
    const rest = without(accounts, context.accountId);
    const next = empty ? rest : { ...accounts, [context.accountId]: archive };
    patch.restrictedArchive = Object.keys(next).length ? { ...archives, [context.scope]: next } : without(archives, context.scope);
  }
  return { patch, hidden, archived, removed, restored };
}

/** Texto del aviso: cuánto quedó apartado y por qué. */
export function restrictedArchiveText(count: number): string {
  if (!count) return '';
  return `${count === 1 ? 'Un cambio sin enviar quedó guardado' : `${count} cambios sin enviar quedaron guardados`} en este equipo: tu cuenta ya no tiene acceso a ese módulo. Volverán si recuperas el acceso.`;
}
