/** Acciones comunes de la suite E2E web: semilla del almacenamiento, login por la puerta, capturas y medidas. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { STORAGE_KEY, SYNTHETIC_GEMINI_KEY, type SyntheticAccount } from './fixtures';
import type { MockBackend } from './mockBackend';

/** Capturas para revisión humana: fuera del repositorio (nunca se suben a git). */
export const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR || '/tmp/solarsim-web-e2e-screenshots';
mkdirSync(SCREENSHOT_DIR, { recursive: true });

export const isMobileProject = (testInfo: TestInfo) => testInfo.project.name === 'mobile-chromium';

/**
 * Antes de que arranque la app: tema y clave SINTÉTICA de Gemini en el almacenamiento persistido (como si el usuario la
 * hubiera escrito en Ajustes → IA). Solo si aún no hay estado: tras la primera carga manda lo que guarde la app.
 */
export async function seedStorage(page: Page, options: { theme?: 'light' | 'dark'; geminiKey?: boolean } = {}): Promise<void> {
  // Un usuario que volvió a la lista de propuestas (la vista activa se persiste).
  const state: Record<string, unknown> = { sidebarTheme: options.theme ?? 'light', activeView: 'dashboard' };
  if (options.geminiKey !== false) state.geminiApiKey = SYNTHETIC_GEMINI_KEY;
  await page.addInitScript(([key, value]) => {
    try {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    } catch {
      /* almacenamiento bloqueado: la app arranca con lo predeterminado */
    }
  }, [STORAGE_KEY, JSON.stringify({ state, version: 0 })] as const);
}

export const gate = (page: Page) => page.getByTestId('access-gate');

export async function login(page: Page, account: SyntheticAccount): Promise<void> {
  await expect(gate(page)).toBeVisible();
  await page.getByLabel('Correo').fill(account.email);
  await page.getByLabel('Contraseña', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  // Instalación nueva: la puerta descarga lo crítico por pasos y después se retira.
  await expect(gate(page)).toBeHidden({ timeout: 20_000 });
  await waitForSplash(page);
}

/** Pantalla de carga de arranque (`SplashScreen`, capa fija por encima de todo): las comprobaciones esperan a que se vaya. */
export async function waitForSplash(page: Page): Promise<void> {
  await expect(page.locator('.z-\\[99999\\]')).toHaveCount(0, { timeout: 20_000 });
}

export async function openApp(page: Page, account: SyntheticAccount): Promise<void> {
  await page.goto('/');
  await login(page, account);
}

/** Captura limpia a pantalla completa del viewport, en `SCREENSHOT_DIR`. */
export async function shot(page: Page, name: string): Promise<string> {
  const path = join(SCREENSHOT_DIR, name);
  await waitForSplash(page);
  // Sin cursor parpadeante ni animaciones a medias.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => undefined);
  await page.waitForTimeout(250);
  await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
  return path;
}

/** Ancho de documento ≤ viewport: nada se desborda en horizontal. */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
  expect(scrollWidth, `scrollWidth ${scrollWidth} > innerWidth ${innerWidth}`).toBeLessThanOrEqual(innerWidth);
}

/** Objetivo táctil de al menos 44 × 44 px (WCAG 2.5.5 / HIG). */
export async function expectTouchTarget(locator: Locator, min = 44): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, 'el control debe estar visible').not.toBeNull();
  expect(box!.width, 'ancho táctil').toBeGreaterThanOrEqual(min);
  expect(box!.height, 'alto táctil').toBeGreaterThanOrEqual(min);
}

/**
 * Área táctil EFECTIVA: lo que de verdad responde al dedo alrededor del centro del control, incluido el pseudo-elemento que
 * la amplía y descontando lo que tape un vecino. El dibujo puede medir menos (32–36 px).
 */
export async function expectHitArea(locator: Locator, min = 44): Promise<void> {
  await expect(locator).toBeVisible();
  const area = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
    const reach = (dx: number, dy: number) => {
      let n = 0;
      while (n < 400) { const hit = document.elementFromPoint(cx + dx * (n + 0.5), cy + dy * (n + 0.5)); if (!hit || !el.contains(hit)) break; n += 0.5; }
      return n;
    };
    return { width: reach(-1, 0) + reach(1, 0), height: reach(0, -1) + reach(0, 1), name: el.getAttribute('aria-label') || el.textContent };
  });
  expect(area.width, `${area.name}: ancho táctil`).toBeGreaterThanOrEqual(min - 1);
  expect(area.height, `${area.name}: alto táctil`).toBeGreaterThanOrEqual(min - 1);
}

/** Ninguna petición salió hacia producción ni hacia Internet sin simular. */
export function expectSyntheticNetworkOnly(backend: MockBackend): void {
  expect(backend.production, backend.networkReport()).toEqual([]);
  expect(backend.unexpected, backend.networkReport()).toEqual([]);
}

/** Compositor del asistente (escritorio: panel; móvil: pantalla principal). */
export const composer = (page: Page) => page.locator('.chat-composer-box textarea').last();

export async function sendChat(page: Page, text: string): Promise<void> {
  const box = composer(page);
  await box.fill(text);
  await page.getByRole('button', { name: 'Enviar mensaje' }).click();
}
