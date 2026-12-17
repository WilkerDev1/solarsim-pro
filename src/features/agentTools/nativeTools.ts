// Contract for agent tools implemented directly against the store (beyond the legacy assistant planners).
import type { AgentSource } from '../../../shared/agentTools/types';
import { readOnlyMessage } from '../session/cloudAccess';
import type { AgentCard } from '../../../shared/agentCards';
import type { AgentActivityEntry, AgentChange } from '../../store/slices/agentSlice';
import { useSimulationStore } from '../../store/useSimulationStore';
import { fingerprint, matchesFingerprint } from '../../store/agentActivity/undoFingerprint';
import { ownsProject } from '../../store/sync/projectReconciliation';
import type { PermissionModule, ProposalAction } from '../../../shared/permissions';
import { assertProposalAction, assertWritable } from './toolAccess';
import { effectiveGenericPrice, priceFeatureActive } from '../../store/slices/equipmentPriceSlice';
import { energyCalculationMode } from '../../../shared/applicationFeatures';
import { effectiveFeatureSettings } from '../application/featurePolicy';
import type { ProjectSimulation } from '../../types';
import { canWriteWorkspace, findScopedAssistantProject, visibleAssistantEquipment, visibleAssistantProjects } from '../assistant/tools';

export interface AgentToolContext {
  source: AgentSource;
  /** Workspace/session owner captured when the request started; a change invalidates the call. */
  owner: string;
  clientLabel?: string;
  signal?: AbortSignal;
  /** Turno del asistente y número de llamada (F3a): idempotencia y «deshacer todo el turno». */
  turnId?: string;
  callId?: string;
  /** Lo que escribió el usuario en este turno y la respuesta anterior del asistente: para comprobar lo que de verdad pidió. */
  userText?: string;
  previousReply?: string;
}

export interface NativeExecution {
  targetId: string;
  data?: unknown;
  cards?: AgentCard[];
  undo?: AgentActivityEntry['undo'];
  /** Cambios tal como quedaron al aplicar (antes → después reales); sustituyen a los de la preparación en el registro. */
  changes?: AgentChange[];
  subject?: AgentActivityEntry['subject'];
  /** Turno y clave del paso en el diario de deshacer (F3a), para que `undo_change` encuentre el cambio. */
  activity?: Pick<AgentActivityEntry, 'turnId' | 'editKey'>;
  /** El efecto termina en la red: se resuelve con el motivo si falló, o con nada si se hizo. Hasta entonces, «en curso». */
  settled?: Promise<string | undefined>;
}

/** A mutation prepared by a tool. `execute` revalidates everything because confirmation may happen minutes later. */
export interface NativePlan {
  title: string;
  changes: AgentChange[];
  targetType: 'project' | 'equipment' | 'client';
  /** Solo puede esperar una con esta clave (misma herramienta): al preparar otra, la anterior queda rechazada. */
  replacesPending?: string;
  execute(): NativeExecution;
}

export interface NativeResult { data?: unknown; cards?: AgentCard[]; plan?: NativePlan; }

/** Preparation may be async (e.g. reading a PDF); `execute` stays synchronous so confirmation can apply it immediately. */
export type NativeHandler = (args: Record<string, any>, ctx: AgentToolContext) => NativeResult | Promise<NativeResult>;

export const store = () => useSimulationStore.getState();
export { canWriteWorkspace, fingerprint, matchesFingerprint };

/** Motivo de `canWriteWorkspace() === false`: sesión expirada o rol de solo lectura. */
export const workspaceReadOnlyMessage = (): string => readOnlyMessage(store().syncSettings);

/** Sesión vigente y Editar en `module` (sin módulo: en alguno). Un rechazo de permisos lleva su código (`AgentPermissionError`). */
export const requireWriter = (module?: PermissionModule) => assertWritable(module);

export function findVisibleProject(id: string) {
  const project = visibleAssistantProjects().find((p) => p.id === id);
  if (!project) throw new Error('Propuesta no disponible en este espacio.');
  return project;
}

/**
 * La propuesta, si la cuenta puede hacer `intent` sobre ella ahora: sesión vigente, módulo, papelera y bloqueo
 * (`proposalDecision`, el punto único de `toolAccess.ts`), misma organización y sin conflicto. `intent` es la acción de
 * `authorizeProposal`: `edit` (contenido), `commercial` (decisión y reportes), `linkClient`, `trash`, `share`… Un bloqueo
 * deja pasar lo comercial y el enlace con el cliente, y frena el contenido.
 */
export function requireEditableProject(id: string, intent: ProposalAction = 'edit') {
  const project = findScopedAssistantProject(id);
  if (!project) throw new Error('Propuesta no disponible en este espacio.');
  // El motivo exacto: con uno genérico el asistente mandaba a un LECTOR a revisar la papelera o a duplicar la propuesta.
  requireWriter('proposals');
  // `view` aquí es leerla para escribir otra cosa (la plantilla de la empresa): fuera de la papelera, y un bloqueo no la frena.
  assertProposalAction(project, intent === 'view' ? 'commercial' : intent);
  const session = store().syncSettings;
  if (project.syncStatus === 'conflict' || (session.currentUser && !ownsProject(project, session.serverUrl, session.currentUser.organizationId)))
    throw new Error('Esta propuesta no admite cambios: revisa permisos, papelera o conflictos pendientes.');
  return project;
}

export function findVisibleEquipment(id: string) {
  const item = visibleAssistantEquipment().find((e) => e.id === id);
  if (!item) throw new Error('Equipo no disponible en este espacio.');
  return item;
}

export const proposalCard = (p: { id: string; status?: string; commercial?: { status?: string }; client: { name: string; projectId?: string } }): AgentCard => ({
  type: 'proposal', id: p.id, title: p.client.name, detail: p.client.projectId, status: p.status, commercialStatus: p.commercial?.status,
});

export const PROJECT_SECTIONS = ['client', 'specs', 'rates', 'financials', 'monthlyConsumption', 'consumptionEstimate', 'customization'] as const;
export const pickFields = (source: object, keys: readonly string[]) =>
  Object.fromEntries(keys.map((k) => [k, structuredClone((source as Record<string, unknown>)[k])]));

/** Resultado de un manejador que solo prepara: el plan espera la decisión de permisos. */
export const ready = (plan: NativePlan, data: object = {}): NativeResult => ({ data: { status: 'ready', ...data }, plan });
/** Igual, para un cambio dentro de una propuesta. */
export const readyProject = (title: string, changes: AgentChange[], execute: NativePlan['execute']): NativeResult =>
  ready({ title, targetType: 'project', changes, execute });

/**
 * Única escritura de una propuesta desde una herramienta: revalida (la confirmación puede llegar minutos después), guarda el
 * estado anterior de `fields`, aplica `mutate` (un resultado `ok`/`success` falso la rechaza) y deja la huella con la que se puede deshacer.
 * `fields` viaja en el deshacer para conservar la clave aunque el valor anterior fuera `undefined` (el JSON la pierde).
 */
export function editProject(id: string, fields: readonly string[], mutate: (current: ReturnType<typeof requireEditableProject>) => unknown, intent: ProposalAction = 'edit'): NativeExecution {
  const current = requireEditableProject(id, intent);
  const before = pickFields(current, fields);
  const result = mutate(current) as { ok?: boolean; success?: boolean; error?: string } | undefined | void;
  if (result && (result.ok === false || result.success === false)) throw new Error(result.error);
  const after = store().projects.find((p) => p.id === current.id)!;
  return { targetId: current.id, undo: { before, fields: [...fields], afterFingerprint: fingerprint(pickFields(after, fields)) } };
}

/** Contexto de las reglas de edición: catálogo, tarifas, precio genérico (solo con sesión y la función activa) y modo de cálculo. */
export function pricingContext() {
  const s = store();
  return {
    equipmentCatalog: s.equipmentCatalog, tariffMatrix: s.tariffMatrix,
    genericPriceFor: (equipmentId: string) => (priceFeatureActive(s) ? effectiveGenericPrice(s, equipmentId) : null),
    calculationMode: energyCalculationMode(effectiveFeatureSettings(s)),
  };
}

/** Agents never navigate: the new proposal is added without changing the active one. */
export function addProject(project: ProjectSimulation): void {
  useSimulationStore.setState((s) => ({ projects: [project, ...s.projects] }));
  const s = store();
  if (s.syncSettings.autoSyncEnabled && s.syncSettings.authToken) s.triggerAutoSync(true);
}
