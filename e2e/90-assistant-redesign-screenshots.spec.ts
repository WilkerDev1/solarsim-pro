/**
 * Capturas de revisión del nuevo lenguaje visual del asistente (web móvil 360/390 y escritorio 1440, claro y oscuro), del
 * bundle real con el backend y el Gemini SINTÉTICOS. No es una prueba de regresión: solo corre con
 * `E2E_REDESIGN_SHOTS=1` y escribe PNG fuera del repositorio (`E2E_SCREENSHOT_DIR`, por defecto
 * `/tmp/solarsim-web-redesign-screenshots`). Los estados animados que se capturan son REALES: la herramienta en curso es
 * la generación verdadera del PDF y «Pensando…» es una petición al modelo retenida a propósito.
 */
import { chromium, expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ACCOUNTS, PROPOSAL_NAME, syntheticPriceList } from './helpers/fixtures';
import { installMockBackend, lastUserText, trailingToolResponses, type GeminiCall, type GeminiScript, type MockBackend } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, expectSyntheticNetworkOnly, isMobileProject, openApp, seedStorage, sendChat, waitForSplash } from './helpers/app';
import { openAssistantPanel, openProposal } from './helpers/navigation';

const DIR = process.env.E2E_SCREENSHOT_DIR || '/tmp/solarsim-web-redesign-screenshots';
mkdirSync(DIR, { recursive: true });
test.skip(!process.env.E2E_REDESIGN_SHOTS, 'Capturas de revisión: E2E_REDESIGN_SHOTS=1');

type Theme = 'light' | 'dark';

/** Captura del viewport con las animaciones congeladas en su estado actual (sin cursor). */
async function capture(page: Page, name: string): Promise<void> {
  await waitForSplash(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => undefined);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(DIR, name), caret: 'hide' });
}

/** Retiene las peticiones al modelo mientras `hold()` está activo (para ver «Pensando…» real). */
async function geminiValve(page: Page) {
  let open: () => void = () => undefined;
  let gate: Promise<void> | null = null;
  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    if (gate && route.request().method() === 'POST') await gate;
    await route.fallback();
  });
  return {
    hold() { gate = new Promise<void>((resolve) => { open = resolve; }); },
    release() { const done = open; gate = null; done(); },
  };
}

/** Guion: búsqueda real de la propuesta, PDF fusionado real y enlace que espera confirmación. */
const deliverablesScript: GeminiScript = (call) => {
  const text = lastUserText(call.body);
  const names = trailingToolResponses(call.body).map((r) => r.name);
  if (names.includes('search_projects')) return [{ functionCall: { name: 'get_proposal_deliverables', args: {} } }];
  if (names.includes('get_proposal_deliverables'))
    return [{ text: 'El PDF fusionado está listo en su tarjeta. No hay enlace publicado: lo preparo y espera tu confirmación.' }, { functionCall: { name: 'publish_proposal_link', args: {} } }];
  if (names.includes('publish_proposal_link')) return [{ text: 'Confirma en la tarjeta para publicar el enlace.' }];
  if (/fusionado/i.test(text)) return [{ functionCall: { name: 'search_projects', args: { query: 'Clínica Sintética Norte' } } }];
  return [{ text: 'De acuerdo. Puedo preparar la propuesta, revisar precios o generar el PDF y el enlace.' }];
};

async function boot(page: Page, theme: Theme, gemini?: GeminiScript): Promise<MockBackend> {
  const backend = await installMockBackend(page, { gemini });
  await seedStorage(page, { theme });
  await openApp(page, ACCOUNTS.EDITOR);
  await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b).*$/);
  return backend;
}

/** Conversación con una propuesta: estados vivos (opcionales) y luego entregables + aprobación pendiente. */
async function deliverablesConversation(page: Page, shots: { live?: string; thinking?: string }) {
  const valve = await geminiValve(page);
  await openProposal(page, PROPOSAL_NAME);
  await openAssistantPanel(page);
  if (shots.thinking) {
    valve.hold();
    await sendChat(page, 'Hola, ¿qué puedes hacer con esta propuesta?');
    await expect(page.locator('.aia-thinking-shimmer')).toBeVisible();
    await page.waitForTimeout(3200);
    await capture(page, shots.thinking);
    valve.release();
    await expect(page.getByText('De acuerdo. Puedo preparar la propuesta')).toBeVisible();
  }
  await sendChat(page, 'dame el PDF fusionado y el enlace de esta propuesta');
  if (shots.live) {
    const running = page.locator('.aia-agent-tool-call[data-state="running"]');
    await expect(running).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(1200);
    await capture(page, shots.live);
  }
  await expect(page.locator('[data-deliverables-card]').first()).toBeVisible({ timeout: 150_000 });
  await expect(page.locator('[data-approval="pending"]').last()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Confirma en la tarjeta para publicar el enlace.')).toBeVisible();
}

test.describe('Asistente rediseñado: web móvil', () => {
  test.beforeEach(({}, testInfo) => test.skip(!isMobileProject(testInfo), 'Solo shell móvil'));

  for (const theme of ['light', 'dark'] as const) {
    test(`360: portada y estados reales (${theme})`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: 360, height: 800 });
      const backend = await boot(page, theme, deliverablesScript);
      await expect(page.locator('.assistant-home[data-variant="screen"]')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await capture(page, `360-home-${theme}.png`);
      await deliverablesConversation(page, { live: `360-chat-states-${theme}.png`, thinking: `360-chat-thinking-${theme}.png` });
      await expectNoHorizontalOverflow(page);
      expectSyntheticNetworkOnly(backend);
    });

    test(`390: portada (${theme})`, async ({ page }) => {
      const backend = await boot(page, theme);
      await expect(page.locator('.assistant-home[data-variant="screen"]')).toBeVisible();
      await capture(page, `390-home-${theme}.png`);
      expectSyntheticNetworkOnly(backend);
    });
  }

  test('390: cajón, entregables y aprobación (claro)', async ({ page }) => {
    test.setTimeout(240_000);
    const backend = await boot(page, 'light', deliverablesScript);
    await deliverablesConversation(page, {});
    const card = page.locator('[data-deliverables-card]').first();
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await capture(page, '390-chat-deliverables-light.png');
    await page.locator('[role="log"]').evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await page.waitForTimeout(2200);
    await capture(page, '390-chat-approval-light.png');
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await expect(page.getByRole('dialog', { name: 'Navegación' })).toBeVisible();
    await capture(page, '390-drawer-light.png');
    expectSyntheticNetworkOnly(backend);
  });

  test('390: escáner, revisión (claro)', async ({ page }) => {
    test.setTimeout(180_000);
    const script: GeminiScript = (call: GeminiCall) => {
      if (call.kind === 'generate')
        return [{ text: JSON.stringify({
          detectedSupplierName: 'Distribuidora QA (ficticia)', currencyDetected: 'USD', documentTitle: 'Lista de precios sintética',
          items: [
            { extractedModelName: 'Panel QA Sintético 640W', brand: 'QA Sintético', equipmentType: 'panel', originalCurrency: 'USD', originalPrice: 96.5, sourcePage: 1, sourceText: 'Panel QA Sintético 640W ......... US$ 96.50' },
            { extractedModelName: 'Inversor QA Sintético 12kW', brand: 'QA Sintético', equipmentType: 'inverter', originalCurrency: 'USD', originalPrice: 0, sourcePage: 1, sourceText: 'Inversor QA Sintético 12kW ...... (consultar)' },
          ],
        }) }];
      if (trailingToolResponses(call.body).some((r) => r.name === 'scan_document')) return [{ text: 'Leí 2 filas: una con precio y otra sin precio. Nada se guardó todavía.' }];
      const fileId = /\(id ([^,\s)]+)/.exec(lastUserText(call.body))?.[1];
      return fileId ? [{ functionCall: { name: 'scan_document', args: { fileId, kind: 'price_list', supplierName: 'Distribuidora QA' } } }] : [{ text: 'De acuerdo.' }];
    };
    const backend = await boot(page, 'light', script);
    await openProposal(page, PROPOSAL_NAME);
    await openAssistantPanel(page);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Adjuntar archivos' }).last().click()]);
    await chooser.setFiles({ name: 'lista-precios-sintetica.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await syntheticPriceList()) });
    await sendChat(page, 'Escanea esta lista de precios del proveedor');
    const card = page.locator('[data-scan-card="price_list"]').first();
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Leí 2 filas')).toBeVisible();
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await capture(page, '390-chat-scanner-light.png');
    expectSyntheticNetworkOnly(backend);
  });

  test('390: modo voz con micrófono sintético (claro)', async ({}, testInfo: TestInfo) => {
    // Navegador propio con dispositivo de audio falso de Chromium (tono sintético): nivel real del AnalyserNode.
    const use = testInfo.project.use;
    const browser = await chromium.launch({ executablePath: use.launchOptions?.executablePath, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    const context = await browser.newContext({
      viewport: use.viewport ?? undefined, deviceScaleFactor: use.deviceScaleFactor, isMobile: use.isMobile, hasTouch: use.hasTouch, userAgent: use.userAgent,
      baseURL: use.baseURL, locale: use.locale, timezoneId: use.timezoneId, serviceWorkers: 'block', permissions: ['microphone'],
    });
    const page = await context.newPage();
    const backend = await boot(page, 'light');
    await openAssistantPanel(page);
    await page.getByRole('button', { name: 'Grabar nota de voz' }).click();
    const sheet = page.locator('.voice-sheet[data-state="recording"]');
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(3300);
    const levels = await sheet.locator('.voice-sheet-wave > i').evaluateAll((bars) => bars.map((bar) => Number((bar as HTMLElement).style.getPropertyValue('--level'))));
    console.log(`niveles reales del micrófono sintético: ${levels.join(' ')}`);
    await capture(page, '390-voice-light.png');
    await page.getByRole('button', { name: 'Descartar nota de voz' }).click();
    await expect(sheet).toHaveCount(0);
    expectSyntheticNetworkOnly(backend);
    await browser.close();
  });
});

test.describe('Asistente rediseñado: escritorio 1440 (web ≥ 1024 px = Electron)', () => {
  test.beforeEach(({}, testInfo) => test.skip(isMobileProject(testInfo), 'Solo escritorio'));

  for (const theme of ['light', 'dark'] as const) {
    test(`1440: escritorio intacto y panel del asistente (${theme})`, async ({ page }) => {
      test.setTimeout(240_000);
      const backend = await boot(page, theme, deliverablesScript);
      await expect(page.locator('.assistant-fab')).toBeVisible();
      await capture(page, `1440-desktop-${theme}.png`);
      await page.getByRole('button', { name: /^Abrir asistente de IA/ }).click();
      await expect(page.locator('.assistant-home[data-variant="panel"]')).toBeVisible();
      await capture(page, `1440-desktop-assistant-home-${theme}.png`);
      await page.getByRole('button', { name: 'Cerrar asistente' }).click();
      await deliverablesConversation(page, theme === 'light' ? { live: '1440-desktop-assistant-live-light.png' } : {});
      // Abrir/cerrar no pierde el hilo.
      await page.getByRole('button', { name: 'Cerrar asistente' }).click().catch(() => undefined);
      await openAssistantPanel(page);
      await expect(page.locator('[data-deliverables-card]').first()).toBeVisible();
      await page.locator('[role="log"]').evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
      await capture(page, `1440-desktop-assistant-${theme}.png`);
      expectSyntheticNetworkOnly(backend);
    });
  }
});
