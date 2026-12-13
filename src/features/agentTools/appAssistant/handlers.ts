/**
 * Ejecución de las herramientas propias del asistente de la app (F3a). Cada una recibe el id de la propuesta (ninguna exige
 * tenerla abierta ni navega) y devuelve un `ToolPayload`: cambios por ruta, resultados del motor antes y después (o los motivos
 * de «incompleta»), avisos y sus datos. `toolset.ts` le añade el estado y el resumen vivo de la propuesta.
 *
 * Las escrituras son planes (`NativePlan`) que pasan por `runNativeTool`, con los permisos de siempre (política por fuente,
 * rol actual, confirmación y el perfil «edición en vivo» de F3b: `toolset.ts` dice qué planes se quedan dentro de una propuesta).
 * `execute` revalida todo: la confirmación puede llegar minutos después, y un cambio en vivo también se revalida al aplicarse.
 */
import { useSimulationStore } from '../../../store/useSimulationStore';
import { effectiveFeatureSettings } from '../../application/featurePolicy';
import { energyCalculationMode, isBuiltInFeatureAvailable, netMeteringRegimeSelectorVisible, quotationsFeatureEnabled } from '../../../../shared/applicationFeatures';
import { VIEW_LABELS, resolveNavigation, type NavigationState } from './navigation';
import { effectiveGenericPrice, priceFeatureActive } from '../../../store/slices/equipmentPriceSlice';
import { applyProjectEdits, diffProjectFields, type ProjectEditError, type ProjectFieldChange, type ProjectFieldEdit } from '../../../domain/projectEditTransaction';
import { findProjectField, suggestFieldPaths } from '../../../domain/projectFields';
import { pesoHintForRangeError } from '../../../domain/proposalCurrency';
import {
  operationsToEdits, proposeSystemSizing, tariffCodeError, type OperationContext, type OperationTranslation, type ProposalOperation,
} from '../../../domain/proposalOperations';
import { AUTOMATED_PRICING } from '../../../../shared/automatedProposalPolicy';
import { operationsTouchPricing } from './pricingOps';
import { editableFieldPaths, engineResults, proposalWarnings, type EngineResults } from '../../../domain/proposalSnapshot';
import { createNewProposal } from '../../../domain/newProposal';
import { asksPanelResize, coverageStatus } from '../../../domain/coverage';
import { distributorAssumption, distributorMismatch, resolveDistributor } from '../../../domain/provinceDistributors';
import { createProjectId } from '../../../utils/projectId';
import { generateNextProjectSequence } from '../../../store/initialData';
import { companyDocumentCustomization } from '../../../utils/companyDocumentTemplate';
import { PROVINCE_ALIASES, RD_PROVINCES } from '../../../data/rdProvinces';
import type { UtilityDistributor } from '../../../types/tariffs';
import type { AgentActivityEntry, AgentChange } from '../../../store/slices/agentSlice';
import type { ProjectSimulation } from '../../../types';
import { visibleAssistantEquipment } from '../../assistant/tools';
import {
  canWriteWorkspace, workspaceReadOnlyMessage, findVisibleEquipment, findVisibleProject, fingerprint, matchesFingerprint, pickFields, proposalCard, PROJECT_SECTIONS, requireEditableProject, store,
  type AgentToolContext, type NativeHandler,
} from '../nativeTools';
import { assistantToolPorts, findInvoiceExtraction, rememberInvoiceExtraction, UNTRUSTED_DOCUMENT_NOTICE, type InvoiceExtraction, type ProposalView } from './ports';

/** Lo que devuelve cada herramienta propia (el cuerpo de `functionResponse.response`, sin el estado ni el resumen vivo). */
export interface ToolPayload {
  proposalId?: string;
  changes?: ProjectFieldChange[];
  results?: { before: EngineResults | null; after: EngineResults | null };
  warnings?: string[];
  data?: unknown;
  /**
   * `message` y `errors` son para el modelo (ruta y pista de corrección); `userMessage`, lo mismo dicho para la persona: es lo
   * que enseña la tarjeta de error y nunca viaja al modelo (`responseForModel`).
   */
  error?: { code: string; message: string; errors?: ProjectEditError[]; userMessage?: string };
}

const DISTRIBUTORS = ['EDEESTE', 'EDESUR', 'EDENORTE', 'CEPM'];
const calculationMode = () => energyCalculationMode(effectiveFeatureSettings(store()));
const unique = (list: string[]) => [...new Set(list)];
const results = (before: ProjectSimulation | null, after: ProjectSimulation | null) => {
  const mode = calculationMode();
  return { before: before ? engineResults(before, mode) : null, after: after ? engineResults(after, mode) : null };
};
const errorsText = (errors: readonly ProjectEditError[]) => errors.slice(0, 6).map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)).join(' ');
/** Un error del lote con la pista que solo le sirve al modelo (conversión ya hecha, ruta parecida). */
type HintedError = ProjectEditError & { hint?: string };
const failure = (code: string, errors: readonly HintedError[], extra: Partial<ToolPayload> = {}): ToolPayload => {
  const forModel = errors.map(({ hint, ...error }): ProjectEditError => (hint ? { ...error, message: `${error.message} ${hint}` } : error));
  return { ...extra, error: { code, message: errorsText(forModel), errors: forModel, userMessage: unique(errors.slice(0, 6).map((error) => error.message)).join(' ') } };
};
const notAvailable = (message: string, extra: Partial<ToolPayload> = {}): ToolPayload => ({ ...extra, error: { code: 'not_available', message } });
const shown = (value: unknown) => {
  const text = value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
};
/** Cambios legibles para la tarjeta de confirmación y la actividad. */
const agentChanges = (changes: readonly ProjectFieldChange[]): AgentChange[] =>
  changes.slice(0, 20).map((c) => ({ label: c.label, value: `${shown(c.before)} → ${shown(c.after)}` }));
/** Clave del paso en el diario de deshacer y en la actividad: la llamada concreta del turno. */
const editKeyOf = (ctx: AgentToolContext) => `assistant:${ctx.turnId ?? 'sin-turno'}:${ctx.callId ?? globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
const activityOf = (ctx: AgentToolContext, editKey?: string): Pick<AgentActivityEntry, 'turnId' | 'editKey'> =>
  ({ ...(ctx.turnId ? { turnId: ctx.turnId } : {}), ...(editKey ? { editKey } : {}) });

/** Contexto de las reglas: catálogo, tarifas, precio genérico (solo con sesión y la función activa) y lo que oculta la organización. */
export function operationContext(): OperationContext {
  const state = store();
  return {
    equipmentCatalog: state.equipmentCatalog, tariffMatrix: state.tariffMatrix,
    genericPriceFor: (equipmentId) => (priceFeatureActive(state) ? effectiveGenericPrice(state, equipmentId) : null),
    calculationMode: calculationMode(), now: Date.now(),
    hidden: { netMeteringRegime: !netMeteringRegimeSelectorVisible(effectiveFeatureSettings(state)) },
  };
}

// ── get_proposal_state ──────────────────────────────────────────────────────────────────────

const getProposalState: NativeHandler = (args) => {
  const project = findVisibleProject(args.proposalId);
  return {
    data: {
      proposalId: project.id, changes: [], results: results(null, project), warnings: proposalWarnings(project),
      // Las rutas solo si se piden: ya viajan resumidas en la descripción de edit_proposal y ocupan ~11 KB por turno.
      ...(args.includeEditablePaths ? { data: { editablePaths: editableFieldPaths().filter((p) => !args.section || p.path === args.section || p.path.startsWith(`${args.section}.`) || p.path.startsWith(`${args.section}[`)) } } : {}),
    } satisfies ToolPayload,
    cards: [proposalCard(project)],
  };
};

// ── edit_proposal ───────────────────────────────────────────────────────────────────────────

/**
 * Operaciones → lote por ruta, y, si el lote toca precios, `AUTOMATED_PRICING` (Simple con matriz de costos), como
 * `propose_project_update`: las propuestas del asistente nunca quedan en precio directo $/W ni en modo manual.
 */
export function translateOperations(project: ProjectSimulation, ops: readonly ProposalOperation[], opCtx: OperationContext): OperationTranslation {
  const translation = operationsToEdits(project, ops, opCtx);
  if (!translation.ok || !operationsTouchPricing(ops)) return translation;
  const specs = project.specs as unknown as Record<string, unknown>;
  const forced = Object.entries(AUTOMATED_PRICING).filter(([field, value]) => specs[field] !== value).map(([field, value]) => ({ path: `specs.${field}`, value }));
  return { ...translation, edits: [...translation.edits, ...forced] };
}

/** Huella de lo que el usuario ve en la tarjeta: rutas, antes y después. Una confirmación con otra huella no se aplica. */
const changesFingerprint = (changes: readonly ProjectFieldChange[]) => JSON.stringify(changes.map((c) => [c.path, c.before, c.after]));
export const STALE_PREVIEW_MESSAGE = 'Los datos cambiaron desde la propuesta del cambio; pide al asistente que lo prepare de nuevo.';

const PREVIEW_NOTE = 'Vista previa: NO se escribió nada y la propuesta sigue como estaba. Da la cifra de results.after; para aplicarlo, la misma llamada sin previewOnly y solo si el usuario lo pide.';

/** La provincia o la distribuidora cambió y no encajan: se avisa y se ofrece; nunca se cambia sola. */
function distributorWarning(changes: readonly ProjectFieldChange[], after: ProjectSimulation): string[] {
  if (!changes.some((c) => c.path === 'client.province' || c.path === 'rates.distributor')) return [];
  const mismatch = distributorMismatch({ province: after.client.province, distributor: after.rates.distributor });
  return mismatch ? [`${mismatch.message} La distribuidora no se cambió. ¿La cambio a ${mismatch.suggested}?`] : [];
}

/**
 * Los errores del lote, con lo que el asistente necesita para corregirlos a la primera (los textos de la transacción, que
 * comparte el dock, no cambian): un monto en US$ fuera de rango que cabe leído en pesos trae la conversión ya hecha con la tasa
 * del lote, y una ruta que no existe, las editables que se le parecen.
 */
function actionableErrors(project: ProjectSimulation, edits: readonly ProjectFieldEdit[], errors: readonly ProjectEditError[], converted: readonly string[] = []): HintedError[] {
  const didYouMean = (paths: string[]) => (paths.length ? `¿Quisiste decir ${paths.length > 1 ? `${paths.slice(0, -1).join(', ')} o ${paths.at(-1)}` : paths[0]}?` : null);
  return errors.map((error) => {
    const hint = !error.path ? null
      : !findProjectField(error.path) ? didYouMean(suggestFieldPaths(error.path))
        : /fuera de rango/.test(error.message) ? pesoHintForRangeError(project, edits, error.path, converted) : null;
    return hint ? { ...error, hint } : error;
  });
}

const editProposal: NativeHandler = (args, ctx) => {
  // Una pregunta («¿y si le pongo 20 paneles?») no escribe: basta con ver la propuesta, también para una cuenta de solo lectura.
  const previewOnly = args.previewOnly === true;
  const project = previewOnly ? findVisibleProject(args.proposalId) : requireEditableProject(args.proposalId);
  // Los paneles puestos a mano son del usuario: el modelo no decide ajustarlos por él.
  const keepPanels = !project.specs.autoCalculatePanels && ctx.userText !== undefined && !asksPanelResize(ctx.userText, ctx.previousReply);
  const ops = (args.ops as ProposalOperation[]).map((op) => (keepPanels && op.op === 'set_coverage' && op.resizePanels ? { ...op, resizePanels: false } : op));
  const opCtx = operationContext();
  const translation = translateOperations(project, ops, opCtx);
  if (!translation.ok) return { data: failure('invalid_operations', translation.errors, { proposalId: project.id, warnings: translation.warnings }) };
  const preview = applyProjectEdits(project, translation.edits, opCtx, { validation: 'strict' });
  if (!preview.ok) return { data: failure('invalid_edits', actionableErrors(project, translation.edits, preview.errors, translation.convertedPaths), { proposalId: project.id, warnings: unique([...translation.warnings, ...preview.warnings]) }) };
  const warnings = unique([...translation.warnings, ...preview.warnings, ...distributorWarning(preview.changes, preview.project)]);
  // Las dos coberturas, con su nombre, cuando se pidió una o cambiaron los paneles; la pregunta, solo si hay algo que decidir.
  const asked = translation.coverage;
  const coverageOf = (after: ProjectSimulation, changes: readonly ProjectFieldChange[]) =>
    asked || changes.some((c) => c.path.startsWith('specs.panels')) ? { coverage: coverageStatus(after, opCtx, !!asked && !asked.panelsGiven && !previewOnly) } : undefined;
  if (!preview.changes.length) {
    const coverage = coverageOf(project, []);
    return { data: { proposalId: project.id, changes: [], results: results(project, project), warnings: [...warnings, 'Sin cambios: la propuesta ya estaba así.'], ...(coverage ? { data: coverage } : {}) } satisfies ToolPayload };
  }
  // Sin plan no hay escritura, confirmación, actividad ni deshacer: solo el diff y los resultados del motor.
  if (previewOnly)
    return { data: { proposalId: project.id, changes: preview.changes, results: results(project, preview.project), warnings, data: { applied: false, note: PREVIEW_NOTE, ...coverageOf(preview.project, preview.changes) } } satisfies ToolPayload };
  const editKey = editKeyOf(ctx);
  const idempotencyKey = ctx.turnId && ctx.callId ? `${ctx.turnId}:${ctx.callId}` : undefined;
  const title = (typeof args.title === 'string' && args.title.trim()) || `Editar ${project.client.name}`;
  const previewFingerprint = changesFingerprint(preview.changes);
  return {
    data: { proposalId: project.id, changes: preview.changes, results: results(project, preview.project), warnings } satisfies ToolPayload,
    plan: {
      title, targetType: 'project', changes: agentChanges(preview.changes),
      execute() {
        // Revalida contra la propuesta de AHORA (permisos, papelera, conflicto, catálogo): la confirmación puede ser tardía.
        const current = requireEditableProject(project.id);
        // El mismo reloj que la vista previa: los ids de filas, extras y descuentos nuevos son los que el usuario vio.
        const nowCtx = { ...operationContext(), now: opCtx.now };
        const again = translateOperations(current, ops, nowCtx);
        if (!again.ok) throw new Error(errorsText(again.errors));
        // Lo que se aplica es lo que el usuario vio: si una oferta, el consumo u otro dato del lote cambió, se rechaza.
        const recheck = applyProjectEdits(current, again.edits, nowCtx, { validation: 'strict' });
        if (!recheck.ok) throw new Error(errorsText(recheck.errors));
        if (changesFingerprint(recheck.changes) !== previewFingerprint) throw new Error(STALE_PREVIEW_MESSAGE);
        const before = pickFields(current, PROJECT_SECTIONS);
        const committed = store().commitProjectEdits(current.id, again.edits, {
          source: 'assistant', turnId: ctx.turnId, coalesceKey: editKey, idempotencyKey, validation: 'strict', consumptionStillEstimated: again.consumptionStillEstimated,
        });
        if (!committed.ok) throw new Error(errorsText(committed.errors));
        const after = store().projects.find((p) => p.id === current.id)!;
        return {
          targetId: current.id,
          data: {
            proposalId: current.id, changes: committed.changes, results: results(current, after),
            warnings: unique([...again.warnings, ...committed.warnings, ...distributorWarning(committed.changes, after)]),
            ...(coverageOf(after, committed.changes) ? { data: coverageOf(after, committed.changes) } : {}),
          } satisfies ToolPayload,
          cards: [proposalCard(after)],
          changes: agentChanges(committed.changes),
          ...(committed.written ? { undo: {
            before, fields: [...PROJECT_SECTIONS], afterFingerprint: fingerprint(pickFields(after, PROJECT_SECTIONS)),
          } } : {}),
          activity: activityOf(ctx, committed.undoRecorded ? editKey : undefined),
        };
      },
    },
  };
};

// ── suggest_equipment_alternative ───────────────────────────────────────────────────────────

const EQUIPMENT_NOUN = { panel: 'panel', inverter: 'inversor', battery: 'batería' } as const;
const sameName = (a: string, b: string) => a.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase() === b.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Lo que dice la tarjeta y el resultado: qué se pidió, que no está en el catálogo, y qué se propone en su lugar. */
export interface CatalogAlternative {
  requested: string;
  equipment: 'panel' | 'inverter' | 'battery';
  alternative: { catalogItemId: string; name: string };
  reason?: string;
}
export const catalogAlternativeNotice = (a: CatalogAlternative): string =>
  `«${a.requested}» no está en el catálogo. Alternativa propuesta: ${a.alternative.name}${a.reason ? ` (${a.reason.replace(/[.\s]+$/, '')})` : ''}.`;

/**
 * El equipo pedido no está en el catálogo: en vez de inventarlo, el asistente propone uno que sí está. Es la misma edición
 * que `edit_proposal` con `select_equipment`/`add_equipment`/`set_storage` (mismo diff, mismo deshacer), pero SIEMPRE espera
 * la confirmación del usuario (`ALWAYS_CONFIRM_TOOLS`): la decisión de aceptar otro equipo es suya.
 */
const suggestEquipmentAlternative: NativeHandler = async (args, ctx) => {
  const project = requireEditableProject(args.proposalId);
  const kind = args.equipment as CatalogAlternative['equipment'];
  const requested = String(args.requested).trim();
  const item = findVisibleEquipment(args.catalogItemId);
  if (item.type !== kind) return { data: notAvailable(`«${item.displayName}» no es un ${EQUIPMENT_NOUN[kind]} del catálogo: busca la alternativa con search_equipment (type ${kind}).`, { proposalId: project.id }) };
  const listed = visibleAssistantEquipment().find((e) => e.type === kind && sameName(e.displayName, requested));
  if (listed) return { data: notAvailable(`«${requested}» sí está en el catálogo (id ${listed.id}): elígelo con edit_proposal (select_equipment); esta herramienta es solo para lo que no está.`, { proposalId: project.id }) };
  const count = typeof args.count === 'number' ? { count: args.count } : {};
  const op: ProposalOperation = kind === 'battery' && !project.specs.hasBattery
    ? { op: 'set_storage', enabled: true, catalogItemId: item.id, ...count }
    : args.mode === 'add'
      ? { op: 'add_equipment', equipment: kind, catalogItemId: item.id, ...count }
      : { op: 'select_equipment', equipment: kind, catalogItemId: item.id, index: typeof args.index === 'number' ? args.index : 0, ...count };
  const alternative: CatalogAlternative = {
    requested, equipment: kind, alternative: { catalogItemId: item.id, name: item.displayName },
    ...(typeof args.reason === 'string' && args.reason.trim() ? { reason: args.reason.trim() } : {}),
  };
  const notice = catalogAlternativeNotice(alternative);
  const prepared = await editProposal({ proposalId: project.id, ops: [op], title: `Usar ${item.displayName} en lugar de «${requested}»` }, ctx);
  const withNotice = (payload: ToolPayload | undefined, applied: boolean): ToolPayload => ({
    ...payload,
    warnings: unique([notice, ...(payload?.warnings ?? [])]),
    data: { catalogAlternative: alternative, ...(applied ? {} : { next: 'Espera la confirmación del usuario en la app (botón o «sí»): no la des por aplicada ni la repitas.' }) },
  });
  const data = prepared.data as ToolPayload | undefined;
  if (!prepared.plan) return { ...prepared, data: data?.error ? data : withNotice(data, false) };
  const plan = prepared.plan;
  return {
    ...prepared,
    data: withNotice(data, false),
    plan: { ...plan, execute: () => { const done = plan.execute(); return { ...done, data: withNotice(done.data as ToolPayload, true) }; } },
  };
};

// ── size_system ─────────────────────────────────────────────────────────────────────────────

const sizeSystem: NativeHandler = (args) => {
  const project = findVisibleProject(args.proposalId);
  const opCtx = operationContext();
  const proposal = proposeSystemSizing(project, opCtx, { coveragePct: args.coveragePct, includeBatteries: args.includeBatteries, batteryCatalogItemId: args.batteryCatalogItemId });
  if (!proposal.ok) return { data: failure('cannot_size', proposal.errors, { proposalId: project.id }) };
  // Vista previa de aplicar las ops: diff y resultados, sin escribir nada.
  const translation = translateOperations(project, proposal.sizing.ops, opCtx);
  const preview = translation.ok ? applyProjectEdits(project, translation.edits, opCtx, { validation: 'strict' }) : undefined;
  const previewWarnings = translation.ok ? (preview && !preview.ok ? [`La vista previa no se pudo calcular: ${errorsText(preview.errors)}`] : []) : [`La vista previa no se pudo calcular: ${errorsText(translation.errors)}`];
  return {
    data: {
      proposalId: project.id,
      changes: preview?.ok ? preview.changes : [],
      results: results(project, preview?.ok ? preview.project : null),
      warnings: unique([...proposal.sizing.warnings, ...(translation.ok ? translation.warnings : []), ...previewWarnings]),
      data: {
        ...proposal.sizing, applied: false, ...(preview?.ok ? { coverage: coverageStatus(preview.project, opCtx) } : {}),
        next: !project.specs.autoCalculatePanels && proposal.sizing.panels.count !== proposal.sizing.panels.currentCount
          ? `Los ${proposal.sizing.panels.currentCount} paneles no se recalculan solos: aplica estas ops (edit_proposal) solo si el usuario pidió dimensionar o ajustar los paneles. Si solo pidió una cobertura, usa set_coverage sin resizePanels.`
          : 'Para aplicarlo, llama a edit_proposal con estas ops.',
      },
    } satisfies ToolPayload,
    cards: [proposalCard(project)],
  };
};

// ── create_proposal ─────────────────────────────────────────────────────────────────────────

const normalizeText = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
/** Nombres con que se reconoce una provincia: el completo y sus partes («Santo Domingo / Distrito Nacional», «Monseñor Nouel (Bonao)»). */
const provinceAliases = (name: string) => unique([name, ...name.split(/[/()]/)].map(normalizeText).filter(Boolean));
/**
 * Provincia por coincidencia exacta (del nombre, de una de sus partes o de un municipio conocido de PROVINCE_ALIASES) o por un
 * prefijo único de al menos tres letras.
 * Nunca por un fragmento cualquiera: si hay varias candidatas, o ninguna, el error las lista.
 */
export function resolveProvince(raw: string): { name: string } | { error: string } {
  const query = normalizeText(raw);
  const exact = RD_PROVINCES.filter((p) => provinceAliases(p.name).includes(query));
  if (exact.length === 1) return { name: exact[0].name };
  // Municipios frecuentes («Santo Domingo Este», «Boca Chica», «Bávaro»…): solo coincidencia exacta con el alias.
  const municipality = exact.length ? undefined : RD_PROVINCES.find((p) => p.name === PROVINCE_ALIASES[query]);
  if (municipality) return { name: municipality.name };
  const prefixed = query.length >= 3 ? RD_PROVINCES.filter((p) => provinceAliases(p.name).some((alias) => alias.startsWith(query))) : [];
  if (!exact.length && prefixed.length === 1) return { name: prefixed[0].name };
  const candidates = exact.length ? exact : prefixed.length ? prefixed : RD_PROVINCES.filter((p) => query && normalizeText(p.name).includes(query));
  if (candidates.length > 1) return { error: `«${raw}» coincide con varias provincias: ${candidates.slice(0, 8).map((p) => p.name).join(', ')}. Indica cuál.` };
  return { error: `«${raw}» no es una provincia de República Dominicana${candidates.length === 1 ? ` (¿${candidates[0].name}?)` : ''}.` };
}
const validMonths = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length === 12 && value.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) && value.some((n) => n > 0);

/** La misma resolución que hace la fábrica, para validar la tarifa y decir qué se asumió. */
const creationDistributor = (client: { province?: string; distributor?: UtilityDistributor }) =>
  resolveDistributor({ requested: client.distributor, province: client.province, settings: store().defaultSimulationSettings.defaultDistributor as UtilityDistributor | undefined });
type CreationInput = { client: NonNullable<Parameters<typeof createNewProposal>[0]['client']>; monthlyConsumption?: number[]; targetCoveragePct?: number };
function creationInput(args: Record<string, any>, owner: string): { ok: true; input: CreationInput } | { ok: false; payload: ToolPayload } {
  const errors: ProjectEditError[] = [];
  let extraction: InvoiceExtraction | undefined;
  if (args.extractionId) {
    extraction = findInvoiceExtraction(owner, args.extractionId);
    if (!extraction) errors.push({ path: 'extractionId', message: 'Esa extracción de factura no existe o caducó: vuelve a leer la factura con extract_invoice.' });
  }
  const pick = <K extends keyof InvoiceExtraction>(key: K) => (args[key] ?? extraction?.[key]) as InvoiceExtraction[K];
  let province: string | undefined;
  const rawProvince = pick('province');
  if (rawProvince) {
    const resolved = resolveProvince(String(rawProvince));
    if ('name' in resolved) province = resolved.name;
    else errors.push({ path: 'province', message: resolved.error });
  }
  const distributor = pick('distributor');
  if (distributor && !DISTRIBUTORS.includes(String(distributor).toUpperCase())) errors.push({ path: 'distributor', message: `Distribuidora desconocida: ${DISTRIBUTORS.join(', ')}.` });
  const tariffCode = pick('tariffCode');
  if (tariffCode) {
    // Con la distribuidora que usará la fábrica: la pedida, la de Ajustes o la de la provincia.
    const message = tariffCodeError(store().tariffMatrix, creationDistributor({ province, distributor: distributor as UtilityDistributor | undefined }).distributor, tariffCode);
    if (message) errors.push({ path: 'tariffCode', message });
  }
  let monthlyConsumption: number[] | undefined;
  if (args.monthlyConsumptionKWh !== undefined) {
    if (!validMonths(args.monthlyConsumptionKWh)) errors.push({ path: 'monthlyConsumptionKWh', message: 'monthlyConsumptionKWh necesita exactamente doce consumos (kWh, de enero a diciembre) con algún valor mayor que 0.' });
    else monthlyConsumption = [...args.monthlyConsumptionKWh];
  } else if (args.averageMonthlyKWh !== undefined) monthlyConsumption = Array(12).fill(args.averageMonthlyKWh);
  else if (validMonths(extraction?.monthlyConsumptionKWh)) monthlyConsumption = [...extraction!.monthlyConsumptionKWh!];
  else if (typeof extraction?.averageMonthlyKWh === 'number' && extraction.averageMonthlyKWh > 0) monthlyConsumption = Array(12).fill(extraction.averageMonthlyKWh);
  if (errors.length) return { ok: false, payload: failure('invalid_arguments', errors) };
  return {
    ok: true,
    input: {
      client: {
        name: pick('clientName') || undefined, company: pick('company') || undefined, province, address: pick('address') || undefined,
        distributor: distributor ? (String(distributor).toUpperCase() as UtilityDistributor) : undefined, tariffCode: pick('tariffCode') || undefined,
      },
      monthlyConsumption, ...(typeof args.targetCoveragePct === 'number' ? { targetCoveragePct: args.targetCoveragePct } : {}),
    },
  };
}

/** La propuesta nueva con la fábrica única (fuente `assistant`: matriz de costos), sin activarla. */
function buildProposal(input: CreationInput, id: string): ProjectSimulation {
  const state = store();
  const user = state.syncSettings.currentUser;
  const issuer = state.getActiveCompany(); // con la marca de fábrica (nunca «Mi empresa»)
  return createNewProposal({
    source: 'assistant', defaults: state.defaultSimulationSettings,
    identity: { id, now: new Date().toISOString(), sequence: generateNextProjectSequence(state.projects), user, serverUrl: user ? state.syncSettings.serverUrl.trim().replace(/\/+$/, '') : undefined },
    tariffMatrix: state.tariffMatrix, catalog: state.equipmentCatalog,
    genericPriceFor: (equipmentId) => (priceFeatureActive(state) ? effectiveGenericPrice(state, equipmentId) : null),
    companyProfileId: issuer.id,
    customization: companyDocumentCustomization(issuer, state.defaultDocumentCustomization, state.documentTemplatesByCompany),
    client: input.client, monthlyConsumption: input.monthlyConsumption, targetCoveragePct: input.targetCoveragePct,
  });
}

const createProposal: NativeHandler = (args, ctx) => {
  if (!canWriteWorkspace()) throw new Error(workspaceReadOnlyMessage());
  const resolved = creationInput(args, ctx.owner);
  if (!resolved.ok) return { data: resolved.payload };
  const preview = buildProposal(resolved.input, 'preview');
  const name = preview.client.name;
  const { client } = resolved.input;
  const creationWarnings = (project: ProjectSimulation) => {
    const assumed = client.province ? distributorAssumption(client.province, creationDistributor(client)) : null;
    const mismatch = client.province ? distributorMismatch({ province: client.province, distributor: project.rates.distributor }) : null;
    return [...proposalWarnings(project), ...(assumed ? [`${assumed} Dile cuál asumiste.`] : []), ...(mismatch ? [`${mismatch.message} Se dejó la indicada.`] : [])];
  };
  return {
    data: { changes: [], results: results(null, preview), warnings: creationWarnings(preview) } satisfies ToolPayload,
    plan: {
      title: `Crear propuesta para ${name}`, targetType: 'project',
      changes: [{ label: 'Cliente', value: name }, { label: 'Modalidad', value: 'Simple (Catálogo IA) · matriz de costos' }],
      execute() {
        if (!canWriteWorkspace()) throw new Error(workspaceReadOnlyMessage());
        const project = buildProposal(resolved.input, createProjectId());
        // El asistente nunca navega aquí: la propuesta entra sin cambiar la activa (abrirla es de open_proposal).
        useSimulationStore.setState((s) => ({ projects: [project, ...s.projects] }));
        const s = store();
        if (s.syncSettings.autoSyncEnabled && s.syncSettings.authToken) s.triggerAutoSync(true);
        return {
          targetId: project.id,
          data: {
            proposalId: project.id, changes: [], results: results(null, project), warnings: creationWarnings(project),
            data: { coverage: coverageStatus(project, operationContext()), proposalId: project.id, code: project.client.projectId, openSimulator: true, next: 'Ábrela en el simulador con open_proposal (view simulator) para que el usuario la vea.' },
          } satisfies ToolPayload,
          cards: [proposalCard(project)],
          undo: { op: 'trash', before: {}, afterFingerprint: '' },
          activity: activityOf(ctx),
        };
      },
    },
  };
};

// ── extract_invoice ─────────────────────────────────────────────────────────────────────────

const extractInvoice: NativeHandler = async (args, ctx) => {
  const port = assistantToolPorts().extractInvoice;
  if (!port) return { data: notAvailable('La lectura de facturas todavía no está disponible en este asistente; indica los consumos de la factura.') };
  const raw = await port({ fileId: args.fileId, signal: ctx.signal });
  const issues = [...(raw.issues ?? [])];
  const data: InvoiceExtraction = { ...raw, issues };
  if (raw.monthlyConsumptionKWh !== undefined && !validMonths(raw.monthlyConsumptionKWh)) {
    delete data.monthlyConsumptionKWh;
    issues.push('No se pudieron leer los doce consumos mensuales.');
  }
  if (raw.distributor && !DISTRIBUTORS.includes(raw.distributor.toUpperCase())) {
    delete data.distributor;
    issues.push(`Distribuidora no reconocida: ${raw.distributor}.`);
  }
  const extractionId = rememberInvoiceExtraction(ctx.owner, data);
  const annualKWh = data.monthlyConsumptionKWh?.reduce((sum, n) => sum + n, 0);
  return {
    data: {
      // Lo que impide crear la propuesta o pone en duda un dato va una sola vez, en los avisos.
      changes: [], results: { before: null, after: null }, warnings: issues,
      data: {
        extractionId,
        summary: { clientName: data.clientName, distributor: data.distributor, tariffCode: data.tariffCode, province: data.province, address: data.address, ...(annualKWh !== undefined ? { annualKWh } : {}), months: data.monthlyConsumptionKWh ? 12 : 0 },
        ...(data.notes?.length ? { notes: data.notes, untrusted: UNTRUSTED_DOCUMENT_NOTICE } : {}),
        next: 'Pasa extractionId a create_proposal; no transcribas los consumos.',
      },
    } satisfies ToolPayload,
  };
};

// ── open_proposal ───────────────────────────────────────────────────────────────────────────

const openProposal: NativeHandler = async (args) => {
  const project = findVisibleProject(args.proposalId);
  const view = (args.view || 'simulator') as ProposalView;
  const port = assistantToolPorts().openProposal;
  if (!port) return { data: notAvailable('Abrir propuestas desde este asistente todavía no está disponible; ábrela desde la lista de propuestas.', { proposalId: project.id }) };
  await port({ proposalId: project.id, view });
  return { data: { proposalId: project.id, changes: [], results: results(null, project), warnings: [], data: { opened: project.id, view } } satisfies ToolPayload, cards: [proposalCard(project)] };
};

// ── navigate_app_view ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Lo que `resolveNavigation` necesita saber de la app: propuesta activa, lo visible en este espacio y la política efectiva. */
export function navigationState(): NavigationState {
  const s = store();
  const visible = (id: string) => { try { return !!findVisibleProject(id); } catch { return false; } };
  return {
    activeProjectId: s.activeProjectId && visible(s.activeProjectId) ? s.activeProjectId : null,
    isProposalVisible: visible,
    isQuotationVisible: (id) => s.quotations.some((q) => q.id === id),
    features: { quotations: quotationsFeatureEnabled(effectiveFeatureSettings(s)), clientsDirectory: isBuiltInFeatureAvailable('clientsDirectory') },
  };
}

const navigateAppView: NativeHandler = async (args) => {
  const resolved = resolveNavigation({ view: args.view, proposalId: args.proposalId, quotationId: args.quotationId, settingsTab: args.settingsTab }, navigationState());
  const proposalId = resolved.ok ? resolved.proposalId : undefined;
  if (!resolved.ok) return { data: { error: { code: resolved.code, message: resolved.message } } satisfies ToolPayload };
  const port = assistantToolPorts().navigate;
  if (!port) return { data: notAvailable('Navegar desde este asistente no está disponible en esta superficie.', proposalId ? { proposalId } : {}) };
  const { ok: _ok, chatHidden, ...effect } = resolved;
  await port(effect);
  const project = proposalId ? findVisibleProject(proposalId) : undefined;
  return {
    data: {
      ...(proposalId ? { proposalId } : {}), changes: [], results: results(null, project ?? null), warnings: [],
      data: {
        ...effect, label: VIEW_LABELS[effect.view], chatHidden,
        ...(chatHidden ? { note: 'Esa vista tapa el panel del asistente: la conversación sigue intacta y reaparece al cerrarla.' } : {}),
      },
    } satisfies ToolPayload,
    ...(project ? { cards: [proposalCard(project)] } : {}),
  };
};

// ── undo_change ─────────────────────────────────────────────────────────────────────────────

/** Cambios del asistente que pide deshacer, del más reciente al más antiguo (la actividad ya está en ese orden). */
function undoTargets(proposalId: string, args: Record<string, unknown>): AgentActivityEntry[] {
  const applied = store().agentActivity.filter((a) => a.status === 'applied' && a.targetId === proposalId && a.source === 'app-assistant' && !!a.undo);
  if (args.activityId) return applied.filter((a) => a.id === args.activityId);
  if (args.turnId) return applied.filter((a) => a.turnId === args.turnId);
  return applied.slice(0, 1);
}

/**
 * Deshacer es protegido si alguno de los cambios lo era (p. ej. precios) o si manda a la papelera o restaura una propuesta
 * (lo mismo que `move_proposal_to_trash`, protegida): revertir pide la misma confirmación que el cambio original.
 */
export function undoNeedsConfirmation(args: Record<string, unknown>): boolean {
  if (typeof args.proposalId !== 'string') return false;
  return undoTargets(args.proposalId, args).some((entry) => entry.kind === 'guarded' || entry.undo?.op === 'trash' || entry.undo?.op === 'restore');
}

/** Herramientas cuyos cambios se quedan DENTRO de una propuesta (F3b): su deshacer también. Lista blanca, no negra. */
const PROPOSAL_SCOPED_TOOLS = new Set(['edit_proposal', 'suggest_equipment_alternative']);

/**
 * ¿El deshacer se queda DENTRO de la propuesta (F3b)? Solo si TODOS los cambios que revierte los hizo una herramienta de
 * alcance propuesta (`edit_proposal`) y ninguno manda a la papelera ni restaura. Deshacer el estado técnico, la decisión
 * comercial, una creación o cualquier otra herramienta compartida se confirma también con el perfil «edición en vivo»: lo que
 * se confirmó al hacerlo se confirma al deshacerlo.
 */
export function undoStaysInProposal(args: Record<string, unknown>): boolean {
  if (typeof args.proposalId !== 'string') return false;
  const targets = undoTargets(args.proposalId, args);
  return targets.length > 0 && targets.every((entry) => PROPOSAL_SCOPED_TOOLS.has(entry.tool) && entry.undo?.op !== 'trash' && entry.undo?.op !== 'restore');
}

/**
 * Deshace un cambio. Si es el último paso del diario de deshacer de la propuesta abierta, por el diario (como Ctrl+Z: pasa a
 * rehacer); si no (propuesta cerrada, o hubo cambios después), por la actividad, que compara la huella de las secciones que
 * guarda el cambio y rechaza si la propuesta cambió después en ellas (cualquier campo, no solo los que tocó el asistente).
 */
function undoOne(entry: AgentActivityEntry): { success: boolean; error?: string } {
  const s = store();
  const journal = s.undoHistory.journals[entry.targetId];
  const top = journal?.undo[journal.undo.length - 1];
  // El diario no revalida permisos: si la propuesta no admite cambios, va por la actividad, que da el motivo.
  let editable = true;
  try { requireEditableProject(entry.targetId); } catch { editable = false; }
  if (editable && entry.editKey && s.activeProjectId === entry.targetId && s.undoHistory.activeId === entry.targetId && top?.coalesceKey === entry.editKey) {
    s.undo();
    useSimulationStore.setState((state) => ({ agentActivity: state.agentActivity.map((a) => (a.id === entry.id ? { ...a, status: 'undone' as const } : a)) }));
    return { success: true };
  }
  return s.undoAgentActivity(entry.id);
}

/**
 * Deshacer desde el panel (la tarjeta y «Deshacer todo el turno»): el mismo camino que `undo_change` (`undoOne`), así el
 * panel y Ctrl+Z no se contradicen (por el diario, el cambio pasa a rehacer en vez de sumar un paso de restauración que un
 * Ctrl+Z desharía). `permanent` dice si el fallo no tiene arreglo (la propuesta cambió después en lo que tocó el cambio, o
 * ya no existe): el panel deja de ofrecerlo. Un fallo pasajero (solo lectura, conflicto, papelera) se puede reintentar.
 */
export function undoAssistantActivity(activityId: string): { success: boolean; error?: string; permanent?: boolean } {
  const entry = store().agentActivity.find((a) => a.id === activityId);
  if (!entry || entry.status !== 'applied' || !entry.undo) return { success: false, error: 'Este cambio no se puede deshacer.', permanent: true };
  const result = undoOne(entry);
  if (result.success) return result;
  return { ...result, permanent: undoIsStale(entry) };
}

/** ¿El deshacer ya no puede funcionar nunca? La propuesta no existe, o cambió después en las secciones que guarda el cambio. */
function undoIsStale(entry: AgentActivityEntry): boolean {
  if (entry.targetType !== 'project') return false;
  const current = store().projects.find((p) => p.id === entry.targetId);
  if (!current) return true;
  if (entry.undo?.op === 'trash' || entry.undo?.op === 'restore') return false;
  const fields = entry.undo!.fields || Object.keys(entry.undo!.before);
  return !matchesFingerprint(entry.undo!.afterFingerprint, pickFields(current, fields));
}

const undoChange: NativeHandler = (args) => {
  const project = requireEditableProject(args.proposalId);
  const targets = undoTargets(project.id, args);
  if (!targets.length) {
    const path = args.activityId ? 'activityId' : args.turnId ? 'turnId' : 'proposalId';
    return { data: failure('not_found', [{ path, message: 'No hay cambios del asistente que deshacer con ese criterio en esta propuesta (ya deshechos, o hechos por otra vía).' }], { proposalId: project.id }) };
  }
  return {
    data: { proposalId: project.id, changes: [], results: results(project, project), warnings: [] } satisfies ToolPayload,
    plan: {
      title: targets.length > 1 ? `Deshacer ${targets.length} cambios del asistente` : `Deshacer: ${targets[0].title}`, targetType: 'project',
      changes: targets.slice(0, 20).map((a) => ({ label: a.title, value: 'deshacer' })),
      execute() {
        const before = structuredClone(requireEditableProject(project.id));
        const undone: string[] = [];
        const warnings: string[] = [];
        for (const entry of undoTargets(project.id, args)) {
          const result = undoOne(entry);
          if (!result.success) {
            if (!undone.length) throw new Error(result.error || 'No se pudo deshacer.');
            warnings.push(`Se deshicieron ${undone.length} de ${targets.length} cambios; el resto no: ${result.error}`);
            break;
          }
          undone.push(entry.id);
        }
        const after = store().projects.find((p) => p.id === project.id)!;
        return {
          targetId: project.id,
          data: { proposalId: project.id, changes: diffProjectFields(before, after), results: results(before, after), warnings, data: { undone } } satisfies ToolPayload,
          cards: [proposalCard(after)],
        };
      },
    },
  };
};

export const APP_ASSISTANT_HANDLERS: Record<string, NativeHandler> = {
  get_proposal_state: getProposalState,
  create_proposal: createProposal,
  extract_invoice: extractInvoice,
  size_system: sizeSystem,
  edit_proposal: editProposal,
  suggest_equipment_alternative: suggestEquipmentAlternative,
  undo_change: undoChange,
  open_proposal: openProposal,
  navigate_app_view: navigateAppView,
};
