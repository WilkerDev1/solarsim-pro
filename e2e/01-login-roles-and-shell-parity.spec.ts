/**
 * Puerta de acceso, roles y paridad de shells de SolarSim Web en Chromium real.
 * - PC (1440×900): interfaz de escritorio intacta (dock, árbol, propuestas); nunca la portada Copilot ni la barra móvil.
 * - Móvil (390×844): entra a la portada del asistente; sin dock; áreas táctiles de 44 px, sin desbordes, cajón con foco y Escape,
 *   teclado virtual (`--kb-inset`).
 * - Corte exacto 1024/1023 y redimensionado sin perder conversación ni propuesta activa.
 * - LECTOR: aviso honesto de solo lectura; no publica ni escribe en el catálogo compartido.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, PROPOSAL_MISSING_ANNEX_NAME, PROPOSAL_NAME } from './helpers/fixtures';
import { installMockBackend, lastUserText, trailingToolResponses, type GeminiScript } from './helpers/mockBackend';
import {
  composer, expectNoHorizontalOverflow, expectSyntheticNetworkOnly, expectHitArea, gate, isMobileProject, login, openApp, seedStorage,
  sendChat, shot,
} from './helpers/app';
import { openAssistantPanel, openProposal, shell } from './helpers/navigation';

const desktopChrome = (page: Page) => ({
  dock: page.getByRole('complementary', { name: 'Barra de Navegación Principal' }),
  tree: page.getByRole('complementary').filter({ hasText: 'Carpetas' }),
  dashboard: page.getByRole('textbox', { name: 'Buscar propuestas' }),
});
const mobileChrome = (page: Page) => ({
  topBar: page.locator('header.mobile-topbar'),
  home: page.locator('.assistant-home'),
  menu: page.getByRole('button', { name: 'Abrir menú de navegación' }),
  chat: page.getByRole('button', { name: /^Chat con el asistente/ }),
});

test.describe('Puerta, sesión y shell', () => {
  test('sin sesión: puerta de acceso; con EDITOR: organización, rol y shell correctos', async ({ page }, testInfo) => {
    const backend = await installMockBackend(page);
    await seedStorage(page);
    await page.goto('/');
    await expect(gate(page)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Inicia sesión con tu cuenta de Electsun' })).toBeVisible();
    // Sin registro público: solo el texto discreto para pedir cuenta o contraseña.
    await expect(gate(page)).toContainText('¿No tienes cuenta u olvidaste la contraseña? Pídesela a un administrador de Electsun.');
    await expect(gate(page).getByRole('button', { name: /crear|registr/i })).toHaveCount(0);
    await expect(gate(page).getByText('Entorno de pruebas')).toBeVisible();
    const card = await gate(page).boundingBox();
    const viewport = page.viewportSize()!;
    if (isMobileProject(testInfo)) {
      // Móvil: ancho completo.
      expect(Math.round(card!.width)).toBe(viewport.width);
      await expectNoHorizontalOverflow(page);
      await shot(page, '01-gate-mobile-390.png');
    } else {
      // PC: tarjeta centrada de ~420 px.
      expect(card!.width).toBeLessThanOrEqual(420);
      expect(Math.abs(card!.x + card!.width / 2 - viewport.width / 2)).toBeLessThan(2);
      expect(Math.abs(card!.y + card!.height / 2 - viewport.height / 2)).toBeLessThan(40);
      await shot(page, '01-gate-desktop-1440.png');
    }
    // Credenciales malas: error honesto y la puerta sigue.
    await page.getByLabel('Correo').fill(ACCOUNTS.EDITOR.email);
    await page.getByLabel('Contraseña', { exact: true }).fill('incorrecta');
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(gate(page).getByRole('alert')).toContainText('Credenciales inválidas');

    await page.getByLabel('Contraseña', { exact: true }).fill(ACCOUNTS.EDITOR.password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    // Primera configuración: pasos en orden y después la app; nada se descarga con el transporte de 12 s.
    await expect(gate(page)).toBeHidden({ timeout: 20_000 });
    const criticalOrder = ['/api/auth/me', '/api/bootstrap', '/api/sync/pull', '/api/equipment', '/api/tariffs'];
    const firstSeen = criticalOrder.map((path) => backend.api.findIndex((r) => r.path === path));
    expect(firstSeen.every((index) => index >= 0), 'todos los pasos críticos').toBe(true);
    expect([...firstSeen].sort((a, b) => a - b), 'en orden').toEqual(firstSeen);

    // Organización y rol del servidor: cada petición posterior va con el token de la EDITORA; nada local se sube.
    await expect.poll(() => backend.api.some((r) => r.path === '/api/sync/pull')).toBe(true);
    const authed = backend.api.filter((r) => r.path !== '/api/auth/login');
    expect(authed.length).toBeGreaterThan(3);
    expect(backend.api.filter((r) => r.path === '/api/sync/push'), 'no se autoasignan datos locales a la organización').toEqual([]);

    if (isMobileProject(testInfo)) {
      const m = mobileChrome(page);
      await expect(page.locator('[data-shell="mobile"]')).toBeVisible();
      await expect(m.home).toBeVisible();
      await expect(m.home.getByRole('heading', { name: /Hola, Editora/ })).toBeVisible();
      // La portada ya no lleva subtítulo de organización: la organización del servidor se ve en el cajón de navegación.
      await expect(m.home).not.toContainText('Organización Sintética E2E');
      await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
      const drawer = page.getByRole('dialog', { name: 'Navegación' });
      await expect(drawer).toContainText('Organización Sintética E2E');
      await drawer.getByRole('button', { name: 'Cerrar menú' }).click();
      await expect(drawer).toBeHidden();
      await expect(desktopChrome(page).dock).toHaveCount(0);
      await expect(m.topBar).toBeVisible();
    } else {
      const d = desktopChrome(page);
      await expect(page.locator('[data-shell="desktop"]')).toBeVisible();
      await expect(d.dock).toBeVisible();
      await expect(d.tree).toBeVisible();
      // Cuenta y rol del servidor en el pie del árbol.
      await expect(d.tree.getByText('EDITOR', { exact: true })).toBeVisible();
      await expect(d.tree).toContainText(ACCOUNTS.EDITOR.email);
      await expect(d.dashboard).toBeVisible();
      await expect(page.locator('.assistant-home')).toHaveCount(0);
      await expect(page.locator('header.mobile-topbar')).toHaveCount(0);
      // Solo las propuestas de la organización sintética: ninguna local (el caso de referencia original) se cuela.
      await expect(page.getByText(PROPOSAL_NAME).first()).toBeVisible();
      await expect(page.getByText(PROPOSAL_MISSING_ANNEX_NAME).first()).toBeVisible();
      await expect(page.getByText('CENTRO MEDICO HISPANICO')).toHaveCount(0);
    }
    expectSyntheticNetworkOnly(backend);
  });

  test('PC intacto y portada Copilot móvil en claro y oscuro', async ({ page }, testInfo) => {
    for (const theme of ['light', 'dark'] as const) {
      const context = await page.context().browser()!.newContext({ ...testInfo.project.use, baseURL: testInfo.project.use.baseURL });
      const tab = await context.newPage();
      const backend = await installMockBackend(tab);
      await seedStorage(tab, { theme });
      await openApp(tab, ACCOUNTS.EDITOR);
      if (isMobileProject(testInfo)) {
        await expect(mobileChrome(tab).home).toBeVisible();
        await expect(tab.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b).*$/);
        await expectNoHorizontalOverflow(tab);
        await shot(tab, `03-copilot-mobile-390-${theme}.png`);
      } else {
        await expect(desktopChrome(tab).dashboard).toBeVisible();
        await expect(tab.getByText(PROPOSAL_NAME).first()).toBeVisible();
        await shot(tab, `02-home-desktop-1440-${theme}.png`);
      }
      expectSyntheticNetworkOnly(backend);
      await context.close();
    }
  });

  test('móvil: objetivos táctiles, sin desbordes, cajón con foco y Escape, teclado virtual', async ({ page }, testInfo) => {
    test.skip(!isMobileProject(testInfo), 'Solo shell móvil');
    const backend = await installMockBackend(page);
    await seedStorage(page);
    await openApp(page, ACCOUNTS.EDITOR);
    const m = mobileChrome(page);
    await expect(m.home).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await expect(m.chat, '«Chat» sobra en el chat').toHaveCount(0);
    await expectHitArea(m.menu);
    await expectHitArea(page.getByRole('button', { name: 'Enviar mensaje' }), 40);
    const quick = page.locator('.assistant-home button:visible');
    const count = await quick.count();
    expect(count).toBeGreaterThan(3);
    for (let i = 0; i < count; i++) await expectHitArea(quick.nth(i));

    // El compositor queda abajo y a la vista.
    const box = await composer(page).boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    expect(box!.y).toBeGreaterThan(844 / 2);

    // Cajón: abre con el foco dentro, Escape lo cierra y el foco vuelve al botón de menú.
    await m.menu.click();
    const drawer = page.getByRole('dialog', { name: 'Navegación' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Cerrar menú' })).toBeFocused();
    for (const item of await drawer.getByRole('navigation', { name: 'Destinos' }).getByRole('button').all()) await expectHitArea(item, 40);
    await expectNoHorizontalOverflow(page);
    await shot(page, '04-drawer-mobile-390.png');
    // El foco no escapa del cajón con Tab.
    for (let i = 0; i < 25; i++) await page.keyboard.press('Tab');
    expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(m.menu).toBeFocused();

    // Teclado virtual simulado: el viewport visual encoge 320 px; `--kb-inset` lo publica y el compositor sigue a la vista.
    await composer(page).focus();
    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => window.innerHeight - 320 });
      vv.dispatchEvent(new Event('resize'));
    });
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--kb-inset'))).toBe('320px');
    const raised = await composer(page).boundingBox();
    expect(raised!.y + raised!.height, 'el compositor queda por encima del teclado').toBeLessThanOrEqual(844 - 320 + 1);
    await expect(composer(page)).toBeInViewport();
    await page.evaluate(() => {
      const vv = window.visualViewport!;
      delete (vv as unknown as Record<string, unknown>).height;
      vv.dispatchEvent(new Event('resize'));
    });
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--kb-inset'))).toBe('0px');
    expectSyntheticNetworkOnly(backend);
  });

  test('corte exacto 1024/1023 y redimensionado sin perder conversación ni propuesta activa', async ({ page }, testInfo) => {
    const script: GeminiScript = (call) => {
      const text = lastUserText(call.body);
      if (trailingToolResponses(call.body).length) return [{ text: 'Listo.' }];
      return [{ text: /redimensiona/i.test(text) ? 'Respuesta sintética: la conversación sigue aquí.' : 'De acuerdo.' }];
    };
    const backend = await installMockBackend(page, { gemini: script });
    await seedStorage(page);
    await page.setViewportSize({ width: 1024, height: 768 });
    await openApp(page, ACCOUNTS.EDITOR);
    await expect(shell(page)).toHaveAttribute('data-shell', 'desktop');
    await openProposal(page, PROPOSAL_NAME);
    await openAssistantPanel(page);
    await sendChat(page, 'Prueba de redimensiona: recuerda esta conversación');
    await expect(page.getByText('Respuesta sintética: la conversación sigue aquí.')).toBeVisible();
    if (!isMobileProject(testInfo)) await shot(page, '09-breakpoint-1024-desktop.png');

    await page.setViewportSize({ width: 1023, height: 768 });
    await expect(shell(page)).toHaveAttribute('data-shell', 'mobile');
    await expect(mobileChrome(page).topBar).toContainText(PROPOSAL_NAME);
    await openAssistantPanel(page);
    await expect(page.getByText('Prueba de redimensiona: recuerda esta conversación')).toBeVisible();
    await expect(page.getByText('Respuesta sintética: la conversación sigue aquí.')).toBeVisible();
    await expect(desktopChrome(page).dock).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    if (!isMobileProject(testInfo)) await shot(page, '09-breakpoint-1023-mobile.png');

    // Y de vuelta: la propuesta activa y la conversación siguen.
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(shell(page)).toHaveAttribute('data-shell', 'desktop');
    await expect(desktopChrome(page).dock).toBeVisible();
    await expect(page.getByText('Respuesta sintética: la conversación sigue aquí.')).toBeVisible();
    await expect(page.locator('header').getByText(PROPOSAL_NAME).first()).toBeVisible();
    expect(backend.gemini.length).toBe(1);
    expectSyntheticNetworkOnly(backend);
  });
});

test.describe('Permisos de LECTOR', () => {
  test('no publica ni escribe en el catálogo compartido y lo dice con honestidad', async ({ page }) => {
    const script: GeminiScript = (call) => {
      const responses = trailingToolResponses(call.body);
      if (responses.length) return [{ text: 'No pude: tu cuenta es de solo lectura.' }];
      return [
        { functionCall: { name: 'publish_proposal_link', args: {} } },
        { functionCall: { name: 'apply_scan_draft', args: { scanId: 'scan-inexistente', rows: [{ rowId: 'r1', action: 'create' }] } } },
      ];
    };
    const backend = await installMockBackend(page, { gemini: script });
    await seedStorage(page);
    await page.goto('/');
    await login(page, ACCOUNTS.LECTOR);
    await openProposal(page, PROPOSAL_NAME);

    // Resumen → Compartir: la pista de solo lectura en vez de publicar.
    await page.getByRole('button', { name: 'Compartir propuesta' }).first().click();
    const hint = page.locator('[data-restriction="read_only"]');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('Tu rol es Lector');
    await expect(page.getByRole('button', { name: /Generar Enlace Web/ })).toBeDisabled();
    await page.getByRole('button', { name: 'Cerrar publicación web' }).click();

    // El asistente intenta publicar y escribir en el catálogo: la app lo rechaza antes de tocar la red.
    await openAssistantPanel(page);
    await sendChat(page, 'publica el enlace y guarda la lista en el catálogo');
    await expect(page.getByText('No pude: tu cuenta es de solo lectura.')).toBeVisible();
    const toolResults = backend.gemini.flatMap((call) => trailingToolResponses(call.body));
    const publish = JSON.stringify(toolResults.find((r) => r.name === 'publish_proposal_link')?.response ?? {});
    const catalog = JSON.stringify(toolResults.find((r) => r.name === 'apply_scan_draft')?.response ?? {});
    // Desde P6 las herramientas se filtran por módulo antes de tocar la red: Lector no tiene «Editar» ni en Propuestas ni en el catálogo.
    expect(publish).toContain('module_forbidden');
    expect(publish).toContain('no tiene acceso de «Editar» en Propuestas');
    expect(catalog).toContain('no tiene acceso de «Editar» en Catálogo y proveedores');
    expect(backend.worker.filter((r) => r.method === 'POST'), 'ninguna publicación al visor').toEqual([]);
    expect(backend.equipmentBatches, 'ninguna escritura en el catálogo compartido').toEqual([]);
    expect(backend.api.filter((r) => r.path === '/api/sync/push')).toEqual([]);
    expectSyntheticNetworkOnly(backend);
  });
});
