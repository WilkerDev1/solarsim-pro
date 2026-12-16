/**
 * Capturas de revisión del historial de cambios de una propuesta (bundle real, backend SINTÉTICO). No es una prueba de
 * regresión: solo corre con `E2E_HISTORY_SHOTS=1` y escribe PNG en `E2E_SCREENSHOT_DIR`.
 */
import { expect, test } from '@playwright/test';
import { API_ORIGIN, ACCOUNTS, PROPOSAL_ID } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { isMobileProject, openApp, seedStorage, shot } from './helpers/app';
import { openProposal } from './helpers/navigation';
import type { ProjectHistoryEntry } from '../shared/projectHistory';

test.skip(!process.env.E2E_HISTORY_SHOTS, 'Capturas de revisión: E2E_HISTORY_SHOTS=1');

const CLIENT = 'Hotel Playa Dorada';
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const carlos = { authorId: ACCOUNTS.EDITOR.id, authorName: 'Carlos Méndez' };
const ana = { authorId: ACCOUNTS.ADMIN.id, authorName: 'Ana Rodríguez' };
const entry = (e: Partial<ProjectHistoryEntry> & Pick<ProjectHistoryEntry, 'id' | 'version' | 'kind'>): ProjectHistoryEntry => ({
  projectId: PROPOSAL_ID, source: 'app', ...carlos, createdAt: e.updatedAt ?? minutesAgo(1), updatedAt: minutesAgo(1),
  changes: [], changeCount: e.changes?.length ?? 0, restorable: true, ...e,
});

const ENTRIES: ProjectHistoryEntry[] = [
  entry({
    id: 'h7', version: 7, kind: 'edited', updatedAt: minutesAgo(4),
    changes: [
      { path: 'specs.panels[0].unitPriceUSD', section: 'pricing', before: 92, after: 88 },
      { path: 'specs.saleMarginMultiplier', section: 'pricing', before: 1.35, after: 1.3 },
    ],
  }),
  entry({ id: 'h6', version: 6, kind: 'restored', ...ana, updatedAt: minutesAgo(70), restoredFrom: { entryId: 'h3', version: 3, at: minutesAgo(60 * 26) },
    changes: [{ path: 'specs.inverters[0].count', section: 'equipment', before: 2, after: 1 }, { path: 'specs.batteries[0]', section: 'equipment', before: { summary: '2 × Pylontech US5000' }, after: null, op: 'removed' }] }),
  entry({
    id: 'h5', version: 5, kind: 'edited', updatedAt: minutesAgo(60 * 3),
    changes: [
      { path: 'specs.inverters[0].count', section: 'equipment', before: 1, after: 2 },
      { path: 'specs.batteries[0]', section: 'equipment', before: null, after: { summary: '2 × Pylontech US5000' }, op: 'added' },
      { path: 'specs.panels[0].selectedSupplierInfo', section: 'pricing', before: { summary: 'Solar Import · US$ 95' }, after: { summary: 'Energía Caribe · US$ 92' } },
      { path: 'specs.panels[0].unitPriceUSD', section: 'pricing', before: 95, after: 92 },
      { path: 'customization.texts.projectDescription.engineeringScope', section: 'document', before: 'Instalación sobre techo de hormigón con estructura coplanar.', after: 'Instalación sobre techo de hormigón y pérgola del parqueo, con estructura coplanar de aluminio.' },
      { path: 'financials.customItems[0]', section: 'finance', before: null, after: { summary: 'Medidor bidireccional · US$ 350' }, op: 'added' },
      { path: 'customization.validityNote', section: 'document', before: 'Oferta válida por 15 días.', after: 'Oferta válida por 30 días.' },
      { path: 'client.address', section: 'client', before: 'Av. España, Bávaro', after: 'Av. España 12, Bávaro, La Altagracia' },
    ],
  }),
  entry({ id: 'h4', version: 4, kind: 'commercial', ...ana, updatedAt: minutesAgo(60 * 20),
    changes: [{ path: 'commercial.status', section: 'commercial', before: 'pending', after: 'approved' }, { path: 'commercial.note', section: 'commercial', before: '', after: 'El gerente aprobó con la batería incluida.' }] }),
  entry({ id: 'h3', version: 3, kind: 'edited', source: 'agent', updatedAt: minutesAgo(60 * 26),
    changes: [
      { path: 'rates.billingTariff', section: 'tariff', before: { summary: 'EDEESTE · BTS1' }, after: { summary: 'EDEESTE · BTS2' } },
      { path: 'monthlyConsumption[0]', section: 'consumption', before: 1650, after: 1850 },
      { path: 'monthlyConsumption[6]', section: 'consumption', before: 1900, after: 2100 },
    ] }),
  entry({ id: 'h2', version: 2, kind: 'edited', updatedAt: minutesAgo(60 * 27),
    changes: [{ path: 'client.name', section: 'client', before: 'Hotel Playa', after: CLIENT }, { path: 'client.rnc', section: 'client', before: '', after: '1-31-45678-2' }] }),
  entry({ id: 'h1', version: 1, kind: 'created', updatedAt: minutesAgo(60 * 28) }),
];

test('historial de cambios', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const tag = isMobileProject(testInfo) ? 'movil' : 'escritorio';
  const backend = await installMockBackend(page);
  const project = backend.projects.get(PROPOSAL_ID)!;
  backend.projects.set(PROPOSAL_ID, { ...project, version: 7, baseVersion: 7, client: { ...project.client, name: CLIENT, company: CLIENT, rnc: '1-31-45678-2' } } as never);
  await page.route(`${API_ORIGIN}/api/projects/*/history**`, (route) => route.fulfill({
    status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ success: true, entries: ENTRIES, nextCursor: '12' }),
  }));
  await seedStorage(page);
  await openApp(page, ACCOUNTS.ADMIN);
  await openProposal(page, CLIENT);
  await page.getByRole('navigation', { name: 'Secciones del resumen' }).getByRole('button', { name: 'Historial' }).click();
  await expect(page.getByText('Historial de cambios')).toBeVisible();
  await expect(page.locator('.history-entry').first()).toBeVisible();
  const top = (selector: string, index = 0) => page.locator(selector).nth(index).evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await top('.summary-tabs');
  await shot(page, `historial-${tag}-01-linea-de-tiempo.png`);
  await page.locator('.history-entry').nth(2).getByRole('button', { name: /Ver los/ }).click();
  await top('.history-entry', 2);
  await shot(page, `historial-${tag}-02-entrada-desplegada.png`);
  await top('.history-entry', 4);
  await shot(page, `historial-${tag}-03-restauracion-agente-y-carga.png`);
  await page.locator('.history-entry').nth(4).getByRole('button', { name: 'Restaurar a este punto' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await shot(page, `historial-${tag}-04-dialogo-restaurar.png`);
});
