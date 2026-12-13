// «Cuentas» cuando el usuario deja de ser ADMIN: la gestión se retira, una contraseña temporal a la vista no.
import './support/cssStub';
import assert from 'node:assert/strict';
import { confirmAction, confirmQueue } from '../components/common/confirmAction';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { fakeWindow, mountTree } from './support/mountedTree';
import { mustFinish } from './support/mustFinish';
import { createSyntheticTeam } from './support/syntheticTeamServer';

const finish = mustFinish('testAccountsRoleLoss');
const SERVER = 'https://cuentas.invalid';
const ORG = 'org-cuentas';
const team = createSyntheticTeam(ORG, [
  { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN' },
  { id: 'u-luis', name: 'Luis Batista', email: 'luis@example.invalid', role: 'EDITOR' },
]);
let identityDown = false;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  assert.equal(url.origin, SERVER, 'solo la API sintética');
  if (identityDown && url.pathname === '/api/auth/me') throw new TypeError('Failed to fetch');
  const reply = team.handle({ method: init?.method ?? 'GET', path: url.pathname, query: url.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined, token: new Headers(init?.headers).get('Authorization')?.slice(7) });
  return Response.json(reply?.body ?? { success: true }, { status: reply?.status ?? 200, headers: reply?.headers });
}) as typeof fetch;

async function run() {
  fakeWindow();
  (globalThis as { document?: unknown }).document = { activeElement: null };
  const { AccountsPage } = await import('../components/companies/accounts/AccountsPage');
  const { CreateAccountDialog, EditAccountDialog } = await import('../components/companies/accounts/AccountFormDialogs');
  const { AccountActionsMenu } = await import('../components/companies/accounts/AccountActionsMenu');
  const { TemporaryPasswordDialog } = await import('../components/companies/accounts/TemporaryPasswordDialog');
  type Page = Awaited<ReturnType<typeof mountTree>>;
  const open = async (): Promise<Page> => {
    team.accounts.get('u-rafael')!.role = 'ADMIN';
    store.setState({ knownAccount: null });
    store.getState().setSyncSettings({ serverUrl: SERVER, authToken: team.issue('u-rafael'), autoSyncEnabled: false, currentUser: { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN', organizationId: ORG, organizationName: 'Electsun S.R.L.' } });
    const page = await mountTree(AccountsPage, { registerLeaveGuard: () => undefined });
    await settle(page);
    assert.ok(page.has('Luis Batista'));
    return page;
  };
  const settle = async (page: Page) => { for (let turn = 0; turn < 15; turn++) await page.fire(() => undefined); };
  const shows = (page: Page, type: unknown) => { try { page.find((node) => node.type === type, 'x'); return true; } catch { return false; } };
  const get = (page: Page, type: unknown) => page.find((node) => node.type === type, 'diálogo');
  const create = (page: Page) => page.fire(() => page.button('Crear cuenta').props.onClick({ currentTarget: null }));
  /** El rol nuevo llega por cualquier otra vía (una sincronización, otra ventana). */
  const demote = (page: Page) => { team.touch('u-rafael', { role: 'LECTOR' }); return page.fire(() => store.getState().setSyncSettings({ currentUser: { ...store.getState().syncSettings.currentUser!, role: 'LECTOR' } })); };
  const withoutTeam = (page: Page) => assert.deepEqual([page.has('Luis Batista'), page.has('Crear cuenta'), page.has('Cuentas del equipo')], [false, false, false]);

  // ── 1. Con un formulario administrativo abierto, la actualización del rol lo retira y lo dice.
  let page = await open();
  await create(page);
  assert.ok(shows(page, CreateAccountDialog));
  await demote(page);
  assert.ok(!shows(page, CreateAccountDialog), 'el formulario se retira');
  withoutTeam(page);
  assert.ok(page.has('Un administrador cambió tu rol: ahora eres Lector.'));
  await page.unmount();

  // ── 2. Una pregunta administrativa abierta también; «Mi cuenta» no pierde sus formularios.
  page = await open();
  let asked: boolean | undefined;
  await page.fire(() => { void confirmAction({ title: 'De otra parte', message: '' }).then((value) => { asked = value; }); });
  await demote(page);
  assert.equal(confirmQueue.current()?.title, 'De otra parte', 'una pregunta ajena no se responde');
  await page.fire(() => confirmQueue.resolve(false));
  assert.equal(asked, false);
  await page.unmount();
  page = await open();
  await page.fire(() => page.find((node) => !!node.props.onEdit, 'Mi cuenta').props.onEdit(null));
  assert.ok(shows(page, EditAccountDialog));
  await demote(page);
  assert.ok(shows(page, EditAccountDialog), 'los datos propios se siguen editando');
  await page.unmount();

  // ── 3. La creación en marcha se espera y su contraseña temporal se entrega aunque el rol ya no sea ADMIN.
  page = await open();
  await create(page);
  let end!: () => void;
  const form = get(page, CreateAccountDialog).props;
  await page.fire(() => form.track(() => new Promise<null>((resolve) => { end = () => { form.onResult({ status: 'temporary', account: team.view('u-luis'), temporaryPassword: 'Temporal-Sintetica-42' }); resolve(null); }; })));
  await demote(page);
  withoutTeam(page);
  assert.ok(shows(page, CreateAccountDialog), 'con el envío en marcha sigue: perderlo perdería la contraseña');
  await page.fire(() => end());
  assert.equal(get(page, TemporaryPasswordDialog).props.password, 'Temporal-Sintetica-42');
  await settle(page);
  assert.ok(shows(page, TemporaryPasswordDialog), 'y sigue a la vista hasta cerrarla');
  await page.fire(() => get(page, TemporaryPasswordDialog).props.onClose());
  assert.ok(!shows(page, TemporaryPasswordDialog));
  withoutTeam(page);
  await page.unmount();

  // ── 4. Un 403 administrativo comprueba la identidad; si no se puede, la gestión queda bloqueada hasta lograrlo.
  page = await open();
  team.touch('u-rafael', { role: 'EDITOR' });
  identityDown = true;
  await create(page);
  await page.fire(() => get(page, CreateAccountDialog).props.onError({ status: 'error', message: 'La cuenta ya no tiene permisos ADMIN', forbidden: true }));
  await settle(page);
  assert.ok(page.has('No se pudieron comprobar tus permisos'));
  assert.equal(page.button('Crear cuenta').props['aria-disabled'], true);
  assert.ok(get(page, CreateAccountDialog).props.blocked, 'el formulario abierto no puede enviarse');
  identityDown = false;
  await page.fire(() => page.button('Reintentar').props.onClick());
  await settle(page);
  withoutTeam(page);
  assert.ok(page.has('ahora eres Editor'));
  await page.unmount();

  // ── 5. Al recuperar el permiso (o si el 403 no era por el rol) la gestión vuelve sola.
  page = await open();
  await create(page);
  await page.fire(() => get(page, CreateAccountDialog).props.onError({ status: 'error', message: 'Permisos insuficientes', forbidden: true }));
  await settle(page);
  assert.equal(page.button('Crear cuenta').props['aria-disabled'], undefined);
  assert.ok(shows(page, CreateAccountDialog) && !get(page, CreateAccountDialog).props.blocked, 'lo escrito sigue ahí');
  await page.unmount();

  // ── 6. Pulsar «Crear cuenta» antes de que se repinte el cambio recién enviado no abre el formulario.
  const anchor = { getBoundingClientRect: () => ({}), focus() {}, contains: () => false };
  const menuOf = async (item: Page) => {
    await item.fire(() => item.find((node) => node.props['aria-label'] === 'Acciones para Luis Batista', 'Acciones').props.onClick({ currentTarget: anchor }));
    return get(item, AccountActionsMenu).props.onSelect as (action: string) => void;
  };
  page = await open();
  let select = await menuOf(page);
  const createNow = page.button('Crear cuenta').props.onClick;
  await page.fire(() => { select('reactivate'); createNow({ currentTarget: null }); });
  assert.ok(!shows(page, CreateAccountDialog), 'el envío ya está en marcha aunque no se haya repintado');
  await settle(page);
  assert.ok(page.has('La cuenta de Luis Batista está activa de nuevo.'));
  await page.unmount();

  // ── 7. Confirmar una acción mientras se comprueban los permisos no la aplica, y lo dice.
  page = await open();
  identityDown = true;
  select = await menuOf(page);
  await page.fire(() => select('suspend'));
  assert.equal(confirmQueue.current()?.title, 'Suspender cuenta');
  team.touch('u-rafael', { role: 'EDITOR' });
  await page.fire(() => store.getState().setSyncSettings({ authToken: null }));
  await page.fire(() => store.getState().setSyncSettings({ authToken: team.issue('u-rafael') }));
  await settle(page);
  assert.ok(page.has('No se pudieron comprobar tus permisos'));
  await page.fire(() => confirmQueue.resolve(true));
  await settle(page);
  assert.equal(team.accounts.get('u-luis')!.isActive, true);
  assert.ok(page.has('No se aplicó el cambio en la cuenta de Luis Batista'), 'no se descarta en silencio');
  identityDown = false;
  await page.unmount();
  finish();
  process.exit(0);
}
run().catch((error) => { console.error(error); process.exit(1); });
