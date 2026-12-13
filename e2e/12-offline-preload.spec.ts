/**
 * La web sin red o tras un despliegue: un chunk que no se puede descargar nunca cambia la página por el error del navegador
 * ni borra lo escrito; si el servidor responde con la aplicación, se recarga una vez. PC 1440 y móvil 390.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { composer, expectSyntheticNetworkOnly, isMobileProject, login, seedStorage } from './helpers/app';

const VIEW_CHUNKS = /\/assets\/(ProjectHubView|SimulatorView|ClientsHubView|CompanyCenterView|PDFProposalView)-[^/]+\.js$/;
/** Marca que solo sobrevive si la página no se recarga. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { e2eSamePage?: boolean }).e2eSamePage = true; });
const samePage = (page: Page) => page.evaluate(() => (window as unknown as { e2eSamePage?: boolean }).e2eSamePage === true);

test('la red se cae durante la precarga de fondo: la página y lo escrito siguen', async ({ page, context }, testInfo) => {
  const backend = await installMockBackend(page);
  await seedStorage(page);
  // La precarga empieza a los 3 s de abrir la aplicación: su primera vista espera aquí hasta que se corte la red.
  let cut = () => {};
  const offline = new Promise<void>((resolve) => { cut = resolve; });
  const asked: string[] = [], failed: string[] = [];
  await page.route(VIEW_CHUNKS, async (route) => { asked.push(route.request().url()); await offline; await route.continue(); });
  page.on('requestfailed', (request) => { if (VIEW_CHUNKS.test(request.url())) failed.push(request.url()); });
  await page.goto('/');
  await login(page, ACCOUNTS.EDITOR);
  await mark(page);
  // Lo que hay para escribir al abrir: el asistente en el móvil, la búsqueda en PC.
  const field = isMobileProject(testInfo) ? composer(page) : page.getByRole('textbox', { name: 'Buscar propuestas' });
  await field.fill('A medio escribir');
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  await context.setOffline(true);
  cut();
  await expect.poll(() => failed.length).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect(await samePage(page)).toBe(true);
  await expect(field).toHaveValue('A medio escribir');
  await context.setOffline(false);
  expect(await samePage(page)).toBe(true);
  expectSyntheticNetworkOnly(backend);
});

test('el navegador dice que hay red pero el servidor no contesta: no se recarga a ciegas', async ({ page }) => {
  await installMockBackend(page);
  await seedStorage(page);
  let down = false;
  await page.route(/127\.0\.0\.1:\d+\/(assets\/.*|index\.html|)$/, (route) => (down ? route.abort('connectionrefused') : route.fallback()));
  await page.goto('/');
  await login(page, ACCOUNTS.EDITOR);
  await mark(page);
  down = true;
  await page.evaluate(() => {
    const error = new TypeError('Failed to fetch dynamically imported module');
    window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }));
  });
  await page.waitForTimeout(1500);
  expect(await samePage(page)).toBe(true);
});

test('tras un despliegue, un chunk que ya no existe recarga la página una vez', async ({ page }) => {
  await installMockBackend(page);
  await seedStorage(page);
  await page.goto('/');
  await login(page, ACCOUNTS.EDITOR);
  await mark(page);
  const fail = () => page.evaluate(() => { window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: new TypeError('chunk') })); });
  await Promise.all([page.waitForEvent('load'), fail()]);
  expect(await samePage(page)).toBe(false);
  await mark(page);
  await fail();
  await page.waitForTimeout(1500);
  expect(await samePage(page)).toBe(true);
});
