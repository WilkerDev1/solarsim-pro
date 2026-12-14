/**
 * Sesión de Solo Electsun en Chromium real (PC 1440 y móvil 390): contraseña temporal dentro de la puerta, restablecida con
 * la app abierta sin perder lo que se estaba escribiendo, sin conexión, sesión caducada, cierre de sesión con cambios sin sincronizar, cuenta
 * suspendida y segunda cuenta en el mismo equipo. Backend sintético; capturas en `E2E_SCREENSHOT_DIR`.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, PROPOSAL_NAME, STORAGE_KEY, type SyntheticAccount } from './helpers/fixtures';
import { installMockBackend, type MockBackend } from './helpers/mockBackend';
import { composer, expectNoHorizontalOverflow, expectSyntheticNetworkOnly, expectTouchTarget, gate, isMobileProject, login, openApp, seedStorage, shot, waitForSplash } from './helpers/app';
import { goToProposals, isMobileShell, openAssistantPanel, openCompany } from './helpers/navigation';

const TEMPORARY = 'Kx7m-Tq4w-Zh9p-Rd3n';
const OWN = 'mi-clave-propia-2026';
const CAROLINA = { name: 'Carolina Ventura', email: 'carolina.ventura@electsun.invalid' };
const stored = (page: Page) => page.evaluate((key) => window.localStorage.getItem(key) ?? '', STORAGE_KEY);
const passwordTitle = (page: Page) => page.getByRole('heading', { name: 'Crea tu nueva contraseña' });

async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Correo').fill(email);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

/** Como el latido de App al volver a la ventana. */
const refocus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

async function openAccountSettings(page: Page, account: SyntheticAccount) {
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: new RegExp(account.name) }).click();
    await page.locator('[data-settings-shell="mobile"]').locator('button[data-section="cuenta"]').click();
  } else {
    await page.getByTitle('Cuenta de organización conectada').click();
  }
  await expect(page.locator('#sec-cuenta')).toBeVisible();
}

/** Deja una propuesta con cambios que el servidor aún no tiene, como una edición sin red, y vuelve a abrir la app. */
async function editOffline(page: Page, backend: MockBackend, name: string) {
  backend.pushDown = true;
  await page.addInitScript(([key, from, to]) => {
    if (window.sessionStorage.getItem('e2e-edited')) return;
    window.sessionStorage.setItem('e2e-edited', '1');
    const data = JSON.parse(window.localStorage.getItem(key)!);
    for (const project of data.state.projects) if (project.client.name === from) { project.client.name = to; project.syncStatus = 'pending'; }
    window.localStorage.setItem(key, JSON.stringify(data));
  }, [STORAGE_KEY, PROPOSAL_NAME, name] as const);
  await page.reload();
  await waitForSplash(page);
}

for (const theme of ['light', 'dark'] as const) {
  test(`contraseña temporal: reglas, errores, sin conexión y continuar (${theme})`, async ({ page, context }, testInfo) => {
    const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
    const backend = await installMockBackend(page);
    backend.team.touch(ACCOUNTS.EDITOR.id, CAROLINA);
    backend.team.resetPassword(ACCOUNTS.EDITOR.id, TEMPORARY);
    await seedStorage(page, { theme });
    await page.goto('/');
    await signIn(page, CAROLINA.email, TEMPORARY);

    await expect(passwordTitle(page)).toBeVisible();
    await expect(passwordTitle(page)).toBeFocused();
    await expect(gate(page)).toContainText(CAROLINA.email);
    await expect(page.getByLabel('Contraseña temporal', { exact: true })).toHaveCount(0);
    const next = page.getByLabel('Nueva contraseña', { exact: true });
    const repeat = page.getByLabel('Repite la contraseña');
    await expect(next).toHaveAttribute('autocomplete', 'new-password');
    if (isMobileProject(testInfo)) {
      expect((await page.getByRole('button', { name: 'Guardar y continuar' }).boundingBox())!.height).toBeGreaterThanOrEqual(48);
      await expectTouchTarget(page.getByRole('button', { name: 'Mostrar contraseña' }));
    }
    // Nada de datos hasta cambiarla.
    expect(backend.api.map((r) => r.path).filter((path) => path !== '/api/health')).toEqual(['/api/auth/login']);

    // Validación local: error en su campo, con el foco.
    await next.fill('corta');
    await repeat.fill('corta');
    await page.getByRole('button', { name: 'Guardar y continuar' }).click();
    await expect(gate(page).getByRole('alert')).toHaveText('La contraseña debe tener al menos 8 caracteres.');
    await expect(next).toBeFocused();
    await expect(next).toHaveAttribute('aria-invalid', 'true');
    await expectNoHorizontalOverflow(page);
    await shot(page, `cambio-error-${device}-${theme}.png`);
    await next.fill(TEMPORARY);
    await repeat.fill(TEMPORARY);
    await expect(gate(page).getByRole('img', { name: 'Pendiente' })).toHaveCount(1);

    await next.fill(OWN);
    await repeat.fill(OWN);
    await expect(gate(page).getByText('Las contraseñas coinciden')).toBeVisible();
    await expect(gate(page).getByRole('img', { name: 'Cumple' })).toHaveCount(2);
    await shot(page, `cambio-${device}-${theme}.png`);

    // Sin conexión se dice y se puede cerrar sesión.
    await context.setOffline(true);
    await expect(gate(page).getByRole('alert').filter({ hasText: 'necesitas internet' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Guardar y continuar' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeEnabled();
    await shot(page, `cambio-sin-conexion-${device}-${theme}.png`);
    await context.setOffline(false);

    // Límite de intentos.
    backend.team.passwordLimited = true;
    await page.getByRole('button', { name: 'Guardar y continuar' }).click();
    await expect(gate(page).getByRole('alert')).toContainText('Demasiados intentos. Espera');
    backend.team.passwordLimited = false;

    // La temporal nunca llega al disco; con la propia sigue la primera configuración.
    expect(await stored(page)).not.toContain(TEMPORARY);
    await page.getByRole('button', { name: 'Guardar y continuar' }).click();
    await expect(gate(page)).toBeHidden({ timeout: 20_000 });
    const change = backend.api.filter((r) => r.path === '/api/auth/password').at(-1)!;
    expect(change.body).toEqual({ currentPassword: TEMPORARY, newPassword: OWN });
    const disk = await stored(page);
    expect(disk).not.toContain(OWN);
    expect(disk).not.toContain(TEMPORARY);
    await page.reload();
    await expect(page.locator('[data-shell]')).toBeVisible();
    await expect(gate(page)).toHaveCount(0);
    expectSyntheticNetworkOnly(backend);
  });
}

test('contraseña restablecida con la app abierta: el paso va encima y lo que se escribía sigue ahí', async ({ page }, testInfo) => {
  const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
  const backend = await installMockBackend(page);
  await seedStorage(page);
  await openApp(page, ACCOUNTS.ADMIN);
  await openCompany(page);
  const phone = page.locator('#cb-phone');
  await phone.fill('809-555-0199');
  // Otro ADMIN la restablece y eso cierra la sesión (`auth_version`): se vuelve a entrar con la temporal y toca cambiarla.
  backend.team.resetPassword(ACCOUNTS.ADMIN.id, TEMPORARY);
  await refocus(page);
  const reauth = page.getByTestId('reauth-dialog');
  await reauth.getByLabel(/^Contraseña de/).fill(TEMPORARY);
  await reauth.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(passwordTitle(page)).toBeVisible();
  await expect(page.getByTestId('password-overlay')).toBeVisible();
  // Escape no lo salta.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(passwordTitle(page)).toBeVisible();
  await shot(page, `cambio-tardio-${device}.png`);
  await page.getByLabel('Nueva contraseña', { exact: true }).fill(OWN);
  await page.getByLabel('Repite la contraseña').fill(OWN);
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();
  await expect(page.getByTestId('password-overlay')).toHaveCount(0);
  await expect(phone).toHaveValue('809-555-0199');
  expectSyntheticNetworkOnly(backend);
});

test('recargar en el paso no lo salta: la temporal, que ya no se recuerda, se vuelve a pedir', async ({ page }) => {
  const backend = await installMockBackend(page);
  backend.team.resetPassword(ACCOUNTS.EDITOR.id, TEMPORARY);
  await seedStorage(page);
  await page.goto('/');
  await signIn(page, ACCOUNTS.EDITOR.email, TEMPORARY);
  await expect(passwordTitle(page)).toBeVisible();
  await page.reload();
  await expect(passwordTitle(page)).toBeVisible();
  const temporary = page.getByLabel('Contraseña temporal', { exact: true });
  await temporary.fill('no-es-esta-clave');
  await page.getByLabel('Nueva contraseña', { exact: true }).fill(OWN);
  await page.getByLabel('Repite la contraseña').fill(OWN);
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();
  await expect(gate(page).getByRole('alert')).toContainText('La contraseña temporal no es correcta');
  await expect(temporary).toBeFocused();
  await temporary.fill(TEMPORARY);
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();
  await expect(gate(page)).toBeHidden({ timeout: 20_000 });
  expectSyntheticNetworkOnly(backend);
});

for (const theme of ['light', 'dark'] as const) {
  test(`contraseña temporal rechazada antes de cambiarla: la puerta no abre los datos de la organización (${theme})`, async ({ page, context }, testInfo) => {
    const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
    const backend = await installMockBackend(page);
    backend.team.touch(ACCOUNTS.EDITOR.id, CAROLINA);
    backend.team.resetPassword(ACCOUNTS.EDITOR.id, TEMPORARY);
    await seedStorage(page, { theme });
    // Otra cuenta ya configuró la organización en este equipo.
    await openApp(page, ACCOUNTS.ADMIN);
    await openAccountSettings(page, ACCOUNTS.ADMIN);
    await page.locator('#sec-cuenta').getByRole('button', { name: 'Cerrar Sesión' }).click();
    await signIn(page, CAROLINA.email, TEMPORARY);
    await expect(passwordTitle(page)).toBeVisible();

    // La credencial muere antes de completar el cambio.
    const SECOND = 'Nw3x-Bb6t-Qe8r-Yz5k';
    backend.team.resetPassword(ACCOUNTS.EDITOR.id, SECOND);
    await page.getByLabel('Nueva contraseña', { exact: true }).fill(OWN);
    await page.getByLabel('Repite la contraseña').fill(OWN);
    await page.getByRole('button', { name: 'Guardar y continuar' }).click();
    const title = page.getByRole('heading', { name: 'Vuelve a iniciar sesión' });
    const locked = async (target: Page) => {
      await expect(target.getByRole('heading', { name: 'Vuelve a iniciar sesión' })).toBeVisible();
      await expect(gate(target)).toContainText(CAROLINA.email);
      await expect(target.locator('[data-shell]')).toHaveCount(0);
      await expect(target.getByTestId('reauth-dialog')).toHaveCount(0);
      await expect(target.getByRole('button', { name: 'Continuar sin conexión' })).toHaveCount(0);
      await expect(target.getByText(PROPOSAL_NAME)).toHaveCount(0);
    };
    await locked(page);
    await expect(title).toBeFocused();
    await expectNoHorizontalOverflow(page);
    if (isMobileProject(testInfo)) {
      await expectTouchTarget(page.getByRole('button', { name: 'Entrar' }));
      await expectTouchTarget(page.getByRole('button', { name: 'Mostrar contraseña' }));
    }
    await shot(page, `temporal-rechazada-${device}-${theme}.png`);

    // Arranque en frío sin red, y otra pestaña con lo que hay en disco.
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => !window.sessionStorage.getItem('e2e-offline') }));
    await page.evaluate(() => window.sessionStorage.setItem('e2e-offline', '1'));
    await page.reload();
    await locked(page);
    await expect(gate(page).getByRole('alert')).toHaveText('Sin conexión: para iniciar sesión necesitas internet.');
    await page.getByLabel('Contraseña', { exact: true }).fill(SECOND);
    await expect(page.getByRole('button', { name: 'Entrar' })).toBeDisabled();
    await shot(page, `temporal-rechazada-sin-conexion-${device}-${theme}.png`);
    const other = await context.newPage();
    const otherBackend = await installMockBackend(other);
    await other.goto('/');
    await locked(other);
    expectSyntheticNetworkOnly(otherBackend);
    await other.close();
    await page.evaluate(() => window.sessionStorage.removeItem('e2e-offline'));
    await page.reload();
    await locked(page);

    // Otra persona entra con normalidad.
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();
    await login(page, ACCOUNTS.ADMIN);
    await expect(page.locator('[data-shell]')).toBeVisible();
    await openAccountSettings(page, ACCOUNTS.ADMIN);
    await page.locator('#sec-cuenta').getByRole('button', { name: 'Cerrar Sesión' }).click();

    // Su dueña entra con la nueva temporal, la cambia y todo abre.
    await signIn(page, CAROLINA.email, SECOND);
    await expect(passwordTitle(page)).toBeVisible();
    await page.getByLabel('Nueva contraseña', { exact: true }).fill(OWN);
    await page.getByLabel('Repite la contraseña').fill(OWN);
    await page.getByRole('button', { name: 'Guardar y continuar' }).click();
    await expect(gate(page)).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('[data-shell]')).toBeVisible();
    expectSyntheticNetworkOnly(backend);
  });
}

test('restablecida con la app abierta y rechazada otra vez: la puerta sigue encima, sin atajos, y lo guardado se sube al cambiarla', async ({ page }, testInfo) => {
  const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
  const SECOND = 'Nw3x-Bb6t-Qe8r-Yz5k';
  const backend = await installMockBackend(page);
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await editOffline(page, backend, 'Clínica guardada antes del cambio');
  backend.team.touch(ACCOUNTS.EDITOR.id, { password: TEMPORARY, mustChangePassword: true });
  await refocus(page);
  await expect(passwordTitle(page)).toBeVisible();
  backend.team.resetPassword(ACCOUNTS.EDITOR.id, SECOND);
  await page.getByLabel('Contraseña temporal', { exact: true }).fill(TEMPORARY);
  await page.getByLabel('Nueva contraseña', { exact: true }).fill(OWN);
  await page.getByLabel('Repite la contraseña').fill(OWN);
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();

  const overlay = page.getByTestId('password-overlay');
  await expect(overlay.getByRole('heading', { name: 'Vuelve a iniciar sesión' })).toBeVisible();
  await expect(page.getByTestId('reauth-dialog')).toHaveCount(0);
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __keys: string[] }).__keys = seen;
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') seen.push(event.key); }, true);
    window.addEventListener('keydown', (event) => seen.push(`window:${event.key}`));
    (document.activeElement as HTMLElement).blur();
  });
  for (const key of ['Escape', 'Escape', 'Control+z', 'Control+Shift+z']) await page.keyboard.press(key);
  expect(await page.evaluate(() => (window as unknown as { __keys: string[] }).__keys)).toEqual([]);
  await expect(overlay).toBeVisible();
  await shot(page, `temporal-rechazada-app-abierta-${device}.png`);

  backend.pushDown = false;
  const password = overlay.getByLabel('Contraseña', { exact: true });
  await password.fill(TEMPORARY);
  await overlay.getByRole('button', { name: 'Entrar' }).click();
  await expect(overlay.getByRole('alert')).toHaveText('Credenciales inválidas');
  await expect(password).toBeFocused();
  await password.fill(SECOND);
  await overlay.getByRole('button', { name: 'Entrar' }).click();
  await expect(passwordTitle(page)).toBeVisible();
  await page.getByLabel('Nueva contraseña', { exact: true }).fill(OWN);
  await page.getByLabel('Repite la contraseña').fill(OWN);
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('[data-shell]')).toBeVisible();
  await expect.poll(() => [...backend.projects.values()].some((project) => project.client.name === 'Clínica guardada antes del cambio')).toBe(true);
  expectSyntheticNetworkOnly(backend);
});

/** Micrófono sintético: un tono, y se anota cuándo lo sueltan. Devuelve cómo leerlo. */
async function syntheticMic(page: Page) {
  await page.addInitScript(() => {
    const mic = { opened: 0, released: 0 };
    (window as unknown as { __mic: typeof mic }).__mic = mic;
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const tone = context.createOscillator();
      const out = context.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      mic.opened++;
      for (const track of out.stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => { mic.released++; stop(); };
      }
      return out.stream;
    };
  });
  return () => page.evaluate(() => (window as unknown as { __mic: { opened: number; released: number } }).__mic);
}

test('una nota de voz a medias se descarta al aparecer el cambio de contraseña', async ({ page }) => {
  const backend = await installMockBackend(page);
  await seedStorage(page);
  const mic = await syntheticMic(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await openAssistantPanel(page);
  await composer(page).fill('Borrador sin enviar');
  await page.getByRole('button', { name: 'Grabar nota de voz' }).click();
  await expect(page.getByRole('button', { name: 'Descartar nota de voz' })).toBeVisible();
  expect(await mic()).toEqual({ opened: 1, released: 0 });

  backend.team.touch(ACCOUNTS.EDITOR.id, { password: TEMPORARY, mustChangePassword: true });
  await refocus(page);
  await expect(passwordTitle(page)).toBeVisible();
  await expect.poll(async () => (await mic()).released, { message: 'la puerta suelta el micrófono' }).toBe(1);
  await page.getByLabel('Contraseña temporal', { exact: true }).fill(TEMPORARY);
  await page.getByLabel('Nueva contraseña', { exact: true }).fill(OWN);
  await page.getByLabel('Repite la contraseña').fill(OWN);
  await page.getByRole('button', { name: 'Guardar y continuar' }).click();
  await expect(page.getByTestId('password-overlay')).toHaveCount(0);
  // Detrás no quedó grabando nadie, lo escrito sigue y el audio no salió del equipo.
  await expect(page.getByRole('button', { name: 'Descartar nota de voz' })).toHaveCount(0);
  await expect(composer(page)).toHaveValue('Borrador sin enviar');
  expect(await mic()).toEqual({ opened: 1, released: 1 });
  expect(backend.gemini).toEqual([]);
  expectSyntheticNetworkOnly(backend);
});

test('una nota de voz a medias se descarta al suspenderse la cuenta, y no vuelve al reactivarla', async ({ page }) => {
  const backend = await installMockBackend(page);
  await seedStorage(page);
  const mic = await syntheticMic(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await openAssistantPanel(page);
  await page.getByRole('button', { name: 'Grabar nota de voz' }).click();
  await expect(page.getByRole('button', { name: 'Descartar nota de voz' })).toBeVisible();
  backend.team.suspend(ACCOUNTS.EDITOR.id);
  await refocus(page);
  await expect(page.getByRole('heading', { name: 'Tu cuenta está suspendida' })).toBeVisible();
  await expect.poll(async () => (await mic()).released, { message: 'la puerta suelta el micrófono' }).toBe(1);
  backend.team.reactivate(ACCOUNTS.EDITOR.id);
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await login(page, ACCOUNTS.EDITOR);
  await openAssistantPanel(page);
  await expect(page.getByRole('button', { name: 'Grabar nota de voz' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Descartar nota de voz' })).toHaveCount(0);
  expect(await mic()).toEqual({ opened: 1, released: 1 });
  expect(backend.gemini).toEqual([]);
  expectSyntheticNetworkOnly(backend);
});

test('los atajos de la app no actúan detrás del cambio de contraseña', async ({ page }, testInfo) => {
  test.skip(isMobileProject(testInfo), 'atajos de teclado: solo PC');
  const backend = await installMockBackend(page);
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await goToProposals(page);
  await page.getByRole('button', { name: /Nueva simulación/i }).first().click();
  const behind = page.getByRole('dialog', { name: /Nueva Simulación Solar/i });
  const draft = behind.locator('input[type="text"]').first();
  await expect(draft).toBeFocused();
  await draft.fill('Ferretería a medio escribir');
  // Oyente en captura sobre `document`, como los de varias ventanas de la app (Escape y trampas de foco).
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __keys: string[] }).__keys = seen;
    document.addEventListener('keydown', (event) => seen.push(event.key), true);
    window.addEventListener('keydown', (event) => seen.push(`window:${event.key}`));
  });
  backend.team.touch(ACCOUNTS.EDITOR.id, { password: TEMPORARY, mustChangePassword: true });
  await refocus(page);
  await expect(passwordTitle(page)).toBeVisible();
  // Con el foco en un campo del paso y sin foco en nada (tras pulsar en el fondo).
  for (const blurred of [false, true]) {
    await page.getByLabel('Contraseña temporal', { exact: true }).focus();
    if (blurred) await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    for (const key of ['Escape', 'Control+z', 'Control+Shift+z']) await page.keyboard.press(key);
  }
  const leaked = await page.evaluate(() => (window as unknown as { __keys: string[] }).__keys.filter((key) => key.startsWith('window:') || key === 'Escape'));
  expect(leaked).toEqual([]);
  // El teclado sí sirve en el paso: el ⓘ se cierra con Escape y se recorre con Tab.
  const tip = page.getByTestId('password-overlay').locator('button[aria-describedby]').first();
  await tip.focus();
  const text = page.locator(`[id="${await tip.getAttribute('aria-describedby')}"]`);
  await expect(text).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(text).toBeHidden();
  await page.getByLabel('Contraseña temporal', { exact: true }).focus();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="password-overlay"]'))).toBe(true);
  await expect(page.getByLabel('Contraseña temporal', { exact: true })).not.toBeFocused();
  await page.getByLabel('Contraseña temporal', { exact: true }).fill(TEMPORARY);
  await page.getByLabel('Nueva contraseña', { exact: true }).fill(OWN);
  await page.getByLabel('Repite la contraseña').fill(OWN);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('password-overlay')).toHaveCount(0);
  await expect(draft).toHaveValue('Ferretería a medio escribir');
  expectSyntheticNetworkOnly(backend);
});

test('cerrar sesión con cambios sin sincronizar: cancelar, sincronizar, conservar y otra cuenta', async ({ page }, testInfo) => {
  const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
  const backend = await installMockBackend(page);
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await editOffline(page, backend, 'Clínica editada por la editora');
  const pushed = () => [...backend.projects.values()].some((project) => project.client.name === 'Clínica editada por la editora');

  await openAccountSettings(page, ACCOUNTS.EDITOR);
  const dialog = page.getByTestId('sign-out-dialog');
  await page.locator('#sec-cuenta').getByRole('button', { name: 'Cerrar Sesión' }).click();
  await expect(dialog.getByRole('heading', { name: 'Tienes 1 cambio sin sincronizar' })).toBeVisible();
  await expect(dialog).toContainText('1 propuesta.');
  await expectNoHorizontalOverflow(page);
  await shot(page, `cierre-pendientes-${device}.png`);
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#sec-cuenta')).toBeVisible();

  // Sincronizar falla: sigue dentro y lo explica.
  await page.locator('#sec-cuenta').getByRole('button', { name: 'Cerrar Sesión' }).click();
  await dialog.getByRole('button', { name: 'Sincronizar y salir' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Queda 1 cambio sin sincronizar');
  await shot(page, `cierre-error-${device}.png`);

  // Conservarlos: vuelve a la puerta y nada se perdió.
  await dialog.getByRole('button', { name: 'Salir y conservarlo en este equipo' }).click();
  await expect(page.getByRole('heading', { name: 'Inicia sesión con tu cuenta de Electsun' })).toBeVisible();
  expect(await stored(page)).toContain('Clínica editada por la editora');

  // Otra cuenta de la misma organización ni lo ve ni lo sube.
  backend.pushDown = false;
  await login(page, ACCOUNTS.ADMIN);
  await expect.poll(async () => JSON.parse(await stored(page)).state.projects.map((p: { client: { name: string } }) => p.client.name)).toContain(PROPOSAL_NAME);
  expect(JSON.parse(await stored(page)).state.projects.map((p: { client: { name: string } }) => p.client.name)).not.toContain('Clínica editada por la editora');
  expect(pushed()).toBe(false);
  await openAccountSettings(page, ACCOUNTS.ADMIN);
  await page.locator('#sec-cuenta').getByRole('button', { name: 'Cerrar Sesión' }).click();

  // Al volver su autora, se sube solo.
  await login(page, ACCOUNTS.EDITOR);
  await expect.poll(pushed).toBe(true);
  expectSyntheticNetworkOnly(backend);
});

test('sesión caducada: se sigue en local, se vuelve a pedir al reconectar y lo pendiente sube al entrar', async ({ page, context }, testInfo) => {
  const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
  const backend = await installMockBackend(page);
  await seedStorage(page);
  await openApp(page, ACCOUNTS.EDITOR);
  await editOffline(page, backend, 'Clínica editada en local');
  backend.team.expire(ACCOUNTS.EDITOR.id);
  await refocus(page);
  const dialog = page.getByTestId('reauth-dialog');
  await expect(dialog.getByRole('heading', { name: 'Tu sesión expiró por seguridad' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await shot(page, `sesion-caducada-dialogo-${device}.png`);

  // Sin red y descartado: los datos siguen abiertos y no insiste.
  await context.setOffline(true);
  await dialog.getByRole('button', { name: 'Continuar sin conexión' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(gate(page)).toHaveCount(0);
  await goToProposals(page);
  await expect(page.getByText('Clínica editada en local').filter({ visible: true }).first()).toBeVisible();
  if (!(await isMobileShell(page))) await expect(page.getByTestId('session-status-indicator')).toBeVisible();
  await shot(page, `sesion-caducada-local-${device}.png`);

  // Al reconectar vuelve a pedirla; al entrar, lo pendiente sube.
  backend.pushDown = false;
  await context.setOffline(false);
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/^Contraseña de/).fill(ACCOUNTS.EDITOR.password);
  await dialog.getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => [...backend.projects.values()].some((project) => project.client.name === 'Clínica editada en local')).toBe(true);
  expectSyntheticNetworkOnly(backend);
});

for (const theme of ['light', 'dark'] as const) {
  test(`cuenta suspendida: se bloquea, se explica y vuelve al reactivarla (${theme})`, async ({ page }, testInfo) => {
    const device = isMobileProject(testInfo) ? 'movil-390' : 'pc-1440';
    const backend = await installMockBackend(page);
    await seedStorage(page, { theme });
    await openApp(page, ACCOUNTS.EDITOR);
    await editOffline(page, backend, 'Clínica pendiente');
    backend.team.suspend(ACCOUNTS.EDITOR.id);
    await refocus(page);
    await expect(page.getByRole('heading', { name: 'Tu cuenta está suspendida' })).toBeVisible();
    await expect(gate(page)).toContainText(ACCOUNTS.EDITOR.email);
    await expect(gate(page)).toContainText('1 cambio sin sincronizar');
    await expect(page.getByText('Clínica pendiente')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await shot(page, `cuenta-suspendida-${device}-${theme}.png`);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Tu cuenta está suspendida' })).toBeVisible();

    backend.team.reactivate(ACCOUNTS.EDITOR.id);
    backend.pushDown = false;
    await page.getByRole('button', { name: 'Iniciar sesión' }).click();
    await expect(page.getByLabel('Correo')).toHaveValue(ACCOUNTS.EDITOR.email);
    await login(page, ACCOUNTS.EDITOR);
    await expect.poll(() => [...backend.projects.values()].some((project) => project.client.name === 'Clínica pendiente')).toBe(true);
    expectSyntheticNetworkOnly(backend);
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`cerrar sesión sin red en un equipo ya configurado: la puerta pide internet para entrar, no para configurarlo (${theme})`, async ({ page, context }, testInfo) => {
    const backend = await installMockBackend(page);
    await seedStorage(page, { theme });
    await page.goto('/');
    await waitForSplash(page);
    await expect(gate(page)).toBeVisible();
    await context.setOffline(true);
    await expect(gate(page).getByRole('alert')).toHaveText('Sin conexión: la primera configuración necesita internet.');
    await context.setOffline(false);
    await expect(gate(page)).toContainText('El primer inicio de sesión necesita internet.');
    await login(page, ACCOUNTS.EDITOR);
    await openAccountSettings(page, ACCOUNTS.EDITOR);
    await context.setOffline(true);
    await page.locator('#sec-cuenta').getByRole('button', { name: 'Cerrar Sesión' }).click();
    await expect(gate(page).getByRole('alert')).toHaveText('Sin conexión: para iniciar sesión necesitas internet.');
    await expect(gate(page)).not.toContainText('primera configuración');
    await expectNoHorizontalOverflow(page);
    await shot(page, `puerta-sin-red-tras-cerrar-${isMobileProject(testInfo) ? '390' : '1440'}-${theme === 'dark' ? 'oscuro' : 'claro'}.png`);
    // Con red, en el mismo equipo: tampoco es un primer inicio.
    await context.setOffline(false);
    await expect(gate(page).getByRole('alert')).toHaveCount(0);
    await expect(gate(page)).not.toContainText('primer inicio');
    await shot(page, `puerta-con-red-tras-cerrar-${isMobileProject(testInfo) ? '390' : '1440'}-${theme === 'dark' ? 'oscuro' : 'claro'}.png`);
    expectSyntheticNetworkOnly(backend);
  });
}
