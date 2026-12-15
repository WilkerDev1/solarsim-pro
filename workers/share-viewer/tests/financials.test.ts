import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderProposalPage } from '../src/template';
import { proposalMetadata } from '../src/proposalRepository';
import { parseSharePayload, RequestValidationError } from '../src/validation';
import { LEGACY_MIRROR_FIELDS, EQUIPMENT_FALLBACK_NAME } from '../../../shared/equipment';
import { PAYBACK_NOT_REACHED_LABEL, IRR_NOT_APPLICABLE_LABEL } from '../../../shared/returnIndicators';
import { FACTORY_GRID_USE_CHARGES, publishedNetMeteringRates } from '../../../shared/netMetering';
import { DEFAULT_RD_TARIFF_MATRIX, referenceBillingTariff } from '../../../src/data/rdTariffs';
import { BENCHMARK_PROJECT } from '../../../src/engine/referenceCase';
import { calculateProjectFinancialSummary } from '../../../src/engine/financeEngine';
import { asJson, BASE_SPECS, sharePayload, storedLink, TAX_FINANCIALS } from './fixtures';

/** Amounts, discounts, return indicators, hidden items, resolved assumptions, net metering and equipment readers. */

const marginSpecs = { ...BASE_SPECS, saleMarginMultiplier: 1.5 };

test('descuento: fila DESCUENTO, monto, total de lista con ITBIS e inversión neta', () => {
  const link = storedLink({
    id: 'proj-test', client: { name: 'Cliente Prueba Descuento', projectId: 'SP-2026-TEST', quoteNumber: 'C-9999', province: 'Santo Domingo' },
    specs: { panelCount: 20, panelPowerW: 600, panelBrandModel: 'Canadian Solar 600W', inverterCount: 1, inverterCapacityKW: 10, inverterBrandModel: 'Luxpower 10k', hasBattery: false },
    rates: { distributor: 'EDEESTE', tariffCode: 'BTS1' },
    financials: { ...TAX_FINANCIALS, customDiscounts: [{ id: 'disc-1', description: 'Cierre especial aniversario', type: 'fixed', value: 1500, target: 'general' }] },
  }, { systemCapacityKWp: 12, annualConsumptionKWh: 15000, annualProductionKWh: 18000, energyCoveragePct: 120, listGrossInvestmentUSD: 14000, totalDiscountUSD: 1500, equipmentDiscountUSD: 0, grossInvestmentUSD: 12500, itbisSavedUSD: 1800, ley5707CreditUSD: 4000, commercialPreTaxSubtotalUSD: 12500 });
  const html = renderProposalPage(link);
  assert.ok(html.includes('DESCUENTO:') && !html.includes('DESCUENTO COMERCIAL'), 'Contiene "DESCUENTO:" y no "DESCUENTO COMERCIAL"');
  assert.ok(html.includes('- US$ 1,500.00'), 'monto de descuento formateado');
  assert.ok(html.includes('US$ 15,800.00'), 'TOTAL GENERAL: lista 14,000 + ITBIS 1,800');
  assert.ok(html.includes('US$ 12,500.00'), 'TOTAL GENERAL (CON LEY 57-07): inversión neta');
  const noDiscount = renderProposalPage({ ...link, summary: { ...link.summary, totalDiscountUSD: 0, listGrossInvestmentUSD: 12500 } });
  assert.ok(!noDiscount.includes('DESCUENTO:'), 'sin descuentos, la fila DESCUENTO no se renderiza');
});

test('enlaces sin customItemsNonExoneratedITBISUSD recalculan el ITBIS con las reglas del motor', () => {
  // Legacy flag: applyITBIS=false meant ITBIS is charged; the item keeps the default margin.
  const html = renderProposalPage(storedLink({
    client: { name: 'Cliente antiguo', projectId: 'SP-OLD', quoteNumber: 'C-1', province: 'Santiago' }, specs: marginSpecs,
    financials: { ...TAX_FINANCIALS, customItems: [{ id: 'x', description: 'Herrajes', quantity: 2, unit: 'UD', unitPriceUSD: 100, applyITBIS: false }] },
  }));
  // 2 × 100 × 1.5 = 300 sale price → 18% ITBIS = 54 charged → pre-tax subtotal 10,000 − 54.
  assert.ok(html.includes('US$ 9,946.00'), 'Legacy fallback charges ITBIS on the non-exempt item at its sale price');
});

test('sin retorno en la vida útil: «No se recupera» / «No aplica»; resumen sin marcas como siempre', () => {
  const cashFlow = Array.from({ length: 25 }, (_, i) => ({ year: i + 1, productionKWh: 1000, savingsUSD: -100, taxCreditUSD: 0, netCashFlowUSD: -100, cumulativeCashFlowUSD: -10000 - 100 * (i + 1) }));
  const page = (flags: Record<string, unknown>) => renderProposalPage(storedLink({ specs: marginSpecs }, { paybackYears: 25, irrPct: 12206.6, cashFlow25Years: cashFlow, ...flags }));
  const never = page({ paybackReached: false, irrDefined: false });
  assert.ok(never.includes(PAYBACK_NOT_REACHED_LABEL), 'payback: no se recupera');
  assert.ok(never.includes(IRR_NOT_APPLICABLE_LABEL), 'TIR: no aplica');
  assert.ok(!never.includes('12206.6'), 'nunca la TIR sin converger');
  assert.ok(!never.includes('Retorno: 25.0 años'), 'sin fila de retorno');
  assert.ok(!/25\s*⭐/.test(never), 'el año 25 no se marca como año de retorno en la tabla a 25 años');
  const legacy = page({});
  assert.ok(legacy.includes('12206.6%') && legacy.includes('Retorno: 25.0 años'), 'resumen sin marcas: como hasta ahora');
  assert.ok(!legacy.includes(PAYBACK_NOT_REACHED_LABEL));
});

test('ítems «oculto en factura»: se cobran, pero no se listan', () => {
  const VISIBLE = 'Herrajes de montaje especiales';
  const HIDDEN = 'Comision de venta confidencial';
  // Sin customItemsNonExoneratedITBISUSD: el visor recalcula el ITBIS con TODOS los ítems, ocultos o no.
  const proposal = (hideInQuotation?: unknown) => storedLink({
    specs: marginSpecs,
    financials: { ...TAX_FINANCIALS, customItems: [
      { id: 'a', description: VISIBLE, quantity: 2, unit: 'UD', unitPriceUSD: 100, exonerateITBIS: true },
      { id: 'fee', description: HIDDEN, quantity: 1, unit: 'GL', unitPriceUSD: 400, exonerateITBIS: false, ...(hideInQuotation === undefined ? {} : { hideInQuotation }) },
    ] },
  });
  const visible = renderProposalPage(proposal(false));
  const hidden = renderProposalPage(proposal(true));
  assert.ok(visible.includes(HIDDEN) && visible.includes(VISIBLE), 'visible: se listan ambas filas');
  assert.ok(renderProposalPage(proposal(undefined)).includes(HIDDEN), 'enlaces sin el campo siguen listando el ítem');
  assert.ok(!hidden.includes(HIDDEN), 'el HTML no contiene la descripción del ítem oculto');
  assert.ok(hidden.includes(VISIBLE), 'las demás filas se siguen listando');
  // Los importes (sub-total, total, ITBIS Ley 57-07, precio por watt) no cambian: solo desaparece la fila.
  const withoutRows = (html: string) => html.replace(/<tr class="[^"]*">\s*<td[\s\S]*?<\/tr>/g, '').replace(/\s+/g, ' ');
  assert.equal(withoutRows(hidden), withoutRows(visible), 'fuera de las filas, el documento es idéntico');
  const amounts = (html: string) => [...html.matchAll(/US\$ [\d,]+\.\d{2}/g)].map((m) => m[0]);
  assert.deepEqual(amounts(hidden), amounts(visible));
  assert.ok(amounts(hidden).length >= 3);
  // 400 sin exonerar × 1.5 de margen = 600 → 18 % = 108 cobrados → sub-total 10,000 − 108.
  assert.ok(hidden.includes('US$ 9,892.00'), 'el ITBIS del ítem oculto se sigue descontando del sub-total');
  // El worker acepta el campo booleano y rechaza otros tipos (el resumen de prueba es mínimo: el campo se valida antes).
  const rejection = (value: unknown) => { try { parseSharePayload(proposal(value)); return ''; } catch (error) { assert.ok(error instanceof RequestValidationError); return error.message; } };
  assert.equal(rejection('si'), 'hideInQuotation debe ser booleano.');
  assert.equal(rejection(1), 'hideInQuotation debe ser booleano.');
  for (const accepted of [true, false, undefined]) assert.equal(rejection(accepted), 'El resumen debe incluir doce meses.', 'el ítem pasa y la validación sigue con el resumen');
});

/** ADR 0003: vigencia, retención de exportación y margen con las mismas reglas que la aplicación (`shared/assumptions.ts`). */
test('el visor usa los supuestos resueltos (vigencia, retención y margen)', () => {
  const proposal = (client: object, rates: object, validityDays?: number, specs: object = {}) => storedLink({
    client: { name: 'C', projectId: 'SP', quoteNumber: 'C-1', province: 'Santiago', ...client },
    specs: { hasBattery: false, ...specs }, rates: { distributor: 'EDENORTE', tariffCode: 'BTS1', ...rates },
    financials: { customItems: [{ id: 'a', description: 'H', quantity: 1, unitPriceUSD: 100, applyITBIS: false }] },
  }, {}, { validityDays });
  const validity = (html: string) => html.match(/Válido por (\d+) Días/)?.[1];
  const fee = (html: string) => html.match(/equivalente al (\d+(?:\.\d+)?)%/)?.[1];
  const subtotal = (html: string) => html.match(/US\$ [\d,]+\.\d\d/)?.[0];
  const none = renderProposalPage(proposal({}, {}));
  assert.equal(validity(none), '7', 'sin vigencia: 7 días');
  assert.equal(fee(none), '25', 'sin retención: 25 %');
  assert.equal(validity(renderProposalPage(proposal({}, {}, 9))), '9', 'la vigencia guardada en el enlace gana al default');
  assert.equal(validity(renderProposalPage(proposal({ quoteValidityDays: 0 }, {}, 9))), '9', 'vigencia 0 del proyecto = sin dato');
  assert.equal(validity(renderProposalPage(proposal({ quoteValidityDays: 14 }, {}, 9))), '14', 'la vigencia del proyecto gana');
  assert.equal(fee(renderProposalPage(proposal({}, { gridExportFeePct: 30 }))), '30');
  assert.equal(subtotal(renderProposalPage(proposal({}, {}, undefined, { saleMarginMultiplier: 0 }))), subtotal(none), 'margen 0 = sin dato (1.25)');
  assert.notEqual(subtotal(renderProposalPage(proposal({}, {}, undefined, { saleMarginMultiplier: 2 }))), subtotal(none), 'un margen propio se respeta');
});

/** Régimen de medición neta: campo opcional en `rates` y en el snapshot; enlaces antiguos iguales; desconocido → 400. */
test('régimen de medición neta opcional, enlaces antiguos intactos y valores desconocidos rechazados', () => {
  const payload = (rates: Record<string, unknown> = {}, snapshot: Record<string, unknown> = {}) => {
    const p = structuredClone(BENCHMARK_PROJECT);
    p.rates = { ...p.rates, distributor: 'EDESUR', tariffCode: 'BTS1', ...rates } as typeof p.rates;
    return asJson(sharePayload(p, calculateProjectFinancialSummary(p, 'legacy'), snapshot));
  };
  // 1. Sin el campo (enlace o cliente anterior): válido.
  assert.doesNotThrow(() => parseSharePayload(payload()), 'sin régimen');
  // 2. Con el régimen y el cargo: válido, y el resumen trae el cargo mensual.
  const sie = payload({ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 }, { netMeteringRegime: 'sie007_2026' });
  assert.doesNotThrow(() => parseSharePayload(sie));
  assert.ok(sie.summary.monthlyBreakdown.every((m: any) => typeof m.gridUseChargeUSD === 'number'));
  assert.doesNotThrow(() => parseSharePayload(payload({ netMeteringRegime: 'legacy_retention' }, { netMeteringRegime: 'legacy_retention' })));
  // 3. Valores desconocidos o no válidos: 400.
  for (const [rates, snapshot] of [
    [{ netMeteringRegime: 'sie007' }, {}],
    [{ netMeteringRegime: 7 }, {}],
    [{}, { netMeteringRegime: 'nuevo' }],
    [{ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: -1 }, {}],
    [{ netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: '3.78' }, {}],
    [{ netMeteringRegime: 'sie007_2026' }, { netMeteringRegime: 'legacy_retention' }],
  ] as const) assert.throws(() => parseSharePayload(payload(rates, snapshot)), RequestValidationError, JSON.stringify({ rates, snapshot }));
  const negativeCharge = payload({ netMeteringRegime: 'sie007_2026' });
  negativeCharge.summary.monthlyBreakdown[0].gridUseChargeUSD = -5;
  assert.throws(() => parseSharePayload(negativeCharge), RequestValidationError, 'cargo mensual negativo');

  // 4. Render: un enlace SIE-007 sin la nota publicada describe el cargo por kWh; uno antiguo conserva su texto.
  const stored = (rates: Record<string, unknown>, snapshot?: Record<string, unknown>) =>
    storedLink({ rates, customization: {} }, { year1SavingsUSD: 1234.56 }, { id: 'regime', createdAt: '2026-11-16T12:00:00.000Z', ...(snapshot ? { calculationSnapshot: snapshot } : {}) });
  const sieSnapshot = (mode = 'legacy') => ({ mode, capturedAt: '2026-11-16T12:00:00.000Z', organizationId: 'o', policyVersion: 1, netMeteringRegime: 'sie007_2026' });
  const sieHtml = renderProposalPage(stored({ distributor: 'EDENORTE', tariffCode: 'BTS1', gridExportFeePct: 25, netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 4.02 }, sieSnapshot()));
  assert.ok(sieHtml.includes('RD$4.02 por kWh inyectado'), 'nota SIE-007 con el valor');
  assert.ok(!sieHtml.includes('equivalente al 25% del valor de la energía excedente exportada'));
  const oldHtml = renderProposalPage(stored({ distributor: 'EDENORTE', tariffCode: 'BTS1', gridExportFeePct: 25 }));
  assert.ok(oldHtml.includes('equivalente al 25% del valor de la energía excedente exportada'), 'enlace antiguo: texto anterior');
  assert.ok(!oldHtml.includes('por kWh inyectado'));

  // 5. (G) Proyección de autoconsumo + SIE-007: la frase del cargo solo cuando aplica (BTS-1 sí; BTD e inyección cero no).
  const discount = 'el cargo por uso de la red se descuenta del ahorro';
  const withBreakdown = (rates: Record<string, unknown>) => { const s = stored(rates, sieSnapshot('self_consumption')); s.project.specs = { ...s.project.specs, showSelfConsumptionBreakdown: true }; return renderProposalPage(s); };
  const sieRates = { distributor: 'EDESUR', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 };
  assert.ok(withBreakdown({ ...sieRates, tariffCode: 'BTS1' }).includes(discount), 'BTS-1: se descuenta');
  const btdSC = withBreakdown({ ...sieRates, tariffCode: 'BTD' });
  assert.ok(btdSC.includes('data-energy-mode="self_consumption"') && !btdSC.includes(discount), 'BTD: sin cargo');
  assert.ok(!btdSC.includes('después de retención'), 'BTD en SIE-007: sin retención');
  assert.ok(!withBreakdown({ ...sieRates, tariffCode: 'BTS1', isZeroExport: true }).includes(discount), 'inyección cero: sin cargo');

  // 6. (H) Inmutabilidad: al publicar se materializan el régimen y el cargo efectivo en las tarifas del enlace, así un
  // cambio futuro del valor de fábrica no cambia la nota de un enlace publicado.
  assert.deepEqual(publishedNetMeteringRates({ distributor: 'EDESUR', tariffCode: 'BTS1', netMeteringRegime: 'sie007_2026' }), { distributor: 'EDESUR', tariffCode: 'BTS1', netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78 });
  assert.deepEqual(publishedNetMeteringRates({ distributor: 'EDESUR', tariffCode: 'BTS1' }), { distributor: 'EDESUR', tariffCode: 'BTS1' }, 'régimen anterior: sin campos nuevos');
  const published = stored(publishedNetMeteringRates({ distributor: 'EDESUR', tariffCode: 'BTS1', gridExportFeePct: 25, netMeteringRegime: 'sie007_2026' }));
  const factory = FACTORY_GRID_USE_CHARGES.EDESUR as { dopPerKWh: number };
  const originalCharge = factory.dopPerKWh;
  try {
    factory.dopPerKWh = 9.99; // nuevo trimestre
    assert.ok(renderProposalPage(published).includes('RD$3.78 por kWh inyectado'), 'el enlace conserva el cargo con el que se publicó');
  } finally {
    factory.dopPerKWh = originalCharge;
  }

  // 7. (I) Régimen solo en el snapshot (sin campo en rates): visor coherente con ese régimen, también en los supuestos.
  const snapshotOnly = renderProposalPage(stored({ distributor: 'EDENORTE', tariffCode: 'BTS1', gridExportFeePct: 25 }, sieSnapshot()));
  assert.ok(snapshotOnly.includes('RD$4.02 por kWh inyectado'), 'régimen del snapshot y cargo de fábrica de su distribuidora');

  // 8. (Fase 3) Facturación por bloques: el enlace publica la fila de la tarifa, la procedencia del precio y el desglose
  // mensual de la factura (solo números en el resumen); el visor no recalcula. Un snapshot anterior sin esos campos
  // se sigue aceptando y se ve igual que antes.
  const blockBilling = { netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 3.78, energyRateSource: 'reference', billingTariff: referenceBillingTariff(DEFAULT_RD_TARIFF_MATRIX, 'EDESUR', 'BTS1') };
  const blockPayload = payload(blockBilling, { netMeteringRegime: 'sie007_2026' });
  assert.ok(blockPayload.summary.monthlyBreakdown.every((m: any) => m.tariffBill && typeof m.tariffBill.netBilledKWh === 'number'), 'desglose de la factura en cada mes');
  assert.equal(typeof blockPayload.summary.annualCreditSettlementUSD, 'number');
  assert.doesNotThrow(() => parseSharePayload(blockPayload), 'enlace con facturación por bloques');
  const blockStored = stored(blockBilling, sieSnapshot());
  blockStored.summary = { ...blockStored.summary, annualCreditSettlementKWh: 0, annualCreditSettlementUSD: 0 };
  const { energyRateSource: _source, billingTariff: _tariff, ...phase2Rates } = blockBilling;
  assert.equal(renderProposalPage(blockStored), renderProposalPage(stored(phase2Rates, blockStored.calculationSnapshot)), 'los campos nuevos no cambian lo que muestra el visor: cifras guardadas, sin recalcular');
  const previousSnapshot = renderProposalPage(stored({ distributor: 'EDENORTE', tariffCode: 'BTS1', gridExportFeePct: 25, netMeteringRegime: 'sie007_2026', gridUseChargeDOPPerKWh: 4.02 }, sieSnapshot()));
  assert.equal(previousSnapshot, sieHtml, 'snapshot de la fase 2 (sin campos de la fase 3): mismo HTML');
});

/** ADR 0001: el visor lee equipos solo con `shared/equipment`; espejo antiguo, grupos y varios modelos se ven igual. */
test('equipos: enlaces antiguos (espejo), nuevos (grupos) y varios modelos muestran los mismos equipos', () => {
  const stored = (specs: Record<string, unknown>, extraSummary: Record<string, unknown> = {}) =>
    storedLink({ client: { name: 'Cliente Prueba', projectId: 'SP-1', quoteNumber: 'C-1', province: 'Santiago', distributor: 'EDENORTE' }, specs, customization: {} }, extraSummary, { id: 'equip-readers' });
  const oldSpecs = (extra: Record<string, unknown> = {}) => ({
    panelBrandModel: 'Panel Alfa', panelPowerW: 600, panelCount: 10, inverterBrandModel: 'Inversor Beta', inverterPowerKW: 5, inverterCount: 1,
    batteryBrandModel: 'Batería Gamma', batteryCapacityKWh: 5, batteryCount: 2, hasBattery: true, ...extra,
  });
  const groupSpecs = (extra: Record<string, unknown> = {}) => ({
    panels: [{ id: 'p1', brandModel: 'Panel Alfa', powerW: 600, count: 10, unitPriceUSD: 100 }],
    inverters: [{ id: 'i1', brandModel: 'Inversor Beta', powerKW: 5, count: 1, unitPriceUSD: 1000 }],
    batteries: [{ id: 'b1', brandModel: 'Batería Gamma', capacityKWh: 5, count: 2, unitPriceUSD: 800 }],
    hasBattery: true, ...extra,
  });
  const html = (specs: Record<string, unknown>, extraSummary?: Record<string, unknown>) => renderProposalPage(stored(specs, extraSummary));

  // 1-2. Enlace antiguo (solo espejo) y nuevo (solo grupos, sin espejo): mismo texto visible.
  assert.deepEqual(LEGACY_MIRROR_FIELDS.filter((key) => key in groupSpecs()), []);
  for (const [label, page] of [['espejo', html(oldSpecs())], ['grupos', html(groupSpecs())]]) {
    assert.ok(page.includes('10 Módulos Panel Alfa (600W)'), `${label}: frase de paneles`);
    assert.ok(page.includes('1 Inversor Inversor Beta (5 kW)') || page.includes('1 Inversor Beta (5 kW)'), `${label}: frase de inversor`);
    assert.ok(page.includes('2 Baterías Gamma (5 kWh)'), `${label}: frase de baterías`);
    assert.ok(page.includes('10.0 kWh'), `${label}: capacidad total del banco en la tarjeta`);
    assert.ok(page.includes('Panel Alfa') && page.includes('Batería Gamma (5 kWh)'), `${label}: tabla de equipos`);
  }
  assert.ok(html(groupSpecs()).includes('6.00 kWp'), 'kWp del resumen');
  // Sin resumen de kWp (enlaces muy antiguos) la potencia sale de los grupos o del espejo.
  for (const specs of [groupSpecs(), oldSpecs()]) {
    assert.ok(html(specs, { systemCapacityKWp: 0 }).includes('6.00 kWp'), 'kWp derivado de los equipos');
    assert.equal(proposalMetadata(stored(specs, { systemCapacityKWp: undefined }), 'https://x.invalid').systemKWp, 6);
  }

  // 3. Varios modelos: frases con el principal y «y N modelo(s) más»; la tabla lista todos.
  const two = html(groupSpecs({ panels: [{ id: 'p1', brandModel: 'Panel Alfa', powerW: 600, count: 10 }, { id: 'p2', brandModel: 'Panel Delta', powerW: 500, count: 2 }] }));
  assert.ok(two.includes('12 Módulos Panel Alfa (600W) y 1 modelo más'), 'dos modelos');
  assert.ok(two.includes('Panel Delta'), 'la tabla lista el segundo modelo');
  const three = html(groupSpecs({
    panels: [{ id: 'p1', brandModel: 'Panel Alfa', powerW: 600, count: 10 }, { id: 'p2', brandModel: 'Panel Delta', powerW: 500, count: 2 }, { id: 'p3', brandModel: 'Panel Épsilon', powerW: 400, count: 1 }],
    inverters: [{ id: 'i1', brandModel: 'Inversor Beta', powerKW: 5, count: 1 }, { id: 'i2', brandModel: 'Inversor Zeta', powerKW: 3, count: 1 }],
  }));
  assert.ok(three.includes('13 Módulos Panel Alfa (600W) y 2 modelos más'), 'tres modelos');
  assert.ok(three.includes('Panel Épsilon') && three.includes('Inversor Zeta'), 'la tabla lista todos los modelos');
  assert.ok(three.includes('2 Inversores Beta (5 kW) y 1 modelo más') || three.includes('2 Inversores Inversor Beta (5 kW) y 1 modelo más'), 'inversores');

  // 4. Nombres de reserva unificados con el módulo; el inversor sin potencia conserva 0.9 × kWp.
  const unnamed = html({ panels: [{ id: 'p', brandModel: '', powerW: 600, count: 10 }], inverters: [{ id: 'i', brandModel: '', powerKW: 0, count: 1 }], batteries: [{ id: 'b', brandModel: '', capacityKWh: 5, count: 1 }], hasBattery: true });
  assert.ok(unnamed.includes(`10 Módulos ${EQUIPMENT_FALLBACK_NAME.panel.replace(/^M[oó]dulos\s+/i, '')} (600W)`), 'nombre de reserva de paneles');
  assert.ok(unnamed.includes(EQUIPMENT_FALLBACK_NAME.inverter.replace(/^Inversor\s+/i, '')), 'nombre de reserva de inversor');
  assert.ok(unnamed.includes(EQUIPMENT_FALLBACK_NAME.battery.replace(/^Banco de Bater[ií]as\s+/i, '')), 'nombre de reserva de batería');
  // 5. Sin batería no se muestra el banco, haya o no grupos guardados.
  assert.ok(!html(groupSpecs({ hasBattery: false })).includes('Batería Gamma'), 'sin batería activa no hay banco');

  // 6. Validación: los grupos nuevos validan sus números; el espejo antiguo sigue aceptándose (sin JSON: NaN e Infinity llegan tal cual).
  assert.doesNotThrow(() => parseSharePayload(sharePayload({ specs: groupSpecs() })), 'grupos sin espejo');
  assert.doesNotThrow(() => parseSharePayload(sharePayload({ specs: oldSpecs() })), 'espejo antiguo');
  for (const bad of [{ count: -1 }, { powerW: 'x' }, { unitPriceUSD: Number.NaN }, { count: Infinity }]) {
    const specs: any = groupSpecs();
    specs.panels = [{ ...specs.panels[0], ...bad }];
    assert.throws(() => parseSharePayload(sharePayload({ specs })), RequestValidationError, `grupo inválido ${JSON.stringify(bad)}`);
  }
});
