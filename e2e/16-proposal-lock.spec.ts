/**
 * Bloqueo de propuestas (ADR 0016, P7) en Chromium real con el backend sintético, en escritorio 1440 y móvil 390:
 * - un ADMIN bloquea desde el resumen y desbloquea / vuelve a bloquear desde «⋯» de la lista; la fila lleva el candado;
 * - una EDITORA, sobre una bloqueada, registra estado comercial y un reporte, crea una cotización y exporta el PDF, pero
 *   el dock queda en solo lectura y no la manda a la papelera; al desbloquearla, vuelve a editar;
 * - un cambio de contenido que llega a una bloqueada vuelve como conflicto `proposal_locked`: solo «usar la de la nube» o
 *   «guardar una copia» (sin bloqueo), nunca sobrescribirla.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { ACCOUNTS, PROPOSAL_ID, PROPOSAL_NAME } from './helpers/fixtures';
import { installMockBackend, type MockBackend } from './helpers/mockBackend';
import { SCREENSHOT_DIR, expectNoHorizontalOverflow, expectSyntheticNetworkOnly, isMobileProject, openApp, seedStorage, shot, waitForSplash } from './helpers/app';
import { historyContentEqual } from '../shared/projectHistory';
import { goToProposals, isMobileShell, openProposal } from './helpers/navigation';
import type { ProposalLock } from '../shared/projectLock';

const LOCK: ProposalLock = { lockedAt: '2026-12-16T12:00:00.000Z', lockedById: ACCOUNTS.ADMIN.id, lockedByName: ACCOUNTS.ADMIN.name };
const prefix = (testInfo: TestInfo) => `p7-${isMobileProject(testInfo) ? 'movil-390' : 'pc-1440'}`;

/** Fila de la lista (tabla en escritorio, lista apilada en móvil) de la propuesta sintética. */
const row = (page: Page) => page.locator('tr, li[data-proposal-row]').filter({ has: page.getByRole('button', { name: PROPOSAL_NAME, exact: true }) }).first();
const summaryLock = (page: Page) => page.locator('.summary-title [data-proposal-lock]');
const menu = (page: Page) => page.getByRole('menu', { name: 'Acciones de propuesta' });
const lockOf = (backend: MockBackend) => backend.projects.get(PROPOSAL_ID)?.lock;

/**
 * Abre «⋯» de la fila. En escritorio la tabla se desplaza en horizontal y el menú se cierra con cualquier desplazamiento
 * (también el que provoca un nuevo dibujo de la lista tras sincronizar): se reintenta hasta que queda abierto y entonces
 * `check` lee lo que ofrece de una vez.
 */
async function openActions(page: Page, check: () => Promise<void> = async () => undefined): Promise<void> {
  const trigger = row(page).getByRole('button', { name: `Acciones de ${PROPOSAL_NAME}` });
  await expect(async () => {
    if (!(await menu(page).isVisible())) {
      await trigger.scrollIntoViewIfNeeded();
      await page.waitForTimeout(200);
      await trigger.click();
    }
    await expect(menu(page)).toBeVisible({ timeout: 1_000 });
    await check();
  }).toPass({ timeout: 20_000 });
}
const menuItems = async (page: Page) => (await menu(page).getByRole('menuitem').allTextContents()).map((text) => text.trim());

/** Simulador de la propuesta abierta; en móvil, en su panel «Parámetros». */
async function openSimulator(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Simulador', exact: true }).first().click();
  if (await isMobileShell(page)) await page.getByRole('tab', { name: /^Parámetros/ }).click();
  await expect(page.locator('[data-simulator-root]')).toBeVisible();
}

test.describe('Bloqueo de propuestas', () => {
  test('ADMIN bloquea desde el resumen y desde «⋯»; la fila muestra el candado', async ({ page }, testInfo) => {
    const backend = await installMockBackend(page);
    await seedStorage(page);
    await openApp(page, ACCOUNTS.ADMIN);
    await openProposal(page, PROPOSAL_NAME);

    await expect(summaryLock(page)).toHaveCount(0);
    await page.locator('.summary-actions').getByRole('button', { name: 'Bloquear', exact: true }).click();
    await expect(summaryLock(page)).toBeVisible();
    await expect(page.locator('.summary-actions').getByRole('button', { name: 'Desbloquear', exact: true })).toBeVisible();
    expect(lockOf(backend)?.lockedById).toBe(ACCOUNTS.ADMIN.id);
    expect(backend.api.filter((r) => r.method === 'PUT' && r.path === `/api/projects/${PROPOSAL_ID}/lock`).map((r) => (r.body as { locked: boolean }).locked)).toEqual([true]);
    await expectNoHorizontalOverflow(page);
    await shot(page, `${prefix(testInfo)}-resumen-bloqueada-admin.png`);

    // Lista: candado en la fila; «⋯» ofrece Desbloquear.
    await goToProposals(page);
    await expect(row(page).locator('[data-proposal-lock]')).toBeVisible();
    await shot(page, `${prefix(testInfo)}-fila-candado.png`);
    await openActions(page, async () => menu(page).getByRole('menuitem', { name: 'Desbloquear' }).click({ timeout: 1_000 }));
    await expect(row(page).locator('[data-proposal-lock]')).toHaveCount(0);
    await expect.poll(() => lockOf(backend)).toBeUndefined();

    // Y vuelve a bloquearla desde el mismo menú.
    await openActions(page, async () => {
      await expect(menu(page).getByRole('menuitem', { name: 'Bloquear' })).toBeVisible({ timeout: 1_000 });
      await page.screenshot({ path: `${SCREENSHOT_DIR}/${prefix(testInfo)}-menu-bloquear.png`, animations: 'disabled', caret: 'hide' });
      await menu(page).getByRole('menuitem', { name: 'Bloquear' }).click({ timeout: 1_000 });
    });
    await expect(row(page).locator('[data-proposal-lock]')).toBeVisible();
    await expect.poll(() => lockOf(backend)?.lockedByName).toBe(ACCOUNTS.ADMIN.name);
    expectSyntheticNetworkOnly(backend);
  });

  test('EDITOR sobre una bloqueada: comercial, reporte, cotización y PDF sí; equipos y papelera no; desbloqueada vuelve a editar', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const backend = await installMockBackend(page);
    backend.setProjectLock(PROPOSAL_ID, LOCK);
    const specsBefore = JSON.stringify(backend.projects.get(PROPOSAL_ID)!.specs);
    await seedStorage(page);
    await openApp(page, ACCOUNTS.EDITOR);
    await goToProposals(page);
    await expect(row(page).locator('[data-proposal-lock]')).toBeVisible();

    // «⋯»: ni Bloquear ni Desbloquear; «Mover a papelera» deshabilitada con el motivo.
    await openActions(page, async () => {
      const items = await menuItems(page);
      expect(items).toContain('Duplicar');
      expect(items.filter((item) => /^(Bloquear|Desbloquear)$/.test(item))).toEqual([]);
      await expect(menu(page).getByRole('menuitem', { name: 'Mover a papelera' })).toBeDisabled({ timeout: 1_000 });
      await expect(menu(page).getByRole('menuitem', { name: 'Duplicar' })).toBeEnabled({ timeout: 1_000 });
    });
    await page.keyboard.press('Escape');

    // Estado comercial desde la lista: se sube aunque esté bloqueada.
    await row(page).getByLabel(`Estado comercial de ${PROPOSAL_NAME}`).selectOption('approved');
    await expect.poll(() => backend.projects.get(PROPOSAL_ID)?.commercial?.status, { timeout: 30_000 }).toBe('approved');

    // Resumen: candado con su ⓘ, sin botón de bloqueo.
    await openProposal(page, PROPOSAL_NAME);
    await expect(summaryLock(page)).toBeVisible();
    await expect(page.locator('.summary-actions').getByRole('button', { name: /^(Bloquear|Desbloquear)$/ })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await shot(page, `${prefix(testInfo)}-resumen-bloqueada-editor.png`);

    // Reporte comercial.
    await page.getByRole('button', { name: 'Nuevo reporte' }).click();
    await page.getByPlaceholder('Qué ocurrió, decisión del cliente y próximo paso').fill('Reunión sintética: el cliente firma la semana próxima.');
    await page.getByRole('button', { name: 'Guardar reporte' }).click();
    await expect.poll(() => backend.projects.get(PROPOSAL_ID)?.commercial?.reports?.some((r) => r.note.startsWith('Reunión sintética')), { timeout: 30_000 }).toBe(true);

    // Cotización desde la bloqueada.
    await page.locator('.summary-actions').getByRole('button', { name: 'Crear cotización' }).click();
    const convert = page.getByRole('dialog', { name: 'Crear cotización desde una propuesta' });
    await expect(convert).toBeVisible();
    await convert.getByRole('button', { name: 'Crear borrador' }).click();
    await expect(convert).toBeHidden();
    await expect.poll(async () => page.evaluate(() => JSON.parse(window.localStorage.getItem('solarsim-pro-storage') ?? '{}').state?.quotations?.length ?? 0), { timeout: 20_000 }).toBeGreaterThan(0);

    // PDF: se exporta.
    await openProposal(page, PROPOSAL_NAME);
    await page.locator('.summary-actions').getByRole('button', { name: 'Ver documento' }).click();
    await expect(page.locator('.pdf-page').first()).toBeVisible({ timeout: 30_000 });
    let exportButton = page.getByRole('button', { name: 'Descargar Propuesta PDF' });
    if (await isMobileShell(page)) {
      await page.getByRole('button', { name: 'Secciones, diseño y exportación' }).click();
      exportButton = page.getByRole('dialog', { name: 'Secciones, diseño y exportación' }).getByRole('button', { name: 'Exportar' });
    }
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), exportButton.click()]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/);
    if (await isMobileShell(page)) await page.keyboard.press('Escape');

    // Simulador: el dock en solo lectura, con el candado junto a «Parámetros».
    await openSimulator(page);
    await expect(page.locator('[data-dock-readonly]').first()).toHaveAttribute('disabled', '');
    await expect(page.locator('#pd-cli-name')).toBeDisabled();
    await expect(page.locator('[data-simulator-root] [data-proposal-lock]').first()).toBeVisible();
    await shot(page, `${prefix(testInfo)}-simulador-bloqueado-editor.png`);
    // Lo comercial subió; los equipos (contenido) no cambiaron.
    expect(historyContentEqual(backend.projects.get(PROPOSAL_ID)!.specs, JSON.parse(specsBefore))).toBe(true);
    expect(backend.projects.get(PROPOSAL_ID)!.lock).toEqual(LOCK);

    // Un ADMIN la desbloquea: tras la siguiente descarga, el dock vuelve a editar.
    backend.setProjectLock(PROPOSAL_ID, null);
    await page.reload();
    await waitForSplash(page);
    await openProposal(page, PROPOSAL_NAME);
    await expect(summaryLock(page)).toHaveCount(0, { timeout: 20_000 });
    await openSimulator(page);
    await expect(page.locator('[data-dock-readonly]')).toHaveCount(0);
    await expect(page.locator('#pd-cli-name')).toBeEnabled();
    expectSyntheticNetworkOnly(backend);
  });

  test('conflicto proposal_locked: solo la versión de la nube o una copia sin bloqueo', async ({ page }, testInfo) => {
    const backend = await installMockBackend(page);
    await seedStorage(page);
    await openApp(page, ACCOUNTS.EDITOR);
    await openProposal(page, PROPOSAL_NAME);
    await openSimulator(page);
    // Otro ADMIN la bloquea sin que este equipo se entere todavía.
    backend.setProjectLock(PROPOSAL_ID, LOCK, { silent: true });
    const address = page.locator('#pd-cli-address');
    if (!(await address.isVisible())) await page.getByRole('button', { name: /Proyecto y cliente/ }).first().click();
    await address.fill('Calle Sintética 9, Santo Domingo');
    await address.blur();

    const dialog = page.getByRole('dialog', { name: 'Resolver conflicto' });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog).toContainText('Un administrador bloqueó esta propuesta');
    await expect(dialog.getByRole('radio')).toHaveCount(2);
    await expect(dialog.getByText('Enviar mis cambios')).toHaveCount(0);
    await shot(page, `${prefix(testInfo)}-conflicto-bloqueada.png`);

    await dialog.getByRole('radio', { name: /^Guardar una copia/ }).check();
    await dialog.getByRole('button', { name: 'Guardar una copia' }).click();
    await expect(dialog).toBeHidden();
    // La original sigue bloqueada y sin el cambio; la copia, sin bloqueo, lo lleva a la nube.
    await expect.poll(() => [...backend.projects.values()].some((p) => p.id !== PROPOSAL_ID && p.client.address === 'Calle Sintética 9, Santo Domingo' && !p.lock), { timeout: 30_000 }).toBe(true);
    expect(backend.projects.get(PROPOSAL_ID)!.client.address).not.toBe('Calle Sintética 9, Santo Domingo');
    expect(backend.projects.get(PROPOSAL_ID)!.lock).toEqual(LOCK);
    expectSyntheticNetworkOnly(backend);
  });
});
