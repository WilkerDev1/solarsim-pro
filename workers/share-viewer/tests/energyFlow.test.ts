import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { renderProposalPage } from '../src/template';
import { energyFlowScenarios, type EnergyFlowScenarioInput, type ModeScenario } from '../src/energyFlowScenarios';
import { ENERGY_FLOW_TOGGLE_SCRIPT } from '../src/energyFlow';
import { parseSharePayload, RequestValidationError } from '../src/validation';
import { BUILT_IN_APPLICATION_FEATURES, isBuiltInFeatureAvailable } from '../../../shared/applicationFeatures';
import { gridConnectionFields } from '../../../shared/gridConnection';
import { BENCHMARK_PROJECT } from '../../../src/engine/referenceCase';
import { calculateProjectFinancialSummary } from '../../../src/engine/financeEngine';
import { asJson, flowSection as section, inDays, sharePayload } from './fixtures';

/** Energy-flow diagram (on-grid, hybrid, zero export, off-grid) and the off-grid supply alternative. */

const pick = (input: EnergyFlowScenarioInput, mode: string): ModeScenario => {
  const found = energyFlowScenarios(input).find((s) => s.mode === mode);
  assert.ok(found, `mode ${mode} exists`);
  return found;
};
const active = (s: ModeScenario) => Object.entries(s.lines).filter(([, l]) => l?.active).map(([k]) => k).sort();
/** A stored link with only what the diagram reads. */
const flowLink = (overrides: { specs?: any; rates?: any; summary?: any } = {}, client = 'Cliente Flujo'): any => ({
  id: 'flow', createdAt: new Date().toISOString(), expiresAt: inDays(1), validityDays: 7,
  project: {
    id: 'p', client: { name: client, projectId: 'SP-1', quoteNumber: 'C-1', province: 'Santiago' },
    specs: { panelCount: 10, panelPowerW: 600, hasBattery: false, ...overrides.specs },
    rates: { distributor: 'EDENORTE', tariffCode: 'BTS1', ...overrides.rates },
    financials: {},
  },
  summary: { systemCapacityKWp: 6, annualConsumptionKWh: 9000, annualProductionKWh: 8900, energyCoveragePct: 99, grossInvestmentUSD: 10000, monthlyBreakdown: [], ...overrides.summary },
});
const battery = { hasBattery: true, batteries: [{ brandModel: 'LiFePO4', capacityKWh: 10, count: 1 }] };

test('escenarios conectados a red e híbridos', () => {
  // 6 kWp -> 4.5 kW at midday; 9,000 kWh/yr -> 1.03 kW average: day 1.23 kW, night 0.82 kW.
  const base: EnergyFlowScenarioInput = { hybrid: false, isZeroExport: false, systemCapacityKWp: 6, annualConsumptionKWh: 9000, totalBESSKWh: 0 };
  const hybridBase: EnergyFlowScenarioInput = { ...base, hybrid: true, totalBESSKWh: 10 };

  assert.deepEqual(energyFlowScenarios(base).map((s) => s.mode), ['day', 'night', 'outage']);
  assert.deepEqual(energyFlowScenarios(hybridBase).map((s) => s.mode), ['day', 'batteryFull', 'night', 'outageDay', 'outageNight']);

  // On-grid, day: the house is served first and the surplus is exported.
  const gDay = pick(base, 'day');
  assert.equal(gDay.productionKW, 4.5);
  assert.equal(gDay.houseKW, 1.2);
  assert.equal(gDay.gridState, 'export');
  assert.equal(gDay.gridKW, 3.3);
  assert.equal(gDay.lines.grid.color, 'o');
  assert.equal(gDay.lines.grid.reverse, false);
  assert.equal(gDay.pill.text, 'En operación');
  assert.equal(gDay.batteryState, undefined);

  // Zero export: nothing leaves the property and production is trimmed to the load.
  const zDay = pick({ ...base, isZeroExport: true }, 'day');
  assert.equal(zDay.gridKW, 0);
  assert.equal(zDay.gridState, 'idle');
  assert.equal(zDay.lines.grid.active, false);
  assert.equal(zDay.productionKW, zDay.houseKW);
  assert.equal(zDay.pill.text, 'Inyección cero');
  // ...and the grid still completes the house when production falls short.
  const zShort = pick({ ...base, isZeroExport: true, systemCapacityKWp: 1, annualConsumptionKWh: 40000 }, 'day');
  assert.equal(zShort.gridState, 'import');
  assert.equal(zShort.lines.grid.color, 'b');
  assert.equal(zShort.lines.grid.reverse, true);
  assert.equal(zShort.productionKW, 0.8);
  assert.ok(zShort.gridKW > 0 && zShort.houseKW > zShort.productionKW);

  // On-grid, night: grid -> house only.
  const gNight = pick(base, 'night');
  assert.equal(gNight.night, true);
  assert.equal(gNight.productionKW, 0);
  assert.equal(gNight.houseKW, 0.8);
  assert.equal(gNight.gridKW, 0.8);
  assert.equal(gNight.gridState, 'import');
  assert.equal(gNight.inverterState, 'standby');
  assert.deepEqual(active(gNight), ['grid', 'house']);

  // On-grid, outage: anti-islanding switches the inverter off, so nothing flows and the house is dark.
  const gOut = pick(base, 'outage');
  assert.deepEqual(active(gOut), []);
  assert.equal(gOut.gridState, 'disconnected');
  assert.equal(gOut.inverterState, 'off');
  assert.equal(gOut.houseKW, 0);
  assert.equal(gOut.productionKW, 0);
  assert.ok(gOut.note && /normativa/i.test(gOut.note));
  assert.equal(gOut.pill.text, 'Inversor apagado por seguridad');

  // Hybrid, day: house first, then battery charge, then export of what the battery cannot take.
  const hDay = pick(hybridBase, 'day');
  assert.equal(hDay.batteryState, 'charging');
  assert.equal(hDay.batteryKW, 3.3);
  assert.equal(hDay.gridState, 'idle');

  // Hybrid, battery full: the surplus no longer charges the battery, so it covers the house and is exported.
  const hFull = pick(hybridBase, 'batteryFull');
  assert.equal(hFull.label, 'Batería llena');
  assert.equal(hFull.batteryState, 'full');
  assert.equal(hFull.batteryKW, 0);
  assert.equal(hFull.lines.battery!.active, false);
  assert.equal(hFull.houseKW, 1.2);
  assert.equal(hFull.gridState, 'export');
  assert.equal(hFull.gridKW, 3.3);
  assert.ok(/batería está llena/.test(hFull.description) && /inyecta a la red/.test(hFull.description), hFull.description);
  // A full battery takes no charge but can still cover a solar shortfall.
  const tinyFull: EnergyFlowScenarioInput = { ...hybridBase, systemCapacityKWp: 1, annualConsumptionKWh: 30000 };
  assert.equal(pick(tinyFull, 'batteryFull').houseKW, pick(tinyFull, 'day').houseKW);
  assert.equal(pick(tinyFull, 'batteryFull').batteryState, 'discharging');
  assert.equal(pick(tinyFull, 'batteryFull').gridState, 'idle');
  const hFullZero = pick({ ...hybridBase, isZeroExport: true }, 'batteryFull');
  assert.equal(hFullZero.gridState, 'idle');
  assert.equal(hFullZero.productionKW, hFullZero.houseKW, 'Zero export trims production to the house load');
  assert.ok(/inyección cero/.test(hFullZero.description), hFullZero.description);
  assert.equal(hDay.pill.text, 'Cargando batería');
  assert.equal(hDay.lines.battery!.reverse, false);
  // A 2 kWh bank limits power to 1 kW; the rest is exported (or trimmed under zero export).
  const small = { ...hybridBase, totalBESSKWh: 2 };
  const hSmall = pick(small, 'day');
  assert.equal(hSmall.batteryKW, 1);
  assert.equal(hSmall.gridKW, 2.3);
  assert.equal(hSmall.gridState, 'export');
  const hSmallZero = pick({ ...small, isZeroExport: true }, 'day');
  assert.equal(hSmallZero.gridKW, 0);
  assert.equal(hSmallZero.productionKW, 2.2);
  assert.equal(pick({ ...hybridBase, totalBESSKWh: 0.5 }, 'day').batteryKW, 1, 'Power limit never drops below 1 kW');

  // Hybrid, night: the battery feeds the house through the inverter; hybrid diagrams never draw energy from the grid.
  const hNight = pick(hybridBase, 'night');
  assert.equal(hNight.batteryState, 'discharging');
  assert.equal(hNight.batteryKW, 0.8);
  assert.equal(hNight.gridState, 'idle');
  assert.equal(hNight.lines.battery!.reverse, true);
  assert.equal(hNight.lines.house.color, 'g');
  const heavy = { ...small, annualConsumptionKWh: 40000 }; // night load 3.65 kW, battery limited to 1 kW
  const hHeavy = pick(heavy, 'night');
  assert.equal(hHeavy.batteryKW, 1);
  assert.equal(hHeavy.gridKW, 0);
  assert.equal(hHeavy.gridState, 'idle');
  assert.equal(hHeavy.houseKW, 1);
  for (const input of [hybridBase, small, heavy, { ...hybridBase, systemCapacityKWp: 1, annualConsumptionKWh: 30000 }, { ...heavy, isZeroExport: true }]) {
    for (const sc of energyFlowScenarios(input)) assert.notEqual(sc.gridState, 'import', `${sc.mode} never imports in a hybrid diagram`);
  }

  // Hybrid, outage: island mode. The grid never takes part and the load is capped by what the system can deliver.
  // Backup capability is not recorded in the proposal: island modes state it as a condition.
  for (const mode of ['outageDay', 'outageNight'] as const) assert.ok(/respaldo/i.test(pick(hybridBase, mode).note ?? ''), `${mode} is conditional on backup output`);
  // Copy is derived from the modeled flows, so undersized or panel-less systems never claim flows that do not exist.
  const undersized: EnergyFlowScenarioInput = { ...base, systemCapacityKWp: 1, annualConsumptionKWh: 30000 };
  const smallDay = pick(undersized, 'day');
  assert.ok(smallDay.gridState === 'import' && !/inyecta/.test(smallDay.description) && /la red completa/.test(smallDay.description), smallDay.description);
  const smallHybridDay = pick({ ...undersized, hybrid: true, totalBESSKWh: 10 }, 'day');
  assert.ok(smallHybridDay.batteryState === 'discharging' && !/carga la batería|inyecta/.test(smallHybridDay.description) && /batería/.test(smallHybridDay.description), smallHybridDay.description);
  const noPanels = pick({ ...hybridBase, systemCapacityKWp: 0 }, 'outageDay');
  assert.ok(!/paneles/.test(noPanels.description) && /la batería alimenta la casa/.test(noPanels.description), noPanels.description);
  for (const input of [base, hybridBase, { ...base, isZeroExport: true }, { ...hybridBase, isZeroExport: true }]) {
    for (const sc of energyFlowScenarios(input)) {
      if (/inyecta a la red/.test(sc.description) && !/no inyecta/.test(sc.description)) assert.equal(sc.gridState, 'export', `${sc.mode}: ${sc.description}`);
      if (/carga la batería|cargan la batería/.test(sc.description)) assert.equal(sc.batteryState, 'charging', `${sc.mode}: ${sc.description}`);
    }
  }

  // The inverter's AC rating caps what the system can deliver, also during an outage.
  const bigBank: EnergyFlowScenarioInput = { ...hybridBase, totalBESSKWh: 40, annualConsumptionKWh: 87600, inverterPowerKW: 5 };
  for (const mode of ['day', 'night', 'outageDay', 'outageNight']) {
    const sc = pick(bigBank, mode);
    assert.ok(sc.houseKW - (sc.gridState === 'import' ? sc.gridKW : 0) <= 5.05, `${mode} inverter output ${sc.houseKW} kW within 5 kW`);
  }
  assert.ok(/limitada/.test(pick(bigBank, 'outageDay').description) && /limitada/.test(pick(bigBank, 'outageNight').description));
  // Unknown inverter rating keeps the previous behaviour.
  assert.deepEqual(pick({ ...bigBank, inverterPowerKW: 0 }, 'outageNight').houseKW, pick({ ...bigBank, inverterPowerKW: undefined }, 'outageNight').houseKW);

  // Outage copy follows the modeled battery direction: a small array cannot be "charging" the battery.
  const weakSun = pick({ ...hybridBase, systemCapacityKWp: 1 }, 'outageDay');
  assert.equal(weakSun.batteryState, 'discharging');
  assert.ok(!/carga la batería/.test(weakSun.description) && /batería/.test(weakSun.description), weakSun.description);
  assert.ok(/carga la batería/.test(pick(hybridBase, 'outageDay').description));
  const oDay = pick(hybridBase, 'outageDay');
  assert.equal(oDay.gridState, 'disconnected');
  assert.equal(oDay.lines.grid.active, false);
  assert.equal(oDay.houseKW, 1.2);
  assert.equal(oDay.batteryState, 'charging');
  assert.equal(oDay.pill.text, 'Modo isla');
  const oNight = pick(hybridBase, 'outageNight');
  assert.equal(oNight.productionKW, 0);
  assert.equal(oNight.houseKW, 0.8);
  assert.equal(oNight.batteryState, 'discharging');
  assert.equal(oNight.gridState, 'disconnected');
  const oCapped = pick(heavy, 'outageNight');
  assert.equal(oCapped.houseKW, 1, 'House load is capped to the battery power');
  assert.equal(oCapped.gridKW, 0);

  // Missing data: no consumption falls back to 40 % of production by day and 0.5 kW at night.
  const noConsumption = { ...base, annualConsumptionKWh: 0 };
  assert.equal(pick(noConsumption, 'day').houseKW, 1.8);
  assert.equal(pick(noConsumption, 'night').houseKW, 0.5);
  // Tiny consumption never goes below 0.3 kW.
  assert.equal(pick({ ...base, annualConsumptionKWh: 100 }, 'night').houseKW, 0.3);
  // Empty systems still produce complete, finite scenarios.
  for (const input of [{ ...base, systemCapacityKWp: 0, annualConsumptionKWh: 0 }, { ...hybridBase, systemCapacityKWp: NaN, annualConsumptionKWh: NaN, totalBESSKWh: NaN }]) {
    for (const s of energyFlowScenarios(input)) {
      assert.ok([s.productionKW, s.houseKW, s.gridKW, s.batteryKW].every(Number.isFinite), `finite values in ${s.mode}`);
    }
  }
  // Line speed follows the relative flow.
  assert.ok(['s1', 's2', 's3'].includes(hDay.lines.sun.speed));
  assert.equal(hNight.lines.grid.active, false);
});

test('diagrama renderizado: interactivo, aproximado, único y adaptable', () => {
  const month = (productionKWh: number, solarSelfConsumedKWh: number, gridExportedKWh?: number, batteryContributionKWh?: number) =>
    ({ month: 'Ene', productionKWh, solarSelfConsumedKWh, gridExportedKWh, batteryContributionKWh, consumptionKWh: 400 });
  const proposal = flowLink;
  const hybridSpecs = battery;
  const panelTag = (html: string, mode: string) => html.match(new RegExp(`<div[^>]*data-energy-mode-panel="${mode}"[^>]*>`))?.[0] ?? '';
  const panelHtml = (html: string, mode: string) => {
    const start = html.indexOf(panelTag(html, mode));
    assert.ok(start >= 0, `panel ${mode} rendered`);
    const next = html.indexOf('data-energy-mode-panel="', start + 10);
    return html.slice(start, next > 0 ? next : html.indexOf('</section>', start));
  };

  // The diagram is a registered, always-available built-in capability.
  assert.ok(BUILT_IN_APPLICATION_FEATURES.some((f) => f.id === 'proposalEnergyFlowDiagram' && f.defaultEnabled));
  assert.equal(isBuiltInFeatureAvailable('proposalEnergyFlowDiagram'), true);

  const onGridHtml = renderProposalPage(proposal({ summary: { monthlyBreakdown: [month(8900, 4090, 4810)] } }));
  const hybridHtml = renderProposalPage(proposal({ specs: hybridSpecs, summary: { monthlyBreakdown: [month(8900, 7920, 980, 3650)] } }));

  // Exactly one diagram, placed between the quote details and the executive summary.
  for (const html of [onGridHtml, hybridHtml]) assert.equal(html.match(/data-energy-flow="/g)?.length, 1, 'Only one diagram is rendered');
  assert.ok(onGridHtml.includes('data-energy-flow="on-grid"') && hybridHtml.includes('data-energy-flow="hybrid"'));
  const position = onGridHtml.indexOf('data-energy-flow="');
  assert.ok(position > onGridHtml.indexOf('Detalles de la Cotización') && position < onGridHtml.indexOf('1. Resumen Ejecutivo'), 'Diagram sits above section 1');

  // One button and one panel per mode; only the day panel is visible without JavaScript.
  const modes = (html: string, expected: string[]) => {
    const s = section(html);
    assert.deepEqual([...s.matchAll(/data-energy-mode-button="(\w+)"/g)].map((m) => m[1]), expected);
    assert.deepEqual([...s.matchAll(/<div[^>]*data-energy-mode-panel="(\w+)"/g)].map((m) => m[1]), expected);
    assert.ok(s.includes('role="group"') && (s.match(/<button type="button"/g)?.length ?? 0) === expected.length);
    assert.equal(s.match(/aria-pressed="true"/g)?.length, 1);
    assert.ok(/data-energy-mode-button="day"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-energy-mode-button="day"/.test(s), 'Day starts pressed');
    assert.ok(!/\shidden[\s>]/.test(panelTag(html, 'day')), 'Day panel is visible by default');
    for (const mode of expected.slice(1)) assert.ok(/\shidden[\s>]/.test(panelTag(html, mode)), `${mode} panel starts hidden`);
  };
  modes(onGridHtml, ['day', 'night', 'outage']);
  modes(hybridHtml, ['day', 'batteryFull', 'night', 'outageDay', 'outageNight']);
  assert.ok(/Batería llena/.test(hybridHtml));
  assert.ok(hybridHtml.includes('Batería · cargada') && !/Batería · en reposo[^<]*<\/span>\s*<span[^>]*>Llena/.test(hybridHtml), 'A full battery is labelled as charged, not idle');
  // Desktop hides the text legend: the labelled SVG's accessible name carries each node's label and kW value.
  const fullAria = hybridHtml.match(/data-energy-flow-svg="full"[^>]*aria-label="([^"]*)"/)?.[1] ?? hybridHtml.match(/aria-label="([^"]*)"[^>]*data-energy-flow-svg="full"/)?.[1] ?? '';
  assert.ok(/Producción solar ≈[0-9.]+ kW/.test(fullAria) && /Consumo de la casa/.test(fullAria), fullAria);
  assert.ok(onGridHtml.includes('De noche') && onGridHtml.includes('Apagón') && !onGridHtml.includes('Apagón de día'));
  assert.ok(hybridHtml.includes('Apagón de día') && hybridHtml.includes('Apagón de noche'));
  assert.ok(hybridHtml.includes('Batería · cargando') && hybridHtml.includes('Batería · descargando'));
  assert.ok(!onGridHtml.includes('Batería · '), 'On-grid systems have no battery node');

  // Each panel explains itself; approximate kW values carry the ≈ prefix and no state of charge is invented.
  assert.ok(panelHtml(onGridHtml, 'day').includes('el excedente se inyecta a la red'));
  assert.ok(/≈\d+\.\d kW/.test(section(onGridHtml)) && /≈\d+\.\d kW/.test(section(hybridHtml)));
  for (const html of [onGridHtml, hybridHtml]) assert.ok(!/\d\s?%/.test(section(html)), 'No percentages (state of charge) in the diagram');
  assert.ok(panelHtml(onGridHtml, 'outage').includes('INVERSOR · APAGADO') && panelHtml(onGridHtml, 'outage').includes('Sin energía'));
  assert.ok(/se desconecta cuando falla la red/.test(panelHtml(onGridHtml, 'outage')));
  assert.ok(panelHtml(hybridHtml, 'outageNight').includes('Modo isla') && panelHtml(hybridHtml, 'outageNight').includes('Desconectada'));

  // Zero export says so and draws no export in the day panel.
  const zeroHtml = renderProposalPage(proposal({ rates: { isZeroExport: true }, summary: { monthlyBreakdown: [month(8900, 4090, 0)] } }));
  assert.ok(panelHtml(zeroHtml, 'day').includes('Inyección cero') && !panelHtml(zeroHtml, 'day').includes('Excedente a la red'));

  // Phones get a compact drawing without small labels plus a readable legend; larger screens get the labelled drawing.
  for (const mode of ['day', 'night', 'outage']) {
    const p = panelHtml(onGridHtml, mode);
    assert.ok(p.includes('data-energy-flow-legend') && p.includes('data-energy-flow-svg="compact"') && p.includes('data-energy-flow-svg="full"'));
    const compact = p.slice(p.indexOf('data-energy-flow-svg="compact"'), p.indexOf('data-energy-flow-legend'));
    assert.ok(!compact.includes('<text'), 'Compact drawing has no text labels');
    assert.ok(p.slice(p.indexOf('data-energy-flow-svg="full"')).includes('<text'));
  }
  assert.ok(onGridHtml.includes('prefers-reduced-motion'), 'Animation respects reduced motion');
  assert.ok(onGridHtml.includes('@media print') && /data-energy-mode-panel="day"\]/.test(onGridHtml.slice(onGridHtml.indexOf('<style>'), onGridHtml.indexOf('</style>'))), 'Print shows only the day mode');
  assert.ok(/class="[^"]*no-print[^"]*"[^>]*role="group"|role="group"[^>]*class="[^"]*no-print/.test(section(onGridHtml)), 'Buttons are hidden when printing');
  assert.ok(section(onGridHtml).includes('<script>'), 'A small script toggles the modes');


  // Mode navigation is discoverable: arrows, position dots, a counter and, on phones, a swipe hint.
  const nav = section(hybridHtml);
  assert.ok(/data-energy-mode-nav[^>]*hidden/.test(nav), 'Navigation stays hidden until the script runs');
  assert.ok(/data-energy-mode-step="-1"[^>]*aria-label="Situación anterior"|aria-label="Situación anterior"[^>]*data-energy-mode-step="-1"/.test(nav));
  assert.ok(/data-energy-mode-step="1"[^>]*aria-label="Situación siguiente"|aria-label="Situación siguiente"[^>]*data-energy-mode-step="1"/.test(nav));
  assert.equal(nav.match(/data-energy-mode-dot=/g)?.length, 5);
  assert.ok(nav.includes('Situación 1 de 5') && /sm:hidden[^>]*>[^<]*Deslice/.test(nav), 'Counter and phone swipe hint');
  assert.ok(/data-energy-mode-swipe/.test(nav) && /\.ef-swipe\s*\{[^}]*touch-action:\s*pan-y/.test(hybridHtml), 'Swipe area keeps vertical scrolling');
  assert.ok(/class="[^"]*no-print[^"]*"[^>]*data-energy-mode-nav|data-energy-mode-nav[^>]*class="[^"]*no-print/.test(nav), 'Navigation is hidden when printing');
  assert.ok(/prefers-reduced-motion[^}]*ef-nudge/.test(hybridHtml) || /prefers-reduced-motion: reduce\) \{[^}]*\.ef-nudge/.test(hybridHtml));

  // Behaviour of the real toggle script on a minimal DOM.
  type Listener = (e: any) => void;
  class El {
    attrs: Record<string, string>; hidden = false; disabled = false; textContent = ''; listeners: Record<string, Listener[]> = {};
    classes = new Set<string>();
    classList = { add: (c: string) => this.classes.add(c), remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)), contains: (c: string) => this.classes.has(c),
      toggle: (c: string, on?: boolean) => { const v = on ?? !this.classes.has(c); if (v) this.classes.add(c); else this.classes.delete(c); return v; } };
    constructor(attrs: Record<string, string> = {}) { this.attrs = attrs; }
    getAttribute(n: string) { return this.attrs[n] ?? null; }
    setAttribute(n: string, v: string) { this.attrs[n] = v; }
    removeAttribute(n: string) { delete this.attrs[n]; }
    addEventListener(t: string, fn: Listener) { (this.listeners[t] ??= []).push(fn); }
    fire(t: string, e: any = {}) { for (const fn of this.listeners[t] ?? []) fn({ currentTarget: this, ...e }); }
  }
  const modeIds = ['day', 'batteryFull', 'night', 'outageDay', 'outageNight'];
  const btns = modeIds.map((m, i) => new El({ 'data-energy-mode-button': m, 'aria-pressed': String(i === 0) }));
  const pnls = modeIds.map((m, i) => Object.assign(new El({ 'data-energy-mode-panel': m }), { hidden: i !== 0 }));
  const dots = modeIds.map(() => new El({ 'data-energy-mode-dot': '' }));
  const prev = new El({ 'data-energy-mode-step': '-1' }); const next = new El({ 'data-energy-mode-step': '1' });
  const counter = new El(); const swipeArea = new El(); const navEl = new El({ hidden: '' }); navEl.hidden = true;
  next.classes.add('ef-nudge');
  const root = new El();
  const lists: Record<string, El[]> = { '[data-energy-mode-button]': btns, '[data-energy-mode-panel]': pnls, '[data-energy-mode-dot]': dots };
  const single: Record<string, El> = { '[data-energy-mode-step="-1"]': prev, '[data-energy-mode-step="1"]': next, '[data-energy-mode-counter]': counter, '[data-energy-mode-swipe]': swipeArea, '[data-energy-mode-nav]': navEl };
  Object.assign(root, { querySelectorAll: (q: string) => lists[q] ?? [], querySelector: (q: string) => single[q] ?? null });
  vm.runInNewContext(ENERGY_FLOW_TOGGLE_SCRIPT, { document: { querySelector: (q: string) => (q === '[data-energy-flow]' ? root : null) }, Math });
  const shown = () => pnls.findIndex((p) => !p.hidden);
  const swipeBy = (dx: number, dy = 0) => { swipeArea.fire('touchstart', { changedTouches: [{ clientX: 200, clientY: 300 }] }); swipeArea.fire('touchend', { changedTouches: [{ clientX: 200 + dx, clientY: 300 + dy }] }); };
  assert.equal(navEl.hidden, false, 'Script reveals the navigation');
  assert.equal(prev.disabled, true);
  swipeBy(-80); assert.equal(shown(), 1, 'Right-to-left swipe shows the next situation');
  assert.equal(btns[1].attrs['aria-pressed'], 'true'); assert.equal(btns[0].attrs['aria-pressed'], 'false');
  assert.ok(dots[1].classes.has('ef-pos-on') && !dots[0].classes.has('ef-pos-on'));
  assert.equal(counter.textContent, 'Situación 2 de 5');
  assert.ok(!next.classes.has('ef-nudge'), 'The nudge stops after the first interaction');
  assert.ok(pnls[1].classes.has('ef-from-right'));
  swipeBy(80); assert.equal(shown(), 0, 'Left-to-right swipe goes back'); assert.ok(pnls[0].classes.has('ef-from-left'));
  swipeBy(80); assert.equal(shown(), 0, 'No wrap before the first situation');
  swipeBy(-20); assert.equal(shown(), 0, 'Short drags are ignored');
  swipeBy(-60, 120); assert.equal(shown(), 0, 'Mostly vertical gestures keep scrolling the page');
  next.fire('click'); next.fire('click'); assert.equal(shown(), 2, 'Next arrow advances');
  prev.fire('click'); assert.equal(shown(), 1, 'Previous arrow goes back');
  btns[4].fire('click'); assert.equal(shown(), 4); assert.equal(next.disabled, true);
  swipeBy(-80); assert.equal(shown(), 4, 'No wrap after the last situation');

  // Already published links (no summary, no monthly data) still render, and the gate removes the section when off.
  const legacy = proposal({ summary: { monthlyBreakdown: undefined } });
  legacy.summary = undefined;
  assert.ok(renderProposalPage(legacy).includes('data-energy-flow="on-grid"'));
  assert.ok(renderProposalPage(proposal({ specs: { panelCount: 0, panelPowerW: 0 }, summary: { systemCapacityKWp: 0, annualConsumptionKWh: 0 } })).includes('data-energy-flow="on-grid"'));

});

/*
 * Sistema aislado («modo isla» permanente): sin acometida, nunca importa ni exporta. El excedente se recorta y lo que no
 * cubren el sol ni la batería queda sin servir. Los enlaces anteriores (solo `isZeroExport`) se ven igual que siempre.
 */
test('sistema aislado: escenarios propios, red «sin conexión» y energía no servida', () => {
  // 6 kWp -> 4.5 kW al mediodía; 9,000 kWh/año -> carga diurna 1.23 kW y nocturna 0.82 kW.
  const island: EnergyFlowScenarioInput = { hybrid: true, isZeroExport: true, gridConnection: 'off_grid', systemCapacityKWp: 6, annualConsumptionKWh: 9000, totalBESSKWh: 10 };
  const islandNoBattery: EnergyFlowScenarioInput = { ...island, hybrid: false, totalBESSKWh: 0 };
  // ── Escenarios ──────────────────────────────────────────────────────────────────────────────
  assert.deepEqual(energyFlowScenarios(island).map((s) => s.mode), ['day', 'batteryFull', 'night', 'depleted']);
  assert.deepEqual(energyFlowScenarios(islandNoBattery).map((s) => s.mode), ['day', 'night']);

  const small = { ...island, totalBESSKWh: 2 }; // batería limitada a 1 kW: sobra producción
  const heavy = { ...small, annualConsumptionKWh: 40000 }; // carga nocturna 3.65 kW frente a 1 kW de batería
  for (const input of [island, small, heavy, islandNoBattery, { ...island, systemCapacityKWp: 1, annualConsumptionKWh: 30000 }]) {
    for (const sc of energyFlowScenarios(input)) {
      assert.equal(sc.gridState, 'none', `${sc.mode}: la red se muestra «sin conexión»`);
      assert.equal(sc.gridKW, 0, `${sc.mode}: nunca intercambia con la red`);
      assert.equal(sc.lines.grid.active, false);
      assert.ok(!/la red (completa|alimenta)|inyecta|apagón/i.test(sc.description), `${sc.mode}: ${sc.description}`);
      assert.ok(sc.productionKW <= 0.75 * input.systemCapacityKWp + 0.05);
      assert.ok([sc.productionKW, sc.houseKW, sc.gridKW, sc.batteryKW].every(Number.isFinite));
      if (/carga la batería/.test(sc.description)) assert.equal(sc.batteryState, 'charging', sc.description);
    }
  }

  // De día: la casa primero, luego la batería; lo que no cabe se recorta (no va a ninguna parte).
  const day = pick(island, 'day');
  assert.equal(day.batteryState, 'charging');
  assert.equal(day.houseKW, 1.2);
  assert.equal(day.batteryKW, 3.3);
  assert.equal(day.pill.text, 'Cargando batería');
  const smallDay = pick(small, 'day');
  assert.equal(smallDay.productionKW, 2.2, 'producción recortada a casa + batería');
  assert.ok(/recorta/.test(smallDay.description), smallDay.description);
  // Batería llena: la producción baja a la carga de la casa.
  const full = pick(island, 'batteryFull');
  assert.equal(full.batteryState, 'full');
  assert.equal(full.productionKW, full.houseKW);
  assert.ok(/recorta/.test(full.description) && /batería está llena/.test(full.description), full.description);
  // De noche: la batería alimenta la casa hasta su potencia; el resto queda sin servir.
  const night = pick(island, 'night');
  assert.equal(night.batteryState, 'discharging');
  assert.equal(night.houseKW, 0.8);
  assert.equal(night.pill.text, 'Batería descargando');
  const heavyNight = pick(heavy, 'night');
  assert.equal(heavyNight.houseKW, 1);
  assert.ok(/limitada/.test(heavyNight.description), heavyNight.description);
  // Batería agotada: sin red, la casa se queda sin energía.
  const depleted = pick(island, 'depleted');
  assert.equal(depleted.houseKW, 0);
  assert.equal(depleted.batteryState, 'empty');
  assert.equal(depleted.pill.text, 'Carga sin servir');
  assert.equal(depleted.pill.tone, 'amber');
  assert.ok(/respaldo/.test(depleted.note ?? '') && /sin energía/.test(depleted.description));

  // Aislado sin baterías: solo funciona con sol y se advierte.
  const nbDay = pick(islandNoBattery, 'day');
  assert.equal(nbDay.batteryState, undefined);
  assert.equal(nbDay.productionKW, nbDay.houseKW, 'sin batería ni red, la producción se ajusta a la carga');
  assert.ok(/sin baterías/i.test(nbDay.note ?? '') && /off-grid/.test(nbDay.note ?? ''), nbDay.note);
  const nbNight = pick(islandNoBattery, 'night');
  assert.equal(nbNight.houseKW, 0);
  assert.equal(nbNight.pill.text, 'Carga sin servir');
  assert.deepEqual(Object.values(nbNight.lines).filter((l) => l?.active), []);

  // Estado del inversor y píldoras salen de los flujos: sin producción ni descarga no hay inversor «encendido» ni
  // batería «descargando».
  const noPv = { ...island, systemCapacityKWp: 0 };
  assert.equal(pick(noPv, 'day').batteryState, 'discharging', 'sin paneles la batería cubre el día');
  assert.equal(pick(noPv, 'batteryFull').inverterState === 'on', pick(noPv, 'batteryFull').batteryState === 'discharging');
  for (const input of [island, small, heavy, islandNoBattery, noPv, { ...island, inverterPowerKW: 0.5 }]) {
    for (const sc of energyFlowScenarios(input)) {
      const flowing = sc.productionKW > 0 || sc.batteryState === 'discharging';
      if (sc.inverterState === 'on') assert.ok(flowing, `${sc.mode}: inversor encendido sin flujo`);
      if (flowing) assert.equal(sc.inverterState, 'on', `${sc.mode}: inversor ${sc.inverterState} con flujo`);
      if (sc.pill.text === 'Batería descargando') assert.equal(sc.batteryState, 'discharging', sc.mode);
      if (sc.pill.text === 'Cargando batería') assert.equal(sc.batteryState, 'charging', sc.mode);
      // Balance (sin red): lo producido va a la casa o a la batería, y la demanda es casa + no servida.
      const unserved = sc.unservedKW ?? -1;
      assert.ok(unserved >= 0, `${sc.mode}: informa la carga no servida`);
      if (sc.batteryState === 'charging') assert.ok(Math.abs(sc.productionKW - (sc.houseKW + sc.batteryKW)) <= 0.11, `${sc.mode}: producción = casa + batería`);
      else {
        const fromBattery = sc.batteryState === 'discharging' ? sc.batteryKW : 0;
        assert.ok(Math.abs(sc.houseKW - (sc.productionKW + fromBattery)) <= 0.11, `${sc.mode}: casa = solar + batería`);
      }
      assert.ok(Math.abs((sc.demandKW ?? -1) - (sc.houseKW + unserved)) <= 0.11, `${sc.mode}: demanda = casa + no servida`);
    }
  }
  assert.ok((pick(heavy, 'night').unservedKW ?? 0) > 2, 'la noche pesada deja carga sin servir');
  assert.equal(pick(island, 'depleted').unservedKW, pick(island, 'depleted').demandKW);

  // Enlaces anteriores: sin `gridConnection` nada cambia.
  assert.deepEqual(energyFlowScenarios({ ...island, gridConnection: undefined }).map((s) => s.mode), ['day', 'batteryFull', 'night', 'outageDay', 'outageNight']);
});

test('sistema aislado: página publicada y validación de la publicación', () => {
  const proposal = (rates: Record<string, unknown>, specs: Record<string, unknown> = {}, summary: Record<string, unknown> = {}) => flowLink({ rates, specs, summary }, 'Cliente Isla');
  const hybridHtml = renderProposalPage(proposal({ gridConnection: 'off_grid', isZeroExport: true }, battery, { annualUnservedKWh: 1234.5 }));
  const flow = section(hybridHtml);
  assert.ok(flow.includes('data-energy-flow="off-grid-hybrid"'));
  assert.ok(flow.includes('Sistema híbrido aislado') && flow.includes('modo isla'));
  assert.deepEqual([...flow.matchAll(/data-energy-mode-button="(\w+)"/g)].map((m) => m[1]), ['day', 'batteryFull', 'night', 'depleted']);
  assert.ok(flow.includes('Sin conexión a la red') && flow.includes('Aislado'), 'la red se rotula «sin conexión»');
  assert.ok(!flow.includes('Desconectada') && !flow.includes('Excedente a la red') && !flow.includes('Apagón'));
  assert.ok(flow.includes('Batería · agotada') && flow.includes('Carga sin servir'));
  const fullAria = flow.match(/data-energy-flow-svg="full"[^>]*aria-label="([^"]*)"/)?.[1] ?? flow.match(/aria-label="([^"]*)"[^>]*data-energy-flow-svg="full"/)?.[1] ?? '';
  assert.ok(/Sistema híbrido aislado/.test(fullAria) && /Sin conexión a la red Aislado/.test(fullAria), fullAria);
  assert.ok(flow.includes('Situación 1 de 4'));
  // Cada panel describe los estados nuevos en el nombre accesible del dibujo.
  const panelAria = (mode: string) => flow.slice(flow.indexOf(`data-energy-mode-panel="${mode}"`)).match(/data-energy-flow-svg="full"[^>]*aria-label="([^"]*)"/)?.[1] ?? '';
  assert.ok(/batería agotada/.test(panelAria('depleted')) && /Batería · agotada Agotada/.test(panelAria('depleted')) && /Sin conexión a la red Aislado/.test(panelAria('depleted')), panelAria('depleted'));
  assert.ok(/Sin conexión a la red Aislado/.test(panelAria('night')) && /Batería · descargando/.test(panelAria('night')), panelAria('night'));
  // Balance de energía: la energía no servida se informa como tal, nunca como importación.
  assert.ok(/data-grid-connection="off_grid"[^>]*>[^<]*<strong>1,235 kWh\/año<\/strong>/.test(hybridHtml), 'nota de energía no servida');
  // Documento: el marco regulatorio no promete medición neta ni inyección.
  const regulatory = hybridHtml.slice(hybridHtml.indexOf('modo isla), sin acometida'), hybridHtml.indexOf('modo isla), sin acometida') + 1500);
  assert.ok(regulatory.length > 0 && hybridHtml.includes('modo isla), sin acometida'), 'nota regulatoria de sistema aislado');
  assert.ok(!/Medición Neta|derecho de uso de la red/.test(regulatory.split('</div>')[0]));

  const noBatteryHtml = renderProposalPage(proposal({ gridConnection: 'off_grid', isZeroExport: true }));
  assert.ok(section(noBatteryHtml).includes('data-energy-flow="off-grid"') && section(noBatteryHtml).includes('Sistema aislado'));
  assert.ok(section(noBatteryHtml).includes('off-grid'), 'aviso del inversor sin red');
  assert.ok(noBatteryHtml.includes('data-grid-connection="off_grid"') && /respaldo externo/.test(noBatteryHtml), 'sin dato de energía no servida (enlace sin snapshot nuevo) se explica igual');
  // Un dato no numérico (null, '', false, texto) no se lee como «0 kWh no servidos».
  const unservedNote = (html: string) => html.match(/data-grid-connection="off_grid">([^<]*)/)?.[1] ?? '';
  for (const missing of [null, '', false, '0', Number.NaN, -5]) {
    const note = unservedNote(renderProposalPage(proposal({ gridConnection: 'off_grid', isZeroExport: true }, battery, { annualUnservedKWh: missing })));
    assert.ok(/respaldo externo/.test(note) && !/cubren el consumo estimado/.test(note), `${JSON.stringify(missing)}: ${note}`);
  }
  assert.ok(/cubren el consumo estimado/.test(unservedNote(renderProposalPage(proposal({ gridConnection: 'off_grid', isZeroExport: true }, battery, { annualUnservedKWh: 0 })))), 'un 0 real sí indica cobertura total');

  // Compatibilidad: un enlace con solo `isZeroExport` o con `gridConnection` desfasado no se lee como aislado.
  for (const rates of [{ isZeroExport: true }, { gridConnection: 'off_grid', isZeroExport: false }]) {
    const html = renderProposalPage(proposal(rates, battery));
    assert.ok(section(html).includes('data-energy-flow="hybrid"') && !html.includes('data-grid-connection="off_grid"'), JSON.stringify(rates));
  }

  const payload = (rates: Record<string, unknown>) => asJson(sharePayload({ rates: { ...BENCHMARK_PROJECT.rates, ...rates } }));
  assert.doesNotThrow(() => parseSharePayload(payload({ gridConnection: 'off_grid', isZeroExport: true })));
  assert.doesNotThrow(() => parseSharePayload(payload({})), 'enlaces sin tipo de conexión');
  assert.throws(() => parseSharePayload(payload({ gridConnection: 'isla' })), RequestValidationError);
  assert.throws(() => parseSharePayload(payload({ gridConnection: 3 })), RequestValidationError);
});

/*
 * Sistema aislado: alternativa de suministro (`rates.supplyAlternative`). Con «sin comparación» (o el generador sin
 * costo) la propuesta web oculta ahorro, payback, TIR/VAN y flujo de caja, y presenta inversión, energía entregada,
 * energía no servida y autonomía. Los enlaces sin el campo se ven igual que siempre.
 */
test('sistema aislado: alternativa de suministro en la propuesta web y validación', () => {
  const project = (rates: Record<string, unknown>) => ({ ...structuredClone(BENCHMARK_PROJECT), rates: { ...BENCHMARK_PROJECT.rates, ...rates } });
  const stored = (rates: Record<string, unknown>, mode: 'legacy' | 'self_consumption' = 'legacy', specs: Record<string, unknown> = {}): any => {
    const p = { ...project(rates), specs: { ...BENCHMARK_PROJECT.specs, ...specs } } as typeof BENCHMARK_PROJECT;
    return JSON.parse(JSON.stringify({
      id: 'aislado-suministro',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86400 * 1000).toISOString(),
      validityDays: 7,
      project: p,
      summary: calculateProjectFinancialSummary(p, mode),
      calculationSnapshot: { mode, capturedAt: new Date().toISOString(), organizationId: 'o', policyVersion: 1 },
    }));
  };
  const island = gridConnectionFields('off_grid');
  const savingsMarkers = /Retorno de Inversión y Métricas Financieras|Flujo de Caja y Beneficios|Payback|>TIR<|>VAN<|>ROI<|VAN \(|ROI \(|Ahorro 25 Años|Ahorro Anual|Ahorro Energía|Beneficio Acumulado<\/th>|id="cumulativeChart"|Ahorro Energ\. \(kWh\)|Ahorro fact\./;
  const tbodyOf = (html: string, marker: string) => {
    const table = html.slice(html.indexOf(marker));
    return table.slice(table.indexOf('<tbody'), table.indexOf('</tbody>'));
  };

  // ── Enlaces antiguos y alternativa por defecto: idénticos ──────────────────────────────────
  const tariffHtml = renderProposalPage(stored(island));
  assert.equal(renderProposalPage(stored({ ...island, supplyAlternative: 'utility_tariff' })), tariffHtml, 'tarifa explícita = sin campo');
  assert.ok(/Payback/.test(tariffHtml) && tariffHtml.includes('id="cumulativeChart"'), 'la tarifa muestra el retorno como siempre');
  assert.ok(!tariffHtml.includes('data-savings-basis'));
  // Con red el campo se ignora por completo.
  assert.equal(renderProposalPage(stored({ supplyAlternative: 'no_comparison', generatorCostPerKWh: 0.4 })), renderProposalPage(stored({})));

  // ── Sin comparación: sin cifras de ahorro ──────────────────────────────────────────────────
  for (const [basis, rates] of [
    ['no_comparison', { ...island, supplyAlternative: 'no_comparison' }],
    ['generator_missing_cost', { ...island, supplyAlternative: 'generator' }],
  ] as const) {
    const html = renderProposalPage(stored(rates));
    const found = html.match(savingsMarkers);
    assert.ok(!found, `${basis}: ${found ? html.slice(Math.max(0, (found.index ?? 0) - 80), (found.index ?? 0) + 40) : ''}`);
    const section = html.slice(html.indexOf(`data-savings-basis="${basis}"`));
    assert.ok(section.length > 0 && html.includes(`data-savings-basis="${basis}"`), basis);
    assert.ok(/Energía entregada/.test(section) && /Energía no servida/.test(section) && /Autonomía/.test(section) && /Inversión/.test(section), basis);
    assert.ok(/\d[\d,]* kWh\/año/.test(section), 'energía entregada en kWh');
    assert.ok(/\d+(\.\d)? h</.test(section), 'autonomía del banco de baterías');
    assert.ok(html.includes('Energía servida (kWh)'), 'columna de energía servida en la tabla mensual');
    assert.ok(!/US\$/.test(tbodyOf(html, 'Energía servida (kWh)')), 'la tabla mensual no lleva montos');
    // El script de gráficas no falla sin el lienzo del beneficio acumulado (guarda nula).
    assert.ok(/const cumCtx = document\.getElementById\('cumulativeChart'\);\s*if \(cumCtx\)/.test(html));
    const regulatory = html.slice(html.indexOf('modo isla), sin acometida'), html.indexOf('modo isla), sin acometida') + 1400).split('</div>')[0];
    assert.ok(!/ahorr/i.test(regulatory), `${basis}: el marco regulatorio no habla de ahorro`);
    // Opción C: ni distribuidora ni tarifa en ninguna parte de la página.
    const visible = html.replace(/<script[\s\S]*?<\/script>/g, '');
    assert.ok(!/EDE(?:ESTE|SUR|NORTE)|Distribuidora \/ Tarifa|SIE \/ EDES|BTS2|Tarifa BTS/.test(visible), `${basis}: ${(visible.match(/EDE(?:ESTE|SUR|NORTE)|Distribuidora \/ Tarifa|SIE \/ EDES|BTS2|Tarifa BTS/) ?? [''])[0]}`);
    if (basis === 'no_comparison') assert.ok(/Suministro actual:[\s\S]{0,120}Sin conexión a la red/.test(html), 'cabecera: sin conexión a la red');
  }

  // ── Generador con costo: se compara con la generación propia ───────────────────────────────
  const generatorHtml = renderProposalPage(stored({ ...island, supplyAlternative: 'generator', generatorCostPerKWh: 0.385 }));
  assert.ok(/Payback/.test(generatorHtml) && !generatorHtml.includes('data-savings-basis'));
  assert.ok(/costo de generación propia/.test(generatorHtml) && /0\.385/.test(generatorHtml));
  // La base del ahorro impresa es el costo del generador, no la tarifa.
  assert.ok(/data-savings-reference="generator"[^>]*>[\s\S]*?Suministro actual:[\s\S]*?Generador • US\$ 0\.385\/kWh/.test(generatorHtml));
  assert.ok(!generatorHtml.includes('Distribuidora / Tarifa:') && tariffHtml.includes('Distribuidora / Tarifa:'));
  assert.ok(generatorHtml.includes('inflación del costo de generación propia') && !generatorHtml.includes('inflación tarifaria'));
  assert.ok(/costo pendiente/.test(renderProposalPage(stored({ ...island, supplyAlternative: 'generator' }))));

  // ── Energía entregada = energía servida de la app/PDF, en ambos modos de cálculo ───────────
  for (const mode of ['legacy', 'self_consumption'] as const) {
    const link = stored({ ...island, supplyAlternative: 'no_comparison' }, mode);
    const served = Math.round(link.summary.monthlyBreakdown.reduce((sum: number, m: any) => sum + m.solarSelfConsumedKWh, 0));
    const html = renderProposalPage(link);
    assert.ok(html.includes(`${served.toLocaleString('en-US')} kWh/año`), `${mode}: ${served}`);
  }

  // ── Ramas «Sin dato» y «Sin baterías», enlaces antiguos y lectura tolerante ────────────────
  {
    const link = stored({ ...island, supplyAlternative: 'no_comparison' });
    delete link.summary.annualUnservedKWh;
    delete link.summary.batteryBackupAutonomyHours;
    const section = renderProposalPage(link).split('data-savings-basis="no_comparison"')[1] ?? '';
    assert.equal((section.split('</section>')[0].match(/Sin dato/g) ?? []).length, 2, 'energía no servida y autonomía sin dato');
    const noBattery = renderProposalPage(stored({ ...island, supplyAlternative: 'no_comparison' }, 'legacy', { hasBattery: false, batteries: [] }));
    assert.ok(/Sin baterías/.test(noBattery.split('data-savings-basis="no_comparison"')[1] ?? ''));
    // Enlace antiguo sin `calculationSnapshot` ni campos nuevos: igual que siempre (retorno visible).
    const legacy = stored({});
    delete legacy.calculationSnapshot;
    const legacyHtml = renderProposalPage(legacy);
    assert.ok(/Payback/.test(legacyHtml) && legacyHtml.includes('id="cumulativeChart"') && !legacyHtml.includes('data-savings-basis'));
    // Un valor desconocido ya almacenado (no pasó por la validación actual) se lee como tarifa.
    assert.equal(renderProposalPage(stored({ ...island, supplyAlternative: 'planta' })), tariffHtml);
  }

  // ── Validación de la publicación ───────────────────────────────────────────────────────────
  const payload = (rates: Record<string, unknown>) => {
    const { project: p, summary, calculationSnapshot } = stored(rates);
    return { project: p, summary, validityDays: 7, calculationSnapshot };
  };
  for (const rates of [
    {}, island, { ...island, supplyAlternative: 'utility_tariff' }, { ...island, supplyAlternative: 'no_comparison' },
    { ...island, supplyAlternative: 'generator' }, { ...island, supplyAlternative: 'generator', generatorCostPerKWh: 0.385 },
    { ...island, supplyAlternative: 'generator', generatorCostPerKWh: 25 }, // alto: advertencia en el dock, no un límite
  ]) assert.doesNotThrow(() => parseSharePayload(payload(rates)), JSON.stringify(rates));
  for (const rates of [
    { ...island, supplyAlternative: 'planta' }, { ...island, supplyAlternative: 3 }, { ...island, supplyAlternative: null },
    { ...island, generatorCostPerKWh: -1 }, { ...island, generatorCostPerKWh: '0.4' }, { ...island, generatorCostPerKWh: null },
    // Mismo predicado que la app: 0 no es un costo (el escritorio omite un costo inválido al publicar).
    { ...island, supplyAlternative: 'generator', generatorCostPerKWh: 0 }, { ...island, generatorCostPerKWh: 5000 },
  ]) assert.throws(() => parseSharePayload(payload(rates)), (error: unknown) => error instanceof RequestValidationError && (rates.generatorCostPerKWh === undefined || /mayor que 0/.test(error.message)), JSON.stringify(rates));
  // El resumen sin comparación (flujo vacío, ceros) es publicable.
  assert.doesNotThrow(() => parseSharePayload(payload({ ...island, supplyAlternative: 'no_comparison' })));

  // ── Aislado × régimen SIE-007-2026: la publicación acepta la combinación y el visor no habla del cargo ─────────
  for (const alternative of [{}, { supplyAlternative: 'generator', generatorCostPerKWh: 0.385 }, { supplyAlternative: 'no_comparison' }]) {
    const rates = { ...island, tariffCode: 'BTS1', ...alternative, netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 };
    assert.doesNotThrow(() => parseSharePayload(payload(rates)), JSON.stringify(alternative));
    for (const mode of ['legacy', 'self_consumption'] as const) {
      const html = renderProposalPage(stored(rates, mode));
      assert.ok(!/cargo por uso de la red se descuenta|RD\$3\.78/.test(html), `${mode} ${JSON.stringify(alternative)}: sin cargo por uso de red`);
      assert.ok(html.includes('data-grid-connection="off_grid"'));
    }
  }
  assert.throws(() => parseSharePayload(payload({ ...island, netMeteringRegime: 'otro' })), RequestValidationError);
});

/*
 * Inyección cero en el visor web: el sistema es de autoconsumo, no envía energía a la red. La tabla mensual no lleva
 * columna de inyección neta y los textos hablan de autoconsumo e independencia; conectado a red no cambia.
 */
test('inyección cero: sin columna de inyección neta y con textos de autoconsumo', () => {
  const months = Array.from({ length: 12 }, (_, i) => ({ month: `M${i + 1}`, consumptionKWh: 800, productionKWh: 700, solarSelfConsumedKWh: 650, netExportCreditKWh: 0, gridExportedKWh: 0, effectiveSavedKWh: 650, batteryContributionKWh: 0 }));
  function proposal(rates: Record<string, unknown>): any {
    return {
      calculationSnapshot: { mode: 'self_consumption' },
      id: 'cero', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400 * 1000).toISOString(), validityDays: 7,
      project: {
        id: 'p', client: { name: 'Cliente Cero', projectId: 'SP-3', quoteNumber: 'C-3', province: 'Santo Domingo' },
        specs: { panelCount: 10, panelPowerW: 600, hasBattery: false, showSelfConsumptionBreakdown: true },
        rates: { distributor: 'EDESUR', tariffCode: 'BTS1', ...rates }, financials: {},
      },
      summary: { systemCapacityKWp: 6, annualConsumptionKWh: 9600, annualProductionKWh: 8400, energyCoveragePct: 87.5, grossInvestmentUSD: 10000, monthlyBreakdown: months },
    };
  }

  const zero = renderProposalPage(proposal({ gridConnection: 'zero_export', isZeroExport: true }));
  const legacyZero = renderProposalPage(proposal({ isZeroExport: true }));
  const grid = renderProposalPage(proposal({ gridConnection: 'grid_export' }));

  for (const html of [zero, legacyZero]) {
    assert.ok(!html.includes('Inyección neta (kWh)'), 'inyección cero: sin columna de inyección neta');
    assert.ok(/autoconsumo y reduce la dependencia de la red/.test(html), 'inyección cero: texto de autoconsumo e independencia');
    assert.ok(!/Medición Neta/.test(html), 'inyección cero: sin medición neta en los textos por defecto');
  }
  assert.ok(grid.includes('Inyección neta (kWh)'), 'conectado a red: la columna se mantiene');

  // Columnas alineadas: la cabecera, cada fila y el total tienen la misma cantidad de celdas en cada modo.
  const cellCounts = (html: string) => {
    const start = html.lastIndexOf('<table', html.indexOf('Autoconsumo (kWh)'));
    const table = html.slice(start, html.indexOf('</table>', start));
    return [...table.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((row) => (row[0].match(/<t[hd][\s>]/g) || []).length);
  };
  for (const [html, cells] of [[zero, 6], [legacyZero, 6], [grid, 7]] as const) {
    const counts = cellCounts(html);
    assert.ok(counts.length >= 14, `cabecera, 12 meses y total: ${counts.length}`);
    assert.ok(counts.every((n) => n === cells), `celdas por fila: ${counts.join(',')}`);
  }

  // Apagón sin baterías: la nota no presenta el sistema como «de inyección».
  const outage = energyFlowScenarios({ hybrid: false, isZeroExport: true, gridConnection: 'zero_export', systemCapacityKWp: 6, annualConsumptionKWh: 9000, totalBESSKWh: 0 }).find((s) => s.mode === 'outage');
});
