/**
 * Ajuste «Anexar archivos sin pedir confirmación» (Ajustes → Agentes e IA), en los dos shells:
 * - apagado (de fábrica), pedir anexar un archivo del chat deja la tarjeta de confirmación de siempre;
 * - encendido, la misma petición lo anexa al momento: tarjeta «Aplicado» con archivo y destino y Deshacer, que lo quita;
 * - el ajuste queda guardado en este equipo (sobrevive a recargar).
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, PROPOSAL_ID, PROPOSAL_NAME, STORAGE_KEY, syntheticPriceList } from './helpers/fixtures';
import { installMockBackend, lastUserText, trailingToolResponses, type GeminiScript } from './helpers/mockBackend';
import { expectSyntheticNetworkOnly, openApp, seedStorage, sendChat, shot } from './helpers/app';
import { isMobileShell, openAssistantPanel, openProposal } from './helpers/navigation';

const FILE_NAME = 'factura-sintetica.pdf';
const SWITCH = '#agent-attach-without-confirm';

async function openAgentSettings(page: Page): Promise<void> {
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: new RegExp(ACCOUNTS.EDITOR.name) }).click();
    await page.locator('[data-settings-shell="mobile"]').locator('button[data-section="agentes"]').click();
  } else {
    await page.getByTitle('Configuración del Sistema').or(page.getByRole('button', { name: /Ajustes|Configuración/ })).first().click();
    await page.locator('[data-settings-shell="desktop"]').getByRole('button', { name: 'Agentes e IA' }).click();
  }
  await expect(page.locator(SWITCH)).toBeVisible();
}

async function closeSettings(page: Page): Promise<void> {
  for (let i = 0; i < 3 && (await page.locator('[data-settings-shell]').count()); i++) await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-shell]')).toHaveCount(0);
}

const storedPolicy = (page: Page) =>
  page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? '{}')?.state?.agentPolicy?.appAssistantAttachWithoutConfirm, STORAGE_KEY);

test('anexar un archivo del chat: con confirmación de fábrica y al momento con el ajuste encendido', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const statuses: string[] = [];
  const script: GeminiScript = (call) => {
    const attached = trailingToolResponses(call.body).find((r) => r.name === 'attach_file_to_proposal');
    if (attached) {
      const status = String(attached.response.status);
      statuses.push(status);
      return [{ text: status === 'applied' ? 'Anexé el archivo al PDF entregable.' : 'Confirma en la tarjeta para anexarlo.' }];
    }
    const text = lastUserText(call.body);
    if (/anexa/i.test(text)) {
      const fileId = /\(id ([^,\s)]+)/.exec(text)?.[1] ?? 'file-1';
      return [{ functionCall: { name: 'attach_file_to_proposal', args: { proposalId: PROPOSAL_ID, fileId, title: 'Factura del cliente' } } }];
    }
    return [{ text: 'De acuerdo.' }];
  };
  const backend = await installMockBackend(page, { gemini: script });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await openProposal(page, PROPOSAL_NAME);
  await openAssistantPanel(page);

  // ── Apagado (de fábrica): la tarjeta de confirmación de siempre ────────────────────────────────────────────────────────
  const pdf = Buffer.from(await syntheticPriceList());
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Adjuntar archivos' }).last().click()]);
  await chooser.setFiles({ name: FILE_NAME, mimeType: 'application/pdf', buffer: pdf });
  await expect(page.getByRole('button', { name: `Quitar ${FILE_NAME}` })).toBeVisible();
  await sendChat(page, 'Anexa este archivo al PDF de la propuesta');
  const pending = page.locator('[data-change-card="pending_confirmation"]').last();
  await expect(pending).toBeVisible({ timeout: 60_000 });
  await expect(pending).toContainText(FILE_NAME);
  await expect(pending).toContainText('PDF entregable');
  await pending.getByRole('button', { name: 'Rechazar' }).click();
  await expect(page.locator('[data-change-card="pending_confirmation"]')).toHaveCount(0);
  expect(statuses).toEqual(['pending_confirmation']);

  // ── El ajuste, en Ajustes → Agentes e IA ───────────────────────────────────────────────────────────────────────────────
  await openAgentSettings(page);
  const toggle = page.locator(SWITCH);
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText('Anexar archivos sin pedir confirmación')).toBeVisible();
  await shot(page, `ajuste-anexar-apagado-${testInfo.project.name}.png`);
  await toggle.check();
  await expect(toggle).toBeChecked();
  await expect.poll(() => storedPolicy(page)).toBe(true);
  const help = page.getByRole('button', { name: 'Qué cambia al anexar sin confirmación' });
  // Escritorio: el ⓘ se abre con foco o puntero; móvil (táctil): con un toque.
  if (await isMobileShell(page)) await help.click();
  else await help.focus();
  await expect(page.getByRole('tooltip')).toContainText('lo hará de inmediato. Puedes deshacerlo desde la tarjeta del cambio.');
  await page.waitForTimeout(250);
  await shotWithFocus(page, `ajuste-anexar-encendido-ayuda-${testInfo.project.name}.png`);
  await closeSettings(page);

  // ── Encendido: se anexa al momento, con Deshacer ───────────────────────────────────────────────────────────────────────
  await openAssistantPanel(page);
  await sendChat(page, 'Ahora sí: anexa la factura al PDF de la propuesta');
  const applied = page.locator('[data-change-card="applied"]').last();
  await expect(applied).toBeVisible({ timeout: 60_000 });
  await expect(applied).toContainText(FILE_NAME);
  await expect(applied).toContainText('PDF entregable');
  await expect(page.locator('[data-change-card="pending_confirmation"]')).toHaveCount(0);
  await expect(page.getByText('Anexé el archivo al PDF entregable.')).toBeVisible();
  expect(statuses).toEqual(['pending_confirmation', 'applied']);
  await applied.scrollIntoViewIfNeeded();
  await shot(page, `anexo-aplicado-${testInfo.project.name}.png`);
  await applied.getByRole('button', { name: 'Deshacer' }).click();
  await expect(page.locator('[data-change-card="undone"]').last()).toBeVisible();

  // ── Se guarda en este equipo ───────────────────────────────────────────────────────────────────────────────────────────
  await page.reload();
  await expect.poll(() => storedPolicy(page)).toBe(true);
  expectSyntheticNetworkOnly(backend);
});

/** Como `shot`, pero sin quitar el foco: el tooltip del ⓘ sigue abierto en la captura. */
async function shotWithFocus(page: Page, name: string): Promise<void> {
  const { SCREENSHOT_DIR } = await import('./helpers/app');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}`, animations: 'disabled', caret: 'hide' });
}
