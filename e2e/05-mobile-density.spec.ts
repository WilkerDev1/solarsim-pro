/**
 * Densidad del shell móvil (web < 1024 px), en Chromium real con red sintética:
 * - la portada cabe sin desplazar el registro, con y sin propuesta abierta, en los tamaños reales de teléfono;
 * - una sola cabecera de 48 px en el chat, con sus acciones dentro; «Chat» solo fuera de él;
 * - compositor de una fila (≤ 56 px vacío) que crece hacia arriba y conserva adjuntos, cola y Detener;
 * - lo que se quitó de la portada sigue a un máximo de dos toques;
 * - el color de la barra del sistema es el del lienzo, en claro y oscuro.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, PROPOSAL_NAME } from './helpers/fixtures';
import { installMockBackend } from './helpers/mockBackend';
import { composer, expectHitArea, expectNoHorizontalOverflow, expectSyntheticNetworkOnly, isMobileProject, openApp, seedStorage, sendChat } from './helpers/app';
import { openAssistantPanel, openProposal } from './helpers/navigation';

/** Chrome con barra de direcciones, PWA instalada, teléfono pequeño y teléfono grande. */
const PHONES = [[393, 735], [393, 800], [360, 640], [412, 915]] as const;

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
const metrics = (page: Page) => page.evaluate(() => {
  const log = document.querySelector('.assistant-fullscreen [role="log"]')!;
  const rect = log.getBoundingClientRect();
  const controls = [...log.querySelectorAll('button')].map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0);
  return {
    overflow: log.scrollHeight - log.clientHeight,
    cut: controls.filter((r) => r.top < rect.top || r.bottom > rect.bottom).length,
    free: rect.height - (document.querySelector('.assistant-home')!.lastElementChild!.getBoundingClientRect().bottom - document.querySelector('.assistant-home')!.firstElementChild!.getBoundingClientRect().top),
    window: [window.scrollY, document.body.scrollTop],
  };
});

async function expectHomeFits(page: Page, label: string): Promise<void> {
  for (const [width, height] of PHONES) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(80);
    const m = await metrics(page);
    expect(m.overflow, `${label} ${width}×${height}: el registro no se desplaza`).toBeLessThanOrEqual(0);
    expect(m.cut, `${label} ${width}×${height}: ningún acceso cortado`).toBe(0);
    expect(m.free, `${label} ${width}×${height}: queda aire`).toBeGreaterThanOrEqual(80);
    expect(m.window).toEqual([0, 0]);
    const composerBox = await box(page, '.chat-composer-box');
    expect(composerBox.height, `${label} ${width}×${height}: compositor vacío`).toBeLessThanOrEqual(56);
    expect((await box(page, '.mobile-topbar')).height, 'cabecera').toBeLessThanOrEqual(48);
    expect((await box(page, '.assistant-fullscreen [role="log"]')).y, 'la conversación empieza bajo la única cabecera').toBeLessThanOrEqual(49);
    await expectNoHorizontalOverflow(page);
  }
}

test.describe('densidad del shell móvil', () => {
  test.beforeEach(({}, testInfo) => test.skip(!isMobileProject(testInfo), 'Solo shell móvil'));

  test('la portada cabe sin desplazar, con y sin propuesta, y nada queda a más de dos toques', async ({ page }) => {
    const backend = await installMockBackend(page);
    await seedStorage(page);
    await openApp(page, ACCOUNTS.EDITOR);
    await expect(page.locator('.assistant-home')).toBeVisible();
    await expectHomeFits(page, 'sin propuesta');
    await openProposal(page, PROPOSAL_NAME);
    await openAssistantPanel(page);
    await expect(page.locator('.mobile-topbar')).toContainText(PROPOSAL_NAME);
    await expectHomeFits(page, 'con propuesta');

    await page.setViewportSize({ width: 360, height: 640 });
    // «Chat» sobra en el chat; las acciones del asistente van en la misma fila que el menú.
    await expect(page.getByRole('button', { name: /^Chat con el asistente/ })).toHaveCount(0);
    const [menu, reset, more] = [page.getByRole('button', { name: 'Abrir menú de navegación' }), page.getByRole('button', { name: 'Nueva conversación' }), page.getByRole('button', { name: 'Más opciones' })];
    const centers = await Promise.all([menu, reset, more].map(async (item) => { const b = (await item.boundingBox())!; return b.y + b.height / 2; }));
    expect(Math.max(...centers) - Math.min(...centers), 'una sola fila').toBeLessThanOrEqual(1);
    for (const item of [menu, more]) await expectHitArea(item, 44);
    for (const card of await page.locator('.assistant-home button:visible').all()) await expectHitArea(card, 44);

    // Sugerencias: un toque las despliega, otro rellena el mensaje; desplegadas también caben.
    const ideas = page.getByRole('button', { name: 'Ideas' });
    await ideas.click();
    await expect(ideas).toHaveAttribute('aria-expanded', 'true');
    expect((await metrics(page)).overflow, 'con las ideas abiertas tampoco se desplaza').toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Resume esta propuesta y sus supuestos' }).click();
    await expect(composer(page)).toHaveValue('Resume esta propuesta y sus supuestos');
    await composer(page).fill('');

    // ⋯: ajustes de IA y contexto y privacidad.
    await more.click();
    await page.getByRole('menuitem', { name: 'Contexto y privacidad' }).click();
    await expect(page.getByText('Solo se consulta el espacio actual.')).toBeVisible();
    const menuBox = await box(page, '.assistant-menu-list');
    expect(menuBox.x >= 0 && menuBox.x + menuBox.width <= 360 && menuBox.y + menuBox.height <= 640, 'el menú cabe en la pantalla').toBe(true);
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await more.click();
    await page.getByRole('menuitem', { name: 'Ajustes de IA' }).click();
    await expect(page.locator('[data-settings-shell="mobile"]')).toBeVisible();
    expectSyntheticNetworkOnly(backend);
  });

  test('compositor: una fila, crece hacia arriba y conserva adjuntos, cola y Detener', async ({ page }) => {
    const backend = await installMockBackend(page, { gemini: () => [{ text: 'Respuesta sintética.' }] });
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route('https://generativelanguage.googleapis.com/**', async (route) => { await gate; await route.fallback(); });
    await seedStorage(page);
    await page.setViewportSize({ width: 360, height: 640 });
    await openApp(page, ACCOUNTS.EDITOR);
    const empty = await box(page, '.chat-composer-box');
    const row = [page.getByRole('button', { name: 'Adjuntar archivos' }), composer(page), page.getByRole('button', { name: 'Enviar mensaje' })];
    const placed = await Promise.all(row.map(async (item) => (await item.boundingBox())!));
    expect(placed[0].x + placed[0].width, '+ antes del texto').toBeLessThanOrEqual(placed[1].x + 1);
    expect(placed[1].x + placed[1].width, 'texto antes de enviar').toBeLessThanOrEqual(placed[2].x + 1);
    for (const b of placed) expect(Math.abs(b.y + b.height / 2 - (empty.y + empty.height / 2)), 'centrados en la fila').toBeLessThanOrEqual(1.5);
    for (const name of ['Adjuntar archivos', 'Enviar mensaje']) await expectHitArea(page.getByRole('button', { name }), 40);
    expect(Number.parseFloat(await composer(page).evaluate((el) => getComputedStyle(el).fontSize)), 'iOS no amplía').toBeGreaterThanOrEqual(16);

    await composer(page).fill('Una línea larga que se parte varias veces en un teléfono estrecho para comprobar que la píldora crece hacia arriba');
    const grown = await box(page, '.chat-composer-box');
    expect(grown.height).toBeGreaterThan(empty.height + 30);
    expect(Math.abs(grown.y + grown.height - (empty.y + empty.height)), 'el borde inferior no se mueve').toBeLessThanOrEqual(1);
    await composer(page).fill('');
    expect((await box(page, '.chat-composer-box')).height, 'vuelve a una fila').toBe(empty.height);

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), row[0].click()]);
    await chooser.setFiles({ name: 'factura-sintetica.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    const chip = page.getByRole('list', { name: 'Archivos adjuntos' });
    await expect(chip).toContainText('factura-sintetica.png');
    expect((await chip.boundingBox())!.y, 'las fichas van encima del texto').toBeLessThan((await composer(page).boundingBox())!.y);
    await expectHitArea(page.getByRole('button', { name: 'Quitar factura-sintetica.png' }), 24);
    await page.getByRole('button', { name: 'Quitar factura-sintetica.png' }).click();

    await sendChat(page, 'Hola');
    const stop = page.getByRole('button', { name: 'Detener' });
    await expect(stop).toBeVisible();
    expect((await box(page, '.chat-composer-box')).height, 'ocupado sigue en una fila').toBeLessThanOrEqual(56);
    await expectHitArea(stop, 40);
    await composer(page).fill('y otra cosa');
    await page.getByRole('button', { name: 'Enviar al terminar el paso' }).click();
    await expect(page.locator('.assistant-queued')).toContainText('y otra cosa');
    await expectNoHorizontalOverflow(page);
    release();
    await expect(stop).toHaveCount(0);
    expectSyntheticNetworkOnly(backend);
  });

  test('color del navegador y lienzo iguales, en claro y oscuro', async ({ page }) => {
    await installMockBackend(page);
    await seedStorage(page, { theme: 'dark' });
    await openApp(page, ACCOUNTS.EDITOR);
    const colors = () => page.evaluate(() => {
      const hex = (color: string) => `#${(color.match(/\d+/g) ?? []).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
      const bg = (selector: string) => hex(getComputedStyle(document.querySelector(selector)!).backgroundColor);
      return [document.querySelector('meta[name="theme-color"]')!.getAttribute('content'), bg('body'), bg('[data-shell]'), bg('.mobile-topbar')];
    });
    await expect.poll(colors).toEqual(Array(4).fill('#0b0b0e'));
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('switch', { name: 'Tema oscuro' }).click();
    await page.keyboard.press('Escape');
    await expect.poll(colors).toEqual(Array(4).fill('#f6f6f4'));
    await openProposal(page, PROPOSAL_NAME);
    await expect.poll(colors, 'también fuera del chat').toEqual(Array(4).fill('#f6f6f4'));
  });
});
