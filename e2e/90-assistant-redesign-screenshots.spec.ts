/**
 * Capturas de revisión del nuevo lenguaje visual del asistente (web móvil 360/390 y escritorio 1440, claro y oscuro), del
 * bundle real con el backend y el Gemini SINTÉTICOS. No es una prueba de regresión: solo corre con
 * `E2E_REDESIGN_SHOTS=1` y escribe PNG fuera del repositorio (`E2E_SCREENSHOT_DIR`, por defecto
 * `/tmp/solarsim-web-redesign-screenshots`). Los estados animados que se capturan son REALES: la herramienta en curso es
 * la generación verdadera del PDF y «Pensando…» es una petición al modelo retenida a propósito. Además de capturar,
 * comprueba los flujos sin instrucciones: leer una lista de precios → abrir la revisión → fila bloqueada «Sin precio» →
 * cerrar (Escape y botón) con el foco de vuelta en «Revisar N equipos» sin cerrar el panel ni detener el turno; PDF y
 * enlace cuando ambos existen (descargar y copiar); y los casos límite (nombre largo, 360 px, panel acoplado estrecho,
 * claro/oscuro, zoom 200 %) sin recortes horizontales.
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

/** Ninguna acción rápida queda bajo las sugerencias ni el compositor: todas a la vista sin desplazar (above the fold). */
async function expectQuickActionsAboveFold(page: Page): Promise<void> {
  await expect(page.locator('.assistant-home-card')).toHaveCount(5);
  const layout = await page.evaluate(() => {
    const panel = document.querySelector('.assistant-widget-panel')!;
    const limits = [...panel.querySelectorAll('.assistant-prompt-strip, .chat-composer')].map((el) => el.getBoundingClientRect().top).filter((top) => top > 0);
    const log = panel.querySelector('[role="log"]')!;
    return {
      limit: Math.min(...limits),
      top: log.getBoundingClientRect().top,
      scrollTop: log.scrollTop,
      cards: [...panel.querySelectorAll('.assistant-home-card')].map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, text: el.textContent }; }),
    };
  });
  expect(layout.scrollTop, 'la portada se lee desde arriba').toBe(0);
  for (const card of layout.cards) {
    expect(card.top, `${card.text} no queda por encima del registro`).toBeGreaterThanOrEqual(layout.top - 1);
    expect(card.bottom, `${card.text} visible sin desplazar (borde ${card.bottom} ≤ ${layout.limit})`).toBeLessThanOrEqual(layout.limit + 1);
  }
}

/** Shell móvil: la ventana nunca se desplaza y el compositor queda pegado abajo (sin huecos); solo se desplaza el registro. */
async function expectScrollConfined(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const composer = document.querySelector('.assistant-fullscreen .chat-composer')!.getBoundingClientRect();
    const panel = document.querySelector('.assistant-fullscreen')!;
    const header = panel.querySelector('.assistant-widget-header')!.getBoundingClientRect();
    return { headerTop: header.top - panel.getBoundingClientRect().top, panelScroll: panel.scrollTop, scrollY: window.scrollY, root: document.scrollingElement?.scrollTop ?? 0, body: document.body.scrollTop, gap: window.innerHeight - composer.bottom };
  });
  expect([metrics.scrollY, metrics.root, metrics.body], 'la ventana no se desplazó').toEqual([0, 0, 0]);
  expect([metrics.panelScroll, Math.round(metrics.headerTop)], 'el marco del panel no se desplazó (cabecera a la vista)').toEqual([0, 0]);
  // Bajo el compositor solo queda su pie («Contexto y privacidad»): ningún hueco vacío hasta el borde inferior.
  expect(Math.abs(metrics.gap), `sin hueco bajo el compositor (${metrics.gap}px)`).toBeLessThanOrEqual(1);
}

/** Ningún contenido del asistente se recorta en horizontal (tarjetas, filas, botones). */
async function expectAssistantNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => [...document.querySelectorAll('.assistant-widget-log, .assistant-widget-log .ai-card, .assistant-widget-log .ai-card *')]
    .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'hidden' && (el as HTMLElement).offsetParent !== null)
    .map((el) => `${el.tagName.toLowerCase()}.${(el as HTMLElement).className}`));
  expect(overflow, 'sin recortes horizontales en el asistente').toEqual([]);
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
  if (/ya está el enlace/i.test(text)) return names.length ? [{ text: 'Listo: el PDF y el enlace están en la tarjeta.' }] : [{ functionCall: { name: 'get_proposal_deliverables', args: {} } }];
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

/** Nombre largo a propósito: no debe desbordar ni tapar el precio ni el botón. */
const LONG_NAME = 'Panel QA Sintético Bifacial Monocristalino de Alta Eficiencia Serie Extendida Doble Vidrio 640W';
const SCAN_FILE = 'lista-precios-sintetica.pdf';
const scannerScript: GeminiScript = (call: GeminiCall) => {
  if (call.kind === 'generate')
    return [{ text: JSON.stringify({
      detectedSupplierName: 'Distribuidora QA (ficticia)', currencyDetected: 'USD', documentTitle: 'Lista de precios sintética',
      items: [
        { extractedModelName: LONG_NAME, brand: 'QA Sintético', equipmentType: 'panel', originalCurrency: 'USD', originalPrice: 96.5, sourcePage: 1, sourceText: 'Panel QA Sintético 640W ......... US$ 96.50' },
        { extractedModelName: 'Inversor QA Sintético 12kW', brand: 'QA Sintético', equipmentType: 'inverter', originalCurrency: 'USD', originalPrice: 0, sourcePage: 1, sourceText: 'Inversor QA Sintético 12kW ...... (consultar)' },
      ],
    }) }];
  if (trailingToolResponses(call.body).some((r) => r.name === 'scan_document')) return [{ text: 'Leí 2 filas: una con precio y otra sin precio. Nada se guardó todavía.' }];
  if (/gracias/i.test(lastUserText(call.body))) return [{ text: 'A ti. Sigo aquí.' }];
  const fileId = /\(id ([^,\s)]+)/.exec(lastUserText(call.body))?.[1];
  return fileId ? [{ functionCall: { name: 'scan_document', args: { fileId, kind: 'price_list', supplierName: 'Distribuidora QA' } } }] : [{ text: 'De acuerdo.' }];
};

/** Adjunta la lista sintética y espera la tarjeta del escáner (chip «Borrador», dos filas y el botón dominante). */
async function scanPriceList(page: Page) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Adjuntar archivos' }).last().click()]);
  await chooser.setFiles({ name: SCAN_FILE, mimeType: 'application/pdf', buffer: Buffer.from(await syntheticPriceList()) });
  await sendChat(page, 'Escanea esta lista de precios del proveedor');
  const card = page.locator('[data-scan-card="price_list"]').first();
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Leí 2 filas')).toBeVisible();
  await expect(card.locator('.ai-card-pill')).toHaveText('Borrador');
  await expect(card).not.toContainText('nada se guardó');
  const preview = card.locator('[data-scan-preview] > li');
  await expect(preview).toHaveCount(2);
  await expect(preview.first().locator('[data-scan-price="found"]')).toHaveText('US$ 96.50');
  await expect(preview.nth(1).locator('[data-scan-price="missing"]')).toHaveText('Sin precio');
  // Nombre largo: parte líneas en su columna y nunca tapa el precio ni se sale de la tarjeta.
  const geometry = await card.evaluate((el) => {
    const row = el.querySelector('[data-scan-preview] > li')!;
    const name = row.querySelector('.ai-card-row-name')!.getBoundingClientRect();
    const price = row.querySelector('[data-scan-price]')!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const button = el.querySelector('[data-scan-review]')!.getBoundingClientRect();
    return { nameRight: name.right, priceLeft: price.left, priceRight: price.right, cardRight: box.right, buttonRight: button.right, buttonLeft: button.left, cardLeft: box.left };
  });
  expect(geometry.nameRight, 'el nombre no tapa el precio').toBeLessThanOrEqual(geometry.priceLeft + 1);
  expect(geometry.priceRight, 'el precio cabe en la tarjeta').toBeLessThanOrEqual(geometry.cardRight);
  expect(geometry.buttonRight <= geometry.cardRight && geometry.buttonLeft >= geometry.cardLeft, 'el botón cabe en la tarjeta').toBe(true);
  return card;
}

/**
 * Revisión sin instrucciones: «Revisar 2 equipos» abre el detalle (foco dentro) con el PDF, el proveedor, la evidencia y la
 * fila sin precio bloqueada con su error accionable; Escape y «Cerrar revisión» lo cierran y devuelven el foco al botón,
 * sin cerrar el panel ni detener el turno. Nada se aplica.
 */
async function reviewScan(page: Page, card: ReturnType<Page['locator']>, backend: MockBackend, detailShot?: string) {
  const trigger = card.getByRole('button', { name: 'Revisar 2 equipos' });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  const detail = card.locator('[data-scan-detail]');
  await expect(detail).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(detail).toBeFocused();
  await expect(detail).toContainText(SCAN_FILE);
  await expect(detail).toContainText('Distribuidora QA');
  const priced = detail.locator('[data-scan-selection="ready"]');
  await expect(priced.locator('[data-scan-evidence]')).toContainText('Pág. 1');
  const blocked = detail.locator('[data-scan-selection="blocked"]');
  await expect(blocked).toHaveCount(1);
  await expect(blocked.locator('[data-scan-price="missing"]')).toHaveText('Sin precio');
  await expect(blocked.locator('[data-scan-evidence]')).toContainText('(consultar)');
  await expect(blocked.locator('[data-scan-blocked]')).toContainText('no se importa');
  if (detailShot) {
    await detail.evaluate((el) => el.closest('[data-scan-card]')!.scrollIntoView({ block: 'start' }));
    await capture(page, detailShot);
    await detail.focus();
  }
  // Escape cierra solo el detalle: el foco vuelve al disparador y el panel (flotante o no) sigue abierto.
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.assistant-widget-panel')).toBeVisible();
  // Teclado: Enter abre, «Cerrar revisión» cierra y devuelve el foco.
  await page.keyboard.press('Enter');
  await expect(detail).toBeFocused();
  await detail.getByRole('button', { name: 'Cerrar revisión' }).click();
  await expect(detail).toBeHidden();
  await expect(trigger).toBeFocused();
  // Revisar nunca aplica: nada se escribió en el catálogo; y el chat sigue (el turno no se detuvo).
  expect(backend.equipmentBatches).toEqual([]);
  await sendChat(page, 'gracias');
  await expect(page.getByText('A ti. Sigo aquí.')).toBeVisible({ timeout: 30_000 });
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
      await expectQuickActionsAboveFold(page);
      await capture(page, `360-home-${theme}.png`);
      await deliverablesConversation(page, { live: `360-chat-states-${theme}.png`, thinking: `360-chat-thinking-${theme}.png` });
      await expectNoHorizontalOverflow(page);
      expectSyntheticNetworkOnly(backend);
    });

    test(`390: portada (${theme})`, async ({ page }) => {
      const backend = await boot(page, theme);
      await expect(page.locator('.assistant-home[data-variant="screen"]')).toBeVisible();
      await expectQuickActionsAboveFold(page);
      await capture(page, `390-home-${theme}.png`);
      expectSyntheticNetworkOnly(backend);
    });
  }

  test('390: cajón, entregables y aprobación (claro)', async ({ page }) => {
    test.setTimeout(240_000);
    const backend = await boot(page, 'light', deliverablesScript);
    await deliverablesConversation(page, {});
    const card = page.locator('[data-deliverables-card]').first();
    await expect(card.locator('.ai-card-title')).toHaveText('Propuesta lista');
    await expect(card.locator('.ai-card-pill')).toHaveText('Listo');
    await expect(card.locator('[data-deliverables-meta]')).toHaveText(/^\d+ pág\. · [\d.,]+ (KB|MB) · 1 anexo$/);
    await expect(card).not.toContainText('publish_proposal_link');
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await expectScrollConfined(page);
    await expectAssistantNoOverflow(page);
    await capture(page, '390-chat-deliverables-light.png');
    await page.locator('[role="log"]').evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await page.waitForTimeout(2200);
    const approval = page.locator('[data-approval="pending"]').last();
    await expect(approval).toContainText('Confirmación pendiente');
    await expect(approval).toContainText(/Vale hasta \d{1,2}:\d{2}/);
    await expect(approval).not.toContainText('Espera tu confirmación');
    await expect(approval).not.toContainText('¿Lo aplico?');
    await expect(approval.locator('.ai-card-pill')).toHaveCount(0);
    const [reject, confirm] = [approval.getByRole('button', { name: 'Rechazar' }), approval.getByRole('button', { name: 'Confirmar' })];
    expect(Math.abs((await reject.boundingBox())!.y - (await confirm.boundingBox())!.y), 'Rechazar y Confirmar en una fila').toBeLessThan(2);
    await expectScrollConfined(page);
    await capture(page, '390-chat-approval-light.png');
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await expect(page.getByRole('dialog', { name: 'Navegación' })).toBeVisible();
    await capture(page, '390-drawer-light.png');
    expectSyntheticNetworkOnly(backend);
  });

  test('390: escáner, revisión y fila bloqueada (claro)', async ({ page }) => {
    test.setTimeout(180_000);
    const backend = await boot(page, 'light', scannerScript);
    await openProposal(page, PROPOSAL_NAME);
    await openAssistantPanel(page);
    const card = await scanPriceList(page);
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await expectScrollConfined(page);
    await expectAssistantNoOverflow(page);
    await capture(page, '390-chat-scanner-light.png');
    await reviewScan(page, card, backend, '390-chat-scanner-detail-light.png');
    await expectScrollConfined(page);
    expectSyntheticNetworkOnly(backend);
  });

  test('360: escáner con nombre largo (oscuro)', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 360, height: 800 });
    const backend = await boot(page, 'dark', scannerScript);
    await openProposal(page, PROPOSAL_NAME);
    await openAssistantPanel(page);
    const card = await scanPriceList(page);
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await expectNoHorizontalOverflow(page);
    await expectAssistantNoOverflow(page);
    await capture(page, '360-chat-scanner-dark.png');
    expectSyntheticNetworkOnly(backend);
  });

  test('zoom 200 % sobre 360 px: portada y escáner legibles, sin recorte horizontal (claro)', async ({}, testInfo: TestInfo) => {
    test.setTimeout(180_000);
    // 360 CSS px al 200 % = 180 CSS px de ancho de diseño, con el doble de densidad (mismo lienzo físico).
    const use = testInfo.project.use;
    const browser = await chromium.launch({ executablePath: use.launchOptions?.executablePath, args: ['--no-sandbox'] });
    const context = await browser.newContext({
      viewport: { width: 180, height: 400 }, deviceScaleFactor: 4, isMobile: use.isMobile, hasTouch: use.hasTouch, userAgent: use.userAgent,
      baseURL: use.baseURL, locale: use.locale, timezoneId: use.timezoneId, serviceWorkers: 'block',
    });
    const page = await context.newPage();
    const backend = await boot(page, 'light', scannerScript);
    await expect(page.locator('.assistant-home[data-variant="screen"]')).toBeVisible();
    await expectAssistantNoOverflow(page);
    const homeOverflow = await page.locator('.assistant-widget').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(homeOverflow, 'la portada no se recorta').toBeLessThanOrEqual(0);
    await capture(page, '360-zoom200-home-light.png');
    await openProposal(page, PROPOSAL_NAME);
    await openAssistantPanel(page);
    const card = await scanPriceList(page);
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await expectAssistantNoOverflow(page);
    await capture(page, '360-zoom200-light.png');
    expectSyntheticNetworkOnly(backend);
    await browser.close();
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
    test(`1440: escritorio intacto y panel del asistente (${theme})`, async ({ page, context }) => {
      test.setTimeout(300_000);
      const backend = await boot(page, theme, deliverablesScript);
      await expect(page.locator('.assistant-fab')).toBeVisible();
      await capture(page, `1440-desktop-${theme}.png`);
      await page.getByRole('button', { name: /^Abrir asistente de IA/ }).click();
      await expect(page.locator('.assistant-home[data-variant="panel"]')).toBeVisible();
      await expectQuickActionsAboveFold(page);
      await capture(page, `1440-desktop-assistant-home-${theme}.png`);
      await page.getByRole('button', { name: 'Cerrar asistente' }).click();
      await deliverablesConversation(page, theme === 'light' ? { live: '1440-desktop-assistant-live-light.png' } : {});
      // Abrir/cerrar no pierde el hilo.
      await page.getByRole('button', { name: 'Cerrar asistente' }).click().catch(() => undefined);
      await openAssistantPanel(page);
      await expect(page.locator('[data-deliverables-card]').first()).toBeVisible();
      if (theme === 'light') {
        // PDF y enlace cuando ambos existen: confirmar publica (Worker sintético) y la tarjeta ofrece descargar y copiar.
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.locator('[data-approval="pending"]').last().getByRole('button', { name: 'Confirmar' }).click();
        await expect.poll(() => backend.shares.length, { timeout: 30_000 }).toBe(1);
        await sendChat(page, '¿ya está el enlace?');
        await expect(page.getByText('Listo: el PDF y el enlace están en la tarjeta.')).toBeVisible({ timeout: 150_000 });
        const both = page.locator('[data-deliverables-card]').last();
        await expect(both.locator('[data-deliverables-link]')).toHaveAttribute('data-deliverables-link', 'published');
        await expect(both.locator('.ai-card-actions button')).toHaveCount(2);
        const [download] = await Promise.all([page.waitForEvent('download'), both.getByRole('button', { name: 'Descargar PDF' }).click()]);
        expect(download.suggestedFilename()).toMatch(/\.pdf$/);
        await both.getByRole('button', { name: 'Copiar enlace' }).click();
        await expect(both.getByRole('button', { name: 'Enlace copiado' })).toBeVisible();
        const url = await both.locator('[data-deliverables-url]').textContent();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
        await expect(both).toContainText(/Vigente hasta el .+ · \d+ días/);
      }
      await page.locator('[role="log"]').evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
      await expectAssistantNoOverflow(page);
      await capture(page, `1440-desktop-assistant-${theme}.png`);
      expectSyntheticNetworkOnly(backend);
    });
  }

  test('1440: escáner y revisión en el panel flotante (claro)', async ({ page }) => {
    test.setTimeout(180_000);
    const backend = await boot(page, 'light', scannerScript);
    await page.getByRole('button', { name: /^Abrir asistente de IA/ }).click();
    const card = await scanPriceList(page);
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await expectAssistantNoOverflow(page);
    await capture(page, '1440-desktop-assistant-scanner-light.png');
    await reviewScan(page, card, backend, '1440-desktop-assistant-scanner-detail-light.png');
    expectSyntheticNetworkOnly(backend);
  });

  test('1440: panel acoplado estrecho (~300 px) con escáner (claro)', async ({ page }) => {
    test.setTimeout(180_000);
    const backend = await boot(page, 'light', scannerScript);
    await openProposal(page, PROPOSAL_NAME);
    await openAssistantPanel(page);
    await expect(page.locator('.assistant-widget.assistant-docked')).toBeVisible();
    const handle = page.getByRole('separator', { name: 'Cambiar ancho del asistente' });
    await handle.focus();
    for (let i = 0; i < 40 && Number(await handle.getAttribute('aria-valuenow')) > 304; i++) await page.keyboard.press('ArrowRight');
    const width = Number(await handle.getAttribute('aria-valuenow'));
    expect(width).toBeGreaterThanOrEqual(280);
    expect(width).toBeLessThanOrEqual(304);
    const card = await scanPriceList(page);
    await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await expectAssistantNoOverflow(page);
    await capture(page, '1440-desktop-assistant-narrow-light.png');
    await reviewScan(page, card, backend, '1440-desktop-assistant-narrow-detail-light.png');
    await expectAssistantNoOverflow(page);
    expectSyntheticNetworkOnly(backend);
  });
});
