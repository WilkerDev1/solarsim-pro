import assert from 'node:assert/strict';
import { renderProposalPage } from '../src/template';
import { parseSharePayload } from '../src/validation';

// Enlace nuevo (`issuerSchema`): la misma regla que el PDF (docs/COMPANY_CENTER.md), un dato de la empresa ausente usa el
// integrado; vacío, alguien lo quitó. Enlace ya compartido (sin marca): se ve exactamente como el día que se publicó, porque
// 2.17.1 y 2.18.0 guardaban `''` también para lo que nunca se envió.
const page = (customization: Record<string, unknown>, issuerSchema?: number): string => renderProposalPage({
  id: 'marca', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400_000).toISOString(), validityDays: 7,
  project: {
    id: 'p', client: { name: 'Cliente', projectId: 'SP-1', quoteNumber: 'C-1', province: 'Santiago', distributor: 'EDENORTE' },
    specs: { panelCount: 10, panelPowerW: 600, panelBrandModel: 'Panel', inverterCount: 1, inverterBrandModel: 'Inversor', hasBattery: false },
    rates: { distributor: 'EDENORTE', tariffCode: 'BTS1' }, financials: {}, customization,
  },
  summary: { systemCapacityKWp: 6, annualConsumptionKWh: 9000, annualProductionKWh: 9500, energyCoveragePct: 100, grossInvestmentUSD: 10000, itbisSavedUSD: 900, ley5707CreditUSD: 2000, monthlyBreakdown: [] },
  calculationSnapshot: { mode: 'legacy', capturedAt: new Date().toISOString(), organizationId: 'o', policyVersion: 1, ...(issuerSchema ? { issuerSchema } : {}) },
} as any);
const footer = (customization: Record<string, unknown>, issuerSchema?: number) => page(customization, issuerSchema).match(/<!-- FOOTER OFFICIAL INFORMATION -->([\s\S]*?)<p class="text-\[11px\]/)![1].replace(/<[^>]+>/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean);

assert.deepEqual(footer({ companyName: 'ELECTSUN SRL' }, 1), ['ELECTSUN SRL — El sol a tu favor', 'Calle Ercilia Pepín #1, Plaza Toledo | Local 307 | Arroyo Manzano | Santo Domingo, RD | electsun.net'], 'ausentes: los integrados, también la dirección');
assert.deepEqual(footer({ companyName: 'Otra SRL', companySlogan: '', companyFooterText: '', companyRnc: '', companyWebsite: '' }, 1), ['Otra SRL'], 'quitados: ni lema, ni guion suelto, ni dirección de relleno');
assert.deepEqual(footer({ companyName: 'Otra SRL', companySlogan: 'Lema propio', companyFooterText: 'Calle 1', companyRnc: '101' }, 1), ['Otra SRL — Lema propio', 'Calle 1', 'RNC: 101']);
// Los ya compartidos.
const legacyAddress = 'Santiago, República Dominicana | electsun.net';
assert.deepEqual(footer({ companyName: 'ELECTSUN SRL', companySlogan: '', companyFooterText: '', companyRnc: '', companyWebsite: '' }), ['ELECTSUN SRL — El sol a tu favor', legacyAddress], 'publicado por 2.18.0 sin lema: conserva el de siempre y la provincia del cliente');
assert.deepEqual(footer({ companyName: 'ELECTSUN SRL' }), ['ELECTSUN SRL — El sol a tu favor', legacyAddress], 'sin dirección: no estrena la de Electsun');
assert.deepEqual(footer({ companyWebsite: 'otra.do' }), ['electsun — El sol a tu favor', 'Santiago, República Dominicana | otra.do']);
assert.deepEqual(footer({ companyName: 'Otra SRL', companySlogan: 'Lema', companyFooterText: 'Calle 1', companyRnc: '101' }), ['Otra SRL — Lema', 'Calle 1', 'RNC: 101']);

// El Worker guarda la marca y rechaza una que no conoce: no sabría con qué regla enseñarla.
const payload = (issuerSchema: unknown) => ({
  project: { id: 'p', client: { name: 'C' }, specs: {}, rates: {}, financials: {}, customization: {} }, validityDays: 7,
  summary: { monthlyBreakdown: Array.from({ length: 12 }, () => ({ consumptionKWh: 1, productionKWh: 1 })), cashFlow25Years: [] },
  calculationSnapshot: { mode: 'legacy', capturedAt: new Date().toISOString(), organizationId: 'o', policyVersion: 1, ...(issuerSchema === undefined ? {} : { issuerSchema }) },
});
assert.equal(parseSharePayload(payload(1)).calculationSnapshot.issuerSchema, 1);
assert.equal(parseSharePayload(payload(undefined)).calculationSnapshot.issuerSchema, undefined, 'un cliente 2.18.0 sigue publicando');
for (const unknown of ['1', 2, 0, null]) assert.throws(() => parseSharePayload(payload(unknown)), /emisor/);
console.log('Datos de la empresa en el visor: ausente = integrado, vacío = quitado.');
