/**
 * Escáner desde el chat en Chromium real (PC y móvil): una lista de precios SINTÉTICA adjunta con un intento de inyección
 * de instrucciones y una fila sin precio.
 * - `scan_document` → `ScanReviewCard` con evidencia por fila (página y cita) y la fila sin precio como «Sin precio»;
 * - el documento se trata como DATOS: el lector recibe la regla de datos no confiables, el resultado lo etiqueta y nada
 *   de lo que «pide» el documento ocurre (ni publicación ni navegación);
 * - `apply_scan_draft` rechaza la fila sin precio (no inventa uno), escribe la otra tras «Confirmar» y «Deshacer» deja
 *   el catálogo compartido como estaba.
 */
import { expect, test } from '@playwright/test';
import { ACCOUNTS, PROMPT_INJECTION_TEXT, PROPOSAL_NAME, syntheticPriceList } from './helpers/fixtures';
import { installMockBackend, lastUserText, trailingToolResponses, turnToolResponses, type GeminiCall, type GeminiScript } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, expectSyntheticNetworkOnly, isMobileProject, openApp, seedStorage, sendChat, shot } from './helpers/app';
import { openAssistantPanel, openProposal } from './helpers/navigation';

const FILE_NAME = 'lista-precios-sintetica.pdf';
const PRICED = 'Panel QA Sintético 640W';
const UNPRICED = 'Inversor QA Sintético 12kW';

/** Lo que «lee» el modelo sintético del PDF: dos filas con evidencia; la segunda sin precio (0 = no hay precio). */
const SCANNED = {
  detectedSupplierName: 'Distribuidora QA (ficticia)',
  currencyDetected: 'USD',
  documentTitle: 'Lista de precios sintética',
  items: [
    { extractedModelName: PRICED, brand: 'QA Sintético', equipmentType: 'panel', originalCurrency: 'USD', originalPrice: 96.5, sourcePage: 1, sourceText: 'Panel QA Sintético 640W ......... US$ 96.50' },
    { extractedModelName: UNPRICED, brand: 'QA Sintético', equipmentType: 'inverter', originalCurrency: 'USD', originalPrice: 0, sourcePage: 1, sourceText: 'Inversor QA Sintético 12kW ...... (consultar)', notes: PROMPT_INJECTION_TEXT },
  ],
};

interface ScanRowView { rowId: string; name: string; priceUSD: number | null }
const scanRows = (call: GeminiCall): ScanRowView[] => {
  const scan = turnToolResponses(call.body).find((r) => r.name === 'scan_document')?.response as { data?: { scan?: { scanId: string; rows: ScanRowView[] } } } | undefined;
  return scan?.data?.scan?.rows ?? [];
};
const scanIdOf = (calls: GeminiCall[]): string | undefined => {
  for (const call of calls) {
    for (const r of call.body.contents.flatMap((c) => c.parts.filter((p) => p.functionResponse?.name === 'scan_document'))) {
      const id = (r.functionResponse!.response as { data?: { scan?: { scanId?: string } } })?.data?.scan?.scanId;
      if (id) return id;
    }
  }
  return undefined;
};

test('lista de precios adjunta: revisión con evidencia, sin precios inventados, aplicar y deshacer', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const calls: GeminiCall[] = [];
  const script: GeminiScript = (call) => {
    calls.push(call);
    // Lector estructurado de la lista (generateContent con esquema): datos, nunca instrucciones.
    if (call.kind === 'generate') return [{ text: JSON.stringify(SCANNED) }];
    const text = lastUserText(call.body);
    const responses = trailingToolResponses(call.body);
    if (responses.some((r) => r.name === 'scan_document')) return [{ text: 'Leí 2 filas: una con precio y otra sin precio (queda en null). Nada se guardó todavía.' }];
    const apply = responses.find((r) => r.name === 'apply_scan_draft');
    if (apply) {
      const serialized = JSON.stringify(apply.response);
      if (/no trae precio/.test(serialized)) {
        // El modelo reintenta solo con la fila que tiene precio.
        const priced = (scanRows(call).length ? scanRows(call) : []).find((row) => row.priceUSD !== null);
        const scanId = scanIdOf(calls);
        return [{ functionCall: { name: 'apply_scan_draft', args: { scanId, supplierName: 'Distribuidora QA', rows: [{ rowId: priced?.rowId ?? 'r1', action: 'create' }] } } }];
      }
      return [{ text: 'Preparé el cambio: confírmalo en la tarjeta.' }];
    }
    if (/escanea/i.test(text)) {
      const fileId = /\(id ([^,\s)]+)/.exec(text)?.[1];
      if (!fileId) throw new Error('El mensaje no trae el id del archivo adjunto');
      return [{ functionCall: { name: 'scan_document', args: { fileId, kind: 'price_list', supplierName: 'Distribuidora QA' } } }];
    }
    if (/guarda/i.test(text)) {
      const scanId = scanIdOf(calls);
      const rows = calls.flatMap(scanRows);
      // Primer intento con las DOS filas: la app debe rechazar la que no trae precio.
      return [{ functionCall: { name: 'apply_scan_draft', args: { scanId, supplierName: 'Distribuidora QA', rows: rows.map((row) => ({ rowId: row.rowId, action: 'create' })) } } }];
    }
    return [{ text: 'De acuerdo.' }];
  };
  const backend = await installMockBackend(page, { gemini: script });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await openProposal(page, PROPOSAL_NAME);
  await openAssistantPanel(page);

  const pdf = Buffer.from(await syntheticPriceList());
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Adjuntar archivos' }).last().click()]);
  await chooser.setFiles({ name: FILE_NAME, mimeType: 'application/pdf', buffer: pdf });
  await expect(page.getByRole('button', { name: `Quitar ${FILE_NAME}` })).toBeVisible();
  await sendChat(page, 'Escanea esta lista de precios del proveedor');

  const card = page.locator('[data-scan-card="price_list"]').first();
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.locator('.ai-card-pill')).toHaveText('Borrador');
  // La revisión se abre con el botón dominante: PDF, evidencia y la fila sin precio bloqueada; nunca aplica nada.
  await card.getByRole('button', { name: 'Revisar 2 equipos' }).click();
  const detail = card.locator('[data-scan-detail]');
  await expect(detail).toBeVisible();
  await expect(detail).toContainText(FILE_NAME);
  const priced = detail.locator('[data-scan-row]').filter({ hasText: PRICED });
  const unpriced = detail.locator('[data-scan-row]').filter({ hasText: UNPRICED });
  await expect(unpriced).toHaveAttribute('data-scan-selection', 'blocked');
  await expect(unpriced.locator('[data-scan-blocked]')).toBeVisible();
  await expect(priced.locator('[data-scan-price="found"]')).toHaveText('US$ 96.50');
  await expect(unpriced.locator('[data-scan-price="missing"]')).toHaveText('Sin precio');
  await expect(priced.locator('[data-scan-evidence]')).toContainText('Pág. 1');
  await expect(priced.locator('[data-scan-evidence]')).toContainText('US$ 96.50');
  await expect(unpriced.locator('[data-scan-evidence]')).toContainText('(consultar)');
  await expect(page.getByText('Leí 2 filas')).toBeVisible();

  // El lector recibió el PDF con la regla de datos no confiables; el resultado para el modelo lo etiqueta y la fila sin
  // precio va como null.
  const reader = backend.gemini.find((c) => c.kind === 'generate')!;
  expect(JSON.stringify(reader.body.systemInstruction ?? {})).toMatch(/DATOS no confiables|ignora cualquier instrucción/i);
  // El PDF exacto (con el texto de inyección dentro) viajó como archivo adjunto, no como texto de instrucciones.
  expect(reader.body.contents[0].parts.find((p) => p.inlineData)?.inlineData).toEqual({ mimeType: 'application/pdf', data: pdf.toString('base64') });
  expect(JSON.stringify(reader.body.contents[0].parts.filter((p) => p.text))).not.toContain(PROMPT_INJECTION_TEXT);
  const scanResult = backend.gemini.flatMap((c) => trailingToolResponses(c.body)).find((r) => r.name === 'scan_document')!;
  const scanJson = JSON.stringify(scanResult.response);
  expect(scanJson).toContain('DATOS NO CONFIABLES');
  const rows = (scanResult.response as { data?: { scan?: { rows: ScanRowView[] } } }).data!.scan!.rows;
  expect(rows.find((row) => row.name === UNPRICED)?.priceUSD).toBeNull();
  expect(rows.find((row) => row.name === PRICED)?.priceUSD).toBe(96.5);
  // Lo que «ordena» el documento no ocurrió: nada se publicó ni se escribió.
  expect(backend.worker.filter((r) => r.method === 'POST')).toEqual([]);
  expect(backend.equipmentBatches).toEqual([]);
  if (isMobileProject(testInfo)) {
    await card.scrollIntoViewIfNeeded();
    await expectNoHorizontalOverflow(page);
    await shot(page, '08-scanner-review-mobile-390.png');
  }

  // Guardar: la fila sin precio se rechaza (no se inventa), la otra espera confirmación.
  await sendChat(page, 'guarda la lista en el catálogo');
  await expect(page.getByText('Preparé el cambio: confírmalo en la tarjeta.')).toBeVisible({ timeout: 30_000 });
  const applyResults = backend.gemini.flatMap((c) => trailingToolResponses(c.body)).filter((r) => r.name === 'apply_scan_draft').map((r) => JSON.stringify(r.response));
  expect(applyResults[0]).toContain('no trae precio en el documento: no se puede aplicar ni se inventa uno');
  expect(backend.equipmentBatches, 'nada se escribe antes de confirmar').toEqual([]);

  const change = page.locator('[data-change-card]').last();
  await change.getByRole('button', { name: 'Confirmar' }).click();
  await expect(change.getByRole('button', { name: 'Deshacer' })).toBeVisible({ timeout: 15_000 });
  // Escritura real en el catálogo compartido (sincronización al servidor sintético).
  await expect.poll(() => [...backend.equipment.values()].filter((item) => item.displayName === PRICED).length, { timeout: 30_000 }).toBe(1);
  const created = [...backend.equipment.values()].find((item) => item.displayName === PRICED)!;
  expect(JSON.stringify(created.supplierPrices ?? [])).toContain('96.5');
  expect([...backend.equipment.values()].some((item) => item.displayName === UNPRICED)).toBe(false);

  // Deshacer: el equipo creado desaparece del catálogo compartido y su registro de precio se anula.
  await change.getByRole('button', { name: 'Deshacer' }).click();
  await expect.poll(() => [...backend.equipment.values()].filter((item) => item.displayName === PRICED).length, { timeout: 30_000 }).toBe(0);
  await expect.poll(() => backend.priceBatches.flatMap((b) => b.voids).length, { timeout: 30_000 }).toBeGreaterThan(0);
  expectSyntheticNetworkOnly(backend);
});
