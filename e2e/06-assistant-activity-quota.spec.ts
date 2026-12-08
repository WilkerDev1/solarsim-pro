/**
 * Navegador casi lleno por el registro del asistente de la 2.17.0 (cada cambio repetía los logos): con la cuota real de
 * Chromium, abrir la versión nueva recupera el espacio y lo siguiente que hace el asistente queda guardado, sin aviso.
 */
import { expect, test } from '@playwright/test';
import { ACCOUNTS, PROPOSAL_ID, STORAGE_KEY } from './helpers/fixtures';
import { installMockBackend, trailingToolResponses } from './helpers/mockBackend';
import { expectSyntheticNetworkOnly, openApp, seedStorage, sendChat, waitForSplash } from './helpers/app';
import { openAssistantPanel } from './helpers/navigation';

test('el registro del asistente guardado por la 2.17.0 se compacta y deja de llenar el navegador', async ({ page }) => {
  const backend = await installMockBackend(page, {
    gemini: ({ body }) => trailingToolResponses(body).length
      ? [{ text: 'Listo, nombre cambiado.' }]
      : [{ functionCall: { name: 'edit_proposal', args: { proposalId: PROPOSAL_ID, ops: [{ op: 'set', path: 'client.name', valueJson: '"Clínica tras compactar"' }] } } }],
  });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await expect.poll(() => page.evaluate(([key, id]) => (localStorage.getItem(key) ?? '').includes(id), [STORAGE_KEY, PROPOSAL_ID])).toBe(true);

  // Como lo dejaba la 2.17.0: dos copias de la personalización, con su logo, por cambio; hasta que el navegador dice basta.
  // Se escribe al descargar la página, después del último guardado de la app.
  await page.evaluate(([key, id]) => {
    addEventListener('pagehide', () => {
      const saved = JSON.parse(localStorage.getItem(key)!);
      const project = saved.state.projects.find((p: { id: string }) => p.id === id);
      const bytes = Array.from({ length: 150_000 }, (_, i) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef'[(i * i + (i >> 3)) % 32]).join('');
      const customization = { ...project.customization, coverLogoBase64: `data:image/png;base64,${bytes}` };
      saved.state.agentActivity = [];
      for (let i = 0; i < 300; i++) {
        saved.state.agentActivity.push({
          id: `previa-${i}`, at: '2026-12-07T00:00:00.000Z', source: 'app-assistant', tool: 'edit_proposal', kind: 'draft', targetType: 'project', targetId: id,
          title: 'Cambio previo', changes: [], status: 'applied', undo: { before: { customization }, fields: ['customization'], afterFingerprint: JSON.stringify({ customization }) },
        });
        try { localStorage.setItem(key, JSON.stringify(saved)); } catch { sessionStorage.setItem('qa-llenas', String(i)); break; }
      }
      sessionStorage.setItem('qa-tamano', String(localStorage.getItem(key)!.length));
    });
  }, [STORAGE_KEY, PROPOSAL_ID]);
  await page.reload();
  await waitForSplash(page);
  const before = await page.evaluate(() => ({ entries: Number(sessionStorage.getItem('qa-llenas')), size: Number(sessionStorage.getItem('qa-tamano')) }));
  expect(before.entries, 'la cuota real se llenó con pocos cambios').toBeGreaterThan(5);
  expect(before.entries).toBeLessThan(25);
  expect(before.size).toBeGreaterThan(4_000_000);

  // Tras recargar, el botón del asistente (escritorio) o la barra superior (móvil) se montan después del arranque.
  await expect(page.getByRole('button', { name: /^Abrir asistente de IA/ }).or(page.locator('.mobile-topbar')).first()).toBeVisible();
  await openAssistantPanel(page);
  await sendChat(page, 'Cambia el nombre del cliente a Clínica tras compactar');
  await expect(page.getByText('Listo, nombre cambiado.')).toBeVisible();
  const saved = () => page.evaluate((key) => {
    const raw = localStorage.getItem(key)!;
    const { state } = JSON.parse(raw);
    return { size: raw.length, activity: state.agentActivity.length as number, names: state.projects.map((p: { client: { name: string } }) => p.client.name) as string[] };
  }, STORAGE_KEY);
  await expect.poll(async () => (await saved()).names).toContain('Clínica tras compactar');
  await expect.poll(async () => (await saved()).size).toBeLessThan(1_000_000);
  expect((await saved()).activity, 'conserva las entradas previas y suma la nueva').toBe(before.entries + 1);
  await expect(page.getByText('No se pudo guardar en este equipo')).toHaveCount(0);
  expectSyntheticNetworkOnly(backend);
});
