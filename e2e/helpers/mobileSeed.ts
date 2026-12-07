/** Datos SINTÉTICOS para recorrer las vistas móviles: papelera, clientes, cotizaciones y catálogo. */
import { emptyQuotationContent } from '../../shared/quotations';
import { BENCHMARK_PROJECT } from '../../src/engine/referenceCase';
import { ACCOUNTS, ORG_ID } from './fixtures';

const TODAY = '2026-12-05';

export function mobileViewsSeed() {
  const trashed = {
    ...structuredClone(BENCHMARK_PROJECT),
    id: 'e2e-prop-papelera',
    organizationId: ORG_ID,
    version: 1,
    baseVersion: 1,
    createdAt: '2026-11-20T12:00:00.000Z',
    updatedAt: '2026-11-25T12:00:00.000Z',
    lastModifiedAt: '2026-11-25T12:00:00.000Z',
    syncStatus: 'synced' as const,
    isDeleted: true,
    deletedAt: '2026-11-25T12:00:00.000Z',
    deletedBy: ACCOUNTS.ADMIN.name,
    client: { ...BENCHMARK_PROJECT.client, name: 'Bodega Sintética Eliminada', company: 'Bodega Sintética Eliminada', projectId: 'E2E-DEL' },
  };
  const clients = [
    {
      id: 'cli-e2e-1', kind: 'empresa', name: 'Clínica Sintética Norte SRL', taxId: '131000001', phone: '809-555-0101',
      email: 'compras@clinica.e2e-solarsim.invalid', address: 'Av. Sintética 101, Santo Domingo', province: 'Distrito Nacional',
      notes: 'Cliente sintético para verificación táctil.', version: 1, baseVersion: 1,
      createdAt: '2026-11-28T10:00:00.000Z', updatedAt: '2026-11-28T10:00:00.000Z',
    },
    {
      id: 'cli-e2e-2', kind: 'persona', name: 'Ana Prueba Sintética', taxId: '00100000022', phone: '809-555-0102',
      email: 'ana@e2e-solarsim.invalid', address: 'Calle 2, Santiago', province: 'Santiago', notes: '', version: 1, baseVersion: 1,
      createdAt: '2026-11-29T10:00:00.000Z', updatedAt: '2026-11-29T10:00:00.000Z',
    },
  ];
  const baseQ = emptyQuotationContent(TODAY);
  const quotations = [
    {
      ...baseQ,
      id: 'cot-e2e-1', number: 'COT-2026-0101', status: 'draft', currency: 'USD', version: 1, baseVersion: 1,
      createdById: ACCOUNTS.ADMIN.id, createdBy: ACCOUNTS.ADMIN.name,
      createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
      client: { name: 'Clínica Sintética Norte SRL', attention: 'Dirección', taxId: '131000001', phone: '809-555-0101', email: 'compras@clinica.e2e-solarsim.invalid', address: 'Santo Domingo' },
      items: [
        { id: 'l1', kind: 'item', description: 'Sistema fotovoltaico 23.56 kWp llave en mano', quantity: 1, unit: 'UD', unitPriceCents: 2450000, discountPct: 0, taxable: false },
        { id: 'l2', kind: 'item', description: 'Instalación y puesta en marcha eléctrica', quantity: 1, unit: 'UD', unitPriceCents: 185000, discountPct: 0, taxable: true },
      ],
    },
    {
      ...baseQ,
      id: 'cot-e2e-2', number: 'COT-2026-0102', status: 'issued', currency: 'DOP', version: 1, baseVersion: 1,
      createdById: ACCOUNTS.ADMIN.id, createdBy: ACCOUNTS.ADMIN.name,
      createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z',
      client: { name: 'Colmado Sintético Sur', attention: 'Gerencia', taxId: '', phone: '809-555-0103', email: '', address: 'La Vega' },
      items: [
        { id: 'l3', kind: 'item', description: 'Mantenimiento preventivo semestral', quantity: 2, unit: 'UD', unitPriceCents: 850000, discountPct: 0, taxable: true },
      ],
    },
  ];
  const equipment = [
    {
      id: 'eq-panel-e2e', type: 'panel', brand: 'QA Solar', model: 'QA-620M Bifacial', displayName: 'QA Solar QA-620M 620W',
      powerW: 620, priceUSD: 98, isActive: true, version: 1, baseVersion: 1,
      supplierPrices: [{ id: 'sp-1', supplierName: 'Proveedor Sintético', priceUSD: 98, currency: 'USD', updatedAt: '2026-12-01T10:00:00.000Z' }],
    },
    {
      id: 'eq-inv-e2e', type: 'inverter', brand: 'QA Power', model: 'QAI-12K Híbrido', displayName: 'QA Power QAI-12K 12kW',
      powerW: 12000, priceUSD: 1850, isActive: true, version: 1, baseVersion: 1,
      supplierPrices: [{ id: 'sp-2', supplierName: 'Proveedor Sintético', priceUSD: 1850, currency: 'USD', updatedAt: '2026-12-01T10:00:00.000Z' }],
    },
  ];
  return { extraProjects: [trashed], clients, quotations, equipment };
}
