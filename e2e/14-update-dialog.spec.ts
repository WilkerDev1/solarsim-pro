/**
 * Ventana de actualización con la app abierta y el aviso de versión mínima (426) activo, en una ventana baja de escritorio:
 * el aviso no tapa sus botones, el fondo no se puede usar ni desplazar, y la raíz de la app no se sale de su área.
 * En el móvil esa ventana no existe (solo se monta en Electron, siempre con el shell de escritorio); la raíz de la app sí es
 * la misma, y por eso la segunda prueba corre en los dos: una página larga se desplaza y otro diálogo modal funciona igual.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, API_ORIGIN, PROPOSAL_ID, syntheticProposals } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { isMobileProject, openApp, seedStorage, shot } from './helpers/app';
import { goToProposals, openCompany } from './helpers/navigation';

const NOTES = ['## Novedades', '', ...Array.from({ length: 30 }, (_, i) => `- Cambio sintético ${i + 1}, con texto suficiente para ocupar su línea.`)].join('\n');
const scrollTop = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollTop);
async function longList() {
  const [base] = await syntheticProposals();
  return Array.from({ length: 20 }, (_, i) => ({ ...base, id: `${PROPOSAL_ID}-lista-${i}`, client: { ...base.client, name: `Cliente Sintético ${i + 1}` } }));
}
/** La app no se puede correr fuera de su área: ni el documento ni su raíz aceptan desplazamiento. */
async function expectRootFixed(page: Page): Promise<void> {
  const shifted = await page.evaluate(() => {
    const root = document.querySelector('[data-shell]')!;
    for (const el of [document.scrollingElement!, root]) { el.scrollTop = 500; el.scrollLeft = 50; }
    const at = [document.scrollingElement!, root].map((el) => [el.scrollTop, el.scrollLeft]);
    for (const el of [document.scrollingElement!, root]) { el.scrollTop = 0; el.scrollLeft = 0; }
    return at;
  });
  expect.soft(shifted, 'desplazamiento del documento y de la raíz').toEqual([[0, 0], [0, 0]]);
}
/** El foco empieza en el diálogo abierto, el tabulador nunca llega al fondo y, si sale del documento, la siguiente pulsación vuelve. */
async function expectFocusKept(page: Page): Promise<void> {
  const where = () => page.evaluate(() => (document.activeElement?.closest('dialog[open]') ? 'dialog' : document.activeElement === document.body ? 'body' : `fondo: ${document.activeElement?.outerHTML.slice(0, 120)}`));
  expect.soft(await where(), 'el foco empieza en el diálogo').toBe('dialog');
  let last = 'dialog';
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    const now = await where();
    expect.soft(now === 'dialog' || (now === 'body' && last === 'dialog'), `el foco no se pierde fuera del diálogo (${last} → ${now})`).toBe(true);
    last = now;
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`aviso de versión mínima y ventana de actualización a 1440×834 (${theme})`, async ({ page }, testInfo) => {
    test.skip(isMobileProject(testInfo), 'solo escritorio');
    await page.setViewportSize({ width: 1440, height: 834 });
    await installMockBackend(page, { extraProjects: await longList() });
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
    await expectRootFixed(page);
    await shot(page, `aviso-version-minima-1440x834-${theme === 'dark' ? 'oscuro' : 'claro'}.png`);

    await notice.getByRole('button', { name: 'Buscar actualización' }).click();
    const dialog = page.getByRole('dialog', { name: 'Actualizaciones de SolarSim Pro' });
    await expect.soft(dialog).toBeVisible();
    await expect(page.getByRole('heading', { name: '¡Nueva versión disponible: v2.99.0!' })).toBeVisible();
    await expectFocusKept(page);
    await shot(page, `actualizacion-version-minima-1440x834-${testInfo.title.includes('dark') ? 'oscuro' : 'claro'}.png`);

    for (const name of ['Descargar .pacman', 'Descargar AppImage', 'Ver Releases', 'Cerrar', 'Buscar Actualizaciones']) {
      const button = page.getByRole('button', { name, exact: true });
      // `trial`: lleva el botón a la vista y comprueba que es él quien recibe el clic, sin pulsarlo.
      await button.click({ trial: true, timeout: 3000 }).catch((error: Error) => expect.soft(error.message.split('\n').find((line) => line.includes('intercepts')) ?? error.message, name).toBe(''));
      await button.evaluate((el) => { el.focus(); el.scrollIntoView({ block: 'center' }); });
      expect.soft(await scrollTop(page), `documento quieto tras «${name}»`).toBe(0);
    }

    // Fondo inerte: la rueda no mueve la lista.
    const list = page.locator('[data-shell] main .overflow-y-auto').last();
    const before = await list.evaluate((el) => el.scrollTop);
    await page.mouse.move(1200, 400);
    await page.mouse.wheel(0, 600);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(before);
    expect(await scrollTop(page)).toBe(0);

    // Escape, «Cerrar» y la × cierran, y el foco vuelve al botón que la abrió.
    const opener = notice.getByRole('button', { name: 'Buscar actualización' });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect.soft(opener, 'foco tras Escape').toBeFocused();
    await opener.click();
    await dialog.getByRole('button', { name: 'Cerrar', exact: true }).last().click();
    await expect(dialog).toHaveCount(0);
    await expect.soft(opener, 'foco tras «Cerrar»').toBeFocused();
  });
}

test('la raíz fija no estorba: una página larga se desplaza y otro diálogo modal se usa y devuelve el foco', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  await installMockBackend(page, { extraProjects: await longList() });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.ADMIN);
  await goToProposals(page);
  const names = page.getByRole('button', { name: /^Cliente Sintético \d+$/ });
  await expect(names).toHaveCount(20);
  await expectRootFixed(page);

  // Con la rueda (o el dedo) se llega a la última propuesta; el documento no se mueve.
  const last = names.last();
  await expect(last).not.toBeInViewport();
  const { width, height } = page.viewportSize()!;
  if (mobile) {
    const touch = await page.context().newCDPSession(page);
    for (let i = 0; i < 60 && !(await last.evaluate((el) => el.getBoundingClientRect().bottom < innerHeight)); i++) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: width / 2, y: height * 0.9 }] });
      for (let y = height * 0.85; y > height * 0.15; y -= 60) { await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: width / 2, y }] }); await page.waitForTimeout(16); }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
  } else {
    await page.mouse.move(width * 0.65, height * 0.6);
    for (let i = 0; i < 40 && !(await last.evaluate((el) => el.getBoundingClientRect().bottom < innerHeight)); i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(50); }
  }
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.click({ trial: true });
  expect(await scrollTop(page)).toBe(0);

  await openCompany(page);
  await page.locator('.cb-tabs').getByRole('button', { name: 'Cuentas del equipo' }).click();
  const opener = page.getByRole('button', { name: 'Crear cuenta' });
  await opener.click();
  const form = page.getByRole('dialog', { name: 'Crear cuenta' });
  await expect(form).toBeVisible();
  await expectFocusKept(page);
  for (const button of await form.getByRole('button').all()) if (await button.isEnabled()) await button.click({ trial: true, timeout: 3000 });
  expect(await scrollTop(page)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expectRootFixed(page);
});
