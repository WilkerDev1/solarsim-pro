// «Cuentas del equipo» y «Mi cuenta» dibujadas: qué ve cada rol, solo lectura, la contraseña temporal y sin multiempresa.
import './support/cssStub';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { confirmQueue } from '../components/common/confirmAction';
import { fakeWindow, mountTree } from './support/mountedTree';
import { createSyntheticTeam } from './support/syntheticTeamServer';
import { resolveSettingsSection, settingsSections } from '../components/settings/settingsNavigation';

const ORG = 'org-cuentas';
const team = createSyntheticTeam(ORG, [
  { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN', password: 'clave-rafael', phone: '809-555-0142', jobTitle: 'Gerente general' },
  { id: 'u-luis', name: 'Luis Batista', email: 'luis@example.invalid', role: 'EDITOR' },
]);
const path = (file: string) => new URL(file, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');
const buttons = (html: string) => [...html.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map(([, attributes, content]) => ({
  label: /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? content.replace(/<[^>]*>/g, ''), disabled: /\sdisabled=""/.test(attributes),
}));
const button = (html: string, label: string) => { const found = buttons(html).find((item) => item.label === label); assert.ok(found, `falta «${label}» en: ${buttons(html).map((item) => item.label).join(' | ')}`); return found; };

async function run() {
  fakeWindow();
  const { AccountsPage } = await import('../components/companies/accounts/AccountsPage');
  const { MyAccountCard } = await import('../components/companies/accounts/MyAccountCard');
  const { TemporaryPasswordDialog } = await import('../components/companies/accounts/TemporaryPasswordDialog');
  const { AccountActionsMenu } = await import('../components/companies/accounts/AccountActionsMenu');
  const page = () => { Object.assign(store.getInitialState(), store.getState()); return renderToStaticMarkup(createElement(AccountsPage, { registerLeaveGuard: () => undefined })); };
  const signIn = (id: string, authToken: string | null = 'token-sintetico') => {
    const { name, email, role } = team.accounts.get(id)!;
    store.getState().setSyncSettings({ serverUrl: 'https://cuentas.invalid', authToken, autoSyncEnabled: false, currentUser: { id, name, email, role, organizationId: ORG, organizationName: 'Electsun S.R.L.' } });
  };

  // ── 1. ADMIN: su cuenta arriba y el equipo debajo ────────────────────────────────────────────────────────────────────
  signIn('u-rafael');
  const admin = page();
  assert.match(admin, /<h1[^>]*>Cuentas del equipo<\/h1>/);
  assert.ok(admin.indexOf('Mi cuenta</h2>') < admin.indexOf('Equipo</h2>'), '«Mi cuenta» va antes que «Equipo»');
  for (const text of ['rafael@example.invalid · Administrador', 'Buscar por nombre o correo', 'Todos los roles', 'Todos los estados', 'Pendiente de primer acceso', 'Restablecimiento pendiente']) assert.ok(admin.includes(text), text);
  for (const label of ['Cambiar contraseña', 'Cerrar sesión']) assert.equal(button(admin, label).disabled, false, label);
  assert.equal(button(admin, 'Crear cuenta').disabled, true, 'no se crea sobre una lista que aún no cargó');

  // ── 2. Los demás: solo su cuenta ─────────────────────────────────────────────────────────────────────────────────────
  for (const role of ['EDITOR', 'LECTOR'] as const) {
    team.touch('u-luis', { role });
    signIn('u-luis');
    const html = page();
    assert.match(html, /<h1[^>]*>Mi cuenta<\/h1>/);
    assert.ok(!/Crear cuenta|Equipo|Todos los roles/.test(html), `${role}: sin gestión del equipo`);
    assert.ok(html.includes(`luis@example.invalid · ${role === 'EDITOR' ? 'Editor' : 'Lector'}`));
  }

  // ── 3. Sesión expirada y sin sesión: se lee, no se edita ─────────────────────────────────────────────────────────────
  signIn('u-rafael', null);
  const expired = page();
  assert.ok(expired.includes('Sesión expirada') && expired.includes('solo lectura'));
  for (const label of ['Crear cuenta', 'Editar datos', 'Cambiar contraseña']) assert.equal(button(expired, label).disabled, true, label);
  assert.equal(button(expired, 'Iniciar sesión').disabled, false);
  assert.equal(button(expired, 'Cerrar sesión').disabled, false, 'salir no necesita conexión');
  store.getState().setSyncSettings({ authToken: null, currentUser: null });
  assert.ok(page().includes('Sin sesión iniciada.'));

  // ── 4. Mi cuenta con la ficha del servidor ───────────────────────────────────────────────────────────────────────────
  const rafael = team.view('u-rafael');
  const card = (profile: typeof rafael | null) => renderToStaticMarkup(createElement(MyAccountCard, {
    identity: { name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN', phone: profile?.phone ?? '', jobTitle: profile?.jobTitle ?? '' }, known: !!profile, locked: false, onEdit: () => undefined, onPassword: () => undefined, onSignOut: () => undefined,
  }));
  for (const text of ['Gerente general', '809-555-0142']) assert.ok(card(rafael).includes(text), text);
  assert.ok(card({ ...rafael, phone: null }).includes('Sin indicar'));
  assert.ok(card(null).includes('Sin cargar') && button(card(null), 'Editar datos').disabled, 'sin la versión del servidor no hay CAS');

  // Sin sesión utilizable ni lista, la ficha conocida de esta cuenta (nunca la de otra).
  signIn('u-luis');
  team.touch('u-luis', { phone: '829-555-0177', jobTitle: 'Asesor comercial' });
  store.getState().applyAccountProfile(team.profile('u-luis'));
  store.getState().setSyncSettings({ authToken: null });
  const offline = page();
  for (const text of ['829-555-0177', 'Asesor comercial', 'solo lectura']) assert.ok(offline.includes(text), `sin conexión: ${text}`);
  store.setState({ knownAccount: team.profile('u-rafael') });
  assert.ok(!page().includes('Gerente general') && page().includes('Sin cargar'), 'la ficha de otra cuenta no se enseña');

  // ── 5. La contraseña temporal: avisa de que no vuelve a verse y solo se copia al pulsar ──────────────────────────────
  const secret = 'Temporal-Sintetica-42';
  const dialog = (created: boolean, account = team.view('u-luis')) => renderToStaticMarkup(createElement(TemporaryPasswordDialog, { account, password: secret, created, onClose: () => undefined, returnFocus: () => null }));
  assert.ok(dialog(true).includes('Cuenta creada') && dialog(false).includes('Contraseña restablecida'));
  assert.equal(dialog(true).split(secret).length, 2, 'aparece una sola vez');
  assert.ok(dialog(true).includes('Se muestra solo esta vez.'));
  button(dialog(true), 'Copiar');
  // «Listo» cierra como × y Escape: sin copiarla, pregunta.
  let closed = 0;
  const open = await mountTree(TemporaryPasswordDialog, { account: team.view('u-luis'), password: secret, created: true, onClose: () => { closed++; }, returnFocus: () => null });
  const done = () => open.fire(() => open.find((node) => !!node.props.footer, 'diálogo').props.footer.props.onClick());
  await done();
  assert.deepEqual([closed, confirmQueue.current()?.title], [0, 'Cerrar sin copiar']);
  await open.fire(() => confirmQueue.resolve(false));
  assert.equal(closed, 0);
  await done();
  await open.fire(() => confirmQueue.resolve(true));
  assert.equal(closed, 1);
  await open.unmount();
  const source = read('../components/companies/accounts/TemporaryPasswordDialog.tsx');
  assert.equal(source.split('clipboard').length, 2, 'un solo acceso al portapapeles');
  assert.match(source, /onClick=\{\(\) => void copy\(\)\}/);
  for (const file of ['AccountsPage', 'AccountFormDialogs', 'TemporaryPasswordDialog']) assert.ok(!/console\.|localStorage|sessionStorage|setState\(\{/.test(read(`../components/companies/accounts/${file}.tsx`)), `${file}: ni consola, ni disco, ni store`);

  // ── 6. Menú de una fila ──────────────────────────────────────────────────────────────────────────────────────────────
  const menu = renderToStaticMarkup(createElement(AccountActionsMenu, { account: team.view('u-luis'), actions: ['edit', 'reset', 'role', 'suspend', 'remove'], anchor: null as never, onSelect: () => undefined, onClose: () => undefined }));
  assert.match(menu, /role="menu" aria-label="Acciones para Luis Batista"/);
  assert.equal(menu.match(/role="menuitem"/g)?.length, 5);
  assert.ok(menu.includes('Sus propuestas se quedan en Electsun'));

  // ── 7. Una sola puerta: Ajustes ya no gestiona cuentas ni organizaciones ─────────────────────────────────────────────
  for (const gone of ['../components/settings/sections/OrganizationSection.tsx', '../components/companies/TeamAccountsTab.tsx']) assert.ok(!existsSync(path(gone)), gone);
  assert.ok(!settingsSections.some((section) => /organiza/i.test(`${section.id} ${section.label}`)));
  assert.equal(resolveSettingsSection('organizacion'), 'cuenta', 'un enlace antiguo abre la cuenta');
  assert.ok(!/(create|update|delete)CompanyUser/.test(read('../services/syncService.ts')), 'las cuentas solo se cambian con su contrato versionado');
  console.log('testTeamAccountsPage: OK');
}
run().catch((error) => { console.error(error); process.exit(1); });
