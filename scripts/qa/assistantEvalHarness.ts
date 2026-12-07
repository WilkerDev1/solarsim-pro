// Montaje de la evaluación del asistente (no entra en el bundle; sin dobles de prueba): monta la sesión REAL del asistente de la app sobre el
// store real en memoria, con un catálogo sintético y sin red. Lo usan `scripts/qa/assistantEvalRunner.ts` (que le pone el modelo
// real) y, con los ayudantes de `src/tests/support/assistantHarness.ts`, `testAssistantEvals` y `testAssistantEvalFieldCoverage` (con ScriptedLlm). Nada de aquí lee ni escribe datos del
// usuario: el almacenamiento es el de memoria del entorno, sin sesión de SolarSim ni sincronización.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../../src/store/useSimulationStore';
import { DEFAULT_EQUIPMENT_CATALOG } from '../../src/data/defaultEquipmentCatalog';
import { DEFAULT_SIMULATION_SETTINGS } from '../../src/store/defaultSimulationSettings';
import { DEFAULT_AGENT_POLICY } from '../../src/store/slices/agentSlice';
import { DEFAULT_FEATURE_SETTINGS } from '../../shared/applicationFeatures';
import { EMPTY_UNDO_HISTORY } from '../../src/store/undo/projectUndoJournal';
import { dockHighlightStore } from '../../src/store/dockHighlightStore';
import { assistantOwner } from '../../src/features/assistant/tools';
import { executeAssistantToolset } from '../../src/features/agentTools/appAssistant/toolset';
import { resetAssistantToolPorts } from '../../src/features/agentTools/appAssistant/ports';
import { createAssistantSession, type AssistantSession } from '../../src/features/assistant/session/assistantSession';
import { PROJECT_SECTIONS, pickFields } from '../../src/features/agentTools/nativeTools';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { ShareProposalService } from '../../src/services/shareProposalService';
import type { LlmClient } from '../../src/services/llm/types';
import type { AppView } from '../../src/store/types';
import { setAssistantToolPorts } from '../../src/features/agentTools/appAssistant/ports';
import { resetPublications, setPublicationExecutor } from '../../src/features/agentTools/appAssistant/publication';
import { DEFAULT_ANTHROPIC_MODEL, isAnthropicModelId } from '../../src/services/llm/models';
import { setSharedHistorySync } from '../../src/features/agentTools/appAssistant/deliverables';
import { resetRevocations, setRevocationExecutor } from '../../src/features/agentTools/appAssistant/revocation';
import { featureScope } from '../../shared/applicationFeatures';
import type { ProjectSimulation, UserProfile } from '../../src/types';

const store = useSimulationStore;
export const OFFER_STAMP = '2026-10-01T00:00:00.000Z';

type CatalogItem = (typeof DEFAULT_EQUIPMENT_CATALOG)[number];
const withoutPrices = (): CatalogItem[] => structuredClone(DEFAULT_EQUIPMENT_CATALOG).map((item) => ({ ...item, supplierPrices: [] as NonNullable<CatalogItem['supplierPrices']> }));

/** Catálogo de fábrica con ofertas sintéticas de proveedor para el panel, el inversor y la batería que elige la fábrica de propuestas. */
export function offerCatalog(): CatalogItem[] {
  const catalog = withoutPrices();
  const offer = (id: string, supplierName: string, priceUSD: number) => {
    const item = id === 'battery' ? catalog.find((e) => e.type === 'battery')! : catalog.find((e) => e.id === id)!;
    item.supplierPrices = [{ id: `sp-${item.id}`, supplierName, priceUSD, stockStatus: 'in_stock', updatedAt: OFFER_STAMP }];
  };
  offer('eq-mod-cs-620', 'QA Paneles', 95);
  offer('eq-inv-luxpower-8k', 'QA Inversores', 1400);
  offer('battery', 'QA Baterías', 2100);
  return catalog;
}
/** El catálogo sin ninguna oferta (y sin precio genérico: no hay sesión de organización): nada que pueda dar un precio. */
export const unpricedCatalog = (): CatalogItem[] => withoutPrices();
/** Un panel del catálogo distinto del que elige la fábrica (para «cambia el panel»). */
export const evalPanelId = () => 'eq-mod-cs-595';

export interface EvalStoreOptions {
  catalog?: CatalogItem[];
  projects?: ProjectSimulation[];
  view?: AppView;
  /** Estado extra del store (sesión de organización, precios genéricos, perfil de permisos…). */
  patch?: Record<string, unknown>;
  /** Clave y modelo del turno. Sin ellos, valores sintéticos que nunca salen del proceso. */
  apiKey?: string;
  model?: string;
}

export const EVAL_SERVER = 'https://api.example.test';
export const EVAL_ORG = 'org-qa';
let publications = 0;
/** Publicaciones hechas por el ejecutor sintético en este proceso. */
export const evalPublications = (): number => publications;
export const publishedUrl = (proposalId: string): string => `https://visor.example.test/p/pub-${proposalId.slice(-6)}`;
export const SHARED_URL = 'https://visor.example.test/p/qa-enlace-vigente';
export const SECOND_SHARED_URL = 'https://visor.example.test/p/qa-enlace-segundo';
const sharedKeys: Record<string, true> = {};

/** Entra en una organización sintética con `role`: las propuestas y el catálogo que ya están pasan a ser de ella. Sin red. */
export function enterSyntheticOrganization(role: UserProfile['role']): void {
  const scoped = { organizationId: EVAL_ORG, syncServerUrl: EVAL_SERVER };
  const s = store.getState();
  store.setState({
    workspaceScope: featureScope(EVAL_SERVER, EVAL_ORG),
    projects: s.projects.map((p) => ({ ...p, ...scoped })), equipmentCatalog: s.equipmentCatalog.map((e) => ({ ...e, ...scoped })),
    syncSettings: {
      ...s.syncSettings, serverUrl: EVAL_SERVER, authToken: 'synthetic-token', autoSyncEnabled: false,
      currentUser: { id: `u-${role}`, name: 'Vendedor QA', email: 'qa@example.test', role, organizationId: EVAL_ORG },
    },
  });
}

/** Deja uno o dos enlaces vigentes del visor para la propuesta (la cuenta sintética ya debe estar dentro). */
export function seedSharedLink(project: ProjectSimulation, count: 1 | 2 = 1): void {
  const key = ShareProposalService.getHistoryScopeKey();
  assert.ok(key, 'un enlace compartido necesita la organización sintética');
  localStorage.setItem(key, JSON.stringify([SHARED_URL, SECOND_SHARED_URL].slice(0, count).map((shareUrl, i) => ({
    serverUrl: EVAL_SERVER, organizationId: EVAL_ORG, id: shareUrl.split('/').at(-1), projectId: project.id, projectCode: project.client.projectId ?? '', quoteNumber: '',
    clientName: project.client.name, systemKWp: 8, shareUrl, createdAt: new Date(Date.now() + 1000 - i * 864e5).toISOString(),
    expiresAt: new Date(Date.now() + (10 + i * 10) * 864e5).toISOString(), validityDays: i ? 30 : 15, workerUrl: 'https://visor.example.test',
  }))));
  sharedKeys[key] = true;
}

/** Deja el store en un estado conocido: local, sin sesión de SolarSim ni sincronización, el asistente encendido y sin historial. */
export function resetEvalStore(options: EvalStoreOptions = {}): void {
  dockHighlightStore.clear();
  // Enlaces compartidos y publicaciones de un caso anterior (el almacenamiento es el de memoria del entorno).
  for (const key of Object.keys(sharedKeys)) { try { localStorage.removeItem(key); } catch { /* sin almacenamiento */ } delete sharedKeys[key]; }
  resetPublications();
  resetRevocations();
  // El historial local es todo el que hay: consultarlo no sale a la red.
  setSharedHistorySync(async () => ({ errors: 0 }));
  setPublicationExecutor(async (project) => {
    publications++;
    return { success: true, id: 'qa-publicado', shareUrl: publishedUrl(project.id), expiresAt: new Date(Date.now() + 15 * 864e5).toISOString() };
  });
  // Revocar sin red: el visor sintético lo confirma y el historial local queda como lo deja `revokeSharedLink`.
  setRevocationExecutor(async (linkId) => {
    const key = ShareProposalService.getHistoryScopeKey();
    const records = JSON.parse((key && localStorage.getItem(key)) || '[]') as { id: string; revokedAt?: string }[];
    if (!key || !records.some((r) => r.id === linkId)) return { success: false, error: 'El visor no conoce ese enlace.' };
    localStorage.setItem(key, JSON.stringify(records.map((r) => (r.id === linkId ? { ...r, revokedAt: new Date().toISOString() } : r))));
    return { success: true };
  });
  store.setState({
    appAssistantEnabled: true, workspaceScope: 'local', projects: options.projects ?? [], activeProjectId: '', activeView: options.view ?? 'dashboard',
    equipmentCatalog: structuredClone(options.catalog ?? offerCatalog()), deletedEquipmentIds: [], equipmentConflicts: {}, sessionGeneration: 0,
    defaultSimulationSettings: DEFAULT_SIMULATION_SETTINGS, localFeatureSettings: { ...DEFAULT_FEATURE_SETTINGS },
    agentPolicy: DEFAULT_AGENT_POLICY, agentActivity: [], pendingAgentActions: [], undoHistory: EMPTY_UNDO_HISTORY, canUndo: false, canRedo: false,
    // El nombre del modelo decide el proveedor activo, como en Ajustes → IA.
    aiProvider: isAnthropicModelId(options.model ?? '') ? 'anthropic' : 'gemini',
    geminiApiKey: options.apiKey ?? 'synthetic-key', geminiModel: isAnthropicModelId(options.model ?? '') ? 'gemini-4-hydrogen' : options.model ?? 'gemini-4-hydrogen',
    anthropicApiKey: 'synthetic-key', anthropicModel: isAnthropicModelId(options.model ?? '') ? options.model : DEFAULT_ANTHROPIC_MODEL,
    isNewProjectModalOpen: false, isSettingsModalOpen: false,
    syncSettings: { ...store.getState().syncSettings, currentUser: null, authToken: null, autoSyncEnabled: false },
    ...options.patch,
  });
}

let turnSeq = 0;
/** Sesión del asistente conectada a sus puertos, con el cliente indicado y sin esperas reales entre reintentos. */
export function newEvalSession(client: LlmClient, extra: Parameters<typeof createAssistantSession>[0] = {}): AssistantSession {
  resetAssistantToolPorts();
  const session = createAssistantSession({ createClient: () => client, newTurnId: () => `eval-turn-${++turnSeq}`, sleep: async () => {}, ...extra });
  session.connectPorts();
  // El PDF real necesita un navegador (lo prueban los E2E): aquí basta con sus metadatos.
  setAssistantToolPorts({ renderProposalPdf: async () => ({ bytes: new Uint8Array(2048), fileName: 'Propuesta_QA.pdf', pageCount: 6, annexCount: 1, missingAnnexes: [] }) });
  return session;
}

let seedSeq = 0;
/** Una propuesta nueva por el camino real (`create_proposal` sin datos), abierta en el simulador. Devuelve su id. */
export async function seedFreshProposal(): Promise<string> {
  const response = await executeAssistantToolset({ name: 'create_proposal', args: {} }, {
    source: 'app-assistant', owner: assistantOwner(), turnId: 'eval-seed', callId: `eval-seed-${++seedSeq}`,
  });
  assert.equal(response.status, 'applied', `la propuesta inicial no se pudo crear: ${JSON.stringify(response.error)}`);
  store.setState({ activeProjectId: response.proposalId!, activeView: 'simulator' });
  return response.proposalId!;
}

export const projectOf = (id: string): ProjectSimulation => {
  const project = store.getState().projects.find((p) => p.id === id);
  assert.ok(project, `la propuesta ${id} no existe`);
  return project;
};

// ── Ayudantes de las aserciones ──────────────────────────────────────────────────────────────────────────────────────────
export const sectionsOf = (project: ProjectSimulation): string => JSON.stringify(pickFields(project, PROJECT_SECTIONS));
export const applied = (tools: readonly { name: string; status: string }[], name: string): boolean => tools.some((t) => t.name === name && t.status === 'applied');
export const normalize = (text: string): string => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Un PDF de una página con estas líneas (documentos sintéticos: facturas, fichas, listas de precios). */
export async function textPdf(name: string, lines: readonly string[]): Promise<{ name: string; bytes: ArrayBuffer }> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((text, i) => page.drawText(text, { x: 40, y: 790 - i * 22, size: 11, font }));
  const out = await doc.save();
  return { name, bytes: out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer };
}
