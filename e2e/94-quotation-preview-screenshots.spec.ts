/**
 * Capturas de revisión de la vista previa de cotizaciones (bundle real, backend SINTÉTICO): una cotización pequeña con
 * notas, firma y sello en una sola página; otra de dos páginas en la vista previa continua; el bloque de firmas con el
 * sello. No es una prueba de regresión (las reglas están en `testQuotationsCoreSuite` y `testQuotationsUiSuite`): solo
 * corre con `E2E_QUOTATION_SHOTS=1` y escribe PNG en `E2E_SCREENSHOT_DIR`.
 */
import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { emptyQuotationContent } from '../shared/quotations';
import { ACCOUNTS } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { SCREENSHOT_DIR, expectSyntheticNetworkOnly, isMobileProject, openApp, seedStorage, waitForSplash } from './helpers/app';
import { viaDrawer } from './helpers/navigation';

test.skip(!process.env.E2E_QUOTATION_SHOTS, 'Capturas de revisión: E2E_QUOTATION_SHOTS=1');

const TODAY = '2026-12-16';

/** Firma y sello sintéticos dibujados en un lienzo (PNG en data URL). */
async function syntheticImages(page: Page): Promise<{ signature: string; stamp: string }> {
  await page.goto('about:blank');
  return page.evaluate(() => {
    const canvas = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')!] as const; };
    const [sig, s] = canvas(440, 128);
    s.strokeStyle = '#141e5a'; s.lineWidth = 5; s.lineCap = 'round'; s.beginPath();
    for (let x = 0; x < 100; x++) s.lineTo(20 + x * 4, 70 + 28 * Math.sin(x / 6) * Math.exp(-x / 120));
    s.stroke(); s.lineWidth = 4; s.beginPath(); s.moveTo(60, 95); s.lineTo(380, 60); s.stroke();
    const [seal, t] = canvas(300, 300);
    t.strokeStyle = t.fillStyle = 'rgba(31,63,180,0.9)'; t.lineWidth = 8;
    t.beginPath(); t.arc(150, 150, 142, 0, Math.PI * 2); t.stroke(); t.lineWidth = 3; t.beginPath(); t.arc(150, 150, 120, 0, Math.PI * 2); t.stroke();
    t.textAlign = 'center'; t.font = 'bold 30px sans-serif'; t.fillText('SOLAR QA', 150, 140); t.font = 'bold 19px sans-serif';
    t.fillText('RNC 000-00000-0', 150, 92); t.fillText('SINTÉTICO SRL', 150, 180); t.fillText('SANTO DOMINGO', 150, 222);
    return { signature: sig.toDataURL('image/png'), stamp: seal.toDataURL('image/png') };
  });
}

function seed(images: { signature: string; stamp: string }) {
  const base = emptyQuotationContent(TODAY);
  const record = (id: string, number: string, createdAt: string) => ({
    id, number, version: 1, baseVersion: 1, createdById: ACCOUNTS.ADMIN.id, createdBy: ACCOUNTS.ADMIN.name, createdAt, updatedAt: createdAt,
  });
  const line = (n: number, description: string, quantity: number, unitPriceCents: number, taxable = false) => ({ id: `l${n}`, kind: 'item', description, quantity, unit: 'UD', unitPriceCents, discountPct: 0, taxable });
  const issuer = {
    name: 'Solar QA Sintético S.R.L.', taxId: '', address: 'Calle Sintética #1, Plaza Prueba | Local 307 | Arroyo QA | Santo Domingo, RD', phone: '+1 (809) 555-0100',
    email: 'info@e2e-solarsim.invalid', website: 'solarqa.invalid', logo: '',
  };
  const client = { name: 'Constructora Sintética Melo', attention: 'Ana Prueba.', taxId: '', phone: '829-555-0145', email: '', address: 'Residencial QA, Calle 4ª' };
  const notes = 'Garantías:\n• Paneles Solares: 25 Años de Producción Lineal\n• Inversor: 3 Años de Fábrica\n• Batería: 5 Años de Fábrica\n• Mano de Obra y Soporte: 1 Año en Instalación y Soporte Técnico\n\nServicios incluidos: Permisos y Tramitación ante CNE y Distribuidora, Medición Neta, Planos Eléctricos, Instalación Certificada y Puesta en Marcha.\n\nEquipos exonerados de ITBIS según la Ley 57-07.';
  const common = {
    ...base, currency: 'USD', seller: 'Vendedora Sintética', issuer, client, notes,
    paymentTerms: 'Precios sujetos a disponibilidad de inventario. Cotización válida por 7 días laborables.', projectLabel: 'Sistema fotovoltaico 6.35 kWp con 10.24 kWh de baterías',
  };
  // Emitida: firma y sello van en su copia fija (`design.signature`, `design.stampImage`).
  const small = {
    ...common, ...record('cot-e2e-small', 'COT-2026-0006', '2026-12-16T10:00:00.000Z'), status: 'issued',
    design: { ...base.design, showSignature: true, showStamp: true, signature: { name: 'Vendedora Sintética', role: 'Ventas', image: images.signature }, stampImage: images.stamp },
    items: [
      line(1, 'Módulos Sintéticos Tiger QA 78HL4-BDV (635W)', 10, 13770), line(2, 'Inversor QA SNA 12K (12.0Kw)', 1, 243000), line(3, 'Batería QA Hi-5 (5.12kWh)', 2, 127440),
      line(4, 'Instalación y Accesorios (Estructura de montaje, cableado, fusibles, registros, protecciones, conexión AC-DC, desconectivo, etc.).', 1, 171964),
    ],
  };
  // Borrador de dos páginas, con el sello generado del emisor (tiene RNC).
  const large = {
    ...common, ...record('cot-e2e-large', 'COT-2026-0007', '2026-12-15T10:00:00.000Z'), status: 'draft',
    issuer: { ...issuer, taxId: '1-31-00000-1' },
    design: { ...base.design, showSignature: false, showStamp: true },
    items: Array.from({ length: 16 }, (_, i) => line(i + 1, `Equipo sintético ${i + 1}: módulo, protección o accesorio de instalación`, 1 + (i % 4), 12_500 + i * 1_000, i % 3 === 0)),
  };
  return { quotations: [small, large] };
}

async function openQuotation(page: Page, number: string, mobile: boolean): Promise<void> {
  if (mobile) await viaDrawer(page, /^Cotizaciones/);
  else await page.getByTitle('Cotizaciones').or(page.getByRole('button', { name: /^Cotizaciones$/ })).first().click();
  if (mobile) {
    await page.locator('.qh-card').filter({ hasText: number }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^(Ver|Editar)$/ }).click();
  } else {
    await page.getByRole('button', { name: new RegExp(`^Abrir .*${number}.* en el editor$`) }).click();
  }
  if (mobile) await page.getByRole('tab', { name: 'Vista previa' }).or(page.getByRole('button', { name: 'Vista previa' })).first().click();
  await expect(page.locator('.qe-sheet-frame [data-quotation-page="1"]').first()).toBeVisible({ timeout: 30_000 });
  await waitForSplash(page);
  // El botón flotante del asistente no tapa la hoja en las capturas.
  await page.evaluate(() => document.querySelectorAll('button').forEach((b) => { if (b.textContent?.trim() === 'Asistente') b.style.visibility = 'hidden'; }));
}

const snap = (page: Page, name: string) => page.screenshot({ path: join(SCREENSHOT_DIR, name), animations: 'disabled', caret: 'hide' });

test('vista previa de cotizaciones: una página, continua y sello', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const mobile = isMobileProject(testInfo);
  const tag = mobile ? 'movil-390' : 'escritorio-1440';
  const images = await syntheticImages(page);
  const backend = await installMockBackend(page, seed(images));
  await seedStorage(page, { theme: 'dark' });
  await openApp(page, ACCOUNTS.ADMIN);
  // En escritorio, una ventana alta para que la hoja A4 escalada entre entera en la captura.
  if (!mobile) await page.setViewportSize({ width: 1440, height: 1500 });

  // (a) Cotización pequeña con notas, firma y sello: una sola página.
  await openQuotation(page, 'COT-2026-0006', mobile);
  await expect(page.locator('.qe-page-count')).toHaveText('1 página');
  await expect(page.locator('[data-quotation-page]')).toHaveCount(1);
  const frame = page.locator('.qe-sheet-frame').first();
  await frame.scrollIntoViewIfNeeded();
  await snap(page, `${tag}-a-cot-una-pagina-vista.png`);
  await frame.screenshot({ path: join(SCREENSHOT_DIR, `${tag}-a-cot-una-pagina-hoja.png`), animations: 'disabled' });
  // (c) Bloque de firmas con el sello sobre la firma de «Cotizado por».
  await frame.locator('[data-quotation-signatures]').screenshot({ path: join(SCREENSHOT_DIR, `${tag}-c-firmas-sello.png`), animations: 'disabled' });
  // El PDF se sigue generando (html2canvas) con una página por hoja.
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByRole('button', { name: 'Descargar PDF' }).click()]);
  await download.saveAs(join(SCREENSHOT_DIR, `${tag}-a-${download.suggestedFilename()}`));

  // (b) Cotización de dos páginas: todas apiladas, sin flechas; la transición entre la 1 y la 2.
  await openQuotation(page, 'COT-2026-0007', mobile);
  await expect(page.locator('.qe-page-count')).toHaveText('2 páginas');
  await expect(page.locator('[data-quotation-page]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Página siguiente' })).toHaveCount(0);
  await page.locator('.qe-preview-toolbar').scrollIntoViewIfNeeded();
  await snap(page, `${tag}-b-dos-paginas-barra.png`);
  await page.locator('.qe-sheet-frame').nth(1).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(250);
  await snap(page, `${tag}-b-dos-paginas-transicion.png`);
  await page.locator('.qe-sheet-frame').nth(1).locator('[data-quotation-signatures]').screenshot({ path: join(SCREENSHOT_DIR, `${tag}-c-firmas-sello-generado.png`), animations: 'disabled' });
  expectSyntheticNetworkOnly(backend);
});
