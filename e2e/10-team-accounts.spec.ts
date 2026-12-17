/**
 * «Cuentas del equipo» (ADMIN) y «Mi cuenta» (los demás) en Chromium real, en 1440 y 390 px, contra el gestor de cuentas
 * sintético con el contrato de `shared/accounts.ts`: contraseña temporal una sola vez, CAS, estados y solo lectura.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { SeedAccount } from '../src/tests/support/syntheticTeamServer';
import { ACCOUNTS } from './helpers/fixtures';
import { installMockBackend, type MockBackend } from './helpers/mockBackend';
import { expectHitArea, gate, expectNoHorizontalOverflow, expectSyntheticNetworkOnly, expectTouchTarget, isMobileProject, openApp, seedStorage, shot } from './helpers/app';
import { fullShot, openCompany } from './helpers/navigation';

const ago = (days: number, hour: number, minute: number) => { const date = new Date(); date.setDate(date.getDate() - days); date.setHours(hour, minute, 0, 0); return date.toISOString(); };
const mail = (name: string) => `${name}@e2e-solarsim.invalid`;
const TEAM: SeedAccount[] = [
  { id: ACCOUNTS.ADMIN.id, name: 'Rafael Almonte Guzmán', email: ACCOUNTS.ADMIN.email, role: 'ADMIN', phone: '+1 (809) 555-0142', jobTitle: 'Gerente general' },
  { id: 'u-yokasta', name: 'Yokasta Méndez Peralta', email: mail('yokasta.mendez'), role: 'ADMIN', lastLoginAt: ago(1, 17, 42) },
  { id: ACCOUNTS.EDITOR.id, name: 'Luis Ángel Batista', email: ACCOUNTS.EDITOR.email, role: 'EDITOR', phone: '+1 (809) 555-0177', jobTitle: 'Asesor comercial', lastLoginAt: ago(3, 11, 5) },
  { id: ACCOUNTS.LECTOR.id, name: 'Carolina Ventura Rosario', email: ACCOUNTS.LECTOR.email, role: 'EDITOR', jobTitle: 'Asesora comercial', mustChangePassword: true, createdAt: ago(0, 0, 2) },
  { id: 'u-junior', name: 'Junior Castillo Reyes', email: mail('junior.castillo'), role: 'EDITOR', isActive: false, lastLoginAt: '2026-11-14T15:00:00.000Z' },
];
const LUIS = 'Luis Ángel Batista';

async function openAccounts(page: Page, role: 'ADMIN' | 'EDITOR' = 'ADMIN', theme: 'light' | 'dark' = 'light'): Promise<MockBackend> {
  const backend = await installMockBackend(page, { team: TEAM });
  await seedStorage(page, { theme });
  await openApp(page, ACCOUNTS[role]);
  await openCompany(page);
  const title = role === 'ADMIN' ? 'Cuentas del equipo' : 'Mi cuenta';
  await page.locator('.cb-tabs').getByRole('button', { name: title }).click();
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
  if (role === 'ADMIN') await expect(page.getByText('5 cuentas · 4 con acceso · 1 suspendida')).toBeVisible();
  else await expect(page.getByText('Asesor comercial')).toBeVisible();
  return backend;
}
/** Fila de la tabla o tarjeta del móvil. */
const row = (page: Page, name: string) => page.locator('.ac-table tbody tr, .ac-cards li').filter({ hasText: name });
const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name });
const confirm = (page: Page, name: string) => page.getByRole('alertdialog', { name });
const tag = (mobile: boolean) => (mobile ? '390' : '1440');
async function action(page: Page, name: string, item: RegExp): Promise<void> {
  await row(page, name).getByRole('button', { name: `Acciones para ${name}` }).click();
  await page.getByRole('menuitem', { name: item }).click();
}
/** «Listo» sin haber copiado la contraseña temporal pregunta, como × y Escape. */
async function doneWithoutCopying(page: Page, shown: Locator): Promise<void> {
  await shown.getByRole('button', { name: 'Listo' }).click();
  const question = confirm(page, 'Cerrar sin copiar');
  await question.getByRole('button', { name: 'Cancelar' }).click();
  await expect(shown).toBeVisible();
  await shown.getByRole('button', { name: 'Listo' }).click();
  await question.getByRole('button', { name: 'Cerrar' }).click();
  await expect(shown).toHaveCount(0);
}
/** La contraseña temporal no queda en el almacenamiento del navegador ni en la página. */
async function expectNotKept(page: Page, secret: string): Promise<void> {
  const kept = await page.evaluate(async (value) => {
    const databases = (await indexedDB.databases?.()) ?? [];
    let found = [localStorage, sessionStorage].some((storage) => Object.keys(storage).some((key) => storage.getItem(key)?.includes(value)));
    for (const { name } of databases) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const open = indexedDB.open(name!); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
      for (const store of db.objectStoreNames) {
        const rows = await new Promise<unknown[]>((resolve) => { const all = db.transaction(store).objectStore(store).getAll(); all.onsuccess = () => resolve(all.result); all.onerror = () => resolve([]); });
        found ||= JSON.stringify(rows).includes(value);
      }
      db.close();
    }
    return found || document.documentElement.outerHTML.includes(value) || [...document.querySelectorAll('input')].some((input) => input.value.includes(value));
  }, secret);
  expect(kept, 'la contraseña temporal no se conserva').toBe(false);
}

test('la lista: estados, búsqueda, filtros y menú de una fila', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const backend = await openAccounts(page);
  await expect(row(page, 'Rafael Almonte Guzmán')).toContainText('(tú)');
  await expect(row(page, 'Rafael Almonte Guzmán').getByRole('button', { name: /^Acciones/ })).toHaveCount(0);
  await expect(row(page, 'Carolina Ventura Rosario')).toContainText('Pendiente de primer acceso');
  await expect(row(page, 'Carolina Ventura Rosario')).toContainText(/Creada hoy, 0:02/);
  await expect(row(page, 'Junior Castillo Reyes')).toContainText('Suspendida');
  await expect(row(page, 'Yokasta Méndez Peralta')).toContainText('Ayer, 17:42');
  await expect(page.getByText(/invitaci|otras organizaciones|crear organización/i)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await fullShot(page, `cuentas-admin-claro-${tag(mobile)}.png`);

  const more = row(page, LUIS).getByRole('button', { name: `Acciones para ${LUIS}` });
  await more.scrollIntoViewIfNeeded();
  if (mobile) {
    for (const target of [more, page.getByRole('button', { name: 'Crear cuenta' }), page.getByRole('searchbox', { name: 'Buscar cuenta' }), page.getByRole('combobox', { name: 'Filtrar por rol' }), page.getByRole('button', { name: 'Editar datos' })]) await expectTouchTarget(target);
    await expectHitArea(page.getByRole('button', { name: 'Cómo se cambia tu cuenta' }));
  }
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem').first()).toBeFocused();
  await expect(page.getByRole('menuitem')).toHaveText([/Editar datos/, /Restablecer contraseña/, /Rol y permisos/, /Suspender/, /Quitar acceso/]);
  const menu = (await page.getByRole('menu').boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(viewport.width);
  expect(menu.y + menu.height).toBeLessThanOrEqual(viewport.height);
  if (mobile) await expectTouchTarget(page.getByRole('menuitem').first());
  await shot(page, `cuentas-menu-y-suspendida-${tag(mobile)}.png`);
  await page.getByRole('menuitem').first().focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: /Quitar acceso/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(more).toBeFocused();

  await page.getByRole('searchbox', { name: 'Buscar cuenta' }).fill('mendez');
  await expect(row(page, 'Yokasta Méndez Peralta')).toBeVisible();
  await expect(row(page, LUIS)).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Filtrar por rol' }).selectOption('EDITOR');
  await expect(page.getByText('Ninguna cuenta coincide con la búsqueda.')).toBeVisible();
  await page.getByRole('button', { name: 'Quitar filtros' }).click();
  await page.getByRole('combobox', { name: 'Filtrar por estado' }).selectOption('suspended');
  await expect(row(page, 'Junior Castillo Reyes')).toBeVisible();
  await expect(row(page, 'Yokasta Méndez Peralta')).toHaveCount(0);
  expectSyntheticNetworkOnly(backend);
});

test('crear una cuenta enseña la contraseña temporal una sola vez', async ({ page, context }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const backend = await openAccounts(page);
  await page.evaluate(() => navigator.clipboard.writeText('lo que ya tenía copiado'));
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  const form = dialog(page, 'Crear cuenta');
  await expect(form.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
  await shot(page, `crear-cuenta-claro-${tag(mobile)}.png`);
  await form.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(form.getByRole('textbox', { name: 'Nombre' })).toBeFocused();
  await expect(form.getByRole('textbox', { name: 'Nombre' })).toHaveAttribute('aria-invalid', 'true');

  await form.getByRole('textbox', { name: 'Nombre' }).fill('María Polanco');
  await form.getByRole('textbox', { name: 'Correo' }).fill(ACCOUNTS.EDITOR.email);
  await form.getByRole('textbox', { name: 'Cargo' }).fill('Ingeniera');
  await form.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(form.getByRole('alert')).toContainText('Ese correo ya pertenece a otra cuenta del equipo.');
  await expect(form.getByRole('textbox', { name: 'Correo' })).toBeFocused();
  backend.team.retiredEmails.add(mail('retirada'));
  await form.getByRole('textbox', { name: 'Correo' }).fill(mail('retirada'));
  await form.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(form.getByRole('alert')).toContainText('Pide a quien opera el servidor');
  await expect(form.getByRole('textbox', { name: 'Nombre' })).toHaveValue('María Polanco');
  await shot(page, `crear-cuenta-correo-retirado-${tag(mobile)}.png`);
  await form.getByRole('textbox', { name: 'Correo' }).fill(mail('maria.polanco'));
  await form.getByRole('combobox', { name: 'Rol' }).selectOption('LECTOR');
  await form.getByRole('button', { name: 'Crear cuenta' }).click();

  const created = dialog(page, 'Cuenta creada');
  const secret = backend.team.issued[0];
  await expect(created.getByRole('textbox', { name: 'Contraseña temporal' })).toHaveValue(secret);
  expect(await created.getByRole('textbox', { name: 'Contraseña temporal' }).evaluate((input) => input.scrollWidth - input.clientWidth), 'se lee entera').toBeLessThanOrEqual(0);
  await expect(created).toContainText(`${mail('maria.polanco')} · Lector · Ingeniera`);
  expect(await page.evaluate(() => navigator.clipboard.readText()), 'no se copia sola').toBe('lo que ya tenía copiado');
  await shot(page, `contrasena-temporal-claro-${tag(mobile)}.png`);
  // Cerrar sin copiar pregunta; «Copiar» lo hace solo al pulsarlo.
  await created.getByRole('button', { name: 'Cerrar' }).click();
  await confirm(page, 'Cerrar sin copiar').getByRole('button', { name: 'Cancelar' }).click();
  await created.getByRole('button', { name: 'Copiar' }).click();
  await expect(created.getByText('Contraseña copiada al portapapeles.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);
  if (mobile) await expectTouchTarget(created.getByRole('button', { name: 'Listo' }));
  await created.getByRole('button', { name: 'Listo' }).click();
  await expect(created).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Crear cuenta' })).toBeFocused();
  await expect(row(page, 'María Polanco')).toContainText('Pendiente de primer acceso');
  await expect(page.getByText('6 cuentas · 5 con acceso · 1 suspendida')).toBeVisible();
  await page.waitForTimeout(1500); // el guardado local diferido
  await expectNotKept(page, secret);
  expect(backend.api.filter((call) => call.path === '/api/users' && call.method === 'POST').every((call) => !('password' in (call.body as object)))).toBe(true);
  expectSyntheticNetworkOnly(backend);
});

test('restablecer, suspender, reactivar, quitar acceso y cambiar el rol', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const backend = await openAccounts(page);
  await action(page, LUIS, /Restablecer contraseña/);
  await expect(confirm(page, 'Restablecer contraseña')).toContainText('se cerrarán sus sesiones');
  await shot(page, `restablecer-confirmacion-${tag(mobile)}.png`);
  await confirm(page, 'Restablecer contraseña').getByRole('button', { name: 'Cancelar' }).click();
  expect(backend.team.issued).toEqual([]);
  await action(page, LUIS, /Restablecer contraseña/);
  await confirm(page, 'Restablecer contraseña').getByRole('button', { name: 'Restablecer contraseña' }).click();
  const temporary = dialog(page, 'Contraseña restablecida');
  await expect(temporary.getByRole('textbox', { name: 'Contraseña temporal' })).toHaveValue(backend.team.issued[0]);
  // Con la temporal a la vista, recargar también avisa.
  const unload = page.waitForEvent('dialog');
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  await (await unload).dismiss();
  await doneWithoutCopying(page, temporary);
  await expect(row(page, LUIS)).toContainText('Restablecimiento pendiente');
  await expect(row(page, LUIS).getByRole('button', { name: /^Acciones/ })).toBeFocused();

  await action(page, LUIS, /Suspender/);
  await confirm(page, 'Suspender cuenta').getByRole('button', { name: 'Suspender' }).click();
  await expect(page.getByText(`La cuenta de ${LUIS} está suspendida.`)).toBeVisible();
  await expect(row(page, LUIS)).toContainText('Suspendida');
  await action(page, LUIS, /Reactivar/);
  await expect(page.getByText(`La cuenta de ${LUIS} está activa de nuevo.`)).toBeVisible();

  await action(page, LUIS, /Rol y permisos/);
  const role = dialog(page, `Rol y permisos de ${LUIS}`);
  await role.getByRole('radio', { name: /Administrador/ }).check();
  await expect(role).toContainText('El administrador tiene acceso completo');
  await shot(page, `cambiar-rol-${tag(mobile)}.png`);
  await role.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(`${LUIS} ahora es Administrador.`)).toBeVisible();
  expect(backend.team.accounts.get(ACCOUNTS.EDITOR.id)?.role).toBe('ADMIN');

  await action(page, 'Yokasta Méndez Peralta', /Quitar acceso/);
  await expect(confirm(page, 'Quitar acceso')).toContainText('Sus propuestas se quedan en Electsun');
  await confirm(page, 'Quitar acceso').getByRole('button', { name: 'Quitar acceso' }).click();
  await expect(page.getByText('Yokasta ya no tiene acceso. Su cuenta queda suspendida.')).toBeVisible();
  await expect(page.getByText('5 cuentas · 3 con acceso · 2 suspendidas')).toBeVisible();

  // Con un filtro que deja de incluir la fila, el foco pasa al resultado.
  await page.getByRole('combobox', { name: 'Filtrar por estado' }).selectOption('suspended');
  await action(page, 'Junior Castillo Reyes', /Reactivar/);
  await expect(page.getByText('La cuenta de Junior Castillo Reyes está activa de nuevo.')).toBeFocused();
  expectSyntheticNetworkOnly(backend);
});

/** Grupo de opciones de un módulo en la matriz «Permisos por módulo». */
const module = (scope: Locator, name: string) => scope.getByRole('radiogroup', { name: new RegExp(`^${name}`) });
const level = (scope: Locator, name: string, value: 'Sin acceso' | 'Ver' | 'Editar') => module(scope, name).getByRole('radio', { name: new RegExp(`^${value}`) });

test('rol y permisos: matriz por módulo, combinaciones bloqueadas, restablecer y conflicto', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const backend = await openAccounts(page);
  await action(page, LUIS, /Rol y permisos/);
  const form = dialog(page, `Rol y permisos de ${LUIS}`);
  // Valores del rol Editor; sin Propuestas ni Cotizaciones cerradas, Catálogo y Tarifas no pueden quedar sin acceso.
  for (const name of ['Propuestas', 'Cotizaciones', 'Clientes y proveedores', 'Catálogo y proveedores', 'Tarifas']) {
    await expect(level(form, name, 'Editar')).toBeChecked();
    await expect(level(form, name, 'Editar')).toHaveAccessibleName('Editar (valor del rol)');
  }
  await expect(level(form, 'Catálogo y proveedores', 'Sin acceso')).toBeDisabled();
  await expect(module(form, 'Catálogo y proveedores')).toHaveAccessibleDescription('«Sin acceso» no se puede elegir: Propuestas necesita al menos «Ver» en Catálogo y proveedores.');
  await expect(form.getByRole('button', { name: 'Restablecer a los del rol' })).toBeDisabled();
  await expect(form.getByRole('button', { name: 'Guardar' })).toBeDisabled();
  await level(form, 'Cotizaciones', 'Sin acceso').check();
  await level(form, 'Clientes y proveedores', 'Ver').check();
  await expect(module(form, 'Cotizaciones')).toHaveAccessibleName('Cotizaciones (personalizado)');
  if (mobile) await expectTouchTarget(level(form, 'Clientes y proveedores', 'Sin acceso'));
  await expectNoHorizontalOverflow(page);
  await shot(page, `rol-permisos-${tag(mobile)}.png`);
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(`Permisos de ${LUIS} guardados.`)).toBeVisible();
  expect(backend.team.accounts.get(ACCOUNTS.EDITOR.id)?.permissionOverrides).toEqual({ quotations: 'none', clients: 'view' });
  await expect(row(page, LUIS)).toContainText('Personalizado');
  await row(page, LUIS).scrollIntoViewIfNeeded();
  await shot(page, `lista-permisos-personalizados-${tag(mobile)}.png`);

  // Restablecer a los del rol; otra persona guardó antes: lo elegido se conserva y se vuelve a guardar.
  await action(page, LUIS, /Rol y permisos/);
  await form.getByRole('button', { name: 'Restablecer a los del rol' }).click();
  await expect(level(form, 'Cotizaciones', 'Editar')).toBeChecked();
  backend.team.touch(ACCOUNTS.EDITOR.id, { jobTitle: 'Supervisor' });
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(form.getByRole('alert')).toContainText('Otra persona cambió esta cuenta: ahora es Editor, con permisos personalizados.');
  await expect(level(form, 'Cotizaciones', 'Editar')).toBeChecked();
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(`Permisos de ${LUIS} guardados: los de su rol.`)).toBeVisible();
  expect(backend.team.accounts.get(ACCOUNTS.EDITOR.id)?.permissionOverrides).toEqual({});
  await expect(row(page, LUIS)).not.toContainText('Personalizado');

  // Rol Catálogo: empieza con sus valores (sin propuestas, clientes ni cotizaciones).
  await action(page, LUIS, /Rol y permisos/);
  await form.getByRole('radio', { name: /^Catálogo/ }).check();
  await expect(level(form, 'Propuestas', 'Sin acceso')).toBeChecked();
  await expect(level(form, 'Tarifas', 'Editar')).toBeChecked();
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(`${LUIS} ahora es Catálogo.`)).toBeVisible();
  expect(backend.team.accounts.get(ACCOUNTS.EDITOR.id)?.role).toBe('CATALOGO');

  // Un ADMIN no tiene matriz: siempre todo.
  await action(page, 'Yokasta Méndez Peralta', /Rol y permisos/);
  const admin = dialog(page, 'Rol y permisos de Yokasta Méndez Peralta');
  await expect(admin).toContainText('El administrador tiene acceso completo');
  await expect(admin.getByRole('radiogroup')).toHaveCount(0);
  await admin.getByRole('button', { name: 'Cancelar' }).click();

  // Al crear: rol Catálogo con Tarifas en «Ver».
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  const create = dialog(page, 'Crear cuenta');
  await create.getByRole('textbox', { name: 'Nombre' }).fill('Pedro Lora');
  await create.getByRole('textbox', { name: 'Correo' }).fill(mail('pedro.lora'));
  await create.getByRole('combobox', { name: 'Rol' }).selectOption('CATALOGO');
  await create.locator('summary').click();
  await level(create, 'Tarifas', 'Ver').check();
  await expect(create.getByText('Personalizados')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await shot(page, `crear-cuenta-permisos-${tag(mobile)}.png`);
  await create.getByRole('button', { name: 'Crear cuenta' }).click();
  await doneWithoutCopying(page, dialog(page, 'Cuenta creada'));
  const pedro = [...backend.team.accounts.values()].find((account) => account.email === mail('pedro.lora'));
  expect([pedro?.role, pedro?.permissionOverrides]).toEqual(['CATALOGO', { tariffs: 'view' }]);
  await expect(row(page, 'Pedro Lora')).toContainText('Catálogo');
  expectSyntheticNetworkOnly(backend);
});

test('otra persona cambió la cuenta: la fila se actualiza y lo escrito se conserva', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const backend = await openAccounts(page);
  await action(page, LUIS, /Editar datos/);
  const form = dialog(page, `Editar datos de ${LUIS}`);
  await form.getByRole('textbox', { name: 'Cargo' }).fill('Jefe de ventas');
  backend.team.touch(ACCOUNTS.EDITOR.id, { jobTitle: 'Supervisor', phone: '809-555-9999' });
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(form.getByRole('alert')).toContainText('Otra persona cambió esta cuenta.');
  await expect(form.getByRole('alert')).toContainText('También cambió: Cargo');
  await expect(form.getByRole('textbox', { name: 'Cargo' })).toHaveValue('Jefe de ventas');
  await expect(form.getByRole('textbox', { name: 'Teléfono' })).toHaveValue('809-555-9999');
  await shot(page, `conflicto-${tag(mobile)}.png`);
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(`Datos de ${LUIS} guardados.`)).toBeVisible();
  expect(backend.team.accounts.get(ACCOUNTS.EDITOR.id)).toMatchObject({ jobTitle: 'Jefe de ventas', phone: '809-555-9999' });

  // Una acción directa no se aplica sobre datos que no se habían visto.
  backend.team.touch(ACCOUNTS.EDITOR.id, { role: 'ADMIN' });
  await action(page, LUIS, /Suspender/);
  await confirm(page, 'Suspender cuenta').getByRole('button', { name: 'Suspender' }).click();
  await expect(page.getByRole('alert')).toContainText(`Otra persona cambió la cuenta de ${LUIS}`);
  await expect(row(page, LUIS)).toContainText('Administrador');
  expect(backend.team.accounts.get(ACCOUNTS.EDITOR.id)?.isActive).toBe(true);
  expectSyntheticNetworkOnly(backend);
});

test('un formulario a medias pregunta antes de perderse', async ({ page }) => {
  await openAccounts(page);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  const form = dialog(page, 'Crear cuenta');
  await form.getByRole('textbox', { name: 'Nombre' }).fill('Persona nueva');
  await page.keyboard.press('Escape');
  await expect(confirm(page, 'Descartar cambios')).toContainText('«Cuentas del equipo»');
  await confirm(page, 'Descartar cambios').getByRole('button', { name: 'Cancelar' }).click();
  await expect(form.getByRole('textbox', { name: 'Nombre' })).toHaveValue('Persona nueva');
  const unload = page.waitForEvent('dialog');
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  const prompt = await unload;
  expect(prompt.type()).toBe('beforeunload');
  await prompt.dismiss();
  await form.getByRole('button', { name: 'Cancelar' }).click();
  await confirm(page, 'Descartar cambios').getByRole('button', { name: 'Descartar' }).click();
  await expect(form).toHaveCount(0);
  // Sin nada escrito, se cierra sin preguntar.
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Crear cuenta' })).toBeFocused();
});

test('sin conexión la lista se lee y no se edita', async ({ page, context }, testInfo) => {
  await openAccounts(page);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await dialog(page, 'Crear cuenta').getByRole('textbox', { name: 'Nombre' }).fill('Persona nueva');
  await context.setOffline(true);
  await expect(dialog(page, 'Crear cuenta').getByRole('button', { name: 'Crear cuenta' })).toBeDisabled();
  await expect(dialog(page, 'Crear cuenta').getByRole('textbox', { name: 'Nombre' })).toHaveValue('Persona nueva');
  await dialog(page, 'Crear cuenta').getByRole('button', { name: 'Cancelar' }).click();
  await confirm(page, 'Descartar cambios').getByRole('button', { name: 'Descartar' }).click();
  await expect(page.getByText('Sin conexión', { exact: true }).first()).toBeVisible();
  for (const name of ['Crear cuenta', 'Editar datos', 'Cambiar contraseña', `Acciones para ${LUIS}`]) await expect(page.getByRole('button', { name })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeEnabled();
  await expect(row(page, LUIS)).toBeVisible();
  await shot(page, `cuentas-sin-conexion-${tag(isMobileProject(testInfo))}.png`);
  // Cambiar de página sin conexión no vacía la lista.
  await page.locator('.cb-tabs').getByRole('button', { name: 'Empresa y marca' }).click();
  await page.locator('.cb-tabs').getByRole('button', { name: 'Cuentas del equipo' }).click();
  await expect(row(page, LUIS)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole('button', { name: 'Crear cuenta' })).toBeEnabled();
});

test('tema oscuro y mínimo de escritorio, sin desbordes', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  await openAccounts(page, 'ADMIN', 'dark');
  await fullShot(page, `cuentas-admin-oscuro-${tag(mobile)}.png`);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  await shot(page, `crear-cuenta-oscuro-${tag(mobile)}.png`);
  await dialog(page, 'Crear cuenta').getByRole('button', { name: 'Cancelar' }).click();
  if (mobile) return expectNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 1024, height: 700 });
  for (const selector of ['.company-center main', '.ac-table']) expect(await page.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth), selector).toBeLessThanOrEqual(0);
  await fullShot(page, 'cuentas-admin-1024.png');
});

test('«Mi cuenta» de un EDITOR en tema oscuro', async ({ page }, testInfo) => {
  await openAccounts(page, 'EDITOR', 'dark');
  await expectNoHorizontalOverflow(page);
  await shot(page, `mi-cuenta-editor-oscuro-${tag(isMobileProject(testInfo))}.png`);
});

test('«Mi cuenta»: un EDITOR cambia su teléfono, su cargo y su contraseña', async ({ page }, testInfo) => {
  const mobile = isMobileProject(testInfo);
  const backend = await openAccounts(page, 'EDITOR');
  const main = page.locator('.company-center main');
  await expect(main).toContainText(`${ACCOUNTS.EDITOR.email} · Editor`);
  await expect(page.getByRole('button', { name: /Crear cuenta|^Acciones/ })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await shot(page, `mi-cuenta-editor-claro-${tag(mobile)}.png`);

  await page.getByRole('button', { name: 'Editar datos' }).click();
  const form = dialog(page, 'Editar mis datos');
  await expect(form.getByRole('textbox')).toHaveCount(2);
  await form.getByRole('textbox', { name: 'Cargo' }).fill('Coordinador comercial');
  await shot(page, `mi-cuenta-editar-${tag(mobile)}.png`);
  backend.team.touch(ACCOUNTS.EDITOR.id, { phone: '809-555-1111' });
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(form.getByRole('alert')).toContainText('Tu cuenta cambió en otro lugar.');
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Tus datos se guardaron.')).toBeVisible();
  await expect(main).toContainText('Coordinador comercial');
  await expect(main).toContainText('809-555-1111');

  await page.getByRole('button', { name: 'Cambiar contraseña' }).click();
  const password = dialog(page, 'Cambiar mi contraseña');
  const field = (name: string) => password.getByLabel(name, { exact: true });
  await shot(page, `cambiar-mi-contrasena-${tag(mobile)}.png`);
  await field('Contraseña actual').fill('equivocada');
  await field('Contraseña nueva').fill('una-clave-nueva');
  await field('Repite la contraseña nueva').fill('otra-distinta');
  await password.getByRole('button', { name: 'Cambiar contraseña' }).click();
  await expect(password.getByRole('alert')).toContainText('Las contraseñas no coinciden.');
  await field('Repite la contraseña nueva').fill('una-clave-nueva');
  await password.getByRole('button', { name: 'Cambiar contraseña' }).click();
  await expect(password.getByRole('alert')).toContainText('La contraseña actual no es correcta.');
  await expect(field('Contraseña actual')).toBeFocused();
  backend.team.passwordLimited = true;
  await field('Contraseña actual').fill(ACCOUNTS.EDITOR.password);
  await password.getByRole('button', { name: 'Cambiar contraseña' }).click();
  await expect(password.getByRole('alert')).toContainText('Demasiados intentos');
  backend.team.passwordLimited = false;
  await password.getByRole('button', { name: 'Cambiar contraseña' }).click();
  await expect(page.getByText('Tu contraseña cambió.')).toBeVisible();
  // El token devuelto sustituye al anterior, que ya no vale: la sesión sigue viva.
  await page.getByRole('button', { name: 'Editar datos' }).click();
  await form.getByRole('textbox', { name: 'Teléfono' }).fill('809-555-2222');
  await form.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Tus datos se guardaron.')).toBeVisible();
  await expect(page.getByText('Sesión expirada')).toHaveCount(0);

  // Sin conexión (y tras recargar) la ficha sigue siendo la última conocida.
  await page.context().setOffline(true);
  await expect(page.getByText('Sin conexión', { exact: true }).first()).toBeVisible();
  await expect(main).toContainText('Coordinador comercial');
  await expect(main).toContainText('809-555-2222');
  await page.context().setOffline(false);

  // Sin cambios pendientes, «Cerrar sesión» vuelve a la puerta, como en Ajustes.
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page.getByRole('heading', { name: 'Inicia sesión con tu cuenta de Electsun' })).toBeVisible();
  expectSyntheticNetworkOnly(backend);
});

/** Retiene la respuesta de una ruta de cuentas; el servidor ya aplicó el cambio. */
function hold(backend: MockBackend, method: string, path: RegExp) {
  let release!: () => void;
  let arrived!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const waiting = new Promise<void>((resolve) => { arrived = resolve; });
  backend.beforeAccountReply = (m, p) => {
    if (m !== method || !path.test(p)) return undefined;
    backend.beforeAccountReply = null;
    arrived();
    return held;
  };
  return { waiting, release };
}
/** Salida que no pasa por la página: una herramienta del asistente, un atajo. Lo de detrás de un diálogo no recibe clics. */
const goToBrand = (page: Page) => page.locator('.cb-tabs').getByRole('button', { name: 'Empresa y marca', includeHidden: true }).evaluate((element) => (element as HTMLElement).click());
const brandHeading = (page: Page) => page.getByRole('heading', { name: 'Empresa y marca', level: 1 });

for (const theme of ['light', 'dark'] as const) {
  test(`un ADMIN restablece la contraseña y la persona crea la suya al entrar (${theme})`, async ({ page }, testInfo) => {
    const tagged = `${theme === 'light' ? 'claro' : 'oscuro'}-${tag(isMobileProject(testInfo))}`;
    const backend = await openAccounts(page, 'ADMIN', theme);
    await action(page, LUIS, /Restablecer contraseña/);
    await confirm(page, 'Restablecer contraseña').getByRole('button', { name: 'Restablecer contraseña' }).click();
    const shown = dialog(page, 'Contraseña restablecida');
    const temporary = await shown.getByRole('textbox', { name: 'Contraseña temporal' }).inputValue();
    expect(temporary).toBe(backend.team.issued[0]);
    await shot(page, `contrasena-restablecida-${tagged}.png`);
    await doneWithoutCopying(page, shown);
    await expect(row(page, LUIS)).toContainText('Restablecimiento pendiente');
    await expectNotKept(page, temporary);
    await page.getByRole('button', { name: 'Cerrar sesión' }).click();

    // La anterior ya no sirve; con la temporal se queda en el paso obligatorio y no se descarga nada.
    const enter = async (password: string) => {
      await page.getByLabel('Correo').fill(ACCOUNTS.EDITOR.email);
      await page.getByLabel('Contraseña', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Entrar' }).click();
    };
    await enter(ACCOUNTS.EDITOR.password);
    await expect(gate(page).getByRole('alert')).toContainText('Credenciales inválidas');
    const before = backend.api.length;
    await enter(temporary);
    const step = page.getByRole('heading', { name: 'Crea tu nueva contraseña' });
    await expect(step).toBeVisible();
    await shot(page, `cambio-obligatorio-${tagged}.png`);
    expect([...new Set(backend.api.slice(before).map((call) => call.path).filter((path) => path !== '/api/health'))]).toEqual(['/api/auth/login']);
    await page.reload();
    await expect(step, 'recargar no lo salta').toBeVisible();

    await page.getByLabel('Contraseña temporal', { exact: true }).fill(temporary);
    await page.getByLabel('Nueva contraseña', { exact: true }).fill('la-clave-de-luis');
    await page.getByLabel('Repite la contraseña').fill('la-clave-de-luis');
    await page.getByRole('button', { name: 'Guardar y continuar' }).click();
    await expect(gate(page)).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('[data-shell]')).toBeVisible();
    expect(backend.team.view(ACCOUNTS.EDITOR.id)).toMatchObject({ status: 'active', mustChangePassword: false });
    expectSyntheticNetworkOnly(backend);
  });
}

test('una lista que salió antes de crear una cuenta no la oculta', async ({ page, context }) => {
  const backend = await openAccounts(page);
  // Al volver la conexión se pide la lista otra vez; su respuesta se retrasa hasta después de crear la cuenta.
  await context.setOffline(true);
  await expect(page.getByText('Sin conexión', { exact: true }).first()).toBeVisible();
  const list = hold(backend, 'GET', /^\/api\/users$/);
  await context.setOffline(false);
  await list.waiting;
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  const form = dialog(page, 'Crear cuenta');
  await form.getByRole('textbox', { name: 'Nombre' }).fill('María Polanco');
  await form.getByRole('textbox', { name: 'Correo' }).fill(mail('maria.polanco'));
  await form.getByRole('button', { name: 'Crear cuenta' }).click();
  await doneWithoutCopying(page, dialog(page, 'Cuenta creada'));
  await expect(row(page, 'María Polanco')).toBeVisible();
  const stale = page.waitForResponse((response) => response.url().endsWith('/api/users') && response.request().method() === 'GET');
  list.release();
  await stale;
  await page.waitForTimeout(500);
  await expect(row(page, 'María Polanco')).toBeVisible();
  await expect(page.getByText('6 cuentas · 5 con acceso · 1 suspendida')).toBeVisible();
});

test('salir mientras se crea una cuenta espera su contraseña temporal', async ({ page }) => {
  const backend = await openAccounts(page);
  const creation = hold(backend, 'POST', /^\/api\/users$/);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  const form = dialog(page, 'Crear cuenta');
  await form.getByRole('textbox', { name: 'Nombre' }).fill('María Polanco');
  await form.getByRole('textbox', { name: 'Correo' }).fill(mail('maria.polanco'));
  await form.getByRole('button', { name: 'Crear cuenta' }).click();
  await creation.waiting;
  // Ni Escape ni otra salida descartan un envío en marcha.
  await page.keyboard.press('Escape');
  await goToBrand(page);
  await page.waitForTimeout(300);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(form).toBeVisible();
  creation.release();
  const question = confirm(page, 'Salir sin la contraseña');
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog(page, 'Cuenta creada').getByRole('textbox', { name: 'Contraseña temporal' })).toHaveValue(backend.team.issued[0]);
  await doneWithoutCopying(page, dialog(page, 'Cuenta creada'));
  await expect(row(page, 'María Polanco')).toBeVisible();
});

test('salir con un cambio en marcha: si se aplica, sale; si falla, pregunta', async ({ page }) => {
  const backend = await openAccounts(page);
  let change = hold(backend, 'PATCH', /^\/api\/users\//);
  await action(page, LUIS, /Suspender/);
  await confirm(page, 'Suspender cuenta').getByRole('button', { name: 'Suspender' }).click();
  await change.waiting;
  await goToBrand(page);
  await page.waitForTimeout(300);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Cuentas del equipo', level: 1 })).toBeVisible();
  change.release();
  await expect(brandHeading(page)).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  await page.locator('.cb-tabs').getByRole('button', { name: 'Cuentas del equipo' }).click();
  await expect(row(page, LUIS)).toContainText('Suspendida');
  backend.team.touch(ACCOUNTS.EDITOR.id, { jobTitle: 'Supervisor' });
  change = hold(backend, 'PATCH', /^\/api\/users\//);
  await action(page, LUIS, /Reactivar/);
  await change.waiting;
  await goToBrand(page);
  change.release();
  await expect(confirm(page, 'El cambio no se completó')).toContainText(`Otra persona cambió la cuenta de ${LUIS}`);
  await confirm(page, 'El cambio no se completó').getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('heading', { name: 'Cuentas del equipo', level: 1 })).toBeVisible();
});

test('con un restablecimiento en marcha no se abre otro formulario y su contraseña llega', async ({ page }) => {
  const backend = await openAccounts(page);
  const reset = hold(backend, 'POST', /\/reset-password$/);
  await action(page, LUIS, /Restablecer contraseña/);
  await confirm(page, 'Restablecer contraseña').getByRole('button', { name: 'Restablecer contraseña' }).click();
  await reset.waiting;
  for (const name of ['Crear cuenta', 'Editar datos', 'Cambiar contraseña', `Acciones para ${LUIS}`, 'Acciones para Yokasta Méndez Peralta']) {
    await expect(page.getByRole('button', { name }), name).toBeDisabled();
    await page.getByRole('button', { name }).evaluate((element) => (element as HTMLElement).click());
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);
  reset.release();
  await expect(dialog(page, 'Contraseña restablecida').getByRole('textbox', { name: 'Contraseña temporal' })).toHaveValue(backend.team.issued[0]);
  await doneWithoutCopying(page, dialog(page, 'Contraseña restablecida'));
  await expect(row(page, LUIS).getByRole('button', { name: /^Acciones/ })).toBeFocused();
  for (const name of ['Crear cuenta', 'Editar datos', 'Cambiar contraseña']) await expect(page.getByRole('button', { name }), name).toBeEnabled();
});

test('respuesta perdida: se enseña la cuenta encontrada sin afirmar que se creó', async ({ page }, testInfo) => {
  const backend = await openAccounts(page);
  // La API rechazó el correo (409) y esa respuesta no llegó: no se creó nada.
  await page.route('**/api/users', (route) => (route.request().method() === 'POST' ? route.abort('failed') : route.fallback()));
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  const form = dialog(page, 'Crear cuenta');
  await form.getByRole('textbox', { name: 'Nombre' }).fill('Otra Persona');
  await form.getByRole('textbox', { name: 'Correo' }).fill(ACCOUNTS.LECTOR.email);
  await form.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(form.getByRole('alert')).toContainText('No se pudo confirmar si la cuenta se creó.');
  await expect(form.getByRole('alert')).toContainText(`Carolina Ventura Rosario · ${ACCOUNTS.LECTOR.email} · Editor · Pendiente de primer acceso`);
  await expect(page.getByText(/se creó, pero/)).toHaveCount(0);
  await expect(form.getByRole('textbox', { name: 'Nombre' }), 'lo escrito se conserva').toHaveValue('Otra Persona');
  await shot(page, `crear-cuenta-sin-confirmar-${tag(isMobileProject(testInfo))}.png`);
  expect(backend.team.accounts.size).toBe(TEAM.length);
});

/** Otro ADMIN cambia el rol del usuario abierto. */
const demote = (backend: MockBackend) => backend.team.touch(ACCOUNTS.ADMIN.id, { role: 'LECTOR' });
async function expectOnlyMine(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Mi cuenta', level: 1 })).toBeVisible();
  await expect(page.getByText('Un administrador cambió tu rol: ahora eres Lector.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Crear cuenta|^Acciones/ })).toHaveCount(0);
  await expect(page.getByText(LUIS)).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);
}

test('al perder el rol, el primer 403 retira la gestión del equipo', async ({ page }, testInfo) => {
  const backend = await openAccounts(page);
  demote(backend);
  await action(page, LUIS, /Suspender/);
  await confirm(page, 'Suspender cuenta').getByRole('button', { name: 'Suspender' }).click();
  await expectOnlyMine(page);
  await expectNoHorizontalOverflow(page);
  expect(backend.team.accounts.get(ACCOUNTS.EDITOR.id)?.isActive).toBe(true);
  await shot(page, `cuentas-rol-perdido-${tag(isMobileProject(testInfo))}.png`);
});

test('al perder el rol con un formulario abierto, se retira y se dice', async ({ page }) => {
  const backend = await openAccounts(page);
  await page.getByRole('button', { name: 'Crear cuenta' }).click();
  const form = dialog(page, 'Crear cuenta');
  await form.getByRole('textbox', { name: 'Nombre' }).fill('María Polanco');
  await form.getByRole('textbox', { name: 'Correo' }).fill(mail('maria.polanco'));
  demote(backend);
  await form.getByRole('button', { name: 'Crear cuenta' }).click();
  await expect(form).toHaveCount(0);
  await expectOnlyMine(page);
  expect(backend.team.accounts.size).toBe(TEAM.length);
});

test('al perder el rol, la pregunta abierta sobre otra cuenta se retira sin aplicarse', async ({ page, context }) => {
  const backend = await openAccounts(page);
  await action(page, LUIS, /Suspender/);
  await expect(confirm(page, 'Suspender cuenta')).toBeVisible();
  demote(backend);
  await context.setOffline(true);
  await expect(page.getByText('Sin conexión', { exact: true }).first()).toBeVisible();
  await context.setOffline(false);
  await expectOnlyMine(page);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(backend.team.accounts.get(ACCOUNTS.EDITOR.id)?.isActive).toBe(true);
});

test('al perder el rol, una contraseña temporal a la vista sigue hasta cerrarla', async ({ page, context }) => {
  const backend = await openAccounts(page);
  await action(page, LUIS, /Restablecer contraseña/);
  await confirm(page, 'Restablecer contraseña').getByRole('button', { name: 'Restablecer contraseña' }).click();
  const shown = dialog(page, 'Contraseña restablecida');
  await expect(shown).toBeVisible();
  demote(backend);
  // Al volver la conexión la lista se vuelve a pedir: 403.
  await context.setOffline(true);
  await expect(page.getByText('Sin conexión', { exact: true }).first()).toBeVisible();
  await context.setOffline(false);
  await expect(page.locator('h1', { hasText: 'Mi cuenta' })).toBeVisible();
  await expect(shown.getByRole('textbox', { name: 'Contraseña temporal' })).toHaveValue(backend.team.issued[0]);
  await doneWithoutCopying(page, shown);
  await expectOnlyMine(page);
});

test('un 403 sin poder comprobar los permisos bloquea la gestión hasta resolverlos', async ({ page }, testInfo) => {
  const backend = await openAccounts(page);
  demote(backend);
  await page.route('**/api/auth/me', (route) => route.abort('failed'));
  await action(page, LUIS, /Suspender/);
  await confirm(page, 'Suspender cuenta').getByRole('button', { name: 'Suspender' }).click();
  await expect(page.getByText('No se pudieron comprobar tus permisos')).toBeVisible();
  for (const name of ['Crear cuenta', `Acciones para ${LUIS}`]) await expect(page.getByRole('button', { name })).toBeDisabled();
  await shot(page, `cuentas-permisos-sin-comprobar-${tag(isMobileProject(testInfo))}.png`);
  await page.unroute('**/api/auth/me');
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expectOnlyMine(page);
});

test('el foco pasa al resultado aunque el fotograma se adelante al repintado', async ({ page }) => {
  await openAccounts(page);
  // Un fotograma que cae antes de que React retire la fila: la carrera que fallaba de vez en cuando.
  await page.evaluate(() => { window.requestAnimationFrame = (callback) => { queueMicrotask(() => callback(performance.now())); return 0; }; });
  await page.getByRole('combobox', { name: 'Filtrar por estado' }).selectOption('suspended');
  await action(page, 'Junior Castillo Reyes', /Reactivar/);
  await expect(page.getByText('La cuenta de Junior Castillo Reyes está activa de nuevo.')).toBeFocused();
});
