// Distribuidora por provincia: una tabla pura en el dominio y la misma precedencia en la fábrica única, «Nueva simulación», el
// asistente y los agentes. Nunca reescribe lo guardado: si la provincia cambia, se avisa y se ofrece.
import assert from 'node:assert/strict';
import { useSimulationStore } from '../store/useSimulationStore';
import { RD_PROVINCES } from '../data/rdProvinces';
import { DEFAULT_SIMULATION_SETTINGS } from '../store/defaultSimulationSettings';
import { DEFAULT_RD_TARIFF_MATRIX } from '../data/rdTariffs';
import { createNewProposal } from '../domain/newProposal';
import { distributorMismatch, distributorsForProvince, resolveDistributor } from '../domain/provinceDistributors';
import { executeAssistantToolset } from '../features/agentTools/appAssistant/toolset';
import { assistantOwner } from '../features/assistant/tools';
import { projectOf, resetEvalStore, seedFreshProposal } from '../../scripts/qa/assistantEvalHarness';
import type { UtilityDistributor } from '../types/tariffs';

const named = (prefix: string) => RD_PROVINCES.find((p) => p.name.startsWith(prefix))!.name;
const SD = named('Santo Domingo'), STI = named('Santiago'), ALT = named('La Altagracia'), BAR = named('Barahona');

// ── La tabla ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const EXPECTED: Record<string, string[]> = {
  EDENORTE: ['Santiago', 'La Vega', 'Duarte', 'Puerto Plata', 'Espaillat', 'María Trinidad Sánchez', 'Monseñor Nouel', 'Sánchez Ramírez', 'Valverde', 'Santiago Rodríguez', 'Monte Cristi', 'Samaná', 'Hermanas Mirabal', 'Dajabón'],
  EDESUR: ['San Cristóbal', 'San José de Ocoa', 'Azua', 'San Juan', 'Elías Piña', 'Baoruco', 'Independencia', 'Barahona', 'Pedernales', 'Peravia'],
  EDEESTE: ['Monte Plata', 'Hato Mayor', 'San Pedro de Macorís', 'El Seibo', 'La Romana'],
};
let checked = 0;
for (const [distributor, provinces] of Object.entries(EXPECTED)) for (const province of provinces) {
  const matches = RD_PROVINCES.filter((p) => p.name === province || p.name.startsWith(`${province} (`));
  assert.equal(matches.length, 1, `${province} está en RD_PROVINCES`);
  assert.deepEqual(distributorsForProvince(matches[0].name), [distributor], province);
  checked++;
}
assert.deepEqual(distributorsForProvince(SD), ['EDEESTE', 'EDESUR']);
assert.deepEqual(distributorsForProvince(ALT), ['EDEESTE', 'CEPM']);
assert.equal(checked + 2, RD_PROVINCES.length, 'todas las provincias tienen distribuidora');
assert.deepEqual(distributorsForProvince('Provincia escrita a mano'), [], 'lo desconocido no se adivina');

// ── Precedencia ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const pick = (province: string | undefined, settings: UtilityDistributor, requested?: UtilityDistributor) => {
  const r = resolveDistributor({ requested, province, settings });
  return [r.distributor, r.reason, r.alternatives.join()];
};
assert.deepEqual(pick(STI, 'EDEESTE'), ['EDENORTE', 'province', '']);
assert.deepEqual(pick(STI, 'EDEESTE', 'EDESUR'), ['EDESUR', 'requested', ''], 'lo que dice el usuario o la factura manda');
assert.deepEqual(pick(SD, 'EDESUR'), ['EDESUR', 'settings', 'EDEESTE'], 'Ajustes, si sirve en la provincia');
assert.deepEqual(pick(SD, 'EDENORTE'), ['EDEESTE', 'province', 'EDESUR']);
assert.deepEqual(pick(ALT, 'CEPM'), ['CEPM', 'settings', 'EDEESTE']);
assert.deepEqual(pick(undefined, 'EDENORTE'), ['EDENORTE', 'settings', ''], 'sin provincia indicada, la distribuidora de Ajustes');

// ── Fábrica única: distribuidora, tarifa, precio y régimen a la vez ──────────────────────────────────────────────────────────
const build = (client: Parameters<typeof createNewProposal>[0]['client'], source: 'menu' | 'assistant' | 'agent' = 'menu') => createNewProposal({
  source, defaults: DEFAULT_SIMULATION_SETTINGS, tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, client, identity: { id: 'x', now: '2026-12-06T00:00:00.000Z', sequence: { projectId: 'P', quoteNumber: 'Q' } },
});
for (const source of ['menu', 'assistant', 'agent'] as const) {
  const p = build({ province: STI }, source);
  assert.deepEqual([p.rates.distributor, p.client.distributor], ['EDENORTE', 'EDENORTE'], source);
  const explicit = build({ province: STI, distributor: 'EDENORTE' }, source);
  assert.deepEqual(p.rates, explicit.rates, 'tarifa, precio, fila y cargo son los de pedirla expresamente');
}
assert.equal(build({ province: ALT, distributor: 'CEPM' }).rates.distributor, 'CEPM');
assert.equal(build({}).rates.distributor, DEFAULT_SIMULATION_SETTINGS.defaultDistributor);

// ── Menú y asistente coinciden ───────────────────────────────────────────────────────────────────────────────────────────────
const store = useSimulationStore;
let seq = 0;
const call = async (name: string, args: Record<string, unknown>) =>
  await executeAssistantToolset({ name, args }, { source: 'app-assistant', owner: assistantOwner(), turnId: 't', callId: `c${++seq}` }) as any;
resetEvalStore();
store.getState().createNewProject({ name: 'Menú', province: BAR });
const menu = projectOf(store.getState().activeProjectId);
const made = await call('create_proposal', { clientName: 'Asistente', province: 'Barahona' });
assert.deepEqual([menu.rates.distributor, menu.rates.tariffCode], ['EDESUR', projectOf(made.proposalId).rates.tariffCode]);
assert.equal(projectOf(made.proposalId).rates.distributor, 'EDESUR');
assert.equal(made.warnings.some((w: string) => /asumi/i.test(w)), false, 'una sola distribuidora posible: nada que avisar');
// Donde sirven varias, el resultado dice cuál se asumió y cuál es la otra.
const capital = await call('create_proposal', { clientName: 'Capital', province: 'Santo Domingo' });
assert.match(capital.warnings.join(' '), /EDEESTE.*EDESUR/);
assert.doesNotMatch((await call('create_proposal', { province: 'Santo Domingo', distributor: 'EDESUR' })).warnings.join(' '), /asumi/i);
// El código tarifario se valida con la distribuidora resuelta, no con la de Ajustes.
store.setState({ tariffMatrix: DEFAULT_RD_TARIFF_MATRIX, defaultSimulationSettings: { ...DEFAULT_SIMULATION_SETTINGS, defaultDistributor: 'CEPM', defaultTariffCode: 'RBT-1' } });
assert.equal((await call('create_proposal', { province: 'Santiago', tariffCode: 'BTS1' })).status, 'applied');

// ── Cambiar la provincia después: avisa y ofrece, no cambia sola ─────────────────────────────────────────────────────────────
resetEvalStore();
const id = await seedFreshProposal();
assert.equal(distributorMismatch({ province: SD, distributor: 'EDEESTE' }), null);
assert.deepEqual(distributorMismatch({ province: STI, distributor: 'EDEESTE' })?.suggested, 'EDENORTE');
assert.equal(distributorMismatch({ province: 'A mano', distributor: 'EDEESTE' }), null);
const moved = await call('edit_proposal', { proposalId: id, ops: [{ op: 'set', path: 'client.province', valueJson: JSON.stringify(STI) }] });
assert.equal(projectOf(id).rates.distributor, 'EDEESTE', 'no se cambia en silencio');
assert.match(moved.warnings.join(' '), /EDEESTE.*Santiago.*EDENORTE/);
assert.doesNotMatch(moved.warnings.join(' '), /[a-z]+_[a-z]+|dilo|pregunta si/, 'el aviso sale en la tarjeta: sin herramientas ni órdenes al modelo');
const both = await call('edit_proposal', { proposalId: id, ops: [{ op: 'set_tariff', distributor: 'EDENORTE' }] });
assert.equal(projectOf(id).rates.distributor, 'EDENORTE');
assert.doesNotMatch(both.warnings.join(' '), /no da servicio/);
// Un cambio que no toca ni provincia ni distribuidora no repite el aviso.
await call('edit_proposal', { proposalId: id, ops: [{ op: 'set_tariff', distributor: 'EDESUR' }] });
assert.doesNotMatch((await call('edit_proposal', { proposalId: id, ops: [{ op: 'set_margin_pct', pct: 33 }] })).warnings.join(' '), /no da servicio/);
console.log('distribuidora por provincia: OK');
