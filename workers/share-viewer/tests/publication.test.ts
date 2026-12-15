import { test } from 'node:test';
import assert from 'node:assert/strict';
import pkg from '../package.json';
import { createShareViewer } from '../src/index';
import { renderExpiredPage, renderProposalPage } from '../src/template';
import { escapeHtml, scriptJson } from '../src/escaping';
import { readBoundedJson, MAX_SHARE_BYTES } from '../src/validation';
import type { StoredProposal } from '../src/types';
import { BENCHMARK_PROJECT } from '../../../src/engine/referenceCase';
import { calculateProjectFinancialSummary } from '../../../src/engine/financeEngine';
import { featureScope } from '../../../shared/applicationFeatures';
import { clientOutdatedBody, isClientOutdated } from '../../../shared/clientVersion';
import { inDays, memoryKv } from './fixtures';

/** Publication, snapshots, shared history, revocation and the Worker's client identity. */

test('publicación autenticada, límites, esquema, escape HTML/atributos/JSON/Markdown, snapshots, multi-equipos y expiración', async () => {
  const { rows, kv } = memoryKv();
  let writes = 0;
  const env = { AUTH_API_URL: 'https://solarsim.electsun.net', PROPOSALS_KV: { ...kv, put: async (key: string, value: string) => { writes++; await kv.put(key, value); } } };
  let authStatus = 200;
  let authUnavailable = false;
  let authCalls = 0;
  let enabled = false;
  const app = createShareViewer(async (input, init) => {
    authCalls++;
    assert.equal(String(input), 'https://solarsim.electsun.net/api/auth/share-authorization');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer session.test.token');
    assert.equal(init?.redirect, 'manual');
    if (authUnavailable) throw new Error('offline');
    return Response.json({ success: authStatus === 200, userId: 'user-test', organizationId: 'org-test', featurePolicy: { version: 2, settings: { selfConsumptionProjection: enabled } } }, { status: authStatus });
  });
  const payload = (mode: 'legacy' | 'self_consumption' = 'legacy') => {
    const project = structuredClone(BENCHMARK_PROJECT);
    project.customization = { companyName: 'Empresa & Hijos', companySlogan: 'Calidad', showSelfConsumptionInProposal: true } as typeof project.customization;
    return { project, summary: calculateProjectFinancialSummary(project, mode), validityDays: 7, calculationSnapshot: { mode, capturedAt: new Date().toISOString(), organizationId: 'org-test', policyVersion: 2 } };
  };
  const publish = (body: unknown, token: string | null = 'session.test.token') =>
    app.request('https://propuesta.electsun.net/api/share', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }, env as never);
  const view = async (url: string) => app.request(url, {}, env as never);

  assert.equal((await publish(payload(), null)).status, 401);
  assert.equal(authCalls, 0);
  assert.equal(writes, 0);
  authStatus = 403;
  assert.equal((await publish(payload())).status, 403);
  assert.equal(writes, 0);
  authStatus = 302;
  assert.equal((await publish(payload())).status, 503, 'Authorization redirects are rejected without forwarding credentials');
  assert.equal(writes, 0);
  authStatus = 200; authUnavailable = true;
  assert.equal((await publish(payload())).status, 503);
  authUnavailable = false;
  const stale = payload(); stale.calculationSnapshot.policyVersion = 1;
  assert.equal((await publish(stale)).status, 409);
  const foreign = payload(); foreign.calculationSnapshot.organizationId = 'foreign';
  assert.equal((await publish(foreign)).status, 409);
  assert.equal((await publish({ ...payload(), summary: undefined })).status, 400);
  const invalid = payload(); invalid.summary.monthlyBreakdown[0].consumptionKWh = -1;
  assert.equal((await publish(invalid)).status, 400);
  // Únicas marcas booleanas del resumen: payback y TIR sin retorno; cualquier otra métrica booleana se rechaza.
  const otherFlag = payload(); (otherFlag.summary as unknown as Record<string, unknown>).npvUSD = true;
  assert.equal((await publish(otherFlag)).status, 400);
  const badType = payload(); badType.project.client.name = { invalid: true } as never;
  assert.equal((await publish(badType)).status, 400);
  assert.equal((await publish({ ...payload(), validityDays: 0 })).status, 400);
  assert.equal((await publish({ ...payload(), validityDays: 91 })).status, 400);
  assert.equal((await publish({ ...payload(), padding: 'x'.repeat(MAX_SHARE_BYTES) })).status, 413);
  const oversizedStream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(40)); controller.enqueue(new Uint8Array(40)); controller.close(); } });
  await assert.rejects(() => readBoundedJson(new Request('https://test.local', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: oversizedStream, duplex: 'half' } as RequestInit), 64), /tamaño/);
  assert.equal(writes, 0);

  const attack = '<span data-test="inert">Cliente</span>';
  const escaped = payload();
  escaped.project.client.name = attack;
  escaped.project.client.coordinates = '\" data-test=\"attribute';
  escaped.project.client.solarSourceMode = 'gps';
  escaped.project.specs.panelBrandModel = attack;
  escaped.project.customization!.companyName = '\" data-test=\"company';
  escaped.project.customization!.headerLogoBase64 = 'javascript:inert';
  escaped.project.customization!.customProjectSummaryParagraph1 = `**Título** ${attack}`;
  escaped.summary.monthlyBreakdown[0].month = '</script><span data-test="script">inert</span>';
  const response = await publish(escaped);
  assert.equal(response.status, 200, await response.clone().text());
  const result = await response.json() as { id: string; shareUrl: string };
  assert.match(result.id, /^[a-f0-9]{32}$/);
  assert.equal(writes, 2);
  const stored = JSON.parse(rows.get(`proposal:${result.id}`)!) as StoredProposal;
  assert.equal(stored.calculationSnapshot?.mode, 'legacy');
  assert.equal(stored.publishedBy?.organizationId, 'org-test');
  const rendered = await view(result.shareUrl);
  const html = await rendered.text();
  assert.equal(rendered.status, 200);
  assert.equal(rendered.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(html.includes(escapeHtml(attack)));
  assert.ok(!html.includes(attack));
  assert.ok(!html.includes('src="javascript:'));
  assert.ok(!html.includes('</script><span'));
  assert.ok(html.includes('<strong class="font-bold text-slate-950">Título</strong>'));
  assert.ok(!html.includes('data-energy-mode="self_consumption"'));
  assert.ok(!html.includes("label: 'Autoconsumo en sitio (kWh)'"));
  assert.equal(JSON.parse(scriptJson(['</script>', ' ']))[0], '</script>');
  assert.ok(renderExpiredPage(attack, attack).includes(escapeHtml(attack)));
  assert.ok(!renderExpiredPage(attack, attack).includes(attack));

  enabled = true;
  const physical = await publish(payload('self_consumption'));
  assert.equal(physical.status, 200, await physical.clone().text());
  const physicalResult = await physical.json() as { id: string };
  const physicalHtml = await (await view(`https://test.local/p/${physicalResult.id}`)).text();
  assert.ok(physicalHtml.includes('data-energy-mode="self_consumption"'));
  assert.ok(physicalHtml.includes('Inyección neta (kWh)'));
  assert.ok(physicalHtml.includes("label: 'Autoconsumo en sitio (kWh)'"));
  const visualLegacy = payload('self_consumption'); visualLegacy.project.customization!.showSelfConsumptionInProposal = false;
  const visualResponse = await publish(visualLegacy);
  assert.equal(visualResponse.status, 200);
  const visualResult = await visualResponse.json() as { id: string };
  assert.ok(!(await (await view(`https://test.local/p/${visualResult.id}`)).text()).includes('data-energy-mode="self_consumption"'));
  delete stored.calculationSnapshot;
  assert.ok(!renderProposalPage(stored).includes('data-energy-mode="self_consumption"'));

  // Render the real template with independent PDF/web assets. Legacy snapshots
  // remain immutable; explicit empty logos never display another company's mark.
  const logoSnapshot = structuredClone(stored);
  logoSnapshot.project.customization = { ...logoSnapshot.project.customization, headerLogoBase64: 'data:image/png;base64,cGRmLXdoaXRl', webHeaderLogoBase64: 'data:image/png;base64,d2ViLWNvbG9y', coverLogoBase64: 'data:image/png;base64,Y292ZXItY29sb3I=' };
  const colorHtml = renderProposalPage(logoSnapshot);
  assert.ok(colorHtml.includes('src="data:image/png;base64,d2ViLWNvbG9y"'));
  assert.ok(!colorHtml.includes('src="data:image/png;base64,cGRmLXdoaXRl"'));
  delete logoSnapshot.project.customization.webHeaderLogoBase64;
  assert.ok(renderProposalPage(logoSnapshot).includes('src="data:image/png;base64,cGRmLXdoaXRl"'), 'Previously published links retain their stored header');
  logoSnapshot.project.customization.webHeaderLogoBase64 = '';
  const unbrandedHtml = renderProposalPage(logoSnapshot);
  assert.ok(!unbrandedHtml.includes('<img src='), 'Explicitly unbranded header has no broken or fallback image');
  assert.ok(unbrandedHtml.includes(escapeHtml(logoSnapshot.project.customization.companyName)));

  rows.set('proposal:old7abc', JSON.stringify({ ...stored, id: 'old7abc', expiresAt: inDays(1) }));
  assert.equal((await view('https://test.local/p/old7abc')).status, 200);
  rows.set('proposal:expired1', JSON.stringify({ ...stored, expiresAt: '2000-01-01T00:00:00Z' }));
  assert.equal((await view('https://test.local/p/expired1')).status, 404);
  assert.equal((await app.request('https://test.local/api/share/hydrate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [123] }) }, env as never)).status, 400);
  const metadata = await view(`https://test.local/api/share/${physicalResult.id}`);
  assert.equal((await metadata.json() as { calculationSnapshot: { mode: string } }).calculationSnapshot.mode, 'self_consumption');

  // Exercise stored-and-served output rather than testing only the escaping helper.
  const footerAttack = '<script>globalThis.__unsafeProposalFooter = 1</script>';
  async function publishedHtml(body: ReturnType<typeof payload>): Promise<string> {
    const published = await publish(body);
    assert.equal(published.status, 200, await published.clone().text());
    const result = await published.json() as { id: string; shareUrl: string };
    const saved = JSON.parse(rows.get(`proposal:${result.id}`)!) as StoredProposal;
    assert.equal(saved.calculationSnapshot?.mode, body.calculationSnapshot.mode);
    return (await view(result.shareUrl)).text();
  }
  function amountAfterLabel(html: string, label: string): string {
    const start = html.indexOf(label);
    assert.ok(start >= 0, `Missing financial label: ${label}`);
    const amount = html.slice(start, start + 500).match(/US\$ ([\d,]+\.\d{2})/);
    assert.ok(amount, `Missing financial amount: ${label}`);
    return amount[1];
  }
  for (const mode of ['legacy', 'self_consumption'] as const) {
    enabled = mode === 'self_consumption';
    for (const footerSource of ['custom', 'province'] as const) {
      const body = payload(mode);
      body.project.customization!.companyFooterText = footerSource === 'custom' ? footerAttack : '';
      body.project.client.province = footerSource === 'province' ? footerAttack : 'Santo Domingo';
      const safeHtml = await publishedHtml(body);
      assert.ok(safeHtml.includes(escapeHtml(footerAttack)));
      assert.ok(!safeHtml.includes(footerAttack));
    }

    // All remaining text contexts share the same untrusted marker, including
    // nested equipment, custom quote items and the restricted Markdown format.
    const untrusted = payload(mode);
    for (const key of ['name', 'projectId', 'quoteNumber', 'province', 'address', 'contactPhone', 'coordinates', 'distributor', 'tariffCode']) Object.assign(untrusted.project.client, { [key]: attack });
    for (const key of ['companyName', 'companySlogan', 'companyFooterText', 'companyPhone', 'companyRnc', 'companyWebsite', 'contactName', 'clientPhone', 'regulatoryNote', 'validityNote', 'panelWarrantyText', 'inverterWarrantyText', 'batteryWarrantyText', 'workmanshipWarrantyText', 'servicesIncludedText', 'projectSummarySubtitle', 'projectEngineeringScopeText', 'customProjectSummaryParagraph1', 'customProjectSummaryParagraph2']) {
      Object.assign(untrusted.project.customization!, { [key]: attack });
    }
    Object.assign(untrusted.project.specs, { panelBrandModel: attack, inverterBrandModel: attack, batteryBrandModel: attack, installationServicesDesc: attack, hasBattery: true, panels: [{ count: 1, powerW: 620, brandModel: attack }], inverters: [{ count: 1, powerKW: 8, brandModel: attack }], batteries: [{ count: 1, capacityKWh: 16, brandModel: attack }] });
    Object.assign(untrusted.project.rates, { distributor: attack, tariffCode: attack });
    Object.assign(untrusted.project.financials, { customItems: [{ description: attack, unit: attack, quantity: 1, unitPriceUSD: 1 }] });
    untrusted.summary.monthlyBreakdown[0].month = `</script>${attack}`;
    const safeHtml = await publishedHtml(untrusted);
    assert.ok(safeHtml.includes(escapeHtml(attack)));
    assert.ok(!safeHtml.includes(attack));
    assert.ok(!safeHtml.includes(`</script>${attack}`));

    for (const scenario of ['disabled', 'explicit-zero', 'equipment-discount'] as const) {
      const body = payload(mode);
      if (scenario === 'disabled') body.project.financials.applyLey5707 = false;
      else if (scenario === 'explicit-zero') {
        body.project.financials.applyLey5707 = true;
        body.project.financials.customLey5707CreditUSD = 0;
      } else {
        body.project.financials.applyLey5707 = true;
        body.project.financials.customDiscounts = [{ id: 'zero-equipment-base', description: 'Descuento sobre toda la base elegible', type: 'fixed', value: body.summary.equipmentPortionUSD, target: 'equipment' }];
      }
      body.summary = calculateProjectFinancialSummary(body.project, mode);
      assert.equal(body.summary.ley5707CreditUSD, 0);
      if (scenario === 'equipment-discount') assert.equal(body.summary.equipmentPortionUSD, 0);
      if (scenario === 'explicit-zero') body.summary.cashFlow25Years[0].netCashFlowUSD = 0;
      const zeroHtml = await publishedHtml(body);
      assert.equal(amountAfterLabel(zeroHtml, 'TOTAL CRÉDITO FISCAL LEY 57-07 (40%)'), '0.00');
      if (scenario === 'equipment-discount') assert.equal(amountAfterLabel(zeroHtml, 'Inversión Elegible en Equipos Renovables'), '0.00');
      if (scenario === 'explicit-zero') {
        const annualRows = zeroHtml.slice(zeroHtml.indexOf('<!-- Years 1 to 25 -->'));
        const firstRow = annualRows.match(/<tr[^>]*>([\s\S]*?)<\/tr>/)![1];
        const cells = [...firstRow.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => cell[1].replace(/<[^>]*>/g, '').trim());
        assert.equal(cells[5], 'US$ 0.00');
      }
      // Existing KV records without a summary credit must also respect disabled incentives.
      if (scenario === 'disabled') {
        const oldStored: StoredProposal = { id: 'legacy0credit', project: body.project, summary: { ...body.summary }, createdAt: new Date().toISOString(), expiresAt: inDays(1), validityDays: 1 };
        delete (oldStored.summary as Partial<typeof body.summary>).ley5707CreditUSD;
        rows.set(`proposal:${oldStored.id}`, JSON.stringify(oldStored));
        const oldHtml = await (await view(`https://test.local/p/${oldStored.id}`)).text();
        assert.equal(amountAfterLabel(oldHtml, 'TOTAL CRÉDITO FISCAL LEY 57-07 (40%)'), '0.00');
      }
    }
  }

  // Verificación de múltiples modelos de inversores, baterías y paneles con retroactividad
  const panel = 'JA Solar JAM66D45-630/LB (630W)';
  const scope = 'junto con todos los componentes de ingeniería complementarios (estructuras de montaje en aluminio anodizado de alta resistencia, cableado fotovoltaico resistente a rayos UV, protecciones en CC/CA, interruptores de desconexión y supresores de sobretensión) para garantizar un funcionamiento seguro, eficiente y duradero del sistema.';
  const multiEquipProposal: StoredProposal = {
    id: 'multi-equip-test', createdAt: new Date().toISOString(), expiresAt: inDays(1), validityDays: 7,
    project: {
      id: 'proj-vicente-noble', createdAt: '2026-03-01T00:00:00Z', updatedAt: '2026-03-01T00:00:00Z',
      client: { name: 'ESTACION DE SERVICIO, VICENTE NOBLE SRL', projectId: 'P-001', quoteNumber: 'COT-001', province: 'Barahona', address: 'Vicente Noble', contactPhone: '8090000000', coordinates: '', solarSourceMode: 'manual', distributor: 'EDESUR', tariffCode: 'BTD' },
      specs: {
        panelCount: 156, panelPowerW: 630, panelBrandModel: panel, panels: [{ count: 156, powerW: 630, brandModel: panel }],
        inverterCount: 7, inverterPowerKW: 16, inverterBrandModel: 'Luxpower GEN-LB-US 16K (16.0Kw)',
        inverters: [{ count: 1, powerKW: 16, brandModel: 'Luxpower GEN-LB-US 16K (16.0Kw)' }, { count: 6, powerKW: 10, brandModel: 'Huawei SUN2000-10KTL-M1 (10.0Kw)' }],
        hasBattery: true, batteryCount: 6, batteryCapacityKWh: 15, batteryBrandModel: 'HinaESS HI-15e (15kWh)', batteries: [{ count: 6, capacityKWh: 15, brandModel: 'HinaESS HI-15e (15kWh)' }],
        installationServicesDesc: scope,
      },
      rates: { distributor: 'EDESUR', tariffCode: 'BTD', energyRateUSD: 0.22, gridExportFeePct: 25 },
      financials: { customItems: [], applyITBISExemption: true, applyLey5707: true },
      monthlyConsumption: Array(12).fill(12584),
      customization: {
        companyName: 'Electsun',
        customProjectSummaryParagraph1: `El consumo promedio anual de **ESTACION DE SERVICIO, VICENTE NOBLE SRL** es de **151,008.0 kWh** (aprox. 12,584 kWh/mes), por lo que se le propone la instalación de **156 Módulos ${panel} ${panel}**, alcanzando una potencia DC instalada de **98.28 kWp**. La producción energética estimada para este sistema es de **155,152.4 kWh anuales**, representando el **102.7%** de cobertura del consumo total.`,
        customProjectSummaryParagraph2: `Adicionalmente, se contempla la instalación de **7 Inversores Luxpower GEN-LB-US 16K (16.0Kw) y 6 Baterías HinaESS HI-15e (15kWh)**, ${scope}.`,
      },
    },
    summary: { systemCapacityKWp: 98.28, annualProductionKWh: 155152.4, annualConsumptionKWh: 151008.0, energyCoveragePct: 102.7, grossInvestmentUSD: 100000, totalEffectiveAnnualSavingsUSD: 25000, paybackYears: 4, irrPct: 25, npvUSD: 50000, roi25YrPct: 300, monthlyBreakdown: [], cashFlow25Years: [] } as any,
  } as any;
  rows.set(`proposal:${multiEquipProposal.id}`, JSON.stringify(multiEquipProposal));
  const multiHtml = await (await view(`https://test.local/p/${multiEquipProposal.id}`)).text();
  assert.ok(multiHtml.includes('7 Inversores Huawei SUN2000-10KTL-M1 (10.0Kw) y 1 modelo más'));
  assert.ok(!multiHtml.includes('7 Inversores Luxpower'));
  assert.ok(!multiHtml.includes(`${panel} ${panel}`));
  assert.ok(multiHtml.includes(`156 Módulos ${panel}`));

  // Equipment must not replace a preceding bold client or a numeric energy value.
  const paragraphCase = structuredClone(multiEquipProposal);
  paragraphCase.project.specs.panels = [{ count: 100, powerW: 630, brandModel: 'Modelo A (630W)' }, { count: 56, powerW: 620, brandModel: 'Modelo B (620W)' }];
  paragraphCase.project.customization!.customProjectSummaryParagraph1 = 'Oferta para **CLIENTE 2026**: consumo **12000 kWh**. Se propone la instalación de **156 Módulos Anteriores (630W)**.';
  const paragraphHtml = renderProposalPage(paragraphCase);
  assert.ok(paragraphHtml.includes('<strong class="font-bold text-slate-950">CLIENTE 2026</strong>'));
  assert.ok(paragraphHtml.includes('<strong class="font-bold text-slate-950">12000 kWh</strong>'));
  assert.ok(paragraphHtml.includes('156 Módulos Modelo A (630W) y 1 modelo más'));
  assert.ok(!paragraphHtml.includes('Módulos Anteriores'));
  paragraphCase.project.customization!.customProjectSummaryParagraph1 = 'Texto libre: **12 equipos auxiliares**, **12000 kWh** y **CLIENTE 2026**.';
  const customHtml = renderProposalPage(paragraphCase);
  assert.ok(customHtml.includes('<strong class="font-bold text-slate-950">12 equipos auxiliares</strong>'));
  assert.ok(customHtml.includes('<strong class="font-bold text-slate-950">12000 kWh</strong>'));

  // Sin retorno en la vida útil: las dos únicas marcas booleanas del resumen se aceptan y se guardan.
  enabled = false; // misma política que `payload()` (modo legacy)
  const noReturn = payload(); Object.assign(noReturn.summary as unknown as Record<string, unknown>, { paybackReached: false, irrDefined: false });
  const noReturnResponse = await publish(noReturn);
  assert.equal(noReturnResponse.status, 200, await noReturnResponse.clone().text());
  const noReturnStored = JSON.parse(rows.get(`proposal:${(await noReturnResponse.json() as { id: string }).id}`)!) as StoredProposal;
  assert.equal((noReturnStored.summary as unknown as Record<string, unknown>).paybackReached, false);
  assert.equal((noReturnStored.summary as unknown as Record<string, unknown>).irrDefined, false);
});

test('servicio publica resumen y política coherentes; bloquea lector, sin sesión, HTTP y cambio de organización', async () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) }, configurable: true });
  const { useSimulationStore } = await import('../../../src/store/useSimulationStore');
  const { ShareProposalService } = await import('../../../src/services/shareProposalService');
  const originalGetState = useSimulationStore.getState;
  const originalFetch = globalThis.fetch;
  const session = { serverUrl: 'https://solarsim.electsun.net', authToken: 'mock-session', currentUser: { id: 'mock-user', role: 'ADMIN' as const, organizationId: 'mock-org', name: 'Usuario', email: 'local@test.invalid' }, autoSyncEnabled: false, lastSyncTimestamp: null };
  let state = {
    ...originalGetState(), syncSettings: session,
    localFeatureSettings: { selfConsumptionProjection: true },
    organizationFeaturePolicies: { [featureScope(session.serverUrl, 'mock-org')]: { organizationId: 'mock-org', version: 4, settings: { selfConsumptionProjection: false } } },
    featurePolicyRequest: { scope: featureScope(session.serverUrl, 'mock-org'), status: 'ready' as const },
    loadOrganizationFeaturePolicy: async () => {},
  };
  useSimulationStore.getState = () => state;
  const publicationProject = structuredClone(BENCHMARK_PROJECT);
  publicationProject.customization = { ...publicationProject.customization, headerLogoBase64: 'data:image/png;base64,cGRmLXdoaXRl', webHeaderLogoBase64: 'data:image/png;base64,d2ViLWNvbG9y', coverLogoBase64: 'data:image/png;base64,Y292ZXItY29sb3I=' };
  publicationProject.commercial = { status: 'approved', note: 'Private sales note' };
  publicationProject.proposalLink = { parentId: 'private-parent', color: '#abcdef' } as never;
  let expectedWebLogo = publicationProject.customization.webHeaderLogoBase64;
  let calls = 0;
  globalThis.fetch = async (input, init) => {
    calls++;
    assert.equal(String(input), 'https://propuesta.electsun.net/api/share');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer mock-session');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.project.customization.webHeaderLogoBase64, expectedWebLogo);
    assert.equal(body.project.customization.headerLogoBase64, expectedWebLogo, 'Older Workers also receive the color web logo');
    assert.ok(!String(init?.body).includes('cGRmLXdoaXRl'), 'PDF white logo is never published');
    assert.equal(body.project.commercial, undefined);
    assert.equal(body.project.proposalLink, undefined);
    assert.deepEqual(body.calculationSnapshot, { mode: 'legacy', organizationId: 'mock-org', policyVersion: 4, capturedAt: body.calculationSnapshot.capturedAt, netMeteringRegime: 'legacy_retention', issuerSchema: 1 });
    // Las marcas de payback/TIR solo se publican cuando son false: un sistema que se recupera publica lo mismo que 2.8.1.
    const { paybackReached: _reached, irrDefined: _defined, ...expectedSummary } = calculateProjectFinancialSummary(BENCHMARK_PROJECT, 'legacy');
    assert.deepEqual(body.summary, expectedSummary);
    return Response.json({ success: true, id: 'abcdef1234567890abcdef1234567890', shareUrl: 'https://propuesta.electsun.net/p/abcdef1234567890abcdef1234567890', validityDays: 7, expiresAt: inDays(7) });
  };
  const share = (...args: unknown[]) => (ShareProposalService.shareProposal as (...a: unknown[]) => Promise<{ success: boolean; error?: string }>)(BENCHMARK_PROJECT, calculateProjectFinancialSummary(BENCHMARK_PROJECT), ...args);
  try {
    // Even a stale caller preview must publish a coherent snapshot in the confirmed organization mode.
    const result = await ShareProposalService.shareProposal(publicationProject, calculateProjectFinancialSummary(publicationProject, 'self_consumption'));
    assert.equal(result.success, true, result.error);
    assert.equal(calls, 1);
    expectedWebLogo = '';
    publicationProject.customization.webHeaderLogoBase64 = '';
    assert.equal((await ShareProposalService.shareProposal(publicationProject, calculateProjectFinancialSummary(publicationProject))).success, true);
    assert.equal(calls, 2);
    state = { ...state, syncSettings: { ...session, currentUser: { ...session.currentUser, role: 'LECTOR' as never } } };
    assert.equal((await share()).success, false);
    state = { ...state, syncSettings: { ...session, authToken: null as never } };
    assert.equal((await share()).success, false);
    state = { ...state, syncSettings: session };
    assert.equal((await share(7, 'http://test.invalid')).success, false);
    state = { ...state, loadOrganizationFeaturePolicy: async () => { state = { ...state, syncSettings: { ...session, currentUser: { ...session.currentUser, organizationId: 'other-org' } } }; } };
    assert.equal((await share()).success, false);
    assert.equal(calls, 2);
  } finally {
    useSimulationStore.getState = originalGetState;
    globalThis.fetch = originalFetch;
  }
});

test('registro compartido, lectores, autor inmutable, expiración, aislamiento y recuperación paginada de enlaces antiguos', async () => {
  const { rows, kv } = memoryKv(1);
  const env: any = { AUTH_API_URL: 'https://auth.example.test', PROPOSALS_KV: kv };
  let rejectContent = false;
  const originalPut = kv.put;
  kv.put = async (key, value) => { if (rejectContent && key.startsWith('proposal:')) throw new Error('Synthetic storage failure'); await originalPut(key, value); };
  let actor = { userId: 'editor-a', userName: 'Ana', organizationId: 'org-a' };
  const app = createShareViewer(async (input) => {
    assert.ok(String(input).endsWith('share-authorization') || String(input).endsWith('share-history-authorization'));
    return Response.json({ success: true, ...actor, authors: [{ id: 'editor-old', name: 'Luis' }], featurePolicy: { version: 1, settings: { selfConsumptionProjection: false } } });
  });
  const request = (path: string, method = 'GET', body?: unknown) => app.request('https://worker.example.test' + path, { method, headers: { Authorization: 'Bearer signed.session.test', 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
  const json = async (path: string): Promise<any> => (await request(path)).json();
  const payload = { project: BENCHMARK_PROJECT, summary: calculateProjectFinancialSummary(BENCHMARK_PROJECT), validityDays: 7, calculationSnapshot: { mode: 'legacy', organizationId: 'org-a', policyVersion: 1, capturedAt: new Date().toISOString() } };
  rejectContent = true;
  assert.equal((await request('/api/share', 'POST', payload)).status, 500);
  assert.equal(rows.size, 0, 'Failed body writes must not leave discoverable history entries');
  rejectContent = false;
  const published = await request('/api/share', 'POST', payload); assert.equal(published.status, 200);
  const link: any = await published.json();
  assert.ok(rows.has(`history:org-a:${link.id}`));
  // Expiring KV content never removes the shared audit register.
  rows.delete(`proposal:${link.id}`);
  actor = { userId: 'lector-a', userName: 'Lector', organizationId: 'org-a' };
  rows.set('history:org-a:00000000', 'invalid-json');
  assert.equal((await json('/api/share/history')).success, true);
  rows.delete('history:org-a:00000000');
  const history = await json('/api/share/history');
  assert.equal(history.proposals[0].createdByName, 'Ana');
  assert.equal(history.proposals[0].createdById, 'editor-a');
  actor = { userId: 'other', userName: 'Otro', organizationId: 'org-b' };
  assert.equal((await json('/api/share/history')).proposals.length, 0);
  // Existing pre-index KV entries recover only with proven stored ownership.
  rows.set('proposal:legacy11', JSON.stringify({ id: 'legacy11', createdAt: new Date().toISOString(), expiresAt: inDays(1), validityDays: 1, project: BENCHMARK_PROJECT, summary: payload.summary, publishedBy: { userId: 'editor-old', organizationId: 'org-a' } }));
  rows.set('proposal:unknown1', JSON.stringify({ id: 'unknown1', expiresAt: inDays(1), project: BENCHMARK_PROJECT }));
  actor = { userId: 'lector-a', userName: 'Lector', organizationId: 'org-a' };
  assert.equal((await json('/api/share/history-recover')).proposals[0].createdByName, 'Luis');
  assert.ok(rows.has('history:org-a:legacy11'));
  assert.equal((await json('/api/share/history?cursor=1')).proposals.length, 1);
  assert.ok(!rows.has('history:org-a:unknown1'));
});

test('revocación: lectura anónima, revocación autenticada e idempotente, 404/no-store neutro, aislamiento y compatibilidad', async () => {
  const { rows, kv } = memoryKv();
  const env: any = { AUTH_API_URL: 'https://auth.example.test', PROPOSALS_KV: kv };
  type AuthMode = { ok: true; userId: string; userName: string; organizationId: string } | { ok: false; status: 401 | 403 };
  let authState: AuthMode = { ok: true, userId: 'editor-a', userName: 'Ana', organizationId: 'org-a' };
  const app = createShareViewer(async (input) => {
    const url = String(input);
    assert.ok(url.startsWith('https://auth.example.test/api/auth/'), `unexpected auth URL ${url}`);
    if (!authState.ok) return Response.json({ error: 'Denegado' }, { status: authState.status });
    return Response.json({ success: true, userId: authState.userId, userName: authState.userName, organizationId: authState.organizationId, authors: [{ id: 'editor-a', name: 'Ana' }], featurePolicy: { version: 1, settings: { selfConsumptionProjection: false } } });
  });
  const send = (path: string, method: string, body: unknown, token?: string) =>
    app.request(`https://worker.example.test${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
  const authReq = (path: string, method = 'GET', body?: unknown) => send(path, method, body, 'signed.session.test');
  const anonReq = (path: string, method = 'GET', body?: unknown) => send(path, method, body);
  const summary = calculateProjectFinancialSummary(BENCHMARK_PROJECT);
  const makePayload = (clientName: string) => ({
    project: { ...BENCHMARK_PROJECT, client: { ...BENCHMARK_PROJECT.client, name: clientName }, customization: { ...BENCHMARK_PROJECT.customization, companyName: 'Organización Sintética A', companyPhone: '+1 (809) 555-0100' } },
    summary, validityDays: 7, calculationSnapshot: { mode: 'legacy' as const, organizationId: 'org-a', policyVersion: 1, capturedAt: new Date().toISOString() },
  });
  const publishLink = async (clientName: string) => {
    const response = await authReq('/api/share', 'POST', makePayload(clientName));
    assert.equal(response.status, 200);
    const link: any = await response.json();
    assert.ok(link.success && typeof link.id === 'string');
    return link;
  };

  // 1. Publicar dos enlaces para org-a: uno se revocará y otro quedará vigente (compatibilidad).
  const link1 = await publishLink('Cliente Revocable QA');
  const link2 = await publishLink('Cliente Vigente QA');
  // Enlace heredado (sin calculationSnapshot ni revokedAt, ni entrada previa de historial) para compatibilidad.
  const legacyId = 'legacycompat01';
  rows.set(`proposal:${legacyId}`, JSON.stringify({ id: legacyId, createdAt: new Date(Date.now() - 3600_000).toISOString(), expiresAt: inDays(1), validityDays: 1, project: { ...BENCHMARK_PROJECT, client: { ...BENCHMARK_PROJECT.client, name: 'Cliente Heredado QA' } }, summary }));

  // 2. Lectura anónima (sin cookies ni Authorization) del enlace publicado y cabeceras anti-caché.
  const anonPageBefore = await anonReq(`/p/${link1.id}`);
  assert.equal(anonPageBefore.status, 200);
  assert.match(anonPageBefore.headers.get('cache-control') || '', /no-store/i);
  assert.equal(anonPageBefore.headers.get('cdn-cache-control'), 'no-store');
  assert.ok((await anonPageBefore.text()).includes('Cliente Revocable QA'));
  assert.equal((await anonReq(`/api/share/${link1.id}`)).status, 200);

  // 3. CORS preflight incluye DELETE.
  const preflight = await app.request(`https://worker.example.test/api/share/${link1.id}`, { method: 'OPTIONS', headers: { Origin: 'https://staging.example.test', 'Access-Control-Request-Method': 'DELETE' } }, env);
  assert.match(preflight.headers.get('access-control-allow-methods') || '', /DELETE/);

  // 4. Sin autenticación → 401; el enlace sigue sirviéndose.
  assert.equal((await anonReq(`/api/share/${link1.id}`, 'DELETE')).status, 401);
  assert.equal((await anonReq(`/p/${link1.id}`)).status, 200);
  // 5. Rol LECTOR (share-authorization devuelve 403) → 403; el enlace sigue sirviéndose.
  authState = { ok: false, status: 403 };
  assert.equal((await authReq(`/api/share/${link1.id}`, 'DELETE')).status, 403);
  assert.equal((await anonReq(`/p/${link1.id}`)).status, 200);
  // 6. Otra organización (org-b con permiso de escritura) → 403; no borra ni altera el enlace de org-a.
  authState = { ok: true, userId: 'admin-b', userName: 'Beto', organizationId: 'org-b' };
  assert.equal((await authReq(`/api/share/${link1.id}`, 'DELETE')).status, 403);
  assert.ok(rows.has(`proposal:${link1.id}`), 'cross-org revoke must never delete KV entry');
  assert.equal((await anonReq(`/p/${link1.id}`)).status, 200);
  // Enlace heredado sin propietario de organización no puede ser revocado por un tercero.
  assert.equal((await authReq(`/api/share/${legacyId}`, 'DELETE')).status, 403);
  assert.equal((await anonReq(`/p/${legacyId}`)).status, 200);

  // 7. Identificador inválido → 400; inexistente → 404; AUTH_API_URL HTTP (inseguro) → 503.
  authState = { ok: true, userId: 'editor-a', userName: 'Ana', organizationId: 'org-a' };
  assert.equal((await authReq('/api/share/bad!id', 'DELETE')).status, 400);
  assert.equal((await authReq('/api/share/00000000000000000000000000000000', 'DELETE')).status, 404);
  const httpAuthRes = await app.request(`https://worker.example.test/api/share/${link1.id}`, { method: 'DELETE', headers: { Authorization: 'Bearer signed.session.test' } }, { ...env, AUTH_API_URL: 'http://insecure.example.test' });
  assert.equal(httpAuthRes.status, 503, 'HTTPS validation on AUTH_API_URL must remain strict');
  assert.equal((await anonReq(`/p/${link1.id}`)).status, 200);

  // 8. Revocación real por miembro autorizado de org-a → 200, elimina KV, bloquea lecturas posteriores.
  const revokeRes = await authReq(`/api/share/${link1.id}`, 'DELETE');
  assert.equal(revokeRes.status, 200);
  const revokeBody: any = await revokeRes.json();
  for (const [key, value] of Object.entries({ success: true, id: link1.id, revoked: true, alreadyRevoked: false, revokedById: 'editor-a', revokedByName: 'Ana' })) assert.equal(revokeBody[key], value, key);
  assert.ok(Number.isFinite(Date.parse(revokeBody.revokedAt)));
  assert.ok(!rows.has(`proposal:${link1.id}`), 'servable KV entry must be removed immediately');

  // 9. Rechazo posterior en todas las rutas públicas + anti-caché + estado neutro (sin marca/contacto de otra organización).
  const expectNeutral = async (path: string, label: string) => {
    const page = await anonReq(path);
    assert.equal(page.status, 404, label);
    const html = await page.text();
    assert.ok(html.includes('Propuesta No Disponible'), `${label}: debe mostrar estado neutro`);
    assert.ok(!html.includes('Cliente Revocable QA'), `${label}: no debe filtrar datos de la propuesta`);
    assert.ok(!/electsun/i.test(html), `${label}: no debe mostrar marca de Electsun`);
    assert.ok(!/Organización Sintética A/i.test(html), `${label}: no debe filtrar nombre de la organización`);
    assert.ok(!/378-6590|809|555-0100/.test(html), `${label}: no debe incluir teléfonos`);
    assert.ok(!/wa\.me/i.test(html), `${label}: no debe incluir enlace de contacto externo`);
    assert.ok(!/<img\b/i.test(html), `${label}: no debe incluir logos de otra organización`);
    return page;
  };
  const anonPageAfter = await expectNeutral(`/p/${link1.id}`, 'revocado');
  assert.match(anonPageAfter.headers.get('cache-control') || '', /no-store/i);
  assert.equal(anonPageAfter.headers.get('cdn-cache-control'), 'no-store');
  // Enlace vencido en KV, inexistente o con identificador inválido → también 404 neutro.
  rows.set('proposal:expiredneutral01', JSON.stringify({ id: 'expiredneutral01', createdAt: new Date(Date.now() - 10 * 86400_000).toISOString(), expiresAt: new Date(Date.now() - 3600_000).toISOString(), validityDays: 7, project: makePayload('Cliente Vencido QA').project, summary, publishedBy: { userId: 'editor-a', userName: 'Ana', organizationId: 'org-a' } }));
  await expectNeutral('/p/expiredneutral01', 'vencido');
  await expectNeutral('/p/00000000000000000000000000000000', 'inexistente');
  await expectNeutral('/p/bad!id', 'inválido');
  assert.equal((await anonReq(`/api/share/${link1.id}`)).status, 404);
  const hydrateAfter: any = await (await anonReq('/api/share/hydrate', 'POST', { ids: [link1.id, link2.id, legacyId] })).json();
  assert.equal(hydrateAfter.success, true);
  assert.deepEqual(hydrateAfter.proposals.map((p: any) => p.id).sort(), [legacyId, link2.id].sort());

  // 10. Idempotencia: segunda revocación por la misma organización devuelve 200 con alreadyRevoked: true y conserva revokedAt.
  const revokeAgainRes = await authReq(`/api/share/${link1.id}`, 'DELETE');
  assert.equal(revokeAgainRes.status, 200);
  const revokeAgain: any = await revokeAgainRes.json();
  assert.deepEqual([revokeAgain.success, revokeAgain.revoked, revokeAgain.alreadyRevoked, revokeAgain.revokedAt], [true, true, true, revokeBody.revokedAt]);

  // 11. Historial de la organización registra revokedAt y no se resucita con history-recover; otra org sigue aislada.
  const historyRes: any = await (await authReq('/api/share/history')).json();
  const entry1 = historyRes.proposals.find((p: any) => p.id === link1.id);
  const entry2 = historyRes.proposals.find((p: any) => p.id === link2.id);
  assert.ok(entry1 && entry1.revokedAt === revokeBody.revokedAt && entry1.revokedByName === 'Ana');
  assert.ok(entry2 && !entry2.revokedAt);
  await authReq('/api/share/history-recover');
  const historyAfterRecover: any = await (await authReq('/api/share/history')).json();
  assert.equal(historyAfterRecover.proposals.find((p: any) => p.id === link1.id)?.revokedAt, revokeBody.revokedAt);
  authState = { ok: true, userId: 'admin-b', userName: 'Beto', organizationId: 'org-b' };
  assert.equal(((await (await authReq('/api/share/history')).json()) as any).proposals.length, 0);

  // 12. Compatibilidad con enlaces existentes no revocados (vigente + heredado sin snapshot).
  for (const [id, name] of [[link2.id, 'Cliente Vigente QA'], [legacyId, 'Cliente Heredado QA']]) {
    const page = await anonReq(`/p/${id}`);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes(name));
  }
});

test('el Worker envía share-viewer/<versión> a la API de autorización', async () => {
  const { kv } = memoryKv();
  const env: any = { AUTH_API_URL: 'https://auth.example.test', PROPOSALS_KV: kv };
  const sent: { url: string; client: string | null; authorization: string | null }[] = [];
  const app = createShareViewer(async (input, init) => {
    const headers = new Headers(init?.headers);
    sent.push({ url: String(input), client: headers.get('X-SolarSim-Client'), authorization: headers.get('Authorization') });
    // La API real rechaza a quien no se identifica con una versión suficiente.
    if (isClientOutdated(headers.get('X-SolarSim-Client'), pkg.version)) return Response.json(clientOutdatedBody(pkg.version), { status: 426 });
    return Response.json({ success: true, userId: 'editor-a', userName: 'Ana', organizationId: 'org-a', authors: [], featurePolicy: { version: 1, settings: { selfConsumptionProjection: false } } });
  });
  const request = (path: string, method = 'GET', body?: unknown) => app.request('https://worker.example.test' + path, { method, headers: { Authorization: 'Bearer signed.session.test', 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
  const payload = { project: BENCHMARK_PROJECT, summary: calculateProjectFinancialSummary(BENCHMARK_PROJECT), validityDays: 7, calculationSnapshot: { mode: 'legacy', organizationId: 'org-a', policyVersion: 1, capturedAt: new Date().toISOString() } };
  assert.equal((await request('/api/share', 'POST', payload)).status, 200);
  assert.equal((await request('/api/share/history')).status, 200);
  assert.equal(sent.length, 2);
  for (const call of sent) {
    assert.equal(call.client, `share-viewer/${pkg.version}`);
    assert.equal(call.authorization, 'Bearer signed.session.test');
  }
  assert.ok(sent[0].url.endsWith('/api/auth/share-authorization'));
  assert.ok(sent[1].url.endsWith('/api/auth/share-history-authorization'));
  // El preflight de CORS acepta el encabezado nuevo por si un cliente lo envía directamente al Worker.
  const preflight = await app.request('https://worker.example.test/api/share', { method: 'OPTIONS', headers: { Origin: 'file://', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,x-solarsim-client' } }, env);
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /X-SolarSim-Client/i);
});
