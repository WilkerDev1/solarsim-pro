/**
 * Capturas de revisión de la densidad del shell móvil (bundle real, backend y Gemini SINTÉTICOS). No es una prueba de
 * regresión (esa es `05-mobile-density.spec.ts`): solo corre con `E2E_COMPACT_SHOTS=1` y escribe PNG y `medidas-*.json` en
 * `E2E_SCREENSHOT_DIR` (`docs/qa/mobile-compact/…`, ignorado por git).
 */
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mobileViewsSeed } from './helpers/mobileSeed';
import { ACCOUNTS, PROPOSAL_NAME, syntheticPriceList } from './helpers/fixtures';
import { installMockBackend, lastUserText, trailingToolResponses, type GeminiScript } from './helpers/mockBackend';
import { SCREENSHOT_DIR, composer, isMobileProject, openApp, seedStorage, sendChat, waitForSplash } from './helpers/app';
import { openAssistantPanel, openProposal } from './helpers/navigation';

test.skip(!process.env.E2E_COMPACT_SHOTS, 'Capturas de revisión: E2E_COMPACT_SHOTS=1');

const REPLY = 'La propuesta queda en **23.56 kWp** con cobertura de 99 %.\n\n- Paneles: 38 de 620 W\n- Inversor híbrido de 12 kW\n- Retorno estimado: 2.3 años\n\n¿Quieres que prepare el PDF o que ajuste el margen antes de enviarla?';
const script: GeminiScript = (call) => {
  if (call.kind === 'generate')
    return [{ text: JSON.stringify({ detectedSupplierName: 'Distribuidora QA (ficticia)', currencyDetected: 'USD', documentTitle: 'Lista sintética', items: [
      { extractedModelName: 'Panel QA Sintético Bifacial 640W', brand: 'QA Sintético', equipmentType: 'panel', originalCurrency: 'USD', originalPrice: 96.5, sourcePage: 1, sourceText: 'Panel QA 640W US$ 96.50' },
      { extractedModelName: 'Inversor QA Sintético 12kW', brand: 'QA Sintético', equipmentType: 'inverter', originalCurrency: 'USD', originalPrice: 0, sourcePage: 1, sourceText: 'Inversor QA 12kW (consultar)' },
    ] }) }];
  if (trailingToolResponses(call.body).length) return [{ text: 'Leí 2 filas: una con precio y otra sin precio.' }];
  const fileId = /\(id ([^,\s)]+)/.exec(lastUserText(call.body))?.[1];
  return fileId ? [{ functionCall: { name: 'scan_document', args: { fileId, kind: 'price_list', supplierName: 'Distribuidora QA' } } }] : [{ text: REPLY }];
};

const SIZES = [[393, 735], [360, 640]] as const;

for (const theme of ['dark', 'light'] as const) {
  for (const [width, height] of SIZES) {
    test(`${width}×${height} ${theme}`, async ({ page }, testInfo) => {
      test.skip(!isMobileProject(testInfo), 'Solo shell móvil');
      test.setTimeout(240_000);
      const tag = `${width}x${height}-${theme}`;
      const measures: Record<string, unknown> = {};
      const snap = async (name: string) => {
        await waitForSplash(page);
        await page.waitForTimeout(350);
        await page.screenshot({ path: join(SCREENSHOT_DIR, `${tag}-${name}.png`), animations: 'disabled', caret: 'hide' });
      };
      const measureHome = (p: Page) => p.evaluate(() => {
        const h = (selector: string) => Math.round(document.querySelector(selector)?.getBoundingClientRect().height ?? 0);
        const log = document.querySelector('.assistant-fullscreen [role="log"]')!;
        return { topbar: h('.mobile-topbar'), panelHeader: h('.assistant-fullscreen .assistant-widget-header'), composerBox: h('.chat-composer-box'), composer: h('.chat-composer'), prompts: h('.assistant-prompt-strip'), logHeight: log.clientHeight, logContent: log.scrollHeight, home: h('.assistant-home') };
      });
      const viaDrawer = async (label: RegExp) => {
        await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
        await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: label }).first().click();
      };
      // Retiene al modelo para ver el turno en curso de verdad.
      let gate: Promise<void> | null = null;
      let release = () => undefined as void;
      await installMockBackend(page, { gemini: script, ...mobileViewsSeed() });
      await page.route('https://generativelanguage.googleapis.com/**', async (route) => { if (gate) await gate; await route.fallback(); });
      await seedStorage(page, { theme });
      await page.setViewportSize({ width, height });
      await openApp(page, ACCOUNTS.ADMIN);
      await expect(page.locator('.assistant-home')).toBeVisible();
      measures.homeEmpty = await measureHome(page);
      await snap('01-home-sin-propuesta');
      await openProposal(page, PROPOSAL_NAME);
      await snap('10-resumen');
      await openAssistantPanel(page);
      measures.homeProposal = await measureHome(page);
      await snap('02-home-con-propuesta');
      await page.getByRole('button', { name: 'Más opciones' }).click();
      await snap('02b-menu');
      await page.keyboard.press('Escape');
      await composer(page).fill('Necesito una propuesta para una clínica con 4,200 kWh al mes en Santiago, con baterías para seis horas de respaldo y paneles bifaciales de 620 W.');
      await snap('03-multilinea');
      await page.setViewportSize({ width, height: Math.round(height * 0.56) });
      await snap('04b-teclado-multilinea');
      await composer(page).fill('');
      await snap('04-teclado');
      await page.setViewportSize({ width, height });
      await sendChat(page, 'Resume esta propuesta y sus supuestos');
      await expect(page.getByText('¿Quieres que prepare el PDF')).toBeVisible();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Adjuntar archivos' }).last().click()]);
      await chooser.setFiles({ name: 'lista-precios-sintetica.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await syntheticPriceList()) });
      await snap('05a-adjunto');
      await sendChat(page, 'Escanea esta lista de precios');
      await expect(page.locator('[data-scan-card]').first()).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText('Leí 2 filas')).toBeVisible();
      await snap('05-conversacion');
      await page.locator('[role="log"]').evaluate((el) => el.scrollTo({ top: 0 }));
      await snap('05b-conversacion-inicio');
      gate = new Promise<void>((resolve) => { release = resolve; });
      await sendChat(page, 'Ajusta el margen a 35 %');
      await expect(page.getByRole('button', { name: 'Detener' })).toBeVisible();
      await composer(page).fill('y prepara el PDF');
      await snap('06-ocupado');
      await page.getByRole('button', { name: 'Enviar al terminar el paso' }).click();
      await snap('06b-en-cola');
      gate = null; release();
      await expect(page.getByRole('button', { name: 'Detener' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
      await snap('07-cajon');
      await page.keyboard.press('Escape');
      await viaDrawer(/^Propuestas/);
      await snap('08-propuestas');
      await viaDrawer(/^Simulador/);
      await expect(page.getByRole('tablist', { name: 'Vista del simulador' })).toBeVisible();
      await snap('09-simulador');
      await page.getByRole('tab', { name: /^Energía/ }).click();
      await snap('09b-simulador-energia');
      await page.getByRole('tab', { name: /^Cotización/ }).click();
      await snap('09c-simulador-cotizacion');
      await viaDrawer(/^Vista previa PDF/);
      await expect(page.locator('.pdf-page').first()).toBeVisible({ timeout: 30_000 });
      await snap('11-pdf');
      await page.getByRole('button', { name: 'Secciones, diseño y exportación' }).click();
      await snap('11b-pdf-hoja');
      await page.keyboard.press('Escape');
      await viaDrawer(/^Cotizaciones/);
      await expect(page.locator('.qh-card').first()).toBeVisible();
      await snap('12-cotizaciones');
      await page.locator('.qh-card').first().click();
      await snap('12b-cotizacion-detalle');
      await page.keyboard.press('Escape');
      await viaDrawer(/^Clientes/);
      await snap('13-clientes');
      await viaDrawer(/^Empresa/);
      await snap('13b-empresa');
      await viaDrawer(/^Papelera/);
      await snap('13c-papelera');
      await viaDrawer(/^Nueva propuesta/);
      await snap('14-nueva-propuesta');
      await page.keyboard.press('Escape');
      await viaDrawer(new RegExp(ACCOUNTS.ADMIN.name));
      const settings = page.locator('[data-settings-shell="mobile"]');
      await expect(settings).toBeVisible();
      await snap('15-ajustes');
      for (const section of ['preferencias', 'catalogo', 'integraciones', 'cuenta']) {
        await settings.locator(`button[data-section="${section}"]`).click();
        await snap(`15-ajustes-${section}`);
        await settings.getByRole('button', { name: 'Volver a Ajustes' }).click();
      }
      writeFileSync(join(SCREENSHOT_DIR, `medidas-${tag}.json`), JSON.stringify(measures, null, 2));
    });
  }
}
