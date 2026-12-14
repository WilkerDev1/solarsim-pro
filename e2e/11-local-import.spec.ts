/**
 * Lo guardado en este equipo sin cuenta (navegador que trabajó sin sesión): tras el primer inicio de sesión se ofrece una vez
 * importarlo a Electsun; rechazado, queda en Ajustes; un LECTOR recibe la explicación. PC 1440 y móvil 390. Capturas en
 * `E2E_SCREENSHOT_DIR`.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, STORAGE_KEY, syntheticProposals, type SyntheticAccount } from './helpers/fixtures';
import { installMockBackend, type MockBackend } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, expectSyntheticNetworkOnly, expectTouchTarget, isMobileProject, login, seedStorage, shot, waitForSplash } from './helpers/app';
import { isMobileShell } from './helpers/navigation';

const dialog = (page: Page) => page.getByTestId('local-import-dialog');
const row = (page: Page) => page.getByTestId('local-workspace');
/** Ids locales que han llegado al servidor sintético. */
const pushed = (backend: MockBackend) => [...backend.projects.keys()].filter((id) => id.startsWith('local-'));
const stored = (page: Page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? '{}').state, STORAGE_KEY);

/** Navegador con trabajo anterior al inicio de sesión obligatorio: `count` propuestas, dos clientes y una cotización. */
async function seedLocalWork(page: Page, theme: 'light' | 'dark', count = 12) {
  await seedStorage(page, { theme });
  const [base] = await syntheticProposals();
  const { organizationId: _o, syncServerUrl: _s, version: _v, baseVersion: _b, folderId: _f, ...project } = base;
  const projects = Array.from({ length: count }, (_, i) => ({ ...project, id: `local-${i}`, syncStatus: 'local_only', companyProfileId: 'comp-default', client: { ...project.client, name: `Villa Local ${i + 1}` }, customization: { ...project.customization, attachedPdfs: [] } }));
  const at = '2026-11-01T12:00:00.000Z';
  const clients = ['Villa Local 1', 'Villa Local 2'].map((name, i) => ({ id: `cliente-local-${i}`, kind: 'persona', name, taxId: '', phone: '', email: '', address: '', province: '', notes: '', createdAt: at }));
  await page.addInitScript(([key, local]) => {
    const data = JSON.parse(window.localStorage.getItem(key) ?? '{"state":{},"version":0}');
    if (data.state.projects?.length || data.state.syncSettings?.currentUser || window.sessionStorage.getItem('e2e-local')) return;
    window.sessionStorage.setItem('e2e-local', '1');
    data.state = { ...data.state, ...(local as object) };
    window.localStorage.setItem(key, JSON.stringify(data));
  }, [STORAGE_KEY, { projects, clients, activeProjectId: 'local-0', folders: [], snapshotsByProject: {} }] as const);
}
async function enter(page: Page, account: SyntheticAccount) {
  await page.goto('/');
  await login(page, account);
  await waitForSplash(page);
}
async function openSettings(page: Page, account: SyntheticAccount, section: 'cuenta' | 'respaldo') {
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: new RegExp(account.name) }).click();
    await page.locator('[data-settings-shell="mobile"]').locator(`button[data-section="${section}"]`).click();
  } else {
    await page.getByTitle('Cuenta de organización conectada').click();
    if (section === 'respaldo') await page.getByRole('button', { name: /Respaldo/ }).first().click();
  }
}
async function openBackupSettings(page: Page, account: SyntheticAccount = ACCOUNTS.EDITOR) {
  await openSettings(page, account, 'respaldo');
  await row(page).scrollIntoViewIfNeeded();
  await expect(row(page)).toBeVisible();
}

for (const theme of ['light', 'dark'] as const) {
  test(`importar lo guardado sin cuenta, una vez (${theme})`, async ({ page }, testInfo) => {
    const mobile = isMobileProject(testInfo);
    const suffix = `${mobile ? 'movil-390' : 'pc-1440'}-${theme === 'dark' ? 'oscuro' : 'claro'}.png`;
    const backend = await installMockBackend(page);
    await seedLocalWork(page, theme);
    await enter(page, ACCOUNTS.EDITOR);

    const offer = dialog(page);
    await expect(offer.getByRole('heading', { name: 'Importar 12 propuestas locales a Electsun' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    if (mobile) await expectTouchTarget(offer.getByRole('button', { name: 'Importar 12 propuestas' }), 40);
    await shot(page, `importar-oferta-${suffix}`);
    await offer.getByRole('button', { name: 'Importar 12 propuestas' }).click();
    const done = offer.getByRole('heading', { name: '12 propuestas importadas' });
    await expect(done).toBeVisible();
    await expect(done).toBeFocused();
    await shot(page, `importar-resultado-${suffix}`);
    await offer.getByRole('button', { name: 'Listo' }).click();
    await expect(offer).toHaveCount(0);

    // Suben a Electsun y el original sigue archivado en el navegador.
    await expect.poll(() => pushed(backend).length).toBe(12);
    await expect.poll(async () => (await stored(page)).organizationWorkspaces.local.projects.length).toBe(12);

    // Reabrir no pregunta; Ajustes dice que ya están y deja exportar.
    await page.reload();
    await waitForSplash(page);
    await openBackupSettings(page);
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page)).toContainText('12 propuestas · ya en Electsun');
    await expect(row(page).getByRole('button', { name: /Importar/ })).toHaveCount(0);
    expectSyntheticNetworkOnly(backend);
  });

  test(`no importar lo deja archivado y disponible en Ajustes (${theme})`, async ({ page }, testInfo) => {
    const suffix = `${isMobileProject(testInfo) ? 'movil-390' : 'pc-1440'}-${theme === 'dark' ? 'oscuro' : 'claro'}.png`;
    const backend = await installMockBackend(page);
    await seedLocalWork(page, theme);
    await enter(page, ACCOUNTS.EDITOR);
    await dialog(page).getByRole('button', { name: 'No importar' }).click();
    await page.reload();
    await waitForSplash(page);
    await openBackupSettings(page);
    await expect(dialog(page)).toHaveCount(0);
    await expect(row(page)).toContainText('12 propuestas');
    await expectNoHorizontalOverflow(page);
    await shot(page, `importar-ajustes-${suffix}`);
    const [download] = await Promise.all([page.waitForEvent('download'), row(page).getByRole('button', { name: 'Exportar copia (.json)' }).click()]);
    expect(download.suggestedFilename()).toMatch(/^SolarSim_Pro_Propuestas_sin_cuenta_.*\.json$/);
    expect(pushed(backend)).toEqual([]);
    await row(page).getByRole('button', { name: 'Importar 12 propuestas' }).click();
    await expect(row(page).getByRole('status')).toHaveText('12 propuestas importadas.');
  });
}

test('una cuenta de solo lectura recibe la explicación y no importa', async ({ page }, testInfo) => {
  const suffix = `${isMobileProject(testInfo) ? 'movil-390' : 'pc-1440'}-claro.png`;
  const backend = await installMockBackend(page);
  await seedLocalWork(page, 'light', 1);
  await enter(page, ACCOUNTS.LECTOR);
  await expect(dialog(page).getByRole('heading', { name: 'Tienes 1 propuesta local en este equipo' })).toBeVisible();
  await shot(page, `importar-lector-${suffix}`);
  await dialog(page).getByRole('button', { name: 'Entendido' }).click();
  await page.reload();
  await waitForSplash(page);
  await openBackupSettings(page, ACCOUNTS.LECTOR);
  await expect(dialog(page)).toHaveCount(0);
  await expect(row(page)).toContainText('solo lectura');
  await expect(row(page).getByRole('button', { name: /Importar/ })).toHaveCount(0);
  expect(pushed(backend)).toEqual([]);
});

for (const theme of ['light', 'dark'] as const) {
  test(`lo importado sin subir lo dice Ajustes, y otra cuenta puede importarlo (${theme})`, async ({ page }, testInfo) => {
    const suffix = `${isMobileProject(testInfo) ? 'movil-390' : 'pc-1440'}-${theme === 'dark' ? 'oscuro' : 'claro'}.png`;
    const backend = await installMockBackend(page);
    backend.pushDown = true;
    await seedLocalWork(page, theme, 3);
    await enter(page, ACCOUNTS.EDITOR);
    await dialog(page).getByRole('button', { name: 'Importar 3 propuestas' }).click();
    await dialog(page).getByRole('button', { name: 'Listo' }).click();
    await openBackupSettings(page);
    await expect(row(page)).toContainText('3 propuestas · pendiente de subir');
    await expect(row(page)).not.toContainText('ya en Electsun');
    await expect(row(page).getByRole('button', { name: /Importar/ })).toHaveCount(0);
    await shot(page, `importar-pendiente-${suffix}`);

    // La editora sale sin poder subirlas; nadie más las ve hasta que alguien las importe.
    await page.reload();
    await waitForSplash(page);
    await openSettings(page, ACCOUNTS.EDITOR, 'cuenta');
    await page.locator('#sec-cuenta').getByRole('button', { name: 'Cerrar Sesión' }).click();
    await page.getByTestId('sign-out-dialog').getByRole('button', { name: /^Salir y conservarlo/ }).click();
    await login(page, ACCOUNTS.ADMIN);
    await waitForSplash(page);
    await expect(dialog(page)).toHaveCount(0);
    await openBackupSettings(page, ACCOUNTS.ADMIN);
    await expect(row(page)).toContainText(`3 propuestas · pendiente de subir con la cuenta de ${ACCOUNTS.EDITOR.name}`);
    await expectNoHorizontalOverflow(page);
    await shot(page, `importar-pendiente-otra-cuenta-${suffix}`);
    expect(pushed(backend)).toEqual([]);

    backend.pushDown = false;
    await row(page).getByRole('button', { name: 'Importar 3 propuestas' }).click();
    await expect.poll(() => pushed(backend).length).toBe(3);
    await expect(row(page)).toContainText('3 propuestas · ya en Electsun');
    expectSyntheticNetworkOnly(backend);
  });
}

for (const autoSyncEnabled of [true, false]) {
  test(`abierta sin que la API conteste, se ofrece al volver la red sin cerrar la app (sincronización automática ${autoSyncEnabled ? 'encendida' : 'apagada'})`, async ({ page }) => {
    const backend = await installMockBackend(page);
    await seedLocalWork(page, 'light', 2);
    await enter(page, ACCOUNTS.EDITOR);
    await expect(dialog(page)).toBeVisible();
    // Como llega de una versión sin sesión obligatoria: sesión iniciada y cuenta que la API nunca confirmó.
    await page.addInitScript(([key, autoSync]) => {
      if (window.sessionStorage.getItem('e2e-upgraded')) return;
      window.sessionStorage.setItem('e2e-upgraded', '1');
      const data = JSON.parse(window.localStorage.getItem(key)!);
      data.state.knownAccount = null;
      data.state.syncSettings.autoSyncEnabled = autoSync;
      window.localStorage.setItem(key, JSON.stringify(data));
    }, [STORAGE_KEY, autoSyncEnabled] as const);
    backend.apiDown = true;
    const before = backend.api.length;
    // La comprobación del arranque sale y falla.
    const refused = page.waitForEvent('requestfailed', (request) => new URL(request.url()).pathname === '/api/auth/me');
    await page.reload();
    await waitForSplash(page);
    await refused;
    await page.waitForTimeout(500);
    await expect(dialog(page)).toHaveCount(0);
    expect(backend.api.length).toBe(before);

    backend.apiDown = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(dialog(page).getByRole('heading', { name: 'Importar 2 propuestas locales a Electsun' })).toBeVisible();
    for (let i = 0; i < 3; i++) { await page.evaluate(() => window.dispatchEvent(new Event('online'))); await page.waitForTimeout(400); }
    expect(backend.api.slice(before).filter((r) => r.path === '/api/me/profile')).toHaveLength(1);
    await dialog(page).getByRole('button', { name: 'No importar' }).click();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(500);
    await expect(dialog(page)).toHaveCount(0);
    expectSyntheticNetworkOnly(backend);
  });
}
