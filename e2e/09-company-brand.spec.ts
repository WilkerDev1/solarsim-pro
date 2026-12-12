/**
 * «Empresa»: la barra de dos páginas y «Empresa y marca» en Chromium real con red sintética, en 1440 y 390 px.
 * ADMIN edita con CAS (guardar, restablecer, conflicto, sin conexión); EDITOR solo consulta.
 */
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, type SyntheticAccount } from './helpers/fixtures';
import { installMockBackend, type MockBackend } from './helpers/mockBackend';
import { expectNoHorizontalOverflow, expectSyntheticNetworkOnly, expectTouchTarget, isMobileProject, openApp, seedStorage, shot } from './helpers/app';
import { isMobileShell } from './helpers/navigation';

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
  await expect(page.getByTestId('brand-preview-header')).toContainText('809-111-2222');
  await shot(page, `empresa-admin-cambios-${tag(mobile)}.png`);
  const reset = page.getByRole('button', { name: 'Restablecer teléfono' });
  if (mobile) {
    for (const target of [reset, page.getByRole('button', { name: 'Guardar cambios' }), page.getByRole('button', { name: 'Descartar' }), page.getByRole('button', { name: 'Cuentas del equipo' }), field(page, 'Teléfono'), page.getByRole('button', { name: 'Quitar marca de agua' })])
      await expectTouchTarget(target);
  }
  await reset.click();
  await expect(field(page, 'Teléfono')).toHaveValue('+1 (809) 378-6590');
  await expect(page.getByText('· 1 cambio sin guardar')).toBeVisible();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Sincronizado · versión 7')).toBeVisible();
  expect(patches(backend)).toEqual([{ profile: { name: 'Electsun S.R.L.', slogan: 'Otro lema' }, baseVersion: 6 }]);

  // Quitar un logo lo envía vacío; «Restaurar valores de Electsun» lo devuelve con el lema y no toca las condiciones.
  await page.getByRole('button', { name: 'Quitar marca de agua' }).click();
  await expect(page.getByText('Sin marca de agua')).toBeVisible();
  await page.getByRole('button', { name: 'Restaurar valores de Electsun' }).click();
  await expect(field(page, 'Lema')).toHaveValue('El sol a tu favor');
  await expect(field(page, 'Condiciones de pago predeterminadas')).toHaveValue(TERMS);
  await expect(page.getByText('· 1 cambio sin guardar')).toBeVisible();

  // Salir con cambios pregunta; cancelar los conserva.
  await page.getByRole('button', { name: 'Cuentas del equipo' }).click();
  await page.getByRole('alertdialog').or(page.getByRole('dialog', { name: 'Descartar cambios' })).getByRole('button', { name: 'Cancelar' }).click();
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
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(field(page, 'Teléfono')).toHaveValue('809-111-2222');
  await page.getByRole('button', { name: 'Descartar', exact: true }).click();
  await page.getByRole('button', { name: 'Cuentas del equipo' }).click();
  await page.getByRole('button', { name: 'Empresa y marca' }).click();
  await expect(page.getByText('Sin sincronizar · versión 6')).toBeVisible();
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
