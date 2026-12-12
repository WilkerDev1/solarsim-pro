/**
 * «Empresa»: la barra de dos páginas y «Empresa y marca» en Chromium real con red sintética, en 1440 y 390 px.
 * ADMIN edita con CAS (guardar, restablecer, conflicto, sin conexión); EDITOR solo consulta.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { ACCOUNTS, type SyntheticAccount } from './helpers/fixtures';
import { installMockBackend, trailingToolResponses, type MockBackend } from './helpers/mockBackend';
import { expectHitArea, expectNoHorizontalOverflow, expectSyntheticNetworkOnly, expectTouchTarget, isMobileProject, openApp, seedStorage, sendChat, shot } from './helpers/app';
import { isMobileShell, openAssistantPanel } from './helpers/navigation';

const TERMS = '50 % de anticipo al aceptar la cotización, 40 % a la entrega de los equipos en obra y 10 % al completar la instalación y la puesta en marcha.';
const electsun = () => ({ version: 6, profile: { name: 'Electsun S.R.L.', rncOrId: '', defaultPaymentTerms: TERMS } });

async function openCompany(page: Page, account: SyntheticAccount, theme: 'light' | 'dark' = 'light'): Promise<MockBackend> {
  const backend = await installMockBackend(page, { organizationProfile: electsun() });
  await seedStorage(page, { theme });
  await openApp(page, account);
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: /^Empresa/ }).click();
  } else await page.getByTitle('Empresa y cuentas').click();
  await expect(page.getByRole('heading', { name: 'Empresa y marca', level: 1 })).toBeVisible();
  await expect(page.getByText('Sincronizado · versión 6')).toBeVisible();
  return backend;
}
/** El campo, no su botón «Restablecer …». */
const field = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const patches = (backend: MockBackend) => backend.api.filter((call) => call.method === 'PATCH' && call.path === '/api/organization/profile').map((call) => call.body);
/** Captura de la página entera: la ventana crece hasta el alto del contenido y vuelve a su tamaño. */
async function fullShot(page: Page, name: string): Promise<void> {
  const size = page.viewportSize()!;
  const extra = await page.locator('.company-center main').evaluate((main) => main.scrollHeight - main.clientHeight);
  await page.setViewportSize({ width: size.width, height: size.height + extra });
  await shot(page, name);
  await page.setViewportSize(size);
}
/** Va a otra vista como lo haría el usuario: la barra lateral o, en el móvil, el menú. */
async function navigateTo(page: Page, name: 'Clientes' | 'Papelera'): Promise<void> {
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  } else await (name === 'Clientes' ? page.getByRole('button', { name: 'Clientes', exact: true }) : page.getByTitle(/^Papelera de Reciclaje/)).click();
}
const leaveDialog = (page: Page) => page.getByRole('alertdialog', { name: 'Descartar cambios' });
const brandImage = (page: Page, name: string) => page.locator(`[data-brand-image="${name}"]`);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const tag = (mobile: boolean) => (mobile ? '390' : '1440');

test('ADMIN edita, restablece y guarda solo lo modificado', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const backend = await openCompany(page, ACCOUNTS.ADMIN);
  // La marca de fábrica aparece aunque el servidor no la envíe.
  await expect(field(page, 'Nombre comercial')).toHaveValue('ELECTSUN SRL');
  await expect(field(page, 'RNC (opcional)')).toHaveAttribute('placeholder', 'Sin RNC: no se imprime');
  await expect(page.locator('input[type="color"]')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await fullShot(page, `empresa-admin-claro-${tag(mobile)}.png`);

  await field(page, 'Teléfono').fill('809-111-2222');
  await field(page, 'Lema').fill('Otro lema');
  await expect(page.getByText('· 2 cambios sin guardar')).toBeVisible();
  await expect(page.getByTestId('brand-preview-cover')).toContainText('809-111-2222');
  await shot(page, `empresa-admin-cambios-${tag(mobile)}.png`);
  const reset = page.getByRole('button', { name: 'Restablecer teléfono' });
  if (mobile) {
    await field(page, 'Teléfono').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expectHitArea(reset);
    for (const target of [page.getByRole('button', { name: 'Guardar cambios' }), page.getByRole('button', { name: 'Descartar' }), page.getByRole('button', { name: 'Cuentas del equipo' }), field(page, 'Teléfono'), page.getByRole('button', { name: 'Quitar logo para fondo claro' })])
      await expectTouchTarget(target);
  }
  await reset.click();
  await expect(field(page, 'Teléfono')).toHaveValue('+1 (809) 378-6590');
  await expect(page.getByText('· 1 cambio sin guardar')).toBeVisible();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Sincronizado · versión 7')).toBeVisible();
  expect(patches(backend)).toEqual([{ profile: { name: 'Electsun S.R.L.', slogan: 'Otro lema' }, baseVersion: 6 }]);

  // Quitar un logo lo envía vacío; «Restaurar valores de Electsun» lo devuelve con el lema y no toca las condiciones.
  await page.getByRole('button', { name: 'Quitar logo para fondo claro' }).click();
  await expect(page.getByText('Sin logo', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Restaurar valores de Electsun' }).click();
  await expect(field(page, 'Lema')).toHaveValue('El sol a tu favor');
  await expect(field(page, 'Condiciones de pago predeterminadas')).toHaveValue(TERMS);
  await expect(page.getByText('· 1 cambio sin guardar')).toBeVisible();

  // Salir con cambios pregunta; cancelar los conserva.
  await page.getByRole('button', { name: 'Cuentas del equipo' }).click();
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(field(page, 'Lema')).toHaveValue('El sol a tu favor');
  await page.getByRole('button', { name: 'Descartar', exact: true }).click();
  await page.getByRole('button', { name: 'Cuentas del equipo' }).click();
  await expect(page.getByRole('button', { name: 'Crear cuenta' })).toBeVisible();
  await expect(page.getByText(ACCOUNTS.EDITOR.email)).toBeVisible();
  await expect(page.getByText(/invitaci|otras organizaciones/i)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await fullShot(page, `cuentas-provisional-admin-${tag(mobile)}.png`);
  expectSyntheticNetworkOnly(backend);
});

test('otro ADMIN guardó antes: los cambios se conservan y se guardan sobre la versión nueva', async ({ page }, testInfo) => {
  const backend = await openCompany(page, ACCOUNTS.ADMIN);
  await field(page, 'Teléfono').fill('809-111-2222');
  backend.organizationProfile.version = 7;
  Object.assign(backend.organizationProfile.profile, { phone: '809-333-4444', website: 'nuevo.example' });
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('alert')).toBeInViewport();
  await expect(page.getByRole('alert')).toContainText('Otra persona guardó la versión 7');
  await expect(page.getByRole('alert')).toContainText('También cambió: Teléfono');
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');
  await expect(field(page, 'Sitio web')).toHaveValue('nuevo.example');
  await shot(page, `empresa-conflicto-${tag(isMobileProject(testInfo))}.png`);
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Sincronizado · versión 8')).toBeVisible();
  expect(backend.organizationProfile.profile).toMatchObject({ phone: '809-111-2222', website: 'nuevo.example' });
  expectSyntheticNetworkOnly(backend);
});

test('sin conexión, ADMIN consulta sin editar y conserva lo escrito', async ({ page, context }, testInfo) => {
  await openCompany(page, ACCOUNTS.ADMIN);
  await field(page, 'Teléfono').fill('809-111-2222');
  await context.setOffline(true);
  await expect(page.getByText('Sin conexión · versión 6')).toBeVisible();
  await expect(field(page, 'Teléfono')).toHaveAttribute('readonly', '');
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');
  await expect(page.getByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
  await shot(page, `empresa-sin-conexion-${tag(isMobileProject(testInfo))}.png`);
  await context.setOffline(false);
  await expect(field(page, 'Teléfono')).toBeEditable();
  await expect(page.getByText('· 1 cambio sin guardar')).toBeVisible();

  // Con red pero sin respuesta del servidor: no se presenta como sincronizado y el guardado fallido conserva lo escrito.
  await page.route('**/api/organization/profile', (route) => route.abort());
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByRole('alert')).toContainText('No hay conexión con el servidor');
  await expect(page.getByText(/Failed to fetch/)).toHaveCount(0);
  await expect(page.getByText('Sin sincronizar · versión 6')).toBeVisible();
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');
  // «Reintentar» vuelve a guardar lo que no salió.
  await page.unroute('**/api/organization/profile');
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByText('Sincronizado · versión 7')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.route('**/api/organization/profile', (route) => route.abort());
  await field(page, 'Teléfono').fill('809-111-3333');
  await page.getByRole('button', { name: 'Descartar', exact: true }).click();
  await page.getByRole('button', { name: 'Cuentas del equipo' }).click();
  await page.getByRole('button', { name: 'Empresa y marca' }).click();
  await expect(page.getByText('Sin sincronizar · versión 7')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
});

test('EDITOR consulta la marca y su segunda página es «Mi cuenta»', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const backend = await openCompany(page, ACCOUNTS.EDITOR, 'dark');
  await expect(page.getByText('Sin RNC · no se imprime')).toBeVisible();
  await expect(page.locator('.company-center main').locator('input, textarea')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Guardar cambios|Reemplazar|Restaurar|Restablecer/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cuentas del equipo' })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await fullShot(page, `empresa-editor-oscuro-${tag(mobile)}.png`);
  await page.getByRole('button', { name: 'Mi cuenta' }).click();
  await expect(page.locator('.company-center main')).toContainText(ACCOUNTS.EDITOR.email);
  await shot(page, `mi-cuenta-provisional-${tag(mobile)}.png`);
  expect(patches(backend)).toEqual([]);
  expectSyntheticNetworkOnly(backend);
});

test('ADMIN en el tema oscuro, sin desborde en el mínimo de escritorio', async ({ page }, testInfo) => {
  await openCompany(page, ACCOUNTS.ADMIN, 'dark');
  if (!isMobileProject(testInfo)) {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 1024, height: 700 });
    const main = await page.locator('.company-center main').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(main, 'sin desplazamiento horizontal a 1024 px').toBeLessThanOrEqual(0);
    await fullShot(page, 'empresa-admin-oscuro-1024.png');
    await page.setViewportSize(size);
  }
  await fullShot(page, `empresa-admin-oscuro-${tag(isMobileProject(testInfo))}.png`);
});

test('salir por la navegación principal, el asistente o recargando pregunta si hay cambios', async ({ page }, testInfo) => {
  const backend = await openCompany(page, ACCOUNTS.ADMIN);
  await field(page, 'Teléfono').fill('809-111-2222');
  await navigateTo(page, 'Clientes');
  await expect(leaveDialog(page)).toBeVisible();
  await expect(leaveDialog(page)).toContainText('«Empresa y marca»');
  if (isMobileProject(testInfo)) await shot(page, 'empresa-salir-con-cambios-390.png');
  else await shot(page, 'empresa-salir-con-cambios-1440.png');
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');
  // La papelera cambia dos cosas a la vez: cancelar deja las dos como estaban.
  await navigateTo(page, 'Papelera');
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');
  await expect(page.getByText('· 1 cambio sin guardar')).toBeVisible();

  // El asistente navega por la misma guarda.
  backend.setGeminiScript(({ body }) => (trailingToolResponses(body).length ? [{ text: 'Listo.' }] : [{ functionCall: { name: 'navigate_app_view', args: { view: 'clients-hub' } } }]));
  await openAssistantPanel(page);
  await sendChat(page, 'Abre los clientes');
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');

  // Recargar: el aviso del navegador.
  const unload = page.waitForEvent('dialog');
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  const prompt = await unload;
  expect(prompt.type()).toBe('beforeunload');
  await prompt.dismiss();
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');

  await navigateTo(page, 'Clientes');
  await leaveDialog(page).getByRole('button', { name: 'Descartar' }).click();
  await expect(page.locator('.company-center')).toHaveCount(0);
  await expect(page.locator('.clients-hub')).toBeVisible();
  // Ya sin cambios, nada pregunta.
  await navigateTo(page, 'Papelera');
  await expect(leaveDialog(page)).toHaveCount(0);
  await expect(page.locator('.clients-hub')).toHaveCount(0);
  expect(patches(backend)).toEqual([]);
});

test('una cuenta a medio crear también pregunta antes de perderse', async ({ page }) => {
  await openCompany(page, ACCOUNTS.ADMIN);
  await page.getByRole('button', { name: 'Cuentas del equipo' }).click();
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await page.getByRole('textbox', { name: 'Nombre' }).fill('Persona nueva');
  await page.getByRole('button', { name: 'Empresa y marca' }).click();
  await expect(leaveDialog(page)).toContainText('«Cuentas del equipo»');
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('textbox', { name: 'Nombre' })).toHaveValue('Persona nueva');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Empresa y marca' }).click();
  await expect(page.getByRole('heading', { name: 'Empresa y marca', level: 1 })).toBeVisible();
});

test('restablecer no mueve el formulario ni pierde el foco', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  await openCompany(page, ACCOUNTS.ADMIN);
  const top = async (target: ReturnType<typeof field>) => (await target.boundingBox())!.y;
  await field(page, 'Teléfono').scrollIntoViewIfNeeded();
  const before = await top(field(page, 'Teléfono'));
  await field(page, 'Teléfono').fill('809-111-2222');
  expect(Math.abs((await top(field(page, 'Teléfono'))) - before), 'el campo no salta mientras se escribe').toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Restablecer teléfono' }).press('Enter');
  await expect(field(page, 'Teléfono')).toBeFocused();
  await expect(field(page, 'Teléfono')).toHaveValue('+1 (809) 378-6590');

  // Imágenes: «Restablecer» va con las acciones y el recuadro no se mueve. La marca de agua no se puede quitar.
  await expect(page.getByRole('button', { name: 'Quitar marca de agua' })).toHaveCount(0);
  const logo = brandImage(page, 'logoBase64');
  const frame = logo.locator('.cb-image');
  await frame.scrollIntoViewIfNeeded();
  const frameTop = (await frame.boundingBox())!.y - (await logo.boundingBox())!.y;
  const height = (await logo.boundingBox())!.height;
  await logo.locator('input[type="file"]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PNG });
  const restore = page.getByRole('button', { name: 'Restablecer logo para fondo claro' });
  await expect(restore).toBeVisible();
  if (mobile) await expectTouchTarget(restore);
  expect((await frame.boundingBox())!.y - (await logo.boundingBox())!.y).toBeCloseTo(frameTop, 0);
  expect((await logo.boundingBox())!.height).toBeCloseTo(height, 0);
  expect((await frame.boundingBox())!.y).toBeCloseTo((await brandImage(page, 'logoOnDark').locator('.cb-image').boundingBox())!.y, 0);
  await page.getByRole('button', { name: 'Quitar logo para fondo claro' }).press('Enter');
  await expect(logo.locator('input[type="file"]')).toBeFocused();
  await restore.press('Enter');
  await expect(logo.locator('input[type="file"]')).toBeFocused();

  // El contenido manda, no la extensión.
  await logo.locator('input[type="file"]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('<html>no soy una imagen</html>') });
  await expect(page.getByRole('alert')).toContainText('Usa una imagen PNG, JPEG o WebP');
  await expect(page.getByText(/cambios? sin guardar/)).toHaveCount(0);
});

test('textos largos: la dirección se ve entera, la vista previa no se rompe y la barra no se desborda', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const account = ACCOUNTS.ADMIN;
  const name = account.name;
  account.name = 'María Altagracia de los Ángeles Fernández-Rodríguez y Santana del Orbe Villanueva de la Concepción';
  try {
    await openCompany(page, account);
    const hidden = () => field(page, 'Dirección').evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(await hidden(), 'la dirección de fábrica cabe').toBeLessThanOrEqual(0);
    await field(page, 'Dirección').fill('Avenida Winston Churchill esquina Gustavo Mejía Ricart, Torre Empresarial, Piso 12, Suite 1204-B, Ensanche Piantini, Santo Domingo, Distrito Nacional, República Dominicana, código postal 10148');
    expect(await hidden(), 'y crece con una más larga').toBeLessThanOrEqual(0);
    await expect(page.getByTestId('brand-preview-header')).toContainText('Avenida Winston Churchill');

    await page.getByRole('button', { name: 'Quitar logo para fondo claro' }).click();
    await field(page, 'Nombre comercial').fill('Electsun Energía Solar Fotovoltaica e Ingeniería Eléctrica Integral del Caribe Dominicano');
    await field(page, 'Lema').fill('El sol a tu favor, todos los días del año, con la energía más limpia y el mejor servicio de toda la República Dominicana');
    const widths = await page.locator('.cb-sheet-band').evaluate((band) => [...band.children].map((child) => child.getBoundingClientRect().width));
    expect(widths[0], 'la columna del cliente conserva su sitio').toBeGreaterThan(110);
    for (const id of ['header', 'cover', 'quote']) {
      const cut = await page.getByTestId(`brand-preview-${id}`).evaluate((sheet) => {
        const box = sheet.getBoundingClientRect();
        return [...sheet.querySelectorAll('span, strong')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.bottom > box.bottom + 1 || r.right > box.right + 1); }).map((el) => el.textContent);
      });
      expect(cut, `${id}: nada se corta`).toEqual([]);
    }
    await expectNoHorizontalOverflow(page);
    if (!mobile) {
      await page.setViewportSize({ width: 1024, height: 700 });
      const tabs = (await page.locator('.cb-tabs').boundingBox())!;
      const last = (await page.getByRole('button', { name: 'Cuentas del equipo' }).boundingBox())!;
      const user = (await page.locator('.cb-user').boundingBox())!;
      expect(last.x + last.width, 'la pestaña no sale de su barra').toBeLessThanOrEqual(tabs.x + tabs.width + 1);
      expect(user.x, 'ni la tapa la cuenta').toBeGreaterThanOrEqual(last.x + last.width);
      expect(user.x + user.width).toBeLessThanOrEqual(1024);
    }
  } finally { account.name = name; }
});

test('el motivo de solo lectura no tapa el título ni las pestañas', async ({ page }, testInfo) => {
  await openCompany(page, ACCOUNTS.EDITOR);
  const tip = page.getByRole('button', { name: 'Quién puede cambiar la marca' });
  await (isMobileProject(testInfo) ? tip.click() : tip.hover());
  const tooltip = page.getByRole('tooltip', { name: 'Solo un administrador modifica la marca.' }).or(page.locator('[role="tooltip"].visible'));
  await expect(tooltip.first()).toBeVisible();
  const box = (await tooltip.first().boundingBox())!;
  const title = (await page.getByRole('heading', { name: 'Empresa y marca', level: 1 }).boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
});

test('la sesión que expira al guardar se explica como sesión, no como error', async ({ page }) => {
  await openCompany(page, ACCOUNTS.ADMIN);
  await field(page, 'Teléfono').fill('809-111-2222');
  await page.route('**/api/organization/profile', (route) => (route.request().method() === 'PATCH' ? route.fulfill({ status: 401, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"No autorizado"}' }) : route.fallback()));
  await page.route('**/api/auth/refresh', (route) => route.fulfill({ status: 401, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"No autorizado"}' }));
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.locator('.cb-message')).toContainText('Tu sesión expiró por seguridad');
  await expect(page.locator('.cb-message-error')).toHaveCount(0);
  await expect(page.getByText('La sesión cambió.')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Teléfono', exact: true, includeHidden: true })).toHaveValue('809-111-2222');
});

// ── Salidas que cierran la sesión o la app ─────────────────────────────────────────────────────────────────────────────
async function openProfileSettings(page: Page, section: 'cuenta' | 'integraciones' = 'cuenta'): Promise<Locator> {
  if (await isMobileShell(page)) {
    await page.getByRole('button', { name: 'Abrir menú de navegación' }).click();
    await page.getByRole('dialog', { name: 'Navegación' }).getByRole('button', { name: new RegExp(ACCOUNTS.ADMIN.name) }).click();
    await page.locator(`[data-settings-shell="mobile"] button[data-section="${section}"]`).click();
  } else {
    await page.getByTitle('Centro de Configuración').click();
    await page.locator('[data-settings-shell="desktop"]').getByRole('button', { name: section === 'cuenta' ? 'Cuenta y perfiles' : 'IA e integraciones' }).click();
  }
  return page.locator('[data-settings-shell]');
}
async function closeSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  if (await page.locator('[data-settings-shell]').isVisible()) await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-shell]')).toBeHidden();
}

for (const expired of [false, true]) test(`${expired ? '«Iniciar con otra cuenta»' : '«Cerrar Sesión»'} pregunta antes de perder lo escrito`, async ({ page }) => {
  await openCompany(page, ACCOUNTS.ADMIN);
  await field(page, 'Teléfono').fill('809-111-2222');
  if (expired) {
    const denied = { status: 401, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"error":"No autorizado"}' };
    await page.route('**/api/auth/refresh', (route) => route.fulfill(denied));
    await page.route('**/api/organization/profile', (route) => (route.request().method() === 'PATCH' ? route.fulfill(denied) : route.fallback()));
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await page.getByTestId('reauth-dialog').getByRole('button', { name: 'Continuar sin conexión' }).click();
  }
  const button = () => page.getByRole('button', { name: expired ? 'Iniciar con otra cuenta' : 'Cerrar Sesión' });
  await openProfileSettings(page);
  await button().click();
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(button()).toBeVisible();
  await closeSettings(page);
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');
  await openProfileSettings(page);
  await button().click();
  await leaveDialog(page).getByRole('button', { name: 'Descartar' }).click();
  await expect(button()).toHaveCount(0);
});

test('salir con el guardado en vuelo espera su resultado y solo pregunta si falla', async ({ page }) => {
  const backend = await openCompany(page, ACCOUNTS.ADMIN);
  let release!: (outcome: 'ok' | 'fail') => void;
  let arrived!: () => void;
  const hold = () => { const sent = new Promise<void>((resolve) => { arrived = resolve; }); return sent; };
  await page.route('**/api/organization/profile', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const outcome = new Promise<'ok' | 'fail'>((resolve) => { release = resolve; });
    arrived();
    return (await outcome) === 'ok' ? route.fallback() : route.abort();
  });

  // Falla: entonces sí hay algo que descartar, y se pregunta después de saberlo.
  await field(page, 'Teléfono').fill('809-111-2222');
  let sent = hold();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await sent;
  await page.getByRole('button', { name: 'Cuentas del equipo' }).click();
  await page.waitForTimeout(300);
  await expect(leaveDialog(page), 'con el PATCH en camino no se ofrece descartar').toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Guardando…' })).toBeVisible();
  release('fail');
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');

  // Termina bien: sale sin preguntar y lo guardado, guardado está.
  sent = hold();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await sent;
  await navigateTo(page, 'Clientes');
  await page.waitForTimeout(300);
  await expect(leaveDialog(page)).toHaveCount(0);
  await expect(page.locator('.company-center')).toHaveCount(1);
  release('ok');
  await expect(page.locator('.clients-hub')).toBeVisible();
  await expect(leaveDialog(page)).toHaveCount(0);
  expect(backend.organizationProfile).toMatchObject({ version: 7, profile: { phone: '809-111-2222' } });
});

/** La web con un puente de Electron de mentira: monta el actualizador y, como en el escritorio, deja cambiar de servidor. */
async function pretendDesktop(page: Page): Promise<void> {
  await page.evaluate(() => {
    const calls: string[] = [];
    let notify: (info: unknown) => void = () => {};
    Object.assign(window, { updaterCalls: calls, notifyUpdate: (info: unknown) => notify(info) });
    const warned = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    const bridge: Partial<NonNullable<Window['electronAPI']>> = {
      getAppVersion: async () => '1.0.0',
      getPlatformInfo: async () => ({ platform: 'linux', isAppImage: false, isArchLinux: false, isDebian: true }),
      onUpdateStatus: (callback) => { notify = callback as never; return () => {}; },
      checkForUpdates: async () => ({ success: true }),
      quitAndInstall: async () => { calls.push(`instalar:${warned() ? 'avisa' : 'sin aviso'}`); return { success: true }; },
      // Como Polkit: no termina hasta que el usuario responde.
      installLinuxPackage: () => { calls.push(`paquete:${warned() ? 'avisa' : 'sin aviso'}`); return new Promise((resolve) => { Object.assign(window, { cancelPolkit: () => resolve({ success: false, error: 'Autorización cancelada' }) }); }); },
    };
    window.electronAPI = bridge as never;
  });
  // El puente apareció con la app abierta: cambiar el tema (y volver) pinta `App` de nuevo y monta el actualizador.
  for (let i = 0; i < 2; i++) await page.getByTitle(/tema|modo (claro|oscuro)/i).first().click();
}
const notifyUpdate = (page: Page, info: unknown) => page.evaluate((value) => (window as unknown as { notifyUpdate: (info: unknown) => void }).notifyUpdate(value), info);

test('cambiar de servidor pregunta antes de perder lo escrito', async ({ page }, testInfo) => {
  test.skip(isMobileProject(testInfo), 'La web tiene el servidor fijado por el despliegue; solo el escritorio lo cambia.');
  await openCompany(page, ACCOUNTS.ADMIN);
  await pretendDesktop(page);
  await field(page, 'Teléfono').fill('809-111-2222');
  await page.route('https://otro.invalid/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }, body: '{"status":"ok"}' }));
  const url = page.getByPlaceholder('https://solarsim.electsun.net');
  await openProfileSettings(page, 'integraciones');
  const before = await url.inputValue();
  await url.fill('https://otro.invalid');
  await page.getByRole('button', { name: 'Ping' }).click();
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await expect(url).toHaveValue(before);
  await closeSettings(page);
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');
  await expect(page.getByText('· 1 cambio sin guardar')).toBeVisible();
});

for (const theme of ['light', 'dark'] as const) test(`el botón pulsado dice que espera a que termine el guardado (${theme === 'dark' ? 'oscuro' : 'claro'})`, async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const suffix = `${theme === 'dark' ? 'oscuro' : 'claro'}-${tag(mobile)}.png`;
  await openCompany(page, ACCOUNTS.ADMIN, theme);
  if (!mobile) await pretendDesktop(page);
  let release!: () => void;
  await page.route('**/api/organization/profile', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    await new Promise<void>((resolve) => { release = resolve; });
    return route.abort();
  });
  const waiting = page.getByRole('button', { name: 'Esperando a que termine el guardado…' });
  const waitsThenAsks = async (press: Locator, name: string) => {
    await press.click();
    await expect(waiting).toBeVisible();
    await expect(leaveDialog(page)).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await shot(page, `${name}-${suffix}`);
    release();
    await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
    await expect(waiting).toHaveCount(0);
    await expect(press).toBeVisible();
  };
  await field(page, 'Teléfono').fill('809-111-2222');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await openProfileSettings(page);
  await waitsThenAsks(page.getByRole('button', { name: 'Cerrar Sesión' }), 'empresa-esperando-guardado-ajustes');
  if (mobile) return;
  await closeSettings(page);
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await page.getByTitle('Buscar Actualizaciones de Software').click();
  await notifyUpdate(page, { state: 'downloaded', version: '9.9.9' });
  await waitsThenAsks(page.getByRole('button', { name: 'Reiniciar e Instalar Ahora' }), 'empresa-esperando-guardado-actualizar');
});

test('instalar una actualización pregunta antes de lanzar el instalador', async ({ page }, testInfo) => {
  test.skip(isMobileProject(testInfo), 'El actualizador es del escritorio.');
  await openCompany(page, ACCOUNTS.ADMIN);
  await field(page, 'Teléfono').fill('809-111-2222');
  await pretendDesktop(page);
  await field(page, 'Teléfono').fill('809-111-3333');
  const calls = () => page.evaluate(() => (window as unknown as { updaterCalls: string[] }).updaterCalls);
  const notify = (info: unknown) => notifyUpdate(page, info);
  await page.getByTitle('Buscar Actualizaciones de Software').click();

  // Linux: descarga, instala y reinicia con un solo botón. Si falla, la app sigue y el borrador continúa protegido.
  await notify({ state: 'available', version: '9.9.9' });
  const deb = page.getByRole('button', { name: /Debian|\.deb|Instalar/i }).first();
  await deb.click();
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  expect(await calls()).toEqual([]);
  await deb.click();
  await leaveDialog(page).getByRole('button', { name: 'Descartar' }).click();
  await expect.poll(calls).toEqual(['paquete:avisa']);

  // Mientras descarga y espera la contraseña la app sigue abierta: cerrar el modal, seguir escribiendo y salir pregunta.
  await notify({ state: 'installing', version: '9.9.9' });
  await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await field(page, 'Teléfono').fill('809-111-4444');
  await navigateTo(page, 'Clientes');
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Cuentas del equipo' }).click();
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  await page.evaluate(() => (window as unknown as { cancelPolkit: () => void }).cancelPolkit());
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-4444');

  // Windows: ya descargada.
  await page.getByTitle(/^Actualiza|Buscar Actualizaciones de Software/).first().click();
  await notify({ state: 'downloaded', version: '9.9.9' });
  const install = page.getByRole('button', { name: 'Reiniciar e Instalar Ahora' });
  await install.click();
  await shot(page, 'empresa-instalar-con-cambios-1440.png');
  await leaveDialog(page).getByRole('button', { name: 'Cancelar' }).click();
  expect(await calls()).toEqual(['paquete:avisa']);
  await install.click();
  await leaveDialog(page).getByRole('button', { name: 'Descartar' }).click();
  // Con el aviso del renderer puesto: al cerrar para instalar, quien no pregunta es el proceso principal (testElectronQuitLifecycle).
  await expect.poll(calls).toEqual(['paquete:avisa', 'instalar:avisa']);
  await expect(leaveDialog(page)).toHaveCount(0);
});
