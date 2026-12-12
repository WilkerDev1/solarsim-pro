/** Navegación de la suite E2E que funciona igual en el shell de escritorio y en el móvil. */
import { expect, type Page } from '@playwright/test';

export const shell = (page: Page) => page.locator('[data-shell]').first();
export const isMobileShell = async (page: Page) => (await shell(page).getAttribute('data-shell')) === 'mobile';

/** Lista de propuestas (escritorio: dock; móvil: cajón → Propuestas). */
export async function goToProposals(page: Page): Promise<void> {
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: /^Propuestas/ }).click();
  } else {
    await page.getByTitle('Catálogo de Proyectos (Home)').click();
  }
  await expect(page.getByRole('textbox', { name: 'Buscar propuestas' })).toBeVisible();
}

/** Abre una propuesta por su nombre desde la lista (queda activa, en su resumen). */
export async function openProposal(page: Page, name: string): Promise<void> {
  await goToProposals(page);
  await page.getByRole('button', { name, exact: true }).first().click();
  await expect(page.getByRole('heading', { name }).first()).toBeVisible();
}

/** Abre la conversación: escritorio, el panel flotante/acoplado; móvil, la superficie «Chat». */
export async function openAssistantPanel(page: Page): Promise<void> {
  if (await isMobileShell(page)) {
    // En el chat no hay botón «Chat»: ya se está en él.
    const chat = page.getByRole('button', { name: /^Chat con el asistente/ });
    if ((await page.locator('.mobile-topbar').getAttribute('data-surface')) !== 'chat') await chat.click();
  } else {
    const fab = page.getByRole('button', { name: /^Abrir asistente de IA/ });
    if (await fab.isVisible().catch(() => false)) await fab.click();
  }
  await expect(page.locator('.chat-composer-box textarea').last()).toBeVisible();
}

/** «Empresa» (marca y cuentas), desde la barra lateral o el menú móvil. */
export async function openCompany(page: Page): Promise<void> {
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: /^Empresa/ }).click();
  } else await page.getByTitle('Empresa y cuentas').click();
}
