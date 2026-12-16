/**
 * Propuesta sintética de punta a punta en Chromium real, en PC y en móvil:
 * - paridad de cálculos: kWp, precio de contrato, ahorro y retorno de la UI web = motor de referencia;
 * - navegación tipada desde el chat (`navigate_app_view`) al simulador y al documento, y vuelta al chat sin perder nada;
 * - «dame el PDF fusionado y el enlace de esta propuesta»: PDF real con el anexo (comprobado con pdf-lib), sin enlace
 *   inventado ni publicación silenciosa; la publicación solo tras «Confirmar», con la URL real del Worker sintético;
 * - un anexo sin archivo deja el PDF marcado como incompleto.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import {
  ACCOUNTS, ANNEX_PAGES, MISSING_ANNEX, PROPOSAL_MISSING_ANNEX_NAME, PROPOSAL_NAME, VIEWER_ORIGIN, referenceFigures,
} from './helpers/fixtures';
import { installMockBackend, lastUserText, trailingToolResponses, type GeminiScript } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, expectSyntheticNetworkOnly, isMobileProject, openApp, seedStorage, sendChat, shot } from './helpers/app';
import { isMobileShell, openAssistantPanel, openProposal } from './helpers/navigation';

/** Guion del modelo: decide por la pregunta del usuario y por las herramientas que la app acaba de responder. */
const proposalScript: GeminiScript = (call) => {
  const text = lastUserText(call.body);
  const responses = trailingToolResponses(call.body);
  if (responses.length) {
    const names = responses.map((r) => r.name);
    if (names.includes('get_proposal_deliverables') && /fusionado y el enlace/i.test(text))
      return [{ text: 'El PDF fusionado está listo en su tarjeta. Esta propuesta no tiene enlace publicado: lo preparo y espera tu confirmación.' }, { functionCall: { name: 'publish_proposal_link', args: {} } }];
    if (names.includes('publish_proposal_link')) return [{ text: 'Confirma en la tarjeta para publicar el enlace.' }];
    if (names.includes('navigate_app_view')) return [{ text: `Listo, abrí ${(responses[0].response as { data?: { view?: string } }).data?.view ?? 'la vista'}.` }];
    return [{ text: 'Hecho: los datos están en la tarjeta.' }];
  }
  if (/simulador/i.test(text)) return [{ functionCall: { name: 'navigate_app_view', args: { view: 'simulator' } } }];
  if (/documento/i.test(text)) return [{ functionCall: { name: 'navigate_app_view', args: { view: 'pdf-preview' } } }];
  if (/fusionado y el enlace/i.test(text)) return [{ functionCall: { name: 'get_proposal_deliverables', args: {} } }];
  if (/ya está el enlace/i.test(text)) return [{ functionCall: { name: 'get_proposal_deliverables', args: {} } }];
  if (/fusionado/i.test(text)) return [{ functionCall: { name: 'get_proposal_deliverables', args: { include: ['pdf'] } } }];
  return [{ text: 'De acuerdo.' }];
};

async function expectMetric(page: Page, label: string, expected: string): Promise<void> {
  const metric = page.locator('.summary-metrics > div').filter({ hasText: label });
  await expect(metric.locator('strong')).toHaveText(expected);
}

test('paridad de cálculos: la UI web muestra las cifras del motor de referencia', async ({ page }) => {
  const backend = await installMockBackend(page);
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await openProposal(page, PROPOSAL_NAME);
  const figures = await referenceFigures();
  expect(figures.paybackReached).toBe(true);
  // Mismo formateo que la vista (es-DO, USD sin decimales), calculado en el propio navegador.
  const expected = await page.evaluate((f) => {
    const money = (v: number) => v.toLocaleString('es-DO', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
    return { kWp: `${f.kWp.toFixed(2)} kWp`, price: `${money(f.contractPriceUSD)} USD`, savings: `${money(f.year1SavingsUSD)} USD`, payback: `${f.paybackYears.toFixed(1)} años` };
  }, figures);
  await expectMetric(page, 'Potencia instalada', expected.kWp);
  await expectMetric(page, 'Precio de la propuesta', expected.price);
  await expectMetric(page, 'Ahorro estimado', expected.savings);
  await expectMetric(page, 'Retorno simple estimado', expected.payback);
  await expectNoHorizontalOverflow(page);
  expectSyntheticNetworkOnly(backend);
});

test('desde el chat: simulador y documento por navigate_app_view y vuelta al chat sin perder nada', async ({ page }, testInfo) => {
  const backend = await installMockBackend(page, { gemini: proposalScript });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await openProposal(page, PROPOSAL_NAME);
  await openAssistantPanel(page);
  const mobile = await isMobileShell(page);

  await sendChat(page, 'Llévame al simulador de esta propuesta');
  await expect.poll(() => backend.gemini.length).toBeGreaterThanOrEqual(2);
  // El simulador está a la vista (en móvil la superficie cambia a la vista; la conversación queda detrás).
  if (mobile) {
    await expect(page.getByRole('tablist', { name: 'Vista del simulador' })).toBeVisible();
    await page.getByRole('tab', { name: /^Energía/ }).click();
    await expect(page.getByText('23.56').filter({ visible: true }).first()).toBeVisible();
    await expect(page.locator('header.mobile-topbar')).toContainText(PROPOSAL_NAME);
    await expectNoHorizontalOverflow(page);
  } else {
    await expect(page.getByRole('button', { name: 'Análisis de Energía' }).or(page.getByText('Análisis de Energía')).first()).toBeVisible();
    await expect(page.getByText('23.56').filter({ visible: true }).first()).toBeVisible();
  }
  await shot(page, isMobileProject(testInfo) ? '05-simulator-mobile-390.png' : '05-simulator-desktop-1440.png');

  await openAssistantPanel(page);
  await expect(page.getByText('Llévame al simulador de esta propuesta')).toBeVisible();
  await expect(page.getByText('Listo, abrí simulator.')).toBeVisible();

  await sendChat(page, 'Ahora abre el documento a pantalla completa');
  await expect(page.locator('.pdf-page').first()).toBeVisible({ timeout: 30_000 });
  if (mobile) {
    const chat = page.getByRole('button', { name: /^Chat con el asistente/ });
    await expect(chat).toBeVisible();
    await expect(chat).toBeInViewport();
    await expectNoHorizontalOverflow(page);
    await shot(page, '06-pdf-preview-mobile-390.png');
  }
  // Volver al chat desde el documento: la conversación entera y la propuesta activa siguen.
  await openAssistantPanel(page);
  for (const text of ['Llévame al simulador de esta propuesta', 'Listo, abrí simulator.', 'Ahora abre el documento a pantalla completa', 'Listo, abrí pdf-preview.'])
    await expect(page.getByText(text)).toBeVisible();
  if (mobile) await expect(page.locator('header.mobile-topbar')).toContainText(PROPOSAL_NAME);
  else await expect(page.locator('.assistant-widget-header')).toContainText(PROPOSAL_NAME);
  expectSyntheticNetworkOnly(backend);
});

test('«dame el PDF fusionado y el enlace de esta propuesta»: PDF real con anexo y enlace solo tras confirmar', async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  const backend = await installMockBackend(page, { gemini: proposalScript });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await openProposal(page, PROPOSAL_NAME);
  await openAssistantPanel(page);

  await sendChat(page, 'dame el PDF fusionado y el enlace de esta propuesta');
  const card = page.locator('[data-deliverables-card]').first();
  await expect(card).toBeVisible({ timeout: 150_000 });
  await expect(card).toHaveAttribute('data-deliverables-card', 'complete');
  await expect(card.locator('[data-deliverables-pdf]')).toHaveAttribute('data-deliverables-pdf', 'ready');
  await expect(card.locator('.ai-card-title')).toHaveText('Propuesta lista');
  await expect(card.locator('[data-deliverables-meta]')).toContainText('· 1 anexo');
  // Sin enlace: lo dice y no inventa ninguno; nada se publicó en silencio.
  await expect(card.locator('[data-deliverables-link]')).toHaveAttribute('data-deliverables-link', 'unpublished');
  await expect(card).toContainText('Sin enlace publicado');
  await expect(card.locator('[data-deliverables-url]')).toHaveCount(0);
  expect(backend.worker.filter((r) => r.method === 'POST')).toEqual([]);
  await expect(page.getByText('Confirma en la tarjeta para publicar el enlace.')).toBeVisible();

  // El PDF descargado: páginas reales del documento + las 2 del anexo (carta, 612×792), mismas que dice la tarjeta.
  const [download] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: 'Descargar PDF' }).click()]);
  // Nombre según el tipo de sistema (la propuesta sintética lleva baterías): `proposalPdfFileNameFor`.
  expect(download.suggestedFilename()).toBe(`Propuesta Híbrida ELECTSUN - ${PROPOSAL_NAME}.pdf`);
  const pdf = await PDFDocument.load(await readFile((await download.path())!));
  const pages = pdf.getPages();
  const cardText = await card.textContent();
  const shownPages = Number(/(\d+) pág\./.exec(cardText ?? '')?.[1]);
  expect(pages.length).toBe(shownPages);
  expect(pages.length).toBeGreaterThan(ANNEX_PAGES + 3);
  const sizes = pages.map((p) => p.getSize());
  for (const size of sizes.slice(-ANNEX_PAGES)) expect([Math.round(size.width), Math.round(size.height)]).toEqual([612, 792]);
  for (const size of sizes.slice(0, -ANNEX_PAGES)) expect([Math.round(size.width), Math.round(size.height)]).not.toEqual([612, 792]);

  // Publicar exige la confirmación explícita.
  const confirm = page.getByRole('button', { name: 'Confirmar' }).last();
  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect.poll(() => backend.shares.length, { timeout: 30_000 }).toBe(1);
  const share = backend.shares[0];
  const realUrl = `${VIEWER_ORIGIN}/p/${share.id}`;
  expect(share.projectId).toBe('e2e-prop-clinica-norte');

  await sendChat(page, '¿ya está el enlace?');
  // Turno terminado: segunda tarjeta con el PDF fusionado de nuevo y el enlace REAL que devolvió el Worker.
  await expect(page.getByText('Hecho: los datos están en la tarjeta.')).toBeVisible({ timeout: 150_000 });
  await expect(page.getByRole('button', { name: 'Detener' })).toHaveCount(0);
  const linkCard = page.locator('[data-deliverables-card]').last();
  await expect(linkCard.locator('[data-deliverables-pdf]')).toHaveCount(1);
  await expect(linkCard).toHaveAttribute('data-deliverables-card', 'complete');
  await expect(linkCard.locator('[data-deliverables-pdf]')).toHaveAttribute('data-deliverables-pdf', 'ready');
  await expect(linkCard.locator('[data-deliverables-link]')).toHaveAttribute('data-deliverables-link', 'published');
  await expect(linkCard.locator('[data-deliverables-url]')).toHaveText(realUrl);
  await expect(linkCard.getByRole('button', { name: 'Copiar enlace' })).toBeVisible();
  // La primera tarjeta, viva, también muestra el enlace real (nunca otro).
  await expect(card.locator('[data-deliverables-url]')).toHaveText(realUrl);
  expect(backend.worker.filter((r) => r.method === 'POST' && r.path === '/api/share')).toHaveLength(1);
  if (isMobileProject(testInfo)) {
    await linkCard.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expectNoHorizontalOverflow(page);
    await shot(page, '07-deliverables-mobile-390.png');
  }
  expectSyntheticNetworkOnly(backend);
});

test('un anexo sin archivo: el PDF se genera pero NO se marca como completo', async ({ page }) => {
  test.setTimeout(240_000);
  const backend = await installMockBackend(page, { gemini: proposalScript });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await openProposal(page, PROPOSAL_MISSING_ANNEX_NAME);
  await openAssistantPanel(page);
  await sendChat(page, 'dame el PDF fusionado de esta propuesta');
  const card = page.locator('[data-deliverables-card]').first();
  await expect(card).toBeVisible({ timeout: 150_000 });
  await expect(card).toHaveAttribute('data-deliverables-card', 'partial-annexes');
  await expect(card.locator('[data-deliverables-pdf]')).toHaveAttribute('data-deliverables-pdf', 'partial');
  await expect(card.locator('.ai-card-title')).toHaveText('PDF parcial');
  await expect(card.locator('[data-deliverables-missing]')).toContainText(MISSING_ANNEX.fileName);
  await expect(card).not.toContainText('Propuesta lista');
  // Lo que vio el modelo: complete=false y el aviso de anexos que faltan.
  const result = backend.gemini.flatMap((c) => trailingToolResponses(c.body)).find((r) => r.name === 'get_proposal_deliverables');
  const serialized = JSON.stringify(result?.response ?? {});
  expect(serialized).toContain('"complete":false');
  expect(serialized).toContain(MISSING_ANNEX.fileName);
  expect(backend.worker.filter((r) => r.method === 'POST')).toEqual([]);
  expectSyntheticNetworkOnly(backend);
});
