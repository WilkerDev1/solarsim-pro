/**
 * Defectos menores vistos en el ensayo de escritorio: avisos de propuesta incompleta legibles en el tema oscuro, el ⓘ del
 * Resumen con su icono y su texto, y el aviso de actualización con las notas de la versión ofrecida. Capturas en
 * `E2E_SCREENSHOT_DIR`.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { ACCOUNTS, PROPOSAL_ID, syntheticProposals } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, gate, isMobileProject, openApp, seedStorage, shot, waitForSplash } from './helpers/app';
import { openProposal } from './helpers/navigation';

const INCOMPLETE = 'Residencia Sin Consumo';

/** Contraste WCAG menor entre cada texto visible de `target` y el primer fondo opaco que tiene detrás. */
const worstContrast = (target: Locator) => target.evaluate((root) => {
  // El color se resuelve pintándolo: vale cualquier sintaxis que devuelva el navegador.
  const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!;
  const rgba = (color: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data]; };
  const luminance = ([r, g, b]: number[]) => [r, g, b].map((v) => v / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const background = (from: Element | null): number[] => {
    for (let node = from; node; node = node.parentElement) { const color = rgba(getComputedStyle(node).backgroundColor); if (color[3] === 255) return color; }
    return [255, 255, 255, 255];
  };
  const texts = [root, ...root.querySelectorAll('*')].filter((node) => !node.closest('[role="tooltip"]') && [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent!.trim()));
  return Math.min(...texts.map((node) => {
    const [high, low] = [luminance(rgba(getComputedStyle(node).color)), luminance(background(node))].sort((a, b) => b - a);
    return (high + 0.05) / (low + 0.05);
  }));
});

async function openIncomplete(page: Page, theme: 'light' | 'dark') {
  const [base] = await syntheticProposals();
  await installMockBackend(page, { extraProjects: [{ ...base, id: `${PROPOSAL_ID}-incompleta`, client: { ...base.client, name: INCOMPLETE }, customization: { ...base.customization, attachedPdfs: [] }, monthlyConsumption: Array(12).fill(0) }] });
  await seedStorage(page, { theme });
  await openApp(page, ACCOUNTS.EDITOR);
  await openProposal(page, INCOMPLETE);
}

for (const theme of ['light', 'dark'] as const) {
  const name = theme === 'dark' ? 'oscuro' : 'claro';

  test(`propuesta incompleta: se lee en el simulador y el ⓘ del Resumen dice qué falta (${theme})`, async ({ page }, testInfo) => {
    const suffix = `${isMobileProject(testInfo) ? '390' : '1440'}-${name}.png`;
    await openIncomplete(page, theme);

    // Resumen: el ⓘ conserva su icono (los botones de la página le ponían relleno y lo aplastaban) y abre con su texto.
    const summary = page.locator('.project-summary');
    if (!(await summary.isVisible())) await page.getByRole('button', { name: 'Resumen', exact: true }).first().click();
    const notice = summary.locator('[data-proposal-incomplete]');
    const tip = notice.getByRole('button', { name: 'Qué falta' });
    await expect(tip).toBeVisible();
    const icon = (await tip.locator('svg').boundingBox())!;
    expect(Math.min(icon.width, icon.height), 'tamaño del icono ⓘ').toBeGreaterThanOrEqual(13);
    expect((await tip.boundingBox())!.height).toBeLessThanOrEqual(22);
    if (isMobileProject(testInfo)) await tip.click(); else await tip.hover();
    await expect(page.getByRole('tooltip').filter({ visible: true })).toContainText('Falta el consumo');
    await shot(page, `resumen-infotip-${suffix}`);
    await page.keyboard.press('Escape');
    expect(await worstContrast(summary.locator('[data-results-pending]').first()), 'Resumen').toBeGreaterThanOrEqual(4.5);

    await page.getByRole('button', { name: 'Simulador', exact: true }).first().click();
    if (isMobileProject(testInfo)) await page.locator('#sim-m-tab-energia').click();
    const pending = page.locator('[data-simulator-root] [data-results-pending]');
    await expect(pending).toContainText('Resultados pendientes');
    expect(await worstContrast(pending), '«Resultados pendientes»').toBeGreaterThanOrEqual(4.5);
    expect(await worstContrast(page.locator('[data-simulator-root] [data-proposal-incomplete]')), '«Propuesta incompleta»').toBeGreaterThanOrEqual(4.5);
    await shot(page, `simulador-resultados-pendientes-${suffix}`);
    await expectNoHorizontalOverflow(page);
  });

  for (const notes of ['## Inicio de sesión\n\n- **Iniciar sesión es obligatorio** la primera vez.', null]) {
    test(`aviso de actualización ${notes ? 'con las notas de la versión' : 'sin notas'} (${theme})`, async ({ page }, testInfo) => {
      test.skip(isMobileProject(testInfo), 'solo escritorio');
      await installMockBackend(page);
      await seedStorage(page, { theme });
      // Puente de escritorio mínimo: solo lo que usan la puerta y la ventana de actualización.
      await page.addInitScript((releaseNotes) => {
        let notify: (info: unknown) => void = () => undefined;
        (window as unknown as { electronAPI: unknown }).electronAPI = {
          getAppVersion: async () => '2.18.0',
          getPlatformInfo: async () => ({ platform: 'win32', isAppImage: false, isArchLinux: false, isDebian: false }),
          onUpdateStatus: (callback: typeof notify) => { notify = callback; return () => undefined; },
          checkForUpdates: async () => { notify({ state: 'available', version: '2.19.0', releaseNotes }); return { success: true }; },
        };
      }, notes);
      await page.goto('/');
      await waitForSplash(page);
      await expect(gate(page)).toBeVisible();
      await page.getByRole('contentinfo').getByRole('button').click();
      await expect(page.getByRole('heading', { name: '¡Nueva versión disponible: v2.19.0!' })).toBeVisible();
      await expect(page.getByText(/BESS/)).toHaveCount(0);
      await expect(page.getByText('Hay una versión nueva de SolarSim Pro.')).toHaveCount(notes ? 0 : 1);
      await expect(page.locator('[data-release-notes]')).toHaveCount(notes ? 1 : 0);
      if (notes) await expect(page.locator('[data-release-notes]')).toContainText('Iniciar sesión es obligatorio');
      await shot(page, `actualizacion-${notes ? 'con-notas' : 'sin-notas'}-1440-${name}.png`);
    });
  }
}
