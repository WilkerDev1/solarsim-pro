// Historial de cambios de propuestas (shared/projectHistory.ts): contenido comparable, diff legible y tipo de entrada.
import assert from 'node:assert/strict';
import {
  PROJECT_HISTORY_LIMITS, compactHistoryValue, historyContentEqual, historySection, projectHistoryChanges, projectHistoryKind,
} from '../../shared/projectHistory';

const base = () => ({
  id: 'p1', organizationId: 'org', version: 4, baseVersion: 4, syncStatus: 'synced', createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z', lastModifiedAt: '2026-12-02T00:00:00.000Z', lastModifiedBy: 'Ana', authorId: 'u1', authorName: 'Ana',
  status: 'Draft',
  client: { name: 'Hotel Caribe', province: 'Santo Domingo', projectId: 'SP-001' },
  specs: {
    panels: [{ id: 'g1', brandModel: 'Jinko 580', powerW: 580, count: 20, unitPriceUSD: 95, catalogItemId: 'cat-1' }],
    inverters: [{ id: 'i1', brandModel: 'Huawei 10K', powerKW: 10, count: 1, unitPriceUSD: 1400 }],
    batteries: [], hasBattery: false, saleMarginMultiplier: 1.4,
  },
  rates: { distributor: 'EDESUR', tariffCode: 'BTS1', energyCostPerKWh: 0.22 },
  financials: { applyLey5707: true, customItems: [] },
  monthlyConsumption: Array(12).fill(1000),
  customization: { headerLogoBase64: 'asset:sha256:aaa', texts: { 'aboutUs.intro': 'Hola' } },
  commercial: { status: 'pending', note: '', ownerId: 'u1', ownerName: 'Ana', updatedAt: '2026-12-01T00:00:00.000Z', reports: [] },
});
type P = ReturnType<typeof base>;
const edit = (change: (p: P) => void): P => { const p = structuredClone(base()); change(p); return p; };

// ── Contenido comparable ──────────────────────────────────────────────────────────────────────────────────────────
{
  const stamped = edit((p) => {
    Object.assign(p, { version: 9, baseVersion: 9, syncStatus: 'pending', updatedAt: '2027-01-01T00:00:00.000Z', lastModifiedBy: 'Beto', pendingCanonicalAck: { version: 9 } });
    p.commercial.updatedAt = '2027-01-01T00:00:00.000Z';
  });
  assert.ok(historyContentEqual(base(), stamped), 'sellos, versiones, autoría y estado de sincronización no son contenido');
  // El orden de las claves y `null` frente a ausente no cambian nada (JSONB reordena las claves).
  const reordered = JSON.parse(JSON.stringify({ ...base(), client: { projectId: 'SP-001', province: 'Santo Domingo', name: 'Hotel Caribe', rnc: null } }));
  assert.ok(historyContentEqual(base(), reordered));
  assert.equal(projectHistoryChanges(base(), stamped).total, 0);
  // Un campo interno cambia el contenido aunque no se liste (la ficha del catálogo del grupo).
  const internal = edit((p) => { p.specs.panels[0].catalogItemId = 'cat-2'; });
  assert.equal(historyContentEqual(base(), internal), false, 'un cambio interno sigue siendo cambio de contenido');
  assert.deepEqual(projectHistoryChanges(base(), internal), { changes: [], total: 0 }, 'pero no se lista');
  // La papelera es contenido de la propuesta.
  assert.equal(historyContentEqual(base(), { ...base(), isDeleted: true }), false);
}

// ── Cambios legibles ──────────────────────────────────────────────────────────────────────────────────────────────
{
  const after = edit((p) => {
    p.client.name = 'Hotel Caribe Sur';
    p.specs.panels[0].count = 24;
    p.specs.panels[0].unitPriceUSD = 92;
    p.specs.batteries = [{ id: 'b1', brandModel: 'Pylontech US5000', capacityKWh: 4.8, count: 2 }] as never;
    p.specs.hasBattery = true;
    p.monthlyConsumption[2] = 1300;
    p.rates.tariffCode = 'BTS2';
    p.customization.texts['aboutUs.intro'] = 'x'.repeat(500);
    p.customization.headerLogoBase64 = 'asset:sha256:bbb';
  });
  const { changes, total } = projectHistoryChanges(base(), after);
  const byPath = Object.fromEntries(changes.map((c) => [c.path, c]));
  assert.equal(total, changes.length);
  assert.deepEqual([byPath['client.name'].before, byPath['client.name'].after, byPath['client.name'].section], ['Hotel Caribe', 'Hotel Caribe Sur', 'client']);
  assert.deepEqual([byPath['specs.panels[0].count'].before, byPath['specs.panels[0].count'].after, byPath['specs.panels[0].count'].section], [20, 24, 'equipment']);
  assert.equal(byPath['specs.panels[0].unitPriceUSD'].section, 'pricing', 'los precios de equipos van en «Precios y costos»');
  assert.deepEqual(byPath['specs.batteries[0]'], { path: 'specs.batteries[0]', section: 'equipment', before: null, after: { summary: '2 × Pylontech US5000' }, op: 'added' });
  assert.deepEqual([byPath['monthlyConsumption[2]'].before, byPath['monthlyConsumption[2]'].after, byPath['monthlyConsumption[2]'].section], [1000, 1300, 'consumption']);
  assert.equal(byPath['rates.tariffCode'].section, 'tariff');
  const text = byPath['customization.texts.aboutUs.intro'];
  assert.equal(text.section, 'document');
  assert.equal((text.after as string).length, PROJECT_HISTORY_LIMITS.valueLength, 'los textos largos se recortan');
  assert.deepEqual([byPath['customization.headerLogoBase64'].before, byPath['customization.headerLogoBase64'].after], [{ file: true }, { file: true }], 'las imágenes nunca van en línea');
  assert.ok(!changes.some((c) => /catalogItemId|\.id$/.test(c.path)), 'campos internos fuera');
  // Orden por sección: Cliente, Equipos, Precios, Consumo, Tarifa, Documento.
  const sections = changes.map((c) => c.section);
  assert.deepEqual([...new Set(sections)], ['client', 'equipment', 'pricing', 'consumption', 'tariff', 'document']);
  assert.deepEqual(sections, [...sections].sort((a, b) => ['client', 'equipment', 'pricing', 'consumption', 'tariff', 'document'].indexOf(a) - ['client', 'equipment', 'pricing', 'consumption', 'tariff', 'document'].indexOf(b)));
}

// Los grupos se emparejan por id: reordenar no es un cambio de cantidades; quitar uno es un solo cambio.
{
  const two = edit((p) => { p.specs.panels.push({ id: 'g2', brandModel: 'Longi 550', powerW: 550, count: 4, unitPriceUSD: 90, catalogItemId: 'cat-3' }); });
  const swapped = edit((p) => { p.specs.panels.unshift({ id: 'g2', brandModel: 'Longi 550', powerW: 550, count: 4, unitPriceUSD: 90, catalogItemId: 'cat-3' }); });
  assert.deepEqual(projectHistoryChanges(two, swapped).changes, [], 'mismo contenido por id, solo cambia el orden');
  const removed = projectHistoryChanges(two, base()).changes;
  assert.deepEqual(removed, [{ path: 'specs.panels[1]', section: 'equipment', before: { summary: '4 × Longi 550' }, after: null, op: 'removed' }]);
}

// La fila de la tarifa y el proveedor elegido se muestran enteros, con su resumen.
{
  const after = edit((p) => {
    (p.rates as Record<string, unknown>).billingTariff = { distributor: 'EDESUR', tariffCode: 'BTS2', energyBlocks: [{ fromKWh: 0, priceDOP: 12 }], fixedChargeDOP: 100 };
    (p.specs.panels[0] as Record<string, unknown>).selectedSupplierInfo = { supplierName: 'Solar Import', priceUSD: 90 };
  });
  const { changes } = projectHistoryChanges(base(), after);
  assert.deepEqual(changes.map((c) => [c.path, c.before, c.after]), [
    ['specs.panels[0].selectedSupplierInfo', null, { summary: 'Solar Import · US$ 90' }],
    ['rates.billingTariff', null, { summary: 'EDESUR · BTS2' }],
  ]);
}

// Seguimiento comercial: un reporte nuevo es una entrada «comercial».
{
  const after = edit((p) => {
    p.commercial.status = 'approved';
    p.commercial.reports = [{ id: 'r1', projectId: 'p1', status: 'approved', note: 'Firmó el contrato', createdAt: '2026-12-03T00:00:00.000Z' }] as never;
  });
  const { changes } = projectHistoryChanges(base(), after);
  assert.deepEqual(changes.map((c) => [c.path, c.section, c.after]), [
    ['commercial.reports[0]', 'commercial', { summary: 'Aprobada: Firmó el contrato' }],
    ['commercial.status', 'commercial', 'approved'],
  ]);
  assert.equal(projectHistoryKind(base(), after, changes), 'commercial');
}

// Tipos de entrada.
{
  assert.equal(projectHistoryKind(undefined, base(), []), 'created');
  assert.equal(projectHistoryKind(base(), { ...base(), isDeleted: true }, []), 'trashed');
  assert.equal(projectHistoryKind({ ...base(), isDeleted: true }, base(), []), 'untrashed');
  const edited = edit((p) => { p.client.name = 'Otro'; });
  assert.equal(projectHistoryKind(base(), edited, projectHistoryChanges(base(), edited).changes), 'edited');
}

// Tope de cambios por entrada: se guarda el total aparte.
{
  const many = edit((p) => { p.financials.customItems = Array.from({ length: 260 }, (_, i) => ({ id: `x${i}`, description: `Extra ${i}`, quantity: 1, unitPriceUSD: i })) as never; });
  const { changes, total } = projectHistoryChanges(base(), many);
  assert.equal(total, 260);
  assert.equal(changes.length, PROJECT_HISTORY_LIMITS.changesPerEntry);
}

// Secciones y valores compactados.
assert.equal(historySection('specs.pricingMode'), 'pricing');
assert.equal(historySection('specs.daytimeLoadRatio'), 'consumption');
assert.equal(historySection('specs.inverters[2].powerKW'), 'equipment');
assert.equal(historySection('folderId'), 'proposal');
assert.deepEqual(compactHistoryValue('data:image/png;base64,AAAA'), { file: true });
assert.deepEqual(compactHistoryValue(Array(40).fill(1)), { items: 40 });
assert.deepEqual(compactHistoryValue(['a', 'b']), ['a', 'b']);

console.log('Historial de propuestas: contenido comparable, diff por secciones, listas por id y tipos de entrada.');
