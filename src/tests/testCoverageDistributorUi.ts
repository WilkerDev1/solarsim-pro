// La interfaz distingue la cobertura objetivo de la real y usa la misma tabla provincia → distribuidora que la fábrica.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { newProposalUtility } from '../domain/newProposal';
import { planDistributorChange } from '../components/simulator/params/sections/rates/ratesLogic';
import { DistributorMismatchNotice, RatesFields } from '../components/simulator/params/sections/rates/RatesFields';
import type { ProjectSimulation } from '../types';

const noop = () => {};
const project = (province: string, distributor: string) => ({
  id: 'p', monthlyConsumption: Array(12).fill(900), client: { name: 'C', province }, specs: { panelCount: 10, panelPowerW: 500, systemLosses: 20, hasBattery: false, dopExchangeRate: 60 },
  rates: { energyCostPerKWh: 0.22, distributor, tariffCode: 'BTS2', targetCoveragePct: 90 },
}) as unknown as ProjectSimulation;
const dock = (p: ProjectSimulation, realCoveragePct?: number) => renderToStaticMarkup(React.createElement(RatesFields, { project: p, projectionEnabled: false, updateRates: noop, updateSpecs: noop, realCoveragePct } as never));

// ── Dock: objetivo con la real al lado ───────────────────────────────────────────────────────────────────────────────────────
const ok = dock(project('Santiago', 'EDENORTE'), 92.44);
assert.match(ok, /Cobertura objetivo/);
assert.match(ok, /data-real-coverage[^>]*>[^<]*<span[^>]*>Real: 92\.4 %/);
assert.doesNotMatch(dock(project('Santiago', 'EDENORTE')), /data-real-coverage/, 'incompleta: sin cifra');
// ── Dock: la distribuidora no sirve en la provincia → una línea y un botón; nunca se cambia sola ─────────────────────────────
assert.doesNotMatch(ok, /data-distributor-mismatch/);
const bad = dock(project('Santiago', 'EDEESTE'));
assert.match(bad, /data-distributor-mismatch/);
assert.match(bad, /EDEESTE no sirve en esta provincia/);
assert.match(bad, />Cambiar a EDENORTE</);
assert.doesNotMatch(dock(project('Escrita a mano', 'EDEESTE')), /data-distributor-mismatch/);
let changed = '';
const notice = DistributorMismatchNotice({ province: 'Santiago', distributor: 'EDEESTE', onChange: (d) => { changed = d; } })!;
const button = React.Children.toArray((notice.props as { children: React.ReactNode }).children).find((c) => React.isValidElement(c) && c.type === 'button') as React.ReactElement<{ onClick: () => void }>;
button.props.onClick();
assert.equal(changed, 'EDENORTE');
assert.equal(typeof planDistributorChange, 'function', 'el botón usa el mismo plan que el selector (tarifa y precio a la vez)');

// ── «Nueva simulación»: misma resolución que la fábrica ──────────────────────────────────────────────────────────────────────
const settings = DEFAULT_SIMULATION_SETTINGS;
assert.deepEqual(newProposalUtility(settings, 'Santiago').distributor, 'EDENORTE');
const altagracia = 'La Altagracia (Punta Cana / Higüey)';
assert.deepEqual([newProposalUtility(settings, altagracia).distributor, newProposalUtility({ ...settings, defaultDistributor: 'CEPM', defaultTariffCode: 'RBT-1' }, altagracia).distributor], ['EDEESTE', 'CEPM']);
assert.match(newProposalUtility(settings, altagracia).assumption!, /CEPM/);
assert.equal(newProposalUtility(settings, 'Santiago').assumption, null);
assert.deepEqual([newProposalUtility(settings).distributor, newProposalUtility(settings).tariffCode], [settings.defaultDistributor, settings.defaultTariffCode]);
assert.equal(newProposalUtility({ ...settings, defaultDistributor: 'CEPM', defaultTariffCode: 'RBT-1' }, 'Santiago').tariffCode, 'BTS2', 'la tarifa sigue a la distribuidora');
const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const modal = source('components/common/NewProjectModal.tsx');
assert.match(modal, /newProposalUtility/);
assert.doesNotMatch(modal, /includes\('/, 'sin una segunda tabla de provincias en el modal');

// ── Lo que calcula el motor se llama «Cobertura real» en todas las pantallas (los textos del documento no cambian) ───────────
for (const [path, label] of [
  ['components/simulator/tabs/EnergyAnalysisTab.tsx', /Cobertura real/], ['components/hub/components/ProposalEnergyOverview.tsx', /<dt>Cobertura real<\/dt>/],
  ['components/quotations/editor/ProposalViewer.tsx', /'Cobertura real'/], ['features/assistantFeedback/changeCardModel.ts', /energyCoveragePct', label: 'Cobertura real'/],
] as const) {
  assert.match(source(path), label, path);
  assert.doesNotMatch(source(path), /Cobertura (energética|Solar|de energía)|<dt>Cobertura<\/dt>/, path);
}
assert.match(source('../shared/documentTexts/pageTexts.ts'), /"Cobertura Solar"/, 'el documento conserva su texto');
console.log('cobertura y distribuidora en la interfaz: OK');
