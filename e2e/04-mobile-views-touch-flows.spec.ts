/**
 * Flujos táctiles reales de las vistas móviles (web < 1024 px) y paridad intacta de escritorio (1440 px):
 * - P0 Ajustes en dos niveles (índice → sección → borrador preservado → acciones finales → Escape → vuelta al chat);
 * - P0 Cotizaciones (píldoras, KPIs 2×2, tarjetas → detalle modal, «Nueva» hoja inferior, editor móvil y líneas apiladas);
 * - P0 Simulador (selector de 4 modos, desglose sin recorte, selector de equipos a pantalla completa, InfoTip táctil);
 * - P0 Vista previa PDF (lienzo escalado, hoja modal de secciones/diseño/exportación, reorden ↑/↓ y Escape);
 * - Propuestas, Resumen, Clientes, Empresa y Papelera (con datos y vacíos) en 320 / 360 / 390 / 430 px, claro y oscuro.
 *
 * Con `E2E_MOBILE_VIEWS_SHOTS=1` guarda el juego completo de capturas en `E2E_SCREENSHOT_DIR` (fuera del repo).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { emptyQuotationContent } from '../shared/quotations';
import { BENCHMARK_PROJECT } from '../src/engine/referenceCase';
import { ACCOUNTS, ORG_ID, PROPOSAL_NAME, type SyntheticAccount } from './helpers/fixtures';
import { installMockBackend, type GeminiScript } from './helpers/mockBackend';
import {
  expectNoHorizontalOverflow, expectSyntheticNetworkOnly, expectTouchTarget, isMobileProject, openApp, seedStorage, sendChat, shot,
} from './helpers/app';
import { openAssistantPanel, openProposal } from './helpers/navigation';

const SHOTS = process.env.E2E_MOBILE_VIEWS_SHOTS === '1';
const capture = async (page: Page, name: string) => { if (SHOTS) await shot(page, name); };
const TODAY = '2026-12-05';

const chatEchoScript: GeminiScript = () => [{ text: 'Conversación móvil activa y conservada.' }];

function syntheticSeed() {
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

async function openDrawerAndTap(page: Page, label: RegExp | string): Promise<void> {
  await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
  const drawer = page.getByRole('dialog', { name: 'Navegación' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: label }).first().click();
}

async function openMobileSettings(page: Page, account: SyntheticAccount): Promise<Locator> {
  await openDrawerAndTap(page, new RegExp(account.name));
  const dialog = page.locator('[data-settings-shell="mobile"]');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function expectFontAtLeast(locator: Locator, minPx = 16): Promise<void> {
  const size = await locator.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
  expect(size, `font-size ${size}px < ${minPx}px`).toBeGreaterThanOrEqual(minPx);
}

test.describe('móvil: flujos táctiles P0 y P1 (320 / 360 / 390 / 430 px)', () => {
  test.beforeEach(({}, testInfo) => test.skip(!isMobileProject(testInfo), 'Solo shell móvil'));

  test('P0 Ajustes en dos niveles: índice, secciones, borrador preservado, 320/360/390/430 px, oscuro y vuelta al chat', async ({ page }) => {
    const backend = await installMockBackend(page, { gemini: chatEchoScript, ...syntheticSeed() });
    await seedStorage(page, { theme: 'light' });
    await page.setViewportSize({ width: 360, height: 800 });
    await openApp(page, ACCOUNTS.ADMIN);

    // Arrancamos una conversación real para probar que entrar y salir de Ajustes no la borra.
    await sendChat(page, 'Mensaje de prueba antes de abrir Ajustes');
    await expect(page.getByText('Conversación móvil activa y conservada.')).toBeVisible();

    const settings = await openMobileSettings(page, ACCOUNTS.ADMIN);
    await expect(settings).toHaveAttribute('data-settings-level', 'index');
    await expect(settings.getByRole('heading', { name: 'Ajustes', exact: true })).toBeVisible();
    // El nivel 2 nunca puede verse a la vez que el índice (Tailwind `.flex` no debe pisar `[hidden]`).
    await expect(settings.getByRole('button', { name: 'Volver a Ajustes' })).toBeHidden();
    await expectTouchTarget(settings.getByRole('button', { name: 'Cerrar ajustes' }).first());
    await expectNoHorizontalOverflow(page);
    await capture(page, '01-settings-index-360-light.png');

    // Comprobar los cuatro anchos objetivo en el índice.
    for (const [width, height] of [[320, 568], [390, 844], [430, 932], [360, 800]] as const) {
      await page.setViewportSize({ width, height });
      await expectNoHorizontalOverflow(page);
      if (width === 320) await capture(page, '01b-settings-index-320-light.png');
    }

    // Nivel 2: Simulación y tarifas → editar un campo (≥ 16 px) → volver al índice → ir a Catálogo → volver y comprobar borrador.
    await settings.locator('button[data-section="preferencias"]').click();
    await expect(settings).toHaveAttribute('data-settings-level', 'section');
    await expect(settings.getByRole('navigation', { name: 'Secciones de ajustes' })).toBeHidden();
    await expectTouchTarget(settings.getByRole('button', { name: 'Volver a Ajustes' }));
    await expectNoHorizontalOverflow(page);
    const firstInput = settings.locator('main input[type="number"], main input[type="text"]').filter({ visible: true }).first();
    await expect(firstInput).toBeVisible();
    await expectFontAtLeast(firstInput, 16);
    const editedValue = '61.75';
    await firstInput.fill(editedValue);
    await capture(page, '01c-settings-tariffs-360-light.png');

    // Desplazarse al final de la sección: las acciones/controles inferiores deben quedar visibles dentro del viewport.
    const mainScroll = settings.locator('main.settings-m-section');
    await mainScroll.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const lastAction = mainScroll.locator('button, summary').filter({ visible: true }).last();
    await expect(lastAction).toBeInViewport();
    await expectNoHorizontalOverflow(page);

    // Volver al índice con ← y abrir Catálogo de equipos (verificar en 360 y 320 px).
    await settings.getByRole('button', { name: 'Volver a Ajustes' }).click();
    await expect(settings).toHaveAttribute('data-settings-level', 'index');
    await settings.locator('button[data-section="catalogo"]').click();
    await expect(settings).toHaveAttribute('data-settings-level', 'section');
    await expect(settings.getByText('QA Solar QA-620M 620W')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '09-catalog-360-light.png');
    await page.setViewportSize({ width: 320, height: 568 });
    await expectNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 360, height: 800 });

    // Volver a Simulación: el borrador editado sigue intacto (sección montada con `hidden`).
    await settings.getByRole('button', { name: 'Volver a Ajustes' }).click();
    await settings.locator('button[data-section="preferencias"]').click();
    await expect(firstInput).toHaveValue(editedValue);

    // Escape desde sección vuelve al índice; desde el índice probar tema oscuro y cerrar con Escape.
    await page.keyboard.press('Escape');
    await expect(settings).toHaveAttribute('data-settings-level', 'index');
    await settings.getByRole('switch', { name: 'Tema oscuro' }).click();
    await expect(settings.getByRole('switch', { name: 'Tema oscuro' })).toHaveAttribute('aria-checked', 'true');
    await capture(page, '01d-settings-index-360-dark.png');
    await settings.locator('button[data-section="cuenta"]').click();
    await expect(settings).toHaveAttribute('data-settings-level', 'section');
    await expectNoHorizontalOverflow(page);
    await capture(page, '01e-settings-account-360-dark.png');
    await page.keyboard.press('Escape');
    await expect(settings).toHaveAttribute('data-settings-level', 'index');
    await settings.getByRole('switch', { name: 'Tema oscuro' }).click();
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();

    // Al ampliar desde el índice móvil (sin sección visitada) a escritorio (≥ 1024 px), la sección activa se monta sola.
    const settingsForResize = await openMobileSettings(page, ACCOUNTS.ADMIN);
    await expect(settingsForResize).toHaveAttribute('data-settings-level', 'index');
    await page.setViewportSize({ width: 1280, height: 800 });
    const desktopSettings = page.locator('[data-settings-shell="desktop"]');
    await expect(desktopSettings).toBeVisible();
    await expect(desktopSettings.locator('main input, main button').filter({ visible: true }).first()).toBeVisible();
    // Y un borrador sin guardar (clave en IA e integraciones) sobrevive al cruzar 1024 px en ambos sentidos sin desmontarse.
    await page.setViewportSize({ width: 360, height: 800 });
    const mobileAgain = page.locator('[data-settings-shell="mobile"]');
    if ((await mobileAgain.getAttribute('data-settings-level')) === 'section') {
      await mobileAgain.getByRole('button', { name: 'Volver a Ajustes' }).click();
    }
    await mobileAgain.locator('button[data-section="integraciones"]').click();
    const keyInput = mobileAgain.locator('main input[data-settings-key-input]').first();
    await expect(keyInput).toBeVisible();
    await keyInput.fill('borrador-sin-guardar-1024');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(desktopSettings.locator('main input[data-settings-key-input]').first()).toHaveValue('borrador-sin-guardar-1024');
    await page.setViewportSize({ width: 360, height: 800 });
    await expect(mobileAgain.locator('main input[data-settings-key-input]').first()).toHaveValue('borrador-sin-guardar-1024');
    await mobileAgain.getByRole('button', { name: 'Cerrar ajustes' }).filter({ visible: true }).first().click();
    await expect(page.locator('[data-settings-shell="mobile"]')).toBeHidden();

    // Vuelta al asistente: la conversación sigue ahí sin pérdida.
    await expect(page.getByText('Mensaje de prueba antes de abrir Ajustes')).toBeVisible();
    await expect(page.getByText('Conversación móvil activa y conservada.')).toBeVisible();
    expectSyntheticNetworkOnly(backend);
  });

  test('P0 Cotizaciones: píldoras, tarjetas → detalle modal, hoja Nueva y editor móvil en 320 / 360 / 390 / 430 px', async ({ page }) => {
    const backend = await installMockBackend(page, syntheticSeed());
    await seedStorage(page, { theme: 'light' });
    await page.setViewportSize({ width: 360, height: 800 });
    await openApp(page, ACCOUNTS.ADMIN);

    await openDrawerAndTap(page, /^Cotizaciones/);
    await expect(page.getByRole('navigation', { name: 'Vistas por estado' })).toBeVisible();
    await expect(page.locator('.qh-card').first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '06-quotations-360-light.png');

    for (const [width, height] of [[320, 568], [390, 844], [430, 932], [360, 800]] as const) {
      await page.setViewportSize({ width, height });
      await expectNoHorizontalOverflow(page);
    }

    // Tocar una tarjeta abre el detalle a pantalla completa con ← Cotizaciones; Escape lo cierra.
    await page.locator('.qh-card').filter({ hasText: 'COT-2026-0101' }).click();
    const detail = page.getByRole('dialog', { name: 'Detalle de la cotización seleccionada' });
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('button', { name: /Cotizaciones/ })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '06b-quotation-detail-360-light.png');
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();

    // Tocar «Nueva cotización» abre la hoja inferior y «En blanco» abre el editor móvil.
    await page.getByRole('button', { name: /^Nueva cotización/ }).click();
    await expect(page.getByRole('menuitem', { name: /En blanco/ })).toBeVisible();
    await page.getByRole('menuitem', { name: /En blanco/ }).click();

    await expect(page.getByRole('tab', { name: 'Contenido' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Plantilla' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Adjuntos' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '06c-quotation-editor-360-light.png');
    // Añadir un ítem libre y editar su tarjeta apilada en móvil (campo ≥ 16 px).
    await page.getByRole('button', { name: 'Ítem libre' }).click();
    const descField = page.locator('.qe-line-desc-cell textarea, .qe-line-desc-cell input').filter({ visible: true }).first();
    await expect(descField).toBeVisible();
    await expectFontAtLeast(descField, 16);
    await descField.fill('Panel QA 620W monocristalino');
    await expect(descField).toHaveValue('Panel QA 620W monocristalino');
    await page.setViewportSize({ width: 320, height: 568 });
    await expectNoHorizontalOverflow(page);
    await capture(page, '06d-quotation-editor-320-light.png');
    await page.getByRole('tab', { name: 'Plantilla' }).click();
    await expectNoHorizontalOverflow(page);
    expectSyntheticNetworkOnly(backend);
  });

  test('P0 Simulador, Propuestas, Resumen y P0 PDF: 4 modos, desglose, selector de equipos, hoja PDF y reorden ↑/↓', async ({ page }) => {
    const backend = await installMockBackend(page, syntheticSeed());
    await seedStorage(page, { theme: 'light' });
    await page.setViewportSize({ width: 360, height: 800 });
    await openApp(page, ACCOUNTS.ADMIN);

    // Propuestas + Resumen.
    await openProposal(page, PROPOSAL_NAME);
    await expectNoHorizontalOverflow(page);
    await capture(page, '03-proposal-summary-360-light.png');

    await openDrawerAndTap(page, /^Propuestas/);
    await expect(page.getByRole('textbox', { name: 'Buscar propuestas' })).toBeVisible();
    await expectFontAtLeast(page.getByRole('textbox', { name: 'Buscar propuestas' }), 16);
    await expectNoHorizontalOverflow(page);
    await capture(page, '02-proposals-360-light.png');

    // Simulador: 4 modos con un único desplazamiento vertical.
    await openDrawerAndTap(page, /^Simulador/);
    const simTabs = page.getByRole('tablist', { name: 'Vista del simulador' });
    await expect(simTabs).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '04-simulator-params-360-light.png');

    // Probar InfoTip táctil si está presente en Parámetros.
    const infoTip = page.locator('button[aria-expanded]').filter({ visible: true }).first();
    if (await infoTip.isVisible().catch(() => false)) {
      await infoTip.click();
      await expectNoHorizontalOverflow(page);
      await page.keyboard.press('Escape');
    }

    // Cambiar a Energía, Cotización (verificar sin recorte a 320 y 360 px) y Retorno.
    await simTabs.getByRole('tab', { name: /^Energía/ }).click();
    await expect(page.getByText('23.56').filter({ visible: true }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '04b-simulator-energy-360-light.png');

    await simTabs.getByRole('tab', { name: /^Cotización/ }).click();
    await expectNoHorizontalOverflow(page);
    await capture(page, '04c-simulator-quote-360-light.png');
    await page.setViewportSize({ width: 320, height: 568 });
    await expectNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 360, height: 800 });

    await simTabs.getByRole('tab', { name: /^Retorno/ }).click();
    await expectNoHorizontalOverflow(page);

    // P0 Vista previa PDF: lienzo escalado + hoja modal superpuesta con pestañas, ↑/↓ y acciones fijas.
    await openDrawerAndTap(page, /^Vista previa PDF/);
    await expect(page.locator('.pdf-page').first()).toBeVisible({ timeout: 30_000 });
    await expectNoHorizontalOverflow(page);
    await capture(page, '05-pdf-preview-360-light.png');

    const toggle = page.getByRole('button', { name: 'Secciones, diseño y exportación' });
    await expectTouchTarget(toggle);
    await toggle.click();
    const sheet = page.getByRole('dialog', { name: 'Secciones, diseño y exportación' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Exportar' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Compartir' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Imprimir' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '05b-pdf-sheet-360-light.png');

    // Reorden táctil de sección con ↓ / ↑ y cambio a pestaña Diseño.
    const moveDown = sheet.getByRole('button', { name: /^Bajar / }).first();
    if (await moveDown.isVisible().catch(() => false)) await moveDown.click();
    await sheet.getByRole('tab', { name: 'Diseño' }).click();
    await expectNoHorizontalOverflow(page);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    expectSyntheticNetworkOnly(backend);
  });

  test('Clientes, Empresa, Papelera (con datos y vacíos), modo oscuro y vuelta al chat', async ({ page }) => {
    const backend = await installMockBackend(page, { gemini: chatEchoScript, ...syntheticSeed() });
    await seedStorage(page, { theme: 'light' });
    await page.setViewportSize({ width: 360, height: 800 });
    await openApp(page, ACCOUNTS.ADMIN);

    await sendChat(page, 'Conserva este hilo mientras reviso Clientes y Empresa');
    await expect(page.getByText('Conversación móvil activa y conservada.')).toBeVisible();

    // Clientes: lista, detalle y 320 px.
    await openDrawerAndTap(page, /^Clientes/);
    await expect(page.getByText('Clínica Sintética Norte SRL')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '07-clients-360-light.png');
    await page.getByText('Clínica Sintética Norte SRL').first().click();
    await expectNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 320, height: 568 });
    await expectNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 360, height: 800 });

    // Empresa.
    await openDrawerAndTap(page, /^Empresa/);
    await expectNoHorizontalOverflow(page);
    await capture(page, '08-company-360-light.png');

    // Papelera.
    await openDrawerAndTap(page, /^Papelera/);
    await expect(page.getByRole('heading', { name: 'Bodega Sintética Eliminada' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await capture(page, '10-trash-360-light.png');

    // Activar modo oscuro desde el cajón y comprobar Simulador y Cotizaciones en oscuro.
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    const drawer = page.getByRole('dialog', { name: 'Navegación' });
    await drawer.getByRole('switch', { name: 'Tema oscuro' }).click();
    await drawer.getByRole('button', { name: /^Cotizaciones/ }).click();
    await expectNoHorizontalOverflow(page);
    await capture(page, '06e-quotations-360-dark.png');

    // Volver al chat: la conversación inicial sigue ahí.
    await openAssistantPanel(page);
    await expect(page.getByText('Conserva este hilo mientras reviso Clientes y Empresa')).toBeVisible();
    expectSyntheticNetworkOnly(backend);
  });

  test('Estados vacíos limpios en Clientes, Cotizaciones y Papelera a 360 px', async ({ page }) => {
    const backend = await installMockBackend(page);
    await seedStorage(page, { theme: 'light' });
    await page.setViewportSize({ width: 360, height: 800 });
    await openApp(page, ACCOUNTS.ADMIN);

    for (const label of [/^Cotizaciones/, /^Clientes/, /^Papelera/]) {
      await openDrawerAndTap(page, label);
      await expectNoHorizontalOverflow(page);
    }
    expectSyntheticNetworkOnly(backend);
  });
});

test.describe('escritorio 1440 px: sin cambios en Ajustes, Cotizaciones y Simulador', () => {
  test.beforeEach(({}, testInfo) => test.skip(isMobileProject(testInfo), 'Solo escritorio'));

  test('Ajustes mantiene la barra lateral de escritorio y Cotizaciones su tabla', async ({ page }) => {
    const backend = await installMockBackend(page, syntheticSeed());
    await seedStorage(page, { theme: 'light' });
    await openApp(page, ACCOUNTS.ADMIN);

    await page.getByTitle('Configuración del Sistema').or(page.getByRole('button', { name: /Ajustes|Configuración/ })).first().click();
    await expect(page.locator('[data-settings-shell="desktop"]')).toBeVisible();
    await expect(page.locator('[data-settings-shell="mobile"]')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await capture(page, '11-desktop-settings-1440.png');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-settings-shell="desktop"]')).toHaveCount(0);

    // El modal común «Nueva simulación» debe seguir centrado en escritorio (sin colisión con `.mobile-sheet`).
    await page.getByRole('button', { name: /Nueva simulación/i }).first().click();
    const newDialog = page.getByRole('dialog', { name: /Nueva Simulación Solar/i });
    await expect(newDialog).toBeVisible();
    const box = await newDialog.boundingBox();
    expect(box, 'diálogo Nueva simulación visible').not.toBeNull();
    expect(Math.abs(box!.x + box!.width / 2 - 720), `diálogo centrado en 1440px (x=${box!.x}, w=${box!.width})`).toBeLessThan(60);
    expect(box!.y, `margen superior en escritorio (y=${box!.y})`).toBeGreaterThan(20);
    await page.keyboard.press('Escape');
    await expect(newDialog).toBeHidden();

    // Cotizaciones en escritorio conserva su tabla y columna lateral.
    await page.getByTitle('Cotizaciones').or(page.getByRole('button', { name: /^Cotizaciones$/ })).first().click();
    await expect(page.locator('table.qh-table')).toBeVisible();
    await expect(page.locator('.qh-nav')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    expectSyntheticNetworkOnly(backend);
  });
});
