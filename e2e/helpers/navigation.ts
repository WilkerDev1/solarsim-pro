/** Navegación de la suite E2E que funciona igual en el shell de escritorio y en el móvil. */
import { expect, type Locator, type Page } from '@playwright/test';
import { shot } from './app';

export const shell = (page: Page) => page.locator('[data-shell]').first();
export const isMobileShell = async (page: Page) => (await shell(page).getAttribute('data-shell')) === 'mobile';

/** Móvil: abre el cajón «Navegación» y toca la entrada `label`. */
export async function viaDrawer(page: Page, label: RegExp | string): Promise<void> {
  await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
  const drawer = page.getByRole('dialog', { name: 'Navegación' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: label }).first().click();
}

/** Ajustes en una sección: móvil, cajón → cuenta → `data-section`; escritorio, lo que haga `desktop`. */
export async function openSettingsSection(page: Page, account: { name: string }, section: string, desktop: () => Promise<unknown>): Promise<Locator> {
  if (await isMobileShell(page)) {
    await viaDrawer(page, new RegExp(account.name));
    await page.locator(`[data-settings-shell="mobile"] button[data-section="${section}"]`).click();
  } else await desktop();
  return page.locator('[data-settings-shell]');
}

/** Cierra Ajustes con Escape (el móvil necesita uno por nivel). */
export async function closeSettings(page: Page): Promise<void> {
  for (let i = 0; i < 3 && (await page.locator('[data-settings-shell]').count()); i++) await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-shell]')).toHaveCount(0);
}

/** Captura de la página de «Empresa» entera: la ventana crece hasta el alto del contenido y vuelve a su tamaño. */
export async function fullShot(page: Page, name: string): Promise<void> {
  const size = page.viewportSize()!;
  const extra = await page.locator('.company-center main').evaluate((main) => main.scrollHeight - main.clientHeight);
  await page.setViewportSize({ width: size.width, height: size.height + extra });
  await shot(page, name);
  await page.setViewportSize(size);
}

/** Lista de propuestas (escritorio: dock; móvil: cajón → Propuestas). */
export async function goToProposals(page: Page): Promise<void> {
  if (await isMobileShell(page)) await viaDrawer(page, /^Propuestas/);
  else await page.getByTitle('Catálogo de Proyectos (Home)').click();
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
  if (await isMobileShell(page)) await viaDrawer(page, /^Empresa/);
  else await page.getByTitle('Empresa y cuentas').click();
}
