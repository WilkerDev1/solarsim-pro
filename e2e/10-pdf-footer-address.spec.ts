/**
 * La dirección del pie en la hoja real del PDF (850 × 1202 px): una línea si cabe, como siempre; si no, dos como mucho y «…».
 * Nunca sale de la hoja ni tapa el número de página (en la portada, el resto del contacto), y la vista previa de «Empresa y marca» dice lo mismo que el PDF.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { ELECTSUN_BUILT_IN_BRAND } from '../src/features/brand/electsunBrand';
import { ACCOUNTS, syntheticProposals } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { isMobileProject, openApp, seedStorage, shot } from './helpers/app';
import { isMobileShell, openProposal } from './helpers/navigation';

const SENTENCE = 'Avenida Winston Churchill esquina Gustavo Mejía Ricart, Torre Empresarial, Piso 12, Suite 1204-B, Ensanche Piantini, Santo Domingo, Distrito Nacional, República Dominicana, código postal 10148';
const ADDRESSES = {
  corta: 'Av. Uno 10, Santiago',
  electsun: ELECTSUN_BUILT_IN_BRAND.address!,
  190: SENTENCE.slice(0, 190),
  500: Array.from({ length: 3 }, () => SENTENCE).join('; ').slice(0, 500),
  'sin espacios': 'W'.repeat(190),
};

/** Medidas del pie en px de la hoja (en el móvil el lienzo va a escala). */
const pageFooter = (page: Page) => page.locator('.pdf-page footer').filter({ hasText: /Página \d+/ }).first();
const coverFooter = (page: Page) => page.locator('.pdf-page footer').filter({ has: page.locator('[data-doc-text="company.instagram"]') }).first();
const measure = (target: Locator, neighbour: string) => target.evaluate((footer, beside) => {
  const sheet = footer.closest('.pdf-page')!.getBoundingClientRect();
  const scale = sheet.width / 850;
  // Solo letras: la caja de un bloque no dice dónde está el texto.
  const rects = (node: Node): DOMRect[] => {
    if (node instanceof Element && node.hasAttribute('data-pdf-chrome')) return [];
    if (node.nodeType !== Node.TEXT_NODE) return [...node.childNodes].flatMap(rects);
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].filter((r) => r.width > 1);
  };
  const bounds = (list: DOMRect[]) => ({
    left: (Math.min(...list.map((r) => r.left)) - sheet.left) / scale, right: (Math.max(...list.map((r) => r.right)) - sheet.left) / scale,
    top: (Math.min(...list.map((r) => r.top)) - footer.getBoundingClientRect().top) / scale, bottom: (Math.max(...list.map((r) => r.bottom)) - footer.getBoundingClientRect().top) / scale,
  });
  const address = footer.querySelector('[data-doc-text="company.footer"]')!;
  const lines = new Set(rects(address).map((r) => Math.round(r.top / scale / 6))).size;
  const text = [...address.childNodes].filter((n) => !(n instanceof Element && n.hasAttribute('data-pdf-chrome'))).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
  return { text, lines, address: bounds(rects(address)), beside: bounds(rects(footer.querySelector(`[data-doc-text="${beside}"]`)!)), height: footer.getBoundingClientRect().height / scale };
}, neighbour);

test('pie del PDF con dirección corta, la de Electsun, 190 y 500 caracteres', async ({ page }, testInfo) => {
  const [base] = await syntheticProposals();
  // El contacto de la empresa, para que la portada tenga el mismo sitio que la vista previa.
  const { phone, website, instagram } = ELECTSUN_BUILT_IN_BRAND;
  const entries = Object.entries(ADDRESSES);
  const extraProjects = entries.map(([name, address], index) => ({
    ...structuredClone(base), id: `e2e-footer-${index}`, client: { ...base.client, name: `Pie ${name}`, projectId: `E2E-F${index}` },
    customization: { ...base.customization, companyFooterText: address, companyPhone: phone, companyWebsite: website, companyInstagram: instagram, attachedPdfs: [] },
  }) as typeof base);
  await installMockBackend(page, { extraProjects, organizationProfile: { version: 6, profile: { name: 'Electsun S.R.L.' } } });
  await seedStorage(page);
  await openApp(page, ACCOUNTS.ADMIN);
  const printed: Record<string, string> = {};
  const printedOnCover: Record<string, string> = {};
  for (const [name, address] of entries) {
    await openProposal(page, `Pie ${name}`);
    if (await isMobileShell(page)) {
      await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
      await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: /^Vista previa PDF/ }).click();
    } else await page.getByRole('button', { name: 'Propuesta PDF', exact: true }).click();
    const footer = pageFooter(page);
    await expect(footer).toBeAttached({ timeout: 30_000 });
    const measured = await measure(footer, 'footer.pageCounter');
    printed[name] = measured.text;
    expect(measured.height, name).toBeCloseTo(42, 0);
    expect(measured.address.left, name).toBeCloseTo(40, 0);
    expect(measured.address.right, `${name}: no llega al número de página`).toBeLessThanOrEqual(measured.beside.left - 8);
    expect(measured.beside.right, `${name}: el número de página, en su margen`).toBeCloseTo(810, 0);
    expect(measured.address.top, name).toBeGreaterThanOrEqual(0);
    expect(measured.address.bottom, `${name}: dentro del pie`).toBeLessThanOrEqual(42);
    await footer.scrollIntoViewIfNeeded();
    if (!isMobileProject(testInfo)) await shot(page, `pie-pdf-${name.replace(/ /g, '-')}-1440.png`);
    if (name === 'corta' || name === 'electsun') {
      expect([measured.lines, measured.text], name).toEqual([1, address]);
      // Lo que ya cabía se pinta exactamente como antes: sin elementos de línea.
      await expect(footer.locator('[data-footer-line]')).toHaveCount(0);
    } else expect(measured.lines, name).toBe(2);
    if (name === '190') expect(measured.text, 'cabe entera en dos líneas').toBe(address.trim());
    if (name === '500' || name === 'sin espacios') {
      expect(measured.text).toMatch(/[^\s,;]…$/);
      expect(address.replace(/\s/g, '').startsWith(measured.text.slice(0, -1).replace(/\s/g, '')), 'recorta por el final').toBe(true);
      expect(measured.text.length, 'aprovecha las dos líneas').toBeGreaterThan(name === '500' ? 200 : 100);
    }

    // La portada imprime el primer tramo, a la derecha del resto del contacto.
    const cover = await measure(coverFooter(page), 'company.instagram');
    printedOnCover[name] = cover.text;
    expect(cover.address.left, `portada, ${name}: no tapa el contacto`).toBeGreaterThanOrEqual(cover.beside.right + 8);
    expect(cover.address.right, `portada, ${name}: no sale del margen`).toBeLessThanOrEqual(810.5);
    expect(cover.address.top, `portada, ${name}`).toBeGreaterThanOrEqual(0);
    expect(cover.address.bottom, `portada, ${name}`).toBeLessThanOrEqual(48);
    if (name === 'corta' || name === 'electsun') {
      expect([cover.lines, cover.text], `portada, ${name}`).toEqual([1, address.split('|')[0].trim()]);
      await expect(coverFooter(page).locator('[data-footer-line]')).toHaveCount(0);
    } else expect(cover.lines, `portada, ${name}`).toBe(2);
    if (!isMobileProject(testInfo)) { await coverFooter(page).scrollIntoViewIfNeeded(); await shot(page, `portada-pdf-${name.replace(/ /g, '-')}-1440.png`); }
  }

  // La vista previa corta donde corta el PDF.
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: /^Empresa/ }).click();
  } else await page.getByTitle('Empresa y cuentas').click();
  for (const [name, address] of entries) {
    await page.getByRole('textbox', { name: 'Dirección', exact: true }).fill(address);
    const foot = page.getByTestId('brand-preview-header').locator('.cb-sheet-foot > span').first();
    expect((await foot.innerText()).replace(/\s+/g, ' ').trim(), name).toBe(printed[name]);
    expect((await page.getByTestId('brand-preview-cover').locator('.cb-cover-contact > span').last().innerText()).replace(/\s+/g, ' ').trim(), `portada, ${name}`).toBe(printedOnCover[name]);
  }
});
