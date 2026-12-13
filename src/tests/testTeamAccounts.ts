/**
 * «Cuentas del equipo» y «Mi cuenta»: transporte, reglas puras y operaciones contra el gestor de cuentas sintético
 * (contrato de `shared/accounts.ts`). Nada sale a la red. Ver docs/COMPANY_CENTER.md.
 */
import assert from 'node:assert/strict';
import { ACCOUNT_ERROR_CODES as CODES, type TeamAccount } from '../../shared/accounts';
import { TeamAccountsService } from '../services/teamAccountsService';
import {
  accountActions, accountStatusLabel, accountDraft, createListOrder, draftChanges, filterAccounts, lastAccessText, mergeAccounts, passwordProblem, rebaseDraft, teamSummary, validateAccountDraft,
} from '../features/accounts/teamAccounts';
import { createAccount, removeAccess, resetAccountPassword, updateAccount, updateOwnProfile } from '../features/accounts/accountOperations';
import { changeOwnPassword } from '../features/accounts/ownPassword';
import { restrictionText } from '../features/session/cloudAccess';
import { serializeSimulationStore } from '../store/persistence/serializeSimulationStore';
import { useSimulationStore as store } from '../store/useSimulationStore';
import { createSyntheticTeam } from './support/syntheticTeamServer';

const SERVER = 'https://cuentas.invalid';
const ORG = 'org-cuentas';
const team = createSyntheticTeam(ORG, [
  { id: 'u-rafael', name: 'Rafael Almonte', email: 'rafael@example.invalid', role: 'ADMIN', password: 'clave-rafael', phone: '809-555-0142', jobTitle: 'Gerente general' },
  { id: 'u-luis', name: 'Luis Ángel Batista', email: 'luis@example.invalid', role: 'EDITOR', password: 'clave-luis-1' },
  { id: 'u-junior', name: 'Junior Castillo', email: 'junior@example.invalid', role: 'LECTOR', isActive: false },
]);
let token = team.issue('u-rafael');
/** Respuesta fija para el siguiente caso raro; `drop`: el servidor aplica el cambio y la respuesta se pierde. */
let intercept: ((path: string, method: string) => Response | 'drop' | 'offline' | null) | null = null;
const sent: { method: string; path: string; body: any }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  assert.equal(url.origin, SERVER, 'solo la API sintética');
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  sent.push({ method, path: url.pathname + url.search, body });
  const forced = intercept?.(url.pathname, method);
  if (forced === 'offline') throw new TypeError('Failed to fetch');
  if (forced instanceof Response) return forced;
  const result = team.handle({ method, path: url.pathname, query: url.searchParams, body, token: new Headers(init?.headers).get('Authorization')?.slice(7) });
  if (forced === 'drop') throw new TypeError('Failed to fetch');
  if (!result) return Response.json({ success: true });
  return Response.json(result.body, { status: result.status, headers: result.headers });
}) as typeof fetch;
const ctx = () => ({ serverUrl: SERVER, token });
const signIn = (id: string) => {
  token = team.issue(id);
  const { name, email, role } = team.accounts.get(id)!;
  store.getState().setSyncSettings({ serverUrl: SERVER, authToken: token, autoSyncEnabled: false, currentUser: { id, name, email, role, organizationId: ORG, organizationName: 'Electsun S.R.L.' } });
};
const account = (id: string): TeamAccount => team.view(id);

async function run() {
  // ── 1. Lo que enseña la lista ────────────────────────────────────────────────────────────────────────────────────────
  const listed = await TeamAccountsService.list(SERVER, token);
  assert.ok(listed.ok && listed.accounts.length === 3);
  const accounts = listed.ok ? listed.accounts : [];
  assert.equal(teamSummary(accounts), '3 cuentas · 2 con acceso · 1 suspendida');
  assert.equal(teamSummary(accounts.slice(0, 1)), '1 cuenta · 1 con acceso');
  assert.deepEqual((['active', 'pending_first_access', 'password_reset_pending', 'suspended'] as const).map(accountStatusLabel), ['Activa', 'Pendiente de primer acceso', 'Restablecimiento pendiente', 'Suspendida']);
  assert.deepEqual(filterAccounts(accounts, { query: 'angel BAT', role: '', status: '' }).map((a) => a.id), ['u-luis'], 'sin distinguir acentos ni mayúsculas');
  assert.deepEqual(filterAccounts(accounts, { query: 'junior@', role: '', status: '' }).map((a) => a.id), ['u-junior']);
  assert.deepEqual(filterAccounts(accounts, { query: '', role: 'EDITOR', status: 'active' }).map((a) => a.id), ['u-luis']);
  assert.deepEqual(filterAccounts(accounts, { query: '', role: 'ADMIN', status: 'suspended' }), []);

  const now = new Date(2026, 11, 11, 15, 0);
  const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString();
  const seen = (lastLoginAt: string | null, lastSeenAt: string | null = null, status: TeamAccount['status'] = 'active') => lastAccessText({ ...account('u-luis'), status, lastLoginAt, lastSeenAt, createdAt: at(2026, 11, 11, 10, 2), passwordChangedAt: at(2026, 10, 1, 8, 0) }, now);
  assert.equal(seen(at(2026, 11, 11, 9, 14)), 'Hoy, 9:14');
  assert.equal(seen(at(2026, 11, 10, 17, 42)), 'Ayer, 17:42');
  assert.equal(seen(at(2026, 11, 8, 11, 5)), '8 dic 2026, 11:05');
  assert.equal(seen(at(2026, 10, 14, 11, 5)), '14 nov 2026');
  assert.equal(seen(at(2026, 10, 14, 11, 5), at(2026, 11, 11, 8, 0)), 'Hoy, 8:00', 'una sesión que sigue abierta también es acceso');
  assert.equal(seen(null, null, 'pending_first_access'), 'Creada hoy, 10:02');
  assert.equal(seen(null), 'Sin registro', 'cuentas anteriores a la migración 016');
  assert.equal(seen(null, null, 'password_reset_pending'), 'Sin registro', 'la fecha sintética de la contraseña nunca se enseña como un dato');

  // ── 2. Acciones por estado: nadie se gestiona a sí mismo en la lista ─────────────────────────────────────────────────
  assert.deepEqual(accountActions(account('u-rafael'), 'u-rafael'), []);
  assert.deepEqual(accountActions(account('u-luis'), 'u-rafael'), ['edit', 'reset', 'role', 'suspend', 'remove']);
  assert.deepEqual(accountActions(account('u-junior'), 'u-rafael'), ['edit', 'role', 'reactivate']);

  // ── 3. Crear: la temporal llega una vez y no queda en el store ni en el disco ────────────────────────────────────────
  signIn('u-rafael');
  const blank = { name: '', email: 'sin-arroba', phone: '', jobTitle: '', role: 'EDITOR' as const };
  assert.deepEqual(validateAccountDraft(blank), { name: 'El nombre es obligatorio (hasta 255 caracteres).', email: 'Correo inválido.' });
  const logged: unknown[] = [];
  const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => { const original = console[level]; console[level] = (...args: unknown[]) => { logged.push(args); }; return () => { console[level] = original; }; });
  const values = { name: ' Carolina Ventura ', email: 'Carolina@Example.invalid', phone: '', jobTitle: 'Asesora comercial', role: 'EDITOR' as const };
  const created = await createAccount(ctx(), values);
  consoles.forEach((restore) => restore());
  assert.ok(created.status === 'temporary');
  if (created.status !== 'temporary') return;
  assert.equal(created.temporaryPassword, team.issued[0]);
  assert.equal(created.account.status, 'pending_first_access');
  assert.deepEqual([created.account.name, created.account.email, created.account.jobTitle], ['Carolina Ventura', 'carolina@example.invalid', 'Asesora comercial']);
  assert.ok(!('password' in sent.at(-1)!.body), 'el ADMIN nunca elige la contraseña');
  assert.ok(!JSON.stringify(logged).includes(created.temporaryPassword), 'ni en la consola');
  const persisted = JSON.stringify(serializeSimulationStore(store.getState()));
  assert.ok(!persisted.includes(created.temporaryPassword) && !JSON.stringify(store.getState()).includes(created.temporaryPassword), 'ni en el store ni en lo persistido');
  const again = await TeamAccountsService.list(SERVER, token);
  assert.ok(!JSON.stringify(again).includes(created.temporaryPassword), 'la lista no la devuelve');

  // ── 4. Correos que no se pueden usar: error en su campo, con el texto de la API ──────────────────────────────────────
  const taken = await createAccount(ctx(), { ...values, email: 'luis@example.invalid' });
  assert.ok(taken.status === 'error' && taken.field === 'email' && taken.message === 'Ese correo ya pertenece a otra cuenta del equipo.');
  team.retiredEmails.add('retirada@example.invalid');
  const retired = await createAccount(ctx(), { ...values, email: 'retirada@example.invalid' });
  assert.ok(retired.status === 'error' && retired.field === 'email' && /traslade a Electsun/.test(retired.message));

  // La respuesta se pierde y hay una cuenta con ese correo: puede ser la recién creada o una que ya estaba. Se enseña cuál es y
  // se pide comprobarla, sin afirmar que esta operación la creó.
  intercept = (path, method) => (path === '/api/users' && method === 'POST' ? 'drop' : null);
  const lost = await createAccount(ctx(), { ...values, email: 'perdida@example.invalid' });
  assert.ok(lost.status === 'error' && lost.accounts?.some((a) => a.email === 'perdida@example.invalid'));
  assert.match(lost.message, /^No se pudo confirmar si la cuenta se creó\./);
  assert.ok(lost.message.includes('Carolina Ventura · perdida@example.invalid · Editor · Pendiente de primer acceso'), lost.message);
  // Otra persona con el correo de una cuenta pendiente: la API respondió 409 y esa respuesta se perdió. No se creó nada.
  const total = team.accounts.size;
  const impostor = await createAccount(ctx(), { ...values, name: 'OTRA PERSONA', role: 'ADMIN', email: 'carolina@example.invalid' });
  assert.equal(team.accounts.size, total);
  assert.ok(impostor.status === 'error' && !('applied' in impostor), 'que la cuenta exista no confirma esta operación');
  assert.ok(!/se creó, pero/.test(impostor.message) && !impostor.message.includes('OTRA PERSONA'), impostor.message);
  assert.ok(impostor.message.includes('Carolina Ventura · carolina@example.invalid · Editor · Pendiente de primer acceso'), impostor.message);
  assert.ok(impostor.message.indexOf('Comprueba') < impostor.message.indexOf('«Restablecer contraseña»'), 'primero se comprueba quién es');
  // Una cuenta que ya funciona nunca recibe la sugerencia de restablecerla.
  const working = await createAccount(ctx(), { ...values, name: 'OTRA PERSONA', email: 'luis@example.invalid' });
  assert.ok(working.status === 'error' && working.message.includes('Luis Ángel Batista · luis@example.invalid · Editor · Activa') && !/Restablecer/.test(working.message), JSON.stringify(working));
  intercept = () => 'offline';
  const offline = await createAccount(ctx(), { ...values, email: 'otra@example.invalid' });
  assert.ok(offline.status === 'error' && /^No hay conexión con el servidor/.test(offline.message));
  intercept = () => Response.json({ error: 'Demasiadas solicitudes.' }, { status: 429 });
  const limited = await createAccount(ctx(), { ...values, email: 'otra@example.invalid' });
  assert.ok(limited.status === 'error' && limited.message === 'Demasiadas solicitudes.');
  // Una API anterior al gestor de cuentas no devuelve `version`: se dice, en vez de enseñar filas que no se pueden editar.
  intercept = () => Response.json({ success: true, users: [{ id: 'u', name: 'Antigua', email: 'a@b.c', role: 'EDITOR' }] });
  const legacy = await TeamAccountsService.list(SERVER, token);
  assert.ok(!legacy.ok && /todavía no admite/.test(legacy.error));
  intercept = null;

  // ── 5. Restablecer ───────────────────────────────────────────────────────────────────────────────────────────────────
  const reset = await resetAccountPassword(ctx(), account('u-luis'));
  assert.ok(reset.status === 'temporary' && reset.temporaryPassword === team.issued.at(-1) && reset.account.status === 'password_reset_pending');
  const first = await resetAccountPassword(ctx(), account(created.account.id));
  assert.ok(first.status === 'temporary' && first.account.status === 'pending_first_access', 'quien nunca entró sigue pendiente del primer acceso');
  const stale = account('u-luis');
  team.touch('u-luis');
  const issued = team.issued.length;
  const conflictReset = await resetAccountPassword(ctx(), stale);
  assert.ok(conflictReset.status === 'conflict' && conflictReset.account.version === stale.version + 1 && team.issued.length === issued, 'con otra versión no se genera nada');
  intercept = (path) => (path.endsWith('/reset-password') ? 'drop' : null);
  const lostReset = await resetAccountPassword(ctx(), account('u-luis'));
  assert.ok(lostReset.status === 'error' && /^No se pudo confirmar si la contraseña de Luis Ángel Batista se restableció\./.test(lostReset.message), 'se dice la duda');
  // La cuenta ya tenía una temporal y otra edición sube su versión: aquí no se restableció nada.
  const pendingReset = account('u-luis');
  const passwordBefore = team.accounts.get('u-luis')!.password;
  team.touch('u-luis', { jobTitle: 'Supervisor' });
  const unclear = await resetAccountPassword(ctx(), pendingReset);
  assert.equal(team.accounts.get('u-luis')!.password, passwordBefore);
  assert.ok(unclear.status === 'error' && !('applied' in unclear) && /^No se pudo confirmar/.test(unclear.message), JSON.stringify(unclear));
  assert.ok(unclear.message.includes('Luis Ángel Batista · luis@example.invalid · Editor · Restablecimiento pendiente'), unclear.message);
  intercept = null;

  // ── 6. Rol, suspender, reactivar y quitar acceso ─────────────────────────────────────────────────────────────────────
  const promoted = await updateAccount(ctx(), account('u-luis'), { role: 'ADMIN' });
  assert.ok(promoted.status === 'done' && promoted.account.role === 'ADMIN');
  const suspended = await updateAccount(ctx(), account('u-luis'), { isActive: false });
  assert.ok(suspended.status === 'done' && suspended.account.status === 'suspended');
  const back = await updateAccount(ctx(), account('u-luis'), { isActive: true, role: 'EDITOR' });
  assert.ok(back.status === 'done' && back.account.status === 'password_reset_pending');
  const removed = await removeAccess(ctx(), account('u-luis'));
  assert.ok(removed.status === 'done' && removed.account.status === 'suspended', 'quitar acceso es suspender: la cuenta sigue en la lista');
  assert.match(sent.at(-1)!.path, /\/api\/users\/u-luis\?baseVersion=\d+$/);
  assert.ok((await updateAccount(ctx(), account('u-luis'), { isActive: true })).status === 'done', 'y puede reactivarse');
  // El servidor conserva un administrador activo; se enseña su mensaje.
  const last = await updateAccount(ctx(), account('u-rafael'), { role: 'EDITOR' });
  assert.ok(last.status === 'error' && last.code === CODES.lastAdmin && last.message === 'La organización debe conservar un administrador activo');
  const self = await updateAccount(ctx(), account('u-rafael'), { isActive: false });
  assert.ok(self.status === 'error' && self.code === CODES.selfSuspendForbidden);
  const gone = await updateAccount(ctx(), { ...account('u-luis'), id: 'u-nadie' }, { role: 'ADMIN' });
  assert.ok(gone.status === 'error' && gone.accounts?.length === team.accounts.size, 'una cuenta que ya no está recarga la lista');

  // ── 7. Editar datos: solo lo modificado; el conflicto conserva lo escrito ────────────────────────────────────────────
  const base = account('u-luis');
  const draft = { ...accountDraft(base), name: 'Luis Batista', phone: '809-555-0103' };
  assert.deepEqual(draftChanges(base, draft), { name: 'Luis Batista', phone: '809-555-0103' });
  assert.deepEqual(draftChanges(base, { ...accountDraft(base), phone: '  ' }), {}, 'vacío y ausente son lo mismo');
  assert.deepEqual(draftChanges({ ...base, jobTitle: 'Técnico' }, { ...accountDraft(base), jobTitle: '' }), { jobTitle: null });
  team.touch('u-luis', { phone: '809-000-0000', jobTitle: 'Ingeniero' });
  const conflict = await updateAccount(ctx(), base, draftChanges(base, draft));
  assert.ok(conflict.status === 'conflict');
  if (conflict.status !== 'conflict') return;
  const rebased = rebaseDraft(base, conflict.account, draft);
  assert.deepEqual(rebased.draft, { name: 'Luis Batista', email: base.email, phone: '809-555-0103', jobTitle: 'Ingeniero' });
  assert.deepEqual(rebased.overlapping, ['phone'], 'se nombra lo que ambos cambiaron');
  const saved = await updateAccount(ctx(), conflict.account, draftChanges(conflict.account, rebased.draft));
  assert.ok(saved.status === 'done' && saved.account.phone === '809-555-0103' && saved.account.jobTitle === 'Ingeniero');
  // La respuesta se perdió pero el servidor guardó: cuenta como guardado.
  intercept = (_, method) => (method === 'PATCH' ? 'drop' : null);
  assert.equal((await updateAccount(ctx(), account('u-luis'), { jobTitle: 'Técnico' })).status, 'done');
  intercept = null;
  // Una lista que salió antes no pisa una fila más nueva.
  assert.equal(mergeAccounts([account('u-luis')], [{ ...account('u-luis'), version: 1, name: 'Vieja' }])[0].name, 'Luis Batista');

  // Respuestas fuera de orden: solo vale la última consulta, y la pedida antes de un cambio propio se repite.
  const order = createListOrder();
  const [older, newer] = [order.begin(), order.begin()];
  assert.deepEqual([order.check(newer), order.check(older)], ['ok', 'superseded']);
  const before = order.begin();
  order.changed();
  assert.equal(order.check(before), 'repeat', 'la lista que salió antes de crear una cuenta no la trae');
  assert.equal(order.check(order.begin()), 'ok');

  // ── 8. Mi perfil: teléfono y cargo con CAS ───────────────────────────────────────────────────────────────────────────
  // Con la temporal pendiente la API solo deja cambiarla: ni siquiera se lee la ficha.
  signIn('u-luis');
  const pending = await TeamAccountsService.profile(SERVER, token);
  assert.ok(!pending.ok && pending.code === CODES.passwordChangeRequired);
  team.touch('u-luis', { password: 'clave-luis-1', mustChangePassword: false });
  signIn('u-luis');
  const profile = await TeamAccountsService.profile(SERVER, token);
  assert.ok(profile.ok && profile.profile.jobTitle === 'Técnico');
  if (!profile.ok) return;
  const mine = await updateOwnProfile(ctx(), profile.profile, { phone: '829-555-0001' });
  assert.ok(mine.status === 'done' && mine.account.phone === '829-555-0001');
  assert.deepEqual(sent.at(-1)!.body, { baseVersion: profile.profile.version, phone: '829-555-0001' });
  const mineStale = await updateOwnProfile(ctx(), profile.profile, { phone: '829-555-0002' });
  assert.ok(mineStale.status === 'conflict' && mineStale.account.phone === '829-555-0001');

  // ── 9. Mi contraseña: token nuevo, misma sesión ──────────────────────────────────────────────────────────────────────
  assert.deepEqual(passwordProblem({ current: '', next: 'x', repeat: '' }), { field: 'current', message: 'Escribe tu contraseña actual.' });
  assert.equal(passwordProblem({ current: 'a', next: 'corta', repeat: 'corta' })?.field, 'next');
  assert.equal(passwordProblem({ current: 'clave-luis-1', next: 'clave-luis-1', repeat: 'clave-luis-1' })?.field, 'next');
  assert.equal(passwordProblem({ current: 'a', next: 'clave-nueva-1', repeat: 'clave-nueva-2' })?.field, 'repeat');
  assert.equal(passwordProblem({ current: 'a', next: 'clave-nueva-1', repeat: 'clave-nueva-1' }), null);
  const wrong = await changeOwnPassword('equivocada', 'clave-nueva-1');
  assert.ok(!wrong.success && wrong.field === 'current' && wrong.message === 'La contraseña actual no es correcta.');
  team.passwordLimited = true;
  const tooMany = await changeOwnPassword('clave-luis-1', 'clave-nueva-1');
  assert.ok(!tooMany.success && !tooMany.field && /^Demasiados intentos\. Espera unos minutos/.test(tooMany.message));
  team.passwordLimited = false;
  // La respuesta se pierde: pudo cambiar, y se dice cómo salir de dudas.
  intercept = () => 'offline';
  const unsure = await changeOwnPassword('clave-luis-1', 'clave-nueva-1');
  assert.ok(!unsure.success && /^No hay conexión con el servidor/.test(unsure.message) && /prueba a iniciar sesión con la nueva/.test(unsure.message));
  intercept = () => Response.json({ error: 'Error interno' }, { status: 500 });
  const broken = await changeOwnPassword('clave-luis-1', 'clave-nueva-1');
  assert.ok(!broken.success && /^Error interno .*prueba a iniciar sesión con la nueva/.test(broken.message));
  intercept = null;
  const session = store.getState();
  const oldToken = token;
  const changed = await changeOwnPassword('clave-luis-1', 'clave-nueva-1');
  assert.ok(changed.success);
  token = store.getState().syncSettings.authToken!;
  assert.notEqual(token, oldToken, 'el token devuelto sustituye al anterior');
  assert.deepEqual([team.sessionOf(oldToken), team.sessionOf(token)?.id], [null, 'u-luis'], 'que ya no vale');
  assert.equal(store.getState().sessionGeneration, session.sessionGeneration, 'es la misma sesión');
  assert.equal(store.getState().workspaceScope, session.workspaceScope);
  assert.ok(!JSON.stringify(serializeSimulationStore(store.getState())).includes('clave-nueva-1'));
  assert.ok((await TeamAccountsService.profile(SERVER, store.getState().syncSettings.authToken!)).ok);

  // ── 10. Sesión expirada durante una acción ───────────────────────────────────────────────────────────────────────────
  signIn('u-luis');
  team.expire('u-luis');
  const expiredPassword = await changeOwnPassword('clave-nueva-1', 'clave-nueva-2');
  assert.ok(!expiredPassword.success && expiredPassword.message === restrictionText('reauth_required', 'cambiar tu contraseña').message);
  signIn('u-rafael');
  team.expire('u-rafael');
  const expired = await updateAccount(ctx(), account('u-luis'), { role: 'LECTOR' });
  assert.ok(expired.status === 'error' && expired.message === restrictionText('reauth_required', 'cambiar las cuentas').message && expired.session);
  assert.equal(account('u-luis').role, 'EDITOR');

  // ── 11. Perder el rol: el 403 se distingue para volver a comprobar los permisos, también al releer la lista ──────────────
  signIn('u-rafael');
  team.touch('u-rafael', { role: 'LECTOR' });
  for (const denied of [
    await updateAccount(ctx(), account('u-luis'), { isActive: false }), await removeAccess(ctx(), account('u-luis')),
    await resetAccountPassword(ctx(), account('u-luis')), await createAccount(ctx(), { ...values, email: 'nueva@example.invalid' }),
  ]) assert.ok(denied.status === 'error' && denied.forbidden, JSON.stringify(denied));
  intercept = (_, method) => (method === 'PATCH' ? 'offline' : null);
  const reread = await updateAccount(ctx(), account('u-luis'), { isActive: false });
  assert.ok(reread.status === 'error' && reread.forbidden, 'la relectura de la lista también lo dice');
  intercept = () => 'offline';
  const cut = await updateAccount(ctx(), account('u-luis'), { isActive: false });
  assert.ok(cut.status === 'error' && !cut.forbidden);
  intercept = null;
  console.log('testTeamAccounts: OK');
}
run().catch((error) => { console.error(error); process.exit(1); });
