/**
 * Puerta de acceso y primera configuración por pasos en Chromium real (PC 1440 y móvil 390, claro y oscuro):
 * - inicio de sesión sin registro público;
 * - pasos en orden con el avance de las propuestas («Propuestas 41 de 68»);
 * - un paso que falla se muestra en su fila con el error y «Reintentar» sigue desde ese paso sin repetir lo descargado.
 * Todo con el backend sintético; las capturas van a `E2E_SCREENSHOT_DIR`.
 */
import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { ACCOUNTS, API_ORIGIN, STORAGE_KEY, syntheticProposals } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, expectSyntheticNetworkOnly, gate, isMobileProject, seedStorage, shot } from './helpers/app';
import type { ProjectSimulation } from '../src/types';

/** 66 propuestas más (68 en total) con su logo como referencia `asset:sha256:`: el avance se ve propuesta a propuesta. */
async function manyProposals() {
  const [base] = await syntheticProposals();
  const assets = new Map<string, string>();
  const projects = Array.from({ length: 66 }, (_, index) => {
    const content = `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" data-n="${index}"/>`).toString('base64')}`;
    const hash = createHash('sha256').update(content).digest('hex');
    assets.set(hash, content);
    const id = `prop-e2e-extra-${index}`;
    return { ...structuredClone(base), id, client: { ...base.client, name: `Cliente sintético ${index + 3}`, projectId: `E2E-${index + 3}` }, customization: { ...(base.customization ?? {}), attachedPdfs: [], headerLogoBase64: `asset:sha256:${hash}` } } as ProjectSimulation;
  });
  return { projects, assets };
}

for (const theme of ['light', 'dark'] as const) {
  test(`primera configuración: pasos, error por paso y reintentar (${theme})`, async ({ page }, testInfo) => {
    const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
    const { projects, assets } = await manyProposals();
    const backend = await installMockBackend(page, { extraProjects: projects });
    // Cada logo tarda un poco: el avance de propuestas se ve en pantalla.
    await page.route(`${API_ORIGIN}/api/document-assets/*`, async (route) => {
      const hash = new URL(route.request().url()).pathname.split('/').pop()!;
      await new Promise((resolve) => setTimeout(resolve, 45));
      const content = assets.get(hash);
      await route.fulfill({ status: content ? 200 : 404, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(content ? { success: true, content } : { error: 'Activo no encontrado' }) });
    });
    // El catálogo falla la primera vez.
    let equipmentCalls = 0;
    await page.route(`${API_ORIGIN}/api/equipment`, async (route) => {
      if (route.request().method() === 'GET' && ++equipmentCalls === 1)
        return route.fulfill({ status: 500, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ success: false, error: 'El servidor no respondió a tiempo.' }) });
      return route.fallback();
    });
    await seedStorage(page, { theme });
    await page.goto('/');

    await expect(gate(page)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Inicia sesión con tu cuenta de Electsun' })).toBeVisible();
    await expect(gate(page).getByRole('button', { name: /crear|registr/i })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await page.getByLabel('Correo').fill(ACCOUNTS.ADMIN.email);
    await shot(page, `w2-acceso-login-${device}-${theme}.png`);

    await page.getByLabel('Contraseña', { exact: true }).fill(ACCOUNTS.ADMIN.password);
    if (isMobileProject(testInfo)) {
      // Zonas táctiles del móvil: 48 px «Entrar», 44 px los campos (DESIGN.md, «Shell web móvil»).
      expect((await page.getByRole('button', { name: 'Entrar' }).boundingBox())!.height).toBeGreaterThanOrEqual(48);
      expect((await page.getByLabel('Correo').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByRole('heading', { name: 'Preparando SolarSim' })).toBeVisible();
    // Al cambiar de pantalla el foco va al título; el avance se anuncia con cortesía.
    await expect(page.getByRole('heading', { name: 'Preparando SolarSim' })).toBeFocused();
    await expect(gate(page).locator('[aria-live="polite"]')).toHaveCount(1);
    const bar = page.getByRole('progressbar', { name: 'Propuestas descargadas' });
    await expect(bar).toHaveAttribute('aria-valuemax', '68');
    await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow').catch(() => '0'))).toBeGreaterThanOrEqual(30);
    await expect(gate(page).locator('[data-step="projects"]').getByText(/\d+ de 68/)).toBeVisible();
    await shot(page, `w2-acceso-pasos-${device}-${theme}.png`);

    // Error en su paso, con lo descargado conservado.
    await expect(page.getByRole('heading', { name: 'No se pudo terminar la configuración' })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'No se pudo terminar la configuración' })).toBeFocused();
    const alert = gate(page).getByRole('alert');
    await expect(alert).toContainText('No se pudo descargar: catálogo de equipos');
    await expect(alert).toContainText('El servidor no respondió a tiempo.');
    await expect(alert).toContainText('al reintentar sigue desde Catálogo de equipos');
    await expect(gate(page).locator('[data-step="projects"]')).toContainText('Propuestas (68)');
    await expect(gate(page).locator('[data-step="catalog"]')).toHaveAttribute('data-status', 'error');
    for (const step of ['folders', 'clients', 'quotations', 'quotationLibrary']) await expect(gate(page).locator(`[data-step="${step}"]`)).toHaveAttribute('data-status', 'done');
    await expectNoHorizontalOverflow(page);
    await shot(page, `w2-acceso-error-${device}-${theme}.png`);

    // Reintentar sigue desde el catálogo: no vuelve a descargar cuenta ni propuestas.
    const pullsBefore = backend.api.filter((r) => r.path === '/api/sync/pull').length;
    const meBefore = backend.api.filter((r) => r.path === '/api/auth/me').length;
    await page.getByRole('button', { name: 'Reintentar' }).click();
    await expect(gate(page)).toBeHidden({ timeout: 20_000 });
    // Después solo hay descargas incrementales (la sincronización de la app), nunca otra completa.
    const laterPulls = backend.api.filter((r) => r.path === '/api/sync/pull').slice(pullsBefore);
    expect(laterPulls.every((r) => (r.body as { lastSyncTimestamp?: string } | undefined)?.lastSyncTimestamp !== '1970-01-01T00:00:00.000Z'), 'propuestas no se repiten en el reintento').toBe(true);
    expect(backend.api.filter((r) => r.path === '/api/auth/me').length, 'la cuenta no se vuelve a verificar al reintentar').toBe(meBefore);
    expect(equipmentCalls).toBeGreaterThanOrEqual(2);
    // Lo completo queda en disco: recargar abre la app directamente.
    await page.reload();
    await expect(page.locator('[data-shell]')).toBeVisible();
    await expect(gate(page)).toHaveCount(0);
    expectSyntheticNetworkOnly(backend);
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`propuestas guardadas sin cuenta: exportar copia .json desde la puerta (${theme})`, async ({ page }, testInfo) => {
    const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
    const backend = await installMockBackend(page);
    const [first, second] = await syntheticProposals();
    // Instalación anterior sin sesión: dos propuestas en el espacio local, sin organización.
    const local = [first, second].map((project, index) => ({ ...structuredClone(project), id: `local-sin-cuenta-${index + 1}`, organizationId: undefined, syncServerUrl: undefined, syncStatus: 'local' }));
    const state = { sidebarTheme: theme, activeView: 'dashboard', workspaceScope: 'local', organizationWorkspaces: {}, projects: local, activeProjectId: local[0].id, clients: [] };
    await page.addInitScript(([key, value]) => { if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value); }, [STORAGE_KEY, JSON.stringify({ state, version: 0 })] as const);
    await page.goto('/');

    await expect(gate(page)).toBeVisible();
    const notice = gate(page).getByTestId('local-backup');
    await expect(notice).toContainText('Tienes 2 propuestas guardadas en este equipo sin cuenta');
    await expectNoHorizontalOverflow(page);
    await shot(page, `w2-acceso-login-local-${device}-${theme}.png`);
    const download = page.waitForEvent('download');
    await notice.getByRole('button', { name: 'Exportar copia (.json)' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^SolarSim_Pro_Propuestas_sin_cuenta_\d{4}-\d{2}-\d{2}\.json$/);
    const payload = JSON.parse(await readFile((await file.path())!, 'utf8')) as { type: string; projects: Array<{ id: string; organizationId?: string }> };
    expect(payload.type).toBe('projects_backup');
    expect(payload.projects.map((p) => p.id)).toEqual(['local-sin-cuenta-1', 'local-sin-cuenta-2']);
    expect(payload.projects.every((p) => !p.organizationId)).toBe(true);
    // No se borran ni se asignan: siguen en el espacio local.
    const stored = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? '{}'), STORAGE_KEY);
    expect((stored.state?.projects ?? []).map((p: { id: string }) => p.id)).toEqual(['local-sin-cuenta-1', 'local-sin-cuenta-2']);
    expectSyntheticNetworkOnly(backend);
  });
}
