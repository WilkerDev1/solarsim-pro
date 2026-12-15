import { BENCHMARK_PROJECT } from '../../../src/engine/referenceCase';
import { calculateProjectFinancialSummary } from '../../../src/engine/financeEngine';

/** Fixtures shared by the viewer suites: stored links, publication bodies and an in-memory KV. */

export const inDays = (days: number) => new Date(Date.now() + days * 86400_000).toISOString();

/** Shared defaults are frozen: a test that needs a variant spreads them. Summary of a minimal stored link (6 kWp, 9,000 kWh/año, US$ 10,000). */
export const BASE_SUMMARY = { systemCapacityKWp: 6, annualConsumptionKWh: 9000, annualProductionKWh: 9500, energyCoveragePct: 100, grossInvestmentUSD: 10000, itbisSavedUSD: 900, ley5707CreditUSD: 2000, monthlyBreakdown: [] };
export const BASE_CLIENT = Object.freeze({ name: 'Cliente', projectId: 'SP-1', quoteNumber: 'C-1', province: 'Santiago' });
export const BASE_SPECS = Object.freeze({ panelCount: 10, panelPowerW: 600, panelBrandModel: 'Panel', inverterCount: 1, inverterBrandModel: 'Inversor', hasBattery: false });
export const BASE_RATES = Object.freeze({ distributor: 'EDENORTE', tariffCode: 'BTS1' });
export const TAX_FINANCIALS = Object.freeze({ applyITBISExemption: true, applyLey5707: true });

/**
 * A stored link as the KV holds it. Each `project` section passed replaces the default one (no deep merge, so a test
 * controls exactly which legacy fields exist); `summary` is merged over `BASE_SUMMARY`; `extra` sets top-level fields.
 */
export function storedLink(project: Record<string, unknown> = {}, summary: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): any {
  return {
    id: 'fixture', createdAt: new Date().toISOString(), expiresAt: inDays(1), validityDays: 7,
    project: { id: 'p', client: BASE_CLIENT, specs: BASE_SPECS, rates: BASE_RATES, financials: TAX_FINANCIALS, ...project },
    summary: { ...BASE_SUMMARY, ...summary },
    ...extra,
  };
}

export const benchmarkSummary = () => calculateProjectFinancialSummary(BENCHMARK_PROJECT, 'legacy');

/** A `POST /api/share` body. `project` is merged over a copy of the benchmark project. */
export function sharePayload(project: Record<string, unknown> = {}, summary: unknown = benchmarkSummary(), snapshot: Record<string, unknown> = {}): any {
  return { project: { ...structuredClone(BENCHMARK_PROJECT), ...project }, summary, validityDays: 7, calculationSnapshot: { mode: 'legacy', capturedAt: new Date().toISOString(), organizationId: 'o', policyVersion: 1, ...snapshot } };
}

/** What the Worker really receives: JSON, so without `undefined` values. */
export const asJson = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** KV double with `list` pagination of `pageSize` keys. */
export function memoryKv(pageSize = 50) {
  const rows = new Map<string, string>();
  const kv = {
    get: async (key: string) => rows.get(key) ?? null,
    put: async (key: string, value: string) => { rows.set(key, value); },
    delete: async (key: string) => { rows.delete(key); },
    list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
      const all = [...rows.keys()].filter((key) => key.startsWith(prefix)).sort();
      const offset = cursor ? Number(cursor) : 0;
      const end = Math.min(offset + pageSize, all.length);
      return { keys: all.slice(offset, end).map((name) => ({ name })), list_complete: end === all.length, cursor: String(end) };
    },
  };
  return { rows, kv };
}

/** Slice of the rendered energy-flow section. */
export const flowSection = (html: string) => {
  const start = html.indexOf('<section data-energy-flow=');
  return html.slice(start, html.indexOf('</section>', start) + 10);
};
