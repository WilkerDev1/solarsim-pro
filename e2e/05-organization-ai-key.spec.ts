/**
 * Clave de IA de la organización (ADR 0014), en los dos shells:
 * - una EDITORA entra en un dispositivo nuevo y usa el asistente sin escribir ninguna clave, y la clave no aparece en el
 *   almacenamiento, en ninguna respuesta de red ni en el DOM;
 * - una ADMIN adopta la clave de su dispositivo para la organización, la ve, la oculta, la sustituye y la quita.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { ACCOUNTS, SYNTHETIC_GEMINI_KEY, type SyntheticAccount } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, expectSyntheticNetworkOnly, isMobileProject, openApp, seedStorage, sendChat, shot } from './helpers/app';
import { isMobileShell, openAssistantPanel } from './helpers/navigation';

const ORG_KEY = 'clave-sintetica-de-la-organizacion-7K2Q';

async function openAiSettings(page: Page, account: SyntheticAccount): Promise<Locator> {
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: new RegExp(account.name) }).click();
    await page.locator('[data-settings-shell="mobile"]').locator('button[data-section="integraciones"]').click();
  } else {
    await page.getByTitle('Configuración del Sistema').or(page.getByRole('button', { name: /Ajustes|Configuración/ })).first().click();
    await page.locator('[data-settings-shell="desktop"]').getByRole('button', { name: 'IA e integraciones' }).click();
  }
  const section = page.locator('#sec-integraciones');
  await expect(section).toBeVisible();
  return section;
}

/** Todo lo que guarda el navegador: localStorage, sessionStorage, IndexedDB y cookies. */
const browserStorage = (page: Page) => page.evaluate(async () => {
  const parts = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), document.cookie];
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open(name!); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    for (const storeName of db.objectStoreNames)
      parts.push(JSON.stringify(await new Promise((resolve, reject) => { const r = db.transaction(storeName).objectStore(storeName).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); })));
    db.close();
  }
  return parts.join('\n');
});

test('editora en un dispositivo nuevo: usa el asistente sin clave y la clave no llega al navegador', async ({ page }, testInfo) => {
  if (isMobileProject(testInfo)) await page.setViewportSize({ width: 393, height: 852 });
  const responses: Promise<string>[] = [];
  const requests: string[] = [];
  page.on('request', (r) => requests.push(`${r.url()}\n${JSON.stringify(r.headers())}\n${r.postData() ?? ''}`));
  page.on('response', (r) => { if (!r.url().startsWith('http://127.0.0.1')) responses.push(r.text().then((body) => `${r.url()}\n${JSON.stringify(r.headers())}\n${body}`, () => '')); });
  const backend = await installMockBackend(page, { organizationAiKey: ORG_KEY, gemini: () => [{ text: 'Respuesta sin escribir ninguna clave.' }] });
  await seedStorage(page, { geminiKey: false });
  await openApp(page, ACCOUNTS.EDITOR);

  await openAssistantPanel(page);
  await expect(page.getByText('Configura Gemini para conversar.')).toHaveCount(0);
  await sendChat(page, 'Hola, ¿qué puedes hacer?');
  await expect(page.getByText('Respuesta sin escribir ninguna clave.')).toBeVisible();
  expect(backend.api.some((r) => r.path.startsWith('/api/ai/gemini/') && r.path.endsWith(':streamGenerateContent'))).toBe(true);
  expect(requests.filter((r) => r.includes('generativelanguage.googleapis.com')), 'nunca habla con Google directamente').toEqual([]);

  const section = await openAiSettings(page, ACCOUNTS.EDITOR);
  await expect(section.getByText('Tu organización proporciona la IA.')).toBeVisible();
  await expect(section.locator('[data-org-ai-key], [data-settings-key-input], input[type="password"]')).toHaveCount(0);
  await expect(section.getByText('Modelo Activo de Google Gemini')).toBeVisible();
  await expect(section.getByText('Conectado', { exact: true }).first()).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await shot(page, `org-ai-key-editor-${isMobileProject(testInfo) ? '393' : 'desktop'}.png`);

  const last4 = ORG_KEY.slice(-4);
  for (const [where, text] of [['almacenamiento', await browserStorage(page)], ['DOM', await page.content()], ['respuestas', (await Promise.all(responses)).join('\n')], ['peticiones', requests.join('\n')]] as const) {
    expect(text.length, where).toBeGreaterThan(0);
    expect(text.includes(ORG_KEY), `${where}: la clave`).toBe(false);
    expect(text.includes(last4), `${where}: ni sus últimos caracteres`).toBe(false);
  }
  expectSyntheticNetworkOnly(backend);
});

test('administradora: adopta la clave del dispositivo, la ve, la sustituye y la quita', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const suffix = mobile ? '393' : 'desktop';
  if (mobile) await page.setViewportSize({ width: 393, height: 852 });
  const backend = await installMockBackend(page, { gemini: () => [{ text: 'ok' }] });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.ADMIN);
  const section = await openAiSettings(page, ACCOUNTS.ADMIN);
  const panel = section.locator('[data-org-ai-key]');
  const value = panel.locator('[data-org-ai-key-value]');
  await expect(value).toHaveText('Sin configurar');
  await expect(section.getByLabel('Clave de este dispositivo')).toBeVisible();
  await shot(page, `org-ai-key-admin-unconfigured-${suffix}.png`);

  await panel.getByRole('button', { name: 'Usar la clave de este dispositivo para toda la organización' }).click();
  await expect(value).toHaveText(`••••••••${SYNTHETIC_GEMINI_KEY.slice(-4)}`);
  expect(backend.organizationAiKey).toEqual({ key: SYNTHETIC_GEMINI_KEY, version: 1 });
  await expect(section.locator('[data-settings-key-input]')).toHaveCount(0);

  await panel.getByRole('button', { name: 'Sustituir' }).click();
  await panel.getByLabel('Nueva clave de la organización').fill(ORG_KEY);
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(value).toHaveText('••••••••7K2Q');
  await expectNoHorizontalOverflow(page);
  await shot(page, `org-ai-key-admin-${suffix}.png`);

  await panel.getByRole('button', { name: 'Ver', exact: true }).click();
  await expect(value).toHaveText(ORG_KEY);
  await expectNoHorizontalOverflow(page);
  await shot(page, `org-ai-key-admin-revealed-${suffix}.png`);
  expect((await browserStorage(page)).includes(ORG_KEY), 'revelada, pero nunca guardada').toBe(false);
  await panel.getByRole('button', { name: 'Ocultar' }).click();
  expect((await page.content()).includes(ORG_KEY)).toBe(false);

  await panel.getByRole('button', { name: 'Quitar' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Quitar' }).click();
  await expect(value).toHaveText('Sin configurar');
  await expect(section.getByLabel('Clave de este dispositivo')).toHaveValue(SYNTHETIC_GEMINI_KEY);
  expect(backend.organizationAiKey).toEqual({ key: null, version: 3 });
  expectSyntheticNetworkOnly(backend);
});
