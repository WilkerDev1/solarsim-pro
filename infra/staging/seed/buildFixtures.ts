// Genera los datos SINTÉTICOS del staging web a partir del caso de referencia del motor (BENCHMARK_PROJECT).
// Ningún dato real: nombres inventados, correos en `.invalid`, teléfonos 000 y RNC vacío.
//   npx tsx infra/staging/seed/buildFixtures.ts <salida.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { BENCHMARK_PROJECT, BENCHMARK_LEGACY_SPECS } from '../../../src/engine/referenceCase';

const ORGS = [
  { key: 'a', prefix: 'stg-a-', company: 'Organización Sintética A' },
  { key: 'b', prefix: 'stg-b-', company: 'Organización Sintética B' },
] as const;

const PROPOSALS = [
  { slug: 'clinica-norte', name: 'Clínica Sintética Norte', factor: 1, status: 'Final' },
  { slug: 'colmado-sur', name: 'Colmado Sintético Sur', factor: 0.35, status: 'Borrador' },
] as const;

const STAMP = '2026-01-15T12:00:00.000Z';

export function buildFixtures() {
  const version = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version as string;
  const orgs = ORGS.map((org) => {
    const clients = PROPOSALS.map((p, index) => ({
      id: `${org.prefix}cli-${p.slug}`,
      kind: 'empresa' as const,
      name: `${p.name} (${org.key.toUpperCase()})`,
      taxId: '',
      phone: '000-000-0000',
      email: `contacto-${p.slug}@${org.key}.staging.invalid`,
      address: `Calle Ficticia ${index + 1}, Sector de Prueba`,
      province: 'Santo Domingo',
      notes: 'Cliente sintético del staging web. No es una persona ni una empresa real.',
    }));
    const legacy = BENCHMARK_LEGACY_SPECS;
    const equipment = [
      { id: `${org.prefix}eq-panel`, type: 'panel', brand: 'QA Sintético', modelSeries: `P${legacy.panelPowerW}`, displayName: `Panel sintético ${legacy.panelPowerW} W`, powerW: legacy.panelPowerW, efficiencyPct: legacy.panelEfficiency, tempCoeff: legacy.tempCoeff },
      { id: `${org.prefix}eq-inverter`, type: 'inverter', brand: 'QA Sintético', modelSeries: `H${legacy.inverterPowerKW}K`, displayName: `Inversor sintético ${legacy.inverterPowerKW} kW`, powerKW: legacy.inverterPowerKW },
      { id: `${org.prefix}eq-battery`, type: 'battery', brand: 'QA Sintético', modelSeries: 'B16', displayName: 'Batería sintética 16 kWh', capacityKWh: 16, voltageV: 48, dodPct: legacy.batteryDOD },
    ];
    const proposals = PROPOSALS.map((p, index) => {
      const base = structuredClone(BENCHMARK_PROJECT);
      return {
        ...base,
        id: `${org.prefix}prop-${p.slug}`,
        createdAt: STAMP,
        updatedAt: STAMP,
        status: p.status,
        clientId: clients[index].id,
        client: {
          ...base.client,
          name: clients[index].name,
          company: clients[index].name,
          address: clients[index].address,
          contactEmail: clients[index].email,
          contactPhone: clients[index].phone,
          projectId: `STG-${org.key.toUpperCase()}-${index + 1}`,
          quoteNumber: `STG-${org.key.toUpperCase()}-${index + 1}`,
        },
        monthlyConsumption: base.monthlyConsumption.map((kwh) => Math.round(kwh * p.factor)),
      };
    });
    return { key: org.key, prefix: org.prefix, company: org.company, clients, equipment, proposals };
  });
  return { meta: { synthetic: true, clientVersion: version, source: 'BENCHMARK_PROJECT' }, orgs };
}

const output = process.argv[2];
if (output) {
  const fixtures = buildFixtures();
  const text = JSON.stringify(fixtures);
  // Defensa: los datos de contacto del caso de referencia no deben llegar al staging.
  for (const leak of [BENCHMARK_PROJECT.client.contactEmail, BENCHMARK_PROJECT.client.contactPhone, BENCHMARK_PROJECT.client.name, BENCHMARK_PROJECT.client.company, BENCHMARK_PROJECT.client.address])
    if (leak && text.includes(leak)) throw new Error('Los fixtures contienen datos de contacto del caso de referencia');
  writeFileSync(output, text);
  console.log(`Fixtures sintéticos: ${fixtures.orgs.length} organizaciones → ${output}`);
}
