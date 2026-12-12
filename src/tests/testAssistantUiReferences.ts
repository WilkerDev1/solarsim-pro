// Lo que el asistente dice o señala de la interfaz coincide con la interfaz de verdad (revisión tras la 2.18.0: precios en la
// tarjeta de cada equipo, «Equipos y precios» / «Margen y mano de obra», vistas previas del dock en el visor, Cotizaciones sin
// botón «Sincronizar»). Cuatro comprobaciones, contra el DOM que dibujan los componentes (no contra su código fuente, salvo el sitio de «Mejor proveedor»):
//  1. cada ancla del registro de campos se dibuja en la sección del dock que el registro dice (el resaltado en vivo señala
//     esa sección: `fieldAnchors.ts`, `dockHighlight.ts`);
//  2. un mensaje del asistente que manda al usuario a una sección del dock la nombra con su título actual;
//  3. instrucciones, declaraciones de herramientas y mensajes de navegación no nombran controles que ya no existen;
//  4. el guion de QA del asistente no manda a buscar en el dock cifras que hoy están en el visor.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { calculateProjectFinancialSummary } from '../engine/financeEngine';
import { DEFAULT_EQUIPMENT_CATALOG } from '../data/defaultEquipmentCatalog';
import type { SolarEquipmentItem } from '../types/equipment';
import { AGENT_TOOL_DEFINITIONS } from '../../shared/agentTools/definitions';
import { PROJECT_FIELDS, concretePath } from '../domain/projectFields';
import { DOCK_SECTION_KEYS, anchorForPath, sectionAnchorId, type DockSectionKey } from '../domain/fieldAnchors';
import { DIRECT_PRICING_PATHS, HIDDEN_REGIME_MESSAGE, operationsToEdits } from '../domain/proposalOperations';
import { appAssistantToolDefinitions } from '../features/agentTools/appAssistant/definitions';
import { buildSystemInstruction } from '../features/agentTools/appAssistant/instructions';
import { ASSISTANT_APP_VIEWS, VIEW_LABELS, resolveNavigation } from '../features/agentTools/appAssistant/navigation';
import { allSections, financialsBadge } from '../components/simulator/params/logic/dockSections';
import { ParameterDockPanel } from '../components/simulator/sidebar/ParameterDockPanel';
import { ClientParamsSection } from '../components/simulator/sidebar/ClientParamsSection';
import { RatesParamsSection } from '../components/simulator/sidebar/RatesParamsSection';
import { EquipmentParamsSection } from '../components/simulator/sidebar/EquipmentParamsSection';
import { PricingParamsSection } from '../components/simulator/sidebar/PricingParamsSection';
import { BestSupplierRow } from '../components/simulator/params/sections/pricing/groupPricing';
import { FinancialsParamsSection } from '../components/simulator/sidebar/FinancialsParamsSection';
import type { ProjectSimulation } from '../types';

const h = React.createElement;
const noop = () => undefined;
// `SelectField` usa useLayoutEffect: el aviso de React al renderizar en servidor no dice nada de esta prueba.
const consoleError = console.error;
console.error = (...args: unknown[]) => { if (!String(args[0]).includes('useLayoutEffect does nothing on the server')) consoleError(...args); };
const render = (node: React.ReactElement) => renderToStaticMarkup(node);

// ── Títulos actuales de las secciones del dock, leídos del panel dibujado ───────────────────────────────────────────────
const panel = render(h(ParameterDockPanel, {
  open: allSections(false), onToggle: noop, onToggleAll: noop, financialsBadge: financialsBadge(BENCHMARK_PROJECT.financials), renderBody: () => null,
}));
const TITLES = {} as Record<DockSectionKey, string>;
for (const key of DOCK_SECTION_KEYS) {
  const match = new RegExp(`data-dock-anchor="${sectionAnchorId(key)}"[\\s\\S]*?<span class="truncate">([^<]+)</span>`).exec(panel);
  assert.ok(match, `${key}: la sección se dibuja con su título`);
  TITLES[key] = match[1];
}
const titles = new Set(Object.values(TITLES));
assert.equal(titles.size, DOCK_SECTION_KEYS.length, 'cada sección tiene un título distinto');

// ── 1. Cada ancla se dibuja en la sección que dice el registro ──────────────────────────────────────────────────────────
type AnchorsBySection = Record<DockSectionKey, Set<string>>;
function drawnAnchors(project: ProjectSimulation): AnchorsBySection {
  const summary = calculateProjectFinancialSummary(project, 'legacy');
  const html: Record<DockSectionKey, string> = {
    client: render(h(ClientParamsSection, { project, projects: [project], isIdUnlocked: false, setIsIdUnlocked: noop, isFetchingSolar: false, solarApiStatus: null, onFetchSolarApi: noop, updateClient: noop })),
    rates: render(h(RatesParamsSection, { project, updateRates: noop, updateSpecs: noop, updateRatesAndSpecs: noop })),
    equipment: render(h(EquipmentParamsSection, { project, updateSpecs: noop })),
    costs: render(h(PricingParamsSection, { project, summary, updateSpecs: noop })),
    financials: render(h(FinancialsParamsSection, { project, updateFinancials: noop })),
  };
  const out = {} as AnchorsBySection;
  for (const key of DOCK_SECTION_KEYS) out[key] = new Set([...html[key].matchAll(/data-dock-anchor="([^"]+)"/g)].map((match) => match[1]));
  return out;
}
const base = structuredClone(BENCHMARK_PROJECT) as ProjectSimulation;
const withSpecs = (specs: Partial<ProjectSimulation['specs']>): ProjectSimulation => ({
  ...base,
  specs: { ...base.specs, hasBattery: true, ...specs },
  financials: {
    ...base.financials,
    customItems: [{ id: 'i1', description: 'Transporte', quantity: 1, unitPriceUSD: 100, exonerateITBIS: true }],
    customDiscounts: [{ id: 'd1', description: 'Cortesía', type: 'fixed', value: 50 }],
  },
});
// Matriz de costos en Catálogo y en Manual (los parámetros del panel solo existen en Manual) y precio Directo $/W.
const variants = [
  drawnAnchors(withSpecs({ pricingMode: 'cost_matrix', isDetailed: false })),
  drawnAnchors(withSpecs({ pricingMode: 'cost_matrix', isDetailed: true })),
  drawnAnchors(withSpecs({ pricingMode: 'direct_watt', isDetailed: false })),
];
const drawnIn = (section: DockSectionKey, target: string) => variants.some((variant) => variant[section].has(target));
const misplaced: string[] = [];
let checked = 0;
for (const def of PROJECT_FIELDS) {
  if (def.origin === 'derived') continue;
  const anchor = anchorForPath(concretePath(def.path));
  if (!anchor?.target || anchor.place.surface !== 'dock') continue;
  const own = anchor.place.section;
  const others = DOCK_SECTION_KEYS.filter((key) => key !== own && drawnIn(key, anchor.target!));
  if (others.length) misplaced.push(`${def.path}: ${anchor.target} se dibuja en ${others.join(', ')} y el registro dice ${own}`);
  if (drawnIn(own, anchor.target)) checked += 1;
}
assert.deepEqual(misplaced, [], `anclas que el resaltado señalaría en otra sección:\n${misplaced.join('\n')}`);
assert.ok(checked >= 40, `el recorrido encuentra las anclas dibujadas en su sección (${checked})`);

// Lo que movió la 2.18.0, por nombre: el precio va en la tarjeta de cada equipo, la batería se incluye desde su encabezado y
// «Mejor proveedor» está en «Equipos y precios»; tasa, mano de obra, margen y fijación de precio siguen en «Margen y mano de obra».
const place = (path: string) => { const anchor = anchorForPath(path)!; return [anchor.place, anchor.target] as const; };
for (const [path, target] of [
  ['specs.panels[0].unitPriceUSD', 'pd-cost-panel-0'], ['specs.inverters[0].unitPriceUSD', 'pd-cost-inverter-0'], ['specs.batteries[0].unitPriceUSD', 'pd-cost-battery-0'],
  ['specs.hasBattery', 'dock-battery-label'], ['specs.systemLosses', 'dock-equipment-losses'], ['specs.isDetailed', 'dock-equipment-mode'],
] as const) {
  assert.deepEqual(place(path), [{ surface: 'dock', section: 'equipment' }, target], `${path}: su ancla`);
  assert.ok(drawnIn('equipment', target), `${path}: ${target} se dibuja en «${TITLES.equipment}»`);
  assert.ok(!drawnIn('costs', target), `${path}: ${target} ya no está en «${TITLES.costs}»`);
}
for (const [path, target] of [
  ['specs.pricingMode', 'pd-pricing-mode'], ['specs.dopExchangeRate', 'pd-dop-rate'], ['specs.saleMarginMultiplier', 'pd-margin'],
  ['specs.installationUnitPriceUSD', 'pd-cost-installation'], ['specs.pricePerWattUSD', 'pd-price-w'],
] as const) {
  assert.deepEqual(place(path), [{ surface: 'dock', section: 'costs' }, target], `${path}: su ancla`);
  assert.ok(drawnIn('costs', target), `${path}: ${target} se dibuja en «${TITLES.costs}»`);
}
// «Mejor proveedor» no tiene id: el resaltado cae en su sección, que es donde está el botón. Solo se dibuja con ofertas y el
// render de servidor lee el catálogo inicial del store (sin ofertas): el botón se dibuja aparte y su sitio se lee del componente.
{
  const offered: SolarEquipmentItem = {
    ...DEFAULT_EQUIPMENT_CATALOG.find((item) => item.type === 'panel')!,
    supplierPrices: [{ id: 'oferta-1', supplierName: 'Proveedor sintético', priceUSD: 90, updatedAt: '2026-01-01' }] as SolarEquipmentItem['supplierPrices'],
  };
  const project = withSpecs({ pricingMode: 'cost_matrix', isDetailed: false });
  const button = render(h(BestSupplierRow, { specs: project.specs, selected: { panel: offered }, updateSpecs: noop }));
  const source = (file: string) => readFileSync(`src/components/simulator/sidebar/${file}`, 'utf8');
  const equipment = `${render(h(EquipmentParamsSection, { project, updateSpecs: noop }))}${source('EquipmentParamsSection.tsx').includes('<BestSupplierRow') ? button : ''}`;
  const costs = `${render(h(PricingParamsSection, { project, summary: calculateProjectFinancialSummary(project, 'legacy'), updateSpecs: noop }))}${source('PricingParamsSection.tsx').includes('<BestSupplierRow') ? button : ''}`;
  const best = anchorForPath('specs.autoSupplierPricing')!;
  assert.deepEqual([best.place, best.precision, best.target], [{ surface: 'dock', section: 'equipment' }, 'section', undefined]);
  assert.match(equipment, /Mejor proveedor/, '«Mejor proveedor» se dibuja en la sección de equipos');
  assert.doesNotMatch(costs, /Mejor proveedor/, '«Mejor proveedor» ya no está en la sección de margen');
  // Las vistas previas salieron del dock (hoy son los resúmenes al pie de las pestañas del visor).
  for (const preview of ['Total de venta', 'Factura mensual estimada', 'Venta /kWp']) assert.ok(!equipment.includes(preview) && !costs.includes(preview), `«${preview}» ya no se dibuja en el dock`);
}

// ── 2. Los mensajes que mandan al dock nombran la sección con su título actual ──────────────────────────────────────────
const quoted = (text: string) => [...text.matchAll(/«([^»]+)»/g)].map((match) => match[1]);
const context = { equipmentCatalog: DEFAULT_EQUIPMENT_CATALOG, now: 0 };
for (const path of DIRECT_PRICING_PATHS) {
  const translation = operationsToEdits(base, [{ op: 'set', path, valueJson: 'true' }], context);
  assert.equal(translation.ok, false, `${path}: el asistente no lo escribe`);
  const message = translation.ok ? '' : translation.errors.map((error) => error.message).join(' ');
  assert.match(message, /en el dock/, `${path}: el mensaje manda al dock`);
  const named = quoted(message);
  assert.ok(named.length > 0 && named.every((name) => titles.has(name)), `${path}: las secciones que nombra existen en el dock (${named.join(', ')}; hay ${[...titles].join(', ')})`);
  const anchor = anchorForPath(path);
  assert.ok(anchor && anchor.place.surface === 'dock', `${path}: tiene sitio en el dock`);
  if (anchor.place.surface === 'dock') assert.ok(named.includes(TITLES[anchor.place.section]), `${path}: el mensaje nombra «${TITLES[anchor.place.section]}», donde está su control`);
}
// Las notas de las anclas (el detalle del indicador «Cambió aquí»): si citan una sección del dock, es la del propio campo.
for (const def of PROJECT_FIELDS) {
  if (def.origin === 'derived') continue;
  const anchor = anchorForPath(concretePath(def.path));
  if (!anchor?.note || anchor.place.surface !== 'dock') continue;
  for (const name of quoted(anchor.note)) if (titles.has(name)) assert.equal(name, TITLES[anchor.place.section], `${def.path}: la nota cita la sección del campo`);
}
assert.ok(quoted(anchorForPath('specs.autoSupplierPricing')!.note ?? '').includes(TITLES.equipment), '«Mejor proveedor»: la nota dice en qué sección está');

// ── 3. Nada de lo que lee el modelo nombra controles que ya no existen ──────────────────────────────────────────────────
// Nombres retirados en la 2.18.0. «Equipamiento» y «Costos y margen» siguen siendo categorías de Ajustes: solo se rechazan
// como secciones del dock, que es como las citaba el asistente («dock (Costos)»).
const RETIRED: readonly [RegExp, string][] = [
  [/«Equipamiento»|«Costos y margen»|dock \((?:Costos|Equipamiento)\)|sección (?:de )?(?:Costos|Equipamiento)\b/i, 'secciones del dock con su nombre anterior'],
  [/«Sincronizar»|bot[oó]n (?:de )?sincronizar|pulsa(?:r)? sincronizar/i, 'el botón «Sincronizar» de Cotizaciones'],
  [/(?:franjas?|tiras?|vistas? previas?) (?:de cifras |de estad[ií]sticas )?del dock/i, 'las franjas de cifras del dock'],
];
// Las cifras siguen existiendo, pero en el visor: lo retirado es buscarlas en el dock (la misma frase nombra las dos cosas).
const DOCK_PREVIEW = /Factura mensual estimada|Total de venta|Venta ?\/ ?kWp|franjas de cifras|«—»/i;
const retiredIn = (text: string): string | undefined => {
  const found = RETIRED.find(([pattern]) => pattern.test(text));
  if (found) return found[1];
  return text.split(/[.;\n]/).some((sentence) => /\bdock\b/i.test(sentence) && DOCK_PREVIEW.test(sentence)) ? 'cifras que el dock ya no muestra (están en los resúmenes del visor)' : undefined;
};
assert.equal(retiredIn('hazlo en el dock (Costos).'), 'secciones del dock con su nombre anterior', 'la comprobación reconoce el aviso anterior a la 2.18.0');
assert.match(retiredIn('Mira el «Total de venta» en el dock.') ?? '', /dock ya no muestra/);
assert.equal(retiredIn('El «Total de venta» está al pie de Cotización y equipos. El margen se cambia en el dock.'), undefined, 'nombrar la cifra del visor no es un error');
const navigationState = { activeProjectId: null, isProposalVisible: () => false, isQuotationVisible: () => false, features: { quotations: false, clientsDirectory: false } };
const navigationMessages = [...ASSISTANT_APP_VIEWS, 'no-existe'].flatMap((view) => {
  const resolved = resolveNavigation({ view, settingsTab: 'no-existe' }, { ...navigationState, features: { quotations: view !== 'quotations-hub', clientsDirectory: view !== 'clients-hub' } });
  return resolved.ok ? [] : [resolved.message];
});
const modelFacing: readonly [string, string][] = [
  ['instrucciones del asistente de la app', buildSystemInstruction('app-assistant')],
  ['instrucciones de agentes externos (MCP)', buildSystemInstruction('mcp')],
  ...appAssistantToolDefinitions().map((tool): [string, string] => [`declaración de ${tool.name}`, JSON.stringify(tool)]),
  ...AGENT_TOOL_DEFINITIONS.map((tool): [string, string] => [`declaración compartida de ${tool.name}`, JSON.stringify(tool)]),
  ['mensajes de navegación', [...navigationMessages, ...Object.values(VIEW_LABELS)].join('\n')],
  ['aviso del régimen oculto', HIDDEN_REGIME_MESSAGE],
];
for (const [where, text] of modelFacing) assert.equal(retiredIn(text), undefined, `${where}: nombra algo que la interfaz ya no tiene`);

// ── 4. El guion de QA del asistente no busca en el dock lo que está en el visor ─────────────────────────────────────────
const guide = readFileSync('docs/QA_ASISTENTE.md', 'utf8');
guide.split('\n').forEach((line, index) => {
  assert.equal(retiredIn(line), undefined, `docs/QA_ASISTENTE.md:${index + 1} nombra algo que la interfaz ya no tiene`);
  // Una sección del dock citada por su nombre es una de las de hoy.
  if (/\bdock\b/.test(line)) for (const name of quoted(line)) if (/^(?:Equipos|Margen|Costos|Equipamiento)\b/.test(name)) assert.ok(titles.has(name), `docs/QA_ASISTENTE.md:${index + 1}: «${name}» no es una sección del dock`);
});

console.log(`PASS: referencias del asistente a la interfaz: ${checked} anclas en su sección, mensajes con los títulos actuales del dock (${[...titles].join(' · ')}) y sin controles retirados.`);
