/**
 * Conflictos de carpeta en la interfaz real (`docs/WEB_RUNTIME.md`, «Editado aquí y borrado en el servidor»):
 * - una carpeta editada aquí y borrada en el servidor: aviso con sus dos salidas y fuera de los destinos para mover;
 * - otra cuenta del mismo equipo no ve ese conflicto (queda apartado para su dueña, que lo recupera al volver);
 * - el conflicto ajeno que una versión anterior dejó en el espacio común: sin editar, eliminar ni resolver, solo un ⓘ
 *   con el motivo y, para un ADMIN, descartarlo con confirmación;
 * - una propuesta retenida por la carpeta sin subir de otra cuenta: se dice en el dock y al sincronizar a mano.
 * Todo con el backend sintético; las capturas van a `E2E_SCREENSHOT_DIR`.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, API_ORIGIN, ORG_ID, PROPOSAL_ID, PROPOSAL_NAME, STORAGE_KEY, userJson } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { goToProposals } from './helpers/navigation';
import { expectHitArea, expectNoHorizontalOverflow, expectSyntheticNetworkOnly, isMobileProject, login, openApp, seedStorage, shot, waitForSplash } from './helpers/app';

const HELD = 'Licitaciones Cibao';
const EDITED = 'Licitaciones Cibao 2026';
const OPEN = 'Residenciales';

const folder = (id: string, name: string, color: string) => ({
  id, name, color, description: '', hideFromGeneral: false, visibility: 'public', createdAt: '2026-11-02T12:00:00.000Z',
  createdBy: ACCOUNTS.ADMIN.name, createdById: ACCOUNTS.ADMIN.id, organizationId: ORG_ID, version: 1, baseVersion: 1,
});

/** Carpetas en el servidor sintético; `remove()` borra la primera como si lo hiciera otro equipo. */
async function folderServer(page: Page) {
  let deleted = false;
  const writes: string[] = [];
  const reply = (status: number, body: unknown) => ({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
  await page.route(`${API_ORIGIN}/api/folders**`, async (route) => {
    const method = route.request().method();
    if (method === 'OPTIONS') return route.fallback();
    if (method === 'GET') {
      const folders = [folder('carpeta-e2e-a', HELD, '#059669'), folder('carpeta-e2e-b', OPEN, '#2563eb')];
      return route.fulfill(reply(200, { success: true, folders: deleted ? folders.slice(1) : folders, deletedIds: deleted ? ['carpeta-e2e-a'] : [] }));
    }
    writes.push(`${method} ${new URL(route.request().url()).pathname}`);
    return route.fulfill(reply(503, { error: 'Servicio no disponible.' }));
  });
  return { writes, remove: () => { deleted = true; } };
}

/** Edita la carpeta sin que el servidor la reciba; después el servidor la borra y la sincronización lo descubre. */
async function editThenDeletedOnServer(page: Page, server: { remove(): void }) {
  const grid = page.getByRole('region', { name: 'Carpetas de propuestas' });
  await grid.getByRole('button', { name: `Editar carpeta ${HELD}` }).click();
  await page.getByPlaceholder(/^Ej: Commercial Proposals/).fill(EDITED);
  await page.getByRole('button', { name: 'Guardar Cambios' }).click();
  await expect(grid.getByRole('button', { name: `Editar carpeta ${EDITED}` })).toBeVisible();
  server.remove();
}

for (const theme of ['light', 'dark'] as const) {
  test(`carpeta borrada en el servidor y conflicto de otra cuenta (PC, ${theme})`, async ({ page }, testInfo) => {
    test.skip(isMobileProject(testInfo), 'El dock lateral es de escritorio; el móvil tiene su propia prueba.');
    const backend = await installMockBackend(page);
    const server = await folderServer(page);
    // La segunda cuenta del equipo también es ADMIN: sin el conflicto ajeno sí vería editar y eliminar.
    backend.accounts.edit('EDITOR', { name: 'Otra Admin Sintética', role: 'ADMIN' });
    await seedStorage(page, { theme });
    await openApp(page, ACCOUNTS.ADMIN);
    await editThenDeletedOnServer(page, server);
    await page.getByRole('button', { name: 'Sincronizar carpetas' }).click();

    const notice = page.getByRole('alert').filter({ hasText: `La carpeta «${EDITED}» se eliminó en el servidor` });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Descartar mi copia' })).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Conservar como carpeta nueva' })).toBeVisible();
    await shot(page, `w2-acceso-carpeta-borrada-pc-1440-${theme}.png`);

    // Otra cuenta en el mismo equipo: ni la copia sin sincronizar, ni su aviso, ni controles de esa carpeta.
    const signOut = async (keep: boolean) => {
      await page.getByTitle('Cuenta de organización conectada').click();
      await page.getByRole('button', { name: 'Cerrar Sesión' }).click();
      if (keep) await page.getByRole('button', { name: /^Salir y conservarlos? en este equipo$/ }).click();
    };
    await signOut(true);
    await login(page, ACCOUNTS.EDITOR);
    const grid = page.getByRole('region', { name: 'Carpetas de propuestas' });
    await expect(grid.getByRole('button', { name: `Editar carpeta ${OPEN}` })).toBeVisible();
    await expect(page.getByText(EDITED)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Descartar mi copia' })).toHaveCount(0);

    // Su dueña vuelve y lo encuentra con sus dos salidas.
    await signOut(false);
    await login(page, ACCOUNTS.ADMIN);
    await expect(notice.getByRole('button', { name: 'Descartar mi copia' })).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Conservar como carpeta nueva' })).toBeVisible();

    // Una versión anterior no apartaba nada: el conflicto ajeno quedó en el espacio común que hoy abre la otra cuenta.
    await signOut(true);
    await login(page, ACCOUNTS.EDITOR);
    await expect(grid.getByRole('button', { name: `Editar carpeta ${OPEN}` })).toBeVisible();
    await page.addInitScript(([key, owner]) => {
      if (window.sessionStorage.getItem('e2e-legacy')) return;
      window.sessionStorage.setItem('e2e-legacy', '1');
      const data = JSON.parse(window.localStorage.getItem(key)!);
      const space = Object.keys(data.state.accountPending).find((name) => name.endsWith(`|${owner}`))!;
      const { folders, folderChanges } = data.state.accountPending[space];
      data.state.folders.push(...folders);
      Object.assign(data.state.folderChanges, folderChanges);
      delete data.state.accountPending[space];
      window.localStorage.setItem(key, JSON.stringify(data));
    }, [STORAGE_KEY, ACCOUNTS.ADMIN.id] as const);
    await page.reload();
    await waitForSplash(page);
    await expect(grid.getByRole('button', { name: `Editar carpeta ${OPEN}` })).toBeVisible();
    await expect(grid.getByRole('button', { name: `Editar carpeta ${EDITED}` })).toHaveCount(0);
    await expect(grid.getByRole('button', { name: `Eliminar carpeta ${EDITED}` })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Descartar mi copia' })).toHaveCount(0);
    const tips = page.getByRole('button', { name: `Conflicto de otra cuenta en «${EDITED}»` });
    await expect(tips).toHaveCount(2); // dock y lista de carpetas
    await tips.last().scrollIntoViewIfNeeded();
    await shot(page, `w2-acceso-carpeta-otra-cuenta-pc-1440-${theme}.png`);
    await tips.last().hover();
    await expect(page.getByText('Otra cuenta tiene cambios sin resolver en esta carpeta.').last()).toBeVisible();
    await page.waitForTimeout(300);
    await shot(page, `w2-acceso-carpeta-otra-cuenta-aviso-pc-1440-${theme}.png`);

    // ADMIN: descartar lo de la cuenta que no vuelve, con confirmación que nombra la carpeta. Cancelar no toca nada.
    const discard = page.getByRole('button', { name: `Descartar los cambios de otra cuenta en «${EDITED}»` });
    await expect(discard).toHaveCount(2); // dock y lista de carpetas
    await discard.last().click();
    const dialog = page.getByRole('dialog', { name: 'Descartar los cambios de otra cuenta' }).or(page.getByRole('alertdialog', { name: 'Descartar los cambios de otra cuenta' }));
    await expect(dialog).toContainText(`La edición pendiente que otra cuenta hizo en la carpeta «${EDITED}» se perderá`);
    await shot(page, `w2-acceso-descartar-otra-cuenta-confirmar-pc-1440-${theme}.png`);
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(tips).toHaveCount(2);
    await discard.last().click();
    await dialog.getByRole('button', { name: 'Descartar cambios' }).click();
    await expect(tips).toHaveCount(0);
    await expect(page.getByText(EDITED)).toHaveCount(0);
    await expect(grid.getByRole('button', { name: `Editar carpeta ${OPEN}` })).toBeVisible();
    await shot(page, `w2-acceso-descartar-otra-cuenta-hecho-pc-1440-${theme}.png`);

    expect(server.writes.every((write) => write === 'PUT /api/folders/carpeta-e2e-a'), server.writes.join(', ')).toBe(true);
    expectSyntheticNetworkOnly(backend);
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`propuesta retenida por la carpeta sin subir de otra cuenta (PC, ${theme})`, async ({ page }, testInfo) => {
    test.skip(isMobileProject(testInfo), 'El dock lateral y Ajustes a dos columnas son de escritorio.');
    const backend = await installMockBackend(page);
    const server = await folderServer(page);
    await seedStorage(page, { theme });
    await openApp(page, ACCOUNTS.ADMIN);
    await expect(page.getByRole('region', { name: 'Carpetas de propuestas' })).toBeVisible();
    // Otra cuenta creó aquí una carpeta que nunca subió y una propuesta editada quedó dentro.
    const local = { ...folder('carpeta-e2e-local', EDITED, '#d97706'), createdById: 'otra-cuenta', version: undefined, baseVersion: 0 };
    await page.addInitScript(([key, proposalId, json]) => {
      const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null'), added = JSON.parse(json);
      if (!saved?.state?.projects || saved.state.folders.some((f: { id: string }) => f.id === added.id)) return;
      saved.state.folders.push(added);
      saved.state.folderChanges = { [added.id]: { revision: 'r', ownerId: 'otra-cuenta', baseVersion: 0 } };
      for (const project of saved.state.projects) if (project.id === proposalId) Object.assign(project, { folderId: added.id, syncStatus: 'pending', updatedAt: new Date().toISOString() });
      window.localStorage.setItem(key, JSON.stringify(saved));
    }, [STORAGE_KEY, PROPOSAL_ID, JSON.stringify(local)] as const);
    await page.reload();
    const text = '1 propuesta(s) sin subir: su carpeta tiene cambios sin enviar de otra cuenta de este equipo y aún no está en el servidor. Entra con esa cuenta o mueve la propuesta a otra carpeta para subirla.';
    await expect(page.getByRole('status').filter({ hasText: text })).toBeVisible();
    await shot(page, `w2-acceso-propuesta-retenida-dock-pc-1440-${theme}.png`);

    // Al sincronizar a mano no se anuncia como completada.
    await page.getByTitle('Cuenta de organización conectada').click();
    await page.getByRole('button', { name: 'IA e integraciones' }).click();
    const button = page.getByRole('button', { name: 'Sincronizar Ahora' });
    await button.click();
    const result = page.locator('#sec-integraciones').getByText(text);
    await result.scrollIntoViewIfNeeded();
    await expect(result).toBeVisible();
    await expect(page.getByText('¡Sincronización exitosa!')).toHaveCount(0);
    await shot(page, `w2-acceso-propuesta-retenida-sincronizar-pc-1440-${theme}.png`);

    expect(backend.api.filter((request) => request.path === '/api/sync/push'), 'la propuesta no sale').toEqual([]);
    expect(server.writes, 'ni la carpeta ajena').toEqual([]);
    expectSyntheticNetworkOnly(backend);
  });
}

test('móvil: la hoja «Mover a carpeta» no ofrece la carpeta borrada en el servidor', async ({ page }, testInfo) => {
  test.skip(!isMobileProject(testInfo), 'La hoja inferior es del shell móvil.');
  const backend = await installMockBackend(page);
  const server = await folderServer(page);
  await seedStorage(page);
  await openApp(page, ACCOUNTS.ADMIN);
  await goToProposals(page);
  await editThenDeletedOnServer(page, server);
  // El aviso y «Sincronizar carpetas» están en el panel «Carpetas y filtros».
  await page.getByRole('button', { name: 'Carpetas y filtros', exact: true }).click();
  await page.getByRole('button', { name: 'Sincronizar carpetas' }).click();
  await expect(page.getByRole('button', { name: 'Conservar como carpeta nueva' })).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar carpetas y filtros' }).click();

  await page.getByRole('button', { name: `Acciones de ${PROPOSAL_NAME}` }).first().click();
  await page.getByRole('menuitem', { name: 'Mover a carpeta…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Mover a carpeta' });
  await expect(sheet.getByRole('button', { name: OPEN })).toBeVisible();
  await expect(sheet.getByRole('button', { name: EDITED })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await shot(page, 'w2-acceso-mover-sin-carpeta-borrada-movil-390-light.png');

  // El mismo conflicto, de otra cuenta: el ⓘ y «Descartar…» caben juntos con 44 px táctiles cada uno.
  await page.addInitScript((key) => {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (!saved?.state?.folderChanges) return;
    for (const change of Object.values(saved.state.folderChanges) as { ownerId?: string }[]) change.ownerId = 'otra-cuenta';
    window.localStorage.setItem(key, JSON.stringify(saved));
  }, STORAGE_KEY);
  await page.reload();
  await goToProposals(page);
  const grid = page.getByRole('region', { name: 'Carpetas de propuestas' });
  const tip = grid.getByRole('button', { name: `Conflicto de otra cuenta en «${EDITED}»` });
  await tip.scrollIntoViewIfNeeded();
  await expectHitArea(tip);
  await expectHitArea(grid.getByRole('button', { name: `Descartar los cambios de otra cuenta en «${EDITED}»` }));
  await expectNoHorizontalOverflow(page);
  await shot(page, 'w2-acceso-descartar-otra-cuenta-movil-390-light.png');
  expectSyntheticNetworkOnly(backend);
});
