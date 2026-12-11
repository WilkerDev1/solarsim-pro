/**
 * Operaciones tipadas de `edit_proposal` y dimensionado de `size_system` (F3a). Puro: sin store ni reloj (`now` lo pasa el
 * llamador). Cada lista de operaciones se traduce a UN lote por ruta del registro de campos (`projectFields.ts`) que la
 * transacción (`applyProjectEdits` / `commitProjectEdits`) valida y aplica entero: todo o nada, una escritura y un paso de
 * deshacer. Las operaciones de equipos usan las MISMAS reglas que el dock (`rules/equipmentRules.ts`: catálogo, precio del
 * resolvedor único, «+», quitar) y las intenciones con nombre de F2b (`editIntents.ts`: margen en %, tarifa oficial, «Mejor
 * proveedor», «Sugerir de costos»).
 *
 * Modo de precio: el asistente cotiza siempre en Simple con matriz de costos (`AUTOMATED_PRICING`): las rutas del precio directo
 * y del modo manual se rechazan aquí y el llamador (`appAssistant/handlers.ts`) fuerza `AUTOMATED_PRICING` en los lotes que
 * tocan precios, como `propose_project_update`.
 *
 * Precios: nunca se inventan. Elegir del catálogo toma la oferta de proveedor (preferida o la más barata utilizable); sin
 * oferta, el precio genérico, que se avisa como tal; sin ninguno, el equipo queda sin precio y la propuesta, incompleta.
 *
 * Moneda: los montos se guardan en US$. Un monto dictado en pesos llega con `currency: 'DOP'` (`set`, también sobre una lista
 * entera con montos, `upsert_item` y `upsert_discount` de monto fijo) y lo convierte la app con la tasa efectiva del propio lote
 * (`proposalCurrency.ts`), con la cuenta en un aviso. Donde hay dinero nunca se pide «quitar currency»: obedecerlo guardaría
 * los pesos como dólares.
 */
import type { CustomQuotationDiscount, CustomQuotationItem, ProjectSimulation, SystemSpecs } from '../types';
import type { SolarEquipmentItem } from '../types/equipment';
import { LIST_KEY, editEquipment, migrateLegacySpecs, type EquipmentKind } from '../../shared/equipment';
import { resolveAssumption } from '../../shared/assumptions';
import { resolveSystemLossesPct } from '../../shared/projectDefaults';
import { NET_METERING_REGIMES } from '../../shared/netMetering';
import { preserveHiddenInQuotation } from '../../shared/quotationItems';
import { tariffMatrixKey } from '../../shared/tariffRules';
import type { GlobalTariffMatrix } from '../types/tariffs';
import { projectIntentEdits, type IntentContext, type ProjectIntent } from './editIntents';
import { groupAddPatch, groupRemovePatch, groupSelectPatch } from './rules/equipmentRules';
import { detachedCatalogIdentity, normalizeModelName } from '../utils/equipmentGroups';
import { resolveBatteryDodPct, resolveBatteryEfficiencyPct } from '../../shared/projectDefaults';
import { findProjectField } from './projectFields';
import { batchDopRate, dopToUsd, isOperationCurrency, percentageDiscountMessage, valueInFieldCurrency, type OperationCurrency } from './proposalCurrency';
import {
  chooseCatalogEquipment, equipmentPrice, recommendBatteryCount, recommendInverterCount, recommendPanelCount, resolveSizingBasis, suggestedGroupPanelCount,
  type SizingAssumptionUsed,
} from './sizing';
import { applyProjectEdits, type ProjectEditError, type ProjectFieldEdit } from './projectEditTransaction';
import { isConsumptionEstimated } from './newProposal';
import { marginPctFromMultiplier } from './rules/pricingRules';

/** Operaciones de `edit_proposal`. El orden es el de la declaración de la herramienta. */
export const PROPOSAL_OPERATIONS = [
  'set', 'select_equipment', 'add_equipment', 'remove_equipment', 'set_storage', 'set_tariff', 'set_net_metering', 'set_radiation',
  'set_consumption', 'set_margin_pct', 'set_coverage', 'adjust', 'apply_official_tariff', 'best_supplier',
  'upsert_item', 'remove_item', 'upsert_discount', 'remove_discount',
] as const;
export type ProposalOperationKind = (typeof PROPOSAL_OPERATIONS)[number];

/** Una operación: `op` y sus argumentos, todos en una sola capa (el esquema declarado no anida más). */
export interface ProposalOperation {
  op: ProposalOperationKind;
  path?: string;
  valueJson?: string;
  /**
   * `set`, `upsert_item`, `upsert_discount` y `set_net_metering`: moneda en que viene el monto. `DOP` sobre un monto en US$ lo
   * divide la app entre la tasa del lote; sin ella (o `USD`), el valor va tal cual en la moneda del campo.
   */
  currency?: OperationCurrency;
  equipment?: EquipmentKind;
  index?: number;
  catalogItemId?: string;
  count?: number;
  enabled?: boolean;
  distributor?: string;
  tariffCode?: string;
  regime?: string;
  gridUseChargeDOPPerKWh?: number;
  solarSourceMode?: 'province' | 'gps';
  province?: string;
  coordinates?: string;
  averageMonthlyKWh?: number;
  pct?: number;
  /** `set_coverage`: ajustar también los paneles puestos a mano (solo si el usuario pide ajustarlos). */
  resizePanels?: boolean;
  /** `adjust`: qué cambia respecto a su valor actual, y cuánto (`delta` en su unidad o `deltaPct` en %). */
  what?: 'consumption' | 'margin' | 'panels' | 'coverage';
  delta?: number;
  deltaPct?: number;
  id?: string;
  description?: string;
  quantity?: number;
  unit?: string;
  unitPriceUSD?: number;
  exonerateITBIS?: boolean;
  applyMargin?: boolean;
  hideInQuotation?: boolean;
  discountType?: 'fixed' | 'percentage';
  value?: number;
  target?: 'general' | 'equipment';
}

export interface OperationContext extends IntentContext {
  /** Reloj del llamador: ids de grupos, ítems y descuentos nuevos. */
  now: number;
  /** Lo que la organización oculta en el simulador: la herramienta lo rechaza y lo explica. */
  hidden?: { netMeteringRegime?: boolean };
}

export type OperationTranslation =
  | {
    ok: true; edits: ProjectFieldEdit[]; warnings: string[];
    /** El lote pide una cobertura objetivo; `panelsGiven`: y también la cantidad de paneles (no hay nada que preguntar). */
    coverage?: { panelsGiven: boolean };
    /** Rutas de los montos que el lote ya convirtió desde pesos (un error de rango en ellas no propone convertir otra vez). */
    convertedPaths?: string[];
    /** El consumo nuevo sale de ajustar el estimado de fábrica: sigue siendo una estimación. */
    consumptionStillEstimated?: boolean;
  }
  | { ok: false; errors: ProjectEditError[]; warnings: string[] };

const NOUN: Record<EquipmentKind, string> = { panel: 'panel', inverter: 'inversor', battery: 'batería' };
const SYSTEM_KEYS = ['hasBattery', 'autoCalculatePanels', 'panelEfficiency', 'tempCoeff', 'annualDegradation'] as const;
const es = (value: number) => value.toLocaleString('es-DO', { maximumFractionDigits: 2 });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
/** Precio dado: positivo, o un 0 escrito a mano (la misma regla que `proposalCompleteness`). */
const priced = (group: { unitPriceUSD?: number; priceSource?: string } | undefined) =>
  !!group && (positive(group.unitPriceUSD) || (group.unitPriceUSD === 0 && group.priceSource === 'manual'));
/** Rutas del precio directo y del modo manual: el asistente no las cambia (AUTOMATED_PRICING; son del dock). */
export const DIRECT_PRICING_PATHS: ReadonlySet<string> = new Set(['specs.pricingMode', 'specs.isDetailed', 'specs.pricePerWattUSD', 'specs.pricePerKWpUSD', 'specs.directPriceSurplusTarget']);
const DIRECT_PRICING_MESSAGE = 'El asistente cotiza siempre en modo Simple (Catálogo IA) con matriz de costos: el precio directo $/W y el modo manual no se cambian desde aquí; hazlo en el dock («Margen y mano de obra» para el precio directo, «Equipos y precios» para el modo manual).';

/** Error del código tarifario si la matriz cargada no lo tiene para esa distribuidora (lista los válidos); sin matriz, nada. */
export function tariffCodeError(matrix: GlobalTariffMatrix | null | undefined, distributor: unknown, code: unknown): string | null {
  const key = String(distributor ?? '').toUpperCase();
  const tariffs = (matrix?.schedules as Record<string, { tariffs?: Record<string, unknown> }> | undefined)?.[key]?.tariffs;
  if (!tariffs || !Object.keys(tariffs).length) return null;
  if (typeof code === 'string' && tariffs[tariffMatrixKey(key, code)]) return null;
  return `El código tarifario «${String(code)}» no existe para ${key}: usa uno de ${Object.keys(tariffs).join(', ')}.`;
}

export const HIDDEN_REGIME_MESSAGE = 'La organización oculta el régimen de medición neta en el simulador: el asistente no lo cambia. Si hace falta, pídelo a un administrador (Ajustes → Funciones).';

/** Texto de un precio elegido, para avisar al usuario (nunca se presenta un genérico como oferta). */
function priceWarning(item: SolarEquipmentItem, genericFor: IntentContext['genericPriceFor']): string | null {
  const price = equipmentPrice(item, genericFor);
  if (price.kind === 'generic') return `Precio genérico, sin proveedor: ${item.displayName} (US$ ${price.priceUSD!.toFixed(2)}). Confírmalo con una oferta antes de enviar la propuesta.`;
  if (price.kind === 'none') return `${item.displayName} no tiene oferta de proveedor ni precio genérico: queda sin precio y la propuesta, incompleta, hasta indicar su costo.`;
  return null;
}

/**
 * La batería que «ponle baterías» usa: la pedida por id; la actual si ya tiene precio; si no, la que elige el catálogo con el
 * resolvedor de precios (oferta preferida → más barata en stock → genérica; sin ningún precio, el modelo del catálogo más
 * cercano a la actual, sin precio, para que la propuesta quede incompleta y no con un precio inventado). Sin baterías en el
 * catálogo, la actual sin precio.
 */
export function storageChoice(specs: SystemSpecs, ctx: IntentContext, catalogItemId?: string):
  { item?: SolarEquipmentItem; keep: boolean; error?: string; reason: string } {
  const catalog = ctx.equipmentCatalog;
  if (catalogItemId) {
    const item = catalog.find((entry) => entry.id === catalogItemId);
    if (!item) return { keep: false, error: `«${catalogItemId}» no es un equipo del catálogo.`, reason: '' };
    if (item.type !== 'battery') return { keep: false, error: `${item.displayName} no es una batería: elige un equipo del tipo correcto.`, reason: '' };
    return { item, keep: false, reason: 'Batería pedida' };
  }
  const current = migrateLegacySpecs(specs).batteries?.[0];
  if (current && priced(current)) return { keep: true, reason: 'La batería actual ya tiene precio' };
  const choice = chooseCatalogEquipment(catalog, 'battery', { genericFor: ctx.genericPriceFor, preferredMagnitude: current?.capacityKWh });
  if (choice.item) return { item: choice.item, keep: false, reason: choice.reason };
  if (!catalog.length) return { keep: true, reason: 'El catálogo de equipos no está cargado' };
  return { keep: true, reason: catalog.some((entry) => entry.type === 'battery') ? 'Ninguna batería del catálogo tiene oferta de proveedor ni precio genérico' : 'Sin baterías en el catálogo' };
}

/**
 * Una lista de equipos escrita entera (`set specs.batteries`): cada fila sin `id` recibe uno. La fila con el mismo modelo que
 * la de ese lugar (o con su id) es la misma: conserva su id y los datos que no se escriben (catálogo, proveedor, DoD…). Una
 * fila de otro modelo no hereda nada del anterior; si es batería, toma la profundidad de descarga y la eficiencia por defecto.
 */
function completeGroups(kind: EquipmentKind, value: unknown, existing: readonly object[], stamp: string): unknown {
  if (!Array.isArray(value)) return value;
  const prefix = { panel: 'panel', inverter: 'inv', battery: 'battery' }[kind];
  return value.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const row = raw as Record<string, unknown>;
    const rows = existing as Record<string, unknown>[];
    const previous = (typeof row.id === 'string' ? rows.find((g) => g.id === row.id) : undefined) ?? rows[index];
    const same = !!previous && (row.brandModel === undefined || normalizeModelName(String(row.brandModel)) === normalizeModelName(String(previous.brandModel ?? '')));
    const filled: Record<string, unknown> = same ? { ...previous, ...row } : { ...row };
    if (typeof filled.id !== 'string' || !filled.id) filled.id = `${prefix}-${stamp}-${index}`;
    if (kind === 'battery') {
      filled.dodPct ??= resolveBatteryDodPct(undefined);
      filled.efficiencyPct ??= resolveBatteryEfficiencyPct(undefined);
    }
    return filled;
  });
}

/** Traduce las operaciones a un lote por ruta. Los errores llevan la ruta (`ops[i].campo` o la del registro). */
export function operationsToEdits(project: ProjectSimulation, ops: readonly ProposalOperation[], ctx: OperationContext): OperationTranslation {
  const errors: ProjectEditError[] = [];
  const warnings: string[] = [];
  const edits: ProjectFieldEdit[] = [];
  if (!Array.isArray(ops) || ops.length === 0) return { ok: false, errors: [{ path: 'ops', message: 'Indica al menos una operación en ops.' }], warnings };

  const baseSpecs = migrateLegacySpecs(project.specs);
  let specs: SystemSpecs = baseSpecs;
  let items: CustomQuotationItem[] | undefined;
  let discounts: CustomQuotationDiscount[] | undefined;
  const catalog = ctx.equipmentCatalog;
  const fail = (path: string, message: string) => { errors.push({ path, message }); };
  // Tasa RD$/US$ del lote: la que el propio lote fija (antes o después del monto), si no la de la propuesta.
  let dopRate: number | undefined;
  const rate = () => (dopRate ??= batchDopRate(project, ops.flatMap((op) => {
    if (op?.op !== 'set' || typeof op.path !== 'string' || typeof op.valueJson !== 'string') return [];
    try { return [{ path: op.path, value: JSON.parse(op.valueJson) ?? undefined }]; } catch { return []; }
  })));
  // Montos ya convertidos desde pesos: por ruta, y los de extras y descuentos por id (su fila se conoce al final).
  const convertedPaths: string[] = [];
  const convertedItems = new Set<string>();
  const convertedDiscounts = new Set<string>();
  /** Tipo de un descuento que el propio lote fija por ruta (`set …customDiscounts[n].type`), en cualquier posición. */
  const batchDiscountType = (index: number): unknown => {
    const typeOp = ops.find((op) => op?.op === 'set' && op.path === `financials.customDiscounts[${index}].type` && typeof op.valueJson === 'string');
    try { return typeOp ? JSON.parse(typeOp.valueJson!) ?? undefined : undefined; } catch { return undefined; }
  };
  const push = (path: string, value: unknown) => {
    if (path === 'rates.netMeteringRegime' && ctx.hidden?.netMeteringRegime) { fail(path, HIDDEN_REGIME_MESSAGE); return; }
    edits.push({ path, value });
  };
  const parseJson = (at: string, raw: string | undefined, path?: string): { ok: true; value: unknown } | { ok: false } => {
    if (typeof raw !== 'string') { fail(`${at}.valueJson`, 'Falta valueJson: el valor en JSON (p. ej. 95, true, "Santiago" o doce números).'); return { ok: false }; }
    try {
      const value = JSON.parse(raw);
      // `null` borra el dato (si el campo lo admite): el registro lo trata como `undefined`.
      return { ok: true, value: value === null ? undefined : value };
    } catch {
      // Un campo de texto con el texto sin comillas (WeCo 12.0 kWh): es ese texto, no un error.
      if (path && findProjectField(path)?.type === 'string' && raw.trim()) return { ok: true, value: raw.trim() };
      fail(`${at}.valueJson`, `valueJson no es JSON válido: ${raw.slice(0, 40)}.`);
      return { ok: false };
    }
  };
  const catalogItem = (at: string, id: string | undefined, kind: EquipmentKind): SolarEquipmentItem | undefined => {
    if (!id) { fail(`${at}.catalogItemId`, `Falta catalogItemId: el id del ${NOUN[kind]} en el catálogo (search_equipment).`); return undefined; }
    if (catalog.length === 0) { fail(`${at}.catalogItemId`, 'El catálogo de equipos no está cargado: no se puede elegir un modelo por su id.'); return undefined; }
    const item = catalog.find((entry) => entry.id === id);
    if (!item) { fail(`${at}.catalogItemId`, `«${id}» no es un equipo del catálogo.`); return undefined; }
    if (item.type !== kind) { fail(`${at}.catalogItemId`, `${item.displayName} no es un ${NOUN[kind]}: elige un equipo del tipo correcto.`); return undefined; }
    return item;
  };
  const groupsOf = (kind: EquipmentKind) => (specs[LIST_KEY[kind]] ?? []) as { count?: number }[];
  // Listas de equipos que una operación de equipos ya tocó en este lote. Un `set` posterior sobre esa lista (p. ej. el costo de
  // la hoja del usuario tras elegir el modelo) se escribe en la copia de trabajo, dentro de la misma lista: la transacción no
  // admite la lista y uno de sus campos a la vez («se pisan»), y la lista sola lo perdería.
  const touchedLists = new Set<string>();
  // Y las que alguna operación de equipos del lote va a tocar, antes o después: un `set` sobre ellas también va a la copia.
  const KIND_LIST = { panel: 'panels', inverter: 'inverters', battery: 'batteries' } as const;
  const listsWithEquipmentOps = new Set<string>(ops.flatMap((op) =>
    op?.op === 'set_storage' && op.enabled ? ['batteries']
      : (op?.op === 'adjust' && op.what === 'panels') || (op?.op === 'set_coverage' && op.resizePanels) ? ['panels']
      : (op?.op === 'select_equipment' || op?.op === 'add_equipment' || op?.op === 'remove_equipment') && op.equipment && op.equipment in KIND_LIST ? [KIND_LIST[op.equipment as keyof typeof KIND_LIST]]
        : []));
  // Valores de trabajo de los cambios relativos (`adjust`): cada paso parte de lo que dejó el anterior del mismo lote.
  let marginPct = marginPctFromMultiplier(baseSpecs.saleMarginMultiplier);
  let coveragePct = resolveAssumption('targetCoveragePct', project.rates?.targetCoveragePct);
  let coverageAsked = false;
  let resizeAt: string | undefined;
  let panelsGiven = false;
  /** Escribe el valor calculado en lugar del que otra operación anterior del lote dejó en esa ruta. */
  const overwrite = (path: string, value: unknown) => {
    for (let n = edits.length - 1; n >= 0; n--) if (edits[n].path === path) edits.splice(n, 1);
    push(path, value);
  };
  const touch = (kind: EquipmentKind) => touchedLists.add(LIST_KEY[kind]);
  const setCount = (kind: EquipmentKind, index: number, count: number) => {
    specs = editEquipment(specs, kind, { type: 'update', index, patch: { count } as never });
    touch(kind);
    // Una cantidad de paneles explícita manda sobre el dimensionado automático (como elegir paneles en el dock).
    if (kind === 'panel') { specs = { ...specs, autoCalculatePanels: false }; panelsGiven = true; }
  };
  // Los avisos de precio se evalúan con el lote entero: un `set` posterior del costo (el de la hoja) los retira.
  const selected: { kind: EquipmentKind; index: number; item: SolarEquipmentItem }[] = [];
  let unpricedBatteryReason: string | undefined;
  const select = (kind: EquipmentKind, index: number, item: SolarEquipmentItem) => {
    specs = { ...specs, ...groupSelectPatch(kind, specs, index, item, ctx.genericPriceFor?.(item.id)) } as SystemSpecs;
    touch(kind);
    if (kind === 'battery') specs = { ...specs, hasBattery: true };
    selected.push({ kind, index, item });
  };
  const intent = (value: ProjectIntent) => projectIntentEdits(project, value, ctx).forEach((edit) => push(edit.path, edit.value));
  // Consumo de trabajo: «ponle baterías» dimensiona con el consumo del propio lote, en cualquier orden (se calcula al final).
  let consumption: number[] = project.monthlyConsumption;
  let estimated = isConsumptionEstimated(project);
  let estimateAdjusted = false;
  const takeConsumption = (value: unknown) => {
    if (Array.isArray(value) && value.length === 12 && value.every((n) => typeof n === 'number' && Number.isFinite(n))) { consumption = value as number[]; estimated = false; }
  };
  let autoBatteryCount = false;
  // Contradicciones de baterías en el mismo lote: el índice de la operación que las incluye o las quita.
  let storage: { index: number; enabled: boolean } | undefined;
  let batteryAdded: number | undefined;
  const contradiction = (at: string, other: number) => fail(at, `${at} contradice ops[${other}]: indica solo una de las dos.`);
  // Tarifa pedida: se valida al final contra la matriz, con la distribuidora resultante del lote.
  let tariffAsk: { at: string; code: unknown } | undefined;
  let distributorAsk: unknown;
  const addsBattery = (op: ProposalOperation) =>
    ((op.op === 'select_equipment' || op.op === 'add_equipment') && op.equipment === 'battery') ||
    (op.op === 'set' && typeof op.path === 'string' && (op.path.startsWith('specs.batteries') || (op.path === 'specs.hasBattery' && op.valueJson?.trim() === 'true')));

  /** Cambio relativo: lo calcula la app desde el valor actual. Un resultado imposible se rechaza; nunca se recorta. */
  const adjust = (op: ProposalOperation, at: string) => {
    if (!op.what) { fail(`${at}.what`, 'Falta what: consumption, margin, panels o coverage.'); return; }
    const points = op.what === 'margin' || op.what === 'coverage';
    if (points && op.deltaPct !== undefined) { fail(`${at}.deltaPct`, 'El margen y la cobertura cambian en puntos: usa delta (p. ej. 5 sube de 30 % a 35 %).'); return; }
    if ((typeof op.delta === 'number') === (typeof op.deltaPct === 'number')) { fail(at, 'Indica delta (en kWh al mes, puntos o paneles) o deltaPct (%), uno de los dos, con su signo.'); return; }
    const next = (value: number) => Math.round((op.delta !== undefined ? value + op.delta : value * (1 + op.deltaPct! / 100)) * 100) / 100;
    if (op.what === 'consumption') {
      const months = consumption.map(next);
      const lowest = Math.min(...consumption);
      if (months.some((v) => v < 0) || !months.some((v) => v > 0)) {
        fail(at, `El consumo quedaría en cero o negativo: hoy el mes más bajo tiene ${es(lowest)} kWh. Pregunta cuánto consume.`);
        return;
      }
      if (estimated && !estimateAdjusted) warnings.push(`El cambio partió del consumo estimado de fábrica (${es(consumption[0])} kWh/mes), que no es un dato del cliente: confírmalo.`);
      estimateAdjusted = estimated;
      consumption = months;
      overwrite('monthlyConsumption', months);
    } else if (op.what === 'margin') {
      const pct = next(marginPct);
      if (pct < 0) { fail(at, `El margen quedaría negativo: hoy es ${es(marginPct)} %.`); return; }
      marginPct = pct;
      projectIntentEdits(project, { kind: 'marginPct', pct }, ctx).forEach((edit) => overwrite(edit.path, edit.value));
    } else if (op.what === 'coverage') {
      const pct = next(coveragePct);
      if (pct <= 0) { fail(at, `La cobertura objetivo quedaría en cero o negativa: hoy es ${es(coveragePct)} %.`); return; }
      coveragePct = pct;
      coverageAsked = true;
      overwrite('rates.targetCoveragePct', pct);
    } else {
      const index = op.index ?? 0;
      const current = groupsOf('panel')[index]?.count;
      if (current === undefined) { fail(`${at}.index`, `No existe el grupo #${index + 1} de panel.`); return; }
      const count = Math.round(next(current));
      if (count < 1) { fail(at, `No quedaría ningún panel: hoy hay ${current} paneles.`); return; }
      setCount('panel', index, count);
    }
  };

  ops.forEach((op, i) => {
    const at = `ops[${i}]`;
    const kind: EquipmentKind | undefined = op.equipment;
    const noun = kind ? NOUN[kind] : '';
    const needKind = () => { if (!kind) fail(`${at}.equipment`, 'Falta equipment: panel, inverter o battery.'); return !!kind; };
    if (addsBattery(op)) {
      if (storage && !storage.enabled) { contradiction(at, storage.index); return; }
      batteryAdded ??= i;
    }
    // La moneda solo la entienden las operaciones con un monto: en otra, no hay nada que convertir.
    if (op.currency !== undefined && !['set', 'upsert_item', 'upsert_discount', 'set_net_metering'].includes(op.op)) {
      if (!isOperationCurrency(op.currency)) { fail(`${at}.currency`, 'currency debe ser "DOP" o "USD".'); return; }
      if (op.currency !== 'USD') { fail(`${at}.currency`, `currency no aplica a ${op.op}: no lleva un monto. Quita currency.`); return; }
    }
    switch (op.op) {
      case 'set': {
        if (typeof op.path !== 'string' || !op.path) { fail(`${at}.path`, 'Falta path: la ruta del registro (get_proposal_state con includeEditablePaths).'); return; }
        if (DIRECT_PRICING_PATHS.has(op.path)) { fail(`${at}.path`, DIRECT_PRICING_MESSAGE); return; }
        const parsed = parseJson(at, op.valueJson, op.path);
        if (!parsed.ok) return;
        let value = parsed.value;
        if (op.currency !== undefined) {
          const converted = valueInFieldCurrency(op.path, value, op.currency, rate(), { project: { ...project, specs }, discountType: batchDiscountType });
          if (!converted.ok) { fail(`${at}.currency`, converted.message); return; }
          value = converted.value;
          warnings.push(...converted.notes);
          convertedPaths.push(...converted.converted);
        }
        // Una lista completa de extras sin «hideInQuotation» no vuelve visible lo que estaba oculto (como propose_project_update).
        if (op.path === 'financials.customItems' && Array.isArray(value)) value = preserveHiddenInQuotation(value as CustomQuotationItem[], project.financials?.customItems);
        if (op.path === 'monthlyConsumption') takeConsumption(value);
        if (op.path === 'rates.targetCoveragePct' && typeof value === 'number') { coverageAsked = true; coveragePct = value; }
        if (op.path === 'specs.saleMarginMultiplier' && typeof value === 'number') marginPct = marginPctFromMultiplier(value);
        if (/^specs\.panels(\[\d+\]\.count)?$/.test(op.path)) panelsGiven = true;
        if (op.path === 'rates.tariffCode') tariffAsk = { at: `${at}.valueJson`, code: value };
        if (op.path === 'rates.distributor') distributorAsk = value;
        const target = /^specs\.(panels|inverters|batteries)(?:\[(\d+)\]\.(\w+))?$/.exec(op.path);
        if (target && (touchedLists.has(target[1]) || listsWithEquipmentOps.has(target[1]))) {
          const kindOf = { panels: 'panel', inverters: 'inverter', batteries: 'battery' } as const;
          const listKind = kindOf[target[1] as keyof typeof kindOf];
          touchedLists.add(target[1]);
          if (!target[2]) { specs = { ...specs, [target[1]]: completeGroups(listKind, value, groupsOf(listKind), `${ctx.now}-${i}`) } as SystemSpecs; return; }
          const index = Number(target[2]);
          if (!groupsOf(listKind)[index]) { fail(`${at}.path`, `No existe el grupo #${index + 1} de ${NOUN[listKind]}.`); return; }
          const field = target[3];
          const group = groupsOf(listKind)[index] as Parameters<typeof detachedCatalogIdentity>[1];
          // Un costo escrito a mano, como teclearlo en la fila: marcado `manual`, sin la copia del genérico ni el modo automático.
          // Soltar el catálogo (null) o escribir el modelo a mano: como en el dock, el grupo deja de ser el del catálogo.
          const patch = field === 'unitPriceUSD' && typeof value === 'number'
            ? { unitPriceUSD: value, priceSource: 'manual', genericPriceInfo: undefined, selectedSupplierInfo: undefined }
            : field === 'catalogItemId' && value === undefined
              ? { catalogItemId: undefined, manualModel: true, genericPriceInfo: undefined, selectedSupplierInfo: undefined }
              : field === 'brandModel' && typeof value === 'string'
                ? { brandModel: value, ...detachedCatalogIdentity(listKind, group, value, catalog, catalog.length > 0) }
                : { [field]: value };
          if (field === 'catalogItemId' && value !== undefined) { fail(`${at}.path`, `Para elegir un ${NOUN[listKind]} del catálogo usa select_equipment; catalogItemId solo admite null (soltar el catálogo).`); return; }
          specs = editEquipment(specs, listKind, { type: 'update', index, patch: patch as never });
          if (field === 'unitPriceUSD') push('specs.autoSupplierPricing', false);
          if (field === 'count' && listKind === 'panel') specs = { ...specs, autoCalculatePanels: false };
          return;
        }
        const whole = /^specs\.(panels|inverters|batteries)$/.exec(op.path);
        if (whole) {
          const listKind = ({ panels: 'panel', inverters: 'inverter', batteries: 'battery' } as const)[whole[1] as 'panels' | 'inverters' | 'batteries'];
          value = completeGroups(listKind, value, groupsOf(listKind), `${ctx.now}-${i}`);
        }
        push(op.path, value);
        return;
      }
      case 'select_equipment': {
        if (!needKind()) return;
        const index = op.index ?? 0;
        // Solo filas que existen (o la primera de una lista vacía): una fila nueva es add_equipment.
        if (index >= Math.max(1, groupsOf(kind!).length)) { fail(`${at}.index`, `No existe el grupo #${index + 1} de ${noun}: usa add_equipment para añadir uno.`); return; }
        const item = catalogItem(at, op.catalogItemId, kind!);
        if (!item) return;
        select(kind!, index, item);
        if (op.count !== undefined) setCount(kind!, index, op.count);
        return;
      }
      case 'add_equipment': {
        if (!needKind()) return;
        const item = op.catalogItemId ? catalogItem(at, op.catalogItemId, kind!) : undefined;
        if (op.catalogItemId && !item) return;
        specs = { ...specs, ...groupAddPatch(kind!, specs, catalog, ctx.now + i, ctx.genericPriceFor) } as SystemSpecs;
        touch(kind!);
        const index = groupsOf(kind!).length - 1;
        if (item) select(kind!, index, item);
        if (op.count !== undefined) setCount(kind!, index, op.count);
        return;
      }
      case 'remove_equipment': {
        if (!needKind()) return;
        const index = op.index;
        if (index === undefined) { fail(`${at}.index`, 'Falta index: el número de fila (0 es la primera).'); return; }
        if (!groupsOf(kind!)[index]) { fail(`${at}.index`, `No existe el grupo #${index + 1} de ${noun}.`); return; }
        const removed = { ...specs, ...groupRemovePatch(kind!, specs, index) } as SystemSpecs;
        // Las reglas del dock no quitan la última fila: se dice, nunca «ya estaba así».
        if (same(removed[LIST_KEY[kind!]], specs[LIST_KEY[kind!]])) {
          const hint = kind === 'battery' ? 'quita las baterías con set_storage (enabled false) o cámbiala con select_equipment' : 'cámbialo con select_equipment';
          fail(`${at}.index`, groupsOf(kind!).length <= 1 ? `No se puede quitar el único ${noun}: ${hint}.` : `No se pudo quitar el grupo #${index + 1} de ${noun}.`);
          return;
        }
        specs = removed;
        touch(kind!);
        return;
      }
      case 'set_storage': {
        if (typeof op.enabled !== 'boolean') { fail(`${at}.enabled`, 'Falta enabled: true incluye las baterías, false las quita.'); return; }
        if (storage && storage.enabled !== op.enabled) { contradiction(at, storage.index); return; }
        if (!op.enabled && batteryAdded !== undefined) { contradiction(at, batteryAdded); return; }
        storage ??= { index: i, enabled: op.enabled };
        if (!op.enabled) { specs = { ...specs, hasBattery: false }; return; }
        const choice = storageChoice(specs, ctx, op.catalogItemId);
        if (choice.error) { fail(`${at}.catalogItemId`, choice.error); return; }
        if (choice.item) {
          select('battery', 0, choice.item);
          if (op.count !== undefined) setCount('battery', 0, op.count);
          else autoBatteryCount = true;
        } else {
          if (!(specs.batteries ?? []).length) { fail(`${at}`, `${choice.reason}: no hay una batería que incluir. Añade una con add_equipment (equipment battery).`); return; }
          unpricedBatteryReason = choice.reason;
          if (op.count !== undefined) setCount('battery', 0, op.count);
        }
        specs = { ...specs, hasBattery: true };
        return;
      }
      case 'set_tariff':
        if (op.distributor === undefined && op.tariffCode === undefined) { fail(at, 'Indica distributor, tariffCode o ambos.'); return; }
        if (op.distributor !== undefined) { distributorAsk = op.distributor; push('rates.distributor', op.distributor); }
        if (op.tariffCode !== undefined) { tariffAsk = { at: `${at}.tariffCode`, code: op.tariffCode }; push('rates.tariffCode', op.tariffCode); }
        return;
      case 'set_net_metering':
        if (op.regime === undefined && op.gridUseChargeDOPPerKWh === undefined) { fail(at, 'Indica regime, gridUseChargeDOPPerKWh o ambos.'); return; }
        if (op.regime !== undefined && !(NET_METERING_REGIMES as readonly string[]).includes(op.regime)) { fail(`${at}.regime`, `Régimen desconocido: ${NET_METERING_REGIMES.join(' o ')}.`); return; }
        if (op.regime !== undefined) push('rates.netMeteringRegime', op.regime);
        if (op.gridUseChargeDOPPerKWh !== undefined) {
          // El cargo va en RD$: con `USD` se rechaza con el monto en pesos ya calculado, como en `set`.
          const charge = op.currency === undefined ? undefined : valueInFieldCurrency('rates.gridUseChargeDOPPerKWh', op.gridUseChargeDOPPerKWh, op.currency, rate());
          if (charge && !charge.ok) { fail(`${at}.currency`, charge.message); return; }
          push('rates.gridUseChargeDOPPerKWh', op.gridUseChargeDOPPerKWh);
        }
        return;
      case 'set_radiation': {
        if (op.solarSourceMode === undefined && op.province === undefined && op.coordinates === undefined && op.valueJson === undefined) {
          fail(at, 'Indica province, coordinates (con solarSourceMode gps), solarSourceMode o doce HSP en valueJson.');
          return;
        }
        if (op.solarSourceMode !== undefined) push('client.solarSourceMode', op.solarSourceMode);
        if (op.province !== undefined) push('client.province', op.province);
        if (op.coordinates !== undefined) push('client.coordinates', op.coordinates);
        if (op.valueJson !== undefined) { const parsed = parseJson(at, op.valueJson); if (parsed.ok) push('client.customMonthlyHSP', parsed.value); }
        return;
      }
      case 'set_consumption': {
        if (op.averageMonthlyKWh !== undefined) {
          const months = Array(12).fill(op.averageMonthlyKWh);
          takeConsumption(months);
          push('monthlyConsumption', months);
          return;
        }
        if (op.valueJson === undefined) { fail(at, 'Indica averageMonthlyKWh o los doce consumos en valueJson.'); return; }
        const parsed = parseJson(at, op.valueJson);
        if (parsed.ok) { takeConsumption(parsed.value); push('monthlyConsumption', parsed.value); }
        return;
      }
      case 'set_margin_pct':
        if (typeof op.pct !== 'number') { fail(`${at}.pct`, 'Falta pct: el margen en %, p. ej. 35.'); return; }
        marginPct = op.pct;
        intent({ kind: 'marginPct', pct: op.pct });
        return;
      case 'set_coverage':
        if (typeof op.pct !== 'number') { fail(`${at}.pct`, 'Falta pct: la cobertura objetivo en %, p. ej. 90.'); return; }
        coverageAsked = true;
        coveragePct = op.pct;
        if (op.resizePanels) resizeAt = at;
        push('rates.targetCoveragePct', op.pct);
        return;
      case 'adjust': adjust(op, at); return;
      case 'apply_official_tariff': intent({ kind: 'applyOfficialTariff' }); return;
      case 'best_supplier': intent({ kind: 'bestSupplier' }); return;
      case 'upsert_item': {
        items ??= structuredClone(project.financials?.customItems ?? []);
        const existing = op.id ? items.find((item) => item.id === op.id) : undefined;
        if (op.id && !existing) { fail(`${at}.id`, `No existe el ítem «${op.id}»: omite id para añadir uno nuevo.`); return; }
        if (op.currency !== undefined && !isOperationCurrency(op.currency)) { fail(`${at}.currency`, 'currency debe ser "DOP" o "USD".'); return; }
        // El precio dictado en pesos: lo convierte la app (los extras se guardan en US$), como precio unitario (4 decimales).
        let unitPriceUSD = op.unitPriceUSD;
        const itemId = existing?.id ?? `item_${ctx.now}_${i}`;
        if (op.currency === 'DOP' && typeof unitPriceUSD === 'number' && Number.isFinite(unitPriceUSD)) {
          const converted = dopToUsd(unitPriceUSD, rate(), 'US$', true);
          unitPriceUSD = converted.amountUSD;
          warnings.push(`«${op.description ?? existing?.description ?? ''}»: ${converted.account}.`);
          convertedItems.add(itemId);
        }
        const patch: Partial<CustomQuotationItem> = {
          ...(op.description !== undefined ? { description: op.description } : {}),
          ...(op.quantity !== undefined ? { quantity: op.quantity } : {}),
          ...(op.unit !== undefined ? { unit: op.unit } : {}),
          ...(unitPriceUSD !== undefined ? { unitPriceUSD } : {}),
          ...(op.exonerateITBIS !== undefined ? { exonerateITBIS: op.exonerateITBIS, applyITBIS: op.exonerateITBIS } : {}),
          ...(op.applyMargin !== undefined ? { applyMargin: op.applyMargin } : {}),
          ...(op.hideInQuotation !== undefined ? { hideInQuotation: op.hideInQuotation } : {}),
        };
        if (existing) { Object.assign(existing, patch); return; }
        if (!op.description) { fail(`${at}.description`, 'Un ítem nuevo necesita description.'); return; }
        // Nunca un precio inventado: el ítem nuevo trae el suyo.
        if (op.unitPriceUSD === undefined) { fail(`${at}.unitPriceUSD`, 'Un ítem nuevo necesita unitPriceUSD: pregúntalo, no lo inventes.'); return; }
        // Como el «+» del dock: 1 UD, ITBIS exonerado y con margen, salvo lo indicado.
        items.push({ id: itemId, quantity: 1, unit: 'UD', exonerateITBIS: true, applyITBIS: true, applyMargin: true, ...patch } as CustomQuotationItem);
        // El valor por defecto no se nota en el precio hasta que descuadra con la hoja: se dice cómo quedó.
        if (op.exonerateITBIS === undefined) warnings.push(`«${op.description}» quedó exento de ITBIS (valor por defecto); si lo lleva, envía exonerateITBIS false.`);
        return;
      }
      case 'remove_item': {
        items ??= structuredClone(project.financials?.customItems ?? []);
        if (!op.id || !items.some((item) => item.id === op.id)) { fail(`${at}.id`, `No existe el ítem «${op.id ?? ''}» (los ids salen de get_proposal_state).`); return; }
        items = items.filter((item) => item.id !== op.id);
        return;
      }
      case 'upsert_discount': {
        discounts ??= structuredClone(project.financials?.customDiscounts ?? []);
        const existing = op.id ? discounts.find((d) => d.id === op.id) : undefined;
        if (op.id && !existing) { fail(`${at}.id`, `No existe el descuento «${op.id}»: omite id para añadir uno nuevo.`); return; }
        if (op.currency !== undefined && !isOperationCurrency(op.currency)) { fail(`${at}.currency`, 'currency debe ser "DOP" o "USD".'); return; }
        // Un monto fijo dictado en pesos lo convierte la app. El tipo: el que trae la operación, si no el guardado; uno nuevo
        // sin tipo es de monto fijo. Un porcentaje no es dinero: se dice, nunca se guarda como si lo fuera.
        let value = op.value;
        const discountId = existing?.id ?? `disc_${ctx.now}_${i}`;
        if (op.currency === 'DOP' && typeof value === 'number' && Number.isFinite(value)) {
          if ((op.discountType ?? existing?.type ?? 'fixed') === 'percentage') { fail(`${at}.currency`, percentageDiscountMessage(op.description ?? existing?.description)); return; }
          const converted = dopToUsd(value, rate(), 'US$');
          value = converted.amountUSD;
          warnings.push(`«${op.description ?? existing?.description ?? ''}»: ${converted.account}.`);
          convertedDiscounts.add(discountId);
        }
        const patch: Partial<CustomQuotationDiscount> = {
          ...(op.description !== undefined ? { description: op.description } : {}),
          ...(op.discountType !== undefined ? { type: op.discountType } : {}),
          ...(value !== undefined ? { value } : {}),
          ...(op.target !== undefined ? { target: op.target } : {}),
        };
        if (existing) { Object.assign(existing, patch); return; }
        if (!op.description) { fail(`${at}.description`, 'Un descuento nuevo necesita description (el motivo).'); return; }
        if (op.value === undefined) { fail(`${at}.value`, 'Un descuento nuevo necesita value (USD o %).'); return; }
        discounts.push({ id: discountId, type: 'fixed', target: 'general', ...patch } as CustomQuotationDiscount);
        return;
      }
      case 'remove_discount': {
        discounts ??= structuredClone(project.financials?.customDiscounts ?? []);
        if (!op.id || !discounts.some((d) => d.id === op.id)) { fail(`${at}.id`, `No existe el descuento «${op.id ?? ''}» (los ids salen de get_proposal_state).`); return; }
        discounts = discounts.filter((d) => d.id !== op.id);
        return;
      }
      default:
        fail(`${at}.op`, `Operación desconocida «${String((op as { op?: unknown }).op)}»: usa una de ${PROPOSAL_OPERATIONS.join(', ')}.`);
    }
  });

  // El banco de «ponle baterías», con el consumo final del lote y la batería final del grupo principal.
  const bank = (specs.batteries ?? [])[0];
  if (autoBatteryCount && bank) {
    const unit = { capacityKWh: bank.capacityKWh, dodPct: bank.dodPct, efficiencyPct: bank.efficiencyPct };
    setCount('battery', 0, Math.max(1, recommendBatteryCount({ unit, monthlyConsumption: consumption }).count));
  }
  if (tariffAsk) {
    const message = tariffCodeError(ctx.tariffMatrix, distributorAsk ?? project.rates.distributor, tariffAsk.code);
    if (message) fail(tariffAsk.at, message);
  }

  // Avisos de precio con el estado final del lote: la fila sigue siendo ese equipo y su precio no lo escribió el lote a mano.
  for (const { kind, index, item } of selected) {
    const group = groupsOf(kind)[index] as { catalogItemId?: string; priceSource?: string } | undefined;
    if (!group || group.catalogItemId !== item.id || group.priceSource === 'manual') continue;
    const warning = priceWarning(item, ctx.genericPriceFor);
    if (warning && !warnings.includes(warning)) warnings.push(warning);
  }
  if (unpricedBatteryReason && !priced((specs.batteries ?? [])[0])) warnings.push(`${unpricedBatteryReason}: se incluye la batería actual sin precio; la propuesta queda incompleta hasta indicar su costo.`);

  // Las listas de equipos y los parámetros del sistema que cambiaron, una vez y enteros: lo que escribiría el dock.
  for (const kind of ['panel', 'inverter', 'battery'] as const) {
    const list = LIST_KEY[kind];
    if (!same(specs[list], baseSpecs[list])) edits.push({ path: `specs.${list}`, value: specs[list] });
  }
  for (const key of SYSTEM_KEYS) if (!same(specs[key], baseSpecs[key])) edits.push({ path: `specs.${key}`, value: specs[key] });
  if (items && !same(items, project.financials?.customItems ?? [])) edits.push({ path: 'financials.customItems', value: items });
  if (discounts && !same(discounts, project.financials?.customDiscounts ?? [])) edits.push({ path: 'financials.customDiscounts', value: discounts });

  // «Ajusta los paneles para cubrir 90»: la cantidad del dimensionado con el consumo, la provincia y el panel que deja el lote.
  // Solo paneles, como el cálculo automático del dock; si el inversor se queda corto, se dice.
  if (resizeAt && panelsGiven) fail(resizeAt, 'resizePanels contradice la cantidad de paneles del mismo lote: indica solo una de las dos.');
  if (resizeAt && !errors.length) {
    const trial = applyProjectEdits(project, edits, ctx, { validation: 'strict' });
    const sized = trial.ok ? proposeSystemSizing(trial.project, ctx, { coveragePct, includeBatteries: false }) : undefined;
    if (sized && !sized.ok) errors.push(...sized.errors);
    if (trial.ok && sized?.ok) {
      const { panels, inverters } = sized.sizing;
      if (trial.project.specs.panels?.[0]?.count !== panels.count) {
        const list = editEquipment(specs, 'panel', { type: 'update', index: 0, patch: { count: panels.count } }).panels;
        const written = edits.findIndex((edit) => edit.path === 'specs.panels');
        if (written >= 0) edits.splice(written, 1);
        edits.push({ path: 'specs.panels', value: list });
      }
      const total = (trial.project.specs.panels ?? []).reduce((sum, group, i) => sum + (i ? group.count ?? 0 : panels.count), 0);
      if (inverters.count > inverters.currentCount) warnings.push(`El inversor queda corto para ${total} paneles: harían falta ${inverters.count} (hay ${inverters.currentCount}). El inversor no se cambió.`);
    }
  }

  if (errors.length) return { ok: false, errors, warnings };
  (items ?? []).forEach((item, index) => { if (convertedItems.has(item.id)) convertedPaths.push(`financials.customItems[${index}].unitPriceUSD`); });
  (discounts ?? []).forEach((discount, index) => { if (convertedDiscounts.has(discount.id)) convertedPaths.push(`financials.customDiscounts[${index}].value`); });
  return { ok: true, edits, warnings, ...(convertedPaths.length ? { convertedPaths } : {}), ...(coverageAsked ? { coverage: { panelsGiven } } : {}), ...(estimated && estimateAdjusted ? { consumptionStillEstimated: true } : {}) };
}

// ── size_system ─────────────────────────────────────────────────────────────────────────────

export interface SystemSizingProposal {
  panels: { count: number; currentCount: number; capacityKWp: number; targetAnnualKWh: number; designAnnualKWh: number; basis: string };
  inverters: { count: number; currentCount: number; acKW: number; dcAcRatio: number; targetRatio: number };
  batteries: { count: number; currentCount: number; requiredKWh: number; usableKWh: number; rule: string; model: string; catalogItemId?: string; priceLabel?: string } | null;
  assumptions: SizingAssumptionUsed[];
  /** Operaciones de `edit_proposal` que aplican este dimensionado tal cual. */
  ops: ProposalOperation[];
  warnings: string[];
}

/** Paneles, inversor y baterías para la propuesta, SIN escribir nada. Ver `sizing.ts` para los supuestos. */
export function proposeSystemSizing(
  project: ProjectSimulation, ctx: IntentContext, options: { coveragePct?: number; includeBatteries?: boolean; batteryCatalogItemId?: string } = {},
): { ok: true; sizing: SystemSizingProposal } | { ok: false; errors: ProjectEditError[] } {
  const specs = migrateLegacySpecs(project.specs);
  const panels = specs.panels ?? [];
  const inverters = specs.inverters ?? [];
  const panel = panels[0];
  const inverter = inverters[0];
  if (!panel || !positive(panel.powerW)) return { ok: false, errors: [{ path: 'specs.panels', message: 'Falta un panel con potencia: elige uno del catálogo (select_equipment) antes de dimensionar.' }] };
  if (!inverter || !positive(inverter.powerKW)) return { ok: false, errors: [{ path: 'specs.inverters', message: 'Falta un inversor con potencia: elige uno del catálogo (select_equipment) antes de dimensionar.' }] };
  const warnings: string[] = [];
  const coveragePct = options.coveragePct ?? resolveAssumption('targetCoveragePct', project.rates?.targetCoveragePct);
  const panelSizing = recommendPanelCount({
    province: project.client.province, monthlyConsumption: project.monthlyConsumption, panelPowerW: panel.powerW, coveragePct,
    lossesPct: resolveSystemLossesPct(specs), customMonthlyHSP: project.client.customMonthlyHSP, basis: resolveSizingBasis(specs),
  });
  let panelCount = panelSizing.count;
  if (panels.length > 1) {
    // Con varios modelos, el primero completa lo que falta con los demás tal cual.
    panelCount = suggestedGroupPanelCount({
      targetAnnualKWh: panelSizing.targetAnnualKWh, annualSpecificYieldKWhPerKWp: panelSizing.annualSpecificYieldKWhPerKWp,
      groups: panels.map((g) => ({ powerW: g.powerW, count: g.count })), index: 0,
    });
    warnings.push('Hay varios modelos de panel: solo se dimensiona el primero, con los demás tal cual.');
  }
  panelCount = Math.max(1, panelCount);
  const dcKWp = panels.reduce((sum, g, i) => sum + g.powerW * (i === 0 ? panelCount : g.count) / 1000, 0);
  const inverterSizing = recommendInverterCount({ dcKWp, unitPowerKW: inverter.powerKW });
  if (inverters.length > 1) warnings.push('Hay varios modelos de inversor: solo se dimensiona el primero.');
  // Con una cobertura pedida, aplicar el dimensionado escribe también ese objetivo (antes quedaba el viejo con los paneles nuevos).
  const ops: ProposalOperation[] = [
    options.coveragePct !== undefined ? { op: 'set_coverage', pct: options.coveragePct, resizePanels: true } : { op: 'set', path: 'specs.panels[0].count', valueJson: String(panelCount) },
    { op: 'set', path: 'specs.inverters[0].count', valueJson: String(Math.max(1, inverterSizing.count)) },
  ];
  const assumptions = [...panelSizing.assumptions, ...inverterSizing.assumptions];
  let batteries: SystemSizingProposal['batteries'] = null;
  if (options.includeBatteries ?? !!specs.hasBattery) {
    const choice = storageChoice(specs, ctx, options.batteryCatalogItemId);
    if (choice.error) return { ok: false, errors: [{ path: 'batteryCatalogItemId', message: choice.error }] };
    const current = (specs.batteries ?? [])[0];
    const unit = choice.item
      ? { capacityKWh: choice.item.capacityKWh ?? 0, dodPct: choice.item.dodPct, efficiencyPct: choice.item.batteryEfficiencyPct }
      : current ? { capacityKWh: current.capacityKWh, dodPct: current.dodPct, efficiencyPct: current.efficiencyPct } : undefined;
    if (!unit) warnings.push(`${choice.reason}: no hay una batería que dimensionar.`);
    else {
      const bank = recommendBatteryCount({ unit, monthlyConsumption: project.monthlyConsumption });
      const count = Math.max(1, bank.count);
      batteries = {
        count, currentCount: current?.count ?? 0, requiredKWh: bank.requiredKWh, usableKWh: bank.usableKWh, rule: bank.rule,
        model: choice.item?.displayName ?? current?.brandModel ?? '', ...(choice.item ? { catalogItemId: choice.item.id, priceLabel: equipmentPrice(choice.item, ctx.genericPriceFor).label } : {}),
      };
      assumptions.push(...bank.assumptions);
      ops.push({ op: 'set_storage', enabled: true, count, ...(choice.item ? { catalogItemId: choice.item.id } : {}) });
    }
  }
  return {
    ok: true,
    sizing: {
      panels: { count: panelCount, currentCount: panel.count, capacityKWp: dcKWp, targetAnnualKWh: panelSizing.targetAnnualKWh, designAnnualKWh: panelSizing.designAnnualKWh, basis: panelSizing.basis },
      inverters: { count: Math.max(1, inverterSizing.count), currentCount: inverter.count, acKW: inverterSizing.acKW, dcAcRatio: inverterSizing.dcAcRatio, targetRatio: inverterSizing.targetRatio },
      batteries, assumptions, ops, warnings,
    },
  };
}
