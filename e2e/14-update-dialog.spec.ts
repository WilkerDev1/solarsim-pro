/**
 * Ventana de actualización con la app abierta y el aviso de versión mínima (426) activo, en una ventana baja de escritorio:
 * el aviso no tapa sus botones, el fondo no se puede usar ni desplazar, y la raíz de la app no se sale de su área.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, API_ORIGIN, PROPOSAL_ID, syntheticProposals } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { isMobileProject, openApp, seedStorage, shot } from './helpers/app';

const NOTES = ['## Novedades', '', ...Array.from({ length: 30 }, (_, i) => `- Cambio sintético ${i + 1}, con texto suficiente para ocupar su línea.`)].join('\n');
const scrollTop = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollTop);

for (const theme of ['light', 'dark'] as const) {
  test(`aviso de versión mínima y ventana de actualización a 1440×834 (${theme})`, async ({ page }, testInfo) => {
    test.skip(isMobileProject(testInfo), 'solo escritorio');
    await page.setViewportSize({ width: 1440, height: 834 });
    const [base] = await syntheticProposals();
    await installMockBackend(page, { extraProjects: Array.from({ length: 20 }, (_, i) => ({ ...base, id: `${PROPOSAL_ID}-lista-${i}`, client: { ...base.client, name: `Cliente Sintético ${i + 1}` } })) });
    await seedStorage(page, { theme });
    await openApp(page, ACCOUNTS.EDITOR);
    // Puente de escritorio mínimo, ya con sesión: en Electron la app fija el servidor de producción, que aquí está prohibido.
    await page.evaluate((releaseNotes) => {
      let notify: (info: unknown) => void = () => undefined;
      (window as unknown as { electronAPI: unknown }).electronAPI = {
        getAppVersion: async () => '2.18.0',
        getPlatformInfo: async () => ({ platform: 'linux', isAppImage: false, isArchLinux: true, isDebian: false }),
        onUpdateStatus: (callback: typeof notify) => { notify = callback; return () => undefined; },
        checkForUpdates: async () => { notify({ state: 'available', version: '2.99.0', releaseNotes }); return { success: true }; },
      };
    }, NOTES);
    // `App` decide si monta la ventana al pintarse: ir a otra vista y volver.
    await page.getByRole('button', { name: 'Clientes', exact: true }).click();
    await page.getByRole('button', { name: 'Catálogo de Proyectos (Home)' }).click();
    await expect(page.getByText('Cliente Sintético 20').first()).toBeVisible();
    await page.route(`${API_ORIGIN}/api/sync/**`, (route) => route.fulfill({
      status: route.request().method() === 'OPTIONS' ? 204 : 426,
      headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' },
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'client_outdated', minVersion: '2.99.0' }),
    }));
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const notice = page.getByRole('alert').filter({ hasText: 'Actualiza SolarSim para seguir sincronizando' });
    await expect(notice).toBeVisible();

    // La lista es más larga que la ventana, pero la app no se puede correr fuera de su área (ni el documento ni su raíz).
    const shifted = await page.evaluate(() => {
      const root = document.querySelector('[data-shell]')!;
      for (const el of [document.scrollingElement!, root]) { el.scrollTop = 500; el.scrollLeft = 50; }
      const at = [document.scrollingElement!, root].map((el) => [el.scrollTop, el.scrollLeft]);
      for (const el of [document.scrollingElement!, root]) { el.scrollTop = 0; el.scrollLeft = 0; }
      return at;
    });
    expect.soft(shifted, 'desplazamiento del documento y de la raíz').toEqual([[0, 0], [0, 0]]);

    await notice.getByRole('button', { name: 'Buscar actualización' }).click();
    const dialog = page.getByRole('dialog', { name: 'Actualizaciones de SolarSim Pro' });
    await expect.soft(dialog).toBeVisible();
    await expect(page.getByRole('heading', { name: '¡Nueva versión disponible: v2.99.0!' })).toBeVisible();
    await shot(page, `actualizacion-version-minima-1440x834-${testInfo.title.includes('dark') ? 'oscuro' : 'claro'}.png`);

    for (const name of ['Descargar .pacman', 'Descargar AppImage', 'Ver Releases', 'Cerrar', 'Buscar Actualizaciones']) {
      const button = page.getByRole('button', { name, exact: true });
      // `trial`: lleva el botón a la vista y comprueba que es él quien recibe el clic, sin pulsarlo.
      await button.click({ trial: true, timeout: 3000 }).catch((error: Error) => expect.soft(error.message.split('\n').find((line) => line.includes('intercepts')) ?? error.message, name).toBe(''));
      await button.evaluate((el) => { el.focus(); el.scrollIntoView({ block: 'center' }); });
      expect.soft(await scrollTop(page), `documento quieto tras «${name}»`).toBe(0);
    }

    // Fondo inerte: ni el teclado llega a la lista ni la rueda la mueve.
    const list = page.locator('[data-shell] main .overflow-y-auto').last();
    const before = await list.evaluate((el) => el.scrollTop);
    await page.mouse.move(1200, 400);
    await page.mouse.wheel(0, 600);
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      expect.soft(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('dialog')), 'el foco no sale del diálogo').toBe(true);
    }
    expect(await list.evaluate((el) => el.scrollTop)).toBe(before);
    expect(await scrollTop(page)).toBe(0);

    // Escape cierra y deja el aviso otra vez a mano.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await notice.getByRole('button', { name: 'Buscar actualización' }).click({ trial: true });
  });
}
