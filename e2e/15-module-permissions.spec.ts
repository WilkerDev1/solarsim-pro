/**
 * Permisos por módulo en el cliente (ADR 0016), en Chromium real con el backend sintético:
 * - Una cuenta CATALOGO entra, la puerta salta Propuestas, Carpetas, Clientes y Cotizaciones («Sin acceso») y nunca
 *   pide sus rutas; aterriza en Inicio con accesos a Catálogo y Tarifas, y el dock (o el cajón móvil) no ofrece lo demás.
 * - Una EDITOR a la que un ADMIN quita Propuestas: el 403 `module_forbidden` hace que la app vuelva a pedir la sesión,
 *   recorte la caché y aterrice en Inicio; al devolverle el acceso, la lista vuelve con la siguiente descarga.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, CATALOG_ACCOUNT, PROPOSAL_NAME } from './helpers/fixtures';
import { installMockBackend, type MockBackend } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, expectSyntheticNetworkOnly, gate, isMobileProject, login, seedStorage, shot, waitForSplash } from './helpers/app';
import { isMobileShell, viaDrawer } from './helpers/navigation';
import type { SeedAccount } from '../src/tests/support/syntheticTeamServer';

const CATALOG_SEED = CATALOG_ACCOUNT as unknown as SeedAccount;
const MODULE_PATHS = /^\/api\/(sync|projects|folders|clients|quotations|quotation-templates|quotation-signatures|notifications)(\/|$)/;
const landing = (page: Page) => page.getByTestId('module-landing');
const dock = (page: Page) => page.getByRole('complementary', { name: 'Barra de Navegación Principal' });

/** Inicio: escritorio, ya está ahí; móvil, por el cajón («Inicio» sustituye a «Propuestas»). */
async function goHome(page: Page): Promise<void> {
  if (await isMobileShell(page)) await viaDrawer(page, /^Inicio/);
}

test.describe('Permisos por módulo', () => {
  test('CATALOGO: puerta sin propuestas, aterrizaje con Catálogo y Tarifas, dock filtrado', async ({ page }, testInfo) => {
    const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
    const backend = await installMockBackend(page, { team: [CATALOG_SEED] });
    await seedStorage(page);
    await page.goto('/');
    await expect(gate(page)).toBeVisible();
    await page.getByLabel('Correo').fill(CATALOG_ACCOUNT.email);
    await page.getByLabel('Contraseña', { exact: true }).fill(CATALOG_ACCOUNT.password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(gate(page)).toBeHidden({ timeout: 20_000 });
    await waitForSplash(page);

    await goHome(page);
    await expect(landing(page)).toBeVisible();
    await expect(landing(page).getByRole('heading', { name: 'Hola, Catálogo' })).toBeVisible();
    const modules = landing(page).getByRole('list', { name: 'Tus módulos' });
    await expect(modules.getByRole('button')).toHaveCount(2);
    await expect(modules.getByRole('button', { name: /Catálogo de equipos/ })).toContainText('Editar');
    await expect(modules.getByRole('button', { name: /Tarifas/ })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Buscar propuestas' })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await shot(page, `15-permisos-catalogo-inicio-${device}.png`);

    if (await isMobileShell(page)) {
      await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
      const drawer = page.getByRole('dialog', { name: 'Navegación' });
      await expect(drawer.getByRole('button', { name: /^Inicio/ })).toBeVisible();
      for (const hidden of [/^Propuestas/, /^Simulador/, /^Cotizaciones/, /^Clientes/, /^Nueva propuesta/, /^Papelera/])
        await expect(drawer.getByRole('button', { name: hidden })).toHaveCount(0);
      await expect(drawer.getByRole('button', { name: /^Tarifas/ })).toBeVisible();
      await shot(page, `15-permisos-catalogo-cajon-${device}.png`);
      await drawer.getByRole('button', { name: 'Cerrar menú' }).click();
      await expect(drawer).toBeHidden();
    } else {
      await expect(dock(page).getByTitle('Inicio')).toBeVisible();
      await expect(dock(page).getByRole('button', { name: 'Clientes' })).toHaveCount(0);
      await expect(dock(page).getByTitle('Crear Nueva Simulación (+)')).toHaveCount(0);
      await expect(dock(page).getByTitle(/Papelera/)).toHaveCount(0);
      await expect(dock(page).getByTitle(/Cotizaciones/)).toHaveCount(0);
    }

    // Los accesos abren su sección de Ajustes.
    await landing(page).getByRole('button', { name: /Tarifas/ }).click();
    await expect(page.locator('[data-settings-shell]')).toBeVisible();
    await expect(page.locator('[data-settings-shell]')).toContainText(/Tarifa/);
    for (let i = 0; i < 3 && (await page.locator('[data-settings-shell]').count()); i++) await page.keyboard.press('Escape');

    // Nunca se pidió una ruta de un módulo sin acceso.
    expect(backend.api.filter((r) => MODULE_PATHS.test(r.path)).map((r) => r.path)).toEqual([]);
    expect(backend.api.some((r) => r.path === '/api/equipment')).toBe(true);
    expectSyntheticNetworkOnly(backend);
  });

  test('EDITOR pierde Propuestas: la app recorta y aterriza en Inicio; al recuperarlas, vuelven', async ({ page }) => {
    const backend: MockBackend = await installMockBackend(page);
    await seedStorage(page);
    await page.goto('/');
    await login(page, ACCOUNTS.EDITOR);
    if (!(await isMobileShell(page))) await expect(page.getByRole('button', { name: PROPOSAL_NAME, exact: true }).first()).toBeVisible();

    backend.setModuleOverrides(ACCOUNTS.EDITOR.id, { proposals: 'none', quotations: 'none', clients: 'none' });
    // Al volver a abrir, la sesión se verifica con `/me` (o un 403 `module_forbidden` de la descarga la vuelve a pedir).
    await page.reload();
    await waitForSplash(page);
    await goHome(page);
    await expect(landing(page)).toBeVisible({ timeout: 20_000 });
    const stored = await page.evaluate(() => JSON.parse(window.localStorage.getItem('solarsim-pro-storage') ?? '{}').state);
    expect(stored.projects ?? []).toEqual([]);
    expect(stored.clients ?? []).toEqual([]);

    backend.setModuleOverrides(ACCOUNTS.EDITOR.id, {});
    await page.reload();
    await waitForSplash(page);
    await expect(landing(page)).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(async () => (await page.evaluate(() => JSON.parse(window.localStorage.getItem('solarsim-pro-storage') ?? '{}').state?.projects?.length ?? 0)), { timeout: 20_000 }).toBeGreaterThan(0);
    expectSyntheticNetworkOnly(backend);
  });
});
