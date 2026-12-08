// Hallazgos de la segunda revisión del parche de los registros (Codex y recomprobación con modelo real, 8 de diciembre de 2026).
//  1. Una lista entera en pesos no reconvierte ni deja sin convertir por un falso «sin cambios»: un % guardado no es un monto,
//     un equipo se reconoce por su modelo y no por su sitio, y un monto que vuelve redondeado a centavos ya está en US$.
//  2. Una ruta que no existe y su reintento con la ruta sugerida son el mismo intento: el fallo quedó recuperado.
//  3. El botón «Confirmar» sobre algo que sigue en la red no se cuenta como aplicado; su fallo llega al acumulador vigente; y lo
//     que se llevó un turno que no salió, vuelve.
//  4. La frase que solo comenta el sello de la factura no es una nota.
import assert from 'node:assert/strict';
import { BENCHMARK_PROJECT } from '../engine/referenceCase';
import { valueInFieldCurrency } from '../domain/proposalCurrency';
import { initialTurnState, recoveredToolCalls, reduceTurnEvents, type AssistantTurnEvent } from '../features/agentTools/appAssistant/turnEvents';
import { confirmationContext, mergeButtonOutcomes, NO_CONFIRMATION, noButtonOutcomes, noteButtonConfirm, noteButtonFailure } from '../features/assistant/session/chatConfirmation';
import { isStampOnly } from '../features/assistant/session/invoiceExtraction';
import type { ProjectSimulation } from '../types';

const RATE = 61.1;
const project = (patch: (p: ProjectSimulation) => void): ProjectSimulation => {
  const p = structuredClone(BENCHMARK_PROJECT);
  patch(p);
  return p;
};
const rows = (result: ReturnType<typeof valueInFieldCurrency>) => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value as Record<string, unknown>[];
};

// ── 1. Listas enteras en pesos ───────────────────────────────────────────────────────────────────────────────────────────────
{
  // Un 5 % guardado que pasa a RD$ 5 fijos: el 5 anterior no eran dólares.
  const p = project((x) => { x.financials.customDiscounts = [{ id: 'd1', description: 'Promo', type: 'percentage', value: 5 }] as never; });
  const out = rows(valueInFieldCurrency('financials.customDiscounts', [{ id: 'd1', description: 'Promo', type: 'fixed', value: 5 }], 'DOP', RATE, { project: p }));
  assert.ok(Math.abs((out[0].value as number) - 5 / RATE) < 0.001, `RD$ 5 fijos son ~US$ 0,08, no US$ 5: ${out[0].value}`);
  // Un descuento fijo que vuelve igual sigue en US$.
  const fixed = project((x) => { x.financials.customDiscounts = [{ id: 'd1', description: 'Promo', type: 'fixed', value: 100 }] as never; });
  assert.equal(rows(valueInFieldCurrency('financials.customDiscounts', [{ id: 'd1', description: 'Promo', type: 'fixed', value: 100 }], 'DOP', RATE, { project: fixed }))[0].value, 100);
}
{
  // Paneles A (US$ 100) y B (US$ 95); se envía [B, C a RD$ 6.000]: B no se compara con A por su sitio.
  const p = project((x) => {
    const { id: _id, catalogItemId: _catalog, ...base } = x.specs.panels![0] as unknown as Record<string, unknown>;
    x.specs.panels = [{ ...base, brandModel: 'Panel A 600W', unitPriceUSD: 100 }, { ...base, brandModel: 'Panel B 620W', unitPriceUSD: 95 }] as never;
  });
  const base = p.specs.panels![0];
  const out = rows(valueInFieldCurrency('specs.panels', [
    { ...base, brandModel: 'Panel B 620W', unitPriceUSD: 95 },
    { ...base, brandModel: 'Panel C 650W', unitPriceUSD: 6000 },
  ], 'DOP', RATE, { project: p }));
  assert.equal(out[0].unitPriceUSD, 95, 'B ya estaba en US$ 95 aunque cambie de sitio');
  assert.ok(Math.abs((out[1].unitPriceUSD as number) - 6000 / RATE) < 0.01, `C es nuevo y viene en pesos: ${out[1].unitPriceUSD}`);
}
{
  // Un extra guardado en US$ 196,3993 que vuelve como 196,40 no se divide otra vez.
  const p = project((x) => { x.financials.customItems = [{ id: 'i1', description: 'Grúa', quantity: 1, unitPriceUSD: 196.3993 }] as never; });
  const out = rows(valueInFieldCurrency('financials.customItems', [{ id: 'i1', description: 'Grúa', quantity: 1, unitPriceUSD: 196.4 }], 'DOP', RATE, { project: p }));
  assert.equal(out[0].unitPriceUSD, 196.4);
}

// ── 2. Ruta inexistente y su reintento ───────────────────────────────────────────────────────────────────────────────────────
{
  const call = (callId: string, path: string, status: 'error' | 'applied'): AssistantTurnEvent[] => [
    { type: 'tool_call_started', callId, name: 'edit_proposal', args: { proposalId: 'p1', ops: [{ op: 'set', path, valueJson: '23', currency: 'DOP' }] } },
    { type: 'tool_call_finished', callId, name: 'edit_proposal', status, proposalId: 'p1', changes: [], ...(status === 'error' ? { error: { code: 'invalid_edits', message: 'La ruta no existe.' } } : {}) } as AssistantTurnEvent,
  ];
  const run = (first: string, second: string) => reduceTurnEvents(initialTurnState('t'), [...call('c0', first, 'error'), ...call('c1', second, 'applied'), { type: 'turn_finished', summary: {} }]);
  assert.deepEqual(recoveredToolCalls(run('energyCostPerKWh', 'rates.energyCostPerKWh')), ['c0'], 'la ruta corta se recupera con la sugerida');
  assert.deepEqual(recoveredToolCalls(run('contactPhone', 'client.contactPhone')), ['c0']);
  assert.deepEqual(recoveredToolCalls(run('energyCostPerKWh', 'client.contactPhone')), [], 'otra sección no lo recupera');
}

// ── 3. Botón de confirmar ────────────────────────────────────────────────────────────────────────────────────────────────────
{
  const out = noButtonOutcomes();
  noteButtonConfirm(out, 'Revocar enlace', { success: true }, true);
  noteButtonConfirm(out, 'Anexar factura', { success: true }, false);
  const context = confirmationContext(NO_CONFIRMATION, out);
  assert.deepEqual(context.confirmedByButton, ['Anexar factura']);
  assert.deepEqual(context.confirmedInProgress, ['Revocar enlace'], 'lo que sigue en la red no se da por aplicado');
  assert.match(String(context.confirmedInProgressNote), /aún no hay resultado/);

  // El turno se llevó `out`; el fallo llega después, al acumulador vigente.
  const current = noButtonOutcomes();
  noteButtonFailure(current, 'Revocar enlace', 'Sin conexión.');
  assert.deepEqual(confirmationContext(NO_CONFIRMATION, current).confirmationFailed, [{ title: 'Revocar enlace', error: 'Sin conexión.' }]);

  // Si falla antes del turno siguiente, ya no figura como en curso.
  noteButtonFailure(out, 'Revocar enlace', 'Sin conexión.');
  assert.deepEqual(out.running, []);
  assert.equal(out.failed.length, 1);

  // Un turno que no salió devuelve lo que se llevó.
  const later = noButtonOutcomes();
  later.rejected.push('Mandar a la papelera');
  const merged = mergeButtonOutcomes(out, later);
  assert.deepEqual([merged.confirmed, merged.rejected], [['Anexar factura'], ['Mandar a la papelera']]);

  noteButtonConfirm(out, 'Otro', { success: false, error: 'Este cambio ya se resolvió.' }, false);
  assert.equal(out.failed.length, 1, 'lo ya resuelto no se anota');
}

// ── 4. Sello de la factura ───────────────────────────────────────────────────────────────────────────────────────────────────
assert.equal(isStampOnly('La factura tiene la marca DUPLICADO; los datos se toman tal como aparecen.'), true);
assert.equal(isStampOnly('Factura marcada como DUPLICADO.'), true);
assert.equal(isStampOnly('Nota a mano: el medidor 4471 se cambió en marzo; factura duplicada por reclamo 2231.'), false, 'una nota con datos se conserva');
assert.equal(isStampOnly('El consumo de marzo es dudoso porque el sello DUPLICADO tapa la cifra.'), false, 'una duda de lectura que menciona el sello se conserva');
assert.equal(isStampOnly('Factura duplicado; el titular no se lee bien.'), false);
assert.equal(isStampOnly('El cliente pide instalar en el techo del almacén.'), false);

console.log('testAssistantReviewFollowUps: OK');
