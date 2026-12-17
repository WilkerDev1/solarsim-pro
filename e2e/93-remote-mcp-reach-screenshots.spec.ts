/**
 * Capturas de revisión del panel «Acceso remoto (MCP)» con los permisos por módulo (ADR 0016, fase P6): el alcance `write`
 * solo con Editar en algún módulo y la línea «Este acceso alcanzará…». Bundle real, backend SINTÉTICO. No es una prueba de
 * regresión: solo corre con `E2E_MCP_SHOTS=1` y escribe PNG en `E2E_SCREENSHOT_DIR`.
 */
import { expect, test, type Page } from '@playwright/test';
import { API_ORIGIN, ACCOUNTS, type SyntheticAccount } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { isMobileProject, openApp, seedStorage, shot } from './helpers/app';
import { openSettingsSection } from './helpers/navigation';

test.skip(!process.env.E2E_MCP_SHOTS, 'Capturas de revisión: E2E_MCP_SHOTS=1');

const MCP_URL = 'https://mcp.e2e-solarsim.invalid/mcp';

async function remoteMcp(page: Page, account: SyntheticAccount): Promise<void> {
  await installMockBackend(page);
  const reply = (body: object) => ({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ success: true, ...body }) });
  await page.route(`${API_ORIGIN}/api/agent-access/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/status')) return route.fulfill(reply({ enabled: true, oauthEnabled: true, mcpUrl: MCP_URL }));
    if (path.endsWith('/grants')) return route.fulfill(reply({ grants: [] }));
    return route.fulfill(reply({ activity: [] }));
  });
  await seedStorage(page);
  await openApp(page, account);
  await openSettingsSection(page, account, 'agentes', async () => {
    await page.getByTitle('Configuración del Sistema').or(page.getByRole('button', { name: /Ajustes|Configuración/ })).first().click();
    await page.locator('[data-settings-shell="desktop"]').getByRole('button', { name: 'Agentes e IA' }).click();
  });
  const reach = page.locator('[data-token-reach]');
  await expect(reach).toBeVisible();
  await reach.scrollIntoViewIfNeeded();
}

test('acceso remoto: alcance por módulos de la cuenta', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const tag = isMobileProject(testInfo) ? 'movil' : 'escritorio';
  await remoteMcp(page, ACCOUNTS.EDITOR);
  await expect(page.locator('[data-token-reach]')).toContainText('Propuestas: Ver');
  await shot(page, `mcp-remoto-${tag}-01-editor-lectura.png`);
  await page.locator('select').filter({ has: page.locator('option[value="write"]') }).selectOption('write');
  await expect(page.locator('[data-token-reach]')).toContainText('Propuestas: Editar');
  await shot(page, `mcp-remoto-${tag}-02-editor-escritura.png`);
});

test('acceso remoto: un lector no puede emitir escritura', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const tag = isMobileProject(testInfo) ? 'movil' : 'escritorio';
  await remoteMcp(page, ACCOUNTS.LECTOR);
  await expect(page.locator('option[value="write"]')).toHaveCount(0);
  await shot(page, `mcp-remoto-${tag}-03-lector.png`);
});
