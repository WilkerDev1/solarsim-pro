import assert from 'node:assert/strict';
import { renderProposalPage } from '../src/template';

// La misma regla que el PDF (docs/COMPANY_CENTER.md): un dato de la empresa ausente usa el integrado; vacío, alguien lo quitó.
const page = (customization: Record<string, unknown>): string => renderProposalPage({
  id: 'marca', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400_000).toISOString(), validityDays: 7,
  project: {
    id: 'p', client: { name: 'Cliente', projectId: 'SP-1', quoteNumber: 'C-1', province: 'Santiago', distributor: 'EDENORTE' },
    specs: { panelCount: 10, panelPowerW: 600, panelBrandModel: 'Panel', inverterCount: 1, inverterBrandModel: 'Inversor', hasBattery: false },
    rates: { distributor: 'EDENORTE', tariffCode: 'BTS1' }, financials: {}, customization,
  },
  summary: { systemCapacityKWp: 6, annualConsumptionKWh: 9000, annualProductionKWh: 9500, energyCoveragePct: 100, grossInvestmentUSD: 10000, itbisSavedUSD: 900, ley5707CreditUSD: 2000, monthlyBreakdown: [] },
} as any);
const footer = (customization: Record<string, unknown>) => page(customization).match(/<!-- FOOTER OFFICIAL INFORMATION -->([\s\S]*?)<p class="text-\[11px\]/)![1].replace(/<[^>]+>/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean);

assert.deepEqual(footer({ companyName: 'ELECTSUN SRL' }), ['ELECTSUN SRL — El sol a tu favor', 'Calle Ercilia Pepín #1, Plaza Toledo | Local 307 | Arroyo Manzano | Santo Domingo, RD | electsun.net'], 'ausentes: los integrados, también la dirección');
assert.deepEqual(footer({ companyName: 'Otra SRL', companySlogan: '', companyFooterText: '', companyRnc: '', companyWebsite: '' }), ['Otra SRL'], 'quitados: ni lema, ni guion suelto, ni dirección de relleno');
assert.deepEqual(footer({ companyName: 'Otra SRL', companySlogan: 'Lema propio', companyFooterText: 'Calle 1', companyRnc: '101' }), ['Otra SRL — Lema propio', 'Calle 1', 'RNC: 101']);
console.log('Datos de la empresa en el visor: ausente = integrado, vacío = quitado.');
